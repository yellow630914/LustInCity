// 萃取（01 章 §4 第五步、ADR 0007）：照正文記錄這一輪的結果。
//
// 正文寫出來就是結果：合理性在寫正文之前（意圖解析與判定）就決定了，萃取不做合理性審查，只做結構檢查
// （格式、對象存在或照正文新建、時間不倒退、數值夾在欄位的值域、年齡）。主角的重大決定也一樣照記（ADR 0068）：
// 同一件事只記一次、通知玩家，由 kernel 處理；判定摘要列出已經記好的（這一輪剛記的、之前就有還算數的），萃取才不會又送一次。
//
// 萃取分三段，各有自己的提示與解析（ExtractionSegment）：
// - 時空（scene）：正文結束時主角在哪裡、幾點了 → 記帳時轉成 arrive / advance_time。
// - 角色（people）：人物標籤、新角色（記帳時經 create_npc 的結構檢查與年齡驗證，16 章 §1）、別名、NPC 筆記
//   （重要度、取代哪一條舊事實；記帳時變成人物事實，ADR 0024）。
// - 事件與狀態（events）：narrativeLine、事實、模組的指令。
// 每一段附上自己的已知名單（ADR 0009）：L3 實體種類登記在哪一段（EntityKind.segment），就把那種實體的 id、名字、
// 別名列在那一段；萃取對名單上的實體回報 id，新的才回報名字。之後的模組（店家、組織……）登記新的實體種類，
// 名單自動出現在對應的段。
// 送出方式（ExtractionMode、AiConfig.extractionSplit）：
// - combined＝合成一個請求（預設）；
// - groups＝依「會不會是同一件事」分三組、並行送出（EXTRACTION_GROUPS；ADR 0069）：錢與約定、身體與外觀這兩組只記自己的指令，
//   人與事那一組記時空、角色、紀要、事實與其他指令。每組的說明不提別組的欄位與指令，送錯組的丟掉；清單（判定摘要、還算數的）三組都給。
// - split＝每段一個請求、並行送出（量過比合成一個差，不建議）。
// 都用同一套提示片段與解析，要換只改送出方式。

import { errorBrief, errorDetail, type ErrorNote } from '../ai/errors'
import { parseJsonLoose, withWords } from '../ai/json'
import { markSpokenNumbers, unmarkSpokenNumbers } from '../core/spoken-numbers'
import { echo } from '../core/text'
import type { CharacterTag, Command, NarrativeBrief } from '../core/types'
import type { EntityKind, ExtractionGroupId, ExtractionSegmentId } from '../kernel/types'
import { NOTE_BODY_CHANGE_HINT, partsStatusLine, PROTAGONIST_ID } from '../modules/core'
import type { ComposedPrompt, PromptSection } from '../prompts/compose'
import { nameKey } from '../world/names'
import { readTimes, slotNames, specificFirst, type SlotTimes } from '../world/schedule'
import { buildPrompt, renderBrief } from './context'
import type { Session } from './session'
import { moduleCtx } from './session'

export type { ExtractionSegmentId }

/**
 * 角色一段的一筆（ADR 0009）。名單上的人寫 id；名單上沒有的寫名字、年齡、描述，並標 isNew。
 * 主角（id pc）只用來回報正文對主角用的其他稱呼，不進人物標籤。
 */
export interface CharacterMention {
  /** 名單上的 id（主角是 pc） */
  id?: string
  /** 正文裡的名字或稱呼（新角色必填；名單上的人寫了就看成正文用的稱呼，不同於名單時記成別名） */
  name?: string
  /** 人物標籤的角色；沒有寫時只建檔、不放進標籤（舊格式 newNpcs 裡沒有列在 characters 的人） */
  role?: CharacterTag['role']
  /** 萃取說這是名單上沒有的人：就算和名單上的人同名，也另外建檔 */
  isNew?: boolean
  /** 新角色的年齡（原樣；由 create_npc 的結構檢查把關） */
  age?: unknown
  description?: string
  /** 正文對這個人用的、名單上沒有的其他稱呼 */
  aliases: string[]
  /** 新角色平常什麼時候在哪裡（ADR 0078）；看得懂的才有 */
  schedule?: MentionSlot[]
}

/** 新角色作息的一段：時間已經對成作息的格式，地點照 AI 寫的（id 或名稱），記帳時才對 */
export interface MentionSlot extends SlotTimes {
  place: string
  /** 名單上沒有的新地點在哪個地點裡面 */
  parentId?: string
}

/** NPC 筆記（記帳時變成人物事實，ADR 0024）：名單上的 id，或名字（舊格式、這一輪的新角色） */
export interface NpcNote {
  id?: string
  name?: string
  note: string
  /** 這件事對這個人與主角的關係有多重要（1–5）；沒有寫或不是數字時省略（記成 3） */
  importance?: number
  /** 這條筆記取代「在場人物」裡哪一條舊事實（事實的 id）；沒有就省略 */
  replaces?: string
  /** 主角還不知道的實情（ADR 0080） */
  secret?: true
}

/** 時空：正文結束時主角在哪裡、幾點了（照正文；沒有寫的欄位省略） */
export interface SceneExtraction {
  /** 地點 id 或名稱（清單上沒有的照正文新建） */
  location?: string
  /** 正文對這個地點用的、名單上沒有的其他叫法（ADR 0009） */
  aliases?: string[]
  /** 新地點的一句描述 */
  description?: string
  /** 這是什麼樣的地方（商店、餐廳、診所……；只影響描述）：記帳時和 location 一起轉成 arrive 的 tags（ADR 0038 §3） */
  tags?: string[]
  /**
   * 名單上沒有的新地點在哪個地點裡面（名單上的地點 id；04 §6.4：掛在哪一層就承接那一層的門禁）。記帳時轉成 arrive 的 parentId；
   * 不認得的由 arrive 去掉（M4-WB-01）
   */
  parentId?: string
  /** 正文結束時的時刻（HH:MM） */
  time?: string
  /** 跨日時的日子（第幾天、明天……） */
  day?: string
  /** 沒有寫時刻時：從判定摘要的時間算起經過的分鐘數 */
  minutes?: number
}

