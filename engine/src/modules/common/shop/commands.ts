// shop 的指令（工單 §3）：open_shop、stock_goods、buy、haggle。
// 付款與物品一律用後續指令（charge、create_item、add_container）；這裡不扣錢、不建物品。
// 限制靠提示詞，程式只做結構檢查；大額（總額 ≥ economy.majorAmount）是 buy 本身的確認（INV-77），玩家自己的話與介面直接執行。

import type { CommandHandler, ModuleContext, ValidationResult } from '../../../kernel'
import { cleanName, echo, nameKey, stableUnit } from '../../../kernel'
import { enrich, lookFrom, pickFor, namedGoods, searchCatalog, tierOf } from './catalog'
import { dataOf } from './data'
import {
  allShops,
  baseName,
  discountText,
  findGoods,
  findShop,
  hereShops,
  isOpenNow,
  listedFor,
  lookOf,
  money,
  ownGoods,
  placeName,
  portionIn,
  samePortion,
  stateOf,
  str,
  timeText,
  unitOf,
  type Found,
} from './logic'
import { DESC_MAX, DETAIL_MAX, GOODS_KINDS, NAME_MAX, PRICE_MAX, QUANTITY_MAX, QUERY_MAX, VARIANTS_MAX, type Goods, type GoodsKind, type Order, type ShopView } from './types'

const OK: ValidationResult = { ok: true }
const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })

// ---- open_shop（INV-57、INV-76） ----

/** 地點：id 或名稱；省略時是目前地點 */
function placeOf(ctx: ModuleContext, params: Record<string, unknown>): { id: string; name: string } | null {
  const ref = str(params.place)
  if (!ref) return { id: ctx.state.locationId, name: placeName(ctx, ctx.state.locationId) }
  const def = ctx.query<{ id: string; name: string }>('core.space.find', ref)
  return def ? { id: def.id, name: def.name } : null
}

const openShop: CommandHandler = {
  type: 'open_shop',
  tier: 1,
  label: '在這裡購物',
  description: '主角在一個地方逛店（玩家按「在這裡購物」；只有介面）',
  sources: ['ui'],
  params: { place: '地點 id 或名稱（省略：目前地點）' },
  // 不讀地點標籤、不看上下層（INV-56、INV-57）：標籤只決定按鈕出不出現
  validate(ctx, cmd) {
    const place = placeOf(ctx, cmd.params)
    if (!place) return reject(`沒有「${echo(cmd.params.place)}」這個地方`)
    if (hereShopsAt(ctx, place.id).some((s) => !s.opened)) return reject('這裡已經有店了')
    if ((stateOf(ctx).opened[place.id]?.goods.length ?? 0) > 0) return reject('這裡的商品清單已經有了')
    return OK
  },
  resolve(ctx, cmd, out) {
    const place = placeOf(ctx, cmd.params)!
    ctx.emit('shop_opened', { place: place.id, name: place.name })
    const player = `在${place.name}看看有什麼賣`
    out.facts.push(player)
    out.hooks.push({ ai: `主角在${place.name}逛：這一段寫出這裡賣的東西與價格（5–10 樣，照地點的描述與檔次；價格寫整數元，每樣只寫一個價格，不要列整條街）`, player })
    const line = catalogLine(ctx, place.id)
    if (line) out.hooks.push({ ai: line, player })
  },
}

/** 依這家店的風格與檔次挑一批款式給正文參考（05 §6.6）；沒有服裝庫、不賣衣服、還沒判斷過時沒有 */
function catalogLine(ctx: ModuleContext, place: string): string | null {
  const c = dataOf(ctx.world).catalog
  const look = lookOf(ctx, place)
  if (!c || !look?.styles.length) return null
  const picks = pickFor(c, look, ctx.rng)
  const tier = tierOf(c, look.tier)
  if (!picks.length || !tier) return null
  const names = c.styles.filter((s) => look.styles.includes(s.id)).map((s) => s.name)
  return [
    `這裡的衣服是「${names.join('、')}」這一路，${tier.name}的價位。可以參考的款式（挑幾樣合適的寫，名稱與價格照寫，顏色或細節從括號裡挑、也可以自己想；也可以寫清單以外的）：`,
    picks.map((g) => `${g.name} ${money(ctx, g.price)}（${[(g.description ?? '').replace(/。$/, ''), ...(g.variants?.length ? [`有${g.variants.join('、')}`] : [])].join('；')}）`).join('；') + '。',
  ].join('')
}

