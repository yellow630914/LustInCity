// phone 的 tick：主動傳訊息（11 章 §5；ADR 0045 §4；INV-75）。時機由引擎擲骰，結果存進 message_queued；內容只存理由。

import type { GameModule } from '../../../kernel'
import { DEFAULT_REASON, personData, proactiveOf } from './data'
import { canQueue, chattingWith, nameOf, stateOf, unreadOf } from './logic'
import { REASON_MAX, type PhoneState } from './types'

const HOUR = 60
/** 一次推進最多算幾個整點（安全網） */
const SPAN_MAX = 24 * 366

/** (from, to] 裡落在 [start, end) 點鐘的整點數 */
export function awakeHours(from: number, to: number, start: number, end: number): number {
  const first = Math.floor(from / HOUR) + 1
  const last = Math.min(Math.floor(to / HOUR), first + SPAN_MAX - 1)
  let n = 0
  for (let h = first; h <= last; h++) {
    const hour = ((h % 24) + 24) % 24
    if (hour >= start && hour < end) n++
  }
  return n
}

export const phoneTicks: NonNullable<GameModule<PhoneState>['ticks']> = [
  {
    id: 'phone.proactive',
    interval: 'hour',
    run(ctx, span, out) {
      const base = proactiveOf(ctx.world)
      if (!base) return
      const [start, end] = base.hours
      const h = awakeHours(span.from, span.to, start, end)
      if (h <= 0) return
      const chatting = chattingWith(ctx)
      const hits: { id: string; reasons: string[] }[] = []
      for (const id of stateOf(ctx).contacts) {
        const own = personData(ctx.world, id)
        const perDay = own.perDay ?? base.perDay
        if (perDay <= 0) continue
        if (id === chatting || unreadOf(ctx, id) > 0 || !canQueue(ctx, id)) continue
        const affinity = ctx.has('relations') ? (ctx.query<{ affinity: number }>('relations.get', id)?.affinity ?? 0) : 0
        if (affinity < base.minAffinity) continue
        if (ctx.rng.chance(Math.min(1, (perDay * h) / (end - start)))) hits.push({ id, reasons: own.reasons ?? base.reasons })
      }
      const who = ctx.rng.pick(hits)
      if (!who) return
      const reason = [...(ctx.rng.pick(who.reasons) ?? DEFAULT_REASON)].slice(0, REASON_MAX).join('')
      ctx.emit('message_queued', { from: who.id, reason, at: span.to })
      out.facts.push(`${nameOf(ctx, who.id)}傳來訊息（還沒看）`)
    },
  },
]
