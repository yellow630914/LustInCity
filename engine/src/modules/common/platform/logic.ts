// 唯讀的查表與公式：平台、帳號、處境、兩條線、漲粉曲線、引流、訂閱人數、一則貼文的目標。程式不寫平台的名稱，差別全在資料。

import { formatWorldTime, hasWord, MINUTES_PER_DAY, nameKey, stableUnit, type GameTime, type ModuleContext } from '../../../kernel'
import { dataOf } from './data'
import { PLATFORM_ID, type Account, type Crossed, type Fit, type Numbers, type PlatformDef, type PlatformState, type Post, type StandingPatch } from './types'

export type Platform = PlatformDef & { reach: number; tip: number; grow: number; cut: number; video: number; layout: 'masonry' | 'reel' | 'list' }

const EMPTY: PlatformState = { installed: [], heard: [], invited: [], accounts: [], posts: [] }

export const stateOf = (ctx: ModuleContext): PlatformState => ctx.slice<PlatformState>(PLATFORM_ID) ?? EMPTY

export const commas = (n: number) => Math.round(n).toLocaleString('en-US')
export const money = (ctx: ModuleContext, n: number): string => (ctx.has('economy') ? ctx.query<string>('economy.format', n) : undefined) ?? `${commas(n)} 元`
export const when = (ctx: ModuleContext, t: GameTime) => formatWorldTime(ctx.world.calendar, t)

/** 「12 分鐘前」 */
export function ago(ctx: ModuleContext, at: GameTime): string {
  const m = ctx.state.time - at
  if (m < 1) return '剛剛'
  if (m < 60) return `${m} 分鐘前`
  return m < MINUTES_PER_DAY ? `${Math.floor(m / 60)} 小時前` : when(ctx, at)
}

// ---- 平台 ----

const filled = (p: PlatformDef): Platform => ({ ...p, reach: p.reach ?? 1, tip: p.tip ?? 1, grow: p.grow && p.grow > 0 ? p.grow : 1, cut: p.cut ?? 0.5, video: p.video ?? 1, layout: p.layout ?? 'list' })

/** 世界資料上的，加上正文提過、清單外的 */
export function platforms(ctx: ModuleContext): Platform[] {
  const custom = (stateOf(ctx).custom ?? []).map((c): PlatformDef => ({ id: c.id, name: c.name, description: c.description ?? '', get: 'store', post: true, live: true, chat: true, group: true }))
  return [...dataOf(ctx.world).platforms, ...custom].map(filled)
}

export const platformOf = (ctx: ModuleContext, id: unknown): Platform | undefined => platforms(ctx).find((p) => p.id === id)

/** id、名稱或別名（不分大小寫、前後空白） */
export function findPlatform(ctx: ModuleContext, ref: unknown): Platform | undefined {
  if (typeof ref !== 'string' || !ref.trim()) return undefined
  const all = platforms(ctx)
  const key = nameKey(ref)
  return all.find((p) => p.id === ref.trim()) ?? all.find((p) => [p.name, ...(p.aliases ?? [])].some((n) => nameKey(n) === key)) ?? all.find((p) => nameKey(p.id) === key)
}

export const platformName = (ctx: ModuleContext, id: string) => platformOf(ctx, id)?.name ?? id

/** 住在訊息 App 裡的那一個 */
export const messagesPlatform = (ctx: ModuleContext): Platform | undefined => platforms(ctx).find((p) => p.in === 'messages')

/** 裝好的：開局就有的、下載的、已經有帳號的、主角在上面有收費群的 */
export function installedIds(ctx: ModuleContext): string[] {
  const st = stateOf(ctx)
  const grouped = new Set(groupsOf(ctx).map((g) => g.platform.id))
  return platforms(ctx)
    .filter((p) => !p.in && (!p.get || st.installed.includes(p.id) || st.accounts.some((a) => a.platform === p.id) || grouped.has(p.id)))
    .map((p) => p.id)
}

export const invitedTo = (ctx: ModuleContext, p: Platform) => p.get !== 'invite' || stateOf(ctx).invited.includes(p.id) || installedIds(ctx).includes(p.id)

// ---- 收費群（M9-groups §1） ----

/** economy.incomes 的一筆 */
interface IncomeView {
  id: string
  name: string
  where?: string
  price?: number
  count?: number
  every: 'day' | 'week' | 'month'
  note?: string
  /** 這一期從什麼時候算起 */
  from: GameTime
  next?: { at: GameTime; amount: number }
}

/** 一人一份的固定收入；platform：它在哪個有收費群功能的平台（對不到就沒有） */
export type PerHead = IncomeView & { price: number; count: number; platform?: Platform }
export type Group = PerHead & { platform: Platform }

/** 寫了 where 就照 where 找（和記帳號同一個函式）；沒寫看收入的名稱裡有沒有平台的名稱或別名 */
function groupPlatform(ctx: ModuleContext, i: IncomeView): Platform | undefined {
  if (i.where) {
    const p = findPlatform(ctx, i.where)
    return p?.group ? p : undefined
  }
  return platforms(ctx).find((p) => p.group && [p.name, ...(p.aliases ?? [])].some((w) => hasWord(i.name, w)))
}

