// 收費群（10 章 §2；ADR 0059；dev/work/M9-groups.md）。
//
// - 群就是帳務的那一筆固定收入（一人一份、where 對到有收費群功能的平台；logic.ts 的 groupsOf），
//   名稱、人數、價錢、下次入帳都讀 economy.incomes。這裡只存傳過什麼，不送收支指令、不改人數。
// - 傳過就算那一期有在經營（貢獻點 incomeCare）；照片與影片另外慢慢多幾個人。
// - 畫面：群、一個群、傳照片三頁；平台住在訊息 App 裡時，群是對話列表的一列。
// - 沒有任何群時什麼都不送、不存、不畫。

import {
  calendarDate,
  clipText,
  formatDay,
  formatWorldTime,
  hasWord,
  MINUTES_PER_DAY,
  nameKey,
  type AppAt,
  type AppBlock,
  type AppButton,
  type AppCard,
  type AppRow,
  type ChatRound,
  type CommandHandler,
  type CrowdDef,
  type EventDef,
  type EventReducer,
  type GameEvent,
  type GameState,
  type ExtractionGroupId,
  type ModuleContext,
  type PromptFragment,
  type ValidationResult,
} from '../../../kernel'
import { app, gradeOf, instant, str, turnId } from './commands'
import { dataOf } from './data'
import { patch, slice } from './events'
import { accountsOn, ago, crossed, groupsOf, isStopped, messagesPlatform, money, patchFor, perHeadIncomes, platformOf, stateOf, type Group, type PerHead, type Platform } from './logic'
import { APP_ID, lines, photoField } from './present'
import { COMMENT_MAX, PLATFORM_ID, POST_TEXT_MAX, WHO_MAX, type PageValue, type PlatformState, type Reply, type Sent, type StandingPatch } from './types'

/** 一個群留幾則 */
const SENT_MAX = 30
/** 傳一次花的時間（畫面上傳的；正文寫的時間由那一輪過） */
const SEND_MINUTES = 5
/** 群裡一次最多幾則回覆、素材裡帶幾個常說話的人 */
const REPLIES_MAX = 6
const REGULAR_NAMES = 6
/** 這一輪提到這些字（或收入的名稱）才把記法送給萃取 */
const MENTION_WORDS = ['群', '頻道', '傳', '發', '上傳', '會員', '訂閱']
const EVERY = { day: '每天', week: '每週', month: '每月' }

const OK: ValidationResult = { ok: true }
const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })

const sentOf = (ctx: ModuleContext, income: string): Sent[] => stateOf(ctx).sent?.[income] ?? []
const everySent = (ctx: ModuleContext) => Object.entries(stateOf(ctx).sent ?? {}).flatMap(([income, list]) => list.map((sent) => ({ income, sent })))
const findSent = (ctx: ModuleContext, id: unknown) => everySent(ctx).find((x) => x.sent.id === id)

interface Shot {
  text: string
  level: number
  clip?: number
}
const shotOf = (ctx: ModuleContext, id: unknown) => (typeof id === 'string' && id ? ctx.query<Shot>('photos.get', id) : undefined)

/** 「照片」「影片」「」（只有字） */
function mediaName(ctx: ModuleContext, s: Sent): '照片' | '影片' | '' {
  if (s.photo) return shotOf(ctx, s.photo)?.clip ? '影片' : '照片'
  return s.media === 'video' ? '影片' : s.media === 'photo' ? '照片' : ''
}

/** 「影片（15 秒），在窗邊轉圈」「一段話，「晚安」」 */
function described(ctx: ModuleContext, s: Sent): string {
  const kind = mediaName(ctx, s)
  if (!kind) return `一段話，「${clipText(s.text, 60)}」`
  const shot = shotOf(ctx, s.photo)
  const text = (shot?.text ?? s.text).replace(/。+$/, '')
  return `${kind}${shot?.clip ? `（${shot.clip} 秒）` : ''}${text ? `，${text}` : ''}`
}

// ---- 傳 ----

/** 這個平台上拿來記警告的帳號：沒停用的優先 */
function accountFor(ctx: ModuleContext, g: PerHead) {
  const list = g.platform ? accountsOn(ctx, g.platform.id) : []
  return list.find((a) => !isStopped(ctx, a)) ?? list[0]
}

