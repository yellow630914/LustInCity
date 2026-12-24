// 照常過的一天怎麼排（architecture §39）：按鈕「照常過幾天」（routine.ts）與玩家打字說照常過（carry_on 指令，resolve.ts）共用。
// 只排時間、補上路程與等待；班、課、睡覺是什麼由模組用貢獻點 routine 告訴這裡。規則見 routine.ts 的開頭。

import { MINUTES_PER_DAY, type GameTime } from '../core/types'
import type { Resolution } from '../kernel/types'
import { formatDay, formatWorldTime } from '../kernel'
import { routeBetween } from '../modules/core'
import { moduleCtx, type Session } from './session'
import type { CommandInput } from './turn'

/**
 * 貢獻點 routine（參數：RoutineFrom）：主角從那時起照常會做的事，一次只看接下來的一天。值是 RoutineStep、RoutineStep[] 或 null。
 * - from.time 晚於現在時是往後看（routineClashes）：到時才知道的（精力）當作沒問題，其他照現在的資料。
 * - 做不了的（精力不夠、還沒開門）不要給：給了被拒絕，這一天就停在那裡。被狀態擋住的照給，由這裡看 routineBlocks
 */
export const ROUTINE_POINT = 'routine'
/** 貢獻點 routineBlocks（沒有參數）：現在有哪些指令做不了、到什麼時候。值是 RoutineBlock、RoutineBlock[] 或 null */
export const ROUTINE_BLOCKS_POINT = 'routineBlocks'
/** 貢獻點 routineDates（沒有參數）：約好的事，照常過時停在它之前，去不去由玩家決定。值是 RoutineDate、RoutineDate[] 或 null */
export const ROUTINE_DATES_POINT = 'routineDates'
/** 一次最多照常過幾天（按鈕與打字都是） */
export const ROUTINE_DAYS_MAX = 14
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
   * 可以只做一部分的才有（last 那一步也可以有：睡不到平常的時間就得起來時用）：給一段空檔（已經扣掉路程），回傳在這裡面做得成的樣子；做不成是 null。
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

