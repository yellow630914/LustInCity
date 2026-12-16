// 萃取（01 章 §4 第五步、ADR 0007）：照正文記錄這一輪的結果。
//
// 正文寫出來就是結果：合理性在寫正文之前（意圖解析與判定）就決定了，萃取不做合理性審查，只做結構檢查
// （格式、對象存在或照正文新建、時間不倒退、數值夾在範圍內、年齡）。唯一的例外是主角的重大決定（玩家自主權）：
// 正文替主角做了、玩家沒有下令的，不記錄，標在本輪變化（ADR 0008）。
//
// 萃取分三段，各有自己的提示與解析（ExtractionSegment）：
// - 時空（scene）：正文結束時主角在哪裡、幾點了 → 記帳時轉成 arrive / advance_time。
// - 角色（people）：人物標籤、新角色（年齡驗證，16 章 §1）、NPC 筆記。
// - 事件與狀態（events）：narrativeLine、事實、模組的指令、正文替主角做的重大決定。
// 送出方式（ExtractionMode）：combined＝合成一個請求（預設）；split＝每段一個請求、並行送出（AiConfig.extractionSplit）。
// 兩種方式用同一套提示片段與解析，要換只改送出方式。

import { parseJsonLoose } from '../ai/json'
import { checkAge } from '../core/validate'
import type { CharacterTag, Command, NarrativeBrief } from '../core/types'
import type { ExtractionSegmentId } from '../kernel/types'
import type { ComposedPrompt, PromptSection } from '../prompts/compose'
import { buildPrompt, renderBrief } from './context'
import type { Session } from './session'

export type { ExtractionSegmentId }

export interface NewNpc {
  name: string
  age: number
  description: string
}

/** 時空：正文結束時主角在哪裡、幾點了（照正文；沒有寫的欄位省略） */
export interface SceneExtraction {
  /** 地點 id 或名稱（清單上沒有的照正文新建） */
  location?: string
  /** 新地點的一句描述 */
  description?: string
  /** 正文結束時的時刻（HH:MM） */
  time?: string
  /** 跨日時的日子（第幾天、明天……） */
  day?: string
  /** 沒有寫時刻時：從判定摘要的時間算起經過的分鐘數 */
  minutes?: number
}

/** 萃取的結果（各段解析後合併；也是 extraction_parsed 事件的 payload） */
export interface ExtractionData {
  // ---- 時空 ----
  scene: SceneExtraction | null
  // ---- 角色 ----
  characters: { name: string; role: CharacterTag['role'] }[]
  npcNotes: { name: string; note: string }[]
  newNpcs: NewNpc[]
  // ---- 事件與狀態 ----
  narrativeLine: string
  facts: string[]
  /** 萃取器提出的指令：交給指令匯流排，只做結構檢查（ADR 0007） */
  commands: Command[]
  /** 正文替主角做的重大決定（玩家沒有下令）：不記錄，標在本輪變化（ADR 0008） */
  majorDecisions: string[]
}

/** 一個萃取請求 */
export interface ExtractionRequest {
  segments: ExtractionSegmentId[]
  prompt: ComposedPrompt
  raw: string
}

export interface Extraction extends ExtractionData {
  warnings: string[]
  /** 這一輪送出的萃取請求（合成一個請求時只有一個） */
  requests: ExtractionRequest[]
  /** 第一個請求的 prompt（除錯用；合成一個請求時就是全部） */
  prompt: ComposedPrompt
  raw: string
}

/** 萃取的輸入：判定摘要、玩家這一輪的輸入、正文 */
export interface ExtractionInput {
  brief: NarrativeBrief
  body: string
  input: string
}

/** 萃取的一段：自己的提示片段與解析。同一套定義用在合成一個請求與拆成多個請求 */
export interface ExtractionSegment {
  id: ExtractionSegmentId
  title: string
  /** 這一段要記什麼、用哪些 JSON 欄位 */
  render(s: Session, x: ExtractionInput): string
  /** 從 AI 回傳的 JSON 取出這一段的欄位（只讀自己的欄位；合成一個請求時，同一個 JSON 交給每一段） */
  parse(s: Session, j: Record<string, unknown>, warnings: string[]): Partial<ExtractionData>
}

/** 送出方式：combined＝一個請求含所有段；split＝每段一個請求，並行送出 */
export type ExtractionMode = 'combined' | 'split'

