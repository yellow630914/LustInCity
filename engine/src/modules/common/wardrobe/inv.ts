// 對 inventory 的唯讀查詢（模組之間不直接 import：只用 ctx.query 與貢獻點；工單 M3-wardrobe）。
// 回傳的是複本；inventory 沒載入時查詢是 undefined，這裡一律當成「沒有」。

import type { ModuleContext } from '../../../kernel'
import { CARRIED_FALLBACK_ID, CARRIED_KIND } from './types'

export interface InvItem {
  id: string
  name: string
  /** 顏色或細節 */
  detail?: string
  /** 一句描述 */
  description?: string
  container: string
  quantity: number
}

export interface InvContainer {
  id: string
  name: string
  kind: string
  location?: string
}

export interface InvMark {
  kind: string
  name: string
  note?: string
  washable: boolean
}

/** inventory 的 wearable 組件（形狀不對的欄位略過） */
export interface Wearable {
  slot: unknown
  style: string[]
  exposure?: number
  formality?: number
  identifying?: string
}

export const invItem = (ctx: ModuleContext, id: string): InvItem | null => ctx.query<InvItem | null>('inventory.item', id) ?? null
export const invItems = (ctx: ModuleContext): InvItem[] => ctx.query<InvItem[]>('inventory.items') ?? []
export const invFind = (ctx: ModuleContext, ref: unknown): string | null => ctx.query<string | null>('inventory.find', ref) ?? null
export const invAccessible = (ctx: ModuleContext, id: string): boolean => ctx.query<boolean>('inventory.accessible', id) === true
export const invContainerAccessible = (ctx: ModuleContext, id: string): boolean => ctx.query<boolean>('inventory.containerAccessible', id) === true
export const invContainers = (ctx: ModuleContext): InvContainer[] => ctx.query<InvContainer[]>('inventory.containers') ?? []
export const invMarks = (ctx: ModuleContext, id: string): InvMark[] => ctx.query<InvMark[]>('inventory.marks', id) ?? []

/** 隨身容器的 id（容器種類是 carried 的；查不到時用慣例的 'carried'） */
export const carriedId = (ctx: ModuleContext): string => invContainers(ctx).find((c) => c.kind === CARRIED_KIND)?.id ?? CARRIED_FALLBACK_ID

export const containerName = (ctx: ModuleContext, id: string): string => invContainers(ctx).find((c) => c.id === id)?.name ?? id

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** 物品的 wearable 組件；不是衣物（沒有 wearable、不是物件）時 null */
export function wearableOf(ctx: ModuleContext, id: string): Wearable | null {
  const comps = ctx.query<Record<string, unknown> | null>('inventory.components', id)
  const w = comps?.wearable
  if (!isObj(w)) return null
  const style = Array.isArray(w.style) ? w.style.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map((s) => s.trim()) : []
  const out: Wearable = { slot: w.slot, style }
  const exposure = finite(w.exposure)
  if (exposure !== undefined) out.exposure = exposure
  const formality = finite(w.formality)
  if (formality !== undefined) out.formality = formality
  if (typeof w.identifying === 'string' && w.identifying.trim()) out.identifying = w.identifying.trim()
  return out
}
