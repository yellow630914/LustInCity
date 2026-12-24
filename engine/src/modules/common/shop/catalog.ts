// 服裝庫（05 章 §6.6）：資料的解析與檢查、依風格挑款、換算價格、把商品對回款式。純函數，不讀遊戲狀態。
//
// 庫是參考不是限制：正文可以寫庫裡沒有的款式；寫了庫裡的，記商品時由引擎補上部位、風格、暴露度與正式度。

import { nameKey, type Rng } from '../../../kernel'
import { PRICE_MAX, type CatalogBrand, type CatalogData, type CatalogItem, type CatalogStyle, type CatalogTier, type Goods, type Rotate, type ShopLook } from './types'

export type Catalog = CatalogData & { pick: number; rotate: Record<string, Rotate> }

export const PICK_DEFAULT = 15
/** 一家店最多幾種風格 */
export const STYLES_MAX = 3
/** 商品名稱「包含」款式名稱才算同一款時，款式名稱至少幾個字（太短的會亂對） */
const PART_MIN = 4

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const strs = (v: unknown): string[] => (Array.isArray(v) ? v : []).map(str).filter(Boolean)
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v : []).filter(isObj)
const grade = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(100, Math.max(-100, Math.round(v))) : 0)
const price = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= PRICE_MAX
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0

// ---- 資料 ----

export function parseCatalog(raw: unknown): Catalog | undefined {
  if (!isObj(raw)) return undefined
  const styles = list(raw.styles).flatMap((s): CatalogStyle[] => (str(s.id) && str(s.name) ? [{ id: str(s.id), name: str(s.name), tags: strs(s.tags), hint: str(s.hint), words: strs(s.words) }] : []))
  const known = new Set(styles.map((s) => s.id))
  const tiers = list(raw.tiers).flatMap((t): CatalogTier[] =>
    str(t.id) && str(t.name) && positive(t.multiplier) ? [{ id: str(t.id), name: str(t.name), hint: str(t.hint), multiplier: t.multiplier, ...(t.brands === true ? { brands: true } : {}) }] : [],
  )
  const brands = list(raw.brands).flatMap((b): CatalogBrand[] => (str(b.name) ? [{ name: str(b.name), styles: strs(b.styles), note: str(b.note) }] : []))
  const items = list(raw.items).flatMap((i): CatalogItem[] => {
    const own = strs(i.styles).filter((s) => known.has(s))
    if (!str(i.name) || !str(i.wear) || !own.length || !price(i.price)) return []
    return [{ name: str(i.name), wear: str(i.wear), styles: own, price: i.price, exposure: grade(i.exposure), formality: grade(i.formality), description: str(i.description) }]
  })
  if (!styles.length || !tiers.length || !items.length) return undefined
  const pick = typeof raw.pick === 'number' && Number.isFinite(raw.pick) ? Math.min(30, Math.max(1, Math.round(raw.pick))) : PICK_DEFAULT
  const rotate = Object.fromEntries(
    Object.entries(isObj(raw.rotate) ? raw.rotate : {}).flatMap(([id, r]): [string, Rotate][] =>
      isObj(r) && positive(r.count) ? [[id, { count: Math.min(60, Math.round(r.count)), days: positive(r.days) ? Math.max(1, Math.round(r.days)) : 7, tier: str(r.tier) }]] : [],
    ),
  )
  return { styles, tiers, brands, items, pick, rotate }
}

export function catalogProblems(raw: unknown, shops: Record<string, unknown>): string[] {
  if (!isObj(raw)) return ['商店的 catalog 要是物件']
  const out: string[] = []
  for (const key of ['styles', 'tiers', 'items'] as const) if (!Array.isArray(raw[key]) || !raw[key].length) out.push(`商店的 catalog.${key} 要是非空的清單`)
  const ids = (key: 'styles' | 'tiers') => {
    const seen = new Set<string>()
    for (const x of list(raw[key])) {
      if (!str(x.id) || !str(x.name)) out.push(`商店的 catalog.${key} 有一筆沒有 id 或 name`)
      else if (seen.has(str(x.id))) out.push(`商店的 catalog.${key} 的 id「${str(x.id)}」重複`)
      seen.add(str(x.id))
    }
    return seen
  }
  const styles = ids('styles')
  const tiers = ids('tiers')
  for (const t of list(raw.tiers)) if (!positive(t.multiplier)) out.push(`服裝庫的檔次「${str(t.name)}」的 multiplier 要是正數`)
  for (const b of list(raw.brands)) for (const s of strs(b.styles)) if (!styles.has(s)) out.push(`服裝庫的品牌「${str(b.name)}」的風格「${s}」不在 styles`)
  for (const [id, r] of Object.entries(isObj(raw.rotate) ? raw.rotate : {})) {
    const at = `服裝庫的 rotate「${id}」`
    const shop = shops[id]
    if (!isObj(shop) || shop.location !== undefined) out.push(`${at}不是網路商店`)
    if (!isObj(r) || !positive(r.count)) out.push(`${at}的 count 要是正數`)
    else if (!tiers.has(str(r.tier))) out.push(`${at}的 tier「${str(r.tier)}」不在 tiers`)
  }
  const names = new Set<string>()
  for (const i of list(raw.items)) {
    const name = str(i.name)
    const at = `服裝庫的「${name || '（沒有名稱）'}」`
    if (!name) out.push(`${at}沒有 name`)
    else if (names.has(nameKey(name))) out.push(`${at}名稱重複`)
    names.add(nameKey(name))
    if (!str(i.wear)) out.push(`${at}沒有 wear（穿在哪裡）`)
    if (!price(i.price)) out.push(`${at}的 price 要是正整數`)
    if (!strs(i.styles).length) out.push(`${at}沒有 styles`)
    for (const s of strs(i.styles)) if (!styles.has(s)) out.push(`${at}的風格「${s}」不在 styles`)
  }
  return out
}

