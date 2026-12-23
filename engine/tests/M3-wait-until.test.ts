// wait 的 until：玩家說「等到某天某時」，意圖解析照玩家的話寫日期與時刻，引擎換算要等多久（ADR 0037 補充 2）。
// 來源：白箱複驗 dev/reviews/whitebox-2026-12-17-M3-recheck.md 問題 3——9/2 07:00 說「等到九月十號早上」，
// 意圖解析自己算成 wait 10080（7 天），到 9/9，少一天。
// 另含萃取的規則 E9「看完整段，記結果」（ADR 0037 補充 3；同一份白箱的衣著漏記，使用者決定用提示詞補、只記最後結果）。
//
// 結構檢查（合不合理不檢查）：看得懂、不早於現在（時間不倒退）、不超出 GAME_TIME_MAX。
// 寫法：「日期 HH:MM」，日期和行事曆的 day 同一套（M/D、第 N 天、含年份的日期、明天、星期名稱）；只寫時刻是下一次到這個時刻。

import { describe, expect, it } from 'vitest'
import type { Command } from '../src/core/types'
import { calendarDate, dayStart, GAME_TIME_MAX, MINUTES_PER_DAY, parseClock, parseDateTime, splitDateTime } from '../src/kernel'
import { WAIT_MINUTES_HINT, WAIT_UNTIL_HINT } from '../src/modules/core'
import { economyModule } from '../src/modules/common/economy'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { defaultPromptSet, EXTRACT_END_RESULT } from '../src/prompts/defaults'
import { loadPromptSet } from '../src/prompts/promptset'
import type { World } from '../src/world/types'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any
const j = (o: unknown) => JSON.stringify(o)
const DAY = MINUTES_PER_DAY
const cmd = (type: string, params: Record<string, unknown>, source: Command['source'] = 'intent'): Command => ({ id: `${type}.${source}`, type, params, source, tier: 1 })
const run1 = (s: Session, c: Command) => resolveCommands(s, [c], { ambient: false })
const date = (s: Session, t = s.state.time) => {
  const d = calendarDate(s.world.calendar, t)
  return `${d.short} ${d.clock}`
}
/** 框架的提示詞不寫特定世界的名詞（同 M2-whitebox-third-fixes 的清單） */
const WORLD_WORDS = /四季國際|塞壬|夜蝶|滬海|魔都迷途|林夏|周以寧|阿Ken|白鯨/

/** 魔都迷途的世界包：2025-09-01（週一）09:00 開局。推進到 9/2（週二）07:00 */
function at0902(replies: Parameters<typeof testSession>[0] = {}) {
  const { session: s, fake } = testSession(replies)
  run1(s, cmd('wait', { minutes: 22 * 60 }, 'ui'))
  expect(date(s)).toBe('9/2 07:00')
  return { s, fake }
}