/** 萃取的結果（各段解析後合併；也是 extraction_parsed 事件的 payload） */
export interface ExtractionData {
  // ---- 時空 ----
  scene: SceneExtraction | null
  // ---- 角色 ----
  /** 出場、被提到的人物與新角色（舊格式的 newNpcs 解析時併進來） */
  characters: CharacterMention[]
  npcNotes: NpcNote[]
  // ---- 事件與狀態 ----
  narrativeLine: string
  facts: string[]
  /** 這一輪對主角的重要度 1–5（02 章 §2.2.1、ADR 0010）；沒有寫或不是數字時省略（記帳當作 2） */
  importance?: number
  /** 萃取器提出的指令：交給指令匯流排，只做結構檢查（ADR 0007） */
  commands: Command[]
}

/** 一個萃取請求 */
export interface ExtractionRequest {
  segments: ExtractionSegmentId[]
  /** 分組送時是哪一組（ADR 0069） */
  group?: ExtractionGroupId
  /** 分組送時丟掉的：別組的指令名稱與欄位（量測用；不警告玩家） */
  dropped?: string[]
  prompt: ComposedPrompt
  raw: string
}

export interface Extraction extends ExtractionData {
  /** 給玩家看的警告：請求失敗的只寫簡短中文（errorBrief，M2-WB-08） */
  warnings: string[]
  /** 除錯紀錄：失敗的請求的錯誤原文 */
  errors: ErrorNote[]
  /** 沒有記到的段：請求失敗的錯誤，或讀不出 JSON（一個字都沒寫）的那一句。一輪照樣完成；「再記一次」有一段沒記到就整個不算（ADR 0060） */
  failures: unknown[]
  /** 這一輪送出的萃取請求（合成一個請求時只有一個） */
  requests: ExtractionRequest[]
  /** 第一個請求的 prompt（除錯用；合成一個請求時就是全部） */
  prompt: ComposedPrompt
  raw: string
}

/** 萃取的輸入：判定摘要、玩家這一輪的輸入、正文 */
export interface ExtractionInput {
  brief: NarrativeBrief
  body: string
  input: string
}

/** 萃取的一段：自己的提示片段與解析。同一套定義用在合成一個請求與拆成多個請求 */
export interface ExtractionSegment {
  id: ExtractionSegmentId
  title: string
  /**
   * 這一段要記什麼、用哪些 JSON 欄位：同一局幾乎不變（只隨載入的模組與場景模式變），放在 user 開頭的快取前段（ADR 0034）。
   * together：三段合成一個請求（可以提到別段的欄位）；group：分組送時是哪一組（只列這一組的指令與提示）
   */
  spec(s: Session, together?: boolean, group?: ExtractionGroupId): string
  /** 這一段的已知名單（依這一輪的正文挑，每輪會變）：放在輸入的「已知名單」 */
  known(s: Session, x: ExtractionInput): string[]
  /** 名單＋要記什麼（舊的寫法：一段的完整說明；檢視與測試用） */
  render(s: Session, x: ExtractionInput): string
  /** 從 AI 回傳的 JSON 取出這一段的欄位（只讀自己的欄位；合成一個請求時，同一個 JSON 交給每一段） */
  parse(s: Session, j: Record<string, unknown>, warnings: string[]): Partial<ExtractionData>
}

/** 送出方式：combined＝一個請求含所有段；groups＝分三組（ADR 0069）；split＝每段一個請求。後兩種並行送出 */
export type ExtractionMode = 'combined' | 'groups' | 'split'

const ROLES: CharacterTag['role'][] = ['present', 'mentioned', 'remote']

/**
 * 萃取的文字欄位（一句話摘要、事實、人物筆記）的長度安全網（ADR 0021）：只擋失控的超長輸出。
 * 要寫多短寫在提示詞（預設提示詞組的 E3「簡短」、各段的格式說明），不是故事上的限制
 */
export const EXTRACT_TEXT_MAX = 200

/** 以字元計的截斷（不會切壞代理對） */
const clip = (t: string, n: number) => ([...t].length > n ? [...t].slice(0, n).join('') : t)
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const isText = (x: unknown) => typeof x === 'string' || typeof x === 'number'
const absent = (v: unknown) => v === undefined || v === null

// 欄位的型別不對時警告，不靜默丟掉（P-11）；沒有寫（undefined、null）的欄位不警告。label 是給人看的欄位名稱

/** 清單欄位：不是清單 → 警告、當成空的 */
function listOf(v: unknown, label: string, warnings: string[]): unknown[] {
  if (absent(v)) return []
  if (Array.isArray(v)) return v
  warnings.push(`萃取的${label}不是清單，沒有記錄`)
  return []
}

/** 清單裡格式不對的筆數 → 一條警告 */
function countBad(bad: number, label: string, warnings: string[]): void {
  if (bad > 0) warnings.push(`萃取的${label}有 ${bad} 筆格式不對，沒有記錄`)
}

/** 物件的清單（角色、筆記、指令）：ok 判斷一筆看不看得懂 */
function objectsOf(v: unknown, label: string, warnings: string[], ok: (x: Record<string, unknown>) => boolean = () => true): Record<string, unknown>[] {
  const list = listOf(v, label, warnings)
  const out = list.filter((x): x is Record<string, unknown> => isObj(x) && ok(x))
  countBad(list.length - out.length, label, warnings)
  return out
}

/** 文字的清單（事實）：空字串略過，不是文字的算格式不對 */
function textsOf(v: unknown, label: string, warnings: string[]): string[] {
  const list = listOf(v, label, warnings)
  countBad(list.filter((x) => !absent(x) && !isText(x)).length, label, warnings)
  return list.filter(isText).map(str).filter(Boolean)
}

