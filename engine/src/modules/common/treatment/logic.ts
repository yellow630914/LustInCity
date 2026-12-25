// treatment 的共用邏輯：找卡、進度、清單上有哪些、參數的整理。都只讀。

import type { BodyPartId, Command, GameEvent, ModuleContext } from '../../../kernel'
import { AGAIN_PREFIX, BODY_PARTS, bodyPartId, clipText, dayNumberOf, DECISION_RECALL_TURNS, foldText } from '../../../kernel'
import { dataOf } from './data'
import { DAY, DONE, FEEL_DAYS, NAME_MAX, OVERDUE_DAYS, PROPOSAL_DAYS, TREATMENT_ID, type Clinic, type Treatment, type TreatmentState } from './types'

export const itemsOf = (ctx: ModuleContext) => ctx.slice<TreatmentState>(TREATMENT_ID)?.items ?? []

// ---- 參數 ----

export const str = (v: unknown, max?: number): string => {
  const s = typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : ''
  return max ? clipText(s, max) : s
}
export const nameArg = (v: unknown) => str(v, NAME_MAX)

/** 正整數；字串先去掉 drop（單位、逗號）。看不懂時 undefined */
function positive(v: unknown, drop: RegExp): number | undefined {
  let n = typeof v === 'number' ? v : NaN
  if (typeof v === 'string') {
    const t = v.replace(drop, '')
    if (/^\d+$/.test(t)) n = Number(t)
  }
  return Number.isSafeInteger(n) && n > 0 ? n : undefined
}
export const moneyArg = (v: unknown) => positive(v, /[,，\s¥￥$元]/g)
export const daysArg = (v: unknown) => positive(v, /\s|(天|日)後?$/g)
export const countArg = (v: unknown) => positive(v, /[\s第次]/g)

/** 認得的部位（id），照清單的順序；一個都不認得時 undefined */
export function partsArg(v: unknown): BodyPartId[] | undefined {
  const list: unknown[] = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[、,，\s]+/) : []
  const ids = new Set(list.map((x) => bodyPartId(x)))
  const out = BODY_PARTS.filter((p) => ids.has(p.id)).map((p) => p.id)
  return out.length ? out : undefined
}

/** 「主角做這個療程」這個決定的標題（ADR 0068）：accept_treatment 與 record_treatment 用同一個 */
export const decisionTitle = (name: string) => `做「${name}」`

/** 同一項還在等玩家回答 */
export const asked = (ctx: ModuleContext, name: string) => ctx.state.pending.some((p) => p.title === decisionTitle(name))

// ---- 找卡 ----

/** 比對用：全形、簡繁摺疊，去掉空白、標點與符號 */
export const flat = (t: string) => foldText(t).replace(/[\s\p{P}\p{S}\p{Cf}]/gu, '')
/** 名稱的比對鍵：另外去掉括號裡的字 */
export const nameKeyOf = (name: string) => flat(name.replace(/[（(【〔[][^）)】〕\]]*[）)】〕\]]/g, '')) || flat(name)

/** AI 常把清單上的 id 和名稱照抄在一起（「tr9 鼻型微調」；M8-WB-09）：整串對不到時拿第一個空白前的字再找 */
export const byId = (ctx: ModuleContext, id: unknown) => {
  const ref = str(id)
  const items = itemsOf(ctx)
  return items.find((t) => t.id === ref) ?? items.find((t) => t.id === ref.split(/\s/)[0])
}

/** 這張卡認得的名稱（名稱與改名前的短稱）的比對鍵 */
export const keysOf = (t: Treatment) => [t.name, ...(t.aliases ?? [])].map(nameKeyOf).filter(Boolean)

/** 同名的不只一張時取最新的（現在這一次的） */
export function byName(ctx: ModuleContext, name: string): Treatment | undefined {
  const key = nameKeyOf(name)
  return key ? [...itemsOf(ctx)].reverse().find((t) => keysOf(t).includes(key)) : undefined
}

/** accept_treatment、decline_treatment 的 treatment：卡的 id 或名稱 */
export const findRef = (ctx: ModuleContext, ref: unknown) => byId(ctx, ref) ?? byName(ctx, str(ref))

// ---- 回診 ----

/** 行事曆的一筆（只列用得到的欄位） */
export interface Visit {
  id: string
  title?: string
  start: number
  owner?: string
  ref?: string
}

const VISIT_WORDS = ['回診', '複診', '復診'].map(flat)

/** 這個標題是在記這張卡的回診：寫到療程名稱，或寫明回診 */
export function isVisitOf(t: Treatment, title: string | undefined): boolean {
  const text = flat(title ?? '')
  return [...keysOf(t), ...VISIT_WORDS].some((w) => text.includes(w))
}

