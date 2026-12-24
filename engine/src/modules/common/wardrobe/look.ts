// wardrobe 的外觀衍生（05 章 §5；INV-49：外觀不存進狀態，每次由穿著、標記、凌亂、額外服飾與貢獻點算出來）。
// 都是唯讀的（查詢、prompt、狀態欄、面板裡都能呼叫）。

import { clipText, type ModuleContext } from '../../../kernel'
import { dataOf, slotById } from './data'
import { invContainers, invItem, invMarks, wearableOf } from './inv'
import type { InvMark, Wearable } from './inv'
import { APPEARANCE_POINT, HERE_KIND, WARDROBE_ID } from './types'
import type { Appearance, DressCode, ExtraWear, SlotDef, WardrobeData, WardrobeState, WornEntry } from './types'

export const stateOf = (ctx: ModuleContext): WardrobeState => ctx.slice<WardrobeState>(WARDROBE_ID) ?? { worn: [], extras: [], presets: [] }

export const NOTHING_WORN = '沒有穿衣服'

/** 脫下的衣物放在場景中時的位置描述（例：床上）：物品還在放下時那個地點的「這裡」容器才有；搬走了或沒寫位置時 undefined */
export function placementNote(ctx: ModuleContext, itemId: string): string | undefined {
  const p = stateOf(ctx).placed?.[itemId]
  if (!p || typeof p.note !== 'string' || !p.note) return undefined
  const it = invItem(ctx, itemId)
  const box = it ? invContainers(ctx).find((c) => c.id === it.container) : undefined
  return box?.kind === HERE_KIND && box.location === p.location ? p.note : undefined
}

/** 排序用：層大的在前，同層照主要部位在資料裡的順序（再同樣照穿上的順序） */
function orderKey(data: WardrobeData, e: WornEntry): [number, number] {
  const primary = slotById(data, e.slots[0] ?? '')
  const layer = Math.max(...e.slots.map((s) => slotById(data, s)?.layer ?? 0), primary?.layer ?? 0)
  const idx = primary ? data.slots.indexOf(primary) : data.slots.length
  return [layer, idx]
}

/** 穿著依「由外而內」排序（層大的在前，同層照部位的順序） */
export function sortedWorn(data: WardrobeData, worn: WornEntry[]): WornEntry[] {
  return worn
    .map((e, i) => ({ e, i, k: orderKey(data, e) }))
    .sort((a, b) => b.k[0] - a.k[0] || a.k[1] - b.k[1] || a.i - b.i)
    .map((x) => x.e)
}

export function extraText(x: Pick<ExtraWear, 'label' | 'position'>): string {
  return `${x.label}（${x.position}）`
}

/** 一件衣物的描述給 AI 時最多幾個字（世界包的都很短，這是擋 AI 寫太長的） */
const DESCRIPTION_MAX = 40
/** 一次最多附幾件（由外而內） */
export const DETAILS_MAX = 12

/** 物品的一句描述（去掉句號、截短）；沒有時空字串 */
export const descriptionOf = (ctx: ModuleContext, itemId: string): string => clipText((invItem(ctx, itemId)?.description ?? '').trim().replace(/。$/, ''), DESCRIPTION_MAX)

export interface WornView {
  entry: WornEntry
  name: string
  marks: InvMark[]
  wearable: Wearable | null
  visible: boolean
  /** 名稱加標記：白色襯衫（濕了） */
  label: string
  primary: SlotDef | undefined
}

/** 名稱＋括號：顏色或細節、標記（「旗袍（墨綠滾金邊、濕了）」） */
export function markedName(item: { name: string; detail?: string }, marks: InvMark[]): string {
  const notes = [...(item.detail ? [item.detail] : []), ...marks.map((m) => m.name)]
  return notes.length ? `${item.name}（${notes.join('、')}）` : item.name
}

/** 穿著中的每一件的樣子（由外而內）：可見與否、名稱與標記。物品不見了（不該發生）的略過 */
export function wornViews(ctx: ModuleContext): WornView[] {
  const data = dataOf(ctx.world)
  const worn = sortedWorn(data, stateOf(ctx).worn)
  const nameOf = (e: WornEntry) => invItem(ctx, e.item)?.name ?? ''
  // 遮不遮得住：遮住它的部位有穿東西，而且那件的名稱不含 shownBy 的字（短版上衣露出腰）
  const hides = (id: string) => {
    const s = slotById(data, id)
    return worn.some((e) => e.slots.some((c) => s?.coveredBy?.includes(c)) && !s?.shownBy?.some((k) => nameOf(e).includes(k)))
  }
  const out: WornView[] = []
  for (const entry of worn) {
    const item = invItem(ctx, entry.item)
    if (!item) continue
    const visible = entry.slots.some((id) => !hides(id))
    const marks = invMarks(ctx, entry.item)
    out.push({ entry, name: item.name, marks, wearable: wearableOf(ctx, entry.item), visible, label: markedName(item, marks), primary: slotById(data, entry.slots[0] ?? '') })
  }
  return out
}

