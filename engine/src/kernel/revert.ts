// 把幾個事件改過的地方改回去（ADR 0070）：撤銷簽約、答應療程這類決定時，它帶出的每一筆一起退。
//
// 做法：重播那幾個事件，記下每一個改了狀態的哪裡（diff：改之前、改之後）；撤銷時倒著改回去（revert）。
// - 不認得任何模組的資料，也不用每個模組各寫一次反向：新的模組加進來，帶出來的東西照樣退得乾淨。
// - 只改那幾個事件改過的地方，之後別的事改的不動。同一個數字後來又加減過（花了別的錢）：只補回這一筆的差。
//   別的內容後來又變過、要拿掉的東西已經不在：對不上，revert 回傳 false，由 kernel 告訴玩家退不了。
// - 改回去的內容寫進撤銷的事件（undone.restore），重播時不用再算。

import type { GameState } from '../core/state'

/** 走到狀態裡某一處：物件的鍵；清單裡有 id 的東西用 { id } */
export type Step = string | { id: string }

export type Edit =
  /** 一個值：沒有 was 是新加的，沒有 now 是拿掉的。at：清單裡的東西原本排第幾個 */
  | { path: Step[]; was?: unknown; now?: unknown; at?: number }
  /** 沒有 id 的清單：拿掉了哪些（原本排第幾個）、加了哪些 */
  | { path: Step[]; lost: { at: number; value: unknown }[]; got: unknown[] }

type Bag = Record<string, unknown>

/**
 * 不退的：事件日誌與序號；正文與紀要（紀要由 undoChange 另外改）；輪次與分支；時間（過了就是過了，
 * 要退時間用「回到這一輪之前」）
 */
const KEPT = new Set<string>(['events', 'nextSeq', 'records', 'narrative', 'turn', 'branchId', 'time'] satisfies (keyof GameState)[])

const isBag = (v: unknown): v is Bag => !!v && typeof v === 'object' && !Array.isArray(v)

/** 內容一樣（不看鍵的順序；值是 undefined 的鍵等於沒有） */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]))
  if (!isBag(a) || !isBag(b)) return false
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => same(a[k], b[k]))
}

/** 清單裡每一個都有不重複的 id */
function ids(list: unknown[]): Map<string, unknown> | null {
  const out = new Map<string, unknown>()
  for (const x of list) {
    const id = isBag(x) ? x.id : undefined
    if (typeof id !== 'string' || out.has(id)) return null
    out.set(id, x)
  }
  return out
}

/** 複製一份只有內容的狀態（不含 KEPT） */
export const contentOf = (state: GameState): Bag => structuredClone(Object.fromEntries(Object.entries(state).filter(([k]) => !KEPT.has(k))))

/** before 變成 after 改了哪些地方（兩邊都是 contentOf 的內容） */
export function diff(before: unknown, after: unknown, path: Step[] = [], out: Edit[] = []): Edit[] {
  if (same(before, after)) return out
  if (isBag(before) && isBag(after)) {
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) diff(before[k], after[k], [...path, k], out)
    return out
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const [a, b] = [ids(before), ids(after)]
    if (a && b) {
      for (const [id, x] of a) {
        if (b.has(id)) diff(x, b.get(id), [...path, { id }], out)
        else out.push({ path: [...path, { id }], was: x, at: before.indexOf(x) })
      }
      for (const [id, x] of b) if (!a.has(id)) out.push({ path: [...path, { id }], now: x })
      return out
    }
    const got = [...after]
    const lost = before.flatMap((value, at) => {
      const i = got.findIndex((x) => same(x, value))
      if (i < 0) return [{ at, value }]
      got.splice(i, 1)
      return []
    })
    if (lost.length || got.length) out.push({ path, lost, got })
    return out
  }
  out.push({ path, ...(before === undefined ? {} : { was: before }), ...(after === undefined ? {} : { now: after }) })
  return out
}

/** 走到 path 最後一步的前一個容器；中間有一步不在時是 undefined */
function parentOf(root: Bag, path: Step[]): unknown {
  let v: unknown = root
  for (const s of path.slice(0, -1)) {
    v = typeof s === 'string' ? (isBag(v) ? v[s] : undefined) : Array.isArray(v) ? v.find((x) => isBag(x) && x.id === s.id) : undefined
    if (v === undefined) return undefined
  }
  return v
}

function revertOne(root: Bag, e: Edit): boolean {
  const box = parentOf(root, e.path)
  const last = e.path.at(-1)!
  if ('lost' in e) {
    const list = isBag(box) && typeof last === 'string' ? box[last] : undefined
    if (!Array.isArray(list)) return false
    const next = [...list]
    for (const x of e.got) {
      const i = next.map((y) => same(x, y)).lastIndexOf(true)
      if (i < 0) return false
      next.splice(i, 1)
    }
    for (const x of e.lost) next.splice(Math.min(x.at, next.length), 0, structuredClone(x.value))
    list.splice(0, list.length, ...next)
    return true
  }
  if (typeof last !== 'string') {
    if (!Array.isArray(box)) return false
    const i = box.findIndex((x) => isBag(x) && x.id === last.id)
    if (!same(box[i], e.now)) return false
    if (e.was === undefined) box.splice(i, 1)
    else if (i < 0) box.splice(Math.min(e.at ?? box.length, box.length), 0, structuredClone(e.was))
    else box[i] = structuredClone(e.was)
    return true
  }
  if (!isBag(box)) return false
  const cur = box[last]
  if (typeof cur === 'number' && typeof e.was === 'number' && typeof e.now === 'number') {
    const next = cur + (e.was - e.now)
    // 退回去變成負的：拿到的已經用掉了（例：退回來的押金花掉了）
    if (next < 0 && e.was >= 0 && e.now >= 0) return false
    box[last] = next
    return true
  }
  if (!same(cur, e.now)) return false
  if (e.was === undefined) delete box[last]
  else box[last] = structuredClone(e.was)
  return true
}

/**
 * 照順序把每一處改回去。有一處對不上時回傳 false，那一處不動、其他照改：先在複本上試，都對得上才真的撤銷。
 * 重播時不會對不上，除非是 App 裡做的事（每個分支都有）在別的分支上撤銷
 */
export function revert(state: GameState | Bag, edits: readonly Edit[]): boolean {
  let clean = true
  for (const e of edits) if (!revertOne(state as Bag, e)) clean = false
  return clean
}

/** 這些變化新做出來的東西的 id（含名字像 id 的鍵：字母加數字） */
export function madeIds(edits: readonly Edit[]): Set<string> {
  const out = new Set<string>()
  const add = (v: unknown) => {
    if (isBag(v) && typeof v.id === 'string') out.add(v.id)
  }
  for (const e of edits) {
    if ('lost' in e) e.got.forEach(add)
    else if (e.was === undefined) {
      add(e.now)
      const last = e.path.at(-1)!
      if (typeof last === 'string' && isBag(e.now) && /^(?=.*[a-z])(?=.*\d)[\w:.-]+$/i.test(last)) out.add(last)
    }
  }
  return out
}

/** v 裡有沒有提到其中一個 id */
export function mentions(v: unknown, made: ReadonlySet<string>): boolean {
  if (typeof v === 'string') return made.has(v)
  if (!v || typeof v !== 'object') return false
  return Object.entries(v).some(([k, x]) => made.has(k) || mentions(x, made))
}
