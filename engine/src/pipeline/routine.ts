// 照常過幾天（dev/work/M10-routine.md；architecture §39）：一天一輪安靜的回合，該上班、上課、睡覺都照算；有事就停下來。
//
// - 主角照常會做什麼，由模組用貢獻點 routine 告訴這裡（RoutineStep）；這裡不認得班、課、睡覺是什麼，只排時間、補上路程與等待。
// - 一天＝從現在到睡醒（標 last 的那一步做完）。照開始的時間排，撞在一起時留先開始的，沒去的記進 missed；
//   前一件事結束了才開始、只是路上會遲到的照樣去。沒有模組說什麼時候睡時，一天是 24 小時。
// - 每一天就是一般的一輪（runTurn、quiet）：有紀要、可以倒回、照常觸發章節摘要。途中有事（鉤子、被拒絕、要確認、進了場景）時
//   剩下的指令不做（resolve.ts），那一輪照常寫正文，然後停下來。不叫別的 AI。

import { MINUTES_PER_DAY, NARRATIVE_MODE, type GameTime } from '../core/types'
import type { ChangeLine } from '../kernel/types'
import { routeBetween } from '../modules/core'
import { turnChanges } from './changes'
import { moduleCtx, sceneLabel, type Session } from './session'
import { runTurn, type CommandInput, type TurnCallbacks, type TurnResult } from './turn'

/**
 * 貢獻點 routine（沒有參數）：主角從現在起照常會做的事，一次只看接下來的一天。值是 RoutineStep、RoutineStep[] 或 null。
 * 現在做不了的（精力不夠、還沒開門）不要給：給了被拒絕，這一天就停在那裡
 */
export const ROUTINE_POINT = 'routine'
/** 一次最多照常過幾天 */
export const ROUTINE_DAYS_MAX = 14
/** 照常過的那一輪的輸入（介面顯示、給正文看） */
export const ROUTINE_LABEL = '照常過一天'
export const ROUTINE_STOPPED = '已停止'

/** 主角照常會做的一件事 */
export interface RoutineStep {
  /** 開始做的時間（不含路程；路程由這裡補）。從現在的地方過去已經晚了、還做得成的，寫到得了的時間 */
  start: GameTime
  end: GameTime
  /** 給人看的名稱（沒去成時列出來） */
  label: string
  /** 依序送的指令（介面來源） */
  commands: CommandInput[]
  /** 在哪裡做（地點 id）；省略＝當時在哪就在哪 */
  place?: string
  /** 一天在這一步結束（睡到隔天）：先到那個地方，再等到 start；前面的事做晚了就跟著晚。在它的 start 之後才開始的事不算這一天的 */
  last?: true
}

export interface RoutineOptions extends TurnCallbacks {
  /** 1–ROUTINE_DAYS_MAX */
  days: number
  /** 第 n 天開始前（1 起）。這裡等它做完才往下，介面可以用來重畫、讓玩家按得到停止 */
  onDay?: (n: number) => void | Promise<void>
}

