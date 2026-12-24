// contract 的規則：參數內插、條文換字、觸發日子、看得到的條款、查找、給人看的句子（工單 §2、§3）。
// 不認得組織、住處、職業：只認得 party、subject、position 這些字串。

import type { GameTime, ModuleContext } from '../../../kernel'
import { MINUTES_PER_DAY, clipText, periodIndex, sameName, stableUnit } from '../../../kernel'
import { CONTRACT_ID, DEFAULT_TERM_DAYS, INSIGHT_POINT, RENEW_DAYS, type Amount, type Clause, type ClauseBase, type ClauseType, type ContractState, type ContractTemplate, type Contract, type Offer, type OfferClause } from './types'

export const stateOf = (ctx: ModuleContext): ContractState => ctx.slice<ContractState>(CONTRACT_ID)!

// ---- 參數與條文 ----

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const round2 = (v: number) => Math.round(v * 100) / 100

/** 範圍照 tilt 內插；兩端都是整數時四捨五入，否則取到小數兩位 */
export function pick(a: Amount, tilt: number): number {
  if (typeof a === 'number') return a
  const [x, y] = a
  const v = x + (y - x) * clamp(tilt, 0, 1)
  return Number.isInteger(x) && Number.isInteger(y) ? Math.round(v) : round2(v)
}

const commas = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
export const plainNumber = (n: number) => (Number.isInteger(n) ? commas(n) : String(n))

/** {名稱} → 數字（整數加千分位）；{名稱%} → 百分比（0.2 → 20%）；沒有的參數原樣留著 */
export function fillText(text: string, params: Record<string, number>): string {
  return text.replace(/\{([A-Za-z_][A-Za-z0-9_]*)(%?)\}/g, (all, name: string, pct: string) => {
    const v = params[name]
    if (v === undefined) return all
    return pct ? `${round2(v * 100)}%` : plainNumber(v)
  })
}

export interface Terms {
  tilt: number
  transparency: number
}
export const DEFAULT_TERMS: Terms = { tilt: 0.5, transparency: 100 }

/** 邀約指令的 terms：超出範圍時夾到範圍（不拒絕），不是數字時用預設 */
export function termsOf(raw: unknown): Terms {
  const o = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : d)
  return { tilt: num(o.tilt, 0, 1, DEFAULT_TERMS.tilt), transparency: num(o.transparency, 0, 100, DEFAULT_TERMS.transparency) }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * 邀約時定下：參數照 tilt 內插、條文換好、隱藏照透明度（INV-62）。
 * amounts（ADR 0064）：{ 條款類型: { 參數: 數字 } } 蓋掉那一類條款的同名參數（只收有限、不是負的數字，多的鍵與壞值忽略）；
 * 某一類給 null：那一類整條不寫。沒有類型的條款不受影響；條號照範本、不重編
 */
export function buildClauses(t: ContractTemplate, terms: Terms, amounts?: unknown): OfferClause[] {
  const over = (type: string | undefined) => (type && isObj(amounts) && Object.hasOwn(amounts, type) ? amounts[type] : undefined)
  return t.clauses.filter((def) => over(def.type) !== null).map((def) => {
    const params: Record<string, number> = {}
    for (const [k, v] of Object.entries(def.params ?? {})) params[k] = pick(v, terms.tilt)
    const mine = over(def.type)
    if (isObj(mine))
      for (const [k, v] of Object.entries(mine)) if (Object.hasOwn(params, k) && typeof v === 'number' && Number.isFinite(v) && v >= 0) params[k] = v
    return {
      number: def.number,
      ...(def.type ? { type: def.type } : {}),
      text: fillText(def.text, params),
      params,
      hidden: def.hidden === true || (typeof def.hidden === 'number' && terms.transparency < def.hidden),
      read: false,
      ...(def.trigger ? { trigger: structuredClone(def.trigger) } : {}),
    }
  })
}

/** 簽約時定下：發作的日子；範圍用 stableUnit（同一個存檔固定，不消耗擲骰，INV-67） */
export function signClauses(clauses: OfferClause[], contractId: string, signedAt: GameTime, seed: number): Clause[] {
  return clauses.map((c) => {
    const { trigger, ...rest } = structuredClone(c)
    if (!trigger) return rest
    const a = trigger.afterDays
    const days = typeof a === 'number' ? a : a[0] + Math.floor(stableUnit(seed, `contract:${contractId}:${c.number}`) * (a[1] - a[0] + 1))
    return { ...rest, trigger: { at: signedAt + days * MINUTES_PER_DAY, text: trigger.text, ...(trigger.stress !== undefined ? { stress: trigger.stress } : {}) } }
  })
}

// ---- 條款的查詢 ----

