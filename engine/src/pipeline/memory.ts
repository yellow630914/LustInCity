// 記憶檢索（01 章 §10、02 章 §3、ADR 0010）：撈候選 → 打分 → 交給裝填（prompts/packer.ts）。
//
// - 候選來自模組的記憶掛點（GameModule.memory：紀要、舊事實、人物檔案、章節摘要……）與被關鍵字觸發的世界知識片段
//   （world/knowledge.ts：一個條目只送概述與最相關的幾段，KNOWLEDGE_PER_ENTRY）；打分與排序在這裡統一做，
//   模組只提供候選、補充回想線索、過濾（知情過濾、知識解鎖）。
// - 只給敘事的段（audience: narrator）送進 prompt 時前面加上 NARRATOR_ONLY_NOTE（02 章 §2.5）。
// - 分數下限（RECALL_MIN_SCORE）：沒有釘選的段分數不到下限就不載入；釘選的段（最近 3 章）不看下限，只受預算的硬上限（ADR 0025）。
// - 只在查詢明確指到時才是候選的段（MemoryItem.onlyWhenCued，例：被章節涵蓋的紀要）：回想線索命中（cueHits）才留下。
// - 只讀狀態、不擲骰、不讀系統時間（INV-3）：同一個狀態、同樣的輸入一定得到同樣的結果，重播與存讀檔之後也一樣。
//   一輪之外也能單獨呼叫（之後的工具呼叫 recall(query) 用）。
// - 檢索紀錄（RecallTrace）給介面的「檢視」：每個候選的分數、入選理由與結果，只活在這一輪的結果裡。

import { MINUTES_PER_DAY } from '../core/types'
import type { MemoryItem, RecallQuery } from '../kernel/types'
import type { RecallTrace, ScoreParts } from '../prompts/compose'
import type { PackResult, PackUnit } from '../prompts/packer'
import type { TaskId } from '../prompts/types'
import { entryChunks } from '../world/knowledge'
import { loreHits, NARRATOR_ONLY_NOTE, selectLore } from '../world/lore'
import { foldText } from '../world/names'
import { presentNpcIds, remoteNpcIds } from './context'
import type { Session } from './session'
import { locationName, locationOf, moduleCtx, personName } from './session'

// ---- 暫定值（ADR 0010；集中在這裡，之後依實測調整） ----

/** 分數的權重：相關度、重要度、新近度、人物與地點 */
export const RECALL_WEIGHTS: ScoreParts = { relevance: 0.35, importance: 0.25, recency: 0.2, entity: 0.2 }
/** 新近度的半衰期：7 個遊戲日 */
export const RECENCY_HALF_LIFE = 7 * MINUTES_PER_DAY
/** 人物與地點：段的人物在場、被提到、段發生在目前的地點 */
export const ENTITY_SCORES = { present: 1, mentioned: 0.6, location: 0.4 }
/** 沒有寫重要度的段（02 章 §2.2.1 的 1–5） */
export const DEFAULT_IMPORTANCE = 2
/**
 * 分數下限（使用者 2026-12-17 裁決 4；暫定，白箱再調）：沒有釘選的段，分數（四項加權後的 0–1）不到這個值就不載入，
 * 檢索紀錄記成 low。和這一輪無關的舊紀要（重要度 4 也一樣）不再因為預算用不完就全部載入（探針 P-4）
 */
export const RECALL_MIN_SCORE = 0.35
/** 入選理由「關鍵詞」的門檻：這一段有多少是在講現在的場景 */
const KEYWORD_REASON = 0.15
/** 入選理由「重要度 n」的門檻 */
const IMPORTANCE_REASON = 4
/** 檢索紀錄的預覽字數 */
const PREVIEW_MAX = 40
/** 一個被觸發的世界書條目最多送幾段（第 0 段一定在，其餘依和這一輪的相關度；送給 AI 看的篇幅，ADR 0023） */
export const KNOWLEDGE_PER_ENTRY = 3
/** 世界知識片段的重要度（沒有時間：新近度 0.5）。分數主要看片段自己的相關度（ADR 0025） */
export const KNOWLEDGE_IMPORTANCE = 3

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
/** 有限的數字才用，否則用 fallback（模組或舊資料寫出 NaN、Infinity 時，分數仍是有限的數字，排序與輸入順序無關；M2-BND-10） */
const finite = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
const sum = (xs: Iterable<number>) => {
  let n = 0
  for (const x of xs) n += x
  return n
}

