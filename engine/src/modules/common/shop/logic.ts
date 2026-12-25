// shop 的共用邏輯：狀態與資料的讀取、店的識別、價格、時間與金額的寫法（唯讀；不改狀態）。

import type { Command, GameTime, ModuleContext } from '../../../kernel'
import { formatGameTime, MINUTES_PER_DAY, nameKey, stableUnit } from '../../../kernel'
import { rotation } from './catalog'
import { dataOf } from './data'
import { PLACE_PREFIX, SHOP_ID, type Goods, type ShopDef, type ShopLook, type ShopState, type ShopView } from './types'

export const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
export const copy = <T>(x: T): T => structuredClone(x)

export const emptyState = (): ShopState => ({ opened: {}, orders: [], deals: {} })
export const stateOf = (ctx: ModuleContext): ShopState => ctx.slice<ShopState>(SHOP_ID) ?? emptyState()
export const slice = (state: { modules: Record<string, unknown> }) => state.modules[SHOP_ID] as ShopState

// ---- 地點 ----

export const placeName = (ctx: ModuleContext, id: string) => ctx.query<{ name: string }>('core.space.find', id)?.name ?? id
export const within = (ctx: ModuleContext, id: string, area: string) => ctx.query<boolean>('core.space.within', id, area) === true

// ---- 金額、時間 ----

const commas = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
export const money = (ctx: ModuleContext, n: number): string => (ctx.has('economy') ? ctx.query<string>('economy.format', n) : undefined) ?? `${commas(n)} 元`

export const timeText = (t: GameTime) => formatGameTime(t)

/** 「N 折」的寫法：round(倍率 × 100)，個位是 0 時去掉（0.85 → 85 折、0.7 → 7 折） */
export function discountText(multiplier: number): string {
  let n = Math.round(multiplier * 100)
  if (n % 10 === 0) n /= 10
  return `${n} 折`
}

// ---- 店 ----

/** 判斷過的店面風格；還沒看過時沒有 */
export const lookOf = (ctx: ModuleContext, place: string): ShopLook | undefined => stateOf(ctx).looks?.[place]

/** 這一期上架的（網路商店的 rotate）：由存檔種子、店、第幾期決定，不存、不擲骰。算過的留著（世界不變，種子與期數相同就相同） */
const batches = new WeakMap<object, Map<string, Goods[]>>()
function freshGoods(ctx: ModuleContext, id: string, def: ShopDef): Goods[] {
  const { catalog } = dataOf(ctx.world)
  const rotate = def.location ? undefined : catalog?.rotate[id]
  if (!catalog || !rotate) return []
  const key = `${id}:${ctx.state.seed}:${Math.floor(ctx.state.time / (rotate.days * MINUTES_PER_DAY))}`
  let mine = batches.get(def)
  if (!mine || mine.size > 8) batches.set(def, (mine = new Map()))
  let goods = mine.get(key)
  if (!goods) mine.set(key, (goods = rotation(catalog, rotate, def.goods, (name) => stableUnit(ctx.state.seed, `${key}:${name}`))))
  return goods
}

/** 所有店：世界包的（依資料順序），加上按鈕開的清單（`place:<地點 id>`） */
export function allShops(ctx: ModuleContext): ShopView[] {
  const out: ShopView[] = Object.entries(dataOf(ctx.world).shops).map(([id, s]) => {
    const fresh = freshGoods(ctx, id, s)
    const found = s.location ? undefined : stateOf(ctx).searches?.[id]
    // 買到才記下的那幾樣，玩家後來在世界書畫面加了同名的（ADR 0072）：照清單的
    const listed = new Set(s.goods.map((g) => nameKey(g.name)))
    const added = (stateOf(ctx).added?.[id] ?? []).filter((g) => !listed.has(nameKey(g.name)))
    const shown = new Set([...s.goods, ...added, ...fresh].map((g) => nameKey(g.name)))
    const more = found?.goods.filter((g) => !shown.has(nameKey(g.name))) ?? []
    return {
      id,
      name: s.name,
      ...(s.location ? { location: s.location } : {}),
      online: !s.location,
      ...(s.owner ? { owner: s.owner } : {}),
      goods: added.length || fresh.length || more.length ? [...s.goods, ...added, ...fresh, ...more] : s.goods,
      ...(fresh.length ? { fresh } : {}),
      ...(found ? { search: found } : {}),
      ...(s.deliveryHours ? { deliveryHours: s.deliveryHours } : {}),
      opened: false,
    }
  })
  for (const [place, o] of Object.entries(stateOf(ctx).opened)) out.push({ id: PLACE_PREFIX + place, name: o.name, location: place, online: false, goods: o.goods, opened: true })
  return out
}

