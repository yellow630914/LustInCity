// 整理記憶（02 章 §2.3、§2.4、§6；ADR 0010、0023、0024）：一輪的最後（記帳之後），到期就請 AI（summarization）
// 把回合紀要壓縮成章節摘要、把筆記太多的人物整理得更精簡。各自一個請求、並行送出。
//
// - 到不到期由引擎決定（章節：chapterDue；人物：mergeDue，有效事實超過 MERGE_AT 條）；介面不判斷。
// - 失敗（不是 JSON、沒有內容、AI 丟出例外、玩家中止）只回警告，不丟例外：那一輪照樣完成（runTurn 不會還原），下一輪再試。
//   章節與各個人物互不影響。
// - 成功時寫成事件（system 帳）：chapter_summarized、npc_facts_merged。AI 的輸出在 payload，重播不呼叫 AI（INV-36）。
//   事件的順序固定：章節先，再依人物 id（和送出、回來的順序無關）。
// - 多長、幾條寫在提示詞（CHAPTER_SPEC、NPC_MERGE_SPEC，和預設提示詞組 summarization 任務的規則）；解析只做結構檢查，
//   文字只截到寬鬆的安全網（CHAPTER_TEXT_MAX、KEY_FACT_TEXT_MAX、NPC_FACT_TEXT_MAX），不限條數（ADR 0019、0021、0023、0024）。
//   什麼時候送（MERGE_AT、MERGE_PER_TURN）是引擎決定的時機，留在程式。

import { parseJsonLoose } from '../ai/json'
import type { GameState, NpcFact } from '../core/state'
import type { ChapterSummary, TurnRecord } from '../core/types'
import { activeFacts, CHAPTER_TEXT_MAX, chapterDue, chapterText, factImportance, KEY_FACT_TEXT_MAX, NPC_FACT_TEXT_MAX, personHeadline, type ChapterDue } from '../modules/core'
import type { ComposedPrompt, PromptSection } from '../prompts/compose'
import { formatDay, formatWorldTime } from '../world/calendar'
import { buildPrompt } from './context'
import type { Session } from './session'
import { emit, locationName, moduleCtx, personName } from './session'

