// Anthropic Messages API（官方 SDK）。
// 提示快取（最多 4 個斷點）：
// - system 放穩定內容並標記 cache_control，讓同一局的連續呼叫命中 prompt 快取。
// - user 有 userBlocks 時（ADR 0032、0034）拆成多個 text 區塊，標 cache 的塊加 cache_control（user 最多 3 個）：
//   開頭區塊＋固定的任務說明＋前情摘要的結尾、最近正文的最後一輪。最近正文一輪一塊：下一輪多一段時，上一輪標記的位置
//   仍是區塊的邊界，往回找得到（20 個區塊以內）；正文那一層換了（窗讓出幾段）時前一層照樣命中。每輪變動的記憶、狀態、輸入在斷點之後。

import Anthropic from '@anthropic-ai/sdk'
import { cacheBlocks } from './cache'
import type { ChatRequest, ChatResult, ModelSource, Provider } from './types'

type TextBlock = { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }

/**
 * user 的內容：userBlocks 可以拆開送時（接起來等於 user、每一塊都有非空白的字）拆成 text 區塊，標 cache 的塊加 cache_control
 * （最多 USER_CACHE_MARKS_MAX 個，加上 system 不超過服務的 4 個）；否則照原本送一段文字
 */
export function anthropicUserContent(req: Pick<ChatRequest, 'user' | 'userBlocks'>): string | TextBlock[] {
  const blocks = cacheBlocks(req)
  if (!blocks) return req.user
  return blocks.map((b) => (b.mark ? { type: 'text', text: b.text, cache_control: { type: 'ephemeral' } } : { type: 'text', text: b.text }))
}

export function createAnthropicProvider(src: ModelSource): Provider {
  const client = new Anthropic({
    apiKey: src.apiKey,
    ...(src.baseUrl ? { baseURL: src.baseUrl } : {}),
    // 這是單機遊戲：金鑰由玩家自己填、只存在玩家本機，因此允許瀏覽器直接呼叫
    dangerouslyAllowBrowser: true,
  })
  return {
    id: src.id,
    async chat(req: ChatRequest): Promise<ChatResult> {
      const stream = client.beta.messages.stream(
        {
          model: req.model,
          max_tokens: req.maxTokens,
          system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: anthropicUserContent(req) }],
          ...(req.effort ? { output_config: { effort: req.effort } } : {}),
          ...(src.fallback !== false ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
        },
        { signal: req.signal },
      )
      if (req.onText) stream.on('text', (delta) => req.onText!(delta))
      const msg = await stream.finalMessage()
      const text = msg.content
        .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('')
      return {
        text,
        stopReason: msg.stop_reason ?? 'unknown',
        model: msg.model,
        usage: {
          inputTokens: msg.usage.input_tokens,
          outputTokens: msg.usage.output_tokens,
          cacheReadTokens: msg.usage.cache_read_input_tokens ?? undefined,
          cacheWriteTokens: msg.usage.cache_creation_input_tokens ?? undefined,
        },
      }
    },
  }
}
