// 核心型別：遊戲時間、實體、場景模式、事件、判定摘要、回合紀要。
// 對應設計書 01 章（指令、事件、NarrativeBrief、SceneMode）與 02 章 §2.2.1（回合紀要）。

export type EntityId = string

/** 遊戲時間：從開局起算的分鐘數。顯示時換成「第 N 天 HH:MM」。 */
export type GameTime = number

export const MINUTES_PER_DAY = 24 * 60

/**
 * 遊戲時間的結構上限（BND-1）：2^50 分鐘（約 21 億年）。時間推進到超過它就看成寫錯（結構檢查），不記錄；
 * 和 JavaScript 的安全整數（2^53）之間留了餘裕，之後的推進仍然精確（INV-4）。不是劇情上的上限（ADR 0007：時間不設上限）
 */
export const GAME_TIME_MAX = 2 ** 50

/** 遊戲能記錄的時間（結構檢查）：安全整數、絕對值不超過 GAME_TIME_MAX。推進時間、行程的開始與結束、移動的路程都用它擋溢位 */
export function isGameTime(t: number): boolean {
  return Number.isSafeInteger(t) && Math.abs(t) <= GAME_TIME_MAX
}

/**
 * 玩家手動改資料的事件會套到別的分支（例：倒回之後；ADR 0046 §2），那裡的輪次與時間可能比改的時候早：補上資料時取較早的那個。
 * now 沒有值時（從事件日誌推回舊存檔的事實）用事件的
 */
export const earlier = (at: number, now: number | undefined): number => (typeof now === 'number' ? Math.min(at, now) : at)

