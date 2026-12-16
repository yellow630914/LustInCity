// 記帳（01 章 §4 第六步、02 章 §2.2.1）：把萃取結果寫成事件，組裝回合紀要。
// 萃取直接寫入的事件（人物、筆記、事實）記在萃取（extraction）的帳上：玩家可以在「本輪狀態變化」面板撤銷。
//
// 萃取的指令照這個順序交給指令匯流排（ADR 0007，只做結構檢查）：
//   時空的地點（arrive）→ 事件與狀態的指令 → 時空的時間（advance_time，推進到正文結束的時刻；指令已經推進過頭時不再推進）
// 正文替主角做的重大決定不記錄，標在本輪變化（ADR 0008）。

import type { CharacterTag, Command, ConfirmationRequest, GameTime, NarrativeBrief, TurnRecord } from '../core/types'
import { formatGameTime } from '../core/types'
import type { Extraction, SceneExtraction } from './extract'
import { resolveCommands } from './resolve'
import type { Session } from './session'
import { emit, locationName, moduleCtx } from './session'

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

/** 時空一段 → 萃取的同步指令：地點（arrive）放在最前面，時間（advance_time）放在最後面 */
export function sceneCommands(turn: number, scene: SceneExtraction | null, startTime: GameTime): { move: Command[]; time: Command[] } {
  const cmd = (n: number, type: string, params: Record<string, unknown>): Command => ({ id: `t${turn}.s${n}`, type, params, source: 'extraction', tier: 2 })
  const move = scene?.location ? [cmd(1, 'arrive', { to: scene.location, ...(scene.description ? { description: scene.description } : {}) })] : []
  // 時間從正文開始的時刻（判定摘要的時間，since）算起：和這一輪其他指令推進的時間不重複計算，
  // 其他指令已經推進過頭時不再推進；早於正文開始才算倒退
  const time = scene?.time
    ? [cmd(2, 'advance_time', { time: scene.time, ...(scene.day ? { day: scene.day } : {}), since: startTime })]
    : scene?.minutes !== undefined
      ? [cmd(2, 'advance_time', { minutes: scene.minutes, since: startTime })]
      : []
  return { move, time }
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
  const startTime = s.state.time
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
  // 萃取的指令：和意圖解析走同一條匯流排（來源 extraction，只做結構檢查，不再加環境時間；時間推進時照樣跑 tick）
  const scene = sceneCommands(turn, ex?.scene ?? null, startTime)
  const cmds = ex ? [...scene.move, ...ex.commands, ...scene.time] : []
  const exRes = cmds.length ? resolveCommands(s, cmds, { ambient: false }) : null
  // 正文替主角做的重大決定（萃取器回報的）：不記錄，標在本輪變化，玩家可以重生成（ADR 0008）
  for (const d of ex?.majorDecisions ?? []) s.kernel.holdDecision(moduleCtx(s), d)
  const facts = [...brief.facts, ...(ex?.facts ?? []), ...(exRes?.facts ?? [])]
  const line = ex?.narrativeLine ?? ''
  // 紀要的時間與地點是這一輪結束時的（萃取可能照正文移動、推進時間）
  const record: TurnRecord = {
    id: `rec${turn}`,
    turn,
    time: s.state.time,
    location: s.state.locationId,
    sceneMode: brief.sceneMode,
    characters: chars,
    facts,
    narrativeLine: line,
    text: assembleRecordText(s.state.time, locationName(s), chars, facts, line),
    // 這一輪的所有事件（判定、正文、萃取）；記錄紀要本身的事件除外
    ownedEventIds: s.state.events.filter((e) => e.turn === turn).map((e) => e.id),
    refRecordIds: [],
    status: 'final',
  }
  return { record, rejected: exRes?.rejected ?? [], pending: exRes?.pending ?? [] }
}