function blocked(ctx: ModuleContext, g: PerHead): string | undefined {
  const a = accountFor(ctx, g)
  return a && isStopped(ctx, a) ? `${g.platform!.name}的帳號停用中，現在傳不了` : undefined
}

/** 已經不存在的收入的紀錄（下一次傳的時候清掉）。畫面上傳的事件會套到每個分支，只清玩家自己刪掉的那幾筆 */
function stale(ctx: ModuleContext, byApp: boolean): string[] {
  const alive = new Set((ctx.query<{ id: string }[]>('economy.incomes') ?? []).map((i) => i.id))
  const keys = Object.keys(stateOf(ctx).sent ?? {}).filter((k) => !alive.has(k))
  if (!byApp || !keys.length) return keys
  const deleted = new Set(ctx.state.events.flatMap((e) => (e.manual && e.type === 'income_deleted' ? [String(e.payload.id)] : [])))
  return keys.filter((k) => deleted.has(k))
}

function send(ctx: ModuleContext, g: PerHead, d: { text: string; photo?: string; media?: 'photo' | 'video' }, byApp: boolean): void {
  const sent: Sent = {
    // 正文記的用「輪次＋內容」（同 turnId 的理由）
    id: byApp ? `gs${ctx.state.nextSeq}` : turnId(ctx, 'gs', `${g.id}/${d.text}/${d.photo ?? d.media ?? ''}`),
    at: ctx.state.time,
    turn: ctx.state.turn,
    text: d.text,
    ...(d.photo ? { photo: d.photo } : d.media ? { media: d.media } : {}),
    level: d.photo ? gradeOf(shotOf(ctx, d.photo)?.level) : 1,
    replies: [],
    ...(byApp ? { app: true as const } : {}),
  }
  const a = accountFor(ctx, g)
  // 沒看過效果的發文：過了封禁線也只記一次警告
  const c = a && crossed(ctx, a, sent.level, { when: 'post', previewed: false })
  const drop = stale(ctx, byApp)
  ctx.emit('group_sent', {
    income: g.id,
    name: g.name,
    sent,
    minutes: byApp ? SEND_MINUTES : 0,
    ...(drop.length ? { drop } : {}),
    ...(a && c && (c.warn || c.stop) ? { account: a.id, before: standingIn(a), standing: patchFor(ctx, a, c, '傳到群裡的尺度'), note: c.text } : {}),
  })
}

/** id，其次名稱（一樣的、或只有一筆名稱互相包含的；和帳務找固定收入同一種比法） */
function findGroup(ctx: ModuleContext, ref: unknown): PerHead | undefined {
  const t = str(ref, 80)
  if (!t) return undefined
  const list = perHeadIncomes(ctx)
  const exact = list.find((i) => i.id === t) ?? list.find((i) => i.name === t)
  if (exact) return exact
  const loose = list.filter((i) => i.name.includes(t) || t.includes(i.name))
  return loose.length === 1 ? loose[0] : undefined
}

const mediaArg = (v: unknown): 'photo' | 'video' | undefined => (v === 'photo' || v === 'video' ? v : undefined)

/** 這一輪新進相簿、同一種的最後一張 */
function justTaken(ctx: ModuleContext, media: 'photo' | 'video'): string | undefined {
  return ctx.state.events
    .flatMap((e) => (e.type === 'photo_taken' && e.turn === ctx.state.turn && !e.manual ? [e.payload.photo as { id: string; clip?: number }] : []))
    .filter((p) => !!p.clip === (media === 'video') && shotOf(ctx, p.id))
    .at(-1)?.id
}

