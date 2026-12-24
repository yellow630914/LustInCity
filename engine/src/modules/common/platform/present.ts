// 畫面（分頁 phone）：每個裝好的平台一個 App、應用商店；通知、相簿的「發到……」、訂閱的貢獻、住在訊息 App 裡的那個平台。
// 首頁、私訊、開播、群這些頁由貢獻點 platformPages 給；沒有人給的不列。

import { clipText, MINUTES_PER_DAY, type AppAt, type AppBlock, type AppButton, type AppCard, type AppField, type AppRow, type AppView, type ModuleContext, type Notice, type PanelApp, type PanelDef } from '../../../kernel'
import { silent, wantsComments } from './crowd'
import { dataOf } from './data'
import {
  accountsOn,
  ago,
  commas,
  crossed,
  installedIds,
  invitedTo,
  isStopped,
  messagesPlatform,
  money,
  paidOf,
  platformName,
  platformOf,
  platforms,
  standingOf,
  stateOf,
  type Platform,
} from './logic'
import type { Account, PageValue, Post } from './types'

export const APP = 'platform.app'
export const STORE = 'platform.store'
export const APP_ID = (platform: string) => `${APP}:${platform}`

// ---- 共用的小塊 ----

/** 從相簿選一張的那一欄；沒有相簿時沒有 */
export function photoField(ctx: ModuleContext, value?: string): AppField | null {
  if (!ctx.has('photos')) return null
  const list = ctx.query<{ id: string; text: string }[]>('photos.list') ?? []
  const options = list.slice(0, 30).map((p) => ({ value: p.id, label: clipText(p.text, 12), pic: ctx.query<AppCard['pic']>('photos.pic', p.id) }))
  return { kind: 'choice', key: 'photo', label: '照片或影片', options: [{ value: '', label: '不放' }, ...options], value: options.some((o) => o.value === value) ? value! : '' }
}

const picOf = (ctx: ModuleContext, p: Post) => (p.photo ? ctx.query<AppCard['pic']>('photos.pic', p.photo) : undefined)

export const lines = (p: Platform) => [
  ...(p.warn ? [{ at: p.warn, label: '警告', tone: 'warn' as const }] : []),
  ...(p.ban ? [{ at: p.ban, label: '停用', tone: 'danger' as const }] : []),
]

const openForm = (p: Platform): AppBlock => ({
  kind: 'form',
  id: 'open',
  fields: [
    { kind: 'text', key: 'name', label: '帳號名', placeholder: '取一個名字' },
    { kind: 'text', key: 'bio', label: '簡介', long: true, placeholder: '可以不寫' },
  ],
  submit: { label: '開帳號', run: 'app', command: 'open_account', params: { platform: p.id }, tone: 'primary' },
})

/** 同一個平台不只一個帳號時，換著用 */
function switcher(ctx: ModuleContext, p: Platform, current: Account, page: string): AppBlock[] {
  const others = accountsOn(ctx, p.id).filter((a) => a.id !== current.id)
  return others.length ? [{ kind: 'rows', title: `現在是「${current.name}」`, rows: others.map((a) => ({ id: a.id, title: `換成「${a.name}」`, open: { page, id: a.id } })) }] : []
}

const accountFor = (ctx: ModuleContext, p: Platform, id?: string) => {
  const list = accountsOn(ctx, p.id)
  return list.find((a) => a.id === id) ?? list[0]
}

interface Page extends PageValue {
  id?: string
}

// ---- 發文 ----

