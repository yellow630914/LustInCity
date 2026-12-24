// 組裝一個任務的 prompt。
// 快取友善的順序（參考 ElondiaRPG）：system 只放同一局中穩定的內容（任務說明、規則、文風、世界概述、常駐世界書、
// system_end 區塊）；每輪變動的內容（狀態、判定摘要、記憶與世界知識、最近正文、本輪輸入）一律放在 user。
// user 依穩定度排（ADR 0034，取代 ADR 0025 決定 8 的順序）：
//   user_start 區塊 → 固定的任務說明（lead：意圖解析的可用指令、萃取各段要記什麼）→ 前情摘要（釘選的章節，約 15 輪才變）
//   →〔斷點〕→ 最近的正文（只往後加）→〔斷點〕→ 相關記憶與知識 → 狀態 → 本輪輸入 → user_end 與輸出格式。
// userBlocks 把 user 切成幾塊、標出斷點（Anthropic 的 cache_control，OpenAI 相容路徑見 ai/openai.ts）：
// 正文那一層換了（窗讓出幾段、新的一章）時，前面那一層照樣命中。
// composePrompt 不呼叫 AI，可以直接拿來做「提示詞預覽」。

import type { UserBlock } from '../ai/types'
import { estimateTokens, packContext, type PackResult, type PackUnit, DEFAULT_SHARES, RECENT_SLIDE_TURNS, RECENT_WINDOW_SHARE } from './packer'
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
  /**
   * user 開頭的固定任務說明（保護類；ADR 0034）：同一局幾乎不變的部分（意圖解析的可用指令、萃取各段要記什麼），
   * 放在 user_start 區塊之後、前情摘要之前，和它們一起是第一個快取斷點之前的前段
   */
  lead?: PromptSection[]
  /** state 類：狀態摘要、判定摘要、在場 NPC（每輪變動，保護類） */
  state: PromptSection[]
  /** memory 類：觸發的世界書、檢索到的回合紀要；已依分數排序 */
  memory: PackUnit[]
  /** recent 類：最近正文；由新到舊 */
  recent: PackUnit[]
  /**
   * 最近正文以窗裝填（正文；ADR 0034）：recent 是可以載入的全部（呼叫端已經去掉章節涵蓋的輪次，只留最後幾輪當重疊），窗只往後加，
   * 放不下時一次讓出 RECENT_SLIDE_TURNS 段；最近正文的最後一段標斷點
   */
  recentWindow?: boolean
  /**
   * 沒有用窗時（意圖解析只帶最近幾輪）：最近正文一共有幾段（含呼叫端沒交給裝填的）；省略時是 recent 的段數。
   * 載入的段數等於它（還沒開始滑動）時最近正文的最後一段才標斷點（ADR 0032）
   */
  recentTotal?: number
  /** 本輪的任務輸入（玩家輸入、要萃取的正文……） */
  input: PromptSection[]
  /** 可用的 context 預算（token） */
  budget: number
  /** 這個請求含哪些段（萃取、自己帶角色說明的整理記憶）：有 RuleEntry.segments 的規則只在有交集時放進來；省略時規則一律放 */
  segments?: readonly string[]
  /** 這個請求只記指令（萃取分組，ADR 0069）：規則照 RuleEntry.commands 挑與換說法 */
  commandsOnly?: boolean
  /** 用任務的哪一種角色說明（TaskPrompt.preambles 的鍵）；省略或沒有那一種時用 preamble */
  preamble?: string
  /** 自己寫的角色說明（可以用 {{city}} 這些變數）：取代任務的那一段。任務預設的規則要不要跟著，由 segments 決定 */
  role?: string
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
   * user 切成的幾塊（依序接起來就是 user；提示快取用，ADR 0032、0034），最多兩個斷點（cache）：
   * 1. 開頭區塊＋固定的任務說明＋前情摘要（一塊，結尾標 cache）；
   * 2. 最近的正文一輪一塊（下一輪多一段時，這一輪標的位置仍是區塊的邊界），最後一塊標 cache——用窗的正文一律標，
   *    沒用窗的只在全部載入時標；
   * 其餘（記憶、狀態、輸入、結尾）是最後一塊。沒有任何斷點時省略
   */
  userBlocks?: UserBlock[]
  pack: PackResult
  /** 檢索紀錄（有載入記憶的 prompt 才有；ADR 0010） */
  recall?: RecallTrace
}

