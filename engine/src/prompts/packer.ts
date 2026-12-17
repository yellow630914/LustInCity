// Context 預算分配器（01 章 §10）。
// 保護類（directive / setting / state）完整載入；累積類（memory / recent）以「段」為單位裝到門檻為止，不截斷任何一段。
// 裝填順序（ADR 0025）：最新一段正文 → 釘選的記憶（最近 3 章；不看門檻，只受硬上限）→ 其餘最近正文 → 記憶 → 最近正文回流。
// 預算算進每一類的標題與段之間的分隔（PackPolicy.framing），整個 prompt 的估計不超過預算（探針 P-10）。
// 最近正文的窗（PackPolicy.window，正文用；ADR 0034）：呼叫端只給起點以後的輪次（章節還沒涵蓋的，加上章節最後幾輪的重疊）；窗只往後加，放不下時從最舊的一端
// 一次讓出 RECENT_SLIDE_TURNS 段。窗的上限只用穩定的量算，所以窗的位置只隨正文與章節變，相鄰兩輪的前段相同（提示快取）。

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
  /**
   * 釘選的記憶段（最近 3 章）：緊接在最新一段正文之後裝，不看門檻、只受硬上限（使用者 2026-12-17 裁決 5）。
   * 不論在 memory 的哪個位置都先裝；依給的順序（新的先）
   */
  pinned?: boolean
}

/** 一類累積內容在 prompt 裡的框（標題、段與段之間的分隔）佔的 token：第一段多算 head，之後每段多算 sep */
export interface PackFraming {
  head: number
  sep: number
}

export interface PackPolicy {
  /** 總預算（token），已扣除輸出保留 */
  budget: number
  shares: { memory: number; recent: number }
  /**
   * 每一類的標題與分隔佔的 token（composePrompt 依實際的寫法算好傳進來）；省略時當作 0。
   * pinned：釘選的記憶自己一個部分時（composePrompt 的「前情摘要」，ADR 0034）的框；省略時釘選的段和其餘記憶同一個部分（用 memory 的框）
   */
  framing?: { memory?: PackFraming; recent?: PackFraming; pinned?: PackFraming }
  /** 最近正文以窗裝填（ADR 0034）；省略時照原本的門檻與回流 */
  window?: PackWindow
}

/**
 * 最近正文的窗（ADR 0034）。recent 是可以載入的全部（呼叫端已經去掉章節涵蓋的輪次，只留最後幾輪當重疊；pipeline/context.ts 的 recentFloor），由新到舊。
 * 窗的段數只能是 m、m − step、m − 2×step……（m＝給的段數；起點從最舊的一段起算，每次讓出 step 段），取放得進上限的最大者；
 * 上限＝(budget − stable − 全部釘選的段) × share，只用穩定的量算：狀態、輸入、檢索到的記憶每輪變也不會讓窗前後跳。
 * 窗只往後加：上一輪放得下的起點，這一輪多一段時不是照樣放得下，就是讓出下一個 step 段，不會退回去
 */
export interface PackWindow {
  /** 放不下時一次讓出幾段（RECENT_SLIDE_TURNS） */
  step: number
  /** 窗的上限佔「預算扣掉穩定部分」的比例（RECENT_WINDOW_SHARE） */
  share: number
  /** 保護類裡穩定的部分（system、user 的開頭區塊、固定的任務說明與結尾）的 token；每輪會變的（狀態、輸入）不算 */
  stable: number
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
  /** 窗（PackPolicy.window 有給時）：上限，以及從最舊的一端讓出了幾段（給檢視與測試；ADR 0034） */
  window?: { cap: number; dropped: number }
}

export const DEFAULT_SHARES = { memory: 0.4, recent: 0.6 }