function postPage(ctx: ModuleContext, p: Platform, id?: string): Page {
  const a = accountFor(ctx, p, id)
  const title = '發文'
  if (!a) return { title, blocks: [openForm(p)] }
  const head = switcher(ctx, p, a, 'post')
  if (isStopped(ctx, a)) return { title, id, blocks: [...head, { kind: 'text', tone: 'warn', text: `帳號${standingOf(ctx, a).text}，現在發不了。` }] }

  const st = stateOf(ctx)
  const seen = st.preview?.account === a.id ? st.preview : undefined
  const last = st.posts.filter((x) => x.account === a.id).at(-1)
  // 剛發出去：時間還沒走
  const sent: AppBlock[] = last?.app && last.at === ctx.state.time ? [{ kind: 'rows', rows: [{ id: last.id, title: '剛發出去了', text: clipText(last.text || '（照片）', 30), open: { page: 'posted', id: last.id } }] }] : []

  const result: AppBlock[] = []
  if (seen) {
    const c = crossed(ctx, a, seen.level, { when: 'post', previewed: !seen.guess })
    const name = dataOf(ctx.world).levels[seen.level - 1]?.name ?? String(seen.level)
    const text = `${c.text ? `會${c.text}` : `尺度：${name}`}${seen.guess ? '（沒有看成，這是估的，不算看過）' : ''}`
    result.push(p.warn || p.ban ? { kind: 'gauge', steps: 5, at: seen.level, lines: lines(p), text } : { kind: 'text', text })
  }
  const photo = photoField(ctx, seen ? seen.photo : id)
  const fields: AppField[] = [
    ...(photo ? [photo] : []),
    { kind: 'text', key: 'text', label: '文案', long: true, placeholder: '寫點什麼', ...(seen ? { value: seen.text } : {}) },
    { kind: 'text', key: 'tags', label: '標籤', placeholder: '用空白分開', ...(seen ? { value: seen.tags.join(' ') } : {}) },
  ]
  const form: AppBlock = {
    kind: 'form',
    id: 'post',
    fields,
    preview: { crowd: 'platform.preview', label: '看看效果' },
    submit: { label: '發出去', run: 'app', command: 'publish_post', params: { account: a.id }, tone: 'primary' },
  }
  return { title, id, blocks: [...head, ...sent, ...result, form] }
}

/** 一則貼文與它的帳號（要是這個平台的）；id 是帳號時給它最新的一則 */
function postAndAccount(ctx: ModuleContext, p: Platform, id: string | undefined, latest: boolean): { post: Post; a: Account } | undefined {
  const st = stateOf(ctx)
  let post = st.posts.find((x) => x.id === id)
  if (!post && latest) {
    const a = accountFor(ctx, p, id)
    post = a && st.posts.filter((x) => x.account === a.id).at(-1)
  }
  const a = post && st.accounts.find((x) => x.id === post.account)
  return post && a && a.platform === p.id ? { post, a } : undefined
}

function postedPage(ctx: ModuleContext, p: Platform, id?: string): Page | null {
  const found = postAndAccount(ctx, p, id, true)
  if (!found) return null
  const { post } = found
  const item = (label: string, value: number) => ({ label, value, from: 0 })
  return {
    title: '發出去了',
    id: post.id,
    back: { key: p.id, page: 'me' },
    blocks: [{ kind: 'numbers', items: [item('觀看', post.now.views), item('讚', post.now.likes), item('留言', post.now.comments), item('新粉絲', post.now.fans)], text: post.removed ? '這一則被下架了。' : `發到${p.name}了。` }],
    bar: [
      { label: '過兩個小時再看', run: 'stage', command: 'wait', params: { minutes: 120, activity: '滑手機' } },
      { label: '看這一則', run: 'go', to: { key: p.id, page: 'mine', id: post.id } },
    ],
  }
}

