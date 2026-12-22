// 遊戲狀態的資料形狀：任何世界觀都有的核心欄位（時間、地點、主角、人物、事實、紀要、正文、事件日誌），
// 加上 modules：各模組自己的狀態（state.modules[模組 id]），由模組的 initState 建立。
// 狀態只能經由事件改變（01 章 §5）；寫入點是 kernel 的 apply（engine/src/kernel/kernel.ts），
// 每個事件型別由擁有它的模組的 reducer 處理。

import { newSeed } from './rng'
import type { ActiveScene, ConfirmationRequest, EntityId, GameEvent, GameTime, NarrativeEntry, TurnRecord } from './types'
import { MAIN_BRANCH } from './types'

export interface Protagonist {
  id: EntityId
  name: string
  age: number
  pronouns: string
  /** 外貌、背景等自由描述（15 章）；直接注入 prompt */
  description: string
  /** 正文裡別人對主角用的其他稱呼（萃取記下，辨識人物時排除主角用；ADR 0009）。舊存檔沒有 */
  aliases?: string[]
}

/**
 * 人物的一條事實（02 章 §2.4 Fact、ADR 0024）：質性的「發生過什麼、知道什麼」；關係的數值不放這裡（12 章）。
 * 只經由 core.people 的事件改變（npc_noted、npc_note_removed、npc_facts_merged；玩家手動改的 npc_note_edited、npc_note_deleted）。
 */
export interface NpcFact {
  /** f + 產生它的事件序號（整理產生的是 f + 序號 + _第幾條）：重播一致、所有分支唯一。舊存檔轉過來的是 fo1、fo2… */
  id: string
  /** 寫短的要求在提示詞（E3、整理的「要寫的」）；程式只截到安全網（core.people 的 NPC_FACT_TEXT_MAX） */
  text: string
  /** 記下的輪次 */
  turn: number
  /** 記下的遊戲時間；舊存檔轉過來的沒有 */
  time?: GameTime
  /** 1–5（欄位的值域） */
  importance: number
  /** 被哪一條取代或整理掉：有值就是已經不成立（不進人物檔案、不進檢索） */
  supersededBy?: string
  /** 整理產生的：整理了哪些事實 */
  mergedFrom?: string[]
}

export interface NpcState {
  id: EntityId
  name: string
  /** 其他稱呼（02 章 §2.4 aliases）：世界包寫的，加上正文用過的（ADR 0009）。舊存檔沒有 */
  aliases?: string[]
  age: number
  description: string
  /** 人物事實（02 章 §2.4 實體記憶；ADR 0024）。有效的＝沒有 supersededBy 的。取代了 M2 之前的 notes */
  facts: NpcFact[]
  /** 最後一次在場（人物標籤 present）的輪次與遊戲時間 */
  lastSeenTurn?: number
  lastSeenTime?: GameTime
  origin: 'world' | 'narrative'
  /**
   * 玩家移除了這個人（ADR 0046 §4）：之後不再出現——不在名單、在場、檢索、偶遇裡，指令也找不到他。資料留著，只是標記：
   * 已經存在的紀要、欠款、契約照樣顯示得出名字，玩家可以恢復。用 core.people 的 personActive 判斷
   */
  removed?: true
}

/** 舊存檔的筆記轉成事實時的重要度（02 章 §2.4：「值得記住」） */
export const OLD_NOTE_IMPORTANCE = 3

/**
 * 舊格式的人物（M2 之前：notes: string[]，沒有 facts）就地轉成新格式（ADR 0024）：notes 依序變成 fo1、fo2…
 * （重要度 OLD_NOTE_IMPORTANCE、輪次 lastSeenTurn ?? 0、沒有時間），刪掉 notes。同樣的文字（去掉頭尾空白後）只留第一次出現的
 * （INV-38「同一個人同樣文字的有效事實只記一次」，M2-BND-15）。已經是新格式的不動。
 * 確定的（同樣的輸入得到同樣的結果），讀檔與重播（舊的 npc_created 事件）共用。回傳有沒有轉換
 */
export function migrateNpc(npc: NpcState): boolean {
  const old = npc as NpcState & { notes?: unknown }
  if (Array.isArray(npc.facts) && !('notes' in old)) return false
  if (!Array.isArray(npc.facts)) {
    const notes = Array.isArray(old.notes) ? old.notes : []
    const texts = notes.map((x) => (typeof x === 'string' ? x.trim() : typeof x === 'number' ? String(x) : '')).filter(Boolean)
    npc.facts = [...new Set(texts)].map((text, i) => ({ id: `fo${i + 1}`, text, turn: npc.lastSeenTurn ?? 0, importance: OLD_NOTE_IMPORTANCE }))
  }
  delete old.notes
  return true
}

/** 狀態裡所有舊格式的人物轉成新格式（migrateNpc）；回傳有沒有任何轉換 */
export function migrateNpcNotes(state: Pick<GameState, 'npcs'>): boolean {
  let changed = false
  for (const n of Object.values(state.npcs ?? {})) if (migrateNpc(n)) changed = true
  return changed
}

export interface GameState {
  version: 1
  turn: number
  time: GameTime
  locationId: string
  protagonist: Protagonist
  npcs: Record<EntityId, NpcState>
  /**
   * 世界中現在成立的已確認事實（通用事實，例：「主角在 23 樓借住」），依產生的順序。狀態區（「已知事實」）與檢索讀它。
   * 完整的紀錄（id、記下的時間、已經不成立的）在 core.facts 的模組狀態（modules/core/facts.ts 的 FactsState，ADR 0027）：
   * 事實整理判定過期或合併掉的不在這裡；兩邊由 core.facts 的 reducer 一起改
   */
  facts: string[]
  records: TurnRecord[]
  narrative: NarrativeEntry[]
  /** 目前分支從開局到現在的事件（01 章 §5）；其他分支的事件在 Session.timeline */
  events: GameEvent[]
  /** 下一個事件的序號（整個存檔共用，不分分支） */
  nextSeq: number
  /** 目前所在的分支（01 章 §5.2） */
  branchId: string
  /** 等待玩家確認的請求（01 章 §3.6） */
  pending: ConfirmationRequest[]
  /**
   * 存檔種子（01 章 §3.5、ADR 0005）：亂數由「種子 + 事件序號」決定。開局時產生，之後不變；
   * 不給 AI 看（03 章 §5 的隱藏類）。沒有種子的舊存檔由 Kernel.ensureState 從存檔內容推導一個固定的值。
   */
  seed: number
  /**
   * 進行中的場景模式（01 章 §7、ADR 0014）；沒有這個欄位＝一般正文。只經由 kernel 的 scene_started / scene_ended 改變
   * （例外：玩家移除了參與者，npc_dismissed 的 reducer 結束它；ADR 0046 §4）。
   * 舊存檔沒有，照一般正文處理。
   */
  scene?: ActiveScene
  /** 各模組的狀態：key 是模組 id。核心以外的系統只把資料放在這裡。 */
  modules: Record<string, unknown>
}

export function newGameState(init: {
  protagonist: Protagonist
  locationId: string
  time?: GameTime
  npcs?: NpcState[]
  /** 存檔種子；省略時隨機產生（測試與重現問題時指定） */
  seed?: number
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
    branchId: MAIN_BRANCH,
    pending: [],
    seed: (init.seed ?? newSeed()) >>> 0,
    modules: {},
  }
}