// ---- 挑款 ----

export const tierOf = (c: Catalog, id: string): CatalogTier | undefined => c.tiers.find((t) => t.id === id)

/** 已經排好順序的款式裡取 count 款：各部位輪流取，不會整批都是裙子 */
function spread(items: CatalogItem[], count: number): CatalogItem[] {
  const groups = new Map<string, CatalogItem[]>()
  for (const i of items) groups.set(i.wear, [...(groups.get(i.wear) ?? []), i])
  const out: CatalogItem[] = []
  for (let n = 0; out.length < count && n < items.length; n++) for (const g of groups.values()) if (g[n] && out.length < count) out.push(g[n]!)
  return out
}

/** 零售價的樣子：千元以上取整十，百元以上尾數 9 */
function retail(n: number): number {
  const v = n >= 1000 ? Math.round(n / 10) * 10 : n >= 100 ? Math.round(n / 10) * 10 - 1 : Math.round(n)
  return Math.min(PRICE_MAX, Math.max(1, v))
}

/** 衣物的風格詞：在這家店裡看的那一種風格，加上它的風格詞 */
function styleWords(c: Catalog, item: CatalogItem, wanted: string[] = []): string[] {
  const id = item.styles.find((s) => wanted.includes(s)) ?? item.styles[0]!
  const s = c.styles.find((x) => x.id === id)!
  return [...new Set([s.name, ...s.tags])]
}

function goodsFrom(c: Catalog, item: CatalogItem, cost: number, wanted?: string[]): Goods {
  return { name: item.name, price: cost, kind: '衣物', ...(item.description ? { description: item.description } : {}), wear: item.wear, style: styleWords(c, item, wanted), exposure: item.exposure, formality: item.formality }
}

/** 開店時挑一批給正文參考（擲骰：只在 resolve 用） */
export function pickFor(c: Catalog, look: ShopLook, rng: Rng): Goods[] {
  const tier = tierOf(c, look.tier)
  if (!tier) return []
  const fit = c.items.filter((i) => i.styles.some((s) => look.styles.includes(s)))
  return spread(rng.shuffle(fit), c.pick).map((i) => goodsFrom(c, i, retail(i.price * tier.multiplier * (0.9 + rng.next() * 0.2)), look.styles))
}

/** 網路商店這一期的一批：unit 給每款一個 0–1 的固定值（同一局、同一期不變），不擲骰 */
export function rotation(c: Catalog, r: Rotate, taken: Goods[], unit: (name: string) => number): Goods[] {
  const tier = tierOf(c, r.tier)
  if (!tier) return []
  const used = new Set(taken.map((g) => nameKey(g.name)))
  const order = c.items
    .filter((i) => !used.has(nameKey(i.name)))
    .map((i) => ({ i, u: unit(i.name) }))
    .sort((a, b) => a.u - b.u)
    .map((x) => x.i)
  return spread(order, r.count).map((i) => goodsFrom(c, i, retail(i.price * tier.multiplier)))
}

// ---- 店面的風格 ----

/** AI 回的一行 → 風格與檔次；不認得的風格略過，看不懂回 null */
export function lookFrom(c: Catalog, raw: unknown): ShopLook | null {
  if (!isObj(raw) || !Array.isArray(raw.styles)) return null
  const find = (list: { id: string; name: string }[], v: unknown) => list.find((x) => x.id === str(v) || x.name === str(v))?.id
  const styles = [...new Set(raw.styles.map((s) => find(c.styles, s)).filter((s): s is string => !!s))].slice(0, STYLES_MAX)
  // 寫了風格卻一個都不認得：當作看不懂，不當成「不賣衣服」
  if (!styles.length && raw.styles.length) return null
  return { styles, tier: find(c.tiers, raw.tier) ?? middleTier(c), ...(raw.guess === true ? { guess: true } : {}) }
}

/** 沒寫檔次時：倍率最接近原價的那一檔 */
const middleTier = (c: Catalog) => [...c.tiers].sort((a, b) => Math.abs(Math.log(a.multiplier)) - Math.abs(Math.log(b.multiplier)))[0]!.id

/** AI 沒判斷出來時：店名、描述裡有哪種風格的字就算哪種；都沒有就是空的（照舊由正文自己想） */
export function guessLook(c: Catalog, text: string): ShopLook {
  const key = nameKey(text)
  return { styles: c.styles.filter((s) => s.words.some((w) => key.includes(nameKey(w)))).map((s) => s.id).slice(0, STYLES_MAX), tier: middleTier(c), guess: true }
}

// ---- 對回款式 ----

/** 商品名稱對到的款式：同名優先，否則名稱裡包含的最長一款（「黑色短版皮衣」→「短版皮衣」） */
function match(c: Catalog, name: string): CatalogItem | undefined {
  const key = nameKey(name)
  return c.items.find((i) => nameKey(i.name) === key) ?? c.items.filter((i) => [...i.name].length >= PART_MIN && key.includes(nameKey(i.name))).sort((a, b) => b.name.length - a.name.length)[0]
}

/** 記商品時補上部位、風格、暴露度、正式度；名稱、價格與寫好的描述照正文。對不到的原樣 */
export function enrich(c: Catalog | undefined, g: Goods, look?: ShopLook): Goods {
  if (!c || (g.kind && g.kind !== '衣物')) return g
  const item = match(c, g.name)
  if (!item) return g
  const full = goodsFrom(c, item, g.price, look?.styles)
  return { ...full, name: g.name, ...(g.description ? { description: g.description } : {}) }
}
