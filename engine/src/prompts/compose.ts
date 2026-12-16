// 組裝一個任務的 prompt。
// 快取友善的順序（參考 ElondiaRPG）：system 只放同一局中穩定的內容（任務說明、規則、文風、世界概述、常駐世界書、
// system_end 區塊）；每輪變動的內容（狀態、判定摘要、觸發的世界書、記憶、最近正文、本輪輸入）一律放在 user。
// composePrompt 不呼叫 AI，可以直接拿來做「提示詞預覽」。

import { packContext, type PackResult, type PackUnit, DEFAULT_SHARES } from './packer'
import { renderTemplate, type Vars } from './template'
import type { BlockPosition, PromptSet, TaskId } from './types'

export interface PromptSection {
  id: string
  title: string
  text: string
}

export interface ComposeInput {
  task: TaskId
  set: PromptSet
  /** 巨集變數（player、city、world……）；提示詞組的 vars 會疊在上面 */
  vars: Vars
  /** setting 類：世界概述、常駐世界書（穩定） */
  setting: PromptSection[]
  /** state 類：狀態摘要、判定摘要、在場 NPC（每輪變動，保護類） */
  state: PromptSection[]
  /** memory 類：觸發的世界書、檢索到的回合紀要；已依分數排序 */
  memory: PackUnit[]
  /** recent 類：最近正文；由新到舊 */
  recent: PackUnit[]
  /** 本輪的任務輸入（玩家輸入、要萃取的正文……） */
  input: PromptSection[]
  /** 可用的 context 預算（token） */
  budget: number
}

export interface ComposedPrompt {
  system: string
  user: string
  pack: PackResult
}

const heading = (title: string, text: string) => `【${title}】\n${text.trim()}`

export function composePrompt(c: ComposeInput): ComposedPrompt {
  const { set, task } = c
  const tp = set.tasks[task]
  const vars: Vars = {
    language: set.language,
    perspective: set.perspective,
    minLength: set.narrationLength.min,
    maxLength: set.narrationLength.max,
    ...c.vars,
    ...set.vars,
  }
  const r = (t: string) => renderTemplate(t, vars)
  const blocks = (pos: BlockPosition) =>
    set.blocks.filter((b) => b.on && b.position === pos && b.tasks.includes(task) && b.text.trim()).map((b) => r(b.text))

  // ---- system（directive + setting）----
  const sys: string[] = [r(tp.preamble)]
  const rules = tp.rules.filter((x) => x.on && x.text.trim())
  if (rules.length) sys.push(heading('規則', rules.map((x, i) => `${i + 1}. ${r(x.text)}`).join('\n')))
  const styles = set.styles.filter((s) => s.on && s.tasks.includes(task) && s.text.trim())
  if (styles.length) sys.push(heading('文風', styles.map((s) => r(s.text)).join('\n\n')))
  for (const s of c.setting) if (s.text.trim()) sys.push(heading(s.title, r(s.text)))
  sys.push(...blocks('system_end'))
  const system = sys.join('\n\n')

  // ---- user：保護類先算，累積類交給 packer ----
  const head = blocks('user_start')
  const state = c.state.filter((s) => s.text.trim()).map((s) => heading(s.title, s.text))
  const input = c.input.filter((s) => s.text.trim()).map((s) => heading(s.title, s.text))
  const tail = [...blocks('user_end'), r(tp.outputSpec)]
  const pack = packContext([system, ...head, ...state, ...input, ...tail], c.memory, c.recent, {
    budget: c.budget,
    shares: DEFAULT_SHARES,
  })

  const user: string[] = [...head]
  if (pack.memory.length) user.push(heading('相關記憶與知識', pack.memory.map((u) => u.text).join('\n\n')))
  if (pack.recent.length) user.push(heading('最近的正文', pack.recent.map((u) => u.text).join('\n\n---\n\n')))
  user.push(...state, ...input, ...tail)
  return { system, user: user.filter((s) => s.trim()).join('\n\n'), pack }
}
