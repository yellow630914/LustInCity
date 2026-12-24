// contract 的事件（工單 §5）：狀態只在 reducer 裡改；payload 建立後不可變，進狀態的物件一律複製（INV-12）。
// 約定：contract_signed.contract 與 contract_ended.contract 是完整的 Contract 複本（organization 讀 party、kind、position、positionTitle、id；housing 讀 kind、subject、id）。

import type { EventDef, EventReducer, GameEvent, GameState, ModuleContext } from '../../../kernel'
import { formatDay } from '../../../kernel'
import { money, nameOfParty, payOf, upfrontOf } from './rules'
import { CONTRACT_ID, PROGRESS_MONTHS, type Contract, type ContractState, type Offer } from './types'

const st = (state: GameState) => state.modules[CONTRACT_ID] as ContractState
const obj = <T>(v: unknown) => v as T

/** 事件 payload 裡的合約 id → 標題（摘要用；找不到回傳 id） */
function titleOf(ctx: ModuleContext, id: unknown): string {
  const s = ctx.slice<ContractState>(CONTRACT_ID)
  return s?.contracts.find((c) => c.id === id)?.title ?? s?.offers.find((o) => o.id === id)?.title ?? String(id)
}

const removeOffer = (state: GameState, id: unknown) => {
  const s = st(state)
  s.offers = s.offers.filter((o) => o.id !== id)
}

const clauseOf = (state: GameState, contract: unknown, number: unknown) => st(state).contracts.find((c) => c.id === contract)?.clauses.find((c) => c.number === number)

/** instead（ADR 0064）：同一份邀約換了條件，舊的那一份同時拿掉 */
const reduceOfferMade: EventReducer = (state, e) => {
  if (e.payload.instead !== undefined) removeOffer(state, e.payload.instead)
  st(state).offers.push(structuredClone(obj<Offer>(e.payload.offer)))
}
const reduceOfferGone: EventReducer = (state, e) => removeOffer(state, obj<Offer>(e.payload.offer).id)

const reduceRead: EventReducer = (state, e) => {
  const s = st(state)
  const target = e.payload.target
  const list = e.payload.kind === 'offer' ? s.offers.find((o) => o.id === target)?.clauses : s.contracts.find((c) => c.id === target)?.clauses
  for (const c of list ?? []) c.read = true
}

const reduceSigned: EventReducer = (state, e) => {
  st(state).contracts.push(structuredClone(obj<Contract>(e.payload.contract)))
  removeOffer(state, e.payload.offer)
}

const reduceRenewed: EventReducer = (state, e) => {
  const c = st(state).contracts.find((x) => x.id === e.payload.id)
  if (c) c.endsAt = Number(e.payload.endsAt)
  removeOffer(state, e.payload.offer)
}

const reduceRevised: EventReducer = (state, e) => {
  const c = st(state).contracts.find((x) => x.id === e.payload.id)
  if (!c) return
  c.title = String(e.payload.title)
  c.clauses = structuredClone(obj<Contract['clauses']>(e.payload.clauses))
  if (typeof e.payload.endsAt === 'number') c.endsAt = e.payload.endsAt
}

const reduceEnded: EventReducer = (state, e) => {
  // 合約沒了，它的續約邀約也不用回了
  st(state).offers = st(state).offers.filter((o) => o.renews !== e.payload.id)
  const c = st(state).contracts.find((x) => x.id === e.payload.id)
  if (!c) return
  c.status = 'ended'
  c.endedAt = e.at
  c.endReason = e.payload.reason as Contract['endReason']
  // 沒扣完的墊付：換約時已經併進新合約，解約時付清，對方終止不追
  c.owed = 0
  // 主角自己解約時一切攤開（INV-63）
  if (e.payload.reason === 'player') for (const k of c.clauses) k.read = true
}

const reduceTriggered: EventReducer = (state, e) => {
  const c = clauseOf(state, e.payload.contract, e.payload.number)
  if (!c) return
  c.triggered = e.at
  c.read = true
}

