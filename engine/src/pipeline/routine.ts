// 照常過幾天（dev/work/M10-routine.md；architecture §39）：一天一輪安靜的回合，該上班、上課、睡覺都照算；有事就停下來。
//
// - 主角照常會做什麼，由模組用貢獻點 routine 告訴這裡（RoutineStep）；這裡不認得班、課、睡覺是什麼，只排時間、補上路程與等待（dayplan.ts）。
// - 約好的事（行事曆上不是例行的）快到了就停在那之前，去不去由玩家決定。
// - 玩家打字說照常過到某時：意圖解析送 carry_on，在那一輪裡照同一份排法過（ADR 0066）。
// - 一天＝從現在到睡醒（標 last 的那一步做完）。照開始的時間排，撞在一起時留先開始的，沒去的記進 missed；
//   前一件事結束了才開始、只是路上會遲到的照樣去。沒有模組說什麼時候睡時，一天是 24 小時。
// - 玩家可以選撞在一起時哪一類優先（RoutineOptions.first）：別類的能縮短就縮到空檔裡（RoutineStep.shorten），不能就不去。
//   類別的 id 與名稱由貢獻的模組給。
// - 夜裡才開始的事標 late：排在就寢之後，做完才睡，睡滿同樣的時數；隔天從醒來的時間接著排。
// - 有狀態擋住某些事時（貢獻點 routineBlocks）：擋住移動就留在原地過、在原地睡，能走了才走；因此去不了的班和課記進 missed，不停下來。
// - routineClashes 先往後看幾天，有沒有不同類的撞在一起（介面用：沒有就不必問）。
// - 每一天就是一般的一輪（runTurn、quiet）：有紀要、可以倒回、照常觸發章節摘要。途中有事（鉤子、被拒絕、要確認、進了場景）時
//   剩下的指令不做（resolve.ts），那一輪照常寫正文，然後停下來。不叫別的 AI。

import { NARRATIVE_MODE } from '../core/types'
import type { ChangeLine } from '../kernel/types'
import { turnChanges } from './changes'
import { planDay, ROUTINE_DAYS_MAX, type RoutineFrom, type RoutineKind, type RoutineStep } from './dayplan'
import { sceneLabel, type Session } from './session'
import { firstCommands, runTurn, type TurnCallbacks, type TurnResult } from './turn'

export * from './dayplan'

/** 照常過的那一輪的輸入（介面顯示、給正文看） */
export const ROUTINE_LABEL = '照常過一天'
export const ROUTINE_STOPPED = '已停止'

/** 不同類的兩件事撞在一起（時間重疊；只是路上會遲到的不算） */
export interface RoutineClash {
  /** 第幾天（1 起，和 onDay 同一種算法） */
  day: number
  /** 依開始時間 */
  steps: [RoutineStep, RoutineStep]
}

export interface RoutineOptions extends TurnCallbacks {
  /** 1–ROUTINE_DAYS_MAX */
  days: number
  /** 撞在一起時哪一類優先（RoutineKind.id）。省略、或沒有這一類時，留先開始的 */
  first?: string
  /** 第 n 天開始前（1 起）。這裡等它做完才往下，介面可以用來重畫、讓玩家按得到停止 */
  onDay?: (n: number) => void | Promise<void>
}

export interface RoutineResult {
  /** 過了幾天（含停下來的那一天） */
  days: number
  /** 為什麼停下來（給人看）；過完指定的天數時沒有 */
  stopped?: string
  /** 沒去的事：撞在一起的、那天被狀態擋住的。依時間（同一件事每次都列）；縮短了還是有去的不算 */
  missed: string[]
  /** 這幾天的變化（收支、精力……），依時間；和每一輪的變化清單同一份 */
  changes: ChangeLine[]
  /** 最後一輪（停下來的那一輪有正文）；一輪都沒跑時沒有 */
  last?: TurnResult
}

