// 開帳號、發文、連結、玩家改刪、便宜呼叫的存回、正文記的帳號與平台、給直播用的系統指令。

import { clipText, MINUTES_PER_DAY, nameKey, stableUnit, type CommandHandler, type ModuleContext, type ValidationResult } from '../../../kernel'
import { dataOf } from './data'
import {
  accountOf,
  accountsOn,
  crossed,
  findPlatform,
  goalOf,
  installedIds,
  invitedTo,
  isStopped,
  nowOf,
  patchFor,
  platformOf,
  standingOf,
  stateOf,
  transfer,
  type Platform,
} from './logic'
import { BIO_MAX, COMMENT_MAX, NAME_MAX, NOW_MAX, POST_TEXT_MAX, REGULARS_MAX, TAG_MAX, TAGS_MAX, WHO_MAX, type Account, type Comment, type Crossed, type Fit, type Post, type Preview } from './types'

const OK: ValidationResult = { ok: true }
const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })

/** 照字元切（不切壞代理對；ADR 0021） */
export const cut = (s: string, max: number): string => [...s].slice(0, max).join('')
export const str = (v: unknown, max: number): string => (typeof v === 'string' ? cut(v.trim(), max) : '')
const given = (v: unknown) => v !== undefined && v !== null
const yes = (v: unknown) => v === true || v === 'true'
const no = (v: unknown) => v === false || v === 'false'

/** 0 以上的整數（文字可以帶千分位、「萬」「w」「k」：「1.2萬」＝12000）；換算不出整數的 undefined */
function count(v: unknown): number | undefined {
  let n = typeof v === 'number' ? v : NaN
  const m = typeof v === 'string' ? /^(\d+(?:\.\d+)?)(萬|万|w|k)?$/i.exec(v.replace(/[,，\s]/g, '')) : null
  if (m) {
    const unit = m[2]?.toLowerCase()
    n = Number(m[1]) * (unit === 'k' ? 1000 : unit ? 10000 : 1)
    if (unit) n = Math.round(n)
  }
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined
}

