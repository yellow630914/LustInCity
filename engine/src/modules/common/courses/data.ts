// courses 的世界資料（world.modules.courses）、時段寫法的解析與學期的算法。都是純函式。

import type { CalendarDef, GameTime, World } from '../../../kernel'
import { clipText, foldText, weekdayNames } from '../../../kernel'
import {
  COURSES_ID,
  DAY,
  DEFAULT_STAMINA,
  DEFAULT_TERMS,
  NAME_MAX,
  TEXT_MAX,
  type CourseData,
  type CourseDef,
  type CourseInterruption,
  type CourseStart,
  type ParsedTime,
  type SchoolDef,
  type Slot,
} from './types'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown, max = TEXT_MAX) => (typeof v === 'string' ? clipText(v.trim(), max) : '')
const int = (v: unknown, min: number) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= min ? v : undefined)

/** 目錄或 AI 開的一門課；缺 id、name 時 null */
export function parseDef(raw: unknown): CourseDef | null {
  if (!isObj(raw)) return null
  const id = str(raw.id, NAME_MAX)
  const name = str(raw.name, NAME_MAX)
  if (!id || !name) return null
  const time = str(raw.time)
  const weeks = int(raw.weeks, 1)
  const fee = int(raw.fee, 1)
  return {
    id,
    name,
    place: str(raw.place),
    ...(time ? { time } : {}),
    note: str(raw.note),
    ...(raw.elective === true ? { elective: true as const } : {}),
    ...(weeks ? { weeks } : {}),
    ...(fee ? { fee } : {}),
  }
}

function parseData(raw: unknown): CourseData {
  const d = isObj(raw) ? raw : {}
  const terms = isObj(d.terms) ? d.terms : {}
  const schools: Record<string, SchoolDef> = {}
  for (const [id, s] of Object.entries(isObj(d.schools) ? d.schools : {})) {
    if (isObj(s) && str(s.name)) schools[id] = { name: str(s.name, NAME_MAX), place: str(s.place), note: str(s.note) }
  }
  const catalog: CourseDef[] = []
  for (const x of Array.isArray(d.catalog) ? d.catalog : []) {
    const def = parseDef(x)
    if (def && !catalog.some((c) => c.id === def.id)) catalog.push(def)
  }
  const interruptions: CourseInterruption[] = []
  for (const x of Array.isArray(d.interruptions) ? d.interruptions : []) {
    if (!isObj(x) || !str(x.id) || !str(x.text) || typeof x.chance !== 'number' || !Number.isFinite(x.chance)) continue
    interruptions.push({ id: str(x.id), text: str(x.text), chance: Math.min(1, Math.max(0, x.chance)), ...(str(x.hook) ? { hook: str(x.hook) } : {}) })
  }
  return {
    terms: { weeks: int(terms.weeks, 1) ?? DEFAULT_TERMS.weeks, break: int(terms.break, 0) ?? DEFAULT_TERMS.break },
    schools,
    catalog,
    places: (Array.isArray(d.places) ? d.places : []).map((p) => str(p)).filter(Boolean),
    interruptions,
    stamina: typeof d.stamina === 'number' && Number.isFinite(d.stamina) && d.stamina >= 0 ? d.stamina : DEFAULT_STAMINA,
  }
}

const cache = new WeakMap<World, CourseData>()
export function dataOf(world: World): CourseData {
  let data = cache.get(world)
  if (!data) cache.set(world, (data = parseData(world.modules?.[COURSES_ID])))
  return data
}

export function startOf(raw: unknown): CourseStart {
  const d = isObj(raw) ? raw : {}
  const school = isObj(d.school) && str(d.school.id) ? { id: str(d.school.id), note: str(d.school.note) } : undefined
  return { ...(school ? { school } : {}), take: (Array.isArray(d.take) ? d.take : []).map((x) => str(x)).filter(Boolean) }
}

export function dataProblems(world: World): string[] {
  const raw = world.modules?.[COURSES_ID]
  const data = dataOf(world)
  const out: string[] = []
  const list: unknown = isObj(raw) ? raw.catalog : undefined
  if (Array.isArray(list) && list.length !== data.catalog.length) out.push('課程目錄有缺 id、課名或 id 重複的項目')
  for (const c of data.catalog) {
    if (!c.place) out.push(`課程「${c.name}」沒有寫地點`)
    if (c.time) {
      const t = parseTime(world.calendar, c.time)
      if (!t.slots.length && t.hours === undefined) out.push(`課程「${c.name}」的時段看不懂：${c.time}`)
    }
  }
  const start = startOf(world.start?.modules?.[COURSES_ID])
  if (start.school && !data.schools[start.school.id]) out.push(`開局的學校「${start.school.id}」不在課程資料裡`)
  for (const id of start.take ?? []) if (!data.catalog.some((c) => c.id === id)) out.push(`開局在修的課「${id}」不在課程目錄裡`)
  return out
}

