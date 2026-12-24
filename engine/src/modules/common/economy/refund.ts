// 交易紀錄的「退掉這一筆」（使用者決定 2026-12-24；ADR 0070、0046；06 章 §2.4）：
// 玩家直接改資料，任何一輪的都能退。那一筆留在明細上記成退掉了（Transaction.refunded：實際搬了多少錢、
// 跟著改了什麼），取消退款照著改回去。撤銷（最新一輪）遇到退掉的不能撤（shared 的 revertable），同一筆不會退兩次。

import type { CommandHandler, EventDef, GameEvent, ModuleContext, PanelButtonDef } from '../../../kernel'
import { addWage, takeWage } from './income'
import { settleBills } from './plans'
import { stateOf } from './rules'
import { accountName, money, reject, slice } from './shared'
import type { Debt, EconomyState, Refund, Transaction, Wage } from './types'

type Parts = Transaction['parts']

/** 帶著 tx 但不是記那一筆的事件（撤回它的） */
const REVERSALS = new Set(['transaction_reverted', 'bill_reopened', 'debt_removed', 'debt_repay_reverted', 'wage_advance_reverted'])

// 退款、取消退款、撤銷還款都只加減那一筆自己造成的差額，不把欠款蓋回舊樣子。
// 借款退掉期間欠款不在，加減記在退掉那筆借款上（shelved），取消退款時照那個數補回去。

/** 借款撤銷了、記下的欠款撤銷或收回了：之後退、撤它的還款只動錢 */
export const voided = (ctx: ModuleContext, debtId: string) =>
  ctx.state.events.some((e) => (e.type === 'debt_removed' || (e.type === 'debt_note_reverted' && !e.payload.before)) && (e.payload.debt as Debt).id === debtId)

const shelved = (st: EconomyState, debtId: string) => st.ledger.flatMap((t) => t.refunded?.debts ?? []).find((d) => d.loan && d.debt.id === debtId)

/** 這筆欠款現在欠多少（借款退掉的：取消退款時會補回的） */
const owedNow = (st: EconomyState, debtId: string) => {
  const s = shelved(st, debtId)
  return s ? -s.delta : (st.debts.find((d) => d.id === debtId)?.amount ?? 0)
}

const txIn = (e: GameEvent) => (e.payload.tx as Transaction | undefined)?.id
const amountIn = (parts: Parts, account: string) => parts.reduce((n, p) => (p.account === account ? n + p.amount : n), 0)
const accountsIn = (parts: Parts) => [...new Set(parts.map((p) => p.account))]

/** 帳戶加減（不低於 0、不超過能記錄的上限）；回傳實際加減了多少 */
function move(st: EconomyState, account: string, amount: number): number {
  const a = st.accounts.find((x) => x.id === account)
  if (!a) return 0
  const before = a.balance
  a.balance = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, before + amount))
  return a.balance - before
}

/**
 * 照一筆收支把錢搬回去：進的扣回、扣的加回。帳戶不夠扣時扣到 0（INV-46）；
 * 轉帳加回去的不超過扣得到的。回傳實際搬了多少
 */
function giveBack(st: EconomyState, parts: Parts): Parts {
  const transfer = parts.reduce((n, p) => n + p.amount, 0) === 0
  let taken = 0
  const out: Parts = []
  // 先扣再加
  for (const p of [...parts].sort((a, b) => b.amount - a.amount)) {
    let want = -p.amount
    if (transfer && want > 0) want = Math.min(want, taken)
    const got = move(st, p.account, want)
    taken -= got
    out.push({ account: p.account, amount: got })
  }
  return out
}

/** 欠款加減 delta：沒有了照 debt 的樣子補回來，歸零拿掉。回傳記下的差額（取消時反著加） */
export function adjustDebt(st: EconomyState, debt: Debt, delta: number): number {
  const s = shelved(st, debt.id)
  if (s) {
    s.delta -= delta
    return delta
  }
  const cur = st.debts.find((d) => d.id === debt.id)
  if (!cur) {
    if (delta <= 0) return 0
    st.debts.push({ ...structuredClone(debt), amount: delta })
    return delta
  }
  const applied = Math.max(delta, -cur.amount)
  cur.amount += applied
  if (cur.amount <= 0) st.debts = st.debts.filter((d) => d !== cur)
  return applied
}

