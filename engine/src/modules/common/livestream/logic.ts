// 唯讀的查表與公式（dev/work/M9-livestream.md §3）：平台與帳號（查詢 platform.*）、時段、鏡頭、直播電腦、流水、現在誰在播。
// 不擲骰、不寫事件。別的模組的資料都用查詢，每一個都可以沒有。

import { calendarDate, clipText, dayNumberOf, dayStart, MINUTES_PER_DAY, nameKey, stableUnit, type GameTime, type ModuleContext } from '../../../kernel'
import { dataOf } from './data'
import { LIVESTREAM_ID, type GearSlot, type Live, type LiveKind, type LivestreamState, type Rig } from './types'

/** 尺度一到五檔：流水的倍率、觀眾與漲粉的觸及；投入 0–2 */
export const LEVEL_PAY = [1, 1.15, 1.35, 1.6, 1.9]
export const LEVEL_REACH = [1, 1.1, 1.2, 1.3, 1.4]
export const EFFORT = [0.85, 1, 1.15]
export const LEVEL_NAMES = ['日常', '養眼', '擦邊', '大膽', '露骨']

export const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
export const commas = (n: number) => Math.round(n).toLocaleString('en-US')
export const money = (ctx: ModuleContext, n: number): string => ctx.query<string>('economy.format', n) ?? `¥${commas(n)}`

const EMPTY: LivestreamState = { live: null, last: null }
export const stateOf = (ctx: ModuleContext): LivestreamState => ctx.slice<LivestreamState>(LIVESTREAM_ID) ?? EMPTY
export const hosting = (ctx: ModuleContext): Live | null => {
  const l = stateOf(ctx).live
  return l?.role === 'host' ? l : null
}
export const watching = (ctx: ModuleContext): Live | null => {
  const l = stateOf(ctx).live
  return l?.role === 'watch' ? l : null
}

export const within = (ctx: ModuleContext, loc: string, area: string) => ctx.query<boolean>('core.space.within', loc, area) === true
export const placeName = (ctx: ModuleContext, id: string) => ctx.query<{ name: string }>('core.space.find', id)?.name ?? id
export const clockOf = (ctx: ModuleContext, t: GameTime) => calendarDate(ctx.world.calendar, t).clock

/** 技能的加成：沒有 skills、不是 0–1 的數當 0 */
export function bonusOf(ctx: ModuleContext, code: string): number {
  const v = ctx.query<unknown>('skills.bonus', code)
  return typeof v === 'number' && v > 0 && v <= 1 ? v : 0
}

// ---- 平台與帳號 ----

export interface Platform {
  id: string
  name: string
  description?: string
  live?: boolean
  warn?: number
  ban?: number
  tip: number
  grow: number
  cut: number
  hot?: [number, number][]
}

export interface Account {
  id: string
  platform: string
  name: string
  fans: number
  org?: string
  members?: number
  limitedUntil?: GameTime
  regulars?: { name: string; times: number }[]
}

export interface Standing {
  state: string
  warns: number
  text: string
}

export const platformOf = (ctx: ModuleContext, id: unknown): Platform | undefined => ctx.query<Platform>('platform.find', id)
export const accountsOf = (ctx: ModuleContext): Account[] => ctx.query<Account[]>('platform.accounts') ?? []
export const accountOf = (ctx: ModuleContext, id: unknown): Account | undefined => ctx.query<Account>('platform.account', id)
export const standingOf = (ctx: ModuleContext, id: string): Standing | undefined => ctx.query<Standing>('platform.standing', id)
export const stopped = (ctx: ModuleContext, id: string) => ['停用中', '已封'].includes(standingOf(ctx, id)?.state ?? '')
export const canLive = (ctx: ModuleContext, a: Account) => !!platformOf(ctx, a.platform)?.live
/** 常來的人：來過兩場以上的 */
export const regularsOf = (a: Account | undefined): string[] => (a?.regulars ?? []).filter((r) => r.times >= 2).map((r) => r.name)

/** 主角本人（名字、稱呼、自己的帳號名） */
export function isProtagonist(ctx: ModuleContext, name: string): boolean {
  const key = nameKey(name)
  return name === '主角' || !!ctx.query<boolean>('core.people.isProtagonist', name) || accountsOf(ctx).some((a) => nameKey(a.name) === key)
}

// ---- 住處、工作室、電腦、鏡頭 ----

export const homesOf = (ctx: ModuleContext): string[] => ctx.query<string[]>('housing.homes') ?? []