/** 重要度（02 章 §2.2.1、§2.4）：整數、夾在 1–5（結構檢查）；寫成數字字串也收。不是數字 → 警告、當成沒有寫 */
function importanceOf(v: unknown, warnings: string[], label = '重要度'): number | undefined {
  if (absent(v)) return undefined
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v.trim()) : NaN
  if (!Number.isFinite(n)) {
    warnings.push(`萃取的${label}不是數字，當作普通`)
    return undefined
  }
  return Math.max(1, Math.min(5, Math.round(n)))
}

/** 一筆人物筆記（角色一段）：重要度夾在 1–5；replaces 要是文字（是不是這個人現有的事實由記帳檢查） */
function npcNoteOf(x: Record<string, unknown>, warnings: string[]): NpcNote {
  const importance = importanceOf(x.importance, warnings, '人物筆記重要度')
  let replaces: string | undefined
  if (typeof x.replaces === 'string' && x.replaces.trim()) replaces = x.replaces.trim()
  else if (!absent(x.replaces) && x.replaces !== '') warnings.push('萃取的人物筆記「取代」不是文字，沒有取代')
  return {
    ...(str(x.id) ? { id: str(x.id) } : {}),
    ...(str(x.name) ? { name: str(x.name) } : {}),
    note: clip(str(x.note), EXTRACT_TEXT_MAX),
    ...(importance !== undefined ? { importance } : {}),
    ...(replaces !== undefined ? { replaces } : {}),
    ...(x.secret === true || x.secret === 'true' ? { secret: true as const } : {}),
  }
}

/**
 * 人物筆記的清單（角色一段）：沒有寫 note（省略、null、空白）的一筆是「沒有要記的筆記」，略過、不警告——和空的事實一樣，
 * 沒有丟掉任何筆記（M2-WB-13：AI 把新人物的資料寫進 npcNotes、沒有 note，玩家看到「格式不對」卻什麼也不能做）。
 * 寫了 note 卻沒有對象（id 或 name）、note 不是文字、或這一筆不是物件，是丟掉了一條筆記 → 格式不對，警告
 */
function notesOf(v: unknown, warnings: string[]): NpcNote[] {
  const list = listOf(v, '人物筆記', warnings).filter((x) => !absent(x))
  const noNote = (x: unknown) => isObj(x) && (absent(x.note) || (typeof x.note === 'string' && !x.note.trim()))
  const rest = list.filter((x) => !noNote(x))
  const ok = rest.filter((x): x is Record<string, unknown> => isObj(x) && isText(x.note) && !!(str(x.id) || str(x.name)))
  countBad(rest.length - ok.length, '人物筆記', warnings)
  return ok.map((x) => npcNoteOf(x, warnings))
}

/**
 * 人物筆記的寫法與重要度、取代的說明（角色一段；ADR 0024）。寫短的要求在 E3。
 * M2-WB-13：只寫「新的人寫 "name"」時，Haiku 把新人物的資料（description、age、new）寫進 npcNotes、沒有 note——
 * 寫明每一筆都要有 note、新的人只換掉 id，人物的外貌與身分寫在 characters
 */
export const NPC_NOTES_SPEC = [
  '"npcNotes": [{"id": "名單上的 id", "note": "新得知的事（一句話）", "importance": 1–5, "replaces": "被這條取代的舊筆記的 id"}]：每一筆都要寫 note，沒有新得知的事就不必替這個人寫筆記。名單上沒有的人把 "id" 換成 "name"（正文裡的名字），其他欄位一樣；這個人的外貌、身分與年齡寫在 characters 那一筆（"new": true），不寫在 npcNotes。',
  'importance 是這件事對這個人和主角的關係有多重要：1 外表或瑣事、3 值得記住、4 約定、欠債、秘密、衝突、5 改變關係的大事；沒寫就當 3。',
  // M2-WB-06：一時的行程（「週一公司彈性居家，視訊例會開到十一點半」）也被記成人物筆記
  '筆記只記之後再見到這個人時用得到的事；一時的狀態與當天的行程（今天幾點下班、正在做什麼）留在正文裡。',
  '「在場人物」的每條筆記前面有 id（例：[f12]）。新的事讓其中一條不再成立（還清了錢、搬了家、換了工作）時，寫 "replaces": 那一條的 id；沒有要取代的就不寫 replaces。',
  // ADR 0080：雙視角、伏筆會寫出主角不知道的事；混進 facts 就變成主角早就知道
  '正文讓讀者看到、主角這時還不知道的事（這個人心裡的盤算、背著主角做的事、瞞著主角的身分）：寫進這個人的 npcNotes，加 "secret": true，不寫進 facts 與 narrativeLine。主角自己瞞著別人的事不是這一種。主角後來看到、聽到、被告知了標著（主角不知道）的那件事：寫一筆不加 secret 的，replaces 填那一條的 id。',
].join('\n')

/** 文字欄位：不是文字 → 警告、當成沒有寫 */
function textOf(v: unknown, label: string, warnings: string[]): string {
  if (absent(v)) return ''
  if (isText(v)) return str(v)
  warnings.push(`萃取的${label}不是文字，沒有記錄`)
  return ''
}

const strs = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : [])
const hintLines = (s: Session, seg: ExtractionSegmentId, group?: ExtractionGroupId) => {
  const hs = s.kernel
    .extractionHints()
    .filter((h) => (h.segment ?? 'events') === seg && (!group || h.group === group))
    .map((h) => (group && h.grouped) || h.text)
    .filter(Boolean)
  return hs.length ? ['也要注意：', ...hs.map((x) => `- ${x}`)] : []
}

/** 一段的已知名單最多列幾個（每一種實體）；超過的優先列正文提到的、目前所在與最近出現的 */
export const KNOWN_MAX = 40

/**
 * 某一種實體的已知名單（ADR 0009）：正文提到的（名字或別名出現在正文）在前，其餘照 rank；最多 KNOWN_MAX 個。
 * 萃取對名單上的實體回報 id。extra：放在最前面的固定行（例：主角）
 */
