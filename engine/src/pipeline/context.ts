// 檢索與 context 組裝（01 章 §4 第三步、02 章 §3）：把狀態、記憶、世界書整理成 composePrompt 的輸入。

import type { NarrativeBrief } from '../core/types'
import { composePrompt, type ComposedPrompt, type PromptSection } from '../prompts/compose'
import type { PackUnit } from '../prompts/packer'
import type { TaskId } from '../prompts/types'
import { calendarDate, formatWorldTime } from '../world/calendar'
import { selectLore } from '../world/lore'
import type { Session } from './session'
import { locationName, locationOf, moduleCtx, promptVars, sceneLabel } from './session'

/** 狀態裡帶進 prompt 的事實上限：超過的舊事實改由記憶檢索提供 */
const STATE_FACTS = 20

export function settingSections(s: Session, task: TaskId, scanText: string): PromptSection[] {
  const out: PromptSection[] = []
  if (s.world.setting.trim()) out.push({ id: 'world', title: '世界', text: s.world.setting })
  for (const e of selectLore(s.world, task, scanText).constant) out.push({ id: `lore:${e.id}`, title: e.name, text: e.content })
  out.push(...s.kernel.promptFragments(moduleCtx(s), task, 'setting'))
  return out
}

/** 在場的 NPC：進行中的場景模式的參與者、上一筆紀要標為在場的角色，加上世界設定中位於目前地點的角色。 */
export function presentNpcIds(s: Session): string[] {
  const ids = new Set<string>(s.state.scene?.participants ?? [])
  const last = s.state.records.at(-1)
  if (last?.location === s.state.locationId) for (const c of last.characters) if (c.role === 'present') ids.add(c.id)
  for (const c of Object.values(s.world.characters)) if (c.locationId === s.state.locationId) ids.add(c.id)
  return [...ids].filter((id) => s.state.npcs[id] || s.world.characters[id])
}

function npcProfile(s: Session, id: string): string {
  const n = s.state.npcs[id]
  const def = s.world.characters[id]
  const name = n?.name ?? def?.name ?? id
  const age = n?.age ?? def?.age
  const lines = [`${name}（${age} 歲）：${n?.description || def?.description || ''}`]
  if (n?.notes.length) lines.push(...n.notes.map((x) => `- ${x}`))
  return lines.join('\n')
}

export function stateSections(s: Session, task: TaskId, brief?: NarrativeBrief): PromptSection[] {
  const st = s.state
  const loc = locationOf(s)
  const pc = st.protagonist
  const date = calendarDate(s.world.calendar, st.time).label
  const lines = [
    // 星期與日期由世界包的曆法推導（01 章 §3.1）；沒有曆法的世界只有「第 N 天」
    `時間：${formatWorldTime(s.world.calendar, st.time)}${date ? `，${date}` : ''}`,
    `地點：${locationName(s)}${loc?.description ? `——${loc.description}` : ''}`,
    `主角：${pc.name}（${pc.age} 歲，${pc.pronouns}）${pc.description ? `\n${pc.description}` : ''}`,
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
  if (present.length) out.push({ id: 'npcs', title: '在場人物', text: present.map((id) => npcProfile(s, id)).join('\n\n') })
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
  // 場景模式寫給人看的名稱（ADR 0014；不寫模式 id）
  const lines = [`場景：${sceneLabel(s, b.sceneMode)}`, `地點：${b.location}`, `時間：${briefTime(s, b)}`]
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

const tokenize = (t: string) => {
  // 中文以二字片段比對，英數以詞比對
  const grams = new Set<string>()
  const cjk = t.replace(/[^一-鿿]/g, ' ').split(/\s+/)
  for (const seg of cjk) for (let i = 0; i + 1 < seg.length; i++) grams.add(seg.slice(i, i + 2))
  for (const w of t.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []) grams.add(w)
  return grams
}

/** 記憶檢索：回合紀要依「關鍵詞重疊 + 新近度」打分；觸發的世界書與提到的 NPC 檔案優先。 */
export function memoryUnits(s: Session, task: TaskId, scanText: string, excludeRecent: number): PackUnit[] {
  const units: { u: PackUnit; score: number }[] = []
  for (const e of selectLore(s.world, task, scanText).triggered) {
    units.push({ u: { id: `lore:${e.id}`, category: 'memory', text: `〈${e.name}〉${e.content}` }, score: 100 - e.order / 1000 })
  }
  const present = new Set(presentNpcIds(s))
  for (const n of Object.values(s.state.npcs)) {
    if (!present.has(n.id) && scanText.includes(n.name)) {
      units.push({ u: { id: `npc:${n.id}`, category: 'memory', text: npcProfile(s, n.id) }, score: 50 })
    }
  }
  const q = tokenize(scanText)
  const records = s.state.records
  // 最近幾輪的正文已經原文載入，這幾輪的紀要不必重複
  const cutoff = records.length - excludeRecent
  records.forEach((r, i) => {
    if (i >= cutoff) return
    const g = tokenize(r.text)
    let hit = 0
    for (const x of g) if (q.has(x)) hit++
    const overlap = g.size ? hit / Math.sqrt(g.size) : 0
    const recency = 1 / (1 + (records.length - i) / 10)
    units.push({ u: { id: `rec:${r.id}`, category: 'memory', text: r.text }, score: overlap * 2 + recency })
  })
  return units.sort((a, b) => b.score - a.score).map((x) => x.u)
}

/** 最近正文，由新到舊。 */
export function recentUnits(s: Session): PackUnit[] {
  return [...s.state.narrative].reverse().map((n) => ({
    id: `nar:${n.versionId}`,
    category: 'recent' as const,
    text: n.playerInput ? `> ${n.playerInput}\n\n${n.body}` : n.body,
  }))
}

/** 掃描文字：玩家輸入 + 最近幾段正文 + 目前地點。 */
export function scanTextFor(s: Session, input: string): string {
  const recent = s.state.narrative.slice(-s.world.scanDepth).map((n) => `${n.playerInput}\n${n.body}`)
  return [input, ...recent, locationName(s)].join('\n')
}

export interface BuildOptions {
  task: TaskId
  input: PromptSection[]
  brief?: NarrativeBrief
  scanText: string
  /** 是否載入記憶與最近正文 */
  withMemory?: boolean
  withRecent?: boolean
  extraState?: PromptSection[]
}

export function buildPrompt(s: Session, o: BuildOptions): ComposedPrompt {
  const recent = o.withRecent === false ? [] : recentUnits(s)
  return composePrompt({
    task: o.task,
    set: s.prompts,
    vars: promptVars(s),
    setting: settingSections(s, o.task, o.scanText),
    state: [...stateSections(s, o.task, o.brief), ...(o.extraState ?? [])],
    memory: o.withMemory === false ? [] : memoryUnits(s, o.task, o.scanText, Math.min(recent.length, 3)),
    recent,
    input: o.input,
    budget: s.ai.config.contextBudget,
  })
}
