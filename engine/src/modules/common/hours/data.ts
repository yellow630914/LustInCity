// hours 的資料（world.modules.hours）與時段小工具（04 章 §5；工單 M4-hours；ADR 0039 §5）。
//
// 世界資料不信任：型別不對的欄位丟掉。World 載入後不變，解析結果用 WeakMap 快取。
// checkData 只回報「格式錯」的資料；沒有資料就是一直開，不算問題。
// 時段的 id 與名稱來自世界包的 dayParts；沒有時用框架預設（DEFAULT_DAY_PARTS）。

import type { World } from '../../../kernel'
import { dayPartIndex, dayPartOf, MINUTES_PER_DAY } from '../../../kernel'

export const HOURS_ID = 'hours'

/** world.modules.hours */
export interface HoursData {
  places?: Record<string, PlaceHours>
}

export interface PlaceHours {
  /** 開放的時段（世界包 dayParts 的 id；沒有 dayParts 時是框架預設的 id）。省略：一直開 */
  open?: string[]
  /** 各時段的氛圍（一句話，給正文）；沒寫的時段沒有 */
  ambiance?: Record<string, string>
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

// ---- 時段 ----

export interface PartInfo {
  id: string
  name: string
}

const partsCache = new WeakMap<World, PartInfo[]>()

/** 這個世界的時段，依一天裡的開始時刻排（不依資料的順序；跨過午夜的那一個從它開始的時刻算） */
export function dayPartsOf(world: World): PartInfo[] {
  let list = partsCache.get(world)
  if (!list) {
    const base = MINUTES_PER_DAY
    const found: { id: string; name: string; start: number }[] = []
    for (let m = 0; m < MINUTES_PER_DAY; m++) {
      if (dayPartIndex(world.dayParts, base + m) === dayPartIndex(world.dayParts, base + m - 1)) continue
      const p = dayPartOf(world.dayParts, base + m)
      if (!found.some((f) => f.id === p.id)) found.push({ id: p.id, name: p.name, start: m })
    }
    list = found.sort((a, b) => a.start - b.start).map(({ id, name }) => ({ id, name }))
    partsCache.set(world, list)
  }
  return list
}

/** 一串時段 id 的名稱，依時段順序用「、」連接（不認得的 id 用它自己） */
export function partNames(world: World, ids: readonly string[]): string {
  const parts = dayPartsOf(world)
  const rank = (id: string) => {
    const i = parts.findIndex((p) => p.id === id)
    return i < 0 ? parts.length : i
  }
  return [...new Set(ids)]
    .sort((a, b) => rank(a) - rank(b))
    .map((id) => parts.find((p) => p.id === id)?.name ?? id)
    .join('、')
}

/** 一天的每一分鐘（0–1439）落在哪個時段 id（有快取） */
const minuteCache = new WeakMap<World, string[]>()
function partByMinute(world: World): string[] {
  let a = minuteCache.get(world)
  if (!a) {
    a = Array.from({ length: MINUTES_PER_DAY }, (_, m) => dayPartOf(world.dayParts, MINUTES_PER_DAY + m).id)
    minuteCache.set(world, a)
  }
  return a
}

const clock = (m: number): string => {
  const x = ((m % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY
  return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`
}

/**
 * 一串開放時段 id 的實際鐘點，例「18:00–02:00」。相連的時段合併成一段，跨午夜照寫；
 * 不相連的幾段用「、」連接；涵蓋整天寫「全天」；一個都對不上（不認得的 id）回傳空字串。
 */
export function openSpans(world: World, ids: readonly string[]): string {
  const by = partByMinute(world)
  const open = by.map((id) => ids.includes(id))
  const n = open.length
  if (!open.some(Boolean)) return ''
  if (open.every(Boolean)) return '全天'
  const runs: string[] = []
  for (let m = 0; m < n; m++) {
    if (!open[m] || open[(m + n - 1) % n]) continue
    let e = m
    while (open[(e + 1) % n]) e++
    runs.push(`${clock(m)}–${clock(e + 1)}`)
  }
  return runs.join('、')
}

// ---- 資料 ----

const cache = new WeakMap<World, Record<string, PlaceHours>>()

function parsePlace(v: unknown): PlaceHours | undefined {
  if (!isRecord(v)) return undefined
  const out: PlaceHours = {}
  if (Array.isArray(v.open)) out.open = v.open.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim())
  if (isRecord(v.ambiance)) {
    const amb: Record<string, string> = {}
    for (const [k, s] of Object.entries(v.ambiance)) if (typeof s === 'string' && s.trim()) amb[k] = s.trim()
    if (Object.keys(amb).length) out.ambiance = amb
  }
  return out
}

/** 各地點的開放時段與氛圍（有快取；格式不對的略過） */
export function placesOf(world: World): Record<string, PlaceHours> {
  let d = cache.get(world)
  if (!d) {
    d = {}
    const raw = world.modules?.[HOURS_ID]?.places
    if (isRecord(raw)) for (const [id, v] of Object.entries(raw)) {
      const p = parsePlace(v)
      if (p) d[id] = p
    }
    cache.set(world, d)
  }
  return d
}

/** 世界資料的問題（給人看的句子） */
export function hoursDataProblems(world: World): string[] {
  const out: string[] = []
  const raw = world.modules?.[HOURS_ID]
  if (raw === undefined) return out
  if (raw.places === undefined) return out
  if (!isRecord(raw.places)) return ['places 要是以地點 id 為鍵的物件']
  const ids = new Set(dayPartsOf(world).map((p) => p.id))
  const known = ids.size ? `（有：${[...ids].join('、')}）` : ''
  for (const [id, v] of Object.entries(raw.places)) {
    if (!world.locations[id]) out.push(`營業時段的地點 ${id} 不存在`)
    if (!isRecord(v)) {
      out.push(`營業時段的 ${id} 要是物件`)
      continue
    }
    if (v.open !== undefined) {
      if (!Array.isArray(v.open)) out.push(`${id} 的 open 要是時段 id 的清單`)
      else if (!v.open.length) out.push(`${id} 的 open 是空的（永遠不開；要一直開請省略）`)
      else
        for (const p of v.open) {
          if (typeof p !== 'string' || !ids.has(p.trim())) out.push(`${id} 的 open 有不認得的時段 ${typeof p === 'string' ? p : JSON.stringify(p)}${known}`)
        }
    }
    if (v.ambiance !== undefined) {
      if (!isRecord(v.ambiance)) out.push(`${id} 的 ambiance 要是以時段 id 為鍵的物件`)
      else
        for (const [p, s] of Object.entries(v.ambiance)) {
          if (!ids.has(p)) out.push(`${id} 的 ambiance 有不認得的時段 ${p}${known}`)
          if (typeof s !== 'string') out.push(`${id} 的 ambiance.${p} 要是字串`)
        }
    }
  }
  return out
}
