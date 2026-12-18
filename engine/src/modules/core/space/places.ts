// core.space 的地點與層級（04 章 §3.2、ADR 0038 §2）。
//
// 所有地點＝世界包的地點（world.locations，資料順序）＋敘事生成的地點（這個模組的狀態，建立順序）。
// 層級沿用 parentId（大樓 → 區 → 樓層 → 單位）：門禁、時段這類規則沿上層往上找（ancestors、within）。
// level（樓層）只來自世界包，只給地圖排版與顯示（INV-55）。

import type { LocationDef, ModuleContext } from '../../../kernel'

export const SPACE_ID = 'core.space'

export interface SpaceState {
  /** 敘事生成的地點（id → 地點）；世界包的地點在 world.locations */
  places: Record<string, LocationDef>
  /** 正文用過的其他叫法（世界包的地點與敘事生成的地點都可以有）：地點 id → 別名。舊存檔沒有 */
  aliases?: Record<string, string[]>
  /**
   * 遊戲中加的地點標籤（地點 id → 標籤；ADR 0038 §3）：只放遊戲中加的（世界包的在 world.locations，功能衍生的不存）。
   * 舊存檔沒有（當成 {}）
   */
  tags?: Record<string, string[]>
}

export const sliceOf = (ctx: ModuleContext) => ctx.slice<SpaceState>(SPACE_ID)
export const placesOf = (ctx: ModuleContext) => sliceOf(ctx)?.places ?? {}
export const learnedOf = (ctx: ModuleContext, id: string) => sliceOf(ctx)?.aliases?.[id] ?? []

export const placeOf = (ctx: ModuleContext, id: string): LocationDef | undefined => ctx.world.locations[id] ?? placesOf(ctx)[id]
export const nameOf = (ctx: ModuleContext, id: string) => placeOf(ctx, id)?.name ?? id
/** 地點的所有別名：定義裡的（世界包、新建時）＋正文用過的 */
export const aliasesOf = (ctx: ModuleContext, id: string) => [...(placeOf(ctx, id)?.aliases ?? []), ...learnedOf(ctx, id)]

/** 所有地點：世界包的（資料順序），再來是敘事生成的（建立順序） */
export function allPlaces(ctx: ModuleContext): LocationDef[] {
  const narrative = Object.values(placesOf(ctx)).filter((p) => !ctx.world.locations[p.id])
  return [...Object.values(ctx.world.locations), ...narrative]
}

/** 上層 id，近的在前（不含自己）；不認得的地點 → []。上層不認得或繞回來時停下 */
export function ancestors(ctx: ModuleContext, id: string): string[] {
  let p = placeOf(ctx, id)
  if (!p) return []
  const out: string[] = []
  const seen = new Set([p.id])
  while (p.parentId && !seen.has(p.parentId)) {
    const parent: LocationDef | undefined = placeOf(ctx, p.parentId)
    if (!parent) break
    out.push(parent.id)
    seen.add(parent.id)
    p = parent
  }
  return out
}

/** id 是 area 本身，或在 area 裡面（area 是它的上層之一）；不認得的地點 → false */
export function within(ctx: ModuleContext, id: string, area: string): boolean {
  if (!placeOf(ctx, id)) return false
  return id === area || ancestors(ctx, id).includes(area)
}

/** 直接的下層 id：世界包的依資料順序，敘事的依建立順序 */
export function children(ctx: ModuleContext, id: string): string[] {
  return allPlaces(ctx)
    .filter((p) => p.parentId === id && p.id !== id)
    .map((p) => p.id)
}