describe('wait 的 until：引擎換算要等多久（ADR 0037 補充 2）', () => {
  it('白箱複驗問題 3：9/2 07:00 說「等到九月十號早上」→ 意圖解析送 until 9/10 08:00 → 到 9/10 08:00（8 天 1 小時）', async () => {
    const { s } = at0902({
      intent: j({ commands: [{ type: 'wait', params: { until: '9/10 08:00', activity: '在家投履歷' } }] }),
      narration: '她在家投了一個多星期的履歷。',
      extraction: '{}',
    })
    const t0 = s.state.time
    const r = await runTurn(s, '接下來一個多星期我都待在家裡投履歷，等到九月十號早上')
    expect(r.rejected).toEqual([])
    expect(date(s)).toBe('9/10 08:00')
    expect(s.state.time - t0).toBe(8 * DAY + 60)
    expect(r.brief.facts).toContain('過了 8 天 1 小時（在家投履歷）')
    // 記下來的只有分鐘數（validate 把 until 換算成 minutes）：重播與撤銷只看事件。wait 推進的標 wait（ADR 0043）
    expect(s.state.events.filter((e) => e.type === 'time_advanced').at(-1)!.payload).toEqual({ minutes: 8 * DAY + 60, wait: true })
    eachBranchReplays(s)
  })

  it('跨月：9/2 → 10/3 20:00；M/D、含年份的日期、「M 月 D 日」、第 N 天都到同一個時間', () => {
    for (const until of ['10/3 20:00', '2025-10-03 20:00', '10月3日 20:00', '第 33 天 20:00', '10/3 晚上8點']) {
      const { s } = at0902()
      // 一次超過 30 天，意圖解析送的會先問（ADR 0061）；這裡只看換算，用介面送
      const r = run1(s, cmd('wait', { until }, 'ui'))
      expect(r.rejected, until).toEqual([])
      expect(date(s), until).toBe('10/3 20:00')
      expect(s.state.time, until).toBe(dayStart(33) + 20 * 60)
    }
    // 跨年：12/31 23:59 → 1/1 00:01
    const { s } = at0902()
    run1(s, cmd('wait', { until: '12/31 23:59' }, 'ui'))
    expect(calendarDate(s.world.calendar, s.state.time).label).toBe('2025 年 12 月 31 日')
    run1(s, cmd('wait', { until: '1/1 00:01' }))
    expect(calendarDate(s.world.calendar, s.state.time).label).toBe('2026 年 1 月 1 日')
    expect(date(s)).toBe('1/1 00:01')
  })

  it('剛好是現在之後一分鐘 → 等 1 分鐘（寫日期、寫「今天」、只寫時刻都一樣）', () => {
    for (const until of ['9/2 07:01', '今天 07:01', '第 2 天 07:01', '07:01']) {
      const { s } = at0902()
      const t0 = s.state.time
      const r = run1(s, cmd('wait', { until, activity: '等水開' }))
      expect(r.rejected, until).toEqual([])
      expect(s.state.time - t0, until).toBe(1)
      expect(r.facts, until).toContain('過了 1 分鐘（等水開）')
    }
  })

  it('在過去 → 拒絕，理由寫出寫的時間和現在；等於現在 → 拒絕（不用等）；時間不動', () => {
    const cases: [string, string][] = [
      ['9/2 06:00', '等待：時間不能倒退（寫的是 06:00，現在已經 07:00）'],
      ['今天 06:59', '等待：時間不能倒退（寫的是 06:59，現在已經 07:00）'],
      ['第 1 天 08:00', '等待：時間不能倒退（寫的是 第 1 天（週一）08:00，現在已經 第 2 天（週二）07:00）'],
      ['2025-09-01 20:00', '等待：時間不能倒退（寫的是 第 1 天（週一）20:00，現在已經 第 2 天（週二）07:00）'],
      ['9/2 07:00', '等待：寫的就是現在（第 2 天（週二）07:00），不用等'],
    ]
    for (const [until, why] of cases) {
      const { s } = at0902()
      const t0 = s.state.time
      const n = s.state.events.length
      const r = run1(s, cmd('wait', { until }))
      expect(r.rejected, until).toEqual([why])
      expect(s.state.time, until).toBe(t0)
      expect(s.state.events.slice(n).some((e) => e.type === 'time_advanced'), until).toBe(false)
    }
    // 開局以前的日期（第 0 天以前）也是倒退
    const { s } = at0902()
    expect(run1(s, cmd('wait', { until: '2024-09-10 08:00' })).rejected[0]).toMatch(/^等待：時間不能倒退（寫的是 第 -\d+ 天/)
  })

  it('只寫時刻：下一次到這個時刻（和 sleep 的 until 一樣；剛好是現在就是明天）', () => {
    const cases: [string, string][] = [
      ['08:00', '9/2 08:00'],
      ['晚上8點', '9/2 20:00'],
      ['20點半', '9/2 20:30'],
      ['06:00', '9/3 06:00'],
      ['07:00', '9/3 07:00'],
    ]
    for (const [until, want] of cases) {
      const { s } = at0902()
      expect(run1(s, cmd('wait', { until })).rejected, until).toEqual([])
      expect(date(s), until).toBe(want)
    }
  })

  it('相對的日子與星期：明天、後天、週五（9/2 是週二 → 9/5）；寫了時段的字也看得懂', () => {
    const cases: [string, string][] = [
      ['明天 07:00', '9/3 07:00'],
      ['明天早上7點半', '9/3 07:30'],
      ['後天 18:00', '9/4 18:00'],
      ['週五 20:00', '9/5 20:00'],
      ['週二 06:00', '9/9 06:00'], // 今天的 06:00 已經過了 → 下一個週二
    ]
    for (const [until, want] of cases) {
      const { s } = at0902()
      expect(run1(s, cmd('wait', { until })).rejected, until).toEqual([])
      expect(date(s), until).toBe(want)
    }
  })

  it('minutes 和 until 同時寫：照 until（玩家的話），minutes 不看；until 看不懂時拒絕，不改用 minutes', () => {
    const { s } = at0902()
    const r = run1(s, cmd('wait', { minutes: 7 * DAY, until: '9/10 08:00', activity: '投履歷' }))
    expect(r.rejected).toEqual([])
    expect(date(s)).toBe('9/10 08:00')
    expect(r.facts).toContain('過了 8 天 1 小時（投履歷）')

    const b = at0902().s
    const t0 = b.state.time
    expect(run1(b, cmd('wait', { minutes: 60, until: '九月十號早上' })).rejected).toEqual(['等待：看不懂要等到幾點「九月十號早上」（時刻寫 HH:MM）'])
    expect(b.state.time).toBe(t0)

    // until 是空白：等於沒寫，照 minutes
    const c = at0902().s
    expect(run1(c, cmd('wait', { minutes: 30, until: ' ' })).rejected).toEqual([])
    expect(date(c)).toBe('9/2 07:30')
  })

  it('看不懂 → 拒絕，理由說是時刻還是日子看不懂；時間不動', () => {
    const cases: [unknown, string][] = [
      ['九月十號早上', '等待：看不懂要等到幾點「九月十號早上」（時刻寫 HH:MM）'],
      ['9/10', '等待：看不懂要等到幾點「9/10」（時刻寫 HH:MM）'],
      ['9/10 早上', '等待：看不懂要等到幾點「9/10 早上」（時刻寫 HH:MM）'],
      ['9/10 25:00', '等待：看不懂要等到幾點「9/10 25:00」（時刻寫 HH:MM）'],
      ['某一天 08:00', '等待：看不懂要等到哪一天「某一天 08:00」'],
      ['13/40 08:00', '等待：看不懂要等到哪一天「13/40 08:00」'],
      ['2025-02-30 08:00', '等待：看不懂要等到哪一天「2025-02-30 08:00」'],
    ]
    for (const [until, why] of cases) {
      const { s } = at0902()
      const t0 = s.state.time
      expect(run1(s, cmd('wait', { until })).rejected, String(until)).toEqual([why])
      expect(s.state.time).toBe(t0)
    }
    // 型別不對（物件）：看不懂時刻
    const { s: o } = at0902()
    expect(run1(o, cmd('wait', { until: { day: '9/10' } })).rejected[0]).toMatch(/^等待：看不懂要等到幾點/)
    // 都沒寫：照舊「時間無效」
    const { s } = at0902()
    expect(run1(s, cmd('wait', { activity: '發呆' })).rejected).toEqual(['等待：時間無效'])
  })

  it('INV-4：超出遊戲能記錄的時間 → 拒絕（結構上的上限，不是故事上的上限）；很久以後但還記錄得了 → 照等', () => {
    const { s } = at0902()
    const t0 = s.state.time
    const far = Math.floor(GAME_TIME_MAX / DAY) + 10
    expect(run1(s, cmd('wait', { until: `第 ${far} 天 08:00` })).rejected).toEqual(['等待：時間超出遊戲能記錄的範圍'])
    expect(s.state.time).toBe(t0)
    // 十年後：不設上限
    expect(run1(s, cmd('wait', { until: '2035-09-02 08:00' }, 'ui')).rejected).toEqual([])
    expect(calendarDate(s.world.calendar, s.state.time).label).toBe('2035 年 9 月 2 日')
  })

  it('萃取送來 wait until → 記成 advance_time（正文結束的時刻，不判定）', async () => {
    const { s } = at0902({
      intent: '{"commands":[]}',
      narration: '她一覺睡到隔天早上。',
      extraction: j({ narrativeLine: '睡到隔天', commands: [{ type: 'wait', params: { until: '9/3 08:00', minutes: 5 } }] }),
    })
    const r = await runTurn(s, '我先歇一會兒')
    expect(r.rejected).toEqual([])
    expect(date(s)).toBe('9/3 08:00')
    // 只寫時刻：照 advance_time 的規則取離正文開始最近的那一個
    const { s: b } = at0902({ intent: '{"commands":[]}', narration: '她等了一陣子。', extraction: j({ narrativeLine: '等了一陣子', commands: [{ type: 'wait', params: { until: '09:30' } }] }) })
    await runTurn(b, '再等等')
    expect(date(b)).toBe('9/2 09:30')
    eachBranchReplays(s)
  })

  it('換算的工具：splitDateTime 拆出日子與時刻、parseDateTime 換成遊戲時間；parseClock 照舊', () => {
    expect(splitDateTime('9/10 08:00')).toEqual({ minute: 480, day: '9/10' })
    expect(splitDateTime('明天早上7點半')).toEqual({ minute: 450, day: '明天' })
    expect(splitDateTime('第 10 天 晚上 8 點整')).toEqual({ minute: 1200, day: '第 10 天' })
    expect(splitDateTime('20:00')).toEqual({ minute: 1200, day: '' })
    expect(splitDateTime('晚上8')).toEqual({ minute: 1200, day: '' })
    expect(splitDateTime('9/10')).toEqual({ minute: undefined, day: '9/10' })
    expect(splitDateTime(8)).toEqual({ minute: 480, day: '' })
    // parseClock 的行為不變（BND-3：日期裡的數字不當成小時）
    for (const [t, m] of [['2025-09-03 20:00', 1200], ['9/3 20:00', 1200], ['第3天 20:00', 1200], ['8點半', 510], ['3小時', undefined], ['25:00', undefined]] as const) expect(parseClock(t), t).toBe(m)
    const { s } = at0902()
    const cal = s.world.calendar
    expect(parseDateTime(cal, '9/10 08:00', s.state.time)).toEqual({ ok: true, at: dayStart(10) + 480 })
    expect(parseDateTime(cal, '某天 08:00', s.state.time)).toEqual({ ok: false, part: 'day' })
    expect(parseDateTime(cal, '某天', s.state.time)).toEqual({ ok: false, part: 'clock' })
    // 沒有曆法的世界：第 N 天照樣能用，M/D 看不懂
    expect(parseDateTime(undefined, '第 10 天 08:00', s.state.time)).toEqual({ ok: true, at: dayStart(10) + 480 })
    expect(parseDateTime(undefined, '9/10 08:00', s.state.time)).toEqual({ ok: false, part: 'day' })
  })

  it('意圖解析看得到 until 的說明（照玩家的話填、不要自己換算）；規則 I4 寫明 until；說明不用「；」；沒有世界觀的名詞', async () => {
    const { session: s } = testSession({ intent: '{"commands":[]}', narration: '正文。', extraction: '{}' })
    const r = await runTurn(s, '看看四周')
    const intent = r.prompts.intent!.user
    expect(intent).toContain(`until: ${WAIT_UNTIL_HINT}`)
    expect(intent).toContain(`minutes: ${WAIT_MINUTES_HINT}`)
    for (const t of ['等到某天某時', '照玩家的話填日期', '不要自己換算成分鐘', '9/10 08:00']) expect(WAIT_UNTIL_HINT).toContain(t)
    expect(WAIT_MINUTES_HINT).toContain('和 until 擇一')
    for (const hint of [WAIT_UNTIL_HINT, WAIT_MINUTES_HINT]) {
      expect(hint).not.toContain('；')
      expect(hint).not.toMatch(WORLD_WORDS)
    }
    const i4 = defaultPromptSet().tasks.intent.rules.find((x) => x.id === 'I4')!
    expect(i4.text).toContain('until')
    expect(i4.text).toContain('不自己換算')
    expect(r.prompts.intent!.system).toContain(i4.text)
    // 萃取看不到 wait（判定類的行動），也就看不到 until 的說明
    expect(r.prompts.extraction!.user).not.toContain(WAIT_UNTIL_HINT)
  })

  it('舊存檔的 I4（只說估計分鐘數、沒改過）載入時換成新的；玩家改過的照舊', () => {
    const OLD = '玩家說要等待、休息、做一段時間的事時，用 wait 指令並估計分鐘數。'
    const now = defaultPromptSet().tasks.intent.rules.find((r) => r.id === 'I4')!.text
    const raw = JSON.parse(JSON.stringify(defaultPromptSet()))
    raw.tasks.intent.rules = raw.tasks.intent.rules.map((r: { id: string }) => (r.id === 'I4' ? { ...r, text: OLD } : r))
    expect(loadPromptSet(raw).tasks.intent.rules.find((r) => r.id === 'I4')!.text).toBe(now)
    const mine = JSON.parse(JSON.stringify(defaultPromptSet()))
    mine.tasks.intent.rules = mine.tasks.intent.rules.map((r: { id: string }) => (r.id === 'I4' ? { ...r, text: '我的寫法' } : r))
    expect(loadPromptSet(mine).tasks.intent.rules.find((r) => r.id === 'I4')!.text).toBe('我的寫法')
  })
})

