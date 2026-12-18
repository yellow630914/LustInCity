// core.space 的路程（04 章 §3.1、§6.2；ADR 0038 §1）：沿連結走最短路徑。
//
// - 連結是雙向的（世界包的與敘事新建的），權重是分鐘。
// - 同分時段數少的優先；再同分時依「地點的順序（世界包的資料順序、敘事的建立順序）、連結的順序」先找到的優先——結果確定，不用亂數。
// - 兩地都認得但沒有路（例：敘事新建、沒有連結的地點）：一段預設分鐘（DEFAULT_TRAVEL_MINUTES）。

import type { LocationLink, ModuleContext } from '../../../kernel'
import { allPlaces, placeOf } from './places'

/** 沒有路的兩地之間，移動預設花的分鐘數 */
export const DEFAULT_TRAVEL_MINUTES = 15
/** 照正文新建、有上層的地點和上層之間的路程（分鐘；和世界包裡單位與樓層的連結一樣；ADR 0038「實作」第 11 點） */
export const NESTED_TRAVEL_MINUTES = 1

/** 路上的一段（moved 事件的 legs 是完整的複本，重播不重算） */
export interface RouteLeg {
  from: string
  to: string
  minutes: number
  /** 交通方式（連結的 via）；走路或不重要時省略 */
  via?: string
}

export interface Route {
  /** 各段相加 */
  minutes: number
  legs: RouteLeg[]
}

interface Edge {
  to: string
  minutes: number
  via?: string
}

/** 連結的分鐘數：正整數（世界包清理時已經檢查；直接寫的 World 不一定清過，這裡再保險一次，INV-4） */
const minutesOf = (l: LocationLink) => (Number.isFinite(l.minutes) ? Math.max(1, Math.round(l.minutes)) : DEFAULT_TRAVEL_MINUTES)

/** 地點的圖：依地點的順序與連結的順序建鄰接表（兩個方向都加）；指到不認得的地點的連結略過 */
function graph(ctx: ModuleContext): { order: Map<string, number>; adj: Map<string, Edge[]> } {
  const places = allPlaces(ctx)
  const order = new Map(places.map((p, i) => [p.id, i]))
  const adj = new Map(places.map((p) => [p.id, [] as Edge[]]))
  for (const p of places) {
    for (const l of p.links ?? []) {
      if (!adj.has(l.to) || l.to === p.id) continue
      const minutes = minutesOf(l)
      const via = typeof l.via === 'string' && l.via.trim() ? l.via.trim() : undefined
      adj.get(p.id)!.push({ to: l.to, minutes, ...(via ? { via } : {}) })
      adj.get(l.to)!.push({ to: p.id, minutes, ...(via ? { via } : {}) })
    }
  }
  return { order, adj }
}

interface Best {
  minutes: number
  hops: number
  prev?: string
  edge?: Edge
}

/** (分鐘, 段數) 比較：a 比 b 好 */
const better = (a: Best, b: Best) => a.minutes < b.minutes || (a.minutes === b.minutes && a.hops < b.hops)

/**
 * 從 from 到每一個走得到的地點的最短路徑（Dijkstra）。from 不認得 → null。結果不含 from 自己；走不到的地點不在裡面
 */
export function routesFrom(ctx: ModuleContext, from: string): Map<string, Route> | null {
  const { order, adj } = graph(ctx)
  if (!adj.has(from)) return null
  const best = new Map<string, Best>([[from, { minutes: 0, hops: 0 }]])
  const done = new Set<string>()
  for (;;) {
    let cur: string | undefined
    for (const [id, b] of best) {
      if (done.has(id)) continue
      const c = cur === undefined ? undefined : best.get(cur)!
      // 先比分鐘與段數，再比地點的順序（同分時結果確定）
      if (!c || better(b, c) || (!better(c, b) && order.get(id)! < order.get(cur!)!)) cur = id
    }
    if (cur === undefined) break
    done.add(cur)
    const cb = best.get(cur)!
    for (const e of adj.get(cur)!) {
      if (done.has(e.to)) continue
      const cand: Best = { minutes: cb.minutes + e.minutes, hops: cb.hops + 1, prev: cur, edge: e }
      const old = best.get(e.to)
      // 只有更好才換：同分時先找到的留著
      if (!old || better(cand, old)) best.set(e.to, cand)
    }
  }
  const out = new Map<string, Route>()
  for (const [id, b] of best) {
    if (id === from) continue
    const legs: RouteLeg[] = []
    for (let at = id, x = b; x.prev !== undefined; at = x.prev, x = best.get(x.prev)!) {
      legs.unshift({ from: x.prev, to: at, minutes: x.edge!.minutes, ...(x.edge!.via ? { via: x.edge!.via } : {}) })
    }
    out.set(id, { minutes: b.minutes, legs })
  }
  return out
}

/** 沒有路時的一段預設路程 */
export const directRoute = (from: string, to: string): Route => ({ minutes: DEFAULT_TRAVEL_MINUTES, legs: [{ from, to, minutes: DEFAULT_TRAVEL_MINUTES }] })

/**
 * 查詢 core.space.route：from === to 或任一端不認得 → null；兩端都認得但沒有路 → 一段預設分鐘
 */
export function route(ctx: ModuleContext, from: string, to: string): Route | null {
  if (from === to || !placeOf(ctx, from) || !placeOf(ctx, to)) return null
  return routesFrom(ctx, from)?.get(to) ?? directRoute(from, to)
}

/** 路上用到的交通方式（各段的 via，去重、依序） */
export function viasOf(r: Route): string[] {
  return [...new Set(r.legs.map((l) => l.via).filter((v): v is string => !!v))]
}
