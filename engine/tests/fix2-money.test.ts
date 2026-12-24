// 扣款漏洞第二批（dev/bugs/2026-12-24-AI-{87,88,89}.md）的重現與驗收。
// 測試自己帶經濟與療程的資料；AI-89 另外檢查魔都迷途世界包設的扣款順序。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { inventoryModule } from '../src/modules/common/inventory'
import { treatmentModule } from '../src/modules/common/treatment'
import { answerCommand } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { reextractTurn, regenerateTurn, rewindTurn, runTurn, switchVersion, turnVersions, type TurnResult } from '../src/pipeline/turn'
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

const c = (type: string, params: Record<string, unknown> = {}) => ({ type, params })

function stage(o: { cash?: number; wallet?: number; bank?: number; debts?: unknown[]; data?: unknown; food?: number } = {}) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    const data = structuredClone(any(o.data ?? ECONOMY))
    if (o.food) data.lifestyle.food = [{ id: 'free', name: '吃飯', monthly: o.food }]
    x.modules = { ...x.modules, economy: data, inventory: { items: [], marks: [] }, treatment: { clinics: { [x.start.locationId]: { prices: [100, 30000] } } } }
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
    [economyModule, inventoryModule, treatmentModule] as GameModule[],
    { world },
  )
  const play = (input: string, p: { intent?: unknown[]; extraction?: unknown[] } = {}) => {
    next.intent = [...(p.intent ?? [])]
    next.extraction = [...(p.extraction ?? [])]
    return runTurn(s, input)
  }
  const prompt = (task: string) => {
    const x = fake.calls.filter((y) => y.task === task).at(-1)!
    return `${x.system}\n${x.user}`
  }
  return { s, play, prompt, next }
}

let n = 0
/** 在同一輪直接判定一個指令 */
const send = (s: Session, source: string, type: string, params: Record<string, unknown>) =>
  resolveCommands(s, [any({ id: `x${++n}`, source, tier: 2, type, params })], { ambient: false })

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const balances = (s: Session) => Object.fromEntries((q(s, 'economy.accounts') as any[]).map((a) => [a.id, a.balance]))
const total = (s: Session) => q(s, 'economy.balance') as number
const texts = (r: TurnResult) => r.changes.map((x) => x.text)
const summaries = (s: Session, type: string) => s.state.events.filter((e) => e.type === type).map((e) => e.summary)

// ---- AI-87：故事裡寫的大額花費，直接付、通知（ADR 0068）；舊存檔裡還在等回答的付款卡照舊 ----

const BUY = () => [c('create_item', { name: '相機', price: 5000, bought: true }), c('spend', { amount: 5000, what: '相機', category: '購物' })]
const items = (s: Session) => (any(s.state.modules.inventory).items as any[]).map((i) => i.name)
const notices = (r: TurnResult) => r.changes.flatMap((x) => (x.notice ? [x.notice] : []))

