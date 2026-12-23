// 檢索與 context 組裝（01 章 §4 第三步、02 章 §3）：把狀態、記憶、世界書整理成 composePrompt 的輸入。

import type { CharacterTag, NarrativeBrief, TurnRecord } from '../core/types'
import { NARRATIVE_MODE } from '../core/types'
import { chaptersOf, descriptionOf, partLines, PARTS_FIRST_NOTE, personActive, personProfile, STATE_FACTS } from '../modules/core'
import { composePrompt, type ComposedPrompt, type PromptSection } from '../prompts/compose'
import type { PackUnit } from '../prompts/packer'
import type { TaskId } from '../prompts/types'
import { calendarDate, dayPartIndex, formatWorldTime } from '../world/calendar'
import { NARRATOR_ONLY_NOTE, selectLore } from '../world/lore'
import { correctionSections } from './corrections'
import { aboveFloor, memoryUnit, recallMemory, recallTrace } from './memory'
import type { Session } from './session'
import { locationName, locationOf, moduleCtx, personName, promptVars, scanDepthOf, sceneLabel } from './session'

/**
 * 系統區的穩定內容：世界概述、常駐的世界書條目、模組的 setting 片段。
 * 只給敘事的常駐條目只有正文拿得到（selectLore），文字前面加上 NARRATOR_ONLY_NOTE（INV-37、審查 M-1）
 */
export function settingSections(s: Session, task: TaskId, scanText: string): PromptSection[] {
  const out: PromptSection[] = []
  if (s.world.setting.trim()) out.push({ id: 'world', title: '世界', text: s.world.setting })
  for (const e of selectLore(s.world, task, scanText).constant)
    out.push({ id: `lore:${e.id}`, title: e.name, text: e.audience === 'narrator' ? `${NARRATOR_ONLY_NOTE}\n${e.content}` : e.content })
  out.push(...s.kernel.promptFragments(moduleCtx(s), task, 'setting'))
  return out
}

/**
 * 最近一筆說明這個人在哪裡的人物標籤（任何 role），由新到舊找。
 * 遠端場景那一輪（紀要的 sceneMode 是 SceneModeDef.remote 的模式）的 remote 標籤略過：隔空的互動不說明她人在哪裡（決定 D15、INV-74）
 */
function lastTagged(s: Session, id: string): { record: TurnRecord; tag: CharacterTag } | undefined {
  const records = s.state.records
  for (let i = records.length - 1; i >= 0; i--) {
    const record = records[i]!
    const tag = record.characters.find((c) => c.id === id)
    if (tag && !(tag.role === 'remote' && s.kernel.sceneRemote(record.sceneMode))) return { record, tag }
  }
  return undefined
}

/** 人物 id 是不是認得的（敘事建檔的人物或世界包的角色），而且沒有被玩家移除（ADR 0046 §4） */
const knownNpc = (s: Session, id: string) => personActive(s, id)

/**
 * 遠端場景的參與者（SceneModeDef.remote；ADR 0044 §1）：進行中的模式是遠端的時候它的參與者（不認得的 id 濾掉），否則空的。
 * 他們不在主角身邊：presentNpcIds 不含；狀態區另列「遠端的人物」，判定摘要的 remote，記憶檢索照在場打分
 */
export function remoteNpcIds(s: Session): string[] {
  const sc = s.state.scene
  if (!sc || !s.kernel.sceneRemote(sc.mode)) return []
  return sc.participants.filter((id) => knownNpc(s, id))
}

/** 判定摘要的場景與在場的人：判定完之後的場景模式（這一輪進入的就是新的模式；結束的就是一般正文）、在場的人、遠端場景的參與者（不在身邊；ADR 0044 §1） */
export function stageOf(s: Session): Pick<NarrativeBrief, 'sceneMode' | 'participants' | 'remote'> {
  const remote = remoteNpcIds(s)
  return { sceneMode: s.state.scene?.mode ?? NARRATIVE_MODE, participants: presentNpcIds(s), ...(remote.length ? { remote } : {}) }
}