// ---- 時段的寫法 ----

/** 摺疊全形與簡繁；「星期」「禮拜」當成「週」（曆法的星期名稱以週開頭時） */
const plain = (t: string) => foldText(t).replace(/星期|礼拜/g, '周')

const RANGE = /(\d{1,2}):(\d{2})\s*(?:[-~–—]|至|到)\s*(\d{1,2}):(\d{2})/g
const BETWEEN = /^[\s、,;/和及与]*/

/** 一段時間前面的星期：「周二、周四」「每天」「每周六」；看不懂回傳 null */
function weekdaysOf(chunk: string, names: string[]): number[] | null {
  let rest = chunk.trim()
  const out = new Set<number>()
  // 長的名稱先比（避免前綴相同）
  const order = names.map((n, i) => ({ n, i })).sort((a, b) => b.n.length - a.n.length)
  while (rest) {
    rest = rest.replace(BETWEEN, '')
    if (!rest) break
    const every = /^(每天|天天|每日)/.exec(rest)
    if (every) {
      names.forEach((_, i) => out.add(i))
      rest = rest.slice(every[0].length)
      continue
    }
    rest = rest.replace(/^每/, '')
    const hit = order.find((x) => rest.startsWith(x.n))
    if (!hit) return null
    out.add(hit.i)
    rest = rest.slice(hit.n.length)
  }
  return out.size ? [...out] : null
}

/** 「週二、週四 19:00-21:00」「每天 10:00-16:00」「週一 09:00-11:00、週五 14:00-16:00」「每次 3 小時」；看不懂時沒有時段 */
export function parseTime(calendar: CalendarDef | undefined, text: string | undefined): ParsedTime {
  const none: ParsedTime = { slots: [] }
  if (!text) return none
  const t = plain(text).replace(/\([^)]*\)/g, '').trim()
  const hours = /^(?:每次|一次)?\s*(\d+(?:\.\d+)?)\s*(?:个)?小时$/.exec(t)
  if (hours) return Number(hours[1]) > 0 && Number(hours[1]) <= 24 ? { slots: [], hours: Number(hours[1]) } : none
  const names = weekdayNames(calendar).map(plain)
  if (!names.length) return none
  const slots: Slot[] = []
  let end = 0
  for (const m of t.matchAll(RANGE)) {
    const days = weekdaysOf(t.slice(end, m.index), names)
    const [h1, m1, h2, m2] = [m[1], m[2], m[3], m[4]].map(Number) as [number, number, number, number]
    const from = h1 * 60 + m1
    let to = h2 * 60 + m2
    if (!days || h1 > 23 || m1 > 59 || m2 > 59 || to > DAY) return none
    // 跨過午夜的
    if (to <= from) to += DAY
    for (const weekday of days) slots.push({ weekday, start: from, minutes: to - from })
    end = m.index + m[0].length
  }
  if (!slots.length || t.slice(end).replace(/[\s、,;/。.]/g, '')) return none
  return { slots: slots.sort((a, b) => a.weekday - b.weekday || a.start - b.start) }
}

// ---- 學期 ----

export interface TermAt {
  /** 第幾學期（1 起） */
  n: number
  /** 第幾週（1 起；休息中是最後一週） */
  week: number
  start: GameTime
  /** 學期結束（不含休息） */
  end: GameTime
  inBreak: boolean
}

/** 第 n 學期的頭尾：從遊戲第 1 天起一直循環 */
export function termSpan(data: CourseData, n: number, weekDays = 7): { start: GameTime; end: GameTime } {
  const week = weekDays * DAY
  const start = (n - 1) * (data.terms.weeks + data.terms.break) * week
  return { start, end: start + data.terms.weeks * week }
}

export function termAt(data: CourseData, time: GameTime, weekDays = 7): TermAt {
  const week = weekDays * DAY
  const n = Math.floor(time / ((data.terms.weeks + data.terms.break) * week)) + 1
  const { start, end } = termSpan(data, n, weekDays)
  return { n, start, end, inBreak: time >= end, week: Math.floor((Math.min(time, end - 1) - start) / week) + 1 }
}
