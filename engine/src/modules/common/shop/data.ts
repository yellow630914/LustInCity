// shop 的世界資料（world.modules.shop）：解析與檢查。
// 缺的欄位用預設；格式錯的項目讀取時略過，只在 checkData 回報（不信任資料）。每一條問題都寫出店 id 與欄位。

import type { World } from '../../../kernel'
import { nameKey } from '../../../kernel'
import { catalogProblems, parseCatalog } from './catalog'
import { GOODS_KINDS, PLACE_PREFIX, PRICE_MAX, SHOP_ID, type Goods, type GoodsKind, type ParsedShopData, type ShopDef } from './types'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
const num = (v: unknown, lo: number, hi: number, dflt: number) => (finite(v) ? clamp(v, lo, hi) : dflt)
const kindOf = (v: unknown): GoodsKind | undefined => GOODS_KINDS.find((k) => k === v)
const validPrice = (v: unknown): v is number => finite(v) && Number.isInteger(v) && v >= 1 && v <= PRICE_MAX

export const DEFAULTS = {
  openTags: ['商店'],
  maxGoods: 12,
  haggle: { chance: 0.4, multiplier: 0.85, min: 0.7, cooldownHours: 24, failAffinity: -2 },
  delivery: { hours: 24, container: '待收包裹' },
}

function parseGoods(raw: unknown): Goods | null {
  if (!isObj(raw)) return null
  const name = str(raw.name)
  if (!name || !validPrice(raw.price)) return null
  const kind = kindOf(raw.kind)
  const description = str(raw.description)
  const wear = str(raw.wear)
  const style = (Array.isArray(raw.style) ? raw.style : []).map(str).filter(Boolean)
  const variants = (Array.isArray(raw.variants) ? raw.variants : []).map(str).filter(Boolean)
  return { name, price: raw.price, ...(kind ? { kind } : {}), ...(description ? { description } : {}), ...(wear ? { wear } : {}), ...(style.length ? { style } : {}), ...(variants.length ? { variants } : {}), ...(str(raw.use) ? { use: str(raw.use) } : {}), ...(str(raw.power) ? { power: str(raw.power) } : {}), ...(raw.edited === true ? { edited: true as const } : {}) }
}

function parseShop(raw: unknown): ShopDef | null {
  if (!isObj(raw)) return null
  const name = str(raw.name)
  if (!name) return null
  const seen = new Set<string>()
  const goods: Goods[] = []
  for (const g of Array.isArray(raw.goods) ? raw.goods : []) {
    const p = parseGoods(g)
    if (!p || seen.has(nameKey(p.name))) continue
    seen.add(nameKey(p.name))
    goods.push(p)
  }
  // 商品被玩家刪光的（ADR 0072）：實體店當作沒有店，網路商店照樣開（搜尋、每期推薦還在）
  if (!goods.length && (str(raw.location) || !Array.isArray(raw.goods))) return null
  return {
    name,
    ...(str(raw.location) ? { location: str(raw.location) } : {}),
    ...(str(raw.owner) ? { owner: str(raw.owner) } : {}),
    goods,
    ...(finite(raw.deliveryHours) ? { deliveryHours: clamp(Math.round(raw.deliveryHours), 1, 720) } : {}),
  }
}

function parse(raw: unknown): ParsedShopData {
  const o = isObj(raw) ? raw : {}
  const shops: Record<string, ShopDef> = {}
  if (isObj(o.shops))
    for (const [id, v] of Object.entries(o.shops)) {
      const s = parseShop(v)
      if (s && id.trim() && !id.startsWith(PLACE_PREFIX)) shops[id.trim()] = s
    }
  const tags = (Array.isArray(o.openTags) ? o.openTags : []).map(str).filter(Boolean)
  const h = isObj(o.haggle) ? o.haggle : {}
  const d = isObj(o.delivery) ? o.delivery : {}
  const pickup = str(d.pickup)
  const catalog = parseCatalog(o.catalog)
  return {
    shops,
    openTags: tags.length ? tags : [...DEFAULTS.openTags],
    maxGoods: Math.round(num(o.maxGoods, 1, 30, DEFAULTS.maxGoods)),
    haggle: {
      chance: num(h.chance, 0, 1, DEFAULTS.haggle.chance),
      multiplier: num(h.multiplier, 0.5, 1, DEFAULTS.haggle.multiplier),
      min: num(h.min, 0.5, 1, DEFAULTS.haggle.min),
      cooldownHours: Math.round(num(h.cooldownHours, 1, 720, DEFAULTS.haggle.cooldownHours)),
      failAffinity: Math.round(num(h.failAffinity, -20, 0, DEFAULTS.haggle.failAffinity)),
    },
    delivery: { hours: Math.round(num(d.hours, 1, 720, DEFAULTS.delivery.hours)), ...(pickup ? { pickup } : {}), container: str(d.container) || DEFAULTS.delivery.container },
    ...(catalog ? { catalog } : {}),
  }
}

