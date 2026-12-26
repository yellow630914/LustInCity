// core.people：玩家直接改人物（ADR 0046 §3、§4）。五個立刻生效的指令與它們的事件，由 index.ts 登錄。
//
// 事件標 manual，會套到每個分支，那裡可能還沒有這個人（例：他是被重來的那一輪才登場的；世界包的角色還沒登場）。
// 所以 payload 一律帶改完的整個人（npc），不在時整個補上；在時只改玩家改的那一項，不蓋掉那個版本裡 AI 記的其他部分。

import type { Command, CommandHandler, EventDef, GameEvent, GameState, ModuleContext, NpcFact, NpcState, ScheduleSlot, ValidationResult } from '../../../kernel'
import { checkAge, cleanName, DEFAULT_DAY_PARTS, earlier, echo, nameKey, tidyAliases, typedAge, weekdayNames } from '../../../kernel'
import { activeFacts, nameOf, NPC_DESC_MAX, NPC_FACT_TEXT_MAX, NPC_NAME_MAX, personActive, routineOf } from './data'

/**
 * 玩家自己補的筆記的重要度：和「約定、欠債、秘密、衝突」同一級（萃取的重要度說明），
 * 玩家特地寫下來的事，筆記很多時也排得進人物檔案
 */
export const PLAYER_NOTE_IMPORTANCE = 4

/** 玩家能直接改的欄位（改完的值） */
interface PersonSet {
  name?: string
  age?: number
  description?: string
  aliases?: string[]
  /** 常駐地點；清掉是空字串 */
  locationId?: string
  /** 作息，整份取代；清掉是空清單 */
  schedule?: ScheduleSlot[]
}
const FIELD_LABELS: Record<keyof PersonSet, string> = { name: '名字', age: '年齡', description: '描述', aliases: '稱呼', locationId: '常駐地點', schedule: '作息' }

const cut = (t: string, n: number) => ([...t].length > n ? [...t].slice(0, n).join('') : t)
const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })
const GONE = '沒有這個人'

// ---- reducer ----

/** 手動修改的那個人：在就是他；不在（這個版本沒有）時用事件帶的整個人補上 */
function ensure(state: GameState, e: GameEvent): NpcState {
  const id = String(e.payload.npcId)
  let npc = state.npcs[id]
  if (!npc) {
    npc = structuredClone(e.payload.npc as NpcState)
    if (npc.lastSeenTurn !== undefined) npc.lastSeenTurn = earlier(npc.lastSeenTurn, state.turn)
    if (npc.lastSeenTime !== undefined) npc.lastSeenTime = earlier(npc.lastSeenTime, state.time)
    npc.facts = (npc.facts ?? []).map((f) => atMost(f, state))
    state.npcs[id] = npc
  }
  npc.facts ??= []
  return npc
}

const atMost = (f: NpcFact, state: GameState): NpcFact => ({ ...f, turn: earlier(f.turn, state.turn), ...(f.time !== undefined ? { time: earlier(f.time, state.time) } : {}) })

/** 要改的那條筆記：先用 id，再用改之前的文字；只看有效的 */
function findNote(npc: NpcState, id: unknown, text: unknown): NpcFact | undefined {
  const live = activeFacts(npc)
  return live.find((f) => f.id === id) ?? (typeof text === 'string' && text ? live.find((f) => f.text === text) : undefined)
}

const setOf = (e: GameEvent) => (e.payload.set ?? {}) as PersonSet
const factOf = (e: GameEvent) => e.payload.fact as NpcFact