export function knownList(s: Session, kind: EntityKind, body: string, extra: string[] = []): string[] {
  const reg = moduleCtx(s).entities
  const refs = reg.list(kind.kind)
  const named = new Set(reg.mentionedIn(kind.kind, body).map((e) => e.id))
  const shown = refs
    .map((e, i) => ({ e, i, hit: named.has(e.id) }))
    .sort((a, b) => Number(b.hit) - Number(a.hit) || (b.e.rank ?? 0) - (a.e.rank ?? 0) || a.i - b.i)
    .slice(0, KNOWN_MAX)
    .map(({ e }) => `- ${e.id}：${e.name}${e.hint ? `（${e.hint}）` : ''}${e.aliases.length ? `，又叫${e.aliases.join('、')}` : ''}`)
  return [
    `已知的${kind.label}（名單上的寫 id）：`,
    ...extra,
    ...(shown.length || extra.length ? shown : ['（無）']),
    ...(refs.length > shown.length ? [`（另有 ${refs.length - shown.length} 個沒有列出：正文提到他們時寫名字）`] : []),
  ]
}

/** 登記在這一段的實體種類的已知名單（skip：段落自己列的種類） */
const knownLines = (s: Session, seg: ExtractionSegmentId, body: string, skip: string[] = []) =>
  moduleCtx(s)
    .entities.kinds()
    .filter((k) => (k.segment ?? 'events') === seg && !skip.includes(k.kind))
    .flatMap((k) => knownList(s, k, body))

// ---- 時空 ----

/** 名單＋要記什麼（ExtractionSegment.render） */
function renderSegment(this: ExtractionSegment, s: Session, x: ExtractionInput): string {
  return [...this.known(s, x), this.spec(s)].join('\n')
}

export const sceneSegment: ExtractionSegment = {
  id: 'scene',
  title: '時空',
  render: renderSegment,
  known: (s, x) => knownLines(s, 'scene', x.body),
  spec(s, _together, group) {
    return [
      '正文結束時，主角在哪裡、幾點了。照正文記錄，不必判斷合不合理（判定在寫正文之前已經做過）；沒有移動到另一個地點、時間也沒有明顯流逝就整個省略。',
      // WB-2：判定過的移動與等待已經推進了時間，萃取只記正文裡另外經過的
      '判定摘要的「時間」已經包含這一輪判定過的移動與等待，正文從那段時間的終點開始；scene 只記正文裡另外經過的時間。',
      '"scene": {"location": "地點 id（名單上的地點一律寫 id）；名單上沒有的地點寫正文裡的名稱", "aliases": ["正文對這個地點用的、名單上沒有的其他叫法"], "description": "名單上沒有的新地點：一句描述", "tags": ["這是什麼樣的地方"], "parentId": "名單上沒有的新地點在名單上哪個地點裡面：寫那個地點的 id", "time": "正文結束時的時刻 HH:MM", "day": "跨過午夜時寫第幾天（照「日期與行程」）"}',
      // 地點標籤（ADR 0038 §3）：只是描述，規則不讀（INV-56）
      '新地點或到達時可以寫 tags：這是什麼樣的地方（商店、餐廳、診所……），只影響描述；名單上已經有的標籤不用再寫。',
      // M4-WB-01：新地點的上層（04 §6.4：掛在哪一層、類型合不合那一層由提示詞引導，程式只檢查上層存在）。
      // 沒有寫時引擎掛在當時所在的地點底下（core.space 的 arrive；ADR 0038「實作」第 11 點），所以去了別處的要寫明
      '名單上沒有的新地點寫 parentId：它在名單上哪個地點裡面，寫那個地點的 id。主角剛才所在的地點裡面的房間、包廂、角落，寫主角剛才所在的地點；離開那裡、去了別處的（例：下樓到大堂的酒吧），寫它真正所在的地點；不在任何已知地點裡面才省略。',
      // M3 白箱：正文寫主角在面試的辦公樓「走進大堂」，萃取把它對到名單上另一處、別名有通稱「大堂」的地點，主角瞬移。
      // 限制寫在提示詞，程式不判斷移動合不合理（ADR 0007、0019、0037）
      '只有正文寫主角離開判定摘要的地點、去了另一個地點時，才寫 location。主角還在原本的地點（包括在那裡面走動：走進那裡的大樓、大堂、某一層、某個房間）不算移動，不寫 location。',
      '地點裡面的大樓、大堂、樓層、房間不是另一個已知地點：不要因為正文寫到這些地方，就換成名單上別處的地點。名單上另外列出的地點（例：同一棟大樓裡分開列出的樓層）要正文寫明主角到了那裡，才寫它的 id。',
      '正文的地名和名單上的地點只有一部分相同（例：都有「大堂」「門口」這類通稱）時，不算同一個地點：要正文寫的就是那個地點本身（名稱或別名、所在的建築與區域都對得上）才寫它的 id；對不上、主角又確實去了另一個地點時，照名單上沒有的地點寫。',
      // 白箱長局：萃取記了「大學又叫『圖書館』」「大學又叫『學生活動中心』」——把地點裡的設施當成地點的別名（ADR 0033）
      '地點的 aliases 只放同一個地點的其他叫法（簡稱、俗稱、別的寫法）；地點裡面的建築、設施、房間、店面（例：大學裡的圖書館、大樓裡的某間辦公室）不是這個地點的別名，不寫進 aliases。',
      '正文沒有寫出時刻、只說過了多久時，不寫 time，改寫 "minutes": 從判定摘要的時間算起經過的分鐘數。',
      ...hintLines(s, 'scene', group),
    ].join('\n')
  },
  parse(_s, j, warnings) {
    const raw = j.scene
    if (raw === undefined || raw === null) return { scene: null }
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      warnings.push('萃取的時空不是物件，沒有記錄')
      return { scene: null }
    }
    const o = raw as Record<string, unknown>
    const scene: SceneExtraction = {}
    if (str(o.location)) scene.location = str(o.location)
    const aliases = textsOf(o.aliases, '地點的其他叫法', warnings)
    if (aliases.length) scene.aliases = aliases
    if (str(o.description)) scene.description = str(o.description)
    const tags = textsOf(o.tags, '地點的標籤', warnings)
    if (tags.length) scene.tags = tags
    if (str(o.parentId)) scene.parentId = str(o.parentId)
    if (str(o.time)) scene.time = str(o.time)
    if (str(o.day)) scene.day = str(o.day)
    if (o.minutes !== undefined && o.minutes !== null && str(o.minutes) !== '') {
      const m = Number(o.minutes)
      if (Number.isFinite(m)) scene.minutes = Math.round(m)
      else warnings.push(`萃取的經過時間看不懂：${str(o.minutes)}`)
    }
    return { scene: Object.keys(scene).length ? scene : null }
  },
}

