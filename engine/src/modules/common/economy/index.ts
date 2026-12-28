// economy（題材模組）：主角的錢（06 章 §1–§5.5、§7；01 章 §3.6；dev/work/M3-economy.md；ADR 0031 §4–8）。
//
// - 帳戶、收入與支出、轉帳；餘額是整數元、不會是負的（INV-46）：不夠付是結構上的拒絕（所有來源），只有引擎判定的固定支出會變成逾期帳單。
// - 生活費與固定支出由本模組的每日 tick 逐日結算、自動扣款（決定 D6）：連續的生活費合成一個事件，帳單日先把生活費結算到那天；
//   跨很多天的等待和一天一天等的結果相同（INV-51）。行事曆只顯示與提醒（owner economy），不負責扣款。
// - 私人借款（決定 D8、D9）：borrow 是主角的重大決定。玩家自己開口借的，對方肯不肯由引擎依好感＋信任判定（有 relations 模組時）；
//   正文寫借到的（萃取）一律照借（ADR 0068）。
// - 正文寫主角付了的大額花費、還款直接付（ADR 0068）；錢不夠記成沒有付成。只有舊存檔裡還有等回答的付款卡（story_pay）。
//   不做借貸產品、利率、催收（那是 loan 模組）。
// - 欠款也可以不經借錢：owe 記「已經成立、還沒付」的錢（萃取與後續指令；不給錢、不扣錢、不判定），對方可以是店家或機構的名稱。
// - charge 可以指定還哪一筆欠款（debt），也可以要求同一輪同金額只記一次（once；和 spend、repay 比對）（ADR 0048 §6）。
// - 還沒答應的事記下的欠款由那個模組送 void_debt 收回（系統指令）。
// - 金額沒有故事上的上限（寫在參數說明）；程式只做結構檢查：正整數、帳戶存在、餘額不變負、不溢位（ADR 0019、0021）。
// - 資料（貨幣、檔次、門檻、開局的錢）在世界包的 modules.economy 與 start.modules.economy（INV-45）。
// - 對別的模組：有 relations 時查 relations.get；有 body 時逾期送 modify_stress；貢獻 leverage（欠這個人的錢）與 staminaRecovery（飲食檔次的倍率）。

import type { Command, CommandHandler, ConfirmationRequest, GameEvent, GameModule, GameState, MemoryItem, ModuleContext, Notice, PanelRow, PanelSection, Resolution, StatusItem, ValidationResult } from '../../../kernel'
import { calendarDate, clipText, dayNumberOf, dayStart, echo, foldText, formatDay, formatMemoryDay, formatWorldTime, isGameTime, MINUTES_PER_DAY, moot, nameKey, parseDayRef, periodIndex } from '../../../kernel'
import { dataOf, dataProblems, formatMoney, startOf } from './data'
import { incomeCommands, incomeEvents, advancePrompt, incomePrompt, paidPrompt, incomeQueries, incomeSection, incomeStateLines, incomeStatus, recentIncomeLine, runIncomeDay, syncPayday, wagesArriving, WAGE_CATEGORY } from './income'
import { boundaries, currentTiers, findAccount, isDue, isMonthStart, livingPerDay, newTx, nextDue, payableAccounts, planPay, stateOf, totalBalance, wealthLabel } from './rules'
import { addBills, billCuts, billsBefore, covers, dayPay, PLAN_PARAMS, planAfter, planArgs, planEvents, plansDue, plansOnIncome, planTaken, planText, restoreBills, salaried, salaryIncome, settleBills, syncPlans, takePlans } from './plans'
import { adjustDebt, ledgerExtras, refundCommands, refundEvents, sameStands, voided } from './refund'
import { accountArg, accountName, book, everyOf, EVERY_WORD, has, money, NAME_MAX, NOTE_MAX, parseAmount, PAY_ACCOUNT_HINT, personName, REFUNDED, reject, revertable, slice, str, txOf, unbook, UNSAID, type Arg } from './shared'
import { ECONOMY_ID, REF_MAX, type Account, type AccountKind, type Bill, type Debt, type EconomyData, type EconomyState, type Expense, type ExpenseEvery, type MonthReport, type Transaction } from './types'

export { ECONOMY_ID } from './types'
export type { Account, AccountKind, Bill, Debt, EconomyData, EconomyStart, EconomyState, Expense, ExpenseEvery, Income, IncomeCare, IncomeTerms, MonthReport, Tier, Transaction, Wage } from './types'
export { formatMoney, parseEconomyData } from './data'
export { parseAmount } from './shared'

// ---- 常數與小工具 ----

const WHAT_MAX = 80
const CATEGORY_MAX = 20
const PARTY_MAX = 40
/** owe 看不懂的還款日接在 what 後面的前綴（比對同一筆時要拿掉） */
const DUE_PREFIX = '（還款：'
/** 生活費與沒有類別的固定支出在明細與月報裡的類別 */
const LIVING_CATEGORY = '生活費'
const FIXED_CATEGORY = '固定支出'
const TRANSFER_CATEGORY = '轉帳'
/** 接下來的帳單：往後幾天 */
const UPCOMING_DAYS = 14
/** 帳務面板「最近收支」的筆數 */
const RECENT_TX = 10
/** 給萃取看前幾輪記過的帳、最多幾筆（一次等很久會自動扣很多筆） */
const BOOKED_TURNS = 3
const BOOKED_MAX = 20

const debtOf = (e: GameEvent) => e.payload.debt as Debt

const byDue = (a: Bill, b: Bill) => a.due - b.due || a.id.localeCompare(b.id)

// ---- 給人看的句子（事件摘要與判定事實共用同一句，撤銷時才會連帶從回合紀要移除） ----

/** 那一行寫出實際從哪些帳戶付、入哪個帳戶（拆好幾個的每個都寫） */
const viaText = (ctx: ModuleContext, tx: Transaction, [before, after]: [string, string]) =>
  tx.parts.length ? `${shortText(ctx, tx)}，${tx.short && !tx.parts.some((p) => p.account === tx.short) ? '改' : ''}${before}${tx.parts.map((p) => accountName(ctx, p.account)).join('、')}${after}` : ''
/** 指名的帳戶付不起整筆：「微信錢包不夠」 */
const shortText = (ctx: ModuleContext, tx: Transaction) => (tx.short ? `，${accountName(ctx, tx.short)}不夠` : '')
/** 指名了帳戶、那個帳戶付不起整筆時記在收支上（parts 的金額是負的） */
const shortOf = (ctx: ModuleContext, raw: unknown, amount: number, parts: Transaction['parts']) => {
  const a = findAccount(stateOf(ctx), raw)
  return a && -(parts.find((p) => p.account === a.id)?.amount ?? 0) < amount ? { short: a.id } : {}
}
/** 判定摘要用：拆好幾個帳戶付的寫各扣多少（正文才不會寫錯怎麼付的）；變化面板那一行照舊只列帳戶 */
const itemized = (ctx: ModuleContext, text: string, tx: Transaction) =>
  tx.parts.length > 1
    ? text.replace(viaText(ctx, tx, ['從', '付']), `${shortText(ctx, tx)}，${tx.parts.map((p) => `從${accountName(ctx, p.account)}付 ${money(ctx, Math.abs(p.amount))}`).join('、')}`)
    : text
const spentText = (ctx: ModuleContext, tx: Transaction) => `花了 ${money(ctx, -tx.amount)}${tx.what ? `（${tx.what}）` : ''}${viaText(ctx, tx, ['從', '付'])}`
const earnedText = (ctx: ModuleContext, tx: Transaction) => `收入 ${money(ctx, tx.amount)}${tx.what ? `（${tx.what}）` : ''}${viaText(ctx, tx, ['入', ''])}`
/** 收入那一列：沒說怎麼給的標出來（玩家可以在帳務面板改帳戶） */
const earnedLine = (ctx: ModuleContext, tx: Transaction) => (tx.unsaid ? `${earnedText(ctx, tx)}（正文沒說，可以改）` : earnedText(ctx, tx))
const expenseWhen = (e: Pick<Expense, 'every' | 'dueDay'>) => (e.every === 'month' && e.dueDay !== undefined ? `（${e.dueDay === -1 ? '月底' : `${e.dueDay} 日`}）` : '')
const dueWord = (ctx: ModuleContext, t: number) => formatDay(ctx.world.calendar, t)

/** 借到的錢入哪個帳戶（寫進事實，正文照著寫；帳戶不在了就不寫） */
const intoText = (ctx: ModuleContext, tx: Transaction | undefined) => {
  const id = tx?.parts[0]?.account
  return id ? `（入${accountName(ctx, id)}${tx!.unsaid ? '，正文沒說，可以改' : ''}）` : ''
}

function borrowText(ctx: ModuleContext, name: string, debt: Debt, tx?: Transaction): string {
  const total = debt.amount > debt.principal ? `，要還 ${money(ctx, debt.amount)}` : ''
  return `向${name}借了 ${money(ctx, debt.principal)}${intoText(ctx, tx)}${total}${debt.due !== undefined ? `，說好${formatMemoryDay(ctx.world.calendar, debt.due)}還` : ''}${planSuffix(ctx, debt)}`
}
const planSuffix = (ctx: ModuleContext, debt: Debt) => (debt.plan ? `；${planText(ctx, debt)}` : '')

function reportText(ctx: ModuleContext, r: MonthReport): string {
  return `${r.label}收支：收入 ${money(ctx, sum(r.income))}；支出 ${money(ctx, sum(r.expense))}；結餘 ${money(ctx, r.net)}`
}
const sum = (o: Record<string, number>) => Object.values(o).reduce((n, v) => n + v, 0)

// ---- 參數的整理與檢查（結構） ----

/** charge 的扣款順序：欠款和帳單性質的照 billOrder、罰款照 fineOrder、其他是平常的花費 */
const orderFor = (data: EconomyData, kind: unknown, debt: Debt | undefined) => (debt || kind === 'bill' ? data.billOrder : kind === 'fine' ? data.fineOrder : data.payOrder)
const cashAccount = (st: EconomyState) => st.accounts.find((a) => a.kind === 'cash') ?? st.accounts[0]
/** 收錢沒寫帳戶時入哪裡：故事裡收的入平常花錢先用的那一個（現金要寫明）；系統記的沒指定就是現金 */
const earnAccount = (ctx: ModuleContext, source: string) => (st: EconomyState) => (source === 'system' ? undefined : payableAccounts(st, dataOf(ctx.world).payOrder)[0]) ?? cashAccount(st)

/** AI 填帳戶的來源（介面與系統照舊） */
const AI_SOURCES = ['intent', 'extraction', 'director']
/**
 * 收錢入哪個帳戶。AI 收的：寫「沒說」、漏填、寫了沒有的帳戶都當沒說（入預設帳戶、標出來），錢不因此退掉。
 */
function receiving(ctx: ModuleContext, source: string, raw: unknown, fallback: (st: EconomyState) => Account | undefined): { acc: Arg<Account | undefined>; unsaid: boolean } {
  if (!AI_SOURCES.includes(source)) return { acc: accountArg(ctx, raw, fallback), unsaid: false }
  const st = stateOf(ctx)
  const named = findAccount(st, raw)
  return { acc: { ok: true, value: named ?? fallback(st) }, unsaid: !named }
}

/** 付款的檢查：全部加起來夠不夠（指定的帳戶先扣，不夠的照扣款順序從別的帳戶付）。style diff：只寫還差多少；order 省略是 payOrder */
function payCheck(ctx: ModuleContext, amount: number, raw: unknown, style: 'have' | 'diff' = 'have', order?: AccountKind[]): Arg<{ account?: Account; parts: Transaction['parts'] }> {
  // 沒寫、寫了沒有的帳戶、那個帳戶不夠：照扣款順序從別的帳戶付，付款不因此失敗
  const account = findAccount(stateOf(ctx), raw)
  const plan = planPay(stateOf(ctx), dataOf(ctx.world), amount, account?.id, order)
  if (plan.short > 0) return { ok: false, reason: style === 'diff' ? `錢不夠（還差 ${money(ctx, plan.short)}）` : `錢不夠（全部只有 ${money(ctx, plan.have)}）` }
  return { ok: true, value: { ...(account ? { account } : {}), parts: plan.parts } }
}

/** 對方：認得的人物存成 id，其他存成（截短的）名稱 */
function partyOf(ctx: ModuleContext, raw: unknown): string | undefined {
  const t = str(raw)
  if (!t) return undefined
  const found = ctx.entities.find('npc', t)
  return found.length === 1 ? found[0]!.id : clipText(t, PARTY_MAX)
}

/** 債務：id、債主 id、債主的名字（同一個債主最舊的優先） */
function findDebt(ctx: ModuleContext, ref: unknown): Debt | undefined {
  const t = str(ref)
  if (!t) return undefined
  const debts = stateOf(ctx).debts
  const byId = debts.find((d) => d.id === t)
  if (byId) return byId
  const ids = new Set(ctx.entities.find('npc', t).map((x) => x.id))
  return debts.find((d) => ids.has(d.creditor)) ?? debts.find((d) => d.creditor === t || personName(ctx, d.creditor) === t)
}

function findBill(ctx: ModuleContext, ref: unknown): Bill | undefined {
  const t = str(ref)
  if (!t) return undefined
  const bills = stateOf(ctx).bills
  return bills.find((b) => b.id === t) ?? bills.find((b) => b.name === t) ?? bills.find((b) => b.name.includes(t) || t.includes(b.name))
}

function findExpense(ctx: ModuleContext, ref: unknown): Expense | undefined {
  const t = str(ref)
  if (!t) return undefined
  const list = stateOf(ctx).expenses
  return list.find((e) => e.id === t) ?? list.find((e) => e.name === t) ?? list.find((e) => e.name.includes(t) || t.includes(e.name))
}

/** 類別與檔次：id 或顯示名稱 */
function findTier(ctx: ModuleContext, category: unknown, tier: unknown) {
  const data = dataOf(ctx.world)
  const c = str(category)
  const cat = Object.keys(data.lifestyle).find((k) => k === c || data.lifestyleNames[k] === c)
  if (!cat) return { ok: false as const, reason: '沒有這個生活類別' }
  const t = str(tier)
  const found = data.lifestyle[cat]!.find((x) => x.id === t || x.name === t)
  return found ? { ok: true as const, category: cat, tier: found } : { ok: false as const, reason: '沒有這個檔次' }
}

/** 對方已經答應：正文寫借到的（萃取，ADR 0068），或參數寫了（AI 照正文判斷，引擎不猜） */
const agreedOf = (cmd: Pick<Command, 'source' | 'params'>) => cmd.source === 'extraction' || cmd.params.agreed === true || cmd.params.agreed === 'true'

/**
 * 對方肯不肯借（沒有 relations 模組時一律借到，決定 D8）：好感＋信任 ≥ 門檻＋金額 ÷ 比例。
 * 對方在故事裡已經答應的不判定（使用者決定「答應就借到」，ADR 0067）
 */
function refuses(ctx: ModuleContext, cmd: Pick<Command, 'source' | 'params'>, lenderId: string, amount: number): boolean {
  // 公司、機構、還沒建檔的名稱沒有關係可判定
  if (agreedOf(cmd) || !ctx.has('relations') || !ctx.entities.find('npc', lenderId).length) return false
  const { personalLoan } = dataOf(ctx.world)
  const r = ctx.query<{ affinity?: unknown; trust?: unknown }>('relations.get', lenderId)
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  return n(r?.affinity) + n(r?.trust) < personalLoan.minScore + amount / personalLoan.yuanPerPoint
}

/** 向誰借：人物或名單上沒有的名稱（貸款公司這類，和 owe 一樣）；不能是主角自己 */
function lender(ctx: ModuleContext, raw: unknown): Arg<{ id: string; name: string }> {
  const t = str(raw)
  if (!t) return { ok: false, reason: '要說向誰借' }
  if (ctx.query<boolean>('core.people.isProtagonist', t)) return { ok: false, reason: '不能向自己借錢' }
  const found = ctx.entities.find('npc', t)
  if (found.length === 0) return { ok: true, value: { id: clipText(t, PARTY_MAX), name: clipText(t, PARTY_MAX) } }
  if (found.length > 1) return { ok: false, reason: `有好幾位叫「${echo(t)}」的人，要說清楚是哪一位` }
  return { ok: true, value: { id: found[0]!.id, name: personName(ctx, found[0]!.id) } }
}

/** 說好哪天還：沒寫 → undefined；看不懂 → 錯誤 */
function dueArg(ctx: ModuleContext, raw: unknown): Arg<number | undefined> {
  if (!has(raw)) return { ok: true, value: undefined }
  const day = parseDayRef(ctx.world.calendar, raw, ctx.state.time)
  if (day === undefined || day < 1 || !isGameTime(dayStart(day))) return { ok: false, reason: `看不懂還款日「${echo(raw)}」` }
  return { ok: true, value: dayStart(day) }
}

// ---- 欠款（owe）與同一筆錢只記一次（charge 的 once） ----

/** 和 parseAmount 搭配的欠款句子：「欠〈對方〉 ¥X（為了什麼）」 */
const oweText = (ctx: ModuleContext, debt: Debt) => `欠${personName(ctx, debt.creditor)} ${money(ctx, debt.amount)}${debt.note ? `（${debt.note}）` : ''}`
const oweChangedText = (ctx: ModuleContext, debt: Debt) => `欠${personName(ctx, debt.creditor)}的帳改成 ${money(ctx, debt.amount)}${debt.note ? `（${debt.note}）` : ''}`

/** 欠款的 note 去掉看不懂的還款日那一段，剩下 what */
const whatOf = (note: string | undefined) => (note ?? '').split(DUE_PREFIX)[0]!

/** 同一個對方、同一個 what 的那一筆 */
function sameDebt(ctx: ModuleContext, creditor: string, what: string): Debt | undefined {
  const name = personName(ctx, creditor)
  return stateOf(ctx).debts.find((d) => (d.creditor === creditor || personName(ctx, d.creditor) === name) && whatOf(d.note) === what)
}

/** 分不出是不是又寫了一次的那一筆（照記、留記號）：同一個債主、名目有寫到、金額是總數、還欠或每期 */
function alikeDebt(ctx: ModuleContext, creditor: string, what: string, amount: number): GameEvent | undefined {
  const name = personName(ctx, creditor)
  const d = stateOf(ctx).debts.find((d) => personName(ctx, d.creditor) === name && (within(what, whatOf(d.note)) || shares(what, whatOf(d.note))) && [d.principal, d.amount, d.plan?.per].includes(amount))
  return d && ctx.state.events.filter((e) => (e.type === 'debt_noted' || e.type === 'debt_added') && debtOf(e).id === d.id).at(-1)
}

/** 固定支出的名目寫的是這筆欠款 */
const namesDebt = (ctx: ModuleContext, name: string, d: Pick<Debt, 'creditor' | 'note'>) => within(name, personName(ctx, d.creditor)) || namesSame(ctx, { what: name }, { what: whatOf(d.note) })

/** 正文把分期又寫成固定支出：每期金額相同、名目寫到它 */
const isInstallment = (ctx: ModuleContext, name: string, amount: number) => stateOf(ctx).debts.some((d) => d.plan?.per === amount && namesDebt(ctx, name, d))

/** 反過來：同一批先記成固定支出的那一筆拿掉，免得扣兩次 */
function dropSameExpense(ctx: ModuleContext, per: number, d: Pick<Debt, 'creditor' | 'note'>) {
  for (const e of thisTurn(ctx)) {
    if (e.type !== 'expense_added' || e.source === 'system') continue
    const expense = stateOf(ctx).expenses.find((x) => x.id === (e.payload.expense as Expense).id)
    if (expense?.amount === per && namesDebt(ctx, expense.name, d)) ctx.emit('expense_removed', { expense: structuredClone(expense) })
  }
}

/** 說好哪天還：看得懂的是日期；看不懂的（例：每月 6 號）不拒絕，原字串交給呼叫的人接在 what 後面 */
function oweDue(ctx: ModuleContext, raw: unknown): { due?: number; text?: string } {
  if (!has(raw)) return {}
  const text = str(raw, PARTY_MAX)
  // 「每月」「每週」是週期，不是某一天
  const r = text.includes('每') ? undefined : dueArg(ctx, raw)
  if (r?.ok && r.value !== undefined) return { due: r.value }
  return text ? { text } : {}
}

// 同一筆錢只記一次，一對一：一筆 once 扣款只抵一筆 spend / repay，反過來也一樣。抵過誰都記在事件裡（重播一致）。
// 花錢那一邊金額相同還要看名目與對象：看得出是另一筆的照扣。
// 例外：扣款同時在還欠款（linked）時，萃取常把同一筆寫成扣款、花錢、還錢三種：花錢與還錢各抵一筆

