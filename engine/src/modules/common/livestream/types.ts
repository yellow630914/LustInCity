// 直播（10 章 §5，以 ADR 0051 為準；dev/work/M9-livestream.md §1、§2）的資料與存檔形狀。平台、數字、暱稱、事件都是世界資料。

import type { GameTime } from '../../../kernel'

export const LIVESTREAM_ID = 'livestream'
export const HOST_MODE = 'livestream'
export const WATCH_MODE = 'watch_live'
export const SEGMENT_MINUTES = 30
export const WATCH_MINUTES = 15
export const QUICK_MAX = 8

export interface LiveKind {
  id: string
  label: string
  /** 合不合某個平台（平台 id → 0–2）；只決定開播頁預設選哪個 */
  fit?: Record<string, number>
  /** 這種內容最看重的設備：那一類的加成加倍 */
  needs?: GearSlot
}

export interface Gift {
  name: string
  price: number
}

export interface LiveEventDef {
  id: string
  /** 每小時的機率 */
  chance: number
  minLevel?: number
  platforms?: string[]
  text: string
  hook?: string
}

/** 設備的三類：每一類只算最好的一件，三類相乘 */
export type GearSlot = 'computer' | 'camera' | 'mic'

export interface Rig {
  /** 省略是 computer：要在放著它的地方才能用；camera、mic 在身邊就算 */
  slot?: GearSlot
  match: string[]
  label: string
  boost: number
}

export interface Studio {
  location: string
  org: string
  label: string
  boost: number
  light?: number
}

/** world.modules.livestream（解析後，省略的填預設） */
export interface LivestreamData {
  occupation: string
  kinds: LiveKind[]
  /** 由小到大 */
  gifts: Gift[]
  names: string[]
  filler: string[]
  lines: { good: string[]; normal: string[]; low: string[] }
  events: LiveEventDef[]
  rigs: Rig[]
  studios: Studio[]
  perRoot: number
  min: number
  max: number
  growth: number
}

export interface Tip {
  who: string
  gift?: string
  amount: number
  regular?: true
}

export interface LiveSegment {
  /** 在哪一輪播的 */
  turn: number
  at: GameTime
  level: number
  effort: number
  viewers: [from: number, to: number]
  revenue: number
  pay: number
  fans: number
  /** 加總等於 revenue */
  tips: Tip[]
  /** 這一段開始訂閱的人；錢由帳務每期入帳 */
  joins?: string[]
  event?: { id: string; text: string }
  /** 這一段平台跳出來的訊息（警告、最後警告、斷播） */
  notes?: string[]
  /** 快速播的一句話 */
  line?: string
}

/** 看直播時送的。turn：當時的 state.turn；typed：打字送的（在這一輪判定） */
export interface WatchGift {
  turn: number
  gift: string
  amount: number
  typed?: true
  /** 送給哪個直播間（舊存檔沒有） */
  account?: string
}

export interface LiveAct {
  turn: number
  level: number
  effort: number
  quick?: true
}

export interface Live {
  role: 'host' | 'watch'
  account: string
  platform: string
  job: string
  kind: string
  camera: number
  /** 電腦（或工作室的主機）；boost 已經算進這種內容的加倍 */
  rig?: { label: string; boost: number }
  /** 相機與麥克風，開播時手邊最好的（boost 同上）；用工作室的主機時沒有。舊存檔沒有 */
  gear?: { label: string; boost: number }[]
  quick?: { left: number }
  /** 只能在這個地點播（用電腦、或工作室的帳號） */
  place?: string
  /** 玩家說要播到幾點；只給畫面用 */
  until?: GameTime
  /** 這一輪做到哪裡；turn 不是這一輪時當作日常檔 */
  act?: LiveAct
  segments: LiveSegment[]
  warned?: true
  last?: true
  // ---- 看直播 ----
  name?: string
  viewers?: number
  npc?: string
  end?: GameTime
  /** 進直播間的那一輪 */
  since?: number
  sent?: WatchGift[]
}

export interface LiveSummary {
  /** 在哪一輪結束的 */
  turn: number
  account: string
  platform: string
  kind: string
  segments: LiveSegment[]
  minutes: number
  tips: number
  cut: number
  pay: number
  fans: number
  joins: string[]
  /** 最高觀眾 */
  viewers: number
  top: string[]
  warns: number
}

export interface LivestreamState {
  live: Live | null
  last: LiveSummary | null
  /** 送了、但這個分支上還沒進那個直播間的禮物（重新判定時按鈕送的先套用）：進同一輪的那個直播間時併進去 */
  loose?: WatchGift[]
}
