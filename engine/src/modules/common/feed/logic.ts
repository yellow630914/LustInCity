// 唯讀的查表與共用小工具：平台（查詢 platform.*）、別人的帳號、追蹤、認識的人、讚數、主角的稱呼。程式不寫平台的名稱。

import { type AppCard, calendarDate, clipText, formatWorldTime, MINUTES_PER_DAY, nameKey, stableUnit, type EntityRef, type GameTime, type ModuleContext } from '../../../kernel'
import { dataOf } from './data'
import { FEED_ID, TAG_MAX, TAGS_MAX, TEXT_MAX, type AccountDef, type FeedState, type Mine, type Other, type Platform, type Seed } from './types'

export const emptyState = (): FeedState => ({ others: [], seeds: [], dms: [], pages: {}, openings: [], used: { minutes: 0, mood: 0, notes: [], turn: 0 }, news: [] })
const EMPTY = emptyState()

export const stateOf = (ctx: ModuleContext): FeedState => ctx.slice<FeedState>(FEED_ID) ?? EMPTY

/** 這一局固定、和 key 有關的 [0, 1) */
export const unit = (ctx: ModuleContext, key: string) => stableUnit(ctx.state.seed, `feed:${key}`)
export const pickBy = <T>(ctx: ModuleContext, key: string, list: readonly T[]): T => list[Math.floor(unit(ctx, key) * list.length)]!

