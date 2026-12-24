// M8-support 的驗收測試（dev/work/M8-support.md「驗收條件」；06 章 §5.5、§6；07 章 §2.4；ADR 0048 §5、§6）。
// 經濟：owe（記欠款）、charge 的 debt 與 once；合約：grants（簽約發卡）、desks（在櫃台要一份）；身體：狀態標籤的說明。
// 測試自己帶經濟與合約的資料，不依賴魔都迷途世界包的數字；物品用目錄裡的 card_hotel。型別上用 any 存取。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { bodyModule } from '../src/modules/common/body'
import { contractModule } from '../src/modules/common/contract'
import { economyModule } from '../src/modules/common/economy'
import { inventoryModule } from '../src/modules/common/inventory'
import { relationsModule } from '../src/modules/common/relations'
import { undoChange } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60
const CLINIC = '測試診所'
const FRIEND = 'roommate_zhou'

let n = 0
const cmd = (source: string, type: string, params: Record<string, unknown>) => any({ id: `${source}.${type}.${++n}`, type, params, source, tier: source === 'ui' ? 1 : 2 })
const sys = (type: string, params: Record<string, unknown>) => cmd('system', type, params)
const ext = (type: string, params: Record<string, unknown>) => cmd('extraction', type, params)
/** 判定一批指令（不換輪：同一個 session 連續呼叫都算同一輪） */
const run = (s: Session, ...cmds: unknown[]) => resolveCommands(s, cmds as any, { ambient: false })
const eco = (s: Session) => any(s.state.modules.economy)
const total = (s: Session) => eco(s).accounts.reduce((a: number, x: any) => a + x.balance, 0) as number
const debts = (s: Session) => eco(s).debts as any[]
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const panelText = (s: Session, id: string) => JSON.stringify(s.kernel.panels(moduleCtx(s)).filter((p) => p.id === id))
const said = (r: { facts: string[]; hooks: { ai: string }[] }) => [...r.facts, ...r.hooks.map((h) => h.ai)].join('\n')

const ECONOMY = {
  currency: { prefix: '¥', suffix: '' },
  payOrder: ['cash', 'wallet', 'bank'],
  lifestyle: { food: [{ id: 'frugal', name: '節約', monthly: 1500 }] },
  lifestyleNames: { food: '飲食' },
  majorAmount: 3000,
  overdueStress: 10,
  wealthBands: [{ min: 0, label: '身無分文' }],
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
}

/** 經濟用自己的資料：一個銀行帳戶、沒有固定支出、生活費每天 50；extra 改世界（合約範本等） */
function stage(o: { money?: number; modules?: GameModule[]; extra?: (w: any) => void } = {}) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.modules = { ...x.modules, economy: ECONOMY, contract: { templates: [] } }
    x.start.modules = {
      ...x.start.modules,
      economy: { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: o.money ?? 100000 }], expenses: [], lifestyle: { food: 'frugal' } },
      contract: { contracts: [] },
    }
    o.extra?.(x)
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她照自己的步調過了這段時間。',
      extraction: () => JSON.stringify({ narrativeLine: '過了一段時間', facts: [], commands: next.extraction.splice(0) }),
    },
    [economyModule, ...(o.modules ?? [])],
    { world },
  )
  const play = (intent: unknown[] = [], extraction: unknown[] = [], input = '繼續') => {
    next.intent = [...intent]
    next.extraction = [...extraction]
    return runTurn(s, input)
  }
  return { s, fake, play }
}
const c = (type: string, params: Record<string, unknown> = {}) => ({ type, params })
const lastPrompt = (fake: { calls: any[] }, task: string) => JSON.stringify([...fake.calls].reverse().find((x) => x.task === task)).replaceAll('\\n', '\n').replaceAll('\\"', '"')

