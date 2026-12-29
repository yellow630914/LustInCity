// 模組介面（01 章 §6）：每個系統都是一個模組，向 kernel 註冊自己的能力。
//
// 三層（dev/architecture.md）：
// - core：核心模組，任何世界觀都載入（時間、空間、人物、事實）。在 engine/src/modules/core。
// - common：題材模組，同題材（現代都市生活）的世界可以直接沿用。在 engine/src/modules/common。
// - world：世界觀專屬模組。在 engine/src/worlds/<世界>/modules。
//
// 模組之間不直接 import：要別的模組的資料，用 ctx.query；要回應別的模組的變化，用事件訂閱（subscribe）與 tick；
// 要別的模組做事，送後續指令（ctx.dispatch，走同一條匯流排與驗證；ADR 0012）；
// 一件事由好幾個不認識彼此的模組一起決定（外觀、精力恢復、籌碼、人物檔案的一行），用貢獻點（contributes / ctx.gather；ADR 0030）。

import type { GameState } from '../core/state'
import type { Rng } from '../core/rng'
import type { ActiveScene, Command, CommandSource, ConfirmationRequest, ConfirmationWords, GameEvent, GameTime, StoryHook } from '../core/types'
import type { TaskId } from '../prompts/types'
import type { ListDef } from '../world/lists'
import type { LocationDef, TabApp, TabDef, World } from '../world/types'
import type { AppAt, AppCard, AppComment, AppField, AppJump, AppView, ChatLine, PanelApp, SceneScreen } from './device'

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
   *   萃取的指令裡擲骰時，那個指令不記錄（變成被拒絕的一行），擲骰之前已經發出的事件、寫的事實、送的後續指令一起退回（ADR 0016）。
   */
  readonly rng: Rng
  /**
   * 後續指令（01 章 §3.5 followUps、ADR 0012）：送一個指令給別的模組（例：組織把班表排進行事曆 → add_calendar_entry）。
   * - 只能在判定裡用：指令的 resolve、declined、tick 的 run、事件訂閱的 run、場景模式的 turn。
   * - 指令先排隊，等這一步（觸發它的指令、tick 或訂閱）判定完才執行；走同一條匯流排與驗證（來源檢查、validate、
   *   合理性、驗證規則），來源一律是 system。kernel 填上 parentCommandId 與 by（送出的模組 id）。
   * - 後續指令是主角的重大決定時：這一串是玩家自己的操作或話（介面、意圖解析）引起的 → 先問玩家（確認請求）；
   *   正文替主角做的重大決定，在它自己的 resolve 裡送的 → 是那個決定的一部分，直接執行（ADR 0068）；
   *   萃取的其他記錄引起的，草稿標了 card 才問（ConfirmationDraft.card，ADR 0063）；否則拒絕（系統可以施壓，不能替玩家決定）。
   * - 萃取記錄引起的後續指令也是記錄：這一串的起點是萃取時，後續指令略過合理性（指令的 plausibility 與 plausibility: true 的驗證規則），
   *   和萃取自己的指令一樣只做結構檢查（ADR 0030）。例：萃取記「她穿上了留在家裡的風衣」→ 衣櫃送「搬到隨身」→ 物品的「不在身邊」不擋。
   *   來源檢查、validate、其他驗證規則、擲骰的規則、重大決定的處理照舊；介面、意圖解析、tick、導演引起的後續指令照舊檢查合理性。
   */
  dispatch(type: string, params?: Record<string, unknown>): void
  /**
   * 收集一個貢獻點的值（ADR 0030）：依模組的載入順序呼叫每個模組的 contributes[point](ctx, ...args)，
   * 回傳 null / undefined 的不列。在唯讀範圍執行（不能擲骰、送後續指令、進出場景，和狀態欄、prompt 片段一樣）；判定中呼叫也一樣，結束後回到原本的狀態。
   * 點的名稱、參數與值的形狀由收集它的模組定義（寫在收集者的檔頭與 dev/architecture.md 的貢獻點表）；收集者對形狀不對的值要容忍（略過，不丟錯）
   */
  gather<T = unknown>(point: string, ...args: unknown[]): Contribution<T>[]
  /** 「這一局」的開關現在開著嗎（GameModule.switches）；沒有登記的 id 是 false */
  isOn(id: string): boolean
  /** 場景模式（01 章 §7、ADR 0014）：目前的模式、進入與結束 */
  readonly scene: SceneControl
}

// ---- 指令與驗證（01 章 §3） ----

export type ValidationResult =
  | { ok: true }
  /**
   * reject：不執行；clamp：改用 fixed 執行；ask_player：這是主角的重大決定（和 CommandHandler.confirm 同樣處理，ADR 0008）。
   * reason 是給人看的一句話（會進判定摘要與「本輪狀態變化」面板）：不要寫指令 id、參數名稱或來源名稱。
   * data 給程式看（例：{ code: 'already_charged', amount }）：併進 command_rejected 的 payload，之後要判斷「為什麼被拒絕」的模組
   * 讀它，不要比對 reason 的字。{ same: true }：看起來已經記過（同對象、同金額），變化清單給玩家「補記」（ADR 0068）；
   * 補記時指令帶 Command.again，擁有者看到就不要再比。{ moot: true }：本來就是那樣、或正文寫的時刻對不上，玩家知道了也沒有差別——
   * 不列進變化清單，只留在檢視（給 AI 的照樣有；ADR 0071）；用 moot() 寫。只放可以存成 JSON 的值；不能蓋掉 commandId、type、source、text；介面送的不記事件，也就沒有
   */
  | { ok: false; reason: string; severity: 'reject' | 'clamp' | 'ask_player'; fixed?: Command; data?: Record<string, unknown> }

export type { ConfirmationRequest }

/**
 * 模組的 confirm 回傳的確認卡內容（01 章 §3.6）。要先問玩家時才用到（話有歧義、always、後續指令、card）：id、要執行的指令與輪次
 * 由 kernel 補上，請求存進 GameState.pending，只活一輪。系統可以施壓，不能替玩家決定。
 */
export interface ConfirmationDraft extends ConfirmationWords {
  /** 哪一個決定：寫出對象與金額。同一個決定不管由哪個指令提出，標題都要一樣——kernel 靠它認「同一件事」（ADR 0068） */
  title: string
  summary: string
  consequences?: string[]
  /** 意圖解析送的也一律先問（話沒有歧義也問）：讀錯玩家的話時代價很大的事用（例：一次跳很多天，ADR 0061） */
  always?: true
  /**
   * 對方已經答應、主角還沒回答的事：萃取的記錄引起的後續指令提出時也出確認卡（ADR 0063）。做法：萃取送的指令自己只記下「談到這裡」
   * （或什麼都不記，總之不是重大決定），在 resolve 裡用 ctx.dispatch 送要問的那個指令。
   * 正文寫主角已經答應的，直接記（ADR 0068），不出卡；tick、導演引起的照舊拒絕；決定過同一件事（title 相同）的不再問
   */
  card?: true
  /**
   * 同一件事已經有了、還算數（合約還在、欠款沒還完、工作還在做、療程在做）：正文再寫到不再記一次（ADR 0068），玩家自己說的不受影響。
   * 由擁有者照資料比（對象、金額、內容），不只看標題；前三輪之內標題相同的 kernel 自己會認
   */
  standing?: boolean
}

/**
 * 執行前請玩家挑一種做法（CommandHandler.choose；ADR 0056 §2）。字都是給玩家看的；none.note 給正文。
 * 要玩家挑的每一樣都在 params 裡，之後由指令自己的 validate 檢查
 */
export interface ChoiceDraft {
  title: string
  text?: string
  /** 一個以上，id 不重複。挑了就把 params 併進指令的參數（蓋過原本的） */
  options: { id: string; label: string; hint?: string; params: Record<string, unknown> }[]
  /** 先標好的選項（例：玩家的話已經說了要哪一種）；不在 options 裡就當作沒有 */
  preset?: string
  /** 一格可以改的數字：value 是先填好的；玩家清空＝拿掉這個參數 */
  field?: { param: string; label: string; hint?: string; value?: number }
  /** 「先不要」：按鈕的字，與寫給正文的一句（這件事沒有發生） */
  none: { label: string; note: string }
}

