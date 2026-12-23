// treatment 的世界資料（world.modules.treatment）：解析與檢查。格式錯的項目讀取時略過，只在 checkData 回報。

import type { World } from '../../../kernel'
import { TREATMENT_ID, type Clinic, type TreatmentData } from './types'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const price = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1

function parseClinic(raw: unknown): Clinic | null {
  if (!isObj(raw) || !Array.isArray(raw.prices)) return null
  const [lo, hi] = raw.prices as unknown[]
  if (raw.prices.length !== 2 || !price(lo) || !price(hi) || lo > hi) return null
  const note = typeof raw.note === 'string' ? raw.note.trim() : ''
  return { prices: [lo, hi], ...(note ? { note } : {}) }
}

const cache = new WeakMap<World, TreatmentData>()

export function dataOf(world: World): TreatmentData {
  let data = cache.get(world)
  if (!data) {
    const raw = world.modules?.[TREATMENT_ID]
    const clinics: Record<string, Clinic> = {}
    if (isObj(raw) && isObj(raw.clinics))
      for (const [id, v] of Object.entries(raw.clinics)) {
        const c = parseClinic(v)
        if (c) clinics[id] = c
      }
    data = { clinics }
    cache.set(world, data)
  }
  return data
}

export function dataProblems(world: World): string[] {
  const raw = world.modules?.[TREATMENT_ID]
  if (raw === undefined) return []
  if (!isObj(raw) || !isObj(raw.clinics)) return ['treatment 的 clinics 要是物件（地點 id → { prices, note? }）']
  const out: string[] = []
  for (const [id, v] of Object.entries(raw.clinics)) {
    if (!world.locations[id]) out.push(`clinics「${id}」不是世界包裡的地點`)
    if (!parseClinic(v)) out.push(`clinics「${id}」的 prices 要是兩個正整數（低、高）`)
  }
  return out
}
