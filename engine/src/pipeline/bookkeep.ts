// 記帳（01 章 §4 第六步、02 章 §2.2.1）：把萃取結果寫成事件，組裝回合紀要。

import type { CharacterTag, GameEvent, NarrativeBrief, TurnRecord } from '../core/types'
import { formatGameTime } from '../core/types'
import type { Extraction } from './extract'
import { resolveCommands } from './resolve'
import type { Session } from './session'
import { emit } from './session'

export const RECORD_MAX = 120

let npcSeq = 0
function newNpcId(s: Session, name: string): string {
  let id: string
  do id = `npc_${(++npcSeq).toString(36)}_${name.length}`
  while (s.state.npcs[id])
  return id
}

function findNpcId(s: Session, name: string): string | undefined {
  const n = Object.values(s.state.npcs).find((x) => x.name === name)
  if (n) return n.id
  return Object.values(s.world.characters).find((c) => c.name === name)?.id
}

/** 組裝紀要文字：時間 + 地點 + 人物標籤 + 事實 + narrativeLine，不超過 120 字。 */
export function assembleRecordText(time: number, location: string, chars: CharacterTag[], facts: string[], line: string): string {
  const head = `[${formatGameTime(time)}｜${location}${chars.length ? `｜${chars.map((c) => c.name).join('、')}` : ''}]`
  let text = head
  if (line) text += ` ${line}`
  for (const f of facts) {
    const next = `${text}；${f}`
    if (next.length > RECORD_MAX) break
    text = next
  }
  return text.length > RECORD_MAX ? text.slice(0, RECORD_MAX - 1) + '…' : text
}

export interface Bookkeeping {
  record: TurnRecord
  /** 萃取指令中被拒絕、或等待玩家確認的（給「本輪狀態變化」面板） */
  rejected: string[]
  pending: import('../kernel/types').ConfirmationRequest[]
}

export function bookkeep(
  s: Session,
  brief: NarrativeBrief,
  ex: Extraction | null,
  resolvedEvents: GameEvent[],
): Bookkeeping {
  const events: GameEvent[] = [...resolvedEvents]
  const chars: CharacterTag[] = []
  if (ex) {
    for (const n of ex.newNpcs) {
      if (findNpcId(s, n.name)) continue
      const id = newNpcId(s, n.name)
      events.push(emit(s, 'npc_created', { npc: { id, name: n.name, age: n.age, description: n.description, notes: [], origin: 'narrative' } }))
    }
    for (const c of ex.characters) {
      const id = findNpcId(s, c.name)
      if (!id) continue // 沒有建檔的路人不放進人物標籤
      if (!s.state.npcs[id]) {
        // 世界設定中的角色第一次登場：建立狀態
        const def = s.world.characters[id]!
        events.push(emit(s, 'npc_created', { npc: { id, name: def.name, age: def.age, description: def.description, notes: [], origin: 'world' } }))
      }
      if (c.role === 'present') events.push(emit(s, 'npc_seen', { npcId: id }))
      chars.push({ id, name: c.name, role: c.role })
    }
    for (const n of ex.npcNotes) {
      const id = findNpcId(s, n.name)
      if (id && s.state.npcs[id]) events.push(emit(s, 'npc_noted', { npcId: id, note: n.note }))
    }
    for (const f of ex.facts) events.push(emit(s, 'fact_added', { text: f }))
  }
  // 萃取器提出的指令：和意圖解析走同一條匯流排（來源 extraction，不再加環境時間）
  const exRes = ex?.commands.length ? resolveCommands(s, ex.commands, { ambient: false }) : null
  if (exRes) events.push(...exRes.events)
  const facts = [...brief.facts, ...(ex?.facts ?? []), ...(exRes?.facts ?? [])]
  const line = ex?.narrativeLine ?? ''
  const record: TurnRecord = {
    id: `rec${s.state.turn}`,
    turn: s.state.turn,
    time: s.state.time,
    location: s.state.locationId,
    sceneMode: brief.sceneMode,
    characters: chars,
    facts,
    narrativeLine: line,
    text: assembleRecordText(s.state.time, brief.location, chars, facts, line),
    ownedEventIds: events.map((e) => e.id),
    refRecordIds: [],
    status: 'final',
  }
  return { record, rejected: exRes?.rejected ?? [], pending: exRes?.pending ?? [] }
}