function minePage(ctx: ModuleContext, p: Platform, id?: string): Page | null {
  const found = postAndAccount(ctx, p, id, false)
  if (!found) return null
  const { post, a } = found
  const pic = picOf(ctx, post)
  const card: AppCard = {
    id: post.id,
    who: { name: a.name, text: p.name },
    at: ago(ctx, post.at),
    text: post.text,
    tags: [...post.tags, ...(post.removed ? ['已下架'] : [])],
    ...(pic ? { pic } : {}),
    counts: { view: post.now.views, like: post.now.likes, comment: post.now.comments },
    buttons: [
      { label: '改', run: 'edit', command: 'edit_post', params: { post: post.id }, ask: { param: 'text', label: '內文', value: post.text } },
      { label: '刪', run: 'edit', command: 'delete_post', params: { post: post.id }, tone: 'danger' },
    ],
  }
  const reply = (to?: { id: string; who: string }): AppButton => ({ label: to ? '回覆' : '留言', run: 'app', command: 'comment_own', params: { post: post.id, ...(to ? { to: to.id } : {}) }, ask: { param: 'text', label: to ? `回覆 ${to.who}` : '留言' } })
  return {
    title: '貼文',
    id: post.id,
    back: { key: p.id, page: 'me' },
    blocks: [
      {
        kind: 'post',
        card,
        comments: post.comments.map((c) => ({ id: c.id, who: c.who, text: c.text, ...(c.me ? { me: true as const } : { reply: reply(c) }) })),
        ...(wantsComments(post) ? { more: { crowd: 'platform.comments', params: { post: post.id } } } : {}),
        ...(silent(post) && !post.removed && !post.comments.some((c) => !c.me) ? { noComments: true as const } : {}),
        ...(post.removed ? {} : { reply: reply() }),
      },
    ],
  }
}

// ---- 我 ----

/** 本月收入：直播的（上班的月帳）加訂閱入帳的 */
const monthIncome = (ctx: ModuleContext, a: Account) =>
  (ctx.query<{ pay: number }>('occupation.month', `live:${a.id}`)?.pay ?? 0) + (ctx.query<number>('economy.received', { ref: `paid:${a.id}` }) ?? 0)

function meButtons(ctx: ModuleContext, a: Account): AppButton[] {
  const edit = (label: string, param: string, value: string, kind: 'text' | 'number' = 'text'): AppButton => ({ label, run: 'edit', command: 'edit_account', params: { account: a.id }, ask: { param, label, kind, value } })
  const link = (label: string, to: string): AppButton => ({ label, run: 'app', command: 'set_link', params: { account: a.id, link: to } })
  const s = standingOf(ctx, a)
  return [
    ...stateOf(ctx)
      .accounts.filter((x) => x.id !== a.id && x.id !== a.link)
      .map((x) => link(`簡介放${platformName(ctx, x.platform)}「${x.name}」的連結`, x.id)),
    ...(a.link ? [link('拿掉簡介裡的連結', '')] : []),
    edit('改名字', 'name', a.name),
    edit('改簡介', 'bio', a.bio ?? ''),
    edit('改粉絲', 'fans', String(a.fans), 'number'),
    edit('改近況', 'now', a.now ?? ''),
    ...(s.state !== '正常' || s.warns ? [{ label: '恢復正常', run: 'edit' as const, command: 'edit_account', params: { account: a.id, stopped: false } }] : []),
    { label: '刪掉帳號', run: 'edit', command: 'delete_account', params: { account: a.id }, tone: 'danger' },
  ]
}

