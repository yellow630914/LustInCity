// 第一批錯誤的錢四項（dev/bugs/2026-12-23-AI-{01,07,52,84}.md）的重現與驗收。
// 測試自己帶經濟、物品與療程的資料，不依賴魔都迷途的世界包。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { inventoryModule } from '../src/modules/common/inventory'
import { treatmentModule } from '../src/modules/common/treatment'
import { answerCommand, undoChange } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn, type TurnResult } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any

const ECONOMY = {
  currency: { prefix: '¥', suffix: '' },
  payOrder: ['cash', 'wallet', 'bank'],
  lifestyle: { food: [{ id: 'free', name: '不花錢', monthly: 0 }] },
  lifestyleNames: { food: '飲食' },
  majorAmount: 3000,
  overdueStress: 10,
  wealthBands: [{ min: 0, label: '身無分文' }],
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
}

const c = (type: string, params: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ type, params, ...extra })

function stage(o: { cash?: number; wallet?: number; bank?: number; debts?: unknown[]; clinic?: boolean } = {}) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.modules = { ...x.modules, economy: ECONOMY, inventory: { items: [], marks: [] }, treatment: { clinics: o.clinic ? { [x.start.locationId]: { prices: [3000, 30000] } } : {} } }
    const accounts = [
      { id: 'cash', name: '現金', kind: 'cash', balance: o.cash ?? 600 },
      { id: 'wallet', name: '微信', kind: 'wallet', balance: o.wallet ?? 1400 },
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
    [economyModule, inventoryModule, treatmentModule] as GameModule[],
    { world },
  )
  const play = (input: string, p: { intent?: unknown[]; extraction?: unknown[] } = {}) => {
    next.intent = [...(p.intent ?? [])]
    next.extraction = [...(p.extraction ?? [])]
    return runTurn(s, input)
  }
  const ui = (...commands: { type: string; params?: Record<string, unknown> }[]) => runTurn(s, '', { commands })
  const prompt = (task: string) => {
    const x = fake.calls.filter((y) => y.task === task).at(-1)!
    return `${x.system}\n${x.user}`
  }
  return { s, play, ui, prompt }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const balances = (s: Session) => Object.fromEntries((q(s, 'economy.accounts') as any[]).map((a) => [a.id, a.balance]))
const debts = (s: Session) => q(s, 'economy.debts') as any[]
const itemNames = (s: Session) => (q(s, 'inventory.items') as any[]).map((i) => i.name)
const texts = (r: TurnResult) => r.changes.map((x) => x.text)
const unpaidLines = (r: TurnResult) => texts(r).filter((t) => t.includes('沒有記到付款'))

// ---- AI-07：指定的帳戶錢不夠，改從有錢的帳戶付 ----

describe('AI-07 付款的帳戶不夠時改從有錢的帳戶付', () => {
  const EGGS = [c('create_item', { name: '雞蛋', price: 30, bought: true }), c('spend', { amount: 30, what: '雞蛋', account: 'wallet' })]

  it('微信 0、正文寫微信付款：東西到手、錢從現金扣，變化行寫現金', async () => {
    const { s, play } = stage({ wallet: 0 })
    const r = await play('去買雞蛋', { extraction: EGGS })
    expect(r.rejected).toEqual([])
    expect(itemNames(s)).toContain('雞蛋')
    expect(balances(s)).toEqual({ cash: 570, wallet: 0, bank: 10000 })
    expect(texts(r)).toContain('花了 ¥30（雞蛋），微信不夠，改從現金付')
    expect(unpaidLines(r)).toEqual([])
  })

  it('指定的帳戶只夠一部分：先扣它，剩下的照付款順序；撤銷照原樣退回', async () => {
    const { s, play } = stage({ cash: 100, wallet: 50, bank: 1000 })
    const r = await play('叫車', { intent: [c('spend', { amount: 300, what: '車錢', account: 'wallet' })] })
    expect(balances(s)).toEqual({ cash: 0, wallet: 0, bank: 850 })
    const line = r.changes.find((x) => x.text.startsWith('花了 ¥300'))!
    expect(undoChange(s, line.eventId).ok).toBe(true)
    expect(balances(s)).toEqual({ cash: 100, wallet: 50, bank: 1000 })
  })

  it('全部加起來不夠才拒絕；canPay 和 spend 一致', async () => {
    const { s, play } = stage({ cash: 100, wallet: 0, bank: 200 })
    expect(q(s, 'economy.canPay', 250, 'wallet')).toBeNull()
    expect(q(s, 'economy.canPay', 500, 'wallet')).toBe('錢不夠（全部只有 ¥300）')
    const r = await play('買包', { extraction: [c('spend', { amount: 500, what: '包', account: 'wallet' })] })
    expect(r.rejected.some((x) => x.includes('錢不夠（全部只有 ¥300）'))).toBe(true)
    expect(balances(s)).toEqual({ cash: 100, wallet: 0, bank: 200 })
  })
})

