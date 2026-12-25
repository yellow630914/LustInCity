// 人物的作息（ADR 0077）：這個時段平常在哪裡。只是預設，正文寫到她在別處時以紀要為準（pipeline/context.ts 的 presentNpcIds）。

import { MINUTES_PER_DAY, type GameTime } from '../core/types'
import { calendarDate, DEFAULT_DAY_PARTS, dayPartOf, dayPartStart, weekdayNames } from './calendar'
import type { CharacterDef, World } from './types'

type Clock = Pick<World, 'calendar' | 'dayParts'>

/** 作息用的星期（weekdayNames 的索引）。跨過午夜的時段算開始的那一天：週五的深夜包含週六凌晨一點 */
function scheduleDay(world: Clock, t: GameTime): { part: string; weekday: number } {
  const part = dayPartOf(world.dayParts, t)
  const day = Math.floor(t / MINUTES_PER_DAY)
  const began = t - day * MINUTES_PER_DAY < (dayPartStart(part.start) ?? 0) ? day - 1 : day
  const names = weekdayNames(world.calendar).length || 7
  return { part: part.id, weekday: calendarDate(world.calendar, began * MINUTES_PER_DAY).weekday ?? ((began % names) + names) % names }
}

/** 世界包的人物這個時段平常在哪裡：作息裡第一段符合的，都不符合就是常駐地點；不固定時 undefined */
export function usualPlace(world: Clock, c: CharacterDef | undefined, t: GameTime): string | undefined {
  if (!c?.schedule?.length) return c?.locationId
  const now = scheduleDay(world, t)
  return (c.schedule.find((x) => (!x.days?.length || x.days.includes(now.weekday)) && (!x.parts?.length || x.parts.includes(now.part))) ?? c).locationId
}

/** 作息的資料問題（遊戲略過，只提醒） */
export function scheduleProblems(world: World, c: CharacterDef): string[] {
  const parts = new Set((world.dayParts ?? DEFAULT_DAY_PARTS).map((p) => p.id))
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
