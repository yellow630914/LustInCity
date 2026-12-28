// core.calendar：日期與星期、行事曆（01 章 §3.1、§3.3；06 章 §7；11 章「行事曆」App）。
//
// - 日期與星期：由遊戲時間與世界包的曆法推導（world/calendar.ts），不存進狀態（INV-18）。換一套世界觀只換曆法資料。
// - 行事曆項目：正文裡的約定由萃取（或意圖解析）以 add_calendar_entry（L2）記下；取消用 cancel_calendar_entry。
//   AI 提出的變化可以撤銷（AI 可能誤判）。
// - 到時提醒：時間推進到「開始前 remind 分鐘」時由 tick 提醒一次（引擎判定，不能撤銷），提醒進「本輪狀態變化」與判定摘要的劇情鉤子；
//   項目結束後從清單移除（歷史在事件日誌）。
// - 有沒有赴約由正文決定；缺席的後果（合約時數、帳單逾期）由排入項目的模組自己處理：模組用後續指令（ctx.dispatch）
//   送 add_calendar_entry（項目記下 owner、ref），再訂閱 calendar_entry_ended 判定（ADR 0006、0012）。
// - 例行的行程（routine；ADR 0049 §2）：只有模組能排，例：每週固定的課。不提醒、不產生鉤子（不然每一次都會讓安靜的一輪改寫正文），
//   模組排入與取消都不進本輪變化、不寫判定結果；狀態欄逐筆只列今天與明天的，之後到一週內的收成一行。其他（給 AI 的行程、衝突、結束的事件）和一般的一樣。
// - 敘事為核心（P9）：項目只留介面與規則用得到的欄位（標題、時間、地點、提醒）；和誰、為什麼寫在標題裡，交給 AI。

import type { GameModule, GameTime, LocationDef, ModuleContext, Notice, PanelRow, PanelSection } from '../../kernel'
import { calendarDate, dayNumberOf, dayStart, echo, formatDay, formatDuration, formatMemoryTime, formatWorldTime, GAME_TIME_MAX, hasDates, isGameTime, MINUTES_PER_DAY, parseClock, parseDayRef, spokenToday, weekdayNames } from '../../kernel'

/** 舊的匯入路徑（時刻的解析搬到 world/calendar.ts，萃取的時間同步也用） */
export { parseClock }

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
  /** 排入它的模組 id（模組用後續指令排入時才有；ADR 0006、0012）。缺席的後果由它判定（訂閱 calendar_entry_ended） */
  owner?: string
  /** 模組自己的鍵（例：班表的 id），和 owner 一起出現在提醒與結束的事件裡 */
  ref?: string
  /** 例行的行程：不提醒（一加入就算提醒過），安靜地加入與取消。只有模組排入的才會有 */
  routine?: true
}

export interface CalendarState {
  /** 還沒結束的項目，依開始時間排序 */
  entries: CalendarEntry[]
}

export const DEFAULT_ENTRY_MINUTES = 60
export const DEFAULT_REMIND_MINUTES = 30
/**
 * 一個項目多長、提前多久提醒、標題寫多短：寫在 add_calendar_entry 的參數說明（提示詞），程式不設故事上的上限（ADR 0021）。
 * 程式只做結構檢查：長度至少 1 分鐘（結束晚於開始）、提醒不晚於開始（不是負的）、開始與結束都在遊戲能記錄的時間之內
 */
