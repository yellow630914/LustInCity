// M5-housing 的驗收測試（dev/work/M5-housing.md；04 章 §4.2、§6.4–6.5；06 章 §6.8；07 章 §2.2；ADR 0042 §8；INV-69）。
// 用魔都迷途的世界包（地點 old_compound、fsic_2307、fsic_23f；目錄有 card_resident；inventory 的開局容器 home_closet、home_room 在 old_compound），
// 測試自己帶租約範本、住處資料，加一個 h_cheap；economy、inventory、contract 都用真的。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { inventoryModule } from '../src/modules/common/inventory'
import { availableActions } from '../src/pipeline/actions'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import type { World } from '../src/world/types'
import { contractModule } from '../src/modules/common/contract'
import { housingModule } from '../src/modules/common/housing'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any

const lease = (id: string, title: string, rent: number, prepay: number, deposit?: number) => ({
  id,
  kind: 'lease',
  title,
  clauses: [
    { number: '1', type: 'rent', text: '月租 {amount} 元，先付 {prepay} 個月', params: { amount: rent, prepay } },
    ...(deposit ? [{ number: '2', type: 'deposit', text: '押金 {amount} 元', params: { amount: deposit } }] : []),
  ],
})

const CONTRACT = { templates: [lease('t_2307', '2307 租約', 3000, 3, 3000), lease('t_old', '合租房租約', 2500, 0), lease('t_cheap', '便宜套房租約', 1000, 1), lease('t_2307b', '2307 續約（漲租）', 3500, 0)] }
const CONTRACT_START = { contracts: [{ id: 'lease_home', template: 't_old', party: '老房東', subject: 'old_compound' }] }
const HOUSING = {
  places: {
    old_compound: { lease: 't_old', landlord: '老房東', quality: 0.9 },
    fsic_2307: { lease: 't_2307', landlord: 'manager_gu', quality: 1.1, card: 'card_resident', containers: [{ name: '2307 的衣櫃', kind: 'wardrobe' }, { name: '2307 的收納箱', kind: 'storage' }] },
    h_cheap: { lease: 't_cheap' },
  },
}

function stage(o: { start?: string; money?: number } = {}) {
  const world = (w: World): World =>
    any({
      ...w,
      locations: { ...w.locations, h_cheap: { id: 'h_cheap', name: '測試便宜套房', description: '一間便宜的套房', links: [{ to: 'old_compound', minutes: 10 }] } },
      modules: { ...(w.modules ?? {}), contract: CONTRACT, housing: HOUSING },
      start: {
        ...w.start,
        locationId: o.start ?? 'fsic_2307',
        time: 10 * 60,
        modules: {
          ...(w.start?.modules ?? {}),
          contract: CONTRACT_START,
          housing: { homes: ['old_compound'] },
          economy: { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: o.money ?? 100000 }], expenses: [], lifestyle: {} },
        },
      },
    })
  return testSession({ intent: '{"commands":[]}', narration: '房間比想像中小。'.repeat(3), extraction: '{}' }, [economyModule, inventoryModule, contractModule as GameModule, housingModule as GameModule], { world }).session
}

let n = 0
const cmd = (source: string, type: string, params: Record<string, unknown>) => any({ id: `${source}.${type}.${++n}`, type, params, source, tier: source === 'ui' ? 1 : 2 })
const run = (s: Session, ...cmds: unknown[]) => resolveCommands(s, cmds as any, { ambient: false })
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const gather = (s: Session, point: string, ...args: unknown[]) => any(moduleCtx(s)).gather(point, ...args).map((c: any) => c.value).filter(Boolean)
const total = (s: Session) => any(s.state.modules.economy).accounts.reduce((a: number, x: any) => a + x.balance, 0)
const containers = (s: Session) => q(s, 'inventory.containers') as { id: string; location?: string }[]
const items = (s: Session) => q(s, 'inventory.items') as { id: string; def: string; container: string; ref?: string }[]

/** 在 2307 看房、簽約，回傳合約 */
function rent2307(s: Session) {
  s.state.locationId = 'fsic_2307'
  expect(run(s, cmd('ui', 'ask_lease', {})).rejected).toEqual([])
  const of = q(s, 'contract.offers').find((x: any) => x.subject === 'fsic_2307')
  expect(run(s, cmd('ui', 'sign_contract', { offer: of.id })).rejected).toEqual([])
  return q(s, 'contract.active', 'manager_gu')[0]
}

