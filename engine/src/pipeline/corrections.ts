// 玩家更正過的資料（ADR 0046 §5）：告訴 AI 玩家親手改了什麼、刪了什麼、移除了誰。
//
// 改完的事實、筆記、人物檔案本來就照一般的方式送進提示詞；但舊的說法還留在前面的正文、紀要裡，AI 會照著寫回來、記回來。
// 所以把「哪一句改成哪一句、哪一句刪掉了」另外列出來，寫明以這裡為準。程式不比對正文、不擋：照不照做由提示詞管（ADR 0019）。
//
// 從事件日誌整理（manual 的事件每個分支都有），不多存狀態。數值（好感、信任）不列：目前的值就在提示詞裡。

import type { NpcFact } from '../core/state'
import { clipText } from '../core/text'
import { activeFactRecords, activeFacts, factsStateOf, personActive, type FactRecord } from '../modules/core'
import type { PromptSection } from '../prompts/compose'
import { personName, type Session } from './session'

export const CORRECTIONS_TITLE = '玩家更正過的資料'
export const CORRECTIONS_NOTE = '（以這裡為準。前面的正文與紀要和這裡不一樣時，照這裡寫、照這裡記，不要把舊的說法寫回來或記回來；正文寫到新的發展時才照新的更新。）'

/** 改寫與刪除最多列幾條（最近的）；移除的人物另外算，也是這個數 */
export const CORRECTIONS_MAX = 12

/** 同一條改了好幾次時只列第一次之前的說法與最後的結果（to 沒有值＝刪掉了） */
interface Correction {
  who?: string
  from?: string
  to?: string
}

const quote = (t: string) => `「${t}」`

/**
 * 玩家更正過的資料，一條一行（依改的先後）。since：只列這一輪以後改的（更早的，舊的說法已經不在最近的正文裡）；
 * 移除的人物一直列（世界包、紀要裡還會提到他）。沒有時是空的
 */
export function correctionLines(s: Session, since = 0): string[] {
  const { state } = s
  const byObject = new Map<string, Correction>()
  const renamed = new Map<string, string>()
  for (const e of state.events) {
    if (!e.manual || e.turn < since) continue
    const p = e.payload
    const who = typeof p.npcId === 'string' ? p.npcId : undefined
    const fact = p.fact as FactRecord | NpcFact | undefined
    if ((e.type === 'fact_edited' || e.type === 'npc_note_edited') && fact) {
      const key = `${who ?? ''}:${fact.id}`
      const cur = byObject.get(key) ?? { ...(who ? { who } : {}), ...(typeof p.before === 'string' ? { from: p.before } : {}) }
      byObject.set(key, { ...cur, to: fact.text })
    } else if (e.type === 'fact_deleted' || e.type === 'npc_note_deleted') {
      const key = `${who ?? ''}:${String(p.factId)}`
      const cur = byObject.get(key)
      // 玩家自己補的又自己刪掉：AI 沒有寫過，不用說
      if (cur && cur.from === undefined) byObject.delete(key)
      else byObject.set(key, { ...(who ? { who } : {}), from: cur?.from ?? String(p.text) })
    } else if (e.type === 'npc_edited' && who && (p.set as { name?: string }).name !== undefined && !renamed.has(who)) renamed.set(who, String(p.before))
  }
  const facts = new Set(activeFactRecords(factsStateOf(state)).map((f) => f.text))
  const has = (c: Correction, text: string) => (c.who ? activeFacts(state.npcs[c.who]).some((f) => f.text === text) : facts.has(text))
  const lines: string[] = []
  for (const c of byObject.values()) {
    // 自己補的（前面沒有舊的說法）、改回原樣的、舊的說法現在又成立的：不用說
    if (c.from === undefined || c.from === c.to || has(c, c.from)) continue
    // 這個版本沒有這個人、或他被移除了：不用說（也不會寫出 id）
    if (c.who && !personActive(s, c.who)) continue
    const what = c.who ? `${personName(s, c.who)}的筆記${quote(c.from)}` : quote(c.from)
    // 改成的那一句後來被新的發展取代了（AI 照新正文更新）：只說舊的不對，不要把 AI 拉回去
    lines.push(c.to !== undefined && has(c, c.to) ? `- ${what}改成${quote(c.to)}` : `- 拿掉了：${what}`)
  }
  for (const [id, from] of renamed) {
    const npc = state.npcs[id]
    if (npc && !npc.removed && npc.name !== from) lines.push(`- ${quote(from)}現在叫${quote(npc.name)}，是同一個人`)
  }
  const gone = Object.values(state.npcs)
    .filter((n) => n.removed)
    .slice(-CORRECTIONS_MAX)
    .map((n) => `- ${n.name}（${n.age} 歲${n.description ? `，${clipText(n.description, 16)}` : ''}）已經離開故事：不再出現、不再記成人物，也不要安排同名的人`)
  return [...lines.slice(-CORRECTIONS_MAX), ...gone]
}

/** 狀態區的一段：正文與萃取都有（pipeline/context.ts），章節摘要與事實整理也帶（pipeline/maintain.ts）。沒有更正過時是空的 */
export function correctionSections(s: Session, since = 0): PromptSection[] {
  const lines = correctionLines(s, since)
  return lines.length ? [{ id: 'corrections', title: CORRECTIONS_TITLE, text: [CORRECTIONS_NOTE, ...lines].join('\n') }] : []
}