function mePage(ctx: ModuleContext, p: Platform, id?: string): Page {
  const a = accountFor(ctx, p, id)
  if (!a) return { title: '我', blocks: [openForm(p)] }
  const s = standingOf(ctx, a)
  const paid = paidOf(ctx, a)
  const linked = a.link ? stateOf(ctx).accounts.find((x) => x.id === a.link) : undefined
  const profile: AppBlock = {
    kind: 'profile',
    name: a.name,
    ...(a.bio ? { text: a.bio } : {}),
    ...(linked ? { link: { label: `簡介裡的連結：${platformName(ctx, linked.platform)}「${linked.name}」`, run: 'go', to: { app: APP, key: linked.platform, page: 'me', id: linked.id } } } : {}),
    counts: [
      { label: '粉絲', value: commas(a.fans) },
      { label: '獲讚', value: commas(a.likes) },
      { label: '本月收入', value: money(ctx, monthIncome(ctx, a)) },
      ...(paid ? [{ label: paid.unit, value: String(paid.count) }] : []),
    ],
    buttons: meButtons(ctx, a),
  }
  const posts = stateOf(ctx)
    .posts.filter((x) => x.account === a.id)
    .reverse()
  const grid: AppBlock = posts.length
    ? { kind: 'cards', layout: 'grid', cards: posts.map((x) => ({ id: x.id, pic: picOf(ctx, x) ?? { scene: 'text', text: clipText(x.text, 30) }, counts: { like: x.now.likes }, open: { page: 'mine', id: x.id } })) }
    : { kind: 'text', text: '還沒有貼文。' }
  return {
    title: '我',
    id,
    blocks: [
      ...switcher(ctx, p, a, 'me'),
      profile,
      ...(p.warn || p.ban ? [{ kind: 'gauge' as const, steps: 5, ...(a.level ? { at: a.level } : {}), lines: lines(p), text: s.text }] : s.state !== '正常' ? [{ kind: 'text' as const, tone: 'warn' as const, text: s.text }] : []),
      ...(a.now ? [{ kind: 'text' as const, text: a.now }] : []),
      ...(a.regulars.length ? [{ kind: 'rows' as const, title: '常來的人', rows: a.regulars.map((r): AppRow => ({ id: r.name, title: r.name, text: `來過 ${r.times} 次`, side: ago(ctx, r.last), ...(r.npc ? { face: r.npc } : {}) })) }] : []),
      ...(p.post ? [grid] : []),
    ],
  }
}

// ---- 組頁 ----

/** 別的模組給的那一頁（第一個給了的） */
const contributed = (ctx: ModuleContext, platform: string, page: string, id?: string): PageValue | undefined =>
  ctx
    .gather<unknown>('platformPages', { platform, page, ...(id ? { id } : {}) })
    .map((c) => c.value as PageValue | null | undefined)
    .find((v): v is PageValue => !!v && Array.isArray(v.blocks))

/** 自己的頁加別的模組給的頁；沒有時 null。住在訊息 App 裡的平台也用它 */
function pageOf(ctx: ModuleContext, p: Platform, page: string, id?: string): Page | null {
  if (page === 'post' && p.post) return postPage(ctx, p, id)
  if (page === 'posted' && p.post) return postedPage(ctx, p, id)
  if (page === 'mine' && p.post) return minePage(ctx, p, id)
  if (page === 'me' && (p.post || p.live)) return mePage(ctx, p, id)
  const v = contributed(ctx, p.id, page, id)
  return v ? { ...v, ...(id ? { id } : {}) } : null
}

/** 底列：依序；平台沒有的功能不列，別人的頁沒有人給也不列 */
const NAV: { page: string; label: string; icon: string; main?: true; own?: true; has: (p: Platform) => boolean }[] = [
  { page: 'home', label: '首頁', icon: 'home', has: () => true },
  { page: 'groups', label: '群', icon: 'users', has: (p) => !!p.group },
  { page: 'dm', label: '私訊', icon: 'message', has: (p) => !!p.chat },
  { page: 'post', label: '發文', icon: 'plus', main: true, own: true, has: (p) => !!p.post },
  { page: 'live', label: '開播', icon: 'play', has: (p) => !!p.live },
  { page: 'me', label: '我', icon: 'user', own: true, has: (p) => !!(p.post || p.live) },
]

