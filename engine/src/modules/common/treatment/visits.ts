// 回診行程和卡對得上：行程被取消 → 清掉卡上的 next（取消又撤銷就放回去）；同一天自己記過回診就不再排（M8-WB-04）；
// 回診那天人在診所就清掉 next（行程留在行事曆上）；約好改天做的也是那天人在診所才算做了；
// 卡刪掉或停掉之後留下的行程，下一次時間推進時取消（刪卡是 instant，當下不能送後續指令）。

import type { EventSubscription, ModuleContext, TickHandler } from '../../../kernel'
import { dayNumberOf } from '../../../kernel'
import { byId, clinicAt, clinicHere, isVisitOf, itemsOf, ownVisit, type Visit } from './logic'
import { TREATMENT_ID, type Treatment } from './types'

/** 這一輪照正文排好或改過這張卡的回診 */
const setThisTurn = (ctx: ModuleContext, id: string) =>
  ctx.state.events.some((x) => {
    if (x.turn !== ctx.state.turn || x.type !== 'treatment_recorded') return false
    const { item, before } = x.payload as { item: Treatment; before?: Treatment }
    return item.id === id && item.next !== before?.next
  })

export const visitSubscription: EventSubscription = {
  id: 'treatment.visit',
  events: ['calendar_entry_removed', 'calendar_entry_added'],
  run(ctx, e) {
    const entry = e.payload.entry as Visit | undefined
    if (!entry || (entry.owner && entry.owner !== TREATMENT_ID)) return
    // 玩家自己（或照正文）記的回診：卡上的 next 在同一天
    const t = entry.owner
      ? byId(ctx, entry.ref)
      : [...itemsOf(ctx)].reverse().find((x) => x.status === 'accepted' && x.next !== undefined && dayNumberOf(x.next) === dayNumberOf(entry.start) && isVisitOf(x, entry.title))
    if (!t) return
    if (e.type === 'calendar_entry_removed') {
      // 萃取記了下一次回診、又送取消舊的那一筆：舊的已經換掉，它照名稱取消到剛排好的那一筆（AI-83 量到 10 次 2 次）。排回去
      if (e.source === 'extraction' && entry.owner && t.next === entry.start && setThisTurn(ctx, t.id)) {
        ctx.dispatch('add_calendar_entry', { title: entry.title, start: t.next, ref: t.id })
        return
      }
      // 改約時取消的是舊的那一筆（卡上已經是新的時間），不清
      if (t.next === entry.start && !ownVisit(ctx, t, t.next)) ctx.emit('treatment_visit_set', { id: t.id })
    } else if (entry.owner) {
      if (t.next === undefined && t.status === 'accepted') ctx.emit('treatment_visit_set', { id: t.id, next: entry.start })
    } else {
      // 遊戲排完之後才記下的：以這一筆為準，拿掉遊戲排的那一筆（M8-WB-04）
      const mine = (ctx.query<Visit[]>('core.calendar.entries') ?? []).filter((x) => x.owner === TREATMENT_ID && x.ref === t.id)
      if (!mine.length) return
      ctx.emit('treatment_visit_set', { id: t.id, next: entry.start })
      for (const x of mine) ctx.dispatch('cancel_calendar_entry', { id: x.id })
    }
  },
}

/** 主角人在這張卡的診所（卡不是在診所建的：任何一間都算） */
function atClinicOf(ctx: ModuleContext, t: Treatment): boolean {
  const here = clinicHere(ctx)
  if (!here) return false
  const at = t.place ? clinicAt(ctx, t.place) : null
  return !at || at.place === here.place
}

/** 回診那一天人在那間診所：當作去過了（AI-83） */
function attend(ctx: ModuleContext): void {
  const today = dayNumberOf(ctx.state.time)
  for (const t of itemsOf(ctx)) {
    if (t.status !== 'accepted' || t.next === undefined || dayNumberOf(t.next) !== today) continue
    if (atClinicOf(ctx, t)) ctx.emit('treatment_visit_set', { id: t.id, seen: ctx.state.time })
  }
}

/** 約好改天做的：那一天人在那間診所才算做了；日子過了人沒去，就是還沒做、日期未定（AI-82） */
function perform(ctx: ModuleContext): void {
  const today = dayNumberOf(ctx.state.time)
  for (const t of itemsOf(ctx)) {
    if (t.status !== 'accepted' || t.opAt === undefined || dayNumberOf(t.opAt) > today) continue
    if (dayNumberOf(t.opAt) < today) ctx.emit('treatment_started', { id: t.id })
    else if (atClinicOf(ctx, t)) ctx.emit('treatment_started', { id: t.id, at: ctx.state.time })
  }
}

export const visitTick: TickHandler = {
  id: 'treatment.visits',
  interval: 'on_time_advance',
  run(ctx) {
    perform(ctx)
    attend(ctx)
    for (const e of ctx.query<Visit[]>('core.calendar.entries') ?? []) {
      if (e.owner !== TREATMENT_ID) continue
      const t = byId(ctx, e.ref)
      // 這一輪才停的還可以撤銷，下一輪再取消
      if (!t || (t.status === 'stopped' && (t.changedTurn ?? 0) < ctx.state.turn)) ctx.dispatch('cancel_calendar_entry', { id: e.id })
    }
  },
}
