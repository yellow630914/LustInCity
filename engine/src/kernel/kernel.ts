// Kernel：把載入的模組組成一個遊戲。指令匯流排（01 章 §3）、事件的唯一寫入點（§5）、
// tick、prompt 片段、萃取提示與狀態欄都從這裡出入。kernel 本身不認得任何具體的系統。
//
// kernel 自己帶一個內建模組（id「kernel」），負責任何世界觀都需要的機制：
// - 主角的重大決定（01 章 §3.6、ADR 0008）：玩家自己的話（意圖解析）與介面按鈕直接執行；玩家的話有歧義時先問
//   （confirmation_requested，只活一輪：confirmed / declined / confirmation_expired）；answer 指令只開放給介面與意圖解析。
//   正文替主角決定的（萃取送來的）也直接執行，在本輪變化明顯通知（ADR 0068）；系統與導演提出的拒絕。
//   同一個決定只記一次：GameEvent.decision 是那個決定的標題，萃取送來標題相同的（或擁有者說還算數的，ConfirmationDraft.standing）
//   就不再執行，變化清單寫「看起來和剛才那筆相同，沒有再記」，玩家按「補記」才再記一次（record_again）。
//   decision_unrecorded 只有舊存檔才有。
// - 被拒絕的嘗試（01 章 §3.4）：command_rejected 事件，給「本輪狀態變化」面板與除錯。拒絕原因是給人看的文字（ADR 0007）。
// - 撤銷（01 章 §4.4）：undo 指令（只開放給介面），由事件擁有者的 undo 發出反向事件，再記一筆 undone。
//
// 萃取（ADR 0007）：正文寫出來就是結果，萃取的指令只做結構檢查（validate、非合理性的規則），不做合理性檢查（plausibility）、
// 不擲骰；判定類的行動（judged）萃取送來時改用 recordAs 記錄。
//
// 亂數（01 章 §3.5、ADR 0005）也由 kernel 提供（ModuleContext.rng）：由「存檔種子 + 事件序號」決定，只能在判定裡用。
//
// L3 實體（01 章 §3.3、ADR 0009）：模組用 GameModule.entities 登記自己擁有的實體種類（一種只能有一個擁有者），
// kernel 組成 ModuleContext.entities（辨識：id、名字、別名；新建前的結構檢查；entities.ts）。
//
// 事件訂閱與後續指令（01 章 §3.5、§6；ADR 0012）：判定的每一步（一個指令、一個 tick、管線直接寫入的一批事件）結束後，
// 依事件發生的順序執行訂閱（GameModule.subscribe）與後續指令（ctx.dispatch）；它們產生的事件與指令再排進同一個佇列，
// 一代一代往下，超過 SUBSCRIPTION_DEPTH_MAX 代就停（subscription_halted）。重播只套用事件，不執行訂閱。
//
// 地點動作（ADR 0013）：模組登錄的按鈕（GameModule.actions），Kernel.actions 算好顯示條件與灰掉的理由。
//
// 場景模式（01 章 §7、ADR 0014）：模組登錄的模式（GameModule.scenes）；進行中的模式在 GameState.scene，
// 只經由內建的 scene_started / scene_ended 改變（例外：玩家移除了參與者，core.people 的 npc_dismissed）。進入時依來源把關（玩家自主權），玩家隨時可以用 end_scene 結束。
//
// 常駐指令（ADR 0036）：kernel 內建的 answer、undo、end_scene（ALWAYS_COMMANDS）不受場景模式的指令清單限制，
// 也不套用模組的驗證規則（GameModule.validators），所以任何模組都擋不住撤銷、回答確認與結束場景。
//
// 被拒絕＝沒有發生（01 章 §3.4、ADR 0016）：指令的 resolve 進行到一半才被拒絕（萃取的指令擲骰、不能進出場景模式）時，
// 退回它已經造成的一切（狀態、事件與序號、事實、排進佇列的訂閱與後續指令），只留下 command_rejected。
//
// kernel 要用的模組能力（ADR 0017）：地點的定義、人物的名稱由模組以 GameModule.services 提供；kernel 不寫死模組 id 與查詢名稱。
//
// M3 的掛點（ADR 0030）：
// - 世界資料的檢查：GameModule.checkData → Kernel.dataProblems。
// - 貢獻點：GameModule.contributes，ModuleContext.gather 依模組順序收集（唯讀）。kernel 不認得任何一個點。
// - 面板：GameModule.panels，Kernel.panels 算好每個按鈕灰掉的理由（和地點動作同一個試算，INV-26）；狀態欄的群組可以指向面板。
// - 分頁（ADR 0035）：GameModule.tabs 宣告、StatusGroup.tab / PanelDef.tab 指定；世界包的 tabs 改名、改順序、加分頁、改放。
//   Kernel.tabs 給分頁清單，Kernel.status / Kernel.panels 的每一項帶 tab；沒有指定的放 DEFAULT_TAB_ID（內建模組宣告）。
//   世界包共用、模組選載：tabs.assign 牽涉到沒載入的模組的條目略過，不算資料問題（Kernel.dataProblems 的模組目錄）。
// - 萃取記錄引起的後續指令也是記錄：連鎖的起點是萃取時，後續指令略過合理性（只做結構檢查）。
//
// M4 的掛點（ADR 0038）：
// - Kernel.preview：公開的試算（原本私有的 dryRun），地點動作、面板的按鈕、地圖灰掉的理由都用它（INV-26、INV-44、INV-54）。
// - Kernel.mapNodes：地圖的資料，問提供 KernelServices.mapNodes 的模組（core.space），沒有時退回世界包的地點。
//
// 裝置（ADR 0052、kernel/device.ts）：TabDef.layout 'device' 的分頁是一支裝置，TabDef.app 把整個分頁放進去（放不進去時當成沒寫）。
// Kernel.panelIcons（桌面的圖示）、appView（App 的畫面，按鈕灰掉的理由在這裡填）、panelJumps（聯絡人頁的按鈕）、tabOf（放在哪一頁）；
// 桌面、角標、通知由 pipeline/device.ts 組。
//
// 執行前請玩家挑做法（CommandHandler.choose；ADR 0056）：Kernel.choice 給選項，問的流程在 pipeline/choice.ts；沒有挑過的在 runOne 拒絕。
//
// 場景的側欄與自己的畫面（ADR 0051）：SceneModeDef.side 指到一種旁人的聲音（流程在 pipeline/side.ts），SceneModeDef.view 走 sceneView。
// 旁人的聲音與 App 動作（ADR 0052）：GameModule.crowd 登記一批請便宜的 AI 寫的字（Kernel.crowdDef；流程在 pipeline/crowd.ts）；
// CommandHandler.app 是主角在 App 裡的小動作，介面送的和 instant 走同一條路，只多了可以花錢、記一條已知事實（後續指令只能送標了 afterApp 的，
// 沒有發生時丟 AppRefused，由 pipeline/changes.ts 整個退回）。

import type { GameState } from '../core/state'
import { makeRng, rngUnit, seedFromText, type Rng } from '../core/rng'
import { clipText, REASON_MAX } from '../core/text'
import type { ActiveScene, Command, CommandSource, ConfirmationRequest, GameEvent } from '../core/types'
import { MAIN_BRANCH, MINUTES_PER_DAY, NARRATIVE_MODE } from '../core/types'
import type { TaskId } from '../prompts/types'
import { formatDuration, periodIndex } from '../world/calendar'
import type { ModuleList } from '../world/lists'
import { tabAppOf } from '../world/pack'
import type { LocationDef, TabDef, World } from '../world/types'
import { cleanAt, isAccent, type AppAt, type AppButton, type AppCard, type AppComment, type AppJump, type AppView, type ChatLine, type SceneScreen } from './device'
import { entityRegistry } from './entities'
import { contentOf, diff, madeIds, mentions, revert, type Edit } from './revert'
import { savepoint } from './savepoint'
import type {
  ActionDef,
  ActionView,
  AppLeave,
  ChangeLine,
  ChoiceDraft,
  CommandHandler,
  ConfirmationDraft,
  Contribution,
  ContributionFn,
  CrowdDef,
  EntityKind,
  EntityRef,
  EventDef,
  ExtractionGroupId,
  ExtractionHint,
  GameModule,
  MapNode,
  MemoryHook,
  ModuleContext,
  PanelButtonView,
  PanelIcon,
  PanelDef,
  PanelRow,
  PanelRowView,
  PanelSectionView,
  PanelView,
  PromptFragment,
  QueryFn,
  Resolution,
  SceneControl,
  SwitchDef,
  SceneModeDef,
  EventSubscription,
  KernelServices,
  StatusGroup,
  StatusGroupView,
  TabView,
  TickHandler,
  TimeSpan,
  ValidationRule,
} from './types'

export class KernelError extends Error {}

/** 在不能擲骰的地方擲骰（ADR 0005）。萃取的指令擲骰時，kernel 把那個指令改成「沒有記錄」（ADR 0007） */
export class RollError extends KernelError {}

/** App 動作（CommandHandler.app）的後續指令被拒絕（例：錢不夠）：整個動作不算發生。message 是給人看的理由（不含行動名稱） */
export class AppRefused extends KernelError {}

/** 不能進入或結束場景模式（ADR 0014）：message 是給人看的理由。指令的 resolve 裡丟出時，kernel 把那個指令改成被拒絕的一行 */
export class SceneError extends KernelError {}

/** 事件訂閱與後續指令最多連鎖幾代（ADR 0012）：觸發的指令、tick 是第 0 代，對它的事件的反應是第 1 代…… */
export const SUBSCRIPTION_DEPTH_MAX = 4

/** 一般正文的名稱（沒有在任何場景模式裡） */
export const NARRATIVE_LABEL = '一般正文'

/**
 * 預設分頁（ADR 0035）：沒有指定分頁的狀態欄群組與面板放這裡。kernel 的內建模組宣告它（「其他」、排最後）；
 * 世界包的 tabs.defs 可以改名、改順序（例：{ "id": "other", "title": "一般", "order": 0 }）
 */
export const DEFAULT_TAB_ID = 'other'
const DEFAULT_TAB: TabDef = { id: DEFAULT_TAB_ID, title: '其他', icon: 'more', order: 1000 }
/** 分頁沒有寫 order 時 */
const TAB_ORDER = 100

/** 合好的分頁（模組宣告的＋世界包的）：清單、認得的 id、有效的改放（指到認得的分頁的） */
interface TabLayoutResolved {
  tabs: TabView[]
  known: Set<string>
  assign: Record<string, string>
}

/** 面板的角標（PanelDef.badge）：正整數才寫 */
const badgeOf = (n: unknown): { badge?: number } => (typeof n === 'number' && Number.isInteger(n) && n > 0 ? { badge: n } : {})

const isLayout = (v: unknown): v is 'apps' | 'device' => v === 'apps' || v === 'device'

const titleOf = (def: PanelDef, ctx: ModuleContext, subject?: string): string => (typeof def.title === 'function' ? def.title(ctx, subject) : def.title)

const isTabDef = (d: unknown): d is TabDef => {
  const x = d as TabDef | null
  return !!x && typeof x === 'object' && typeof x.id === 'string' && x.id.trim() !== '' && typeof x.title === 'string' && x.title.trim() !== ''
}

/**
 * kernel 內建、永遠要能用的指令（ADR 0036）：回答確認（answer）、撤銷（undo）、結束場景（end_scene）。
 * - 不受場景模式的指令清單限制（INV-27）；
 * - 不套用模組的驗證規則（GameModule.validators：結構規則與合理性規則都不套用，INV-13、INV-27）。
 *   指令自己的檢查照做：來源（sources）、validate（例：撤銷的 undoBlocker 與事件的 canUndo）、只在模式中可用（scenes）。
 *   回答「確認」之後執行的那個指令照樣套用全部驗證（確認時重新驗證，ADR 0008）。
 * 模組可以拿它過濾（例：狀態標籤擋住的行動不列這幾個）。只讀；驗證規則的 appliesTo 列了它們時建立 kernel 就 KernelError
 */
export const ALWAYS_COMMANDS: ReadonlySet<string> = new Set(['answer', 'undo', 'record_again', 'end_scene'])

/** 開關存在 state.modules 的這一格（只存和預設不同的） */
const SWITCHES_KEY = 'core.switches'

/**
 * 現在在做什麼（決定能不能擲骰、送後續指令、進出場景模式）：
 * - judge：判定（指令的 resolve、declined、tick、訂閱、場景的 turn）：都可以
 * - record：萃取記錄的指令的 resolve：不能擲骰（ADR 0007），可以送後續指令
 * - read：驗證、confirm、摘要、prompt、狀態欄、查詢、按鈕的條件：都不行（必須是確定的、沒有副作用）
 */
type Phase = 'judge' | 'record' | 'read'

/** 等著執行的訂閱（事件）與後續指令。gen：產生它的那一代；root：這一串最早是誰引起的（玩家的操作、萃取、系統……） */
type Queued = ({ kind: 'event'; e: GameEvent } | { kind: 'command'; cmd: Command }) & {
  gen: number
  /** 連鎖的起點是哪一種來源 */
  root?: CommandSource
  /** 起點是萃取的記錄（含玩家按補記的）時：那個指令的 id（GameEvent.origin） */
  origin?: string
  /** 起點是玩家自己的決定時：那個指令的 id（GameEvent.startedBy） */
  startedBy?: string
  /** 介面送的 App 動作引起的（Cause.app） */
  app?: true
  /** 後續指令：在正文替主角做的重大決定的 resolve 裡送出的，是那個決定的一部分（ADR 0068） */
  decided?: true
}

/** kernel 操作的對象：狀態 + 世界（Session 就符合） */
export interface Scope {
  state: GameState
  world: World
}

/** 接下來產生的事件記在誰的帳上（GameEvent.causedBy / source） */
export interface Cause {
  commandId?: string
  source?: CommandSource
  /** 玩家手動改資料（介面送的 instant 指令；ADR 0046 §2）：期間產生的事件標 manual */
  manual?: boolean
  /** 介面送的 App 動作（ADR 0052；一定也是 manual）：期間送的後續指令只能是 afterApp 的，事件照樣標 manual */
  app?: true
  /** 主角的重大決定（標題）：期間產生的事件記在 GameEvent.decision */
  decision?: string
}

/** 預設的來源（ADR 0007：萃取可以用所有指令記錄正文的結果；judged 的行動除外，見 sourcesOf） */
const DEFAULT_SOURCES: Record<1 | 2 | 3, CommandSource[]> = {
  1: ['ui', 'intent', 'extraction', 'system', 'director'],
  2: ['intent', 'extraction', 'system', 'director'],
  3: ['intent', 'extraction', 'system', 'director'],
}

/** 正文寫的（萃取的記錄，與它引起的後續），不是玩家自己做的 */
const byStory = (e: GameEvent) => e.source === 'extraction' || !!e.origin

/** 給人看的行動名稱（拒絕原因、確認卡的標題）；遊戲裡沒有的指令是「這個行動」（不出現指令 id，INV-21） */
const labelOf = (def: CommandHandler | undefined) => def?.label || def?.description || '這個行動'

/**
 * 被拒絕的一行：「行動名稱：理由」（ADR 0007、P-12）。真的送出時被拒絕、按下灰掉的按鈕都是這一句（INV-26）。
 * 理由回顯 AI 的原文時由各處截短（echo）；整行再設一個上限，擋漏網的超長理由（BND-6）
 */
const rejection = (def: CommandHandler | undefined, reason: string) => clipText(`${labelOf(def)}：${reason}`, REASON_MAX)

/**
 * 拒絕，而且玩家知道了也沒有差別（ADR 0071）：東西本來就是那樣了（已經在聯絡人裡、已經接受了）、正文寫的時刻對不上時鐘。
 * 不列進「本輪狀態變化」，只留在檢視；給 AI 的判定摘要與覆盤照樣有。
 * 玩家要做的事沒做成、正文寫了而沒記到、還可以補記（data.same）的都不是這一種：照常列出來
 */
export const moot = (reason: string) => ({ ok: false as const, severity: 'reject' as const, reason, data: { moot: true } })
/** 平常不列在變化清單的那一行（上面的 moot）。可以補記的（same）一定列 */
export const isMoot = (e: GameEvent) => e.type === 'command_rejected' && !!e.payload.moot && !e.payload.same

/** 遊戲裡沒有的指令（AI 寫錯或編出來的 type） */
const UNKNOWN_COMMAND = '遊戲裡沒有對應的規則'

/** 正文又提到前幾輪決定過的事：這麼多輪以內，萃取送來同一個決定（標題相同）不再執行（ADR 0068）。模組自己比的（例：前幾輪付過的學費）用同一個數字 */
export const DECISION_RECALL_TURNS = 3

/** 看起來已經記過、沒有再記（ADR 0068）：同一輪的、之前的。模組自己比出來的（ValidationResult.data 的 same）用自己的字 */
const SAME_NOW = '看起來和剛才那筆相同，沒有再記'
const SAME_BEFORE = '看起來是之前就記過的那一筆，沒有再記'

/** 萃取的指令擲骰、判定類的行動由萃取送來時的理由（ADR 0007） */
const JUDGED_BEFORE_NARRATION = '結果要在寫正文之前由遊戲判定，正文寫的結果沒有記錄'

/** 驗證一個指令的結果：通過（可能被夾值、可能是重大決定）或被拒絕（給人看的理由，不含行動名稱；sound：參數看得懂，是後面的檢查沒過） */
type Checked = { ok: true; cmd: Command; major: ConfirmationDraft | null } | { ok: false; cmd: Command; reason: string; data?: Record<string, unknown>; sound: boolean }

