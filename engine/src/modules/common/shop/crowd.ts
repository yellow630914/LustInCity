// 看一眼店面（05 §6.6）：按「在這裡購物」時、那一輪開始前，請便宜的 AI 從服裝庫的風格與檔次裡選。看過的地方不再看。
// 失敗、看不懂時照店名與描述裡的字猜；猜不到就是空的，那一輪照舊由正文自己想商品。

import type { CrowdDef, ModuleContext } from '../../../kernel'
import { guessLook, lookFrom, STYLES_MAX, type Catalog } from './catalog'
import { dataOf } from './data'
import { hereShops, lookOf, str } from './logic'

export const SHOP_LOOK = 'shop.look'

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

export const shopCrowds: CrowdDef[] = [look]
