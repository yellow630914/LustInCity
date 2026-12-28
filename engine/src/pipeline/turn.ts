// 一輪的完整流程（01 章 §4）：意圖解析 → 判定 → 檢索 → 敘事 → 萃取 → 記帳 →（到期時）整理記憶。
// 任何一步失敗都會把狀態還原到這一輪開始前，不留下半套結果。
//
// 一輪的每一步都寫成事件（01 章 §5.3：LLM 的輸出以事件 payload 保存）：
//   turn_started → intent_parsed → （判定的事件）→ turn_resolved → narration_written →（場景的側欄）side_written → extraction_parsed → （萃取的事件）→ record_written
//   →（到期時）chapter_summarized、facts_tidied、npc_facts_merged（整理記憶，pipeline/maintain.ts；失敗只有警告與 upkeep_failed，不還原這一輪）
// 執行前請玩家挑做法（CommandHandler.choose，ADR 0056 §2；pipeline/choice.ts）：寫 turn_started、intent_parsed 之前停下來問，挑的跟著指令寫進事件。
// Swipe（01 章 §5.2）：
// - 重生成正文：在 turn_resolved 之後分出新分支，判定事件原樣沿用（不重擲骰），只重跑敘事、萃取、記帳。
// - 重新判定：在這一輪開始前分出新分支，用同樣的輸入重跑整輪。
// 原本的版本留在原分支，可以切回去（switchVersion）。
// 玩家手動改過的資料（GameEvent.manual；pipeline/changes.ts 的 runInstant，ADR 0046 §2）不屬於某一版：
//   上面每一種重來都會保留，新的正文與萃取看到的是改過的資料。
// 回到這一輪之前（ADR 0040，rewindTurn）：在最新一輪開始前（重新判定分出的同一個位置）分出新分支，不重跑、不呼叫 AI；
//   狀態回到這一輪開始前。任何一輪都適用（玩家輸入、介面動作、地圖移動、安靜的一輪）；原本那一輪留在原分支。
// 再記一次（ADR 0060，reextractTurn）：在最新一輪的 narration_written（有側欄時是 side_written）之後分出新分支，正文、側欄與版本 id 不變，只重跑萃取、記帳、整理記憶。
//   沒記到就整個退回原狀。同一版正文的記錄以最新的那一份為準（switchVersion）。
// 地點動作的按鈕（ADR 0013，pipeline/actions.ts 的 runAction）：intent: false，不做意圖解析，只判定按鈕的 L1 指令；
//   turn_started 記下 intent: false，重新判定時照樣跳過。
// 玩家沒有打字、只用介面送了指令（確認卡的「確認／拒絕」等；ADR 0043、M5-WB-02）：同樣不做意圖解析，turn_started 記下 intent: false。
// 面板的按鈕（ADR 0030，pipeline/panels.ts 的 runStaged）：排進下一輪的介面指令帶 label；意圖解析的 prompt 多一段
//   「玩家這一輪已經用介面做的事」（不再為這些事產生指令）；turn_started 記下 labels，重新判定時照樣帶。
// 玩家的話放在參數裡（ADR 0044 §2、INV-73）：玩家沒有打字、介面指令帶了話（CommandHandler.input）時，那句話就是這一輪的輸入，
//   照常做意圖解析（turn_started 的 input 就是那句話；重新判定照樣）。只按了按鈕、沒有話的一輪照舊不做（ADR 0043）。
//   帶的話與打的字都有時，用換行接起來（帶的話在前）當這一輪的輸入（M6 審查建議-1）；意圖解析的「已經排好」說明多一句：
//   話裡提到的其他行動照常產生指令（M6-WB-02）。
// 場景模式（ADR 0014）：判定摘要帶目前的模式（brief.sceneMode）；模式中的每一輪由 resolveCommands 跑模式的 turn。
// 一輪開始前先做的事（貢獻點 turnFirst，ADR 0062）：模組給的介面指令排在最前面，記進 turn_started.commands（重新判定照它重跑，不再問一次）。
//   有這種事的一輪一定做意圖解析（那件事帶著玩家說過的話），所以也不是安靜的一輪。
// 隔空往來的人（貢獻點 remotePeople，ADR 0062）：判定摘要另外帶 remote（不在身邊）。
// 場景的側欄（SceneModeDef.side，ADR 0051；pipeline/side.ts）：正文寫好之後和萃取同時送，兩個都結束才往下；沒寫出來不影響這一輪。
// 安靜的一輪（ADR 0038 §5、INV-59；pipeline/map.ts 的 runTravel）：intent: false 時才有效。判定照舊；判定完之後沒有進行中的
//   場景模式、沒有被拒絕的行動、沒有等玩家確認的事、沒有劇情鉤子（含上一輪帶過來的）時，不呼叫正文與萃取，
//   正文由引擎照判定摘要寫成系統紀錄（NarrativeEntry.quiet）。
//   turn_started 記下 quiet：重新判定沿用（照新的判定再決定一次）；重生成正文一律寫真正的正文並萃取。

import { errorBrief, errorDetail, type ErrorNote } from '../ai/errors'
import type { GameEvent, NarrativeBrief, NarrativeEntry, StoryHook, TurnRecord } from '../core/types'
import type { Command, ConfirmationRequest } from '../core/types'
import type { ChangeLine } from '../kernel/types'
import type { ComposedPrompt } from '../prompts/compose'
import { bookkeep } from './bookkeep'
import { turnChanges, unlistedChanges } from './changes'
import { askChoices, choiceLog, type ChoiceCallbacks } from './choice'
import { scanTextFor, stageOf } from './context'
import { inTurn, whilePlaying } from './crowd'
import { extract, type Extraction } from './extract'
import { parseIntent } from './intent'
import { maintainMemory, memoryDue } from './maintain'
import { narrate } from './narrate'
import { resolveCommands } from './resolve'
import { lostEdits, restateEdits, standingEdits, undoneAgain, undoneIn } from './restate'
import type { Session } from './session'
import { emit, locationName, moduleCtx } from './session'
import { writeSide, type SideCallbacks } from './side'
import { allEvents, checkpoint, forkAt, lineageOf, rememberSnapshot, rollback, switchBranch, syncTimeline, type Branch } from './timeline'

