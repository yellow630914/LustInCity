// 自己開播（dev/work/M9-livestream.md §3、§4）：開播、每一輪一段、快速播、兩條線、訂閱、下播結算，以及對 occupation 的貢獻。
//
// - 錢、精力、花的時間都走 work_shift（INV-95：這個模組不送收支、精力、時間）；這裡只把那一班補成直播的段落。
// - 鏡頭與直播電腦在換好套裝之後定下來（live_begin），整場不變。
// - 過線不擲骰：到警告線記一次警告，到封禁線第一次最後警告、第二次切斷。

import type { Command, EventDef, EventSubscription, GameEvent, ModuleContext, Resolution, ValidationResult, CommandHandler } from '../../../kernel'
import { dataOf } from './data'
import {
  EFFORT, LEVEL_REACH, accountOf, accountsOf, actOf, bonusOf, cameraHere, canLive, clamp, commas, homesOf, hosting, isObj, isProtagonist, lensOf,
  limitFactor, money, platformOf, quickLevel, rateOf, regularsOf, rigHere, setupFor, standingOf, stateOf, stopped, str, timeFactor, unit, within, type Account,
  boostFor, gearBoost, gearHere,
} from './logic'
import { HOST_MODE, LIVESTREAM_ID, QUICK_MAX, SEGMENT_MINUTES, type Live, type LiveSegment, type LivestreamState, type LiveSummary, type Tip } from './types'

export const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })
export const OK: ValidationResult = { ok: true }

// ---- 事件 ----

const slice = (state: { modules: Record<string, unknown> }) => state.modules[LIVESTREAM_ID] as LivestreamState
const mine = (state: { modules: Record<string, unknown> }) => slice(state).live

export const hostEvents: Record<string, EventDef | ((state: any, e: GameEvent) => void)> = {
  live_started: {
    reduce: (state, e) => void (slice(state).live = structuredClone(e.payload.live) as Live),
    summary: (e, ctx) => {
      const l = e.payload.live as Live
      return `在${platformOf(ctx, l.platform)?.name ?? l.platform}開播`
    },
    icon: 'video',
  },
  /** { turn, level, effort, quick?, until?, left? } */
  live_acted: {
    reduce(state, e) {
      const live = mine(state)
      if (!live) return
      const { turn, level, effort, quick, until, left } = e.payload as { turn: number; level: number; effort: number; quick?: true; until?: number; left?: number }
      live.act = { turn, level, effort, ...(quick ? { quick } : {}) }
      if (until !== undefined) live.until = until
      if (left !== undefined) live.quick = { left }
    },
    hidden: true,
  },
  /** { segment, warned?, last? } */
  live_segment: {
    reduce(state, e) {
      const live = mine(state)
      if (!live) return
      live.segments.push(structuredClone(e.payload.segment) as LiveSegment)
      if (e.payload.warned) live.warned = true
      if (e.payload.last) live.last = true
    },
    hidden: true,
  },
  /** { left }：快速播還剩幾段 */
  live_quick: {
    reduce(state, e) {
      const live = mine(state)
      if (live) live.quick = { left: Number(e.payload.left) }
    },
    hidden: true,
  },
  /** { id, text }：記進最後一段 */
  live_event: {
    reduce(state, e) {
      const seg = mine(state)?.segments.at(-1)
      if (seg) seg.event = { id: String(e.payload.id), text: String(e.payload.text) }
    },
    hidden: true,
  },
  /** { summary? } */
  live_closed: {
    reduce(state, e) {
      const s = slice(state)
      s.live = null
      if (e.payload.summary) s.last = structuredClone(e.payload.summary) as LiveSummary
    },
    summary: (e) => `直播結束，播了 ${(e.payload.summary as LiveSummary | undefined)?.minutes ?? 0} 分鐘`,
    icon: 'video',
  },
}

// ---- 工作 ----

interface Job {
  key: string
  workplace: string
  org?: string
}

const jobsOf = (ctx: ModuleContext) => ctx.query<Job[]>('occupation.jobs') ?? []
const jobFor = (ctx: ModuleContext, a: Account) => jobsOf(ctx).find((j) => (a.org ? j.org === a.org : j.key === `live:${a.id}`))

