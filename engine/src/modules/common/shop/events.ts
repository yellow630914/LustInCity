// shop 的事件（工單 §5）。reducer 只讀 payload（payload 是凍結的，放進狀態前要複製）。

import type { GameModule } from '../../../kernel'
import { nameKey } from '../../../kernel'
import { discountText, money, placeName, shopById, slice, stateOf } from './logic'
import type { BoughtLine, Goods, Order, ShopLook, ShopState } from './types'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export const shopEvents: NonNullable<GameModule<ShopState>['events']> = {
  shop_opened: {
    // 已經有空的清單時換成新的（turn 是這一輪）
    reduce(state, e) {
      slice(state).opened[String(e.payload.place)] = { name: String(e.payload.name), goods: [], turn: e.turn }
    },
    summary: (e, ctx) => `在${placeName(ctx, String(e.payload.place))}建立了商品清單`,
    icon: 'cart',
  },
  // 店面的風格（在這裡購物之前看一眼的結果）：之後再開同一個地方不用再看
  shop_looked: {
    reduce(state, e) {
      const s = slice(state)
      s.looks = { ...s.looks, [String(e.payload.place)]: structuredClone(e.payload.look) as ShopLook }
    },
    hidden: true,
  },
  // 網購的搜尋：找到的換成新的；AI 補的接在後面（還是同一次搜尋時）
  shop_searched: {
    reduce(state, e) {
      const s = slice(state)
      s.searches = { ...s.searches, [String(e.payload.shop)]: { query: String(e.payload.query), goods: structuredClone(e.payload.goods) as Goods[] } }
    },
    hidden: true,
  },
  search_added: {
    reduce(state, e) {
      const found = slice(state).searches?.[String(e.payload.shop)]
      if (found && found.query === e.payload.query) found.goods.push(...(structuredClone(e.payload.goods) as Goods[]))
    },
    hidden: true,
  },
  // 清單多一樣：按鈕開的清單（place），或世界包的店裡買到清單沒列的（shop，05 §6.3）
  goods_stocked: {
    reduce(state, e) {
      const s = slice(state)
      if (!isObj(e.payload.goods)) return
      const goods = structuredClone(e.payload.goods) as unknown as Goods
      if (e.payload.shop) ((s.added ??= {})[String(e.payload.shop)] ??= []).push(goods)
      else s.opened[String(e.payload.place)]?.goods.push(goods)
    },
    summary(e, ctx) {
      const g = e.payload.goods as Goods
      const p = e.payload
      const name = p.shop ? shopById(ctx, String(p.shop))?.name : (stateOf(ctx).opened[String(p.place)]?.name ?? placeName(ctx, String(p.place)))
      return `${name ?? '店家'}：${g.name} ${money(ctx, g.price)}`
    },
    icon: 'cart',
    undo: (ctx, e) => void ctx.emit('goods_removed', { ...(e.payload.shop ? { shop: e.payload.shop } : { place: e.payload.place }), name: (e.payload.goods as Goods).name }),
  },
  goods_removed: {
    reduce(state, e) {
      const s = slice(state)
      const keep = (g: Goods) => nameKey(g.name) !== nameKey(String(e.payload.name))
      const added = s.added?.[String(e.payload.shop)]
      if (e.payload.shop) {
        if (added) s.added![String(e.payload.shop)] = added.filter(keep)
        return
      }
      const open = s.opened[String(e.payload.place)]
      if (open) open.goods = open.goods.filter(keep)
    },
    hidden: true,
  },
  // 這一輪結算了哪些購買（M6-WB-06：萃取提示用）。變化面板已經有花費與新物品（網購是 order_placed），這個事件不列
  goods_bought: {
    reduce(state, e) {
      const s = slice(state)
      if (s.bought?.turn !== e.turn) s.bought = { turn: e.turn, lines: [] }
      s.bought.lines.push(structuredClone(e.payload) as unknown as BoughtLine)
    },
    hidden: true,
    // 買東西是一件事：撤銷拿到的東西時，錢一起退；錢也可以單獨退
    undo: true,
  },
  order_placed: {
    reduce(state, e) {
      if (isObj(e.payload.order)) slice(state).orders.push(structuredClone(e.payload.order) as unknown as Order)
    },
    summary(e, ctx) {
      const o = e.payload.order as Order
      return `網購：${o.goods.name}${o.goods.detail ? `（${o.goods.detail}）` : ''}×${o.goods.quantity}（${money(ctx, o.total)}）`
    },
    icon: 'cart',
    undo: true,
  },
  parcel_arrived: {
    reduce(state, e) {
      const s = slice(state)
      s.orders = s.orders.filter((o) => o.id !== e.payload.order)
    },
    summary: (e) => `包裹送到：${String(e.payload.name)}×${Number(e.payload.quantity)}`,
    icon: 'cart',
  },
  price_haggled: {
    reduce(state, e) {
      const p = e.payload
      slice(state).deals[String(p.shop)] = {
        ...(p.success === true && typeof p.multiplier === 'number' ? { multiplier: p.multiplier } : {}),
        until: Number(p.until),
        at: Number(p.at),
      }
    },
    summary(e, ctx) {
      const name = shopById(ctx, String(e.payload.shop))?.name ?? '店家'
      return e.payload.success === true ? `${name}議價成功：${discountText(Number(e.payload.multiplier))}` : `${name}議價沒成功`
    },
    icon: 'cart',
  },
}
