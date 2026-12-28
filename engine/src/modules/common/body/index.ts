// body：主角的身體與心理——精力、壓力、狀態標籤、經歷紀錄；睡覺、擺爛日、精力耗盡（07 章 §1、§2.1–2.6；工單 M3-body；ADR 0031 §9–11）。
//
// - 精力、壓力都是 0–100 的整數，精力不超過上限（上限 = 100 + 標籤的 staminaMax，夾在 0–100；衍生，不存）。
// - 一次變多少、睡多久、標籤幾小時是故事上的判斷，寫在指令的參數說明（提示詞）；程式只擋看不懂的數字、把值夾在值域（ADR 0019、0021）。
// - 事件的 payload 存「實際的變化量」（resolve 先夾好值），撤銷時反向才精確。
// - 等待跨過整夜（ADR 0043、07 §2.2）：wait 推進的時間（time_advanced 標了 wait）把整個夜晚（起床時刻之前 sleep.nightHours 小時到起床時刻）
//   包含在內時，算她每晚照常睡了 nightHours 小時（訂閱 body.night_sleep；每晚的恢復量照睡覺的公式，貢獻點照當下收集）。
//   只包含一部分的夜晚不算（熬夜等到天亮、半夜才開始等），正文寫了睡覺由萃取 record_sleep 記。引擎判定，不能撤銷。
// - 精力到 0 → exhausted（加精疲力盡標籤、事實與鉤子；不自動推進時間，決定 D5）；壓力到 100 → slump_started（壓力回到資料的值、
//   加擺爛標籤到隔天起床時間；不取消行事曆，決定 D4）。兩者都是訂閱自己的事件，引擎判定，不能撤銷。
// - 世界資料在 world.modules.body（檔位字、睡眠參數、狀態標籤範本），開局在 world.start.modules.body；缺的用 data.ts 的預設。
//
// 貢獻點（ADR 0030）：
// - 收集 staminaRecovery（睡覺的恢復量）：參數 hours（睡了幾小時，number）；
//   值 { factor?: number; delta?: number; why: string }——factor 是倍率（≥ 0，全部相乘）、delta 是恢復量的加減（全部相加）、why 是原因。
//   形狀不對（不是物件、factor 或 delta 不是有限數字、兩個都沒有）的略過，不丟錯。
// - 貢獻 appearance：{ text: string }，可見而且有 look 的標籤接成一段（沒有時回傳 null）。
//
// 分頁（ADR 0035）：狀態欄群組與人物頁的「身體」在「角色狀態」（condition）；經歷時間軸是另一個面板，在「經歷」（history），
// 之後的性經歷、服務紀錄也放這一頁。

import type { CalendarDef, EventDef, GameModule, GameState, GameTime, MemoryItem, ModuleContext, PanelRow, PanelSection, StatusItem } from '../../../kernel'
import { calendarDate, dayNumberOf, dayStart, echo, formatDay, formatDuration, formatMemoryDay, formatWorldTime, isGameTime, MINUTES_PER_DAY, nameKey, parseClock, periodIndex } from '../../../kernel'
import {
  BODY_ID,
  bandLabel,
  bodyDataProblems,
  buildTag,
  blocksOf,
  clampInt,
  dataOf,
  effect,
  initialBody,
  NAME_MAX,
  num,
  REASON_TEXT_MAX,
  staminaMaxOf,
  text,
  TEXT_MAX,
  type BodyData,
  type BodyState,
  EXPERIENCE_KINDS,
  type Experience,
  type ExperienceKind,
  type StatusTag,
  type TagSpec,
} from './data'

export { BODY_ID } from './data'
export type { Band, BodyData, BodyStart, BodyState, Experience, StartStatus, StatusTag, StatusTemplate } from './data'

// ---- 小工具 ----

const slice = (state: Pick<GameState, 'modules'>) => state.modules[BODY_ID] as BodyState
const bodyOf = (ctx: ModuleContext) => ctx.slice<BodyState>(BODY_ID)!
const has = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== ''
const signed = (n: number) => (n >= 0 ? `+${n}` : `-${-n}`)
const deltaOf = (e: { payload: Record<string, unknown> }) => num(e.payload.delta) ?? 0
const bool = (v: unknown) => v === true || v === 'true'
const clone = <T>(v: T): T => structuredClone(v)
const tagOf = (v: unknown) => v as StatusTag
const sameNameTag = (a: StatusTag, name: string) => nameKey(a.name) === nameKey(name)
const findTag = (b: BodyState, name: string) => b.statuses.find((t) => sameNameTag(t, name))
/** 一天裡的某個時刻：現在之後第一次到（現在剛好是那一刻時算明天） */
const nextClock = (now: GameTime, minuteOfDay: number) => {
  const today = dayStart(dayNumberOf(now)) + minuteOfDay
  return today > now ? today : today + MINUTES_PER_DAY
}

/** 剩多久（給人看與給 AI 看的完整句子用）：要治療 / 快好了 / 還有 N 小時 */
function remain(tag: StatusTag, now: GameTime): string {
  if (tag.until === null) return '要治療'
  const mins = tag.until - now
  return mins < 60 ? '快好了' : `還有 ${Math.ceil(mins / 60)} 小時`
}
/** 狀態欄的短寫：6h / 快好了 / 要治療 */
function remainShort(tag: StatusTag, now: GameTime): string {
  if (tag.until === null) return '要治療'
  const mins = tag.until - now
  return mins < 60 ? '快好了' : `${Math.ceil(mins / 60)}h`
}

