// core.space 的地點標籤（04 章 §6.5、ADR 0038 §3–4）。
//
// 標籤只是描述（INV-56）：只給 prompt、介面與地圖，任何規則與判定都不讀。三個來源依序合併（照 nameKey 去重）：
// 1. 世界包的（LocationDef.tags，拿不掉）；
// 2. 遊戲中加的（SpaceState.tags：create_location、arrive 的 tags、tag_location；可以撤銷）；
// 3. 功能衍生的（貢獻點 placeFeatures 回傳功能 id，經世界包的 modules['core.space'].featureTags 換成標籤；不存，功能撤銷就消失，INV-57）。
//
// 結構檢查（cleanTags）：字串、去頭尾空白、1–TAG_MAX_CHARS 字（安全網）、照 nameKey 去重、同一個地點合計最多 TAGS_MAX 個（安全網）。
// 看不懂的去掉，不拒絕整個指令。

import type { ModuleContext, World } from '../../../kernel'
import { nameKey } from '../../../kernel'
import { placeOf, sliceOf, SPACE_ID } from './places'

/** 一個標籤最多幾個字（安全網：擋失控的輸出；要寫多短寫在提示詞） */
export const TAG_MAX_CHARS = 12
/** 一個地點存下來的標籤（世界包的＋遊戲中加的）最多幾個（安全網） */
export const TAGS_MAX = 20

/**
 * 貢獻點 placeFeatures（ADR 0038 §4）：(ctx, locId) → string[]（這個地點開了的功能 id，例：shop）；core.space 收集。
 * 會建立資料的功能（商品清單、住處……）只由介面按鈕開（INV-57）
 */
export const FEATURE_POINT = 'placeFeatures'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 原始的標籤：清單，或用頓號、逗號分開的一個字串 */
const rawList = (v: unknown): unknown[] => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[、,，;；/]/) : [])

/** 遊戲中加的標籤（複本） */
export const addedTags = (ctx: ModuleContext, id: string): string[] => [...(sliceOf(ctx)?.tags?.[id] ?? [])]

/** 存下來的標籤：世界包的＋遊戲中加的（不含功能衍生的） */
export const storedTags = (ctx: ModuleContext, id: string): string[] => [...(placeOf(ctx, id)?.tags ?? []), ...addedTags(ctx, id)]

/** 照 nameKey 去重（留第一次出現的寫法） */
function dedupe(list: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const t of list) {
    const k = nameKey(t)
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push(t)
  }
  return out
}

export interface CleanedTags {
  /** 要加的新標籤（已去重、已夾在合計上限之內） */
  tags: string[]
  /** 和既有的重複而去掉的個數 */
  duplicates: number
  /** 超過合計上限而去掉的個數 */
  overflow: number
}

/** 標籤的結構檢查（create_location、arrive、tag_location 共用）：existing 是這個地點已經存下來的標籤 */
export function cleanTags(raw: unknown, existing: readonly string[]): CleanedTags {
  const seen = new Set(existing.map(nameKey))
  const out: CleanedTags = { tags: [], duplicates: 0, overflow: 0 }
  for (const x of rawList(raw)) {
    if (typeof x !== 'string') continue
    const t = x.trim()
    const n = [...t].length
    if (n < 1 || n > TAG_MAX_CHARS) continue
    const k = nameKey(t)
    if (!k) continue
    if (seen.has(k)) {
      out.duplicates++
      continue
    }
    if (existing.length + out.tags.length >= TAGS_MAX) {
      out.overflow++
      continue
    }
    seen.add(k)
    out.tags.push(t)
  }
  return out
}

// ---- 功能衍生的標籤 ----

const featureCache = new WeakMap<World, Record<string, string[]>>()

/** 世界包的功能標籤對照（modules['core.space'].featureTags：功能 id → 標籤）；格式不對的項目略過（checkData 回報） */
export function featureTagsOf(world: World): Record<string, string[]> {
  const hit = featureCache.get(world)
  if (hit) return hit
  const raw = world.modules?.[SPACE_ID]?.featureTags
  const out: Record<string, string[]> = {}
  if (isRecord(raw)) {
    for (const [id, v] of Object.entries(raw)) {
      if (!Array.isArray(v)) continue
      const tags = v.filter((t): t is string => typeof t === 'string').map((t) => t.trim()).filter(Boolean)
      if (tags.length) out[id] = tags
    }
  }
  featureCache.set(world, out)
  return out
}

/** 世界資料的問題（checkData）：featureTags 要是「功能 id → 標籤清單」 */
export function featureDataProblems(world: World): string[] {
  const raw = world.modules?.[SPACE_ID]?.featureTags
  if (raw === undefined) return []
  if (!isRecord(raw)) return ['功能標籤的對照（featureTags）要是「功能 id → 標籤清單」']
  return Object.entries(raw)
    .filter(([, v]) => !Array.isArray(v) || v.some((t) => typeof t !== 'string' || !t.trim()))
    .map(([id]) => `功能「${id}」的標籤要是文字的清單`)
}

/** 功能衍生的標籤：placeFeatures 收到的功能 id（字串或字串清單；形狀不對的略過）經對照表換成標籤；對照表沒有的功能 id 不顯示 */
export function featureTags(ctx: ModuleContext, id: string): string[] {
  const map = featureTagsOf(ctx.world)
  const features = ctx
    .gather<unknown>(FEATURE_POINT, id)
    .flatMap((c) => (Array.isArray(c.value) ? c.value : [c.value]))
    .filter((f): f is string => typeof f === 'string')
  return features.flatMap((f) => map[f] ?? [])
}

/** core.space.tags：世界包的＋遊戲中加的＋功能衍生的（依這個順序，照 nameKey 去重） */
export function tagsOf(ctx: ModuleContext, id: string): string[] {
  if (!placeOf(ctx, id)) return []
  return dedupe([...storedTags(ctx, id), ...featureTags(ctx, id)])
}
