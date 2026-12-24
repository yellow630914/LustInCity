// 核欠款（工單 record_treatment 第 4 點）：療程的欠款＝總價－累計付掉－付不出記成帳單的。這一輪記下的欠款寫錯了，就送 owe 改成算出來的數字。
// 還沒答應的療程不記欠款：這一輪新記下的，送 void_debt 拿掉。
// 做完那一輪（正文寫做完了）還沒付清、也沒有別的記法的，差額送 owe 記成欠款（使用者決定 2026-12-24）。
// 只讀 economy 的查詢與這一輪的事件；沒有載入 economy 時什麼都不做。

import type { Command, ModuleContext } from '../../../kernel'
import { dayNumberOf } from '../../../kernel'
import { againCharge, asked, byId, clinicAt, clinicHere, debtsOf, findRef, flat, itemsOf, keysOf, nameArg, nameKeyOf, restOf, spentFor, type DebtView } from './logic'
import type { Treatment } from './types'

const thisTurn = (ctx: ModuleContext) => ctx.state.events.filter((e) => e.turn === ctx.state.turn)

/** 這一輪記過（新增或更正）的欠款 id */
const notedNow = (ctx: ModuleContext) => new Set(thisTurn(ctx).flatMap((e) => (e.type === 'debt_noted' ? [(e.payload.debt as DebtView).id] : [])))

/** 以前就欠著的（這一輪沒有記過它）：付錢時那筆欠款一起減少 */
export function oldDebt(ctx: ModuleContext, t: Treatment): DebtView | undefined {
  const now = notedNow(ctx)
  return debtsOf(ctx, t).find((d) => !now.has(d.id))
}

export function checkDebt(ctx: ModuleContext, t: Treatment): void {
  // 停掉的不核：之後欠多少是重新談的
  if (t.status === 'stopped' || t.price === undefined || (t.paid === undefined && !spentFor(ctx, t))) return
  const expected = restOf(ctx, t)
  if (expected <= 0) return
  // 寫到這個療程的欠款不只一筆（例：朋友另外墊了一部分）：分不出哪一筆該是多少，不動
  const mine = debtsOf(ctx, t)
  if (mine.length !== 1) return
  const d = mine[0]!
  if (d.amount === expected || !notedNow(ctx).has(d.id)) return
  // 還過一部分的不核：卡上的 paid 不知道那些還款（例：玩家自己按「還錢」），照算會把還掉的又加回去
  if (ctx.state.events.some((e) => e.type === 'debt_repaid' && e.payload.debtId === d.id)) return
  ctx.dispatch('owe', { debt: d.id, amount: expected })
}

/** 聽到欠款：找名稱寫在 note 裡的卡（對得上的名稱最長的優先，一樣長取最新的一張）；能不能核由 checkDebt 決定 */
export function checkNoted(ctx: ModuleContext, debt: DebtView): void {
  const note = flat(debt.note ?? '')
  const matched = (t: Treatment) => Math.max(0, ...keysOf(t).filter((k) => note.includes(k)).map((k) => k.length))
  const hit = [...itemsOf(ctx)]
    .reverse()
    .filter((t) => matched(t) > 0)
    .sort((a, b) => matched(b) - matched(a))[0]
  if (hit) checkDebt(ctx, hit)
}

/** 可能真的欠著錢的卡：接受過、還沒付清（不知道價錢的也算） */
const couldOwe = (t: Treatment) => t.acceptedAt !== undefined && (t.price === undefined || (t.paid ?? 0) < t.price)

/** 同一批萃取裡還有一筆會把它記成已接受（owe 寫在那一筆前面；M8-WB-05）：條件和真的接受時一樣 */
const agreeing = (ctx: ModuleContext, t: Treatment) =>
  thisTurn(ctx).some(
    (e) =>
      e.type === 'extraction_parsed' &&
      (e.payload.commands as Command[]).some(
        ({ type, params: p }) => type === 'record_treatment' && p.status === 'accepted' && (byId(ctx, p.id)?.id === t.id || keysOf(t).includes(nameKeyOf(nameArg(p.name)))) && !asked(ctx, t.name),
      ),
  )

/** 這一輪新記下、note 寫到一個玩家沒接受的療程的欠款，拿掉 */
export function voidDebts(ctx: ModuleContext): void {
  const fresh = thisTurn(ctx).flatMap((e) => (e.type === 'debt_noted' && !e.payload.before ? [(e.payload.debt as DebtView).id] : []))
  if (!fresh.length) return
  // 確認卡還沒回答的接受（可能還沒有卡）
  const asking = ctx.state.pending
    .filter((p) => p.command.type === 'accept_treatment')
    .map((p) => nameKeyOf(findRef(ctx, p.command.params.treatment)?.name ?? nameArg(p.command.params.treatment)))
    .filter(Boolean)
  for (const d of ctx.query<DebtView[]>('economy.debts') ?? []) {
    if (!fresh.includes(d.id)) continue
    const note = flat(d.note ?? '')
    const hit = (key: string) => note.includes(key)
    const cards = itemsOf(ctx).filter((t) => keysOf(t).some(hit))
    const unagreed = cards.some((t) => t.acceptedAt === undefined) || asking.some(hit)
    if (unagreed && !cards.some((t) => couldOwe(t) || agreeing(ctx, t))) ctx.dispatch('void_debt', { debt: d.id })
  }
}