// ---- shop_look（在這裡購物之前看一眼的結果） ----

const shopLook: CommandHandler = {
  type: 'shop_look',
  tier: 1,
  description: '店面的風格判斷好了',
  sources: ['ui'],
  app: true,
  unlisted: true,
  params: { place: '地點 id', items: '判斷的那一則' },
  validate(ctx, cmd) {
    const c = dataOf(ctx.world).catalog
    return c && placeOf(ctx, cmd.params) && lookFrom(c, (cmd.params.items as unknown[] | undefined)?.[0]) ? OK : reject('沒有要記的')
  },
  resolve(ctx, cmd) {
    const place = placeOf(ctx, cmd.params)!
    ctx.emit('shop_looked', { place: place.id, look: lookFrom(dataOf(ctx.world).catalog!, (cmd.params.items as unknown[])[0]) })
  },
}

// ---- 網購的搜尋（05 §6.6）：先從庫裡抽，AI 再補幾款 ----

/** 一次從庫裡抽幾款 */
const SEARCH_COUNT = 12

const slotNames = (ctx: ModuleContext) => new Map((ctx.query<{ id: string; name: string }[]>('wardrobe.slots') ?? []).map((s) => [s.id, s.name]))

/** 搜尋的店與字：要是有服裝庫的網路商店 */
function searchOf(ctx: ModuleContext, params: Record<string, unknown>) {
  const shop = allShops(ctx).find((s) => s.online && s.id === str(params.shop))
  const query = cleanName(params.query, QUERY_MAX)
  return shop && query && dataOf(ctx.world).catalog?.rotate[shop.id] ? { shop, query } : null
}

const shopSearch: CommandHandler = {
  type: 'shop_search',
  tier: 1,
  description: '在網路商店搜尋衣物與飾品',
  sources: ['ui'],
  app: true,
  unlisted: true,
  params: { shop: '店 id', query: '找什麼' },
  validate: (ctx, cmd) => (searchOf(ctx, cmd.params) ? OK : reject('要寫找什麼')),
  resolve(ctx, cmd) {
    const { shop, query } = searchOf(ctx, cmd.params)!
    const { catalog } = dataOf(ctx.world)
    const names = slotNames(ctx)
    // 店裡固定的商品名稱對得到的先列，剩下的位置才從服裝庫抽
    const named = namedGoods(dataOf(ctx.world).shops[shop.id]?.goods ?? [], query).slice(0, SEARCH_COUNT)
    const more = searchCatalog(catalog!, catalog!.rotate[shop.id], query, (id) => names.get(id) ?? '', SEARCH_COUNT - named.length, (n) => stableUnit(ctx.state.seed, `${shop.id}:${ctx.state.nextSeq}:${n}`))
    const goods = [...named, ...more]
    ctx.emit('shop_searched', { shop: shop.id, query, goods })
  },
}

const shopFound: CommandHandler = {
  type: 'shop_found',
  tier: 1,
  description: '搜尋時多找到的款式寫好了',
  sources: ['ui'],
  app: true,
  unlisted: true,
  params: { shop: '店 id', query: '找什麼', items: '寫好的款式' },
  validate(ctx, cmd) {
    const s = searchOf(ctx, cmd.params)
    return s && s.shop.search?.query === s.query && Array.isArray(cmd.params.items) ? OK : reject('已經換成別的搜尋了')
  },
  resolve(ctx, cmd) {
    const { shop, query } = searchOf(ctx, cmd.params)!
    const seen = new Set([...shop.goods, ...shop.search!.goods].map((g) => nameKey(g.name)))
    const goods = (cmd.params.items as unknown[]).flatMap((raw) => {
      const g = foundGoods(raw)
      if (!g || seen.has(nameKey(g.name))) return []
      seen.add(nameKey(g.name))
      return [g]
    })
    if (goods.length) ctx.emit('search_added', { shop: shop.id, query, goods })
  },
}

/** AI 寫的一行 → 一款；沒有名稱、價格、部位的不收 */
export function foundGoods(raw: unknown): Goods | null {
  if (typeof raw !== 'object' || raw === null) return null
  const p = raw as Record<string, unknown>
  const g = goodsOf({ ...p, kind: '衣物' })
  if (!g?.wear) return null
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(100, Math.max(-100, v))) : undefined)
  const exposure = n(p.exposure)
  const formality = n(p.formality)
  return { ...g, ...(exposure !== undefined ? { exposure } : {}), ...(formality !== undefined ? { formality } : {}) }
}