const thisTurn = (ctx: ModuleContext) => ctx.state.events.filter((e) => e.turn === ctx.state.turn)
const PAYMENT_EVENTS = ['money_spent', 'debt_repaid', 'bill_overdue']

/** 這個事件付掉的金額（付不出而記帳單的算帳單金額）；撤銷掉的收支、不記帳的還款是 undefined */
function paidAmount(ctx: ModuleContext, e: GameEvent): number | undefined {
  if (e.type === 'bill_overdue') return (e.payload.bill as Bill).amount
  const tx = e.payload.tx as Transaction | undefined
  return tx && stateOf(ctx).ledger.some((x) => x.id === tx.id) ? -tx.amount : undefined
}

/** 一筆花費或扣款用來認「是不是同一筆」的內容 */
interface Purpose {
  what: string
  party?: string
  category?: string
}
/** contract.signDues 的一筆：還沒簽的邀約簽下去要付的 */
interface SignDue {
  to: string
  parts: { amount: number; what: string }[]
  total?: number
}

/** 日常花費的類別（spend 的 category 說明列的那幾種）；前三種是吃的與交通 */
const EATEN = ['餐飲', '飲食', '交通']
const DAILY_CATEGORIES = [...EATEN, '購物', '娛樂']

const plain = (t: string) => foldText(t).replace(/[\s\p{P}\p{S}]/gu, '')
/** 兩個名目有沒有連著兩個字一樣 */
function shares(a: string, b: string): boolean {
  const x = [...plain(a)]
  const y = plain(b)
  return x.some((ch, i) => i + 1 < x.length && y.includes(ch + x[i + 1]!))
}

/** 整個名目包在另一個裡面（「素描入門」和「素描入門課學費」） */
function within(a: string, b: string): boolean {
  const [x, y] = [plain(a), plain(b)].sort((m, n) => m.length - n.length) as [string, string]
  return x.length >= 2 && y.includes(x)
}
/** 兩邊都寫了付給誰、而且不是同一個 */
function elsewhere(ctx: ModuleContext, spend: Purpose, charge: Purpose): boolean {
  if (!spend.party || !charge.party) return false
  const a = plain(personName(ctx, spend.party))
  const b = plain(personName(ctx, charge.party))
  return !a.includes(b) && !b.includes(a)
}
/** 兩邊都寫了付給誰、而且是同一個 */
const samePerson = (ctx: ModuleContext, spend: Purpose, charge: Purpose) => !!spend.party && !!charge.party && !elsewhere(ctx, spend, charge)
const isDaily = (p: Purpose) => !!p.category && DAILY_CATEGORIES.includes(p.category)

// 認「是不是同一筆」只看結構（同一輪、對象、金額、合計、類別、同一批的指令）和名目有沒有寫到同一個名字，不列字詞表
// （使用者決定 2026-12-24）：看得出是同一件事的才不扣；只有金額相同的照扣，事件上留記號（maybeSame），玩家能單獨撤銷

/** 名目寫到同一個名字：整個包得住，或有連著兩個字一樣又沒有付給別人 */
const namesSame = (ctx: ModuleContext, spend: Purpose, charge: Purpose) => within(spend.what, charge.what) || (shares(spend.what, charge.what) && !elsewhere(ctx, spend, charge))

/**
 * 同一輪的同一個金額：花費和決定扣的錢（簽約、解約、療程、課程、買東西）就是同一筆，不看名目寫什麼、付給誰
 * （使用者決定 2026-12-24）。吃的與交通是另一件（名目整個包得住的除外）。真的剛好兩件同價的，玩家按補記
 */
const sameThisTurn = (spend: Purpose, charge: Purpose) => within(spend.what, charge.what) || !EATEN.includes(spend.category ?? '')

/** 決定扣的錢：系統的扣款（charge、once；含付不出記成的帳單），或扣款抵掉某一筆的記號（matched） */
const decided = (e: GameEvent) => e.payload.matched !== undefined || (PAYMENT_EVENTS.includes(e.type) && (e.payload.once === true || e.payload.charge === true))
/** 哪一個決定扣的：扣款是那個指令接著送的（玩家做的記在 startedBy，正文決定的記在 origin） */
const decisionOf = (e: GameEvent) => e.origin ?? e.startedBy ?? e.causedBy ?? e.id
/** 玩家打字說的、正文寫的花費（不是系統扣的、App 與按鈕付的） */
const storySpend = (e: GameEvent) => e.type === 'money_spent' && (e.source === 'intent' || e.source === 'extraction') && e.payload.charge !== true && e.payload.once !== true

/** 這一輪意圖解析與萃取送來的指令 */
const sentThisTurn = (ctx: ModuleContext) => thisTurn(ctx).flatMap((e) => (e.type === 'intent_parsed' || e.type === 'extraction_parsed' ? (e.payload.commands as Command[]) : []))

/** 事件付的是什麼（money_spent、debt_repaid 看收支；bill_overdue 看帳單；抵掉的記號看記下的扣款內容） */
function purposeOf(e: GameEvent): Purpose {
  if (e.payload.matched !== undefined) return { what: str(e.payload.what), party: str(e.payload.party) || undefined }
  if (e.type === 'story_unpaid') return { what: str(e.payload.what) }
  if (e.type === 'bill_overdue') return { what: (e.payload.bill as Bill).name, party: str(e.payload.party) || undefined }
  const tx = txOf(e)
  return { what: tx.what, party: tx.party, category: tx.category }
}

/** 還給別的債主的錢，和這筆欠款無關（同一個債主的算同一筆：萃取常常只寫名字） */
const otherCreditor = (e: GameEvent, debt: Debt | undefined) => !!debt && e.type === 'debt_repaid' && debtOf(e).creditor !== debt.creditor

/** 這一輪 spend / repay 付過、還沒抵過的同金額的那些（給了扣款內容時只留同一筆的；名目對得上的排前面） */
function unmatched(ctx: ModuleContext, amount: number, debt: Debt | undefined, charge?: Purpose): GameEvent[] {
  const events = thisTurn(ctx)
  const used = new Set(events.map((e) => e.payload.matched))
  const found = events.filter(
    (e) =>
      (e.type === 'money_spent' || e.type === 'debt_repaid') &&
      e.payload.once !== true &&
      e.payload.charge !== true &&
      !otherCreditor(e, debt) &&
      paidAmount(ctx, e) === amount &&
      !used.has(txOf(e).id) &&
      // 玩家退掉的那一筆不能拿來抵之後的扣款
      !refundedPay(ctx, e) &&
      (!charge || e.type !== 'money_spent' || sameThisTurn(purposeOf(e), charge)),
  )
  if (!charge) return found
  return [...found.filter((e) => shares(purposeOf(e).what, charge.what)), ...found.filter((e) => !shares(purposeOf(e).what, charge.what))]
}

const duplicate = (ctx: ModuleContext, amount: number) => `這一筆已經記過了（${money(ctx, amount)}）`
const taken = (ctx: ModuleContext, amount: number) => `這一期已經自動扣過了（${money(ctx, amount)}）`
/** 看起來記過了而拒絕的，帶 same：玩家可以補記（ADR 0068）。補記（Command.again）時不再比，不然永遠記不成 */
const repeated = (reason: string, data?: Record<string, unknown>): ValidationResult => ({ ok: false, severity: 'reject', reason, data: { ...data, same: true } })
const ALREADY = 'already_charged'
/** 拒絕事件帶代號、金額與抵掉的是哪一筆扣款：下一筆就不能再抵同一筆 */
const alreadyRecorded = (ctx: ModuleContext, amount: number, charges: string[]): ValidationResult => repeated(duplicate(ctx, amount), { code: ALREADY, amount, charges })
/** 同一輪剛記過、之前幾輪就記過：和 kernel 比標題時用的字一樣 */
const SAME_NOW = '看起來和剛才那筆相同，沒有再記'
const SAME_BEFORE = '看起來是之前就記過的那一筆，沒有再記'

/** 同一輪系統替同一個對象扣了好幾筆（押金與預付）的那幾組，付的人常常只寫一個合計 */
function chargedTogether(ctx: ModuleContext): { turn: number; party: string; sum: number; ids: string[] }[] {
  const groups = new Map<string, { turn: number; party: string; sum: number; ids: string[] }>()
  for (const e of ctx.state.events) {
    if (e.type !== 'money_spent' || e.payload.charge !== true || e.turn < ctx.state.turn - BOOKED_TURNS) continue
    const amount = paidAmount(ctx, e)
    const party = txOf(e).party
    if (amount === undefined || !party) continue
    const key = `${e.turn}|${party}`
    const g = groups.get(key) ?? { turn: e.turn, party, sum: 0, ids: [] }
    groups.set(key, { ...g, sum: g.sum + amount, ids: [...g.ids, e.id] })
  }
  return [...groups.values()].filter((g) => g.ids.length > 1)
}

/** 這個合計可能是那一組扣款嗎：金額一樣、對象沒寫或同一個、不是日常花費 */
const maybeGroup = (ctx: ModuleContext, spend: Purpose, amount: number, g: { party: string; sum: number }) => g.sum === amount && !isDaily(spend) && !elsewhere(ctx, spend, { what: '', party: g.party })
/** 看得出是那一組的合計：再加上付給同一個人，或名目對得上其中一筆 */
const paysGroup = (ctx: ModuleContext, spend: Purpose, amount: number, g: { party: string; sum: number; ids: string[] }) =>
  maybeGroup(ctx, spend, amount, g) && (samePerson(ctx, spend, { what: '', party: g.party }) || ctx.state.events.some((e) => g.ids.includes(e.id) && namesSame(ctx, spend, purposeOf(e))))

/**
 * 反方向：扣款先到（或已經抵掉另一種）時，這次的 spend / repay 是不是同一筆錢。回傳抵掉的扣款事件 id。
 * 一筆扣款抵一筆；還欠款的扣款（linked）另外讓花錢與還錢各抵一筆。一個決定扣好幾筆（押金加預付）的，寫合計也算。
 * loose：寬的比法（金額相同、沒有寫成別人就算），回傳的是「可能是同一筆」的那一個（留記號用）
 */
function alreadyCharged(ctx: ModuleContext, kind: 'spend' | 'repay', amount: number, debt?: Debt, spend?: Purpose, loose = false): string[] | null {
  const events = thisTurn(ctx)
  const charges = events.filter(
    (e) =>
      decided(e) &&
      !otherCreditor(e, debt) &&
      // 還錢沒有給名目：扣掉的不是欠款（學費、療程費）時，只有金額相同不算同一筆
      (spend ? (loose ? !elsewhere(ctx, spend, purposeOf(e)) : sameThisTurn(spend, purposeOf(e))) : loose || e.type !== 'money_spent'),
  )
  const sum = (e: GameEvent) => (e.payload.matched !== undefined ? Number(e.payload.amount) : paidAmount(ctx, e)!)
  const free = charges.filter((e) => {
    // 這筆扣款抵過哪幾種：記號本身（不記帳的 debt_repaid 抵的是 spend），加上之後拒絕掉的
    const used = [
      ...(e.payload.matched !== undefined ? [e.type === 'debt_repaid' ? 'spend' : e.payload.kind] : []),
      ...events.filter((x) => x.type === 'command_rejected' && x.payload.code === ALREADY && (x.payload.charges as string[]).includes(e.id)).map((x) => x.payload.type),
    ]
    const linked = e.type === 'debt_repaid' || e.payload.linked === true
    return !used.length || (linked && !used.includes(kind))
  })
  const one = free.filter((e) => sum(e) === amount)
  if (one.length) return [((spend ? one.find((e) => shares(spend.what, purposeOf(e).what)) : undefined) ?? one[0]!).id]
  if (!spend) return null
  // 同一個決定扣的那幾筆的合計
  const groups = new Map<string, GameEvent[]>()
  for (const e of free) if (e.payload.matched === undefined) groups.set(decisionOf(e), [...(groups.get(decisionOf(e)) ?? []), e])
  const whole = [...groups.values()].find((g) => g.length > 1 && g.reduce((n, e) => n + sum(e), 0) === amount)
  return whole ? whole.map((e) => e.id) : null
}

/**
 * 先花、後扣的合計（押金與預付寫成一筆先付了）：同一個決定扣的幾筆加起來等於那一筆時，那一筆退回。
 * 單獨一筆扣款的在扣之前就抵掉了（unmatched），不會走到這裡
 */
function absorbTotal(ctx: ModuleContext, out: Resolution) {
  const events = thisTurn(ctx)
  const last = events.filter((e) => decided(e) && e.payload.matched === undefined).at(-1)
  if (!last) return
  const group = events.filter((e) => decisionOf(e) === decisionOf(last) && decided(e) && e.payload.matched === undefined)
  if (group.length < 2) return
  const total = group.reduce((n, e) => n + (paidAmount(ctx, e) ?? 0), 0)
  const claimed = new Set(events.map((e) => e.payload.matched))
  const spent = events.find((e) => storySpend(e) && !refundedPay(ctx, e) && e.seq < group[0]!.seq && paidAmount(ctx, e) === total && !claimed.has(txOf(e).id) && sameThisTurn(purposeOf(e), { what: '' }))
  if (!spent) return
  const tx = txOf(spent)
  const said = itemized(ctx, spentText(ctx, tx), tx)
  out.facts = out.facts.filter((f) => f !== said)
  ctx.emit('transaction_reverted', { tx, why: `${tx.what || '花費'} ${money(ctx, total)} 就是這次扣的那幾筆，只扣一次` })
}

// ---- 大額支出是主角的重大決定（01 章 §3.6；正文寫的照付，ADR 0068） ----

/** spend 的重大決定草稿（01 章 §3.6、決定 D7）；不到門檻是 null */
function spendDraft(ctx: ModuleContext, p: Record<string, unknown>) {
  const amount = parseAmount(p.amount)
  const major = dataOf(ctx.world).majorAmount
  if (amount === undefined || major === null || amount < major) return null
  const what = str(p.what, WHAT_MAX)
  const title = what ? `花 ${money(ctx, amount)}：${what}` : `花 ${money(ctx, amount)}`
  return { title, summary: title, consequences: [`手上的錢少 ${money(ctx, amount)}`] }
}

/** repay 的重大決定草稿 */
function repayDraft(ctx: ModuleContext, p: Record<string, unknown>) {
  const debt = findDebt(ctx, p.debt)
  const major = dataOf(ctx.world).majorAmount
  if (!debt || major === null) return null
  const amount = Math.min(has(p.amount) ? (parseAmount(p.amount) ?? 0) : debt.amount, debt.amount)
  if (amount < major) return null
  const name = personName(ctx, debt.creditor)
  return { title: `還${name} ${money(ctx, amount)}`, summary: `還${name} ${money(ctx, amount)}`, consequences: [`手上的錢少 ${money(ctx, amount)}`] }
}

// ---- 舊存檔的付款卡（story_pay；ADR 0063）：新的不再出卡 ----

const NOT_PAID = { declined: '主角這一輪決定不付', expired: '付款卡沒有回答', short: '錢不夠，沒有付成' }

/** 這一輪確認卡付掉的那一筆（玩家按了「付」） */
const cardPaid = (ctx: ModuleContext, amount: number, same: (e: GameEvent) => boolean) =>
  thisTurn(ctx).some((e) => (e.type === 'money_spent' || e.type === 'debt_repaid') && e.payload.story === true && paidAmount(ctx, e) === amount && same(e))

/** 正文又寫了這一輪付款卡處理完的、或沒有付成的那一筆（金額與名目對得上）：回傳拒絕的結果。玩家說不付、沒回答的不能補記 */
function settledByCard(ctx: ModuleContext, amount: number, purpose: Purpose): ValidationResult | null {
  const unpaid = thisTurn(ctx).find((e) => e.type === 'story_unpaid' && e.payload.amount === amount && namesSame(ctx, purpose, purposeOf(e)))
  if (unpaid) {
    const why = unpaid.payload.why as keyof typeof NOT_PAID
    return why === 'short' ? repeated(NOT_PAID.short) : reject(NOT_PAID[why])
  }
  return cardPaid(ctx, amount, (e) => namesSame(ctx, purpose, purposeOf(e))) ? repeated(duplicate(ctx, amount)) : null
}

/** 付掉錢的事件（含系統扣的固定支出、玩家繳的帳單） */
const PAID_FOR = new Set(['money_spent', 'debt_repaid', 'bill_paid', 'bill_charged'])

/**
 * 正文寫的這筆花費是不是已經付過（ADR 0068）：金額相同、名目看得出是同一件事，而且是這一輪玩家自己付的，
 * 或大額的、這一輪或前幾輪付的。小額跨輪不比（每天買同樣的早飯）。這一輪系統扣的歸 alreadyCharged（一筆扣款抵一筆）。
 * 系統同一輪替同一個對象扣好幾筆的（押金與預付），之後寫一個合計、付給同一個人也算。
 * loose：寬的比法（金額相同、沒有寫成別人就算；小額跨輪只認付給同一個人的），回傳的是「可能是同一筆」的那一個（留記號用）
 */
function paidHit(ctx: ModuleContext, amount: number, purpose: Purpose, loose = false): GameEvent | undefined {
  const { turn, events } = ctx.state
  const major = dataOf(ctx.world).majorAmount
  const big = major !== null && amount >= major
  const hit = events.find((e) => {
    if (e.turn < turn - BOOKED_TURNS || !PAID_FOR.has(e.type) || paidAmount(ctx, e) !== amount) return false
    const byPlayer = e.source === 'intent' || e.source === 'ui'
    const once = e.payload.once === true
    const charged = once || e.payload.charge === true
    const other = purposeOf(e)
    // 玩家這一輪打字付的大額，正文又寫同一個金額：同一筆，不看名目（吃的與交通除外）
    const typed = e.source === 'intent' && big && !charged && sameThisTurn(purpose, { what: '' }) && sameThisTurn(other, { what: '' })
    if (e.turn === turn) return (byPlayer || (big && !charged)) && (loose ? !elsewhere(ctx, purpose, other) : typed || namesSame(ctx, purpose, other))
    if (!big && !once) return loose && !isDaily(purpose) && samePerson(ctx, purpose, other)
    return loose ? !elsewhere(ctx, purpose, other) : namesSame(ctx, purpose, other)
  })
  if (hit || !big) return hit
  const together = chargedTogether(ctx).find((g) => (loose ? maybeGroup : paysGroup)(ctx, purpose, amount, g))
  return together ? events.find((e) => e.id === together.ids[0]) : undefined
}

function paidBefore(ctx: ModuleContext, amount: number, purpose: Purpose): ValidationResult | null {
  const hit = paidHit(ctx, amount, purpose)
  return hit ? repeated(hit.turn === ctx.state.turn ? SAME_NOW : SAME_BEFORE) : null
}

/**
 * 前幾輪（thisTurn：含這一輪）的一般花費裡，金額相同、還沒抵掉別的扣款、不是日常花費、也沒有寫成付給別人的
 */
function spentAlike(ctx: ModuleContext, amount: number, charge: Purpose, thisTurnToo = false): GameEvent[] {
  const { turn, events } = ctx.state
  const claimed = new Set(events.flatMap((e) => (e.payload.matched !== undefined ? [e.payload.matched] : [])))
  return events.filter((e) => {
    if (e.type !== 'money_spent' || (e.turn >= turn && !thisTurnToo) || e.turn < turn - BOOKED_TURNS) return false
    if (e.payload.charge === true || e.payload.once === true || paidAmount(ctx, e) !== amount || claimed.has(txOf(e).id)) return false
    const spend = purposeOf(e)
    return !isDaily(spend) && (within(spend.what, charge.what) || !elsewhere(ctx, spend, charge))
  })
}

/**
 * 查詢 paidAlready：課程、療程要扣學費、手術費之前問「前幾輪的花費裡是不是已經付過了」。
 * 名目寫到課名、療程名才算；只有金額相同的照扣、留記號
 */
function paidAlready(ctx: ModuleContext, amount: number, charge: Purpose): boolean {
  return spentAlike(ctx, amount, charge).some((e) => namesSame(ctx, purposeOf(e), charge))
}

// ---- 可能是同一筆的記號（照扣；玩家能單獨撤銷那一筆） ----

/** maybeSame：之前那一筆（或那張卡）的事件 id；maybeSameWas：給人看的一句（「第 3 輪的「晚餐 ¥45」」） */
type Mark = { maybeSame?: string; maybeSameWas?: string }

const markOf = (ctx: ModuleContext, e: GameEvent, amount: number): Mark => ({
  maybeSame: e.id,
  maybeSameWas: `${e.turn === ctx.state.turn ? '這一輪' : `第 ${e.turn} 輪`}的「${purposeOf(e).what || '花費'} ${money(ctx, amount)}」`,
})