/**
 * choice：等玩家挑怎麼做（要問時才有；介面送的在 intent 之前，意圖解析的在它之後）。
 * memory：一輪的最後整理記憶（章節摘要、已知事實的整理、人物筆記的整理；有東西到期時才有這個階段）
 */
export type TurnStage = 'intent' | 'choice' | 'resolve' | 'narration' | 'extraction' | 'bookkeeping' | 'memory'

export interface TurnCallbacks extends SideCallbacks, ChoiceCallbacks {
  onStage?: (stage: TurnStage) => void
  /** 正文串流 */
  onText?: (delta: string) => void
}

/** 介面直接送出的指令（不經意圖解析），例：回答確認請求、地點按鈕、面板的按鈕。來源一律是 ui */
export interface CommandInput {
  type: string
  params?: Record<string, unknown>
  /**
   * 給人看的標籤（面板按鈕排進下一輪時的小標籤，例：「記一筆：買牛奶」；ADR 0030）。意圖解析的 prompt 用它告訴 AI
   * 玩家這一輪已經用介面做了什麼；省略時用指令的名稱
   */
  label?: string
}

export interface TurnOptions extends TurnCallbacks {
  /**
   * 這一輪先執行的介面指令（在意圖解析的指令之前判定）。模組要先做的事（firstCommands）排在最前面（ADR 0062）
   */
  commands?: CommandInput[]
  /**
   * false：不做意圖解析，只判定介面的指令（地點動作的按鈕，ADR 0013；用 runAction）。
   * input 仍然是「玩家這一輪的行動」（給正文與萃取看，例：按鈕上的字）。
   * 省略時：input 是空白、又有 commands（玩家沒打字，只按了確認卡之類的按鈕）也不做意圖解析（ADR 0043）；
   * 例外：commands 帶了玩家的話（CommandHandler.input）時，那句話就是這一輪的輸入，照常解析（ADR 0044 §2、INV-73）；
   * 又有打字時，帶的話在前、打的字在後，用換行接起來（M6 審查建議-1）
   */
  intent?: boolean
  /**
   * 安靜的一輪（ADR 0038 §5）：只在 intent: false 時有效。判定照舊；判定完之後沒有進行中的場景模式、沒有被拒絕的行動、
   * 沒有等玩家確認的事、沒有劇情鉤子（含上一輪帶過來的；而且判定摘要有事實）時，不呼叫正文與萃取，正文由引擎照判定摘要寫成系統紀錄
   */
  quiet?: boolean
  /**
   * 按按鈕時輸入框裡的字：這件事怎麼做（ADR 0082）。只在 intent: false 時有效：接在按鈕的字後面給正文與萃取，不另外解析成別的行動。
   * 有寫就一定寫正文（不是安靜的一輪）
   */
  note?: string
}

/** 按鈕的字與怎麼做接成這一輪的輸入 */
const withNote = (label: string, note: string) => (note ? `${label}：${note}` : label)

/** 安靜的一輪的結束原因（TurnResult.stopReason、narration_written 的 stopReason） */
export const QUIET_STOP_REASON = 'quiet'

/** 安靜的一輪的正文：判定摘要的 carried 與 facts 依序，每句補上句號，一句一行（引擎組的，不呼叫 AI） */
export function quietBody(brief: Pick<NarrativeBrief, 'carried' | 'facts'>): string {
  return [...(brief.carried ?? []), ...brief.facts]
    .map((f) => f.trim())
    .filter(Boolean)
    .map((f) => (/[。！？!?…」』]$/.test(f) ? f : `${f}。`))
    .join('\n')
}

/** 安靜的一輪沒有正文的 prompt：空的 ComposedPrompt（TurnResult.prompts.narration 的型別不變） */
function emptyPrompt(): ComposedPrompt {
  return { system: '', user: '', pack: { memory: [], recent: [], stoppedAt: {}, covered: [], protectedTokens: 0, totalTokens: 0, warnings: [] } }
}

export interface TurnResult {
  turn: number
  /** 這一版正文的 id（Swipe 後各版本不同；插圖以它為鍵） */
  versionId: string
  /** 這一版所在的分支 */
  branchId: string
  body: string
  brief: NarrativeBrief
  record: TurnRecord
  warnings: string[]
  /** 沒有發生的行動（意圖與萃取被拒絕的指令） */
  rejected: string[]
  /** 這一輪提出（或再次提出）、等待玩家確認的請求；所有未回答的在 state.pending */
  pending: ConfirmationRequest[]
  /** 本輪狀態變化（01 章 §4.4）；撤銷之後用 turnChanges 重新取 */
  changes: ChangeLine[]
  /** 沒有列進 changes 的拒絕（kernel 的 moot；ADR 0071）：對玩家沒有差別，只給「檢視」看。有才有 */
  unlisted?: string[]
  /** 安靜的一輪（ADR 0038 §5）：正文是引擎寫的系統紀錄，沒有呼叫正文與萃取。介面以系統紀錄的樣式顯示 */
  quiet?: boolean
  /**
   * 除錯用：這一輪送出的 prompt（重生成正文時沒有意圖解析）。萃取拆成多個請求時 extraction 是第一個。
   * 安靜的一輪沒有送正文：narration 是空的（system、user 都是空字串），沒有 extraction。再記一次也沒有送正文，narration 是空的。
   * side：場景的側欄（有送才有）
   */
  prompts: { intent?: ComposedPrompt; narration: ComposedPrompt; extraction?: ComposedPrompt; side?: ComposedPrompt }
  /** 萃取拆成多個請求時（AiConfig.extractionSplit），每個請求的 prompt（ADR 0007） */
  extractionPrompts?: ComposedPrompt[]
  /** 這一輪最後整理記憶時送出的 prompt（章節摘要、已知事實的整理、人物筆記的整理），依送出順序；有送出才有 */
  memoryPrompts?: ComposedPrompt[]
  /**
   * 除錯紀錄：這一輪接住、只以警告呈現的錯誤的原文（萃取、整理記憶；AI 服務回傳的英文、request_id 都在這裡）。
   * 警告（warnings）裡只有給玩家看的簡短中文（M2-WB-08、ADR 0032）；準備選項時模組出的錯（pipeline/choice.ts）也在這裡。有才有
   */
  errors?: ErrorNote[]
  stopReason: string
}

