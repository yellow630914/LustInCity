// 把設定裡的模型來源接到引擎的 AI 管線：引擎只認得 Provider 介面（engine/src/ai/types.ts），
// 實際的呼叫用照抄 ElondiaRPG 的 providers.ts（各家服務的 SDK、思考參數、快取標記、備援、本機轉送）。

import { AiRouter, LIGHT_TASK_EFFORT } from '@engine/ai/router'
import type { AiConfig, ChatRequest, ChatResult, Provider } from '@engine/ai/types'
import { TASK_IDS, type TaskId } from '@engine/prompts/types'
import { useSettings } from '@/stores/settings'
import { taskReasoning } from './providerInfo'
import { streamNarration, type ThinkingCallback } from './providers'

export interface UsageTotal {
  input: number
  output: number
  cached: number
}

/** 一個任務的 Provider：每次呼叫時才讀設定，換了來源或模型不必重建 */
function taskProvider(task: TaskId, hooks: BridgeHooks): Provider {
  return {
    id: `task:${task}`,
    async chat(req: ChatRequest): Promise<ChatResult> {
      const settings = useSettings()
      const src = settings.sourceFor(task)
      if (!settings.sourceReady(src.index)) throw new Error(`「${task}」使用的模型來源（${src.name}）還沒設定好：請到 ⚙️ 設定 → AI 服務`)
      let text = ''
      for await (const chunk of streamNarration(
        src.provider,
        // 來源沒有指定思考強度時，意圖解析與萃取用路由的 effort（low；ADR 0037）；其他任務沒有 effort，照來源的設定
        taskReasoning(src.provider, src.config, req.effort),
        { system: req.system, user: req.user, ...(req.userBlocks?.length ? { userBlocks: req.userBlocks } : {}) },
        req.signal,
        (u) => hooks.onUsage?.(task, { input: u.input, output: u.output, cached: u.cached ?? 0 }),
        hooks.onThinking ? (t) => hooks.onThinking!(task, t) : undefined,
      )) {
        text += chunk
        req.onText?.(chunk)
      }
      return { text, stopReason: 'end_turn', model: src.config.model, usage: {} }
    },
  }
}

export interface BridgeHooks {
  onUsage?: (task: TaskId, usage: UsageTotal) => void
  onThinking?: (task: TaskId, text: Parameters<ThinkingCallback>[0]) => void
}

/** 給引擎 Session 用的 AiRouter：每個任務各接一個讀設定的 Provider；意圖解析與萃取的路由帶 effort（LIGHT_TASK_EFFORT，ADR 0037） */
export function createUiRouter(contextBudget: number, hooks: BridgeHooks = {}): AiRouter {
  const config: AiConfig = {
    sources: TASK_IDS.map((t) => ({ id: `task:${t}`, name: t, kind: 'fake' as const })),
    routes: Object.fromEntries(
      TASK_IDS.map((t) => [t, { sourceId: `task:${t}`, model: '', maxTokens: 0, ...(LIGHT_TASK_EFFORT[t] ? { effort: LIGHT_TASK_EFFORT[t] } : {}) }]),
    ) as AiConfig['routes'],
    contextBudget,
  }
  return new AiRouter(config, TASK_IDS.map((t) => taskProvider(t, hooks)))
}
