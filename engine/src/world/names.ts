// 名字的正規化與比對（M1-entities、ADR 0009）：人物、地點與之後的 L3 實體（店家、組織……）都用同一套規則。
//
// - 比對鍵（nameKey）：全形 → 半形（NFKC）、英文不分大小寫、去掉空白與間隔號、簡繁摺成同一種字形。
//   簡繁往簡體的方向摺：一個簡體字對好幾個繁體字（发 → 發／髮、范 → 範／范）時，往繁體轉會轉錯，
//   往簡體摺，繁體與簡體的寫法一定落在同一個鍵上。比對鍵只用來比對，不拿來顯示。
// - 顯示的名字照正文的寫法（spellingIn）：萃取寫了簡體、正文是繁體時，取正文裡的那個寫法。
// - 只用 opencc 的「繁 → 簡」字典（engine 自己的相依套件，不依賴 ui）。

import { Converter } from 'opencc-js/t2cn'

let t2s: ((s: string) => string) | null = null
const chars = new Map<string, string>()
const keys = new Map<string, string>()
/** 快取的上限：超過就清掉重來（名字與字的種類有限，平常不會到） */
const MEMO_MAX = 20000

/** 一個字的比對形：一個字對一個字（長度不變），NFKC 會變長的字保留原樣 */
function foldChar(c: string): string {
  let r = chars.get(c)
  if (r !== undefined) return r
  const n = c.normalize('NFKC').toLowerCase()
  if (n.length !== c.length) r = c.toLowerCase()
  else {
    t2s ??= Converter({ from: 'tw', to: 'cn' })
    const s = t2s(n)
    r = s.length === n.length ? s : n
  }
  if (chars.size > MEMO_MAX) chars.clear()
  chars.set(c, r)
  return r
}

/** 比對用的文字：逐字摺疊（全形、大小寫、簡繁），長度和原文相同 */
export function foldText(text: string): string {
  let out = ''
  for (const c of text) out += foldChar(c)
  return out
}

/** 看不見的字元：零寬空白、零寬不連字、零寬連字、字詞連接號、BOM（BND-7：模型輸出或貼上的文字偶爾夾著，`\s` 不含前四個） */
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]/g

/** 名字裡不算數的字元：空白、間隔號、引號、書名號、看不見的字元 */
const SEPARATORS = /[\s·‧・•∙.'"`“”‘’「」『』《》〈〉\u200B-\u200D\u2060\uFEFF]/g

/** 名字的比對鍵：同一個鍵就是同一個名字（周以寧 = 周以宁 = 「周 以寧」）。空字串表示沒有名字 */
export function nameKey(name: string): string {
  let k = keys.get(name)
  if (k !== undefined) return k
  k = foldText(name).replace(SEPARATORS, '')
  if (keys.size > MEMO_MAX) keys.clear()
  keys.set(name, k)
  return k
}

/** 兩個名字是不是同一個 */
export function sameName(a: string, b: string): boolean {
  const ka = nameKey(a)
  return !!ka && ka === nameKey(b)
}

/** 整理名字（給人看的寫法）：全形空白換半形、連續空白合成一個、去掉前後空白與引號，超過上限就截斷 */
export function cleanName(v: unknown, max: number): string {
  const s = typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : ''
  const t = s
    .replace(INVISIBLE, '')
    .replace(/[　\s]+/g, ' ')
    .replace(/^[\s"'「『“‘]+|[\s"'」』”’]+$/g, '')
    .trim()
  return [...t].length > max ? [...t].slice(0, max).join('').trim() : t
}

/**
 * 名字在一段文字裡的寫法（例：萃取寫「苏曼」、正文寫「蘇曼」→「蘇曼」；寫「ｋｅｎ」、正文寫「Ken」→「Ken」）。
 * 找不到時回傳 undefined。
 */
export function spellingIn(text: string, name: string): string | undefined {
  const n = name.trim()
  if (!n || !text) return undefined
  const ft = foldText(text)
  const fn = foldText(n)
  // 逐字摺疊時長度不變，位置可以直接對回原文（有字被 NFKC 展開時長度會不同，就不對）
  if (ft.length !== text.length || fn.length !== n.length) return undefined
  const i = ft.indexOf(fn)
  return i < 0 ? undefined : text.slice(i, i + n.length)
}

/** 一段文字裡有沒有提到這個名字（比對摺疊後的文字；名字至少兩個字才算，避免單字誤中） */
export function mentions(foldedText: string, name: string): boolean {
  const fn = foldText(name.trim())
  return [...fn].length >= 2 && foldedText.includes(fn)
}

/**
 * 一段文字裡有沒有這個字詞（全形、大小寫、簡繁不分；空的不算）。英數字開頭或結尾的詞要是完整的一個詞：
 * 「X」不會在「XL」「max」裡認到，「X上」「用X」認得到。中文照字面找
 */
export function hasWord(text: string, word: string): boolean {
  const w = foldText(word.trim())
  if (!w) return false
  const t = foldText(text)
  const latin = (c: string | undefined) => c !== undefined && /[a-z0-9]/i.test(c)
  for (let i = t.indexOf(w); i >= 0; i = t.indexOf(w, i + 1)) {
    if (!(latin(w[0]) && latin(t[i - 1])) && !(latin(w.at(-1)) && latin(t[i + w.length]))) return true
  }
  return false
}

/**
 * 寫法像程式用的 id（英數字，以底線連接，例：loc_n99、fsic_1f）：萃取寫了名單上沒有的這種字串時，
 * 看成寫錯的 id，不當成新地點的名稱（BND-5；正文裡的地名不會這樣寫）
 */
export function looksLikeId(text: string): boolean {
  return /^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+$/.test(text.trim())
}
