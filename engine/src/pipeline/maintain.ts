// 整理記憶（02 章 §2.3、§2.4、§6；ADR 0010、0023、0024、0026、0027）：一輪的最後（記帳之後），到期就請 AI（summarization）
// 把回合紀要壓縮成章節摘要、整理已知事實（找出已經不成立與說同一件事的）、照依據改寫主角的身體部位（ADR 0048）、
// 把筆記太多的人物整理得更精簡；模組也可以請它開一份清單（貢獻點 upkeepJobs，ADR 0049 §5）。各自一個請求、並行送出。
//
// - 到不到期由引擎決定（章節：chapterDue；已知事實：factsTidyDue；主角的部位：partsDue；人物：mergeDue）；介面不判斷。
// - 排程（ADR 0026）：
//   - 一輪最多送 UPKEEP_PER_TURN 個請求，依序：章節 → 已知事實 → 主角的部位 → 人物（人物另外最多 MERGE_PER_TURN 個）→ 模組的；沒輪到的下一輪再送。
//   - 已知事實、部位的依據與人物筆記只看上一輪以前的（已經不能撤銷的）：這一輪剛記下的可以撤銷，整理不會先把它併掉。
//   - 失敗（不是 JSON、沒有內容、AI 丟出例外、寫入時丟出例外）只回警告、不丟例外：那一輪照樣完成（runTurn 不會還原）。
//     失敗記成 upkeep_failed（不顯示），同一個工作連續失敗時隔 UPKEEP_BACKOFF 輪再試（2、4、8），不每輪重送；
//     玩家按停止的不算失敗，下一輪再試。各個工作互不影響。
//   - 寫入一個工作的結果要嘛全部成立、要嘛全部退回（kernel.atomic，S-1）。
// - 成功時寫成事件（system 帳）：chapter_summarized、facts_tidied、protagonist_parts_updated、npc_facts_merged。AI 的輸出在 payload，重播不呼叫 AI（INV-36）。
//   事件的順序固定：章節、已知事實、主角的部位，再依人物 id，最後是模組的（和送出、回來的順序無關）。
//   模組的那一種只解析 JSON，交給那個模組自己的指令檢查與寫入（INV-91）。
// - 多長、幾條寫在提示詞（CHAPTER_SPEC、FACT_TIDY_SPEC、PARTS_SPEC、NPC_MERGE_SPEC，和預設提示詞組 summarization 任務的規則）；解析只做結構檢查，
//   文字只截到寬鬆的安全網（CHAPTER_TEXT_MAX、KEY_FACT_TEXT_MAX、FACT_TEXT_MAX、NPC_FACT_TEXT_MAX），不限條數（ADR 0019、0021、0023、0024）。
//   什麼時候送（MERGE_AT、MERGE_PER_TURN、FACT_TIDY_AT、FACT_TIDY_TURNS、UPKEEP_PER_TURN、UPKEEP_BACKOFF）是引擎決定的時機，留在程式。

import { errorBrief, errorDetail, type ErrorNote } from '../ai/errors'
import { parseJsonLoose, withWords } from '../ai/json'
import { BODY_PARTS, bodyPartId, PART_TEXT_MAX, type BodyNote, type BodyPartId, type GameState, type NpcFact } from '../core/state'
import type { ChapterSummary, Command, GameEvent, TurnRecord } from '../core/types'
import {
  activeFactRecords,
  activeFacts,
  bodyChanges,
  CHANGE_DONE,
  CHAPTER_TEXT_MAX,
  chapterDue,
  chapterText,
  descriptionOf,
  FACT_TEXT_MAX,
  factImportance,
  factsStateOf,
  KEY_FACT_TEXT_MAX,
  NPC_FACT_TEXT_MAX,
  partsOf,
  pendingParts,
  personHeadline,
  temporaryLooks,
  type BodyChange,
  type ChapterDue,
  type FactRecord,
  secretTag,
} from '../modules/core'
import type { ComposedPrompt, PromptSection } from '../prompts/compose'
import { formatMemoryDay, formatMemoryTime } from '../world/calendar'
import { buildPrompt } from './context'
import { correctionSections } from './corrections'
import type { Session } from './session'
import { emit, locationName, moduleCtx, personName } from './session'

export interface MaintainResult {
  /** 給玩家看的警告：失敗的只寫簡短中文（errorBrief），不帶 AI 服務回傳的原文（M2-WB-08） */
  warnings: string[]
  /** 除錯紀錄：失敗的工作的錯誤原文（AI 服務回傳的英文、request_id 都在這裡） */
  errors: ErrorNote[]
  /** 這一輪送出的整理記憶 prompt（章節摘要、已知事實的整理、主角的部位、人物筆記的整理），依送出順序。沒有送出時是空的 */
  prompts: ComposedPrompt[]
}

/**
 * 一個人的有效事實超過這個數就請 AI 整理（02 章 §2.4）：什麼時候送整理請求是引擎決定的時機，不是限制 AI 的輸出。
 * 暫定值，白箱後調整
 */
export const MERGE_AT = 12
/** 一輪最多整理幾個人（一輪多幾次 AI 呼叫：成本與等待時間）；沒輪到的下一輪再整理 */
export const MERGE_PER_TURN = 2
/**
 * 整理人物筆記要寫什麼（「要寫的」一段）：整理成幾條、每條多長是對 AI 輸出的要求，寫在這裡（提示詞）；
 * 程式不截條數，每條只截到安全網 NPC_FACT_TEXT_MAX（ADR 0019、0021、0024）。from：整理自哪幾條（整理後事實的時間取它們最晚的，P-5）
 */
export const NPC_MERGE_SPEC =
  '"facts": [{"text": "整理後的一條事實（40 字內）", "importance": 1–5, "from": ["這一條整理自哪幾條筆記的 id"]}]：把上面的筆記整理成最多 6 條，合併重複與已經過時的，保留約定、欠債、秘密、關係的變化；重要度照筆記原本的輕重。標著（主角不知道）的不和其他的合成一條，文字裡不用再寫這個標記。'

/**
 * 已知事實多於這個數、而且上一次整理之後有新的事實，就請 AI 整理（ADR 0027）：時機，不是限制 AI 的輸出。
 * 和狀態區帶的條數（STATE_FACTS）一樣。暫定值，白箱後調整
 */
