// core.people：人物的建檔、別名、人物事實與最後出現的時間（02 章 §2.4 實體記憶；ADR 0009、0024）。
// 關係數值（12 章）是題材模組，不在這裡；這裡只有質性的事實。
//
// - 人物是 L3 實體（種類 npc）：名字、別名、年齡、描述。新建一律經過 create_npc 的結構檢查（schema、年齡）。
//   年齡缺少、看不懂或未滿 18 時照 18 歲建立（ADR 0015）。
// - 同名的兩個人可以並存（sameName: allow），以 id 區分；萃取要明確說「是新的人」才另外建立（ADR 0009）。
//   新人物和既有人物（名字或別名）或主角同名時，本輪變化多一行提示（npc_name_shared，不擋；ADR 0015）。
// - 別名：世界包寫的，加上正文用過的其他稱呼（萃取回報、記帳時加上）。辨識時名字與別名都先正規化（簡繁、全形、空白）。
// - 主角不是人物實體；正文對主角用的其他稱呼記在 state.protagonist.aliases，辨識人物時排除主角。
// - 人物事實（NpcFact，ADR 0024）：萃取的人物筆記（npc_noted，帶重要度；可以取代一條舊的）、一輪最後的整理
//   （npc_facts_merged，pipeline/maintain.ts 請 AI 整理，AI 的輸出在 payload）。被取代、整理掉的標 supersededBy，
//   不進人物檔案、不進檢索。人物檔案（personProfile）帶重要度最高的 PROFILE_FACTS 條（送給 AI 看的篇幅）；
//   沒排進去的有效事實是記憶檢索的候選（overflowFacts，P-8、ADR 0027；照相關度，不算人物分數，ADR 0032）。整理產生的事實的輪次與時間取它整理的那幾條裡最晚的（P-5）。
//   每條多長、整理成幾條寫在提示詞；這裡只截到安全網 NPC_FACT_TEXT_MAX（ADR 0019、0021）。
// - 貢獻點 personProfile（這個模組收集；ADR 0030）：人物檔案在第一行（名字、年齡、描述）之後，接別的模組對這個人的一行。
//   參數：npcId（人物 id）；值：一行字串（例：relations 的「關係：好感 20、信任 15；欠她 ¥500；她怎麼看你：……」）。
//   不是字串或空白的值略過；依模組順序，一個貢獻一行。
// - 玩家可以直接改（ADR 0046）：名字、年齡、描述、稱呼（edit_person）、筆記（edit_note、delete_note）、移除與恢復
//   （remove_person、restore_person），都是立刻生效的指令，事件標 manual、每個分支都有；寫在 edit.ts。
// - 移除只是標記（NpcState.removed）：不在名單、在場、檢索裡，指令找不到他；名字照樣查得到（紀要、欠款、契約不會露出 id）。
//   要問「這個人還在嗎」用 personActive（別的模組用查詢 core.people.active）。用他的名字或稱呼也不能重新建檔（removedNamed），
//   除非主角或名單上另有人叫這個名字（nameInUse）。
// - 主角的十四個身體部位（ADR 0048）：玩家直接改、萃取記依據、一輪最後的整理工作改寫；收集貢獻點 bodyChanges。寫在 parts.ts。
// - 正文建檔的人物 id 由名字決定（narrativeId）：同一個人在不同版本裡是同一個 id，手動修改才套得到他身上。

import type { EntityKind, EntityRef, GameModule, GameTime, MemoryItem, ModuleContext, NpcFact, NpcState, ScheduleSlot, World } from '../../../kernel'
import { BODY_PARTS, formatMemoryDay, migrateNpc, nameKey, sameName, scheduleProblems, spaceAfter, stableUnit, usualPlace } from '../../../kernel'
import { activeFacts, DEFAULT_FACT_IMPORTANCE, everyName, nameOf, NPC_DESC_MAX, NPC_FACT_TEXT_MAX, NPC_NAME_MAX, personActive, routineOf } from './data'
import { personCommands, personEvents } from './edit'
import { descriptionOf, partCommands, partEvents, partsOf } from './parts'

export { activeFacts, DEFAULT_FACT_IMPORTANCE, NPC_DESC_MAX, NPC_FACT_TEXT_MAX, NPC_NAME_MAX, personActive, routineOf } from './data'
export { PLAYER_NOTE_IMPORTANCE } from './edit'
export {
  BODY_CHANGES_POINT,
  bodyChanges,
  CHANGE_DONE,
  descriptionOf,
  LOOKS_POINT,
  NOTE_BODY_CHANGE_HINT,
  partLine,
  partLines,
  PARTS_FIRST_NOTE,
  partsOf,
  pendingParts,
  partsStatusLine,
  PC_DESC_MAX,
  temporaryLooks,
} from './parts'
export type { BodyChange, BodyPartTexts } from './parts'