describe('AI-87 故事裡的大額花費直接付', () => {
  const told = async (extraction: unknown[] = BUY(), o: Parameters<typeof stage>[0] = {}) => {
    const g = stage(o)
    const r = await g.play('看相機', { extraction })
    return { ...g, r }
  }

  it('扣一次、東西在、沒有卡、通知一則', async () => {
    const { s, r } = await told()
    expect(total(s)).toBe(7000)
    expect(items(s)).toEqual(['相機'])
    expect(s.state.pending).toEqual([])
    expect(notices(r)).toHaveLength(1)
    expect(notices(r)[0]).toContain('¥5,000')
    expect(texts(r)).toContain('花了 ¥5,000（相機），從微信、現金、銀行卡付')
    eachBranchReplays(s)
  })

  it('同一批、下一輪又寫一次：不多扣', async () => {
    const { s, play } = await told([...BUY(), c('spend', { amount: 5000, what: '相機機身', category: '購物' })])
    expect(total(s)).toBe(7000)
    await play('試拍', { extraction: [c('spend', { amount: 5000, what: '相機', category: '購物' })] })
    expect(total(s)).toBe(7000)
    eachBranchReplays(s)
  })

  it('兩件不同的同價東西：各扣各的', async () => {
    const { s } = await told([c('spend', { amount: 5000, what: '相機', category: '購物' }), c('spend', { amount: 5000, what: '包廂', category: '娛樂' })], { bank: 20000 })
    expect(total(s)).toBe(22000 - 10000)
  })

  it('錢不夠：不扣、東西收回、通知沒有付成', async () => {
    const { s, r } = await told(BUY(), { bank: 100 })
    expect(total(s)).toBe(2100)
    expect(items(s)).toEqual([])
    expect(s.state.pending).toEqual([])
    expect(notices(r).join()).toContain('沒有付成')
    eachBranchReplays(s)
  })

  it('大額還欠款直接還', async () => {
    const { s } = await told([c('repay', { debt: '信用卡', amount: 4000 })], { debts: [{ creditor: '信用卡', amount: 5000, note: '信用卡' }] })
    expect(balances(s)).toEqual({ cash: 1000, wallet: 1000, bank: 6000 })
    expect((q(s, 'economy.debts') as any[]).map((d) => d.amount)).toEqual([1000])
    eachBranchReplays(s)
  })

  it('再記一次、重生成、倒回：不會付兩次', async () => {
    const { s, next } = await told()
    next.extraction = BUY()
    await reextractTurn(s)
    expect([total(s), items(s).length]).toEqual([7000, 1])
    next.extraction = BUY()
    await regenerateTurn(s)
    expect([total(s), items(s).length]).toEqual([7000, 1])
    const [first] = turnVersions(s)
    switchVersion(s, first!.versionId)
    expect([total(s), items(s).length]).toEqual([7000, 1])
    rewindTurn(s)
    expect([total(s), items(s).length]).toEqual([12000, 0])
    eachBranchReplays(s)
  })

  it('玩家自己說要買的只扣一次', async () => {
    const { s, play } = stage()
    await play('花五千買相機', { intent: [c('spend', { amount: 5000, what: '相機' })], extraction: BUY() })
    expect(total(s)).toBe(7000)
    expect(s.state.pending).toEqual([])
    expect(items(s)).toEqual(['相機'])
  })

  it('療程訂金是大額：和 spend 同批，兩種順序都只扣一次、沒有付款卡', async () => {
    const record = c('record_treatment', { name: '鼻型微調', status: 'accepted', said: '就做這個', price: 5000, paid: 5000 })
    const spend = c('spend', { amount: 5000, what: '手術費' })
    for (const extraction of [[record, spend], [spend, record]]) {
      const { s, play } = stage()
      await play('就做這個', { extraction })
      expect(total(s)).toBe(7000)
      expect(s.state.pending).toEqual([])
    }
  })

})