export const FACT_TIDY_AT = 20
/** 距離上一次整理（沒有整理過時從開局算）滿這麼多輪就整理一次（過了期的約定之類，沒有新的事實也會過期）。暫定值 */
export const FACT_TIDY_TURNS = 10
/**
 * 因為條數（FACT_TIDY_AT）送整理時，距離上一次整理至少這麼多輪（ADR 0027）：AI 沒照提示詞整理到 FACT_TIDY_AT 以下時，
 * 不會每來一條新的事實就重送（成本的安全網，不是限制 AI 的輸出）。暫定值
 */
export const FACT_TIDY_GAP = 3
/** 整理已知事實時附上的最近幾筆紀要（判斷過期用；送給 AI 看的篇幅，不是限制 AI 的輸出） */
export const FACT_TIDY_RECORDS = 20
/**
 * 整理後的已知事實要在幾條以下（寫在提示詞 FACT_TIDY_SPEC 的目標，程式不檢查、不截：ADR 0019、0021）。
 * 比 FACT_TIDY_AT 少，照做的話整理完不會過幾輪又因為條數到期（M2-WB-05）
 */
export const FACT_TIDY_TARGET = 15
/**
 * 整理已知事實要寫什麼（「要寫的」一段）：哪些過期、哪些合併由 AI 判斷；整理後幾條、每條多長是對 AI 輸出的要求，寫在這裡（提示詞），
 * 程式只檢查 id 對得上、文字只截到安全網 FACT_TEXT_MAX（ADR 0019、0021、0027）。
 * M2 白箱：只寫「盡量不超過 15 條」時，32 條只整理到 26 條（瑣碎與一時的狀態都留著），3 輪後又到期（M2-WB-05）——
 * 改成依序做的步驟，瑣事也算過期，做完還超過就繼續；tidyPrompt 另外附上現在的條數與至少要少幾條。
 * M2 白箱重跑：條數壓下來了，但為了湊數把同一個人的不同事接成一條（老家＋轉崗＋送走的貓）、把還沒還的書判成過期（M2-WB-10）——
 * 條數改成「盡量」的目標，正確優先：只合併同一件事，要看到結果才算過期，還成立的不列過期。
 * AI-06：過敏、密碼、沒到期的約定還是會被當成瑣事收掉，合併時丟了數字與日期——第 2、3 步各補一句（四局重送：錯 16% → 8%）
 */
export const FACT_TIDY_SPEC = [
  '"expired": ["已經不成立、或不必再記的事實 id"], "merged": [{"from": ["說的是同一件事的幾條事實 id"], "text": "合併後的一條事實（40 字內）"}]',
  `目標是整理後留下的已知事實在 ${FACT_TIDY_TARGET} 條以下；這是盡量達到的目標，正確比條數重要。依序做：`,
  '1. 已經不成立的列進 expired：被後來的事實或紀要推翻、約定已經履行或錯過、狀態已經結束、日期已經過去的安排。要看到結果才算：紀要或事實只寫「準備」「打算」「正要」「還沒」的事不算已經做完，那件事仍然成立。',
  '2. 瑣碎、一次性、之後的劇情用不到的也列進 expired：場所的設施、擺設與規矩，一般的價錢，一時的狀態（幾點開門、還沒做的小動作），某個時刻的小事。下面這些不管多久以前記的都不是瑣事，要紀要寫明已經結束才收：過敏與身體狀況；密碼、帳號、證件期限；借出去、借進來、答應要送的東西；還沒到日期的約定、考試、來電；還在進行的申請、訂單、療程、欠款；現在的工作與固定的時段。',
  '3. 說同一件事的幾條合併成一條，以最新的情況為準：同一個約定、同一筆錢或東西、同一份工作的進展。同一個人的不同事情（老家、工作、養過的寵物）是不同的事，分開留著；合併後仍是一句 40 字內的話，每一條裡的數字、金額、日期（第幾天）、條件、人名都要還在；40 字寫不下就不合併，分開留著。',
  `4. 做完還超過 ${FACT_TIDY_TARGET} 條時，再從最瑣碎的開始列進 expired；約定、欠債、秘密、人物的處境、錢或東西的去向留到最後。仍然成立的事不列進 expired，不同的事不接成一條：為了條數犧牲正確時，寧可留著，下一次整理再看。`,
  '仍然成立又重要、不必合併的不用列出；沒有要改的就輸出 {"expired": [], "merged": []}。',
].join('\n')

/**
 * 「要寫的」後面附上的條數：現在幾條、要達到目標得少幾條（照 FACT_TIDY_TARGET；提示詞，不是程式的限制）。
 * 原本寫「整理後至少要少 N 條」，和「正確比條數重要」衝突（M2-WB-10），改成只說差多少
 */
export function factTidyCount(n: number): string {
  return n > FACT_TIDY_TARGET ? `現在有 ${n} 條，要達到目標得少 ${n - FACT_TIDY_TARGET} 條。` : `現在有 ${n} 條。`
}

/**
 * 章節摘要要寫什麼（「要寫的」一段）：篇幅與條數的要求寫在這裡（提示詞），程式不擋（ADR 0019、0021、0023）。
 * M2 白箱重跑：為了塞進 8 條，把不同的事接成一條（「花生過敏，下個月想轉去活動企劃」）——一條一件事，挑重要的（M2-WB-10、ADR 0033）
 */
export const CHAPTER_SPEC =
  '"text": "300–500 字的章節摘要", "keyFacts": ["這段時間確立、之後要記得的事實（一條一件事，最多 8 條，每條 40 字內；放不下時挑重要的，不把不同的事接成一條）"]'
/** 有上一章時加在「要寫的」後面：上一章只是前情 */
export const CHAPTER_PREV_NOTE = '「上一章的摘要」是前情，用來接續；這一章只寫「要壓縮的回合紀要」裡的事。'

/** 正文寫到的身體改變：距離上一次照依據改寫滿這麼多輪才處理（一兩筆就跑太頻繁；ADR 0048）。暫定值 */
export const PARTS_NOTE_GAP = 5
/** 累積到這麼多筆就不等 PARTS_NOTE_GAP */
export const PARTS_NOTE_MAX = 4
/** 描述裡的外貌抄進部位時的那一條依據 */
const DESCRIPTION_BASIS = 'D'
const DESCRIPTION_LINE = '主角的描述裡已經寫到的外貌，抄到對應的部位；背景、個性、衣服不抄'
/** 還沒有內容的部位怎麼寫 */
const PART_BLANK = '（還沒寫過）'
/**
 * 改寫部位要寫什麼（「要寫的」一段；試寫定稿，dev/reviews/whitebox-2026-12-22-M8-prompt.md P5）。多長、哪些不寫是對 AI 輸出的要求，
 * 程式只檢查部位在清單上、有依據、文字不是空的（parseParts），不判斷寫得對不對（ADR 0019）
 */
