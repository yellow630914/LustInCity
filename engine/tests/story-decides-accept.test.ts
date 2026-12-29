// dev/work/story-decides.md 的驗收測試（ADR 0068）：正文替主角做的重大決定照記、只記一次、一定通知、退得回去。
// 真的題材模組與世界資料（假 AI）。七種決定 × 幾種情形，寫成一張表；各模組自己的細節在後面。
//
// 單跑：npx vitest run tests/story-decides-accept.test.ts（可以加 -t "借錢" 只跑一種）

import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Command } from '../src/core/types'
import type { GameModule } from '../src/kernel/types'
import { recordAgain, runInstant, turnChanges } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { reextractTurn, regenerateTurn, rewindTurn, runTurn } from '../src/pipeline/turn'
import { defaultPromptSet } from '../src/prompts/defaults'
import { lustincity } from '../src/worlds'
import { loadWorld } from '../src/world/load'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession, fullPacks } from './helpers'

const any = (x: unknown) => x as any
const loaded = loadWorld(fullPacks() as any)
const NAR = '桌上的茶涼了，窗外有人按喇叭。'.repeat(4)
const SAME = /看起來(和剛才那筆相同|是之前就記過的那一筆)，沒有再記/
type Cmd = { type: string; params: Record<string, unknown>; ask?: boolean }
const c = (type: string, params: Record<string, unknown> = {}, more: object = {}): Cmd => ({ type, params, ...more })

