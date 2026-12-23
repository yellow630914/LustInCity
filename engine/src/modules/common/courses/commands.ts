// courses 的指令（工單 §4、§5、§6）。在修只來自玩家（按鈕、自己的話）；enroll_course 一定有 confirm。
// 扣款與行事曆用後續指令；出席率不拿來判定任何事。

import type { Command, CommandHandler, ModuleContext, ValidationResult } from '../../../kernel'
import { dayNumberOf, dayStart, isGameTime, MINUTES_PER_DAY } from '../../../kernel'
import { dataOf, parseTime } from './data'
import { droppedText, enrolledText } from './events'
import { byId, byName, findDef, findPlace, findRef, gotOf, intArg, itemsOf, moneyArg, nameArg, recordable, sameName, spanOfTerm, stateOf, str, targetTerm, weekMinutes } from './logic'
import { arrange } from './schedule'
import { NAME_MAX, TEXT_MAX, type Course, type OfferCourse, type School } from './types'

const OK: ValidationResult = { ok: true }
const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })

const newCard = (ctx: ModuleContext, name: string): Course => ({
  id: `c${ctx.state.nextSeq}`,
  name,
  status: 'proposed',
  held: 0,
  attended: 0,
  from: ctx.state.time,
  booked: ctx.state.time,
  at: ctx.state.time,
})

const untilAfter = (ctx: ModuleContext, from: number, weeks: number | undefined) => (weeks ? from + weeks * weekMinutes(ctx) : undefined)
function setUntil(card: Course, until: number | undefined): void {
  if (until !== undefined && isGameTime(until)) card.until = until
  else delete card.until
}

/**
 * 改成在修：缺的欄位從清單或目錄補；學校的選修從那個學期的頭到尾（中途加選從現在）。
 * later：等決定的卡從記下的那天與現在較晚的算起。回傳選修清單上對到的那一門
 */
function accept(ctx: ModuleContext, card: Course, later: boolean): string | undefined {
  const found = findDef(ctx, card.name)
  const def = found?.def
  if (def) {
    if (!card.place && def.place) card.place = def.place
    if (!card.time && def.time) card.time = def.time
    if (!card.note && def.note) card.note = def.note
  }
  card.status = 'taking'
  delete card.endedAt
  card.booked = ctx.state.time
  card.enrolledTurn = ctx.state.turn
  if (def?.elective && stateOf(ctx).school) {
    const term = targetTerm(ctx)
    const span = spanOfTerm(ctx, term)
    card.term = term
    card.from = Math.max(ctx.state.time, span.start)
    card.until = span.end
    delete card.weeks
  } else {
    if (later) card.from = Math.max(card.from, ctx.state.time)
    if (!card.weeks && def?.weeks) card.weeks = def.weeks
    setUntil(card, untilAfter(ctx, card.from, card.weeks))
  }
  return found?.offered ? found.def.id : undefined
}

// ---- enroll_course、drop_course ----

const taking = (c: Course) => c.status === 'taking'
const proposed = (c: Course) => c.status === 'proposed'

/** 要報名的是哪一門：課名（寫的是清單或目錄的 id 也可以） */
function enrollName(ctx: ModuleContext, ref: unknown): string {
  const card = findRef(ctx, ref, proposed) ?? findRef(ctx, ref)
  if (card) return card.name
  return findDef(ctx, str(ref))?.def.name ?? nameArg(ref)
}