// World 載入後不變，可以快取
const cache = new WeakMap<World, ParsedShopData>()

export function dataOf(world: World): ParsedShopData {
  let d = cache.get(world)
  if (!d) cache.set(world, (d = parse(world.modules?.[SHOP_ID])))
  return d
}

const inRange = (v: unknown, lo: number, hi: number) => finite(v) && v >= lo && v <= hi

export function shopDataProblems(world: World): string[] {
  const out: string[] = []
  const raw = world.modules?.[SHOP_ID]
  if (raw === undefined) return out
  if (!isObj(raw)) return ['商店的資料要是物件']
  if (raw.shops !== undefined && !isObj(raw.shops)) out.push('商店的 shops 要是物件（店 id → 定義）')
  for (const [id, v] of Object.entries(isObj(raw.shops) ? raw.shops : {})) {
    const at = `商店「${id}」`
    if (id.startsWith(PLACE_PREFIX)) out.push(`${at}的 id 不能用「${PLACE_PREFIX}」開頭`)
    if (!isObj(v)) {
      out.push(`${at}的資料不是物件`)
      continue
    }
    if (!str(v.name)) out.push(`${at}的名稱（name）是空的`)
    if (v.location !== undefined && !(str(v.location) && world.locations[str(v.location)])) out.push(`${at}的 location「${String(v.location)}」不是世界裡的地點`)
    if (v.owner !== undefined && !(str(v.owner) && world.characters[str(v.owner)])) out.push(`${at}的 owner「${String(v.owner)}」不是世界裡的人物`)
    if (v.deliveryHours !== undefined && !inRange(v.deliveryHours, 1, 720)) out.push(`${at}的 deliveryHours 要是 1–720 的數`)
    if (!Array.isArray(v.goods) || (!v.goods.length && v.location !== undefined)) {
      out.push(`${at}的 goods 要是非空的清單`)
      continue
    }
    const seen = new Set<string>()
    v.goods.forEach((g, i) => {
      const gt = `${at}的第 ${i + 1} 樣商品`
      if (!isObj(g)) return void out.push(`${gt}不是物件`)
      const name = str(g.name)
      if (!name) out.push(`${gt}沒有名稱（name）`)
      else if (seen.has(nameKey(name))) out.push(`${at}的商品「${name}」名稱重複`)
      else seen.add(nameKey(name))
      if (!validPrice(g.price)) out.push(`${gt}（${name || '無名'}）的 price 要是 1–${PRICE_MAX} 的整數`)
      if (g.kind !== undefined && !kindOf(g.kind)) out.push(`${gt}（${name || '無名'}）的 kind 要是 ${GOODS_KINDS.join('、')} 之一`)
      if (name && [...name].length > 40) out.push(`${gt}的名稱太長（最多 40 字）`)
    })
  }
  if (raw.openTags !== undefined && !(Array.isArray(raw.openTags) && raw.openTags.length > 0 && raw.openTags.every((t) => !!str(t)))) out.push('商店的 openTags 要是非空字串的清單')
  if (raw.maxGoods !== undefined && !(inRange(raw.maxGoods, 1, 30) && Number.isInteger(raw.maxGoods))) out.push('商店的 maxGoods 要是 1–30 的整數')
  if (raw.catalog !== undefined) out.push(...catalogProblems(raw.catalog, isObj(raw.shops) ? raw.shops : {}))
  if (raw.haggle !== undefined) {
    const h = raw.haggle
    if (!isObj(h)) out.push('商店的 haggle 要是物件')
    else {
      if (h.chance !== undefined && !inRange(h.chance, 0, 1)) out.push('商店的 haggle.chance 要是 0–1 的數')
      if (h.multiplier !== undefined && !inRange(h.multiplier, 0.5, 1)) out.push('商店的 haggle.multiplier 要是 0.5–1 的數')
      if (h.min !== undefined && !inRange(h.min, 0.5, 1)) out.push('商店的 haggle.min 要是 0.5–1 的數')
      if (h.cooldownHours !== undefined && !inRange(h.cooldownHours, 1, 720)) out.push('商店的 haggle.cooldownHours 要是 1–720 的數')
      if (h.failAffinity !== undefined && !inRange(h.failAffinity, -20, 0)) out.push('商店的 haggle.failAffinity 要是 −20–0 的數')
    }
  }
  if (raw.delivery !== undefined) {
    const d = raw.delivery
    if (!isObj(d)) out.push('商店的 delivery 要是物件')
    else {
      if (d.hours !== undefined && !inRange(d.hours, 1, 720)) out.push('商店的 delivery.hours 要是 1–720 的數')
      if (d.pickup !== undefined && !(str(d.pickup) && world.locations[str(d.pickup)])) out.push(`商店的 delivery.pickup「${String(d.pickup)}」不是世界裡的地點`)
      if (d.container !== undefined && !str(d.container)) out.push('商店的 delivery.container 是空的')
    }
  }
  return out
}
