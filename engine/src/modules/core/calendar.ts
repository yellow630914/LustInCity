// core.calendar：日期與星期、行事曆（01 章 §3.1、§3.3；06 章 §7；11 章「行事曆」App）。
//
// - 日期與星期：由遊戲時間與世界包的曆法推導（world/calendar.ts），不存進狀態（INV-18）。換一套世界觀只換曆法資料。
// - 行事曆項目：正文裡的約定由萃取（或意圖解析）以 add_calendar_entry（L2）記下；取消用 cancel_calendar_entry。
//   AI 提出的變化可以撤銷（AI 可能誤判）。
// - 到時提醒：時間推進到「開始前 remind 分鐘」時由 tick 提醒一次（引擎判定，不能撤銷），提醒進「本輪狀態變化」與判定摘要的劇情鉤子；
//   項目結束後從清單移除（歷史在事件日誌）。
// - 有沒有赴約由正文決定；缺席的後果（合約時數、帳單逾期）由排入項目的模組自己處理（排入的方式見 ADR 0006）。
// - 敘事為核心（P9）：項目只留介面與規則用得到的欄位（標題、時間、地點、提醒）；和誰、為什麼寫在標題裡，交給 AI。

import type { GameModule, GameTime, LocationDef, ModuleContext } from '../../kernel'
import { calendarDate, dayNumberOf, dayStart, findDay, formatDay, formatWorldTime, hasDates, MINUTES_PER_DAY, weekdayNames } from '../../kernel'

export const CALENDAR_ID = 'core.calendar'

/** 一筆行事曆項目（06 章 §7.2 的最小版本） */
export interface CalendarEntry {
  /** cal + 加入時的事件序號（整個存檔唯一） */
  id: string
  /** 要做的事，含和誰、做什麼（例：和小魚在車站見面） */
  title: string
  start: GameTime
  end: GameTime
  /** 提醒的時間（start − 提前的分鐘數） */
  remindAt: GameTime
  /** 已經提醒過（加入時提醒時間已經到了的，也算提醒過） */
  reminded: boolean
  /** 地點 id（登記過的地點）或名稱 */
  location?: string
}

export interface CalendarState {
  /** 還沒結束的項目，依開始時間排序 */
  entries: CalendarEntry[]
}

export const DEFAULT_ENTRY_MINUTES = 60
export const MIN_ENTRY_MINUTES = 5
/** 一個項目最長一週 */
export const MAX_ENTRY_MINUTES = 7 * MINUTES_PER_DAY
export const DEFAULT_REMIND_MINUTES = 30
export const MAX_REMIND_MINUTES = MINUTES_PER_DAY
export const TITLE_MAX = 40
/** 給正文的行程：多久之內開始的 */
export const NARRATION_WINDOW = 2 * MINUTES_PER_DAY
/** 給意圖解析與萃取的日期對照：往後幾天 */
export const LOOKUP_DAYS = 14
/** 狀態欄：幾天之內、最多幾筆 */
export const STATUS_WINDOW = 7 * MINUTES_PER_DAY
export const STATUS_MAX = 5

const slice = (state: { modules: Record<string, unknown> }) => state.modules[CALENDAR_ID] as CalendarState
const entriesOf = (ctx: ModuleContext) => ctx.slice<CalendarState>(CALENDAR_ID)?.entries ?? []
const entryOf = (p: Record<string, unknown>) => p.entry as CalendarEntry
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const pad = (n: number) => String(n).padStart(2, '0')
const clock = (t: GameTime) => `${pad(Math.floor((t % MINUTES_PER_DAY) / 60))}:${pad(t % 60)}`

/** 「25 分鐘」「3 小時 20 分鐘」「1 天 10 小時 50 分鐘」 */
function span(minutes: number): string {
  const d = Math.floor(minutes / MINUTES_PER_DAY)
  const h = Math.floor((minutes % MINUTES_PER_DAY) / 60)
  const m = minutes % 60
  return [d ? `${d} 天` : '', h ? `${h} 小時` : '', m || (!d && !h) ? `${m} 分鐘` : ''].filter(Boolean).join(' ')
}

