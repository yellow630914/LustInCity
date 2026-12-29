// 服裝庫（05 章 §6.6）：資料、看一眼店面、開店時的參考款式、記商品時補欄位、網購每週上架。

import { describe, expect, it } from 'vitest'
import clothing from '../src/worlds/lustincity/data/clothing.json'
import { nameKey } from '../src/kernel'
import { economyModule } from '../src/modules/common/economy'
import { hoursModule } from '../src/modules/common/hours'
import { inventoryModule } from '../src/modules/common/inventory'
import { shopModule } from '../src/modules/common/shop'
import { searchCatalog } from '../src/modules/common/shop/catalog'
import { dataOf as shopData } from '../src/modules/common/shop/data'
import { wardrobeModule } from '../src/modules/common/wardrobe'
import { lookFrom, parseCatalog } from '../src/modules/common/shop/catalog'
import { dataOf, resolveSlots } from '../src/modules/common/wardrobe/data'
import { runAction } from '../src/pipeline/actions'
import { runInstant } from '../src/pipeline/changes'
import { runCrowd } from '../src/pipeline/crowd'
import { availablePanels, runStaged } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { rejudgeTurn } from '../src/pipeline/turn'
import { runTurn } from '../src/pipeline/turn'
import { loadWorld } from '../src/world/load'
import { lustincity } from '../src/worlds'
import { eachBranchReplays, saveAndLoad, testSession, fullPacks } from './helpers'

const any = (x: unknown) => x as any
const catalog = any(clothing).modules.shop.catalog
const PLACE = 'shopping_district'

function stage(o: { crowd?: string | (() => string); extraction?: unknown; seed?: number; bare?: boolean } = {}) {
  const world = structuredClone(any(loadWorld(fullPacks() as any).world))
  world.start = { ...world.start, locationId: PLACE, time: 14 * 60, modules: { ...world.start.modules, economy: { ...world.start.modules.economy, accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 100000 }], expenses: [] } } }
  if (o.bare) delete world.modules.shop.catalog
  const { session: s, fake } = testSession(
    { intent: () => '{"commands":[]}', narration: () => '她沿著貨架慢慢看過去，衣架一排排掛得很整齊。'.repeat(2), extraction: () => JSON.stringify((typeof o.extraction === 'function' ? o.extraction() : o.extraction) ?? {}), crowd: typeof o.crowd === 'function' ? o.crowd : (o.crowd ?? '{"styles":["goth","punk"],"tier":"stall"}') },
    [economyModule, inventoryModule, hoursModule, wardrobeModule, shopModule] as any,
    { world: () => world, ...(o.seed ? { seed: o.seed } : {}) },
  )
  return { s, fake }
}
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const count = (fake: any, task: string) => fake.calls.filter((c: any) => c.task === task).length
const narration = (fake: any) => fake.calls.filter((c: any) => c.task === 'narration').at(-1).user as string
/** 正文提示裡列出的款式 */
const offered = (text: string) => catalog.items.filter((i: any) => text.includes(`${i.name} ¥`))