/** 玩家自己的操作與話 */
const PLAYER_SOURCES: readonly CommandSource[] = ['ui', 'intent']

export const KERNEL_MODULE_ID = 'kernel'
export const UNDO_PREFIX = 'undo:'

/** 補記的指令 id：AGAIN_PREFIX + 那一行「沒有再記」的事件 id。模組要認得「玩家按補記的那一筆」時看 GameEvent.causedBy */
export const AGAIN_PREFIX = 'again:'
const isAgain = (commandId: string | undefined) => !!commandId?.startsWith(AGAIN_PREFIX)

/** 這個事件是別的指令帶出來的後續（系統替它做的），不是那個指令自己寫的 */
const isFollowUp = (e: GameEvent) => !!(e.origin ?? e.startedBy)

/** 這個事件屬於哪一件事（撤銷用；ADR 0070）：最早引起它的指令的 id。沒有指令的（系統到點做的、管線直接寫的）自己一件 */
const startOf = (e: GameEvent) => e.origin ?? e.startedBy ?? e.causedBy ?? e.id

/** 看得到的一行（本輪變化會列） */
const isShown = (e: GameEvent) => !!e.summary && e.visibility !== 'hidden'

/** kernel 自己的事件裡，撤銷一個決定時要跟著退的：還在等回答的確認卡。其他的是流程紀錄（回答過、被拒絕、撤銷……） */
const KERNEL_REVERTED = new Set(['confirmation_requested'])

/** 這一次不能撤銷；rewind：只能整輪退回（ChangeLine.rewindOnly） */
type NoUndo = { why: string; rewind?: true }

/** 單獨退不了、要整輪退回的理由 */
const useRewind = (why: string): NoUndo => ({ why: `${why}，要退就「回到這一輪之前」`, rewind: true })

/** 撤銷一行要做什麼（ADR 0070）：照擁有者寫的退、把改過的地方改回去（edits），或這一次不行的理由（why） */
type UndoPlan = { also: GameEvent[]; edits?: Edit[] } | NoUndo

export const emptyResolution = (): Resolution => ({ facts: [], events: [], rejected: [], pending: [], hooks: [] })

/**
 * 事件 payload 建立後不可變：凍結，讓「reducer 把 payload 物件直接放進狀態再改它」立刻出錯（INV-12）。
 * 讀檔時也要對讀進來的事件做（BND-4：JSON 讀進來的 payload 沒有凍結）
 */
export function freezePayload(e: GameEvent): GameEvent {
  deepFreeze(e.payload)
  return e
}

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o)
    for (const v of Object.values(o as Record<string, unknown>)) deepFreeze(v)
  }
  return o
}

const sameParams = (a: Record<string, unknown>, b: Record<string, unknown>) => JSON.stringify(a) === JSON.stringify(b)

/** 依 dependencies 排序；缺少依賴或循環依賴時丟出錯誤 */
function sortModules(mods: GameModule[]): GameModule[] {
  const byId = new Map<string, GameModule>()
  for (const m of mods) {
    if (byId.has(m.id)) throw new KernelError(`模組 id 重複：${m.id}`)
    byId.set(m.id, m)
  }
  const out: GameModule[] = []
  const state = new Map<string, 'visiting' | 'done'>()
  const visit = (m: GameModule, path: string[]) => {
    const st = state.get(m.id)
    if (st === 'done') return
    if (st === 'visiting') throw new KernelError(`模組循環依賴：${[...path, m.id].join(' → ')}`)
    state.set(m.id, 'visiting')
    for (const d of m.dependencies ?? []) {
      const dep = byId.get(d)
      if (!dep) throw new KernelError(`模組「${m.id}」依賴「${d}」，但它沒有載入`)
      visit(dep, [...path, m.id])
    }
    state.set(m.id, 'done')
    out.push(m)
  }
  for (const m of mods) visit(m, [])
  return out
}

export class Kernel {
  readonly modules: readonly GameModule[]
  private defs = new Map<string, { module: string; def: EventDef }>()
  private handlers = new Map<string, { module: string; def: CommandHandler }>()
  /** 模組 id → 萃取分組送時放在哪一組（GameModule.extractionGroup） */
  private groupOfModule = new Map<string, ExtractionGroupId>()
  private queries = new Map<string, QueryFn>()
  private validators: ValidationRule[] = []
  private ticks: TickHandler[] = []
  private fragments: (PromptFragment & { mode?: string })[] = []
  /** 記憶掛點（ADR 0010），依載入順序 */
  private memHooks: { moduleId: string; hook: MemoryHook }[] = []
  private hints: ExtractionHint[] = []
  private groups: StatusGroup[] = []
  private kinds = new Map<string, EntityKind>()
  private kindOwner = new Map<string, string>()
  private tickOwner = new Map<TickHandler, string>()
  private subs = new Map<string, { module: string; sub: EventSubscription }[]>()
  private actionDefs: { module: string; def: ActionDef }[] = []
  private modes = new Map<string, { module: string; def: SceneModeDef }>()
  /** 模組提供給 kernel 的能力（ADR 0017）：能力名稱 → 提供的模組與函式 */
  private provided = new Map<keyof KernelServices, { module: string; fn: unknown }>()
  /** 貢獻點（ADR 0030）：點的名稱 → 依模組順序的貢獻 */
  private contribs = new Map<string, { module: string; fn: ContributionFn }[]>()
  /** 面板（ADR 0030），依登記順序 */
  private panelDefs: { module: string; def: PanelDef }[] = []
  /** 「這一局」的開關（M9-core §7），依登記順序 */
  private switchDefs = new Map<string, SwitchDef>()
  /** 玩家可以在世界書畫面編輯的清單（GameModule.lists；ADR 0072），照模組與宣告的順序。怎麼算、怎麼存在 world/lists.ts */
  readonly lists: ModuleList[] = []
  /** 旁人的聲音（ADR 0052） */
  private crowds = new Map<string, { module: string; def: CrowdDef }>()
  /** 分頁（ADR 0035）：模組宣告的，依載入順序；同 id 以先宣告的為準 */
  private tabDefs: TabDef[] = []
  private cause: Cause | null = null
  /** 現在在做什麼（ADR 0005、0012、0014） */
  private phase: Phase = 'read'
  /** 同一個錨（狀態物件 + 下一個事件序號）之下已經擲了幾次；錨一變就歸零 */
  private draws: { state: GameState | null; seq: number; n: number } = { state: null, seq: 0, n: 0 }
  /** 同一個錨之下已經送了幾個後續指令（後續指令的 id 用） */
  private follows: { state: GameState | null; seq: number; n: number } = { state: null, seq: 0, n: 0 }
  /** 等著執行的訂閱與後續指令（ADR 0012） */
  private queue: Queued[] = []
  /** 判定的步驟巢狀了幾層；回到 0 時執行佇列 */
  private units = 0
  /** 目前在第幾代（0：玩家的指令、tick、管線直接寫入） */
  private gen = 0
  /** 目前這一串最早是誰引起的（後續指令遇到重大決定時看它） */
  private chain: CommandSource | undefined
  /** 正在執行的連鎖是萃取的記錄（含玩家按補記的）引起的：那個指令的 id（GameEvent.origin） */
  private origin: string | undefined
  /** 正在執行的連鎖是玩家自己的決定引起的：那個指令的 id（GameEvent.startedBy） */
  private startedBy: string | undefined
  /**
   * 目前這條時間線在某個序號（含）那一刻的狀態，從快照重播出來（由 createSession 給；pipeline/timeline.ts 的 stateAt）。
   * 撤銷一個決定時，靠它算出那個決定改了哪裡
   */
  past: ((seq: number) => GameState) | undefined
  /** 這一輪的事件與撤銷的算法，同一個狀態只算一次（本輪變化每次重畫都要問每一行能不能撤） */
  private undoMemo: { state: GameState; last: GameEvent | undefined; events: GameEvent[]; undone: Set<string>; plans: Map<string, UndoPlan> } | undefined
  /** 現在執行的是哪個模組的程式（後續指令的 by） */
  private actor: string | undefined

  constructor(modules: GameModule[]) {
    this.modules = sortModules([this.builtin(), ...modules])
    for (const m of this.modules) {
      for (const [type, d] of Object.entries(m.events ?? {})) {
        const prev = this.defs.get(type)
        if (prev) throw new KernelError(`事件「${type}」同時屬於「${prev.module}」與「${m.id}」`)
        this.defs.set(type, { module: m.id, def: typeof d === 'function' ? { reduce: d } : d })
      }
      for (const def of m.commands ?? []) {
        const prev = this.handlers.get(def.type)
        if (prev) throw new KernelError(`指令「${def.type}」同時屬於「${prev.module}」與「${m.id}」`)
        // 玩家的話放在參數裡（ADR 0044 §2）：要是參數的鍵，指令要開放給介面
        if (def.input !== undefined) {
          if (typeof def.input !== 'string' || !Object.hasOwn(def.params ?? {}, def.input)) throw new KernelError(`指令「${def.type}」的 input「${String(def.input)}」不是它的參數`)
          if (!this.sourcesOf(def).includes('ui')) throw new KernelError(`指令「${def.type}」的 input「${def.input}」：指令不開放給介面`)
        }
        // 立刻生效的指令：玩家直接改資料（instant；ADR 0046）、主角在 App 裡的小動作（app；ADR 0052）——
        // 沒有擲骰、確認、玩家說的話、限定的場景
        const now = def.instant ? 'instant' : def.app ? 'app' : null
        if (now) {
          if (!this.sourcesOf(def).includes('ui')) throw new KernelError(`指令「${def.type}」立刻生效（${now}），要開放給介面`)
          const clash = [...(def.instant && def.app ? ['app'] : []), ...(['judged', 'confirm', 'choose', 'input', 'scenes'] as const).filter((k) => def[k])]
          if (clash.length) throw new KernelError(`指令「${def.type}」立刻生效（${now}），不能同時有 ${clash.join('、')}`)
        }
        if (def.choose && !PLAYER_SOURCES.some((x) => this.sourcesOf(def).includes(x))) throw new KernelError(`指令「${def.type}」的 choose：指令不開放給介面，也不開放給意圖解析`)
        this.handlers.set(def.type, { module: m.id, def })
      }
      for (const [name, fn] of Object.entries(m.queries ?? {})) this.queries.set(`${m.id}.${name}`, fn)
      for (const r of m.validators ?? []) {
        // kernel 內建的常駐指令不套用驗證規則（ADR 0036）：指名它們的規則不會生效，是寫錯程式
        const always = (r.appliesTo ?? []).filter((t) => ALWAYS_COMMANDS.has(t))
        if (always.length) throw new KernelError(`驗證規則「${r.id}」（${m.id}）不能用在 kernel 內建的指令：${always.join('、')}`)
        this.validators.push(r)
      }
      for (const t of m.ticks ?? []) {
        this.ticks.push(t)
        this.tickOwner.set(t, m.id)
      }
      this.fragments.push(...(m.prompt ?? []))
      for (const hook of m.memory ?? []) {
        if (this.memHooks.some((h) => h.moduleId === m.id && h.hook.id === hook.id)) throw new KernelError(`記憶掛點「${m.id}.${hook.id}」重複`)
        this.memHooks.push({ moduleId: m.id, hook })
      }
      for (const sub of m.subscribe ?? []) for (const type of sub.events) this.subs.set(type, [...(this.subs.get(type) ?? []), { module: m.id, sub }])
      for (const def of m.actions ?? []) {
        const prev = this.actionDefs.find((a) => a.def.id === def.id)
        if (prev) throw new KernelError(`動作「${def.id}」同時屬於「${prev.module}」與「${m.id}」`)
        this.actionDefs.push({ module: m.id, def })
      }
      for (const def of m.scenes ?? []) {
        if (def.id === NARRATIVE_MODE) throw new KernelError(`場景模式「${NARRATIVE_MODE}」保留給一般正文`)
        const prev = this.modes.get(def.id)
        if (prev) throw new KernelError(`場景模式「${def.id}」同時屬於「${prev.module}」與「${m.id}」`)
        this.modes.set(def.id, { module: m.id, def })
        // 模式的 prompt 片段只在模式中注入
        this.fragments.push(...(def.prompt ?? []).map((f) => ({ ...f, mode: def.id })))
      }
      for (const [name, fn] of Object.entries(m.services ?? {}) as [keyof KernelServices, unknown][]) {
        if (typeof fn !== 'function') continue
        const prev = this.provided.get(name)
        if (prev) throw new KernelError(`能力「${name}」同時由「${prev.module}」與「${m.id}」提供`)
        this.provided.set(name, { module: m.id, fn })
      }
      for (const [point, fn] of Object.entries(m.contributes ?? {})) {
        if (typeof fn !== 'function') throw new KernelError(`模組「${m.id}」的貢獻點「${point}」不是函式`)
        this.contribs.set(point, [...(this.contribs.get(point) ?? []), { module: m.id, fn }])
      }
      for (const def of m.panels ?? []) {
        const prev = this.panelDefs.find((p) => p.def.id === def.id)
        if (prev) throw new KernelError(`面板「${def.id}」同時屬於「${prev.module}」與「${m.id}」`)
        this.panelDefs.push({ module: m.id, def })
      }
      for (const def of m.switches ?? []) {
        if (this.switchDefs.has(def.id)) throw new KernelError(`開關「${def.id}」重複（${m.id}）`)
        this.switchDefs.set(def.id, def)
      }
      for (const def of m.lists ?? []) {
        if (this.lists.some((l) => l.id === def.id)) throw new KernelError(`清單「${def.id}」重複（${m.id}）`)
        if (!def.path.length || def.path.filter((k) => k === '*').length > 1) throw new KernelError(`清單「${def.id}」（${m.id}）的 path 要有位置，而且最多一個 '*'`)
        this.lists.push({ ...def, module: m.id })
      }
      for (const def of m.crowd ?? []) {
        const prev = this.crowds.get(def.id)
        if (prev) throw new KernelError(`旁人的聲音「${def.id}」同時屬於「${prev.module}」與「${m.id}」`)
        this.crowds.set(def.id, { module: m.id, def })
        // 存回只能用自己模組的指令：立刻生效、不列給 AI
        const save = def.save === undefined ? undefined : m.commands?.find((c) => c.type === def.save)
        if (def.save !== undefined && !(save && (save.instant || save.app) && save.unlisted === true))
          throw new KernelError(`旁人的聲音「${def.id}」的 save「${def.save}」要是自己模組的、立刻生效（instant 或 app）、不列給 AI（unlisted）的指令`)
      }
      for (const def of m.tabs ?? []) {
        if (!isTabDef(def)) throw new KernelError(`模組「${m.id}」宣告的分頁要有 id 與名稱`)
        if (def.app !== undefined && !tabAppOf(def.app)) throw new KernelError(`模組「${m.id}」的分頁「${def.id}」要寫放進哪支裝置（app.on）`)
        if (!this.tabDefs.some((t) => t.id === def.id)) this.tabDefs.push({ ...def })
      }
      this.hints.push(...(m.extraction ?? []).map((h) => ({ ...h, group: h.group ?? m.extractionGroup ?? 'story' })))
      if (m.extractionGroup) this.groupOfModule.set(m.id, m.extractionGroup)
      this.groups.push(...(m.status ?? []))
      for (const k of m.entities ?? []) {
        const prev = this.kindOwner.get(k.kind)
        if (prev) throw new KernelError(`實體種類「${k.kind}」同時屬於「${prev}」與「${m.id}」`)
        this.kindOwner.set(k.kind, m.id)
        this.kinds.set(k.kind, k)
      }
    }
    this.fragments.sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
    this.groups.sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
    this.actionDefs.sort((a, b) => (a.def.order ?? 100) - (b.def.order ?? 100))
    // 按鈕只能送介面能送的指令（L1、sources 含 ui）
    for (const { module, def } of this.actionDefs) {
      const h = this.command(def.command)
      if (!h) throw new KernelError(`動作「${def.id}」（${module}）送的指令「${def.command}」沒有載入`)
      if (!this.sourcesOf(h).includes('ui')) throw new KernelError(`動作「${def.id}」（${module}）送的指令「${def.command}」不開放給介面`)
    }
    // 場景模式的側欄（ADR 0051）：屬於那一版正文，不另外存回
    for (const { module, def } of this.modes.values()) {
      if (def.side === undefined) continue
      const c = this.crowds.get(def.side)?.def
      if (!c || c.save !== undefined) throw new KernelError(`場景模式「${def.id}」（${module}）的 side「${def.side}」${c ? '不能有 save' : '沒有載入'}`)
    }
    // 狀態欄的群組打開的面板要存在、而且是遊戲的面板（ADR 0030）
    for (const g of this.groups) {
      if (g.panel === undefined) continue
      const p = this.panelDefs.find((x) => x.def.id === g.panel)
      if (!p) throw new KernelError(`狀態欄「${g.id}」打開的面板「${g.panel}」沒有載入`)
      if ((p.def.scope ?? 'game') !== 'game') throw new KernelError(`狀態欄「${g.id}」打開的面板「${g.panel}」不是遊戲的面板`)
    }
    // 群組與面板指定的分頁要有模組宣告（ADR 0035）
    const declared = new Set(this.tabDefs.map((t) => t.id))
    for (const g of this.groups) {
      if (g.tab !== undefined && !declared.has(g.tab)) throw new KernelError(`狀態欄「${g.id}」的分頁「${g.tab}」沒有模組宣告（GameModule.tabs）`)
    }
    for (const { module, def } of this.panelDefs) {
      if (def.tab !== undefined && !declared.has(def.tab)) throw new KernelError(`面板「${def.id}」（${module}）的分頁「${def.tab}」沒有模組宣告（GameModule.tabs）`)
    }
  }

