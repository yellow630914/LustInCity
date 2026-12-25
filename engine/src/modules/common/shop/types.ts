// shop 的型別（工單 M6-shop；05 章 §6；ADR 0045 §5–§8）。
import type { GameTime } from '../../../kernel'

export const SHOP_ID = 'shop'

/** 按鈕開的清單的店 id 前綴：`place:<地點 id>` */
export const PLACE_PREFIX = 'place:'

export const GOODS_KINDS = ['衣物', '消耗品', '情趣用品', '其他'] as const
export type GoodsKind = (typeof GOODS_KINDS)[number]

/** 單價的上限（元）：結構安全網 */
export const PRICE_MAX = 10_000_000
/** 商品名稱的字數安全網 */
export const NAME_MAX = 30
export const DESC_MAX = 100
export const QUERY_MAX = 40
/** 顏色或細節：字數安全網、一款最多幾個預設 */
export const DETAIL_MAX = 40
export const VARIANTS_MAX = 4
/** 一次最多買幾個 */
export const QUANTITY_MAX = 99
/** 每家店在 prompt 裡最多列幾樣 */
export const PROMPT_GOODS_MAX = 12
/** 給 AI 的商品清單裡，每樣的說明最多幾個字 */
export const GOODS_ABOUT_MAX = 30

/** world.modules.shop */
export interface ShopData {
  /** 世界包的店：店 id → 定義 */
  shops?: Record<string, ShopDef>
  /** 「在這裡購物」出現在合併後的標籤有這些字的地點（預設 ['商店']） */
  openTags?: string[]
  /** 按鈕開的清單最多幾樣（1–30，預設 12） */
  maxGoods?: number
  /** 議價（05 §6.4）：基礎機率（0–1，預設 0.4）、成功的倍率（0.5–1，預設 0.85）、下限（0.5–1，預設 0.7；成功時的倍率是 max(下限, 倍率)）、
   *  冷卻小時（1–720，預設 24；也是成功倍率的有效時間）、失敗時店主的好感變化（−20–0，預設 −2） */
  haggle?: { chance?: number; multiplier?: number; min?: number; cooldownHours?: number; failAffinity?: number }
  /** 網購：預設送達小時（1–720，預設 24）、送到哪個地點（省略：最新的住處，沒有住處時隨身）、容器名稱（預設「待收包裹」） */
  delivery?: { hours?: number; pickup?: string; container?: string }
  /** 服裝庫（05 §6.6）：開店時挑一批給正文參考、網路商店定期換一批。沒有就照舊由正文自己想 */
  catalog?: CatalogData
}

/** 一種店的風格 */
export interface CatalogStyle {
  id: string
  name: string
  /** 衣物的風格詞（照物品目錄用的） */
  tags: string[]
  /** 一句說明：給判斷店面風格的 AI 看 */
  hint: string
  /** 店名、描述裡出現這些字時算這種風格（AI 沒判斷出來時的退路） */
  words: string[]
  /** 只賣這一類的專門店叫什麼（例：內衣、泳裝）：看店面時 AI 選了它，就只用這一種風格 */
  only?: string
  /** 款式的大類（例：日常、特殊），給 rotate.mix 用 */
  kind?: string
}

/** 一個檔次：價格＝款式的底價 × multiplier */
export interface CatalogTier {
  id: string
  name: string
  hint: string
  multiplier: number
}

export interface CatalogItem {
  name: string
  /** 穿在哪裡（部位的 id 或名稱，照 create_item 的 wear） */
  wear: string
  /** 風格 id */
  styles: string[]
  /** 底價（元，正整數） */
  price: number
  exposure: number
  formality: number
  description: string
  /** 顏色或細節的預設（2–4 個；第一個是沒選時用的） */
  variants?: string[]
  /** 有開關的款式（會震動的）：買到的是穿戴的情趣用品，不是一般衣物 */
  power?: true
  /** 玩家在世界書畫面改過或加的（ADR 0072） */
  edited?: true
}

export interface CatalogData {
  styles: CatalogStyle[]
  tiers: CatalogTier[]
  /** 每一款的第一個風格是它的主要風格（決定算哪一類） */
  items: CatalogItem[]
  /** 輪流取款時算同一個部位的（部位 → 組名）；沒寫的各自一組 */
  groups?: Record<string, string>
  /** 開店時挑幾款給正文參考（1–30，預設 15） */
  pick?: number
  /** 定期換一批上架的網路商店：店 id → 幾款、幾天換一次（預設 7）、哪個檔次的價錢；店裡固定的商品照舊都在 */
  rotate?: Record<string, Rotate>
}

