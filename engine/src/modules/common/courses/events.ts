// courses 的事件。改卡片寫改完的值；萃取的記錄只記這次改的欄位（撤銷只還原那幾欄）。
// 重播只讀 payload：AI 開的選修清單整份存在事件裡。

import type { EventDef, GameEvent, GameState } from '../../../kernel'
import { nameKey } from '../../../kernel'
import { COURSES_ID, type Course, type CourseState, type OfferCourse, type School } from './types'

const slice = (state: GameState) => state.modules[COURSES_ID] as CourseState
const itemOf = (e: GameEvent) => e.payload.item as Course
const find = (state: GameState, id: unknown) => slice(state).items.find((c) => c.id === id)
/** 玩家直接改的事件在別的版本：先用 id 找，再用改之前的名稱找 */
const locate = (state: GameState, id: unknown, name: unknown) => find(state, id) ?? slice(state).items.find((c) => nameKey(c.name) === nameKey(String(name)))
const remove = (state: GameState, id: unknown) => {
  const st = slice(state)
  st.items = st.items.filter((c) => c.id !== id)
}
function upsert(state: GameState, item: Course): void {
  const st = slice(state)
  const i = st.items.findIndex((c) => c.id === item.id)
  if (i >= 0) st.items[i] = structuredClone(item)
  else st.items.push(structuredClone(item))
}
/** 選修清單上的那一門標成選過了（或拿掉標記） */
function mark(state: GameState, ok: (c: OfferCourse) => boolean, taken: boolean): void {
  for (const c of slice(state).offer?.courses ?? []) {
    if (!ok(c)) continue
    if (taken) c.taken = true
    else delete c.taken
  }
}

function assign(card: Course, set: Record<string, unknown>): void {
  const target = card as unknown as Record<string, unknown>
  for (const [k, v] of Object.entries(set)) {
    if (v === null) delete target[k]
    else target[k] = structuredClone(v)
  }
}
/** 改到排課用的欄位：行事曆從現在重新排 */
const SCHEDULE_KEYS = ['time', 'from', 'until', 'status'] as const
function reschedule(state: GameState, card: Course, set: Record<string, unknown>): void {
  if (SCHEDULE_KEYS.some((k) => k in set)) card.booked = state.time
}

export const STATUS_WORD = { proposed: '等你決定', taking: '在修', ended: '結束了' } as const

export const enrolledText = (name: string) => `主角報名了「${name}」`
export const droppedText = (name: string, status: string) => (status === 'proposed' ? `主角不上「${name}」` : `主角退掉「${name}」`)
export const attendedText = (name: string, minutes: number) => `上了 ${Math.round(minutes / 6) / 10} 小時的課（${name}）`
export const endedText = (name: string, count: string) => `${name}上完了，${count}`
/** 上完時的到課寫法：有固定時段的是「到課 到／應到」 */
export const countText = (timed: boolean, attended: number, held: number) => (timed ? `到課 ${attended}／${held}` : `上了 ${attended} 次`)

