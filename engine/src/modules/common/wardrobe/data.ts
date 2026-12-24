// wardrobe 的世界資料（world.modules.wardrobe）與開局（world.start.modules.wardrobe）：讀取、清理、檢查；部位的解析。
//
// 世界資料不信任：型別不對的欄位丟掉、數字夾值，缺的用預設（預設是一般的衣物部位，不含世界觀名詞）。
// World 載入後不變，解析結果用 WeakMap 快取。checkData 只回報「格式錯」的資料；缺資料用預設，不算問題。
// 開局穿著的物品要對照 inventory 的開局資料（world.start.modules.inventory）：只讀資料，不 import inventory。

import type { World } from '../../../kernel'
import { nameKey } from '../../../kernel'
import { CARRIED_FALLBACK_ID, WARDROBE_ID } from './types'
import type { DressCode, ExtraLayer, ExtraWear, OutfitPreset, SlotDef, StartPreset, WardrobeData, WardrobeStart, WornEntry } from './types'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map(text).filter(Boolean) : [])
const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
const cut = (t: string, n: number) => ([...t].length > n ? [...t].slice(0, n).join('') : t)

/** 預設的換裝分鐘數（05 §4.2） */
export const DEFAULT_MINUTES = { single: 2, outfit: 10, tidy: 5, wash: 60 }

/** 預設部位（05 §4.1）：沒寫 slots 時用。bare 合計不到 100 時，暴露度照算（資料決定） */
export const DEFAULT_SLOTS: SlotDef[] = [
  { id: 'underwear_top', name: '內衣', aliases: ['胸罩', '內衣褲'], layer: 0, coveredBy: ['top', 'dress'], bare: 10 },
  { id: 'underwear_bottom', name: '內褲', aliases: ['底褲'], layer: 0, coveredBy: ['bottom', 'dress'], bare: 10 },
  { id: 'top', name: '上衣', aliases: ['上身'], layer: 1, bare: 30, formality: 30 },
  { id: 'bottom', name: '下身', aliases: ['褲子', '裙子', '下半身'], layer: 1, bare: 30, formality: 30 },
  { id: 'dress', name: '洋裝', aliases: ['連身裙', '連衣裙'], layer: 1, occupies: ['top', 'bottom'], formality: 40 },
  { id: 'outerwear', name: '外套', aliases: ['外衣', '大衣'], layer: 2, formality: 40 },
  { id: 'legwear', name: '襪子', aliases: ['絲襪', '襪'], layer: 1 },
  { id: 'shoes', name: '鞋', aliases: ['鞋子', '靴子'], layer: 1, bare: 5, formality: 30 },
  { id: 'accessory_head', name: '頭飾', layer: 1, many: true },
  { id: 'accessory_neck', name: '頸飾', aliases: ['項鍊', '項圈', '頸環', '頸鍊'], layer: 1, many: true },
  { id: 'accessory_ear', name: '耳飾', aliases: ['耳環', '耳釘', '耳骨'], layer: 1, many: true },
  { id: 'accessory_hand', name: '手飾', aliases: ['手環', '手鍊', '戒指'], layer: 1, many: true },
  { id: 'accessory_waist', name: '腰飾', aliases: ['腰帶', '腰鏈'], layer: 1, many: true },
  { id: 'accessory_ankle', name: '腳飾', aliases: ['腳鍊', '腳環', '腿環'], layer: 1, many: true },
  { id: 'bag', name: '包', aliases: ['包包', '背包'], layer: 3, holdsItems: true },
]

// ---- 清理 ----

function slotDef(raw: unknown): SlotDef | null {
  if (!isObj(raw)) return null
  const id = text(raw.id)
  const name = text(raw.name)
  if (!id || !name) return null
  const out: SlotDef = { id, name, layer: finite(raw.layer) ?? 1 }
  const aliases = strList(raw.aliases)
  if (aliases.length) out.aliases = aliases
  const coveredBy = strList(raw.coveredBy)
  if (coveredBy.length) out.coveredBy = coveredBy
  const occupies = strList(raw.occupies)
  if (occupies.length) out.occupies = occupies
  const bare = finite(raw.bare)
  if (bare !== undefined) out.bare = clamp(bare, 0, 100)
  const formality = finite(raw.formality)
  if (formality !== undefined) out.formality = clamp(formality, 0, 100)
  if (raw.holdsItems === true) out.holdsItems = true
  if (raw.many === true) out.many = true
  const shownBy = strList(raw.shownBy)
  if (shownBy.length) out.shownBy = shownBy
  return out
}

