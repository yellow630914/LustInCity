// Context 預算分配器（01 章 §10）。
// 保護類（directive / setting / state）完整載入；累積類（memory / recent）以「段」為單位裝到門檻為止，不截斷任何一段。

export type BudgetCategory = 'directive' | 'setting' | 'state' | 'memory' | 'recent'

export interface PackUnit {
  id: string
  category: 'memory' | 'recent'
  text: string
  /** 預估 token 數；省略時由 estimateTokens 計算 */
  tokens?: number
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

/**
 * 裝一個類別：門檻是「停止載入下一段」的判斷點；跨過門檻的那一段仍完整保留，
 * 但若會使總量超過硬上限則不載入。
 */
function fill(s: CategoryState, threshold: number, hard: { remain: number }, seen: Set<string>, minUnits: number) {
  while (s.next < s.units.length) {
    if (s.used >= threshold && s.out.length >= minUnits) break
    const u = s.units[s.next]!
    const key = u.text.trim()
    if (seen.has(u.id) || seen.has(key)) {
      s.next++ // 去重：重複的段直接跳過、不佔預算
      continue
    }
    const t = tokensOf(u)
    if (t > hard.remain) break
    s.out.push(u)
    seen.add(u.id)
    seen.add(key)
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
  const seen = new Set<string>()
  const rec: CategoryState = { units: recent, next: 0, used: 0, out: [] }
  const mem: CategoryState = { units: memory, next: 0, used: 0, out: [] }
  const Tr = R * policy.shares.recent
  const Tm = R * policy.shares.memory

  // 最新一段一律載入（銜接需要），但仍受硬上限限制
  fill(rec, Tr, hard, seen, 1)
  // 回流：recent 用不完的額度加給 memory
  fill(mem, Tm + Math.max(0, Tr - rec.used), hard, seen, 0)
  // 反之亦然：memory 用不完的額度讓 recent 繼續往回載入（只往回連續，不跳段）
  const memLeft = Math.max(0, Tm - mem.used)
  if (memLeft > 0) fill(rec, Tr + memLeft, hard, seen, 1)

  if (recent.length && !rec.out.length) warnings.push('最新一段正文超過可用預算，未能載入')

  const stoppedAt: PackResult['stoppedAt'] = {}
  if (mem.next < memory.length) stoppedAt.memory = memory[mem.next]!.id
  if (rec.next < recent.length) stoppedAt.recent = recent[rec.next]!.id
  return {
    memory: mem.out,
    recent: [...rec.out].reverse(),
    stoppedAt,
    protectedTokens,
    totalTokens: protectedTokens + mem.used + rec.used,
    warnings,
  }
}
