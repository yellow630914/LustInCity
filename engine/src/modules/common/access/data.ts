// access 的世界資料（world.modules.access）：讀取、清理、檢查。
// 缺的欄位用預設（沒有資料時什麼都不擋）；格式錯的資料只在 checkData 回報，讀取時略過（不信任資料）。

import type { World } from '../../../kernel'
import { ACCESS_ID, type AccessLevel } from './types'

/** 沒寫 order 的等級排在有寫的後面 */
export const DEFAULT_ORDER = 1000
/** 護送門檻的值域（和好感同一個範圍） */
export const AFFINITY_MIN = -100
export const AFFINITY_MAX = 100

export interface ParsedAccess {
  /** 依 order（再依資料順序）排好 */
  levels: AccessLevel[]
  /** 地點 id → 等級 id（只留等級存在的） */
  places: Record<string, string>
  /** 人物 id → 等級 id[]（只留等級存在的） */
  holders: Record<string, string[]>
  minAffinity: number
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const validAffinity = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= AFFINITY_MIN && v <= AFFINITY_MAX

function parse(raw: unknown): ParsedAccess {
  const o = isObj(raw) ? raw : {}
  const seen = new Set<string>()
  const levels: AccessLevel[] = []
  for (const x of Array.isArray(o.levels) ? o.levels : []) {
    if (!isObj(x)) continue
    const id = text(x.id)
    const name = text(x.name)
    if (!id || !name || seen.has(id)) continue
    seen.add(id)
    levels.push({
      id,
      name,
      ...(typeof x.order === 'number' && Number.isFinite(x.order) ? { order: x.order } : {}),
      ...(text(x.denied) ? { denied: text(x.denied) } : {}),
    })
  }
  levels.sort((a, b) => (a.order ?? DEFAULT_ORDER) - (b.order ?? DEFAULT_ORDER))
  const places: Record<string, string> = {}
  if (isObj(o.places)) for (const [k, v] of Object.entries(o.places)) if (typeof v === 'string' && seen.has(v.trim())) places[k] = v.trim()
  const holders: Record<string, string[]> = {}
  if (isObj(o.holders))
    for (const [k, v] of Object.entries(o.holders)) {
      const list = (Array.isArray(v) ? v : []).map(text).filter((l) => seen.has(l))
      if (list.length) holders[k] = [...new Set(list)]
    }
  const escort = isObj(o.escort) ? o.escort : {}
  return { levels, places, holders, minAffinity: validAffinity(escort.minAffinity) ? escort.minAffinity : 0 }
}

// World 載入後不變，可以快取
const cache = new WeakMap<World, ParsedAccess>()

export function dataOf(world: World): ParsedAccess {
  let d = cache.get(world)
  if (!d) cache.set(world, (d = parse(world.modules?.[ACCESS_ID])))
  return d
}

/** 等級 id → 等級 */
export const levelById = (world: World, id: string): AccessLevel | undefined => dataOf(world).levels.find((l) => l.id === id)

/** 格式正確的門禁卡組件：{ grants: string[] }；不是時回傳 null */
export function grantsOf(component: unknown): string[] | null {
  if (!isObj(component) || !Array.isArray(component.grants)) return null
  const list: string[] = []
  for (const g of component.grants) {
    if (typeof g !== 'string' || !g.trim()) return null
    list.push(g.trim())
  }
  return list
}

// ---- checkData ----

export function accessDataProblems(world: World): string[] {
  const out: string[] = []
  const raw = world.modules?.[ACCESS_ID]
  const o = isObj(raw) ? raw : {}
  const ids = new Set<string>()
  if (o.levels !== undefined && !Array.isArray(o.levels)) out.push('門禁的等級（levels）要是清單')
  ;(Array.isArray(o.levels) ? o.levels : []).forEach((x, i) => {
    if (!isObj(x)) return void out.push(`門禁等級的第 ${i + 1} 項不是物件`)
    const id = text(x.id)
    if (!id) return void out.push(`門禁等級的第 ${i + 1} 項沒有 id`)
    if (!text(x.name)) out.push(`門禁等級 ${id} 沒有名稱`)
    if (ids.has(id)) out.push(`門禁等級的 id「${id}」重複`)
    ids.add(id)
    if (x.order !== undefined && !(typeof x.order === 'number' && Number.isFinite(x.order))) out.push(`門禁等級 ${id} 的 order 要是數字`)
    if (x.denied !== undefined && typeof x.denied !== 'string') out.push(`門禁等級 ${id} 的 denied 要是文字`)
  })
  if (o.places !== undefined && !isObj(o.places)) out.push('門禁的地點表（places）要是物件')
  if (isObj(o.places))
    for (const [loc, level] of Object.entries(o.places)) {
      if (!world.locations[loc]) out.push(`門禁的地點「${loc}」不存在`)
      if (typeof level !== 'string' || !ids.has(level.trim())) out.push(`門禁的地點 ${loc} 的等級「${String(level)}」不存在`)
    }
  if (o.holders !== undefined && !isObj(o.holders)) out.push('門禁的持有者（holders）要是物件')
  if (isObj(o.holders))
    for (const [npc, list] of Object.entries(o.holders)) {
      if (!world.characters[npc]) out.push(`門禁的持有者「${npc}」不存在`)
      if (!Array.isArray(list)) out.push(`門禁的持有者 ${npc} 要寫等級清單`)
      else for (const l of list) if (typeof l !== 'string' || !ids.has(l.trim())) out.push(`門禁的持有者 ${npc} 的等級「${String(l)}」不存在`)
    }
  if (o.escort !== undefined && !isObj(o.escort)) out.push('門禁的護送（escort）要是物件')
  if (isObj(o.escort) && o.escort.minAffinity !== undefined && !validAffinity(o.escort.minAffinity)) out.push(`門禁護送的 minAffinity 要是 ${AFFINITY_MIN}–${AFFINITY_MAX} 的數字`)
  // 物品目錄的門禁卡組件（格式由這個模組定義）
  const inv = world.modules?.inventory
  const items = isObj(inv) && Array.isArray(inv.items) ? inv.items : []
  for (const it of items) {
    if (!isObj(it) || !isObj(it.components) || it.components.access === undefined) continue
    const id = text(it.id) || '?'
    const grants = grantsOf(it.components.access)
    if (!grants) out.push(`物品 ${id} 的門禁卡組件（components.access）要寫 { grants: 等級清單 }`)
    else for (const g of grants) if (!ids.has(g)) out.push(`物品 ${id} 的門禁卡授權的等級「${g}」不存在`)
  }
  return out
}