describe('舊存檔裡還在等回答的付款卡', () => {
  /** 舊版出卡的那一輪：東西已經記下、錢還沒扣、卡在等回答 */
  async function card(o: Parameters<typeof stage>[0] = {}, things: [string, number][] = [['相機', 5000]]) {
    const g = stage(o)
    await g.play('看東西', { extraction: things.map(([name, price]) => c('create_item', { name, price, bought: true })) })
    // 舊版的卡：story_pay 指令放在確認請求裡
    things.forEach(([name, amount], i) => {
      const what = `付款 ¥${amount.toLocaleString('en-US')}（${name}）`
      const command = { id: `old${i}`, type: 'story_pay', tier: 2, source: 'system', params: { amount, what: name, category: '購物', kind: 'spend', turn: g.s.state.turn, items: [name] } }
      const short = amount > total(g.s)
      const request = { id: `cfold${i}`, turn: g.s.state.turn, command, title: what, summary: `故事裡花了 ¥${amount.toLocaleString('en-US')}（${name}），要付嗎？`, consequences: [`付：手上的錢少 ¥${amount.toLocaleString('en-US')}${short ? '（現在不夠，付不成）' : ''}`], unanswered: `不回答就是不付，${name}會收回` }
      g.s.kernel.withCause({ commandId: command.id, source: 'system' }, () => g.s.kernel.emit(any(g.s), 'confirmation_requested', { request }))
    })
    const answer = (ans: 'confirm' | 'decline', p: { extraction?: unknown[] } = {}, s = g.s) => {
      g.next.extraction = [...(p.extraction ?? [])]
      return runTurn(s, '', { commands: [answerCommand(s.state.pending[0]!.id, ans)] })
    }
    return { ...g, answer }
  }
  const AGAIN = [c('spend', { amount: 5000, what: '相機', category: '購物' })]

  it('按確認扣一次；那一輪萃取又寫一次不多扣', async () => {
    const { s, answer } = await card()
    expect(total(s)).toBe(12000)
    expect(s.state.pending.map((p) => p.title)).toEqual(['付款 ¥5,000（相機）'])
    const r = await answer('confirm', { extraction: AGAIN })
    expect(balances(s)).toEqual({ cash: 0, wallet: 0, bank: 7000 })
    expect(items(s)).toEqual(['相機'])
    expect(s.state.pending).toEqual([])
    expect(texts(r)).toContain('花了 ¥5,000（相機），從微信、現金、銀行卡付')
    eachBranchReplays(s)
    rewindTurn(s)
    expect([total(s), s.state.pending.length]).toEqual([12000, 1])
  })

  it('按拒絕不扣，東西收回；那一輪萃取又寫一次也不記', async () => {
    const { s, answer } = await card()
    const r = await answer('decline', { extraction: AGAIN })
    expect(total(s)).toBe(12000)
    expect(items(s)).toEqual([])
    expect(s.state.pending).toEqual([])
    expect(texts(r)).toContain('沒有付錢，收回相機')
    eachBranchReplays(s)
  })

  it('沒有回答：卡作廢，不扣，東西收回', async () => {
    const { s, play } = await card()
    const r = await play('回家')
    expect(total(s)).toBe(12000)
    expect(items(s)).toEqual([])
    expect(s.state.pending).toEqual([])
    expect(texts(r)).toContain('沒有付錢，收回相機')
    eachBranchReplays(s)
  })

  it('錢不夠：卡上寫付不成；按了確認不扣，東西收回', async () => {
    const { s, answer } = await card({ bank: 100 })
    expect(s.state.pending[0]!.consequences[0]).toContain('現在不夠')
    const r = await answer('confirm')
    expect(total(s)).toBe(2100)
    expect(items(s)).toEqual([])
    expect(texts(r)).toContain('錢不夠，相機 ¥5,000 沒有付成')
    eachBranchReplays(s)
  })

  it('兩張卡只回答一張：另一張作廢當沒付', async () => {
    const { s, answer } = await card({ bank: 20000 }, [['相機', 5000], ['手錶', 6000]])
    expect(s.state.pending).toHaveLength(2)
    await answer('confirm')
    expect(total(s)).toBe(22000 - 5000)
    expect(items(s)).toEqual(['相機'])
    eachBranchReplays(s)
  })

  it('存讀檔後卡還在，按了只扣一次', async () => {
    const g = await card()
    const s = saveAndLoad(g.s)
    expect(s.state.pending).toHaveLength(1)
    await g.answer('confirm', {}, s)
    expect(total(s)).toBe(7000)
    eachBranchReplays(s)
  })

  it('沒有按卡、自己打字付了：不重複扣，東西留著', async () => {
    const { s, play } = await card()
    await play('把相機的錢付了', { intent: [c('spend', { amount: 5000, what: '相機' })] })
    expect(total(s)).toBe(7000)
    expect(items(s)).toEqual(['相機'])
    eachBranchReplays(s)
  })
})

// ---- AI-88：療程或課程那一輪，另一筆同金額的花費照扣 ----

const COURSE = { amount: 300, what: '素描課', to: '夜間進修學院', once: true }

/** 課程扣款和一筆萃取的花費，兩種先後；回傳總共少了多少 */
function both(spend: Record<string, unknown>, chargeFirst: boolean): number {
  const { s } = stage()
  const charge = () => send(s, 'system', 'charge', COURSE)
  const pay = () => send(s, 'extraction', 'spend', { amount: 300, ...spend })
  if (chargeFirst) {
    charge()
    pay()
  } else {
    pay()
    charge()
  }
  eachBranchReplays(s)
  return 12000 - total(s)
}