/** 這份工作還能不能再播 n 段：不能時回傳理由 */
function whyNot(ctx: ModuleContext, job: string, n = 1): string | null {
  const shift = ctx.query<{ hours: number; stamina: number } | null>('occupation.shift', job)
  if (!shift) return null
  const minutes = n * SEGMENT_MINUTES
  if (shift.hours * 60 - (ctx.query<number>('occupation.today', job) ?? 0) < minutes) return '今天播滿了'
  const have = ctx.query<{ value: number }>('body.stamina')?.value
  return typeof have === 'number' && Math.round((shift.stamina * minutes) / (shift.hours * 60)) > have ? '精力不夠了' : null
}

/** 想播 want 段，實際能播幾段 */
function affordable(ctx: ModuleContext, job: string, want: number): number {
  let n = want
  while (n > 0 && whyNot(ctx, job, n)) n--
  return n
}

// ---- 開播 ----

const yes = (v: unknown) => v === true || v === 'true' || v === 'quick'
const int = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v
  return typeof n === 'number' && Number.isInteger(n) ? n : undefined
}
const inRange = (v: unknown, lo: number, hi: number, or: number) => {
  const n = int(v)
  return n !== undefined && n >= lo && n <= hi ? n : or
}

/** 用哪個帳號播；不行時回傳理由 */
function pick(ctx: ModuleContext, ref: unknown): { a: Account; job: Job } | { reason: string } {
  const none = { reason: '沒有可以直播的帳號' }
  const able = accountsOf(ctx).filter((a) => canLive(ctx, a))
  const there = (a: Account) => {
    const j = jobFor(ctx, a)
    return !!j && (!a.org || within(ctx, ctx.state.locationId, j.workplace))
  }
  const a = str(ref) ? accountOf(ctx, ref) : (able.find((x) => !stopped(ctx, x.id) && there(x)) ?? able.find((x) => !stopped(ctx, x.id)) ?? able[0])
  if (!a || !canLive(ctx, a)) return none
  if (stopped(ctx, a.id)) return { reason: standingOf(ctx, a.id)!.text }
  if (a.org && !there(a)) return { reason: '這個帳號要在工作室播' }
  const job = jobFor(ctx, a)
  return job ? { a, job } : none
}

function kindFor(ctx: ModuleContext, ref: unknown, platform: string): string {
  const kinds = dataOf(ctx.world).kinds
  const asked = kinds.find((k) => k.id === str(ref) || k.label === str(ref))
  if (asked) return asked.id
  return kinds.reduce<{ id: string; fit: number }>((best, k) => ((k.fit?.[platform] ?? 0) > best.fit ? { id: k.id, fit: k.fit![platform]! } : best), { id: kinds[0]?.id ?? '', fit: 0 }).id
}

const goLive: CommandHandler = {
  type: 'go_live',
  tier: 1,
  label: '開播',
  description: '主角開直播',
  sources: ['ui', 'intent'],
  unlisted: true,
  params: { account: '帳號 id', kind: '播什麼', with: 'phone 或 rig', outfit: '換哪一套', level: '尺度 1–5', effort: '投入 0–2', quick: '快速播', segments: `幾段（每段 ${SEGMENT_MINUTES} 分鐘，一次最多 ${QUICK_MAX} 段）` },
  validate(ctx, cmd) {
    const live = stateOf(ctx).live
    if (live) return reject(live.role === 'host' ? '正在直播' : '正在看直播')
    const got = pick(ctx, cmd.params.account)
    if ('reason' in got) return reject(got.reason)
    if (str(cmd.params.with) === 'rig' && !rigHere(ctx)) return reject('這裡沒有直播用的電腦')
    const why = whyNot(ctx, got.job.key)
    if (why) return reject(why)
    const blocked = ctx.scene.blocked(HOST_MODE, cmd.source)
    return blocked ? reject(blocked) : OK
  },
  resolve(ctx, cmd) {
    const got = pick(ctx, cmd.params.account)
    if ('reason' in got) return
    const p = cmd.params
    ctx.scene.enter(HOST_MODE)
    if (str(p.outfit) && ctx.has('wardrobe')) ctx.dispatch('equip_outfit', { preset: str(p.outfit) })
    ctx.dispatch('live_begin', {
      account: got.a.id,
      kind: kindFor(ctx, p.kind, got.a.platform),
      with: str(p.with),
      level: inRange(p.level, 1, 5, 1),
      effort: inRange(p.effort, 0, 2, 1),
      quick: yes(p.quick),
      // 超過上限的照原數字往下送，live_begin 夾到上限並說明；看不懂、不是正的當沒寫
      segments: Math.max(0, int(p.segments) ?? 0),
    })
  },
}

