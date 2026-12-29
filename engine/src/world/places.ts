// 地點的樹與搜尋（世界書的地點頁、所有選地點的地方共用；ADR 0085）。純函數：不改輸入，資料壞掉（上層不存在、繞回自己）也不會卡住。

import { nameKey } from './names'
import type { LocationDef } from './types'

/** 清單要用的欄位：世界包的地點、地圖上的節點都符合 */
export type PlaceLike = Pick<LocationDef, 'id' | 'name' | 'parentId' | 'aliases' | 'tags'> & { description?: string }

export interface PlaceIndex<T extends PlaceLike = PlaceLike> {
  get(id: string): T | undefined
  size: number
  /** 裡面的地點，照資料的順序；省略 id＝最外層 */
  inside(id?: string): readonly T[]
  /** 上層的地點，由外到內，不含自己 */
  above(id: string): T[]
  /** 自己與裡面的每一個（不能選來當自己的上層） */
  within(id: string): Set<string>
  /** 搜尋：空白分開的每個詞都要對到；對到名稱的在前，再來是別名、所在的地方、標籤、描述 */
  search(text: string): T[]
}

/** 樓層的寫法不同也對得上：15 樓、15樓、15F */
const key = (s: string) => nameKey(s).replace(/(\d)楼/g, '$1f')

function build<T extends PlaceLike>(places: readonly T[]): PlaceIndex<T> {
  const byId = new Map(places.map((p) => [p.id, p]))
  const parent = new Map<string, string>()
  for (const p of byId.values()) {
    if (!p.parentId || !byId.has(p.parentId)) continue
    // 沿著已經接好的上層往上走，會走回自己的就當最外層
    let at: string | undefined = p.parentId
    while (at && at !== p.id) at = parent.get(at)
    if (at !== p.id) parent.set(p.id, p.parentId)
  }
  const kids = new Map<string, T[]>()
  for (const p of byId.values()) {
    const at = parent.get(p.id) ?? ''
    const list = kids.get(at)
    if (list) list.push(p)
    else kids.set(at, [p])
  }
  const above = (id: string) => {
    const out: T[] = []
    for (let at = parent.get(id); at; at = parent.get(at)) out.unshift(byId.get(at)!)
    return out
  }
  // 搜尋用的字：第一次搜尋才算
  type Row = { place: T; name: string; id: string; aliases: string[]; path: string; tags: string; description: string }
  let rows: Row[] | undefined
  const keyed = () => {
    if (rows) return rows
    const list: Row[] = []
    // 樹的順序；path 沿路往下帶，不用每個地點都往上走一遍
    const stack: { place: T; path: string }[] = [...(kids.get('') ?? [])].reverse().map((place) => ({ place, path: '' }))
    while (stack.length) {
      const { place, path } = stack.pop()!
      const name = key(place.name)
      list.push({ place, name, id: place.id.toLowerCase(), aliases: (place.aliases ?? []).map(key), path, tags: key((place.tags ?? []).join('、')), description: key(place.description ?? '') })
      for (const k of [...(kids.get(place.id) ?? [])].reverse()) stack.push({ place: k, path: `${path}/${name}` })
    }
    return (rows = list)
  }
  return {
    get: (id) => byId.get(id),
    size: byId.size,
    inside: (id = '') => kids.get(id) ?? [],
    above,
    within(id) {
      const out = new Set([id])
      for (const x of out) for (const k of kids.get(x) ?? []) out.add(k.id)
      return out
    },
    search(text) {
      const words = text.split(/\s+/).map((w) => ({ w: key(w), raw: w.trim().toLowerCase() })).filter((x) => x.w)
      if (!words.length) return []
      const hits: { place: T; rank: number }[] = []
      for (const r of keyed()) {
        let rank = 0
        for (const { w, raw } of words) {
          const n =
            r.name === w || r.id === raw ? 0
            : r.name.startsWith(w) || r.aliases.includes(w) ? 1
            : r.name.includes(w) ? 2
            : r.aliases.some((a) => a.includes(w)) ? 3
            : r.path.includes(w) ? 5
            : r.tags.includes(w) ? 6
            : r.description.includes(w) ? 8
            : -1
          if (n < 0) {
            rank = -1
            break
          }
          rank += n
        }
        if (rank >= 0) hits.push({ place: r.place, rank })
      }
      // sort 是穩定的：同分照樹的順序
      return hits.sort((a, b) => a.rank - b.rank).map((h) => h.place)
    },
  }
}

const memo = new WeakMap<readonly PlaceLike[], PlaceIndex>()
/** 同一份清單只建一次（同一個畫面上好幾個選地點的欄位共用） */
export function placeIndex<T extends PlaceLike>(places: readonly T[]): PlaceIndex<T> {
  let got = memo.get(places)
  if (!got) memo.set(places, (got = build(places)))
  return got as unknown as PlaceIndex<T>
}

/** 存之前檢查一筆地點；可以存時回傳整理過的，不行時回傳理由 */
export function checkPlace(all: readonly PlaceLike[], raw: LocationDef): { ok: true; place: LocationDef } | { ok: false; reason: string } {
  const index = placeIndex(all)
  const name = raw.name.trim()
  if (!name) return { ok: false, reason: '請填名稱' }
  if (raw.parentId && !index.get(raw.parentId)) return { ok: false, reason: '選的上層地點不存在' }
  if (raw.parentId && index.within(raw.id).has(raw.parentId)) return { ok: false, reason: '不能放進自己或自己裡面的地點' }
  if (raw.level !== undefined && !Number.isInteger(raw.level)) return { ok: false, reason: '樓層要是整數' }
  const links = (raw.links ?? []).filter((l) => l.to && l.to !== raw.id)
  if (links.some((l) => !Number.isInteger(l.minutes) || l.minutes < 1)) return { ok: false, reason: '路程要是 1 以上的整數分鐘' }
  const place: LocationDef = { ...raw, name, description: raw.description.trim() }
  const lists = { aliases: raw.aliases, tags: raw.tags, links: [...new Map(links.map((l) => [l.to, l])).values()] }
  for (const k of ['aliases', 'tags', 'links'] as const) {
    if (lists[k]?.length) (place as unknown as Record<string, unknown>)[k] = lists[k]
    else delete place[k]
  }
  for (const k of ['parentId', 'level', 'homeOf'] as const) if (place[k] === undefined || place[k] === '') delete place[k]
  return { ok: true, place }
}