/** 一批指令的判定結果。 */
export interface Resolution {
  /**
   * 已經發生的事，一句一件：進判定摘要（AI 不得改變），也原樣寫進回合紀要與系統紀錄給玩家看。
   * 所以只寫發生了什麼；要正文怎麼寫、把什麼寫清楚，寫在 hooks 的 ai（INV-135）
   */
  facts: string[]
  events: GameEvent[]
  /** 沒有發生的行動（給正文；非介面來源的另外記成 command_rejected 事件，給「本輪狀態變化」面板） */
  rejected: string[]
  /** 這一批提出（或再次提出）、等待玩家確認的請求 */
  pending: ConfirmationRequest[]
  /**
   * 給 AI 的可發揮方向（01 章 §3.5 NarrativeBrief.hooks）：不是已經發生的結果，正文可以採用也可以不採用。
   * 例：行事曆提醒、途中發生的事。判定階段的 hooks 進判定摘要。要正文寫什麼一律寫在這裡的 ai，不寫進 facts
   */
  hooks: StoryHook[]
  /**
   * 指令要主角接著照常過到這個時候（carry_on；ADR 0066）：指令判定完，管線照貢獻點 routine 一天一天過（pipeline/dayplan.ts），
   * 過到了才輪到後面的指令
   */
  carryOn?: GameTime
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
  /**
   * 參數說明，例：{ to: "地點 id 或名稱" }。意圖解析與萃取的「可用指令」清單照寫（參數之間用「；」分開，說明裡不要用「；」）。
   * 故事上的範圍（一次多少、多久、多遠）寫在這裡，不寫成程式的上限（ADR 0019、0021）
   */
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
   * 照正文同步的記錄指令（萃取的時空：arrive、advance_time；ADR 0007）。記帳把萃取寫的「正文結束時在哪裡、幾點」轉成它，
   * 不是 AI 選的行動，所以場景模式的指令清單（SceneModeDef.commands）不限制它（ADR 0014、INV-27）
   */
  sync?: boolean
  /** 萃取分組送時由哪一組記（ADR 0069）；省略時照模組的（GameModule.extractionGroup）。別組送來的丟掉 */
  group?: ExtractionGroupId
  /**
   * 結構檢查（所有來源都做）：格式、對象存在、數值夾在欄位的值域、時間不溢位、時間不倒退、年齡。省略時一律通過。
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
   * - 萃取提出的（正文寫主角做了）：照記，同一個標題只記一次、通知玩家（ADR 0068）；草稿標了 card 的先問玩家（ADR 0063）；
   * - 系統、導演提出的：拒絕（系統可以施壓，不能替玩家決定）。
   */
  confirm?(ctx: ModuleContext, cmd: Command): ConfirmationDraft | null
  /**
   * 執行前請玩家挑一種做法（ADR 0056 §2、INV-116）：回傳選項，不用問時回傳 null（例：對象不對，留給 validate 拒絕）。唯讀，不能擲骰。
   * 只問介面與意圖解析送的（來源至少要有其中一個）；畫面停在正文之前，挑完同一輪接著判定。沒有挑就不執行。
   * 問的時候這一輪還沒有判定；前面還有別的指令時先試跑，看到的是輪到這個指令時的狀態（AI-73）。參數可能已經是挑過的（介面送的、重新判定），拿來當 preset 就好。
   * 其他來源（系統、萃取、導演）不會問，要不要接受由 sources 與 validate 決定
   */
  choose?(ctx: ModuleContext, cmd: Command): ChoiceDraft | null
  /**
   * 萃取送的一批指令裡，標了的先執行（其餘順序不變）：這個指令說「這件事成了，由引擎記」，同一批裡別的模組的指令才知道不要再記一次。
   * 只影響萃取寫的；extraction_parsed 存的順序照原本的
   */
  early?: true
  /** 玩家拒絕確認請求時的後果（01 章 §3.6，例：工作室調冷門時段）：發事件、寫事實到 out.facts。沒有回答（作廢）不呼叫 */
  declined?(ctx: ModuleContext, cmd: Command, out: Resolution): void
  /**
   * 只在場景模式中可用（01 章 §7 availableCommands、ADR 0014）：true＝任何模式中（一般正文不行），陣列＝這些模式中。
   * 不在那些模式時拒絕，也不列給 AI、不顯示成按鈕。例：親密場景的行動、kernel 的 end_scene
   */
  scenes?: true | string[]
  /**
   * 這個參數是玩家說的話（ADR 0044 §2；例：傳給某人的一句話）。指令的來源要含 ui，params 要有這個鍵（建立 kernel 時檢查）。
   * 介面送的這個指令帶了話（參數去頭尾空白後是非空字串）、玩家又沒有打字時，那句話就是這一輪的輸入，照常做意圖解析（INV-73）
   */
  input?: string
  /**
   * 玩家直接改資料的指令（ADR 0046）：不是主角的行動。介面用 pipeline 的 runInstant 立刻執行，不排進下一輪、不花一輪、不進判定摘要。
   * resolve 只發自己模組的事件：不推進時間、不擲骰、不寫事實與鉤子、不送後續指令、不進出場景。
   * 來源要含 ui；不能同時有 judged、confirm、choose、input、scenes（建立 kernel 時檢查）。場景模式的指令清單不限制介面送的這種指令。
   *
   * 介面送的產生的事件標 manual，會套到每個分支（重生成、切換版本都不退回），而那裡的狀態可能不一樣，所以事件與 reducer 要做到：
   * - 寫改完的值，不寫增量；
   * - 新增、修改的 payload 帶改完的整條：對象在就只改那個欄位，不在就用整條補上。先用 id 找，再用改之前的文字找；
   * - 刪除的 payload 也帶那一條的 id 與文字，找法相同；都不在就什麼都不做；
   * - 整條補上時不帶「已經付過」這類記號：錢是另外的事件，那個版本沒有扣過（ADR 0060）；
   * - 新對象的 id 用事件序號產生（整個存檔不重複）；別的版本也會各自建檔的對象（人物），id 要由內容決定，各版本才對得上；
   *   補上時輪次與時間取事件的與狀態現在的較早者；不丟錯；
   * - 事件要有 summary：再記一次動到玩家改過的地方時，用它告訴玩家（ADR 0060）。
   */
  instant?: boolean
  /**
   * 主角在 App 裡做的小動作（ADR 0052：按讚、發一則、付一筆小錢）：和 instant 走同一條路（介面用 runInstant 立刻執行、不花一輪、
   * 事件標 manual、每個分支都有），按鈕平常就顯示。限制也相同（來源要含 ui；沒有 judged、confirm、choose、input、scenes；不推進時間、
   * 不寫事實與鉤子；事件遵守上面套到每個分支的四條），只有兩點不同：
   * - 可以送後續指令，但只能送標了 afterApp 的（花錢、記一條已知事實）；那個指令被拒絕（錢不夠）時整個退回，理由回給介面；它寫的事實不進判定摘要；
   * - 擲骰會丟錯：要運氣用 stableUnit(種子, 物件 id)（結果不隨重來改變）。
   * 正文要知道的由模組自己留著，下一輪再寫。不能和 instant 同時標。其他來源（意圖解析、萃取）送的照一般的指令處理
   */
  app?: boolean
  /** 可以當 App 動作（app）的後續指令：花主角的錢、記一條已知事實。這種後續不再問玩家（按下按鈕就是決定） */
  afterApp?: boolean
  /** 執行：發事件、寫事實到 out.facts */
  resolve(ctx: ModuleContext, cmd: Command, out: Resolution): void
}

/**
 * 跨指令的驗證規則（01 章 §3.4），例：年齡、門禁。
 * kernel 內建的常駐指令（ALWAYS_COMMANDS：answer、undo、end_scene）不套用任何驗證規則（ADR 0036）
 */
export interface ValidationRule {
  id: string
  /** 適用的指令型別；省略時適用全部（kernel 內建的常駐指令除外）。不能列常駐指令（建立 kernel 時 KernelError） */
  appliesTo?: string[]
  /**
   * 合理性規則（例：門禁、營業時間、單次金錢變動的合理範圍）：只檢查寫正文之前的指令，萃取的不檢查（ADR 0007）。
   * 省略時是結構規則（例：年齡），所有來源都檢查。
   */
  plausibility?: boolean
  check(ctx: ModuleContext, cmd: Command): ValidationResult
}

// ---- 事件訂閱（01 章 §6、ADR 0012） ----

/**
 * 聽別的模組的事件（不直接 import），用來觸發後續事件（01 章 §3.5）。例：合約簽下 → 排第一次上工進行事曆；
 * 行事曆的行程結束 → 排它的模組判斷有沒有到。
 * - 執行的時間：觸發它的那一步（一個指令、一個 tick、管線直接寫入的一批事件）判定完之後，依事件發生的順序。
 * - 可以：發自己的事件（ctx.emit）、送後續指令（ctx.dispatch）、擲骰（ctx.rng，結果寫進事件 payload）、寫事實與鉤子到 out。
 *   產生的事件記在 system 帳上（引擎判定，不能撤銷），causedBy 沿用觸發事件的。
 * - 只在判定時執行：重播與讀檔直接套用日誌裡的事件，不再執行訂閱，所以重播一致。
 * - 連鎖有上限（SUBSCRIPTION_DEPTH_MAX 代）：超過的不執行，記一筆隱藏的 subscription_halted。
 * - 撤銷也是事件（反向事件）：要跟著撤銷的後續處理，訂閱反向事件。
 */