export const groupCommands: CommandHandler[] = [
  app({
    type: 'send_to_group',
    label: '傳到群裡',
    description: '把照片、影片或一句話傳進收費群',
    params: { group: '固定收入 id', text: '一句話', photo: '相簿的照片或影片 id' },
    validate(ctx, cmd) {
      const g = perHeadIncomes(ctx).find((x) => x.id === cmd.params.group)
      if (!g) return reject('沒有這個群，可能已經結束了')
      const photo = str(cmd.params.photo, 80)
      if (photo && !shotOf(ctx, photo)) return reject('相簿裡沒有這一張')
      if (!photo && !str(cmd.params.text, POST_TEXT_MAX)) return reject('要寫點什麼，或選一張照片')
      const why = blocked(ctx, g)
      return why ? reject(why) : OK
    },
    resolve(ctx, cmd) {
      const g = perHeadIncomes(ctx).find((x) => x.id === cmd.params.group)!
      const photo = str(cmd.params.photo, 80) || undefined
      send(ctx, g, { text: str(cmd.params.text, POST_TEXT_MAX), ...(photo ? { photo } : {}) }, true)
    },
  }),
  {
    type: 'sent_to_group',
    tier: 1,
    label: '傳到群裡',
    description: '照正文記下主角傳進收費群的東西',
    sources: ['extraction'],
    // 用法由片段 platform.groups.extraction 說明
    unlisted: true,
    params: { group: '固定收入 id 或名稱', text: '傳了什麼，一句話', media: 'photo 或 video', photo: '相簿的照片或影片 id' },
    validate(ctx, cmd) {
      const g = findGroup(ctx, cmd.params.group)
      if (!g) return reject('沒有這個群')
      const p = cmd.params
      if (!str(p.text, POST_TEXT_MAX) && !mediaArg(p.media) && !shotOf(ctx, p.photo)) return reject('沒有寫傳了什麼')
      const why = blocked(ctx, g)
      return why ? reject(why) : OK
    },
    resolve(ctx, cmd) {
      const g = findGroup(ctx, cmd.params.group)!
      const text = str(cmd.params.text, POST_TEXT_MAX)
      // 這一輪記出來、玩家刪掉的不再記
      const { turn, events } = ctx.state
      if (events.some((e) => e.manual && e.type === 'sent_deleted' && !e.payload.app && e.payload.turn === turn && e.payload.income === g.id && e.payload.text === text)) return
      const media = mediaArg(cmd.params.media)
      const given = str(cmd.params.photo, 80)
      const photo = shotOf(ctx, given) ? given : media && justTaken(ctx, media)
      send(ctx, g, { text, ...(photo ? { photo } : media ? { media } : {}) }, false)
    },
  },
  app({
    type: 'group_replies',
    label: '群裡的回覆',
    description: '存回群裡的回覆',
    params: { sent: '哪一則', items: '回覆' },
    validate: (ctx, cmd) => (findSent(ctx, cmd.params.sent) && Array.isArray(cmd.params.items) ? OK : reject('沒有這一則')),
    resolve(ctx, cmd) {
      const { income, sent } = findSent(ctx, cmd.params.sent)!
      if (sent.replies.length) return
      const replies = (cmd.params.items as { who?: unknown; text?: unknown }[]).flatMap((x): Reply[] => {
        const who = str(x?.who, WHO_MAX)
        const text = str(x?.text, COMMENT_MAX)
        return who && text ? [{ who, text }] : []
      })
      if (replies.length) ctx.emit('group_replied', { income, sent: sent.id, turn: sent.turn, text: sent.text, replies })
    },
  }),
  instant({
    type: 'delete_sent',
    label: '刪掉',
    description: '刪掉傳到群裡的一則',
    params: { sent: '哪一則' },
    validate: (ctx, cmd) => (findSent(ctx, cmd.params.sent) ? OK : reject('沒有這一則')),
    resolve(ctx, cmd) {
      const { income, sent } = findSent(ctx, cmd.params.sent)!
      const name = perHeadIncomes(ctx).find((x) => x.id === income)?.name ?? '群'
      ctx.emit('sent_deleted', { income, name, sent: sent.id, turn: sent.turn, text: sent.text, ...(sent.app ? { app: true } : {}) })
    },
  }),
]

// ---- 事件 ----

/** 帳號現在的警告與停用 */
const standingIn = (a: StandingPatch): StandingPatch => structuredClone({ warns: a.warns, limitedUntil: a.limitedUntil, stopped: a.stopped, lastStop: a.lastStop })

function remove(state: GameState, income: string, id: string) {
  const st = slice(state)
  const list = st.sent?.[income]
  if (list) st.sent![income] = list.filter((x) => x.id !== id)
}

const sentIn = (e: GameEvent) => e.payload.sent as Sent

