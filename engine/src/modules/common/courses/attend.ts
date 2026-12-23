// 「上課」（工單 §3）：比照上班的批次，另寫一份——先等到上課，逐小時擲 classRisks，第一個中的就停。
// 收集的貢獻點 classRisks（參數：那張課程卡）：{ id, chance, text, hook? }[]，形狀和上班的 shiftRisks 相同。

import type { ActionDef, CommandHandler, ModuleContext, Resolution } from '../../../kernel'
import { dayNumberOf, dayStart, formatDay, formatWorldTime, MINUTES_PER_DAY } from '../../../kernel'
import { dataOf, parseTime } from './data'
import { attendedText } from './events'
import { atPlace, canBeHere, findRef, itemsOf, nextClass, placeName, recordable, slotsOf, str } from './logic'
import { DEFAULT_HOURS, EARLY_MINUTES, type Course } from './types'

const LABEL = '上課'

interface Class {
  /** 這堂的開始時間（沒有固定時段的就是現在） */
  start: number
  end: number
  /** 記到課要寫的 got */
  got: number
}

/** 現在可以上的那一堂：正在上或快開始、還沒記過；沒有固定時段的今天還沒上過 */
function ready(ctx: ModuleContext, card: Course): Class | undefined {
  const now = ctx.state.time
  const list = recordable(ctx, card)
  if (slotsOf(ctx, card).length) {
    const o = list.find((x) => x.start <= now + EARLY_MINUTES && x.end > now)
    return o && { start: o.start, end: o.end, got: o.start }
  }
  const o = list[0]
  if (!o) return undefined
  const minutes = Math.round((parseTime(ctx.world.calendar, card.time).hours ?? DEFAULT_HOURS) * 60)
  return { start: now, end: now + minutes, got: o.start }
}

function whyNot(ctx: ModuleContext, card: Course): string {
  const now = ctx.state.time
  const cal = ctx.world.calendar
  if (!slotsOf(ctx, card).length) {
    if (card.from > now) return `${card.name}${formatDay(cal, card.from)}開課`
    return card.got !== undefined && card.got >= dayStart(dayNumberOf(now)) ? '今天已經上過了' : '這門課沒有下一堂了'
  }
  const got = card.got ?? -1
  const next = nextClass(ctx, card, Math.max(now + 1, got + 1))
  if (!next) return '這門課沒有下一堂了'
  const done = got >= 0 && got >= now - MINUTES_PER_DAY && got <= now + EARLY_MINUTES
  return `${done ? '這堂已經記過了，' : card.from > now ? '還沒開課，' : ''}下一堂是 ${formatWorldTime(cal, next.start)}`
}

const here = (ctx: ModuleContext) => itemsOf(ctx).filter((c) => c.status === 'taking' && canBeHere(ctx, c))

/** 按鈕與沒寫 course 時挑哪一門：現在能上的 → 下一堂最近的；人在的地點優先 */
function pick(ctx: ModuleContext): Course | undefined {
  const list = here(ctx).sort((a, b) => Number(atPlace(ctx, b.place)) - Number(atPlace(ctx, a.place)))
  const soon = (c: Course) => nextClass(ctx, c, ctx.state.time)?.start ?? Number.MAX_SAFE_INTEGER
  return list.find((c) => ready(ctx, c)) ?? [...list].sort((a, b) => soon(a) - soon(b))[0]
}

function planOf(ctx: ModuleContext, params: Record<string, unknown>): { card: Course; at: Class } | { reason: string } {
  const ref = str(params.course)
  let card: Course | undefined
  if (ref) {
    card = findRef(ctx, ref, (c) => c.status === 'taking')
    if (!card) return { reason: '沒有在修這門課' }
    if (!canBeHere(ctx, card)) return { reason: `${card.name}在${placeName(ctx, card.place)}上` }
  } else {
    card = pick(ctx)
    if (!card) return { reason: itemsOf(ctx).some((c) => c.status === 'taking') ? '這裡沒有主角的課' : '沒有在修的課' }
  }
  const at = ready(ctx, card)
  return at ? { card, at } : { reason: whyNot(ctx, card) }
}

