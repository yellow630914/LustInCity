// 模組介面（01 章 §6）：每個系統都是一個模組，向 kernel 註冊自己的能力。
//
// 三層（dev/architecture.md）：
// - core：核心模組，任何世界觀都載入（時間、空間、人物、事實）。在 engine/src/modules/core。
// - common：題材模組，同題材（現代都市生活）的世界可以直接沿用。在 engine/src/modules/common。
// - world：世界觀專屬模組。在 engine/src/worlds/<世界>/modules。
//
// 模組之間不直接 import：要別的模組的資料，用 ctx.query；要回應別的模組的變化，用事件與 tick。

import type { GameState } from '../core/state'
import type { Rng } from '../core/rng'
import type { Command, CommandSource, ConfirmationRequest, GameEvent, GameTime } from '../core/types'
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
  /**
   * 亂數（01 章 §3.5、ADR 0005）：由「存檔種子 + 事件序號」決定，同一個狀態、同樣的指令擲出同樣的結果。
   * - 只能在判定裡用：指令的 resolve、拒絕確認的後果（declined）、tick 的 run。validate、confirm、summary、
   *   prompt 片段、狀態欄、查詢裡用會丟出錯誤（它們必須是確定的）。
   * - 擲出的結果寫進事件 payload（例：{ roll: 37, success: true }）；reducer 只讀 payload，重播不擲骰。
   * - 萃取提出的 L2 / L3 指令不要擲骰：萃取記下的是正文已經寫出的結果，而且重生成正文時會重跑。
   */
  readonly rng: Rng
}

// ---- 指令與驗證（01 章 §3） ----

export type ValidationResult =
  | { ok: true }
  /** reject：不執行；clamp：改用 fixed 執行；ask_player：等玩家確認 */
  | { ok: false; reason: string; severity: 'reject' | 'clamp' | 'ask_player'; fixed?: Command }

export type { ConfirmationRequest }

/**
 * 模組的 confirm 回傳的確認請求內容（01 章 §3.6）。id、要執行的指令與輪次由 kernel 補上，
 * 請求存進 GameState.pending，等玩家在介面上回答。系統可以施壓，不能替玩家按下確認。
 */
export interface ConfirmationDraft {
  title: string
  summary: string
  consequences?: string[]
}

/** 一批指令的判定結果。facts 會進判定摘要，AI 不得改變。 */
export interface Resolution {
  facts: string[]
  events: GameEvent[]
  /** 沒有發生的行動（給正文；非介面來源的另外記成 command_rejected 事件，給「本輪狀態變化」面板） */
  rejected: string[]
  /** 這一批提出（或再次提出）、等待玩家確認的請求 */
  pending: ConfirmationRequest[]
  /**
   * 給 AI 的可發揮方向（01 章 §3.5 NarrativeBrief.hooks）：不是已經發生的結果，正文可以採用也可以不採用。
   * 例：行事曆提醒、事件池的 promptSeed。判定階段的 hooks 進判定摘要。
   */
  hooks: string[]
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
  /**
   * 需要玩家確認時回傳確認請求（01 章 §3.6）。這時指令不執行，請求存進 GameState.pending；
   * 玩家在介面上確認後，kernel 以「已確認」重新驗證並執行（confirm 不再呼叫）。
   */
  confirm?(ctx: ModuleContext, cmd: Command): ConfirmationDraft | null
  /** 玩家拒絕確認時的後果（01 章 §3.6，例：工作室調冷門時段）：發事件、寫事實到 out.facts */
  declined?(ctx: ModuleContext, cmd: Command, out: Resolution): void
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

/**
 * 時間推進時執行（01 章 §6）。interval：每次推進 / 跨過整點 / 跨日 / 跨週 / 跨月。
 * 週與月的界線照世界包的曆法（world/calendar.ts 的 periodIndex）：週以星期的第一天為界，月以曆法的月為界；
 * 沒有曆法的世界每 7 天一週、每 30 天一個月。一次推進跨過好幾個界線時只執行一次，span 是整段時間。
 */
export interface TickHandler {
  id: string
  interval: 'on_time_advance' | 'hour' | 'day' | 'week' | 'month'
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

// ---- 事件 ----

/** 事件的 reducer：只改 state（含 state.modules[自己的 id]），不改 e.payload，也不把 payload 的物件直接放進 state（要複製） */
export type EventReducer = (state: GameState, e: GameEvent) => void

/**
 * 一個事件型別的定義（01 章 §3.1、§4.4）。只寫 reducer 時可以直接給函式。
 * - summary：給人看的一句話，在事件產生時算好存進 GameEvent.summary（重播與讀檔不再計算）。
 *   回傳空值的事件不進「本輪狀態變化」面板（例：時間、內部紀錄）。
 *   寫成一句事實；和 resolve 推進 out.facts 的句子相同時，撤銷會連帶把它從回合紀要移除（02 章 §2.2.1）。
 * - undo：撤銷時發出反向事件（ctx.emit）。只有最新一輪、由 AI（意圖解析、萃取）提出的變化能撤銷；引擎判定的結果不能。
 */
export interface EventDef {
  reduce: EventReducer
  summary?(e: GameEvent, ctx: ModuleContext): string | null | undefined
  /** 不在介面顯示（01 章 §3.1 visibility） */
  hidden?: boolean | ((e: GameEvent) => boolean)
  /** 「本輪狀態變化」面板的圖示（介面 GameIcon 的名稱） */
  icon?: string
  undo?(ctx: ModuleContext, e: GameEvent): void
  /** 有 undo 但這一次不能撤銷時回傳 false（例：物品已經被用掉） */
  canUndo?(ctx: ModuleContext, e: GameEvent): boolean
}

/** 「本輪狀態變化」面板的一行（01 章 §4.4），由 kernel 從事件日誌整理 */
export interface ChangeLine {
  eventId: string
  /** change：狀態變化；rejected：被拒絕的嘗試（灰色顯示）；pending：還在等玩家確認 */
  kind: 'change' | 'rejected' | 'pending'
  text: string
  icon?: string
  /** 誰提出的（意圖解析、萃取、介面、系統……） */
  source?: CommandSource
  /** 現在可以撤銷（規則在引擎：最新一輪、AI 提出、模組提供反向事件、還沒撤銷過） */
  undoable: boolean
  undone: boolean
  /** kind 為 pending 時，回答用的請求 id */
  requestId?: string
}

// ---- 模組 ----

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
  /** 這個模組擁有的事件型別（reducer，或含摘要與撤銷的完整定義）；一個事件型別只能有一個擁有者 */
  events?: Record<string, EventReducer | EventDef>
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
