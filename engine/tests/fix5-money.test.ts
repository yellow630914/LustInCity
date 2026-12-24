// 扣款漏洞第二批的審查發現（AI-87）：沒付要收回哪幾樣、同一筆錢只付一次、正文知道沒付、東西脫手照價扣。
// 正文寫的大額花費現在直接付（ADR 0068）：收回哪幾樣在錢不夠時決定；付款卡只剩舊存檔裡還在等回答的。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { contractModule } from '../src/modules/common/contract'
import { economyModule } from '../src/modules/common/economy'
import { inventoryModule } from '../src/modules/common/inventory'
import { answerCommand } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx } from '../src/pipeline/session'
import { runTurn, type TurnResult } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any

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

const lease = (id: string, rent: number, deposit: number) => ({
  id,
  kind: 'lease',
  title: `${id} 租約`,
  clauses: [
    { number: '1', type: 'rent', text: '月租 {amount} 元，先付 {prepay} 個月', params: { amount: rent, prepay: 1 } },
    { number: '2', type: 'deposit', text: '押金 {amount} 元', params: { amount: deposit } },
  ],
})

const c = (type: string, params: Record<string, unknown> = {}) => ({ type, params })

function stage(o: { cash?: number; wallet?: number; bank?: number; debts?: unknown[]; lease?: [number, number] } = {}) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.modules = { ...x.modules, economy: structuredClone(ECONOMY), inventory: { items: [], marks: [] } }
    if (o.lease) x.modules.contract = { templates: [lease('t_room', ...o.lease)] }
    const accounts = [
      { id: 'cash', name: '現金', kind: 'cash', balance: o.cash ?? 1000 },
      { id: 'wallet', name: '微信', kind: 'wallet', balance: o.wallet ?? 1000 },
      { id: 'bank', name: '銀行卡', kind: 'bank', balance: o.bank ?? 10000 },
    ]
    x.start.modules = { economy: { accounts, expenses: [], debts: o.debts ?? [], lifestyle: { food: 'free' } }, inventory: { containers: [], items: [] } }
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她照著話做了。',
      extraction: () => JSON.stringify({ narrativeLine: '做了一件事', facts: [], commands: next.extraction.splice(0) }),
    },
    [economyModule, inventoryModule, ...(o.lease ? [contractModule as GameModule] : [])] as GameModule[],
    { world },
  )
  const play = (input: string, p: { intent?: unknown[]; extraction?: unknown[]; commands?: unknown[] } = {}) => {
    next.intent = [...(p.intent ?? [])]
    next.extraction = [...(p.extraction ?? [])]
    return runTurn(s, input, p.commands ? { commands: any(p.commands) } : undefined)
  }
  const answer = (a: 'confirm' | 'decline', extraction: unknown[] = []) => play('', { extraction, commands: [answerCommand(s.state.pending[0]!.id, a)] })
  const prompt = (task: string) => {
    const x = fake.calls.filter((y) => y.task === task).at(-1)!
    return `${x.system}\n${x.user}`
  }
  return { s, play, answer, prompt }
}

const q = (g: ReturnType<typeof stage>, name: string, ...args: unknown[]) => any(moduleCtx(g.s)).query(name, ...args)
const total = (g: ReturnType<typeof stage>) => q(g, 'economy.balance') as number
const debts = (g: ReturnType<typeof stage>) => (q(g, 'economy.debts') as any[]).map((d) => d.amount)
const items = (g: ReturnType<typeof stage>) => (any(g.s.state.modules.inventory).items as any[]).map((i) => i.name)
const consequences = (g: ReturnType<typeof stage>) => (g.s.state.pending[0] as any).consequences as string[]
const texts = (r: TurnResult) => r.changes.map((x) => x.text)

const item = (name: string, price: number, bought: unknown = true) => c('create_item', { name, price, ...(bought === false ? {} : { bought }) })
const spend = (amount: number, what: string, category = '購物') => c('spend', { amount, what, category })
const BUY = () => [item('相機', 5000), spend(5000, '相機')]

/** 舊存檔裡還在等回答的付款卡：買的東西已經記下，大額的花費或還款在卡上等著（story_pay） */
async function card(extraction: unknown[], o: Parameters<typeof stage>[0] = {}) {
  const g = stage(o)
  const cmds = extraction as { type: string; params: Record<string, any> }[]
  const large = cmds.filter((x) => (x.type === 'spend' || x.type === 'repay') && x.params.amount >= ECONOMY.majorAmount)
  await g.play('做事', { extraction: cmds.filter((x) => !large.includes(x)) })
  const bought = cmds.flatMap((x) => (x.type === 'create_item' && x.params.bought ? [x.params.name as string] : []))
  large.forEach((x, i) => {
    const amount = x.params.amount as number
    const repay = x.type === 'repay'
    const debt = repay ? (q(g, 'economy.debts') as any[]).find((d) => d.creditor === x.params.debt || d.id === x.params.debt)! : undefined
    const params = repay ? { kind: 'repay', debt: debt.id, amount, turn: g.s.state.turn } : { ...x.params, kind: 'spend', turn: g.s.state.turn, items: bought }
    const command = { id: `old${i}`, type: 'story_pay', tier: 2, source: 'system', params }
    const request = { id: `cfold${i}`, turn: g.s.state.turn, command, title: `付款 ¥${amount}`, summary: `要付 ¥${amount} 嗎？`, consequences: [] }
    g.s.kernel.withCause({ commandId: command.id, source: 'system' }, () => g.s.kernel.emit(any(g.s), 'confirmation_requested', { request }))
  })
  expect(g.s.state.pending).toHaveLength(1)
  return g
}