export const ENTRY_MINUTES_HINT = `預計多久（分鐘，可省略，預設 ${DEFAULT_ENTRY_MINUTES}，一般在 5 分鐘到 7 天之間）`
export const REMIND_MINUTES_HINT = `提前幾分鐘提醒（可省略，預設 ${DEFAULT_REMIND_MINUTES}，一般不超過一天）`
/** 標題的長度安全網：只擋失控的超長輸出；要寫短寫在參數說明（ADR 0021） */
export const TITLE_MAX = 100
/** 給正文的行程：多久之內開始的 */
export const NARRATION_WINDOW = 2 * MINUTES_PER_DAY
/** 記憶檢索的回想線索：24 小時內開始或進行中的行程標題（ADR 0010） */
export const RECALL_WINDOW = MINUTES_PER_DAY
/** 行事曆面板：今天起幾天 */
export const PANEL_DAYS = 14
/** 通知：開始前多久 */
export const NOTICE_MINUTES = 120
/** 給意圖解析與萃取的日期對照：往後幾天 */
export const LOOKUP_DAYS = 14
/** 狀態欄：幾天之內、最多幾筆 */
export const STATUS_WINDOW = 7 * MINUTES_PER_DAY
export const STATUS_MAX = 5
/** 狀態欄：後天起到一週內的例行行程收成一行，最多寫幾筆（其他的寫還有幾筆） */
export const STATUS_ROUTINE_MAX = 6

const slice = (state: { modules: Record<string, unknown> }) => state.modules[CALENDAR_ID] as CalendarState
const entriesOf = (ctx: ModuleContext) => ctx.slice<CalendarState>(CALENDAR_ID)?.entries ?? []
const entryOf = (p: Record<string, unknown>) => p.entry as CalendarEntry
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
/** 以字元計的截斷（不會切壞代理對） */
const clipChars = (t: string, n: number) => ([...t].length > n ? [...t].slice(0, n).join('') : t)
const pad = (n: number) => String(n).padStart(2, '0')
const clock = (t: GameTime) => `${pad(Math.floor((t % MINUTES_PER_DAY) / 60))}:${pad(t % 60)}`

/** 「25 分鐘」「3 小時 20 分鐘」「1 天 10 小時 50 分鐘」 */
const span = formatDuration

/** 「今天」「明天」「後天」，其餘用「第 N 天（週五）」 */
function dayWord(ctx: ModuleContext, t: GameTime): string {
  const diff = dayNumberOf(t) - dayNumberOf(ctx.state.time)
  return diff === 0 ? '今天' : diff === 1 ? '明天' : diff === 2 ? '後天' : formatDay(ctx.world.calendar, t)
}

const placeName = (ctx: ModuleContext, ref?: string) => (ref ? (ctx.query<LocationDef>('core.space.find', ref)?.name ?? ref) : '')

/** 「第 5 天（週五）20:00 和小魚在車站見面」：事件摘要與判定事實共用（撤銷時連帶從紀要移除） */
const addedText = (ctx: ModuleContext, e: Pick<CalendarEntry, 'start' | 'title'>) => `行事曆：${formatMemoryTime(ctx.world.calendar, e.start)} ${e.title}`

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
  /** 模組用後續指令排入時的鍵（AI 送的指令不讀它） */
  ref?: string
  /** 模組用後續指令排入的例行行程（AI 送的指令不讀它） */
  routine?: true
}

/** day 參數 → 第幾天（第 N 天、數字、日期、今天／明天／後天、星期名稱）：共用 world/calendar 的 parseDayRef */
const parseDay = (ctx: ModuleContext, v: unknown, minuteOfDay: number) => parseDayRef(ctx.world.calendar, v, ctx.state.time, minuteOfDay)

