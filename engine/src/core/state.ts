// 遊戲狀態的資料形狀：任何世界觀都有的核心欄位（時間、地點、主角、人物、事實、紀要、正文、事件日誌），
// 加上 modules：各模組自己的狀態（state.modules[模組 id]），由模組的 initState 建立。
// 狀態只能經由事件改變（01 章 §5）；寫入點是 kernel 的 apply（engine/src/kernel/kernel.ts），
// 每個事件型別由擁有它的模組的 reducer 處理。

import { newSeed } from './rng'
import type { ActiveScene, ConfirmationRequest, EntityId, GameEvent, GameTime, NarrativeEntry, TurnRecord } from './types'
import { MAIN_BRANCH } from './types'

/** 主角的十四個身體部位（07 章 §2.7；ADR 0048 §1） */
export type BodyPartId = 'height' | 'build' | 'skin' | 'marks' | 'hair' | 'expression' | 'lips' | 'chest' | 'waist' | 'hips' | 'genitals' | 'anus' | 'hands' | 'feet'

export interface BodyPartDef {
  id: BodyPartId
  name: string
  /** overall：整體；part：部位（介面分組） */
  group: 'overall' | 'part'
  /** 輸入框的提示 */
  hint: string
  /** 有內容時每一輪都送給正文 */
  always?: true
  /** 介面預設摺疊 */
  intimate?: true
  /** 不是每輪送的：玩家這一輪的話或上一段正文出現這些詞才送（和世界書同一種比對：文字包含，不分大小寫） */
  keys?: string[]
}

/** 部位的固定清單（顯示與提示詞的順序）。每一欄只有一段文字：會自己消失的樣子（妝、腫、曬紅）是狀態標籤，不寫在這裡 */
export const BODY_PARTS: readonly BodyPartDef[] = [
  { id: 'height', name: '身高', group: 'overall', hint: '例：中等身高，在人群裡不太顯眼', always: true },
  { id: 'build', name: '體型', group: 'overall', hint: '骨架、胖瘦、肌肉線條', always: true },
  { id: 'skin', name: '膚色', group: 'overall', hint: '膚色、膚質', always: true },
  { id: 'marks', name: '特徵', group: 'overall', hint: '痣、胎記、疤、刺青，讓人記得的地方', always: true },
  { id: 'hair', name: '頭髮', group: 'part', hint: '長度、髮色、髮質', always: true },
  { id: 'expression', name: '五官', group: 'part', hint: '眉眼、鼻子、臉型', keys: ['五官', '臉型', '臉頰', '長相', '眉', '眼睛', '睫毛', '鼻', '下巴', '鏡子'] },
  { id: 'lips', name: '口唇', group: 'part', hint: '唇形、厚薄', keys: ['唇', '口紅', '吻'] },
  { id: 'chest', name: '胸部', group: 'part', hint: '大小、形狀', intimate: true, keys: ['胸', '乳', '內衣'] },
  { id: 'waist', name: '腰肢', group: 'part', hint: '腰圍、線條', keys: ['腰', '小腹', '肚臍'] },
  { id: 'hips', name: '臀部', group: 'part', hint: '大小、曲線', intimate: true, keys: ['臀', '屁股', '內褲'] },
  { id: 'genitals', name: '性器', group: 'part', hint: '形狀、毛髮', intimate: true, keys: ['性器', '私處', '私密處', '下體', '下身', '陰部', '陰唇', '陰莖', '腿間', '內褲'] },
  { id: 'anus', name: '後庭', group: 'part', hint: '樣子', intimate: true, keys: ['後庭', '後穴', '肛', '股間'] },
  { id: 'hands', name: '手部', group: 'part', hint: '手型、膚質、指甲的形狀', keys: ['手指', '指尖', '指甲', '手掌', '掌心', '手背', '手腕', '虎口', '雙手'] },
  { id: 'feet', name: '足部', group: 'part', hint: '腳型、膚質', keys: ['腳踝', '腳趾', '腳掌', '腳底', '腳背', '赤腳', '光腳', '雙腳'] },
]