// ---- 角色 ----

/** 新角色的作息最多幾段（ADR 0078） */
export const SCHEDULE_SLOTS_MAX = 4

/** 新角色的作息怎麼寫：星期與時段用這個世界的名稱（曆法沒有星期時不提） */
function scheduleSpec(s: Session): string {
  const { days, parts, starts } = slotNames(s.world)
  const week = days.length > 0
  return `新的人一定要寫 "schedule"：[{"place": "地點 id；名單上沒有的寫看得出是哪裡的名稱（例：阿明家）", "parentId": "新地點在名單上哪個地點裡面", ${week ? '"days": ["星期"], ' : ''}"parts": ["時段"]}]：照正文與他的身分，平常什麼時候在哪裡，最多 ${SCHEDULE_SLOTS_MAX} 段。上班、上課的地方一段；住處一定寫一段（不寫時段，正文沒提到就照身分推一個，parentId 寫名單上合適的住宅區，沒有合適的就不寫）。${week ? `星期用${days.join('、')}，` : ''}時段用${parts.join('、')}（依序從 ${starts.join('、')} 開始）；每天、整天就不寫。`
}

/** 新角色的作息：星期、時段照名稱對，認不得的那一段略過（警告），其他的照記 */
function scheduleOf(s: Session, v: unknown, name: string, warnings: string[]): MentionSlot[] {
  const list = objectsOf(isObj(v) ? [v] : v, '作息', warnings, (x) => !!nameKey(str(x.place)))
  const slots = list.flatMap((x): MentionSlot[] => {
    const times = readTimes(s.world, x.days, x.parts)
    return times ? [{ place: str(x.place), ...(str(x.parentId) ? { parentId: str(x.parentId) } : {}), ...times }] : []
  })
  if (slots.length < list.length) warnings.push(`${echo(name)}的作息有 ${list.length - slots.length} 段看不懂，沒有記下`)
  return specificFirst(slots).slice(0, SCHEDULE_SLOTS_MAX)
}

export const peopleSegment: ExtractionSegment = {
  id: 'people',
  title: '角色',
  render: renderSegment,
  known(s, x) {
    const pc = s.state.protagonist
    const npc = moduleCtx(s).entities.kind('npc')
    const pcLine = `- ${PROTAGONIST_ID}：${pc.name}（主角）${pc.aliases?.length ? `，又叫${pc.aliases.join('、')}` : ''}`
    return [...(npc ? knownList(s, npc, x.body, [pcLine]) : ['已知的人物（名單上的寫 id）：', pcLine]), ...knownLines(s, 'people', x.body, ['npc'])]
  },
  spec(s, _together, group) {
    return [
      '"characters": [{"id": "名單上的 id", "role": "present|mentioned|remote", "aliases": ["正文對這個人用的、名單上沒有的稱呼"]}]：本輪出場（present）、被提到（mentioned）、遠端聯絡（remote）的角色。名單上的人一律寫 id，正文用了暱稱、小名、敬稱也一樣；稱呼是名單上沒有的就寫進 aliases。',
      // WB-2：在場以正文結束時為準
      'present 以正文結束時在主角身邊的人為準；正文中途離開的人寫 mentioned。',
      // M6-WB-03：睡過夜的一輪（前半深夜室友當面說話、後半早上醒來只看到她留的字條），萃取把室友標成 mentioned；
      // 紀要的時間是結束的早上，在場規則（ADR 0020）因此整個早上都算她不在家。規則不動，用提示詞說清楚（通則，不寫特定世界的名詞）
      '一輪跨過不同時段（例：睡到隔天、一等好幾個小時）時，人物標籤照這一輪最後的情況寫：常駐在這裡的人（住在這裡、在這裡工作）到最後仍在這裡、正文沒有寫他離開，就標 present，不要標 mentioned。',
      // 年齡怎麼寫在規則裡（E2），這裡只給格式（P-10）
      '名單上沒有、有名字、之後可能再見到的人，在 characters 裡寫一筆：{"new": true, "name": "正文裡的名字", "age": 25, "description": "四五句，寫這個人平常的樣子，不是這一輪的事：先寫身分；再寫身高身形、頭髮、長相、平常的穿著；再直接說性格；最後寫一兩件平常會做的事。正文沒寫到的照他的身分補上，不和正文衝突。句子平實，不誇張、不用比喻", "schedule": [照下一段寫], "role": "present|mentioned|remote", "aliases": []}。和名單上的人同名、但正文明白寫出不是同一個人，也照新的人寫（不寫 id）。沒有名字的路人、店員不必列。',
      scheduleSpec(s),
      `主角（${PROTAGONIST_ID}）不是角色，不必列出；只有正文對主角用了名單上沒有的固定稱呼時，寫一筆 {"id": "${PROTAGONIST_ID}", "aliases": ["稱呼"]}。`,
      // BND-9（ADR 0019）：記帳時也會擋（名單上的人的名字或稱呼不記成主角的稱呼），這裡先用提示詞說清楚
      '主角的 aliases 只放正文用來叫主角的稱呼；名單上每個人的名字與稱呼都屬於那個人，寫在那個人的那一筆。',
      // AI-77：同事隨口叫的「新來的妹妹」、借來的背心上別人的名字都成了主角的別名，之後正文真的用它們叫主角
      '主角的別名只記固定的稱呼或花名：隨口叫的、別人名牌上的名字、叫錯的都不記。',
      NPC_NOTES_SPEC,
      ...hintLines(s, 'people', group),
    ].join('\n')
  },
  parse(s, j, warnings) {
    const list: CharacterMention[] = []
    const roleOf = (v: unknown) => (ROLES.includes(v as CharacterTag['role']) ? (v as CharacterTag['role']) : 'mentioned')
    for (const c of objectsOf(j.characters, '角色', warnings, (x) => !!(str(x.id) || str(x.name)))) {
      const m: CharacterMention = { aliases: strs(c.aliases) }
      if (str(c.id)) m.id = str(c.id)
      if (str(c.name)) m.name = str(c.name)
      // 主角只回報稱呼，不進人物標籤
      if (m.id !== PROTAGONIST_ID) m.role = roleOf(c.role)
      if (c.new === true || c.new === 'true') m.isNew = true
      if (c.age !== undefined && c.age !== null && str(c.age) !== '') m.age = c.age
      if (str(c.description)) m.description = str(c.description)
      if (!absent(c.schedule) && (m.isNew || !m.id)) {
        const schedule = scheduleOf(s, c.schedule, m.name ?? m.id!, warnings)
        if (schedule.length) m.schedule = schedule
      }
      list.push(m)
    }
    // 舊格式（ADR 0009 之前的提示詞組）：newNpcs 另外列出新角色，characters 只寫名字。
    // 同名的併成一筆；沒有列在 characters 的只建檔、不放進人物標籤。沒有標 new：和名單上的人同名就看成同一個人
    for (const n of objectsOf(j.newNpcs, '新角色', warnings, (x) => !!str(x.name))) {
      const name = str(n.name)
      const same = list.find((m) => !m.id && m.name === name)
      const target: CharacterMention = same ?? { name, aliases: [] }
      if (n.age !== undefined && n.age !== null) target.age = n.age
      if (str(n.description)) target.description = str(n.description)
      if (!same) list.push(target)
    }
    return {
      characters: list,
      npcNotes: notesOf(j.npcNotes, warnings),
    }
  },
}

