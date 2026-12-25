// 畫面：貢獻給平台 App 的頁（推薦、關注、同城、直播中、私訊、一則貼文）、通知。只讀。
// 朋友圈的頁在 circle.ts。分頁的名稱是固定的幾個詞，平台的名稱來自資料。

import { type AppBlock, type AppCard, type AppComment, type AppRow, type ModuleContext, type Notice } from '../../../kernel'
import { circlePage, circlePlatform } from './circle'
import { dataOf } from './data'
import {
  ago,
  drawOf,
  hasFeed,
  inFollow,
  installed,
  likesOf,
  myName,
  otherOf,
  personName,
  platformOf,
  platforms,
  seedOf,
  shortTime,
  stateOf,
  tabSeeds,
  unfollowedUnwritten,
  unit,
  walkFans,
} from './logic'
import { FIXED_MAX, recipeFor, type SheetParams } from './sheet'
import { BATCH_MAX, type Dm, type Other, type PageValue, type Platform, type Seed } from './types'

/** 付費平台上這一則鎖著要多少（三則一則；同城的不鎖）；沒鎖是 undefined */
export function lockPrice(ctx: ModuleContext, seed: Seed): number | undefined {
  if (!ctx.has('economy') || seed.paid !== undefined || seed.tab === 'city' || seed.tab === 'circle') return undefined
  if (platformOf(ctx, seed.platform)?.paid?.needs !== 'post' || unit(ctx, `lock:${seed.id}`) >= 1 / 3) return undefined
  return 18 + Math.floor(unit(ctx, `price:${seed.id}`) * 71)
}

const draw = (d: ReturnType<typeof drawOf>) => (d ? { draw: d } : {})

/** 一則貼文的卡片。還沒存的路人（keep）按任何鍵之前介面先存起來 */
export function cardOf(ctx: ModuleContext, seed: Seed, other: Other | undefined, keep = false): AppCard {
  const price = lockPrice(ctx, seed)
  const money = price === undefined ? '' : (ctx.query<string>('economy.format', price) ?? `${price} 元`)
  const pic = price !== undefined ? { scene: seed.pic || 'other', text: '付費內容' } : seed.pic ? { scene: seed.pic, text: seed.picText ?? '', ...draw(drawOf(ctx, seed, other?.npc)) } : undefined
  const id = seed.id
  return {
    id,
    who: { name: other?.name ?? '匿名' },
    at: ago(ctx, seed.at),
    text: seed.text ?? '',
    ...(seed.tags?.length ? { tags: seed.tags } : {}),
    ...(pic ? { pic } : {}),
    counts: { like: likesOf(ctx, seed, other?.fans ?? 0), ...(seed.comments?.length ? { comment: seed.comments.length } : {}) },
    ...(seed.liked ? { liked: true as const } : {}),
    ...(price !== undefined ? { locked: { label: `解鎖 ${money}`, run: 'app' as const, command: 'unlock_post', params: { id } } } : {}),
    ...(keep ? { keep: { command: 'keep_post', params: { seed, other } } } : {}),
    open: { page: 'read', id },
    buttons: [
      { label: seed.liked ? '已讚' : '讚', run: 'app', command: 'like_post', params: { id } },
      ...(other ? [{ label: other.followed ? '取消追蹤' : '追蹤', run: 'app' as const, command: 'follow_account', params: { id } }] : []),
      ...(seed.clue ? [{ label: seed.noted ? '記下了' : '記下來', run: 'app' as const, command: 'note_clue', params: { id }, ...(seed.noted ? { disabled: '記下了' } : {}) }] : []),
      ...(seed.want ? [{ label: '想買', run: 'say' as const, text: `想買${seed.want}` }] : []),
    ],
  }
}

const savedCard = (ctx: ModuleContext, seed: Seed) => cardOf(ctx, seed, otherOf(ctx, seed.who))