export interface MaintainResult {
  warnings: string[]
  /** 這一輪送出的整理記憶 prompt（章節摘要、人物筆記的整理），依送出順序。沒有送出時是空的 */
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
 * 程式不截條數，每條只截到安全網 NPC_FACT_TEXT_MAX（ADR 0019、0021、0024）
 */
export const NPC_MERGE_SPEC =
  '"facts": [{"text": "整理後的一條事實（40 字內）", "importance": 1–5}]：把上面的筆記整理成最多 6 條，合併重複與已經過時的，保留約定、欠債、秘密、關係的變化；重要度照筆記原本的輕重。'

/**
 * 章節摘要要寫什麼（「要寫的」一段）：篇幅與條數的要求寫在這裡（提示詞），程式不擋（ADR 0019、0021、0023）
 */
export const CHAPTER_SPEC = '"text": "300–500 字的章節摘要", "keyFacts": ["這段時間確立、之後要記得的事實（最多 8 條，每條 40 字內）"]'
/** 有上一章時加在「要寫的」後面：上一章只是前情 */
export const CHAPTER_PREV_NOTE = '「上一章的摘要」是前情，用來接續；這一章只寫「要壓縮的回合紀要」裡的事。'

/** 人物標籤的角色（在場的不寫） */
const ROLE_NOTE: Record<string, string> = { mentioned: '提到', remote: '遠端聯絡' }

/** 一筆紀要給摘要看的一行：第 N 輪〔時間｜地點｜人物〕一句話摘要；事實一；事實二 */
function recordLine(s: Session, r: TurnRecord): string {
  const who = r.characters.map((c) => (ROLE_NOTE[c.role] ? `${c.name}（${ROLE_NOTE[c.role]}）` : c.name)).join('、')
  const head = [formatWorldTime(s.world.calendar, r.time), locationName(s, r.location), ...(who ? [who] : [])].join('｜')
  const body = [r.narrativeLine, ...r.facts].map((x) => x.trim()).filter(Boolean)
  return `第 ${r.turn} 輪〔${head}〕${body.length ? body.join('；') : '（沒有記下的事）'}`
}

/** 要整理筆記的一個人：送出時的有效事實（依產生的順序） */
export interface MergeDue {
  npcId: string
  facts: NpcFact[]
}

/**
 * 這一輪要整理筆記的人（引擎決定的時機）：有效事實超過 MERGE_AT 條、而且不全是上一次整理產生的
 * （AI 沒照提示詞整理到 MERGE_AT 以下時不會每一輪重送；有新的事實進來才再整理）。
 * 依有效事實多寡、再依 id 選，最多 MERGE_PER_TURN 個
 */
export function mergeDue(state: Pick<GameState, 'npcs'>): MergeDue[] {
  return Object.values(state.npcs)
    .map((n) => ({ npcId: n.id, facts: activeFacts(n) }))
    .filter((x) => x.facts.length > MERGE_AT && x.facts.some((f) => !f.mergedFrom))
    .sort((a, b) => b.facts.length - a.facts.length || (a.npcId < b.npcId ? -1 : a.npcId > b.npcId ? 1 : 0))
    .slice(0, MERGE_PER_TURN)
}

/** 有東西要整理嗎（一輪的最後，管線用它決定要不要進「整理記憶」階段） */
export function memoryDue(s: Session): boolean {
  return chapterDue(s.state) !== null || mergeDue(s.state).length > 0
}

/** 章節摘要的 prompt（給檢視與測試）：只看紀要，不放狀態區、記憶與最近正文 */
export function chapterPrompt(s: Session, due: ChapterDue): ComposedPrompt {
  const input: PromptSection[] = [
    ...(due.previous ? [{ id: 'prev', title: '上一章的摘要', text: chapterText(s.world, due.previous) }] : []),
    { id: 'records', title: '要壓縮的回合紀要', text: due.records.map((r) => recordLine(s, r)).join('\n') },
    { id: 'spec', title: '要寫的', text: due.previous ? `${CHAPTER_SPEC}\n${CHAPTER_PREV_NOTE}` : CHAPTER_SPEC },
  ]
  return buildPrompt(s, { task: 'summarization', scanText: '', withMemory: false, withRecent: false, withState: false, input })
}

const clip = (t: string, n: number) => ([...t].length > n ? [...t].slice(0, n).join('') : t)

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
  return `[${f.id}] ${f.text}（重要度 ${f.importance}${f.time !== undefined ? `，${formatDay(s.world.calendar, f.time)}` : ''}）`
}

/** 整理一個人的筆記的 prompt（給檢視與測試）：第一行和人物檔案一樣，接著每條有效事實一行；不放狀態區、記憶與最近正文 */
export function mergePrompt(s: Session, due: MergeDue): ComposedPrompt {
  const input: PromptSection[] = [
    { id: 'npc', title: '要整理的人物筆記', text: [personHeadline(moduleCtx(s), due.npcId), ...due.facts.map((f) => mergeLine(s, f))].join('\n') },
    { id: 'spec', title: '要寫的', text: NPC_MERGE_SPEC },
  ]
  return buildPrompt(s, { task: 'summarization', scanText: '', withMemory: false, withRecent: false, withState: false, input })
}

/**
 * 解析整理後的人物筆記（結構檢查）：JSON 物件、facts 是清單；每條是 { text, importance } 或一段文字。
 * 文字只截到安全網、同樣的文字只記一次、不限條數；重要度夾在 1–5，沒有寫或看不懂時用 fallback（被整理的事實的最高重要度）。
 * 0 條算失敗（整理不能把一個人的事實全部清掉）；格式不對的幾條略過，bad 是筆數
 */