// ---- INV-51：經濟的逐日結算，until 的一次等待和一天一天等相同 ----

const DATA = {
  currency: { prefix: '¥', suffix: '' },
  payOrder: ['cash', 'wallet', 'bank'],
  lifestyle: {
    food: [
      { id: 'frugal', name: '極限節約', monthly: 1200, recovery: 0.9 },
      { id: 'standard', name: '日常標準', monthly: 2500 },
    ],
    transport: [{ id: 'public', name: '公共交通', monthly: 300 }],
  },
  lifestyleNames: { food: '飲食', transport: '交通' },
  majorAmount: 3000,
  overdueStress: 10,
  wealthBands: [
    { min: 0, label: '身無分文' },
    { min: 1, label: '捉襟見肘' },
    { min: 5000, label: '勉強過活' },
  ],
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
}

/** 多種固定支出（月底、每月 15 日、每週、每天）；錢會在途中花完（逾期） */
const START = {
  accounts: [
    { id: 'cash', name: '現金', kind: 'cash', balance: 300 },
    { id: 'wallet', name: '錢包', kind: 'wallet', balance: 150 },
    { id: 'bank', name: '銀行卡', kind: 'bank', balance: 2800 },
  ],
  expenses: [
    { id: 'rent', name: '房租', amount: 2500, every: 'month', dueDay: -1, account: 'bank', category: '住', locked: true },
    { id: 'net', name: '網路', amount: 400, every: 'month', dueDay: 15, account: 'bank', category: '住' },
    { id: 'gym', name: '健身', amount: 120, every: 'week', account: 'wallet', category: '娛樂' },
    { id: 'bus', name: '公車卡', amount: 6, every: 'day', account: 'cash', category: '交通' },
  ],
  lifestyle: { food: 'frugal', transport: 'public' },
}

