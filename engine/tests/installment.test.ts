// 分期自動扣款（使用者 2026-12-25；06 章 §5.5）：欠款寫了怎麼扣的，發薪時從薪水扣、或每月固定那天從帳戶扣；
// 扣不滿的記成逾期帳單，付清就是還那一筆；正文又寫到同一期不再扣。

import { describe, expect, it } from 'vitest'
import { economyModule } from '../src/modules/common/economy'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { GameModule } from '../src/kernel/types'
import { loadWorld } from '../src/world/load'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds'
import { eachBranchReplays, saveAndLoad, testSession, fullPacks } from './helpers'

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
    expect(g.eco().debts).toEqual([expect.objectContaining({ creditor: '雲上會所', amount: 900, plan: expect.objectContaining({ per: 300, wage: true }) })])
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
    expect(g.eco().debts[0]).toMatchObject({ amount: 800 })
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

  it('自動扣的那一筆能退掉：欠款加回去，之後照每期扣', async () => {
    const g = stage()
    await g.told(UNIFORM)
    await g.payday(1000)
    const tx = g.events('debt_repaid')[0]!.payload.tx as { id: string }
    runInstant(g.s, { type: 'refund_tx', params: { tx: tx.id } })
    expect(g.eco().debts[0].amount).toBe(900)
    expect(g.bal()).toBe(3800)
    for (let i = 0; i < 3; i++) await g.payday(1000)
    expect(g.eco().debts).toEqual([])
    expect(g.deductions()).toEqual([300, 300, 300, 300])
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
    expect(g.eco().debts[0]).toMatchObject({ amount: 3528, plan: { per: 588, account: 'bank' } })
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
    expect(g.eco().debts).toEqual([expect.objectContaining({ amount: 600 })])
    // 名目不一樣、分不出是不是又寫了一次：照記、標出來、可以單獨撤銷
    await g.told(cmd('owe', { to: '雲上會所', amount: 300, what: '制服費第一期' }))
    const line = turnChanges(g.s).find((l) => l.maybeSame)!
    expect(line.maybeSame).toContain('可能是同一筆')
    expect(undoChange(g.s, line.eventId).ok).toBe(true)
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

describe('同一家店的另一筆欠款', () => {
  const PHONE = cmd('owe', { to: '手機行', amount: 900, what: '手機分期', via: 'bank', per: 300, times: 3 })
  const amounts = (g: ReturnType<typeof stage>) => g.eco().debts.map((d: any) => d.amount as number)

  it('名目不同的照記；像同一筆的標「可能是同一筆」', async () => {
    const g = stage(5000)
    await g.told(PHONE)
    await g.told(cmd('owe', { to: '手機行', amount: 300, what: '手機殼' }))
    expect(amounts(g)).toEqual([900, 300])
    expect(turnChanges(g.s).some((l) => l.maybeSame?.includes('手機分期'))).toBe(true)
    await g.told(cmd('owe', { to: '手機行', amount: 900, what: '洗衣機', via: 'bank', per: 300 }))
    expect(amounts(g)).toEqual([900, 300, 900])
    expect(turnChanges(g.s).some((l) => l.maybeSame)).toBe(false)
    check(g.s)
  })

  it('扣過兩期後同價再買一支：另記一筆', async () => {
    const g = stage(5000)
    await g.told(PHONE)
    await g.month()
    await g.month()
    await g.told(cmd('owe', { to: '手機行', amount: 900, what: '新手機分期', via: 'bank', per: 300, times: 3 }))
    expect(amounts(g)).toEqual([300, 900])
    check(g.s)
  })

  it('同店買同價的別樣東西照扣', async () => {
    const g = stage(5000)
    await g.told(PHONE)
    await g.month()
    const before = g.bal()
    await g.told(cmd('spend', { amount: 300, what: '保護貼', to: '手機行', account: 'bank' }))
    expect(g.bal()).toBe(before - 300)
  })
})

describe('同一批剛好同額的固定支出', () => {
  const gym = cmd('add_expense', { name: '健身房', amount: 300, every: 'month' })
  it('名目沒寫到那筆欠款的照記，順序不論', async () => {
    for (const batch of [[gym, UNIFORM], [UNIFORM, gym]]) {
      const g = stage(5000)
      await g.told(...batch)
      expect(g.eco().expenses.map((e: any) => e.name)).toEqual(['健身房'])
      expect(g.eco().debts).toHaveLength(1)
    }
  })
})

describe('每期乘期數比總額少', () => {
  it('不理期數，照每期扣到還清', async () => {
    const g = stage(20_000)
    await g.told(cmd('owe', { to: '手機行', amount: 5000, what: '手機分期', via: 'bank', per: 500, times: 3 }))
    for (let i = 0; i < 11; i++) await g.month()
    expect(g.deductions()).toEqual(Array(10).fill(500))
  })
})

describe('撤銷、退款只退回那一筆自己的差額', () => {
  const PHONE = cmd('owe', { to: '手機行', amount: 900, what: '手機分期', via: 'bank', per: 300, times: 3 })
  const LOAN = cmd('borrow', { from: '老周', amount: 900, account: 'bank', via: 'bank', per: 300, times: 3 })
  const owed = (g: ReturnType<typeof stage>) => (g.eco().debts[0]?.amount ?? 0) as number
  const taken = (g: ReturnType<typeof stage>) => g.eco().ledger.filter((t: any) => t.category === '還款')
  const loan = (g: ReturnType<typeof stage>) => g.eco().ledger.find((t: any) => t.category === '借款')
  /** 拒絕的理由；做成了是空字串 */
  const inst = (g: ReturnType<typeof stage>, type: string, tx: string) => {
    const r = runInstant(g.s, { type, params: { tx } })
    return r.ok ? '' : String(r.reason)
  }

  it('正文補繳逾期沒扣到的：照收', async () => {
    const g = stage(0)
    await g.told(PHONE)
    await g.month()
    expect(g.eco().bills).toHaveLength(1)
    await g.told(cmd('earn', { amount: 300, what: '打賞', account: 'bank' }), cmd('repay', { debt: '手機行', amount: 300, account: 'bank' }))
    expect(g.eco().bills).toEqual([])
    expect(owed(g)).toBe(600)
    check(g.s)
  })

  it('退掉的那一期正文又寫付了：照收', async () => {
    const g = stage(5000)
    await g.told(PHONE)
    await g.month()
    inst(g, 'refund_tx', taken(g)[0].id)
    await g.told(cmd('repay', { debt: '手機行', amount: 300, account: 'bank' }))
    expect(owed(g)).toBe(600)
    check(g.s)
  })

  it('退掉一期、之後扣完了：取消退款拒絕，不會多付', async () => {
    const g = stage(5000)
    await g.told(PHONE)
    for (let i = 0; i < 3; i++) await g.month()
    const last = taken(g).at(-1).id
    inst(g, 'refund_tx', last)
    await g.month()
    expect(owed(g)).toBe(0)
    expect(inst(g, 'cancel_refund', last)).toContain('多付')
    expect(g.bal()).toBe(5000 - 900)
    check(g.s)
  })

  it('一輪扣兩期：先撤哪一期都只加回那一期', async () => {
    for (const first of [0, 1]) {
      const g = stage(5000)
      await g.told(PHONE)
      await g.waitTo(g.s.state.time + 62 * 1440)
      expect(owed(g)).toBe(300)
      const lines = turnChanges(g.s).filter((l) => l.text.startsWith('分期扣款'))
      expect(undoChange(g.s, lines[first]!.eventId).ok).toBe(true)
      expect(owed(g)).toBe(600)
      expect(undoChange(g.s, lines[1 - first]!.eventId).ok).toBe(true)
      expect(owed(g)).toBe(900)
      expect(g.bal()).toBe(5000)
      check(g.s)
    }
  })

  it('同一輪借錢又扣一期：撤銷借款再撤那一期，欠款不會回來', async () => {
    const g = stage(5000)
    await g.ui([cmd('borrow', { from: '老周', amount: 900, agreed: true, account: 'bank', via: 'bank', per: 300, times: 3 }), cmd('wait', { minutes: 32 * 1440 })])
    const line = (re: RegExp) => turnChanges(g.s).find((l) => re.test(l.text))!.eventId
    expect(undoChange(g.s, line(/借了/)).ok).toBe(true)
    expect(undoChange(g.s, line(/分期扣款/)).ok).toBe(true)
    expect(g.eco().debts).toEqual([])
    expect(g.bal()).toBe(5000)
    check(g.s)
  })

  it('退分期、退借款、取消分期、取消借款：欠 600', async () => {
    const g = stage(5000)
    await g.told(LOAN)
    await g.month()
    const [t, l] = [taken(g)[0].id, loan(g).id]
    inst(g, 'refund_tx', t)
    inst(g, 'refund_tx', l)
    inst(g, 'cancel_refund', t)
    inst(g, 'cancel_refund', l)
    expect(owed(g)).toBe(600)
    expect(g.bal()).toBe(5000 + 900 - 300)
    check(g.s)
  })

  // 性質：任意順序退款、取消、撤銷、自己還、逾期、過日子，每一步欠款＋付掉的＝總額；跑到完總付款等於總額
  it('隨機順序（固定種子）：欠款加已付永遠是總額，走完總付款等於總額', async () => {
    const random = (seed: number) => () => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const seen = new Set<string>()
    for (let seed = 1; seed <= 40; seed++) {
      const r = random(seed)
      const pick = <T,>(list: T[]) => list[Math.floor(r() * list.length)]
      const g = stage(5000)
      const borrowed = seed % 2 === 0
      await g.told(borrowed ? LOAN : PHONE)
      const done: string[] = []
      const paid = () => taken(g).reduce((n: number, t: any) => n - (t.refunded ? 0 : t.amount), 0) as number
      const invariant = () => {
        const gone = borrowed && !!loan(g).refunded
        expect(gone ? owed(g) : owed(g) + paid(), `seed ${seed}: ${done.join(' ')}`).toBe(gone ? 0 : 900)
        expect(g.eco().bills.reduce((n: number, b: any) => n + b.amount, 0)).toBeLessThanOrEqual(owed(g))
      }
      const run = (name: string, type: string, tx: any) => {
        if (tx && !inst(g, type, tx.id).length) seen.add(name)
        else if (tx && type === 'cancel_refund') seen.add('取消被拒')
      }
      for (let step = 0; step < 14; step++) {
        const op = Math.floor(r() * 10)
        done.push(String(op))
        if (op <= 1) await g.month()
        else if (op === 2) await g.waitTo(g.s.state.time + 62 * 1440)
        else if (op === 3) run('退款', 'refund_tx', pick(taken(g).filter((t: any) => !t.refunded)))
        else if (op === 4) run('取消', 'cancel_refund', pick(taken(g).filter((t: any) => t.refunded)))
        else if (op === 5 && borrowed) run(loan(g).refunded ? '取消借款退款' : '退借款', loan(g).refunded ? 'cancel_refund' : 'refund_tx', loan(g))
        else if (op === 6) {
          const line = pick(turnChanges(g.s).filter((l) => l.undoable && /分期扣款|逾期|^還/.test(l.text)))
          if (line && undoChange(g.s, line.eventId).ok) seen.add('撤銷')
        } else if (op === 7 && owed(g)) await g.ui([cmd('repay', { debt: g.eco().debts[0].creditor, amount: Math.min(owed(g), 100 + 100 * Math.floor(r() * 3)) })])
        else if (op === 8 && g.bal() > 0) {
          // 銀行卡搬空：下一期逾期
          await g.ui([cmd('transfer', { from: 'bank', to: 'cash', amount: g.bal() })])
          await g.month()
          await g.ui([cmd('transfer', { from: 'cash', to: 'bank', amount: g.bal('cash') })])
        } else if (op === 9 && g.eco().bills.length) await g.ui([cmd('pay_bill', { bill: g.eco().bills[0].id })])
        invariant()
      }
      if (borrowed && loan(g).refunded) expect(inst(g, 'cancel_refund', loan(g).id)).toBe('')
      for (let i = 0; i < 8 && owed(g); i++) {
        await g.month()
        for (const b of [...g.eco().bills]) await g.ui([cmd('pay_bill', { bill: b.id })])
        invariant()
      }
      expect(owed(g), `seed ${seed}: ${done.join(' ')}`).toBe(0)
      expect(paid()).toBe(900)
      expect(g.eco().bills).toEqual([])
      if (seed % 8 === 0) check(g.s)
    }
    // 各種操作都真的做到過
    expect([...seen].sort()).toEqual(['取消', '取消借款退款', '取消被拒', '撤銷', '退借款', '退款'])
  }, 180_000)
})

describe('做完當天領薪的工作', () => {
  const loaded = loadWorld(fullPacks() as any)
  const SHOP = { place: 'shopping_district', name: '轉角咖啡', title: '店員', pay: 30, per: 'hour', hours: 6 }
  /** 真的題材模組與世界資料；現金 cash 元（下班的錢入現金），其他帳戶沒錢；咖啡店的時薪工作（做完當天領），從薪水扣 900、三期 */
  async function hired(cash: number) {
    const told: unknown[] = []
    const world = (): World => {
      const x = structuredClone(any(loaded.world))
      x.start.modules.economy.accounts = x.start.modules.economy.accounts.map((a: any) => ({ ...a, balance: a.id === 'cash' ? cash : 0 }))
      // 沒有房租、生活費：帳上的錢只有下班領的
      x.start.modules.economy.expenses = []
      x.start.modules.economy.lifestyle = {}
      for (const t of x.modules.encounters.tables) t.chance = 0
      for (const e of x.modules.organization.events) e.chance = 0
      x.modules.phone.proactive = { ...x.modules.phone.proactive, perDay: 0 }
      for (const p of Object.values<any>(x.modules.phone.people ?? {})) delete p.perDay
      return x
    }
    const { session: s } = testSession(
      { intent: () => JSON.stringify({ commands: [] }), narration: '桌上的茶涼了，窗外有人按喇叭。'.repeat(4), extraction: () => JSON.stringify({ narrativeLine: '聊了一會兒', facts: [], commands: told.splice(0) }), summarization: '{"parts":[]}' },
      lustincity.modules as GameModule[],
      { world },
    )
    told.push(cmd('note_job', { ...SHOP, taken: true }))
    await runTurn(s, '嗯')
    told.push(cmd('owe', { to: '制服公司', amount: 900, what: '制服費', via: '薪水', per: 300, times: 3 }))
    await runTurn(s, '嗯')
    const eco = () => any(s.state.modules.economy)
    const run = (type: string, params: Record<string, unknown>) => resolveCommands(s, [any({ id: `ui.${type}.${s.state.nextSeq}`, type, params, source: 'ui', tier: 1 })], { ambient: false })
    /** 明天早上去上 hours 小時的班 */
    const shift = (hours: number) => {
      const day = Math.floor(s.state.time / 1440) + 1
      run('wait', { minutes: day * 1440 + 10 * 60 - s.state.time, activity: '過日子' })
      s.state.locationId = 'shopping_district'
      expect(run('work_shift', { job: '轉角咖啡', hours }).rejected).toEqual([])
    }
    const days = (n: number) => {
      for (let i = 0; i < n; i++) run('wait', { minutes: 1440, activity: '過日子' })
    }
    const deductions = () => s.state.events.filter((e) => e.type === 'debt_repaid' && e.payload.plan).map((e) => e.payload.amount)
    const overdue = () => s.state.events.filter((e) => e.type === 'bill_overdue').map((e) => e.summary)
    return { s, eco, shift, days, deductions, overdue }
  }

  it('領到錢時扣這個月那一期，發薪日不記「沒有薪水可扣」', async () => {
    const g = await hired(5000)
    g.shift(4)
    expect(g.deductions()).toEqual([300])
    g.shift(4)
    g.days(35)
    expect(g.overdue()).toEqual([])
    check(g.s)
  })

  it('帳戶扣不起的先等；到發薪日有多少扣多少', async () => {
    const g = await hired(0)
    g.shift(4)
    expect(g.deductions()).toEqual([])
    g.days(30)
    expect(g.deductions()).toEqual([120])
    expect(g.overdue()).toEqual(['制服公司分期逾期：薪水不夠扣（¥180）'])
    check(g.s)
  })
})
