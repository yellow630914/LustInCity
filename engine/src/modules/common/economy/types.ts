// economy 的型別（06 章 §1–§5.5；dev/work/M3-economy.md §1、§2）。

import type { GameTime } from '../../../kernel'

export const ECONOMY_ID = 'economy'
/** 固定支出的 ref（合約 id 等）的長度安全網（結構；ADR 0021） */
export const REF_MAX = 60

export type AccountKind = 'cash' | 'bank' | 'wallet'
export const ACCOUNT_KINDS: readonly AccountKind[] = ['cash', 'wallet', 'bank']

export interface Account {
  id: string
  name: string
  kind: AccountKind
  /** 元的整數，不會是負的（INV-46） */
  balance: number
}

export type ExpenseEvery = 'day' | 'week' | 'month'
export const EXPENSE_EVERY: readonly ExpenseEvery[] = ['day', 'week', 'month']

export interface Expense {
  id: string
  name: string
  amount: number
  every: ExpenseEvery
  /** every 是 month 時：每月幾號（1–31，大於當月天數時算月底）；-1 = 月底。沒有月份的曆法：每 30 天一輪，第幾天照 dueDay */
  dueDay?: number
  /** 從哪個帳戶扣 */
  account: string
  category?: string
  /** 開局或之後的模組（住處、合約）設的：remove_expense 不能拿掉 */
  locked?: boolean
  /** 開這筆支出的東西（合約 id 等）：系統用 end_expense { ref } 停掉 */
  ref?: string
  /** 從這個時間起才扣（預付的月份）；省略：立刻 */
  start?: GameTime
  since: GameTime
}

/** 逾期的帳單 */
export interface Bill {
  id: string
  expense?: string
  name: string
  amount: number
  due: GameTime
}

/** 私人債務（06 章 §5.5） */
export interface Debt {
  id: string
  /** 人物 id；找不到人物時（店家、機構）就是名稱本身。顯示一律走 core.people.label，查不到用原來的字 */
  creditor: string
  amount: number
  principal: number
  due?: GameTime
  note?: string
  since: GameTime
  dueNoticed?: boolean
  /** 用 owe 記下的欠款（不是借錢拿到現金的）：note 是為了什麼 */
  noted?: true
}

export interface Transaction {
  id: string
  at: GameTime
  /** 正：收入；負：支出（各帳戶 parts 的合計）；轉帳是 0 */
  amount: number
  category: string
  what: string
  /** 對方（人物 id 或名稱） */
  party?: string
  parts: { account: string; amount: number }[]
}

export interface MonthReport {
  id: string
  label: string
  income: Record<string, number>
  expense: Record<string, number>
  net: number
  at: GameTime
}

export interface EconomyState {
  accounts: Account[]
  expenses: Expense[]
  bills: Bill[]
  debts: Debt[]
  /** 生活檔次：類別 → 檔次 id（例：{ food: 'frugal', transport: 'public' }） */
  lifestyle: Record<string, string>
  ledger: Transaction[]
  reports: MonthReport[]
}

// ---- 世界資料（world.modules.economy） ----

export interface Tier {
  id: string
  name: string
  /** 每月的生活費（元） */
  monthly: number
  /** 精力恢復的倍率（1 = 沒有影響） */
  recovery?: number
}

export interface EconomyData {
  currency: { prefix: string; suffix: string }
  /** 生活費、沒指定帳戶的付款從哪一種帳戶先扣 */
  payOrder: AccountKind[]
  /** 生活檔次：類別 → 檔次清單（06 章 §3.1） */
  lifestyle: Record<string, Tier[]>
  lifestyleNames: Record<string, string>
  /** 大額交易（重大決定）的門檻；null = 沒有（借錢仍然是） */
  majorAmount: number | null
  /** 帳單逾期時壓力加多少（有 body 模組時） */
  overdueStress: number
  /** 資產的檔位字（現金＋帳戶的總額）；依 min 由小到大 */
  wealthBands: { min: number; label: string }[]
  /** 私人借款：分數（好感＋信任）≥ minScore + 金額 / yuanPerPoint 才借得到 */
  personalLoan: { minScore: number; yuanPerPoint: number }
  /** 幾天內到期的帳單排進行事曆 */
  billLookaheadDays: number
}

/** 開局（world.start.modules.economy）；due 是 AI 也看得懂的日子寫法（第 N 天、日期） */
export interface EconomyStart {
  accounts?: Account[]
  expenses?: Omit<Expense, 'since'>[]
  lifestyle?: Record<string, string>
  debts?: { creditor: string; amount: number; due?: string; note?: string }[]
}
