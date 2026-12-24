// 萃取不重複記（dev/reviews/whitebox-2026-12-24-extraction-split.md 結論 4）：給萃取看最近三輪記過的帳、同一件事只記一處、沒寫帳戶的先微信再銀行卡。
// 測試自己帶經濟的資料；世界包設的扣款順序在 fix2-money.test.ts 檢查。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { undoChange } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import type { Session } from '../src/pipeline/session'
import { reextractTurn, regenerateTurn, runTurn, type TurnResult } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60

const ECONOMY = {
  currency: { prefix: '¥', suffix: '' },
  payOrder: ['wallet', 'bank', 'cash'],
  livingOrder: ['wallet', 'cash', 'bank'],
  billOrder: ['bank', 'wallet', 'cash'],
  fineOrder: ['cash', 'wallet', 'bank'],
  lifestyle: { food: [{ id: 'plain', name: '吃飯', monthly: 3000 }] },
  lifestyleNames: { food: '飲食' },
  majorAmount: 3000,
  overdueStress: 10,
  wealthBands: [{ min: 0, label: '普通' }],
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
}
const c = (type: string, params: Record<string, unknown> = {}) => ({ type, params })
const spend = (amount: number, what: string, account?: string) => c('spend', { amount, what, ...(account ? { account } : {}) })

function stage(o: { cash?: number; wallet?: number; bank?: number; expenses?: unknown[] } = {}) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.modules = { ...x.modules, economy: structuredClone(ECONOMY) }
    const accounts = [
      { id: 'cash', name: '現金', kind: 'cash', balance: o.cash ?? 1000 },
      { id: 'wallet', name: '微信', kind: 'wallet', balance: o.wallet ?? 1000 },
      { id: 'bank', name: '銀行卡', kind: 'bank', balance: o.bank ?? 10000 },
    ]
    x.start.modules = { economy: { accounts, expenses: o.expenses ?? [], debts: [], lifestyle: { food: 'plain' } } }
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她照著話做了。',
      extraction: () => JSON.stringify({ narrativeLine: '做了一件事', facts: [], commands: next.extraction.splice(0) }),
      summarization: '{"text":"這幾天都在忙。","keyFacts":[]}',
    },
    [economyModule] as GameModule[],
    { world },
  )
  const play = (p: { intent?: unknown[]; extraction?: unknown[] } = {}, input = '照常過', to: Session = s) => {
    next.intent = [...(p.intent ?? [])]
    next.extraction = [...(p.extraction ?? [])]
    return runTurn(to, input)
  }
  const sent = (task: string) => fake.calls.filter((x) => x.task === task).map((x) => x.user)
  /** 最後一次萃取看到的「最近幾輪記過的帳」（沒有這一節是 null） */
  const seen = () => section(sent('extraction').at(-1)!)
  return { s, play, sent, seen, next }
}

const TITLE = '【最近幾輪記過的帳】'
/** 白箱實測過的原句，改字要重新量 */
const NOTE =
  '這些是之前幾輪的，不含這一輪，已經記好了。看這一輪的正文有沒有重新買一次、重新收一次（又挑、又點、又拿到東西，又有人給錢）：有，就是新的一筆，照記，東西和金額和上面一樣也要記（例：每天買同樣的早飯）。只是上面那一筆的後續（東西上一輪就拿到了、這一輪才寫掃碼，付款的提示音，把買好的東西拿回家，吃掉、用掉之前買的東西，把收下的錢放進包裡），不要再記。'
const ONCE =
  '同一件事只記一處：和某個人有關、之後見到他用得到的，寫進 npcNotes，就不要再寫成 facts；已經用指令記的（付款、欠款、東西、行程、聯絡人）不要再寫成 facts 或 npcNotes。'

function section(user: string): string[] | null {
  const i = user.indexOf(TITLE)
  return i < 0 ? null : user.slice(i + TITLE.length + 1, user.indexOf('\n\n', i)).split('\n')
}
const balances = (s: Session) => Object.fromEntries(any(s.state.modules.economy).accounts.map((a: any) => [a.id, a.balance]))
const spent = (s: Session) => any(s.state.modules.economy).ledger.map((t: any) => t.amount)
let n = 0
const send = (s: Session, source: string, type: string, params: Record<string, unknown>) => resolveCommands(s, [any({ id: `x${++n}`, source, tier: 2, type, params })], { ambient: false })
const change = (r: TurnResult, text: string) => r.changes.find((x) => x.text.includes(text))!