  has(moduleId: string): boolean {
    return this.modules.some((m) => m.id === moduleId)
  }

  /** 補上缺少的狀態欄位與模組狀態（新局，或讀到加了新欄位、新模組之前的存檔） */
  ensureState(state: GameState, world: World): void {
    state.modules ??= {}
    state.pending ??= []
    state.branchId ??= MAIN_BRANCH
    // 沒有種子的舊存檔：由存檔內容推導，同一個存檔每次讀進來都一樣（ADR 0005）
    state.seed ??= seedFromText(JSON.stringify([state.protagonist?.name, state.protagonist?.description, state.nextSeq, state.time, state.turn]))
    for (const m of this.modules) {
      if (m.initState && !(m.id in state.modules)) state.modules[m.id] = m.initState(world, state)
    }
  }

  // ---- 事件 ----

  eventDef(type: string): EventDef | undefined {
    return this.defs.get(type)?.def
  }

  /** 套用一個事件：記進日誌，交給擁有者的 reducer；沒有擁有者的事件只記錄 */
  apply(state: GameState, e: GameEvent): void {
    deepFreeze(e.payload)
    state.events.push(e)
    this.defs.get(e.type)?.def.reduce(state, e)
  }

  /**
   * 產生一個事件並套用。summary 與 visibility 由擁有者的定義在套用後算好存進事件；
   * causedBy / source 取自目前的 cause（指令執行中、萃取寫入中、撤銷中）。
   * restates：照玩家改過的再寫一次（GameEvent.restates）；不執行訂閱。
   */
  emit(s: Scope, type: string, payload: Record<string, unknown> = {}, meta: { turn?: number; restates?: string } = {}): GameEvent {
    const st = s.state
    const e: GameEvent = { id: `ev${st.nextSeq}`, seq: st.nextSeq, turn: meta.turn ?? st.turn, type, payload, at: st.time, branchId: st.branchId ?? MAIN_BRANCH }
    if (this.cause?.commandId) e.causedBy = this.cause.commandId
    if (this.cause?.source) e.source = this.cause.source
    if (this.cause?.manual) e.manual = true
    if (this.cause?.app) e.app = true
    if (meta.restates) e.restates = meta.restates
    if (this.origin) e.origin = this.origin
    else if (this.startedBy) e.startedBy = this.startedBy
    if (this.cause?.decision) e.decision = this.cause.decision
    st.nextSeq += 1
    this.apply(st, e)
    const def = this.defs.get(type)?.def
    if (def) {
      const summary = this.scoped('read', () => def.summary?.(e, this.ctx(s)))
      if (summary) e.summary = summary
      if (typeof def.hidden === 'function' ? def.hidden(e) : def.hidden) e.visibility = 'hidden'
    }
    // 有人訂閱：排進佇列（ADR 0012）。不在任何判定步驟裡（管線直接寫入）時立刻執行
    if (this.subs.has(type) && !e.restates) {
      this.enqueue({ kind: 'event', e }, e.source, e.causedBy ?? e.id)
      if (this.units === 0) this.drain(this.ctx(s), emptyResolution())
    }
    return e
  }

  /** 在某個 phase 之下執行 fn（巢狀時結束後還原） */
  private scoped<T>(phase: Phase, fn: () => T): T {
    const prev = this.phase
    this.phase = phase
    try {
      return fn()
    } finally {
      this.phase = prev
    }
  }

  /**
   * 判定的一個步驟（ADR 0012）：fn 執行期間產生的事件與後續指令先排隊，最外層的步驟結束後依序執行訂閱與後續指令，
   * 結果（事實、鉤子、被拒絕的、確認請求）寫進 out。fn 丟出錯誤時佇列清空（那一輪會整個還原）。
   * 管線直接寫入事件、又要收到訂閱寫的事實時用它包起來（例：環境時間、萃取的人物與事實）。
   */
  judge<T>(ctx: ModuleContext, out: Resolution, fn: () => T): T {
    this.units += 1
    let ok = false
    try {
      const r = fn()
      ok = true
      return r
    } finally {
      this.units -= 1
      if (this.units === 0) {
        if (ok) this.drain(ctx, out)
        else this.queue = []
      }
    }
  }

  /** 執行佇列：每一個事件交給訂閱它的模組（依模組順序），每一個後續指令走指令匯流排；新產生的排在後面 */
  private drain(ctx: ModuleContext, out: Resolution): void {
    this.units += 1
    try {
      while (this.queue.length) {
        const item = this.queue.shift()!
        const gen = item.gen + 1
        if (item.kind === 'command') {
          if (gen > SUBSCRIPTION_DEPTH_MAX) this.halt(ctx, { command: item.cmd.type, by: item.cmd.by, gen })
          else this.inChain(gen, item, item.cmd.by, () => (item.app ? this.runAfterApp(ctx, item.cmd) : this.runOne(ctx, item.cmd, out, null, { decided: item.decided })))
          continue
        }
        for (const { module, sub } of this.subs.get(item.e.type) ?? []) {
          if (gen > SUBSCRIPTION_DEPTH_MAX) {
            this.halt(ctx, { subscription: sub.id, module, event: item.e.id, type: item.e.type, gen })
            continue
          }
          // 訂閱產生的事件：引擎判定（system），causedBy 沿用觸發的事件（撤銷產生的反應也跟著不顯示）；
          // 玩家手動修改引起的也屬於每個分支（manual；ADR 0046 §2）
          this.inChain(gen, item, module, () =>
            this.withCause({ commandId: item.e.causedBy ?? item.e.id, source: 'system', ...(item.e.manual ? { manual: true } : {}), ...(item.app ? { app: true as const } : {}) }, () => this.scoped('judge', () => sub.run(ctx, item.e, out))),
          )
        }
      }
    } catch (err) {
      this.queue = []
      throw err
    } finally {
      this.units -= 1
    }
  }

  /**
   * App 動作的後續指令（ADR 0052）：沒有發生（錢不夠）時丟 AppRefused，整個動作退回；它寫的事實與鉤子不要——
   * 這不是主角在正文裡的行動，正文要知道的由模組自己留著
   */
  private runAfterApp(ctx: ModuleContext, cmd: Command): void {
    const out = emptyResolution()
    this.runOne(ctx, cmd, out, null, { afterApp: true })
    if (!out.rejected.length) return
    const head = `${labelOf(this.command(cmd.type))}：`
    const why = out.rejected[0]!
    throw new AppRefused(why.startsWith(head) ? why.slice(head.length) : why)
  }

  private inChain(gen: number, from: Pick<Queued, 'root' | 'origin' | 'startedBy'>, actor: string | undefined, fn: () => void): void {
    const prev = { gen: this.gen, chain: this.chain, origin: this.origin, startedBy: this.startedBy, actor: this.actor }
    this.gen = gen
    this.chain = from.root
    this.origin = from.origin
    this.startedBy = from.startedBy
    this.actor = actor
    try {
      fn()
    } finally {
      this.gen = prev.gen
      this.chain = prev.chain
      this.origin = prev.origin
      this.startedBy = prev.startedBy
      this.actor = prev.actor
    }
  }

  /** 連鎖太深：不執行，記一筆隱藏的事件（除錯用，不進本輪變化） */
  private halt(ctx: ModuleContext, info: Record<string, unknown>): void {
    this.withCause({ source: 'system' }, () => ctx.emit('subscription_halted', info))
  }

  private withActor<T>(actor: string | undefined, fn: () => T): T {
    const prev = this.actor
    this.actor = actor
    try {
      return fn()
    } finally {
      this.actor = prev
    }
  }

  /**
   * 擲一次：[0, 1)。值由（存檔種子, 下一個事件的序號, 這個序號之前已經擲了幾次）決定（ADR 0005）。
   * 下一個事件的序號整個存檔唯一，所以重新判定會擲出新的值；重播不經過這裡。
   */
  private draw(s: Scope): number {
    if (this.phase !== 'judge') throw new RollError('亂數只能在判定裡使用：指令的 resolve、拒絕確認的後果（declined）、tick 的 run、事件訂閱、場景模式的 turn；萃取記錄的指令不能擲骰')
    const st = s.state
    const d = this.draws
    if (d.state !== st || d.seq !== st.nextSeq) this.draws = { state: st, seq: st.nextSeq, n: 0 }
    return rngUnit(st.seed, st.nextSeq, this.draws.n++)
  }

  /** 在 cause 之下執行 fn：期間產生的事件都記在它的帳上（巢狀時結束後還原） */
  withCause<T>(cause: Cause, fn: () => T): T {
    const prev = this.cause
    this.cause = cause
    try {
      return fn()
    } finally {
      this.cause = prev
    }
  }

  /** 從事件日誌重建狀態（事件溯源）：base 是開局時的狀態 */
  replay(base: GameState, events: GameEvent[]): GameState {
    const s = structuredClone(base)
    s.events = []
    for (const e of events) this.apply(s, e)
    s.nextSeq = (events.at(-1)?.seq ?? 0) + 1
    return s
  }

  ctx(s: Scope): ModuleContext {
    const k = this
    const rng: Rng = makeRng(() => k.draw(s))
    // 實體的名單只讀狀態，不能擲骰
    const entities = entityRegistry(this.kinds, (kind): EntityRef[] => k.scoped('read', () => kind.list(k.ctx(s))))
    const scene: SceneControl = {
      get current() {
        return s.state.scene ?? null
      },
      def: (mode) => k.modes.get(mode)?.def,
      blocked: (mode, source) => k.sceneBlocked(s.state, mode, source ?? k.cause?.source),
      commandBlocked: (type, source) => {
        const h = k.handlers.get(type)
        return h ? k.sceneBlock(h.def, source ?? k.cause?.source ?? 'intent', s.state.scene ?? undefined) : '遊戲裡沒有對應的規則'
      },
      enter: (mode, opts) => k.enterScene(s, mode, opts?.participants ?? []),
      exit: (reason) => k.exitScene(s, reason),
    }
    return {
      rng,
      entities,
      scene,
      dispatch: (type, params) => k.dispatch(s, type, params ?? {}),
      get state() {
        return s.state
      },
      world: s.world,
      emit: (type, payload) => k.emit(s, type, payload ?? {}),
      slice: <T>(id: string) => s.state.modules?.[id] as T | undefined,
      query: <T>(name: string, ...args: unknown[]) => {
        const fn = k.queries.get(name)
        // 查詢只讀狀態，不能擲骰
        return fn ? (k.scoped('read', () => fn(k.ctx(s), ...args)) as T) : undefined
      },
      has: (id) => k.has(id),
      gather: <T>(point: string, ...args: unknown[]) => k.gather<T>(s, point, args),
      isOn: (id) => k.isOn(s.state, id),
    }
  }

  // ---- 開關（M9-core §7） ----

  private isOn(state: GameState, id: string): boolean {
    const def = this.switchDefs.get(id)
    if (!def) return false
    return (state.modules[SWITCHES_KEY] as Record<string, boolean> | undefined)?.[id] ?? def.default
  }

  /** 所有開關與現在的值（介面的「這一局」） */
  switches(state: GameState): { id: string; label: string; hint?: string; on: boolean }[] {
    return [...this.switchDefs.values()].map((d) => ({ id: d.id, label: d.label, ...(d.hint ? { hint: d.hint } : {}), on: this.isOn(state, d.id) }))
  }

  /**
   * 收集一個貢獻點（ModuleContext.gather，ADR 0030）：依模組順序，丟掉 null / undefined；在唯讀範圍執行，
   * 結束後回到原本的 phase。貢獻丟出的錯誤照樣往外丟（寫錯程式）
   */
  private gather<T>(s: Scope, point: string, args: unknown[]): Contribution<T>[] {
    const list = this.contribs.get(point)
    if (!list?.length) return []
    return this.scoped('read', () => {
      const out: Contribution<T>[] = []
      for (const { module, fn } of list) {
        const value = fn(this.ctx(s), ...args)
        if (value !== null && value !== undefined) out.push({ module, value: value as T })
      }
      return out
    })
  }

  // ---- 指令 ----

  command(type: string): CommandHandler | undefined {
    return this.handlers.get(type)?.def
  }

  sourcesOf(def: CommandHandler): CommandSource[] {
    if (def.sources) return def.sources
    const base = DEFAULT_SOURCES[def.tier]
    // 判定類的行動：結果要在寫正文之前決定，萃取不能用（萃取送來時改用 recordAs）
    return def.judged ? base.filter((x) => x !== 'extraction') : base
  }

  /** 萃取分組送時（ADR 0069），這個指令由哪一組記；不認得的指令是 undefined（交給匯流排拒絕） */
  extractionGroupOf(type: string): ExtractionGroupId | undefined {
    const h = this.handlers.get(type)
    return h && (h.def.group ?? this.groupOfModule.get(h.module) ?? 'story')
  }

  /**
   * 某個來源可以用的指令清單（給意圖解析器、萃取器的說明）；unlisted 的不列出。
   * scene：進行中的場景模式（ADR 0014）——只在模式中可用的指令、模式限制的指令照它篩選。
   * group：萃取分組送時只列這一組的（ADR 0069）。
   * brief：簡表，一個指令一行「指令：名稱（參數的名稱）」；另有說明、平常不列的也在內，照正文同步的時空除外（覆盤用，ADR 0069）
   */
  describe(source: CommandSource, opts: { exclude?: string[]; scene?: ActiveScene | null; group?: ExtractionGroupId; brief?: boolean } = {}): string {
    return [...this.handlers.values()]
      .map((h) => h.def)
      .filter(
        (d) =>
          (opts.brief ? !d.sync : !(Array.isArray(d.unlisted) ? d.unlisted.includes(source) : d.unlisted)) &&
          !opts.exclude?.includes(d.type) &&
          this.sourcesOf(d).includes(source) &&
          !this.sceneBlock(d, source, opts.scene ?? undefined) &&
          (!opts.group || this.extractionGroupOf(d.type) === opts.group),
      )
      .map((d) => {
        if (opts.brief) return `- ${d.type}：${labelOf(d)}${Object.keys(d.params).length ? `（${Object.keys(d.params).join('、')}）` : ''}`
        const ps = Object.entries(d.params)
          .map(([k, v]) => `${k}: ${v}`)
          .join('；')
        return `- ${d.type}：${d.description}${ps ? `（參數 ${ps}）` : ''}`
      })
      .join('\n')
  }

  /**
   * 執行一批指令：來源檢查 → 場景模式的限制 → 結構檢查（validate、結構規則）→ 合理性檢查（寫正文之前的來源才做）→ 重大決定 → resolve。
   * 主角的重大決定（confirm、ask_player）：介面、玩家自己的話與正文（萃取）寫的直接執行；玩家的話有歧義時先問；系統與導演提出的拒絕；
   * 後續指令裡的：正文替主角做的決定在自己的 resolve 裡送的，跟著成立（ADR 0068）；玩家的操作引起的先問；
   * 萃取的記錄引起的，草稿標了 card 才問（ADR 0063）；其他拒絕。
   * 每一個指令是判定的一個步驟：判定完之後執行它引起的訂閱與後續指令（ADR 0012）。
   */
  resolve(ctx: ModuleContext, cmds: Command[], out: Resolution = emptyResolution()): Resolution {
    const before = ctx.state.events.length
    this.run(ctx, cmds, out, null)
    out.events.push(...ctx.state.events.slice(before).filter((e) => !out.events.includes(e)))
    return out
  }

  /** confirmed：玩家回答「確認」的那一個指令，與回答的來源（只有 answer 指令會傳） */
  private run(ctx: ModuleContext, cmds: Command[], out: Resolution, confirmed: { cmd: Command; source: CommandSource } | null): void {
    for (const incoming of cmds) this.judge(ctx, out, () => this.runOne(ctx, incoming, out, confirmed))
  }

