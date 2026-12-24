// M6-shop 的驗收測試（dev/work/M6-shop.md；05 章 §6；04 章 §6.5；01 章 §3.6；ADR 0045 §5–§8；INV-57、INV-76～78）。
// 用魔都迷途的世界包：B1 生活層 fsic_b1（測試把營業時段設成只開白天）、1F 大堂 fsic_1f（阿Ken bartender_ken 當精品店的店主，
// 沒有關係資料＝好感 0）、商圈 shopping_district（測試加「攤位」標籤）、四季國際中心 fsic 與酒店 fsic_hotel（測試加「商店」標籤）。
// 測試自己帶店的資料；economy、inventory、hours、relations 用真的（M6-support 的 canPay、majorAmount 要先完成）；沒有 housing。
// 型別上用 any 存取（查詢與指令的參數是動態的）。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { hoursModule } from '../src/modules/common/hours'
import { inventoryModule } from '../src/modules/common/inventory'
import { relationsModule } from '../src/modules/common/relations'
import { shopModule } from '../src/modules/common/shop'
import { availableActions, runAction } from '../src/pipeline/actions'
import { answerCommand } from '../src/pipeline/changes'
import { availablePanels, runStaged } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const KEN = 'bartender_ken'

const SHOP = {
  shops: {
    t_cvs: {
      name: '測試便利店',
      location: 'fsic_b1',
      goods: [
        { name: '便利店飯糰', price: 8, kind: '消耗品' },
        { name: '礦泉水', price: 3, kind: '消耗品', description: '一瓶 550 毫升的水' },
      ],
    },
    t_boutique: {
      name: '測試精品店',
      location: 'fsic_1f',
      owner: KEN,
      goods: [
        { name: '名牌包', price: 12800, kind: '其他', description: '小羊皮的手提包' },
        { name: '真絲手帕', price: 200, kind: '其他' },
      ],
    },
    t_net: {
      name: '測試網購',
      goods: [
        { name: '印花洋裝', price: 399, kind: '衣物', wear: '全身', style: ['休閒'] },
        { name: '補光燈', price: 259, kind: '其他' },
      ],
      deliveryHours: 24,
    },
  },
  openTags: ['商店', '攤位'],
  maxGoods: 3,
  haggle: { chance: 1 },
  delivery: { pickup: 'old_compound' },
}

interface StageOpts {
  at?: string
  money?: number
  shop?: unknown
  time?: number
}

function stage(o: StageOpts = {}) {
  const next = { intent: [] as unknown[], narration: '店裡的燈很亮，貨架擺得整整齊齊。'.repeat(2), extraction: {} as Record<string, unknown> }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.locations.shopping_district.tags = ['城市', '攤位']
    x.locations.fsic.tags = [...(x.locations.fsic.tags ?? []), '商店']
    x.locations.fsic_hotel.tags = [...(x.locations.fsic_hotel.tags ?? []), '商店']
    x.modules = {
      ...x.modules,
      shop: o.shop ?? SHOP,
      hours: { ...x.modules.hours, places: { ...x.modules.hours.places, fsic_b1: { open: ['day'] } } },
    }
    x.start = {
      ...x.start,
      locationId: o.at ?? 'fsic_b1',
      time: o.time ?? 10 * 60,
      modules: {
        ...x.start.modules,
        economy: { ...x.start.modules.economy, accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: o.money ?? 100000 }], expenses: [] },
      },
    }
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: () => next.narration,
      extraction: () => JSON.stringify(next.extraction),
    },
    [economyModule, inventoryModule, hoursModule, relationsModule, shopModule as GameModule],
    { world },
  )
  return { s, fake, next }
}

let n = 0
const cmd = (source: string, type: string, params: Record<string, unknown>) => any({ id: `${source}.${type}.${++n}`, type, params, source, tier: source === 'ui' ? 1 : 2 })
const run = (s: Session, ...cmds: unknown[]) => resolveCommands(s, cmds as any, { ambient: false })
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const total = (s: Session) => any(s.state.modules.economy).accounts.reduce((a: number, x: any) => a + x.balance, 0)
const items = (s: Session) => q(s, 'inventory.items') as { id: string; name: string; container: string; quantity: number; price?: number }[]
const containers = (s: Session) => q(s, 'inventory.containers') as { id: string; name: string; location?: string }[]
const panel = (s: Session, id: string) => any(availablePanels(s).find((p) => p.id === id))
const actions = (s: Session) => availableActions(s).map((a) => a.id)
const waitSys = (s: Session, minutes: number) => run(s, cmd('system', 'wait', { minutes }))
const unitOf = (s: Session, shop: string, name: string) => q(s, 'shop.get', shop).goods.find((g: any) => g.name === name).unit
const buyButton = (s: Session, shop: string, item: string) => runStaged(s, '', [{ label: `買：${item}`, command: { type: 'buy', params: { shop, item } } }])

