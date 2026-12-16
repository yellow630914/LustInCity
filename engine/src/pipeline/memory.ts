// 記憶檢索（01 章 §10、02 章 §3、ADR 0010）：撈候選 → 打分 → 交給裝填（prompts/packer.ts）。
//
// - 候選來自模組的記憶掛點（GameModule.memory：紀要、舊事實、人物檔案、章節摘要……）與被關鍵字觸發的世界知識片段
//   （world/knowledge.ts：一個條目只送概述與最相關的幾段，KNOWLEDGE_PER_ENTRY）；打分與排序在這裡統一做，
//   模組只提供候選、補充回想線索、過濾（知情過濾、知識解鎖）。
// - 只給敘事的段（audience: narrator）送進 prompt 時前面加上 NARRATOR_ONLY_NOTE（02 章 §2.5）。
// - 只讀狀態、不擲骰、不讀系統時間（INV-3）：同一個狀態、同樣的輸入一定得到同樣的結果，重播與存讀檔之後也一樣。
//   一輪之外也能單獨呼叫（之後的工具呼叫 recall(query) 用）。
// - 檢索紀錄（RecallTrace）給介面的「檢視」：每個候選的分數、入選理由與結果，只活在這一輪的結果裡。

import { MINUTES_PER_DAY } from '../core/types'
import type { MemoryItem, RecallQuery } from '../kernel/types'
import type { RecallTrace, ScoreParts } from '../prompts/compose'
import type { PackResult, PackUnit } from '../prompts/packer'
import type { TaskId } from '../prompts/types'
import { entryChunks } from '../world/knowledge'
import { loreHits, selectLore } from '../world/lore'
import { foldText } from '../world/names'
import { presentNpcIds } from './context'
import type { Session } from './session'
import { locationName, moduleCtx, personName } from './session'

// ---- 暫定值（ADR 0010；集中在這裡，之後依實測調整） ----

/** 分數的權重：相關度、重要度、新近度、人物與地點 */
export const RECALL_WEIGHTS: ScoreParts = { relevance: 0.35, importance: 0.25, recency: 0.2, entity: 0.2 }
/** 新近度的半衰期：7 個遊戲日 */
export const RECENCY_HALF_LIFE = 7 * MINUTES_PER_DAY
/** 人物與地點：段的人物在場、被提到、段發生在目前的地點 */
export const ENTITY_SCORES = { present: 1, mentioned: 0.6, location: 0.4 }
/** 沒有寫重要度的段（02 章 §2.2.1 的 1–5） */
export const DEFAULT_IMPORTANCE = 2
/** 入選理由「關鍵詞」的門檻：這一段有多少是在講現在的場景 */
const KEYWORD_REASON = 0.15
/** 入選理由「重要度 n」的門檻 */
const IMPORTANCE_REASON = 4
/** 檢索紀錄的預覽字數 */
const PREVIEW_MAX = 40
/** 一個被觸發的世界書條目最多送幾段（第 0 段一定在，其餘依和這一輪的相關度；送給 AI 看的篇幅，ADR 0023） */
export const KNOWLEDGE_PER_ENTRY = 3
/** 只給敘事的段（audience: narrator）送進 prompt 時加在最前面的一行（02 章 §2.5「知識與主角認知分開」） */
export const NARRATOR_ONLY_NOTE = '（敘事背景：主角目前不知道這件事，正文不要讓主角或旁白說破）'

export interface RankedMemory {
  item: MemoryItem
  score: number
  parts: ScoreParts
  /** 給人看的入選理由（段自己的理由在前） */
  reasons: string[]
}

export interface RankOptions {
  /** 覆寫個別權重 */
  weights?: Partial<ScoreParts>
  /** 換掉相關度（之後加向量的掛點；ADR 0010）。回傳 undefined 時用關鍵詞 */
  relevance?: (item: MemoryItem, q: RecallQuery) => number | undefined
}

/** 被模組過濾掉的候選（hook：「模組 id.掛點 id」） */
export interface FilteredMemory {
  id: string
  hook: string
  item: MemoryItem
}

/**
 * 關鍵詞：先正規化（全形、大小寫、簡繁；world/names.ts），中日韓字兩字一組，英數取 2 字以上的詞。
 * 只用來比對，不拿來顯示。
 */