/** by：送出指令的模組（後續指令才有）；只有模組排入的項目讀 ref、routine */
function normalize(ctx: ModuleContext, p: Record<string, unknown>, by?: string): { ok: true; params: EntryParams } | { ok: false; reason: string } {
  const raw = str(p.title)
  if (!raw) return { ok: false, reason: '缺少要做的事' }
  const title = clipChars(raw, TITLE_MAX)
  let start: number
  if (typeof p.start === 'number' && Number.isFinite(p.start)) start = Math.round(p.start)
  else {
    const minute = parseClock(p.time)
    if (minute === undefined) return { ok: false, reason: `看不懂開始時間「${echo(p.time)}」` }
    const when = p.day ?? p.date
    // 沒寫日期：下一個這個時刻（今天還沒過就是今天，否則明天）
    const today = dayNumberOf(ctx.state.time)
    const day = str(when) ? parseDay(ctx, when, minute) : dayStart(today) + minute >= ctx.state.time ? today : today + 1
    if (day === undefined) return { ok: false, reason: `看不懂日期「${echo(when)}」` }
    start = dayStart(day) + minute
  }
  // 結構檢查：開始時間要是遊戲能記錄的時間（BND-1）
  if (!isGameTime(start)) return { ok: false, reason: '開始時間超出遊戲能記錄的範圍' }
  if (start < ctx.state.time) return { ok: false, reason: `${formatWorldTime(ctx.world.calendar, start)} 已經過了` }
  const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.round(Number(v)) : d)
  // 值域（結構）：長度至少 1 分鐘（結束晚於開始）、結束不溢位；提醒不是負的（不晚於開始）、分鐘數不超過 GAME_TIME_MAX。多長、提前多久是提示詞的事（ADR 0021）
  const minutes = Math.max(1, num(p.minutes, DEFAULT_ENTRY_MINUTES))
  if (!isGameTime(start + minutes)) return { ok: false, reason: '結束時間超出遊戲能記錄的範圍' }
  const ref = str(p.location)
  const loc = ref ? (ctx.query<LocationDef>('core.space.find', ref)?.id ?? ref) : ''
  return {
    ok: true,
    params: {
      title,
      start,
      minutes,
      remind: clamp(num(p.remind, DEFAULT_REMIND_MINUTES), 0, GAME_TIME_MAX),
      ...(loc ? { location: loc } : {}),
      ...(by && str(p.ref) ? { ref: str(p.ref) } : {}),
      ...(by && p.routine === true ? { routine: true as const } : {}),
    },
  }
}

/** 同一個開始時間、同一件事（名稱相同或互相包含）：02 章 §2.2 原則五，同一個約定不建立兩次 */
const sameEntry = (e: CalendarEntry, p: EntryParams) => e.start === p.start && (e.title === p.title || e.title.includes(p.title) || p.title.includes(e.title))
/**
 * 已經排過了嗎。例行的行程只和同一個模組、同一個鍵的比：模組靠它結束的事件記事（例：應到），
 * 不能因為 AI 先記了一筆名稱差不多的就排不進來
 */
const alreadyIn = (ctx: ModuleContext, p: EntryParams, by?: string) =>
  entriesOf(ctx).some((e) => (p.routine ? e.routine === true && e.owner === by && e.ref === p.ref && e.start === p.start : sameEntry(e, p)))

function findEntry(ctx: ModuleContext, p: Record<string, unknown>): CalendarEntry | undefined {
  const list = entriesOf(ctx)
  const id = str(p.id)
  const title = str(p.title)
  return (id ? list.find((e) => e.id === id) : undefined) ?? (title ? (list.find((e) => e.title === title) ?? list.find((e) => e.title.includes(title) || title.includes(e.title))) : undefined)
}

/** 提醒與結束的事件帶上排入它的模組與鍵（模組排入的才有） */
const ownerOf = (e: CalendarEntry) => ({ ...(e.owner ? { owner: e.owner } : {}), ...(e.ref ? { ref: e.ref } : {}) })

// ---- 提醒 ----

/** 提醒的那一句：只說約了什麼，給 AI 的和玩家看的一樣 */
function reminderText(ctx: ModuleContext, e: CalendarEntry, now: GameTime): string {
  const when = `${formatWorldTime(ctx.world.calendar, e.start)} ${e.title}${e.location ? `（${placeName(ctx, e.location)}）` : ''}`
  if (e.start > now) return `行事曆提醒：${when}，還有 ${span(e.start - now)}`
  if (e.end > now) return `行程已經開始：${when}`
  return `這段時間裡排了行程：${formatDay(ctx.world.calendar, e.start)} ${range(ctx, e)} ${e.title}`
}

