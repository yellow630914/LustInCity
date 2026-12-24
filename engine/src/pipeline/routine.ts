// 照常過幾天（dev/work/M10-routine.md；architecture §39）：一天一輪安靜的回合，該上班、上課、睡覺都照算；有事就停下來。
//
// - 主角照常會做什麼，由模組用貢獻點 routine 告訴這裡（RoutineStep）；這裡不認得班、課、睡覺是什麼，只排時間、補上路程與等待。
// - 一天＝從現在到睡醒（標 last 的那一步做完）。照開始的時間排，撞在一起時留先開始的，沒去的記進 missed；
//   前一件事結束了才開始、只是路上會遲到的照樣去。沒有模組說什麼時候睡時，一天是 24 小時。
// - 玩家可以選撞在一起時哪一類優先（RoutineOptions.first）：別類的能縮短就縮到空檔裡（RoutineStep.shorten），不能就不去。
//   類別的 id 與名稱由貢獻的模組給。
// - 夜裡才開始的事標 late：排在就寢之後，做完才睡，睡滿同樣的時數；隔天從醒來的時間接著排。
// - 有狀態擋住某些事時（貢獻點 routineBlocks）：擋住移動就留在原地過、在原地睡，能走了才走；因此去不了的班和課記進 missed，不停下來。
// - routineClashes 先往後看幾天，有沒有不同類的撞在一起（介面用：沒有就不必問）。
// - 每一天就是一般的一輪（runTurn、quiet）：有紀要、可以倒回、照常觸發章節摘要。途中有事（鉤子、被拒絕、要確認、進了場景）時
//   剩下的指令不做（resolve.ts），那一輪照常寫正文，然後停下來。不叫別的 AI。

import { MINUTES_PER_DAY, NARRATIVE_MODE, type GameTime } from '../core/types'
import type { ChangeLine } from '../kernel/types'
import { routeBetween } from '../modules/core'
import { turnChanges } from './changes'
import { moduleCtx, sceneLabel, type Session } from './session'
import { firstCommands, runTurn, type CommandInput, type TurnCallbacks, type TurnResult } from './turn'

/**
 * 貢獻點 routine（參數：RoutineFrom）：主角從那時起照常會做的事，一次只看接下來的一天。值是 RoutineStep、RoutineStep[] 或 null。
 * - from.time 晚於現在時是往後看（routineClashes）：到時才知道的（精力）當作沒問題，其他照現在的資料。
 * - 做不了的（精力不夠、還沒開門）不要給：給了被拒絕，這一天就停在那裡。被狀態擋住的照給，由這裡看 routineBlocks
 */
export const ROUTINE_POINT = 'routine'
/** 貢獻點 routineBlocks（沒有參數）：現在有哪些指令做不了、到什麼時候。值是 RoutineBlock、RoutineBlock[] 或 null */
export const ROUTINE_BLOCKS_POINT = 'routineBlocks'
/** 一次最多照常過幾天 */
export const ROUTINE_DAYS_MAX = 14
/** 照常過的那一輪的輸入（介面顯示、給正文看） */
export const ROUTINE_LABEL = '照常過一天'
export const ROUTINE_STOPPED = '已停止'

/** 這一天從幾點、在哪裡開始 */
export interface RoutineFrom {
  time: GameTime
  /** 地點 id */
  place: string
}

/** 事情的類別：撞在一起時，玩家選哪一類優先。name 接在「先」後面也要通順（先打掃） */
export interface RoutineKind {
  id: string
  name: string
}

/** 主角照常會做的一件事 */
export interface RoutineStep {
  /** 開始做的時間（不含路程；路程由這裡補）。從那時的地方過去已經晚了、還做得成的，寫到得了的時間 */
  start: GameTime
  end: GameTime
  /** 給人看的名稱（沒去成時列出來） */
  label: string
  /** 依序送的指令（介面來源） */
  commands: CommandInput[]
  /** 在哪裡做（地點 id）；省略＝當時在哪就在哪 */
  place?: string
  /** 一天在這一步結束（睡到隔天）：先到那個地方，再等到 start；前面的事做晚了就跟著晚。在它的 start 之後才開始的事不算這一天的（late 的除外） */
  last?: true
  /** 可以在 last 那一步的 start 之後才開始（夜裡的事）：做完才結束這一天，那一步跟著往後，長度不變（ADR 0063） */
  late?: true
  /** 省略＝玩家不能選它優先，別類優先時它讓開 */
  kind?: RoutineKind
  /**
   * 可以只做一部分的才有：給一段空檔（已經扣掉路程），回傳在這裡面做得成的樣子；做不成是 null。
   * 沒有時，讓開就是整件不做
   */
  shorten?: (start: GameTime, end: GameTime) => Pick<RoutineStep, 'start' | 'end' | 'commands'> | null
}

/** 有些事暫時做不了（例：腳扭到了，不能運動；被關著，不能移動） */
export interface RoutineBlock {
  /** 指令名稱。含 move 時哪裡都去不了 */
  commands: string[]
  /** 到什麼時候；null＝不知道 */
  until: GameTime | null
}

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

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

const isStep = (v: unknown): v is RoutineStep => {
  if (!isObject(v) || !Number.isFinite(v.start) || !Number.isFinite(v.end) || Number(v.end) <= Number(v.start)) return false
  if (v.kind !== undefined && !(isObject(v.kind) && typeof v.kind.id === 'string' && typeof v.kind.name === 'string')) return false
  return Array.isArray(v.commands) && v.commands.every((c) => isObject(c) && typeof c.type === 'string')
}

const isBlock = (v: unknown): v is RoutineBlock => isObject(v) && Array.isArray(v.commands) && (v.until === null || Number.isFinite(v.until))

