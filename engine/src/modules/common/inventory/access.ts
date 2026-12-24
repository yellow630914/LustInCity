// inventory 的存取與查找：容器與物品能不能用、依名稱找物品與容器、組件與標記、貢獻點 itemStatus。
// 都是唯讀的（在判定、查詢、prompt、面板裡都能呼叫）。

import type { LocationDef, ModuleContext } from '../../../kernel'
import { sameName } from '../../../kernel'
import { defOf, findMarkDef } from './data'
import { CARRIED, HERE_PREFIX, INVENTORY_ID, ITEM_STATUS_POINT } from './types'
import type { Container, InventoryState, ItemInstance, ItemMark, ItemStatus } from './types'

export const stateOf = (ctx: ModuleContext) => ctx.slice<InventoryState>(INVENTORY_ID) ?? { containers: [], items: [] }

export const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '')

// ---- 容器 ----

export const containerById = (ctx: ModuleContext, id: string): Container | undefined => stateOf(ctx).containers.find((c) => c.id === id)

/** 容器可存取：沒有 location（跟著主角），或在主角現在的地點 */
export const containerOk = (ctx: ModuleContext, c: Container | undefined): boolean => !!c && (!c.location || c.location === ctx.state.locationId)

export const containerAccessible = (ctx: ModuleContext, id: string): boolean => containerOk(ctx, containerById(ctx, id))

export const itemAccessible = (ctx: ModuleContext, item: ItemInstance): boolean => containerAccessible(ctx, item.container)

export const containerName = (ctx: ModuleContext, id: string): string => containerById(ctx, id)?.name ?? id

/** 地點給人看的名稱（世界包的與敘事生成的） */
export const placeName = (ctx: ModuleContext, id: string): string => ctx.query<LocationDef>('core.space.find', id)?.name ?? ctx.world.locations[id]?.name ?? id

/** 目前地點的容器 id */
export const hereId = (ctx: ModuleContext) => `${HERE_PREFIX}${ctx.state.locationId}`

/** 「這裡」的各種寫法（容器與 move_item、create_item 的目標） */
const HERE_WORDS = ['這裡', '这里', '這邊', '这边', '地上', '地面上', 'here']

export interface ContainerRef {
  id: string
  /** 還不存在的「這裡」容器：resolve 先發 container_created */
  fresh?: Container
}

/** 依 id、名稱、「隨身」、「這裡」找容器；唯一的部分符合（「合租房」→「合租房的衣櫃」）也算。找不到回傳 null */
export function resolveContainer(ctx: ModuleContext, ref: unknown): ContainerRef | null {
  const s = str(ref)
  if (!s) return null
  const all = stateOf(ctx).containers
  const byId = all.find((c) => c.id === s)
  if (byId) return { id: byId.id }
  if (HERE_WORDS.some((w) => sameName(w, s))) {
    const id = hereId(ctx)
    if (all.some((c) => c.id === id)) return { id }
    return { id, fresh: { id, name: placeName(ctx, ctx.state.locationId), kind: 'here', location: ctx.state.locationId } }
  }
  const byName = all.find((c) => sameName(c.name, s))
  if (byName) return { id: byName.id }
  const part = all.filter((c) => [...s].length >= 2 && (c.name.includes(s) || (c.name.length >= 2 && s.includes(c.name))))
  return part.length === 1 ? { id: part[0]!.id } : null
}

// ---- 物品 ----

/** 名單與比對用的名稱：實例的名稱加上目錄的別名 */
export function namesOf(ctx: ModuleContext, item: ItemInstance): { name: string; aliases: string[] } {
  return { name: item.name, aliases: defOf(ctx.world, item.def)?.aliases ?? [] }
}

/** 依 id 或名稱找物品。同名好幾件時取可存取的第一件（隨身的優先）；名單只列可存取的，不在身邊的照名稱再找一次，讓拒絕的理由是「不在身邊」 */
export function resolveItem(ctx: ModuleContext, ref: unknown): ItemInstance | null {
  const s = str(ref)
  if (!s) return null
  const items = stateOf(ctx).items
  const byId = items.find((i) => i.id === s)
  if (byId) return byId
  const hits = ctx.entities
    .find('item', s)
    .map((e) => items.find((i) => i.id === e.id))
    .filter((i): i is ItemInstance => !!i)
  if (hits.length) return hits.find((i) => itemAccessible(ctx, i)) ?? hits[0]!
  const named = items.filter((i) => {
    const n = namesOf(ctx, i)
    return [n.name, ...n.aliases].some((x) => sameName(x, s))
  })
  return named.find((i) => itemAccessible(ctx, i)) ?? named[0] ?? null
}

/** 目錄的組件，加上實例自己的（實例的覆蓋目錄的） */
export function componentsOf(ctx: ModuleContext, item: ItemInstance): Record<string, unknown> {
  return structuredClone({ ...(defOf(ctx.world, item.def)?.components ?? {}), ...(item.components ?? {}) })
}

// ---- 標記 ----

export interface MarkView {
  kind: string
  name: string
  note?: string
  washable: boolean
}

export const markName = (ctx: ModuleContext, kind: string): string => findMarkDef(ctx.world, kind)?.name ?? kind

export function marksOf(ctx: ModuleContext, item: ItemInstance): MarkView[] {
  return item.marks.map((m: ItemMark) => {
    const def = findMarkDef(ctx.world, m.kind)
    return { kind: m.kind, name: def?.name ?? m.kind, ...(m.note ? { note: m.note } : {}), washable: !!def?.washable }
  })
}

// ---- 貢獻點 itemStatus（這個模組收集） ----

export interface StatusView {
  texts: string[]
  hideInCarried: boolean
}

/** 收集別的模組對這件物品的附註（例：穿著中）；形狀不對的值略過 */
export function statusOf(ctx: ModuleContext, item: ItemInstance): StatusView {
  const texts: string[] = []
  let hide = false
  for (const c of ctx.gather<Partial<ItemStatus>>(ITEM_STATUS_POINT, item.id)) {
    const v = c.value
    const t = typeof v?.text === 'string' ? v.text.trim() : ''
    if (!t) continue
    texts.push(t)
    if (v.hideInCarried === true) hide = true
  }
  return { texts, hideInCarried: hide }
}

/** 物品的括號附註：顏色或細節、標記的名稱（含說明不寫，只給名稱）加上收集到的附註 */
export function tagsOf(ctx: ModuleContext, item: ItemInstance, status: StatusView = statusOf(ctx, item)): string[] {
  return [...(item.detail ? [item.detail] : []), ...marksOf(ctx, item).map((m) => m.name), ...status.texts]
}

export const qtyText = (item: Pick<ItemInstance, 'quantity'>) => (item.quantity > 1 ? ` ×${item.quantity}` : '')