const hereShopsAt = (ctx: ModuleContext, place: string): ShopView[] => allShops(ctx).filter((s) => s.location === place)

// ---- stock_goods ----

const parsePrice = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/[,，\s¥￥$元]/g, '')) : NaN
  const r = Math.round(n)
  return Number.isFinite(n) && r >= 1 ? Math.min(r, PRICE_MAX) : undefined
}

function goodsOf(params: Record<string, unknown>): Goods | null {
  const name = cleanName(params.name, NAME_MAX)
  const price = parsePrice(params.price)
  if (!name || price === undefined) return null
  const kind = GOODS_KINDS.find((k) => k === params.kind) as GoodsKind | undefined
  const description = cleanName(params.description, DESC_MAX)
  const wear = cleanName(params.wear, 20)
  const style = (Array.isArray(params.style) ? params.style : []).map((s) => cleanName(s, 20)).filter(Boolean)
  const variants = [...new Set((Array.isArray(params.variants) ? params.variants : []).map((s) => cleanName(s, DETAIL_MAX)).filter(Boolean))].slice(0, VARIANTS_MAX)
  return { name, price, ...(kind ? { kind } : {}), ...(description ? { description } : {}), ...(wear ? { wear } : {}), ...(style.length ? { style } : {}), ...(variants.length ? { variants } : {}), ...(kind === '情趣用品' ? { ...(str(params.use) ? { use: str(params.use) } : {}), ...(str(params.power) ? { power: str(params.power) } : {}) } : {}) }
}

const stockGoods: CommandHandler = {
  type: 'stock_goods',
  tier: 2,
  label: '商品',
  description: '主角剛開始逛一家店的那一輪，正文寫到的一樣商品與價格',
  sources: ['extraction'],
  // 用法由狀態片段 shop.stocking 說明（只在開店的那一輪出現），不列在平常的可用指令清單
  unlisted: true,
  params: { name: '商品名稱', price: '單價（元，正整數）', kind: '衣物／消耗品／情趣用品／其他', description: '一句描述', use: '情趣用品才寫：穿戴／手持／大件', power: '情趣用品才寫：有沒有開關（有／沒有）', wear: '衣物、穿戴的情趣用品才寫：穿在哪裡', style: '衣物的風格（清單）', variants: '衣物的顏色或細節，正文寫到的（清單）' },
  validate(ctx, cmd) {
    const here = ctx.state.locationId
    const open = stateOf(ctx).opened[here]
    if (!open || open.turn !== ctx.state.turn) return reject('只在剛開始逛這家店的那一輪記商品')
    if (!cleanName(cmd.params.name, NAME_MAX)) return reject('商品要有名稱')
    if (parsePrice(cmd.params.price) === undefined) return reject('價格要是正整數（元）')
    const g = goodsOf(cmd.params)!
    if (open.goods.some((x) => nameKey(x.name) === nameKey(g.name))) return reject(`已經有${g.name}`)
    const max = dataOf(ctx.world).maxGoods
    if (open.goods.length >= max) return reject(`商品已經記滿 ${max} 樣`)
    return OK
  },
  resolve(ctx, cmd) {
    const goods = goodsOf(cmd.params)
    const here = ctx.state.locationId
    if (goods) ctx.emit('goods_stocked', { place: here, goods: enrich(dataOf(ctx.world).catalog, goods, lookOf(ctx, here)) })
  },
}

// ---- buy（INV-77） ----

export interface BuyPlan {
  shop: ShopView
  goods: Goods
  quantity: number
  unit: number
  total: number
  /** 衣物的顏色或細節：玩家選的、寫的；沒寫時是第一個預設 */
  detail?: string
  /** 清單沒列、買了才記進清單 */
  unlisted?: true
}

/** 店（`shop` 參數，省略時找這裡賣它的店）＋商品＋數量＋總額；不檢查錢夠不夠 */
function shopFor(ctx: ModuleContext, params: Record<string, unknown>, item: string): Found<ShopView> {
  const ref = str(params.shop)
  if (ref) return findShop(ctx, ref)
  const here = hereShops(ctx)
  if (!here.length) return { ok: false, reason: '這裡沒有賣東西的店' }
  if (!item) return here.length === 1 ? { ok: true, value: here[0]! } : { ok: false, reason: '要寫哪一家店' }
  const hit = here.filter((s) => {
    const f = findGoods(s.goods, item)
    return f.goods || f.ambiguous
  })
  if (hit.length === 1) return { ok: true, value: hit[0]! }
  if (hit.length > 1) return { ok: false, reason: '要寫哪一家店' }
  if (here.length === 1 && parsePrice(params.price) !== undefined) return { ok: true, value: here[0]! }
  return { ok: false, reason: here.length === 1 ? `${here[0]!.name}沒有賣${echo(item)}` : `這裡沒有賣${echo(item)}的店` }
}