const overlaps = (a: RoutineStep, b: RoutineStep) => a.start < b.end && b.start < a.end
const byStart = (a: RoutineStep, b: RoutineStep) => a.start - b.start

/** 接下來這一天：指令、沒去成的事、不同類的撞在一起的、大約什麼時候在哪裡結束 */
export interface DayPlan {
  commands: CommandInput[]
  missed: string[]
  clashes: RoutineClash['steps'][]
  next: RoutineFrom
}

/** 排一天。first：哪一類優先；from：從什麼時候、哪裡開始（省略＝現在）。只讀，不擲骰 */
export function planDay(s: Session, first?: string, from: RoutineFrom = { time: s.state.time, place: s.state.locationId }): DayPlan {
  const ctx = moduleCtx(s)
  // 形狀不對的略過
  const gather = (point: string, ...args: unknown[]) => ctx.gather<unknown>(point, ...args).flatMap((c): unknown[] => (Array.isArray(c.value) ? c.value : [c.value]))
  const steps = gather(ROUTINE_POINT, from).filter(isStep)
  const blocks = gather(ROUTINE_BLOCKS_POINT).filter(isBlock)
  /** 被狀態擋住的事最早什麼時候能做；沒有擋著的是 0 */
  const free = (type: string) => Math.max(0, ...blocks.filter((b) => b.commands.includes(type)).map((b) => b.until ?? Infinity))
  const leave = free('move')
  const night = steps.find((x) => x.last)
  const bed = night?.start ?? from.time + MINUTES_PER_DAY
  const between = (a: string | undefined, b: string | undefined) => (a && b && a !== b ? (routeBetween(ctx, a, b)?.minutes ?? 0) : 0)

  const missed: RoutineStep[] = []
  const day = steps
    .filter((x) => !x.last && (x.start < bed || x.late))
    .flatMap((x) => {
      const away = leave > from.time && x.place && x.place !== from.place
      const start = Math.max(away ? leave + between(from.place, x.place) : 0, ...x.commands.map((c) => free(c.type)))
      if (start <= x.start) return [x]
      // 能做的時候已經晚了：做剩下的
      const part = start >= x.end ? null : x.shorten ? x.shorten(start, x.end) : { start }
      if (part) return [{ ...x, ...part }]
      missed.push(x)
      return []
    })
    .sort(byStart)
  const doing = giveWay(day, first, between, missed)
  // at：做到這裡是幾點（遲到的算晚一點結束，可能比實際晚幾分鐘）；busy：前一件事原定做到幾點
  let at = from.time
  let busy = at
  let place = from.place
  const commands: CommandInput[] = []
  const wait = (until: GameTime) => {
    if (until <= at) return
    commands.push({ type: 'wait', params: { minutes: until - at } })
    at = until
  }
  const go = (to: string | undefined) => {
    if (!to || to === place) return
    wait(leave)
    at += between(place, to)
    commands.push({ type: 'move', params: { to } })
    place = to
  }
  for (const x of doing) {
    const way = between(place, x.place)
    if (x.start < busy || at + way >= x.end) {
      missed.push(x)
      continue
    }
    wait(x.start - way)
    go(x.place)
    commands.push(...x.commands)
    at += x.end - x.start
    busy = x.end
  }
  // 睡前還走不了：在原地睡
  if (leave <= bed) go(night?.place)
  wait(bed)
  commands.push(...(night?.commands ?? []))
  const clashes = day.flatMap((a, i) => day.slice(i + 1).flatMap((b): RoutineClash['steps'][] => (a.kind && b.kind && a.kind.id !== b.kind.id && overlaps(a, b) ? [[a, b]] : [])))
  return { commands, missed: missed.sort(byStart).map((x) => x.label), clashes, next: { time: at + (night ? night.end - night.start : 0), place } }
}

/** 某一類優先時，別類的讓開：縮到最長的空檔裡（兩頭都來得及走），縮不成的記進 missed。沒有這一類時原樣 */
function giveWay(day: RoutineStep[], first: string | undefined, between: (a?: string, b?: string) => number, missed: RoutineStep[]): RoutineStep[] {
  const kept: RoutineStep[] = []
  // 同一類自己撞在一起的照舊留先開始的，沒留的不擋別人
  for (const x of day) if (first !== undefined && x.kind?.id === first && !kept.some((k) => overlaps(k, x))) kept.push(x)
  if (!kept.length) return day
  const out: RoutineStep[] = []
  for (const x of day) {
    if (x.kind?.id === first || !kept.some((k) => overlaps(k, x))) {
      out.push(x)
      continue
    }
    let best: RoutineStep | undefined
    for (let i = 0; i <= kept.length; i++) {
      const [prev, next] = [kept[i - 1], kept[i]]
      const start = prev ? Math.max(x.start, prev.end + between(prev.place, x.place)) : x.start
      const end = next ? Math.min(x.end, next.start - between(x.place, next.place)) : x.end
      const part = end > start ? x.shorten?.(start, end) : null
      if (part && (!best || part.end - part.start > best.end - best.start)) best = { ...x, ...part }
    }
    if (best) out.push(best)
    else missed.push(x)
  }
  return out.sort(byStart)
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
    from = plan.next
  }
  return { kinds: [...kinds.values()], clashes }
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
    const { commands, missed } = planDay(s, first)
    const r = await turn(ROUTINE_LABEL, { commands, intent: false, quiet: true })
    if (!r) return { ...out, stopped: ROUTINE_STOPPED }
    out.days = n
    out.missed.push(...missed)
    if (!r.quiet) return { ...out, stopped: whyStopped(s, r) }
  }
  return out
}