function dressCode(raw: unknown): DressCode | null {
  if (!isObj(raw)) return null
  const id = text(raw.id)
  const t = text(raw.text)
  if (!id || !t) return null
  const out: DressCode = { id, text: t }
  if (isObj(raw.check)) {
    const check: NonNullable<DressCode['check']> = {}
    const f = finite(raw.check.formalityMin)
    const e = finite(raw.check.exposureMax)
    if (f !== undefined) check.formalityMin = clamp(f, 0, 100)
    if (e !== undefined) check.exposureMax = clamp(e, 0, 100)
    if (Object.keys(check).length) out.check = check
  }
  const locations = strList(raw.locations)
  if (locations.length) out.locations = locations
  return out
}

function uniqueBy<T extends { id: string }>(list: unknown, make: (raw: unknown) => T | null): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const raw of Array.isArray(list) ? list : []) {
    const x = make(raw)
    if (!x || seen.has(x.id)) continue
    seen.add(x.id)
    out.push(x)
  }
  return out
}

function minutes(raw: unknown): WardrobeData['minutes'] {
  const o = isObj(raw) ? raw : {}
  const pick = (k: keyof WardrobeData['minutes']) => {
    const n = finite(o[k])
    return n !== undefined && n >= 0 ? Math.round(n) : DEFAULT_MINUTES[k]
  }
  return { single: pick('single'), outfit: pick('outfit'), tidy: pick('tidy'), wash: pick('wash') }
}

function parseData(raw: unknown): WardrobeData {
  const o = isObj(raw) ? raw : {}
  const slots = uniqueBy(o.slots, slotDef)
  return {
    slots: slots.length ? slots : DEFAULT_SLOTS.map((s) => structuredClone(s)),
    minutes: minutes(o.minutes),
    laundry: strList(o.laundry),
    dressCodes: uniqueBy(o.dressCodes, dressCode),
  }
}

const LAYERS: Record<string, ExtraLayer> = {
  skin: 'skin',
  under: 'under',
  over: 'over',
  貼膚: 'skin',
  衣物內: 'under',
  衣內: 'under',
  衣物外: 'over',
  衣外: 'over',
}
/** 額外服飾的層：看得懂的寫法，其他一律 over（衣物外） */
export const layerOf = (v: unknown): ExtraLayer => LAYERS[text(v).toLowerCase()] ?? 'over'

function startExtra(raw: unknown): Omit<ExtraWear, 'id'> | null {
  if (!isObj(raw)) return null
  const label = text(raw.label)
  const position = text(raw.position)
  if (!label || !position) return null
  const out: Omit<ExtraWear, 'id'> = { label, position, layer: layerOf(raw.layer) }
  if (text(raw.item)) out.item = text(raw.item)
  const style = strList(raw.style)
  if (style.length) out.style = style
  const d = finite(raw.exposureDelta)
  if (d !== undefined) out.exposureDelta = clamp(d, -100, 100)
  if (text(raw.identifying)) out.identifying = text(raw.identifying)
  const until = finite(raw.until)
  if (until !== undefined && until >= 0) out.until = Math.round(until)
  return out
}

function startPreset(raw: unknown): StartPreset | null {
  if (!isObj(raw)) return null
  const name = text(raw.name)
  if (!name) return null
  const out: StartPreset = { name, items: strList(raw.items) }
  if (text(raw.id)) out.id = text(raw.id)
  return out
}

function parseStart(raw: unknown): WardrobeStart {
  const o = isObj(raw) ? raw : {}
  const list = <T>(v: unknown, make: (x: unknown) => T | null) => (Array.isArray(v) ? v.map(make).filter((x): x is T => !!x) : [])
  return { worn: strList(o.worn), extras: list(o.extras, startExtra), presets: list(o.presets, startPreset) }
}

const dataCache = new WeakMap<World, WardrobeData>()
const startCache = new WeakMap<World, WardrobeStart>()

