// 世界包：可以由玩家修改、疊加與分享的世界資料（P6 資料驅動）。
// 一個存檔使用一串世界包，後面的包以 id 覆蓋前面的同名項目（mergePacks）。

import type { BodyPartId, ScheduleSlot } from '../core/state'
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
  /**
   * 誰知道（02 章 §2.5「知識與主角認知分開」）：narrator＝敘事模型可以知道、用來寫伏筆，但主角不知道——只送給正文，
   * 送的時候標明主角不知道；省略或 all＝主角也知道。知識解鎖（13 章）由模組的記憶過濾掛點把它改成 all
   */
  audience?: 'narrator' | 'all'
  /** 原世界書的條目 ID */
  sourceEntry?: number
  /** 玩家備註，不送給 AI */
  note?: string
}

export interface LocationLink {
  to: string
  /** 移動所需的遊戲分鐘（連結是雙向的；判定的移動沿連結走最短路徑，ADR 0038） */
  minutes: number
  /** 交通方式（給人看、偶遇表比對），例：電梯、地鐵。1–20 字；省略：走路或不重要（ADR 0038） */
  via?: string
}

export interface LocationDef {
  id: string
  name: string
  /** 其他叫法（例：「大堂」）。比對時正規化（簡繁、全形、空白），見 ADR 0009 */
  aliases?: string[]
  description: string
  /** 在哪個地點裡面（大樓 → 區 → 樓層 → 單位；ADR 0038）。門禁、時段這類規則沿上層往上找 */
  parentId?: string
  /**
   * 樓層（整數，地下是負數）：只給地圖排版與顯示。只來自世界包，敘事新建的地點沒有（敘事不能建立樓層，INV-55）
   */
  level?: number
  /**
   * 這個地點是什麼樣的地方（只是描述，規則與判定不讀，INV-56）。世界包寫的；遊戲中加的與功能衍生的由 core.space 合併
   * （Kernel.locationOf 回傳的就是合併後的）
   */
  tags?: string[]
  links?: LocationLink[]
  /** 這個地點有的動作按鈕（模組登錄的動作 id，04 章 §3.1 Location.actions；只影響 at: 'listed' 的動作，ADR 0013） */
  actions?: string[]
  /** 誰的住家（角色 id）：還不認識他、也沒來過時，地圖不列 */
  homeOf?: string
}

export interface CharacterDef {
  id: string
  name: string
  /** 其他稱呼（例：「小周」「周姐」）。比對時正規化，見 ADR 0009 */
  aliases?: string[]
  /** 必填，驗證器檢查（16 章 §1） */
  age: number
  description: string
  /** 常駐地點：作息沒寫到的時間在這裡；省略＝不固定，不會自動在場 */
  locationId?: string
  /** 作息（ADR 0077）：由上到下第一段符合的算數（world/schedule.ts） */
  schedule?: ScheduleSlot[]
  /** 只有主角認識他（開局名單，或在故事裡登場過）才照作息自己出現：某個劇本才有的人用 */
  knownOnly?: true
  tags?: string[]
}

export type { ScheduleSlot }

export interface StartDef {
  locationId: string
  /** 開局時間（分鐘，第 1 天 0:00 起算） */
  time: number
  protagonist: {
    name: string
    age: number
    pronouns: string
    /** 背景與其他 */
    description: string
    /** 身體部位（ADR 0048）；省略時從描述裡「身高：…」這種行現算 */
    parts?: Partial<Record<BodyPartId, string>>
  }
  /** 開局就存在的 NPC id（取自 characters） */
  npcIds?: string[]
  /**
   * 開局的模組初始值（模組 id → JSON 物件）：開局的錢、衣服、關係……（ADR 0030）。格式由各模組定義；
   * 模組的 initState 從 world.start?.modules?.[自己的 id] 讀，讀進來的值自己做結構檢查與夾值（不信任資料）
   */
  modules?: ModuleData
  /** 開新遊戲時可以勾的項目（world/start.ts 的 applyStart；ADR 0049 §6）。都不勾＝上面的開局，一字不差 */
  options?: StartOption[]
  /** 開場：給第一段正文的一兩句，從哪個場面開始（ADR 0057）。存進 GameState.opening，還沒有任何紀要時才送 */
  opening?: string
  /** 開局時玩家可以改的數字（ADR 0057）：核心不知道它是錢還是別的 */
  numbers?: StartNumber[]
  /** 玩家對這個世界的開局資料改過的幾筆（合併世界包時放進來） */
  edits?: StartEdit[]
}

