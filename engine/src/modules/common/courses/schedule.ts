// 排進行事曆與應到（工單 §2）。行事曆只排之後七天；沒排到就過去的直接算應到；上完的日子到了就結束。
// 不讀行事曆以外的東西；排與取消都用後續指令（add_calendar_entry、cancel_calendar_entry）。

import type { EventSubscription, ModuleContext, Resolution, TickHandler } from '../../../kernel'
import { dayNumberOf, MINUTES_PER_DAY } from '../../../kernel'
import { dataOf } from './data'
import { countText, endedText } from './events'
import { between, byId, countBetween, findPlace, heldOf, isOccurrence, itemsOf, sameName, slotsOf, stateOf, targetTerm, weekMinutes } from './logic'
import { BOOK_DAYS, COURSES_ID, type Course, type OfferCourse } from './types'

interface Entry {
  id: string
  start: number
  end: number
  owner?: string
  ref?: string
}

const REF = /^(.+)@(\d+)$/
const cardIdOf = (ref: string | undefined) => REF.exec(ref ?? '')?.[1]

/** 自己排的、對得上現在時段的行程；對不上的（改了時段、課結束或刪掉）取消 */
function sweep(ctx: ModuleContext): Entry[] {
  const mine = (ctx.query<Entry[]>('core.calendar.entries') ?? []).filter((e) => e.owner === COURSES_ID)
  return mine.filter((e) => {
    const card = byId(ctx, cardIdOf(e.ref))
    const ok =
      !!card && card.status === 'taking' && isOccurrence(ctx, card, e.start) && between(ctx, slotsOf(ctx, card), e.start, e.start + 1).some((o) => o.end === e.end)
    if (!ok) ctx.dispatch('cancel_calendar_entry', { id: e.id })
    return ok
  })
}

function book(ctx: ModuleContext, entries: Entry[]): void {
  const now = ctx.state.time
  for (const card of itemsOf(ctx)) {
    if (card.status !== 'taking') continue
    const slots = slotsOf(ctx, card)
    if (!slots.length) continue
    const until = card.until ?? Number.MAX_SAFE_INTEGER
    const lo = Math.max(card.booked, card.from)
    const have = new Set(entries.filter((e) => cardIdOf(e.ref) === card.id).map((e) => e.start))
    // 沒排到就過去了（一次跳過好幾週，或跳到一堂的中間）：直接算應到。行事曆上還有的等它結束再算
    const past = countBetween(ctx, slots, lo, Math.min(now, until))
    const passed = past.count - [...have].filter((t) => t >= lo && t < now).length
    const coming = between(ctx, slots, Math.max(lo, now), Math.min(now + BOOK_DAYS * MINUTES_PER_DAY + 1, until))
    for (const o of coming) {
      if (have.has(o.start)) continue
      const location = findPlace(ctx, card.place)?.id ?? card.place
      ctx.dispatch('add_calendar_entry', { title: card.name, start: o.start, minutes: o.end - o.start, ...(location ? { location } : {}), ref: `${card.id}@${o.start}`, routine: true })
    }
    const top = coming.at(-1)?.start ?? past.last
    if (top === undefined || top + 1 <= card.booked) continue
    ctx.emit('course_booked', { id: card.id, booked: top + 1, passed, ...(passed > 0 ? { last: past.last } : {}) })
  }
}

/** 報名、改時段之後，以及每次時間推進 */
export function arrange(ctx: ModuleContext): void {
  book(ctx, sweep(ctx))
}

/** 到了上完的日子，而且最後一堂也下課了 */
function isOver(ctx: ModuleContext, card: Course): boolean {
  const { until } = card
  if (card.status !== 'taking' || until === undefined || until > ctx.state.time) return false
  const last = between(ctx, slotsOf(ctx, card), Math.max(card.from, until - weekMinutes(ctx)), until).at(-1)
  return !last || last.end <= ctx.state.time
}

/** 上完了：一門一條事實，同一天結束的合成一個鉤子 */
function finish(ctx: ModuleContext, out: Resolution): void {
  const groups = new Map<string, { elective: boolean; list: { name: string; timed: boolean; attended: number; held: number }[] }>()
  for (const card of itemsOf(ctx).filter((c) => isOver(ctx, c))) {
    const done = { name: card.name, timed: slotsOf(ctx, card).length > 0, attended: card.attended, held: heldOf(card) }
    const elective = card.term !== undefined
    const key = `${dayNumberOf(card.until!)}:${elective}`
    ctx.emit('course_ended', { id: card.id, ...done, at: card.until })
    out.facts.push(endedText(done.name, countText(done.timed, done.attended, done.held)))
    const group = groups.get(key) ?? { elective, list: [] }
    group.list.push(done)
    groups.set(key, group)
  }
  for (const { elective, list } of groups.values()) {
    const counts = list.every((x) => x.timed)
      ? `到課 ${list.map((x) => `${x.attended}／${x.held}`).join('、')}`
      : list.map((x) => countText(x.timed, x.attended, x.held)).join('、')
    out.hooks.push(`${list.map((x) => x.name).join('、')}${elective ? '這學期' : ''}上完了（${counts}）。成績與老師的反應由你寫，要和到課的情形對得上，不寫出次數。`)
  }
}

/** 目錄裡還沒修過的選修 */
export function catalogElectives(ctx: ModuleContext): OfferCourse[] {
  const place = dataOf(ctx.world).schools[stateOf(ctx).school?.id ?? '']?.place ?? ''
  return dataOf(ctx.world)
    .catalog.filter((d) => d.elective && !itemsOf(ctx).some((c) => c.status !== 'proposed' && sameName(c.name, d.name)))
    .map((d) => ({ ...d, place: d.place || place }))
}

/** 是學生、到了新的學期（含前面的休息週）：開一份清單。跳過好幾個學期只開現在用得到的 */
function offer(ctx: ModuleContext): void {
  const st = stateOf(ctx)
  if (!st.school) return
  const term = targetTerm(ctx)
  if (st.offer && st.offer.term >= term) return
  ctx.emit('courses_offered', { term, courses: catalogElectives(ctx) })
}

export const courseTick: TickHandler = {
  id: 'courses.time',
  interval: 'on_time_advance',
  run(ctx, _span, out) {
    arrange(ctx)
    finish(ctx, out)
    offer(ctx)
  },
}

/** 自己排的一堂時間過了：應到加一。對不上卡、或不在現在時段裡的不算 */
export const heldSubscription: EventSubscription = {
  id: 'courses.held',
  events: ['calendar_entry_ended'],
  run(ctx, e) {
    if (e.payload.owner !== COURSES_ID) return
    const m = REF.exec(String(e.payload.ref ?? ''))
    const card = m ? byId(ctx, m[1]) : undefined
    if (!m || !card || card.status === 'proposed' || !isOccurrence(ctx, card, Number(m[2]))) return
    ctx.emit('class_held', { id: card.id, start: Number(m[2]) })
  },
}
