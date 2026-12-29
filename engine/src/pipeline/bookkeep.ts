// 記帳（01 章 §4 第六步、02 章 §2.2.1）：把萃取結果寫成事件，組裝回合紀要。
// 萃取寫入的事件（人物、別名、筆記、事實）記在萃取（extraction）的帳上：玩家可以在「本輪狀態變化」面板撤銷。
//
// 照這個順序記錄：
//   角色（人物的辨識與建檔、別名、出場、筆記；ADR 0009）→ 事實
//   → 萃取的指令交給指令匯流排（ADR 0007，只做結構檢查）：
//     時空的地點（arrive）→ 事件與狀態的指令（標了 early 的先）→ 時空的時間（advance_time，推進到正文結束的時刻；指令已經推進過頭時不再推進）
//   → 新人物的作息（ADR 0078）：放在最後，正文這一輪到了的新地點已經建好，對得上名稱就用它，不另外建一個
// 正文替主角做的重大決定也是這樣記（同一件只記一次、在本輪變化通知玩家，由 kernel 處理；ADR 0068）。
//
// 萃取推進時間之後跑的 tick（與它引起的訂閱）是引擎在正文之後的判定（例：行事曆提醒、行程結束時的缺席判定）：
// 寫進這一輪的紀要，也留給下一輪的判定摘要（Bookkeeping.carry → record_written 的 carry；ADR 0012、0018）。
//
// 人物的辨識（ADR 0009）：名單上的 id → 主角（名字或稱呼）→ 新的人（萃取標 new）→ 名字或別名（正規化後比對）。
// 玩家移除過的人（ADR 0046 §4）不記：寫他的 id，或寫他的名字、稱呼而沒有別人叫這個（主角、名單上的人）時，那一筆與他的筆記都略過、
// 警告一次（提示詞已經說過他離開故事了；不略過的話，正文又提到他的那一輪就會照名字重新建檔）。萃取直接送 create_npc 時由它的檢查擋。
// 都對不上的照正文建檔（create_npc：結構檢查，不合格的在本輪變化標「沒有記錄」；年齡缺少、看不懂或未滿 18 時照 18 歲建立，ADR 0015）。

import { echo } from '../core/text'
import type { CharacterTag, Command, ConfirmationRequest, GameTime, NarrativeBrief, StoryHook, TurnRecord } from '../core/types'
import { MINUTES_PER_DAY } from '../core/types'
import { activeFacts, isProtagonist, nameInUse, NPC_NAME_MAX, personActive, PROTAGONIST_ID, removedNamed } from '../modules/core'
import { tidyAliases } from '../kernel/entities'
import { emptyResolution } from '../kernel/kernel'
import { formatDuration, formatMemoryTime, formatWorldTime } from '../world/calendar'
import type { CalendarDef } from '../world/types'
import { foldText, looksLikeId, nameKey, sameName, spellingIn } from '../world/names'
import type { Extraction, MentionSlot, SceneExtraction } from './extract'
import { DEFAULT_IMPORTANCE } from './memory'
import type { Session } from './session'
import { emit, locationName, moduleCtx } from './session'

export const RECORD_MAX = 130

/** 萃取照正文推進的時間到這麼長（一整天）就在警告裡提醒玩家（WB-2、ADR 0018）：時間推進不能撤銷，要重生成正文 */
export const EXTRACTION_JUMP_WARN = MINUTES_PER_DAY

/** 一輪裡因為新人物的作息建出來的地點最多幾個（ADR 0078）；多的那幾段不記 */
export const SCHEDULE_PLACES_MAX = 3

/** 人物標籤的強弱：同一個人在一輪裡出現好幾次時取最強的（在場 > 遠端 > 被提到） */
const ROLE_RANK: Record<CharacterTag['role'], number> = { present: 3, remote: 2, mentioned: 1 }

interface PeopleResult {
  tags: CharacterTag[]
  rejected: string[]
  warnings: string[]
  /** 這一輪建檔的人（id）與萃取寫的作息 */
  schedules: Map<string, MentionSlot[]>
}

