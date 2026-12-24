// feed 的事件。reducer 只讀 payload；App 裡做的（manual）每個分支都套用。它指到的那一則可能是那一輪長出來或記下的，
// 新的分支上還沒有（重新判定、倒回、再記一次）：事件帶著整則，沒有就先補上再改；之後長出來的同一個 id 會略過。

import { MINUTES_PER_DAY, type EventDef, type EventReducer, type GameTime, type ModuleContext } from '../../../kernel'
import {
  CANNED_KEEP,
  CIRCLE_KEEP,
  COMMENTS_KEEP,
  DM_DAYS,
  FEED_ID,
  NEWS_KEEP,
  NOTES_MAX,
  OPENING_CHARS,
  OPENINGS_KEEP,
  SEED_DAYS,
  SEEDS_KEEP,
  SEEDS_KEEP_TOUCHED,
  type Dm,
  type FeedState,
  type Other,
  type Reply,
  type Seed,
} from './types'

type State = Parameters<EventReducer>[0]
export const slice = (state: State) => state.modules[FEED_ID] as FeedState
const clone = <T>(x: T): T => structuredClone(x)
/** 那一則；這個分支沒有時照事件帶的補上（連發的路人） */
function seedAt(state: State, p: Record<string, unknown>): Seed | undefined {
  const st = slice(state)
  const old = st.seeds.find((s) => s.id === p.id)
  if (old || !p.seed) return old
  const added = clone(p.seed as Seed)
  added.at = Math.min(added.at, state.time)
  st.seeds.push(added)
  const other = p.other as Other | undefined
  if (other && !st.others.some((o) => o.id === other.id)) st.others.push(clone(other))
  return added
}

function dmAt(state: State, p: Record<string, unknown>): Dm | undefined {
  const st = slice(state)
  const old = st.dms.find((d) => d.id === p.id)
  if (old || !p.dm) return old
  const added = { ...clone(p.dm as Dm), at: Math.min((p.dm as Dm).at, state.time) }
  st.dms.push(added)
  return added
}

export const touched = (s: Seed) => !!s.liked || !!s.paid || !!s.comments?.some((c) => c.me)
export const oldSeed = (s: Seed, now: GameTime) => now - s.at >= SEED_DAYS * MINUTES_PER_DAY
export const expiredDm = (d: Dm, now: GameTime) => d.answered === undefined && now - d.at >= DM_DAYS * MINUTES_PER_DAY

/** 過期的、超過則數的種子拿掉；沒人用的路人一起 */
export function trim(st: FeedState, now: GameTime): void {
  const counts = new Map<string, number>()
  const keep = new Set<Seed>()
  for (const s of [...st.seeds].reverse().sort((a, b) => b.at - a.at)) {
    if (oldSeed(s, now)) continue
    const key = s.tab === 'circle' ? 'circle' : `${s.platform}:${s.tab}`
    const n = counts.get(key) ?? 0
    const max = s.tab === 'circle' ? CIRCLE_KEEP : touched(s) ? SEEDS_KEEP_TOUCHED : SEEDS_KEEP
    if (n >= max) continue
    counts.set(key, n + 1)
    keep.add(s)
  }
  if (keep.size === st.seeds.length) return
  const gone = new Set(st.seeds.filter((s) => !keep.has(s)).map((s) => s.who))
  st.seeds = st.seeds.filter((s) => keep.has(s))
  const used = new Set(st.seeds.map((s) => s.who))
  st.others = st.others.filter((o) => !o.id.startsWith('o:') || o.followed || used.has(o.id) || !gone.has(o.id))
}

function putOther(st: FeedState, other: Other): void {
  const i = st.others.findIndex((o) => o.id === other.id)
  if (i >= 0) st.others[i] = clone(other)
  else st.others.push(clone(other))
}

export interface Write {
  id: string
  set: Partial<Seed>
}

