// M3-economy 的驗收測試（dev/work/M3-economy.md；06 章 §2–§5；ADR 0031 §4–8）。
// 測試自己帶資料（world.modules.economy、world.start.modules.economy），不依賴魔都迷途的世界包。
// 型別上用 any 存取狀態與指令參數（資料格式由模組自己定）。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { undoChange } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn, type CommandInput, type TurnResult } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { economyModule } from '../src/modules/common/economy'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60
/** 開局：第 1 天（9/1）09:00 */
const START = 9 * 60
/** 等到第 n 天（9/n）的 01:00 要等幾分鐘 */
const untilDay = (s: Session, n: number) => (n - 1) * DAY + 60 - s.state.time

const DATA = {
  currency: { prefix: '¥', suffix: '' },
  payOrder: ['cash', 'wallet', 'bank'],
  lifestyle: {
    food: [
      { id: 'frugal', name: '極限節約', monthly: 1200, recovery: 0.9 },
      { id: 'standard', name: '日常標準', monthly: 2500 },
    ],
    transport: [
      { id: 'public', name: '公共交通', monthly: 300 },
      { id: 'mixed', name: '公車加計程車', monthly: 800 },
    ],
  },
  lifestyleNames: { food: '飲食', transport: '交通' },
  majorAmount: 3000,
  overdueStress: 10,
  wealthBands: [
    { min: 0, label: '身無分文' },
    { min: 1, label: '捉襟見肘' },
    { min: 5000, label: '勉強過活' },
    { min: 20000, label: '手頭寬裕' },
  ],
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
}

/** 現金 300、銀行卡 2800（共 3100）；房租 2500 月底從銀行卡扣（locked）；生活費每天 50 */
const START_DATA = {
  accounts: [
    { id: 'cash', name: '現金', kind: 'cash', balance: 300 },
    { id: 'bank', name: '銀行卡', kind: 'bank', balance: 2800 },
  ],
  expenses: [{ id: 'rent', name: '房租', amount: 2500, every: 'month', dueDay: -1, account: 'bank', category: '住', locked: true }],
  lifestyle: { food: 'frugal', transport: 'public' },
}

function econSession(opts: { start?: unknown; modules?: GameModule[]; data?: unknown; plain?: boolean } = {}) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => any({ ...w, ...(opts.plain ? { calendar: undefined } : {}), modules: { economy: opts.data ?? DATA }, start: { ...w.start, modules: { economy: opts.start ?? START_DATA } } })
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她照自己的步調過了這段時間。',
      extraction: () => JSON.stringify({ narrativeLine: '過了一段時間', facts: [], commands: next.extraction.splice(0) }),
    },
    [economyModule, ...(opts.modules ?? [])],
    { world },
  )
  const play = (intent: unknown[] = [], extraction: unknown[] = [], input = '繼續') => {
    next.intent = [...intent]
    next.extraction = [...extraction]
    return runTurn(s, input)
  }
  const ui = (commands: CommandInput[], input = '按下按鈕') => runTurn(s, input, { commands })
  const wait = (minutes: number) => ui([{ type: 'wait', params: { minutes, activity: '過日子' } }], '過日子')
  return { s, fake, play, ui, wait }
}

const cmd = (type: string, params: Record<string, unknown> = {}) => ({ type, params })
const econ = (s: Session) => any(s.state.modules.economy)
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(`economy.${name}`, ...args)
const bal = (s: Session, id: string) => econ(s).accounts.find((a: any) => a.id === id)?.balance as number
const facts = (r: TurnResult) => [...r.brief.facts, ...r.record.facts]
const change = (r: TurnResult, prefix: string) => r.changes.find((c) => c.text.startsWith(prefix))
const count = (s: Session, type: string) => s.state.events.filter((e) => e.type === type).length
const financePanel = (s: Session) => any(s.kernel).panels(moduleCtx(s)).find((p: any) => p.id === 'economy.finance')
const section = (panel: any, title: string) => panel.sections.find((x: any) => x.title === title)

/** 假的 relations 模組：好感、信任都是 -50 */
const coldRelations: GameModule = any({ id: 'relations', name: '關係（測試）', tier: 'common', initState: () => ({}), queries: { get: () => ({ affinity: -50, trust: -50 }) } })

describe('開局與狀態欄', () => {
  it('開局的帳戶；狀態欄「¥3,100｜捉襟見肘」；資料沒有問題', () => {
    const { s } = econSession()
    expect(econ(s).accounts.map((a: any) => [a.id, a.balance])).toEqual([
      ['cash', 300],
      ['bank', 2800],
    ])
    expect(q(s, 'balance')).toBe(3100)
    expect(q(s, 'wealth')).toBe('捉襟見肘')
    expect(q(s, 'dailyLiving')).toBe(50)
    expect(q(s, 'format', 3100)).toBe('¥3,100')
    const g = any(s.kernel.status(moduleCtx(s))).find((x: any) => x.id === 'economy')
    expect(g).toMatchObject({ title: '經濟', icon: 'wallet', panel: 'economy.finance' })
    expect(g.items[0]).toMatchObject({ label: '錢', text: '¥3,100｜捉襟見肘' })
    expect(any(s.kernel).dataProblems(s.world)).toEqual([])
  })

  it('沒有開局資料時給一個 0 元的現金帳戶', () => {
    const { s } = econSession({ start: {} })
    expect(econ(s).accounts).toEqual([{ id: 'cash', name: '現金', kind: 'cash', balance: 0 }])
  })
})