describe('1. owe：記一筆欠款，不給錢、不扣錢', () => {
  it('欠店家或機構（名稱）、欠人物（存 id）各一筆；餘額沒變；帳務面板、提示詞、籌碼都正常', async () => {
    const { s, play, fake } = stage({ modules: [relationsModule as GameModule] })
    const before = total(s)
    const r = await play([], [c('owe', { to: CLINIC, amount: 13000, what: '鼻子的療程' }), c('owe', { to: '周以寧', amount: 880, what: '先墊的晚餐' })])
    expect(r.rejected).toEqual([])
    expect(total(s)).toBe(before)
    expect(debts(s)).toEqual([
      expect.objectContaining({ creditor: CLINIC, amount: 13000, note: '鼻子的療程' }),
      expect.objectContaining({ creditor: FRIEND, amount: 880, note: '先墊的晚餐' }),
    ])
    expect(evs(s, 'debt_noted').length).toBe(2)
    expect(any(evs(s, 'debt_noted')[0]!.payload).debt).toMatchObject({ creditor: CLINIC, amount: 13000 })
    const panel = panelText(s, 'economy.finance')
    expect(panel).toContain(CLINIC)
    expect(panel).toContain('周以寧')
    expect(panel).not.toContain(FRIEND)
    // 籌碼：欠人物的算、欠機構的不出錯（relations 的狀態欄、面板、提示詞都收集它）
    expect(any(moduleCtx(s)).gather('leverage', FRIEND)).toEqual([{ module: 'economy', value: '你欠周以寧 ¥880' }])
    expect(() => any(moduleCtx(s)).gather('leverage', CLINIC)).not.toThrow()
    await play()
    expect(lastPrompt(fake, 'narration')).toContain(`${CLINIC} ¥13,000`)
  })

  it('用既有的 repay 還：部分還、還清', () => {
    const { s } = stage()
    run(s, ext('owe', { to: CLINIC, amount: 1300, what: '鼻子的療程' }))
    const before = total(s)
    expect(run(s, cmd('ui', 'repay', { debt: CLINIC, amount: 300 })).rejected).toEqual([])
    expect(debts(s)[0].amount).toBe(1000)
    expect(run(s, cmd('ui', 'repay', { debt: debts(s)[0].id })).rejected).toEqual([])
    expect(debts(s)).toEqual([])
    expect(total(s)).toBe(before - 1300)
  })

  it('可以撤銷：新的一筆拿掉；更正金額的撤銷後回到原來的金額', async () => {
    const { s, play } = stage()
    await play([], [c('owe', { to: CLINIC, amount: 5000, what: '鼻子的療程' })])
    const [first] = evs(s, 'debt_noted')
    expect(undoChange(s, first!.id).ok).toBe(true)
    expect(debts(s)).toEqual([])

    await play([], [c('owe', { to: CLINIC, amount: 5000, what: '鼻子的療程' })])
    await play([], [c('owe', { to: CLINIC, amount: 4000, what: '鼻子的療程' })])
    expect(debts(s).map((d) => d.amount)).toEqual([4000])
    expect(undoChange(s, evs(s, 'debt_noted').at(-1)!.id).ok).toBe(true)
    expect(debts(s).map((d) => d.amount)).toEqual([5000])
    eachBranchReplays(s)
    expect(debts(saveAndLoad(s))).toEqual(debts(s))
  })

  it('來源只有萃取與系統；金額要是正整數、要寫欠誰', () => {
    const { s } = stage()
    for (const source of ['ui', 'intent', 'director']) expect(run(s, cmd(source, 'owe', { to: CLINIC, amount: 100, what: 'x' })).rejected.length, source).toBe(1)
    for (const p of [{ to: CLINIC, amount: 0, what: 'x' }, { to: CLINIC, amount: '很多', what: 'x' }, { to: '', amount: 100, what: 'x' }]) expect(run(s, ext('owe', p)).rejected.length).toBe(1)
    expect(debts(s)).toEqual([])
    // 滿 ¥3,000 也不是「未記錄」：欠款不是重大決定（沒有 confirm）
    expect(run(s, ext('owe', { to: CLINIC, amount: 50000, what: 'x' })).rejected).toEqual([])
    expect(evs(s, 'decision_unrecorded')).toEqual([])
    expect(debts(s).length).toBe(1)
  })
})

