// M6-stage-data 的驗收測試（dev/work/M6-stage-data.md；05 章 §6；04 章 §6.5；11 章 §2、§5；附錄 C 階段 7；世界書 v2 條目 27；
// M6-overview 決定 D5、D6、D8、D10、D12）。魔都迷途的店與商品、營業時段、購物的標籤、手機的開局資料、分頁。
// phone、shop 兩個模組在 M6-wiring 之前還沒登錄，這裡自己加進來（已登錄時去重）。
// 工單完成前會失敗（資料與模組還不存在）；型別上用 any 存取，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../../src/kernel/types'
import { nameKey } from '../../src/kernel'
// @ts-ignore 工單完成前還不存在
import { phoneModule } from '../../src/modules/common/phone'
// @ts-ignore 工單完成前還不存在
import { shopModule } from '../../src/modules/common/shop'
import { availableActions } from '../../src/pipeline/actions'
import { availablePanels } from '../../src/pipeline/panels'
import { moduleCtx, type Session } from '../../src/pipeline/session'
import { lustincity } from '../../src/worlds/lustincity'
import { dataPath, readJson, testSession } from '../helpers'

const any = (x: unknown) => x as any
const raw = () => readJson(dataPath('base.json'))
const mod = (name: string) => any(raw().modules?.[name] ?? {})
const loc = (id: string) => any(raw().locations.find((l: any) => l.id === id))
const NEW_IDS = ['phone', 'shop']
const CHILDREN: Record<string, string> = { fsic_b1_market: 'fsic_b1', fsic_b1_cvs: 'fsic_b1', fsic_b1_drugstore: 'fsic_b1', fsic_1f_boutique: 'fsic_1f' }
const SHOPS: Record<string, string> = { shop_market: 'fsic_b1_market', shop_cvs: 'fsic_b1_cvs', shop_drugstore: 'fsic_b1_drugstore', shop_boutique: 'fsic_1f_boutique' }
const REAL_PLATFORMS = ['淘寶', '天貓', '京東', '拼多多', '唯品會', '得物', '抖音', '小紅書', '閒魚', '淘宝', '天猫', '京东', '唯品会', '抖音商城', '小红书', '闲鱼']