/**
 * 最近正文的窗放不下時，一次讓出幾段（ADR 0034）。不是每輪讓一段：讓出之後大約這麼多輪之內窗只往後加，
 * 正文請求的前段照樣命中快取。5 ≈ 一章（CHAPTER_TURNS 15 輪）的三分之一：章節正常產生時一章之內最多讓一次；
 * 章節一直沒產生（摘要失敗退避）時每 5 輪才換一次前段，而一次少掉的正文（約 1 萬 token）由那幾輪的紀要接手
 */
export const RECENT_SLIDE_TURNS = 5

/**
 * 窗的上限佔「預算扣掉穩定部分（system、固定的任務說明、釘選的章節）」的比例（ADR 0034）。
 * 其餘 25% 留給每輪會變的狀態區、輸入與檢索到的記憶（白箱長局：狀態區約 2–4k、記憶約 2–8k token）
 */
export const RECENT_WINDOW_SHARE = 0.75

/** 中日韓字元（含全形標點）約幾個 token（ADR 0034：依 Anthropic 的實際用量校正） */
export const CJK_TOKENS = 1.25
/** 其他字元（英數、空白、換行）約幾個 1 token */
export const OTHER_CHARS_PER_TOKEN = 4

/**
 * 粗估 token：中日韓字元約 1.25 token，其他字元約 4 個 1 token。只用於預算，不求精確。
 * 係數依白箱長局（Claude Sonnet 5.5）的實際用量校正（ADR 0034）：原本每字 1 token 的估計比實際少約 21%（實際是估計的 1.265 倍）；
 * 改成 1.25 之後，正文的 user 誤差約 −2%、system 約 +2%。其他服務（Gemini、DeepSeek……）中文通常比較省，估計只會偏多、不會超出預算。
 * 字元數相加、係數固定，所以分開估計的和不小於合起來估計（次可加，01 §10.2）
 */
export function estimateTokens(text: string): number {
  let cjk = 0
  let other = 0
  for (const ch of text) {
    if (/[　-鿿가-힯＀-￯]/.test(ch)) cjk++
    else other++
  }
  return Math.ceil(cjk * CJK_TOKENS + other / OTHER_CHARS_PER_TOKEN)
}

const tokensOf = (u: PackUnit) => (u.tokens ??= estimateTokens(u.text))

