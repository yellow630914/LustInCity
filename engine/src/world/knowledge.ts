// 世界知識的片段（02 章 §2.5、附錄 B §1、§4 第 2 點；ADR 0010、0023）。
//
// 世界書會被觸發的條目在載入世界時切成知識片段；條目被關鍵字觸發時，只把和這一輪相關的片段送進記憶
// （pipeline/memory.ts 的 collectMemory），不再整條塞進 prompt。
// - 切法只看格式（標題行、段落、長度），任何世界觀與語言都適用；程式不寫世界觀的名詞或條目 id。
// - 片段是衍生資料（不進存檔）：同一個 World 物件只算一次；世界包改了（介面每次合併都是新的 World 物件）立刻生效。
// - CHUNK_MAX / CHUNK_MIN 是送給 AI 看的篇幅（段的大小在寫入時控制，01 章 §10.3），不是限制 AI 的輸出。
// - 只給敘事的條目（audience: narrator）：敘事模型可以知道、用來寫伏筆，主角不知道（02 章 §2.5）；只送給正文。
//   知識解鎖（13 章）由模組的記憶過濾掛點把它改成 all，不是片段上的欄位。

import type { TaskId } from '../prompts/types'
import type { LoreEntry, World } from './types'

export interface KnowledgeChunk {
  /** kn:<條目 id>#<第幾段，0 起> */
  id: string
  entryId: string
  /** 條目名稱 */
  title: string
  /** 片段文字（已經加上〈條目名稱〉與小節標題） */
  text: string
  /**
   * 片段的內容（text 去掉開頭的〈條目名稱〉那一行，接續段也去掉補上的那一行標題）：算相關度用——
   * 每一段都有的行拿來比對，分不出哪段相關（M2-BND-14、ADR 0025）
   */
  body: string
  /** 條目的觸發關鍵字 */
  keys: string[]
  /** narrator：只給敘事模型當背景，主角不知道（02 章 §2.5）；省略的條目是 all */
  audience: 'narrator' | 'all'
  /** 條目送給哪些任務（LoreEntry.tasks，省略時 narration）；narrator 的只有 narration */
  tasks: TaskId[]
}

/** 一段正文（不含〈名稱〉與小節標題）的字數上限 */
export const CHUNK_MAX = 800
/** 小於這個字數的小節和下一節合併 */
export const CHUNK_MIN = 200

/** 標題行：去掉開頭空白後以 # 開頭（Markdown 標題、YAML 註解標題都算） */
export const isHeadingLine = (line: string) => line.trimStart().startsWith('#')
const len = (t: string) => [...t].length
/** 一段正文的字數：小節標題不算（字一律以字元計） */
const bodySize = (lines: readonly string[]) => len(lines.filter((l) => !isHeadingLine(l)).join('\n'))

/** 去掉頭尾的空行 */
function trimBlank(lines: string[]): string[] {
  let a = 0
  let b = lines.length
  while (a < b && !lines[a]!.trim()) a++
  while (b > a && !lines[b - 1]!.trim()) b--
  return lines.slice(a, b)
}

/** 一節：一組標題（相鄰的標題行，中間只隔空行）加上到下一組標題之前的行 */
interface Section {
  heading: string[]
  body: string[]
}

/**
 * 小節：相鄰的標題行（中間只隔空行）合成一組標題，加上到下一組標題之前的行；第一個標題之前的行自成一節（沒有標題）。
 * 例：「# 內容庫」緊接著「# 結構: …」的註解行，是同一組標題（探針 P-11）
 */
function sectionsOf(lines: string[]): Section[] {
  const out: Section[] = []
  for (const l of lines) {
    const cur = out.at(-1)
    if (isHeadingLine(l)) {
      // 上一節只有標題與空行（還沒有內容）：同一組標題
      if (cur && cur.heading.length && !cur.body.some((x) => x.trim())) {
        cur.heading.push(...cur.body, l)
        cur.body = []
      } else out.push({ heading: [l], body: [] })
    } else if (cur) cur.body.push(l)
    else out.push({ heading: [], body: [l] })
  }
  return out
}