/** 玩家退掉的那一筆不再拿來提醒「可能是同一筆」 */
const refundedPay = (ctx: ModuleContext, e: GameEvent) => !!e.payload.tx && stateOf(ctx).ledger.some((t) => t.id === txOf(e).id && t.refunded)

/** 正文寫的 spend、repay 照扣時：先看還沒決定的卡，再看扣過的 */
function markSpend(ctx: ModuleContext, amount: number, purpose: Purpose): Mark {
  // 吃的與交通不和卡上的事比
  const held = EATEN.includes(purpose.category ?? '') ? undefined : heldAlike(ctx, amount, purpose).find((h) => h.event)
  if (held) return { maybeSame: held.event!, maybeSameWas: `${held.refused ? '你剛說不要的' : '還在等你回答的'}「${held.what || '那件事'} ${money(ctx, amount)}」` }
  const id = alreadyCharged(ctx, 'spend', amount, undefined, purpose, true)?.[0]
  const e = (id ? ctx.state.events.find((x) => x.id === id) : undefined) ?? paidHit(ctx, amount, purpose, true)
  return e && !refundedPay(ctx, e) ? markOf(ctx, e, amount) : {}
}

/** 模組扣的（charge）：前幾輪或這一輪的一般花費可能已經付過。分好幾筆扣的（押金與預付），用這一輪同一個對象的合計再比一次 */
function markCharge(ctx: ModuleContext, amount: number, purpose: Purpose): Mark {
  const together = thisTurn(ctx).reduce(
    (n, e) => (purpose.party && e.type === 'money_spent' && e.payload.charge === true && txOf(e).party === purpose.party ? n + (paidAmount(ctx, e) ?? 0) : n),
    amount,
  )
  for (const sum of [amount, together]) {
    const e = spentAlike(ctx, sum, purpose, true).find((x) => !refundedPay(ctx, x))
    if (e) return markOf(ctx, e, sum)
  }
  return {}
}

// ---- 還沒決定、剛說不要的事會扣的錢 ----

/**
 * 貢獻點 heldMoney：(ctx, cards) → HeldMoney[]。cards 是還在等回答的確認卡與這一輪按了不要的卡；
 * 模組回報自己的卡（以及玩家打字拒絕的事）做了會扣多少、付給誰。正文換個說法花掉同樣的錢，先不扣
 */
export interface HeldMoney {
  /** 簽約分好幾筆扣的，連合計一起列 */
  amounts: number[]
  /** 分好幾筆扣的：全部的合計 */
  total?: number
  to?: string
  /** 卡上那件事的名目（合約名、療程名、物品名） */
  what?: string
  /** 卡上會扣的那幾筆叫什麼（押金、違約金） */
  parts?: string[]
  /** 卡的事件（確認卡、拒絕的那一個） */
  event?: string
  /** 卡上沒有講價錢：名目寫得出 what 的花費，不管多少錢都算 */
  anyAmount?: boolean
  refused: boolean
}
export interface HeldCard {
  command: Command
  refused: boolean
  event?: string
}

function heldMoney(ctx: ModuleContext): HeldMoney[] {
  const asked = (id: string) => askedEvent(ctx, (r) => r.id === id)?.id
  const cards: HeldCard[] = [
    ...ctx.state.pending.map((p) => ({ command: p.command, refused: false, event: asked(p.id) })),
    ...thisTurn(ctx).flatMap((e) => (e.type === 'declined' ? [{ command: e.payload.command as Command, refused: true, event: e.id }] : [])),
  ]
  const own = cards.flatMap(({ command: { type, params: p }, refused, event }): HeldMoney[] => {
    if (type !== 'spend' && type !== 'story_pay' && type !== 'repay') return []
    const debt = type === 'repay' || p.kind === 'repay' ? findDebt(ctx, p.debt) : undefined
    const amount = has(p.amount) ? parseAmount(p.amount) : debt?.amount
    const to = debt?.creditor ?? (type === 'repay' ? str(p.debt, PARTY_MAX) : partyOf(ctx, p.to))
    const what = debt ? `還${personName(ctx, debt.creditor)}` : str(p.what, WHAT_MAX)
    return amount === undefined ? [] : [{ amounts: [amount], refused, event, ...(to ? { to } : {}), ...(what ? { what } : {}) }]
  })
  const others = ctx.gather<unknown>('heldMoney', cards).flatMap((c) => (Array.isArray(c.value) ? (c.value as HeldMoney[]) : []))
  return [...own, ...others].filter((h) => Array.isArray(h?.amounts))
}

/** 金額（一筆或合計）一樣、對象沒有寫成別人的那幾件（卡上沒講價錢的看名目） */
const heldAlike = (ctx: ModuleContext, amount: number, purpose: Purpose) =>
  heldMoney(ctx).filter(
    (h) =>
      (h.amounts.includes(amount) || (h.anyAmount && !!h.what && plain(purpose.what).includes(plain(h.what)))) && !elsewhere(ctx, purpose, { what: '', party: h.to }),
  )

/**
 * 看得出是卡上那件事的錢：名目寫到卡上的名字、這一批記下同樣價錢的那件物品就是卡上那一樣，
 * 或寫明付給同一個人、金額是分幾筆扣的合計
 */
function sameCard(ctx: ModuleContext, spend: Purpose, amount: number, held: HeldMoney): boolean {
  const named = (text: string) => [held.what ?? '', ...(held.parts ?? [])].some((name) => within(text, name) || shares(text, name))
  if (named(spend.what)) return true
  if (held.total === amount && samePerson(ctx, spend, { what: '', party: held.to }) && !isDaily(spend)) return true
  return sentThisTurn(ctx).some(({ type, params: p }) => type === 'create_item' && parseAmount(p.bought) === amount && named(str(p.name)))
}

/** 正文寫的花費就是一件主角還沒答應、或剛說不要的事的錢：不扣、玩家可以補記。只有金額相同的照扣（markSpend） */
function heldFor(ctx: ModuleContext, amount: number, purpose: Purpose): ValidationResult | null {
  const hit = heldAlike(ctx, amount, purpose).find((h) => sameCard(ctx, purpose, amount, h))
  return hit ? repeated(hit.refused ? '你這一輪說了不要的那件事，沒扣' : '還在等你回答的那件事，先沒扣') : null
}

/** 「沒有扣、沒有記」的那一行寫出是哪一筆、多少錢：玩家才看得出要不要補記 */
function named(ctx: ModuleContext, cmd: Command, name: string, amount: number, r: ValidationResult): ValidationResult {
  if (r.ok || !r.data?.same) return r
  const sum = money(ctx, amount)
  // 核心只替萃取的指令留著補記用的內容；玩家打字付的也要能補記，這裡自己附上（照萃取的記）
  const command = cmd.source === 'intent' ? { command: { ...structuredClone(cmd), source: 'extraction' } } : {}
  return { ...r, reason: `${name} ${sum}：${r.reason.replace(`（${sum}）`, '')}`, data: { ...r.data, ...command } }
}

/** story_pay 的內容，認「是不是同一筆」用 */
const storyPurpose = (ctx: ModuleContext, p: Record<string, unknown>): Purpose => ({ what: str(p.what, WHAT_MAX), party: partyOf(ctx, p.to), category: str(p.category, CATEGORY_MAX) })

/**
 * 出卡之後，同一筆錢已經從別的路付掉了（玩家自己打字付的、療程或課程扣的）：卡不再扣，東西也不收回。
 * asked 是問這一張卡的 confirmation_requested
 */
function paidSince(ctx: ModuleContext, asked: GameEvent | undefined, p: Record<string, unknown>): boolean {
  if (!asked) return false
  const amount = parseAmount(p.amount)
  return ctx.state.events.some(
    (e) =>
      e.seq > asked.seq &&
      e.payload.story !== true &&
      (e.payload.once === true || e.source === 'intent' || e.source === 'ui') &&
      (p.kind === 'repay'
        ? e.type === 'debt_repaid' && debtOf(e).id === p.debt && e.payload.amount === amount
        : e.type === 'money_spent' && paidAmount(ctx, e) === amount && namesSame(ctx, purposeOf(e), storyPurpose(ctx, p))),
  )
}

/** 找問某一張卡的那個事件 */
const askedEvent = (ctx: ModuleContext, match: (r: ConfirmationRequest) => boolean) =>
  ctx.state.events.find((e) => e.type === 'confirmation_requested' && match(e.payload.request as ConfirmationRequest))

/** 記一筆花費（spend 與確認過的 story_pay 共用）；parts 已經檢查過付得起 */
function paySpend(ctx: ModuleContext, p: Record<string, unknown>, parts: Transaction['parts'], out: Resolution, story = false, mark: Mark = {}) {
  const party = partyOf(ctx, p.to)
  const amount = parseAmount(p.amount)!
  const tx = newTx(ctx, { amount: -amount, category: str(p.category, CATEGORY_MAX) || '其他', what: str(p.what, WHAT_MAX), ...(party ? { party } : {}), parts, ...shortOf(ctx, p.account, amount, parts) })
  ctx.emit('money_spent', { tx, ...(story ? { story: true } : {}), ...mark })
  out.facts.push(itemized(ctx, spentText(ctx, tx), tx))
}

/** 記一筆還款（repay 與確認過的 story_pay 共用） */
function payDebt(ctx: ModuleContext, debt: Debt, amount: number, parts: Transaction['parts'], out: Resolution, asked: unknown, story = false, mark: Mark = {}) {
  const name = personName(ctx, debt.creditor)
  const tx = newTx(ctx, { amount: -amount, category: '還款', what: `還${name}`, party: debt.creditor, parts, ...shortOf(ctx, asked, amount, parts) })
  const e = ctx.emit('debt_repaid', { debtId: debt.id, amount, tx, cleared: amount >= debt.amount, debt: structuredClone(debt), name, ...(story ? { story: true } : {}), ...mark, ...billsBefore(ctx, debt.id) })
  if (e.summary) out.facts.push(itemized(ctx, e.summary, tx))
  if (debt.plan) syncPlans(ctx)
}

const itemNames = (p: Record<string, unknown>) => (Array.isArray(p.items) ? p.items.map(String) : [])

/**
 * story_pay 沒付成（玩家拒絕、沒有回答、按了付但錢不夠）：別的模組照這個事件收回卡上列的東西。
 * 列的東西已經被玩家送掉、丟掉、賣掉或用掉的，照價扣款（錢不夠記成逾期帳單）。回傳 true＝記成沒有付
 */
function unpaid(ctx: ModuleContext, p: Record<string, unknown>, why: keyof typeof NOT_PAID, out: Resolution): boolean {
  const items = itemNames(p)
  const amount = parseAmount(p.amount)!
  const what = str(p.what, WHAT_MAX)
  if (items.length && ctx.query<boolean>('inventory.disposed', p.turn, items)) {
    ctx.dispatch('charge', { amount, what: what || items.join('、'), category: str(p.category, CATEGORY_MAX) || '購物', ...(p.account ? { account: p.account } : {}) })
    out.facts.push(`${items.join('、')}已經脫手，照價扣款`)
    return false
  }
  ctx.emit('story_unpaid', { turn: p.turn, kind: p.kind, what, amount, why, items, ...(p.debt ? { debt: p.debt } : {}) })
  return true
}

/** 正文寫的大額支出、還款，全部帳戶加起來都不夠（ADR 0068）：錢不扣、這一批買的東西收回 */
function shortNow(ctx: ModuleContext, cmd: Command, p: Record<string, unknown>, out: Resolution): void {
  const what = str(p.what, WHAT_MAX)
  const items = p.kind === 'spend' ? (ctx.query<string[]>('inventory.boughtFor', { id: cmd.id, what, amount: parseAmount(p.amount) }) ?? []) : []
  if (unpaid(ctx, { ...p, turn: ctx.state.turn, items }, 'short', out)) out.facts.push(`錢不夠，${what || '這筆'}沒有付成`)
}

/** 正文要知道這一輪哪些錢沒有付、哪些東西不在主角手上（上一段正文可能寫她已經買下了） */
function unpaidLines(ctx: ModuleContext): string | null {
  const lines = thisTurn(ctx).flatMap((e) => {
    if (e.type !== 'story_unpaid') return []
    const p = e.payload
    const items = itemNames(p)
    const paying = p.kind === 'repay' ? `還${personName(ctx, findDebt(ctx, p.debt)?.creditor ?? '')}的` : str(p.what) ? `「${str(p.what)}」的` : ''
    const after = p.kind === 'repay' ? '，欠款照舊' : items.length ? `，${items.join('、')}不在主角手上` : ''
    return [`- ${paying} ${money(ctx, Number(p.amount))} 沒有付（${NOT_PAID[p.why as keyof typeof NOT_PAID]}）${after}。`]
  })
  return lines.length ? `這一輪沒有付成的款（照這樣寫，不要寫成付了、買到了或拿著）：\n${lines.join('\n')}` : null
}

/**
 * 白箱量過的句子，改字要重量。兩種情形要分開：昨天買過同樣的早飯、今天又買（要記）；上一輪已經記了，這一輪才寫到掃碼、或把它吃掉用掉（不要再記）。
 * 只寫「再提到同一筆不要再記」時，前一種會漏記
 */
const BOOKED_NOTE =
  '這些是之前幾輪的，不含這一輪，已經記好了。看這一輪的正文有沒有重新買一次、重新收一次（又挑、又點、又拿到東西，又有人給錢）：有，就是新的一筆，照記，東西和金額和上面一樣也要記（例：每天買同樣的早飯）。只是上面那一筆的後續（東西上一輪就拿到了、這一輪才寫掃碼，付款的提示音，把買好的東西拿回家，吃掉、用掉之前買的東西，把收下的錢放進包裡），不要再記。'

const bookedText = (ctx: ModuleContext, tx: Transaction) =>
  tx.amount < 0 ? spentText(ctx, tx) : tx.amount > 0 ? earnedText(ctx, tx) : `轉帳 ${money(ctx, tx.parts.reduce((n, p) => n + Math.max(0, p.amount), 0))}（${tx.what}）`

/**
 * 給萃取看的：前三輪記過的帳，同一筆錢才不會隔一輪又記一次。這一輪的不列：玩家自己付的在判定摘要裡，再記一次時舊的已經退掉。
 * 生活費不列：看到「已經記過伙食」，正文寫的午飯會被當成同一筆
 */
function bookedLines(ctx: ModuleContext): string | null {
  const { turn, events } = ctx.state
  const recent = new Set(events.flatMap((e) => (e.turn < turn && e.turn >= turn - BOOKED_TURNS && e.payload.tx ? [txOf(e).id] : [])))
  const lines = new Map<string, string[]>()
  for (const tx of stateOf(ctx).ledger.filter((t) => recent.has(t.id) && t.category !== LIVING_CATEGORY).slice(-BOOKED_MAX)) {
    const at = formatWorldTime(ctx.world.calendar, tx.at)
    lines.set(at, [...(lines.get(at) ?? []), bookedText(ctx, tx)])
  }
  return lines.size ? `${[...lines].map(([at, texts]) => `- ${at}：${texts.join('；')}`).join('\n')}\n${BOOKED_NOTE}` : null
}

// ---- 收入只記一次（earn；工單 M10-intimacy §5.1） ----

/** 算收入的事件：system 來源的就是引擎記的（上班、直播、發薪、固定收入、別的模組的結算） */
const INCOME_EVENTS = ['money_earned', 'income_paid', 'wage_paid']
const EARNED = 'already_earned'
const OWED = 'already_borrowed'

// 借到手的錢（borrow）萃取常寫成收入或欠款（AI-111 的保險），比法和收入只記一次一樣：同金額、一筆抵一筆。
// 貸款公司和經辦人的名字對不起來，所以兩邊都是認得的人物而且不是同一個，才算兩件

/** 這一輪借到、還沒被抵過（code 是哪一種抵法）的那幾筆收支 */
function borrowedNow(ctx: ModuleContext, code: string, party: string | undefined): Transaction[] {
  const events = thisTurn(ctx)
  const used = new Set(events.flatMap((e) => (e.type === 'command_rejected' && e.payload.code === code ? (e.payload.used as string[]) : [])))
  const live = new Set(stateOf(ctx).ledger.map((t) => t.id))
  const known = (id: string) => !!ctx.state.npcs[id] || !!ctx.world.characters[id]
  const another = (t: Transaction) => !!party && !!t.party && known(party) && known(t.party) && party !== t.party
  return events.flatMap((e) => (e.type === 'debt_added' && live.has(txOf(e).id) && !used.has(txOf(e).id) && !another(txOf(e)) ? [txOf(e)] : []))
}

/** 仍在帳本裡的收入（撤銷掉的不算） */
function liveIncome(ctx: ModuleContext, events: GameEvent[]): Transaction[] {
  const live = new Set(stateOf(ctx).ledger.map((t) => t.id))
  return events.flatMap((e) => (INCOME_EVENTS.includes(e.type) && live.has(txOf(e).id) ? [txOf(e)] : []))
}

/**
 * 貢獻點 settledThisTurn：引擎這一輪已經替這個人付的錢記好帳了（或要由引擎記），他付的不記（看人，不看金額）。
 * reason（選填）：那一筆貢獻自己的理由，取代「已經一起記了」。回傳那個人的 id 與理由；'other' 是寫明由別人付的（照記，不再比金額）；null 是從人看不出來
 */
function settledPayer(ctx: ModuleContext, from: string, what: string): { id: string; reason?: string } | 'other' | null {
  const entries = ctx.gather<{ from?: unknown; reason?: unknown }>('settledThisTurn').flatMap((c) =>
    Array.isArray(c.value.from) ? c.value.from.map((x) => ({ id: String(x), reason: c.value.reason })) : [],
  )
  const ids = entries.map((e) => e.id)
  if (!ids.length) return null
  const names = (id: string) => ctx.query<string[]>('core.people.names', id) ?? []
  const found = from ? ctx.entities.find('npc', from) : []
  const id = ids.find((x) => (from ? x === from || names(x).includes(from) || found.some((f) => f.id === x) : names(x).some((n) => n && what.includes(n))))
  if (id !== undefined) {
    const reason = entries.find((e) => e.id === id)!.reason
    return { id, ...(typeof reason === 'string' && reason ? { reason } : {}) }
  }
  return from ? 'other' : null
}

/**
 * 萃取又寫了一次引擎記過的收入：金額等於這一輪某一筆、或那幾筆的合計（兩邊都寫了是誰付的而且不同人就不算）。
 * 玩家的話記的（意圖解析的 earn）只一筆抵一筆，不併合計（AI-110）。抵掉的記在被拒絕的事件上，下一筆不能再抵同一筆。回傳抵掉的收支 id
 */
function alreadyEarned(ctx: ModuleContext, amount: number, party: string | undefined): string[] | null {
  const events = thisTurn(ctx)
  const used = new Set(events.flatMap((e) => (e.type === 'command_rejected' && e.payload.code === EARNED ? (e.payload.used as string[]) : [])))
  const free = (from: GameEvent[]) => liveIncome(ctx, from).filter((t) => !used.has(t.id) && !(party && t.party && party !== t.party))
  const system = free(events.filter((e) => e.source === 'system'))
  const said = free(events.filter((e) => e.source === 'intent' && e.type === 'money_earned'))
  const one = [...system, ...said, ...borrowedNow(ctx, EARNED, party)].find((t) => t.amount === amount)
  if (one) return [one.id]
  return system.length > 1 && system.reduce((n, t) => n + t.amount, 0) === amount ? system.map((t) => t.id) : null
}

/** earn 的重複檢查：不用記時回傳拒絕的結果 */
function earnedBefore(ctx: ModuleContext, cmd: Pick<Command, 'source' | 'params' | 'again'>, amount: number): ValidationResult | null {
  if (cmd.again || (cmd.source !== 'extraction' && cmd.source !== 'intent')) return null
  const from = str(cmd.params.from)
  const payer = settledPayer(ctx, from, str(cmd.params.what))
  if (payer === 'other') return null
  if (payer) return repeated(`${payer.reason ?? `${personName(ctx, payer.id)}這一輪付的錢已經一起記了`}，${money(ctx, amount)} 沒有另外記`)
  if (cmd.source !== 'extraction') return null
  const used = alreadyEarned(ctx, amount, partyOf(ctx, from))
  return used ? repeated(duplicate(ctx, amount), { code: EARNED, used }) : null
}

// ---- 跟薪水一起發的工錢（earn 帶 payday：試工、幫工） ----

const LATER_REF = 'extra:'
/** 隔這麼多天內，同樣金額的又寫一次當成同一筆（可以補記） */
const LATER_DAYS = 31
const later = (cmd: Pick<Command, 'params'>) => cmd.params.payday === true || str(cmd.params.payday) === 'true'
const laterName = (cmd: Pick<Command, 'params'>) => str(cmd.params.what, WHAT_MAX) || '臨時工錢'