/** 部位的其他寫法（讀 AI 的輸出與舊的描述時認得）：設計書 07 章原本叫「表情」 */
const PART_ALIASES: Record<string, BodyPartId> = { 表情: 'expression', 皮膚: 'skin', 鼻子: 'expression', 鼻樑: 'expression', 嘴唇: 'lips' }

/** 一個部位的文字最多幾個字：安全網（多長寫在提示詞；ADR 0019、0021） */
export const PART_TEXT_MAX = 300

/** 認得的部位 id；也認得名稱（AI 偶爾寫「頭髮」而不是 hair）。不認得時 undefined */
export function bodyPartId(v: unknown): BodyPartId | undefined {
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  return BODY_PARTS.find((p) => p.id === t || p.name === t)?.id ?? (Object.hasOwn(PART_ALIASES, t) ? PART_ALIASES[t] : undefined)
}

/** 部位的名稱與其他寫法（描述裡「頭髮：…」這種行開頭的字） */
export const BODY_PART_LABELS: readonly string[] = [...BODY_PARTS.map((p) => p.name), ...Object.keys(PART_ALIASES)]

/** 整理外面來的部位（世界包、開局畫面；不信任資料）：不認得的部位、不是文字的、空的略過；回傳新物件，照清單的順序 */
export function cleanBodyParts(v: unknown): Partial<Record<BodyPartId, string>> {
  const src = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  const out: Partial<Record<BodyPartId, string>> = {}
  for (const { id } of BODY_PARTS) {
    const t = Object.hasOwn(src, id) && typeof src[id] === 'string' ? clipSafe((src[id] as string).trim(), PART_TEXT_MAX) : ''
    if (t) out[id] = t
  }
  return out
}

/** 以字元計的截斷（不切壞代理對） */
const clipSafe = (t: string, n: number) => ([...t].length > n ? [...t].slice(0, n).join('') : t)

/** 部位的整理工作（一輪最後的維護任務）自己用的紀錄；玩家看不到 */
export interface BodyPartWork {
  /** 正文寫到的改變（萃取記的依據），還沒改寫進部位 */
  notes: BodyNote[]
  /** 進行中的改變（貢獻點 bodyChanges）的鍵 → 已經寫到第幾格 */
  steps: Record<string, number>
  /** 玩家自己改過的部位：改變的鍵 → 部位 → 改的時候走到第幾格。那一格（含更早的）不再改寫這個部位，之後新的一格照常 */
  mine?: Record<string, Partial<Record<BodyPartId, number>>>
  /** 玩家清空的部位：不再從描述抄回來（玩家改了描述就清掉） */
  cleared?: BodyPartId[]
  /** 描述裡的外貌已經抄進部位；玩家改了描述就清掉 */
  seeded?: true
  /** 上一次照依據改寫的輪次（只把描述分欄的那一次不算：不然開局第一輪分完欄，接著幾輪剪的頭髮都要等） */
  last?: number
}

/** 一筆依據：哪個部位變成什麼樣子 */
export interface BodyNote {
  /** b + 事件序號 */
  id: string
  part: BodyPartId
  text: string
  turn: number
  time: GameTime
}

export interface Protagonist {
  id: EntityId
  name: string
  age: number
  pronouns: string
  /** 玩家寫的「畫圖時的外表」（18 章）：稱呼不等於外表性別，畫圖時以這句為準。沒寫就沒有 */
  drawAs?: string
  /** 背景與其他的自由描述（15 章），直接注入 prompt。沒有分欄的外貌也留在這裡：讀的時候用 core.people 的 descriptionOf */
  description: string
  /**
   * 十四個部位，每欄一段文字（沒有內容的不寫）。省略＝還沒分欄（舊存檔、開局沒有給）：描述裡「身高：…」這種有標籤的行就是部位，
   * 讀的時候用 core.people 的 partsOf 現算；第一次寫入時才存成真的
   */
  parts?: Partial<Record<BodyPartId, string>>
  partWork?: BodyPartWork
  /** 正文裡別人對主角用的其他稱呼（萃取記下，辨識人物時排除主角用；ADR 0009）。舊存檔沒有 */
  aliases?: string[]
}

