// housing 的型別（工單 M5-housing；04 章 §9；ADR 0042 §8；決定 D10）。
import type { GameTime } from '../../../kernel'

export const HOUSING_ID = 'housing'

/** 一個出租（或開局就住著）的地方；租約本身是 contract 的範本（kind 應是 lease） */
export interface HousingPlace {
  /** 租約範本 id（contract 的資料） */
  lease: string
  /** 房東：人物 id 或名稱（合約的 party；省略：「房東」） */
  landlord?: string
  /** 睡在這裡的精力恢復倍率（預設 1；0.5–1.5） */
  quality?: number
  /** 簽約時發的卡（inventory 目錄 id） */
  card?: string
  /** 搬進來時建立的容器 */
  containers?: { name: string; kind: string }[]
}

/** 故事裡的房子（出租清單外、遊戲裡建的地點）能租時用的東西（ADR 0064） */
export interface HousingStory {
  /** 一般租約的範本 id（contract 的資料；要有 rent 條款） */
  lease: string
  /** 搬進去時建立的容器；名稱裡的 {place} 換成地點名稱 */
  containers?: { name: string; kind: string }[]
  /** 房子在這個地點裡面時發哪張卡（依清單順序取第一個符合的） */
  cards?: { in: string; card: string }[]
}

/** world.modules.housing：地點 id → 出租的資料（開局的住處也寫在這裡，給睡眠品質與退租用） */
export interface HousingData {
  places: Record<string, HousingPlace>
  /** 沒寫：故事裡的房子不出租 */
  story?: HousingStory
}

/** world.start.modules.housing：開局就住著的地點（不發事件、不建容器：開局的容器在 inventory 的開局資料） */
export interface HousingStart {
  homes: string[]
}

/** 退租了、東西還沒搬走的舊住處：due 之後自動搬到現在的住處；contract 是那份租約（它發的卡搬完才收回） */
export interface Leftover {
  place: string
  contract: string
  due: GameTime
}

export interface HousingState {
  homes: { place: string; since: GameTime }[]
  /** 舊存檔沒有這個欄位 */
  leftovers?: Leftover[]
}

/** 退租後幾天沒搬走的東西自動搬到現在的住處 */
export const MOVE_OUT_DAYS = 3

/** 沒寫房東時的對方 */
export const DEFAULT_LANDLORD = '房東'
export const QUALITY_MIN = 0.5
export const QUALITY_MAX = 1.5