/**
 * 清單沒有的實體店商品：寫了估價（＝這種店通常會賣），或清單有同名、只是份量不同（sold）。
 * 別家有同名同份量的照那一家的價錢與說明，否則照寫的。網路商店、兩樣都沒有：沒有
 */
function unlisted(ctx: ModuleContext, shop: ShopView, name: string, portion: string, sold: boolean, params: Record<string, unknown>): Goods | null {
  if (!shop.location || (!sold && parsePrice(params.price) === undefined)) return null
  const known = allShops(ctx)
    .sort((a, b) => Number(a.online) - Number(b.online))
    .flatMap((s) => s.goods)
    .find((g) => nameKey(baseName(g.name)) === nameKey(baseName(name)) && (!portion || (!!g.description && samePortion(portion, g.description))))
  if (known) return { ...structuredClone(known), name: cleanName(name, NAME_MAX) }
  const guess = goodsOf({ ...params, name, ...(portion ? { description: portion } : {}) })
  return guess && enrich(dataOf(ctx.world).catalog, guess, lookOf(ctx, shop.location))
}

function planBuy(ctx: ModuleContext, params: Record<string, unknown>): Found<BuyPlan> {
  const item = str(params.item)
  if (!item) return { ok: false, reason: '要寫買哪一樣' }
  const s = shopFor(ctx, params, item)
  if (!s.ok) return s
  const shop = s.value
  const portion = cleanName(params.description, DESC_MAX) || portionIn(item)
  const g = listedFor(shop.goods, item, portion, parsePrice(params.price))
  if (g.ambiguous) return { ok: false, reason: `${shop.name}有好幾樣符合「${echo(item)}」：請寫完整的名稱` }
  const goods = g.goods ?? unlisted(ctx, shop, g.name ?? item, portion, !!g.name, params)
  if (!goods) return { ok: false, reason: `${shop.name}沒有賣${echo(g.name ?? item)}` }
  const raw = params.quantity
  const q = raw === undefined || raw === null || raw === '' ? 1 : Math.round(Number(raw))
  if (!Number.isFinite(q) || q < 1 || q > QUANTITY_MAX) return { ok: false, reason: `數量要是 1–${QUANTITY_MAX}` }
  const unit = unitOf(ctx, shop, goods)
  const detail = cleanName(params.detail, DETAIL_MAX) || goods.variants?.[0]
  return { ok: true, value: { shop, goods, quantity: q, unit, total: unit * q, ...(detail ? { detail } : {}), ...(g.goods ? {} : { unlisted: true as const }) } }
}

/** 實體店：主角要在那裡、而且營業中（網路商店不檢查） */
function presence(ctx: ModuleContext, shop: ShopView, what: string): ValidationResult {
  if (!shop.location) return OK
  if (ctx.state.locationId !== shop.location) return reject(`要在${placeName(ctx, shop.location)}才能${what}`)
  return isOpenNow(ctx, shop) ? OK : reject(`${shop.name}現在沒開`)
}

const label = (p: BuyPlan) => `${p.goods.name}${p.detail ? `（${p.detail}）` : ''}×${p.quantity}`

/** 確認卡上的購買要付多少、付給哪家店（貢獻點 heldMoney） */
export const heldPurchases = (ctx: ModuleContext, cards: { command: { type: string; params: Record<string, unknown> }; refused: boolean; event?: string }[]) =>
  cards.flatMap(({ command, refused, event }) => {
    const p = command.type === 'buy' ? planBuy(ctx, command.params) : null
    return p?.ok ? [{ amounts: [p.value.total], to: p.value.shop.name, what: p.value.goods.name, refused, event }] : []
  })