/** 加進一個標籤的規劃：被取代的（同名）、上限降低時削掉的精力（撤銷時還回去） */
function planAdd(b: BodyState, tag: StatusTag): { replaced?: StatusTag; staminaCut: number } {
  const replaced = findTag(b, tag.name)
  const rest = b.statuses.filter((t) => t !== replaced)
  const staminaCut = Math.max(0, b.stamina - staminaMaxOf([...rest, tag]))
  return { ...(replaced ? { replaced } : {}), staminaCut }
}

// ---- 睡覺 ----

type SleepSpan = { ok: true; minutes: number } | { ok: false; reason: string }

/** sleep 的分鐘數：hours（先用）→ until（現在之後第一次到那個時刻）→ 資料的起床時間 */
function sleepSpan(ctx: ModuleContext, p: Record<string, unknown>): SleepSpan {
  const now = ctx.state.time
  let minutes: number
  if (has(p.hours)) {
    const h = num(p.hours)
    if (h === undefined || h <= 0) return { ok: false, reason: '睡多久看不懂' }
    minutes = Math.round(h * 60)
  } else {
    let clock = dataOf(ctx.world).sleep.wakeMinute
    if (has(p.until)) {
      const c = parseClock(p.until)
      if (c === undefined) return { ok: false, reason: `看不懂時刻「${echo(p.until)}」` }
      clock = c
    }
    minutes = nextClock(now, clock) - now
  }
  if (!Number.isSafeInteger(minutes) || minutes < 1) return { ok: false, reason: '睡多久看不懂' }
  if (!isGameTime(now + minutes)) return { ok: false, reason: '時間超出遊戲能記錄的範圍' }
  return { ok: true, minutes }
}

/** 收集貢獻點 staminaRecovery：倍率相乘、加減相加；形狀不對的略過 */
function recoveryContributions(ctx: ModuleContext, hours: number): { factor: number; delta: number } {
  let factor = 1
  let delta = 0
  for (const c of ctx.gather('staminaRecovery', hours)) {
    const v = c.value
    if (!v || typeof v !== 'object') continue
    const o = v as Record<string, unknown>
    const f = o.factor
    const d = o.delta
    const fOk = f === undefined || (typeof f === 'number' && Number.isFinite(f) && f >= 0)
    const dOk = d === undefined || (typeof d === 'number' && Number.isFinite(d))
    if (!fOk || !dOk || (f === undefined && d === undefined)) continue
    if (typeof f === 'number') factor *= f
    if (typeof d === 'number') delta += d
  }
  return { factor, delta }
}

/**
 * 睡了這麼多分鐘，精力實際變多少（07 §2.2：時數 × 每小時 × 倍率 × 壓力懲罰 ＋ 加減，夾到 0–上限）。
 * nights：同樣睡了幾晚（等待跨過的整夜，ADR 0043）：每晚的恢復量照一晚算（加減每晚都算）再乘晚數；中間沒有消耗，所以和逐晚夾值相同
 */
function sleepDelta(ctx: ModuleContext, minutes: number, nights = 1): number {
  const b = bodyOf(ctx)
  const data = dataOf(ctx.world)
  const hours = minutes / 60
  const { factor, delta } = recoveryContributions(ctx, hours)
  const penalty = b.stress >= data.sleep.stressPenaltyAt ? data.sleep.stressPenalty : 1
  const adjust = b.statuses.reduce((a, t) => a + (t.recovery ?? 0), 0) + delta
  // 恢復量本身夾在 0 以上（07 §2.2）：負的加減只會讓睡覺恢復得少，不會越睡越累
  const gain = Math.max(0, Math.round(hours * data.sleep.perHour * factor * penalty + adjust))
  const max = staminaMaxOf(b.statuses)
  // 晚數很多時先夾到上限（不讓乘積溢位）
  const next = clampInt(b.stamina + Math.min(gain * nights, max), 0, max)
  return next - b.stamina
}

const sleptText = (minutes: number, delta: number) => `睡了 ${formatDuration(minutes)}，精力 ${signed(delta)}`
/** 等待跨過整夜的睡眠（ADR 0043）：一晚寫「夜裡照常睡了一覺」，多晚寫晚數；都含「睡了」（萃取說明靠它認出這一覺已經記過） */
const nightsText = (nights: number, perNight: number, delta: number) =>
  nights === 1 ? `夜裡照常睡了一覺（${formatDuration(perNight)}），精力 ${signed(delta)}` : `每晚照常睡覺：睡了 ${nights} 晚（每晚 ${formatDuration(perNight)}），精力 ${signed(delta)}`

/**
 * 等待 [from, to] 完整包含幾個夜晚（ADR 0043）：夜晚是起床時刻之前 nightHours 小時到起床時刻（含兩端）。
 * 第一個整夜都在等待裡的起床時刻是 from + 一晚之後（含）第一次到起床時刻；之後每天一個
 */
function nightsWithin(data: BodyData, from: GameTime, to: GameTime): number {
  const night = Math.round(data.sleep.nightHours * 60)
  const first = nextClock(from + night - 1, data.sleep.wakeMinute)
  return first > to ? 0 : Math.floor((to - first) / MINUTES_PER_DAY) + 1
}

/** 睡醒：拿掉精疲力盡標籤 */
function wakeUp(ctx: ModuleContext) {
  const tag = findTag(bodyOf(ctx), dataOf(ctx.world).exhausted.tag)
  if (tag) ctx.emit('status_removed', { id: tag.id, tag: clone(tag), reason: '睡醒' })
}

// ---- 事件 ----

