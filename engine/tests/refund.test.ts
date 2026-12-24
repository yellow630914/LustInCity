// 手機的交易紀錄每一筆可以「退掉這一筆」（使用者決定 2026-12-24；ADR 0070、0046；06 章 §2.4）：
// 玩家直接改資料，任何一輪的都能退；連著的欠款、待發薪水一起改回來；退錯了可以取消退款。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { occupationModule } from '../src/modules/common/occupation'
import { runAction } from '../src/pipeline/actions'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { reextractTurn, regenerateTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 1440
const REFUND = '退掉這一筆'
const CANCEL = '取消退款'

const ECO = { currency: { name: '元', prefix: '¥', suffix: '' }, payday: 28, wealthLabels: [{ min: 0, label: '吃緊' }], lifestyle: { food: [{ id: 'plain', name: '日常', monthly: 0 }] } }
const START = {
  accounts: [
    { id: 'cash', name: '現金', kind: 'cash', balance: 300 },
    { id: 'bank', name: '銀行卡', kind: 'bank', balance: 2800 },
  ],
  expenses: [],
  lifestyle: { food: 'plain' },
}
const OCC = { occupations: [{ id: 'o_monthly', name: '測試助理', category: 'formal', pay: { hourly: 20, tips: [5, 15], when: 'month' }, shift: { hours: 4, stamina: 0 }, description: '打雜' }], categories: {} }
const HELPER = { key: 'org_shop', title: '助理', occupation: 'o_monthly', workplace: 'w_shop', org: 'org_shop', orgName: '測試小店' }
const orgStub = any({
  id: 'organization',
  name: '組織替身',
  tier: 'common',
  initState: () => ({}),
  contributes: { jobs: () => [HELPER] },
}) as GameModule

/** 只有帳務（要薪水時加上班） */
function stage(job = false) {
  const next: { extraction: unknown[] } = { extraction: [] }
  const world = (w: World): World =>
    any({
      ...w,
      locations: { ...w.locations, w_shop: { id: 'w_shop', name: '測試小店', description: '一間小店', links: [] } },
      modules: { economy: ECO, occupation: OCC },
      start: { ...w.start, locationId: 'w_shop', time: 9 * 60, modules: { economy: structuredClone(START) } },
    })
  const { session: s } = testSession(
    {
      intent: () => JSON.stringify({ commands: [] }),
      narration: '她照自己的步調過了這段時間。',
      extraction: () => JSON.stringify({ narrativeLine: '過了一段時間', facts: [], commands: next.extraction }),
    },
    [economyModule, ...(job ? [orgStub, occupationModule as GameModule] : [])],
    { world },
  )
  const ui = (commands: unknown[], input = '過日子') => {
    next.extraction = []
    return runTurn(s, input, { commands: any(commands) })
  }
  return {
    s,
    ui,
    told: (...commands: unknown[]) => {
      next.extraction = commands
      return runTurn(s, '聊天')
    },
    until: (n: number) => ui([{ type: 'wait', params: { minutes: (n - 1) * DAY + 60 - s.state.time, activity: '過日子' } }]),
    work: () => ui([{ type: 'work_shift', params: {} }], '上班'),
  }
}

const cmd = (type: string, params: Record<string, unknown> = {}) => ({ type, params })
const sys = (s: Session, type: string, params: Record<string, unknown>) => resolveCommands(s, [any({ id: `sys.${type}.${s.state.nextSeq}`, type, params, source: 'system', tier: 2 })], { ambient: false })
const eco = (s: Session) => any(s.state.modules.economy)
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const bal = (s: Session, id = 'cash') => eco(s).accounts.find((a: any) => a.id === id).balance as number
const both = (s: Session) => [bal(s, 'cash'), bal(s, 'bank')]
const debts = (s: Session) => eco(s).debts.map((d: any) => d.amount)
const owed = (s: Session): number => q(s, 'economy.wage', 'org_shop')?.owed ?? 0
const sections = (s: Session): any[] => any(availablePanels(s)).find((p: any) => p.id === 'economy.finance').sections
const rows = (s: Session): any[] => sections(s).filter((x) => x.id === 'recent' || x.id === 'older').flatMap((x) => x.rows)
/** 交易紀錄上那一筆（照名目找最新的） */
const row = (s: Session, label: string) => {
  const hit = rows(s).find((r) => r.label === label)
  expect(hit, `交易紀錄沒有「${label}」：${rows(s).map((r) => r.label).join('｜')}`).toBeTruthy()
  return hit
}
const button = (s: Session, label: string, name: string) => row(s, label).buttons?.find((b: any) => b.label === name)
/** 按那一筆的按鈕 */
const press = (s: Session, label: string, name = REFUND) => {
  const b = button(s, label, name)
  expect(b, `「${label}」沒有「${name}」：${JSON.stringify(row(s, label))}`).toBeTruthy()
  return runInstant(s, { type: b.command.type, params: b.command.params })
}
const txId = (s: Session, label: string) => row(s, label).id as string
const refund = (s: Session, tx: string) => runInstant(s, { type: 'refund_tx', params: { tx } })
const line = (s: Session, text: string) => {
  const hit = turnChanges(s).find((l) => l.kind === 'change' && l.text.includes(text))
  expect(hit, `本輪變化裡沒有「${text}」：${turnChanges(s).map((l) => l.text).join('｜')}`).toBeTruthy()
  return hit!
}

describe('退掉前幾輪的一筆', () => {
  it('花掉的錢加回原帳戶；那一筆標「已退」、不能再退；不花一輪、不改正文與紀要；取消退款回到原樣', async () => {
    const { s, told } = stage()
    await told(cmd('spend', { amount: 45, what: '泡麵', account: 'cash' }))
    await told()
    const tx = txId(s, '泡麵')
    const before = structuredClone({ turn: s.state.turn, time: s.state.time, records: s.state.records, narrative: s.state.narrative })
    // 改資料的按鈕：打開「編輯」才看得到
    expect(button(s, '泡麵', REFUND)).toMatchObject({ instant: true })

    expect(press(s, '泡麵')).toMatchObject({ ok: true })
    expect(bal(s)).toBe(300)
    expect(row(s, '泡麵').tags).toContain('已退')
    expect(button(s, '泡麵', REFUND)).toBeUndefined()
    expect(refund(s, tx)).toMatchObject({ ok: false, reason: expect.stringContaining('退過') })
    expect(bal(s)).toBe(300)
    expect({ turn: s.state.turn, time: s.state.time, records: s.state.records, narrative: s.state.narrative }).toEqual(before)
    expect(line(s, '退掉了「泡麵')).toMatchObject({ manual: true, undoable: false })
    eachBranchReplays(s)

    expect(press(s, '泡麵', CANCEL)).toMatchObject({ ok: true })
    expect(bal(s)).toBe(255)
    expect(row(s, '泡麵').tags ?? []).not.toContain('已退')
    expect(button(s, '泡麵', REFUND)).toBeTruthy()
    expect(runInstant(s, { type: 'cancel_refund', params: { tx } })).toMatchObject({ ok: false })
    eachBranchReplays(s)
  })

  it('拆兩個帳戶付的：各自加回去', async () => {
    const { s, told } = stage()
    sys(s, 'charge', { amount: 500, what: '手續費' })
    const spent = both(s)
    expect(press(s, row(s, '手續費').label)).toMatchObject({ ok: true })
    expect(both(s)).toEqual([300, 2800])
    press(s, '手續費', CANCEL)
    expect(both(s)).toEqual(spent)
  })

  it('入帳的錢扣回去；已經花掉的不擋，扣到 0 並寫明；取消退款只加回扣掉的', async () => {
    const { s, told } = stage()
    await told(cmd('earn', { amount: 1000, what: '紅包', account: 'cash' }))
    await told(cmd('spend', { amount: 1100, what: '大衣', account: 'cash' }))
    expect(bal(s)).toBe(200)
    expect(press(s, '紅包')).toMatchObject({ ok: true })
    expect(bal(s)).toBe(0)
    expect(row(s, '紅包').sub).toContain('只扣回 ¥200')
    expect(line(s, '退掉了「紅包').text).toContain('只扣回 ¥200')
    press(s, '紅包', CANCEL)
    expect(bal(s)).toBe(200)
    eachBranchReplays(s)
  })

  it('退回來的錢又花掉了：取消退款不行，寫出差多少', async () => {
    const { s, told } = stage()
    await told(cmd('spend', { amount: 300, what: '鞋子', account: 'cash' }))
    press(s, '鞋子')
    await told(cmd('spend', { amount: 250, what: '晚餐', account: 'cash' }))
    expect(press(s, '鞋子', CANCEL)).toMatchObject({ ok: false, reason: expect.stringContaining('¥50') })
    expect([bal(s), row(s, '鞋子').tags]).toEqual([50, ['已退']])
  })

  it('超過最近十筆的，收在「更早的收支」裡，一樣能退', async () => {
    const { s, told } = stage()
    await told(cmd('spend', { amount: 7, what: '最早那筆', account: 'cash' }))
    for (let i = 0; i < 11; i++) await told(cmd('spend', { amount: 1, what: `零食${i}`, account: 'cash' }))
    expect(sections(s).find((x) => x.id === 'older')).toMatchObject({ collapsed: true })
    expect(sections(s).find((x) => x.id === 'recent').rows).toHaveLength(10)
    expect(press(s, '最早那筆')).toMatchObject({ ok: true })
    expect(bal(s)).toBe(300 - 11)
  })

  it('退掉的不算進月報', async () => {
    const { s, told, until } = stage()
    await told(cmd('spend', { amount: 45, what: '泡麵', account: 'cash' }))
    await told(cmd('spend', { amount: 30, what: '咖啡', account: 'cash' }))
    press(s, '泡麵')
    await until(40)
    const report = eco(s).reports.at(-1)
    expect(Object.values(report.expense).reduce((n: number, x: any) => n + x, 0)).toBe(30)
  })

  it('固定收入退掉：那個來源這個月收到的不算它；不改下次日期', async () => {
    const { s, told, until } = stage()
    await told(cmd('add_income', { name: '收費群', amount: 600, every: 'month', dueDay: 2 }))
    await until(3)
    const id = q(s, 'economy.incomes')[0].id
    expect(q(s, 'economy.received', { ref: id })).toBe(600)
    const have = bal(s, 'cash') + bal(s, 'bank')
    const tx = eco(s).ledger.find((t: any) => t.ref === id).id
    expect(refund(s, tx)).toMatchObject({ ok: true })
    expect(bal(s, 'cash') + bal(s, 'bank')).toBe(have - 600)
    expect(q(s, 'economy.received', { ref: id })).toBe(0)
    expect(q(s, 'economy.incomes')).toHaveLength(1)
  })

  it('沒說怎麼給、改過帳戶的收入：退收入時那筆改帳戶的轉帳一起退；取消時一起回來', async () => {
    const { s, told, ui } = stage()
    await told(cmd('earn', { amount: 200, what: '謝禮', account: '沒說' }))
    const into = both(s)
    const move = button(s, '謝禮', '改帳戶')
    await ui([{ type: move.command.type, params: { ...move.command.params, to: move.ask.options[0] } }])
    const moved = both(s)
    expect(moved).not.toEqual(into)
    expect(press(s, '謝禮')).toMatchObject({ ok: true })
    expect(both(s)).toEqual([300, 2800])
    expect(button(s, '謝禮', '改帳戶')).toBeUndefined()
    press(s, '謝禮', CANCEL)
    expect(both(s)).toEqual(moved)
    eachBranchReplays(s)
  })
})

describe('連著的欠款與薪水', () => {
  it('借來的錢退掉：欠款一起拿掉；取消退款欠款回來', async () => {
    const { s, told } = stage()
    await told(cmd('borrow', { from: '阿海', amount: 500 }))
    const borrowed = both(s)
    expect(debts(s)).toEqual([500])
    const tx = eco(s).ledger.at(-1).id
    expect(refund(s, tx)).toMatchObject({ ok: true })
    expect([both(s), debts(s)]).toEqual([[300, 2800], []])
    expect(runInstant(s, { type: 'cancel_refund', params: { tx } })).toMatchObject({ ok: true })
    expect([both(s), debts(s)]).toEqual([borrowed, [500]])
    eachBranchReplays(s)
  })

  it('還款退掉：錢回來、欠款加回去（還清的也回來）；取消退款再減掉', async () => {
    const { s, told } = stage()
    await told(cmd('borrow', { from: '阿海', amount: 500 }))
    await told(cmd('repay', { debt: eco(s).debts[0].id, amount: 200 }))
    const one = eco(s).ledger.at(-1).id
    await told(cmd('repay', { debt: eco(s).debts[0].id, amount: 300 }))
    const two = eco(s).ledger.at(-1).id
    const paid = both(s)
    expect(debts(s)).toEqual([])
    refund(s, two)
    expect(debts(s)).toEqual([300])
    refund(s, one)
    expect([debts(s), both(s).reduce((a, b) => a + b)]).toEqual([[500], 3100 + 500])
    runInstant(s, { type: 'cancel_refund', params: { tx: one } })
    runInstant(s, { type: 'cancel_refund', params: { tx: two } })
    expect([debts(s), both(s)]).toEqual([[], paid])
    eachBranchReplays(s)
  })

  it('借款先退掉之後，再退那一筆的還款：只退錢，欠款不會冒出來', async () => {
    const { s, told } = stage()
    await told(cmd('borrow', { from: '阿海', amount: 500 }))
    const loan = eco(s).ledger.at(-1).id
    await told(cmd('repay', { debt: eco(s).debts[0].id, amount: 200 }))
    const paid = eco(s).ledger.at(-1).id
    refund(s, loan)
    expect(debts(s)).toEqual([])
    refund(s, paid)
    expect([debts(s), both(s)]).toEqual([[], [300, 2800]])
  })

  it('逾期帳單付掉的那一筆：只退錢，帳單不會變回未付，寫清楚', async () => {
    const { s, told, ui } = stage()
    sys(s, 'charge', { amount: 5000, what: '管理費' })
    await told(cmd('earn', { amount: 5000, what: '獎金', account: 'bank' }))
    await ui([cmd('pay_bill', { bill: eco(s).bills[0].id })])
    expect(eco(s).bills).toEqual([])
    const tx = eco(s).ledger.at(-1).id
    expect(button(s, '管理費', REFUND).hint).toContain('帳單不會變回未付')
    const have = bal(s, 'cash') + bal(s, 'bank')
    expect(refund(s, tx)).toMatchObject({ ok: true })
    expect([bal(s, 'cash') + bal(s, 'bank'), eco(s).bills]).toEqual([have + 5000, []])
    expect(line(s, '退掉了「管理費').text).toContain('帳單不會變回未付')
  })

  it('預支薪水退掉：待發加回去；取消退款再扣掉。發掉之後就不能取消', async () => {
    const { s, work, told, until } = stage(true)
    await work()
    const have = bal(s, 'cash') + bal(s, 'bank')
    await told(cmd('advance_wage', { amount: 30 }))
    const tx = eco(s).ledger.at(-1).id
    expect(owed(s)).toBe(50)
    refund(s, tx)
    expect([bal(s, 'cash') + bal(s, 'bank'), owed(s)]).toEqual([have, 80])
    runInstant(s, { type: 'cancel_refund', params: { tx } })
    expect([bal(s, 'cash') + bal(s, 'bank'), owed(s)]).toEqual([have + 30, 50])
    refund(s, tx)
    await until(29)
    expect(owed(s)).toBe(0)
    expect(runInstant(s, { type: 'cancel_refund', params: { tx } })).toMatchObject({ ok: false, reason: expect.stringContaining('薪水') })
    eachBranchReplays(s)
  })

  it('發薪那一筆：只退錢，不加回待發（和撤銷一樣），寫清楚', async () => {
    const { s, work, until } = stage(true)
    await work()
    await until(29)
    const paid = any(s.state.events.find((e) => e.type === 'wage_paid')!.payload.tx)
    const have = bal(s, 'cash') + bal(s, 'bank')
    expect(refund(s, paid.id)).toMatchObject({ ok: true })
    expect([bal(s, 'cash') + bal(s, 'bank'), owed(s)]).toEqual([have - paid.amount, 0])
    expect(line(s, '退掉了').text).toContain('待發薪水不加回')
  })
})

describe('和撤銷（最新一輪）不會退兩次', () => {
  it('退掉之後那一行不能撤銷、寫明原因；取消退款後可以撤銷；撤銷掉的不在交易紀錄上', async () => {
    const { s, told } = stage()
    await told(cmd('spend', { amount: 45, what: '泡麵', account: 'cash' }))
    const tx = txId(s, '泡麵')
    press(s, '泡麵')
    const spent = () => turnChanges(s).find((l) => l.kind === 'change' && !l.manual && l.text.includes('泡麵'))!
    expect(spent()).toMatchObject({ undoable: false, undoWhy: expect.stringContaining('退掉') })
    expect(undoChange(s, spent().eventId)).toMatchObject({ ok: false })
    expect(bal(s)).toBe(300)

    press(s, '泡麵', CANCEL)
    expect(undoChange(s, spent().eventId)).toMatchObject({ ok: true })
    expect(bal(s)).toBe(300)
    expect(rows(s).find((r) => r.label === '泡麵')).toBeUndefined()
    expect(refund(s, tx)).toMatchObject({ ok: false })
    expect(bal(s)).toBe(300)
    eachBranchReplays(s)
  })

  it('借款：退掉之後不能撤銷那一行', async () => {
    const { s, told } = stage()
    await told(cmd('borrow', { from: '阿海', amount: 500 }))
    refund(s, eco(s).ledger.at(-1).id)
    const borrowed = turnChanges(s).find((l) => l.kind === 'change' && !l.manual && l.text.includes('阿海'))!
    expect(borrowed).toMatchObject({ undoable: false, undoWhy: expect.stringContaining('退掉') })
    expect(undoChange(s, borrowed.eventId).ok).toBe(false)
    expect([both(s), debts(s)]).toEqual([[300, 2800], []])
  })
})

describe('分支、重播、存讀檔', () => {
  it('前幾輪的退款：重生成、切換版本、讀檔都還在', async () => {
    const { s, told } = stage()
    await told(cmd('spend', { amount: 45, what: '泡麵', account: 'cash' }))
    await told()
    press(s, '泡麵')
    await regenerateTurn(s)
    const [first, second] = turnVersions(s)
    for (const v of [first!, second!, first!]) {
      switchVersion(s, v.versionId)
      expect([bal(s), row(s, '泡麵').tags]).toEqual([300, ['已退']])
    }
    const loaded = saveAndLoad(s)
    expect([bal(loaded), row(loaded, '泡麵').tags]).toEqual([300, ['已退']])
    expect(runInstant(loaded, { type: 'cancel_refund', params: { tx: txId(loaded, '泡麵') } })).toMatchObject({ ok: true })
    expect(bal(loaded)).toBe(255)
    eachBranchReplays(loaded)
    eachBranchReplays(s)
  })

  it('最新一輪退掉之後重生成：新版記的那一筆沒有退；切回原版還是退掉的', async () => {
    const { s, told } = stage()
    await told(cmd('spend', { amount: 45, what: '泡麵', account: 'cash' }))
    press(s, '泡麵')
    await regenerateTurn(s)
    expect([bal(s), row(s, '泡麵').tags]).toEqual([255, undefined])
    eachBranchReplays(s)
    switchVersion(s, turnVersions(s)[0]!.versionId)
    expect([bal(s), row(s, '泡麵').tags]).toEqual([300, ['已退']])
    eachBranchReplays(s)
  })

  it('最新一輪退掉之後重新萃取：那一版記的換掉了，重新記的照扣；重播一致', async () => {
    const { s, told } = stage()
    await told(cmd('spend', { amount: 45, what: '泡麵', account: 'cash' }))
    press(s, '泡麵')
    await reextractTurn(s)
    expect([bal(s), row(s, '泡麵').tags, rows(s)]).toEqual([255, undefined, [expect.anything()]])
    eachBranchReplays(s)
    expect(bal(saveAndLoad(s))).toBe(255)
  })
})

// ---- 真的模組與世界資料 ----

function real() {
  const next: { extraction: unknown[]; intent: unknown[] } = { extraction: [], intent: [] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.start = { ...x.start, locationId: 'fsic_2307', time: 10 * 60 }
    for (const a of x.start.modules.economy.accounts) if (a.id === 'bank') a.balance = 100_000
    for (const t of x.modules.encounters.tables) t.chance = 0
    for (const e of x.modules.organization.events) e.chance = 0
    x.modules.phone.proactive = { ...x.modules.phone.proactive, perDay: 0 }
    for (const p of Object.values<any>(x.modules.phone.people ?? {})) delete p.perDay
    return x
  }
  const { session: s } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '櫃台的人把東西推過來，燈管嗡嗡響著。',
      extraction: () => JSON.stringify({ narrativeLine: '在現場', facts: [], commands: next.extraction.splice(0) }),
    },
    lustincity.modules,
    { world },
  )
  const say = (input: string, intent: unknown[] = [], extraction: unknown[] = []) => {
    next.intent = intent
    next.extraction = extraction
    return runTurn(s, input)
  }
  return { s, say }
}