const enroll: CommandHandler = {
  type: 'enroll_course',
  tier: 1,
  label: '報名',
  description: '主角決定報名或選一門課',
  sources: ['ui', 'intent'],
  unlisted: true,
  params: { course: '清單上的 id 或課名' },
  validate(ctx, cmd) {
    const ref = str(cmd.params.course)
    const name = enrollName(ctx, ref)
    if (!name) return reject('沒有寫是哪一門課')
    if (findRef(ctx, ref, proposed)) return OK
    if (findRef(ctx, ref, taking) ?? byName(ctx, name, taking)) return reject('已經在修這門課')
    // 寫的是卡的 id、但那張卡已經不在：不拿 id 當課名
    return /^c\d[\d_]*$/.test(name) ? reject('沒有這門課') : OK
  },
  // 一定回傳內容：猶豫的話（ask）才會先問
  confirm(ctx, cmd) {
    const name = enrollName(ctx, cmd.params.course)
    const time = findRef(ctx, cmd.params.course, proposed)?.time ?? findDef(ctx, name)?.def.time
    return { title: `報名「${name}」`, summary: `決定上「${name}」${time ? `（${time}）` : ''}` }
  },
  resolve(ctx, cmd, out) {
    const old = findRef(ctx, cmd.params.course, proposed)
    let card: Course
    if (old) card = structuredClone(old)
    else {
      const name = enrollName(ctx, cmd.params.course)
      card = newCard(ctx, name)
      // 只有名稱的：萃取這一輪可以併上內容
      if (!findDef(ctx, name)) card.stub = true
    }
    const offered = accept(ctx, card, true)
    ctx.emit('course_enrolled', { item: card, ...(offered ? { offered } : {}) })
    out.facts.push(enrolledText(card.name))
    arrange(ctx)
  },
}

const dropTarget = (ctx: ModuleContext, ref: unknown) => findRef(ctx, ref, taking) ?? findRef(ctx, ref, proposed) ?? findRef(ctx, ref)

const drop: CommandHandler = {
  type: 'drop_course',
  tier: 1,
  label: '退課',
  description: '主角退掉一門課',
  sources: ['ui', 'intent'],
  unlisted: true,
  params: { course: '清單上的 id 或課名' },
  // 話裡有猶豫（ask）：什麼都不做
  validate: (ctx, cmd) => (cmd.ask || dropTarget(ctx, cmd.params.course) ? OK : reject('沒有這門課')),
  resolve(ctx, cmd, out) {
    if (cmd.ask) return
    const card = dropTarget(ctx, cmd.params.course)!
    ctx.emit('course_dropped', { id: card.id, name: card.name, status: card.status })
    out.facts.push(droppedText(card.name, card.status))
    arrange(ctx)
  },
}

// ---- record_course ----

/** id → 名稱相同 → 這一輪剛報名、還沒有內容的那一張。結束的課再被提出來（只寫名稱）是新的一張 */
function target(ctx: ModuleContext, params: Record<string, unknown>): Course | undefined {
  const card = byId(ctx, params.id)
  if (card) return card
  const again = params.status === 'taking' || params.status === 'proposed'
  return (
    byName(ctx, nameArg(params.name), (c) => !(again && c.status === 'ended')) ??
    itemsOf(ctx).find((c) => c.stub && c.status === 'taking' && c.enrolledTurn === ctx.state.turn && !c.place && !c.time && !c.note)
  )
}

/** 寫「在修」要兩個條件都成立：沒有還在等玩家回答的報名，而且那句話真的是玩家這一輪說的 */
const playerSaid = (ctx: ModuleContext, said: unknown) =>
  !ctx.state.pending.some((p) => p.command.type === 'enroll_course') && ctx.query<boolean>('core.turn.said', said) === true

/** 文字欄位（名稱以外） */
function content(ctx: ModuleContext, card: Course, params: Record<string, unknown>): void {
  const place = str(params.place)
  const time = str(params.time)
  const note = str(params.note)
  const now = str(params.now)
  if (place) card.place = findPlace(ctx, place)?.id ?? place
  if (time) card.time = time
  if (note) card.note = note
  if (now) card.now = now
  // 照短稱建的卡第一次補齊：可以改成全名，短稱留著比對
  if (card.stub && (place || time || note)) {
    const name = nameArg(params.name)
    if (name && !sameName(name, card.name)) {
      card.aliases = [...(card.aliases ?? []), card.name]
      card.name = name
    }
    delete card.stub
  }
}

