// 整理記憶（02 章 §2.3、§6；ADR 0010、0023）：一輪的最後（記帳之後），到期就請 AI（summarization）把回合紀要壓縮成章節摘要。
//
// - 到不到期由核心模組決定（chapterDue）；介面不判斷。
// - 失敗（不是 JSON、沒有摘要、AI 丟出例外、玩家中止）只回警告，不丟例外：那一輪照樣完成（runTurn 不會還原），下一輪再試，
//   範圍包含失敗累積的紀要。
// - 成功時寫成 chapter_summarized（system 帳）：AI 的輸出在 payload，重播不呼叫 AI（INV-36）。
// - 多長、幾條寫在提示詞（CHAPTER_SPEC，和預設提示詞組 summarization 任務的規則）；解析只做結構檢查，
//   文字只截到寬鬆的安全網（CHAPTER_TEXT_MAX、KEY_FACT_TEXT_MAX；ADR 0019、0021、0023）。
// - 之後的人物筆記整理（M2-entity）也在這裡，和章節一起送出。

import { parseJsonLoose } from '../ai/json'
import type { ChapterSummary, TurnRecord } from '../core/types'
import { CHAPTER_TEXT_MAX, chapterDue, chapterText, KEY_FACT_TEXT_MAX, type ChapterDue } from '../modules/core'
import type { ComposedPrompt, PromptSection } from '../prompts/compose'
import { formatWorldTime } from '../world/calendar'
import { buildPrompt } from './context'
import type { Session } from './session'
import { emit, locationName } from './session'

export interface MaintainResult {
  warnings: string[]
  /** 這一輪送出的整理記憶 prompt（章節摘要；之後的人物筆記整理），依送出順序。沒有送出時是空的 */
  prompts: ComposedPrompt[]
}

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

/** 有東西要整理嗎（一輪的最後，管線用它決定要不要進「整理記憶」階段） */
export function memoryDue(s: Session): boolean {
  return chapterDue(s.state) !== null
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

/** 一輪的最後（記帳之後）：到期就請 AI 壓縮章節。失敗只回警告，不丟例外 */
export async function maintainMemory(s: Session, signal?: AbortSignal): Promise<MaintainResult> {
  const due = chapterDue(s.state)
  if (!due) return { warnings: [], prompts: [] }
  let prompt: ComposedPrompt | undefined
  try {
    prompt = chapterPrompt(s, due)
    const res = await s.ai.chat('summarization', prompt, { signal })
    const parsed = parseChapter(res.text)
    if (!parsed.ok) return { warnings: [`章節摘要失敗：${parsed.reason}（下一輪再試）`], prompts: [prompt] }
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
    return { warnings: parsed.warnings, prompts: [prompt] }
  } catch (e) {
    // AI 丟出例外（含中止）：接住變成警告，這一輪照樣完成
    return { warnings: [`章節摘要失敗：${(e as Error)?.message ?? String(e)}（下一輪再試）`], prompts: prompt ? [prompt] : [] }
  }
}