/** Swipe 版本（01 章 §5.2）：同一輪、同一個起點的各版正文 */
export interface TurnVersion {
  versionId: string
  /** 這一版的記錄所在的分支（再記過的話是最新那一份的） */
  branchId: string
  /** 第幾版（1 起，依產生順序） */
  index: number
  /**
   * original：原本那一版；regenerate：重生成正文；rejudge：重新判定；
   * rewind：倒回（rewindTurn）之後在新分支重新玩的這一輪（輸入可能和原本那一版不同，ADR 0040）。
   * 再記一次不是新的版本（正文沒有變），不另外列
   */
  kind: 'original' | Exclude<NonNullable<Branch['reason']>, 'reextract'>
  current: boolean
}

export function runTurn(s: Session, input: string, opts: TurnOptions = {}): Promise<TurnResult> {
  return whilePlaying(s, () => fullTurn(s, input, opts))
}

async function fullTurn(s: Session, input: string, opts: TurnOptions): Promise<TurnResult> {
  syncTimeline(s)
  const saved = checkpoint(s)
  try {
    return await playTurn(s, input.trim(), opts)
  } catch (err) {
    rollback(s, saved)
    throw err
  }
}

/** 一輪的起點與判定（目前分支上的最新一輪） */
interface TurnMarks {
  turn: number
  started: GameEvent
  resolved?: GameEvent
  written?: GameEvent
  /** 正文之後和它一起寫的最後一個事件（側欄；沒有側欄時就是正文）：再記一次從這裡之後分出 */
  told?: GameEvent
  /**
   * 這一輪開始前最後一個事件的序號（重新判定從這裡分出；turnVersions 用它認同一輪的不同版本）。
   * 跳過玩家手動改資料的事件：它們每個分支都有，算進去的話改過資料之後，舊的版本會從清單裡消失（ADR 0046 §2）
   */
  beforeSeq: number
}

/**
 * 這一輪開始前的狀態重建得出來嗎：turn_started 在時間線的根之後才行。
 * 沒有時間線的舊存檔讀進來時，根是讀檔那一刻（最後一個事件）——根之前的輪次已經被根吃進去，從根分出只會得到讀檔時的狀態
 * （M4 審查建議-2：只有一輪的舊存檔倒回「成功」但狀態沒變）。turn_started 是日誌第一筆時 beforeSeq 退回根的序號，
 * 所以不能用 beforeSeq 判斷
 */
const rebuildable = (s: Session, m: TurnMarks) => m.started.seq > s.timeline.root.seq

function marksOf(s: Session, events: GameEvent[], turn: number): TurnMarks | null {
  let i = -1
  for (let k = events.length - 1; k >= 0; k--) {
    const e = events[k]!
    if (e.type === 'turn_started' && e.payload.turn === turn) {
      i = k
      break
    }
  }
  if (i < 0) return null
  const after = events.slice(i)
  const written = after.find((e) => e.type === 'narration_written')
  return {
    turn,
    started: events[i]!,
    resolved: after.find((e) => e.type === 'turn_resolved'),
    written,
    told: after.find((e) => e.type === 'side_written' && e.turn === turn && !e.manual) ?? written,
    beforeSeq: events.slice(0, i).filter((e) => !e.manual).at(-1)?.seq ?? s.timeline.root.seq,
  }
}

/**
 * 介面指令帶的玩家的話（CommandHandler.input；ADR 0044 §2、INV-73）：依順序，那個參數去頭尾空白後是非空字串的，用換行接起來。
 * 沒有時是空字串
 */
export function commandWords(s: Session, commands: readonly CommandInput[]): string {
  return commands
    .flatMap((c) => {
      const key = s.kernel.command(c.type)?.input
      const v = key === undefined ? undefined : c.params?.[key]
      return typeof v === 'string' && v.trim() ? [v.trim()] : []
    })
    .join('\n')
}

/**
 * 某一輪（預設最新一輪）玩家自己打的字：不含介面指令帶的話（commandWords）、按鈕上的字。沒有打字、找不到那一輪時是空字串。
 * 介面在「回到這一輪之前」之後放回輸入框用（倒回之前呼叫）
 */
export function typedInput(s: Session, turn = s.state.turn): string {
  const p = s.state.events.filter((e) => e.type === 'turn_started' && e.turn === turn).at(-1)?.payload
  if (typeof p?.note === 'string') return p.note
  if (!p || p.intent === false || p.pressed === true) return ''
  const input = String(p.input ?? '')
  const words = commandWords(s, ((p.sent ?? p.commands) as Command[] | undefined) ?? [])
  if (!words) return input
  return input === words ? '' : input.startsWith(`${words}\n`) ? input.slice(words.length + 1) : input
}

/** 貢獻點（ADR 0062；沒有參數、唯讀）：下一輪開始時要先做的一件事（CommandInput），或 null。例：把玩家在一輪之外說過的話寫進故事 */
export const TURN_FIRST_POINT = 'turnFirst'

