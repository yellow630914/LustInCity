// 一輪的完整流程（01 章 §4）：意圖解析 → 判定 → 檢索 → 敘事 → 萃取 → 記帳。
// 任何一步失敗都會把狀態還原到這一輪開始前，不留下半套結果。

import type { NarrativeBrief, TurnRecord } from '../core/types'
import type { ConfirmationRequest } from '../kernel/types'
import type { ComposedPrompt } from '../prompts/compose'
import { bookkeep } from './bookkeep'
import { presentNpcIds, scanTextFor } from './context'
import { extract, type Extraction } from './extract'
import { parseIntent } from './intent'
import { narrate } from './narrate'
import { resolveCommands } from './resolve'
import type { Session } from './session'
import { locationName } from './session'

export type TurnStage = 'intent' | 'resolve' | 'narration' | 'extraction' | 'bookkeeping'

export interface TurnCallbacks {
  onStage?: (stage: TurnStage) => void
  /** 正文串流 */
  onText?: (delta: string) => void
  signal?: AbortSignal
}

export interface TurnResult {
  turn: number
  body: string
  brief: NarrativeBrief
  record: TurnRecord
  warnings: string[]
  /** 沒有發生的行動（意圖與萃取被拒絕的指令；給「本輪狀態變化」面板） */
  rejected: string[]
  /** 等待玩家確認的指令（01 章 §3.6）；確認介面在 M1 */
  pending: ConfirmationRequest[]
  /** 除錯用：這一輪送出的 prompt */
  prompts: { intent: ComposedPrompt; narration: ComposedPrompt; extraction?: ComposedPrompt }
  stopReason: string
}

export async function runTurn(s: Session, input: string, cb: TurnCallbacks = {}): Promise<TurnResult> {
  const snapshot = structuredClone(s.state)
  try {
    return await runTurnInner(s, input.trim(), cb)
  } catch (err) {
    s.state = snapshot
    throw err
  }
}

async function runTurnInner(s: Session, input: string, cb: TurnCallbacks): Promise<TurnResult> {
  const warnings: string[] = []
  const scanText = scanTextFor(s, input)
  s.state.turn += 1

  cb.onStage?.('intent')
  const intent = await parseIntent(s, input, scanText, cb.signal)
  warnings.push(...intent.warnings)

  cb.onStage?.('resolve')
  const res = resolveCommands(s, intent.commands)
  const brief: NarrativeBrief = {
    sceneMode: 'narrative',
    location: locationName(s),
    time: s.state.time,
    participants: presentNpcIds(s),
    facts: res.facts,
    ...(res.rejected.length ? { rejected: res.rejected } : {}),
    ...(res.pending.length ? { pending: res.pending.map((p) => p.title + (p.summary ? `：${p.summary}` : '')) } : {}),
  }

  cb.onStage?.('narration')
  const nar = await narrate(s, input, brief, scanTextFor(s, input), { onText: cb.onText, signal: cb.signal })
  if (nar.stopReason === 'refusal') warnings.push('模型服務拒絕了這一輪的生成；可以重試或在設定中更換模型')
  if (nar.stopReason === 'max_tokens') warnings.push('正文達到輸出上限而中斷')
  if (!nar.body) throw new Error(`正文是空的（stop: ${nar.stopReason}）`)

  cb.onStage?.('extraction')
  let ex: Extraction | null = null
  try {
    ex = await extract(s, brief, nar.body, cb.signal)
    warnings.push(...ex.warnings)
  } catch (e) {
    // 萃取失敗不影響正文：紀要只用引擎事實
    warnings.push(`萃取失敗：${(e as Error).message}`)
  }

  cb.onStage?.('bookkeeping')
  const { record, rejected, pending } = bookkeep(s, brief, ex, res.events)
  s.state.records.push(record)
  s.state.narrative.push({ turn: s.state.turn, versionId: `t${s.state.turn}v1`, playerInput: input, body: nar.body, recordId: record.id })

  return {
    turn: s.state.turn,
    body: nar.body,
    brief,
    record,
    warnings,
    rejected: [...res.rejected, ...rejected],
    pending: [...res.pending, ...pending],
    prompts: { intent: intent.prompt, narration: nar.prompt, extraction: ex?.prompt },
    stopReason: nar.stopReason,
  }
}