/** 人在哪一個工作室、而且是那裡的人 */
export const studioHere = (ctx: ModuleContext) =>
  dataOf(ctx.world).studios.find((s) => within(ctx, ctx.state.locationId, s.location) && !!ctx.query('organization.memberOf', s.org))

export interface RigHere {
  label: string
  boost: number
  /** 用它播的時候要待在哪裡 */
  place: string
  /** 工作室的整套設備：不再疊自己的相機與麥克風 */
  studio?: true
}

const rigNamed = (rigs: Rig[], name: string) => rigs.find((r) => r.match.some((m) => name.includes(m)))

export interface GearHere {
  slot: GearSlot
  /** 物品的名稱 */
  label: string
  boost: number
}

/** 手邊最好的相機與麥克風，一類一件：拿得到就算，用手機在外面播也行。不存狀態 */
export function gearHere(ctx: ModuleContext): GearHere[] {
  const { rigs } = dataOf(ctx.world)
  const best = new Map<GearSlot, GearHere>()
  for (const item of ctx.query<{ id: string; name: string }[]>('inventory.items') ?? []) {
    const rig = rigNamed(rigs, item.name)
    const slot = rig?.slot ?? 'computer'
    if (!rig || slot === 'computer' || rig.boost <= (best.get(slot)?.boost ?? 1)) continue
    if (ctx.query<boolean>('inventory.accessible', item.id)) best.set(slot, { slot, label: item.name, boost: rig.boost })
  }
  return (['camera', 'mic'] as const).flatMap((s) => best.get(s) ?? [])
}

/** 這種內容最看重的那一類設備，加成加倍 */
export const boostFor = (kind: LiveKind | undefined, slot: GearSlot, boost: number) => (kind?.needs === slot ? 1 + (boost - 1) * 2 : boost)

/** 電腦、相機、麥克風相乘 */
export const gearBoost = (x: { rig?: { boost: number } | null; gear?: { boost: number }[] }) => (x.gear ?? []).reduce((n, g) => n * g.boost, x.rig?.boost ?? 1)

/** 現在用得到的最好的一台直播電腦（工單 §3）：工作室的、家裡放著的、人在住處時隨身帶著的；沒有是 null。不存狀態 */
export function rigHere(ctx: ModuleContext): RigHere | null {
  const data = dataOf(ctx.world)
  const found: RigHere[] = []
  const studio = studioHere(ctx)
  if (studio) found.push({ label: studio.label, boost: studio.boost, place: studio.location, studio: true })
  const containers = ctx.query<{ id: string; location?: string }[]>('inventory.containers') ?? []
  const homes = homesOf(ctx)
  for (const item of ctx.query<{ id: string; name: string; container: string }[]>('inventory.items') ?? []) {
    const rig = rigNamed(data.rigs, item.name)
    if (!rig || (rig.slot ?? 'computer') !== 'computer' || !ctx.query<boolean>('inventory.accessible', item.id)) continue
    const at = containers.find((c) => c.id === item.container)?.location
    const place = at ? (homes.find((h) => within(ctx, at, h)) ?? at) : homes.find((h) => within(ctx, ctx.state.locationId, h))
    if (place && within(ctx, ctx.state.locationId, place)) found.push({ label: rig.label, boost: rig.boost, place })
  }
  return found.reduce<RigHere | null>((best, r) => (!best || r.boost > best.boost ? r : best), null)
}

/** 鏡頭分與外觀的尺度（photos.camera）；沒有相簿時 50 與日常 */
export function cameraHere(ctx: ModuleContext): { score: number; level: number } {
  const light = studioHere(ctx)?.light
  const v = ctx.query<{ score?: number; level?: number }>('photos.camera', { skill: 'stream', ...(light !== undefined ? { light } : {}) })
  return { score: typeof v?.score === 'number' ? v.score : 50, level: typeof v?.level === 'number' ? clamp(v.level, 1, 5) : 1 }
}

export const lensOf = (camera: number) => 0.7 + (camera / 100) * 0.6

/** 快速播的尺度：玩家選的（沒選是 1），不超過警告線的前一檔。外觀的尺度只算鏡頭分與提示，不決定播到哪 */
export const quickLevel = (p: Platform | undefined, level: number) => Math.max(1, Math.min(level, p?.warn ? p.warn - 1 : 5))

// ---- 時段與流水 ----