/**
 * 角色一段的記帳（ADR 0009、0024）：辨識每一筆提到的人、建檔、記下新的稱呼、出場；然後是筆記（人物事實）。
 * body：正文（新角色的名字照正文的寫法）
 */
function recordPeople(s: Session, ex: Extraction, body: string): PeopleResult {
  const ctx = moduleCtx(s)
  const turn = s.state.turn
  const out: PeopleResult = { tags: [], rejected: [], warnings: [], schedules: new Map() }
  const tags = new Map<string, CharacterTag>()
  /** 這一輪已經辨識出來的名字 → id（沒有 id 的筆記、同一個人寫了兩次時用） */
  const seen = new Map<string, string>()
  /** 這一輪新建的人：名字 → id（同一個新的人寫了兩次時不重複建檔） */
  const created = new Map<string, string>()
  const known = (id: string | undefined): id is string => !!id && personActive(s, id)
  /** 寫的是玩家移除過的人（id → 警告裡的叫法）：他的 id，或他的名字、稱呼（主角、名單上的人也叫這個時是那個人） */
  const gone = new Map<string, string>()
  const isGone = (x: { id?: string; name?: string }): boolean => {
    if (known(x.id) || x.id === PROTAGONIST_ID) return false
    const p = (x.id ? s.state.npcs[x.id] : undefined) ?? (x.name && !nameInUse(ctx, x.name) ? removedNamed(ctx, x.name) : undefined)
    if (!p) return false
    // 用稱呼對上的寫出正文的叫法：稱呼可能很通用（例：某種職稱），玩家看得出是不是同一個人
    if (!gone.has(p.id)) gone.set(p.id, x.name && !sameName(x.name, p.name) ? `${p.name}（正文叫「${echo(x.name)}」）` : p.name)
    return true
  }
  let n = 0
  for (const m of ex.characters) {
    if (isGone(m)) continue
    // 標成新的人，但是玩家移除過一位叫這個名字的、而名單上（或主角）還有人叫這個（例：在場的人被重複建檔、玩家移除了多的那一位）：
    // 就是還在的那個人，不再建檔一次
    const isNew = !!m.isNew && !(m.name && removedNamed(ctx, m.name))
    // 主角：只記下正文對主角用的新稱呼（aliases）。和主角同名的另一個人要標 new。
    // 名單上的人（世界包還沒登場的也算）的名字或稱呼屬於那個人，不記成主角的稱呼，警告（BND-9、ADR 0019）：
    // 記了之後正文每次寫那個稱呼都會被認成主角
    if (m.id === PROTAGONIST_ID || (!known(m.id) && !isNew && isProtagonist(ctx, m.name))) {
      const pc = s.state.protagonist
      const names: string[] = []
      for (const a of m.aliases) {
        // 已經是主角的名字或稱呼：沒有要記的（tidyAliases 也會去掉）
        const owners = isProtagonist(ctx, a) ? [] : ctx.entities.find('npc', a)
        if (!owners.length) names.push(a)
        else out.warnings.push(`「${echo(a)}」是${owners.map((e) => e.name).join('、')}的${owners.some((e) => sameName(e.name, a)) ? '名字' : '稱呼'}，沒有記成${pc.name}的稱呼`)
      }
      for (const alias of tidyAliases(names, NPC_NAME_MAX, [pc.name], pc.aliases ?? [])) emit(s, 'pc_alias_added', { alias })
      continue
    }
    let id = known(m.id) ? m.id : undefined
    if (!id && !m.name) {
      out.warnings.push(`萃取寫的人物「${echo(m.id)}」不在名單上，沒有記錄`)
      continue
    }
    const key = m.name ? nameKey(m.name) : ''
    if (!id && key) id = isNew ? created.get(key) : seen.get(key)
    // 沒有寫 id、也沒有說是新的人：用名字或別名找（同名的有好幾位時取最近出現的那一位）
    if (!id && !isNew) {
      const hits = ctx.entities.find('npc', m.name)
      if (hits[0]) id = hits[0].id
      if (hits.length > 1) out.warnings.push(`「${echo(m.name)}」有 ${hits.length} 位，萃取沒有寫是哪一位：記在最近出現的那一位`)
    }
    if (!id) {
      // 名單上沒有的人：照正文建檔（結構檢查與年齡在 create_npc；同名時 create_npc 另外發一行提示）
      const cmd: Command = {
        id: `t${turn}.p${++n}`,
        type: 'create_npc',
        params: {
          name: spellingIn(body, m.name!) ?? m.name,
          age: m.age,
          description: m.description ?? '',
          aliases: m.aliases.filter((a) => !isProtagonist(ctx, a) && !ctx.entities.find('npc', a).some((e) => sameName(e.name, a))),
        },
        source: 'extraction',
        tier: 3,
      }
      out.rejected.push(...s.kernel.resolve(ctx, [cmd]).rejected)
      const ev = [...s.state.events].reverse().find((e) => e.type === 'npc_created' && e.causedBy === cmd.id)
      id = (ev?.payload.npc as { id?: string } | undefined)?.id
      if (!id) continue
      if (key) created.set(key, id)
      if (m.schedule) out.schedules.set(id, m.schedule)
    } else {
      if (!s.state.npcs[id]) {
        // 世界設定中的角色第一次登場：建立狀態
        const def = s.world.characters[id]!
        emit(s, 'npc_created', { npc: { id, name: def.name, aliases: [...(def.aliases ?? [])], age: def.age, description: def.description, facts: [], origin: 'world' } })
      }
      // 正文用了名單上沒有的稱呼：記成別名（別人的名字、主角的名字與稱呼不算：萃取的 id 與名字對不上時相信 id）
      const who = id
      const names = [...(m.name ? [spellingIn(body, m.name) ?? m.name] : []), ...m.aliases].filter(
        (a) => !isProtagonist(ctx, a) && !ctx.entities.find('npc', a).some((e) => e.id !== who && sameName(e.name, a)),
      )
      for (const alias of ctx.entities.newAliases('npc', id, names)) emit(s, 'npc_alias_added', { npcId: id, alias })
    }
    if (key) seen.set(key, id)
    if (m.role && (!tags.has(id) || ROLE_RANK[m.role] > ROLE_RANK[tags.get(id)!.role])) tags.set(id, { id, name: s.state.npcs[id]!.name, role: m.role })
  }
  for (const t of tags.values()) if (t.role === 'present') emit(s, 'npc_seen', { npcId: t.id })
  // 人物筆記 → 人物事實（ADR 0024）：同一個人已經有同樣文字的有效事實就不記（不多一行沒有作用的變化）；
  // replaces 要是這個人現在的有效事實（對象存在），對不上時新筆記照記、不取代，警告。
  // 筆記寫給世界包裡還沒登場的角色（角色一段沒有列出他）：先建立他的狀態再記（使用者 2026-12-17，M2-BND-11）；
  // 名單上沒有的 id 或名字和角色一段一樣警告，不靜靜丟掉。主角（pc）不是人物，不記
  for (const raw of ex.npcNotes) {
    // 這一輪才建檔的人還沒有 id：模型常把名字寫在 id（真 AI 量測，2026-12-29）
    const note = raw.id && !raw.name && !known(raw.id) && seen.has(nameKey(raw.id)) ? { ...raw, id: undefined, name: raw.id } : raw
    if (isGone(note)) continue
    if (note.id === PROTAGONIST_ID || (!known(note.id) && isProtagonist(ctx, note.name))) continue
    const id = known(note.id) ? note.id : note.name ? (seen.get(nameKey(note.name)) ?? ctx.entities.find('npc', note.name)[0]?.id) : undefined
    if (!id) {
      out.warnings.push(`萃取寫的人物「${echo(note.id ?? note.name ?? '')}」不在名單上，沒有記錄`)
      continue
    }
    if (!s.state.npcs[id] && s.world.characters[id]) {
      const def = s.world.characters[id]!
      emit(s, 'npc_created', { npc: { id, name: def.name, aliases: [...(def.aliases ?? [])], age: def.age, description: def.description, facts: [], origin: 'world' } })
    }
    const npc = s.state.npcs[id]
    if (!npc) continue
    const same = activeFacts(npc).find((f) => f.text === note.note)
    // 同一句已經有了就不記；原本主角不知道、現在知道了的照記，取代那一條（ADR 0080）
    if (same && !(same.secret && !note.secret && note.replaces === same.id)) continue
    let replaces = note.replaces
    if (replaces !== undefined && !activeFacts(npc).some((f) => f.id === replaces)) {
      out.warnings.push(`萃取說要取代的「${echo(replaces)}」不是${npc.name}現有的筆記：新筆記照記，沒有取代`)
      replaces = undefined
    }
    emit(s, 'npc_noted', { npcId: npc.id, note: note.note, ...(note.importance !== undefined ? { importance: note.importance } : {}), ...(replaces !== undefined ? { replaces } : {}), ...(note.secret ? { secret: true } : {}) })
  }
  if (gone.size) out.warnings.push(`正文又提到你移除過的${[...gone.values()].join('、')}，沒有記錄；要讓這個人回來，可以在人物畫面恢復`)
  out.tags = [...tags.values()]
  return out
}

