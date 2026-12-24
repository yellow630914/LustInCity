// 故事裡的房子用一般租約的邀約（dev/work/rules-housing.md；ADR 0064；INV-128）。
// 借魔都迷途世界包的地點與門禁（fsic_22f 在居住層 fsic_res 裡、fsic_2209 出租、fsic_23f 不出租、card_resident），
// 合約範本、住處資料、開局由測試自己帶：t_old（開局的合約）、lease_2209、lease_story（一般租約）。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { accessModule } from '../src/modules/common/access'
import { contractModule } from '../src/modules/common/contract'
import { economyModule } from '../src/modules/common/economy'
import { housingModule } from '../src/modules/common/housing'
import { inventoryModule } from '../src/modules/common/inventory'
import { turnChanges } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { regenerateTurn, reextractTurn, rewindTurn, runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any

const rentClause = (rent: number, prepay: number) => ({ number: '1.1', type: 'rent', text: '月租 ¥{amount}，每月月底前支付；簽約時先付 {prepay} 個月的租金。', params: { amount: rent, prepay } })
const depositClause = (amount: number) => ({ number: '1.2', type: 'deposit', text: '押金 ¥{amount}，由出租方保管；出租方終止租約時全額退還，承租人自行提前退租則不退。', params: { amount } })
const WATER = { number: '2.1', text: '水電、網路另計，依帳單繳付。' }

const CONTRACT = {
  templates: [
    { id: 't_old', kind: 'lease', title: '合租房租約', clauses: [rentClause(2500, 0)] },
    { id: 'lease_2209', kind: 'lease', title: '2209 小開間租約', readMinutes: 10, days: 3, clauses: [rentClause(3500, 1), depositClause(3500), WATER] },
    { id: 'lease_story', kind: 'lease', title: '一般租約', readMinutes: 5, days: 7, clauses: [rentClause(3500, 1), depositClause(3500), WATER] },
  ],
}
const STORY = {
  lease: 'lease_story',
  containers: [{ name: '{place}的衣櫃', kind: 'wardrobe' }, { name: '{place}的收納', kind: 'storage' }],
  cards: [{ in: 'fsic_res', card: 'card_resident' }],
}
const PLACES = {
  old_compound: { lease: 't_old', landlord: '老房東', quality: 0.9 },
  fsic_2209: { lease: 'lease_2209', landlord: '房東', card: 'card_resident', containers: [{ name: '2209 的衣櫃', kind: 'wardrobe' }] },
}

interface Opts {
  start?: string
  money?: number
  story?: boolean
  homes?: string[]
  modules?: GameModule[]
}

const ALL = [economyModule, inventoryModule, accessModule as GameModule, contractModule as GameModule, housingModule as GameModule]

function stage(o: Opts = {}) {
  const homes = o.homes ?? ['old_compound']
  const world = (w: World): World =>
    any({
      ...w,
      modules: { ...(w.modules ?? {}), contract: CONTRACT, housing: { places: PLACES, ...(o.story === false ? {} : { story: STORY }) } },
      start: {
        ...w.start,
        locationId: o.start ?? 'fsic_22f',
        time: 10 * 60,
        modules: {
          ...(w.start?.modules ?? {}),
          contract: { contracts: homes.includes('old_compound') ? [{ id: 'lease_home', template: 't_old', party: '老房東', subject: 'old_compound' }] : [] },
          housing: { homes },
          economy: { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: o.money ?? 100000 }], expenses: [], lifestyle: {} },
        },
      },
    })
  const replies = { commands: [] as unknown[], narration: '房間比想像中小。'.repeat(3), intent: [] as unknown[] }
  const t = testSession(
    {
      intent: () => JSON.stringify({ commands: replies.intent }),
      narration: () => replies.narration,
      extraction: () => JSON.stringify({ commands: replies.commands, narrativeLine: '看了房子' }),
    },
    o.modules ?? ALL,
    { world },
  )
  return { s: t.session, fake: t.fake, replies }
}

