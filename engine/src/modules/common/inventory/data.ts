// inventory 的世界資料（world.modules.inventory）與開局（world.start.modules.inventory）：讀取、清理、檢查。
// 資料缺的欄位用預設（預設不寫世界觀名詞）；格式錯的資料只在 checkData 回報，讀取時略過（不信任資料）。

import type { World } from '../../../kernel'
import { sameName } from '../../../kernel'
import { CARRIED, INVENTORY_ID } from './types'
import type { Container, InventoryData, InventoryStart, ItemDef, MarkDef, StartItem } from './types'

/** 沒寫 marks 時的預設標記種類（世界資料有寫 marks 時，用它寫的清單） */
export const DEFAULT_MARKS: MarkDef[] = [
  { id: 'wet', name: '濕了', hours: 3, cleared: '乾了' },
  { id: 'dirty', name: '髒了', washable: true, cleared: '洗乾淨了' },
  { id: 'damaged', name: '破了' },
]

/** 隨身容器的預設名稱 */
export const CARRIED_NAME = '隨身'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map(text).filter(Boolean) : [])
const nonNeg = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined)
const posInt = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : undefined)

function itemDef(raw: unknown): ItemDef | null {
  if (!isObj(raw)) return null
  const id = text(raw.id)
  const name = text(raw.name)
  if (!id || !name) return null
  const out: ItemDef = { id, name }
  if (typeof raw.glyph === 'string' && raw.glyph) out.glyph = raw.glyph
  const aliases = strList(raw.aliases)
  if (aliases.length) out.aliases = aliases
  if (text(raw.description)) out.description = text(raw.description)
  const tags = strList(raw.tags)
  if (tags.length) out.tags = tags
  const price = nonNeg(raw.price)
  if (price !== undefined) out.price = price
  if (isObj(raw.components)) out.components = structuredClone(raw.components)
  return out
}

function markDef(raw: unknown): MarkDef | null {
  if (!isObj(raw)) return null
  const id = text(raw.id)
  const name = text(raw.name)
  if (!id || !name) return null
  const out: MarkDef = { id, name }
  const aliases = strList(raw.aliases)
  if (aliases.length) out.aliases = aliases
  if (typeof raw.hours === 'number' && Number.isFinite(raw.hours) && raw.hours > 0) out.hours = raw.hours
  if (raw.washable === true) out.washable = true
  if (text(raw.cleared)) out.cleared = text(raw.cleared)
  return out
}

/** 依 id 去重（先出現的留下），回傳清理後的清單 */
function uniqueBy<T extends { id: string }>(list: unknown[], make: (raw: unknown) => T | null): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const raw of list) {
    const x = make(raw)
    if (!x || seen.has(x.id)) continue
    seen.add(x.id)
    out.push(x)
  }
  return out
}

function parseData(raw: unknown): InventoryData {
  const o = isObj(raw) ? raw : {}
  return {
    items: uniqueBy(Array.isArray(o.items) ? o.items : [], itemDef),
    marks: Array.isArray(o.marks) ? uniqueBy(o.marks, markDef) : DEFAULT_MARKS.map((m) => ({ ...m })),
  }
}

function container(raw: unknown): Container | null {
  if (!isObj(raw)) return null
  const id = text(raw.id)
  const name = text(raw.name)
  if (!id || !name || id === CARRIED) return null
  return { id, name, kind: text(raw.kind) || 'storage', ...(text(raw.location) ? { location: text(raw.location) } : {}) }
}

function startItem(raw: unknown): StartItem | null {
  if (!isObj(raw)) return null
  const out: StartItem = {}
  if (text(raw.id)) out.id = text(raw.id)
  if (text(raw.def)) out.def = text(raw.def)
  if (text(raw.name)) out.name = text(raw.name)
  if (text(raw.description)) out.description = text(raw.description)
  if (text(raw.container)) out.container = text(raw.container)
  const q = posInt(raw.quantity)
  if (q !== undefined) out.quantity = q
  if (text(raw.from)) out.from = text(raw.from)
  return out
}

function parseStart(raw: unknown): InventoryStart {
  const o = isObj(raw) ? raw : {}
  return {
    containers: uniqueBy(Array.isArray(o.containers) ? o.containers : [], container),
    items: (Array.isArray(o.items) ? o.items : []).map(startItem).filter((x): x is StartItem => !!x),
  }
}

// World 載入後不變，可以快取
const dataCache = new WeakMap<World, InventoryData>()
const startCache = new WeakMap<World, InventoryStart>()

/** 世界資料：物品目錄與標記種類（缺的用預設） */
export function dataOf(world: World): InventoryData {
  let d = dataCache.get(world)
  if (!d) dataCache.set(world, (d = parseData(world.modules?.[INVENTORY_ID])))
  return d
}

