// inventory：物品（05 章 §2–§3；工單 M3-inventory；ADR 0030、0031 §1、§2、§12）。題材模組，不寫世界觀名詞。
//
// - 定義與實例分離：目錄（world.modules.inventory.items）是定義，狀態裡的 ItemInstance 是實例（可以沒有目錄的 def：敘事物品）。
// - 容器：隨身（CARRIED，隨時可用）加上有地點的容器（衣櫃、倉庫、「這裡」）；人在那個地點才能存取。
//   穿在身上的東西一律在隨身：換上時由衣櫃送 move_item 搬到隨身（這個模組不認得衣櫃，只經由貢獻點 itemStatus 收「穿著中」）。
// - 新物品（L3 create_item）：名稱符合目錄就用目錄定義；目錄物品有 SAFE_COMPONENTS 以外的組件（門禁、證據、設備）時拒絕——
//   會改變規則判定的東西要由對應的系統取得（結構，INV-50）。價格與數量沒有故事上的上限，照正文與主角的處境估（寫在提示詞）。
// - 衣物的狀況是「標記」（濕了、髒了、破了；資料 marks 可以讓某種標記幾小時後自己消失，或標示洗了會消失），不是數值。
// - 萃取記錄的指令不做合理性檢查（正文寫出來就是結果）；萃取引起的後續指令（衣櫃送的 move_item）也一樣。
//
// 貢獻點 itemStatus（這個模組收集；ADR 0030）：
//   參數：itemId（物品實例 id）。值：{ text: string; hideInCarried?: boolean }。
//   text 是物品名稱後面的附註（例：「穿著中」），進萃取名單的 hint、prompt 與面板；hideInCarried 為 true 的物品
//   （穿在身上的）不在 prompt 的「隨身：……」重複列出（由貢獻者自己寫）。形狀不對的值略過。
//
// 查詢（其他模組用「inventory.名稱」呼叫；回傳複本）：
//   items → ItemInstance[]；item(id) → ItemInstance | null；containers → Container[]；here → 目前可存取的容器；
//   accessible(itemId)、containerAccessible(containerId) → boolean；
//   components(itemId) → 目錄與實例合起來的組件（實例的覆蓋目錄的）| null；
//   marks(itemId) → { kind, name, note?, washable }[]；find(ref) → 物品 id | null（id、名稱、別名；同名取可存取的第一件）。
//
// 事件：container_created、item_created、item_used、item_moved、item_removed、item_given、item_restored、item_marked、
//   item_mark_cleared、item_mark_expired、item_unpaid（payload 見 events.ts）。
// 指令：create_item（L3）、use_item、move_item、discard_item、give_item（L1）、mark_item、clear_item_mark（L2）。
// 只限系統的指令（M5-support；INV-70；合約與住處用）：grant_item（目錄物品，任何組件都可以，記 ref）、revoke_item（依 ref 收回）、
//   add_container、remove_container（裡面的物品搬到另一個容器）；事件 item_granted、container_removed。意圖解析、萃取、介面都不能送，
//   所以敘事發不了門禁卡（INV-50 的 create_item 限制照舊）。

import type { ConfirmationRequest, GameModule, ModuleContext } from '../../../kernel'
import { containerAccessible, componentsOf, itemAccessible, marksOf, resolveItem, stateOf } from './access'
import { inventoryCommands } from './commands'
import { CARRIED_NAME, defOf, inventoryDataProblems, startOf } from './data'
import { inventoryEvents } from './events'
import { inventoryExtraction, inventoryPanel, inventoryPrompt, inventoryTabs, itemKind } from './present'
import { CARRIED, INVENTORY_ID } from './types'
import type { Container, InventoryState, ItemInstance } from './types'

export { CARRIED, INVENTORY_ID, ITEM_STATUS_POINT, SAFE_COMPONENTS } from './types'
export type {
  ConsumableComponent,
  Container,
  InventoryData,
  InventoryState,
  ItemDef,
  ItemInstance,
  ItemMark,
  ItemStatus,
  MarkDef,
  WearableComponent,
} from './types'

const clone = <T>(x: T): T => structuredClone(x)

