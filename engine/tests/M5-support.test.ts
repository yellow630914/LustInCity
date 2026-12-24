// M5-support 的驗收測試（dev/work/M5-support.md；ADR 0042 §2、§9；INV-68、INV-70）。
// economy 的 charge、end_expense、固定支出的系統參數；inventory 的 grant_item、revoke_item、add_container、remove_container；
// hours 的員工例外（貢獻點 hoursPass）。用魔都迷途的世界包（開局：現金 300、微信 150、銀行卡 2650；目錄有 card_resident、card_hotel）。

import { describe, expect, it } from 'vitest'
import { MINUTES_PER_DAY } from '../src/kernel'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { hoursModule } from '../src/modules/common/hours'
import { inventoryModule } from '../src/modules/common/inventory'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import type { World } from '../src/world/types'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any
let n = 0
const cmd = (source: string, type: string, params: Record<string, unknown>) => any({ id: `${source}.${type}.${++n}`, type, params, source, tier: source === 'ui' ? 1 : 2 })
const sys = (type: string, params: Record<string, unknown>) => cmd('system', type, params)
const run = (s: Session, ...cmds: unknown[]) => resolveCommands(s, cmds as any, { ambient: false })
const wait = (s: Session, minutes: number) => run(s, cmd('ui', 'wait', { minutes }))
const eco = (s: Session) => any(s.state.modules.economy)
const inv = (s: Session) => any(s.state.modules.inventory)
const total = (s: Session) => eco(s).accounts.reduce((a: number, x: any) => a + x.balance, 0)
const types = (r: { events: { type: string }[] }) => r.events.map((e) => e.type)

function stage(modules: GameModule[], patch: (w: any) => void = () => {}) {
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    patch(x)
    return x
  }
  return testSession({}, modules, { world }).session
}

describe('economy.charge：已經決定的事的後果付款（只限系統，不是重大決定）', () => {
  it('付得出：扣錢、money_spent、事實', () => {
    const s = stage([economyModule])
    const before = total(s)
    const r = run(s, sys('charge', { amount: 1000, what: '測試押金', category: '合約' }))
    expect(r.rejected).toEqual([])
    expect(total(s)).toBe(before - 1000)
    expect(types(r)).toContain('money_spent')
    expect(r.facts.join('\n')).toContain('測試押金')
  })

  it('付不出：不拒絕，整筆記成逾期帳單，加鉤子', () => {
    const s = stage([economyModule])
    const before = total(s)
    const r = run(s, sys('charge', { amount: 50000, what: '測試違約金' }))
    expect(r.rejected).toEqual([])
    expect(total(s)).toBe(before)
    expect(types(r)).toContain('bill_overdue')
    expect(eco(s).bills.some((b: any) => b.amount === 50000 && b.name === '測試違約金')).toBe(true)
    expect(r.hooks.map((h) => h.ai).join('\n')).toContain('測試違約金')
  })

  it('意圖解析、萃取送的被拒絕；金額要是正整數', () => {
    const s = stage([economyModule])
    expect(run(s, cmd('intent', 'charge', { amount: 100, what: 'x' })).rejected.length).toBe(1)
    expect(run(s, cmd('extraction', 'charge', { amount: 100, what: 'x' })).rejected.length).toBe(1)
    expect(run(s, sys('charge', { amount: -5, what: 'x' })).rejected.length).toBe(1)
  })
})

