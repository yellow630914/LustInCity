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

/** 小節：一個標題行加上到下一個標題行之前的行；第一個標題之前的行自成一節（沒有標題） */
function sectionsOf(lines: string[]): { heading?: string; body: string[] }[] {
  const out: { heading?: string; body: string[] }[] = []
  for (const l of lines) {
    if (isHeadingLine(l)) out.push({ heading: l, body: [] })
    else if (out.length) out.at(-1)!.body.push(l)
    else out.push({ body: [l] })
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

/** 一個單位（小節，或大小節切出來的一段）。cont：大小節的第二段以後（開頭是補上的標題行） */
interface Unit {
  lines: string[]
  cont: boolean
}

/**
 * 超過 CHUNK_MAX 的小節依行切成好幾段，每段不超過 CHUNK_MAX、長短接近（單一行就超過的先硬切）；
 * 第二段以後開頭補上這一節的標題行（讓 AI 知道它屬於哪一節）
 */
function splitSection(sec: { heading?: string; body: string[] }): Unit[] {
  const head = sec.heading !== undefined ? [sec.heading] : []
  if (bodySize(sec.body) <= CHUNK_MAX) return [{ lines: [...head, ...sec.body], cont: false }]
  const parts = sec.body.flatMap((l) => (len(l) > CHUNK_MAX ? hardCut(l) : [l]))
  const target = len(parts.join('\n')) / Math.ceil(len(parts.join('\n')) / CHUNK_MAX)
  const pieces: string[][] = []
  let cur: string[] = []
  for (const l of parts) {
    const size = len(cur.join('\n'))
    if (cur.length && (size + 1 + len(l) > CHUNK_MAX || size >= target)) {
      pieces.push(cur)
      cur = []
    }
    cur.push(l)
  }
  if (cur.length) pieces.push(cur)
  return pieces.map((p, i) => ({ lines: [...head, ...p], cont: i > 0 && head.length > 0 }))
}

/**
 * 把一條世界書條目切成知識片段（只看格式）：
 * 1. 依行切開；標題行是去掉開頭空白後以 # 開頭的行。
 * 2. 小節＝一個標題行加上到下一個標題行之前的行；第一個標題之前的行自成一節。
 * 3. 超過 CHUNK_MAX 的小節依行切成好幾段（單一行就超過的硬切），第二段以後開頭補上這一節的標題行。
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
  const make = (group: string[], i: number): KnowledgeChunk => ({
    id: `kn:${entry.id}#${i}`,
    entryId: entry.id,
    title: entry.name,
    text: `〈${entry.name}〉\n${group.join('\n')}`,
    keys: [...entry.keys],
    audience,
    tasks: [...only],
  })
  if (entry.category === 'directive') return [make(lines, 0)]

  const units = sectionsOf(lines).flatMap(splitSection)
  const groups: string[][] = []
  for (let i = 0; i < units.length; ) {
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
    if (t.length) groups.push(t)
  }
  // 最後一組只有標題行（例：結尾的「# 注意事項」註解）：自成一段沒有內容，併進前一組（正文字數不變，不會超過上限）
  if (groups.length > 1 && bodySize(groups.at(-1)!) === 0) groups.splice(-2, 2, [...groups.at(-2)!, ...groups.at(-1)!])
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