/** 一段文字的關鍵詞相關度（keywordScores） */
export interface KeywordScore {
  /** 這一段的關鍵詞 */
  grams: Set<string>
  /** 這一段有多少是在講現在的場景（掃描文字） */
  relText: number
  /** 回想線索有多少在這一段找得到：每個線索各算，取最大（M2-WB-01） */
  relFocus: number
}

/** 線索裡要拿掉的詞：文字、兩個字以上（正規化後）才算，一個字的會誤傷別的詞；長的先拿。不是清單時當作沒有寫（模組寫錯不中斷檢索） */
const omitWords = (words: readonly string[] | undefined) =>
  [...new Set((Array.isArray(words) ? words : []).filter((w): w is string => typeof w === 'string').map((w) => foldText(w).trim()))]
    .filter((w) => [...w].length >= 2)
    .sort((a, b) => [...b].length - [...a].length)

/**
 * 線索拿掉這些詞之後的文字（MemoryItem.cueOmit；ADR 0033）：正規化後比對，拿掉的地方換成空白，前後的字不會接成新的二字詞。
 * 例：「向阿Ken借的兩百元」拿掉「阿Ken」→「向 借的兩百元」（關鍵詞：借的、的兩、兩百、百元）
 */
export function cueWithout(cue: string, words: readonly string[] | undefined): string {
  const ws = omitWords(words)
  if (!ws.length) return cue
  let t = foldText(cue)
  for (const w of ws) t = t.split(w).join(' ')
  return t
}

/**
 * 關鍵詞相關度（純函式）：IDF 在 texts 這一組之間算（不在任何一段裡的詞——回想線索——當作只出現在一段）。
 * relText＝這一段的關鍵詞裡有多少（IDF 加權）出現在掃描文字；
 * relFocus＝每個回想線索各算「它的關鍵詞有多少（IDF 加權）出現在這一段」，取最大（M2-WB-01）。和「明確指到」（cueHits）一樣以
 * 一個線索為單位：線索多時，被其中一個線索指到的段不會被其他線索稀釋（原本把全部線索併成一個集合算比例，四個線索時
 * 只被一個指到的舊紀要從 0.67 掉到 0.29）。沒有關鍵詞的線索（一個字、只有標點）不算。
 * omit[i]：第 i 段的 MemoryItem.cueOmit——算這一段的 relFocus 時，線索先拿掉這些詞（拿掉之後沒有關鍵詞的線索不算；ADR 0033）
 */
export function keywordScores(
  texts: readonly string[],
  q: Pick<RecallQuery, 'text' | 'focus'>,
  omit: readonly (readonly string[] | undefined)[] = [],
): KeywordScore[] {
  const n = texts.length
  const grams = texts.map(tokenize)
  const df = new Map<string, number>()
  for (const g of grams) for (const x of g) df.set(x, (df.get(x) ?? 0) + 1)
  const idf = (g: string) => Math.log(1 + n / Math.max(1, df.get(g) ?? 0))
  const textGrams = tokenize(q.text)
  // 每個線索自己的關鍵詞（沒有關鍵詞的線索——一個字、只有標點——不算相關度，和原本一樣）
  const cueGrams = (focus: readonly string[]) => focus.map((f) => [...tokenize(f)]).filter((c) => c.length)
  const cues = cueGrams(q.focus)
  const focusOf = (cue: string[], g: Set<string>) => sum(cue.filter((x) => g.has(x)).map(idf)) / sum(cue.map(idf))
  return grams.map((g, i) => {
    const own = sum([...g].map(idf))
    const mine = omitWords(omit[i]).length ? cueGrams(q.focus.map((f) => cueWithout(f, omit[i]))) : cues
    return {
      grams: g,
      relText: own > 0 ? sum([...g].filter((x) => textGrams.has(x)).map(idf)) / own : 0,
      relFocus: Math.max(0, ...mine.map((c) => focusOf(c, g))),
    }
  })
}

