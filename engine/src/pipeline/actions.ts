// 地點動作（01 章 §3.2、§6；04 章 §3.1；ADR 0013）：給介面的入口。
//
// - availableActions：目前畫面上該有的按鈕（模組登錄的動作，引擎算好顯示條件與灰掉的理由）。
// - runAction：按下按鈕。送那個動作的 L1 指令（來源 ui），不經意圖解析；按鈕上的字當成玩家這一輪的行動（給正文與萃取）。
//   和 runTurn 一樣是一整輪（判定 → 正文 → 萃取 → 記帳），可以重生成正文、重新判定。
// - 安靜的按鈕（ActionDef.quiet，ADR 0041 §1）：按下去是安靜的一輪（INV-59，和地圖移動 runTravel 同一套）——判定照走；
//   判定後沒有場景模式、被拒絕的行動、待確認的事、劇情鉤子時不呼叫正文與萃取，正文由引擎照判定摘要寫成系統紀錄。
// - 要先看一眼的按鈕（ActionDef.prepare）：這一輪開始前先跑那一種便宜的呼叫（crowd.ts），結果存進狀態給判定用；失敗照樣開始這一輪。
//   describe: true（介面的設定，例：「上班時寫正文」）時照常寫正文。

import type { ActionView } from '../kernel/types'
import type { Session } from './session'
import { runCrowd } from './crowd'
import { moduleCtx } from './session'
import { runTurn, type TurnCallbacks, type TurnResult } from './turn'

/** 目前可以顯示的按鈕（依 order 排序）；disabled 有值的要灰掉並顯示理由 */
export function availableActions(s: Session): ActionView[] {
  return s.kernel.actions(moduleCtx(s))
}

/**
 * 按下按鈕：不在清單上或灰掉的按鈕丟出錯誤，不開始這一輪。
 * 灰掉的按鈕的錯誤和真的送出那個指令時被拒絕的那一行相同（「行動名稱：理由」，行動名稱是指令的名稱，不是按鈕上的字；INV-26）
 * note：輸入框裡的字，這件事怎麼做（ADR 0082）；有寫就寫正文
 * describe：安靜的按鈕（ActionView.quiet）也寫一般的正文（呼叫 AI）；對一般的按鈕沒有作用
 */
export async function runAction(s: Session, actionId: string, opts: TurnCallbacks & { describe?: boolean; note?: string } = {}): Promise<TurnResult> {
  const { describe, note, ...cb } = opts
  const a = availableActions(s).find((x) => x.id === actionId)
  if (!a) throw new Error('現在沒有這個動作')
  if (a.disabled) throw new Error(s.kernel.rejectionText(a.command.type, a.disabled))
  if (a.prepare) await runCrowd(s, a.prepare, a.command.params, cb.signal ? { signal: cb.signal } : {})
  return runTurn(s, a.label, { ...cb, commands: [a.command], intent: false, quiet: a.quiet === true && !describe, ...(note ? { note } : {}) })
}