/** 開局：隨身容器加上世界資料給的容器與物品（目錄的名稱、描述、價格；缺的欄位用預設） */
function initState(world: Parameters<NonNullable<GameModule['initState']>>[0], time: number): InventoryState {
  const start = startOf(world)
  const containers: Container[] = [{ id: CARRIED, name: CARRIED_NAME, kind: 'carried' }, ...start.containers.map(clone)]
  const items: ItemInstance[] = []
  start.items.forEach((s, i) => {
    const def = defOf(world, s.def)
    const name = def?.name ?? s.name
    if (!name) return
    const taken = items.some((x) => x.id === s.id)
    const description = def?.description ?? s.description
    items.push({
      id: s.id && !taken ? s.id : `it0_${i}`,
      ...(def ? { def: def.id } : {}),
      name,
      ...(description ? { description } : {}),
      quantity: s.quantity ?? 1,
      container: s.container && containers.some((c) => c.id === s.container) ? s.container : CARRIED,
      ...(s.from ? { from: s.from } : {}),
      at: time,
      origin: 'world',
      ...(def?.price !== undefined ? { price: def.price } : {}),
      marks: [],
    })
  })
  return { containers, items }
}

/**
 * 沒付的那一筆對到哪幾樣東西：那一輪萃取記下的物品裡名稱和付款名目對得上的；
 * 對不上時看標了花錢買的——只有一樣就是它，好幾樣只有在那一輪沒有別筆付款、也沒有別張付款卡時全部收回
 */
function unpaidItems(ctx: ModuleContext, p: Record<string, unknown>): ItemInstance[] {
  if (p.kind !== 'spend') return []
  const what = String(p.what ?? '')
  const turn = ctx.state.events.filter((x) => x.turn === p.turn)
  const created = turn.filter((x) => x.type === 'item_created' && x.source === 'extraction')
  const ids = (list: typeof created) => new Set(list.map((x) => (x.payload.item as ItemInstance).id))
  const all = ids(created)
  const bought = ids(created.filter((x) => x.payload.bought))
  const held = stateOf(ctx).items
  const named = held.filter((i) => all.has(i.id) && !!what && (what.includes(i.name) || i.name.includes(what)))
  if (named.length) return named
  const left = held.filter((i) => bought.has(i.id))
  if (left.length === 1) return left
  const cards = turn.filter((x) => x.type === 'confirmation_requested' && (x.payload.request as ConfirmationRequest).command.type === 'story_pay')
  return cards.length > 1 || turn.some((x) => x.type === 'money_spent') ? [] : left
}

export const inventoryModule: GameModule<InventoryState> = {
  id: INVENTORY_ID,
  name: '物品',
  tier: 'common',
  chapter: '05 章',
  dependencies: ['core.time', 'core.space', 'core.people'],
  initState: (world, state) => initState(world, state.time),
  checkData: inventoryDataProblems,
  events: inventoryEvents,
  commands: inventoryCommands,
  entities: [itemKind],
  subscribe: [
    {
      // 故事裡寫的大額付款沒有付（economy 的 story_unpaid）：那一輪故事裡拿到的東西收回
      id: 'inventory.unpaid',
      events: ['story_unpaid'],
      run(ctx, e) {
        for (const item of unpaidItems(ctx, e.payload)) ctx.emit('item_removed', { id: item.id, item: structuredClone(item), reason: 'unpaid' })
      },
    },
  ],
  ticks: [
    {
      // 會自己消失的標記（例：濕了 3 小時乾）
      id: 'inventory.marks',
      interval: 'on_time_advance',
      run(ctx, span, out) {
        for (const it of stateOf(ctx).items) {
          for (const m of it.marks) {
            if (m.until === undefined || m.until > span.to) continue
            const e = ctx.emit('item_mark_expired', { id: it.id, kind: m.kind })
            if (e.summary) out.facts.push(e.summary)
          }
        }
      },
    },
  ],
  prompt: inventoryPrompt,
  extraction: inventoryExtraction,
  tabs: inventoryTabs,
  panels: [inventoryPanel],
  queries: {
    items: (ctx) => clone(stateOf(ctx).items),
    item: (ctx, id) => clone(stateOf(ctx).items.find((i) => i.id === String(id)) ?? null),
    containers: (ctx) => clone(stateOf(ctx).containers),
    here: (ctx) => clone(stateOf(ctx).containers.filter((c) => containerAccessible(ctx, c.id))),
    accessible(ctx, id) {
      const it = stateOf(ctx).items.find((i) => i.id === String(id))
      return !!it && itemAccessible(ctx, it)
    },
    containerAccessible: (ctx, id) => containerAccessible(ctx, String(id)),
    components(ctx, id) {
      const it = stateOf(ctx).items.find((i) => i.id === String(id))
      return it ? componentsOf(ctx, it) : null
    },
    marks(ctx, id) {
      const it = stateOf(ctx).items.find((i) => i.id === String(id))
      return it ? marksOf(ctx, it) : []
    },
    find: (ctx, ref) => resolveItem(ctx, ref)?.id ?? null,
  },
}