describe('資料', () => {
  it('整個世界沒有資料問題；每種風格至少 8 款；名稱不和物品目錄、店裡的商品撞名', () => {
    const { s } = stage()
    expect(s.kernel.dataProblems(s.world)).toEqual([])
    for (const st of catalog.styles) expect(catalog.items.filter((i: any) => i.styles.includes(st.id)).length, st.name).toBeGreaterThanOrEqual(8)
    const taken = new Set([...any(s.world).modules.inventory.items.flatMap((d: any) => [d.name, ...(d.aliases ?? [])]), ...Object.values<any>(any(s.world).modules.shop.shops).flatMap((x) => x.goods.map((g: any) => g.name))].map(nameKey))
    for (const i of catalog.items) expect(taken.has(nameKey(i.name)), i.name).toBe(false)
  })

  it('部位是衣櫃認得的；風格詞都是物品目錄用過的', () => {
    const { s } = stage()
    const slots = new Set(any(s.world).modules.wardrobe.slots.map((x: any) => x.id))
    const words = new Set(any(s.world).modules.inventory.items.flatMap((d: any) => d.components?.wearable?.style ?? []))
    for (const x of ['優雅', '精緻']) words.add(x) // 精品店的商品用過
    for (const i of catalog.items) expect(slots.has(i.wear), i.name).toBe(true)
    for (const st of catalog.styles) for (const t of st.tags) expect(words.has(t), `${st.name}：${t}`).toBe(true)
  })

  it('整個庫的比例大約是日常一半、特殊與情趣各四分之一', () => {
    const share = (k: string) => catalog.items.filter((i: any) => catalog.styles.find((x: any) => x.id === i.styles[0]).kind === k).length / catalog.items.length
    expect(share('日常')).toBeCloseTo(0.5, 1)
    expect(share('特殊')).toBeCloseTo(0.25, 1)
    expect(share('情趣')).toBeCloseTo(0.25, 1)
  })

  it('可愛系的內衣褲三個大類都有，上下成套；搜尋「貓貓內衣」找得到', () => {
    const kindOf = (i: any) => catalog.styles.find((x: any) => x.id === i.styles[0]).kind
    const cats = catalog.items.filter((i: any) => i.name.includes('貓') && i.wear.startsWith('underwear_'))
    for (const k of ['日常', '特殊', '情趣']) expect(new Set(cats.filter((i: any) => kindOf(i) === k).map((i: any) => i.wear)).size, k).toBe(2)
    const { catalog: c } = shopData(stage().s.world)
    const found = searchCatalog(c!, undefined, '貓貓內衣', () => '內衣', 5, () => 0).map((g) => g.name)
    expect(found[0]).toContain('貓貓')
  })

  it('壞資料會回報', () => {
    const { s } = stage()
    const w = structuredClone(any(s.world))
    Object.assign(w.modules.shop.catalog, { rotate: { shop_cvs: { count: 3, tier: 'fast' }, shop_online: { count: 3, tier: 'x' } }, items: [{ name: '甲', styles: ['nope'], price: 0 }] })
    const text = JSON.stringify(s.kernel.dataProblems(w))
    for (const part of ['shop_cvs」不是網路商店', 'tier「x」', '「甲」的 price', '「甲」沒有 wear', '風格「nope」']) expect(text).toContain(part)
  })
})