function econSession() {
  const world = (w: World): World => any({ ...w, modules: { economy: DATA }, start: { ...w.start, modules: { economy: START } } })
  const { session: s } = testSession(
    { intent: '{}', narration: '她照自己的步調過了這段時間。', extraction: '{}' },
    [economyModule],
    { world },
  )
  /** 送一個 wait（跳兩個多月意圖解析會先問，ADR 0061，所以由介面送） */
  const wait = async (params: Record<string, unknown>) => {
    const r = await runTurn(s, '過日子', { commands: [{ type: 'wait', params: { ...params, activity: '過日子' } }] })
    expect(r.rejected).toEqual([])
  }
  return { s, wait }
}

const econ = (s: Session) => any(s.state.modules.economy)

/** 時間、餘額、逾期帳單、各（月份、類別）的收支、月報、扣款的時間（同 M3-economy 的 digest） */
function digest(s: Session) {
  const byMonth: Record<string, number> = {}
  for (const tx of econ(s).ledger) {
    const key = `${any(moduleCtx(s)).query('core.calendar.date', tx.at).month}|${tx.category}`
    byMonth[key] = (byMonth[key] ?? 0) + tx.amount
  }
  return {
    time: s.state.time,
    accounts: econ(s).accounts,
    bills: econ(s).bills.map((b: any) => [b.name, b.amount, b.due]),
    byMonth,
    reports: econ(s).reports.map((r: any) => [r.label, r.income, r.expense, r.net]),
    charged: s.state.events.filter((e) => e.type === 'bill_charged').map((e) => [e.payload.expense, (e.payload.tx as any).at]),
  }
}

