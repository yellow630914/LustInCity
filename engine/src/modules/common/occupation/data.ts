// occupation 的世界資料（world.modules.occupation）：解析（不信任資料，格式不對的項目略過）與資料問題（checkData）。
// 預設不寫世界觀名詞；具體的職業、薪資、班長都在世界包。工單 M5-occupation §1。

import type { World } from '../../../kernel'
import { stableUnit } from '../../../kernel'
import { PAY_FIELDS, PAY_WHEN, type Amount, type OccupationData, type OccupationDef, type OccupationPay, type PayField, type PayWhen, type ShiftSpec } from './types'

export const OCCUPATION_ID = 'occupation'

/** 沒有職業的 shift、也沒有類別的預設時用的一班 */
export const DEFAULT_SHIFT: ShiftSpec = { hours: 8, stamina: 30 }
export const DESCRIPTION_MAX = 300
const HOURS_MAX = 16

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const money = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

/** 一個 ≥ 0 的有限數，或兩個這樣的數（範圍；大小顛倒時對調） */
export function parseAmount(v: unknown): Amount | undefined {
  if (money(v)) return v
  if (Array.isArray(v) && v.length === 2 && money(v[0]) && money(v[1])) return v[0] <= v[1] ? [v[0], v[1]] : [v[1], v[0]]
  return undefined
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

/** 分成是 0–1 的比例：範圍的兩端都夾進去 */
function clampAmount01(a: Amount): Amount {
  return typeof a === 'number' ? clamp01(a) : [clamp01(a[0]), clamp01(a[1])]
}

/** 薪資（只留認得的欄位；格式不對的欄位丟掉） */
export function parsePay(raw: unknown): OccupationPay {
  const r = isObj(raw) ? raw : {}
  const pay: OccupationPay = {}
  for (const f of PAY_FIELDS) {
    const a = parseAmount(r[f])
    if (a !== undefined) pay[f] = f === 'commission' ? clampAmount01(a) : a
  }
  // 寫錯的值當沒寫（＝shift），問題由 occupationDataProblems 回報
  if (PAY_WHEN.includes(r.when as PayWhen)) pay.when = r.when as PayWhen
  return pay
}

const validHours = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= HOURS_MAX
const validStamina = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100

export function parseShift(raw: unknown): ShiftSpec | undefined {
  return isObj(raw) && validHours(raw.hours) && validStamina(raw.stamina) ? { hours: raw.hours, stamina: raw.stamina } : undefined
}

function parseOccupation(raw: unknown): OccupationDef | null {
  if (!isObj(raw)) return null
  const id = str(raw.id)
  const name = str(raw.name)
  if (!id || !name) return null
  const aliases = Array.isArray(raw.aliases) ? [...new Set(raw.aliases.map(str).filter(Boolean))] : []
  const shift = parseShift(raw.shift)
  const bonus = str(raw.bonus)
  return {
    id,
    name,
    ...(aliases.length ? { aliases } : {}),
    category: str(raw.category),
    pay: parsePay(raw.pay),
    ...(shift ? { shift } : {}),
    description: typeof raw.description === 'string' ? raw.description : '',
    ...(bonus ? { bonus } : {}),
  }
}

/** 世界資料 → 解析好的資料。不丟錯：格式不對的項目略過（問題由 occupationDataProblems 回報） */
export function parseOccupationData(raw: unknown): OccupationData {
  const r = isObj(raw) ? raw : {}
  const occupations: OccupationDef[] = []
  if (Array.isArray(r.occupations))
    for (const o of r.occupations) {
      const def = parseOccupation(o)
      if (def && !occupations.some((x) => x.id === def.id)) occupations.push(def)
    }
  const categories: Record<string, ShiftSpec> = {}
  const categoryBonus: Record<string, string> = {}
  for (const [k, v] of Object.entries(isObj(r.categories) ? r.categories : {})) {
    const name = k.trim()
    const shift = parseShift(v)
    if (name && shift) categories[name] = shift
    if (name && isObj(v) && str(v.bonus)) categoryBonus[name] = str(v.bonus)
  }
  return { occupations, categories, categoryBonus }
}

const cache = new WeakMap<World, OccupationData>()
/** World 載入後不變，解析結果快取 */
export function dataOf(world: World): OccupationData {
  let d = cache.get(world)
  if (!d) {
    d = parseOccupationData(world.modules?.[OCCUPATION_ID])
    cache.set(world, d)
  }
  return d
}

// ---- 資料問題 ----

function amountProblem(label: string, f: PayField, v: unknown): string | null {
  if (v === undefined) return null
  const a = parseAmount(v)
  if (a === undefined) return `${label}的 ${f} 要是 ≥ 0 的數，或兩個這樣的數（範圍）`
  if (f === 'commission' && (typeof a === 'number' ? a > 1 : a[1] > 1)) return `${label}的 commission 要在 0 到 1 之間`
  return null
}

function shiftProblem(label: string, v: unknown): string | null {
  if (v === undefined) return null
  if (!isObj(v)) return `${label}的 shift 格式不對`
  if (!validHours(v.hours)) return `${label}的 shift.hours 要是 1 到 ${HOURS_MAX} 的整數`
  if (!validStamina(v.stamina)) return `${label}的 shift.stamina 要在 0 到 100 之間`
  return null
}

/** world.modules.occupation 的格式問題（給人看的句子）；沒有資料不算問題（沒有職業，什麼工作都上不了） */
export function occupationDataProblems(world: World): string[] {
  const raw = world.modules?.[OCCUPATION_ID]
  if (raw === undefined) return []
  if (!isObj(raw)) return ['職業資料的格式不對']
  const out: string[] = []
  if (raw.occupations !== undefined && !Array.isArray(raw.occupations)) out.push('職業資料的 occupations 要是清單')
  const seen = new Set<string>()
  for (const [i, o] of (Array.isArray(raw.occupations) ? raw.occupations : []).entries()) {
    if (!isObj(o)) {
      out.push(`第 ${i + 1} 個職業的格式不對`)
      continue
    }
    const id = str(o.id)
    const label = id ? `職業 ${id}` : `第 ${i + 1} 個職業`
    if (!id) out.push(`${label}沒有 id`)
    else if (seen.has(id)) out.push(`${label}的 id 重複`)
    seen.add(id)
    if (!str(o.name)) out.push(`${label}沒有名稱`)
    if (o.pay !== undefined && !isObj(o.pay)) out.push(`${label}的 pay 格式不對`)
    else for (const f of PAY_FIELDS) out.push(...[amountProblem(label, f, (o.pay as Record<string, unknown> | undefined)?.[f])].filter((x): x is string => !!x))
    const when = isObj(o.pay) ? o.pay.when : undefined
    if (when !== undefined && !PAY_WHEN.includes(when as PayWhen)) out.push(`${label}的 pay.when 要是 ${PAY_WHEN.join('、')} 之一`)
    const sp = shiftProblem(label, o.shift)
    if (sp) out.push(sp)
    if (o.bonus !== undefined && !str(o.bonus)) out.push(`${label}的 bonus 要是文字（加成的代號）`)
    if (o.description !== undefined && typeof o.description !== 'string') out.push(`${label}的 description 要是文字`)
    else if (typeof o.description === 'string' && [...o.description].length > DESCRIPTION_MAX) out.push(`${label}的 description 超過 ${DESCRIPTION_MAX} 字`)
  }
  if (raw.categories !== undefined && !isObj(raw.categories)) out.push('職業資料的 categories 格式不對')
  else
    for (const [k, v] of Object.entries(raw.categories ?? {})) {
      const sp = v === undefined ? `類別 ${k}沒有內容` : shiftProblem(`類別 ${k}`, v)
      if (sp) out.push(sp)
      if (isObj(v) && v.bonus !== undefined && !str(v.bonus)) out.push(`類別 ${k}的 bonus 要是文字（加成的代號）`)
    }
  return out
}

// ---- 工資的落點（INV-67） ----

/**
 * 數字照用；範圍 [a, b] → a + (b − a) × stableUnit(seed, key)：兩端都是整數時四捨五入成整數，否則取到小數兩位。
 * 同一個存檔固定、key 不同（不同的工作）落點不同
 */
export function resolveAmount(seed: number, key: string, a: Amount | undefined): number {
  if (a === undefined) return 0
  if (typeof a === 'number') return a
  const v = a[0] + (a[1] - a[0]) * stableUnit(seed, key)
  return Number.isInteger(a[0]) && Number.isInteger(a[1]) ? Math.round(v) : Math.round(v * 100) / 100
}