export const PEOPLE_ID = 'core.people'
/** 主角在人物名單上的 id（萃取用它回報主角的其他稱呼） */
export const PROTAGONIST_ID = 'pc'
/** 貢獻點：人物檔案的一行（這個模組收集；ADR 0030）。參數 npcId，值是一行字串 */
export const PERSON_PROFILE_POINT = 'personProfile'
/** 名單上給 AI 分辨同名人物的描述長度 */
const HINT_MAX = 16
/**
 * 人物檔案帶幾條有效事實（02 章 §2.4：重要度最高的 8 條）：送給 AI 看的篇幅（打包預算；01 章 §10.3 段的大小在寫入時決定），
 * 不是限制 AI 的輸出
 */
export const PROFILE_FACTS = 8

const npcOf = (p: Record<string, unknown>) => p.npc as NpcState
/** 以字元計的截斷（不切壞代理對） */
const cut = (t: string, n: number) => ([...t].length > n ? [...t].slice(0, n).join('') : t)
const noteOf = (p: Record<string, unknown>) => cut(String(p.note ?? '').trim(), NPC_FACT_TEXT_MAX)
/** 重要度：整數、夾在 1–5（欄位的值域）；看不懂時 fallback */
export function factImportance(v: unknown, fallback = DEFAULT_FACT_IMPORTANCE): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isFinite(n) ? Math.max(1, Math.min(5, Math.round(n))) : fallback
}
const aliasOf = (p: Record<string, unknown>) => String(p.alias ?? '').trim()
const clip = (t: string, n: number) => ([...t].length > n ? `${[...t].slice(0, n).join('')}…` : t)
const hintOf = (age: number, description: string) => [`${age} 歲`, ...(description ? [clip(description, HINT_MAX)] : [])].join('，')
/** 人物（npc）：世界包的角色（還沒登場的也在名單上）與敘事生成的角色 */
export const npcKind: EntityKind = {
  kind: 'npc',
  label: '人物',
  nameMax: NPC_NAME_MAX,
  sameName: 'allow',
  segment: 'people',
  fields: {
    age: { type: 'age', label: '年齡' },
    description: { type: 'text', label: '描述', max: NPC_DESC_MAX },
  },
  list(ctx) {
    // 玩家移除的人不在名單上（世界包的角色有存檔裡的標記，也不會當成還沒登場的又列出來）
    const out: EntityRef[] = Object.values(ctx.state.npcs)
      .filter((n) => !n.removed)
      .map((n) => ({
        id: n.id,
        name: n.name,
        aliases: [...(n.aliases ?? [])],
        hint: hintOf(n.age, n.description),
        origin: n.origin,
        // 最近出現的優先；建了檔還沒出場的在後面
        rank: n.lastSeenTurn ?? -1,
      }))
    for (const c of Object.values(ctx.world.characters)) {
      if (!ctx.state.npcs[c.id]) out.push({ id: c.id, name: c.name, aliases: [...(c.aliases ?? [])], hint: hintOf(c.age, c.description), origin: 'world', rank: -2 })
    }
    return out
  },
}

/** 這個名字是不是主角（名字或正文用過的稱呼） */
export function isProtagonist(ctx: ModuleContext, name: unknown): boolean {
  const pc = ctx.state.protagonist
  return typeof name === 'string' && [pc.name, ...(pc.aliases ?? [])].some((n) => sameName(n, name))
}

/** 這個名字現在有人在用：主角，或名單上的人（名字或稱呼都算；玩家移除過的人不在名單上） */
export function nameInUse(ctx: ModuleContext, name: string): boolean {
  return isProtagonist(ctx, name) || ctx.entities.find('npc', name).length > 0
}

/** 玩家移除過的人裡，名字或稱呼是這個的（先比名字）。還有別人用這個名字時（nameInUse）指的是那個人，由呼叫端先問（ADR 0046 §4） */
export function removedNamed(ctx: ModuleContext, name: string): NpcState | undefined {
  const gone = Object.values(ctx.state.npcs).filter((n) => n.removed)
  return gone.find((n) => sameName(n.name, name)) ?? gone.find((n) => n.aliases?.some((a) => sameName(a, name)))
}

