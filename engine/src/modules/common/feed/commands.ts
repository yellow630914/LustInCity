// App 裡的小動作（按讚、追蹤、留言、解鎖、記下來）、存回寫好的字、回私訊、收起手機、正文裡某人發了動態。

import { clipText, sameName, type CommandHandler, type ModuleContext, type ValidationResult } from '../../../kernel'
import { circleName, circlePlatform, newMoment, postMoment } from './circle'
import { dataOf } from './data'
import {
  cutText,
  findPeople,
  hasFeed,
  isProtagonist,
  myName,
  otherOf,
  others,
  personName,
  platformName,
  platformOf,
  platforms,
  seedOf,
  stateOf,
  str,
  tagsOf,
  turnId,
  unit,
  walkFans,
} from './logic'
import { lockPrice } from './present'
import { COMMENT_MAX, NOTES_MAX, PIC_TEXT_MAX, TEXT_MAX, WANT_MAX, WHO_MAX, type Mood, type Other, type PageItem, type Platform, type Reply, type Seed, type Used } from './types'

const OK: ValidationResult = { ok: true }
const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })
const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>
const items = (v: unknown) => (Array.isArray(v) ? v.map(obj) : [])
const moodOf = (v: unknown) => Math.max(-1, Math.min(1, Math.round(Number(v) || 0))) as Mood

/** 寫一頁花的分鐘 */
const PAGE_MINUTES = 5
const PAGE_MOOD_MAX = 3
const NOTES_PER_PAGE = 2
const STRESS_MAX = 5

const app = (c: Omit<CommandHandler, 'tier' | 'sources' | 'app' | 'unlisted'>): CommandHandler => ({ tier: 1, sources: ['ui'], app: true, unlisted: true, ...c })
const save = (c: Omit<CommandHandler, 'tier' | 'sources' | 'instant' | 'unlisted' | 'label' | 'description'> & { label: string }): CommandHandler => ({
  tier: 1,
  sources: ['ui'],
  instant: true,
  unlisted: true,
  description: c.label,
  ...c,
})

const need = (ctx: ModuleContext, id: unknown): ValidationResult => (seedOf(ctx, id) ? OK : reject('沒有這一則'))

/** 畫面上做的事的事件帶著整則：套到沒有這一則的分支時 reducer 照著補上 */
function carried(ctx: ModuleContext, s: Seed): { seed: Seed; other?: Other } {
  const other = otherOf(ctx, s.who)
  return { seed: structuredClone(s), ...(other ? { other: structuredClone(other) } : {}) }
}

// ---- 路人的那一則 ----

/** 介面把卡片帶的資料送回來：重新清過；不合格是理由 */
function keepOf(ctx: ModuleContext, params: Record<string, unknown>): { seed: Seed; other: Other } | string {
  const s = obj(params.seed)
  const o = obj(params.other)
  const id = str(s.id, 80)
  const platform = platformOf(ctx, s.platform)
  const text = cutText(s.text)
  const name = str(o.name, WHO_MAX)
  const tab = s.tab === 'follow' || s.tab === 'city' || s.tab === 'rec' ? s.tab : undefined
  if (!id.startsWith('s:') || !tab || !text || !name) return '沒有這一則'
  if (!hasFeed(platform)) return '沒有這個平台'
  const at = Number(s.at)
  const fans = Math.round(Number(o.fans))
  const pic = str(s.pic, 40)
  const want = str(s.want, WANT_MAX)
  const other: Other = { id: `o:${id}`, platform: platform.id, name, text: str(o.text, 100), fans: fans >= 0 ? Math.min(fans, 10_000_000) : walkFans(ctx, id) }
  const seed: Seed = {
    id,
    platform: platform.id,
    who: other.id,
    tab,
    at: at >= 0 && at <= ctx.state.time ? at : ctx.state.time,
    fact: str(s.fact, TEXT_MAX) || text,
    text,
    tags: tagsOf(s.tags),
    ...(pic ? { pic, picText: str(s.picText, PIC_TEXT_MAX) } : {}),
    ...(s.mood !== undefined ? { mood: moodOf(s.mood) } : {}),
    ...(want ? { want } : {}),
  }
  return { seed, other }
}

// ---- 寫好的一頁 ----