/** 一件約好的事 */
export interface RoutineDate {
  start: GameTime
  end: GameTime
  /** 最晚停在什麼時候（不含路程；路程由這裡補） */
  at: GameTime
  /** 給人看的名稱（說明為什麼停下來） */
  label: string
  /** 在哪裡（地點 id） */
  place?: string
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

const isStep = (v: unknown): v is RoutineStep => {
  if (!isObject(v) || !Number.isFinite(v.start) || !Number.isFinite(v.end) || Number(v.end) <= Number(v.start)) return false
  if (v.kind !== undefined && !(isObject(v.kind) && typeof v.kind.id === 'string' && typeof v.kind.name === 'string')) return false
  return Array.isArray(v.commands) && v.commands.every((c) => isObject(c) && typeof c.type === 'string')
}

const isBlock = (v: unknown): v is RoutineBlock => isObject(v) && Array.isArray(v.commands) && (v.until === null || Number.isFinite(v.until))

const isDate = (v: unknown): v is RoutineDate => isObject(v) && [v.start, v.end, v.at].every(Number.isFinite) && typeof v.label === 'string'

const overlaps = (a: RoutineStep, b: RoutineStep) => a.start < b.end && b.start < a.end
const byStart = (a: RoutineStep, b: RoutineStep) => a.start - b.start

/** 接下來這一天：指令、沒去成的事、不同類的撞在一起的、大約什麼時候在哪裡結束 */
export interface DayPlan {
  commands: CommandInput[]
  missed: string[]
  clashes: [RoutineStep, RoutineStep][]
  next: RoutineFrom
  /** 這一天停在約好的事之前（它的名稱）：接下來要玩家自己決定，不要再往下過 */
  due?: string
}

/**
 * 接下來第一件約好的事，和最晚要停在什麼時候：提醒的時間，路遠的提早到趕得上；已經過了那時就停在開始那一刻。
 * until 那時（含）以後的不管：玩家自己說要過到那時。寫的就是照常會做的事（名稱有那一類的名稱、時間重疊，例：AI 也記了一筆上班）時不停
 */
function nextDate(dates: RoutineDate[], from: RoutineFrom, until: GameTime, steps: RoutineStep[], between: (a?: string, b?: string) => number): { at: GameTime; label: string } | null {
  const same = (d: RoutineDate) => steps.some((x) => x.kind && d.label.includes(x.kind.name) && x.start < d.end && d.start < x.end)
  const d = dates.filter((x) => x.start > from.time && x.start < until && !same(x)).sort((a, b) => a.start - b.start)[0]
  if (!d) return null
  const home = steps.find((x) => x.last)?.place
  const at = Math.min(d.at, d.start - Math.max(between(from.place, d.place), between(home, d.place)))
  return { at: at > from.time ? at : d.start, label: d.label }
}

/**
 * 排一天。first：哪一類優先；from：從什麼時候、哪裡開始（省略＝現在）；until：最晚到什麼時候，還沒做完的只做到那時。
 * 約好的事之前也停（nextDate）。只讀，不擲骰
 */
export function planDay(s: Session, first?: string, from: RoutineFrom = { time: s.state.time, place: s.state.locationId }, until: GameTime = Infinity): DayPlan {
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
  const date = nextDate(gather(ROUTINE_DATES_POINT).filter(isDate), from, until, steps, between)
  const end = Math.min(until, date?.at ?? Infinity)

  const missed: RoutineStep[] = []
  const day = steps
    .filter((x) => !x.last && (x.start < bed || x.late) && x.start < end)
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
  for (const step of doing) {
    const way = between(place, step.place)
    // 做到一半就到 end 的只做到那時
    const begin = Math.max(step.start, at + way)
    const cut = begin + step.end - step.start > end
    const part = cut ? (begin < end ? step.shorten?.(begin, end) : null) : undefined
    const x = part ? { ...step, ...part } : step
    if (step.start < busy || at + way >= step.end || part === null || (cut && !part)) {
      missed.push(step)
      continue
    }
    wait(x.start - way)
    go(x.place)
    commands.push(...x.commands)
    at += x.end - x.start
    busy = x.end
  }
  // 睡前還走不了：在原地睡；回到家就超過 end 了：不回去
  if (leave <= Math.min(bed, end) && at + between(place, night?.place) <= end) go(night?.place)
  wait(Math.min(bed, end))
  if (night && at < end) {
    // 睡不滿就到 end 了：睡到那時；睡不成就等到那時
    const part = at + night.end - night.start > end ? (night.shorten?.(at, end) ?? null) : night
    commands.push(...(part?.commands ?? []))
    at += part ? part.end - part.start : 0
    if (part !== night) wait(end)
  }
  const clashes = day.flatMap((a, i) => day.slice(i + 1).flatMap((b): DayPlan['clashes'] => (a.kind && b.kind && a.kind.id !== b.kind.id && overlaps(a, b) ? [[a, b]] : [])))
  return { commands, missed: missed.sort(byStart).map((x) => x.label), clashes, next: { time: at, place }, ...(date && at >= date.at ? { due: date.label } : {}) }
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

/**
 * 照常過到某個時候（玩家打字說的；指令 carry_on 判定後由 resolve.ts 叫）：和按鈕排得一樣，只是都在這一輪裡，正文一次寫完。
 * 一天做完跑一次 tick。約好的事快到、途中有事（鉤子、被拒絕、要玩家回答、進了場景）、過了 ROUTINE_DAYS_MAX 天時停下來。
 * from：上一次 tick 跑到哪裡。回傳有沒有過到那時：沒有時，玩家同一句話裡後面的事還沒發生
 */
export function carryOn(s: Session, until: GameTime, from: GameTime, out: Resolution): boolean {
  const ctx = moduleCtx(s)
  const cal = ctx.world.calendar
  const last = Math.min(until, s.state.time + ROUTINE_DAYS_MAX * MINUTES_PER_DAY)
  const count = () => out.rejected.length + out.pending.length
  const [blocked, hooks] = [count(), out.hooks.length]
  /** 要玩家決定接下來怎麼辦的 */
  const stuck = () => !!s.state.scene || count() > blocked
  const trouble = () => stuck() || out.hooks.length > hooks
  if (s.state.time > from) s.kernel.runTicks(ctx, { from, to: s.state.time }, out)
  let due: string | undefined
  let n = 0
  while (s.state.time < last && !trouble()) {
    const start = s.state.time
    const plan = planDay(s, undefined, undefined, last)
    const told = out.facts.length
    let done = true
    for (const c of plan.commands) {
      const before = out.facts.length
      s.kernel.resolve(ctx, [{ id: `t${s.state.turn}.r${++n}`, type: c.type, params: c.params ?? {}, source: 'ui', tier: s.kernel.command(c.type)?.tier ?? 1 }], out)
      done = !trouble()
      if (!done) break
      // 等了多久、走了哪段路每天都一樣，不寫（指令自己的那一句；它引起的別的事照寫）
      if (c.type === 'wait' || c.type === 'move') out.facts.splice(before, 1)
    }
    s.kernel.runTicks(ctx, { from: start, to: s.state.time }, out)
    const facts = [...out.facts.splice(told), ...(plan.missed.length ? [`沒去成：${plan.missed.join('、')}`] : [])]
    out.facts.push(`${formatDay(cal, start)}：${facts.join('；') || '照常過'}`)
    // 過到了：最後那一刻的提醒不算途中有事
    if (done && s.state.time >= until && !stuck()) return true
    if (done) due = plan.due
    if (due !== undefined || s.state.time === start) break
  }
  if (s.state.time >= until && !trouble()) return true
  const why = due !== undefined ? `快到約好的事了（${due}）` : trouble() ? '途中有事' : `一次最多照常過 ${ROUTINE_DAYS_MAX} 天`
  out.hooks.push({
    ai: `主角原本要照常過到${formatWorldTime(cal, until)}，${why}，現在停在這裡：正文寫到這裡就好，玩家說的後面的事還沒發生`,
    player: `照常過停在這裡：${why}`,
  })
  return false
}