/** 那一天玩家自己（或照正文）已經記下的回診（M8-WB-04）：有的話不另外排，卡上照它的時間 */
export function ownVisit(ctx: ModuleContext, t: Treatment, start: number): Visit | undefined {
  const day = dayNumberOf(start)
  return (ctx.query<Visit[]>('core.calendar.entries') ?? []).find((e) => !e.owner && dayNumberOf(e.start) === day && isVisitOf(t, e.title))
}

// ---- 進度 ----

/** 接受了但還沒做（日期沒定、或約在某一天）：部位不動、不算天數（AI-82） */
export const waiting = (t: Treatment) => t.status === 'accepted' && (t.pending === true || t.opAt !== undefined)

/** 進度從哪一刻算：改天做的是做的那一刻，其他是接受的時候 */
const startOf = (ctx: ModuleContext, t: Treatment) => t.startAt ?? t.acceptedAt ?? ctx.state.time

/** 開始做之後過了幾天（整天） */
export const elapsedDays = (ctx: ModuleContext, t: Treatment) => Math.floor((ctx.state.time - startOf(ctx, t)) / DAY)

/** 進度的第幾格（0–4） */
export function stepOf(ctx: ModuleContext, t: Treatment): number {
  if (t.status === 'stopped') return t.stoppedStep ?? 0
  if (t.status !== 'accepted' || waiting(t)) return 0
  if (!t.days) return DONE
  return Math.max(0, Math.min(DONE, Math.floor((DONE * (ctx.state.time - startOf(ctx, t))) / (t.days * DAY))))
}

// 第一格的說法（使用者決定 2026-12-24：荷爾蒙預設 180 天，第 45 天是「剛有一點點」）
const STEP_WORDS = ['剛開始，還看不出來', '剛有一點點，大約四分之一', '大約一半', '大約四分之三', '完成']

/** 走到哪裡的說法 */
export const progressWord = (ctx: ModuleContext, t: Treatment) => STEP_WORDS[stepOf(ctx, t)]!

/** 做過幾次：分次的看紀錄；沒有紀錄的，做完了就是 1 */
export const countOf = (t: Treatment) => t.log?.at(-1)?.n ?? (t.status !== 'proposed' && !waiting(t) && (t.performedTurn !== undefined || t.startAt !== undefined) ? 1 : 0)

/** 套餐還有沒做的次數 */
export const more = (t: Treatment) => t.times !== undefined && countOf(t) < t.times

/** 「已做 2／12 次，上次 3 天前」；不是分次的、還沒做的是空字串 */
export function tallyText(ctx: ModuleContext, t: Treatment): string {
  const n = countOf(t)
  if (!n || (!t.times && !t.log)) return ''
  const last = t.log?.at(-1)
  const ago = last && dayNumberOf(ctx.state.time) - dayNumberOf(last.at)
  return `${t.times ? `已做 ${n}／${t.times}` : `做過 ${n}`} 次${ago === undefined ? '' : `，上次${ago === 0 ? '今天' : ago === 1 ? '昨天' : ` ${ago} 天前`}`}`
}

/** 接受超過一天、也走完了（套餐要次數做滿）：再說要做就是另一次 */
export const done = (ctx: ModuleContext, t: Treatment) => t.status === 'accepted' && elapsedDays(ctx, t) >= 1 && stepOf(ctx, t) >= DONE && !more(t)

/** 還沒做的那張卡：什麼時候做 */
export function whenText(ctx: ModuleContext, t: Treatment): string {
  if (t.opAt === undefined) return '日期未定'
  const days = dayNumberOf(t.opAt) - dayNumberOf(ctx.state.time)
  return days > 0 ? `預定 ${days} 天後` : '預定今天'
}

/** 給人與 AI 看的進度，例：「大約四分之一（第 15 天／約 60 天）」「完成」 */
export function progressText(ctx: ModuleContext, t: Treatment): string {
  if (waiting(t)) return `還沒做（${whenText(ctx, t)}）`
  const step = stepOf(ctx, t)
  if (step >= DONE) return STEP_WORDS[DONE]!
  if (t.status === 'stopped') return `${STEP_WORDS[step]}（中途停了，停在這個程度）`
  return `${progressWord(ctx, t)}（第 ${elapsedDays(ctx, t)} 天／約 ${t.days} 天）`
}

/** 部位維護已經寫到第幾格（partWork 是核心的資料，只讀） */
export const writtenStep = (ctx: ModuleContext, t: Treatment) => ctx.state.protagonist.partWork?.steps[t.id] ?? 0