describe('2. 同一筆再記一次', () => {
  it('同一個對方、同一個 what：更正金額，不多一筆；不同的 what 是另一筆', () => {
    const { s } = stage()
    run(s, ext('owe', { to: CLINIC, amount: 17776, what: '鼻子的療程' }))
    const id = debts(s)[0].id
    expect(run(s, ext('owe', { to: CLINIC, amount: 16000, what: '鼻子的療程' })).rejected).toEqual([])
    expect(debts(s)).toEqual([expect.objectContaining({ id, amount: 16000 })])
    run(s, ext('owe', { to: CLINIC, amount: 900, what: '拆線與回診' }))
    expect(debts(s).map((d) => d.amount)).toEqual([16000, 900])
    // debt_noted 帶改之前的樣子（撤銷與別的模組核對用）
    expect(any(evs(s, 'debt_noted')[1]!.payload)).toMatchObject({ debt: { id, amount: 16000 }, before: { id, amount: 17776 } })
    expect(any(evs(s, 'debt_noted')[0]!.payload).before).toBeUndefined()
  })

  it('後續指令用欠款 id 直接更正；沒有這筆時不丟錯、不新增', () => {
    const { s } = stage()
    run(s, ext('owe', { to: CLINIC, amount: 17776, what: '鼻子的療程' }))
    const id = debts(s)[0].id
    expect(run(s, sys('owe', { debt: id, amount: 16000 })).rejected).toEqual([])
    expect(debts(s)).toEqual([expect.objectContaining({ id, creditor: CLINIC, amount: 16000, note: '鼻子的療程' })])
    expect(() => run(s, sys('owe', { debt: 'no_such_debt', amount: 5 }))).not.toThrow()
    expect(debts(s).length).toBe(1)
  })
})

describe('3. due 看不懂時不拒絕', () => {
  it('「每月 6 號」：照記，沒有日期，說明裡看得到那句；同一筆再記一次還是一筆', () => {
    const { s } = stage()
    expect(run(s, ext('owe', { to: CLINIC, amount: 15000, what: '鼻子的療程', due: '每月 6 號' })).rejected).toEqual([])
    expect(debts(s).length).toBe(1)
    expect(debts(s)[0].due).toBeUndefined()
    expect(debts(s)[0].note).toContain('鼻子的療程')
    expect(debts(s)[0].note).toContain('每月 6 號')
    expect(panelText(s, 'economy.finance')).toContain('每月 6 號')
    run(s, ext('owe', { to: CLINIC, amount: 14000, what: '鼻子的療程', due: '每月 6 號' }))
    run(s, ext('owe', { to: CLINIC, amount: 13000, what: '鼻子的療程' }))
    expect(debts(s).map((d) => d.amount)).toEqual([13000])
  })

  it('看得懂的存成日期', () => {
    const { s } = stage()
    run(s, ext('owe', { to: CLINIC, amount: 15000, what: '鼻子的療程', due: '第 40 天' }))
    expect(debts(s)[0].due).toBe(39 * DAY)
    expect(debts(s)[0].note).toBe('鼻子的療程')
  })
})

