// 組裝一個任務的 prompt。
// 快取友善的順序（參考 ElondiaRPG）：system 只放同一局中穩定的內容（任務說明、規則、文風、世界概述、常駐世界書、
// system_end 區塊）；每輪變動的內容（狀態、判定摘要、觸發的世界書、記憶、最近正文、本輪輸入）一律放在 user。
// composePrompt 不呼叫 AI，可以直接拿來做「提示詞預覽」。

import { packContext, type PackResult, type PackUnit, DEFAULT_SHARES } from './packer'
import { renderTemplate, type Vars } from './template'
import type { BlockPosition, PromptSet, TaskId } from './types'

export interface PromptSection {
  id: string
  title: string
  text: string
}

export interface ComposeInput {
  task: TaskId
  set: PromptSet
  /** 巨集變數（player、city、world……）；提示詞組的 vars 會疊在上面 */
  vars: Vars
  /** setting 類：世界概述、常駐世界書（穩定） */
  setting: PromptSection[]
  /** state 類：狀態摘要、判定摘要、在場 NPC（每輪變動，保護類） */
  state: PromptSection[]
  /** memory 類：觸發的世界書、檢索到的回合紀要；已依分數排序 */
  memory: PackUnit[]
  /** recent 類：最近正文；由新到舊 */
  recent: PackUnit[]
  /** 本輪的任務輸入（玩家輸入、要萃取的正文……） */
  input: PromptSection[]
  /** 可用的 context 預算（token） */
  budget: number
  /** 這個請求含哪些段（萃取）：有 RuleEntry.segments 的規則只在有交集時放進來；省略時規則一律放 */
  segments?: readonly string[]
}

/** 記憶檢索的各項分數（0–1；02 章 §3.2、ADR 0010）：關鍵詞相關度、重要度、新近度、人物與地點 */
export interface ScoreParts {
  relevance: number
  importance: number
  recency: number
  entity: number
}

/**
 * 檢索紀錄（ADR 0010）：這一個 prompt 的記憶怎麼挑出來的，給介面的「檢視」。只活在這一輪的結果裡，不進事件與存檔。
 * 文字都是給人看的：人物與地點寫名稱，不寫 id。
 */
export interface RecallTrace {
  query: {
    /** 回想線索：意圖解析的 recall 加上模組補充的（行程……） */
    focus: string[]
    /** 在場的人物（名稱） */
    present: string[]
    /** 被提到、不在場的人物（名稱） */
    mentioned: string[]
    /** 目前地點（名稱） */
    location: string
  }
  /** 全部候選，依排序（被過濾的排最後） */
  items: {
    id: string
    /** record / fact / entity / chapter / knowledge，或模組自訂 */
    kind: string
    /** 段的前 40 字 */
    preview: string
    score: number
    parts: ScoreParts
    pinned: boolean
    /** 入選理由（中文短句，例：「在場：〈名字〉」「回想線索：欠的錢」「重要度 4」） */
    reasons: string[]
    /** included：載入；covered：已經被最近正文、章節摘要或其他已載入的段涵蓋；budget：預算用完沒載入；filtered：被模組過濾 */
    status: 'included' | 'covered' | 'budget' | 'filtered'
    /** filtered 時是哪個掛點（「模組 id.掛點 id」） */
    by?: string
  }[]
}

export interface ComposedPrompt {
  system: string
  user: string
  pack: PackResult
  /** 檢索紀錄（有載入記憶的 prompt 才有；ADR 0010） */
  recall?: RecallTrace
}

const heading = (title: string, text: string) => `【${title}】\n${text.trim()}`

export function composePrompt(c: ComposeInput): ComposedPrompt {
  const { set, task } = c
  const tp = set.tasks[task]
  const vars: Vars = {
    language: set.language,
    perspective: set.perspective,
    minLength: set.narrationLength.min,
    maxLength: set.narrationLength.max,
    ...c.vars,
    ...set.vars,
  }
  const r = (t: string) => renderTemplate(t, vars)
  const blocks = (pos: BlockPosition) =>
    set.blocks.filter((b) => b.on && b.position === pos && b.tasks.includes(task) && b.text.trim()).map((b) => r(b.text))

  // ---- system（directive + setting）----
  const sys: string[] = [r(tp.preamble)]
  const forThis = (x: { segments?: string[] }) => !x.segments || !c.segments || x.segments.some((g) => c.segments!.includes(g))
  const rules = tp.rules.filter((x) => x.on && x.text.trim() && forThis(x))
  if (rules.length) sys.push(heading('規則', rules.map((x, i) => `${i + 1}. ${r(x.text)}`).join('\n')))
  const styles = set.styles.filter((s) => s.on && s.tasks.includes(task) && s.text.trim())
  if (styles.length) sys.push(heading('文風', styles.map((s) => r(s.text)).join('\n\n')))
  for (const s of c.setting) if (s.text.trim()) sys.push(heading(s.title, r(s.text)))
  sys.push(...blocks('system_end'))
  const system = sys.join('\n\n')

  // ---- user：保護類先算，累積類交給 packer ----
  const head = blocks('user_start')
  const state = c.state.filter((s) => s.text.trim()).map((s) => heading(s.title, s.text))
  const input = c.input.filter((s) => s.text.trim()).map((s) => heading(s.title, s.text))
  const tail = [...blocks('user_end'), r(tp.outputSpec)]
  const pack = packContext([system, ...head, ...state, ...input, ...tail], c.memory, c.recent, {
    budget: c.budget,
    shares: DEFAULT_SHARES,
  })

  const user: string[] = [...head]
  if (pack.memory.length) user.push(heading('相關記憶與知識', pack.memory.map((u) => u.text).join('\n\n')))
  if (pack.recent.length) user.push(heading('最近的正文', pack.recent.map((u) => u.text).join('\n\n---\n\n')))
  user.push(...state, ...input, ...tail)
  return { system, user: user.filter((s) => s.trim()).join('\n\n'), pack }
}
