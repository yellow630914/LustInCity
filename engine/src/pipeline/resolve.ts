// 判定（01 章 §4 第二步）：指令交給 kernel 的指令匯流排，處理器（各模組）產生事件並回報事實；
// 時間有前進就跑 tick。引擎決定結果，AI 只負責敘事。無效的指令進入 rejected，正文會知道它沒有發生。
// 需要玩家確認的指令只會存成確認請求；要執行，只能由介面送 answer 指令（answerCommand）。

import type { Command } from '../core/types'
import { emptyResolution } from '../kernel/kernel'
import type { Resolution } from '../kernel/types'
import type { Session } from './session'
import { moduleCtx } from './session'

export type { Resolution }

/** 每一輪沒有明確花時間的行動時，時間仍會前進一點。 */
export const AMBIENT_MINUTES = 5

export function resolveCommands(s: Session, cmds: Command[], opts: { ambient?: boolean } = {}): Resolution {
  const ctx = moduleCtx(s)
  const from = s.state.time
  const firstSeq = s.state.nextSeq
  const out = s.kernel.resolve(ctx, cmds, emptyResolution())
  if (opts.ambient !== false && s.state.time === from) ctx.emit('time_advanced', { minutes: AMBIENT_MINUTES })
  s.kernel.runTicks(ctx, { from, to: s.state.time }, out)
  // 這一批產生的所有事件（指令、環境時間、tick）
  out.events = s.state.events.filter((e) => e.seq >= firstSeq)
  return out
}
