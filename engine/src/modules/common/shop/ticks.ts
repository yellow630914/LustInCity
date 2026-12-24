// shop 的 tick（工單 §4）：時間一過訂單寫的送達時刻就送到「待收包裹」（畫面寫幾點就幾點）。

import type { ModuleContext, TickHandler } from '../../../kernel'
import { itemParams } from './commands'
import { dataOf } from './data'
import { placeName, stateOf } from './logic'

/** 送到哪：delivery.pickup → 最新的住處 → 隨身（null） */
function pickupOf(ctx: ModuleContext): string | null {
  const pickup = dataOf(ctx.world).delivery.pickup
  if (pickup) return pickup
  if (!ctx.has('housing')) return null
  const homes = ctx.query<string[]>('housing.homes') ?? []
  return homes[homes.length - 1] ?? null
}

export const shopTicks: TickHandler[] = [
  {
    id: 'shop.deliver',
    interval: 'on_time_advance',
    run(ctx, span, out) {
      const due = stateOf(ctx)
        .orders.filter((o) => o.due <= span.to)
        .sort((a, b) => a.due - b.due)
        .map((o) => structuredClone(o))
      if (!due.length) return
      const place = pickupOf(ctx)
      const containerId = place ? `parcels:${place}` : undefined
      let made = !containerId || (ctx.query<{ id: string }[]>('inventory.containers') ?? []).some((c) => c.id === containerId)
      for (const o of due) {
        const shopName = shopNameOf(ctx, o.shop)
        if (containerId && !made) {
          ctx.dispatch('add_container', { id: containerId, name: dataOf(ctx.world).delivery.container, kind: 'parcel', location: place })
          made = true
        }
        ctx.dispatch('create_item', itemParams(o.goods, o.goods.quantity, o.goods.unit, shopName, containerId))
        ctx.emit('parcel_arrived', { order: o.id, place: place ?? '', name: o.goods.name, quantity: o.goods.quantity })
        const what = `${o.goods.name}×${o.goods.quantity}`
        out.facts.push(place ? `${shopName}的包裹送到了${placeName(ctx, place)}（${what}）` : `${shopName}的包裹送到了（${what}）`)
      }
    },
  },
]

const shopNameOf = (ctx: ModuleContext, id: string) => dataOf(ctx.world).shops[id]?.name ?? id
