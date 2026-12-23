// courses 的型別與常數（dev/work/M8-courses.md §1）。

import type { GameTime } from '../../../kernel'
import { MINUTES_PER_DAY } from '../../../kernel'

export const COURSES_ID = 'courses'

export interface CourseTerms {
  /** 一學期幾週 */
  weeks: number
  /** 中間休幾週 */
  break: number
}

export interface SchoolDef {
  name: string
  place: string
  note: string
}

export interface CourseDef {
  id: string
  name: string
  place: string
  /** 「週二、週四 19:00-21:00」；沒有固定時段就省略 */
  time?: string
  /** 在教什麼、班上是什麼人 */
  note: string
  /** 學校的選修 */
  elective?: true
  /** 一共幾週；選修不用寫 */
  weeks?: number
  /** 只給正文參考 */
  fee?: number
}

export interface CourseInterruption {
  id: string
  /** 每小時的機率 */
  chance: number
  text: string
  hook?: string
}

/** world.modules.courses（讀進來的樣子） */
export interface CourseData {
  terms: CourseTerms
  schools: Record<string, SchoolDef>
  catalog: CourseDef[]
  /** 目錄之外，還有哪些地點談得到課 */
  places: string[]
  interruptions: CourseInterruption[]
  /** 一小時扣多少精力 */
  stamina: number
}

/** world.start.modules.courses */
export interface CourseStart {
  school?: { id: string; note?: string }
  take?: string[]
}

/** proposed：等你決定；taking：在修；ended：結束了 */
export type CourseStatus = 'proposed' | 'taking' | 'ended'

export interface Course {
  /** c + 建立時的事件序號；開局就在修的是 c0_1… */
  id: string
  name: string
  /** 改名前的短稱：併卡時一起認 */
  aliases?: string[]
  /** 照玩家的短稱建的、還沒有內容 */
  stub?: true
  /** 地點 id 或名稱 */
  place?: string
  time?: string
  /** 氛圍，一兩句 */
  note?: string
  /** 目前，一句話 */
  now?: string
  status: CourseStatus
  /** 應到 */
  held: number
  /** 到課 */
  attended: number
  /** 哪天開始 */
  from: GameTime
  /** 哪天上完（到了就算上完；沒有＝沒有期限） */
  until?: GameTime
  /** 一共幾週；學校的選修不用 */
  weeks?: number
  /** 學校的選修才有 */
  term?: number
  /** 行事曆排到什麼時候（這之前的開始時間都處理過了） */
  booked: GameTime
  /** 最近結束的一堂（那堂的開始時間） */
  last?: GameTime
  /** 最近記到課的一堂（沒有固定時段的，記那天 0:00） */
  got?: GameTime
  /** 報名的輪次（併卡用） */
  enrolledTurn?: number
  /** 什麼時候結束的 */
  endedAt?: GameTime
  at: GameTime
}

export interface School {
  id: string
  /** 學籍一行 */
  note: string
}

export type OfferCourse = CourseDef & { taken?: true }

export interface Offer {
  term: number
  courses: OfferCourse[]
  /** AI 開過了，或是開局的 */
  settled?: true
}

export interface CourseState {
  /** 有＝是學生 */
  school?: School
  items: Course[]
  offer?: Offer
}

/** 一週裡的一堂：weekday 是曆法星期名稱的索引；start 是當天第幾分鐘 */
export interface Slot {
  weekday: number
  start: number
  minutes: number
}

export interface ParsedTime {
  slots: Slot[]
  /** 沒有固定時段時的「每次幾小時」 */
  hours?: number
}

export const DAY = MINUTES_PER_DAY
export const DEFAULT_TERMS: CourseTerms = { weeks: 8, break: 1 }
export const DEFAULT_STAMINA = 5
/** 沒有固定時段、也沒寫時數的課上多久 */
export const DEFAULT_HOURS = 2
/** 開課前多久可以按「上課」 */
export const EARLY_MINUTES = 60
/** 行事曆只排這麼多天 */
export const BOOK_DAYS = 7
/** 結束多久以內的卡還給 AI 看 */
export const ENDED_DAYS = 14

/** 文字欄位的長度安全網（要寫短寫在提示詞；ADR 0021） */
export const NAME_MAX = 40
export const TEXT_MAX = 200