/**
 * 同一句「開播，然後……」：stream_act 排在 go_live 後面，而第一段在開播時就算好了，所以這一段直接照它的尺度與投入。
 * 從這一輪的 intent_parsed 讀（指令和它們的參數都記在那裡）
 */
function actAsked(ctx: ModuleContext): Record<string, unknown> | undefined {
  const parsed = [...ctx.state.events].reverse().find((e) => e.turn === ctx.state.turn && e.type === 'intent_parsed')
  const commands = parsed?.payload.commands
  const found = Array.isArray(commands) ? commands.find((c) => isObj(c) && c.type === 'stream_act') : undefined
  return found ? (isObj(found.params) ? found.params : {}) : undefined
}

const liveBegin: CommandHandler = {
  type: 'live_begin',
  tier: 1,
  label: '開播',
  description: '建立這一場直播',
  sources: ['system'],
  unlisted: true,
  params: { account: '帳號 id' },
  validate: (ctx, cmd) => ('reason' in pick(ctx, cmd.params.account) ? reject('沒有可以直播的帳號') : OK),
  resolve(ctx, cmd, out) {
    const got = pick(ctx, cmd.params.account)
    if ('reason' in got) return
    const { a, job } = got
    const p = cmd.params
    const found = p.with === 'phone' ? null : rigHere(ctx)
    const kind = dataOf(ctx.world).kinds.find((k) => k.id === str(p.kind))
    const gear = found?.studio ? [] : gearHere(ctx).map((g) => ({ label: g.label, boost: boostFor(kind, g.slot, g.boost) }))
    const place = found?.place ?? (a.org ? job.workplace : undefined)
    const quick = p.quick === true
    const asks = Number(p.segments)
    const want = Math.min(QUICK_MAX, asks)
    const n = quick ? affordable(ctx, job.key, Math.max(1, want)) : 1
    // 不是快速播的是預定播到 want 段之後；快速播是精力與當天時數實際播得起的段數
    const first = quick ? n : want
    if (asks > QUICK_MAX) out.facts.push(`一次最多播四小時，先播${first === QUICK_MAX ? '四小時' : ` ${first * SEGMENT_MINUTES} 分鐘`}`)
    const asked = quick ? undefined : actAsked(ctx)
    const level = quick ? quickLevel(platformOf(ctx, a.platform), Number(p.level)) : asked ? inRange(asked.level, 1, 5, 1) : Number(p.level)
    const effort = quick ? 1 : asked ? inRange(asked.effort, 0, 2, 1) : Number(p.effort)
    const live: Live = {
      role: 'host',
      account: a.id,
      platform: a.platform,
      job: job.key,
      kind: str(p.kind),
      camera: cameraHere(ctx).score,
      ...(found ? { rig: { label: found.label, boost: found.studio ? found.boost : boostFor(kind, 'computer', found.boost) } } : {}),
      ...(gear.length ? { gear } : {}),
      ...(quick ? { quick: { left: n } } : {}),
      ...(place ? { place } : {}),
      ...(!quick && want > 0 ? { until: ctx.state.time + want * SEGMENT_MINUTES } : {}),
      act: { turn: ctx.state.turn, level, effort, ...(quick ? { quick: true as const } : {}) },
      segments: [],
    }
    ctx.emit('live_started', { live })
    ctx.dispatch('work_shift', { job: job.key, minutes: n * SEGMENT_MINUTES })
  },
}

const streamAct: CommandHandler = {
  type: 'stream_act',
  tier: 1,
  label: '直播中做的事',
  description: '這一段直播的尺度（level 1–5）與投入（effort 0–2）；minutes：玩家說還要再播幾分鐘才寫',
  sources: ['intent'],
  scenes: [HOST_MODE],
  params: { level: '尺度 1–5', effort: '投入 0–2', minutes: '還要播幾分鐘（可省略）' },
  validate: (ctx) => (hosting(ctx) ? OK : reject('沒有在直播')),
  resolve(ctx, cmd) {
    const minutes = int(cmd.params.minutes)
    ctx.emit('live_acted', {
      turn: ctx.state.turn,
      level: inRange(cmd.params.level, 1, 5, 1),
      effort: inRange(cmd.params.effort, 0, 2, 1),
      ...(minutes !== undefined && minutes > 0 ? { until: ctx.state.time + minutes } : {}),
    })
  },
}

