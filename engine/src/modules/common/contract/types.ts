// contract 的型別（工單 M5-contract；06 章 §6；ADR 0042 §2、§5、§6）。

import type { GameTime } from '../../../kernel'

export const CONTRACT_ID = 'contract'
/** 正文談成、沒有範本的協議（note_contract）：條文只存不執行 */
export const STORY_KIND = 'story'

/** 一個數，或一個範圍：範圍照邀約的 terms.tilt 內插（0 → 第一個、1 → 第二個；預設 0.5） */
export type Amount = number | [number, number]

/** 引擎執行的條款類型（工單 §3）；其他字串或省略＝敘事條款（只顯示原文） */
export const CLAUSE_TYPES = ['revenue_share', 'min_hours', 'guarantee', 'debt_offset', 'penalty', 'fee', 'rent', 'deposit'] as const
export type ClauseType = (typeof CLAUSE_TYPES)[number]

/** 各類型一定要有的參數 */
export const REQUIRED_PARAMS: Record<ClauseType, readonly string[]> = {
  revenue_share: ['share'],
  min_hours: ['hours'],
  guarantee: ['amount'],
  debt_offset: ['total', 'monthly'],
  penalty: ['amount'],
  fee: ['amount'],
  rent: ['amount'],
  deposit: ['amount'],
}

export interface ClauseDef {
  /** 條款編號，例："6.3" */
  number: string
  /** 引擎執行的類型；其他字串或省略＝敘事條款 */
  type?: string
  /** 條文原文。{名稱} 換成參數（整數加千分位），{名稱%} 換成百分比（0.2 → 20%） */
  text: string
  params?: Record<string, Amount>
  /** true：隱藏（摺疊在附件）；數字：對方的透明度（terms.transparency）低於它時隱藏 */
  hidden?: boolean | number
  /** 幾天後發作（簽約時定下日子：範圍用 stableUnit）；任何條款都可以有 */
  trigger?: TriggerDef
}

export interface TriggerDef {
  afterDays: Amount
  text: string
  stress?: number
}

export interface ContractTemplate {
  id: string
  /** 合約的種類（employment、lease……開放）：同一方、同一 kind、同一標的的新合約取代舊的 */
  kind: string
  title: string
  /** 細讀要幾分鐘（預設 20） */
  readMinutes?: number
  /** 邀約幾天內有效（預設 3） */
  days?: number
  clauses: ClauseDef[]
  /** 簽約時發給主角的物品（物品目錄的 id；會員卡、門禁卡），合約結束收回。租約的卡由住處模組發，不寫在這裡 */
  grants?: string[]
}

/** 在哪個地點可以要哪一份合約（櫃台）；地點含它底下的地點 */
export interface ContractDesk {
  place: string
  template: string
  /** 按鈕上的字 */
  label: string
  party: string
  partyName?: string
  subject?: string
}

/** world.modules.contract */
export interface ContractData {
  templates: ContractTemplate[]
  desks?: ContractDesk[]
}

/** world.start.modules.contract：開局就有的合約（例：老小區的租約）。不扣錢、不加支出（開局資料自己寫好） */
export interface ContractStart {
  /** termDays：開局起算過幾天到期（省略＝沒有期限） */
  contracts: { id: string; template: string; party: string; partyName?: string; subject?: string; position?: string; positionTitle?: string; termDays?: number }[]
}

export interface Clause {
  number: string
  type?: string
  /** 換好參數的條文 */
  text: string
  params: Record<string, number>
  hidden: boolean
  /** 主角細讀過（或發作、解約時攤開） */
  read: boolean
  /** 簽約時定下（合約才有）：哪一天發作 */
  trigger?: { at: GameTime; text: string; stress?: number }
  triggered?: GameTime
}

/** 邀約與合約的條款共有的部分 */
export type ClauseBase = Omit<Clause, 'trigger'>

/** 邀約裡的條款：發作的日子還沒定（簽約時才用 stableUnit 定），所以記天數（照抄範本） */
export interface OfferClause extends Omit<Clause, 'trigger'> {
  trigger?: TriggerDef
}

export interface Parties {
  party: string
  partyName?: string
  subject?: string
  position?: string
  positionTitle?: string
}

/** 有期限的合約：到期前幾天起可以續（房東照原條件續一期） */
export const RENEW_DAYS = 10
/** 續一期的天數（合約沒有記原本的期限時） */
export const DEFAULT_TERM_DAYS = 30

export interface Offer extends Parties {
  /** 續哪一份合約：簽了是把它的到期日往後延，不另開合約、不再收簽約的錢 */
  renews?: string
  id: string // 'of' + 序號
  template: string
  kind: string
  title: string
  from?: string
  at: GameTime
  expires: GameTime
  clauses: OfferClause[]
}

export interface Contract extends Parties {
  id: string // 'ct' + 序號；開局的用資料給的 id
  template: string
  kind: string
  title: string
  signedAt: GameTime
  status: 'active' | 'ended'
  /** 到期的時刻（那一天的開頭）：過了就由每天的 tick 照對方終止的流程結束 */
  endsAt?: GameTime
  /** 一期幾天（有 endsAt 的合約）：續約照這個往後延 */
  termDays?: number
  endedAt?: GameTime
  endReason?: 'replaced' | 'player' | 'party'
  clauses: Clause[]
  /** 墊付款還沒扣完的（debt_offset 的 total 合計；換約時併進新合約） */
  owed: number
  /** text：違反當時的條文（條文之後可能改；舊存檔沒有） */
  breaches: { period: number; number: string; note: string; text?: string }[]
  /** 簽約時替這份合約開了鎖住的月租（add_expense）：結束時才送 end_expense（開局的合約沒有，免得 economy 拒絕「沒有這筆固定支出」） */
  expense?: true
}

export interface ContractState {
  contracts: Contract[]
  offers: Offer[]
  /** 合約 id → 月份（periodIndex 'month'）→ 上班的分鐘與收入（shift_worked）；只留最近 3 個月 */
  progress: Record<string, Record<number, { minutes: number; pay: number }>>
}

/** contract.view 的一條（只有看得到的） */
export interface ClauseView {
  number: string
  type?: string
  text: string
  /** 隱藏的條款因為「你見過這條」（contractInsight）才看得到 */
  seen?: boolean
  /** 發作的時間 */
  triggered?: GameTime
}

export interface ContractView {
  id: string
  title: string
  party: string
  partyName?: string
  kind: string
  status: 'offer' | 'active' | 'ended'
  expires?: GameTime
  clauses: ClauseView[]
  /** 還有幾條附件沒細讀（看不到的條款數） */
  folded: number
}

/** contract.preview 的值 */
export interface ContractPreview {
  title: string
  kind: string
  clauses: Clause[]
  /** 簽約要先付的（fee ＋ rent × prepay ＋ deposit） */
  upfront: number
  /** rent 的合計 */
  monthly: number
}

/** 貢獻點 contractInsight（參數 party）的值：這一方的隱藏條款當成看得到 */
export const INSIGHT_POINT = 'contractInsight'
/** 貢獻點 shiftTerms（occupation 收集） */
export const SHIFT_TERMS_POINT = 'shiftTerms'

/** 保留最近幾個月的上班紀錄 */
export const PROGRESS_MONTHS = 3