describe('4. charge 的 once：同一輪同金額只記一次', () => {
  const once = (amount: number) => sys('charge', { amount, what: '鼻子的療程', to: CLINIC, once: true })
  const spend = (amount: number, what = '付給診所') => ext('spend', { amount, what })

  it('先 charge 再萃取 spend：spend 拒絕「已經記過了」；滿 ¥3,000 的也只扣一次', () => {
    for (const amount of [880, 18000]) {
      const { s } = stage()
      const before = total(s)
      expect(run(s, once(amount)).rejected).toEqual([])
      const r = run(s, spend(amount))
      expect(r.rejected.join('\n')).toContain('已經記過了')
      expect(total(s)).toBe(before - amount)
    }
  })

  it('先 spend 再 charge：charge 略過，不拒絕、不記帳單', () => {
    const { s } = stage()
    const before = total(s)
    run(s, spend(880))
    expect(run(s, once(880)).rejected).toEqual([])
    expect(total(s)).toBe(before - 880)
    expect(evs(s, 'money_spent').length).toBe(1)
    expect(eco(s).bills).toEqual([])
  })

  it('先 repay 再 charge 同金額：只扣一次', () => {
    const { s } = stage()
    run(s, ext('owe', { to: CLINIC, amount: 16000, what: '鼻子的療程' }))
    const debt = debts(s)[0].id
    const before = total(s)
    run(s, cmd('intent', 'repay', { debt }))
    expect(debts(s)).toEqual([])
    expect(run(s, sys('charge', { amount: 16000, what: '鼻子的療程', once: true, debt })).rejected).toEqual([])
    expect(total(s)).toBe(before - 16000)
    expect(eco(s).bills).toEqual([])
  })

  it('兩筆同金額的 spend 都扣；沒有 once 的 charge 照舊；不同金額照扣；生活費不受影響', () => {
    const { s } = stage()
    let left = total(s)
    run(s, spend(30, '奶茶'), spend(30, '又一杯奶茶'))
    expect(total(s)).toBe((left -= 60))
    run(s, sys('charge', { amount: 30, what: '押金' }))
    expect(total(s)).toBe((left -= 30))
    run(s, once(500), spend(501))
    expect(total(s)).toBe((left -= 1001))
    // 過一天：生活費 50；再付一筆同樣 50 的照扣
    run(s, cmd('ui', 'wait', { minutes: DAY }))
    expect(total(s)).toBe((left -= 50))
    run(s, once(50))
    expect(total(s)).toBe((left -= 50))
  })

  it('下一輪同金額的照扣', async () => {
    const { s, play } = stage()
    const before = total(s)
    run(s, once(880))
    await play([], [c('spend', { amount: 880, what: '別的東西' })])
    expect(total(s)).toBe(before - 1760)
    await play()
    run(s, once(880))
    expect(total(s)).toBe(before - 2640)
    eachBranchReplays(s)
  })
})

describe('4b. 同一筆錢一對一抵掉', () => {
  const once = (amount: number, extra: Record<string, unknown> = {}) => sys('charge', { amount, what: '鼻子的療程', once: true, ...extra })
  const spend = (amount: number) => ext('spend', { amount, what: '付給診所' })
  const owing = () => {
    const { s, play } = stage()
    run(s, ext('owe', { to: CLINIC, amount: 16000, what: '鼻子的療程' }))
    return { s, play, debt: debts(s)[0].id as string }
  }

  it('一筆 once 扣款只抵一筆 spend；第二筆同金額照常記', () => {
    const { s } = stage()
    const before = total(s)
    run(s, once(880))
    expect(run(s, spend(880)).rejected.join('\n')).toContain('已經記過了')
    expect(run(s, spend(880)).rejected).toEqual([])
    expect(total(s)).toBe(before - 1760)
    eachBranchReplays(s)
  })

  it('一筆 spend 只抵一次 charge；第二次照扣', () => {
    const { s } = stage()
    const before = total(s)
    run(s, spend(880), once(880))
    expect(total(s)).toBe(before - 880)
    run(s, once(880))
    expect(total(s)).toBe(before - 1760)
    eachBranchReplays(s)
  })

  it('先 spend 再 charge 帶 debt：不再扣錢，欠款減掉，事實不重複', () => {
    const { s, debt } = owing()
    const before = total(s)
    run(s, spend(2000))
    const r = run(s, once(2000, { debt }))
    expect(r.rejected).toEqual([])
    expect(r.facts).toEqual([])
    expect(total(s)).toBe(before - 2000)
    expect(debts(s)).toEqual([expect.objectContaining({ id: debt, amount: 14000 })])
    eachBranchReplays(s)
    expect(debts(saveAndLoad(s))).toEqual(debts(s))
  })

  it('撤銷那筆 spend：錢回來、欠款也加回去；不記帳的那一行是系統的，不能單獨撤銷', async () => {
    const { s, play, debt } = owing()
    const before = total(s)
    await play([], [c('spend', { amount: 2000, what: '付尾款' })])
    run(s, once(2000, { debt }))
    expect(undoChange(s, evs(s, 'debt_repaid')[0]!.id).ok).toBe(false)
    expect(undoChange(s, evs(s, 'money_spent')[0]!.id).ok).toBe(true)
    expect(total(s)).toBe(before)
    expect(debts(s)).toEqual([expect.objectContaining({ id: debt, amount: 16000 })])
    eachBranchReplays(s)
    expect(debts(saveAndLoad(s))).toEqual(debts(s))
  })

  it('付清的那一筆撤銷後，欠款回來', async () => {
    const { s, play } = stage()
    run(s, ext('owe', { to: CLINIC, amount: 2000, what: '尾款' }))
    const debt = debts(s)[0].id
    await play([], [c('spend', { amount: 2000, what: '付尾款' })])
    run(s, once(2000, { debt }))
    expect(debts(s)).toEqual([])
    expect(undoChange(s, evs(s, 'money_spent')[0]!.id).ok).toBe(true)
    expect(debts(s)).toEqual([expect.objectContaining({ id: debt, amount: 2000 })])
  })

  it('還給別的債主的錢不算同一筆：charge 照扣、欠款照減；反方向也照記', () => {
    for (const repayFirst of [true, false]) {
      const { s, debt } = owing()
      run(s, ext('owe', { to: '周以寧', amount: 880, what: '先墊的晚餐' }))
      const before = total(s)
      const repay = ext('repay', { debt: FRIEND, amount: 880 })
      const charge = once(880, { debt })
      for (const x of repayFirst ? [repay, charge] : [charge, repay]) expect(run(s, x).rejected).toEqual([])
      expect(total(s)).toBe(before - 1760)
      expect(debts(s).map((d) => d.amount)).toEqual([15120])
    }
  })
})