export const personEvents: Record<string, EventDef> = {
  /** 玩家改了一個人的資料：{ npcId, set: { name?, age?, description?, aliases?, locationId?, schedule? }, before（改之前的名字）, npc（改完的整個人） } */
  npc_edited: {
    reduce(state, e) {
      const npc = ensure(state, e)
      const { name, age, description, aliases, locationId, schedule } = setOf(e)
      if (name !== undefined) npc.name = name
      if (age !== undefined) npc.age = age
      if (description !== undefined) npc.description = description
      if (aliases !== undefined) npc.aliases = [...aliases]
      if (locationId !== undefined) npc.locationId = locationId
      if (schedule !== undefined) npc.schedule = structuredClone(schedule)
    },
    summary(e) {
      const set = setOf(e)
      const rest = (Object.keys(FIELD_LABELS) as (keyof PersonSet)[]).filter((k) => k !== 'name' && set[k] !== undefined).map((k) => FIELD_LABELS[k])
      if (set.name === undefined) return `改了${String(e.payload.before)}的${rest.join('、')}`
      return `「${String(e.payload.before)}」改名叫「${set.name}」${rest.length ? `，也改了${rest.join('、')}` : ''}`
    },
    icon: 'users',
  },
  /** 玩家補上或改寫一條筆記：{ npcId, fact（改完的整條）, before?（改之前的文字）, npc } */
  npc_note_edited: {
    reduce(state, e) {
      const npc = ensure(state, e)
      const made = factOf(e)
      const target = findNote(npc, made.id, e.payload.before)
      const twin = activeFacts(npc).find((f) => f !== target && f.text === made.text)
      // 改完和另一條一樣：併成一條（INV-38）
      if (twin) npc.facts = npc.facts.filter((f) => f !== target)
      else if (target) {
        target.text = made.text
        // 沒動到標記的舊事件，fact 裡帶著當時的值，一樣照它
        if (made.secret) target.secret = true
        else delete target.secret
      }
      else npc.facts.push({ ...atMost(structuredClone(made), state), id: npc.facts.some((f) => f.id === made.id) ? `f${e.seq}` : made.id })
    },
    summary: (e, ctx) => {
      const who = nameOf(ctx, String(e.payload.npcId))
      const f = factOf(e)
      if (e.payload.before === f.text) return `${who}的筆記「${f.text}」改成主角${f.secret ? '不知道' : '知道'}`
      return typeof e.payload.before === 'string' ? `${who}的筆記「${e.payload.before}」改成「${f.text}」` : `補上${who}的筆記：${f.text}`
    },
    icon: 'notes',
  },
  /** 玩家刪掉一條筆記：{ npcId, factId, text }。人或筆記不在就什麼都不做；被它取代過的舊筆記不恢復（和撤銷不同） */
  npc_note_deleted: {
    reduce(state, e) {
      const npc = state.npcs[String(e.payload.npcId)]
      const target = npc && findNote(npc, e.payload.factId, e.payload.text)
      if (target) npc.facts = npc.facts.filter((f) => f !== target)
    },
    summary: (e, ctx) => `刪掉${nameOf(ctx, String(e.payload.npcId))}的筆記：${String(e.payload.text)}`,
    icon: 'notes',
  },
  /**
   * 玩家移除一個人（標記，資料留著）：{ npcId, npc }。進行中的場景不能移除參與者（remove_person 會擋），但是這個事件會套到別的版本：
   * 倒回、切換版本可能回到正在和他進行的場景，那個場景跟著結束（少了他接不下去；INV-80）。寫在 reducer 裡，重播才一致
   */
  npc_dismissed: {
    reduce(state, e) {
      const npc = ensure(state, e)
      npc.removed = true
      if (state.scene?.participants.includes(npc.id)) delete state.scene
    },
    summary: (e, ctx) => `移除${nameOf(ctx, String(e.payload.npcId))}：之後不再出現`,
    icon: 'users',
  },
  /** 玩家恢復移除過的人：{ npcId } */
  npc_restored: {
    reduce(state, e) {
      const npc = state.npcs[String(e.payload.npcId)]
      if (npc) delete npc.removed
    },
    summary: (e, ctx) => `恢復${nameOf(ctx, String(e.payload.npcId))}`,
    icon: 'users',
  },
}

// ---- 指令 ----

/** 這個人現在的整份資料（複本）；還沒登場的世界角色照世界包建一份 */
function snapshot(ctx: ModuleContext, id: string): NpcState {
  const npc = ctx.state.npcs[id]
  if (npc) return structuredClone(npc)
  const def = ctx.world.characters[id]!
  return { id, name: def.name, aliases: [...(def.aliases ?? [])], age: def.age, description: def.description, facts: [], origin: 'world' }
}

const idOf = (cmd: Command) => String(cmd.params.npcId ?? '')

/** 不能改這個人時的理由（主角、不認得、已經移除） */
function blocked(ctx: ModuleContext, id: string): string | null {
  if (id === ctx.state.protagonist.id) return '主角的資料不在這裡改'
  if (ctx.state.npcs[id]?.removed) return '這個人已經移除了，先恢復再改'
  return personActive(ctx, id) ? null : GONE
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)

/** 玩家選的地點（id 或名稱）→ id；沒有這個地點時 undefined */
const placeId = (ctx: ModuleContext, ref: unknown) => (typeof ref === 'string' && ref.trim() ? ctx.entities.find('location', ref)[0]?.id : undefined)