/**
 * 在場的 NPC（判定摘要的 participants、正文與意圖解析的「在場人物」、介面的狀態欄共用；WB-3、ADR 0020）：
 * 1. 進行中的場景模式的參與者（遠端的模式除外：參與者不在身邊，見 remoteNpcIds；ADR 0044 §1）；
 * 2. 上一筆紀要在這個地點標為在場（present）的人；
 * 3. 世界包角色在自己的常駐地點（CharacterDef.locationId）：以萃取最後一次記錄她的那一筆紀要為準——
 *    那一筆和現在在同一個時段（World.dayParts，預設 04 章 §5 的五個時段）時，那一筆在這裡標為在場才算；
 *    標成被提到、遠端聯絡，或在別的地方在場，就是不在這裡。這個時段沒有記錄過她，就在常駐地點（到下一個時段回到常駐地點）。
 *    遠端場景那一輪的 remote 標籤不算記錄（隔空的互動不說明她在哪裡；決定 D15）；一般正文的 remote（她打電話說在別處）照算。
 * 遠端場景進行中時，它的參與者不算在場（2、3 也不算）：同一個人不會同時在「在場人物」與「遠端的人物」
 */
export function presentNpcIds(s: Session): string[] {
  const here = s.state.locationId
  const sc = s.state.scene
  const remote = new Set(remoteNpcIds(s))
  const ids = new Set<string>(sc && !s.kernel.sceneRemote(sc.mode) ? sc.participants : [])
  const records = s.state.records
  const last = records.at(-1)
  if (last?.location === here) for (const c of last.characters) if (c.role === 'present') ids.add(c.id)
  const now = dayPartIndex(s.world.dayParts, s.state.time)
  for (const c of Object.values(s.world.characters)) {
    if (c.locationId !== here || ids.has(c.id)) continue
    const seen = lastTagged(s, c.id)
    if (seen && dayPartIndex(s.world.dayParts, seen.record.time) === now) {
      if (seen.tag.role === 'present' && seen.record.location === here) ids.add(c.id)
    } else ids.add(c.id)
  }
  return [...ids].filter((id) => knownNpc(s, id) && !remote.has(id))
}

/**
 * 狀態區的「地點」一行（ADR 0038 §3）：`地點：名稱（上層的名稱）〔標籤、標籤〕——描述`。上層只寫最近的一層；
 * 沒有上層、沒有標籤、沒有描述的部分省略。標籤是合併後的（Kernel.locationOf；只是描述，INV-56）
 */
export function locationLine(s: Session): string {
  const loc = locationOf(s)
  const parent = loc?.parentId ? locationName(s, loc.parentId) : ''
  const tags = loc?.tags ?? []
  return `地點：${locationName(s)}${parent ? `（${parent}）` : ''}${tags.length ? `〔${tags.join('、')}〕` : ''}${loc?.description ? `——${loc.description}` : ''}`
}

/** 狀態區「遠端的人物」一段的標題與第一行的說明（ADR 0044 §1） */
export const REMOTE_TITLE = '遠端的人物'
export const REMOTE_NOTE = '不在主角身邊'