const ROLES: CharacterTag['role'][] = ['present', 'mentioned', 'remote']
const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n) : t)
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [])
const strs = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : [])
const hintsFor = (s: Session, seg: ExtractionSegmentId) => s.kernel.extractionHints().filter((h) => (h.segment ?? 'events') === seg)
const hintLines = (s: Session, seg: ExtractionSegmentId) => {
  const hs = hintsFor(s, seg)
  return hs.length ? ['也要注意：', ...hs.map((h) => `- ${h.text}`)] : []
}

// ---- 時空 ----

export const sceneSegment: ExtractionSegment = {
  id: 'scene',
  title: '時空',
  render(s) {
    return [
      '正文結束時，主角在哪裡、幾點了。照正文記錄，不必判斷合不合理（判定在寫正文之前已經做過）；沒有移動、時間也沒有明顯流逝就整個省略。',
      '"scene": {"location": "地點 id（見「所有地點」）；清單上沒有的地點寫正文裡的名稱", "description": "清單上沒有的新地點：一句描述", "time": "正文結束時的時刻 HH:MM（判定摘要的時間是正文開始的時刻）", "day": "跨過午夜時寫第幾天（照「日期與行程」）"}',
      '正文沒有寫出時刻、只說過了多久時，不寫 time，改寫 "minutes": 從判定摘要的時間算起經過的分鐘數。',
      ...hintLines(s, 'scene'),
    ].join('\n')
  },
  parse(_s, j, warnings) {
    const raw = j.scene
    if (raw === undefined || raw === null) return { scene: null }
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      warnings.push('萃取的時空不是物件，沒有記錄')
      return { scene: null }
    }
    const o = raw as Record<string, unknown>
    const scene: SceneExtraction = {}
    if (str(o.location)) scene.location = str(o.location)
    if (str(o.description)) scene.description = str(o.description)
    if (str(o.time)) scene.time = str(o.time)
    if (str(o.day)) scene.day = str(o.day)
    if (o.minutes !== undefined && o.minutes !== null && str(o.minutes) !== '') {
      const m = Number(o.minutes)
      if (Number.isFinite(m)) scene.minutes = Math.round(m)
      else warnings.push(`萃取的經過時間看不懂：${str(o.minutes)}`)
    }
    return { scene: Object.keys(scene).length ? scene : null }
  },
}

// ---- 角色 ----

export const peopleSegment: ExtractionSegment = {
  id: 'people',
  title: '角色',
  render(s) {
    const known = Object.values(s.state.npcs)
      .map((n) => n.name)
      .join('、')
    return [
      `已知角色：${known || '（無）'}`,
      '"characters": [{"name": "姓名", "role": "present|mentioned|remote"}]：本輪出場（present）、被提到（mentioned）、遠端聯絡（remote）的角色。',
      '"newNpcs": [{"name": "姓名", "age": 25, "description": "外貌與身分"}]：第一次出現、有名字、之後可能再見到的角色。',
      '"npcNotes": [{"name": "已知角色姓名", "note": "新得知的事"}]',
      ...hintLines(s, 'people'),
    ].join('\n')
  },
  parse(_s, j, warnings) {
    const newNpcs: NewNpc[] = []
    for (const n of arr(j.newNpcs)) {
      const name = str(n.name)
      if (!name) continue
      const age = typeof n.age === 'string' ? Number(n.age) : n.age
      // 年齡由結構把關（16 章 §1）：不合格的角色不建立
      const check = checkAge(age)
      if (!check.ok) {
        warnings.push(`新角色「${name}」未建立：${check.reason}`)
        continue
      }
      newNpcs.push({ name, age: age as number, description: str(n.description) })
    }
    return {
      characters: arr(j.characters)
        .map((c) => ({ name: str(c.name), role: ROLES.includes(c.role as CharacterTag['role']) ? (c.role as CharacterTag['role']) : 'mentioned' }))
        .filter((c) => c.name),
      npcNotes: arr(j.npcNotes)
        .map((x) => ({ name: str(x.name), note: clip(str(x.note), 40) }))
        .filter((x) => x.name && x.note),
      newNpcs,
    }
  },
}

// ---- 事件與狀態 ----