describe('開局的住處', () => {
  it('老小區是住處；開局的租約生效中；沒有多建容器', () => {
    const s = stage()
    expect(q(s, 'housing.homes')).toEqual(['old_compound'])
    expect(q(s, 'housing.isHome', 'old_compound')).toBe(true)
    expect(q(s, 'housing.isHome', 'fsic_2307')).toBe(false)
    expect(q(s, 'contract.get', 'lease_home')).toMatchObject({ status: 'active', kind: 'lease', subject: 'old_compound' })
    expect(containers(s).map((c) => c.id).filter((id) => id !== 'carried').sort()).toEqual(['home_closet', 'home_room'])
    expect(gather(s, 'placeFeatures', 'old_compound').flat()).toContain('residence')
  })
})

describe('看房 → 邀約 → 簽約 → 搬入', () => {
  it('看房按鈕只在出租、不是住處、還沒有邀約的地方；提示有月租與先付的錢', () => {
    const s = stage()
    const btn = () => availableActions(s).find((a) => a.id === 'housing.rent')
    expect(btn()?.command).toEqual({ type: 'ask_lease', params: { place: 'fsic_2307' } })
    expect(btn()?.hint ?? '').toContain('¥3,000')
    expect(btn()?.hint ?? '').toContain('¥12,000')
    s.state.locationId = 'old_compound'
    expect(btn()).toBeUndefined()
    s.state.locationId = 'fsic_23f'
    expect(btn()).toBeUndefined()
    s.state.locationId = 'fsic_2307'
    run(s, cmd('ui', 'ask_lease', {}))
    expect(btn()).toBeUndefined()
  })

  it('看房送出租約的邀約：房東是人物時用名字；地圖註記「出租：月租 ¥3,000」', () => {
    const s = stage()
    expect(gather(s, 'placeNote', 'fsic_2307').map((x: any) => x.text).join('\n')).toContain('出租：月租 ¥3,000')
    const r = run(s, cmd('ui', 'ask_lease', {}))
    expect(r.facts.join('\n')).toContain('看了2307 小開間')
    expect(q(s, 'contract.offers')).toEqual([expect.objectContaining({ template: 't_2307', party: 'manager_gu', partyName: '顧明遠', subject: 'fsic_2307' })])
    expect(run(s, cmd('ui', 'ask_lease', { place: '2307' })).rejected.join('\n')).toContain('已經有這份邀約')
  })

  it('簽約：住處、兩個容器、住戶卡（ref 合約）、先付 12,000、月租是合約的固定支出', () => {
    const s = stage()
    const before = total(s)
    const c = rent2307(s)
    expect(evs(s, 'moved_in')[0]!.payload).toMatchObject({ place: 'fsic_2307', contract: c.id })
    expect(q(s, 'housing.homes')).toEqual(['old_compound', 'fsic_2307'])
    expect(containers(s).filter((x) => x.location === 'fsic_2307').map((x) => x.id)).toEqual(['home:fsic_2307:0', 'home:fsic_2307:1'])
    const card = items(s).find((i) => i.def === 'card_resident')
    expect(card?.ref).toBe(c.id)
    expect(total(s)).toBe(before - 12000)
    expect(any(s.state.modules.economy).expenses.find((e: any) => e.ref === c.id)).toMatchObject({ amount: 3000, locked: true })
    expect(gather(s, 'placeNote', 'fsic_2307').map((x: any) => x.text).join('\n')).toContain('你的住處')
    expect(gather(s, 'placeFeatures', 'fsic_2307').flat()).toContain('residence')
    eachBranchReplays(s)
  })

  it('不出租、已經是住處：拒絕', () => {
    const s = stage({ start: 'fsic_23f' })
    expect(run(s, cmd('ui', 'ask_lease', {})).rejected.join('\n')).toContain('這裡不出租')
    expect(run(s, cmd('intent', 'ask_lease', { place: '老小區' })).rejected.join('\n')).toContain('這裡已經是主角的住處')
  })
})

describe('睡眠品質（staminaRecovery）', () => {
  it('在住處：quality 不是 1 時給倍率；不是住處、quality 是 1 時沒有', () => {
    const s = stage()
    expect(gather(s, 'staminaRecovery', 8)).toEqual([])
    s.state.locationId = 'old_compound'
    expect(gather(s, 'staminaRecovery', 8)).toEqual([{ factor: 0.9 }])
    rent2307(s)
    expect(gather(s, 'staminaRecovery', 8)).toEqual([{ factor: 1.1 }])
    s.state.locationId = 'h_cheap'
    run(s, cmd('ui', 'ask_lease', {}))
    run(s, cmd('ui', 'sign_contract', { offer: '便宜套房租約' }))
    expect(q(s, 'housing.isHome', 'h_cheap')).toBe(true)
    expect(gather(s, 'staminaRecovery', 8)).toEqual([])
  })
})