/** 作息的一段：{ locationId, days?: 星期的索引[], parts?: 時段 id[] }。玩家在畫面上選的，有一項不對就整個不收 */
function slotOf(ctx: ModuleContext, x: unknown): ScheduleSlot | string {
  if (!isObj(x)) return '作息的格式不對'
  const locationId = placeId(ctx, x.locationId)
  if (!locationId) return x.locationId ? `沒有「${echo(x.locationId)}」這個地點` : '作息要選地點'
  const [days, parts] = [x.days ?? [], x.parts ?? []]
  const week = weekdayNames(ctx.world.calendar).length || 7
  const ids = (ctx.world.dayParts ?? DEFAULT_DAY_PARTS).map((p) => p.id)
  if (!Array.isArray(days) || !days.every((d) => Number.isInteger(d) && d >= 0 && d < week)) return '作息的星期不對'
  if (!Array.isArray(parts) || !parts.every((p) => ids.includes(p))) return '作息的時段不對'
  return { locationId, ...(days.length ? { days: [...new Set<number>(days)].sort((a, b) => a - b) } : {}), ...(parts.length ? { parts: ids.filter((p) => parts.includes(p)) } : {}) }
}

/** edit_person 的參數 → 真的有變的欄位。年齡只由 core/validate.ts 檢查（16 章 §1） */
function personSet(ctx: ModuleContext, cmd: Command): { ok: true; set: PersonSet } | { ok: false; reason: string } {
  const id = idOf(cmd)
  const why = blocked(ctx, id)
  if (why) return { ok: false, reason: why }
  const cur = snapshot(ctx, id)
  const p = cmd.params
  const set: PersonSet = {}
  if (p.name !== undefined) {
    const name = cleanName(p.name, NPC_NAME_MAX)
    if (!nameKey(name)) return { ok: false, reason: '名字不能空白' }
    if (name !== cur.name) set.name = name
  }
  if (p.age !== undefined) {
    const age = typedAge(p.age)
    if (age === undefined) return { ok: false, reason: '年齡要寫數字' }
    const r = checkAge(age)
    if (!r.ok) return { ok: false, reason: r.reason! }
    if (Math.floor(age) !== cur.age) set.age = Math.floor(age)
  }
  if (p.description !== undefined) {
    const description = cut(String(p.description ?? '').trim(), NPC_DESC_MAX)
    if (description !== cur.description) set.description = description
  }
  const name = set.name ?? cur.name
  const old = cur.aliases ?? []
  // 改名時舊的名字留成稱呼（除非玩家自己寫了稱呼）：以前的正文、紀要用的是舊的名字，之後照樣認得是同一個人
  if (p.aliases !== undefined || set.name !== undefined) {
    const aliases = tidyAliases(p.aliases !== undefined ? p.aliases : [...old, cur.name], NPC_NAME_MAX, [name])
    if (JSON.stringify(aliases) !== JSON.stringify(old)) set.aliases = aliases
  }
  const now = routineOf(ctx, id)
  if (p.locationId !== undefined) {
    const at = p.locationId === null || p.locationId === '' ? '' : placeId(ctx, p.locationId)
    if (at === undefined) return { ok: false, reason: `沒有「${echo(p.locationId)}」這個地點` }
    if (at !== (now.locationId ?? '')) set.locationId = at
  }
  if (p.schedule !== undefined) {
    const slots = (Array.isArray(p.schedule) ? p.schedule : [p.schedule]).map((x) => slotOf(ctx, x))
    const bad = slots.find((x) => typeof x === 'string')
    if (bad !== undefined) return { ok: false, reason: bad }
    if (JSON.stringify(slots) !== JSON.stringify(now.schedule ?? [])) set.schedule = slots as ScheduleSlot[]
  }
  return Object.keys(set).length ? { ok: true, set } : { ok: false, reason: '沒有要改的' }
}

const noteText = (v: unknown) => cut(typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '', NPC_FACT_TEXT_MAX)
/** 改完之後是不是「主角不知道」：沒寫就不變 */
const secretOf = (cmd: Command, cur?: NpcFact): boolean => (typeof cmd.params.secret === 'boolean' ? cmd.params.secret : !!cur?.secret)
const noteOf = (ctx: ModuleContext, cmd: Command) => activeFacts(ctx.state.npcs[idOf(cmd)]).find((f) => f.id === cmd.params.factId)

/** 五個指令共用的：只有玩家在畫面上能用、立刻生效 */
const base = { tier: 1 as const, sources: ['ui' as const], instant: true }