/** 剩幾段還沒播：快速播停下來的，或玩家說要播到的時間還沒到 */
export function restOf(ctx: ModuleContext, live: Live): number {
  if ((live.quick?.left ?? 0) > 0) return live.quick!.left
  const minutes = (live.until ?? 0) - ctx.state.time
  return minutes > 0 ? Math.min(QUICK_MAX, Math.ceil(minutes / SEGMENT_MINUTES)) : 0
}

const quickRest: CommandHandler = {
  type: 'quick_rest',
  tier: 1,
  label: '快速播完剩下的',
  description: '把剩下的幾段一次播完',
  sources: ['ui'],
  scenes: [HOST_MODE],
  params: {},
  validate(ctx) {
    const live = hosting(ctx)
    if (!live) return reject('沒有在直播')
    if (!restOf(ctx, live)) return reject('沒有剩下的要播')
    const why = whyNot(ctx, live.job)
    return why ? reject(why) : OK
  },
  resolve(ctx) {
    const live = hosting(ctx)!
    const n = affordable(ctx, live.job, restOf(ctx, live))
    // 沿用上一段的尺度（一樣不超過警告線的前一檔）
    const level = quickLevel(platformOf(ctx, live.platform), live.segments.at(-1)?.level ?? 1)
    ctx.emit('live_acted', { turn: ctx.state.turn, level, effort: 1, quick: true, left: n })
    ctx.dispatch('work_shift', { job: live.job, minutes: n * SEGMENT_MINUTES })
  },
}

export const hostCommands: CommandHandler[] = [goLive, liveBegin, streamAct, quickRest]

// ---- 場景中的每一輪 ----

export function hostTurn(ctx: ModuleContext, out: Resolution) {
  const live = hosting(ctx)
  if (!live) return void ctx.scene.exit()
  // 這一輪已經在快速播了
  if (live.act?.quick && live.act.turn === ctx.state.turn) return
  if (live.place && !within(ctx, ctx.state.locationId, live.place)) {
    out.facts.push(accountOf(ctx, live.account)?.org ? '離開了工作室，直播結束了' : '離開了放電腦的地方，直播結束了')
    return void ctx.scene.exit()
  }
  const why = jobsOf(ctx).some((j) => j.key === live.job) ? whyNot(ctx, live.job) : '播不了了'
  if (why) {
    out.facts.push(`${why}，直播結束了`)
    return void ctx.scene.exit()
  }
  ctx.dispatch('work_shift', { job: live.job, minutes: SEGMENT_MINUTES })
}

// ---- 補成一段 ----

/** 從常來的人或名單抽一個沒用過的名字 */
function drawName(ctx: ModuleContext, regulars: string[], used: Set<string>): { who: string; regular?: true } {
  const free = regulars.filter((n) => !used.has(n))
  if (free.length && ctx.rng.chance(0.6)) {
    const who = free[Math.floor(ctx.rng.next() * free.length)]!
    used.add(who)
    return { who, regular: true }
  }
  const pool = dataOf(ctx.world).names.filter((n) => !used.has(n) && !regulars.includes(n) && !isProtagonist(ctx, n))
  const who = pool[Math.floor(ctx.rng.next() * pool.length)] ?? `觀眾${used.size + 1}`
  used.add(who)
  return { who }
}

function tipsFor(ctx: ModuleContext, total: number, regulars: string[], used: Set<string>): Tip[] {
  if (total <= 0) return []
  const count = Math.min(total, clamp(Math.round(Math.sqrt(total) / 3), 1, 4))
  const weights = Array.from({ length: count }, () => 0.5 + ctx.rng.next())
  const sum = weights.reduce((t, w) => t + w, 0)
  let left = total
  // 同一種禮物一律照定價（使用者 2026-12-24）：湊不成禮物的零頭另外一筆「打賞」，加起來仍是這一段的流水
  let odd = 0
  const tips: Tip[] = weights.map((w, i) => {
    const share = i === count - 1 ? left : 1 + Math.floor(((total - count) * w) / sum)
    left -= share
    const { who, regular } = drawName(ctx, regulars, used)
    const gift = dataOf(ctx.world).gifts.filter((g) => g.price <= share).at(-1)
    if (gift) odd += share - gift.price
    return { who, ...(gift ? { gift: gift.name } : {}), amount: gift?.price ?? share, ...(regular ? { regular } : {}) }
  })
  if (odd) tips.push({ ...drawName(ctx, regulars, used), amount: odd })
  return tips
}