function platformApp(ctx: ModuleContext, at: AppAt): AppView | null {
  const p = platformOf(ctx, at.key)
  if (!p || !installedIds(ctx).includes(p.id)) return null
  const nav = NAV.filter((n) => n.has(p)).flatMap(({ page, label, icon, main, own }) => {
    const v = own ? undefined : contributed(ctx, p.id, page)
    return own || v ? [{ page, label, icon, ...(main ? { main } : {}), ...(v?.badge ? { badge: v.badge } : {}) }] : []
  })
  const listed = (page: string) => !NAV.some((n) => n.page === page) || nav.some((n) => n.page === page)
  let page = at.page
  let got = page && listed(page) ? pageOf(ctx, p, page, at.id) : null
  if (!got) {
    // 能發文的平台不從「群」那一頁開始
    page = (nav.find((n) => n.page !== 'groups' || !p.post) ?? nav[0])?.page
    got = page ? pageOf(ctx, p, page) : null
  }
  const view = got ?? { blocks: [{ kind: 'text' as const, text: '這裡還沒有東西。' }] }
  return {
    at: { key: p.id, ...(page ? { page } : {}), ...(view.id ? { id: view.id } : {}) },
    title: view.title ?? p.name,
    ...(p.accent ? { accent: p.accent } : {}),
    ...(view.tabs ? { tabs: view.tabs } : {}),
    ...(view.back ? { back: view.back } : {}),
    blocks: view.blocks,
    ...(view.bar ? { bar: view.bar } : {}),
    ...(nav.length ? { nav } : {}),
  }
}

// ---- 應用商店 ----

function store(ctx: ModuleContext): AppView {
  const st = stateOf(ctx)
  const installed = installedIds(ctx)
  const rows = platforms(ctx)
    .filter((p) => !p.in && (p.get !== 'invite' || st.heard.includes(p.id) || st.invited.includes(p.id) || installed.includes(p.id)))
    .map((p): AppRow => {
      const get: AppButton = { label: '下載', run: 'app', command: 'install_app', params: { platform: p.id }, tone: 'primary' }
      const button: AppButton = installed.includes(p.id)
        ? { label: '打開', run: 'go', to: { app: APP, key: p.id } }
        : invitedTo(ctx, p)
          ? get
          : { ...get, label: '需要邀請碼', disabled: '需要邀請碼' }
      return { id: p.id, title: p.name, text: p.description, button }
    })
  return { at: {}, title: '應用商店', blocks: [{ kind: 'rows', rows }] }
}

export const platformPanels: PanelDef[] = [
  {
    id: APP,
    title: '平台',
    icon: 'users',
    order: 40,
    scope: 'game',
    tab: 'phone',
    group: '平台',
    online: true,
    render(ctx) {
      const list = stateOf(ctx).accounts
      return list.length
        ? [{ id: 'accounts', rows: list.map((a) => ({ id: a.id, label: `${platformName(ctx, a.platform)}・${a.name}`, text: `粉絲 ${commas(a.fans)}・${standingOf(ctx, a).text}` })) }]
        : null
    },
    apps(ctx) {
      const ids = installedIds(ctx)
      const open = ctx.gather<unknown>('notices').flatMap((c) => (Array.isArray(c.value) ? (c.value as Notice[]) : []))
      return platforms(ctx)
        .filter((p) => ids.includes(p.id))
        .map((p): PanelApp => ({
          key: p.id,
          title: p.name,
          ...(p.icon ? { icon: p.icon } : {}),
          ...(p.glyph ? { glyph: p.glyph } : p.icon ? {} : { glyph: [...p.name][0]! }),
          ...(p.accent ? { accent: p.accent } : {}),
          badge: open.filter((n) => n.app === APP_ID(p.id)).length,
        }))
    },
    app: platformApp,
  },
  { id: STORE, title: '應用商店', icon: 'store', order: 45, scope: 'game', tab: 'phone', group: 'dock', online: true, render: () => null, app: store },
]

// ---- 通知 ----

/** 爆了的貼文發布多久之後才跳 */
const BURST_AFTER = 120

