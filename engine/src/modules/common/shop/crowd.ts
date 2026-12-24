// 看一眼店面（05 §6.6）：按「在這裡購物」時、那一輪開始前，請便宜的 AI 從服裝庫的風格與檔次裡選。看過的地方不再看。
// 失敗、看不懂時照店名與描述裡的字猜；猜不到就是空的，那一輪照舊由正文自己想商品。

import type { CrowdDef, ModuleContext } from '../../../kernel'
import { guessLook, lookFrom, namedGoods, SELLS_NONE, SELLS_REST, STYLES_MAX, type Catalog } from './catalog'
import { dataOf } from './data'
import { shopHits } from './find'
import { foundGoods } from './commands'
import { hereShops, lookOf, onlineShops, str } from './logic'

export const SHOP_LOOK = 'shop.look'
export const SHOP_SEARCH = 'shop.search'

/** 店名、所在、描述、標籤 */
function placeLines(ctx: ModuleContext, id: string): string[] {
  const at = (x: string) => ctx.query<{ name: string; description?: string }>('core.space.find', x)
  const place = at(id)
  if (!place) return []
  const upper = (ctx.query<string[]>('core.space.ancestors', id) ?? []).map((x) => at(x)?.name).filter(Boolean)
  const tags = ctx.query<string[]>('core.space.tags', id) ?? []
  return [`店面：${place.name}`, ...(upper.length ? [`在：${upper.join('、')}`] : []), ...(place.description ? [`描述：${place.description}`] : []), ...(tags.length ? [`標籤：${tags.join('、')}`] : [])]
}

function lookTask(c: Catalog): string {
  // 服裝庫裡分得出來的專賣類別：有的話先問一欄
  const kinds = c.styles.flatMap((s) => (s.only ? [s.only] : []))
  return [
    '主角走進一個地方買東西。照下面的資料，判斷這裡賣的衣服是哪種風格、哪個檔次，寫一行：',
    `{${kinds.length ? '"sells":"類別",' : ''}"styles":["風格 id"],"tier":"檔次 id"}`,
    ...(kinds.length
      ? [
          `sells 先寫這裡賣的是哪一類，從這些選一個：${[...kinds, ...SELLS_REST, SELLS_NONE].join('、')}。先看賣的是什麼東西，不看燈光、氣氛或穿搭風格：花店、便利店、超市、藥妝店、餐廳這類不是做穿戴生意的地方選${SELLS_NONE}，styles 寫 []；鞋店、包店、飾品店、銀飾工作室選鞋包飾品；服飾店、古著店、精品店、百貨、商圈、夜市選綜合服飾；只賣某一類的專門店才選那一類（泳裝店選泳裝；成人情趣用品店選情趣，就算也掛著內衣）。鞋包飾品店和服飾店一樣，照價位和樣子選 1–${STYLES_MAX} 種風格。`,
        ]
      : []),
    `styles 選 1–${STYLES_MAX} 種，最像的放前面；商圈、市場這類什麼都賣的地方選幾種常見的。這裡不賣衣服、鞋包、飾品時 styles 寫 []。`,
    `風格：\n${c.styles.map((s) => `- ${s.id}（${s.name}）：${s.hint}`).join('\n')}`,
    `檔次：\n${c.tiers.map((t) => `- ${t.id}（${t.name}）：${t.hint}`).join('\n')}`,
  ].join('\n')
}

const look: CrowdDef = {
  id: SHOP_LOOK,
  kind: 'classify',
  single: true,
  save: 'shop_look',
  build(ctx, params) {
    const c = dataOf(ctx.world).catalog
    const place = str(params.place)
    const known = lookOf(ctx, place)
    if (!c || (known && !known.guess) || hereShops(ctx).some((s) => !s.opened)) return null
    const lines = placeLines(ctx, place)
    return lines.length ? { task: lookTask(c), context: lines.join('\n'), max: 1 } : null
  },
  parse(ctx, raw) {
    const c = dataOf(ctx.world).catalog
    return c ? lookFrom(c, raw) : null
  },
  fallback(ctx, params) {
    const c = dataOf(ctx.world).catalog
    return c ? [guessLook(c, placeLines(ctx, str(params.place)).join('\n'))] : []
  },
}

/** 搜尋時請 AI 補幾款 */
const SEARCH_MORE = 6
/** 搜的不是穿戴用的：算一則「看過了」（不顯示失敗），存回時不成款式 */
const NOT_WEARABLE = { none: true }

function searchTask(slots: string[]): string {
  return [
    `主角在網路商店搜尋衣物或飾品。照她搜尋的字，寫 ${SEARCH_MORE} 樣店裡有賣、而且還沒列出來的，一行一個：`,
    '{"search_wearable":true,"name":"款式名稱","price":199,"wear":"部位","style":["風格"],"exposure":0,"formality":20,"variants":["顏色或細節"],"description":"一句話"}',
    '- search_wearable 先寫，看的是「搜尋：」後面那樣東西本身，不是你這一行的款式：它是穿戴在身上的東西（衣服、鞋、包、飾品、穿環、情趣配件都算）才寫 true；電子產品和它的配件、食物、寢具、餐廚用具、書、寵物用品、清潔保養品、其他日用品都寫 false。',
    '- search_wearable 是 false 時只寫一行 {"search_wearable":false}，不要改找相近的衣物或飾品。',
    '- 要真的符合搜尋的字：顏色、材質、款式、場合都算。',
    '- name 4–10 個字，不要品牌；description 一句話，寫材質與特別的地方，不寫顏色；variants 是可以選的顏色或細節 2–4 個，每個 2–10 個字（例：墨綠滾金邊），符合搜尋的放第一個。成人的尺寸與剪裁。',
    `- wear 從這些選一個：${slots.join('、')}。`,
    '- price 是平價網購的整數元：飾品 30–150，上衣、下身 80–300，洋裝 150–400，外套、鞋 200–600。',
    '- exposure 是穿上後多露：一般 0，露腰露背 10–20，透明或幾乎全露 30–40。formality 0–100：居家 5，日常 20，上班 50，晚宴 80。',
  ].join('\n')
}

const search: CrowdDef = {
  id: SHOP_SEARCH,
  save: 'shop_found',
  build(ctx, params) {
    const shop = onlineShops(ctx).find((s) => s.id === str(params.shop))
    const slots = (ctx.query<{ name: string }[]>('wardrobe.slots') ?? []).map((s) => s.name)
    if (!shop?.search || shop.search.query !== str(params.query) || !slots.length) return null
    // 搜的就是這家或別家網店固定賣的某樣非衣物（耳機、麥克風、跳蛋）：不用補衣物
    const query = shop.search.query
    const steady = [...namedGoods(dataOf(ctx.world).shops[shop.id]?.goods ?? [], query, 'name'), ...shopHits(ctx, query).flatMap((h) => (h.named ? [h.goods] : []))]
    if (steady.length && steady.every((g) => !g.wear || g.kind === '情趣用品')) return null
    return { task: searchTask(slots), context: [`搜尋：${shop.search.query}`, `已經列出來的：${shop.search.goods.map((g) => g.name).join('、') || '（沒有）'}`].join('\n'), max: SEARCH_MORE }
  },
  // 只看那一欄：false 是沒有要補的，true 才收款式，沒寫或寫別的都不收
  parse(_ctx, raw) {
    const wearable = (raw as { search_wearable?: unknown } | null)?.search_wearable
    if (wearable === false) return NOT_WEARABLE
    return wearable === true ? foundGoods(raw) : null
  },
}

export const shopCrowds: CrowdDef[] = [look, search]
