// 朋友圈（10 章 §6；M9-feed §6）：住在訊息 App 裡、寫了 circle 的那個平台才有。只有認識的人，沒有粉絲、收入、尺度線、陌生人。
// 名稱用資料的 circle.name。他們發的是種子（打開才寫）；主角發的是 Moment，誰按讚、誰留言在發的當下定好。

import { clipText, MINUTES_PER_DAY, type AppBlock, type AppButton, type AppCard, type AppComment, type CommandHandler, type CrowdDef, type EventDef, type EventReducer, type MemoryHook, type ModuleContext, type PromptFragment, type ValidationResult } from '../../../kernel'
import { dataOf } from './data'
import { slice } from './events'
import { acquaintances, active, ago, attitudeOf, cell, cutText, describe, notesOf, personName, platforms, seedOf, shortTime, stateOf, str, turnId, unit, drawOf } from './logic'
import { BATCH_MAX, COMMENT_MAX, FEED_ID, MOMENTS_KEEP, PIC_TEXT_MAX, type FeedState, type Moment, type PageItem, type PageValue, type Platform, type Seed } from './types'

const HOUR = 60
const RECENT_DAYS = 3
const RECENT_MAX = 2
const POST_MINUTES = 10
const MOMENT_TEXT_MAX = 300
const TALK_MAX = 4

const OK: ValidationResult = { ok: true }
const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })

/** 有朋友圈的平台；世界沒寫題目、平台沒寫 circle 時沒有 */
export const circlePlatform = (ctx: ModuleContext): Platform | undefined => (dataOf(ctx.world).circle ? platforms(ctx).find((p) => p.in === 'messages' && p.circle) : undefined)
export const circleName = (ctx: ModuleContext): string | undefined => circlePlatform(ctx)?.circle?.name

export const momentsOf = (ctx: ModuleContext): Moment[] => stateOf(ctx).circle ?? []
const momentOf = (ctx: ModuleContext, id: unknown) => momentsOf(ctx).find((m) => m.id === id)

/** 認識的人發的動態（種子）；每人每天的機率、一天最多幾則、一次推進每人最多一則 */
export function circleSeeds(ctx: ModuleContext, hours: number[]): Seed[] {
  const platform = circlePlatform(ctx)
  const data = dataOf(ctx.world).circle
  if (!platform || !data) return []
  const old = stateOf(ctx).seeds.filter((s) => s.tab === 'circle')
  const found = new Map<string, Seed>()
  const past = new Map<string, string[]>()
  const known = acquaintances(ctx)
  for (const h of hours) {
    for (const who of known) {
      if (unit(ctx, `circle:${who}:${h}`) >= data.perDay / 24) continue
      if (!past.has(who)) past.set(who, old.filter((s) => s.who === who).map((s) => s.fact))
      const said = past.get(who)!
      const left = data.topics.filter((t) => !said.slice(-3).includes(t))
      const topics = left.length ? left : data.topics
      const fact = topics[Math.floor(unit(ctx, `circleTopic:${who}:${h}`) * topics.length)]!
      said.push(fact)
      found.set(who, { id: `fm:${who}:${h}`, platform: platform.id, who, tab: 'circle', at: h * HOUR, fact })
    }
  }
  const day = (s: Seed) => Math.floor(s.at / MINUTES_PER_DAY)
  const count = new Map<number, number>()
  for (const s of old) count.set(day(s), (count.get(day(s)) ?? 0) + 1)
  return [...found.values()]
    .sort((a, b) => a.at - b.at)
    .filter((s) => {
      const n = count.get(day(s)) ?? 0
      if (n >= data.max) return false
      count.set(day(s), n + 1)
      return true
    })
}

// ---- 主角發的 ----

const hoursAfter = (ctx: ModuleContext, key: string) => {
  const after = 12 * unit(ctx, key) ** 2
  return after < 0.2 ? 0 : after
}