describe('可能重複的那一筆、簽約帶出的錢', () => {
  it('交易紀錄上看得到「可能是同一筆」；退掉之後不再寫', async () => {
    const { s, say } = real()
    await say('交錢。', [], [cmd('spend', { amount: 5000, what: '交給老師的錢', account: 'bank' })])
    await say('報名。', [], [cmd('record_course', { name: '攝影課', status: 'taking', weeks: 8, paid: 5000, account: 'bank' })])
    await say('回家。')
    const marked = () => rows(s).filter((r) => r.sub?.includes('可能是同一筆'))
    expect(marked()).toHaveLength(1)
    expect(marked()[0].sub).toContain('和第 1 輪的「交給老師的錢 ¥5,000」可能是同一筆')
    const had = q(s, 'economy.balance')
    expect(refund(s, marked()[0].id)).toMatchObject({ ok: true })
    expect(q(s, 'economy.balance')).toBe(had + 5000)
    expect(marked()).toEqual([])
    eachBranchReplays(s)
  })

  it('最新一輪：像的那一筆在交易紀錄退掉了，本輪變化也不再提醒；取消退款就再提醒；讀檔、重播一樣', async () => {
    const { s, say } = real()
    const course = (name: string, paid: number) => cmd('record_course', { name, status: 'taking', weeks: 8, paid, account: 'bank' })
    await say('交錢。', [], [cmd('spend', { amount: 5000, what: '交給老師的錢', account: 'bank' })])
    const first = eco(s).ledger.at(-1).id
    await say('報名。', [], [course('攝影課', 5000)])
    const flagged = (x: Session) => turnChanges(x).filter((l) => l.maybeSame)
    expect(flagged(s)).toHaveLength(1)
    expect(refund(s, first)).toMatchObject({ ok: true })
    expect(flagged(s)).toEqual([])
    expect(flagged(saveAndLoad(s))).toEqual([])
    // 這一筆本身照舊，還是撤得了
    expect(turnChanges(s).find((l) => l.kind === 'change' && !l.manual && l.text.includes('花了 ¥5,000'))).toMatchObject({ undoable: true })
    expect(runInstant(s, { type: 'cancel_refund', params: { tx: first } })).toMatchObject({ ok: true })
    expect(flagged(s)).toHaveLength(1)
    eachBranchReplays(s)
  })

  it('退掉的那一筆之後不再拿來提醒「可能是同一筆」', async () => {
    const { s, say } = real()
    await say('交錢。', [], [cmd('spend', { amount: 5000, what: '交給老師的錢', account: 'bank' })])
    expect(refund(s, eco(s).ledger.at(-1).id)).toMatchObject({ ok: true })
    await say('報名。', [], [cmd('record_course', { name: '攝影課', status: 'taking', weeks: 8, paid: 5000, account: 'bank' })])
    expect(turnChanges(s).some((l) => l.maybeSame)).toBe(false)
    expect(rows(s).some((r) => r.sub?.includes('可能是同一筆'))).toBe(false)
    eachBranchReplays(s)
  })

  it('退掉的那一筆不拿來抵之後的扣款：同一輪又扣同樣的錢照扣', async () => {
    const { s, say } = real()
    await say('交錢。', [], [cmd('spend', { amount: 5000, what: '交給老師的錢', account: 'bank' })])
    refund(s, eco(s).ledger.at(-1).id)
    const had = q(s, 'economy.balance')
    resolveCommands(s, [any({ id: 'z.buy', tier: 2, source: 'extraction', type: 'record_course', params: { name: '攝影課', status: 'taking', weeks: 8, paid: 5000, account: 'bank' } })], { ambient: false })
    expect(q(s, 'economy.balance')).toBe(had - 5000)
  })

  it('退掉押金之後不能撤銷整個簽約（不然會退兩次）', async () => {
    const { s, say } = real()
    await runAction(s, 'housing.rent')
    await say('再看一眼。')
    const offer = q(s, 'contract.offers').find((o: any) => o.subject === 'fsic_2307')
    expect(offer).toBeTruthy()
    await say('我租了，現在就簽。', [cmd('sign_contract', { offer: offer.id })])
    const deposit = eco(s).ledger.at(-1)
    const had = q(s, 'economy.balance')
    expect(refund(s, deposit.id)).toMatchObject({ ok: true })
    const sign = turnChanges(s).find((l) => l.kind === 'change' && !l.manual && l.text.includes(`簽下${offer.title}`))!
    expect(undoChange(s, sign.eventId).ok).toBe(false)
    expect(q(s, 'economy.balance')).toBe(had - deposit.amount)
    eachBranchReplays(s)
  })
})