export interface Rotate {
  count: number
  days: number
  tier: string
  /** 每一期各類款式的比例（類 → 份數，類是風格的 kind）；沒寫就不分類 */
  mix?: Record<string, number>
}

/** 這家店賣什麼風格的衣服、哪個檔次（AI 判斷或退路；styles 空的＝不賣衣服） */
export interface ShopLook {
  styles: string[]
  tier: string
  /** 退路猜的（AI 沒判斷出來）：下次開店再看一次 */
  guess?: true
}

export interface ShopDef {
  name: string
  /** 實體店的地點 id；省略＝網路商店（隨時可以買、配送） */
  location?: string
  /** 店主（人物 id）：議價看好感、失敗扣好感 */
  owner?: string
  goods: Goods[]
  /** 網路商店的送達小時（省略：delivery.hours） */
  deliveryHours?: number
}

export interface Goods {
  name: string
  /** 單價（元，正整數） */
  price: number
  kind?: GoodsKind
  description?: string
  /** 衣物：穿在哪裡、風格（照 create_item 的參數） */
  wear?: string
  style?: string[]
  /** 情趣用品：怎麼用（穿戴／手持／大件）、有沒有開關（有／沒有） */
  use?: string
  power?: string
  /** 衣物的暴露度、正式度（服裝庫的款式才有） */
  exposure?: number
  formality?: number
  /** 衣物：可以選的顏色或細節（第一個是沒選時用的） */
  variants?: string[]
  /** 清單沒列、主角在店裡買到才記下的（份量不同另算一樣；05 §6.3） */
  extra?: true
  /** 玩家在世界書畫面改過或加的（ADR 0072）：買到的東西照這裡寫的，不換成物品目錄同名的那一件 */
  edited?: true
}

/** 解析後的資料（預設都補上） */
export interface ParsedShopData {
  shops: Record<string, ShopDef>
  openTags: string[]
  maxGoods: number
  haggle: { chance: number; multiplier: number; min: number; cooldownHours: number; failAffinity: number }
  delivery: { hours: number; pickup?: string; container: string }
  catalog?: CatalogData & { pick: number; rotate: Record<string, Rotate>; groups: Record<string, string> }
}

export interface ShopState {
  /** 按鈕開的清單：地點 id → 清單（INV-76） */
  opened: Record<string, { name: string; goods: Goods[]; turn: number }>
  /** 網購的訂單（送達前） */
  orders: Order[]
  /** 議價：店 id → 成功的倍率（失敗時沒有）、倍率有效到、上次議價的時間 */
  deals: Record<string, { multiplier?: number; until: GameTime; at: GameTime }>
  /** 最近一次有購買的那一輪結算了什麼（只給那一輪的萃取提示；M6-WB-06）。舊存檔與還沒買過東西時沒有 */
  bought?: { turn: number; lines: BoughtLine[] }
  /** 判斷過的店面風格：地點 id → 風格與檔次。舊存檔沒有 */
  looks?: Record<string, ShopLook>
  /** 世界包的店裡，清單沒列、主角在那裡買到之後記下的（店 id → 商品）。按鈕開的清單直接加進 opened。舊存檔沒有 */
  added?: Record<string, Goods[]>
  /** 網購最近一次的搜尋：店 id → 找什麼、找到的（下次搜尋時換掉）。舊存檔沒有 */
  searches?: Record<string, ShopSearch>
}

export interface ShopSearch {
  query: string
  goods: Goods[]
}

export interface BoughtLine {
  /** 店名 */
  shop: string
  name: string
  quantity: number
  total: number
  /** 網購下單：東西還沒到 */
  delivery: boolean
}

export interface Order {
  id: string
  shop: string
  goods: Goods & { quantity: number; unit: number; detail?: string }
  total: number
  at: GameTime
  due: GameTime
}

/** 店的統一樣子（世界包的店與按鈕開的清單） */
export interface ShopView {
  id: string
  name: string
  location?: string
  online: boolean
  owner?: string
  goods: Goods[]
  /** goods 裡這一期從服裝庫上架的（網路商店的 rotate） */
  fresh?: Goods[]
  /** goods 裡這次搜尋找到的（和上面兩種同名的不重複放） */
  search?: ShopSearch
  deliveryHours?: number
  /** 按鈕開的清單（不是世界包的店） */
  opened: boolean
}
