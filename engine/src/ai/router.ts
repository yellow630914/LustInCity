// 模型來源與任務路由。

import type { TaskId } from '../prompts/types'
import { createAnthropicProvider } from './anthropic'
import { AiRefusal, REFUSAL_STOPS } from './errors'
import { createFakeProvider } from './fake'
import { createOpenAICompatibleProvider } from './openai'
import type { AiConfig, ChatResult, ModelSource, Provider, TaskRoute, UserBlock } from './types'

export const DEFAULT_MODEL = 'claude-opus-5-5'

/**
 * 只回 JSON 的便宜任務（意圖解析、萃取）的思考強度（ADR 0037）：預設會思考的模型（Claude 5 世代）不設就用模型的預設強度思考，
 * M3 白箱量到這兩個任務的輸出 token 大半是思考（萃取回 152 字、計 1,505 個輸出 token）。
 * 介面的模型來源沒有指定思考強度時用它（ui 的 engineBridge 把它放進路由，各服務的寫法由 providerInfo 換算）；
 * 正文與整理記憶不在這裡（不動，用模型或來源的設定）。
 * crowd（旁人的聲音，ADR 0052）一律不思考，蓋過來源的設定：玩家在等畫面，實測 low 的第一則要 9.5 秒、關掉後 1.3 秒
 */
export const LIGHT_TASK_EFFORT: Partial<Record<TaskId, NonNullable<TaskRoute['effort']>>> = { intent: 'low', extraction: 'low', summarization: 'low', crowd: 'off' }

export function defaultAiConfig(): AiConfig {
  const route = (maxTokens: number, effort: TaskRoute['effort']): TaskRoute => ({
    sourceId: 'anthropic',
    model: DEFAULT_MODEL,
    maxTokens,
    effort,
  })
  return {
    sources: [{ id: 'anthropic', name: 'Anthropic', kind: 'anthropic' }],
    routes: {
      intent: route(2000, LIGHT_TASK_EFFORT.intent),
      narration: route(16000, 'medium'),
      extraction: route(4000, LIGHT_TASK_EFFORT.extraction),
      // 章節摘要、人物筆記的整理（02 章 §2.3）：和萃取一樣是便宜的 JSON 任務
      summarization: route(4000, LIGHT_TASK_EFFORT.summarization),
      // 旁人的聲音（ADR 0052）：一輪之外的一批短字
      crowd: route(4000, LIGHT_TASK_EFFORT.crowd),
    },
    contextBudget: 60000,
  }
}

/**
 * 舊設定（加入新任務之前存的 AiConfig）沒有某個任務的路由時，沿用哪個任務的路由。
 * 介面讀設定時會補上（預設和萃取同一個來源）；這裡是引擎自己的退路（命令列、直接傳舊設定進來的呼叫端）
 */
export const ROUTE_FALLBACK: Partial<Record<TaskId, TaskId>> = { summarization: 'extraction', crowd: 'extraction' }

export function createProvider(src: ModelSource): Provider {
  switch (src.kind) {
    case 'anthropic':
      return createAnthropicProvider(src)
    case 'openai-compatible':
      return createOpenAICompatibleProvider(src)
    case 'fake':
      return createFakeProvider({}, src.id)
  }
}

/** 依任務找到服務與路由。providers 可以注入（測試或 UI 自行建立）。 */
export class AiRouter {
  private cache = new Map<string, Provider>()

  constructor(
    public config: AiConfig,
    providers: Provider[] = [],
  ) {
    for (const p of providers) this.cache.set(p.id, p)
  }

  route(task: TaskId): { provider: Provider; route: TaskRoute } {
    const fallback = ROUTE_FALLBACK[task]
    const route = this.config.routes[task] ?? (fallback ? this.config.routes[fallback] : undefined)
    if (!route) throw new Error(`任務 ${task} 沒有設定模型來源`)
    let provider = this.cache.get(route.sourceId)
    if (!provider) {
      const src = this.config.sources.find((s) => s.id === route.sourceId)
      if (!src) throw new Error(`任務 ${task} 指定的來源 ${route.sourceId} 不存在`)
      provider = createProvider(src)
      this.cache.set(src.id, provider)
    }
    return { provider, route }
  }

  async chat(
    task: TaskId,
    prompt: { system: string; user: string; userBlocks?: UserBlock[] },
    opts: { onText?: (d: string) => void; signal?: AbortSignal; effort?: TaskRoute['effort'] } = {},
  ): Promise<ChatResult> {
    const { provider, route } = this.route(task)
    // 沿用別的任務的路由時，一律不思考的任務（crowd）照樣不思考
    const effort = !this.config.routes[task] && LIGHT_TASK_EFFORT[task] === 'off' ? 'off' : route.effort
    const res = await provider.chat({
      task,
      model: route.model,
      system: prompt.system,
      user: prompt.user,
      ...(prompt.userBlocks?.length ? { userBlocks: prompt.userBlocks } : {}),
      maxTokens: route.maxTokens,
      effort,
      ...opts,
    })
    // 拒答當成錯誤，不自動換模型；自己注入的服務只回結束原因的也一樣
    if (REFUSAL_STOPS.has(res.stopReason)) throw new AiRefusal({ stop_reason: res.stopReason })
    return res
  }
}

/** 匯出設定時去掉金鑰。 */
export function exportAiConfig(c: AiConfig): string {
  return JSON.stringify({ ...c, sources: c.sources.map(({ apiKey: _k, ...s }) => s) }, null, 2)
}
