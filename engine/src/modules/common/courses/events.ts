// courses 的事件。改卡片寫改完的值；萃取的記錄只記這次改的欄位（撤銷只還原那幾欄）。
// 重播只讀 payload：AI 開的選修清單整份存在事件裡。

import type { EventDef, GameEvent, GameState } from '../../../kernel'
import { nameKey } from '../../../kernel'
import { COURSES_ID, type Course, type CourseState, type CourseDef, type School } from './types'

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
function assign(card: Course, set: Record<string, unknown>): void {
  const target = card as unknown as Record<string, unknown>
  for (const [k, v] of Object.entries(set)) {
    if (v === null) delete target[k]
    else target[k] = structuredClone(v)
  }
}

export const STATUS_WORD = { proposed: '等你決定', taking: '在修', ended: '結束了' } as const

export const enrolledText = (name: string) => `主角報名了「${name}」`
export const droppedText = (name: string, status: string) => (status === 'proposed' ? `主角不上「${name}」` : `主角退掉「${name}」`)
export const attendedText = (name: string, minutes: number) => `上了 ${Math.round(minutes / 6) / 10} 小時的課（${name}）`
export const endedText = (name: string, count: string) => `${name}上完了，${count}`
/** 上完時的到課寫法：有固定時段的是「到課 到／應到」 */
export const countText = (timed: boolean, attended: number, held: number) => (timed ? `到課 ${attended}／${held}` : `上了 ${attended} 次`)

export const courseEvents: Record<string, EventDef> = {
  /** { item }：玩家報名 */
  course_enrolled: {
    reduce: (state, e) => upsert(state, itemOf(e)),
    summary: (e) => enrolledText(itemOf(e).name),
    icon: 'book',
    undo: true,
  },
  /** { id, name, item, paid? } 或 { id, name, set, was, paid? }：照正文記下（可撤銷）。paid：這一次扣的學費 */
  course_recorded: {
    reduce(state, e) {
      if (e.payload.item) return upsert(state, itemOf(e))
      const card = find(state, e.payload.id)
      if (card) assign(card, e.payload.set as Record<string, unknown>)
    },
    summary(e) {
      const item = e.payload.item as Course | undefined
      // 只是記下付過哪一筆的不另外列（扣款自己有一行）
      if (!item && Object.keys(e.payload.set as object).join() === 'paidMark') return null
      return item ? `課程「${item.name}」：${STATUS_WORD[item.status]}` : `課程「${String(e.payload.name)}」更新`
    },
    // 只有正文替主角報名的會用到（ADR 0068）
    notice(e, ctx, told) {
      if (!told) return null
      const paid = e.payload.paid as number | undefined
      return `主角報名了「${String(e.payload.name)}」${paid ? `（${ctx.query<string>('economy.format', paid) ?? `${paid} 元`}）` : ''}。`
    },
    icon: 'book',
    undo: (ctx, e) => void ctx.emit('course_reverted', structuredClone(e.payload)),
    // 這次改的欄位之後又改過（例：玩家直接改了）就不能退回，免得把那次修改蓋掉
    canUndo(ctx, e) {
      const card = ctx.slice<CourseState>(COURSES_ID)?.items.find((c) => c.id === e.payload.id) as unknown as Record<string, unknown> | undefined
      return !!card && Object.entries((e.payload.set ?? {}) as Record<string, unknown>).every(([k, v]) => JSON.stringify(card[k] ?? null) === JSON.stringify(v))
    },
    // 這一輪才報名的（這一行記的，或玩家先說了要報、這一行是更新）：為它記的欠款一起撤（ADR 0050）
    undoWith(ctx, e) {
      const now = (e.payload.item ?? e.payload.set) as { joined?: boolean }
      const key = nameKey(String(e.payload.name))
      const byPlayer = () => ctx.state.events.some((x) => x.turn === e.turn && x.type === 'course_enrolled' && itemOf(x).id === e.payload.id)
      if (!key || (!now.joined && !byPlayer())) return []
      return ctx.state.events.filter((x) => x.turn === e.turn && x.type === 'debt_noted' && nameKey((x.payload.debt as { note?: string }).note ?? '').includes(key)).map((x) => x.id)
    },
  },
  /** 撤銷 course_recorded：新建的拿掉；改過的只退回這次改的欄位 */
  course_reverted: {
    reduce(state, e) {
      if (e.payload.item) return remove(state, e.payload.id)
      const card = find(state, e.payload.id)
      if (card) assign(card, e.payload.was as Record<string, unknown>)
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
  /** { id, start, off }：一堂停掉了（off），或取消被撤銷、又排回來 */
  class_cancelled: {
    reduce(state, e) {
      const card = find(state, e.payload.id)
      if (!card) return
      const start = Number(e.payload.start)
      const off = (card.off ?? []).filter((t) => t !== start)
      if (e.payload.off) off.push(start)
      if (off.length) card.off = off
      else delete card.off
    },
  },
  /** { id, name, held, attended, timed, at }：到了上完的日子 */
  course_ended: {
    reduce(state, e) {
      const card = find(state, e.payload.id)
      if (!card) return
      card.status = 'ended'
    },
    summary: (e) => endedText(String(e.payload.name), countText(e.payload.timed === true, Number(e.payload.attended), Number(e.payload.held))),
    icon: 'book',
  },
  /** { id, name, status }：玩家退掉（或不上） */
  course_dropped: {
    reduce: (state, e) => remove(state, e.payload.id),
    summary: (e) => droppedText(String(e.payload.name), String(e.payload.status)),
    icon: 'book',
    undo: true,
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
        card.until = e.at
      }
    },
    summary: (e) => `學籍：${(e.payload.school as School | null)?.note ?? '不再是學生'}`,
    notice: (e, _ctx, told) => (told && !e.payload.school ? `主角離開了${String(e.payload.from)}。` : null),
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
      for (const before of e.payload.items as Course[]) upsert(state, before)
    },
  },
  /** { term, courses, settled?, replaced? }：選修清單（settled：AI 開的；replaced：換掉已經列出來的） */
  courses_offered: {
    reduce(state, e) {
      slice(state).offer = { term: Number(e.payload.term), courses: structuredClone(e.payload.courses as CourseDef[]), ...(e.payload.settled ? { settled: true as const } : {}) }
    },
    // 第一次有東西可選時說（目錄沒有選修時，等 AI 開好才說）
    summary: (e) => ((e.payload.courses as CourseDef[]).length && !e.payload.replaced ? '新學期的選修清單出來了' : null),
    icon: 'book',
  },
  /** { id, was, set, item, added? }：玩家直接改（set 是改到的欄位，null＝清掉；item 是改完的整張） */
  course_edited: {
    reduce(state, e) {
      // 新加的只認 id：已經有同名的（例：結束的那一張）也照樣加
      const card = e.payload.added ? find(state, e.payload.id) : locate(state, e.payload.id, e.payload.was)
      if (!card) {
        // 付過的記號不跟著補：這個版本沒有扣過錢
        const { paidMark: _mark, ...item } = itemOf(e)
        upsert(state, { ...item, at: Math.min(item.at, state.time), from: Math.min(item.from, state.time) })
        return
      }
      const set = e.payload.set as Record<string, unknown>
      assign(card, set)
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