/** 世界資料：部位、換裝分鐘數、洗衣地點、服裝規範（缺的用預設） */
export function dataOf(world: World): WardrobeData {
  let d = dataCache.get(world)
  if (!d) dataCache.set(world, (d = parseData(world.modules?.[WARDROBE_ID])))
  return d
}

/** 開局：穿著的物品 id、額外服飾、套裝（清理過） */
export function startOf(world: World): WardrobeStart {
  let d = startCache.get(world)
  if (!d) startCache.set(world, (d = parseStart(world.start?.modules?.[WARDROBE_ID])))
  return d
}

// ---- 部位的解析 ----

/** 兩件搶同一個部位：可以戴好幾件的部位不算 */
export const clash = (many: ReadonlySet<string>, a: string[], b: string[]): boolean => a.some((s) => !many.has(s) && b.includes(s))
/** 可以同時戴好幾件的部位 id */
export const manySlots = (data: WardrobeData): Set<string> => new Set(data.slots.filter((s) => s.many).map((s) => s.id))

export const slotById = (data: WardrobeData, id: string): SlotDef | undefined => data.slots.find((s) => s.id === id)

const namesOf = (s: SlotDef) => [s.id, s.name, ...(s.aliases ?? [])]

/**
 * 依部位的 id、名稱、別名比對（簡繁、全形、大小寫不分）；比對不到時用「名稱包含在文字裡」的寬鬆比對（≥ 2 字的名稱，
 * 或結尾是單字名稱，例：高跟鞋 → 鞋）。寬鬆比對只在唯一一個部位符合（取最長的名稱）時成立
 */
export function matchSlot(data: WardrobeData, raw: string): SlotDef | undefined {
  const t = raw.trim()
  const key = nameKey(t)
  if (!key) return undefined
  const exact = data.slots.find((s) => namesOf(s).some((n) => nameKey(n) === key))
  if (exact) return exact
  let best: { slot: SlotDef; len: number } | undefined
  let tie = false
  for (const s of data.slots) {
    for (const n of [s.name, ...(s.aliases ?? [])]) {
      const nk = nameKey(n)
      const len = [...nk].length
      const hit = len >= 2 ? key.includes(nk) || (key.length >= 2 && nk.includes(key)) : !!nk && key.endsWith(nk)
      if (!hit) continue
      if (!best || len > best.len) {
        best = { slot: s, len }
        tie = false
      } else if (len === best.len && best.slot !== s) tie = true
    }
  }
  return best && !tie ? best.slot : undefined
}

/** 物品的 wearable.slot（字串或清單）→ 佔用的部位 id（第一個是主要部位，加上 occupies 展開的）；解析不了時空陣列 */
export function resolveSlots(data: WardrobeData, slot: unknown): string[] {
  const refs = Array.isArray(slot) ? slot : [slot]
  const out: string[] = []
  const add = (id: string) => {
    if (!out.includes(id)) out.push(id)
  }
  for (const r of refs) {
    const def = typeof r === 'string' ? matchSlot(data, r) : undefined
    if (!def) continue
    add(def.id)
    for (const o of def.occupies ?? []) if (slotById(data, o)) add(o)
  }
  return out
}

// ---- 開局：穿著的物品對照 inventory 的開局資料 ----

interface InvStartItem {
  /** inventory 開局物品的實例 id（沒寫 id 時是 'it0_' + 順序，和 inventory 的規則一致） */
  id: string
  def?: string
  container?: string
}

/** world.start.modules.inventory 的物品（只讀資料；格式錯的略過） */
function invStartItems(world: World): InvStartItem[] {
  const raw = world.start?.modules?.inventory
  const list = isObj(raw) && Array.isArray(raw.items) ? raw.items : []
  const out: InvStartItem[] = []
  list.forEach((x, i) => {
    if (!isObj(x)) return
    const given = text(x.id)
    const id = given && !out.some((o) => o.id === given) ? given : `it0_${i}`
    out.push({ id, ...(text(x.def) ? { def: text(x.def) } : {}), ...(text(x.container) ? { container: text(x.container) } : {}) })
  })
  return out
}

