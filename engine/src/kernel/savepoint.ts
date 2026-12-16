// 狀態的還原點（ADR 0016）：一個指令被拒絕時，把它的 resolve 已經造成的狀態變化整個退回
// （01 章 §3.4：被拒絕＝沒有發生，不留下半套結果）。
//
// 做法：記下狀態裡每一個容器（物件、陣列）當時的內容（淺複本）；還原時把內容放回「原本的那個容器」。
// - 物件參照不變：還原前後 state、state.modules[id]、state.npcs[id] 都是同一個物件，外面拿著參照的程式讀到的是原本的內容；
//   resolve 期間新建的物件直接丟掉。
// - 只增不改的日誌（事件、紀要、正文）只記元素的參照，不走進元素：元素放進去之後不再就地修改
//   （事件的 payload 凍結；reducer 要改紀要或正文時換成新物件，dev/architecture.md §6）。很長的日誌也只是複製參照。
// - 凍結的物件（事件 payload）不會變：不記、不動。
// 成本和狀態裡的容器數成正比（不含上面三個日誌的元素），每個指令一次。

import type { GameState } from '../core/state'

/** 只增不改的日誌：只記元素的參照，不走進元素 */
const LOGS = new Set<string>(['events', 'records', 'narrative'] satisfies (keyof GameState)[])

type Bag = Record<string, unknown>

/** 記下目前的狀態；回傳的函式把狀態還原成這個時候的樣子（可以呼叫一次） */
export function savepoint(state: GameState): () => void {
  const arrays: [unknown[], unknown[]][] = []
  const objects: [Bag, Bag][] = []
  const seen = new Set<object>()
  const walk = (v: unknown, deep: boolean) => {
    if (!v || typeof v !== 'object' || seen.has(v) || Object.isFrozen(v)) return
    seen.add(v)
    if (Array.isArray(v)) {
      arrays.push([v, v.slice()])
      if (deep) for (const x of v) walk(x, true)
      return
    }
    const o = v as Bag
    objects.push([o, { ...o }])
    for (const x of Object.values(o)) walk(x, true)
  }
  const root = state as unknown as Bag
  seen.add(root)
  objects.push([root, { ...root }])
  for (const [k, v] of Object.entries(root)) walk(v, !LOGS.has(k))
  return () => {
    for (const [a, items] of arrays) {
      // resolve 期間被凍結的容器（被放進事件 payload）之後就沒有再變過，不動它
      if (Object.isFrozen(a)) continue
      a.length = items.length
      for (let i = 0; i < items.length; i++) if (a[i] !== items[i]) a[i] = items[i]
    }
    for (const [o, fields] of objects) {
      if (Object.isFrozen(o)) continue
      for (const k of Object.keys(o)) if (!(k in fields)) delete o[k]
      for (const [k, v] of Object.entries(fields)) if (o[k] !== v) o[k] = v
    }
  }
}
