// inventory 的事件（狀態只在這裡的 reducer 改；payload 不可變，放進狀態的物件要複製）。
// 撤銷：AI 提出的變化能撤銷（建立→移除、使用／丟棄／送人→放回快照、移動→反向、標記→反向）；效果的後續指令（精力、壓力）不撤銷。

import type { EventDef, GameEvent, GameState, ModuleContext } from '../../../kernel'
import { findMarkDef } from './data'
import { INVENTORY_ID } from './types'
import type { Container, InventoryState, ItemInstance, ItemMark } from './types'
import { stateOf } from './access'

const slice = (state: GameState) => state.modules[INVENTORY_ID] as InventoryState
const itemOf = (p: Record<string, unknown>) => p.item as ItemInstance
const markOf = (v: unknown) => v as ItemMark | undefined
const find = (state: GameState, id: unknown) => slice(state).items.find((i) => i.id === String(id))
const exists = (ctx: ModuleContext, id: unknown) => stateOf(ctx).items.some((i) => i.id === String(id))

/** 數量減少（省略：全部）；到 0 移除 */
function take(state: GameState, e: GameEvent) {
  const st = slice(state)
  const it = st.items.find((i) => i.id === String(e.payload.id))
  if (!it) return
  const q = typeof e.payload.quantity === 'number' ? e.payload.quantity : it.quantity
  it.quantity -= q
  if (it.quantity <= 0) st.items = st.items.filter((i) => i !== it)
}

const times = (n: unknown) => (typeof n === 'number' && n > 1 ? ` ×${n}` : '')
const nameIn = (e: GameEvent) => itemOf(e.payload).name

/** 標記消失時的說法（例：「白色襯衫乾了」；沒有 cleared 時「白色襯衫的「破了」狀況沒了」） */
export function clearedText(ctx: ModuleContext, itemName: string, kind: string): string {
  const def = findMarkDef(ctx.world, kind)
  return def?.cleared ? `${itemName}${def.cleared}` : `${itemName}的「${def?.name ?? kind}」狀況沒了`
}

const restore: EventDef['undo'] = (ctx, e) => void ctx.emit('item_restored', { item: itemOf(e.payload) })