  /**
   * afterApp：App 動作的後續指令（玩家按下按鈕就是決定，不再問；事件標 manual）。
   * decided：正文替主角做的決定的一部分（Queued.decided），不再問
   */
  private runOne(ctx: ModuleContext, incoming: Command, out: Resolution, confirmed: { cmd: Command; source: CommandSource } | null, { afterApp = false, decided = false }: { afterApp?: boolean; decided?: boolean } = {}): void {
    let raw = incoming
    let def = this.command(raw.type)
    if (!def) {
      this.reject(ctx, raw, rejection(undefined, UNKNOWN_COMMAND), out)
      return
    }
    // 萃取送來判定類的行動（例：move）：改用它的記錄方式（例：arrive）
    if (raw.source === 'extraction' && !this.sourcesOf(def).includes('extraction') && def.recordAs) {
      const rec = def.recordAs(raw)
      const recDef = rec ? this.command(rec.type) : undefined
      if (rec && recDef) {
        raw = { ...rec, id: raw.id, source: raw.source, tier: recDef.tier }
        def = recDef
      }
    }
    if (!this.sourcesOf(def).includes(raw.source)) {
      this.reject(ctx, raw, this.sourceText(def, raw.source), out)
      return
    }
    const d = def
    // 場景模式：只在模式中可用的指令、模式限制的指令（ADR 0014）
    const sceneWhy = this.sceneBlock(d, raw.source, ctx.state.scene)
    if (sceneWhy) {
      this.reject(ctx, raw, rejection(d, sceneWhy), out)
      return
    }
    const isConfirmed = confirmed?.cmd === incoming
    // 萃取：記錄正文已經寫出的結果，只做結構檢查、不擲骰（ADR 0007）
    const recording = raw.source === 'extraction'
    // 萃取記錄引起的後續指令也是記錄（ADR 0030）：連鎖的起點是萃取時略過合理性；擲骰、重大決定照後續指令的規則
    const relaxed = recording || (raw.parentCommandId !== undefined && this.chain === 'extraction')
    const checked = this.check(ctx, d, raw, relaxed)
    if (!checked.ok) {
      // 玩家要做、判定沒有發生的重大決定：記下是哪一個，正文寫成做了也不記（refusal）
      const title = checked.sound && raw.source === 'intent' && d.confirm ? this.scoped('read', () => d.confirm!(ctx, checked.cmd))?.title : undefined
      this.reject(ctx, checked.cmd, rejection(d, checked.reason), out, title ? { ...checked.data, decision: title } : checked.data)
      return
    }
    const cmd = checked.cmd
    // 要玩家挑做法的指令，玩家沒有挑就不執行（INV-116）：管線問的時候還不用問、執行時變成要問了也一樣
    if (d.choose && !isConfirmed && !raw.chosen && PLAYER_SOURCES.includes(raw.source) && this.scoped('read', () => d.choose!(ctx, cmd))) {
      this.reject(ctx, cmd, rejection(d, '還沒有挑要怎麼做'), out)
      return
    }
    let major = checked.major
    let decision: string | undefined
    if (!isConfirmed && d.confirm) {
      const draft = this.scoped('read', () => d.confirm!(ctx, cmd))
      if (draft) major = draft
      decision = draft?.title
    }
    // 正文替主角決定的（ADR 0068）：照記，同一個決定只記一次；玩家說過不要、還在等玩家回答、判定沒有發生的不記
    const told = !!major && !isConfirmed && (recording || decided)
    if (told && recording) {
      const no = raw.again ? null : this.refusal(ctx, cmd, major!)
      if (no) return this.reject(ctx, cmd, `${major!.title}：${no.why}`, out, no.same ? { same: true } : undefined)
      decision ??= major!.title
    }
    if (major && !isConfirmed && !afterApp && !told) {
      // 玩家自主權（ADR 0008）。
      // 後續指令（ADR 0012）：玩家自己的操作或話引起的，先問玩家；萃取的記錄引起的，標了 card 才問（ADR 0063），
      // 而且這幾輪決定過的不再問；其他（tick、導演引起的）拒絕
      if (cmd.parentCommandId !== undefined) {
        const card = this.chain === 'extraction' && !!major.card
        // 已經在問的不多記一行（request 不重複出卡）
        const no = card && !ctx.state.pending.some((p) => p.title === major!.title) ? this.refusal(ctx, cmd, major) : null
        // 決定過的不再問，也不用補記
        if (no) this.reject(ctx, cmd, `${major.title}：${no.why}`, out, no.same ? { same: true, command: null } : undefined)
        else if (card || this.chain === 'ui' || this.chain === 'intent') this.request(ctx, cmd, major, out)
        else this.reject(ctx, cmd, `${major.title}：主角的重大決定要等玩家開口`, out)
        return
      }
      if (cmd.source === 'intent' && (cmd.ask || major.always)) {
        this.request(ctx, cmd, major, out)
        return
      }
      if (cmd.source !== 'ui' && cmd.source !== 'intent') {
        this.reject(ctx, cmd, `${major.title}：主角的重大決定要等玩家開口`, out)
        return
      }
      // 玩家自己的話（或介面按鈕）就是確認：之前問過同一件事的請求一起結束
      const asked = ctx.state.pending.find((p) => p.command.type === cmd.type && sameParams(p.command.params, cmd.params))
      if (asked) this.withCause({ commandId: cmd.id, source: cmd.source }, () => ctx.emit('confirmed', { requestId: asked.id, title: asked.title }))
    }
    const source = isConfirmed ? confirmed!.source : cmd.source
    // 介面送的、立刻生效的指令：改資料（instant）、App 動作（app）與它的後續
    const app = afterApp || (!!d.app && source === 'ui')
    const manual = app || (!!d.instant && source === 'ui')
    // resolve 進行到一半才被拒絕時退回這個指令已經造成的一切（ADR 0016）
    const restore = this.savepoint(ctx, out)
    const [first, said] = [ctx.state.events.length, out.facts.length]
    try {
      this.withActor(this.handlers.get(d.type)?.module, () =>
        this.withCause({ commandId: cmd.id, source, ...(manual ? { manual: true } : {}), ...(app ? { app: true as const } : {}), ...(decision && (told || source === 'ui' || source === 'intent') ? { decision } : {}) }, () =>
          // App 動作不能擲骰（結果每個分支都有，不能靠重來換）
          this.scoped(recording || app ? 'record' : 'judge', () => d.resolve(ctx, cmd, out)),
        ),
      )
      // 和摘要不同的句子記在它寫的第一個（看得到的優先）事件上：撤銷時才知道紀要要拿掉哪幾句（ADR 0070）
      const own = ctx.state.events.slice(first)
      const facts = out.facts.slice(said).filter((f) => !own.some((e) => e.summary === f))
      const at = own.find(isShown) ?? own[0]
      if (at && facts.length) at.facts = facts
    } catch (err) {
      const why =
        // 不能進入或結束場景模式（例：要玩家開口的模式由系統提出）：這個指令被拒絕
        err instanceof SceneError
          ? err.message
          : // 萃取的指令擲骰：結果要在寫正文之前判定，正文寫的結果不記錄（模組應該把這個行動標成 judged）
            recording && err instanceof RollError
            ? JUDGED_BEFORE_NARRATION
            : null
      if (why === null) throw err
      restore()
      this.reject(ctx, cmd, rejection(d, why), out)
    }
  }

  /**
   * 驗證一個指令（ADR 0007）：結構檢查（validate）→ 合理性（plausibility，萃取略過）→ 驗證規則（萃取略過合理性規則；
   * kernel 內建的常駐指令一條都不套用，ADR 0036）。
   * recording：萃取的指令、萃取記錄引起的後續指令（ADR 0030）——略過合理性。
   * clamp 改用夾好的指令往下驗；ask_player 記成重大決定；reject 停下。只讀，不能擲骰。
   * 真的送出（runOne）與按鈕的試算（dryRun）共用，所以灰掉的理由和送出時被拒絕的理由一定相同（INV-26）
   */
  private check(ctx: ModuleContext, d: CommandHandler, raw: Command, recording: boolean): Checked {
    let cmd = raw
    let major: ConfirmationDraft | null = null
    const structure = d.validate ? 1 : 0
    const checks = [
      ...(d.validate ? [(c: Command) => d.validate!(ctx, c)] : []),
      ...(!recording && d.plausibility ? [(c: Command) => d.plausibility!(ctx, c)] : []),
      ...this.rulesFor(raw.type)
        .filter((r) => !(recording && r.plausibility))
        .map((r) => (c: Command) => r.check(ctx, c)),
    ]
    for (const [i, check] of checks.entries()) {
      // 驗證必須是確定的：不能擲骰
      const r = this.scoped('read', () => check(cmd))
      if (r.ok) continue
      if (r.severity === 'clamp' && r.fixed) {
        cmd = r.fixed
        continue
      }
      if (r.severity === 'ask_player') {
        major ??= { title: labelOf(d), summary: r.reason }
        continue
      }
      return { ok: false, cmd, reason: r.reason, sound: i >= structure, ...(r.data ? { data: r.data } : {}) }
    }
    return { ok: true, cmd, major }
  }

  /**
   * 一個指令開始 resolve 之前的還原點（ADR 0016）。還原的範圍：狀態（含事件日誌、序號、待確認請求、場景模式、模組狀態）、
   * 這一批的結果（事實、被拒絕的、確認請求、鉤子）、排進佇列的訂閱與後續指令、擲骰與後續指令的計數
   */
  private savepoint(ctx: ModuleContext, out: Resolution): () => void {
    const state = savepoint(ctx.state)
    const lengths = (['facts', 'events', 'rejected', 'pending', 'hooks'] as const).map((k) => [k, out[k].length] as const)
    const queued = this.queue.length
    const draws = { ...this.draws }
    const follows = { ...this.follows }
    return () => {
      state()
      for (const [k, n] of lengths) out[k].length = n
      this.queue.length = queued
      this.draws = draws
      this.follows = follows
    }
  }

  /**
   * 管線直接寫入的一批事件要嘛全部成立、要嘛全部退回（ADR 0016 的還原點；ADR 0026）：fn 丟出錯誤時（例：reducer 或它引起的訂閱
   * 丟出例外），它已經造成的一切——狀態（含事件日誌與序號、模組狀態）、排進佇列的訂閱與後續指令、擲骰與後續指令的計數——退回，
   * 錯誤照樣往外丟。例：整理記憶寫入 AI 的結果
   */
  atomic<T>(s: Scope, fn: () => T): T {
    const restore = this.savepoint(this.ctx(s), emptyResolution())
    try {
      return fn()
    } catch (err) {
      restore()
      throw err
    }
  }

  /** 試跑：fn 做的一切都退回，只留回傳值（例：先試前面的指令，看輪到它時要不要問玩家；pipeline/choice.ts） */
  trial<T>(s: Scope, fn: () => T): T {
    const restore = this.savepoint(this.ctx(s), emptyResolution())
    try {
      return fn()
    } finally {
      restore()
    }
  }

  /** 送後續指令（ModuleContext.dispatch，ADR 0012）：排進佇列，這一步判定完之後執行 */
  private dispatch(s: Scope, type: string, params: Record<string, unknown>): void {
    if (this.phase === 'read') throw new KernelError('後續指令只能在判定裡送出：指令的 resolve、declined、tick 的 run、事件訂閱、場景模式的 turn')
    if (this.cause?.app && !this.command(type)?.afterApp) throw new KernelError(`App 動作的後續指令要標 afterApp（花錢、記事實），不能送「${type}」`)
    const st = s.state
    const f = this.follows
    if (f.state !== st || f.seq !== st.nextSeq) this.follows = { state: st, seq: st.nextSeq, n: 0 }
    const n = this.follows.n++
    const cmd: Command = {
      id: `f${st.nextSeq}${n ? `_${n}` : ''}`,
      type,
      params: structuredClone(params),
      source: 'system',
      tier: this.command(type)?.tier ?? 1,
      parentCommandId: this.cause?.commandId ?? '',
      ...(this.actor ? { by: this.actor } : {}),
    }
    // 正文替主角做的決定，在自己的 resolve 裡送的後續是它的一部分（訂閱送的沒有 decision，照後續指令的規則）
    const decided = this.cause?.decision !== undefined && (this.chain ?? this.cause.source) === 'extraction'
    this.enqueue({ kind: 'command', cmd }, this.cause?.source, this.cause?.commandId, decided)
  }

  /** 排進佇列。source、id：連鎖從這裡開始時的來源與指令（已經在連鎖裡時沿用起點的）。補記的那一筆的後續和萃取的一樣記得起點 */
  private enqueue(item: { kind: 'event'; e: GameEvent } | { kind: 'command'; cmd: Command }, source?: CommandSource, id?: string, decided = false): void {
    const root = this.chain ?? source
    const origin = this.chain ? this.origin : source === 'extraction' || isAgain(id) ? id : undefined
    const startedBy = this.chain ? this.startedBy : !origin && (source === 'ui' || source === 'intent') ? id : undefined
    this.queue.push({ ...item, gen: this.gen, ...(root ? { root } : {}), ...(origin ? { origin } : {}), ...(startedBy ? { startedBy } : {}), ...(this.cause?.app ? { app: true as const } : {}), ...(decided ? { decided: true as const } : {}) })
  }

  // ---- 場景模式（01 章 §7、ADR 0014） ----

  /** 登錄的場景模式 */
  sceneMode(mode: string): SceneModeDef | undefined {
    return this.modes.get(mode)?.def
  }

  /** 場景模式的名稱（給人看）；一般正文、沒有登錄的模式也有名字 */
  sceneLabel(mode: string | undefined): string {
    if (!mode || mode === NARRATIVE_MODE) return NARRATIVE_LABEL
    return this.modes.get(mode)?.def.label ?? mode
  }

  /**
   * 這個指令在目前的場景模式下能不能用；不能時回傳理由（不含行動名稱）。
   * 只在模式中可用的指令（scenes）所有來源都看；模式的指令清單（SceneModeDef.commands）不限制系統的後續指令、kernel 內建的指令、
   * 萃取照正文同步時空的指令（sync）與立刻生效的指令（介面送的 instant、app；ADR 0046、0051）
   */
  private sceneBlock(d: CommandHandler, source: CommandSource, scene: ActiveScene | undefined): string | null {
    if (d.scenes) {
      if (!scene) return '現在沒有進行中的場景'
      if (Array.isArray(d.scenes) && !d.scenes.includes(scene.mode)) return `現在不在${d.scenes.map((m) => this.sceneLabel(m)).join('或')}裡`
    }
    if ((d.instant || d.app) && source === 'ui') return null
    const allowed = scene ? this.modes.get(scene.mode)?.def.commands : undefined
    // 萃取照正文同步時空的指令（sync）不是 AI 選的行動，模式的指令清單不限制它（P-1）
    if (allowed && source !== 'system' && !ALWAYS_COMMANDS.has(d.type) && !d.sync && !allowed.includes(d.type)) return `${this.sceneLabel(scene!.mode)}中不能這樣做`
    return null
  }

  /** 能不能進入 mode（省略：能不能結束進行中的模式）；不能時回傳給人看的理由 */
  sceneBlocked(state: GameState, mode: string | undefined, source: CommandSource | undefined): string | null {
    if (source === 'extraction') return '場景的開始與結束要在寫正文之前決定，正文寫的不算'
    if (mode === undefined) return state.scene ? null : '現在沒有進行中的場景'
    const def = this.modes.get(mode)?.def
    if (!def) return '遊戲裡沒有這種場景'
    if (state.scene?.mode === mode) return `已經在${def.label}裡了`
    const byPlayer = source === 'ui' || source === 'intent'
    if ((def.enter ?? 'player') === 'player' && !byPlayer) return `進入${def.label}要等玩家開口`
    return null
  }

  private enterScene(s: Scope, mode: string, participants: string[]): void {
    if (this.phase === 'read') throw new KernelError('場景模式只能在判定裡進入或結束')
    const why = this.sceneBlocked(s.state, mode, this.cause?.source)
    if (why) throw new SceneError(why)
    const def = this.modes.get(mode)!.def
    if (s.state.scene) this.exitScene(s, `換成${def.label}`)
    const scene: ActiveScene = { mode, turn: s.state.turn, since: s.state.time, participants: [...new Set(participants.map(String).filter(Boolean))] }
    this.emit(s, 'scene_started', { scene, label: def.label })
  }

  private exitScene(s: Scope, reason?: string): void {
    if (this.phase === 'read') throw new KernelError('場景模式只能在判定裡進入或結束')
    const cur = s.state.scene
    if (!cur) return
    const why = this.sceneBlocked(s.state, undefined, this.cause?.source)
    if (why) throw new SceneError(why)
    const text = String(reason ?? '').trim()
    this.emit(s, 'scene_ended', { scene: cur, label: this.sceneLabel(cur.mode), ...(text ? { reason: text } : {}) })
  }

  /**
   * 場景模式的每一輪（SceneModeDef.turn）：這一輪開始時已經在 before 這個模式裡、指令判定完仍在時執行。
   * 管線（resolveCommands）在指令之後、環境時間與 tick 之前呼叫
   */
  sceneTurn(ctx: ModuleContext, before: ActiveScene | undefined, out: Resolution): void {
    const cur = ctx.state.scene
    if (!before || !cur || cur.mode !== before.mode || cur.turn !== before.turn || cur.since !== before.since) return
    const m = this.modes.get(cur.mode)
    if (!m?.def.turn) return
    this.withCause({ source: 'system' }, () => this.judge(ctx, out, () => this.withActor(m.module, () => this.scoped('judge', () => m.def.turn!(ctx, out)))))
  }

  /** 場景自己的畫面（SceneModeDef.view；ADR 0051）；沒有、現在不畫 → null。按鈕照 App 的規則檢查與試算。回傳複本，只讀 */
  sceneView(ctx: ModuleContext, mode: string): SceneScreen | null {
    const m = this.modes.get(mode)
    if (!m?.def.view) return null
    return this.scoped('read', () => {
      const made = m.def.view!(ctx)
      if (!made) return null
      const view = structuredClone(made)
      this.appButtons(ctx, `場景模式「${mode}」（${m.module}）的畫面`, view)
      return view
    })
  }

  // ---- 地點動作（ADR 0013） ----

