// organization 的型別（工單 M5-organization；08 章 §1、§4、§5、§6.4；ADR 0042 §3、§4、§7）。
import type { GameTime } from '../../../kernel'

/** 組織文化的四個引擎用數值（0–100）：不進 prompt、不進面板（INV-66），介面只顯示印象 */
export interface Culture {
  /** 剝削度：合約條件（tilt）、升級壓力、拒絕的後果 */
  exploitation: number
  /** 透明度：隱藏條款、看穿的速度 */
  transparency: number
  /** 保護力：拒絕的後果、暗流的機率 */
  protection: number
  /** 內部關係：M5 沒有讀者（M7 的消息傳播） */
  cohesion: number
}

export const CULTURE_FIELDS = ['exploitation', 'transparency', 'protection', 'cohesion'] as const

/** 一類組織有哪些職能、多大規模時怎麼併成幾個人（08 §4.2）。內容都在世界資料，程式不認得任何一個職能 */
export interface StaffDef {
  /** 依列出的順序。name：職能（管理）；title：做這件事的人叫什麼（負責人），省略＝name */
  functions: { id: string; name: string; title?: string }[]
  /** 依 upTo 由小到大，用第一個 scale ≤ upTo 的；都不符合時一個職能一個人 */
  packs: { upTo: number; groups: string[][] }[]
}

/** 職位的薪資覆寫（形狀同 occupation 的 pay；這個模組不解讀，原樣交給 jobs） */
export type PayOverride = Record<string, number | [number, number] | 'month' | 'shift'>

export interface PositionDef {
  id: string
  title: string
  /** 職業 id（occupation 的資料） */
  occupation: string
  /** 合約範本 id（contract 的資料）：應徵、換到這個職位都要簽它 */
  contract?: string
  /** 能看到後台（合約、分帳）：之後簽這個組織的合約時，隱藏條款標「你見過這條」（08 §5.4） */
  backstage?: boolean
  pay?: PayOverride
}

export interface OrgDef {
  id: string
  name: string
  aliases?: string[]
  /** studio、company、venue……（開放；工作人員照它找，事件表可以用它篩） */
  type: string
  /** 地點 id：工作的地方（員工的營業時段例外、應徵按鈕都在這裡或它的下層） */
  location: string
  /** 成員規模：決定工作人員的打包方式 */
  scale: number
  archetype?: string
  /** 直接給文化（不套原型、不偏移） */
  culture?: Culture
  /** 真實的氛圍（省略：原型的 vibe） */
  vibe?: string
  /** 表層的氛圍：剛接觸時感受到的 */
  presentedVibe: string
  /** 給 AI：這間組織的樣子、行規、常見情況 */
  description: string
  /** 明面業務、實際業務（實際業務看穿之後才進 prompt） */
  facade?: string
  trueBusiness?: string
  positions: PositionDef[]
  /** 開放應徵的職位 id；省略＝不招人 */
  hire?: string
  /** 內規原文（給 AI 引用） */
  policies?: string[]
  /** 風聲（13 章 §1；ADR 0054）；省略＝永遠沒有風聲 */
  heat?: Heat
}

export type Heat = 'low' | 'medium' | 'high'
export const HEATS: readonly Heat[] = ['low', 'medium', 'high']

/** 查緝的資料：文字只寫看得見的場面與手續 */
export interface RaidData {
  /** weights：沒事、罰款、被帶走；chance 是每小時 */
  levels: Record<Heat, { label: string; chance: number; weights: [number, number, number]; fine: [number, number] }>
  text: string
  /** {amount}、{days} 會換掉 */
  hooks: { clear: string; fine: string; held: string }
  /** 沒事、罰款、被帶走各加多少壓力 */
  stress: [number, number, number]
  held: { days: [number, number]; tag: string; description: string; blocks: string[]; experience: string; place?: string }
  /** 查過之後降到低幾天 */
  calmDays: number
}

export type OrgEventKind = 'opportunity' | 'escalation' | 'incident'

export interface OrgEventDef {
  id: string
  kind: OrgEventKind
  /** 哪些組織（比對組織的 id、type、archetype）；省略：全部 */
  orgs?: string[]
  /** 主角要在哪些職位（職位 id）；省略：任何 */
  positions?: string[]
  /** 每小時的基本機率（0–1） */
  chance: number
  /** 發生時的那一句（事實） */
  text: string
  /** 給正文的鉤子（省略：用 text） */
  hook?: string
  /** 機會與升級：確認卡的標題（例：頂班上播） */
  ask?: string
  /** 機會：答應之後給這個職位（同一個組織的職位 id） */
  offer?: { position: string }
  once?: boolean
  cooldownDays?: number
}

export interface DeclineLevel {
  /** 之後收入的倍率（省略：沒有冷處理） */
  factor?: number
  /** 冷處理幾天 */
  days?: number
  /** 加多少壓力 */
  stress?: number
  text: string
}

export type DeclineKey = 'light' | 'medium' | 'heavy'

export interface OrganizationData {
  archetypes: Record<string, { name: string; culture: Culture; vibe?: string }>
  /** 組織的 type → 工作人員；沒有寫的那一類不列工作人員 */
  staff: Record<string, StaffDef>
  /** 原型 id → 職能 → 這種原型的叫法（蓋過 staff 的 title） */
  functionTitles: Record<string, Record<string, string>>
  orgs: OrgDef[]
  events: OrgEventDef[]
  decline: Record<DeclineKey, DeclineLevel>
  /** 暗流的壓力 */
  incident: Record<DeclineKey, number>
  /** 看穿到多少，prompt 換成真實的氛圍與業務 */
  revealAt: number
  /** 文化偏移的幅度 */
  cultureJitter: number
  /** 沒有（或格式不對）時沒有查緝這回事 */
  raid?: RaidData
}

// ---- 狀態 ----

export interface Member {
  org: string
  /** 資料的職位 id；敘事給的新名稱沒有 */
  position?: string
  title: string
  /** 現在做的職業（換成敘事的新名稱時沿用） */
  occupation: string
  backstage: boolean
  contract?: string
  since: GameTime
}

export interface HistoryEntry {
  org: string
  position?: string
  title: string
  backstage: boolean
  since: GameTime
  until: GameTime
}

export interface OrgView {
  impression?: string
  revealed: number
}

export interface ColdEntry {
  org: string
  factor: number
  until: GameTime
  why: string
}

export interface OrganizationState {
  members: Member[]
  /** 做過的職位（離開或換掉的）：你見過這條要用 */
  history: HistoryEntry[]
  views: Record<string, OrgView>
  /** 拒絕之後的冷處理 */
  cold: ColdEntry[]
  /** 風聲的暫時改動（組織 id）；到期的當沒有 */
  heat?: Record<string, { level: Heat; until: GameTime }>
  /** 組織事件發生過的次數與最後一次（`org:entry`；查緝是 `org:!raid`、風聲調高是 `org:!heat`） */
  seen: Record<string, { count: number; last: GameTime }>
}

/** 組織的人員編制：一組職能一個職位 */
export interface StaffGroup {
  title: string
  functions: string[]
}