interface Links {
  debts: NonNullable<Refund['debts']>
  wage?: Wage
  /** 給玩家看的：哪些不會跟著改 */
  notes: string[]
}

/** 記這一筆的那個事件，與用它抵掉欠款的那幾個（不記帳的還款） */
interface Source {
  made?: GameEvent
  repaid: GameEvent[]
}

/** 明細裡每一筆是哪個事件記的（走一遍事件） */
function sourcesOf(ctx: ModuleContext): Map<string, Source> {
  const out = new Map<string, Source>()
  const at = (id: string) => out.get(id) ?? out.set(id, { repaid: [] }).get(id)!
  for (const e of ctx.state.events) {
    const id = txIn(e)
    if (id !== undefined) {
      if (REVERSALS.has(e.type)) continue
      const s = at(id)
      s.made ??= e
      if (e.type === 'debt_repaid') s.repaid.push(e)
    } else if (e.type === 'debt_repaid' && typeof e.payload.matched === 'string') at(e.payload.matched).repaid.push(e)
  }
  return out
}

/** 退這一筆要一起改回來的 */
function linksOf(ctx: ModuleContext, source: Source | undefined): Links {
  const st = stateOf(ctx)
  const out: Links = { debts: [], notes: [] }
  const made = source?.made
  if (made?.type === 'debt_added') {
    const debt = made.payload.debt as Debt
    const cur = st.debts.find((d) => d.id === debt.id)
    out.debts.push({ debt: cur ?? debt, delta: cur ? -cur.amount : 0, loan: true })
    if ((cur?.amount ?? 0) < debt.amount) out.notes.push('已經還掉的那幾筆不會跟著退')
  }
  for (const e of source?.repaid ?? []) {
    const debt = e.payload.debt as Debt
    if (voided(ctx, debt.id)) continue
    if (shelved(st, debt.id)) out.notes.push('那筆借款已經退掉，欠款不加回')
    out.debts.push({ debt, delta: Math.min(Number(e.payload.amount), debt.amount) })
  }
  if (made?.type === 'wage_advanced') {
    const p = made.payload
    out.wage = { id: String(p.id), ref: String(p.ref), name: String(p.name), amount: Number(p.amount), ...(p.parts ? { parts: p.parts as Wage['parts'] } : {}) }
  }
  if (made?.type === 'wage_paid') out.notes.push('只退錢，待發薪水不加回')
  if (made?.type === 'bill_paid') out.notes.push('只退錢，帳單不會變回未付')
  return out
}

/** 沒扣滿的那幾個帳戶（已經花掉了）：「現金不夠，只扣回 ¥200」 */
function shortText(ctx: ModuleContext, tx: Transaction): string {
  const got = tx.refunded?.parts ?? []
  return accountsIn(tx.parts)
    .flatMap((id) => {
      const want = amountIn(tx.parts, id)
      const back = -amountIn(got, id)
      return want > 0 && back < want ? [`${accountName(ctx, id)}不夠，只扣回 ${money(ctx, back)}`] : []
    })
    .join('、')
}

const signed = (ctx: ModuleContext, n: number) => (n > 0 ? `+${money(ctx, n)}` : money(ctx, Math.abs(n)))