/**
 * 人物的一條事實（02 章 §2.4 Fact、ADR 0024）：質性的「發生過什麼、知道什麼」；關係的數值不放這裡（12 章）。
 * 只經由 core.people 的事件改變（npc_noted、npc_note_removed、npc_facts_merged；玩家手動改的 npc_note_edited、npc_note_deleted）。
 */
export interface NpcFact {
  /** f + 產生它的事件序號（整理產生的是 f + 序號 + _第幾條）：重播一致、所有分支唯一。舊存檔轉過來的是 fo1、fo2… */
  id: string
  /** 寫短的要求在提示詞（E3、整理的「要寫的」）；程式只截到安全網（core.people 的 NPC_FACT_TEXT_MAX） */
  text: string
  /** 記下的輪次 */
  turn: number
  /** 記下的遊戲時間；舊存檔轉過來的沒有 */
  time?: GameTime
  /** 1–5（欄位的值域） */
  importance: number
  /** 被哪一條取代或整理掉：有值就是已經不成立（不進人物檔案、不進檢索） */
  supersededBy?: string
  /** 主角還不知道的實情（ADR 0080）：正文看得到、可以鋪陳，不讓主角說破；介面標出來。主角知道了由新的一條取代 */
  secret?: true
  /** 整理產生的：整理了哪些事實 */
  mergedFrom?: string[]
}

/** 作息的一段（ADR 0077） */
export interface ScheduleSlot {
  locationId: string
  /** 星期：weekdayNames(calendar) 的索引（0＝第一天，預設的曆法是週一）；省略＝每天 */
  days?: number[]
  /** 時段的 id（World.dayParts）；省略＝整天 */
  parts?: string[]
}

export interface NpcState {
  id: EntityId
  name: string
  /** 其他稱呼（02 章 §2.4 aliases）：世界包寫的，加上正文用過的（ADR 0009）。舊存檔沒有 */
  aliases?: string[]
  age: number
  description: string
  /** 人物事實（02 章 §2.4 實體記憶；ADR 0024）。有效的＝沒有 supersededBy 的。取代了 M2 之前的 notes */
  facts: NpcFact[]
  /** 最後一次在場（人物標籤 present）的輪次與遊戲時間 */
  lastSeenTurn?: number
  lastSeenTime?: GameTime
  origin: 'world' | 'narrative'
  /**
   * 平常在哪裡（ADR 0078）：正文建檔時萃取寫的、玩家改過的。省略＝照世界包（正文建的人就是不固定）；
   * 清掉的是空字串、空清單。用 core.people 的 routineOf 讀生效的那一份
   */
  locationId?: string
  schedule?: ScheduleSlot[]
  /**
   * 玩家移除了這個人（ADR 0046 §4）：之後不再出現——不在名單、在場、檢索、偶遇裡，指令也找不到他。資料留著，只是標記：
   * 已經存在的紀要、欠款、契約照樣顯示得出名字，玩家可以恢復。用 core.people 的 personActive 判斷
   */
  removed?: true
}

/** 舊存檔的筆記轉成事實時的重要度（02 章 §2.4：「值得記住」） */
export const OLD_NOTE_IMPORTANCE = 3

/**
 * 舊格式的人物（M2 之前：notes: string[]，沒有 facts）就地轉成新格式（ADR 0024）：notes 依序變成 fo1、fo2…
 * （重要度 OLD_NOTE_IMPORTANCE、輪次 lastSeenTurn ?? 0、沒有時間），刪掉 notes。同樣的文字（去掉頭尾空白後）只留第一次出現的
 * （INV-38「同一個人同樣文字的有效事實只記一次」，M2-BND-15）。已經是新格式的不動。
 * 確定的（同樣的輸入得到同樣的結果），讀檔與重播（舊的 npc_created 事件）共用。回傳有沒有轉換
 */