  /**
   * 目前可以顯示的動作按鈕：地點列了的（at: listed）、顯示條件成立、場景模式允許的；
   * 不能按的附上理由（模組的 blocked，或用指令的驗證試算）。只讀狀態
   */
  actions(ctx: ModuleContext): ActionView[] {
    return this.scoped('read', () => {
      const here = this.locationOf(ctx, ctx.state.locationId)
      const out: ActionView[] = []
      for (const { module, def } of this.actionDefs) {
        if (def.at === 'listed' && !(here?.actions ?? []).includes(def.id)) continue
        if (def.when && !def.when(ctx)) continue
        const h = this.command(def.command)!
        if (this.sceneBlock(h, 'ui', ctx.state.scene)) continue
        const params = typeof def.params === 'function' ? def.params(ctx) : structuredClone(def.params ?? {})
        const label = typeof def.label === 'function' ? def.label(ctx) : def.label
        const hint = typeof def.hint === 'function' ? def.hint(ctx) : def.hint
        const disabled = def.blocked ? def.blocked(ctx) : this.preview(ctx, { type: def.command, params }, 'ui')
        out.push({ id: def.id, module, label, ...(hint ? { hint } : {}), ...(def.icon ? { icon: def.icon } : {}), command: { type: def.command, params }, ...(disabled ? { disabled } : {}), ...(def.quiet === true ? { quiet: true as const } : {}), ...(def.prepare ? { prepare: def.prepare } : {}) })
      }
      return out
    })
  }

  /**
   * 試算一個指令（不執行、不產生事件、不擲骰）：被拒絕時回傳理由（不含行動名稱），可以送時 null。
   * 和真的送出（runOne）照同樣的順序、用同一個 check：指令不存在 → 萃取送來判定類的行動時換成記錄方式（recordAs）→ 來源 →
   * 場景模式的限制（sceneBlock）→ 驗證（validate、合理性、驗證規則；萃取略過合理性）。所以理由和送出時被拒絕的那一行
   * （rejectionText(type, 理由)）的理由部分相同（INV-26、INV-44、INV-54）。
   * 重大決定（confirm、ask_player）不算擋住：介面與玩家自己的話直接執行（ADR 0008）。地點動作、面板的按鈕、地圖（pipeline/map.ts）用它
   */
  preview(ctx: ModuleContext, cmd: { type: string; params?: Record<string, unknown> }, source: CommandSource = 'ui'): string | null {
    return this.scoped('read', () => {
      let def = this.command(cmd.type)
      if (!def) return UNKNOWN_COMMAND
      let raw: Command = { id: 'preview', type: cmd.type, params: structuredClone(cmd.params ?? {}), source, tier: def.tier }
      if (source === 'extraction' && !this.sourcesOf(def).includes('extraction') && def.recordAs) {
        const rec = def.recordAs(raw)
        const recDef = rec ? this.command(rec.type) : undefined
        if (rec && recDef) {
          raw = { ...rec, id: raw.id, source, tier: recDef.tier }
          def = recDef
        }
      }
      if (!this.sourcesOf(def).includes(source)) return this.sourceText(def, source)
      const sceneWhy = this.sceneBlock(def, source, ctx.state.scene ?? undefined)
      if (sceneWhy) return sceneWhy
      const r = this.check(ctx, def, raw, source === 'extraction')
      return r.ok ? null : r.reason
    })
  }

  /**
   * 被拒絕的一行（給人看）：「行動名稱：理由」，行動名稱是指令的 label（不是按鈕上的字）。
   * 真的送出時被拒絕的文字（Resolution.rejected、command_rejected）就是它；按下灰掉的按鈕時的錯誤也用它（INV-26）
   */
  rejectionText(type: string, reason: string): string {
    const d = this.command(type)
    return d ? rejection(d, reason) : reason
  }

  /**
   * 這個指令執行前要不要先請玩家挑怎麼做（CommandHandler.choose；pipeline/choice.ts 用）。不用問、來源或場景模式本來就會擋掉的是 null。
   * 回傳複本；preset 不在選項裡就拿掉；沒有選項、選項的 id 重複是寫錯程式。只讀，不能擲骰
   */
  choice(ctx: ModuleContext, cmd: Command): ChoiceDraft | null {
    const d = this.command(cmd.type)
    if (!d?.choose || !this.sourcesOf(d).includes(cmd.source) || this.sceneBlock(d, cmd.source, ctx.state.scene)) return null
    const draft = this.scoped('read', () => d.choose!(ctx, cmd))
    if (!draft) return null
    const ids = new Set(draft.options.map((o) => o.id))
    if (!ids.size || ids.size !== draft.options.length) throw new KernelError(`指令「${cmd.type}」的 choose：選項是空的，或有重複的 id`)
    const { preset, ...rest } = structuredClone(draft)
    return { ...rest, ...(preset !== undefined && ids.has(preset) ? { preset } : {}) }
  }

  /** 指令給人看的名稱（label，沒有時 description；遊戲裡沒有的指令是「這個行動」）：不出現指令 id（INV-21） */
  commandLabel(type: string): string {
    return labelOf(this.command(type))
  }

  // ---- 面板（ADR 0030） ----

  /**
   * 目前要顯示的面板：篩 scope（預設 game）與 when，render 回傳空的不列；依 order、再依登記順序排。只讀。
   * 每個按鈕：指令不存在或不開放給介面 → KernelError（寫錯程式）；場景模式不開放這個指令 → 灰掉，理由和送出時相同；
   * 沒有 ask 的用和地點動作同一個試算（dryRun）填 disabled（INV-26）；有 ask 的不試算（參數還沒有）。
   * 角標（PanelDef.badge，ADR 0044 §4）在同一個唯讀範圍呼叫，正整數才寫。
   * 已經放在裝置裡的（分頁是裝置、或整頁放進裝置；ADR 0052）不再放工具列（toolbar 是 false）
   */
  panels(ctx: ModuleContext, scope: 'game' | 'person' = 'game', subject?: string): PanelView[] {
    const layout = this.tabLayout(ctx.world)
    const inDevice = new Set(layout.tabs.filter((t) => t.layout === 'device' || t.app).map((t) => t.id))
    return this.scoped('read', () => {
      const out: PanelView[] = []
      for (const { module, def } of this.panelDefs) {
        if ((def.scope ?? 'game') !== scope) continue
        if (def.when && !def.when(ctx, subject)) continue
        const sections = def.render(ctx, subject)
        if (!sections?.length) continue
        const title = titleOf(def, ctx, subject)
        const tab = this.tabIn(layout, def.id, def.tab)
        out.push({
          id: def.id,
          module,
          title,
          ...(def.icon ? { icon: def.icon } : {}),
          order: def.order ?? 100,
          scope,
          toolbar: scope === 'game' && !!def.toolbar && !inDevice.has(tab),
          ...(scope === 'game' && def.hero ? { hero: { ...def.hero } } : {}),
          tab,
          sections: sections.map((sec): PanelSectionView => {
            const { rows, ...rest } = sec
            return { ...structuredClone(rest), rows: rows.map((row) => this.panelRow(ctx, def.id, module, row)) }
          }),
          ...badgeOf(def.badge?.(ctx, subject)),
        })
      }
      // sort 是穩定的：同一個 order 照登記順序
      return out.sort((a, b) => a.order - b.order)
    })
  }

  private panelRow(ctx: ModuleContext, panelId: string, module: string, row: PanelRow): PanelRowView {
    const { buttons, ...rest } = row
    const view: PanelRowView = structuredClone(rest)
    if (buttons?.length)
      view.buttons = buttons.map((b): PanelButtonView => {
        const h = this.panelCommand(`面板「${panelId}」（${module}）`, b.label, b.command)
        const params = structuredClone(b.params ?? {})
        // 送出時的順序：場景模式的限制 → 驗證（runOne）；灰掉的理由照同樣的順序（preview），和送出時被拒絕的理由相同。
        if (b.fields && (b.ask || !(h.instant || h.app))) throw new KernelError(`面板「${panelId}」的按鈕「${b.label}」：有表（fields）的按鈕不能又寫 ask，指令要立刻生效（instant 或 app）`)
        // 要玩家先填的（ask、fields）只看場景模式（參數還沒有）；可以不填的照樣試算
        const disabled = b.fields || (b.ask && !b.ask.optional) ? this.sceneBlock(h, 'ui', ctx.state.scene ?? undefined) : this.preview(ctx, { type: b.command, params }, 'ui')
        return {
          label: b.label,
          ...(row.name ? { name: row.name } : {}),
          command: { type: b.command, params: structuredClone(params) },
          ...(b.ask ? { ask: structuredClone(b.ask) } : {}),
          ...(b.fields ? { fields: structuredClone(b.fields) } : {}),
          ...(b.then ? { then: b.then } : {}),
          ...(b.hint ? { hint: b.hint } : {}),
          ...(h.instant ? { instant: true as const } : {}),
          ...(h.app ? { app: true as const } : {}),
          ...(disabled ? { disabled } : {}),
        }
      })
    return view
  }

  // ---- 裝置（ADR 0052；桌面、角標、通知由 pipeline/device.ts 組） ----

  /** 群組或面板放在哪一頁（已經套用世界包的改放）；沒有這個 id 時 undefined。同 id 時看面板。不管現在有沒有內容。只讀 */
  tabOf(world: World, id: string): string | undefined {
    const def = this.panelDefs.find((p) => p.def.id === id)?.def ?? this.groups.find((g) => g.id === id)
    return def ? this.tabIn(this.tabLayout(world), def.id, def.tab) : undefined
  }

  /** 狀態欄群組點標題打開的面板 */
  groupPanel(id: string): string | undefined {
    return this.groups.find((g) => g.id === id)?.panel
  }

  /**
   * 直接放在這個分頁的遊戲面板的圖示：一個面板一個；有 apps 的照它給的（鍵重複、沒有鍵或名稱的略過）。
   * when 不成立、沒有內容（又沒有 app）的沒有圖示。依 order，同 order 照登記順序。只讀
   */
  panelIcons(ctx: ModuleContext, tab: string): PanelIcon[] {
    const layout = this.tabLayout(ctx.world)
    return this.scoped('read', () => {
      const out: PanelIcon[] = []
      for (const { def } of this.panelDefs) {
        if ((def.scope ?? 'game') !== 'game' || this.tabIn(layout, def.id, def.tab) !== tab) continue
        if (def.when && !def.when(ctx)) continue
        const own = { panel: def.id, ...(def.online ? { online: true as const } : {}) }
        if (!def.apps) {
          if (!def.app && !def.render(ctx)?.length) continue
          out.push({ ...own, title: titleOf(def, ctx), ...(def.icon ? { icon: def.icon } : {}), order: def.order ?? 100, ...(def.group ? { group: def.group } : {}), ...badgeOf(def.badge?.(ctx)) })
          continue
        }
        const keys = new Set<string>()
        for (const a of def.apps(ctx) ?? []) {
          if (!a || typeof a.key !== 'string' || !a.key || typeof a.title !== 'string' || !a.title.trim() || keys.has(a.key)) continue
          keys.add(a.key)
          const [icon, group] = [a.icon ?? def.icon, a.group ?? def.group]
          out.push({ ...own, key: a.key, title: a.title, ...(icon ? { icon } : {}), ...(a.glyph ? { glyph: a.glyph } : {}), ...(isAccent(a.accent) ? { accent: a.accent } : {}), order: a.order ?? def.order ?? 100, ...(group ? { group } : {}), ...badgeOf(a.badge) })
        }
      }
      return out.sort((a, b) => a.order - b.order)
    })
  }

  /**
   * 一個遊戲面板的 App 畫面。沒有 app 的面板：一塊「把這個面板的節畫在這裡」。不認得、when 不成立、沒有內容 → null。
   * 回傳複本；每顆按鈕照面板的規則檢查與試算（appButton）。只讀
   */
  appView(ctx: ModuleContext, panelId: string, at: AppAt): AppView | null {
    const p = this.panelDefs.find((x) => x.def.id === panelId && (x.def.scope ?? 'game') === 'game')
    if (!p) return null
    const { module, def } = p
    return this.scoped('read', () => {
      if (def.when && !def.when(ctx)) return null
      if (!def.app) return def.render(ctx)?.length ? { at: {}, title: titleOf(def, ctx), blocks: [{ kind: 'sections', panel: def.id }] } : null
      const made = def.app(ctx, cleanAt(at))
      if (!made) return null
      const view: AppView = { ...structuredClone(made), at: cleanAt(made.at) }
      if (!isAccent(view.accent)) delete view.accent
      this.appButtons(ctx, `面板「${def.id}」（${module}）`, [view.blocks, view.bar])
      return view
    })
  }

  /** 按鈕散在各種區塊裡：走一遍，看到按鈕就填（appButton）。later：表單的送出要玩家先填、還沒存的卡片（keep）上的，都不試算 */
  private appButtons(ctx: ModuleContext, where: string, x: unknown, later = false): void {
    if (Array.isArray(x)) return x.forEach((y) => this.appButtons(ctx, where, y, later))
    if (!x || typeof x !== 'object') return
    const o = x as Record<string, unknown>
    if (typeof o.run === 'string') return this.appButton(ctx, where, o as unknown as AppButton, later || 'param' in o)
    const keep = o.keep as AppCard['keep']
    if (keep && !this.panelCommand(where, '先存起來', keep.command).app) throw new KernelError(`${where}的卡片：keep 的指令「${keep.command}」要標 app`)
    for (const [k, v] of Object.entries(o)) if (k !== 'keep') this.appButtons(ctx, where, v, later || !!keep || (o.kind === 'form' && k === 'submit'))
  }

  /** App 的一顆按鈕：檢查寫錯的（KernelError），送指令的填上灰掉的理由（模組自己寫的留著；later：要玩家先填，只看場景模式） */
  private appButton(ctx: ModuleContext, where: string, b: AppButton, later: boolean): void {
    if (b.run === 'go' || b.run === 'say') {
      if (b.run === 'go' ? !b.to : !b.text) throw new KernelError(`${where}的按鈕「${b.label}」沒有寫${b.run === 'go' ? '要去哪一頁（to）' : '要說什麼（text）'}`)
      return
    }
    const h = this.panelCommand(where, b.label, b.command)
    if ((b.run === 'edit') !== !!h.instant) throw new KernelError(`${where}的按鈕「${b.label}」：${h.instant ? `「${h.type}」是改資料的指令，run 要寫 edit` : `「${h.type}」不是改資料的指令（要標 instant）`}`)
    if ((b.run === 'app') !== !!h.app) throw new KernelError(`${where}的按鈕「${b.label}」：${h.app ? `「${h.type}」是 App 動作，run 要寫 app` : `「${h.type}」不是 App 動作（指令要標 app）`}`)
    if (b.disabled) return
    const why = later || b.ask ? this.sceneBlock(h, 'ui', ctx.state.scene ?? undefined) : this.preview(ctx, { type: h.type, params: b.params ?? {} }, 'ui')
    if (why) b.disabled = why
  }

  /** 按鈕送的指令：要載入、開放給介面，否則 KernelError（寫錯程式）；面板與 App 的按鈕共用 */
  private panelCommand(where: string, label: string, type: string | undefined): CommandHandler {
    const h = this.command(type ?? '')
    if (!h) throw new KernelError(`${where}的按鈕「${label}」送的指令「${type ?? ''}」沒有載入`)
    if (!this.sourcesOf(h).includes('ui')) throw new KernelError(`${where}的按鈕「${label}」送的指令「${type}」不開放給介面`)
    return h
  }

  /** 這個人的人物面板裡，現在能直達某個 App 的（PanelDef.jump）：不看面板放在哪一頁。只讀 */
  panelJumps(ctx: ModuleContext, subject: string): { panel: string; label: string; icon?: string; jump: AppJump }[] {
    return this.scoped('read', () =>
      this.panelDefs
        .filter(({ def }) => def.scope === 'person' && def.jump && (!def.when || def.when(ctx, subject)))
        .sort((a, b) => (a.def.order ?? 100) - (b.def.order ?? 100))
        .flatMap(({ def }) => {
          const jump = def.jump!(ctx, subject)
          return jump ? [{ panel: def.id, label: jump.label ?? titleOf(def, ctx, subject), ...(def.icon ? { icon: def.icon } : {}), jump: { ...jump, to: cleanAt(jump.to) } }] : []
        }),
    )
  }

  /**
   * 收起一個裝置時要排的事（放在這個分頁的面板的 leave；ADR 0052）：when 不成立、沒有事、現在做不了（試算被拒絕）的不列。
   * 指令要開放給介面、不能是立刻生效的，否則 KernelError。只讀
   */
  panelLeaves(ctx: ModuleContext, tab: string): ({ panel: string } & AppLeave)[] {
    const layout = this.tabLayout(ctx.world)
    return this.scoped('read', () =>
      this.panelDefs.flatMap(({ module, def }) => {
        if (!def.leave || (def.scope ?? 'game') !== 'game' || this.tabIn(layout, def.id, def.tab) !== tab || (def.when && !def.when(ctx))) return []
        const made = def.leave(ctx)
        if (!made) return []
        const h = this.panelCommand(`面板「${def.id}」（${module}）收起時`, made.label, made.command.type)
        if (h.instant || h.app) throw new KernelError(`面板「${def.id}」（${module}）收起時排的指令「${h.type}」不能是立刻生效的`)
        const params = structuredClone(made.command.params ?? {})
        return this.preview(ctx, { type: h.type, params }, 'ui') === null ? [{ panel: def.id, label: made.label, command: { type: h.type, params } }] : []
      }),
    )
  }

  // ---- 旁人的聲音（ADR 0052；流程在 pipeline/crowd.ts） ----

  /** 登記的一批字；不認得的 id 是 undefined */
  crowdDef(id: string): CrowdDef | undefined {
    return this.crowds.get(id)?.def
  }

  /** 一則變成畫面上的卡片、留言或氣泡（CrowdDef.card）；沒有 card 時 null。按鈕照 App 的規則檢查與試算。回傳複本，只讀 */
  crowdCard(ctx: ModuleContext, id: string, item: unknown, params: Record<string, unknown>): AppCard | AppComment | ChatLine | null {
    const c = this.crowds.get(id)
    if (!c?.def.card) return null
    return this.scoped('read', () => {
      const made = c.def.card!(ctx, item, params)
      if (!made) return null
      const card = structuredClone(made)
      this.appButtons(ctx, `旁人的聲音「${id}」（${c.module}）`, card)
      return card
    })
  }

