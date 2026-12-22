// shop 的按鈕、面板、prompt（工單 §6、§7）。

import type { ActionDef, ModuleContext, PanelDef, PanelRow, PanelSection, PromptFragment } from '../../../kernel'
import { nameKey } from '../../../kernel'
import { dataOf } from './data'
import { activeDeal, discountText, hereShops, isOpenNow, listName, listPlaces, money, onlineShops, stateOf, timeText, unitOf, within } from './logic'
import { PROMPT_GOODS_MAX, type ShopView } from './types'

// ---- 動作：在這裡購物 ----

const hasShopHere = (ctx: ModuleContext) => hereShops(ctx).some((s) => !s.opened)

/** 上層、底下有商品清單時的說明（只是提示，不擋；INV-57） */
function openHint(ctx: ModuleContext): string | null {
  const here = ctx.state.locationId
  const places = listPlaces(ctx).filter((p) => p !== here)
  const parts: string[] = []
  const upper = (ctx.query<string[]>('core.space.ancestors', here) ?? []).find((a) => places.includes(a))
  if (upper) parts.push(`上層「${listName(ctx, upper)}」已有商品清單（照樣可以建）`)
  const below = places.filter((p) => within(ctx, p, here))
  if (below.length) parts.push(`底下有 ${below.length} 個地方有商品清單（照樣可以建）`)
  return parts.length ? parts.join('；') : null
}

export const shopActions: ActionDef[] = [
  {
    id: 'shop.open',
    label: '在這裡購物',
    command: 'open_shop',
    icon: 'cart',
    order: 31,
    // 標籤只是顯示條件（INV-56）；open_shop 的驗證不讀標籤
    when(ctx) {
      if (hasShopHere(ctx) || (stateOf(ctx).opened[ctx.state.locationId]?.goods.length ?? 0) > 0) return false
      const tags = (ctx.query<string[]>('core.space.tags', ctx.state.locationId) ?? []).map(nameKey)
      return dataOf(ctx.world).openTags.some((t) => tags.includes(nameKey(t)))
    },
    hint: openHint,
  },
]

// ---- 面板 ----

const dealNote = (ctx: ModuleContext, shop: ShopView) => {
  const d = activeDeal(ctx, shop.id)
  return d ? `議價：${discountText(d.multiplier)}（到${timeText(d.until)}）` : null
}

function goodsRows(ctx: ModuleContext, shop: ShopView, button: string): PanelRow[] {
  return shop.goods.map((g) => ({
    id: `g:${g.name}`,
    label: g.name,
    text: money(ctx, unitOf(ctx, shop, g)),
    ...(g.description ? { sub: g.description } : {}),
    buttons: [{ label: button, command: 'buy', params: { shop: shop.id, item: g.name } }],
  }))
}

function hereSections(ctx: ModuleContext): PanelSection[] {
  return hereShops(ctx).map((shop) => {
    const note = [ctx.has('hours') ? (isOpenNow(ctx, shop) ? '營業中' : '沒開') : null, dealNote(ctx, shop)].filter(Boolean).join('｜')
    const rows: PanelRow[] = shop.goods.length
      ? goodsRows(ctx, shop, '買')
      : [{ id: 'empty', label: '還沒有記下商品：再按一次「在這裡購物」', muted: true }]
    return { id: shop.id, title: shop.name, ...(note ? { note } : {}), rows }
  })
}

function onlineSections(ctx: ModuleContext): PanelSection[] {
  const out: PanelSection[] = onlineShops(ctx).map((shop) => ({ id: shop.id, title: shop.name, rows: goodsRows(ctx, shop, '下單') }))
  const orders = stateOf(ctx).orders
  if (orders.length)
    out.push({
      id: 'orders',
      title: '配送中',
      rows: orders.map((o) => ({ id: o.id, label: `${o.goods.name}×${o.goods.quantity}`, text: `預計${timeText(o.due)}送到` })),
    })
  return out
}