/** 資料裡寫好的幾則：這個平台一頁都沒寫過時墊在底下；存過的不再列 */
function starterCards(ctx: ModuleContext, p: Platform, tab: 'follow' | 'rec' | 'city'): AppCard[] {
  if (stateOf(ctx).pages[p.id] !== undefined) return []
  return dataOf(ctx.world)
    .starters.filter((s) => s.platform === p.id)
    .flatMap((s, i) => {
      const id = `s:${p.id}:start:${i}`
      if (s.tab !== tab || seedOf(ctx, id)) return []
      const other: Other = { id: `o:${id}`, platform: p.id, name: s.who, text: '', fans: walkFans(ctx, id) }
      const seed: Seed = { id, platform: p.id, who: other.id, tab, at: ctx.state.time, fact: s.text, text: s.text, tags: s.tags ?? [], pic: s.pic, picText: s.picText }
      return [cardOf(ctx, seed, other, true)]
    })
}

const tabsOf = (ctx: ModuleContext, p: Platform) => [
  { id: 'follow', label: '關注' },
  { id: 'home', label: '推薦' },
  { id: 'city', label: '同城' },
  ...(p.live && ctx.has('livestream') ? [{ id: 'onair', label: '直播中' }] : []),
]

const cardsBlock = (p: Platform, cards: AppCard[], params?: SheetParams, ahead?: boolean): AppBlock => ({
  kind: 'cards',
  layout: p.layout,
  cards,
  ...(params ? { more: { crowd: 'feed.page', params: { ...params }, ...(ahead ? { ahead: true as const } : {}) } } : {}),
  ...(!params && !cards.length ? { end: '還沒有東西' } : {}),
})

function homeBlock(ctx: ModuleContext, p: Platform): AppBlock {
  const written = stateOf(ctx)
    .seeds.filter((s) => s.platform === p.id && s.text !== undefined && (s.tab === 'rec' || (s.tab === 'follow' && !inFollow(ctx, otherOf(ctx, s.who)))))
    .reverse()
    .sort((a, b) => b.at - a.at)
  const cards = [...written.map((s) => savedCard(ctx, s)), ...starterCards(ctx, p, 'rec')]
  if (!recipeFor(ctx, p.id)) return cardsBlock(p, cards)
  const ids = unfollowedUnwritten(ctx, p.id)
    .slice(0, FIXED_MAX)
    .map((s) => s.id)
  return cardsBlock(p, cards, { platform: p.id, tab: 'rec', page: stateOf(ctx).pages[p.id] ?? 0, ids }, true)
}

/** 關注與同城：寫好的照列，沒寫的一次寫完 */
function listBlock(ctx: ModuleContext, p: Platform, tab: 'follow' | 'city'): AppBlock {
  const seeds = tabSeeds(ctx, p.id, tab)
  const written = seeds.filter((s) => s.text !== undefined)
  const ids = seeds
    .filter((s) => s.text === undefined)
    .slice(0, BATCH_MAX)
    .map((s) => s.id)
  const cards = [...written.map((s) => savedCard(ctx, s)), ...starterCards(ctx, p, tab)]
  return cardsBlock(p, cards, ids.length && recipeFor(ctx, p.id) ? { platform: p.id, tab, page: written.length, ids } : undefined)
}

function onairBlock(ctx: ModuleContext, p: Platform): AppBlock {
  const cards = ctx.gather<unknown>('feedLive', { platform: p.id }).flatMap((c) => (Array.isArray(c.value) ? (c.value as AppCard[]) : []))
  return { kind: 'cards', layout: 'rooms', cards, ...(cards.length ? {} : { end: '現在沒有人在播' }) }
}

function readPage(ctx: ModuleContext, p: Platform, id?: string): PageValue | null {
  const s = seedOf(ctx, id)
  if (!s || s.platform !== p.id || s.tab === 'circle' || s.text === undefined) return null
  const card = savedCard(ctx, s)
  delete card.open
  const comments: AppComment[] = (s.comments ?? []).map((c, i) => ({ id: `c${i}`, who: c.who, text: c.text, ...(c.me ? { me: true as const } : {}) }))
  const more = !comments.length ? { crowd: 'feed.comments', params: { id: s.id, n: 0 } } : s.comments!.at(-1)!.me ? { crowd: 'feed.reply', params: { id: s.id, n: comments.length } } : undefined
  const reply = myName(ctx, p.id)
    ? { label: '留言', run: 'app' as const, command: 'comment_post', params: { id: s.id }, ask: { param: 'text', label: '留言' } }
    : { label: '開帳號才能留言', run: 'go' as const, to: { key: p.id, page: 'me' } }
  return { title: '貼文', back: { key: p.id, page: 'home' }, blocks: [{ kind: 'post', card, comments, ...(more ? { more } : {}), reply }] }
}