function written(ctx: ModuleContext, params: Record<string, unknown>): void {
  const tab = params.tab
  const all = items(params.items) as unknown as PageItem[]
  const writes: { id: string; set: Partial<Seed> }[] = []
  const openings: string[] = []
  const notes: string[] = []
  for (const x of all) {
    const text = cutText(x.text)
    if (!text) continue
    if (x.walk) {
      openings.push(text)
      continue
    }
    const seed = seedOf(ctx, x.id)
    if (!seed || seed.text !== undefined) continue
    const pic = str(x.pic, 40)
    const want = str(x.want, WANT_MAX)
    writes.push({ id: seed.id, ...carried(ctx, seed), set: { text, tags: tagsOf(x.tags), ...(pic ? { pic, picText: str(x.picText, PIC_TEXT_MAX), ...(x.me === true ? { me: true as const } : {}) } : {}), mood: moodOf(x.mood), ...(want ? { want } : {}) } })
    const o = seed.tab === 'circle' ? undefined : otherOf(ctx, seed.who)
    const who = seed.tab === 'circle' ? personName(ctx, seed.who) : o?.npc ? o.name : undefined
    if (who) notes.push(`看到${who}發了：${clipText(text, 40)}`)
  }
  if (!writes.length && !openings.length) return
  const mood = Math.max(-PAGE_MOOD_MAX, Math.min(PAGE_MOOD_MAX, all.reduce((n, x) => n + moodOf(x.mood), 0)))
  ctx.emit('feed_written', { writes, openings, ...(tab === 'rec' ? { page: { platform: String(params.platform), page: Number(params.page) } } : {}) })
  ctx.emit('feed_used', { minutes: PAGE_MINUTES, mood, notes: notes.slice(0, NOTES_PER_PAGE) })
}

// ---- 收起手機 ----

/**
 * 上一輪之後滑了多久（玩家把小標籤拿掉、過了一輪就不算了）。
 * 排著的 use_phone 是在下一輪裡判定的（輪數已經加一）：那時 running 傳 1
 */
export function usedNow(ctx: ModuleContext, running = 0): Used | undefined {
  const { used } = stateOf(ctx)
  const age = ctx.state.turn - used.turn
  return age >= 0 && age <= running && used.minutes > 0 ? used : undefined
}

// ---- 正文裡某人發了動態 ----

type Heard = { skip: true } | { reason: string } | { moment: true } | { seed: Omit<Seed, 'id' | 'at' | 'fact'>; who: string; other?: Other }

function heard(ctx: ModuleContext, params: Record<string, unknown>): Heard {
  const who = str(params.who, 80)
  const said = str(params.platform, 40)
  if (!who) return { reason: '沒有寫是誰' }
  const circle = circlePlatform(ctx)
  const named = !!circle && sameName(said, circle.circle!.name)
  // 主角自己發的平台貼文由遊戲或 record_account 處理；只有朋友圈例外
  if (isProtagonist(ctx, who)) return named ? { moment: true } : { skip: true }
  const platform: Platform | undefined = said ? platforms(ctx).find((p) => p.id === said || [p.name, ...(p.aliases ?? [])].some((n) => sameName(n, said))) : undefined
  const person = findPeople(ctx, who)[0]?.id
  const inCircle = named || (!!circle && platform?.id === circle.id)
  const accounts = others(ctx).filter((o) => (person ? o.npc === person : sameName(o.name, who)))
  const label = person ? personName(ctx, person) : who
  const post = (o: Other, fresh?: boolean): Heard => ({ seed: { platform: o.platform, who: o.id, tab: 'follow' }, who: label, ...(fresh ? { other: o } : {}) })
  const toCircle = (): Heard => ({ seed: { platform: circle!.id, who: person!, tab: 'circle' }, who: label })
  if (person && inCircle) return toCircle()
  const found = platform ? accounts.find((o) => o.platform === platform.id) : said ? undefined : accounts[0]
  if (found) return post(found)
  if (hasFeed(platform)) {
    const id = turnId(ctx, 'o:h', `${platform.id}/${label}`)
    return post({ id, platform: platform.id, name: label, text: '', fans: walkFans(ctx, id), ...(person ? { npc: person } : {}) }, true)
  }
  if (person && !said && circle) return toCircle()
  return { reason: '看不出是哪個平台' }
}

const recordPost: CommandHandler = {
  type: 'record_post',
  tier: 2,
  label: '動態',
  description: '照正文記下某人發的動態',
  sources: ['extraction'],
  // 用法由狀態片段 feed.record 說明（只在用得到的時候出現）
  unlisted: true,
  params: { who: '誰', platform: '平台名稱（可省略）', text: '一句話寫發了什麼' },
  validate(ctx, cmd) {
    if (!str(cmd.params.text, TEXT_MAX)) return reject('沒有寫發了什麼')
    const t = heard(ctx, cmd.params)
    return 'reason' in t ? reject(t.reason) : OK
  },
  resolve(ctx, cmd) {
    const t = heard(ctx, cmd.params)
    const text = cutText(cmd.params.text)
    if ('moment' in t) {
      // 這一輪新拍進相簿的最後一張接上
      const shot = [...ctx.state.events].reverse().find((e) => e.turn === ctx.state.turn && !e.manual && e.type === 'photo_taken')
      const photo = (shot?.payload.photo as { id?: string } | undefined)?.id
      postMoment(ctx, newMoment(ctx, text, photo && ctx.query('photos.get', photo) ? photo : undefined, false), 0)
    } else if ('seed' in t) {
      const seed: Seed = { id: turnId(ctx, 'fh:', `${t.seed.who}/${t.seed.platform}/${text}`), ...t.seed, at: ctx.state.time, fact: text }
      ctx.emit('feed_heard', { seed, who: t.who, ...(t.other ? { other: t.other } : {}) })
    }
  },
}