describe('花錢與收入', () => {
  it('spend：沒指定帳戶時依扣款順序；撤銷精確', async () => {
    const { s, play } = econSession()
    const r = await play([cmd('spend', { amount: 350, what: '午餐和日用品', category: '餐飲' })])
    expect([bal(s, 'cash'), bal(s, 'bank')]).toEqual([0, 2750])
    const c = change(r, '花了 ¥350')!
    expect(c.undoable).toBe(true)
    expect(undoChange(s, c.eventId).ok).toBe(true)
    expect([bal(s, 'cash'), bal(s, 'bank')]).toEqual([300, 2800])
    expect(econ(s).ledger).toEqual([])
  })

  it('spend：指定帳戶不夠時從別的帳戶付（AI-07）；全部加起來不夠一律拒絕（意圖解析與萃取都是）', async () => {
    const { s, play } = econSession()
    const r1 = await play([cmd('spend', { amount: 400, what: '計程車', account: 'cash' })])
    expect(r1.rejected).toEqual([])
    expect([bal(s, 'cash'), bal(s, 'bank')]).toEqual([0, 2700])
    const r2 = await play([], [cmd('spend', { amount: 2900, what: '包包', account: 'cash' })])
    expect(r2.rejected.some((x) => x.includes('錢不夠（全部只有 ¥2,700）'))).toBe(true)
    expect(q(s, 'balance')).toBe(2700)
  })

  it('大額（≥ majorAmount）：玩家自己說的直接執行；正文寫的直接記、通知（ADR 0068）', async () => {
    const a = econSession()
    const r = await a.play([], [cmd('spend', { amount: 3000, what: '名牌包' })], '逛街')
    expect(q(a.s, 'balance')).toBe(100)
    expect(r.pending).toEqual([])
    expect(r.changes.flatMap((c) => (c.notice ? [c.notice] : [])).join()).toContain('¥3,000')
    const b = econSession()
    await b.play([cmd('spend', { amount: 3000, what: '名牌包' })], [], '我要買下那個包')
    expect(q(b.s, 'balance')).toBe(100)
  })

  it('earn 沒有上限；預設入現金', async () => {
    const { s, play } = econSession()
    const r = await play([], [cmd('earn', { amount: 10_000_000, what: '中了彩券' })])
    expect(bal(s, 'cash')).toBe(10_000_300)
    expect(change(r, '收入 ¥10,000,000')).toBeTruthy()
  })
})

describe('逐日的生活費與帳單', () => {
  it('等到 9/24：生活費逐日扣；行事曆有月底的房租扣款（owner economy）', async () => {
    const { s, wait } = econSession()
    await wait(untilDay(s, 24))
    // 9/2–9/24 共 23 個日界 × 50
    expect(q(s, 'balance')).toBe(3100 - 23 * 50)
    expect(bal(s, 'cash')).toBe(0)
    const entries = any(moduleCtx(s)).query('core.calendar.entries') as any[]
    const rent = entries.find((e) => e.owner === 'economy' && String(e.ref).startsWith('bill:rent:'))
    expect(rent).toBeTruthy()
    expect(rent.title).toContain('房租扣款')
    expect(rent.start).toBe(29 * DAY)
  })

  it('等到 9/30：房租扣不到 → 逾期帳單與事實；生活費事件合併；一次等和分段等結果相同', async () => {
    const a = econSession()
    const r = await a.wait(untilDay(a.s, 30))
    // 9/2–9/30 共 29 個日界 × 50 = 1450：現金 300 先扣光，其餘從銀行卡；房租 2500 > 1650 → 逾期
    expect([bal(a.s, 'cash'), bal(a.s, 'bank')]).toEqual([0, 1650])
    expect(econ(a.s).bills).toEqual([expect.objectContaining({ name: '房租', amount: 2500, due: 29 * DAY })])
    expect(facts(r).some((f) => f.startsWith('房租逾期'))).toBe(true)
    expect(count(a.s, 'living_charged')).toBeLessThanOrEqual(2)
    expect(count(a.s, 'bill_overdue')).toBe(1)

    const b = econSession()
    for (const day of [5, 12, 24, 30]) await b.wait(untilDay(b.s, day))
    expect(econ(b.s).accounts).toEqual(econ(a.s).accounts)
    expect(econ(b.s).bills.map((x: any) => [x.name, x.amount, x.due])).toEqual(econ(a.s).bills.map((x: any) => [x.name, x.amount, x.due]))
  })

  it('面板：錢不夠時「付清」灰掉，理由和真的送出相同；賺錢之後付清', async () => {
    const { s, wait, play, ui } = econSession()
    await wait(untilDay(s, 30))
    const button = section(financePanel(s), '逾期帳單').rows[0].buttons[0]
    expect(button.label).toBe('付清')
    expect(button.disabled).toContain('錢不夠')
    const r = await ui([button.command], '付房租')
    expect(r.rejected).toContain(s.kernel.rejectionText('pay_bill', button.disabled))
    await play([], [cmd('earn', { amount: 2000, what: '打工的薪水' })])
    const again = section(financePanel(s), '逾期帳單').rows[0].buttons[0]
    expect(again.disabled).toBeUndefined()
    const paid = await ui([again.command], '付房租')
    expect(econ(s).bills).toEqual([])
    // 判定摘要寫各帳戶扣多少
    expect(facts(paid).join('\n')).toMatch(/繳清房租 ¥2,500，從銀行卡付 ¥[\d,]+、從現金付 ¥[\d,]+/)
    expect(section(financePanel(s), '逾期帳單')).toBeUndefined()
  })

  it('月報：過了 10/1 有九月的收支', async () => {
    const { s, wait } = econSession()
    await wait(untilDay(s, 32))
    expect(count(s, 'month_settled')).toBe(1)
    expect(econ(s).reports).toHaveLength(1)
    expect(econ(s).reports[0].net).toBeLessThan(0)
  })
})