/**
 * 正文建檔的人物 id：由名字決定（同一個存檔、同一個名字得到同一個 id；這個版本裡已經有同名的人時加 _2、_3……）。
 * 兩個版本各自把同一個人建檔時 id 相同，玩家手動改的（人物、筆記、關係、移除）切換版本之後就套到對的人身上（ADR 0046 §2、INV-79）
 */
function narrativeId(ctx: ModuleContext, name: string): string {
  const base = `npc_${Math.floor(stableUnit(ctx.state.seed, `npc:${nameKey(name)}`) * 36 ** 5).toString(36).padStart(5, '0')}`
  let id = base
  for (let n = 2; ctx.state.npcs[id] || ctx.world.characters[id]; n++) id = `${base}_${n}`
  return id
}

/**
 * 給人看的人物名稱：同名的有好幾位時，後面加上描述分辨（例：「小雅（25 歲，咖啡店店員）」）。
 */
export function personLabel(ctx: ModuleContext, id: string): string {
  const name = nameOf(ctx, id)
  const twins = ctx.entities.find('npc', name).filter((e) => sameName(e.name, name))
  if (twins.length < 2) return name
  return `${name}（${twins.find((e) => e.id === id)?.hint ?? id}）`
}

/** 有效事實依重要度高到低、輪次新到舊、產生的順序排（人物檔案取前 PROFILE_FACTS 條） */
function byWeight(npc: Pick<NpcState, 'facts'> | undefined): NpcFact[] {
  const order = new Map((npc?.facts ?? []).map((f, i) => [f, i]))
  return activeFacts(npc).sort((a, b) => b.importance - a.importance || b.turn - a.turn || order.get(a)! - order.get(b)!)
}

/** 依記下的輪次排（同一輪依產生的順序）：讀起來是時間順序（整理產生的事實的輪次是它整理的那幾條裡最晚的，P-5） */
function byTurn(npc: Pick<NpcState, 'facts'> | undefined, facts: NpcFact[]): NpcFact[] {
  const order = new Map((npc?.facts ?? []).map((f, i) => [f, i]))
  return [...facts].sort((a, b) => a.turn - b.turn || order.get(a)! - order.get(b)!)
}

/**
 * 人物檔案要帶的事實：有效事實依重要度高到低、輪次新到舊、產生的順序取前 PROFILE_FACTS 條，再依記下的輪次排
 * （讀起來是時間順序）
 */
export function profileFacts(npc: Pick<NpcState, 'facts'> | undefined): NpcFact[] {
  return byTurn(npc, byWeight(npc).slice(0, PROFILE_FACTS))
}

/**
 * 沒有排進人物檔案的有效事實（P-8）：重要度排在 PROFILE_FACTS 條以後的。它們是記憶檢索的候選（記憶掛點 people），
 * 和這一輪相關時回到 prompt；依記下的輪次排
 */
export function overflowFacts(npc: Pick<NpcState, 'facts'> | undefined): NpcFact[] {
  return byTurn(npc, byWeight(npc).slice(PROFILE_FACTS))
}

/** 人物檔案的第一行：「名字（年齡 歲）：描述」（還沒登場的世界角色用世界包的資料） */
export function personHeadline(ctx: ModuleContext, id: string): string {
  const n = ctx.state.npcs[id]
  const def = ctx.world.characters[id]
  return `${nameOf(ctx, id)}（${n?.age ?? def?.age} 歲）：${n?.description || def?.description || ''}`
}

/** 主角不知道的一條，給 AI 看時放在最前面（ADR 0080） */
export const SECRET_TAG = '（主角不知道）'
export const secretTag = (f: Pick<NpcFact, 'secret'>): string => (f.secret ? SECRET_TAG : '')

const SECRET_NOTE =
  `人物資料裡標著${SECRET_TAG}的，是主角還沒發現的實情，給你鋪陳用：那個人照實情打算、行動，言行可以露出一點不對勁。主角不會想到、也不會說出來；旁白也不直接寫明，另外寫那個人視角的段落除外。這一輪主角真的看到、聽到或查到了，才寫成知道。`

/** 一條事實給 AI 看的寫法：「- 文字（第 N 天）」；ids 時行首加 [id]（萃取用它指出要取代哪一條） */
function factLine(ctx: ModuleContext, f: NpcFact, ids: boolean): string {
  return `- ${ids ? `[${f.id}] ` : ''}${secretTag(f)}${f.text}${f.time !== undefined ? `（${formatMemoryDay(ctx.world.calendar, f.time)}）` : ''}`
}

/** 別的模組對這個人的檔案行（貢獻點 personProfile，ADR 0030）：依模組順序；不是字串或空白的略過 */
export function profileLines(ctx: ModuleContext, id: string): string[] {
  return ctx
    .gather<unknown>(PERSON_PROFILE_POINT, id)
    .map((c) => (typeof c.value === 'string' ? c.value.trim() : ''))
    .filter(Boolean)
}