describe('INV-51：until 的一次等待和一天一天等，結算相同', () => {
  it('9/1 09:00 → 11/14 01:00：一次 until、每天 until（第 N 天 01:00）、每天 minutes，時間、餘額、逾期、明細、月報都相同', async () => {
    const whole = econSession()
    await whole.wait({ until: '11/14 01:00' })
    const want = digest(whole.s)
    expect(want.time).toBe(dayStart(75) + 60)
    expect(want.bills.length).toBeGreaterThan(0)
    expect(want.reports.length).toBe(2)

    const byUntil = econSession()
    for (let d = 2; d <= 75; d++) await byUntil.wait({ until: `第 ${d} 天 01:00` })
    expect(digest(byUntil.s)).toEqual(want)

    const byMinutes = econSession()
    for (let d = 2; d <= 75; d++) await byMinutes.wait({ minutes: dayStart(d) + 60 - byMinutes.s.state.time })
    expect(digest(byMinutes.s)).toEqual(want)
    eachBranchReplays(whole.s)
  })
})

// ---- 萃取的規則 E9「看完整段，記結果」（ADR 0037 補充 3） ----

describe('萃取的規則 E9：長正文看完整段，記這一輪結束時的結果', () => {
  const e9 = () => defaultPromptSet().tasks.extraction.rules.find((r) => r.id === 'E9')!

  it('通則：看完整段、記結束時的結果；來回抵銷的不記、會累積的照實記；開啟、不鎖定、三段都帶；不用「；」、沒有世界觀的名詞', () => {
    expect(e9().name).toBe('看完整段，記結果')
    expect(e9().text).toBe(EXTRACT_END_RESULT)
    for (const t of ['正文很長、時間跨很久時', '看完整段', '記這一輪結束時的結果', '中間來回抵銷的（穿了又脫、拿了又放）不用記', '花錢、受傷這類每次都會累積的變化照實記'])
      expect(e9().text).toContain(t)
    // 使用者：「不要搞得太複雜，記最後結果就好」——不要求逐段記
    expect(e9().text).not.toContain('每一段發生的變化都要記')
    expect(e9().on).toBe(true)
    expect(e9().locked).toBeFalsy()
    expect(e9().segments).toBeUndefined()
    expect(e9().text).not.toContain('；')
    expect(e9().text).not.toMatch(WORLD_WORDS)
    // 排在 E8 之後
    const order = defaultPromptSet().tasks.extraction.rules.map((r) => r.id)
    expect(order.indexOf('E9')).toBe(order.indexOf('E8') + 1)
  })

  it('萃取實際送出的 system 帶著它：合成一個請求、拆成三段的每一段都有；意圖解析與正文沒有', async () => {
    const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: '正文。', extraction: '{}' })
    const r0 = await runTurn(s, '看看')
    expect(fake.calls.filter((c) => c.task === 'extraction').at(-1)!.system).toContain(EXTRACT_END_RESULT)
    expect(r0.prompts.intent!.system).not.toContain(EXTRACT_END_RESULT)
    expect(r0.prompts.narration.system).not.toContain(EXTRACT_END_RESULT)
    s.ai.config.extractionSplit = true
    const r = await runTurn(s, '再看看')
    expect(r.extractionPrompts!.length).toBe(3)
    for (const p of r.extractionPrompts!) expect(p.system).toContain(EXTRACT_END_RESULT)
  })

  it('舊存檔（沒有 E9）：載入時補進來；玩家關掉的照舊', () => {
    const raw = JSON.parse(JSON.stringify(defaultPromptSet()))
    raw.tasks.extraction.rules = raw.tasks.extraction.rules.filter((r: { id: string }) => r.id !== 'E9')
    const loaded = loadPromptSet(raw).tasks.extraction.rules.find((r) => r.id === 'E9')!
    expect(loaded.text).toBe(EXTRACT_END_RESULT)
    expect(loaded.on).toBe(true)
    const off = JSON.parse(JSON.stringify(defaultPromptSet()))
    off.tasks.extraction.rules = off.tasks.extraction.rules.map((r: { id: string }) => (r.id === 'E9' ? { ...r, on: false } : r))
    expect(loadPromptSet(off).tasks.extraction.rules.find((r) => r.id === 'E9')!.on).toBe(false)
  })
})

