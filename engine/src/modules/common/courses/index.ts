// courses（題材模組）：一門課一張卡，上課像另一種上班（dev/work/M8-courses.md；ADR 0049 §1–§5）。
//
// - 世界資料 world.modules.courses：學期長度、學校、課程目錄、談得到課的地點、途中會發生的事、一小時扣多少精力（data.ts）。
//   開局 world.start.modules.courses：{ school?, take? }。
// - 報名是重大決定：玩家（按鈕、自己的話）或正文都可以，只記一次、正文替主角報的會通知（ADR 0068）；還在等玩家回答的照「等決定」記。
// - 有固定時段的課排進行事曆（只排之後七天，例行的行程）；應到是現算的；attend_class 是安靜的一輪。
// - 出席率只給人看、給正文參考，不判定任何事。學期上完給一個鉤子。
// - 新學期的選修清單：先放目錄的，再用貢獻點 upkeepJobs 請便宜的 AI 換掉（offer.ts）。
// - 沒答應的課不扣錢、不記欠款；沒有學籍、沒有卡、不在談得到課的地點時完全安靜。
// 不 import 其他模組：只用查詢（core.space、core.turn、core.calendar、economy）與後續指令（行事曆、charge、void_debt、modify_stamina）。

import type { GameModule, World } from '../../../kernel'
import { MINUTES_PER_DAY, weekdayNames } from '../../../kernel'
import { attendAction, attendCommand } from './attend'
import { courseCommands, heldTuition, voidDebts } from './commands'
import { dataOf, dataProblems, startOf, termAt, termSpan } from './data'
import { courseEvents } from './events'
import { between, findPlace, heldNow, itemsOf, placeName, slotsOf, stateOf } from './logic'
import { offerJob } from './offer'
import { coursePanels, coursePrompt } from './present'
import { arrange, courseTick, offSubscription } from './schedule'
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
      joined: true,
      held: 0,
      attended: 0,
      from,
      ...(until !== undefined ? { until } : {}),
      ...(elective ? { term } : d.weeks ? { weeks: d.weeks } : {}),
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
  extractionGroup: 'deals',
  name: '課程',
  tier: 'common',
  chapter: '09 章',
  dependencies: ['core.time', 'core.space', 'core.calendar', 'core.turn'],

  initState,
  // 開局就看得到這週的課（之後每次時間推進再補）
  onNewGame: (ctx) => arrange(ctx),
  checkData: dataProblems,
  events: courseEvents,
  commands: [...courseCommands, attendCommand],
  prompt: coursePrompt,
  subscribe: [
    offSubscription,
    { id: 'courses.debt', events: ['debt_noted'], run: (ctx) => voidDebts(ctx) },
    // 撤銷了報名、改時段：行事曆跟著改回來
    { id: 'courses.reverted', events: ['course_reverted'], run: (ctx) => arrange(ctx) },
  ],
  ticks: [courseTick],

  queries: {
    /** () → 課程卡（複本；held 是算到現在的應到） */
    items: (ctx) => itemsOf(ctx).map((c) => ({ ...structuredClone(c), held: heldNow(ctx, c) })),
    /** () → 學籍（複本）或 null（不是學生） */
    school: (ctx) => structuredClone(stateOf(ctx).school ?? null),
  },

  contributes: {
    /** 主角還沒答應、剛說不要的報名要付的學費 */
    heldMoney: (ctx, cards) => heldTuition(ctx, cards as Parameters<typeof heldTuition>[1]),
    /** 在修的課：給萃取的「之前就記好、還算數的」（ADR 0068） */
    standing: (ctx) =>
      itemsOf(ctx)
        .filter((c) => c.status === 'taking')
        .map((c) => ({ id: c.id, what: `課程「${c.name}」`, ...(c.place ? { who: placeName(ctx, c.place) } : {}) })),
    /** 新學期的選修清單請 AI 開 */
    upkeepJobs: (ctx) => offerJob(ctx),
    /** 照常過一天（管線收集）：有固定時段、還沒上過、沒停掉的每一堂；過去已經晚了的上剩下的 */
    routine(ctx, { time: now, place: here }: { time: number; place: string }) {
      return itemsOf(ctx).flatMap((c) => {
        if (c.status !== 'taking') return []
        const site = findPlace(ctx, c.place)?.id
        const place = site && ctx.query<boolean>('core.space.within', here, site) ? here : site
        const arrive = now + (ctx.query<{ minutes: number } | null>('core.space.route', here, place)?.minutes ?? 0)
        return between(ctx, slotsOf(ctx, c), Math.max(c.from, (c.got ?? -1) + 1, now - MINUTES_PER_DAY), Math.min(c.until ?? Infinity, now + MINUTES_PER_DAY))
          .filter((o) => o.end > arrive && !c.off?.includes(o.start))
          .map((o) => ({
            start: Math.max(o.start, arrive),
            end: o.end,
            label: `上課（${c.name}）`,
            kind: { id: COURSES_ID, name: '上課' },
            place,
            commands: [{ type: 'attend_class', params: { course: c.id } }],
          }))
      })
    },
  },

  actions: [attendAction],
  tabs: [{ id: 'work', title: '工作', icon: 'briefcase', order: 25 }],
  panels: coursePanels,
}