export interface RoutineResult {
  /** 過了幾天（含停下來的那一天） */
  days: number
  /** 為什麼停下來（給人看）；過完指定的天數時沒有 */
  stopped?: string
  /** 撞在一起而沒去的事，依時間（同一件事每次都列） */
  missed: string[]
  /** 這幾天的變化（收支、精力……），依時間；和每一輪的變化清單同一份 */
  changes: ChangeLine[]
  /** 最後一輪（停下來的那一輪有正文）；一天都沒過時沒有 */
  last?: TurnResult
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** 收集、檢查形狀；不對的略過 */
function stepsOf(s: Session): RoutineStep[] {
  return moduleCtx(s)
    .gather<unknown>(ROUTINE_POINT)
    .flatMap((c): unknown[] => (Array.isArray(c.value) ? c.value : [c.value]))
    .filter((v): v is Record<string, unknown> & RoutineStep => {
      if (!isObject(v) || !Number.isFinite(v.start) || !Number.isFinite(v.end) || Number(v.end) <= Number(v.start)) return false
      return Array.isArray(v.commands) && v.commands.every((c) => isObject(c) && typeof c.type === 'string')
    })
}

/** 接下來這一天的指令，和沒去成的事。只讀 */
export function planDay(s: Session): { commands: CommandInput[]; missed: string[] } {
  const ctx = moduleCtx(s)
  const steps = stepsOf(s)
  const night = steps.find((x) => x.last)
  // at：做到這裡是幾點（遲到的算晚一點結束，可能比實際晚幾分鐘）；busy：前一件事原定做到幾點
  let at = s.state.time
  let busy = at
  let place = s.state.locationId
  const bed = night?.start ?? at + MINUTES_PER_DAY
  const commands: CommandInput[] = []
  const missed: string[] = []
  const minutesTo = (to: string | undefined) => (to && to !== place ? (routeBetween(ctx, place, to)?.minutes ?? 0) : 0)
  const go = (to: string | undefined) => {
    if (!to || to === place) return
    at += minutesTo(to)
    commands.push({ type: 'move', params: { to } })
    place = to
  }
  const wait = (until: GameTime) => {
    if (until <= at) return
    commands.push({ type: 'wait', params: { minutes: until - at } })
    at = until
  }
  for (const x of steps.filter((v) => !v.last && v.start < bed).sort((a, b) => a.start - b.start)) {
    if (x.start < busy || at + minutesTo(x.place) >= x.end) {
      missed.push(x.label)
      continue
    }
    wait(x.start - minutesTo(x.place))
    go(x.place)
    commands.push(...x.commands)
    at += x.end - x.start
    busy = x.end
  }
  go(night?.place)
  wait(bed)
  commands.push(...(night?.commands ?? []))
  return { commands, missed }
}

/** 為什麼不是安靜的一輪，寫給人看：要玩家回答的 → 沒做成的 → 進了場景 → 發生的事（鉤子裡寫給正文的那一段不留） */
function whyStopped(s: Session, r: TurnResult): string {
  const { pending, rejected, hooks, sceneMode } = r.brief
  if (pending?.length) return pending[0]!
  if (rejected?.length) return rejected[0]!
  if (sceneMode !== NARRATIVE_MODE) return sceneLabel(s, sceneMode)
  return hooks?.[0]?.split(/：正文|。/)[0] ?? '有事發生'
}

/**
 * 照常過幾天。正在場景裡時一天都不過（stopped 是理由）。
 * 某一天丟錯（AI 失敗、拒答）時照樣丟出去：那一天還原，前面幾天都在。按停止不丟錯
 */
export async function runRoutine(s: Session, opts: RoutineOptions): Promise<RoutineResult> {
  const { days, onDay, ...cb } = opts
  if (!Number.isInteger(days) || days < 1 || days > ROUTINE_DAYS_MAX) throw new Error(`一次照常過 1 到 ${ROUTINE_DAYS_MAX} 天`)
  const out: RoutineResult = { days: 0, missed: [], changes: [] }
  if (s.state.scene) return { ...out, stopped: `${sceneLabel(s)}還沒結束` }
  for (let n = 1; n <= days; n++) {
    await onDay?.(n)
    if (cb.signal?.aborted) return { ...out, stopped: ROUTINE_STOPPED }
    const { commands, missed } = planDay(s)
    let r: TurnResult
    try {
      r = await runTurn(s, ROUTINE_LABEL, { ...cb, commands, intent: false, quiet: true })
    } catch (e) {
      if (cb.signal?.aborted) return { ...out, stopped: ROUTINE_STOPPED }
      throw e
    }
    out.days = n
    out.last = r
    out.missed.push(...missed)
    out.changes.push(...turnChanges(s, r.turn))
    if (!r.quiet) return { ...out, stopped: whyStopped(s, r) }
  }
  return out
}