export const groupEvents: Record<string, EventReducer | EventDef> = {
  /** { income, name, sent, minutes, drop?, account?, standing?, note? }：傳了一則。minutes 是畫面上傳花的時間 */
  group_sent: {
    reduce(state, e) {
      const st = slice(state)
      const all = (st.sent ??= {})
      for (const k of (e.payload.drop as string[] | undefined) ?? []) delete all[k]
      const income = String(e.payload.income)
      const list = all[income] ?? []
      const sent = sentIn(e)
      if (!list.some((x) => x.id === sent.id)) {
        // 照時間排：重生成之後 App 裡傳的重套在後面，順序不變
        let at = list.length
        while (at > 0 && list[at - 1]!.at > sent.at) at--
        list.splice(at, 0, structuredClone(sent))
      }
      all[income] = list.slice(-SENT_MAX)
      const a = st.accounts.find((x) => x.id === e.payload.account)
      if (a && e.payload.standing) patch(a, e.payload.standing as StandingPatch)
    },
    summary(e, ctx) {
      const note = e.payload.note ? `（${String(e.payload.note)}）` : ''
      return `傳到「${String(e.payload.name)}」：${described(ctx, sentIn(e))}${note}`
    },
    icon: 'image',
    undo: (ctx, e) => {
      const { income, account, before, standing } = e.payload
      ctx.emit('sent_removed', { income, sent: sentIn(e).id, ...(before ? { account, before, standing } : {}) })
    },
    canUndo: (ctx, e) => !!ctx.slice<PlatformState>(PLATFORM_ID)?.sent?.[String(e.payload.income)]?.some((x) => x.id === sentIn(e).id),
  },
  /** { income, sent: id, account?, before?, standing? }：撤銷 group_sent；那一則記的警告一起退回 */
  sent_removed: {
    reduce(state, e) {
      remove(state, String(e.payload.income), String(e.payload.sent))
      const a = slice(state).accounts.find((x) => x.id === e.payload.account)
      const { before, standing } = e.payload as { before?: StandingPatch; standing?: StandingPatch }
      // 之後帳號又被記過別的就不動
      if (!a || !before || JSON.stringify(standingIn(a)) !== JSON.stringify(standingIn({ ...before, ...standing! }))) return
      delete a.limitedUntil
      delete a.stopped
      delete a.lastStop
      Object.assign(a, structuredClone(before))
    },
    hidden: true,
  },
  /** { income, name, sent: id, turn, text, app? }：玩家刪掉一則 */
  sent_deleted: {
    reduce: (state, e) => remove(state, String(e.payload.income), String(e.payload.sent)),
    summary: (e) => `刪掉了傳到「${String(e.payload.name)}」的一則`,
    icon: 'trash',
  },
  /** { income, sent: id, turn, text, replies }：群裡的回覆；寫過就不再變 */
  group_replied: {
    reduce(state, e) {
      const sent = slice(state).sent?.[String(e.payload.income)]?.find((x) => x.id === e.payload.sent)
      if (sent && !sent.replies.length) sent.replies = structuredClone(e.payload.replies as Reply[])
    },
    hidden: true,
  },
}

// ---- 給帳務：有沒有在經營 ----

/** 貢獻點 incomeCare（{ id, from, to }）：這一期傳過才回答 */
export function groupCare(ctx: ModuleContext, arg: unknown) {
  const { id, from, to } = arg as { id: string; from: number; to: number }
  const inside = sentOf(ctx, id).filter((s) => s.at >= from && s.at < to)
  if (!inside.length) return null
  const at = inside.at(-1)!.at
  const groups = perHeadIncomes(ctx)
  const g = groups.find((x) => x.id === id)
  if (!g) return { at }
  const { perDay, keep, price } = dataOf(ctx.world).groups
  const fans = stateOf(ctx).accounts.reduce((n, a) => (isStopped(ctx, a) ? n : n + a.fans), 0)
  const monthly = g.every === 'week' ? (g.price * 30) / 7 : g.every === 'day' ? g.price * 30 : g.price
  // 越滿越慢：上限是 √粉絲分給各個群，單價高的照比例少
  const cap = (Math.sqrt(fans) / Math.max(1, groups.filter((x) => x.platform).length)) * (monthly > price ? price / monthly : 1)
  const shots = inside.filter((s) => s.photo || s.media).length
  const days = Math.min(Math.round((to - from) / MINUTES_PER_DAY), keep * shots)
  return { at, more: Math.floor(Math.max(0, cap - g.count) * perDay * days) }
}

// ---- 畫面 ----

