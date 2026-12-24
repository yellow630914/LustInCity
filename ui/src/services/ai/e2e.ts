// e2e 測試模式：只有 window.__LIC_E2E__ 存在時才啟用（Playwright 用 page.addInitScript 設定）。
// - 劇本模式（有 replies）：假的 AI 依劇本回應，結果固定，用來驗畫面與流程。
// - 真 AI + 測試模組（沒有 replies）：AI 照設定走，只多載入引擎的測試模組。

import { AiRouter, defaultAiConfig } from '@engine/ai/router'
import { createFakeProvider } from '@engine/ai/fake'
import type { ChatRequest, Provider } from '@engine/ai/types'

export interface E2eScript {
  /** 劇本模式：每個任務依序回傳的文字（用完之後一直回傳最後一個）。沒有 replies 時 AI 照設定走（真 AI） */
  replies?: Partial<Record<'intent' | 'narration' | 'extraction' | 'summarization' | 'crowd', string[]>>
  /** 新遊戲的存檔種子（固定擲骰的結果用）；省略時隨機 */
  seed?: number
  /** 是否載入引擎的測試模組（預設 true＝只載入精力模組；'all'＝全部的測試模組） */
  fixtures?: boolean | 'all' | 'feed' | 'clash' | 'story'
  /** 旁人的聲音每一行之間隔幾毫秒（看邊寫邊出的樣子） */
  crowdDelay?: number
  /** 列在裡面的任務先卡著不回（測進行中、停止用）；拿掉之後照常回 */
  hold?: string[]
  /** 劇本模式下每次呼叫 AI 的紀錄（介面寫入，測試讀） */
  calls?: { task: string; user: string }[]
}

declare global {
  interface Window {
    __LIC_E2E__?: E2eScript
  }
}

export const e2eScript = (): E2eScript | null => (typeof window !== 'undefined' ? window.__LIC_E2E__ ?? null : null)

let cached: AiRouter | null = null

/** 劇本裡的 {{id:文字}}：換成這次提示詞裡「[編號] 文字」那一行的編號（編號由引擎給，劇本不寫死） */
function fillIds(reply: string, req: ChatRequest): string {
  return reply.replace(/\{\{id:(.+?)\}\}/g, (all, text: string) => {
    const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const found = `${req.system}\n${req.user}`.match(new RegExp(`\\[([^\\]\\s]+)\\] ${escaped}(?=（|$)`, 'm'))
    return found?.[1] ?? all
  })
}

/** 整個頁面只建一次：讀檔、refresh() 會重建 session，劇本要接著往下走，不能從頭開始 */
export function e2eRouter(contextBudget: number): AiRouter {
  if (cached) return cached
  const script = window.__LIC_E2E__!
  const seq = (task: 'intent' | 'narration' | 'extraction' | 'summarization' | 'crowd', fallback: string) => {
    const replies = script.replies?.[task]?.length ? script.replies[task]! : [fallback]
    let i = 0
    return (req: ChatRequest) => {
      const s = window.__LIC_E2E__
      if (s) (s.calls ??= []).push({ task, user: req.user })
      return fillIds(replies[Math.min(i++, replies.length - 1)]!, req)
    }
  }
  const provider = createFakeProvider(
    { intent: seq('intent', '{"commands":[]}'), narration: seq('narration', '{}'), extraction: seq('extraction', '{}'), summarization: seq('summarization', '{"text":"（這一章的摘要）","keyFacts":[]}'), crowd: seq('crowd', '') },
    'anthropic',
  )
  // 旁人的聲音：有設 crowdDelay 時一行一行慢慢給（停下時不再給）
  const slow: Provider = {
    id: provider.id,
    async chat(asked) {
      // 認識的人的訊息用正文的模型寫（CrowdDef.by）：劇本裡仍算旁人的聲音
      const req = asked.task === 'narration' && asked.system.includes('用手機傳給主角的訊息') ? { ...asked, task: 'crowd' as const } : asked
      // 覆盤走萃取的模型：hold 要能只卡它（'audit'）
      const holdAs = req.task === 'extraction' && req.user.includes('可能漏掉的') ? 'audit' : req.task
      while (window.__LIC_E2E__?.hold?.includes(holdAs)) {
        if (req.signal?.aborted) throw new DOMException('已停止', 'AbortError')
        await new Promise((r) => setTimeout(r, 50))
      }
      // 卡著的時候被停掉、下一次輪詢前又放開：也不能吃掉劇本裡的回覆
      if (req.signal?.aborted) throw new DOMException('已停止', 'AbortError')
      const wait = window.__LIC_E2E__?.crowdDelay
      if (req.task !== 'crowd' || !wait || !req.onText) return provider.chat(req)
      const res = await provider.chat({ ...req, onText: undefined })
      for (const line of res.text.split('\n')) {
        await new Promise((r) => setTimeout(r, wait))
        if (req.signal?.aborted) break
        req.onText(`${line}\n`)
      }
      return res
    },
  }
  cached = new AiRouter({ ...defaultAiConfig(), contextBudget }, [slow])
  return cached
}
