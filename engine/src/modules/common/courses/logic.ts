// courses 的共用邏輯：找卡、一堂一堂的時間、可以記到課的是哪一堂。都只讀。

import type { GameTime, LocationDef, ModuleContext } from '../../../kernel'
import { calendarDate, clipText, dayNumberOf, dayStart, nameKey, weekdayNames } from '../../../kernel'
import { dataOf, parseTime, termAt, termSpan } from './data'
import { COURSES_ID, DAY, EARLY_MINUTES, NAME_MAX, TEXT_MAX, type Course, type CourseDef, type CourseState, type Slot } from './types'

export const stateOf = (ctx: ModuleContext): CourseState => ctx.slice<CourseState>(COURSES_ID) ?? { items: [] }
export const itemsOf = (ctx: ModuleContext) => stateOf(ctx).items

// ---- 參數 ----

export const str = (v: unknown, max = TEXT_MAX): string => {
  const s = typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : ''
  return clipText(s, max)
}
export const nameArg = (v: unknown) => str(v, NAME_MAX)

/** min 以上的整數（數字，或只有數字的字串）；看不懂時 undefined */
export function intArg(v: unknown, min: number): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : NaN
  return Number.isSafeInteger(n) && n >= min ? n : undefined
}

export function moneyArg(v: unknown): number | undefined {
  return intArg(typeof v === 'string' ? v.replace(/[,，\s¥￥$元]/g, '') : v, 1)
}

// ---- 地點 ----

export const findPlace = (ctx: ModuleContext, ref: string | undefined) => (ref ? ctx.query<LocationDef>('core.space.find', ref) : undefined)
export const placeName = (ctx: ModuleContext, ref: string | undefined) => (ref ? (findPlace(ctx, ref)?.name ?? ref) : '')
/** 主角在這個地點（含底下的地點）；地點對不上任何地點時 false */
export function atPlace(ctx: ModuleContext, ref: string | undefined): boolean {
  const p = findPlace(ctx, ref)
  return !!p && ctx.query<boolean>('core.space.within', ctx.state.locationId, p.id) === true
}
/** 能不能在這裡上這門課：卡上的地點對不上任何地點時不檢查 */
export const canBeHere = (ctx: ModuleContext, card: Course) => !findPlace(ctx, card.place) || atPlace(ctx, card.place)

/** 人在談得到課的地點：目錄某門課的地點，或資料另外列的 */
export function courseTalk(ctx: ModuleContext): boolean {
  const data = dataOf(ctx.world)
  return data.places.some((p) => atPlace(ctx, p)) || data.catalog.some((c) => atPlace(ctx, c.place))
}

// ---- 找卡 ----

const namesOf = (c: Course) => [c.name, ...(c.aliases ?? [])].map(nameKey)
/** AI 常把清單上的 id 和名稱照抄在一起（「c9 職場進修班」；M8-WB-09）：整串對不到時拿第一個空白前的字再找 */
export const byId = (ctx: ModuleContext, id: unknown) => {
  const ref = str(id)
  const items = itemsOf(ctx)
  return items.find((c) => c.id === ref) ?? items.find((c) => c.id === ref.split(/\s/)[0])
}
/** 同名的取最新的那一張 */
export function byName(ctx: ModuleContext, name: string, ok: (c: Course) => boolean = () => true): Course | undefined {
  const key = nameKey(name)
  return key ? [...itemsOf(ctx)].reverse().find((c) => ok(c) && namesOf(c).includes(key)) : undefined
}
/** 指令的 course 參數：卡的 id 或課名 */
export const findRef = (ctx: ModuleContext, ref: unknown, ok: (c: Course) => boolean = () => true) => {
  const card = byId(ctx, ref)
  return card && ok(card) ? card : byName(ctx, str(ref), ok)
}

export const sameName = (a: string, b: string) => nameKey(a) === nameKey(b)

/** 清單與目錄裡叫這個名字（或 id）的課 */
export function findDef(ctx: ModuleContext, ref: string): CourseDef | undefined {
  if (!ref) return undefined
  const { school, offer } = stateOf(ctx)
  const hit = (d: CourseDef) => d.id === ref || sameName(d.name, ref)
  return (school ? offer?.courses.find(hit) : undefined) ?? dataOf(ctx.world).catalog.find(hit)
}

/** 這一學期的清單，玩家有沒有選過 */
export const picked = (ctx: ModuleContext) => itemsOf(ctx).some((c) => c.term !== undefined && c.term === stateOf(ctx).offer?.term)

// ---- 學期 ----

export const weekDaysOf = (ctx: ModuleContext) => weekdayNames(ctx.world.calendar).length || 7
export const weekMinutes = (ctx: ModuleContext) => weekDaysOf(ctx) * DAY
export const termNow = (ctx: ModuleContext) => termAt(dataOf(ctx.world), ctx.state.time, weekDaysOf(ctx))
/** 現在用得到的是哪一學期：休息中就是下一個 */
export const targetTerm = (ctx: ModuleContext) => {
  const t = termNow(ctx)
  return t.inBreak ? t.n + 1 : t.n
}
export const spanOfTerm = (ctx: ModuleContext, n: number) => termSpan(dataOf(ctx.world), n, weekDaysOf(ctx))

// ---- 一堂一堂 ----

export interface Occurrence {
  start: GameTime
  end: GameTime
}