export interface EventSubscription {
  id: string
  /** 要聽的事件型別 */
  events: string[]
  run(ctx: ModuleContext, e: GameEvent, out: Resolution): void
}

// ---- 地點動作（01 章 §3.2、§6；04 章 §3.1；ADR 0013） ----

/**
 * 介面上的一個動作按鈕。按下去送一個 L1 指令（來源 ui），不經意圖解析：規則（花多久、扣多少精力、擲骰）寫在指令的 resolve，
 * 這裡只描述按鈕。顯示條件與灰掉的理由由引擎算好（Kernel.actions），介面照樣畫。
 */
export interface ActionDef {
  /** 整個遊戲唯一（世界包地點的 actions 用它） */
  id: string
  /** 按鈕上的字（給人看），例：休息、上班 */
  label: string | ((ctx: ModuleContext) => string)
  /** 按下去送的指令 type（必須開放給介面：L1，sources 含 ui） */
  command: string
  /** 指令參數：固定值，或依狀態算出 */
  params?: Record<string, unknown> | ((ctx: ModuleContext) => Record<string, unknown>)
  /** 說明（滑鼠移上去、長按），例：「花 2 小時，精力 −15」 */
  hint?: string | ((ctx: ModuleContext) => string | null)
  /** 介面 GameIcon 的名稱 */
  icon?: string
  /** 小的在前；預設 100 */
  order?: number
  /**
   * 在哪裡出現：
   * - anywhere（預設）：只看 when
   * - listed：目前地點的定義（世界包的 LocationDef.actions）列了這個動作的 id 才出現（04 章 §3.1 Location.actions）
   */
  at?: 'anywhere' | 'listed'
  /** 顯示條件：回傳 false 不顯示（例：只在工作地點、上班時段、某個模組的狀態） */
  when?(ctx: ModuleContext): boolean
  /**
   * 能不能按：回傳給人看的理由（例：「精力不夠」）時按鈕灰掉並顯示理由；null 可以按。
   * 省略時由引擎用指令的驗證試算（validate、合理性、驗證規則），被拒絕就用那個理由。
   */
  blocked?(ctx: ModuleContext): string | null
  /**
   * 按下去是安靜的一輪（INV-59、ADR 0041 §1）：判定照走；判定後沒有場景模式、被拒絕的行動、待確認的事、劇情鉤子時
   * 不呼叫正文與萃取，正文由引擎照判定摘要寫成系統紀錄。例：上班（02 章 §5：機械化批次沒有 narrativeLine）。
   * 要交棒給正文時（中斷），指令在 out.hooks 寫鉤子。介面的設定可以改成寫正文（pipeline 的 runAction 的 describe）
   */
  quiet?: boolean
  /**
   * 按下去、這一輪開始之前，先請便宜的 AI 看一眼（CrowdDef 的 id，要有 save；參數用 params）：結果由它的 save 存進狀態，
   * 指令的 resolve 再讀。看不出來、失敗時照樣開始這一輪；不用看時 build 回 null
   */
  prepare?: string
}

/** 介面拿到的一個按鈕（Kernel.actions 整理好；文字都是給人看的完整句子） */
export interface ActionView {
  id: string
  /** 登錄它的模組 */
  module: string
  label: string
  hint?: string
  icon?: string
  /** 按下去送的指令（放進 runTurn 的 commands；或用 pipeline 的 runAction） */
  command: { type: string; params: Record<string, unknown> }
  /**
   * 有值時按鈕灰掉，這是理由（不含行動名稱）。和真的送出這個指令時被拒絕的理由相同；
   * 被拒絕的那一行是 Kernel.rejectionText(command.type, disabled)（「指令的名稱：理由」，INV-26）
   */
  disabled?: string
  /** 這個按鈕是安靜的一輪（ActionDef.quiet；ADR 0041 §1）。介面的設定可以改成寫正文：runAction 的 describe */
  quiet?: true
  /** 這一輪開始前先看一眼的那一種（ActionDef.prepare）；runAction 會處理 */
  prepare?: string
}

// ---- 場景模式（01 章 §7、ADR 0014） ----

/**
 * 一種場景模式（直播、親密場景、手機對話、電梯短場景……），由模組登錄；換一套世界觀照樣用。
 * 進入與結束由模組在指令的 resolve（或 tick、訂閱）裡呼叫 ctx.scene.enter / exit；kernel 依來源把關（enter）。
 * 模式自己的資料（數值、回合數）放在登錄它的模組的狀態裡；進入與結束的後續處理（結算）訂閱 scene_started / scene_ended。
 */
export interface SceneModeDef {
  /** 例：intimate、livestream、phone_chat（narrative 保留給一般正文） */
  id: string
  /** 給人看的名稱：親密場景、直播 */
  label: string
  /**
   * 誰能讓主角進入這個模式（01 章 §3.6 玩家自主權、ADR 0008）：
   * - player（預設）：只有玩家的操作與玩家自己的話（介面、意圖解析，或玩家確認後執行的指令）
   * - engine：引擎也可以（tick、事件訂閱、後續指令、導演）——只用在不涉及主角決定的被動遭遇（電梯偶遇、上班中被打斷）
   * 萃取（正文寫的）一律不能進入或結束模式。結束：玩家隨時可以（kernel 的 end_scene），引擎的中斷也可以。
   */
  enter?: 'player' | 'engine'
  /** 參與者不在主角身邊，不算在場（只有舊存檔的手機訊息用） */
  away?: true
  /**
   * 這個模式中玩家與 AI 可以用的指令（01 章 §7 availableCommands）；省略時不限制。
   * 限制介面、意圖解析、萃取與導演的指令（系統的後續指令不受限）；kernel 的回答確認、撤銷、結束場景一律可用；
   * 萃取照正文同步時空的指令（CommandHandler.sync：arrive、advance_time）也不受限。
   */
  commands?: string[]
  /** 只在這個模式中注入的 prompt 片段（例：親密場景的「不得收尾」、直播的聊天室規則）；格式同 GameModule.prompt */
  prompt?: PromptFragment[]
  /**
   * 正文篇幅，例：電梯短場景 100–300。寫在正文 prompt 的 user（「篇幅」一段，優先於規則 N7 的字數），
   * 不改 system（進出模式時 system 不變，保住快取前綴；P-10）
   */
  length?: { min: number; max: number }
  /**
   * 在模式中的每一輪：這一輪開始時已經在這個模式裡、指令判定完仍在時，指令判定完之後執行一次（引擎判定，可以擲骰；
   * 例：親密場景一回合 10 分鐘、結算數值、中斷檢定；電梯短場景一輪後結束）。之後才補環境時間與跑 tick
   */
  turn?(ctx: ModuleContext, out: Resolution): void
  /**
   * 側欄（ADR 0051）：正文寫好之後、和萃取同時請便宜的 AI 寫的一批短句（群眾、聊天室），屬於那一版正文（NarrativeEntry.side）。
   * 值是 CrowdDef 的 id（不能有 save）。判定後還在這個模式、或這一輪剛離開它時寫；安靜的一輪、再記一次不寫；build 回 null 時沒有。
   * - build 的參數是 { brief, body }：判定摘要與這一輪的正文；這一輪的是 state.narrative 的最後一筆，上一輪的側欄在倒數第二筆。
   *   已經離開場景時，模組自己從結算的資料組。fixed 是 SideLine（送東西、系統訊息），一定全部出現；parse 回 SideLine，
   *   gift、event 與數字不收 AI 寫的；有 id 時只用來擋重複，不存。
   * - 沒寫出來時只有 fixed，不影響這一輪，也不用 fallback；fallback 只在玩家關掉這種 AI 時用（SessionOptions.side）
   */
  side?: string
  /**
   * 場景自己的全螢幕畫面（ADR 0051；唯讀，不能擲骰）。進行中時問；離開的那一輪再問一次（ctx.scene.current 不是這個模式），
   * 可以回結算的畫面，不要就回 null。用 pipeline 的 sceneView
   */
  view?(ctx: ModuleContext): SceneScreen | null
}

