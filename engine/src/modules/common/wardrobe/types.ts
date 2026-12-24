// wardrobe 的型別（工單 M3-wardrobe；05 章 §4–§5；ADR 0031 §2、§3、§13）。

import type { GameTime } from '../../../kernel'

export const WARDROBE_ID = 'wardrobe'

/** 隨身容器的種類（inventory 的容器 kind；id 也是 'carried'，但以查詢到的為準，不 import inventory） */
export const CARRIED_KIND = 'carried'
export const CARRIED_FALLBACK_ID = 'carried'
/** 「這裡」容器的種類（inventory 的容器 kind；移動物品的目標寫「這裡」時才建立）：脫下的衣物照正文放在場景中 */
export const HERE_KIND = 'here'

/** 衣櫃類容器的種類（inventory 的容器 kind）：沒有包時，脫下的衣物放進這裡 */
export const WARDROBE_KIND = 'wardrobe'

/** 貢獻點 appearance（本模組收集）：值 { text: string; hidden?: boolean }，形狀不對的略過 */
export const APPEARANCE_POINT = 'appearance'

export interface WornEntry {
  item: string
  /** 佔用的部位（含 occupies 展開的，例：洋裝 → dress、top、bottom；第一個是主要部位） */
  slots: string[]
}

export type ExtraLayer = 'skin' | 'under' | 'over'

export interface ExtraWear {
  /** 'ex' + 事件序號（開局的是 'ex0_' + 順序） */
  id: string
  /** 「綁在左手腕的紅緞帶」 */
  label: string
  /** 「左手腕」「鎖骨下方」 */
  position: string
  /** skin：貼膚；under：衣物內（旁人看不到）；over：衣物外 */
  layer: ExtraLayer
  item?: string
  style?: string[]
  exposureDelta?: number
  identifying?: string
  until?: GameTime
}

export interface OutfitPreset {
  id: string
  name: string
  items: string[]
  extras?: Omit<ExtraWear, 'id' | 'until'>[]
}

/** 脫下的衣物放在場景中時，正文寫的位置（例：床上）；只在物品還留在那個地點的「這裡」容器時有效，穿上時清掉 */
export interface Placement {
  /** 地點 id（放下時主角所在的地點） */
  location: string
  note: string
}

export interface WardrobeState {
  worn: WornEntry[]
  extras: ExtraWear[]
  /** 衣著凌亂（一句話）；整理後清掉 */
  disarray?: string
  presets: OutfitPreset[]
  /** 物品 id → 位置描述；舊存檔沒有 */
  placed?: Record<string, Placement>
}

// ---- 世界資料（world.modules.wardrobe）與開局（world.start.modules.wardrobe） ----

export interface SlotDef {
  id: string
  name: string
  aliases?: string[]
  /** 層：大的在外 */
  layer: number
  /** 被哪些部位遮住（那些部位有穿東西時，這個部位看不到） */
  coveredBy?: string[]
  /** 穿這個部位時也佔用哪些部位（洋裝 → ['top', 'bottom']） */
  occupies?: string[]
  /** 這個部位沒穿東西時的暴露度（加總；全部沒穿 = 100） */
  bare?: number
  /** 這個部位的衣物沒寫正式度時用的預設；沒有的部位（飾品）不算進正式度 */
  formality?: number
  /** 穿著這個部位的東西是包：身上有包時，脫下的衣物收進包裡（留在隨身）；資料決定哪些部位是包，程式不認部位的 id */
  holdsItems?: boolean
  /** 這個部位可以同時穿戴好幾件（飾品、穿環）：後來的不取代先戴的 */
  many?: boolean
  /** 遮住它的衣物名稱含這些字時還是看得到（例：短版上衣遮不住腰） */
  shownBy?: string[]
}

export interface DressCode {
  id: string
  text: string
  check?: { formalityMin?: number; exposureMax?: number }
  /** 這些地點適用（地點 id）；沒寫的只給別的系統用 id 查（例：組織的規定） */
  locations?: string[]
}

export interface WardrobeData {
  slots: SlotDef[]
  minutes: { single: number; outfit: number; tidy: number; wash: number }
  /** 可以洗衣服的地點 id */
  laundry: string[]
  dressCodes: DressCode[]
}

export interface StartPreset {
  id?: string
  name: string
  items: string[]
}

export interface WardrobeStart {
  worn: string[]
  extras: Omit<ExtraWear, 'id'>[]
  presets: StartPreset[]
}

// ---- 外觀（衍生，不存） ----

export interface Appearance {
  /** 可見的穿著，由外而內，每件「名稱（標記）」，用「、」接；什麼都沒穿是「沒有穿衣服」 */
  outfit: string
  /** 看不到的穿著與額外服飾（只給 AI），沒有時空字串 */
  hidden: string
  /** 可見的額外服飾：「紅緞帶（左手腕）」 */
  extras: string[]
  disarray?: string
  /** 貢獻點 appearance 收來、不是 hidden 的 */
  looks: string[]
  /** 貢獻點 appearance 收來、hidden 的 */
  hiddenLooks: string[]
  styleTags: string[]
  /** 0–100 */
  exposure: number
  /** 0–100 */
  formality: number
  /** 顯眼的：可見衣物的標記（「白色襯衫濕了」）、凌亂 */
  notable: string[]
  /** 可辨識的：可見衣物與額外服飾的 identifying */
  identifiers: string[]
  /** 給正文的一段：「穿著：…；配戴：…；衣著：…；看起來：…」（沒有的不寫） */
  text: string
}
