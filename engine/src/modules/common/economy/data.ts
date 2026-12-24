// economy 的世界資料與開局：解析（不信任資料，缺的欄位用預設）與資料問題（checkData）。
// 預設不寫世界觀名詞（INV-45）；具體的貨幣、檔次、金額都在世界包。

import type { World } from '../../../kernel'
import { clipText, dayStart, parseDayRef } from '../../../kernel'
import { ACCOUNT_KINDS, EXPENSE_EVERY, REF_MAX, type Account, type AccountKind, type Debt, type EconomyData, type EconomyState, type Expense, type ExpenseEvery, type Tier } from './types'

export const DEFAULT_DATA: EconomyData = {
  currency: { prefix: '', suffix: ' 元' },
  payOrder: ['cash', 'wallet', 'bank'],
  livingOrder: ['cash', 'wallet', 'bank'],
  billOrder: ['bank', 'cash', 'wallet'],
  fineOrder: ['cash', 'wallet', 'bank'],
  lifestyle: {},
  lifestyleNames: {},
  majorAmount: null,
  overdueStress: 10,
  wealthBands: [
    { min: 0, label: '身無分文' },
    { min: 1, label: '手頭很緊' },
    { min: 10000, label: '過得去' },
    { min: 50000, label: '寬裕' },
  ],
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
  payday: 28,
  idle: { day: 0.01, week: 0.05, month: 0.2, days: 60 },
}

/** 沒有開局的帳戶時給的現金帳戶 */
export const DEFAULT_ACCOUNT: Account = { id: 'cash', name: '現金', kind: 'cash', balance: 0 }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const posInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
const nonNegInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const isKind = (v: unknown): v is AccountKind => (ACCOUNT_KINDS as readonly unknown[]).includes(v)
const isEvery = (v: unknown): v is ExpenseEvery => (EXPENSE_EVERY as readonly unknown[]).includes(v)
const isDueDay = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && ((v >= 1 && v <= 31) || v === -1)
const isRatio = (v: unknown): v is number => finite(v) && v >= 0 && v <= 1
const IDLE_RATIOS = ['day', 'week', 'month'] as const

function parseTier(raw: unknown): Tier | null {
  if (!isObj(raw)) return null
  const id = str(raw.id)
  const name = str(raw.name)
  if (!id || !name || !finite(raw.monthly) || raw.monthly < 0) return null
  return { id, name, monthly: Math.round(raw.monthly), ...(finite(raw.recovery) && raw.recovery > 0 ? { recovery: raw.recovery } : {}) }
}

/** 世界資料 → 解析好的資料。不丟錯：格式不對的欄位用預設，不對的項目略過（問題由 dataProblems 回報） */
export function parseEconomyData(raw: unknown): EconomyData {
  const r = isObj(raw) ? raw : {}
  const d = DEFAULT_DATA
  const currency = isObj(r.currency) ? { prefix: typeof r.currency.prefix === 'string' ? r.currency.prefix : '', suffix: typeof r.currency.suffix === 'string' ? r.currency.suffix : '' } : d.currency
  const orderOf = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter(isKind))] : [])
  const given = orderOf(r.payOrder)
  const order = given.length ? given : [...d.payOrder]
  const bills = orderOf(r.billOrder)
  const fines = orderOf(r.fineOrder)
  const living = orderOf(r.livingOrder)
  const lifestyle: Record<string, Tier[]> = {}
  if (isObj(r.lifestyle))
    for (const [cat, list] of Object.entries(r.lifestyle)) {
      if (!Array.isArray(list)) continue
      const tiers: Tier[] = []
      for (const t of list.map(parseTier)) if (t && !tiers.some((x) => x.id === t.id)) tiers.push(t)
      if (tiers.length) lifestyle[cat] = tiers
    }
  const names: Record<string, string> = {}
  if (isObj(r.lifestyleNames)) for (const [k, v] of Object.entries(r.lifestyleNames)) if (str(v)) names[k] = str(v)
  const bands = Array.isArray(r.wealthBands)
    ? r.wealthBands.filter((b): b is { min: number; label: string } => isObj(b) && finite(b.min) && typeof b.label === 'string').map((b) => ({ min: b.min, label: b.label })).sort((a, b) => a.min - b.min)
    : []
  const loan = isObj(r.personalLoan) ? r.personalLoan : {}
  const idle = isObj(r.idle) ? r.idle : {}
  const ratio = (k: (typeof IDLE_RATIOS)[number]) => (isRatio(idle[k]) ? (idle[k] as number) : d.idle[k])
  return {
    currency,
    payOrder: order,
    livingOrder: living.length ? living : [...order],
    billOrder: bills.length ? bills : [...new Set<AccountKind>(['bank', ...order])],
    fineOrder: fines.length ? fines : [...order],
    lifestyle,
    lifestyleNames: names,
    majorAmount: posInt(r.majorAmount) ? r.majorAmount : finite(r.majorAmount) && r.majorAmount >= 1 ? Math.round(r.majorAmount) : null,
    overdueStress: finite(r.overdueStress) ? r.overdueStress : d.overdueStress,
    wealthBands: bands.length ? bands : d.wealthBands.map((b) => ({ ...b })),
    personalLoan: {
      minScore: finite(loan.minScore) ? loan.minScore : d.personalLoan.minScore,
      yuanPerPoint: finite(loan.yuanPerPoint) && loan.yuanPerPoint > 0 ? loan.yuanPerPoint : d.personalLoan.yuanPerPoint,
    },
    billLookaheadDays: finite(r.billLookaheadDays) && r.billLookaheadDays >= 0 ? Math.floor(r.billLookaheadDays) : d.billLookaheadDays,
    payday: isDueDay(r.payday) ? (r.payday as number) : d.payday,
    idle: { day: ratio('day'), week: ratio('week'), month: ratio('month'), days: posInt(idle.days) ? idle.days : d.idle.days },
  }
}