export function parseMerge(raw: string, fallback: number): { ok: true; facts: { text: string; importance: number }[]; bad: number } | { ok: false; reason: string } {
  const j = parseJsonLoose<unknown>(raw)
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, reason: '輸出不是 JSON' }
  const list = (j as Record<string, unknown>).facts
  if (!Array.isArray(list)) return { ok: false, reason: '沒有整理後的事實' }
  const facts: { text: string; importance: number }[] = []
  let bad = 0
  for (const x of list) {
    const o: Record<string, unknown> = x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : { text: x }
    const t = typeof o.text === 'string' ? o.text.trim() : typeof o.text === 'number' ? String(o.text) : ''
    if (!t) {
      bad++
      continue
    }
    const text = clip(t, NPC_FACT_TEXT_MAX)
    if (!facts.some((f) => f.text === text)) facts.push({ text, importance: factImportance(o.importance, fallback) })
  }
  if (!facts.length) return { ok: false, reason: '沒有整理後的事實' }
  return { ok: true, facts, bad }
}

/** 一個整理工作：prompt、事件的排序鍵、拿到回應之後怎麼記、失敗時的警告 */
interface Job {
  prompt: ComposedPrompt
  /** 事件的順序：章節（空字串）先，再依人物 id */
  key: string
  finish(text: string): void
  fail(reason: string): void
}

const errorText = (e: unknown) => (e as Error)?.message ?? String(e)

/** 章節摘要：記成 chapter_summarized */
function chapterJob(s: Session, due: ChapterDue, warnings: string[]): Job {
  return {
    prompt: chapterPrompt(s, due),
    key: '',
    finish(text) {
      const parsed = parseChapter(text)
      if (!parsed.ok) return this.fail(parsed.reason)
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
    },
    fail: (reason) => void warnings.push(`章節摘要失敗：${reason}（下一輪再試）`),
  }
}

/** 一個人的筆記整理：記成 npc_facts_merged（merged＝送出時這個人的全部有效事實） */
function mergeJob(s: Session, due: MergeDue, warnings: string[]): Job {
  const name = personName(s, due.npcId)
  return {
    prompt: mergePrompt(s, due),
    key: due.npcId,
    finish(text) {
      const parsed = parseMerge(text, Math.max(...due.facts.map((f) => f.importance)))
      if (!parsed.ok) return this.fail(parsed.reason)
      s.kernel.withCause({ source: 'system' }, () => emit(s, 'npc_facts_merged', { npcId: due.npcId, merged: due.facts.map((f) => f.id), facts: parsed.facts }))
      if (parsed.bad) warnings.push(`整理${name}的筆記：有 ${parsed.bad} 筆格式不對，沒有記錄`)
    },
    fail: (reason) => void warnings.push(`整理${name}的筆記失敗：${reason}（下一輪再試）`),
  }
}

/** 一輪的最後（記帳之後）：到期就請 AI 壓縮章節、整理人物筆記（並行送出）。失敗只回警告，不丟例外 */
export async function maintainMemory(s: Session, signal?: AbortSignal): Promise<MaintainResult> {
  const warnings: string[] = []
  const jobs: Job[] = []
  const chapter = chapterDue(s.state)
  try {
    if (chapter) jobs.push(chapterJob(s, chapter, warnings))
  } catch (e) {
    warnings.push(`章節摘要失敗：${errorText(e)}（下一輪再試）`)
  }
  for (const due of mergeDue(s.state)) {
    try {
      jobs.push(mergeJob(s, due, warnings))
    } catch (e) {
      warnings.push(`整理${personName(s, due.npcId)}的筆記失敗：${errorText(e)}（下一輪再試）`)
    }
  }
  if (!jobs.length) return { warnings, prompts: [] }
  // AI 丟出例外（含中止）：接住變成警告，這一輪照樣完成
  const settled = await Promise.allSettled(jobs.map((j) => s.ai.chat('summarization', j.prompt, { signal })))
  const order = jobs.map((j, i) => ({ j, r: settled[i]! })).sort((a, b) => (a.j.key < b.j.key ? -1 : a.j.key > b.j.key ? 1 : 0))
  for (const { j, r } of order) {
    if (r.status === 'rejected') j.fail(errorText(r.reason))
    else j.finish(r.value.text)
  }
  return { warnings, prompts: jobs.map((j) => j.prompt) }
}