export function newMoment(ctx: ModuleContext, text: string, photo: string | undefined, app: boolean): Moment {
  // 正文記的用「輪次＋內容」不用序號（turnId）：再記一次 id 一樣，玩家刪過、留過言的照他的再套一次（restate）
  const id = app ? `mo${ctx.state.nextSeq}` : turnId(ctx, 'mo', text)
  const likes = acquaintances(ctx).flatMap((who) => {
    const affinity = ctx.has('relations') ? (ctx.query<{ affinity: number }>('relations.get', who)?.affinity ?? 0) : 0
    const chance = Math.min(0.8, Math.max(0.1, 0.35 + affinity / 250))
    return unit(ctx, `moment:${id}:${who}`) < chance ? [{ who, after: hoursAfter(ctx, `momentLike:${id}:${who}`) }] : []
  })
  const talk = likes
    .filter((l) => unit(ctx, `momentTalk:${id}:${l.who}`) < 0.35)
    .slice(0, TALK_MAX)
    .map((l) => ({ who: l.who, after: hoursAfter(ctx, `momentTalkAt:${id}:${l.who}`) }))
  return { id, at: ctx.state.time, text, ...(photo ? { photo } : {}), likes, talk, mine: [], turn: ctx.state.turn, ...(app ? { app: true as const } : {}) }
}

export const postMoment = (ctx: ModuleContext, moment: Moment, minutes: number) => void ctx.emit('moment_posted', { moment, circle: circleName(ctx), minutes })

const moments = (state: Parameters<EventReducer>[0]) => slice(state).circle ?? []
const momentIn = (payload: Record<string, unknown>) => payload.moment as Moment

export const circleEvents: Record<string, EventReducer | EventDef> = {
  /** { moment, circle, minutes }：minutes 是從畫面發花的時間（正文裡發的是 0） */
  moment_posted: {
    reduce(state, e) {
      const st = slice(state)
      const m = momentIn(e.payload)
      if (!moments(state).some((x) => x.id === m.id)) st.circle = [...moments(state), structuredClone(m)].slice(-MOMENTS_KEEP)
    },
    summary: (e) => `發了一則${String(e.payload.circle)}：${clipText(momentIn(e.payload).text || '（照片）', 40)}`,
    icon: 'edit',
    undo: (ctx, e) => void ctx.emit('moment_removed', { id: momentIn(e.payload).id }),
    canUndo: (ctx, e) => {
      const m = ctx.slice<FeedState>(FEED_ID)?.circle?.find((x) => x.id === momentIn(e.payload).id)
      return !!m && !m.mine.length
    },
  },
  moment_removed: {
    reduce: (state, e) => void (slice(state).circle = moments(state).filter((m) => m.id !== e.payload.id)),
    hidden: true,
  },
  /** { id, comment: { text, at } } */
  moment_commented: {
    reduce(state, e) {
      moments(state).find((m) => m.id === e.payload.id)?.mine.push(structuredClone(e.payload.comment as Moment['mine'][number]))
    },
    hidden: true,
  },
  /** { id, texts: { who, text }[] }：別人的留言寫好了（寫過的不蓋） */
  moment_talked: {
    reduce(state, e) {
      const m = moments(state).find((x) => x.id === e.payload.id)
      for (const t of e.payload.texts as { who: string; text: string }[]) {
        const slot = m?.talk.find((x) => x.who === t.who)
        if (slot && slot.text === undefined) slot.text = t.text
      }
    },
    hidden: true,
  },
}