let n = 0
const cmd = (source: string, type: string, params: Record<string, unknown>) => any({ id: `${source}.${type}.${++n}`, type, params, source, tier: source === 'ui' ? 1 : 2 })
const run = (s: Session, ...cmds: unknown[]) => resolveCommands(s, cmds as any, { ambient: false })
const note = (s: Session, params: Record<string, unknown>) => run(s, cmd('extraction', 'note_lease', params))
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const gather = (s: Session, point: string, ...args: unknown[]) => any(moduleCtx(s)).gather(point, ...args).map((c: any) => c.value).filter(Boolean)
const total = (s: Session) => any(s.state.modules.economy).accounts.reduce((a: number, x: any) => a + x.balance, 0)
const offers = (s: Session) => q(s, 'contract.offers') as any[]
const place = (s: Session, ref: string) => q(s, 'core.space.find', ref) as { id: string; name: string; parentId?: string } | undefined
const offerOf = (s: Session, ref: string) => offers(s).find((o) => o.subject === place(s, ref)?.id)
const containers = (s: Session) => q(s, 'inventory.containers') as { id: string; name: string; location?: string }[]
const items = (s: Session) => q(s, 'inventory.items') as { id: string; def: string; ref?: string }[]
const text = (o: any) => o.clauses.map((c: any) => c.text).join('｜')
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const sign = (s: Session, ref: string) => run(s, cmd('ui', 'sign_contract', { offer: offerOf(s, ref).id }))

/** 仲介在 22F 開的 2107：3,900、押二付一 */
const H2107 = { place: '2107', inside: 'fsic_22f', rent: 3900, deposit: 7800, prepay: 1, landlord: '仲介小王' }

describe('offer_contract 的新參數', () => {
  const offer = (s: Session, extra: Record<string, unknown>) => run(s, cmd('system', 'offer_contract', { template: 'lease_story', party: '房東', partyName: '房東', subject: 'fsic_23f', ...extra }))

  it('amounts 蓋掉範本的數字：條文、簽約要先付的、之後每月都照新的', () => {
    const { s } = stage()
    offer(s, { amounts: { rent: { amount: 4100, prepay: 2 }, deposit: { amount: 1000 } } })
    const o = offers(s)[0]
    expect(text(o)).toContain('月租 ¥4,100')
    expect(text(o)).toContain('先付 2 個月')
    expect(text(o)).toContain('押金 ¥1,000')
    const before = total(s)
    run(s, cmd('ui', 'sign_contract', { offer: o.id }))
    expect(total(s)).toBe(before - 9200)
    expect(any(s.state.modules.economy).expenses.at(-1)).toMatchObject({ amount: 4100 })
  })

  it('amounts 某類是 null：那一條整條不寫，退租也沒有押金可退；多的鍵與壞值忽略', () => {
    const { s } = stage()
    offer(s, { amounts: { deposit: null, rent: { amount: -5, prepay: 'x', extra: 9 }, nothing: { amount: 1 } } })
    const o = offers(s)[0]
    expect(o.clauses.map((c: any) => c.number)).toEqual(['1.1', '2.1'])
    expect(o.clauses[0].params).toEqual({ amount: 3500, prepay: 1 })
    run(s, cmd('ui', 'sign_contract', { offer: o.id }))
    const before = total(s)
    run(s, cmd('system', 'end_contract', { contract: q(s, 'contract.active', '房東')[0].id }))
    expect(total(s)).toBe(before)
  })

  it('title：邀約、變化行、確認卡、合約都用它', async () => {
    const { s, replies } = stage()
    replies.commands = [{ type: 'note_lease', params: H2107 }]
    const r = await runTurn(s, '跟仲介小王去看房')
    expect(offers(s).map((o) => o.title)).toEqual(['2107 租約'])
    expect(turnChanges(s, r.turn).map((c) => c.text).join('\n')).toContain('2107 租約')
    replies.commands = []
    replies.intent = [{ type: 'sign_contract', params: { offer: '2107 租約' }, ask: true }]
    const asked = await runTurn(s, '好像也行……')
    expect(asked.pending.map((p) => p.title)).toEqual(['簽下仲介小王的2107 租約'])
    replies.intent = []
    sign(s, '2107')
    expect(q(s, 'contract.active', '仲介小王').map((c: any) => c.title)).toEqual(['2107 租約'])
  })

  it('update：同範本同標的換成新條件、只有一份、期限重算；已經簽了的不能換；不帶 update 照舊擋', () => {
    const { s } = stage()
    offer(s, {})
    const first = offers(s)[0]
    expect(offer(s, {}).rejected.join('\n')).toContain('已經有這份邀約')
    s.state.time += 24 * 60
    const r = offer(s, { amounts: { rent: { amount: 3000 } }, update: true })
    expect(r.rejected).toEqual([])
    expect(r.facts.join('\n')).toContain('房東改了一般租約的條件（7 天內回覆）')
    expect(offers(s)).toHaveLength(1)
    expect(offers(s)[0].id).not.toBe(first.id)
    expect(offers(s)[0].expires).toBe(first.expires + 24 * 60)
    expect(text(offers(s)[0])).toContain('¥3,000')
    run(s, cmd('ui', 'sign_contract', { offer: offers(s)[0].id }))
    expect(offer(s, { update: true }).rejected.join('\n')).toContain('已經簽了這份合約')
    eachBranchReplays(s)
  })

  it('沒有帶新參數的邀約和範本一模一樣（沒有 instead、沒有多的欄位）', () => {
    const { s } = stage({ start: 'fsic_2209' })
    run(s, cmd('ui', 'ask_lease', {}))
    expect(evs(s, 'offer_made').at(-1)!.payload).toEqual({ offer: offers(s)[0] })
    expect(offers(s)[0]).toMatchObject({ template: 'lease_2209', title: '2209 小開間租約' })
    expect(text(offers(s)[0])).toContain('¥3,500')
  })
})