/** 「今天」「明天」「後天」，其餘用「第 N 天（週五）」 */
function dayWord(ctx: ModuleContext, t: GameTime): string {
  const diff = dayNumberOf(t) - dayNumberOf(ctx.state.time)
  return diff === 0 ? '今天' : diff === 1 ? '明天' : diff === 2 ? '後天' : formatDay(ctx.world.calendar, t)
}

const placeName = (ctx: ModuleContext, ref?: string) => (ref ? (ctx.query<LocationDef>('core.space.find', ref)?.name ?? ref) : '')

/** 「第 5 天（週五）20:00 和小魚在車站見面」：事件摘要與判定事實共用（撤銷時連帶從紀要移除） */
const addedText = (ctx: ModuleContext, e: Pick<CalendarEntry, 'start' | 'title'>) => `行事曆：${formatWorldTime(ctx.world.calendar, e.start)} ${e.title}`

/** 「20:00–21:00」，跨日時結束寫成「第 6 天 01:00」 */
const range = (ctx: ModuleContext, e: CalendarEntry) =>
  `${clock(e.start)}–${dayNumberOf(e.end) === dayNumberOf(e.start) || e.end % MINUTES_PER_DAY === 0 ? clock(e.end) : formatWorldTime(ctx.world.calendar, e.end)}`

function overlapping(entries: CalendarEntry[]): Set<string> {
  const out = new Set<string>()
  for (let i = 0; i < entries.length; i++)
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i]!
      const b = entries[j]!
      if (a.start < b.end && b.start < a.end) {
        out.add(a.id)
        out.add(b.id)
      }
    }
  return out
}

// ---- add_calendar_entry 的參數 ----

/** 驗證後的參數（resolve 只收這個形狀） */
interface EntryParams {
  title: string
  start: GameTime
  minutes: number
  remind: number
  location?: string
}

/** 「20:00」「8:05」「20點」「20點30分」「晚上8點」「20」→ 當天第幾分鐘 */
export function parseClock(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v >= 0 && v <= 24 ? Math.round(v * 60) : undefined
  const t = str(v)
  const m = /(?<!\d)(\d{1,2})(?!\d)\s*(?:[:：點点時时]\s*(\d{1,2})?\s*分?)?/.exec(t)
  if (!m) return undefined
  let h = Number(m[1])
  const mm = m[2] ? Number(m[2]) : /半/.test(t) ? 30 : 0
  if (/下午|晚上|傍晚|夜裡|夜里|pm/i.test(t) && h < 12) h += 12
  if (h > 24 || mm > 59 || (h === 24 && mm > 0)) return undefined
  return h * 60 + mm
}

const RELATIVE_DAYS: Record<string, number> = { 今天: 0, 今晚: 0, 明天: 1, 明晚: 1, 後天: 2, 后天: 2, 大後天: 3, 大后天: 3 }

/** day 參數 → 第幾天：第 N 天、數字、日期、今天／明天／後天、星期名稱（下一個那一天；今天的時間已過就再下一個） */
function parseDay(ctx: ModuleContext, v: unknown, minuteOfDay: number): number | undefined {
  const today = dayNumberOf(ctx.state.time)
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v)
  const t = str(v)
  if (!t) return undefined
  for (const [w, d] of Object.entries(RELATIVE_DAYS).sort((a, b) => b[0].length - a[0].length)) if (t.includes(w)) return today + d
  const names = weekdayNames(ctx.world.calendar)
  const w = names.findIndex((n) => n && t.includes(n))
  if (w >= 0 && !/\d/.test(t)) {
    const todayW = calendarDate(ctx.world.calendar, ctx.state.time).weekday ?? 0
    let n = today + ((w - todayW + names.length) % names.length)
    if (dayStart(n) + minuteOfDay < ctx.state.time) n += names.length
    return n
  }
  return findDay(ctx.world.calendar, t, today)
}

