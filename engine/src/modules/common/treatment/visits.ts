// 回診行程和卡對得上：行程被取消 → 清掉卡上的 next（取消又撤銷就放回去）；
// 卡刪掉或停掉之後留下的行程，下一次時間推進時取消（刪卡是 instant，當下不能送後續指令）。

import type { EventSubscription, TickHandler } from '../../../kernel'
import { byId } from './logic'
import { TREATMENT_ID } from './types'

interface Visit {
  id: string
  start: number
  owner?: string
  ref?: string
}

export const visitSubscription: EventSubscription = {
  id: 'treatment.visit',
  events: ['calendar_entry_removed', 'calendar_entry_added'],
  run(ctx, e) {
    const entry = e.payload.entry as Visit | undefined
    if (entry?.owner !== TREATMENT_ID) return
    const t = byId(ctx, entry.ref)
    if (!t) return
    if (e.type === 'calendar_entry_removed') {
      // 改約時取消的是舊的那一筆（卡上已經是新的時間），不清
      if (t.next === entry.start) ctx.emit('treatment_visit_set', { id: t.id })
    } else if (t.next === undefined && t.status === 'accepted') ctx.emit('treatment_visit_set', { id: t.id, next: entry.start })
  },
}

export const visitTick: TickHandler = {
  id: 'treatment.visits',
  interval: 'on_time_advance',
  run(ctx) {
    for (const e of ctx.query<Visit[]>('core.calendar.entries') ?? []) {
      if (e.owner !== TREATMENT_ID) continue
      const t = byId(ctx, e.ref)
      // 這一輪才停的還可以撤銷，下一輪再取消
      if (!t || (t.status === 'stopped' && (t.changedTurn ?? 0) < ctx.state.turn)) ctx.dispatch('cancel_calendar_entry', { id: e.id })
    }
  },
}