describe('萃取看得到最近三輪記過的帳', () => {
  it('沒有帳時整節不出現；意圖解析與正文從來沒有這一節', async () => {
    const { play, sent, seen } = stage()
    await play({ extraction: [spend(20, '橘子')] })
    expect(seen()).toBeNull()
    await play()
    expect(seen()).not.toBeNull()
    for (const task of ['intent', 'narration']) for (const u of sent(task)) expect(u).not.toContain(TITLE)
  })

  it('一輪一行：時間、金額、做什麼、哪個帳戶，後面接實測的那一句；緊接在經濟的狀態後面', async () => {
    const { play, sent, seen } = stage()
    await play({ extraction: [spend(20, '橘子'), c('earn', { amount: 2000, what: '說好的報酬', account: 'cash' })] })
    await play({ extraction: [spend(30, '地鐵', 'bank')] })
    await play()
    const lines = seen()!
    expect(lines).toHaveLength(3)
    expect(lines[0]).toMatch(/^- 第 1 天（週一）\d\d:\d\d：花了 ¥20（橘子），從微信付；收入 ¥2,000（說好的報酬），入現金$/)
    expect(lines[1]).toMatch(/^- 第 1 天（週一）\d\d:\d\d：花了 ¥30（地鐵），從銀行卡付$/)
    expect(lines[2]).toBe(NOTE)
    const titles = [...sent('extraction').at(-1)!.matchAll(/^【(.+?)】$/gm)].map((m) => m[1])
    expect(titles[titles.indexOf('經濟') + 1]).toBe('最近幾輪記過的帳')
  })

  it('只給三輪；這一輪玩家自己付的在判定摘要裡，不重複列', async () => {
    const { play, sent, seen } = stage()
    await play({ extraction: [spend(11, '豆漿')] })
    await play({ extraction: [spend(12, '包子')] })
    await play()
    await play({ intent: [spend(13, '車票')] })
    // 第 4 輪：看得到第 1–3 輪的，自己的車票在判定摘要
    expect(seen()!.join('\n')).toContain('豆漿')
    expect(seen()!.join('\n')).not.toContain('車票')
    expect(sent('extraction').at(-1)).toContain('花了 ¥13（車票）')
    await play()
    expect(seen()!.join('\n')).not.toContain('豆漿')
    expect(seen()!.join('\n')).toMatch(/包子[\s\S]*車票/)
    await play()
    await play()
    await play()
    expect(seen()).toBeNull()
  })

  it('兩輪之間在介面上付的也看得到；撤銷掉的不列', async () => {
    const { s, play, seen } = stage()
    const r = await play({ extraction: [spend(20, '橘子'), spend(40, '蘋果')] })
    expect(undoChange(s, change(r, '橘子').eventId)).toMatchObject({ ok: true })
    send(s, 'ui', 'transfer', { from: 'bank', to: 'cash', amount: 500 })
    await play()
    expect(seen()!.join('\n')).not.toContain('橘子')
    expect(seen()![0]).toContain('花了 ¥40（蘋果），從微信付；轉帳 ¥500（銀行卡轉到現金）')
  })

  it('自動扣的帳單列出來；生活費不列（不然今天的午飯會被當成記過了）', async () => {
    const { play, seen } = stage({ expenses: [{ id: 'net', name: '網路費', amount: 100, every: 'day', account: 'bank' }] })
    await play({ intent: [c('wait', { minutes: DAY, activity: '休息' })] })
    await play()
    expect(seen()!.join('\n')).toContain('花了 ¥100（網路費），從銀行卡付')
    expect(seen()!.join('\n')).not.toContain('生活費')
  })

  it('只有生活費時整節不出現', async () => {
    const { play, seen } = stage()
    await play({ intent: [c('wait', { minutes: DAY, activity: '休息' })] })
    await play()
    expect(seen()).toBeNull()
  })

  it('帳很多時只列最後 20 筆', async () => {
    const { play, seen } = stage()
    await play({ extraction: Array.from({ length: 25 }, (_, i) => spend(i + 1, `第${i + 1}樣`)) })
    await play()
    expect(seen()![0]!.match(/花了 ¥\d+/g)).toEqual(Array.from({ length: 20 }, (_, i) => `花了 ¥${i + 6}`))
  })

  it('同樣金額、同樣名目的新一筆照記：引擎不擋（每天的午飯）', async () => {
    const { s, play } = stage()
    for (let i = 0; i < 3; i++) await play({ extraction: [spend(15, '午飯')] })
    expect(spent(s)).toEqual([-15, -15, -15])
  })
})