const reduceBreached: EventReducer = (state, e) => {
  st(state).contracts.find((c) => c.id === e.payload.contract)?.breaches.push({ period: Number(e.payload.period), number: String(e.payload.number), note: String(e.payload.note), ...(typeof e.payload.text === 'string' ? { text: e.payload.text } : {}) })
}

const reduceBreachRemoved: EventReducer = (state, e) => {
  const c = st(state).contracts.find((x) => x.id === e.payload.contract)
  if (!c) return
  for (let i = c.breaches.length - 1; i >= 0; i--) {
    const b = c.breaches[i]!
    if (b.period === Number(e.payload.period) && b.number === e.payload.number && b.note === e.payload.note) {
      c.breaches.splice(i, 1)
      return
    }
  }
}

const reduceOffset: EventReducer = (state, e) => {
  const c = st(state).contracts.find((x) => x.id === e.payload.contract)
  if (c) c.owed = Math.max(0, c.owed - Number(e.payload.amount))
}

const reduceWork: EventReducer = (state, e) => {
  const s = st(state)
  const id = String(e.payload.contract)
  const period = Number(e.payload.period)
  const months = (s.progress[id] ??= {})
  const cell = (months[period] ??= { minutes: 0, pay: 0 })
  cell.minutes += Number(e.payload.minutes)
  cell.pay += Number(e.payload.pay)
  // 只留最近幾個月
  for (const k of Object.keys(months).map(Number).sort((a, b) => b - a).slice(PROGRESS_MONTHS)) delete months[k]
}

// ---- 照玩家的話直接簽的（ADR 0065）、正文替主角決定的（told；ADR 0068），明顯通知：寫清楚和誰簽了什麼、付了多少。按鈕、確認卡是玩家自己按的，不通知 ----

/** 開頭：玩家自己說的「照你說的，」；正文替主角決定的「主角」 */
const who = (told: boolean) => (told ? '主角' : '照你說的，')

function signedNotice(ctx: ModuleContext, e: GameEvent, told: boolean): string {
  const c = obj<Contract>(e.payload.contract)
  const paid = ctx.has('economy') ? upfrontOf(c.clauses) : 0
  const old = ((e.payload.replaces as unknown[] | undefined) ?? []).map((id) => titleOf(ctx, id))
  const pay = payOf(ctx, c)
  // 錢不夠的不能寫成付了全額
  const short = shortfallOf(ctx, e)
  return `${who(told)}和${nameOfParty(c)}簽下${c.title}${c.positionTitle ? `（職位：${c.positionTitle}${pay ? `，${pay}` : ''}）` : ''}${old.length ? `，取代${old.join('、')}` : ''}${short ? `。${short}` : paid > 0 ? `，付了 ${money(ctx, paid)}` : ''}${typeof e.payload.maybeSameWas === 'string' ? `（和${e.payload.maybeSameWas}可能是同一份）` : ''}`
}

/** 這個決定扣錢時錢不夠的那一句（付清了、沒有經濟模組時是 null） */
const shortfallOf = (ctx: ModuleContext, e: GameEvent) => ctx.query<string | null>('economy.shortfall', e.id) ?? null

const renewedNotice = (ctx: ModuleContext, e: GameEvent, told: boolean): string => `${who(told)}續租了${titleOf(ctx, e.payload.id)}，租到${formatDay(ctx.world.calendar, Number(e.payload.endsAt))}`