/** 這一輪已經記進待發的同樣金額（班的底薪、剛記的工錢），或最近記過的工錢又寫一次 */
function accruedBefore(ctx: ModuleContext, cmd: Pick<Command, 'again'>, amount: number): ValidationResult | null {
  if (cmd.again) return null
  const since = ctx.state.time - LATER_DAYS * MINUTES_PER_DAY
  const same = ctx.state.events.filter((e) => e.type === 'wage_accrued' && Number(e.payload.amount) === amount)
  if (same.some((e) => e.turn === ctx.state.turn)) return repeated(duplicate(ctx, amount))
  return same.some((e) => e.at >= since && str(e.payload.ref).startsWith(LATER_REF)) ? repeated(SAME_BEFORE) : null
}

// ---- 不記帳的還款（錢先用 spend 記了，欠款這時才跟著減）的撤銷 ----

/** 撤銷一次還款：欠款加回它減掉的、逾期帳單加回它抵掉的（欠款已經撤掉的只動錢）；tx 沒給的不動帳 */
function revertPayment(ctx: ModuleContext, e: GameEvent, tx?: unknown) {
  const debt = debtOf(e)
  const amount = voided(ctx, debt.id) ? 0 : Math.min(Number(e.payload.amount), debt.amount)
  const cut = billCuts((e.payload.bills ?? []) as Bill[], e.payload.plan ? 0 : amount, e.payload.billId)
  ctx.emit('debt_repay_reverted', { debt, amount, ...(tx ? { tx } : {}), ...(cut.length ? { cut } : {}) })
}

/** 入帳不能讓全部的錢超過安全整數（結構：不溢位） */
const overflows = (ctx: ModuleContext, amount: number) => totalBalance(stateOf(ctx)) + amount > Number.MAX_SAFE_INTEGER

const AMOUNT_HINT = '金額（元，照正文寫的；正文沒寫時照情境與狀態區的生活水準估一個合理的數目）。金額照正文換成數字：「兩千九百八」是 2980、「一萬二」是 12000'

// ---- 每日結算 ----

/** 付清一張逾期帳單（欠款的分期帳單就是還那一筆）。auto：自動補扣，事件上的帳單拿掉帳戶，撤銷回來的不再自動扣 */
function payBill(ctx: ModuleContext, bill: Bill, parts: Transaction['parts'], out: Resolution, extra: { auto?: true; at?: number; short?: string } = {}) {
  const { auto, at, short } = extra
  const category = stateOf(ctx).expenses.find((x) => x.id === bill.expense)?.category ?? FIXED_CATEGORY
  const tx = newTx(ctx, { ...(at !== undefined ? { at } : {}), amount: -bill.amount, category, what: bill.name, parts, ...(short ? { short } : {}) })
  const paid = structuredClone(bill)
  if (auto) delete paid.account
  const debt = bill.debt ? stateOf(ctx).debts.find((d) => d.id === bill.debt) : undefined
  const before = debt ? billsBefore(ctx, debt.id).bills!.map((b) => (b.id === bill.id ? paid : b)) : []
  const e = debt
    ? ctx.emit('debt_repaid', { debtId: debt.id, amount: bill.amount, tx: { ...tx, category: '還款', party: debt.creditor }, cleared: bill.amount >= debt.amount, debt: structuredClone(debt), name: personName(ctx, debt.creditor), billId: bill.id, bills: before, ...(auto ? { auto, at } : {}) })
    : ctx.emit('bill_paid', { bill: paid, tx, ...(auto ? { auto } : {}) })
  if (e.summary) out.facts.push(itemized(ctx, e.summary, tx))
}

/** 玩家或正文付清一張 */
function resolvePayBill(ctx: ModuleContext, cmd: Command, out: Resolution) {
  const bill = findBill(ctx, cmd.params.bill)!
  const acc = payCheck(ctx, bill.amount, cmd.params.account, 'diff', dataOf(ctx.world).billOrder)
  if (!acc.ok) throw new Error(acc.reason)
  payBill(ctx, bill, acc.value.parts, out, shortOf(ctx, cmd.params.account, bill.amount, acc.value.parts))
  if (bill.debt) syncPlans(ctx)
}

/** 記了帳戶的逾期帳單，那個帳戶夠扣的（先欠的排前面） */
const retryable = (st: EconomyState) => st.bills.filter((b) => (st.accounts.find((a) => a.id === b.account)?.balance ?? -1) >= b.amount).sort(byDue)

/** 逾期的固定支出與分期：那個帳戶有錢了自動補扣一次 */
function retryBills(ctx: ModuleContext, T: number, out: Resolution) {
  for (let bill = retryable(stateOf(ctx))[0]; bill; bill = retryable(stateOf(ctx))[0])
    payBill(ctx, bill, [{ account: bill.account!, amount: -bill.amount }], out, { auto: true, at: T })
}

/** 自動補扣過（或這一輪剛付清）的那張帳單，又寫付一次 */
function billTaken(ctx: ModuleContext, amount: number, purpose: Purpose): boolean {
  const since = ctx.state.time - 31 * MINUTES_PER_DAY
  const undone = new Set(ctx.state.events.filter((e) => e.type === 'undone').map((e) => e.payload.eventId))
  return ctx.state.events.some((e) => {
    if (e.type !== 'bill_paid' || !(e.payload.auto || e.turn === ctx.state.turn) || txOf(e).at < since || undone.has(e.id) || refundedPay(ctx, e)) return false
    const bill = e.payload.bill as Bill
    return bill.amount === amount && namesSame(ctx, purpose, { what: bill.name })
  })
}

/** 花費寫的就是某一張逾期帳單（金額相同、名目寫到它）：照付清那一張記，不另外記一筆（不然帳單還在、之後又補扣） */
function billSpend(ctx: ModuleContext, cmd: Command): Command | null {
  if (cmd.source !== 'extraction' && cmd.source !== 'intent') return null
  const amount = parseAmount(cmd.params.amount)
  const purpose = storyPurpose(ctx, cmd.params)
  const bill = stateOf(ctx).bills.find((b) => b.amount === amount && namesSame(ctx, purpose, { what: b.name }))
  return bill ? { ...cmd, type: 'pay_bill', params: { bill: bill.id, ...(has(cmd.params.account) ? { account: cmd.params.account } : {}) } } : null
}

/** 這一天到期的固定支出：扣款或記成逾期帳單（不從別的帳戶湊） */
function chargeExpense(ctx: ModuleContext, e: Expense, T: number, out: Resolution) {
  const data = dataOf(ctx.world)
  const acc = stateOf(ctx).accounts.find((a) => a.id === e.account)
  if (acc && acc.balance >= e.amount) {
    const tx = newTx(ctx, { at: T, amount: -e.amount, category: e.category ?? FIXED_CATEGORY, what: e.name, parts: [{ account: acc.id, amount: -e.amount }] })
    ctx.emit('bill_charged', { expense: e.id, name: e.name, amount: e.amount, account: acc.id, tx })
    out.facts.push(`${e.name} ${formatMoney(data, e.amount)} 已扣款，從${acc.name}付`)
    return
  }
  const bill: Bill = { id: `bill${ctx.state.nextSeq}`, expense: e.id, name: e.name, amount: e.amount, due: T, account: e.account }
  ctx.emit('bill_overdue', { bill, account: e.account, ...(e.ref ? { ref: e.ref } : {}) })
  out.facts.push(`${e.name}逾期：${acc?.name ?? '帳戶'}的錢不夠`)
  out.hooks.push({ ai: `${e.name}逾期了：催款的人可能會找上門`, player: `${e.name}逾期了` })
  overdueStress(ctx, e.name)
}

/** 有 body 模組時逾期加壓力（沒有它照樣能玩） */
function overdueStress(ctx: ModuleContext, name: string) {
  const data = dataOf(ctx.world)
  if (ctx.has('body') && data.overdueStress !== 0) ctx.dispatch('modify_stress', { delta: data.overdueStress, reason: `${name}逾期` })
}

/** 合約有到期日、T 已經到了：那筆支出不再扣（合約模組的結算排在後面，一次跳很久時要在這裡擋） */
function leaseOver(ctx: ModuleContext, e: Pick<Expense, 'ref'>, T: number): boolean {
  if (!e.ref || !ctx.has('contract')) return false
  const endsAt = ctx.query<{ endsAt?: number } | null>('contract.get', e.ref)?.endsAt
  return endsAt !== undefined && T >= endsAt
}

function dailyRun(ctx: ModuleContext, span: { from: number; to: number }, out: Resolution) {
  const data = dataOf(ctx.world)
  const cal = ctx.world.calendar
  const { first, last } = boundaries(span.from, span.to)
  let owed = 0
  let days = 0
  let firstT = 0
  let lastT = 0
  let warned = false
  /** 把累加的生活費結算成一個事件：依扣款順序從各帳戶扣，付不出的記在 unpaid */
  const flush = () => {
    const amount = owed
    const n = days
    owed = 0
    days = 0
    if (!n || amount <= 0) return
    const plan = planPay(stateOf(ctx), data, amount, undefined, data.livingOrder)
    const paid = amount - plan.short
    // 上一次結算就已經付不出來了：事實照寫，鉤子不再給（同一件事只提一次；中間付得出來過，再花光時又會提）
    const already = Number([...ctx.state.events].reverse().find((e) => e.type === 'living_charged')?.payload.unpaid) > 0
    const tx = paid > 0 ? newTx(ctx, { at: lastT, amount: -paid, category: LIVING_CATEGORY, what: LIVING_CATEGORY, parts: plan.parts }) : undefined
    ctx.emit('living_charged', { from: firstT, to: lastT, days: n, amount, parts: plan.parts, unpaid: plan.short, ...(tx ? { tx } : {}) })
    if (plan.short > 0 && !warned) {
      warned = true
      out.facts.push('錢花光了，這幾天吃住都很省')
      if (!already) out.hooks.push({ ai: '錢花光了：正文可以寫主角怎麼省吃儉用、向誰開口，或這幾天的狼狽', player: '錢花光了' })
    }
  }
  for (let k = first; k <= last; k++) {
    const T = k * MINUTES_PER_DAY
    // 新的一個月：上個月的生活費先結算，月報才分得清楚
    if (days && isMonthStart(cal, T)) flush()
    // 先入帳再扣款（固定收入、發薪）：同一天要扣的房租扣得到
    const pay = wagesArriving(ctx, T)?.amount ?? 0
    const before = ctx.state.events.length
    runIncomeDay(ctx, T, out, flush)
    // 逾期的固定支出與分期：帳戶有錢了先補扣（先欠的先還）
    if (retryable(stateOf(ctx)).length) {
      flush()
      retryBills(ctx, T, out)
    }
    // 分期：從薪水扣的緊接著發薪，從帳戶扣的排在固定支出之後
    const takeInstallments = (wage: boolean) => {
      const plans = plansDue(ctx, T, wage)
      if (!plans.length) return
      flush()
      // 做完當天領的工作：錢早就在帳戶裡了，發薪日從那個帳戶扣
      const daily = wage && !pay ? dayPay(ctx, T) : undefined
      takePlans(ctx, plans, T, wage && !daily ? pay : undefined, out, (name) => overdueStress(ctx, name), daily)
    }
    // 薪水記成固定收入的：發薪日不記逾期，等那一筆入帳時扣
    const salary = salaryIncome(ctx, T)
    if (!salary) takeInstallments(true)
    const got = salary && ctx.state.events.slice(before).find((e) => e.type === 'income_paid' && e.payload.ref === salary.id)
    if (got) {
      const tx = got.payload.tx as Transaction
      takePlans(ctx, plansOnIncome(ctx, T), T, tx.amount, out, (name) => overdueStress(ctx, name), tx.parts[0]?.account)
    }
    if (!days) firstT = T
    owed += livingPerDay(stateOf(ctx), data)
    days++
    lastT = T
    const due = stateOf(ctx).expenses.filter((e) => isDue(cal, e, T) && !leaseOver(ctx, e, T))
    if (due.length) {
      flush()
      for (const e of due) chargeExpense(ctx, e, T, out)
    }
    takeInstallments(false)
    for (const d of stateOf(ctx).debts)
      if (d.due !== undefined && d.due <= T && !d.dueNoticed) {
        const name = personName(ctx, d.creditor)
        ctx.emit('debt_due', { debtId: d.id, name, amount: d.amount })
        out.facts.push(`說好還${name}錢的日子到了（${money(ctx, d.amount)}）`)
        out.hooks.push({ ai: `欠${name}的錢到期了：正文可以寫主角想起這件事，或對方開口提起`, player: `欠${name}的錢到期了` })
      }
  }
  flush()
  scheduleBills(ctx, span.to)
}

/** span.to 之後 billLookaheadDays 天內到期的每月固定支出，排進行事曆（owner economy；ref 去重） */
function scheduleBills(ctx: ModuleContext, now: number) {
  const data = dataOf(ctx.world)
  if (!ctx.has('core.calendar') || data.billLookaheadDays <= 0) return
  const have = new Set((ctx.query<{ owner?: string; ref?: string }[]>('core.calendar.entries') ?? []).filter((x) => x.owner === ECONOMY_ID).map((x) => x.ref))
  const cal = ctx.world.calendar
  const k0 = Math.floor(now / MINUTES_PER_DAY) + 1
  const k1 = Math.floor((now + data.billLookaheadDays * MINUTES_PER_DAY) / MINUTES_PER_DAY)
  for (const e of stateOf(ctx).expenses) {
    if (e.every !== 'month') continue
    for (let k = k0; k <= k1; k++) {
      const T = k * MINUTES_PER_DAY
      if (!isDue(cal, e, T) || leaseOver(ctx, e, T) || !isGameTime(T + 1)) continue
      const ref = `bill:${e.id}:${dayNumberOf(T)}`
      if (have.has(ref)) continue
      ctx.dispatch('add_calendar_entry', { title: `${e.name}扣款（${money(ctx, e.amount)}，${accountName(ctx, e.account)}）`, day: dayNumberOf(T), time: '00:00', minutes: 1, remind: 1440, ref })
    }
  }
  syncPayday(ctx, now)
  syncPlans(ctx, now)
}

/** 每一個在 span 裡結束的月份：依明細算月報 */
function monthlyRun(ctx: ModuleContext, span: { from: number; to: number }) {
  const cal = ctx.world.calendar
  const { first, last } = boundaries(span.from, span.to)
  const ended: { T: number; idx: number }[] = []
  for (let k = first; k <= last; k++) {
    const T = k * MINUTES_PER_DAY
    if (isMonthStart(cal, T)) ended.push({ T, idx: periodIndex(cal, T - 1, 'month') })
  }
  if (!ended.length) return
  const wanted = new Map(ended.map((m) => [m.idx, [] as Transaction[]]))
  // 玩家退掉的不算
  for (const tx of stateOf(ctx).ledger) if (!tx.refunded) wanted.get(periodIndex(cal, tx.at, 'month'))?.push(tx)
  for (const { T, idx } of ended) {
    // 類別是 AI 寫的文字（可能是 constructor 之類的內建名稱），用 Map 累加
    const sums = { income: new Map<string, number>(), expense: new Map<string, number>() }
    for (const tx of wanted.get(idx) ?? []) {
      const side = tx.amount > 0 ? sums.income : sums.expense
      if (tx.amount) side.set(tx.category, (side.get(tx.category) ?? 0) + Math.abs(tx.amount))
    }
    const income = Object.fromEntries(sums.income)
    const expense = Object.fromEntries(sums.expense)
    const d = calendarDate(cal, T - 1)
    const label = d.year !== undefined ? `${d.year} 年 ${d.monthName ?? `${d.month} 月`}` : `第 ${idx + 1} 個月`
    const report: MonthReport = { id: `rep${ctx.state.nextSeq}`, label, income, expense, net: sum(income) - sum(expense), at: T }
    ctx.emit('month_settled', { report })
  }
}

// ---- 給 AI 的內容 ----

function upcomingBills(ctx: ModuleContext): { e: Expense; T: number }[] {
  const cal = ctx.world.calendar
  return stateOf(ctx)
    .expenses.flatMap((e) => {
      const T = nextDue(cal, e, ctx.state.time, UPCOMING_DAYS)
      return T === undefined || leaseOver(ctx, e, T) ? [] : [{ e, T }]
    })
    .sort((a, b) => a.T - b.T)
}

function stateLines(ctx: ModuleContext, ids: boolean): string[] {
  const st = stateOf(ctx)
  const data = dataOf(ctx.world)
  const m = (n: number) => money(ctx, n)
  const tag = (id: string) => (ids ? `[${id}] ` : '')
  const lines: string[] = []
  const total = totalBalance(st)
  const band = wealthLabel(data, total)
  // 只給正文：下筆前看得到哪個帳戶付不起。意圖解析與萃取不標，照玩家與正文說的付法記，清單那一列才寫得出原因
  const per = livingPerDay(st, data)
  const low = (n: number) => (ids ? '' : n === 0 ? '（空的，付不了）' : n < per ? '（只剩零頭）' : '')
  // 正文看到的是這一輪收付完的數字：不寫明的話，它會再扣一次（AI-59）
  lines.push(`${ids ? '錢' : '錢（本輪收付後）'}：${st.accounts.map((a) => `${tag(a.id)}${a.name} ${m(a.balance)}${low(a.balance)}`).join('、')}（共 ${m(total)}${band ? `，${band}` : ''}）`)
  if (st.bills.length) lines.push(`逾期：${st.bills.map((b) => `${tag(b.id)}${b.name} ${m(b.amount)}，${dueWord(ctx, b.due)}到期`).join('；')}`)
  if (st.debts.length)
    lines.push(`欠款：${st.debts.map((d) => `${tag(d.id)}${personName(ctx, d.creditor)} ${m(d.amount)}${d.note ? `（${d.note}）` : ''}${d.due !== undefined ? `，說好${dueWord(ctx, d.due)}還` : ''}${d.plan ? `，${planText(ctx, d)}（到期自動扣）` : ''}`).join('；')}`)
  if (ids && st.expenses.length) lines.push(`固定支出：${st.expenses.map((e) => `${tag(e.id)}${e.name} ${EVERY_WORD[e.every]} ${m(e.amount)}${expenseWhen(e)}`).join('；')}`)
  // 只給正文：意圖解析與萃取已經有自己的那一份（最近幾輪記過的帳）
  const recent = ids ? null : recentIncomeLine(ctx)
  if (recent) lines.push(recent)
  lines.push(...incomeStateLines(ctx, ids))
  const next = upcomingBills(ctx)
  if (next.length) lines.push(`接下來的帳單：${next.map(({ e, T }) => `${dueWord(ctx, T)} ${e.name} ${m(e.amount)}`).join('；')}`)
  const tiers = currentTiers(st, data)
  if (tiers.length) lines.push(`生活：${tiers.map((x) => x.tier.name).join('、')}${per > 0 ? `（每天約 ${m(per)}）` : ''}`)
  if (ids && Object.keys(data.lifestyle).length)
    lines.push(`可選的生活檔次：${Object.entries(data.lifestyle).map(([cat, list]) => `${data.lifestyleNames[cat] ?? cat}（${cat}）：${list.map((t) => `[${t.id}] ${t.name}`).join('、')}`).join('；')}`)
  return lines
}

// ---- 帳務面板 ----