/** scanText：掃描範圍的文字（世界書用的同一段）；決定主角的哪些部位被提到 */
export function stateSections(s: Session, task: TaskId, brief?: NarrativeBrief, scanText = ''): PromptSection[] {
  const st = s.state
  const pc = st.protagonist
  const about = descriptionOf(pc)
  // 主角的部位只給正文（ADR 0048）；萃取只看得到哪些寫過（extract.ts）
  const looks = task === 'narration' ? partLines(moduleCtx(s), scanText) : []
  const date = calendarDate(s.world.calendar, st.time).label
  const lines = [
    // 星期與日期由世界包的曆法推導（01 章 §3.1）；沒有曆法的世界只有「第 N 天」
    `時間：${formatWorldTime(s.world.calendar, st.time)}${date ? `，${date}` : ''}`,
    locationLine(s),
    `主角：${pc.name}（${pc.age} 歲，${pc.pronouns}）${about ? `\n${about}` : ''}`,
    ...(looks.length && about ? [PARTS_FIRST_NOTE] : []),
    ...looks,
    // 進行中的場景模式（ADR 0014）；一般正文不寫。正文與萃取從判定摘要的「場景」得知，這裡只給意圖解析（P-10：不重複）
    ...(st.scene && task === 'intent' ? [`場景：${sceneLabel(s, st.scene.mode)}`] : []),
  ]
  const out: PromptSection[] = [{ id: 'status', title: '狀態', text: lines.join('\n') }]
  // 場景模式自己的篇幅（ADR 0014）：寫在 user，進出模式時 system 不變（保住快取前綴，P-10）
  const len = task === 'narration' && st.scene ? s.kernel.sceneMode(st.scene.mode)?.length : undefined
  if (len) out.push({ id: 'length', title: '篇幅', text: `這一段是${sceneLabel(s, st.scene!.mode)}：正文約 ${len.min}–${len.max} 字（取代規則裡的篇幅）。` })
  const facts = st.facts.slice(-STATE_FACTS)
  if (facts.length) out.push({ id: 'facts', title: '已知事實', text: facts.map((f) => `- ${f}`).join('\n') })
  const present = presentNpcIds(s)
  // 人物檔案和記憶檢索的人物段同一個寫法（core.people：描述 + 重要度最高的幾條有效事實）；被提到、不在場的人物由記憶檢索提供。
  // 萃取看得到每條事實的 id（筆記可以寫 replaces 取代舊的一條，ADR 0024）；其他任務不帶 id
  const ids = task === 'extraction'
  if (present.length) out.push({ id: 'npcs', title: '在場人物', text: present.map((id) => personProfile(moduleCtx(s), id, { ids })).join('\n\n') })
  // 遠端場景的參與者（ADR 0044 §1）：同一個寫法的人物檔案，另列一段，第一行說明他們不在主角身邊
  const remote = remoteNpcIds(s)
  if (remote.length)
    out.push({ id: 'remote', title: REMOTE_TITLE, text: [`（${sceneLabel(s, st.scene!.mode)}：${REMOTE_NOTE}）`, remote.map((id) => personProfile(moduleCtx(s), id, { ids })).join('\n\n')].join('\n') })
  // 玩家更正過的（ADR 0046 §5）：舊的說法還在最近的正文裡時列出來；萃取看得到筆記的 id。意圖解析不用
  if (task !== 'intent') out.push(...correctionSections(s, recentFloor(s), ids))
  // 各模組的狀態片段（身體、金錢、衣著……）
  out.push(...s.kernel.promptFragments(moduleCtx(s), task, 'state'))
  if (brief) out.push({ id: 'brief', title: '判定摘要（引擎已決定，正文必須一致）', text: renderBrief(s, brief) })
  return out
}

/** 判定摘要的固定一行：主角的重大決定停在選擇點，等玩家開口（ADR 0008） */
export const MAJOR_DECISION_NOTE = '主角的重大決定（越線、改造、簽約、職位變更、借貸……）：上面的結果裡沒有的，正文停在選擇點，等玩家開口，不替主角決定。'

/**
 * 判定摘要的「時間」：這一輪從幾點到幾點（WB-2：一輪跨了一整夜時，正文要知道行程的「今天」是相對哪個時刻）。
 * 終點是判定完的時刻，也就是正文開始的時刻。同一天時終點只寫時刻；舊的判定摘要沒有 start，只寫終點
 */
export function briefTime(s: Session, b: Pick<NarrativeBrief, 'time' | 'start'>): string {
  const cal = s.world.calendar
  const end = formatWorldTime(cal, b.time)
  if (b.start === undefined || b.start === b.time) return end
  const sameDay = calendarDate(cal, b.start).dayNumber === calendarDate(cal, b.time).dayNumber
  return `這一輪從 ${formatWorldTime(cal, b.start)} 到 ${sameDay ? calendarDate(cal, b.time).clock : end}`
}

