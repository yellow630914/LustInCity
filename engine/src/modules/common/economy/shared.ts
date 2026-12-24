// economy 兩邊（index.ts 與 income.ts）共用的小工具：參數的整理、記帳、帳戶。

import type { GameEvent, GameState, ModuleContext, UndoRefusal, ValidationResult } from '../../../kernel'
import { clipText, echo } from '../../../kernel'
import { dataOf, formatMoney } from './data'
import { findAccount, stateOf } from './rules'
import { ECONOMY_ID, type Account, type EconomyState, type ExpenseEvery, type Transaction } from './types'

/** 付錢指令的帳戶參數（意圖解析與萃取都看得到） */
export const PAY_ACCOUNT_HINT = '哪個帳戶付（帳戶 id，見狀態區），必填：照說的付法（付現是現金、掃碼是電子錢包、刷卡轉帳是銀行卡）；沒說就挑合理、餘額夠的'
/** 收錢的帳戶參數可以填的「沒說」（使用者決定 2026-12-24） */
export const UNSAID = '沒說'
/** 文字欄位的長度安全網（要寫短寫在提示詞；ADR 0021） */
export const NAME_MAX = 40
export const NOTE_MAX = 80

export const EVERY_WORD: Record<ExpenseEvery, string> = { day: '每天', week: '每週', month: '每月' }

export const str = (v: unknown, max?: number): string => {
  const s = typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : ''
  return max ? clipText(s, max) : s
}
export const has = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== ''
export const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })

/** 金額：正整數的元（AI 寫的小數四捨五入；逗號與貨幣符號略過）。看不懂、不是正的、不是安全整數時回傳 undefined */
export function parseAmount(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/[,，\s¥￥$元]/g, '')) : NaN
  if (!Number.isFinite(n)) return undefined
  const r = Math.round(n)
  return r >= 1 && Number.isSafeInteger(r) ? r : undefined
}

export const everyOf = (v: unknown): ExpenseEvery | undefined => {
  const t = str(v).toLowerCase()
  if (['day', 'daily', '每天', '每日', '天', '日'].includes(t)) return 'day'
  if (['week', 'weekly', '每週', '每周', '週', '周'].includes(t)) return 'week'
  if (['month', 'monthly', '每月', '月'].includes(t)) return 'month'
  return undefined
}

export const money = (ctx: ModuleContext, n: number) => formatMoney(dataOf(ctx.world), n)
export const slice = (state: GameState) => state.modules[ECONOMY_ID] as EconomyState
export const txOf = (e: GameEvent) => e.payload.tx as Transaction
export const accountName = (ctx: ModuleContext, id: string) => stateOf(ctx).accounts.find((a) => a.id === id)?.name ?? id
export function personName(ctx: ModuleContext, id: string): string {
  const person = ctx.query<string>('core.people.label', id)
  if (person) return person
  // AI 有時把店家、公司寫成組織的 id
  const org = ctx.query<{ id: string; name: string } | null>('organization.get', id)
  return org?.id === id ? org.name : id
}

export type Arg<T> = { ok: true; value: T } | { ok: false; reason: string }

/** 帳戶參數：沒寫 → 用 fallback（可以是 undefined）；寫了找不到 → 拒絕 */
export function accountArg(ctx: ModuleContext, raw: unknown, fallback?: (st: EconomyState) => Account | undefined): Arg<Account | undefined> {
  const st = stateOf(ctx)
  if (!has(raw)) return { ok: true, value: fallback?.(st) }
  const a = findAccount(st, raw)
  return a ? { ok: true, value: a } : { ok: false, reason: `沒有「${echo(raw)}」這個帳戶` }
}

// ---- reducer 的共用部分 ----

const clampBalance = (n: number) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, n))

function applyParts(st: EconomyState, parts: Transaction['parts'], sign: 1 | -1) {
  for (const p of parts) {
    const a = st.accounts.find((x) => x.id === p.account)
    if (a) a.balance = clampBalance(a.balance + sign * p.amount)
  }
}
/** 明細裡實際記的那一筆（餘額到上限時比原本的金額少）；明細沒有時照原本的 */
const bookedOf = (st: EconomyState, tx: Transaction) => st.ledger.find((x) => x.id === tx.id) ?? tx

/** 一筆收支生效：各帳戶改餘額、明細加一筆（INV-46：餘額夾在 0 與能記錄的上限之間，夾掉的部分明細也不記） */
export function book(st: EconomyState, tx: Transaction) {
  let lost = 0
  const parts = tx.parts.map((p) => {
    const a = st.accounts.find((x) => x.id === p.account)
    if (!a) return { ...p }
    const before = a.balance
    a.balance = clampBalance(before + p.amount)
    lost += p.amount - (a.balance - before)
    return { ...p, amount: a.balance - before }
  })
  st.ledger.push({ ...structuredClone(tx), parts, amount: tx.amount - lost })
}
/** 一筆收支撤回：各帳戶反向、明細移除 */
export function unbook(st: EconomyState, tx: Transaction) {
  const booked = bookedOf(st, tx)
  // 退掉過的只撤還沒退回的部分
  applyParts(st, [...booked.parts, ...(booked.refunded?.parts ?? [])], -1)
  st.ledger = st.ledger.filter((x) => x.id !== tx.id)
}
export const REFUNDED = '這一筆已經退掉了，要改回來到帳務的交易紀錄按「取消退款」'
/** 撤回之後每個帳戶的餘額還是 0 以上；不然這個事件不能撤銷，回傳理由 */
export function revertable(ctx: ModuleContext, tx: Transaction): true | UndoRefusal {
  const st = stateOf(ctx)
  // 系統認出是同一筆、已經退回的
  if (!st.ledger.some((x) => x.id === tx.id)) return '這一筆已經退回了'
  if (bookedOf(st, tx).refunded) return REFUNDED
  const short = bookedOf(st, tx).parts.find((p) => {
    const a = st.accounts.find((x) => x.id === p.account)
    return a && (a.balance - p.amount < 0 || a.balance - p.amount > Number.MAX_SAFE_INTEGER)
  })
  return short ? { why: `${accountName(ctx, short.account)}裡的錢已經用掉了，退不回去`, rewind: true } : true
}
