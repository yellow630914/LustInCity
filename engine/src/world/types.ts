// 世界包：可以由玩家修改、疊加與分享的世界資料（P6 資料驅動）。
// 一個存檔使用一串世界包，後面的包以 id 覆蓋前面的同名項目（mergePacks）。

import type { TaskId } from '../prompts/types'

export const WORLD_PACK_FORMAT = 'lic-world'
export const WORLD_PACK_VERSION = 1

/**
 * 世界書條目的分類（附錄 B §1）：
 * - directive：指令類（文風、敘事職責），常駐於 system
 * - setting：世界設定（城市、大樓），常駐或觸發
 * - knowledge：知識類（黑話、價格表、平台生態），只在觸發時注入
 * - rule：規則類，已由引擎執行；預設停用，玩家可自行開啟
 */
export type LoreCategory = 'directive' | 'setting' | 'knowledge' | 'rule'

export interface LoreEntry {
  id: string
  name: string
  category: LoreCategory
  /** 觸發關鍵字；任一出現在掃描範圍內即觸發 */
  keys: string[]
  content: string
  /** 常駐：不需要關鍵字，一律注入 */
  constant: boolean
  enabled: boolean
  /** 排序：小的在前 */
  order: number
  /** 送給哪些任務；省略時只送正文（narration） */
  tasks?: TaskId[]
  /** 原世界書的條目 ID */
  sourceEntry?: number
  /** 玩家備註，不送給 AI */
  note?: string
}

export interface LocationLink {
  to: string
  /** 移動所需的遊戲分鐘 */
  minutes: number
}

export interface LocationDef {
  id: string
  name: string
  description: string
  parentId?: string
  tags?: string[]
  links?: LocationLink[]
}

export interface CharacterDef {
  id: string
  name: string
  /** 必填，驗證器檢查（16 章 §1） */
  age: number
  description: string
  locationId?: string
  tags?: string[]
}

export interface StartDef {
  locationId: string
  /** 開局時間（分鐘，第 1 天 0:00 起算） */
  time: number
  protagonist: {
    name: string
    age: number
    pronouns: string
    description: string
  }
  /** 開局就存在的 NPC id（取自 characters） */
  npcIds?: string[]
}

export interface WorldMeta {
  id: string
  name: string
  /** 城市名（D14：架空城市「滬海市」） */
  city: string
  era: string
  description: string
  author?: string
}

/**
 * base：完整的世界（有世界概述、地點與開局），疊加時取代前面的 meta / setting / start；
 * addon：擴充包（例如匯入的世界書），只增加或覆蓋條目、地點與角色。
 */
export type WorldPackKind = 'base' | 'addon'

export interface WorldPack {
  format: typeof WORLD_PACK_FORMAT
  version: number
  kind: WorldPackKind
  meta: WorldMeta
  /** 世界概述：常駐注入 setting 類別 */
  setting: string
  lore: LoreEntry[]
  locations: LocationDef[]
  characters: CharacterDef[]
  start?: StartDef
  /** 世界書匯入時的地名替換表（D14），例：{ "上海": "滬海市" } */
  nameMap?: Record<string, string>
  /** 世界書的掃描深度：往回看幾段正文找關鍵字 */
  scanDepth?: number
}

/** 合併後、管線實際使用的世界。 */
export interface World {
  meta: WorldMeta
  setting: string
  lore: LoreEntry[]
  locations: Record<string, LocationDef>
  characters: Record<string, CharacterDef>
  start?: StartDef
  scanDepth: number
}
