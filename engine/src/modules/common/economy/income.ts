// 固定收入與每月發薪（工單 M9-income；06 章 §2、§5；08 章 §2.4、§2.7）。和固定支出對稱：每天 0:00 先入帳、再扣款。
//
// - 三種來源走同一條路：自訂的（萃取記、玩家按過才記、玩家直接改）、別的模組貢獻的（貢獻點 incomes，這裡不存）、
//   待發薪水（occupation 送 accrue_wage，發薪日一次入帳）。
// - 自訂的要經營：一整期沒動，一人一份的人數變少、整筆的超過天數就停（貢獻點 incomeCare 可以替它算「有動」）。
// - 程式只做結構檢查：正整數、有名字、週期認得。沒有人數與金額的上限。
// - state 的 incomes、wages 第一次寫入才出現：沒有固定收入的存檔一字不差。

import type { CommandHandler, ContributionFn, DecisionForm, EventDef, GameTime, ModuleContext, PanelRow, PanelSection, PromptFragment, Resolution, StatusItem } from '../../../kernel'
import { calendarDate, dayNumberOf, formatDay, isGameTime, MINUTES_PER_DAY, nameKey, periodIndex, stableUnit } from '../../../kernel'
import { dataOf } from './data'
import { isIncomeDeal, readDeal } from './deal'
import { findAccount, isDue, newTx, nextDue, stateOf, type Schedule } from './rules'
import { accountArg, accountName, book, EVERY_WORD, everyOf, has, money, NAME_MAX, NOTE_MAX, parseAmount, reject, revertable, slice, str, txOf, unbook } from './shared'
import { ECONOMY_ID, type Account, type EconomyData, type EconomyState, type ExpenseEvery, type Income, type IncomeCare, type IncomeTerms, type Transaction, type Wage, type WagePart } from './types'

/** 流水與月報的類別 */
const INCOME_CATEGORY = '固定收入'
const CONTRIBUTED_CATEGORY = '訂閱'
const WAGE_CATEGORY = '工作'
/** 談好整筆、沒有寫名稱的 */
const DEFAULT_NAME = '固定贊助'
const WHERE_MAX = 20
/** 整筆的不能由 AI 記、改、轉：玩家按過才記 */
const LUMP_REFUSED = '每個月一整筆的，要你按過才記'
const byAi = (source: string) => source === 'extraction' || source === 'director'
/** 說到「改成多少」的字：重大決定的那張表靠它認出要改的是哪一筆 */
const CHANGE_WORDS = /改|漲|加到|加成|提高|降|調/
/** 這一輪提到這些字才把記法送給萃取 */
const MENTION_WORDS = ['訂閱', '收費', '會員', '月費', '包月', '贊助', '每個月', '每月', '每週', '薪', '預支']

const EXTRACTION_GUIDE = `很多人定期付錢給主角的（收費群、會員），用固定收入記：add_income。name 短名稱（例「Telegram 收費群」）；price 每人每期多少、count 現在幾個人；every 寫 week 或 month；note 一句話寫他們付錢是為了什麼；where 寫在哪裡（例 Telegram、微信），正文沒有寫就省略。
- 正文裡真的開始了才記：群開了、有人付了。只是想開、別人建議、還在談、說以後再說，都不記。
- 一個人固定給主角一整筆（贊助、包養費、生活費），主角答應了：majorDecisions 寫一句「誰每月給主角多少元，每月幾號」（月底寫 30 號，沒說日子就不寫），例：「老顧每月給主角 3000 元，每月 30 號」。就算是玩家自己說要答應的也寫，其他規則說不寫的不管這一種。不用 add_income。
- 群裡只留了一兩句話的付費成員不是人物：不寫進 characters 也不寫筆記，暱稱照抄在 note 裡就好；主角本來就認識的、或和主角私下往來的才算。
- 人數照正文；正文沒有寫數字時，照主角的粉絲與認識的人估，剛開始通常是個位數到二十人。
- 狀態區「固定收入」已經有的不要再新增：人數、價錢變了用 set_income（income 寫 id，只寫變的那一項）；這一輪主角有在經營（發東西給他們、回他們的話）而數字沒變，也送一次 set_income，只寫 income。不做了、對方不付了用 end_income。
- 到了日子由系統入帳，判定摘要會寫。正文寫到固定收入進帳、發薪水、領薪水時，不要再用 earn。這一輪真的拿到手的錢，另外用一筆 earn 記：第一期、新成員入群當場付的、只付一次的錢都是；set_income 只改人數，不會把錢記進帳戶。
- 主角定期付出去的（月費、會員、租金）是 add_expense，不是 add_income。
薪水（狀態區「待發薪水」）到了日子自動入帳。主角談成先領一部分時用 advance_wage，amount 寫先領多少；老闆還沒答應、說下次再說，不用。
用這些指令記了的，不要再寫進 facts。`
/** 有整筆的固定收入時加的一句（2026-12-23 真 AI 試寫 12／12） */
const LUMP_GUIDE = `已經記著的整筆固定收入（沒有人數的），金額不能用指令改：雙方說好改金額時，majorDecisions 照同一個寫法寫改完的金額。金額沒變、只是有往來，照樣 set_income，只寫 income。`
/** 有待發薪水時加的一句（未試寫） */
const ADVANCE_GUIDE = `預支用 advance_wage 記了，那筆錢就已經入帳，不要再用 earn 記一次。`
/** 意圖解析的同一件事（只有待發薪水時才送；未試寫） */
const ADVANCE_INTENT = `玩家說對方已經答應讓主角先領一部分薪水、錢也給了：用 advance_wage（amount 寫先領多少；有好幾份工作時 wage 寫 id），不要用 earn。只是去問、去要求，還不知道對方答不答應時，都不送。`
/** 這一輪有入帳時送的一句（未試寫） */
const bookedGuide = (list: string[]) => `系統已經把這些錢記進帳戶：${list.join('；')}。正文寫到這些錢（發薪、工資到帳、固定收入進帳、預支拿到的錢）時，不要再用 earn 記一次。`

export const incomesOf = (st: EconomyState): Income[] => st.incomes ?? []
export const wagesOf = (st: EconomyState): Wage[] => st.wages ?? []
const owedTotal = (st: EconomyState) => wagesOf(st).reduce((n, w) => n + w.amount, 0)

/** 這一份在 T 那天發多少：還沒到發薪日的那幾份不算 */
const dueWage = (w: Wage, T: GameTime) => Math.max(0, w.amount - (w.parts ?? []).reduce((n, p) => (p.payAt > T ? n + p.amount : n), 0))

/** 從待發裡拿走 amount：先拿沒記發薪日的，再從最早的發薪日拿起 */
function splitWage(w: Wage, amount: number): { taken: WagePart[]; left: WagePart[] } {
  const parts = [...(w.parts ?? [])].sort((a, b) => a.payAt - b.payAt)
  const free = Math.max(0, w.amount - parts.reduce((n, p) => n + p.amount, 0))
  let rest = Math.max(0, Math.min(amount, w.amount) - free)
  const taken: WagePart[] = []
  const left: WagePart[] = []
  for (const p of parts) {
    const t = Math.min(p.amount, rest)
    rest -= t
    if (t > 0) taken.push({ payAt: p.payAt, amount: t })
    if (p.amount > t) left.push({ payAt: p.payAt, amount: p.amount - t })
  }
  return { taken, left }
}

// ---- 日期與金額的寫法 ----

/** 「9 月 28 日」；沒有月份的曆法照 formatDay */
function dayText(ctx: ModuleContext, t: GameTime): string {
  const d = calendarDate(ctx.world.calendar, t)
  if (d.day === undefined) return formatDay(ctx.world.calendar, t)
  return `${d.monthName ?? `${d.month} 月`} ${d.day} 日`
}

