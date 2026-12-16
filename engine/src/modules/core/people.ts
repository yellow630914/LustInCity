// core.people：人物的建檔、筆記與最後出現的輪次（02 章 §2.4 實體記憶的最小版本）。
// 關係數值（12 章）是題材模組，不在這裡。

import type { GameModule, NpcState } from '../../kernel'

const npcOf = (p: Record<string, unknown>) => p.npc as NpcState
const noteOf = (p: Record<string, unknown>) => String(p.note ?? '').trim()

export const peopleModule: GameModule = {
  id: 'core.people',
  name: '人物',
  tier: 'core',
  chapter: '02 章 §2.4',
  events: {
    npc_created: {
      reduce(state, e) {
        const npc = structuredClone(npcOf(e.payload))
        state.npcs[npc.id] = npc
      },
      // 世界設定的角色第一次登場不算變化；敘事生成的新角色列出來，可以撤銷（萃取可能誤建）
      summary: (e) => (npcOf(e.payload).origin === 'narrative' ? `新人物：${npcOf(e.payload).name}（${npcOf(e.payload).age} 歲）` : null),
      icon: 'userPlus',
      undo: (ctx, e) => void ctx.emit('npc_removed', { npcId: npcOf(e.payload).id }),
      canUndo: (ctx, e) => npcOf(e.payload).origin === 'narrative' && !!ctx.state.npcs[npcOf(e.payload).id],
    },
    npc_removed(state, e) {
      delete state.npcs[String(e.payload.npcId)]
    },
    npc_noted: {
      reduce(state, e) {
        const npc = state.npcs[String(e.payload.npcId)]
        const note = noteOf(e.payload)
        if (npc && note && !npc.notes.includes(note)) npc.notes.push(note)
      },
      summary: (e, ctx) => `${ctx.state.npcs[String(e.payload.npcId)]?.name ?? String(e.payload.npcId)}：${noteOf(e.payload)}`,
      icon: 'notes',
      undo: (ctx, e) => void ctx.emit('npc_note_removed', { npcId: e.payload.npcId, note: noteOf(e.payload) }),
      canUndo: (ctx, e) => !!ctx.state.npcs[String(e.payload.npcId)]?.notes.includes(noteOf(e.payload)),
    },
    npc_note_removed(state, e) {
      const npc = state.npcs[String(e.payload.npcId)]
      if (npc) npc.notes = npc.notes.filter((n) => n !== noteOf(e.payload))
    },
    npc_seen(state, e) {
      const npc = state.npcs[String(e.payload.npcId)]
      if (npc) npc.lastSeenTurn = e.turn
    },
  },
}
