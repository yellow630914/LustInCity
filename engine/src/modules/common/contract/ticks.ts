// contract 的 tick 與訂閱（工單 §6）。
// 每天：過期的邀約、發作的條款。每月（月初結算上個月，一次跨過好幾個月時每個月各算一次，照 economy.monthly 的寫法）：
// min_hours、guarantee、debt_offset。限制靠條文與提示詞：時數不足只寫事實與鉤子，不自動罰款、不自動解約（決定 D8）。

import type { EventSubscription, ModuleContext, Resolution, TickHandler, TimeSpan } from '../../../kernel'
import { MINUTES_PER_DAY, periodIndex } from '../../../kernel'
import { endContract } from './commands'
import { activeContracts, monthOf, ofType, param, stateOf } from './rules'
import type { Contract } from './types'

/** 一次最多算幾天的界線（時間一次跳很久時的安全網） */
const MAX_SIM_DAYS = 3700

// ---- 每天 ----

function dailyRun(ctx: ModuleContext, span: TimeSpan, out: Resolution) {
  const now = span.to
  for (const offer of [...stateOf(ctx).offers]) {
    if (offer.expires > now) continue
    ctx.emit('offer_expired', { offer: structuredClone(offer) })
    out.facts.push(`${offer.title}的邀約過期了`)
  }
  for (const c of activeContracts(ctx).map((x) => structuredClone(x))) {
    // 到期：照對方終止的流程結束（房租停、押金退、搬出），之後要續住得重新簽
    if (c.endsAt !== undefined && c.endsAt <= now) {
      endContract(ctx, c, 'party', '到期')
      out.facts.push(`${c.title}到期了`)
      out.hooks.push({ ai: `${c.title}今天到期了`, player: `${c.title}到期了` })
      continue
    }
    for (const k of c.clauses) {
      if (!k.trigger || k.triggered !== undefined || k.trigger.at > now) continue
      const t = k.trigger
      ctx.emit('clause_triggered', { contract: c.id, number: k.number, text: t.text })
      out.facts.push(`${c.title}第 ${k.number} 條生效：${t.text}`)
      out.hooks.push({ ai: `${c.title}第 ${k.number} 條生效了：${t.text}（條文：${k.text}）`, player: `${c.title}第 ${k.number} 條生效了：${t.text}` })
      if (t.stress && ctx.has('body')) ctx.dispatch('modify_stress', { delta: t.stress, reason: `${c.title}第 ${k.number} 條生效` })
    }
  }
}

// ---- 每月 ----

const hoursText = (minutes: number) => String(Math.round((minutes / 60) * 10) / 10)

/** 一份合約結算 period 那個月 */
function settle(ctx: ModuleContext, c: Contract, period: number, out: Resolution) {
  const first = monthOf(ctx, c.signedAt) === period // 簽約的那個月：時數與保底不算，墊付照扣
  const month = stateOf(ctx).progress[c.id]?.[period]
  const minutes = month?.minutes ?? 0
  const income = month?.pay ?? 0
  let hoursMet = true
  if (!first)
    for (const k of ofType(c.clauses, 'min_hours')) {
      const needed = Math.round(param(k, 'hours') * 60)
      const met = minutes >= needed
      ctx.emit('hours_checked', { contract: c.id, number: k.number, period, minutes, needed, met })
      if (met) continue
      hoursMet = false
      const line = `${c.title}第 ${k.number} 條：時數不足（上個月 ${hoursText(minutes)} 小時，要 ${hoursText(needed)} 小時）`
      out.facts.push(line)
      out.hooks.push({ ai: line, player: line })
    }
  // 保底：時數沒達到、或那個月有違約記錄就不發；否則補差額
  const breached = c.breaches.some((b) => b.period === period)
  if (!first && hoursMet && !breached && ctx.has('economy'))
    for (const k of ofType(c.clauses, 'guarantee')) {
      const gap = Math.round(param(k, 'amount') - income)
      // 直播合約（這個組織有主角的帳號）的補差額也是直播收入：和其他直播收入一樣入銀行帳戶
      const live = ctx.query<{ org?: string }[]>('platform.accounts')?.some((a) => a.org === c.party)
      const account = live ? ctx.query<{ id: string; kind: string }[]>('economy.accounts')?.find((a) => a.kind === 'bank')?.id : undefined
      if (gap > 0) ctx.dispatch('earn', { amount: gap, what: `${c.title}第 ${k.number} 條保底補差額`, category: '工資', ...(account ? { account } : {}) })
    }
  // 墊付：每月扣 min(monthly, owed)
  let owed = c.owed
  for (const k of ofType(c.clauses, 'debt_offset')) {
    const amount = Math.min(Math.round(param(k, 'monthly')), owed)
    if (amount <= 0) continue
    owed -= amount
    ctx.emit('offset_charged', { contract: c.id, amount })
    if (ctx.has('economy')) ctx.dispatch('charge', { amount, what: `${c.title}第 ${k.number} 條墊付扣款`, category: '合約', order: 'bill' })
  }
}

function monthlyRun(ctx: ModuleContext, span: TimeSpan, out: Resolution) {
  const cal = ctx.world.calendar
  const first = Math.floor(span.from / MINUTES_PER_DAY) + 1
  const last = Math.min(Math.floor(span.to / MINUTES_PER_DAY), first + MAX_SIM_DAYS - 1)
  for (let k = first; k <= last; k++) {
    const T = k * MINUTES_PER_DAY
    if (periodIndex(cal, T, 'month') <= periodIndex(cal, T - 1, 'month')) continue
    const period = periodIndex(cal, T - 1, 'month')
    // 結算時還生效、而且在這個月初之前簽的；用快照（結算會改狀態）
    for (const c of activeContracts(ctx).map((x) => structuredClone(x))) if (c.signedAt < T) settle(ctx, c, period, out)
  }
}

export const contractTicks: TickHandler[] = [
  { id: 'contract.daily', interval: 'day', run: dailyRun },
  { id: 'contract.monthly', interval: 'month', run: monthlyRun },
]

// ---- 訂閱 shift_worked：累加每月上班的分鐘與收入 ----

export const contractSubscriptions: EventSubscription[] = [
  {
    id: 'contract.work',
    events: ['shift_worked'],
    run(ctx, e) {
      const id = e.payload.contract
      if (typeof id !== 'string' || !activeContracts(ctx).some((c) => c.id === id)) return
      const minutes = Number(e.payload.minutes)
      const pay = Number(e.payload.pay)
      if (!Number.isFinite(minutes) || minutes < 0) return
      // 月份用 occupation 記的「開始上班那個月」（月底跨夜的一班兩邊才對得起來）；沒有才退回事件時間
      const period = Number.isInteger(e.payload.period) ? Number(e.payload.period) : monthOf(ctx, e.at)
      ctx.emit('work_counted', { contract: id, period, minutes, pay: Number.isFinite(pay) && pay > 0 ? pay : 0 })
    },
  },
]
