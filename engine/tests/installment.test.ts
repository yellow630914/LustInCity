// 分期自動扣款（使用者 2026-12-25；06 章 §5.5）：欠款寫了怎麼扣的，發薪時從薪水扣、或每月固定那天從帳戶扣；
// 扣不滿的記成逾期帳單，付清就是還那一筆；正文又寫到同一期不再扣。

import { describe, expect, it } from 'vitest'
import { economyModule } from '../src/modules/common/economy'
import { runInstant, turnChanges } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const cmd = (type: string, params: Record<string, unknown> = {}) => ({ type, params })

const ECO = { currency: { name: '元', prefix: '¥', suffix: '' }, payday: 28, wealthLabels: [{ min: 0, label: '吃緊' }], lifestyle: { food: [{ id: 'plain', name: '日常', monthly: 0 }] } }

function stage(bank = 2800) {
  const next: { extraction: unknown[] } = { extraction: [] }
  const world = (w: World): World =>
    any({
      ...w,
      modules: { economy: ECO },
      start: {
        ...w.start,
        time: 9 * 60,
        modules: {
          economy: {
            accounts: [
              { id: 'cash', name: '現金', kind: 'cash', balance: 0 },
              { id: 'bank', name: '銀行卡', kind: 'bank', balance: bank },
            ],
            expenses: [],
            lifestyle: { food: 'plain' },
          },
        },
      },
    })
  const { session: s } = testSession(
    {
      intent: () => JSON.stringify({ commands: [] }),
      narration: '她照自己的步調過了這段時間。',
      extraction: () => JSON.stringify({ narrativeLine: '過了一段時間', facts: [], commands: next.extraction.splice(0) }),
    },
    [economyModule],
    { world },
  )
  const ui = (commands: unknown[], input = '過日子') => runTurn(s, input, { commands: any(commands) })
  const told = (...commands: unknown[]) => {
    next.extraction = commands
    return runTurn(s, '聊天')
  }
  const sys = (type: string, params: Record<string, unknown>) =>
    resolveCommands(s, [any({ id: `sys.${type}.${s.state.nextSeq}`, type, params, source: 'system', tier: 2 })], { ambient: false })
  const eco = () => any(s.state.modules.economy)
  const q = (name: string) => any(moduleCtx(s)).query(name) as any
  const bal = (id = 'bank') => eco().accounts.find((a: any) => a.id === id).balance as number
  const waitTo = (t: number) => ui([cmd('wait', { minutes: t + 60 - s.state.time, activity: '過日子' })])
  /** 過到下一個發薪日；wage：這次有多少薪水 */
  const payday = async (wage = 0) => {
    if (wage) sys('accrue_wage', { ref: 'job', name: '雲上會所', amount: wage })
    await waitTo(q('economy.payday').next)
  }
  const month = () => waitTo(s.state.time + 31 * 1440)
  const events = (type: string) => s.state.events.filter((e) => e.type === type)
  const deductions = () => events('debt_repaid').filter((e) => e.payload.plan).map((e) => e.payload.amount as number)
  return { s, ui, told, sys, eco, q, bal, waitTo, payday, month, events, deductions }
}

const UNIFORM = cmd('owe', { to: '雲上會所', amount: 900, what: '制服費', via: '薪水', per: 300, times: 3 })
const check = (s: Parameters<typeof saveAndLoad>[0]) => {
  eachBranchReplays(s)
  saveAndLoad(s)
}

