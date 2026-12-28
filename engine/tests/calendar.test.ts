// M1-calendar：曆法（world/calendar.ts）與核心模組 core.calendar（01 章 §3.1、§3.3；06 章 §7；ADR 0006；INV-18、INV-19）。
// 魔都迷途的世界包還沒有曆法（工單 M1-calendar-data），這裡用 testSession 的 world 選項換上曆法。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import type { Command } from '../src/core/types'
import type { GameModule } from '../src/kernel/types'
import { CALENDAR_ID, type CalendarState } from '../src/modules/core'
import { parseClock } from '../src/modules/core/calendar'
import { turnChanges, undoChange } from '../src/pipeline/changes'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { resolveCommands } from '../src/pipeline/resolve'
import { regenerateTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import { calendarDate, findDay, formatWorldTime, periodIndex } from '../src/world/calendar'
import { loadWorld } from '../src/world/load'
import type { CalendarDef, World } from '../src/world/types'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const DAY = 24 * 60
const at = (day: number, hh: number, mm = 0) => (day - 1) * DAY + hh * 60 + mm
const GREG: CalendarDef = { system: 'gregorian', start: '2025-09-01' }
/** 自訂曆法：一年三個月、一週五天 */
const FANTASY: CalendarDef = {
  system: 'custom',
  start: '1024-2-29',
  months: [
    { name: '霜月', days: 30 },
    { name: '花月', days: 30 },
    { name: '炎月', days: 31 },
  ],
  weekdays: ['土曜', '水曜', '火曜', '風曜', '光曜'],
  startWeekday: 2,
}
const withCal = (cal?: CalendarDef) => (w: World): World => {
  const { calendar: _c, ...rest } = w
  return cal ? { ...rest, calendar: cal } : rest
}
const entries = (s: Session) => (s.state.modules[CALENDAR_ID] as CalendarState).entries
const ex = (commands: object[] = [], facts: string[] = []) => JSON.stringify({ narrativeLine: '約好了', characters: [], facts, commands })
const ADD = (params: Record<string, unknown>) => ({ type: 'add_calendar_entry', params })
const WAIT = (m: number) => JSON.stringify({ commands: [{ type: 'wait', params: { minutes: m, activity: '發呆' } }] })
const NAR = '你看了一眼手機上的時間。'.repeat(4)
const cmd = (type: string, params: Record<string, unknown>, source: Command['source'] = 'extraction'): Command => ({ id: `${type}-${source}`, type, params, source, tier: 2 })

/** 開局第 1 天 09:00（週一 2025-09-01） */
/** cal：null 表示沒有曆法 */
function calSession(replies: Parameters<typeof testSession>[0] = {}, cal: CalendarDef | null = GREG, modules: GameModule[] = []) {
  return testSession({ intent: '{"commands":[]}', narration: NAR, extraction: '{}', ...replies }, modules, { world: withCal(cal ?? undefined) })
}

describe('曆法（world/calendar.ts，INV-18）', () => {
  it('公曆：第 1 天 2025-09-01 週一；跨月、跨年、閏年', () => {
    expect(calendarDate(GREG, at(1, 9))).toMatchObject({ dayNumber: 1, clock: '09:00', year: 2025, month: 9, day: 1, weekday: 0, weekdayName: '週一', label: '2025 年 9 月 1 日', short: '9/1' })
    expect(formatWorldTime(GREG, at(12, 21, 40))).toBe('第 12 天（週五）21:40') // 03 章 §5.1 的寫法
    expect(calendarDate(GREG, at(122, 0))).toMatchObject({ year: 2025, month: 12, day: 31, weekdayName: '週三' })
    expect(calendarDate(GREG, at(123, 0))).toMatchObject({ year: 2026, month: 1, day: 1, weekdayName: '週四' })
    expect(calendarDate(GREG, at(912, 0))).toMatchObject({ year: 2028, month: 2, day: 29, weekdayName: '週二' })
    expect(calendarDate(GREG, at(913, 0))).toMatchObject({ year: 2028, month: 3, day: 1 })
    // 星期與月份名稱、日期寫法可以換
    const named: CalendarDef = { ...GREG, weekdays: ['月', '火', '水', '木', '金', '土', '日'], format: '{month}月{day}日（{weekday}）' }
    expect(calendarDate(named, at(12, 0))).toMatchObject({ weekdayName: '金', label: '9月12日（金）' })
  })

  it('自訂曆法：固定天數的月份、任意長度的星期', () => {
    const d1 = calendarDate(FANTASY, at(1, 8))
    expect(d1).toMatchObject({ year: 1024, month: 2, monthName: '花月', day: 29, weekdayName: '火曜', label: '1024 年 花月 29 日' })
    expect(calendarDate(FANTASY, at(3, 8))).toMatchObject({ month: 3, monthName: '炎月', day: 1, weekdayName: '光曜' })
    expect(calendarDate(FANTASY, at(4, 8))).toMatchObject({ weekdayName: '土曜' }) // 五天一週
    expect(calendarDate(FANTASY, at(34, 8))).toMatchObject({ year: 1025, month: 1, monthName: '霜月', day: 1 }) // 一年 91 天
    expect(formatWorldTime(FANTASY, at(2, 7, 5))).toBe('第 2 天（風曜）07:05')
  })

  it('沒有曆法：只用「第 N 天」；週 7 天、月 30 天', () => {
    expect(calendarDate(undefined, at(3, 9))).toEqual({ dayNumber: 3, clock: '09:00' })
    expect(formatWorldTime(undefined, at(3, 9))).toBe('第 3 天 09:00')
    expect(periodIndex(undefined, at(7, 23), 'week')).toBe(0)
    expect(periodIndex(undefined, at(8, 0), 'week')).toBe(1)
    expect(periodIndex(undefined, at(30, 23), 'month')).toBe(0)
    expect(periodIndex(undefined, at(31, 0), 'month')).toBe(1)
  })

  it('週與月的界線：公曆的週從週一開始、月照日曆；自訂曆法照它的星期與月份', () => {
    // 第 7 天是週日、第 8 天是週一
    expect(periodIndex(GREG, at(8, 0), 'week') - periodIndex(GREG, at(7, 23, 59), 'week')).toBe(1)
    expect(periodIndex(GREG, at(7, 0), 'week')).toBe(periodIndex(GREG, at(1, 0), 'week'))
    // 9/30 → 10/1
    expect(periodIndex(GREG, at(31, 0), 'month') - periodIndex(GREG, at(30, 23), 'month')).toBe(1)
    expect(periodIndex(FANTASY, at(3, 0), 'month') - periodIndex(FANTASY, at(2, 0), 'month')).toBe(1)
    expect(periodIndex(FANTASY, at(4, 0), 'week') - periodIndex(FANTASY, at(3, 0), 'week')).toBe(1)
  })

  it('findDay：第 N 天、完整日期、月/日、月份名稱；沒寫年份取最近的未來', () => {
    expect(findDay(GREG, '第 14 天', 3)).toBe(14)
    expect(findDay(GREG, '2025-09-12', 3)).toBe(12)
    expect(findDay(GREG, '2025年9月12日', 3)).toBe(12)
    expect(findDay(GREG, '9/12', 3)).toBe(12)
    expect(findDay(GREG, '9 月 12 日', 3)).toBe(12)
    expect(findDay(GREG, '9/2', 3)).toBe(367) // 已經過了：明年
    expect(findDay(GREG, '2/30', 3)).toBeUndefined()
    expect(findDay(FANTASY, '炎月 3 日', 1)).toBe(5)
    expect(findDay(undefined, '9/12', 1)).toBeUndefined()
  })

  it('世界包：曆法跟著 base 包；不合格的曆法略過並回報問題（世界照樣能玩）', () => {
    const base = (calendar: unknown) => ({ format: 'lic-world', kind: 'base', meta: { id: 'x', name: 'x' }, locations: [{ id: 'a', name: 'A' }], calendar })
    expect(loadWorld([base(GREG)]).world.calendar).toEqual(GREG)
    expect(loadWorld([base(FANTASY)]).world.calendar).toEqual(FANTASY)
    for (const bad of [{ system: 'gregorian', start: '2025-02-30' }, { system: 'custom', start: '1-1-1' }, { system: 'gregorian', start: '昨天' }, { system: 'gregorian', start: '2025-09-01', weekdays: ['一', '二'] }]) {
      const { world, problems } = loadWorld([base(bad)])
      expect(world.calendar).toBeUndefined()
      expect(problems.some((p) => p.where.endsWith('calendar')), JSON.stringify(bad)).toBe(true)
    }
    // addon 的曆法不覆蓋 base 的
    const addon = { format: 'lic-world', kind: 'addon', meta: { id: 'y', name: 'y' }, calendar: FANTASY }
    expect(loadWorld([base(GREG), addon]).world.calendar).toEqual(GREG)
  })
})

describe('tick 的週與月（照世界包的曆法）', () => {
  it('跨過週一、跨月才跑；一次跨好幾個界線只跑一次', () => {
    const seen: string[] = []
    const counter: GameModule = {
      id: 'test.periods',
      name: '週期',
      tier: 'common',
      ticks: [
        { id: 'w', interval: 'week', run: (ctx, sp) => void seen.push(`week ${calendarDate(ctx.world.calendar, sp.to).short}`) },
        { id: 'm', interval: 'month', run: (ctx, sp) => void seen.push(`month ${calendarDate(ctx.world.calendar, sp.to).short}`) },
      ],
    }
    const { session } = calSession({}, GREG, [counter])
    const ctx = moduleCtx(session)
    const go = (to: number) => {
      const from = session.state.time
      ctx.emit('time_advanced', { minutes: to - from })
      session.kernel.runTicks(ctx, { from, to })
    }
    go(at(7, 23)) // 週日
    expect(seen).toEqual([])
    go(at(8, 1)) // 週一
    expect(seen).toEqual(['week 9/8'])
    go(at(31, 1)) // 10/1：跨過三個週一與月底
    expect(seen).toEqual(['week 9/8', 'week 10/1', 'month 10/1'])
  })
})

describe('core.calendar：加入行程', () => {
  it('萃取用 add_calendar_entry 記下約定：日期換算、地點、事實與變化面板；可以撤銷', async () => {
    const { session } = calSession({ extraction: ex([ADD({ title: '和小魚在商圈吃晚飯', day: 5, time: '19:30', location: '商圈' })]) })
    const r = await runTurn(session, '答應小魚週五一起吃飯')
    const [e] = entries(session)
    expect(e).toMatchObject({ title: '和小魚在商圈吃晚飯', start: at(5, 19, 30), end: at(5, 20, 30), remindAt: at(5, 19), reminded: false, location: 'shopping_district' })
    expect(e!.id).toMatch(/^cal\d+$/)
    const line = '行事曆：9/5（週五，第 5 天）19:30 和小魚在商圈吃晚飯'
    expect(r.record.facts).toContain(line)
    const change = r.changes.find((c) => c.text === line)!
    expect(change).toMatchObject({ icon: 'calendar', source: 'extraction', undoable: true })
    expect(undoChange(session, change.eventId).ok).toBe(true)
    expect(entries(session)).toEqual([])
    expect(session.state.records.at(-1)!.facts).not.toContain(line) // 撤銷連動紀要
  })

  it('日期可以寫第幾天、日期、星期名稱、今天／明天；省略日期時取下一個這個時刻', () => {
    const { session } = calSession() // 第 1 天（週一）09:00
    const add = (params: Record<string, unknown>) => {
      const before = entries(session).length
      const r = resolveCommands(session, [cmd('add_calendar_entry', params)], { ambient: false })
      expect(r.rejected, JSON.stringify(params)).toEqual([])
      expect(entries(session).length).toBe(before + 1)
      return session.state.events.filter((e) => e.type === 'calendar_entry_added').at(-1)!.payload.entry as { start: number }
    }
    expect(add({ title: 'A', date: '2025-09-03', time: '10:00' }).start).toBe(at(3, 10))
    expect(add({ title: 'B', day: '9/4', time: '晚上8點' }).start).toBe(at(4, 20))
    expect(add({ title: 'C', day: '週五', time: '20:00' }).start).toBe(at(5, 20))
    expect(add({ title: 'D', day: '週一', time: '08:00' }).start).toBe(at(8, 8)) // 今天週一但 8 點已過：下週一
    expect(add({ title: 'E', day: '明天', time: '7:30' }).start).toBe(at(2, 7, 30))
    expect(add({ title: 'F', time: '8:00' }).start).toBe(at(2, 8)) // 今天 8 點已過：明天
    expect(add({ title: 'G', time: '18:00' }).start).toBe(at(1, 18))
    // 長度不設故事上的上限（ADR 0021）；提醒不晚於開始（值域）
    expect(add({ title: 'H', day: 2, time: 9, minutes: 99999, remind: -5 })).toMatchObject({ start: at(2, 9), end: at(2, 9) + 99999, remindAt: at(2, 9) })
    expect(parseClock('8點半')).toBe(8 * 60 + 30)
    expect(parseClock('25:00')).toBeUndefined()
    expect(parseClock('120')).toBeUndefined()
  })

  it('INV-19：過去的時間、重複的約定、看不懂的日期都拒絕（灰色顯示）；介面不能直接加', async () => {
    const { session } = calSession({
      extraction: ex([
        ADD({ title: '和小魚見面', day: 1, time: '08:00' }),
        ADD({ title: '和小魚見面', day: 3, time: '20:00' }),
        ADD({ title: '和小魚見面', day: 3, time: '20:00' }),
        ADD({ title: '小魚', day: 3, time: '20:00' }),
        ADD({ title: '看牙醫', day: '下下禮拜', time: '10:00' }),
        ADD({ title: '', day: 3, time: '10:00' }),
        ADD({ title: '開會', day: 3, time: '不知道' }),
      ]),
    })
    const r = await runTurn(session, '約一約')
    expect(entries(session).map((e) => e.title)).toEqual(['和小魚見面'])
    const rejected = r.changes.filter((c) => c.kind === 'rejected').map((c) => c.text)
    expect(rejected).toHaveLength(6)
    expect(rejected.join('\n')).toMatch(/已經過了[\s\S]*已經有這個行程[\s\S]*已經有這個行程[\s\S]*看不懂日期[\s\S]*缺少要做的事[\s\S]*看不懂開始時間/)
    // L2：介面不能直接加
    expect(resolveCommands(session, [cmd('add_calendar_entry', { title: 'X', day: 4, time: '10:00' }, 'ui')], { ambient: false }).rejected).toHaveLength(1)
  })

  it('取消：cancel_calendar_entry（用 id 或名稱）；可以撤銷，行程回到行事曆', async () => {
    const { session } = calSession({
      extraction: inSequence(ex([ADD({ title: '和小魚在商圈吃晚飯', day: 5, time: '19:30' })]), ex([{ type: 'cancel_calendar_entry', params: { title: '吃晚飯' } }])),
    })
    await runTurn(session, '約好')
    const id = entries(session)[0]!.id
    const r = await runTurn(session, '小魚說不去了')
    expect(entries(session)).toEqual([])
    const line = r.changes.find((c) => c.text === '取消行程：和小魚在商圈吃晚飯')!
    expect(line.undoable).toBe(true)
    undoChange(session, line.eventId)
    expect(entries(session).map((e) => e.id)).toEqual([id])
    expect(resolveCommands(session, [cmd('cancel_calendar_entry', { id: 'cal0' })], { ambient: false }).rejected[0]).toContain('沒有這個行程')
  })
})

describe('core.calendar：到時提醒', () => {
  it('時間推進到提醒時間時提醒一次（系統發出、不能撤銷），進判定摘要的劇情鉤子；結束後從清單移除', async () => {
    const { session } = calSession({
      intent: inSequence('{"commands":[]}', WAIT(600), WAIT(30), WAIT(120)),
      extraction: inSequence(ex([ADD({ title: '和小魚見面', day: 1, time: '19:30', location: '商圈' })]), ex()),
    })
    await runTurn(session, '約好') // 09:05
    const r2 = await runTurn(session, '等到晚上') // 19:05：過了提醒時間 19:00
    const remind = r2.changes.find((c) => c.text.startsWith('提醒：'))!
    expect(remind).toMatchObject({ text: '提醒：和小魚見面（9/1（週一，第 1 天）19:30）', icon: 'bell', source: 'system', undoable: false })
    expect(r2.brief.hooks).toEqual(['行事曆提醒：第 1 天（週一）19:30 和小魚見面（商圈），還有 25 分鐘'])
    expect(r2.prompts.narration.user).toContain('可用的劇情鉤子')
    expect(entries(session)[0]!.reminded).toBe(true)
    const r3 = await runTurn(session, '再等一下') // 19:35：進行中，不再提醒
    expect(r3.changes.some((c) => c.text.startsWith('提醒：'))).toBe(false)
    expect(r3.brief.hooks).toBeUndefined()
    expect(r3.prompts.narration.user).toMatch(/進行中：19:30–20:30 和小魚見面/)
    await runTurn(session, '再等') // 21:35：結束，移除
    expect(entries(session)).toEqual([])
    expect(session.state.events.filter((e) => e.type === 'calendar_reminded')).toHaveLength(1)
  })

  it('一次跳過整個行程：提醒與移除在同一輪；加入時已經在提醒時間內的不再提醒', async () => {
    const { session } = calSession({
      intent: inSequence('{"commands":[]}', WAIT(720)),
      extraction: inSequence(ex([ADD({ title: '去拿包裹', day: 1, time: '12:00', minutes: 30 }), ADD({ title: '回電話給房東', day: 1, time: '09:20' })]), ex()),
    })
    await runTurn(session, '記下來') // 09:05
    expect(entries(session).find((e) => e.title === '回電話給房東')!.reminded).toBe(true)
    const r = await runTurn(session, '睡一覺') // 21:05
    expect(r.brief.hooks).toEqual(['這段時間裡排了行程：第 1 天（週一） 12:00–12:30 去拿包裹'])
    expect(entries(session)).toEqual([])
    expect(session.state.events.filter((e) => e.type === 'calendar_reminded').map((e) => e.payload.title)).toEqual(['去拿包裹'])
  })
})

describe('core.calendar：給 AI 與介面', () => {
  it('prompt：時間帶星期與日期；正文看到兩天內的行程；意圖解析與萃取看到日期對照與已排入的行程（含 id）', async () => {
    const { session } = calSession({ extraction: inSequence(ex([ADD({ title: '和小魚見面', day: 2, time: '20:00' }), ADD({ title: '交房租', day: 9, time: '10:00' })]), ex()) })
    await runTurn(session, '約好')
    const r = await runTurn(session, '看看手機')
    const nar = r.prompts.narration.user
    expect(nar).toContain('時間：第 1 天（週一）09:10，2025 年 9 月 1 日')
    expect(nar).toContain('- 明天 20:00–21:00 和小魚見面（還有 1 天 10 小時 50 分鐘）')
    expect(nar).not.toContain('交房租') // 兩天以外的不給正文
    for (const p of [r.prompts.intent!.user, r.prompts.extraction!.user]) {
      expect(p).toContain('今天是第 1 天（週一，2025 年 9 月 1 日），現在')
      expect(p).toContain('明天＝第 2 天（週二 9/2）；後天＝第 3 天（週三 9/3）；第 4 天（週四 9/4）')
      expect(p).toContain('第 15 天（週一 9/15）')
      expect(p).toMatch(/- cal\d+：第 2 天（週二） 20:00–21:00 和小魚見面/)
      expect(p).toMatch(/- cal\d+：第 9 天（週二） 10:00–11:00 交房租/)
    }
    expect(r.prompts.extraction!.user).toContain('add_calendar_entry')
  })

  it('沒有曆法的世界：prompt 與時間只有「第 N 天」', async () => {
    const { session } = calSession({}, null)
    const r = await runTurn(session, '看看')
    expect(r.prompts.narration.user).toContain('時間：第 1 天 09:05\n')
    expect(r.prompts.intent!.user).toContain('今天是第 1 天，現在 09:00。\n日期對照：明天＝第 2 天；後天＝第 3 天')
  })

  it('狀態欄：今天的日期、七天內的行程（時間衝突標示）', async () => {
    const { session } = calSession({
      extraction: ex([ADD({ title: '和小魚見面', day: 1, time: '20:00', location: '商圈' }), ADD({ title: '加班', day: 1, time: '19:00', minutes: 120 }), ADD({ title: '回老家', day: 20, time: '08:00' })]),
    })
    await runTurn(session, '排一排')
    const g = session.kernel.status(moduleCtx(session)).find((x) => x.id === 'calendar')!
    expect(g).toMatchObject({ title: '行事曆', icon: 'calendar' })
    expect(g.items).toEqual([
      { label: '今天', text: '2025 年 9 月 1 日 週一' },
      { label: '今天 19:00', text: '加班（時間衝突）', hint: '第 1 天（週一） 19:00–21:00' },
      { label: '今天 20:00', text: '和小魚見面（時間衝突）', hint: '第 1 天（週一） 20:00–21:00・商圈' },
    ])
    expect(session.kernel.ctx(session).query('core.calendar.conflicts')).toHaveLength(2)
    // 沒有曆法、沒有行程：不顯示這一組
    const { session: plain } = calSession({}, null)
    expect(plain.kernel.status(moduleCtx(plain)).find((x) => x.id === 'calendar')).toBeUndefined()
  })

  it('換曆法不必改核心：自訂曆法的星期名稱可以拿來約', async () => {
    const { session } = calSession({ extraction: ex([ADD({ title: '去神殿', day: '光曜', time: '10:00' })]) }, FANTASY)
    const r = await runTurn(session, '約好') // 第 1 天是火曜
    expect(entries(session)[0]!.start).toBe(at(3, 10))
    expect(r.record.facts).toContain('行事曆：3/1（光曜，第 3 天）10:00 去神殿')
    expect(r.prompts.intent!.user).toContain('今天是第 1 天（火曜，1024 年 花月 29 日）')
  })
})

describe('core.calendar：事件溯源', () => {
  it('INV-3：行事曆的事件重播一致；存讀檔後還在；重生成正文時萃取加的行程跟著版本走', async () => {
    const { session } = calSession({
      intent: inSequence('{"commands":[]}', WAIT(600)),
      narration: inSequence(NAR, NAR + '二', NAR + '三'),
      extraction: inSequence(ex([ADD({ title: '和小魚見面', day: 1, time: '19:30' })]), ex(), ex([ADD({ title: '寄包裹', day: 2, time: '10:00' })])),
    })
    const base = structuredClone(session.state)
    await runTurn(session, '約好')
    await runTurn(session, '等到晚上')
    expect(coreOf(session.kernel.replay(base, session.state.events))).toEqual(coreOf(session.state))
    const loaded = saveAndLoad(session)
    expect(entries(loaded)).toEqual(entries(session))
    await regenerateTurn(loaded) // 第 2 輪重寫：萃取這次加了「寄包裹」
    expect(entries(loaded).map((e) => e.title)).toEqual(['和小魚見面', '寄包裹'])
    switchVersion(loaded, turnVersions(loaded)[0]!.versionId)
    expect(entries(loaded).map((e) => e.title)).toEqual(['和小魚見面'])
    eachBranchReplays(loaded)
    // 提醒是判定的一部分：重生成正文沿用，不會再提醒一次
    expect(turnChanges(loaded).filter((c) => c.text.startsWith('提醒：'))).toHaveLength(1)
  })
})