/** 開局資料裡一份清單（start.modules[module][list]）的一筆修改（ADR 0086）。清單要疊好勾選項目之後才定，所以在 applyStart 最後套用 */
export interface StartEdit {
  /** 哪個完整世界（meta.id） */
  world: string
  /** 哪個劇本；空字串＝沒選劇本 */
  option: string
  module: string
  list: string
  id: string
  /** 改完（或新增）的整筆；null＝拿掉 */
  item: Record<string, unknown> | null
}

/** 開局可以改的一個數字：寫到 start.modules[module][list] 裡 id 是 item 的那一筆的 key */
export interface StartNumber {
  id: string
  label: string
  module: string
  list: string
  item: string
  key: string
  min: number
  max: number
}

/** 開局的一個勾選項目：勾了就把自己的資料疊在開局上 */
export interface StartOption {
  id: string
  label: string
  hint?: string
  /** 勾了哪一個才出現（那一個要排在前面） */
  needs?: string
  /** 取代預設的主角描述 */
  description?: string
  /** 取代 */
  locationId?: string
  /** 取代 */
  npcIds?: string[]
  /** 疊在 start.modules 上（規則同 mergeModuleData）；鍵的值是 null 就拿掉那個鍵 */
  modules?: ModuleData
  /** 勾了之後，再從世界資料的一份清單挑幾個 */
  picks?: StartPicks
  /** 這一項是劇本（ADR 0057）：介面畫成卡片，一次最多一個；pitch 是卡片上的一兩句話 */
  scenario?: { pitch: string }
  /** 選了它就等於也勾了這些（id；要排在它前面，不能是另一個劇本）：先疊它們，自己的資料疊在後面 */
  includes?: string[]
  /** 取代 StartDef.opening */
  opening?: string
  /** 單選的一組（值是那一組的標題）：同一組一次只算一個，介面畫成下拉選單 */
  group?: string
  /** group 的成員：稱呼是這些之一時預先選它；組裡沒有寫這一欄的那個是其他稱呼的預設 */
  pronouns?: string[]
  /** 另外勾了某個項目（要排在前面）時，接在 modules 之後再疊的資料（key 是那個項目的 id） */
  variants?: Record<string, ModuleData>
}

export interface StartPicks {
  /** 清單在 world.modules[module][from]：每筆要有 id、name */
  module: string
  from: string
  /** 只列這個鍵是 true 的 */
  where?: string
  /** 挑的 id 寫到 start.modules[module][to] */
  to: string
  title: string
  /** 預先挑好的 id */
  default?: string[]
}

/**
 * 曆法（01 章 §3.1：星期、日期由遊戲第幾天與開局日期推導；06 章 §7.1）。base 世界包提供；
 * 沒有曆法的世界只用「第 N 天」（週以 7 天、月以 30 天計，給 tick 用）。
 * 日期不存進狀態，一律由遊戲時間推導（INV-18）。計算在 world/calendar.ts。
 */
export interface CalendarDef {
  /**
   * gregorian：公曆（閏年照公曆規則；星期由日期算出）。
   * custom：自訂（每個月的天數固定、沒有閏年；星期從 startWeekday 開始循環）。
   */
  system: 'gregorian' | 'custom'
  /** 第 1 天的日期「年-月-日」，月與日從 1 起，例 "2025-09-01" */
  start: string
  /** 星期的名稱，依序循環。公曆要 7 個、從星期一開始（預設「週一」到「週日」）；custom 可以任意個，省略時不用星期 */
  weekdays?: string[]
  /** custom：第 1 天是 weekdays 的第幾個（0 起，預設 0） */
  startWeekday?: number
  /** 月份。custom 必填（名稱與天數）；公曆可以只給 12 個名稱，覆寫月份的寫法 */
  months?: { name: string; days?: number }[]
  /**
   * 日期的寫法，巨集：{year}、{month}（數字）、{monthName}、{day}、{weekday}。
   * 預設：公曆「{year} 年 {month} 月 {day} 日」；custom 有月份名稱時「{year} 年 {monthName} {day} 日」
   */
  format?: string
}