/** ModuleContext.scene */
export interface SceneControl {
  /** 進行中的模式；一般正文時是 null */
  readonly current: ActiveScene | null
  /** 登錄的模式 */
  def(mode: string): SceneModeDef | undefined
  /**
   * 現在能不能進入 mode（省略 mode：能不能結束進行中的模式）；不能時回傳給人看的理由。
   * source 省略時用目前的指令來源。模組可以在 validate 裡先檢查（cmd.source），免得 resolve 到一半被拒絕
   */
  blocked(mode?: string, source?: CommandSource): string | null
  /**
   * 這個指令在目前的場景模式下能不能用（模式的指令清單、只在模式中可用的指令；和指令判定、可用指令清單同一套規則）；
   * 不能時回傳理由，沒有登錄的指令也回傳理由。source 省略時用目前的指令來源，沒有時當成意圖解析。
   * 例：模式不開放移動時，「可前往」「所有地點」兩段 prompt 片段不注入（P-10 g）
   */
  commandBlocked(type: string, source?: CommandSource): string | null
  /**
   * 進入模式（只能在判定裡）。已經在別的模式裡時先結束那一個。participants：主角以外的參與者（人物 id）。
   * 不允許時丟出 SceneError，kernel 把那一個指令改成被拒絕的一行，已經發出的事件一起退回（ADR 0016）。
   * 還是先呼叫 enter 再發自己的事件：省掉白做的工，也讓讀程式的人一眼看出順序。
   */
  enter(mode: string, opts?: { participants?: string[] }): void
  /** 結束進行中的模式；reason 是給人看的一句（玩家停止、有人敲門……）。沒有在模式裡時不做事 */
  exit(reason?: string): void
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
  /**
   * 萃取分組送時（ADR 0069）只給這一組。省略時每一組都給：只有資料（有哪些東西、哪些欠款）的不用寫；
   * 教萃取用哪個指令記的一定要寫，不然別組也會照著記
   */
  group?: ExtractionGroupId
  /** 回傳 null 或空字串時不注入。group：萃取分組送時是哪一組——有給就不要提別組的指令與欄位 */
  render(ctx: ModuleContext, group?: ExtractionGroupId): string | null
}

// ---- 記憶（02 章 §3、ADR 0010） ----

/**
 * 記憶的一段（01 章 §10.3、02 章 §3）：裝填的最小單位，大小在寫入時就控制好，裝填時不截斷。
 * id 穩定、文字寫入後不變（之後要加向量時，用文字雜湊當快取的鍵；ADR 0010）。
 */
export interface MemoryItem {
  /** 例：rec:rec12、fact:g3、ent:npc_x、ch:ch1、kn:st17#2；模組自訂的用「模組 id:…」 */
  id: string
  /** record / fact / entity / chapter / knowledge，或模組自訂（給檢視與檢索紀錄用） */
  kind: string
  text: string
  /** 1–5（02 章 §2.2.1）；省略時 2 */
  importance?: number
  /** 發生的遊戲時間（算新近度）；沒有時間的（世界知識）新近度取 0.5 */
  time?: GameTime
  /** 相關的實體 id（人物；之後的組織、物品……）：在場、一起做了事的（打分照「在場」算） */
  entities?: string[]
  /** 只被提到的人物 id（紀要的人物標籤 role mentioned）：打分打折（ENTITY_SCORES.mentioned），理由寫「提到」（探針 P-9） */
  mentions?: string[]
  /** 發生的地點 id */
  location?: string
  /** 一律排在最前面（例：最近 3 章的章節摘要） */
  pinned?: boolean
  /** 相關度的下限（例：被關鍵字觸發的世界書） */
  minRelevance?: number
  /** 載入後蓋掉的鍵（例：章節摘要蓋掉 'chapter:ch1'；最近正文蓋掉 'turn:12'） */
  covers?: string[]
  /** 任一個鍵已經被蓋掉時不載入（02 章 §2.2.2 原則六） */
  coveredBy?: string[]
  /** 給檢索紀錄的入選理由（模組可以先寫，例：「進行中的合約」）；打分會再加上自己的理由 */
  reasons?: string[]
  /**
   * 算關鍵詞相關度用的文字（省略時用 text）。例：世界知識的片段不含開頭的〈條目名稱〉——每一段都有，拿來比對會讓每一段都「相關」（M2-BND-14）
   */
  matchText?: string
  /**
   * 算回想線索的相關度時，線索裡不算的詞（這一段的比對文字刻意不含的詞；兩個字以上才拿掉）。比對的兩邊一致：
   * 例：沒排進人物檔案的人物事實，比對文字不含那個人的名字（ADR 0032 決定 4），線索裡那個人的名字與稱呼也不算——
   * 線索帶著名字時不會被名字的二字詞稀釋，名字也不會讓那個人的每一條都「相關」（M2-WB-12、ADR 0033）。
   * 只影響這一段的相關度與入選理由（pipeline/memory.ts），不改線索本身，也不影響別的段
   */
  cueOmit?: string[]
  /**
   * 只在這一輪的查詢明確指到時才是候選（回想線索命中，pipeline/memory.ts 的 cueHits；ADR 0025）。
   * 例：被章節涵蓋的紀要——章節載入就夠了，玩家問到那件事時才另外帶（使用者 2026-12-17）
   */
  onlyWhenCued?: boolean
  /**
   * 誰知道（02 章 §2.5）：narrator＝只給敘事當背景、主角不知道（送進 prompt 時前面加上 NARRATOR_ONLY_NOTE）；省略＝all。
   * 世界知識的片段照條目的 audience 寫；模組的過濾掛點可以改成 all（13 章的知識解鎖）或擋掉
   */
  audience?: 'narrator' | 'all'
}

/** 這一輪要想起什麼（02 章 §3.1） */
export interface RecallQuery {
  task: TaskId
  /** 掃描文字：玩家輸入、最近幾段正文、目前地點、判定結果 */
  text: string
  /** 回想線索：意圖解析的 recall、模組補充的線索（行程、合約）。短詞，比 text 更聚焦 */
  focus: string[]
  turn: number
  time: GameTime
  /** 目前地點 id */
  location: string
  /** 在場人物 id（presentNpcIds）＋這一輪隔空往來的人（remoteNpcIds；打分照在場，人物檔案已經在狀態區；ADR 0062） */
  present: string[]
  /** 名字或別名出現在 text 或 focus 裡、但不在場的人物 id */
  mentioned: string[]
  /** 人物與地點 id → 名稱（給入選理由與檢索紀錄用，不寫 id）；memoryQuery 會填，沒有時理由寫 id */
  names?: Record<string, string>
}

/**
 * 模組的記憶掛點（02 章 §3）。換世界觀也用得上：任何世界都有「要讓 AI 想起的事」與「誰知道什麼」。
 * 會一直累積、要讓 AI 想起的東西用這個掛點（打分、裝填、去重由核心統一做），不用 PromptFragment（保護類，不裁剪）。
 * 三個函式都在「不能擲骰」的範圍裡呼叫，只讀狀態。
 */
export interface MemoryHook {
  id: string
  /** query 與 collect 送給哪些任務；省略時只有 narration（意圖解析的 prompt 現在不帶記憶）。filter 一律套用 */
  tasks?: TaskId[]
  /** 補充查詢（例：行事曆把快到的行程標題加進 focus；之後的合約模組加對方的名字） */
  query?(ctx: ModuleContext, q: RecallQuery): { focus?: string[] } | null
  /** 提供候選；打分與裝填由核心統一做 */
  collect?(ctx: ModuleContext, q: RecallQuery): MemoryItem[]
  /**
   * 載入前過濾或改寫（例：12 章的知情過濾、13 章的知識解鎖）：回傳 null 不載入，回傳新物件改寫。
   * 所有模組的過濾依載入順序套在每一個候選上（包括別的模組與世界知識的），不分任務。
   * 現在沒有模組用它：「誰知道什麼」寫在事實與人物筆記裡，由正文照著寫，不刪素材（ADR 0047）。
   */
  filter?(ctx: ModuleContext, item: MemoryItem, q: RecallQuery): MemoryItem | null
}

/** 萃取的分段（ADR 0007）：時空、角色、事件與狀態 */
export type ExtractionSegmentId = 'scene' | 'people' | 'events'

/**
 * 萃取的分組（ADR 0069）：會是同一件事的放同一組，幾乎不會重複的分開。一組一個請求、並行送出，每組的說明不提別組的欄位與指令。
 * deals：錢、東西與約定；story：時空、人物、事實、紀要與其他；look：穿著、身體與外觀
 */
export type ExtractionGroupId = 'deals' | 'story' | 'look'