// ---- 面板與通知（工單 M9-phone §2、§3） ----

const dayTitle = (ctx: ModuleContext, day: number) => {
  const t = dayStart(day)
  const word = dayWord(ctx, t)
  const full = formatDay(ctx.world.calendar, t)
  return word === full ? full : `${word}・${full}`
}

/** 今天起十四天，一天一節、一列一項；跨日的算在開始那一天，已經開始的算今天。一定至少一節（群組的標題一直打得開） */
function agendaSections(ctx: ModuleContext): PanelSection[] {
  const now = ctx.state.time
  const today = dayNumberOf(now)
  const list = entriesOf(ctx)
  const clash = overlapping(list)
  const days = new Map<number, PanelRow[]>()
  for (const e of list) {
    const day = Math.max(dayNumberOf(e.start), today)
    if (e.end <= now || day >= today + PANEL_DAYS) continue
    // 一下子就結束的（例：帳單扣款）只寫開始的時刻
    const time = e.end - e.start <= 1 ? clock(e.start) : range(ctx, e)
    const row: PanelRow = {
      id: e.id,
      name: e.title,
      label: e.start <= now ? `進行中 ${time}` : time,
      text: e.title,
      ...(e.location ? { sub: placeName(ctx, e.location) } : {}),
      ...(clash.has(e.id) ? { tags: ['時間衝突'], emphasis: 'warn' as const } : {}),
      // 模組排的（帳單、上班、課）與例行的不能從這裡取消
      ...(e.owner || e.routine ? {} : { buttons: [{ label: '取消', command: 'cancel_calendar_entry', params: { id: e.id } }] }),
    }
    days.set(day, [...(days.get(day) ?? []), row])
  }
  if (!days.size) return [{ id: 'empty', rows: [{ id: 'empty', text: '這兩週沒有排事情', muted: true }] }]
  return [...days].sort((a, b) => a[0] - b[0]).map(([day, rows]) => ({ id: `day${day}`, title: dayTitle(ctx, day), rows }))
}