/** 清單外、玩家可以改價或拿掉的：世界包的店是買到才記下的那幾樣，按鈕開的清單整份 */
export const ownGoods = (ctx: ModuleContext, shop: ShopView): Goods[] => (shop.opened ? shop.goods : (stateOf(ctx).added?.[shop.id] ?? []))

export const shopById = (ctx: ModuleContext, id: string): ShopView | undefined => allShops(ctx).find((s) => s.id === id)

/** 這裡的店：世界包的實體店 location 等於目前地點的，加上按鈕開的（依資料順序，按鈕開的在後） */
export const hereShops = (ctx: ModuleContext): ShopView[] => allShops(ctx).filter((s) => s.location === ctx.state.locationId)
export const onlineShops = (ctx: ModuleContext): ShopView[] => allShops(ctx).filter((s) => s.online)

/** 有商品清單的地方：世界包的實體店的 location，加上按鈕開的、有商品的地點 */
export function listPlaces(ctx: ModuleContext): string[] {
  const out: string[] = []
  for (const s of allShops(ctx)) if (s.location && (!s.opened || s.goods.length) && !out.includes(s.location)) out.push(s.location)
  return out
}

/** 那個地點的店名（世界包的店用店名；按鈕開的用清單的名稱） */
export const listName = (ctx: ModuleContext, place: string): string => allShops(ctx).find((s) => s.location === place)?.name ?? placeName(ctx, place)

// ---- 找店、找商品 ----

export type Found<T> = { ok: true; value: T } | { ok: false; reason: string }

/** 地點（id、名稱或別名）上的店：那個地點本身的實體店優先，沒有就取它底下的；回傳 null 表示沒有這個地點或那裡沒有店 */
function shopsAtPlace(ctx: ModuleContext, ref: string): ShopView[] | null {
  const place = ctx.query<{ id: string }>('core.space.find', ref)
  if (!place) return null
  const inside = allShops(ctx).filter((s) => s.location && within(ctx, s.location, place.id))
  const exact = inside.filter((s) => s.location === place.id)
  const hit = exact.length ? exact : inside
  return hit.length ? hit : null
}

/**
 * 找店：店 id → 地點（id、名稱、別名；含它底下的地點）＝那裡的店 → 這裡的店的名稱 → 網路商店的名稱；恰好一家才算。
 * 意圖解析常把地點 id 填進 shop（M6-WB-01）：那就是「那裡唯一的店」。
 */
export function findShop(ctx: ModuleContext, ref: string): Found<ShopView> {
  const all = allShops(ctx)
  const byId = all.find((s) => s.id === ref)
  if (byId) return { ok: true, value: byId }
  const atPlace = shopsAtPlace(ctx, ref)
  if (atPlace) return atPlace.length === 1 ? { ok: true, value: atPlace[0]! } : { ok: false, reason: `「${ref}」那裡有好幾家店：請寫店的 id` }
  const key = nameKey(ref)
  for (const pool of [hereShops(ctx), onlineShops(ctx)]) {
    const hit = pool.filter((s) => nameKey(s.name) === key)
    if (hit.length === 1) return { ok: true, value: hit[0]! }
    if (hit.length > 1) return { ok: false, reason: `「${ref}」有好幾家：請寫店的 id` }
  }
  return { ok: false, reason: `沒有「${ref}」這家店` }
}