/** 開局的容器與物品（清理過；不認得的欄位略過） */
export function startOf(world: World): InventoryStart {
  let d = startCache.get(world)
  if (!d) startCache.set(world, (d = parseStart(world.start?.modules?.[INVENTORY_ID])))
  return d
}

/** 目錄裡的物品定義（id） */
export const defOf = (world: World, id: string | undefined): ItemDef | undefined => (id ? dataOf(world).items.find((d) => d.id === id) : undefined)

/** 依 id、名稱或別名找標記種類 */
export function findMarkDef(world: World, ref: string): MarkDef | undefined {
  const s = ref.trim()
  if (!s) return undefined
  const marks = dataOf(world).marks
  return marks.find((m) => m.id === s) ?? marks.find((m) => [m.name, ...(m.aliases ?? [])].some((n) => sameName(n, s)))
}

// ---- checkData：只回報格式錯的資料（缺資料用預設） ----

function listProblems(label: string, raw: unknown, out: string[]): unknown[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    out.push(`${label}要是清單`)
    return []
  }
  return raw
}

export function inventoryDataProblems(world: World): string[] {
  const out: string[] = []
  const rawData = world.modules?.[INVENTORY_ID]
  const data = isObj(rawData) ? rawData : {}

  // 物品目錄
  const ids = new Set<string>()
  listProblems('物品目錄（items）', data.items, out).forEach((raw, i) => {
    if (!isObj(raw)) return void out.push(`物品目錄的第 ${i + 1} 項不是物件`)
    const id = text(raw.id)
    if (!id) return void out.push(`物品目錄的第 ${i + 1} 項沒有 id`)
    if (!text(raw.name)) out.push(`物品目錄的 ${id} 沒有名稱`)
    if (ids.has(id)) out.push(`物品目錄的 id「${id}」重複`)
    ids.add(id)
    if (raw.price !== undefined && nonNeg(raw.price) === undefined) out.push(`物品目錄的 ${id} 價格要是 0 以上的數字`)
    if (raw.components !== undefined && !isObj(raw.components)) out.push(`物品目錄的 ${id} 的組件（components）要是物件`)
  })

  // 標記種類
  const markIds = new Set<string>()
  listProblems('標記種類（marks）', data.marks, out).forEach((raw, i) => {
    if (!isObj(raw)) return void out.push(`標記種類的第 ${i + 1} 項不是物件`)
    const id = text(raw.id)
    if (!id) return void out.push(`標記種類的第 ${i + 1} 項沒有 id`)
    if (!text(raw.name)) out.push(`標記種類的 ${id} 沒有名稱`)
    if (markIds.has(id)) out.push(`標記種類的 id「${id}」重複`)
    markIds.add(id)
    if (raw.hours !== undefined && !(typeof raw.hours === 'number' && Number.isFinite(raw.hours) && raw.hours > 0)) out.push(`標記種類的 ${id} 的 hours 要是大於 0 的數字`)
  })

  // 開局
  const rawStart = world.start?.modules?.[INVENTORY_ID]
  const start = isObj(rawStart) ? rawStart : {}
  const containerIds = new Set<string>([CARRIED])
  listProblems('開局的容器（containers）', start.containers, out).forEach((raw, i) => {
    if (!isObj(raw)) return void out.push(`開局的容器第 ${i + 1} 項不是物件`)
    const id = text(raw.id)
    if (!id) return void out.push(`開局的容器第 ${i + 1} 項沒有 id`)
    if (!text(raw.name)) out.push(`開局的容器 ${id} 沒有名稱`)
    if (containerIds.has(id)) out.push(`開局的容器 id「${id}」重複（隨身容器是固定的）`)
    containerIds.add(id)
    if (raw.location !== undefined && typeof raw.location === 'string' && raw.location.trim() && !world.locations[raw.location.trim()]) out.push(`開局的容器 ${id} 的地點「${raw.location}」不存在`)
  })
  const catalog = new Set<string>(dataOf(world).items.map((d) => d.id))
  const startIds = new Set<string>()
  listProblems('開局的物品（items）', start.items, out).forEach((raw, i) => {
    if (!isObj(raw)) return void out.push(`開局的物品第 ${i + 1} 項不是物件`)
    const label = `開局的物品第 ${i + 1} 項`
    const def = text(raw.def)
    if (def && !catalog.has(def)) out.push(`${label}的 def「${def}」不在物品目錄`)
    if (!def && !text(raw.name)) out.push(`${label}沒有 def 也沒有名稱`)
    const c = text(raw.container)
    if (c && !containerIds.has(c)) out.push(`${label}的容器「${c}」不存在`)
    if (raw.quantity !== undefined && posInt(raw.quantity) === undefined) out.push(`${label}的數量要是正整數`)
    const id = text(raw.id)
    if (id) {
      if (startIds.has(id)) out.push(`開局的物品 id「${id}」重複`)
      startIds.add(id)
    }
  })
  return out
}
