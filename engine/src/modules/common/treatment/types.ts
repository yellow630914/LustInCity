// treatment 的型別與常數（dev/work/M8-overview.md §4.1）。

import type { BodyPartId, GameTime } from '../../../kernel'
import { MINUTES_PER_DAY } from '../../../kernel'

export const TREATMENT_ID = 'treatment'

/** proposed：等你決定；accepted：已接受；stopped：中途停了 */
export type TreatmentStatus = 'proposed' | 'accepted' | 'stopped'

export interface Treatment {
  /** tr + 建立時的事件序號 */
  id: string
  name: string
  /** 改名前的短稱：找卡、核欠款時一起認 */
  aliases?: string[]
  /** 照玩家的短稱建的、萃取還沒補齊過：第一次補齊時可以改成全名 */
  stub?: true
  /** 完成之後的樣子或感覺，一句話 */
  effect?: string
  /** 會改變哪些部位；感受類的沒有 */
  parts?: BodyPartId[]
  status: TreatmentStatus
  /** 談好的總價 */
  price?: number
  /** 累計付掉多少：只用來核對欠款，不顯示 */
  paid?: number
  /** 付不出、記成逾期帳單的累計：不算已付，核欠款時一起扣掉 */
  billed?: number
  /** 最近付的一筆「輪次:金額」：同一輪送兩次只扣一次 */
  paidMark?: string
  /** 慢慢變成要幾天；省略＝做完當天就是 */
  days?: number
  /** 約好哪一天才做（改天動手的）：做之前不動部位、不算天數 */
  opAt?: GameTime
  /** 接受了但還沒做、日期也沒定 */
  pending?: true
  /** 改天做的：實際做的那一刻，進度從這裡算 */
  startAt?: GameTime
  /**
   * 主角不知道的長期變化（ADR 0068 第 10 點）：一句真相。有這個欄位的直接算已經開始，介面只顯示「原因不明」，
   * 不收費、不記欠款、不排回診；只有正文與萃取看得到
   */
  secret?: string
  /** 正文寫做完的那一輪（慢慢變化的沒有）：之後沒付清的照列給 AI、那一輪沒付記欠款（舊存檔做完的卡沒有，不追） */
  performedTurn?: number
  /** 最近一次回診去過的時間：那一天這張卡還列給 AI（要記下一次） */
  seen?: GameTime
  /** 保養說明，一句話 */
  upkeep?: string
  /** 分次做的套餐：總共幾次 */
  times?: number
  /** 分次做的：每做完一次記一筆（第幾次、什麼時候） */
  log?: { n: number; at: GameTime }[]
  /** 約好的回診 */
  next?: GameTime
  /** 建卡時的地點 id */
  place?: string
  at: GameTime
  acceptedAt?: GameTime
  acceptedTurn?: number
  /** 中途停了：停在第幾格 */
  stoppedStep?: number
  /** 狀態、效果、部位或天數最後一次改的輪次：這一輪改的還可以撤銷，部位維護下一輪才處理 */
  changedTurn?: number
}

export interface TreatmentState {
  items: Treatment[]
}

export interface Clinic {
  /** 價錢的範圍（只給 AI 參考） */
  prices: [number, number]
  note?: string
}

export interface TreatmentData {
  /** 地點 id（含底下的地點）→ 可以談療程 */
  clinics: Record<string, Clinic>
}

/** 進度的最後一格（和核心的 bodyChanges 同一套：0–4） */
export const DONE = 4
/** 等決定的卡不在可以談的地點時，列在清單上幾天 */
export const PROPOSAL_DAYS = 14
/** 沒有部位（感受類）或一直沒寫內容的療程，做完幾天後就不再列給 AI */
export const FEEL_DAYS = 3
/** 過了回診之後提醒幾天 */
export const OVERDUE_DAYS = 14
/** 回診排在那天的幾點（分鐘） */
export const VISIT_MINUTE = 14 * 60
export const DAY = MINUTES_PER_DAY

/** 文字欄位的長度安全網（要寫短寫在提示詞；ADR 0021） */
export const NAME_MAX = 40
export const TEXT_MAX = 200