export const inventoryEvents: Record<string, EventDef | ((state: GameState, e: GameEvent) => void)> = {
  /** { container }：「這裡」的容器第一次用到時建立 */
  container_created(state, e) {
    const c = e.payload.container as Container
    const st = slice(state)
    if (!st.containers.some((x) => x.id === c.id)) st.containers.push(structuredClone(c))
  },

  /** { item } */
  item_created: {
    reduce: (state, e) => void slice(state).items.push(structuredClone(itemOf(e.payload))),
    summary: (e) => `新物品：${nameIn(e)}${times(itemOf(e.payload).quantity)}`,
    icon: 'handbag',
    undo: (ctx, e) => {
      const now = stateOf(ctx).items.find((i) => i.id === itemOf(e.payload).id)
      ctx.emit('item_removed', { id: itemOf(e.payload).id, item: structuredClone(now ?? itemOf(e.payload)), reason: 'undo' })
    },
    canUndo: (ctx, e) => exists(ctx, itemOf(e.payload).id),
  },

  /** { id, quantity, item }：item 是使用前的快照（撤銷用） */
  item_used: {
    reduce: take,
    summary: (e) => `用了${nameIn(e)}${times(e.payload.quantity)}`,
    icon: 'check',
    undo: restore,
  },

  /** { id, from, to } */
  item_moved: {
    reduce(state, e) {
      const it = find(state, e.payload.id)
      if (it) it.container = String(e.payload.to)
    },
    summary(e, ctx) {
      const it = stateOf(ctx).items.find((i) => i.id === String(e.payload.id))
      if (!it) return null
      const to = stateOf(ctx).containers.find((c) => c.id === String(e.payload.to))
      if (!to) return `${it.name}換了位置`
      if (to.kind === 'carried') return `把${it.name}帶在身上`
      if (to.kind === 'here') return `把${it.name}放在${to.name}`
      return `${it.name}放到${to.name}`
    },
    icon: 'arrowRight',
    undo: (ctx, e) => void ctx.emit('item_moved', { id: e.payload.id, from: e.payload.to, to: e.payload.from }),
    canUndo: (ctx, e) => stateOf(ctx).items.some((i) => i.id === String(e.payload.id) && i.container === String(e.payload.to)),
  },

  /** { id, quantity?, item, reason }：reason 'discarded'（丟掉）或 'undo'（撤銷新物品，不寫摘要）；省略 quantity = 全部 */
  item_removed: {
    reduce: take,
    summary: (e) => (e.payload.reason === 'undo' ? null : `丟掉了${nameIn(e)}${times(e.payload.quantity)}`),
    icon: 'trash',
    undo: restore,
    canUndo: (_ctx, e) => e.payload.reason !== 'undo',
  },

  /** { id, to, quantity?, item }：to 是人物 id；物品離開主角 */
  item_given: {
    reduce: take,
    summary: (e, ctx) => `把${nameIn(e)}${typeof e.payload.quantity === 'number' && e.payload.quantity > 1 ? `（×${e.payload.quantity}）` : ''}送給${ctx.query<string>('core.people.label', String(e.payload.to)) ?? String(e.payload.to)}`,
    icon: 'gift',
    undo: restore,
  },

  /** { item }：放回快照（同 id 的取代） */
  item_restored(state, e) {
    const st = slice(state)
    const snap = structuredClone(itemOf(e.payload))
    const i = st.items.findIndex((x) => x.id === snap.id)
    if (i >= 0) st.items[i] = snap
    else st.items.push(snap)
  },

  /** { id, mark, previous? }：同種類的取代；previous 是被取代的（撤銷用） */
  item_marked: {
    reduce(state, e) {
      const it = find(state, e.payload.id)
      const m = markOf(e.payload.mark)
      if (!it || !m) return
      it.marks = [...it.marks.filter((x) => x.kind !== m.kind), structuredClone(m)]
    },
    summary(e, ctx) {
      const it = stateOf(ctx).items.find((i) => i.id === String(e.payload.id))
      const m = markOf(e.payload.mark)
      if (!it || !m) return null
      return `${it.name}${findMarkDef(ctx.world, m.kind)?.name ?? m.kind}${m.note ? `（${m.note}）` : ''}`
    },
    icon: 'bookmark',
    undo: (ctx, e) => void ctx.emit('item_mark_cleared', { id: e.payload.id, kind: markOf(e.payload.mark)?.kind, restore: e.payload.previous, removed: e.payload.mark }),
    canUndo: (ctx, e) => exists(ctx, e.payload.id),
  },

  /** { id, kind, restore?, removed? }：removed 是被清掉的標記（撤銷用）；restore 是撤銷標記時要放回的舊標記 */
  item_mark_cleared: {
    reduce(state, e) {
      const it = find(state, e.payload.id)
      if (!it) return
      it.marks = it.marks.filter((x) => x.kind !== String(e.payload.kind))
      const back = markOf(e.payload.restore)
      if (back) it.marks.push(structuredClone(back))
    },
    summary(e, ctx) {
      const it = stateOf(ctx).items.find((i) => i.id === String(e.payload.id))
      return it && !e.payload.restore ? clearedText(ctx, it.name, String(e.payload.kind)) : null
    },
    icon: 'sparkles',
    undo: (ctx, e) => void ctx.emit('item_marked', { id: e.payload.id, mark: e.payload.removed }),
    canUndo: (ctx, e) => !!e.payload.removed && exists(ctx, e.payload.id),
  },

  /** { id, kind }：自己消失的標記（例：濕了 3 小時乾）；引擎判定，不能撤銷 */
  item_mark_expired: {
    reduce(state, e) {
      const it = find(state, e.payload.id)
      if (it) it.marks = it.marks.filter((x) => x.kind !== String(e.payload.kind))
    },
    summary(e, ctx) {
      const it = stateOf(ctx).items.find((i) => i.id === String(e.payload.id))
      return it ? clearedText(ctx, it.name, String(e.payload.kind)) : null
    },
    icon: 'sparkles',
  },
}