export const PARTS_SPEC = [
  '"parts": [{"part": "部位 id", "text": "這個部位現在的樣子", "from": ["依據的編號"]}]：照「依據」把部位改寫成現在的樣子。只寫有改變的部位；沒有要改的寫空的清單。',
  '- 只寫依據裡有的改變。依據沒有提到的原有特徵（痣、疤、膚質、髮色）照原來的留著；依據沒有的細節不添加、不猜。',
  '- 慢慢變化的照進度寫：剛開始是剛看得出來，到一半是一半的樣子，寫「完成」時才是最後的樣子。',
  '- 寫現在的樣子，一段話，60 字以內。不寫經過、日期、項目的名稱、價錢、店名。',
  '- 「暫時的狀態」會自己消失，不寫進部位。',
  '- 當成第一次見到主角的人在描寫：只寫現在看得到的樣子，不和以前比，不寫進度、幾分之幾或目標，也不用部位名稱開頭。',
  // 白箱 M8-WB-07：四分之一就寫滿、多出依據沒有的形狀
  '- 剛開始只寫「略微」，到一半寫「看得出來」，四分之三寫「明顯」；依據沒寫的形狀（挺、翹）不加。不寫「近來」「比先前」「還在變化」。',
].join('\n')

/**
 * 一輪最多送幾個整理記憶的請求（章節、已知事實、主角的部位、人物、模組的合計；ADR 0026）：一輪多幾次 AI 呼叫是成本與等待時間，
 * 依序章節 → 已知事實 → 主角的部位 → 人物 → 模組的，沒輪到的下一輪再送
 */
export const UPKEEP_PER_TURN = 3
/**
 * 同一個整理工作連續第 n 次失敗之後，隔幾輪再試（ADR 0026）：第 1 次 2 輪、第 2 次 4 輪、之後 8 輪。不在同一輪重試
 * （01 章 §9 的「重試 1 次」不適用於一輪最後的整理）
 */
export const UPKEEP_BACKOFF: readonly number[] = [2, 4, 8]

/** 人物標籤的角色（在場的不寫） */
const ROLE_NOTE: Record<string, string> = { mentioned: '提到', remote: '遠端聯絡' }

/** 一筆紀要給摘要看的一行：第 N 輪〔時間｜地點｜人物〕一句話摘要；事實一；事實二 */
function recordLine(s: Session, r: TurnRecord): string {
  const who = r.characters.map((c) => (ROLE_NOTE[c.role] ? `${c.name}（${ROLE_NOTE[c.role]}）` : c.name)).join('、')
  const head = [formatMemoryTime(s.world.calendar, r.time), locationName(s, r.location), ...(who ? [who] : [])].join('｜')
  const body = [r.narrativeLine, ...r.facts].map((x) => x.trim()).filter(Boolean)
  return `第 ${r.turn} 輪〔${head}〕${body.length ? body.join('；') : '（沒有記下的事）'}`
}

// ---- 退避（ADR 0026） ----

/** 退避看多遠：最長的間隔 */
const BACKOFF_WINDOW = UPKEEP_BACKOFF.at(-1)!

/** 連續第 fails 次失敗之後隔幾輪再試 */
export function upkeepWait(fails: number): number {
  return UPKEEP_BACKOFF[Math.min(Math.max(1, fails), UPKEEP_BACKOFF.length) - 1]!
}

/** 這個工作成功的事件（成功之後失敗的次數歸零） */
type Done = (e: GameEvent) => boolean

const JOB_DONE: Record<string, Done> = {
  chapter: (e) => e.type === 'chapter_summarized',
  facts: (e) => e.type === 'facts_tidied',
  parts: (e) => e.type === 'protagonist_parts_updated',
}
/** 模組的工作：成功＝它的指令寫了事件（事件記著造成它的指令 id，見 upkeepCommandId） */
const doneOf = (job: string): Done =>
  JOB_DONE[job] ??
  (job.startsWith('mod:')
    ? (e) => !!e.causedBy && e.causedBy.slice(0, e.causedBy.lastIndexOf('#')) === job
    : (e) => e.type === 'npc_facts_merged' && `npc:${String(e.payload.npcId)}` === job)
const upkeepCommandId = (job: string, seq: number) => `${job}#${seq}`

/**
 * 這個工作最近一次還沒成功過的失敗（upkeep_failed）：往回只看退避的最長間隔（連續失敗的兩次一定在這個範圍裡）；
 * 那之後成功過、或範圍裡沒有失敗就是 null。只從事件日誌推算（存讀檔、分支、重播一致）
 */
export function lastUpkeepFailure(state: Pick<GameState, 'events' | 'turn'>, job: string): { turn: number; fails: number } | null {
  const done = doneOf(job)
  const events = state.events ?? []
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!
    if (e.turn < state.turn - BACKOFF_WINDOW) break
    if (done(e)) return null
    if (e.type === 'upkeep_failed' && e.payload.job === job) return { turn: e.turn, fails: Math.max(1, Number(e.payload.fails) || 1) }
  }
  return null
}

/** 這個工作在退避中（這一輪不送） */
export function upkeepBlocked(state: Pick<GameState, 'events' | 'turn'>, job: string): boolean {
  const f = lastUpkeepFailure(state, job)
  return !!f && state.turn < f.turn + upkeepWait(f.fails)
}

// ---- 到期 ----

/** 要整理筆記的一個人：送出時的有效事實（上一輪以前記下的，依產生的順序） */
export interface MergeDue {
  npcId: string
  facts: NpcFact[]
}

/**
 * 這一輪要整理筆記的人（引擎決定的時機）：上一輪以前記下的有效事實超過 MERGE_AT 條、而且不全是上一次整理產生的
 * （AI 沒照提示詞整理到 MERGE_AT 以下時不會每一輪重送；有新的事實進來才再整理），也不在失敗的退避中。
 * 依有效事實多寡、再依 id 選，最多 MERGE_PER_TURN 個。狀態沒有輪次時（純函式的呼叫）不分輪次
 */
