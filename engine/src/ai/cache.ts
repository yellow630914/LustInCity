// 提示快取的斷點（ADR 0032、0034）：引擎把 user 切成幾塊（ChatRequest.userBlocks）、標出穩定前段的結尾，
// 各服務的轉接（ai/anthropic.ts、ai/openai.ts，介面的 providers.ts）照這裡挑出要標 cache_control 的塊。

import type { ChatRequest, UserBlock } from './types'

/** 一個請求最多幾個快取斷點（Anthropic；OpenRouter 上的 Claude 同） */
export const CACHE_BREAKPOINTS_MAX = 4
/** user 最多幾個斷點：system 固定佔一個 */
export const USER_CACHE_MARKS_MAX = CACHE_BREAKPOINTS_MAX - 1

/**
 * 可以拆開送的 user 區塊：userBlocks 接起來等於 user、每一塊都有非空白的字（服務不收空白的 text 區塊）時，
 * 回傳每一塊和它要不要標斷點；標了太多時只留最後 max 個（越後面的前段越長）。不符合時 null（照原本送一段文字）
 */
export function cacheBlocks(req: Pick<ChatRequest, 'user' | 'userBlocks'>, max = USER_CACHE_MARKS_MAX): { text: string; mark: boolean }[] | null {
  const blocks: UserBlock[] | undefined = req.userBlocks
  if (!blocks?.length || blocks.map((b) => b.text).join('') !== req.user || blocks.some((b) => !b.text.trim())) return null
  const marked = blocks.flatMap((b, i) => (b.cache ? [i] : []))
  const keep = new Set(max > 0 ? marked.slice(-max) : [])
  return blocks.map((b, i) => ({ text: b.text, mark: keep.has(i) }))
}
