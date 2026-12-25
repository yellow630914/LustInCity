// feed（10 章 §6，以 ADR 0052 為準；dev/work/M9-feed.md）的資料與存檔形狀。帳號、配方、話題都是世界資料。

import type { AppAt, AppBlock, AppButton, AppView, GameTime } from '../../../kernel'

export const FEED_ID = 'feed'
/** 一則貼文的內文最多幾個字（超過時切在句號） */
export const TEXT_MAX = 160
export const WHO_MAX = 20
export const COMMENT_MAX = 80
export const TAGS_MAX = 6
export const TAG_MAX = 12
export const PIC_TEXT_MAX = 40
export const WANT_MAX = 20
/** 每個平台每個分頁留幾則、幾天；有互動過的多留到幾則 */
export const SEEDS_KEEP = 20
export const SEEDS_KEEP_TOUCHED = 40
export const SEED_DAYS = 14
export const CIRCLE_KEEP = 30
export const MOMENTS_KEEP = 30
export const COMMENTS_KEEP = 30
/** 陌生私訊：同時最多幾封、沒回的幾天後消失 */
export const DM_MAX = 8
export const DM_DAYS = 3
export const OPENINGS_KEEP = 15
/** 現成的第一句：最近用過的這幾句不重複 */
export const CANNED_KEEP = 30
export const OPENING_CHARS = 12
export const NEWS_KEEP = 200
/** 滑手機的摘要最多幾句 */
export const NOTES_MAX = 3
/** 一次要寫的已知種子最多幾則 */
export const BATCH_MAX = 8

export interface AccountDef {
  id: string
  platform: string
  name: string
  text: string
  fans: number
  npc?: string
  perDay: number
  topics: string[]
  live?: { days: number[]; from: number; hours: number; kind: string }[]
}

export interface Recipe {
  platforms?: string[]
  people: string[]
  topics: string[]
  tones: { text: string; ask?: true; short?: true }[]
  lengths?: [chars: number, n: number][]
}

export interface Starter {
  platform: string
  tab: 'follow' | 'rec' | 'city'
  who: string
  text: string
  tags: string[]
  pic: string
  picText: string
}

export interface DmKind {
  kind: string
  weight: number
  minFans: number
  hint: string
  platforms?: string[]
  /** 有寫的這一種，第一句從這裡挑，不呼叫 AI（AI 常拒寫的那種）。資料裡分類寫：{ 類別: [句子] }，讀進來攤平 */
  lines?: string[]
}

export interface CircleData {
  perDay: number
  max: number
  topics: string[]
}

/** world.modules.feed */
export interface FeedData {
  accounts: AccountDef[]
  recipes: Recipe[]
  city: { text: string; clue?: true; platforms?: string[]; weight?: number }[]
  starters: Starter[]
  dms: DmKind[]
  circle?: CircleData
  perPage: number
}

export interface Other {
  id: string
  platform: string
  name: string
  text: string
  fans: number
  npc?: string
  followed?: true
}

export type Tab = 'follow' | 'rec' | 'city' | 'circle'
export type Mood = -1 | 0 | 1

export interface Reply {
  who: string
  text: string
  me?: true
}

export interface Seed {
  id: string
  platform: string
  /** Other 的 id，或 '' 匿名；circle 是人物的 id */
  who: string
  tab: Tab
  at: GameTime
  fact: string
  clue?: true
  text?: string
  tags?: string[]
  pic?: string
  picText?: string
  /** 圖上拍得到發文的人自己（寫貼文的 AI 填）：出圖時才帶他的外表 */
  me?: true
  mood?: Mood
  want?: string
  liked?: true
  noted?: true
  comments?: Reply[]
  paid?: number
}

export interface Dm {
  id: string
  platform: string
  account: string
  kind: string
  at: GameTime
  who?: string
  text?: string
  answered?: string
}

/** 主角在朋友圈發的 */
export interface Moment {
  id: string
  at: GameTime
  text: string
  photo?: string
  /** 幾小時後出現 */
  likes: { who: string; after: number }[]
  talk: { who: string; after: number; text?: string }[]
  mine: { text: string; at: GameTime }[]
  turn?: number
  /** 從畫面發的（下一輪的正文還不知道） */
  app?: true
}

export interface Used {
  minutes: number
  mood: number
  notes: string[]
  turn: number
}

export interface FeedState {
  others: Other[]
  seeds: Seed[]
  dms: Dm[]
  pages: Record<string, number>
  openings: string[]
  used: Used
  /** 收過的新聞 id */
  news: string[]
  /** 最近用過的現成第一句 */
  canned?: string[]
  circle?: Moment[]
}

/** 寫好、還沒存回的一則（feed.page） */
export interface PageItem {
  id: string
  /** 路人：還沒有種子 */
  walk?: true
  who?: string
  fans?: number
  fact: string
  text: string
  tags: string[]
  pic: string
  picText: string
  me?: true
  mood: Mood
  want?: string
}

/** platform.list 的一個（只列這裡用到的） */
export interface Platform {
  id: string
  name: string
  aliases?: string[]
  description: string
  voice?: string
  layout: 'masonry' | 'reel' | 'list'
  post?: true
  live?: true
  chat?: true
  in?: 'messages'
  circle?: { name: string }
  paid?: { needs: 'post' | 'live' }
}

/** platform.accounts 的一個（主角的帳號） */
export interface Mine {
  id: string
  platform: string
  name: string
  fans: number
  stopped?: { until: number | null }
}

/** 貢獻點 platformPages（參數 { platform, page, id }）給的一頁；badge 是底列上的角標 */
export interface PageValue {
  title?: string
  tabs?: AppView['tabs']
  blocks: AppBlock[]
  back?: AppAt
  bar?: AppButton[]
  badge?: number
}