/**
 * 這一輪別的記法已經交代了同一筆錢（記錄員沒寫療程名稱的 owe、寫成 spend 而不是 paid）：
 * 金額剛好是差額的就當作是它，不另外記
 */
function accounted(ctx: ModuleContext, amount: number): boolean {
  return thisTurn(ctx).some((e) => {
    if (e.type === 'debt_noted') return (e.payload.debt as DebtView).amount === amount
    if (e.source !== 'extraction' && e.source !== 'intent') return false
    const tx = e.payload.tx as { amount?: number } | undefined
    return (e.type === 'money_spent' || e.type === 'debt_repaid') && tx?.amount === -amount
  })
}

/** 這一輪做完的療程：沒付清就記欠款（一張卡只有做完那一輪會記） */
export function oweOnDone(ctx: ModuleContext): void {
  if (!ctx.has('economy')) return
  for (const t of itemsOf(ctx)) {
    if (t.performedTurn !== ctx.state.turn || t.status !== 'accepted') continue
    const rest = restOf(ctx, t)
    if (rest <= 0) continue
    if (debtsOf(ctx, t).length || accounted(ctx, rest)) continue
    const clinic = (t.place ? clinicAt(ctx, t.place) : null) ?? clinicHere(ctx)
    const to = (clinic && ctx.query<{ name: string }>('core.space.find', clinic.place)?.name) || '做療程的診所'
    ctx.dispatch('owe', { to, amount: rest, what: `${t.name}的費用` })
  }
}

/** 撤銷了「做完了」那一筆：做完沒付清記的欠款收回（系統記的不在撤銷連動裡） */
export function voidDone(ctx: ModuleContext, item: Treatment, before: Treatment | undefined): void {
  if (item.performedTurn !== ctx.state.turn || before?.performedTurn !== undefined) return
  const keys = keysOf(item)
  const mine = thisTurn(ctx).flatMap((e) => (e.type === 'debt_noted' && e.source === 'system' && !e.payload.before && keys.some((k) => flat((e.payload.debt as DebtView).note ?? '').includes(k)) ? [(e.payload.debt as DebtView).id] : []))
  for (const d of ctx.query<DebtView[]>('economy.debts') ?? []) if (mine.includes(d.id)) ctx.dispatch('void_debt', { debt: d.id })
}

/** 玩家按「補記」扣下了療程款：這一輪為這張卡記下的欠款跟著減（不然付了又欠著） */
export function settleAgain(ctx: ModuleContext, rejected: string): void {
  const c = ctx.state.events.find((e) => e.id === rejected)?.payload.command as Command | undefined
  const t = c?.type === 'charge' ? byId(ctx, c.params.ref) : undefined
  if (!t || t.price === undefined || !ctx.has('economy')) return
  if (restOf(ctx, t) > 0) return checkDebt(ctx, t)
  const now = notedNow(ctx)
  const mine = debtsOf(ctx, t)
  if (mine.length === 1 && now.has(mine[0]!.id)) ctx.dispatch('void_debt', { debt: mine[0]!.id, why: '已經付清' })
}

/**
 * 玩家撤銷了補記的療程款（錢由 economy 還回來）：跟著減的欠款也回來。改小的照算出來的改回去；
 * 整筆收回的照原來的再記一次（同一輪又撤銷了「做完了」，做完才記的那一筆就不用）
 */
export function unsettleAgain(ctx: ModuleContext, eventId: string): void {
  const e = ctx.state.events.find((x) => x.id === eventId)
  const t = e && byId(ctx, againCharge(ctx, e)?.card)
  if (!t || t.price === undefined || !ctx.has('economy')) return
  if (debtsOf(ctx, t).length) return checkDebt(ctx, t)
  const keys = keysOf(t)
  // 補記之後收回的最後一筆
  const gone = thisTurn(ctx)
    .flatMap((x) => (x.seq > e.seq && x.type === 'debt_note_reverted' && x.payload.why ? [x.payload.debt as DebtView] : []))
    .filter((d) => keys.some((k) => flat(d.note ?? '').includes(k)))
    .at(-1)
  if (!gone || restOf(ctx, t) <= 0) return
  const byDone = thisTurn(ctx).some((x) => x.type === 'debt_noted' && x.source === 'system' && !x.payload.before && (x.payload.debt as DebtView).id === gone.id)
  if (byDone && t.performedTurn !== ctx.state.turn) return
  ctx.dispatch('owe', { to: gone.creditor, amount: gone.amount, what: gone.note, ...(gone.due !== undefined ? { due: dayNumberOf(gone.due) } : {}) })
}