/**
 * 新人物的作息（ADR 0078）：地點用名單上的（id、名稱或別名），名單上沒有的照正文新建（create_location）；
 * 寫錯的 id、這一輪建太多時那一段不記，警告。一段都沒有就不記，人物照樣在
 */
function recordSchedules(s: Session, { schedules, warnings }: PeopleResult, body: string): void {
  const ctx = moduleCtx(s)
  let made = 0
  const placeOf = ({ place, parentId }: MentionSlot): string | undefined => {
    const hit = ctx.entities.find('location', place)[0]
    if (hit || looksLikeId(place) || made >= SCHEDULE_PLACES_MAX) return hit?.id
    const id = `t${s.state.turn}.w${++made}`
    s.kernel.resolve(ctx, [{ id, type: 'create_location', params: { name: spellingIn(body, place) ?? place, ...(parentId ? { parentId } : {}) }, source: 'extraction', tier: 3 }])
    return ctx.entities.find('location', place)[0]?.id
  }
  for (const [npcId, slots] of schedules) {
    const npc = s.state.npcs[npcId]
    if (!npc) continue
    const schedule = slots.flatMap((x) => {
      const locationId = placeOf(x)
      return locationId ? [{ locationId, ...(x.days ? { days: x.days } : {}), ...(x.parts ? { parts: x.parts } : {}) }] : []
    })
    if (schedule.length < slots.length) warnings.push(`${npc.name}的作息有 ${slots.length - schedule.length} 段沒有對上地點，沒有記下`)
    if (schedule.length) emit(s, 'npc_schedule_set', { npcId, schedule })
  }
}