describe('借錢與還錢', () => {
  it('借錢的事實與摘要寫明入了哪個帳戶（建議 6）：預設現金、指定銀行卡；兩處是同一句', async () => {
    const a = econSession()
    const r1 = await a.play([cmd('borrow', { from: 'roommate_zhou', amount: 500, due: '第 40 天' })], [], '跟以寧借五百')
    // 意圖解析沒寫帳戶：當沒說，標出來
    expect(facts(r1).some((f) => f.startsWith('向周以寧借了 ¥500（入現金，正文沒說，可以改）'))).toBe(true)
    expect(change(r1, '向周以寧借了 ¥500（入現金，正文沒說，可以改）')).toBeTruthy()
    const b = econSession()
    const r2 = await b.play([cmd('borrow', { from: 'roommate_zhou', amount: 800, account: 'bank' })], [], '跟以寧借八百轉到銀行卡')
    expect(facts(r2)).toContain('向周以寧借了 ¥800（入銀行卡）')
    expect(change(r2, '向周以寧借了 ¥800（入銀行卡）')).toBeTruthy()
  })

  it('意圖解析直接借到（沒有 relations 模組時不判定）；籌碼的貢獻；還錢夾到還清', async () => {
    const { s, play, ui } = econSession()
    const r = await play([cmd('borrow', { from: 'roommate_zhou', amount: 500, note: '先周轉一下' })], [], '跟以寧借五百')
    expect(econ(s).debts).toEqual([expect.objectContaining({ creditor: 'roommate_zhou', amount: 500, principal: 500 })])
    expect(bal(s, 'cash')).toBe(800)
    expect(facts(r).some((f) => f.startsWith('向周以寧借了 ¥500'))).toBe(true)
    expect(q(s, 'debtsTo', 'roommate_zhou')).toBe(500)
    const lev = any(moduleCtx(s)).gather('leverage', 'roommate_zhou')
    expect(lev).toEqual([{ module: 'economy', value: '你欠周以寧 ¥500' }])

    const repaid = await ui([cmd('repay', { debt: '周以寧', amount: 800 })], '把錢還給以寧')
    expect(econ(s).debts).toEqual([])
    // 還欠款沒指定帳戶：先扣銀行卡（AI-52）
    expect([bal(s, 'cash'), bal(s, 'bank')]).toEqual([800, 2300])
    expect(facts(repaid)).toContain('還清周以寧 ¥500，從銀行卡付')
    expect(any(moduleCtx(s)).gather('leverage', 'roommate_zhou')).toEqual([])
  })

  it('萃取寫到的借錢照記一次、通知（ADR 0068）', async () => {
    const { s, play } = econSession()
    const r = await play([], [cmd('borrow', { from: 'roommate_zhou', amount: 500 })], '和以寧聊天')
    expect(econ(s).debts).toMatchObject([{ creditor: 'roommate_zhou', amount: 500 }])
    expect(q(s, 'balance')).toBe(3600)
    expect(r.changes.filter((c) => c.notice)).toHaveLength(1)
  })

  it('關係太差時不肯借（假的 relations 模組）', async () => {
    const { s, play } = econSession({ modules: [coldRelations] })
    const r = await play([cmd('borrow', { from: 'roommate_zhou', amount: 500 })], [], '跟以寧借五百')
    expect(econ(s).debts).toEqual([])
    expect(q(s, 'balance')).toBe(3100)
    expect(facts(r)).toContain('周以寧不肯借 ¥500')
  })

  it('名單上沒有的名稱（公司、機構）借得到，債主就是那個名字；不能向自己借', async () => {
    const { s, play } = econSession()
    const r1 = await play([cmd('borrow', { from: '快捷小額貸款', amount: 500 })])
    expect(r1.rejected).toEqual([])
    expect(econ(s).debts).toEqual([expect.objectContaining({ creditor: '快捷小額貸款', amount: 500 })])
    const r2 = await play([cmd('borrow', { from: s.state.protagonist.name, amount: 500 })])
    expect(r2.rejected.length).toBeGreaterThan(0)
    expect(econ(s).debts).toHaveLength(1)
  })
})

describe('charge 的 seen（ADR 0068：送的模組認出是正文回頭提到、已經付過的）', () => {
  it('seen 不扣、可以補記；補記（again）照扣', () => {
    const { s } = econSession()
    const send = (more: Record<string, unknown>) => s.kernel.resolve(moduleCtx(s), [any({ id: `ch${s.state.nextSeq}`, type: 'charge', params: { amount: 300, what: '鼻型微調', seen: true }, source: 'system', tier: 2, ...more })])
    expect(send({}).rejected.join()).toContain('是之前就記過的那一筆，沒有再記')
    expect(q(s, 'balance')).toBe(3100)
    expect(send({ again: true }).rejected).toEqual([])
    expect(q(s, 'balance')).toBe(2800)
  })
})

describe('生活檔次與固定支出', () => {
  it('介面切換檔次：日扣款改變；飲食檔次的恢復倍率（staminaRecovery）', async () => {
    const { s, ui } = econSession()
    expect(any(moduleCtx(s)).gather('staminaRecovery', 8)).toEqual([{ module: 'economy', value: expect.objectContaining({ factor: 0.9 }) }])
    await ui([cmd('set_lifestyle', { category: 'food', tier: 'standard' })], '改吃好一點')
    expect(econ(s).lifestyle.food).toBe('standard')
    expect(q(s, 'dailyLiving')).toBe(Math.round((2500 + 300) / 30))
    expect(any(moduleCtx(s)).gather('staminaRecovery', 8)).toEqual([])
    const r = await ui([cmd('set_lifestyle', { category: 'food', tier: '日常標準' })])
    expect(r.rejected.some((x) => x.includes('已經是這個檔次'))).toBe(true)
  })

  it('新增固定支出可以撤銷；locked 的不能取消', async () => {
    const { s, play, ui } = econSession()
    const r = await play([cmd('add_expense', { name: '健身房月費', amount: 300, every: 'month', dueDay: 15 })])
    expect(econ(s).expenses.map((x: any) => x.name)).toEqual(['房租', '健身房月費'])
    expect(econ(s).expenses[1].account).toBe('bank')
    expect(undoChange(s, change(r, '新的固定支出：健身房月費')!.eventId).ok).toBe(true)
    expect(econ(s).expenses.map((x: any) => x.name)).toEqual(['房租'])
    const r2 = await ui([cmd('remove_expense', { expense: 'rent' })], '不想付房租')
    expect(r2.rejected.some((x) => x.includes('房租要等相關的事結束才會停'))).toBe(true)
    expect(econ(s).expenses).toHaveLength(1)
  })
})