/** 告訴萃取器要注意哪些變化，以及可以用哪些指令記下來（01 章 §6） */
export interface ExtractionHint {
  id: string
  text: string
  /** 放在萃取的哪一段（預設 events：事件與狀態）；萃取拆成多個請求時，只送給那一段 */
  segment?: ExtractionSegmentId
  /** 分組送時放在哪一組；省略時照模組的（GameModule.extractionGroup） */
  group?: ExtractionGroupId
  /**
   * 分組送時改用的說法：text 提到別組的指令或欄位（「不要再寫進 facts」）時才要寫。
   * 只有分組送時才需要的提醒（例：告訴身體那一組，上班花的精力由遊戲算）：text 寫空字串
   */
  grouped?: string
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
  /** 數值條旁的字（03 章 §2 bands，例：精力的檔位「疲憊」）；由模組算好，介面照寫 */
  note?: string
}

export interface StatusGroup {
  id: string
  title: string
  /** 小的在前；預設 100 */
  order?: number
  /** 圖示的鍵（介面的 GameIcon 名稱） */
  icon?: string
  /** 點群組標題打開的面板 id（scope 是 game 的面板；建立 kernel 時檢查存在，ADR 0030） */
  panel?: string
  /** 預設摺疊（03 章 §7「▸ 人際」；03 章 §2 collapsedByDefault）。玩家展開後的狀態由介面記 */
  collapsed?: boolean
  /**
   * 放在哪一個分頁（ADR 0035）：分頁 id，要是某個載入的模組在 GameModule.tabs 宣告過的（建立 kernel 時檢查）。
   * 省略時放在預設分頁（DEFAULT_TAB_ID）；世界包的 tabs.assign 可以改放
   */
  tab?: string
  /** 回傳 null 或空陣列時不顯示 */
  render(ctx: ModuleContext): StatusItem[] | null
}

/** Kernel.status 給介面的一組（panel、collapsed 有值才寫；tab 一定有） */
export interface StatusGroupView {
  id: string
  title: string
  /** 放在哪一個分頁（已經套用世界包的 tabs.assign；沒有指定時 DEFAULT_TAB_ID）；分頁的名稱與順序看 Kernel.tabs */
  tab: string
  icon?: string
  panel?: string
  collapsed?: boolean
  items: StatusItem[]
}

// ---- 貢獻點（ADR 0030） ----

/**
 * 一個模組對某個貢獻點的貢獻：(ctx, ...收集者給的參數) → 值；不貢獻時回傳 null / undefined。唯讀（不能擲骰、送後續指令、進出場景）。
 * 參數與值的形狀照收集者的文件（dev/architecture.md 的貢獻點表）；模組之間不 import 型別
 */
export type ContributionFn = (ctx: ModuleContext, ...args: any[]) => unknown

/** ctx.gather 收集到的一份：哪個模組、值 */
export interface Contribution<T = unknown> {
  module: string
  value: T
}

// ---- 面板（01 章 §6 uiPanels、11 章 §2；ADR 0030） ----

/**
 * 面板上的一個按鈕：送一個開放給介面的指令（L1、sources 含 ui）。按下去不立刻跑一輪，排進下一輪（介面的小標籤，可以取消；
 * pipeline/panels.ts 的 runStaged）。規則寫在指令（validate、plausibility），灰掉的理由由引擎試算（和地點動作同一套，INV-26）。
 * 例外：指令標了 instant 的是「改資料」的按鈕，按下去立刻生效（ADR 0046），介面平常收起來，打開「編輯」才顯示；
 * 標了 app 的是 App 裡的小動作，按下去也立刻生效，平常就顯示（ADR 0052）
 */
export interface PanelButtonDef {
  /** 按鈕上的字；排進下一輪時的小標籤是它加上那一列的 name 與玩家填的值（pipeline 的 stagedLabel） */
  label: string
  /** 開放給介面（sources 含 ui）的指令 type；不是時 Kernel.panels 丟 KernelError（寫錯程式） */
  command: string
  params?: Record<string, unknown>
  /**
   * 按下去要先問玩家一個值（例：還多少錢、套裝叫什麼）；介面填進 params[param]（kind number 時轉成數字）。有 ask 的按鈕不試算（參數還沒有）。
   * value：輸入框先填好的字（例：改寫一句話時的原文）
   * options：可以直接點的現成答案；optional：可以不填（沒填就不帶這個參數；這種按鈕照樣試算）
   */
  ask?: { param: string; label: string; kind?: 'text' | 'number'; placeholder?: string; value?: string; options?: string[]; optional?: boolean }
  /** 要填好幾格的（例：加一筆固定收入）：按下去展開一張表，值照 key 填進 params。和 ask 二選一；一樣不試算。只給立刻生效的指令（instant、app）用 */
  fields?: AppField[]
  /** App 動作的按鈕才有用：指令做完之後，介面用同樣的參數再跑一種 CrowdDef（例：先列出庫裡有的，再請 AI 補幾樣） */
  then?: string
  /** 說明（滑鼠移上去、長按） */
  hint?: string
}

/** 面板的一列 */
export interface PanelRow {
  /** 節內唯一 */
  id: string
  /** 這一列是什麼（商品、帳單、衣物……的名稱）：排進下一輪時接在按鈕的字後面（AI-98），畫面不畫。有帶參數、排進下一輪的按鈕的列要寫 */
  name?: string
  label?: string
  text?: string
  /** 第二行小字 */
  sub?: string
  /** text（預設）：文字；meter：數值條（value、min、max）；tags：標籤 */
  kind?: 'text' | 'meter' | 'tags'
  /** 這一列屬於哪些格子（PanelSection.slots 的 id；同一個面板的各節共用） */
  slot?: string[]
  /** 圖示格子上的 emoji */
  glyph?: string
  value?: number
  /** 數值條的下限（預設 0；好感這類 −100–100 的寫 -100） */
  min?: number
  max?: number
  tags?: string[]
  /** 淡色（例：不在身邊的衣物） */
  muted?: boolean
  /** 強調（warn：逾期、不夠；good：剛好、達標） */
  emphasis?: 'warn' | 'good'
  /** 點這一列看那個人（人物 id；ADR 0052）：在裝置裡開聯絡人頁（pipeline 的 contactView），其他地方開人物對話框 */
  person?: string
  buttons?: PanelButtonDef[]
}

/** 面板的一節 */
export interface PanelSection {
  /** 面板內唯一 */
  id: string
  title?: string
  /** 節標題旁的小字 */
  note?: string
  /** 預設收起 */
  collapsed?: boolean
  /** 畫法（只是建議，認不得就照列畫）：slots＝一格一個部位（每個 slots 一格，列用 slot 對上；沒有列的格子是空的）；tiles＝圖示格子，可以一次選好幾件 */
  layout?: 'slots' | 'tiles'
  /** layout 'slots' 的格子，依序（id 給列的 slot 對） */
  slots?: { id: string; name: string }[]
  rows: PanelRow[]
}

/**
 * 模組自己的畫面（帳務、衣櫃、關係頁、經歷時間軸；之後的手機 App）：只是資料描述，介面用一個通用元件畫。
 * 規則（哪些列、哪些按鈕、能不能按）都在引擎；介面不為特定模組寫元件
 */
export interface PanelDef {
  /** 全遊戲唯一，慣例「模組 id.名稱」 */
  id: string
  title: string | ((ctx: ModuleContext, subject?: string) => string)
  /** 介面 GameIcon 的名稱 */
  icon?: string
  /** 小的在前；預設 100 */
  order?: number
  /**
   * game（預設）：遊戲的面板（工具列、狀態欄的群組打開）；person：人物對話框裡的一頁，subject 是 'pc'（主角）或人物 id
   */
  scope?: 'game' | 'person'
  /** game 面板：在介面的工具列放一個入口 */
  toolbar?: boolean
  /** game 面板：放進主角頁當一個分頁（值是分頁上的字）。介面不再替它放工具列入口；狀態欄照 toolbar、tab 的規則不變。only＝只在主角頁出現 */
  hero?: { title: string; only?: true }
  /**
   * 放在哪一個分頁（ADR 0035；和 StatusGroup.tab 同一套）。一個面板只在一頁；內容要分在兩頁就拆成兩個面板。
   * person 面板也有分頁（人物對話框依分頁排；主角的人物頁面板也列在狀態欄的分頁裡，pipeline 的 statusTabs）
   */
  tab?: string
  /** 顯示條件（唯讀）；省略時一律顯示 */
  when?(ctx: ModuleContext, subject?: string): boolean
  /** 內容（唯讀：不能擲骰、送後續指令、進出場景）；回傳 null 或空陣列時不顯示 */
  render(ctx: ModuleContext, subject?: string): PanelSection[] | null
  /**
   * 角標（ADR 0044 §4；例：未讀的數量）。唯讀，和 render 同時呼叫（面板有顯示才呼叫）；
   * 回傳正整數才顯示，其他（0、負數、小數、null）不顯示
   */
  badge?(ctx: ModuleContext, subject?: string): number | null

