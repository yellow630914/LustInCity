// treatment 的共用邏輯：找卡、進度、清單上有哪些、參數的整理。都只讀。

import type { BodyPartId, ModuleContext } from '../../../kernel'
import { BODY_PARTS, bodyPartId, clipText, dayNumberOf, foldText } from '../../../kernel'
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

/** 認得的部位（id），照清單的順序；一個都不認得時 undefined */
export function partsArg(v: unknown): BodyPartId[] | undefined {
  const list: unknown[] = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[、,，\s]+/) : []
  const ids = new Set(list.map((x) => bodyPartId(x)))
  const out = BODY_PARTS.filter((p) => ids.has(p.id)).map((p) => p.id)
  return out.length ? out : undefined
}

/** 萃取寫「已接受」要兩個條件都成立：沒有還在等玩家回答的接受，而且那句話真的是玩家這一輪說的 */
export const playerSaid = (ctx: ModuleContext, said: unknown) =>
  !ctx.state.pending.some((p) => p.command.type === 'accept_treatment') && ctx.query<boolean>('core.turn.said', said) === true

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

/** 接受了但還沒做（日期沒定、或還沒到那一天）：部位不動、不算天數（AI-82） */
export const waiting = (ctx: ModuleContext, t: Treatment) => t.status === 'accepted' && (t.pending === true || (t.opAt ?? 0) > ctx.state.time)

/** 進度從哪一刻算：改天做的是那一天，其他是接受的時候 */
const startOf = (ctx: ModuleContext, t: Treatment) => t.opAt ?? t.acceptedAt ?? ctx.state.time

/** 開始做之後過了幾天（整天） */
export const elapsedDays = (ctx: ModuleContext, t: Treatment) => Math.floor((ctx.state.time - startOf(ctx, t)) / DAY)

/** 進度的第幾格（0–4） */
export function stepOf(ctx: ModuleContext, t: Treatment): number {
  if (t.status === 'stopped') return t.stoppedStep ?? 0
  if (t.status !== 'accepted' || waiting(ctx, t)) return 0
  if (!t.days) return DONE
  return Math.max(0, Math.min(DONE, Math.floor((DONE * (ctx.state.time - startOf(ctx, t))) / (t.days * DAY))))
}

const STEP_WORDS = ['剛開始，還看不出來', '大約四分之一', '大約一半', '大約四分之三', '完成']

/** 接受超過一天、也走完了：再說要做就是另一次 */
export const done = (ctx: ModuleContext, t: Treatment) => t.status === 'accepted' && elapsedDays(ctx, t) >= 1 && stepOf(ctx, t) >= DONE

/** 還沒做的那張卡：什麼時候做 */
export const whenText = (ctx: ModuleContext, t: Treatment) => (t.pending || t.opAt === undefined ? '日期未定' : `預定 ${Math.max(1, dayNumberOf(t.opAt) - dayNumberOf(ctx.state.time))} 天後`)

/** 給人與 AI 看的進度，例：「大約四分之一（第 15 天／約 60 天）」「完成」 */
export function progressText(ctx: ModuleContext, t: Treatment): string {
  if (waiting(ctx, t)) return `還沒做（${whenText(ctx, t)}）`
  const step = stepOf(ctx, t)
  if (step >= DONE) return STEP_WORDS[DONE]!
  if (t.status === 'stopped') return `${STEP_WORDS[step]}（中途停了，停在這個程度）`
  return `${STEP_WORDS[step]}（第 ${elapsedDays(ctx, t)} 天／約 ${t.days} 天）`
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

// ---- 清單 ----

/** 給 AI 的清單上有哪些卡（工單「提示詞」P0） */
export function listed(ctx: ModuleContext): Treatment[] {
  const here = !!clinicHere(ctx)
  return itemsOf(ctx).filter((t) => {
    if (t.status === 'proposed') return here || ctx.state.time - t.at <= PROPOSAL_DAYS * DAY
    if (t.status !== 'accepted') return false
    if (waiting(ctx, t) || (t.seen !== undefined && dayNumberOf(t.seen) === dayNumberOf(ctx.state.time))) return true
    if (!t.effect || !t.parts?.length) return elapsedDays(ctx, t) < (t.days ?? 0) + FEEL_DAYS || overdueDays(ctx, t) !== undefined
    return writtenStep(ctx, t) < DONE || overdueDays(ctx, t) !== undefined
  })
}

/** 金額：有 economy 時照它的貨幣寫法 */
export const money = (ctx: ModuleContext, n: number) => ctx.query<string>('economy.format', n) ?? `${n.toLocaleString('en-US')} 元`
