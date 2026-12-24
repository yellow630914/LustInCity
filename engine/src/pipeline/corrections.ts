// 玩家更正過的資料（ADR 0046 §5）：告訴 AI 玩家親手改了什麼、刪了什麼、移除了誰。
//
// 改完的事實、筆記、人物檔案本來就照一般的方式送進提示詞；但舊的說法還留在前面的正文、紀要裡，AI 會照著寫回來、記回來。
// 所以把「哪一句改成哪一句、哪一句刪掉了」另外列出來，寫明以這裡為準。程式不比對正文、不擋：照不照做由提示詞管（ADR 0019）。
//
// 故事之後可能推翻玩家改過的那一句（M7-WB-01），所以不能一直說「以新的那一句為準」：
// - 改完之後的下一輪（含重來）寫「舊」改成「新」；再之後只說舊的不對（新的那一句本來就在已知事實與人物檔案裡）。
// - 給萃取的筆記一直帶新的那一句與它的 id（她不在場時，筆記的 id 只有這裡看得到），並說明不再成立時怎麼取代。
//
// 從事件日誌整理（manual 的事件每個分支都有），不多存狀態。數值（好感、信任）不列：目前的值就在提示詞裡。

import type { NpcFact, NpcState } from '../core/state'
import { clipText } from '../core/text'
import type { ExtractionGroupId } from '../kernel/types'
import { activeFactRecords, activeFacts, factsStateOf, nameInUse, personActive, type FactRecord } from '../modules/core'
import type { PromptSection } from '../prompts/compose'
import { moduleCtx, personName, type Session } from './session'

export const CORRECTIONS_TITLE = '玩家更正過的資料'
const NOTE_HEAD = '以這裡為準。前面的正文與紀要和這裡不一樣時，照這裡寫、照這裡記，不要把舊的說法寫回來或記回來；'
export const CORRECTIONS_NOTE = `（${NOTE_HEAD}正文寫到新的發展時才照新的更新。）`
/** 萃取用的：列出來的筆記帶 id 時，說明新的發展怎麼取代它（M7-WB-01） */
export const CORRECTIONS_IDS_NOTE = `（${NOTE_HEAD}正文寫到新的發展時照新的記；新的發展讓「改成」的那一句不再成立時，新的筆記寫 "replaces": 那一句前面的 id，不要讓兩句互相矛盾的同時留著。）`
/** 有移除的人時接在最後一行：約好的行程、提醒的文字裡可能還有他的名字（資料不刪） */
export const GONE_NOTE = '（行程或提醒裡還寫著離開的人時，只略過他：他不會來，也不必解釋原因。）'

/** 玩家改了主角的外貌或背景（ADR 0048）：現在的樣子就在狀態區，不列舊的那一句 */
export const LOOKS_LINE = '- 主角的外貌改過了，以現在寫的為準'
/** 給萃取的再加一句：正文會照玩家改的樣子描寫，那不是新的改變（白箱 M8：改完頭髮重生成，同一個髮型又被記成一次改變） */
export const LOOKS_RECORD_NOTE = '；正文照著寫到的樣子不是新的改變，不用 note_body_change 記'

/** 改寫與刪除最多列幾條（最近的）；移除的人物另外算，也是這個數（最近移除的） */
export const CORRECTIONS_MAX = 12
/** 列出來的每一句最多幾個字（送給 AI 看的篇幅；一般的事實與筆記在 40 字內） */
export const CORRECTION_TEXT_MAX = 60
/** 移除的人：稱呼合起來、描述各最多幾個字 */
const GONE_ALIASES_MAX = 40
const GONE_HINT_MAX = 16

/** 同一條改了好幾次時只列第一次之前的說法與最後的結果（to 沒有值＝刪掉了）；turn 是最後一次改的輪次 */
interface Correction {
  who?: string
  from?: string
  to?: string
  turn: number
}

const quote = (t: string) => `「${clipText(t, CORRECTION_TEXT_MAX)}」`

/** 移除的人的一行：名字、其他稱呼（還有別人在用的不列）、年齡與描述 */
function goneLine(s: Session, n: NpcState): string {
  const ctx = moduleCtx(s)
  const aliases = (n.aliases ?? []).filter((a) => !nameInUse(ctx, a))
  const about = `${n.age} 歲${n.description ? `，${clipText(n.description, GONE_HINT_MAX)}` : ''}`
  return `- ${n.name}（${aliases.length ? `又叫${clipText(aliases.join('、'), GONE_ALIASES_MAX)}；` : ''}${about}）已經離開故事：不再出現、不再記成人物，也不要安排同名的人`
}

