// M9-income 的驗收測試（dev/work/M9-income.md；ADR 0059；INV-117、INV-118）。
// 測試自己帶資料：現金 300、銀行卡 2,800、房租 2,500（每月 30 日扣）、每天生活費 50；工作與兩個貢獻點用替身。型別上用 any 存取狀態。
// 第 1 天是 2025-09-01（週一）09:00，9 月 28 日是第 28 天，10 月 1 日是第 31 天。

import { describe, expect, it } from 'vitest'
import { periodIndex } from '../src/kernel'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { occupationModule } from '../src/modules/common/occupation'
import { organizationModule } from '../src/modules/common/organization'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { regenerateTurn, rewindTurn, runTurn, switchVersion, turnVersions, type CommandInput, type TurnResult } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60

const ECO = {
  currency: { prefix: '¥', suffix: '' },
  payOrder: ['cash', 'wallet', 'bank'],
  lifestyle: { food: [{ id: 'plain', name: '日常', monthly: 1500 }] },
  lifestyleNames: { food: '飲食' },
  majorAmount: 3000,
  overdueStress: 0,
  wealthBands: [{ min: 0, label: '普通' }],
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
  payday: 28,
  idle: { day: 0.01, week: 0.05, month: 0.2, days: 60 },
}
const START = {
  accounts: [
    { id: 'cash', name: '現金', kind: 'cash', balance: 300 },
    { id: 'bank', name: '銀行卡', kind: 'bank', balance: 2800 },
  ],
  expenses: [{ id: 'rent', name: '房租', amount: 2500, every: 'month', dueDay: 30, account: 'bank', category: '住', locked: true }],
  lifestyle: { food: 'plain' },
}
const PLACE = { id: 'w_shop', name: '測試小店', description: '一間小店', links: [] }
const OCC = {
  occupations: [
    { id: 'o_monthly', name: '測試助理', category: 'formal', pay: { hourly: 20, tips: [5, 15], when: 'month' }, shift: { hours: 4, stamina: 0 }, description: '打雜' },
    { id: 'o_shift', name: '測試店員', category: 'service', pay: { hourly: 20, tips: [5, 15] }, shift: { hours: 4, stamina: 0 }, description: '收銀' },
  ],
  categories: {},
}
const HELPER = { key: 'org_shop', title: '助理', occupation: 'o_monthly', workplace: 'w_shop', org: 'org_shop', orgName: '測試小店' }

type Opt = { jobs?: unknown[]; eco?: object; start?: object; incomes?: (ctx: any, span: any) => unknown; care?: (ctx: any, a: any) => unknown; time?: number; modules?: GameModule[] }

/** 組織的替身：給工作、可以送「離職」「換職位」的事件（訂閱者只認事件名稱與 payload） */
const orgStub = (jobs: unknown[]): GameModule =>
  any({
    id: 'organization',
    name: '組織替身',
    tier: 'common',
    initState: () => ({}),
    events: { org_left: { reduce: () => {}, summary: () => '離開了' }, position_changed: { reduce: () => {}, summary: () => null } },
    commands: [
      { type: 'x_leave', tier: 1, description: 'x', sources: ['ui'], params: {}, resolve: (ctx: any) => void ctx.emit('org_left', { org: 'org_shop', reason: 'player' }) },
      { type: 'x_position', tier: 1, description: 'x', sources: ['ui'], params: { renewed: '續約' }, resolve: (ctx: any, c: any) => void ctx.emit('position_changed', { org: 'org_shop', title: '助理', ...(c.params.renewed ? { renewed: true } : {}) }) },
    ],
    contributes: { jobs: () => jobs },
  })

