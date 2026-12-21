// shop 的事件（工單 §5）。reducer 只讀 payload（payload 是凍結的，放進狀態前要複製）。

import type { GameModule } from '../../../kernel'
import { nameKey } from '../../../kernel'
import { discountText, money, placeName, shopById, slice, stateOf } from './logic'
import type { Goods, Order, ShopState } from './types'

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
  goods_stocked: {
    reduce(state, e) {
      const open = slice(state).opened[String(e.payload.place)]
      if (open && isObj(e.payload.goods)) open.goods.push(structuredClone(e.payload.goods) as unknown as Goods)
    },
    summary(e, ctx) {
      const g = e.payload.goods as Goods
      return `${stateOf(ctx).opened[String(e.payload.place)]?.name ?? placeName(ctx, String(e.payload.place))}：${g.name} ${money(ctx, g.price)}`
    },
    icon: 'cart',
    undo: (ctx, e) => void ctx.emit('goods_removed', { place: e.payload.place, name: (e.payload.goods as Goods).name }),
  },
  goods_removed: {
    reduce(state, e) {
      const open = slice(state).opened[String(e.payload.place)]
      if (open) open.goods = open.goods.filter((g) => nameKey(g.name) !== nameKey(String(e.payload.name)))
    },
    hidden: true,
  },
  order_placed: {
    reduce(state, e) {
      if (isObj(e.payload.order)) slice(state).orders.push(structuredClone(e.payload.order) as unknown as Order)
    },
    summary(e, ctx) {
      const o = e.payload.order as Order
      return `網購：${o.goods.name}×${o.goods.quantity}（${money(ctx, o.total)}）`
    },
    icon: 'cart',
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