function financeSections(ctx: ModuleContext): PanelSection[] {
  const st = stateOf(ctx)
  const data = dataOf(ctx.world)
  const cal = ctx.world.calendar
  const m = (n: number) => money(ctx, n)
  const sections: PanelSection[] = []
  sections.push({ id: 'accounts', title: '帳戶', rows: st.accounts.map((a): PanelRow => ({ id: a.id, label: a.name, text: m(a.balance) })) })
  if (st.bills.length)
    sections.push({
      id: 'bills',
      title: '逾期帳單',
      rows: st.bills.map((b): PanelRow => ({ id: b.id, name: b.name, label: b.name, text: m(b.amount), sub: `${dueWord(ctx, b.due)}到期`, emphasis: 'warn', buttons: [{ label: '付清', command: 'pay_bill', params: { bill: b.id } }] })),
    })
  sections.push(incomeSection(ctx))
  if (st.debts.length)
    sections.push({
      id: 'debts',
      title: '欠款',
      rows: st.debts.map(
        (d): PanelRow => ({
          id: d.id,
          name: personName(ctx, d.creditor),
          label: personName(ctx, d.creditor),
          text: m(d.amount),
          sub: `${d.note ? `${d.note}｜` : ''}${dueWord(ctx, d.since)}${d.noted ? '記下' : '借的'}${d.due !== undefined ? `，說好${dueWord(ctx, d.due)}還` : ''}${d.plan ? `｜${planText(ctx, d)}` : ''}`,
          buttons: [{ label: '還錢', command: 'repay', params: { debt: d.id }, ask: { param: 'amount', label: '還多少（元）', kind: 'number' } }],
        }),
      ),
    })
  if (st.expenses.length)
    sections.push({
      id: 'expenses',
      title: '固定支出',
      rows: st.expenses.map((e): PanelRow => {
        const due = nextDue(cal, e, ctx.state.time)
        const next = due !== undefined && leaseOver(ctx, e, due) ? undefined : due
        return {
          id: e.id,
          name: e.name,
          label: e.name,
          text: `${m(e.amount)} ${EVERY_WORD[e.every]}${expenseWhen(e)}`,
          ...(next !== undefined ? { sub: `下一次扣款：${dueWord(ctx, next)}` } : {}),
          ...(e.locked ? {} : { buttons: [{ label: '取消', command: 'remove_expense', params: { expense: e.id } }] }),
        }
      }),
    })
  const cats = Object.entries(data.lifestyle)
  if (cats.length)
    sections.push({
      id: 'lifestyle',
      title: '生活檔次',
      rows: cats.map(([cat, list]): PanelRow => {
        const cur = list.find((t) => t.id === st.lifestyle[cat])
        return {
          id: cat,
          name: data.lifestyleNames[cat] ?? cat,
          label: data.lifestyleNames[cat] ?? cat,
          text: cur ? `${cur.name}（每月 ${m(cur.monthly)}）` : '還沒決定',
          buttons: list.filter((t) => t.id !== cur?.id).map((t) => ({ label: `改成${t.name}`, command: 'set_lifestyle', params: { category: cat, tier: t.id } })),
        }
      }),
    })
  // 交易紀錄：每一筆都能退掉（refund.ts）；按鈕是改資料的，打開「編輯」才看得到
  const extra = ledgerExtras(ctx)
  const txRow = (tx: Transaction): PanelRow => {
    const { notes, refunded, button } = extra(tx)
    const buttons = [button]
    let how = ''
    // 沒說怎麼給的收入：還沒改過的給一顆「改帳戶」（用現有的轉帳）
    if (!refunded && tx.unsaid && tx.parts.length === 1 && !st.ledger.some((t) => t.of === tx.id && !t.refunded)) {
      const from = tx.parts[0]!.account
      const options = st.accounts.filter((a) => a.id !== from).map((a) => a.name)
      how = `入${accountName(ctx, from)}（沒說怎麼給）`
      buttons.unshift({ label: '改帳戶', command: 'transfer', params: { from, amount: tx.amount, of: tx.id }, ask: { param: 'to', label: '改到哪個帳戶', options } })
    }
    return {
      id: tx.id,
      label: tx.what || tx.category,
      text: tx.amount > 0 ? `+${m(tx.amount)}` : tx.amount < 0 ? m(tx.amount) : m(0),
      sub: [dueWord(ctx, tx.at), tx.category, how, ...notes].filter(Boolean).join('・'),
      ...(refunded ? { tags: ['已退'], muted: true } : {}),
      buttons,
    }
  }
  const all = [...st.ledger].reverse()
  if (all.length) sections.push({ id: 'recent', title: '最近收支', collapsed: true, note: '記錯的可以打開「編輯」退掉', rows: all.slice(0, RECENT_TX).map(txRow) })
  if (all.length > RECENT_TX) sections.push({ id: 'older', title: '更早的收支', collapsed: true, rows: all.slice(RECENT_TX).map(txRow) })
  if (st.reports.length)
    sections.push({
      id: 'reports',
      title: '月報',
      collapsed: true,
      rows: [...st.reports].reverse().map((r): PanelRow => ({ id: r.id, label: r.label, text: `收入 ${m(sum(r.income))}；支出 ${m(sum(r.expense))}；結餘 ${m(r.net)}` })),
    })
  return sections
}

// ---- 通知（ADR 0052、工單 M9-phone §3） ----

/** 固定支出幾天內要扣、餘額不夠時通知 */
const DUE_NOTICE_DAYS = 3

/**
 * 逾期的帳單與快扣款又不夠錢的固定支出。快扣款的照每日結算的做法走一遍：先到的薪水先入帳，同一帳戶照到期順序扣（同一天照清單順序），
 * 輪到付不起的那一筆才通知。at 用逾期那天、扣款前幾天（不用現在的時間，不然每一輪都像新的）
 */
function moneyNotices(ctx: ModuleContext): Notice[] {
  const st = stateOf(ctx)
  const now = ctx.state.time
  const note = { app: 'economy.finance' }
  const out: Notice[] = st.bills.map((b) => ({ ...note, id: `bill:${b.id}`, title: b.name, text: `${money(ctx, b.amount)}，已逾期`, at: b.due }))
  const left = new Map(st.accounts.map((a) => [a.id, a.balance]))
  const seen = new Set<string>()
  const first = Math.floor(now / MINUTES_PER_DAY) + 1
  for (let k = first; k < first + DUE_NOTICE_DAYS; k++) {
    const T = k * MINUTES_PER_DAY
    // 那天發薪的話先入帳再扣款（和每日結算相同）
    const pay = wagesArriving(ctx, T)
    if (pay) left.set(pay.account, (left.get(pay.account) ?? 0) + pay.amount)
    for (const e of st.expenses) {
      if (!isDue(ctx.world.calendar, e, T) || leaseOver(ctx, e, T)) continue
      const balance = left.get(e.account) ?? 0
      if (balance >= e.amount) left.set(e.account, balance - e.amount)
      else if (!seen.has(e.id)) {
        seen.add(e.id)
        const diff = dayNumberOf(T) - dayNumberOf(now)
        const when = diff === 1 ? '明天' : diff === 2 ? '後天' : `${diff} 天後`
        out.push({ ...note, id: `due:${e.id}:${T}`, title: e.name, text: `${money(ctx, e.amount)}，${when}扣，餘額不夠`, at: T - DUE_NOTICE_DAYS * MINUTES_PER_DAY })
      }
    }
  }
  return out
}

// ---- 還錢寫成花費（AI-105） ----

/**
 * 這一輪已經記過的同一筆還錢：還過（欠款，或類別是還款的花費）、金額相同、對象相同（沒寫付給誰時，名目裡有那個人的名字也算）。
 * 萃取常把玩家剛還的那一筆再寫成「還〈名字〉」的花費（欠款剛清掉，狀態區看不到了）。系統扣款走 alreadyCharged
 */
function repaidAlready(ctx: ModuleContext, amount: number, spend: Purpose): boolean {
  const to = spend.party ? personName(ctx, spend.party) : undefined
  return thisTurn(ctx).some((e) => {
    if ((e.type !== 'money_spent' && e.type !== 'debt_repaid') || paidAmount(ctx, e) !== amount) return false
    if (e.type === 'money_spent' && txOf(e).category !== '還款') return false
    const party = e.type === 'debt_repaid' ? debtOf(e).creditor : purposeOf(e).party
    const name = party ? personName(ctx, party) : undefined
    return !!name && (to ? to === name : spend.what.includes(name))
  })
}

/** 反過來：還錢的那筆已經先寫成花費了（類別是還款、付給債主，或名目寫到債主）。回傳那一筆 */
function spentToRepay(ctx: ModuleContext, amount: number, debt: Debt): GameEvent | undefined {
  const events = thisTurn(ctx)
  const claimed = new Set(events.map((e) => e.payload.matched))
  const name = personName(ctx, debt.creditor)
  return events.find((e) => {
    if (!storySpend(e) || refundedPay(ctx, e) || paidAmount(ctx, e) !== amount || claimed.has(txOf(e).id)) return false
    const tx = txOf(e)
    return (!!tx.party && personName(ctx, tx.party) === name) || tx.what.includes(name)
  })
}

// ---- 跨輪又借一次同樣的錢（使用者決定 2026-12-24；ADR 0068）：分不出是不是同一筆就照記，留「可能是同一筆」的記號 ----

/** 前幾輪向同一個債主借同樣數目、還記在帳上的那幾次（撤銷掉的不算） */
function borrowedBefore(ctx: ModuleContext, creditor: string, amount: number): GameEvent[] {
  const live = new Set(stateOf(ctx).ledger.map((t) => t.id))
  return ctx.state.events.filter((e) => {
    if (e.type !== 'debt_added' || e.turn >= ctx.state.turn || !live.has(txOf(e).id)) return false
    const debt = e.payload.debt as Debt
    return debt.creditor === creditor && debt.principal === amount
  })
}

/** 正文又寫一次借款時，它像哪一次：剛借過的，或那筆欠款還沒還清的（這一批正要還清的不算：還舊借新）。已經退款的不提 */
function loanAlike(ctx: ModuleContext, creditor: string, amount: number): GameEvent | undefined {
  return borrowedBefore(ctx, creditor, amount)
    .filter((e) => !refundedPay(ctx, e))
    .filter((e) => {
      const debt = stateOf(ctx).debts.find((d) => d.id === (e.payload.debt as Debt).id)
      return debt ? !beingCleared(ctx, debt) : e.turn >= ctx.state.turn - BOOKED_TURNS
    })
    .at(-1)
}

/** 這一批萃取裡有沒有一筆 repay 要把這筆欠款還清（borrow 是 early，跑在它前面） */
const beingCleared = (ctx: ModuleContext, debt: Debt) =>
  thisTurn(ctx)
    .flatMap((e) => (e.type === 'extraction_parsed' ? (e.payload.commands as Command[]) : []))
    .some(({ type, params: p }) => type === 'repay' && findDebt(ctx, p.debt)?.id === debt.id && (!has(p.amount) || (parseAmount(p.amount) ?? 0) >= debt.amount))

// ---- 花錢指令（repay 也借用） ----

/** spend 的檢查（理由還沒寫名目與金額；repay 改記花費時也走這裡） */
function checkSpend(ctx: ModuleContext, cmd: Command): ValidationResult {
  const amount = parseAmount(cmd.params.amount)
  if (amount === undefined) return reject('金額要是正整數（元）')
  // 玩家打字回答付款卡、同一批又送了這筆花費
  const p = cmd.params
  if (cmd.source === 'intent' && cardPaid(ctx, amount, (e) => e.type === 'money_spent' && namesSame(ctx, storyPurpose(ctx, p), purposeOf(e)))) return repeated(duplicate(ctx, amount))
  const purpose = { what: str(p.what, WHAT_MAX), party: partyOf(ctx, p.to), category: str(p.category, CATEGORY_MAX) }
  // 押金、預付在簽約時扣：邀約還沒簽（或這一批才要簽）就付的不另外扣。認簽約要付的那幾筆：
  // 金額一樣、名目寫到那一筆的名字（押金、預付、簽約費），或金額是合計、寫明付給邀約上的人
  const dues = ctx.query<SignDue[]>('contract.signDues') ?? []
  const namedPart = (d: SignDue, sum: boolean) => d.parts.some((part) => (sum || part.amount === amount) && shares(purpose.what, part.what))
  if (
    (cmd.source === 'extraction' || cmd.source === 'intent') &&
    !isDaily(purpose) &&
    dues.some((d) => namedPart(d, false) || (d.total === amount && (namedPart(d, true) || samePerson(ctx, purpose, { what: '', party: d.to }))))
  )
    return reject(`押金與預付簽約時一起付，${money(ctx, amount)} 這次沒有扣`)
  // 這一輪跟著別的事（療程、課程、簽約、解約、商店）已經扣過的同一筆錢
  const mine = cmd.source === 'intent'
  if (!cmd.again && (cmd.source === 'extraction' || mine)) {
    if (billTaken(ctx, amount, purpose)) return repeated(`這張帳單已經扣過了（${money(ctx, amount)}）`)
    const charged = alreadyCharged(ctx, 'spend', amount, undefined, purpose)
    if (charged) return alreadyRecorded(ctx, amount, charged)
    // 玩家這一輪剛還掉的那一筆，又寫成「還〈名字〉」的花費（AI-105）
    if (repaidAlready(ctx, amount, purpose)) return repeated(duplicate(ctx, amount))
  }
  if (cmd.source === 'extraction') {
    if (!cmd.again) {
      // 分期自動扣過的那一期又寫成花費
      const ofPlan = (d: Debt) => within(purpose.what, whatOf(d.note)) || (/期|扣/.test(purpose.what) && (samePerson(ctx, purpose, { what: '', party: d.creditor }) || namesSame(ctx, purpose, { what: whatOf(d.note), party: d.creditor })))
      if (!EATEN.includes(purpose.category) && planTaken(ctx, amount, ofPlan)) return repeated(taken(ctx, amount))
      // 付款卡處理完的照它自己的理由；其他還沒答應、剛說不要的事另外比（heldFor）。比不出是同一件事的往下照扣，resolve 留記號
      const done = settledByCard(ctx, amount, purpose) ?? heldFor(ctx, amount, purpose) ?? paidBefore(ctx, amount, purpose)
      if (done) return done
    }
    // 大額的錢不夠不擋：記成沒有付成（resolve）
    if (spendDraft(ctx, p)) return { ok: true }
  }
  const r = payCheck(ctx, amount, cmd.params.account)
  return r.ok ? { ok: true } : reject(r.reason)
}

const spendCommand: CommandHandler = {
  type: 'spend',
  tier: 2,
  label: '花錢',
  // App 裡的付款（訂閱、付費內容、送禮）也用它：錢不夠時那個動作整個不算
  afterApp: true,
  description: '主角花了錢（買東西、付費、請客、打車；付尾款、還欠款用 repay，不用 spend）',
  sources: ['intent', 'extraction', 'system', 'director'],
  params: {
    amount: AMOUNT_HINT,
    what: '買了什麼、花在哪',
    account: `${PAY_ACCOUNT_HINT}（菜市場付現、房租水電走銀行卡）`,
    category: '類別（餐飲、交通、購物、娛樂……）',
    to: '付給誰（可省略）',
  },
  validate(ctx, cmd) {
    const amount = parseAmount(cmd.params.amount)
    const bill = billSpend(ctx, cmd)
    if (bill) {
      const r = payCheck(ctx, amount!, cmd.params.account, 'diff', dataOf(ctx.world).billOrder)
      return r.ok ? { ok: true } : reject(r.reason)
    }
    return named(ctx, cmd, str(cmd.params.what, WHAT_MAX) || '這筆', amount ?? 0, checkSpend(ctx, cmd))
  },
  // 大額交易是主角的重大決定（01 章 §3.6、決定 D7）：玩家自己說的、正文寫的都直接付，正文寫的通知玩家（ADR 0068）
  confirm: (ctx, cmd) => (billSpend(ctx, cmd) ? null : spendDraft(ctx, cmd.params)),
  resolve(ctx, cmd, out) {
    const bill = billSpend(ctx, cmd)
    if (bill) return resolvePayBill(ctx, bill, out)
    const p = cmd.params
    const amount = parseAmount(p.amount)!
    const acc = payCheck(ctx, amount, p.account)
    const purpose = { what: str(p.what, WHAT_MAX), party: partyOf(ctx, p.to), category: str(p.category, CATEGORY_MAX) }
    if (acc.ok) return paySpend(ctx, p, acc.value.parts, out, false, cmd.source === 'extraction' && !cmd.again ? markSpend(ctx, amount, purpose) : {})
    if (cmd.source !== 'extraction') throw new Error(acc.reason)
    shortNow(ctx, cmd, { ...p, kind: 'spend' }, out)
  },
}

// ---- 帳上沒有欠款的「還錢」（AI-105） ----

/** 欠款的 id（故事裡記的 debt12、開局的 debt_s1）：指名某一筆欠款而找不到的，不改記 */
const DEBT_ID = /^debt(_s)?\d+$/

/**
 * 「還錢」但帳上沒有這筆欠款（故事裡借的錢沒有記到、欠的本來就沒寫進帳）：改成照花費記的 spend（類別是還款），大額的通知、重複扣款都走花費那一套。
 * 沒寫金額或對象、指名欠款 id、對得到待付帳單的不改。沒寫帳戶的照還欠款的順序（billOrder）先扣
 */
function repayAsSpend(ctx: ModuleContext, cmd: Command): { cmd: Command; repeated: boolean } | null {
  const ref = str(cmd.params.debt, PARTY_MAX)
  const amount = has(cmd.params.amount) ? parseAmount(cmd.params.amount) : undefined
  if (!ref || amount === undefined || DEBT_ID.test(ref) || findDebt(ctx, ref) || findBill(ctx, ref)) return null
  const party = partyOf(ctx, ref)!
  const name = personName(ctx, party)
  const same = (other: string | undefined) => !!other && personName(ctx, other) === name
  // 這一輪已經還過這個人、或同樣的錢已經付給他了：剛還清又被寫一次
  const already = thisTurn(ctx).some((e) => {
    if (e.type === 'debt_repaid') return same(debtOf(e).creditor)
    if (e.type !== 'money_spent' || paidAmount(ctx, e) === undefined) return false
    const p = purposeOf(e)
    return (same(p.party) || p.what.includes(name)) && (p.what.startsWith('還') || paidAmount(ctx, e) === amount)
  })
  const account = findAccount(stateOf(ctx), cmd.params.account)?.id ?? payableAccounts(stateOf(ctx), dataOf(ctx.world).billOrder)[0]?.id
  return { cmd: { ...cmd, params: { amount, what: `還${name}的錢`, category: '還款', to: name, ...(account ? { account } : {}) } }, repeated: already }
}

// ---- 模組 ----