const cache = new WeakMap<World, EconomyData>()
/** World 載入後不變，解析結果可以快取 */
export function dataOf(world: World): EconomyData {
  let d = cache.get(world)
  if (!d) cache.set(world, (d = parseEconomyData(world.modules?.economy)))
  return d
}

/** 金額的寫法：正負號 + 前綴 + 千分位 + 後綴（例：¥3,100、-¥1,950） */
export function formatMoney(data: EconomyData, n: number): string {
  const abs = Math.abs(Math.round(n))
  const body = String(abs).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${n < 0 ? '-' : ''}${data.currency.prefix}${body}${data.currency.suffix}`
}

// ---- 開局 ----

/** 開局的帳戶（結構不對的略過；id 不重複；餘額取整數、不小於 0）。沒有就給一個 0 元的現金帳戶 */
function startAccounts(raw: unknown): Account[] {
  const out: Account[] = []
  if (Array.isArray(raw))
    for (const a of raw) {
      if (!isObj(a)) continue
      const id = str(a.id)
      if (!id || out.some((x) => x.id === id) || !isKind(a.kind)) continue
      const balance = finite(a.balance) ? Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.round(a.balance))) : 0
      out.push({ id, name: str(a.name) || id, kind: a.kind, balance })
    }
  return out.length ? out : [{ ...DEFAULT_ACCOUNT }]
}

/** 開局固定支出的 ref：1–60 字的字串（超過的截短）；不是字串時沒有 */
const refOf = (v: unknown): string => (typeof v === 'string' ? clipText(v.trim(), REF_MAX) : '')

export function startOf(world: World, now: number): EconomyState {
  const raw = world.start?.modules?.economy
  const r = isObj(raw) ? raw : {}
  const data = dataOf(world)
  const accounts = startAccounts(r.accounts)
  const expenses: Expense[] = []
  if (Array.isArray(r.expenses))
    for (const e of r.expenses) {
      if (!isObj(e)) continue
      const id = str(e.id)
      const name = str(e.name)
      if (!id || !name || expenses.some((x) => x.id === id) || !posInt(e.amount) || !isEvery(e.every) || !accounts.some((a) => a.id === e.account)) continue
      expenses.push({
        id,
        name,
        amount: e.amount,
        every: e.every,
        ...(e.every === 'month' && isDueDay(e.dueDay) ? { dueDay: e.dueDay as number } : {}),
        account: e.account as string,
        ...(str(e.category) ? { category: str(e.category) } : {}),
        ...(e.locked === true ? { locked: true } : {}),
        ...(refOf(e.ref) ? { ref: refOf(e.ref) } : {}),
        since: now,
      })
    }
  const lifestyle: Record<string, string> = {}
  if (isObj(r.lifestyle)) for (const [cat, tier] of Object.entries(r.lifestyle)) if (typeof tier === 'string' && data.lifestyle[cat]?.some((t) => t.id === tier)) lifestyle[cat] = tier
  const debts: Debt[] = []
  if (Array.isArray(r.debts))
    for (const d of r.debts) {
      if (!isObj(d) || !str(d.creditor) || !posInt(d.amount)) continue
      const day = d.due === undefined ? undefined : parseDayRef(world.calendar, d.due, now)
      debts.push({
        id: `debt_s${debts.length + 1}`,
        creditor: str(d.creditor),
        amount: d.amount,
        principal: d.amount,
        ...(day !== undefined ? { due: dayStart(day) } : {}),
        ...(str(d.note) ? { note: str(d.note) } : {}),
        since: now,
      })
    }
  return { accounts, expenses, bills: [], debts, lifestyle, ledger: [], reports: [] }
}

// ---- 資料的問題（給人看的句子；只回報格式錯的，缺的用預設） ----

export function dataProblems(world: World): string[] {
  const out: string[] = []
  const raw = world.modules?.economy
  if (raw !== undefined) {
    const r = isObj(raw) ? raw : {}
    if (isObj(r.currency)) {
      if (r.currency.prefix !== undefined && typeof r.currency.prefix !== 'string') out.push('貨幣的前綴要是文字')
      if (r.currency.suffix !== undefined && typeof r.currency.suffix !== 'string') out.push('貨幣的後綴要是文字')
    } else if (r.currency !== undefined) out.push('貨幣（currency）要是物件')
    for (const [key, label] of [['payOrder', '扣款順序'], ['livingOrder', '生活費的扣款順序'], ['billOrder', '帳單的扣款順序'], ['fineOrder', '罰款的扣款順序']] as const)
      if (r[key] !== undefined && (!Array.isArray(r[key]) || r[key].some((k) => !isKind(k)))) out.push(`${label}（${key}）只能列現金、錢包、銀行三種帳戶（cash、wallet、bank）`)
    if (r.lifestyle !== undefined && !isObj(r.lifestyle)) out.push('生活檔次（lifestyle）要是「類別 → 檔次清單」')
    if (isObj(r.lifestyle))
      for (const [cat, list] of Object.entries(r.lifestyle)) {
        if (!Array.isArray(list)) {
          out.push(`生活檔次「${cat}」要是清單`)
          continue
        }
        const seen = new Set<string>()
        list.forEach((t, i) => {
          const tier = parseTier(t)
          if (!tier) out.push(`生活檔次「${cat}」的第 ${i + 1} 項要有 id、名稱，月額是 0 以上的數字`)
          else if (seen.has(tier.id)) out.push(`生活檔次「${cat}」的 ${tier.id} 重複`)
          else seen.add(tier.id)
          if (isObj(t) && t.recovery !== undefined && !(finite(t.recovery) && t.recovery > 0)) out.push(`生活檔次「${cat}」的第 ${i + 1} 項恢復倍率要是大於 0 的數字`)
        })
      }
    if (r.lifestyleNames !== undefined && !isObj(r.lifestyleNames)) out.push('類別的顯示名稱（lifestyleNames）要是物件')
    if (r.majorAmount !== undefined && r.majorAmount !== null && !(finite(r.majorAmount) && r.majorAmount >= 1)) out.push('大額門檻（majorAmount）要是正數或 null')
    if (r.overdueStress !== undefined && !finite(r.overdueStress)) out.push('帳單逾期的壓力（overdueStress）要是數字')
    if (r.wealthBands !== undefined && (!Array.isArray(r.wealthBands) || r.wealthBands.some((b) => !(isObj(b) && finite(b.min) && typeof b.label === 'string')))) out.push('資產檔位（wealthBands）每項要有 min（數字）與 label（文字）')
    if (isObj(r.personalLoan)) {
      const l = r.personalLoan
      if ((l.minScore !== undefined && !finite(l.minScore)) || (l.yuanPerPoint !== undefined && !(finite(l.yuanPerPoint) && l.yuanPerPoint > 0))) out.push('私人借款（personalLoan）的 minScore 要是數字、yuanPerPoint 要大於 0')
    } else if (r.personalLoan !== undefined) out.push('私人借款（personalLoan）要是物件')
    if (r.billLookaheadDays !== undefined && !(finite(r.billLookaheadDays) && r.billLookaheadDays >= 0)) out.push('帳單提前排進行事曆的天數（billLookaheadDays）要是 0 以上的數字')
    if (r.payday !== undefined && !isDueDay(r.payday)) out.push('發薪日（payday）要是 1–31 或 -1（月底）')
    if (r.idle !== undefined) {
      const i = isObj(r.idle) ? r.idle : null
      if (!i || IDLE_RATIOS.some((k) => i[k] !== undefined && !isRatio(i[k])) || (i.days !== undefined && !posInt(i.days)))
        out.push('沒有經營的規則（idle）的 day、week、month 要在 0 到 1 之間，days 要是正整數')
    }
  }
  const sraw = world.start?.modules?.economy
  if (sraw !== undefined) {
    const s = isObj(sraw) ? sraw : {}
    const data = parseEconomyData(raw)
    const ids = new Set<string>()
    if (s.accounts !== undefined && !Array.isArray(s.accounts)) out.push('開局的帳戶（accounts）要是清單')
    if (Array.isArray(s.accounts))
      s.accounts.forEach((a, i) => {
        if (!isObj(a) || !str(a.id)) return void out.push(`開局的第 ${i + 1} 個帳戶沒有 id`)
        const id = str(a.id)
        if (ids.has(id)) out.push(`開局的帳戶 ${id} 重複`)
        ids.add(id)
        if (!isKind(a.kind)) out.push(`開局的帳戶 ${id} 的種類要是 cash、bank、wallet 之一`)
        if (!nonNegInt(a.balance)) out.push(`開局的帳戶 ${id} 的餘額要是 0 以上的整數`)
      })
    const known = ids.size ? ids : new Set([DEFAULT_ACCOUNT.id])
    if (s.expenses !== undefined && !Array.isArray(s.expenses)) out.push('開局的固定支出（expenses）要是清單')
    if (Array.isArray(s.expenses)) {
      const seen = new Set<string>()
      s.expenses.forEach((e, i) => {
        if (!isObj(e) || !str(e.id) || !str(e.name)) return void out.push(`開局的第 ${i + 1} 筆固定支出要有 id 與名稱`)
        const id = str(e.id)
        if (seen.has(id)) out.push(`開局的固定支出 ${id} 重複`)
        seen.add(id)
        if (!posInt(e.amount)) out.push(`開局的固定支出 ${id} 的金額要是正整數`)
        if (!isEvery(e.every)) out.push(`開局的固定支出 ${id} 的週期要是 day、week、month 之一`)
        if (e.dueDay !== undefined && !isDueDay(e.dueDay)) out.push(`開局的固定支出 ${id} 的扣款日要是 1–31 或 -1（月底）`)
        if (typeof e.account !== 'string' || !known.has(e.account)) out.push(`開局的固定支出 ${id} 的帳戶不存在`)
        if (e.ref !== undefined && !(typeof e.ref === 'string' && e.ref.trim())) out.push(`開局的固定支出 ${id} 的 ref 要是 1–${REF_MAX} 字的文字`)
      })
    }
    if (s.lifestyle !== undefined && !isObj(s.lifestyle)) out.push('開局的生活檔次（lifestyle）要是「類別 → 檔次 id」')
    if (isObj(s.lifestyle))
      for (const [cat, tier] of Object.entries(s.lifestyle)) if (typeof tier !== 'string' || !data.lifestyle[cat]?.some((t) => t.id === tier)) out.push(`開局的生活檔次 ${cat}=${String(tier)} 不在世界資料的檔次裡`)
    if (s.debts !== undefined && !Array.isArray(s.debts)) out.push('開局的債務（debts）要是清單')
    if (Array.isArray(s.debts))
      s.debts.forEach((d, i) => {
        if (!isObj(d) || !str(d.creditor)) return void out.push(`開局的第 ${i + 1} 筆債務沒有債主`)
        if (!posInt(d.amount)) out.push(`開局的第 ${i + 1} 筆債務的金額要是正整數`)
        if (d.due !== undefined && parseDayRef(world.calendar, d.due, 0) === undefined) out.push(`開局的第 ${i + 1} 筆債務的還款日看不懂`)
      })
  }
  return out
}
