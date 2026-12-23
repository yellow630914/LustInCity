// 敘事（01 章 §4 第四步）：依判定摘要寫正文。正文只有本體，狀態欄與紀要由遊戲組裝。

import type { NarrativeBrief } from '../core/types'
import type { ComposedPrompt } from '../prompts/compose'
import { cleanOutput } from '../prompts/promptset'
import { buildPrompt } from './context'
import type { Session } from './session'

export interface NarrationResult {
  body: string
  raw: string
  stopReason: string
  model: string
  prompt: ComposedPrompt
}

export function narrationPrompt(s: Session, input: string, brief: NarrativeBrief, scanText: string): ComposedPrompt {
  // 開場（ADR 0057；INV-112）：只在還沒有任何紀要時送，也算進掃描文字（開場寫到的地方要帶得出世界書條目）
  const opening = s.state.records.length ? undefined : s.state.opening
  return buildPrompt(s, {
    task: 'narration',
    brief,
    scanText: opening ? `${opening}\n${scanText}` : scanText,
    input: [
      ...(opening ? [{ id: 'opening', title: '開場', text: `故事從這裡開始：${opening}` }] : []),
      { id: 'input', title: '玩家這一輪的行動', text: input || '（玩家沒有輸入，讓場景自然推進）' },
    ],
  })
}

export async function narrate(
  s: Session,
  input: string,
  brief: NarrativeBrief,
  scanText: string,
  opts: { onText?: (d: string) => void; signal?: AbortSignal } = {},
): Promise<NarrationResult> {
  const prompt = narrationPrompt(s, input, brief, scanText)
  const res = await s.ai.chat('narration', prompt, opts)
  return { body: cleanOutput(res.text, s.prompts), raw: res.text, stopReason: res.stopReason, model: res.model, prompt }
}