export const circleCommands: CommandHandler[] = [
  {
    type: 'post_circle',
    tier: 1,
    label: '發表',
    description: '發一則認識的人看得到的動態',
    sources: ['ui'],
    app: true,
    unlisted: true,
    params: { text: '文字', photo: '相簿的照片或影片 id' },
    validate(ctx, cmd) {
      if (!circlePlatform(ctx)) return reject('沒有這個功能')
      const photo = str(cmd.params.photo, 80)
      if (photo && !ctx.query('photos.get', photo)) return reject('相簿裡沒有這一張')
      return photo || str(cmd.params.text, MOMENT_TEXT_MAX) ? OK : reject('要寫點什麼，或選一張照片')
    },
    resolve(ctx, cmd) {
      postMoment(ctx, newMoment(ctx, str(cmd.params.text, MOMENT_TEXT_MAX), str(cmd.params.photo, 80) || undefined, true), POST_MINUTES)
    },
  },
  {
    type: 'delete_moment',
    tier: 1,
    label: '刪除',
    description: '玩家刪掉主角發過的一則',
    sources: ['ui'],
    instant: true,
    unlisted: true,
    params: { id: '哪一則' },
    validate: (ctx, cmd) => (momentOf(ctx, cmd.params.id) ? OK : reject('沒有這一則')),
    resolve: (ctx, cmd) => void ctx.emit('moment_removed', { id: String(cmd.params.id) }),
  },
  {
    type: 'talk_written',
    tier: 1,
    label: '存留言',
    description: '存下寫好的留言',
    sources: ['ui'],
    instant: true,
    unlisted: true,
    params: { id: '哪一則', items: '寫好的' },
    validate: (ctx, cmd) => (momentOf(ctx, cmd.params.id) ? OK : reject('沒有這一則')),
    resolve(ctx, cmd) {
      const items = (Array.isArray(cmd.params.items) ? cmd.params.items : []) as { who?: unknown; text?: unknown }[]
      const texts = items.map((x) => ({ who: str(x?.who, 80), text: str(x?.text, COMMENT_MAX) })).filter((x) => x.who && x.text)
      if (texts.length) ctx.emit('moment_talked', { id: cmd.params.id, texts })
    },
  },
]

// ---- 給正文與萃取 ----

const momentLine = (ctx: ModuleContext, m: Moment) => {
  const shot = m.photo ? ctx.query<{ text: string }>('photos.get', m.photo) : undefined
  return `${shortTime(ctx, m.at)}「${clipText(m.text, 60)}」${shot ? `（圖：${shot.text}）` : ''}`
}

/** 「主角在〈名稱〉發過，認識的人看得到」；沒有時 null */
function sentence(ctx: ModuleContext, list: Moment[]): string | null {
  const name = circleName(ctx)
  return name && list.length ? `主角在${name}發過，認識的人看得到（提不提由他）：${list.slice(-RECENT_MAX).map((m) => momentLine(ctx, m)).join('；')}` : null
}

export const recentSentence = (ctx: ModuleContext) => sentence(ctx, momentsOf(ctx).filter((m) => ctx.state.time - m.at <= RECENT_DAYS * MINUTES_PER_DAY))

/** 上一段正文之後從畫面發的（正文還不知道） */
const unseen = (ctx: ModuleContext, m: Moment) => !!m.app && m.turn === ctx.state.turn - 1

export const justFragment: PromptFragment = {
  id: 'feed.just',
  title: '剛發的動態',
  tasks: ['narration'],
  placement: 'state',
  order: 75,
  render: (ctx) => sentence(ctx, momentsOf(ctx).filter((m) => unseen(ctx, m))),
}

/** 三天內發的：認識的人在場或正在傳訊息時想起來 */
export const circleMemory: MemoryHook = {
  id: 'feed.moments',
  collect(ctx, q) {
    const known = new Set(acquaintances(ctx))
    const here = q.present.filter((id) => known.has(id))
    const list = momentsOf(ctx)
      .filter((m) => ctx.state.time - m.at <= RECENT_DAYS * MINUTES_PER_DAY && !unseen(ctx, m))
      .slice(-RECENT_MAX)
    const text = here.length ? sentence(ctx, list) : null
    return text ? [{ id: `${FEED_ID}:${list.map((m) => m.id).join('+')}`, kind: 'moment', text, importance: 3, time: list.at(-1)!.at, entities: here }] : []
  },
}

// ---- 打開才寫 ----

const idsOf = (params: Record<string, unknown>) => (Array.isArray(params.ids) ? params.ids.map(String) : [])
const circleRows = (ctx: ModuleContext, params: Record<string, unknown>): Seed[] => idsOf(params).flatMap((id) => seedOf(ctx, id) ?? []).filter((s) => s.tab === 'circle')

/** 這個人以前寫好過動態 */
const postedBefore = (ctx: ModuleContext, who: string, skip: string[]) =>
  stateOf(ctx).seeds.some((s) => s.tab === 'circle' && s.who === who && s.text !== undefined && !skip.includes(s.id))