/** 旁人看得到的每一件，附描述：「貓貓睡裙（粉色）——後背一對貓耳」；額外服飾只有名稱與位置；最後是看得到的外表（妝、刺青） */
export function seenOf(ctx: ModuleContext): string[] {
  const worn = wornViews(ctx).filter((v) => v.visible)
  return [
    ...worn.map((v) => [v.label, descriptionOf(ctx, v.entry.item)].filter(Boolean).join('——')),
    ...stateOf(ctx).extras.filter((x) => x.layer !== 'under').map(extraText),
  ].slice(0, DETAILS_MAX).concat(contributions(ctx).looks)
}

interface Contributed {
  text?: unknown
  hidden?: unknown
}

/** 貢獻點 appearance 收來的：{ text, hidden? } 或好幾筆的清單；形狀不對的略過 */
function contributions(ctx: ModuleContext): { looks: string[]; hiddenLooks: string[] } {
  const looks: string[] = []
  const hiddenLooks: string[] = []
  for (const v of ctx.gather<Contributed | Contributed[]>(APPEARANCE_POINT).flatMap((c) => c.value)) {
    if (typeof v !== 'object' || v === null || typeof v.text !== 'string' || !v.text.trim()) continue
    ;(v.hidden === true ? hiddenLooks : looks).push(v.text.trim())
  }
  return { looks, hiddenLooks }
}

const unique = (xs: string[]) => [...new Set(xs)]
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

/** 外觀（衍生，不存）。公式見工單 §4 */
export function appearanceOf(ctx: ModuleContext): Appearance {
  const data = dataOf(ctx.world)
  const st = stateOf(ctx)
  const views = wornViews(ctx)
  const visible = views.filter((v) => v.visible)
  const hiddenViews = views.filter((v) => !v.visible)
  const visibleExtras = st.extras.filter((x) => x.layer !== 'under')
  const hiddenExtras = st.extras.filter((x) => x.layer === 'under')

  // 暴露度：沒穿東西的部位的 bare + 穿著物品的 exposure + 可見額外服飾的 exposureDelta
  const covered = new Set(st.worn.flatMap((e) => e.slots))
  const bare = data.slots.filter((s) => !covered.has(s.id)).reduce((a, s) => a + (s.bare ?? 0), 0)
  const worn = views.reduce((a, v) => a + (v.wearable?.exposure ?? 0), 0)
  const delta = visibleExtras.reduce((a, x) => a + (x.exposureDelta ?? 0), 0)
  const exposure = Math.round(clamp(bare + worn + delta, 0, 100))

  // 正式度：可見、主要部位有預設正式度的衣物的平均
  const scores = visible.flatMap((v) => (v.primary?.formality === undefined ? [] : [v.wearable?.formality ?? v.primary.formality]))
  const formality = scores.length ? Math.round(clamp(scores.reduce((a, b) => a + b, 0) / scores.length, 0, 100)) : 0

  const styleTags = unique([...views.flatMap((v) => v.wearable?.style ?? []), ...st.extras.flatMap((x) => x.style ?? [])])

  const notable = [
    ...visible.flatMap((v) => v.marks.map((m) => `${v.name}${m.name}${m.note ? `（${m.note}）` : ''}`)),
    ...(st.disarray ? [st.disarray] : []),
  ]
  const identifiers = [...visible.flatMap((v) => (v.wearable?.identifying ? [v.wearable.identifying] : [])), ...visibleExtras.flatMap((x) => (x.identifying ? [x.identifying] : []))]

  const { looks, hiddenLooks } = contributions(ctx)
  const outfit = visible.length ? visible.map((v) => v.label).join('、') : NOTHING_WORN
  const extras = visibleExtras.map(extraText)
  const hidden = [...hiddenViews.map((v) => v.label), ...hiddenExtras.map(extraText)].join('、')

  const parts = [`穿著：${outfit}`]
  if (extras.length) parts.push(`配戴：${extras.join('、')}`)
  if (st.disarray) parts.push(`衣著：${st.disarray}`)
  if (looks.length) parts.push(`看起來：${looks.join('；')}`)

  return {
    outfit,
    hidden,
    extras,
    ...(st.disarray ? { disarray: st.disarray } : {}),
    looks,
    hiddenLooks,
    styleTags,
    exposure,
    formality,
    notable,
    identifiers,
    text: parts.join('；'),
  }
}

// ---- 服裝規範 ----

/** 目前地點的服裝規範（有 locations 列了這個地點的第一條）；沒有時 null */
export function dressCodeHere(ctx: ModuleContext): DressCode | null {
  return dataOf(ctx.world).dressCodes.find((c) => c.locations?.includes(ctx.state.locationId)) ?? null
}

/** 目前的外觀合不合 check 的門檻；沒有 check 時 ok。找不到這條規範時 null */
export function dressCheck(ctx: ModuleContext, id: string): { ok: boolean; problems: string[] } | null {
  const code = dataOf(ctx.world).dressCodes.find((c) => c.id === id)
  if (!code) return null
  const problems: string[] = []
  if (code.check) {
    const a = appearanceOf(ctx)
    if (code.check.formalityMin !== undefined && a.formality < code.check.formalityMin) problems.push(`正式度 ${a.formality}，要 ${code.check.formalityMin} 以上`)
    if (code.check.exposureMax !== undefined && a.exposure > code.check.exposureMax) problems.push(`暴露 ${a.exposure}，要 ${code.check.exposureMax} 以下`)
  }
  return { ok: problems.length === 0, problems }
}
