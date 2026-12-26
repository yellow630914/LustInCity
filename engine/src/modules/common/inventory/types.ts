// inventory 的型別與常數（工單 M3-inventory；05 章 §2–§3；ADR 0031 §12）。

import type { GameTime } from '../../../kernel'

export const INVENTORY_ID = 'inventory'
/** 隨身容器的 id（一定存在；沒有地點，隨時可用） */
export const CARRIED = 'carried'
/** id、名稱、ref 的長度安全網（結構；ADR 0021） */
export const ID_MAX = 60
/** 「顏色或細節」的字數安全網 */
export const DETAIL_MAX = 40
/** 目前地點的容器 id 前綴：`here:<地點 id>`（move_item、create_item 的目標寫「這裡」時才建立） */
export const HERE_PREFIX = 'here:'

export interface Container {
  id: string
  name: string
  /** carried／storage／wardrobe／locker／here……（開放；只有顯示用） */
  kind: string
  /** 在哪個地點；沒有 = 跟著主角 */
  location?: string
}

export interface ItemMark {
  /** 標記種類：資料 marks 的 id；不認得的照記（只給 AI 看） */
  kind: string
  note?: string
  since: GameTime
  /** 會自己消失的（例：濕了 3 小時乾） */
  until?: GameTime
}

export interface ItemInstance {
  /** 'it' + 建立時的事件序號；開局的用資料給的 id（沒給是 'it0_' + 順序） */
  id: string
  /** 目錄的 id（敘事物品沒有） */
  def?: string
  name: string
  description?: string
  /** 顏色或細節（「墨綠滾金邊」）：買的時候選的、玩家或 AI 寫的；顯示在名稱後面的括號裡 */
  detail?: string
  quantity: number
  container: string
  /** 從哪裡來（「自己買的」「客人送的」） */
  from?: string
  at: GameTime
  origin: 'world' | 'narrative'
  price?: number
  marks: ItemMark[]
  /** 敘事物品自己的組件（目錄物品用目錄的） */
  components?: Record<string, unknown>
  /** 系統給的物品記下來源（合約 id 等）：revoke_item { ref } 收回 */
  ref?: string
}

export interface InventoryState {
  containers: Container[]
  items: ItemInstance[]
}

/**
 * 敘事（create_item）建立的物品只能有這些組件；目錄定義有別的組件（access、evidence、fixture、device……會改變規則判定的）
 * 時 create_item 拒絕，要由對應的系統取得（05 章 §2.3，結構；INV-50）。
 */
export const SAFE_COMPONENTS: readonly string[] = ['wearable', 'consumable', 'stackable', 'giftable', 'perishable', 'toy', 'bulky']

// ---- 世界資料（world.modules.inventory）與開局（world.start.modules.inventory） ----

export interface ItemDef {
  id: string
  name: string
  aliases?: string[]
  description?: string
  tags?: string[]
  /** 價格（元；沒有上限，寫在提示詞） */
  price?: number
  /** 組件（開放）：wearable、consumable、stackable、giftable、perishable；也可以是別的系統的（access、evidence、fixture……） */
  components?: Record<string, unknown>
  /** 圖示格子上的 emoji；省略時照組件 */
  glyph?: string
}

export interface MarkDef {
  id: string
  /** 顯示在物品後面（例：「濕了」→「白色襯衫（濕了）」） */
  name: string
  aliases?: string[]
  /** 幾小時後自己消失 */
  hours?: number
  /** 洗了會消失（衣櫃的洗衣用） */
  washable?: boolean
  /** 消失時的說法（例：「乾了」）；省略時「〈name〉的狀況沒了」 */
  cleared?: string
}

export interface InventoryData {
  items: ItemDef[]
  marks: MarkDef[]
}

export interface StartItem {
  id?: string
  def?: string
  name?: string
  description?: string
  container?: string
  quantity?: number
  from?: string
}

export interface InventoryStart {
  containers: Container[]
  items: StartItem[]
}

// ---- 貢獻點 itemStatus 與已知的組件形狀（給其他模組讀；開放，不認得的照存） ----

/** 貢獻點 itemStatus（這個模組收集）：參數 itemId，值 { text: 附註（例：穿著中）, hideInCarried?: 穿在身上的不在「隨身」重複列出 } */
export const ITEM_STATUS_POINT = 'itemStatus'

export interface ItemStatus {
  text: string
  hideInCarried?: boolean
}

export interface WearableComponent {
  /** 部位的 id 或名稱 */
  slot: string | string[]
  style?: string[]
  exposure?: number
  formality?: number
  identifying?: string
}

/** 情趣用品（toy）：怎麼用、有沒有開關。大件另有 bulky: true（搬不走，不能隨身帶） */
export interface ToyComponent {
  use: 'worn' | 'held' | 'fixed'
  power?: boolean
}

export interface ConsumableComponent {
  stamina?: number
  stress?: number
}