describe('資料', () => {
  it('測試資料沒有問題；壞資料的問題寫出店 id', () => {
    const { s } = stage()
    expect(s.kernel.dataProblems(s.world)).toEqual([])
    const bad = stage({ shop: { shops: { t_bad: { name: '', location: 'nowhere', goods: [{ name: '甲', price: -1 }, { name: '甲', price: 1.5, kind: '武器' }] } } } }).s
    const problems = bad.kernel.dataProblems(bad.world).filter((p) => p.module === 'shop')
    expect(problems.length).toBeGreaterThanOrEqual(4)
    expect(problems.every((p) => p.problem.includes('t_bad'))).toBe(true)
  })
})

describe('世界包的實體店', () => {
  it('這裡的店、網路商店、面板的「買」、功能標籤「商店」', () => {
    const { s } = stage()
    expect(q(s, 'shop.here')).toEqual(['t_cvs'])
    expect(q(s, 'shop.online')).toEqual(['t_net'])
    expect(q(s, 'shop.get', 't_cvs')).toMatchObject({ id: 't_cvs', name: '測試便利店', location: 'fsic_b1', online: false })
    const p = panel(s, 'shop.here')
    expect(p).toMatchObject({ tab: 'shopping' })
    const rows = p.sections[0].rows
    expect(rows.map((r: any) => r.label)).toEqual(['便利店飯糰', '礦泉水'])
    expect(rows[0].buttons[0]).toMatchObject({ label: '買', command: { type: 'buy', params: { shop: 't_cvs', item: '便利店飯糰' } } })
    expect(rows[0].buttons[0].disabled).toBeUndefined()
    expect(q(s, 'core.space.tags', 'fsic_b1')).toContain('商店')
    expect(q(s, 'core.space.tags', 'fsic_1f')).toContain('商店')
  })

  it('介面買一個：扣錢、物品隨身、事實', async () => {
    const { s } = stage()
    const before = total(s)
    const r = await buyButton(s, 't_cvs', '便利店飯糰')
    expect(r.rejected).toEqual([])
    expect(total(s)).toBe(before - 8)
    expect(items(s).find((i) => i.name === '便利店飯糰')).toMatchObject({ container: 'carried', quantity: 1 })
    expect(r.brief.facts.join('\n')).toContain('在測試便利店買了便利店飯糰×1')
  })

  it('意圖解析：數量照玩家說的；名稱包含也認得；店省略時找這裡賣它的店', async () => {
    const { s, next } = stage()
    next.intent = [{ type: 'buy', params: { item: '水', quantity: 3 } }]
    const before = total(s)
    await runTurn(s, '買三瓶水')
    expect(total(s)).toBe(before - 9)
    expect(items(s).find((i) => i.name === '礦泉水')!.quantity).toBe(3)
  })

  it('錢不夠、沒有這樣商品、數量不對、萃取送的、不在那裡、沒開 → 被拒絕', () => {
    const poor = stage({ money: 5 }).s
    expect(run(poor, cmd('ui', 'buy', { shop: 't_cvs', item: '便利店飯糰' })).rejected[0]).toContain('錢不夠')
    const { s } = stage()
    expect(run(s, cmd('ui', 'buy', { shop: 't_cvs', item: '泡麵' })).rejected[0]).toContain('沒有賣')
    expect(run(s, cmd('ui', 'buy', { shop: 't_cvs', item: '礦泉水', quantity: 100 })).rejected[0]).toContain('1–99')
    expect(run(s, cmd('extraction', 'buy', { shop: 't_cvs', item: '礦泉水' })).rejected).toHaveLength(1)
    s.state.locationId = 'university'
    expect(run(s, cmd('ui', 'buy', { shop: 't_cvs', item: '礦泉水' })).rejected[0]).toContain('要在')
    expect(run(s, cmd('ui', 'buy', { item: '礦泉水' })).rejected[0]).toContain('這裡沒有賣東西的店')
    // 深夜：B1 只開白天（測試資料）；面板的按鈕灰掉，理由相同
    const night = stage({ time: 23 * 60 + 30 }).s
    expect(run(night, cmd('ui', 'buy', { shop: 't_cvs', item: '礦泉水' })).rejected[0]).toContain('現在沒開')
    expect(panel(night, 'shop.here').sections[0].rows[0].buttons[0].disabled).toContain('現在沒開')
    expect(items(night).some((i) => i.name === '礦泉水')).toBe(false)
  })
})