function stage(o: Opt = {}) {
  const next: { intent: unknown[]; extraction: Record<string, unknown> } = { intent: [], extraction: {} }
  const world = (w: World): World =>
    any({
      ...w,
      locations: { ...w.locations, w_shop: PLACE },
      modules: { economy: { ...ECO, ...o.eco }, occupation: OCC },
      start: { ...w.start, locationId: 'w_shop', time: o.time ?? 9 * 60, modules: { economy: { ...START, ...o.start } } },
    })
  const extra: GameModule[] = []
  if (o.incomes || o.care)
    extra.push(any({ id: 'x.pay', name: '貢獻替身', tier: 'common', contributes: { ...(o.incomes ? { incomes: o.incomes } : {}), ...(o.care ? { incomeCare: o.care } : {}) } }))
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她照自己的步調過了這段時間。',
      extraction: () => {
        const out = JSON.stringify({ narrativeLine: '過了一段時間', facts: [], commands: [], ...next.extraction })
        next.extraction = {}
        return out
      },
    },
    [economyModule, ...(o.jobs ? [orgStub(o.jobs), occupationModule as GameModule] : []), ...extra, ...(o.modules ?? [])],
    { world },
  )
  const ui = (commands: CommandInput[], input = '過日子') => runTurn(s, input, { commands })
  return {
    s,
    fake,
    ui,
    /** 萃取送來的（正文記下的） */
    told: (commands: unknown[], input = '聊天', extra: Record<string, unknown> = {}) => {
      next.extraction = { commands, ...extra }
      return runTurn(s, input)
    },
    /** 等到第 n 天的 01:00 */
    until: (n: number) => ui([{ type: 'wait', params: { minutes: (n - 1) * DAY + 60 - s.state.time, activity: '過日子' } }]),
    /** 上一班（四小時） */
    work: () => ui([{ type: 'work_shift', params: {} }], '上班'),
  }
}

const cmd = (type: string, params: Record<string, unknown> = {}) => ({ type, params })
const GROUP = { name: 'Telegram 收費群', price: 30, count: 40, every: 'month', dueDay: 20, where: 'Telegram', note: '每晚一張照片' }
const eco = (s: Session) => any(s.state.modules.economy)
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const bal = (s: Session, id: string) => eco(s).accounts.find((a: any) => a.id === id).balance as number
const total = (s: Session) => bal(s, 'cash') + bal(s, 'bank')
const incomes = (s: Session): any[] => q(s, 'economy.incomes')
const owed = (s: Session): number => q(s, 'economy.wage', 'org_shop')?.owed ?? 0
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type).map((e) => any(e.payload))
const facts = (r: TurnResult) => [...r.brief.facts, ...r.record.facts].join('\n')
const change = (r: TurnResult, text: string) => r.changes.find((c) => c.text.includes(text))
const section = (s: Session, id = 'income') => any(availablePanels(s)).find((p: any) => p.id === 'economy.finance').sections.find((x: any) => x.id === id)
const row = (s: Session, label: string) => section(s).rows.find((r: any) => r.label === label)
/** 按面板上的一顆改資料的按鈕（有 ask 的帶值） */
const press = (s: Session, b: any, value?: unknown) => runInstant(s, { type: b.command.type, params: { ...b.command.params, ...(b.ask ? { [b.ask.param]: value } : {}) } })
const lastPrompt = (fake: { calls: any[] }, task: string) => {
  const c = fake.calls.filter((x) => x.task === task).at(-1)
  return `${c.system}\n${c.user}`
}

describe('什麼都沒有的時候', () => {
  it('存檔沒有新欄位、沒有新事件；銀行的「固定收入」只有一顆加的按鈕；三種提示詞沒有新的字', async () => {
    const { s, fake, until, told } = stage()
    await until(36)
    await told([], '聊天')
    expect(eco(s)).not.toHaveProperty('incomes')
    expect(eco(s)).not.toHaveProperty('wages')
    expect([...evs(s, 'income_paid'), ...evs(s, 'wage_paid')]).toEqual([])
    expect(section(s).rows).toMatchObject([{ id: 'add', buttons: [{ label: '加一筆固定收入', command: { type: 'note_income' }, instant: true, fields: [{ key: 'name' }, { key: 'amount' }, { key: 'every' }, { key: 'dueDay' }] }] }])
    expect(section(s).rows[0]).not.toHaveProperty('label')
    for (const task of ['intent', 'narration', 'extraction']) expect(lastPrompt(fake, task), task).not.toMatch(/固定收入|待發薪水|add_income/)
    expect(incomes(s)).toEqual([])
    expect(q(s, 'economy.wage', 'org_shop')).toBeNull()
  })

  it('萃取說明只在這一輪提到收費、贊助、每個月這類字時送', async () => {
    const { fake, told } = stage()
    await told([], '她想開一個收費群')
    expect(lastPrompt(fake, 'extraction')).toContain('add_income')
    await told([], '她去買菜')
    expect(lastPrompt(fake, 'extraction')).not.toContain('add_income')
  })
})