export const feedEvents: Record<string, EventReducer | EventDef> = {
  /** { seeds, news, dms, now }：時間過去長出來的、過期的 */
  feed_ticked: {
    reduce(state, e) {
      const st = slice(state)
      const now = Number(e.payload.now)
      for (const s of e.payload.seeds as Seed[]) if (!st.seeds.some((x) => x.id === s.id)) st.seeds.push(clone(s))
      st.news = [...st.news, ...(e.payload.news as string[])].slice(-NEWS_KEEP)
      st.dms = [...st.dms.filter((d) => !expiredDm(d, now)), ...clone(e.payload.dms as Dm[]).filter((d) => !st.dms.some((x) => x.id === d.id))]
      trim(st, now)
    },
    hidden: true,
  },
  /** { seed, other }：路人的那一則存起來 */
  feed_kept: {
    reduce(state, e) {
      const st = slice(state)
      const seed = e.payload.seed as Seed
      if (st.seeds.some((s) => s.id === seed.id)) return
      st.seeds.push(clone(seed))
      putOther(st, e.payload.other as Other)
      trim(st, state.time)
    },
    hidden: true,
  },
  /** { id, liked, seed, other? }（帶整則的理由在檔頭；下面幾個一樣） */
  feed_liked: {
    reduce(state, e) {
      const s = seedAt(state, e.payload)
      if (!s) return
      if (e.payload.liked) s.liked = true
      else delete s.liked
    },
    hidden: true,
  },
  /** { other, followed } */
  feed_followed: {
    reduce(state, e) {
      const st = slice(state)
      const other = clone(e.payload.other as Other)
      if (e.payload.followed) other.followed = true
      else delete other.followed
      putOther(st, other)
    },
    hidden: true,
  },
  /** { writes: { id, set, seed, other? }[], openings, page?: { platform, page } }：寫好的內文（寫過的不蓋） */
  feed_written: {
    reduce(state, e) {
      const st = slice(state)
      for (const w of e.payload.writes as Write[]) {
        const s = seedAt(state, w as unknown as Record<string, unknown>)
        if (s && s.text === undefined) Object.assign(s, clone(w.set))
      }
      const openings = (e.payload.openings as string[]).map((t) => [...t].slice(0, OPENING_CHARS).join(''))
      st.openings = [...st.openings, ...openings].slice(-OPENINGS_KEEP)
      const page = e.payload.page as { platform: string; page: number } | undefined
      if (page && (st.pages[page.platform] ?? 0) === page.page) st.pages[page.platform] = page.page + 1
    },
    hidden: true,
  },
  /** { id, comments, seed, other? }：貼文底下的留言（主角的標 me） */
  feed_commented: {
    reduce(state, e) {
      const s = seedAt(state, e.payload)
      if (s) s.comments = [...(s.comments ?? []), ...clone(e.payload.comments as Reply[])].slice(-COMMENTS_KEEP)
    },
    hidden: true,
  },
  /** { id, paid, seed, other? } */
  feed_unlocked: {
    reduce: (state, e) => {
      const s = seedAt(state, e.payload)
      if (s) s.paid = Number(e.payload.paid)
    },
    hidden: true,
  },
  /** { id, seed, other? } */
  feed_noted: {
    reduce: (state, e) => {
      const s = seedAt(state, e.payload)
      if (s) s.noted = true
    },
    hidden: true,
  },
  /** { seed, other?, who }：正文裡某人發了動態 */
  feed_heard: {
    reduce(state, e) {
      const st = slice(state)
      const seed = e.payload.seed as Seed
      if (st.seeds.some((s) => s.id === seed.id)) return
      st.seeds.push(clone(seed))
      if (e.payload.other) putOther(st, e.payload.other as Other)
      trim(st, state.time)
    },
    summary: (e) => `${String(e.payload.who)}發了動態：${(e.payload.seed as Seed).fact}`,
    icon: 'edit',
    undo: (ctx, e) => void ctx.emit('feed_unheard', { id: (e.payload.seed as Seed).id, ...(e.payload.other ? { other: (e.payload.other as Other).id } : {}) }),
    canUndo: (ctx: ModuleContext, e) => {
      const s = ctx.slice<FeedState>(FEED_ID)?.seeds.find((x) => x.id === (e.payload.seed as Seed).id)
      return !!s && !touched(s)
    },
  },
  /** { id, other? }：撤銷 feed_heard */
  feed_unheard: {
    reduce(state, e) {
      const st = slice(state)
      st.seeds = st.seeds.filter((s) => s.id !== e.payload.id)
      if (e.payload.other && !st.seeds.some((s) => s.who === e.payload.other)) st.others = st.others.filter((o) => o.id !== e.payload.other || o.followed)
    },
    hidden: true,
  },
  /** { id, who, text, dm }：陌生私訊的名字與第一句 */
  feed_dm_written: {
    reduce(state, e) {
      const d = dmAt(state, e.payload)
      if (!d || d.text !== undefined) return
      Object.assign(d, { who: String(e.payload.who), text: String(e.payload.text) })
      if (e.payload.canned) slice(state).canned = [...(slice(state).canned ?? []), d.text!].slice(-CANNED_KEEP)
    },
    hidden: true,
  },
  /** { id, answered }：回了（answered 先寫名字，建檔後換成人物 id） */
  feed_dm_answered: {
    reduce: (state, e) => {
      const d = slice(state).dms.find((x) => x.id === e.payload.id)
      if (d) d.answered = String(e.payload.answered)
    },
    hidden: true,
  },
  /** { others: Other[] }：新建檔的人物和某個帳號同名 */
  feed_linked: { reduce: (state, e) => void (e.payload.others as Other[]).forEach((o) => putOther(slice(state), o)), hidden: true },
  /** { minutes, mood?, notes? }：滑手機；換了一輪就從頭算 */
  feed_used: {
    reduce(state, e) {
      const st = slice(state)
      // 倒回、重新判定之後，丟掉的那一輪後面滑的手機不算進重玩的這一輪（輪次號會重複）
      if (e.turn > state.turn) return
      if (st.used.turn !== e.turn) st.used = { minutes: 0, mood: 0, notes: [], turn: e.turn }
      st.used.minutes += Number(e.payload.minutes ?? 0)
      st.used.mood += Number(e.payload.mood ?? 0)
      st.used.notes = [...st.used.notes, ...((e.payload.notes as string[] | undefined) ?? [])].slice(-NOTES_MAX)
    },
    hidden: true,
  },
  feed_used_cleared: { reduce: (state) => void (slice(state).used = { minutes: 0, mood: 0, notes: [], turn: state.turn }), hidden: true },
}