export const contractEvents: Record<string, EventReducer | EventDef> = {
  offer_made: {
    reduce: reduceOfferMade,
    summary: (e) => (e.payload.instead === undefined ? `${nameOfParty(obj<Offer>(e.payload.offer))}提出${obj<Offer>(e.payload.offer).title}` : offerChangedText(obj<Offer>(e.payload.offer))),
    icon: 'file',
    undo: true,
  },
  offer_declined: { reduce: reduceOfferGone, summary: (e) => `拒絕了${obj<Offer>(e.payload.offer).title}`, icon: 'file', undo: true },
  offer_expired: { reduce: reduceOfferGone, summary: (e) => `${obj<Offer>(e.payload.offer).title}的邀約過期了`, icon: 'file' },
  contract_read: { reduce: reduceRead, summary: (e, ctx) => `細讀了${titleOf(ctx, e.payload.target)}`, icon: 'file' },
  // 撤銷：押金、預付、住處與門禁卡、職位、被取代的舊合約，都由 kernel 一起退（ADR 0070）
  contract_signed: { reduce: reduceSigned, summary: (e) => `簽下${obj<Contract>(e.payload.contract).title}`, icon: 'file', undo: true, importance: 4, notice: (e, ctx, told) => (told || e.source === 'intent' ? signedNotice(ctx, e, told) : null), stillMaybeSame: (ctx, e) => ctx.slice<ContractState>(CONTRACT_ID)!.contracts.some((c) => c.id === e.payload.like && c.status === 'active') },
  contract_renewed: { reduce: reduceRenewed, summary: (e, ctx) => `續租了${titleOf(ctx, e.payload.id)}`, icon: 'file', undo: true, importance: 4, notice: (e, ctx, told) => (told || e.source === 'intent' ? renewedNotice(ctx, e, told) : null) },
  // 正文談成的協議換了條文或續約：同一張；只換條文不通知
  contract_revised: {
    reduce: reduceRevised,
    summary: (e, ctx) => (e.payload.renewed === true ? `${String(e.payload.title)}續約到${formatDay(ctx.world.calendar, Number(e.payload.endsAt))}` : `${String(e.payload.title)}的條文改了`),
    icon: 'file',
    undo: true,
    notice: (e, ctx, told) => (told && e.payload.renewed === true ? `主角和${String(e.payload.partyName)}續約了${String(e.payload.title)}，到${formatDay(ctx.world.calendar, Number(e.payload.endsAt))}` : null),
  },
  contract_ended: {
    reduce: reduceEnded,
    summary: (e) => `${obj<Contract>(e.payload.contract).title}終止`,
    icon: 'file',
    undo: true,
    // 只有主角自己解約：換約時舊的先結束，通知要留給簽約那一則
    notice: (e, ctx, told) => {
      const c = obj<Contract>(e.payload.contract)
      if (!told || e.payload.reason !== 'player') return null
      const short = shortfallOf(ctx, e)
      return `主角解除了和${nameOfParty(c)}的${c.title}。${short ? `${short}。` : ''}`
    },
  },
  clause_triggered: { reduce: reduceTriggered, summary: (e, ctx) => `${titleOf(ctx, e.payload.contract)}第 ${e.payload.number} 條生效`, icon: 'file', importance: 4 },
  clause_breached: {
    reduce: reduceBreached,
    // 和 resolve 寫的事實同一句：撤銷時連回合紀要裡的那一句一起移除
    summary: (e, ctx) => breachText(ctx, e),
    icon: 'file',
    undo: (ctx, e) => void ctx.emit('breach_removed', { ...e.payload }),
  },
  breach_removed: { reduce: reduceBreachRemoved, hidden: true },
  hours_checked: {
    reduce: () => {},
    summary: (e, ctx) => (e.payload.met === true ? undefined : `${titleOf(ctx, e.payload.contract)}第 ${e.payload.number} 條：時數不足`),
    icon: 'clock',
  },
  offset_charged: { reduce: reduceOffset, hidden: true },
  work_counted: { reduce: reduceWork, hidden: true },
}

export const offerChangedText = (o: Offer) => `${nameOfParty(o)}改了${o.title}的條件`

export function breachText(ctx: ModuleContext, e: Pick<GameEvent, 'payload'>): string {
  return `違反了${titleOf(ctx, e.payload.contract)}第 ${e.payload.number} 條：${e.payload.note}`
}
