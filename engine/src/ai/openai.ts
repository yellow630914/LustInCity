// OpenAI 相容的 Chat Completions 介面（OpenRouter、本機 LLM 伺服器等）。以 fetch 與 SSE 實作，不依賴 SDK。

import { AiHttpError } from './errors'
import type { ChatRequest, ChatResult, ModelSource, Provider } from './types'

export function createOpenAICompatibleProvider(src: ModelSource, fetchImpl: typeof fetch = fetch): Provider {
  if (!src.baseUrl) throw new Error(`來源「${src.name}」缺少 baseUrl`)
  const url = src.baseUrl.replace(/\/+$/, '') + '/chat/completions'
  return {
    id: src.id,
    async chat(req: ChatRequest): Promise<ChatResult> {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(src.apiKey ? { authorization: `Bearer ${src.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: req.model,
          max_tokens: req.maxTokens,
          stream: true,
          messages: [
            { role: 'system', content: req.system },
            { role: 'user', content: req.user },
          ],
        }),
        signal: req.signal,
      })
      // 狀態碼給 errorBrief 分類（給玩家看的簡短中文）；訊息是原文，留在除錯紀錄（M2-WB-08）
      if (!res.ok || !res.body) throw new AiHttpError(`${src.name}: HTTP ${res.status} ${await res.text().catch(() => '')}`, res.status)
      let text = ''
      let stopReason = 'unknown'
      let model = req.model
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (data === '[DONE]') continue
          try {
            const j = JSON.parse(data)
            if (typeof j.model === 'string') model = j.model
            const choice = j.choices?.[0]
            const delta: unknown = choice?.delta?.content
            if (typeof delta === 'string' && delta) {
              text += delta
              req.onText?.(delta)
            }
            if (choice?.finish_reason) stopReason = String(choice.finish_reason)
          } catch {
            // 不完整或非 JSON 的行：略過
          }
        }
      }
      return { text, stopReason, model, usage: {} }
    },
  }
}
