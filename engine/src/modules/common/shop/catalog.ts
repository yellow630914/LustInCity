// 服裝庫（05 章 §6.6）：資料的解析與檢查、依風格挑款、換算價格、把商品對回款式。純函數，不讀遊戲狀態。
//
// 庫是參考不是限制：正文可以寫庫裡沒有的款式；寫了庫裡的，記商品時由引擎補上部位、風格、暴露度與正式度。

import { nameKey, type Rng } from '../../../kernel'
import { PRICE_MAX, VARIANTS_MAX, type CatalogData, type CatalogItem, type CatalogStyle, type CatalogTier, type Goods, type Rotate, type ShopLook } from './types'

export type Catalog = CatalogData & { pick: number; rotate: Record<string, Rotate>; groups: Record<string, string> }

export const PICK_DEFAULT = 15
/** 一家店最多幾種風格 */
export const STYLES_MAX = 3
/** 看店面的 sells 欄裡，專賣類別以外的選項；只有 SELLS_NONE 會影響結果，其他照 styles */
export const SELLS_REST = ['鞋包飾品', '綜合服飾']
export const SELLS_NONE = '不賣穿戴的東西'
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

function mixOf(raw: unknown): Record<string, number> | undefined {
  const parts = Object.entries(isObj(raw) ? raw : {}).filter((e): e is [string, number] => positive(e[1]))
  return parts.length ? Object.fromEntries(parts) : undefined
}

export function parseCatalog(raw: unknown): Catalog | undefined {
  if (!isObj(raw)) return undefined
  const styles = list(raw.styles).flatMap((s): CatalogStyle[] => (str(s.id) && str(s.name) ? [{ id: str(s.id), name: str(s.name), tags: strs(s.tags), hint: str(s.hint), words: strs(s.words), ...(str(s.only) ? { only: str(s.only) } : {}), ...(str(s.kind) ? { kind: str(s.kind) } : {}) }] : []))
  const known = new Set(styles.map((s) => s.id))
  const tiers = list(raw.tiers).flatMap((t): CatalogTier[] =>
    str(t.id) && str(t.name) && positive(t.multiplier) ? [{ id: str(t.id), name: str(t.name), hint: str(t.hint), multiplier: t.multiplier }] : [],
  )
  const items = list(raw.items).flatMap((i): CatalogItem[] => {
    const own = strs(i.styles).filter((s) => known.has(s))
    if (!str(i.name) || !str(i.wear) || !own.length || !price(i.price)) return []
    return [{ name: str(i.name), wear: str(i.wear), styles: own, price: i.price, exposure: grade(i.exposure), formality: grade(i.formality), description: str(i.description), ...(strs(i.variants).length ? { variants: [...new Set(strs(i.variants))].slice(0, VARIANTS_MAX) } : {}), ...(i.power === true ? { power: true as const } : {}), ...(i.edited === true ? { edited: true as const } : {}) }]
  })
  if (!styles.length || !tiers.length || !items.length) return undefined
  const pick = typeof raw.pick === 'number' && Number.isFinite(raw.pick) ? Math.min(30, Math.max(1, Math.round(raw.pick))) : PICK_DEFAULT
  const rotate = Object.fromEntries(
    Object.entries(isObj(raw.rotate) ? raw.rotate : {}).flatMap(([id, r]): [string, Rotate][] =>
      isObj(r) && positive(r.count) ? [[id, { count: Math.min(60, Math.round(r.count)), days: positive(r.days) ? Math.max(1, Math.round(r.days)) : 7, tier: str(r.tier), ...(mixOf(r.mix) ? { mix: mixOf(r.mix) } : {}) }]] : [],
    ),
  )
  const groups = Object.fromEntries(Object.entries(isObj(raw.groups) ? raw.groups : {}).flatMap(([k, v]): [string, string][] => (str(v) ? [[k, str(v)]] : [])))
  return { styles, tiers, items, pick, rotate, groups }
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
  for (const [id, r] of Object.entries(isObj(raw.rotate) ? raw.rotate : {})) {
    const at = `服裝庫的 rotate「${id}」`
    const shop = shops[id]
    if (!isObj(shop) || shop.location !== undefined) out.push(`${at}不是網路商店`)
    if (!isObj(r) || !positive(r.count)) out.push(`${at}的 count 要是正數`)
    else if (!tiers.has(str(r.tier))) out.push(`${at}的 tier「${str(r.tier)}」不在 tiers`)
  }
  const kinds = new Set(list(raw.styles).map((s) => str(s.kind)))
  for (const [id, r] of Object.entries(isObj(raw.rotate) ? raw.rotate : {}))
    for (const [kind, n] of Object.entries(isObj(r) && isObj(r.mix) ? r.mix : {})) if (!kinds.has(kind) || !positive(n)) out.push(`服裝庫的 rotate「${id}」的 mix「${kind}」不在 styles 的 kind，或份數不是正數`)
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
    if (i.power !== undefined && i.power !== true) out.push(`${at}的 power 只能寫 true`)
    if (i.variants !== undefined && (!Array.isArray(i.variants) || i.variants.length > VARIANTS_MAX || strs(i.variants).length !== i.variants.length)) out.push(`${at}的 variants 要是最多 ${VARIANTS_MAX} 個的文字清單`)
    for (const s of strs(i.styles)) if (!styles.has(s)) out.push(`${at}的風格「${s}」不在 styles`)
  }
  return out
}