const feedCircle: CrowdDef = {
  id: 'feed.circle',
  save: 'seeds_written',
  build(ctx, params) {
    const name = circleName(ctx)
    const rows = circleRows(ctx, params)
    if (!name || rows.every((s) => s.text !== undefined)) return null
    const ids = rows.map((s) => s.id)
    const or = (t: string, blank = '不清楚') => cell(t) || blank
    // 發過的人不給「最近的事」與上次發的：給了就照抄那一句（AI-19；單子與規則兩句是試過的原文）
    const lines = rows.map((s, i) => {
      const who = [or(describe(ctx, s.who)), or(attitudeOf(ctx, s.who)), ...(postedBefore(ctx, s.who, ids) ? [] : [or(notesOf(ctx, s.who).join('；'))])]
      return [i + 1, personName(ctx, s.who), or(s.fact), who.join('；')].join('｜')
    })
    const scenes = ctx.query<{ id: string; name: string }[]>('photos.scenes') ?? []
    return {
      task: [
        `替「${name}」寫 ${rows.length} 則動態，照下面的單子，一則一行：{"n":1,"text":"內容","pic":"cafe","picText":"圖上是什麼，二十字以內"}`,
        '這裡只有互相認識的人看得到。每一則都是單子上那個人自己打的，用「我」的角度，口氣像他這個人，三十字以內居多。',
        '單子（編號｜誰｜這一則要寫的題目｜他是什麼樣的人、最近的事，只用來抓口氣）：',
        ...lines,
        '一個人剛好一則，第幾列就寫第幾則：n 是那個人的編號。每一則一定要寫那一列的題目；最近的事只有和題目有關時才提。',
        '只寫從資料推得出來的日常小事；不編換工作、分手、生病、搬家這類大事。他自己不會公開講的事（祕密、和主角私下的事、別人的隱私）不寫。沒有資料的欄位寫著「不清楚」，就寫很普通的一句。',
        `不提到主角，除非「最近的事」裡兩個人是一起的。沒有圖就省略 pic、picText。圖上拍得到發文的人自己時多寫 "me":true。${scenes.length ? `pic 從這些選：${scenes.map((x) => `${x.id}（${x.name}）`).join('、')}。` : ''}`,
      ].join('\n'),
      context: '',
      max: rows.length,
    }
  },
  parse(ctx, raw, params) {
    const x = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const row = circleRows(ctx, params)[Number(x.n) - 1]
    const text = cutText(x.text)
    if (!row || !text) return null
    const scenes = ctx.query<{ id: string }[]>('photos.scenes') ?? []
    const pic = scenes.some((s) => s.id === x.pic) ? String(x.pic) : x.pic ? 'other' : ''
    const item: PageItem = { id: row.id, fact: row.fact, text, tags: [], pic, picText: str(x.picText, PIC_TEXT_MAX), ...(x.me === true ? { me: true as const } : {}), mood: 0 }
    return item
  },
  card(ctx, item) {
    const x = item as PageItem
    const seed = seedOf(ctx, x.id)
    return seed ? personCard(ctx, { ...seed, text: x.text, pic: x.pic, picText: x.picText, ...(x.me ? { me: x.me } : {}) }) : null
  },
}

const talkWho = (ctx: ModuleContext, params: Record<string, unknown>) => {
  const m = momentOf(ctx, params.id)
  const who = (Array.isArray(params.who) ? params.who.map(String) : []).filter((id) => m?.talk.some((t) => t.who === id))
  return { m, who }
}