describe('薪水記成固定收入的', () => {
  const pay = (g: ReturnType<typeof stage>, name: string, amount: number, dueDay: number) =>
    runInstant(g.s, { type: 'note_income', params: { name, amount, every: 'month', dueDay } })
  const nextOf = (g: ReturnType<typeof stage>) =>
    (g.q('core.calendar.entries') as any[]).filter((x) => x.ref?.startsWith('plan:') && x.start > g.s.state.time && !x.cancelled)
  const incomeDays = (g: ReturnType<typeof stage>) =>
    g.events('debt_repaid').filter((e) => e.payload.plan).map((e) => (e.payload.tx as { at: number }).at)
  const paidAt = (g: ReturnType<typeof stage>) => g.events('income_paid').map((e) => (e.payload.tx as { at: number }).at)

  it('發薪日沒有待發薪水不記逾期，改在固定收入入帳時扣，挑金額最大的那一筆', async () => {
    const g = stage()
    pay(g, '零用', 200, 10)
    pay(g, '每月薪資', 30000, 5)
    await g.told(UNIFORM)
    expect(turnChanges(g.s).map((c) => c.text).join()).toMatch(/下次 .*5[^0-9]/)
    expect(nextOf(g)).toHaveLength(1)
    // 久沒往來的固定收入會自己結束，只走兩個月
    await g.month()
    await g.month()
    expect(g.events('bill_overdue')).toEqual([])
    expect(g.deductions()).toEqual([300, 300])
    expect(g.eco().debts).toEqual([expect.objectContaining({ amount: 300 })])
    const big = g.events('income_paid').filter((e) => e.payload.name === '每月薪資').map((e) => (e.payload.tx as { at: number }).at)
    for (const at of incomeDays(g)) expect(big).toContain(at)
    check(g.s)
  })

  it('有待發薪水時照舊從薪水扣，不動別的固定收入', async () => {
    const g = stage()
    pay(g, '收租', 5000, 5)
    g.sys('accrue_wage', { ref: 'job', name: '雲上會所', amount: 1000 })
    await g.told(UNIFORM)
    await g.payday()
    await g.payday(1000)
    await g.payday(1000)
    expect(g.deductions()).toEqual([300, 300, 300])
    for (const at of incomeDays(g)) expect(paidAt(g)).not.toContain(at)
    check(g.s)
  })

  it('固定收入那天剛好是發薪日：當天扣一次', async () => {
    const g = stage()
    pay(g, '每月薪資', 30000, 28)
    await g.told(UNIFORM)
    await g.payday()
    expect(g.deductions()).toEqual([300])
    expect(incomeDays(g)).toEqual(paidAt(g))
    await g.payday()
    expect(g.deductions()).toEqual([300, 300])
    expect(g.events('bill_overdue')).toEqual([])
    check(g.s)
  })

  it('那一筆收入不夠扣：扣到收入的數目，其餘記成逾期帳單', async () => {
    const g = stage()
    pay(g, '每月薪資', 100, 5)
    await g.told(UNIFORM)
    await g.month()
    expect(g.deductions()).toEqual([100])
    expect(g.events('bill_overdue').map((e) => e.summary)).toEqual(['雲上會所分期逾期：薪水不夠扣（¥200）'])
    check(g.s)
  })
})