const events: Record<string, EventDef> = {
  stamina_changed: {
    reduce(state, e) {
      const b = slice(state)
      b.stamina = clampInt(b.stamina + deltaOf(e), 0, staminaMaxOf(b.statuses))
    },
    summary: (e) => {
      const d = deltaOf(e)
      return d ? `精力 ${signed(d)}${typeof e.payload.reason === 'string' && e.payload.reason ? `（${e.payload.reason}）` : ''}` : null
    },
    icon: 'heart',
    undo: (ctx, e) => void ctx.emit('stamina_changed', { delta: -deltaOf(e) }),
  },
  stress_changed: {
    reduce(state, e) {
      const b = slice(state)
      b.stress = clampInt(b.stress + deltaOf(e), 0, 100)
    },
    summary: (e) => {
      const d = deltaOf(e)
      return d ? `壓力 ${signed(d)}${typeof e.payload.reason === 'string' && e.payload.reason ? `（${e.payload.reason}）` : ''}` : null
    },
    icon: 'heart',
    undo: (ctx, e) => void ctx.emit('stress_changed', { delta: -deltaOf(e) }),
  },
  // { minutes, delta, recorded?, woke?, nights?, perNight? }：睡覺（引擎判定的不能撤銷；萃取記錄的可以）。
  // woke：萃取記的這一覺讓哪個精疲力盡標籤消掉了（撤銷時放回去；舊事件沒有）。
  // nights：等待跨過整夜的睡眠（ADR 0043；minutes = nights × perNight）：引擎判定，不能撤銷（判錯時重新判定或回到這一輪之前）
  slept: {
    reduce(state, e) {
      const b = slice(state)
      b.stamina = clampInt(b.stamina + deltaOf(e), 0, staminaMaxOf(b.statuses))
    },
    summary: (e) => {
      const nights = num(e.payload.nights)
      return nights ? nightsText(nights, num(e.payload.perNight) ?? 0, deltaOf(e)) : sleptText(num(e.payload.minutes) ?? 0, deltaOf(e))
    },
    icon: 'bed',
    canUndo: (_ctx, e) => e.payload.recorded === true,
    undo(ctx, e) {
      ctx.emit('stamina_changed', { delta: -deltaOf(e) })
      const woke = e.payload.woke as StatusTag | undefined
      if (woke && !findTag(bodyOf(ctx), woke.name)) ctx.emit('status_added', { tag: clone(woke), ...planAdd(bodyOf(ctx), woke) })
    },
  },
  // { tag, replaced?, staminaCut }
  status_added: {
    reduce(state, e) {
      const b = slice(state)
      const replaced = e.payload.replaced as StatusTag | undefined
      if (replaced) b.statuses = b.statuses.filter((t) => t.id !== replaced.id)
      const tag = clone(tagOf(e.payload.tag))
      b.statuses = b.statuses.filter((t) => t.id !== tag.id)
      b.statuses.push(tag)
      b.stamina = clampInt(b.stamina - (num(e.payload.staminaCut) ?? 0), 0, staminaMaxOf(b.statuses))
    },
    summary(e) {
      const t = tagOf(e.payload.tag)
      return `新狀態：${t.name}（${t.until === null ? '要治療' : formatDuration(t.until - t.since)}）`
    },
    icon: 'heart',
    canUndo: (ctx, e) => bodyOf(ctx).statuses.some((t) => t.id === tagOf(e.payload.tag).id),
    undo(ctx, e) {
      const tag = tagOf(e.payload.tag)
      ctx.emit('status_removed', { id: tag.id, tag: clone(tag), restore: num(e.payload.staminaCut) ?? 0, ...(e.payload.replaced ? { revive: clone(e.payload.replaced) } : {}), reason: 'undo' })
    },
  },
  // { id, tag, restore?, revive?, reason? }：reason 是 undo 時不寫摘要
  status_removed: {
    reduce(state, e) {
      const b = slice(state)
      b.statuses = b.statuses.filter((t) => t.id !== String(e.payload.id))
      const revive = e.payload.revive as StatusTag | undefined
      if (revive && !b.statuses.some((t) => t.id === revive.id)) b.statuses.push(clone(revive))
      b.stamina = clampInt(b.stamina + (num(e.payload.restore) ?? 0), 0, staminaMaxOf(b.statuses))
    },
    summary: (e) => (e.payload.reason === 'undo' ? null : `${tagOf(e.payload.tag).name}好了`),
    icon: 'heart',
    // 只有 remove_status_tag 產生的（沒有 reason）可以撤銷；睡醒、撤銷產生的不行
    canUndo: (ctx, e) => !e.payload.reason && !bodyOf(ctx).statuses.some((t) => t.id === String(e.payload.id)),
    undo(ctx, e) {
      const tag = clone(tagOf(e.payload.tag))
      ctx.emit('status_added', { tag, ...planAdd(bodyOf(ctx), tag) })
    },
  },
  // { id, name }：時間到了，不能撤銷
  status_expired: {
    reduce(state, e) {
      const b = slice(state)
      b.statuses = b.statuses.filter((t) => t.id !== String(e.payload.id))
    },
    summary: (e) => `${String(e.payload.name)}好了`,
    icon: 'heart',
  },
  // { key, context }
  experience_first: {
    reduce(state, e) {
      slice(state).experiences.push({ key: String(e.payload.key), context: String(e.payload.context), ...(e.payload.kind ? { kind: e.payload.kind as ExperienceKind } : {}), ...(e.payload.with ? { with: String(e.payload.with) } : {}), first: e.at, count: 1, last: e.at })
    },
    summary: (e) => `經歷：${String(e.payload.context)}`,
    icon: 'bookmark',
    // 涉及首次經歷的紀要至少 4（02 章 §2.2.1）
    importance: 4,
    undo: (ctx, e) => void ctx.emit('experience_removed', { key: String(e.payload.key) }),
  },
  // { key, previous }
  experience_repeated: {
    reduce(state, e) {
      const x = slice(state).experiences.find((y) => y.key === String(e.payload.key))
      if (x) {
        x.count += 1
        x.last = e.at
      }
    },
    summary(e, ctx) {
      const x = bodyOf(ctx).experiences.find((y) => y.key === String(e.payload.key))
      return x ? `又一次：${x.context}（第 ${x.count} 次）` : null
    },
    icon: 'bookmark',
    undo: (ctx, e) => void ctx.emit('experience_unrepeated', { key: String(e.payload.key), last: num(e.payload.previous) ?? e.at }),
  },
  experience_removed: {
    reduce(state, e) {
      const b = slice(state)
      b.experiences = b.experiences.filter((x) => x.key !== String(e.payload.key))
    },
  },
  experience_unrepeated: {
    reduce(state, e) {
      const x = slice(state).experiences.find((y) => y.key === String(e.payload.key))
      if (x) {
        x.count = Math.max(1, x.count - 1)
        x.last = num(e.payload.last) ?? x.last
      }
    },
  },
  // { tag }：精力耗盡（引擎判定，不能撤銷）
  exhausted: {
    reduce(state, e) {
      const b = slice(state)
      const tag = clone(tagOf(e.payload.tag))
      b.statuses = b.statuses.filter((t) => t.id !== tag.id && !sameNameTag(t, tag.name))
      b.statuses.push(tag)
    },
    summary: () => '精力耗盡',
    icon: 'heart',
  },
  // { resetTo, tag }：壓力到了極限（引擎判定，不能撤銷）
  slump_started: {
    reduce(state, e) {
      const b = slice(state)
      b.stress = clampInt(num(e.payload.resetTo) ?? b.stress, 0, 100)
      const tag = clone(tagOf(e.payload.tag))
      b.statuses = b.statuses.filter((t) => t.id !== tag.id && !sameNameTag(t, tag.name))
      b.statuses.push(tag)
    },
    summary: () => '壓力到了極限：擺爛日',
    icon: 'heart',
  },
}