const dateText = (ctx: ModuleContext, t: number) => {
  const d = calendarDate(ctx.world.calendar, t)
  return d.day === undefined ? formatDay(ctx.world.calendar, t) : `${d.monthName ?? `${d.month} 月`} ${d.day} 日`
}
const shortDate = (ctx: ModuleContext, t: number) => {
  const d = calendarDate(ctx.world.calendar, t)
  return d.day === undefined ? formatDay(ctx.world.calendar, t) : `${d.month}/${d.day}`
}
const terms = (ctx: ModuleContext, g: Group) => `${g.count} 人・${EVERY[g.every]} ${money(ctx, g.price)}`

/** 群在哪個 App：住在訊息裡的平台是訊息 App */
const appOf = (p: Platform) => (p.in ? { app: 'phone.messages' } : { app: APP_ID(p.id), key: p.id })
const listPage = (p: Platform): AppAt => (p.in ? {} : { key: p.id, page: 'groups' })
const groupAt = (p: Platform, id: string): AppAt => (p.in ? { page: 'group', id } : { key: p.id, page: 'group', id })

interface Page extends PageValue {
  id?: string
}

function groupsPage(ctx: ModuleContext, p: Platform): Page {
  const list = groupsOf(ctx, p.id)
  if (!list.length)
    return { title: '群', blocks: [{ kind: 'text', text: '還沒有群' }], bar: [{ label: '開一個收費群', run: 'say', text: `在${p.name}開一個收費群，`, tone: 'primary' }] }
  const rows = list.map(
    (g): AppRow => ({
      id: g.id,
      title: g.name,
      text: terms(ctx, g),
      ...(g.next ? { side: `${shortDate(ctx, g.next.at)} 入帳 ${money(ctx, g.next.amount)}` } : {}),
      open: { page: 'group', id: g.id },
    }),
  )
  return { title: '群', blocks: [{ kind: 'rows', rows }] }
}

function roundOf(ctx: ModuleContext, s: Sent): ChatRound {
  const gone = !!s.photo && !shotOf(ctx, s.photo)
  const pic = s.photo
    ? gone
      ? { scene: 'text', text: '（相簿裡已經沒有這一張）' }
      : ctx.query<AppCard['pic']>('photos.pic', s.photo)
    : s.media
      ? { scene: 'text', text: clipText(s.text || (s.media === 'video' ? '影片' : '照片'), 30) }
      : undefined
  return {
    at: formatWorldTime(ctx.world.calendar, s.at),
    ...(s.text && !s.media ? { me: s.text } : {}),
    ...(pic ? { pic } : {}),
    lines: s.replies.map((r) => ({ who: 'them' as const, name: r.who, text: r.text })),
    buttons: [{ label: '刪', run: 'edit', command: 'delete_sent', params: { sent: s.id }, tone: 'danger' }],
  }
}

function groupPage(ctx: ModuleContext, p: Platform, id?: string): Page | null {
  const g = groupsOf(ctx, p.id).find((x) => x.id === id)
  if (!g) return null
  const list = sentOf(ctx, g.id)
  const period = list.filter((s) => s.at >= g.from && s.at <= ctx.state.time).length
  const why = blocked(ctx, g)
  const off = why ? { disabled: why } : {}
  const last = list.at(-1)
  const profile: AppBlock = {
    kind: 'profile',
    name: g.name,
    ...(g.note ? { text: g.note } : {}),
    counts: [
      { label: '人數', value: String(g.count) },
      { label: '這一期傳過', value: `${period} 則` },
      ...(g.next ? [{ label: '下次入帳', value: dateText(ctx, g.next.at) }] : []),
    ],
  }
  const care: AppBlock = period
    ? { kind: 'text', text: '這一期已經有在經營' }
    : { kind: 'text', tone: 'warn', text: `這一期還沒傳東西，${g.next ? `${dateText(ctx, g.next.at)}結算時` : '結算時'}會少掉一些人` }
  const chat: AppBlock = {
    kind: 'chat',
    with: g.id,
    rounds: list.map((s) => roundOf(ctx, s)),
    send: { label: '傳', run: 'app', command: 'send_to_group', params: { group: g.id }, param: 'text', placeholder: `傳給 ${g.count} 個人`, ...off },
    ...(ctx.has('photos') ? { attach: { label: '照片或影片', run: 'go' as const, to: { ...appOf(g.platform), page: 'groupSend', id: g.id }, ...off } } : {}),
    ...(last && !last.replies.length ? { more: { crowd: 'platform.group', params: { sent: last.id } } } : {}),
    ...(why ? { note: why } : {}),
  }
  return { title: g.name, id: g.id, back: listPage(p), blocks: [profile, care, chat] }
}