/** 單一行就超過上限：硬切成幾段一樣長的（以字元計，不切壞代理對） */
function hardCut(line: string): string[] {
  const cs = [...line]
  const k = Math.ceil(cs.length / CHUNK_MAX)
  const size = Math.ceil(cs.length / k)
  const out: string[] = []
  for (let i = 0; i < cs.length; i += size) out.push(cs.slice(i, i + size).join(''))
  return out
}

/** 清單項目：去掉開頭空白後以「- 」「* 」「+ 」「1. 」「1) 」開頭（Markdown 清單、YAML 序列都算） */
const LIST_ITEM = /^([-*+]|\d+[.)])\s/
const indentOf = (l: string) => l.length - l.trimStart().length

/**
 * 一節的內容分成區塊，切段只切在區塊之間（探針 P-11：不切在 YAML 項目中間）：
 * - 有清單項目時，取清單項目最小的縮排 b：縮排 ≤ b 的非空行開一個新區塊（同一層的項目、上一層的鍵），
 *   縮排更深的行與空行接在上一個區塊（項目的其餘欄位、換行的續行）。
 * - 沒有清單項目時每一行是一個區塊（和以前一樣依行切）。
 */
function blocksOf(body: string[]): string[][] {
  const items = body.filter((l) => LIST_ITEM.test(l.trimStart()))
  if (!items.length) return body.map((l) => [l])
  const base = Math.min(...items.map(indentOf))
  const out: string[][] = []
  for (const l of body) {
    if (out.length && (!l.trim() || indentOf(l) > base)) out.at(-1)!.push(l)
    else out.push([l])
  }
  return out
}

/** 一個單位（小節，或大小節切出來的一段）。cont：大小節的第二段以後（開頭是補上的那一行標題） */
interface Unit {
  lines: string[]
  cont: boolean
}

/**
 * 超過 CHUNK_MAX 的小節依區塊切成好幾段，每段不超過 CHUNK_MAX、長短接近；區塊本身超過上限時才依行切（單一行就超過的先硬切）。
 * 第二段以後開頭補上這一節的第一行標題（讓 AI 知道它屬於哪一節）；同一組的其他標題行（例：「# 結構: …」的註解）不重複（探針 P-11）
 */
function splitSection(sec: Section): Unit[] {
  const head = sec.heading
  if (bodySize(sec.body) <= CHUNK_MAX) return [{ lines: [...head, ...sec.body], cont: false }]
  const byLine = (b: string[]) => b.flatMap((l) => (len(l) > CHUNK_MAX ? hardCut(l) : [l])).map((l) => [l])
  const blocks = blocksOf(sec.body).flatMap((b) => (len(b.join('\n')) > CHUNK_MAX ? byLine(b) : [b]))
  const total = len(blocks.flat().join('\n'))
  const target = total / Math.ceil(total / CHUNK_MAX)
  const pieces: string[][] = []
  let cur: string[] = []
  for (const b of blocks) {
    const size = len(cur.join('\n'))
    if (cur.length && (size + 1 + len(b.join('\n')) > CHUNK_MAX || size >= target)) {
      pieces.push(cur)
      cur = []
    }
    cur.push(...b)
  }
  if (cur.length) pieces.push(cur)
  const lead = head.slice(0, 1)
  return pieces.map((p, i) => (i === 0 ? { lines: [...head, ...p], cont: false } : { lines: [...lead, ...p], cont: lead.length > 0 }))
}

/**
 * 把一條世界書條目切成知識片段（只看格式）：
 * 1. 依行切開；標題行是去掉開頭空白後以 # 開頭的行。
 * 2. 小節＝一組標題（相鄰的標題行，中間只隔空行）加上到下一組標題之前的行；第一個標題之前的行自成一節。
 * 3. 超過 CHUNK_MAX 的小節依區塊切成好幾段（清單的一個項目連同縮排更深的行是一個區塊，不切在項目中間；
 *    沒有清單時一行一個區塊；區塊或單一行超過上限時才再切），第二段以後開頭補上這一節的第一行標題（探針 P-11）。
 * 4. 相鄰的單位往後合併，直到超過 CHUNK_MIN；會讓結果超過 CHUNK_MAX 的不合併。最後一組只有標題行時併進前一組。
 * 5. 每段的文字：〈條目名稱〉＋換行＋內容（去頭尾空行）。內容的每一個非空行依原本的順序出現在剛好一段裡。
 * 6. 沒有內容的條目沒有片段；directive（指令類）不切，整條一段。
 */