describe('note_lease：正文裡的房子', () => {
  it('萃取記下後，「合約」分頁有「2107 租約」；沒扣錢、不是住處', async () => {
    const { s, replies } = stage()
    replies.commands = [{ type: 'note_lease', params: H2107 }]
    const before = total(s)
    const r = await runTurn(s, '跟仲介去看房')
    expect(r.rejected).toEqual([])
    expect(total(s)).toBe(before)
    expect(q(s, 'housing.homes')).toEqual(['old_compound'])
    expect(place(s, '2107')).toMatchObject({ name: '2107', parentId: 'fsic_22f' })
    const panel = availablePanels(s).find((p) => p.id === 'contract.list')!
    expect(panel.sections.map((x) => x.title)).toContain('邀約：2107 租約')
    expect(offers(s)[0]).toMatchObject({ party: '仲介小王', partyName: '仲介小王', title: '2107 租約' })
    expect(text(offers(s)[0])).toContain('月租 ¥3,900')
    expect(text(offers(s)[0])).toContain('押金 ¥7,800')
    expect(evs(s, 'offer_made')).toHaveLength(1)
  })

  it('簽字：扣 11,700、成為住處、有衣櫃與收納（名稱帶地點名）；下個月扣 3,900；退租照條文不退押金、容器併到另一個住處', () => {
    const { s } = stage()
    note(s, H2107)
    const id = place(s, '2107')!.id
    const before = total(s)
    expect(sign(s, '2107').rejected).toEqual([])
    expect(total(s)).toBe(before - 11700)
    expect(q(s, 'housing.homes')).toEqual(['old_compound', id])
    expect(containers(s).filter((c) => c.location === id).map((c) => c.name)).toEqual(['2107 的衣櫃', '2107 的收納'])
    expect(gather(s, 'placeFeatures', id).flat()).toContain('residence')
    const paid = total(s)
    run(s, cmd('extraction', 'advance_time', { minutes: 70 * 24 * 60 }))
    expect(total(s)).toBeLessThan(paid)
    expect((paid - total(s)) % 3900).toBe(0)
    const c = q(s, 'contract.active', '仲介小王')[0]
    const mid = total(s)
    expect(run(s, cmd('ui', 'terminate_contract', { contract: c.id })).rejected).toEqual([])
    expect(total(s)).toBe(mid)
    expect(q(s, 'housing.homes')).toEqual(['old_compound'])
    expect(containers(s).filter((x) => x.location === id)).toEqual([])
    eachBranchReplays(s)
  })

  it('錢不夠：簽不了、理由寫要多少、邀約留著', () => {
    const { s } = stage({ money: 5000 })
    note(s, H2107)
    expect(sign(s, '2107').rejected.join('\n')).toContain('錢不夠：簽約時要先付 ¥11,700')
    expect(offers(s)).toHaveLength(1)
    expect(total(s)).toBe(5000)
  })

  it('沒寫押金、先付：押一付一；寫 0 就沒有那一筆', () => {
    const { s } = stage()
    note(s, { place: '分租單間', rent: 2000 })
    note(s, { place: '頂樓加蓋', rent: 1500, deposit: 0, prepay: 0 })
    expect(offerOf(s, '分租單間').clauses.map((c: any) => c.params)).toEqual([{ amount: 2000, prepay: 1 }, { amount: 2000 }, {}])
    expect(offerOf(s, '頂樓加蓋').clauses.map((c: any) => c.number)).toEqual(['1.1', '2.1'])
    expect(offers(s).map((o) => [o.title, o.party])).toEqual([['分租單間租約', '房東'], ['頂樓加蓋租約', '房東']])
  })

  it('不存在的地點：在 inside 裡建起來再送邀約；inside 寫錯照樣建、不重送', () => {
    const { s } = stage()
    expect(note(s, { place: '走廊盡頭那間', inside: '不存在的樓', rent: 2800 }).rejected).toEqual([])
    expect(place(s, '走廊盡頭那間')?.parentId).toBeUndefined()
    expect(offers(s)).toHaveLength(1)
    expect(evs(s, 'location_created')).toHaveLength(1)
    // 第二次（系統送的）還找不到就拒絕，不再建、不再重送
    const r = run(s, cmd('system', 'note_lease', { place: '另一間', rent: 2800 }))
    expect(r.rejected).toHaveLength(1)
    expect(evs(s, 'location_created')).toHaveLength(1)
    expect(note(s, { place: 'loc_n999', rent: 2800 }).rejected).toHaveLength(1)
    expect(place(s, 'loc_n999')).toBeUndefined()
  })

  it('沒寫地點：記目前所在的地點', () => {
    const { s } = stage()
    note(s, H2107)
    s.state.locationId = place(s, '2107')!.id
    note(s, { rent: 3700, deposit: 7400, prepay: 1, landlord: '顧明遠' })
    expect(offers(s)).toHaveLength(1)
    expect(text(offers(s)[0])).toContain('¥3,700')
    // 房東沿用舊邀約的
    expect(offers(s)[0].party).toBe('仲介小王')
  })

  it('房東是認得的人時用他的 id 與名字', () => {
    const { s } = stage()
    note(s, { ...H2107, landlord: '顧明遠' })
    expect(offers(s)[0]).toMatchObject({ party: 'manager_gu', partyName: '顧明遠' })
  })

  it('同時兩間：各一份、簽一間不動另一間；同一間條件沒變什麼都不發生；條件變了換掉舊的', () => {
    const { s } = stage()
    note(s, H2107)
    note(s, { place: '2108', inside: 'fsic_22f', rent: 3500, deposit: 3500, prepay: 1, landlord: '阿姨' })
    expect(offers(s).map((o) => o.title).sort()).toEqual(['2107 租約', '2108 租約'])
    const seq = s.state.events.length
    expect(note(s, H2107).rejected).toEqual([])
    expect(s.state.events.length).toBe(seq)
    const r = note(s, { ...H2107, rent: 3600, deposit: 7200, landlord: '別人' })
    expect(r.facts.join('\n')).toContain('仲介小王改了2107 租約的條件')
    expect(offers(s)).toHaveLength(2)
    expect(offerOf(s, '2107')).toMatchObject({ party: '仲介小王' })
    expect(text(offerOf(s, '2107'))).toContain('¥3,600')
    expect(text(offerOf(s, '2108'))).toContain('¥3,500')
    sign(s, '2108')
    expect(offers(s).map((o) => o.title)).toEqual(['2107 租約'])
    // 已經住著／簽了的不能再記
    expect(note(s, { place: '2108', rent: 9000 }).rejected.join('\n')).toContain('這裡已經是主角的住處')
    eachBranchReplays(s)
  })

  it('世界資料裡出租的地方照資料的條件；不出租的照舊拒絕', () => {
    const { s } = stage()
    expect(note(s, { place: '2209', rent: 9999 }).rejected).toEqual([])
    expect(offers(s)).toHaveLength(1)
    expect(offers(s)[0]).toMatchObject({ template: 'lease_2209', subject: 'fsic_2209', title: '2209 小開間租約' })
    expect(text(offers(s)[0])).toContain('¥3,500')
    const seq = s.state.events.length
    expect(note(s, { place: 'fsic_2209', rent: 100 }).rejected).toEqual([])
    expect(s.state.events.length).toBe(seq)
    expect(note(s, { place: 'fsic_23f', rent: 3000 }).rejected.join('\n')).toContain('這裡不出租')
    expect(note(s, { rent: 3000 }).rejected.join('\n')).toContain('這裡不出租')
  })

  it('結構檢查：月租 0、文字、負數押金、小數先付都拒絕', () => {
    const { s } = stage()
    for (const bad of [{ rent: 0 }, { rent: '3900' }, { rent: 3900, deposit: -1 }, { rent: 3900, prepay: 1.5 }, { rent: 3900, deposit: '兩個月' }])
      expect(note(s, { place: '2107', ...bad }).rejected, JSON.stringify(bad)).toHaveLength(1)
    expect(offers(s)).toEqual([])
    expect(place(s, '2107')).toBeUndefined()
  })
})

