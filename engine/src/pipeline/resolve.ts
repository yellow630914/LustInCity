// 判定（01 章 §4 第二步）：指令交給 kernel 的指令匯流排，處理器（各模組）產生事件並回報事實；
// 時間有前進就跑 tick。引擎決定結果，AI 只負責敘事。無效的指令進入 rejected，正文會知道它沒有發生。
// 主角的重大決定依來源處理（ADR 0008）；事件訂閱與後續指令在每一步判定完之後執行（ADR 0012）。
// 場景模式（ADR 0014）：在模式中的每一輪，指令判定完之後跑模式的 turn；進出模式寫進判定的事實。
// 照常過到某時（carry_on，ADR 0066）：指令判定完接著一天一天過（dayplan.ts）；沒過到那時就停下來，後面的指令不做。
// 安靜的一輪一次排了好幾個指令時（照常過一天，routine.ts）：途中有事就停在那裡，剩下的指令不做，接下來怎麼辦由玩家決定。

import type { Command } from '../core/types'
import { emptyResolution } from '../kernel/kernel'
import type { Resolution } from '../kernel/types'
import { carryOn } from './dayplan'
import type { Session } from './session'
import { moduleCtx } from './session'

export type { Resolution }

/** stopped：中途停了下來（照常過沒過到那時、安靜的一輪途中有事），排在後面的指令不做 */
export type Judged = Resolution & { stopped?: true }

/** 每一輪沒有明確花時間的行動時，時間仍會前進一點。 */
export const AMBIENT_MINUTES = 5

/** 這一輪要的是安靜的一輪嗎（turn_started 記的；重新判定照樣） */
function quietAsked(s: Session): boolean {
  const { events } = s.state
  for (let i = events.length - 1; i >= 0; i--) if (events[i]!.type === 'turn_started') return events[i]!.payload.quiet === true
  return false
}

/**
 * ambient：沒有花時間的行動時補環境時間（預設補；萃取的記錄不補）。
 * scene：這是玩家這一輪的判定（寫正文之前）：在場景模式中的每一輪跑模式的 turn（萃取的記錄不跑）
 */
export function resolveCommands(s: Session, cmds: Command[], opts: { ambient?: boolean; scene?: boolean } = {}): Judged {
  const ctx = moduleCtx(s)
  const from = s.state.time
  const firstSeq = s.state.nextSeq
  const before = s.state.scene
  const out: Judged = emptyResolution()
  // 一個指令一步（和一次送整批相同：kernel 本來就每個指令判定完就跑它引起的訂閱與後續指令，ADR 0012），
  // 記下每一步寫的事實與事件序號範圍：進入模式的那一句只和同一步寫的事實比（審查 S-6）
  const steps: { from: number; to: number; facts: string[] }[] = []
  // tick 跑到哪裡了（carryOn 一天跑一次）
  let ticked = from
  // 只對安靜的一輪：一般的一輪（玩家打的字、確認卡）照舊全部判定
  const stops = opts.scene === true && quietAsked(s)
  for (const c of cmds) {
    const seq = s.state.nextSeq
    const n = out.facts.length
    s.kernel.resolve(ctx, [c], out)
    const until = out.carryOn
    delete out.carryOn
    const there = until === undefined || carryOn(s, until, ticked, out)
    if (until !== undefined) ticked = s.state.time
    steps.push({ from: seq, to: s.state.nextSeq, facts: out.facts.slice(n) })
    if (!there || (stops && (s.state.scene || out.hooks.length || out.rejected.length || out.pending.length))) {
      out.stopped = true
      break
    }
  }
  if (opts.scene) s.kernel.sceneTurn(ctx, before, out)
  if (opts.ambient !== false && s.state.time === from) s.kernel.judge(ctx, out, () => ctx.emit('time_advanced', { minutes: AMBIENT_MINUTES }))
  if (s.state.time > ticked || ticked === from) s.kernel.runTicks(ctx, { from: ticked, to: s.state.time }, out)
  // 這一批產生的所有事件（指令、後續、環境時間、tick）
  out.events = s.state.events.filter((e) => e.seq >= firstSeq)
  // 進出場景模式：和事件摘要同一句，寫進判定的事實（正文與紀要都看得到）。
  // 進入模式時，同一個指令（含它引起的訂閱與後續指令）已經寫了提到這個模式的一句（例：「和某人開始約會」）就不再重複
  // （P-10：同一件事寫兩次，紀要與記憶也跟著重複）。只看同一步：別的指令剛好寫到模式名稱（例：「關係變得親密」）不算（審查 S-6）。
  // 不在任何指令裡進入的（模式的 turn、tick）照樣寫。結束的那一句帶著理由（有人敲門……），照樣寫
  for (const e of out.events) {
    if ((e.type !== 'scene_started' && e.type !== 'scene_ended') || !e.summary || out.facts.includes(e.summary)) continue
    const label = String(e.payload.label ?? '')
    const step = steps.find((x) => x.from <= e.seq && e.seq < x.to)
    if (e.type === 'scene_started' && label && step?.facts.some((f) => f.includes(label))) continue
    out.facts.push(e.summary)
  }
  return out
}