/** 找商品：名稱相同 → nameKey 相同 → 名稱包含（恰好一樣） */
export function findGoods(goods: Goods[], ref: string): { goods?: Goods; ambiguous?: boolean } {
  const exact = goods.find((g) => g.name === ref)
  if (exact) return { goods: exact }
  const key = nameKey(ref)
  if (!key) return {}
  const same = goods.filter((g) => nameKey(g.name) === key)
  if (same.length) return { goods: same[0]! }
  const part = goods.filter((g) => nameKey(g.name).includes(key))
  if (part.length === 1) return { goods: part[0]! }
  return part.length > 1 ? { ambiguous: true } : {}
}

// ---- 份量（05 §6.3：清單外的商品以名稱＋份量認） ----

const PORTION_TAIL = /[（(]([^（()）]*)[）)]$/
const PORTION_END = /[，,。；;、（()）]/
/** 名稱去掉最後括號裡的份量 */
export const baseName = (name: string) => name.replace(PORTION_TAIL, '').trim()
/** 名稱括號裡寫的份量 */
export const portionIn = (name: string) => PORTION_TAIL.exec(name)?.[1]?.trim() ?? ''
/** 描述開頭講份量的那一段 */
const portionHead = (text: string) => text.split(PORTION_END)[0]!.trim()

/** 寫的份量是不是清單上那一份：開頭兩個字（數量與單位：一桶、一箱、一盒）一樣；清單沒寫描述的當同一份 */
export function samePortion(written: string, listed: string | undefined): boolean {
  const w = [...nameKey(portionHead(written))].slice(0, 2).join('')
  const l = [...nameKey(portionHead(listed ?? ''))].slice(0, 2).join('')
  return !w || !l || w.startsWith(l) || l.startsWith(w)
}

/**
 * 清單上同名（括號裡的份量不算）、份量也對得上的那一樣；價錢一樣的也算（付的錢不會錯）。
 * 寫了份量、同名的都對不上：沒有 goods，name 是帶份量的名字（另一樣商品）。
 * 清單原有的只在意圖解析連價錢一起寫時才看份量（多寫一句說明不算另一樣）；買到才記下的一律看
 */
export function listedFor(goods: Goods[], item: string, portion: string, price?: number): { goods?: Goods; ambiguous?: boolean; name?: string } {
  const found = findGoods(goods, item)
  if (!portion) return found
  const base = baseName(found.goods?.name ?? item)
  const family = goods.filter((g) => nameKey(baseName(g.name)) === nameKey(base))
  if (!family.length || (price === undefined && !family.some((g) => g.extra))) return found
  const hit = family.find((g) => samePortion(portion, g.description)) ?? family.find((g) => g.price === price)
  return hit ? { goods: hit } : { name: `${base}（${portionHead(portion)}）` }
}

// ---- 議價與價格 ----

/** 有效的議價（有成功的倍率、而且還沒過期） */
export function activeDeal(ctx: ModuleContext, shopId: string): { multiplier: number; until: GameTime } | null {
  const d = stateOf(ctx).deals[shopId]
  return d && d.multiplier !== undefined && d.until > ctx.state.time ? { multiplier: d.multiplier, until: d.until } : null
}

/** 現在的單價：max(1, round(price × 倍率)) */
export const unitPrice = (price: number, multiplier = 1) => Math.max(1, Math.round(price * multiplier))

export const unitOf = (ctx: ModuleContext, shop: ShopView, g: Goods): number => unitPrice(g.price, activeDeal(ctx, shop.id)?.multiplier ?? 1)

/** 營業中嗎：沒有載入 hours、或不是實體店時當營業中 */
export const isOpenNow = (ctx: ModuleContext, shop: ShopView): boolean => !shop.location || !ctx.has('hours') || ctx.query<boolean>('hours.isOpen', shop.location) !== false

export const cmdParam = (cmd: Command, key: string) => str(cmd.params[key])
