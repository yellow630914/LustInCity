// 核心型別：遊戲時間、實體、場景模式、事件、判定摘要、回合紀要。
// 對應設計書 01 章（指令、事件、NarrativeBrief、SceneMode）與 02 章 §2.2.1（回合紀要）。

export type EntityId = string

/** 遊戲時間：從開局起算的分鐘數。顯示時換成「第 N 天 HH:MM」。 */
export type GameTime = number

export const MINUTES_PER_DAY = 24 * 60

export function formatGameTime(t: GameTime): string {
  const day = Math.floor(t / MINUTES_PER_DAY) + 1
  const m = ((t % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY
  const hh = String(Math.floor(m / 60)).padStart(2, '0')
  const mm = String(m % 60).padStart(2, '0')
  return `第 ${day} 天 ${hh}:${mm}`
}

/** 場景模式（01 章 §7）。目前管線只實作 narrative，其餘先保留型別。 */
export type SceneMode =
  | 'narrative'
  | 'phone_chat'
  | 'livestream'
  | 'work_shift'
  | 'shopping'
  | 'browsing'
  | 'elevator'
  | 'intimate'

/** 指令的來源（01 章 §3.2）：介面按鈕、意圖解析、萃取、系統（tick 等）、AI 導演 */
export type CommandSource = 'ui' | 'intent' | 'extraction' | 'system' | 'director'

/** 指令（01 章 §3.1）：所有狀態變更的唯一入口。 */
export interface Command {
  id: string
  type: string
  params: Record<string, unknown>
  source: CommandSource
  /** L1 預定義 / L2 通用修改 / L3 新實體（01 章 §3.3） */
  tier: 1 | 2 | 3
}

/** 規則引擎處理後的既成事實（01 章 §3.5）。 */
export interface GameEvent {
  id: string
  seq: number
  turn: number
  type: string
  payload: Record<string, unknown>
  at: GameTime
}

/** 交給敘事管線的判定摘要：地點、時間、結果由引擎決定，AI 不得改變（01 章 §3.5、§4.2）。 */
export interface NarrativeBrief {
  sceneMode: SceneMode
  location: string
  time: GameTime
  participants: EntityId[]
  facts: string[]
  hooks?: string[]
  /** 被驗證器拒絕的意圖，讓 AI 知道哪些事沒有發生 */
  rejected?: string[]
  /** 等待玩家確認、這一輪還沒有發生的行動（01 章 §3.6） */
  pending?: string[]
}

/** 人物標籤（02 章 §2.2.1）。 */
export interface CharacterTag {
  id: EntityId
  name: string
  role: 'present' | 'mentioned' | 'remote'
}

/** 回合紀要（02 章 §2.2.1）：引擎事實 + 萃取的 narrativeLine，寫入事件記憶並顯示於狀態欄。 */
export interface TurnRecord {
  id: string
  turn: number
  time: GameTime
  location: string
  sceneMode: SceneMode
  characters: CharacterTag[]
  /** 引擎已確認的事實（判定結果） */
  facts: string[]
  /** 萃取器從正文寫出的一句話（≤ 60 字） */
  narrativeLine: string
  /** 組裝後的紀要文字（≤ 120 字），記憶與狀態欄都用這個 */
  text: string
  /** 這筆紀要擁有的事件；其他紀要只能引用（02 章 §2.2.2 事件歸屬） */
  ownedEventIds: string[]
  refRecordIds: string[]
  parentRecordId?: string
  status: 'open' | 'final'
}

/** 一輪的正文（含 Swipe 後的多個版本時，以 versionId 區分）。 */
export interface NarrativeEntry {
  turn: number
  versionId: string
  playerInput: string
  body: string
  recordId: string
}