describe('從薪水扣', () => {
  it('分期的不記還款日，寫不成日期的說法照舊留在欠款的說明', async () => {
    const g = stage()
    await g.told(cmd('owe', { to: '雲上會所', amount: 900, what: '制服費', due: '離職時結清', via: '薪水', per: 300 }))
    expect(g.eco().debts[0]).toMatchObject({ note: '制服費（還款：離職時結清）' })
    expect(g.eco().debts[0].due).toBeUndefined()
    await g.told(cmd('owe', { to: '雲上會所', amount: 900, what: '制服費' }))
    expect(g.eco().debts).toHaveLength(1)
    check(g.s)
  })

  it('整期走完：每個發薪日扣一期、還清就停；變化、行事曆、帳務看得到下次扣款日', async () => {
    const g = stage()
    await g.told(UNIFORM)
    expect(g.eco().debts).toEqual([expect.objectContaining({ creditor: '雲上會所', amount: 900, plan: expect.objectContaining({ per: 300, left: 3, wage: true }) })])
    expect(turnChanges(g.s).map((c) => c.text).join()).toMatch(/欠雲上會所 ¥900（制服費）；分期每期 ¥300，從薪水扣，剩 3 期，下次 .*28/)


    await g.waitTo(g.q('economy.payday').next - 3 * 1440)
    const entries = () => (g.q('core.calendar.entries') as any[]).filter((x) => x.ref?.startsWith('plan:') && x.start > g.s.state.time && !x.cancelled)
    expect(entries().map((x) => x.title)).toEqual(['雲上會所分期扣款（¥300，從薪水扣）'])
    const debtRow = () => JSON.stringify(availablePanels(g.s).find((p) => p.id === 'economy.finance')!.sections.find((x) => x.id === 'debts'))
    expect(debtRow()).toContain('分期每期 ¥300')

    for (const left of [600, 300, 0]) {
      await g.payday(1000)
      expect(g.eco().debts.map((d: any) => d.amount)).toEqual(left ? [left] : [])
    }
    expect(g.deductions()).toEqual([300, 300, 300])
    expect(g.bal()).toBe(2800 + 3000 - 900)
    await g.payday(1000)
    expect(g.bal()).toBe(2800 + 4000 - 900)
    expect(entries()).toEqual([])
    check(g.s)
  })

  it('薪水不夠：扣到剩多少算多少，其餘記成逾期帳單；付清就是還欠款', async () => {
    const g = stage()
    await g.told(UNIFORM)
    await g.payday(100)
    expect(g.eco().debts[0]).toMatchObject({ amount: 800, plan: { left: 2 } })
    expect(g.eco().bills).toEqual([expect.objectContaining({ name: '雲上會所分期', amount: 200 })])
    expect(g.events('bill_overdue').map((e) => e.summary)).toEqual(['雲上會所分期逾期：薪水不夠扣（¥200）'])
    expect(g.bal()).toBe(2800)

    await g.ui([cmd('pay_bill', { bill: g.eco().bills[0].id })])
    expect(g.eco().bills).toEqual([])
    expect(g.eco().debts[0].amount).toBe(600)
    expect(g.bal()).toBe(2600)

    await g.payday(1000)
    await g.payday(1000)
    expect(g.eco().debts).toEqual([])
    expect(g.deductions()).toEqual([100, 300, 300])
    check(g.s)
  })

  it('自動扣的那一筆能退掉：欠款加回去，最後一期一起扣', async () => {
    const g = stage()
    await g.told(UNIFORM)
    await g.payday(1000)
    const tx = g.events('debt_repaid')[0]!.payload.tx as { id: string }
    runInstant(g.s, { type: 'refund_tx', params: { tx: tx.id } })
    expect(g.eco().debts[0].amount).toBe(900)
    expect(g.bal()).toBe(3800)
    await g.payday(1000)
    await g.payday(1000)
    expect(g.eco().debts).toEqual([])
    expect(g.deductions()).toEqual([300, 300, 600])
    check(g.s)
  })

  it('玩家提前還：還一部分少扣幾期，全部還清就停、逾期帳單一起清', async () => {
    const g = stage()
    await g.told(UNIFORM)
    await g.ui([cmd('repay', { debt: '雲上會所', amount: 300 })])
    await g.payday(1000)
    expect(g.eco().debts[0].amount).toBe(300)
    await g.payday(0)
    expect(g.eco().bills).toEqual([expect.objectContaining({ amount: 300 })])
    await g.ui([cmd('repay', { debt: '雲上會所' })])
    expect(g.eco().debts).toEqual([])
    expect(g.eco().bills).toEqual([])
    await g.payday(1000)
    expect(g.deductions()).toEqual([300])
    check(g.s)
  })

  it('離職後：結清薪水時扣這個月那一期；之後沒有薪水，到發薪日記成逾期', async () => {
    const g = stage()
    await g.told(UNIFORM)
    g.sys('accrue_wage', { ref: 'job', name: '雲上會所', amount: 500 })
    g.sys('settle_wage', { ref: 'job' })
    expect(g.deductions()).toEqual([300])
    await g.payday(0)
    expect(g.deductions()).toEqual([300])
    expect(g.eco().bills).toEqual([])
    await g.payday(0)
    expect(g.eco().bills).toEqual([expect.objectContaining({ amount: 300 })])
    expect(g.events('bill_overdue')[0]!.summary).toContain('沒有薪水可扣')
    expect(g.eco().debts[0].amount).toBe(600)
    check(g.s)
  })
})

