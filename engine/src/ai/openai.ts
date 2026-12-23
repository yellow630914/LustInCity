// OpenAI 相容的 Chat Completions 介面（OpenRouter、本機 LLM 伺服器等）。以 fetch 與 SSE 實作，不依賴 SDK。

import { cacheBlocks, USER_CACHE_MARKS_MAX } from './cache'
import { AiHttpError, AiRefusal, REFUSAL_STOPS } from './errors'
import type { ChatRequest, ChatResult, ModelSource, Provider } from './types'

/** OpenAI 相容格式的 text 內容區塊；cache_control 是 OpenRouter（Claude、Gemini）與百煉顯式快取的擴充 */
export interface OpenAITextPart {
  type: 'text'
  text: string
  cache_control?: { type: 'ephemeral'; ttl?: '1h' }
}

/**
 * OpenAI 相容路徑的 user 內容（ADR 0034）：要手動標快取的服務（OpenRouter 上的 Claude、Gemini，百煉的千問）用。
 * mark 是這個來源要不要標、標什麼（介面的 cacheMarkFor：null＝不標，{}＝5 分鐘，{ ttl: '1h' }）；
 * 要標而且 userBlocks 可以拆開送時，回傳 text 區塊陣列，標 cache 的塊加 cache_control（最多 maxMarks 個，留最後的）；否則原本的一段文字。
 * - OpenRouter 上的 Claude：和 Anthropic 一樣最多 4 個斷點（system 一個，user 最多 3 個）。
 * - OpenRouter 上的 Gemini：只認最後一個斷點，最後一個是最近正文的結尾（最長的穩定前段），照樣送全部即可。
 * - Gemini、DeepSeek、OpenAI 直連：自動（隱式）快取相同的開頭，不必標；user 依穩定度排好就會受益（ADR 0034）
 */
export function openAIUserContent(
  req: Pick<ChatRequest, 'user' | 'userBlocks'>,
  mark: { ttl?: '1h' } | null,
  maxMarks = USER_CACHE_MARKS_MAX,
): string | OpenAITextPart[] {
  if (!mark) return req.user
  const blocks = cacheBlocks(req, maxMarks)
  if (!blocks) return req.user
  return blocks.map((b) => (b.mark ? { type: 'text', text: b.text, cache_control: { type: 'ephemeral', ...mark } } : { type: 'text', text: b.text }))
}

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
      // 拒絕的話放在自己的欄位（delta.refusal）的服務
      let refusal = ''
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
            if (typeof choice?.delta?.refusal === 'string') refusal += choice.delta.refusal
            if (choice?.finish_reason) stopReason = String(choice.finish_reason)
          } catch {
            // 不完整或非 JSON 的行：略過
          }
        }
      }
      if (refusal || REFUSAL_STOPS.has(stopReason)) throw new AiRefusal({ finish_reason: stopReason, refusal })
      return { text, stopReason, model, usage: {} }
    },
  }
}