// ---- 指令 ----

export const feedCommands: CommandHandler[] = [
  app({
    type: 'keep_post',
    label: '存下貼文',
    description: '存下一則路人的貼文',
    params: { seed: '貼文', other: '發的人' },
    validate(ctx, cmd) {
      const k = keepOf(ctx, cmd.params)
      return typeof k === 'string' ? reject(k) : OK
    },
    resolve(ctx, cmd) {
      const k = keepOf(ctx, cmd.params)
      if (typeof k !== 'string' && !seedOf(ctx, k.seed.id)) ctx.emit('feed_kept', { ...k })
    },
  }),
  app({
    type: 'like_post',
    label: '讚',
    description: '按讚或收回',
    params: { id: '哪一則' },
    validate: (ctx, cmd) => need(ctx, cmd.params.id),
    resolve(ctx, cmd) {
      const s = seedOf(ctx, cmd.params.id)!
      ctx.emit('feed_liked', { id: s.id, liked: !s.liked, ...carried(ctx, s) })
    },
  }),
  app({
    type: 'follow_account',
    label: '追蹤',
    description: '追蹤或取消追蹤',
    params: { id: '貼文或帳號' },
    validate(ctx, cmd) {
      const s = seedOf(ctx, cmd.params.id)
      return otherOf(ctx, s ? s.who : String(cmd.params.id)) ? OK : reject('沒有這個帳號')
    },
    resolve(ctx, cmd) {
      const s = seedOf(ctx, cmd.params.id)
      const other = otherOf(ctx, s ? s.who : String(cmd.params.id))!
      ctx.emit('feed_followed', { other, followed: !other.followed })
    },
  }),
  app({
    type: 'comment_post',
    label: '留言',
    description: '在貼文底下留言',
    params: { id: '哪一則', text: '留言' },
    validate(ctx, cmd) {
      const s = seedOf(ctx, cmd.params.id)
      if (!s && !stateOf(ctx).circle?.some((m) => m.id === cmd.params.id)) return reject('沒有這一則')
      if (s && s.tab !== 'circle' && !myName(ctx, s.platform)) return reject('要先開一個帳號')
      return str(cmd.params.text, COMMENT_MAX) ? OK : reject('要寫點什麼')
    },
    resolve(ctx, cmd) {
      const s = seedOf(ctx, cmd.params.id)
      const text = str(cmd.params.text, COMMENT_MAX)
      if (!s) return void ctx.emit('moment_commented', { id: String(cmd.params.id), comment: { text, at: ctx.state.time } })
      const circle = s.tab === 'circle'
      const who = circle ? ctx.state.protagonist.name : myName(ctx, s.platform)!
      const author = circle ? personName(ctx, s.who) : (otherOf(ctx, s.who)?.name ?? '匿名')
      ctx.emit('feed_commented', { id: s.id, comments: [{ who, text, me: true }], ...carried(ctx, s) })
      const where = (circle ? circleName(ctx) : undefined) ?? platformName(ctx, s.platform)
      ctx.emit('feed_used', { minutes: 0, notes: [`在${where}給${author}留言：「${text}」`] })
    },
  }),
  app({
    type: 'unlock_post',
    label: '解鎖',
    description: '付錢看鎖著的貼文',
    params: { id: '哪一則' },
    validate(ctx, cmd) {
      const s = seedOf(ctx, cmd.params.id)
      return s && lockPrice(ctx, s) !== undefined ? OK : reject('沒有要解鎖的')
    },
    resolve(ctx, cmd) {
      const s = seedOf(ctx, cmd.params.id)!
      const paid = lockPrice(ctx, s)!
      ctx.dispatch('spend', { amount: paid, what: `解鎖${platformName(ctx, s.platform)}的付費內容`, category: '娛樂' })
      ctx.emit('feed_unlocked', { id: s.id, paid, ...carried(ctx, s) })
    },
  }),
  app({
    type: 'note_clue',
    label: '記下來',
    description: '把一則消息記進已知事實',
    params: { id: '哪一則' },
    validate(ctx, cmd) {
      const s = seedOf(ctx, cmd.params.id)
      if (!s?.clue) return reject('沒有可以記的')
      return s.noted ? reject('記下了') : OK
    },
    resolve(ctx, cmd) {
      const s = seedOf(ctx, cmd.params.id)!
      ctx.dispatch('edit_fact', { text: s.fact })
      ctx.emit('feed_noted', { id: s.id, ...carried(ctx, s) })
    },
  }),
  save({
    type: 'seeds_written',
    label: '存貼文',
    params: { items: '寫好的' },
    resolve: (ctx, cmd) => written(ctx, cmd.params),
  }),
  save({
    type: 'comments_saved',
    label: '存留言',
    params: { id: '哪一則', n: '原本幾則', items: '寫好的' },
    validate: (ctx, cmd) => need(ctx, cmd.params.id),
    resolve(ctx, cmd) {
      const s = seedOf(ctx, cmd.params.id)!
      const comments: Reply[] = items(cmd.params.items)
        .map((x) => ({ who: str(x.who, 80), text: str(x.text, COMMENT_MAX) }))
        .filter((x) => x.who && x.text)
      // 寫的途中別處已經加過留言的不要
      if (comments.length && (s.comments?.length ?? 0) === Number(cmd.params.n)) ctx.emit('feed_commented', { id: s.id, comments, ...carried(ctx, s) })
    },
  }),
  save({
    type: 'dm_written',
    label: '存私訊',
    params: { id: '哪一封', items: '寫好的' },
    resolve(ctx, cmd) {
      const first = items(cmd.params.items)[0]
      const who = str(first?.who, WHO_MAX)
      const text = str(first?.text, COMMENT_MAX)
      const dm = stateOf(ctx).dms.find((d) => d.id === cmd.params.id)
      if (!who || !text || !dm) return
      const canned = dataOf(ctx.world).dms.find((k) => k.kind === dm.kind)?.lines?.includes(text)
      ctx.emit('feed_dm_written', { id: dm.id, who, text, dm: structuredClone(dm), ...(canned ? { canned: true } : {}) })
    },
  }),
  {
    type: 'answer_dm',
    tier: 1,
    label: '回私訊',
    description: '回一封陌生私訊',
    sources: ['ui'],
    app: true,
    unlisted: true,
    params: { id: '哪一封', text: '主角打的話' },
    validate(ctx, cmd) {
      const d = stateOf(ctx).dms.find((x) => x.id === cmd.params.id)
      if (!d || d.text === undefined || d.answered !== undefined) return reject('沒有這封私訊')
      if (!ctx.has('phone')) return reject('回不了訊息')
      return str(cmd.params.text, TEXT_MAX) ? OK : reject('訊息是空的')
    },
    resolve(ctx, cmd) {
      const d = stateOf(ctx).dms.find((x) => x.id === cmd.params.id)!
      const name = d.who!
      const hint = dataOf(ctx.world).dms.find((k) => k.kind === d.kind)?.hint ?? d.kind
      ctx.emit('feed_dm_answered', { id: d.id, answered: name })
      ctx.dispatch('create_npc', { name, age: 22 + Math.floor(unit(ctx, `age:${d.id}`) * 24), description: hint })
      ctx.dispatch('add_contact', { person: name })
      ctx.dispatch('send_message', { with: name, text: str(cmd.params.text, TEXT_MAX), before: d.text })
      // 寫好第一句之後、回覆之前，同名的人可能已經建過檔：那時沒有 npc_created 可以接
      const person = findPeople(ctx, name)[0]?.id
      if (person && stateOf(ctx).dms.find((x) => x.id === d.id)?.answered !== person) ctx.emit('feed_dm_answered', { id: d.id, answered: person })
    },
  },
  {
    type: 'use_phone',
    tier: 1,
    label: '滑手機',
    description: '收起手機時結算滑手機的時間',
    sources: ['ui'],
    unlisted: true,
    params: {},
    validate: (ctx) => (usedNow(ctx, 1) ? OK : reject('沒有在滑手機')),
    resolve(ctx, _cmd, out) {
      const used = usedNow(ctx, 1)!
      ctx.emit('time_advanced', { minutes: used.minutes })
      const delta = Math.max(-STRESS_MAX, Math.min(STRESS_MAX, -used.mood))
      if (delta && ctx.has('body')) ctx.dispatch('modify_stress', { delta, reason: '滑手機' })
      out.facts.push(`滑手機 ${used.minutes} 分鐘`, ...used.notes.slice(-NOTES_MAX))
      ctx.emit('feed_used_cleared')
    },
  },
  recordPost,
]