function tipText(ctx: ModuleContext, tips: Tip[]): string {
  const sorted = [...tips].sort((a, b) => b.amount - a.amount)
  const named = sorted.slice(0, 3).map((t) => `${t.who}${t.gift ? ` ${t.gift}` : ''} ${money(ctx, t.amount)}`)
  const others = sorted.slice(3).reduce((t, x) => t + x.amount, 0)
  if (others) named.push(`其他 ${money(ctx, others)}`)
  return named.length ? `（${named.join('、')}）` : ''
}

/** 快速播一段的一句話：照這一段的流水和每小時流水比 */
function lineFor(ctx: ModuleContext, ratio: number, who: string, n: number): string | undefined {
  const lines = dataOf(ctx.world).lines
  const pool = ratio >= 0.6 ? lines.good : ratio >= 0.35 ? lines.normal : lines.low
  return pool[Math.floor(unit(ctx, `line:${ctx.state.turn}:${n}`) * pool.length)]?.split('{who}').join(who)
}

interface Step {
  revenue: number
  pay: number
}

function worked(ctx: ModuleContext, e: GameEvent, out: Resolution) {
  const live = hosting(ctx)
  const p = e.payload
  if (!live || p.job !== live.job) return
  const a = accountOf(ctx, live.account)
  if (!a) return
  const platform = platformOf(ctx, a.platform)
  const data = dataOf(ctx.world)
  const steps = (Array.isArray(p.steps) ? p.steps : [{ revenue: p.revenue, pay: p.pay }]) as Step[]
  const minutes = Number(p.minutes)
  const act = actOf(ctx, live)
  const quick = !!live.act?.quick && live.act.turn === ctx.state.turn
  const lens = lensOf(live.camera)
  const rig = gearBoost(live)
  const limit = limitFactor(ctx, a)
  const regulars = regularsOf(a)
  let fans = a.fans
  let members = a.members ?? 0
  let count = live.segments.length
  let from = live.segments.at(-1)?.viewers[1] ?? 0
  let warned = !!live.warned
  let last = !!live.last
  let cut = false
  // 這一場已經訂閱過的暱稱，後面幾段不再抽到（AI-18）
  const joined = new Set(live.segments.flatMap((s) => s.joins ?? []))

  for (let i = 0; i < steps.length && !cut; i++) {
    const at = ctx.state.time - minutes + SEGMENT_MINUTES * i
    const step = steps[i]!
    const time = timeFactor(platform, at)
    const reach = LEVEL_REACH[act.level - 1]! * EFFORT[act.effort]!
    const n = ++count
    // 擲骰的順序：觀眾、漲粉、打賞的名單（名單有幾筆看金額，放最後，同一個種子換設備時漲粉不跟著變）
    const settle = n === 1 ? 0.7 : n === 2 ? 0.9 : 1
    const viewers = Math.max(3, Math.round(1.5 * Math.sqrt(Math.max(0, fans)) * time * lens * reach * rig * limit * (0.8 + 0.4 * ctx.rng.next()) * settle))
    const growth = ctx.query<number>('platform.growth', a.id) ?? 1
    const gained = Math.round(
      data.growth * Math.sqrt(Math.max(fans, 100)) * (platform?.grow ?? 1) * time * lens * reach * (1 + bonusOf(ctx, 'stream')) * limit * growth * (0.5 + ctx.rng.next()),
    )
    const used = new Set<string>()
    const tips = tipsFor(ctx, step.revenue, regulars, used)
    fans += gained

    // 訂閱：比報過的多，這一段最多報兩人
    const paid = ctx.query<{ count: number; joined: string } | null>('platform.paid', a.id, fans)
    const joins: string[] = []
    if (paid) {
      while (joins.length < Math.min(2, paid.count - members)) {
        const { who } = drawName(ctx, regulars, new Set([...used, ...joined]))
        used.add(who)
        joined.add(who)
        joins.push(who)
      }
      members = paid.count < members ? paid.count : members + joins.length
    }

    // 兩條線
    const notes: string[] = []
    let stop: string | undefined
    if (platform?.warn && act.level >= platform.warn && !warned) {
      warned = true
      const nth = (standingOf(ctx, a.id)?.warns ?? 0) + 1
      notes.push(nth < 3 ? `平台跳出警告（第 ${nth} 次，再 ${3 - nth} 次會限流）` : `平台跳出警告（第 ${nth} 次，限流）`)
      ctx.dispatch('add_warn', { account: a.id, why: '直播超過尺度' })
    }
    if (platform?.ban && act.level >= platform.ban) {
      if (!last) {
        last = true
        notes.push('最後警告：再有一次就會切斷直播')
      } else {
        cut = true
        const crossed = ctx.query<{ text?: string }>('platform.crossed', a.id, act.level, { when: 'live' })
        stop = `平台切斷了直播${crossed?.text ? `，${crossed.text}` : ''}`
        notes.push(stop)
      }
    }

    const top = [...tips].sort((x, y) => y.amount - x.amount)[0]?.who ?? data.names[Math.floor(unit(ctx, `who:${ctx.state.turn}:${n}`) * data.names.length)] ?? '有人'
    const rate = quick ? rateOf(ctx, a, setupFor(ctx, a.id), at) : 0
    const line = quick && rate > 0 ? lineFor(ctx, step.revenue / rate, top, n) : undefined
    const segment: LiveSegment = {
      turn: ctx.state.turn,
      at,
      level: act.level,
      effort: act.effort,
      viewers: [from, viewers],
      revenue: step.revenue,
      pay: step.pay,
      fans: gained,
      tips,
      ...(joins.length ? { joins } : {}),
      ...(notes.length ? { notes } : {}),
      ...(line ? { line } : {}),
    }
    from = viewers
    ctx.emit('live_segment', { segment, ...(warned ? { warned: true } : {}), ...(last ? { last: true } : {}) })
    ctx.dispatch('add_fans', { account: a.id, n: gained, live: true, ...(paid ? { members } : {}) })
    if (stop) ctx.dispatch('stop_account', { account: a.id, why: '直播超過尺度' })

    out.facts.push(`第 ${n} 段：觀眾約 ${commas(viewers)} 人；打賞 ${money(ctx, step.revenue)}${tipText(ctx, tips)}；粉絲 +${gained}`)
    if (joins.length) out.facts.push(`${joins.join('、')}${paid!.joined}（每月入帳，不算在打賞裡）`)
    out.facts.push(...notes)
  }

  if (cut) return void ctx.scene.exit()
  // 停下來之後自己一段一段播的，也算掉剩下的
  const left = live.quick?.left
  if (left) ctx.emit('live_quick', { left: Math.max(0, left - steps.length) })
  if (quick && !p.interrupted) ctx.scene.exit()
}