describe('給 AI 的內容', () => {
  it('正文看得到錢；意圖解析與萃取看得到帳戶、支出的 id', async () => {
    const { play } = econSession()
    const r = await play()
    const narration = JSON.stringify(r.prompts.narration)
    expect(narration).toContain('現金 ¥300')
    expect(narration).toContain('極限節約')
    expect(JSON.stringify(r.prompts.extraction)).toContain('[cash] 現金 ¥300')
    expect(JSON.stringify(r.prompts.extraction)).toContain('[rent] 房租')
    expect(JSON.stringify(r.prompts.intent)).toContain('[bank] 銀行卡 ¥2,800')
  })
})

describe('重播與存檔', () => {
  it('重播一致、存讀檔一致', async () => {
    const { s, play, ui, wait } = econSession()
    await play([cmd('spend', { amount: 120, what: '午餐' }), cmd('borrow', { from: 'roommate_zhou', amount: 500 })])
    await ui([cmd('transfer', { from: 'bank', to: 'cash', amount: 200 })])
    await wait(untilDay(s, 31))
    await ui([cmd('repay', { debt: 'roommate_zhou', amount: 100 })])
    expect(econ(s).ledger.length).toBeGreaterThan(3)
    expect(s.state.time).toBeGreaterThan(START)
    eachBranchReplays(s)
    const loaded = saveAndLoad(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
  })
})

// ---- 以下是 M3-economy 完成時補的測試：INV-46、INV-51 與其他邊界 ----

/** 固定的偽亂數（測試用；不用 Math.random） */
function lcg(seed: number) {
  let x = seed >>> 0
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    return x / 2 ** 32
  }
}
const sumBy = (xs: any[], f: (x: any) => number) => xs.reduce((n, x) => n + f(x), 0)

describe('INV-46：錢不會是負的', () => {
  it('隨機的花錢、收入、轉帳、借錢、還錢、繳帳單、等待：餘額永遠是 ≥ 0 的整數，而且和明細對得起來', async () => {
    const { s, play, ui, wait } = econSession()
    const rnd = lcg(46)
    const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]!
    const amount = () => 1 + Math.floor(rnd() * 4000)
    const check = () => {
      for (const a of econ(s).accounts) {
        expect(Number.isSafeInteger(a.balance), a.id).toBe(true)
        expect(a.balance, a.id).toBeGreaterThanOrEqual(0)
      }
      // 明細（各帳戶 parts 的總和）加開局的餘額 = 現在的餘額
      for (const [id, start] of [['cash', 300], ['bank', 2800]] as const) {
        const net = sumBy(econ(s).ledger, (tx) => sumBy(tx.parts.filter((p: any) => p.account === id), (p) => p.amount))
        expect(bal(s, id), id).toBe(start + net)
      }
    }
    for (let i = 0; i < 80; i++) {
      const op = Math.floor(rnd() * 8)
      if (op === 0) await play([cmd('spend', { amount: amount(), what: '東西', ...(rnd() < 0.5 ? { account: pick(['cash', 'bank']) } : {}) })], [], '買東西')
      else if (op === 1) await play([], [cmd('spend', { amount: amount(), what: '東西' })], '逛街')
      else if (op === 2) await play([], [cmd('earn', { amount: amount(), what: '收入', account: pick(['cash', 'bank']) })], '賺錢')
      else if (op === 3) await ui([cmd('transfer', { from: pick(['cash', 'bank']), to: pick(['cash', 'bank']), amount: amount() })])
      else if (op === 4) await play([cmd('borrow', { from: 'roommate_zhou', amount: amount() })], [], '借錢')
      else if (op === 5 && econ(s).debts.length) await ui([cmd('repay', { debt: econ(s).debts[0].id, amount: amount() })])
      else if (op === 6 && econ(s).bills.length) await ui([cmd('pay_bill', { bill: econ(s).bills[0].id })])
      else await wait(Math.floor(rnd() * 12 * DAY) + 1)
      check()
    }
    expect(econ(s).ledger.length).toBeGreaterThan(10)
    eachBranchReplays(s)
  })

  it('錢不夠：所有來源都拒絕，帳戶不變', async () => {
    const { s, play, ui } = econSession()
    const before = structuredClone(econ(s).accounts)
    const r1 = await play([cmd('spend', { amount: 3101, what: '貴東西' })], [], '買')
    const r2 = await play([], [cmd('spend', { amount: 3101, what: '貴東西' })], '逛街')
    const r3 = await ui([cmd('transfer', { from: 'cash', to: 'bank', amount: 301 })])
    const r4 = await play([cmd('spend', { amount: 3101, what: '東西', account: 'cash' })], [], '買')
    for (const r of [r1, r3, r4]) expect(r.rejected.some((x) => x.includes('錢不夠'))).toBe(true)
    // 萃取寫的大額花費（3101 超過大額門檻）：記成沒有付成、通知（ADR 0068）
    expect(r2.pending).toEqual([])
    expect(r2.changes.flatMap((c) => (c.notice ? [c.notice] : [])).join()).toContain('沒有付成')
    expect(econ(s).accounts).toEqual(before)
    expect(econ(s).ledger).toEqual([])
  })

  it('固定支出的帳戶不夠就逾期，不從別的帳戶湊', async () => {
    const start = { ...START_DATA, accounts: [{ id: 'cash', name: '現金', kind: 'cash', balance: 5000 }, { id: 'bank', name: '銀行卡', kind: 'bank', balance: 100 }], lifestyle: {} }
    const { s, wait } = econSession({ start })
    await wait(untilDay(s, 30))
    expect(bal(s, 'cash')).toBe(5000)
    expect(bal(s, 'bank')).toBe(100)
    expect(econ(s).bills).toHaveLength(1)
  })

  it('撤銷不會讓餘額變負：早一輪的收入不能撤；同一輪借了又花掉，撤銷借錢時錢扣到 0 為止', async () => {
    const { s, play } = econSession()
    const r1 = await play([], [cmd('earn', { amount: 1000, what: '紅包' })], '收到紅包')
    await play([cmd('spend', { amount: 4000, what: '大採購' })], [], '買')
    expect(undoChange(s, change(r1, '收入 ¥1,000')!.eventId).ok).toBe(false)
    expect(q(s, 'balance')).toBe(100)
    const r2 = await play([cmd('borrow', { from: 'roommate_zhou', amount: 500 }), cmd('spend', { amount: 450, what: '東西', account: 'cash' })], [], '借錢買東西')
    expect(q(s, 'balance')).toBe(100 + 500 - 450)
    const c = change(r2, '向周以寧借了')!
    expect(undoChange(s, c.eventId).ok).toBe(true)
    for (const a of econ(s).accounts) expect(a.balance).toBeGreaterThanOrEqual(0)
    expect(bal(s, 'cash')).toBe(0)
    expect(econ(s).debts).toEqual([])
  })

  it('不溢位：收入加上去超過安全整數就拒絕', async () => {
    const { s, play } = econSession()
    const room = Number.MAX_SAFE_INTEGER - 3100
    await play([], [cmd('earn', { amount: room, what: '天降橫財' })])
    expect(q(s, 'balance')).toBe(Number.MAX_SAFE_INTEGER)
    const r = await play([], [cmd('earn', { amount: 1, what: '再一元' })])
    expect(r.rejected.length).toBeGreaterThan(0)
    expect(q(s, 'balance')).toBe(Number.MAX_SAFE_INTEGER)
  })

  it('金額要是正整數：零、負數、看不懂的拒絕；小數與逗號、符號照整數收', async () => {
    const { s, play } = econSession()
    for (const amount of [0, -5, 'abc', null, NaN]) {
      const r = await play([cmd('spend', { amount, what: '東西' })])
      expect(r.rejected.length, String(amount)).toBeGreaterThan(0)
    }
    expect(q(s, 'balance')).toBe(3100)
    await play([cmd('spend', { amount: '¥1,200.4', what: '東西' })])
    expect(q(s, 'balance')).toBe(3100 - 1200)
  })
})

