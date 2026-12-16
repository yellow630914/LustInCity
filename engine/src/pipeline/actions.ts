// 地點動作（01 章 §3.2、§6；04 章 §3.1；ADR 0013）：給介面的入口。
//
// - availableActions：目前畫面上該有的按鈕（模組登錄的動作，引擎算好顯示條件與灰掉的理由）。
// - runAction：按下按鈕。送那個動作的 L1 指令（來源 ui），不經意圖解析；按鈕上的字當成玩家這一輪的行動（給正文與萃取）。
//   和 runTurn 一樣是一整輪（判定 → 正文 → 萃取 → 記帳），可以重生成正文、重新判定。

import type { ActionView } from '../kernel/types'
import type { Session } from './session'
import { moduleCtx } from './session'
import { runTurn, type TurnCallbacks, type TurnResult } from './turn'

/** 目前可以顯示的按鈕（依 order 排序）；disabled 有值的要灰掉並顯示理由 */
export function availableActions(s: Session): ActionView[] {
  return s.kernel.actions(moduleCtx(s))
}

/** 按下按鈕：不在清單上或灰掉的按鈕丟出錯誤（理由是給人看的句子），不開始這一輪 */
export async function runAction(s: Session, actionId: string, cb: TurnCallbacks = {}): Promise<TurnResult> {
  const a = availableActions(s).find((x) => x.id === actionId)
  if (!a) throw new Error('現在沒有這個動作')
  if (a.disabled) throw new Error(`${a.label}：${a.disabled}`)
  return runTurn(s, a.label, { ...cb, commands: [a.command], intent: false })
}