  // ---- 世界資料（ADR 0030） ----

  /**
   * 所有模組回報的世界資料問題（依模組順序）：GameModule.checkData，加上內建模組檢查世界包的分頁設定（tabs.assign）。只讀 world。
   * catalog：所有可能載入的模組（選載的全集，例：題材模組全部＋各世界觀的模組；已載入的不用重給）。
   * 世界包共用、模組選載：tabs.assign 牽涉到沒載入的模組的條目略過，不算問題；給了目錄才分得出「沒載入的模組宣告的分頁」和打錯字
   * （ADR 0035「選載的模組」）。冒煙測試給全部模組
   */
  dataProblems(world: World, catalog?: readonly GameModule[]): { module: string; problem: string }[] {
    const out: { module: string; problem: string }[] = []
    for (const m of this.modules) {
      const problems = m.id === KERNEL_MODULE_ID ? this.tabProblems(world, catalog) : (m.checkData?.(world) ?? [])
      for (const problem of problems) if (typeof problem === 'string' && problem.trim()) out.push({ module: m.id, problem })
    }
    return out
  }

  // ---- kernel 要用的模組能力（ADR 0017） ----

  private service<K extends keyof KernelServices>(name: K): KernelServices[K] | undefined {
    return this.provided.get(name)?.fn as KernelServices[K] | undefined
  }

  /** 地點的定義（世界包的與敘事生成的，含別名）：問提供 locationDef 的模組，沒有時用世界包的。只認 id。只讀 */
  locationOf(ctx: ModuleContext, id: string): LocationDef | undefined {
    const fn = this.service('locationDef')
    const def = fn ? this.scoped('read', () => fn(ctx, id)) : undefined
    return def?.id === id ? def : ctx.world.locations[id]
  }

  /**
   * 地圖（ADR 0038 §7）：問提供 mapNodes 的模組（核心模組 core.space）。沒有提供者時的退路：世界包的地點（資料順序）、
   * 世界包的標籤、沒有註記與路程、go 為 null（不能從地圖前往）。只讀
   */
  mapNodes(ctx: ModuleContext): MapNode[] {
    const fn = this.service('mapNodes')
    if (fn) return this.scoped('read', () => fn(ctx))
    return Object.values(ctx.world.locations).map((l) => ({
      id: l.id,
      name: l.name,
      ...(l.parentId ? { parentId: l.parentId } : {}),
      ...(typeof l.level === 'number' ? { level: l.level } : {}),
      tags: [...(l.tags ?? [])],
      notes: [],
      route: null,
      go: null,
    }))
  }

  /** 人物給人看的名稱：主角是主角的名字；其他人問提供 personLabel 的模組，沒有時用人物或世界包角色的名字，都沒有時是 id。只讀 */
  personLabel(ctx: ModuleContext, id: string): string {
    if (id === ctx.state.protagonist.id) return ctx.state.protagonist.name
    const fn = this.service('personLabel')
    return (fn ? this.scoped('read', () => fn(ctx, id)) : undefined) ?? ctx.state.npcs[id]?.name ?? ctx.world.characters[id]?.name ?? id
  }

  /** 來源不對時給人看的理由（不出現指令 id 與來源名稱） */
  private sourceText(def: CommandHandler, source: CommandSource): string {
    const allowed = this.sourcesOf(def)
    const why =
      allowed.length === 1 && allowed[0] === 'ui'
        ? '只能由玩家在畫面上操作'
        : allowed.every((x) => x === 'ui' || x === 'intent')
          ? '只能由玩家決定'
          : source === 'extraction' && def.judged
          ? JUDGED_BEFORE_NARRATION
          : allowed.length === 1 && allowed[0] === 'extraction'
            ? '只用來記錄正文寫出的結果'
            : source === 'ui'
              ? '不能從畫面上直接操作'
              : '這時候不能用'
    return rejection(def, why)
  }

  /** 被拒絕：告訴正文；不是介面發出的，另外記成事件（01 章 §3.4：不靜默丟棄，面板灰色顯示）。text 是給人看的文字，data 是給程式看的（ValidationResult.data） */
  private reject(ctx: ModuleContext, cmd: Command, line: string, out: Resolution, data?: Record<string, unknown>): void {
    const text = clipText(line, REASON_MAX)
    out.rejected.push(text)
    if (cmd.source === 'ui') return
    this.withCause({ commandId: cmd.id, source: cmd.source }, () =>
      // 看起來已經記過的（萃取的，和它引起的後續）：留著指令，玩家可以補記（record_again）
      ctx.emit('command_rejected', { ...(data?.same && (this.chain ?? cmd.source) === 'extraction' ? { command: structuredClone(cmd) } : {}), ...structuredClone(data), commandId: cmd.id, type: cmd.type, source: cmd.source, text }),
    )
  }

  /** 存一個確認請求（這一輪已經問過同一個指令時不重複；之前輪次的請求會在這一輪結束前作廢） */
  private request(ctx: ModuleContext, cmd: Command, draft: ConfirmationDraft, out: Resolution): void {
    const same = ctx.state.pending.find((p) => p.turn === ctx.state.turn && p.command.type === cmd.type && sameParams(p.command.params, cmd.params))
    if (same) {
      out.pending.push(same)
      return
    }
    const req: ConfirmationRequest = {
      id: `cf${ctx.state.nextSeq}`,
      command: cmd,
      title: draft.title,
      summary: draft.summary,
      consequences: draft.consequences ?? [],
      ...(draft.confirmLabel ? { confirmLabel: draft.confirmLabel } : {}),
      ...(draft.declineLabel ? { declineLabel: draft.declineLabel } : {}),
      ...(draft.unanswered ? { unanswered: draft.unanswered } : {}),
      turn: ctx.state.turn,
    }
    this.withCause({ commandId: cmd.id, source: cmd.source }, () => ctx.emit('confirmation_requested', { request: req }))
    out.pending.push(req)
  }

  /**
   * 萃取送來的重大決定為什麼不記（ADR 0068）；可以記時是 null。認的是標題：同一個決定用同一個標題，不同的指令也一樣。
   * - 還在等玩家回答、玩家這一輪在卡上說了不要、玩家要做而判定沒有發生：正文寫成做了也不算
   * - same：這一輪或前幾輪已經決定過（玩家或正文），或擁有者說那一件還算數（standing）：正文又寫一次、回頭提到。
   *   撤銷掉的、沒有做成的（EventDef.failed）不算。分不出來的寧可少記：玩家可以補記
   */
  private refusal(ctx: ModuleContext, cmd: Command, { title, standing }: ConfirmationDraft): { why: string; same?: true } | null {
    const { events, pending, turn } = ctx.state
    const same = (c: Command) => c.type === cmd.type && sameParams(c.params, cmd.params)
    if (pending.some((p) => p.title === title || same(p.command))) return { why: '還在等你回答' }
    const recent = events.filter((e) => e.turn > turn - 1 - DECISION_RECALL_TURNS)
    // 認的是指令：撤銷了一行、寫了「沒有做成」的事件，它的其他事件都不算數
    const from = (e: GameEvent) => e.causedBy ?? e.id
    // 撤銷之後同一個指令 id 又寫的算數（撤銷掉補記的、再補記一次）
    const undone = new Map(recent.flatMap((e) => (e.type === 'undone' ? [[e.payload.eventId, e.seq] as const] : [])))
    // 只退掉訂閱替它做的一行（記在同一個指令 id 上）：那個決定還在
    const aside = (e: GameEvent) => isFollowUp(e) && from(e) === startOf(e)
    const dropped = new Map(recent.flatMap((e) => (undone.has(e.id) && !aside(e) ? [[from(e), undone.get(e.id)!] as const] : [])))
    const failed = new Set(recent.filter((e) => this.eventDef(e.type)?.failed).map(from))
    // 在確認卡上答應的：做的是卡上的那個指令
    const card = (e: GameEvent) => (events.find((x) => x.type === 'confirmation_requested' && (x.payload.request as ConfirmationRequest).id === e.payload.requestId)?.payload.request as ConfirmationRequest | undefined)?.command.id
    const tried = recent.flatMap((e) => {
      if (e.decision !== title && !(e.type === 'confirmed' && e.payload.title === title)) return []
      const ids = [from(e), ...(e.type === 'confirmed' ? [card(e)] : [])]
      return ids.some((id) => e.seq < (dropped.get(id!) ?? 0)) ? [] : [{ turn: e.turn, failed: ids.some((id) => failed.has(id!)) }]
    })
    const done = tried.filter((x) => !x.failed)
    if (done.some((e) => e.turn === turn)) return { why: SAME_NOW, same: true }
    const now = recent.filter((e) => e.turn === turn)
    if (now.some((e) => e.type === 'declined' && (e.payload.title === title || same(e.payload.command as Command)))) return { why: '你這一輪說了不要' }
    if (tried.some((x) => x.turn === turn && x.failed) || now.some((e) => e.type === 'command_rejected' && e.payload.decision === title)) return { why: '這一輪判定沒有發生' }
    return done.length || standing ? { why: SAME_BEFORE, same: true } : null
  }

  /**
   * 確認請求只活一輪（ADR 0008）：玩家這一輪的輸入判定完之後，之前輪次還沒回答的請求作廢（confirmation_expired）。
   * 作廢不是拒絕：不呼叫 declined，也不進判定摘要。
   */
  expirePending(ctx: ModuleContext): void {
    for (const p of [...ctx.state.pending]) {
      if (p.turn >= ctx.state.turn) continue
      this.withCause({ commandId: p.command.id, source: 'system' }, () => ctx.emit('confirmation_expired', { requestId: p.id, title: p.title }))
    }
  }

  /** 套用在這種指令的驗證規則。kernel 內建的常駐指令（ALWAYS_COMMANDS）一條都不套用（ADR 0036） */
  private rulesFor(type: string): ValidationRule[] {
    if (ALWAYS_COMMANDS.has(type)) return []
    return this.validators.filter((r) => !r.appliesTo || r.appliesTo.includes(type))
  }

  // ---- 撤銷（01 章 §4.4） ----

  /** 這個事件現在能不能撤銷；不能時回傳原因 */
  undoBlocker(ctx: ModuleContext, eventId: string): string | null {
    const plan = this.undoCheck(ctx, eventId)
    return 'why' in plan ? plan.why : null
  }

  /** 這一輪的事件（含被撤銷的）與撤銷過的 id；同一個狀態只算一次 */
  private thisTurn(ctx: ModuleContext) {
    const { state } = ctx
    const last = state.events.at(-1)
    if (this.undoMemo?.state === state && this.undoMemo.last === last) return this.undoMemo
    const events: GameEvent[] = []
    for (let i = state.events.length - 1; i >= 0 && state.events[i]!.turn >= state.turn; i--) events.push(state.events[i]!)
    events.reverse()
    const undone = new Set(events.filter((x) => x.type === 'undone').map((x) => String(x.payload.eventId)))
    return (this.undoMemo = { state, last, events, undone, plans: new Map() })
  }

  /**
   * 怎麼撤銷這一行（ADR 0070），或不能撤銷的原因；show：要在那一行寫出來的（本來撤得了、這一次不行）。
   * 不看是誰引起的：系統代扣的、玩家按鈕做的、萃取記的一樣。玩家自己動手改的資料（manual）再改一次就好，App 裡做的事除外
   */
  private undoCheck(ctx: ModuleContext, eventId: string): Exclude<UndoPlan, NoUndo> | (NoUndo & { show?: true }) {
    const e = ctx.state.events.find((x) => x.id === eventId)
    if (!e) return { why: '找不到這個變化' }
    if (e.turn !== ctx.state.turn) return { why: '只能撤銷最新一輪的變化' }
    if (startOf(e).startsWith(UNDO_PREFIX) || e.causedBy?.startsWith(UNDO_PREFIX)) return { why: '撤銷產生的變化不能再撤銷' }
    const { undone, plans } = this.thisTurn(ctx)
    if (undone.has(e.id)) return { why: '已經撤銷過了' }
    if ((e.manual && !e.app) || e.restates) return { why: '這是你自己改的，再改一次就好' }
    const def = this.eventDef(e.type)
    if (!def?.undo) return useRewind('這種變化不能單獨撤銷')
    const group = this.sameThing(ctx, e)
    const lead = group.some((x) => this.eventDef(x.type)?.undo === true) ? this.leadOf(group) : undefined
    if (def.undo === true && lead !== e) return { ...(lead ? { why: `跟著「${lead.summary}」一起撤銷` } : useRewind('這種變化不能單獨撤銷')), show: true }
    const no = this.ownerRefusesUndo(ctx, e)
    if (no) return { ...no, show: true }
    let plan = plans.get(e.id)
    if (!plan) plans.set(e.id, (plan = lead === e ? this.restorePlan(ctx, e) : { also: this.undoneWith(ctx, e, !lead) }))
    return 'why' in plan ? { ...plan, show: true } : plan
  }

  /** 擁有者說這一次不能撤銷（EventDef.canUndo）：它寫的理由，沒寫時是「現在退不乾淨」；可以撤銷時是 null */
  private ownerRefusesUndo(ctx: ModuleContext, e: GameEvent): NoUndo | null {
    const def = this.eventDef(e.type)
    const can = def?.canUndo ? this.scoped('read', () => def.canUndo!(ctx, e)) : true
    if (can === true) return null
    if (typeof can === 'object') return useRewind(can.why)
    return can && can.trim() ? { why: can.trim() } : useRewind('現在退不乾淨')
  }

  /** 和 e 同一件事的、還沒撤銷的事件（含看不到的），依順序：同一個指令寫的，與它帶出的一切 */
  private sameThing(ctx: ModuleContext, e: GameEvent): GameEvent[] {
    const { events, undone } = this.thisTurn(ctx)
    const key = startOf(e)
    return events.filter((x) => startOf(x) === key && !undone.has(x.id) && !x.causedBy?.startsWith(UNDO_PREFIX) && (this.defs.get(x.type)?.module !== KERNEL_MODULE_ID || KERNEL_REVERTED.has(x.type)))
  }

  /**
   * 代表這一件事的那一行（撤銷鈕放在它上面）：那個指令自己寫的優先，它沒有寫看得到的變化、或決定本身看不到（例：買東西）時
   * 才是後續裡的一行；決定（undo: true）優先，再來是重要的、先發生的（後續裡取後發生的：先付錢、再拿到東西，錢要能單獨退）。
   * 指令自己寫的那一行不能撤（例：上了一班）時沒有
   */
  private leadOf(group: GameEvent[]): GameEvent | undefined {
    const decides = (x: GameEvent) => this.eventDef(x.type)?.undo === true
    const shown = group.filter(isShown)
    const own = shown.filter((x) => !isFollowUp(x))
    const after = shown.filter(isFollowUp)
    const unseen = after.length > 0 && !own.some(decides) && group.some((x) => !isFollowUp(x) && decides(x))
    const [pool, order] = own.length && !unseen ? [own, 1] : [after, -1]
    const rank = (x: GameEvent) => (decides(x) ? 10 : 0) + (this.eventDef(x.type)?.importance ?? 0)
    return pool.filter((x) => !!this.eventDef(x.type)?.undo).sort((a, b) => rank(b) - rank(a) || (a.seq - b.seq) * order)[0]
  }

  /** 擁有者說要一起撤的（EventDef.undoWith）：這一輪、不是別的事帶出來的 */
  private linkedTo(ctx: ModuleContext, x: GameEvent): GameEvent[] {
    const ids = this.scoped('read', () => this.eventDef(x.type)?.undoWith?.(ctx, x)) ?? []
    if (!ids.length) return []
    const { events, undone } = this.thisTurn(ctx)
    return events.filter((y) => ids.includes(y.id) && !isFollowUp(y) && !undone.has(y.id))
  }

  /**
   * 照擁有者寫的退時（undo 是函式），撤銷 e 要一起撤的，新的在前面：它帶出的、看得到的後續，擁有者說要一起撤的，以及那些各自的後續。
   * 看不到的是模組自己的整理，由模組跟著改回來（ADR 0050）。after：false 時後續是同一件事裡另一行決定帶出的，不跟著它
   */
  private undoneWith(ctx: ModuleContext, e: GameEvent, after: boolean): GameEvent[] {
    const group = new Set<GameEvent>([e])
    for (const x of group) {
      const own = (x === e && !after) || isFollowUp(x) ? [] : this.sameThing(ctx, x).filter((y) => isFollowUp(y) && isShown(y))
      for (const y of [...own, ...this.linkedTo(ctx, x)]) group.add(y)
    }
    group.delete(e)
    return [...group].sort((a, b) => b.seq - a.seq)
  }

