// 記帳（01 章 §4 第六步、02 章 §2.2.1）：把萃取結果寫成事件，組裝回合紀要。
// 萃取直接寫入的事件（人物、筆記、事實）記在萃取（extraction）的帳上：玩家可以在「本輪狀態變化」面板撤銷。

import type { CharacterTag, ConfirmationRequest, NarrativeBrief, TurnRecord } from '../core/types'
import { formatGameTime } from '../core/types'
import type { Extraction } from './extract'
import { resolveCommands } from './resolve'
import type { Session } from './session'
import { emit } from './session'

export const RECORD_MAX = 120

function newNpcId(s: Session, name: string): string {
  // 事件序號整個存檔唯一，所以 id 不會和其他分支撞號
  let n = s.state.nextSeq
  let id: string
  do id = `npc_${(n++).toString(36)}_${name.length}`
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
  /** 這一輪的回合紀要（還沒寫入；由 turn.ts 以 record_written 事件寫入） */
  record: TurnRecord
  /** 萃取指令中被拒絕的（給正文以外的「本輪狀態變化」；事件日誌另有 command_rejected） */
  rejected: string[]
  /** 萃取指令中等待玩家確認的 */
  pending: ConfirmationRequest[]
}

export function bookkeep(s: Session, brief: NarrativeBrief, ex: Extraction | null): Bookkeeping {
  const turn = s.state.turn
  const chars: CharacterTag[] = []
  if (ex) {
    s.kernel.withCause({ source: 'extraction' }, () => {
      for (const n of ex.newNpcs) {
        if (findNpcId(s, n.name)) continue
        const id = newNpcId(s, n.name)
        emit(s, 'npc_created', { npc: { id, name: n.name, age: n.age, description: n.description, notes: [], origin: 'narrative' } })
      }
      for (const c of ex.characters) {
        const id = findNpcId(s, c.name)
        if (!id) continue // 沒有建檔的路人不放進人物標籤
        if (!s.state.npcs[id]) {
          // 世界設定中的角色第一次登場：建立狀態
          const def = s.world.characters[id]!
          emit(s, 'npc_created', { npc: { id, name: def.name, age: def.age, description: def.description, notes: [], origin: 'world' } })
        }
        if (c.role === 'present') emit(s, 'npc_seen', { npcId: id })
        chars.push({ id, name: c.name, role: c.role })
      }
      for (const n of ex.npcNotes) {
        const id = findNpcId(s, n.name)
        if (id && s.state.npcs[id]) emit(s, 'npc_noted', { npcId: id, note: n.note })
      }
      // 已經知道的事實不再記一次（撤銷時才不會把原本就知道的事實刪掉）
      for (const f of ex.facts) if (!s.state.facts.includes(f)) emit(s, 'fact_added', { text: f })
    })
  }
  // 萃取器提出的指令：和意圖解析走同一條匯流排（來源 extraction，不再加環境時間）
  const exRes = ex?.commands.length ? resolveCommands(s, ex.commands, { ambient: false }) : null
  const facts = [...brief.facts, ...(ex?.facts ?? []), ...(exRes?.facts ?? [])]
  const line = ex?.narrativeLine ?? ''
  const record: TurnRecord = {
    id: `rec${turn}`,
    turn,
    time: s.state.time,
    location: s.state.locationId,
    sceneMode: brief.sceneMode,
    characters: chars,
    facts,
    narrativeLine: line,
    text: assembleRecordText(s.state.time, brief.location, chars, facts, line),
    // 這一輪的所有事件（判定、正文、萃取）；記錄紀要本身的事件除外
    ownedEventIds: s.state.events.filter((e) => e.turn === turn).map((e) => e.id),
    refRecordIds: [],
    status: 'final',
  }
  return { record, rejected: exRes?.rejected ?? [], pending: exRes?.pending ?? [] }
}
