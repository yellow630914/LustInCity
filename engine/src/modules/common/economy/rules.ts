// economy 的規則：付款的規劃、生活費、固定支出的到期日（純函式，不改狀態）。

import type { CalendarDef, GameTime, ModuleContext } from '../../../kernel'
import { calendarDate, dayNumberOf, dayStart, hasDates, MINUTES_PER_DAY, periodIndex } from '../../../kernel'
import { ECONOMY_ID, type Account, type AccountKind, type EconomyData, type EconomyState, type Expense, type Tier, type Transaction } from './types'

/** 沒有月份的曆法：每 30 天一輪 */
export const PLAIN_MONTH_DAYS = 30
/**
 * 一次 tick 最多逐日模擬幾天（安全網，不是故事上的限制）：遊戲時間最大到 2^50 分鐘，沒有上限的話一次「等很久」會算到天荒地老。
 * 十年（3660 天）以內的等待照逐日算（INV-51）；超過的部分不再結算（帳單與月報停在那一天）
 */
export const MAX_SIM_DAYS = 3660

export const stateOf = (ctx: ModuleContext): EconomyState => ctx.slice<EconomyState>(ECONOMY_ID)!

export const totalBalance = (st: EconomyState) => st.accounts.reduce((n, a) => n + a.balance, 0)

/** 帳戶的 id、名稱（完全相同優先；其次名稱互相包含而且只有一個） */
export function findAccount(st: EconomyState, ref: unknown): Account | undefined {
  const t = typeof ref === 'string' ? ref.trim() : typeof ref === 'number' ? String(ref) : ''
  if (!t) return undefined
  const exact = st.accounts.find((a) => a.id === t) ?? st.accounts.find((a) => a.name === t)
  if (exact) return exact
  const loose = st.accounts.filter((a) => a.name.includes(t) || t.includes(a.name))
  return loose.length === 1 ? loose[0] : undefined
}

/** 照某一種順序排的帳戶（預設 payOrder；同種類依帳戶的順序） */
export const payableAccounts = (st: EconomyState, order: AccountKind[]): Account[] => order.flatMap((k) => st.accounts.filter((a) => a.kind === k))

export interface PayPlan {
  /** 各帳戶實際付的（負數） */
  parts: { account: string; amount: number }[]
  /** 可以付的帳戶裡一共有多少 */
  have: number
  /** 付不出來的部分 */
  short: number
}

/**
 * 付 amount：依 order 湊（平常的花費 payOrder、生活費 livingOrder、帳單與欠款 billOrder、罰款 fineOrder）；
 * 指定的帳戶（accountId）排最前面，不夠的部分照樣從別的帳戶付（全部加起來不夠才算付不出）
 */
export function planPay(st: EconomyState, data: EconomyData, amount: number, accountId?: string, order: AccountKind[] = data.payOrder): PayPlan {
  const pool = [...new Set([...st.accounts.filter((a) => a.id === accountId), ...payableAccounts(st, order)])]
  let rest = amount
  const parts: PayPlan['parts'] = []
  for (const a of pool) {
    const take = Math.min(a.balance, rest)
    if (take > 0) {
      parts.push({ account: a.id, amount: -take })
      rest -= take
    }
    if (!rest) break
  }
  return { parts, have: pool.reduce((n, a) => n + a.balance, 0), short: rest }
}

export function newTx(ctx: ModuleContext, tx: Omit<Transaction, 'id' | 'at'> & { at?: GameTime }): Transaction {
  const { at, ...rest } = tx
  return { id: `tx${ctx.state.nextSeq}`, at: at ?? ctx.state.time, ...rest }
}

// ---- 生活檔次 ----

/** 每個類別目前的檔次（資料裡找不到的略過） */
export function currentTiers(st: EconomyState, data: EconomyData): { category: string; tier: Tier }[] {
  const out: { category: string; tier: Tier }[] = []
  for (const [category, id] of Object.entries(st.lifestyle)) {
    const tier = data.lifestyle[category]?.find((t) => t.id === id)
    if (tier) out.push({ category, tier })
  }
  return out
}

/** 每天的生活費 = round(各類別目前檔次的月額合計 ÷ 30) */
export const livingPerDay = (st: EconomyState, data: EconomyData) => Math.round(currentTiers(st, data).reduce((n, x) => n + x.tier.monthly, 0) / PLAIN_MONTH_DAYS)

// ---- 固定支出的到期日（固定收入與發薪日同一套） ----

export type Schedule = Pick<Expense, 'every' | 'dueDay' | 'since' | 'start'>

/**
 * 月扣的 start 是簽約時刻加上預付月數 × 30 天，不會剛好落在扣款日的 0:00：30 天的月份晚幾個小時，跨 2 月最多晚 2 天。
 * 所以比日期、再寬 2 天。前一期早了至少 28 天，不會扣到預付的月份
 */
const MONTH_START_SLACK = 2 * MINUTES_PER_DAY

/** 到期日的 0:00（時刻 T）這筆固定支出要不要扣 */
export function isDue(cal: CalendarDef | undefined, e: Schedule, T: GameTime): boolean {
  if (T <= e.since) return false
  // 預付的固定支出：start 之前不扣（也不記逾期）
  if (e.start !== undefined && (e.every === 'month' ? dayStart(dayNumberOf(e.start)) - MONTH_START_SLACK : e.start) > T) return false
  if (e.every === 'day') return true
  if (e.every === 'week') return periodIndex(cal, T, 'week') > periodIndex(cal, T - 1, 'week')
  const dueDay = e.dueDay ?? -1
  if (!hasDates(cal)) {
    const pos = ((dayNumberOf(T) - 1) % PLAIN_MONTH_DAYS) + 1
    return dueDay === -1 ? pos === PLAIN_MONTH_DAYS : pos === Math.min(dueDay, PLAIN_MONTH_DAYS)
  }
  const d = calendarDate(cal, T)
  const lastDay = calendarDate(cal, T + MINUTES_PER_DAY).month !== d.month
  return dueDay === -1 ? lastDay : d.day === dueDay || (lastDay && dueDay > (d.day ?? 0))
}

/** after 之後（不含）第一個要扣款的日子（0:00）；limitDays 天內沒有回傳 undefined */
export function nextDue(cal: CalendarDef | undefined, e: Schedule, after: GameTime, limitDays = 400): GameTime | undefined {
  const k0 = Math.floor(after / MINUTES_PER_DAY) + 1
  for (let k = k0; k < k0 + limitDays; k++) if (isDue(cal, e, k * MINUTES_PER_DAY)) return k * MINUTES_PER_DAY
  return undefined
}

/** span 之內的日界（每天 0:00）：(from, to]，最多 MAX_SIM_DAYS 個；回傳第幾個日界的範圍 [first, last]（整數 k，T = k × 一天） */
export function boundaries(from: GameTime, to: GameTime): { first: number; last: number } {
  const first = Math.floor(from / MINUTES_PER_DAY) + 1
  return { first, last: Math.min(Math.floor(to / MINUTES_PER_DAY), first + MAX_SIM_DAYS - 1) }
}

/** T 是不是新的一個月的第一天（0:00） */
export const isMonthStart = (cal: CalendarDef | undefined, T: GameTime) => periodIndex(cal, T, 'month') > periodIndex(cal, T - 1, 'month')

export function wealthLabel(data: EconomyData, total: number): string {
  let label = ''
  for (const b of data.wealthBands) if (total >= b.min) label = b.label
  return label
}