describe('一次跳超過 30 天先問玩家（ADR 0061；2026-12-23-M9p-WB-02）', () => {
  const say = (until: string) => ({ intent: j({ commands: [{ type: 'wait', params: { until } }] }), narration: '她點了點頭。', extraction: '{}' })

  it('「直到週日晚上」被讀成 5/5：時間不動，出確認卡；玩家確認後才跳', async () => {
    const { s } = at0902(say('5/5 22:00'))
    const t0 = s.state.time
    await runTurn(s, '這三天我照常上夜班，直到週日晚上')
    expect(s.state.time - t0).toBeLessThan(DAY)
    expect(s.state.pending).toHaveLength(1)
    expect(s.state.pending[0]!.title).toBe('一次跳過 245 天')
    expect(s.state.pending[0]!.summary).toContain('5 月 5 日')
    await runTurn(s, '確認', { commands: [{ type: 'answer', params: { requestId: s.state.pending[0]!.id, answer: 'confirm' } }] })
    expect(s.state.pending).toEqual([])
    expect(date(s)).toContain('5/5')
    eachBranchReplays(s)
  })

  it('沒有回答就作廢；剛好 30 天不問；按鈕送的不問', async () => {
    const { s } = at0902(say('5/5 22:00'))
    await runTurn(s, '直到週日晚上')
    await runTurn(s, '算了', { commands: [{ type: 'wait', params: { minutes: 30 } }], intent: false })
    expect(s.state.pending).toEqual([])
    expect(date(s)).toContain('9/2')
    run1(s, cmd('wait', { minutes: 30 * DAY }))
    expect(s.state.pending).toEqual([])
    run1(s, cmd('wait', { minutes: 60 * DAY }, 'ui'))
    expect(s.state.pending).toEqual([])
    expect(s.state.time).toBeGreaterThan(90 * DAY)
  })
})