const buy: CommandHandler = {
  type: 'buy',
  tier: 1,
  label: '買',
  description: '主角在店裡買東西（實體店要在那裡；網路商店隨時，之後配送）。價格照店的標價，錢由遊戲扣',
  sources: ['ui', 'intent'],
  params: { shop: '店的 id 或名稱（網路商店一定要寫；實體店省略：這裡賣那樣商品的店；不要填地點 id）', item: '商品名稱（清單有的照清單寫，不另起名、不寫 price）', quantity: '數量（清單有的是幾份清單上的一份；省略：1）', price: '「這裡的店」沒列、這種店通常會賣才寫：一份的單價（元）', description: '寫了 price 才寫：一份是什麼（例：一箱二十四瓶）', kind: '寫 price 時：衣物／消耗品／情趣用品／其他', wear: '寫 price 的衣物：穿在哪裡', detail: '衣物的顏色或細節（玩家有說才寫，照玩家的話）', account: '哪個帳戶付（帳戶 id，見狀態區），必填：照玩家說的付法；沒說就挑合理、餘額夠的（網購用電子錢包）' },
  validate(ctx, cmd) {
    const p = planBuy(ctx, cmd.params)
    if (!p.ok) return reject(p.reason)
    const why = ctx.has('economy') ? ctx.query<string | null>('economy.canPay', p.value.total) : null
    return why ? reject(why) : OK
  },
  plausibility(ctx, cmd) {
    const p = planBuy(ctx, cmd.params)
    return p.ok ? presence(ctx, p.value.shop, '買') : OK
  },
  confirm(ctx, cmd) {
    const p = planBuy(ctx, cmd.params)
    const major = ctx.has('economy') ? ctx.query<number | null>('economy.majorAmount') : null
    if (!p.ok || major === null || major === undefined || p.value.total < major) return null
    const total = money(ctx, p.value.total)
    return { title: `買${p.value.goods.name}`, summary: `在${p.value.shop.name}買${label(p.value)}：${total}`, consequences: [`花 ${total}`] }
  },
  resolve(ctx, cmd, out) {
    const planned = planBuy(ctx, cmd.params)
    if (!planned.ok) return
    const { shop, goods, quantity, unit, total, detail } = planned.value
    const { account } = cmd.params
    // 按鈕開的清單加在地點上，世界包的店加在店上
    if (planned.value.unlisted) ctx.emit('goods_stocked', { ...(shop.opened ? { place: shop.location } : { shop: shop.id }), goods: { ...goods, extra: true } })
    ctx.dispatch('charge', { amount: total, what: label(planned.value), category: '購物', to: shop.name, ...(account ? { account } : {}) })
    ctx.emit('goods_bought', { shop: shop.name, name: goods.name, quantity, total, delivery: shop.online })
    if (!shop.online) {
      ctx.dispatch('create_item', itemParams({ ...goods, ...(detail ? { detail } : {}) }, quantity, unit, shop.name))
      out.facts.push(`在${shop.name}買了${label(planned.value)}（${money(ctx, total)}）`)
      return
    }
    const hours = shop.deliveryHours ?? dataOf(ctx.world).delivery.hours
    const order: Order = {
      id: `ord${ctx.state.nextSeq}`,
      shop: shop.id,
      goods: { ...structuredClone(goods), quantity, unit, ...(detail ? { detail } : {}) },
      total,
      at: ctx.state.time,
      due: ctx.state.time + hours * 60,
    }
    ctx.emit('order_placed', { order })
    out.facts.push(`在${shop.name}下單${label(planned.value)}（${money(ctx, total)}），預計${timeText(order.due)}送到`)
  },
}

/** create_item 的參數（有值的才放）；to 省略＝隨身 */
export function itemParams(goods: Goods & { detail?: string }, quantity: number, unit: number, from: string, to?: string): Record<string, unknown> {
  return {
    name: goods.name,
    ...(goods.kind ? { kind: goods.kind } : {}),
    ...(goods.description ? { description: goods.description } : {}),
    ...(goods.detail ? { detail: goods.detail } : {}),
    ...(goods.wear ? { wear: goods.wear } : {}),
    ...(goods.use ? { use: goods.use } : {}),
    ...(goods.power ? { power: goods.power } : {}),
    ...(goods.style?.length ? { style: [...goods.style] } : {}),
    ...(goods.exposure !== undefined ? { exposure: goods.exposure } : {}),
    ...(goods.formality !== undefined ? { formality: goods.formality } : {}),
    quantity,
    price: unit,
    from,
    ...(to ? { to } : {}),
    ...(goods.edited ? { edited: true } : {}),
  }
}

// ---- haggle（INV-78） ----