describe('大額（01 §3.6；INV-77）', () => {
  it('總額 ≥ 3000：意圖解析標 ask → 確認卡；低於門檻照常執行；介面直接執行', async () => {
    const { s, next } = stage({ at: 'fsic_1f' })
    next.intent = [{ type: 'buy', params: { item: '名牌包' }, ask: true }]
    await runTurn(s, '這個包好像不錯，買了吧？')
    expect(s.state.pending.map((p) => p.title).join('\n')).toContain('名牌包')
    expect(items(s).some((i) => i.name === '名牌包')).toBe(false)
    next.intent = [{ type: 'buy', params: { item: '真絲手帕' }, ask: true }]
    await runTurn(s, '手帕也買吧？')
    expect(items(s).some((i) => i.name === '真絲手帕')).toBe(true)
    const before = total(s)
    await buyButton(s, 't_boutique', '名牌包')
    expect(total(s)).toBe(before - 12800)
    expect(items(s).some((i) => i.name === '名牌包')).toBe(true)
  })
})

describe('網購（配送事件；INV-77）', () => {
  it('哪裡都能買、扣錢、訂單；送達前沒有物品；24 小時後在送達地點的「待收包裹」', async () => {
    const { s } = stage({ at: 'university' })
    const before = total(s)
    const r = await buyButton(s, 't_net', '印花洋裝')
    expect(r.rejected).toEqual([])
    expect(total(s)).toBe(before - 399)
    const orders = q(s, 'shop.orders')
    expect(orders).toHaveLength(1)
    expect(orders[0].due - orders[0].at).toBe(24 * 60)
    expect(items(s).some((i) => i.name === '印花洋裝')).toBe(false)
    expect(JSON.stringify(panel(s, 'shop.online').sections)).toContain('配送中')
    waitSys(s, 23 * 60)
    expect(items(s).some((i) => i.name === '印花洋裝')).toBe(false)
    waitSys(s, 60)
    expect(items(s).find((i) => i.name === '印花洋裝')).toMatchObject({ container: 'parcels:old_compound' })
    expect(containers(s).find((c) => c.id === 'parcels:old_compound')).toMatchObject({ name: '待收包裹', location: 'old_compound' })
    expect(q(s, 'shop.orders')).toEqual([])
    expect(evs(s, 'parcel_arrived')).toHaveLength(1)
    // 第二個包裹放進同一個容器
    await buyButton(s, '測試網購', '補光燈')
    waitSys(s, 25 * 60)
    expect(items(s).find((i) => i.name === '補光燈')).toMatchObject({ container: 'parcels:old_compound' })
    expect(containers(s).filter((c) => c.id === 'parcels:old_compound')).toHaveLength(1)
  })

  it('沒有送達地點（沒有 pickup、沒有住處模組）：隨身', async () => {
    const { s } = stage({ at: 'university', shop: { ...SHOP, delivery: {} } })
    await buyButton(s, 't_net', '補光燈')
    waitSys(s, 25 * 60)
    expect(items(s).find((i) => i.name === '補光燈')).toMatchObject({ container: 'carried' })
  })
})