export function mergeDue(state: Pick<GameState, 'npcs'> & Partial<Pick<GameState, 'turn' | 'events'>>): MergeDue[] {
  const now = state.turn ?? Infinity
  return Object.values(state.npcs)
    .filter((n) => !n.removed)
    .map((n) => ({ npcId: n.id, facts: activeFacts(n).filter((f) => f.turn < now) }))
    .filter((x) => x.facts.length > MERGE_AT && x.facts.some((f) => !f.mergedFrom))
    .filter((x) => state.turn === undefined || !upkeepBlocked({ events: state.events ?? [], turn: state.turn }, `npc:${x.npcId}`))
    .sort((a, b) => b.facts.length - a.facts.length || (a.npcId < b.npcId ? -1 : a.npcId > b.npcId ? 1 : 0))
    .slice(0, MERGE_PER_TURN)
}

/** 要整理的已知事實 */
export interface FactsTidyDue {
  /** 上一輪以前記下的、現在成立的事實（依產生的順序） */
  facts: FactRecord[]
  /** 判斷過期用的最近紀要：上一次整理以來、上一輪以前的，最多 FACT_TIDY_RECORDS 筆 */
  records: TurnRecord[]
}

/**
 * 這一輪要不要整理已知事實（ADR 0027；引擎決定的時機）：只看上一輪以前記下的（這一輪的還可以撤銷）。
 * 到期：（多於 FACT_TIDY_AT 條，上一次整理之後有新記下的，而且距離上一次整理至少 FACT_TIDY_GAP 輪；沒有整理過時不看間隔）
 * 或（距離上一次整理滿 FACT_TIDY_TURNS 輪；沒有整理過時從開局算），而且至少有一條。不看退避（maintainMemory 另外看）
 */
export function factsTidyDue(state: Pick<GameState, 'facts' | 'events' | 'modules' | 'records' | 'turn'>): FactsTidyDue | null {
  const st = factsStateOf(state)
  const now = state.turn
  const facts = activeFactRecords(st).filter((f) => f.turn < now)
  if (!facts.length) return null
  const last = st.lastTidy ?? 0
  const fresh = facts.some((f) => f.turn >= last)
  const gap = st.lastTidy === undefined || now - st.lastTidy >= FACT_TIDY_GAP
  if (!((facts.length > FACT_TIDY_AT && fresh && gap) || now - last >= FACT_TIDY_TURNS)) return null
  return { facts, records: state.records.filter((r) => r.turn >= last && r.turn < now).slice(-FACT_TIDY_RECORDS) }
}

/** 要改寫的主角部位 */
export interface PartsDue {
  /** 送給 AI 的部位，也是只能改的部位（照清單的順序） */
  parts: BodyPartId[]
  /** 往前走了一格的改變 */
  changes: BodyChange[]
  /** 正文寫到的改變 */
  notes: BodyNote[]
  /** 描述還沒抄進部位時：主角的描述 */
  description?: string
}

/**
 * 這一輪要不要改寫主角的部位（ADR 0048 §2；引擎決定的時機）。三個理由，都沒有就不呼叫 AI：
 * 1. 正在進行的改變（bodyChanges）比上一次寫到的多走了一格以上（跳過很多天也只跑一次）；
 * 2. 正文寫到的改變，而且距離上一次改寫滿 PARTS_NOTE_GAP 輪（沒有改寫過時不等），或累積了 PARTS_NOTE_MAX 筆；
 * 3. 描述有字、還沒抄過，而且有空著的部位：只抄進空著的（寫過的以部位為準，玩家寫的不會被舊的描述蓋掉；玩家清空的也不抄）。
 * 玩家自己改過的部位，改的當下那一格不再寫（pendingParts）；整理沒跑、失敗之後重試、重生成都一樣。
 * 只看上一輪以前成立、記下的（這一輪的還可以撤銷）。反正要跑時，等著的依據一起處理。不看退避（maintainMemory 另外看）
 */
export function partsDue(state: Pick<GameState, 'protagonist' | 'turn'>, changes: BodyChange[]): PartsDue | null {
  const pc = state.protagonist
  const work = pc.partWork
  const moved = changes
    .filter((c) => c.turn < state.turn)
    .map((c) => ({ ...c, parts: pendingParts(work, c) }))
    .filter((c) => c.parts.length)
  const waiting = (work?.notes ?? []).filter((n) => n.turn < state.turn)
  const texts = partsOf(pc)
  const blank = BODY_PARTS.filter((p) => !texts[p.id] && !work?.cleared?.includes(p.id)).map((p) => p.id)
  const description = work?.seeded || !blank.length ? '' : descriptionOf(pc).trim()
  const ripe = waiting.length >= PARTS_NOTE_MAX || (waiting.length > 0 && (work?.last === undefined || state.turn - work.last >= PARTS_NOTE_GAP))
  if (!moved.length && !ripe && !description) return null
  const wanted = new Set<BodyPartId>([...moved.flatMap((c) => c.parts), ...waiting.map((n) => n.part), ...(description ? blank : [])])
  return { parts: BODY_PARTS.filter((p) => wanted.has(p.id)).map((p) => p.id), changes: moved, notes: waiting, ...(description ? { description } : {}) }
}

/** 章節到期、而且不在退避中 */
function chapterReady(state: GameState): ChapterDue | null {
  const due = chapterDue(state)
  return due && !upkeepBlocked(state, 'chapter') ? due : null
}

/** 已知事實到期、而且不在退避中 */
function factsReady(state: GameState): FactsTidyDue | null {
  const due = factsTidyDue(state)
  return due && !upkeepBlocked(state, 'facts') ? due : null
}

/** 主角的部位到期、而且不在退避中 */
function partsReady(s: Session): PartsDue | null {
  const due = partsDue(s.state, bodyChanges(moduleCtx(s)))
  return due && !upkeepBlocked(s.state, 'parts') ? due : null
}

/** 有東西要整理嗎（一輪的最後，管線用它決定要不要進「整理記憶」階段） */
export function memoryDue(s: Session): boolean {
  return chapterReady(s.state) !== null || factsReady(s.state) !== null || partsReady(s) !== null || mergeDue(s.state).length > 0 || upkeepJobs(s).length > 0
}

/** 貢獻點：模組請便宜的 AI 開一份清單（這裡收集；ADR 0049 §5）。值是 UpkeepJob 或它的清單 */
export const UPKEEP_JOBS_POINT = 'upkeepJobs'

