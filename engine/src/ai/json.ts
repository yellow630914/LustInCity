// 從模型輸出中取出 JSON：容忍 ```json 圍欄、前後多餘文字與尾端逗號。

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