  /**
   * 撤銷一個決定（ADR 0070）：重播這一件事的每一個事件，算出它們改了哪裡，倒著改回去。
   * 後面的事用到它做出來的東西（例：療程答應之後萃取補上的內容）：那一件事撤得了就一起退，撤不了（例：已經去上班）就不能單獨撤銷
   */
  private restorePlan(ctx: ModuleContext, lead: GameEvent): UndoPlan {
    if (!this.past) return useRewind('現在退不乾淨')
    const { events, undone } = this.thisTurn(ctx)
    const group = new Set(this.sameThing(ctx, lead))
    for (;;) {
      // 流程紀錄（這一輪的正文、紀要、判定摘要）沒有來源，提到了也不算用到
      for (const x of group) for (const y of this.linkedTo(ctx, x)) for (const z of this.sameThing(ctx, y)) group.add(z)
      const sorted = [...group].sort((a, b) => a.seq - b.seq)
      const edits = this.editsOf(ctx, sorted)
      const made = madeIds(edits)
      const user = events.find(
        (x) => x.seq > sorted[0]!.seq && !group.has(x) && !undone.has(x.id) && !startOf(x).startsWith(UNDO_PREFIX) && !x.causedBy?.startsWith(UNDO_PREFIX) && !!x.source && this.defs.get(x.type)?.module !== KERNEL_MODULE_ID && mentions(x.payload, made),
      )
      if (!user) {
        if (!revert(contentOf(ctx.state), edits)) return useRewind('後面又有別的事動到同一個地方，單獨退不乾淨')
        group.delete(lead)
        return { also: [...group].sort((a, b) => b.seq - a.seq), edits }
      }
      const thing = this.sameThing(ctx, user)
      if ((user.manual && !user.app) || !this.leadOf(thing)) {
        const text = [user, ...thing].find(isShown)?.summary
        return useRewind(`${text ? `後面的「${text}」` : '後面的事'}已經用到它，單獨退不乾淨`)
      }
      for (const x of thing) group.add(x)
    }
  }

  /** 這幾個事件（依順序）改了狀態的哪裡，照撤銷的順序：後改的先退 */
  private editsOf(ctx: ModuleContext, group: GameEvent[]): Edit[] {
    const picked = new Set(group.map((x) => x.id))
    const state = this.past!(group[0]!.seq - 1)
    const out: Edit[][] = []
    for (const e of ctx.state.events) {
      if (e.seq < group[0]!.seq || e.seq > group.at(-1)!.seq) continue
      const before = picked.has(e.id) ? contentOf(state) : null
      this.apply(state, e)
      if (before) out.push(diff(before, contentOf(state)).reverse())
    }
    return out.reverse().flat()
  }

  // ---- 補記（ADR 0068） ----

  /** 可以補記的那一行，要執行的指令：「看起來和剛才那筆相同，沒有再記」的，或覆盤說可能沒記到的（ADR 0069） */
  private againCommand(e: GameEvent | undefined): Command | null {
    if (!e?.payload.command || !(e.type === 'maybe_missed' || (e.type === 'command_rejected' && e.payload.same))) return null
    const c = structuredClone(e.payload.command) as Pick<Command, 'type' | 'params'> & Partial<Command>
    return { source: 'extraction', tier: this.command(c.type)?.tier ?? 2, ...c, id: `${AGAIN_PREFIX}${e.id}`, again: true }
  }

  /**
   * 這件事是不是已經記過（ADR 0069；覆盤用）：這一輪判定或萃取送過同樣的指令，或照萃取送來時的比對（標題、standing、模組自己比的）
   * 會說「看起來相同，沒有再記」。只讀
   */
  recordedBefore(ctx: ModuleContext, c: Pick<Command, 'type' | 'params'>): boolean {
    const d = this.command(c.type)
    if (!d) return false
    const sent = ctx.state.events.filter((e) => e.turn === ctx.state.turn && ['turn_started', 'intent_parsed', 'extraction_parsed'].includes(e.type)).flatMap((e) => (e.payload.commands ?? []) as Command[])
    if (sent.some((x) => x.type === c.type && sameParams(x.params, c.params))) return true
    const cmd: Command = { id: 'preview', source: 'extraction', tier: d.tier, type: c.type, params: structuredClone(c.params) }
    return this.scoped('read', () => {
      const r = this.check(ctx, d, cmd, true)
      if (!r.ok) return r.data?.same === true
      const draft = d.confirm?.(ctx, r.cmd)
      return !!draft && this.refusal(ctx, r.cmd, draft)?.same === true
    })
  }

  /** 這個來源現在能不能用這個指令（場景模式也算；沒有列給 AI 的也算） */
  listedFor(source: CommandSource, type: string, scene?: ActiveScene | null): boolean {
    const d = this.command(type)
    return !!d && !d.sync && this.sourcesOf(d).includes(source) && !this.sceneBlock(d, source, scene ?? undefined)
  }

  /**
   * 這一行補記過，而且補記的那一筆還在。撤銷掉的不算：那一行回來，可以再補記。
   * 補記幾次都是同一個指令 id，所以看它寫的（自己沒有寫能撤銷的，就看後續）有沒有一個沒撤銷的
   */
  private recordedAgain(ctx: ModuleContext, eventId: string): boolean {
    const events = ctx.state.events
    if (!events.some((x) => x.type === 'recorded_again' && x.payload.eventId === eventId)) return false
    const key = `${AGAIN_PREFIX}${eventId}`
    const undone = new Set(events.filter((x) => x.type === 'undone').map((x) => x.payload.eventId))
    const undoable = (x: GameEvent) => isShown(x) && !!this.eventDef(x.type)?.undo
    const own = events.filter((x) => x.causedBy === key && !x.origin && undoable(x))
    const made = own.length ? own : events.filter((x) => x.origin === key && undoable(x))
    return !made.length || made.some((x) => !undone.has(x.id))
  }

  /** 這一行現在能不能補記；不能時回傳原因 */
  againBlocker(ctx: ModuleContext, eventId: string): string | null {
    const e = ctx.state.events.find((x) => x.id === eventId)
    const cmd = this.againCommand(e)
    if (!e || !cmd) return '這一行不能補記'
    if (e.turn !== ctx.state.turn) return '只能補記最新一輪的'
    if (this.recordedAgain(ctx, e.id)) return '已經補記過了'
    const def = this.command(cmd.type)
    if (!def) return UNKNOWN_COMMAND
    const r = this.scoped('read', () => this.check(ctx, def, cmd, true))
    return r.ok ? null : r.reason
  }

  // ---- 本輪狀態變化（01 章 §4.4） ----

  /**
   * 把一段事件整理成面板的項目：有摘要且不隱藏的變化、沒有發生或沒有記錄的事、等玩家回答的請求、未記錄的重大決定（舊存檔）；
   * 正文替主角做的重大決定一個一則通知（ADR 0068）；撤銷產生的事件不列出；玩家改過、再記一次之後又照著寫一次的，只列後面那一行。文字是給人看的完整句子（ADR 0007）。
   * 對玩家沒有差別的拒絕（moot；ADR 0071）不列；all：也列（檢視、覆盤用）。可以補記的（same）一律列
   */
  changeLines(ctx: ModuleContext, events: GameEvent[], opts: { all?: boolean } = {}): ChangeLine[] {
    const undone = new Set(ctx.state.events.filter((e) => e.type === 'undone').map((e) => String(e.payload.eventId)))
    // 確認請求的結果（之前輪次的那一行標上「已確認／已拒絕／沒有回答」）
    const outcome = new Map<string, string>()
    for (const e of ctx.state.events) {
      const word = e.type === 'confirmed' ? '已確認' : e.type === 'declined' ? '已拒絕' : e.type === 'confirmation_expired' ? '沒有回答' : null
      if (word) outcome.set(String(e.payload.requestId), word)
    }
    const again = new Set(events.map((e) => e.restates))
    const told = this.toldNotices(ctx, events, undone)
    const out: ChangeLine[] = []
    for (const e of events) {
      if (!e.summary || e.visibility === 'hidden' || e.causedBy?.startsWith(UNDO_PREFIX) || again.has(e.id)) continue
      if (!opts.all && isMoot(e)) continue
      const def = this.eventDef(e.type)
      const line: ChangeLine = {
        eventId: e.id,
        kind: 'change',
        text: e.summary,
        ...(def?.icon ? { icon: def.icon } : {}),
        ...(e.source ? { source: e.source } : {}),
        undoable: false,
        undone: undone.has(e.id),
        ...((e.manual && !e.app) || e.restates ? { manual: true as const } : {}),
      }
      if (e.type === 'command_rejected' && e.payload.same) {
        // 看起來已經記過的（ADR 0068）：補記過就不列（那一筆自己有一行；撤銷掉就再列）；最新一輪、現在還做得到的才給補記
        if (this.recordedAgain(ctx, e.id)) continue
        line.kind = 'rejected'
        if (this.againBlocker(ctx, e.id) === null) line.again = true
      } else if (e.type === 'command_rejected') {
        line.kind = 'rejected'
        // 萃取的（和它引起的後續，ADR 0030）：正文寫了，但沒有記錄；其他：沒有發生
        line.text = `${e.source === 'extraction' || e.origin ? '沒有記錄' : '沒有發生'}：${e.summary}`
      } else if (e.type === 'maybe_missed') {
        // 可能沒記到的（ADR 0069）：補記過就不列；指令現在做不到的只提醒
        if (this.recordedAgain(ctx, e.id)) continue
        line.kind = 'missed'
        line.quote = String(e.payload.quote)
        if (this.againBlocker(ctx, e.id) === null) line.again = true
      } else if (e.type === 'decision_unrecorded') line.kind = 'decision'
      else if (e.type === 'confirmation_requested') {
        const id = (e.payload.request as ConfirmationRequest).id
        if (ctx.state.pending.some((p) => p.id === id)) {
          line.kind = 'pending'
          line.requestId = id
        } else if (outcome.has(id)) line.text = `${e.summary}（${outcome.get(id)}）`
      } else {
        const plan = this.undoCheck(ctx, e.id)
        if ('why' in plan) {
          // 其他的（之前的輪次、時間與擲骰、已經撤銷過的）介面本來就不放按鈕，不用解釋
          if (plan.show) {
            line.undoWhy = plan.why
            if (plan.rewind) line.rewindOnly = true
          }
        } else {
          line.undoable = true
          const also = plan.also.filter(isShown).map((x) => x.summary!)
          if (also.length) line.undoes = also.reverse()
          const same = this.sameAs(ctx, e)
          if (same) line.maybeSame = same
        }
        const notice = told.get(e.id) ?? (e.decision && byStory(e) ? '' : line.undone ? '' : this.noticeOf(ctx, e, false))
        if (notice) line.notice = notice
        if (notice && told.has(e.id)) line.told = true
      }
      out.push(line)
    }
    return out
  }

  /**
   * 分不出是不是同一筆、照扣的付款（ADR 0068 第 4 點）：擁有者在事件上留記號 maybeSame（像哪一筆的事件 id；maybeSameWas：給人看的說法）。
   * 像的那一筆已經撤銷掉、或擁有者說不用了（stillMaybeSame；例：玩家退掉了）時不提醒
   */
  private sameAs(ctx: ModuleContext, e: GameEvent): string | null {
    const id = e.payload.maybeSame
    if (typeof id !== 'string' || this.thisTurn(ctx).undone.has(id)) return null
    const def = this.eventDef(e.type)
    if (def?.stillMaybeSame && !this.scoped('read', () => def.stillMaybeSame!(ctx, e))) return null
    const was = ctx.state.events.find((x) => x.id === id)
    const text = typeof e.payload.maybeSameWas === 'string' ? e.payload.maybeSameWas : was?.summary ? `${was.turn === e.turn ? '這一輪' : `第 ${was.turn} 輪`}的「${was.summary}」` : ''
    return text ? `和${text}可能是同一筆` : null
  }

  /** 擁有者要通知玩家的一句話（EventDef.notice）；沒有時是空字串 */
  private noticeOf(ctx: ModuleContext, e: GameEvent, told: boolean): string {
    const def = this.eventDef(e.type)
    return def?.notice ? (this.scoped('read', () => def.notice!(e, ctx, told))?.trim() ?? '') : ''
  }

  /**
   * 正文替主角做的重大決定：事件 id → 通知的句子（ADR 0068）。一個決定（同一個萃取指令，含它的後續）一則：
   * 擁有者寫了 notice 的那一行，沒有人寫就是第一行的摘要。那一行撤銷掉就沒有，不由別行頂上
   */
  private toldNotices(ctx: ModuleContext, events: GameEvent[], undone: Set<string>): Map<string, string> {
    const lead = new Map<string, { e: GameEvent; text: string }>()
    for (const e of events) {
      if (!e.decision || !byStory(e) || !e.summary || e.visibility === 'hidden') continue
      const key = e.origin ?? e.causedBy ?? e.id
      // 玩家自己按了補記的不用再通知
      if (isAgain(key)) continue
      const text = this.noticeOf(ctx, e, true)
      const had = lead.get(key)
      if (!had || (text && !had.text)) lead.set(key, { e, text })
    }
    return new Map([...lead.values()].filter(({ e }) => !undone.has(e.id)).map(({ e, text }) => [e.id, text || e.summary!]))
  }

  // ---- 開新局 ----

  /**
   * 開新局的最後一步：依模組順序跑 onNewGame。產生的事件只用來套用，套完就從日誌拿掉——它們是開局狀態的一部分
   * （時間線的根），不是玩家經歷過的事；序號照樣往前走，之後的 id 不會重複。沒有模組要做時什麼都不變
   */
  openGame(ctx: ModuleContext): void {
    this.withCause({ source: 'system' }, () => {
      for (const m of this.modules)
        if (m.onNewGame) this.judge(ctx, emptyResolution(), () => this.withActor(m.id, () => this.scoped('judge', () => m.onNewGame!(ctx))))
    })
    ctx.state.events = []
  }

  // ---- 時間推進 ----

  /** 時間從 span.from 推進到 span.to 之後，跑 tick（依模組順序）。週與月的界線照世界包的曆法 */
  runTicks(ctx: ModuleContext, span: TimeSpan, out: Resolution = emptyResolution()): Resolution {
    if (span.to <= span.from) return out
    const before = ctx.state.events.length
    const crossed = (unit: number) => Math.floor(span.to / unit) > Math.floor(span.from / unit)
    const cal = ctx.world.calendar
    const due: Record<TickHandler['interval'], () => boolean> = {
      on_time_advance: () => true,
      hour: () => crossed(60),
      day: () => crossed(MINUTES_PER_DAY),
      week: () => periodIndex(cal, span.to, 'week') > periodIndex(cal, span.from, 'week'),
      month: () => periodIndex(cal, span.to, 'month') > periodIndex(cal, span.from, 'month'),
    }
    this.withCause({ source: 'system' }, () => {
      // 每一個 tick 是判定的一個步驟：跑完之後執行它引起的訂閱與後續指令（ADR 0012）
      for (const t of this.ticks)
        if (due[t.interval]()) this.judge(ctx, out, () => this.withActor(this.tickOwner.get(t), () => this.scoped('judge', () => t.run(ctx, span, out))))
    })
    out.events.push(...ctx.state.events.slice(before))
    return out
  }

  // ---- 給 AI 與介面 ----

  /** group：萃取分組送時（ADR 0069），別組的片段不給 */
  promptFragments(ctx: ModuleContext, task: TaskId, placement: PromptFragment['placement'], group?: ExtractionGroupId): { id: string; title: string; text: string }[] {
    const out: { id: string; title: string; text: string }[] = []
    const mode = ctx.state.scene?.mode
    for (const f of this.fragments) {
      if (f.placement !== placement || !(f.tasks ?? ['narration']).includes(task)) continue
      // 場景模式的片段只在那個模式中注入（ADR 0014）
      if (f.mode && f.mode !== mode) continue
      if (group && f.group && f.group !== group) continue
      const text = this.scoped('read', () => f.render(ctx, group))
      if (text && text.trim()) out.push({ id: `mod:${f.id}`, title: f.title, text })
    }
    return out
  }

  extractionHints(): ExtractionHint[] {
    return [...this.hints]
  }

  /**
   * 記憶掛點（02 章 §3、ADR 0010），依載入順序。給了 task 時只回傳那個任務的（tasks 省略的只給 narration）；
   * 不給時回傳全部（過濾一律套用，不分任務）。
   */
  memoryHooks(task?: TaskId): { moduleId: string; hook: MemoryHook }[] {
    return this.memHooks.filter((h) => task === undefined || (h.hook.tasks ?? ['narration']).includes(task))
  }

  /** 這種事件進回合紀要時，紀要重要度的下限（EventDef.importance）；沒有寫時 undefined */
  eventImportance(type: string): number | undefined {
    return this.defs.get(type)?.def.importance
  }

  /**
   * 在「只讀」的範圍裡執行 fn（不能擲骰、送後續指令、進出場景模式；ADR 0005）。
   * 給管線呼叫模組的唯讀掛點用（例：記憶掛點），和 prompt 片段、狀態欄一樣。
   */
  readOnly<T>(fn: () => T): T {
    return this.scoped('read', fn)
  }

  /** 狀態欄（03 章）：render 回傳空的群組不列；panel、collapsed 有值才寫（ADR 0030）；tab 一定有（ADR 0035）。只讀 */
  status(ctx: ModuleContext): StatusGroupView[] {
    const layout = this.tabLayout(ctx.world)
    const out: StatusGroupView[] = []
    for (const g of this.groups) {
      const items = this.scoped('read', () => g.render(ctx))
      if (items && items.length)
        out.push({
          id: g.id,
          title: g.title,
          tab: this.tabIn(layout, g.id, g.tab),
          ...(g.icon ? { icon: g.icon } : {}),
          ...(g.panel ? { panel: g.panel } : {}),
          ...(g.collapsed ? { collapsed: true } : {}),
          items,
        })
    }
    return out
  }

  // ---- 分頁（ADR 0035） ----

