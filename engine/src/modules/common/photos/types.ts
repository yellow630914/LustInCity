// 相簿（10 章 §4.3；dev/work/M9-photos.md）的資料與存檔形狀。影片和照片是同一種資料，只多一個長度。

import type { GameTime } from '../../../kernel'

export const PHOTOS_ID = 'photos'
/** 照片加影片最多幾張；超過時刪最舊、沒有被用到的 */
export const PHOTOS_MAX = 200
/** 畫面描述最多幾個字 */
export const TEXT_MAX = 60
export const WHY_MAX = 30

export type Grade = 1 | 2 | 3 | 4 | 5

/** 拍的當下看到的東西：描述沒寫好（或用的是退路）時留著，再寫一次照當時的寫，不照現在的 */
export interface Seen {
  /** 當時的外觀鑰匙 */
  key: string
  /** 當時 wardrobe.appearance 的 exposure（退路的尺度用） */
  exposure: number
  gear: number
  light: number
  /** 技能「貼文」的加成 */
  bonus: number
  /** 給 AI 的資料，一行一項 */
  lines: string[]
}

export interface Photo {
  id: string
  at: GameTime
  /** 地點 id */
  place: string
  /** 有值＝影片，長度幾秒 */
  clip?: number
  subject: string
  /** 主角有沒有入鏡 */
  self: boolean
  text: string
  /** 畫面類型的 id */
  pic: string
  /** 有誰（人物 id；主角不列） */
  who: string[]
  /** 鏡頭分 0–100 */
  score: number
  /** 尺度檔 */
  level: Grade
  /** 別人拍的：誰拍的、在誰手上 */
  by?: string
  /** 描述還沒寫好 */
  pending?: true
  /** 用的是退路的數字 */
  guess?: true
  /** 玩家改過描述時：改之前原本的那一句。之後寫好的不蓋掉玩家的，正文再記一次也認得出是同一張 */
  was?: string
  /** 正文是哪一輪記下的 */
  turn?: number
  /** 正文記下的（不是在相簿裡拍的）：玩家改、刪之後再記一次正文，id 對不上時用描述找 */
  told?: true
  seen?: Seen
  /** 拍的當下主角的樣子（PhotosState.shots 的鑰匙）：之後出圖照當時的。主角沒入鏡、舊照片沒有 */
  shot?: string
}

/** 畫圖用的主角的樣子：外貌（稱呼或畫圖時的外表、看得到的部位與刺青、描述）與穿著（遮住的不帶） */
export interface Drawing {
  appearance: string
  outfit: string
}

/** 上一次看到的樣子；key 和現在一樣才算數 */
export interface Look {
  key: string
  camera: Grade
  level: Grade
  why: string
  guess?: true
}

export interface PhotosState {
  photos: Photo[]
  look: Look | null
  /** 照片當時的樣子；一樣的只存一份，沒有照片用到就丟 */
  shots?: Record<string, Drawing>
}

export interface PhotosData {
  gear: { kind: 'camera' | 'light'; match: string[]; score: number }[]
  base: { camera: number; light: [day: number, evening: number, night: number] }
  /** adult：成人類別（出圖走成人場景的服務） */
  scenes: { id: string; name: string; adult?: boolean }[]
  subjects: { id: string; label: string; self: boolean }[]
  clips: { seconds: number; minutes: number }[]
}