function normalize(ctx: ModuleContext, p: Record<string, unknown>): { ok: true; params: EntryParams } | { ok: false; reason: string } {
  const raw = str(p.title)
  if (!raw) return { ok: false, reason: '缺少要做的事（title）' }
  const title = raw.length > TITLE_MAX ? raw.slice(0, TITLE_MAX) : raw
  let start: number
  if (typeof p.start === 'number' && Number.isFinite(p.start)) start = Math.round(p.start)
  else {
    const minute = parseClock(p.time)
    if (minute === undefined) return { ok: false, reason: `看不懂開始時間「${str(p.time)}」（要寫 HH:MM）` }
    const when = p.day ?? p.date
    // 沒寫日期：下一個這個時刻（今天還沒過就是今天，否則明天）
    const today = dayNumberOf(ctx.state.time)
    const day = str(when) ? parseDay(ctx, when, minute) : dayStart(today) + minute >= ctx.state.time ? today : today + 1
    if (day === undefined) return { ok: false, reason: `看不懂日期「${str(when)}」（要寫第幾天）` }
    start = dayStart(day) + minute
  }
  if (start < ctx.state.time) return { ok: false, reason: `${formatWorldTime(ctx.world.calendar, start)} 已經過了` }
  const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.round(Number(v)) : d)
  const ref = str(p.location)
  const loc = ref ? (ctx.query<LocationDef>('core.space.find', ref)?.id ?? ref) : ''
  return {
    ok: true,
    params: {
      title,
      start,
      minutes: clamp(num(p.minutes, DEFAULT_ENTRY_MINUTES), MIN_ENTRY_MINUTES, MAX_ENTRY_MINUTES),
      remind: clamp(num(p.remind, DEFAULT_REMIND_MINUTES), 0, MAX_REMIND_MINUTES),
      ...(loc ? { location: loc } : {}),
    },
  }
}

/** 同一個開始時間、同一件事（名稱相同或互相包含）：02 章 §2.2 原則五，同一個約定不建立兩次 */
const sameEntry = (e: CalendarEntry, p: EntryParams) => e.start === p.start && (e.title === p.title || e.title.includes(p.title) || p.title.includes(e.title))

function findEntry(ctx: ModuleContext, p: Record<string, unknown>): CalendarEntry | undefined {
  const list = entriesOf(ctx)
  const id = str(p.id)
  const title = str(p.title)
  return (id ? list.find((e) => e.id === id) : undefined) ?? (title ? (list.find((e) => e.title === title) ?? list.find((e) => e.title.includes(title) || title.includes(e.title))) : undefined)
}

// ---- 提醒 ----

function reminderHook(ctx: ModuleContext, e: CalendarEntry, now: GameTime): string {
  const when = `${formatWorldTime(ctx.world.calendar, e.start)} ${e.title}${e.location ? `（${placeName(ctx, e.location)}）` : ''}`
  if (e.start > now) return `行事曆提醒：${when}，還有 ${span(e.start - now)}`
  if (e.end > now) return `行程已經開始：${when}`
  return `這段時間裡排了行程：${formatDay(ctx.world.calendar, e.start)} ${range(ctx, e)} ${e.title}`
}

