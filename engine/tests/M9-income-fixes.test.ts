// 固定收入與發薪的修正（dev/reviews/review-2026-12-23-M9p-core-income.md 1–4、6–8、10；INV-117、INV-118）。
// 資料和 M9-income.test.ts 相同：現金 300、銀行卡 2,800、房租 2,500（每月 30 日扣）、每天生活費 50、每月 28 日發薪；
// 第 1 天是 2025-09-01（週一）09:00，9 月 28 日是第 28 天。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { isIncomeDeal, readDeal } from '../src/modules/common/economy/deal'
import { occupationModule } from '../src/modules/common/occupation'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { createSession, moduleCtx, type Session } from '../src/pipeline/session'
import { saveGame } from '../src/pipeline/timeline'
import { regenerateTurn, runTurn, switchVersion, turnVersions, type CommandInput, type TurnResult } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, testSession } from './helpers'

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
    /** 意圖解析送來的（玩家打的字） */
    said: (commands: unknown[], input: string) => {
      next.intent = commands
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
const lastPrompt = (fake: { calls: any[] }, task: string) => {
  const c = fake.calls.filter((x) => x.task === task).at(-1)
  return `${c.system}\n${c.user}`
}

const B = { ...HELPER, key: 'org_b', org: 'org_b', title: '店員B', orgName: 'B' }
const LUMP = { name: '老顧的贊助', amount: 3000, every: 'month', dueDay: 5 }
const BOOKED = '系統已經把這些錢記進帳戶'
const ADVANCE = '預支用 advance_wage 記了'
const paid = (s: Session) => evs(s, 'wage_paid').map((p) => p.amount)

describe('待發薪水照發薪日分開（問題 1）', () => {
  const start = () => stage({ jobs: [HELPER], time: 26 * DAY + 9 * 60 })
  const steps = [cmd('work_shift'), cmd('wait', { minutes: DAY, activity: '休息' }), cmd('work_shift')]

  it('同一輪跨過發薪日再上班：只發到期的那一班，和分三輪做的相同', async () => {
    const one = start()
    const r = await one.ui(steps)
    const three = start()
    for (const c of steps) await three.ui([c])
    expect(paid(one.s)).toEqual([80])
    expect(paid(one.s)).toEqual(paid(three.s))
    expect(owed(one.s)).toBe(80)
    expect(owed(three.s)).toBe(80)
    expect(facts(r)).toContain('發薪：助理 ¥80')
    await one.until(59)
    expect(paid(one.s)).toEqual([80, 80])
    expect(owed(one.s)).toBe(0)
    eachBranchReplays(one.s)
  })

  it('預支先拿最早的那一份；撤銷照原來的發薪日補回去', async () => {
    const { s, ui, told, until } = start()
    // 一輪裡跨過發薪日再上班之後萃取才預支：先發掉到期的，剩下的是下個月的
    await ui(steps)
    const r = await told([cmd('advance_wage', { amount: 30 })])
    expect(owed(s)).toBe(50)
    expect(undoChange(s, change(r, '預支薪水')!.eventId).ok).toBe(true)
    expect(owed(s)).toBe(80)
    await until(56)
    expect(paid(s)).toEqual([80])
    await until(59)
    expect(paid(s)).toEqual([80, 80])
    eachBranchReplays(s)
  })

  it('玩家的話裡已經談成預支：意圖解析送的從待發扣，發薪日不會再發一次', async () => {
    const { s, work, said, fake, until } = stage({ jobs: [HELPER] })
    await said([], '聊天')
    expect(lastPrompt(fake, 'intent')).not.toContain('advance_wage')
    await work()
    const before = total(s)
    await said([cmd('advance_wage', { amount: 30 })], '她答應讓我先領三十，錢轉來了')
    expect(lastPrompt(fake, 'intent')).toContain('advance_wage')
    expect(total(s)).toBe(before + 30)
    expect(owed(s)).toBe(50)
    await until(29)
    expect(paid(s)).toEqual([50])
    eachBranchReplays(s)
  })

  it('舊存檔（待發只有一個數字、事件沒有分日的記法）讀得進來：下一次發薪一起發，重播一致', async () => {
    const a = stage({ jobs: [HELPER] })
    await a.work()
    const data = JSON.parse(JSON.stringify(saveGame(a.s)))
    for (const e of [...data.state.events, ...data.timeline.offline]) if (e.type === 'wage_accrued') delete e.payload.byDay
    for (const w of data.state.modules.economy.wages) delete w.parts
    expect(data.state.modules.economy.wages).toEqual([{ id: expect.any(String), ref: 'org_shop', name: '助理', amount: 80 }])
    const s = createSession({ world: a.s.world, prompts: a.s.prompts, ai: a.s.ai, modules: a.s.kernel.modules.filter((m) => m.tier !== 'core'), state: data.state, timeline: data.timeline })
    expect(owed(s)).toBe(80)
    eachBranchReplays(s)
    await runTurn(s, '過日子', { commands: [cmd('wait', { minutes: DAY, activity: '過日子' })] })
    await runTurn(s, '上班', { commands: [cmd('work_shift')] })
    expect(owed(s)).toBe(160)
    await runTurn(s, '過日子', { commands: [cmd('wait', { minutes: 29 * DAY, activity: '過日子' })] })
    expect(paid(s)).toEqual([160])
    expect(owed(s)).toBe(0)
    eachBranchReplays(s)
  })
})

describe('二月的發薪日', () => {
  // 2026-02-28 是第 181 天；2028 是閏年，2 月 28、29 日是第 911、912 天
  it.each([
    [28, 170, 181],
    [29, 170, 181],
    [30, 170, 181],
    [31, 170, 181],
    [-1, 170, 181],
    [28, 900, 911],
    [30, 900, 912],
    [-1, 900, 912],
  ])('發薪日 %i：第 %i 天上班，第 %i 天發，只發一次', async (payday, from, on) => {
    const { s, work, until } = stage({ jobs: [HELPER], time: (from - 1) * DAY + 9 * 60, eco: { payday }, start: { expenses: [] } })
    await work()
    await until(on - 1)
    expect(paid(s)).toEqual([])
    await until(on + 1)
    expect(evs(s, 'wage_paid').map((p) => [p.amount, p.tx.at / DAY + 1])).toEqual([[80, on]])
  })
})

describe('撤銷不能變出兩筆同名的（問題 2）', () => {
  it('關掉又開同名的：「固定收入結束」不能撤銷；新的那一筆撤掉之後才可以', async () => {
    const { s, told, until } = stage()
    await told([cmd('add_income', GROUP)])
    const r = await told([cmd('end_income', { income: GROUP.name }), cmd('add_income', { ...GROUP, count: 10 })])
    const ended = change(r, '固定收入結束')!
    expect(ended).toMatchObject({ undoable: false, undoWhy: '已經有同名的固定收入' })
    expect(undoChange(s, ended.eventId)).toMatchObject({ ok: false, reason: expect.stringContaining('已經有同名的固定收入') })
    expect(incomes(s)).toHaveLength(1)
    await until(21)
    expect(evs(s, 'income_paid').map((p) => p.tx.amount)).toEqual([300])
  })

  it('改名之後舊名稱給了別筆：改名不能撤銷', async () => {
    const { s, told } = stage()
    await told([cmd('add_income', GROUP)])
    const r = await told([cmd('set_income', { income: GROUP.name, name: '舊群' }), cmd('add_income', { ...GROUP, count: 10 })])
    expect(change(r, '固定收入改成')).toMatchObject({ undoable: false, undoWhy: '已經有同名的固定收入' })
    expect(incomes(s).map((i) => i.name).sort()).toEqual(['Telegram 收費群', '舊群'])
  })
})

describe('別的版本做的修改不把已經結束的收入叫回來（問題 3）', () => {
  it('版本一結束、版本二改人數：切回版本一還是結束的', async () => {
    const { s, told, until } = stage()
    await told([cmd('add_income', GROUP)])
    await told([cmd('end_income', { income: GROUP.name })])
    await regenerateTurn(s)
    expect(runInstant(s, cmd('edit_income', { income: GROUP.name, count: 41 })).ok).toBe(true)
    switchVersion(s, turnVersions(s, s.state.turn)[0]!.versionId)
    expect(incomes(s)).toEqual([])
    await until(21)
    expect(evs(s, 'income_paid')).toEqual([])
    eachBranchReplays(s)
  })

  it('結束之後才另外開的同名收入：沒有它的版本照樣整條補上（ADR 0046）', async () => {
    const { s, told } = stage()
    await told([cmd('add_income', GROUP)])
    await told([cmd('end_income', { income: GROUP.name })])
    await told([cmd('add_income', { ...GROUP, count: 10 })])
    runInstant(s, cmd('edit_income', { income: GROUP.name, count: 12 }))
    await regenerateTurn(s)
    expect(incomes(s)).toMatchObject([{ name: GROUP.name, count: 12 }])
    eachBranchReplays(s)
  })
})

describe('整筆的金額只有玩家能改（問題 4）', () => {
  const noted = () => {
    const x = stage()
    expect(runInstant(x.s, cmd('note_income', LUMP)).ok).toBe(true)
    return x
  }
  const decision = (r: TurnResult) => any(r.changes.find((c) => c.kind === 'decision'))

  it.each([
    ['set_income 改金額', cmd('set_income', { income: '老顧的贊助', amount: 30000 }), 30000],
    ['同名的 add_income 改金額', cmd('add_income', { name: '老顧的贊助', amount: 30000, every: 'month' }), 30000],
    ['轉成一人一份', cmd('add_income', { name: '老顧的贊助', price: 500, count: 100, every: 'month' }), 50000],
    ['set_income 轉成一人一份', cmd('set_income', { income: '老顧的贊助', price: 500, count: 100 }), 50000],
  ])('萃取%s：不執行，那一行有表，按了才改、每月幾號不變', async (_name, sent, total) => {
    const { s, told } = noted()
    const r = await told([sent])
    expect(incomes(s)).toMatchObject([{ amount: 3000 }])
    const line = decision(r)
    const value = Object.fromEntries(line.form.fields.map((f: any) => [f.key, f.value]))
    expect(value).toMatchObject({ name: '老顧的贊助', amount: total, every: 'month', dueDay: 5 })
    expect(runInstant(s, cmd('note_income', { ...line.form.params, ...value })).ok).toBe(true)
    expect(incomes(s)).toMatchObject([{ name: '老顧的贊助', amount: total, next: { at: 4 * DAY } }])
    expect(incomes(s)).toHaveLength(1)
    expect(decision({ changes: turnChanges(s) } as TurnResult)).not.toHaveProperty('form')
  })

  it('萃取照提示寫進 majorDecisions：表指到原來那一筆，不會多一筆', async () => {
    const { s, told } = noted()
    const r = await told([], '聊天', { majorDecisions: ['老顧的贊助改成每個月給她五千元'] })
    const form = decision(r).form
    expect(Object.fromEntries(form.fields.map((f: any) => [f.key, f.value]))).toMatchObject({ name: '老顧的贊助', amount: 5000, dueDay: 5 })
  })

  it('金額沒變照收（有在往來）；只給人數的拒絕；導演改不了、也不能直接記整筆', async () => {
    const { s, told } = noted()
    const same = await told([cmd('set_income', { income: '老顧的贊助', amount: 3000 })])
    expect(same.rejected).toEqual([])
    expect(decision(same)).toBeUndefined()
    const heads = await told([cmd('set_income', { income: '老顧的贊助', count: 100 })])
    expect(heads.rejected.join()).toContain('要你按過才記')
    const director = (type: string, params: Record<string, unknown>) => s.kernel.resolve(moduleCtx(s), [{ id: `d${s.state.nextSeq}`, type, params, source: 'director', tier: 2 }]).rejected.join()
    expect(director('add_income', { name: '老顧的贊助', amount: 30000, every: 'month' })).toContain('要等玩家開口')
    expect(director('add_income', { name: '老顧的贊助', price: 500, count: 100, every: 'month' })).toContain('要等玩家開口')
    expect(director('add_income', { name: '乾爹', amount: 50000, every: 'month' })).toContain('要你按過才記')
    expect(incomes(s)).toMatchObject([{ name: '老顧的贊助', amount: 3000 }])
    expect(incomes(s)).toHaveLength(1)
  })

  it('一人一份的照舊由萃取改；有整筆的時候萃取多一句怎麼改金額', async () => {
    const { s, fake, told } = stage()
    await told([cmd('add_income', GROUP)])
    await told([cmd('set_income', { income: GROUP.name, count: 45 })])
    expect(incomes(s)).toMatchObject([{ count: 45 }])
    expect(lastPrompt(fake, 'extraction')).not.toContain('已經記著的整筆固定收入')
    runInstant(s, cmd('note_income', LUMP))
    await told([])
    expect(lastPrompt(fake, 'extraction')).toContain('已經記著的整筆固定收入')
  })
})

describe('入帳的那一輪告訴萃取不要再記一次（問題 6）', () => {
  it('發薪那一輪送，列出記了什麼；下一輪不送', async () => {
    const { fake, work, until, told } = stage({ jobs: [HELPER] })
    await work()
    await until(29)
    expect(lastPrompt(fake, 'extraction')).toContain(`${BOOKED}：發薪：助理 ¥80`)
    expect(lastPrompt(fake, 'extraction')).toContain('預支')
    await told([])
    expect(lastPrompt(fake, 'extraction')).not.toContain(BOOKED)
    expect(lastPrompt(fake, 'extraction')).not.toContain('advance_wage')
  })

  it('只有模組貢獻的訂閱：入帳那一輪也送', async () => {
    const { fake, until } = stage({ incomes: () => [{ ref: 'paid:a', name: '訂戶', every: 'month', price: 12, count: 9 }] })
    await until(31)
    expect(lastPrompt(fake, 'extraction')).toContain(`${BOOKED}：固定收入：訂戶 ¥108`)
    expect(lastPrompt(fake, 'narration')).not.toContain(BOOKED)
  })

  it('萃取推進時間才發的薪水：判定摘要帶到下一輪，那一輪也送', async () => {
    const { fake, work, told } = stage({ jobs: [HELPER], time: 26 * DAY + 9 * 60 })
    await work()
    await told([cmd('advance_time', { minutes: DAY })])
    expect(lastPrompt(fake, 'extraction')).not.toContain(BOOKED)
    await told([])
    expect(lastPrompt(fake, 'extraction')).toContain(`${BOOKED}：發薪：助理 ¥80`)
  })

  it('有待發薪水時提到預支怎麼記；只有收費群、沒有入帳時兩句都沒有', async () => {
    const a = stage({ jobs: [HELPER] })
    await a.work()
    await a.told([])
    expect(lastPrompt(a.fake, 'extraction')).toContain(ADVANCE)
    const b = stage()
    await b.told([cmd('add_income', GROUP)])
    await b.told([])
    const p = lastPrompt(b.fake, 'extraction')
    expect(p).toContain('用這些指令記了的，不要再寫進 facts。')
    expect(p).not.toContain(ADVANCE)
    expect(p).not.toContain(BOOKED)
  })
})

describe('認字（問題 7）', () => {
  it.each([
    '主角答應每個月給周以寧三千塊',
    '主角答應每個月給媽媽三千塊',
    '主角答應每個月付給顧先生五千元當利息',
    '主角每個月轉三千給弟弟',
    '小魚答應每週匯給房東兩千',
  ])('主角給別人的不附表：「%s」', (text) => {
    expect(isIncomeDeal(text, ['小魚'])).toBe(false)
  })

  it.each([
    '老顧說每個月轉三千，還說不用回報',
    '顧先生答應每個月給主角三千，還會幫忙付房租',
    '主角答應顧先生每個月給她三千',
    '主角答應給顧先生當女伴，他每個月給三萬',
    '主角同意對方每個月匯三千到她帳戶',
    '顧先生每月 15 號匯 8,000',
  ])('別人給主角的附表：「%s」', (text) => {
    expect(isIncomeDeal(text, ['小魚'])).toBe(true)
  })

  it.each([
    ['每個月給主角 1萬5', 15000],
    ['每個月給她 1萬5千', 15000],
    ['每個月給她 1萬五千', 15000],
    ['每個月給她 3千5百', 3500],
    ['每個月給她 1萬5000', 15000],
    ['每月 2萬，15 號給', 20000],
    ['顧先生給主角 2 張卡，每月三千', 3000],
    ['每月送她 3 件衣服再給 5000', 5000],
    ['每個月給她 3000 台幣', 3000],
  ])('金額讀對：「%s」', (text, amount) => {
    expect(readDeal(text).amount).toBe(amount)
  })
})

describe('整理發薪日行程不寫進故事（問題 8）', () => {
  it('排入、換標題重排、離職取消、到了那天：摘要、鉤子、本輪變化都沒有它', async () => {
    const { s, ui, until } = stage({ jobs: [HELPER, B] })
    await ui([cmd('work_shift', { job: '助理' })])
    const turns = [await until(22)]
    turns.push(await ui([cmd('work_shift', { job: '店員B' })]))
    turns.push(await until(23))
    const pay = () => q(s, 'core.calendar.entries').filter((e: any) => String(e.ref).startsWith('pay:'))
    expect(pay().map((e: any) => e.title)).toEqual(['發薪日（助理、店員B）'])
    turns.push(await ui([cmd('x_leave')]))
    turns.push(await until(29))
    expect(pay()).toEqual([])
    const said = turns.flatMap((r) => [...r.brief.facts, ...(r.brief.hooks ?? []), ...r.record.facts, ...r.changes.map((c) => c.text)])
    expect(said.filter((t) => t.includes('發薪日'))).toEqual([])
    eachBranchReplays(s)
  })
})

describe('餘額夠不夠算上先到的薪水（問題 10）', () => {
  it.each([
    [2450, false],
    [2000, true],
  ])('銀行 %i、28 日發 80、30 日扣 2500：要通知嗎＝%s', async (balance, warns) => {
    const { s, work } = stage({ jobs: [HELPER], time: 26 * DAY + 9 * 60, start: { accounts: [{ id: 'cash', name: '現金', kind: 'cash', balance: 300 }, { id: 'bank', name: '銀行卡', kind: 'bank', balance }] } })
    await work()
    const notices = any(moduleCtx(s)).gather('notices').map((c: any) => c.value).flat()
    expect(notices.some((n: any) => n.text.includes('餘額不夠'))).toBe(warns)
  })
})