export function migrateNpc(npc: NpcState): boolean {
  const old = npc as NpcState & { notes?: unknown }
  if (Array.isArray(npc.facts) && !('notes' in old)) return false
  if (!Array.isArray(npc.facts)) {
    const notes = Array.isArray(old.notes) ? old.notes : []
    const texts = notes.map((x) => (typeof x === 'string' ? x.trim() : typeof x === 'number' ? String(x) : '')).filter(Boolean)
    npc.facts = [...new Set(texts)].map((text, i) => ({ id: `fo${i + 1}`, text, turn: npc.lastSeenTurn ?? 0, importance: OLD_NOTE_IMPORTANCE }))
  }
  delete old.notes
  return true
}

/** 狀態裡所有舊格式的人物轉成新格式（migrateNpc）；回傳有沒有任何轉換 */
export function migrateNpcNotes(state: Pick<GameState, 'npcs'>): boolean {
  let changed = false
  for (const n of Object.values(state.npcs ?? {})) if (migrateNpc(n)) changed = true
  return changed
}

export interface GameState {
  version: 1
  turn: number
  time: GameTime
  locationId: string
  protagonist: Protagonist
  npcs: Record<EntityId, NpcState>
  /**
   * 世界中現在成立的已確認事實（通用事實，例：「主角在 23 樓借住」），依產生的順序。狀態區（「已知事實」）與檢索讀它。
   * 完整的紀錄（id、記下的時間、已經不成立的）在 core.facts 的模組狀態（modules/core/facts.ts 的 FactsState，ADR 0027）：
   * 事實整理判定過期或合併掉的不在這裡；兩邊由 core.facts 的 reducer 一起改
   */
  facts: string[]
  records: TurnRecord[]
  narrative: NarrativeEntry[]
  /** 目前分支從開局到現在的事件（01 章 §5）；其他分支的事件在 Session.timeline */
  events: GameEvent[]
  /** 下一個事件的序號（整個存檔共用，不分分支） */
  nextSeq: number
  /** 目前所在的分支（01 章 §5.2） */
  branchId: string
  /** 等待玩家確認的請求（01 章 §3.6） */
  pending: ConfirmationRequest[]
  /**
   * 存檔種子（01 章 §3.5、ADR 0005）：亂數由「種子 + 事件序號」決定。開局時產生，之後不變；
   * 不給 AI 看（03 章 §5 的隱藏類）。沒有種子的舊存檔由 Kernel.ensureState 從存檔內容推導一個固定的值。
   */
  seed: number
  /**
   * 進行中的場景模式（01 章 §7、ADR 0014）；沒有這個欄位＝一般正文。只經由 kernel 的 scene_started / scene_ended 改變
   * （例外：玩家移除了參與者，npc_dismissed 的 reducer 結束它；ADR 0046 §4）。
   * 舊存檔沒有，照一般正文處理。
   */
  scene?: ActiveScene
  /**
   * 開場（ADR 0057）：故事從哪個場面開始，開局時寫好，之後不變。還沒有任何紀要時送給正文（pipeline/narrate.ts），之後不送。
   * 沒有寫開場的開局與舊存檔沒有這個欄位
   */
  opening?: string
  /** 各模組的狀態：key 是模組 id。核心以外的系統只把資料放在這裡。 */
  modules: Record<string, unknown>
}

export function newGameState(init: {
  protagonist: Protagonist
  locationId: string
  time?: GameTime
  npcs?: NpcState[]
  /** 存檔種子；省略時隨機產生（測試與重現問題時指定） */
  seed?: number
  /** 開場；空白視為沒寫 */
  opening?: string
}): GameState {
  const npcs: Record<EntityId, NpcState> = {}
  for (const n of init.npcs ?? []) npcs[n.id] = n
  return {
    version: 1,
    turn: 0,
    time: init.time ?? 8 * 60,
    locationId: init.locationId,
    protagonist: init.protagonist,
    npcs,
    facts: [],
    records: [],
    narrative: [],
    events: [],
    nextSeq: 1,
    branchId: MAIN_BRANCH,
    pending: [],
    seed: (init.seed ?? newSeed()) >>> 0,
    ...(init.opening?.trim() ? { opening: init.opening.trim() } : {}),
    modules: {},
  }
}