/** 多種固定支出（每月月底、每月 15 日、每週、每天）的資料；錢會在途中花完 */
const MULTI_START = {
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
  debts: [{ creditor: 'roommate_zhou', amount: 300, due: '第 20 天' }],
}

/** 一次等和分段等：同樣的等待點（第 20 天加一筆收入、第 45 天花一筆錢）之間切成不同的段，結果要相同 */
async function runPartition(cuts: number[], opts: { plain?: boolean; end?: number } = {}) {
  const e = econSession({ start: MULTI_START, plain: opts.plain })
  const end = opts.end ?? 75
  const stops = [...new Set([...cuts, 20, 45, end])].filter((d) => d <= end).sort((a, b) => a - b)
  for (const d of stops) {
    await e.wait(untilDay(e.s, d))
    if (d === 20) await e.play([], [cmd('earn', { amount: 2000, what: '打工的薪水' })])
    if (d === 45) await e.play([cmd('spend', { amount: 400, what: '修手機' })])
  }
  return e.s
}

/** 狀態的摘要：餘額、逾期帳單、債務、各（月份、類別）的收支合計、月報 */
function digest(s: Session) {
  const byMonth: Record<string, number> = {}
  for (const tx of econ(s).ledger) {
    const key = `${any(moduleCtx(s)).query('core.calendar.date', tx.at).month}|${tx.category}`
    byMonth[key] = (byMonth[key] ?? 0) + tx.amount
  }
  return {
    accounts: econ(s).accounts,
    bills: econ(s).bills.map((b: any) => [b.name, b.amount, b.due]),
    debts: econ(s).debts.map((d: any) => [d.creditor, d.amount, d.dueNoticed ?? false]),
    byMonth,
    reports: econ(s).reports.map((r: any) => [r.label, r.income, r.expense, r.net]),
    charged: s.state.events.filter((e) => e.type === 'bill_charged').map((e) => [e.payload.expense, (e.payload.tx as any).at]),
  }
}