// ---- AI-52：還欠款沒有指定帳戶時先扣銀行卡，變化行寫帳戶 ----

describe('AI-52 還欠款先扣銀行卡', () => {
  const CARD = [{ creditor: '信用卡', amount: 21600, note: '信用卡' }]

  it('還一期：只扣銀行卡，變化行寫從銀行卡付', async () => {
    const { s, play } = stage({ debts: CARD })
    const r = await play('先還這一期的 1,800', { intent: [c('repay', { debt: '信用卡', amount: 1800 })] })
    expect(balances(s)).toEqual({ cash: 600, wallet: 1400, bank: 8200 })
    expect(texts(r)).toContain('還信用卡 ¥1,800（還欠 ¥19,800），從銀行卡付')
  })

  it('銀行卡不夠：剩下的照付款順序，變化行寫出兩個帳戶', async () => {
    const { s, play } = stage({ bank: 1000, debts: CARD })
    const r = await play('先還這一期的 1,800', { extraction: [c('repay', { debt: '信用卡', amount: 1800 })] })
    expect(balances(s)).toEqual({ cash: 0, wallet: 1200, bank: 0 })
    expect(texts(r)).toContain('還信用卡 ¥1,800（還欠 ¥19,800），從銀行卡、現金、微信付')
  })

  it('指定了帳戶照指定的；不夠時先扣它、再銀行卡', async () => {
    const { s, play } = stage({ debts: CARD })
    await play('用微信還', { intent: [c('repay', { debt: '信用卡', amount: 1000, account: 'wallet' })] })
    expect(balances(s)).toEqual({ cash: 600, wallet: 400, bank: 10000 })
    await play('用微信還', { intent: [c('repay', { debt: '信用卡', amount: 1000, account: 'wallet' })] })
    expect(balances(s)).toEqual({ cash: 600, wallet: 0, bank: 9400 })
  })

  it('系統替欠款扣款（charge 帶 debt）也先扣銀行卡；沒帶 debt 的照原本順序', () => {
    const { s } = stage({ debts: CARD })
    const id = debts(s)[0].id
    resolveCommands(s, [any({ id: 'x1', source: 'system', tier: 2, type: 'charge', params: { amount: 500, what: '信用卡', debt: id } })], { ambient: false })
    expect(balances(s)).toEqual({ cash: 600, wallet: 1400, bank: 9500 })
    resolveCommands(s, [any({ id: 'x2', source: 'system', tier: 2, type: 'charge', params: { amount: 500, what: '押金' } })], { ambient: false })
    expect(balances(s)).toEqual({ cash: 100, wallet: 1400, bank: 9500 })
  })
})

// ---- AI-84：療程的錢 ----

const NOSE = '鼻型微調'
const SENTENCE = '療程的錢（訂金、付清、分期）不要送 spend：只送 accept_treatment，付了多少等正文寫完再記。'
const SAID = '我決定做鼻型微調，今天先付兩千'
const rec = (params: Record<string, unknown>) => c('record_treatment', params)
const PROPOSED = { name: NOSE, status: 'proposed', effect: '山根高一點', parts: ['expression'], price: 18800 }
const DEPOSIT = { ...PROPOSED, status: 'accepted', said: SAID, paid: 2000 }