export const refundEvents: Record<string, EventDef> = {
  /** { tx, what, amount, debts?, wage?, note? }：玩家退掉一筆（tx 是明細的 id） */
  tx_refunded: {
    reduce(state, e) {
      const st = slice(state)
      const p = e.payload
      const tx = st.ledger.find((x) => x.id === p.tx)
      // 別的分支上沒有那一筆、或已經退掉：什麼都不做
      if (!tx || tx.refunded) return
      // 改過帳戶的收入：先把改帳戶的轉帳退回來，才扣得到原本的帳戶
      const linked = st.ledger.filter((x) => x.of === tx.id && !x.refunded)
      for (const x of linked) x.refunded = { parts: giveBack(st, x.parts) }
      const refund: Refund = { parts: giveBack(st, tx.parts) }
      if (linked.length) refund.with = linked.map((x) => x.id)
      const debts = ((p.debts ?? []) as Links['debts']).map((d) => ({ ...structuredClone(d), delta: adjustDebt(st, d.debt, d.delta) }))
      if (debts.length) refund.debts = debts
      for (const d of debts) settleBills(st, d.debt.id)
      if (p.wage) {
        refund.wage = structuredClone(p.wage as Wage)
        addWage(st, structuredClone(refund.wage))
      }
      tx.refunded = refund
    },
    summary(e, ctx) {
      const tx = stateOf(ctx).ledger.find((x) => x.id === e.payload.tx)
      if (!tx?.refunded) return null
      const amount = Number(e.payload.amount)
      const names = accountsIn(tx.parts).map((id) => accountName(ctx, id)).join('、')
      const where = amount === 0 ? '的轉帳' : ''
      const how = amount < 0 ? `，退回${names}` : amount > 0 ? `，從${names}扣回` : ''
      const extra = [shortText(ctx, tx), String(e.payload.note ?? '')].filter(Boolean).map((x) => `；${x}`).join('')
      return `退掉了「${String(e.payload.what)}」${where}${amount ? ` ${signed(ctx, amount)}` : ''}${how}${extra}`
    },
    icon: 'wallet',
  },
  /** { tx, what, amount }：取消退款 */
  tx_refund_cancelled: {
    reduce(state, e) {
      const st = slice(state)
      const tx = st.ledger.find((x) => x.id === e.payload.tx)
      const refund = tx?.refunded
      if (!tx || !refund) return
      for (const p of refund.parts) move(st, p.account, -p.amount)
      for (const id of refund.with ?? []) {
        const x = st.ledger.find((t) => t.id === id)
        if (!x?.refunded) continue
        for (const p of x.refunded.parts) move(st, p.account, -p.amount)
        delete x.refunded
      }
      // 先拿掉退款記號：退掉的借款補回欠款本身，不是再記在它上面
      delete tx.refunded
      for (const d of refund.debts ?? []) {
        adjustDebt(st, d.debt, -d.delta)
        settleBills(st, d.debt.id)
      }
      if (refund.wage) takeWage(st, refund.wage.ref, refund.wage.amount)
    },
    summary: (e, ctx) => `取消退款：「${String(e.payload.what)}」${Number(e.payload.amount) ? ` ${signed(ctx, Number(e.payload.amount))}` : ''}`,
    icon: 'wallet',
  },
}

const find = (ctx: ModuleContext, id: unknown) => stateOf(ctx).ledger.find((x) => x.id === id)
const labelOf = (tx: Transaction) => tx.what || tx.category

/** 取消退款做得到嗎；做不到回傳理由 */
function cannotCancel(ctx: ModuleContext, tx: Transaction): string | null {
  const st = stateOf(ctx)
  const refund = tx.refunded!
  const moved = [refund, ...(refund.with ?? []).flatMap((id) => find(ctx, id)?.refunded ?? [])].flatMap((r) => r.parts)
  for (const id of accountsIn(moved)) {
    const need = amountIn(moved, id)
    const have = st.accounts.find((a) => a.id === id)?.balance ?? 0
    if (need > have) return `${accountName(ctx, id)}只剩 ${money(ctx, have)}，扣不回退掉時加回來的 ${money(ctx, need)}`
  }
  for (const d of refund.debts ?? [])
    if (d.delta > 0 && !voided(ctx, d.debt.id) && owedNow(st, d.debt.id) < d.delta) return '那筆欠款之後已經還掉了，取消退款會多付'
  const wage = refund.wage
  if (wage && (st.wages?.find((w) => w.ref === wage.ref)?.amount ?? 0) < wage.amount) return '待發的薪水已經發掉了，取消退款會多領一次'
  return null
}

const instant = (c: Pick<CommandHandler, 'type' | 'label' | 'description' | 'validate' | 'resolve'>): CommandHandler => ({ tier: 1, sources: ['ui'], instant: true, unlisted: true, params: { tx: '明細的 id' }, ...c })

