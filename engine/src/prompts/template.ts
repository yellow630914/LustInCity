// {{變數}} 巨集。未知的變數保留原樣，方便玩家在預覽中看出拼錯的名稱。

export type Vars = Record<string, string | number | undefined>

export function renderTemplate(text: string, vars: Vars): string {
  return text.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (whole, name: string) => {
    const v = vars[name]
    return v === undefined ? whole : String(v)
  })
}