describe('自訂的固定收入', () => {
  it('萃取記下：開的當下不入帳，第一次是下一個到期日；流水有 ref，摘要一句', async () => {
    const { s, told, until } = stage()
    const r = await told([cmd('add_income', GROUP)])
    expect(change(r, 'Telegram 收費群')?.undoable).toBe(true)
    expect(incomes(s)).toMatchObject([{ name: 'Telegram 收費群', price: 30, count: 40, every: 'month', where: 'Telegram', next: { at: 19 * DAY, amount: 1200 } }])
    expect(total(s)).toBe(3100)
    // 9/19：每天 50 的生活費
    await until(19)
    expect(total(s)).toBe(3100 - 18 * 50)
    const paid = await until(20)
    expect(evs(s, 'income_paid')).toMatchObject([{ name: 'Telegram 收費群', count: 40, tx: { amount: 1200, category: '固定收入', at: 19 * DAY } }])
    expect(evs(s, 'income_paid')[0].ref).toBe(incomes(s)[0].id)
    expect(eco(s).ledger.at(-1).ref ?? eco(s).ledger.at(-2).ref).toBe(incomes(s)[0].id)
    expect(bal(s, 'bank')).toBeGreaterThan(2800)
    expect(facts(paid)).toContain('固定收入：Telegram 收費群 ¥1,200（40 人）')
  })

  it('每月省略日子時用今天幾號，今天不入帳；31 號遇到小月是月底；每週在週一', async () => {
    const a = stage()
    await a.told([cmd('add_income', { ...GROUP, dueDay: undefined })])
    expect(incomes(a.s)[0].next.at).toBe(30 * DAY)
    await a.told([cmd('add_income', { ...GROUP, name: '乙', dueDay: 31 }), cmd('add_income', { ...GROUP, name: '丙', every: 'week', dueDay: undefined })])
    expect(incomes(a.s).slice(1).map((x: any) => x.next.at)).toEqual([29 * DAY, 7 * DAY])
  })

  it('同名再加一次是改那一筆；價錢或人數不是正整數、兩種都沒寫的不記', async () => {
    const { s, told } = stage()
    await told([cmd('add_income', GROUP), cmd('add_income', { ...GROUP, count: 45 })])
    expect(incomes(s)).toHaveLength(1)
    expect(incomes(s)[0].count).toBe(45)
    const r = await told([
      cmd('add_income', { name: '零人', price: 30, count: 0, every: 'month' }),
      cmd('add_income', { name: '負的', price: -5, count: 3, every: 'month' }),
      cmd('add_income', { name: '沒寫', every: 'month' }),
      cmd('add_income', { name: '多久', price: 30, count: 3, every: '偶爾' }),
    ])
    expect(incomes(s)).toHaveLength(1)
    expect(r.rejected).toHaveLength(4)
  })

  it('改、停、撤銷', async () => {
    const { s, told } = stage()
    await told([cmd('add_income', GROUP)])
    const id = incomes(s)[0].id
    await told([cmd('set_income', { income: id, count: 52 })])
    expect(incomes(s)[0]).toMatchObject({ count: 52, price: 30 })
    const r = await told([cmd('end_income', { income: 'Telegram 收費群' })])
    expect(incomes(s)).toEqual([])
    expect(undoChange(s, change(r, 'Telegram 收費群')!.eventId).ok).toBe(true)
    expect(incomes(s)[0]).toMatchObject({ id, count: 52 })
  })

  it('同一天入帳又扣款：先入帳，扣得到', async () => {
    const { s, told, until } = stage({ start: { accounts: [{ id: 'cash', name: '現金', kind: 'cash', balance: 2000 }, { id: 'bank', name: '銀行卡', kind: 'bank', balance: 1400 }] } })
    await told([cmd('add_income', { ...GROUP, dueDay: 30, account: 'bank' })])
    await until(31)
    expect(evs(s, 'bill_overdue')).toEqual([])
    expect(bal(s, 'bank')).toBe(1400 + 1200 - 2500)
  })

  it('玩家改的（立刻生效）在每個版本都在；重生成、倒回、存讀檔、重播一致', async () => {
    const { s, told, until } = stage()
    await told([cmd('add_income', GROUP)])
    await until(2)
    const id = incomes(s)[0].id
    const button = row(s, 'Telegram 收費群').buttons.find((b: any) => b.label === '改人數')
    expect(button).toMatchObject({ instant: true, ask: { kind: 'number' } })
    expect(press(s, button, 60)).toMatchObject({ ok: true })
    expect(incomes(s)[0].count).toBe(60)
    await regenerateTurn(s)
    expect(incomes(s)[0]).toMatchObject({ id, count: 60 })
    await until(21)
    expect(evs(s, 'income_paid').at(-1).tx.amount).toBe(1800)
    expect(coreOf(saveAndLoad(s).state)).toEqual(coreOf(s.state))
    eachBranchReplays(s)
    rewindTurn(s)
    expect(incomes(s)[0].count).toBe(60)
    expect(evs(s, 'income_paid')).toEqual([])
  })

  it('銀行：一列一筆，看得到單價、人數、在哪裡、下次入帳；結束就沒有了', async () => {
    const { s, told, until } = stage()
    await told([cmd('add_income', GROUP)])
    const since = incomes(s)[0].since
    expect(incomes(s)[0]).toMatchObject({ where: 'Telegram', from: since, next: { at: 19 * DAY, amount: 1200 } })
    const r = row(s, 'Telegram 收費群')
    expect(r.text).toBe('¥30 × 40 人')
    expect(r.sub).toMatch(/Telegram・每月・下次入帳 9 月 20 日/)
    expect(r.sub).toContain('每晚一張照片')
    expect(r.buttons.map((b: any) => b.label)).toEqual(expect.arrayContaining(['改人數', '改單價', '改平台', '結束']))
    // 到期之後，這一期從那一天算起
    await until(25)
    expect(incomes(s)[0]).toMatchObject({ since, from: 19 * DAY })
    expect(press(s, r.buttons.find((b: any) => b.label === '結束'))).toMatchObject({ ok: true })
    expect(incomes(s)).toEqual([])
    expect(section(s).rows.map((x: any) => x.id)).toEqual(['add'])
  })

  it('狀態區：萃取帶 id，正文不帶', async () => {
    const { s, fake, told } = stage()
    await told([cmd('add_income', GROUP)])
    await told([])
    expect(lastPrompt(fake, 'extraction')).toContain(`固定收入：[${incomes(s)[0].id}] Telegram 收費群 每月 ¥30 × 40 人（每晚一張照片）`)
    expect(lastPrompt(fake, 'narration')).toContain('固定收入：Telegram 收費群 每月 ¥30 × 40 人（每晚一張照片）')
  })
})