/** id 是「固定收入 id」或「固定收入 id+照片 id」（從相簿來的，那一張先選好） */
function sendPage(ctx: ModuleContext, p: Platform, id?: string): Page | null {
  const [group = '', ...rest] = (id ?? '').split('+')
  const g = groupsOf(ctx, p.id).find((x) => x.id === group)
  if (!g) return null
  const title = '傳照片或影片'
  const back = groupAt(p, g.id)
  const why = blocked(ctx, g)
  if (why) return { title, id, back, blocks: [{ kind: 'text', tone: 'warn', text: why }] }

  const chosen = rest.join('+') || undefined
  const photo = photoField(ctx, chosen)
  const a = accountFor(ctx, g)
  const level = shotOf(ctx, chosen)?.level
  const c = a && level !== undefined ? crossed(ctx, a, level, { when: 'post', previewed: false }) : undefined
  const gauge: AppBlock[] =
    a && (p.warn || p.ban) ? [{ kind: 'gauge', steps: 5, ...(level !== undefined ? { at: level } : {}), lines: lines(p), text: c?.text ? `會${c.text}` : '超過線的照片和影片會記警告' }] : []
  const last = sentOf(ctx, g.id).at(-1)
  // 送出之後畫面不會自己跳回去：剛傳出去的列在上面
  const done: AppBlock[] = last?.app && last.at === ctx.state.time ? [{ kind: 'rows', rows: [{ id: last.id, title: '剛傳出去了', text: clipText(described(ctx, last), 30), open: { page: 'group', id: g.id } }] }] : []
  const form: AppBlock = {
    kind: 'form',
    id: `groupSend:${g.id}:${chosen ?? ''}`,
    fields: [...(photo ? [photo] : []), { kind: 'text', key: 'text', label: '寫一句話', long: true, placeholder: `傳給 ${g.count} 個人` }],
    submit: { label: `傳到「${g.name}」`, run: 'app', command: 'send_to_group', params: { group: g.id }, to: { ...appOf(p), page: 'group', id: g.id }, tone: 'primary' },
  }
  return { title, id, back, blocks: [...done, ...gauge, form], ...(ctx.has('photos') ? { bar: [{ label: '拍一張', run: 'go', to: { app: 'photos.album', page: 'take' } }] } : {}) }
}

/** 貢獻點 platformPages：群、一個群、傳照片 */
export function groupPages(ctx: ModuleContext, arg: unknown): PageValue | null {
  const { platform, page, id } = arg as { platform: string; page: string; id?: string }
  const p = platformOf(ctx, platform)
  if (!p?.group) return null
  if (page === 'groups') return groupsPage(ctx, p)
  if (page === 'group') return groupPage(ctx, p, id)
  return page === 'groupSend' ? sendPage(ctx, p, id) : null
}

/** 相簿一張照片上的按鈕：每個群多一顆 */
export function groupGives(ctx: ModuleContext, arg: unknown): AppButton[] {
  const photo = (arg as { id?: string } | undefined)?.id
  return groupsOf(ctx)
    .filter((g) => !g.platform.in || ctx.has('phone'))
    .map((g) => ({ label: `傳到${g.name}`, run: 'go', to: { ...appOf(g.platform), page: 'groupSend', id: photo ? `${g.id}+${photo}` : g.id } }))
}

export const groupPhotos = (ctx: ModuleContext): string[] => everySent(ctx).flatMap((x) => x.sent.photo ?? [])

/** 住在訊息 App 裡的那個平台：首頁的對話列表加上群 */
export function groupRows<T extends object>(ctx: ModuleContext, arg: unknown, page: T): T & { rows?: { row: AppRow; at?: number }[] } {
  const at = (arg ?? {}) as AppAt
  const p = messagesPlatform(ctx)
  if (!p || (at.page && at.page !== 'home')) return page
  const rows = groupsOf(ctx, p.id).map((g) => {
    const last = sentOf(ctx, g.id).at(-1)
    const reply = last?.replies.at(-1)
    const kind = last && mediaName(ctx, last)
    const text = !last ? terms(ctx, g) : reply ? `${reply.who}：${reply.text}` : `你：${kind ? `[${kind}]` : last.text}`
    const row: AppRow = { id: g.id, title: g.name, text: clipText(text, 30), ...(last ? { side: ago(ctx, last.at) } : {}), open: { page: 'group', id: g.id } }
    return { row, ...(last ? { at: last.at } : {}) }
  })
  return rows.length ? { ...page, rows } : page
}