/** 過了回診幾天（1–14 才有）；其他時候 undefined */
export function overdueDays(ctx: ModuleContext, t: Treatment): number | undefined {
  if (t.status !== 'accepted' || t.next === undefined || t.next >= ctx.state.time) return undefined
  const n = dayNumberOf(ctx.state.time) - dayNumberOf(t.next)
  return n >= 1 && n <= OVERDUE_DAYS ? n : undefined
}

// ---- 可以談的地點 ----

const within = (ctx: ModuleContext, id: string, area: string) => ctx.query<boolean>('core.space.within', id, area) ?? id === area

/** 主角所在、離主角最近（最裡層）的可以談的地點 */
export function clinicAt(ctx: ModuleContext, place: string): { place: string; clinic: Clinic } | null {
  const clinics = dataOf(ctx.world).clinics
  const hits = Object.keys(clinics).filter((id) => within(ctx, place, id))
  const nearest = hits.find((a) => hits.every((b) => within(ctx, a, b))) ?? hits[0]
  return nearest ? { place: nearest, clinic: clinics[nearest]! } : null
}
export const clinicHere = (ctx: ModuleContext) => clinicAt(ctx, ctx.state.locationId)

// ---- 欠款 ----

/** economy.debts 回傳的一筆（只列用得到的欄位） */
export interface DebtView {
  id: string
  creditor: string
  amount: number
  due?: number
  note?: string
  /** owe 記的（借的錢不算） */
  noted?: boolean
}

/** 用 owe 記的、note 寫到這個療程的欠款 */
export function debtsOf(ctx: ModuleContext, t: Treatment): DebtView[] {
  const keys = keysOf(t)
  return (ctx.query<DebtView[]>('economy.debts') ?? []).filter((d) => d.noted && keys.some((k) => flat(d.note ?? '').includes(k)))
}

// 記錄員常把押金、手術費記成一般的花費（spend）而不是療程的 paid：看得出是這個療程的也算付過
const FEE = /押金|訂金|頭款|首付|尾款|手術費|療程費/
const FOR_CARE = /手術|住院|療程/

/** economy 的花費事件裡用得到的欄位 */
interface Spent {
  amount: number
  what?: string
  party?: string
}

/** 這個事件是按「補記」扣下的療程款時，是哪一張卡的、沒有扣的那一行是哪一個事件 */
export function againCharge(ctx: ModuleContext, e: GameEvent): { card: string; rejected: string } | undefined {
  if (!e.causedBy?.startsWith(AGAIN_PREFIX)) return undefined
  const rejected = e.causedBy.slice(AGAIN_PREFIX.length)
  const c = ctx.state.events.find((x) => x.id === rejected)?.payload.command as Command | undefined
  return c?.type === 'charge' && typeof c.params.ref === 'string' ? { card: c.params.ref, rejected } : undefined
}

/** 一筆扣款事件扣了多少（花費、還款，付不出記成帳單的也算交代了） */
function chargedAmount(e: GameEvent): number {
  if (e.type === 'money_spent') return -(e.payload.tx as Spent).amount
  if (e.type === 'debt_repaid') return e.payload.amount as number
  return e.type === 'bill_overdue' ? (e.payload.bill as { amount: number }).amount : 0
}

/**
 * 接受之後，卡片的 paid、billed 以外交代掉這個療程款的每一筆：用一般花費付的（同一輪又記在 paid 的那一筆不重複算），
 * 和玩家按「補記」扣下的。照事件算：撤銷、重新生成跟著退
 */
function spendsFor(ctx: ModuleContext, t: Treatment): { turn: number; amount: number }[] {
  if (t.status !== 'accepted' || t.acceptedTurn === undefined) return []
  const clinic = t.place ? clinicAt(ctx, t.place) : null
  const at = clinic ? [clinic.place, ctx.query<{ name: string }>('core.space.find', clinic.place)?.name] : []
  // 沒寫療程名稱的，只有一張還欠著錢的卡時才認
  const only = itemsOf(ctx).filter((x) => x.status === 'accepted' && restOnCard(x) > 0).length === 1
  const events = ctx.state.events.filter((e) => e.turn >= t.acceptedTurn!)
  const undone = new Set(events.filter((e) => e.type === 'undone').map((e) => e.payload.eventId))
  // 各輪記在 paid 的金額
  const paid = events.flatMap((e) => {
    const item = e.payload.item as Treatment | undefined
    if (e.type !== 'treatment_recorded' || item?.id !== t.id || undone.has(e.id)) return []
    const amount = (item.paid ?? 0) - ((e.payload.before as Treatment | undefined)?.paid ?? 0)
    return amount > 0 ? [{ turn: e.turn, amount }] : []
  })
  const out: { turn: number; amount: number }[] = []
  for (const e of events) {
    if (undone.has(e.id)) continue
    if (againCharge(ctx, e)?.card === t.id) {
      const amount = chargedAmount(e)
      if (amount) out.push({ turn: e.turn, amount })
      continue
    }
    // 模組自己扣的（charge）不是一般花費
    if (e.type !== 'money_spent' || e.payload.charge === true) continue
    if (e.source !== 'extraction' && e.source !== 'intent' && e.payload.story !== true) continue
    const tx = e.payload.tx as Spent
    const what = flat(tx.what ?? '')
    const named = keysOf(t).some((k) => what.includes(k))
    if (!named && !(only && FEE.test(what) && (FOR_CARE.test(what) || at.includes(tx.party)))) continue
    const i = paid.findIndex((p) => p.turn === e.turn && p.amount === -tx.amount)
    if (i >= 0) paid.splice(i, 1)
    else out.push({ turn: e.turn, amount: -tx.amount })
  }
  return out
}