// ---- 挑款 ----

export const tierOf = (c: Catalog, id: string): CatalogTier | undefined => c.tiers.find((t) => t.id === id)

/** 已經排好順序的款式裡取 count 款：各部位輪流取，不會整批都是裙子；同一個 group 的部位算一個 */
function spread(c: Catalog, items: CatalogItem[], count: number): CatalogItem[] {
  const groups = new Map<string, CatalogItem[]>()
  for (const i of items) {
    const key = c.groups[i.wear] ?? i.wear
    groups.set(key, [...(groups.get(key) ?? []), i])
  }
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
  return { name: item.name, price: cost, ...(item.power ? { kind: '情趣用品' as const, use: '穿戴', power: '有' } : { kind: '衣物' as const }), ...(item.description ? { description: item.description } : {}), wear: item.wear, style: styleWords(c, item, wanted), exposure: item.exposure, formality: item.formality, ...(item.variants?.length ? { variants: [...item.variants] } : {}), ...(item.edited ? { edited: true as const } : {}) }
}

/** 開店時挑一批給正文參考（擲骰：只在 resolve 用） */
export function pickFor(c: Catalog, look: ShopLook, rng: Rng): Goods[] {
  const tier = tierOf(c, look.tier)
  if (!tier) return []
  const fit = c.items.filter((i) => i.styles.some((s) => look.styles.includes(s)))
  return spread(c, rng.shuffle(fit), c.pick).map((i) => goodsFrom(c, i, retail(i.price * tier.multiplier * (0.9 + rng.next() * 0.2)), look.styles))
}

/** 照 mix 的比例分給各類，各類再依部位輪流取；沒有 mix 時整批一起取 */
function byMix(c: Catalog, order: CatalogItem[], r: Rotate): CatalogItem[] {
  const parts = Object.entries(r.mix ?? {})
  if (!parts.length) return spread(c, order, r.count)
  const total = parts.reduce((a, [, n]) => a + n, 0)
  const kindOf = (i: CatalogItem) => c.styles.find((s) => s.id === i.styles[0])?.kind
  let given = 0
  return parts.flatMap(([kind, n], k) => {
    const share = k === parts.length - 1 ? r.count - given : Math.min(r.count - given, Math.round((r.count * n) / total))
    given += share
    return spread(c, order.filter((i) => kindOf(i) === kind), share)
  })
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
  return byMix(c, order, r).map((i) => goodsFrom(c, i, retail(i.price * tier.multiplier)))
}

// ---- 搜尋 ----

/** 搜尋的一個詞和款式的文字有多合：整個詞都在是 1；只有一部分時看對到幾個連續兩字 */
function hit(text: string, term: string): number {
  if (text.includes(term)) return 1
  const pairs = [...term].slice(1).map((ch, i) => [...term][i]! + ch)
  return pairs.length ? (0.8 * pairs.filter((p) => text.includes(p)).length) / pairs.length : 0
}

/** 搜尋的字拆成詞：「紅色的裙子」「紅色裙子」→ 紅色、裙 */
function termsOf(query: string): string[] {
  return query
    .replace(/色/g, '色 ')
    .split(/[\s,，、。/的]+/)
    .map((t) => nameKey(t.length > 1 ? t.replace(/子$/, '') : t))
    .filter(Boolean)
}

/** 「紅色」這類顏色詞 */
const colour = (t: string) => t.length > 1 && t.endsWith('色')
/** 還寫了別的時，顏色只排前後，不單靠顏色算找到（「紅色 旗袍」不列紅襪子） */
const neededOf = (terms: string[]) => (terms.some((t) => !colour(t)) ? terms.filter((t) => !colour(t)) : terms)

/** 店裡固定的商品：名稱裡有要找的每個詞，或（by 是 either 時）搜尋的字裡寫了整個名稱（「藍牙耳機」→ 耳機） */
export function namedGoods(goods: Goods[], query: string, by: 'either' | 'name' = 'either'): Goods[] {
  const terms = termsOf(query)
  if (!terms.length) return []
  const needed = neededOf(terms)
  const all = nameKey(query)
  return goods.filter((g) => (by === 'either' && all.includes(nameKey(g.name))) || needed.every((t) => nameKey(g.name).includes(t)))
}