/** 沒有標題的段（title 是空字串）只有內容 */
const heading = (title: string, text: string) => (title ? `【${title}】\n${text.trim()}` : text.trim())
/** user 裡各部分之間、記憶段之間、最近正文之間的分隔 */
const PART_SEP = '\n\n'
const MEMORY_SEP = '\n\n'
const RECENT_SEP = '\n\n---\n\n'
const MEMORY_TITLE = '相關記憶與知識'
const RECENT_TITLE = '最近的正文'
/** 釘選的記憶（最近 3 章的摘要）自己一個部分，放在最近的正文前面（ADR 0034） */
export const PINNED_TITLE = '前情摘要'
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
  const sys: string[] = [r(c.role ?? ((c.preamble !== undefined && tp.preambles?.[c.preamble]) || tp.preamble))]
  const forThis = (x: { segments?: string[] }) => !x.segments || !c.segments || x.segments.some((g) => c.segments!.includes(g))
  const texts = tp.rules
    .filter((x) => x.on && x.text.trim() && (c.commandsOnly ? !!x.commands || !x.segments : forThis(x)))
    .map((x) => (c.commandsOnly && typeof x.commands === 'string' ? x.commands : x.text))
  if (texts.length) sys.push(heading('規則', texts.map((x, i) => `${i + 1}. ${r(x)}`).join('\n')))
  const styles = set.styles.filter((s) => s.on && s.tasks.includes(task) && s.text.trim())
  if (styles.length) sys.push(heading('文風', styles.map((s) => r(s.text)).join('\n\n')))
  for (const s of c.setting) if (s.text.trim()) sys.push(heading(s.title, r(s.text)))
  sys.push(...blocks('system_end'))
  const system = sys.join('\n\n')

  // ---- user：保護類先算，累積類交給 packer ----
  const sections = (xs: PromptSection[]) => xs.filter((s) => s.text.trim()).map((s) => heading(s.title, s.text))
  const head = blocks('user_start')
  const lead = sections(c.lead ?? [])
  const state = sections(c.state)
  const input = sections(c.input)
  const tail = [...blocks('user_end'), r(tp.outputSpec)]
  // 保護類照 prompt 裡實際的樣子算（各部分之間的分隔也算進去）；記憶、前情摘要與最近正文的標題、分隔由 framing 算
  const fixed = [...head, ...lead, ...state, ...input, ...tail].filter((x) => x.trim())
  // 穩定的部分（窗的上限只用它算，ADR 0034）：system、開頭區塊、固定的任務說明、結尾
  const stable = estimateTokens(system) + estimateTokens([...head, ...lead, ...tail].filter((x) => x.trim()).join(PART_SEP))
  const pack = packContext([system, fixed.join(PART_SEP)], c.memory, c.recent, {
    budget: c.budget,
    shares: DEFAULT_SHARES,
    framing: { memory: framing(MEMORY_TITLE, MEMORY_SEP), recent: framing(RECENT_TITLE, RECENT_SEP), pinned: framing(PINNED_TITLE, MEMORY_SEP) },
    ...(c.recentWindow ? { window: { step: RECENT_SLIDE_TURNS, share: RECENT_WINDOW_SHARE, stable } } : {}),
  })

  // 釘選的段（載入順序是新的先）依時間由舊到新寫；其餘記憶依分數
  const pinned = pack.memory.filter((u) => u.pinned).reverse()
  const others = pack.memory.filter((u) => !u.pinned)
  const u = new UserText()
  for (const x of [...head, ...lead]) u.add(x)
  if (pinned.length) u.add(heading(PINNED_TITLE, pinned.map((x) => x.text).join(MEMORY_SEP)))
  // 第一個斷點：開頭區塊、固定的任務說明、前情摘要
  u.cut(true)
  if (pack.recent.length) {
    const stableRecent = !!c.recentWindow || pack.recent.length >= (c.recentTotal ?? c.recent.length)
    u.addRecent(pack.recent.map((x) => x.text), stableRecent)
  }
  if (others.length) u.add(heading(MEMORY_TITLE, others.map((x) => x.text).join(MEMORY_SEP)))
  for (const x of [...state, ...input, ...tail]) u.add(x)
  const userBlocks = u.blocks()
  return { system, user: u.text, ...(userBlocks ? { userBlocks } : {}), pack }
}

/**
 * 一邊接 user 的文字、一邊記下切塊的位置（ADR 0034）。各部分以 PART_SEP 接起來（只有空白的部分不接）；
 * cut 在目前的結尾切一刀（cache：這一刀是斷點）。切出來的塊照 user 裡實際的字，接起來一定等於 user（INV-41）
 */
class UserText {
  text = ''
  private cuts: { at: number; cache: boolean }[] = []

  add(part: string) {
    if (!part.trim()) return
    this.text += (this.text ? PART_SEP : '') + part
  }

  /** 在目前的結尾切一刀；cache：這一刀是斷點 */
  cut(cache: boolean) {
    if (this.text) this.cutAt(this.text.length, cache)
  }

  private cutAt(at: number, cache: boolean) {
    const last = this.cuts.at(-1)
    if (last && at <= last.at) {
      if (at === last.at) last.cache ||= cache
      return
    }
    this.cuts.push({ at, cache })
  }

  /**
   * 最近的正文：一個部分（【最近的正文】＋各輪以 RECENT_SEP 接起來，頭尾去掉空白）。
   * mark 時一輪一塊（每一輪的結尾切一刀，下一塊從分隔開始）、最後一刀是斷點；heading() 去掉了頭尾的空白，切的位置照去掉之後算
   */
  addRecent(texts: string[], mark: boolean) {
    const joined = texts.join(RECENT_SEP)
    this.add(heading(RECENT_TITLE, joined))
    if (!mark) return
    const body = joined.trim()
    const bodyStart = this.text.length - body.length
    const shift = joined.length - joined.trimStart().length
    let at = 0
    for (const t of texts.slice(0, -1)) {
      at += t.length
      this.cutAt(bodyStart + Math.min(body.length, Math.max(0, at - shift)), false)
      at += RECENT_SEP.length
    }
    this.cut(true)
  }

  /** 切好的塊：只有空白的一塊併進前一塊（服務不收空白的區塊）；沒有任何斷點時 undefined */
  blocks(): UserBlock[] | undefined {
    if (!this.cuts.some((x) => x.cache)) return undefined
    const bounds = this.cuts.filter((x) => x.at > 0)
    if (!bounds.length || bounds.at(-1)!.at < this.text.length) bounds.push({ at: this.text.length, cache: false })
    const out: UserBlock[] = []
    let from = 0
    let carry = ''
    for (const { at, cache } of bounds) {
      const piece = carry + this.text.slice(from, at)
      from = at
      carry = ''
      if (!piece.trim()) {
        const prev = out.at(-1)
        if (prev) {
          prev.text += piece
          if (cache) prev.cache = true
        } else carry = piece
        continue
      }
      out.push(cache ? { text: piece, cache: true } : { text: piece })
    }
    if (out.map((x) => x.text).join('') !== this.text || !out.some((x) => x.cache)) return undefined
    return out
  }
}