/** 下一輪開始時會先做的事（貢獻點 turnFirst）：排在介面指令的最前面。介面用它告訴玩家。只讀 */
export function firstCommands(s: Session): CommandInput[] {
  return moduleCtx(s)
    .gather<unknown>(TURN_FIRST_POINT)
    .map((c) => c.value as CommandInput | null)
    .filter((c): c is CommandInput => !!c && typeof c.type === 'string')
    .map((c) => structuredClone(c))
}

/** replay：重新判定（照 turn_started 的介面指令重跑，不再問要先做什麼）；wasPressed：原本那一輪記了 pressed */
async function playTurn(s: Session, typed: string, opts: TurnOptions, replay = false, wasPressed = false): Promise<TurnResult> {
  const warnings: string[] = []
  // 每一輪開始前保存快照（01 章 §5.2）
  rememberSnapshot(s)
  const turn = s.state.turn + 1
  // 要先做的事（ADR 0062）：排在最前面；玩家按的就是那一個時不重複
  const own = opts.commands ?? []
  const first = replay ? [] : firstCommands(s).filter((f) => !own.some((c) => c.type === f.type))
  const commands = [...first, ...own]
  // 有要先做的事時一定做意圖解析：按鈕的一輪也是
  const noIntent = opts.intent === false && !first.length
  // 這時 input 裡接的是按鈕上的字，不是玩家打的：記下來，typedInput 才分得出來
  const pressed = wasPressed || (opts.intent === false && first.length > 0)
  // 玩家直接改資料、App 裡的小動作不是這一輪的行動（ADR 0046 §1、0051）：介面用 runInstant 立刻執行
  const edit = commands.map((c) => s.kernel.command(c.type)).find((d) => d?.instant || d?.app)
  if (edit) throw new Error(`指令「${edit.type}」立刻生效（${edit.instant ? 'instant' : 'app'}），不能排進一輪；用 runInstant`)
  // 這一輪的輸入（ADR 0044 §2、INV-73）：介面指令帶的玩家的話在前、玩家打的字在後，用換行接起來（只有一樣時就是那一樣），
  // 照常做意圖解析：排了帶話的指令又打了字時，意圖解析也看得到帶的話（M6 審查建議-1）。不做意圖解析的一輪（intent: false）照舊：有打字（按鈕上的字）就是打的字。
  // 重新判定：typed 是 turn_started 的輸入（已經接好），原樣用，不再接一次
  const note = replay || opts.intent === false ? (opts.note ?? '').trim() : ''
  const said = replay ? typed : withNote(typed, note)
  const input = replay ? typed : noIntent ? said || commandWords(s, commands) : [commandWords(s, commands), said].filter(Boolean).join('\n')
  const sent: Command[] = commands.map((c, i) => ({
    id: `t${turn}.u${i + 1}`,
    type: c.type,
    params: c.params ?? {},
    source: 'ui',
    tier: s.kernel.command(c.type)?.tier ?? 1,
  }))
  // 執行前要玩家挑做法的（ADR 0056 §2）：挑的併進參數；沒有挑的拿掉。sent 是玩家當初送的，重新判定從它重來（再問一次）
  const choice = choiceLog()
  const asking = () => opts.onStage?.('choice')
  const uiCommands = await askChoices(s, sent, choice, opts, asking)
  const kept = commands.filter((_, i) => uiCommands.some((c) => c.id === sent[i]!.id))
  // 介面指令帶了玩家的話（重新判定照 turn_started 的指令算，結果相同）：意圖解析的「已經排好」說明
  // 多一句「話裡提到的其他行動照常產生指令」（M6-WB-02）
  const spoken = commandWords(s, kept) !== ''
  // 介面指令的標籤（ADR 0030）：有任何一個帶 label 時記進 turn_started（和 commands（有 sent 時是 sent）同順序；沒有 label 的用指令的名稱），重新判定時照樣帶
  const labels = commands.some((c) => typeof c.label === 'string' && c.label.trim()) ? commands.map((c) => commandLabelOf(s, c)) : null
  // 不做意圖解析：地點動作與面板的按鈕（intent: false，ADR 0013、0030）；玩家沒有打字、只用介面送了指令時也不做
  // （確認卡的按鈕，ADR 0043、M5-WB-02）——介面指令就是這一輪的全部行動，沒有話可以解析。記進 turn_started，重新判定時照樣不做。
  // 介面指令帶了玩家的話時 input 已經是那句話（上面），照常解析
  const skip = noIntent || (!input && sent.length > 0)
  // 上一輪萃取階段的判定（推進時間後的 tick、提醒的鉤子）：正文還不知道，這一輪的判定摘要帶入（ADR 0012、0018）
  const carry = carriedFrom(s)
  // 安靜的一輪只在不做意圖解析時有效（ADR 0038 §5）；記進 turn_started，重新判定時照樣帶
  const quietAsked = skip && opts.quiet === true && !note
  emit(s, 'turn_started', { turn, input, commands: uiCommands, ...(uiCommands !== sent ? { sent } : {}), ...(labels ? { labels } : {}), ...(skip ? { intent: false } : {}), ...(quietAsked ? { quiet: true } : {}), ...(pressed ? { pressed: true } : {}), ...(note ? { note } : {}) }, { turn })
  const start = s.state.time
  const scanText = scanTextFor(s, input)

  opts.onStage?.('intent')
  // 玩家在確認卡上回答的請求不再交給意圖解析（避免同一個請求回答兩次）
  const answered = uiCommands.filter((c) => c.type === 'answer').map((c) => String(c.params.requestId))
  // 玩家這一輪已經用介面做的事（回答確認卡的不列，它在「玩家已經回答的事」）：意圖解析不再為這些事產生指令（ADR 0030）
  const staged = kept.flatMap((c) => (c.type === 'answer' ? [] : [commandLabelOf(s, c)]))
  const intent = skip ? null : await parseIntent(s, input, scanText, opts.signal, answered, staged, spoken)
  warnings.push(...(intent?.warnings ?? []))
  const recall = intent?.recall ?? []
  const wanted = await askChoices(s, intent?.commands ?? [], choice, opts, asking, uiCommands)
  warnings.push(...choice.warnings)
  emit(s, 'intent_parsed', { commands: wanted, summary: intent?.summary ?? '', ...(recall.length ? { recall } : {}), ...(skip ? { skipped: true } : {}) })

  opts.onStage?.('resolve')
  // 介面指令（回答確認請求、地點動作）先判定，再判定意圖解析的指令；在場景模式中時跑模式的每一輪（ADR 0014）
  const res = resolveCommands(s, [...uiCommands, ...wanted], { scene: true })
  const rejected = [...choice.notes, ...res.rejected]
  // 確認請求只活一輪（ADR 0008）：之前輪次問的、這一輪玩家沒有回答的，作廢（不是拒絕，不進判定摘要）
  s.kernel.expirePending(moduleCtx(s))
  const hooks = [...carry.hooks, ...res.hooks]
  // 安靜的一輪（ADR 0038 §5）：判定完才知道要不要改寫正文——在場景模式裡（例：偶遇的短場景）、有被拒絕的行動、有等玩家確認的事時寫正文。
  // 有劇情鉤子（這一輪的與上一輪帶過來的：行事曆提醒、累垮、帳單逾期……）時也寫正文：鉤子只給正文，系統紀錄寫不進去，
  // 不寫正文就永遠丟了（行事曆提醒只發一次；04 §6.1「跳過的過程不能真的消失」；M4 審查必修-2）。
  // 判定摘要沒有任何事實時也寫正文（沒有東西可以記成系統紀錄）
  const quiet = quietAsked && !s.state.scene && !rejected.length && !s.state.pending.length && !hooks.length && carry.facts.length + res.facts.length > 0
  const brief: NarrativeBrief = {
    ...stageOf(s),
    location: locationName(s),
    time: s.state.time,
    // 這一輪從幾點開始（WB-2：判定摘要寫「這一輪從幾點到幾點」）
    start,
    ...(carry.facts.length ? { carried: carry.facts } : {}),
    facts: res.facts,
    // 給正文的可發揮方向（行事曆提醒等）：不是已經發生的結果
    ...(hooks.length ? { hooks: hooks.map((h) => h.ai), happened: hooks.map((h) => h.player) } : {}),
    ...(rejected.length ? { rejected } : {}),
    // 這一輪問玩家的事（玩家的話有歧義時才有）：正文停在選擇點，不能寫成已經發生
    ...(s.state.pending.length ? { pending: s.state.pending.map((p) => p.title + (p.summary ? `：${p.summary}` : '')) } : {}),
    // 回想線索（ADR 0010）：正文的記憶檢索用，不寫進判定摘要的文字；重生成正文沿用
    ...(recall.length ? { recall } : {}),
    ...(quiet ? { quiet: true } : {}),
  }
  emit(s, 'turn_resolved', { brief })
  // 介面送的指令被拒絕（例：確認請求已經不在）不進「本輪狀態變化」面板，改用警告告訴玩家
  const logged = new Set(res.events.filter((e) => e.type === 'command_rejected').map((e) => e.summary))
  for (const t of res.rejected) if (!logged.has(t)) warnings.push(`沒有執行：${t}`)

  return finishTurn(s, { turn, input, brief, rejected, pending: res.pending, warnings, ...(choice.errors.length ? { errors: choice.errors } : {}), ...(intent ? { intentPrompt: intent.prompt } : {}) }, opts)
}