const perHead = (i: Income): i is Income & { price: number; count: number } => i.price !== undefined && i.count !== undefined
const cycleAmount = (i: Income) => (perHead(i) ? Math.min(i.price * i.count, Number.MAX_SAFE_INTEGER) : (i.amount ?? 0))
const headText = (ctx: ModuleContext, i: Income) => (perHead(i) ? `${money(ctx, i.price)} × ${i.count} 人` : money(ctx, i.amount ?? 0))

// ---- 到期日 ----

/** 發薪日：和每月的固定支出同一套 */
const paydayRule = (data: EconomyData): Schedule => ({ every: 'month', dueDay: data.payday, since: -1 })
const nextPayday = (ctx: ModuleContext, after = ctx.state.time): GameTime | null => nextDue(ctx.world.calendar, paydayRule(dataOf(ctx.world)), after) ?? null

/** T 之前（不含）最後一個到期日；還沒到過就是 since */
function prevDue(ctx: ModuleContext, i: Income, T: GameTime): GameTime {
  const last = Math.floor((T - 1) / MINUTES_PER_DAY)
  const first = Math.max(Math.floor(i.since / MINUTES_PER_DAY), last - 400)
  for (let k = last; k > first; k--) if (isDue(ctx.world.calendar, i, k * MINUTES_PER_DAY)) return k * MINUTES_PER_DAY
  return i.since
}

type Period = 'week' | 'month'
const PERIODS: Period[] = ['week', 'month']

/** t 所在那一週／月的第一天 0:00（不早於遊戲開始） */
function periodStart(ctx: ModuleContext, t: GameTime, period: Period): GameTime {
  const cal = ctx.world.calendar
  const idx = periodIndex(cal, t, period)
  let k = Math.floor(t / MINUTES_PER_DAY)
  while (k > 0 && periodIndex(cal, (k - 1) * MINUTES_PER_DAY, period) === idx) k--
  return k * MINUTES_PER_DAY
}

/** t 之後下一週／月的第一天 0:00 */
function nextPeriod(ctx: ModuleContext, t: GameTime, period: Period): GameTime {
  const cal = ctx.world.calendar
  const idx = periodIndex(cal, t, period)
  let k = Math.floor(t / MINUTES_PER_DAY) + 1
  while (k * MINUTES_PER_DAY < t + 400 * MINUTES_PER_DAY && periodIndex(cal, k * MINUTES_PER_DAY, period) === idx) k++
  return k * MINUTES_PER_DAY
}

// ---- 貢獻的固定收入與經營 ----

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function parseTerms(raw: unknown): IncomeTerms | null {
  if (!isObj(raw)) return null
  const ref = str(raw.ref)
  const name = str(raw.name)
  const { every, price, count, cut } = raw
  if (!ref || !name || (every !== 'week' && every !== 'month')) return null
  if (typeof price !== 'number' || !Number.isFinite(price) || price < 0 || typeof count !== 'number' || !Number.isInteger(count) || count < 0) return null
  return {
    ref,
    name,
    every,
    price,
    count,
    ...(typeof cut === 'number' && cut >= 0 && cut <= 1 ? { cut } : {}),
    ...(str(raw.unit) ? { unit: str(raw.unit) } : {}),
    ...(str(raw.skip) ? { skip: str(raw.skip) } : {}),
    ...(str(raw.category) ? { category: str(raw.category) } : {}),
  }
}

/** 某一期的貢獻（只要這個週期的；同一個 ref 取第一個） */
function termsOf(ctx: ModuleContext, period: Period, span: { from: GameTime; to: GameTime }): IncomeTerms[] {
  const out: IncomeTerms[] = []
  for (const c of ctx.gather<unknown>('incomes', span))
    for (const raw of Array.isArray(c.value) ? c.value : [c.value]) {
      const t = parseTerms(raw)
      if (t && t.every === period && !out.some((x) => x.ref === t.ref)) out.push(t)
    }
  return out
}

/** 平台抽完之後入帳多少；不入帳是 0 */
function termAmount(t: IncomeTerms): number {
  const n = t.skip ? 0 : Math.round(t.price * t.count * (1 - (t.cut ?? 0)))
  return n >= 1 && Number.isSafeInteger(n) ? n : 0
}

/** 這一期最後一次有在經營的時間，與要多幾個人 */
function careOf(ctx: ModuleContext, i: Income, from: GameTime, to: GameTime): { touched: GameTime; more: number } {
  let touched = i.touched
  let more = 0
  for (const c of ctx.gather<IncomeCare>('incomeCare', { id: i.id, from, to })) {
    if (!isObj(c.value)) continue
    const { at, more: n } = c.value
    if (typeof at === 'number' && isGameTime(at)) touched = Math.max(touched, at)
    if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0) more += n
  }
  return { touched, more }
}

// ---- 每天 0:00 ----

/** 沒有自己指定帳戶的收入與薪水：第一個銀行帳戶（房租從那裡扣），沒有就第一個帳戶 */
const mainAccount = (st: EconomyState): Account => st.accounts.find((a) => a.kind === 'bank') ?? st.accounts[0]!

/** 那一行寫入哪個帳戶（正文才不會自己編怎麼收的，AI-115） */
const intoWord = (ctx: ModuleContext, tx: Transaction) => (tx.parts[0] ? `，入${accountName(ctx, tx.parts[0].account)}` : '')

const incomeTx = (ctx: ModuleContext, at: GameTime, amount: number, category: string, what: string, ref: string, account: string) =>
  newTx(ctx, { at, amount, category, what, ref, parts: [{ account, amount }] })

function payIncome(ctx: ModuleContext, i: Income, T: GameTime, out: Resolution) {
  const data = dataOf(ctx.world)
  const from = prevDue(ctx, i, T)
  const { touched, more } = careOf(ctx, i, from, T)
  if (!perHead(i) && T - touched > data.idle.days * MINUTES_PER_DAY) {
    ctx.emit('income_ended', { income: structuredClone(i), reason: 'idle', mark: true })
    out.hooks.push(`${i.name}這一期沒有匯進來：對方很久沒有和主角往來了`)
    return
  }
  const amount = cycleAmount(i)
  const st = stateOf(ctx)
  const account = st.accounts.find((a) => a.id === i.account) ?? mainAccount(st)
  const tx = incomeTx(ctx, T, amount, INCOME_CATEGORY, i.name, i.id, account.id)
  let after: number | undefined
  if (perHead(i)) {
    if (touched < from) after = i.count - Math.min(i.count, Math.max(1, Math.floor(i.count * data.idle[i.every])))
    else if (more > 0) after = Math.min(i.count + more, Number.MAX_SAFE_INTEGER)
  }
  const e = ctx.emit('income_paid', { ref: i.id, name: i.name, ...(perHead(i) ? { count: i.count } : {}), tx, ...(after !== undefined ? { after } : {}), ...(after === 0 ? { mark: true } : {}) })
  if (e.summary) out.facts.push(e.summary)
}

/** 這一天要入帳的收入與薪水。有任何一筆時先呼叫 before（把前幾天的生活費結算掉） */
export function runIncomeDay(ctx: ModuleContext, T: GameTime, out: Resolution, before: () => void) {
  const cal = ctx.world.calendar
  const due = incomesOf(stateOf(ctx)).filter((i) => isDue(cal, i, T))
  const terms = PERIODS.filter((p) => periodIndex(cal, T, p) > periodIndex(cal, T - 1, p))
    .flatMap((p) => termsOf(ctx, p, { from: periodStart(ctx, T - 1, p), to: T }))
    .filter((t) => termAmount(t) > 0)
  const wages = isDue(cal, paydayRule(dataOf(ctx.world)), T)
    ? wagesOf(stateOf(ctx))
        .map((w) => ({ ...w, amount: dueWage(w, T) }))
        .filter((w) => w.amount > 0)
    : []
  if (!due.length && !terms.length && !wages.length) return
  before()
  for (const i of due) payIncome(ctx, structuredClone(i), T, out)
  for (const t of terms) {
    const amount = termAmount(t)
    const tx = incomeTx(ctx, T, amount, t.category ?? CONTRIBUTED_CATEGORY, t.name, t.ref, mainAccount(stateOf(ctx)).id)
    const e = ctx.emit('income_paid', { ref: t.ref, name: t.name, count: t.count, ...(t.unit ? { unit: t.unit } : {}), tx })
    if (e.summary) out.facts.push(e.summary)
  }
  for (const w of wages) payWage(ctx, w, T, 'payday', out)
}

