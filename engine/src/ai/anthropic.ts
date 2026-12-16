// Anthropic Messages API（官方 SDK）。
// system 放穩定內容並標記 cache_control，讓同一局的連續呼叫命中 prompt 快取。

import Anthropic from '@anthropic-ai/sdk'
import type { ChatRequest, ChatResult, ModelSource, Provider } from './types'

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
          messages: [{ role: 'user', content: req.user }],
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
