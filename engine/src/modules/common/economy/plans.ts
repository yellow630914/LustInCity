// 分期自動扣款（06 章 §5.5）：欠款帶 plan 的，從薪水扣的在發薪時扣、從帳戶扣的每月固定那天扣；扣不滿的記成逾期帳單（付清就是還欠款）。
// 認「正文又寫了同一期」只看真的扣到、沒撤銷也沒退掉的那幾次。期數不另外記：剩下的欠款就是還要扣多少。

import type { EventDef, ModuleContext, Resolution } from '../../../kernel'
import { calendarDate, dayNumberOf, formatDay, isGameTime, MINUTES_PER_DAY, periodIndex } from '../../../kernel'
import { dataOf } from './data'
import { cycleAmount, incomesOf, paydayRule, WAGE_CATEGORY, wagesOf } from './income'
import { findAccount, isDue, newTx, nextDue, stateOf, type Schedule } from './rules'
import { accountName, money, parseAmount, personName, slice, str } from './shared'
import { ECONOMY_ID, type Bill, type Debt, type DebtPlan, type EconomyState, type Income, type Transaction } from './types'

/** 借錢與記欠款的分期參數 */
export const PLAN_PARAMS = {
  per: '分期每期扣多少',
  times: '分幾期',
  via: '自動扣款的寫「薪水」或扣款帳戶 id，自己還的省略',
  day: '每月幾號扣',
}

/** 正文又寫到扣款的期間（天） */
const RECENT_DAYS = 31
/** 自動扣款那一筆在明細裡的類別（和玩家還錢相同） */
const CATEGORY = '還款'

/**
 * 參數裡的分期；沒寫怎麼扣（via）或帳戶認不得的是 null（不自動扣）。company（向公司借）寫了每期與期數的，扣銀行卡。
 * total：每期與期數都寫了、乘起來比金額多（利息，最多一倍）時，要還的總數
 */
export function planArgs(ctx: ModuleContext, p: Record<string, unknown>, amount: number, company = false): { plan: DebtPlan; total: number } | null {
  const via = str(p.via)
  const wage = via === '薪水' || via === '工資'
  const times = parseAmount(p.times)
  const said = parseAmount(p.per)
  const account = wage ? undefined : (findAccount(stateOf(ctx), via) ?? (company && times && said ? stateOf(ctx).accounts.find((a) => a.kind === 'bank') : undefined))
  if (!wage && !account) return null
  const per = said ?? (times ? Math.ceil(amount / times) : amount)
  // 每期×期數比金額多是利息；少的話不理期數，照每期扣到還清
  const whole = times && said ? times * said : 0
  const day = Number(p.day)
  const today = calendarDate(ctx.world.calendar, ctx.state.time).day ?? ((dayNumberOf(ctx.state.time) - 1) % 30) + 1
  const plan: DebtPlan = {
    per,
    ...(account ? { account: account.id, dueDay: Number.isInteger(day) && (day === -1 || (day >= 1 && day <= 31)) ? day : today } : { wage: true as const }),
    since: ctx.state.time,
  }
  return { plan, total: whole > amount + (times ?? 0) && whole <= amount * 2 ? whole : amount }
}

/** 在發的固定收入裡金額最大的一筆（收入上沒有記是哪份工作、誰付的） */
function mainIncome(ctx: ModuleContext): Income | undefined {
  return incomesOf(stateOf(ctx))
    .filter((i) => cycleAmount(i) > 0)
    .sort((a, b) => cycleAmount(b) - cycleAmount(a))[0]
}

/** 上一個發薪日（含 at 當天）的 0:00 */
function lastPayday(ctx: ModuleContext, at: number): number {
  const rule = paydayRule(dataOf(ctx.world))
  let day = Math.floor(at / MINUTES_PER_DAY)
  for (let n = 0; n < 40 && !isDue(ctx.world.calendar, rule, day * MINUTES_PER_DAY); n++) day--
  return day * MINUTES_PER_DAY
}

/** 有待發薪水，或上一個發薪日以來發過：分期從薪水扣，不看別的收入 */
export function salaried(ctx: ModuleContext, at: number): boolean {
  if (wagesOf(stateOf(ctx)).some((w) => w.amount > 0)) return true
  const since = lastPayday(ctx, at)
  return ctx.state.events.some((e) => (e.type === 'wage_paid' || e.type === 'wage_advanced') && (e.payload.tx as Transaction).at >= since)
}