describe('有沒有在經營（一人一份的）', () => {
  // 9/1 開始，每月 1 日：第一期 9/1–10/1、第二期 10/1–11/1（第 62 天）
  const monthly = { ...GROUP, dueDay: 1 }

  it('一整期沒動：照原本的人數入帳，之後少兩成；這一期動過就不少', async () => {
    const a = stage()
    await a.told([cmd('add_income', monthly)])
    await a.until(31)
    expect(incomes(a.s)[0].count).toBe(40)
    const r = await a.until(62)
    expect(evs(a.s, 'income_paid').map((p) => p.tx.amount)).toEqual([1200, 1200])
    expect(incomes(a.s)[0].count).toBe(32)
    expect(facts(r)).toContain('退了 8 人，剩 32 人')
    const b = stage()
    await b.told([cmd('add_income', monthly)])
    await b.until(40)
    // 只寫是哪一筆：這一輪有在經營，沒有改數字，也不留一行
    const touch = await b.told([cmd('set_income', { income: 'Telegram 收費群' })])
    expect(touch.rejected).toEqual([])
    expect(change(touch, 'Telegram')).toBeUndefined()
    await b.until(62)
    expect(incomes(b.s)[0].count).toBe(40)
  })

  it('貢獻點 incomeCare：動過的時間算數，more 在入帳之後加；負的、小數、文字不算', async () => {
    const asked: any[] = []
    const a = stage({ care: (ctx, x) => (asked.push(x), x.to === 61 * DAY ? { at: x.from + 60, more: 5 } : null) })
    await a.told([cmd('add_income', monthly)])
    const r = await a.until(62)
    expect(asked).toContainEqual({ id: incomes(a.s)[0].id, from: 30 * DAY, to: 61 * DAY })
    expect(evs(a.s, 'income_paid').at(-1).tx.amount).toBe(1200)
    expect(incomes(a.s)[0].count).toBe(45)
    expect(facts(r)).toContain('多了 5 人，現在 45 人')
    for (const more of [-3, 1.5, '7', NaN]) {
      const b = stage({ care: (_ctx, x) => ({ at: x.from + 60, more }) })
      await b.told([cmd('add_income', monthly)])
      await b.until(62)
      expect(incomes(b.s)[0].count, String(more)).toBe(40)
    }
  })

  it('剩一個人再少就結束', async () => {
    const { s, told, until } = stage()
    await told([cmd('add_income', { ...monthly, count: 1 })])
    await until(62)
    expect(evs(s, 'income_paid')).toHaveLength(2)
    expect(incomes(s)).toEqual([])
  })

  it('一次等很多天和一天一天等，結果相同', async () => {
    const run = async (cuts: number[]) => {
      const x = stage({ jobs: [HELPER] })
      await x.told([cmd('add_income', GROUP), cmd('add_income', { ...GROUP, name: '每週的', every: 'week', dueDay: undefined, count: 7 })])
      await x.work()
      for (const d of cuts) await x.until(d)
      const { ledger, incomes: list, accounts, wages, bills } = eco(x.s)
      return { ledger: ledger.map((t: any) => [t.at, t.amount, t.category, t.what]).filter((t: any) => t[2] !== '生活費'), list: list.map((i: any) => [i.name, i.count]), accounts, wages, bills: bills.map((b: any) => [b.name, b.amount, b.due]) }
    }
    const whole = await run([75])
    expect(await run(Array.from({ length: 74 }, (_, i) => i + 2))).toEqual(whole)
    expect(await run([8, 20, 21, 28, 29, 31, 60, 75])).toEqual(whole)
  })
})