describe('INV-51：逐日結算，一次等和分段等的結果相同', () => {
  it('公曆：切成每天、每週、每個不規則的段，餘額、逾期帳單、債務、各月各類別的收支與月報都相同', async () => {
    const whole = digest(await runPartition([]))
    expect(whole.bills.length).toBeGreaterThan(0)
    expect(whole.reports.length).toBe(2)
    expect(whole.accounts.every((a: any) => a.balance >= 0)).toBe(true)
    const daily = Array.from({ length: 75 }, (_, i) => i + 1)
    const weekly = [8, 15, 22, 29, 36, 43, 50, 57, 64, 71]
    const odd = [3, 14, 15, 16, 29, 30, 31, 32, 60, 61, 62, 63]
    for (const cuts of [daily, weekly, odd]) expect(digest(await runPartition(cuts))).toEqual(whole)
  })

  it('沒有曆法：每 30 天一輪（第 30、60 天），一次等和分段等相同', async () => {
    const whole = await runPartition([], { plain: true, end: 65 })
    const dueDays = whole.state.events
      .filter((e) => e.type === 'bill_charged' || e.type === 'bill_overdue')
      .map((e) => any(e.payload))
      .filter((p) => (p.expense ?? p.bill?.expense) === 'rent')
      .map((p) => (p.tx?.at ?? p.bill.due) / DAY + 1)
    expect(dueDays).toEqual([30, 60])
    expect(digest(await runPartition([7, 8, 29, 30, 31, 59, 60, 61], { plain: true, end: 65 }))).toEqual(digest(whole))
  })

  it('生活費事件：一次等只有（帳單日 + 月初 + 1）個，不是一天一個', async () => {
    const { s, wait } = econSession()
    await wait(untilDay(s, 40))
    // 9/2–10/10：九月底的房租日、十月 1 日換月、兩次結算 → 不超過 4 個
    expect(count(s, 'living_charged')).toBeLessThanOrEqual(4)
    expect(count(s, 'living_charged')).toBeGreaterThan(0)
  })

  it('月底與大於當月天數的扣款日：31 號的支出在 30 天的月份、2 月都落在月底', async () => {
    const start = { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 100000 }], expenses: [{ id: 'x', name: '月費', amount: 10, every: 'month', dueDay: 31, account: 'bank' }], lifestyle: {} }
    const { s, wait } = econSession({ start })
    await wait(untilDay(s, 185))
    const dates = s.state.events.filter((e) => e.type === 'bill_charged').map((e) => any(moduleCtx(s)).query('core.calendar.date', (e.payload.tx as any).at).short)
    // 9/1 開局：9/30、10/31、11/30、12/31、1/31、2/28
    expect(dates).toEqual(['9/30', '10/31', '11/30', '12/31', '1/31', '2/28'])
  })

  it('每週、每天的固定支出', async () => {
    const start = { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 100000 }], expenses: [{ id: 'w', name: '週費', amount: 10, every: 'week', account: 'bank' }, { id: 'd', name: '日費', amount: 1, every: 'day', account: 'bank' }], lifestyle: {} }
    const { s, wait } = econSession({ start })
    await wait(untilDay(s, 29))
    const of = (id: string) => s.state.events.filter((e) => e.type === 'bill_charged' && e.payload.expense === id).length
    // 9/1（週一）09:00 → 9/29 01:00：日界 28 個；週一的日界是 9/8、15、22、29
    expect(of('d')).toBe(28)
    expect(of('w')).toBe(4)
  })

  it('等很久（超過十年）不會卡住：最多逐日算十年', async () => {
    const { s, wait } = econSession()
    await wait(2 ** 40)
    expect(econ(s).accounts.every((a: any) => a.balance >= 0)).toBe(true)
    expect(econ(s).reports.length).toBeLessThanOrEqual(3660 / 28)
  })
})

describe('撤銷', () => {
  it('AI 提出的收支、轉帳、繳帳單、借錢、還錢、固定支出、生活檔次都能精確撤銷', async () => {
    const { s, play, wait } = econSession()
    await wait(untilDay(s, 30))
    const run = async (intent: unknown[], extraction: unknown[], prefix: string, input = '繼續') => {
      const before = structuredClone(econ(s))
      const r = await play(intent, extraction, input)
      expect(econ(s)).not.toEqual(before)
      const c = change(r, prefix)
      expect(c, prefix).toBeTruthy()
      expect(undoChange(s, c!.eventId).ok, prefix).toBe(true)
      expect(econ(s), prefix).toEqual(before)
    }
    await run([cmd('spend', { amount: 100, what: '東西' })], [], '花了 ¥100')
    await run([], [cmd('earn', { amount: 100, what: '紅包' })], '收入 ¥100')
    await run([cmd('transfer', { from: 'bank', to: 'cash', amount: 50 })], [], '從銀行卡轉 ¥50 到現金')
    await run([cmd('borrow', { from: 'roommate_zhou', amount: 500, due: '第 40 天' })], [], '向周以寧借了 ¥500')
    await play([cmd('borrow', { from: 'roommate_zhou', amount: 700 })], [], '再借')
    await run([cmd('repay', { debt: 'roommate_zhou', amount: 200 })], [], '還周以寧 ¥200')
    await run([cmd('repay', { debt: 'roommate_zhou', amount: 9999 })], [], '還清周以寧')
    await run([cmd('add_expense', { name: '健身房月費', amount: 300, every: 'month', dueDay: 15 })], [], '新的固定支出：健身房月費')
    await play([cmd('add_expense', { name: '音樂訂閱', amount: 20, every: '每月' })], [], '訂閱')
    await run([cmd('remove_expense', { expense: '音樂訂閱' })], [], '取消固定支出：音樂訂閱')
    await run([cmd('set_lifestyle', { category: 'transport', tier: 'mixed' })], [], '交通改成公車加計程車')
    // 補錢之後繳逾期的房租
    await play([], [cmd('earn', { amount: 5000, what: '薪水' })], '發薪水')
    await run([cmd('pay_bill', { bill: '房租' })], [], '繳清房租')
  })
})