describe('再記一次：看到那一輪之前的帳，看不到這一輪自己記的', () => {
  it('和第一次記的時候看到的一模一樣', async () => {
    const { s, play, sent, seen, next } = stage()
    await play({ extraction: [spend(20, '橘子')] })
    await play({ intent: [spend(13, '車票')], extraction: [spend(40, '蘋果')] })
    const first = seen()!
    expect(first.join('\n')).toContain('橘子')
    next.extraction = [spend(40, '蘋果')]
    await reextractTurn(s)
    expect(sent('extraction')).toHaveLength(3)
    expect(seen()).toEqual(first)
    expect(spent(s)).toEqual([-20, -13, -40])
  })

  it('第一輪自己記的不會讓這一節出現；重寫正文、存讀檔之後也一樣', async () => {
    const { s, play, seen, next } = stage()
    await play({ extraction: [spend(20, '橘子')] })
    next.extraction = [spend(20, '橘子')]
    await reextractTurn(s)
    expect(seen()).toBeNull()
    next.extraction = [spend(21, '橘子')]
    await regenerateTurn(s)
    expect(seen()).toBeNull()
    const loaded = saveAndLoad(s)
    await play({}, '照常過', loaded)
    expect(seen()!.join('\n')).toContain('花了 ¥21（橘子）')
    expect(seen()!.join('\n')).not.toContain('¥20')
  })
})

describe('同一件事只記一處', () => {
  it('合成一個請求時寫在 facts 的說明後面，只寫一次', async () => {
    const { play, sent } = stage()
    await play()
    const u = sent('extraction').at(-1)!
    expect(u).toContain(`這一輪沒有這樣的事就省略 facts。\n${ONCE}\n"commands"`)
    expect(u.split(ONCE)).toHaveLength(2)
  })

  it('拆成三個請求時不加（那一句講到兩段的欄位）', async () => {
    const { s, play, sent } = stage()
    s.ai.config.extractionSplit = true
    await play()
    expect(sent('extraction')).toHaveLength(3)
    for (const u of sent('extraction')) expect(u).not.toContain('同一件事只記一處')
  })
})

describe('沒寫帳戶：先微信、再銀行卡，付現金的要寫明；判定摘要寫各帳戶付了多少', () => {
  it('花錢：微信不夠用銀行卡補，不動現金；寫了微信、不夠時也一樣', () => {
    const { s } = stage({ wallet: 500 })
    expect(send(s, 'extraction', 'spend', { amount: 600, what: '鞋' }).facts).toEqual(['花了 ¥600（鞋），從微信付 ¥500、從銀行卡付 ¥100'])
    expect(balances(s)).toEqual({ cash: 1000, wallet: 0, bank: 9900 })
    send(s, 'intent', 'spend', { amount: 100, what: '帽子', account: 'wallet' })
    expect(balances(s)).toEqual({ cash: 1000, wallet: 0, bank: 9800 })
  })

  it('收錢：沒寫帳戶進微信；寫了現金進現金；系統記的收入照舊', () => {
    const { s } = stage()
    send(s, 'extraction', 'earn', { amount: 12, what: '室友轉來的飯錢' })
    expect(balances(s)).toEqual({ cash: 1000, wallet: 1012, bank: 10000 })
    send(s, 'extraction', 'earn', { amount: 200, what: '紅包', account: 'cash' })
    send(s, 'system', 'earn', { amount: 300, what: '結清' })
    expect(balances(s)).toEqual({ cash: 1500, wallet: 1012, bank: 10000 })
  })

  it('還款、扣款、罰款、自動帳單的判定摘要都寫出帳戶；拆開付的寫各多少', async () => {
    const { s, play } = stage({ bank: 300, wallet: 200, expenses: [{ id: 'net', name: '網路費', amount: 100, every: 'day', account: 'bank' }] })
    send(s, 'system', 'owe', { to: '阿明', amount: 400, what: '飯錢' })
    expect(send(s, 'intent', 'repay', { debt: '阿明' }).facts).toEqual(['還清阿明 ¥400，從銀行卡付 ¥300、從微信付 ¥100'])
    expect(send(s, 'system', 'charge', { amount: 300, what: '頭髮護理' }).facts).toEqual(['花了 ¥300（頭髮護理），從微信付 ¥100、從現金付 ¥200'])
    expect(send(s, 'system', 'charge', { amount: 100, what: '罰款', order: 'fine' }).facts).toEqual(['花了 ¥100（罰款），從現金付'])
    send(s, 'system', 'earn', { amount: 5000, what: '匯款', account: 'bank' })
    const r = await play({ intent: [c('wait', { minutes: DAY, activity: '休息' })] })
    expect(r.brief.facts).toContain('網路費 ¥100 已扣款，從銀行卡付')
  })

  it('生活費照自己的順序：微信用完動現金，銀行卡留給房租', async () => {
    const { s, play } = stage({ wallet: 0 })
    await play({ intent: [c('wait', { minutes: DAY, activity: '休息' })] })
    expect(balances(s)).toEqual({ cash: 900, wallet: 0, bank: 10000 })
  })
})
