// 平台（10 章 §2–§4，以 ADR 0052 為準；dev/work/M9-platform.md）的資料與存檔形狀。平台的名稱、係數、兩條線都是世界資料。

import type { AppAt, AppBlock, AppButton, AppView, GameTime } from '../../../kernel'

export const PLATFORM_ID = 'platform'
/** 每個帳號留幾則貼文、一則留幾個寫出來的留言、常來的人最多幾個 */
export const POSTS_MAX = 30
export const COMMENTS_MAX = 30
export const REGULARS_MAX = 8
export const NAME_MAX = 20
export const BIO_MAX = 100
export const NOW_MAX = 60
export const POST_TEXT_MAX = 300
export const TAGS_MAX = 6
export const TAG_MAX = 12
/** 寫出來的留言：暱稱與一則最多幾個字 */
export const WHO_MAX = 20
export const COMMENT_MAX = 60

export type Grade = 1 | 2 | 3 | 4 | 5
export type Fit = 0 | 1 | 2

export interface PlatformDef {
  id: string
  name: string
  aliases?: string[]
  accent?: string
  /** 桌面圖示：圖示名或一兩個字 */
  icon?: string
  glyph?: string
  /** 省略＝開局就裝好；store 要下載；invite 要邀請碼 */
  get?: 'store' | 'invite'
  description: string
  voice?: string
  layout?: 'masonry' | 'reel' | 'list'
  /** 沒有自己的 App，住在訊息 App 裡 */
  in?: 'messages'
  circle?: { name: string }
  post?: true
  live?: true
  chat?: true
  group?: true
  video?: number
  warn?: 2 | 3 | 4 | 5
  ban?: 3 | 4 | 5
  reach?: number
  tip?: number
  grow?: number
  cut?: number
  hot?: [number, number][]
  paid?: {
    name: string
    unit: string
    joined: string
    every: 'week' | 'month'
    price: number
    perRoot: number
    minFans: number
    needs: 'post' | 'live'
  }
}

export interface PlatformData {
  platforms: PlatformDef[]
  levels: { name: string; hint: string }[]
  starts: number
  perFan: number
  rules: { warnKeepDays: number; limitDays: number; stopDays: number; relapseDays: number }
  curve: { rise: number; fall: number; gain: number }
  studio?: { platform: string; fans: [number, number] }
  /** 收費群（M9-groups §4）：每天補差額的幾成、一則照片或影片撐幾天、每人每月多少以上上限打折 */
  groups: { perDay: number; keep: number; price: number }
  /** 正文出現這些字時，也把帳號與平台的記法送給萃取（清單上還沒有的平台認不出名字） */
  newWords: string[]
}

export interface Reply {
  who: string
  text: string
}

/** 傳到收費群的一則（群本身是帳務的那一筆固定收入，這裡只記傳過什麼） */
export interface Sent {
  id: string
  at: GameTime
  /** 在哪一輪傳的 */
  turn: number
  /** 她寫的一句話；有照片時可以是空的 */
  text: string
  /** 相簿的 id，照片或影片 */
  photo?: string
  /** 正文寫有傳、相簿裡對不到時：畫面用 text 當描述 */
  media?: 'photo' | 'video'
  /** 照片的尺度檔；只有字是 1 */
  level: number
  replies: Reply[]
  /** 從畫面傳的（正文還不知道） */
  app?: true
}

export interface Account {
  id: string
  platform: string
  name: string
  bio?: string
  /** 簡介裡放的自己另一個帳號（引流） */
  link?: string
  /** 引流還沒湊滿一個人的零頭 */
  carry?: number
  fans: number
  /** 累計獲讚 */
  likes: number
  warns: { at: GameTime; why: string }[]
  limitedUntil?: GameTime
  /** until 是 null＝永久；since 是什麼時候停的（通知用） */
  stopped?: { until: GameTime | null; why: string; since?: GameTime }
  lastStop?: GameTime
  /** 最近內容的尺度檔 */
  level?: number
  regulars: { name: string; last: GameTime; times: number; npc?: string }[]
  lastLive?: GameTime
  /** 直播間已經報過的訂閱人數 */
  members?: number
  contract?: string
  org?: string
  /** 目前的情形，一句話 */
  now?: string
  at: GameTime
  /** 正文記出來的帳號：哪一輪、玩家改過之前的名字（再記一次正文時對得上） */
  told?: true
  turn?: number
  was?: string
}

export interface Numbers {
  views: number
  likes: number
  comments: number
  fans: number
}

export interface Comment {
  id: string
  who: string
  text: string
  me?: true
  at: GameTime
}

export interface Post {
  id: string
  account: string
  at: GameTime
  text: string
  tags: string[]
  photo?: string
  level: number
  fit: Fit
  /** 發布時就定好 */
  goal: Numbers & { saves: number }
  /** 長到哪裡 */
  now: Numbers
  burst?: true
  removed?: true
  comments: Comment[]
  /** 寫留言時的讚數（變成三倍以上才再寫一批） */
  wrote: number
  /** 在哪一輪發的；app＝從畫面發的（正文還不知道） */
  turn?: number
  app?: true
}

/** 上一次「看看效果」 */
export interface Preview {
  account: string
  photo?: string
  text: string
  level: number
  fit: Fit
  tags: string[]
  /** 退路估的：不算看過 */
  guess?: true
}

export interface CustomPlatform {
  id: string
  name: string
  description?: string
}

export interface PlatformState {
  /** 多裝的 */
  installed: string[]
  /** 正文提過的、拿到邀請碼的 */
  heard: string[]
  invited: string[]
  custom?: CustomPlatform[]
  accounts: Account[]
  posts: Post[]
  preview?: Preview
  /** 玩家刪掉的正文帳號（哪一輪、哪個平台、原本的名字）：那一輪的正文再記一次時不再出現 */
  gone?: { turn: number; platform: string; name: string }[]
  /** 固定收入 id → 傳到那個群的東西，舊的在前；第一次傳才出現 */
  sent?: Record<string, Sent[]>
  /** 玩家刪掉的正文記的那幾則：那一輪的正文再記一次時不再出現 */
  sentGone?: { turn: number; income: string; text: string }[]
}

/** 帳號的處境改了什麼（警告、限流、停用的最後值） */
export interface StandingPatch {
  warns: Account['warns']
  limitedUntil?: GameTime
  stopped?: NonNullable<Account['stopped']>
  lastStop?: GameTime
}

export interface Crossed {
  warn?: true
  stop?: true
  /** 只寫結果，不寫怎麼避開 */
  text: string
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