export function perHeadIncomes(ctx: ModuleContext): PerHead[] {
  return (ctx.query<IncomeView[]>('economy.incomes') ?? []).flatMap((i) => {
    if (i.price === undefined || i.count === undefined) return []
    const platform = groupPlatform(ctx, i)
    return [{ ...i, price: i.price, count: i.count, ...(platform ? { platform } : {}) }]
  })
}

/** 哪些固定收入是「群」 */
export const groupsOf = (ctx: ModuleContext, platform?: string): Group[] => perHeadIncomes(ctx).filter((g): g is Group => !!g.platform && (platform === undefined || g.platform.id === platform))

// ---- 帳號與處境 ----

export const accountsOn = (ctx: ModuleContext, platform: string) => stateOf(ctx).accounts.filter((a) => a.platform === platform)

/** id，其次名字 */
export function accountOf(ctx: ModuleContext, ref: unknown): Account | undefined {
  if (typeof ref !== 'string' || !ref.trim()) return undefined
  const list = stateOf(ctx).accounts
  const key = nameKey(ref)
  return list.find((a) => a.id === ref.trim()) ?? list.find((a) => nameKey(a.name) === key)
}

export const isStopped = (ctx: ModuleContext, a: Account) => !!a.stopped && (a.stopped.until === null || a.stopped.until > ctx.state.time)
export const isLimited = (ctx: ModuleContext, a: Account) => (a.limitedUntil ?? 0) > ctx.state.time

export const activeWarns = (ctx: ModuleContext, a: Account) => a.warns.filter((w) => ctx.state.time - w.at < dataOf(ctx.world).rules.warnKeepDays * MINUTES_PER_DAY)

export interface Standing {
  state: '正常' | '限流中' | '停用中' | '已封'
  warns: number
  until?: GameTime
  text: string
}

export function standingOf(ctx: ModuleContext, a: Account): Standing {
  const warns = activeWarns(ctx, a).length
  if (isStopped(ctx, a)) {
    const { until, why } = a.stopped!
    // 停用的原因寫得出東西時帶上（合約結束帳號歸誰、哪一條線）
    const because = why && why !== '停用' && why !== '被停用' ? `（${why}）` : ''
    return until === null ? { state: '已封', warns, text: `永久停用${because}` } : { state: '停用中', warns, until, text: `停用中，到 ${when(ctx, until)}${because}` }
  }
  if (isLimited(ctx, a)) return { state: '限流中', warns, until: a.limitedUntil!, text: `限流中，到 ${when(ctx, a.limitedUntil!)}` }
  return { state: '正常', warns, text: warns ? `正常（警告 ${warns} 次）` : '正常' }
}

/** 再停一次是不是永久 */
const relapse = (ctx: ModuleContext, a: Account) => a.lastStop !== undefined && ctx.state.time - a.lastStop <= dataOf(ctx.world).rules.relapseDays * MINUTES_PER_DAY

/** 這個尺度檔過了哪一條線（不改任何東西）。發文的封禁線要看過效果才停用；直播第幾次才停用由呼叫的人數 */
export function crossed(ctx: ModuleContext, a: Account, level: number, o: { when: 'post' | 'live'; previewed?: boolean }): Crossed {
  const p = platformOf(ctx, a.platform)
  if (!p) return { text: '' }
  const rules = dataOf(ctx.world).rules
  const banned = p.ban !== undefined && level >= p.ban
  if (banned && (o.when === 'live' || o.previewed)) {
    const how = relapse(ctx, a) ? '帳號永久停用' : `帳號停用 ${rules.stopDays} 天`
    return { stop: true, text: o.when === 'post' ? `被下架，${how}` : how }
  }
  if (banned || (p.warn !== undefined && level >= p.warn))
    return { warn: true, text: activeWarns(ctx, a).length >= 2 ? `滿三次警告，限流 ${rules.limitDays} 天` : '記 1 次警告' }
  return { text: '' }
}

/** 照過的線算出帳號改完的樣子 */
export function patchFor(ctx: ModuleContext, a: Account, c: Pick<Crossed, 'warn' | 'stop'>, why: string): StandingPatch {
  const { rules } = dataOf(ctx.world)
  const time = ctx.state.time
  const patch: StandingPatch = { warns: activeWarns(ctx, a).map((w) => ({ ...w })) }
  if (c.warn) {
    patch.warns.push({ at: time, why })
    if (patch.warns.length >= 3) {
      patch.limitedUntil = time + rules.limitDays * MINUTES_PER_DAY
      patch.warns = []
    }
  }
  if (c.stop) {
    patch.stopped = { until: relapse(ctx, a) ? null : time + rules.stopDays * MINUTES_PER_DAY, why, since: time }
    patch.lastStop = time
  }
  return patch
}

// ---- 漲粉與引流 ----