export function tokenize(text: string): Set<string> {
  const grams = new Set<string>()
  const t = foldText(text)
  for (const seg of t.replace(/[^一-鿿]/g, ' ').split(/\s+/)) for (let i = 0; i + 1 < seg.length; i++) grams.add(seg.slice(i, i + 2))
  for (const w of t.match(/[a-z0-9]{2,}/g) ?? []) grams.add(w)
  return grams
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const sum = (xs: Iterable<number>) => {
  let n = 0
  for (const x of xs) n += x
  return n
}

/**
 * 打分與排序（純函式；ADR 0010）：
 * - 相關度：關鍵詞以 IDF 加權（候選集合內算）。relText＝這一段有多少是在講現在的場景，relFocus＝回想線索有多少在這一段找得到，取大的；
 *   minRelevance 是下限，opts.relevance 可以換掉關鍵詞（向量）。
 * - 重要度 (clamp(重要度, 1, 5) − 1) / 4；新近度以半衰期衰減，沒有時間取 0.5；人物與地點取在場、被提到、同一個地點的最大值。
 * - 釘選的排最前面（彼此新的在前）；其餘分數高的在前，同分新的在前（沒有時間的在後），再依 id。
 */
/** 一段文字的關鍵詞相關度（keywordScores） */
export interface KeywordScore {
  /** 這一段的關鍵詞 */
  grams: Set<string>
  /** 這一段有多少是在講現在的場景（掃描文字） */
  relText: number
  /** 回想線索有多少在這一段找得到 */
  relFocus: number
}

/**
 * 關鍵詞相關度（純函式）：IDF 在 texts 這一組之間算（不在任何一段裡的詞——回想線索——當作只出現在一段）。
 * relText＝這一段的關鍵詞裡有多少（IDF 加權）出現在掃描文字；relFocus＝回想線索的關鍵詞有多少出現在這一段
 */
export function keywordScores(texts: readonly string[], q: Pick<RecallQuery, 'text' | 'focus'>): KeywordScore[] {
  const n = texts.length
  const grams = texts.map(tokenize)
  const df = new Map<string, number>()
  for (const g of grams) for (const x of g) df.set(x, (df.get(x) ?? 0) + 1)
  const idf = (g: string) => Math.log(1 + n / Math.max(1, df.get(g) ?? 0))
  const textGrams = tokenize(q.text)
  const focusGrams = new Set(q.focus.flatMap((f) => [...tokenize(f)]))
  const focusWeight = sum([...focusGrams].map(idf))
  return grams.map((g) => {
    const own = sum([...g].map(idf))
    return {
      grams: g,
      relText: own > 0 ? sum([...g].filter((x) => textGrams.has(x)).map(idf)) / own : 0,
      relFocus: focusWeight > 0 ? sum([...g].filter((x) => focusGrams.has(x)).map(idf)) / focusWeight : 0,
    }
  })
}

export function rankMemory(items: MemoryItem[], q: RecallQuery, opts: RankOptions = {}): RankedMemory[] {
  const w = { ...RECALL_WEIGHTS, ...opts.weights }
  const kw = keywordScores(
    items.map((it) => it.text),
    q,
  )
  const cues = q.focus.map((f) => ({ cue: f, grams: tokenize(f) }))
  const present = new Set(q.present)
  const mentioned = new Set(q.mentioned)
  const nameOf = (id: string) => q.names?.[id] ?? id

  const ranked = items.map((item, i): RankedMemory => {
    const { grams: g, relText, relFocus } = kw[i]!
    const relevance = Math.max(item.minRelevance ?? 0, opts.relevance?.(item, q) ?? Math.max(relText, relFocus))
    const imp = clamp(item.importance ?? DEFAULT_IMPORTANCE, 1, 5)
    const recency = item.time === undefined ? 0.5 : Math.pow(0.5, Math.max(0, q.time - item.time) / RECENCY_HALF_LIFE)
    const ents = item.entities ?? []
    const inScene = ents.filter((id) => present.has(id))
    const named = ents.filter((id) => mentioned.has(id) && !present.has(id))
    const here = item.location !== undefined && item.location === q.location
    const entity = inScene.length ? ENTITY_SCORES.present : named.length ? ENTITY_SCORES.mentioned : here ? ENTITY_SCORES.location : 0
    const parts: ScoreParts = { relevance, importance: (imp - 1) / 4, recency, entity }
    const score = w.relevance * parts.relevance + w.importance * parts.importance + w.recency * parts.recency + w.entity * parts.entity
    const hits = cues.filter((c) => [...c.grams].some((x) => g.has(x))).map((c) => c.cue)
    const reasons = [
      ...(item.reasons ?? []),
      ...(item.pinned ? ['一律帶入'] : []),
      ...(inScene.length ? [`在場：${inScene.map(nameOf).join('，')}`] : []),
      ...(named.length ? [`提到：${named.map(nameOf).join('，')}`] : []),
      ...(here ? ['同一個地點'] : []),
      ...(hits.length ? [`回想線索：${hits.join('，')}`] : []),
      ...(relText >= KEYWORD_REASON ? ['關鍵詞'] : []),
      ...(imp >= IMPORTANCE_REASON ? [`重要度 ${imp}`] : []),
    ]
    return { item, score, parts, reasons }
  })
  const newer = (a: MemoryItem, b: MemoryItem) => (a.time === undefined ? (b.time === undefined ? 0 : 1) : b.time === undefined ? -1 : b.time - a.time)
  return ranked.sort((a, b) => {
    const pa = a.item.pinned ? 1 : 0
    const pb = b.item.pinned ? 1 : 0
    if (pa !== pb) return pb - pa
    if (!pa && a.score !== b.score) return b.score - a.score
    return newer(a.item, b.item) || (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0)
  })
}

const cleanCues = (xs: readonly unknown[], into: string[] = []) => {
  for (const x of xs) {
    const t = typeof x === 'string' ? x.trim() : ''
    if (t && !into.includes(t)) into.push(t)
  }
  return into
}

/**
 * 這一輪要想起什麼（02 章 §3.1）：在場、被提到的人物，目前地點，回想線索。
 * 模組的 query 掛點可以補充回想線索（行程、合約）；補完之後再找一次被提到的人物（線索裡的名字也算）。
 */
export function memoryQuery(s: Session, task: TaskId, input: { text: string; focus?: readonly string[] }): RecallQuery {
  const ctx = moduleCtx(s)
  const present = presentNpcIds(s)
  const mentionedIn = (focus: string[]) =>
    s.kernel
      .readOnly(() => ctx.entities.mentionedIn('npc', [input.text, ...focus].join('\n')))
      .map((e) => e.id)
      .filter((id) => !present.includes(id))
  const focus = cleanCues(input.focus ?? [])
  const q: RecallQuery = {
    task,
    text: input.text,
    focus,
    turn: s.state.turn,
    time: s.state.time,
    location: s.state.locationId,
    present,
    mentioned: mentionedIn(focus),
  }
  for (const { hook } of s.kernel.memoryHooks(task)) {
    if (!hook.query) continue
    const more = s.kernel.readOnly(() => hook.query!(ctx, { ...q, focus: [...focus], present: [...present], mentioned: [...q.mentioned] }))
    if (Array.isArray(more?.focus)) cleanCues(more.focus, focus)
  }
  q.mentioned = mentionedIn(focus)
  const names: Record<string, string> = { [q.location]: locationName(s) }
  for (const id of [...present, ...q.mentioned]) names[id] = personName(s, id)
  q.names = names
  return q
}

/**
 * 世界知識的候選（02 章 §2.5、§3.2；ADR 0010、0023）：
 * 1. 這一輪被觸發的條目：掃描文字（玩家輸入、最近幾段正文、地點、判定結果）加上回想線索裡出現了條目的關鍵字。
 * 2. 每個條目取送給這個任務的片段（只給敘事的只有 narration）。
 * 3. 一個條目最多 KNOWLEDGE_PER_ENTRY 段：第 0 段（通常是概述）一定在；其餘依關鍵詞相關度（relText 與 relFocus 取大的，
 *    IDF 只在這個條目的片段之間算）取前幾段，相關度 0 的不取。
 * 之後照常進過濾掛點（知識解鎖）與打分。
 */
export function knowledgeItems(s: Session, q: Pick<RecallQuery, 'task' | 'text' | 'focus'>): MemoryItem[] {
  const scan = [q.text, ...q.focus].join('\n')
  const out: MemoryItem[] = []
  for (const e of selectLore(s.world, q.task, scan).triggered) {
    const chunks = entryChunks(s.world, e.id).filter((c) => c.tasks.includes(q.task))
    if (!chunks.length) continue
    const kw = keywordScores(
      chunks.map((c) => c.text),
      q,
    )
    const more = chunks
      .map((c, i) => ({ i, rel: Math.max(kw[i]!.relText, kw[i]!.relFocus) }))
      .filter((x) => x.i > 0 && x.rel > 0)
      .sort((a, b) => b.rel - a.rel || a.i - b.i)
      .slice(0, KNOWLEDGE_PER_ENTRY - 1)
      .map((x) => x.i)
    const reason = `被關鍵字觸發：${loreHits(e, scan).join('，')}`
    for (const i of [0, ...more.sort((a, b) => a - b)]) {
      const c = chunks[i]!
      out.push({ id: c.id, kind: 'knowledge', text: c.text, importance: 3, minRelevance: 0.5, ...(c.audience === 'narrator' ? { audience: 'narrator' as const } : {}), reasons: [reason] })
    }
  }
  return out
}

/**
 * 撈候選：各模組的 collect（依載入順序）→ 被關鍵字觸發的世界知識片段 → 所有模組的 filter（不分任務）→ 同一個 id 只留第一個、去掉空文字。
 */
export function collectMemory(s: Session, q: RecallQuery): { items: MemoryItem[]; filtered: FilteredMemory[] } {
  const ctx = moduleCtx(s)
  const raw: MemoryItem[] = []
  for (const { hook } of s.kernel.memoryHooks(q.task)) if (hook.collect) raw.push(...(s.kernel.readOnly(() => hook.collect!(ctx, q)) ?? []))
  // 世界知識：被關鍵字觸發的條目的片段（概述與最相關的幾段）
  raw.push(...knowledgeItems(s, q))
  const filters = s.kernel.memoryHooks().filter((h) => h.hook.filter)
  const items: MemoryItem[] = []
  const filtered: FilteredMemory[] = []
  const seen = new Set<string>()
  for (const first of raw) {
    let item: MemoryItem | null = first
    for (const { moduleId, hook } of filters) {
      const before: MemoryItem = item
      item = s.kernel.readOnly(() => hook.filter!(ctx, before, q))
      if (!item) {
        if (!seen.has(before.id)) filtered.push({ id: before.id, hook: `${moduleId}.${hook.id}`, item: before })
        seen.add(before.id)
        break
      }
    }
    if (!item || seen.has(item.id) || !item.text?.trim()) continue
    seen.add(item.id)
    items.push(item)
  }
  return { items, filtered }
}

/** 查詢 → 撈候選 → 打分。只讀狀態，一輪之外也能單獨呼叫 */
export function recallMemory(
  s: Session,
  task: TaskId,
  input: { text: string; focus?: readonly string[] },
  opts?: RankOptions,
): { query: RecallQuery; ranked: RankedMemory[]; filtered: FilteredMemory[] } {
  const query = memoryQuery(s, task, input)
  const { items, filtered } = collectMemory(s, query)
  return { query, ranked: rankMemory(items, query, opts), filtered }
}

/** 記憶段 → 裝填單位（kind、score 只給檢視用）。只給敘事的段前面加上 NARRATOR_ONLY_NOTE */
export function memoryUnit(r: RankedMemory): PackUnit {
  const { item } = r
  return {
    id: item.id,
    category: 'memory',
    text: item.audience === 'narrator' ? `${NARRATOR_ONLY_NOTE}\n${item.text}` : item.text,
    kind: item.kind,
    score: r.score,
    ...(item.covers?.length ? { covers: [...item.covers] } : {}),
    ...(item.coveredBy?.length ? { coveredBy: [...item.coveredBy] } : {}),
  }
}

const preview = (text: string) => {
  const cs = [...text.replace(/\s+/g, ' ').trim()]
  return cs.length > PREVIEW_MAX ? `${cs.slice(0, PREVIEW_MAX - 1).join('')}…` : cs.join('')
}

const ZERO: ScoreParts = { relevance: 0, importance: 0, recency: 0, entity: 0 }

/**
 * 檢索紀錄（給介面的「檢視」）：依排序列出全部候選，被過濾的排最後。
 * included＝pack.memory 的那些；covered＝被最近正文、章節摘要或已載入的段涵蓋；其餘是預算用完沒載入。
 */
export function recallTrace(r: { query: RecallQuery; ranked: RankedMemory[]; filtered: FilteredMemory[] }, pack: PackResult): RecallTrace {
  const q = r.query
  const nameOf = (id: string) => q.names?.[id] ?? id
  const included = new Set(pack.memory.map((u) => u.id))
  const covered = new Set(pack.covered)
  return {
    query: { focus: [...q.focus], present: q.present.map(nameOf), mentioned: q.mentioned.map(nameOf), location: nameOf(q.location) },
    items: [
      ...r.ranked.map((x) => ({
        id: x.item.id,
        kind: x.item.kind,
        preview: preview(x.item.text),
        score: x.score,
        parts: { ...x.parts },
        pinned: !!x.item.pinned,
        reasons: [...x.reasons],
        status: included.has(x.item.id) ? ('included' as const) : covered.has(x.item.id) ? ('covered' as const) : ('budget' as const),
      })),
      ...r.filtered.map((f) => ({
        id: f.id,
        kind: f.item.kind,
        preview: preview(f.item.text ?? ''),
        score: 0,
        parts: { ...ZERO },
        pinned: !!f.item.pinned,
        reasons: [...(f.item.reasons ?? [])],
        status: 'filtered' as const,
        by: f.hook,
      })),
    ],
  }
}
