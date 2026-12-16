// 世界書的觸發（02 章 §2.5 世界知識）：常駐條目一律注入；其他條目在掃描範圍內出現關鍵字時注入。

import type { TaskId } from '../prompts/types'
import type { LoreEntry, World } from './types'

export interface LoreSelection {
  /** 常駐條目：放進 system，同一局固定，利於快取 */
  constant: LoreEntry[]
  /** 這次觸發的條目：放進 user */
  triggered: LoreEntry[]
}

function appliesTo(entry: LoreEntry, task: TaskId): boolean {
  return (entry.tasks ?? ['narration']).includes(task)
}

/** 條目的哪些關鍵字出現在掃描文字裡（不分大小寫；依條目的順序）。記憶檢索的入選理由用 */
export function loreHits(entry: LoreEntry, scanText: string): string[] {
  return hitsIn(entry, scanText.toLowerCase())
}

const hitsIn = (entry: LoreEntry, hay: string) => entry.keys.filter((k) => k && hay.includes(k.toLowerCase()))

/** 依掃描文字挑出條目。scanText 由呼叫端組好（玩家輸入 + 最近幾段正文 + 地點名稱）。 */
export function selectLore(world: World, task: TaskId, scanText: string): LoreSelection {
  const constant: LoreEntry[] = []
  const triggered: LoreEntry[] = []
  const hay = scanText.toLowerCase()
  for (const e of world.lore) {
    if (!e.enabled || !appliesTo(e, task)) continue
    if (e.constant) constant.push(e)
    else if (hitsIn(e, hay).length) triggered.push(e)
  }
  return { constant, triggered }
}