/** 從庫裡抽符合的款式：最合的在前，一樣合的由 unit 決定誰先（同樣的字再搜一次會換一批） */
export function searchCatalog(c: Catalog, r: Rotate | undefined, query: string, slotName: (id: string) => string, count: number, unit: (name: string) => number): Goods[] {
  const terms = termsOf(query)
  const tier = (r && tierOf(c, r.tier)) ?? tierOf(c, middleTier(c))!
  if (!terms.length) return []
  // 「紅色」也對得到「酒紅」：比對預設時拿掉「色」
  const has = (v: string, t: string) => nameKey(v).includes(colour(t) ? t.slice(0, -1) : t)
  const needed = neededOf(terms)
  const styleText = new Map(c.styles.map((s) => [s.id, nameKey([s.name, s.kind ?? '', ...s.tags, ...s.words].join(' '))]))
  return c.items
    .map((i) => {
      const variants = i.variants ?? []
      const own = nameKey([i.name, i.description, slotName(i.wear)].join(' '))
      const styles = i.styles.map((s) => styleText.get(s)!).join(' ')
      // 名稱、描述、部位對到的比風格對到的優先
      const fit = (ts: string[]) => ts.reduce((a, t) => a + Math.max(variants.some((v) => has(v, t)) ? 1 : 0, hit(own, t), hit(styles, t) / 2), 0)
      // 找的顏色排第一個（沒選時就用它）
      const wanted = (v: string) => terms.filter((t) => has(v, t)).length
      return { i: variants.length ? { ...i, variants: [...variants].sort((a, b) => wanted(b) - wanted(a)) } : i, score: fit(needed) && 3 * fit(needed) + fit(terms), u: unit(i.name) }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.u - b.u)
    .slice(0, count)
    .map((x) => goodsFrom(c, x.i, retail(x.i.price * tier.multiplier)))
}

// ---- 店面的風格 ----

/** AI 回的一行 → 風格與檔次；不認得的風格略過，看不懂回 null。sells（賣哪一類）是某種風格的專賣類別時只用那一種，是「不賣」時沒有風格 */
export function lookFrom(c: Catalog, raw: unknown): ShopLook | null {
  if (!isObj(raw) || !Array.isArray(raw.styles)) return null
  const find = (list: { id: string; name: string }[], v: unknown) => list.find((x) => x.id === str(v) || x.name === str(v))?.id
  // 選了「不賣」、或 styles 是空的＝不賣衣服
  const sells = c.styles.some((s) => s.only) ? str(raw.sells) : ''
  const listed = sells === SELLS_NONE ? [] : raw.styles
  const only = listed.length ? c.styles.find((s) => s.only && s.only === sells)?.id : undefined
  const styles = only ? [only] : [...new Set(listed.map((s) => find(c.styles, s)).filter((s): s is string => !!s))].slice(0, STYLES_MAX)
  // 寫了風格卻一個都不認得：當作看不懂，不當成「不賣衣服」
  if (!styles.length && listed.length) return null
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

/** 名稱最後講的就是這一款（後面只剩括號裡的細節、幾件一組）：「珍珠耳環收納盒」不是耳環 */
function isThat(name: string, item: { name: string }): boolean {
  const head = name.replace(/[（(][^（()）]*[）)]/g, '').replace(/(一對|一副|套組|套裝|組)$/, '')
  return nameKey(head).endsWith(nameKey(item.name))
}

/** 名稱最後講的是哪一款情趣用品（各店清單與服裝庫裡會震動的款式，同時對得到時取名稱最長的）。名稱太短的款式要同名 */
export function toyNamed(shops: { goods: Goods[] }[], c: Catalog | undefined, name: string): Pick<Goods, 'use' | 'wear' | 'power'> | null {
  const styles: Goods[] = [...shops.flatMap((s) => s.goods).filter((g) => g.kind === '情趣用品' && g.use), ...(c?.items ?? []).filter((i) => i.power).map((i) => goodsFrom(c!, i, i.price))]
  const key = nameKey(name)
  const hit = styles.filter((s) => nameKey(s.name) === key || ([...s.name].length >= PART_MIN && isThat(name, s))).sort((a, b) => b.name.length - a.name.length)[0]
  return hit ? { use: hit.use, ...(hit.wear ? { wear: hit.wear } : {}), ...(hit.power ? { power: hit.power } : {}) } : null
}

/** 記商品時補上部位、風格、暴露度、正式度；名稱、價格與寫好的描述照正文。對不到的原樣 */
export function enrich(c: Catalog | undefined, g: Goods, look?: ShopLook): Goods {
  if (!c || g.kind === '消耗品') return g
  const item = match(c, g.name)
  // 包、墨鏡、首飾常被寫成「其他」：名稱就是庫裡那一款的照樣當衣物
  if (!item || (g.kind && g.kind !== '衣物' && !isThat(g.name, item))) return g
  const full = goodsFrom(c, item, g.price, look?.styles)
  return { ...full, name: g.name, ...(g.description ? { description: g.description } : {}), ...(g.variants?.length ? { variants: g.variants } : {}) }
}