describe('住處：故事裡的房子', () => {
  it('在 cards 寫的區域裡：簽約發卡、退租收回、卡開得了樓層；區域外沒有卡', () => {
    const { s } = stage({ start: 'fsic_1f' })
    note(s, H2107)
    note(s, { place: '街角套房', rent: 2000 })
    const id = place(s, '2107')!.id
    expect(run(s, cmd('ui', 'move', { to: id })).rejected).not.toEqual([])
    sign(s, '2107')
    const c = q(s, 'contract.active', '仲介小王')[0]
    expect(items(s).filter((i) => i.def === 'card_resident').map((i) => i.ref)).toEqual([c.id])
    expect(run(s, cmd('ui', 'move', { to: id })).rejected).toEqual([])
    sign(s, '街角套房')
    expect(items(s).filter((i) => i.def === 'card_resident')).toHaveLength(1)
    run(s, cmd('ui', 'terminate_contract', { contract: c.id }))
    expect(items(s).some((i) => i.def === 'card_resident')).toBe(false)
    eachBranchReplays(s)
  })

  it('唯一的住處是故事裡的房子：不能自己退租（INV-69）', () => {
    const { s } = stage({ homes: [] })
    note(s, H2107)
    sign(s, '2107')
    const c = q(s, 'contract.active', '仲介小王')[0]
    expect(run(s, cmd('ui', 'terminate_contract', { contract: c.id })).rejected.join('\n')).toContain('這是主角唯一的住處')
  })

  it('睡眠品質、地圖註記的出租、看房按鈕照舊只看出租清單', () => {
    const { s } = stage({ homes: [] })
    note(s, H2107)
    const id = place(s, '2107')!.id
    expect(gather(s, 'placeNote', id)).toEqual([])
    sign(s, '2107')
    s.state.locationId = id
    expect(gather(s, 'staminaRecovery', 8)).toEqual([])
    expect(q(s, 'housing.listing', id)).toBeNull()
  })
})

