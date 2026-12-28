// 曆法（01 章 §3.1、06 章 §7.1）：日期、星期、週與月的界線，一律由「遊戲時間 + 世界包的曆法」推導，不存進狀態（INV-18）。
// 曆法是世界包的資料（WorldPack.calendar）：公曆、自訂曆法（固定天數的月份、任意長度的星期），或沒有曆法（只用「第 N 天」）。
// 這裡只做純計算，不依賴執行環境的日期 API，所以重播與換環境都得到一樣的結果。

import { MINUTES_PER_DAY, type GameTime } from '../core/types'
import type { CalendarDef, DayPartDef } from './types'

/** 公曆預設的星期名稱（從星期一開始） */
export const DEFAULT_WEEKDAYS = ['週一', '週二', '週三', '週四', '週五', '週六', '週日']

/** 沒有曆法時，給 tick 用的週與月的長度（天） */
export const PLAIN_WEEK_DAYS = 7
export const PLAIN_MONTH_DAYS = 30

/** 某個遊戲時間在曆法上的日期 */
export interface CalendarDate {
  /** 遊戲第幾天（1 起） */
  dayNumber: number
  /** 當天的「HH:MM」 */
  clock: string
  /** 以下只有世界有曆法時才有 */
  year?: number
  /** 月（1 起） */
  month?: number
  monthName?: string
  /** 當月第幾天（1 起） */
  day?: number
  /** 星期（weekdays 的索引，0 起）；曆法不用星期時沒有 */
  weekday?: number
  weekdayName?: string
  /** 日期的寫法，例「2025 年 9 月 12 日」 */
  label?: string
  /** 短寫，例「9/12」 */
  short?: string
}

export type CalendarPeriod = 'day' | 'week' | 'month'

// ---- 公曆的換算（Howard Hinnant 的 days_from_civil / civil_from_days；1970-01-01 為 0） ----

const fdiv = (a: number, b: number) => Math.floor(a / b)
const mod = (a: number, b: number) => ((a % b) + b) % b

export function daysFromCivil(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y
  const era = fdiv(yy, 400)
  const yoe = yy - era * 400
  const doy = fdiv(153 * (m + (m > 2 ? -3 : 9)) + 2, 5) + d - 1
  const doe = yoe * 365 + fdiv(yoe, 4) - fdiv(yoe, 100) + doy
  return era * 146097 + doe - 719468
}

export function civilFromDays(z: number): { year: number; month: number; day: number } {
  const zz = z + 719468
  const era = fdiv(zz, 146097)
  const doe = zz - era * 146097
  const yoe = fdiv(doe - fdiv(doe, 1460) + fdiv(doe, 36524) - fdiv(doe, 146096), 365)
  const doy = doe - (365 * yoe + fdiv(yoe, 4) - fdiv(yoe, 100))
  const mp = fdiv(5 * doy + 2, 153)
  const day = doy - fdiv(153 * mp + 2, 5) + 1
  const month = mp + (mp < 10 ? 3 : -9)
  return { year: yoe + era * 400 + (month <= 2 ? 1 : 0), month, day }
}

const gregorianDaysIn = (y: number, m: number) => {
  if (m === 2) return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28
  return [4, 6, 9, 11].includes(m) ? 30 : 31
}

/** 「年-月-日」（也接受 / 或 .）；年可以是負數 */
export function parseYmd(text: string): { year: number; month: number; day: number } | null {
  const m = /^\s*(-?\d+)\s*[-/.]\s*(\d+)\s*[-/.]\s*(\d+)\s*$/.exec(text)
  return m ? { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) } : null
}

// ---- 曆法的正規化 ----

type Resolved =
  | { kind: 'plain' }
  | { kind: 'gregorian'; epoch: number; weekdays: string[]; monthNames?: string[]; format: string }
  | { kind: 'custom'; months: { name: string; days: number }[]; yearLength: number; epoch: number; weekdays: string[]; startWeekday: number; format: string }

const PLAIN: Resolved = { kind: 'plain' }
const cache = new WeakMap<CalendarDef, Resolved>()

