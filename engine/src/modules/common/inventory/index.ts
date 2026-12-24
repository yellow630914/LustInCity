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

import type { Command, GameModule, ModuleContext } from '../../../kernel'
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

const overlaps = (a: string, b: string) => !!a && !!b && (a.includes(b) || b.includes(a))

const eventsOf = (ctx: ModuleContext, turn: unknown) => ctx.state.events.filter((x) => x.turn === turn)

/** 那一輪萃取記下、名稱對得上卡上清單的物品（一個名稱一件，名稱一樣的優先；手上已經沒有的也算在內） */
function listedIds(ctx: ModuleContext, turn: unknown, names: string[]): string[] {
  const created = eventsOf(ctx, turn).flatMap((x) => (x.type === 'item_created' && x.source === 'extraction' ? [x.payload.item as ItemInstance] : []))
  const taken: string[] = []
  for (const name of names) {
    const free = created.filter((i) => !taken.includes(i.id))
    const found = free.find((i) => i.name === name) ?? free.find((i) => overlaps(i.name, name))
    if (found) taken.push(found.id)
  }
  return taken
}

/**
 * 故事裡的大額付款出卡時，沒付要收回哪幾樣（這一批萃取裡標了花錢買的東西；寧可少收，不收已經用別筆錢付過的）：
 * 沒有別筆付款就全部；有的話先扣掉別筆付的（名稱或價錢對得上），剩下的合計剛好是卡上的金額就全部，
 * 不然取名稱對得上付款名目的，再不然取價錢剛好一樣的那一樣
 */
function boughtFor(ctx: ModuleContext, card: { id: string; what: string; amount: number }): string[] {
  const num = (v: unknown) => Number(String(v ?? '').replace(/[,，¥￥$元\s]/g, '') || NaN)
  const batch = eventsOf(ctx, ctx.state.turn).flatMap((e) => (e.type === 'extraction_parsed' ? (e.payload.commands as Command[]) : []))
  const bought = batch.flatMap(({ type, params: p }) => {
    const paid = num(p.bought)
    if (type !== 'create_item' || typeof p.name !== 'string' || !(p.bought === true || p.bought === 'true' || paid > 0)) return []
    return [{ name: p.name.trim(), cost: paid > 0 ? paid : num(p.price) * (num(p.quantity) || 1) }]
  })
  // 別筆付的、欠著的，加上玩家這一輪自己付掉的
  const others = batch.filter((c) => (c.type === 'spend' || c.type === 'owe') && c.id !== card.id).map((c) => ({ what: String(c.params.what ?? '').trim(), amount: num(c.params.amount) }))
  for (const e of eventsOf(ctx, ctx.state.turn))
    if (e.type === 'money_spent' && e.source !== 'extraction') {
      const tx = e.payload.tx as { what: string; amount: number }
      others.push({ what: tx.what, amount: -tx.amount })
    }
  if (!others.length) return bought.map((b) => b.name)
  const rest = bought.filter((b) => !others.some((o) => o.what === b.name || (!overlaps(card.what, b.name) && (overlaps(o.what, b.name) || o.amount === b.cost))))
  if (rest.length > 1 && rest.reduce((n, b) => n + b.cost, 0) === card.amount) return rest.map((b) => b.name)
  const named = rest.filter((b) => overlaps(card.what, b.name))
  if (named.length) return named.map((b) => b.name)
  const exact = rest.filter((b) => b.cost === card.amount)
  return exact.length === 1 ? [exact[0]!.name] : []
}

/** 卡上列的東西有沒有被玩家脫手（送人、丟掉、賣掉、用掉；撤銷「得到」不算） */
function disposed(ctx: ModuleContext, turn: number, names: string[]): boolean {
  const ids = listedIds(ctx, turn, names)
  const held = new Set(stateOf(ctx).items.map((i) => i.id))
  return ctx.state.events.some(
    (e) => ['item_removed', 'item_given', 'item_used'].includes(e.type) && e.payload.reason !== 'undo' && ids.includes(String(e.payload.id)) && !held.has(String(e.payload.id)),
  )
}

export const inventoryModule: GameModule<InventoryState> = {
  id: INVENTORY_ID,
  extractionGroup: 'deals',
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
      // 故事裡寫的大額付款沒有付（economy 的 story_unpaid）：卡上列的東西收回
      id: 'inventory.unpaid',
      events: ['story_unpaid'],
      run(ctx, e) {
        const ids = listedIds(ctx, e.payload.turn, (e.payload.items as string[]) ?? [])
        for (const item of stateOf(ctx).items.filter((i) => ids.includes(i.id))) ctx.emit('item_removed', { id: item.id, item: structuredClone(item), reason: 'unpaid' })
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
    boughtFor: (ctx, card) => boughtFor(ctx, card as { id: string; what: string; amount: number }),
    disposed: (ctx, turn, names) => disposed(ctx, Number(turn), names as string[]),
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