/**
 * 一天裡的時段（04 章 §5；ADR 0020）：從 start 開始，到下一個時段的 start 為止（最後一個跨過午夜接回第一個）。
 * 世界包的 base 包可以自己定（dayParts）；省略時用框架的預設（world/calendar.ts 的 DEFAULT_DAY_PARTS，04 章 §5 的五個時段）。
 * 框架目前用它決定世界包角色什麼時候回到常駐地點（pipeline/context.ts 的 presentNpcIds）；之後樓層營業、偶遇也照它。
 */
export interface DayPartDef {
  /** 給程式用的 id，例 "day"（04 章 §5 的 DayPhase） */
  id: string
  /** 給人看的名稱，例「白天」 */
  name: string
  /** 開始的時刻「HH:MM」 */
  start: string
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
 * 題材與世界觀模組的資料（ADR 0030）：模組 id → JSON 物件（物品目錄、衣櫃部位、生活檔次、狀態標籤範本……）。
 * 框架不知道各模組資料的格式：清理時只確認每個值是 JSON 物件，格式由模組自己解析（GameModule.checkData 回報問題）。
 * 合併規則見 world/pack.ts 的 mergeModuleData
 */
export type ModuleData = Record<string, Record<string, unknown>>

/**
 * 對某一份清單裡一筆的修改（ADR 0072）：同名清單合併（ModuleData）要整份清單才蓋得過去，這個只寫改過的那一筆。
 * 每一筆自己說得清楚改的是哪裡，合併時不用知道有哪些模組。清單由模組宣告（GameModule.lists，world/lists.ts）
 */
export interface ListEdit {
  /** 哪個模組的資料，與清單在裡面的位置（一層一個鍵） */
  module: string
  path: string[]
  /** 用哪個欄位認是哪一筆 */
  key: string
  /** 那一筆在底下的世界包裡的 key 欄位（改了名字也不變）；底下沒有的＝新增的 */
  of: string
  /** 改成的整筆；null＝拿掉 */
  item: Record<string, unknown> | null
}

/**
 * 狀態欄與面板的一個分頁（ADR 0035）：依「類別」分頁（例：錢、身體、衣著），不依模組。
 * 模組以 GameModule.tabs 宣告自己用到的分頁、以 StatusGroup.tab / PanelDef.tab 指定放在哪一頁；
 * 世界包以 WorldPack.tabs 改名、改順序、加新的分頁，或把某個群組、面板改放到別頁
 */
export interface TabDef {
  /** 分頁 id：整個遊戲一個命名空間，慣例用類別的英文小寫（例：money），不用模組 id */
  id: string
  /** 頁籤上的字 */
  title: string
  /** 介面 GameIcon 的名稱 */
  icon?: string
  /** 小的在前；預設 100 */
  order?: number
  /**
   * 版面（ADR 0044 §4）：apps＝這一頁的遊戲面板畫成圖示格（圖示、名稱、角標）；device＝這一頁是一支裝置（ADR 0052）：
   * 有自己的桌面，直接放在這一頁的面板與寫了 app 的分頁各是裡面的一個 App，狀態欄不列這一頁。省略：一般的清單。其他值當成沒寫
   */
  layout?: 'apps' | 'device'
  /** 這一整頁（群組、面板、按鈕）改成某支裝置裡的一個 App（ADR 0052） */
  app?: TabApp
}

/**
 * 整個分頁放進裝置（ADR 0052）。on 指到的分頁沒有載入、不是裝置版面、或這一頁自己就是裝置時，當成沒寫：留在狀態欄。
 * 沒寫的 title、icon、order 照分頁的；group＝桌面上的分組標題（'dock'＝底列）；accent＝#rrggbb。世界包寫了 app 時整個取代
 */
export interface TabApp {
  on: string
  title?: string
  icon?: string
  accent?: string
  order?: number
  group?: string
}

/** 世界包對分頁的設定（ADR 0035）。所有包依序合併：defs 依 id（同 id 逐欄覆蓋、新的接在後面），assign 逐鍵取代 */
export interface TabLayout {
  /**
   * 分頁的定義：同 id 的逐欄覆蓋模組宣告的（有寫的欄位取代：改名、改圖示、改順序；沒寫的照模組的）；新的 id 是新的分頁。
   * 每一筆都要有 id 與 title（清理時檢查）
   */
  defs?: TabDef[]
  /**
   * 狀態欄群組或面板的 id → 分頁 id：改放到別頁（例：{ "inventory.items": "clothing" }）。群組與面板同 id 時兩個一起改。
   * 指到不存在的分頁時不改（照模組的）。世界包共用、模組選載：指到沒載入的模組的群組、面板或分頁時略過，不算問題；
   * 指到已載入的模組卻沒有的群組或面板（打錯字）、模組目錄裡都沒有的分頁，Kernel.dataProblems 回報（ADR 0035「選載的模組」）
   */
  assign?: Record<string, string>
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
  /**
   * 拿掉這些人物（id；ADR 0046 §6）：疊加時把前面的包與這個包自己的同 id 人物拿掉，後面的包可以再加回來。
   * 玩家停用單一內建人物用它（寫在「玩家修改」包）。別的資料還指著他時略過，問題由 pipeline 的 worldProblems 回報
   */
  removeCharacters?: string[]
  start?: StartDef
  /** 曆法（只有 base 包的有效）；省略時只用「第 N 天」 */
  calendar?: CalendarDef
  /** 一天裡的時段（只有 base 包的有效）；省略時用框架的預設（ADR 0020） */
  dayParts?: DayPartDef[]
  /** 世界書匯入時的地名替換表（D14），例：{ "上海": "滬海市" } */
  nameMap?: Record<string, string>
  /**
   * 世界書的掃描深度：往回看幾輪正文找關鍵字（0–10，0＝不用正文）。只是這個世界的預設值，玩家的設定優先
   * （SessionOptions.scanDepth；ADR 0025）；省略時 DEFAULT_SCAN_DEPTH（1）
   */
  scanDepth?: number
  /**
   * 題材與世界觀模組的資料表（模組 id → JSON 物件；ADR 0030）。所有包依序合併（不只 base；mergeModuleData），
   * 加購包可以補物品目錄、服裝規範。開局的模組初始值在 start.modules（跟著 start 取 base 包的）
   */
  modules?: ModuleData
  /**
   * 只改清單裡的幾筆（ADR 0072）：這個包的 modules 併進去之後套用（world/lists.ts 的 applyEdits）。
   * 底下沒有那一份清單（所在的包關掉了）時不套，資料留著
   */
  edits?: ListEdit[]
  /** 只改開局資料裡的幾筆（ADR 0086；world/start.ts 的 applyStart 套用） */
  startEdits?: StartEdit[]
  /** 狀態欄與面板的分頁（ADR 0035）：改名、改順序、加分頁、改放；所有包依序合併 */
  tabs?: TabLayout
}

/** 合併後、管線實際使用的世界。 */
export interface World {
  meta: WorldMeta
  setting: string
  lore: LoreEntry[]
  locations: Record<string, LocationDef>
  characters: Record<string, CharacterDef>
  start?: StartDef
  /** 曆法；省略時只用「第 N 天」 */
  calendar?: CalendarDef
  /** 一天裡的時段；省略時用框架的預設（DEFAULT_DAY_PARTS，ADR 0020） */
  dayParts?: DayPartDef[]
  /** 掃描深度的預設值（0–10；玩家的設定優先，pipeline/session.ts 的 scanDepthOf） */
  scanDepth: number
  /**
   * 所有包合併後的模組資料（ADR 0030）；loadWorld / mergePacks 一定會填（沒有時是 {}）。
   * 型別保留可選：舊的 World 字面值（測試、介面）不用改。模組讀自己的：world.modules?.[自己的 id]；
   * 資料缺的欄位用模組的預設（預設不寫世界觀名詞）。載入後不變，模組可以用 WeakMap<World, 解析好的資料> 快取
   */
  modules?: ModuleData
  /**
   * 所有包合併後的分頁設定（ADR 0035）；loadWorld / mergePacks 一定會填（沒有時 { defs: [], assign: {} }）。
   * 型別保留可選（舊的 World 字面值）。kernel 讀它（Kernel.tabs、Kernel.status、Kernel.panels）
   */
  tabs?: TabLayout
}