describe('從帳戶扣', () => {
  it('每月扣一次、走完六期，除不盡的併進最後一期；和固定支出不重複扣', async () => {
    const g = stage(9000)
    await g.told(
      cmd('add_expense', { name: '皮膚管理分期', amount: 633, every: 'month' }),
      cmd('owe', { to: '塞壬生命美學中心', amount: 3800, what: '皮膚管理套餐', due: '下個月', via: 'bank', per: 633, times: 6 }),
    )
    expect(g.eco().expenses).toEqual([])
    expect(g.eco().debts[0]).toMatchObject({ amount: 3800, plan: { per: 633, account: 'bank' } })
    expect(g.eco().debts[0].due).toBeUndefined()
    const r = await g.told(cmd('add_expense', { name: '皮膚管理分期', amount: 633, every: 'month' }))
    expect(JSON.stringify(r)).toContain('照欠款扣')
    expect(g.eco().expenses).toEqual([])
    for (let i = 0; i < 8; i++) await g.month()
    expect(g.deductions()).toEqual([633, 633, 633, 633, 633, 635])
    expect(g.eco().debts).toEqual([])
    expect(g.bal()).toBe(9000 - 3800)
    check(g.s)
  })

  it('借款分期有利息：要還的是每期乘期數，帳戶不夠的記成逾期', async () => {
    const g = stage(0)
    await g.ui([cmd('borrow', { from: '學享分', amount: 3000, per: 588, times: 6, via: 'bank' })])
    expect(g.eco().debts[0]).toMatchObject({ creditor: '學享分', principal: 3000, amount: 3528 })
    expect(g.events('debt_added')[0]!.summary).toContain('要還 ¥3,528')
    // 借到的錢入現金，銀行卡只放 200
    await g.ui([cmd('transfer', { from: 'cash', to: 'bank', amount: 200 })])
    await g.month()
    expect(g.deductions()).toEqual([200])
    expect(g.eco().bills).toEqual([expect.objectContaining({ name: '學享分分期', amount: 388 })])
    check(g.s)
  })

  it('向公司借、講了每期與期數但沒說怎麼扣：扣銀行卡；向朋友借的不自動扣', async () => {
    const g = stage()
    await g.ui([cmd('borrow', { from: '學享分', amount: 3000, per: 588, times: 6, account: 'bank' })])
    expect(g.eco().debts[0]).toMatchObject({ amount: 3528, plan: { per: 588, left: 6, account: 'bank' } })
    await g.ui([cmd('borrow', { from: 'roommate_zhou', amount: 500, per: 100, times: 5 })])
    expect(g.eco().debts[1].plan).toBeUndefined()
    expect(g.eco().debts[1].amount).toBe(500)
    check(g.s)
  })

  it('舊存檔、沒寫怎麼扣的欠款：照舊，不自動扣', async () => {
    const g = stage()
    await g.told(cmd('owe', { to: '雲上會所', amount: 900, what: '制服費' }))
    expect(g.eco().debts[0].plan).toBeUndefined()
    await g.payday(1000)
    await g.month()
    expect(g.eco().debts[0].amount).toBe(900)
    expect(g.deductions()).toEqual([])
    check(g.s)
  })
})

describe('正文又寫到同一期', () => {
  it('扣過的那一期寫成還錢、花費都不再扣；又寫一次欠款不加回去；玩家自己還的照還', async () => {
    const g = stage()
    await g.told(UNIFORM)
    await g.payday(1000)
    const before = g.bal()
    for (const x of [
      cmd('repay', { debt: '雲上會所', amount: 300 }),
      cmd('spend', { amount: 300, what: '制服費第一期', account: 'bank' }),
      cmd('spend', { amount: 300, what: '第一期扣款', account: 'bank', to: '雲上會所' }),
    ]) {
      const r = await g.told(x)
      expect(JSON.stringify(r), x.type).toContain('已經自動扣過了')
    }
    await g.told(cmd('owe', { to: '雲上會所', amount: 900, what: '制服費' }))
    await g.told(cmd('owe', { to: '雲上會所', amount: 300, what: '制服費第一期' }))
    expect(g.eco().debts).toEqual([expect.objectContaining({ amount: 600 })])
    expect(g.bal()).toBe(before)
    await g.ui([cmd('repay', { debt: '雲上會所', amount: 300 })])
    expect(g.eco().debts[0].amount).toBe(300)
    check(g.s)
  })

  it('扣完之後正文才提到最後一期：欠款已經不在，也不扣', async () => {
    const g = stage()
    await g.told(cmd('owe', { to: '雲上會所', amount: 300, what: '制服費', via: '薪水' }))
    await g.payday(1000)
    expect(g.eco().debts).toEqual([])
    const before = g.bal()
    const r = await g.told(cmd('repay', { debt: '雲上會所', amount: 300 }))
    expect(JSON.stringify(r)).toContain('已經自動扣過了')
    expect(g.bal()).toBe(before)
  })

})
