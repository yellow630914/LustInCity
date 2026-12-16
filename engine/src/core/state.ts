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

export interface NpcState {
  id: EntityId
  name: string
  /** 其他稱呼（02 章 §2.4 aliases）：世界包寫的，加上正文用過的（ADR 0009）。舊存檔沒有 */
  aliases?: string[]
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
   * 進行中的場景模式（01 章 §7、ADR 0014）；沒有這個欄位＝一般正文。只經由 kernel 的 scene_started / scene_ended 改變。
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