/** 曆法設定的問題（世界包消毒時用；有問題的曆法不採用） */
export function calendarProblems(def: CalendarDef): string[] {
  const out: string[] = []
  const ymd = parseYmd(def.start ?? '')
  if (def.system !== 'gregorian' && def.system !== 'custom') return ['system 要是 gregorian 或 custom']
  if (!ymd) return ['start 要寫成「年-月-日」']
  if (def.system === 'gregorian') {
    if (ymd.month < 1 || ymd.month > 12 || ymd.day < 1 || ymd.day > gregorianDaysIn(ymd.year, ymd.month)) out.push(`公曆沒有 ${def.start} 這一天`)
    if (def.weekdays && def.weekdays.length !== 7) out.push('公曆的 weekdays 要 7 個（從星期一開始）')
    if (def.months && def.months.length !== 12) out.push('公曆的 months 要 12 個')
  } else {
    const months = def.months ?? []
    if (!months.length) out.push('自訂曆法要有 months（名稱與天數）')
    if (months.some((m) => !Number.isInteger(m.days) || (m.days ?? 0) < 1)) out.push('自訂曆法每個月的天數要是正整數')
    const month = months[ymd.month - 1]
    if (months.length && (!month || ymd.day < 1 || ymd.day > (month.days ?? 0))) out.push(`這套曆法沒有 ${def.start} 這一天`)
    if (def.weekdays && !def.weekdays.length) out.push('weekdays 不能是空的（不用星期就省略）')
  }
  return out
}

function resolve(def: CalendarDef | undefined): Resolved {
  if (!def) return PLAIN
  const hit = cache.get(def)
  if (hit) return hit
  let r: Resolved = PLAIN
  const ymd = parseYmd(def.start ?? '')
  if (ymd && !calendarProblems(def).length) {
    if (def.system === 'gregorian') {
      const monthNames = def.months?.map((m) => m.name)
      r = {
        kind: 'gregorian',
        epoch: daysFromCivil(ymd.year, ymd.month, ymd.day),
        weekdays: def.weekdays ?? DEFAULT_WEEKDAYS,
        ...(monthNames ? { monthNames } : {}),
        format: def.format ?? (monthNames ? '{year} 年 {monthName} {day} 日' : '{year} 年 {month} 月 {day} 日'),
      }
    } else {
      const months = (def.months ?? []).map((m) => ({ name: m.name, days: m.days! }))
      const yearLength = months.reduce((a, m) => a + m.days, 0)
      const before = months.slice(0, ymd.month - 1).reduce((a, m) => a + m.days, 0)
      r = {
        kind: 'custom',
        months,
        yearLength,
        epoch: ymd.year * yearLength + before + ymd.day - 1,
        weekdays: def.weekdays ?? [],
        startWeekday: Math.max(0, Math.floor(def.startWeekday ?? 0)),
        format: def.format ?? '{year} 年 {monthName} {day} 日',
      }
    }
  }
  cache.set(def, r)
  return r
}

/** 這套曆法有沒有日期（有年月日）；沒有曆法的世界只有「第 N 天」 */
export function hasDates(def: CalendarDef | undefined): boolean {
  return resolve(def).kind !== 'plain'
}

/** 這套曆法的星期名稱（不用星期時是空陣列） */
export function weekdayNames(def: CalendarDef | undefined): string[] {
  const r = resolve(def)
  return r.kind === 'plain' ? [] : r.weekdays
}

const pad = (n: number) => String(n).padStart(2, '0')

/** 遊戲第幾天（1 起） */
export const dayNumberOf = (t: GameTime) => Math.floor(t / MINUTES_PER_DAY) + 1

/** 某一天開始的遊戲時間（那一天的 00:00） */
export const dayStart = (dayNumber: number): GameTime => (dayNumber - 1) * MINUTES_PER_DAY