/** 模組貢獻的一個工作。貢獻的時候就代表「現在要送」：做完、不用做了就不要再貢獻 */
export interface UpkeepJob {
  /** 模組自己的鍵；工作的名稱是 mod:<模組>:<key>，失敗的次數照它記 */
  key: string
  /** 給人看的名稱：警告寫「〈名稱〉失敗：…」 */
  label: string
  /** 給 AI 看的 */
  input: { title: string; text: string }[]
  /** 「要寫的」：一定要請 AI 寫成一個 JSON 物件 */
  spec: string
  /**
   * 這個工作自己的角色說明（可以用 {{city}}、{{world}}、{{language}} 這些變數）：取代「你是文字遊戲的記錄員……」，記錄員的規則
   * （只根據紀要、過去式、不預告……）也不放；用語的規則與玩家自己加的照放。沒寫就和整理記憶用同一份
   */
  role?: string
  /** 結果用這個指令交回去：{ ...params, result: 解析出來的物件 }，來源 system。要是貢獻的模組自己的；內容由它檢查，拒絕就算失敗 */
  command: string
  params?: Record<string, unknown>
  /** 失敗就不再試（模組自己有預設）。沒寫的照 UPKEEP_BACKOFF */
  once?: true
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const filled = (v: unknown): v is string => typeof v === 'string' && !!v.trim()

/** 模組現在要送的工作（job 是完整的名稱）；形狀不對的、不是自己的指令、同名的第二個、失敗過不再試或在退避中的略過 */
function upkeepJobs(s: Session): (UpkeepJob & { job: string })[] {
  const out: (UpkeepJob & { job: string })[] = []
  for (const { module, value } of moduleCtx(s).gather<unknown>(UPKEEP_JOBS_POINT))
    for (const v of Array.isArray(value) ? (value as unknown[]) : [value]) {
      if (!isObject(v) || ![v.key, v.label, v.spec, v.command].every(filled) || (v.params !== undefined && !isObject(v.params)) || (v.role !== undefined && !filled(v.role))) continue
      if (!Array.isArray(v.input) || !v.input.every((x) => isObject(x) && filled(x.title) && typeof x.text === 'string')) continue
      if (!s.kernel.modules.find((m) => m.id === module)?.commands?.some((c) => c.type === v.command)) continue
      const job = `mod:${module}:${String(v.key)}`
      if (out.some((x) => x.job === job) || upkeepBlocked(s.state, job)) continue
      if (v.once === true && s.state.events.some((e) => e.type === 'upkeep_failed' && e.payload.job === job)) continue
      out.push({ ...(v as unknown as UpkeepJob), job })
    }
  return out
}

// ---- prompt 與解析 ----

/** 章節摘要的 prompt（給檢視與測試）：只看紀要，不放狀態區、記憶與最近正文 */
export function chapterPrompt(s: Session, due: ChapterDue): ComposedPrompt {
  const input: PromptSection[] = [
    ...(due.previous ? [{ id: 'prev', title: '上一章的摘要', text: chapterText(s.world, due.previous) }] : []),
    { id: 'records', title: '要壓縮的回合紀要', text: due.records.map((r) => recordLine(s, r)).join('\n') },
    // 紀要是當時寫的，不會跟著玩家改資料而改；摘要要照更正過的寫，不然錯的說法會留在前情摘要裡（ADR 0046 §5）
    ...correctionSections(s, due.records[0]?.turn ?? 0),
    { id: 'spec', title: '要寫的', text: due.previous ? `${CHAPTER_SPEC}\n${CHAPTER_PREV_NOTE}` : CHAPTER_SPEC },
  ]
  return buildPrompt(s, { task: 'summarization', scanText: '', withMemory: false, withRecent: false, withState: false, input })
}

const clip = (t: string, n: number) => ([...t].length > n ? [...t].slice(0, n).join('') : t)
/** 文字或數字（數字照收成文字），去掉頭尾空白；其他的是 '' */
const textIn = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '')

/**
 * 解析章節摘要（結構檢查）：JSON、text 是非空字串才算成功；keyFacts 取文字（不限條數）、去掉空的與重複的。
 * 文字只截到安全網。keyFacts 格式不對時照樣成功（摘要比較重要），附警告
 */
export function parseChapter(raw: string): { ok: true; text: string; keyFacts: string[]; warnings: string[] } | { ok: false; reason: string } {
  const j = parseJsonLoose<unknown>(raw)
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, reason: '輸出不是 JSON' }
  const o = j as Record<string, unknown>
  const text = typeof o.text === 'string' ? o.text.trim() : ''
  if (!text) return { ok: false, reason: '沒有摘要的文字' }
  const warnings: string[] = []
  const keyFacts: string[] = []
  if (Array.isArray(o.keyFacts)) {
    let bad = 0
    for (const x of o.keyFacts) {
      const t = typeof x === 'string' ? x.trim() : typeof x === 'number' ? String(x) : null
      if (t === null) bad++
      else if (t && !keyFacts.includes(clip(t, KEY_FACT_TEXT_MAX))) keyFacts.push(clip(t, KEY_FACT_TEXT_MAX))
    }
    if (bad) warnings.push(`章節摘要的重要事實有 ${bad} 筆格式不對，沒有記錄`)
  } else if (o.keyFacts !== undefined && o.keyFacts !== null) warnings.push('章節摘要的重要事實不是清單，沒有記錄')
  return { ok: true, text: clip(text, CHAPTER_TEXT_MAX), keyFacts, warnings }
}

/** 這些紀要出現過的人物 id（去重，依出現順序；引擎算的） */
function charactersOf(records: TurnRecord[]): string[] {
  const out: string[] = []
  for (const r of records) for (const c of r.characters) if (!out.includes(c.id)) out.push(c.id)
  return out
}

/** 一條要整理的筆記給 AI 看的一行：[id] 文字（重要度 n，第 N 天） */
function mergeLine(s: Session, f: NpcFact): string {
  return `[${f.id}] ${secretTag(f)}${f.text}（重要度 ${f.importance}${f.time !== undefined ? `，${formatMemoryDay(s.world.calendar, f.time)}` : ''}）`
}

/** 整理一個人的筆記的 prompt（給檢視與測試）：第一行和人物檔案一樣，接著每條有效事實一行；不放狀態區、記憶與最近正文 */
export function mergePrompt(s: Session, due: MergeDue): ComposedPrompt {
  const input: PromptSection[] = [
    { id: 'npc', title: '要整理的人物筆記', text: [personHeadline(moduleCtx(s), due.npcId), ...due.facts.map((f) => mergeLine(s, f))].join('\n') },
    { id: 'spec', title: '要寫的', text: NPC_MERGE_SPEC },
  ]
  return buildPrompt(s, { task: 'summarization', scanText: '', withMemory: false, withRecent: false, withState: false, input })
}

/** 一條整理後的人物事實：from＝整理自哪幾條（只留寫成文字的；是不是送出的那幾條由 mergeJob 對） */
export interface MergedFact {
  text: string
  importance: number
  from: string[]
}

