// 「哪一份工作」的比對（AI-95）：take_job、work_shift、quit_job、note_job 改條件、organization 的 leave_job 轉接
// 都用這一個。玩家和 AI 指工作的寫法很多：id、店名、職稱、「店名＋職稱」、「咖啡店」這種一部分。

import { nameKey } from '../../../kernel'

export interface Named {
  id: string
  /** 店名或組織名；沒有的（自己開播）不做部分比對 */
  name?: string
  /** 職稱與職業的叫法 */
  titles: string[]
}

/** 比「店名＋職稱」與部分相符時不看「的」 */
const bare = (s: string) => nameKey(s).replace(/的/g, '')

/**
 * 對得上的那幾份：id → 店名 → 職稱 → 店名＋職稱 → 部分相符，前一層有就不看後面的。
 * 回傳兩份以上是分不出來，由呼叫的人處理
 */
export function matchJobs<T>(list: T[], ref: string, of: (item: T) => Named): T[] {
  const k = nameKey(ref)
  if (!k) return []
  const whole = bare(ref)
  const part = bare(ref.trim().replace(/(的工作|店)$/, ''))
  const full = (n: Named) => (n.name ? n.titles.filter(Boolean).map((t) => bare(n.name + t)) : [])
  const tiers: ((n: Named) => boolean)[] = [
    (n) => n.id === ref,
    (n) => !!n.name && nameKey(n.name) === k,
    (n) => n.titles.some((t) => t && nameKey(t) === k),
    (n) => full(n).includes(whole),
    // 店名或「店名＋職稱」的一部分（「咖啡店」→ 轉角咖啡），或寫得比店名長（「轉角咖啡那邊」）
    (n) => !!n.name && part.length >= 2 && ([bare(n.name), ...full(n)].some((f) => f.includes(part)) || (bare(n.name).length >= 2 && whole.includes(bare(n.name)))),
  ]
  for (const hit of tiers) {
    const found = list.filter((item) => hit(of(item)))
    if (found.length) return found
  }
  return []
}
