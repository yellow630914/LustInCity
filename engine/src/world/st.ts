// SillyTavern 世界書匯入。
// 轉換：簡體 → 繁體（opencc，台灣字形）、地名替換（D14）、欄位對應到 LoreEntry。
// 只做格式轉換，不審查條目內容（D19）。

import * as OpenCC from 'opencc-js'
import { applyNameMap } from './pack'
import { WORLD_PACK_FORMAT, WORLD_PACK_VERSION, type LoreEntry, type WorldPack } from './types'

export interface StEntry {
  id?: number
  uid?: number
  keys?: string[]
  key?: string[]
  comment?: string
  content?: string
  constant?: boolean
  enabled?: boolean
  disable?: boolean
  insertion_order?: number
  order?: number
}

export interface StImportOptions {
  /** 世界包 id 與名稱 */
  id: string
  name: string
  city?: string
  /** 簡轉繁；預設開啟 */
  toTraditional?: boolean
  /** 地名替換表（套用在轉繁之後，所以鍵用繁體） */
  nameMap?: Record<string, string>
  /** 依條目調整預設值（分類、開關、常駐） */
  classify?: (entry: LoreEntry, raw: StEntry) => Partial<LoreEntry> | void
}

let s2t: ((s: string) => string) | null = null
export function toTraditional(text: string): string {
  s2t ??= OpenCC.Converter({ from: 'cn', to: 'tw' })
  return s2t(text)
}

function entriesOf(raw: unknown): StEntry[] {
  if (!raw || typeof raw !== 'object') return []
  const e = (raw as { entries?: unknown }).entries
  if (Array.isArray(e)) return e as StEntry[]
  if (e && typeof e === 'object') return Object.values(e) as StEntry[] // ST 新版以物件存放
  return []
}

export function importSillyTavern(raw: unknown, opts: StImportOptions): WorldPack {
  const conv = (t: string) => applyNameMap(opts.toTraditional === false ? t : toTraditional(t), opts.nameMap)
  const lore: LoreEntry[] = entriesOf(raw).map((e, i) => {
    const sourceEntry = e.id ?? e.uid ?? i
    const keys = (e.keys ?? e.key ?? []).filter((k) => typeof k === 'string' && k.trim())
    const entry: LoreEntry = {
      id: `st${sourceEntry}`,
      name: conv(e.comment?.trim().replace(/^['"]+|['"]+$/g, '') || `條目 ${sourceEntry}`),
      category: e.constant ? 'directive' : 'knowledge',
      // 關鍵字同時保留原文與轉換後的寫法，玩家輸入簡體或繁體都能觸發
      keys: [...new Set([...keys.map((k) => applyNameMap(k, opts.nameMap)), ...keys.map(conv)])],
      content: conv(e.content ?? ''),
      constant: e.constant === true,
      enabled: e.enabled !== false && e.disable !== true,
      order: e.insertion_order ?? e.order ?? 100,
      sourceEntry,
    }
    return { ...entry, ...(opts.classify?.(entry, e) ?? {}) }
  })
  return {
    format: WORLD_PACK_FORMAT,
    version: WORLD_PACK_VERSION,
    kind: 'addon',
    meta: { id: opts.id, name: opts.name, city: opts.city ?? '', era: '', description: '由 SillyTavern 世界書匯入' },
    setting: '',
    lore,
    locations: [],
    characters: [],
    // nameMap 不寫進輸出：替換已經完成，世界包裡不留真實地名
  }
}