/** 陣列，或一串字（空白、頓號、逗號、# 分開） */
export function tagsOf(v: unknown): string[] {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s、,，#＃]+/) : []
  return [...new Set(list.map((t) => (typeof t === 'string' ? cut(t.replace(/^[#＃\s]+/, '').trim(), TAG_MAX) : '')).filter(Boolean))].slice(0, TAGS_MAX)
}

export const gradeOf = (v: unknown, fallback = 1): number => (Number.isFinite(Number(v)) && given(v) ? Math.min(5, Math.max(1, Math.round(Number(v)))) : fallback)

/** 正文記出來的東西：id 用「輪次＋名稱」組，不用序號。重生成、再記一次是同一輪，id 一樣，玩家之後在畫面上做的事接得上 */
export const turnId = (ctx: ModuleContext, prefix: string, key: string): string => `${prefix}${ctx.state.turn}-${Math.floor(stableUnit(0, key) * 36 ** 6).toString(36)}`

const newAccount = (ctx: ModuleContext, platform: string, name: string, id = `pa${ctx.state.nextSeq}`): Account => ({ id, platform, name, fans: 0, likes: 0, warns: [], regulars: [], at: ctx.state.time })

const sameName = (ctx: ModuleContext, platform: string, name: string) => accountsOn(ctx, platform).find((a) => nameKey(a.name) === nameKey(name))

// ---- 開帳號 ----

function openCheck(ctx: ModuleContext, params: Record<string, unknown>): ValidationResult {
  const p = findPlatform(ctx, params.platform)
  if (!p) return reject('沒有這個平台')
  if (p.in) return reject('這個平台不用另外開帳號')
  if (!invitedTo(ctx, p)) return reject('需要邀請碼')
  return str(params.name, NAME_MAX) ? OK : reject('要取一個名字')
}

function open(ctx: ModuleContext, params: Record<string, unknown>): { account: Account; platform: Platform; fresh: boolean } {
  const platform = findPlatform(ctx, params.platform)!
  const name = str(params.name, NAME_MAX)
  const old = sameName(ctx, platform.id, name)
  if (old) return { account: old, platform, fresh: false }
  const bio = str(params.bio, BIO_MAX)
  const account = { ...newAccount(ctx, platform.id, name), ...(bio ? { bio } : {}) }
  ctx.emit('account_opened', { account })
  return { account, platform, fresh: true }
}

// ---- 發文 ----

/** 從畫面發一則花的時間 */
const POST_MINUTES = 10

interface Draft {
  text: string
  tags: string[]
  photo?: string
  level: number
  fit: Fit
  /** 看過效果（不是退路估的） */
  previewed: boolean
}

function publish(ctx: ModuleContext, a: Account, d: Draft, app: boolean): Crossed {
  const id = `pp${ctx.state.nextSeq}`
  const c = crossed(ctx, a, d.level, { when: 'post', previewed: d.previewed })
  const made = goalOf(ctx, a, { id, level: d.level, fit: d.fit, photo: d.photo })
  const goal = c.stop ? { views: 0, likes: 0, comments: 0, saves: 0, fans: 0 } : made.goal
  const now = nowOf(goal, 0)
  const post: Post = {
    id,
    account: a.id,
    at: ctx.state.time,
    text: d.text,
    tags: d.tags,
    ...(d.photo ? { photo: d.photo } : {}),
    level: d.level,
    fit: d.fit,
    goal,
    now,
    ...(made.burst && !c.stop ? { burst: true as const } : {}),
    ...(c.stop ? { removed: true as const } : {}),
    comments: [],
    wrote: 0,
    turn: ctx.state.turn,
    ...(app ? { app: true as const } : {}),
  }
  const link = transfer(ctx, a, now.fans)
  ctx.emit('post_published', {
    post,
    // 畫面上發的套到每個分支：帳號是那一輪正文記的、那個分支還沒有時照這份補上
    ...(app ? { account: structuredClone(a) } : {}),
    minutes: app ? POST_MINUTES : 0,
    ...(c.text ? { note: c.text } : {}),
    ...(c.warn || c.stop ? { standing: patchFor(ctx, a, c, '貼文的尺度') } : {}),
    ...(link ? { link } : {}),
  })
  return c
}

const photoLevel = (ctx: ModuleContext, photo?: string) => (photo ? ctx.query<{ level: number }>('photos.get', photo)?.level : undefined)

/** 用不用「看看效果」的數字：帳號、照片、文案都和上一次看的一樣才算看過 */
function draftOf(ctx: ModuleContext, a: Account, params: Record<string, unknown>): Draft {
  const text = str(params.text, POST_TEXT_MAX)
  const photo = str(params.photo, 80) || undefined
  const seen = stateOf(ctx).preview
  const match = seen && seen.account === a.id && (seen.photo ?? '') === (photo ?? '') && seen.text.trim() === text ? seen : undefined
  return {
    text,
    tags: tagsOf(params.tags),
    ...(photo ? { photo } : {}),
    level: match ? match.level : gradeOf(photoLevel(ctx, photo)),
    fit: match ? match.fit : 1,
    previewed: !!match && !match.guess,
  }
}

const stoppedReason = (ctx: ModuleContext, a: Account) => (isStopped(ctx, a) ? `帳號${standingOf(ctx, a).text}` : undefined)

/** 用說的發文要發到哪個帳號。skip：那個平台不能發文（交給正文，不算拒絕） */
function saidTarget(ctx: ModuleContext, params: Record<string, unknown>): { skip: true } | { reason: string } | { account: Account; platform: Platform } {
  const named = accountOf(ctx, params.account)
  const all = stateOf(ctx).accounts
  const platform = named
    ? platformOf(ctx, named.platform)
    : (findPlatform(ctx, params.platform ?? params.account) ?? (!params.platform && all.length === 1 ? platformOf(ctx, all[0]!.platform) : undefined))
  if (!platform) return { reason: '沒有這個平台' }
  if (platform.in || !platform.post) return { skip: true }
  const list = accountsOn(ctx, platform.id)
  const account = named ?? list.find((a) => !isStopped(ctx, a)) ?? list[0]
  return account ? { account, platform } : { reason: `在${platform.name}還沒有帳號` }
}

// ---- 共用的檢查 ----

const needAccount = (ctx: ModuleContext, id: unknown): ValidationResult => (accountOf(ctx, id) ? OK : reject('沒有這個帳號'))
const postOf = (ctx: ModuleContext, id: unknown) => stateOf(ctx).posts.find((p) => p.id === id)
const needPost = (ctx: ModuleContext, id: unknown): ValidationResult => (postOf(ctx, id) ? OK : reject('沒有這一則'))

/** 這一輪引擎改過這個帳號的粉絲嗎（畫面上做的不算） */
const touched = (ctx: ModuleContext, id: string) =>
  ctx.state.events.some(
    (e) =>
      e.turn === ctx.state.turn &&
      !e.manual &&
      ((e.type === 'numbers_grew' && (e.payload.accounts as { id: string }[]).some((a) => a.id === id)) ||
        (e.type === 'post_published' && (e.payload.post as Post).account === id) ||
        (e.type === 'fans_added' && e.payload.account === id)),
  )

/** 正文指的是哪個帳號：id（寫在 account 也收），其次平台加名字（含玩家改名之前的） */
function recorded(ctx: ModuleContext, params: Record<string, unknown>): Account | undefined {
  const byId = accountOf(ctx, params.id) ?? accountOf(ctx, params.account)
  if (byId) return byId
  const p = findPlatform(ctx, params.platform)
  const key = nameKey(str(params.name, NAME_MAX))
  return p && key ? accountsOn(ctx, p.id).find((a) => nameKey(a.name) === key || nameKey(a.was ?? '') === key) : undefined
}

// ---- 指令 ----

export const app = (c: Omit<CommandHandler, 'tier' | 'sources' | 'app' | 'unlisted'>): CommandHandler => ({ tier: 1, sources: ['ui'], app: true, unlisted: true, ...c })
export const instant = (c: Omit<CommandHandler, 'tier' | 'sources' | 'instant' | 'unlisted'>): CommandHandler => ({ tier: 1, sources: ['ui'], instant: true, unlisted: true, ...c })
const system = (c: Omit<CommandHandler, 'tier' | 'sources' | 'unlisted'>): CommandHandler => ({ tier: 1, sources: ['system'], unlisted: true, ...c })

const OPEN_PARAMS = { platform: '平台名稱', name: '帳號名', bio: '簡介（可省略）' }

export const platformCommands: CommandHandler[] = [
  app({
    type: 'open_account',
    label: '開帳號',
    description: '在平台上開一個帳號',
    params: OPEN_PARAMS,
    validate: (ctx, cmd) => openCheck(ctx, cmd.params),
    resolve: (ctx, cmd) => void open(ctx, cmd.params),
  }),
  {
    type: 'open_account_said',
    tier: 1,
    label: '開帳號',
    description: '主角說要開一個帳號',
    sources: ['intent'],
    // 用法由片段 platform.intent 說明
    unlisted: true,
    params: OPEN_PARAMS,
    validate: (ctx, cmd) => openCheck(ctx, cmd.params),
    resolve(ctx, cmd, out) {
      const r = open(ctx, cmd.params)
      if (r.fresh) out.facts.push(`主角在${r.platform.name}開了帳號「${r.account.name}」`)
    },
  },
  app({
    type: 'publish_post',
    label: '發文',
    description: '發一則貼文',
    params: { account: '帳號 id', text: '文案', tags: '標籤', photo: '相簿的照片或影片 id' },
    validate(ctx, cmd) {
      const a = accountOf(ctx, cmd.params.account)
      if (!a) return reject('沒有這個帳號')
      if (!platformOf(ctx, a.platform)?.post) return reject('這個平台不能發文')
      const stopped = stoppedReason(ctx, a)
      if (stopped) return reject(stopped)
      const photo = str(cmd.params.photo, 80)
      if (photo && !ctx.query('photos.get', photo)) return reject('相簿裡沒有這一張')
      return photo || str(cmd.params.text, POST_TEXT_MAX) ? OK : reject('要寫點什麼，或選一張照片')
    },
    resolve(ctx, cmd) {
      const a = accountOf(ctx, cmd.params.account)!
      publish(ctx, a, draftOf(ctx, a, cmd.params), true)
    },
  }),
  {
    type: 'post_said',
    tier: 1,
    label: '發文',
    description: '主角說要把東西發出去',
    sources: ['intent'],
    judged: true,
    unlisted: true,
    params: { account: '帳號 id（可省略）', platform: '平台名稱', text: '發了什麼', level: '尺度 1–5' },
    validate(ctx, cmd) {
      if (!str(cmd.params.text, POST_TEXT_MAX)) return reject('沒有寫發什麼')
      const t = saidTarget(ctx, cmd.params)
      if ('skip' in t) return OK
      if ('reason' in t) return reject(t.reason)
      const stopped = stoppedReason(ctx, t.account)
      return stopped ? reject(stopped) : OK
    },
    resolve(ctx, cmd, out) {
      const t = saidTarget(ctx, cmd.params)
      if (!('account' in t)) return
      const text = str(cmd.params.text, POST_TEXT_MAX)
      const c = publish(ctx, t.account, { text, tags: [], level: gradeOf(cmd.params.level), fit: 1, previewed: false }, false)
      out.facts.push(`主角在${t.platform.name}（帳號「${t.account.name}」）發了一則：「${clipText(text, 60)}」${c.text ? `；${c.text}` : ''}`)
      ctx.emit('time_advanced', { minutes: POST_MINUTES })
    },
  },
  app({
    type: 'set_link',
    label: '簡介的連結',
    description: '簡介放自己另一個帳號的連結',
    params: { account: '帳號 id', link: '另一個帳號 id（空的是拿掉）' },
    validate(ctx, cmd) {
      const a = accountOf(ctx, cmd.params.account)
      if (!a) return reject('沒有這個帳號')
      const link = str(cmd.params.link, 80)
      if (!link) return OK
      if (link === a.id) return reject('不能連到自己')
      return needAccount(ctx, link)
    },
    resolve(ctx, cmd) {
      const a = accountOf(ctx, cmd.params.account)!
      const link = accountOf(ctx, cmd.params.link)?.id
      if (link !== a.link) ctx.emit('account_linked', { id: a.id, ...(link ? { link } : {}) })
    },
  }),

  instant({
    type: 'edit_account',
    label: '改帳號',
    description: '改帳號的名字、簡介、近況、粉絲、狀態',
    params: { account: '帳號 id', name: '名字', bio: '簡介', now: '近況', fans: '粉絲', stopped: 'false 是恢復正常' },
    validate(ctx, cmd) {
      const p = cmd.params
      if (!accountOf(ctx, p.account)) return reject('沒有這個帳號')
      if (given(p.name) && !str(p.name, NAME_MAX)) return reject('要取一個名字')
      return given(p.fans) && count(p.fans) === undefined ? reject('粉絲要是 0 以上的整數') : OK
    },
    resolve(ctx, cmd) {
      const a = accountOf(ctx, cmd.params.account)!
      const p = cmd.params
      const changes: Record<string, unknown> = {}
      const text = (key: 'name' | 'bio' | 'now', max: number) => {
        if (!given(p[key])) return
        const v = str(p[key], max)
        if (v !== (a[key] ?? '')) changes[key] = v || null
      }
      text('name', NAME_MAX)
      text('bio', BIO_MAX)
      text('now', NOW_MAX)
      if (given(p.fans) && count(p.fans) !== a.fans) changes.fans = count(p.fans)
      if (no(p.stopped) && (a.stopped || a.limitedUntil || a.warns.length)) changes.stopped = false
      else if (yes(p.stopped) && !isStopped(ctx, a)) changes.stopped = { until: ctx.state.time + dataOf(ctx.world).rules.stopDays * MINUTES_PER_DAY, why: '停用', since: ctx.state.time }
      if (!Object.keys(changes).length) return
      const after = structuredClone(a) as Account & Record<string, unknown>
      for (const [k, v] of Object.entries(changes)) {
        if (k === 'stopped' && v === false) {
          delete after.stopped
          delete after.limitedUntil
          after.warns = []
        } else if (v === null) delete after[k]
        else after[k] = v
      }
      if (a.told) after.was = a.was ?? a.name
      ctx.emit('account_edited', { id: a.id, platform: a.platform, name: a.name, changes, account: after })
    },
  }),
  instant({
    type: 'delete_account',
    label: '刪帳號',
    description: '刪掉一個帳號',
    params: { account: '帳號 id' },
    validate: (ctx, cmd) => needAccount(ctx, cmd.params.account),
    resolve(ctx, cmd) {
      const a = accountOf(ctx, cmd.params.account)!
      ctx.emit('account_deleted', { id: a.id, platform: a.platform, name: a.name, account: structuredClone(a) })
    },
  }),
  instant({
    type: 'edit_post',
    label: '改貼文',
    description: '改貼文的內文與標籤',
    params: { post: '貼文 id', text: '內文', tags: '標籤' },
    validate(ctx, cmd) {
      const post = postOf(ctx, cmd.params.post)
      if (!post) return reject('沒有這一則')
      return given(cmd.params.text) && !str(cmd.params.text, POST_TEXT_MAX) && !post.photo ? reject('要寫點什麼') : OK
    },
    resolve(ctx, cmd) {
      const post = postOf(ctx, cmd.params.post)!
      const changes: Partial<Post> = {
        ...(given(cmd.params.text) ? { text: str(cmd.params.text, POST_TEXT_MAX) } : {}),
        ...(given(cmd.params.tags) ? { tags: tagsOf(cmd.params.tags) } : {}),
      }
      if (Object.entries(changes).every(([k, v]) => JSON.stringify(post[k as keyof Post]) === JSON.stringify(v))) return
      ctx.emit('post_edited', { id: post.id, account: post.account, was: post.text, changes, post: { ...structuredClone(post), ...changes } })
    },
  }),
  instant({
    type: 'delete_post',
    label: '刪貼文',
    description: '刪掉一則貼文',
    params: { post: '貼文 id' },
    validate: (ctx, cmd) => needPost(ctx, cmd.params.post),
    resolve(ctx, cmd) {
      const post = postOf(ctx, cmd.params.post)!
      ctx.emit('post_deleted', { id: post.id, account: post.account, was: post.text, post: structuredClone(post) })
    },
  }),

  app({
    type: 'comment_own',
    label: '留言',
    description: '在自己的貼文下留言',
    params: { post: '貼文 id', text: '內容', to: '回覆哪一則' },
    validate(ctx, cmd) {
      const post = postOf(ctx, cmd.params.post)
      if (!post || post.removed) return reject('沒有這一則')
      return str(cmd.params.text, COMMENT_MAX) ? OK : reject('要寫點什麼')
    },
    resolve(ctx, cmd) {
      const post = postOf(ctx, cmd.params.post)!
      const to = post.comments.find((c) => c.id === cmd.params.to)
      const text = str(cmd.params.text, COMMENT_MAX)
      const comment: Comment = { id: `pc${ctx.state.nextSeq}`, who: accountOf(ctx, post.account)?.name ?? '', text: to ? `回覆 ${to.who}：${text}` : text, me: true, at: ctx.state.time }
      ctx.emit('post_commented', { post: post.id, comment })
    },
  }),
  app({
    type: 'comments_written',
    description: '貼文底下的留言寫好了',
    params: { post: '貼文 id', items: '寫好的留言' },
    validate: (ctx, cmd) => (postOf(ctx, cmd.params.post) && Array.isArray(cmd.params.items) && cmd.params.items.length ? OK : reject('沒有要存的留言')),
    resolve(ctx, cmd) {
      const post = postOf(ctx, cmd.params.post)!
      const seq = ctx.state.nextSeq
      const comments = (cmd.params.items as { who?: unknown; text?: unknown }[]).flatMap((x, i): Comment[] => {
        const who = str(x?.who, WHO_MAX)
        const text = str(x?.text, COMMENT_MAX)
        return who && text ? [{ id: `pc${seq}-${i}`, who, text, at: ctx.state.time }] : []
      })
      ctx.emit('comments_added', { post: post.id, comments, wrote: post.now.likes })
    },
  }),
  app({
    type: 'preview_written',
    description: '看過貼文的效果了',
    params: { account: '帳號 id', photo: '照片 id', text: '文案', items: '看的結果' },
    validate(ctx, cmd) {
      const x = (Array.isArray(cmd.params.items) ? cmd.params.items[0] : undefined) as { level?: unknown } | undefined
      return accountOf(ctx, cmd.params.account) && Number.isFinite(x?.level) ? OK : reject('沒有看到什麼')
    },
    resolve(ctx, cmd) {
      const x = (cmd.params.items as { level: number; fit?: number; tags?: unknown; text?: unknown; guess?: unknown }[])[0]!
      const photo = str(cmd.params.photo, 80)
      const tags = tagsOf(x.tags)
      const preview: Preview = {
        account: accountOf(ctx, cmd.params.account)!.id,
        ...(photo ? { photo } : {}),
        text: str(cmd.params.text, POST_TEXT_MAX) || str(x.text, POST_TEXT_MAX),
        level: gradeOf(x.level),
        fit: ([0, 1, 2] as const).find((f) => f === x.fit) ?? 1,
        tags: tags.length ? tags : tagsOf(cmd.params.tags),
        ...(x.guess ? { guess: true as const } : {}),
      }
      ctx.emit('preview_saved', { preview })
    },
  }),

  app({
    type: 'install_app',
    label: '下載',
    description: '下載一個平台的 App',
    params: { platform: '平台 id' },
    validate(ctx, cmd) {
      const p = findPlatform(ctx, cmd.params.platform)
      if (!p || p.in) return reject('沒有這個 App')
      return invitedTo(ctx, p) ? OK : reject('需要邀請碼')
    },
    resolve(ctx, cmd) {
      const p = findPlatform(ctx, cmd.params.platform)!
      if (!installedIds(ctx).includes(p.id)) ctx.emit('app_installed', { id: p.id })
    },
  }),

  {
    type: 'record_account',
    tier: 1,
    description: '照正文記下帳號的處境',
    sources: ['extraction'],
    // 用法由片段 platform.extraction 說明
    unlisted: true,
    params: { id: '帳號 id', platform: '平台名稱', name: '帳號名', now: '現在的處境', fans: '新的粉絲總數', stopped: '停用寫 true、恢復寫 false' },
    validate(ctx, cmd) {
      if (recorded(ctx, cmd.params)) return OK
      return findPlatform(ctx, cmd.params.platform) && str(cmd.params.name, NAME_MAX) ? OK : reject('沒有這個帳號')
    },
    resolve(ctx, cmd) {
      const p = cmd.params
      const a = recorded(ctx, p)
      const now = str(p.now, NOW_MAX)
      const fans = count(p.fans)
      // 有寫但換算不出來：其他的照記，粉絲數說一句
      if (given(p.fans) && fans === undefined && String(p.fans).trim())
        ctx.emit('account_fans_unread', { text: clipText(String(p.fans), 20) })
      const stop = () => ({ until: ctx.state.time + dataOf(ctx.world).rules.stopDays * MINUTES_PER_DAY, why: now || '被停用', since: ctx.state.time })
      const { turn } = ctx.state
      if (a) {
        // 這一輪記出來、玩家已經在畫面上動過的（重生成、再記一次：事件帶著整個帳號先套用了）：以玩家的為準
        if (a.told && a.turn === turn && ctx.state.events.some((e) => e.manual && (e.payload.account as Partial<Account> | undefined)?.id === a.id)) return
        const name = str(p.name, NAME_MAX)
        const changes: Record<string, unknown> = {
          ...(name && name !== a.name && name !== a.was && (p.id === a.id || p.account === a.id) ? { name } : {}),
          ...(now && now !== a.now ? { now } : {}),
          ...(fans !== undefined && fans !== a.fans && !touched(ctx, a.id) ? { fans } : {}),
          // 永久停用的（合約結束帳號歸公司）正文寫恢復也不收；玩家自己改照收
          ...(yes(p.stopped) && !isStopped(ctx, a) ? { stopped: stop() } : no(p.stopped) && a.stopped && a.stopped.until !== null ? { stopped: null } : {}),
        }
        if (!Object.keys(changes).length) return
        const before = Object.fromEntries(Object.keys(changes).map((k) => [k, structuredClone((a as unknown as Record<string, unknown>)[k] ?? null)]))
        ctx.emit('account_recorded', { id: a.id, platform: a.platform, name: a.name, changes, before })
        return
      }
      const platform = findPlatform(ctx, p.platform)!
      const name = str(p.name, NAME_MAX)
      // 這一輪記出來、玩家刪掉的不再開
      const deleted = ctx.state.events.some((e) => {
        const d = e.manual && e.type === 'account_deleted' ? (e.payload.account as Account) : undefined
        return d?.told && d.turn === turn && d.platform === platform.id && nameKey(d.was ?? d.name) === nameKey(name)
      })
      if (platform.in || deleted) return
      const account: Account = {
        ...newAccount(ctx, platform.id, name, turnId(ctx, 'pa', `${platform.id}/${nameKey(name)}`)),
        ...(now ? { now } : {}),
        ...(fans !== undefined ? { fans } : {}),
        ...(yes(p.stopped) ? { stopped: stop() } : {}),
        told: true,
        turn,
      }
      ctx.emit('account_opened', { account })
    },
  },
  {
    type: 'know_platform',
    tier: 1,
    description: '正文裡聽說了一個平台、拿到邀請碼',
    sources: ['extraction'],
    unlisted: true,
    params: { name: '平台名稱', description: '一句話', invited: '拿到邀請碼寫 true' },
    validate: (_ctx, cmd) => (str(cmd.params.name, NAME_MAX) ? OK : reject('沒有寫是什麼平台')),
    resolve(ctx, cmd) {
      const name = str(cmd.params.name, NAME_MAX)
      const st = stateOf(ctx)
      const p = findPlatform(ctx, name)
      if (p) {
        // 清單上、要邀請碼的才有新的事可記；其他已經在應用商店裡了
        if (p.get !== 'invite' || installedIds(ctx).includes(p.id)) return
        const heard = !st.heard.includes(p.id)
        const invited = yes(cmd.params.invited) && !st.invited.includes(p.id)
        if (heard || invited) ctx.emit('platform_known', { id: p.id, ...(heard ? { heard } : {}), ...(invited ? { invited } : {}) })
        return
      }
      const id = turnId(ctx, 'pf', nameKey(name))
      const description = str(cmd.params.description, NOW_MAX)
      ctx.emit('platform_known', { id, custom: { id, name, ...(description ? { description } : {}) }, heard: true })
    },
  },

  // ---- 給直播用 ----

  system({
    type: 'add_fans',
    description: '帳號漲粉（照數字加）',
    params: { account: '帳號 id', n: '幾個', live: '這是直播', members: '直播間報過的訂閱人數' },
    validate: (ctx, cmd) => (accountOf(ctx, cmd.params.account) && Number.isInteger(cmd.params.n) ? OK : reject('沒有這個帳號')),
    resolve(ctx, cmd) {
      const a = accountOf(ctx, cmd.params.account)!
      const n = cmd.params.n as number
      const link = transfer(ctx, a, n)
      ctx.emit('fans_added', {
        account: a.id,
        n,
        ...(yes(cmd.params.live) ? { live: true } : {}),
        ...(count(cmd.params.members) !== undefined ? { members: count(cmd.params.members) } : {}),
        ...(link ? { link } : {}),
      })
    },
  }),
  system({
    type: 'note_regulars',
    description: '記下常來的人',
    params: { account: '帳號 id', regulars: '{ name, npc? } 的清單' },
    validate: (ctx, cmd) => (accountOf(ctx, cmd.params.account) && Array.isArray(cmd.params.regulars) ? OK : reject('沒有這個帳號')),
    resolve(ctx, cmd) {
      const a = accountOf(ctx, cmd.params.account)!
      const list = a.regulars.map((r) => ({ ...r }))
      for (const x of cmd.params.regulars as { name?: unknown; npc?: unknown }[]) {
        const name = str(x?.name, WHO_MAX)
        if (!name) continue
        const old = list.find((r) => r.name === name)
        const npc = str(x.npc, 80)
        if (old) Object.assign(old, { last: ctx.state.time, times: old.times + 1, ...(npc ? { npc } : {}) })
        else list.push({ name, last: ctx.state.time, times: 1, ...(npc ? { npc } : {}) })
      }
      // 滿了留最常來、最近來過的
      const kept = list.sort((x, y) => y.times - x.times || y.last - x.last).slice(0, REGULARS_MAX)
      ctx.emit('regulars_noted', { account: a.id, regulars: kept })
    },
  }),
  system({
    type: 'add_warn',
    description: '帳號記一次警告',
    params: { account: '帳號 id', why: '原因' },
    validate: (ctx, cmd) => needAccount(ctx, cmd.params.account),
    resolve(ctx, cmd) {
      const a = accountOf(ctx, cmd.params.account)!
      const why = str(cmd.params.why, NOW_MAX) || '警告'
      ctx.emit('account_warned', { id: a.id, why, standing: patchFor(ctx, a, { warn: true }, why) })
    },
  }),
  system({
    type: 'stop_account',
    description: '停用帳號',
    params: { account: '帳號 id', why: '原因' },
    validate: (ctx, cmd) => needAccount(ctx, cmd.params.account),
    resolve(ctx, cmd) {
      const a = accountOf(ctx, cmd.params.account)!
      const why = str(cmd.params.why, NOW_MAX) || '停用'
      ctx.emit('account_stopped', { id: a.id, standing: patchFor(ctx, a, { stop: true }, why) })
    },
  }),
]