/** T 那天會先入帳的薪水（餘額不夠的通知要算進去）；不是發薪日或沒有到期的是 null */
export function wagesArriving(ctx: ModuleContext, T: GameTime): { account: string; amount: number } | null {
  if (!isDue(ctx.world.calendar, paydayRule(dataOf(ctx.world)), T)) return null
  const amount = wagesOf(stateOf(ctx)).reduce((n, w) => n + dueWage(w, T), 0)
  return amount > 0 ? { account: mainAccount(stateOf(ctx)).id, amount } : null
}

/** 薪水固定入主要帳戶；玩家離職時說了要轉哪裡的照他說的 */
function payWage(ctx: ModuleContext, w: Wage, at: GameTime, why: 'payday' | 'settle', out: Resolution, account?: unknown) {
  const tx = incomeTx(ctx, at, w.amount, WAGE_CATEGORY, `${w.name}薪水`, w.ref, (findAccount(stateOf(ctx), account) ?? mainAccount(stateOf(ctx))).id)
  const e = ctx.emit('wage_paid', { ref: w.ref, name: w.name, amount: w.amount, tx, why })
  if (e.summary) out.facts.push(e.summary)
}

/** 行事曆上的發薪日（owner economy；ref pay:<第幾天>）：有待發的才排，提前 billLookaheadDays 天；沒有了、份數變了就取消還沒到的 */
export function syncPayday(ctx: ModuleContext, now = ctx.state.time) {
  const data = dataOf(ctx.world)
  if (!ctx.has('core.calendar') || data.billLookaheadDays <= 0) return
  const entries = (ctx.query<{ id: string; owner?: string; ref?: string; title: string; start: number }[]>('core.calendar.entries') ?? []).filter(
    (x) => x.owner === ECONOMY_ID && x.ref?.startsWith('pay:'),
  )
  const names = wagesOwed(ctx).map((w) => w.name)
  const title = `發薪日（${names.join('、')}）`
  // 寫著別的工作的舊項目也取消，下面重排
  const stale = entries.filter((x) => x.start > ctx.state.time && (!names.length || x.title !== title))
  for (const x of stale) ctx.dispatch('cancel_calendar_entry', { id: x.id })
  if (!names.length) return
  const rule = paydayRule(data)
  const k1 = Math.floor((now + data.billLookaheadDays * MINUTES_PER_DAY) / MINUTES_PER_DAY)
  for (let k = Math.floor(now / MINUTES_PER_DAY) + 1; k <= k1; k++) {
    const T = k * MINUTES_PER_DAY
    if (!isDue(ctx.world.calendar, rule, T) || !isGameTime(T + 1)) continue
    const ref = `pay:${dayNumberOf(T)}`
    if (entries.some((x) => x.ref === ref && !stale.includes(x))) continue
    // 例行的行程：排入、換標題重排、取消都不寫進判定摘要，到那天也不提醒
    ctx.dispatch('add_calendar_entry', { title, day: dayNumberOf(T), time: '00:00', minutes: 1, remind: 0, ref, routine: true })
  }
}

// ---- 給人看的句子（事件摘要與判定事實共用） ----

const incomeText = (ctx: ModuleContext, i: Income) => `${i.name} ${EVERY_WORD[i.every]} ${headText(ctx, i)}`

function paidText(ctx: ModuleContext, p: Record<string, unknown>): string {
  const tx = p.tx as { amount: number }
  const unit = str(p.unit)
  const count = p.count === undefined ? '' : `（${String(p.count)} ${unit ? `位${unit}` : '人'}）`
  let text = `固定收入：${String(p.name)} ${money(ctx, tx.amount)}${count}`
  if (p.after !== undefined) {
    const after = Number(p.after)
    const was = Number(p.count)
    text += after < was ? `，退了 ${was - after} 人，剩 ${after} 人${after ? '' : '，收不下去了'}` : `，多了 ${after - was} 人，現在 ${after} 人`
  }
  return text
}

// ---- 事件 ----

const incomeIn = (e: { payload: Record<string, unknown> }) => e.payload.income as Income

function upsert(st: EconomyState, income: Income) {
  const list = (st.incomes ??= [])
  const at = list.findIndex((x) => x.id === income.id)
  if (at >= 0) list[at] = structuredClone(income)
  else list.push(structuredClone(income))
}
const drop = (st: EconomyState, id: string) => {
  if (st.incomes) st.incomes = st.incomes.filter((x) => x.id !== id)
}

/** 記下這個分支結束了哪一筆（同一筆只記一次） */
function markEnded(st: EconomyState, i: { id: string; name: string }, at: GameTime) {
  const list = (st.endedIncomes ??= [])
  if (i.id && !list.some((x) => x.id === i.id)) list.push({ id: i.id, name: i.name, at })
}
const unmarkEnded = (st: EconomyState, id: string) => {
  if (st.endedIncomes) st.endedIncomes = st.endedIncomes.filter((x) => x.id !== id)
}
/**
 * 這個分支結束掉的就是要改的這一筆嗎：同一個 id，或同名而且是在這一筆開始之後才結束的
 *（結束之後才另外開的同名收入不算，別的版本沒有它時照樣整條補上）
 */
const endedHere = (st: EconomyState, income: Income, name: string) => !!st.endedIncomes?.some((x) => x.id === income.id || (x.name === name && x.at > income.since))

/** 同名只有一筆：那個名稱已經給了別筆時不能撤銷，寫出理由 */
const nameFree = (ctx: ModuleContext, income: Income): true | string => (incomesOf(stateOf(ctx)).some((x) => x.id !== income.id && x.name === income.name) ? '已經有同名的固定收入' : true)

/** 改過的欄位一樣嗎（撤銷前確認之後沒有再被改過） */
const sameTerms = (a: Income, b: Income) => (['name', 'price', 'count', 'amount', 'every', 'dueDay', 'account', 'where', 'note'] as const).every((k) => a[k] === b[k])

function addWage(st: EconomyState, w: Wage) {
  const list = (st.wages ??= [])
  let found = list.find((x) => x.ref === w.ref)
  if (found) found.amount = Math.min(found.amount + w.amount, Number.MAX_SAFE_INTEGER)
  else list.push((found = { id: w.id, ref: w.ref, name: w.name, amount: w.amount }))
  for (const p of w.parts ?? []) {
    const parts = (found.parts ??= [])
    const same = parts.find((x) => x.payAt === p.payAt)
    if (same) same.amount = Math.min(same.amount + p.amount, Number.MAX_SAFE_INTEGER)
    else parts.push({ payAt: p.payAt, amount: p.amount })
  }
}
function takeWage(st: EconomyState, ref: string, amount: number) {
  const found = st.wages?.find((x) => x.ref === ref)
  if (found) {
    const { left } = splitWage(found, amount)
    found.amount = Math.max(0, found.amount - amount)
    if (left.length) found.parts = left
    else delete found.parts
  }
  if (st.wages) st.wages = st.wages.filter((x) => x.amount > 0)
}