export const refundCommands: CommandHandler[] = [
  instant({
    type: 'refund_tx',
    label: '退掉這一筆',
    description: '直接退掉交易紀錄上的一筆',
    validate(ctx, cmd) {
      const tx = find(ctx, cmd.params.tx)
      if (!tx) return reject('沒有這一筆')
      return tx.refunded ? reject('這一筆已經退過了') : { ok: true }
    },
    resolve(ctx, cmd) {
      const tx = find(ctx, cmd.params.tx)!
      const { debts, wage, notes } = linksOf(ctx, sourcesOf(ctx).get(tx.id))
      const note = [...new Set(notes)].join('、')
      ctx.emit('tx_refunded', { tx: tx.id, what: labelOf(tx), amount: tx.amount, ...(debts.length ? { debts: structuredClone(debts) } : {}), ...(wage ? { wage } : {}), ...(note ? { note } : {}) })
    },
  }),
  instant({
    type: 'cancel_refund',
    label: '取消退款',
    description: '退錯了，改回來',
    validate(ctx, cmd) {
      const tx = find(ctx, cmd.params.tx)
      if (!tx?.refunded) return reject('這一筆沒有退過')
      const why = cannotCancel(ctx, tx)
      return why ? reject(why) : { ok: true }
    },
    resolve(ctx, cmd) {
      const tx = find(ctx, cmd.params.tx)!
      ctx.emit('tx_refund_cancelled', { tx: tx.id, what: labelOf(tx), amount: tx.amount })
    },
  }),
]

/** 帶著「可能是同一筆」記號的事件（ADR 0068 第 4 點）：像的那一筆還在帳上、沒有退掉（像的是一張卡時一律算在） */
export function sameStands(ctx: ModuleContext, e: GameEvent): boolean {
  const was = ctx.state.events.find((x) => x.id === e.payload.maybeSame)
  const other = was && txIn(was)
  return other === undefined || stateOf(ctx).ledger.some((t) => t.id === other && !t.refunded)
}

/** 分不出是不是同一筆、照扣的記號：交易紀錄上也寫出來，玩家才找得到。其中一筆退掉就不寫（本輪變化也是，stillMaybeSame） */
function markedText(ctx: ModuleContext, made: GameEvent | undefined): string {
  const id = made?.payload.maybeSame
  if (!made || typeof id !== 'string' || !sameStands(ctx, made)) return ''
  const was = ctx.state.events.find((e) => e.id === id)
  // 記號上的說法是記的當下的口吻，事後看要改
  const said =
    typeof made.payload.maybeSameWas === 'string'
      ? made.payload.maybeSameWas.replace(/^這一輪/, '同一輪').replace(/^你剛說/, '你當時說').replace(/^還在等/, '當時還在等')
      : was?.summary
        ? `第 ${was.turn} 輪的「${was.summary}」`
        : ''
  return said ? `和${said}可能是同一筆` : ''
}

export interface LedgerExtra {
  /** 接在那一列第二行後面的 */
  notes: string[]
  refunded: boolean
  button: PanelButtonDef
}

/** 交易紀錄每一列要加的東西（一次算好事件的對照） */
export function ledgerExtras(ctx: ModuleContext): (tx: Transaction) => LedgerExtra {
  const sources = sourcesOf(ctx)
  return (tx) => {
    const source = sources.get(tx.id)
    if (tx.refunded) {
      const short = shortText(ctx, tx)
      return { notes: short ? [short] : [], refunded: true, button: { label: '取消退款', command: 'cancel_refund', params: { tx: tx.id } } }
    }
    const marked = markedText(ctx, source?.made)
    const hint = [...new Set(linksOf(ctx, source).notes)].join('、')
    return {
      notes: marked ? [marked] : [],
      refunded: false,
      button: { label: '退掉這一筆', command: 'refund_tx', params: { tx: tx.id }, hint: hint || (tx.amount > 0 ? '把這筆錢扣回去；只改帳，不改正文' : '把這筆錢加回去；只改帳，不改正文') },
    }
  }
}