/** decisionNote：最後加上給正文的「重大決定停在選擇點」那一句（萃取不需要：它有自己的規則，P-10） */
export function renderBrief(s: Session, b: NarrativeBrief, opts: { decisionNote?: boolean } = {}): string {
  // 場景模式寫給人看的名稱（ADR 0014；不寫模式 id）；遠端場景寫出遠端的人（ADR 0044 §1）
  const remote = b.remote?.length ? `（遠端：${b.remote.map((id) => personName(s, id)).join('、')}）` : ''
  const lines = [`場景：${sceneLabel(s, b.sceneMode)}${remote}`, `地點：${b.location}`, `時間：${briefTime(s, b)}`]
  // 上一段正文之後（萃取照正文推進時間時）引擎判定的結果：正文還不知道（ADR 0012、0018）
  if (b.carried?.length) lines.push('上一段正文之後，遊戲判定：', ...b.carried.map((f) => `- ${f}`))
  if (b.facts.length) lines.push('結果：', ...b.facts.map((f) => `- ${f}`))
  else lines.push('結果：沒有需要判定的行動，依玩家輸入自然推進。')
  if (b.rejected?.length) lines.push('沒有發生的行動：', ...b.rejected.map((r) => `- ${r}`))
  if (b.pending?.length) lines.push('等玩家回答、還沒有發生的行動（正文停在這個選擇點，不要寫成已經發生）：', ...b.pending.map((r) => `- ${r}`))
  if (b.hooks?.length) lines.push('可用的劇情鉤子：', ...b.hooks.map((h) => `- ${h}`))
  // 玩家自主權（ADR 0008）：主角的重大決定只能由玩家開口
  if (opts.decisionNote !== false) lines.push(MAJOR_DECISION_NOTE)
  return lines.join('\n')
}

/**
 * 章節產生之後，最近正文保留最後幾輪已經被章節涵蓋的原文（重疊；使用者決定，ADR 0034 §5）：
 * 章節產生後的下一輪，正文模型除了前情摘要，還看得到章節最後 3 輪的原文，接得上前文。
 * 重疊的輪次在一章之內固定（起點只隨最後一章變），不影響快取；它們的紀要被那幾輪的正文蓋掉（turn:n），不重複送
 */
export const RECENT_CHAPTER_OVERLAP = 3

/**
 * 最近正文的起點（ADR 0034）：最後一章涵蓋到第幾輪，往前退 RECENT_CHAPTER_OVERLAP 輪（沒有章節時 0）。
 * 正文只帶這一輪以後的最近正文——章節產生時，它涵蓋的輪次除了最後 RECENT_CHAPTER_OVERLAP 輪，一次讓給章節摘要（前情摘要），
 * 之後只往後加。例：第 1 章壓縮第 1–15 輪，之後的正文從第 13 輪帶起。最新一輪不壓縮（chapterDue），所以至少還有上一輪的正文。
 * 預算不夠時窗從最舊的一端讓（packer 的 window），重疊的輪次也可以讓掉。
 * 只看狀態（這個分支的章節），重生成、Swipe、讀檔後都一樣
 */
export function recentFloor(s: Pick<Session, 'state'>): number {
  const last = chaptersOf(s.state).at(-1)
  return last ? Math.max(0, last.toTurn - RECENT_CHAPTER_OVERLAP) : 0
}

/** 安靜的一輪在「最近的正文」裡的標記（ADR 0038 §5）：AI 知道這一段是引擎的紀錄，不是正文的文風 */
export const QUIET_MARK = '（系統紀錄）'

/**
 * 最近正文裡場景模式那一輪的標記（ADR 0044 §5）：「〔名稱〕」；有遠端的人時「〔名稱：名字、名字〕」。
 * AI 分得出這一段是在哪一種場景裡（例：隔空的對話和當面的對話）
 */
export const SCENE_MARK = (label: string, names: readonly string[] = []) => `〔${label}${names.length ? `：${names.join('、')}` : ''}〕`

/**
 * 最近正文，由新到舊（after：只要這一輪以後的）。載入後蓋掉那一輪的紀要（turn:n；ADR 0010）。
 * 安靜的一輪寫成「（系統紀錄）〈正文〉」，不帶玩家的輸入（它是介面組的「前往……」，事實裡已經有）。
 * 那一輪的紀要（同一輪的最後一筆）在場景模式裡時，第一行是 SCENE_MARK（名字是紀要裡 remote 的人物標籤；ADR 0044 §5）
 */
export function recentUnits(s: Session, after = 0): PackUnit[] {
  // 每一輪的最後一筆紀要
  const byTurn = new Map<number, TurnRecord>()
  for (const r of s.state.records) byTurn.set(r.turn, r)
  const markOf = (turn: number): string => {
    const r = byTurn.get(turn)
    if (!r || !r.sceneMode || r.sceneMode === NARRATIVE_MODE) return ''
    return `${SCENE_MARK(sceneLabel(s, r.sceneMode), r.characters.filter((c) => c.role === 'remote').map((c) => c.name))}\n`
  }
  return [...s.state.narrative].filter((n) => n.turn > after).reverse().map((n) => ({
    id: `nar:${n.versionId}`,
    category: 'recent' as const,
    text: n.quiet ? `${QUIET_MARK}${n.body}` : `${markOf(n.turn)}${n.playerInput ? `> ${n.playerInput}\n\n${n.body}` : n.body}`,
    covers: [`turn:${n.turn}`],
  }))
}