/** 上面那些的合計 */
export const spentFor = (ctx: ModuleContext, t: Treatment) => spendsFor(ctx, t).reduce((n, x) => n + x.amount, 0)

/**
 * 正文又寫到已經付過的那一筆（story-decides §5 第 5 點）：前幾輪付過同樣的數目，或加上去超過總價。
 * 這一輪才接受的不算（同一輪送兩次的另外比 paidMark）
 */
export function paidBefore(ctx: ModuleContext, t: Treatment, amount: number): boolean {
  // 前幾輪先寫成一般花費的（名目看不出是這個療程的也算；economy 認）。這一輪的由 charge 抵
  const clinic = t.place ? clinicAt(ctx, t.place) : null
  const to = clinic ? ctx.query<{ name: string }>('core.space.find', clinic.place)?.name : undefined
  if (ctx.query<boolean>('economy.paidAlready', amount, { what: t.name, to }) === true) return true
  if (t.acceptedTurn === ctx.state.turn) return false
  const recent = (turn: number) => turn < ctx.state.turn && turn >= ctx.state.turn - DECISION_RECALL_TURNS
  const [turn, last] = (t.paidMark ?? '').split(':').map(Number)
  if (last === amount && recent(turn!)) return true
  if (spendsFor(ctx, t).some((x) => x.amount === amount && recent(x.turn))) return true
  return t.price !== undefined && (t.paid ?? 0) + (t.billed ?? 0) + spentFor(ctx, t) + amount > t.price
}

/** 總價扣掉記在卡上的（付掉的、付不出記成帳單的） */
const restOnCard = (t: Treatment) => (t.price === undefined ? 0 : t.price - (t.paid ?? 0) - (t.billed ?? 0))

/** 總價還沒付掉的（用一般花費付的也扣掉） */
export const restOf = (ctx: ModuleContext, t: Treatment) => restOnCard(t) - (t.price === undefined ? 0 : spentFor(ctx, t))

/** 做完了還沒付清的金額：有欠款時照欠款（自己還掉就沒有了），還沒記欠款的只有做完那一輪 */
export function unpaidOf(ctx: ModuleContext, t: Treatment): number | undefined {
  if (t.performedTurn === undefined || t.status !== 'accepted' || restOnCard(t) <= 0 || !ctx.has('economy')) return undefined
  const rest = restOf(ctx, t)
  if (rest <= 0) return undefined
  const owed = debtsOf(ctx, t).reduce((n, d) => n + d.amount, 0)
  if (owed) return Math.min(owed, rest)
  return t.performedTurn === ctx.state.turn ? rest : undefined
}

// ---- 清單 ----

/** 給 AI 的清單上有哪些卡（工單「提示詞」P0） */
export function listed(ctx: ModuleContext): Treatment[] {
  const here = !!clinicHere(ctx)
  return itemsOf(ctx).filter((t) => {
    // 主角不知道的另外列（present.ts），不在一般的清單上
    if (t.secret) return false
    if (t.status === 'proposed') return here || ctx.state.time - t.at <= PROPOSAL_DAYS * DAY
    if (t.status !== 'accepted') return false
    if (more(t)) return true
    if (unpaidOf(ctx, t) !== undefined || waiting(t) || (t.seen !== undefined && dayNumberOf(t.seen) === dayNumberOf(ctx.state.time))) return true
    if (!t.effect || !t.parts?.length) return elapsedDays(ctx, t) < (t.days ?? 0) + FEEL_DAYS || overdueDays(ctx, t) !== undefined
    return writtenStep(ctx, t) < DONE || overdueDays(ctx, t) !== undefined
  })
}

/** 金額：有 economy 時照它的貨幣寫法 */
export const money = (ctx: ModuleContext, n: number) => ctx.query<string>('economy.format', n) ?? `${n.toLocaleString('en-US')} 元`