describe('在這裡購物（05 §6.1.1；INV-57、INV-76）', () => {
  const STALL = [
    { type: 'stock_goods', params: { name: '烤腸', price: 10, kind: '消耗品' } },
    { type: 'stock_goods', params: { name: '糖葫蘆', price: 15, kind: '消耗品' } },
    { type: 'stock_goods', params: { name: '烤腸', price: 12 } },
    { type: 'stock_goods', params: { name: '手機殼', price: 39, kind: '其他' } },
    { type: 'stock_goods', params: { name: '鑰匙圈', price: 20 } },
  ]

  it('按鈕只在標籤符合、還沒有清單的地方出現', () => {
    const { s } = stage({ at: 'shopping_district' })
    expect(actions(s)).toContain('shop.open')
    s.state.locationId = 'university'
    expect(actions(s)).not.toContain('shop.open')
    s.state.locationId = 'fsic_b1'
    expect(actions(s)).not.toContain('shop.open')
  })

  it('按下去：鉤子叫正文寫商品；萃取記下（上限、同名）；之後按鈕消失、可以買', async () => {
    const { s, next, fake } = stage({ at: 'shopping_district' })
    next.narration = '攤位上擺著烤腸、糖葫蘆和手機殼。'.repeat(2)
    next.extraction = { commands: STALL }
    const r = await runAction(s, 'shop.open')
    expect((r.brief.hooks ?? []).join('\n')).toContain('寫出這裡賣的東西與價格')
    expect((r.brief.hooks ?? []).join('\n')).toContain('每樣只寫一個價格')
    expect(JSON.stringify(fake.calls.filter((c) => c.task === 'extraction').at(-1))).toContain('正文寫到的每樣商品送一個 stock_goods')
    expect(JSON.stringify(fake.calls.filter((c) => c.task === 'extraction').at(-1))).toContain('price 寫整數元')
    const shop = q(s, 'shop.get', 'place:shopping_district')
    expect(shop.goods.map((g: any) => g.name)).toEqual(['烤腸', '糖葫蘆', '手機殼'])
    expect(q(s, 'shop.here')).toEqual(['place:shopping_district'])
    expect(actions(s)).not.toContain('shop.open')
    expect(q(s, 'core.space.tags', 'shopping_district')).toContain('商店')
    next.extraction = {}
    const before = total(s)
    await buyButton(s, 'place:shopping_district', '糖葫蘆')
    expect(total(s)).toBe(before - 15)
  })

  it('只在開店的那一輪：之後萃取送的被拒絕', async () => {
    const { s, next } = stage({ at: 'shopping_district' })
    next.extraction = { commands: STALL.slice(0, 1) }
    await runAction(s, 'shop.open')
    next.extraction = { commands: [{ type: 'stock_goods', params: { name: '棉花糖', price: 8 } }] }
    await runTurn(s, '再看看')
    expect(q(s, 'shop.get', 'place:shopping_district').goods.map((g: any) => g.name)).toEqual(['烤腸'])
    expect(run(s, cmd('extraction', 'stock_goods', { name: '棉花糖', price: 8 })).rejected[0]).toContain('只在剛開始逛這家店的那一輪')
  })

  it('萃取漏了：清單是空的、按鈕還在、面板有提示，可以再開', async () => {
    const { s, next } = stage({ at: 'shopping_district' })
    await runAction(s, 'shop.open')
    expect(q(s, 'shop.get', 'place:shopping_district').goods).toEqual([])
    expect(actions(s)).toContain('shop.open')
    expect(JSON.stringify(panel(s, 'shop.here').sections)).toContain('還沒有記下商品')
    next.extraction = { commands: STALL.slice(0, 2) }
    await runAction(s, 'shop.open')
    expect(q(s, 'shop.get', 'place:shopping_district').goods.map((g: any) => g.name)).toEqual(['烤腸', '糖葫蘆'])
  })

  it('意圖解析、萃取送 open_shop 被拒絕；介面送的不看標籤；已經有清單或世界包的店時被拒絕', () => {
    const { s } = stage({ at: 'university' })
    expect(run(s, cmd('intent', 'open_shop', {})).rejected).toHaveLength(1)
    expect(run(s, cmd('extraction', 'open_shop', {})).rejected).toHaveLength(1)
    expect(run(s, cmd('ui', 'open_shop', {})).rejected).toEqual([])
    s.state.locationId = 'fsic_b1'
    expect(run(s, cmd('ui', 'open_shop', {})).rejected[0]).toContain('這裡已經有店了')
  })

  it('上層或下層有清單不擋，只提示（有清單＝世界包的實體店，或按鈕開的、有商品的）', async () => {
    const { s, next } = stage({ at: 'fsic' })
    const a = any(availableActions(s).find((x) => x.id === 'shop.open'))
    expect(a).toBeDefined()
    expect(a.hint).toContain('底下有 2 個地方有商品清單')
    next.extraction = { commands: [{ type: 'stock_goods', params: { name: '城市紀念磁貼', price: 35, kind: '其他' } }] }
    await runAction(s, 'shop.open')
    expect(q(s, 'shop.here')).toEqual(['place:fsic'])
    expect(q(s, 'shop.get', 'place:fsic')).toMatchObject({ name: '四季國際中心', online: false })
    s.state.locationId = 'fsic_hotel'
    const b = any(availableActions(s).find((x) => x.id === 'shop.open'))
    expect(b.hint).toContain('上層「四季國際中心」已有商品清單')
    expect(run(s, cmd('ui', 'open_shop', {})).rejected).toEqual([])
    // 沒有上下層清單的地方：沒有提示
    s.state.locationId = 'shopping_district'
    expect(any(availableActions(s).find((x) => x.id === 'shop.open')).hint).toBeUndefined()
  })
})

