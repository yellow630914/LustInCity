// 核欠款（工單 record_treatment 第 4 點）：療程的欠款＝總價－累計付掉－付不出記成帳單的。這一輪記下的欠款寫錯了，就送 owe 改成算出來的數字。
// 還沒答應的療程不記欠款：這一輪新記下的，送 void_debt 拿掉。
// 只讀 economy 的查詢與這一輪的事件；沒有載入 economy 時什麼都不做。

import type { Command, ModuleContext } from '../../../kernel'
import { byId, findRef, flat, itemsOf, keysOf, nameArg, nameKeyOf, playerSaid } from './logic'
import type { Treatment } from './types'

/** economy.debts 回傳的一筆（只列用得到的欄位） */
export interface DebtView {
  id: string
  amount: number
  note?: string
  /** owe 記的（借的錢不算） */
  noted?: boolean
}

const thisTurn = (ctx: ModuleContext) => ctx.state.events.filter((e) => e.turn === ctx.state.turn)

/** 這一輪記過（新增或更正）的欠款 id */
const notedNow = (ctx: ModuleContext) => new Set(thisTurn(ctx).flatMap((e) => (e.type === 'debt_noted' ? [(e.payload.debt as DebtView).id] : [])))

/** 用 owe 記的、note 寫到這個療程的欠款 */
function debtsOf(ctx: ModuleContext, t: Treatment): DebtView[] {
  const keys = keysOf(t)
  return (ctx.query<DebtView[]>('economy.debts') ?? []).filter((d) => d.noted && keys.some((k) => flat(d.note ?? '').includes(k)))
}

/** 以前就欠著的（這一輪沒有記過它）：付錢時那筆欠款一起減少 */
export function oldDebt(ctx: ModuleContext, t: Treatment): DebtView | undefined {
  const now = notedNow(ctx)
  return debtsOf(ctx, t).find((d) => !now.has(d.id))
}

export function checkDebt(ctx: ModuleContext, t: Treatment): void {
  // 停掉的不核：之後欠多少是重新談的
  if (t.status === 'stopped' || t.price === undefined || t.paid === undefined) return
  const expected = t.price - t.paid - (t.billed ?? 0)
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
        ({ type, params: p }) => type === 'record_treatment' && p.status === 'accepted' && (byId(ctx, p.id)?.id === t.id || keysOf(t).includes(nameKeyOf(nameArg(p.name)))) && playerSaid(ctx, p.said),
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