  // 放在裝置裡時（ADR 0052）。分頁不是裝置版面時沒有作用，面板照舊畫在狀態欄與對話框

  /** 桌面上的分組標題；'dock'＝底列 */
  group?: string
  /**
   * 裝置不在手上時（貢獻點 deviceOff）不能打開。省略＝自己的資料，隨時看得到。
   * 只看直接放在裝置分頁的面板；放進去的整個分頁一律隨時看得到
   */
  online?: true
  /** 這個面板在桌面上有好幾個圖示（唯讀）；有寫時面板自己不是圖示，回傳空的就沒有。點哪一個，app 的 at.key 就是哪一個 */
  apps?(ctx: ModuleContext): PanelApp[]
  /**
   * App 的畫面（唯讀）；at 是介面記著的位置，不認得的頁換成第一頁、寫進回傳的 at。回傳 null 時不能打開。
   * 沒有 app 的面板照舊用 render 畫在裝置的框裡。有 app 時 render 可以回傳 null（圖示照樣有）；留著 render 給沒有裝置的世界
   */
  app?(ctx: ModuleContext, at: AppAt): AppView | null
  /** person 面板：在裝置的聯絡人頁改成一顆按鈕，點了開到哪裡（唯讀）；回傳 null 時照舊畫面板 */
  jump?(ctx: ModuleContext, subject: string): AppJump | null
  /**
   * 收起裝置時（唯讀；ADR 0052）：要不要排一件事進下一輪（例：「滑手機 25 分鐘」），變成一個可以拿掉的小標籤。null＝沒有。
   * 放在那個裝置的每個面板都會問到，不管這次有沒有打開它；只管這件事的面板 render 回傳 null 就好（沒有圖示）。介面用 pipeline 的 leaveDevice
   */
  leave?(ctx: ModuleContext): AppLeave | null
}

/** PanelDef.leave 給的一件事：和排進下一輪的按鈕相同（pipeline 的 StagedCommand） */
export interface AppLeave {
  label: string
  command: { type: string; params: Record<string, unknown> }
}

// ---- 旁人的聲音（ADR 0052） ----

/** CrowdDef.build 給的材料 */
export interface CrowdBrief {
  /** 要寫什麼、格式、幾則 */
  task: string
  /** 資料。voice、judge 接在 task 後面（「照下面的資料」），chat、person 放在 task 前面（「照上面的資料」） */
  context: string
  /** 最多收幾則；多寫的不要。0＝不呼叫 AI，直接用 fallback */
  max: number
  /** 引擎自己排進去的，不由 AI 寫：在 AI 的第 after 則後面出現（0＝最前面）；AI 寫得比較少時排在最後，一定全部出現 */
  fixed?: { after: number; item: unknown }[]
  /** 場景的側欄用：一句一句跳出來多快，0–1（省略 0.5） */
  pace?: number
}

/**
 * 請便宜的 AI 寫一批短的字（AI 任務 crowd）：別人寫的東西、別人的反應、看一眼給一行判斷。在一輪之外、邊寫邊給，寫完由模組自己的指令存回。
 * 介面用 pipeline 的 runCrowd。場景的側欄（SceneModeDef.side）也用它寫，那時在一輪之內、和萃取同時、不存回。AI 只管文字：數字、誰在場、發生了什麼由模組在 build 決定
 */
export interface CrowdDef {
  /** 全遊戲唯一，慣例「模組 id.名稱」 */
  id: string
  /**
   * 用哪一種角色說明：voice（預設）旁人寫的東西；judge 看資料給一行判斷；chat 場景側欄裡你一言我一語；person 某一個認識的人自己的話。
   * 判斷類不要用 voice；classify 讀一段資料、從清單裡選（judge 的角色說明是替照片與貼文分級用的），和 single 一起用
   */
  kind?: 'voice' | 'judge' | 'chat' | 'person' | 'classify'
  /** 用正文的模型寫（一律不思考；ADR 0062）：認識的人要寫得像本人。省略＝用 crowd 的 */
  by?: 'narration'
  /** 只要一行：第一個非空白行不是 JSON 物件就整個不要，走 fallback（模型拒寫時，說明後面常附一行改寫過的假答案）。judge 一律當作 true */
  single?: true
  /** 組材料（唯讀）。null＝不用呼叫（都寫過了） */
  build(ctx: ModuleContext, params: Record<string, unknown>): CrowdBrief | null
  /** 一行 JSON → 一則；不合格回 null（略過，不算則數）。只查結構。index：這一則會是第幾則（0 起，只算 AI 寫的）。有 id 的，同一批裡重複的不收 */
  parse(ctx: ModuleContext, raw: unknown, params: Record<string, unknown>, index: number): unknown | null
  /** 寫好之後存回：自己模組的指令 type（要是 instant 或 app、而且 unlisted）。參數是 { ...params, items }，寫到一半被停下時多一個 stopped: true。省略＝不存 */
  save?: string
  /** 呼叫失敗、一則都沒有時用的（引擎寫的，不呼叫 AI；唯讀） */
  fallback?(ctx: ModuleContext, params: Record<string, unknown>): unknown[]
  /** 收到一則就能畫：變成畫面上的一張卡、一則留言或一個氣泡（唯讀；AppBlock 的 more）。用 pipeline 的 crowdCard */
  card?(ctx: ModuleContext, item: unknown, params: Record<string, unknown>): AppCard | AppComment | ChatLine | null
}

/** 介面拿到的按鈕（Kernel.panels 整理好） */
export interface PanelButtonView {
  label: string
  /** 那一列的 name（PanelRow.name） */
  name?: string
  /** 按下去排進下一輪的指令（runStaged 的 StagedCommand.command）；params 是複本 */
  command: { type: string; params: Record<string, unknown> }
  ask?: PanelButtonDef['ask']
  fields?: AppField[]
  then?: string
  hint?: string
  /** 改資料的按鈕（指令標了 instant；ADR 0046）：按下去用 runInstant 立刻執行，不排進下一輪；介面打開「編輯」才顯示 */
  instant?: true
  /** App 動作的按鈕（指令標了 app；ADR 0052）：按下去用 runInstant 立刻執行；平常就顯示 */
  app?: true
  /**
   * 有值時灰掉，這是理由（不含行動名稱）。和真的送出這個指令時被拒絕的理由相同；
   * 被拒絕的那一行是 Kernel.rejectionText(command.type, disabled)（「指令的名稱：理由」，INV-26）。有 ask 的按鈕不試算
   */
  disabled?: string
}

export interface PanelRowView extends Omit<PanelRow, 'buttons'> {
  buttons?: PanelButtonView[]
}

export interface PanelSectionView extends Omit<PanelSection, 'rows'> {
  rows: PanelRowView[]
}

/** 介面拿到的一個面板（Kernel.panels、pipeline 的 availablePanels） */
export interface PanelView {
  id: string
  /** 登錄它的模組 */
  module: string
  title: string
  icon?: string
  order: number
  scope: 'game' | 'person'
  toolbar: boolean
  /** 主角頁的分頁（PanelDef.hero） */
  hero?: { title: string; only?: true }
  /** 放在哪一個分頁（已經套用世界包的 tabs.assign；沒有指定時 DEFAULT_TAB_ID） */
  tab: string
  sections: PanelSectionView[]
  /** 角標（PanelDef.badge）：正整數才有 */
  badge?: number
}

// ---- 分頁（ADR 0035） ----

/** 介面拿到的一個分頁（Kernel.tabs）：模組宣告的與世界包的合在一起，order 已經補上預設 */
export interface TabView {
  id: string
  title: string
  icon?: string
  order: number
  /** 版面（TabDef.layout；ADR 0044 §4、0052）：apps＝這一頁的遊戲面板畫成圖示格；device＝一支裝置。只有這兩種才寫 */
  layout?: 'apps' | 'device'
  /** 這一頁現在是哪支裝置裡的 App（TabDef.app）：只有真的放得進去（on 是載入的裝置分頁、自己不是裝置）才寫 */
  app?: TabApp
}