describe('ask_lease：還沒有邀約', () => {
  it('名單上沒有的地方：通過、寫事實、不送邀約、不建地點', () => {
    const { s } = stage()
    const r = run(s, cmd('intent', 'ask_lease', { place: '走廊盡頭那間' }))
    expect(r.rejected).toEqual([])
    expect(r.facts).toEqual(['問了走廊盡頭那間的租約'])
    expect(r.hooks.map((h) => h.ai)).toEqual(['問了走廊盡頭那間的租約；對方願不願意租、月租多少、押金多少、先付幾個月，由正文寫清楚'])
    expect(offers(s)).toEqual([])
    expect(place(s, '走廊盡頭那間')).toBeUndefined()
  })

  it('遊戲裡建的地點：沒有邀約時同上；已經有邀約時拒絕', () => {
    const { s } = stage()
    note(s, H2107)
    expect(run(s, cmd('intent', 'ask_lease', { place: '2107' })).rejected.join('\n')).toContain('已經有這份邀約')
    run(s, cmd('ui', 'decline_offer', { offer: offers(s)[0].id }))
    s.state.locationId = place(s, '2107')!.id
    const r = run(s, cmd('intent', 'ask_lease', {}))
    expect(r.rejected).toEqual([])
    expect(r.facts.join('\n')).toContain('問了2107')
    expect(offers(s)).toEqual([])
    note(s, H2107)
    sign(s, '2107')
    expect(run(s, cmd('intent', 'ask_lease', {})).rejected.join('\n')).toContain('這裡已經是主角的住處')
  })

  it('世界資料裡不出租的地點照舊拒絕（目前地點也是）', () => {
    const { s } = stage({ start: 'fsic_23f' })
    expect(run(s, cmd('intent', 'ask_lease', {})).rejected.join('\n')).toContain('這裡不出租')
    expect(run(s, cmd('intent', 'ask_lease', { place: 'fsic_22f' })).rejected.join('\n')).toContain('這裡不出租')
  })
})