describe('在這裡購物', () => {
  it('先看一眼店面，再把那種風格的款式與檔次的價格給正文', async () => {
    const { s, fake } = stage()
    await runAction(s, 'shop.open')
    const look = fake.calls.find((c: any) => c.task === 'crowd') as any
    expect(look.user).toContain('商圈')
    expect(look.user).toContain('goth（哥德暗黑）')
    const text = narration(fake)
    expect(text).toContain('哥德暗黑')
    const got = offered(text)
    expect(got.length).toBeGreaterThanOrEqual(10)
    expect(got.length).toBeLessThanOrEqual(15)
    for (const i of got) {
      expect(i.styles.some((x: string) => x === 'goth' || x === 'punk'), i.name).toBe(true)
      const price = Number(new RegExp(`${i.name} ¥([\\d,]+)`).exec(text)![1]!.replace(',', ''))
      expect(price / (i.price * 0.4), i.name).toBeGreaterThan(0.8)
      expect(price / (i.price * 0.4), i.name).toBeLessThan(1.2)
    }
    eachBranchReplays(s)
    expect(q(saveAndLoad(s), 'shop.get', `place:${PLACE}`)).toEqual(q(s, 'shop.get', `place:${PLACE}`))
  })

  it('看過的地方不再看；重新判定也不再呼叫', async () => {
    const { s, fake } = stage()
    await runAction(s, 'shop.open')
    await rejudgeTurn(s)
    await runAction(s, 'shop.open')
    expect(count(fake, 'crowd')).toBe(1)
    expect(offered(narration(fake)).length).toBeGreaterThan(0)
  })

  it('精品照倍率算價錢；不賣衣服的地方沒有款式', async () => {
    const a = stage({ crowd: '{"styles":["oldmoney"],"tier":"luxury"}' })
    await runAction(a.s, 'shop.open')
    expect(narration(a.fake)).toContain('精品的價位')
    for (const i of offered(narration(a.fake))) expect(Number(new RegExp(`${i.name} ¥([\\d,]+)`).exec(narration(a.fake))![1]!.replace(',', '')) / i.price, i.name).toBeGreaterThan(7)
    const b = stage({ crowd: '{"styles":[],"tier":"fast"}' })
    await runAction(b.s, 'shop.open')
    expect(offered(narration(b.fake))).toEqual([])
    expect(narration(b.fake)).toContain('這一段寫出這裡賣的東西與價格')
  })

  it('AI 拒寫、亂寫、不認得的風格：照樣開店；下次再看一次', async () => {
    for (const crowd of ['我不能協助。', '{"styles":["不存在"]}', '{"tier":3}']) {
      const { s, fake } = stage({ crowd })
      await runAction(s, 'shop.open')
      expect(s.state.turn, crowd).toBe(1)
      await runAction(s, 'shop.open')
      expect(count(fake, 'crowd'), crowd).toBe(2)
    }
  })

  it('先寫「賣哪一類」：選了專賣的類別就只用那種風格；綜合照 styles（AI-97）', async () => {
    const { s, fake } = stage({ crowd: '{"sells":"內衣","styles":["korean","minimal"],"tier":"fast"}' })
    await runAction(s, 'shop.open')
    const look = fake.calls.find((c: any) => c.task === 'crowd') as any
    expect(look.user.indexOf('"sells"')).toBeGreaterThan(-1)
    expect(look.user.indexOf('"sells"')).toBeLessThan(look.user.indexOf('"styles"'))
    for (const part of ['內衣', '情趣', '泳裝', '睡衣', '運動', '扮裝', '禮服婚紗', '旗袍漢服', '鞋包飾品', '綜合服飾', '不賣穿戴的東西']) expect(look.user).toContain(part)
    const got = offered(narration(fake))
    expect(got.length).toBeGreaterThan(0)
    for (const i of got) expect(i.styles, i.name).toContain('lingerie')
    const c = parseCatalog(catalog)!
    const styles = (raw: object) => lookFrom(c, { tier: 'fast', ...raw })?.styles
    expect(styles({ sells: '情趣', styles: ['erotic', 'lingerie'] })).toEqual(['erotic'])
    // 類別認得時，styles 寫了什麼不認得的字都照樣用那一類
    expect(styles({ sells: '內衣', styles: ['不存在'] })).toEqual(['lingerie'])
    for (const sells of ['綜合服飾', '鞋包飾品', '精品', '制服', 'lingerie', '', 3, undefined]) expect(styles({ sells, styles: ['punk', 'street'] }), String(sells)).toEqual(['punk', 'street'])
    // 選了不賣、或 styles 是空的，都是不賣衣服
    expect(styles({ sells: '不賣穿戴的東西', styles: ['cottage', 'korean'] })).toEqual([])
    expect(styles({ sells: '內衣', styles: [] })).toEqual([])
  })

  it('服裝庫沒有分類別時，不問也不看 sells', async () => {
    const world = structuredClone(catalog)
    for (const x of world.styles) delete x.only
    const c = parseCatalog(world)!
    expect(lookFrom(c, { sells: '內衣', styles: ['punk'], tier: 'fast' })?.styles).toEqual(['punk'])
  })

  it('沒有服裝庫的世界：不呼叫，照舊', async () => {
    const { s, fake } = stage({ bare: true })
    await runAction(s, 'shop.open')
    expect(count(fake, 'crowd')).toBe(0)
    expect(s.state.turn).toBe(1)
  })
})

