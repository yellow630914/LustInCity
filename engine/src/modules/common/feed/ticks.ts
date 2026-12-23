// 時間過去：別人發了什麼（種子）、別的模組給的新聞、陌生私訊、朋友圈（10 章 §6；M9-feed §2、§5、§6）。
// 不用 ctx.rng：用「種子、帳號、那個整點」定，一段一段等和一次跳過去長出來的一樣，也不動到別的模組的運氣。
// 一次推進最多發一個事件。

import { MINUTES_PER_DAY, type ModuleContext, type TickHandler } from '../../../kernel'
import { circleSeeds } from './circle'
import { dataOf } from './data'
import { expiredDm, oldSeed } from './events'
import { hasFeed, installed, myAccounts, platforms, stateOf, stopped, str, unit } from './logic'
import { DM_DAYS, DM_MAX, TEXT_MAX, type Dm, type Seed } from './types'

const HOUR = 60
/** 一次推進最多算幾個整點（安全網） */
const SPAN_MAX = 24 * 366
const ACCOUNT_PER_ADVANCE = 3
const CITY_PER_ADVANCE = 6
const CITY_PER_DAY = 2

/** (from, to] 裡的整點（第幾個小時） */
function hoursIn(from: number, to: number): number[] {
  const last = Math.floor(to / HOUR)
  const first = Math.max(Math.floor(from / HOUR) + 1, last - SPAN_MAX + 1)
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i)
}

/** 避開最近三則的話題 */
function fresh<T extends { text: string } | string>(topics: T[], recent: string[]): T[] {
  const left = topics.filter((t) => !recent.slice(-3).includes(typeof t === 'string' ? t : t.text))
  return left.length ? left : topics
}

/** 每一組只留最近的 n 則 */
function latest(seeds: Seed[], key: (s: Seed) => string, n: number): Seed[] {
  const count = new Map<string, number>()
  return [...seeds]
    .reverse()
    .filter((s) => {
      const k = key(s)
      count.set(k, (count.get(k) ?? 0) + 1)
      return count.get(k)! <= n
    })
    .reverse()
}

function posts(ctx: ModuleContext, hours: number[], live: string[]): Seed[] {
  const data = dataOf(ctx.world)
  const st = stateOf(ctx)
  const accounts = data.accounts.filter((a) => a.perDay > 0 && a.topics.length && live.includes(a.platform))
  const history = new Map<string, string[]>()
  const recent = (key: string, match: (s: Seed) => boolean) => {
    if (!history.has(key)) history.set(key, st.seeds.filter(match).map((s) => s.fact))
    return history.get(key)!
  }
  const own: Seed[] = []
  const city: Seed[] = []
  for (const h of hours) {
    for (const a of accounts) {
      if (unit(ctx, `seed:${a.id}:${h}`) >= a.perDay / 24) continue
      const past = recent(a.id, (s) => s.who === a.id)
      const left = fresh(a.topics, past)
      const fact = left[Math.floor(unit(ctx, `topic:${a.id}:${h}`) * left.length)]!
      past.push(fact)
      own.push({ id: `fs:${a.id}:${h}`, platform: a.platform, who: a.id, tab: 'follow', at: h * HOUR, fact })
    }
    for (const platform of live) {
      if (unit(ctx, `city:${platform}:${h}`) >= CITY_PER_DAY / 24) continue
      const topics = data.city.filter((c) => !c.platforms || c.platforms.includes(platform))
      if (!topics.length) continue
      const past = recent(`city:${platform}`, (s) => s.tab === 'city' && s.platform === platform)
      const left = fresh(topics, past)
      let roll = unit(ctx, `cityTopic:${platform}:${h}`) * left.reduce((n, c) => n + Math.max(0, c.weight ?? 1), 0)
      const topic = left.find((c) => (roll -= Math.max(0, c.weight ?? 1)) < 0) ?? left.at(-1)!
      past.push(topic.text)
      city.push({ id: `fc:${platform}:${h}`, platform, who: '', tab: 'city', at: h * HOUR, fact: topic.text, ...(topic.clue ? { clue: true } : {}) })
    }
  }
  return [...latest(own, (s) => s.who, ACCOUNT_PER_ADVANCE), ...latest(city, (s) => s.platform, CITY_PER_ADVANCE)].sort((a, b) => a.at - b.at)
}