export const incomeEvents: Record<string, EventDef> = {
  /** { income }：新的固定收入（照正文記的） */
  income_added: {
    reduce: (state, e) => upsert(slice(state), incomeIn(e)),
    summary: (e, ctx) => `新的固定收入：${incomeText(ctx, incomeIn(e))}`,
    icon: 'wallet',
    undo: (ctx, e) => void ctx.emit('income_removed', { id: incomeIn(e).id }),
    canUndo: (ctx, e) => incomesOf(stateOf(ctx)).some((x) => x.id === incomeIn(e).id && sameTerms(x, incomeIn(e))),
  },
  /** { id }：撤銷 income_added */
  income_removed: { reduce: (state, e) => drop(slice(state), String(e.payload.id)) },
  /** { income, before }：改了人數、價錢、名稱…… */
  income_changed: {
    reduce: (state, e) => upsert(slice(state), incomeIn(e)),
    summary: (e, ctx) => `固定收入改成：${incomeText(ctx, incomeIn(e))}`,
    icon: 'wallet',
    undo: (ctx, e) => void ctx.emit('income_restored', { income: e.payload.before }),
    // 改回原來的名稱時，那個名稱已經給了別筆就不能撤銷
    canUndo: (ctx, e) => incomesOf(stateOf(ctx)).some((x) => x.id === incomeIn(e).id && sameTerms(x, incomeIn(e))) && nameFree(ctx, e.payload.before as Income),
  },
  /** { income }：撤銷改與停 */
  income_restored: {
    reduce(state, e) {
      const st = slice(state)
      unmarkEnded(st, incomeIn(e).id)
      upsert(st, incomeIn(e))
    },
  },
  /** { id, at }：這一輪有在經營，數字沒變 */
  income_touched: {
    reduce(state, e) {
      const i = slice(state).incomes?.find((x) => x.id === e.payload.id)
      if (i) i.touched = Math.max(i.touched, Number(e.payload.at))
    },
    hidden: true,
  },
  /** { income, reason }：停了（end：不做了；idle：太久沒有往來） */
  income_ended: {
    reduce(state, e) {
      const st = slice(state)
      drop(st, incomeIn(e).id)
      if (e.payload.mark) markEnded(st, incomeIn(e), state.time)
    },
    summary: (e) => (e.payload.reason === 'idle' ? `固定收入結束：${incomeIn(e).name}（很久沒有往來）` : `固定收入結束：${incomeIn(e).name}`),
    icon: 'wallet',
    undo: (ctx, e) => void ctx.emit('income_restored', { income: e.payload.income }),
    // 之後又有了同名的（關掉重開）就不能撤銷：撤銷會變成兩筆
    canUndo: (ctx, e) => e.payload.reason === 'end' && !incomesOf(stateOf(ctx)).some((x) => x.id === incomeIn(e).id) && nameFree(ctx, incomeIn(e)),
  },
  /**
   * { income, keys, before? }：玩家直接記的、改的（套到每個分支：對象在就只改 keys 那幾欄，不在就整條補上；
   * 但改的那一筆在這個分支已經結束了就略過）。before 是改之前的名稱；沒有 before＝新記的
   */
  income_edited: {
    reduce(state, e) {
      const st = slice(state)
      const income = incomeIn(e)
      const found = st.incomes?.find((x) => x.id === income.id) ?? st.incomes?.find((x) => x.name === (e.payload.before ?? income.name))
      if (!found) {
        if (e.payload.before !== undefined && endedHere(st, income, String(e.payload.before))) return
        upsert(st, { ...income, since: Math.min(income.since, state.time), touched: Math.min(income.touched, state.time) })
        return
      }
      const target = found as unknown as Record<string, unknown>
      for (const k of e.payload.keys as (keyof Income)[]) {
        if (k === 'touched') found.touched = Math.max(found.touched, Math.min(income.touched, state.time))
        else if (income[k] === undefined) delete target[k]
        else target[k] = income[k]
      }
    },
    summary: (e, ctx) => `${e.payload.before === undefined ? '記下固定收入' : '固定收入改成'}：${incomeText(ctx, incomeIn(e))}`,
    icon: 'wallet',
  },
  /** { id, name }：玩家直接結束的 */
  income_deleted: {
    reduce(state, e) {
      const st = slice(state)
      const found = st.incomes?.find((x) => x.id === e.payload.id) ?? st.incomes?.find((x) => x.name === e.payload.name)
      if (e.payload.mark) {
        if (found) markEnded(st, found, state.time)
        markEnded(st, { id: String(e.payload.id), name: String(e.payload.name) }, state.time)
      }
      if (found) drop(st, found.id)
    },
    summary: (e) => `固定收入結束：${String(e.payload.name)}`,
    icon: 'wallet',
  },
  /** { ref, name, unit?, count?, tx, after? }：固定收入入帳（引擎判定）；after 是入帳之後的人數（0＝結束） */
  income_paid: {
    reduce(state, e) {
      const st = slice(state)
      book(st, txOf(e))
      if (e.payload.after === undefined) return
      const after = Number(e.payload.after)
      const i = st.incomes?.find((x) => x.id === e.payload.ref)
      if (!i) return
      if (after > 0) i.count = after
      else {
        if (e.payload.mark) markEnded(st, i, txOf(e).at)
        drop(st, i.id)
      }
    },
    summary: (e, ctx) => paidText(ctx, e.payload),
    icon: 'wallet',
  },
  /**
   * { id, ref, name, amount, payAt?, byDay? }：底薪記進待發。byDay：照 payAt 分開記；
   * 沒有的（沒有發薪日、舊存檔的事件）併在一個數字裡，下一次就發。
   * 這幾個事件的新記法都只認事件自己帶的旗標（income_* 的 mark 同樣）：舊事件重播出來和舊存檔的狀態一模一樣
   */
  wage_accrued: {
    reduce(state, e) {
      const p = e.payload
      const amount = Number(p.amount)
      const parts = p.byDay ? [{ payAt: Number(p.payAt), amount }] : undefined
      addWage(slice(state), { id: String(p.id), ref: String(p.ref), name: String(p.name), amount, ...(parts ? { parts } : {}) })
    },
    summary: (e, ctx) => `底薪 ${money(ctx, Number(e.payload.amount))} 記進薪水${e.payload.payAt === undefined ? '' : `，${dayText(ctx, Number(e.payload.payAt))}發`}`,
    icon: 'wallet',
  },
  /** { ref, name, amount, tx, why }：待發的入帳（payday：發薪日；settle：離職、換職位） */
  wage_paid: {
    reduce(state, e) {
      const st = slice(state)
      takeWage(st, String(e.payload.ref), Number(e.payload.amount))
      book(st, txOf(e))
    },
    summary: (e, ctx) => `發薪：${String(e.payload.name)} ${money(ctx, Number(e.payload.amount))}${intoWord(ctx, txOf(e))}`,
    icon: 'wallet',
  },
  /** { id, ref, name, amount, tx, parts? }：預支；parts 是從哪幾個發薪日拿的（撤銷時照著補回去） */
  wage_advanced: {
    reduce(state, e) {
      const st = slice(state)
      takeWage(st, String(e.payload.ref), Number(e.payload.amount))
      book(st, txOf(e))
    },
    summary: (e, ctx) => `預支薪水：${String(e.payload.name)} ${money(ctx, Number(e.payload.amount))}${intoWord(ctx, txOf(e))}`,
    icon: 'wallet',
    undo: (ctx, e) => void ctx.emit('wage_advance_reverted', { ...e.payload }),
    canUndo: (ctx, e) => revertable(ctx, txOf(e)),
  },
  /** 撤銷預支：錢扣回去、待發補回來 */
  wage_advance_reverted: {
    reduce(state, e) {
      const st = slice(state)
      const p = e.payload
      unbook(st, txOf(e))
      addWage(st, { id: String(p.id), ref: String(p.ref), name: String(p.name), amount: Number(p.amount), ...(p.parts ? { parts: p.parts as WagePart[] } : {}) })
    },
  },
}