describe('網購的搜尋', () => {
  const shop = 'shop_online'
  const find = (s: Session, query: string) => runInstant(s, { type: 'shop_search', params: { shop, query } })
  const more = (s: Session, query: string) => runCrowd(s, 'shop.search', { shop, query })
  const found = (s: Session) => any(s.state.modules.shop).searches[shop].goods as any[]
  const line = (name: string, x = {}) => JSON.stringify({ search_wearable: true, name, price: 188, wear: '洋裝', style: ['優雅'], exposure: 12, formality: 40, description: '朱紅色緞面，立領盤扣。', ...x })

  it('先從庫裡抽符合的：顏色、款式、部位都找得到；同樣的字再搜一次換一批；不花一輪', () => {
    const { s, fake } = stage()
    const seen = new Set<string>()
    for (const [query, ok] of [['旗袍', /旗袍/], ['黑色的裙子', /裙/], ['耳飾', /耳/], ['情趣 黑色', /./]] as const) {
      expect(find(s, query)).toEqual({ ok: true })
      expect(found(s).length, query).toBeGreaterThan(0)
      expect(found(s).length, query).toBeLessThanOrEqual(12)
      expect(found(s)[0].name + found(s)[0].description, query).toMatch(ok)
    }
    find(s, '紅色 旗袍')
    expect(found(s).slice(0, 5).every((g) => (g.name + g.description).includes('旗袍'))).toBe(true)
    expect(found(s).some((g) => g.wear === 'legwear')).toBe(false)
    for (let i = 0; i < 4; i++) { find(s, '黑色'); found(s).forEach((g) => seen.add(g.name)) }
    expect(seen.size).toBeGreaterThan(12)
    find(s, 'qqqq')
    expect(found(s)).toEqual([])
    expect(find(s, '  ').ok).toBe(false)
    expect([s.state.turn, fake.calls.length]).toEqual([0, 0])
  })

  it('AI 補的接在後面：不合格與重複的不收；下單買得到，部位與暴露度都在；存讀檔、重播一致', async () => {
    const { s, fake } = stage({ crowd: [line('朱紅緞面旗袍'), line('朱紅緞面旗袍'), line('沒有部位', { wear: '' }), line('沒有價錢', { price: '貴' })].join('\n') })
    find(s, '紅色 旗袍')
    const n = found(s).length
    expect((await more(s, '紅色 旗袍')).source).toBe('ai')
    expect(found(s).length).toBe(n + 1)
    const asked = fake.calls.find((c: any) => c.task === 'crowd') as any
    expect(asked.user).toContain('搜尋：紅色 旗袍')
    expect(asked.user).toContain('頸飾')
    await runStaged(s, '', [{ label: '下單', command: { type: 'buy', params: { shop, item: '朱紅緞面旗袍' } } }])
    expect(any(s.state.modules.shop).orders[0].goods).toMatchObject({ name: '朱紅緞面旗袍', wear: '洋裝', exposure: 12, price: 188 })
    expect(found(saveAndLoad(s))).toEqual(found(s))
    eachBranchReplays(s)
    find(s, '泳裝')
    expect(found(s).some((g) => g.name === '朱紅緞面旗袍')).toBe(false)
    // 換了搜尋之後才寫好的不收
    expect(runInstant(s, { type: 'shop_found', params: { shop, query: '紅色 旗袍', items: [JSON.parse(line('遲來的'))] } }).ok).toBe(false)
  })

  it('每一行先寫搜的是不是穿戴用的：不是的不收、也不當成失敗；沒寫的不收（AI-100）', async () => {
    const bed = [line('純棉床單', { search_wearable: false }), line('緞面床包', { search_wearable: false })].join('\n')
    for (const crowd of [bed, '{"search_wearable":false}']) {
      const { s, fake } = stage({ crowd })
      find(s, '床單')
      const r = await more(s, '床單')
      expect([r.source, r.reason], crowd).toEqual(['ai', undefined])
      expect(found(s), crowd).toEqual([])
      const asked = fake.calls.find((c: any) => c.task === 'crowd') as any
      expect(asked.user.indexOf('"search_wearable"')).toBeLessThan(asked.user.indexOf('"name"'))
      eachBranchReplays(s)
    }
    const { s } = stage({ crowd: [line('沒寫的', { search_wearable: undefined }), line('寫成字的', { search_wearable: '否' }), line('朱紅緞面旗袍')].join('\n') })
    find(s, '紅色 旗袍')
    const n = found(s).length
    await more(s, '紅色 旗袍')
    expect(found(s).slice(n).map((g) => g.name)).toEqual(['朱紅緞面旗袍'])
  })

  it('店裡固定的商品名稱對得到就先列出來，不必靠 AI（AI-100）', async () => {
    const { s, fake } = stage()
    for (const [query, first] of [['耳機', '耳機'], ['保溫杯', '保溫杯'], ['藍牙耳機', '耳機'], ['紅色 高跟鞋', '高跟鞋'], ['洋裝', '連身洋裝']] as const) {
      find(s, query)
      expect(found(s)[0]?.name, query).toBe(first)
      expect(found(s).length, query).toBeLessThanOrEqual(12)
      expect(new Set(found(s).map((g) => g.name)).size, query).toBe(found(s).length)
    }
    for (const [query, not] of [['手機殼', '手機支架'], ['紅色 旗袍', '高跟鞋'], ['黑色', '運動鞋']] as const) {
      find(s, query)
      expect(found(s).map((g) => g.name), query).not.toContain(not)
    }
    expect(fake.calls.length).toBe(0)
    find(s, '耳機')
    const price = found(s)[0].price
    const panel = () => any(availablePanels(s)).find((p: any) => p.id === 'shop.online')
    expect(panel().sections.find((x: any) => x.id === `${shop}:search`).rows.map((r: any) => r.id)).toContain('g:耳機')
    // 固定清單照舊
    expect(panel().sections.find((x: any) => x.id === shop).rows.map((r: any) => r.id)).toContain('g:耳機')
    await runStaged(s, '', [{ label: '下單', command: { type: 'buy', params: { shop, item: '耳機' } } }])
    expect(any(s.state.modules.shop).orders[0].goods).toMatchObject({ name: '耳機', price })
    eachBranchReplays(s)
  })

  it('固定商品裡的非衣物對得到時，不再請 AI 補（AI-100）', async () => {
    const { s, fake } = stage({ crowd: line('朱紅緞面旗袍') })
    for (const query of ['耳機', '保溫杯', '紅色 耳機', '麥克風', '遙控跳蛋']) {
      find(s, query)
      expect(await more(s, query), query).toMatchObject({ source: 'none', items: [] })
    }
    expect(count(fake, 'crowd')).toBe(0)
    // 衣物的固定商品、只是名字裡有那個東西的搜尋：照樣問
    for (const query of ['高跟鞋', '高', '耳機造型耳環']) {
      find(s, query)
      expect((await more(s, query)).source, query).toBe('ai')
    }
    expect(count(fake, 'crowd')).toBe(3)
  })

  it('AI 拒寫：庫裡抽到的還在，理由照原文', async () => {
    const { s } = stage({ crowd: '我不能協助這個。' })
    find(s, '泳裝')
    const before = found(s)
    expect(await more(s, '泳裝')).toMatchObject({ source: 'none', reason: '我不能協助這個。' })
    expect(found(s)).toEqual(before)
  })
})