describe('沒付要收回哪幾樣：錢不夠時決定', () => {
  /** 大額的付不起（共 ¥2,100）、小額的付得起 */
  const POOR = { bank: 100 }
  const PAID_APART = () => [item('面膜', 100), spend(100, '面膜'), spend(5000, '美容護理套餐', '娛樂')]
  const told = async (extraction: unknown[], o: Parameters<typeof stage>[0] = POOR) => {
    const g = stage(o)
    await g.play('做事', { extraction })
    expect(g.s.state.pending).toEqual([])
    eachBranchReplays(g.s)
    return g
  }

  it('已經另外付過的東西不收', async () => {
    const g = await told(PAID_APART())
    expect(items(g)).toEqual(['面膜'])
    expect(total(g)).toBe(2000)
  })

  it('禮物與付過的不收；名目剛好含著它的名字也一樣', async () => {
    const g = await told([item('手機', 3000, false), item('手機殼', 30), spend(30, '手機殼'), spend(4000, '新手機殼與筆電')])
    expect(items(g).sort()).toEqual(['手機', '手機殼'])
  })

  it('幾樣加起來是那一筆的金額：名目對不上也整批收回；不相干的小錢不影響', async () => {
    const g = await told([item('羊絨大衣', 5000), item('長靴', 3000), spend(8000, '商場購物'), spend(50, '打車', '交通')])
    expect(items(g)).toEqual([])
    expect(total(g)).toBe(2050)
  })

  it('bought 寫價錢：名目對不上時照價錢認', async () => {
    const g = await told([item('微單', 5200, 5000), item('面膜', 100, 100), spend(100, '面膜'), spend(5000, '商場購物')])
    expect(items(g)).toEqual(['面膜'])
  })

  it('兩筆同金額的各收各的', async () => {
    const g = await told([item('相機', 5000), item('鏡頭', 5000), spend(5000, '相機'), spend(5000, '鏡頭')])
    expect(items(g)).toEqual([])
    expect(total(g)).toBe(2100)
  })
})

describe('打字回答付款卡，同一筆只付一次', () => {
  for (const order of ['spend 先', 'answer 先']) {
    it(`花費（${order}）`, async () => {
      const g = await card(BUY())
      const x = [spend(5000, '相機'), c('answer', { requestId: g.s.state.pending[0]!.id, answer: 'confirm' })]
      await g.play('好，付', { intent: order === 'spend 先' ? x : x.reverse() })
      expect(total(g)).toBe(7000)
    })

    it(`還款（${order}）`, async () => {
      const g = await card([c('repay', { debt: '小美', amount: 4000 })], { debts: [{ creditor: '小美', amount: 9000, note: '借款' }] })
      const x = [c('repay', { debt: '小美', amount: 4000 }), c('answer', { requestId: g.s.state.pending[0]!.id, answer: 'confirm' })]
      await g.play('好，還她', { intent: order === 'spend 先' ? x : x.reverse() })
      expect(total(g)).toBe(8000)
      expect(debts(g)).toEqual([5000])
      expect(g.s.state.pending).toHaveLength(0)
    })
  }

  it('按了「付」又打字說要買', async () => {
    const g = await card(BUY())
    await g.play('好，付錢買相機', { intent: [spend(5000, '相機')], commands: [answerCommand(g.s.state.pending[0]!.id, 'confirm')] })
    expect(total(g)).toBe(7000)
    expect(items(g)).toEqual(['相機'])
  })

  it('掛著時自己打字還款：卡作廢，不說沒付', async () => {
    const g = await card([c('repay', { debt: '小美', amount: 4000 })], { debts: [{ creditor: '小美', amount: 9000, note: '借款' }] })
    await g.play('還錢給小美', { intent: [c('repay', { debt: '小美', amount: 4000 })] })
    expect(total(g)).toBe(8000)
    expect(debts(g)).toEqual([5000])
    expect(g.s.state.events.filter((e) => e.type === 'story_unpaid')).toHaveLength(0)
  })

  it('付了之後另外買別的（同金額）照扣', async () => {
    const g = await card(BUY(), { bank: 20000 })
    await g.play('再買個鏡頭', { intent: [spend(5000, '鏡頭')], commands: [answerCommand(g.s.state.pending[0]!.id, 'confirm')] })
    while (g.s.state.pending.length) await g.answer('confirm')
    expect(total(g)).toBe(12000)
  })
})

