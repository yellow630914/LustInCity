// 提示詞組（PromptSet）：玩家可自訂、匯出、匯入的提示詞設定。
// 結構參考 ElondiaRPG 的 prompt set 與 CyberpunkPink 的 cpp-promptset：
// 規則條目可個別開關、文風條目可選擇套用的任務、自訂區塊可插入 system 尾端或 user 前後、
// 正規表示式清理與標籤清理只作用在 AI 輸出。

export const TASK_IDS = ['intent', 'narration', 'extraction', 'summarization', 'crowd'] as const
/**
 * 管線中會呼叫 AI 的任務（01 章 §4、§9）。summarization：一輪最後「整理記憶」的章節摘要（02 章 §2.3）與人物筆記的整理。
 * crowd：旁人的聲音（ADR 0052）：一輪之外請便宜的 AI 寫一批短的字（別人寫的東西、大家的反應），pipeline/crowd.ts。
 * 舊的使用者提示詞組沒有新任務時，loadPromptSet 用預設補上（不必升版本）。
 */
export type TaskId = (typeof TASK_IDS)[number]

export const PROMPTSET_FORMAT = 'lic-promptset'
/**
 * 提示詞組的版本。
 * - 2：預設篇幅改成 1500–2000 字（P-4、ADR 0019）；讀到第 1 版、篇幅還是舊預設（600–1500）的，改用新的預設
 * - 3：意圖解析的輸出格式加上回想線索 recall（ADR 0010）；讀到第 2 版以前、輸出格式還是舊預設的，改用新的預設
 */
export const PROMPTSET_VERSION = 3

/** 一條規則。locked 的規則是引擎運作的前提（例如「判定結果不可改變」），介面不提供關閉。 */
export interface RuleEntry {
  id: string
  name: string
  text: string
  on: boolean
  locked?: boolean
  /**
   * 只放進含這些段的請求（萃取的段：scene / people / events）。萃取拆成三個請求時，每個請求只帶和它的段有關的規則；
   * 合成一個請求時一律帶。省略時每個請求都帶（玩家自己加的規則）。預設規則才有，玩家的提示詞組不能改（P-10 f）。
   * 整理記憶的 records：只給記錄員的規則；模組的工作自己帶角色說明（UpkeepJob.role）時不放
   */
  segments?: string[]
  /**
   * 萃取分組送時（ADR 0069），只記指令的那幾組也要這條：true＝照原文；文字＝改用這個說法（原文提到別組的欄位）。
   * 沒寫的：有 segments 的不放，沒有 segments 的照原文放。預設規則才有，玩家改不到
   */
  commands?: true | string
}

export interface TaskPrompt {
  /** 任務的角色說明，放在 system 最前面 */
  preamble: string
  /** 同一個任務的另外幾種角色說明（只有 crowd：judge 判斷、chat 側欄、person 認識的人、classify 從清單裡選；CrowdDef.kind 選哪一種）。沒有的用 preamble */
  preambles?: Record<string, string>
  rules: RuleEntry[]
  /** 任務的輸出格式說明，放在 user 最後（緊鄰生成位置） */
  outputSpec: string
}

/** 文風條目（14 章）：可同時開多條，依 tasks 決定送到哪些任務。 */
export interface StyleEntry {
  id: string
  name: string
  text: string
  on: boolean
  tasks: TaskId[]
}

export type BlockPosition = 'system_end' | 'user_start' | 'user_end'

/** 玩家自訂的提示詞區塊。 */
export interface CustomBlock {
  id: string
  name: string
  text: string
  on: boolean
  position: BlockPosition
  tasks: TaskId[]
}

/** 正規表示式清理：作用在 AI 的輸出（目前只有正文）。 */
export interface RegexRule {
  id: string
  name: string
  pattern: string
  flags: string
  replace: string
  on: boolean
}

/** 標籤清理：strip 連同內容刪掉（例：<think>…</think>），unwrap 只拿掉標籤保留內容。 */
export interface CleanTag {
  tag: string
  mode: 'strip' | 'unwrap'
  on: boolean
}

export interface PromptSet {
  format: typeof PROMPTSET_FORMAT
  version: number
  id: string
  name: string
  /** 輸出語言，以 {{language}} 帶入 */
  language: string
  /** 敘事人稱，以 {{perspective}} 帶入 */
  perspective: string
  tasks: Record<TaskId, TaskPrompt>
  styles: StyleEntry[]
  blocks: CustomBlock[]
  regex: RegexRule[]
  cleanTags: CleanTag[]
  /** 玩家自訂的巨集變數，以 {{名稱}} 帶入 */
  vars: Record<string, string>
  /** 正文目標字數 */
  narrationLength: { min: number; max: number }
}