/** 整理出來的更正；withIds：有列出帶 id 的筆記（ids 時才帶）。looksNote：外貌改過那一行要不要接 LOOKS_RECORD_NOTE */
function collect(s: Session, since: number, ids: boolean, looksNote = ids): { lines: string[]; gone: string[]; withIds: boolean } {
  const { state } = s
  const byObject = new Map<string, Correction>()
  const renamed = new Map<string, string>()
  let looks = false
  let pcBefore: string | undefined
  /** 移除的先後（人物 id → 第幾個事件） */
  const dismissed = new Map<string, number>()
  for (const e of state.events) {
    if (!e.manual) continue
    if (e.type === 'npc_dismissed') dismissed.set(String(e.payload.npcId), e.seq)
    if (e.turn < since) continue
    const p = e.payload
    const { turn } = e
    const who = typeof p.npcId === 'string' ? p.npcId : undefined
    const fact = p.fact as FactRecord | NpcFact | undefined
    if ((e.type === 'fact_edited' || e.type === 'npc_note_edited') && fact) {
      const key = `${who ?? ''}:${fact.id}`
      const cur = byObject.get(key) ?? { ...(who ? { who } : {}), ...(typeof p.before === 'string' ? { from: p.before } : {}) }
      byObject.set(key, { ...cur, to: fact.text, turn })
    } else if (e.type === 'fact_deleted' || e.type === 'npc_note_deleted') {
      const key = `${who ?? ''}:${String(p.factId)}`
      const cur = byObject.get(key)
      // 玩家自己補的又自己刪掉：AI 沒有寫過，不用說
      if (cur && cur.from === undefined) byObject.delete(key)
      else byObject.set(key, { ...(who ? { who } : {}), from: cur?.from ?? String(p.text), turn })
    } else if (e.type === 'npc_edited' && who && (p.set as { name?: string }).name !== undefined && !renamed.has(who)) renamed.set(who, String(p.before))
    else if (e.type === 'protagonist_edited') {
      if (typeof p.before === 'string') pcBefore ??= p.before
      if (p.parts !== undefined || p.description !== undefined) looks = true
    }
  }
  const facts = activeFactRecords(factsStateOf(state))
  /** 這一句現在還成立的那一條（事實，或那個人的筆記） */
  const live = (c: Correction, text: string) => (c.who ? activeFacts(state.npcs[c.who]) : facts).find((f) => f.text === text)
  const lines: string[] = []
  let withIds = false
  for (const c of byObject.values()) {
    // 自己補的（前面沒有舊的說法）、改回原樣的、舊的說法現在又成立的：不用說
    if (c.from === undefined || c.from === c.to || live(c, c.from)) continue
    // 這個版本沒有這個人、或他被移除了：不用說（也不會寫出 id）
    if (c.who && !personActive(s, c.who)) continue
    const what = c.who ? `${personName(s, c.who)}的筆記${quote(c.from)}` : quote(c.from)
    // 改成的那一句後來被新的發展取代了（AI 照新正文更新）、或已經過了下一輪：只說舊的不對，不要把 AI 拉回去。
    // 給萃取的筆記一直帶新的那一句與 id，才寫得了 replaces
    const now = c.to === undefined ? undefined : live(c, c.to)
    const tag = now && ids && c.who ? ` [${now.id}]` : ''
    if (tag) withIds = true
    lines.push(now && (tag || c.turn >= state.turn - 1) ? `- ${what}改成${tag}${quote(now.text)}` : `- 拿掉了：${what}`)
  }
  for (const [id, from] of renamed) {
    const npc = state.npcs[id]
    if (npc && !npc.removed && npc.name !== from) lines.push(`- ${quote(from)}現在叫${quote(npc.name)}，是同一個人`)
  }
  if (pcBefore !== undefined && pcBefore !== state.protagonist.name) lines.push(`- 主角${quote(pcBefore)}現在叫${quote(state.protagonist.name)}，是同一個人`)
  if (looks) lines.push(looksNote ? `${LOOKS_LINE}${LOOKS_RECORD_NOTE}` : LOOKS_LINE)
  // 主角或名單上還有人叫這個名字（例：玩家移除的是重複建檔的那一位）：不列，不然會叫 AI 不要寫還在的那個人
  const gone = Object.values(state.npcs)
    .filter((n) => n.removed && !nameInUse(moduleCtx(s), n.name))
    .sort((a, b) => (dismissed.get(a.id) ?? 0) - (dismissed.get(b.id) ?? 0))
    .slice(-CORRECTIONS_MAX)
    .map((n) => goneLine(s, n))
  return { lines: lines.slice(-CORRECTIONS_MAX), gone, withIds }
}

/**
 * 玩家更正過的資料，一條一行（依改的先後）。since：只列這一輪以後改的（更早的，舊的說法已經不在最近的正文裡）；
 * 移除的人物一直列（世界包、紀要裡還會提到他）。ids：改寫過的筆記帶現在的 id（萃取用）。沒有時是空的
 */
export function correctionLines(s: Session, since = 0, ids = false): string[] {
  const c = collect(s, since, ids)
  return [...c.lines, ...c.gone]
}

/**
 * 狀態區的一段：正文與萃取都有（pipeline/context.ts；萃取帶 ids），章節摘要與事實整理也帶（pipeline/maintain.ts）。沒有更正過時是空的。
 * group：萃取分組時是哪一組。只有那一組記的才說怎麼記：筆記（id 與 replaces）是 story，身體的改變是 look；其他組和正文看到的一樣
 */
export function correctionSections(s: Session, since = 0, ids = false, group?: ExtractionGroupId): PromptSection[] {
  const mine = (g: ExtractionGroupId) => ids && (!group || group === g)
  const { lines, gone, withIds } = collect(s, since, mine('story'), mine('look'))
  if (!lines.length && !gone.length) return []
  const text = [withIds ? CORRECTIONS_IDS_NOTE : CORRECTIONS_NOTE, ...lines, ...gone, ...(gone.length ? [GONE_NOTE] : [])].join('\n')
  return [{ id: 'corrections', title: CORRECTIONS_TITLE, text }]
}