export const calendarModule: GameModule<CalendarState> = {
  id: CALENDAR_ID,
  name: '行事曆',
  tier: 'core',
  chapter: '06 章 §7、01 章 §3.1',
  dependencies: ['core.time'],
  initState: () => ({ entries: [] }),
  events: {
    /** { entry }：加入一筆（AI 提出的可以撤銷） */
    calendar_entry_added: {
      reduce(state, e) {
        const st = slice(state)
        st.entries = [...st.entries.filter((x) => x.id !== entryOf(e.payload).id), structuredClone(entryOf(e.payload))].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))
      },
      summary: (e, ctx) => addedText(ctx, entryOf(e.payload)),
      icon: 'calendar',
      undo: (ctx, e) => void ctx.emit('calendar_entry_removed', { id: entryOf(e.payload).id, entry: entryOf(e.payload), reason: 'undo' }),
      canUndo: (ctx, e) => entriesOf(ctx).some((x) => x.id === entryOf(e.payload).id),
    },
    /** { id, entry, reason: 'cancelled' | 'undo' }：取消或撤銷 */
    calendar_entry_removed: {
      reduce(state, e) {
        const st = slice(state)
        st.entries = st.entries.filter((x) => x.id !== e.payload.id)
      },
      summary: (e) => (e.payload.reason === 'cancelled' ? `取消行程：${entryOf(e.payload).title}` : null),
      icon: 'calendar',
      undo: (ctx, e) => void ctx.emit('calendar_entry_added', { entry: entryOf(e.payload) }),
      canUndo: (ctx, e) => e.payload.reason === 'cancelled' && !entriesOf(ctx).some((x) => x.id === e.payload.id),
    },
    /** { id, title, start }：提醒（tick 發出，引擎判定，不能撤銷） */
    calendar_reminded: {
      reduce(state, e) {
        const st = slice(state)
        st.entries = st.entries.map((x) => (x.id === e.payload.id ? { ...x, reminded: true } : x))
      },
      summary: (e, ctx) => `提醒：${String(e.payload.title)}（${formatWorldTime(ctx.world.calendar, Number(e.payload.start))}）`,
      icon: 'bell',
    },
    /** { id }：時間過了項目的結束時間，從清單移除（不進「本輪狀態變化」） */
    calendar_entry_ended(state, e) {
      const st = slice(state)
      st.entries = st.entries.filter((x) => x.id !== e.payload.id)
    },
  },
  commands: [
    {
      type: 'add_calendar_entry',
      tier: 2,
      description: '把之後某個時間要做的事記進行事曆（約定、預約、排班）',
      params: {
        title: '要做的事，含和誰、做什麼（例：和小魚在車站見面）',
        day: '第幾天（照「日期與行程」的日期對照）',
        time: '開始時間 HH:MM（24 小時制）',
        minutes: `預計多久（分鐘，可省略，預設 ${DEFAULT_ENTRY_MINUTES}）`,
        location: '地點 id 或名稱（可省略）',
        remind: `提前幾分鐘提醒（可省略，預設 ${DEFAULT_REMIND_MINUTES}）`,
      },
      validate(ctx, cmd) {
        const r = normalize(ctx, cmd.params)
        if (!r.ok) return { ok: false, severity: 'reject', reason: r.reason }
        if (entriesOf(ctx).some((e) => sameEntry(e, r.params))) return { ok: false, severity: 'reject', reason: '行事曆上已經有這個行程' }
        // 換成正規的參數（開始時間換算成遊戲時間）再執行
        return JSON.stringify(cmd.params) === JSON.stringify(r.params) ? { ok: true } : { ok: false, severity: 'clamp', reason: '換算日期與時間', fixed: { ...cmd, params: { ...r.params } } }
      },
      resolve(ctx, cmd, out) {
        const p = cmd.params as unknown as EntryParams
        const remindAt = p.start - p.remind
        const entry: CalendarEntry = {
          id: `cal${ctx.state.nextSeq}`,
          title: p.title,
          start: p.start,
          end: p.start + p.minutes,
          remindAt,
          // 提醒的時間已經到了（例：約在半小時內）就不再提醒
          reminded: remindAt <= ctx.state.time,
          ...(p.location ? { location: p.location } : {}),
        }
        ctx.emit('calendar_entry_added', { entry })
        out.facts.push(addedText(ctx, entry))
      },
    },
    {
      type: 'cancel_calendar_entry',
      tier: 2,
      description: '約定取消時，從行事曆移除（改期：取消後再加一筆）',
      params: { id: '行程的 id（見「日期與行程」）', title: '或寫行程的名稱' },
      validate: (ctx, cmd) => (findEntry(ctx, cmd.params) ? { ok: true } : { ok: false, severity: 'reject', reason: '行事曆上沒有這個行程' }),
      resolve(ctx, cmd, out) {
        const e = findEntry(ctx, cmd.params)!
        ctx.emit('calendar_entry_removed', { id: e.id, entry: e, reason: 'cancelled' })
        out.facts.push(`取消行程：${e.title}`)
      },
    },
  ],
  ticks: [
    {
      id: 'calendar.remind',
      interval: 'on_time_advance',
      run(ctx, sp, out) {
        for (const e of [...entriesOf(ctx)]) {
          if (!e.reminded && e.remindAt <= sp.to) {
            ctx.emit('calendar_reminded', { id: e.id, title: e.title, start: e.start })
            out.hooks.push(reminderHook(ctx, e, sp.to))
          }
          if (e.end <= sp.to) ctx.emit('calendar_entry_ended', { id: e.id })
        }
      },
    },
  ],
  prompt: [
    {
      id: 'calendar.upcoming',
      title: '行程',
      placement: 'state',
      order: 30,
      render(ctx) {
        const now = ctx.state.time
        const list = entriesOf(ctx).filter((e) => e.end > now && e.start < now + NARRATION_WINDOW)
        if (!list.length) return null
        return list
          .map((e) => {
            const where = e.location ? `，${placeName(ctx, e.location)}` : ''
            if (e.start <= now) return `- 進行中：${range(ctx, e)} ${e.title}（${clock(e.end)} 結束${where}）`
            return `- ${dayWord(ctx, e.start)} ${range(ctx, e)} ${e.title}（還有 ${span(e.start - now)}${where}）`
          })
          .join('\n')
      },
    },
    {
      id: 'calendar.lookup',
      title: '日期與行程',
      tasks: ['intent', 'extraction'],
      placement: 'state',
      order: 40,
      render(ctx) {
        const cal = ctx.world.calendar
        const now = ctx.state.time
        const d = calendarDate(cal, now)
        const today = `今天是第 ${d.dayNumber} 天${d.weekdayName || d.label ? `（${[d.weekdayName, d.label].filter(Boolean).join('，')}）` : ''}，現在 ${d.clock}。`
        const days: string[] = []
        const n = hasDates(cal) || weekdayNames(cal).length ? LOOKUP_DAYS : 2
        for (let i = 1; i <= n; i++) {
          const x = calendarDate(cal, now + i * MINUTES_PER_DAY)
          const word = i === 1 ? '明天＝' : i === 2 ? '後天＝' : ''
          const tag = [x.weekdayName, x.short].filter(Boolean).join(' ')
          days.push(`${word}第 ${x.dayNumber} 天${tag ? `（${tag}）` : ''}`)
        }
        const lines = [today, `日期對照：${days.join('；')}`]
        const list = entriesOf(ctx)
        if (list.length) {
          lines.push('已排入的行程（不要重複加入；取消時用 id）：')
          for (const e of list.slice(0, 20)) lines.push(`- ${e.id}：${formatDay(cal, e.start)} ${range(ctx, e)} ${e.title}`)
        }
        return lines.join('\n')
      },
    },
  ],
  extraction: [
    {
      id: 'calendar',
      text: '正文裡約好了之後某個時間要做的事（例：「週五晚上八點在車站見」），用 add_calendar_entry 記下，day 照「日期與行程」的日期對照；約定取消或改期時用 cancel_calendar_entry（改期再加一筆新的）。已經排入的行程不要重複加入',
    },
  ],
  status: [
    {
      id: 'calendar',
      title: '行事曆',
      icon: 'calendar',
      order: 150,
      render(ctx) {
        const cal = ctx.world.calendar
        const now = ctx.state.time
        const items: { label?: string; text?: string; hint?: string }[] = []
        const d = calendarDate(cal, now)
        if (d.label) items.push({ label: '今天', text: d.weekdayName && !d.label.includes(d.weekdayName) ? `${d.label} ${d.weekdayName}` : d.label })
        const list = entriesOf(ctx)
        const clash = overlapping(list)
        for (const e of list.filter((x) => x.end > now && x.start < now + STATUS_WINDOW).slice(0, STATUS_MAX)) {
          items.push({
            label: e.start <= now ? '進行中' : `${dayWord(ctx, e.start)} ${clock(e.start)}`,
            text: `${e.title}${clash.has(e.id) ? '（時間衝突）' : ''}`,
            hint: `${formatDay(cal, e.start)} ${range(ctx, e)}${e.location ? `・${placeName(ctx, e.location)}` : ''}`,
          })
        }
        return items.length ? items : null
      },
    },
  ],
  queries: {
    /** 某個時間（預設現在）的日期與星期 */
    date: (ctx, t) => calendarDate(ctx.world.calendar, typeof t === 'number' ? t : ctx.state.time),
    /** 所有還沒結束的項目（複本） */
    entries: (ctx) => structuredClone(entriesOf(ctx)),
    /** 現在到 within 分鐘之內開始、還沒結束的項目（預設一天） */
    upcoming: (ctx, within) => {
      const now = ctx.state.time
      const w = typeof within === 'number' ? within : MINUTES_PER_DAY
      return structuredClone(entriesOf(ctx).filter((e) => e.end > now && e.start <= now + w))
    },
    /** 時間重疊的項目 id（06 章 §7.3：介面標示衝突） */
    conflicts: (ctx) => [...overlapping(entriesOf(ctx))],
  },
}
