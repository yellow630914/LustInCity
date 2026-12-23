// 平台的事件。畫面上的動作與玩家改資料的事件會套到每個分支（指令的 app／instant），所以重套一次不能有差別：
// 新增的看 id 在不在，改的寫改完的值、刪的找不到就算了。

import { clipText, type EventDef, type EventReducer, type GameEvent, type GameState, type ModuleContext } from '../../../kernel'
import { platformName } from './logic'
import { COMMENTS_MAX, PLATFORM_ID, POSTS_MAX, REGULARS_MAX, type Account, type Comment, type CustomPlatform, type Numbers, type PlatformState, type Post, type Preview, type StandingPatch } from './types'

const GONE_MAX = 50

export const emptyState = (): PlatformState => ({ installed: [], heard: [], invited: [], accounts: [], posts: [] })

export const slice = (state: GameState) => (state.modules[PLATFORM_ID] ??= emptyState()) as PlatformState

const clone = <T>(x: T): T => structuredClone(x)
const addOnce = (list: string[], id: string) => void (list.includes(id) || list.push(id))

/** 先找 id；再找平台加名稱（正文記的帳號再記一次之後 id 不一樣） */
function locate(state: GameState, p: Record<string, unknown>): Account | undefined {
  const list = slice(state).accounts
  return list.find((a) => a.id === p.id) ?? list.find((a) => a.platform === p.platform && (a.name === p.name || a.was === p.name))
}
const byId = (state: GameState, id: unknown) => slice(state).accounts.find((a) => a.id === id)

/** 先找 id；再找同一個帳號、同樣的內文 */
function postAt(state: GameState, p: Record<string, unknown>): Post | undefined {
  const list = slice(state).posts
  return list.find((x) => x.id === p.id) ?? list.find((x) => x.account === p.account && x.text === p.was)
}

export function patch(a: Account, s: StandingPatch) {
  a.warns = clone(s.warns)
  if (s.limitedUntil !== undefined) a.limitedUntil = s.limitedUntil
  if (s.stopped) a.stopped = clone(s.stopped)
  if (s.lastStop !== undefined) a.lastStop = s.lastStop
}

function link(state: GameState, t: { id: string; add: number; carry: number } | undefined) {
  const a = t && byId(state, t.id)
  if (a) Object.assign(a, { fans: a.fans + t.add, carry: t.carry })
}

/** 一個欄位寫成 v；undefined 是拿掉 */
function put(a: object, key: string, v: unknown) {
  if (v === undefined) delete (a as Record<string, unknown>)[key]
  else (a as Record<string, unknown>)[key] = clone(v)
}

function removeAccount(state: GameState, id: string) {
  const st = slice(state)
  st.accounts = st.accounts.filter((a) => a.id !== id)
  for (const a of st.accounts) if (a.link === id) delete a.link
  st.posts = st.posts.filter((p) => p.account !== id)
  if (st.preview?.account === id) delete st.preview
}

const accountIn = (e: GameEvent) => e.payload.account as Account
const postIn = (e: GameEvent) => e.payload.post as Post
const titled = (ctx: ModuleContext, a: { platform: string; name: string }) => `${platformName(ctx, a.platform)}「${a.name}」`
const short = (text: string) => clipText(text || '（照片）', 30)

/** 玩家改帳號：changes 裡 null 是拿掉那一欄；stopped: false 是全部恢復正常 */
function applyEdit(a: Account, changes: Record<string, unknown>) {
  for (const [k, v] of Object.entries(changes)) {
    if (k === 'stopped') {
      if (v === false) {
        delete a.stopped
        delete a.limitedUntil
        a.warns = []
      } else a.stopped = clone(v as NonNullable<Account['stopped']>)
    } else put(a, k, v ?? undefined)
  }
}

