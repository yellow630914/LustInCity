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
   * L3 實體（01 章 §3.3、ADR 0009）：各模組登記的實體種類（人物、地點……）。依 id、名字或別名找實體，
   * 新建前用 schema 做結構檢查。只讀；要新建或加別名，照常由擁有那種實體的模組發事件。
   */
  readonly entities: EntityRegistry
  /**
   * 亂數（01 章 §3.5、ADR 0005）：由「存檔種子 + 事件序號」決定，同一個狀態、同樣的指令擲出同樣的結果。
   * - 只能在判定裡用：指令的 resolve、拒絕確認的後果（declined）、tick 的 run。validate、confirm、summary、
   *   prompt 片段、狀態欄、查詢裡用會丟出錯誤（它們必須是確定的）。
   * - 擲出的結果寫進事件 payload（例：{ roll: 37, success: true }）；reducer 只讀 payload，重播不擲骰。
   * - 萃取記錄的指令不能擲骰：正文寫出來就是結果（ADR 0007）。要擲骰的行動標成 judged（萃取不能用）；
   *   萃取的指令裡擲骰時，那個指令不記錄（變成被拒絕的一行）。
   */
  readonly rng: Rng
}

// ---- 指令與驗證（01 章 §3） ----

export type ValidationResult =
  | { ok: true }
  /**
   * reject：不執行；clamp：改用 fixed 執行；ask_player：這是主角的重大決定（和 CommandHandler.confirm 同樣處理，ADR 0008）。
   * reason 是給人看的一句話（會進判定摘要與「本輪狀態變化」面板）：不要寫指令 id、參數名稱或來源名稱。
   */
  | { ok: false; reason: string; severity: 'reject' | 'clamp' | 'ask_player'; fixed?: Command }

export type { ConfirmationRequest }

/**
 * 模組的 confirm 回傳的確認卡內容（01 章 §3.6）。只在玩家的話有歧義時用到：id、要執行的指令與輪次由 kernel 補上，
 * 請求存進 GameState.pending，只活一輪。系統可以施壓，不能替玩家決定。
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
  /**
   * 給人看的行動名稱（例：移動、休息、簽約），用在拒絕原因與確認卡的標題；省略時用 description。
   * 拒絕原因寫成「名稱：理由」，不出現指令 id（ADR 0007）。
   */
  label?: string
  /** 參數說明，例：{ to: "地點 id 或名稱" } */
  params: Record<string, string>
  /**
   * 誰可以發出這個指令。省略時依層級與 judged：
   * L1 → ui、intent、extraction、system、director；L2 / L3 → intent、extraction、system、director；
   * judged 的指令不開放給萃取（ADR 0007）。
   */
  sources?: CommandSource[]
  /**
   * 引擎判定的行動（擲骰、花時間、逐次模擬）：結果要在寫正文之前決定（01 章 §4），所以預設不開放給萃取。
   * 正文寫出來就是結果，萃取只照正文記錄；萃取送來這個指令時，有 recordAs 就改用它記錄，否則不記錄（ADR 0007）。
   */
  judged?: boolean
  /** 萃取送來這個（judged）指令時改用的記錄方式，例：move → arrive、wait → advance_time。回傳 null 表示不記錄 */
  recordAs?(cmd: Command): Command | null
  /**
   * 不列在給 AI 的「可用指令」清單（用法由專屬的 prompt 段落說明，例：回答確認請求、萃取的時空同步）。
   * 給來源的清單時只對那些來源不列（例：['extraction']：意圖解析看得到，萃取看不到）
   */
  unlisted?: boolean | CommandSource[]
  /**
   * 結構檢查（所有來源都做）：格式、對象存在、數值夾在範圍內、時間不倒退、年齡。省略時一律通過。
   * 「合不合理」（到不到得了、有沒有權限、時間夠不夠）寫在 plausibility。
   */
  validate?(ctx: ModuleContext, cmd: Command): ValidationResult
  /**
   * 合理性檢查（01 章 §3.4）：只在寫正文之前（介面、意圖解析、系統、導演）做。
   * 萃取記錄的是正文已經寫出的結果，不檢查合理性（ADR 0007）。
   */
  plausibility?(ctx: ModuleContext, cmd: Command): ValidationResult
  /**
   * 這個指令是主角的重大決定（越線、改造、職位變更、簽約、大額交易；01 章 §3.6）時，回傳確認卡的內容；不是時回傳 null。
   * 玩家自主權（ADR 0008）：
   * - 介面送出、或意圖解析從玩家這一輪的話解析出的：直接執行（玩家自己的話就是確認）；
   * - 玩家的話有歧義（意圖解析標了 ask）：先問玩家（確認請求，只活一輪），回答確認後執行（confirm 不再呼叫）；
   * - 萃取提出的：不執行，在本輪變化標出「正文寫了主角的重大決定，未記錄」；
   * - 系統、導演提出的：拒絕（系統可以施壓，不能替玩家決定）。
   */
  confirm?(ctx: ModuleContext, cmd: Command): ConfirmationDraft | null
  /** 玩家拒絕確認請求時的後果（01 章 §3.6，例：工作室調冷門時段）：發事件、寫事實到 out.facts。沒有回答（作廢）不呼叫 */
  declined?(ctx: ModuleContext, cmd: Command, out: Resolution): void
  /** 執行：發事件、寫事實到 out.facts */
  resolve(ctx: ModuleContext, cmd: Command, out: Resolution): void
}

