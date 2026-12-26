// core.people 共用的常數與讀取（index.ts 與 edit.ts 都用；對外從 index.ts 匯出）。

import type { GameState, ModuleContext, NpcFact, NpcState, Routine, World } from '../../../kernel'

/**
 * 人物名字與別名、描述的長度安全網（ADR 0021）：只擋失控的超長輸出。要寫多短寫在提示詞（萃取「角色」一段的格式說明），
 * 不是故事上的限制
 */
export const NPC_NAME_MAX = 40
export const NPC_DESC_MAX = 600
/** 一條人物事實的長度安全網（字）：只擋失控的超長輸出。「40 字內」寫在提示詞（E3、整理的「要寫的」；ADR 0021、0024） */
export const NPC_FACT_TEXT_MAX = 200
/** 筆記沒有寫重要度時（02 章 §2.4：值得記住） */
export const DEFAULT_FACT_IMPORTANCE = 3

/** 人物的名字（存檔優先，其次世界包）；都沒有時是 id */
export const nameOf = (ctx: ModuleContext, id: string) => ctx.state.npcs[id]?.name ?? ctx.world.characters[id]?.name ?? id

/** 這個人認得、而且沒有被玩家移除（登場過的看存檔，還沒登場的看世界包；ADR 0046 §4）。主角不是人物，是 false */
export function personActive(s: { state: Pick<GameState, 'npcs'>; world: Pick<World, 'characters'> }, id: string): boolean {
  const n = s.state.npcs[id]
  return n ? !n.removed : !!s.world.characters[id]
}

/** 這個人現在生效的常駐地點與作息（ADR 0078）：存檔寫的（玩家改過、正文建檔時寫的）優先，沒寫的那一項照世界包。讀的是原件，不要改 */
export function routineOf(s: { state: Pick<GameState, 'npcs'>; world: Pick<World, 'characters'> }, id: string): Routine {
  const [npc, def] = [s.state.npcs[id], s.world.characters[id]]
  const locationId = npc?.locationId ?? def?.locationId
  const schedule = npc?.schedule ?? def?.schedule
  return { ...(locationId ? { locationId } : {}), ...(schedule?.length ? { schedule } : {}) }
}

/** 他被叫過的每一個名字（不重複）：現在的名字與其他稱呼、世界包寫的、玩家改名之前的（edit.ts 的 npc_edited）。不認得的人是空的 */
export function everyName(ctx: ModuleContext, id: string): string[] {
  const [npc, def] = [ctx.state.npcs[id], ctx.world.characters[id]]
  const before = ctx.state.events.filter((e) => e.type === 'npc_edited' && e.payload.npcId === id).map((e) => e.payload.before)
  const all = [npc?.name, ...(npc?.aliases ?? []), def?.name, ...(def?.aliases ?? []), ...before]
  return [...new Set(all.filter((n): n is string => typeof n === 'string' && !!n.trim()))]
}

/** 有效的事實（沒有被取代或整理掉的），依產生的順序 */
export function activeFacts(npc: Pick<NpcState, 'facts'> | undefined): NpcFact[] {
  return (npc?.facts ?? []).filter((f) => !f.supersededBy)
}