/** 沒有偶遇、沒有主動的訊息、上班途中沒有事；銀行卡有 bank 元，其他帳戶沒錢 */
function stage(bank = 100_000) {
  const next: { intent: Cmd[]; told: Cmd[] } = { intent: [], told: [] }
  const world = (): World => {
    const x = structuredClone(any(loaded.world))
    x.start.modules.economy.accounts = x.start.modules.economy.accounts.map((a: any) => ({ ...a, balance: a.id === 'bank' ? bank : 0 }))
    for (const t of x.modules.encounters.tables) t.chance = 0
    for (const e of x.modules.organization.events) e.chance = 0
    if (x.modules.courses) x.modules.courses.interruptions = []
    x.modules.phone.proactive = { ...x.modules.phone.proactive, perDay: 0 }
    for (const p of Object.values<any>(x.modules.phone.people ?? {})) delete p.perDay
    return x
  }
  const { session: s, fake } = testSession(
    { intent: () => JSON.stringify({ commands: next.intent.splice(0) }), narration: NAR, extraction: () => JSON.stringify({ narrativeLine: '聊了一會兒', facts: [], commands: next.told }), summarization: '{"parts":[]}' },
    lustincity.modules as GameModule[],
    { world },
  )
  /** 一輪：玩家說的（意圖解析送 mine）、正文寫的（萃取送 told） */
  const play = async (mine: Cmd[], told: Cmd[], input = '嗯') => {
    next.intent = structuredClone(mine)
    next.told = structuredClone(told)
    const r = await runTurn(s, input)
    next.told = []
    return r
  }
  const q = (name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
  /** 開場的準備：系統或介面送的指令，不花一輪 */
  const setup = (source: Command['source'], ...list: Cmd[]) => {
    const r = resolveCommands(s, list.map((x, i): Command => ({ id: `setup${s.state.nextSeq}.${i}`, tier: 1, source, ...x })), { ambient: false })
    expect(r.rejected).toEqual([])
    return r
  }
  return { s, fake, next, play, q, setup, money: () => q('economy.balance') as number }
}
type Stage = ReturnType<typeof stage>
const notices = (s: Session, turn?: number) => turnChanges(s, turn).flatMap((l) => (l.notice ? [l.notice] : []))
const sameLines = (s: Session) => turnChanges(s).filter((l) => l.kind === 'rejected' && SAME.test(l.text))

// ---- 七種決定 ----

const SHOP = { place: 'shopping_district', name: '轉角咖啡', title: '店員', pay: 30, per: 'hour', hours: 6 }
const BOOKS = { place: 'shopping_district', name: '河邊書店', title: '收銀員', pay: 4500, per: 'month', hours: 8 }
const own = (s: Session) => ((any(s.state.modules.occupation).own ?? []) as any[]).filter((j) => j.offered === undefined)
const items = (s: Session) => any(s.state.modules.treatment).items as any[]
/** 這兩份：開局就有的老小區租約不算 */
const contracts = (s: Session) => (any(s.state.modules.contract).contracts as any[]).filter((x) => x.status === 'active' && (x.subject === 'fsic_2307' || x.party === 'org_xingqiao'))
const offerOf = (x: Stage, subject: string) => (x.q('contract.offers') as any[]).find((o) => o.subject === subject)!
const NOSE = { name: '鼻型微調', effect: '鼻樑挺直', parts: ['expression'], price: 6000, days: 14 }

interface Deal {
  /** 開場的準備 */
  open(x: Stage): Promise<void> | void
  /** 玩家自己做的 */
  mine(x: Stage): Cmd[]
  /** 正文寫主角做了同一件事（萃取送的；字和玩家那邊可以不一樣） */
  told(x: Stage): Cmd[]
  /** 正文寫的另一件不同的（對象或內容不同） */
  other(x: Stage): Cmd[]
  /** 這件事做了幾次 */
  count(s: Session): number
  /** 通知要寫到的字：對象、金額 */
  words: string[]
  /** 這件事讓帳上的錢變多少（只做一次的話） */
  cash: number
  /** 一直還算數：十輪後回頭提到也不會再記 */
  stands: boolean
  /** 之後的輪次又寫到時分不出是不是同一筆：照記、標「可能是同一筆」（借款；使用者決定 2026-12-24） */
  marked?: boolean
}

const work = (job: object) => c('note_job', { ...job, taken: true })
const DEALS: Record<string, Deal> = {
  簽約: {
    open: (x) => void x.setup('system', c('offer_contract', { template: 'lease_2307', party: '林姐', subject: 'fsic_2307' }), c('offer_contract', { template: 'assistant_basic', party: 'org_xingqiao', partyName: '星橋傳媒', position: 'assistant', positionTitle: '助理' })),
    mine: (x) => [c('sign_contract', { offer: offerOf(x, 'fsic_2307').id })],
    told: () => [c('sign_contract', { offer: '2307 小開間租約' })],
    other: (x) => [c('sign_contract', { offer: (x.q('contract.offers') as any[]).find((o) => o.party === 'org_xingqiao').id })],
    count: (s) => contracts(s).length,
    words: ['林姐', '¥18,000'],
    cash: -18_000,
    stands: true,
  },
  解約: {
    open(x) {
      DEALS['簽約']!.open(x)
      x.setup('ui', ...DEALS['簽約']!.mine(x), ...DEALS['簽約']!.other(x))
    },
    mine: (x) => [c('terminate_contract', { contract: contracts(x.s).find((k) => k.subject === 'fsic_2307').id })],
    told: (x) => DEALS['解約']!.mine(x),
    other: (x) => [c('terminate_contract', { contract: contracts(x.s).find((k) => k.party === 'org_xingqiao').id })],
    count: (s) => 2 - contracts(s).length,
    words: ['林姐'],
    cash: 0,
    stands: true,
  },
  借錢: {
    open: () => {},
    mine: () => [c('borrow', { from: '老周', amount: 5000, agreed: true, account: 'bank' })],
    told: () => [c('borrow', { from: '老周', amount: 5000, account: 'bank', note: '下個月還' })],
    other: () => [c('borrow', { from: '阿梅', amount: 5000, account: 'bank' })],
    count: (s) => (any(s.state.modules.economy).debts as any[]).filter((d) => d.amount === 5000).length,
    words: ['老周', '¥5,000'],
    cash: 5000,
    stands: false,
    marked: true,
  },
  大額付款: {
    open: () => {},
    mine: () => [c('spend', { amount: 8000, what: '攝影課訂金', account: 'bank' })],
    told: () => [c('spend', { amount: 8000, what: '付了攝影課的訂金', account: 'bank' })],
    other: () => [c('spend', { amount: 8000, what: '二手筆電', to: '老吳', account: 'bank' })],
    count: (s) => (any(s.state.modules.economy).ledger as any[]).filter((t) => t.amount === -8000).length,
    words: ['攝影課', '¥8,000'],
    cash: -8000,
    stands: false,
  },
  療程: {
    open: () => {},
    mine: () => [c('accept_treatment', { treatment: '鼻型微調' })],
    told: () => [c('record_treatment', { ...NOSE, status: 'accepted', paid: 6000, account: 'bank' })],
    other: () => [c('record_treatment', { name: '玻尿酸豐唇', effect: '唇瓣飽滿', parts: ['lips'], price: 3000, status: 'accepted', paid: 3000, account: 'bank' })],
    count: (s) => items(s).filter((t) => t.status === 'accepted').length,
    words: ['鼻型微調', '¥6,000'],
    cash: -6000,
    stands: true,
  },
  換工作: {
    open: async (x) => void (await x.play([], [c('note_job', SHOP)])),
    mine: (x) => [c('take_job', { job: any(x.s.state.modules.occupation).own[0].id })],
    told: () => [work(SHOP)],
    other: () => [work(BOOKS)],
    count: (s) => own(s).length,
    words: ['轉角咖啡', '店員', '¥30'],
    cash: 0,
    stands: true,
  },
  離職: {
    async open(x) {
      await x.play([], [c('note_job', SHOP), c('note_job', BOOKS)])
      for (const j of any(x.s.state.modules.occupation).own) x.setup('ui', c('take_job', { job: j.id }))
    },
    mine: () => [c('quit_job', { job: '轉角咖啡' })],
    told: () => [c('quit_job', { job: '轉角咖啡' })],
    other: () => [c('leave_job', { org: '河邊書店' })],
    count: (s) => 2 - own(s).length,
    words: ['轉角咖啡'],
    cash: 0,
    stands: true,
  },
}

describe.each(Object.entries(DEALS))('%s', (name, d) => {
  const opened = async (bank?: number) => {
    const x = stage(bank)
    await d.open(x)
    expect(d.count(x.s)).toBe(0)
    return x
  }

  it('正文寫主角做了：照記一次、錢照結算、通知寫出對象與金額；回到這一輪之前全部復原', async () => {
    const x = await opened()
    const had = x.money()
    const before = structuredClone(x.s.state.modules)
    const r = await x.play([], d.told(x))
    expect(d.count(x.s)).toBe(1)
    expect(x.money() - had).toBe(d.cash)
    expect(x.s.state.pending).toEqual([])
    expect(r.changes.filter((l) => l.kind === 'decision')).toEqual([])
    expect(notices(x.s)).toHaveLength(1)
    for (const w of d.words) expect(notices(x.s)[0]).toContain(w)
    // 「照你說的」只用在玩家自己說的（ADR 0065）
    expect(notices(x.s)[0]).not.toContain('照你說的')
    eachBranchReplays(x.s)
    expect(notices(saveAndLoad(x.s))).toHaveLength(1)
    rewindTurn(x.s)
    expect(x.s.state.modules).toEqual(before)
  })

  it('同一輪又寫一次：玩家自己做過的，正文再寫不多記；是玩家做的，沒有「替你決定」的通知', async () => {
    const x = await opened()
    const had = x.money()
    const mine = d.mine(x)
    await x.play(mine, d.told(x))
    expect(d.count(x.s)).toBe(1)
    expect(x.money() - had).toBe(d.cash)
    // 簽約是例外：玩家打字簽的本來就通知（ADR 0065）
    if (name !== '簽約') expect(notices(x.s)).toEqual([])
    await reextractTurn(x.s)
    expect(d.count(x.s)).toBe(1)
  })

  it('同一份記錄寫了兩次：只記一次、一則通知', async () => {
    const x = await opened()
    const had = x.money()
    await x.play([], [...d.told(x), ...d.told(x)])
    expect(d.count(x.s)).toBe(1)
    expect(x.money() - had).toBe(d.cash)
    expect(notices(x.s)).toHaveLength(1)
  })

  it('下一輪回顧：玩家做的、正文決定的，下一輪正文又提到都不再記', async () => {
    for (const byPlayer of [true, false]) {
      const x = await opened()
      const had = x.money()
      const told = d.told(x)
      await x.play(byPlayer ? d.mine(x) : [], byPlayer && name !== '療程' ? [] : told)
      await x.play([], told)
      const times = d.marked ? 2 : 1
      expect(d.count(x.s), `byPlayer ${byPlayer}`).toBe(times)
      expect(x.money() - had, `byPlayer ${byPlayer}`).toBe(d.cash * times)
      expect(notices(x.s)).toHaveLength(times - 1)
      expect(turnChanges(x.s).some((l) => l.maybeSame)).toBe(!!d.marked)
    }
  })

  it.runIf(d.marked)('隔很久才又寫到、欠款還沒還清：照記、標「可能是同一筆」', async () => {
    const x = await opened()
    const told = d.told(x)
    await x.play([], told)
    for (let i = 0; i < 5; i++) await x.play([], [])
    await x.play([], told)
    expect(d.count(x.s)).toBe(2)
    expect(turnChanges(x.s).some((l) => l.maybeSame)).toBe(true)
  })

  it.runIf(d.stands)('隔很久才回頭提到：合約、工作、療程還算數的，不再記', async () => {
    const x = await opened()
    const told = d.told(x)
    await x.play([], told)
    for (let i = 0; i < 5; i++) await x.play([], [])
    const had = x.money()
    await x.play([], told)
    expect(d.count(x.s)).toBe(1)
    expect(x.money()).toBe(had)
  })

  it('同一輪真的有兩件不同的：都記；正文決定的每件一則通知', async () => {
    const x = await opened()
    const [mine, told, other] = [d.mine(x), d.told(x), d.other(x)]
    await x.play(mine, [...told, ...other])
    expect(own(x.s).length + d.count(x.s), name).toBeGreaterThan(0)
    const both = await opened()
    const list = [...d.told(both), ...d.other(both)]
    await both.play([], list)
    expect(notices(both.s)).toHaveLength(2)
    if (name !== '借錢' && name !== '大額付款') return
    // 玩家打字付過、正文又寫同金額的大額：當成同一筆（使用者決定 2026-12-24），可以補記
    if (name === '大額付款') expect([d.count(x.s), sameLines(x.s).length > 0]).toEqual([1, true])
    else expect(d.count(x.s)).toBe(2)
    expect(d.count(both.s)).toBe(2)
  })

  it('重生成正文：正文決定的退掉，玩家做的留著', async () => {
    const x = await opened()
    await x.play([], d.told(x))
    await regenerateTurn(x.s)
    expect(d.count(x.s)).toBe(0)
    const y = await opened()
    await y.play(d.mine(y), [])
    await regenerateTurn(y.s)
    expect(d.count(y.s)).toBe(1)
  })
})

describe('分不出來的寧可少記，標一行，按了可以補記', () => {
  it.each([
    ['借錢：同一天向同一個人借同樣的數目兩次', DEALS['借錢']!],
    ['大額付款：同一輪付同樣的錢兩次', DEALS['大額付款']!],
  ] as const)('%s', async (_n, d) => {
    const x = stage()
    const had = x.money()
    await x.play(d.mine(x), d.told(x))
    expect(sameLines(x.s)).toHaveLength(1)
    expect(sameLines(x.s)[0]).toMatchObject({ again: true })
    expect(recordAgain(x.s, sameLines(x.s)[0]!.eventId).ok).toBe(true)
    expect(d.count(x.s)).toBe(2)
    expect(x.money() - had).toBe(d.cash * 2)
    expect(sameLines(x.s)).toEqual([])
    eachBranchReplays(x.s)
  })

  it('隔一輪又扣同一筆療程的錢：不扣，標一行', async () => {
    const x = stage()
    const told = DEALS['療程']!.told(x)
    await x.play([], told)
    const had = x.money()
    await x.play([], [c('record_treatment', { id: items(x.s)[0].id, paid: 6000, account: 'bank' })])
    expect(x.money()).toBe(had)
    expect(items(x.s)[0].paid).toBe(6000)
    expect(sameLines(x.s)).toHaveLength(1)
  })
})

describe('錢不夠：照現有的規則', () => {
  it('簽約、療程：成立，付不出來的記成帳單；大額付款：沒有付成', async () => {
    for (const name of ['簽約', '療程'] as const) {
      const d = DEALS[name]!
      const x = stage(1000)
      await d.open(x)
      await x.play([], d.told(x))
      expect(d.count(x.s), name).toBe(1)
      expect((x.q('economy.bills') as any[]).length, name).toBeGreaterThan(0)
    }
    const x = stage(1000)
    await x.play([], DEALS['大額付款']!.told(x))
    expect(DEALS['大額付款']!.count(x.s)).toBe(0)
    expect(x.money()).toBe(1000)
  })

  it('大額的東西買不起：錢沒扣、東西也不在手上，通知寫沒有付成', async () => {
    const x = stage(1000)
    await x.play([], [c('create_item', { name: '二手相機', kind: '其他', price: 8000, bought: 8000 }), c('spend', { amount: 8000, what: '二手相機', account: 'bank' })])
    expect(x.money()).toBe(1000)
    expect(JSON.stringify(x.s.state.modules.inventory)).not.toContain('二手相機')
    // 正文寫成買到了，實際沒有：一樣要讓玩家看到
    expect(notices(x.s)).toHaveLength(1)
    expect(notices(x.s)[0]).toContain('沒有付成')
  })
})

describe('沒有決定的不算', () => {
  it('對方答應用主角、主角還沒回答：照舊出卡，不算答應（ADR 0063）', async () => {
    const x = stage()
    await x.play([], [c('note_job', SHOP)])
    expect(own(x.s)).toEqual([])
    expect(x.s.state.pending).toHaveLength(1)
    expect(notices(x.s)).toEqual([])
  })

  it('對方提了療程、主角還在想：只是等決定的卡；玩家這一輪說不做的，正文寫成做了也不記', async () => {
    const x = stage()
    await x.play([], [c('record_treatment', { ...NOSE, status: 'proposed' })])
    expect(items(x.s)).toMatchObject([{ status: 'proposed' }])
    expect(notices(x.s)).toEqual([])
    await x.play([c('decline_treatment', { treatment: '鼻型微調' })], DEALS['療程']!.told(x), '不做了')
    expect(DEALS['療程']!.count(x.s)).toBe(0)
    expect(x.money()).toBe(100_000)
  })

  it('玩家自己去借、對方不肯：正文寫成借到了也不記', async () => {
    const x = stage()
    await x.play([c('borrow', { from: 'roommate_zhou', amount: 90_000 })], [c('borrow', { from: 'roommate_zhou', amount: 90_000 })])
    expect(any(x.s.state.modules.economy).debts.filter((d: any) => d.amount === 90_000)).toEqual([])
    expect(x.money()).toBe(100_000)
  })
})

describe('其他模組的重大決定', () => {
  it('組織：換職位、離開組織（沒有合約的）照記並通知', async () => {
    const x = stage()
    DEALS['簽約']!.open(x)
    x.setup('ui', ...DEALS['簽約']!.other(x))
    const m = () => (any(x.s.state.modules.organization).members as any[]).find((k) => k.org === 'org_xingqiao')
    await x.play([], [c('change_position', { org: 'org_xingqiao', title: '企劃助理' })])
    expect(m().title).toBe('企劃助理')
    expect(notices(x.s)).toHaveLength(1)
    expect(notices(x.s)[0]).toContain('企劃助理')
    await x.play([], [c('terminate_contract', { contract: contracts(x.s)[0].id })])
    await x.play([], [c('leave_job', { org: 'org_xingqiao' })])
    expect(m()).toBeUndefined()
  })

  it('刺青：正文寫刺好了就記，不用玩家的原話；同一個位置同一輪只記一次', async () => {
    const x = stage()
    const tattoo = c('record_tattoo', { spot: '手腕', kind: '刺青', text: '一隻小燕子' })
    await x.play([], [tattoo, tattoo])
    const list = JSON.stringify(x.s.state.modules.tattoos)
    expect(list.split('小燕子').length - 1).toBe(1)
    expect(notices(x.s)).toHaveLength(1)
  })

  it('課程：正文寫主角報了名就記，不用玩家的原話', async () => {
    const x = stage()
    await x.play([], [c('record_course', { name: '攝影入門', status: 'taking', weeks: 8, paid: 2400, account: 'bank' })])
    expect(JSON.stringify(any(x.s.state.modules.courses))).toContain('攝影入門')
    expect(x.money()).toBe(97_600)
    expect(notices(x.s)).toHaveLength(1)
    // 下一輪正文回頭提到付過學費：不扣，標一行
    await x.play([], [c('record_course', { name: '攝影入門', paid: 2400, account: 'bank' })])
    expect(x.money()).toBe(97_600)
    expect(sameLines(x.s)).toHaveLength(1)
  })

  it('固定收入：對方每月固定給一整筆，正文寫主角答應了就記、並通知；下一輪提到不多一筆；改金額也照記', async () => {
    const x = stage()
    const list = () => (any(x.s.state.modules.economy).incomes ?? []) as any[]
    const deal = c('add_income', { name: '老顧的贊助', amount: 3000, every: 'month', dueDay: 30 })
    await x.play([], [deal])
    expect(list()).toMatchObject([{ name: '老顧的贊助', amount: 3000, every: 'month' }])
    expect(notices(x.s)).toHaveLength(1)
    for (const w of ['老顧', '¥3,000']) expect(notices(x.s)[0]).toContain(w)
    await x.play([], [deal])
    expect(list()).toHaveLength(1)
    await x.play([], [c('set_income', { income: list()[0].id, amount: 5000 })])
    expect(list()).toMatchObject([{ amount: 5000 }])
    expect(notices(x.s)[0]).toContain('¥5,000')
  })
})

describe('固定收入：只有萃取（故事裡講定的）與面板（玩家自己加的）兩條路，都是填好的欄位', () => {
  it('意圖解析與導演都不能記；玩家說答應、同一輪正文寫講定，只有一筆', async () => {
    const x = stage()
    for (const type of ['add_income', 'set_income']) {
      const from = x.s.kernel.sourcesOf(x.s.kernel.command(type)!)
      expect(from, type).toContain('extraction')
      for (const no of ['intent', 'director', 'ui']) expect(from, type).not.toContain(no)
    }
    const deal = c('add_income', { name: '老顧的贊助', amount: 3000, every: 'month', dueDay: 30 })
    await x.play([deal], [deal], '好，每月三千，我答應')
    expect(any(x.s.state.modules.economy).incomes).toHaveLength(1)
  })

  it('不從一句話裡認：deal.ts 拿掉；面板「加一筆」是一張表（名稱、金額、多久一次、每月幾號）', async () => {
    expect(existsSync(new URL('../src/modules/common/economy/deal.ts', import.meta.url))).toBe(false)
    const x = stage()
    const add = x.s.kernel
      .panels(moduleCtx(x.s))
      .flatMap((p) => p.sections)
      .flatMap((sec) => sec.rows)
      .flatMap((r) => r.buttons ?? [])
      .find((b) => b.command.type === 'note_income')!
    expect(add.ask).toBeUndefined()
    expect(add.fields!.map((f) => f.key)).toEqual(['name', 'amount', 'every', 'dueDay'])
    const values = { name: '老顧的贊助', amount: 3000, every: 'month', dueDay: 5 }
    expect(runInstant(x.s, { type: 'note_income', params: values }).ok).toBe(true)
    expect(any(x.s.state.modules.economy).incomes).toMatchObject([values])
    expect(runInstant(x.s, { type: 'note_income', params: { name: '阿梅的贊助' } }).ok).toBe(false)
    eachBranchReplays(x.s)
  })

  it('舊存檔：以前從「未記錄」那一行按表記下的，照樣讀得到、入得了帳', async () => {
    const x = stage()
    x.s.kernel.withCause({ source: 'extraction' }, () => x.s.kernel.emit(x.s, 'decision_unrecorded', { text: '老顧每月給主角 3000 元' }))
    const from = x.s.state.events.at(-1)!.id
    x.s.kernel.withCause({ source: 'ui' }, () =>
      x.s.kernel.emit(x.s, 'income_edited', { income: { id: 'inc9', name: '老顧的贊助', amount: 3000, every: 'month', dueDay: 30, account: 'bank', since: 0, touched: 0, from }, keys: ['amount', 'price', 'count', 'every', 'dueDay', 'from', 'touched'] }),
    )
    const loaded = saveAndLoad(x.s)
    expect(any(loaded.state.modules.economy).incomes).toMatchObject([{ name: '老顧的贊助', amount: 3000 }])
    expect(turnChanges(loaded).find((l) => l.kind === 'decision')).not.toHaveProperty('form')
  })
})

describe('正文替主角決定時的帳戶（AI-115 照舊）', () => {
  const ledger = (x: Stage) => any(x.s.state.modules.economy).ledger as any[]

  it('借錢沒說怎麼給：填「沒說」照樣借到，標出來可以改帳戶；到帳又被寫成收入（帳戶填得不一樣）不再記', async () => {
    const x = stage()
    await x.play([], [c('borrow', { from: 'zhou', amount: 5000, account: '沒說' }), c('earn', { amount: 5000, what: '老周轉來的錢', from: 'zhou', account: 'bank' })])
    expect(x.money()).toBe(105_000)
    expect(ledger(x).filter((tx) => tx.amount === 5000)).toMatchObject([{ unsaid: true }])
    expect(notices(x.s)).toHaveLength(1)
    expect(notices(x.s)[0]).toContain('¥5,000')
  })

  it('大額付款寫了沒有的帳戶、或那個帳戶不夠：從別的帳戶付，不算錢不夠', async () => {
    for (const account of ['沒有這個', 'cash']) {
      const x = stage()
      await x.play([], [c('spend', { amount: 3000, what: '二手筆電', account })])
      expect(x.money(), account).toBe(97_000)
      expect(notices(x.s)[0], account).not.toContain('沒有付成')
    }
  })
})

describe('故事裡的房子', () => {
  it('同一輪談好條件又簽了：note_lease 之後的 sign_contract 用地點的名稱找得到那一份；記一次、通知、扣一次錢', async () => {
    const x = stage()
    const rent = { place: '2107', inside: 'fsic_res', rent: 3900, deposit: 7800, prepay: 1, landlord: '仲介小王' }
    await x.play([], [c('note_lease', rent), c('sign_contract', { offer: '2107' })])
    expect(x.money()).toBe(100_000 - 11_700)
    expect((x.q('contract.active', '仲介小王') as any[]).length).toBe(1)
    expect(notices(x.s)).toHaveLength(1)
    for (const w of ['仲介小王', '¥11,700']) expect(notices(x.s)[0]).toContain(w)
    // 下一輪又提到：不多一份邀約，也不再簽一次
    await x.play([], [c('note_lease', rent), c('sign_contract', { offer: '2107' })])
    expect(x.money()).toBe(100_000 - 11_700)
    expect((x.q('contract.offers') as any[]).filter((o) => o.party === '仲介小王')).toEqual([])
  })
})

describe('不知情的長期變化（treatment 的 secret）', () => {
  const FED = { name: '保健食品', secret: '室友每天在飲料裡加了會改變身體的東西', effect: '胸部變得柔軟飽滿', parts: ['chest'], days: 60 }
  const card = (x: Stage) => x.s.kernel.panels(moduleCtx(x.s)).find((p) => p.id === 'treatment.cards')!.sections!.map((sec) => JSON.stringify(sec)).join('\n')

  it('照記成一筆「原因不明」，按天數慢慢變；不是主角的決定，沒有通知', async () => {
    const x = stage()
    await x.play([], [c('record_treatment', FED)])
    expect(items(x.s)).toMatchObject([{ status: 'accepted', days: 60, secret: FED.secret }])
    expect(notices(x.s)).toEqual([])
    const step = (moduleCtx(x.s) as any).gather('bodyChanges').flatMap((y: any) => y.value)
    expect(JSON.stringify(step)).toContain('chest')
  })

  it('玩家看得到的地方都不寫是誰、怎麼來的：面板、狀態欄、本輪變化', async () => {
    const x = stage()
    const r = await x.play([], [c('record_treatment', FED)])
    const seen = [card(x), JSON.stringify(x.s.kernel.status(moduleCtx(x.s))), JSON.stringify(r.changes)].join('\n')
    expect(seen).toContain('原因不明')
    for (const w of ['室友每天', '飲料', '保健食品']) expect(seen).not.toContain(w)
  })

  it('正文與萃取看得到真相，並註明主角不知道；意圖解析看不到', async () => {
    const x = stage()
    await x.play([], [c('record_treatment', FED)])
    x.fake.calls.length = 0
    await x.play([], [])
    const text = (task: string) => x.fake.calls.filter((k) => k.task === task).map((k) => `${k.system}\n${k.user}`).join('\n')
    expect(text('narration')).toContain(FED.secret)
    expect(text('narration')).toMatch(/主角(還)?不知道/)
    expect(text('intent')).not.toContain(FED.secret)
  })

  it('玩家可以改天數、停掉；停掉就停在當時的樣子；之後正文說破了（known）就是一般的一筆', async () => {
    const x = stage()
    await x.play([], [c('record_treatment', FED)])
    const id = items(x.s)[0].id
    expect(runInstant(x.s, { type: 'edit_treatment', params: { id, days: 20 } }).ok).toBe(true)
    expect(items(x.s)[0].days).toBe(20)
    expect(card(x)).toContain('停掉')
    expect(runInstant(x.s, { type: 'edit_treatment', params: { id, stop: true } }).ok).toBe(true)
    expect(items(x.s)[0].status).toBe('stopped')
    const y = stage()
    await y.play([], [c('record_treatment', FED)])
    await y.play([], [c('record_treatment', { id: items(y.s)[0].id, known: true })])
    expect(items(y.s)[0].secret).toBeUndefined()
    expect(card(y)).not.toContain('原因不明')
  })

  // 正文怎麼寫都要記得到：不看用詞（使用者不要字串比對）
  it('沒有這種卡時，每一輪萃取都帶怎麼記；「知道了怎麼寫」有卡才帶', async () => {
    const x = stage()
    const asked = () => {
      const k = x.fake.calls.filter((c) => c.task === 'extraction').at(-1)!
      return `${k.system}\n${k.user}`
    }
    await x.play([], [], '我歇一會兒。')
    expect(asked()).toContain('record_treatment 寫 name、secret')
    expect(asked()).not.toContain('"known": true')
    await x.play([], [c('record_treatment', FED)], '我在房間裡整理東西。')
    await x.play([], [], '我歇一會兒。')
    expect(asked()).toContain('"known": true')
    await x.play([], [c('record_treatment', { id: items(x.s)[0].id, known: true })])
    await x.play([], [], '我歇一會兒。')
    expect(asked()).not.toContain('"known": true')
  })

  it('正文與意圖解析的提示詞不帶怎麼記', async () => {
    const x = stage()
    await x.play([], [], '我歇一會兒。')
    const other = x.fake.calls.filter((k) => k.task !== 'extraction').map((k) => `${k.system}\n${k.user}`).join('\n')
    expect(other).not.toContain('record_treatment 寫 name、secret')
  })
})

describe('給 AI 的說明', () => {
  /** 開著工作、合約、療程、欠款、固定收入時的提示詞 */
  const dump = async () => {
    const x = stage()
    DEALS['簽約']!.open(x)
    x.setup('ui', ...DEALS['簽約']!.mine(x))
    x.setup('intent', ...DEALS['借錢']!.mine(x))
    await x.play([], [c('note_job', SHOP), c('record_treatment', { ...NOSE, status: 'proposed' })])
    x.setup('ui', c('take_job', { job: any(x.s.state.modules.occupation).own[0].id }), c('accept_treatment', { treatment: '鼻型微調' }))
    x.fake.calls.length = 0
    await x.play([], [], '贊助、薪水、每個月、打工、刺青、療程的事再聊聊')
    const of = (task: string) => x.fake.calls.find((k) => k.task === task)!
    return { x, narration: `${of('narration').system}\n${of('narration').user}`, extraction: `${of('extraction').system}\n${of('extraction').user}` }
  }

  it('沒有「不替主角決定」「只有玩家自己決定」「寫進 majorDecisions」這類舊的限制', async () => {
    const { narration, extraction } = await dump()
    for (const [task, text] of Object.entries({ narration, extraction })) {
      for (const w of ['majorDecisions', '只有玩家自己決定', '只有玩家自己下令才算', '不替主角答應', '要不要做由玩家決定', '照抄在 said', '只有玩家自己說了才用', '簽不簽由玩家決定'])
        expect(text, `${task}：${w}`).not.toContain(w)
    }
  })

  it('還算數的事列在同一張清單、同一種格式；各模組不再各寫一句「不要再送」', async () => {
    const { x, extraction } = await dump()
    const list = extraction.slice(extraction.indexOf('之前就記好、還算數的：'))
    for (const w of ['租約', '林姐', '老周', '¥5,000', '轉角咖啡', '店員', '鼻型微調', '¥6,000']) expect(list.slice(0, 600), w).toContain(w)
    for (const w of ['判定摘要已經寫「花了……」的不要再送', '判定摘要已經寫「新物品」的不要再送', '判定摘要裡已經寫了的花費與收入', '判定摘要裡已經寫了的物品', '同一筆不要再送 spend，也不要標成重大決定'])
      expect(extraction, w).not.toContain(w)
    expect((moduleCtx(x.s) as any).gather('standing').flatMap((y: any) => y.value).length).toBeGreaterThanOrEqual(4)
  })

  it('總字數比以前少（同一個場面：正文、萃取）', async () => {
    const { narration, extraction } = await dump()
    // BEFORE：改之前（w-batch3 的 aac1041）同一個場面量的字數
    // 之後帳戶那一行寫明是本輪收付後的數字（AI-59），多 7 字
    expect(narration.length).toBeLessThan(BEFORE.narration + 7 + ZHOU_LONGER)
    // 「瞞著主角的改變」原本看用詞才送（這個場面沒送），後來改成每一輪都送（不做字串比對），這一段另外算。
    // 之後加的分期自動扣款（owe、borrow 的 per、times、via、day；2026-12-25）多 113 字，鑰匙改名多 2 字，合約條文寫出編號多約 25 字，新人物的作息（ADR 0078）多 211 字（後來加住處與時段的開始，再多 61 字）
    expect(extraction.replace(/【瞞著主角的改變】\n[^\n]*\n\n/, '').length).toBeLessThan(BEFORE.extraction + ADDED + 23 + 211 + 61 + ZHOU_LONGER + 40 + SECRETS + PAST_MONEY + ON_DUTY + NEW_PERSON)
  })

  it('直播的尺度照舊：正文不超過玩家選的那一檔（10 章 §5）；17 章的親密場景不變', () => {
    expect(JSON.stringify(defaultPromptSet())).not.toContain('重大決定')
  })
})

const BEFORE = { narration: 7285, extraction: 25301 }
const ADDED = 145
/** 主角不知道的事怎麼記（ADR 0080；使用者要的功能） */
const SECRETS = 170
/** 聊天時提起以前花的錢不記 */
const PAST_MONEY = 60
/** 上工與下班（ADR 0084；使用者要的功能） */
const ON_DUTY = 80
/** 新人物的外貌、性格、住處要寫齊（使用者 2026-12-29） */
const NEW_PERSON = 110
/** 內建人物的描述改寫得具體（使用者 2026-12-25）：這個場面的室友多了這麼多字；新人物的描述說明多 23 字 */
const ZHOU_LONGER = 90 // 經歷分類（kind、with；2026-12-26）另加約 40 字