async function proposed(o: Parameters<typeof stage>[0] = {}) {
  const st = stage({ bank: 100000, cash: 0, wallet: 0, clinic: true, ...o })
  await st.play('問問看', { extraction: [rec(PROPOSED)] })
  return st
}

describe('AI-84 療程訂金', () => {
  it('意圖解析的療程說明最後寫明：療程的錢不送 spend', async () => {
    const st = await proposed()
    expect(st.prompt('intent')).toContain(`（不要用 add_calendar_entry）。\n${SENTENCE}`)
  })

  it('意圖解析只送接受、萃取記付款與欠款：扣訂金、剩下的是欠款（寫錯的金額照總價改正）', async () => {
    const { s, play } = await proposed()
    const r = await play(SAID, { intent: [c('accept_treatment', { treatment: NOSE })], extraction: [rec(DEPOSIT), c('owe', { to: '診所', amount: 17776, what: `${NOSE}尾款` })] })
    expect(balances(s).bank).toBe(98000)
    expect(debts(s).map((d) => d.amount)).toEqual([16800])
    expect(texts(r)).toContain('花了 ¥2,000（鼻型微調），從銀行卡付')
  })

  it('確認卡還沒回答：不扣錢；按下確認之後付的才扣', async () => {
    const { s, play, ui } = await proposed()
    const r = await play(SAID, { intent: [c('accept_treatment', { treatment: NOSE }, { ask: true })], extraction: [rec(DEPOSIT)] })
    expect(r.pending).toHaveLength(1)
    expect(balances(s).bank).toBe(100000)
    await ui(answerCommand(r.pending[0]!.id, 'confirm'))
    await play('付訂金', { extraction: [rec({ name: NOSE, paid: 2000 })] })
    expect(balances(s).bank).toBe(98000)
    eachBranchReplays(s)
  })
})

// ---- AI-01：買到東西一定同時記付款；沒記到時變化面板提醒 ----

const BOUGHT = c('create_item', { name: '洗衣精', price: 39, bought: true })

describe('AI-01 買到的東西要有付款', () => {
  it('萃取說明寫明：買到的 create_item 寫 bought，一定同時送 spend 或 owe；沒結帳的兩個都不記', async () => {
    const { play, prompt } = stage()
    await play('看看')
    const p = prompt('extraction')
    expect(p).toContain('花錢買到的')
    expect(p).toContain('bought: true')
    expect(p).toContain('一定同時送')
    expect(p).toContain('還沒結帳')
    // 正文順手寫的小錢（併入 AI-01）
    expect(p).toContain('金額再小也記')
  })

  it('萃取寫買到、沒寫付款：東西照收、錢不動，變化面板提醒', async () => {
    const { s, play } = stage()
    const r = await play('買洗衣精', { extraction: [BOUGHT] })
    expect(itemNames(s)).toContain('洗衣精')
    expect(balances(s)).toEqual({ cash: 600, wallet: 1400, bank: 10000 })
    expect(unpaidLines(r)).toEqual(['「洗衣精」沒有記到付款'])
    eachBranchReplays(s)
  })

  it('有付款就不提醒：spend 寫在前面或後面、owe、意圖解析已經付了', async () => {
    const spend = c('spend', { amount: 39, what: '洗衣精' })
    const cases = [
      { extraction: [BOUGHT, spend] },
      { extraction: [spend, BOUGHT] },
      { extraction: [BOUGHT, c('owe', { to: '小賣部', amount: 39, what: '洗衣精' })] },
      { intent: [spend], extraction: [BOUGHT] },
    ]
    for (const p of cases) {
      const { play } = stage()
      expect(unpaidLines(await play('買洗衣精', p))).toEqual([])
    }
  })

  it('撿到、別人給的（有價錢、沒寫 bought）不提醒', async () => {
    const { play } = stage()
    const r = await play('撿起來', { extraction: [c('create_item', { name: '打火機', price: 20, from: '地上撿的' }), c('create_item', { name: '香水', price: 500, from: '客人' })] })
    expect(unpaidLines(r)).toEqual([])
  })
})