// ---- 參數 ----

/** 自訂收入：id、名稱（完全相同優先；其次互相包含而且只有一個） */
function findIncome(ctx: ModuleContext, ref: unknown): Income | undefined {
  const t = str(ref)
  if (!t) return undefined
  const list = incomesOf(stateOf(ctx))
  const exact = list.find((i) => i.id === t) ?? list.find((i) => i.name === t)
  if (exact) return exact
  const loose = list.filter((i) => i.name.includes(t) || t.includes(i.name))
  return loose.length === 1 ? loose[0] : undefined
}

const countArg = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && v.trim() ? Number(v.trim()) : v
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 1 ? n : undefined
}
const dueDayArg = (v: unknown): number | undefined => {
  const n = Number(v)
  return Number.isInteger(n) && ((n >= 1 && n <= 31) || n === -1) ? n : undefined
}
const todayDay = (ctx: ModuleContext) => calendarDate(ctx.world.calendar, ctx.state.time).day ?? ((dayNumberOf(ctx.state.time) - 1) % 30) + 1

/** 寫了的數字要看得懂；回傳理由 */
function numberProblem(p: Record<string, unknown>): string | null {
  if (has(p.price) && parseAmount(p.price) === undefined) return '每人多少要是正整數（元）'
  if (has(p.count) && countArg(p.count) === undefined) return '人數要是正整數'
  if (has(p.amount) && parseAmount(p.amount) === undefined) return '金額要是正整數（元）'
  return null
}

/** 改一筆（set_income、edit_income、同名的 add_income）：改完的整條與改了哪幾欄 */
function changed(ctx: ModuleContext, old: Income, p: Record<string, unknown>): { next: Income; keys: (keyof Income)[] } {
  const next = structuredClone(old)
  const name = str(p.name, NAME_MAX)
  if (name) next.name = name
  if (has(p.price) || has(p.count)) {
    const price = parseAmount(p.price) ?? old.price
    const count = countArg(p.count) ?? old.count
    if (price !== undefined && count !== undefined) {
      next.price = price
      next.count = count
      delete next.amount
    }
  } else if (has(p.amount)) {
    next.amount = parseAmount(p.amount)!
    delete next.price
    delete next.count
  }
  for (const [k, max] of [['where', WHERE_MAX], ['note', NOTE_MAX]] as const) {
    if (p[k] === undefined || p[k] === null) continue
    const v = str(p[k], max)
    if (v) next[k] = v
    else delete next[k]
  }
  const keys = (['name', 'price', 'count', 'amount', 'where', 'note'] as const).filter((k) => next[k] !== old[k])
  next.touched = Math.max(old.touched, ctx.state.time)
  return { next, keys: [...keys] }
}

/** 改得成嗎；回傳理由。ai：萃取或導演送的 */
function changeProblem(ctx: ModuleContext, old: Income, p: Record<string, unknown>, ai: boolean): string | null {
  const bad = numberProblem(p)
  if (bad) return bad
  const heads = has(p.price) || has(p.count)
  if (heads && !perHead(old) && !(has(p.price) && has(p.count))) return ai ? LUMP_REFUSED : '這一筆是每月一整筆的，改金額寫 amount'
  if (ai && !heads && has(p.amount) && perHead(old)) return LUMP_REFUSED
  const name = str(p.name, NAME_MAX)
  if (name && incomesOf(stateOf(ctx)).some((i) => i.id !== old.id && i.name === name)) return `已經有「${name}」這筆固定收入`
  if (heads) {
    const price = parseAmount(p.price) ?? old.price!
    const count = countArg(p.count) ?? old.count!
    if (!Number.isSafeInteger(price * count)) return '金額太大，超出能記錄的範圍'
  }
  return null
}

/**
 * AI 要改整筆的金額、或把整筆轉成一人一份：那是重大決定（CommandHandler.confirm）。
 * 萃取送的不執行，本輪變化多一行，玩家按了才記（decisionForms）；導演送的拒絕
 */
function lumpChange(ctx: ModuleContext, old: Income | undefined, p: Record<string, unknown>, source: string) {
  if (!old || perHead(old) || !byAi(source)) return null
  const { next } = changed(ctx, old, p)
  if (!perHead(next) && next.amount === old.amount) return null
  const heads = perHead(next) ? `（一人一份 ${money(ctx, next.price)} × ${next.count} 人）` : ''
  // 寫成認得出週期、金額、給錢方向的一句（deal.ts），那一行才有表
  const title = `${old.name}改成${EVERY_WORD[old.every]}給主角 ${money(ctx, cycleAmount(next))}${heads}`
  return { title, summary: title }
}

function applySet(ctx: ModuleContext, old: Income, p: Record<string, unknown>, out: Resolution) {
  const { next, keys } = changed(ctx, old, p)
  if (!keys.length) {
    ctx.emit('income_touched', { id: old.id, at: ctx.state.time })
    return
  }
  const e = ctx.emit('income_changed', { income: next, before: structuredClone(old) })
  if (e.summary) out.facts.push(e.summary)
}

const sameName = (ctx: ModuleContext, p: Record<string, unknown>) => incomesOf(stateOf(ctx)).find((i) => i.name === str(p.name, NAME_MAX))
const wagesOwed = (ctx: ModuleContext) => wagesOf(stateOf(ctx)).filter((w) => w.amount > 0)

/** 預支哪一份：寫了照 id、ref、名稱；沒寫而且只有一份就是它 */
function pickWage(ctx: ModuleContext, raw: unknown): Wage | string {
  const list = wagesOwed(ctx)
  if (!list.length) return '沒有待發的薪水'
  const t = str(raw)
  if (!t) return list.length === 1 ? list[0]! : '要說是哪一份薪水'
  const found = list.find((w) => w.id === t || w.ref === t || w.name === t) ?? list.find((w) => w.name.includes(t) || t.includes(w.name))
  return found ?? '沒有這份工作的待發薪水'
}

/** 直接記一筆整筆的：沒填的欄位從那一句話認；改已經有的那一筆時，沒寫哪一天就照原來的 */
function noteArgs(ctx: ModuleContext, p: Record<string, unknown>) {
  const deal = readDeal(str(p.text))
  const old = incomesOf(stateOf(ctx)).find((i) => i.name === noteName(ctx, p))
  return {
    amount: has(p.amount) ? parseAmount(p.amount) : deal.amount,
    every: has(p.every) ? everyOf(p.every) : (deal.every ?? 'month'),
    dueDay: has(p.dueDay) ? dueDayArg(p.dueDay) : (deal.dueDay ?? old?.dueDay ?? todayDay(ctx)),
  }
}

/** 文字裡第一個認識的人 */
function firstPerson(ctx: ModuleContext, text: string): string | undefined {
  let best: { at: number; name: string } | undefined
  for (const id of new Set([...Object.keys(ctx.state.npcs), ...Object.keys(ctx.world.characters)])) {
    if (ctx.query<boolean>('core.people.active', id) === false) continue
    for (const n of ctx.query<string[]>('core.people.names', id) ?? []) {
      const at = n ? text.indexOf(n) : -1
      if (at >= 0 && (!best || at < best.at)) best = { at, name: ctx.query<string>('core.people.label', id) ?? n }
    }
  }
  return best?.name
}

const sponsorName = (ctx: ModuleContext, text: string) => {
  const who = firstPerson(ctx, text)
  return who ? `${who}的贊助` : DEFAULT_NAME
}
const noteName = (ctx: ModuleContext, p: Record<string, unknown>) => str(p.name, NAME_MAX) || sponsorName(ctx, str(p.text))