describe('簽約扣的押金、預付，和正文寫的付款只付一次', () => {
  const SIGN = c('sign_contract', { offer: 't_room 租約' })
  const offer = (o: Parameters<typeof stage>[0]) => {
    const g = stage(o)
    resolveCommands(g.s, [any({ id: 'u.offer', tier: 2, source: 'system', type: 'offer_contract', params: { template: 't_room', party: '老房東' } })], { ambient: false })
    expect(q(g, 'contract.offers')).toHaveLength(1)
    return g
  }
  const sign = (g: ReturnType<typeof stage>, extraction: unknown[]) => g.play('簽約', { commands: [{ id: 'u.sign', tier: 1, source: 'ui', ...SIGN }], extraction })

  for (const [name, terms, spends] of [
    ['合計一筆', [900, 900], [spend(1800, '押金和房租', '其他')]],
    ['分兩筆', [900, 900], [spend(900, '押金', '其他'), spend(900, '房租', '其他')]],
    ['合計是大額', [3900, 7800], [spend(11700, '押金和房租', '其他')]],
  ] as const) {
    it(name, async () => {
      const g = offer({ lease: [...terms], bank: 30000 })
      const before = total(g)
      await sign(g, [...spends])
      expect(total(g)).toBe(before - terms[0] - terms[1])
      expect(g.s.state.pending).toHaveLength(0)
    })
  }

  it('正文先寫付了、之後才簽：只在簽約時扣', async () => {
    const g = offer({ lease: [3900, 7800], bank: 30000 })
    const before = total(g)
    const r = await g.play('把錢給房東', { extraction: [spend(11700, '押金和房租', '其他')] })
    expect(total(g)).toBe(before)
    expect(g.s.state.pending).toHaveLength(0)
    expect(r.rejected.join('\n')).toContain('簽約時')
    await sign(g, [])
    expect(total(g)).toBe(before - 11700)
  })

  // 使用者決定 2026-12-24：同一輪同金額就是同一筆（真的另外買的按補記）
  it('簽約那一輪另外寫了同金額的花費：當成同一筆，寫名目與金額、可以補記', async () => {
    const g = offer({ lease: [900, 900], bank: 30000 })
    const before = total(g)
    const r = await sign(g, [spend(900, '檯燈')])
    expect(total(g)).toBe(before - 1800)
    expect(r.changes).toContainEqual(expect.objectContaining({ kind: 'rejected', again: true, text: expect.stringContaining('檯燈 ¥900') }))
  })
})

describe('正文知道沒付、哪些東西沒有了', () => {
  it('拒絕那一輪', async () => {
    const g = await card(BUY())
    await g.answer('decline')
    const p = g.prompt('narration')
    expect(p).toContain('沒有付（主角這一輪決定不付）')
    expect(p).toContain('相機不在主角手上')
  })

  it('沒回答作廢那一輪；下一輪不再提', async () => {
    const g = await card(BUY())
    await g.play('走走')
    expect(g.prompt('narration')).toContain('相機不在主角手上')
    await g.play('再走走')
    expect(g.prompt('narration')).not.toContain('不在主角手上')
  })

  it('錢不夠', async () => {
    const g = await card(BUY(), { cash: 0, wallet: 0, bank: 100 })
    await g.answer('confirm')
    expect(g.prompt('narration')).toContain('錢不夠')
    expect(items(g)).toEqual([])
  })
})

describe('拒絕那一輪萃取又寫一次', () => {
  it('東西不給、錢不扣，理由寫決定不付', async () => {
    const g = await card(BUY())
    const r = await g.answer('decline', BUY())
    expect(items(g)).toEqual([])
    expect(total(g)).toBe(12000)
    expect(g.s.state.pending).toHaveLength(0)
    expect(r.rejected.join('\n')).toContain('決定不付')
    expect(r.rejected.join('\n')).not.toContain('已經記過')
  })
})

describe('卡掛著時東西脫手：沒付就照價扣', () => {
  const sell = (g: ReturnType<typeof stage>) => g.play('賣掉相機', { intent: [c('discard_item', { item: '相機' }), c('earn', { amount: 4000, what: '賣相機' })] })

  it('沒回答', async () => {
    const g = await card(BUY())
    const r = await sell(g)
    expect(total(g)).toBe(11000)
    expect(texts(r).join('\n')).toContain('相機')
    const back = saveAndLoad(g.s)
    expect(any(back.state.modules.economy)).toEqual(any(g.s.state.modules.economy))
    eachBranchReplays(g.s)
  })

  it('拒絕', async () => {
    const g = await card(BUY())
    await g.play('丟掉', { intent: [c('discard_item', { item: '相機' }), c('answer', { requestId: g.s.state.pending[0]!.id, answer: 'decline' })] })
    expect(total(g)).toBe(7000)
  })
})