/** 期限（weeks、starts）。學校的選修照學期；上過課的不改開始日；算出來已經過了就略過 */
function period(ctx: ModuleContext, card: Course, params: Record<string, unknown>, isNew: boolean): void {
  if (card.term !== undefined) return
  const weeks = intArg(params.weeks, 1)
  const starts = intArg(params.starts, 0)
  let from = card.from
  if (starts !== undefined && !card.held && !card.attended) from = dayStart(dayNumberOf(ctx.state.time)) + starts * MINUTES_PER_DAY
  if (!isGameTime(from)) from = card.from
  const length = weeks ?? card.weeks
  if (from === card.from && length === card.weeks) return
  const until = untilAfter(ctx, from, length)
  // 等決定的卡報名時才算上完的日子
  if (until !== undefined && (!isGameTime(until) || (!isNew && card.status === 'taking' && until <= ctx.state.time))) return
  card.from = from
  if (length) card.weeks = length
  if (card.status === 'taking') setUntil(card, until)
}

const KEYS = ['name', 'aliases', 'stub', 'status', 'place', 'time', 'note', 'now', 'weeks', 'term', 'from', 'until', 'booked', 'attended', 'got', 'enrolledTurn', 'endedAt'] as const

const record: CommandHandler = {
  type: 'record_course',
  tier: 2,
  label: '課程',
  description: '照正文記下一門課',
  sources: ['extraction'],
  // 用法由狀態片段 courses.extraction 說明（只在用得到的時候出現）
  unlisted: true,
  params: { id: '清單上的 id', name: '短名稱', status: 'proposed／taking／ended', said: '玩家的原話', place: '地點', time: '時段', weeks: '一共幾週', starts: '幾天後開課', note: '氛圍', now: '目前', attended: '上了幾堂', paid: '這一輪付掉的' },
  validate: (ctx, cmd) => (nameArg(cmd.params.name) || byId(ctx, cmd.params.id) ? OK : reject('沒有寫是哪一門課')),
  resolve(ctx, cmd) {
    const p = cmd.params
    const before = target(ctx, p)
    const card = before ? structuredClone(before) : newCard(ctx, nameArg(p.name))
    content(ctx, card, p)
    period(ctx, card, p, !before)
    let offered: string | undefined
    if (p.status === 'taking') {
      if (card.status !== 'taking' && playerSaid(ctx, p.said)) offered = accept(ctx, card, !!before)
    } else if (p.status === 'ended') {
      // 還在等決定的不照做：那等於替玩家說不上
      if (card.status === 'taking' || !before) {
        card.status = 'ended'
        card.endedAt = ctx.state.time
      }
    }
    // 排課用的欄位改了：行事曆從現在重新排
    if (before && (['time', 'from', 'until', 'status'] as const).some((k) => card[k] !== before[k])) card.booked = ctx.state.time
    const times = intArg(p.attended, 1)
    if (times && card.status !== 'proposed') {
      const list = recordable(ctx, card).slice(0, times)
      if (list.length) {
        card.attended += list.length
        card.got = gotOf(list)
      }
    }

    const extra = offered ? { offered } : {}
    if (!before) ctx.emit('course_recorded', { id: card.id, name: card.name, item: card, ...extra })
    else {
      const changed = KEYS.filter((k) => JSON.stringify(before[k]) !== JSON.stringify(card[k]))
      if (changed.length) {
        const pick = (c: Course) => Object.fromEntries(changed.map((k) => [k, c[k] ?? null]))
        ctx.emit('course_recorded', { id: card.id, name: card.name, set: pick(card), was: pick(before), ...extra })
      }
    }
    // 還在等決定的不扣錢：玩家還沒答應
    const paid = card.status === 'proposed' ? undefined : moneyArg(p.paid)
    if (paid !== undefined && ctx.has('economy')) {
      const to = findPlace(ctx, card.place)?.name
      ctx.dispatch('charge', { amount: paid, what: card.name, once: true, ...(to ? { to } : {}) })
    }
    arrange(ctx)
  },
}

