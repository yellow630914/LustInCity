// 從模型輸出中取出 JSON：容忍 ```json 圍欄、前後多餘文字與尾端逗號。

/**
 * 該回 JSON 的地方，模型只說了一段話（多半是在文字裡拒絕）時的警告：把那段話原封不動接在 note 後面給玩家看。
 * 有大括號的（寫壞的 JSON）與空白的不接
 */
export function withWords(note: string, text: string): string {
  const words = text.includes('{') ? '' : text.trim()
  return words ? `${note}：${words}` : note
}

export function parseJsonLoose<T = unknown>(text: string): T | null {
  const candidates: string[] = []
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence?.[1]) candidates.push(fence[1])
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1))
  candidates.push(text)
  for (const c of candidates) {
    for (const s of [c, c.replace(/,\s*([}\]])/g, '$1')]) {
      try {
        return JSON.parse(s) as T
      } catch {
        // 試下一個
      }
    }
  }
  return null
}