/** 某個遊戲時間在曆法上的日期 */
export function calendarDate(def: CalendarDef | undefined, t: GameTime): CalendarDate {
  const idx = Math.floor(t / MINUTES_PER_DAY)
  const minute = t - idx * MINUTES_PER_DAY
  const base: CalendarDate = { dayNumber: idx + 1, clock: `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}` }
  const r = resolve(def)
  if (r.kind === 'plain') return base
  let year: number
  let month: number
  let day: number
  let monthName: string | undefined
  let weekday: number | undefined
  if (r.kind === 'gregorian') {
    const z = r.epoch + idx
    ;({ year, month, day } = civilFromDays(z))
    monthName = r.monthNames?.[month - 1]
    weekday = mod(z + 3, 7) // 1970-01-01 是星期四；索引 0 是星期一
  } else {
    const abs = r.epoch + idx
    year = fdiv(abs, r.yearLength)
    let rest = abs - year * r.yearLength
    let i = 0
    while (rest >= r.months[i]!.days) rest -= r.months[i++]!.days
    month = i + 1
    day = rest + 1
    monthName = r.months[i]!.name
    if (r.weekdays.length) weekday = mod(r.startWeekday + idx, r.weekdays.length)
  }
  const weekdayName = weekday === undefined ? undefined : r.weekdays[weekday]
  const label = r.format
    .replaceAll('{year}', String(year))
    .replaceAll('{month}', String(month))
    .replaceAll('{monthName}', monthName ?? String(month))
    .replaceAll('{day}', String(day))
    .replaceAll('{weekday}', weekdayName ?? '')
    .trim()
  return {
    ...base,
    year,
    month,
    ...(monthName ? { monthName } : {}),
    day,
    ...(weekday !== undefined ? { weekday, weekdayName: weekdayName! } : {}),
    label,
    short: `${month}/${day}`,
  }
}

/** 「第 12 天（週五）21:40」；不用星期的曆法是「第 12 天 21:40」（和 formatGameTime 一樣） */
export function formatWorldTime(def: CalendarDef | undefined, t: GameTime): string {
  const d = calendarDate(def, t)
  return d.weekdayName ? `第 ${d.dayNumber} 天（${d.weekdayName}）${d.clock}` : `第 ${d.dayNumber} 天 ${d.clock}`
}

/** 給玩家看的現在：「2025 年 9 月 12 日（週五）21:40」；short 是「9/12（週五）21:40」。沒有曆法的世界是「第 12 天 21:40」 */
export function formatDate(def: CalendarDef | undefined, t: GameTime, short = false): string {
  const d = calendarDate(def, t)
  const day = short ? d.short : d.label
  if (!day) return formatWorldTime(def, t)
  return d.weekdayName ? `${day}（${d.weekdayName}）${d.clock}` : `${day} ${d.clock}`
}

/** 記憶（紀要、摘要、筆記）裡的日子：「9/12（週五，第 12 天）」。沒有曆法的世界和 formatDay 一樣 */
export function formatMemoryDay(def: CalendarDef | undefined, t: GameTime): string {
  const d = calendarDate(def, t)
  if (!d.short) return formatDay(def, t)
  return `${d.short}（${d.weekdayName ? `${d.weekdayName}，` : ''}第 ${d.dayNumber} 天）`
}

/** 記憶裡的時間：「9/12（週五，第 12 天）21:40」。沒有曆法的世界和 formatWorldTime 一樣 */
export function formatMemoryTime(def: CalendarDef | undefined, t: GameTime): string {
  const d = calendarDate(def, t)
  return d.short ? `${formatMemoryDay(def, t)}${d.clock}` : formatWorldTime(def, t)
}

/** 「第 12 天（週五）」／「第 12 天」 */
export function formatDay(def: CalendarDef | undefined, t: GameTime): string {
  const d = calendarDate(def, t)
  return d.weekdayName ? `第 ${d.dayNumber} 天（${d.weekdayName}）` : `第 ${d.dayNumber} 天`
}

/**
 * 週期的編號（給 tick 判斷有沒有跨過界線）：day 是第幾天；week 以星期的第一天為界（不用星期時每 7 天）；
 * month 以曆法的月為界（沒有曆法時每 30 天）。只比較大小，數字本身沒有意義。
 */