describe('顏色或細節', () => {
  const shop = 'shop_online'
  const items = (s: Session) => any(s.state.modules.inventory).items as any[]
  const buyIt = (s: Session, item: string, detail?: string) => runStaged(s, '', [{ label: '下單', command: { type: 'buy', params: { shop, item, ...(detail ? { detail } : {}) } } }])

  it('每一款有 2–4 個不重複的預設', () => {
    for (const i of catalog.items) {
      expect(i.variants.length, i.name).toBeGreaterThanOrEqual(2)
      expect(new Set(i.variants).size, i.name).toBe(i.variants.length)
      expect(i.variants.length, i.name).toBeLessThanOrEqual(4)
    }
  })

  it('下單先問顏色或細節：有預設可點、可以自己寫；沒寫用第一個；付不起照樣灰掉', async () => {
    const { s } = stage()
    runInstant(s, { type: 'shop_search', params: { shop, query: '旗袍' } })
    const [a, b] = any(s.state.modules.shop).searches[shop].goods
    const row = () => any(availablePanels(s)).find((p: any) => p.id === 'shop.online').sections.flatMap((x: any) => x.rows).find((r: any) => r.id === `g:${a.name}`)!
    expect(row().buttons[0].ask).toMatchObject({ param: 'detail', optional: true, options: a.variants })
    await buyIt(s, a.name, '墨綠滾金邊，領口繡字')
    await buyIt(s, b.name)
    const orders = any(s.state.modules.shop).orders
    expect(orders.map((o: any) => o.goods.detail)).toEqual(['墨綠滾金邊，領口繡字', b.variants[0]])
    for (const acc of any(s.state.modules.economy).accounts) acc.balance = 0
    expect(row().buttons[0].disabled).toEqual(expect.any(String))
  })

  it('搜尋顏色時，有那個顏色的排前面、也是第一個預設', () => {
    const { s } = stage()
    runInstant(s, { type: 'shop_search', params: { shop, query: '紅色 旗袍' } })
    const g = any(s.state.modules.shop).searches[shop].goods
    expect(g[0].name + g[0].description).toContain('旗袍')
    expect(g[0].variants[0]).toContain('紅')
  })

  it('AI 記新物品時可以寫；玩家可以改、清空；重播一致', async () => {
    const { s } = stage({ extraction: { commands: [{ type: 'create_item', params: { name: '細肩帶短裙', kind: '衣物', wear: '洋裝', detail: '霧藍，裙襬有墨漬' } }] } })
    await runStaged(s, '收下裙子', [])
    const it0 = items(s).find((i) => i.name === '細肩帶短裙')
    expect(it0?.detail).toBe('霧藍，裙襬有墨漬')
    expect(runInstant(s, { type: 'set_item_detail', params: { item: it0.id, detail: '酒紅' } })).toEqual({ ok: true })
    expect(items(s).find((i) => i.id === it0.id).detail).toBe('酒紅')
    expect(JSON.stringify(availablePanels(s))).toContain('酒紅')
    runInstant(s, { type: 'set_item_detail', params: { item: it0.id, detail: '' } })
    expect(items(s).find((i) => i.id === it0.id)).not.toHaveProperty('detail')
    eachBranchReplays(s)
  })
})