// ---- 指令 ----

const signedDelta = (cmd: { params: Record<string, unknown> }) => (has(cmd.params.delta) ? num(cmd.params.delta) : undefined)

function checkDelta(cmd: { params: Record<string, unknown> }) {
  return signedDelta(cmd) === undefined ? ({ ok: false, severity: 'reject', reason: '數值無效' } as const) : ({ ok: true } as const)
}

/** add_status_tag 的參數 → 標籤的規格；數字欄位不是數字的丟掉 */
function specOf(p: Record<string, unknown>): TagSpec | null {
  const name = text(p.name, NAME_MAX)
  if (!name) return null
  const spec: TagSpec = { name }
  const hours = num(p.hours)
  if (hours !== undefined) spec.hours = hours
  if (bool(p.until_treated)) spec.untilTreated = true
  const description = text(p.description, TEXT_MAX)
  if (description) spec.description = description
  for (const k of ['staminaMax', 'recovery', 'stressDaily'] as const) {
    const n = effect(p[k])
    if (n !== undefined) spec[k] = n
  }
  const look = text(p.look, TEXT_MAX)
  if (look) spec.look = look
  if (has(p.visible)) spec.visible = bool(p.visible)
  const blocks = blocksOf(p.blocks)
  if (blocks) spec.blocks = blocks
  return spec
}

const reasonOf = (v: unknown) => text(v, REASON_TEXT_MAX)

/** modify_stamina、modify_stress 的檢查：引擎這一輪已經算過的（或要由引擎算的；貢獻點 settledThisTurn 的 body），萃取不再記一次。理由可由那一筆貢獻的 reason 換掉 */
function checkChange(ctx: ModuleContext, cmd: { source: string; params: Record<string, unknown> }) {
  const settled = cmd.source === 'extraction' ? ctx.gather<{ body?: unknown; reason?: unknown }>('settledThisTurn').find((c) => c.value.body) : undefined
  if (settled) {
    const { reason } = settled.value
    return { ok: false, severity: 'reject', reason: typeof reason === 'string' && reason ? reason : '這一輪的精力和壓力已經算好了' } as const
  }
  return checkDelta(cmd)
}

function statusRef(b: BodyState, ref: unknown): StatusTag | undefined {
  const s = typeof ref === 'string' ? ref.trim() : ''
  if (!s) return undefined
  return b.statuses.find((t) => t.id === s) ?? b.statuses.find((t) => sameNameTag(t, s))
}

/** 意圖解析送的睡覺超過這麼多天要先問（和 core.time 的 wait 同一個界線） */
const LONG_SLEEP_DAYS = 30