  /**
   * 分頁清單：模組宣告的（依載入順序，同 id 以先宣告的為準；內建模組宣告預設分頁）加上世界包的 tabs.defs
   * （同 id 逐欄覆蓋、新的接在後面），依 order（預設 100）、同 order 照宣告順序。不管有沒有內容都列；
   * 哪些頁有內容看 Kernel.status / Kernel.panels 每一項的 tab（pipeline 的 statusTabs、personTabs 整理好）。回傳複本
   */
  tabs(world: World): TabView[] {
    return this.tabLayout(world).tabs.map((t) => ({ ...t, ...(t.app ? { app: { ...t.app } } : {}) }))
  }

  /**
   * 世界包 tabs.assign 的問題（內建模組的資料檢查，Kernel.dataProblems 呼叫；ADR 0035「選載的模組」）。
   * 世界包是共用的、模組可以選載：牽涉到沒載入的模組的條目略過，不算問題（和 modules.<id> 一樣）；版面本來就不套用它們（tabLayout、tabIn）。
   * - 群組或面板（鍵）：已載入的 → 看分頁。沒載入的：是目錄裡沒載入的模組的 → 略過；命名空間（id 是「模組 id」或「模組 id.名稱」）
   *   是已載入的模組 → 打錯字；其他：給了目錄時是打錯字（目錄就是全部可能的模組），沒給時當成沒載入的模組的、略過。
   * - 分頁（值）：認得的（已載入的模組宣告、世界包的 defs）→ 沒問題；目錄裡沒載入的模組宣告的 → 略過；其他：給了目錄時不存在，
   *   沒給時略過（分頁 id 是類別、不屬於某個模組，只看已載入的模組分不出打錯字）。值不是字串（World 字面值沒經過清理）一律是問題
   * - 放進裝置（defs 的 app.on；ADR 0052）：同樣的規則；認得的但不是裝置版面、或自己就是裝置 → 問題（版面都當成沒寫）
   */
  private tabProblems(world: World, catalog?: readonly GameModule[]): string[] {
    const layout = this.tabLayout(world)
    const loaded = new Set([...this.groups.map((g) => g.id), ...this.panelDefs.map((p) => p.def.id)])
    const unloaded = (catalog ?? []).filter((m) => !this.has(m.id))
    const elsewhere = new Set(unloaded.flatMap((m) => [...(m.status ?? []).map((g) => g.id), ...(m.panels ?? []).map((p) => p.id)]))
    const elsewhereTabs = new Set(unloaded.flatMap((m) => (m.tabs ?? []).map((t) => t.id)))
    const ownedByLoaded = (id: string) => this.modules.some((m) => id === m.id || id.startsWith(`${m.id}.`))
    const out: string[] = []
    for (const [key, tab] of Object.entries(world.tabs?.assign ?? {})) {
      if (!loaded.has(key)) {
        // 沒載入的模組的群組或面板：略過（連分頁也不看）
        if (elsewhere.has(key) || (catalog === undefined && !ownedByLoaded(key))) continue
        out.push(`分頁的指定：沒有「${key}」這個狀態欄群組或面板`)
      }
      if (typeof tab === 'string' && (layout.known.has(tab) || elsewhereTabs.has(tab) || catalog === undefined)) continue
      out.push(`分頁的指定：「${key}」要放的分頁「${String(tab)}」不存在`)
    }
    for (const raw of world.tabs?.defs ?? []) {
      const on = isTabDef(raw) ? tabAppOf(raw.app)?.on : undefined
      if (on === undefined) continue
      const to = layout.tabs.find((t) => t.id === on)
      if (layout.tabs.find((t) => t.id === raw.id)?.layout === 'device') out.push(`分頁「${raw.id}」是裝置，不能再放進別的裝置`)
      else if (to && to.layout !== 'device') out.push(`分頁「${raw.id}」要放進的「${on}」不是裝置的分頁`)
      else if (!to && !elsewhereTabs.has(on) && catalog !== undefined) out.push(`分頁「${raw.id}」要放進的裝置「${on}」不存在`)
    }
    return out
  }

  private tabLayout(world: World): TabLayoutResolved {
    const defs = this.tabDefs.map((d) => ({ ...d }))
    // 世界包的（World 字面值可能沒經過清理：不合格的略過）
    for (const raw of world.tabs?.defs ?? []) {
      if (!isTabDef(raw)) continue
      // 版面只認 apps 與 device、app 要有 on（和世界包的清理一樣）：其他值當成沒寫，不蓋掉模組宣告的
      const { layout, app, ...d } = raw
      const put = tabAppOf(app)
      const own = { ...(isLayout(layout) ? { layout } : {}), ...(put ? { app: put } : {}) }
      const at = defs.findIndex((x) => x.id === d.id)
      if (at >= 0) defs[at] = { ...defs[at]!, ...d, ...own }
      else defs.push({ ...d, ...own })
    }
    // sort 是穩定的：同 order 照宣告順序
    // 放得進裝置的才寫 app：on 是載入的裝置分頁、自己不是裝置（ADR 0052）
    const devices = new Set(defs.filter((d) => d.layout === 'device').map((d) => d.id))
    const tabs = defs
      .map((d): TabView => {
        const app = d.layout === 'device' ? undefined : tabAppOf(d.app)
        return {
          id: d.id,
          title: d.title,
          ...(d.icon ? { icon: d.icon } : {}),
          order: typeof d.order === 'number' && Number.isFinite(d.order) ? d.order : TAB_ORDER,
          ...(isLayout(d.layout) ? { layout: d.layout } : {}),
          ...(app && devices.has(app.on) ? { app } : {}),
        }
      })
      .sort((a, b) => a.order - b.order)
    const known = new Set(tabs.map((t) => t.id))
    const assign: Record<string, string> = {}
    for (const [key, tab] of Object.entries(world.tabs?.assign ?? {})) if (typeof tab === 'string' && known.has(tab)) assign[key] = tab
    return { tabs, known, assign }
  }

  /** 一個群組或面板放在哪一頁：世界包的改放（指到認得的分頁時）→ 自己指定的 → 預設分頁 */
  private tabIn(layout: TabLayoutResolved, id: string, own: string | undefined): string {
    return (Object.hasOwn(layout.assign, id) ? layout.assign[id] : undefined) ?? own ?? DEFAULT_TAB_ID
  }

  // ---- 內建模組 ----

  /** 主角的重大決定與確認請求、被拒絕的嘗試、撤銷、場景模式的進出：任何世界觀都需要，由 kernel 自己擁有 */
  private builtin(): GameModule {
    const k = this
    const requestOf = (e: GameEvent) => e.payload.request as ConfirmationRequest
    const removePending = (state: GameState, e: GameEvent) => {
      state.pending = state.pending.filter((p) => p.id !== e.payload.requestId)
    }
    return {
      id: KERNEL_MODULE_ID,
      name: '核心機制',
      tier: 'core',
      chapter: '01 章 §3.4、§3.6、§4.4、§7',
      // 預設分頁（ADR 0035）。世界包分頁設定的檢查由 Kernel.dataProblems 直接呼叫 tabProblems（要帶模組目錄）
      tabs: [DEFAULT_TAB],
      events: {
        confirmation_requested: {
          reduce: (state, e) => void state.pending.push(structuredClone(requestOf(e))),
          summary: (e) => `需要確認：${requestOf(e).title}`,
          icon: 'question',
        },
        confirmed: { reduce: removePending, summary: (e) => `確認：${String(e.payload.title)}`, icon: 'check' },
        declined: { reduce: removePending, summary: (e) => `拒絕：${String(e.payload.title)}`, icon: 'close' },
        /** 沒有回答（只活一輪）：{ requestId, title }。和拒絕分開，不帶劇情意義：沒有摘要、不進判定摘要，原本那一行標「沒有回答」 */
        confirmation_expired: { reduce: removePending },
        /** 只有舊存檔才有（ADR 0068 之前）：正文寫了主角的重大決定、未記錄：{ text, commandId?, type? } */
        decision_unrecorded: { reduce: () => {}, summary: (e) => `正文寫了主角的重大決定，未記錄：${String(e.payload.text)}`, icon: 'hand' },
        command_rejected: { reduce: () => {}, summary: (e) => String(e.payload.text), icon: 'warning' },
        /** 撤銷了一個事件：{ eventId, with?, restore? }。with：跟著哪一個事件一起撤的；restore：把那個決定改過的地方改回去（ADR 0070） */
        undone: { reduce: (state, e) => void (e.payload.restore && revert(state, e.payload.restore as Edit[])) },
        /** 覆盤（ADR 0069）：正文寫了、這一輪沒有記到的一件：{ text, quote, command? }。只是提醒，不改狀態 */
        maybe_missed: { reduce: () => {}, summary: (e) => `可能沒記到：${String(e.payload.text)}`, icon: 'question' },
        /** 玩家按了補記：{ eventId }，那一行「沒有再記」或「可能沒記到」的事件 */
        recorded_again: { reduce: () => {} },
        /** 進入場景模式：{ scene: ActiveScene, label }（ADR 0014）。引擎判定或玩家的決定，不能撤銷 */
        scene_started: {
          reduce: (state, e) => void (state.scene = structuredClone(e.payload.scene as ActiveScene)),
          summary: (e) => `開始：${String(e.payload.label)}`,
          icon: 'play',
        },
        /** 結束場景模式：{ scene, label, reason? }（玩家停止、中斷、換成別的模式） */
        scene_ended: {
          reduce: (state) => void delete state.scene,
          summary: (e) => `結束：${String(e.payload.label)}${e.payload.reason ? `（${String(e.payload.reason)}）` : ''}`,
          icon: 'flag',
        },
        /** 事件訂閱或後續指令連鎖太深而停止（ADR 0012）：{ subscription?, module?, event?, type?, command?, by?, gen }。除錯用，不顯示 */
        subscription_halted: { reduce: () => {}, hidden: true },
        /**
         * 一輪最後的背景工作（管線的整理記憶）失敗：{ job, reason, fails }（job：工作的鍵；fails：連續第幾次失敗）。
         * 不改狀態、不顯示；管線從事件日誌推算下一次什麼時候再試（退避，ADR 0026），所以存讀檔、分支、重播都一致
         */
        upkeep_failed: { reduce: () => {}, hidden: true },
        /** 玩家改了開關：{ id, label, on, default }。只存和預設不同的 */
        switch_set: {
          reduce(state, e) {
            const { id, on } = e.payload as { id: string; on: boolean }
            const set = { ...(state.modules[SWITCHES_KEY] as Record<string, boolean> | undefined) }
            if (on === e.payload.default) delete set[id]
            else set[id] = on
            if (Object.keys(set).length) state.modules[SWITCHES_KEY] = set
            else delete state.modules[SWITCHES_KEY]
          },
          summary: (e) => `${String(e.payload.label)}：${e.payload.on ? '開' : '關'}`,
          icon: 'sliders',
        },
      },
      commands: [
        {
          type: 'set_switch',
          tier: 1,
          description: '打開或關掉這一局的開關',
          label: '改開關',
          params: { id: '開關的 id', on: 'true 或 false' },
          sources: ['ui'],
          instant: true,
          unlisted: true,
          validate(_ctx, cmd) {
            if (!k.switchDefs.has(cmd.params.id as string)) return { ok: false, severity: 'reject', reason: '沒有這個開關' }
            if (typeof cmd.params.on !== 'boolean') return { ok: false, severity: 'reject', reason: '開關只能開或關' }
            return { ok: true }
          },
          resolve(ctx, cmd) {
            const def = k.switchDefs.get(cmd.params.id as string)!
            const on = cmd.params.on as boolean
            if (ctx.isOn(def.id) !== on) ctx.emit('switch_set', { id: def.id, label: def.label, on, default: def.default })
          },
        },
        {
          type: 'answer',
          tier: 1,
          description: '回答確認請求',
          label: '回答確認',
          params: { requestId: '確認請求的 id', answer: 'confirm 或 decline' },
          // 只有玩家能回答：介面的確認卡，或意圖解析從玩家這一輪的話解析出的回答（ADR 0008）。用法寫在意圖解析的「等玩家回答的事」
          sources: ['ui', 'intent'],
          unlisted: true,
          validate(ctx, cmd) {
            if (!ctx.state.pending.some((p) => p.id === cmd.params.requestId)) return { ok: false, severity: 'reject', reason: '這個確認請求已經不在了' }
            if (cmd.params.answer !== 'confirm' && cmd.params.answer !== 'decline') return { ok: false, severity: 'reject', reason: '回答只能是確認或拒絕' }
            return { ok: true }
          },
          resolve(ctx, cmd, out) {
            const req = ctx.state.pending.find((p) => p.id === cmd.params.requestId)!
            if (cmd.params.answer === 'confirm') {
              ctx.emit('confirmed', { requestId: req.id, title: req.title })
              out.facts.push(`玩家確認：${req.title}`)
              k.run(ctx, [req.command], out, { cmd: req.command, source: cmd.source })
            } else {
              ctx.emit('declined', { requestId: req.id, title: req.title, command: req.command })
              out.facts.push(`玩家拒絕：${req.title}`)
              const def = k.command(req.command.type)
              if (def?.declined)
                k.withActor(k.handlers.get(req.command.type)?.module, () =>
                  k.withCause({ commandId: req.command.id, source: cmd.source }, () => k.scoped('judge', () => def.declined!(ctx, req.command, out))),
                )
            }
          },
        },
        {
          // 結束進行中的場景模式（ADR 0014）：主角的叫停一律被尊重（17 章 §5.1）；引擎的中斷也可以。正文寫的不算
          type: 'end_scene',
          tier: 1,
          description: '結束進行中的場景（玩家說要停下來、離開、結束）',
          label: '結束場景',
          params: { reason: '一句原因（可省略）' },
          sources: ['ui', 'intent', 'system', 'director'],
          // 場景的開始與結束在寫正文之前決定：正文寫的「結束」不算（萃取送來時拒絕）
          judged: true,
          scenes: true,
          resolve(ctx, cmd) {
            const reason = String(cmd.params.reason ?? '').trim()
            ctx.scene.exit(reason || (cmd.source === 'ui' || cmd.source === 'intent' ? '玩家停止' : ''))
          },
        },
        {
          type: 'undo',
          tier: 1,
          description: '撤銷一項變化',
          label: '撤銷',
          unlisted: true,
          params: { eventId: '事件 id' },
          sources: ['ui'],
          validate(ctx, cmd) {
            const why = k.undoBlocker(ctx, String(cmd.params.eventId))
            return why ? { ok: false, severity: 'reject', reason: why } : { ok: true }
          },
          resolve(ctx, cmd) {
            const e = ctx.state.events.find((x) => x.id === cmd.params.eventId)!
            const plan = k.undoCheck(ctx, e.id) as Exclude<UndoPlan, NoUndo>
            // App 裡做的事每個分支都有，撤銷它也一樣
            k.withCause({ commandId: `${UNDO_PREFIX}${e.id}`, source: 'ui', ...(e.manual ? { manual: true } : {}) }, () => {
              if (plan.edits) {
                for (const x of plan.also) ctx.emit('undone', { eventId: x.id, with: e.id })
                ctx.emit('undone', { eventId: e.id, restore: plan.edits })
                return
              }
              // 後來的先撤：每一個都看當下還能不能撤（canUndo），不能的留著
              for (const x of [...plan.also, e]) {
                const undo = k.eventDef(x.type)?.undo
                if (typeof undo !== 'function' || (x !== e && k.ownerRefusesUndo(ctx, x) !== null)) continue
                undo(ctx, x)
                ctx.emit('undone', { eventId: x.id, ...(x === e ? {} : { with: e.id }) })
              }
            })
          },
        },
        {
          // 看起來已經記過、沒有再記的，玩家說是另外一筆（ADR 0068）；覆盤說可能沒記到的，玩家說要記（ADR 0069）：照原本那個指令再記一次，和萃取自己記的一樣（可以撤銷）
          type: 'record_again',
          tier: 1,
          description: '補記一筆沒有再記的',
          label: '補記',
          unlisted: true,
          params: { eventId: '事件 id' },
          sources: ['ui'],
          validate(ctx, cmd) {
            const why = k.againBlocker(ctx, String(cmd.params.eventId))
            return why ? { ok: false, severity: 'reject', reason: why } : { ok: true }
          },
          resolve(ctx, cmd, out) {
            const e = ctx.state.events.find((x) => x.id === cmd.params.eventId)
            const again = k.againCommand(e)!
            const n = out.rejected.length
            k.run(ctx, [again], out, null)
            if (out.rejected.length === n) ctx.emit('recorded_again', { eventId: e!.id })
          },
        },
      ],
      actions: [
        {
          // 場景模式中常駐的「結束」按鈕（17 章 §5.1）
          id: 'end_scene',
          label: (ctx) => `結束${k.sceneLabel(ctx.state.scene?.mode)}`,
          command: 'end_scene',
          icon: 'flag',
          order: 1000,
        },
      ],
      status: [
        {
          // 進行中的場景模式（一般正文時不顯示）；模式自己的數值由登錄它的模組另外顯示
          id: 'scene',
          title: '場景',
          icon: 'play',
          order: 5,
          render(ctx) {
            const sc = ctx.state.scene
            if (!sc) return null
            const who = sc.participants.map((id) => k.personLabel(ctx, id))
            return [
              { label: '模式', text: k.sceneLabel(sc.mode), hint: `從第 ${sc.turn} 輪開始，已經 ${formatDuration(Math.max(0, ctx.state.time - sc.since))}` },
              ...(who.length ? [{ label: '參與', text: who.join('、') }] : []),
            ]
          },
        },
      ],
    }
  }
}
