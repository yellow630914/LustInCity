// shop：商店（05 章 §2、§6；04 章 §6.5；06 章 §2；01 章 §3.6；ADR 0045 §5–§8；INV-57、INV-76～78；工單 M6-shop）。
//
// - 兩種清單：世界包的店（world.modules.shop.shops；實體店有地點、網路商店沒有）與玩家按「在這裡購物」建立的清單（open_shop，只有介面；
//   那一輪的正文寫出商品與價格，萃取用 stock_goods 記下，之後固定）。店不是實體種類，用店 id 與店名找。
// - 買東西：標價 × 議價倍率由引擎算；錢夠不夠先問 economy.canPay；付款一律用後續指令 charge；大額（≥ economy.majorAmount）是 buy 本身的確認。
//   實體店當場拿到（create_item）；網路商店下單後固定時數送到「待收包裹」（tick）。
// - 議價是判定的行動（只有意圖解析）：機率與倍率由引擎算，正文照判定寫。
// - 服裝庫（world.modules.shop.catalog；05 §6.6）：按「在這裡購物」時先請便宜的 AI 看店面是哪種風格（shop.look），引擎依風格與檔次挑一批給正文參考；
//   網路商店的 rotate 每一期換一批（種子與期數決定，不呼叫 AI）。
// - 不做：庫存與補貨、收購、二手、試穿、尺寸落差、退貨、場景模式（ADR 0045 §5、§7）。
// - 貢獻：placeFeatures（有清單的地點 → shop；世界包 featureTags.shop 換成「商店」標籤）。
// 不 import 其他模組：只用查詢（economy、inventory、hours、housing、relations、core.space）與後續指令（charge、create_item、add_container、adjust_relation）。

import type { GameModule } from '../../../kernel'
import { toyNamed } from './catalog'
import { heldPurchases, shopCommands } from './commands'
import { shopCrowds } from './crowd'
import { dataOf, shopDataProblems } from './data'
import { shopEvents } from './events'
import { shopLists } from './lists'
import { allShops, copy, emptyState, hereShops, onlineShops, stateOf, unitOf, activeDeal } from './logic'
import { shopActions, shopPanels, shopPrompt } from './present'
import { shopTicks } from './ticks'
import { SHOP_ID, type ShopState } from './types'

export { SHOP_ID } from './types'
export type { Goods, Order, ShopData, ShopDef, ShopState } from './types'

export const shopModule: GameModule<ShopState> = {
  id: SHOP_ID,
  extractionGroup: 'deals',
  name: '商店',
  tier: 'common',
  chapter: '05 章 §6',
  dependencies: ['economy', 'inventory'],

  initState: () => emptyState(),
  checkData: shopDataProblems,
  lists: shopLists,
  events: shopEvents,
  commands: shopCommands,
  ticks: shopTicks,
  actions: shopActions,
  prompt: shopPrompt,
  crowd: shopCrowds,

  queries: {
    /** () → 這裡的店 id */
    here: (ctx) => hereShops(ctx).map((s) => s.id),
    /** () → 網路商店的 id */
    online: (ctx) => onlineShops(ctx).map((s) => s.id),
    /** (店 id) → { id, name, location?, online, owner?, goods: (Goods & { unit })[], deal? } 或 null（複本） */
    get(ctx, id) {
      const s = allShops(ctx).find((x) => x.id === String(id))
      if (!s) return null
      const deal = activeDeal(ctx, s.id)
      return copy({
        id: s.id,
        name: s.name,
        ...(s.location ? { location: s.location } : {}),
        online: s.online,
        ...(s.owner ? { owner: s.owner } : {}),
        goods: s.goods.map((g) => ({ ...g, unit: unitOf(ctx, s, g) })),
        ...(deal ? { deal } : {}),
      })
    },
    /** (物品名稱) → 名稱對得上世界資料裡哪一款情趣用品 { use, wear?, power? }，沒有是 null（正文建物品時補欄位） */
    toy: (ctx, name) => toyNamed(Object.values(dataOf(ctx.world).shops), dataOf(ctx.world).catalog, String(name)),
    /** () → 配送中的訂單（複本） */
    orders: (ctx) => copy(stateOf(ctx).orders),
  },

  contributes: {
    /** economy 收集：還在問要不要買、或剛說不買的東西要多少錢 */
    heldMoney: (ctx, cards) => heldPurchases(ctx, cards as { command: { type: string; params: Record<string, unknown> }; refused: boolean; event?: string }[]),
    /** core.space 收集：有清單的地點（世界包的實體店、按鈕開的清單）→ shop */
    placeFeatures: (ctx, locId: unknown) => {
      const id = String(locId)
      return allShops(ctx).some((s) => s.location === id) ? ['shop'] : []
    },
  },

  // 分頁（ADR 0035）：商店的面板放「購物」；魔都迷途的世界包用 tabs.assign 把網購放進手機
  tabs: [{ id: 'shopping', title: '購物', icon: 'cart', order: 32 }],
  panels: shopPanels,
}