describe('借錢與還錢的細節', () => {
  it('說好的日子到了：事實與鉤子；只提醒一次', async () => {
    const { s, play, wait } = econSession()
    await play([cmd('borrow', { from: 'roommate_zhou', amount: 500, due: '第 5 天' })], [], '借錢')
    expect(econ(s).debts[0].due).toBe(4 * DAY)
    const r = await wait(untilDay(s, 6))
    expect(facts(r)).toContain('說好還周以寧錢的日子到了（¥500）')
    expect((r.brief.hooks ?? []).some((h) => h.includes('欠周以寧的錢到期了'))).toBe(true)
    expect(econ(s).debts[0].dueNoticed).toBe(true)
    await wait(3 * DAY)
    expect(count(s, 'debt_due')).toBe(1)
  })

  it('還一部分：還欠多少；償還的錢先從銀行卡扣', async () => {
    const { s, play, ui } = econSession()
    await play([cmd('borrow', { from: 'roommate_zhou', amount: 500 })], [], '借錢')
    const r = await ui([cmd('repay', { debt: econ(s).debts[0].id, amount: 200 })], '還一點')
    expect(facts(r)).toContain('還周以寧 ¥200（還欠 ¥300），從銀行卡付')
    expect(econ(s).debts[0].amount).toBe(300)
    expect(econ(s).debts[0].principal).toBe(500)
    expect([bal(s, 'cash'), bal(s, 'bank')]).toEqual([800, 2600])
  })

  it('不肯借：有鉤子、沒有債務；玩家說話有歧義（ask）時只問不借', async () => {
    const cold = econSession({ modules: [coldRelations] })
    const r = await cold.play([cmd('borrow', { from: 'roommate_zhou', amount: 500 })], [], '借錢')
    expect(r.brief.hooks ?? []).toContain('被拒絕了：正文寫對方怎麼拒絕')
    const { s, play } = econSession()
    const r2 = await play([{ ...cmd('borrow', { from: 'roommate_zhou', amount: 500 }), ask: true }], [], '好吧……')
    expect(r2.pending).toHaveLength(1)
    expect(econ(s).debts).toEqual([])
    expect(q(s, 'balance')).toBe(3100)
  })

  it('金額小，對陌生人也借得到；金額大了要更好的關係', async () => {
    const mid: GameModule = any({ id: 'relations', name: '關係（測試）', tier: 'common', initState: () => ({}), queries: { get: () => ({ affinity: 0, trust: 0 }) } })
    const { s, play } = econSession({ modules: [mid] })
    // 分數 0 ≥ -20 + 金額 / 100 → 金額 ≤ 2000
    await play([cmd('borrow', { from: 'roommate_zhou', amount: 2000 })], [], '借')
    expect(econ(s).debts).toHaveLength(1)
    const r = await play([cmd('borrow', { from: 'roommate_zhou', amount: 2100 })], [], '再借')
    expect(facts(r)).toContain('周以寧不肯借 ¥2,100')
    expect(econ(s).debts).toHaveLength(1)
  })

  it('借錢的還款日看不懂：拒絕；帳戶不存在當沒說', async () => {
    const { s, play } = econSession()
    const r1 = await play([cmd('borrow', { from: 'roommate_zhou', amount: 100, due: '等我有錢的時候' })])
    const r2 = await play([cmd('borrow', { from: 'roommate_zhou', amount: 100, account: 'nowhere' })])
    expect(r1.rejected.length).toBe(1)
    expect(r2.rejected).toEqual([])
    expect(facts(r2)).toContain('向周以寧借了 ¥100（入現金，正文沒說，可以改）')
    expect(econ(s).debts).toHaveLength(1)
  })

  it('籌碼：多筆欠款加總成一句；金額再小也寫', async () => {
    const { s, play } = econSession({ start: { ...START_DATA, accounts: [{ id: 'cash', name: '現金', kind: 'cash', balance: 0 }] } })
    const lev = () => any(moduleCtx(s)).gather('leverage', 'roommate_zhou')
    await play([cmd('borrow', { from: 'roommate_zhou', amount: 40 })], [], '借')
    expect(lev()).toEqual([{ module: 'economy', value: '你欠周以寧 ¥40' }])
    await play([cmd('borrow', { from: 'roommate_zhou', amount: 20000 })], [], '再借')
    expect(lev()).toEqual([{ module: 'economy', value: '你欠周以寧 ¥20,040' }])
  })
})