/** 兩小時內開始、不是例行的 */
function entryNotices(ctx: ModuleContext): Notice[] {
  const now = ctx.state.time
  return entriesOf(ctx)
    .filter((e) => !e.routine && e.start > now && e.start - now <= NOTICE_MINUTES)
    .map((e) => ({
      id: `cal:${e.id}:${e.start}`,
      app: 'calendar.list',
      title: e.title,
      text: `${clock(e.start)}${e.location ? `・${placeName(ctx, e.location)}` : ''}`,
      at: e.start - NOTICE_MINUTES,
    }))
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
      summary: (e, ctx) => (entryOf(e.payload).routine ? null : addedText(ctx, entryOf(e.payload))),
      icon: 'calendar',
      undo: (ctx, e) => void ctx.emit('calendar_entry_removed', { id: entryOf(e.payload).id, entry: entryOf(e.payload), reason: 'undo' }),
      canUndo: (ctx, e) => entriesOf(ctx).some((x) => x.id === entryOf(e.payload).id),
    },
    /** { id, entry, reason: 'cancelled' | 'undo', quiet? }：取消或撤銷。quiet：模組取消自己排的例行行程（玩家或正文取消的照樣列出來，可以撤銷） */
    calendar_entry_removed: {
      reduce(state, e) {
        const st = slice(state)
        st.entries = st.entries.filter((x) => x.id !== e.payload.id)
      },
      summary: (e) => (e.payload.reason === 'cancelled' && !e.payload.quiet ? `取消行程：${entryOf(e.payload).title}` : null),
      icon: 'calendar',
      undo: (ctx, e) => void ctx.emit('calendar_entry_added', { entry: entryOf(e.payload) }),
      canUndo: (ctx, e) => e.payload.reason === 'cancelled' && !entriesOf(ctx).some((x) => x.id === e.payload.id),
    },
    /** { id, title, start, owner?, ref? }：提醒（tick 發出，引擎判定，不能撤銷） */
    calendar_reminded: {
      reduce(state, e) {
        const st = slice(state)
        st.entries = st.entries.map((x) => (x.id === e.payload.id ? { ...x, reminded: true } : x))
      },
      summary: (e, ctx) => `提醒：${String(e.payload.title)}（${formatMemoryTime(ctx.world.calendar, Number(e.payload.start))}）`,
      icon: 'bell',
    },
    /** { id, owner?, ref? }：時間過了項目的結束時間，從清單移除（不進「本輪狀態變化」）。排入它的模組訂閱這個事件判定缺席 */
    calendar_entry_ended(state, e) {
      const st = slice(state)
      st.entries = st.entries.filter((x) => x.id !== e.payload.id)
    },
  },
  commands: [
    {
      type: 'add_calendar_entry',
      tier: 2,
      label: '記進行事曆',
      description: '把之後某個時間要做的事記進行事曆（約定、預約、排班）',
      params: {
        title: '要做的事，一句簡短的話，含和誰、做什麼（例：和小魚在車站見面）',
        day: '第幾天（照「日期與行程」的日期對照）',
        time: '開始時間 HH:MM（24 小時制）',
        minutes: ENTRY_MINUTES_HINT,
        location: '地點 id 或名稱（可省略）',
        remind: REMIND_MINUTES_HINT,
      },
      validate(ctx, cmd) {
        const r = normalize(ctx, cmd.params, cmd.by)
        if (!r.ok) return { ok: false, severity: 'reject', reason: r.reason }
        if (alreadyIn(ctx, r.params, cmd.by)) return { ok: false, severity: 'reject', reason: '行事曆上已經有這個行程' }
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
          // 提醒的時間已經到了（例：約在半小時內）就不再提醒；例行的行程不提醒
          reminded: p.routine === true || remindAt <= ctx.state.time,
          ...(p.location ? { location: p.location } : {}),
          // 模組用後續指令排入的（ADR 0012）：記下是誰排的，提醒與結束時它認得出來
          ...(cmd.by ? { owner: cmd.by } : {}),
          ...(cmd.by && p.ref ? { ref: p.ref } : {}),
          ...(cmd.by && p.routine ? { routine: true as const } : {}),
        }
        ctx.emit('calendar_entry_added', { entry })
        if (!entry.routine) out.facts.push(addedText(ctx, entry))
      },
    },
    {
      type: 'cancel_calendar_entry',
      tier: 2,
      // ui：行事曆面板的「取消」（M9-phone）
      sources: ['ui', 'intent', 'extraction', 'system', 'director'],
      label: '取消行程',
      description: '約定取消時，從行事曆移除（改期：取消後再加一筆）',
      params: { id: '行程的 id（見「日期與行程」）', title: '或寫行程的名稱' },
      validate: (ctx, cmd) => (findEntry(ctx, cmd.params) ? { ok: true } : { ok: false, severity: 'reject', reason: '行事曆上沒有這個行程' }),
      resolve(ctx, cmd, out) {
        const e = findEntry(ctx, cmd.params)!
        const quiet = !!e.routine && !!cmd.by && cmd.by === e.owner
        ctx.emit('calendar_entry_removed', { id: e.id, entry: e, reason: 'cancelled', ...(quiet ? { quiet } : {}) })
        if (!quiet) out.facts.push(`取消行程：${e.title}`)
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
            ctx.emit('calendar_reminded', { id: e.id, title: e.title, start: e.start, ...ownerOf(e) })
            const text = reminderText(ctx, e, sp.to)
            out.hooks.push({ ai: text, player: text })
          }
          if (e.end <= sp.to) ctx.emit('calendar_entry_ended', { id: e.id, ...ownerOf(e) })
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
        // 天亮前說的「明天」是等一下的白天（parseDayRef 照同一個算法）
        const night = spokenToday(now) < d.dayNumber
        const today = `今天是第 ${d.dayNumber} 天${d.weekdayName || d.label ? `（${[d.weekdayName, d.label].filter(Boolean).join('，')}）` : ''}，現在 ${d.clock}${night ? '，天還沒亮，玩家說的「明天」是天亮以後的今天' : ''}。`
        const days: string[] = []
        const n = hasDates(cal) || weekdayNames(cal).length ? LOOKUP_DAYS : 2
        for (let i = night ? 0 : 1; i <= n; i++) {
          const x = calendarDate(cal, now + i * MINUTES_PER_DAY)
          const word = ['', '明天＝', '後天＝'][x.dayNumber - spokenToday(now)] ?? ''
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
  memory: [
    {
      // 快到的與進行中的行程標題加進回想線索：和這件事相關的舊紀要（約定的經過、對方）因此會被想起（ADR 0010）
      id: 'schedule',
      query(ctx) {
        const now = ctx.state.time
        const focus = entriesOf(ctx)
          .filter((e) => e.end > now && e.start < now + RECALL_WINDOW)
          .map((e) => e.title)
        return focus.length ? { focus } : null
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
      panel: 'calendar.list',
      render(ctx) {
        const cal = ctx.world.calendar
        const now = ctx.state.time
        const items: { label?: string; text?: string; hint?: string }[] = []
        const d = calendarDate(cal, now)
        if (d.label) items.push({ label: '今天', text: d.weekdayName && !d.label.includes(d.weekdayName) ? `${d.label} ${d.weekdayName}` : d.label })
        const list = entriesOf(ctx)
        const clash = overlapping(list)
        // 例行的只列今天與明天的，不把真正的約定擠掉
        const soon = (x: CalendarEntry) => (x.routine ? dayNumberOf(x.start) <= dayNumberOf(now) + 1 : x.start < now + STATUS_WINDOW)
        for (const e of list.filter((x) => x.end > now && soon(x)).slice(0, STATUS_MAX)) {
          items.push({
            label: e.start <= now ? '進行中' : `${dayWord(ctx, e.start)} ${clock(e.start)}`,
            text: `${e.title}${clash.has(e.id) ? '（時間衝突）' : ''}`,
            hint: `${formatDay(cal, e.start)} ${range(ctx, e)}${e.location ? `・${placeName(ctx, e.location)}` : ''}`,
          })
        }
        // 後天起到一週內的例行行程（例：這週其他的課）：收成一行，免得逐筆列就佔滿版面
        const later = list.filter((x) => x.routine && !soon(x) && x.start < now + STATUS_WINDOW)
        if (later.length) {
          const line = (e: CalendarEntry) => `${calendarDate(cal, e.start).weekdayName || dayWord(ctx, e.start)} ${clock(e.start)} ${e.title}${clash.has(e.id) ? '（時間衝突）' : ''}`
          const rest = later.length - STATUS_ROUTINE_MAX
          items.push({
            label: '一週內還有',
            text: `${later.slice(0, STATUS_ROUTINE_MAX).map(line).join('、')}${rest > 0 ? `……另外 ${rest} 筆` : ''}`,
            hint: later.map((e) => `${formatDay(cal, e.start)} ${range(ctx, e)} ${e.title}`).join('；'),
          })
        }
        return items.length ? items : null
      },
    },
  ],
  panels: [{ id: 'calendar.list', title: '行事曆', icon: 'calendar', order: 150, render: (ctx) => agendaSections(ctx) }],
  contributes: {
    notices: (ctx) => entryNotices(ctx),
    /** 照常過的時候停在約好的事之前（管線收集）：提醒的那時。例行的、一下子就過去的（例：帳單扣款）不算 */
    routineDates: (ctx) => entriesOf(ctx).flatMap((e) => (e.routine || e.end - e.start <= 1 ? [] : [{ start: e.start, end: e.end, at: e.remindAt, label: e.title, place: e.location }])),
  },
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
