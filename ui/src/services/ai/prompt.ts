// 送給 AI 的提示詞（和 ElondiaRPG 的 narrator/prompt.ts 同形）：system 放穩定的內容，user 放這一輪的內容。

export interface PromptSection {
  title: string
  text: string
}

export interface Prompt {
  system: string
  user: string
  sections?: PromptSection[]
}