/** 介面指令給人看的標籤：帶了 label 就用它（去頭尾空白），否則用指令的名稱（不出現指令 id） */
function commandLabelOf(s: Session, c: CommandInput): string {
  const label = typeof c.label === 'string' ? c.label.trim() : ''
  return label || s.kernel.commandLabel(c.type)
}

/** 上一輪記帳留給這一輪的判定（record_written 的 carry）；目前分支上最近的一筆紀要是上一輪的才算 */
function carriedFrom(s: Session): { facts: string[]; hooks: StoryHook[] } {
  const e = [...s.state.events].reverse().find((x) => x.type === 'record_written')
  const c = e && e.turn === s.state.turn ? (e.payload.carry as { facts?: string[]; hooks?: (StoryHook | string)[] } | undefined) : undefined
  // 舊存檔的鉤子只有寫給 AI 的那一句
  return { facts: [...(c?.facts ?? [])], hooks: (c?.hooks ?? []).map((h) => (typeof h === 'string' ? { ai: h, player: '' } : h)) }
}

interface Resolved {
  turn: number
  input: string
  brief: NarrativeBrief
  rejected: string[]
  pending: ConfirmationRequest[]
  warnings: string[]
  errors?: ErrorNote[]
  intentPrompt?: ComposedPrompt
}

/**
 * 判定之後：敘事 → 萃取 → 記帳（重生成正文只跑這一段）。
 * 安靜的一輪（brief.quiet）：不呼叫正文與萃取，正文是判定摘要的事實（quietBody），onText 一次送完；記帳沒有萃取（ADR 0038 §5）
 */
async function finishTurn(s: Session, r: Resolved, cb: TurnCallbacks): Promise<TurnResult> {
  const { turn, input, brief } = r
  const quiet = brief.quiet === true
  cb.onStage?.('narration')
  let body: string
  let model = ''
  let stopReason = QUIET_STOP_REASON
  let narrationPrompt: ComposedPrompt
  if (quiet) {
    body = quietBody(brief)
    narrationPrompt = emptyPrompt()
    cb.onText?.(body)
  } else {
    const nar = await narrate(s, input, brief, scanTextFor(s, input), { onText: cb.onText, signal: cb.signal })
    if (nar.stopReason === 'max_tokens') r.warnings.push('正文達到輸出上限而中斷')
    if (!nar.body) throw new Error(`正文是空的（stop: ${nar.stopReason}）`)
    body = nar.body
    model = nar.model
    stopReason = nar.stopReason
    narrationPrompt = nar.prompt
  }
  // 版本 id 在所有分支間唯一（插圖、Swipe 以它為鍵）
  const versionId = `t${turn}v${allEvents(s).filter((e) => e.type === 'narration_written' && e.turn === turn).length + 1}`
  const entry: NarrativeEntry = { turn, versionId, playerInput: input, body, recordId: `rec${turn}`, ...(quiet ? { quiet: true } : {}) }
  emit(s, 'narration_written', { entry, model, stopReason })
  return recordTurn(s, r, { entry, stopReason, prompt: narrationPrompt }, cb)
}

