// shop 的按鈕、面板、prompt（工單 §6、§7）。

import type { ActionDef, ModuleContext, PanelDef, PanelRow, PanelSection, PromptFragment } from '../../../kernel'
import { nameKey } from '../../../kernel'
import { SHOP_LOOK, SHOP_SEARCH } from './crowd'
import { dataOf } from './data'
import { shopHits } from './find'
import { activeDeal, allShops, discountText, hereShops, isOpenNow, listName, listPlaces, money, onlineShops, ownGoods, stateOf, timeText, unitOf, within } from './logic'
import { GOODS_ABOUT_MAX, PROMPT_GOODS_MAX, type Goods, type Order, type ShopView } from './types'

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
    prepare: SHOP_LOOK,
    params: (ctx) => ({ place: ctx.state.locationId }),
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

const orderName = (o: Order) => `${o.goods.name}${o.goods.detail ? `（${o.goods.detail}）` : ''}×${o.goods.quantity}`

const dealNote = (ctx: ModuleContext, shop: ShopView) => {
  const d = activeDeal(ctx, shop.id)
  return d ? `議價：${discountText(d.multiplier)}（到${timeText(d.until)}）` : null
}

function goodsRows(ctx: ModuleContext, shop: ShopView, button: string, goods = shop.goods): PanelRow[] {
  return goods.map((g) => ({
    id: `g:${g.name}`,
    name: g.name,
    label: g.name,
    text: money(ctx, unitOf(ctx, shop, g)),
    ...(g.description || g.variants?.length ? { sub: `${g.description ?? ''}${g.variants?.length ? `（${g.variants.join('／')}）` : ''}` } : {}),
    buttons: [
      {
        label: button,
        command: 'buy',
        params: { shop: shop.id, item: g.name },
        // 衣物先問顏色或細節：點預設、自己寫，或不填
        ...(g.wear || g.variants?.length ? { ask: { param: 'detail', label: '顏色或細節', placeholder: '自己寫顏色或細節（可以不填）', optional: true, ...(g.variants?.length ? { options: [...g.variants] } : {}) } } : {}),
      },
    ],
  }))
}

/** 清單外的商品：改價、刪掉（面板打開「編輯」時顯示） */
const editButtons = (shop: ShopView, g: Goods) => [
  { label: '改價', command: 'edit_goods', params: { shop: shop.id, name: g.name }, ask: { param: 'price', label: '單價', kind: 'number' as const, value: String(g.price) } },
  { label: '刪掉', command: 'edit_goods', params: { shop: shop.id, name: g.name, remove: true } },
]

function hereSections(ctx: ModuleContext): PanelSection[] {
  return hereShops(ctx).map((shop) => {
    const note = [ctx.has('hours') ? (isOpenNow(ctx, shop) ? '營業中' : '沒開') : null, dealNote(ctx, shop)].filter(Boolean).join('｜')
    const rows: PanelRow[] = shop.goods.length
      ? goodsRows(ctx, shop, '買').map((r, i) => (ownGoods(ctx, shop).includes(shop.goods[i]!) ? { ...r, buttons: [...r.buttons!, ...editButtons(shop, shop.goods[i]!)] } : r))
      : [{ id: 'empty', label: '還沒有記下商品：再按一次「在這裡購物」', muted: true }]
    return { id: shop.id, title: shop.name, ...(note ? { note } : {}), rows }
  })
}

/** 只因為搜尋才出現的（不是固定商品、也不是這一期的） */
const onlySearched = (shop: ShopView, g: Goods) => !!shop.search?.goods.includes(g)

/** 固定的商品：有寫用法的（情趣用品）分開列、收合起來 */
function steadySections(ctx: ModuleContext, shop: ShopView, steady: Goods[]): PanelSection[] {
  const uses = [...new Set(steady.map((g) => g.use ?? ''))]
  return uses.map((use) => ({
    id: use ? `${shop.id}:${use}` : shop.id,
    title: use ? `${shop.name}｜${use}` : shop.name,
    // 沒有推薦與搜尋的店、分用法的商品：收合起來，清單才不會太長
    ...(use || !dataOf(ctx.world).catalog?.rotate[shop.id] ? { collapsed: true } : {}),
    rows: goodsRows(ctx, shop, '下單', steady.filter((g) => (g.use ?? '') === use)),
  }))
}