const commands: GameModule<BodyState>['commands'] = [
  {
    type: 'sleep',
    tier: 1,
    label: '睡覺',
    description:
        '睡覺：由引擎決定睡多久與恢復多少精力，並推進時間。玩家沒說睡在哪、主角又在不能過夜的地方（超市、店裡、公司、工作室）時，先 move 回住處再 sleep；在別人家、旅館、車上，或玩家說了睡在哪裡，就在那裡睡',
    params: {
      hours: '睡幾小時（可省略）',
      until:
        '睡到幾點 HH:MM（可省略，都沒寫時睡到早上起床的時間）。until 是「下一次到這個時刻」：現在已經過了這個時刻，就睡到明天的這個時刻，所以現在是白天、玩家說「明天早上」時，不要直接寫早上的時刻（會睡將近一整天）：先用 wait 過完白天，晚上再 sleep，或照實際時間算好 hours。一次不要睡超過一夜',
    },
    // 睡多久、恢復多少由引擎決定：萃取送來時改成照正文記錄的 record_sleep（不推進時間，時間由萃取的時間同步記）
    judged: true,
    recordAs: (cmd) => ({ ...cmd, type: 'record_sleep', params: { hours: cmd.params.hours } }),
    validate(ctx, cmd) {
      const r = sleepSpan(ctx, cmd.params)
      return r.ok ? { ok: true } : { ok: false, severity: 'reject', reason: r.reason }
    },
    // 一次睡超過三十天多半是讀錯一句話：和 wait 一樣先問（ADR 0061）；按鈕送的不問
    confirm(ctx, cmd) {
      const r = sleepSpan(ctx, cmd.params)
      if (cmd.source !== 'intent' || !r.ok || !(r.minutes > LONG_SLEEP_DAYS * MINUTES_PER_DAY)) return null
      const cal = ctx.world.calendar
      const at = ctx.state.time + r.minutes
      const to = calendarDate(cal, at)
      return {
        title: `一次睡過 ${Math.floor(r.minutes / MINUTES_PER_DAY)} 天`,
        summary: `時間會直接跳到 ${to.month} 月 ${to.day} 日（${formatWorldTime(cal, at)}）。`,
        consequences: ['這段時間的房租、帳單、合約照常到期'],
        always: true,
      }
    },
    resolve(ctx, cmd, out) {
      const r = sleepSpan(ctx, cmd.params)
      if (!r.ok) return
      const delta = sleepDelta(ctx, r.minutes)
      ctx.emit('slept', { minutes: r.minutes, delta })
      wakeUp(ctx)
      // 判定指令自己推進時間
      ctx.emit('time_advanced', { minutes: r.minutes })
      out.facts.push(sleptText(r.minutes, delta))
    },
  },
  {
    type: 'record_sleep',
    tier: 2,
    label: '睡覺',
    description: '正文裡主角睡了一覺：記下睡了幾小時（精力恢復量由引擎算，時間照正文同步）',
    params: { hours: '正文裡睡了幾小時' },
    sources: ['extraction'],
    validate(_ctx, cmd) {
      const h = has(cmd.params.hours) ? num(cmd.params.hours) : undefined
      if (h === undefined || h <= 0 || !isGameTime(Math.round(h * 60)) || Math.round(h * 60) < 1) return { ok: false, severity: 'reject', reason: '睡了多久不清楚' }
      return { ok: true }
    },
    resolve(ctx, cmd, out) {
      const minutes = Math.round(Number(cmd.params.hours) * 60)
      const delta = sleepDelta(ctx, minutes)
      const woke = findTag(bodyOf(ctx), dataOf(ctx.world).exhausted.tag)
      ctx.emit('slept', { minutes, delta, recorded: true, ...(woke ? { woke: clone(woke) } : {}) })
      wakeUp(ctx)
      out.facts.push(sleptText(minutes, delta))
    },
  },
  {
    type: 'modify_stamina',
    tier: 2,
    label: '精力變化',
    description: '主角明顯變累或恢復精神時記下',
    params: {
      delta: '變化量（正數恢復、負數消耗，照正文的程度估：吃飯休息 +5～+15、上一段班 −15～−30，一般一次在 ±30 以內）',
      reason: '原因（可省略）',
    },
    validate: checkChange,
    resolve(ctx, cmd) {
      const b = bodyOf(ctx)
      const next = clampInt(b.stamina + Math.round(signedDelta(cmd)!), 0, staminaMaxOf(b.statuses))
      const reason = reasonOf(cmd.params.reason)
      ctx.emit('stamina_changed', { delta: next - b.stamina, ...(reason ? { reason } : {}) })
    },
  },
  {
    type: 'modify_stress',
    tier: 2,
    label: '壓力變化',
    description: '主角明顯緊張、受壓或放鬆時記下',
    params: {
      delta: '變化量（正數變大、負數放鬆，被騷擾、帳單逾期 +5～+15，休息、娛樂、和信任的人相處 −5～−15，一般一次在 ±15 以內）',
      reason: '原因（可省略）',
    },
    validate: checkChange,
    resolve(ctx, cmd) {
      const b = bodyOf(ctx)
      const next = clampInt(b.stress + Math.round(signedDelta(cmd)!), 0, 100)
      const reason = reasonOf(cmd.params.reason)
      ctx.emit('stress_changed', { delta: next - b.stress, ...(reason ? { reason } : {}) })
    },
  },
  {
    type: 'add_status_tag',
    tier: 2,
    label: '新狀態',
    description: '主角的身體有了新狀況（宿醉、扭到腳、感冒……）時記下，一個狀況一個標籤',
    params: {
      name: '標籤名稱（例：宿醉、扭到腳、嗓子啞了，名稱要短）',
      hours: '幾小時後自己好（照正文估）',
      until_treated: '要治療才會好時寫 true',
      description: '給 AI 的一句描述',
      staminaMax: '精力上限的增減（通常 -10～-30，嚴重的傷病才更多，沒有就省略）',
      recovery: '睡覺恢復量的增減（通常 -5～-20，沒有就省略）',
      stressDaily: '每天壓力的增減（通常 +2～+10，沒有就省略）',
      look: '別人看得出來的樣子（例：眼睛浮腫）',
      visible: '別人看得出來時寫 true',
      blocks: '暫時不能做的行動（指令名稱清單，少用）：只列這個狀況下明顯做不了的具體活動（例：扭到腳 → 運動），不要列移動、等待、睡覺這類基本行動',
    },
    validate(ctx, cmd) {
      if (!specOf(cmd.params)) return { ok: false, severity: 'reject', reason: '沒有狀態名稱' }
      const h = num(cmd.params.hours)
      if (h !== undefined && (h <= 0 || !isGameTime(ctx.state.time + Math.round(h * 60)))) return { ok: false, severity: 'reject', reason: '期限無效' }
      return { ok: true }
    },
    resolve(ctx, cmd) {
      const spec = specOf(cmd.params)!
      // 標籤 id 是 'st' + 加入時的事件序號（下一個 emit 的序號）
      const tag = buildTag(dataOf(ctx.world), spec, ctx.state.time, `st${ctx.state.nextSeq}`)
      const { replaced, staminaCut } = planAdd(bodyOf(ctx), tag)
      ctx.emit('status_added', { tag, ...(replaced ? { replaced: clone(replaced) } : {}), staminaCut })
    },
  },
  {
    type: 'remove_status_tag',
    tier: 2,
    label: '狀態解除',
    description: '主角的某個身體狀況好了（治好、消退）時記下',
    params: { tag: '狀態的 id 或名稱' },
    validate: (ctx, cmd) => (statusRef(bodyOf(ctx), cmd.params.tag) ? { ok: true } : { ok: false, severity: 'reject', reason: '沒有這個狀態' }),
    resolve(ctx, cmd) {
      const tag = statusRef(bodyOf(ctx), cmd.params.tag)!
      ctx.emit('status_removed', { id: tag.id, tag: clone(tag) })
    },
  },
  {
    type: 'record_experience',
    group: 'story',
    tier: 2,
    label: '經歷',
    description: '主角第一次做某類事（第一次直播、第一次加班……）時記下；再做同一類事時用同一個鍵累計次數',
    params: { key: '經歷的短鍵（同一類事用同一個鍵，例：第一次直播）', context: '一句描述（例：第一次在鏡頭前直播）', kind: '生活、直播、親密或服務（收了錢的都算服務）', with: '和誰（可省略）' },
    validate: (_ctx, cmd) => (text(cmd.params.key, NAME_MAX) && text(cmd.params.context, TEXT_MAX) ? { ok: true } : { ok: false, severity: 'reject', reason: '沒有經歷的名稱或描述' }),
    resolve(ctx, cmd) {
      const key = text(cmd.params.key, NAME_MAX)!
      const context = text(cmd.params.context, TEXT_MAX)!
      const old = bodyOf(ctx).experiences.find((x) => nameKey(x.key) === nameKey(key))
      // 同一輪的同一段經歷只記一次（AI-61：意圖解析記過、萃取又記一次會變成「第 2 次」）
      if (old && ctx.state.events.some((e) => e.turn === ctx.state.turn && (e.type === 'experience_first' || e.type === 'experience_repeated') && nameKey(String(e.payload.key)) === nameKey(key))) return
      if (old) ctx.emit('experience_repeated', { key: old.key, previous: old.last })
      else {
        const kind = EXPERIENCE_KINDS.find((k) => k === cmd.params.kind)
        const who = text(cmd.params.with, NAME_MAX)
        ctx.emit('experience_first', { key, context, ...(kind && kind !== '生活' ? { kind } : {}), ...(who ? { with: who } : {}) })
      }
    },
  },
]