export const ofType = <C extends { type?: string }>(clauses: readonly C[], type: ClauseType): C[] => clauses.filter((c) => c.type === type)
export const param = (c: { params: Record<string, number> }, name: string, dflt = 0) => (Number.isFinite(c.params[name]) ? c.params[name]! : dflt)

/** 墊付款的總額（debt_offset 的 total 合計） */
export const owedOf = (clauses: readonly ClauseBase[]) => ofType(clauses, 'debt_offset').reduce((n, c) => n + Math.max(0, Math.round(param(c, 'total'))), 0)

const prepayOf = (c: { params: Record<string, number> }) => Math.max(0, Math.floor(param(c, 'prepay')))

/** 簽約要先付的：fee ＋ rent × prepay ＋ deposit */
export function upfrontOf(clauses: readonly ClauseBase[]): number {
  let n = 0
  for (const c of ofType(clauses, 'fee')) n += Math.max(0, Math.round(param(c, 'amount')))
  for (const c of ofType(clauses, 'rent')) n += Math.max(0, Math.round(param(c, 'amount'))) * prepayOf(c)
  for (const c of ofType(clauses, 'deposit')) n += Math.max(0, Math.round(param(c, 'amount')))
  return n
}

/** 這幾筆錢一筆或合起來的每一種數目：分好幾筆扣的，付的人常常只寫合計 */
export const sumsOf = (parts: number[]): number[] =>
  parts.flatMap((n) => (n > 0 ? [Math.round(n)] : [])).reduce<number[]>((sums, n) => [...sums, n, ...sums.map((x) => x + n)], [])

/** 分兩筆以上扣時的合計；只有一筆是 undefined */
export const totalOf = (parts: number[]): number | undefined => {
  const paid = parts.filter((n) => n > 0).map((n) => Math.round(n))
  return paid.length > 1 ? paid.reduce((a, b) => a + b, 0) : undefined
}

/** 簽下去要付的錢（簽約費、預付、押金；續約不收）的各種數目 */
export const signDues = (o: { clauses: readonly ClauseBase[]; renews?: string }): { amount: number; what: string }[] =>
  o.renews
    ? []
    : [
        ...ofType(o.clauses, 'fee').map((k) => ({ amount: param(k, 'amount'), what: '簽約費' })),
        ...ofType(o.clauses, 'rent').map((k) => ({ amount: param(k, 'amount') * prepayOf(k), what: `預付 ${prepayOf(k)} 個月` })),
        ...ofType(o.clauses, 'deposit').map((k) => ({ amount: param(k, 'amount'), what: '押金' })),
      ].filter((d) => d.amount > 0)
export const signParts = (o: { clauses: readonly ClauseBase[]; renews?: string }): number[] => signDues(o).map((d) => d.amount)
export const signSums = (o: { clauses: readonly ClauseBase[]; renews?: string }): number[] => sumsOf(signParts(o))

export const monthlyOf = (clauses: readonly ClauseBase[]) => ofType(clauses, 'rent').reduce((n, c) => n + Math.max(0, Math.round(param(c, 'amount'))), 0)
export const prepayMonths = prepayOf

// ---- 看得到的條款（INV-63） ----

/** 有沒有人（別的模組）說主角見過這一方的內情：收集到任何一個就算（形狀不對的略過） */
export function hasInsight(ctx: ModuleContext, party: string): boolean {
  return ctx.gather<unknown>(INSIGHT_POINT, party).some((c) => typeof c.value === 'object' && c.value !== null)
}

export interface Seeable {
  hidden: boolean
  read: boolean
  triggered?: GameTime
}

/** 看得到：沒隱藏、細讀過、發作過，或這一方收集到 contractInsight */
export function isVisible(c: Seeable, insight: boolean): boolean {
  return !c.hidden || c.read || c.triggered !== undefined || insight
}

/** 隱藏的條款因為「你見過這條」才看得到 */
export const isSeen = (c: Seeable, insight: boolean) => c.hidden && !c.read && c.triggered === undefined && insight

export function visibleOf<C extends Seeable>(ctx: ModuleContext, clauses: readonly C[], party: string): { shown: C[]; folded: C[]; insight: boolean } {
  const insight = hasInsight(ctx, party)
  return { shown: clauses.filter((c) => isVisible(c, insight)), folded: clauses.filter((c) => !isVisible(c, insight)), insight }
}

// ---- 查找（id 或名稱） ----

/** 用標的找（寫的是哪一間房的 id 或名稱，例：同一輪先 note_lease 再 sign_contract，AI 還不知道邀約的 id）：剛好一份才算 */
function bySubject<T extends { subject?: string }>(ctx: ModuleContext, list: T[], ref: string): T | undefined {
  const id = ctx.query<{ id: string }>('core.space.find', ref)?.id
  const found = id ? list.filter((x) => x.subject === id) : []
  return found.length === 1 ? found[0] : undefined
}