export const str = (v: unknown, max: number): string => (typeof v === 'string' ? [...v.trim()].slice(0, max).join('') : '')
/** 太長的內文切在最後一個句號（沒有就切在上限） */
export function cutText(v: unknown, max = TEXT_MAX): string {
  const t = typeof v === 'string' ? v.trim() : ''
  const head = str(t, max)
  if (head === t) return t
  const end = head.lastIndexOf('。')
  return end > 0 ? head.slice(0, end + 1) : head
}
export const tagsOf = (v: unknown): string[] =>
  [...new Set((Array.isArray(v) ? v : []).map((t) => str(typeof t === 'string' ? t.replace(/^[#＃\s]+/, '') : '', TAG_MAX)).filter(Boolean))].slice(0, TAGS_MAX)
/** 單子與資料的一欄：不換行、不混到分隔符號 */
export const cell = (t: string) => t.replace(/｜/g, '／').replace(/\s+/g, ' ').trim()
export const firstSentence = (t: string, max = 40) => clipText((t.trim().split(/[。！？!?\n]/)[0] ?? '').trim(), max)

// ---- 平台 ----

export const platforms = (ctx: ModuleContext): Platform[] => ctx.query<Platform[]>('platform.list') ?? []
export const platformOf = (ctx: ModuleContext, id: unknown): Platform | undefined => platforms(ctx).find((p) => p.id === id)
export const platformName = (ctx: ModuleContext, id: string) => platformOf(ctx, id)?.name ?? id
export const installed = (ctx: ModuleContext): string[] => ctx.query<string[]>('platform.installed') ?? []
/** 有自己的動態的平台：能發文或直播、不住在訊息 App 裡 */
export const hasFeed = (p: Platform | undefined): p is Platform => !!p && !p.in && !!(p.post || p.live)

/** 主角在這個平台（省略：全部）的帳號 */
export const myAccounts = (ctx: ModuleContext, platform?: string): Mine[] => ctx.query<Mine[]>('platform.accounts', platform) ?? []
export const myName = (ctx: ModuleContext, platform: string): string | undefined => myAccounts(ctx, platform)[0]?.name
export const stopped = (ctx: ModuleContext, a: Mine) => !!a.stopped && (a.stopped.until === null || a.stopped.until > ctx.state.time)

// ---- 人 ----

export const personName = (ctx: ModuleContext, id: string): string => ctx.query<string>('core.people.label', id) ?? id
export const active = (ctx: ModuleContext, id: string): boolean => ctx.query<boolean>('core.people.active', id) !== false
export const contacts = (ctx: ModuleContext): string[] => (ctx.has('phone') ? (ctx.query<string[]>('phone.contacts') ?? []) : [])
export const findPeople = (ctx: ModuleContext, ref: string): EntityRef[] => (ref ? (ctx.query<EntityRef[]>('core.people.find', ref) ?? []) : [])
export const isProtagonist = (ctx: ModuleContext, name: string): boolean => {
  const key = nameKey(name)
  return name === '主角' || name === 'pc' || !!ctx.query<boolean>('core.people.isProtagonist', name) || myAccounts(ctx).some((a) => nameKey(a.name) === key)
}
/** 不能給路人用的名字：主角、主角的帳號、認識的人 */
export const taken = (ctx: ModuleContext, name: string) => isProtagonist(ctx, name) || findPeople(ctx, name).length > 0
/** 正文記出來的東西：id 用「輪次＋名稱」組，不用序號。重生成、再記一次是同一輪，id 一樣，玩家之後在畫面上做的事接得上 */
export const turnId = (ctx: ModuleContext, prefix: string, key: string): string => `${prefix}${ctx.state.turn}-${Math.floor(stableUnit(0, key) * 36 ** 6).toString(36)}`
/**
 * 別人貼文的圖可不可以出圖、照什麼畫。鍵帶內容雜湊：貼文的 id 在讀檔、倒回、重生成之後可能換了內容。
 * 只有認識的人（by）發的、而且圖上拍得到他（me）才把人畫進去；其他只照圖說畫
 */
export function drawOf(ctx: ModuleContext, s: Seed, by: string | undefined): Pick<NonNullable<AppCard['pic']>, 'draw' | 'adult'> {
  if (!s.pic || !s.picText) return {}
  const scene = (ctx.query<{ id: string; name: string; adult?: boolean }[]>('photos.scenes') ?? []).find((x) => x.id === s.pic)
  const hash = Math.floor(stableUnit(0, JSON.stringify([s.pic, s.picText, s.text ?? ''])) * 36 ** 6).toString(36)
  const draw = { id: `${s.id}:${hash}`, at: s.at, ...(scene && scene.id !== 'other' ? { place: scene.name } : {}), ...(by && s.me ? { by } : {}) }
  return { draw, ...(scene?.adult ? { adult: true as const } : {}) }
}
export const walkName = (ctx: ModuleContext, key: string) => `用戶${1000 + Math.floor(unit(ctx, `walk:${key}`) * 9000)}`
/** 人物的描述第一句 */
export const describe = (ctx: ModuleContext, id: string): string => firstSentence((ctx.state.npcs[id] ?? ctx.world.characters[id])?.description ?? '', 80)
/** 最近三條筆記 */
export const notesOf = (ctx: ModuleContext, id: string): string[] => (ctx.query<{ text: string; secret?: true }[]>('core.people.facts', id) ?? []).slice(-3).map((f) => (f.secret ? `（主角不知道，不說出來）${f.text}` : f.text))
export const attitudeOf = (ctx: ModuleContext, id: string): string => (ctx.has('relations') ? (ctx.query<{ attitude?: string }>('relations.get', id)?.attitude ?? '') : '')

/** 給旁人的聲音的資料：主角的本名與稱呼換成帳號名（朋友在公開留言不叫本名） */
export function mask(ctx: ModuleContext, text: string, account: string | undefined): string {
  const pc = ctx.state.protagonist
  const names = [pc.name, ...(pc.aliases ?? [])].filter((n) => n.length >= 2)
  if (!account) return names.reduce((t, n) => t.split(n).join('主角'), text)
  // 帳號名本身含本名（工作室的「公司・主角名」）：帳號名原樣留著，其他地方的本名寫「主角」
  const to = names.some((n) => account.includes(n)) ? '主角' : account
  return names.reduce((t, n) => t.split(n).join(to), text.split(account).join('\u0000')).split('\u0000').join(account)
}

/** 認識的人：聯絡人，加上在場過的 */
export function acquaintances(ctx: ModuleContext): string[] {
  const seen = Object.values(ctx.state.npcs)
    .filter((n) => n.lastSeenTurn !== undefined)
    .map((n) => n.id)
  return [...new Set([...contacts(ctx), ...seen])].filter((id) => id !== 'pc' && active(ctx, id))
}

// ---- 別人的帳號 ----

const fromDef = (a: AccountDef): Other => ({ id: a.id, platform: a.platform, name: a.name, text: a.text, fans: a.fans, ...(a.npc ? { npc: a.npc } : {}) })

/** 世界資料的帳號（存檔裡改過的蓋上去），加上存檔裡自己的 */
export function others(ctx: ModuleContext): Other[] {
  const mine = new Map(stateOf(ctx).others.map((o) => [o.id, o]))
  const fixed = dataOf(ctx.world).accounts.map((a) => {
    const o = mine.get(a.id)
    mine.delete(a.id)
    return o ?? fromDef(a)
  })
  return [...fixed, ...mine.values()]
}
export const otherOf = (ctx: ModuleContext, id: string): Other | undefined => (id ? others(ctx).find((o) => o.id === id) : undefined)

/** 在「關注」裡：追蹤的，或是聯絡人的帳號 */
export const inFollow = (ctx: ModuleContext, o: Other | undefined): boolean => !!o && (!!o.followed || (!!o.npc && contacts(ctx).includes(o.npc)))

export const seedOf = (ctx: ModuleContext, id: unknown): Seed | undefined => stateOf(ctx).seeds.find((s) => s.id === id)

/** 一個分頁的種子，新的在前 */
export function tabSeeds(ctx: ModuleContext, platform: string, tab: 'follow' | 'city'): Seed[] {
  const map = new Map(others(ctx).map((o) => [o.id, o]))
  return stateOf(ctx)
    .seeds.filter((s) => s.platform === platform && (tab === 'city' ? s.tab === 'city' : (s.tab === 'follow' || s.tab === 'rec') && inFollow(ctx, map.get(s.who))))
    .reverse()
    .sort((a, b) => b.at - a.at)
}

/** 還沒追蹤的固定帳號發的、還沒寫的 */
export function unfollowedUnwritten(ctx: ModuleContext, platform: string): Seed[] {
  const map = new Map(others(ctx).map((o) => [o.id, o]))
  return stateOf(ctx)
    .seeds.filter((s) => s.platform === platform && s.tab === 'follow' && s.text === undefined && !inFollow(ctx, map.get(s.who)))
    .reverse()
    .sort((a, b) => b.at - a.at)
}

export const likesOf = (ctx: ModuleContext, seed: Seed, fans: number): number => Math.round((20 + fans * 0.04) * (0.3 + 1.7 * unit(ctx, `like:${seed.id}`))) + (seed.liked ? 1 : 0)
export const walkFans = (ctx: ModuleContext, id: string) => 30 + Math.floor(unit(ctx, `fans:${id}`) * 9971)

/** 「12 分鐘前」 */
export function ago(ctx: ModuleContext, at: GameTime): string {
  const m = ctx.state.time - at
  if (m < 1) return '剛剛'
  if (m < 60) return `${m} 分鐘前`
  return m < MINUTES_PER_DAY ? `${Math.floor(m / 60)} 小時前` : formatWorldTime(ctx.world.calendar, at)
}

/** 「9/1 21:10」 */
export function shortTime(ctx: ModuleContext, at: GameTime): string {
  const d = calendarDate(ctx.world.calendar, at)
  return d.month ? `${d.month}/${d.day} ${d.clock}` : formatWorldTime(ctx.world.calendar, at)
}

/**
 * 從平台私訊認識、還沒在故事裡碰過面的人看得到主角什麼；寫他的回覆時多給這一段（AI-13：沒給就編「你上次那張很好看」）。
 * 沒發過貼文那一句是試過的原文，有發過的寫法未試寫
 */
export function strangerNote(ctx: ModuleContext, id: string): string | null {
  const d = stateOf(ctx).dms.find((x) => x.answered === id)
  if (!d || ctx.state.records.some((r) => r.characters.some((c) => c.id === id && c.role === 'present'))) return null
  const a = ctx.query<{ name: string; fans: number }>('platform.account', d.account)
  if (!a) return null
  const posts = (ctx.query<{ text: string; photo?: string; removed?: true }[]>('platform.posts', d.account) ?? []).filter((p) => !p.removed).slice(-3)
  const shown = posts.map((p) => `「${clipText(p.text || (p.photo ? ctx.query<{ text: string }>('photos.get', p.photo)?.text : '') || '（沒有寫字）', 40)}」`).join('')
  const platform = ctx.query<{ name: string }>('platform.find', d.platform)?.name ?? d.platform
  const who = `${personName(ctx, id)}是在${platform}看到主角的陌生人，只看過主角的帳號「${a.name}」（粉絲 ${a.fans}）。`
  return who + (shown ? `主角在那裡最近發的貼文：${shown}` : '主角在那裡還沒有發過任何貼文、照片或影片：不要說看過主角的貼文、內容或風格。')
}