// ---- 私訊 ----

const pending = (ctx: ModuleContext, platform: string): Dm[] => stateOf(ctx).dms.filter((d) => d.platform === platform && d.answered === undefined)

function dmPage(ctx: ModuleContext, p: Platform, id?: string): PageValue {
  const badge = pending(ctx, p.id).length
  const one = pending(ctx, p.id).find((d) => d.id === id)
  if (one) {
    const talk = one.text !== undefined
    const chat: AppBlock = {
      kind: 'chat',
      with: one.who ?? '陌生人',
      rounds: talk ? [{ at: shortTime(ctx, one.at), lines: [{ who: 'them', text: one.text! }] }] : [],
      ...(!talk
        ? { more: { crowd: 'feed.dm', params: { id: one.id } } }
        : ctx.has('phone')
          ? { send: { label: '回覆', run: 'app' as const, command: 'answer_dm', params: { id: one.id }, param: 'text', placeholder: '回他一句', to: { app: 'phone.messages', page: 'chat', id: one.who! } } }
          : { note: '回不了訊息' }),
    }
    return { title: one.who ?? '私訊', back: { key: p.id, page: 'dm' }, blocks: [chat], badge }
  }
  const rows: AppRow[] = stateOf(ctx)
    .dms.filter((d) => d.platform === p.id)
    .reverse()
    .sort((a, b) => b.at - a.at)
    .map((d): AppRow => {
      if (d.answered === undefined) return { id: d.id, title: d.who ?? '有人私訊你', ...(d.text ? { text: d.text } : {}), side: ago(ctx, d.at), badge: 1, open: { page: 'dm', id: d.id } }
      return { id: d.id, title: personName(ctx, d.answered), face: d.answered, side: ago(ctx, d.at), open: { app: 'phone.messages', page: 'chat', id: d.answered } }
    })
  return { title: '私訊', blocks: [rows.length ? { kind: 'rows', rows } : { kind: 'text', text: '還沒有私訊' }], badge }
}

export function platformPages(ctx: ModuleContext, arg: unknown): PageValue | null {
  const { platform, page, id } = (arg ?? {}) as { platform?: string; page?: string; id?: string }
  const p = platformOf(ctx, platform)
  if (!p || !page) return null
  if (p.in) return circlePlatform(ctx)?.id === p.id ? circlePage(ctx, page, id) : null
  if (page === 'dm') return p.chat ? dmPage(ctx, p, id) : null
  if (!hasFeed(p)) return null
  if (page === 'read') return readPage(ctx, p, id)
  const tabbed = (block: AppBlock): PageValue => ({ tabs: tabsOf(ctx, p), blocks: [block] })
  if (page === 'home') return tabbed(homeBlock(ctx, p))
  if (page === 'follow' || page === 'city') return tabbed(listBlock(ctx, p, page))
  return page === 'onair' && p.live && ctx.has('livestream') ? tabbed(onairBlock(ctx, p)) : null
}

/** 新的陌生私訊（還沒打開過的）：一個平台一則，不寫內容 */
export function dmNotices(ctx: ModuleContext): Notice[] {
  const ids = new Set(installed(ctx))
  return platforms(ctx)
    .filter((p) => ids.has(p.id))
    .flatMap((p) => {
      const last = pending(ctx, p.id)
        .filter((d) => d.text === undefined)
        .at(-1)
      return last ? [{ id: `dm:${p.id}:${last.id}`, app: `platform.app:${p.id}`, title: p.name, text: '有人私訊你', at: last.at, to: { key: p.id, page: 'dm' } }] : []
    })
}