function stageSession(): Session {
  const all = [...lustincity.modules, phoneModule, shopModule] as GameModule[]
  const modules = all.filter((m, i) => all.findIndex((x) => x.id === m.id) === i)
  return testSession({}, modules).session
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
/** 某一天（第 0 天）的時刻（分鐘） */
const at = (h: number) => h * 60

describe('兩個模組的資料檢查', () => {
  it('checkData 沒有問題', () => {
    const s = stageSession()
    expect(s.kernel.dataProblems(s.world).filter((p) => NEW_IDS.includes(p.module))).toEqual([])
    expect(s.kernel.dataProblems(s.world)).toEqual([])
  })
})

describe('地點與營業時段（04 §3；世界書條目 27）', () => {
  it('B1 的三個下層與 1F 精品店：上層、層、互連、標籤', () => {
    const r = raw()
    for (const [id, parent] of Object.entries(CHILDREN)) {
      const l = loc(id)
      expect(l, id).toBeDefined()
      expect(l.parentId, id).toBe(parent)
      expect(l.level, id).toBe(parent === 'fsic_b1' ? -1 : 1)
      expect(l.tags, id).toContain('商店')
      expect(l.name.length, id).toBeGreaterThan(0)
      expect(l.description.length, id).toBeGreaterThan(0)
      const down = (l.links ?? []).find((x: any) => x.to === parent)
      const up = r.locations.find((x: any) => x.id === parent).links.find((x: any) => x.to === id)
      expect(down, `${id} → ${parent}`).toBeDefined()
      expect(up, `${parent} → ${id}`).toBeDefined()
      expect(down.minutes).toBeGreaterThanOrEqual(1)
      expect(down.minutes).toBeLessThanOrEqual(3)
    }
  })

  it('營業時段：便利店一直開；超市、藥妝店、精品店凌晨沒開、早上 10 點開著', () => {
    const s = stageSession()
    const places = mod('hours').places
    expect(places.fsic_b1_cvs?.open).toBeUndefined()
    expect(places.fsic_b1_market?.open).toEqual(['morning', 'day', 'evening'])
    expect(places.fsic_b1_drugstore?.open).toEqual(['day', 'evening'])
    expect(places.fsic_1f_boutique?.open).toEqual(['day', 'evening'])
    expect(q(s, 'hours.isOpen', 'fsic_b1_cvs', at(3))).toBe(true)
    for (const id of ['fsic_b1_market', 'fsic_b1_drugstore', 'fsic_1f_boutique']) {
      expect(q(s, 'hours.isOpen', id, at(3)), id).toBe(false)
      expect(q(s, 'hours.isOpen', id, at(10)), id).toBe(true)
    }
  })

  it('購物的標籤：openTags、B1 與商圈', () => {
    expect(mod('shop').openTags).toEqual(expect.arrayContaining(['商店', '商圈']))
    expect(loc('fsic_b1').tags).toContain('商店')
    expect(loc('shopping_district').tags).toContain('商圈')
  })
})

describe('店與商品（05 §6；決定 D9、D12）', () => {
  it('四家實體店的地點與商品；便利店的飯糰 ¥8；精品店有 ¥3000 以上的商品', () => {
    const shops = mod('shop').shops
    for (const [id, place] of Object.entries(SHOPS)) {
      expect(shops?.[id]?.location, id).toBe(place)
      expect(shops[id].name.length, id).toBeGreaterThan(0)
      expect(shops[id].goods.length, id).toBeGreaterThanOrEqual(5)
      expect(shops[id].owner, id).toBeUndefined()
    }
    expect(shops.shop_cvs.goods.find((g: any) => g.name === '便利店飯糰')).toMatchObject({ price: 8 })
    expect(shops.shop_boutique.goods.some((g: any) => g.price >= 3000)).toBe(true)
    expect(shops.shop_boutique.goods.every((g: any) => g.price >= 300)).toBe(true)
  })

  it('網購平台：沒有地點、送達 24 小時、至少 10 樣、名稱是架空的', () => {
    const online = mod('shop').shops?.shop_online
    expect(online).toBeDefined()
    expect(online.location).toBeUndefined()
    expect(online.deliveryHours).toBe(24)
    expect(online.goods.length).toBeGreaterThanOrEqual(10)
    for (const real of REAL_PLATFORMS) expect(online.name, real).not.toContain(real)
    expect(mod('shop').delivery?.pickup).toBeUndefined()
  })

  it('對到目錄的商品，價格和目錄一樣（I9）', () => {
    const catalog = mod('inventory').items as { name: string; aliases?: string[]; price?: number }[]
    const byName = new Map<string, number | undefined>()
    for (const d of catalog) for (const n of [d.name, ...(d.aliases ?? [])]) byName.set(nameKey(n), d.price)
    let matched = 0
    for (const [id, shop] of Object.entries<any>(mod('shop').shops)) {
      for (const g of shop.goods) {
        const k = nameKey(g.name)
        if (!byName.has(k)) continue
        matched++
        expect(g.price, `${id}：${g.name}`).toBe(byName.get(k))
      }
    }
    expect(matched).toBeGreaterThanOrEqual(5)
  })

  it('沒有真實地名', () => {
    const text = JSON.stringify({ shop: mod('shop'), phone: mod('phone'), locations: Object.keys(CHILDREN).map(loc) })
    expect(text).not.toContain('上海')
  })
})

describe('手機（11 §2、§5；決定 D5、D6）', () => {
  it('開局聯絡人只有周以寧；主動傳訊息的參數；周以寧的理由', () => {
    expect(raw().start.modules.phone).toEqual({ contacts: ['roommate_zhou'] })
    const p = mod('phone')
    expect(p.proactive).toMatchObject({ perDay: 0.5, minAffinity: 10, hours: [9, 23] })
    expect(p.proactive.reasons.length).toBeGreaterThanOrEqual(3)
    expect(p.people?.roommate_zhou?.reasons?.length).toBeGreaterThanOrEqual(3)
  })

  it('網購放進手機分頁', () => {
    expect(raw().tabs?.assign?.['shop.online']).toBe('phone')
    const s = stageSession()
    expect(availablePanels(s).find((p) => p.id === 'shop.online')?.tab).toBe('phone')
    expect(any(s.kernel.tabs(s.world).find((t) => t.id === 'phone'))).toMatchObject({ layout: 'apps' })
  })
})

describe('遊戲裡', () => {
  it('在便利店：這裡的店是便利店；在 B1：有「在這裡購物」，提示底下有 3 個地方有商品清單', () => {
    const s = stageSession()
    s.state.locationId = 'fsic_b1_cvs'
    expect(q(s, 'shop.here')).toEqual(['shop_cvs'])
    s.state.locationId = 'fsic_b1'
    const a = any(availableActions(s).find((x) => x.id === 'shop.open'))
    expect(a).toBeDefined()
    expect(a.hint).toContain('底下有 3 個地方有商品清單')
  })
})