const circleTalk: CrowdDef = {
  id: 'feed.circleTalk',
  save: 'talk_written',
  build(ctx, params) {
    const { m, who } = talkWho(ctx, params)
    const name = circleName(ctx)
    if (!m || !name || !who.some((id) => m.talk.find((t) => t.who === id)!.text === undefined)) return null
    const shot = m.photo ? ctx.query<{ text: string }>('photos.get', m.photo) : undefined
    const lines = who.map((id, i) => {
      const notes = notesOf(ctx, id)
      const self = [describe(ctx, id), ...(notes.length ? [`最近：${notes.join('；')}`] : [])].filter(Boolean).join('；')
      return [i + 1, personName(ctx, id), cell(self) || '不清楚', cell(attitudeOf(ctx, id)) || '不清楚'].join('｜')
    })
    return {
      task: [
        `主角：${ctx.state.protagonist.name}${ctx.state.protagonist.pronouns ? `（稱呼「${ctx.state.protagonist.pronouns}」）` : ''}。主角在「${name}」發了一則：${m.text || '（沒有寫字）'}${shot ? `（圖：${shot.text}）` : ''}`,
        '下面這些人會留言，一個人剛好一則、一行：{"n":1,"text":"留言"}，n 是那個人的編號，一個人的話不要拆成兩則。',
        ...lines,
        '像認識的人之間的留言，十五字以內居多；口氣照他和主角的關係。只能提他知道的事：他那一列沒寫的，就當作他不知道；不替主角回覆。',
      ].join('\n'),
      context: '',
      max: who.length,
    }
  },
  parse(ctx, raw, params) {
    const x = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const who = talkWho(ctx, params).who[Number(x.n) - 1]
    const text = str(x.text, COMMENT_MAX)
    return who && text ? { id: who, who, text } : null
  },
  card(ctx, item, params) {
    const { who, text } = item as { who: string; text: string }
    return { id: `${String(params.id)}:${who}`, who: personName(ctx, who), text }
  },
}

export const circleCrowds: CrowdDef[] = [feedCircle, circleTalk]

// ---- 畫面 ----

const likeButton = (s: Seed): AppButton => ({ label: s.liked ? '已讚' : '讚', run: 'app', command: 'like_post', params: { id: s.id } })

function personCard(ctx: ModuleContext, s: Seed): AppCard {
  const d = drawOf(ctx, s, s.who)
  return {
    id: s.id,
    who: { name: personName(ctx, s.who) },
    at: ago(ctx, s.at),
    text: s.text ?? '',
    ...(s.pic ? { pic: { scene: s.pic, text: s.picText ?? '', ...(d ? { draw: d } : {}) } } : {}),
    ...(s.liked ? { liked: true as const } : {}),
    open: { page: 'read', id: s.id },
    buttons: [likeButton(s)],
  }
}

const elapsed = (ctx: ModuleContext, m: Moment, after: number) => ctx.state.time - m.at >= after * HOUR

function momentCard(ctx: ModuleContext, m: Moment): AppCard {
  const pic = m.photo ? ctx.query<AppCard['pic']>('photos.pic', m.photo) : undefined
  return {
    id: m.id,
    who: { name: ctx.state.protagonist.name },
    at: ago(ctx, m.at),
    text: m.text,
    ...(pic ? { pic } : {}),
    counts: { like: m.likes.filter((l) => elapsed(ctx, m, l.after)).length, comment: m.talk.filter((t) => elapsed(ctx, m, t.after)).length + m.mine.length },
    open: { page: 'read', id: m.id },
  }
}

const replyButton = (id: string): AppButton => ({ label: '留言', run: 'app', command: 'comment_post', params: { id }, ask: { param: 'text', label: '留言' } })

function listPage(ctx: ModuleContext, name: string): PageValue {
  const seeds = stateOf(ctx).seeds.filter((s) => s.tab === 'circle' && active(ctx, s.who))
  const cards = [
    ...seeds.filter((s) => s.text !== undefined).map((s) => ({ at: s.at, card: personCard(ctx, s) })),
    ...momentsOf(ctx).map((m) => ({ at: m.at, card: momentCard(ctx, m) })),
  ]
    .reverse()
    .sort((a, b) => b.at - a.at)
    .map((x) => x.card)
  const unwritten = seeds
    .filter((s) => s.text === undefined)
    .sort((a, b) => b.at - a.at)
    .slice(0, BATCH_MAX)
    .map((s) => s.id)
  const block: AppBlock =
    cards.length || unwritten.length
      ? { kind: 'cards', layout: 'list', cards, ...(unwritten.length ? { more: { crowd: 'feed.circle', params: { tab: 'circle', ids: unwritten } } } : {}) }
      : { kind: 'text', text: '還沒有動態' }
  return { title: name, blocks: [block], bar: [{ label: '發一則', run: 'go', to: { page: 'circlePost' } }] }
}

