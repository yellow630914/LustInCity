// 組裝一個任務的 prompt。
// 快取友善的順序（參考 ElondiaRPG）：system 只放同一局中穩定的內容（任務說明、規則、文風、世界概述、常駐世界書、
// system_end 區塊）；每輪變動的內容（狀態、判定摘要、記憶與世界知識、最近正文、本輪輸入）一律放在 user。
// user 的順序（ADR 0025、探針 P-7）：user_start 區塊 → 最近的正文 → 相關記憶與知識 → 狀態 → 本輪輸入 → user_end 與輸出格式。
// 最近正文一輪只在最後多一段（窗還沒滿時），放在最前面讓「system + 最近正文」成為每輪相同的前綴；每輪都會變的記憶放在它後面。
// 最近正文全部裝得下（窗還沒開始滑動）時另外給 userBlocks：user 切成「開頭區塊＋第一輪正文」「第二輪正文」…「其餘」，
// 標出穩定前段的最後一塊，Anthropic 在那裡加第二個快取斷點（探針 P-7、ADR 0032）。
// composePrompt 不呼叫 AI，可以直接拿來做「提示詞預覽」。

import type { UserBlock } from '../ai/types'
import { estimateTokens, packContext, type PackResult, type PackUnit, DEFAULT_SHARES } from './packer'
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
  /**
   * 最近正文一共有幾段（含呼叫端沒交給裝填的，例：意圖解析只帶最近幾輪）；省略時是 recent 的段數。
   * 載入的段數等於它（最近正文還沒滑動）時才給 userBlocks（提示快取，ADR 0032）
   */
  recentTotal?: number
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
    /**
     * included：載入；covered：已經被最近正文、章節摘要或其他已載入的段涵蓋；low：分數不到下限（沒有釘選的段，ADR 0025）；
     * budget：預算用完沒載入；filtered：被模組過濾
     */
    status: 'included' | 'covered' | 'low' | 'budget' | 'filtered'
    /** filtered 時是哪個掛點（「模組 id.掛點 id」） */
    by?: string
  }[]
}

export interface ComposedPrompt {
  system: string
  user: string
  /**
   * user 切成的幾塊（依序接起來就是 user；提示快取用，探針 P-7、ADR 0032）：開頭的自訂區塊與最近的正文（一輪一塊）是相鄰兩輪之間
   * 不變的前段，最後一塊標 cache；其餘（記憶、狀態、輸入、結尾）是最後一塊。最近正文全部裝得下時才有：
   * 窗開始滑動之後最舊的一輪每輪都換，前段每輪都不同，標了只多付寫入快取的費用
   */
  userBlocks?: UserBlock[]
  pack: PackResult
  /** 檢索紀錄（有載入記憶的 prompt 才有；ADR 0010） */
  recall?: RecallTrace
}

const heading = (title: string, text: string) => `【${title}】\n${text.trim()}`
/** user 裡各部分之間、記憶段之間、最近正文之間的分隔 */
const PART_SEP = '\n\n'
const MEMORY_SEP = '\n\n'
const RECENT_SEP = '\n\n---\n\n'
const MEMORY_TITLE = '相關記憶與知識'
const RECENT_TITLE = '最近的正文'
/** 一類累積內容的框佔的 token：第一段多出「和前一部分的分隔＋標題」，之後每段多出段與段的分隔（探針 P-10） */
const framing = (title: string, sep: string) => ({ head: estimateTokens(PART_SEP + heading(title, '')), sep: estimateTokens(sep) })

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
  // 保護類照 prompt 裡實際的樣子算（各部分之間的分隔也算進去）；記憶與最近正文的標題、分隔由 framing 算
  const fixed = [...head, ...state, ...input, ...tail].filter((x) => x.trim())
  const pack = packContext([system, fixed.join(PART_SEP)], c.memory, c.recent, {
    budget: c.budget,
    shares: DEFAULT_SHARES,
    framing: { memory: framing(MEMORY_TITLE, MEMORY_SEP), recent: framing(RECENT_TITLE, RECENT_SEP) },
  })

  const user: string[] = [...head]
  if (pack.recent.length) user.push(heading(RECENT_TITLE, pack.recent.map((u) => u.text).join(RECENT_SEP)))
  if (pack.memory.length) user.push(heading(MEMORY_TITLE, pack.memory.map((u) => u.text).join(MEMORY_SEP)))
  user.push(...state, ...input, ...tail)
  const text = user.filter((s) => s.trim()).join(PART_SEP)
  const userBlocks = pack.recent.length >= (c.recentTotal ?? c.recent.length) ? stableBlocks(head, pack.recent, text) : undefined
  return { system, user: text, ...(userBlocks ? { userBlocks } : {}), pack }
}

/**
 * 把 user 切成「穩定的前段（開頭區塊＋最近的正文，一輪一塊）」與「其餘」（提示快取，ADR 0032）。
 * 每一塊照 user 裡實際的字切（接起來一定等於 user，對不上就不切）；只有空白的一塊併進前一塊（服務不收空白的區塊）。
 * 一輪一塊：下一輪多一段正文時，這一輪標記的位置仍是區塊的邊界，下一輪往回找得到它
 */
function stableBlocks(head: string[], recent: PackUnit[], user: string): UserBlock[] | undefined {
  if (!recent.length) return undefined
  const kept = head.filter((s) => s.trim())
  const lead = `${kept.length ? kept.join(PART_SEP) + PART_SEP : ''}【${RECENT_TITLE}】\n`
  // heading() 把接起來的正文去掉頭尾空白：每一段的邊界照去掉之後的位置算
  const joined = recent.map((u) => u.text).join(RECENT_SEP)
  const body = joined.trim()
  const shift = joined.length - joined.trimStart().length
  const cuts: number[] = []
  let at = 0
  for (const u of recent.slice(0, -1)) {
    at += u.text.length
    cuts.push(Math.min(body.length, Math.max(0, at - shift)))
    at += RECENT_SEP.length
  }
  const pieces = [0, ...cuts].map((from, i) => body.slice(from, i < cuts.length ? cuts[i] : body.length))
  pieces[0] = lead + pieces[0]
  const stable = pieces.join('')
  if (!user.startsWith(stable)) return undefined
  const blocks: UserBlock[] = []
  for (const p of pieces) {
    if (p.trim() || !blocks.length) blocks.push({ text: p })
    else blocks[blocks.length - 1]!.text += p
  }
  blocks[blocks.length - 1]!.cache = true
  const rest = user.slice(stable.length)
  if (rest.trim()) blocks.push({ text: rest })
  else blocks[blocks.length - 1]!.text += rest
  return blocks
}
