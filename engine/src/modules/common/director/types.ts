// director 的狀態與寫死的節奏（dev/work/M10-director.md；M10-overview §3.2、§3.3）。

import type { GameTime } from '../../../kernel'

export const DIRECTOR_ID = 'director'

export type DirectorLevel = 'off' | 'light' | 'normal'
export const LEVELS: readonly DirectorLevel[] = ['off', 'light', 'normal']

export interface Direction {
  /** AI 給的是 d＋事件序號；劇本鉤子是 seed:<鉤子 id>（倒回重跑時 id 不變，「拿掉」才套得到） */
  id: string
  text: string
  /** 第一個看得到它的正文是第幾輪 */
  turn: number
}

export interface Seed {
  id: string
  text: string
  /** 第幾天起給（開局那天是第 1 天） */
  day: number
  used?: true
}

export interface DirectorState {
  level: DirectorLevel
  /** 玩家：想看到什麼（只給 AI 導演） */
  wish: string
  /** 玩家：不想看到什麼（也給正文；level 是 off 時照樣有效） */
  avoid: string
  /** 玩家：雙視角（ADR 0080）；沒有＝關 */
  dual?: true
  current: Direction | null
  seeds: Seed[]
  /** 上次問 AI（不論給不給） */
  asked: { turn: number; time: GameTime } | null
  /** 最近幾個方向，給 AI 避免重複 */
  past: string[]
  /** 上一個被玩家拿掉的方向是哪一輪拿掉的 */
  freed?: number
}

/** 節奏（M10-overview §3.3）：turns、days 是和上一次問 AI 至少隔多少 */
export const PACE: Record<Exclude<DirectorLevel, 'off'>, { turns: number; days: number }> = {
  normal: { turns: 6, days: 1 },
  light: { turns: 15, days: 3 },
}
/** 給過幾輪有正文的就收掉 */
export const SHOWN_TURNS = 3
/** 兩個方向之間至少隔幾輪 */
export const GAP_TURNS = 2
/** 喘息：最近幾筆紀要有這個重要度以上的，這次不問 */
export const BREATH_RECORDS = 3
export const BREATH_IMPORTANCE = 4

export const PAST_MAX = 5
/** 玩家的兩段話與 AI 的方向的安全網（字） */
export const PREF_MAX = 300
export const DIRECTION_MAX = 200