describe('記商品', () => {
  it('庫裡的款式補上部位、風格、暴露度與正式度；買了穿得上', async () => {
    const goods = [{ name: '黑色短版皮衣', price: 210, kind: '衣物' }, { name: '手染圍巾', price: 60, kind: '衣物', wear: '頸飾' }, { name: '烤魷魚', price: 15, kind: '消耗品' }]
    const { s } = stage({ extraction: { commands: goods.map((params) => ({ type: 'stock_goods', params })) } })
    await runAction(s, 'shop.open')
    const list = q(s, 'shop.get', `place:${PLACE}`).goods
    expect(list.map((g: any) => g.name)).toEqual(goods.map((g) => g.name))
    expect(list[0]).toMatchObject({ price: 210, wear: 'outerwear', exposure: -3, formality: 30, style: ['龐克油漬', '休閒', '性感'] })
    expect(list[1]).not.toHaveProperty('exposure')
    expect(list[2]).not.toHaveProperty('wear')
    await runStaged(s, '', [{ label: '買', command: { type: 'buy', params: { item: '黑色短版皮衣' } } }])
    const item = q(s, 'inventory.items').find((x: any) => x.name === '黑色短版皮衣')
    expect(q(s, 'inventory.components', item.id).wearable).toMatchObject({ slot: 'outerwear', exposure: -3, formality: 30 })
    await runStaged(s, '', [{ label: '穿', command: { type: 'equip', params: { item: item.id } } }])
    expect(any(s.state.modules.wardrobe).worn.some((w: any) => w.item === item.id)).toBe(true)
  })

  it('意圖解析看得到這裡每一款有哪些顏色，正文那份沒有（AI-107）', async () => {
    const { s, fake } = stage({ extraction: { commands: [{ type: 'stock_goods', params: { name: '復古印花襯衫', price: 129, kind: '衣物', variants: ['黑色', '豹紋'] } }, { type: 'stock_goods', params: { name: '烤魷魚', price: 15, kind: '消耗品' } }] } })
    await runAction(s, 'shop.open')
    await runTurn(s, '豹紋的那件我要了')
    const said = (task: string) => JSON.stringify(fake.calls.filter((c: any) => c.task === task).at(-1))
    expect(said('intent')).toMatch(/復古印花襯衫 ¥129[^、]*（黑色／豹紋）/)
    expect(said('intent')).not.toContain('烤魷魚 ¥15（')
    expect(said('narration')).not.toContain('（黑色／豹紋）')
  })
})