export function periodIndex(def: CalendarDef | undefined, t: GameTime, period: CalendarPeriod): number {
  const idx = Math.floor(t / MINUTES_PER_DAY)
  if (period === 'day') return idx
  const r = resolve(def)
  if (period === 'week') {
    if (r.kind === 'gregorian') return fdiv(r.epoch + idx + 3, 7)
    if (r.kind === 'custom' && r.weekdays.length) return fdiv(r.startWeekday + idx, r.weekdays.length)
    return fdiv(idx, PLAIN_WEEK_DAYS)
  }
  if (r.kind === 'plain') return fdiv(idx, PLAIN_MONTH_DAYS)
  const d = calendarDate(def, t)
  return d.year! * (r.kind === 'gregorian' ? 12 : r.months.length) + d.month! - 1
}

// ---- 一天裡的時段（04 章 §5；ADR 0020） ----

/**
 * 框架預設的時段：04 章 §5 的五個時段（morning 06:00–09:00、day 09:00–18:00、evening 18:00–22:00、
 * night 22:00–02:00、late_night 02:00–06:00）。世界包的 base 包可以用 dayParts 換掉。
 */
export const DEFAULT_DAY_PARTS: readonly DayPartDef[] = Object.freeze([
  { id: 'late_night', name: '凌晨', start: '02:00' },
  { id: 'morning', name: '早上', start: '06:00' },
  { id: 'day', name: '白天', start: '09:00' },
  { id: 'evening', name: '晚上', start: '18:00' },
  { id: 'night', name: '深夜', start: '22:00' },
])

/** 時段的開始時刻「HH:MM」→ 當天第幾分鐘；寫法不對回傳 undefined（世界包的資料只收這一種寫法） */
export function dayPartStart(start: unknown): number | undefined {
  const m = typeof start === 'string' ? /^\s*(\d{1,2}):(\d{2})\s*$/.exec(start) : null
  if (!m) return undefined
  const h = Number(m[1])
  const mm = Number(m[2])
  return h < 24 && mm < 60 ? h * 60 + mm : undefined
}

/** 時段設定的問題（世界包消毒時用；有問題的設定不採用，改用預設） */
export function dayPartProblems(parts: DayPartDef[]): string[] {
  const out: string[] = []
  if (!parts.length) return ['至少要有一個時段']
  const seen = new Set<number>()
  parts.forEach((p, i) => {
    const m = dayPartStart(p.start)
    if (m === undefined) out.push(`第 ${i + 1} 個時段的 start 要寫成「HH:MM」`)
    else if (seen.has(m)) out.push(`有兩個時段都從 ${p.start} 開始`)
    else seen.add(m)
    if (!p.id.trim()) out.push(`第 ${i + 1} 個時段沒有 id`)
  })
  return out
}

interface ResolvedParts {
  /** 依開始時刻排序 */
  parts: DayPartDef[]
  /** 各時段開始的分鐘（遞增） */
  starts: number[]
}

const partsCache = new WeakMap<readonly DayPartDef[], ResolvedParts>()

function resolveParts(list: readonly DayPartDef[] | undefined): ResolvedParts {
  const key = list ?? DEFAULT_DAY_PARTS
  const hit = partsCache.get(key)
  if (hit) return hit
  const src = key.length && !dayPartProblems([...key]).length ? key : DEFAULT_DAY_PARTS
  const parts = [...src].sort((a, b) => dayPartStart(a.start)! - dayPartStart(b.start)!)
  const r = { parts, starts: parts.map((p) => dayPartStart(p.start)!) }
  partsCache.set(key, r)
  return r
}

/**
 * 時段的編號：從遊戲開始算起跨過了幾個時段的界線（每跨過一個加一）。只比較大小，數字本身沒有意義；
 * 兩個時間的編號相同，就是在同一個時段裡（跨過午夜的時段，例 22:00–02:00，前後兩天算同一個）。
 * parts：世界的時段（World.dayParts）；省略或設定有問題時用 DEFAULT_DAY_PARTS
 */
