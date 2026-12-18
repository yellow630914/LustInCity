// 給人看的文字的小工具（拒絕理由、警告）。

/** 拒絕理由裡回顯 AI 寫的原文時，最多幾個字（BND-6：被回顯的欄位本身有上限，回顯時也要截短） */
export const ECHO_MAX = 20

/** 一行拒絕理由的上限（保險：個別的回顯已經截短，這裡只擋漏網的超長理由） */
export const REASON_MAX = 160

/** 截短：超過 max 個字時截斷並加「…」（以字元計，不會切壞代理對） */
export function clipText(t: string, max: number): string {
  const chars = [...t]
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : t
}

/** AI 寫的原文回顯在給人看的句子裡：整理空白、截短（例：「看不懂時刻「……」」） */
export function echo(v: unknown, max = ECHO_MAX): string {
  const s = typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : v === null || v === undefined ? '' : JSON.stringify(v) ?? ''
  return clipText(s.replace(/\s+/g, ' ').trim(), max)
}

/**
 * 名稱後面直接接中文時，以英數字結尾的名稱補一個空格（M4 白箱：「四季國際中心 23F來到…」「霓虹唱享 KTV現在沒開」讀起來黏在一起）。
 * 只看結尾；其他名稱原樣回傳。用法：`${spaceAfter(name)}來到…`
 */
export function spaceAfter(name: string): string {
  return /[A-Za-z0-9]$/.test(name) ? `${name} ` : name
}
