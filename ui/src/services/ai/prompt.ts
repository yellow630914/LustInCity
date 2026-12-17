// 送給 AI 的提示詞（和 ElondiaRPG 的 narrator/prompt.ts 同形）：system 放穩定的內容，user 放這一輪的內容。

import type { UserBlock } from '@engine/ai/types'

export interface PromptSection {
  title: string
  text: string
}

export interface Prompt {
  system: string
  user: string
  /** 引擎切好的 user 區塊（接起來等於 user）；只有 Anthropic 用來加第二個快取斷點 */
  userBlocks?: UserBlock[]
  sections?: PromptSection[]
}