/** 說「改金額」的那一句指的是哪一筆整筆的：寫了它的名稱，或寫了名稱裡有的那個人；認不準就不猜 */
function changedLump(ctx: ModuleContext, text: string): Income | undefined {
  if (!CHANGE_WORDS.test(text)) return undefined
  const lumps = incomesOf(stateOf(ctx)).filter((i) => !perHead(i))
  const named = lumps.filter((i) => text.includes(i.name)).sort((a, b) => b.name.length - a.name.length)
  if (named.length) return named[0]
  const who = firstPerson(ctx, text)
  const theirs = who ? lumps.filter((i) => i.name.includes(who)) : []
  return theirs.length === 1 ? theirs[0] : undefined
}

// ---- 指令 ----

export const incomeCommands: CommandHandler[] = [
  {
    type: 'add_income',
    tier: 2,
    label: '新的固定收入',
    description: '很多人定期付錢給主角（收費群、會員）',
    sources: ['extraction', 'system', 'director'],
    // 記法由狀態片段 economy.income 說明（只在用得到的時候出現）
    unlisted: true,
    params: { name: '短名稱', price: '每人每期多少', count: '現在幾個人', amount: '整筆的金額', every: 'week 或 month', dueDay: '每月幾號', account: '入哪個帳戶', where: '在哪裡', note: '付錢是為了什麼' },
    confirm: (ctx, cmd) => lumpChange(ctx, sameName(ctx, cmd.params), cmd.params, cmd.source),
    validate(ctx, cmd) {
      const p = cmd.params
      const ai = byAi(cmd.source)
      if (!str(p.name)) return reject('缺少名稱')
      const old = sameName(ctx, p)
      if (old) {
        const bad = changeProblem(ctx, old, p, ai)
        return bad ? reject(bad) : { ok: true }
      }
      if (!everyOf(p.every)) return reject('要寫多久收一次（每週、每月）')
      const bad = numberProblem(p)
      if (bad) return reject(bad)
      const heads = has(p.price) && has(p.count)
      if (!heads && (has(p.price) || has(p.count) || !has(p.amount))) return reject('要寫每人多少與幾人，或一整筆的金額')
      if (!heads && ai) return reject(LUMP_REFUSED)
      if (heads && !Number.isSafeInteger(parseAmount(p.price)! * countArg(p.count)!)) return reject('金額太大，超出能記錄的範圍')
      if (has(p.dueDay) && everyOf(p.every) === 'month' && dueDayArg(p.dueDay) === undefined) return reject('每月幾號要是 1 到 31（月底寫 -1）')
      const acc = accountArg(ctx, p.account, mainAccount)
      return acc.ok ? { ok: true } : reject(acc.reason)
    },
    resolve(ctx, cmd, out) {
      const p = cmd.params
      const old = sameName(ctx, p)
      if (old) return applySet(ctx, structuredClone(old), p, out)
      const every = everyOf(p.every)!
      const acc = accountArg(ctx, p.account, mainAccount)
      if (!acc.ok || !acc.value) throw new Error('沒有這個帳戶')
      const heads = has(p.price) && has(p.count)
      const where = str(p.where, WHERE_MAX)
      const note = str(p.note, NOTE_MAX)
      const income: Income = {
        // 「輪次＋名稱」不用序號：重生成、再記一次是同一輪，id 一樣，掛在這筆收入上的（傳到群裡的、玩家改的）接得上
        id: `inc${ctx.state.turn}-${Math.floor(stableUnit(0, nameKey(str(p.name, NAME_MAX))) * 36 ** 6).toString(36)}`,
        name: str(p.name, NAME_MAX),
        ...(heads ? { price: parseAmount(p.price)!, count: countArg(p.count)! } : { amount: parseAmount(p.amount)! }),
        every,
        ...(every === 'month' ? { dueDay: has(p.dueDay) ? dueDayArg(p.dueDay)! : todayDay(ctx) } : {}),
        account: acc.value.id,
        ...(where ? { where } : {}),
        ...(note ? { note } : {}),
        since: ctx.state.time,
        touched: ctx.state.time,
      }
      const e = ctx.emit('income_added', { income })
      if (e.summary) out.facts.push(e.summary)
    },
  },
  {
    type: 'set_income',
    tier: 2,
    label: '固定收入的變化',
    description: '固定收入的人數、價錢變了，或這一輪有在經營',
    sources: ['extraction', 'system'],
    unlisted: true,
    params: { income: 'id 或名稱', price: '每人每期多少', count: '現在幾個人', amount: '整筆的金額', name: '新名稱', where: '在哪裡', note: '付錢是為了什麼' },
    confirm: (ctx, cmd) => lumpChange(ctx, findIncome(ctx, cmd.params.income), cmd.params, cmd.source),
    validate(ctx, cmd) {
      const old = findIncome(ctx, cmd.params.income)
      if (!old) return reject('沒有這筆固定收入')
      const bad = changeProblem(ctx, old, cmd.params, byAi(cmd.source))
      return bad ? reject(bad) : { ok: true }
    },
    resolve: (ctx, cmd, out) => applySet(ctx, structuredClone(findIncome(ctx, cmd.params.income)!), cmd.params, out),
  },
  {
    type: 'end_income',
    tier: 2,
    label: '固定收入結束',
    description: '固定收入不做了、對方不付了',
    sources: ['extraction', 'system'],
    unlisted: true,
    params: { income: 'id 或名稱' },
    validate: (ctx, cmd) => (findIncome(ctx, cmd.params.income) ? { ok: true } : reject('沒有這筆固定收入')),
    resolve(ctx, cmd, out) {
      const e = ctx.emit('income_ended', { income: structuredClone(findIncome(ctx, cmd.params.income)!), reason: 'end', mark: true })
      if (e.summary) out.facts.push(e.summary)
    },
  },
  {
    type: 'edit_income',
    tier: 1,
    label: '改固定收入',
    description: '直接改一筆固定收入',
    sources: ['ui'],
    instant: true,
    unlisted: true,
    params: { income: 'id 或名稱', price: '每人每期多少', count: '人數', amount: '金額', name: '名稱', where: '在哪裡', note: '付錢是為了什麼' },
    validate(ctx, cmd) {
      const old = findIncome(ctx, cmd.params.income)
      if (!old) return reject('沒有這筆固定收入')
      const bad = changeProblem(ctx, old, cmd.params, false)
      return bad ? reject(bad) : { ok: true }
    },
    resolve(ctx, cmd) {
      const old = findIncome(ctx, cmd.params.income)!
      const { next, keys } = changed(ctx, old, cmd.params)
      if (keys.length) ctx.emit('income_edited', { income: next, keys: [...keys, 'touched'], before: old.name })
    },
  },
  {
    type: 'delete_income',
    tier: 1,
    label: '結束固定收入',
    description: '直接拿掉一筆固定收入',
    sources: ['ui'],
    instant: true,
    unlisted: true,
    params: { income: 'id 或名稱' },
    validate: (ctx, cmd) => (findIncome(ctx, cmd.params.income) ? { ok: true } : reject('沒有這筆固定收入')),
    resolve(ctx, cmd) {
      const old = findIncome(ctx, cmd.params.income)!
      ctx.emit('income_deleted', { id: old.id, name: old.name, mark: true })
    },
  },
  {
    type: 'note_income',
    tier: 1,
    label: '記固定收入',
    description: '記一筆談好每隔一段時間給一整筆的',
    sources: ['ui'],
    instant: true,
    unlisted: true,
    params: { text: '誰、多少、多久一次', name: '名稱', amount: '金額', every: 'week 或 month', dueDay: '每月幾號', from: '哪一個重大決定' },
    validate(ctx, cmd) {
      const a = noteArgs(ctx, cmd.params)
      if (has(cmd.params.amount) && a.amount === undefined) return reject('金額要是正整數（元）')
      if (a.amount === undefined) return reject('沒有寫多少錢')
      if (!a.every) return reject('要寫多久一次（每週、每月）')
      if (a.every === 'month' && a.dueDay === undefined) return reject('每月幾號要是 1 到 31（月底寫 -1）')
      return stateOf(ctx).accounts.length ? { ok: true } : reject('沒有可以入帳的帳戶')
    },
    resolve(ctx, cmd) {
      const p = cmd.params
      const a = noteArgs(ctx, p)
      const name = noteName(ctx, p)
      const from = str(p.from)
      const old = incomesOf(stateOf(ctx)).find((i) => i.name === name)
      const now = ctx.state.time
      const terms = { amount: a.amount!, every: a.every!, ...(a.every === 'month' ? { dueDay: a.dueDay! } : {}), ...(from ? { from } : {}) }
      // 套到別的版本時那邊可能已經有同名的一筆：記下的這幾欄照樣蓋上去
      const keys: (keyof Income)[] = ['amount', 'price', 'count', 'every', 'dueDay', ...(from ? (['from'] as const) : []), 'touched']
      if (old) {
        const next: Income = { ...structuredClone(old), ...terms, touched: now }
        delete next.price
        delete next.count
        ctx.emit('income_edited', { income: next, keys, before: old.name })
        return
      }
      ctx.emit('income_edited', { income: { id: `inc${ctx.state.nextSeq}`, name, ...terms, account: mainAccount(stateOf(ctx)).id, since: now, touched: now }, keys })
    },
  },
  {
    type: 'accrue_wage',
    tier: 2,
    label: '記薪水',
    description: '底薪先記著，發薪日一起發；只有系統用',
    sources: ['system'],
    params: { ref: '哪一份工作', name: '工作名稱', amount: '金額（元）', from: '這一班從什麼時候開始（可省略）' },
    validate: (_ctx, cmd) => (str(cmd.params.ref) && parseAmount(cmd.params.amount) !== undefined ? { ok: true } : reject('薪水要有哪一份工作與正整數的金額')),
    resolve(ctx, cmd, out) {
      const p = cmd.params
      const ref = str(p.ref)
      // 跨過發薪日那天 0:00 的班算在前一天：發薪日照開始上班的時間算
      const payAt = nextPayday(ctx, typeof p.from === 'number' && isGameTime(p.from) ? p.from : ctx.state.time)
      const id = wagesOf(stateOf(ctx)).find((w) => w.ref === ref)?.id ?? `wage${ctx.state.nextSeq}`
      const e = ctx.emit('wage_accrued', { id, ref, name: str(p.name, NAME_MAX) || ref, amount: parseAmount(p.amount)!, ...(payAt !== null ? { payAt, byDay: true } : {}) })
      if (e.summary) out.facts.push(e.summary)
    },
  },
  {
    type: 'settle_wage',
    tier: 2,
    label: '結清薪水',
    description: '離職、換職位時把待發的付清；只有系統用',
    sources: ['system'],
    params: { ref: '哪一份工作', account: '入哪個帳戶（省略：銀行卡）' },
    resolve(ctx, cmd, out) {
      const w = wagesOwed(ctx).find((x) => x.ref === str(cmd.params.ref))
      if (!w) return
      payWage(ctx, structuredClone(w), ctx.state.time, 'settle', out, cmd.params.account)
      syncPayday(ctx)
    },
  },
  {
    type: 'advance_wage',
    tier: 2,
    label: '預支薪水',
    description: '主角談成先領一部分薪水',
    // 玩家的話裡已經談成、錢已經轉來時由意圖解析送：不然會被記成一般收入，待發沒有扣，發薪日又發一次
    sources: ['intent', 'extraction'],
    unlisted: true,
    params: { wage: '哪一份（只有一份時省略）', amount: '先領多少（元）' },
    validate(ctx, cmd) {
      const w = pickWage(ctx, cmd.params.wage)
      if (typeof w === 'string') return reject(w)
      return parseAmount(cmd.params.amount) === undefined ? reject('金額要是正整數（元）') : { ok: true }
    },
    resolve(ctx, cmd, out) {
      const w = pickWage(ctx, cmd.params.wage) as Wage
      const amount = Math.min(parseAmount(cmd.params.amount)!, w.amount)
      const tx = incomeTx(ctx, ctx.state.time, amount, WAGE_CATEGORY, `預支薪水（${w.name}）`, w.ref, mainAccount(stateOf(ctx)).id)
      const { taken } = splitWage(w, amount)
      const e = ctx.emit('wage_advanced', { id: w.id, ref: w.ref, name: w.name, amount, tx, ...(taken.length ? { parts: taken } : {}) })
      if (e.summary) out.facts.push(e.summary)
      // 全部領完了：行事曆上的發薪日拿掉
      if (!wagesOwed(ctx).length) syncPayday(ctx)
    },
  },
]

