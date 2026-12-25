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
  /** 分期扣款沒扣到的部分：是哪一筆欠款的（付清就是還那一筆） */
  debt?: string
  /** 扣款時錢不夠的帳戶：之後那裡夠扣了自動補扣一次；沒有的（付不出的花費、撤銷掉的補扣）自己付 */
  account?: string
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
  /** 分期自動扣款（plans.ts）；沒有的自己還 */
  plan?: DebtPlan
}

export interface DebtPlan {
  /** 每期扣多少 */
  per: number
  /** 發薪時從薪水扣；否則每月 dueDay 號從 account 扣 */
  wage?: true
  account?: string
  dueDay?: number
  /** 上次扣款的月份（periodIndex）：同一個月不扣兩次 */
  last?: number
  since: GameTime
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
  /** 固定收入與薪水的來源（只有這兩種寫；economy.received 照它加總） */
  ref?: string
  /** 收錢時沒說怎麼給、入了預設帳戶：清單那一列標出來，玩家可以改帳戶 */
  unsaid?: boolean
  /** 指名要從它付、但它付不起整筆的帳戶：清單那一列寫出原因 */
  short?: string
  /** 改帳戶的轉帳：改的是哪一筆收入（那一筆的按鈕就收起來） */
  of?: string
  /** 玩家退掉了（refund.ts）；取消退款時照它改回去 */
  refunded?: Refund
}

export interface Refund {
  /** 實際搬了多少（帳戶不夠扣時比原本的少） */
  parts: { account: string; amount: number }[]
  /** 跟著改的欠款：delta 是加了（正）或減了（負）多少 */
  debts?: { debt: Debt; delta: number; loan?: true }[]
  /** 加回待發的預支薪水 */
  wage?: Wage
  /** 一起退掉的改帳戶轉帳 */
  with?: string[]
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
  /** 自訂的固定收入、待發薪水：第一次寫入才出現，讀的時候當空的 */
  incomes?: Income[]
  wages?: Wage[]
  /** 這個分支自己結束掉的固定收入：別的版本做的修改套過來時，不把它叫回來。第一次結束才出現 */
  endedIncomes?: EndedIncome[]
}

// ---- 固定收入與每月發薪（工單 M9-income） ----

/** 自訂的固定收入：正文裡真的開了才有，玩家可以直接改 */
export interface Income {
  /** inc + 事件序號 */
  id: string
  name: string
  /** 一人一份：單價 × 人數 */
  price?: number
  count?: number
  /** 或談好整筆的；和上面二選一 */
  amount?: number
  every: ExpenseEvery
  /** 同 Expense */
  dueDay?: number
  account: string
  /** 在哪裡經營，一個名稱。只存字 */
  where?: string
  /** 他們付錢是為了什麼，一句話 */
  note?: string
  /** 舊存檔：從哪一個「未記錄」的重大決定按表記下來的（事件 id）；現在不寫了（ADR 0068） */
  from?: string
  since: GameTime
  /** 上一次有在經營（新增、改、萃取說有動） */
  touched: GameTime
}

/** 待發薪水：一份工作一筆 */
export interface Wage {
  id: string
  ref: string
  name: string
  /** 待發的合計 */
  amount: number
  /** 各發薪日各有多少（payAt：那一天 0:00 起可以發）；合計比 amount 少的部分沒有記發薪日，下一次就發 */
  parts?: WagePart[]
}

export interface WagePart {
  payAt: GameTime
  amount: number
}

export interface EndedIncome {
  id: string
  name: string
  at: GameTime
}

/** 貢獻點 incomes（參數 { from, to }：這一期的起訖）的一項 */
export interface IncomeTerms {
  /** 全遊戲唯一 */
  ref: string
  name: string
  unit?: string
  every: 'week' | 'month'
  price: number
  count: number
  /** 抽幾成（0–1） */
  cut?: number
  /** 有值＝這一期不入帳，理由給人看 */
  skip?: string
  /** 流水與月報的類別（省略：訂閱） */
  category?: string
}

/** 貢獻點 incomeCare（參數 { id, from, to }：自訂的那一筆、這一期的起訖）的值 */
export interface IncomeCare {
  /** 這一期裡最後一次有在經營的時間 */
  at?: GameTime
  /** 有在經營時，入帳之後多幾個人（0 以上的整數） */
  more?: number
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
  /** 沒指定帳戶的平常花費從哪一種帳戶先扣；故事裡收的錢沒寫帳戶時入第一種 */
  payOrder: AccountKind[]
  /** 每天自動扣的生活費的順序（省略：照 payOrder） */
  livingOrder: AccountKind[]
  /** 帳單、房租這類固定支出性質的付款與還欠款的順序（省略：銀行卡在前、其他照 payOrder） */
  billOrder: AccountKind[]
  /** 罰款的順序（省略：照 payOrder） */
  fineOrder: AccountKind[]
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
  /** 每月幾號發薪（1–31，月底 -1），發到前一天為止 */
  payday: number
  /** 自訂收入一整期沒經營時各週期少掉的人數比例；整筆的超過 days 天沒往來就停 */
  idle: { day: number; week: number; month: number; days: number }
}

/** 開局（world.start.modules.economy）；due 是 AI 也看得懂的日子寫法（第 N 天、日期） */
export interface EconomyStart {
  accounts?: Account[]
  expenses?: Omit<Expense, 'since'>[]
  lifestyle?: Record<string, string>
  debts?: { creditor: string; amount: number; due?: string; note?: string }[]
}
