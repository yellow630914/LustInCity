// phone 的型別與常數（11 章 §3、§5；ADR 0045 §1、§4）。

import type { AppRow, AppView, GameTime } from '../../../kernel'

export const PHONE_ID = 'phone'
/** 舊存檔的場景模式：手機訊息（ADR 0062 之後不再進入） */
export const PHONE_CHAT = 'phone_chat'
/** 把對話寫進故事的指令 */
export const TELL_CHATS = 'tell_chats'

/** 一個人最多幾則沒讀的訊息 */
export const UNREAD_MAX = 3
/** 傳出的訊息的長度安全網（字） */
export const TEXT_MAX = 500
/** 主動傳訊息的理由的長度安全網（字） */
export const REASON_MAX = 60
/** 每個人的訊息最多保留幾則（結構的安全網） */
export const CHAT_KEEP = 200
/** 對方一次最多回幾則 */
export const REPLY_MAX = 5

/** world.modules.phone */
export interface PhoneData {
  /** 訊息 App 在這個世界叫什麼、長什麼樣（省略：「訊息」）；名稱也寫進和訊息有關的提示詞 */
  app?: {
    title?: string
    /** 介面的圖示名稱 */
    icon?: string
    /** 圖示與 App 的底色 #rrggbb */
    accent?: string
  }
  /** NPC 主動傳訊息（11 §5）；省略時不主動傳 */
  proactive?: {
    /** 一個聯絡人一天大約傳幾次（0–24） */
    perDay: number
    /** 好感至少多少才會主動傳（relations 的 affinity；沒有載入 relations 時當 0；預設 0） */
    minAffinity?: number
    /** 清醒時段 [起, 迄) 的整點（0–24，起 < 迄；預設 [9, 23]） */
    hours?: [number, number]
    /** 傳訊息的理由（隨機挑一個，給正文寫內容的方向；預設 ['閒聊近況']） */
    reasons?: string[]
  }
  /** 個別聯絡人的覆蓋：人物 id → 一天幾次、理由 */
  people?: Record<string, { perDay?: number; reasons?: string[] }>
}

/** world.start.modules.phone */
export interface PhoneStart {
  contacts: string[]
}

/** 舊存檔的往來：一輪一筆，那一輪的正文就是對方的訊息（ADR 0045 §1；ADR 0062 之後不再增加） */
export interface PhoneLogEntry {
  with: string
  turn: number
  at: GameTime
  /** 主角傳的話（讀訊息的那一輪沒有） */
  text?: string
}

/** 一則訊息（ADR 0062） */
export interface Bubble {
  /** m〈事件序號〉；同一次寫的接 .1、.2…… */
  id: string
  with: string
  /** 主角傳的 */
  me?: true
  /** 已讀不回的那一則是空字串 */
  text: string
  /** 對方看了、沒有回 */
  read?: true
  /** 不回的理由（主角不知道，介面不顯示） */
  why?: string
  at: GameTime
  /** 第幾輪寫進故事；沒有＝還沒 */
  told?: number
  /** 寫這一批時清掉的未讀（只記在那一批的第一則）：拿掉那一批時放回去，內容才不會不見 */
  was?: PhoneInboxEntry[]
}

/** 還沒讀的訊息：誰、理由、時間（內容在打開對話時才寫，ADR 0045 §4、0062） */
export interface PhoneInboxEntry {
  from: string
  reason: string
  at: GameTime
}

export interface PhoneState {
  contacts: string[]
  log: PhoneLogEntry[]
  inbox: PhoneInboxEntry[]
  /** 第一次傳才出現 */
  chat?: Bubble[]
}

/** 貢獻點 messagePages（參數 AppAt）：別的模組併進訊息 App 的頁。首頁傳 {}，拿 rows 與 nav；別的頁拿 view */
export interface MessagePage {
  /** 首頁：併進對話列表 */
  rows?: { row: AppRow; at?: GameTime }[]
  /** 首頁的底列，接在「訊息」後面 */
  nav?: { page: string; label: string; icon: string }[]
  /** at.page 是我的頁：整頁由我畫 */
  view?: AppView
}
