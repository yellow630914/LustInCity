// 正文換個說法、換個指令、換個順序，同一筆錢不扣兩次（ADR 0068、INV-131）。真的題材模組與世界資料（假 AI）。
// 原則（使用者決定 2026-12-24）：看得出是同一件事的不扣（列「沒有再記」可以補記）；只有金額相同、
// 或同一人同金額而名目不同的照扣，事件上留「可能重複」的記號。每天買同樣的早飯不能擋掉。
//
// 單跑：npx vitest run tests/fix9-double.test.ts

import { describe, expect, it } from 'vitest'
import type { Command } from '../src/core/types'
import type { GameModule } from '../src/kernel/types'
import { answerCommand, turnChanges, undoChange } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds'
import { loadWorld } from '../src/world/load'
import type { World } from '../src/world/types'
import { eachBranchReplays, testSession, fullPacks } from './helpers'

const any = (x: unknown) => x as any
const loaded = loadWorld(fullPacks() as any)
const NAR = '桌上的茶涼了，窗外有人按喇叭。'.repeat(4)
type Cmd = { type: string; params: Record<string, unknown>; ask?: boolean }
const c = (type: string, params: Record<string, unknown> = {}, more: object = {}): Cmd => ({ type, params, ...more })

/** 沒有偶遇、主動訊息、上班事件；銀行卡有 100,000 元，其他帳戶沒錢 */
function stage() {
  const next: { intent: Cmd[]; told: Cmd[] } = { intent: [], told: [] }
  const world = (): World => {
    const x = structuredClone(any(loaded.world))
    x.start.modules.economy.accounts = x.start.modules.economy.accounts.map((a: any) => ({ ...a, balance: a.id === 'bank' ? 100_000 : 0 }))
    for (const t of x.modules.encounters.tables) t.chance = 0
    for (const e of x.modules.organization.events) e.chance = 0
    x.modules.courses.interruptions = []
    x.modules.phone.proactive = { ...x.modules.phone.proactive, perDay: 0 }
    for (const p of Object.values<any>(x.modules.phone.people ?? {})) delete p.perDay
    return x
  }
  const { session: s } = testSession(
    { intent: () => JSON.stringify({ commands: next.intent.splice(0) }), narration: NAR, extraction: () => JSON.stringify({ narrativeLine: '聊了一會兒', facts: [], commands: next.told }), summarization: '{"parts":[]}' },
    lustincity.modules as GameModule[],
    { world },
  )
  /** 一輪：玩家說的（意圖解析送 mine）、正文寫的（萃取送 told） */
  const play = async (mine: Cmd[], told: Cmd[] = []) => {
    next.intent = structuredClone(mine)
    next.told = structuredClone(told)
    await runTurn(s, '嗯')
    next.told = []
  }
  const q = (name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
  const setup = (source: Command['source'], ...list: Cmd[]) => {
    const r = resolveCommands(s, list.map((x, i): Command => ({ id: `setup${s.state.nextSeq}.${i}`, tier: 1, source, ...x })), { ambient: false })
    expect(r.rejected).toEqual([])
  }
  const money = () => q('economy.balance') as number
  const start = money()
  /** 從開場到現在錢變了多少 */
  const spent = () => money() - start
  const answer = (o: 'confirm' | 'decline') => {
    const a = answerCommand(s.state.pending[0]!.id, o)
    return c(a.type, any(a.params))
  }
  return { s, play, q, setup, spent, answer }
}
type Stage = ReturnType<typeof stage>

const lines = (x: Stage) => turnChanges(x.s).filter((l) => l.kind === 'rejected').map((l) => l.text)
const debts = (x: Stage) => (any(x.s.state.modules.economy).debts as any[]).map((d) => d.amount)
/** 照扣但標了「可能重複」的那幾筆：之前那一筆怎麼寫給人看 */
const marks = (x: Stage) => x.s.state.events.flatMap((e) => (e.payload.maybeSame ? [String(e.payload.maybeSameWas)] : []))
const contracts = (x: Stage) => (any(x.s.state.modules.contract).contracts as any[]).filter((k) => k.status === 'active' && (k.subject === 'fsic_2307' || k.subject !== undefined || k.party === 'org_xingqiao') && k.template !== 'lease_old_compound')
const offers = (x: Stage) => x.q('contract.offers') as any[]
const spend = (amount: number, what: string, more: object = {}) => c('spend', { amount, what, account: 'bank', ...more })

const L2 = { place: '河畔公寓 502', rent: 3000, deposit: 6000, prepay: 1, landlord: '王姐' }
const lease502 = () => c('note_lease', L2)
const sign502 = () => c('sign_contract', { offer: '河畔公寓 502' })
const sign2307 = () => c('sign_contract', { offer: '2307 小開間租約' })
const open2307 = (x: Stage) => x.setup('system', c('offer_contract', { template: 'lease_2307', party: '林姐', subject: 'fsic_2307' }))
const L2307 = { place: '2307 小開間', rent: 4500, deposit: 4500, prepay: 3, landlord: '林姐' }

describe('玩家打字說不租，同一輪正文寫成簽了', () => {
  const orders = (lease: Cmd, sign: Cmd, pay: Cmd) => [
    [lease, sign, pay],
    [pay, sign, lease],
  ]
  it('正文裡房東開的條件', async () => {
    for (const told of orders(lease502(), sign502(), spend(9000, '押金房租'))) {
      const x = stage()
      await x.play([], [lease502()])
      await x.play([c('decline_offer', { offer: offers(x)[0].id })], told)
      expect([contracts(x).length, x.spent()]).toEqual([0, 0])
      eachBranchReplays(x.s)
    }
  })
  it('世界資料裡出租的房子', async () => {
    for (const told of orders(c('note_lease', L2307), sign2307(), spend(18000, '付給林姐', { to: '林姐' }))) {
      const x = stage()
      open2307(x)
      await x.play([c('decline_offer', { offer: offers(x)[0].id })], told)
      expect([contracts(x).length, x.spent()]).toEqual([0, 0])
    }
  })
  it('房東又開一次（改了條件也一樣）：邀約記下來，但這一輪不能由正文簽', async () => {
    const x = stage()
    await x.play([], [lease502()])
    await x.play([c('decline_offer', { offer: offers(x)[0].id })], [c('note_lease', { ...L2, rent: 2500 }), sign502()])
    expect([contracts(x).length, x.spent(), offers(x).length]).toEqual([0, 0, 1])
    expect(lines(x).join()).toContain('決定不簽')
  })
  it('下一輪改主意照簽', async () => {
    const x = stage()
    await x.play([], [lease502()])
    await x.play([c('decline_offer', { offer: offers(x)[0].id })])
    await x.play([], [lease502(), sign502()])
    expect([contracts(x).length, x.spent()]).toEqual([1, -9000])
  })
})

describe('還在等回答、或剛按了不要：正文換個說法花掉的錢不先扣', () => {
  it('大額花費：按好只扣一次', async () => {
    const x = stage()
    await x.play([spend(8000, '名牌包', {})].map((s) => ({ ...s, ask: true })), [spend(8000, '買了名牌包')])
    expect([x.s.state.pending.length, x.spent()]).toEqual([1, 0])
    await x.play([x.answer('confirm')])
    expect(x.spent()).toBe(-8000)
  })
  it('大額花費：按不要之後同一輪又寫', async () => {
    const x = stage()
    await x.play([c('spend', { amount: 8000, what: '名牌包', account: 'bank' }, { ask: true })])
    await x.play([x.answer('decline')], [c('create_item', { name: '名牌包', kind: '衣物', bought: 8000 }), spend(8000, '買下包包')])
    expect(x.spent()).toBe(0)
    expect(lines(x).join()).toContain('你這一輪說了不要')
  })
  it('還在問的時候，花別的錢照扣', async () => {
    const x = stage()
    await x.play([c('spend', { amount: 8000, what: '名牌包', account: 'bank' }, { ask: true })], [spend(25, '早飯', { category: '餐飲' }), spend(5000, '二手筆電', { to: '老吳' })])
    expect(x.spent()).toBe(-5025)
  })
  it('簽約卡：付合計而且對象相同不先扣，按好只扣一次', async () => {
    const x = stage()
    open2307(x)
    await x.play([c('sign_contract', { offer: offers(x)[0].id }, { ask: true })], [spend(18000, '付給房東的錢', { to: '林姐' })])
    expect([x.s.state.pending.length, x.spent(), marks(x)]).toEqual([1, 0, []])
    expect(lines(x).join()).toContain('押金與預付簽約時一起付，¥18,000 這次沒有扣')
    await x.play([x.answer('confirm')])
    expect(x.spent()).toBe(-18000)
  })
  it('簽約卡：沒寫付給誰、名目也對不上（只有金額相同）：照扣、留記號', async () => {
    const x = stage()
    open2307(x)
    await x.play([c('sign_contract', { offer: offers(x)[0].id }, { ask: true })], [spend(18000, '付給房東的錢')])
    expect([x.s.state.pending.length, x.spent()]).toEqual([1, -18000])
    expect(marks(x)).toEqual([expect.stringContaining('還在等你回答的「')])
    expect(x.s.state.events.find((e) => e.payload.maybeSame)!.payload.maybeSame).toBeTruthy()
  })
  it('簽約卡：按不要之後同一輪又寫（花費在簽約前後都一樣）', async () => {
    const pay = spend(18000, '付給林姐的錢', { to: '林姐' })
    for (const told of [[sign2307(), pay], [pay, sign2307()]]) {
      const x = stage()
      open2307(x)
      await x.play([c('sign_contract', { offer: offers(x)[0].id }, { ask: true })])
      await x.play([x.answer('decline')], told)
      expect([contracts(x).length, x.spent()]).toEqual([0, 0])
    }
  })
  it('療程卡', async () => {
    const NOSE = { name: '鼻型微調', effect: '鼻樑挺直', parts: ['expression'], price: 6000, days: 14 }
    const pay = spend(6000, '鼻型微調的錢')
    const paid = c('record_treatment', { name: '鼻型微調', status: 'accepted', paid: 6000, account: 'bank' })
    for (const told of [[paid, pay], [pay, paid]]) {
      const x = stage()
      await x.play([], [c('record_treatment', { ...NOSE, status: 'proposed' })])
      await x.play([c('accept_treatment', { treatment: '鼻型微調' }, { ask: true })], told)
      expect(x.spent()).toBe(0)
      await x.play([x.answer('decline')], told)
      expect([x.spent(), marks(x)]).toEqual([0, []])
    }
  })
  it('療程卡：名目對不上（只有金額相同）照扣、留記號', async () => {
    const x = stage()
    await x.play([], [c('record_treatment', { name: '鼻型微調', effect: '鼻樑挺直', parts: ['expression'], price: 6000, status: 'proposed' })])
    await x.play([c('accept_treatment', { treatment: '鼻型微調' }, { ask: true })], [spend(6000, '醫院收走的錢')])
    expect(x.spent()).toBe(-6000)
    expect(marks(x)).toEqual(['還在等你回答的「鼻型微調 ¥6,000」'])
  })
  it('打字說不做的療程', async () => {
    const x = stage()
    await x.play([], [c('record_treatment', { name: '鼻型微調', effect: '鼻樑挺直', parts: ['expression'], price: 6000, status: 'proposed' })])
    await x.play([c('decline_treatment', { treatment: '鼻型微調' })], [spend(6000, '鼻型微調')])
    expect(x.spent()).toBe(0)
  })
})

describe('押金和首月寫成一個合計', () => {
  const total = (what: string, to: object = { to: '林姐' }) => spend(18000, what, to)
  it('隔一輪回頭提到', async () => {
    for (const later of [total('2307 押金和首月房租'), total('押金和預付租金', {}), total('付給林姐的錢')]) {
      const x = stage()
      open2307(x)
      await x.play([], [sign2307()])
      await x.play([], [later])
      expect([later.params.what, x.spent()]).toEqual([later.params.what, -18000])
    }
    // 沒寫付給誰、名目也沒有寫到簽約扣的那幾筆：只有金額相同，照扣、留記號
    const x = stage()
    open2307(x)
    await x.play([], [sign2307()])
    await x.play([], [total('租房的錢', {})])
    expect([x.spent(), marks(x).length]).toEqual([-36000, 1])
  })
  it('同一輪，花費寫在簽約前後都一樣', async () => {
    for (const pay of [total('付給林姐'), total('交給房東的錢'), total('押金與首月')])
      for (const told of [[pay, sign2307()], [sign2307(), pay]]) {
        const x = stage()
        open2307(x)
        await x.play([], told)
        expect([pay.params.what, contracts(x).length, x.spent()]).toEqual([pay.params.what, 1, -18000])
        eachBranchReplays(x.s)
      }
  })
  it('玩家簽、正文花，下一輪又提', async () => {
    for (const [pay, again] of [
      [total('付給林姐'), -18000],
      [total('租房的錢', {}), -36000],
    ] as const) {
      const x = stage()
      open2307(x)
      await x.play([c('sign_contract', { offer: offers(x)[0].id })], [pay])
      expect(x.spent()).toBe(-18000)
      await x.play([], [sign2307(), pay])
      expect(x.spent()).toBe(again)
    }
  })
  it('房東在正文裡開的條件', async () => {
    const pay = spend(9000, '押二付一', { to: '王姐' })
    for (const first of [[pay, lease502(), sign502()], [lease502(), sign502(), pay]]) {
      const x = stage()
      await x.play([], first)
      await x.play([], [lease502(), sign502(), pay])
      expect([contracts(x).length, x.spent()]).toEqual([1, -9000])
    }
  })
})

describe('同一筆借款寫兩種', () => {
  const borrow = c('borrow', { from: '老周', amount: 5000, account: 'bank' })
  const others = [c('earn', { amount: 5000, what: '老周借的錢', from: '老周', account: 'bank' }), c('owe', { to: '老周', amount: 5000, what: '借款' })]
  it('順序不影響：錢進一次、欠一次', async () => {
    for (const other of others)
      for (const told of [[other, borrow], [borrow, other]]) {
        const x = stage()
        await x.play([], told)
        expect([other.type, x.spent(), debts(x)]).toEqual([other.type, 5000, [5000]])
        eachBranchReplays(x.s)
      }
  })
})

describe('解約扣的違約金', () => {
  const join = (x: Stage) => {
    x.setup('system', c('offer_contract', { template: 'streamer_standard', party: 'org_xingqiao', partyName: '星橋傳媒' }))
    x.setup('ui', c('sign_contract', { offer: offers(x)[0].id }))
    return contracts(x)[0]
  }
  const penalty = (k: any) => k.clauses.find((l: any) => l.type === 'penalty').params.amount as number
  /** 解約一共扣的：違約金與沒扣完的墊付 */
  const total = (k: any) => penalty(k) + (k.owed as number)
  it('花費寫在解約前後都只扣一次', async () => {
    for (const flip of [false, true]) {
      const x = stage()
      const k = join(x)
      const all = total(k)
      const told = [spend(penalty(k), '違約金', { to: '星橋傳媒' }), c('terminate_contract', { contract: k.id })]
      await x.play([], flip ? [...told].reverse() : told)
      expect([contracts(x).length, x.spent()]).toEqual([0, -all])
    }
  })
  it('解約卡還在問：名目寫到違約金的不先扣', async () => {
    const x = stage()
    const k = join(x)
    const all = total(k)
    await x.play([c('terminate_contract', { contract: k.id }, { ask: true })], [spend(penalty(k), '違約金', { to: '星橋傳媒' })])
    await x.play([x.answer('confirm')])
    expect(x.spent()).toBe(-all)
  })
  it('解約卡還在問：只有金額相同的照扣、留記號', async () => {
    const x = stage()
    const k = join(x)
    await x.play([c('terminate_contract', { contract: k.id }, { ask: true })], [spend(penalty(k), '賠給公司的錢')])
    expect([x.spent(), marks(x).length]).toEqual([-penalty(k), 1])
  })
})

describe('學費、手術費：record_course、record_treatment、spend 互相認得', () => {
  const course = (paid: number) => c('record_course', { name: '攝影課', status: 'taking', weeks: 8, paid, account: 'bank' })
  const surgery = (paid: number) => c('record_treatment', { name: '鼻型微調', effect: '鼻樑挺直', parts: ['expression'], price: paid, status: 'accepted', start: 0, paid, account: 'bank' })
  /** [花費, 課程或療程, 名目看得出是同一件事嗎] */
  const PAIRS = [
    [spend(5000, '攝影課學費'), course(5000), true],
    [spend(2800, '攝影課學費'), course(2800), true],
    [spend(30000, '鼻型微調的手術費'), surgery(30000), true],
    [spend(30000, '手術費'), surgery(30000), false],
    [spend(5000, '交給老師的錢'), course(5000), false],
    [spend(30000, '付給診所的錢'), surgery(30000), false],
    [spend(6000, '交給醫生的錢'), surgery(6000), false],
  ] as const
  /** 看得出的只扣一次、不留記號；只有金額相同的兩筆都扣、第二筆標「可能重複」 */
  const check = (x: Stage, pay: Cmd, same: boolean) => {
    const amount = Number(pay.params.amount)
    expect([pay.params.what, x.spent(), marks(x).length]).toEqual([pay.params.what, same ? -amount : -2 * amount, same ? 0 : 1])
    eachBranchReplays(x.s)
  }
  it('先寫成花費，下一輪記在課程、療程上', async () => {
    for (const [pay, record, same] of PAIRS) {
      const x = stage()
      await x.play([], [pay])
      await x.play([], [record])
      check(x, pay, same)
    }
  })
  it('先記在課程、療程上，下一輪又寫成花費', async () => {
    for (const [pay, record, same] of PAIRS) {
      const x = stage()
      await x.play([], [record])
      await x.play([], [pay])
      check(x, pay, same)
    }
  })
  it('同一輪兩種順序', async () => {
    for (const [pay, record] of PAIRS)
      for (const told of [[pay, record], [record, pay]]) {
        const x = stage()
        await x.play([], told)
        check(x, pay, true) // 同一次萃取寫了兩邊：名目沒寫清楚也是同一筆
      }
  })
  it('玩家按了報名、同意療程，之後的正文', async () => {
    const x = stage()
    await x.play([c('enroll_course', { course: '攝影課' })], [spend(5000, '攝影課學費')])
    await x.play([], [course(5000)])
    expect(x.spent()).toBe(-5000)
    const y = stage()
    await y.play([], [spend(6000, '鼻型微調的錢')])
    await y.play([c('accept_treatment', { treatment: '鼻型微調' })], [surgery(6000)])
    expect(y.spent()).toBe(-6000)
  })
  it('不是同一件事的照扣：逛街買的、付給別人的、日常花費', async () => {
    const x = stage()
    // 有地點的課，扣款寫得出付給誰
    await x.play([], [c('record_course', { name: '攝影課', status: 'taking', place: 'shopping_district', weeks: 8, paid: 8000, account: 'bank' })])
    await x.play([], [spend(8000, '名牌包', { category: '購物' })])
    await x.play([], [spend(8000, '二手筆電', { to: '老吳' })])
    expect(x.spent()).toBe(-24000)
    const y = stage()
    await y.play([], [spend(5000, '名牌包', { category: '購物' })])
    await y.play([], [course(5000)])
    expect(y.spent()).toBe(-10000)
  })
  it('每天買同樣的早飯照記', async () => {
    const x = stage()
    const breakfast = spend(25, '早飯', { category: '餐飲', to: '早餐攤' })
    for (let i = 0; i < 3; i++) await x.play([], [breakfast])
    expect(x.spent()).toBe(-75)
  })
})

describe('還在問、說了不要的東西，正文又寫成拿到了：不給', () => {
  const items = (x: Stage) => (any(x.s.state.modules.inventory).items as any[]).map((i) => i.name)
  const got = (name: string, bought: number | undefined, more: object = {}) => c('create_item', { name, kind: '其他', ...(bought ? { bought } : {}), ...more })
  const ask = () => c('spend', { amount: 8000, what: '名牌包', account: 'bank' }, { ask: true })
  const has = (x: Stage, name: string) => items(x).includes(name)

  it('付款卡還在等：正文寫買到手的那一樣不給（花錢寫在前後都一樣），寫一行理由；別的東西、別人送的照記', async () => {
    for (const first of [true, false]) {
      const x = stage()
      const bag = got('名牌包', 8000)
      const pay = spend(8000, '名牌包')
      await x.play([ask()], [...(first ? [bag, pay] : [pay, bag]), got('二手相機', 300), spend(300, '二手相機'), got('名牌包掛飾', undefined, { from: '老周' })])
      expect(has(x, '名牌包')).toBe(false)
      expect(has(x, '二手相機')).toBe(true)
      expect(has(x, '名牌包掛飾')).toBe(true)
      expect(lines(x).join('\n')).toContain('名牌包還在等你回答')
      expect(x.spent()).toBe(-300)
      eachBranchReplays(x.s)
    }
  })

  it('按了不要的那一輪：換個寫法也不給；下一輪真的買了照記', async () => {
    for (const name of ['名牌包', '黑色名牌包', '名牌手提包']) {
      const x = stage()
      await x.play([ask()])
      await x.play([x.answer('decline')], [got(name, 8000), spend(8000, name)])
      expect(has(x, name), name).toBe(false)
      expect(lines(x).join('\n')).toContain('你這一輪說了不要買名牌包')
      expect(x.spent()).toBe(0)
      eachBranchReplays(x.s)
      await x.play([], [got(name, 500), spend(500, name)])
      expect(has(x, name)).toBe(true)
    }
  })

  it('店裡的購買卡也一樣；按了要就拿得到', async () => {
    const x = stage()
    await x.play([c('buy', { shop: 'shop_online', item: '入門微單相機', account: 'bank' }, { ask: true })], [got('微單相機', 3299)])
    expect(x.s.state.pending).toHaveLength(1)
    expect(has(x, '微單相機')).toBe(false)
    await x.play([x.answer('decline')], [got('入門微單相機', 3299), got('相機背帶', 80), spend(80, '相機背帶')])
    expect(has(x, '入門微單相機')).toBe(false)
    expect(has(x, '相機背帶')).toBe(true)
    eachBranchReplays(x.s)

    const y = stage()
    await y.play([ask()])
    await y.play([y.answer('confirm')], [got('名牌包', 8000)])
    expect(has(y, '名牌包')).toBe(true)
    expect(y.spent()).toBe(-8000)
  })
})

// 錢照扣；吃的與交通以外的另外標「可能重複」（分不分得出是不是同一件事，不用字詞猜）
describe('只是金額剛好和卡上那件事一樣的另一件事：照扣（複查的五個例子）', () => {
  const bag = c('spend', { amount: 8000, what: '名牌包', account: 'bank' }, { ask: true })
  const tattoo = c('get_tattoo', { kind: '刺青', spot: '腳踝', text: '燕子' }, { ask: true })
  it('① 名牌包還在問，同一輪買了二手相機', async () => {
    const x = stage()
    await x.play([bag], [c('create_item', { name: '二手相機', kind: '其他', bought: 8000 }), spend(8000, '二手相機', { to: '相機店' })])
    expect([x.s.state.pending.length, x.spent(), lines(x), marks(x).length]).toEqual([1, -8000, [], 1])
  })
  it('② 名牌包按了不要，同一輪買大衣', async () => {
    const x = stage()
    await x.play([bag])
    await x.play([x.answer('decline')], [spend(8000, '大衣')])
    expect([x.spent(), marks(x).length]).toEqual([-8000, 1])
  })
  it('③ 600 元的刺青按了不要，請朋友吃火鍋、付計程車', async () => {
    for (const told of [spend(600, '請朋友吃火鍋', { category: '餐飲' }), spend(600, '付計程車', { category: '交通' }), spend(600, '請朋友吃火鍋')]) {
      const x = stage()
      x.setup('ui', c('move', { to: 'tattoo_studio' }))
      await x.play([tattoo])
      const price = Number(/¥([\d,]+)/.exec(JSON.stringify(x.s.state.pending))![1]!.replace(/,/g, ''))
      await x.play([x.answer('decline')], [{ ...told, params: { ...told.params, amount: price } }])
      expect([told.params.what, x.spent(), marks(x).length]).toEqual([told.params.what, -price, 'category' in told.params ? 0 : 1])
    }
  })
  it('④ 200 元的療程按了不要，晚餐 200', async () => {
    const x = stage()
    await x.play([], [c('record_treatment', { name: '鼻型微調', effect: '鼻樑挺直', parts: ['expression'], price: 200, status: 'proposed' })])
    await x.play([c('accept_treatment', { treatment: '鼻型微調' }, { ask: true })])
    await x.play([x.answer('decline')], [spend(200, '晚餐', { category: '餐飲' })])
    expect([x.spent(), marks(x)]).toEqual([-200, []])
  })
  it('⑤ 2307 按了不要，買 4,500 的大衣', async () => {
    const x = stage()
    open2307(x)
    await x.play([c('sign_contract', { offer: offers(x)[0].id }, { ask: true })])
    await x.play([x.answer('decline')], [spend(4500, '大衣')])
    expect([x.spent(), marks(x).length]).toEqual([-4500, 1])
  })
  it('看得出是同一件事的不扣，那一行寫名目與金額，可以補記', async () => {
    const x = stage()
    await x.play([bag], [spend(8000, '名牌包')])
    expect(x.spent()).toBe(0)
    expect(lines(x)).toContainEqual(expect.stringContaining('名牌包 ¥8,000：還在等你回答的那件事，先沒扣'))
  })
  it('標了記號的那一筆可以單獨撤銷，之前那一筆還在', async () => {
    const x = stage()
    await x.play([], [c('record_treatment', { name: '鼻型微調', effect: '鼻樑挺直', parts: ['expression'], price: 6000, status: 'accepted', start: 0, paid: 6000, account: 'bank' })])
    await x.play([], [spend(6000, '交給醫生的錢')])
    const marked = x.s.state.events.find((e) => e.payload.maybeSame)!
    expect([marked.type, x.spent(), marked.payload.maybeSameWas]).toEqual(['money_spent', -12000, expect.stringContaining('第 1 輪的「')])
    expect(undoChange(x.s, marked.id).ok).toBe(true)
    expect(x.spent()).toBe(-6000)
    eachBranchReplays(x.s)
  })
})

describe('複查「之後修」', () => {
  it('② 還舊借新、同額同輪：舊的還掉、新的借到，只欠一筆', async () => {
    const loan = c('borrow', { from: '老周', amount: 5000, agreed: true, account: 'bank' })
    const x = stage()
    await x.play([], [loan])
    for (let i = 0; i < 4; i++) await x.play([], [])
    await x.play([], [c('repay', { debt: '老周', amount: 5000, account: 'bank' }), c('borrow', { from: '老周', amount: 5000, agreed: true, account: 'bank' })])
    expect([debts(x), x.spent(), lines(x)]).toEqual([[5000], 5000, []])
    eachBranchReplays(x.s)
  })
  it('③ 違約金換個說法、沒寫對象：同一輪同金額就是同一筆（使用者決定 2026-12-24），寫一行可以補記', async () => {
    for (const flip of [false, true]) {
      const x = stage()
      x.setup('system', c('offer_contract', { template: 'streamer_standard', party: 'org_xingqiao', partyName: '星橋傳媒' }))
      x.setup('ui', c('sign_contract', { offer: offers(x)[0].id }))
      const k = contracts(x)[0]
      const penalty = k.clauses.find((l: any) => l.type === 'penalty').params.amount as number
      const had = x.spent()
      const told = [spend(penalty, '解約賠的錢'), c('terminate_contract', { contract: k.id })]
      await x.play([], flip ? told.reverse() : told)
      // 只扣合約的違約金與沒扣完的墊付；正文寫的那一筆不扣
      const written = x.s.state.events.filter((e) => e.turn === x.s.state.turn && e.type === 'money_spent' && e.payload.charge !== true)
      expect([written.length, marks(x).length]).toEqual([0, 0])
      expect(lines(x)).toContainEqual(expect.stringContaining('解約賠的錢 ¥'))
    }
  })
  it('⑤ 邀約還沒簽，跟同一個人買別的東西：照扣', async () => {
    const x = stage()
    open2307(x)
    await x.play([], [spend(4500, '二手冰箱', { to: '林姐' })])
    expect([x.spent(), lines(x)]).toEqual([-4500, []])
  })
  it('⑥ 報名卡還在問、剛按了不要：正文付的學費不先扣；買別的照扣', async () => {
    const x = stage()
    const ask = c('enroll_course', { course: '攝影課' }, { ask: true })
    await x.play([ask], [spend(5000, '攝影課學費')])
    expect([x.s.state.pending.length, x.spent()]).toEqual([1, 0])
    expect(lines(x)).toContainEqual(expect.stringContaining('攝影課學費 ¥5,000：還在等你回答的那件事，先沒扣'))
    await x.play([x.answer('decline')], [spend(5000, '攝影課學費')])
    expect(x.spent()).toBe(0)
    const y = stage()
    await y.play([ask], [spend(5000, '名牌包')])
    expect([y.spent(), marks(y)]).toEqual([-5000, []])
  })
})
