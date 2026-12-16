// 模組介面（01 章 §6）：每個系統都是一個模組，向 kernel 註冊自己的能力。
//
// 三層（dev/architecture.md）：
// - core：核心模組，任何世界觀都載入（時間、空間、人物、事實）。在 engine/src/modules/core。
// - common：題材模組，同題材（現代都市生活）的世界可以直接沿用。在 engine/src/modules/common。
// - world：世界觀專屬模組。在 engine/src/worlds/<世界>/modules。
//
// 模組之間不直接 import：要別的模組的資料，用 ctx.query；要回應別的模組的變化，用事件與 tick。

import type { GameState } from '../core/state'
import type { Command, CommandSource, GameEvent, GameTime } from '../core/types'
import type { TaskId } from '../prompts/types'
import type { World } from '../world/types'

export type ModuleTier = 'core' | 'common' | 'world'

/** 模組拿到的執行環境：讀狀態、發事件、查別的模組。狀態只能經由 emit 改變。 */
export interface ModuleContext {
  readonly state: GameState
  readonly world: World
  /** 產生一個事件並套用（交給擁有這個事件型別的模組的 reducer） */
  emit(type: string, payload?: Record<string, unknown>): GameEvent
  /** 某個模組的狀態（state.modules[id]），唯讀使用；要改請 emit 事件 */
  slice<T>(moduleId: string): T | undefined
  /** 呼叫別的模組公開的查詢（名稱為「模組 id.查詢名」）；模組沒載入時回傳 undefined */
  query<T = unknown>(name: string, ...args: unknown[]): T | undefined
  /** 這個模組有沒有載入 */
  has(moduleId: string): boolean
}

// ---- 指令與驗證（01 章 §3） ----

export type ValidationResult =
  | { ok: true }
  /** reject：不執行；clamp：改用 fixed 執行；ask_player：等玩家確認 */
  | { ok: false; reason: string; severity: 'reject' | 'clamp' | 'ask_player'; fixed?: Command }

/** 玩家確認指令（01 章 §3.6）：越線、職位變更、改造、簽約、大額交易。系統不能替玩家按下確認。 */
export interface ConfirmationRequest {
  command: Command
  title: string
  summary: string
  consequences: string[]
}

/** 一批指令的判定結果。facts 會進判定摘要，AI 不得改變。 */
export interface Resolution {
  facts: string[]
  events: GameEvent[]
  /** 沒有發生的行動（給正文與「本輪狀態變化」面板） */
  rejected: string[]
  /** 等待玩家確認的指令 */
  pending: ConfirmationRequest[]
}

export interface CommandHandler {
  type: string
  /** L1 預定義 / L2 通用修改 / L3 新實體（01 章 §3.3） */
  tier: 1 | 2 | 3
  /** 給意圖解析器與萃取器看的說明 */
  description: string
  /** 參數說明，例：{ to: "地點 id 或名稱" } */
  params: Record<string, string>
  /**
   * 誰可以發出這個指令。省略時依層級：
   * L1 → ui、intent、system、director；L2 / L3 → intent、extraction、system、director。
   */
  sources?: CommandSource[]
  /** 驗證（數值夾值、不能做的理由）。省略時一律通過。 */
  validate?(ctx: ModuleContext, cmd: Command): ValidationResult
  /** 需要玩家確認時回傳確認請求（01 章 §3.6）；這一輪不執行，等玩家在介面上確認 */
  confirm?(ctx: ModuleContext, cmd: Command): ConfirmationRequest | null
  /** 執行：發事件、寫事實到 out.facts */
  resolve(ctx: ModuleContext, cmd: Command, out: Resolution): void
}

/** 跨指令的驗證規則（01 章 §3.4），例：年齡、金錢變動上限 */
export interface ValidationRule {
  id: string
  /** 適用的指令型別；省略時適用全部 */
  appliesTo?: string[]
  check(ctx: ModuleContext, cmd: Command): ValidationResult
}

// ---- 時間推進 ----

export interface TimeSpan {
  from: GameTime
  to: GameTime
}

/** 時間推進時執行（01 章 §6）。interval：每次推進 / 跨過整點 / 跨日 */
export interface TickHandler {
  id: string
  interval: 'on_time_advance' | 'hour' | 'day'
  run(ctx: ModuleContext, span: TimeSpan, out: Resolution): void
}

// ---- 給 AI 的內容 ----

/** 注入 prompt 的片段（01 章 §6、§10.5）。setting 放 system、state 放 user 的狀態區；都是保護類，不被裁剪。 */
export interface PromptFragment {
  id: string
  title: string
  /** 送給哪些任務；省略時只送正文（narration） */
  tasks?: TaskId[]
  placement: 'setting' | 'state'
  /** 小的在前；預設 100 */
  order?: number
  /** 回傳 null 或空字串時不注入 */
  render(ctx: ModuleContext): string | null
}

/** 告訴萃取器要注意哪些變化，以及可以用哪些指令記下來（01 章 §6） */
export interface ExtractionHint {
  id: string
  text: string
}

// ---- 狀態欄（03 章：Schema 驅動，由介面渲染） ----

export interface StatusItem {
  label?: string
  /** text：一般文字；meter：數值條（value / max）；tags：標籤 */
  kind?: 'text' | 'meter' | 'tags'
  text?: string
  value?: number
  max?: number
  tags?: string[]
  /** 滑鼠移上去的說明 */
  hint?: string
}

export interface StatusGroup {
  id: string
  title: string
  /** 小的在前；預設 100 */
  order?: number
  /** 圖示的鍵（介面的 GameIcon 名稱） */
  icon?: string
  /** 回傳 null 或空陣列時不顯示 */
  render(ctx: ModuleContext): StatusItem[] | null
}

// ---- 模組 ----

export type EventReducer = (state: GameState, e: GameEvent) => void
export type QueryFn = (ctx: ModuleContext, ...args: unknown[]) => unknown

export interface GameModule<S = unknown> {
  /** 例：core.time、body、lustincity.building */
  id: string
  name: string
  tier: ModuleTier
  /** 對應的設計書章節，例：「07 章」 */
  chapter?: string
  /** 依賴的其他模組 id；載入順序依此排序，缺少時 kernel 拒絕建立 */
  dependencies?: string[]
  /** 開新局（或讀到沒有這個模組狀態的舊存檔）時建立 state.modules[id] */
  initState?(world: World, state: GameState): S
  /** 這個模組擁有的事件型別與 reducer；一個事件型別只能有一個擁有者 */
  events?: Record<string, EventReducer>
  commands?: CommandHandler[]
  validators?: ValidationRule[]
  ticks?: TickHandler[]
  prompt?: PromptFragment[]
  extraction?: ExtractionHint[]
  status?: StatusGroup[]
  /** 公開的查詢，別的模組以「模組 id.名稱」呼叫 */
  queries?: Record<string, QueryFn>
}

/** 一套世界觀：內建的世界包資料 + 要載入的題材模組與世界觀模組（核心模組一律載入）。 */
export interface WorldDefinition {
  id: string
  name: string
  /** 內建世界包（原始 JSON，經 sanitizeWorldPack 驗證後使用） */
  packs: unknown[]
  modules: GameModule[]
}