/** 薪水記成固定收入的：不是領月薪時，從薪水扣的分期在這一筆入帳時扣 */
export const salaryIncome = (ctx: ModuleContext, at: number): Income | undefined => (salaried(ctx, at) ? undefined : mainIncome(ctx))

/** 做完當天領的工作（不是領月薪時）：上一個發薪日（不含 at 當天）以來最近一次下班的錢入哪個帳戶 */
export function dayPay(ctx: ModuleContext, at: number): string | undefined {
  if (salaried(ctx, at)) return undefined
  const since = lastPayday(ctx, at - 1)
  const last = ctx.state.events.filter((e) => e.type === 'money_earned' && e.source === 'system' && (e.payload.tx as Transaction).category === WAGE_CATEGORY && (e.payload.tx as Transaction).at >= since).at(-1)
  return last && (last.payload.tx as Transaction).parts[0]?.account
}

/** 扣款日的規則：從薪水扣的是發薪日，自動扣帳戶的是每月那一天 */
const scheduleOf = (ctx: ModuleContext, plan: DebtPlan): Schedule =>
  plan.wage ? { ...paydayRule(dataOf(ctx.world)), since: plan.since } : { every: 'month', dueDay: plan.dueDay, since: plan.since }

/** after 之後、不在 skip 那個月（periodIndex）的第一個扣款日 */
function nextOutside(ctx: ModuleContext, plan: DebtPlan, after: number, skip: number | undefined): number | undefined {
  const cal = ctx.world.calendar
  const income = plan.wage ? salaryIncome(ctx, after) : undefined
  const schedule: Schedule = income ? { every: income.every, ...(income.dueDay !== undefined ? { dueDay: income.dueDay } : {}), since: plan.since } : scheduleOf(ctx, plan)
  let T = nextDue(cal, schedule, after)
  // 每週入帳的固定收入：同一個月扣過了就找下個月的
  while (T !== undefined && periodIndex(cal, T, 'month') === skip) T = nextDue(cal, schedule, T)
  return T
}

const billsOf = (st: EconomyState, debtId: string): Bill[] => st.bills.filter((b) => b.debt === debtId)
/** 欠款裡還沒扣、也沒記成逾期帳單的部分 */
const restOf = (st: EconomyState, d: Debt) => d.amount - billsOf(st, d.id).reduce((n, b) => n + b.amount, 0)

/** 下一次扣款日；沒有要扣的了是 undefined */
function planNext(ctx: ModuleContext, d: Debt, after = ctx.state.time): number | undefined {
  if (!d.plan || restOf(stateOf(ctx), d) <= 0) return undefined
  return nextOutside(ctx, d.plan, after, d.plan.last)
}

const how = (ctx: ModuleContext, plan: DebtPlan) => (plan.wage ? '從薪水扣' : `每月從${accountName(ctx, plan.account ?? '')}扣`)

/** 「分期每期 ¥300，從薪水扣，剩 3 期，下次 9/30」；不是分期的是空字串 */
export function planText(ctx: ModuleContext, d: Debt): string {
  const p = d.plan
  if (!p) return ''
  const rest = restOf(stateOf(ctx), d)
  const n = rest <= 0 ? 0 : Math.max(1, Math.ceil((rest - p.per / 10) / p.per))
  const next = planNext(ctx, d)
  return `分期每期 ${money(ctx, p.per)}，${how(ctx, p)}，剩 ${n} 期${next !== undefined ? `，下次 ${formatDay(ctx.world.calendar, next)}` : ''}`
}

/** 這一期扣完之後的下一次（扣款事件的摘要用） */
export const planAfter = (ctx: ModuleContext, plan: DebtPlan, at: number) => nextOutside(ctx, plan, at, periodIndex(ctx.world.calendar, at, 'month'))

/** 這一期扣多少：扣完只剩不到一成的零頭就一起扣 */
const dueOf = (plan: DebtPlan, rest: number) => (rest * 10 <= plan.per * 11 ? rest : plan.per)

/** 帳戶夠不夠扣這一期 */
export const covers = (ctx: ModuleContext, d: Debt, account: string) => (stateOf(ctx).accounts.find((a) => a.id === account)?.balance ?? 0) >= dueOf(d.plan!, restOf(stateOf(ctx), d))

/** 還 paid 元抵掉哪幾張逾期帳單（指名的在前、再來最早的）：那幾張，amount 是抵掉多少 */
export function billCuts(bills: Bill[], paid: number, first?: unknown): Bill[] {
  let left = paid
  return [...bills]
    .sort((a, b) => Number(b.id === first) - Number(a.id === first) || a.due - b.due)
    .flatMap((b) => {
      const n = Math.min(left, b.amount)
      left -= n
      return n > 0 ? [{ ...b, amount: n }] : []
    })
}

