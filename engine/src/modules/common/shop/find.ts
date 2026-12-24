// 網購搜尋的另一半（05 §6.6）：各家網路商店的固定商品裡找得到的。畫面時算，不存狀態。
// 衣物從服裝庫抽，在 catalog.ts 的 searchCatalog。

import type { ModuleContext } from '../../../kernel'
import { nameKey } from '../../../kernel'
import { onlineShops } from './logic'
import type { Goods, ShopView } from './types'

/** 一次最多列幾樣 */
const HITS_MAX = 12

export interface ShopHit {
  shop: ShopView
  goods: Goods
  /** 名稱（或種類）就對得到；否則只有描述對得到 */
  named: boolean
}

/**
 * 每個字都要對得到：名稱、種類、用法對到的在前，靠描述對到的在後。只寫顏色（「紅色」）時不找，不然會列出一堆不相干的。
 * 這一期推薦與搜尋抽到的衣物不算在內
 */
export function shopHits(ctx: ModuleContext, query: string): ShopHit[] {
  const terms = query
    .replace(/色/g, '色 ')
    .split(/[\s,，、。/的]+/)
    .map(nameKey)
    .filter((t) => t && !(t.length > 1 && t.endsWith('色')))
  if (!terms.length) return []
  const hits = onlineShops(ctx).flatMap((shop) => {
    const skip = new Set([...(shop.fresh ?? []), ...(shop.search?.goods ?? [])].map((g) => nameKey(g.name)))
    return shop.goods.flatMap((goods): ShopHit[] => {
      if (skip.has(nameKey(goods.name))) return []
      const own = nameKey([goods.name, goods.kind === '情趣用品' ? goods.kind : '', goods.use ?? ''].join(' '))
      const all = `${own} ${nameKey(goods.description ?? '')}`
      return terms.every((t) => all.includes(t)) ? [{ shop, goods, named: terms.every((t) => own.includes(t)) }] : []
    })
  })
  return [...hits.filter((h) => h.named), ...hits.filter((h) => !h.named)].slice(0, HITS_MAX)
}