describe('固定支出的系統參數與 end_expense（INV-70）', () => {
  it('系統送的 add_expense 存下 locked、ref、start；意圖解析送的這三個被忽略', () => {
    const s = stage([economyModule])
    const start = s.state.time + 10 * MINUTES_PER_DAY
    run(s, sys('add_expense', { name: '測試月租', amount: 100, every: 'month', dueDay: 5, locked: true, ref: 'ct_x', start }))
    expect(eco(s).expenses.find((e: any) => e.name === '測試月租')).toMatchObject({ locked: true, ref: 'ct_x', start })
    run(s, cmd('intent', 'add_expense', { name: '測試訂閱', amount: 30, every: 'month', locked: true, ref: 'r', start: 0 }))
    const sub = eco(s).expenses.find((e: any) => e.name === '測試訂閱')
    expect(sub).toBeDefined()
    expect(sub.locked).toBeUndefined()
    expect(sub.ref).toBeUndefined()
    expect(sub.start).toBeUndefined()
  })

  it('start 之前不扣', () => {
    const s = stage([economyModule])
    run(s, sys('add_expense', { name: '每日測試費', amount: 10, every: 'day', locked: true, ref: 'ct_d', start: s.state.time + 3 * MINUTES_PER_DAY }))
    const charged = () => eco(s).ledger.filter((t: any) => t.what === '每日測試費').length + eco(s).bills.filter((b: any) => b.name === '每日測試費').length
    wait(s, MINUTES_PER_DAY)
    expect(charged()).toBe(0)
    wait(s, 4 * MINUTES_PER_DAY)
    expect(charged()).toBeGreaterThan(0)
  })

  it('end_expense 拿掉鎖住的支出；意圖解析送的被拒絕；沒有這個 ref 成功且不做事（沒有 ref 才被拒絕）', () => {
    const s = stage([economyModule])
    run(s, sys('add_expense', { name: '測試月租', amount: 100, every: 'month', locked: true, ref: 'ct_x' }))
    expect(run(s, cmd('intent', 'remove_expense', { expense: '測試月租' })).rejected.length).toBe(1)
    expect(run(s, cmd('intent', 'end_expense', { ref: 'ct_x' })).rejected.length).toBe(1)
    const r = run(s, sys('end_expense', { ref: 'ct_x' }))
    expect(r.rejected).toEqual([])
    expect(types(r)).toContain('expense_removed')
    expect(eco(s).expenses.some((e: any) => e.ref === 'ct_x')).toBe(false)
    // 合約結束時一律送來，開局的合約不一定開過支出：找不到 ref 不拒絕、不做事
    const again = run(s, sys('end_expense', { ref: 'ct_x' }))
    expect(again.rejected).toEqual([])
    expect(types(again)).not.toContain('expense_removed')
    expect(run(s, sys('end_expense', {})).rejected.length).toBe(1)
  })

  it('開局資料的固定支出可以寫 ref', () => {
    const s = stage([economyModule], (w) => {
      w.start.modules.economy.expenses = w.start.modules.economy.expenses.map((e: any) => (e.id === 'rent' ? { ...e, ref: 'lease_home' } : e))
    })
    expect(eco(s).expenses.find((e: any) => e.id === 'rent').ref).toBe('lease_home')
    run(s, sys('end_expense', { ref: 'lease_home' }))
    expect(eco(s).expenses.some((e: any) => e.id === 'rent')).toBe(false)
  })
})