export function dayPartIndex(parts: readonly DayPartDef[] | undefined, t: GameTime): number {
  const { starts } = resolveParts(parts)
  const day = Math.floor(t / MINUTES_PER_DAY)
  const minute = t - day * MINUTES_PER_DAY
  let k = 0
  while (k < starts.length && starts[k]! <= minute) k++
  return day * starts.length + k
}

/** 某個遊戲時間在哪一個時段（index 同 dayPartIndex） */
export function dayPartOf(parts: readonly DayPartDef[] | undefined, t: GameTime): DayPartDef & { index: number } {
  const r = resolveParts(parts)
  const index = dayPartIndex(parts, t)
  const n = r.parts.length
  // 編號除以時段數的餘數 k：今天已經開始了 k 個時段；k 是 0 表示還在昨天最後一個時段（跨過午夜的那一個）
  const k = mod(index, n)
  return { ...r.parts[(k + n - 1) % n]!, index }
}

/** 曆法上的某一天是遊戲第幾天（可能 ≤ 0，表示在開局以前）；曆法沒有這一天時回傳 undefined */
export function dayNumberOfDate(def: CalendarDef | undefined, year: number, month: number, day: number): number | undefined {
  const r = resolve(def)
  if (r.kind === 'plain') return undefined
  if (r.kind === 'gregorian') {
    if (month < 1 || month > 12 || day < 1 || day > gregorianDaysIn(year, month)) return undefined
    return daysFromCivil(year, month, day) - r.epoch + 1
  }
  const m = r.months[month - 1]
  if (!m || day < 1 || day > m.days) return undefined
  const before = r.months.slice(0, month - 1).reduce((a, x) => a + x.days, 0)
  return year * r.yearLength + before + day - 1 - r.epoch + 1
}

/** findDay 沒寫年份時往後找幾年（公曆的 2/29 最多隔 8 年才有） */
const FIND_YEARS = 8

/**
 * 把 AI 寫的日期換成遊戲第幾天（行事曆用）：「第 14 天」「2025-09-12」「9/12」「9 月 12 日」「霜月 12 日」。
 * 沒寫年份時取 fromDay 當天或之後最近的那一天。認不出來回傳 undefined。
 */
export function findDay(def: CalendarDef | undefined, text: string, fromDay: number): number | undefined {
  const t = text.trim()
  const nth = /第\s*(\d+)\s*天/.exec(t)
  if (nth) return Number(nth[1])
  if (/^\d+$/.test(t)) return Number(t)
  const r = resolve(def)
  if (r.kind === 'plain') return undefined
  const full = /(-?\d+)\s*[-/.年]\s*(\d+)\s*[-/.月]\s*(\d+)/.exec(t)
  if (full) return dayNumberOfDate(def, Number(full[1]), Number(full[2]), Number(full[3]))
  let month: number | undefined
  let day: number | undefined
  const md = /(\d+)\s*[-/月]\s*(\d+)/.exec(t)
  if (md) {
    month = Number(md[1])
    day = Number(md[2])
  } else {
    const names = r.kind === 'custom' ? r.months.map((m) => m.name) : (r.monthNames ?? [])
    const i = names.findIndex((n) => n && t.includes(n))
    const d = /(\d+)/.exec(i >= 0 ? t.slice(t.indexOf(names[i]!) + names[i]!.length) : '')
    if (i >= 0 && d) {
      month = i + 1
      day = Number(d[1])
    }
  }
  if (month === undefined || day === undefined) return undefined
  const year = calendarDate(def, dayStart(fromDay)).year!
  // 今天或之後最近的那一天。公曆的 2/29 要往後找到閏年（BND-8；最多 8 年，例：2096 之後的下一個是 2104）
  for (let y = year; y <= year + FIND_YEARS; y++) {
    const n = dayNumberOfDate(def, y, month, day)
    if (n !== undefined && n >= fromDay) return n
  }
  return undefined
}

// ---- AI 寫的時刻與日子（行事曆、萃取的時間同步共用） ----

const textOf = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')