/**
 * 解析整理後的人物筆記（結構檢查）：JSON 物件、facts 是清單；每條是 { text, importance, from? } 或一段文字。
 * 文字只截到安全網、同樣的文字只記一次、不限條數；重要度夾在 1–5，沒有寫或看不懂時用 fallback（被整理的事實的最高重要度）。
 * 0 條算失敗（整理不能把一個人的事實全部清掉）；格式不對的幾條略過，bad 是筆數
 */
export function parseMerge(raw: string, fallback: number): { ok: true; facts: MergedFact[]; bad: number } | { ok: false; reason: string } {
  const j = parseJsonLoose<unknown>(raw)
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, reason: '輸出不是 JSON' }
  const list = (j as Record<string, unknown>).facts
  if (!Array.isArray(list)) return { ok: false, reason: '沒有整理後的事實' }
  const facts: MergedFact[] = []
  let bad = 0
  for (const x of list) {
    const o: Record<string, unknown> = x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : { text: x }
    const t = typeof o.text === 'string' ? o.text.trim() : typeof o.text === 'number' ? String(o.text) : ''
    if (!t) {
      bad++
      continue
    }
    const text = clip(t, NPC_FACT_TEXT_MAX)
    const from = [...new Set((Array.isArray(o.from) ? o.from : []).map(textIn).filter(Boolean))]
    if (!facts.some((f) => f.text === text)) facts.push({ text, importance: factImportance(o.importance, fallback), from })
  }
  if (!facts.length) return { ok: false, reason: '沒有整理後的事實' }
  return { ok: true, facts, bad }
}

/** 一條要整理的已知事實給 AI 看的一行：[id] 文字（第 N 天） */
function tidyLine(s: Session, f: FactRecord): string {
  return `[${f.id}] ${f.text}${f.time !== undefined ? `（${formatMemoryDay(s.world.calendar, f.time)}）` : ''}`
}

/**
 * 整理已知事實的 prompt（給檢視與測試）：現在的時間、要整理的已知事實（每條帶 id 與記下的日子）、判斷用的最近紀要、要寫的。
 * 不放狀態區、記憶與最近正文（和章節摘要一樣只看提供的內容，規則 S1）
 */
export function tidyPrompt(s: Session, due: FactsTidyDue): ComposedPrompt {
  const input: PromptSection[] = [
    { id: 'now', title: '現在', text: formatMemoryTime(s.world.calendar, s.state.time) },
    { id: 'facts', title: '要整理的已知事實', text: due.facts.map((f) => tidyLine(s, f)).join('\n') },
    ...(due.records.length ? [{ id: 'records', title: '最近的回合紀要（判斷用，不必整理）', text: due.records.map((r) => recordLine(s, r)).join('\n') }, ...correctionSections(s, due.records[0]!.turn)] : []),
    { id: 'spec', title: '要寫的', text: `${FACT_TIDY_SPEC}\n${factTidyCount(due.facts.length)}` },
  ]
  return buildPrompt(s, { task: 'summarization', scanText: '', withMemory: false, withRecent: false, withState: false, input })
}

/** 整理已知事實的結果（解析過）：只留送出的事實 id；一條事實只出現一次（先合併、後過期） */
export interface TidyResult {
  expired: string[]
  merged: { from: string[]; text: string }[]
}

/**
 * 解析整理已知事實的回應（結構檢查）：JSON 物件；expired 是事實 id 的清單、merged 是 { from: 事實 id[], text } 的清單。
 * id 要是這次送出的事實（對象存在），一條事實只算一次（先看 merged、再看 expired）；合併要有文字、至少一個對得上的 id。
 * 文字只截到安全網 FACT_TEXT_MAX、不限條數。兩個都沒有寫＝沒有要改的（成功）；格式不對或對不上的幾筆略過，bad 是筆數
 */
export function parseTidy(raw: string, ids: readonly string[]): ({ ok: true; bad: number } & TidyResult) | { ok: false; reason: string } {
  const j = parseJsonLoose<unknown>(raw)
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, reason: '輸出不是 JSON' }
  const o = j as Record<string, unknown>
  const known = new Set(ids)
  const used = new Set<string>()
  let bad = 0
  const listOf = (v: unknown): unknown[] => {
    if (Array.isArray(v)) return v
    if (v !== undefined && v !== null) bad++
    return []
  }
  const merged: TidyResult['merged'] = []
  for (const x of listOf(o.merged)) {
    const m = x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null
    const text = clip(textIn(m?.text), FACT_TEXT_MAX)
    const from = [...new Set(listOf(m?.from).map(textIn))].filter((id) => known.has(id) && !used.has(id))
    if (!m || !text || !from.length) {
      bad++
      continue
    }
    for (const id of from) used.add(id)
    merged.push({ from, text })
  }
  const expired: string[] = []
  for (const x of listOf(o.expired)) {
    const id = textIn(x)
    if (!known.has(id)) bad++
    else if (!used.has(id)) {
      used.add(id)
      expired.push(id)
    }
  }
  return { ok: true, expired, merged, bad }
}

/** 依據的編號：改變是 T1、T2……，正文寫到的是 N1、N2……，描述是 D */
function partsBasis(s: Session, due: PartsDue): { id: string; line: string }[] {
  const end = (t: string) => t.replace(/[。．.]+$/, '')
  return [
    ...due.changes.map((c, i) => ({ id: `T${i + 1}`, line: `完成之後的樣子：${end(c.text)}。${c.step < CHANGE_DONE && !c.line.startsWith('現在') ? '現在' : ''}${c.line}` })),
    ...due.notes.map((n, i) => ({ id: `N${i + 1}`, line: `正文（${formatMemoryDay(s.world.calendar, n.time)}）：${n.text}` })),
    ...(due.description ? [{ id: DESCRIPTION_BASIS, line: DESCRIPTION_LINE }] : []),
  ]
}