export function formatGameTime(t: GameTime): string {
  const day = Math.floor(t / MINUTES_PER_DAY) + 1
  const m = ((t % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY
  const hh = String(Math.floor(m / 60)).padStart(2, '0')
  const mm = String(m % 60).padStart(2, '0')
  return `第 ${day} 天 ${hh}:${mm}`
}

/**
 * 場景模式（01 章 §7、ADR 0014）：一般正文是 narrative；其他模式（直播、親密場景、手機對話、電梯短場景……）由模組登錄
 * （GameModule.scenes），所以這裡是開放的字串。目前的模式存在 GameState.scene。
 */
export type SceneMode = string

/** 一般正文（沒有在任何模式裡） */
export const NARRATIVE_MODE = 'narrative'

/** 進行中的場景模式（01 章 §7）。模式自己的資料（數值、回合）放在登錄它的模組的狀態裡，這裡只放任何模式都有的欄位 */
export interface ActiveScene {
  /** 模式 id（例：intimate） */
  mode: SceneMode
  /** 開始的輪次 */
  turn: number
  /** 開始的遊戲時間 */
  since: GameTime
  /** 主角以外的參與者（人物 id） */
  participants: EntityId[]
}

/** 指令的來源（01 章 §3.2）：介面按鈕、意圖解析、萃取、系統（tick 等）、AI 導演 */
export type CommandSource = 'ui' | 'intent' | 'extraction' | 'system' | 'director'

/** 指令（01 章 §3.1）：所有狀態變更的唯一入口。 */
export interface Command {
  id: string
  type: string
  params: Record<string, unknown>
  source: CommandSource
  /** L1 預定義 / L2 通用修改 / L3 新實體（01 章 §3.3） */
  tier: 1 | 2 | 3
  /**
   * 意圖解析認為玩家這句話有歧義（例：只說「好吧……」）：主角的重大決定先問玩家（確認請求），不直接執行（01 章 §3.6、ADR 0008）。
   * 只對重大決定有作用，也只看意圖解析送來的指令。
   */
  ask?: boolean
  /** 玩家在執行前挑過怎麼做（CommandHandler.choose），挑的已經併進 params。只由管線設定，AI 與介面寫的不算 */
  chosen?: true
  /** 補記（ADR 0068）：看起來已經記過、玩家說是另外一筆，不要再比是不是同一筆。只由 kernel 設定，AI 與介面寫的不算 */
  again?: true
  /**
   * 後續指令（01 章 §3.5 followUps、ADR 0012）：送出它的指令 id，或觸發它的事件 id（ev…）。
   * 只由 kernel 的 ModuleContext.dispatch 設定；後續指令的來源一律是 system。
   */
  parentCommandId?: string
  /** 後續指令：送出它的模組 id（例：行事曆用它記下項目屬於哪個模組）。只由 kernel 設定，AI 與介面送來的指令沒有 */
  by?: string
}

/** 開局的分支（01 章 §5.2）。舊存檔沒有分支資訊時，所有事件都算在這裡。 */
export const MAIN_BRANCH = 'main'

/**
 * 規則引擎處理後的既成事實（01 章 §3.1、§3.5）。
 * seq 是整個存檔（所有分支）共用的遞增序號：每個事件的 seq 與 id 在所有分支間都唯一，
 * 亂數之後由「存檔種子 + seq」決定（M1-rng），重新判定時新分支的 seq 不同，自然重擲；重生成正文沿用判定事件，不重擲。
 * payload 建立後不可變（kernel 會凍結），reducer 不得把 payload 的物件直接放進狀態。
 */
export interface GameEvent {
  id: string
  seq: number
  turn: number
  type: string
  payload: Record<string, unknown>
  at: GameTime
  /** 所屬分支（01 章 §5.2） */
  branchId: string
  /** 造成這個事件的指令 id（01 章 §3.1 causedBy）；撤銷產生的事件為 `undo:<被撤銷的事件 id>` */
  causedBy?: string
  /**
   * 萃取的記錄（含玩家按補記的）引起的後續（系統替它扣的錢、排的行程……）：引起它的那個指令的 id（沒有指令的是事件 id）。
   * 撤銷那個指令寫的變化時一起撤銷（ADR 0050、0070）。舊存檔沒有
   */
  origin?: string
  /** 玩家自己的決定（按鈕、玩家的話）引起的後續：引起它的那個指令的 id，撤銷那個決定時一起撤銷（ADR 0070）。和 origin 只會有一個。舊存檔沒有 */
  startedBy?: string
  /**
   * 主角的重大決定（有 confirm 的指令）寫的事件：那個決定的標題。萃取又送來同一個決定時不再記；
   * 來源是萃取（或有 origin）的是正文替主角決定的，要通知玩家（ADR 0068）。舊存檔可能沒有
   */
  decision?: string
  /** 造成這個事件的來源：指令的 source；萃取直接寫入的為 extraction；玩家確認後執行的為 ui。決定能不能撤銷 */
  source?: CommandSource
  /** 給人看的一句話（01 章 §3.1）：由擁有者模組的 summary 在事件產生時算好存進來；沒有就不進「本輪狀態變化」面板 */
  summary?: string
  /** 那個指令寫進紀要、和 summary 不同的句子（例：「在便利店買了泡麵（¥8）」）：記在它的第一個事件上，撤銷時從紀要拿掉（ADR 0070）。舊存檔沒有 */
  facts?: string[]
  /** hidden：不在介面顯示（01 章 §3.1，例：隱藏屬性的變化）。省略即 player */
  visibility?: 'player' | 'hidden'
  /**
   * 玩家手動改資料的事件（pipeline 的 runInstant；ADR 0046 §2）：不屬於某一個分支，每個分支的歷史都包含它（lineageOf），
   * 所以重生成、重新判定、切換版本、倒回都不會退回。branchId 只記在哪個分支上改的。舊存檔沒有這個欄位
   */
  manual?: true
  /** manual 事件裡，主角在畫面上做的事（CommandHandler.app），不是玩家改資料：本輪變化不標「你改的」。舊存檔沒有 */
  app?: true
  /**
   * 再記一次（ADR 0060）：新的記錄動到玩家改過的地方，照玩家改的再寫一次。值是玩家改的那個事件（manual）的 id。
   * 只屬於這個分支；不引起訂閱（那次修改引起的已經各自在日誌裡）
   */
  restates?: string
}

/** 確認卡上可以換的字（給玩家看；都可省略，介面有預設的說法）。只換字，不改規則：按哪個鈕、不回答會怎樣由指令決定 */
export interface ConfirmationWords {
  /** 同意的按鈕（省略：確認） */
  confirmLabel?: string
  /** 拒絕的按鈕（省略：拒絕） */
  declineLabel?: string
  /** 一句話：不回答會怎樣（省略：這一輪沒有回答，下一輪就作廢） */
  unanswered?: string
}

/**
 * 確認請求（01 章 §3.6、ADR 0008）：主角的重大決定（越線、改造、簽約、職位變更、大額交易），玩家的話有歧義時先問。
 * 存在 GameState.pending，存讀檔後仍在；只活一輪：玩家下一次輸入時沒有回答的作廢（confirmation_expired，和拒絕分開）。
 * 回答（kernel 的 answer 指令）只能來自玩家：介面的確認卡，或意圖解析從玩家這一輪的話解析出的回答。
 */
export interface ConfirmationRequest extends ConfirmationWords {
  /** 請求 id（cf + 提出時的事件序號），回答時用這個 id */
  id: string
  /** 確認後要執行的指令（原樣保存，包括原本的來源） */
  command: Command
  /** 例：「簽署：星芒文化 主播合約」 */
  title: string
  summary: string
  /** 引擎可預知的直接後果 */
  consequences: string[]
  /** 提出的輪次 */
  turn: number
}

/**
 * 給正文的一個方向（劇情鉤子）。寫給 AI 的和玩家看的是兩句話，兩個都要寫（INV-135、ADR 0071）：
 * 玩家看到的地方（照常過停下的理由、紀要、本輪變化）只用 player，提示詞只用 ai
 */
export interface StoryHook {
  /** 寫給 AI 的：發生了什麼、要正文寫什麼。只進提示詞 */
  ai: string
  /** 給玩家看的短短一句：發生了什麼（例：「工作中發生了不愉快的事」）。不寫要正文做什麼 */
  player: string
}

/** 交給敘事管線的判定摘要：地點、時間、結果由引擎決定，AI 不得改變（01 章 §3.5、§4.2）。 */
export interface NarrativeBrief {
  sceneMode: SceneMode
  location: string
  /** 判定完的時間（正文開始的時刻） */
  time: GameTime
  /** 這一輪開始時的時間（判定之前；WB-2：判定摘要寫「這一輪從幾點到幾點」）。舊的判定摘要沒有 */
  start?: GameTime
  participants: EntityId[]
  /**
   * 這一輪隔空往來、不在主角身邊的人（ADR 0062；pipeline 的 remoteNpcIds）。
   * 記帳時萃取沒有標的人補 role remote 的人物標籤。沒有時不寫
   */
  remote?: EntityId[]
  facts: string[]
  /**
   * 上一段正文之後（萃取照正文推進時間時）引擎判定的結果（例：行程結束時的缺席判定）：正文還不知道，這一輪寫進正文
   * （ADR 0012、0018）。上一輪的萃取階段沒有判定出東西時沒有
   */
  carried?: string[]
  /** 可用的劇情鉤子（行事曆提醒等），寫給 AI 的那一句（StoryHook.ai）；上一輪萃取階段產生的鉤子也在這裡（排在前面）。不給玩家看 */
  hooks?: string[]
  /** 同一批鉤子給玩家看的那一句（StoryHook.player），順序和 hooks 相同；不進提示詞。舊的判定摘要沒有 */
  happened?: string[]
  /** 被驗證器拒絕的意圖，讓 AI 知道哪些事沒有發生（給人看的文字，不含指令 id 與來源） */
  rejected?: string[]
  /** 等玩家回答、這一輪還沒有發生的行動（01 章 §3.6；玩家的話有歧義時才有） */
  pending?: string[]
  /**
   * 回想線索（02 章 §3.1、ADR 0010）：意圖解析提出的、這一輪提到或要接續的過去的人、事、約定。正文的記憶檢索拿它當查詢的一部分；
   * 不寫進判定摘要的文字。重生成正文沿用（判定摘要存在 turn_resolved）。沒有就省略
   */
  recall?: string[]
  /**
   * 安靜的一輪（ADR 0038 §5、INV-59）：判定之後沒有進行中的場景模式、沒有被拒絕的行動、沒有等玩家確認的事、
   * 沒有劇情鉤子（含上一輪帶過來的）時，不呼叫正文與萃取，正文由引擎照判定摘要寫成系統紀錄。重生成正文時不沿用（寫真正的正文）
   */
  quiet?: boolean
}

/** 人物標籤（02 章 §2.2.1）。 */
export interface CharacterTag {
  id: EntityId
  name: string
  role: 'present' | 'mentioned' | 'remote'
  /** 只有隔空往來（NarrativeBrief.remote）：這個標籤不說明他人在哪裡（presentNpcIds 第 3 條略過；INV-74） */
  apart?: true
}

/** 回合紀要（02 章 §2.2.1）：引擎事實 + 萃取的 narrativeLine，寫入事件記憶並顯示於狀態欄。 */
export interface TurnRecord {
  id: string
  turn: number
  time: GameTime
  location: string
  sceneMode: SceneMode
  characters: CharacterTag[]
  /** 引擎已確認的事實（判定結果） */
  facts: string[]
  /** 萃取器從正文寫出的一句話（≤ 60 字） */
  narrativeLine: string
  /** 組裝後的紀要文字（≤ 120 字），記憶與狀態欄都用這個 */
  text: string
  /** 這筆紀要擁有的事件；其他紀要只能引用（02 章 §2.2.2 事件歸屬） */
  ownedEventIds: string[]
  refRecordIds: string[]
  parentRecordId?: string
  status: 'open' | 'final'
  /**
   * 重要度 1–5（02 章 §2.2.1）：萃取初判（沒有給時 2），再取這一輪擁有的事件的下限（EventDef.importance）的最大值。
   * 記憶檢索的打分用（ADR 0010）。舊存檔沒有，當作 2
   */
  importance?: number
}

/**
 * 章節摘要（02 章 §2.3）：一段時間的回合紀要壓縮成的一段文字。由一輪最後的「整理記憶」請 AI（summarization）寫，
 * 存在 chapter_summarized 事件的 payload（重播不呼叫 AI；ADR 0010）。
 * 多長、幾條寫在摘要的提示詞（300–500 字、重要事實最多 8 條、每條 40 字內），程式只截到寬鬆的安全網（ADR 0019、0021、0023）
 */
export interface ChapterSummary {
  /** ch + 這個分支上的第幾章（1 起） */
  id: string
  fromTurn: number
  toTurn: number
  /** 這一章第一筆與最後一筆紀要的時間 */
  fromTime: GameTime
  toTime: GameTime
  /** 摘要（安全網：CHAPTER_TEXT_MAX 字） */
  text: string
  /** 本章確立、之後要記得的事實（不限條數；每條的安全網：KEY_FACT_TEXT_MAX 字） */
  keyFacts: string[]
  /** 這一章出現過的人物 id（紀要的人物標籤，引擎算的，不是 AI 寫的；依出現順序） */
  characters: EntityId[]
}

/** 場景側欄的一列（SceneModeDef.side；ADR 0051）：群眾、聊天室這類和正文同時出現、一句一句跳出來的字 */
export interface SideLine {
  /** 誰；系統訊息可以是空字串 */
  who: string
  text: string
  /** gift：送東西；event：系統訊息；host：這個場合的主人；me：主角。省略＝一般的一句。gift 與 event 只來自引擎排的，AI 不能寫 */
  kind?: 'gift' | 'event' | 'host' | 'me'
  /** 給人看的數字，例「¥30」；由模組填，不由 AI */
  amount?: string
  /** amount 的數字：畫面上標 by 的合計（SceneStat）在這一列跳出來時往上加這麼多 */
  value?: number
  /** 常來的人 */
  regular?: true
  /** 熱鬧的：前後跳得比較快 */
  hot?: true
}

/** 一段正文的側欄：和正文一起屬於那一版。引擎排的（送東西、系統訊息）一定都在，不管 AI 有沒有寫出來 */
export interface NarrativeSide {
  lines: SideLine[]
  /** 多快，0–1（pipeline 的 releaseOffsets） */
  pace: number
  /** ai：AI 寫的；fallback：玩家關掉 AI，用引擎準備的句子；none：沒寫出來，只有引擎排的，可以再試（rerunSide） */
  source: 'ai' | 'fallback' | 'none'
  /** 沒有照平常寫完的理由，原樣給玩家看（dev/architecture.md §35） */
  reason?: string
}

/** 一輪的正文（含 Swipe 後的多個版本時，以 versionId 區分）。 */
export interface NarrativeEntry {
  turn: number
  versionId: string
  playerInput: string
  body: string
  recordId: string
  /** 安靜的一輪（ADR 0038 §5）：body 是引擎寫的系統紀錄（判定摘要的事實），不是 AI 的正文。之後的 prompt 標成（系統紀錄） */
  quiet?: boolean
  /** 場景的側欄（SceneModeDef.side）；之後的 prompt 不會自動帶，要用的由模組自己的片段讀 */
  side?: NarrativeSide
}