describe('inventory：系統發卡、收卡、容器（INV-70）', () => {
  it('grant_item 可以給門禁卡，記下 ref、origin world；萃取與意圖解析送的被拒絕；目錄沒有的被拒絕', () => {
    const s = stage([inventoryModule])
    const r = run(s, sys('grant_item', { def: 'card_resident', ref: 'ct_lease', from: '測試房東' }))
    expect(r.rejected).toEqual([])
    expect(types(r)).toContain('item_granted')
    const card = inv(s).items.find((i: any) => i.def === 'card_resident')
    expect(card).toMatchObject({ ref: 'ct_lease', origin: 'world', container: 'carried' })
    expect(any(moduleCtx(s)).query('inventory.components', card.id).access).toBeDefined()
    expect(run(s, cmd('extraction', 'grant_item', { def: 'card_hotel' })).rejected.length).toBe(1)
    expect(run(s, cmd('intent', 'grant_item', { def: 'card_hotel' })).rejected.length).toBe(1)
    expect(run(s, sys('grant_item', { def: 'no_such_thing' })).rejected.length).toBe(1)
  })

  it('revoke_item 收回同一個 ref 的物品（不管放在哪），摘要「交還了」', () => {
    const s = stage([inventoryModule])
    run(s, sys('grant_item', { def: 'card_resident', ref: 'ct_lease' }), sys('grant_item', { def: 'card_hotel', ref: 'ct_lease', to: 'home_room' }))
    expect(inv(s).items.filter((i: any) => i.ref === 'ct_lease').length).toBe(2)
    const r = run(s, sys('revoke_item', { ref: 'ct_lease' }))
    expect(r.rejected).toEqual([])
    expect(inv(s).items.filter((i: any) => i.ref === 'ct_lease').length).toBe(0)
    const removed = r.events.filter((e) => e.type === 'item_removed')
    expect(removed.length).toBe(2)
    expect(removed.every((e) => e.payload.reason === 'revoked')).toBe(true)
    expect(removed.map((e) => any(e).summary).join('\n')).toContain('交還了')
    expect(run(s, sys('revoke_item', { ref: 'ct_lease' })).rejected.length).toBe(1)
    expect(run(s, cmd('extraction', 'revoke_item', { ref: 'x' })).rejected.length).toBe(1)
  })

  it('add_container、remove_container：容器建立；拿掉時物品搬過去', () => {
    const s = stage([inventoryModule])
    const r = run(s, sys('add_container', { id: 'home:t:0', name: '測試衣櫃', kind: 'wardrobe', location: 'old_compound' }))
    expect(r.rejected).toEqual([])
    expect(inv(s).containers.find((c: any) => c.id === 'home:t:0')).toMatchObject({ name: '測試衣櫃', kind: 'wardrobe', location: 'old_compound' })
    expect(run(s, sys('add_container', { id: 'home:t:0', name: '重複', kind: 'storage' })).rejected.length).toBe(1)
    run(s, sys('grant_item', { def: 'card_resident', to: 'home:t:0', ref: 'a' }), sys('grant_item', { def: 'card_hotel', to: 'home:t:0', ref: 'b' }))
    const moved = run(s, sys('remove_container', { id: 'home:t:0', into: 'home_room' }))
    expect(moved.rejected).toEqual([])
    expect(types(moved)).toContain('container_removed')
    expect(inv(s).containers.some((c: any) => c.id === 'home:t:0')).toBe(false)
    expect(inv(s).items.filter((i: any) => i.ref === 'a' || i.ref === 'b').every((i: any) => i.container === 'home_room')).toBe(true)
    expect(run(s, sys('remove_container', { id: 'carried', into: 'home_room' })).rejected.length).toBe(1)
    expect(run(s, sys('remove_container', { id: 'home_room', into: 'home_room' })).rejected.length).toBe(1)
    eachBranchReplays(s)
  })
})

describe('hours：員工例外（hoursPass；INV-68）', () => {
  /** 主角在星橋工作的替身：給 fsic_15f_studio 通行 */
  const staff: GameModule = any({
    id: 'x.staff',
    name: '員工替身',
    tier: 'common',
    contributes: { hoursPass: (_ctx: unknown, id: string) => (id === 'fsic_15f_studio' ? { why: '主角在測試工作室工作' } : null) },
  })
  const at15f = (w: any) => {
    w.start = { ...w.start, locationId: 'fsic_15f', time: 10 * 60 }
  }
  const move = (to: string) => cmd('ui', 'move', { to })

  it('沒有通行：白天去晚上才開的工作室被擋', () => {
    const s = stage([hoursModule], at15f)
    const r = run(s, move('fsic_15f_studio'))
    expect(r.rejected.join('\n')).toContain('到達時沒開')
    expect(s.state.locationId).toBe('fsic_15f')
  })

  it('有通行：不擋；地圖註記寫「營業時間外（…）」', () => {
    const s = stage([hoursModule, staff], at15f)
    const notes = any(moduleCtx(s)).gather('placeNote', 'fsic_15f_studio').map((c: any) => c.value?.text ?? '')
    expect(notes.join('\n')).toContain('營業時間外')
    expect(notes.join('\n')).toContain('主角在測試工作室工作')
    const r = run(s, move('fsic_15f_studio'))
    expect(r.rejected).toEqual([])
    expect(s.state.locationId).toBe('fsic_15f_studio')
  })

  it('通行只給那個地點：KTV 照樣被擋', () => {
    const s = stage([hoursModule, staff], at15f)
    expect(run(s, move('fsic_15f_ktv')).rejected.join('\n')).toContain('到達時沒開')
  })
})
