// Anthropic Messages API（官方 SDK）。
// 提示快取（最多 4 個斷點，這裡用 2 個）：
// - system 放穩定內容並標記 cache_control，讓同一局的連續呼叫命中 prompt 快取。
// - user 有 userBlocks 時（探針 P-7、ADR 0032）拆成多個 text 區塊，在穩定前段（開頭的自訂區塊與最近的正文，一輪的正文一塊）
//   的最後一塊標第二個 cache_control。下一輪多一段正文時，上一輪標記的位置仍是區塊的邊界，往回找得到（20 個區塊以內），
//   最近正文那一段讀快取；每輪變動的記憶、狀態、輸入在斷點之後。

import Anthropic from '@anthropic-ai/sdk'
import type { ChatRequest, ChatResult, ModelSource, Provider } from './types'

type TextBlock = { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }

/**
 * user 的內容：userBlocks 接起來等於 user、而且每一塊都有非空白的字時拆成 text 區塊，標 cache 的最後一塊加 cache_control
 * （加上 system 一共 2 個斷點，不超過服務的 4 個）；否則照原本送一段文字（服務不收空白的 text 區塊）
 */
export function anthropicUserContent(req: Pick<ChatRequest, 'user' | 'userBlocks'>): string | TextBlock[] {
  const blocks = req.userBlocks
  if (!blocks?.length || blocks.map((b) => b.text).join('') !== req.user || blocks.some((b) => !b.text.trim())) return req.user
  let at = -1
  blocks.forEach((b, i) => {
    if (b.cache) at = i
  })
  return blocks.map((b, i) => (i === at ? { type: 'text', text: b.text, cache_control: { type: 'ephemeral' } } : { type: 'text', text: b.text }))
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