export const personCommands: CommandHandler[] = [
  {
    ...base,
    type: 'edit_person',
    label: '改人物資料',
    description: '改一個人物的名字、年齡、描述、稱呼、平常在哪裡',
    params: { npcId: '人物 id', name: '名字', age: '年齡', description: '描述', aliases: '其他稱呼（清單）', locationId: '常駐地點（空字串：不固定）', schedule: '作息（整份取代；空清單：清空）' },
    validate(ctx, cmd) {
      const r = personSet(ctx, cmd)
      return r.ok ? { ok: true } : reject(r.reason)
    },
    resolve(ctx, cmd) {
      const r = personSet(ctx, cmd)
      if (!r.ok) return
      const npc = snapshot(ctx, idOf(cmd))
      ctx.emit('npc_edited', { npcId: npc.id, set: r.set, before: npc.name, npc: { ...npc, ...r.set } })
    },
  },
  {
    ...base,
    type: 'edit_note',
    label: '改人物筆記',
    description: '補上或改寫一條人物筆記',
    params: { npcId: '人物 id', factId: '筆記的 id（省略：補一條新的）', text: '改完的內容', secret: 'true：主角不知道；false：主角知道（省略：不變）' },
    validate(ctx, cmd) {
      const why = blocked(ctx, idOf(cmd))
      if (why) return reject(why)
      const text = noteText(cmd.params.text)
      if (!text) return reject('要寫內容')
      const cur = noteOf(ctx, cmd)
      if (cmd.params.factId !== undefined && !cur) return reject('這一條已經不在了')
      if (cur?.text === text && secretOf(cmd, cur) === !!cur.secret) return reject('沒有要改的')
      if (activeFacts(ctx.state.npcs[idOf(cmd)]).some((f) => f !== cur && f.text === text)) return reject('已經有一樣的一條')
      return { ok: true }
    },
    resolve(ctx, cmd) {
      const npc = snapshot(ctx, idOf(cmd))
      const cur = noteOf(ctx, cmd)
      const text = noteText(cmd.params.text)
      const fact: NpcFact = cur ? { ...structuredClone(cur), text } : { id: `f${ctx.state.nextSeq}`, text, turn: ctx.state.turn, time: ctx.state.time, importance: PLAYER_NOTE_IMPORTANCE }
      if (secretOf(cmd, cur)) fact.secret = true
      else delete fact.secret
      npc.facts = cur ? npc.facts.map((f) => (f.id === cur.id ? fact : f)) : [...npc.facts, fact]
      ctx.emit('npc_note_edited', { npcId: npc.id, fact, ...(cur ? { before: cur.text } : {}), npc })
    },
  },
  {
    ...base,
    type: 'delete_note',
    label: '刪人物筆記',
    description: '刪掉一條人物筆記',
    params: { npcId: '人物 id', factId: '筆記的 id' },
    validate(ctx, cmd) {
      const why = blocked(ctx, idOf(cmd))
      return why ? reject(why) : noteOf(ctx, cmd) ? { ok: true } : reject('這一條已經不在了')
    },
    resolve(ctx, cmd) {
      const cur = noteOf(ctx, cmd)!
      ctx.emit('npc_note_deleted', { npcId: idOf(cmd), factId: cur.id, text: cur.text })
    },
  },
  {
    ...base,
    type: 'remove_person',
    label: '移除人物',
    description: '移除一個人物，之後不再出現',
    params: { npcId: '人物 id' },
    validate(ctx, cmd) {
      const id = idOf(cmd)
      if (id === ctx.state.protagonist.id) return reject('主角不能移除')
      if (ctx.state.npcs[id]?.removed) return reject('這個人已經移除了')
      if (!personActive(ctx, id)) return reject(GONE)
      // 進行中的場景（例：正在傳訊息的對象）少了參與者會接不下去：先結束場景
      const scene = ctx.state.scene
      if (scene?.participants.includes(id)) return reject(`${nameOf(ctx, id)}正在${ctx.scene.def(scene.mode)?.label ?? '進行中的場景'}裡，先結束再移除`)
      return { ok: true }
    },
    resolve: (ctx, cmd) => void ctx.emit('npc_dismissed', { npcId: idOf(cmd), npc: { ...snapshot(ctx, idOf(cmd)), removed: true } }),
  },
  {
    ...base,
    type: 'restore_person',
    label: '恢復人物',
    description: '恢復移除過的人物',
    params: { npcId: '人物 id' },
    validate: (ctx, cmd) => (ctx.state.npcs[idOf(cmd)]?.removed ? { ok: true } : reject('這個人沒有被移除')),
    resolve: (ctx, cmd) => void ctx.emit('npc_restored', { npcId: idOf(cmd) }),
  },
]