describe('資料與介面', () => {
  it('checkData：好的資料沒有問題；格式錯的資料回報', () => {
    const { s } = econSession()
    expect(any(economyModule).checkData(s.world)).toEqual([])
    const bad = (modules: unknown, start: unknown) => any(economyModule).checkData({ ...s.world, modules: { economy: modules }, start: { ...s.world.start, modules: { economy: start } } }) as string[]
    expect(bad({ lifestyle: { food: [{ id: 'a', name: '甲', monthly: -1 }] } }, {})).toHaveLength(1)
    expect(bad({ payOrder: ['cash', 'gold'] }, {}).length).toBeGreaterThan(0)
    expect(bad({}, { accounts: [{ id: 'a', kind: 'bank', balance: -5 }, { id: 'a', kind: 'x', balance: 1.5 }] }).length).toBeGreaterThan(2)
    expect(bad({}, { expenses: [{ id: 'r', name: '房租', amount: 0, every: 'year', account: 'nope' }] }).length).toBeGreaterThanOrEqual(3)
    expect(bad({}, { lifestyle: { food: 'x' } })).toHaveLength(1)
    expect(bad({}, { debts: [{ creditor: 'a', amount: 5, due: '什麼時候' }] })).toHaveLength(1)
    // 缺資料用預設，不是問題
    expect(bad({}, {})).toEqual([])
  })

  it('預設資料：沒有生活費、沒有大額門檻；金額用「3,100 元」', async () => {
    const { s, play } = econSession({ data: {}, start: { accounts: [{ id: 'cash', name: '現金', kind: 'cash', balance: 3100 }] } })
    expect(q(s, 'format', 3100)).toBe('3,100 元')
    expect(q(s, 'format', -1950)).toBe('-1,950 元')
    expect(q(s, 'dailyLiving')).toBe(0)
    expect(q(s, 'wealth')).toBe('手頭很緊')
    await play([cmd('spend', { amount: 3000, what: '大東西' })], [], '買')
    expect(q(s, 'balance')).toBe(100)
  })

  it('帳務面板：按鈕都能送（availablePanels 不丟錯）；還錢要先問金額；固定支出的取消、生活檔次的切換', async () => {
    const { s, play } = econSession()
    await play([cmd('borrow', { from: 'roommate_zhou', amount: 500, due: '第 20 天' })], [], '借錢')
    const panel: any = availablePanels(s, 'game').find((p) => p.id === 'economy.finance')
    expect(panel.title).toBe('帳務')
    const titles = panel.sections.map((x: any) => x.title)
    expect(titles).toEqual(['帳戶', '固定收入', '欠款', '固定支出', '生活檔次', '最近收支'])
    const debtRow = section(panel, '欠款').rows[0]
    expect(debtRow.buttons[0]).toMatchObject({ label: '還錢', command: { type: 'repay', params: { debt: econ(s).debts[0].id } }, ask: { param: 'amount', kind: 'number' } })
    expect(debtRow.buttons[0].disabled).toBeUndefined()
    expect(debtRow.sub).toContain('說好第 20 天')
    // 房租是 locked，沒有取消
    const rent = section(panel, '固定支出').rows[0]
    expect(rent.buttons).toBeUndefined()
    expect(rent.sub).toContain('下一次扣款：第 30 天')
    const food = section(panel, '生活檔次').rows.find((r: any) => r.id === 'food')
    expect(food.text).toContain('極限節約')
    expect(food.buttons.map((b: any) => b.label)).toEqual(['改成日常標準'])
    expect(section(panel, '最近收支').collapsed).toBe(true)
    expect(any(s.kernel.status(moduleCtx(s))).find((g: any) => g.id === 'economy').items.map((i: any) => i.label)).toEqual(['錢', '欠款'])
  })

  it('prompt：正文沒有 id；意圖解析與萃取有 id、固定支出與可選的生活檔次', async () => {
    const { s, play } = econSession()
    await play([cmd('borrow', { from: 'roommate_zhou', amount: 500, due: '第 20 天' })], [], '借錢')
    const r = await play()
    const narration = JSON.stringify(r.prompts.narration)
    expect(narration).toContain('欠款：周以寧 ¥500，說好第 20 天')
    expect(narration).not.toContain('[debt')
    const debtId = econ(s).debts[0].id
    for (const task of ['intent', 'extraction'] as const) expect(JSON.stringify(r.prompts[task])).toContain(`[${debtId}] 周以寧 ¥500`)
    expect(JSON.stringify(r.prompts.intent)).toContain('[standard] 日常標準')
    expect(JSON.stringify(r.prompts.extraction)).toContain('借出（主角借錢給別人')
    expect(JSON.stringify(r.prompts.extraction)).toContain('借入（對方答應、主角也借了）用 borrow')
  })

  it('記憶：欠款（帶債主）與月報', async () => {
    const { s, play, wait } = econSession()
    await play([cmd('borrow', { from: 'roommate_zhou', amount: 500, due: '第 40 天' })], [], '借錢')
    await wait(untilDay(s, 32))
    const items = any(economyModule).memory[0].collect(moduleCtx(s), {}) as any[]
    const debt = items.find((i) => i.kind === 'debt')
    expect(debt).toMatchObject({ id: `economy:debt:${econ(s).debts[0].id}:500`, importance: 3, entities: ['roommate_zhou'] })
    expect(debt.text).toContain('欠周以寧¥500')
    expect(debt.text).toContain('說好10/10（週五，第 40 天）')
    expect(items.find((i) => i.kind === 'report')).toMatchObject({ importance: 2, id: `economy:month:${econ(s).reports[0].id}` })
  })

  it('查詢回傳複本；nextBill、balance(account)', async () => {
    const { s } = econSession()
    q(s, 'accounts')[0].balance = 999999
    q(s, 'debts').push({ id: 'x' })
    expect(econ(s).accounts[0].balance).toBe(300)
    expect(q(s, 'balance', 'bank')).toBe(2800)
    expect(q(s, 'balance', 'nowhere')).toBe(0)
    expect(q(s, 'nextBill')).toEqual({ name: '房租', amount: 2500, due: 29 * DAY })
  })

  it('逾期的壓力：有 body 模組時送 modify_stress，沒有時照樣能玩', async () => {
    const seen: unknown[] = []
    const fakeBody: GameModule = any({
      id: 'body',
      name: '身體（測試）',
      tier: 'common',
      initState: () => ({}),
      events: { stressed: () => {} },
      commands: [{ type: 'modify_stress', tier: 2, label: '壓力變化', description: '壓力', params: { delta: '變化量', reason: '原因' }, resolve: (ctx: any, c: any) => { seen.push(c.params); ctx.emit('stressed', c.params) } }],
    })
    const { s, wait } = econSession({ modules: [fakeBody] })
    await wait(untilDay(s, 30))
    expect(seen).toEqual([{ delta: 10, reason: '房租逾期' }])
    const none = econSession()
    await none.wait(untilDay(none.s, 30))
    expect(econ(none.s).bills).toHaveLength(1)
  })

  it('spend 的對象是認得的人物時，明細記人物 id', async () => {
    const { s, play } = econSession()
    await play([cmd('spend', { amount: 100, what: '請吃飯', to: '周以寧' })], [], '請客')
    await play([cmd('spend', { amount: 20, what: '飲料', to: '路邊的小販' })], [], '買飲料')
    expect(econ(s).ledger.map((x: any) => x.party)).toEqual(['roommate_zhou', '路邊的小販'])
  })
})
