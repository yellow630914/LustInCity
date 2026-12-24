// courses 的指令（工單 §4、§5、§6）。報名是重大決定：玩家（按鈕、自己的話）或正文（萃取）都可以（ADR 0068），兩邊用同一個標題。
// 扣款與行事曆用後續指令；出席率不拿來判定任何事。

import type { Command, CommandHandler, ModuleContext, ValidationResult } from '../../../kernel'
import { DECISION_RECALL_TURNS, dayNumberOf, dayStart, isGameTime, MINUTES_PER_DAY, moot, nameKey } from '../../../kernel'
import { dataOf, parseTime } from './data'
import { droppedText, enrolledText } from './events'
import { byId, byName, findDef, findPlace, findRef, gotOf, heldNow, intArg, itemsOf, moneyArg, nameArg, picked, recordable, sameName, spanOfTerm, stateOf, str, targetTerm, weekMinutes } from './logic'
import { arrange } from './schedule'
import { type Course, type CourseDef, type School } from './types'

const OK: ValidationResult = { ok: true }
const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })

const newCard = (ctx: ModuleContext, name: string): Course => ({
  id: `c${ctx.state.nextSeq}`,
  name,
  status: 'proposed',
  held: 0,
  attended: 0,
  from: ctx.state.time,
  at: ctx.state.time,
})

const untilAfter = (ctx: ModuleContext, from: number, weeks: number | undefined) => (weeks ? from + weeks * weekMinutes(ctx) : undefined)
function setUntil(card: Course, until: number | undefined): void {
  if (until !== undefined && isGameTime(until)) card.until = until
  else delete card.until
}

/**
 * 改成在修：缺的欄位從清單或目錄補；學校的選修從那個學期的頭到尾（中途加選從現在）。
 * later：等決定的卡從記下的那天與現在較晚的算起
 */
function accept(ctx: ModuleContext, card: Course, later: boolean): void {
  const def = findDef(ctx, card.name)
  if (def) {
    if (!card.place && def.place) card.place = def.place
    if (!card.time && def.time) card.time = def.time
    if (!card.note && def.note) card.note = def.note
  }
  card.status = 'taking'
  card.joined = true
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
}

/** 時段、開課日、期限、狀態改了：之前的應到照舊的算好存起來，之後的照新的算 */
function rebase(ctx: ModuleContext, card: Course, before: Course): void {
  if ((['time', 'from', 'until', 'status'] as const).every((k) => card[k] === before[k])) return
  card.held = heldNow(ctx, before)
  card.since = ctx.state.time
}

// ---- enroll_course、drop_course ----

const taking = (c: Course) => c.status === 'taking'
const proposed = (c: Course) => c.status === 'proposed'

/** 「哪一個決定」的標題：enroll_course 與 record_course 要一字不差（ADR 0068） */
const enrollTitle = (name: string) => `報名「${name}」`

/** 要報名的是哪一門：課名（寫的是清單或目錄的 id 也可以） */
function enrollName(ctx: ModuleContext, ref: unknown): string {
  const card = findRef(ctx, ref, proposed) ?? findRef(ctx, ref)
  if (card) return card.name
  return findDef(ctx, str(ref))?.name ?? nameArg(ref)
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
    if (findRef(ctx, ref, taking) ?? byName(ctx, name, taking)) return moot('已經在修這門課')
    // 寫的是卡的 id、但那張卡已經不在：不拿 id 當課名
    return /^c\d[\d_]*$/.test(name) ? reject('沒有這門課') : OK
  },
  // 一定回傳內容：猶豫的話（ask）才會先問
  confirm(ctx, cmd) {
    const name = enrollName(ctx, cmd.params.course)
    const time = findRef(ctx, cmd.params.course, proposed)?.time ?? findDef(ctx, name)?.time
    return { title: enrollTitle(name), summary: `決定上「${name}」${time ? `（${time}）` : ''}` }
  },
  resolve(ctx, cmd, out) {
    const old = findRef(ctx, cmd.params.course, proposed)
    let card: Course
    if (old) card = structuredClone(old)
    else {
      const name = enrollName(ctx, cmd.params.course)
      card = newCard(ctx, name)
      // 只有名稱的：萃取這一輪可以併上內容
      if (!findDef(ctx, name)) card.stub = ctx.state.turn
    }
    accept(ctx, card, true)
    ctx.emit('course_enrolled', { item: card })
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
    itemsOf(ctx).find((c) => c.stub === ctx.state.turn && c.status === 'taking')
  )
}

/** record_course 記的是哪一門（和 enroll_course 用同一個名稱）：清單上的卡，沒有卡的照目錄的全名 */
function recordName(ctx: ModuleContext, params: Record<string, unknown>): string {
  const name = nameArg(params.name)
  return target(ctx, params)?.name ?? findDef(ctx, name)?.name ?? name
}

/** 這一門的報名還在等玩家回答 */
const asking = (ctx: ModuleContext, name: string) => ctx.state.pending.some((p) => p.command.type === 'enroll_course' && sameName(enrollName(ctx, p.command.params.course), name))

