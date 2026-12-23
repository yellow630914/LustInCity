// skills（題材模組）：技能是文字卡，附一到三級的加成（13 章 §2；ADR 0053；dev/work/M9-skills.md）。
//
// - 萃取照正文記（record_skill），玩家可以直接新增、改、刪。沒有檢定、經驗值、擲骰；不因為技能擋任何事。
// - 加成清單在世界資料（world.modules.skills.kinds）。標 waits 的，要有模組用貢獻點 skillReads 說它在讀才列出來。
// - 別的模組用 skills.bonus(代號) 讀：同一項只算最高的，每級 perLevel（預設 0.1），上限 0.3。
// - 百分比與等級不進正文的提示詞，只給名稱與一句話。
// 不 import 其他模組。

import type { GameModule } from '../../../kernel'
import { skillCommands } from './commands'
import { dataOf, dataProblems, startSkills } from './data'
import { skillEvents } from './events'
import { itemsOf } from './logic'
import { skillPanels, skillPrompt } from './present'
import { BONUS_CAP, SKILLS_ID, type SkillsState } from './types'

export { SKILLS_ID } from './types'
export type { Bonus, Skill, SkillKind, SkillsData, SkillsState } from './types'

export const skillsModule: GameModule<SkillsState> = {
  id: SKILLS_ID,
  name: '技能',
  tier: 'common',
  chapter: '13 章 §2',
  dependencies: ['core.time'],

  initState: (world, state) => ({ items: startSkills(world, state.time) }),
  checkData: dataProblems,
  events: skillEvents,
  commands: skillCommands,
  prompt: skillPrompt,

  queries: {
    /** (代號) → 這一項加成（0–0.3）；沒有就是 0 */
    bonus(ctx, code) {
      const best = Math.max(0, ...itemsOf(ctx).flatMap((s) => s.bonus.filter((b) => b.to === code).map((b) => b.level)))
      return Math.min(BONUS_CAP, best * dataOf(ctx.world).perLevel)
    },
    /** () → 技能卡（複本） */
    items: (ctx) => structuredClone(itemsOf(ctx)),
  },

  // 分頁（ADR 0035）：和身體狀態同一頁
  tabs: [{ id: 'condition', title: '角色狀態', icon: 'heart', order: 10 }],
  panels: skillPanels,
}
