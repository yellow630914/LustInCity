// AI-111 的保險：這一輪借到手的錢，萃取又寫成收入或欠款時不再記（真 AI 重送 60 次沒有多記，錢錯的代價大所以照擋）。

import { describe, expect, it } from 'vitest'
import { economyModule } from '../src/modules/common/economy'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any
const c = (type: string, params: Record<string, unknown> = {}) => ({ type, params })

const ECONOMY = {
  currency: { prefix: '¥', suffix: '' },
  payOrder: ['wallet', 'cash', 'bank'],
  billOrder: ['bank', 'wallet', 'cash'],
  fineOrder: ['cash', 'wallet', 'bank'],
  lifestyle: { food: [{ id: 'free', name: '不花錢', monthly: 0 }] },
  lifestyleNames: { food: '飲食' },
  majorAmount: 3000,
  overdueStress: 10,
  wealthBands: [{ min: 0, label: '身無分文' }],
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
}

function stage() {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.modules = { ...x.modules, economy: ECONOMY }
    const accounts = [{ id: 'cash', name: '現金', kind: 'cash', balance: 100 }]
    x.start.modules = { ...x.start.modules, economy: { accounts, expenses: [], debts: [], lifestyle: { food: 'free' } } }
    return x
  }
  const { session: s } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '兩萬到帳了。',
      extraction: () => JSON.stringify({ narrativeLine: '借到錢', facts: [], commands: next.extraction.splice(0) }),
    },
    [economyModule],
    { world },
  )
  const play = (input: string, p: { intent?: unknown[]; extraction?: unknown[] } = {}) => {
    next.intent = [...(p.intent ?? [])]
    next.extraction = [...(p.extraction ?? [])]
    return runTurn(s, input)
  }
  const eco = () => any(s.state.modules.economy)
  const cash = () => eco().accounts[0].balance - 100
  const debts = () => eco().debts.map((d: any) => [d.creditor, d.amount])
  return { s, play, eco, cash, debts }
}

const borrow = (from = '沈曼琳', amount = 5000) => c('borrow', { from, amount, agreed: true })
const earn = (amount: number, from?: string, what = '收款') => c('earn', { amount, what, ...(from ? { from } : {}) })
const owe = (amount: number, to: string, what = '借的錢') => c('owe', { to, amount, what })

describe('借到的錢不記兩次', () => {
  it('萃取又寫收入（同一人、或沒寫是誰給的）：不進帳；重播一致', async () => {
    for (const x of [earn(5000, '沈曼琳'), earn(5000, '曼琳'), earn(5000), earn(5000, undefined, '借款到帳')]) {
      const g = stage()
      const r = await g.play('好，借五千', { intent: [borrow()], extraction: [x] })
      expect(g.cash(), JSON.stringify(x.params)).toBe(5000)
      expect(r.rejected.join()).toContain('這一筆已經記過了')
      eachBranchReplays(g.s)
    }
  })

  it('萃取又寫欠款（同一人、同金額）：只有一筆欠款', async () => {
    for (const x of [owe(5000, '沈曼琳'), owe(5000, '曼琳', '下個月還她')]) {
      const g = stage()
      await g.play('好，借五千', { intent: [borrow()], extraction: [x] })
      expect(g.debts(), JSON.stringify(x.params)).toEqual([['mate_shen', 5000]])
      expect(g.cash()).toBe(5000)
      eachBranchReplays(g.s)
    }
  })

  it('貸款公司的名稱、經辦人的名字不一樣：名目寫借款、貸款的也擋', async () => {
    const g = stage()
    await g.play('我簽', { intent: [borrow('快捷小額貸款公司', 20000)], extraction: [earn(20000, '魏經理', '貸款到帳'), owe(20000, '快捷小額貸款', '分期借款'), owe(20000, '魏經理', '向公司借款')] })
    // 欠款一筆抵一筆：第二筆照記
    expect(g.cash()).toBe(20000)
    expect(g.debts()).toEqual([['快捷小額貸款公司', 20000], ['魏經理', 20000]])
  })

  it('一筆抵一筆：收入、欠款各抵一次，第二筆照記', async () => {
    const g = stage()
    await g.play('好，借五千', { intent: [borrow()], extraction: [earn(5000, '沈曼琳'), earn(5000, '沈曼琳'), owe(5000, '沈曼琳')] })
    expect(g.cash()).toBe(10000)
    expect(g.debts()).toEqual([['mate_shen', 5000]])
  })

  it('別人的、金額不同的、玩家自己說收到的、下一輪的：照記', async () => {
    const g = stage()
    await g.play('借五千，順便收稿費', { intent: [borrow()], extraction: [earn(5000, '周以寧', '稿費'), earn(300, '沈曼琳'), owe(5000, '周以寧', '道具錢'), owe(300, '沈曼琳', '幫忙代墊')] })
    expect(g.cash()).toBe(10300)
    expect(g.debts()).toEqual([['mate_shen', 5000], ['roommate_zhou', 5000], ['mate_shen', 300]])
    const said = stage()
    await said.play('借五千，再收她還的五千', { intent: [borrow(), earn(5000, '沈曼琳', '沈曼琳還款')] })
    expect(said.cash()).toBe(10000)
    await said.play('收款', { extraction: [earn(5000, '沈曼琳')] })
    expect(said.cash()).toBe(15000)
  })

  it('別人還主角的錢不算借款（名目寫收回、還款）', async () => {
    const g = stage()
    await g.play('好，借五千', { intent: [borrow()], extraction: [earn(5000, '周以寧', '收回借款'), ] })
    expect(g.cash()).toBe(10000)
  })
})