interface Risk {
  module: string
  id: string
  chance: number
  text: string
  hook?: string
}

function risksOf(ctx: ModuleContext, card: Course): Risk[] {
  const out: Risk[] = []
  for (const c of ctx.gather<unknown>('classRisks', structuredClone(card))) {
    for (const raw of Array.isArray(c.value) ? c.value : [c.value]) {
      const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
      const id = str(r.id)
      const text = str(r.text)
      if (!id || !text || typeof r.chance !== 'number' || !Number.isFinite(r.chance)) continue
      out.push({ module: c.module, id, text, chance: Math.min(1, Math.max(0, r.chance)), ...(str(r.hook) ? { hook: str(r.hook) } : {}) })
    }
  }
  return out
}

const staminaFor = (ctx: ModuleContext, minutes: number) => Math.round((dataOf(ctx.world).stamina * minutes) / 60)

function attend(ctx: ModuleContext, params: Record<string, unknown>, out: Resolution): void {
  const plan = planOf(ctx, params)
  if ('reason' in plan) {
    out.rejected.push(plan.reason)
    return
  }
  const { card, at } = plan
  const now = ctx.state.time
  const wait = Math.max(0, at.start - now)
  const total = at.end - Math.max(now, at.start)
  const risks = risksOf(ctx, card)
  let done = 0
  let hit: Risk | undefined
  while (done < total && !hit) {
    done = Math.min(total, done + 60)
    hit = risks.find((r) => ctx.rng.chance(r.chance))
  }
  ctx.emit('time_advanced', { minutes: wait + done })
  ctx.emit('class_attended', { id: card.id, name: card.name, start: at.start, minutes: done, got: at.got, ...(hit ? { interrupted: { module: hit.module, entry: hit.id } } : {}) })
  out.facts.push(attendedText(card.name, done))
  const stamina = staminaFor(ctx, done)
  if (stamina > 0 && ctx.has('body')) ctx.dispatch('modify_stamina', { delta: -stamina, reason: `上課（${card.name}）` })
  if (hit) {
    out.facts.push(hit.text)
    out.hooks.push(hit.hook ?? hit.text)
  }
}

export const attendCommand: CommandHandler = {
  type: 'attend_class',
  tier: 1,
  label: LABEL,
  description: '主角去上一堂課（時間、精力、到課由引擎算）',
  sources: ['ui', 'intent'],
  // 上多久、途中有沒有事由引擎決定：萃取只能用 record_course 記到課
  judged: true,
  unlisted: true,
  params: { course: '清單上的 id（只有一門時省略）' },
  plausibility(ctx, cmd) {
    const plan = planOf(ctx, cmd.params)
    return 'reason' in plan ? { ok: false, severity: 'reject', reason: plan.reason } : { ok: true }
  },
  resolve: (ctx, cmd, out) => attend(ctx, cmd.params, out),
}

export const attendAction: ActionDef = {
  id: 'courses.attend',
  label: LABEL,
  command: 'attend_class',
  icon: 'book',
  order: 21,
  // 安靜的一輪：途中有事時指令寫鉤子，改寫正文
  quiet: true,
  when: (ctx) => here(ctx).length > 0,
  params: (ctx) => ({ course: pick(ctx)?.id ?? '' }),
  hint(ctx) {
    const card = pick(ctx)
    if (!card) return null
    const at = ready(ctx, card)
    if (!at) return card.name
    const minutes = at.end - Math.max(ctx.state.time, at.start)
    const clock = formatWorldTime(ctx.world.calendar, at.end).slice(-5)
    return `${card.name}：到 ${clock}，精力約 −${staminaFor(ctx, minutes)}`
  },
  // 不寫 blocked：灰掉的理由由引擎用 attend_class 的合理性試算
}