describe('談好每月一整筆的：正文講定就記（§6.1；ADR 0068）', () => {
  const LUMP = { name: '老顧的贊助', amount: 3000, every: 'month', dueDay: 1 }
  const notices = (r: TurnResult) => r.changes.flatMap((c) => (c.notice ? [c.notice] : []))

  it('直接記、通知一則、下個月入帳；再提到不多一筆；改金額照改、再通知；重生成後不重複', async () => {
    const { s, told, until } = stage()
    const r = await told([cmd('add_income', LUMP)], '吃飯')
    expect(incomes(s)).toMatchObject([{ name: '老顧的贊助', amount: 3000, every: 'month', next: { at: 30 * DAY, amount: 3000 } }])
    expect(notices(r)).toHaveLength(1)
    for (const w of ['老顧', '¥3,000']) expect(notices(r)[0]).toContain(w)
    const again = await told([cmd('add_income', LUMP)], '聊天')
    expect(incomes(s)).toHaveLength(1)
    expect(notices(again)).toEqual([])
    const changed = await told([cmd('set_income', { income: '老顧的贊助', amount: 3500 })], '聊天')
    expect(incomes(s)).toMatchObject([{ amount: 3500 }])
    expect(notices(changed)).toHaveLength(1)
    expect(notices(changed)[0]).toContain('¥3,500')
    await regenerateTurn(s)
    expect(incomes(s)).toHaveLength(1)
    await until(31)
    expect(evs(s, 'income_paid')).toHaveLength(1)
    eachBranchReplays(s)
  })

  it('系統、導演、意圖解析都不能記整筆的', async () => {
    const { s } = stage()
    for (const source of ['system', 'director', 'intent'] as const)
      expect(s.kernel.resolve(moduleCtx(s), [{ id: `x${s.state.nextSeq}`, type: 'add_income', params: LUMP, source, tier: 2 }]).rejected, source).toHaveLength(1)
    expect(incomes(s)).toEqual([])
  })

  it('從銀行加一筆：填一張表；沒寫幾號是今天幾號；沒有金額時拒絕', () => {
    const { s } = stage()
    const b = section(s).rows.at(-1).buttons[0]
    const fill = (params: Record<string, unknown>) => runInstant(s, { type: b.command.type, params })
    expect(fill({ name: '老顧', amount: 3000, every: 'month' })).toMatchObject({ ok: true })
    // 今天是 1 號：今天不入帳，下一次是下個月 1 號
    expect(incomes(s)).toMatchObject([{ name: '老顧', amount: 3000, every: 'month', next: { at: 30 * DAY } }])
    const bad = fill({ name: '林姐' })
    expect(bad.ok).toBe(false)
    expect(bad.reason).toContain('金額')
    expect(incomes(s)).toHaveLength(1)
  })

  it('整筆的：六十天沒動過就停，那一期不入帳；期間動過就照常', async () => {
    const a = stage()
    runInstant(a.s, cmd('note_income', { name: '老顧的贊助', amount: 3000, every: 'month', dueDay: 1 }))
    await a.until(62)
    expect(evs(a.s, 'income_paid')).toHaveLength(1)
    expect(incomes(a.s)).toEqual([])
    const b = stage()
    runInstant(b.s, cmd('note_income', { name: '老顧的贊助', amount: 3000, every: 'month', dueDay: 1 }))
    await b.until(20)
    await b.told([cmd('set_income', { income: '老顧的贊助' })])
    await b.until(62)
    expect(evs(b.s, 'income_paid').map((p) => p.tx.amount)).toEqual([3000, 3000])
    expect(incomes(b.s)).toHaveLength(1)
  })
})

