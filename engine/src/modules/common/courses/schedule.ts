// 排進行事曆與上完（工單 §2）。行事曆只排之後七天（應到是現算的，不靠行事曆）；上完的日子到了就結束。
// 不讀行事曆以外的東西；排與取消都用後續指令（add_calendar_entry、cancel_calendar_entry）。

import type { EventSubscription, ModuleContext, Resolution, TickHandler } from '../../../kernel'
import { MINUTES_PER_DAY } from '../../../kernel'
import { dataOf } from './data'
import { countText, endedText } from './events'
import { between, byId, findPlace, heldOf, isOccurrence, itemsOf, sameName, slotsOf, stateOf, targetTerm, weekMinutes } from './logic'
import { BOOK_DAYS, COURSES_ID, type Course, type CourseDef } from './types'

interface Entry {
  id: string
  title: string
  start: number
  end: number
  location?: string
  owner?: string
  ref?: string
}

const REF = /^(.+)@(\d+)$/
const cardIdOf = (ref: string | undefined) => REF.exec(ref ?? '')?.[1]

const locationOf = (ctx: ModuleContext, card: Course) => findPlace(ctx, card.place)?.id ?? card.place

/** 這筆行程和卡對得上：時段相同；還沒開始的，課名與地點也要相同 */
function fits(ctx: ModuleContext, card: Course, e: Entry): boolean {
  if (card.status !== 'taking' || !isOccurrence(ctx, card, e.start)) return false
  if (!between(ctx, slotsOf(ctx, card), e.start, e.start + 1).some((o) => o.end === e.end)) return false
  return e.start < ctx.state.time || (e.title === card.name && (e.location ?? '') === (locationOf(ctx, card) ?? ''))
}

/** 自己排的行程裡對得上的；對不上的（改了時段、課名、地點，課結束或刪掉）取消 */
function sweep(ctx: ModuleContext): Entry[] {
  const mine = (ctx.query<Entry[]>('core.calendar.entries') ?? []).filter((e) => e.owner === COURSES_ID)
  return mine.filter((e) => {
    const card = byId(ctx, cardIdOf(e.ref))
    const ok = !!card && fits(ctx, card, e)
    if (!ok) ctx.dispatch('cancel_calendar_entry', { id: e.id })
    return ok
  })
}

function book(ctx: ModuleContext, entries: Entry[]): void {
  const now = ctx.state.time
  for (const card of itemsOf(ctx)) {
    if (card.status !== 'taking') continue
    const have = new Set(entries.filter((e) => cardIdOf(e.ref) === card.id).map((e) => e.start))
    const end = Math.min(now + BOOK_DAYS * MINUTES_PER_DAY + 1, card.until ?? Number.MAX_SAFE_INTEGER)
    for (const o of between(ctx, slotsOf(ctx, card), Math.max(now, card.from), end)) {
      if (have.has(o.start) || card.off?.includes(o.start)) continue
      const location = locationOf(ctx, card)
      ctx.dispatch('add_calendar_entry', { title: card.name, start: o.start, minutes: o.end - o.start, ...(location ? { location } : {}), ref: `${card.id}@${o.start}`, routine: true })
    }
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

/** 上完了：一門一條事實，同一次結束的合成一個鉤子 */
function finish(ctx: ModuleContext, out: Resolution): void {
  const done = itemsOf(ctx)
    .filter((c) => isOver(ctx, c))
    .map((c) => ({ id: c.id, name: c.name, timed: slotsOf(ctx, c).length > 0, attended: c.attended, held: heldOf(ctx, c), at: c.until!, elective: c.term !== undefined }))
  if (!done.length) return
  for (const { elective: _, ...x } of done) {
    ctx.emit('course_ended', x)
    out.facts.push(endedText(x.name, countText(x.timed, x.attended, x.held)))
  }
  const counts = done.every((x) => x.timed)
    ? `到課 ${done.map((x) => `${x.attended}／${x.held}`).join('、')}`
    : done.map((x) => countText(x.timed, x.attended, x.held)).join('、')
  const term = done.every((x) => x.elective) ? '這學期' : ''
  const over = `${done.map((x) => x.name).join('、')}${term}上完了`
  out.hooks.push({ ai: `${over}（${counts}）。成績與老師的反應由你寫，要和到課的情形對得上，不寫出次數。`, player: over })
}

/** 目錄裡還沒修過的選修 */
export function catalogElectives(ctx: ModuleContext): CourseDef[] {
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

/** 自己排的一堂被玩家或正文取消（停課）就記下；取消被撤銷、排回來就拿掉。自己取消的（quiet）不算 */
export const offSubscription: EventSubscription = {
  id: 'courses.off',
  events: ['calendar_entry_removed', 'calendar_entry_added'],
  run(ctx, e) {
    const entry = e.payload.entry as Entry
    if (entry.owner !== COURSES_ID) return
    const card = byId(ctx, cardIdOf(entry.ref))
    const off = e.type === 'calendar_entry_removed' && e.payload.reason === 'cancelled' && !e.payload.quiet
    if (!card || off === !!card.off?.includes(entry.start)) return
    ctx.emit('class_cancelled', { id: card.id, start: entry.start, off })
  },
}