/** 組裝紀要文字：時間 + 地點 + 人物標籤 + 事實 + narrativeLine，不超過 RECORD_MAX 字。 */
export function assembleRecordText(cal: CalendarDef | undefined, time: number, location: string, chars: CharacterTag[], facts: string[], line: string): string {
  const head = `[${formatMemoryTime(cal, time)}｜${location}${chars.length ? `｜${chars.map((c) => c.name).join('、')}` : ''}]`
  let text = head
  if (line) text += ` ${line}`
  for (const f of facts) {
    const next = `${text}；${f}`
    if (next.length > RECORD_MAX) break
    text = next
  }
  return text.length > RECORD_MAX ? text.slice(0, RECORD_MAX - 1) + '…' : text
}

/** 時空一段 → 萃取的同步指令：地點（arrive）放在最前面，時間（advance_time）放在最後面 */
export function sceneCommands(turn: number, scene: SceneExtraction | null, startTime: GameTime): { move: Command[]; time: Command[] } {
  const cmd = (n: number, type: string, params: Record<string, unknown>): Command => ({ id: `t${turn}.s${n}`, type, params, source: 'extraction', tier: 2 })
  // 地點的標籤（ADR 0038 §3）只跟著到達一起記：沒有寫 location 時不記
  const move = scene?.location
    ? [
        cmd(1, 'arrive', {
          to: scene.location,
          ...(scene.description ? { description: scene.description } : {}),
          ...(scene.aliases?.length ? { aliases: scene.aliases } : {}),
          ...(scene.tags?.length ? { tags: scene.tags } : {}),
          // 新地點的上層（M4-WB-01）；地點已經存在時 arrive 不看它
          ...(scene.parentId ? { parentId: scene.parentId } : {}),
        }),
      ]
    : []
  // 時間從正文開始的時刻（判定摘要的時間，since）算起：和這一輪其他指令推進的時間不重複計算，
  // 其他指令已經推進過頭時不再推進；早於正文開始才算倒退
  const time = scene?.time
    ? [cmd(2, 'advance_time', { time: scene.time, ...(scene.day ? { day: scene.day } : {}), since: startTime })]
    : scene?.minutes !== undefined
      ? [cmd(2, 'advance_time', { minutes: scene.minutes, since: startTime })]
      : []
  return { move, time }
}

