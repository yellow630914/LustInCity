// encounters 的資料（world.modules.encounters）：解析（不信任資料）與 checkData。
// 解析只留格式正確的表與條目（壞的略過，checkData 回報）；沒有資料時不擲。

import type { World } from '../../../kernel'
import { DEFAULT_DAY_PARTS } from '../../../kernel'
import { ENCOUNTERS_ID, type EncounterEntry, type EncounterTable } from './types'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const strList = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter(isStr) : undefined)

const rawOf = (world: World): unknown => world.modules?.[ENCOUNTERS_ID]
const rawTables = (world: World): unknown[] => {
  const raw = rawOf(world)
  return isObj(raw) && Array.isArray(raw.tables) ? raw.tables : []
}

/** 條目的文字候選（空白的去掉） */
export function textsOf(e: Pick<EncounterEntry, 'text'>): string[] {
  const list = Array.isArray(e.text) ? e.text : [e.text]
  return list.filter((t): t is string => isStr(t) && t.trim() !== '')
}

function entryOf(raw: unknown): EncounterEntry | null {
  if (!isObj(raw) || !isStr(raw.id) || !raw.id) return null
  const text = isStr(raw.text) ? raw.text : Array.isArray(raw.text) ? raw.text.filter(isStr) : []
  const e: EncounterEntry = { id: raw.id, text }
  if (!textsOf(e).length) return null
  if (typeof raw.weight === 'number') e.weight = raw.weight
  if (raw.weight !== undefined && !(typeof raw.weight === 'number' && raw.weight > 0)) return null
  const parts = strList(raw.parts)
  if (parts) e.parts = parts
  if (isStr(raw.npc) && raw.npc) e.npc = raw.npc
  if (raw.form === 'scene' || raw.form === 'vignette') e.form = raw.form
  else if (raw.form !== undefined) return null
  if (isStr(raw.hook) && raw.hook.trim()) e.hook = raw.hook.trim()
  if (typeof raw.cooldown === 'number' && raw.cooldown > 0) e.cooldown = raw.cooldown
  if (raw.once === true) e.once = true
  return e
}

function tableOf(raw: unknown): EncounterTable | null {
  if (!isObj(raw) || !isStr(raw.id) || !raw.id) return null
  if (typeof raw.chance !== 'number' || !(raw.chance >= 0 && raw.chance <= 1)) return null
  const entries: EncounterEntry[] = []
  const seen = new Set<string>()
  for (const x of Array.isArray(raw.entries) ? raw.entries : []) {
    const e = entryOf(x)
    if (!e || seen.has(e.id)) continue
    seen.add(e.id)
    entries.push(e)
  }
  const t: EncounterTable = { id: raw.id, chance: raw.chance, entries }
  if (isObj(raw.on)) {
    const on: NonNullable<EncounterTable['on']> = {}
    for (const k of ['via', 'from', 'to'] as const) {
      const list = strList(raw.on[k])
      if (list?.length) on[k] = list
    }
    t.on = on
  }
  return t
}

const cache = new WeakMap<World, EncounterTable[]>()

/** 解析後的表（依資料順序；表 id 重複時只留第一張；壞的略過） */
export function tablesOf(world: World): EncounterTable[] {
  const hit = cache.get(world)
  if (hit) return hit
  const out: EncounterTable[] = []
  const ids = new Set<string>()
  for (const raw of rawTables(world)) {
    const t = tableOf(raw)
    if (!t || ids.has(t.id)) continue
    ids.add(t.id)
    out.push(t)
  }
  cache.set(world, out)
  return out
}

/** 世界資料的問題（給人看的句子） */
export function encounterDataProblems(world: World): string[] {
  const raw = rawOf(world)
  if (raw === undefined) return []
  const out: string[] = []
  if (!isObj(raw)) return ['偶遇資料（world.modules.encounters）不是物件']
  if (raw.tables !== undefined && !Array.isArray(raw.tables)) return ['偶遇資料的 tables 不是清單']
  const parts = new Set((world.dayParts?.length ? world.dayParts : DEFAULT_DAY_PARTS).map((p) => p.id))
  const tableIds = new Set<string>()
  rawTables(world).forEach((rt, i) => {
    if (!isObj(rt) || !isStr(rt.id) || !rt.id) return void out.push(`偶遇表第 ${i + 1} 張沒有 id`)
    const t = rt.id
    if (tableIds.has(t)) out.push(`偶遇表 ${t} 的 id 重複`)
    tableIds.add(t)
    if (typeof rt.chance !== 'number' || !(rt.chance >= 0 && rt.chance <= 1)) out.push(`偶遇表 ${t} 的 chance 要在 0–1 之間`)
    if (rt.on !== undefined) {
      if (!isObj(rt.on)) out.push(`偶遇表 ${t} 的 on 不是物件`)
      else
        for (const k of ['from', 'to'] as const)
          for (const loc of strList(rt.on[k]) ?? []) if (!world.locations[loc]) out.push(`偶遇表 ${t} 的 on.${k} 的地點 ${loc} 不存在`)
    }
    const entryIds = new Set<string>()
    for (const [j, re] of (Array.isArray(rt.entries) ? rt.entries : []).entries()) {
      if (!isObj(re) || !isStr(re.id) || !re.id) {
        out.push(`偶遇表 ${t} 的第 ${j + 1} 則條目沒有 id`)
        continue
      }
      const label = `偶遇表 ${t} 的條目 ${re.id}`
      if (entryIds.has(re.id)) out.push(`${label} 的 id 重複`)
      entryIds.add(re.id)
      if (re.weight !== undefined && !(typeof re.weight === 'number' && re.weight > 0)) out.push(`${label} 的權重要大於 0`)
      for (const p of strList(re.parts) ?? []) if (!parts.has(p)) out.push(`${label} 的時段 ${p} 不存在`)
      if (re.npc !== undefined && !(isStr(re.npc) && world.characters[re.npc])) out.push(`${label} 的 npc ${String(re.npc)} 不是世界包的人物`)
      const texts = isStr(re.text) ? [re.text] : Array.isArray(re.text) ? re.text.filter(isStr) : []
      if (!texts.some((x) => x.trim())) out.push(`${label} 沒有文字`)
      if (re.form !== undefined && re.form !== 'vignette' && re.form !== 'scene') out.push(`${label} 的 form 只能是 vignette 或 scene`)
      if (re.form === 'scene' && !re.npc && texts.some((x) => x.includes('{npc}'))) out.push(`${label} 是短場景、文字寫了 {npc} 卻沒有 npc`)
    }
  })
  return out
}
