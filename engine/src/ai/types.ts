// AI 服務的抽象層。引擎只認得 Provider 介面；實際的服務（Anthropic、OpenAI 相容、測試用假服務）各自實作。
// 參考 ElondiaRPG 的「模型來源 + 任務路由」：玩家可以設定多個來源，再指定每個任務用哪個來源與模型。

import type { TaskId } from '../prompts/types'

export interface ChatRequest {
  task: TaskId
  model: string
  /** 穩定內容：同一局中幾乎不變，供 prompt 快取 */
  system: string
  /** 每輪變動的內容 */
  user: string
  /**
   * user 切成的幾塊（提示快取用，ADR 0032、0034）：依序接起來就是 user。cache 標在穩定前段的結尾（最多兩處：
   * 開頭區塊＋固定的任務說明＋前情摘要、最近正文的最後一輪）。Anthropic 在那些塊加 cache_control（anthropicUserContent）；
   * OpenAI 相容路徑要手動標的服務用 openAIUserContent；其他服務只用 user
   */
  userBlocks?: UserBlock[]
  maxTokens: number
  /** 思考深度（Anthropic 的 effort）；off：不思考（關不掉的模型用最低的）。不支援的服務忽略 */
  effort?: 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  signal?: AbortSignal
  /** 串流：每收到一段文字就呼叫 */
  onText?: (delta: string) => void
}

/** user 的一塊（ChatRequest.userBlocks） */
export interface UserBlock {
  text: string
  /** 穩定前段的結尾（斷點）：在這一塊結束可以快取的前綴 */
  cache?: boolean
}

export interface ChatUsage {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

export interface ChatResult {
  text: string
  /** end_turn / max_tokens …，原樣保留服務回傳的值。拒答不會回傳：丟 AiRefusal（ai/errors.ts） */
  stopReason: string
  /** 實際服務的模型 */
  model: string
  usage: ChatUsage
}

export interface Provider {
  readonly id: string
  chat(req: ChatRequest): Promise<ChatResult>
}

export type SourceKind = 'anthropic' | 'openai-compatible' | 'fake'

/** 一個模型來源（玩家在設定畫面填寫）。apiKey 只存在玩家本機，不寫進存檔與匯出檔。 */
export interface ModelSource {
  id: string
  name: string
  kind: SourceKind
  /** 省略時用服務預設網址；OpenAI 相容服務必填 */
  baseUrl?: string
  apiKey?: string
}

export interface TaskRoute {
  sourceId: string
  model: string
  maxTokens: number
  effort?: ChatRequest['effort']
}

export interface AiConfig {
  sources: ModelSource[]
  routes: Record<TaskId, TaskRoute>
  /** 送進 prompt 的 context 預算（token，已扣除輸出保留） */
  contextBudget: number
  /**
   * 萃取拆成多個請求、並行送出。省略或 false：合成一個請求（預設）。
   * - 'groups'：依「會不會是同一件事」分三組（錢與約定／人與事／身體與外觀；ADR 0069）。還在量測
   * - true：時空、角色、事件與狀態各一個（ADR 0007）。量過比合成一個差，不建議
   */
  extractionSplit?: boolean | 'groups'
  /** 萃取之後在背景覆盤：正文寫到、沒有記到的，列成「可能沒記到」（ADR 0069）。預設關 */
  extractionAudit?: boolean
}