// ---- 給 AI 的內容 ----

function stateText(ctx: ModuleContext, withIds: boolean): string {
  const b = bodyOf(ctx)
  const data: BodyData = dataOf(ctx.world)
  const max = staminaMaxOf(b.statuses)
  const lines = [`精力 ${b.stamina}/${max}（${bandLabel(data.bands.stamina, b.stamina)}）｜壓力 ${b.stress}（${bandLabel(data.bands.stress, b.stress)}）`]
  if (b.statuses.length) {
    const items = b.statuses.map((t) => `${withIds ? `[${t.id}] ` : ''}${t.name}（${remain(t, ctx.state.time)}）${t.description ? `：${t.description}` : ''}`)
    lines.push(`狀態：${items.join('；')}`)
  }
  if (findTag(b, data.slump.tag)) lines.push('今天是擺爛日：主角什麼都提不起勁')
  return lines.join('\n')
}

// 睡覺的重記（M5 白箱 T8z）：意圖解析已經 sleep、判定摘要寫了「睡了 N 小時」，萃取又送 record_sleep，本輪變化多一列「精力 +0」。
// 限制寫在提示詞（ADR 0019）：判定過的睡眠不再記
const FIRST_HINT = '主角第一次做某類事時用 record_experience（同一類事用同一個 key）。'
const EXTRACTION_TEXT =
  '主角明顯變累或恢復精神時用 modify_stamina；緊張、被騷擾、帳單逾期、放鬆時用 modify_stress（幅度照參數說明）。' +
  '正文寫到身體的新狀況（宿醉、扭到腳、感冒）用 add_status_tag，名稱短、寫期限與一句描述；好了用 remove_status_tag。' +
  '過一陣子會自己消失的打理（妝、美甲、一次性的髮色）也用 add_status_tag：look 寫看起來的樣子，hours 寫多久退掉（妝當天、美甲約兩週），visible 寫 true。剪短、染髮、疤、刺青這種會一直留著的不用它。' +
  FIRST_HINT +
  '正文寫主角睡了一覺時用 record_sleep（寫 hours）；' +
  '判定摘要已經有「睡了 N 小時」「睡了一覺」「睡了 N 晚」時，這一覺遊戲已經記過了，不要再送 record_sleep，也不要為這一覺另外用 modify_stamina 補記恢復的精力。'

// ---- 介面 ----

function statusRow(t: StatusTag, now: GameTime): PanelRow {
  const sub = [remain(t, now), t.look ? `看起來：${t.look}` : ''].filter(Boolean).join('｜')
  return { id: t.id, label: t.name, ...(t.description ? { text: t.description } : {}), sub }
}