describe('貢獻的固定收入（貢獻點 incomes）', () => {
  const ship = { ref: 'paid:a1', name: 'B站大航海', unit: '艦長', every: 'month', price: 168, count: 18, cut: 0.5 }

  it('每月 1 日結上一期：人數用當下的、照 cut 抽；流水有 ref；沒有按鈕', async () => {
    const spans: any[] = []
    const { s, until } = stage({ incomes: (_ctx, span) => (spans.push({ ...span }), [ship]) })
    const r = await until(31)
    expect(evs(s, 'income_paid')).toMatchObject([{ ref: 'paid:a1', name: 'B站大航海', count: 18, tx: { amount: 1512, category: '訂閱', ref: 'paid:a1' } }])
    expect(facts(r)).toContain('B站大航海')
    expect(spans).toContainEqual({ from: 0, to: 30 * DAY })
    expect(eco(s).incomes ?? []).toEqual([])
    expect(row(s, 'B站大航海').text).toBe('¥168 × 18 人')
    expect(row(s, 'B站大航海').sub).toContain('抽 5 成')
    expect(row(s, 'B站大航海').buttons ?? []).toEqual([])
    // period 是 periodIndex(曆法, 時間, 'month')；省略＝這個月
    const month = (t: number) => periodIndex(s.world.calendar, t, 'month')
    expect(q(s, 'economy.received', { ref: 'paid:a1' })).toBe(1512)
    expect(q(s, 'economy.received', { ref: 'paid:a1', period: month(30 * DAY) })).toBe(1512)
    expect(q(s, 'economy.received', { ref: 'paid:a1', period: month(0) })).toBe(0)
  })

  it('skip、零人不發事件；理由看得到；每週的在週一', async () => {
    const { s, until } = stage({ incomes: () => [{ ...ship, skip: '這一期還沒有開播' }, { ...ship, ref: 'b', name: '零人的', count: 0 }, { ...ship, ref: 'c', name: '每週的', every: 'week', price: 10, count: 3, cut: undefined }] })
    await until(31)
    expect(evs(s, 'income_paid').map((p) => [p.ref, p.tx.at / DAY, p.tx.amount])).toEqual([7, 14, 21, 28].map((d) => ['c', d, 30]))
    expect(row(s, 'B站大航海').sub).toContain('這一期還沒有開播')
  })
})

