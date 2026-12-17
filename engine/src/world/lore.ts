// 世界書的觸發（02 章 §2.5 世界知識）：常駐條目一律注入；其他條目在掃描範圍內出現關鍵字時注入。
//
// - 掃描範圍（pipeline/context.ts 的 scanTextFor）：玩家輸入、回想線索、目前地點、判定結果一律在；最近的正文只看
//   最近 scanDepth 輪（玩家設定 0–10，0＝不用正文；世界包的 scanDepth 只是預設，ADR 0025）。
// - 只給敘事的條目（audience: narrator）：常駐與觸發都只送給正文（narration），常駐的放進 system 時前面加上
//   NARRATOR_ONLY_NOTE（INV-37、審查 M-1）。

import type { TaskId } from '../prompts/types'
import type { LoreEntry, World } from './types'

/** 只給敘事的知識（audience: narrator）送進 prompt 時加在最前面的一行（02 章 §2.5「知識與主角認知分開」） */
export const NARRATOR_ONLY_NOTE = '（敘事背景：主角目前不知道這件事，正文不要讓主角或旁白說破）'

/** 掃描深度的預設值：最近 1 輪正文（使用者 2026-12-17；世界包沒寫時用它） */
export const DEFAULT_SCAN_DEPTH = 1
/** 掃描深度的上限（玩家設定 0–10；送給 AI 看的篇幅與觸發範圍，不是限制 AI 的輸出） */
export const SCAN_DEPTH_MAX = 10

/** 掃描深度夾在 0–SCAN_DEPTH_MAX 的整數；不是有限數字時用 fallback */
export function clampScanDepth(v: unknown, fallback = DEFAULT_SCAN_DEPTH): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : fallback
  return Math.max(0, Math.min(SCAN_DEPTH_MAX, n))
}

export interface LoreSelection {
  /** 常駐條目：放進 system，同一局固定，利於快取 */
  constant: LoreEntry[]
  /** 這次觸發的條目：放進 user */
  triggered: LoreEntry[]
}

/** 條目送不送給這個任務：tasks（省略時只有 narration）；只給敘事的條目只送給 narration（常駐與觸發一樣，INV-37） */
export function appliesTo(entry: LoreEntry, task: TaskId): boolean {
  if (entry.audience === 'narrator' && task !== 'narration') return false
  return (entry.tasks ?? ['narration']).includes(task)
}

/** 條目的哪些關鍵字出現在掃描文字裡（不分大小寫；依條目的順序）。記憶檢索的入選理由用 */
export function loreHits(entry: LoreEntry, scanText: string): string[] {
  return hitsIn(entry, scanText.toLowerCase())
}

const hitsIn = (entry: LoreEntry, hay: string) => entry.keys.filter((k) => k && hay.includes(k.toLowerCase()))

/** 依掃描文字挑出條目。scanText 由呼叫端組好（玩家輸入、最近幾段正文、地點名稱、回想線索……）。 */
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