describe('AI-88 同金額去重不只比金額', () => {
  const OTHER: [string, Record<string, unknown>][] = [
    ['日常類別', { what: '咖啡', category: '餐飲' }],
    ['車資', { what: '計程車', category: '交通' }],
  ]
  const SAME: [string, Record<string, unknown>][] = [
    // 使用者決定 2026-12-24：同一輪同金額就是同一筆，不看付給誰、買在哪（真的是兩件的按補記）
    ['付給別人', { what: '畫具', to: '美術用品行' }],
    ['同一個地方買的別的東西（日常類別）', { what: '畫板', category: '購物', to: '夜間進修學院' }],
    ['寫課名', { what: '素描課報名', category: '娛樂' }],
    ['只寫學費', { what: '學費', category: '購物' }],
    ['寫付款', { what: '付款' }],
    ['沒寫名目', {}],
    ['名目不同、付給同一個地方、沒有類別：分不出來，當同一筆', { what: '美術班', to: '進修學院' }],
    ['名目不同、什麼都沒寫：分不出來，當同一筆', { what: '美術班' }],
  ]
  for (const first of [true, false]) {
    for (const [label, spend] of OTHER) it(`另一筆照扣（${first ? '扣款在前' : '花費在前'}）：${label}`, () => expect(both(spend, first)).toBe(600))
    for (const [label, spend] of SAME) it(`同一筆只扣一次（${first ? '扣款在前' : '花費在前'}）：${label}`, () => expect(both(spend, first)).toBe(300))
  }

  it('同金額兩筆扣款、兩筆換了寫法的花費：各抵一筆；多出來的別的花費照扣', () => {
    for (const order of [
      ['學費', '鼻型微調訂金', '咖啡'],
      ['咖啡', '鼻型微調訂金', '學費'],
    ]) {
      const { s } = stage()
      send(s, 'system', 'charge', COURSE)
      send(s, 'system', 'charge', { amount: 300, what: '鼻型微調', once: true })
      for (const what of order) send(s, 'extraction', 'spend', { amount: 300, what, ...(what === '咖啡' ? { category: '餐飲' } : {}) })
      expect(12000 - total(s), order.join()).toBe(900)
    }
  })

  it('療程訂金和同一輪同金額的車資：兩筆都扣；換個名目寫的訂金只扣一次', async () => {
    const card = { name: '鼻型微調', status: 'accepted', said: '就做這個', price: 2000, paid: 2000 }
    const a = stage()
    await a.play('就做這個', { extraction: [c('record_treatment', card), c('spend', { amount: 2000, what: '回家的車', category: '交通' })] })
    expect(12000 - total(a.s)).toBe(4000)
    const b = stage()
    await b.play('就做這個', { extraction: [c('record_treatment', card), c('spend', { amount: 2000, what: '手術費' })] })
    expect(12000 - total(b.s)).toBe(2000)
  })

  it('同金額的別的花費先扣、錢只夠一筆：療程記成帳單，不算已付', async () => {
    const { s, play } = stage({ cash: 0, wallet: 0, bank: 2500 })
    await play('就做這個', { intent: [c('spend', { amount: 2000, what: '回家的車', category: '交通' })], extraction: [c('record_treatment', { name: '鼻型微調', status: 'accepted', said: '就做這個', price: 2000, paid: 2000 })] })
    const card = (q(s, 'treatment.items') as any[])[0]
    expect([card.paid, card.billed]).toEqual([undefined, 2000])
    expect(total(s)).toBe(500)
  })
})

// ---- AI-89：沒寫帳戶時先扣哪一個 ----