interface CategoryState {
  units: PackUnit[]
  next: number
  used: number
  out: PackUnit[]
  framing: PackFraming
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
function fill(s: CategoryState, threshold: number, hard: { remain: number }, done: Loaded, minUnits: number, only?: (u: PackUnit) => boolean) {
  while (s.next < s.units.length) {
    const u = s.units[s.next]!
    if (only && !only(u)) break
    if (s.used >= threshold && s.out.length >= minUnits && !u.pinned) break
    const key = u.text.trim()
    if (done.seen.has(u.id) || done.seen.has(key) || u.coveredBy?.some((k) => done.keys.has(k))) {
      if (!done.covered.includes(u.id)) done.covered.push(u.id)
      s.next++
      continue
    }
    // 這一段的 token 加上它在 prompt 裡的框：第一段帶標題，之後每段帶分隔
    const t = tokensOf(u) + (s.out.length ? s.framing.sep : s.framing.head)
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

/** 窗的候選段數（由多到少）：m、m − step……一直到 step 以內，之後一段一段減到 1（上限連最短的 step 段都放不下時才用到） */
function windowCounts(m: number, step: number): number[] {
  const out: number[] = []
  const s = Math.max(1, Math.floor(step) || 1)
  for (let c = m; c > 0; c -= s) out.push(c)
  for (let c = (out.at(-1) ?? 1) - 1; c >= 1; c--) out.push(c)
  return out
}

/**
 * @param protectedTexts 保護類的全部文字（只用來計算預算）
 * @param memory 已依檢索分數由高到低排序（釘選的段不論位置都先裝）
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
  const none: PackFraming = { head: 0, sep: 0 }
  const memFraming = policy.framing?.memory ?? none
  const rec: CategoryState = { units: recent, next: 0, used: 0, out: [], framing: policy.framing?.recent ?? none }
  const pin: CategoryState = { units: memory.filter((u) => u.pinned), next: 0, used: 0, out: [], framing: policy.framing?.pinned ?? memFraming }
  const mem: CategoryState = { units: memory.filter((u) => !u.pinned), next: 0, used: 0, out: [], framing: memFraming }
  const Tr = R * policy.shares.recent
  const Tm = R * policy.shares.memory
  /** 釘選的段和其餘記憶同一個部分時（沒有給 pinned 的框），其餘記憶的第一段不再帶標題 */
  const joinMemory = () => {
    if (!policy.framing?.pinned && pin.out.length) mem.framing = { head: memFraming.sep, sep: memFraming.sep }
  }
  let window: PackResult['window']

  // 最新一段一律載入（銜接需要），但仍受硬上限限制
  fill(rec, 0, hard, done, 1)
  // 釘選的記憶（最近 3 章）：不看門檻，只受硬上限（裁決 5、M2-BND-13）
  fill(pin, 0, hard, done, 0)
  joinMemory()
  if (policy.window && recent.length) {
    // 窗（ADR 0034）：段數只在 m、m − step……之間選，上限只用穩定的量算
    const W = policy.window
    const f = rec.framing
    const pinAll = pin.units.reduce((a, u, i) => a + tokensOf(u) + (i ? pin.framing.sep : pin.framing.head), 0)
    const cap = Math.max(0, (policy.budget - W.stable - pinAll) * W.share)
    const size = (c: number) => recent.slice(0, c).reduce((a, u, i) => a + tokensOf(u) + (i ? f.sep : f.head), 0)
    const counts = windowCounts(recent.length, W.step)
    let at = counts.findIndex((c) => size(c) <= cap)
    if (at < 0) at = counts.length - 1
    // 這一輪的狀態與輸入特別大、硬上限放不下時，照同樣的步子再讓（下一輪恢復）
    if (rec.out.length) while (at < counts.length - 1 && size(counts[at]!) - size(1) > hard.remain) at++
    const count = counts[at]!
    if (rec.out.length) fill(rec, Infinity, hard, done, count, () => rec.next < count)
    window = { cap, dropped: recent.length - count }
    // 記憶：自己的門檻，加上窗沒用完的 recent 門檻；不回流給 recent（窗不隨記憶變）
    fill(mem, Tm + Math.max(0, Tr - rec.used) - pin.used, hard, done, 0)
  } else {
    // 其餘最近正文。recent 先於其餘記憶：最近正文涵蓋的輪次，紀要不再載入
    fill(rec, Tr, hard, done, 1)
    // 回流：recent 用不完的額度加給 memory（釘選的段佔的量算在 memory 門檻裡）
    fill(mem, Tm + Math.max(0, Tr - rec.used) - pin.used, hard, done, 0)
    // 反之亦然：memory 用不完的額度讓 recent 繼續往回載入（只往回連續，不跳段）。
    // 已知的小例外：這時載入的較早正文，它的紀要可能已經在 memory 裡（dev/architecture.md §16）
    const memLeft = Math.max(0, Tm - pin.used - mem.used)
    if (memLeft > 0) fill(rec, Tr + memLeft, hard, done, 1)
  }

  if (recent.length && !rec.out.length) warnings.push('最新一段正文超過可用預算，未能載入')

  const stoppedAt: PackResult['stoppedAt'] = {}
  if (pin.next < pin.units.length) stoppedAt.memory = pin.units[pin.next]!.id
  else if (mem.next < mem.units.length) stoppedAt.memory = mem.units[mem.next]!.id
  if (rec.next < recent.length) stoppedAt.recent = recent[rec.next]!.id
  return {
    memory: [...pin.out, ...mem.out],
    recent: [...rec.out].reverse(),
    stoppedAt,
    covered: done.covered,
    protectedTokens,
    totalTokens: protectedTokens + pin.used + mem.used + rec.used,
    warnings,
    ...(window ? { window } : {}),
  }
}
