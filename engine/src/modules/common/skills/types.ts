import type { GameTime } from '../../../kernel'

export const SKILLS_ID = 'skills'
/** 每張卡最多幾項加成 */
export const BONUS_MAX = 2
/** 同一項加成的上限 */
export const BONUS_CAP = 0.3
export const PER_LEVEL = 0.1
export const NAME_MAX = 20
export const NOTE_MAX = 120
/** 改過名稱的卡記住幾個舊名稱 */
export const ALIAS_MAX = 5
export const LEVEL_WORDS = ['懂一點', '熟練', '拿手'] as const

export interface SkillKind {
  id: string
  name: string
  hint: string
  /** 要有模組用貢獻點 skillReads 說它在讀這個代號，才列出來 */
  waits?: true
}
export interface SkillsData {
  kinds: SkillKind[]
  perLevel: number
}

export interface Bonus {
  to: string
  level: 1 | 2 | 3
}
export interface Skill {
  id: string
  name: string
  note?: string
  bonus: Bonus[]
  at: GameTime
  /** 玩家改名之前的名稱：舊寫法再記一次、別的版本重放刪改時認得出是同一張 */
  aliases?: string[]
}
export interface SkillsState {
  items: Skill[]
}