describe('每月發薪', () => {
  it('同一個種子：賺的總額與擲骰和當場領完全相同；底薪記進待發，小費當場領', async () => {
    const m = stage({ jobs: [HELPER] })
    const d = stage({ jobs: [{ ...HELPER, occupation: 'o_shift' }] })
    const rm = await m.work()
    await d.work()
    const [a, b] = [evs(m.s, 'shift_worked')[0], evs(d.s, 'shift_worked')[0]]
    expect(a.pay).toBe(b.pay)
    expect(a.owed).toBe(80)
    expect(b).not.toHaveProperty('owed')
    expect(total(m.s)).toBe(3100 + a.pay - 80)
    expect(total(d.s)).toBe(3100 + b.pay)
    expect(owed(m.s)).toBe(80)
    expect(facts(rm)).toContain('底薪 ¥80 記進薪水，9 月 28 日發')
    expect(q(m.s, 'occupation.month', 'org_shop').pay).toBe(a.pay)
  })

  it('28 日 0:00 發到前一天為止，入銀行；同一筆只發一次', async () => {
    const { s, work, until } = stage({ jobs: [HELPER] })
    await work()
    await until(27)
    await work()
    const before = bal(s, 'bank')
    expect(owed(s)).toBe(160)
    await until(29)
    expect(evs(s, 'wage_paid')).toMatchObject([{ ref: 'org_shop', amount: 160, tx: { category: '工作', at: 27 * DAY, ref: 'org_shop' } }])
    // 生活費先從現金扣，扣完才扣銀行卡
    expect(bal(s, 'bank')).toBeGreaterThan(before)
    expect(owed(s)).toBe(0)
    await until(60)
    expect(evs(s, 'wage_paid')).toHaveLength(1)
  })

  it('27 日晚上跨到 28 日的班算在 27 日，一起發；之後不會再發一次', async () => {
    const { s, work, ui, until } = stage({ jobs: [HELPER] })
    await work()
    await ui([{ type: 'wait', params: { minutes: 26 * DAY + 22 * 60 - s.state.time } }])
    await work()
    expect(owed(s)).toBe(0)
    await until(60)
    expect(evs(s, 'wage_paid').map((p) => p.amount)).toEqual([160])
  })

  it('離職、換職位當天結清，不會再發一次；續約不結', async () => {
    const a = stage({ jobs: [HELPER] })
    await a.work()
    await a.ui([cmd('x_position', { renewed: true })])
    expect(owed(a.s)).toBe(80)
    await a.ui([cmd('x_leave')])
    expect(evs(a.s, 'wage_paid')).toMatchObject([{ ref: 'org_shop', amount: 80 }])
    await a.until(35)
    expect(evs(a.s, 'wage_paid')).toHaveLength(1)
    const b = stage({ jobs: [HELPER] })
    await b.work()
    await b.ui([cmd('x_position')])
    expect(owed(b.s)).toBe(0)
    // 沒有待發的時候結清：不是錯
    const again = await b.ui([cmd('x_leave')])
    expect(again.rejected).toEqual([])
  })

  it('預支：最多給到已累積的，發薪日少那麼多；沒有待發就拒絕；撤銷', async () => {
    const { s, work, told, until } = stage({ jobs: [HELPER] })
    const none = await told([cmd('advance_wage', { amount: 50 })])
    expect(none.rejected).toHaveLength(1)
    await work()
    const have = total(s)
    const r = await told([cmd('advance_wage', { amount: 30 })])
    expect(total(s)).toBe(have + 30)
    expect(owed(s)).toBe(50)
    expect(undoChange(s, r.changes.find((c) => c.undoable)!.eventId).ok).toBe(true)
    expect([total(s), owed(s)]).toEqual([have, 80])
    const over = await told([cmd('advance_wage', { amount: 500 })])
    expect(total(s)).toBe(have + 80)
    expect(facts(over)).toContain('¥80')
    await until(29)
    expect(evs(s, 'wage_paid').filter((p) => p.tx.at === 27 * DAY)).toEqual([])
  })

  it('銀行、側欄、行事曆、上班面板、狀態區看得到；離職後行事曆那一筆取消', async () => {
    const { s, fake, work, until, ui, told } = stage({ jobs: [HELPER] })
    await work()
    await until(22)
    expect(row(s, '助理')).toMatchObject({ text: '已累積 ¥80' })
    expect(row(s, '助理').sub).toContain('9 月 28 日發')
    const group = any(s.kernel.status(moduleCtx(s))).find((g: any) => g.id === 'economy')
    expect(group.items.find((i: any) => i.label === '待發薪水').text).toMatch(/¥80.*9 月 28 日/)
    const days = () => q(s, 'core.calendar.entries').filter((e: any) => String(e.ref).startsWith('pay:'))
    expect(days()).toHaveLength(1)
    expect(days()[0].title).toContain('發薪日')
    const work2 = any(availablePanels(s)).find((p: any) => p.id === 'occupation.work')
    expect(JSON.stringify(work2)).toMatch(/每月 28 日・已累積 ¥80/)
    await told([])
    expect(lastPrompt(fake, 'narration')).toMatch(/待發薪水：助理 ¥80，9 月 28 日發/)
    expect(lastPrompt(fake, 'extraction')).toMatch(/待發薪水：\[wage\d+\] 助理 ¥80/)
    await ui([cmd('x_leave')])
    expect(days()).toHaveLength(0)
  })

  it('剛發的薪水：之後幾輪意圖解析也看得到已經入帳，玩家說「發薪了」不再記一筆（整局第 106 輪）', async () => {
    const { s, fake, work, until, told } = stage({ jobs: [HELPER] })
    const note = /系統已經把這些錢記進帳戶：[^\n]*發薪：助理 ¥80[^\n]*不要再用 earn。/
    await work()
    await told([], '聊天')
    expect(lastPrompt(fake, 'intent')).not.toContain('系統已經把這些錢記進帳戶')
    await until(29)
    for (let i = 0; i < 3; i++) {
      await told([], '發薪了。')
      expect(lastPrompt(fake, 'intent')).toMatch(note)
    }
    await told([], '聊天')
    expect(lastPrompt(fake, 'intent')).not.toContain('系統已經把這些錢記進帳戶')
    expect(evs(s, 'wage_paid')).toHaveLength(1)
  })

  it('重生成、切換版本、存讀檔：待發的跟著那一版；重播一致', async () => {
    const { s, work, until } = stage({ jobs: [HELPER] })
    await work()
    await until(29)
    await regenerateTurn(s)
    expect(evs(s, 'wage_paid')).toHaveLength(1)
    switchVersion(s, turnVersions(s)[0]!.versionId)
    expect([owed(s), evs(s, 'wage_paid').length]).toEqual([0, 1])
    expect(coreOf(saveAndLoad(s).state)).toEqual(coreOf(s.state))
    eachBranchReplays(s)
  })
})