describe('shop 參數的店識別（M6-WB-01；INV-77、INV-78）', () => {
  it('shop 填地點 id（或名稱）＝那裡唯一的店：buy、haggle 都照常', () => {
    const { s } = stage({ at: 'fsic_1f' })
    const before = total(s)
    expect(run(s, cmd('intent', 'haggle', { shop: 'fsic_1f' })).rejected).toEqual([])
    expect(unitOf(s, 't_boutique', '名牌包')).toBe(10880)
    expect(run(s, cmd('intent', 'buy', { shop: 'fsic_1f', item: '真絲手帕' })).rejected).toEqual([])
    expect(total(s)).toBe(before - 170)
    const name = q(s, 'core.space.find', 'fsic_1f').name
    expect(run(s, cmd('intent', 'buy', { shop: name, item: '真絲手帕' })).rejected).toEqual([])
  })

  it('地點底下的店也算；那裡有好幾家店時要寫哪一家；沒有店的地點與不認得的名稱照舊被拒絕', () => {
    const { s } = stage({ at: 'fsic_1f' })
    // fsic（四季國際中心）底下有 B1 便利店與 1F 精品店：不能猜
    expect(run(s, cmd('intent', 'haggle', { shop: 'fsic' })).rejected[0]).toContain('好幾家')
    expect(run(s, cmd('intent', 'haggle', { shop: 'university' })).rejected[0]).toContain('沒有「university」這家店')
    expect(run(s, cmd('intent', 'haggle', { shop: '不存在的店' })).rejected[0]).toContain('沒有「不存在的店」這家店')
    // 不在那裡：地點對、人不在，照舊由在場檢查擋
    const b1 = stage({ at: 'fsic_b1' }).s
    expect(run(b1, cmd('intent', 'buy', { shop: 'fsic_1f', item: '真絲手帕' })).rejected[0]).toContain('要在')
  })

  it('按鈕開的清單：shop 填那個地點的 id 就是那份清單', () => {
    const { s } = stage({ at: 'shopping_district' })
    run(s, cmd('ui', 'open_shop', {}))
    expect(run(s, cmd('extraction', 'stock_goods', { name: '髮夾', price: 20, kind: '其他' })).rejected).toEqual([])
    expect(run(s, cmd('intent', 'haggle', { shop: 'shopping_district' })).rejected).toEqual([])
    expect(run(s, cmd('intent', 'buy', { shop: 'shopping_district', item: '髮夾' })).rejected).toEqual([])
  })

  it('這裡沒有登記的店（M8-WB-12）：意圖解析改叫它用 spend，網購才用 buy', async () => {
    const { s, fake } = stage({ at: 'fsic' })
    expect(q(s, 'shop.here')).toEqual([])
    await runTurn(s, '在櫃台買一條兩百八的面霜')
    const intent = fake.calls.filter((c) => c.task === 'intent').at(-1)!.user
    expect(intent).toContain('這裡沒有登記的店')
    expect(intent).toContain('→ spend')
    // AI-04：剛新建的地點、攤子也不送 buy、haggle
    expect(intent).toContain('不要在這裡用 buy。這一輪才新建的地點、沒有登記的攤子也一樣；玩家在這種地方殺價不送 haggle，成不成、多少錢交給正文寫。')
    expect(intent).toContain('網購才用 buy，shop 寫網路商店：測試網購〔t_net〕')
    expect(intent).not.toContain('玩家說要買這裡賣的東西')
    expect(intent).not.toContain('haggle（結果由遊戲判定）')
  })

  it('意圖解析的商店說明：帶店的 id，寫明實體店不寫 shop、網購才寫；正文的片段不帶 id', async () => {
    const { s, fake } = stage({ at: 'fsic_1f' })
    await runTurn(s, '這個包多少錢？')
    const intent = JSON.stringify(fake.calls.filter((c) => c.task === 'intent').at(-1))
    expect(intent).toContain('測試精品店〔t_boutique〕')
    expect(intent).toContain('實體店不寫 shop')
    expect(intent).toContain('網購才寫 shop')
    expect(intent).toContain('測試網購〔t_net〕')
    const narration = fake.calls.filter((c) => c.task === 'narration').at(-1)!.user
    expect(narration).toContain('這裡的店：測試精品店')
    expect(narration).not.toContain('〔t_boutique〕')
  })
})