/** 地點的 id → 名單上的地點（世界包的、正文建的）；不在了是 undefined */
const placeById = (ctx: ModuleContext, id: string | undefined): EntityRef | undefined => (id ? ctx.entities.find('location', id).find((x) => x.id === id) : undefined)

/** 有作息的人這個時段平常不在這裡時，寫出在哪（ADR 0077）：主角在家喊她，AI 才知道她在上班。沒有作息的人沒有這一行 */
function usualLine(ctx: ModuleContext, id: string): string[] {
  const r = routineOf(ctx, id)
  if (!r.schedule) return []
  const at = placeById(ctx, usualPlace(ctx.world, r, ctx.state.time))
  return at && at.id !== ctx.state.locationId ? [`這個時段平常在：${at.name}`] : []
}

const scheduleOf = (p: Record<string, unknown>) => p.schedule as ScheduleSlot[]

/**
 * 人物檔案：第一行「名字（年齡 歲）：描述」，接著別的模組的檔案行（貢獻點 personProfile，例：關係），
 * 再接重要度最高的 PROFILE_FACTS 條有效事實（依產生的順序）。
 * prompt 的「在場人物」（保護類）與記憶檢索的人物段共用同一個寫法。opts.ids：每條事實前面加 id（萃取的 prompt 用）
 */
export function personProfile(ctx: ModuleContext, id: string, opts: { ids?: boolean } = {}): string {
  return [personHeadline(ctx, id), ...usualLine(ctx, id), ...profileLines(ctx, id), ...profileFacts(ctx.state.npcs[id]).map((f) => factLine(ctx, f, !!opts.ids))].join('\n')
}

/** 世界資料的問題：開局名單與常駐地點指到不存在的（玩家停用或改掉之後會有；遊戲略過，只提醒） */
function peopleDataProblems(world: World): string[] {
  const out: string[] = []
  for (const id of world.start?.npcIds ?? []) if (!world.characters[id]) out.push(`開局名單的 ${id} 不是世界包的人物`)
  for (const c of Object.values(world.characters)) {
    if (c.locationId && !world.locations[c.locationId]) out.push(`${c.name}的所在地 ${c.locationId} 不存在`)
    out.push(...scheduleProblems(world, c))
  }
  return out
}

/** 最後一次出現（任何角色標籤）的紀要時間；沒有時 undefined */
function lastSeenAt(ctx: ModuleContext, id: string): GameTime | undefined {
  const records = ctx.state.records
  for (let i = records.length - 1; i >= 0; i--) if (records[i]!.characters.some((c) => c.id === id)) return records[i]!.time
  return undefined
}