export const courseEvents: Record<string, EventDef> = {
  /** { item, offered? }：玩家報名（offered：選修清單上的那一門） */
  course_enrolled: {
    reduce(state, e) {
      upsert(state, itemOf(e))
      if (e.payload.offered) mark(state, (c) => c.id === e.payload.offered, true)
    },
    summary: (e) => enrolledText(itemOf(e).name),
    icon: 'book',
  },
  /** { id, name, item } 或 { id, name, set, was }，加上 offered?：照正文記下（可撤銷） */
  course_recorded: {
    reduce(state, e) {
      if (e.payload.item) upsert(state, itemOf(e))
      else {
        const card = find(state, e.payload.id)
        if (card) assign(card, e.payload.set as Record<string, unknown>)
      }
      if (e.payload.offered) mark(state, (c) => c.id === e.payload.offered, true)
    },
    summary(e) {
      const item = e.payload.item as Course | undefined
      return item ? `課程「${item.name}」：${STATUS_WORD[item.status]}` : `課程「${String(e.payload.name)}」更新`
    },
    icon: 'book',
    undo: (ctx, e) => void ctx.emit('course_reverted', structuredClone(e.payload)),
    canUndo: (ctx, e) => !!ctx.slice<CourseState>(COURSES_ID)?.items.some((c) => c.id === e.payload.id),
  },
  /** 撤銷 course_recorded：新建的拿掉；改過的只退回這次改的欄位（之後又被改過的欄位不動） */
  course_reverted: {
    reduce(state, e) {
      if (e.payload.offered) mark(state, (c) => c.id === e.payload.offered, false)
      if (e.payload.item) return remove(state, e.payload.id)
      const card = find(state, e.payload.id)
      if (!card) return
      const set = e.payload.set as Record<string, unknown>
      const was = e.payload.was as Record<string, unknown>
      const now = card as unknown as Record<string, unknown>
      const back: Record<string, unknown> = {}
      for (const k of Object.keys(set)) {
        // 到課次數之後可能又加過：只扣掉這次加的
        if (k === 'attended') back[k] = Math.max(0, card.attended - (Number(set[k]) - Number(was[k])))
        else if (JSON.stringify(now[k] ?? null) === JSON.stringify(set[k])) back[k] = was[k]
      }
      assign(card, back)
      reschedule(state, card, back)
    },
  },
  /** { id, name, start, minutes, got, interrupted? }：按「上課」過完一堂 */
  class_attended: {
    reduce(state, e) {
      const card = find(state, e.payload.id)
      if (!card) return
      card.attended += 1
      card.got = Number(e.payload.got)
    },
    summary: (e) => attendedText(String(e.payload.name), Number(e.payload.minutes)),
    icon: 'book',
  },
  /** { id, start }：排定的一堂時間過了（應到） */
  class_held: {
    reduce(state, e) {
      const card = find(state, e.payload.id)
      if (!card) return
      const start = Number(e.payload.start)
      card.held += 1
      card.last = Math.max(card.last ?? start, start)
      card.booked = Math.max(card.booked, start + 1)
    },
  },
  /** { id, booked, passed, last? }：行事曆排到哪裡；passed 是沒排到就過去的堂數 */
  course_booked: {
    reduce(state, e) {
      const card = find(state, e.payload.id)
      if (!card) return
      card.booked = Number(e.payload.booked)
      card.held += Number(e.payload.passed)
      if (typeof e.payload.last === 'number') card.last = Math.max(card.last ?? e.payload.last, e.payload.last)
    },
  },
  /** { id, name, held, attended, timed, at }：到了上完的日子 */
  course_ended: {
    reduce(state, e) {
      const card = find(state, e.payload.id)
      if (!card) return
      card.status = 'ended'
      card.endedAt = Number(e.payload.at)
    },
    summary: (e) => endedText(String(e.payload.name), countText(e.payload.timed === true, Number(e.payload.attended), Number(e.payload.held))),
    icon: 'book',
  },
  /** { id, name, status }：玩家退掉（或不上） */
  course_dropped: {
    reduce(state, e) {
      remove(state, e.payload.id)
      mark(state, (c) => nameKey(c.name) === nameKey(String(e.payload.name)), false)
    },
    summary: (e) => droppedText(String(e.payload.name), String(e.payload.status)),
    icon: 'book',
  },
  /** { school: School | null, was: { school, offer?, items } }：正文寫到學籍有變化（可撤銷）。null＝不再是學生，items 是跟著結束的選修 */
  school_noted: {
    reduce(state, e) {
      const st = slice(state)
      const school = e.payload.school as School | null
      if (school) {
        st.school = { ...school }
        return
      }
      delete st.school
      delete st.offer
      for (const before of (e.payload.was as { items: Course[] }).items) {
        const card = find(state, before.id)
        if (!card) continue
        card.status = 'ended'
        card.endedAt = e.at
      }
    },
    summary: (e) => `學籍：${(e.payload.school as School | null)?.note ?? '不再是學生'}`,
    icon: 'book',
    importance: 4,
    undo: (ctx, e) => void ctx.emit('school_note_reverted', structuredClone(e.payload.was as Record<string, unknown>)),
  },
  /** { school, offer?, items }：撤銷 school_noted */
  school_note_reverted: {
    reduce(state, e) {
      const st = slice(state)
      st.school = structuredClone(e.payload.school as School)
      if (e.payload.offer) st.offer = structuredClone(e.payload.offer as CourseState['offer'])
      for (const before of e.payload.items as Course[]) {
        const card = find(state, before.id)
        if (!card) continue
        card.status = before.status
        if (before.endedAt === undefined) delete card.endedAt
        else card.endedAt = before.endedAt
        card.booked = state.time
      }
    },
  },
  /** { term, courses, settled? }：選修清單（settled：AI 開的） */
  courses_offered: {
    reduce(state, e) {
      slice(state).offer = { term: Number(e.payload.term), courses: structuredClone(e.payload.courses as OfferCourse[]), ...(e.payload.settled ? { settled: true as const } : {}) }
    },
    summary: (e) => (e.payload.settled ? null : '新學期的選修清單出來了'),
    icon: 'book',
  },
  /** { id, was, set, item, added? }：玩家直接改（set 是改到的欄位，null＝清掉；item 是改完的整張） */
  course_edited: {
    reduce(state, e) {
      // 新加的只認 id：已經有同名的（例：結束的那一張）也照樣加
      const card = e.payload.added ? find(state, e.payload.id) : locate(state, e.payload.id, e.payload.was)
      if (!card) {
        const item = itemOf(e)
        upsert(state, { ...item, at: Math.min(item.at, state.time), from: Math.min(item.from, state.time), booked: Math.min(item.booked, state.time) })
        return
      }
      const set = e.payload.set as Record<string, unknown>
      assign(card, set)
      reschedule(state, card, set)
      if ('name' in set) delete card.stub
    },
    summary: (e) => `改了課程「${itemOf(e).name}」`,
    icon: 'book',
  },
  /** { id, name }：玩家直接刪 */
  course_deleted: {
    reduce(state, e) {
      const card = locate(state, e.payload.id, e.payload.name)
      if (card) remove(state, card.id)
    },
    summary: (e) => `刪掉課程「${String(e.payload.name)}」`,
    icon: 'book',
  },
  /** { school: School | null }：玩家直接改學籍 */
  school_edited: {
    reduce(state, e) {
      const school = e.payload.school as School | null
      if (school) slice(state).school = { ...school }
      else delete slice(state).school
    },
    summary: (e) => ((e.payload.school as School | null) ? '改了學籍' : '清掉學籍'),
    icon: 'book',
  },
}