export const platformEvents: Record<string, EventReducer | EventDef> = {
  app_installed: { reduce: (state, e) => addOnce(slice(state).installed, String(e.payload.id)), summary: (e, ctx) => `下載了${platformName(ctx, String(e.payload.id))}`, icon: 'download' },

  /** { id, custom?, heard?, invited? }：這一次多了什麼 */
  platform_known: {
    reduce(state, e) {
      const st = slice(state)
      const id = String(e.payload.id)
      const custom = e.payload.custom as CustomPlatform | undefined
      if (custom && !st.custom?.some((c) => c.id === custom.id)) st.custom = [...(st.custom ?? []), clone(custom)]
      if (e.payload.heard) addOnce(st.heard, id)
      if (e.payload.invited) addOnce(st.invited, id)
    },
    summary(e, ctx) {
      const name = (e.payload.custom as CustomPlatform | undefined)?.name ?? platformName(ctx, String(e.payload.id))
      return e.payload.invited ? `拿到${name}的邀請碼` : `聽說了${name}`
    },
    icon: 'store',
    undo: (ctx, e) => void ctx.emit('platform_forgotten', { ...e.payload }),
  },
  /** 撤銷 platform_known：只退那一次加的 */
  platform_forgotten: {
    reduce(state, e) {
      const st = slice(state)
      const id = e.payload.id
      if (e.payload.invited) st.invited = st.invited.filter((x) => x !== id)
      if (e.payload.heard) st.heard = st.heard.filter((x) => x !== id)
      if (e.payload.custom) st.custom = (st.custom ?? []).filter((c) => c.id !== id)
    },
    hidden: true,
  },

  /** { account } */
  account_opened: {
    reduce(state, e) {
      if (!byId(state, accountIn(e).id)) slice(state).accounts.push(clone(accountIn(e)))
    },
    summary: (e, ctx) => `開了帳號：${titled(ctx, accountIn(e))}`,
    icon: 'userPlus',
    undo: (ctx, e) => void ctx.emit('account_removed', { id: accountIn(e).id }),
    canUndo: (ctx, e) => JSON.stringify(ctx.slice<PlatformState>(PLATFORM_ID)?.accounts.find((a) => a.id === accountIn(e).id)) === JSON.stringify(accountIn(e)),
  },
  account_removed: { reduce: (state, e) => removeAccount(state, String(e.payload.id)), hidden: true },

  /** { id, platform, name, changes, before }：正文寫到帳號的處境。changes／before 沒有的欄位是 null */
  account_recorded: {
    reduce(state, e) {
      const a = byId(state, e.payload.id)
      if (a) for (const [k, v] of Object.entries(e.payload.changes as Record<string, unknown>)) put(a, k, v ?? undefined)
    },
    summary(e, ctx) {
      const c = e.payload.changes as Partial<Account>
      const said = [c.name ? `改名「${c.name}」` : '', c.now ?? '', c.fans !== undefined ? `粉絲 ${c.fans.toLocaleString('en-US')}` : '', c.stopped === null ? '恢復正常' : c.stopped ? '停用' : '']
      return `${titled(ctx, e.payload as unknown as Account)}：${said.filter(Boolean).join('、')}`
    },
    icon: 'users',
    undo: (ctx, e) => void ctx.emit('account_restored', { id: e.payload.id, fields: e.payload.before }),
    canUndo(ctx, e) {
      const a = ctx.slice<PlatformState>(PLATFORM_ID)?.accounts.find((x) => x.id === e.payload.id) as unknown as Record<string, unknown> | undefined
      return !!a && Object.entries(e.payload.changes as Record<string, unknown>).every(([k, v]) => JSON.stringify(a[k] ?? null) === JSON.stringify(v))
    },
  },
  account_restored: {
    reduce(state, e) {
      const a = byId(state, e.payload.id)
      if (a) for (const [k, v] of Object.entries(e.payload.fields as Record<string, unknown>)) put(a, k, v ?? undefined)
    },
    hidden: true,
  },

  /** { id, platform, name, changes, account }：玩家改帳號。platform、name 是改之前的，account 是改完的整條 */
  account_edited: {
    reduce(state, e) {
      const a = locate(state, e.payload)
      if (!a) return void slice(state).accounts.push({ ...clone(accountIn(e)), at: Math.min(accountIn(e).at, state.time) })
      applyEdit(a, e.payload.changes as Record<string, unknown>)
      // 正文記的帳號：記著原本的名字，同一輪再記一次時認得出來、以玩家改的為準
      const was = accountIn(e).was
      if (was !== undefined) a.was = was
    },
    summary: (e, ctx) => `改了帳號：${titled(ctx, accountIn(e))}`,
    icon: 'users',
  },
  /** { id, platform, name, account }：玩家刪帳號 */
  account_deleted: {
    reduce(state, e) {
      const target = locate(state, e.payload)
      if (target) removeAccount(state, target.id)
      // 正文記的：記下刪過，同一輪再記一次時不再出現
      const a = accountIn(e)
      if (!a.told || a.turn === undefined) return
      const note = { turn: a.turn, platform: a.platform, name: a.was ?? a.name }
      const gone = slice(state).gone ?? []
      if (!gone.some((g) => JSON.stringify(g) === JSON.stringify(note))) slice(state).gone = [...gone, note].slice(-GONE_MAX)
    },
    summary: (e, ctx) => `刪掉帳號：${titled(ctx, accountIn(e))}`,
    icon: 'userX',
  },
  /** { id, link? } */
  account_linked: {
    reduce(state, e) {
      const a = byId(state, e.payload.id)
      if (a) put(a, 'link', e.payload.link)
    },
    summary: (e) => (e.payload.link ? '簡介放了另一個帳號的連結' : '拿掉了簡介裡的連結'),
    icon: 'link',
  },

  /** { id, contract }：同一個組織再簽約，接回舊帳號 */
  account_attached: {
    reduce(state, e) {
      const a = byId(state, e.payload.id)
      if (!a) return
      a.contract = String(e.payload.contract)
      delete a.stopped
    },
    hidden: true,
  },
  /** { id, standing }：停用（線、合約結束） */
  account_stopped: {
    reduce(state, e) {
      const a = byId(state, e.payload.id)
      if (a) patch(a, e.payload.standing as StandingPatch)
    },
    summary(e, ctx) {
      const a = ctx.slice<PlatformState>(PLATFORM_ID)?.accounts.find((x) => x.id === e.payload.id)
      return a ? `${titled(ctx, a)}被停用：${a.stopped?.why ?? ''}` : '帳號被停用'
    },
    icon: 'warning',
  },
  /** { id, standing } */
  account_warned: {
    reduce(state, e) {
      const a = byId(state, e.payload.id)
      if (a) patch(a, e.payload.standing as StandingPatch)
    },
    summary: (e) => `帳號被警告：${String(e.payload.why)}`,
    icon: 'warning',
  },

  /** { account, n, live?, members?, link? } */
  fans_added: {
    reduce(state, e) {
      const a = byId(state, e.payload.account)
      if (!a) return
      a.fans = Math.max(0, a.fans + Number(e.payload.n))
      if (e.payload.live) a.lastLive = state.time
      if (e.payload.members !== undefined) a.members = Number(e.payload.members)
      link(state, e.payload.link as Parameters<typeof link>[1])
    },
    hidden: true,
  },
  /** { account, regulars }：改完的整份 */
  regulars_noted: {
    reduce(state, e) {
      const a = byId(state, e.payload.account)
      if (a) a.regulars = clone(e.payload.regulars as Account['regulars']).slice(0, REGULARS_MAX)
    },
    hidden: true,
  },

  /** { post, minutes, note?, standing?, link? }：minutes 是從畫面發花的時間（用說的是 0，時間由那一輪過） */
  post_published: {
    reduce(state, e) {
      const st = slice(state)
      const post = postIn(e)
      if (st.posts.some((p) => p.id === post.id)) return
      st.posts.push(clone(post))
      const mine = st.posts.filter((p) => p.account === post.account)
      const over = new Set(mine.slice(0, Math.max(0, mine.length - POSTS_MAX)))
      if (over.size) st.posts = st.posts.filter((p) => !over.has(p))
      const a = byId(state, post.account)
      if (a) {
        a.fans += post.now.fans
        a.likes += post.now.likes
        a.level = post.level
        if (e.payload.standing) patch(a, e.payload.standing as StandingPatch)
      }
      link(state, e.payload.link as Parameters<typeof link>[1])
      if (st.preview?.account === post.account) delete st.preview
    },
    summary(e, ctx) {
      const a = ctx.slice<PlatformState>(PLATFORM_ID)?.accounts.find((x) => x.id === postIn(e).account)
      const note = e.payload.note ? `（${String(e.payload.note)}）` : ''
      return `在${a ? platformName(ctx, a.platform) : '平台'}發了一則：${short(postIn(e).text)}${note}`
    },
    icon: 'edit',
  },
  /** { posts: { id, now }[], accounts: { id, fans, likes, carry? }[] }：時間過去，數字長了（寫改完的值） */
  numbers_grew: {
    reduce(state, e) {
      for (const x of e.payload.posts as { id: string; now: Numbers }[]) {
        const p = slice(state).posts.find((y) => y.id === x.id)
        if (p) p.now = clone(x.now)
      }
      for (const x of e.payload.accounts as { id: string; fans: number; likes: number; carry?: number }[]) {
        const a = byId(state, x.id)
        if (a) Object.assign(a, { fans: x.fans, likes: x.likes, ...(x.carry !== undefined ? { carry: x.carry } : {}) })
      }
    },
    hidden: true,
  },
  /** { id, account, was, changes, post }：玩家改貼文。was 是改之前的內文，post 是改完的整條 */
  post_edited: {
    reduce(state, e) {
      const p = postAt(state, e.payload)
      if (p) Object.assign(p, clone(e.payload.changes as Partial<Post>))
      else if (byId(state, e.payload.account)) slice(state).posts.push({ ...clone(postIn(e)), at: Math.min(postIn(e).at, state.time) })
    },
    summary: (e) => `改了貼文：${short(postIn(e).text)}`,
    icon: 'edit',
  },
  /** { id, account, was, post }：玩家刪貼文。漲過的粉絲留著 */
  post_deleted: {
    reduce(state, e) {
      const target = postAt(state, e.payload)
      if (target) slice(state).posts = slice(state).posts.filter((p) => p.id !== target.id)
    },
    summary: (e) => `刪掉貼文：${short(postIn(e).text)}`,
    icon: 'trash',
  },
  /** { post, comment }：主角在自己貼文下的留言 */
  post_commented: {
    reduce(state, e) {
      const p = slice(state).posts.find((x) => x.id === e.payload.post)
      const c = e.payload.comment as Comment
      if (p && !p.comments.some((x) => x.id === c.id)) p.comments = [...p.comments, clone(c)].slice(-COMMENTS_MAX)
    },
    hidden: true,
  },
  /** { post, comments, wrote }：寫出來的留言 */
  comments_added: {
    reduce(state, e) {
      const p = slice(state).posts.find((x) => x.id === e.payload.post)
      if (!p) return
      const fresh = (e.payload.comments as Comment[]).filter((c) => !p.comments.some((x) => x.id === c.id))
      p.comments = [...p.comments, ...clone(fresh)].slice(-COMMENTS_MAX)
      p.wrote = Number(e.payload.wrote)
    },
    hidden: true,
  },
  /** { preview } */
  preview_saved: { reduce: (state, e) => void (slice(state).preview = clone(e.payload.preview as Preview)), hidden: true },
}