// ---- note_school ----

const note: CommandHandler = {
  type: 'note_school',
  tier: 2,
  label: '學籍',
  description: '照正文記下學籍的變化',
  sources: ['extraction'],
  unlisted: true,
  params: { text: '現在的一句話', left: 'true：不再是學生' },
  validate: (_ctx, cmd) => (str(cmd.params.text) || cmd.params.left === true ? OK : reject('沒有寫學籍的變化')),
  resolve(ctx, cmd) {
    const { school, offer, items } = stateOf(ctx)
    // 不是學生時略過
    if (!school) return
    const left = cmd.params.left === true
    const text = str(cmd.params.text)
    if (!left && text === school.note) return
    ctx.emit('school_noted', {
      school: left ? null : { id: school.id, note: text },
      was: structuredClone({ school, ...(offer ? { offer } : {}), items: left ? items.filter((c) => c.term !== undefined && c.status !== 'ended') : [] }),
    })
    arrange(ctx)
  },
}

// ---- offer_courses ----

/** AI 開的清單：要有名稱、時段看得懂；地點一律是學校的 */
function parseOffer(ctx: ModuleContext, term: number, result: unknown): OfferCourse[] {
  const list = (result as { courses?: unknown } | null)?.courses
  const data = dataOf(ctx.world)
  const place = data.schools[stateOf(ctx).school?.id ?? '']?.place || data.catalog.find((d) => d.elective)?.place || ''
  const out: OfferCourse[] = []
  for (const [i, raw] of (Array.isArray(list) ? list : []).entries()) {
    const x = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
    const name = nameArg(x.name)
    const time = str(x.time)
    if (!name || !parseTime(ctx.world.calendar, time).slots.length || out.some((o) => sameName(o.name, name))) continue
    out.push({ id: `o${term}_${i + 1}`, name, place, time, note: str(x.note), elective: true })
  }
  return out
}

const offerCourses: CommandHandler = {
  type: 'offer_courses',
  tier: 2,
  label: '選修清單',
  description: '新學期的選修清單',
  sources: ['system'],
  unlisted: true,
  params: { term: '第幾學期', result: 'AI 開的清單' },
  validate(ctx, cmd) {
    const { school, offer } = stateOf(ctx)
    const term = Number(cmd.params.term)
    if (!school || !offer || offer.term !== term || offer.settled || offer.courses.some((c) => c.taken)) return reject('清單已經定了')
    return parseOffer(ctx, term, cmd.params.result).length ? OK : reject('沒有看得懂的課')
  },
  resolve(ctx, cmd) {
    const term = Number(cmd.params.term)
    ctx.emit('courses_offered', { term, courses: parseOffer(ctx, term, cmd.params.result), settled: true })
  },
}

// ---- 玩家直接改（ADR 0046） ----

type Edit = { ok: true; card: Course; set: Record<string, unknown>; isNew: boolean } | { ok: false; reason: string }