/** 前期慢、中期快、後期慢；平台大小照 grow 換算 */
export function growthOf(ctx: ModuleContext, platform: string, fans: number): number {
  const { rise, fall, gain } = dataOf(ctx.world).curve
  const x = fans / (platformOf(ctx, platform)?.grow ?? 1)
  return ((0.5 + (0.5 * x) / (x + rise)) / (1 + (x / fall) ** 1.5)) * gain
}

/** 引流要加到哪個帳號：加幾個整數的人、剩下多少零頭 */
export interface Transfer {
  id: string
  add: number
  carry: number
}

/**
 * newFans 個新粉絲的一成跟著簡介的連結過去。targets 是同一批裡已經算過的目標（好幾個帳號連到同一個時累加）。
 * 帶過去的不會再往下帶（呼叫的人只拿自己長出來的粉絲來算）
 */
export function transfer(ctx: ModuleContext, from: Account, newFans: number, targets = new Map<string, Transfer>()): Transfer | undefined {
  const to = from.link && from.link !== from.id ? stateOf(ctx).accounts.find((a) => a.id === from.link) : undefined
  if (!to || newFans <= 0 || isStopped(ctx, to)) return undefined
  const done = targets.get(to.id) ?? { id: to.id, add: 0, carry: to.carry ?? 0 }
  const total = done.carry + newFans * 0.1 * growthOf(ctx, to.platform, to.fans + done.add)
  const whole = Math.floor(total + 1e-9)
  const next = { id: to.id, add: done.add + whole, carry: Math.max(0, total - whole) }
  targets.set(to.id, next)
  return next
}

// ---- 訂閱 ----

export function paidOf(ctx: ModuleContext, a: Account, fans = a.fans) {
  const paid = platformOf(ctx, a.platform)?.paid
  if (!paid || fans < paid.minFans) return null
  return { name: paid.name, unit: paid.unit, joined: paid.joined, count: Math.floor(Math.sqrt(Math.max(0, fans)) * paid.perRoot), price: paid.price, every: paid.every }
}

// ---- 一則貼文 ----

export const dayOf = (t: GameTime) => Math.floor(t / MINUTES_PER_DAY)

/** 熱門時段 [從, 到)；跨夜寫超過 24 */
const hot = (p: Platform, hour: number) => (p.hot ?? []).some(([from, to]) => (to > 24 ? hour >= from || hour < to - 24 : hour >= from && hour < to))

/** 發布時就定好的目標。運氣由種子與貼文 id 決定：同一則重算都一樣 */
export function goalOf(ctx: ModuleContext, a: Account, o: { id: string; level: number; fit: Fit; photo?: string }): { goal: Post['goal']; burst: boolean } {
  const data = dataOf(ctx.world)
  const p = platformOf(ctx, a.platform)!
  const unit = (k: string) => stableUnit(ctx.state.seed, `${k}:${o.id}`)
  const hour = Math.floor((ctx.state.time % MINUTES_PER_DAY) / 60)
  const time = hot(p, hour) ? 1.2 : hour >= 1 && hour < 6 ? 0.7 : 1
  const camera = (o.photo ? ctx.query<number>('photos.factor', o.photo) : undefined) ?? 0.85
  const clip = o.photo ? ctx.query<{ clip?: number }>('photos.get', o.photo)?.clip : undefined
  const u = unit('post')
  const [lo, hi] = u < 0.5 ? [0.5, 0.9] : u < 0.88 ? [0.9, 1.6] : u < 0.985 ? [2, 4] : [8, 20]
  const luck = lo! + (hi! - lo!) * unit('post2')
  const bonus = ctx.query<number>('skills.bonus', 'post') ?? 0
  const nth = 1 + stateOf(ctx).posts.filter((x) => x.account === a.id && dayOf(x.at) === dayOf(ctx.state.time)).length
  const views = Math.round(
    ((data.starts + a.fans * data.perFan) * p.reach * time * [0.7, 1, 1.25][o.fit]! * camera * (clip ? p.video : 1) * [1, 1.1, 1.2, 1.3, 1.4][o.level - 1]! * luck * (1 + bonus) * (isLimited(ctx, a) ? 0.5 : 1)) / nth,
  )
  const likes = Math.round(views * (0.04 + 0.05 * unit('post3')))
  const goal = { views, likes, comments: Math.round(likes * 0.06), saves: Math.round(likes * 0.1), fans: Math.round(views * 0.01 * p.grow * growthOf(ctx, a.platform, a.fans)) }
  return { goal, burst: u >= 0.985 }
}

/** 發出去 hours 小時之後長到哪裡：發布當下 8%，三天到頂 */
export function nowOf(goal: Numbers, hours: number): Numbers {
  const f = hours >= 72 ? 1 : Math.max(0.08, 1 - Math.exp(-hours / 12))
  return { views: Math.round(goal.views * f), likes: Math.round(goal.likes * f), comments: Math.round(goal.comments * f), fans: Math.round(goal.fans * f) }
}
