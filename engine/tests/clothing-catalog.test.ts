// 服裝庫（05 章 §6.6）：資料、看一眼店面、開店時的參考款式、記商品時補欄位、網購每週上架。

import { describe, expect, it } from 'vitest'
import clothing from '../src/worlds/lustincity/data/clothing.json'
import { nameKey } from '../src/kernel'
import { economyModule } from '../src/modules/common/economy'
import { hoursModule } from '../src/modules/common/hours'
import { inventoryModule } from '../src/modules/common/inventory'
import { shopModule } from '../src/modules/common/shop'
import { wardrobeModule } from '../src/modules/common/wardrobe'
import { dataOf, resolveSlots } from '../src/modules/common/wardrobe/data'
import { runAction } from '../src/pipeline/actions'
import { availablePanels, runStaged } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { rejudgeTurn } from '../src/pipeline/turn'
import { loadWorld } from '../src/world/load'
import { lustincity } from '../src/worlds'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const catalog = any(clothing).modules.shop.catalog
const PLACE = 'shopping_district'

function stage(o: { crowd?: string | (() => string); extraction?: unknown; seed?: number; bare?: boolean } = {}) {
  const world = structuredClone(any(loadWorld(lustincity.packs as any).world))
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

  it('沒有服裝庫的世界：不呼叫，照舊', async () => {
    const { s, fake } = stage({ bare: true })
    await runAction(s, 'shop.open')
    expect(count(fake, 'crowd')).toBe(0)
    expect(s.state.turn).toBe(1)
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
    for (const [w, slot] of [['乳環', 'piercing_nipple'], ['鼻環', 'piercing_face'], ['舌環', 'piercing_face'], ['臍環', 'piercing_navel'], ['肚臍', 'piercing_navel'], ['私處環', 'piercing_intimate'], ['耳環', 'accessory_ear'], ['手環', 'accessory_hand'], ['頸環', 'accessory_neck'], ['腿環', 'accessory_ankle']]) expect(resolveSlots(data, w), w).toEqual([slot])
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