function formPage(ctx: ModuleContext, id?: string): PageValue {
  const photo = ctx.query<Extract<AppBlock, { kind: 'form' }>['fields'][number] | null>('platform.photoField', id)
  return {
    title: '發一則',
    back: { page: 'circle' },
    blocks: [
      {
        kind: 'form',
        id: 'circle',
        fields: [...(photo ? [photo] : []), { kind: 'text', key: 'text', label: '文字', long: true, placeholder: '寫點什麼' }],
        submit: { label: '發表', run: 'app', command: 'post_circle', params: {}, tone: 'primary' },
      },
    ],
  }
}

function seedPage(ctx: ModuleContext, name: string, s: Seed): PageValue {
  const comments: AppComment[] = (s.comments ?? []).map((c, i) => ({ id: `c${i}`, who: c.who, text: c.text, ...(c.me ? { me: true as const } : {}) }))
  return {
    title: name,
    back: { page: 'circle' },
    blocks: [{ kind: 'post', card: personCard(ctx, s), comments, ...(s.comments?.at(-1)?.me ? { more: { crowd: 'feed.reply', params: { id: s.id, n: comments.length } } } : {}), reply: replyButton(s.id) }],
  }
}

function momentPage(ctx: ModuleContext, name: string, m: Moment): PageValue {
  const comments: (AppComment & { at: number })[] = [
    ...m.talk.filter((t) => t.text !== undefined && elapsed(ctx, m, t.after)).map((t) => ({ id: `t:${t.who}`, who: personName(ctx, t.who), text: t.text!, at: m.at + t.after * HOUR })),
    ...m.mine.map((c, i) => ({ id: `m${i}`, who: ctx.state.protagonist.name, text: c.text, me: true as const, at: c.at })),
  ].sort((a, b) => a.at - b.at)
  const due = m.talk.filter((t) => elapsed(ctx, m, t.after))
  const likers = m.likes.filter((l) => elapsed(ctx, m, l.after) && active(ctx, l.who)).map((l) => personName(ctx, l.who))
  const card: AppCard = { ...momentCard(ctx, m), buttons: [{ label: '刪除', run: 'edit', command: 'delete_moment', params: { id: m.id }, tone: 'danger' }] }
  delete card.open
  return {
    title: name,
    back: { page: 'circle' },
    blocks: [
      {
        kind: 'post',
        card,
        comments: comments.map(({ at: _at, ...c }) => c),
        ...(due.some((t) => t.text === undefined) ? { more: { crowd: 'feed.circleTalk', params: { id: m.id, who: due.filter((t) => t.text === undefined).map((t) => t.who) } } } : {}),
        reply: replyButton(m.id),
      },
      ...(likers.length ? [{ kind: 'text' as const, text: `${likers.join('、')}按了讚` }] : []),
    ],
  }
}

export function circlePage(ctx: ModuleContext, page: string, id?: string): PageValue | null {
  const name = circleName(ctx)
  if (!name) return null
  if (page === 'circle') return listPage(ctx, name)
  if (page === 'circlePost') return formPage(ctx, id)
  if (page !== 'read') return null
  const m = momentOf(ctx, id)
  if (m) return momentPage(ctx, name, m)
  const s = seedOf(ctx, id)
  return s && s.tab === 'circle' && s.text !== undefined ? seedPage(ctx, name, s) : null
}

/** 相簿的「發到〈朋友圈〉」：頁在訊息 App 裡 */
export function circlePhotoActions(ctx: ModuleContext, arg: unknown): AppButton[] {
  const name = circleName(ctx)
  const id = (arg as { id?: string } | undefined)?.id
  return name && ctx.has('phone') ? [{ label: `發到${name}`, run: 'go', to: { app: 'phone.messages', page: 'circlePost', ...(id ? { id } : {}) } }] : []
}

export const circlePhotos = (ctx: ModuleContext): string[] => momentsOf(ctx).flatMap((m) => m.photo ?? [])