describe('AI-89 沒寫帳戶時的扣款順序', () => {
  const START = { cash: 1000, wallet: 1000, bank: 10000 }

  it('平常的花費先扣微信；不夠再依序用別的，變化行寫出每個帳戶', async () => {
    const { s, play } = stage()
    const r = await play('午餐', { extraction: [c('spend', { amount: 300, what: '午餐' })] })
    expect(balances(s)).toEqual({ ...START, wallet: 700 })
    expect(texts(r)).toContain('花了 ¥300（午餐），從微信付')
    const r2 = await play('買鞋', { extraction: [c('spend', { amount: 900, what: '鞋' })] })
    expect(balances(s)).toEqual({ cash: 800, wallet: 0, bank: 10000 })
    expect(texts(r2)).toContain('花了 ¥900（鞋），從微信、現金付')
  })

  it('判定摘要寫各帳戶扣多少；變化面板只列帳戶', async () => {
    const { s, play } = stage({ debts: [{ creditor: '阿明', amount: 1500 }] })
    const r = await play('還錢、買鞋', { intent: [c('spend', { amount: 1200, what: '鞋' }), c('repay', { debt: '阿明', amount: 1500 })] })
    expect(r.brief.facts).toContain('花了 ¥1,200（鞋），從微信付 ¥1,000、從現金付 ¥200')
    expect(r.brief.facts).toContain('還清阿明 ¥1,500，從銀行卡付')
    expect(texts(r)).toContain('花了 ¥1,200（鞋），從微信、現金付')
    const fine = send(s, 'system', 'charge', { amount: 900, what: '罰款', order: 'fine' })
    expect(fine.facts).toEqual(['花了 ¥900（罰款），從現金付 ¥800、從銀行卡付 ¥100'])
  })

  it('帳單、還欠款、帶 bill 的扣款先扣銀行卡；罰款維持現金優先；其他扣款照平常', () => {
    const { s } = stage({ debts: [{ creditor: '信用卡', amount: 5000, note: '信用卡' }] })
    send(s, 'system', 'add_expense', { name: '網路費', amount: 100, every: 'month', account: 'cash' })
    send(s, 'intent', 'repay', { debt: '信用卡', amount: 500 })
    expect(balances(s)).toEqual({ ...START, bank: 9500 })
    send(s, 'system', 'charge', { amount: 500, what: '押金', order: 'bill' })
    expect(balances(s)).toEqual({ ...START, bank: 9000 })
    send(s, 'system', 'charge', { amount: 200, what: '罰款', order: 'fine' })
    expect(balances(s)).toEqual({ cash: 800, wallet: 1000, bank: 9000 })
    send(s, 'system', 'charge', { amount: 100, what: '課本' })
    expect(balances(s)).toEqual({ cash: 800, wallet: 900, bank: 9000 })
  })

  it('pay_bill 沒指定帳戶先扣銀行卡，那一行寫出帳戶', () => {
    const { s } = stage()
    // 全部帳戶都付不出的系統扣款記成帳單，再存錢進來付
    send(s, 'system', 'charge', { amount: 20000, what: '房租' })
    send(s, 'system', 'earn', { amount: 20000, what: '匯款', account: 'bank' })
    send(s, 'intent', 'pay_bill', { bill: '房租' })
    expect(balances(s)).toEqual({ ...START, bank: 10000 })
    expect(summaries(s, 'bill_paid')).toEqual(['繳清房租 ¥20,000，從銀行卡付'])
  })

  it('生活費算平常的花費', async () => {
    const { s, play } = stage({ food: 3000 })
    await play('睡到隔天', { intent: [c('wait', { minutes: 24 * 60, activity: '休息' })] })
    expect(balances(s)).toEqual({ ...START, wallet: 900 })
    expect(summaries(s, 'living_charged')).toEqual(['生活費 ¥100（1 天），從微信付'])
  })

  it('寫了帳戶照寫的；轉帳（提款）照常', () => {
    const { s } = stage()
    send(s, 'extraction', 'spend', { amount: 300, what: '午餐', account: 'cash' })
    send(s, 'intent', 'transfer', { from: 'bank', to: 'cash', amount: 1000 })
    expect(balances(s)).toEqual({ cash: 1700, wallet: 1000, bank: 9000 })
  })

  it('順序是世界資料：沒寫 billOrder 是銀行卡在前、其他照 payOrder；沒寫 fineOrder 照 payOrder', () => {
    const { billOrder: _b, fineOrder: _f, ...data } = ECONOMY
    const { s } = stage({ data: { ...data, payOrder: ['cash', 'wallet', 'bank'] }, bank: 100 })
    send(s, 'system', 'charge', { amount: 500, what: '押金', order: 'bill' })
    expect(balances(s)).toEqual({ cash: 600, wallet: 1000, bank: 0 })
    send(s, 'system', 'charge', { amount: 100, what: '罰款', order: 'fine' })
    expect(balances(s)).toEqual({ cash: 500, wallet: 1000, bank: 0 })
  })

  it('魔都迷途：平常先微信再銀行卡、生活費先動現金才動銀行卡（房租從那裡扣）、帳單先銀行卡、罰款維持現金在前', () => {
    const { session: s } = testSession({}, [economyModule as GameModule])
    const data = any(s.world.modules).economy
    expect([data.payOrder, data.livingOrder, data.billOrder, data.fineOrder]).toEqual([
      ['wallet', 'bank', 'cash'],
      ['wallet', 'cash', 'bank'],
      ['bank', 'wallet', 'cash'],
      ['cash', 'wallet', 'bank'],
    ])
  })

  it('意圖解析與萃取的說明：帳戶必填；付錢沒說挑合理的，收錢沒說填「沒說」', async () => {
    const { play, prompt } = stage()
    await play('看看')
    expect(prompt('extraction')).toContain('掃碼、手機支付是電子錢包，刷卡、轉帳是銀行卡，付現、收現是現金')
    for (const task of ['intent', 'extraction']) {
      expect(prompt(task), task).toContain('沒說就挑合理、餘額夠的')
      expect(prompt(task), task).toContain('沒寫怎麼給就填「沒說」')
    }
  })

  it('收錢沒寫帳戶入平常花錢先用的那一個；系統記的照舊入現金', () => {
    const { s } = stage()
    send(s, 'extraction', 'earn', { amount: 200, what: '紅包' })
    expect(balances(s)).toEqual({ cash: 1000, wallet: 1200, bank: 10000 })
    send(s, 'system', 'earn', { amount: 200, what: '結清' })
    expect(balances(s)).toEqual({ cash: 1200, wallet: 1200, bank: 10000 })
  })
})