function onlineSections(ctx: ModuleContext): PanelSection[] {
  const out: PanelSection[] = onlineShops(ctx).flatMap((shop) => {
    const fresh = shop.fresh ?? []
    // 這一期的放前面，固定的在後
    const steady = shop.goods.filter((g) => !fresh.includes(g) && !onlySearched(shop, g))
    const search = shop.search
    // 搜尋到的在這個清單裡的寫法（價格、名稱和下單時一樣）
    const found = search?.goods.map((g) => shop.goods.find((x) => nameKey(x.name) === nameKey(g.name)) ?? g) ?? []
    // 各家網店固定賣的，對得到的排在衣物前面；別家的寫出店名
    const hits = search ? shopHits(ctx, search.query) : []
    const hitRows = hits.flatMap((h) => goodsRows(ctx, h.shop, '下單', [h.goods]).map((r) => (h.shop.id === shop.id ? r : { ...r, tags: [h.shop.name] })))
    const total = found.length + hits.length
    const box: PanelRow = {
      id: 'search',
      text: search ? (total ? `「${search.query}」找到 ${total} 款` : `沒有找到「${search.query}」`) : '想找什麼',
      buttons: [{ label: '搜尋', command: 'shop_search', params: { shop: shop.id }, then: SHOP_SEARCH, ask: { param: 'query', label: '找什麼', kind: 'text', placeholder: '例：紅色 旗袍、貓貓內衣、跳蛋、麥克風' } }],
    }
    return [
      ...(dataOf(ctx.world).catalog?.rotate[shop.id] ? [{ id: `${shop.id}:search`, title: `${shop.name}｜搜尋`, rows: [box, ...hitRows, ...goodsRows(ctx, shop, '下單', found)] }] : []),
      ...(fresh.length ? [{ id: `${shop.id}:fresh`, title: `${shop.name}｜本週推薦`, rows: goodsRows(ctx, shop, '下單', fresh) }] : []),
      ...steadySections(ctx, shop, steady),
    ]
  })
  const orders = stateOf(ctx).orders
  if (orders.length)
    out.push({
      id: 'orders',
      title: '配送中',
      rows: orders.map((o) => ({ id: o.id, label: orderName(o), text: `預計${timeText(o.due)}送到` })),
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
    // 放在裝置裡時（ADR 0052）：底列；不在手上時不能下單
    group: 'dock',
    online: true,
    when: (ctx) => onlineShops(ctx).length > 0 || stateOf(ctx).orders.length > 0,
    render: onlineSections,
  },
]

// ---- prompt ----

/**
 * 清單上的一樣商品。議價有效時價格已經是折後價：把原價寫在旁邊、不另寫「打幾折」，
 * 不然正文會拿折後價再打一次（M6-WB-04）
 */
function goodsText(ctx: ModuleContext, shop: ShopView, g: Goods): string {
  const unit = unitOf(ctx, shop, g)
  const note = unit < g.price ? `（原價 ${money(ctx, g.price)}，已含折扣）` : ''
  return `${g.name} ${money(ctx, unit)}${note}${aboutText(g)}`
}

/** 給 AI 的商品說明（一盒幾個、一袋多重寫在這裡；AI-113）。一樣最多 GOODS_ABOUT_MAX 個字 */
function aboutText(g: Goods): string {
  const about = [...(g.description ?? '').trim().replace(/。$/, '')]
  if (!about.length) return ''
  return `（${about.length > GOODS_ABOUT_MAX ? `${about.slice(0, GOODS_ABOUT_MAX).join('')}…` : about.join('')}）`
}

/** 別處的店最多列幾家（每家最多 PROMPT_GOODS_MAX 樣） */
const AWAY_SHOPS_MAX = 2

/** 不在任何店裡時接在「別處的店」後面：走過去再買沒賣的，也要送 buy，玩家才看得到結果 */
const AWAY_NOTE = '去別處的店：先 move 到那裡，玩家說要買的每樣都送 buy（清單沒有、那種店通常會賣的寫 price）。'

/**
 * 不在這裡的店：這一輪提到哪家店的商品（有說明的），那家店的清單整份給意圖解析（提到的排前面）。
 * 只列提到的那一樣，AI 會以為別樣沒賣，改用 spend、create_item 自己編
 */
function awayLines(ctx: ModuleContext): string[] {
  const mentioned = (g: Goods) => ctx.query<boolean>('core.turn.mentions', [g.name]) === true
  return allShops(ctx)
    .filter((shop) => shop.location !== ctx.state.locationId && shop.goods.some((g) => g.description && mentioned(g)))
    .slice(0, AWAY_SHOPS_MAX)
    .map((shop) => {
      const goods = [...shop.goods].sort((a, b) => Number(mentioned(b)) - Number(mentioned(a))).slice(0, PROMPT_GOODS_MAX)
      return `${shop.online ? '網店' : '別處的店'}：${shop.name}——${goods.map((g) => goodsText(ctx, shop, g)).join('、')}`
    })
}

/** withId：意圖解析要看到店的 id（正文不用） */
/** withId：給意圖解析的，帶店的 id 與每一款的顏色（只說顏色的買法才對得到，AI-107） */
function hereLines(ctx: ModuleContext, withId = false): string[] {
  const out: string[] = []
  for (const shop of hereShops(ctx)) {
    if (!shop.goods.length) continue
    const open = ctx.has('hours') ? `（${isOpenNow(ctx, shop) ? '營業中' : '沒開'}）` : ''
    const goods = shop.goods.slice(0, PROMPT_GOODS_MAX).map((g) => goodsText(ctx, shop, g) + (withId && g.variants?.length ? `（${g.variants.join('／')}）` : ''))
    out.push(`這裡的店：${shop.name}${withId ? `〔${shop.id}〕` : ''}${open}——${goods.join('、')}`)
    const d = activeDeal(ctx, shop.id)
    if (d) out.push(`${shop.name}的議價有效到${timeText(d.until)}`)
  }
  return out
}

const orderLines = (ctx: ModuleContext) => stateOf(ctx).orders.map((o) => `網購配送中：${orderName(o)}（預計${timeText(o.due)}送到）`)

const join = (lines: string[]) => (lines.length ? lines.join('\n') : null)

const NARRATION_NOTE = '價格照「這裡的店」；折扣只照判定摘要寫，不要自己給折扣。'
/** 只在清單上有折後價時接在 NARRATION_NOTE 後面 */
const DISCOUNTED_NOTE = '價格已含議價折扣，不要再打折。'

/** 打字購買時意圖解析在 buy 之外又送 create_item、spend，物品變兩份、錢扣兩次（M6-WB-08） */
const BUY_COVERS = 'buy 已經包含付錢（刷卡、微信都算）與拿到東西：同一筆不要再送 create_item、spend。'

/**
 * 這裡沒有登記的店（M8-WB-12：櫃台買東西，AI 把地點 id 填進 buy 的 shop，整筆被擋）：改用 spend。
 * 「這一輪才新建的地點……交給正文寫」是試過的原文（AI-04），其餘幾句未試寫
 */
const noShopNote = (online: ShopView[]) =>
  `這裡沒有登記的店：玩家在這裡買東西（櫃台、攤子之類）而且說了價錢 → spend（amount 照玩家說的、what 寫買了什麼）；沒說價錢就不送。不要在這裡用 buy。這一輪才新建的地點、沒有登記的攤子也一樣；玩家在這種地方殺價不送 haggle，成不成、多少錢交給正文寫。${
    online.length ? `網購才用 buy，shop 寫網路商店：${online.map((s) => `${s.name}〔${s.id}〕`).join('、')}。${BUY_COVERS}` : ''
  }`

const intentNote = (ctx: ModuleContext) => {
  const online = onlineShops(ctx)
  if (!hereShops(ctx).length) return noShopNote(online)
  const net = online.length ? `網購才寫 shop（網路商店：${online.map((s) => `${s.name}〔${s.id}〕`).join('、')}）` : ''
  const note = `實體店不寫 shop（就是所在的店，shop 不是地點 id）${net ? `；${net}` : ''}`
  // 買到才記下的商品照名稱＋份量認（05 §6.3）：清單上有時才提
  const extra = hereShops(ctx).flatMap((s) => s.goods.filter((g) => g.extra && g.description).map((g) => `「${g.name}」`))
  const portions = extra.length ? `${extra.join('')}的份量照括號寫的；玩家要別的份量時照樣 buy，寫 description（要的那一份）與 price。` : ''
  return `${portions}玩家說要買東西 → buy（item 照「這裡的店」的名稱、quantity 照玩家說的）。「這裡的店」沒列的（別處有賣也算）照樣送 buy、就在這裡買：這種店通常會賣就要寫 price，不會賣的（超市的機車）不寫。不寫別處的 shop、不 move（玩家自己說要去才去）。${note}。${BUY_COVERS}玩家跟老闆殺價、說自己是熟客要便宜 → haggle（結果由遊戲判定）。`
}

/**
 * 這一輪 buy 已經結算的購買（M6-WB-06）：萃取照正文把同一筆再記成 create_item、spend，物品變兩份、錢可能扣兩次。
 * 只寫在提示詞，程式不擋同名物品或同金額花費（使用者決定 2026-12-22）。網購的東西還沒到，寫法分開
 */
function boughtText(ctx: ModuleContext): string | null {
  const bought = stateOf(ctx).bought
  if (!bought || bought.turn !== ctx.state.turn) return null
  const lines = bought.lines.map((l) => {
    const about = allShops(ctx)
      .find((s) => s.name === l.shop)
      ?.goods.find((g) => g.name === l.name)
    const what = `${l.name}×${l.quantity}（${money(ctx, l.total)}）`
    const one = about?.description ? `（一份＝${aboutText(about).slice(1, -1)}）` : ''
    return l.delivery ? `- 在${l.shop}下單了${what}：錢已扣，東西還沒到（之後由遊戲送到）${one}` : `- 在${l.shop}買了${what}：錢已扣，東西已經給主角${one}`
  })
  const used = bought.lines.some((l) => !l.delivery) ? '正文寫到剛買的東西當場吃掉、喝掉時只送 use_item。' : ''
  return [
    '這一輪的購買遊戲已經記好，下面這幾筆不要再送 create_item、spend：',
    ...lines,
    `正文寫的付錢、包裝、遞過來、收下、提著，都是同一筆。${used}正文裡另外又花的別的錢、拿到的別的東西照常記。`,
  ].join('\n')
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
      const discounted = hereShops(ctx).some((s) => s.goods.length && activeDeal(ctx, s.id))
      return join([...here, ...orderLines(ctx), ...(here.length ? [NARRATION_NOTE + (discounted ? DISCOUNTED_NOTE : '')] : [])])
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
      const away = awayLines(ctx)
      return join([...here, ...away, ...(away.length && !hereShops(ctx).length ? [AWAY_NOTE] : []), ...orderLines(ctx), ...(allShops(ctx).length ? [intentNote(ctx)] : [])])
    },
  },
  {
    id: 'shop.bought',
    group: 'deals',
    title: '已經結算的購買',
    placement: 'state',
    tasks: ['extraction'],
    order: 44,
    render: boughtText,
  },
  {
    id: 'shop.stocking',
    group: 'deals',
    title: '逛店',
    placement: 'state',
    tasks: ['extraction'],
    order: 44,
    render(ctx) {
      const here = ctx.state.locationId
      const open = stateOf(ctx).opened[here]
      if (!open || open.turn !== ctx.state.turn) return null
      return `主角這一輪在${open.name}逛：正文寫到的每樣商品送一個 stock_goods（name、price 元、kind、一句 description；衣物另外寫 wear 穿在哪裡（照「穿著部位」）與 style 風格，有寫顏色或細節時寫 variants；情趣用品另外寫 use 穿戴／手持／大件、power 有／沒有開關，穿戴的也寫 wear），最多 ${dataOf(ctx.world).maxGoods} 樣；price 寫整數元（正文有角、分的先四捨五入），每樣只寫一個價格`
    },
  },
]