export function chunkLore(entry: LoreEntry): KnowledgeChunk[] {
  const lines = trimBlank(entry.content.split(/\r?\n/))
  if (!lines.length) return []
  const audience = entry.audience === 'narrator' ? 'narrator' : 'all'
  const tasks = entry.tasks ?? ['narration']
  const only: TaskId[] = audience === 'narrator' ? tasks.filter((t) => t === 'narration') : [...tasks]
  // lead：這一組的第一行是接續段補上的標題（不是這一段自己的內容）
  const make = ({ lines: group, lead }: { lines: string[]; lead: boolean }, i: number): KnowledgeChunk => ({
    id: `kn:${entry.id}#${i}`,
    entryId: entry.id,
    title: entry.name,
    text: `〈${entry.name}〉\n${group.join('\n')}`,
    body: (lead ? group.slice(1) : group).join('\n'),
    keys: [...entry.keys],
    audience,
    tasks: [...only],
  })
  if (entry.category === 'directive') return [make({ lines, lead: false }, 0)]

  const units = sectionsOf(lines).flatMap(splitSection)
  const groups: { lines: string[]; lead: boolean }[] = []
  for (let i = 0; i < units.length; ) {
    const lead = units[i]!.cont
    let g = [...units[i]!.lines]
    i++
    while (i < units.length && bodySize(g) < CHUNK_MIN) {
      const u = units[i]!
      // 接續段併進同一組時，前一段就在這一組裡：補上的標題行不再需要
      const merged = [...g, ...(u.cont ? u.lines.slice(1) : u.lines)]
      if (bodySize(merged) > CHUNK_MAX) break
      g = merged
      i++
    }
    const t = trimBlank(g)
    if (t.length) groups.push({ lines: t, lead })
  }
  // 最後一組只有標題行（例：結尾的「# 注意事項」註解）：自成一段沒有內容，併進前一組（正文字數不變，不會超過上限）
  if (groups.length > 1 && bodySize(groups.at(-1)!.lines) === 0) {
    const [a, b] = groups.splice(-2, 2) as [{ lines: string[]; lead: boolean }, { lines: string[]; lead: boolean }]
    groups.push({ lines: [...a.lines, ...b.lines], lead: a.lead })
  }
  return groups.map(make)
}

const cache = new WeakMap<World, { lore: World['lore']; list: KnowledgeChunk[]; byEntry: Map<string, KnowledgeChunk[]> }>()

function built(world: World) {
  const hit = cache.get(world)
  if (hit && hit.lore === world.lore) return hit
  const list = world.lore.filter((e) => e.enabled && !e.constant).flatMap(chunkLore)
  const byEntry = new Map<string, KnowledgeChunk[]>()
  for (const c of list) byEntry.set(c.entryId, [...(byEntry.get(c.entryId) ?? []), c])
  const entry = { lore: world.lore, list, byEntry }
  cache.set(world, entry)
  return entry
}

/**
 * 世界裡會被觸發的條目（enabled、不是常駐）的所有片段，依條目順序。同一個 World 物件只算一次（WeakMap 快取）；
 * 換了 lore 陣列時重算。就地改條目內容不會重算：世界包改了要給新的 World 物件（mergePacks / loadWorld）
 */
export function knowledgeChunks(world: World): KnowledgeChunk[] {
  return built(world).list
}

/** 一條條目的片段（不會被觸發的條目沒有） */
export function entryChunks(world: World, entryId: string): KnowledgeChunk[] {
  return built(world).byEntry.get(entryId) ?? []
}