/** 撤銷還款：抵掉的逾期帳單加回去 */
export function addBills(st: EconomyState, cut: unknown) {
  for (const c of (cut ?? []) as Bill[]) {
    const b = st.bills.find((x) => x.id === c.id)
    if (b) b.amount += c.amount
    else st.bills.push(structuredClone(c))
  }
}

/**
 * 還了（或撤掉了）欠款之後，逾期帳單跟著減：paid 是玩家自己還的金額（先抵指名的、再抵最早的），
 * 之後帳單合計不超過剩下的欠款
 */
export function settleBills(st: EconomyState, debtId: string, paid = 0, first?: unknown) {
  const mine = billsOf(st, debtId)
  if (!mine.length) return
  for (const c of billCuts(mine, paid, first)) mine.find((b) => b.id === c.id)!.amount -= c.amount
  let over = mine.reduce((n, b) => n + b.amount, 0) - (st.debts.find((d) => d.id === debtId)?.amount ?? 0)
  for (const b of [...mine].sort((a, b) => a.due - b.due)) {
    if (over <= 0) break
    const n = Math.min(over, b.amount)
    b.amount -= n
    over -= n
  }
  st.bills = st.bills.filter((b) => b.amount > 0)
}

/** 還款事件要帶的逾期帳單（撤銷時算得出抵掉了哪幾張） */
export function billsBefore(ctx: ModuleContext, debtId: string): { bills?: Bill[] } {
  const mine = billsOf(stateOf(ctx), debtId)
  return mine.length ? { bills: structuredClone(mine) } : {}
}

/** 舊存檔的撤銷事件帶整張帳單 */
export function restoreBills(st: EconomyState, bills: unknown) {
  for (const b of (bills ?? []) as Bill[]) {
    const i = st.bills.findIndex((x) => x.id === b.id)
    if (i >= 0) st.bills[i] = structuredClone(b)
    else st.bills.push(structuredClone(b))
  }
}

export const planEvents: Record<string, EventDef> = {
  /** { debtId, month }：分期扣過一期（扣到多少都算一期） */
  plan_period: {
    reduce(state, e) {
      const plan = slice(state).debts.find((d) => d.id === e.payload.debtId)?.plan
      if (!plan) return
      plan.last = Number(e.payload.month)
    },
    hidden: true,
  },
}

/**
 * 扣一期。wage：從薪水扣時這次發的薪水還剩多少（從帳戶扣的不給）。扣不滿的記成逾期帳單（overdue 加壓力）。回傳扣到多少
 */
function take(ctx: ModuleContext, d: Debt, T: number, wage: number | undefined, out: Resolution, overdue: (name: string) => void, into?: string): number {
  const st = stateOf(ctx)
  const plan = d.plan!
  const month = periodIndex(ctx.world.calendar, T, 'month')
  const rest = restOf(st, d)
  if (rest <= 0 || plan.last === month) return 0
  const due = dueOf(plan, rest)
  // 薪水固定入主要帳戶（income.ts）；固定收入入它自己的帳戶（into）
  const main = into ?? (st.accounts.find((a) => a.kind === 'bank') ?? st.accounts[0])?.id
  const account = st.accounts.find((a) => a.id === (plan.wage ? main : plan.account))
  const paid = Math.min(due, account?.balance ?? 0, wage ?? due)
  const name = personName(ctx, d.creditor)
  ctx.emit('plan_period', { debtId: d.id, month })
  // 在記了這個月之後拍：撤銷把扣完的欠款補回來時，這個月不再扣
  const before = structuredClone(d)
  if (paid > 0 && account) {
    const tx = newTx(ctx, { at: T, amount: -paid, category: CATEGORY, what: `${name}分期`, party: d.creditor, parts: [{ account: account.id, amount: -paid }] })
    const e = ctx.emit('debt_repaid', { debtId: d.id, amount: paid, cleared: paid >= before.amount, debt: before, name, tx, plan: before, at: T })
    if (e.summary) out.facts.push(e.summary)
  }
  if (paid < due) {
    const bill: Bill = { id: `bill${ctx.state.nextSeq}`, name: `${name}分期`, amount: due - paid, due: T, debt: d.id, ...(account ? { account: account.id } : {}) }
    const why = !plan.wage ? `${account?.name ?? '帳戶'}的錢不夠` : wage === 0 ? '沒有薪水可扣' : '薪水不夠扣'
    const e = ctx.emit('bill_overdue', { bill, why })
    if (e.summary) out.facts.push(e.summary)
    out.hooks.push({ ai: `${bill.name}逾期了：催款的人可能會找上門`, player: `${bill.name}逾期了` })
    overdue(bill.name)
  }
  return paid
}