describe('職位的發薪時機優先於職業', () => {
  // 組織的職位寫了 pay.when 就照它；寫了不認得的字當沒寫，照職業的
  const run = async (position: string) => {
    const positions = [
      { id: 'clerk', title: '店員', occupation: 'o_shift', pay: { when: 'month' } },
      { id: 'temp', title: '臨時工', occupation: 'o_monthly', pay: { when: 'shift' } },
      { id: 'odd', title: '幫手', occupation: 'o_monthly', pay: { when: 'weekly' } },
    ]
    const org = { id: 'org_shop', name: '測試小店', type: 'company', location: 'w_shop', scale: 5, presentedVibe: '普通', description: '一間小店', hire: position, positions }
    const { session: s } = testSession({ intent: '{"commands":[]}', narration: '她照自己的步調過了這段時間。', extraction: '{}' }, [economyModule, occupationModule as GameModule, organizationModule as GameModule], {
      world: (w: World) => any({ ...w, locations: { ...w.locations, w_shop: PLACE }, modules: { economy: ECO, occupation: OCC, organization: { orgs: [org] } }, start: { ...w.start, locationId: 'w_shop', time: 9 * 60, modules: { economy: START } } }),
    })
    await runTurn(s, '應徵', { commands: [cmd('apply_job', {})] })
    await runTurn(s, '上班', { commands: [cmd('work_shift', {})] })
    expect(evs(s, 'shift_worked')).toHaveLength(1)
    return owed(s)
  }

  it('職位寫按月：職業當班領的也記進待發', async () => {
    expect(await run('clerk')).toBe(80)
  })

  it('職位寫當班領：職業按月的也當場領', async () => {
    expect(await run('temp')).toBe(0)
  })

  it('寫了別的字當沒寫', async () => {
    expect(await run('odd')).toBe(80)
  })
})