describe('搬出（INV-69）', () => {
  const DAY = 24 * 60
  const wait = (s: Session, days: number) => run(s, cmd('ui', 'wait', { minutes: days * DAY }))
  const where = (s: Session, id: string) => items(s).find((i) => i.id === id)?.container
  const boxes = (s: Session, place: string) => containers(s).filter((c) => c.location === place)

  it('兩個住處時退掉老小區：東西先留在原地；主角搬了才併到 2307 的第一個容器', () => {
    const s = stage()
    rent2307(s)
    const r = run(s, cmd('ui', 'terminate_contract', { contract: 'lease_home' }))
    expect(r.rejected).toEqual([])
    expect(q(s, 'housing.homes')).toEqual(['fsic_2307'])
    expect(where(s, 'it_white_shirt')).toBe('home_closet')
    expect(boxes(s, 'old_compound')).toHaveLength(2)
    expect(evs(s, 'moved_out')[0]!.payload).toMatchObject({ place: 'old_compound', contract: 'lease_home', reason: 'player' })
    expect(evs(s, 'moved_out')[0]!.summary).toContain('東西還沒搬')
    expect(r.facts.join()).toContain('那裡的東西還沒搬走')
    expect(run(s, cmd('intent', 'collect_belongings', {})).rejected).toEqual([])
    expect(boxes(s, 'old_compound')).toEqual([])
    expect(where(s, 'it_white_shirt')).toBe('home:fsic_2307:0')
    expect(run(s, cmd('ui', 'collect_belongings', {})).rejected.join()).toContain('舊家沒有要搬的東西')
    eachBranchReplays(s)
  })

  it('萃取記的搬家可以撤銷：東西回到舊家', () => {
    const s = stage()
    rent2307(s)
    run(s, cmd('ui', 'terminate_contract', { contract: 'lease_home' }))
    s.state.turn++
    expect(run(s, cmd('extraction', 'collect_belongings', {})).rejected).toEqual([])
    const e = evs(s, 'belongings_moved')[0]!
    expect(run(s, cmd('ui', 'undo', { eventId: e.id })).rejected).toEqual([])
    expect(where(s, 'it_white_shirt')).toBe('home_closet')
    expect(boxes(s, 'old_compound')).toHaveLength(2)
    expect(any(s.state.modules.housing).leftovers).toHaveLength(1)
    eachBranchReplays(s)
  })

  it('沒去搬：第 3 天起自動搬過來，寫一行變化；之前不動', () => {
    const s = stage()
    rent2307(s)
    run(s, cmd('ui', 'terminate_contract', { contract: 'lease_home' }))
    wait(s, 2)
    expect(where(s, 'it_white_shirt')).toBe('home_closet')
    wait(s, 1)
    expect(where(s, 'it_white_shirt')).toBe('home:fsic_2307:0')
    expect(boxes(s, 'old_compound')).toEqual([])
    expect(evs(s, 'belongings_moved')[0]!.summary).toMatch(/^過了搬走的日子，.+的東西搬到了/)
    // 兩個容器併過去也只有這一行
    expect(s.state.events.filter((e) => /的東西搬到/.test(e.summary ?? ''))).toHaveLength(1)
    eachBranchReplays(s)
  })

  it('自己把東西拿光了：收掉舊家，不寫搬了什麼', () => {
    const s = stage()
    const c = rent2307(s)
    run(s, cmd('intent', 'move_item', { item: 'it_phone', to: 'home:fsic_2307:1' }))
    run(s, cmd('ui', 'terminate_contract', { contract: c.id }))
    run(s, cmd('intent', 'move_item', { item: 'it_phone', to: 'carried' }))
    wait(s, 1)
    expect(boxes(s, 'fsic_2307')).toEqual([])
    expect(items(s).some((i) => i.def === 'card_resident')).toBe(false)
    expect(evs(s, 'belongings_moved')[0]!.summary ?? null).toBeNull()
    eachBranchReplays(s)
  })

  it('最後一個住處不能自己退租；對方終止可以：卡收回、鉤子「主角沒有住處了」', () => {
    const s = stage()
    const c = rent2307(s)
    run(s, cmd('ui', 'terminate_contract', { contract: 'lease_home' }))
    expect(run(s, cmd('ui', 'terminate_contract', { contract: c.id })).rejected.join('\n')).toContain('這是主角唯一的住處：先租好下一個地方再退租')
    expect(q(s, 'contract.get', c.id).status).toBe('active')
    const r = run(s, cmd('system', 'end_contract', { contract: c.id, note: '房東收回' }))
    expect(r.rejected).toEqual([])
    expect(q(s, 'housing.homes')).toEqual([])
    expect(items(s).some((i) => i.def === 'card_resident')).toBe(false)
    expect(r.hooks.map((h) => h.ai).join('\n')).toContain('主角沒有住處了')
  })

  it('退掉 2307（還有老小區）：東西留著時卡也留著（進得去）；搬完併回老小區、卡收回', () => {
    const s = stage()
    const c = rent2307(s)
    expect(run(s, cmd('intent', 'move_item', { item: 'it_phone', to: 'home:fsic_2307:1' })).rejected).toEqual([])
    const r = run(s, cmd('ui', 'terminate_contract', { contract: c.id }))
    expect(r.rejected).toEqual([])
    expect(q(s, 'housing.homes')).toEqual(['old_compound'])
    expect(where(s, 'it_phone')).toBe('home:fsic_2307:1')
    expect(items(s).some((i) => i.def === 'card_resident')).toBe(true)
    wait(s, 3)
    expect(boxes(s, 'fsic_2307')).toEqual([])
    expect(where(s, 'it_phone')).toBe('home_closet')
    expect(items(s).some((i) => i.def === 'card_resident')).toBe(false)
    expect(evs(s, 'item_removed').some((e) => (e.payload as any).reason === 'revoked')).toBe(true)
    eachBranchReplays(s)
  })

  it('房東收回唯一的住處、東西還在：留在原地不動、卡留著；租到下一間才搬過去。沒有這個欄位的舊存檔照樣能用', () => {
    const s = stage()
    const c = rent2307(s)
    run(s, cmd('ui', 'terminate_contract', { contract: 'lease_home' }))
    run(s, cmd('ui', 'collect_belongings', {}))
    delete any(s.state.modules.housing).leftovers
    run(s, cmd('system', 'end_contract', { contract: c.id, note: '房東收回' }))
    wait(s, 5)
    expect(where(s, 'it_white_shirt')).toBe('home:fsic_2307:0')
    expect(items(s).some((i) => i.def === 'card_resident')).toBe(true)
    s.state.locationId = 'h_cheap'
    run(s, cmd('ui', 'ask_lease', {}))
    run(s, cmd('ui', 'sign_contract', { offer: q(s, 'contract.offers').find((x: any) => x.subject === 'h_cheap').id }))
    expect(q(s, 'housing.homes')).toEqual(['h_cheap'])
  })

  it('退掉又租回來：東西不用搬，卡換成新的', () => {
    const s = stage()
    const old = rent2307(s)
    run(s, cmd('intent', 'move_item', { item: 'it_phone', to: 'home:fsic_2307:1' }))
    run(s, cmd('ui', 'terminate_contract', { contract: old.id }))
    const next = rent2307(s)
    wait(s, 5)
    expect(where(s, 'it_phone')).toBe('home:fsic_2307:1')
    expect(items(s).filter((i) => i.def === 'card_resident').map((i) => i.ref)).toEqual([next.id])
    expect(boxes(s, 'fsic_2307')).toHaveLength(2)
  })

  it('換約（同一個房東、同一間房）：卡換成新合約的、只有一張；之後退掉新合約卡會收回（審查建議-1）', () => {
    const s = stage()
    const old = rent2307(s)
    expect(run(s, cmd('system', 'offer_contract', { template: 't_2307b', party: 'manager_gu', partyName: '顧明遠', subject: 'fsic_2307' })).rejected).toEqual([])
    const of = q(s, 'contract.offers').find((x: any) => x.subject === 'fsic_2307')
    expect(run(s, cmd('ui', 'sign_contract', { offer: of.id })).rejected).toEqual([])
    const next = q(s, 'contract.active', 'manager_gu')[0]
    expect(next.id).not.toBe(old.id)
    expect(q(s, 'contract.get', old.id)).toMatchObject({ status: 'ended', endReason: 'replaced' })
    expect(evs(s, 'contract_signed').at(-1)!.payload).toMatchObject({ replaces: [old.id] })
    // 住處不重搬：沒有第二次 moved_in、容器沒重建
    expect(evs(s, 'moved_in').length).toBe(1)
    expect(q(s, 'housing.homes')).toEqual(['old_compound', 'fsic_2307'])
    expect(containers(s).filter((x) => x.location === 'fsic_2307').length).toBe(2)
    const cards = items(s).filter((i) => i.def === 'card_resident')
    expect(cards.map((i) => i.ref)).toEqual([next.id])
    const r = run(s, cmd('ui', 'terminate_contract', { contract: next.id }))
    expect(r.rejected).toEqual([])
    expect(items(s).some((i) => i.def === 'card_resident')).toBe(false)
    expect(q(s, 'housing.homes')).toEqual(['old_compound'])
    eachBranchReplays(s)
  })
})

function evs(s: Session, type: string) {
  return s.state.events.filter((e) => e.type === type)
}