/** T 那天要扣的分期（wage：從薪水扣的那些，否則從帳戶扣的） */
export function plansDue(ctx: ModuleContext, T: number, wage: boolean): Debt[] {
  const st = stateOf(ctx)
  const month = periodIndex(ctx.world.calendar, T, 'month')
  return st.debts.filter((d) => d.plan && !!d.plan.wage === wage && d.plan.last !== month && restOf(st, d) > 0 && isDue(ctx.world.calendar, scheduleOf(ctx, d.plan), T))
}

/** 扣這些分期；pay 是這次發的薪水（從薪水扣的幾筆分著用），into 是它入的帳戶（省略：主要帳戶） */
export function takePlans(ctx: ModuleContext, debts: Debt[], T: number, pay: number | undefined, out: Resolution, overdue: (name: string) => void, into?: string) {
  let left = pay
  for (const d of debts) {
    const paid = take(ctx, d, T, left, out, overdue, into)
    if (left !== undefined) left -= paid
  }
}

/** T 那天固定收入 income 入帳了，還沒扣這個月那一期、從薪水扣的那些 */
export function plansOnIncome(ctx: ModuleContext, T: number): Debt[] {
  const st = stateOf(ctx)
  const month = periodIndex(ctx.world.calendar, T, 'month')
  return st.debts.filter((d) => d.plan?.wage && T > d.plan.since && d.plan.last !== month && restOf(st, d) > 0)
}

/** 最近自動扣到的某一次是不是這個金額、這個債主：正文又寫到時不再扣。逾期沒扣到的、退掉的不算 */
export function planTaken(ctx: ModuleContext, amount: number, same: (d: Debt) => boolean): boolean {
  const since = ctx.state.time - RECENT_DAYS * MINUTES_PER_DAY
  const undone = new Set(ctx.state.events.filter((e) => e.type === 'undone').map((e) => e.payload.eventId))
  const refunded = new Set(stateOf(ctx).ledger.flatMap((t) => (t.refunded ? [t.id] : [])))
  return ctx.state.events.some((e) => {
    // 逾期後自動補扣的也算扣過
    const d = (e.payload.plan ?? (e.payload.auto ? e.payload.debt : undefined)) as Debt | undefined
    if (e.type !== 'debt_repaid' || !d || Number(e.payload.at) < since || undone.has(e.id) || refunded.has((e.payload.tx as Transaction).id)) return false
    return e.payload.amount === amount && same(d)
  })
}

/** 行事曆上的下次扣款（owner economy；ref plan:<欠款>:<第幾天>）：提前 billLookaheadDays 天排；還清、改了就取消還沒到的 */
export function syncPlans(ctx: ModuleContext, now = ctx.state.time) {
  const data = dataOf(ctx.world)
  if (!ctx.has('core.calendar') || data.billLookaheadDays <= 0) return
  const entries = (ctx.query<{ id: string; owner?: string; ref?: string; title: string; start: number }[]>('core.calendar.entries') ?? []).filter(
    (x) => x.owner === ECONOMY_ID && x.ref?.startsWith('plan:'),
  )
  const st = stateOf(ctx)
  const want = st.debts.flatMap((d) => {
    const T = planNext(ctx, d, now)
    if (T === undefined || T > now + data.billLookaheadDays * MINUTES_PER_DAY || !isGameTime(T + 1)) return []
    const title = `${personName(ctx, d.creditor)}分期扣款（${money(ctx, dueOf(d.plan!, restOf(st, d)))}，${how(ctx, d.plan!)}）`
    return [{ ref: `plan:${d.id}:${dayNumberOf(T)}`, day: dayNumberOf(T), title }]
  })
  const stale = entries.filter((x) => x.start > ctx.state.time && !want.some((w) => w.ref === x.ref && w.title === x.title))
  for (const x of stale) ctx.dispatch('cancel_calendar_entry', { id: x.id })
  for (const w of want)
    if (!entries.some((x) => x.ref === w.ref && !stale.includes(x))) ctx.dispatch('add_calendar_entry', { ...w, time: '00:00', minutes: 1, remind: 0, routine: true })
}
