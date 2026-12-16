// 測試與離線開發用的假服務：依任務回傳預先寫好的回應，並記錄收到的請求。

import type { TaskId } from '../prompts/types'
import type { ChatRequest, ChatResult, Provider } from './types'

export type FakeReply = string | ((req: ChatRequest) => string)

export interface FakeProvider extends Provider {
  calls: ChatRequest[]
}

export function createFakeProvider(replies: Partial<Record<TaskId, FakeReply>>, id = 'fake'): FakeProvider {
  const calls: ChatRequest[] = []
  return {
    id,
    calls,
    async chat(req) {
      calls.push(req)
      const r = replies[req.task]
      const text = typeof r === 'function' ? r(req) : (r ?? '')
      // 模擬串流：分幾段送出
      if (req.onText) for (let i = 0; i < text.length; i += 16) req.onText(text.slice(i, i + 16))
      const result: ChatResult = { text, stopReason: 'end_turn', model: req.model, usage: {} }
      return result
    },
  }
}