describe('5. charge 的 debt：還哪一筆欠款', () => {
  const owing = (amount: number, money?: number) => {
    const { s } = stage({ money })
    run(s, ext('owe', { to: CLINIC, amount, what: '鼻子的療程' }))
    return { s, debt: debts(s)[0].id as string }
  }

  it('付一部分：欠款減少；付完：清掉；錢各扣一次', () => {
    const { s, debt } = owing(16000)
    const before = total(s)
    const r = run(s, sys('charge', { amount: 5000, what: '鼻子的療程', to: CLINIC, once: true, debt }))
    expect(r.rejected).toEqual([])
    expect(r.events.map((e) => e.type)).toContain('debt_repaid')
    expect(r.events.map((e) => e.type)).not.toContain('money_spent')
    expect(debts(s)).toEqual([expect.objectContaining({ id: debt, amount: 11000 })])
    expect(total(s)).toBe(before - 5000)
    run(s, sys('charge', { amount: 11000, what: '鼻子的療程', to: CLINIC, once: true, debt }))
    expect(debts(s)).toEqual([])
    expect(total(s)).toBe(before - 16000)
  })

  it('錢不夠：欠款與錢不變、沒有帳單，給正文一句「這筆還沒付出來」', () => {
    const { s, debt } = owing(16000, 1000)
    const r = run(s, sys('charge', { amount: 5000, what: '鼻子的療程', to: CLINIC, once: true, debt }))
    expect(r.rejected).toEqual([])
    expect(debts(s)).toEqual([expect.objectContaining({ id: debt, amount: 16000 })])
    expect(total(s)).toBe(1000)
    expect(eco(s).bills).toEqual([])
    expect(said(r)).toContain('這筆還沒付出來')
  })

  it('付了之後萃取又送同金額的 spend：只扣一次（後續指令記的 debt_repaid 也算記過）', () => {
    const { s, debt } = owing(16000)
    const before = total(s)
    run(s, sys('charge', { amount: 2000, what: '鼻子的療程', once: true, debt }))
    expect(run(s, ext('spend', { amount: 2000, what: '付尾款' })).rejected.join('\n')).toContain('已經記過了')
    expect(total(s)).toBe(before - 2000)
  })
})