/** 寫好的正文 */
interface Written {
  entry: NarrativeEntry
  stopReason: string
  prompt: ComposedPrompt
}

/**
 * 正文之後：萃取（同時寫場景的側欄）→ 記帳 → 整理記憶（再記一次只跑這一段，側欄不重寫）。
 * again：再記一次（ADR 0060）。沒記到就丟錯（呼叫端退回原狀）；edits：記完之後照玩家改的再寫一次的
 */
async function recordTurn(s: Session, r: Resolved, w: Written, cb: TurnCallbacks, again?: { edits: GameEvent[] }): Promise<TurnResult> {
  const { turn, input, brief, warnings } = r
  const { versionId, body } = w.entry
  const quiet = brief.quiet === true
  const errors: ErrorNote[] = [...(r.errors ?? [])]
  let ex: Extraction | null = null
  let sidePrompt: ComposedPrompt | undefined
  if (!quiet) {
    cb.onStage?.('extraction')
    // 側欄和萃取同時送（材料都是正文剛寫好時的狀態），兩個都結束才寫事件，順序固定
    const reading = extract(s, { brief, body, input }, cb.signal)
    const [read, side] = await Promise.all([reading.then((ok) => ({ ok }), (error: unknown) => ({ error })), again ? null : writeSide(s, { brief, body }, cb)])
    if (side) {
      emit(s, 'side_written', { versionId, ...side.side })
      errors.push(...side.errors)
      sidePrompt = side.prompt
    }
    try {
      if ('error' in read) throw read.error
      ex = read.ok
      if (again && ex.failures.length) throw ex.failures[0]
      warnings.push(...ex.warnings)
      errors.push(...ex.errors)
      const { prompt: _p, raw: _r, warnings: _w, errors: _e, failures: _f, requests: _q, ...parsed } = ex
      emit(s, 'extraction_parsed', parsed)
    } catch (e) {
      if (again) throw e
      // 萃取失敗不影響正文：紀要只用引擎事實。警告只寫簡短中文，原文在除錯紀錄（M2-WB-08）
      warnings.push(`萃取失敗：${errorBrief(e)}`)
      errors.push({ where: '萃取', detail: errorDetail(e) })
    }
  }

  cb.onStage?.('bookkeeping')
  const { record, rejected, pending, warnings: kept, carry } = bookkeep(s, brief, ex, body)
  warnings.push(...kept)
  // carry：萃取階段的判定留給下一輪的判定摘要（ADR 0018）；沒有就不寫
  emit(s, 'record_written', { record, ...(carry.facts.length || carry.hooks.length ? { carry } : {}) })

  // 再記一次：新的記錄動到玩家改過的地方，以玩家改的為準（ADR 0060）
  const stated = again ? restateEdits(s, again.edits) : []
  if (stated.length) warnings.push(`你改過的照你改的留著：${linesOf(stated)}`)

  // 整理記憶（02 章 §2.3、§2.4）：到期才有這個階段；失敗只有警告，這一輪照樣完成
  let memoryPrompts: ComposedPrompt[] = []
  if (memoryDue(s)) {
    cb.onStage?.('memory')
    const m = await maintainMemory(s, cb.signal)
    warnings.push(...m.warnings)
    errors.push(...m.errors)
    memoryPrompts = m.prompts
  }

  const unlisted = unlistedChanges(s, turn)
  return {
    turn,
    versionId,
    branchId: s.state.branchId,
    body,
    brief,
    record,
    warnings,
    rejected: [...r.rejected, ...rejected],
    pending: [...r.pending, ...pending],
    changes: turnChanges(s, turn),
    ...(unlisted.length ? { unlisted } : {}),
    ...(quiet ? { quiet: true } : {}),
    prompts: { ...(r.intentPrompt ? { intent: r.intentPrompt } : {}), narration: w.prompt, ...(ex ? { extraction: ex.prompt } : {}), ...(sidePrompt ? { side: sidePrompt } : {}) },
    ...(ex && ex.requests.length > 1 ? { extractionPrompts: ex.requests.map((q) => q.prompt) } : {}),
    ...(memoryPrompts.length ? { memoryPrompts } : {}),
    ...(errors.length ? { errors } : {}),
    stopReason: w.stopReason,
  }
}

/** 幾個變化寫成一行 */
const linesOf = (events: GameEvent[]) => [...new Set(events.flatMap((e) => (e.summary ? [e.summary] : [])))].join('、')

// ---- Swipe（01 章 §5） ----

/** 最新一輪能不能重生成正文、重新判定；不能時附原因（給介面灰掉按鈕） */
export function swipeState(s: Session): { canRegenerate: boolean; canRejudge: boolean; reason?: string } {
  const m = s.state.turn > 0 ? marksOf(s, s.state.events, s.state.turn) : null
  // 舊存檔：沒有回合事件，或這一輪在時間線的根之前（重建不出這一輪開始前、判定之後的狀態）
  if (!m || !rebuildable(s, m)) return { canRegenerate: false, canRejudge: false, reason: s.state.turn > 0 ? '這一輪是在舊版本存的，不能重來' : '還沒有可以重來的一輪' }
  // 舊存檔：那一輪排的指令現在不能排進一輪了（例：以前的傳訊息），沒辦法照原樣重跑
  const sent = (m.started.payload.sent ?? m.started.payload.commands ?? []) as Command[]
  const gone = sent.some((c) => {
    const d = s.kernel.command(c.type)
    return !d || d.instant || d.app
  })
  if (gone) return { canRegenerate: !!m.resolved, canRejudge: false, reason: '這一輪是在舊版本存的，不能重新判定' }
  return { canRegenerate: !!m.resolved, canRejudge: true, ...(m.resolved ? {} : { reason: '這一輪沒有判定紀錄' }) }
}