/**
 * 打分與排序（純函式；ADR 0010、0025）：
 * - 相關度：關鍵詞以 IDF 加權（候選集合內算；比對 matchText，省略時 text）。relText＝這一段有多少是在講現在的場景，
 *   relFocus＝回想線索有多少在這一段找得到，取大的；minRelevance 是下限，opts.relevance 可以換掉關鍵詞（向量）。
 * - 重要度 (clamp(重要度, 1, 5) − 1) / 4；新近度以半衰期衰減，沒有時間取 0.5；不是有限的數字時當作沒有寫（M2-BND-10）。
 * - 人物與地點：段裡的人（entities 算在場、mentions 算只被提到）× 這一輪的人（在場、被提到），取最大；
 *   在場 × 在場＝1，其中一邊只是提到＝0.6，兩邊都只是提到＝0.36；都沒有時同一個地點 0.4（探針 P-9）。
 * - 釘選的排最前面（彼此新的在前）；其餘分數高的在前，同分新的在前（沒有時間的在後），再依 id。
 */
export function rankMemory(items: MemoryItem[], q: RecallQuery, opts: RankOptions = {}): RankedMemory[] {
  const w = { ...RECALL_WEIGHTS, ...opts.weights }
  const kw = keywordScores(
    items.map((it) => it.matchText ?? it.text),
    q,
    items.map((it) => it.cueOmit),
  )
  const cues = q.focus.map((f) => ({ cue: f, grams: tokenize(f) }))
  // 入選理由「回想線索」也照這一段的 cueOmit 算（和相關度一致）
  const cuesOf = (it: MemoryItem) => (omitWords(it.cueOmit).length ? q.focus.map((f) => ({ cue: f, grams: tokenize(cueWithout(f, it.cueOmit)) })) : cues)
  const present = new Set(q.present)
  const mentioned = new Set(q.mentioned)
  const nameOf = (id: string) => q.names?.[id] ?? id
  const now = finite(q.time, 0)
  const { present: P, mentioned: M, location: L } = ENTITY_SCORES

  const ranked = items.map((item, i): RankedMemory => {
    const { grams: g, relText, relFocus } = kw[i]!
    const relevance = clamp(Math.max(finite(item.minRelevance, 0), finite(opts.relevance?.(item, q), Math.max(relText, relFocus))), 0, 1)
    const imp = clamp(finite(item.importance, DEFAULT_IMPORTANCE), 1, 5)
    const t = finite(item.time, NaN)
    const recency = Number.isNaN(t) ? 0.5 : Math.pow(0.5, Math.max(0, now - t) / RECENCY_HALF_LIFE)
    // 這一段的人（在場 1、只被提到 M）× 這一輪的人（在場 1、被提到 M）；兩邊都在場的理由寫「在場」，其餘寫「提到」
    const inItem = new Map<string, number>()
    for (const id of item.entities ?? []) inItem.set(id, P)
    for (const id of item.mentions ?? []) if (!inItem.has(id)) inItem.set(id, M)
    const inScene: string[] = []
    const named: string[] = []
    let personScore = 0
    for (const [id, a] of inItem) {
      const b = present.has(id) ? P : mentioned.has(id) ? M : 0
      if (!b) continue
      personScore = Math.max(personScore, a * b)
      ;(a === P && b === P ? inScene : named).push(id)
    }
    const here = item.location !== undefined && item.location === q.location
    const entity = personScore || (here ? L : 0)
    const parts: ScoreParts = { relevance, importance: (imp - 1) / 4, recency, entity }
    const score = w.relevance * parts.relevance + w.importance * parts.importance + w.recency * parts.recency + w.entity * parts.entity
    const hits = cuesOf(item).filter((c) => [...c.grams].some((x) => g.has(x))).map((c) => c.cue)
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
  // 沒有時間（或不是有限的數字，M2-BND-10）的排在有時間的後面
  const timeOf = (x: MemoryItem) => finite(x.time, NaN)
  const newer = (a: MemoryItem, b: MemoryItem) => {
    const ta = timeOf(a)
    const tb = timeOf(b)
    return Number.isNaN(ta) ? (Number.isNaN(tb) ? 0 : 1) : Number.isNaN(tb) ? -1 : tb - ta
  }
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
  // 遠端場景的參與者照在場打分（ADR 0044 §1）：他們的檔案已經在狀態區，人物的記憶掛點不重複放
  const present = [...new Set([...presentNpcIds(s), ...remoteNpcIds(s)])]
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
 * 一個線索有多少落在這段文字裡（0–1）：線索的關鍵詞（tokenize）在這段裡找得到的比例，weight 是每個關鍵詞的權重（省略時都是 1）。
 * 線索沒有關鍵詞（一個字、只有標點）時看正規化後的文字有沒有包含它
 */
function coverage(cue: string, grams: Set<string>, text: string, weight: (g: string) => number = () => 1): number {
  const cg = [...tokenize(cue)]
  if (!cg.length) {
    const c = foldText(cue).trim()
    return c && foldText(text).includes(c) ? 1 : 0
  }
  const all = sum(cg.map(weight))
  return all > 0 ? sum(cg.filter((g) => grams.has(g)).map(weight)) / all : 0
}

/** 「明確指到」的門檻：一個回想線索的關鍵詞至少一半在這段裡（ADR 0025） */
export const CUE_HIT = 0.5

/**
 * 這一輪的查詢明確指到這段文字的回想線索（ADR 0025）：線索的關鍵詞（兩字一組，正規化後）至少一半（CUE_HIT）出現在文字裡。
 * 例：線索「房租欠了多少」→ 房租、租欠、欠了、了多、多少 五組有三組在「室友說房租欠了九千」裡 → 指到；「上週的飯局」對「和小美吃飯」→ 沒有指到。
 * MemoryItem.onlyWhenCued 的段（被章節涵蓋的紀要）只在有線索指到時才是候選
 */
export function cueHits(text: string, cues: readonly string[]): string[] {
  const grams = tokenize(text)
  return cues.filter((c) => coverage(c, grams, text) >= CUE_HIT)
}

/** 片段的內容裡出現了被觸發的關鍵字（片段「自己的關鍵字命中」）時的相關度：分數約 0.4，過下限（ADR 0025） */
export const KNOWLEDGE_KEY_HIT = 0.5

/**
 * 世界知識的候選（02 章 §2.5、§3.2；ADR 0010、0023、0025）：
 * 1. 這一輪被觸發的條目：掃描文字（玩家輸入、最近 scanDepth 輪正文、地點、判定結果）加上回想線索裡出現了條目的關鍵字。
 * 2. 每個條目取送給這個任務的片段（只給敘事的只有 narration）。
 * 3. 每一段依自己的內容算相關度（不含開頭的〈條目名稱〉與接續段補上的標題，M2-BND-14），取下面的最大值：
 *    - 自己的關鍵字命中：這一段的內容裡有被觸發的關鍵字 → KNOWLEDGE_KEY_HIT。第 0 段（概述）代表整個條目，條目被觸發就算；
 *    - 「分到多少」：一段文字裡、這個條目有、但不是每一段都有的關鍵詞（IDF 只在這個條目的片段之間算），出現在幾段就平分，
 *      這一段分到多少（0–1，各段加起來是 1）。
 *      每個回想線索各算（取最大，最高 1：這一輪明確要想起的）；掃描文字（玩家輸入、正文、判定結果）與目前地點的名稱、別名
 *      乘上 KNOWLEDGE_KEY_HIT（背景，和關鍵字命中同一級）。回想線索要明確指到這個條目（關鍵詞至少一半在條目裡，CUE_HIT）
 *      才不乘；只有一部分在的線索也是背景（一組偶然重疊的二字詞不會拿到滿分，M2-WB-04）；
 *    - 這一段有多少在講現在的場景（relText）。
 *    相關度寫在 minRelevance，打分時就是這一段的相關度（不再是整個條目固定的 0.5，探針 P-2）。
 * 4. 一個條目最多 KNOWLEDGE_PER_ENTRY 段：第 0 段一定是候選；其餘取相關度最高的幾段（同分時線索與地點命中得多的在前），
 *    相關度 0 的不取。
 * 之後照常進過濾掛點（知識解鎖）、打分與分數下限（RECALL_MIN_SCORE）。
 */
export function knowledgeItems(s: Session, q: Pick<RecallQuery, 'task' | 'text' | 'focus'> & Partial<Pick<RecallQuery, 'location' | 'names'>>): MemoryItem[] {
  const scan = [q.text, ...q.focus].join('\n')
  // 目前地點的名稱與別名也當線索（「目前地點一律參與」，ADR 0025）
  const loc = q.location !== undefined ? locationOf(s, q.location) : undefined
  const place = loc ? [loc.name, ...(loc.aliases ?? [])] : q.location !== undefined && q.names?.[q.location] ? [q.names[q.location]!] : []
  const out: MemoryItem[] = []
  for (const e of selectLore(s.world, q.task, scan).triggered) {
    const chunks = entryChunks(s.world, e.id).filter((c) => c.tasks.includes(q.task))
    if (!chunks.length) continue
    const hit = loreHits(e, scan)
    const keys = hit.map((k) => k.toLowerCase())
    // 只比對片段自己的內容：開頭的〈條目名稱〉每一段都有，算進去會讓每一段都「相關」（M2-BND-14）
    const kw = keywordScores(
      chunks.map((c) => c.body),
      q,
    )
    const n = chunks.length
    const df = new Map<string, number>()
    for (const k of kw) for (const g of k.grams) df.set(g, (df.get(g) ?? 0) + 1)
    const idf = (g: string) => Math.log(1 + n / Math.max(1, df.get(g) ?? 0))
    // 一段文字（掃描文字、一個回想線索、地點名稱）裡、這個條目有、但不是每一段都有的詞（分得出是哪一段），
    // 每一段分到多少（0–1，各段加起來是 1）：每個詞的權重是 IDF，出現在幾段就平分給那幾段。
    // 集中在一段 → 那一段 1；散在幾段 → 各分一些；條目裡沒有 → 0。線索沒有關鍵詞（一個字、只有標點）時看內容有沒有包含它
    const shareOf = (text: string): number[] => {
      const all = [...tokenize(text)]
      if (!all.length) return chunks.map((c) => coverage(text, kw[0]!.grams, c.body))
      const gs = all.filter((g) => df.has(g) && (n === 1 || df.get(g)! < n))
      const total = sum(gs.map(idf))
      return kw.map((k) => (total > 0 ? sum(gs.filter((g) => k.grams.has(g)).map((g) => idf(g) / df.get(g)!)) / total : 0))
    }
    // 回想線索：明確指到這個條目（線索的關鍵詞至少一半在這個條目裡，和 cueHits 同一個門檻 CUE_HIT）才是「這一輪要想起的」，
    // 分到的最高 1；只有一部分在（例：「《城市社會學》應還日期」和「社會經驗」只共用「社會」一組）時和掃描文字一樣是背景，
    // 乘上 KNOWLEDGE_KEY_HIT（M2-WB-04：一組偶然重疊的二字詞不再直接給滿分）
    const entryGrams = new Set(kw.flatMap((k) => [...k.grams]))
    const entryText = chunks.map((c) => c.body).join('\n')
    const cueShare = (cue: string) => {
      const w = coverage(cue, entryGrams, entryText) >= CUE_HIT ? 1 : KNOWLEDGE_KEY_HIT
      return shareOf(cue).map((x) => x * w)
    }
    const byScan = shareOf(q.text)
    const byCue = q.focus.map(cueShare)
    const byPlace = place.map(shareOf)
    const scored = chunks.map((c, i) => {
      const own = i === 0 || keys.some((k) => c.body.toLowerCase().includes(k)) ? KNOWLEDGE_KEY_HIT : 0
      const cue = Math.max(0, ...byCue.map((x) => x[i]!))
      const at = Math.max(0, ...byPlace.map((x) => x[i]!))
      // 關鍵字命中、掃描文字、地點是背景（最多 KNOWLEDGE_KEY_HIT）；回想線索是這一輪明確要想起的，最高 1
      const r = Math.max(own, KNOWLEDGE_KEY_HIT * byScan[i]!, cue, KNOWLEDGE_KEY_HIT * at, kw[i]!.relText)
      // 同分時，線索與地點命中得多的在前
      return { i, r, tie: sum(byCue.map((x) => x[i]!)) + at + byScan[i]! + kw[i]!.relText }
    })
    const rel = scored.map((x) => x.r)
    const more = scored
      .filter((x) => x.i > 0 && x.r > 0)
      .sort((a, b) => b.r - a.r || b.tie - a.tie || a.i - b.i)
      .slice(0, KNOWLEDGE_PER_ENTRY - 1)
      .map((x) => x.i)
    const reason = `被關鍵字觸發：${hit.join('，')}`
    for (const i of [0, ...more.sort((a, b) => a - b)]) {
      const c = chunks[i]!
      out.push({
        id: c.id,
        kind: 'knowledge',
        text: c.text,
        matchText: c.body,
        importance: KNOWLEDGE_IMPORTANCE,
        minRelevance: rel[i]!,
        ...(c.audience === 'narrator' ? { audience: 'narrator' as const } : {}),
        reasons: [reason],
      })
    }
  }
  return out
}

/**
 * 撈候選：各模組的 collect（依載入順序）→ 被關鍵字觸發的世界知識片段 → 只在查詢明確指到時才算的段（onlyWhenCued）沒有回想線索指到就不留
 * → 所有模組的 filter（不分任務）→ 同一個 id 只留第一個、去掉空文字。
 */
export function collectMemory(s: Session, q: RecallQuery): { items: MemoryItem[]; filtered: FilteredMemory[] } {
  const ctx = moduleCtx(s)
  const raw: MemoryItem[] = []
  for (const { hook } of s.kernel.memoryHooks(q.task)) if (hook.collect) raw.push(...(s.kernel.readOnly(() => hook.collect!(ctx, q)) ?? []))
  // 世界知識：被關鍵字觸發的條目的片段（概述與最相關的幾段）
  raw.push(...knowledgeItems(s, q))
  // 被章節涵蓋的紀要之類：這一輪的回想線索明確指到才是候選（使用者 2026-12-17 裁決 3、ADR 0025）
  for (let i = raw.length - 1; i >= 0; i--) {
    const it = raw[i]!
    if (it.onlyWhenCued && !cueHits(it.matchText ?? it.text ?? '', q.focus.map((f) => cueWithout(f, it.cueOmit))).length) raw.splice(i, 1)
  }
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

/** 這一段過不過分數下限：釘選的一律過（只受預算的硬上限，裁決 5）；其餘分數要到 RECALL_MIN_SCORE（裁決 4） */
export function aboveFloor(r: Pick<RankedMemory, 'item' | 'score'>): boolean {
  return !!r.item.pinned || r.score >= RECALL_MIN_SCORE
}

/** 記憶段 → 裝填單位（kind、score 只給檢視用；pinned 讓裝填不看門檻）。只給敘事的段前面加上 NARRATOR_ONLY_NOTE */
export function memoryUnit(r: RankedMemory): PackUnit {
  const { item } = r
  return {
    id: item.id,
    category: 'memory',
    text: item.audience === 'narrator' ? `${NARRATOR_ONLY_NOTE}\n${item.text}` : item.text,
    kind: item.kind,
    score: r.score,
    ...(item.pinned ? { pinned: true } : {}),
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
 * included＝pack.memory 的那些；covered＝被最近正文、章節摘要或已載入的段涵蓋；low＝分數不到下限（RECALL_MIN_SCORE）；
 * 其餘是預算用完沒載入。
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
        status: included.has(x.item.id)
          ? ('included' as const)
          : covered.has(x.item.id)
            ? ('covered' as const)
            : !aboveFloor(x)
              ? ('low' as const)
              : ('budget' as const),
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