function expRow(x: Experience, i: number, cal: CalendarDef | undefined): PanelRow {
  return { id: `exp${i}`, text: x.context, sub: `${x.with ? `${x.with}，` : ''}${formatDay(cal, x.first)}${x.count > 1 ? `（共 ${x.count} 次）` : ''}` }
}

export const bodyModule: GameModule<BodyState> = {
  id: BODY_ID,
  extractionGroup: 'look',
  name: '身體狀態',
  tier: 'common',
  chapter: '07 章',
  dependencies: ['core.time'],
  initState: (world, state) => initialBody(world, state.time),
  checkData: (world) => bodyDataProblems(world),
  events,
  commands,
  validators: [
    {
      // 標籤的 blocks：玩家這一輪想做的行動（介面按鈕、意圖解析）在寫正文之前拒絕（合理性，萃取不擋：正文寫出來就是結果）。
      // 系統、tick、導演與後續指令（parentCommandId 有值）不擋：標籤只限制玩家的行動，不能卡住引擎自己的連動（INV-13、INV-27、INV-48；審查 M-1）
      id: 'body.blocks',
      plausibility: true,
      check(ctx, cmd) {
        if ((cmd.source !== 'ui' && cmd.source !== 'intent') || cmd.parentCommandId !== undefined) return { ok: true }
        // 到期的標籤要等這一輪的 tick 才拿掉；同一輪先等到那時再做的不擋
        const t = bodyOf(ctx).statuses.find((x) => x.blocks?.includes(cmd.type) && (x.until === null || x.until > ctx.state.time))
        return t ? { ok: false, severity: 'reject', reason: `${t.name}，現在做不了` } : { ok: true }
      },
    },
  ],
  subscribe: [
    {
      // 等待跨過整夜：每晚照常睡覺（ADR 0043、07 §2.2）。只看 wait 推進的時間（core.time 標 wait）；
      // 睡覺、移動、上班、萃取照正文記的時間不標，不會重複算
      id: 'body.night_sleep',
      events: ['time_advanced'],
      run(ctx, e, out) {
        if (e.payload.wait !== true) return
        const minutes = num(e.payload.minutes)
        if (minutes === undefined || minutes <= 0) return
        const data = dataOf(ctx.world)
        const nights = nightsWithin(data, e.at, e.at + minutes)
        if (!nights) return
        const perNight = Math.round(data.sleep.nightHours * 60)
        const delta = sleepDelta(ctx, perNight, nights)
        ctx.emit('slept', { minutes: perNight * nights, delta, nights, perNight })
        wakeUp(ctx)
        out.facts.push(nightsText(nights, perNight, delta))
      },
    },
    {
      id: 'body.exhausted',
      events: ['stamina_changed', 'slept', 'status_added'],
      run(ctx, e, out) {
        // 加標籤只在它把上限降到讓精力歸零時算
        if (e.type === 'status_added' && !num(e.payload.staminaCut)) return
        const b = bodyOf(ctx)
        const name = dataOf(ctx.world).exhausted.tag
        if (b.stamina !== 0 || findTag(b, name)) return
        const tag: StatusTag = { id: `st${ctx.state.nextSeq}`, name, description: '累到撐不下去', since: ctx.state.time, until: null, visible: true }
        ctx.emit('exhausted', { tag })
        out.facts.push(`${ctx.state.protagonist.name}的精力耗盡了，撐不下去`)
        out.hooks.push({ ai: '主角累垮了：正文寫主角撐不住、需要休息；要不要停下由玩家決定', player: '主角累垮了' })
      },
    },
    {
      id: 'body.slump',
      events: ['stress_changed'],
      run(ctx, _e, out) {
        const b = bodyOf(ctx)
        if (b.stress < 100) return
        const { slump, sleep } = dataOf(ctx.world)
        const tag: StatusTag = {
          id: `st${ctx.state.nextSeq}`,
          name: slump.tag,
          description: '什麼都提不起勁',
          since: ctx.state.time,
          until: nextClock(ctx.state.time, sleep.wakeMinute),
          visible: false,
          ...(slump.blocks.length ? { blocks: [...slump.blocks] } : {}),
        }
        ctx.emit('slump_started', { resetTo: slump.resetTo, tag })
        out.facts.push(`壓力到了極限，${ctx.state.protagonist.name}今天什麼都不想做（擺爛日）`)
        out.hooks.push({ ai: '擺爛日：正文寫主角提不起勁；原本的行程去不去由玩家決定', player: '擺爛日：主角今天什麼都不想做' })
      },
    },
  ],
  ticks: [
    {
      id: 'body.expire',
      interval: 'on_time_advance',
      run(ctx, span, out) {
        for (const t of bodyOf(ctx).statuses.filter((x) => x.until !== null && x.until <= span.to)) {
          ctx.emit('status_expired', { id: t.id, name: t.name })
          out.facts.push(`${t.name}好了`)
        }
      },
    },
    {
      id: 'body.daily',
      interval: 'day',
      run(ctx, span) {
        const days = periodIndex(ctx.world.calendar, span.to, 'day') - periodIndex(ctx.world.calendar, span.from, 'day')
        const b = bodyOf(ctx)
        const sum = b.statuses.reduce((a, t) => a + (t.stressDaily ?? 0), 0) * days
        if (!sum) return
        const delta = clampInt(b.stress + sum, 0, 100) - b.stress
        if (delta) ctx.emit('stress_changed', { delta, reason: '身體狀況' })
      },
    },
  ],
  prompt: [
    { id: 'body.state', title: '身體狀態', placement: 'state', tasks: ['narration'], order: 20, render: (ctx) => stateText(ctx, false) },
    { id: 'body.state.ids', title: '身體狀態', placement: 'state', tasks: ['intent', 'extraction'], order: 20, render: (ctx) => stateText(ctx, true) },
  ],
  extraction: [
    { id: 'body', segment: 'events', text: EXTRACTION_TEXT, grouped: EXTRACTION_TEXT.replace(FIRST_HINT, '') },
    { id: 'body.first', segment: 'events', group: 'story', text: '', grouped: FIRST_HINT },
  ],
  memory: [
    {
      id: 'body.experiences',
      collect(ctx): MemoryItem[] {
        const cal = ctx.world.calendar
        return bodyOf(ctx).experiences.map((x) => ({
          id: `body:exp:${x.key}`,
          kind: 'experience',
          // 不含次數：文字寫入後不變
          text: `經歷：${x.context}（${formatMemoryDay(cal, x.first)}）`,
          importance: 4,
          time: x.first,
        }))
      },
    },
  ],
  tabs: [
    { id: 'condition', title: '角色狀態', icon: 'heart', order: 10 },
    { id: 'history', title: '經歷', icon: 'hourglass', order: 40 },
  ],
  status: [
    {
      id: 'body',
      title: '身體',
      icon: 'heart',
      order: 10,
      tab: 'condition',
      render(ctx) {
        const b = bodyOf(ctx)
        const data = dataOf(ctx.world)
        const items: StatusItem[] = [
          { label: '精力', kind: 'meter', value: b.stamina, max: staminaMaxOf(b.statuses), note: bandLabel(data.bands.stamina, b.stamina) },
          { label: '壓力', kind: 'meter', value: b.stress, max: 100, note: bandLabel(data.bands.stress, b.stress) },
        ]
        if (b.statuses.length) items.push({ label: '狀態', kind: 'tags', tags: b.statuses.map((t) => `${t.name}（${remainShort(t, ctx.state.time)}）`) })
        return items
      },
    },
  ],
  panels: [
    {
      // 人物頁的一頁（subject 是 'pc' 時才有內容）：狀態標籤（03 章 §6）
      id: 'body.person',
      title: '身體',
      icon: 'heart',
      scope: 'person',
      tab: 'condition',
      when: (_ctx, subject) => subject === 'pc',
      render(ctx, subject): PanelSection[] | null {
        if (subject !== 'pc') return null
        const b = bodyOf(ctx)
        return [{ id: 'status', title: '狀態', rows: b.statuses.length ? b.statuses.map((t) => statusRow(t, ctx.state.time)) : [{ id: 'none', text: '沒有特別的狀況', muted: true }] }]
      },
    },
    {
      // 人物頁的一頁（subject 是 'pc' 時才有內容）：經歷時間軸（03 章 §6）。和狀態分開，才能放在「經歷」分頁（ADR 0035）
      id: 'body.experiences',
      title: '經歷',
      icon: 'hourglass',
      scope: 'person',
      tab: 'history',
      when: (_ctx, subject) => subject === 'pc',
      render(ctx, subject): PanelSection[] | null {
        if (subject !== 'pc') return null
        const cal = ctx.world.calendar
        const exps = bodyOf(ctx)
          .experiences.map((x, i) => ({ x, i }))
          .sort((p, q) => p.x.first - q.x.first || p.i - q.i)
        if (!exps.length) return [{ id: 'experiences', title: '經歷', rows: [{ id: 'none', text: '還沒有', muted: true }] }]
        return EXPERIENCE_KINDS.flatMap((k, n): PanelSection[] => {
          const rows = exps.filter(({ x }) => (x.kind ?? '生活') === k).map(({ x, i }) => expRow(x, i, cal))
          return rows.length ? [{ id: n ? `experiences:${n}` : 'experiences', title: k, rows }] : []
        })
      },
    },
  ],
  queries: {
    stamina: (ctx) => ({ value: bodyOf(ctx).stamina, max: staminaMaxOf(bodyOf(ctx).statuses) }),
    stress: (ctx) => bodyOf(ctx).stress,
    statuses: (ctx) => clone(bodyOf(ctx).statuses),
    has: (ctx, name) => (typeof name === 'string' && !!statusRef(bodyOf(ctx), name)) || false,
    experience: (ctx, key) => {
      const x = typeof key === 'string' ? bodyOf(ctx).experiences.find((y) => nameKey(y.key) === nameKey(key)) : undefined
      return x ? clone(x) : null
    },
    experiences: (ctx) => clone(bodyOf(ctx).experiences),
  },
  contributes: {
    appearance(ctx) {
      const parts = bodyOf(ctx)
        .statuses.filter((t) => t.visible && t.look)
        .map((t) => `${t.name}：${t.look}`)
      return parts.length ? { text: parts.join('；') } : null
    },
    /** 狀態標籤擋住哪些行動、到什麼時候（管線收集，照常過幾天用） */
    routineBlocks: (ctx) => bodyOf(ctx).statuses.flatMap((t) => (t.blocks?.length ? [{ commands: [...t.blocks], until: t.until }] : [])),
    /** 照常過一天（管線收集）：夜裡回住處睡一覺，睡醒這一天就結束。已經是半夜時，睡到起床時間為止那麼久 */
    routine(ctx, { time: now, place: here }: { time: number; place: string }) {
      const { nightHours, wakeMinute } = dataOf(ctx.world).sleep
      const end = nextClock(now, wakeMinute)
      const start = Math.max(now, end - Math.round(nightHours * 60))
      const home = ctx.query<boolean>('housing.isHome', here) ? here : ctx.query<string[]>('housing.homes')?.[0]
      const sleep = (a: number, b: number) => ({ start: a, end: b, commands: [{ type: 'sleep', params: { hours: (b - a) / 60 } }] })
      return { ...sleep(start, end), label: '睡覺', last: true, place: home, shorten: sleep }
    },
  },
}