interface NewsItem {
  id?: unknown
  text?: unknown
  clue?: unknown
  platforms?: unknown
  who?: unknown
}

/** 別的模組給的新聞（貢獻點 feedNews）：每個 id 只收一次 */
function news(ctx: ModuleContext, since: number, now: number, live: string[]): { ids: string[]; seeds: Seed[] } {
  const ids: string[] = []
  const seeds: Seed[] = []
  const seen = new Set(stateOf(ctx).news)
  for (const c of ctx.gather<unknown>('feedNews', { since })) {
    for (const item of Array.isArray(c.value) ? (c.value as NewsItem[]) : []) {
      const id = str(item?.id, 120)
      const fact = str(item?.text, TEXT_MAX)
      if (!id || !fact || seen.has(id)) continue
      const on = Array.isArray(item.platforms) ? live.filter((p) => (item.platforms as unknown[]).includes(p)) : live
      if (!on.length) continue
      seen.add(id)
      ids.push(id)
      for (const platform of on) seeds.push({ id: `fn:${id}:${platform}`, platform, who: str(item.who, 80), tab: 'city', at: now, fact, ...(item.clue ? { clue: true } : {}) })
    }
  }
  return { ids, seeds }
}

function directs(ctx: ModuleContext, hours: number[], now: number): Dm[] {
  const data = dataOf(ctx.world)
  const chat = new Set(platforms(ctx).filter((p) => p.chat && !p.in).map((p) => p.id))
  const have = stateOf(ctx).dms.filter((d) => d.answered === undefined && !expiredDm(d, now))
  let room = DM_MAX - have.length
  const accounts = myAccounts(ctx).filter((a) => chat.has(a.platform) && !stopped(ctx, a))
  const out: Dm[] = []
  for (const h of hours.slice(-DM_DAYS * 24)) {
    for (const a of accounts) {
      if (room <= 0) return out
      const perDay = Math.min(3, 0.15 * Math.log10(Math.max(0, a.fans) + 1) ** 2)
      if (unit(ctx, `dm:${a.id}:${h}`) >= perDay / 24) continue
      const kinds = data.dms.filter((d) => a.fans >= (d.minFans ?? 0) && (!d.platforms || d.platforms.includes(a.platform)))
      let roll = unit(ctx, `dmKind:${a.id}:${h}`) * kinds.reduce((n, d) => n + Math.max(0, d.weight ?? 1), 0)
      const kind = kinds.find((d) => (roll -= Math.max(0, d.weight ?? 1)) < 0)
      const dm: Dm | undefined = kind && { id: `dm:${a.id}:${h}`, platform: a.platform, account: a.id, kind: kind.kind, at: h * HOUR }
      if (!dm || expiredDm(dm, now) || stateOf(ctx).dms.some((d) => d.id === dm.id)) continue
      out.push(dm)
      room--
    }
  }
  return out
}

export const feedTick: TickHandler = {
  id: 'feed.seeds',
  interval: 'hour',
  run(ctx, span) {
    const hours = hoursIn(span.from, span.to)
    if (!hours.length) return
    const ids = new Set(installed(ctx))
    const live = platforms(ctx)
      .filter((p) => ids.has(p.id) && hasFeed(p))
      .map((p) => p.id)
    const st = stateOf(ctx)
    const told = news(ctx, Math.max(0, span.from - MINUTES_PER_DAY), span.to, live)
    const have = new Set(st.seeds.map((s) => s.id))
    const seeds = [...posts(ctx, hours, live), ...told.seeds, ...circleSeeds(ctx, hours)].filter((s) => !have.has(s.id))
    const dms = directs(ctx, hours, span.to)
    const stale = st.seeds.some((s) => oldSeed(s, span.to)) || st.dms.some((d) => expiredDm(d, span.to))
    if (seeds.length || told.ids.length || dms.length || stale) ctx.emit('feed_ticked', { seeds, news: told.ids, dms, now: span.to })
  },
}