function haggleShop(ctx: ModuleContext, params: Record<string, unknown>): Found<ShopView> {
  const ref = str(params.shop)
  if (ref) return findShop(ctx, ref)
  const here = hereShops(ctx)
  if (!here.length) return { ok: false, reason: '這裡沒有賣東西的店' }
  return here.length === 1 ? { ok: true, value: here[0]! } : { ok: false, reason: '要寫哪一家店' }
}

const haggle: CommandHandler = {
  type: 'haggle',
  tier: 1,
  label: '議價',
  description: '玩家跟老闆殺價、說自己是熟客要便宜（成不成由遊戲判定；正文照判定寫，不要自己給折扣）',
  sources: ['intent'],
  judged: true,
  params: { shop: '店的 id 或名稱（實體店省略：這裡唯一的店；不要填地點 id）' },
  validate(ctx, cmd) {
    const s = haggleShop(ctx, cmd.params)
    if (!s.ok) return reject(s.reason)
    const shop = s.value
    if (shop.online) return reject('網路商店不能議價')
    const last = stateOf(ctx).deals[shop.id]
    const wait = dataOf(ctx.world).haggle.cooldownHours * 60
    if (last && last.at + wait > ctx.state.time) return reject(`${shop.name}剛議過價（${timeText(last.at + wait)}之後再試）`)
    return OK
  },
  plausibility(ctx, cmd) {
    const s = haggleShop(ctx, cmd.params)
    return s.ok ? presence(ctx, s.value, '議價') : OK
  },
  resolve(ctx, cmd, out) {
    const s = haggleShop(ctx, cmd.params)
    if (!s.ok) return
    const shop = s.value
    const h = dataOf(ctx.world).haggle
    const now = ctx.state.time
    const affinity = shop.owner && ctx.has('relations') ? (ctx.query<{ affinity?: number }>('relations.get', shop.owner)?.affinity ?? 0) : 0
    // 技能的加成（ADR 0053）：沒有 skills、不是 0–1 的數當 0
    const skill = ctx.query<unknown>('skills.bonus', 'haggle')
    const bonus = typeof skill === 'number' && skill > 0 && skill <= 1 ? skill : 0
    const p = Math.min(1, Math.max(0, h.chance + affinity / 200 + bonus))
    if (ctx.rng.chance(p)) {
      const multiplier = Math.max(h.min, h.multiplier)
      const until = now + h.cooldownHours * 60
      ctx.emit('price_haggled', { shop: shop.id, success: true, multiplier, until, at: now })
      out.facts.push(`${shop.name}答應打 ${discountText(multiplier)}（${timeText(until)}前有效）`)
      return
    }
    ctx.emit('price_haggled', { shop: shop.id, success: false, until: now, at: now })
    out.facts.push(`${shop.name}不肯降價`)
    if (shop.owner && h.failAffinity !== 0 && ctx.has('relations')) ctx.dispatch('adjust_relation', { npc: shop.owner, affinity: h.failAffinity, reason: '議價' })
  },
}

// ---- edit_goods（清單外的商品：玩家在面板改價、刪掉） ----

function ownOne(ctx: ModuleContext, params: Record<string, unknown>) {
  const shop = allShops(ctx).find((s) => s.id === str(params.shop))
  const goods = shop && ownGoods(ctx, shop).find((g) => g.name === str(params.name))
  return shop && goods ? { shop, goods } : null
}

const editGoods: CommandHandler = {
  type: 'edit_goods',
  tier: 1,
  label: '改商品',
  description: '改一樣清單外商品的價錢，或從清單拿掉（只有介面）',
  sources: ['ui'],
  instant: true,
  unlisted: true,
  params: { shop: '店 id', name: '商品名稱', price: '新的單價（元）', remove: 'true：拿掉' },
  validate(ctx, cmd) {
    if (!ownOne(ctx, cmd.params)) return reject('這一樣不能改')
    return cmd.params.remove === true || parsePrice(cmd.params.price) !== undefined ? OK : reject('價格要是正整數（元）')
  },
  resolve(ctx, cmd) {
    const { shop, goods } = ownOne(ctx, cmd.params)!
    const where = shop.opened ? { place: shop.location } : { shop: shop.id }
    ctx.emit('goods_removed', { ...where, name: goods.name })
    if (cmd.params.remove !== true) ctx.emit('goods_stocked', { ...where, goods: { ...goods, price: parsePrice(cmd.params.price)! } })
  },
}

export const shopCommands: CommandHandler[] = [openShop, shopLook, shopSearch, shopFound, stockGoods, buy, haggle, editGoods]
