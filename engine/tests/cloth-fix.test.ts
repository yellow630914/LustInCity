// 服裝庫真 AI 找到的引擎錯誤：AI-99（記成「其他」的服裝穿戴不上）、AI-101（寫的送達時間和實際送達不一樣）。

import { describe, expect, it } from 'vitest'
import clothing from '../src/worlds/lustincity/data/clothing.json'
import { economyModule } from '../src/modules/common/economy'
import { inventoryModule } from '../src/modules/common/inventory'
import { shopModule } from '../src/modules/common/shop'
import { enrich } from '../src/modules/common/shop/catalog'
import { resolveCommands } from '../src/pipeline/resolve'
import { runStaged } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import type { World } from '../src/world/types'
import { saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const catalog = any(clothing).modules.shop.catalog

describe('AI-99 記成「其他」的服裝照服裝庫補部位', () => {
  it('名稱對得上的（整個名稱，或前面加形容）當衣物補上部位', () => {
    for (const name of ['珍珠短項鍊', '黑色多層珍珠項鍊', '大圈圈耳環（銀色）', '大圈圈耳環一對']) {
      expect(enrich(catalog, { name, price: 90, kind: '其他' }), name).toMatchObject({ name, kind: '衣物', wear: expect.any(String) })
    }
  })

  it('只是名字裡有服裝的別的東西、和庫裡沒有的，照舊是其他', () => {
    for (const name of ['珍珠短項鍊收納盒', '大圈圈耳環清潔布', '補光燈']) expect(enrich(catalog, { name, price: 20, kind: '其他' }), name).toEqual({ name, price: 20, kind: '其他' })
  })

  it('消耗品不動', () => {
    expect(enrich(catalog, { name: '珍珠短項鍊', price: 20, kind: '消耗品' })).toEqual({ name: '珍珠短項鍊', price: 20, kind: '消耗品' })
  })
})

const SHOP = { shops: { t_net: { name: '測試網購', goods: [{ name: '金鏈腰帶', price: 89, kind: '其他' }], deliveryHours: 24 } }, delivery: {} }

function stage(time: number) {
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.modules = { ...x.modules, shop: SHOP }
    x.start = { ...x.start, time, modules: { ...x.start.modules, economy: { ...x.start.modules.economy, accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 10000 }], expenses: [] } } }
    return x
  }
  return testSession({ intent: '{"commands":[]}', narration: '她照著話做了。', extraction: '{}' }, [economyModule, inventoryModule, shopModule] as any, { world }).session
}
let n = 0
const wait = (s: Session, minutes: number) => resolveCommands(s, [any({ id: `w${++n}`, type: 'wait', params: { minutes }, source: 'system', tier: 2 })], { ambient: false })
const q = (s: Session, name: string) => any(moduleCtx(s)).query(name)
const arrived = (s: Session) => (q(s, 'inventory.items') as any[]).filter((i) => i.name === '金鏈腰帶').length
const buy = (s: Session) => runStaged(s, '', [{ label: '下單', command: { type: 'buy', params: { shop: 't_net', item: '金鏈腰帶' } } }])

describe('AI-101 寫幾點送到就幾點送到', () => {
  it('09:10 下單：隔天 09:09 還沒到，09:10 就到；只送一件', async () => {
    const s = stage(9 * 60 + 10)
    await buy(s)
    const [order] = q(s, 'shop.orders')
    wait(s, order.due - s.state.time - 1)
    expect(arrived(s)).toBe(0)
    wait(s, 1)
    expect(arrived(s)).toBe(1)
    wait(s, 120)
    expect(arrived(s)).toBe(1)
    expect(q(s, 'shop.orders')).toEqual([])
  })

  it('舊存檔裡還在路上的訂單：時間一過寫的那一刻就送到', async () => {
    const s = stage(9 * 60 + 10)
    await buy(s)
    wait(s, q(s, 'shop.orders')[0].due - s.state.time - 5)
    const back = saveAndLoad(s)
    wait(back, 8)
    expect(arrived(back)).toBe(1)
  })
})