/** 改寫主角部位的 prompt（給檢視與測試）：只有現在的日期、相關部位現在的文字、依據、暫時的狀態；不放正文、別的部位與人物 */
export function partsPrompt(s: Session, due: PartsDue): ComposedPrompt {
  const texts = partsOf(s.state.protagonist)
  const looks = temporaryLooks(moduleCtx(s))
  const input: PromptSection[] = [
    { id: 'now', title: '現在', text: formatMemoryDay(s.world.calendar, s.state.time) },
    { id: 'parts', title: '要更新的部位（主角）', text: BODY_PARTS.filter((p) => due.parts.includes(p.id)).map((p) => `[${p.id}] ${p.name}：${texts[p.id] ?? PART_BLANK}`).join('\n') },
    ...(due.description ? [{ id: 'description', title: '主角的描述（玩家寫的）', text: due.description }] : []),
    { id: 'basis', title: '依據', text: partsBasis(s, due).map((b) => `[${b.id}] ${b.line}`).join('\n') },
    ...(looks.length ? [{ id: 'temporary', title: '暫時的狀態（會自己消失）', text: looks.join('\n') }] : []),
    { id: 'spec', title: '要寫的', text: PARTS_SPEC },
  ]
  return buildPrompt(s, { task: 'summarization', scanText: '', withMemory: false, withRecent: false, withState: false, input })
}

/**
 * 解析改寫後的部位（結構檢查）：JSON 物件、parts 是清單（空的也算成功）。每一筆的部位要在 allowed、from 至少一個在 basis、文字不是空的；
 * 其他的（含同一個部位的第二筆）略過，bad 是筆數。文字去掉開頭多寫的部位名稱，只截到安全網 PART_TEXT_MAX
 */
export function parseParts(raw: string, allowed: readonly BodyPartId[], basis: readonly string[]): { ok: true; parts: Partial<Record<BodyPartId, string>>; bad: number } | { ok: false; reason: string } {
  const j = parseJsonLoose<unknown>(raw)
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, reason: '輸出不是 JSON' }
  const list = (j as Record<string, unknown>).parts
  if (!Array.isArray(list)) return { ok: false, reason: '沒有部位的清單' }
  const parts: Partial<Record<BodyPartId, string>> = {}
  let bad = 0
  for (const x of list) {
    const o = x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {}
    const id = bodyPartId(o.part)
    const name = BODY_PARTS.find((p) => p.id === id)?.name ?? ''
    const text = textIn(o.text).replace(/\s+/g, ' ').replace(new RegExp(`^${name}\\s*[：:]\\s*`), '')
    const from = (Array.isArray(o.from) ? o.from : [o.from]).map(textIn)
    if (!id || !allowed.includes(id) || parts[id] !== undefined || !text || !from.some((f) => basis.includes(f))) bad++
    else parts[id] = clip(text, PART_TEXT_MAX)
  }
  return { ok: true, parts, bad }
}

// ---- 工作 ----

/** 一個整理工作 */
interface Job {
  /** 退避用的鍵：chapter、facts、parts、npc:<人物 id>、mod:<模組>:<鍵> */
  job: string
  /** 事件的順序：章節、已知事實、主角的部位，再依人物 id，最後是模組的（照貢獻的順序） */
  key: string
  /** 給人看的名稱：警告寫「〈名稱〉失敗：…」 */
  label: string
  prompt: ComposedPrompt
  /** 失敗就不再試 */
  once?: boolean
  /** 拿到回應之後解析並寫入（在 kernel.atomic 裡）；不成立時回傳理由（已經寫的都退回）。warnings：成功時的附帶警告 */
  finish(text: string, warnings: string[]): string | null
}

/** finish 回傳了理由：讓 kernel.atomic 退回已經寫的 */
class Refused extends Error {}

/** upkeep_failed 的 reason、detail（可能是服務或模型的原文）存進事件時的長度安全網：事件跟著存檔走 */
const DETAIL_MAX = 500

/** 章節摘要：記成 chapter_summarized */
function chapterJob(s: Session, due: ChapterDue): Job {
  return {
    job: 'chapter',
    key: '0',
    label: '章節摘要',
    prompt: chapterPrompt(s, due),
    finish(text, warnings) {
      const parsed = parseChapter(text)
      if (!parsed.ok) return parsed.reason
      const first = due.records[0]!
      const last = due.records.at(-1)!
      const chapter: ChapterSummary = {
        id: due.id,
        fromTurn: due.fromTurn,
        toTurn: due.toTurn,
        fromTime: first.time,
        toTime: last.time,
        text: parsed.text,
        keyFacts: parsed.keyFacts,
        characters: charactersOf(due.records),
      }
      // 引擎的流程（不是玩家或 AI 提出的變化）：system 帳，不能撤銷
      s.kernel.withCause({ source: 'system' }, () => emit(s, 'chapter_summarized', { chapter }))
      warnings.push(...parsed.warnings)
      return null
    },
  }
}

/** 已知事實的整理：記成 facts_tidied（沒有要改的也記，下一次整理從這一輪算起） */
function factsJob(s: Session, due: FactsTidyDue): Job {
  return {
    job: 'facts',
    key: '1',
    label: '整理已知事實',
    prompt: tidyPrompt(s, due),
    finish(text, warnings) {
      const parsed = parseTidy(
        text,
        due.facts.map((f) => f.id),
      )
      if (!parsed.ok) return parsed.reason
      s.kernel.withCause({ source: 'system' }, () => emit(s, 'facts_tidied', { expired: parsed.expired, merged: parsed.merged }))
      if (parsed.bad) warnings.push(`整理已知事實：有 ${parsed.bad} 筆格式不對或對不上，沒有記錄`)
      return null
    },
  }
}

/** 主角的部位：記成 protagonist_parts_updated（沒有要改的也記，依據用掉了）。和現在一樣的文字不算改 */
function partsJob(s: Session, due: PartsDue): Job {
  return {
    job: 'parts',
    key: '1p',
    label: PARTS_LABEL,
    prompt: partsPrompt(s, due),
    finish(text, warnings) {
      const parsed = parseParts(
        text,
        due.parts,
        partsBasis(s, due).map((b) => b.id),
      )
      if (!parsed.ok) return parsed.reason
      const now = partsOf(s.state.protagonist)
      const parts = Object.fromEntries(Object.entries(parsed.parts).filter(([id, t]) => now[id as BodyPartId] !== t))
      s.kernel.withCause({ source: 'system' }, () =>
        emit(s, 'protagonist_parts_updated', {
          parts,
          steps: Object.fromEntries(due.changes.map((c) => [c.key, c.step])),
          notes: due.notes.map((n) => n.id),
          ...(due.description ? { seeded: true } : {}),
        }),
      )
      if (parsed.bad) warnings.push(`${PARTS_LABEL}：有 ${parsed.bad} 筆格式不對或沒有依據，沒有記錄`)
      return null
    },
  }
}
const PARTS_LABEL = '更新主角的外貌'

