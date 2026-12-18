// core.space 的地圖（04 章 §6、ADR 0038 §7）：KernelServices.mapNodes 的實作。
//
// 地點（世界包的資料順序、敘事的建立順序）＋層級＋合併後的標籤＋各模組的註記（貢獻點 placeNote）＋從目前地點過去的路程。
// 灰掉的理由不在這裡算：管線用 Kernel.preview 試算 go 的指令（pipeline/map.ts 的 mapView），和送出時被拒絕的理由相同（INV-54）。

import type { MapNode, MapNote, ModuleContext } from '../../../kernel'
import { allPlaces, placeOf } from './places'
import { directRoute, routesFrom, viasOf } from './route'
import { tagsOf } from './tags'

/**
 * 貢獻點 placeNote（ADR 0038 §7）：(ctx, locId) → MapNote | MapNote[] | null（{ text, icon? }）；core.space 收集，
 * 依模組順序。形狀不對的略過
 */
export const NOTE_POINT = 'placeNote'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 一個地點的註記：placeNote 的貢獻（單一或清單），text 要是非空白的字串，icon 是字串才留 */
export function notesOf(ctx: ModuleContext, id: string): MapNote[] {
  return ctx
    .gather<unknown>(NOTE_POINT, id)
    .flatMap((c) => (Array.isArray(c.value) ? c.value : [c.value]))
    .filter((n): n is Record<string, unknown> => isRecord(n) && typeof n.text === 'string' && !!n.text.trim())
    .map((n) => ({ text: String(n.text).trim(), ...(typeof n.icon === 'string' && n.icon.trim() ? { icon: n.icon.trim() } : {}) }))
}

/** 地圖：所有地點；目前地點沒有路程與指令 */
export function mapNodes(ctx: ModuleContext): MapNode[] {
  const here = ctx.state.locationId
  const routes = routesFrom(ctx, here)
  const hereKnown = !!placeOf(ctx, here)
  return allPlaces(ctx).map((p): MapNode => {
    const isHere = p.id === here
    const r = isHere || !hereKnown ? null : (routes?.get(p.id) ?? directRoute(here, p.id))
    return {
      id: p.id,
      name: p.name,
      ...(p.parentId ? { parentId: p.parentId } : {}),
      ...(typeof p.level === 'number' ? { level: p.level } : {}),
      tags: tagsOf(ctx, p.id),
      notes: notesOf(ctx, p.id),
      route: r ? { minutes: r.minutes, via: viasOf(r) } : null,
      go: isHere ? null : { type: 'move', params: { to: p.id } },
    }
  })
}
