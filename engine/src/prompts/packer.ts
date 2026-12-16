// Context 預算分配器（01 章 §10）。
// 保護類（directive / setting / state）完整載入；累積類（memory / recent）以「段」為單位裝到門檻為止，不截斷任何一段。

export type BudgetCategory = 'directive' | 'setting' | 'state' | 'memory' | 'recent'

export interface PackUnit {
  id: string
  category: 'memory' | 'recent'
  text: string
  /** 預估 token 數；省略時由 estimateTokens 計算 */
  tokens?: number
  /**
   * 載入後蓋掉的鍵（02 章 §2.2.2 原則六、ADR 0010）：例：最近正文蓋掉 'turn:12'、章節摘要蓋掉 'chapter:ch1'、
   * 紀要蓋掉它文字裡寫到的事實 'fact:…'
   */
  covers?: string[]
  /** 任一個鍵已經被蓋掉時不載入、不佔預算（id 記在 PackResult.covered） */
  coveredBy?: string[]
  /** 記憶段的種類（record、fact、entity……；只給檢視用） */
  kind?: string
  /** 檢索分數（只給檢視用；順序由呼叫端排好） */
  score?: number
}

export interface PackPolicy {
  /** 總預算（token），已扣除輸出保留 */
  budget: number
  shares: { memory: number; recent: number }
}

export interface PackResult {
  /** 依檢索分數排列 */
  memory: PackUnit[]
  /** 依時間由舊到新排列（已經反轉回閱讀順序） */
  recent: PackUnit[]
  stoppedAt: { memory?: string; recent?: string }
  /** 跳過、不佔預算的段 id：已經被載入的段蓋掉（coveredBy），或和已載入的段同一個 id、同樣的文字 */
  covered: string[]
  protectedTokens: number
  totalTokens: number
  warnings: string[]
}

export const DEFAULT_SHARES = { memory: 0.4, recent: 0.6 }

/** 粗估 token：中日韓字元約 1 token，其他字元約 4 個 1 token。只用於預算，不求精確。 */
export function estimateTokens(text: string): number {
  let cjk = 0
  let other = 0
  for (const ch of text) {
    if (/[　-鿿가-힯＀-￯]/.test(ch)) cjk++
    else other++
  }
  return cjk + Math.ceil(other / 4)
}

const tokensOf = (u: PackUnit) => (u.tokens ??= estimateTokens(u.text))

interface CategoryState {
  units: PackUnit[]
  next: number
  used: number
  out: PackUnit[]
}

/** 已經載入的段：id、文字、蓋掉的鍵；跳過的段 id */
interface Loaded {
  seen: Set<string>
  keys: Set<string>
  covered: string[]
}

/**
 * 裝一個類別：門檻是「停止載入下一段」的判斷點；跨過門檻的那一段仍完整保留，
 * 但若會使總量超過硬上限則不載入。
 * 去重（01 章 §10.2 第 8 步、02 章 §2.2.2 原則六）：每段載入前先看，被蓋掉的（coveredBy 有已經蓋掉的鍵）、
 * 和已載入的段同 id 或同樣文字的，直接跳過、不佔預算。
 */
function fill(s: CategoryState, threshold: number, hard: { remain: number }, done: Loaded, minUnits: number) {
  while (s.next < s.units.length) {
    if (s.used >= threshold && s.out.length >= minUnits) break
    const u = s.units[s.next]!
    const key = u.text.trim()
    if (done.seen.has(u.id) || done.seen.has(key) || u.coveredBy?.some((k) => done.keys.has(k))) {
      if (!done.covered.includes(u.id)) done.covered.push(u.id)
      s.next++
      continue
    }
    const t = tokensOf(u)
    if (t > hard.remain) break
    s.out.push(u)
    done.seen.add(u.id)
    done.seen.add(key)
    for (const k of u.covers ?? []) done.keys.add(k)
    s.used += t
    hard.remain -= t
    s.next++
  }
}

/**
 * @param protectedTexts 保護類的全部文字（只用來計算預算）
 * @param memory 已依檢索分數由高到低排序
 * @param recent 已依時間由新到舊排序
 */
export function packContext(
  protectedTexts: string[],
  memory: PackUnit[],
  recent: PackUnit[],
  policy: PackPolicy,
): PackResult {
  const warnings: string[] = []
  const protectedTokens = protectedTexts.reduce((a, t) => a + estimateTokens(t), 0)
  if (protectedTokens > policy.budget * 0.5) {
    warnings.push(`保護類內容佔總預算 ${Math.round((protectedTokens / policy.budget) * 100)}%，建議精簡世界設定或自訂區塊`)
  }
  const R = Math.max(0, policy.budget - protectedTokens)
  const hard = { remain: R }
  const done: Loaded = { seen: new Set(), keys: new Set(), covered: [] }
  const rec: CategoryState = { units: recent, next: 0, used: 0, out: [] }
  const mem: CategoryState = { units: memory, next: 0, used: 0, out: [] }
  const Tr = R * policy.shares.recent
  const Tm = R * policy.shares.memory

  // 最新一段一律載入（銜接需要），但仍受硬上限限制。recent 先裝：最近正文涵蓋的輪次，紀要不再載入
  fill(rec, Tr, hard, done, 1)
  // 回流：recent 用不完的額度加給 memory
  fill(mem, Tm + Math.max(0, Tr - rec.used), hard, done, 0)
  // 反之亦然：memory 用不完的額度讓 recent 繼續往回載入（只往回連續，不跳段）。
  // 已知的小例外：這時載入的較早正文，它的紀要可能已經在 memory 裡（dev/architecture.md §16）
  const memLeft = Math.max(0, Tm - mem.used)
  if (memLeft > 0) fill(rec, Tr + memLeft, hard, done, 1)

  if (recent.length && !rec.out.length) warnings.push('最新一段正文超過可用預算，未能載入')

  const stoppedAt: PackResult['stoppedAt'] = {}
  if (mem.next < memory.length) stoppedAt.memory = memory[mem.next]!.id
  if (rec.next < recent.length) stoppedAt.recent = recent[rec.next]!.id
  return {
    memory: mem.out,
    recent: [...rec.out].reverse(),
    stoppedAt,
    covered: done.covered,
    protectedTokens,
    totalTokens: protectedTokens + mem.used + rec.used,
    warnings,
  }
}
