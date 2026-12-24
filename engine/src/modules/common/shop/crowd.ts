// 看一眼店面（05 §6.6）：按「在這裡購物」時、那一輪開始前，請便宜的 AI 從服裝庫的風格與檔次裡選。看過的地方不再看。
// 失敗、看不懂時照店名與描述裡的字猜；猜不到就是空的，那一輪照舊由正文自己想商品。

import type { CrowdDef, ModuleContext } from '../../../kernel'
import { guessLook, lookFrom, STYLES_MAX, type Catalog } from './catalog'
import { dataOf } from './data'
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
  return [
    '主角走進一個地方買東西。照下面的資料，判斷這裡賣的衣服是哪種風格、哪個檔次，寫一行：',
    '{"styles":["風格 id"],"tier":"檔次 id"}',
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

function searchTask(slots: string[]): string {
  return [
    `主角在網路商店搜尋衣物或飾品。照她搜尋的字，寫 ${SEARCH_MORE} 樣店裡有賣、而且還沒列出來的，一行一個：`,
    '{"name":"款式名稱","price":199,"wear":"部位","style":["風格"],"exposure":0,"formality":20,"variants":["顏色或細節"],"description":"一句話"}',
    '- 要真的符合搜尋的字：顏色、材質、款式、場合都算。搜尋的不是穿戴在身上的東西時，一行都不要寫。',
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
    return { task: searchTask(slots), context: [`搜尋：${shop.search.query}`, `已經列出來的：${shop.search.goods.map((g) => g.name).join('、') || '（沒有）'}`].join('\n'), max: SEARCH_MORE }
  },
  parse: (_ctx, raw) => foundGoods(raw),
}

export const shopCrowds: CrowdDef[] = [look, search]