describe('飾品與穿環', () => {
  /** 正文裡拿到 all 這些衣物（萃取只記一次），再依序穿上 names */
  async function dress(names: string[], more: string[] = []) {
    let given = false
    const wearOf = (n: string) => catalog.items.find((x: any) => x.name === n)?.wear ?? '上衣'
    const r = stage({
      extraction: () => {
        if (given) return {}
        given = true
        return { commands: [...names, ...more].map((n) => ({ type: 'create_item', params: { name: n, kind: '衣物', wear: wearOf(n) } })) }
      },
    })
    await runAction(r.s, 'shop.open')
    const id = (n: string) => q(r.s, 'inventory.items').find((x: any) => x.name === n).id as string
    const put = (n: string) => runStaged(r.s, '', [{ label: '戴上', command: { type: 'equip', params: { item: id(n) } } }])
    for (const n of names) await put(n)
    const worn = () => q(r.s, 'wardrobe.worn').map((w: any) => q(r.s, 'inventory.item', w.item).name) as string[]
    return { ...r, id, worn, put }
  }

  it('項鍊和項圈、兩枚戒指可以一起戴；換上衣還是只留一件；重播與存讀檔一致', async () => {
    const list = ['珍珠短項鍊', '鉚釘項圈', '圖章戒指', '笑臉戒指組', '素色長袖T恤', '圓領羊毛長洋裝']
    const { s, worn } = await dress(list)
    expect(worn()).toEqual(expect.arrayContaining(list.filter((n) => n !== '素色長袖T恤')))
    expect(worn()).not.toContain('素色長袖T恤')
    eachBranchReplays(s)
    expect(q(saveAndLoad(s), 'wardrobe.worn')).toEqual(q(s, 'wardrobe.worn'))
  })

  it('乳環、臍環被衣服遮住；短版上衣露出臍環', async () => {
    const { s, worn, put } = await dress(['素面鈦鋼乳環', '水鑽垂墜臍環', '碎鑽鼻釘', '素色長袖T恤'], ['白色短版上衣'])
    let a = q(s, 'wardrobe.appearance')
    expect(a.hidden).toContain('素面鈦鋼乳環')
    expect(a.hidden).toContain('水鑽垂墜臍環')
    expect(a.outfit).toContain('碎鑽鼻釘')
    await put('白色短版上衣')
    a = q(s, 'wardrobe.appearance')
    expect(a.outfit).toContain('水鑽垂墜臍環')
    expect(a.hidden).toContain('素面鈦鋼乳環')
    expect(worn()).toContain('素面鈦鋼乳環')
  })

  it('露腰的款式都看得到臍環；貞操籠和私處環可以一起戴，旁人看不到', async () => {
    const { s, worn, put } = await dress(['單顆鋯石臍環', '圓珠私處環', '素面鋼製貞操籠', '高腰煙管褲'], ['短版露腰長袖T恤'])
    await put('短版露腰長袖T恤')
    const a = q(s, 'wardrobe.appearance')
    expect(a.outfit).toContain('單顆鋯石臍環')
    expect(a.hidden).toContain('素面鋼製貞操籠')
    expect(worn()).toEqual(expect.arrayContaining(['圓珠私處環', '素面鋼製貞操籠']))
  })

  it('依部位脫：那裡的每一件；換上套裝：多戴的拿下', async () => {
    const { s, worn, put } = await dress(['珍珠短項鍊', '圖章戒指'], ['鉚釘項圈'])
    await runStaged(s, '', [{ label: '記', command: { type: 'save_outfit_preset', params: { name: '簡單' } } }])
    await put('鉚釘項圈')
    expect(worn()).toEqual(expect.arrayContaining(['珍珠短項鍊', '鉚釘項圈']))
    await runStaged(s, '', [{ label: '換', command: { type: 'equip_outfit', params: { preset: '簡單' } } }])
    expect(worn()).toContain('珍珠短項鍊')
    expect(worn()).not.toContain('鉚釘項圈')
    await put('鉚釘項圈')
    await runStaged(s, '', [{ label: '脫', command: { type: 'unequip', params: { slot: '頸飾' } } }])
    expect(worn()).not.toContain('珍珠短項鍊')
    expect(worn()).not.toContain('鉚釘項圈')
    expect(worn()).toContain('圖章戒指')
    eachBranchReplays(s)
  })

  it('穿環的各種叫法都對得到部位，不會跑到耳飾或手飾', () => {
    const { s } = stage()
    const data = dataOf(s.world)
    for (const [w, slot] of [['乳環', 'piercing_nipple'], ['鼻環', 'piercing_face'], ['舌環', 'piercing_face'], ['臍環', 'piercing_navel'], ['肚臍', 'piercing_navel'], ['私處環', 'piercing_intimate'], ['私處穿環', 'piercing_intimate'], ['私處飾品', 'piercing_intimate'], ['貞操籠', 'piercing_intimate'], ['耳環', 'accessory_ear'], ['手環', 'accessory_hand'], ['頸環', 'accessory_neck'], ['腿環', 'accessory_ankle']]) expect(resolveSlots(data, w), w).toEqual([slot])
  })
})