// ---- 事件與狀態 ----

/** 人物筆記與事實常把同一件事各寫一遍。提到兩段的欄位，只在三段合成一個請求時加；白箱量過的句子（dev/reviews/whitebox-2026-12-24-extraction-split.md 的「甲′」） */
const ONE_PLACE =
  '同一件事只記一處：和某個人有關、之後見到他用得到的，寫進 npcNotes，就不要再寫成 facts；已經用指令記的（付款、欠款、東西、行程、聯絡人）不要再寫成 facts 或 npcNotes。'

/** 分組送時人與事那一組的說法：錢、東西、穿著由別組記，這裡只說不要寫，不提那幾組怎麼記（ADR 0069） */
const ONE_PLACE_STORY =
  '同一件事只記一處：和某個人有關、之後見到他用得到的，寫進 npcNotes，就不要再寫成 facts；付了多少錢、欠了什麼、買了什麼、穿了什麼、身體怎麼樣由遊戲另外記，不寫進 facts 與 npcNotes。'

export const eventsSegment: ExtractionSegment = {
  id: 'events',
  title: '事件與狀態',
  render: renderSegment,
  // 之後的模組（店家、組織……）登記在這一段的實體名單
  known: (s, x) => knownLines(s, 'events', x.body),
  spec(s, together = false, group) {
    const cmds = s.kernel.describe('extraction', { scene: s.state.scene, ...(group ? { group } : {}) })
    const own = group && EXTRACTION_GROUPS.find((g) => g.id === group)!
    const notes = [
      ...hintLines(s, 'events', group),
      // 哪些部位寫過、哪些空著：只有整理部位之後才變，一局沒幾次，所以和用法放在一起（試寫驗過的排法；ADR 0048）
      ...(cmds?.includes('note_body_change') ? [`- ${partsStatusLine(s.state.protagonist)}${own ? NOTE_BODY_CHANGE_HINT.replace('（只寫進 facts 不算）', '') : NOTE_BODY_CHANGE_HINT}`] : []),
    ]
    if (own?.commandsOnly)
      return [`這一次只記：${own.title}。其他的有別人記，不用寫、不用提醒，也不用補。`, '"commands": [{"type": "指令", "params": {…}}]：正文寫到的這一類變化，照正文記錄。可用的指令：', cmds, ...notes].join('\n')
    return [
      '"narrativeLine": "這一輪發生了什麼（一句話）"',
      '"importance": 1–5：這一輪對主角的重要度（1 日常瑣事、2 普通、3 值得記住、4 重大轉折：約定、衝突、第一次、5 改變人生）',
      '"facts": ["正文中新揭露、之後需要記得的事實（每條一句話）"]',
      // 萃取的事實太多又瑣碎（白箱 W1 13 輪記了 58 條；M2 白箱 18 輪 35 條，很多是場景細節，M2-WB-06）：用提示詞收斂，程式不限條數（ADR 0019）
      'facts 只記過了這一輪仍然成立、之後的劇情或判定用得到的事：約定、承諾、秘密、人物的處境與打算、關係的轉折、錢或東西的去向……。瑣碎、一次性的小事留在正文裡，不寫進 facts：當下的畫面、聲音與氣味，場所的設施、擺設與規矩，點了什麼、一般的價錢，一時的狀態（誰正在做什麼、幾點才開門、還沒按下的按鈕）。一輪通常 0–2 條；這一輪沒有這樣的事就省略 facts。',
      ...(together ? [ONE_PLACE] : group ? [ONE_PLACE_STORY] : []),
      ...(cmds
        ? [
            '"commands": [{"type": "指令", "params": {…}}]：正文寫到的其他變化，照正文記錄。可用的指令：',
            cmds,
          ]
        : []),
      ...notes,
    ].join('\n')
  },
  parse(s, j, warnings) {
    const importance = importanceOf(j.importance, warnings)
    return {
      narrativeLine: clip(textOf(j.narrativeLine, '一句話摘要', warnings), EXTRACT_TEXT_MAX),
      ...(importance !== undefined ? { importance } : {}),
      facts: textsOf(j.facts, '事實', warnings).map((f) => clip(f, EXTRACT_TEXT_MAX)),
      commands: objectsOf(j.commands, '指令', warnings, (c) => typeof c.type === 'string' && !!c.type.trim())
        .map((c, i) => ({
          id: `t${s.state.turn}.x${i + 1}`,
          type: String(c.type),
          params: c.params && typeof c.params === 'object' && !Array.isArray(c.params) ? (c.params as Record<string, unknown>) : {},
          source: 'extraction' as const,
          tier: s.kernel.command(String(c.type))?.tier ?? 2,
        })),
    }
  },
}