/** 一個人的筆記整理：記成 npc_facts_merged（merged＝送出時這個人上一輪以前的有效事實；from 只留其中的 id） */
function mergeJob(s: Session, due: MergeDue): Job {
  const name = personName(s, due.npcId)
  const ids = new Set(due.facts.map((f) => f.id))
  return {
    job: `npc:${due.npcId}`,
    key: `2:${due.npcId}`,
    label: `整理${name}的筆記`,
    prompt: mergePrompt(s, due),
    finish(text, warnings) {
      const parsed = parseMerge(text, Math.max(...due.facts.map((f) => f.importance)))
      if (!parsed.ok) return parsed.reason
      const facts = parsed.facts.map((f) => ({ ...f, from: f.from.filter((id) => ids.has(id)) }))
      s.kernel.withCause({ source: 'system' }, () => emit(s, 'npc_facts_merged', { npcId: due.npcId, merged: [...ids], facts }))
      if (parsed.bad) warnings.push(`整理${name}的筆記：有 ${parsed.bad} 筆格式不對，沒有記錄`)
      return null
    },
  }
}

/** 模組的一個工作：解析成 JSON 物件，用那個模組自己的指令交回去（不跑 tick、不補環境時間）。指令寫的事實與鉤子沒有人接，要給人看的寫在事件的 summary */
function moduleJob(s: Session, due: UpkeepJob & { job: string }, order: number): Job {
  const input: PromptSection[] = [...due.input.map((x, i) => ({ id: `mod${i}`, title: x.title, text: x.text })), { id: 'spec', title: '要寫的', text: due.spec }]
  return {
    job: due.job,
    key: `3:${String(order).padStart(3, '0')}`,
    label: due.label,
    once: due.once === true,
    prompt: buildPrompt(s, { task: 'summarization', scanText: '', withMemory: false, withRecent: false, withState: false, input, ...(due.role !== undefined ? { role: due.role, segments: [] } : {}) }),
    finish(text) {
      const result = parseJsonLoose<unknown>(text)
      if (!isObject(result)) return '輸出不是 JSON'
      const cmd: Command = { id: upkeepCommandId(due.job, s.state.nextSeq), type: due.command, params: structuredClone({ ...due.params, result }), source: 'system', tier: s.kernel.command(due.command)!.tier }
      const { events } = s.kernel.resolve(moduleCtx(s), [cmd])
      // 這個指令自己被拒絕才算失敗（它引起的後續指令不算）
      const no = events.find((e) => e.type === 'command_rejected' && e.payload.commandId === cmd.id)
      return no ? String(no.payload.text) : null
    },
  }
}

/**
 * 一輪的最後（記帳之後）：到期、不在退避中的整理工作，最多 UPKEEP_PER_TURN 個，並行送出。失敗只回警告，不丟例外
 */
export async function maintainMemory(s: Session, signal?: AbortSignal): Promise<MaintainResult> {
  const warnings: string[] = []
  const errors: ErrorNote[] = []
  const jobs: Job[] = []
  /**
   * 記下一個工作的失敗：警告，並記 upkeep_failed（退避）。玩家按停止的不算失敗。
   * reason 是給玩家看的簡短中文（拒答照原文）；error 是丟出的例外（有的話）：原文記在除錯紀錄與 upkeep_failed 的 detail（M2-WB-08）
   */
  const fail = ({ job, label, once }: Pick<Job, 'job' | 'label' | 'once'>, reason: string, error?: unknown) => {
    const detail = error === undefined ? undefined : errorDetail(error)
    if (detail !== undefined) errors.push({ where: label, detail })
    if (signal?.aborted) return void warnings.push(`${label}失敗：已停止（下一輪再試）`)
    const fails = (lastUpkeepFailure(s.state, job)?.fails ?? 0) + 1
    s.kernel.withCause({ source: 'system' }, () =>
      emit(s, 'upkeep_failed', { job, reason: clip(reason, DETAIL_MAX), fails, ...(detail !== undefined ? { detail: clip(detail, DETAIL_MAX) } : {}) }),
    )
    warnings.push(`${label}失敗：${reason}（${once ? '不再試' : `${upkeepWait(fails)} 輪後再試`}）`)
  }
  /** 例外（AI 服務、組 prompt、寫入）造成的失敗：警告只寫簡短中文 */
  const failWith = (j: Pick<Job, 'job' | 'label' | 'once'>, e: unknown) => fail(j, errorBrief(e), e)
  /** 建立工作（組 prompt）時丟出例外也算這個工作失敗 */
  const add = (job: string, label: string, make: () => Job, once = false) => {
    if (jobs.length >= UPKEEP_PER_TURN) return
    try {
      jobs.push(make())
    } catch (e) {
      failWith({ job, label, once }, e)
    }
  }
  const chapter = chapterReady(s.state)
  if (chapter) add('chapter', '章節摘要', () => chapterJob(s, chapter))
  const facts = factsReady(s.state)
  if (facts) add('facts', '整理已知事實', () => factsJob(s, facts))
  const parts = partsReady(s)
  if (parts) add('parts', PARTS_LABEL, () => partsJob(s, parts))
  for (const due of mergeDue(s.state)) add(`npc:${due.npcId}`, `整理${personName(s, due.npcId)}的筆記`, () => mergeJob(s, due))
  upkeepJobs(s).forEach((due, i) => add(due.job, due.label, () => moduleJob(s, due, i), due.once))
  if (!jobs.length) return { warnings, errors, prompts: [] }
  // AI 丟出例外（含中止）：接住變成警告，這一輪照樣完成
  const settled = await Promise.allSettled(jobs.map((j) => s.ai.chat('summarization', j.prompt, { signal })))
  const order = jobs.map((j, i) => ({ j, r: settled[i]! })).sort((a, b) => (a.j.key < b.j.key ? -1 : a.j.key > b.j.key ? 1 : 0))
  for (const { j, r } of order) {
    if (r.status === 'rejected') {
      failWith(j, r.reason)
      continue
    }
    // 寫入要嘛全部成立、要嘛全部退回（S-1）：不成立、或 reducer 與它引起的訂閱丟出例外時，這個工作寫的事件都退回，算失敗
    const extra: string[] = []
    try {
      s.kernel.atomic(s, () => {
        const reason = j.finish(r.value.text, extra)
        if (reason !== null) throw new Refused(parseJsonLoose(r.value.text) === null ? withWords(reason, r.value.text) : reason)
      })
      warnings.push(...extra)
    } catch (e) {
      if (e instanceof Refused) fail(j, e.message)
      else failWith(j, e)
    }
  }
  return { warnings, errors, prompts: jobs.map((j) => j.prompt) }
}