describe('誰能簽', () => {
  it('系統、導演送 sign_contract 不會簽；正文寫主角簽了就簽、扣一次錢（ADR 0068）', () => {
    const { s } = stage()
    note(s, H2107)
    const of = offers(s)[0]
    const before = total(s)
    run(s, cmd('system', 'sign_contract', { offer: of.id }), cmd('director', 'sign_contract', { offer: of.id }))
    expect(q(s, 'contract.active', '仲介小王')).toEqual([])
    expect(total(s)).toBe(before)
    expect(offers(s)).toHaveLength(1)
    expect(run(s, cmd('extraction', 'sign_contract', { offer: of.id })).rejected).toEqual([])
    expect(q(s, 'contract.active', '仲介小王')).toHaveLength(1)
    expect(total(s)).toBeLessThan(before)
    expect(offers(s)).toEqual([])
  })
})

describe('提示詞', () => {
  const calls = (t: ReturnType<typeof stage>, task: string) => t.fake.calls.filter((c) => c.task === task).at(-1)!
  const all = (c: { system: string; user: string }) => `${c.system}\n${c.user}`
  const MARK = '用 note_lease 記'

  it('正文或玩家的話提到租屋的字才告訴萃取 note_lease；指令清單不列', async () => {
    const t = stage()
    await runTurn(t.s, '看看窗外')
    expect(all(calls(t, 'extraction'))).not.toContain('note_lease')
    t.replies.narration = '房東把鑰匙放在桌上。'
    await runTurn(t.s, '繼續')
    expect(all(calls(t, 'extraction'))).toContain(MARK)
    expect(all(calls(t, 'intent'))).not.toContain('note_lease')
  })

  it('意圖解析：有 story 的世界就有看房的說法，名單上沒有的也寫', async () => {
    const t = stage()
    await runTurn(t.s, '看看窗外')
    expect(all(calls(t, 'intent'))).toContain('名單上沒有的照玩家說的寫')
    expect(all(calls(t, 'intent'))).toContain('不送 ask_lease')
  })

  it('沒有 story 的世界：沒有新的提示詞，意圖說明照舊；ask_lease、note_lease 照舊拒絕', async () => {
    const t = stage({ story: false })
    t.replies.narration = '房東說要租就找他。'
    await runTurn(t.s, '看房')
    expect(all(calls(t, 'extraction'))).not.toContain('note_lease')
    expect(all(calls(t, 'intent'))).toContain('玩家說想租這裡、去看房 → ask_lease（place 寫地點的 id 或名稱，在那裡時可以省略）。')
    expect(all(calls(t, 'intent'))).not.toContain('名單上沒有的')
    expect(run(t.s, cmd('intent', 'ask_lease', { place: '走廊盡頭那間' })).rejected.join('\n')).toContain('這裡不出租')
    expect(note(t.s, H2107).rejected.join('\n')).toContain('這裡不出租')
    expect(place(t.s, '2107')).toBeUndefined()
  })
})

describe('一致性', () => {
  it('重生成、再記一次、倒回、存讀檔一致', async () => {
    const t = stage()
    t.replies.commands = [{ type: 'note_lease', params: H2107 }]
    await runTurn(t.s, '跟仲介去看房')
    const snap = () => offers(t.s).map((o) => [o.title, o.party, text(o)])
    const first = snap()
    await regenerateTurn(t.s)
    expect(snap()).toEqual(first)
    await reextractTurn(t.s)
    expect(snap()).toEqual(first)
    const loaded = saveAndLoad(t.s)
    expect(offers(loaded)).toEqual(offers(t.s))
    t.replies.commands = []
    await runTurn(t.s, '再看看')
    sign(t.s, '2107')
    eachBranchReplays(t.s)
    rewindTurn(t.s)
    expect(q(t.s, 'housing.homes')).toEqual(['old_compound'])
    eachBranchReplays(t.s)
  })

  it('沒有載入 inventory、economy 時照跑', () => {
    const { s } = stage({ modules: [contractModule as GameModule, housingModule as GameModule] })
    note(s, H2107)
    expect(sign(s, '2107').rejected).toEqual([])
    expect(q(s, 'housing.homes')).toHaveLength(2)
  })
})