/**
 * 重生成正文：判定不變、不重擲骰，只重跑敘事、萃取與記帳（01 章 §3.5、§5.2）。
 * 在最新一輪的 turn_resolved 之後分出新分支；原本的版本保留在原分支。
 */
export function regenerateTurn(s: Session, cb: TurnCallbacks = {}): Promise<TurnResult> {
  return whilePlaying(s, () => regenerate(s, cb))
}

async function regenerate(s: Session, cb: TurnCallbacks): Promise<TurnResult> {
  syncTimeline(s)
  const m = marksOf(s, s.state.events, s.state.turn)
  if (!m?.resolved || !rebuildable(s, m)) throw new Error(swipeState(s).reason ?? '這一輪不能重生成')
  const saved = checkpoint(s)
  try {
    forkAt(s, m.resolved.seq, 'regenerate', m.turn)
    // 安靜的一輪重生成：玩家想看描寫，一律寫真正的正文並萃取（新版本不是安靜的，ADR 0038 §5）
    const { quiet: _quiet, remote: _remote, ...judged } = structuredClone(m.resolved.payload.brief as NarrativeBrief)
    // 判定不變；場景與在場的人照現在的狀態：和原本一樣，除非玩家之後移除了其中的人（ADR 0046 §4：和他的場景跟著結束）
    const brief: NarrativeBrief = { ...judged, ...stageOf(s) }
    const rejected = [...(brief.rejected ?? [])]
    const pending = s.state.pending.filter((p) => p.turn === m.turn)
    return await finishTurn(s, { turn: m.turn, input: String(m.started.payload.input ?? ''), brief, rejected, pending, warnings: [] }, cb)
  } catch (err) {
    rollback(s, saved)
    throw err
  }
}

/** 重新判定：回到最新一輪開始前（快照），用同樣的輸入與介面指令重跑整輪（01 章 §5.2） */
export function rejudgeTurn(s: Session, cb: TurnCallbacks = {}): Promise<TurnResult> {
  return whilePlaying(s, () => rejudge(s, cb))
}

async function rejudge(s: Session, cb: TurnCallbacks): Promise<TurnResult> {
  syncTimeline(s)
  const m = marksOf(s, s.state.events, s.state.turn)
  const can = swipeState(s)
  if (!m || !can.canRejudge) throw new Error(can.reason ?? '這一輪不能重新判定')
  const saved = checkpoint(s)
  try {
    forkAt(s, m.beforeSeq, 'rejudge', m.turn)
    // 介面指令的標籤（ADR 0030）照樣帶回去：重新判定的意圖解析看得到同樣的「玩家這一輪已經用介面做的事」
    const labels = m.started.payload.labels as string[] | undefined
    const commands = (((m.started.payload.sent ?? m.started.payload.commands) as Command[] | undefined) ?? []).map((c, i): CommandInput => ({
      type: c.type,
      params: c.params,
      ...(typeof labels?.[i] === 'string' ? { label: labels[i] } : {}),
    }))
    // 不做意圖解析、安靜的一輪（ADR 0013、0038）照樣帶：安靜與否照新的判定結果再決定一次。
    // 介面指令照 turn_started 原樣重跑：要先做的事已經在裡面，不再問一次（ADR 0062）
    return await playTurn(
      s,
      String(m.started.payload.input ?? ''),
      {
        ...cb,
        commands,
        ...(m.started.payload.intent === false ? { intent: false } : {}),
        ...(m.started.payload.quiet === true ? { quiet: true } : {}),
        ...(typeof m.started.payload.note === 'string' ? { note: m.started.payload.note } : {}),
      },
      true,
      m.started.payload.pressed === true,
    )
  } catch (err) {
    rollback(s, saved)
    throw err
  }
}

// ---- 再記一次（ADR 0060） ----

export interface ReextractState {
  /** 最新一輪能不能再記一次；不能時附原因（給介面灰掉按鈕） */
  can: boolean
  reason?: string
  /** 最新一輪沒有記到（萃取失敗、讀不出來）：介面在那一輪底下顯示一句話與「再記一次」。從事件日誌看，讀檔之後還在 */
  missed: boolean
}

export function reextractState(s: Session): ReextractState {
  const no = (reason: string): ReextractState => ({ can: false, reason, missed: false })
  if (inTurn(s)) return no('這一輪還在進行')
  if (s.state.turn <= 0) return no('還沒有可以記的一輪')
  const m = marksOf(s, s.state.events, s.state.turn)
  if (!m?.resolved || !m.written || m.written.seq <= s.timeline.root.seq) return no('這一輪是在舊版本存的，不能再記一次')
  if ((m.written.payload.entry as NarrativeEntry).quiet) return no('這一輪是系統紀錄，沒有正文可以記')
  // 一句話摘要一定要寫：沒有萃取的結果，或少了這一句，就是沒記到
  const parsed = s.state.events.find((e) => e.seq > m.written!.seq && e.type === 'extraction_parsed')
  return { can: true, missed: !parsed?.payload.narrativeLine }
}

/**
 * 再記一次：正文不變，只重跑萃取、記帳與整理記憶（ADR 0060）。用在那一輪沒記到，或記得不對。
 * 在最新一輪的 narration_written（有側欄時是 side_written）之後分出新分支：原本那份記錄造成的改動（錢、關係、紀要、確認請求、整理記憶……）都不在新分支上，
 * 判定、擲骰、正文與版本 id 是同一批事件。玩家之後改過的資料照樣在，新的記錄動到的以玩家改的為準（restate.ts）。
 * 沒記到（請求失敗、拒答、讀不出來、停止）時丟出那個錯誤，狀態與分支和按之前一樣
 */