function editOf(ctx: ModuleContext, params: Record<string, unknown>): Edit {
  const isNew = !str(params.id)
  const old = byId(ctx, params.id)
  const name = nameArg(params.name)
  if (!isNew && !old) return { ok: false, reason: '沒有要改的' }
  if (isNew && !name) return { ok: false, reason: '沒有寫課名' }
  const card: Course = old ?? { ...newCard(ctx, name), status: 'taking' }
  const set: Record<string, unknown> = {}
  if (name && name !== card.name) set.name = name
  for (const k of ['place', 'time', 'note', 'now'] as const) {
    if (typeof params[k] !== 'string') continue
    const text = str(params[k])
    const value = k === 'place' && text ? (findPlace(ctx, text)?.id ?? text) : text
    if (value !== (card[k] ?? '')) set[k] = value || null
  }
  if (params.weeks !== undefined && params.weeks !== null && card.term === undefined) {
    const clear = str(params.weeks) === '' || Number(params.weeks) === 0
    const weeks = intArg(params.weeks, 1)
    const until = untilAfter(ctx, card.from, weeks)
    if (!clear && (until === undefined || !isGameTime(until))) return { ok: false, reason: '週數要是正整數' }
    if (weeks !== card.weeks) {
      set.weeks = weeks ?? null
      set.until = until ?? null
    }
  }
  for (const k of ['held', 'attended'] as const) {
    if (params[k] === undefined || params[k] === null || str(params[k]) === '') continue
    const n = intArg(params[k], 0)
    if (n === undefined) return { ok: false, reason: '次數要是 0 以上的整數' }
    if (n !== card[k]) set[k] = n
  }
  return isNew || Object.keys(set).length ? { ok: true, card, set, isNew } : { ok: false, reason: '沒有要改的' }
}

const edit: CommandHandler = {
  type: 'edit_course',
  tier: 1,
  label: '改課程',
  description: '玩家直接改一張課程卡，或加一門在修的課',
  sources: ['ui'],
  instant: true,
  unlisted: true,
  params: { id: '卡的 id（省略：加一門課）', name: '課名', place: '地點', time: '時段', weeks: '一共幾週', note: '氛圍', now: '目前', held: '應到', attended: '到課' },
  validate(ctx, cmd: Command) {
    const r = editOf(ctx, cmd.params)
    return r.ok ? OK : reject(r.reason)
  },
  resolve(ctx, cmd) {
    const r = editOf(ctx, cmd.params)
    if (!r.ok) return
    const item = structuredClone(r.card) as unknown as Record<string, unknown>
    for (const [k, v] of Object.entries(r.set)) {
      if (v === null) delete item[k]
      else item[k] = v
    }
    // 新加的整張卡就是全部內容
    ctx.emit('course_edited', { id: r.card.id, was: r.card.name, set: r.isNew ? {} : r.set, item, ...(r.isNew ? { added: true } : {}) })
  },
}

const del: CommandHandler = {
  type: 'delete_course',
  tier: 1,
  label: '刪課程',
  description: '玩家直接刪掉一張課程卡',
  sources: ['ui'],
  instant: true,
  unlisted: true,
  params: { id: '卡的 id' },
  validate: (ctx, cmd) => (byId(ctx, cmd.params.id) ? OK : reject('沒有要改的')),
  resolve(ctx, cmd) {
    const card = byId(ctx, cmd.params.id)!
    ctx.emit('course_deleted', { id: card.id, name: card.name })
  },
}

function schoolOf(ctx: ModuleContext, text: unknown): School | null {
  const note = typeof text === 'string' ? str(text, Math.max(NAME_MAX, TEXT_MAX)) : ''
  return note ? { id: stateOf(ctx).school?.id ?? Object.keys(dataOf(ctx.world).schools)[0] ?? '', note } : null
}

const editSchool: CommandHandler = {
  type: 'edit_school',
  tier: 1,
  label: '改學籍',
  description: '玩家直接改學籍（清空＝不是學生）',
  sources: ['ui'],
  instant: true,
  unlisted: true,
  params: { text: '學籍一行' },
  validate(ctx, cmd) {
    if (typeof cmd.params.text !== 'string') return reject('沒有要改的')
    return schoolOf(ctx, cmd.params.text)?.note === stateOf(ctx).school?.note ? reject('沒有要改的') : OK
  },
  resolve(ctx, cmd) {
    ctx.emit('school_edited', { school: schoolOf(ctx, cmd.params.text) })
  },
}

export const courseCommands: CommandHandler[] = [enroll, drop, record, note, offerCourses, edit, del, editSchool]
