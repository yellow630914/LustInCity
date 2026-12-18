// encounters 的型別（04 章 §7；工單 M4-encounters；ADR 0039 §6）。

export const ENCOUNTERS_ID = 'encounters'
/** 偶遇的場景模式 id（01 章 §7；取代舊的 elevator） */
export const ENCOUNTER_SCENE = 'encounter'
/** 偶遇短場景的正文篇幅（字） */
export const ENCOUNTER_LENGTH = { min: 100, max: 300 } as const

/** world.modules.encounters */
export interface EncounterData {
  tables?: EncounterTable[]
}

export interface EncounterTable {
  id: string
  /**
   * 哪些路段擲這張表（都要符合）：via——那一段的交通方式是其中之一；from / to——那一段的起點／終點是這些地點或在它們裡面
   * （core.space.within）。省略的條件不限
   */
  on?: { via?: string[]; from?: string[]; to?: string[] }
  /** 一段路擲中的機率（0–1） */
  chance: number
  entries: EncounterEntry[]
}

export interface EncounterEntry {
  id: string
  /** 權重（> 0，預設 1）。反覆出現的小梗：權重低、沒有冷卻 */
  weight?: number
  /** 只在這些時段（世界包 dayParts 的 id）；省略：都可以 */
  parts?: string[]
  /** 遇到的人（world.characters 的 id）；文字與鉤子的 {npc} 換成名稱；短場景時是場景的參與者 */
  npc?: string
  /** 一兩句（陣列時隨機挑一句） */
  text: string | string[]
  /** vignette（預設）：一兩句的事實；scene：進入偶遇的短場景，交給正文 */
  form?: 'vignette' | 'scene'
  /** 短場景給正文的方向（進判定摘要的鉤子） */
  hook?: string
  /** 冷卻（分鐘）：上一次發生之後多久內不再抽到 */
  cooldown?: number
  /** 只發生一次 */
  once?: boolean
}

export interface EncounterState {
  /** "表 id:條目 id" → 發生次數與最後一次的遊戲時間 */
  seen: Record<string, { count: number; last: number }>
}

/** encounter_happened 的 payload */
export interface EncounterHappened {
  table: string
  entry: string
  text: string
  npc?: string
  form: 'vignette' | 'scene'
  /** 發生在哪個地點（那一段的終點） */
  at: string
  /** 第幾段（0 起） */
  leg: number
}