describe('6. 萃取的說明', () => {
  const OWE_TEXT =
    '已經買了、做了、成立的事，正文寫明還沒付、分期、先欠著或別人先墊的，用 owe 記：to 欠誰（人物 id，或店家、機構的名稱）、amount 還欠多少（總價減掉已經付的，一個數字；分期的照 per、times、via 填，手續費不加進 amount）、what 為了什麼、due 說好什麼時候還（沒說就省略）。已經在「欠款」裡的同一筆不要再記。用 owe 記了的分期，不要再用 add_expense 記每期的扣款。'

  it('整段都在（不只在有欠款時）；「錢不夠付的事不要記」拿掉；借入用 borrow', async () => {
    const { play, fake } = stage()
    await play()
    const text = lastPrompt(fake, 'extraction')
    expect(text).toContain('只記主角自己付的錢。同行的人自己掃碼、刷卡付的不記。')
    expect(text).toContain(OWE_TEXT)
    expect(text).not.toContain('錢不夠付的事不要記')
    expect(text).toContain('借入（對方答應、主角也借了）用 borrow')
    expect(text).not.toContain('萃取不要記，要玩家自己開口')
  })

  it('金額的換算例句在 spend、earn、owe 三處；add_expense 的說明沒有「分期」', () => {
    const { s } = stage()
    const hint = '金額照正文換成數字：「兩千九百八」是 2980、「一萬二」是 12000'
    for (const type of ['spend', 'earn', 'owe']) expect(s.kernel.command(type)!.params.amount, type).toContain(hint)
    expect(s.kernel.command('add_expense')!.description).toBe('主角有了新的固定支出（月費、訂閱、房租）')
  })
})

describe('7. 大額花費照舊', () => {
  it('萃取送 ¥3,000 以上的 spend（這一輪沒有 once 的扣款）：直接付、通知（ADR 0068）', async () => {
    const { s, play } = stage()
    const before = total(s)
    const r = await play([], [c('spend', { amount: 3000, what: '一件大衣' })])
    expect(total(s)).toBe(before - 3000)
    expect(r.pending).toEqual([])
    expect(r.changes.flatMap((x) => (x.notice ? [x.notice] : [])).join()).toContain('¥3,000')
  })
})