/** 跨指令的驗證規則（01 章 §3.4），例：年齡、門禁 */
export interface ValidationRule {
  id: string
  /** 適用的指令型別；省略時適用全部 */
  appliesTo?: string[]
  /**
   * 合理性規則（例：門禁、營業時間、單次金錢變動的合理範圍）：只檢查寫正文之前的指令，萃取的不檢查（ADR 0007）。
   * 省略時是結構規則（例：年齡），所有來源都檢查。
   */
  plausibility?: boolean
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

/** 萃取的分段（ADR 0007）：時空、角色、事件與狀態 */
export type ExtractionSegmentId = 'scene' | 'people' | 'events'

/** 告訴萃取器要注意哪些變化，以及可以用哪些指令記下來（01 章 §6） */
export interface ExtractionHint {
  id: string
  text: string
  /** 放在萃取的哪一段（預設 events：事件與狀態）；萃取拆成多個請求時，只送給那一段 */
  segment?: ExtractionSegmentId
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
  /**
   * change：狀態變化；rejected：沒有發生或沒有記錄的事（灰色顯示）；pending：還在等玩家回答；
   * decision：正文寫了主角的重大決定，未記錄（玩家可以重生成這段正文，ADR 0008）
   */
  kind: 'change' | 'rejected' | 'pending' | 'decision'
  /** 給玩家看的一行，已經是完整的句子（例：「沒有記錄：時間不能倒退……」），不含指令 id 與來源名稱 */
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

// ---- L3 實體（01 章 §3.3、03 章 §4.1；ADR 0009） ----

/**
 * 新建實體時一個欄位的 schema（結構檢查，所有來源都做，萃取也做）。名字與別名每種實體都有，不寫在這裡。
 * - text：文字，超過 max 字截斷（夾值）；必填而空白時拒絕
 * - number：數字，夾在 min～max，integer 時取整數；看不懂時必填的拒絕、選填的略過
 * - enum：只能是 options 之一；不是時必填的拒絕、選填的略過
 * - ref：另一種實體（kind）的 id、名字或別名，存成 id；找不到時必填的拒絕、選填的略過
 * - list：文字清單，最多 max 項、每項最多 itemMax 字
 * - age：年齡，由 core/validate.ts 的 checkAge 把關（16 章 §1）：缺少或不合格一律拒絕，不夾值、不補預設值
 */
export type EntityField =
  | { type: 'text'; label: string; required?: boolean; max: number }
  | { type: 'number'; label: string; required?: boolean; min?: number; max?: number; integer?: boolean }
  | { type: 'enum'; label: string; required?: boolean; options: string[] }
  | { type: 'ref'; label: string; required?: boolean; kind: string }
  | { type: 'list'; label: string; max: number; itemMax: number }
  | { type: 'age'; label: string }

/** 一個實體在辨識名單上的樣子 */
export interface EntityRef {
  id: string
  name: string
  /** 別名：世界包寫的，加上正文用過的其他稱呼 */
  aliases: string[]
  /** 給 AI 分辨同名實體的一句話（例：「25 歲，咖啡店店員」） */
  hint?: string
  /** world：世界包的；narrative：敘事生成的 */
  origin: 'world' | 'narrative'
  /** 同名的有好幾個時，越大越優先（例：最近一次出現的輪次、目前所在的地點）；萃取名單也照它排 */
  rank?: number
}

/** 一種 L3 實體（01 章 §3.3），由擁有它的模組登記。只描述結構，換一套世界觀照樣用（店家、組織、職業……） */
export interface EntityKind {
  /** 例：npc、location；之後的 shop、organization */
  kind: string
  /** 給人看的名稱：人物、地點（拒絕的理由、萃取名單的標題） */
  label: string
  /** 名字與別名的長度上限（夾值） */
  nameMax: number
  /** 建立時其他欄位的 schema */
  fields: Record<string, EntityField>
  /**
   * 名字（或別名）相同的兩個實體能不能並存（ADR 0009）：
   * - merge（預設）：同名就是同一個（地點：要另一家就取不同的名字，例「城東的便利店」）
   * - allow：可以（人物：同名的兩個人以 id 區分；萃取要明確說是新的人才另外建立）
   */
  sameName?: 'merge' | 'allow'
  /** 萃取時已知名單放在哪一段（預設 events）；拆成多個請求時只送給那一段 */
  segment?: ExtractionSegmentId
  /** 目前所有這種實體（辨識與萃取名單用；不能擲骰） */
  list(ctx: ModuleContext): EntityRef[]
}

/** 通過結構檢查、整理好的新實體 */
export interface EntityDraft {
  name: string
  aliases: string[]
  /** schema 裡的欄位（整理後；選填而沒有寫、看不懂的不在這裡） */
  fields: Record<string, unknown>
  /** 名字或別名相同的既有實體（rank 大的在前）。sameName 為 merge 的種類，建立的模組改用 same[0] */
  same: EntityRef[]
}

export type EntityCheck = { ok: true; draft: EntityDraft } | { ok: false; reason: string }

/** ModuleContext.entities：L3 實體的辨識與結構檢查（ADR 0009） */
export interface EntityRegistry {
  kind(kind: string): EntityKind | undefined
  kinds(): EntityKind[]
  list(kind: string): EntityRef[]
  /**
   * 依 id、名字或別名找。id 完全相同的優先；名字與別名比對前先正規化（簡繁、全形、空白，world/names.ts）。
   * 同名的有好幾個時全部回傳，rank 大的在前；找不到回傳空陣列
   */
  find(kind: string, ref: unknown): EntityRef[]
  /** 新建前的結構檢查：raw 是 { name, aliases?, ...欄位 }（AI 給的參數照樣傳進來） */
  check(kind: string, raw: Record<string, unknown>): EntityCheck
  /** 要加給既有實體 id 的新別名：整理寫法，去掉和它的名字、別名相同的與太短的，夾長度與數量 */
  newAliases(kind: string, id: string, aliases: unknown): string[]
  /**
   * 名字或別名出現在一段文字裡的實體（正規化後比對；兩個字以上的名字才算），rank 大的在前。
   * 萃取名單的排序、記憶檢索的「被提到的人物」都用它
   */
  mentionedIn(kind: string, text: string): EntityRef[]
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
  /** 這個模組擁有的 L3 實體種類（ADR 0009）；一種實體只能有一個擁有者 */
  entities?: EntityKind[]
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
