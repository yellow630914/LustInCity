// 人物的作息（ADR 0077、0078）：這個時段平常在哪裡。只是預設，正文寫到她在別處時以紀要為準（pipeline/context.ts 的 presentNpcIds）。

import { MINUTES_PER_DAY, type GameTime } from '../core/types'
import { calendarDate, DEFAULT_DAY_PARTS, dayPartOf, dayPartStart, weekdayNames } from './calendar'
import { nameKey } from './names'
import type { CharacterDef, ScheduleSlot, World } from './types'

type Clock = Pick<World, 'calendar' | 'dayParts'>
/** 一個人平常在哪裡：常駐地點與作息 */
export type Routine = Pick<CharacterDef, 'locationId' | 'schedule'>
/** 作息一段的時間；都省略＝每天、整天 */
export type SlotTimes = Pick<ScheduleSlot, 'days' | 'parts'>

const partsOf = (world: Clock) => world.dayParts ?? DEFAULT_DAY_PARTS

/** 作息用的星期（weekdayNames 的索引）。跨過午夜的時段算開始的那一天：週五的深夜包含週六凌晨一點 */
function scheduleDay(world: Clock, t: GameTime): { part: string; weekday: number } {
  const part = dayPartOf(world.dayParts, t)
  const day = Math.floor(t / MINUTES_PER_DAY)
  const began = t - day * MINUTES_PER_DAY < (dayPartStart(part.start) ?? 0) ? day - 1 : day
  const names = weekdayNames(world.calendar).length || 7
  return { part: part.id, weekday: calendarDate(world.calendar, began * MINUTES_PER_DAY).weekday ?? ((began % names) + names) % names }
}

/** 這個時段平常在哪裡：作息裡第一段符合的，都不符合就是常駐地點；不固定時 undefined */
export function usualPlace(world: Clock, c: Routine | undefined, t: GameTime): string | undefined {
  if (!c?.schedule?.length) return c?.locationId
  const now = scheduleDay(world, t)
  return (c.schedule.find((x) => (!x.days?.length || x.days.includes(now.weekday)) && (!x.parts?.length || x.parts.includes(now.part))) ?? c).locationId
}

/** 作息的資料問題（遊戲略過，只提醒） */
export function scheduleProblems(world: World, c: CharacterDef): string[] {
  const parts = new Set(partsOf(world).map((p) => p.id))
  const days = weekdayNames(world.calendar).length || 7
  return (c.schedule ?? []).flatMap((x, i) => {
    const where = `${c.name}的作息第 ${i + 1} 段`
    return [
      ...(world.locations[x.locationId] ? [] : [`${where}：地點 ${x.locationId} 不存在`]),
      ...(x.parts ?? []).filter((p) => !parts.has(p)).map((p) => `${where}：沒有「${p}」這個時段`),
      ...(x.days ?? []).filter((d) => d < 0 || d >= days).map((d) => `${where}：星期 ${d} 超出範圍`),
    ]
  })
}

/** 作息用的星期與時段的名稱（給 AI 寫、readTimes 對照的同一份）；曆法沒有星期時 days 是空的 */
export const slotNames = (world: Clock): { days: string[]; parts: string[]; starts: string[] } => ({ days: weekdayNames(world.calendar), parts: partsOf(world).map((p) => p.name), starts: partsOf(world).map((p) => p.start) })

/** 「每天」「整天」＝不限 */
const ALWAYS = ['每天', '整天'].map(nameKey)

/** 名稱的清單（或用頓號、逗號分開的字串）→ 第幾個；沒寫、寫不限時是空的，有一個對不上就是 undefined */
function indexesOf(v: unknown, names: string[][]): number[] | undefined {
  const list = (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[、,，]/) : v === undefined || v === null ? [] : [v]).filter((x) => x !== '')
  const keys = list.map((x) => (typeof x === 'string' ? nameKey(x) : ''))
  if (keys.some((k) => ALWAYS.includes(k))) return []
  const found = keys.map((k) => names.findIndex((ns) => !!k && ns.some((n) => nameKey(n) === k)))
  return found.includes(-1) ? undefined : [...new Set(found)].sort((a, b) => a - b)
}

/** AI 寫的星期（名稱）與時段（名稱或 id）→ 作息的時間；有一個對不上就是 undefined */
export function readTimes(world: Clock, days: unknown, parts: unknown): SlotTimes | undefined {
  const defs = partsOf(world)
  const d = indexesOf(days, weekdayNames(world.calendar).map((n) => [n]))
  const p = indexesOf(parts, defs.map((x) => [x.id, x.name]))
  return d && p ? { ...(d.length ? { days: d } : {}), ...(p.length ? { parts: p.map((i) => defs[i]!.id) } : {}) } : undefined
}

/** 星期與時段都寫的在前、都沒寫的在後（同樣的照原本的順序）：AI 把「平常在家」寫在第一段時，後面的才輪得到 */
export const specificFirst = <T extends SlotTimes>(slots: T[]): T[] => {
  const weight = (x: SlotTimes) => Number(!!x.days) + Number(!!x.parts)
  return [...slots].sort((a, b) => weight(b) - weight(a))
}
