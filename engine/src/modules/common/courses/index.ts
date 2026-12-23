// courses（題材模組）：一門課一張卡，上課像另一種上班（dev/work/M8-courses.md；ADR 0049 §1–§5）。
//
// - 世界資料 world.modules.courses：學期長度、學校、課程目錄、談得到課的地點、途中會發生的事、一小時扣多少精力（data.ts）。
//   開局 world.start.modules.courses：{ school?, take? }。
// - 在修只來自玩家（按鈕、自己的話）；萃取寫「在修」要附玩家這一輪的原話，而且沒有等回答的確認卡。
// - 有固定時段的課排進行事曆（只排之後七天，例行的行程），時間過了算應到；attend_class 是安靜的一輪。
// - 出席率只給人看、給正文參考，不判定任何事。學期上完給一個鉤子。
// - 新學期的選修清單：先放目錄的，再用貢獻點 upkeepJobs 請便宜的 AI 換掉（offer.ts）。
// - 收集的貢獻點 classRisks（attend.ts）；沒有學籍、沒有卡、不在談得到課的地點時完全安靜。
// 不 import 其他模組：只用查詢（core.space、core.turn、core.calendar、economy）與後續指令（行事曆、charge、modify_stamina）。

import type { GameModule, World } from '../../../kernel'
import { weekdayNames } from '../../../kernel'
import { attendAction, attendCommand } from './attend'
import { courseCommands } from './commands'
import { dataOf, dataProblems, startOf, termAt, termSpan } from './data'
import { courseEvents } from './events'
import { itemsOf, stateOf } from './logic'
import { offerJob } from './offer'
import { coursePanels, coursePrompt } from './present'
import { courseTick, heldSubscription, offSubscription } from './schedule'
import { COURSES_ID, type Course, type CourseState } from './types'

export { COURSES_ID } from './types'
export { parseTime, termAt } from './data'
export type { Course, CourseData, CourseDef, CourseStart, CourseState, CourseStatus, Offer, School, SchoolDef } from './types'

/** 開局：學籍、在修的課、來自目錄的選修清單（不呼叫 AI） */
function initState(world: World): CourseState {
  const data = dataOf(world)
  const start = startOf(world.start?.modules?.[COURSES_ID])
  const time = world.start?.time ?? 0
  const weekDays = weekdayNames(world.calendar).length || 7
  const now = termAt(data, time, weekDays)
  const term = now.inBreak ? now.n + 1 : now.n
  const span = termSpan(data, term, weekDays)
  const taken = [...new Set(start.take)].flatMap((id) => data.catalog.find((d) => d.id === id) ?? [])
  const items = taken.map((d, i): Course => {
    const elective = !!d.elective && !!start.school
    const from = elective ? Math.max(time, span.start) : time
    const until = elective ? span.end : d.weeks ? from + d.weeks * weekDays * 24 * 60 : undefined
    return {
      id: `c0_${i + 1}`,
      name: d.name,
      ...(d.place ? { place: d.place } : {}),
      ...(d.time ? { time: d.time } : {}),
      ...(d.note ? { note: d.note } : {}),
      status: 'taking',
      held: 0,
      attended: 0,
      from,
      ...(until !== undefined ? { until } : {}),
      ...(elective ? { term } : d.weeks ? { weeks: d.weeks } : {}),
      booked: time,
      at: time,
    }
  })
  if (!start.school) return { items }
  const school = { id: start.school.id, note: start.school.note ?? '' }
  const courses = data.catalog.filter((d) => d.elective && !taken.includes(d)).map((d) => structuredClone(d))
  return { school, items, offer: { term, courses, settled: true } }
}

export const coursesModule: GameModule<CourseState> = {
  id: COURSES_ID,
  name: '課程',
  tier: 'common',
  chapter: '09 章',
  dependencies: ['core.time', 'core.space', 'core.calendar', 'core.turn'],

  initState,
  checkData: dataProblems,
  events: courseEvents,
  commands: [...courseCommands, attendCommand],
  prompt: coursePrompt,
  subscribe: [heldSubscription, offSubscription],
  ticks: [courseTick],

  queries: {
    /** () → 課程卡（複本） */
    items: (ctx) => structuredClone(itemsOf(ctx)),
    /** () → 學籍（複本）或 null（不是學生） */
    school: (ctx) => structuredClone(stateOf(ctx).school ?? null),
  },

  contributes: {
    /** 「上課」途中會發生什麼（自己給的；別的模組也能貢獻） */
    classRisks: (ctx) => dataOf(ctx.world).interruptions,
    /** 新學期的選修清單請 AI 開 */
    upkeepJobs: (ctx) => offerJob(ctx),
  },

  actions: [attendAction],
  tabs: [{ id: 'work', title: '工作', icon: 'briefcase', order: 25 }],
  panels: coursePanels,
}