// ---- 下播 ----

function summarize(ctx: ModuleContext, live: Live): LiveSummary {
  const segs = live.segments
  const sum = (f: (s: LiveSegment) => number) => segs.reduce((t, s) => t + f(s), 0)
  const given = new Map<string, number>()
  for (const t of segs.flatMap((s) => s.tips)) given.set(t.who, (given.get(t.who) ?? 0) + t.amount)
  const tips = sum((s) => s.revenue)
  const pay = sum((s) => s.pay)
  return {
    turn: ctx.state.turn,
    account: live.account,
    platform: live.platform,
    kind: live.kind,
    segments: structuredClone(segs),
    minutes: segs.length * SEGMENT_MINUTES,
    tips,
    cut: tips - pay,
    pay,
    fans: sum((s) => s.fans),
    joins: segs.flatMap((s) => s.joins ?? []),
    viewers: Math.max(0, ...segs.map((s) => s.viewers[1])),
    top: [...given].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([who]) => who),
    warns: live.warned ? 1 : 0,
  }
}

export const hostSubscriptions: EventSubscription[] = [
  { id: 'livestream.worked', events: ['shift_worked'], run: worked },
  {
    id: 'livestream.interrupted',
    events: ['shift_interrupted'],
    run(ctx, e) {
      const live = hosting(ctx)
      if (live && e.payload.job === live.job && live.segments.at(-1)?.turn === ctx.state.turn) ctx.emit('live_event', { id: e.payload.entry, text: e.payload.text })
    },
  },
  {
    id: 'livestream.closed',
    events: ['scene_ended'],
    run(ctx, e, out) {
      const live = hosting(ctx)
      if ((e.payload.scene as { mode?: string }).mode !== HOST_MODE || !live) return
      const s = summarize(ctx, live)
      ctx.emit('live_closed', s.segments.length ? { summary: s } : {})
      if (!s.segments.length) return
      out.facts.push(`直播結束：播了 ${s.minutes} 分鐘，打賞 ${money(ctx, s.tips)}，粉絲 +${s.fans}`)
      const names = [...new Set([...s.segments.flatMap((x) => x.tips.map((t) => t.who)), ...s.joins])]
      if (names.length) ctx.dispatch('note_regulars', { account: s.account, regulars: names.map((name) => ({ name })) })
    },
  },
]

