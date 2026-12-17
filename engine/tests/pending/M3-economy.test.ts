// M3-economy 的驗收測試（dev/work/M3-economy.md；06 章 §2–§5；ADR 0031 §4–8）。
// 測試自己帶資料（world.modules.economy、world.start.modules.economy），不依賴魔都迷途的世界包。
// 工單完成前會失敗（模組還不存在）；型別上用 any 存取，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../../src/kernel/types'
import { undoChange } from '../../src/pipeline/changes'
import { moduleCtx, type Session } from '../../src/pipeline/session'
import { runTurn, type CommandInput, type TurnResult } from '../../src/pipeline/turn'
import type { World } from '../../src/world/types'
// @ts-ignore 工單完成前還不存在
import { economyModule } from '../../src/modules/common/economy'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from '../helpers'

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
  leverage: { per: 1000, points: 10, max: 60 },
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

function econSession(opts: { start?: unknown; modules?: GameModule[] } = {}) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => any({ ...w, modules: { economy: DATA }, start: { ...w.start, modules: { economy: opts.start ?? START_DATA } } })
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

  it('spend：指定帳戶不湊別的帳戶；錢不夠一律拒絕（意圖解析與萃取都是）', async () => {
    const { s, play } = econSession()
    const r1 = await play([cmd('spend', { amount: 400, what: '計程車', account: 'cash' })])
    expect(r1.rejected.some((x) => x.includes('錢不夠（現金只有 ¥300）'))).toBe(true)
    const r2 = await play([], [cmd('spend', { amount: 5000, what: '包包' })])
    expect(r2.rejected.some((x) => x.includes('錢不夠（全部只有 ¥3,100）'))).toBe(true)
    expect(q(s, 'balance')).toBe(3100)
  })

  it('大額（≥ majorAmount）：玩家自己說的直接執行；萃取寫到的不記錄', async () => {
    const a = econSession()
    await a.play([], [cmd('spend', { amount: 3000, what: '名牌包' })], '逛街')
    expect(q(a.s, 'balance')).toBe(3100)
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
    expect(facts(paid)).toContain('繳清房租 ¥2,500')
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
  it('意圖解析直接借到（沒有 relations 模組時不判定）；籌碼的貢獻；還錢夾到還清', async () => {
    const { s, play, ui } = econSession()
    const r = await play([cmd('borrow', { from: 'roommate_zhou', amount: 500, note: '先周轉一下' })], [], '跟以寧借五百')
    expect(econ(s).debts).toEqual([expect.objectContaining({ creditor: 'roommate_zhou', amount: 500, principal: 500 })])
    expect(bal(s, 'cash')).toBe(800)
    expect(facts(r).some((f) => f.startsWith('向周以寧借了 ¥500'))).toBe(true)
    expect(q(s, 'debtsTo', 'roommate_zhou')).toBe(500)
    const lev = any(moduleCtx(s)).gather('leverage', 'roommate_zhou')
    expect(lev).toEqual([{ module: 'economy', value: expect.objectContaining({ value: 5 }) }])
    expect(lev[0].value.why).toContain('¥500')

    const repaid = await ui([cmd('repay', { debt: '周以寧', amount: 800 })], '把錢還給以寧')
    expect(econ(s).debts).toEqual([])
    expect(bal(s, 'cash')).toBe(300)
    expect(facts(repaid)).toContain('還清周以寧 ¥500')
    expect(any(moduleCtx(s)).gather('leverage', 'roommate_zhou')).toEqual([])
  })

  it('萃取寫到的借錢不記錄（要玩家自己開口）', async () => {
    const { s, play } = econSession()
    await play([], [cmd('borrow', { from: 'roommate_zhou', amount: 500 })], '和以寧聊天')
    expect(econ(s).debts).toEqual([])
    expect(q(s, 'balance')).toBe(3100)
  })

  it('關係太差時不肯借（假的 relations 模組）', async () => {
    const { s, play } = econSession({ modules: [coldRelations] })
    const r = await play([cmd('borrow', { from: 'roommate_zhou', amount: 500 })], [], '跟以寧借五百')
    expect(econ(s).debts).toEqual([])
    expect(q(s, 'balance')).toBe(3100)
    expect(facts(r)).toContain('周以寧不肯借 ¥500')
  })

  it('借錢的對象要是一個認得的人物；不能向自己借', async () => {
    const { s, play } = econSession()
    const r1 = await play([cmd('borrow', { from: '不存在的人', amount: 500 })])
    expect(r1.rejected.length).toBeGreaterThan(0)
    const r2 = await play([cmd('borrow', { from: s.state.protagonist.name, amount: 500 })])
    expect(r2.rejected.length).toBeGreaterThan(0)
    expect(econ(s).debts).toEqual([])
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