/** 裝置桌面上，直接放在那個分頁的面板的一個圖示（Kernel.panelIcons；介面用 pipeline 的 deviceViews） */
export interface PanelIcon {
  panel: string
  /** PanelDef.apps 的哪一個 */
  key?: string
  title: string
  icon?: string
  glyph?: string
  accent?: string
  order: number
  group?: string
  badge?: number
  online?: true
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
  /**
   * 要讓玩家一眼看到的變化：回傳一句完整的話，介面在正文下方明顯通知，並給「回到這一輪之前」（ADR 0065）。
   * 不用通知時回傳 null（例：玩家自己按的按鈕，看 e.source）。用在引擎照玩家的話直接做、做了代價又大的事。
   * told：正文替主角做的重大決定（ADR 0068），一定通知；這裡回傳空值時用摘要。只在這時候通知的，不是 told 就回傳 null。
   * 每次現算、不存進事件；要有 summary（沒有那一行就沒有通知）
   */
  notice?(e: GameEvent, ctx: ModuleContext, told: boolean): string | null | undefined
  /**
   * 有這個事件就表示它的指令沒有做成（例：錢不夠、對方不肯；ADR 0068）：那個指令的重大決定不算決定過。
   * 這一輪正文寫成做了也不記；之後做得成了，正文再寫就照記。只用在 resolve 才知道成不成的；validate 就知道的直接拒絕
   */
  failed?: true
  /**
   * 玩家撤銷這一行時怎麼退（ADR 0070；記了東西的事件都要有一種）：
   * - 函式：自己發反向事件。單獨一筆、退法有自己的規矩時用（例：退錢並標明已退）。它帶出的後續各自有撤銷，撤它時也一起撤。
   * - true：主角的一個決定（簽約、入職、答應療程、下單……）。kernel 把這個決定改過的每一處改回去，連同它帶出的一切
   *   （扣款、住處、門禁卡、職位、被取代的舊合約），模組不用寫反向。後面的事已經用到它、退不乾淨時，那一行寫明原因。
   * 時間過去、擲骰的結果、系統到點做的整理不寫：要退就「回到這一輪之前」
   */
  undo?: true | ((ctx: ModuleContext, e: GameEvent) => void)
  /**
   * 有 undo 但這一次不能撤銷時回傳 false（例：物品已經被用掉），或一句給玩家看的理由（例：已經有同名的固定收入）。
   * 要退只能整輪退回時回傳 { why, rewind: true }：kernel 接上「，要退就「回到這一輪之前」」，介面在旁邊放那個按鈕。
   * 本輪變化那一行帶著理由（ChangeLine.undoWhy）；回傳 false 時是「現在退不乾淨，要退就「回到這一輪之前」」
   */
  canUndo?(ctx: ModuleContext, e: GameEvent): boolean | UndoRefusal
  /**
   * 事件帶著「可能是同一筆」的記號（payload.maybeSame；ADR 0068 第 4 點）時：現在還要不要提醒
   * （例：像的那一筆玩家自己退掉了就不用）。省略＝要。像的那一筆是撤銷掉的，kernel 自己看得到。只讀
   */
  stillMaybeSame?(ctx: ModuleContext, e: GameEvent): boolean
  /**
   * 撤銷這一行時，這一輪還有哪幾行要一起撤（事件 id；ADR 0050）：同一件事被 AI 用好幾個指令記下時用
   * （例：撤銷「決定買車」，為它記的欠款也不成立）。系統替它做的後續由 kernel 自己找，不用列。
   * 只認這一輪、不是別的事帶出來的；各自看 canUndo，撤不了的留著。只讀
   */
  undoWith?(ctx: ModuleContext, e: GameEvent): string[]
  /**
   * 這種事件進回合紀要時，紀要重要度的下限（02 章 §2.2.1：涉及合約、改造、首次經歷、身分曝光的記憶至少為 4）。
   * 由擁有事件的模組自己寫；省略時不設下限。
   */
  importance?: 1 | 2 | 3 | 4 | 5
}

/** 這一次不能撤銷的理由（EventDef.canUndo）；rewind：只能整輪退回 */
export type UndoRefusal = string | { why: string; rewind: true }

/** 「本輪狀態變化」面板的一行（01 章 §4.4），由 kernel 從事件日誌整理 */
export interface ChangeLine {
  eventId: string
  /**
   * change：狀態變化；rejected：沒有發生或沒有記錄的事（灰色顯示）；pending：還在等玩家回答；
   * decision：只有舊存檔才有（ADR 0068 之前）：正文寫了主角的重大決定，未記錄；
   * missed：覆盤看到正文寫了、這一輪沒有記到的（ADR 0069）：只是提醒，什麼都沒有發生
   */
  kind: 'change' | 'rejected' | 'pending' | 'decision' | 'missed'
  /** 給玩家看的一行，已經是完整的句子（例：「沒有記錄：時間不能倒退……」），不含指令 id 與來源名稱 */
  text: string
  icon?: string
  /** 要明顯通知玩家的一句話（EventDef.notice）；沒有＝照一般的一行顯示。已經撤銷的沒有 */
  notice?: string
  /** 通知的這一件是正文替主角決定的（ADR 0068） */
  told?: true
  /** 誰提出的（意圖解析、萃取、介面、系統……） */
  source?: CommandSource
  /** 現在可以撤銷（規則在引擎，ADR 0070：最新一輪、模組寫了怎麼退、還沒撤銷過；不管是誰引起的） */
  undoable: boolean
  /**
   * 本來可以撤銷、這一次不行的理由：擁有者寫的（EventDef.canUndo）、跟著哪一行一起撤銷、後面的事已經用到它。
   * 沒有寫怎麼退的（時間、擲骰、到點的整理）不寫理由：要退就「回到這一輪之前」
   */
  undoWhy?: string
  /** 這一行只能整輪退回（undoWhy 說的是「要退就「回到這一輪之前」」）：介面在理由旁邊放那個按鈕，不要比對 undoWhy 的字 */
  rewindOnly?: true
  /** 撤銷這一行時，會一起撤銷的其他行（文字；例：簽約帶出的押金、住處）。只有可以撤銷的才有 */
  undoes?: string[]
  /** 可能重複（ADR 0068 第 4 點）：分不出是不是同一筆、照扣的付款，一句話說和哪一筆像。撤銷掉、不能撤銷的沒有 */
  maybeSame?: string
  undone: boolean
  /** kind 為 pending 時，回答用的請求 id */
  requestId?: string
  /** 玩家手動改的（GameEvent.manual，App 裡做的事除外；ADR 0046）：介面標「你改的」，不能撤銷（再改一次就好） */
  manual?: true
  /**
   * 玩家可以補記（pipeline/changes.ts 的 recordAgain）：kind 為 rejected 時是看起來已經記過、沒有再記的（ADR 0068）；
   * 為 missed 時是可能沒記到的（ADR 0069）
   */
  again?: true
  /** kind 為 missed 時：正文的原句 */
  quote?: string
}

/**
 * 之前就有、還算數的一件事（貢獻點 standing；ADR 0068）：合約、欠款、工作、療程……。給萃取的清單每件一行、同一種格式，
 * 正文回頭提到、照著履行時才不會又記一次。格子都是給 AI 看的文字，沒有的省略
 */
export interface Standing {
  /** 指令的參數要寫這一件時用的 id */
  id?: string
  /** 做了什麼：「租約：2307 小開間」「借款」「工作：便利商店店員」 */
  what: string
  /** 對象 */
  who?: string
  /** 金額（格式化好的，含多久一次） */
  amount?: string
  /** 帳戶 */
  account?: string
  /** 其他要對得上的：到什麼時候、還差多少、做到哪裡 */
  note?: string
}

// ---- L3 實體（01 章 §3.3、03 章 §4.1；ADR 0009） ----

/**
 * 新建實體時一個欄位的 schema（結構檢查，所有來源都做，萃取也做）。名字與別名每種實體都有，不寫在這裡。
 * 只寫結構上的限制（ADR 0019、0021）：文字的 max 是擋失控輸出的安全網（要 AI 寫短寫在提示詞，放寬寫）；
 * number 的 min / max 是欄位本身的值域（例：價位 1–5、路程至少 1 分鐘），不是「一次最多多少」這種故事上的判斷。
 * - text：文字，超過 max 字截斷（安全網）；必填而空白時拒絕
 * - number：數字，夾在值域 min～max，integer 時取整數；看不懂時必填的拒絕、選填的略過
 * - enum：只能是 options 之一；不是時必填的拒絕、選填的略過
 * - ref：另一種實體（kind）的 id、名字或別名，存成 id；找不到時必填的拒絕、選填的略過
 * - list：文字清單，每項最多 itemMax 字（安全網）；max 是項數的上限，通常不寫（條數是故事上的判斷）
 * - age：年齡，由 core/validate.ts 把關（16 章 §1）：照寫的整數；缺少、看不懂或未滿 18 時是 18（adultAge，ADR 0015）。存進狀態的一定通過 checkAge
 */