// ---- 群裡的回覆（便宜的呼叫） ----

/**
 * 認識的人（聯絡人與故事裡見過、沒被移除的）：inside＝收入的備註寫到名字的熟人；outside＝不在這個群的，回覆不能用他們的名字。
 * 從這個群建檔的人物是群友，兩邊都不算：人物資料提到群名、建群那一輪新建的（不是聯絡人）、或本來就用那個名字在群裡回過話
 */
function peopleOf(ctx: ModuleContext, g: PerHead) {
  const born = new Set(ctx.state.events.flatMap((e) => (e.type === 'income_added' && (e.payload.income as { id?: string }).id === g.id ? [e.turn] : [])))
  const created = new Set(ctx.state.events.flatMap((e) => (e.type === 'npc_created' && born.has(e.turn) ? [(e.payload.npc as { id: string }).id] : [])))
  const replied = new Set(sentOf(ctx, g.id).flatMap((s) => s.replies.map((r) => nameKey(r.who))))
  const contacts = ctx.query<string[]>('phone.contacts') ?? []
  const people = [...new Set([...contacts, ...Object.keys(ctx.state.npcs)])].flatMap((id) => {
    const name = ctx.query<boolean>('core.people.active', id) === false ? undefined : ctx.query<string>('core.people.label', id)
    if (!name) return []
    const names = ctx.query<string[]>('core.people.names', id) ?? [name]
    const npc = ctx.state.npcs[id]
    const about = [npc?.description ?? '', ...(npc?.facts.map((x) => x.text) ?? [])].join('\n')
    const inGroup = !!g.note && names.some((n) => hasWord(g.note!, n))
    const member = inGroup || about.includes(g.name) || (created.has(id) && !contacts.includes(id)) || names.some((n) => replied.has(nameKey(n)))
    return [{ name, names, inGroup, member }]
  })
  return { inside: people.filter((x) => x.inGroup), outside: people.filter((x) => !x.member) }
}

/** 最近在群裡說過話的暱稱（新的在前） */
function regulars(ctx: ModuleContext, income: string): string[] {
  const names = sentOf(ctx, income)
    .slice()
    .reverse()
    .flatMap((s) => s.replies.map((r) => r.who))
  return [...new Set(names)].slice(0, REGULAR_NAMES)
}

function sentLine(ctx: ModuleContext, s: Sent): string {
  const kind = mediaName(ctx, s)
  if (!kind) return `主角剛傳了一段話：${s.text}`
  const shot = shotOf(ctx, s.photo)
  const desc = (shot?.text ?? s.text).replace(/。+$/, '')
  const what = kind === '影片' ? `一段影片${shot?.clip ? `（${shot.clip} 秒）` : ''}` : '一張照片'
  return `主角剛傳了${what}：${desc}。主角寫：${(shot ? s.text : '') || '沒有寫字'}`
}