/**
 * 掃描文字（記憶查詢與世界知識的觸發）：玩家輸入 + 最近 scanDepth 輪的正文 + 目前地點（ADR 0025）。
 * 掃描深度 0 時不帶正文；玩家輸入與地點一律在（回想線索與判定結果由檢索另外併進來，pipeline/memory.ts）
 */
export function scanTextFor(s: Session, input: string): string {
  const depth = scanDepthOf(s)
  // slice(-0) 是整個陣列：0 要另外處理
  const recent = depth > 0 ? s.state.narrative.slice(-depth).map((n) => `${n.playerInput}\n${n.body}`) : []
  return [input, ...recent, locationName(s)].join('\n')
}

export interface BuildOptions {
  task: TaskId
  /** user 開頭的固定任務說明（同一局幾乎不變；意圖解析的可用指令、萃取各段要記什麼）：放在快取的前段（ADR 0034） */
  lead?: PromptSection[]
  input: PromptSection[]
  brief?: NarrativeBrief
  scanText: string
  /** 是否載入記憶與最近正文 */
  withMemory?: boolean
  withRecent?: boolean
  /** false：不放狀態區（時間、地點、主角、已知事實、在場人物、模組的狀態片段、判定摘要）；extraState 照放。例：章節摘要只看紀要 */
  withState?: boolean
  /**
   * 最近正文最多帶幾輪（意圖解析）。省略時用窗（正文；ADR 0034）：只帶 recentFloor 以後的輪次（最後一章的最後 RECENT_CHAPTER_OVERLAP 輪起），窗只往後加，
   * 放不下時一次讓出 RECENT_SLIDE_TURNS 輪
   */
  recentMax?: number
  /** 回想線索（ADR 0010）；省略時用判定摘要的 recall */
  focus?: readonly string[]
  extraState?: PromptSection[]
  /** 萃取這個請求含哪些段：規則依段挑（RuleEntry.segments；P-10 f） */
  segments?: readonly string[]
  /** 自己寫的角色說明（ComposeInput.role） */
  role?: string
}

export function buildPrompt(s: Session, o: BuildOptions): ComposedPrompt {
  const windowed = o.withRecent !== false && o.recentMax === undefined
  const recent = o.withRecent === false ? [] : windowed ? recentUnits(s, recentFloor(s)) : recentUnits(s).slice(0, o.recentMax)
  // 記憶檢索（ADR 0010）：掃描文字加上判定結果；回想線索是意圖解析提出的
  const recall =
    o.withMemory === false ? null : recallMemory(s, o.task, { text: [o.scanText, ...(o.brief?.facts ?? [])].join('\n'), focus: o.focus ?? o.brief?.recall ?? [] })
  const prompt = composePrompt({
    task: o.task,
    set: s.prompts,
    vars: promptVars(s),
    setting: settingSections(s, o.task, o.scanText),
    state: [...(o.withState === false ? [] : stateSections(s, o.task, o.brief, o.scanText)), ...(o.extraState ?? [])],
    // 分數不到下限的不載入（釘選的不看下限；ADR 0025）
    memory: recall ? recall.ranked.filter(aboveFloor).map(memoryUnit) : [],
    recent,
    ...(o.lead ? { lead: o.lead } : {}),
    // 正文用窗（ADR 0034）；意圖解析只帶最近幾輪：全部載入時才標最近正文的斷點（ADR 0032）
    recentWindow: windowed,
    recentTotal: o.withRecent === false ? 0 : s.state.narrative.length,
    input: o.input,
    budget: s.ai.config.contextBudget,
    ...(o.segments ? { segments: o.segments } : {}),
    ...(o.role !== undefined ? { role: o.role } : {}),
  })
  if (recall) prompt.recall = recallTrace(recall, prompt.pack)
  return prompt
}