export type EntityField =
  | { type: 'text'; label: string; required?: boolean; max: number }
  | { type: 'number'; label: string; required?: boolean; min?: number; max?: number; integer?: boolean }
  | { type: 'enum'; label: string; required?: boolean; options: string[] }
  | { type: 'ref'; label: string; required?: boolean; kind: string }
  | { type: 'list'; label: string; max?: number; itemMax: number }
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
  /** 名字與別名的長度安全網（截斷；要寫多短寫在提示詞，ADR 0021） */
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

// ---- 地圖（04 章 §6、ADR 0038 §7） ----

/** 地圖上的一則註記（貢獻點 placeNote，例：「門禁：居住層」「到達時沒開（晚上開）」） */
export interface MapNote {
  text: string
  /** 介面 GameIcon 的名稱 */
  icon?: string
}

/** 地圖上的一個地點（KernelServices.mapNodes）：只是資料，介面照著畫，不自己判斷到不到得了 */
export interface MapNode {
  id: string
  name: string
  /** 在哪個地點裡面（大樓 → 區 → 樓層 → 單位） */
  parentId?: string
  /** 樓層（整數，地下是負數；只來自世界包）：地圖排版用 */
  level?: number
  /** 合併後的標籤（世界包的＋遊戲中加的＋功能衍生的；只是描述） */
  tags: string[]
  /** 各模組的註記（貢獻點 placeNote，依模組順序） */
  notes: MapNote[]
  /** 從目前地點過去的路程（via：路上用到的交通方式，去重、依序）；目前地點是 null */
  route: { minutes: number; via: string[] } | null
  /** 去那裡要送的指令（介面來源）；目前地點是 null */
  go: { type: string; params: Record<string, unknown> } | null
}

// ---- kernel 要用的模組能力（ADR 0017） ----

/**
 * kernel 與管線自己要用、由模組提供的能力。kernel 只認得這個介面，不認得提供它的模組：程式裡不寫模組 id、查詢名稱或實體種類
 * （tests/layers.test.ts 會擋）。每一項最多一個提供者（重複時建立 kernel 就報錯）；沒有模組提供時 kernel 用退路（世界包的資料、id）。
 * 要加一項之前先想：換一套世界觀，這一項還用得上嗎（任何世界都有地點與人物）。模組之間照舊用 ctx.query。
 */
export interface KernelServices {
  /**
   * 地點的定義（世界包的與敘事生成的；含正文用過的別名；回傳複本）。只認 id、不認名字；不認得時回傳 undefined。
   * 地點動作的 at: listed（LocationDef.actions）、管線與介面的地點名稱用它（Kernel.locationOf）。核心模組 core.space 提供
   */
  locationDef(ctx: ModuleContext, id: string): LocationDef | undefined
  /**
   * 人物給人看的名稱（同名的加上分辨）；不認得的 id 回傳 undefined。主角由 kernel 自己處理，不會問。
   * 場景模式的參與者、管線與介面的人物名稱用它（Kernel.personLabel）。核心模組 core.people 提供
   */
  personLabel(ctx: ModuleContext, id: string): string | undefined
  /**
   * 地圖（04 章 §6、ADR 0038 §7）：所有知道的地點（世界包與敘事），依世界包的順序、再依建立順序；含層級、標籤、註記、
   * 從目前地點過去的路程與去那裡要送的指令。只讀。介面與管線用 Kernel.mapNodes（pipeline/map.ts 的 mapView）。核心模組 core.space 提供
   */
  mapNodes(ctx: ModuleContext): MapNode[]
}

// ---- 模組 ----

export type QueryFn = (ctx: ModuleContext, ...args: unknown[]) => unknown

/**
 * 「這一局」的開關（M9-core §7）：跟著存檔，玩家隨時可以改（核心指令 set_switch）；改了只影響之後的判定。
 * id 慣例「模組 id.名稱」，整個遊戲唯一
 */
export interface SwitchDef {
  id: string
  label: string
  hint?: string
  default: boolean
}

export interface GameModule<S = unknown> {
  /** 這個模組的開關 */
  switches?: SwitchDef[]
  /** 例：core.time、body、lustincity.building */
  id: string
  name: string
  tier: ModuleTier
  /** 對應的設計書章節，例：「07 章」 */
  chapter?: string
  /**
   * 萃取分組送時（ADR 0069），這個模組的指令與萃取提示放在哪一組；省略是 story。
   * 個別的指令、提示可以寫自己的 group。狀態片段（PromptFragment）不照這個：沒寫就每一組都給
   */
  extractionGroup?: ExtractionGroupId
  /** 依賴的其他模組 id；載入順序依此排序，缺少時 kernel 拒絕建立 */
  dependencies?: string[]
  /**
   * 開新局（或讀到沒有這個模組狀態的舊存檔）時建立 state.modules[id]。
   * 開局的值從 world.start?.modules?.[自己的 id] 讀（世界包的 start.modules，ADR 0030）：資料缺的欄位用模組的預設，
   * 讀進來的值要做結構檢查與夾值（不信任資料）
   */
  initState?(world: World, state: GameState): S
  /**
   * 開新局、所有模組的 initState 都做完之後跑一次（Kernel.openGame；INV-94）：開局的狀態要用到別的模組時用它補齊
   * （例：把這一週的課排進行事曆）。執行方式和 tick 一樣，可以送後續指令；結果是開局狀態的一部分，不留在事件日誌、
   * 不進本輪變化，所以沒有地方寫事實與鉤子。讀檔不跑。要能重複執行（已經做過的不再做一次）
   */
  onNewGame?(ctx: ModuleContext): void
  /**
   * 世界資料的問題（ADR 0030）：world.modules?.[自己的 id] 與 world.start?.modules?.[自己的 id] 的格式問題，
   * 給人看的句子（例：「物品目錄的 white_shirt 沒有名稱」）。只讀 world；Kernel.dataProblems 收集
   */
  checkData?(world: World): string[]
  /**
   * 玩家可以在世界書畫面編輯的清單（ADR 0072）：在這個模組的世界資料裡的位置、名字的欄位、每個欄位的種類與範圍、選項、件數的單位。
   * 介面照宣告畫，不認得內容；欄位的範圍用讀資料時同一組常數，存進來的才和讀得進來的一致。id 整個遊戲唯一
   */
  lists?: ListDef[]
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
  /** 聽別的模組的事件（ADR 0012） */
  subscribe?: EventSubscription[]
  /** 介面上的動作按鈕（ADR 0013）；動作 id 整個遊戲唯一 */
  actions?: ActionDef[]
  /** 這個模組登錄的場景模式（ADR 0014）；一種模式只能有一個擁有者 */
  scenes?: SceneModeDef[]
  /** 提供給 kernel 與管線的能力（ADR 0017）；一項能力只能有一個提供者 */
  services?: Partial<KernelServices>
  /** 記憶掛點（02 章 §3、ADR 0010）：提供要讓 AI 想起的候選、補充回想線索、過濾 */
  memory?: MemoryHook[]
  /**
   * 貢獻點（ADR 0030）：點的名稱 → 這個模組的貢獻。點由收集它的模組定義（名稱、參數、值的形狀；ctx.gather）；唯讀。
   * 例：relations 貢獻 personProfile（core.people 收集）、economy 貢獻 leverage（relations 收集）。
   * 核心收集的：upkeepJobs、notices（ctx → Notice[]）、deviceOff（(ctx, 裝置的分頁 id) → 不在手上的理由或 null）、
   * standing（ctx → Standing[]，給萃取的「之前就有、還算數的」；ADR 0068）
   */
  contributes?: Record<string, ContributionFn>
  /** 模組自己的畫面（ADR 0030）；面板 id 全遊戲唯一 */
  panels?: PanelDef[]
  /** 一輪之外請便宜的 AI 寫的一批字（ADR 0052）；id 全遊戲唯一 */
  crowd?: CrowdDef[]
  /**
   * 這個模組用到的分頁（ADR 0035）：StatusGroup.tab、PanelDef.tab 指到的分頁要有模組宣告。依「類別」命名，不依模組；
   * 好幾個模組可以宣告同一個 id（例：之後的服務紀錄也放「經歷」），名稱、圖示、順序以先載入的為準——用到的分頁自己宣告一份，
   * 別的模組沒載入時才不會缺。世界包的 tabs.defs 可以逐欄覆蓋（改名、改圖示、改順序）
   */
  tabs?: TabDef[]
}

/** 一套世界觀：內建的世界包資料 + 要載入的題材模組與世界觀模組（核心模組一律載入）。 */
export interface WorldDefinition {
  id: string
  name: string
  /** 內建世界包（原始 JSON，經 sanitizeWorldPack 驗證後使用） */
  packs: unknown[]
  /** 附帶的世界包，預設不勾（例：一組現成的人物與開局；ADR 0085） */
  extras?: unknown[]
  modules: GameModule[]
}
