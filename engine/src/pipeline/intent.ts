// 意圖解析（01 章 §4 第一步）：玩家輸入 → 指令。

import { parseJsonLoose } from '../ai/json'
import type { Command } from '../core/types'
import type { ComposedPrompt } from '../prompts/compose'
import { buildPrompt } from './context'
import type { Session } from './session'

export interface IntentResult {
  commands: Command[]
  summary: string
  prompt: ComposedPrompt
  raw: string
  warnings: string[]
}

export function intentPrompt(s: Session, input: string, scanText: string): ComposedPrompt {
  // 可前往、所有地點這類資訊由模組的 prompt 片段提供（tasks 含 intent）
  return buildPrompt(s, {
    task: 'intent',
    scanText,
    withMemory: false,
    withRecent: true,
    extraState: [{ id: 'commands', title: '可用指令', text: s.kernel.describe('intent') }],
    input: [{ id: 'input', title: '玩家輸入', text: input }],
  })
}

export async function parseIntent(
  s: Session,
  input: string,
  scanText: string,
  signal?: AbortSignal,
): Promise<IntentResult> {
  const prompt = intentPrompt(s, input, scanText)
  const res = await s.ai.chat('intent', prompt, { signal })
  const warnings: string[] = []
  const j = parseJsonLoose<{ commands?: unknown; summary?: unknown }>(res.text)
  if (!j) warnings.push('意圖解析的輸出不是 JSON，本輪不執行指令')
  const list = Array.isArray(j?.commands) ? j.commands : []
  const commands: Command[] = []
  for (const c of list) {
    if (!c || typeof c !== 'object' || typeof (c as { type?: unknown }).type !== 'string') continue
    const { type, params } = c as { type: string; params?: unknown }
    const def = s.kernel.command(type)
    commands.push({
      // 指令 id 由輪次決定（存讀檔後不會和存在狀態裡的確認請求撞號）
      id: `t${s.state.turn}.i${commands.length + 1}`,
      type,
      params: params && typeof params === 'object' ? (params as Record<string, unknown>) : {},
      source: 'intent',
      tier: def?.tier ?? 2,
    })
  }
  return { commands, summary: typeof j?.summary === 'string' ? j.summary : '', prompt, raw: res.text, warnings }
}
