// core.people：人物的建檔、筆記與最後出現的輪次（02 章 §2.4 實體記憶的最小版本）。
// 關係數值（12 章）是題材模組，不在這裡。

import type { GameModule, NpcState } from '../../kernel'

export const peopleModule: GameModule = {
  id: 'core.people',
  name: '人物',
  tier: 'core',
  chapter: '02 章 §2.4',
  events: {
    npc_created(state, e) {
      const npc = e.payload.npc as NpcState
      state.npcs[npc.id] = npc
    },
    npc_noted(state, e) {
      const npc = state.npcs[String(e.payload.npcId)]
      const note = String(e.payload.note ?? '').trim()
      if (npc && note && !npc.notes.includes(note)) npc.notes.push(note)
    },
    npc_seen(state, e) {
      const npc = state.npcs[String(e.payload.npcId)]
      if (npc) npc.lastSeenTurn = state.turn
    },
  },
}