/** 這一次是不是「正文寫主角報了名」：原本不是在修的 */
const enrolls = (ctx: ModuleContext, params: Record<string, unknown>) =>
  params.status === 'taking' && target(ctx, params)?.status !== 'taking' && !asking(ctx, recordName(ctx, params))

/** 玩家這一輪自己退掉（不上）的：正文寫成報了名也不記 */
const droppedNow = (ctx: ModuleContext, name: string) =>
  ctx.state.events.some((e) => e.turn === ctx.state.turn && e.type === 'course_dropped' && sameName(String(e.payload.name), name))

/**
 * 正文回頭提到付過的學費：前幾輪之內（和 kernel 認同一個決定的範圍一樣）扣過同樣的金額，
 * 或那幾輪的一般花費裡已經付了（先寫成 spend 的；economy 認）
 */
function paidBefore(ctx: ModuleContext, card: Course, amount: number): boolean {
  const [turn, sum] = (card.paidMark ?? '').split(':').map(Number)
  if (sum === amount && turn! < ctx.state.turn && turn! >= ctx.state.turn - DECISION_RECALL_TURNS) return true
  return ctx.query<boolean>('economy.paidAlready', amount, { what: card.name, to: findPlace(ctx, card.place)?.name }) === true
}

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
  if (card.stub !== undefined && (place || time || note)) {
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

const KEYS = ['name', 'aliases', 'stub', 'status', 'place', 'time', 'note', 'now', 'weeks', 'term', 'from', 'until', 'attended', 'got', 'held', 'since', 'joined', 'paidMark'] as const

const record: CommandHandler = {
  type: 'record_course',
  tier: 2,
  // 學費由它扣：同一批的 spend 後到，才知道不要再記一次
  early: true,
  label: '課程',
  description: '照正文記下一門課',
  sources: ['extraction'],
  // 用法由狀態片段 courses.extraction 說明（只在用得到的時候出現）
  unlisted: true,
  params: { id: '清單上的 id', name: '短名稱', status: 'proposed／taking／ended', place: '地點', time: '時段', weeks: '一共幾週', starts: '幾天後開課', note: '氛圍', now: '目前', attended: '上了幾堂', paid: '這一輪付掉的', account: '怎麼付的（帳戶 id）' },
  validate(ctx, cmd) {
    if (!nameArg(cmd.params.name) && !byId(ctx, cmd.params.id)) return reject('沒有寫是哪一門課')
    return cmd.params.status === 'taking' && droppedNow(ctx, recordName(ctx, cmd.params)) ? reject('主角這一輪決定不上') : OK
  },
  confirm(ctx, cmd) {
    if (!enrolls(ctx, cmd.params)) return null
    const name = recordName(ctx, cmd.params)
    return { title: enrollTitle(name), summary: `決定上「${name}」` }
  },
  resolve(ctx, cmd) {
    const p = cmd.params
    const before = target(ctx, p)
    const card = before ? structuredClone(before) : newCard(ctx, nameArg(p.name))
    content(ctx, card, p)
    period(ctx, card, p, !before)
    if (p.status === 'taking') {
      if (enrolls(ctx, p)) accept(ctx, card, !!before)
    } else if (p.status === 'ended') {
      // 還在等決定的不照做：那等於替玩家說不上
      if (card.status === 'taking' || !before) {
        card.status = 'ended'
        card.until = ctx.state.time
      }
    }
    if (before) rebase(ctx, card, before)
    const times = intArg(p.attended, 1)
    if (times && card.status !== 'proposed') {
      const list = recordable(ctx, card).slice(0, times)
      if (list.length) {
        card.attended += list.length
        card.got = gotOf(list)
      }
    }

    // 沒報名的不扣錢（不管萃取寫什麼狀態）；同一輪同金額送兩次只扣一次
    const mark = `${ctx.state.turn}:${moneyArg(p.paid)}`
    const paid = card.joined && card.paidMark !== mark ? moneyArg(p.paid) : undefined
    // 前幾輪付過同樣的：交給扣款那邊列一行「沒有再記」（玩家可以補記），記號不動
    const seen = paid !== undefined && paidBefore(ctx, card, paid)
    if (paid !== undefined && !seen) card.paidMark = mark
    // 通知要寫這一次付掉多少
    const charged = paid !== undefined && !seen ? { paid } : {}
    if (!before) ctx.emit('course_recorded', { id: card.id, name: card.name, item: card, ...charged })
    else {
      const changed = KEYS.filter((k) => JSON.stringify(before[k]) !== JSON.stringify(card[k]))
      if (changed.length) {
        const pick = (c: Course) => Object.fromEntries(changed.map((k) => [k, c[k] ?? null]))
        ctx.emit('course_recorded', { id: card.id, name: card.name, set: pick(card), was: pick(before), ...charged })
      }
    }
    if (paid !== undefined && ctx.has('economy')) {
      const to = findPlace(ctx, card.place)?.name
      ctx.dispatch('charge', { amount: paid, what: card.name, once: true, ...(seen ? { seen: true } : {}), ...(to ? { to } : {}), ...(p.account ? { account: p.account } : {}) })
    }
    arrange(ctx)
    voidDebts(ctx)
  },
}

// ---- 還在問、剛說不要的報名：學費先不扣（economy 的 heldMoney） ----

export function heldTuition(ctx: ModuleContext, cards: { command: { type: string; params: Record<string, unknown> }; refused: boolean; event?: string }[]) {
  return cards.flatMap(({ command: { type, params }, refused, event }) => {
    const name = type === 'enroll_course' ? enrollName(ctx, params.course) : type === 'record_course' ? recordName(ctx, params) : ''
    if (!name) return []
    // 卡上寫了付多少的、目錄有學費的認金額；都沒有的認名目
    const sums = [moneyArg(params.paid), findDef(ctx, name)?.fee].filter((n): n is number => !!n)
    return [{ amounts: sums, what: name, refused, event, ...(sums.length ? {} : { anyAmount: true }) }]
  })
}

// ---- 還沒答應的課不記欠款 ----

/** 這一輪新記下、note 寫到一門玩家沒答應的課的欠款，拿掉（在修的同名課可能真的欠著，那就不動） */
export function voidDebts(ctx: ModuleContext): void {
  const fresh = ctx.state.events.flatMap((e) => (e.turn === ctx.state.turn && e.type === 'debt_noted' && !e.payload.before ? [(e.payload.debt as { id: string }).id] : []))
  if (!fresh.length) return
  const waiting = ctx.state.pending.filter((p) => p.command.type === 'enroll_course').map((p) => enrollName(ctx, p.command.params.course))
  // 同一批萃取裡還有一筆會把它記成在修（owe 寫在那一筆前面；M8-WB-05）：條件和真的報名時一樣
  const agreeing = (c: Course) =>
    ctx.state.events.some(
      (e) =>
        e.turn === ctx.state.turn &&
        e.type === 'extraction_parsed' &&
        (e.payload.commands as Command[]).some(
          ({ type, params: p }) => type === 'record_course' && p.status === 'taking' && (byId(ctx, p.id)?.id === c.id || [c.name, ...(c.aliases ?? [])].some((n) => sameName(n, nameArg(p.name)))) && !asking(ctx, c.name),
        ),
    )
  for (const d of ctx.query<{ id: string; note?: string }[]>('economy.debts') ?? []) {
    if (!fresh.includes(d.id)) continue
    const note = nameKey(d.note ?? '')
    const hit = (name: string) => !!nameKey(name) && note.includes(nameKey(name))
    const cards = itemsOf(ctx).filter((c) => [c.name, ...(c.aliases ?? [])].some(hit))
    const unagreed = cards.some((c) => !c.joined) || waiting.some(hit)
    if (unagreed && !cards.some((c) => (c.joined && c.status === 'taking') || agreeing(c))) ctx.dispatch('void_debt', { debt: d.id })
  }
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
  // 離校是重大決定；只是學籍那一句變了不是
  confirm(ctx, cmd) {
    const school = stateOf(ctx).school
    if (!school || cmd.params.left !== true) return null
    const name = dataOf(ctx.world).schools[school.id]?.name ?? '學校'
    return { title: `離開${name}`, summary: `離開${name}` }
  },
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
      // 通知要寫校名
      ...(left ? { from: dataOf(ctx.world).schools[school.id]?.name ?? '學校' } : {}),
    })
    arrange(ctx)
  },
}

