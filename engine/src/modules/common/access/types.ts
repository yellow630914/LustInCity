// access 的型別（04 章 §4；ADR 0039 §2–4）。

export const ACCESS_ID = 'access'

/** 貢獻點 placeNote 的名稱（core.space 收集；ADR 0038 §7） */
export const PLACE_NOTE_POINT = 'placeNote'

/** world.modules.access */
export interface AccessData {
  /** 門禁等級（區域的種類）；order 小的在前（卡包、提示的順序） */
  levels?: AccessLevel[]
  /** 地點 id → 等級 id。地點沒有時用最近的上層的（core.space.ancestors） */
  places?: Record<string, string>
  /** 開局就知道的持有者：人物 id → 等級 id[] */
  holders?: Record<string, string[]>
  /** 護送：有 relations 時，對方好感 ≥ minAffinity 才肯帶（預設 0）；沒有 relations 時一律肯 */
  escort?: { minAffinity?: number }
}

export interface AccessLevel {
  id: string
  /** 給人看的區域名稱，例：居住層 */
  name: string
  order?: number
  /** 被擋時的一句（給人看）；省略時「進不去〈name〉：沒有門禁卡」 */
  denied?: string
}

/** 物品目錄定義的組件 components.access（門禁卡）：能進哪些等級 */
export interface AccessComponent {
  grants: string[]
}

export interface AccessState {
  /** 遊戲中記下的持有者（note_access）：人物 id → 等級 id[] */
  known: Record<string, string[]>
}

/** 主角拿得到的一張卡 */
export interface Credential {
  item: string
  name: string
  grants: string[]
}