/** 一天裡的時段（只用來判斷上午或下午，也是「只寫一個數字」時允許夾在旁邊的字） */
const DAY_PARTS = /凌晨|清晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜裡|夜里|半夜|深夜|am|pm|a\.m\.|p\.m\./gi
const AFTERNOON = /下午|傍晚|晚上|夜裡|夜里|深夜|pm|p\.m\./i

/**
 * 「20:00」「8:05」「20點」「20點30分」「晚上8點」「8點半」「20」→ 當天第幾分鐘；看不懂回傳 undefined。
 * 帶日期的寫法（「2025-09-03 20:00」「9/3 20:00」「第3天 20:00」）取後面的時刻，日期裡的數字不當成小時（BND-3）：
 * 1. 先找「時:分」（冒號；小時與分鐘都不和別的數字相連）；
 * 2. 再找「N點／N時」（前面不接數字與「小」，排除「3小時」這種時間長度）；
 * 3. 都沒有時，整段只有一個一兩位數的數字（可以夾著時段的字，例「晚上8」）才當成小時。
 * 找到了但數值不對（25:00、20:60）就是看不懂，不再往下找。
 */
export function parseClock(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v >= 0 && v <= 24 ? Math.round(v * 60) : undefined
  return matchClock(textOf(v))?.minute
}

/** parseClock 在字串裡找到的時刻：minute 是數值不對時的 undefined；from–to 是時刻在字串裡的位置（拿掉之後剩下的是日子） */
interface ClockMatch {
  minute: number | undefined
  from: number
  to: number
}

function matchClock(t: string): ClockMatch | undefined {
  if (!t) return undefined
  let h: number
  let mm: number
  let from: number
  let to: number
  const colon = /(?<![\d:：])(\d{1,2})\s*[:：]\s*(\d{1,2})(?!\d)/.exec(t)
  const word = colon ? null : /(?<![\d小])(\d{1,2})\s*[點点時时](?:\s*(\d{1,2})\s*分?)?/.exec(t)
  if (colon) {
    h = Number(colon[1])
    mm = Number(colon[2])
    from = colon.index
    to = from + colon[0].length
  } else if (word) {
    h = Number(word[1])
    mm = word[2] ? Number(word[2]) : /半/.test(t.slice(word.index)) ? 30 : 0
    from = word.index
    to = from + word[0].length
    // 「8點半」「8點整」的半、整也算時刻的一部分
    to += /^\s*[半整]?/.exec(t.slice(to))![0].length
  } else {
    const bare = /^(\d{1,2})$/.exec(t.replace(DAY_PARTS, '').replace(/\s+/g, ''))
    if (!bare) return undefined
    h = Number(bare[1])
    mm = 0
    from = 0
    to = t.length
  }
  if (AFTERNOON.test(t) && h < 12) h += 12
  const ok = !(h > 24 || mm > 59 || (h === 24 && mm > 0))
  return { minute: ok ? h * 60 + mm : undefined, from, to }
}

/**
 * 「日子＋時刻」拆開（wait 的 until；萃取送來時記成 advance_time 的 time＋day）：
 * minute 是 parseClock 讀到的時刻（看不懂是 undefined）；day 是拿掉時刻與時段的字（早上、晚上……）之後剩下的日子，沒有寫日子時是空字串。
 * 例：「9/10 08:00」→ 480、「9/10」；「明天早上7點半」→ 450、「明天」；「20:00」→ 1200、「」
 */
export function splitDateTime(v: unknown): { minute: number | undefined; day: string } {
  if (typeof v === 'number') return { minute: parseClock(v), day: '' }
  const t = textOf(v)
  const m = matchClock(t)
  if (!m) return { minute: undefined, day: t }
  const day = `${t.slice(0, m.from)} ${t.slice(m.to)}`.replace(DAY_PARTS, ' ').replace(/[\s,，、]+/g, ' ').trim()
  return { minute: m.minute, day }
}