/** 警告、限流、停用、爆了：都只在 24 小時內 */
export function platformNotices(ctx: ModuleContext): Notice[] {
  const out: Notice[] = []
  const recent = (t: number) => ctx.state.time - t >= 0 && ctx.state.time - t < MINUTES_PER_DAY
  const limitDays = dataOf(ctx.world).rules.limitDays
  for (const a of stateOf(ctx).accounts) {
    const p = platformOf(ctx, a.platform)
    if (!p || p.in) continue
    const add = (id: string, text: string, at: number, page = 'me', target = a.id) => out.push({ id, app: APP_ID(p.id), title: p.name, text, at, to: { key: p.id, page, id: target } })
    a.warns.forEach((w, i) => {
      if (recent(w.at)) add(`warn:${a.id}:${w.at}:${i}`, `「${a.name}」被記了一次警告`, w.at)
    })
    const limited = a.limitedUntil !== undefined ? a.limitedUntil - limitDays * MINUTES_PER_DAY : undefined
    if (limited !== undefined && a.limitedUntil! > ctx.state.time && recent(limited)) add(`limit:${a.id}:${limited}`, `「${a.name}」被限流了`, limited)
    const since = a.stopped?.since
    if (since !== undefined && isStopped(ctx, a) && recent(since)) add(`stop:${a.id}:${since}`, `「${a.name}」${standingOf(ctx, a).text}`, since)
    for (const post of stateOf(ctx).posts)
      if (post.account === a.id && post.burst && !post.removed && ctx.state.time - post.at >= BURST_AFTER && recent(post.at))
        add(`burst:${post.id}`, `「${clipText(post.text || '照片', 20)}」爆了`, post.at + BURST_AFTER, 'mine', post.id)
  }
  return out
}

// ---- 給別的模組的貢獻 ----

export const photoActions = (ctx: ModuleContext, arg: unknown): AppButton[] => {
  const id = (arg as { id?: string } | undefined)?.id
  const ids = installedIds(ctx)
  return platforms(ctx)
    .filter((p) => p.post && ids.includes(p.id) && accountsOn(ctx, p.id).length)
    .map((p) => ({ label: `發到${p.name}`, run: 'go', to: { app: APP, key: p.id, page: 'post', ...(id ? { id } : {}) } }))
}

export const photosInUse = (ctx: ModuleContext): string[] => stateOf(ctx).posts.flatMap((p) => p.photo ?? [])

/** 訂閱（帳務在每週一、每月 1 日收集，結上一期 [from, to)） */
export function incomes(ctx: ModuleContext, arg: unknown) {
  const { from, to } = arg as { from: number; to: number }
  const inside = (t: number | undefined) => t !== undefined && t >= from && t < to
  const posts = stateOf(ctx).posts
  return stateOf(ctx).accounts.flatMap((a) => {
    const p = platformOf(ctx, a.platform)
    const paid = paidOf(ctx, a)
    if (!p?.paid || !paid) return []
    const skip = isStopped(ctx, a)
      ? '帳號停用中'
      : p.paid.needs === 'post'
        ? posts.some((x) => x.account === a.id && inside(x.at))
          ? undefined
          : '這一期還沒有發文'
        : inside(a.lastLive)
          ? undefined
          : '這一期還沒有開播'
    const { name, unit, every, price, count } = paid
    return [{ ref: `paid:${a.id}`, name, unit, every, price, count, cut: p.cut, category: '訂閱', ...(skip ? { skip } : {}) }]
  })
}

/** 住在訊息 App 裡的那個平台：首頁給底列，其他頁和別的平台用同一個組頁函式（phone 的貢獻點 messagePages） */
export function messagePages(ctx: ModuleContext, arg: unknown) {
  const p = messagesPlatform(ctx)
  if (!p) return null
  const at = (arg ?? {}) as AppAt
  if (!at.page || at.page === 'home') {
    const circle = p.circle && contributed(ctx, p.id, 'circle')
    return { nav: circle ? [{ page: 'circle', label: p.circle!.name, icon: 'users' }] : [] }
  }
  const v = pageOf(ctx, p, at.page, at.id)
  if (!v) return null
  const { id, badge: _badge, title, ...rest } = v
  return { view: { ...rest, at: { page: at.page, ...(id ? { id } : {}) }, title: title ?? p.name } }
}