export const eventsSegment: ExtractionSegment = {
  id: 'events',
  title: '事件與狀態',
  render(s) {
    const cmds = s.kernel.describe('extraction')
    return [
      '"narrativeLine": "這一輪發生了什麼（一句話）"',
      '"facts": ["正文中新揭露、之後需要記得的事實"]',
      ...(cmds
        ? [
            '"commands": [{"type": "指令", "params": {…}}]：正文寫到的其他變化，照正文記錄（判定摘要「結果」裡已經有的不要重複）。可用的指令：',
            cmds,
          ]
        : []),
      ...hintLines(s, 'events'),
      '"majorDecisions": ["一句話"]：正文替主角做了重大決定（越線、改造、簽約、職位變更、借貸……），但判定摘要的結果裡沒有、玩家這一輪也沒有說要做的，寫在這裡，不要用指令記錄。遊戲不會讓它生效，玩家可以重寫這段正文。',
    ].join('\n')
  },
  parse(s, j) {
    return {
      narrativeLine: clip(str(j.narrativeLine), 60),
      facts: strs(j.facts).map((f) => clip(f, 40)),
      commands: arr(j.commands)
        .filter((c) => typeof c.type === 'string' && c.type)
        .map((c, i) => ({
          id: `t${s.state.turn}.x${i + 1}`,
          type: String(c.type),
          params: c.params && typeof c.params === 'object' && !Array.isArray(c.params) ? (c.params as Record<string, unknown>) : {},
          source: 'extraction' as const,
          tier: s.kernel.command(String(c.type))?.tier ?? 2,
        })),
      majorDecisions: strs(j.majorDecisions).map((d) => clip(d, 60)),
    }
  },
}

/** 萃取的分段（依序：時空、角色、事件與狀態） */
export const EXTRACTION_SEGMENTS: ExtractionSegment[] = [sceneSegment, peopleSegment, eventsSegment]

const emptyData = (): ExtractionData => ({ scene: null, characters: [], npcNotes: [], newNpcs: [], narrativeLine: '', facts: [], commands: [], majorDecisions: [] })

/** 一個萃取請求的 prompt：共用的輸入（判定摘要、玩家輸入、正文）＋指定的段 */
export function extractionPrompt(s: Session, x: ExtractionInput, segments: ExtractionSegment[] = EXTRACTION_SEGMENTS): ComposedPrompt {
  const input: PromptSection[] = [
    { id: 'brief', title: '判定摘要', text: renderBrief(s, x.brief) },
    { id: 'player', title: '玩家這一輪的輸入', text: x.input || '（沒有輸入）' },
    { id: 'body', title: '本輪正文', text: x.body },
    ...segments.map((seg) => ({ id: `seg:${seg.id}`, title: `要記錄：${seg.title}`, text: seg.render(s, x) })),
  ]
  return buildPrompt(s, { task: 'extraction', scanText: x.body, withMemory: false, withRecent: false, input })
}

/** 解析一個請求的回應：交給這個請求包含的每一段 */
function parseInto(s: Session, data: ExtractionData, segments: ExtractionSegment[], text: string, warnings: string[]): void {
  const j = parseJsonLoose<Record<string, unknown>>(text)
  if (!j || typeof j !== 'object' || Array.isArray(j)) {
    const which = segments.length === EXTRACTION_SEGMENTS.length ? '' : `（${segments.map((x) => x.title).join('、')}）`
    warnings.push(`萃取${which}的輸出不是 JSON，${which ? '這一段沒有記錄' : '本輪紀要只含引擎事實'}`)
    return
  }
  for (const seg of segments) Object.assign(data, seg.parse(s, j, warnings))
}

export async function extract(s: Session, x: ExtractionInput, signal?: AbortSignal, mode: ExtractionMode = s.ai.config.extractionSplit ? 'split' : 'combined'): Promise<Extraction> {
  const warnings: string[] = []
  const data = emptyData()
  const groups = mode === 'split' ? EXTRACTION_SEGMENTS.map((seg) => [seg]) : [EXTRACTION_SEGMENTS]
  const prompts = groups.map((g) => extractionPrompt(s, x, g))
  const settled = await Promise.allSettled(prompts.map((p) => s.ai.chat('extraction', p, { signal })))
  // 全部失敗才算萃取失敗（正文保留，紀要只用引擎事實）；拆開送時，失敗的段落沒有記錄
  if (settled.every((r) => r.status === 'rejected')) throw (settled[0] as PromiseRejectedResult).reason
  const requests: ExtractionRequest[] = []
  settled.forEach((r, i) => {
    const segs = groups[i]!
    if (r.status === 'rejected') {
      warnings.push(`萃取（${segs.map((x) => x.title).join('、')}）失敗：${(r.reason as Error)?.message ?? r.reason}`)
      return
    }
    requests.push({ segments: segs.map((x) => x.id), prompt: prompts[i]!, raw: r.value.text })
    parseInto(s, data, segs, r.value.text, warnings)
  })
  return { ...data, warnings, requests, prompt: requests[0]?.prompt ?? prompts[0]!, raw: requests.map((r) => r.raw).join('\n') }
}