export const groupCrowd: CrowdDef = {
  id: 'platform.group',
  kind: 'chat',
  save: 'group_replies',
  build(ctx, params) {
    const found = findSent(ctx, params.sent)
    const g = found && perHeadIncomes(ctx).find((x) => x.id === found.income)
    if (!found || !g || found.sent.replies.length) return null
    const n = Math.min(REPLIES_MAX, Math.max(1, Math.round(Math.sqrt(g.count))))
    const who = ctx.state.protagonist
    const account = accountFor(ctx, g)
    const often = regulars(ctx, found.income)
    const { inside, outside } = peopleOf(ctx, g)
    const names = (list: { name: string }[]) => list.map((x) => x.name).join('、')
    const note = g.note?.replace(/。+$/, '')
    return {
      context: [
        `主角：${who.name}，${who.age} 歲${who.pronouns ? `，稱呼「${who.pronouns}」` : ''}${account ? `（帳號「${account.name}」）` : ''}。`,
        ...(inside.length ? [`在群裡的熟人：${names(inside)}`] : []),
        `主角在${g.platform?.name ?? g.where ?? '網上'}開了一個收費群「${g.name}」，現在 ${g.count} 個人，每人${EVERY[g.every]} ${money(ctx, g.price)}。${note ? `主角說好給他們的：${note}` : ''}`,
        sentLine(ctx, found.sent),
      ].join('\n'),
      task: [
        `寫群裡 ${n} 則回覆，一行一則：{"who":"暱稱","text":"回覆"}`,
        '他們是付了錢、待了一陣子的人，照主角傳的東西反應；也有人問別的、抱怨太少太晚、講自己的事、接別人的話。不要每個人都在誇。不替主角回話，不寫誰又付了多少錢。',
        ...(often.length
          ? [`常說話的人：${often.join('、')}。至少一則是他們說的。暱稱像網路上隨手取的 ID，不用一般人的姓名。`]
          : [
              '常說話的人：還沒有，這次自己取。暱稱像網路上隨手取的 ID，不用一般人的姓名。',
              ...(outside.length ? [`主角另外認識這些人：${names(outside)}。他們不在群裡，也不知道群裡說了什麼，who 不可以寫他們的名字。`] : []),
            ]),
      ].join('\n'),
      max: n,
    }
  },
  parse(ctx, raw, params) {
    const x = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const who = str(x.who, WHO_MAX)
    const text = str(x.text, COMMENT_MAX)
    if (!who || !text || ctx.query<boolean>('core.people.isProtagonist', who)) return null
    const g = findSent(ctx, params.sent)
    const group = g && perHeadIncomes(ctx).find((x) => x.id === g.income)
    const key = nameKey(who)
    const banned = [...(group ? peopleOf(ctx, group).outside.flatMap((p) => p.names) : []), ...stateOf(ctx).accounts.map((a) => a.name)]
    return banned.some((n) => nameKey(n) === key) ? null : { who, text }
  },
  card(_ctx, item) {
    const { who, text } = item as { who: string; text: string }
    return { who: 'them', name: who, text }
  },
}

// ---- 提示詞 ----

/** 上一輪之後從畫面傳的 */
function justSent(ctx: ModuleContext): string | null {
  const groups = perHeadIncomes(ctx)
  const list = everySent(ctx)
    .filter((x) => x.sent.app && x.sent.turn === ctx.state.turn - 1)
    .sort((a, b) => a.sent.at - b.sent.at)
    .flatMap((x) => {
      const g = groups.find((i) => i.id === x.income)
      return g ? [`剛傳到『${g.name}』：${described(ctx, x.sent)}。`] : []
    })
  return list.length ? list.slice(-2).join('\n') : null
}

/** 分組送時不講：相簿在穿著與外觀那一組 */
const PHOTO_TOO = '傳的是這一輪剛拍的，照樣也用 record_photo 記進相簿；是以前拍的（昨天錄的、從相簿翻出來的），只送 sent_to_group，不用 record_photo。'

const EXTRACTION = [
  '主角把照片、影片或一段話傳進自己的收費群時，用 sent_to_group：group 寫固定收入的 id（這一輪剛開的還沒有 id，寫名稱），text 一句話寫傳了什麼，media 寫 photo 或 video（只傳文字就省略）。這就算有在經營，不用再為同一件事送 set_income。',
  `${PHOTO_TOO}「最近傳過」裡已經有的不要再記；只是拍了、想傳、還沒傳出去的，不用。`,
]

function extraction(ctx: ModuleContext, group?: ExtractionGroupId): string | null {
  const groups = perHeadIncomes(ctx)
  if (!groups.length || !ctx.query<boolean>('core.turn.mentions', [...MENTION_WORDS, ...groups.map((g) => g.name)])) return null
  const recent = everySent(ctx)
    .filter((x) => groups.some((g) => g.id === x.income))
    .sort((a, b) => a.sent.at - b.sent.at)
    .slice(-3)
    .map((x) => `${formatWorldTime(ctx.world.calendar, x.sent.at)}${described(ctx, x.sent)}`)
  const how = group ? EXTRACTION.map((x) => x.replace('，不用再為同一件事送 set_income', '').replace(PHOTO_TOO, '')) : EXTRACTION
  return [...how, ...(recent.length ? [`最近傳過：${recent.join('；')}`] : [])].join('\n')
}

export const groupPrompt: PromptFragment[] = [
  { id: 'platform.groups.narration', title: '剛傳到群裡的', tasks: ['narration'], placement: 'state', order: 74, render: justSent },
  { id: 'platform.groups.extraction', title: '傳到群裡怎麼記', tasks: ['extraction'], group: 'story', placement: 'state', order: 74, render: extraction },
]