export const peopleModule: GameModule = {
  id: PEOPLE_ID,
  name: '人物',
  tier: 'core',
  chapter: '02 章 §2.4',
  entities: [npcKind],
  checkData: peopleDataProblems,
  events: {
    ...personEvents,
    ...partEvents,
    npc_created: {
      reduce(state, e) {
        const npc = structuredClone(npcOf(e.payload))
        npc.aliases ??= []
        // 舊存檔的事件（M2 之前）寫的是 notes：轉成 facts（ADR 0024）
        migrateNpc(npc)
        state.npcs[npc.id] = npc
      },
      // 世界設定的角色第一次登場不算變化；敘事生成的新角色列出來，可以撤銷（萃取可能誤建）
      summary: (e) => (npcOf(e.payload).origin === 'narrative' ? `新人物：${npcOf(e.payload).name}（${npcOf(e.payload).age} 歲）` : null),
      icon: 'userPlus',
      undo: (ctx, e) => void ctx.emit('npc_removed', { npcId: npcOf(e.payload).id }),
      // 玩家親手改過這個人之後不能撤銷（會連玩家改的一起丟；不要他就直接移除，ADR 0046）
      canUndo: (ctx, e) => {
        const id = npcOf(e.payload).id
        return npcOf(e.payload).origin === 'narrative' && !!ctx.state.npcs[id] && !ctx.state.events.some((x) => x.manual && x.payload.npcId === id)
      },
    },
    npc_removed(state, e) {
      delete state.npcs[String(e.payload.npcId)]
    },
    /**
     * 新人物和既有人物（名字或別名）或主角同名：{ npcId, name, with: 'npc' | 'pc' }（ADR 0015）。
     * 只是提示（本輪變化的一行），不改狀態、不擋建立、不能撤銷（撤銷新人物時這一行留著，說的是建立當時的事）
     */
    npc_name_shared: {
      reduce: () => {},
      summary: (e) => `新人物「${String(e.payload.name)}」和${e.payload.with === 'pc' ? '主角' : '既有人物'}同名`,
      icon: 'users',
    },
    /** 正文對這個人用了新的稱呼：{ npcId, alias }（ADR 0009） */
    npc_alias_added: {
      reduce(state, e) {
        const npc = state.npcs[String(e.payload.npcId)]
        const alias = aliasOf(e.payload)
        if (npc && alias && !(npc.aliases ?? []).includes(alias)) npc.aliases = [...(npc.aliases ?? []), alias]
      },
      summary: (e, ctx) => `${spaceAfter(nameOf(ctx, String(e.payload.npcId)))}又叫「${aliasOf(e.payload)}」`,
      icon: 'link',
      undo: (ctx, e) => void ctx.emit('npc_alias_removed', { npcId: e.payload.npcId, alias: aliasOf(e.payload) }),
      canUndo: (ctx, e) => !!ctx.state.npcs[String(e.payload.npcId)]?.aliases?.includes(aliasOf(e.payload)),
    },
    npc_alias_removed(state, e) {
      const npc = state.npcs[String(e.payload.npcId)]
      if (npc) npc.aliases = (npc.aliases ?? []).filter((a) => a !== aliasOf(e.payload))
    },
    /** 正文對主角用了新的稱呼：{ alias }。之後辨識人物時，這個稱呼指的是主角 */
    pc_alias_added: {
      reduce(state, e) {
        const alias = aliasOf(e.payload)
        const pc = state.protagonist
        if (alias && !(pc.aliases ?? []).includes(alias)) pc.aliases = [...(pc.aliases ?? []), alias]
      },
      summary: (e, ctx) => `${spaceAfter(ctx.state.protagonist.name)}又叫「${aliasOf(e.payload)}」`,
      icon: 'link',
      undo: (ctx, e) => void ctx.emit('pc_alias_removed', { alias: aliasOf(e.payload) }),
      canUndo: (ctx, e) => !!ctx.state.protagonist.aliases?.includes(aliasOf(e.payload)),
    },
    pc_alias_removed(state, e) {
      state.protagonist.aliases = (state.protagonist.aliases ?? []).filter((a) => a !== aliasOf(e.payload))
    },
    /**
     * 人物筆記：{ npcId, note, importance?, replaces? }（ADR 0024；M2 之前的事件只有 npcId 與 note，照樣重播）。
     * 新增一條事實（id = f + 事件序號）；同一個人已經有同樣文字的有效事實就不加。replaces 是這個人的一條有效事實時，
     * 那一條標成被這一條取代。文字只截到安全網
     */
    npc_noted: {
      reduce(state, e) {
        const npc = state.npcs[String(e.payload.npcId)]
        const text = noteOf(e.payload)
        if (!npc || !text) return
        npc.facts ??= []
        // 同樣文字、只是主角知道了（replaces 指著那一條）：照記
        if (activeFacts(npc).some((f) => f.text === text && f.id !== e.payload.replaces)) return
        const id = `f${e.seq}`
        npc.facts.push({ id, text, turn: e.turn, time: e.at, importance: factImportance(e.payload.importance), ...(e.payload.secret === true ? { secret: true as const } : {}) })
        const old = typeof e.payload.replaces === 'string' ? npc.facts.find((f) => f.id === e.payload.replaces && f.id !== id && !f.supersededBy) : undefined
        if (old) old.supersededBy = id
      },
      summary: (e, ctx) => {
        const id = `f${e.seq}`
        const old = ctx.state.npcs[String(e.payload.npcId)]?.facts?.find((f) => f.supersededBy === id && f.id === e.payload.replaces)
        return `${nameOf(ctx, String(e.payload.npcId))}：${e.payload.secret === true ? SECRET_TAG : ''}${noteOf(e.payload)}${old ? (old.secret && e.payload.secret !== true ? `（主角知道了${old.text === noteOf(e.payload) ? '' : `，取代：${old.text}`}）` : `（取代：${old.text}）`) : ''}`
      },
      icon: 'notes',
      undo: (ctx, e) => void ctx.emit('npc_note_removed', { npcId: e.payload.npcId, factId: `f${e.seq}` }),
      // 已經被取代或整理掉的不能撤銷（整理過的內容裡已經有它）；玩家改寫過的也不能（文字不一樣了；要拿掉就直接刪，ADR 0046）
      canUndo: (ctx, e) => !!ctx.state.npcs[String(e.payload.npcId)]?.facts?.some((f) => f.id === `f${e.seq}` && !f.supersededBy && f.text === noteOf(e.payload)),
    },
    /** 移除一條事實：{ npcId, factId }（M2 之前的事件是 { npcId, note }：照文字找）。被它取代的事實恢復成有效的 */
    npc_note_removed(state, e) {
      const npc = state.npcs[String(e.payload.npcId)]
      if (!npc) return
      npc.facts ??= []
      const note = noteOf(e.payload)
      const id = typeof e.payload.factId === 'string' ? e.payload.factId : (activeFacts(npc).find((f) => f.text === note) ?? npc.facts.find((f) => f.text === note))?.id
      if (!id) return
      npc.facts = npc.facts.filter((f) => f.id !== id)
      // 被它取代的恢復成有效的；已經有同樣文字的有效事實時不恢復成第二條，改成被那一條取代（INV-38，M2-BND-12）
      for (const f of npc.facts) {
        if (f.supersededBy !== id) continue
        const twin = npc.facts.find((g) => g !== f && !g.supersededBy && g.text === f.text)
        if (twin) f.supersededBy = twin.id
        else delete f.supersededBy
      }
    },
    /** 正文建檔的人平常在哪裡（ADR 0078）：{ npcId, schedule }。撤銷時 schedule 是空的 */
    npc_schedule_set: {
      reduce(state, e) {
        const npc = state.npcs[String(e.payload.npcId)]
        if (!npc) return
        const schedule = structuredClone(scheduleOf(e.payload))
        if (schedule.length) npc.schedule = schedule
        else delete npc.schedule
      },
      summary: (e, ctx) => {
        const places = [...new Set(scheduleOf(e.payload).map((x) => placeById(ctx, x.locationId)?.name).filter(Boolean))]
        return places.length ? `${spaceAfter(nameOf(ctx, String(e.payload.npcId)))}平常在${places.join('、')}` : null
      },
      icon: 'clock',
      undo: (ctx, e) => void ctx.emit('npc_schedule_set', { npcId: e.payload.npcId, schedule: [] }),
      // 玩家改過的不能撤銷（會蓋掉玩家改的）
      canUndo: (ctx, e) => JSON.stringify(ctx.state.npcs[String(e.payload.npcId)]?.schedule) === JSON.stringify(e.payload.schedule),
    },
    npc_seen(state, e) {
      const npc = state.npcs[String(e.payload.npcId)]
      if (!npc) return
      npc.lastSeenTurn = e.turn
      npc.lastSeenTime = e.at
    },
    /**
     * 整理人物筆記（一輪的最後，pipeline/maintain.ts；ADR 0024、0027）：
     * { npcId, merged: 事實 id[], facts: { text, importance, from?: 事實 id[] }[] }。
     * 新事實的 id = f + 事件序號 + _第幾條（1 起）。from（整理自哪幾條；ADR 0027 之後的事件一律有這個欄位，可以是空的）：
     * mergedFrom＝from 裡屬於 merged 的（沒有時是整個 merged），輪次與時間取 mergedFrom 裡最晚的那一條（P-5）。
     * 之前的事件沒有 from：mergedFrom＝merged，輪次與時間是整理的那一輪（照舊，重播一致）。
     * merged 裡的有效事實標成被「第一條把它列在 mergedFrom 的新事實」取代（沒有的話第一條新事實）。
     * AI 的輸出在 payload，重播不呼叫 AI。整理記憶的流程，不是狀態變化：沒有摘要、不能撤銷
     */
    npc_facts_merged(state, e) {
      const npc = state.npcs[String(e.payload.npcId)]
      if (!npc) return
      npc.facts ??= []
      const merged = Array.isArray(e.payload.merged) ? e.payload.merged.map(String) : []
      const sources = (ids: string[]) => npc.facts.filter((f) => ids.includes(f.id))
      const made: NpcFact[] = (Array.isArray(e.payload.facts) ? (e.payload.facts as { text?: unknown; importance?: unknown; from?: unknown }[]) : [])
        .map((x) => ({ text: cut(String(x?.text ?? '').trim(), NPC_FACT_TEXT_MAX), importance: factImportance(x?.importance), from: x?.from }))
        .filter((x) => x.text)
        .map((x, i) => {
          const base = { id: `f${e.seq}_${i + 1}`, text: x.text, importance: x.importance }
          if (!Array.isArray(x.from)) return { ...base, turn: e.turn, time: e.at, mergedFrom: [...merged] }
          const own = [...new Set(x.from.map(String))].filter((id) => merged.includes(id))
          const from = own.length ? own : [...merged]
          const src = sources(from)
          // 有主角不知道的就整條算不知道（提示詞請 AI 不要混在一起）；沒寫整理自哪幾條時，全部都是才算
          const secret = src.length > 0 && (own.length ? src.some((f) => f.secret) : src.every((f) => f.secret))
          const times = src.map((f) => f.time).filter((t): t is GameTime => t !== undefined)
          return { ...base, turn: src.length ? Math.max(...src.map((f) => f.turn)) : e.turn, ...(times.length ? { time: Math.max(...times) } : {}), mergedFrom: from, ...(secret ? { secret: true as const } : {}) }
        })
      if (!made.length) return
      for (const f of npc.facts) if (merged.includes(f.id) && !f.supersededBy) f.supersededBy = (made.find((m) => m.mergedFrom?.includes(f.id)) ?? made[0]!).id
      npc.facts.push(...made)
    },
  },
  prompt: [
    {
      // 只給正文；沒有這種筆記時不出現（ADR 0080）
      id: 'core.people.secret',
      title: '主角不知道的事',
      placement: 'state',
      order: 890,
      render: (ctx) => (Object.values(ctx.state.npcs).some((n) => !n.removed && activeFacts(n).some((f) => f.secret)) ? SECRET_NOTE : null),
    },
  ],
  commands: [
    ...personCommands,
    ...partCommands,
    {
      // L3 新實體（01 章 §3.3）：正文裡第一次出現的角色。萃取的「角色」一段用它建檔（記帳時送出）
      type: 'create_npc',
      tier: 3,
      label: '新人物',
      description: '正文裡第一次出現、有名字的角色',
      params: { name: '名字', age: '年齡', description: '身分、外貌、性格與習慣', aliases: '其他稱呼（清單）' },
      // 用法寫在萃取的「角色」一段；意圖解析不必建人物
      unlisted: true,
      // 在 App 裡認識了新的人（ADR 0062）
      afterApp: true,
      validate(ctx, cmd) {
        // 結構檢查：名字、別名、描述的長度，年齡（16 章 §1：缺少、看不懂或未滿 18 時照 18 歲，ADR 0015）
        const r = ctx.entities.check('npc', cmd.params)
        if (!r.ok) return { ok: false, severity: 'reject', reason: r.reason }
        const { name, aliases, fields } = r.draft
        // 玩家移除過的人不重新建檔（ADR 0046 §4、INV-80）：他的名字或稱呼，而且沒有別人叫這個
        const gone = nameInUse(ctx, name) ? undefined : removedNamed(ctx, name)
        if (gone) return { ok: false, severity: 'reject', reason: `${sameName(gone.name, name) ? gone.name : `「${name}」（${gone.name}）`}是你移除過的人，可以在人物畫面恢復` }
        const fixed = { name, age: fields.age, description: fields.description ?? '', aliases }
        return JSON.stringify(fixed) === JSON.stringify(cmd.params) ? { ok: true } : { ok: false, severity: 'clamp', reason: '整理人物資料', fixed: { ...cmd, params: fixed } }
      },
      resolve(ctx, cmd) {
        const p = cmd.params
        const name = String(p.name)
        const id = narrativeId(ctx, name)
        // 同名提示（建立之前查，才不會找到自己）
        const shared = isProtagonist(ctx, name) ? 'pc' : ctx.entities.find('npc', name).length ? 'npc' : null
        ctx.emit('npc_created', {
          npc: { id, name, aliases: [...((p.aliases as string[]) ?? [])], age: Number(p.age), description: String(p.description ?? ''), facts: [], origin: 'narrative' },
        })
        if (shared) ctx.emit('npc_name_shared', { npcId: id, name, with: shared })
      },
    },
  ],
  queries: {
    /** 依 id、名字或別名找人物（同名的全部回傳，最近出現的在前） */
    find: (ctx, ref) => ctx.entities.find('npc', ref),
    /** 給人看的名稱（同名的加上描述分辨）；存檔與世界包都沒有這個人時沒有值（由呼叫的模組決定寫什麼，不要寫出 id）。移除的人照樣有名字 */
    label: (ctx, id) => (ctx.state.npcs[String(id)] || ctx.world.characters[String(id)] ? personLabel(ctx, String(id)) : undefined),
    /** 這個人還在嗎（認得、沒有被玩家移除；personActive）：要讓他出現、列他出來之前先問 */
    active: (ctx, id) => personActive(ctx, String(id)),
    /** 這個時段平常在哪個地點（id；常駐地點與作息，ADR 0077、0078）；不固定時沒有值。正文寫他在別處時不管（那個看紀要） */
    usualPlace: (ctx, id) => usualPlace(ctx.world, routineOf(ctx, String(id)), ctx.state.time),
    /** 他被叫過的每一個名字（不重複）：現在的名字與其他稱呼、世界包寫的、玩家改名之前的。認舊正文裡的名字用；不是給人看的（那個用 label） */
    names: (ctx, id) => everyName(ctx, String(id)),
    /** 這個名字是不是主角 */
    isProtagonist: (ctx, name) => isProtagonist(ctx, name),
    /** 人物檔案（給 AI 看的寫法）：(id, { ids?: boolean }) → 字串 */
    profile: (ctx, id, opts) => personProfile(ctx, String(id), (opts as { ids?: boolean } | undefined) ?? {}),
    /** 主角身體各部位的文字（有寫的才有；依固定順序）：[{ id, name, text }]。別的模組要描述她的樣子時用 */
    parts: (ctx) => {
      const texts = partsOf(ctx.state.protagonist)
      return BODY_PARTS.flatMap((p) => (texts[p.id] ? [{ id: p.id, name: p.name, text: texts[p.id]! }] : []))
    },
    /** 主角的「背景與其他」（分出部位之後剩下的） */
    description: (ctx) => descriptionOf(ctx.state.protagonist),
    /** 有效的事實（複本，依產生的順序） */
    facts: (ctx, id) => activeFacts(ctx.state.npcs[String(id)]).map((f) => structuredClone(f)),
  },
  // kernel 與管線要用的人物名稱（ADR 0017）：不認得的 id 回傳 undefined，由 kernel 退回 id
  services: {
    personLabel: (ctx, id) => (ctx.state.npcs[id] || ctx.world.characters[id] ? personLabel(ctx, id) : undefined),
  },
  memory: [
    {
      // 被提到、不在場的人物的檔案（02 章 §2.4、§3）。在場的已經在狀態區（保護類），不重複。
      // 重要度＝有效事實的最高重要度（沒有事實時 3）；時間＝最後一次在場（沒有在場過時用最後一次被標進人物標籤的紀要）。
      // 在場與被提到的人，沒有排進檔案的有效事實（overflowFacts）各自是一段候選（P-8、ADR 0027）：和這一輪相關時照分數回到 prompt。
      // 那個人在場或被提到只決定它是不是候選，不再算人物分數；相關度只比對事實本身的文字（不含名字與日子）。
      // 否則人物分數加上新近度就過了分數下限，只要那個人在場，重要度最低的幾條每輪都送（M2-WB-07、ADR 0032）。
      // 比對文字不含名字，回想線索裡那個人的名字與稱呼也不算（cueOmit）：線索「向阿Ken借的兩百元」對「林夏曾開口向他借兩百元」
      // 不再被名字的二字詞稀釋；名字也不放回比對文字——那樣提到他的每一輪、帶他名字的每個線索都讓他的每一條「相關」（M2-WB-12、ADR 0033）
      id: 'people',
      collect(ctx, q) {
        const known = (id: string) => personActive(ctx, id)
        const profiles = q.mentioned
          .filter((id) => !q.present.includes(id) && known(id))
          .map((id): MemoryItem => {
            const n = ctx.state.npcs[id]
            const time = n?.lastSeenTime ?? lastSeenAt(ctx, id)
            const act = activeFacts(n)
            const importance = act.length ? Math.max(...act.map((f) => f.importance)) : DEFAULT_FACT_IMPORTANCE
            return { id: `ent:${id}`, kind: 'entity', text: personProfile(ctx, id), importance, ...(time !== undefined ? { time } : {}), entities: [id] }
          })
        const extra = [...new Set([...q.present, ...q.mentioned])].filter(known).flatMap((id) => {
          const names = [nameOf(ctx, id), ...(ctx.state.npcs[id]?.aliases ?? [])]
          return overflowFacts(ctx.state.npcs[id]).map(
            (f): MemoryItem => ({
              id: `nf:${id}:${f.id}`,
              kind: 'fact',
              text: `${nameOf(ctx, id)}：${secretTag(f)}${f.text}${f.time !== undefined ? `（${formatMemoryDay(ctx.world.calendar, f.time)}）` : ''}`,
              matchText: f.text,
              cueOmit: names,
              importance: f.importance,
              ...(f.time !== undefined ? { time: f.time } : {}),
              reasons: [`人物檔案以外：${nameOf(ctx, id)}`],
            }),
          )
        })
        return [...profiles, ...extra]
      },
    },
  ],
}