export const shopPanels: PanelDef[] = [
  { id: 'shop.here', title: '這裡的店', icon: 'store', order: 10, tab: 'shopping', when: (ctx) => hereShops(ctx).length > 0, render: hereSections },
  {
    id: 'shop.online',
    title: '網購',
    icon: 'cart',
    order: 20,
    tab: 'shopping',
    when: (ctx) => onlineShops(ctx).length > 0 || stateOf(ctx).orders.length > 0,
    render: onlineSections,
  },
]

// ---- prompt ----

/** withId：意圖解析要看到店的 id（正文不用） */
function hereLines(ctx: ModuleContext, withId = false): string[] {
  const out: string[] = []
  for (const shop of hereShops(ctx)) {
    if (!shop.goods.length) continue
    const open = ctx.has('hours') ? `（${isOpenNow(ctx, shop) ? '營業中' : '沒開'}）` : ''
    const goods = shop.goods.slice(0, PROMPT_GOODS_MAX).map((g) => `${g.name} ${money(ctx, unitOf(ctx, shop, g))}`)
    out.push(`這裡的店：${shop.name}${withId ? `〔${shop.id}〕` : ''}${open}——${goods.join('、')}`)
    const d = activeDeal(ctx, shop.id)
    if (d) out.push(`${shop.name}打 ${discountText(d.multiplier)}（到${timeText(d.until)}）`)
  }
  return out
}

const orderLines = (ctx: ModuleContext) => stateOf(ctx).orders.map((o) => `網購配送中：${o.goods.name}×${o.goods.quantity}（預計${timeText(o.due)}送到）`)

const join = (lines: string[]) => (lines.length ? lines.join('\n') : null)

const NARRATION_NOTE = '價格照「這裡的店」；折扣只照判定摘要寫，不要自己給折扣。'

const intentNote = (ctx: ModuleContext) => {
  const online = onlineShops(ctx)
  const net = online.length ? `網購才寫 shop（網路商店：${online.map((s) => `${s.name}〔${s.id}〕`).join('、')}）` : ''
  const note = hereShops(ctx).length ? `實體店不寫 shop（就是所在的店，shop 不是地點 id）${net ? `；${net}` : ''}` : net
  return `玩家說要買這裡賣的東西 → buy（item 照「這裡的店」的名稱、quantity 照玩家說的）${note ? `；${note}` : ''}。玩家跟老闆殺價、說自己是熟客要便宜 → haggle（結果由遊戲判定）。`
}

export const shopPrompt: PromptFragment[] = [
  {
    id: 'shop.state',
    title: '商店',
    placement: 'state',
    tasks: ['narration'],
    order: 44,
    render(ctx) {
      const here = hereLines(ctx)
      return join([...here, ...orderLines(ctx), ...(here.length ? [NARRATION_NOTE] : [])])
    },
  },
  {
    id: 'shop.state.intent',
    title: '商店',
    placement: 'state',
    tasks: ['intent'],
    order: 44,
    render(ctx) {
      const here = hereLines(ctx, true)
      const hasShop = hereShops(ctx).length > 0 || onlineShops(ctx).length > 0
      return join([...here, ...orderLines(ctx), ...(hasShop ? [intentNote(ctx)] : [])])
    },
  },
  {
    id: 'shop.stocking',
    title: '逛店',
    placement: 'state',
    tasks: ['extraction'],
    order: 44,
    render(ctx) {
      const here = ctx.state.locationId
      const open = stateOf(ctx).opened[here]
      if (!open || open.turn !== ctx.state.turn) return null
      return `主角這一輪在${open.name}逛：正文寫到的每樣商品送一個 stock_goods（name、price 元、kind、一句 description），最多 ${dataOf(ctx.world).maxGoods} 樣；price 寫整數元（正文有角、分的先四捨五入），每樣只寫一個價格`
    },
  },
]