export interface Bookkeeping {
  /** 這一輪的回合紀要（還沒寫入；由 turn.ts 以 record_written 事件寫入） */
  record: TurnRecord
  /** 萃取中被拒絕的（指令與建不了的新人物；給正文以外的「本輪狀態變化」，事件日誌另有 command_rejected） */
  rejected: string[]
  /** 萃取指令中等待玩家確認的 */
  pending: ConfirmationRequest[]
  /** 記帳時的警告（例：同名的人有好幾位、萃取寫了名單上沒有的 id、萃取把時間推了一整天以上） */
  warnings: string[]
  /**
   * 留給下一輪判定摘要的（ADR 0012、0018）：萃取推進時間之後 tick 與它引起的訂閱寫的事實（NarrativeBrief.carried）、
   * 記帳時產生的劇情鉤子（例：行事曆提醒；NarrativeBrief.hooks）。由 turn.ts 寫進 record_written 的 payload
   */
  carry: { facts: string[]; hooks: StoryHook[] }
}

/** body：這一輪的正文（新角色的名字照正文的寫法）；省略時取這一輪最後寫入的正文 */
export function bookkeep(s: Session, brief: NarrativeBrief, ex: Extraction | null, body = [...s.state.narrative].reverse().find((n) => n.turn === s.state.turn)?.body ?? ''): Bookkeeping {
  const ctx = moduleCtx(s)
  const turn = s.state.turn
  const startTime = s.state.time
  // 這一輪隔空往來的人（ADR 0062、INV-74）
  const remote = new Set(brief.remote ?? [])
  const warnings: string[] = []
  let people: PeopleResult = { tags: [], rejected: [], warnings: [], schedules: new Map() }
  // 人物與事實的事件引起的訂閱與後續指令（ADR 0012）：寫的事實、被拒絕的也進紀要與本輪變化
  const side = emptyResolution()
  if (ex) {
    s.kernel.judge(ctx, side, () =>
      s.kernel.withCause({ source: 'extraction' }, () => {
        people = recordPeople(s, ex, body)
        // 已經知道的事實不再記一次（撤銷時才不會把原本就知道的事實刪掉）
        for (const f of ex.facts) if (!s.state.facts.includes(f)) emit(s, 'fact_added', { text: f })
      }),
    )
  }
  const nameOf = (id: string) => s.state.npcs[id]?.name ?? s.world.characters[id]?.name ?? id
  // 安靜的一輪沒有萃取（ADR 0038 §5）：人物標籤是判定摘要的在場人物
  const chars: CharacterTag[] = ex ? [...people.tags] : brief.quiet ? brief.participants.map((id) => ({ id, name: nameOf(id), role: 'present' as const })) : []
  // 隔空往來的人（INV-74）：萃取沒有標的（含萃取失敗）補 remote 的人物標籤，記憶檢索撈得到這一輪；標成 remote 的都加 apart：
  // 不說明他人在哪裡。萃取標了在場的照萃取（聊完就去見他了）
  for (const id of remote) if (personActive(s, id) && !chars.some((c) => c.id === id)) chars.push({ id, name: nameOf(id), role: 'remote' })
  for (const c of chars) if (c.role === 'remote' && remote.has(c.id)) c.apart = true
  // 時空的地點：名單上沒有、寫法像 id（loc_n99）的是寫錯的 id，不當成新地點的名稱；和人物一樣只警告（BND-5）
  let sceneEx = ex?.scene ?? null
  if (sceneEx?.location && looksLikeId(sceneEx.location) && !s.kernel.locationOf(ctx, sceneEx.location)) {
    warnings.push(`萃取寫的地點「${echo(sceneEx.location)}」不在名單上，沒有記錄`)
    const { location: _l, aliases: _a, description: _d, tags: _t, parentId: _p, ...rest } = sceneEx
    sceneEx = Object.keys(rest).length ? rest : null
  }
  // 萃取的指令：和意圖解析走同一條匯流排（來源 extraction，只做結構檢查，不再加環境時間）
  const scene = sceneCommands(turn, sceneEx, startTime)
  // 標了 early 的先執行，其餘照萃取寫的順序（ADR 0056 §5）
  const early = (c: Command) => s.kernel.command(c.type)?.early === true
  const cmds = ex ? [...scene.move, ...ex.commands.filter(early), ...ex.commands.filter((c) => !early(c)), ...scene.time] : []
  const exRes = emptyResolution()
  // 萃取推進時間之後的 tick 與它引起的訂閱：引擎在正文之後的判定，分開收（留給下一輪的判定摘要）
  const after = emptyResolution()
  if (cmds.length) {
    const from = s.state.time
    s.kernel.resolve(ctx, cmds, exRes)
    s.kernel.runTicks(ctx, { from, to: s.state.time }, after)
    // 萃取照正文推進了一整天以上：時間推進不能撤銷，提醒玩家可以重生成（WB-2、ADR 0018）
    const jumped = s.state.time - from
    if (jumped >= EXTRACTION_JUMP_WARN)
      warnings.push(`正文讓時間又過了 ${formatDuration(jumped)}（現在 ${formatWorldTime(s.world.calendar, s.state.time)}）；不是你要的，可以重生成這段正文`)
  }
  if (people.schedules.size) s.kernel.judge(ctx, side, () => s.kernel.withCause({ source: 'extraction' }, () => recordSchedules(s, people, body)))
  warnings.unshift(...people.warnings)
  const facts = [...brief.facts, ...(ex?.facts ?? []), ...side.facts, ...exRes.facts, ...after.facts]
  const line = ex?.narrativeLine ?? ''
  // 這一輪的所有事件（判定、正文、萃取）；記錄紀要本身的事件與玩家手動改資料的事件（ADR 0046）除外
  const owned = s.state.events.filter((e) => e.turn === turn && !e.manual)
  // 重要度（02 章 §2.2.1）：萃取的初判，至少是這一輪的事件寫的下限（簽約、改造……由擁有事件的模組寫）
  const importance = Math.max(ex?.importance ?? DEFAULT_IMPORTANCE, ...owned.map((e) => s.kernel.eventImportance(e.type) ?? 1))
  // 紀要的時間與地點是這一輪結束時的（萃取可能照正文移動、推進時間）
  const record: TurnRecord = {
    id: `rec${turn}`,
    turn,
    time: s.state.time,
    location: s.state.locationId,
    sceneMode: brief.sceneMode,
    characters: chars,
    facts,
    narrativeLine: line,
    text: assembleRecordText(s.world.calendar, s.state.time, locationName(s), chars, facts, line),
    ownedEventIds: owned.map((e) => e.id),
    refRecordIds: [],
    status: 'final',
    importance,
  }
  return {
    record,
    rejected: [...people.rejected, ...side.rejected, ...exRes.rejected, ...after.rejected],
    pending: [...side.pending, ...exRes.pending, ...after.pending],
    warnings,
    carry: { facts: after.facts, hooks: [...side.hooks, ...exRes.hooks, ...after.hooks] },
  }
}