/** 萃取的分段（依序：時空、角色、事件與狀態） */
export const EXTRACTION_SEGMENTS: ExtractionSegment[] = [sceneSegment, peopleSegment, eventsSegment]

/** 分組送的一組（ADR 0069） */
export interface ExtractionGroup {
  id: ExtractionGroupId
  /** 給 AI 與警告看的名稱 */
  title: string
  segments: ExtractionSegment[]
  /** 只記這一組的指令：不用時空、角色、紀要、事實這些欄位 */
  commandsOnly?: true
}

/** 依序：錢與東西先記，穿著與身體其次（買了又穿上），人與事最後。記帳照這個順序執行指令 */
export const EXTRACTION_GROUPS: ExtractionGroup[] = [
  { id: 'deals', title: '錢、東西與約定', segments: [eventsSegment], commandsOnly: true },
  { id: 'look', title: '穿著、身體與外觀', segments: [eventsSegment], commandsOnly: true },
  { id: 'story', title: '時空、人物與事情', segments: EXTRACTION_SEGMENTS },
]

/** 這一局用得到的組：沒有自己的指令的（例：沒有載入那些模組）不送 */
const groupsFor = (s: Session) => EXTRACTION_GROUPS.filter((g) => !g.commandsOnly || s.kernel.describe('extraction', { group: g.id }))

const emptyData = (): ExtractionData => ({ scene: null, characters: [], npcNotes: [], narrativeLine: '', facts: [], commands: [] })

/** 萃取的已知名單的標題（各段的名單接在一起，放在輸入） */
export const KNOWN_TITLE = '已知名單'

/**
 * 一個萃取請求的 prompt：指定的段要記什麼（user 開頭的快取前段，ADR 0034）＋共用的輸入（判定摘要、玩家輸入、正文）＋這幾段的已知名單。
 * 要記什麼同一局幾乎不變，放在前面標斷點；名單依正文挑、每輪會變，放在輸入
 */
export function extractionPrompt(s: Session, x: ExtractionInput, segments: ExtractionSegment[] = EXTRACTION_SEGMENTS, group?: ExtractionGroup): ComposedPrompt {
  const together = !group && segments.length === EXTRACTION_SEGMENTS.length
  const lead: PromptSection[] = segments.map((seg) => ({ id: `seg:${seg.id}`, title: `要記錄：${group?.commandsOnly ? group.title : seg.title}`, text: seg.spec(s, together, group?.id) }))
  // 分組送時每一組都拿到全部的名單：付錢給誰、東西放在哪裡、替誰拍的，都要對得上 id
  const known = (group ? EXTRACTION_SEGMENTS : segments).flatMap((seg) => seg.known(s, x))
  const input: PromptSection[] = [
    { id: 'brief', title: '判定摘要', text: renderBrief(s, x.brief, { recorded: true, ...(group ? { group: group.id } : {}) }) },
    { id: 'player', title: '玩家這一輪的輸入', text: x.input || '（沒有輸入）' },
    // 「一千四百五」這種省略尾位的數字，把 1450 標在旁邊（AI-93）。只有這一份；存檔、畫面與比對名字用的都是原文
    { id: 'body', title: '本輪正文', text: markSpokenNumbers(x.body) },
    ...(known.length ? [{ id: 'known', title: KNOWN_TITLE, text: known.join('\n') }] : []),
  ]
  // 規則依段挑（P-10 f）：拆成三個請求時，每個請求只帶和它的段有關的規則；合成一個請求時三段都在，規則全帶
  return buildPrompt(s, { task: 'extraction', scanText: x.body, withMemory: false, withRecent: false, lead, input, segments: segments.map((g) => g.id), ...(group ? { group: group.id } : {}) })
}

/** 各段會讀的欄位（newNpcs：舊格式） */
const FIELDS = new Set(['scene', 'characters', 'npcNotes', 'newNpcs', 'narrativeLine', 'importance', 'facts', 'commands'])

/**
 * 最外層的欄位名指的是哪個指令：萃取能用的指令名，或「照正文記下」類的指令（record_、note_）去掉開頭、可以是複數
 * （例：experiences → record_experience）。別的動詞不猜
 */
function commandOfField(s: Session, key: string): string | undefined {
  const one = key.replace(/s$/, '')
  return [key, one, `record_${one}`, `note_${one}`].find((t) => {
    const d = s.kernel.command(t)
    return !!d && (s.kernel.sourcesOf(d).includes('extraction') || !!d.recordAs)
  })
}

/** 沒有參數的指令寫在最外層的值：true 或 {} 是「有」，false 是「沒有」；其他的照一般的檢查 */
const flagOf = (v: unknown): boolean | undefined =>
  v === true || v === 'true' || (isObj(v) && !Object.keys(v).length) ? true : v === false || v === 'false' ? false : undefined

/**
 * AI 把指令寫在 commands 外面（{"record_x": [{…}]}；白箱 M8-WB-10）：併進 commands，之後的檢查都一樣。
 * 沒有參數的指令寫成 {"x": true} 也算（AI-71）。其他不認得的欄位記一條警告
 */
