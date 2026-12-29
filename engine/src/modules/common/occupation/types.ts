// occupation 的型別（工單 M5-occupation；08 章 §2；ADR 0042 §3、§4、ADR 0063）。

import type { JobSchedule, StoryJob } from './story'

/** 一個數，或一個範圍（每份工作在範圍裡的落點依存檔種子固定，stableUnit） */
export type Amount = number | [number, number]

export interface OccupationPay {
  /** 時薪（元） */
  hourly?: Amount
  /** 每小時的流水／業績（元）：主角拿多少看分成（合約的 shiftTerms.share 優先，其次 commission） */
  revenue?: Amount
  /** 主角拿流水的比例（0–1） */
  commission?: Amount
  /** 每小時的小費（元） */
  tips?: Amount
  /** 底薪（時薪那一份）什麼時候給：shift 每班當場、month 每月發薪日一起（省略＝shift）。分成與小費一律當場 */
  when?: PayWhen
}

export const PAY_WHEN = ['shift', 'month'] as const
export type PayWhen = (typeof PAY_WHEN)[number]

export const PAY_FIELDS = ['hourly', 'revenue', 'commission', 'tips'] as const
export type PayField = (typeof PAY_FIELDS)[number]

export interface ShiftSpec {
  hours: number
  stamina: number
}

export interface OccupationDef {
  id: string
  name: string
  aliases?: string[]
  /** formal / service / gig / gray / underground（開放；給 AI 與之後的場所風聲） */
  category: string
  pay: OccupationPay
  /** 一班幾小時、扣多少精力；省略時用類別的預設 */
  shift?: ShiftSpec
  /** 給 AI：工作內容、常見情況、行話（≤ 300 字） */
  description: string
  /** 收入吃哪一項技能加成（skills.bonus 的代號）；省略時用類別的 */
  bonus?: string
}

/** world.modules.occupation */
export interface OccupationData {
  occupations: OccupationDef[]
  /** 類別 → 一班的預設；沒有的類別用 DEFAULT_SHIFT */
  categories: Record<string, ShiftSpec>
  /** 類別 → 收入吃哪一項技能加成（類別的 bonus） */
  categoryBonus: Record<string, string>
}

/** 貢獻點 jobs（這個模組收集；沒有參數）的值：JobView[] */
export interface JobView {
  /** 這份工作的鍵（全遊戲唯一；organization 用組織 id） */
  key: string
  /** 職位名稱（給人看） */
  title: string
  /** 職業 id */
  occupation: string
  /** 工作的地點 id：主角在它或它的下層（core.space.within）才能上班 */
  workplace: string
  org?: string
  /** 組織的名稱（意圖解析寫「去工作室上班」時比對用） */
  orgName?: string
  position?: string
  contract?: string
  /** 覆寫職業的薪資（職位的資料） */
  pay?: OccupationPay
  /** 做這份工作的動詞：有寫時紀錄寫「在〈地點〉〈動詞〉了 30 分鐘」，「上班」按鈕不挑它 */
  verb?: string
  /** 沒指定哪一份時，主角在這裡只有這種工作：拒絕的理由用它（例：要用別的指令開始） */
  refusal?: string
  /** 覆寫職業的一班（故事工作；occupation 可以是空字串，這時一定要有 pay 與 shift） */
  shift?: ShiftSpec
  /** 上班日：weekdayNames(calendar) 的索引；省略＝每天 */
  days?: number[]
  /** 幾點開始（當天第幾分鐘） */
  from?: number
}

/** 落點之後的工資（沒有的欄位是 0） */
export interface JobRates {
  hourly: number
  revenue: number
  commission: number
  tips: number
}

/** 貢獻點 shiftRisks（參數 job: JobView）的一項：一班裡每小時可能發生的中斷 */
export interface ShiftRisk {
  id: string
  /** 每小時的機率（夾到 0–1） */
  chance: number
  text: string
  hook?: string
}

/** 貢獻點 shiftTerms（參數 job: JobView）的值 */
export interface ShiftTerms {
  /** 每小時流水（≥ 0）：蓋過職位、職業的；幾個都給時取第一個 */
  revenue?: number
  /** 主角拿流水的比例（0–1） */
  share?: number
  /** 收入倍率（≥ 0） */
  factor?: number
  why?: string
  /** 這一班當場給的錢入銀行帳戶（直播；沒有銀行帳戶就照平常） */
  bank?: true
}

/** 正在上的班（ADR 0084）：從 since 起在工作的地方過的時間都算，離開、做滿或說下班時結算 */
export interface Duty {
  /** 上工那一刻的工作（結算時那份工作可能已經沒了） */
  job: JobView
  since: number
  /** 最多還能算幾分鐘（一班扣掉那天已經上的） */
  room: number
  /** 擲過幾個小時的中斷、已經扣了多少精力 */
  rolled: number
  stamina: number
  /** 這一班已經有過中斷（一班最多一個） */
  hit?: { module: string; entry: string }
  /** 正文寫主角下班了：同一輪的時間記完才結算 */
  closing?: { at: number; turn: number }
}

export interface OccupationState {
  /** 今天各工作上了幾分鐘（day：開始上班那一天的 dayNumberOf） */
  today: Record<string, { day: number; minutes: number }>
  /** 本月各工作的分鐘與收入（period：月的 periodIndex） */
  month: Record<string, { period: number; minutes: number; pay: number }>
  /** 故事裡談成的工作與邀約（第一次寫入才出現） */
  own?: StoryJob[]
  /** 上班日與時間：工作的 key → 一筆（組織的工作也記在這裡；第一次寫入才出現） */
  schedule?: Record<string, JobSchedule>
  /** 正在上的班；沒在上班時沒有 */
  duty?: Duty
}