/** 目錄物品的 wearable 組件（world.modules.inventory.items[def].components.wearable） */
function catalogWearable(world: World, def: string | undefined): unknown {
  if (!def) return undefined
  const raw = world.modules?.inventory
  const items = isObj(raw) && Array.isArray(raw.items) ? raw.items : []
  const d = items.find((x) => isObj(x) && x.id === def)
  const comps = isObj(d) && isObj(d.components) ? d.components : undefined
  return comps?.wearable
}

const wearableSlot = (w: unknown): unknown => (isObj(w) ? w.slot : undefined)

/** 開局的穿著：依序穿上，同一個部位後來的取代先穿的；物品不在開局資料、不在隨身、不是衣物、部位解析不了的略過（checkData 回報） */
export function startWorn(world: World): WornEntry[] {
  const data = dataOf(world)
  const items = invStartItems(world)
  const many = manySlots(data)
  const worn: WornEntry[] = []
  for (const id of startOf(world).worn) {
    const it = items.find((x) => x.id === id)
    if (!it || (it.container && it.container !== CARRIED_FALLBACK_ID) || worn.some((w) => w.item === id)) continue
    const slots = resolveSlots(data, wearableSlot(catalogWearable(world, it.def)))
    if (!slots.length) continue
    for (let i = worn.length - 1; i >= 0; i--) if (clash(many, worn[i]!.slots, slots)) worn.splice(i, 1)
    worn.push({ item: id, slots })
  }
  return worn
}