export const slotsOf = (ctx: ModuleContext, card: { time?: string }) => parseTime(ctx.world.calendar, card.time).slots

/** 開始時間在 [a, b) 裡的每一堂（依時間排）；只給短的範圍用 */
export function between(ctx: ModuleContext, slots: Slot[], a: GameTime, b: GameTime): Occurrence[] {
  const out: Occurrence[] = []
  const names = weekdayNames(ctx.world.calendar)
  if (!slots.length || !names.length) return out
  const first = names.indexOf(calendarDate(ctx.world.calendar, 0).weekdayName ?? '')
  for (let day = Math.max(0, Math.floor(a / DAY)); day * DAY < b; day++)
    for (const s of slots) {
      const start = day * DAY + s.start
      if (s.weekday === (first + day) % names.length && start >= a && start < b) out.push({ start, end: start + s.minutes })
    }
  return out.sort((x, y) => x.start - y.start)
}

/** 這一堂在這張卡現在的時段裡（含開課與上完的範圍） */
export function isOccurrence(ctx: ModuleContext, card: Course, start: GameTime): boolean {
  if (start < card.from || (card.until !== undefined && start >= card.until)) return false
  return between(ctx, slotsOf(ctx, card), start, start + 1).length > 0
}

const untilOf = (card: Course) => card.until ?? Number.MAX_SAFE_INTEGER

const isOff = (card: Course, o: Occurrence) => !!card.off?.includes(o.start)

/** 開課日之後、上完之前，a（含）以後的第一堂（停掉的不算） */
export function nextClass(ctx: ModuleContext, card: Course, a: GameTime): Occurrence | undefined {
  const lo = Math.max(a, card.from)
  return between(ctx, slotsOf(ctx, card), lo, Math.min(untilOf(card), lo + 2 * weekMinutes(ctx))).find((o) => !isOff(card, o))
}

/** 這一輪開始的時間（沒有紀錄時是現在） */
function turnStart(ctx: ModuleContext): GameTime {
  const { events, turn, time } = ctx.state
  for (let i = events.length - 1; i >= 0 && events[i]!.turn >= turn; i--) if (events[i]!.type === 'turn_started') return events[i]!.at
  return time
}

/** 往回找「這一輪裡剛結束的」最多找幾天 */
const LOOKBACK_DAYS = 400

/**
 * 可以記到課的堂（優先序：正在上的 → 剛結束的 → 快開始的）：今天的，或這一輪裡剛結束的，而且比 got 晚。
 * 快開始＝EARLY_MINUTES 內（早上提到課、萃取誤寫時，不占掉晚上那一堂）。
 * 沒有固定時段的課一天最多一次（回傳今天 0:00）
 */
export function recordable(ctx: ModuleContext, card: Course): Occurrence[] {
  const now = ctx.state.time
  if (card.status === 'proposed') return []
  const today = dayStart(dayNumberOf(now))
  const slots = slotsOf(ctx, card)
  if (!slots.length) {
    if (card.from > now || now > untilOf(card) || (card.got !== undefined && card.got >= today)) return []
    return [{ start: today, end: today }]
  }
  const began = turnStart(ctx)
  const lo = Math.max(card.from, (card.got ?? -1) + 1, Math.min(today, Math.max(began, now - LOOKBACK_DAYS * DAY)) - DAY)
  const list = between(ctx, slots, lo, Math.min(untilOf(card), today + DAY)).filter((o) => !isOff(card, o) && (o.start >= today || (o.end > began && o.end <= now)))
  const ongoing = list.filter((o) => o.start <= now && o.end > now)
  const done = list.filter((o) => o.end <= now).reverse()
  const soon = list.filter((o) => o.start > now && o.start <= now + EARLY_MINUTES)
  return [...ongoing, ...done, ...soon]
}

/** 記到了哪幾堂之後的 got */
export const gotOf = (list: Occurrence[]) => Math.max(...list.map((o) => o.start))

/** 應到：下課了的堂才算。since 之前的照存下的底數，之後的現算（停掉的不算） */
export function heldNow(ctx: ModuleContext, card: Course): number {
  const slots = slotsOf(ctx, card)
  if (card.status === 'proposed' || !slots.length) return card.held
  const now = ctx.state.time
  const week = weekMinutes(ctx)
  const lo = Math.max(card.since ?? 0, card.from)
  const hi = Math.min(now, card.until ?? now)
  const ended = (a: GameTime, b: GameTime) => between(ctx, slots, a, b).filter((o) => o.end <= now)
  // 整週用乘的（一次跳幾年也一樣快），最後的一兩週一堂一堂看
  const weeks = Math.max(0, Math.floor((hi - lo) / week) - 1)
  const off = (card.off ?? []).filter((t) => t >= lo && t < hi && ended(t, t + 1).length).length
  return card.held + weeks * slots.length + ended(lo + weeks * week, hi).length - off
}

/** 最近下課的一堂（開始時間） */
export function lastClass(ctx: ModuleContext, card: Course): GameTime | undefined {
  const now = ctx.state.time
  const list = between(ctx, slotsOf(ctx, card), Math.max(card.from, now - 2 * weekMinutes(ctx)), Math.min(now, card.until ?? now))
  return list.filter((o) => o.end <= now && !isOff(card, o)).at(-1)?.start
}

/** 給人看與給 AI 看的應到 */
export const heldOf = (ctx: ModuleContext, card: Course) => Math.max(heldNow(ctx, card), card.attended)