describe('已經結算的購買不讓萃取重記（M6-WB-06）', () => {
  const HEAD = '這一輪的購買遊戲已經記好，下面這幾筆不要再送 create_item、spend：'
  const TAIL = '正文裡另外又花的別的錢、拿到的別的東西照常記。'
  // 物品「已經記好的不要再記」只寫在規則裡一處（ADR 0068）
  const RECORDED_RULE = '判定摘要列著已經記好的事，正文再寫到、回頭提到，不要再記一次'
  const prompts = (fake: ReturnType<typeof stage>['fake'], task: string) => {
    const c = fake.calls.filter((x) => x.task === task).at(-1)!
    return JSON.stringify(c)
  }

  it('打字買：那一輪萃取點名買了什麼、花了多少；正文與意圖解析沒有；下一輪沒有購買就沒有這段', async () => {
    const { s, fake, next } = stage()
    next.intent = [{ type: 'buy', params: { item: '礦泉水', quantity: 2 } }]
    await runTurn(s, '買兩瓶水')
    const ex = fake.calls.filter((c) => c.task === 'extraction').at(-1)!.user
    const all = prompts(fake, 'extraction')
    expect(all).toContain(HEAD)
    expect(all).toMatch(/- 在測試便利店買了礦泉水×2（[^）]*6[^）]*）：錢已扣，東西已經給主角/)
    expect(all).toContain(`正文寫到剛買的東西當場吃掉、喝掉時只送 use_item。${TAIL}`)
    expect(all).toContain(RECORDED_RULE)
    // economy 那一句拿掉了：已經記好的事由判定摘要列、重複的由程式擋（ADR 0068）
    expect(all).not.toContain('判定摘要裡已經寫了的花費與收入')
    expect(ex).toContain('新物品：礦泉水')
    expect(prompts(fake, 'narration')).not.toContain(HEAD)
    expect(prompts(fake, 'intent')).not.toContain(HEAD)
    await runTurn(s, '在店裡逛一圈')
    expect(prompts(fake, 'extraction')).not.toContain(HEAD)
    // 通則一直都在
    expect(prompts(fake, 'extraction')).toContain(RECORDED_RULE)
    expect(prompts(fake, 'extraction')).not.toContain('判定摘要裡已經寫了的花費與收入')
    expect(prompts(fake, 'narration')).not.toContain(HEAD)
  })

  it('一輪買好幾樣逐筆列出；下一次購買只列那一輪的', async () => {
    const { s, fake, next } = stage()
    next.intent = [
      { type: 'buy', params: { item: '礦泉水' } },
      { type: 'buy', params: { item: '便利店飯糰' } },
    ]
    await runTurn(s, '買水跟飯糰')
    expect(prompts(fake, 'extraction')).toContain('買了礦泉水×1')
    expect(prompts(fake, 'extraction')).toContain('買了便利店飯糰×1')
    next.intent = [{ type: 'buy', params: { item: '便利店飯糰' } }]
    await runTurn(s, '再買一個飯糰')
    expect(prompts(fake, 'extraction')).toContain('買了便利店飯糰×1')
    expect(prompts(fake, 'extraction')).not.toContain('買了礦泉水')
  })

  it('網購下單（介面按鈕）：寫錢已扣、東西還沒到', async () => {
    const { s, fake } = stage({ at: 'university' })
    await buyButton(s, 't_net', '印花洋裝')
    const all = prompts(fake, 'extraction')
    expect(all).toContain(HEAD)
    expect(all).toMatch(/- 在測試網購下單了印花洋裝×1（[^）]*399[^）]*）：錢已扣，東西還沒到（之後由遊戲送到）/)
    expect(all).not.toContain('東西已經給主角')
    expect(all).not.toContain('當場吃掉、喝掉時只送 use_item')
    expect(all).toContain(TAIL)
  })

  it('大額：出確認卡的那一輪沒有這段，回答確認、真的買了的那一輪才有', async () => {
    const { s, fake, next } = stage({ at: 'fsic_1f' })
    next.intent = [{ type: 'buy', params: { item: '名牌包' }, ask: true }]
    await runTurn(s, '這個包好像不錯，買了吧？')
    expect(s.state.pending).toHaveLength(1)
    expect(prompts(fake, 'extraction')).not.toContain(HEAD)
    await runTurn(s, '', { commands: [answerCommand(s.state.pending[0]!.id, 'confirm')] })
    expect(prompts(fake, 'extraction')).toContain(HEAD)
    expect(prompts(fake, 'extraction')).toContain('買了名牌包×1')
  })

  it('被拒絕的購買沒有這段', async () => {
    const { s, fake, next } = stage({ money: 5 })
    next.intent = [{ type: 'buy', params: { item: '便利店飯糰' } }]
    const r = await runTurn(s, '買個飯糰')
    expect(r.rejected).toHaveLength(1)
    expect(prompts(fake, 'extraction')).not.toContain(HEAD)
  })

  it('意圖解析看得到「清單上沒有的東西不送物品指令」；正文與萃取沒有（M6-WB-07）', async () => {
    const { s, fake } = stage()
    await runTurn(s, '把空瓶丟進垃圾桶')
    const RULE = '「隨身與這裡的物品」上沒有的雜物（喝完的空瓶、垃圾、店裡的擺設）不要送物品指令（use_item、move_item、discard_item）'
    expect(prompts(fake, 'intent')).toContain(RULE)
    // 吃、用、送禮照舊送指令，主角沒有那樣東西時由遊戲擋下（05 §3.2：正文不得寫成吃了、送成了）
    expect(prompts(fake, 'intent')).toContain('玩家說要吃、要用或要送人的東西照舊送 use_item、give_item（同一句話裡剛買、剛拿到的也是；沒有就由遊戲擋下）')
    expect(prompts(fake, 'extraction')).not.toContain(RULE)
    expect(prompts(fake, 'narration')).not.toContain(RULE)
  })

  it('在店裡時（M6-WB-08）意圖解析看得到「buy 已經包含付錢與拿到東西」；正文與萃取沒有', async () => {
    const { s, fake } = stage({ at: 'fsic_1f' })
    await runTurn(s, '這個名牌包我要了，刷卡結帳')
    const RULE = 'buy 已經包含付錢（刷卡、微信都算）與拿到東西：同一筆不要再送 create_item、spend。'
    expect(prompts(fake, 'intent')).toContain(RULE)
    expect(prompts(fake, 'narration')).not.toContain(RULE)
    expect(prompts(fake, 'extraction')).not.toContain(RULE)
  })
})

