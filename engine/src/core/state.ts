// 最小的遊戲狀態：讓 AI 管線能跑起來的部分。各模組（經濟、衣櫃、關係……）之後在這裡加欄位。
// 狀態只能經由事件改變（01 章 R1）；applyEvent 是唯一寫入點。

import type { EntityId, GameEvent, GameTime, NarrativeEntry, TurnRecord } from './types'

export interface Protagonist {
  id: EntityId
  name: string
  age: number
  pronouns: string
  /** 外貌、背景等自由描述（15 章）；直接注入 prompt */
  description: string
}

export interface NpcState {
  id: EntityId
  name: string
  age: number
  description: string
  /** 萃取器記下的事實（02 章 §2.4 實體記憶的最小版本） */
  notes: string[]
  lastSeenTurn?: number
  origin: 'world' | 'narrative'
}

export interface GameState {
  version: 1
  turn: number
  time: GameTime
  locationId: string
  protagonist: Protagonist
  npcs: Record<EntityId, NpcState>
  /** 世界中所有已確認的事實（例：「主角在 23 樓借住」） */
  facts: string[]
  records: TurnRecord[]
  narrative: NarrativeEntry[]
  events: GameEvent[]
  nextSeq: number
}

export function newGameState(init: {
  protagonist: Protagonist
  locationId: string
  time?: GameTime
  npcs?: NpcState[]
}): GameState {
  const npcs: Record<EntityId, NpcState> = {}
  for (const n of init.npcs ?? []) npcs[n.id] = n
  return {
    version: 1,
    turn: 0,
    time: init.time ?? 8 * 60,
    locationId: init.locationId,
    protagonist: init.protagonist,
    npcs,
    facts: [],
    records: [],
    narrative: [],
    events: [],
    nextSeq: 1,
  }
}

/** 套用一個事件。新的事件型別在這裡加分支；未知型別只記錄、不改狀態。 */
export function applyEvent(state: GameState, e: GameEvent): void {
  state.events.push(e)
  switch (e.type) {
    case 'time_advanced':
      state.time += Number(e.payload.minutes ?? 0)
      break
    case 'moved':
      state.locationId = String(e.payload.to)
      break
    case 'fact_added': {
      const text = String(e.payload.text ?? '').trim()
      if (text && !state.facts.includes(text)) state.facts.push(text)
      break
    }
    case 'npc_created': {
      const npc = e.payload.npc as NpcState
      state.npcs[npc.id] = npc
      break
    }
    case 'npc_noted': {
      const npc = state.npcs[String(e.payload.npcId)]
      const note = String(e.payload.note ?? '').trim()
      if (npc && note && !npc.notes.includes(note)) npc.notes.push(note)
      break
    }
    case 'npc_seen': {
      const npc = state.npcs[String(e.payload.npcId)]
      if (npc) npc.lastSeenTurn = state.turn
      break
    }
    default:
      break
  }
}

/** 產生一個事件並套用。 */
export function emit(state: GameState, type: string, payload: Record<string, unknown>): GameEvent {
  const e: GameEvent = {
    id: `ev${state.nextSeq}`,
    seq: state.nextSeq,
    turn: state.turn,
    type,
    payload,
    at: state.time,
  }
  state.nextSeq += 1
  applyEvent(state, e)
  return e
}