export const economyModule: GameModule<EconomyState> = {
  id: ECONOMY_ID,
  extractionGroup: 'deals',
  name: '經濟',
  tier: 'common',
  chapter: '06 章',
  dependencies: ['core.time', 'core.calendar', 'core.people'],
  initState: (world, state) => startOf(world, state.time),
  checkData: (world) => dataProblems(world),

  subscribe: [
    {
      // 做完當天領的工作（沒有月薪）：領到錢、帳戶扣得起這一期就扣（同一個月不再扣）；扣不起的等發薪日
      id: 'economy.plan_day_pay',
      events: ['money_earned'],
      run(ctx, e, out) {
        const tx = txOf(e)
        const account = tx.parts[0]?.account
        if (e.source !== 'system' || tx.category !== WAGE_CATEGORY || !account || salaried(ctx, ctx.state.time)) return
        let took = false
        for (const d of plansOnIncome(ctx, ctx.state.time))
          if (covers(ctx, d, account)) {
            takePlans(ctx, [d], ctx.state.time, undefined, out, (name) => overdueStress(ctx, name), account)
            took = true
          }
        if (took) syncPlans(ctx)
      },
    },
    {
      // 離職、換職位結清的薪水也是發薪：從薪水扣的分期在這裡扣這個月那一期（同一個月不再扣）
      id: 'economy.plan_settle',
      events: ['wage_paid'],
      run(ctx, e, out) {
        if (e.payload.why !== 'settle') return
        const debts = stateOf(ctx).debts.filter((d) => d.plan?.wage)
        if (!debts.length) return
        takePlans(ctx, debts, ctx.state.time, Number(e.payload.amount), out, (name) => overdueStress(ctx, name))
        syncPlans(ctx)
      },
    },
    {
      // 確認卡沒有回答就作廢（kernel 的 confirmation_expired）：沒按確認就是沒付
      id: 'economy.story_pay',
      events: ['confirmation_expired'],
      run(ctx, e, out) {
        const asked = askedEvent(ctx, (q) => q.id === e.payload.requestId)
        const cmd = (asked?.payload.request as ConfirmationRequest | undefined)?.command
        if (cmd?.type === 'story_pay' && !paidSince(ctx, asked, cmd.params)) unpaid(ctx, cmd.params, 'expired', out)
      },
    },
  ],
  events: {
    ...incomeEvents,
    ...refundEvents,
    /** { tx, once?, charge? }：花錢（once、charge：系統的扣款） */
    money_spent: {
      reduce: (state, e) => book(slice(state), txOf(e)),
      summary: (e, ctx) => spentText(ctx, txOf(e)),
      icon: 'wallet',
      undo(ctx, e) {
        ctx.emit('transaction_reverted', { tx: txOf(e) })
        // 跟著這筆錢減掉的欠款一起加回去（那一行不能單獨撤銷，不會加兩次）
        for (const x of ctx.state.events.filter((x) => x.type === 'debt_repaid' && !x.payload.tx && x.payload.matched === txOf(e).id)) revertPayment(ctx, x)
      },
      canUndo: (ctx, e) => revertable(ctx, txOf(e)),
      stillMaybeSame: sameStands,
    },
    /** { tx }：收入 */
    money_earned: {
      reduce: (state, e) => book(slice(state), txOf(e)),
      summary: (e, ctx) => earnedLine(ctx, txOf(e)),
      icon: 'wallet',
      undo: (ctx, e) => void ctx.emit('transaction_reverted', { tx: txOf(e) }),
      canUndo: (ctx, e) => revertable(ctx, txOf(e)),
    },
    /** { tx, why? }：撤銷收支（各帳戶還原、明細移除）。why：同一筆記了兩次，系統退回 */
    transaction_reverted: {
      reduce: (state, e) => unbook(slice(state), txOf(e)),
      summary: (e) => (e.payload.why ? String(e.payload.why) : null),
      icon: 'wallet',
    },
    /** { from, to, amount, txId, tx }：自己的帳戶之間轉帳 */
    money_transferred: {
      reduce: (state, e) => book(slice(state), txOf(e)),
      summary: (e, ctx) => `從${accountName(ctx, String(e.payload.from))}轉 ${money(ctx, Number(e.payload.amount))} 到${accountName(ctx, String(e.payload.to))}`,
      icon: 'wallet',
      undo: (ctx, e) => void ctx.emit('transaction_reverted', { tx: txOf(e) }),
      canUndo: (ctx, e) => revertable(ctx, txOf(e)),
    },
    /** { bill, tx }：繳清逾期帳單 */
    bill_paid: {
      reduce(state, e) {
        const st = slice(state)
        st.bills = st.bills.filter((b) => b.id !== (e.payload.bill as Bill).id)
        book(st, txOf(e))
      },
      summary: (e, ctx) => `${e.payload.auto ? '補扣逾期的' : '繳清'}${(e.payload.bill as Bill).name} ${money(ctx, (e.payload.bill as Bill).amount)}${viaText(ctx, txOf(e), ['從', '付'])}`,
      icon: 'wallet',
      undo: (ctx, e) => void ctx.emit('bill_reopened', { bill: e.payload.bill, tx: e.payload.tx }),
      canUndo: (ctx, e) => revertable(ctx, txOf(e)),
    },
    /** { bill, tx }：撤銷繳清（帳單回到逾期、錢還原） */
    bill_reopened: (state, e) => {
      const st = slice(state)
      unbook(st, txOf(e))
      const bill = e.payload.bill as Bill
      if (!st.bills.some((b) => b.id === bill.id)) st.bills = [...st.bills, structuredClone(bill)].sort(byDue)
    },
    /** { debt, tx, name }：向人借錢 */
    debt_added: {
      reduce(state, e) {
        const st = slice(state)
        st.debts.push(structuredClone(e.payload.debt as Debt))
        book(st, txOf(e))
      },
      summary: (e, ctx) => borrowText(ctx, String(e.payload.name), e.payload.debt as Debt, e.payload.tx as Transaction),
      icon: 'wallet',
      undo: (ctx, e) => void ctx.emit('debt_removed', { debt: e.payload.debt, tx: e.payload.tx }),
      canUndo: (ctx, e) => (stateOf(ctx).ledger.some((x) => x.id === txOf(e).id && x.refunded) ? REFUNDED : stateOf(ctx).debts.some((d) => d.id === (e.payload.debt as Debt).id)),
      stillMaybeSame: sameStands,
    },
    /** { debt, tx }：撤銷借錢（債務拿掉、錢扣回；扣不回的部分照扣到 0） */
    debt_removed: (state, e) => {
      const st = slice(state)
      st.debts = st.debts.filter((d) => d.id !== (e.payload.debt as Debt).id)
      settleBills(st, (e.payload.debt as Debt).id)
      unbook(st, txOf(e))
    },
    /** { debt, before? }：記下（或更正）一筆欠款，不給錢也不扣錢（before 是更正之前的樣子） */
    debt_noted: {
      reduce(state, e) {
        const st = slice(state)
        const debt = structuredClone(debtOf(e))
        const i = st.debts.findIndex((d) => d.id === debt.id)
        if (i >= 0) st.debts[i] = debt
        else st.debts.push(debt)
        settleBills(st, debt.id)
      },
      summary: (e, ctx) => `${e.payload.before ? oweChangedText(ctx, debtOf(e)) : oweText(ctx, debtOf(e))}${planSuffix(ctx, debtOf(e))}`,
      icon: 'wallet',
      undo: (ctx, e) => void ctx.emit('debt_note_reverted', { debt: e.payload.debt, ...(e.payload.before ? { before: e.payload.before } : {}) }),
      // 更正的撤銷：之後又還過、又改過（金額變了）就不能退回更正前
      canUndo: (ctx, e) => stateOf(ctx).debts.some((d) => d.id === debtOf(e).id && (!e.payload.before || d.amount === debtOf(e).amount)),
    },
    /** { debt, before?, why? }：撤銷 debt_noted（新記的拿掉；更正的退回 before）。why：系統收回（void_debt） */
    debt_note_reverted: {
      reduce(state, e) {
        const st = slice(state)
        const before = e.payload.before as Debt | undefined
        if (before) st.debts = st.debts.map((d) => (d.id === debtOf(e).id ? structuredClone(before) : d))
        else st.debts = st.debts.filter((d) => d.id !== debtOf(e).id)
        settleBills(st, debtOf(e).id)
      },
      summary: (e, ctx) => (e.payload.why ? `${oweText(ctx, debtOf(e))}先不算：${String(e.payload.why)}` : null),
      icon: 'wallet',
    },
    /** { matched }：charge 的 once 抵掉了這一輪的某一筆收支（matched 是那筆的 id），沒有別的要改 */
    payment_matched: { reduce: () => {}, hidden: true },
    /**
     * { debtId, amount, tx?, cleared, debt, name, once?, charge?, matched?, plan?, billId?, bills? }：還錢（debt 是還之前的樣子，撤銷時還原用；once、charge：系統的扣款；
     * plan：分期自動扣的；否則先抵逾期帳單（billId 指名的那一張在前），bills 是抵之前的樣子）。
     * 沒有 tx：錢已經由 matched 那一筆 spend 記過，這裡只減欠款
     */
    debt_repaid: {
      reduce(state, e) {
        const st = slice(state)
        if (e.payload.cleared) st.debts = st.debts.filter((d) => d.id !== e.payload.debtId)
        else {
          const d = st.debts.find((x) => x.id === e.payload.debtId)
          if (d) d.amount -= Number(e.payload.amount)
        }
        settleBills(st, String(e.payload.debtId), e.payload.plan ? 0 : Number(e.payload.amount), e.payload.billId)
        if (e.payload.tx) book(st, txOf(e))
      },
      summary(e, ctx) {
        const name = String(e.payload.name)
        const amount = Number(e.payload.amount)
        const left = money(ctx, (e.payload.debt as Debt).amount - amount)
        // 不記帳的寫法不說「還了多少錢」：那筆錢已經有一行了
        if (!e.payload.tx) return e.payload.cleared ? `欠${name}的帳結清了` : `欠${name}的帳剩 ${left}`
        const from = viaText(ctx, txOf(e), ['從', '付'])
        if (e.payload.auto) return `補扣逾期的${name}分期 ${money(ctx, amount)}${e.payload.cleared ? '，扣完了' : `（還欠 ${left}）`}${from}`
        const plan = (e.payload.plan as Debt | undefined)?.plan
        if (plan) {
          const next = e.payload.cleared ? undefined : planAfter(ctx, plan, Number(e.payload.at))
          return `分期扣款：${name} ${money(ctx, amount)}${e.payload.cleared ? '，扣完了' : `（還欠 ${left}${next !== undefined ? `，下次 ${dueWord(ctx, next)}` : ''}）`}${from}`
        }
        return e.payload.cleared ? `還清${name} ${money(ctx, amount)}${from}` : `還${name} ${money(ctx, amount)}（還欠 ${left}）${from}`
      },
      icon: 'wallet',
      undo: (ctx, e) => revertPayment(ctx, e, e.payload.tx),
      // 不記帳的跟著那筆 spend 一起撤銷
      canUndo: (ctx, e) => (e.payload.tx ? revertable(ctx, txOf(e)) : '跟著付掉它的那一筆錢一起撤銷'),
      stillMaybeSame: sameStands,
    },
    /** { debt, amount, tx?, cut? }：撤銷還錢（欠款加回 amount、帳單加回 cut、錢還原；沒有 tx 的不動帳） */
    debt_repay_reverted: (state, e) => {
      const st = slice(state)
      if (e.payload.tx) unbook(st, txOf(e))
      const debt = debtOf(e)
      // 舊存檔沒有 amount：帶的是還之前的整筆欠款與帳單
      const amount = Number(e.payload.amount ?? debt.amount - (st.debts.find((d) => d.id === debt.id)?.amount ?? 0))
      if (amount > 0) adjustDebt(st, debt, amount)
      addBills(st, e.payload.cut)
      restoreBills(st, e.payload.bills)
    },
    /** { debtId, name, amount }：說好還錢的日子到了（引擎判定） */
    debt_due: {
      reduce(state, e) {
        const d = slice(state).debts.find((x) => x.id === e.payload.debtId)
        if (d) d.dueNoticed = true
      },
      summary: (e, ctx) => `說好還${String(e.payload.name)}錢的日子到了（${money(ctx, Number(e.payload.amount))}）`,
      icon: 'bell',
    },
    /** { from, amount, name }：對方不肯借（引擎判定）；之後答應了照借 */
    borrow_refused: {
      reduce: () => {},
      failed: true,
      summary: (e, ctx) => `${String(e.payload.name)}不肯借 ${money(ctx, Number(e.payload.amount))}`,
      icon: 'wallet',
    },
    /** { expense }：新的固定支出 */
    expense_added: {
      reduce: (state, e) => void slice(state).expenses.push(structuredClone(e.payload.expense as Expense)),
      summary(e, ctx) {
        const x = e.payload.expense as Expense
        return `新的固定支出：${x.name} ${money(ctx, x.amount)}（${EVERY_WORD[x.every].slice(1)}）`
      },
      icon: 'wallet',
      undo: (ctx, e) => void ctx.emit('expense_removed', { expense: e.payload.expense }),
      canUndo: (ctx, e) => stateOf(ctx).expenses.some((x) => x.id === (e.payload.expense as Expense).id),
    },
    /** { expense }：取消固定支出 */
    expense_removed: {
      reduce(state, e) {
        const st = slice(state)
        st.expenses = st.expenses.filter((x) => x.id !== (e.payload.expense as Expense).id)
      },
      summary: (e) => `取消固定支出：${(e.payload.expense as Expense).name}`,
      icon: 'wallet',
      undo: (ctx, e) => void ctx.emit('expense_added', { expense: e.payload.expense }),
      canUndo: (ctx, e) => !stateOf(ctx).expenses.some((x) => x.id === (e.payload.expense as Expense).id),
    },
    /** { category, tier, previous }：改生活檔次（tier、previous 空字串＝沒有） */
    lifestyle_set: {
      reduce(state, e) {
        const st = slice(state)
        const tier = String(e.payload.tier)
        if (tier) st.lifestyle[String(e.payload.category)] = tier
        else delete st.lifestyle[String(e.payload.category)]
      },
      summary(e, ctx) {
        const data = dataOf(ctx.world)
        const cat = String(e.payload.category)
        const tier = String(e.payload.tier)
        if (!tier) return null
        return `${data.lifestyleNames[cat] ?? cat}改成${data.lifestyle[cat]?.find((t) => t.id === tier)?.name ?? tier}`
      },
      icon: 'wallet',
      undo: (ctx, e) => void ctx.emit('lifestyle_set', { category: e.payload.category, tier: e.payload.previous, previous: e.payload.tier }),
    },
    /** { turn, kind, what, amount, why: declined、expired、short, items, debt? }：故事裡寫的大額支出沒有付（turn 是那段故事的輪次）；之後錢夠了照付 */
    story_unpaid: {
      reduce: () => {},
      failed: true,
      summary: (e, ctx) => (e.payload.why === 'short' ? `錢不夠，${String(e.payload.what) || '這筆'} ${money(ctx, Number(e.payload.amount))} 沒有付成` : null),
      icon: 'wallet',
    },
    /** { from, to, days, amount, parts, unpaid, tx? }：一段日子的生活費（引擎判定） */
    living_charged: {
      reduce(state, e) {
        if (e.payload.tx) book(slice(state), txOf(e))
      },
      summary(e, ctx) {
        const unpaid = Number(e.payload.unpaid)
        const from = e.payload.tx ? viaText(ctx, txOf(e), ['從', '付']) : ''
        return `生活費 ${money(ctx, Number(e.payload.amount))}（${Number(e.payload.days)} 天）${from}${unpaid > 0 ? `，有 ${money(ctx, unpaid)} 付不出來` : ''}`
      },
      icon: 'wallet',
      // 只退錢；一毛都沒扣到的那一筆沒有收支
      undo: (ctx, e) => void ctx.emit('transaction_reverted', { tx: txOf(e) }),
      canUndo: (ctx, e) => !!e.payload.tx && revertable(ctx, txOf(e)),
    },
    /** { expense, name, amount, account, tx }：固定支出扣款（引擎判定） */
    bill_charged: {
      reduce: (state, e) => book(slice(state), txOf(e)),
      summary: (e, ctx) => `${String(e.payload.name)} ${money(ctx, Number(e.payload.amount))} 已扣款${viaText(ctx, txOf(e), ['從', '付'])}`,
      icon: 'wallet',
      undo: (ctx, e) => void ctx.emit('transaction_reverted', { tx: txOf(e) }),
      canUndo: (ctx, e) => revertable(ctx, txOf(e)),
    },
    ...planEvents,
    /** { bill, account?, ref?, once?, why?, plan? }：帳戶的錢不夠，記成逾期帳單（引擎判定）；系統的扣款（charge）付不出時沒有帳戶。ref：固定支出指向的東西（例：租約） */
    bill_overdue: {
      reduce(state, e) {
        const st = slice(state)
        // 帳單依到期日產生，直接接在後面（不用每次排序：長時間的等待會產生很多筆）
        st.bills.push(structuredClone(e.payload.bill as Bill))
      },
      summary(e, ctx) {
        const b = e.payload.bill as Bill
        if (e.payload.why) return `${b.name}逾期：${String(e.payload.why)}（${money(ctx, b.amount)}）`
        // 沒有帳戶：系統的扣款（charge）全部帳戶都付不出
        if (e.payload.account === undefined) return `${b.name}付不出來，記成逾期帳單（${money(ctx, b.amount)}）`
        return `${b.name}逾期：${accountName(ctx, String(e.payload.account))}的錢不夠（${money(ctx, b.amount)}）`
      },
      icon: 'alert',
      undo: (ctx, e) => void ctx.emit('bill_removed', { bill: e.payload.bill }),
      canUndo: (ctx, e) => stateOf(ctx).bills.some((b) => b.id === (e.payload.bill as Bill).id),
    },
    /** { bill }：撤銷 bill_overdue */
    bill_removed: (state, e) => {
      const st = slice(state)
      st.bills = st.bills.filter((b) => b.id !== (e.payload.bill as Bill).id)
    },
    /** { report }：月報（引擎判定） */
    month_settled: {
      reduce: (state, e) => void slice(state).reports.push(structuredClone(e.payload.report as MonthReport)),
      summary: (e, ctx) => reportText(ctx, e.payload.report as MonthReport),
      icon: 'wallet',
    },
  },

  commands: [
    ...incomeCommands,
    ...refundCommands,
    spendCommand,
    {
      type: 'story_pay',
      tier: 2,
      label: '付故事裡寫的錢',
      description: '舊存檔裡還在等回答的付款卡；只有系統用',
      sources: ['system'],
      unlisted: true,
      params: { kind: 'spend 或 repay', amount: '金額（元）', what: '付什麼', account: '帳戶 id', category: '類別', to: '付給誰', debt: '欠款 id', turn: '寫到它的那一輪', items: '沒付時收回的物品名稱' },
      validate: (_ctx, cmd) => (parseAmount(cmd.params.amount) === undefined ? reject('金額要是正整數（元）') : { ok: true }),
      // card：由萃取引起的後續也出確認卡（ADR 0063）
      confirm(ctx, cmd) {
        const p = cmd.params
        const amount = money(ctx, parseAmount(p.amount)!)
        const words = { card: true as const, confirmLabel: '付', declineLabel: '不付' }
        if (p.kind === 'repay') {
          const name = personName(ctx, findDebt(ctx, p.debt)?.creditor ?? '')
          return {
            title: `付款：還${name} ${amount}`,
            summary: `故事裡寫到還${name} ${amount}，要付嗎？`,
            consequences: [`付：手上的錢少 ${amount}`, '不付：不扣錢，欠款照舊'],
            unanswered: '不回答就是不付，欠款照舊',
            ...words,
          }
        }
        const what = str(p.what, WHAT_MAX)
        const short = !payCheck(ctx, parseAmount(p.amount)!, p.account).ok
        const items = itemNames(p).join('、')
        return {
          title: `付款 ${amount}${what ? `（${what}）` : ''}`,
          summary: `故事裡花了 ${amount}${what ? `（${what}）` : ''}，要付嗎？`,
          consequences: [`付：手上的錢少 ${amount}${short ? '（現在不夠，付不成）' : ''}`, items ? `不付：不扣錢，收回：${items}` : '不付：不扣錢'],
          unanswered: items ? `不回答就是不付，${items}會收回` : '不回答就是不付',
          ...words,
        }
      },
      resolve(ctx, cmd, out) {
        const p = cmd.params
        const amount = parseAmount(p.amount)!
        if (paidSince(ctx, askedEvent(ctx, (q) => q.command.id === cmd.id), p)) return void out.facts.push('這一筆已經付過了，沒有再付')
        if (p.kind === 'repay') {
          const debt = findDebt(ctx, p.debt)
          if (!debt) return void out.facts.push('那筆欠款已經不在了，沒有再付')
          const owed = Math.min(amount, debt.amount)
          const r = payCheck(ctx, owed, p.account, 'have', dataOf(ctx.world).billOrder)
          return r.ok ? payDebt(ctx, debt, owed, r.value.parts, out, p.account, true) : unpaid(ctx, p, 'short', out)
        }
        const r = payCheck(ctx, amount, p.account)
        if (r.ok) return paySpend(ctx, p, r.value.parts, out, true)
        unpaid(ctx, p, 'short', out)
        out.facts.push(`錢不夠，${str(p.what, WHAT_MAX) || '這筆'}沒有付成`)
      },
      declined(ctx, cmd, out) {
        if (!paidSince(ctx, askedEvent(ctx, (q) => q.command.id === cmd.id), cmd.params)) unpaid(ctx, cmd.params, 'declined', out)
      },
    },
    {
      type: 'charge',
      tier: 2,
      label: '扣款',
      // App 裡已經確定付得出來的動作（送禮，先問過 canPay）也用它
      afterApp: true,
      description: '系統替已經由玩家決定的事付款（押金、預付、違約金、墊付）；只有系統用',
      sources: ['system'],
      params: {
        amount: '金額（元，正整數）',
        what: '付什麼',
        category: '類別（省略：其他）',
        to: '付給誰（可省略）',
        debt: '還哪一筆欠款（欠款 id；可省略）',
        once: 'true：同一輪同一筆只記一次（可省略）',
        order: '扣款順序：bill（房租、押金這類固定支出性質）、fine（罰款）（省略：平常的花費）',
        account: '先扣哪個帳戶（帳戶 id 或名稱；可省略；沒有這個帳戶當沒寫）',
        seen: 'true：送的模組認出這是正文回頭提到、已經付過的，不扣（可省略）',
      },
      // 不是重大決定（沒有 confirm）：事情已經由玩家決定，這裡只是後果。錢不夠不拒絕，resolve 記成逾期帳單
      validate(ctx, cmd) {
        if (parseAmount(cmd.params.amount) === undefined) return reject('金額要是正整數（元）')
        return cmd.params.seen === true && !cmd.again ? named(ctx, cmd, str(cmd.params.what, WHAT_MAX) || '付款', parseAmount(cmd.params.amount)!, repeated(SAME_BEFORE)) : { ok: true }
      },
      resolve(ctx, cmd, out) {
        const p = cmd.params
        const amount = parseAmount(p.amount)!
        const what = str(p.what, WHAT_MAX) || '付款'
        const data = dataOf(ctx.world)
        const once = p.once === true
        const mark = once ? { once: true } : { charge: true }
        const debt = has(p.debt) ? findDebt(ctx, p.debt) : undefined
        // 這一輪已經用 spend、repay 付過同金額的：不再扣
        // repay 優先：它已經減過欠款
        const purpose = { what, party: partyOf(ctx, p.to) ?? debt?.creditor }
        // 決定帶出的扣款（別的模組做某個指令時接著送的；到點自動扣的沒有 parentCommandId）與 once 的。
        // 先花、後扣：這一輪打字付過、正文寫過同金額的，這次認掉它（once 的連還款也認）
        const ofDecision = !!cmd.by && !!cmd.parentCommandId
        const found = once || ofDecision ? unmatched(ctx, amount, debt, purpose).filter((e) => once || storySpend(e)) : []
        const paid = found.find((e) => e.type === 'debt_repaid') ?? found[0]
        if (paid) {
          const matched = txOf(paid).id
          // 還的就是這件事的欠款
          const linked = paid.type === 'debt_repaid' && (!!debt || !!debtOf(paid).note?.includes(what))
          // 花錢與還錢都記了同一筆：花錢那一筆退回
          const extra = linked ? found.find((e) => e.type === 'money_spent' && e.source === 'extraction') : undefined
          if (extra) ctx.emit('transaction_reverted', { tx: txOf(extra), why: `同一筆 ${money(ctx, amount)} 只扣一次` })
          // 用 spend 付的，欠款還沒跟著減：只減欠款，不記帳、不再寫一次事實
          if (debt && paid.type === 'money_spent')
            ctx.emit('debt_repaid', { debtId: debt.id, amount, cleared: amount >= debt.amount, debt: structuredClone(debt), name: personName(ctx, debt.creditor), charge: true, matched, ...purpose, ...billsBefore(ctx, debt.id) })
          else ctx.emit('payment_matched', { matched, amount, kind: paid.type === 'debt_repaid' ? 'repay' : 'spend', ...purpose, ...(linked ? { linked: true } : {}) })
          return
        }
        // 正文寫了怎麼付的（療程、課程）先扣那個帳戶；系統扣款不因帳戶寫錯而不扣
        const plan = planPay(stateOf(ctx), data, amount, findAccount(stateOf(ctx), p.account)?.id, orderFor(data, p.order, debt))
        if (plan.short > 0) {
          // 還欠款的錢付不出：欠款照舊，不另外記帳單（不然同一筆欠兩次）
          if (debt) {
            out.facts.push(`${what} ${money(ctx, amount)}：這筆還沒付出來`)
            return
          }
          const bill: Bill = { id: `bill${ctx.state.nextSeq}`, name: what, amount, due: ctx.state.time }
          ctx.emit('bill_overdue', { bill, ...mark, party: purpose.party })
          out.facts.push(`${what}付不出來，記成逾期帳單`)
          out.hooks.push({ ai: `${what}的 ${money(ctx, amount)} 還沒付`, player: `${what}付不出來` })
          overdueStress(ctx, what)
          return ofDecision ? absorbTotal(ctx, out) : undefined
        }
        const party = purpose.party
        const maybe = cmd.again ? {} : markCharge(ctx, amount, purpose)
        const tx = newTx(ctx, { amount: -amount, category: str(p.category, CATEGORY_MAX) || (debt ? '還款' : '其他'), what, ...(party ? { party } : {}), parts: plan.parts, ...shortOf(ctx, p.account, amount, plan.parts) })
        if (debt) {
          const e = ctx.emit('debt_repaid', { debtId: debt.id, amount, tx, cleared: amount >= debt.amount, debt: structuredClone(debt), name: personName(ctx, debt.creditor), ...mark, ...maybe })
          if (e.summary) out.facts.push(itemized(ctx, e.summary, tx))
          return ofDecision ? absorbTotal(ctx, out) : undefined
        }
        ctx.emit('money_spent', { tx, ...mark, ...maybe })
        out.facts.push(itemized(ctx, spentText(ctx, tx), tx))
        if (ofDecision) absorbTotal(ctx, out)
      },
    },
    {
      type: 'owe',
      tier: 2,
      label: '記欠款',
      description: '主角欠下一筆已經成立、還沒付的錢（只記欠款，不給錢也不扣錢）',
      sources: ['extraction', 'system'],
      // debt（直接更正某一筆）只給後續指令用，不列給 AI
      params: { to: '欠誰（人物 id，或店家、機構的名稱）', amount: AMOUNT_HINT, what: '為了什麼', due: '說好什麼時候還（可省略）', ...PLAN_PARAMS },
      validate(ctx, cmd) {
        const p = cmd.params
        if (parseAmount(p.amount) === undefined) return reject('金額要是正整數（元）')
        if (cmd.source === 'system' && has(p.debt)) return stateOf(ctx).debts.some((d) => d.id === str(p.debt)) ? { ok: true } : reject('沒有這筆欠款')
        if (!str(p.to)) return reject('要說欠誰')
        if (ctx.query<boolean>('core.people.isProtagonist', str(p.to))) return reject('不能欠自己錢')
        if (!str(p.what)) return reject('要說為了什麼欠的')
        // 這一輪剛借到、已經記了欠款的那一筆（AI-111 的保險）
        const amount = parseAmount(p.amount)!
        const lent = cmd.source === 'extraction' && !cmd.again ? borrowedNow(ctx, OWED, partyOf(ctx, p.to)).find((t) => t.amount === amount) : undefined
        if (lent) return named(ctx, cmd, str(p.what, WHAT_MAX) || '欠款', amount, repeated(duplicate(ctx, amount), { code: OWED, used: [lent.id] }))
        return { ok: true }
      },
      resolve(ctx, cmd) {
        const p = cmd.params
        const amount = parseAmount(p.amount)!
        const direct = cmd.source === 'system' && has(p.debt)
        const what = str(p.what, WHAT_MAX)
        const creditor = direct ? '' : partyOf(ctx, p.to)!
        const old = direct ? stateOf(ctx).debts.find((d) => d.id === str(p.debt)) : sameDebt(ctx, creditor, what)
        const given = direct ? null : planArgs(ctx, p, amount)
        // 分期的又照原來的總數、每期的數目寫一次：扣掉的不加回去
        const restated = !direct && !!old?.plan && (amount === old.plan.per || (amount === old.principal && old.amount < old.principal))
        const total = restated ? old!.amount : (given?.total ?? amount)
        const principal = restated ? old!.principal : total
        const plan = given ? { ...given.plan, ...(old?.plan ? { since: old.plan.since, ...(old.plan.last !== undefined ? { last: old.plan.last } : {}) } : {}) } : old?.plan
        const when = direct ? {} : oweDue(ctx, p.due)
        const note = when.text ? `${what}${DUE_PREFIX}${when.text}）` : old ? old.note : what
        if (plan && !old?.plan) dropSameExpense(ctx, plan.per, { creditor: old?.creditor ?? creditor, note })
        // 分期的照分期扣，不另外記還款日（寫不成日期的說法照舊接在 note）
        const due = plan ? undefined : (when.due ?? old?.due)
        if (!old) {
          const debt: Debt = { id: `debt${ctx.state.nextSeq}`, creditor, amount: total, principal: total, ...(due !== undefined ? { due } : {}), note: note!, since: ctx.state.time, noted: true, ...(plan ? { plan } : {}) }
          const like = cmd.source === 'extraction' && !cmd.again ? alikeDebt(ctx, creditor, what, amount) : undefined
          const mark: Mark = like ? { maybeSame: like.id, maybeSameWas: `${like.turn === ctx.state.turn ? '這一輪' : `第 ${like.turn} 輪`}的「${oweText(ctx, debtOf(like))}」` } : {}
          ctx.emit('debt_noted', { debt, ...mark })
          if (plan) syncPlans(ctx)
          return
        }
        // 一樣的再記一次：什麼都不做
        if (old.amount === total && old.due === due && old.note === note && JSON.stringify(old.plan) === JSON.stringify(plan)) return
        const debt: Debt = { ...structuredClone(old), amount: total, principal, ...(due !== undefined ? { due } : {}), ...(note ? { note } : {}), ...(plan ? { plan } : {}) }
        if (due !== old.due) delete debt.dueNoticed
        if (due === undefined) delete debt.due
        ctx.emit('debt_noted', { debt, before: structuredClone(old) })
        if (plan) syncPlans(ctx)
      },
    },
    {
      type: 'void_debt',
      tier: 2,
      label: '收回欠款',
      description: '不該算的欠款拿掉（只限 owe 記的；還沒答應的事先記下的、後來付清的）；只有系統用',
      sources: ['system'],
      params: { debt: '欠款 id', why: '那一行寫的原因（省略：還沒答應）' },
      validate: (ctx, cmd) => (stateOf(ctx).debts.some((d) => d.id === str(cmd.params.debt) && d.noted) ? { ok: true } : reject('沒有這筆欠款')),
      resolve(ctx, cmd) {
        const debt = stateOf(ctx).debts.find((d) => d.id === str(cmd.params.debt))!
        ctx.emit('debt_note_reverted', { debt: structuredClone(debt), why: str(cmd.params.why, NOTE_MAX) || '還沒答應' })
      },
    },
    {
      type: 'earn',
      tier: 2,
      label: '收入',
      description: '主角收到錢（打賞、工資、賣東西、別人給）',
      sources: ['intent', 'extraction', 'system', 'director'],
      params: {
        amount: AMOUNT_HINT,
        what: '什麼收入',
        account: `入哪個帳戶（帳戶 id 或「${UNSAID}」），必填：鈔票、紙紅包、信封是現金，微信、支付寶、掃碼是電子錢包，銀行到帳是銀行卡；沒寫怎麼給就填「${UNSAID}」，不要猜`,
        category: '類別',
        from: '誰給的（可省略）',
        payday: '晚給寫 true',
      },
      validate(ctx, cmd) {
        const amount = parseAmount(cmd.params.amount)
        if (amount === undefined) return reject('金額要是正整數（元）')
        if (later(cmd)) {
          const before = accruedBefore(ctx, cmd, amount)
          return before ? named(ctx, cmd, laterName(cmd), amount, before) : { ok: true }
        }
        const dup = earnedBefore(ctx, cmd, amount)
        if (dup) return named(ctx, cmd, str(cmd.params.what, WHAT_MAX) || '收入', amount, dup)
        const { acc } = receiving(ctx, cmd.source, cmd.params.account, earnAccount(ctx, cmd.source))
        if (!acc.ok) return reject(acc.reason)
        if (overflows(ctx, amount)) return reject('金額太大，超出能記錄的範圍')
        return { ok: true }
      },
      resolve(ctx, cmd, out) {
        const p = cmd.params
        const amount = parseAmount(p.amount)!
        // 說好跟薪水一起發：記進待發薪水，發薪日才入帳
        if (later(cmd)) return void ctx.dispatch('accrue_wage', { ref: `${LATER_REF}${nameKey(laterName(cmd))}`, name: laterName(cmd), amount })
        const { acc, unsaid } = receiving(ctx, cmd.source, p.account, earnAccount(ctx, cmd.source))
        if (!acc.ok || !acc.value) throw new Error('沒有這個帳戶')
        const party = partyOf(ctx, p.from)
        const tx = newTx(ctx, { amount, category: str(p.category, CATEGORY_MAX) || '收入', what: str(p.what, WHAT_MAX), ...(party ? { party } : {}), parts: [{ account: acc.value.id, amount }], ...(unsaid ? { unsaid } : {}) })
        ctx.emit('money_earned', { tx })
        out.facts.push(earnedLine(ctx, tx))
      },
    },
    {
      type: 'transfer',
      tier: 1,
      label: '轉帳',
      description: '在自己的帳戶之間轉錢（例：從銀行卡轉到現金）',
      params: { from: '從哪個帳戶（帳戶 id）', to: '轉到哪個帳戶（帳戶 id）', amount: '金額（元）' },
      validate(ctx, cmd) {
        const st = stateOf(ctx)
        const from = findAccount(st, cmd.params.from)
        const to = findAccount(st, cmd.params.to)
        if (!from || !to) return reject('沒有這個帳戶')
        if (from.id === to.id) return reject('要轉到不同的帳戶')
        const amount = parseAmount(cmd.params.amount)
        if (amount === undefined) return reject('金額要是正整數（元）')
        if (from.balance < amount) return reject(`錢不夠（${from.name}只有 ${money(ctx, from.balance)}）`)
        return { ok: true }
      },
      resolve(ctx, cmd, out) {
        const st = stateOf(ctx)
        const from = findAccount(st, cmd.params.from)!
        const to = findAccount(st, cmd.params.to)!
        const amount = parseAmount(cmd.params.amount)!
        const tx = newTx(ctx, {
          amount: 0,
          category: TRANSFER_CATEGORY,
          what: `${from.name}轉到${to.name}`,
          parts: [
            { account: from.id, amount: -amount },
            { account: to.id, amount },
          ],
          ...(cmd.source === 'ui' && has(cmd.params.of) ? { of: str(cmd.params.of) } : {}),
        })
        const e = ctx.emit('money_transferred', { from: from.id, to: to.id, amount, txId: tx.id, tx })
        if (e.summary) out.facts.push(e.summary)
      },
    },
    {
      type: 'pay_bill',
      tier: 1,
      label: '繳帳單',
      description: '付清一筆逾期的帳單',
      params: { bill: '逾期帳單的 id 或名稱（見狀態區的「逾期」）', account: PAY_ACCOUNT_HINT },
      validate(ctx, cmd) {
        const bill = findBill(ctx, cmd.params.bill)
        if (!bill) return reject('沒有這筆逾期的帳單')
        const r = payCheck(ctx, bill.amount, cmd.params.account, 'diff', dataOf(ctx.world).billOrder)
        return r.ok ? { ok: true } : reject(r.reason)
      },
      resolve: resolvePayBill,
    },
    {
      type: 'borrow',
      tier: 1,
      label: '借錢',
      description: '主角向某個人或貸款公司借錢（對方還沒答應的，肯不肯由引擎判定）',
      // 借到手的先記：同一批寫成收入、欠款的排在後面，才認得出是同一筆
      early: true,
      sources: ['ui', 'intent', 'extraction'],
      params: {
        from: '向誰借（人物 id 或名字；貸款公司沒有人名的寫它的名稱）',
        amount: '金額（元）',
        agreed:
          '對方在前面的正文裡已經答應借這筆錢（含把借款合約推過來、說好幾點到帳），而且主角要的沒有超過答應的金額時寫 true；' +
          '還沒答應、只是主角開口借、對方說要考慮或拒絕過、主角要的比答應的多，都省略',
        due: '說好什麼時候還（第幾天或日期，可省略）',
        note: '一句說明：利息等條件（可省略）',
        ...PLAN_PARAMS,
        account: `入哪個帳戶（帳戶 id 或「${UNSAID}」），必填，照前面正文說好的怎麼給：微信、支付寶轉的是電子錢包，其他轉帳、說好到帳的是銀行卡，當面給現金是現金；沒說就填「${UNSAID}」`,
      },
      validate(ctx, cmd) {
        const agreed = agreedOf(cmd)
        const who = lender(ctx, cmd.params.from)
        if (!who.ok) return reject(who.reason)
        const amount = parseAmount(cmd.params.amount)
        if (amount === undefined) return reject('金額要是正整數（元）')
        // 已經談好的還款方式看不懂的（每月 6 號）寫進 note，不因此借不到
        const due = dueArg(ctx, cmd.params.due)
        if (!agreed && !due.ok) return reject(due.reason)
        const { acc } = receiving(ctx, cmd.source, cmd.params.account, cashAccount)
        if (!acc.ok) return reject(acc.reason)
        if (overflows(ctx, amount)) return reject('金額太大，超出能記錄的範圍')
        return { ok: true }
      },
      // 借錢一律是重大決定（01 章 §3.6）：玩家自己說的直接執行
      confirm(ctx, cmd) {
        const who = lender(ctx, cmd.params.from)
        const amount = parseAmount(cmd.params.amount)
        if (!who.ok || amount === undefined) return null
        const given = planArgs(ctx, cmd.params, amount, !ctx.entities.find('npc', who.value.id).length)
        const due = given ? { ok: false as const } : dueArg(ctx, cmd.params.due)
        const installments = given ? [`分期每期 ${money(ctx, given.plan.per)}${given.total > amount ? `，一共要還 ${money(ctx, given.total)}` : ''}，${given.plan.wage ? '從薪水扣' : '從帳戶扣'}`] : []
        // 同一個決定認的是標題：前幾輪借過同樣的錢，這一次是第幾次（同一輪的兩筆標題一樣，仍只記一次）
        const nth = borrowedBefore(ctx, who.value.id, amount).length
        const title = `向${who.value.name}借 ${money(ctx, amount)}${nth ? `（第 ${nth + 1} 次）` : ''}`
        return {
          title,
          summary: `${title}${due.ok && due.value !== undefined ? `，說好${dueWord(ctx, due.value)}還` : ''}`,
          consequences: [`欠${who.value.name} ${money(ctx, given?.total ?? amount)}`, ...installments],
        }
      },
      resolve(ctx, cmd, out) {
        const p = cmd.params
        const agreed = agreedOf(cmd)
        const who = lender(ctx, p.from)
        const amount = parseAmount(p.amount)
        const strict = agreed ? undefined : dueArg(ctx, p.due)
        const { acc, unsaid } = receiving(ctx, cmd.source, p.account, cashAccount)
        if (!who.ok || amount === undefined || (strict && !strict.ok) || !acc.ok || !acc.value) throw new Error('借錢的參數不對')
        const when: { due?: number; text?: string } = strict?.ok ? { due: strict.value } : oweDue(ctx, p.due)
        // 出了確認卡、玩家按了確認的照借
        if (!askedEvent(ctx, (q) => q.command.id === cmd.id) && refuses(ctx, cmd, who.value.id, amount)) {
          const e = ctx.emit('borrow_refused', { from: who.value.id, amount, name: who.value.name })
          const no = e.summary ?? `${who.value.name}不肯借 ${money(ctx, amount)}`
          out.facts.push(no)
          out.hooks.push({ ai: '被拒絕了：正文寫對方怎麼拒絕', player: no })
          return
        }
        const note = [str(p.note, NOTE_MAX), when.text ? `還款：${when.text}` : ''].filter(Boolean).join('；')
        // 向公司借的分期沒說怎麼扣的，扣銀行卡
        const company = !ctx.entities.find('npc', who.value.id).length
        const given = planArgs(ctx, p, amount, company)
        const due = given ? undefined : when.due
        const debt: Debt = { id: `debt${ctx.state.nextSeq}`, creditor: who.value.id, amount: given?.total ?? amount, principal: amount, ...(due !== undefined ? { due } : {}), ...(note ? { note } : {}), since: ctx.state.time, ...(given ? { plan: given.plan } : {}) }
        if (given) dropSameExpense(ctx, given.plan.per, debt)
        const tx = newTx(ctx, { amount, category: '借款', what: `向${who.value.name}借錢`, party: who.value.id, parts: [{ account: acc.value.id, amount }], ...(unsaid ? { unsaid } : {}) })
        const like = cmd.source === 'extraction' && !cmd.again ? loanAlike(ctx, who.value.id, amount) : undefined
        ctx.emit('debt_added', { debt, tx, name: who.value.name, ...(like ? markOf(ctx, like, amount) : {}) })
        out.facts.push(borrowText(ctx, who.value.name, debt, tx))
        if (given) syncPlans(ctx)
      },
    },
    {
      type: 'repay',
      tier: 1,
      label: '還錢',
      description: '還狀態區「欠款」裡有的那筆、付尾款（欠人、欠店家的都算；還清或還一部分）；「欠款」裡沒有、玩家說要還的，照他說的金額用 spend，what 寫「還〈名字〉」',
      params: { debt: '欠款的 id 或債主的名字（見狀態區的「欠款」）', amount: '還多少（元，省略：全部還清）', account: PAY_ACCOUNT_HINT },
      validate(ctx, cmd) {
        const debt = findDebt(ctx, cmd.params.debt)
        // 和 spend 一樣：這一輪 charge 的 once 先扣了同金額的錢，萃取的還錢不再記（欠款可能已經被那次扣款清掉，所以排在找欠款前面）
        const paid = has(cmd.params.amount) ? parseAmount(cmd.params.amount) : undefined
        const charged = cmd.source === 'extraction' && !cmd.again && paid !== undefined ? alreadyCharged(ctx, 'repay', paid, debt) : null
        const line = (sum: number, r: ValidationResult) => named(ctx, cmd, `還${debt ? personName(ctx, debt.creditor) : str(cmd.params.debt, PARTY_MAX)}`, sum, r)
        if (charged) return line(paid!, alreadyRecorded(ctx, paid!, charged))
        // 分期自動扣過的那一期，正文又寫成還錢
        const ofPlan = (d: Debt) => d.id === debt?.id || personName(ctx, d.creditor) === personName(ctx, partyOf(ctx, cmd.params.debt) ?? '')
        if (cmd.source === 'extraction' && !cmd.again && paid !== undefined && planTaken(ctx, paid, ofPlan)) return line(paid, repeated(taken(ctx, paid)))
        if (!debt) {
          const as = repayAsSpend(ctx, cmd)
          if (!as) return reject('沒有這筆欠款')
          return as.repeated && !cmd.again ? line(paid!, repeated(duplicate(ctx, paid!))) : spendCommand.validate!(ctx, as.cmd)
        }
        // 玩家打字回答還款卡、同一批又送了這筆還款
        const twice = Math.min(paid ?? debt.amount, debt.amount)
        if (cmd.source === 'intent' && cardPaid(ctx, twice, (e) => e.type === 'debt_repaid' && debtOf(e).id === debt.id)) return line(twice, repeated(duplicate(ctx, twice)))
        const amount = has(cmd.params.amount) ? parseAmount(cmd.params.amount) : debt.amount
        if (amount === undefined) return reject('金額要是正整數（元）')
        const eff = Math.min(amount, debt.amount)
        // 那筆錢已經寫成花費付掉了：只減欠款，不用再付得出
        if (spentToRepay(ctx, eff, debt)) return { ok: true }
        if (cmd.source === 'extraction' && !cmd.again) {
          const done = settledByCard(ctx, eff, { what: `還${personName(ctx, debt.creditor)}`, party: debt.creditor })
          if (done) return line(eff, done)
        }
        // 正文寫的大額還款錢不夠不擋：記成沒有付成（resolve）
        if (!(cmd.source === 'extraction' && repayDraft(ctx, cmd.params))) {
          const r = payCheck(ctx, eff, cmd.params.account, 'have', dataOf(ctx.world).billOrder)
          if (!r.ok) return reject(r.reason)
        }
        if (eff !== amount) return { ok: false, severity: 'clamp', reason: '最多還到還清', fixed: { ...cmd, params: { ...cmd.params, debt: debt.id, amount: eff } } }
        return { ok: true }
      },
      confirm(ctx, cmd) {
        const as = repayAsSpend(ctx, cmd)
        return as ? spendCommand.confirm!(ctx, as.cmd) : repayDraft(ctx, cmd.params)
      },
      resolve(ctx, cmd, out) {
        const as = repayAsSpend(ctx, cmd)
        if (as) return spendCommand.resolve(ctx, as.cmd, out)
        const debt = findDebt(ctx, cmd.params.debt)!
        const amount = Math.min(has(cmd.params.amount) ? (parseAmount(cmd.params.amount) ?? debt.amount) : debt.amount, debt.amount)
        const spent = spentToRepay(ctx, amount, debt)
        if (spent)
          return void ctx.emit('debt_repaid', { debtId: debt.id, amount, cleared: amount >= debt.amount, debt: structuredClone(debt), name: personName(ctx, debt.creditor), matched: txOf(spent).id, what: `還${personName(ctx, debt.creditor)}`, party: debt.creditor, ...billsBefore(ctx, debt.id) })
        const acc = payCheck(ctx, amount, cmd.params.account, 'have', dataOf(ctx.world).billOrder)
        const mark = cmd.source === 'extraction' && !cmd.again ? markSpend(ctx, amount, { what: `還${personName(ctx, debt.creditor)}`, party: debt.creditor }) : {}
        if (acc.ok) return payDebt(ctx, debt, amount, acc.value.parts, out, cmd.params.account, false, mark)
        if (cmd.source !== 'extraction') throw new Error(acc.reason)
        shortNow(ctx, cmd, { kind: 'repay', debt: debt.id, amount, account: cmd.params.account }, out)
      },
    },
    {
      type: 'add_expense',
      tier: 2,
      label: '新的固定支出',
      description: '主角有了新的固定支出（月費、訂閱、房租）',
      sources: ['intent', 'extraction', 'system', 'director'],
      params: {
        name: '名稱（例：健身房月費）',
        amount: '每期的金額（元）',
        every: '多久一次（day、week、month）',
        dueDay: '每月幾號扣（1 到 31，月底寫 -1；每月以外的省略）',
        account: '從哪個帳戶扣（帳戶 id；省略：銀行卡）',
        category: '類別（住、通訊、娛樂……）',
      },
      validate(ctx, cmd) {
        const p = cmd.params
        if (!str(p.name)) return reject('缺少名稱')
        if (parseAmount(p.amount) === undefined) return reject('金額要是正整數（元）')
        const every = everyOf(p.every)
        if (!every) return reject('要寫多久扣一次（每天、每週、每月）')
        if (every === 'month' && has(p.dueDay) && !(Number.isInteger(Number(p.dueDay)) && ((Number(p.dueDay) >= 1 && Number(p.dueDay) <= 31) || Number(p.dueDay) === -1))) return reject('每月幾號要是 1 到 31（月底寫 -1）')
        const acc = accountArg(ctx, p.account, (st) => st.accounts.find((a) => a.kind === 'bank') ?? st.accounts[0])
        if (!acc.ok) return reject(acc.reason)
        const name = str(p.name, NAME_MAX)
        if (stateOf(ctx).expenses.some((e) => e.name === name)) return reject(`已經有「${name}」這筆固定支出`)
        if (cmd.source !== 'system' && !cmd.again && isInstallment(ctx, name, parseAmount(p.amount)!)) return repeated('這是分期付款，照欠款扣，沒有另外記固定支出')
        // 系統參數：只有系統送的才算（其他來源的忽略）；start 要是遊戲時間的整數（結構：不溢位）
        if (cmd.source === 'system' && has(p.start) && !(typeof p.start === 'number' && isGameTime(p.start))) return reject('開始扣款的時間要是遊戲時間的整數')
        return { ok: true }
      },
      resolve(ctx, cmd, out) {
        const p = cmd.params
        const every = everyOf(p.every)!
        const acc = accountArg(ctx, p.account, (st) => st.accounts.find((a) => a.kind === 'bank') ?? st.accounts[0])
        if (!acc.ok || !acc.value) throw new Error('沒有這個帳戶')
        const today = calendarDate(ctx.world.calendar, ctx.state.time)
        const dueDay = every === 'month' ? (has(p.dueDay) ? Number(p.dueDay) : (today.day ?? ((dayNumberOf(ctx.state.time) - 1) % 30) + 1)) : undefined
        // 系統參數（locked、ref、start）：只有系統送的才存，其他來源的一律忽略（INV-70）
        const sys = cmd.source === 'system'
        const ref = sys ? str(p.ref, REF_MAX) : ''
        const expense: Expense = {
          id: `exp${ctx.state.nextSeq}`,
          name: str(p.name, NAME_MAX),
          amount: parseAmount(p.amount)!,
          every,
          ...(dueDay !== undefined ? { dueDay } : {}),
          account: acc.value.id,
          ...(str(p.category, CATEGORY_MAX) ? { category: str(p.category, CATEGORY_MAX) } : {}),
          ...(sys && p.locked === true ? { locked: true } : {}),
          ...(ref ? { ref } : {}),
          ...(sys && typeof p.start === 'number' && isGameTime(p.start) ? { start: p.start } : {}),
          since: ctx.state.time,
        }
        const e = ctx.emit('expense_added', { expense })
        if (e.summary) out.facts.push(e.summary)
      },
    },
    {
      type: 'remove_expense',
      tier: 1,
      label: '取消固定支出',
      description: '取消一筆固定支出（退訂、停掉）',
      params: { expense: '固定支出的 id 或名稱（見狀態區的「固定支出」）' },
      validate(ctx, cmd) {
        const e = findExpense(ctx, cmd.params.expense)
        if (!e) return reject('沒有這筆固定支出')
        if (e.locked) return reject(`${e.name}要等相關的事結束才會停`)
        return { ok: true }
      },
      resolve(ctx, cmd, out) {
        const expense = findExpense(ctx, cmd.params.expense)!
        const e = ctx.emit('expense_removed', { expense: structuredClone(expense) })
        if (e.summary) out.facts.push(e.summary)
      },
    },
    {
      type: 'end_expense',
      tier: 2,
      label: '停掉固定支出',
      description: '系統停掉某件事（合約、租約）開的固定支出，包括鎖住的；沒有這個 ref 時什麼都不做；只有系統用',
      sources: ['system'],
      params: { ref: '開這些固定支出的東西（合約 id 等）' },
      // 找不到 ref 不是錯：合約結束時一律送來（開局的合約不知道有沒有開過支出），沒有就不做事。只擋沒寫 ref
      validate: (ctx, cmd) => (str(cmd.params.ref) ? { ok: true } : reject('沒有指定要停的固定支出')),
      resolve(ctx, cmd, out) {
        const ref = str(cmd.params.ref)
        for (const expense of stateOf(ctx).expenses.filter((e) => e.ref === ref)) {
          const e = ctx.emit('expense_removed', { expense: structuredClone(expense) })
          if (e.summary) out.facts.push(e.summary)
        }
      },
    },
    {
      type: 'set_lifestyle',
      tier: 1,
      label: '生活檔次',
      description: '主角改變生活的方式（吃得好一點、改搭計程車、開始省吃儉用）',
      sources: ['ui', 'intent'],
      params: { category: '生活類別（id 或名稱，見狀態區的「可選的生活檔次」）', tier: '檔次（id 或名稱）' },
      validate(ctx, cmd) {
        const r = findTier(ctx, cmd.params.category, cmd.params.tier)
        if (!r.ok) return reject(r.reason)
        if (stateOf(ctx).lifestyle[r.category] === r.tier.id) return moot('已經是這個檔次')
        return { ok: true }
      },
      resolve(ctx, cmd, out) {
        const r = findTier(ctx, cmd.params.category, cmd.params.tier)
        if (!r.ok) throw new Error(r.reason)
        const e = ctx.emit('lifestyle_set', { category: r.category, tier: r.tier.id, previous: stateOf(ctx).lifestyle[r.category] ?? '' })
        if (e.summary) out.facts.push(e.summary)
      },
    },
  ],

  ticks: [
    { id: 'economy.daily', interval: 'day', run: (ctx, span, out) => dailyRun(ctx, span, out) },
    { id: 'economy.monthly', interval: 'month', run: (ctx, span) => monthlyRun(ctx, span) },
  ],

  prompt: [
    { id: 'economy.state', title: '經濟', tasks: ['narration'], placement: 'state', order: 25, render: (ctx) => stateLines(ctx, false).join('\n') },
    { id: 'economy.state.ids', title: '經濟', tasks: ['intent', 'extraction'], placement: 'state', order: 25, render: (ctx) => stateLines(ctx, true).join('\n') },
    { id: 'economy.booked', title: '最近幾輪記過的帳', tasks: ['extraction'], group: 'deals', placement: 'state', order: 25, render: bookedLines },
    { id: 'economy.unpaid', title: '沒有付成', tasks: ['narration', 'extraction'], placement: 'state', order: 26, render: unpaidLines },
    advancePrompt,
    paidPrompt,
    incomePrompt,
  ],

  extraction: [
    {
      id: 'economy',
      segment: 'events',
      text: '只記主角自己付的錢。同行的人自己掃碼、刷卡付的不記。這一輪付的、剛買完拎在手上的都記；聊天時提起以前花過、賺過的（「早上在車站買了份盒飯，二十八塊」）是往事，不記。主角花錢、收錢時用 spend、earn 記（金額照正文；account 一定要填（掃碼、手機支付是電子錢包，刷卡、轉帳是銀行卡，付現、收現是現金）：付錢沒寫怎麼付的，挑合理、餘額夠的；收錢沒寫怎麼給的填「沒說」，不要猜；正文寫主角付了錢的，金額再小也記：車費、印費、早餐攤的豆漿這類），what 與 to、from 要寫清楚方向：付款（買東西、付費）、借出（主角借錢給別人：用 spend，what 寫「借給〈名字〉」）、還款（主角還別人：狀態區「欠款」有這筆用 repay，沒有的用 spend，what 寫「還〈名字〉」；別人還主角用 earn，what 寫「〈名字〉還款」）、贈與（主角送別人錢用 spend，別人送主角用 earn）。借入（對方答應、主角也借了）用 borrow，錢由它入帳，不另外送 earn、owe。' +
        '已經買了、做了、成立的事，正文寫明還沒付、分期、先欠著或別人先墊的，用 owe 記：to 欠誰（人物 id，或店家、機構的名稱）、amount 還欠多少（總價減掉已經付的，一個數字；分期的照 per、times、via 填，手續費不加進 amount）、what 為了什麼、due 說好什麼時候還（沒說就省略）。已經在「欠款」裡的同一筆不要再記。用 owe 記了的分期，不要再用 add_expense 記每期的扣款。' +
        '錢的收支、借還都用指令記，不寫成已知事實。新的月費、訂閱用 add_expense。',
    },
  ],

  // 分頁（ADR 0035）：狀態欄群組與帳務面板都在「經濟」
  tabs: [{ id: 'money', title: '經濟', icon: 'wallet', order: 20 }],

  status: [
    {
      id: ECONOMY_ID,
      title: '經濟',
      icon: 'wallet',
      order: 20,
      tab: 'money',
      panel: 'economy.finance',
      render(ctx) {
        const st = stateOf(ctx)
        const data = dataOf(ctx.world)
        const band = wealthLabel(data, totalBalance(st))
        const items: StatusItem[] = [{ label: '錢', text: `${money(ctx, totalBalance(st))}${band ? `｜${band}` : ''}` }]
        if (st.bills.length) items.push({ label: '逾期', text: st.bills.map((b) => `${b.name} ${money(ctx, b.amount)}`).join('、'), hint: '到帳務面板付清' })
        items.push(...incomeStatus(ctx))
        if (st.debts.length) items.push({ label: '欠款', text: st.debts.map((d) => `${personName(ctx, d.creditor)} ${money(ctx, d.amount)}`).join('、') })
        return items
      },
    },
  ],

  panels: [
    {
      id: 'economy.finance',
      title: '帳務',
      icon: 'wallet',
      toolbar: true,
      order: 20,
      tab: 'money',
      render: (ctx) => financeSections(ctx),
      badge: (ctx) => moneyNotices(ctx).length,
    },
  ],

  contributes: {
    notices: (ctx) => moneyNotices(ctx),
    /** 還沒還清的欠款（ADR 0068）：正文回頭提到時不再記一次 */
    standing: (ctx) => stateOf(ctx).debts.map((d) => ({ id: d.id, what: '欠款', who: personName(ctx, d.creditor), amount: money(ctx, d.amount), ...(d.note ? { note: d.note } : {}) })),
    /** relations 收集：欠這個人的錢 → 一句把柄與人情 */
    leverage(ctx, npcId) {
      const owed = stateOf(ctx)
        .debts.filter((d) => d.creditor === npcId)
        .reduce((n, d) => n + d.amount, 0)
      return owed > 0 ? `你欠${personName(ctx, String(npcId))} ${money(ctx, owed)}` : null
    },
    /** body 收集：目前各檔次的恢復倍率相乘 */
    staminaRecovery(ctx) {
      const tiers = currentTiers(stateOf(ctx), dataOf(ctx.world)).filter((x) => x.tier.recovery !== undefined && x.tier.recovery !== 1)
      if (!tiers.length) return null
      const factor = Math.round(tiers.reduce((n, x) => n * x.tier.recovery!, 1) * 10000) / 10000
      return factor === 1 ? null : { factor, why: tiers.map((x) => x.tier.name).join('、') }
    },
  },

  memory: [
    {
      id: 'economy.memory',
      collect(ctx) {
        const st = stateOf(ctx)
        const items: MemoryItem[] = []
        for (const d of st.debts) {
          items.push({
            id: `economy:debt:${d.id}:${d.amount}`,
            kind: 'debt',
            text: `欠${personName(ctx, d.creditor)}${money(ctx, d.amount)}${d.note ? `（${d.note}）` : ''}，${formatMemoryDay(ctx.world.calendar, d.since)}${d.noted ? '記下' : '借的'}${d.due !== undefined ? `，說好${formatMemoryDay(ctx.world.calendar, d.due)}還` : ''}`,
            importance: 3,
            time: d.since,
            // 店家、機構只是名稱，不是人物
            entities: ctx.entities.find('npc', d.creditor).some((x) => x.id === d.creditor) ? [d.creditor] : [],
          })
        }
        for (const r of st.reports) items.push({ id: `economy:month:${r.id}`, kind: 'report', text: reportText(ctx, r), importance: 2, time: r.at })
        return items
      },
    },
  ],

  queries: {
    ...incomeQueries,
    /** 餘額：給帳戶 id 時是那個帳戶，省略時全部 */
    balance(ctx, account) {
      const st = stateOf(ctx)
      if (!has(account)) return totalBalance(st)
      return findAccount(st, account)?.balance ?? 0
    },
    accounts: (ctx) => structuredClone(stateOf(ctx).accounts),
    bills: (ctx) => structuredClone(stateOf(ctx).bills),
    debts: (ctx) => structuredClone(stateOf(ctx).debts),
    /** (人物 id[], 時間) → 這些人在那之後付給主角、不是系統記的收入合計 */
    receivedFrom(ctx, ids, since) {
      const want = new Set((Array.isArray(ids) ? ids : []).map(String))
      const theirs = ctx.state.events.filter((e) => e.type === 'money_earned' && e.source !== 'system')
      return liveIncome(ctx, theirs).reduce((n, t) => (t.party && want.has(t.party) && t.at >= Number(since) ? n + t.amount : n), 0)
    },
    /** (金額, { what, to }) → 前幾輪的花費裡是不是已經付過這筆（課程、療程扣款前問） */
    paidAlready(ctx, amount, about) {
      const a = parseAmount(amount)
      const { what, to } = (about ?? {}) as { what?: unknown; to?: unknown }
      return a !== undefined && paidAlready(ctx, a, { what: str(what, WHAT_MAX), party: partyOf(ctx, to) })
    },
    /**
     * (事件 id) → 那個決定扣錢時錢不夠：實際付了多少、還欠多少（給人看的一句）；都付清了是 null。
     * 簽約、療程、解約的通知寫這一句（ADR 0068）
     */
    shortfall(ctx, eventId) {
      const at = ctx.state.events.find((e) => e.id === eventId)
      if (!at) return null
      const key = decisionOf(at)
      const paid = { owed: 0, done: 0 }
      for (const e of ctx.state.events) {
        if (e.turn !== at.turn || !decided(e) || decisionOf(e) !== key) continue
        const amount = e.payload.matched !== undefined ? Number(e.payload.amount) : (paidAmount(ctx, e) ?? 0)
        if (e.type === 'bill_overdue') paid.owed += amount
        else paid.done += amount
      }
      return paid.owed ? `錢不夠，實際付了 ${money(ctx, paid.done)}，還欠 ${money(ctx, paid.owed)}（記成逾期帳單）` : null
    },
    /** 欠某個人物的總額 */
    debtsTo: (ctx, npc) => stateOf(ctx).debts.filter((d) => d.creditor === npc).reduce((n, d) => n + d.amount, 0),
    /** 下一筆要扣款的固定支出（時間最近的） */
    nextBill(ctx) {
      const cal = ctx.world.calendar
      let best: { name: string; amount: number; due: number } | null = null
      for (const e of stateOf(ctx).expenses) {
        const T = nextDue(cal, e, ctx.state.time)
        if (T !== undefined && !leaseOver(ctx, e, T) && (!best || T < best.due)) best = { name: e.name, amount: e.amount, due: T }
      }
      return best
    },
    /** 資產的檔位字（現金＋帳戶的總額） */
    wealth: (ctx) => wealthLabel(dataOf(ctx.world), totalBalance(stateOf(ctx))),
    /** 每天的生活費 */
    dailyLiving: (ctx) => livingPerDay(stateOf(ctx), dataOf(ctx.world)),
    /** 給人看的金額（別的模組寫金額時用） */
    format: (ctx, n) => money(ctx, Number(n)),
    /**
     * 付不付得起（商店下單前先問；唯讀）：null＝付得起；否則是給人看的理由，和 `spend` 送同樣參數時被拒絕的理由相同。
     * 參數：金額（元）、帳戶 id（省略：照 spend 的付款順序）。檢查直接用 parseAmount 與 payCheck，不另寫一套
     */
    canPay(ctx, amount, account) {
      const n = parseAmount(amount)
      if (n === undefined) return '金額要是正整數（元）'
      const r = payCheck(ctx, n, account)
      return r.ok ? null : r.reason
    },
    /** 現在送 once 的 charge 付不付得出（這一輪已經用 spend、repay 付過同一筆的也算）。what、to 和要送的 charge 一樣。唯讀；false 時會記成帳單或照舊欠著 */
    chargeable(ctx, amount, debtId, what, to) {
      const n = parseAmount(amount)
      if (n === undefined) return false
      const debt = has(debtId) ? findDebt(ctx, debtId) : undefined
      const purpose = has(what) ? { what: str(what, WHAT_MAX), party: partyOf(ctx, to) ?? debt?.creditor } : undefined
      return unmatched(ctx, n, debt, purpose).length > 0 || planPay(stateOf(ctx), dataOf(ctx.world), n).short === 0
    },
    /** 大額門檻（元）：世界包的 majorAmount；沒有設定時 null（大額交易的確認見 01 章 §3.6） */
    majorAmount: (ctx) => dataOf(ctx.world).majorAmount,
  },
}