export function findOffer(ctx: ModuleContext, ref: unknown): Offer | undefined {
  const s = typeof ref === 'string' ? ref.trim() : ''
  if (!s) return undefined
  const list = stateOf(ctx).offers
  return list.find((o) => o.id === s) ?? list.find((o) => sameName(o.title, s)) ?? bySubject(ctx, list, s)
}

/** id、名稱或標的；名稱與標的只找生效中的，id 可以找已結束的（any） */
export function findContract(ctx: ModuleContext, ref: unknown, any = false): Contract | undefined {
  const s = typeof ref === 'string' ? ref.trim() : ''
  if (!s) return undefined
  const list = stateOf(ctx).contracts
  const active = list.filter((c) => c.status === 'active')
  return (any ? list : active).find((c) => c.id === s) ?? active.find((c) => sameName(c.title, s)) ?? bySubject(ctx, active, s)
}

export const activeContracts = (ctx: ModuleContext) => stateOf(ctx).contracts.filter((c) => c.status === 'active')

/** 同一方、同一種、同一個標的（都沒有也算相同）的生效中合約：換約時被取代的 */
export const replacedBy = (ctx: ModuleContext, o: { party: string; kind: string; subject?: string }) =>
  activeContracts(ctx).filter((c) => c.party === o.party && c.kind === o.kind && (c.subject ?? '') === (o.subject ?? ''))

/** 續一期之後的到期時刻 */
export const renewedEnd = (c: Contract): GameTime => (c.endsAt ?? 0) + (c.termDays ?? DEFAULT_TERM_DAYS) * MINUTES_PER_DAY

/** 這個標的可以續的合約：生效中、有期限、快到了、還沒有續約的邀約 */
export function renewableOf(ctx: ModuleContext, subject: string): Contract | null {
  const c = activeContracts(ctx).find((x) => (x.subject ?? '') === subject && x.endsAt !== undefined && x.endsAt - ctx.state.time <= RENEW_DAYS * MINUTES_PER_DAY)
  return c && !stateOf(ctx).offers.some((o) => o.renews === c.id) ? c : null
}

export const monthOf = (ctx: ModuleContext, t: GameTime) => periodIndex(ctx.world.calendar, t, 'month')
export const nameOfParty = (x: { party: string; partyName?: string }) => x.partyName ?? x.party

// ---- 給人看的句子 ----

/** 給人看的金額（有 economy 時用它的幣別） */
export function money(ctx: ModuleContext, n: number): string {
  return (ctx.has('economy') ? ctx.query<string>('economy.format', n) : undefined) ?? `${commas(Math.round(n))} 元`
}

const pct = (v: number) => `${round2(v * 100)}%`

/** 一條的一句話（確認卡、說明用）。叙事條款用原文（截短）。clauses：同一份合約的條款（保底的說明要看有沒有時數條款） */
export function describeClause(ctx: ModuleContext, c: ClauseBase, siblings: readonly ClauseBase[]): string {
  const p = (name: string) => param(c, name)
  switch (c.type as ClauseType | undefined) {
    case 'revenue_share':
      return `分成：主角拿 ${pct(p('share'))}`
    case 'min_hours':
      return `每月至少 ${plainNumber(p('hours'))} 小時`
    case 'guarantee':
      return `保底 ${money(ctx, p('amount'))}${siblings.some((x) => x.type === 'min_hours') ? '（時數達標時）' : ''}`
    case 'debt_offset':
      return `前期投入 ${money(ctx, p('total'))}，每月從錢裡扣 ${money(ctx, p('monthly'))}`
    case 'penalty':
      return `自己解約要賠 ${money(ctx, p('amount'))}`
    case 'fee':
      return `簽約時付 ${money(ctx, p('amount'))}`
    case 'rent':
      return `月租 ${money(ctx, p('amount'))}${prepayOf(c) > 0 ? `（先付 ${prepayOf(c)} 個月）` : ''}`
    case 'deposit':
      return `押金 ${money(ctx, p('amount'))}`
    default:
      return clipText(c.text, 120)
  }
}

/** 這個職位開的薪水（貢獻點 offerPay，給的人是開職位的那一方；AI-112）。沒有職位或沒有人知道時 null */
export function payOf(ctx: ModuleContext, doc: { party: string; position?: string }): string | null {
  if (!doc.position) return null
  for (const c of ctx.gather<unknown>('offerPay', { party: doc.party, position: doc.position })) if (typeof c.value === 'string' && c.value) return c.value
  return null
}

/** 「職位：助理（時薪 ¥34）」 */
export function positionLine(ctx: ModuleContext, doc: { party: string; position?: string; positionTitle?: string }): string {
  const pay = payOf(ctx, doc)
  return `職位：${doc.positionTitle}${pay ? `（${pay}）` : ''}`
}
