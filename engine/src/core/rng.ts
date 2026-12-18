// 亂數（01 章 §3.5）：由「存檔種子 + 事件序號」決定，重播得到相同結果。
//
// - 每一次擲骰的值是 (種子, 錨定的事件序號, 第幾次) 的純函數，不依賴執行環境的亂數。
// - 錨定的事件序號是「擲骰之後產生的下一個事件」的序號（state.nextSeq）；同一個序號之前擲多次，以「第幾次」區分。
// - 事件序號整個存檔唯一（ADR 0004）：重新判定在新的序號上擲，自然重擲；重生成正文沿用判定的事件，不重擲；
//   重播只讀事件 payload 裡的結果，不擲骰（ADR 0005）。
//
// 這個檔案是引擎裡唯一可以使用環境亂數的地方（newSeed：開新局時產生存檔種子）；
// 其餘程式不得使用 Math.random、Date.now 等不確定的呼叫（INV-17，tests/layers.test.ts 檢查）。

/** 模組拿到的亂數（ModuleContext.rng）。每個方法都消耗一次擲骰，shuffle 除外（n 個元素消耗 n−1 次） */
export interface Rng {
  /** [0, 1) 的小數 */
  next(): number
  /** min 到 max 的整數（含兩端）；min > max 時對調 */
  int(min: number, max: number): number
  /** 機率 p（0～1）成立；p ≤ 0 一律 false、p ≥ 1 一律 true（仍消耗一次擲骰） */
  chance(p: number): boolean
  /** 從清單取一個；空清單回傳 undefined（不消耗擲骰） */
  pick<T>(items: readonly T[]): T | undefined
  /** 依權重取一個（權重 ≤ 0 的不會被取到）；沒有可取的回傳 undefined（不消耗擲骰） */
  weighted<T>(items: readonly { value: T; weight: number }[]): T | undefined
  /** 打亂順序（回傳新陣列，不改原陣列） */
  shuffle<T>(items: readonly T[]): T[]
}

/** murmur3 的 32 位元收尾混合 */
export function fmix32(h: number): number {
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

const TWO_32 = 0x1_0000_0000

/**
 * 一次擲骰的值：[0, 1)。由存檔種子、錨定的事件序號、同一個序號下的第幾次（0 起）決定。
 * 純函數：同樣的三個值永遠得到同樣的結果。
 */
export function rngUnit(seed: number, seq: number, n: number): number {
  let h = fmix32((seed >>> 0) ^ 0x9e3779b9)
  h = fmix32(h ^ (seq >>> 0))
  h = fmix32(h ^ Math.floor(seq / TWO_32))
  h = fmix32((h + Math.imul((n >>> 0) + 1, 0x27d4eb2d)) >>> 0)
  return h / TWO_32
}

/** 穩定雜湊的鹽：讓 stableUnit 和 rngUnit、seedFromText 的值錯開 */
const STABLE_SALT = 0x5bd1e995

/**
 * 同一個存檔裡固定、和 key 有關的 [0, 1) 值（ADR 0041 §2、INV-67）。不是擲骰：不消耗序號，唯讀階段（查詢、貢獻、prompt、initState）也能用。
 * 用途：組織文化的偏移、工資在範圍內的落點、條款幾天後發作——「這一局固定、兩個不同」的性質。
 * 不得用在「這一次會不會發生」（那是擲骰：ModuleContext.rng，ADR 0005）。
 *
 * 純函數：同樣的 (seed, key) 永遠同樣的值。種子先混合（fmix32）成 FNV-1a 的起點，再照 UTF-16 code unit 雜湊 key，最後 fmix32 收尾。
 * FNV-1a 的每一步與 fmix32 都是 32 位元上的一對一函數，所以同一個 key、不同的種子一定不同；同一個種子、不同的 key 只有雜湊碰撞時相同。
 */
export function stableUnit(seed: number, key: string): number {
  let h = (0x811c9dc5 ^ fmix32(((seed >>> 0) ^ STABLE_SALT) >>> 0)) >>> 0
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return fmix32(h >>> 0) / TWO_32
}

/** 用一個 [0, 1) 的來源組出 Rng 的各種方法 */
export function makeRng(next: () => number): Rng {
  const int = (min: number, max: number) => {
    const lo = Math.ceil(Math.min(min, max))
    const hi = Math.floor(Math.max(min, max))
    const r = next()
    // 範圍裡沒有整數（例：1.2～1.8）時取最接近的整數
    return hi < lo ? Math.round(Math.min(min, max)) : lo + Math.floor(r * (hi - lo + 1))
  }
  return {
    next,
    int,
    chance(p) {
      const r = next()
      if (!(p > 0)) return false
      if (p >= 1) return true
      return r < p
    },
    pick(items) {
      if (!items.length) return undefined
      return items[Math.floor(next() * items.length)]
    },
    weighted(items) {
      const ok = items.filter((x) => x.weight > 0 && Number.isFinite(x.weight))
      const total = ok.reduce((a, x) => a + x.weight, 0)
      if (!ok.length || !(total > 0)) return undefined
      let r = next() * total
      for (const x of ok) {
        r -= x.weight
        if (r < 0) return x.value
      }
      return ok.at(-1)!.value
    },
    shuffle(items) {
      const out = [...items]
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1))
        ;[out[i], out[j]] = [out[j]!, out[i]!]
      }
      return out
    },
  }
}

/** 一段文字的 32 位元雜湊（FNV-1a + 收尾混合）。舊存檔沒有種子時，由存檔內容推導一個固定的種子 */
export function seedFromText(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return fmix32(h >>> 0)
}

/** 開新局時產生存檔種子（32 位元無號整數）。引擎裡唯一使用環境亂數的地方 */
export function newSeed(): number {
  const c = (globalThis as { crypto?: { getRandomValues?<T extends ArrayBufferView>(a: T): T } }).crypto
  if (c?.getRandomValues) return c.getRandomValues(new Uint32Array(1))[0]!
  return Math.floor(Math.random() * TWO_32) >>> 0
}