/** 開局的套裝：沒寫 id 的用 'pre0_' + 順序（從 1 起） */
export function startPresets(world: World): OutfitPreset[] {
  const out: OutfitPreset[] = []
  startOf(world).presets.forEach((p, i) => {
    const id = p.id && !out.some((x) => x.id === p.id) ? p.id : `pre0_${i + 1}`
    out.push({ id, name: p.name, items: [...p.items] })
  })
  return out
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

export function wardrobeDataProblems(world: World): string[] {
  const out: string[] = []
  const rawData = world.modules?.[WARDROBE_ID]
  const data = isObj(rawData) ? rawData : {}

  // 部位
  const slotIds = new Set<string>()
  const rawSlots = listProblems('衣櫃的部位（slots）', data.slots, out)
  rawSlots.forEach((raw, i) => {
    if (!isObj(raw)) return void out.push(`衣櫃的部位第 ${i + 1} 項不是物件`)
    const id = text(raw.id)
    if (!id) return void out.push(`衣櫃的部位第 ${i + 1} 項沒有 id`)
    if (!text(raw.name)) out.push(`衣櫃的部位 ${id} 沒有名稱`)
    if (slotIds.has(id)) out.push(`衣櫃的部位 id「${id}」重複`)
    slotIds.add(id)
    for (const k of ['bare', 'formality'] as const) if (raw[k] !== undefined && finite(raw[k]) === undefined) out.push(`衣櫃的部位 ${id} 的 ${k} 要是數字`)
  })
  rawSlots.forEach((raw) => {
    if (!isObj(raw) || !text(raw.id)) return
    for (const k of ['coveredBy', 'occupies'] as const) {
      if (raw[k] === undefined) continue
      if (!Array.isArray(raw[k])) {
        out.push(`衣櫃的部位 ${text(raw.id)} 的 ${k} 要是清單`)
        continue
      }
      for (const ref of strList(raw[k])) if (!slotIds.has(ref)) out.push(`衣櫃的部位 ${text(raw.id)} 的 ${k} 指到不存在的部位「${ref}」`)
    }
  })

  // 換裝分鐘數
  if (data.minutes !== undefined) {
    if (!isObj(data.minutes)) out.push('衣櫃的換裝分鐘數（minutes）要是物件')
    else for (const k of ['single', 'outfit', 'tidy', 'wash']) {
      const v = (data.minutes as Record<string, unknown>)[k]
      if (v !== undefined && !(finite(v) !== undefined && (v as number) >= 0)) out.push(`衣櫃的換裝分鐘數 ${k} 要是 0 以上的數字`)
    }
  }

  // 洗衣地點
  listProblems('洗衣的地點（laundry）', data.laundry, out).forEach((raw) => {
    const id = text(raw)
    if (!id) out.push('洗衣的地點有空白的項目')
    else if (!world.locations[id]) out.push(`洗衣的地點「${id}」不存在`)
  })

  // 服裝規範
  const codeIds = new Set<string>()
  listProblems('服裝規範（dressCodes）', data.dressCodes, out).forEach((raw, i) => {
    if (!isObj(raw)) return void out.push(`服裝規範第 ${i + 1} 項不是物件`)
    const id = text(raw.id)
    if (!id) return void out.push(`服裝規範第 ${i + 1} 項沒有 id`)
    if (!text(raw.text)) out.push(`服裝規範 ${id} 沒有文字`)
    if (codeIds.has(id)) out.push(`服裝規範的 id「${id}」重複`)
    codeIds.add(id)
    if (raw.check !== undefined) {
      if (!isObj(raw.check)) out.push(`服裝規範 ${id} 的 check 要是物件`)
      else for (const k of ['formalityMin', 'exposureMax']) {
        const v = (raw.check as Record<string, unknown>)[k]
        if (v !== undefined && finite(v) === undefined) out.push(`服裝規範 ${id} 的 ${k} 要是數字`)
      }
    }
    if (raw.locations !== undefined) {
      if (!Array.isArray(raw.locations)) out.push(`服裝規範 ${id} 的 locations 要是清單`)
      else for (const loc of strList(raw.locations)) if (!world.locations[loc]) out.push(`服裝規範 ${id} 的地點「${loc}」不存在`)
    }
  })

  // 開局
  const rawStart = world.start?.modules?.[WARDROBE_ID]
  const start = isObj(rawStart) ? rawStart : {}
  const parsed = dataOf(world)
  const invItems = invStartItems(world)
  const wornSlots: { id: string; slots: string[] }[] = []
  listProblems('開局的穿著（worn）', start.worn, out).forEach((raw, i) => {
    const id = text(raw)
    if (!id) return void out.push(`開局的穿著第 ${i + 1} 項不是物品 id`)
    const it = invItems.find((x) => x.id === id)
    if (!it) return void out.push(`開局的穿著「${id}」不在開局的物品（inventory 的 start.items）裡`)
    if (it.container && it.container !== CARRIED_FALLBACK_ID) out.push(`開局的穿著「${id}」要在隨身容器（現在在「${it.container}」）`)
    const wear = catalogWearable(world, it.def)
    if (!isObj(wear)) return void out.push(`開局的穿著「${id}」不是衣物（目錄沒有 wearable）`)
    const slots = resolveSlots(parsed, wear.slot)
    if (!slots.length) return void out.push(`開局的穿著「${id}」不知道穿在哪裡（部位「${text(wear.slot)}」對不到）`)
    for (const w of wornSlots) if (clash(manySlots(parsed), w.slots, slots)) out.push(`開局的穿著「${w.id}」與「${id}」穿在同一個部位`)
    if (wornSlots.some((w) => w.id === id)) out.push(`開局的穿著「${id}」重複`)
    wornSlots.push({ id, slots })
  })
  const presetIds = new Set<string>()
  listProblems('開局的套裝（presets）', start.presets, out).forEach((raw, i) => {
    const label = `開局的套裝第 ${i + 1} 項`
    if (!isObj(raw)) return void out.push(`${label}不是物件`)
    if (!text(raw.name)) out.push(`${label}沒有名稱`)
    const id = text(raw.id)
    if (id) {
      if (presetIds.has(id)) out.push(`開局的套裝 id「${id}」重複`)
      presetIds.add(id)
    }
    listProblems(`${label}的物品（items）`, raw.items, out).forEach((x) => {
      const item = text(x)
      if (!item) out.push(`${label}的物品有空白的項目`)
      else if (!invItems.some((y) => y.id === item)) out.push(`${label}的物品「${item}」不在開局的物品（inventory 的 start.items）裡`)
    })
  })
  listProblems('開局的額外服飾（extras）', start.extras, out).forEach((raw, i) => {
    const label = `開局的額外服飾第 ${i + 1} 項`
    if (!isObj(raw)) return void out.push(`${label}不是物件`)
    if (!text(raw.label)) out.push(`${label}沒有 label`)
    if (!text(raw.position)) out.push(`${label}沒有 position`)
  })
  return out
}

export { cut }