describe('網購每週上架', () => {
  const fresh = (s: Session) => any(availablePanels(s).find((p) => p.id === 'shop.online'))?.sections.find((x: any) => x.id === 'shop_online:fresh')?.rows.map((r: any) => r.label) as string[]
  it('24 款、部位有變化；同一週不變，下一週換一批，不同局不同；固定的商品照舊', () => {
    const { s } = stage()
    const first = fresh(s)
    expect(new Set(first).size).toBe(24)
    const kinds = first.map((n) => catalog.styles.find((x: any) => x.id === catalog.items.find((i: any) => i.name === n).styles[0]).kind)
    expect(['日常', '特殊', '情趣'].map((k) => kinds.filter((x) => x === k).length)).toEqual([12, 6, 6])
    expect(fresh(s)).toEqual(first)
    expect(fresh(saveAndLoad(s))).toEqual(first)
    expect(new Set(first.map((n) => catalog.items.find((i: any) => i.name === n).wear)).size).toBeGreaterThanOrEqual(8)
    s.state.time += 7 * 24 * 60
    expect(fresh(s)).not.toEqual(first)
    expect(fresh(stage({ seed: 99 }).s)).not.toEqual(first)
    expect(q(s, 'shop.get', 'shop_online').goods.map((g: any) => g.name)).toContain('連身洋裝')
  })

  it('下單後跨週照樣送到，部位與暴露度都在', async () => {
    const { s } = stage()
    const name = fresh(s)[0]!
    await runStaged(s, '', [{ label: '下單', command: { type: 'buy', params: { shop: 'shop_online', item: name } } }])
    expect(any(s.state.modules.shop).orders[0].goods).toMatchObject({ name, wear: catalog.items.find((i: any) => i.name === name).wear })
    eachBranchReplays(s)
  })
})