const RELATIVE_DAYS: [string, number][] = (
  [
    ['大後天', 3],
    ['大后天', 3],
    ['今天', 0],
    ['今晚', 0],
    ['明天', 1],
    ['明晚', 1],
    ['後天', 2],
    ['后天', 2],
  ] as [string, number][]
).sort((a, b) => b[0].length - a[0].length)

/**
 * 天亮的時刻：這之前說的「明天」是睡醒之後的那個白天，也就是曆法上的今天（AI-21：凌晨兩點「睡到明天下午」多睡了一天）。
 * 日期對照（core.calendar）照同一個算法標明天、後天
 */
export const DAWN_MINUTE = 5 * 60
/** 說「明天」時從第幾天算起：天亮前是前一天 */
export const spokenToday = (now: GameTime): number => dayNumberOf(now) - (now - dayStart(dayNumberOf(now)) < DAWN_MINUTE ? 1 : 0)

/**
 * AI 寫的日子 → 第幾天（1 起）：第 N 天、數字、日期（照曆法）、今天／明天／後天（天亮前的明天見 DAWN_MINUTE）、星期名稱。
 * 星期名稱指「下一個那一天」：今天的 minuteOfDay 已經過了就再下一個。看不懂回傳 undefined。
 */
export function parseDayRef(def: CalendarDef | undefined, v: unknown, now: GameTime, minuteOfDay = 0): number | undefined {
  const today = dayNumberOf(now)
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v)
  const t = textOf(v)
  if (!t) return undefined
  for (const [w, d] of RELATIVE_DAYS) if (t.includes(w)) return (d ? spokenToday(now) : today) + d
  const names = weekdayNames(def)
  const w = names.findIndex((n) => n && t.includes(n))
  if (w >= 0 && !/\d/.test(t)) {
    const todayW = calendarDate(def, now).weekday ?? 0
    let n = today + ((w - todayW + names.length) % names.length)
    if (dayStart(n) + minuteOfDay < now) n += names.length
    return n
  }
  return findDay(def, t, today)
}

/** parseDateTime 的結果：看不懂時說是哪一部分（時刻或日子） */
export type DateTimeRef = { ok: true; at: GameTime } | { ok: false; part: 'clock' | 'day' }

/**
 * AI 寫的「日子＋時刻」→ 遊戲時間（wait 的 until：「等到某天某時」由引擎算要等多久）。
 * 寫法：「9/10 08:00」「第 10 天 08:00」「2025-09-10 08:00」「明天 07:00」「週五 20:00」「明天早上7點半」。
 * - 時刻照 parseClock，一定要有；日子是拿掉時刻之後剩下的部分，照 parseDayRef（沒寫年份的日期取今天或之後最近的那一天，
 *   星期名稱取下一個那一天：和行事曆的 day 同一套寫法）。
 * - 只寫時刻：下一次到這個時刻（今天還沒到就是今天，已經到了或過了就是明天），和 sleep 的 until 一樣。
 * 只換算，不檢查早於現在、超出 GAME_TIME_MAX（由呼叫的指令檢查並寫理由）。
 */
export function parseDateTime(def: CalendarDef | undefined, v: unknown, now: GameTime): DateTimeRef {
  const { minute, day } = splitDateTime(v)
  if (minute === undefined) return { ok: false, part: 'clock' }
  if (!day) {
    const today = dayStart(dayNumberOf(now)) + minute
    return { ok: true, at: today > now ? today : today + MINUTES_PER_DAY }
  }
  const n = parseDayRef(def, day, now, minute)
  return n === undefined ? { ok: false, part: 'day' } : { ok: true, at: dayStart(n) + minute }
}

/** 一段時間的寫法：「25 分鐘」「3 小時 20 分鐘」「1 天 10 小時 50 分鐘」 */
export function formatDuration(minutes: number): string {
  const d = Math.floor(minutes / MINUTES_PER_DAY)
  const h = Math.floor((minutes % MINUTES_PER_DAY) / 60)
  const m = minutes % 60
  return [d ? `${d} 天` : '', h ? `${h} 小時` : '', m || (!d && !h) ? `${m} 分鐘` : ''].filter(Boolean).join(' ')
}