// ---- offer_courses ----

/** AI 開的清單：要有名稱、時段看得懂；地點一律是學校的 */
function parseOffer(ctx: ModuleContext, term: number, result: unknown): CourseDef[] {
  const list = (result as { courses?: unknown } | null)?.courses
  const data = dataOf(ctx.world)
  const place = data.schools[stateOf(ctx).school?.id ?? '']?.place || data.catalog.find((d) => d.elective)?.place || ''
  const out: CourseDef[] = []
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
    if (!school || !offer || offer.term !== term || offer.settled || picked(ctx)) return reject('清單已經定了')
    return parseOffer(ctx, term, cmd.params.result).length ? OK : reject('沒有看得懂的課')
  },
  resolve(ctx, cmd) {
    const term = Number(cmd.params.term)
    const replaced = !!stateOf(ctx).offer?.courses.length
    ctx.emit('courses_offered', { term, courses: parseOffer(ctx, term, cmd.params.result), settled: true, ...(replaced ? { replaced } : {}) })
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
  const card: Course = old ?? { ...newCard(ctx, name), status: 'taking', joined: true }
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
  const held = heldNow(ctx, card)
  for (const k of ['held', 'attended'] as const) {
    if (params[k] === undefined || params[k] === null || str(params[k]) === '') continue
    const n = intArg(params[k], 0)
    if (n === undefined) return { ok: false, reason: '次數要是 0 以上的整數' }
    if (n !== (k === 'held' ? held : card.attended)) set[k] = n
  }
  // 改了時段、期限或應到：從現在起重新算
  if (!isNew && ['time', 'until', 'held'].some((k) => k in set)) {
    set.held ??= held
    set.since = ctx.state.time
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
  const note = str(text)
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