// ---- 查詢 ----

export const incomeQueries = {
  /** (工作的 ref) → { owed, next? } 或 null */
  wage(ctx: ModuleContext, ref: unknown) {
    const w = wagesOf(stateOf(ctx)).find((x) => x.ref === ref)
    if (!w) return null
    const at = nextPayday(ctx)
    return { owed: w.amount, ...(at !== null ? { next: { at, amount: dueWage(w, at) } } : {}) }
  },
  /** () → { day, next }：每月幾號發薪、下一次 */
  payday: (ctx: ModuleContext) => ({ day: dataOf(ctx.world).payday, next: nextPayday(ctx) }),
  /** ({ ref, period? }) → 那個月從那個來源收到多少（period 是月的 periodIndex；省略＝這個月） */
  received(ctx: ModuleContext, arg: unknown) {
    const { ref, period } = (isObj(arg) ? arg : {}) as { ref?: unknown; period?: unknown }
    const cal = ctx.world.calendar
    const month = typeof period === 'number' ? period : periodIndex(cal, ctx.state.time, 'month')
    if (typeof ref !== 'string' || !ref) return 0
    return stateOf(ctx).ledger.reduce((n, t) => (t.ref === ref && periodIndex(cal, t.at, 'month') === month ? n + t.amount : n), 0)
  },
  /** () → 自訂的那幾筆；from 是這一期從什麼時候開始（上一個到期日，還沒到過就是 since） */
  incomes: (ctx: ModuleContext) =>
    incomesOf(stateOf(ctx)).map((i) => {
      const at = nextDue(ctx.world.calendar, i, ctx.state.time)
      return {
        id: i.id,
        name: i.name,
        ...(i.where ? { where: i.where } : {}),
        ...(perHead(i) ? { price: i.price, count: i.count } : { amount: i.amount }),
        every: i.every,
        ...(i.note ? { note: i.note } : {}),
        since: i.since,
        from: prevDue(ctx, i, ctx.state.time + 1),
        ...(at !== undefined ? { next: { at, amount: cycleAmount(i) } } : {}),
      }
    }),
}

// ---- 給人看、給 AI 看 ----

/** 狀態區的兩行（ids：萃取與意圖解析帶 id） */
export function incomeStateLines(ctx: ModuleContext, ids: boolean): string[] {
  const st = stateOf(ctx)
  const tag = (id: string) => (ids ? `[${id}] ` : '')
  const lines: string[] = []
  const wages = wagesOwed(ctx)
  if (wages.length) {
    const at = nextPayday(ctx)
    lines.push(`待發薪水：${wages.map((w) => `${tag(w.id)}${w.name} ${money(ctx, w.amount)}${at !== null ? `，${dayText(ctx, at)}發（到那天自動入帳）` : ''}`).join('；')}`)
  }
  if (incomesOf(st).length)
    lines.push(
      `固定收入：${incomesOf(st)
        .map((i) => `${tag(i.id)}${i.where && !i.name.includes(i.where) ? `${i.where}・` : ''}${incomeText(ctx, i)}${i.note ? `（${i.note}）` : ''}`)
        .join('；')}`,
    )
  return lines
}

