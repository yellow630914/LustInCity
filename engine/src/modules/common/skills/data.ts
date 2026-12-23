// skills 的世界資料（world.modules.skills：加成清單）與開局資料（world.start.modules.skills）。格式錯的讀取時略過，只在 checkData 回報。

import type { GameTime, World } from '../../../kernel'
import { clipText, nameKey } from '../../../kernel'
import { BONUS_MAX, NAME_MAX, NOTE_MAX, PER_LEVEL, SKILLS_ID, type Bonus, type Skill, type SkillKind, type SkillsData } from './types'

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const str = (v: unknown, max: number): string => (typeof v === 'string' ? clipText(v.trim(), max) : '')

/** 等級夾在 1–3；看不懂時 undefined */
function levelOf(v: unknown): Bonus['level'] | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) ? (Math.min(3, Math.max(1, Math.round(n))) as Bonus['level']) : undefined
}

/** 清單裡認得的加成；同一項取最高 */
export function bonusList(raw: unknown, allowed: readonly SkillKind[]): Bonus[] {
  const out = new Map<string, Bonus['level']>()
  for (const b of Array.isArray(raw) ? raw : []) {
    if (!isObj(b) || !allowed.some((k) => k.id === b.to)) continue
    const level = levelOf(b.level)
    if (level) out.set(b.to as string, Math.max(level, out.get(b.to as string) ?? 1) as Bonus['level'])
  }
  return [...out].slice(0, BONUS_MAX).map(([to, level]) => ({ to, level }))
}

/** 照清單的順序排（比對「有沒有變」不受寫的順序影響） */
export const sorted = (bonus: Bonus[], kinds: readonly SkillKind[]) => {
  const at = (b: Bonus) => kinds.findIndex((k) => k.id === b.to)
  return [...bonus].sort((a, b) => at(a) - at(b))
}

const cache = new WeakMap<World, SkillsData>()

export function dataOf(world: World): SkillsData {
  let data = cache.get(world)
  if (!data) {
    const raw = world.modules?.[SKILLS_ID]
    const obj = isObj(raw) ? raw : {}
    const kinds: SkillKind[] = []
    for (const k of Array.isArray(obj.kinds) ? obj.kinds : []) {
      if (!isObj(k)) continue
      const id = str(k.id, NAME_MAX)
      const name = str(k.name, NAME_MAX)
      if (!id || !name || kinds.some((x) => x.id === id)) continue
      kinds.push({ id, name, hint: str(k.hint, NOTE_MAX), ...(k.waits === true ? { waits: true as const } : {}) })
    }
    const per = obj.perLevel
    data = { kinds, perLevel: typeof per === 'number' && Number.isFinite(per) && per > 0 ? per : PER_LEVEL }
    cache.set(world, data)
  }
  return data
}

const startItems = (world: World): unknown[] => {
  const raw = world.start?.modules?.[SKILLS_ID]
  return isObj(raw) && Array.isArray(raw.items) ? raw.items : []
}

export function startSkills(world: World, at: GameTime): Skill[] {
  const { kinds } = dataOf(world)
  const out: Skill[] = []
  for (const raw of startItems(world)) {
    if (!isObj(raw)) continue
    const name = str(raw.name, NAME_MAX)
    if (!name || out.some((s) => nameKey(s.name) === nameKey(name))) continue
    const note = str(raw.note, NOTE_MAX)
    out.push({ id: `k0_${out.length + 1}`, name, ...(note ? { note } : {}), bonus: sorted(bonusList(raw.bonus, kinds), kinds), at })
  }
  return out
}

export function dataProblems(world: World): string[] {
  const out: string[] = []
  const raw = world.modules?.[SKILLS_ID]
  if (raw !== undefined) {
    if (!isObj(raw) || (raw.kinds !== undefined && !Array.isArray(raw.kinds))) out.push('skills 要是 { kinds: [{ id, name, hint, waits? }], perLevel? }')
    else {
      const list = (raw.kinds ?? []) as unknown[]
      if (dataOf(world).kinds.length !== list.length) out.push('skills 的 kinds 有缺 id 或 name、或 id 重複的項目')
      if (raw.perLevel !== undefined && !(typeof raw.perLevel === 'number' && raw.perLevel > 0)) out.push('skills 的 perLevel 要是正數')
    }
  }
  const start = world.start?.modules?.[SKILLS_ID]
  if (start === undefined) return out
  if (!isObj(start) || (start.items !== undefined && !Array.isArray(start.items))) return [...out, '開局的 skills 要是 { items: [{ name, note?, bonus? }] }']
  const { kinds } = dataOf(world)
  const seen = new Set<string>()
  for (const [i, v] of startItems(world).entries()) {
    const name = isObj(v) ? str(v.name, NAME_MAX) : ''
    const where = `開局的技能「${name || `第 ${i + 1} 筆`}」`
    if (!name) out.push(`${where}沒有名稱`)
    else if (seen.has(nameKey(name))) out.push(`${where}重複`)
    seen.add(nameKey(name))
    const bonus = isObj(v) ? v.bonus : undefined
    if (bonus === undefined) continue
    const ok = Array.isArray(bonus) && bonus.length <= BONUS_MAX && bonus.every((b) => isObj(b) && kinds.some((k) => k.id === b.to) && [1, 2, 3].includes(b.level as number))
    if (!ok) out.push(`${where}的 bonus 要是最多 ${BONUS_MAX} 項 { to, level 1–3 }，to 是 kinds 裡的代號`)
  }
  return out
}