const checkDays = (days: number) => {
  if (!Number.isInteger(days) || days < 1 || days > ROUTINE_DAYS_MAX) throw new Error(`一次照常過 1 到 ${ROUTINE_DAYS_MAX} 天`)
}

/**
 * 接下來幾天，不同類的事會不會撞在一起、撞的是哪些（開始之前給介面看；只讀，不擲骰）。
 * kinds 是撞到的類別（依出現的順序），給玩家選哪一類優先；沒有撞時兩個都是空的，不必問。
 * 照現在的資料往後看：途中才變的（換工作、停課、累倒）看不到
 */
export function routineClashes(s: Session, days: number): { kinds: RoutineKind[]; clashes: RoutineClash[] } {
  checkDays(days)
  const kinds = new Map<string, RoutineKind>()
  const clashes: RoutineClash[] = []
  let from: RoutineFrom | undefined
  for (let day = 1; day <= days; day++) {
    const plan = planDay(s, undefined, from)
    for (const steps of plan.clashes) {
      clashes.push({ day, steps })
      for (const x of steps) if (x.kind && !kinds.has(x.kind.id)) kinds.set(x.kind.id, x.kind)
    }
    // 會停在約好的事之前：後面的還不會過到
    if (plan.due !== undefined) break
    from = plan.next
  }
  return { kinds: [...kinds.values()], clashes }
}

/** 為什麼不是安靜的一輪，寫給人看：要玩家回答的 → 沒做成的 → 進了場景 → 發生的事（鉤子給玩家看的那一句，INV-135） */
function whyStopped(s: Session, r: TurnResult): string {
  const { pending, rejected, happened, sceneMode } = r.brief
  if (pending?.length) return pending[0]!
  if (rejected?.length) return rejected[0]!
  if (sceneMode !== NARRATIVE_MODE) return sceneLabel(s, sceneMode)
  return happened?.find(Boolean) ?? '有事發生'
}

/**
 * 照常過幾天。正在場景裡時一天都不過（stopped 是理由）。
 * 某一天丟錯（AI 失敗、拒答）時照樣丟出去：那一天還原，前面幾天都在。按停止不丟錯
 */
export async function runRoutine(s: Session, opts: RoutineOptions): Promise<RoutineResult> {
  const { days, first, onDay, ...cb } = opts
  checkDays(days)
  const out: RoutineResult = { days: 0, missed: [], changes: [] }
  if (s.state.scene) return { ...out, stopped: `${sceneLabel(s)}還沒結束` }
  /** 按停止時是 null（那一輪還原）；其他錯誤照樣丟 */
  const turn = async (input: string, more: Partial<Parameters<typeof runTurn>[2]> = {}): Promise<TurnResult | null> => {
    try {
      const r = await runTurn(s, input, { ...cb, ...more })
      out.last = r
      out.changes.push(...turnChanges(s, r.turn))
      return r
    } catch (e) {
      if (cb.signal?.aborted) return null
      throw e
    }
  }
  // 有要先做的事（貢獻點 turnFirst，ADR 0062）：先跑一輪做完，不算天數；留下要玩家回答的、進了場景就停
  if (firstCommands(s).length) {
    const r = await turn('')
    if (!r) return { ...out, stopped: ROUTINE_STOPPED }
    const ask = s.state.pending[0]
    if (ask || s.state.scene) return { ...out, stopped: ask ? ask.title : sceneLabel(s) }
  }
  for (let n = 1; n <= days; n++) {
    await onDay?.(n)
    if (cb.signal?.aborted) return { ...out, stopped: ROUTINE_STOPPED }
    const { commands, missed, due } = planDay(s, first)
    const r = await turn(ROUTINE_LABEL, { commands, intent: false, quiet: true })
    if (!r) return { ...out, stopped: ROUTINE_STOPPED }
    out.days = n
    out.missed.push(...missed)
    if (!r.quiet) return { ...out, stopped: whyStopped(s, r) }
    if (due !== undefined) return { ...out, stopped: `快到約好的事了（${due}）` }
  }
  return out
}