/** 最近入帳：往回幾天、最多幾筆 */
const RECENT_INCOME_DAYS = 31
const RECENT_INCOME_MAX = 3

/**
 * 給正文的最近入帳（AI-114：只有餘額與待發薪水時，薪水進來了沒有只能猜）。舊的在前。
 * 最多 RECENT_INCOME_MAX 筆；最近一筆薪水被後來的小錢擠掉時，換掉最舊的那一筆
 */
export function recentIncomeLine(ctx: ModuleContext): string | null {
  const st = stateOf(ctx)
  const since = ctx.state.time - RECENT_INCOME_DAYS * MINUTES_PER_DAY
  const all = st.ledger.filter((t) => t.amount > 0 && t.at >= since)
  const shown = all.slice(-RECENT_INCOME_MAX)
  const wage = [...all].reverse().find((t) => t.category === WAGE_CATEGORY && t.ref !== undefined)
  if (wage && !shown.includes(wage)) shown[0] = wage
  if (!shown.length) return null
  const into = (t: Transaction) => t.parts.map((p) => st.accounts.find((a) => a.id === p.account)?.name ?? p.account).join('、')
  return `最近入帳：${shown.map((t) => `${dayText(ctx, t.at)} ${t.what || t.category} ${money(ctx, t.amount)}，入${into(t)}`).join('；')}`
}

export function incomeStatus(ctx: ModuleContext): StatusItem[] {
  const owed = owedTotal(stateOf(ctx))
  if (owed <= 0) return []
  const at = nextPayday(ctx)
  return [{ label: '待發薪水', text: `${money(ctx, owed)}${at !== null ? `，${dayText(ctx, at)}` : ''}` }]
}

/** 帳務面板的「固定收入」：自訂的、貢獻的、待發薪水，最後一列是加一筆 */
export function incomeSection(ctx: ModuleContext): PanelSection {
  const cal = ctx.world.calendar
  const now = ctx.state.time
  const m = (n: number) => money(ctx, n)
  const rows: PanelRow[] = incomesOf(stateOf(ctx)).map((i) => {
    const next = nextDue(cal, i, now)
    const change = (label: string, param: string, value: string, kind: 'text' | 'number') => ({ label, command: 'edit_income', params: { income: i.id }, ask: { param, label: label.slice(1), value, kind } })
    return {
      id: i.id,
      label: i.name,
      text: headText(ctx, i),
      sub: [i.where, EVERY_WORD[i.every], next !== undefined ? `下次入帳 ${dayText(ctx, next)}` : undefined, i.note].filter(Boolean).join('・'),
      buttons: [
        ...(perHead(i) ? [change('改人數', 'count', String(i.count), 'number'), change('改單價', 'price', String(i.price), 'number')] : [change('改金額', 'amount', String(i.amount ?? 0), 'number')]),
        change('改平台', 'where', i.where ?? '', 'text'),
        { label: '結束', command: 'delete_income', params: { income: i.id } },
      ],
    }
  })
  for (const p of PERIODS) {
    const next = nextPeriod(ctx, now, p)
    for (const t of termsOf(ctx, p, { from: periodStart(ctx, now, p), to: next }))
      rows.push({
        id: t.ref,
        label: t.name,
        text: `${m(t.price)} × ${t.count} 人`,
        sub: [EVERY_WORD[p], t.cut ? `抽 ${Math.round(t.cut * 100) / 10} 成` : undefined, t.skip ?? `下次入帳 ${dayText(ctx, next)}`].filter(Boolean).join('・'),
      })
  }
  const payAt = nextPayday(ctx)
  for (const w of wagesOwed(ctx)) rows.push({ id: w.id, label: w.name, text: `已累積 ${m(w.amount)}`, ...(payAt !== null ? { sub: `${dayText(ctx, payAt)}發` } : {}) })
  rows.push({ id: 'add', buttons: [{ label: '加一筆固定收入', command: 'note_income', ask: { param: 'text', label: '誰、多少、多久一次（例：老顧，每月 3000）', kind: 'text' } }] })
  return { id: 'income', title: '固定收入', rows }
}

export const incomePrompt: PromptFragment = {
  id: 'economy.income',
  title: '固定收入怎麼記',
  tasks: ['extraction'],
  placement: 'state',
  order: 26,
  render: (ctx) => {
    const st = stateOf(ctx)
    const owed = wagesOwed(ctx).length > 0
    const lines: string[] = []
    if (incomesOf(st).length || owed || ctx.query<boolean>('core.turn.mentions', MENTION_WORDS) === true) lines.push(EXTRACTION_GUIDE)
    if (incomesOf(st).some((i) => !perHead(i))) lines.push(LUMP_GUIDE)
    if (owed) lines.push(ADVANCE_GUIDE)
    const booked = bookedThisTurn(ctx)
    if (booked.length) lines.push(bookedGuide(booked))
    return lines.length ? lines.join('\n') : null
  },
}

/** 意圖解析：有待發薪水時，預支怎麼送 */
export const advancePrompt: PromptFragment = {
  id: 'economy.advance',
  title: '預支薪水怎麼記',
  tasks: ['intent'],
  placement: 'state',
  order: 26,
  render: (ctx) => (wagesOwed(ctx).length ? ADVANCE_INTENT : null),
}

const PAID_EVENTS = new Set(['income_paid', 'wage_paid', 'wage_advanced'])

/**
 * 這一輪已經入帳的固定收入、薪水、預支（事件摘要）。加上上一輪記帳時才入帳、判定摘要帶到這一輪的
 *（紀要事件的 carry；正文這一輪才寫到它）
 */
function bookedThisTurn(ctx: ModuleContext): string[] {
  const turn = ctx.state.turn
  const events = ctx.state.events
  const last = [...events].reverse().find((e) => e.type === 'record_written')
  const carried = new Set(last && last.turn === turn - 1 ? ((last.payload.carry as { facts?: string[] } | undefined)?.facts ?? []) : [])
  const paid = events.filter((e) => PAID_EVENTS.has(e.type) && !!e.summary && (e.turn === turn || (e.turn === turn - 1 && carried.has(e.summary))))
  return paid.map((e) => e.summary!)
}

/** 貢獻點 decisionForms：正文談成「每隔一段時間給主角錢」的重大決定，填好一張表，按了才記 */
export const incomeDecisionForm: ContributionFn = (ctx: ModuleContext, arg?: unknown): DecisionForm | null => {
  const { id, text } = (isObj(arg) ? arg : {}) as { id?: unknown; text?: unknown }
  if (typeof id !== 'string' || typeof text !== 'string' || !isIncomeDeal(text, [ctx.state.protagonist.name])) return null
  if (incomesOf(stateOf(ctx)).some((i) => i.from === id)) return null
  const deal = readDeal(text)
  const old = changedLump(ctx, text)
  const dueDay = deal.dueDay ?? old?.dueDay
  return {
    label: '記成固定收入',
    command: 'note_income',
    params: { from: id },
    fields: [
      { kind: 'text', key: 'name', label: '名稱', value: old?.name ?? sponsorName(ctx, text) },
      { kind: 'number', key: 'amount', label: '金額', min: 1, max: Number.MAX_SAFE_INTEGER, unit: '元', ...(deal.amount !== undefined ? { value: deal.amount } : {}) },
      { kind: 'choice', key: 'every', label: '多久一次', options: [{ value: 'month', label: '每月' }, { value: 'week', label: '每週' }], value: deal.every as ExpenseEvery },
      { kind: 'number', key: 'dueDay', label: old ? '每月幾號（空著照原來的）' : '每月幾號（空著是今天幾號）', min: 1, max: 31, unit: '號', ...(dueDay !== undefined && dueDay >= 1 ? { value: dueDay } : {}) },
    ],
  }
}