function liftStray(s: Session, j: Record<string, unknown>, segments: ExtractionSegment[], warnings: string[]): Record<string, unknown> {
  const stray: unknown[] = []
  const unknown: string[] = []
  for (const [key, v] of Object.entries(j)) {
    if (FIELDS.has(key) || absent(v) || v === '') continue
    const type = segments.includes(eventsSegment) ? commandOfField(s, key) : undefined
    const flag = type && !Object.keys(s.kernel.command(type)!.params).length ? flagOf(v) : undefined
    if (flag !== undefined) {
      if (flag) stray.push({ type, params: {} })
      continue
    }
    if (typeof v === 'object' && !Object.keys(v!).length) continue
    if (!type) unknown.push(echo(key))
    // 不是物件的原樣放進去，由 commands 的檢查警告
    else stray.push(...(Array.isArray(v) ? v : [v]).map((x) => (isObj(x) ? { type, params: isObj(x.params) ? x.params : x } : x)))
  }
  if (unknown.length) warnings.push(`萃取寫了不認得的欄位，沒有記錄：${unknown.join('、')}`)
  if (!stray.length) return j
  const list = listOf(j.commands, '指令', warnings)
  // 裡外各寫一次的只算一次
  const same = (a: unknown, b: unknown) => isObj(a) && isObj(b) && a.type === b.type && JSON.stringify(a.params ?? {}) === JSON.stringify(b.params ?? {})
  return { ...j, commands: [...list, ...stray.filter((x) => !list.some((y) => same(x, y)))] }
}

/**
 * 解析一個請求的回應：交給這個請求包含的每一段。分組送時回傳丟掉的（別組的指令與欄位）：那是別組該記的，照著記會記兩次
 */
function parseInto(s: Session, data: ExtractionData, segments: ExtractionSegment[], text: string, warnings: string[], failures: unknown[], group?: ExtractionGroup): string[] {
  // 正文與手機訊息標過的數字，AI 抄回來時還原：玩家的原話（said）才比得上，記下的字也和故事一樣
  const raw = parseJsonLoose<Record<string, unknown>>(unmarkSpokenNumbers(text))
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    const which = group ? `（${group.title}）` : segments.length === EXTRACTION_SEGMENTS.length ? '' : `（${segments.map((x) => x.title).join('、')}）`
    warnings.push(withWords(`萃取${which}的輸出不是 JSON，${which ? '這一段沒有記錄' : '本輪紀要只含引擎事實'}`, text))
    failures.push(new Error(withWords(`萃取${which}的輸出不是 JSON`, text)))
    return []
  }
  // 分組送：不認得的欄位、別組的欄位只記在 dropped，不警告（警告玩家沒有用）
  const noise: string[] = []
  const j = liftStray(s, raw, segments, group ? noise : warnings)
  if (!group) {
    for (const seg of segments) Object.assign(data, seg.parse(s, j, warnings))
    return []
  }
  const dropped = [...noise, ...(group.commandsOnly ? Object.keys(j).filter((k) => k !== 'commands' && FIELDS.has(k) && filled(j[k])) : [])]
  const before = data.commands
  for (const seg of segments) {
    const got = seg.parse(s, group.commandsOnly ? { commands: j.commands } : j, warnings)
    if (group.commandsOnly) data.commands = got.commands ?? []
    else Object.assign(data, got)
  }
  const mine: Command[] = []
  for (const c of data.commands) {
    // 不認得的指令留著：照合成一個時的樣子由匯流排拒絕
    const owner = s.kernel.extractionGroupOf(c.type)
    if (owner && owner !== group.id) dropped.push(c.type)
    else mine.push(c)
  }
  data.commands = [...before, ...mine].map((c, i) => ({ ...c, id: `t${s.state.turn}.x${i + 1}` }))
  return dropped
}

/** 欄位有沒有寫東西：空字串、空陣列、空物件、null 都不算 */
const filled = (v: unknown) => !absent(v) && v !== '' && !(typeof v === 'object' && !Object.keys(v!).length)

/** 設定寫的送出方式 */
const modeOf = (s: Session): ExtractionMode => {
  const v = s.ai.config.extractionSplit
  return v === 'groups' ? 'groups' : v ? 'split' : 'combined'
}

export async function extract(s: Session, x: ExtractionInput, signal?: AbortSignal, mode: ExtractionMode = modeOf(s)): Promise<Extraction> {
  const warnings: string[] = []
  const errors: ErrorNote[] = []
  const failures: unknown[] = []
  const data = emptyData()
  const parts: { segments: ExtractionSegment[]; group?: ExtractionGroup }[] =
    mode === 'groups' ? groupsFor(s).map((group) => ({ segments: group.segments, group })) : mode === 'split' ? EXTRACTION_SEGMENTS.map((seg) => ({ segments: [seg] })) : [{ segments: EXTRACTION_SEGMENTS }]
  const prompts = parts.map((p) => extractionPrompt(s, x, p.segments, p.group))
  const settled = await Promise.allSettled(prompts.map((p) => s.ai.chat('extraction', p, { signal })))
  // 全部失敗才算萃取失敗（正文保留，紀要只用引擎事實）；拆開送時，失敗的段落沒有記錄
  if (settled.every((r) => r.status === 'rejected')) throw (settled[0] as PromiseRejectedResult).reason
  const requests: ExtractionRequest[] = []
  settled.forEach((r, i) => {
    const { segments: segs, group } = parts[i]!
    if (r.status === 'rejected') {
      const where = `萃取（${group?.title ?? segs.map((x) => x.title).join('、')}）`
      warnings.push(`${where}失敗：${errorBrief(r.reason)}`)
      errors.push({ where, detail: errorDetail(r.reason) })
      failures.push(r.reason)
      return
    }
    const dropped = parseInto(s, data, segs, r.value.text, warnings, failures, group)
    requests.push({ segments: segs.map((x) => x.id), ...(group ? { group: group.id } : {}), ...(dropped.length ? { dropped } : {}), prompt: prompts[i]!, raw: r.value.text })
  })
  // 三段都是空的：一句話摘要一定要寫，所以不是「這一輪沒有要記的」，是沒有記到
  if (!failures.length && !Object.values(data).some((v) => (Array.isArray(v) ? v.length : v))) failures.push(new Error('萃取什麼都沒有寫'))
  return { ...data, warnings, errors, failures, requests, prompt: requests[0]?.prompt ?? prompts[0]!, raw: requests.map((r) => r.raw).join('\n') }
}
