// 找卡、目前列出哪些加成、加成的文字。都只讀。

import type { ModuleContext } from '../../../kernel'
import { nameKey } from '../../../kernel'
import { dataOf } from './data'
import { BONUS_MAX, LEVEL_WORDS, SKILLS_ID, type Bonus, type Skill, type SkillKind, type SkillsState } from './types'

export const itemsOf = (ctx: ModuleContext) => ctx.slice<SkillsState>(SKILLS_ID)?.items ?? []

/** 名稱相同的；都沒有才看改名之前的名稱 */
export function findByName(items: readonly Skill[], name: string): Skill | undefined {
  const key = nameKey(name)
  if (!key) return undefined
  return items.find((s) => nameKey(s.name) === key) ?? items.find((s) => s.aliases?.some((a) => nameKey(a) === key))
}

/** 目前列出的加成：沒標 waits 的，加上有模組說在讀的 */
export function shownKinds(ctx: ModuleContext): SkillKind[] {
  const reading = new Set(ctx.gather<unknown>('skillReads').flatMap((c) => (Array.isArray(c.value) ? (c.value as unknown[]) : [])))
  return dataOf(ctx.world).kinds.filter((k) => !k.waits || reading.has(k.id))
}

/** 寫進卡的加成：看得到的照新的寫，看不到的（還沒有人讀）有空位就留著 */
export function mergeBonus(old: readonly Bonus[], written: Bonus[], shown: readonly SkillKind[]): Bonus[] {
  const hidden = old.filter((b) => !shown.some((k) => k.id === b.to))
  return [...written, ...hidden].slice(0, BONUS_MAX)
}

/** 看得到的加成：「直播 1」或（words）「直播・熟練」 */
export function bonusWords(skill: Skill, shown: readonly SkillKind[], words = false): string[] {
  return skill.bonus.flatMap((b) => {
    const kind = shown.find((k) => k.id === b.to)
    return kind ? [words ? `${kind.name}・${LEVEL_WORDS[b.level - 1]}` : `${kind.name} ${b.level}`] : []
  })
}

/** 玩家打的「直播 2、應對 1」（名稱或代號；沒寫等級算 1）。看不懂時回傳理由 */
export function parseBonusText(text: string, shown: readonly SkillKind[]): Bonus[] | string {
  const out: Bonus[] = []
  for (const part of text.normalize('NFKC').split(/[,、;\n/]+/).map((p) => p.trim()).filter(Boolean)) {
    const m = /^(.*?)[\s・·:]*([1-3]|懂一點|熟練|拿手)?$/.exec(part)!
    const word = m[1]!.trim()
    const kind = shown.find((k) => nameKey(k.name) === nameKey(word) || nameKey(k.id) === nameKey(word))
    if (!kind) return `認不得的加成「${part}」（可以寫：${shown.map((k) => `${k.name} 1–3`).join('、') || '沒有'}）`
    if (out.some((b) => b.to === kind.id)) return `「${kind.name}」寫了兩次`
    const level = m[2] ? (/\d/.test(m[2]) ? Number(m[2]) : LEVEL_WORDS.indexOf(m[2] as (typeof LEVEL_WORDS)[number]) + 1) : 1
    out.push({ to: kind.id, level: level as Bonus['level'] })
  }
  return out.length > BONUS_MAX ? `最多 ${BONUS_MAX} 項` : out
}