/** 熱門時段 1.2（[從, 到)，跨夜寫超過 24）、1–6 點 0.7、其他 1 */
export function timeFactor(p: Platform | undefined, t: GameTime): number {
  const hour = Math.floor((t % MINUTES_PER_DAY) / 60)
  if ((p?.hot ?? []).some(([from, to]) => (to > 24 ? hour >= from || hour < to - 24 : hour >= from && hour < to))) return 1.2
  return hour >= 1 && hour < 6 ? 0.7 : 1
}

export const limitFactor = (ctx: ModuleContext, a: Account) => ((a.limitedUntil ?? 0) > ctx.state.time ? 0.5 : 1)

export interface Setup {
  camera: number
  /** 設備合起來的倍數 */
  rig: number
  level: number
  effort: number
}

/** 這一輪做到哪裡：沒有說（不是這一輪記的）就是日常檔 */
export const actOf = (ctx: ModuleContext, live: Live) => (live.act?.turn === ctx.state.turn ? live.act : { turn: ctx.state.turn, level: 1, effort: 1 })

/** 每小時流水 */
export function rateOf(ctx: ModuleContext, a: Account, s: Setup, at: GameTime = ctx.state.time): number {
  const data = dataOf(ctx.world)
  const p = platformOf(ctx, a.platform)
  const raw =
    data.perRoot * Math.sqrt(Math.max(0, a.fans)) * (p?.tip ?? 1) * timeFactor(p, at) * lensOf(s.camera) * s.rig *
    LEVEL_PAY[s.level - 1]! * EFFORT[s.effort]! * (1 + bonusOf(ctx, 'stream')) * limitFactor(ctx, a)
  return clamp(raw, data.min, data.max)
}

/** 現在播（或要播）用什麼設定 */
export function setupFor(ctx: ModuleContext, account: string): Setup {
  const live = hosting(ctx)
  if (live?.account === account) {
    const act = actOf(ctx, live)
    return { camera: live.camera, rig: gearBoost(live), level: act.level, effort: act.effort }
  }
  const rig = rigHere(ctx)
  return { camera: cameraHere(ctx).score, rig: gearBoost({ rig, gear: rig?.studio ? [] : gearHere(ctx) }), level: 1, effort: 1 }
}

/** 一段觀眾用的種子（不照判定的順序擲） */
export const unit = (ctx: ModuleContext, key: string) => stableUnit(ctx.state.seed, `livestream:${key}`)

export const viewersFor = (fans: number, more: number) => Math.max(3, Math.round(1.5 * Math.sqrt(Math.max(0, fans)) * more))

// ---- 別人的直播 ----

export interface OnAir {
  id: string
  name: string
  platform: string
  kind: string
  viewers: number
  end: GameTime
  text: string
  npc?: string
}

interface Other {
  id: string
  name: string
  platform: string
  fans: number
  text?: string
  npc?: string
  live?: unknown
}

/** 現在在播的（照 feed 帳號的開播時段；跨夜的算開始那一天） */
export function onAir(ctx: ModuleContext, platform?: string): OnAir[] {
  const now = ctx.state.time
  const day = dayNumberOf(now)
  const out: OnAir[] = []
  for (const o of ctx.query<Other[]>('feed.others') ?? []) {
    const p = platformOf(ctx, o.platform)
    if (!p?.live || (platform !== undefined && o.platform !== platformOf(ctx, platform)?.id)) continue
    for (const slot of Array.isArray(o.live) ? o.live : []) {
      if (!isObj(slot) || typeof slot.from !== 'number' || typeof slot.hours !== 'number') continue
      const days = Array.isArray(slot.days) ? slot.days : []
      // 今天開始的，或昨天開始、跨過午夜的
      const start = [0, -1]
        .map((d) => dayStart(day + d) + Math.round((slot.from as number) * 60))
        .find((at) => {
          if (at < 0 || now < at || now >= at + (slot.hours as number) * 60) return false
          const weekday = calendarDate(ctx.world.calendar, at).weekday ?? dayNumberOf(at) % 7
          return !days.length || days.includes(weekday)
        })
      if (start === undefined) continue
      out.push({
        id: o.id,
        name: o.name,
        platform: o.platform,
        kind: str(slot.kind) || '聊天',
        viewers: viewersFor(o.fans, 0.8 + 0.4 * unit(ctx, `on:${o.id}:${start}`)),
        end: start + Math.round(slot.hours * 60),
        text: clipText(str(o.text), 60),
        ...(o.npc ? { npc: o.npc } : {}),
      })
      break
    }
  }
  return out
}