export async function reextractTurn(s: Session, cb: TurnCallbacks = {}): Promise<TurnResult> {
  const { can, reason } = reextractState(s)
  if (!can) throw new Error(reason)
  return whilePlaying(s, () => reextract(s, cb))
}

async function reextract(s: Session, cb: TurnCallbacks): Promise<TurnResult> {
  syncTimeline(s)
  const { turn, started, resolved, written, told } = marksOf(s, s.state.events, s.state.turn)!
  const at = told!.seq
  const entry = written!.payload.entry as NarrativeEntry
  const saved = checkpoint(s)
  try {
    const undone = undoneIn(s, turn)
    const before = s.state
    forkAt(s, at, 'reextract', turn).versionId = entry.versionId
    const lost = lostEdits(s, before, at)
    const edits = standingEdits(s, at)
    const { remote: _remote, ...judged } = structuredClone(resolved!.payload.brief as NarrativeBrief)
    const brief: NarrativeBrief = { ...judged, ...stageOf(s) }
    const start = s.state.nextSeq
    const r = await recordTurn(
      s,
      { turn, input: String(started.payload.input ?? ''), brief, rejected: [...(brief.rejected ?? [])], pending: s.state.pending.filter((p) => p.turn === turn), warnings: lost.length ? [`你改在原本那份記錄上的，重新記之後對不上，要的話再改一次：${linesOf(lost)}`] : [] },
      { entry, stopReason: String(written!.payload.stopReason ?? ''), prompt: emptyPrompt() },
      cb,
      { edits },
    )
    const twice = undoneAgain(s, undone, start - 1)
    if (twice.length) r.warnings.push(`你撤銷過的又記了一次，不要的話可以再撤銷：${twice.join('、')}`)
    return r
  } catch (err) {
    rollback(s, saved)
    throw err
  }
}

/** 某一版正文的記錄所在的分支：再記過就是最新那一份的，沒有就是寫那段正文的分支 */
function branchOf(s: Session, written: GameEvent): string {
  const { versionId } = written.payload.entry as NarrativeEntry
  return s.timeline.branches.filter((b) => b.reason === 'reextract' && b.versionId === versionId).at(-1)?.id ?? written.branchId
}

// ---- 回到這一輪之前（ADR 0040） ----

/** 倒回的理由（給介面灰掉按鈕）：可以倒回時 null */
export function canRewind(s: Session): string | null {
  if (s.state.turn <= 0) return '還沒有可以倒回的一輪'
  const m = marksOf(s, s.state.events, s.state.turn)
  // 舊存檔：沒有回合事件，或這一輪的 turn_started 已經在時間線的根裡（沒有時間線的舊存檔），重建不出這一輪開始前的狀態
  if (!m || !rebuildable(s, m)) return '這一輪是在舊版本存的，不能倒回'
  return null
}

/**
 * 回到這一輪之前：在目前分支最新一輪開始前（重新判定分出的同一個位置）分出新分支，不重跑、不呼叫 AI。
 * 狀態整個回到這一輪開始前（輪次、時間、地點、場景模式、各模組狀態、正文與紀要、確認請求……；從快照或根重播事件）；
 * 原本那一輪留在原分支（回傳的 branch.parentId），switchBranch 可以切回去。之後在新分支玩的同一輪和原本那一輪是同一輪的兩個版本
 * （turnVersions：原本的 original、新的 rewind）。
 * 只倒回最新一輪；倒回之後前一輪就是最新一輪，再倒回一次就回到前一輪開始前（每次倒回都分出一個新分支）。
 * 不能倒回時丟出 canRewind 的理由，狀態與分支不變
 */
export function rewindTurn(s: Session): Branch {
  syncTimeline(s)
  const why = canRewind(s)
  if (why) throw new Error(why)
  const m = marksOf(s, s.state.events, s.state.turn)!
  const saved = checkpoint(s)
  try {
    return forkAt(s, m.beforeSeq, 'rewind', m.turn)
  } catch (err) {
    rollback(s, saved)
    throw err
  }
}

/** 某一輪的所有版本（同一個起點的各版正文，依產生順序）。目前分支沒有這一輪時回傳空陣列 */
export function turnVersions(s: Session, turn = s.state.turn): TurnVersion[] {
  const cur = marksOf(s, s.state.events, turn)
  if (!cur) return []
  const all = allEvents(s)
  const onCurrent = new Set(s.state.events.map((e) => e.id))
  const out: TurnVersion[] = []
  for (const n of all) {
    if (n.type !== 'narration_written' || n.turn !== turn) continue
    const m = marksOf(s, lineageOf(s.timeline, all, n.branchId, n.seq), turn)
    if (!m || m.beforeSeq !== cur.beforeSeq) continue
    const branch = s.timeline.branches.find((b) => b.id === n.branchId)
    out.push({
      versionId: (n.payload.entry as NarrativeEntry).versionId,
      branchId: branchOf(s, n),
      index: out.length + 1,
      kind: branch?.turn === turn && branch.reason && branch.reason !== 'reextract' ? branch.reason : 'original',
      current: onCurrent.has(n.id),
    })
  }
  return out
}

/** 切換到某一版正文：換到那一版所在分支的最新狀態（其餘分支保留） */
export function switchVersion(s: Session, versionId: string): void {
  const n = allEvents(s).find((e) => e.type === 'narration_written' && (e.payload.entry as NarrativeEntry).versionId === versionId)
  if (!n) throw new Error(`沒有版本「${versionId}」`)
  if (s.state.events.includes(n)) return
  switchBranch(s, branchOf(s, n))
}