describe('8. 合約：在櫃台要一份、簽約發卡', () => {
  const MEMBER = { id: 't_member', kind: 'membership', title: '測試會籍', grants: ['card_hotel'], clauses: [{ number: '1', type: 'fee', text: '入會費 {amount} 元', params: { amount: 500 } }] }
  const MEMBER2 = { ...MEMBER, id: 't_member2', title: '測試會籍（續）' }
  const PLAIN = { id: 't_plain', kind: 'service', title: '測試服務約', clauses: [{ number: '1', text: '提供服務' }] }
  /** 櫃台在 fsic_15f（主角在它底下的 fsic_15f_startup 也算） */
  const DESK = { place: 'fsic_15f', template: 't_member', label: '辦會籍', party: 'club_x', partyName: '測試會館' }
  const desk = (o: { at?: string; desks?: unknown[] } = {}) =>
    stage({
      modules: [inventoryModule as GameModule, contractModule as GameModule],
      extra: (w) => {
        w.start.locationId = o.at ?? 'fsic_15f'
        w.modules.contract = { templates: [MEMBER, MEMBER2, PLAIN], desks: o.desks ?? [DESK] }
      },
    }).s
  const cards = (s: Session) => any(s.state.modules.inventory).items.filter((i: any) => i.def === 'card_hotel')
  const buttons = (s: Session) => s.kernel.actions(moduleCtx(s)).filter((a) => a.command.type === 'ask_contract')

  it('按鈕用 label；按了只拿到邀約，沒有簽字、沒有卡、沒有扣錢；有邀約之後按鈕不出現', () => {
    const s = desk()
    const before = total(s)
    expect(buttons(s).map((b) => b.label)).toEqual(['辦會籍'])
    const r = run(s, any({ ...cmd('ui', 'ask_contract', {}), params: buttons(s)[0]!.command.params }))
    expect(r.rejected).toEqual([])
    expect(q(s, 'contract.offers')).toEqual([expect.objectContaining({ template: 't_member', party: 'club_x', partyName: '測試會館' })])
    expect(q(s, 'contract.contracts')).toEqual([])
    expect(cards(s)).toEqual([])
    expect(total(s)).toBe(before)
    expect(buttons(s)).toEqual([])
  })

  it('在底下的地點也可以；在別的地方沒有按鈕、指令被拒絕；來源只有介面與意圖解析', () => {
    expect(buttons(desk({ at: 'fsic_15f_startup' })).length).toBe(1)
    const away = desk({ at: 'old_compound' })
    expect(buttons(away)).toEqual([])
    expect(run(away, cmd('intent', 'ask_contract', { template: 't_member' })).rejected.length).toBe(1)
    const s = desk()
    for (const source of ['extraction', 'system', 'director']) expect(run(s, cmd(source, 'ask_contract', { template: 't_member' })).rejected.length, source).toBe(1)
    expect(run(s, cmd('intent', 'ask_contract', { template: 't_plain' })).rejected.length).toBe(1)
    expect(run(s, cmd('intent', 'ask_contract', { template: 't_member' })).rejected).toEqual([])
    expect(q(s, 'contract.offers').length).toBe(1)
  })

  it('同一個地點有兩張：每張一個按鈕', () => {
    const s = desk({ desks: [DESK, { place: 'fsic_15f', template: 't_plain', label: '談服務約', party: 'club_x' }] })
    expect(buttons(s).map((b) => b.label).sort()).toEqual(['談服務約', '辦會籍'].sort())
    for (const b of buttons(s)) expect(run(s, any({ ...cmd('ui', 'ask_contract', {}), params: b.command.params })).rejected).toEqual([])
    expect(q(s, 'contract.offers').map((o: any) => o.template).sort()).toEqual(['t_member', 't_plain'])
  })

  it('簽了才有卡（ref 是合約 id）；換約只有新的一張；解約收回；對方終止也收回', () => {
    const s = desk()
    run(s, cmd('intent', 'ask_contract', { template: 't_member' }))
    expect(run(s, cmd('ui', 'sign_contract', { offer: q(s, 'contract.offers')[0].id })).rejected).toEqual([])
    const [first] = q(s, 'contract.contracts')
    expect(cards(s)).toEqual([expect.objectContaining({ ref: first.id })])
    expect(buttons(s)).toEqual([])

    run(s, sys('offer_contract', { template: 't_member2', party: 'club_x' }))
    expect(run(s, cmd('ui', 'sign_contract', { offer: q(s, 'contract.offers')[0].id })).rejected).toEqual([])
    const [second] = q(s, 'contract.contracts')
    expect(second.id).not.toBe(first.id)
    expect(cards(s)).toEqual([expect.objectContaining({ ref: second.id })])

    expect(run(s, cmd('ui', 'terminate_contract', { contract: second.id })).rejected).toEqual([])
    expect(cards(s)).toEqual([])
    expect(buttons(s).length).toBe(1)

    run(s, cmd('ui', 'ask_contract', { template: 't_member' }))
    run(s, cmd('ui', 'sign_contract', { offer: q(s, 'contract.offers')[0].id }))
    expect(cards(s).length).toBe(1)
    run(s, sys('end_contract', { contract: q(s, 'contract.contracts')[0].id, note: '會館歇業' }))
    expect(cards(s)).toEqual([])
    eachBranchReplays(s)
  })

  it('沒有 grants 的範本不發物品；租約寫了 grants：checkData 給警告', () => {
    const s = desk({ desks: [{ ...DESK, template: 't_plain' }] })
    run(s, cmd('ui', 'ask_contract', { template: 't_plain' }))
    run(s, cmd('ui', 'sign_contract', { offer: q(s, 'contract.offers')[0].id }))
    expect(cards(s)).toEqual([])
    const about = (x: Session) => s.kernel.dataProblems(x.world).filter((p) => p.problem.includes('grants'))
    expect(about(s)).toEqual([])
    const bad = stage({ modules: [contractModule as GameModule], extra: (w) => void (w.modules.contract = { templates: [{ ...MEMBER, id: 't_lease', kind: 'lease', title: '測試租約' }] }) }).s
    expect(about(bad).length).toBe(1)
  })
})

describe('身體：狀態標籤的說明（工單 §3）', () => {
  it('接在「好了用 remove_status_tag。」後面，一字不差', async () => {
    const { play, fake } = stage({ modules: [bodyModule as GameModule] })
    await play()
    const text = '好了用 remove_status_tag。過一陣子會自己消失的打理（妝、美甲、一次性的髮色）也用 add_status_tag：look 寫看起來的樣子，hours 寫多久退掉（妝當天、美甲約兩週），visible 寫 true。剪短、染髮、疤、刺青這種會一直留著的不用它。'
    expect(lastPrompt(fake, 'extraction').includes(text)).toBe(true)
  })
})