// ---- 對 occupation 的貢獻 ----

interface JobArg {
  key: string
  org?: string
}

/** 自己的帳號各一份工作（工作室的帳號用 organization 貢獻的職位） */
export function jobs(ctx: ModuleContext) {
  const occupation = dataOf(ctx.world).occupation
  if (!occupation) return []
  const loc = ctx.state.locationId
  const homes = homesOf(ctx)
  const home = homes.find((h) => within(ctx, loc, h))
  const live = hosting(ctx)
  return accountsOf(ctx)
    .filter((a) => !a.org && canLive(ctx, a) && !stopped(ctx, a.id))
    .map((a) => ({
      key: `live:${a.id}`,
      title: `直播（${a.name}）`,
      occupation,
      workplace: home ?? (live?.account === a.id ? loc : (homes[0] ?? loc)),
      pay: { commission: 1 - (platformOf(ctx, a.platform)?.cut ?? 0.5) },
      verb: '直播',
      refusal: live ? '正在直播' : '直播要用「開播」',
    }))
}

/** 這份工作是用哪個帳號播 */
function accountForJob(ctx: ModuleContext, job: JobArg): Account | undefined {
  if (job.key.startsWith('live:')) return accountOf(ctx, job.key.slice(5))
  if (!job.org) return undefined
  const live = hosting(ctx)
  if (live?.job === job.key) return accountOf(ctx, live.account)
  return accountsOf(ctx).find((a) => a.org === job.org && canLive(ctx, a))
}

export function shiftTerms(ctx: ModuleContext, arg: unknown) {
  if (!isObj(arg)) return null
  const a = accountForJob(ctx, arg as unknown as JobArg)
  return a && !stopped(ctx, a.id) ? { revenue: rateOf(ctx, a, setupFor(ctx, a.id)), bank: true as const } : null
}

/** 直播中的突發事件：照平台與尺度挑 */
export function shiftRisks(ctx: ModuleContext, arg: unknown) {
  const live = hosting(ctx)
  if (!live || (arg as JobArg | undefined)?.key !== live.job) return []
  const { level } = actOf(ctx, live)
  return dataOf(ctx.world)
    .events.filter((x) => (!x.platforms || x.platforms.includes(live.platform)) && level >= (x.minLevel ?? 1))
    .map((x) => ({ id: x.id, chance: x.chance, text: x.text, ...(x.hook ? { hook: x.hook } : {}) }))
}

// ---- 合理性 ----

/** 「上班」指到哪一份（指名時問 occupation，和它用同一個比對） */
function targetJob(ctx: ModuleContext, cmd: Command): string | undefined {
  const ref = str(cmd.params.job)
  if (ref) return ctx.query<string | null>('occupation.target', ref) ?? undefined
  type J = { key: string; workplace: string; verb?: string }
  const all = ctx.query<J[]>('occupation.jobs') ?? []
  const here = (j: J) => within(ctx, ctx.state.locationId, j.workplace)
  return (all.find((j) => !j.verb && here(j)) ?? all.find(here))?.key
}

export function onAirRule(ctx: ModuleContext, cmd: Command): ValidationResult {
  if (cmd.source !== 'ui' && cmd.source !== 'intent') return OK
  if (stateOf(ctx).live) return reject('正在直播')
  return cmd.type === 'work_shift' && targetJob(ctx, cmd)?.startsWith('live:') ? reject('直播要用「開播」') : OK
}