describe('指令說明不叫萃取重記（M6-WB-06）', () => {
  it('create_item、spend 的說明不再各寫一句不要再送（規則裡寫一次；ADR 0068）；已結算那段寫明收下、提著是同一筆', async () => {
    const { s, next, fake } = stage({ at: 'fsic_1f' })
    next.intent = [{ type: 'buy', params: { item: '名牌包' } }]
    await runTurn(s, '這個名牌包我要了')
    const p = JSON.stringify(fake.calls.filter((x) => x.task === 'extraction').at(-1))
    expect(p).toContain('判定摘要列著已經記好的事')
    expect(p).not.toContain('判定摘要已經寫「花了……」的不要再送')
    expect(p).toContain('正文寫的付錢、包裝、遞過來、收下、提著，都是同一筆。')
  })
})

describe('議價（05 §6.4；INV-78）', () => {
  it('機率 1：打折、買的時候照折扣扣錢；冷卻；過期恢復原價', async () => {
    const { s, next } = stage({ at: 'fsic_1f' })
    next.intent = [{ type: 'haggle', params: {} }]
    const r = await runTurn(s, '老闆，我是熟客，便宜一點吧')
    expect(r.rejected).toEqual([])
    expect(r.brief.facts.join('\n')).toContain('85 折')
    expect(unitOf(s, 't_boutique', '名牌包')).toBe(10880)
    expect(JSON.stringify(panel(s, 'shop.here').sections)).toContain('85 折')
    const before = total(s)
    run(s, cmd('ui', 'buy', { shop: 't_boutique', item: '名牌包' }))
    expect(total(s)).toBe(before - 10880)
    expect(run(s, cmd('intent', 'haggle', {})).rejected[0]).toContain('剛議過價')
    waitSys(s, 24 * 60)
    expect(unitOf(s, 't_boutique', '名牌包')).toBe(12800)
    expect(run(s, cmd('intent', 'haggle', {})).rejected).toEqual([])
  })

  it('議價有效時：prompt 的價格寫折後價與原價，不另寫幾折；正文提示不要再打折（M6-WB-04）', async () => {
    const { s, fake, next } = stage({ at: 'fsic_1f' })
    const last = (task: string) => fake.calls.filter((c) => c.task === task).at(-1)!.user
    const PLAIN_NOTE = '價格照「這裡的店」；折扣只照判定摘要寫，不要自己給折扣。'
    // 沒有議價：文字不變
    await runTurn(s, '這個包多少錢？')
    expect(last('narration')).toMatch(/——名牌包 [^（\n]*12,800（小羊皮的手提包）、真絲手帕/)
    expect(last('narration')).toContain(PLAIN_NOTE)
    expect(last('narration')).not.toContain('原價')
    expect(last('narration')).not.toContain('不要再打折')
    next.intent = [{ type: 'haggle', params: {} }]
    await runTurn(s, '便宜一點吧')
    const narration = last('narration')
    expect(narration).toMatch(/名牌包 [^（\n]*10,880[^（\n]*（原價 [^）\n]*12,800[^）\n]*，已含折扣）/)
    expect(narration).toMatch(/真絲手帕 [^（\n]*170[^（\n]*（原價 [^）\n]*200[^）\n]*，已含折扣）/)
    expect(narration).toContain('測試精品店的議價有效到')
    expect(narration).not.toContain('測試精品店打 ')
    expect(narration).toContain(`${PLAIN_NOTE}價格已含議價折扣，不要再打折。`)
    // 意圖解析是下一輪才看得到折後價
    await runTurn(s, '那我再看看')
    expect(last('intent')).toContain('已含折扣')
    expect(last('intent')).not.toContain('測試精品店打 ')
    // 過期後回到原本的寫法
    waitSys(s, 24 * 60)
    await runTurn(s, '現在多少？')
    expect(last('narration')).not.toContain('原價')
    expect(last('narration')).not.toContain('不要再打折')
  })

  it('倍率不低於下限', () => {
    const { s } = stage({ at: 'fsic_1f', shop: { ...SHOP, haggle: { chance: 1, multiplier: 0.5, min: 0.7 } } })
    run(s, cmd('intent', 'haggle', {}))
    expect(unitOf(s, 't_boutique', '真絲手帕')).toBe(140)
  })

  it('機率 0：失敗、店主好感 −2、冷卻', () => {
    const { s } = stage({ at: 'fsic_1f', shop: { ...SHOP, haggle: { chance: 0 } } })
    const r = run(s, cmd('intent', 'haggle', {}))
    expect(r.rejected).toEqual([])
    expect(r.facts.join('\n')).toContain('不肯降價')
    expect(q(s, 'relations.get', KEN).affinity).toBe(-2)
    expect(unitOf(s, 't_boutique', '名牌包')).toBe(12800)
    expect(run(s, cmd('intent', 'haggle', {})).rejected[0]).toContain('剛議過價')
  })

  it('萃取、介面、網路商店、不在那裡 → 被拒絕', () => {
    const { s } = stage({ at: 'fsic_1f' })
    expect(run(s, cmd('extraction', 'haggle', {})).rejected).toHaveLength(1)
    expect(run(s, cmd('ui', 'haggle', {})).rejected).toHaveLength(1)
    expect(run(s, cmd('intent', 'haggle', { shop: 't_net' })).rejected[0]).toContain('網路商店不能議價')
    s.state.locationId = 'university'
    expect(run(s, cmd('intent', 'haggle', { shop: 't_boutique' })).rejected[0]).toContain('要在')
    expect(evs(s, 'price_haggled')).toHaveLength(0)
  })
})

describe('存讀檔與重播', () => {
  it('商店的狀態存讀檔一致；每個分支都能重播', async () => {
    const { s, next } = stage({ at: 'shopping_district' })
    next.extraction = { commands: [{ type: 'stock_goods', params: { name: '烤腸', price: 10 } }] }
    await runAction(s, 'shop.open')
    next.extraction = {}
    await buyButton(s, 't_net', '補光燈')
    await buyButton(s, 'place:shopping_district', '烤腸')
    waitSys(s, 25 * 60)
    const loaded = saveAndLoad(s)
    expect(loaded.state.modules.shop).toEqual(s.state.modules.shop)
    eachBranchReplays(s)
  })
})
