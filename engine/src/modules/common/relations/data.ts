// relations 的開局資料（world.start.modules.relations）：讀進來的值做結構檢查與夾值（不信任資料）。
// 格式：Record<人物 id, { affinity?, trust?, attitude? }>；這個模組沒有 world.modules.relations（資料表）。
// 缺的欄位用預設（0、沒有態度）；沒有任何內容的紀錄不建檔（沒有紀錄的人就是 0 / 0）。

import type { World } from '../../../kernel'

export const RELATIONS_ID = 'relations'
/** 態度的長度安全網（字）：只擋失控的超長輸出。「60 字內」寫在參數說明與萃取提示（ADR 0019、0021） */
export const ATTITUDE_MAX = 300
export const VALUE_MIN = -100
export const VALUE_MAX = 100

export interface Relation {
  /** −100–100 整數 */
  affinity: number
  /** −100–100 整數 */
  trust: number
  /** 對方怎麼看主角、想要什麼、主角是否依賴對方 */
  attitude?: string
}

/** 人物 id → 關係；沒有紀錄的人是 0 / 0 */
export type RelationsState = Record<string, Relation>

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** 以字元計的截斷（不切壞代理對） */
const cut = (t: string, n: number) => ([...t].length > n ? [...t].slice(0, n).join('') : t)

/** 數字（或看起來是數字的文字）；看不懂時 undefined */
export function numberOf(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isFinite(n) ? n : undefined
}

/** 夾在 −100–100 的整數（-0 當成 0） */
export function clampValue(n: number): number {
  return Math.max(VALUE_MIN, Math.min(VALUE_MAX, Math.round(n))) + 0
}

/** 態度：整理前後空白、截到安全網；空白時 undefined */
export function attitudeOf(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const t = cut(v.trim(), ATTITUDE_MAX)
  return t || undefined
}

/** 開局的關係：夾值；不是世界包角色的略過（checkData 回報）；沒有內容的不建檔 */
export function startRelations(world: World): RelationsState {
  const raw = world.start?.modules?.[RELATIONS_ID]
  const out: RelationsState = {}
  if (!isObj(raw)) return out
  for (const [id, v] of Object.entries(raw)) {
    if (!isObj(v) || !world.characters[id]) continue
    const affinity = clampValue(numberOf(v.affinity) ?? 0)
    const trust = clampValue(numberOf(v.trust) ?? 0)
    const attitude = attitudeOf(v.attitude)
    if (!affinity && !trust && !attitude) continue
    out[id] = { affinity, trust, ...(attitude ? { attitude } : {}) }
  }
  return out
}

/** 開局資料的格式問題（只回報格式錯的；缺資料用預設） */
export function startProblems(world: World): string[] {
  const raw = world.start?.modules?.[RELATIONS_ID]
  if (raw === undefined) return []
  if (!isObj(raw)) return ['開局的關係不是物件']
  const problems: string[] = []
  for (const [id, v] of Object.entries(raw)) {
    if (!world.characters[id]) problems.push(`開局的關係：${id} 不是世界包的角色`)
    if (!isObj(v)) {
      problems.push(`開局的關係：${id} 的內容不是物件`)
      continue
    }
    for (const k of ['affinity', 'trust'] as const) if (v[k] !== undefined && numberOf(v[k]) === undefined) problems.push(`開局的關係：${id} 的${k === 'affinity' ? '好感' : '信任'}不是數字`)
    if (v.attitude !== undefined && typeof v.attitude !== 'string') problems.push(`開局的關係：${id} 的態度不是文字`)
  }
  return problems
}
