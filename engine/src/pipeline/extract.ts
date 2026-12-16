// 萃取（01 章 §4 第五步）：從正文取出 narrativeLine、人物、事實、NPC 筆記與新角色。
// 新角色一律經過年齡驗證；不合格的角色不建立（16 章 §1）。

import { parseJsonLoose } from '../ai/json'
import { checkAge } from '../core/validate'
import type { CharacterTag, Command, NarrativeBrief } from '../core/types'
import type { ComposedPrompt } from '../prompts/compose'
import { buildPrompt, renderBrief } from './context'
import type { Session } from './session'

export interface NewNpc {
  name: string
  age: number
  description: string
}

export interface Extraction {
  narrativeLine: string
  characters: { name: string; role: CharacterTag['role'] }[]
  facts: string[]
  npcNotes: { name: string; note: string }[]
  newNpcs: NewNpc[]
  /** 萃取器提出的指令（L2 / L3，01 章 §3.3）：交給指令匯流排驗證後才寫入 */
  commands: Command[]
  warnings: string[]
  prompt: ComposedPrompt
  raw: string
}

let cmdSeq = 0
const ROLES: CharacterTag['role'][] = ['present', 'mentioned', 'remote']
const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n) : t)
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

export function extractionPrompt(s: Session, brief: NarrativeBrief, body: string): ComposedPrompt {
  const known = Object.values(s.state.npcs)
    .map((n) => n.name)
    .join('、')
  const input = [
    { id: 'brief', title: '判定摘要', text: renderBrief(s, brief) },
    { id: 'known', title: '已知角色', text: known || '（無）' },
  ]
  // 模組的萃取提示與可用指令（01 章 §6 ExtractionHint）：只有載入了相關模組才出現
  const hints = s.kernel.extractionHints()
  if (hints.length) input.push({ id: 'hints', title: '也要注意', text: hints.map((h) => `- ${h.text}`).join('\n') })
  const cmds = s.kernel.describe('extraction')
  if (cmds) {
    input.push({
      id: 'commands',
      title: '可記錄的變化',
      text: `${cmds}\n\n正文中確實發生了上面這些變化時，在 JSON 加上 "commands": [{"type": "指令", "params": {…}}]；沒有就省略。`,
    })
  }
  input.push({ id: 'body', title: '本輪正文', text: body })
  return buildPrompt(s, { task: 'extraction', scanText: body, withMemory: false, withRecent: false, input })
}

export async function extract(s: Session, brief: NarrativeBrief, body: string, signal?: AbortSignal): Promise<Extraction> {
  const prompt = extractionPrompt(s, brief, body)
  const res = await s.ai.chat('extraction', prompt, { signal })
  const warnings: string[] = []
  const j = parseJsonLoose<Record<string, unknown>>(res.text)
  if (!j) warnings.push('萃取的輸出不是 JSON，本輪紀要只含引擎事實')
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [])

  const newNpcs: NewNpc[] = []
  for (const n of arr(j?.newNpcs)) {
    const name = str(n.name)
    if (!name) continue
    const age = typeof n.age === 'string' ? Number(n.age) : n.age
    const check = checkAge(age)
    if (!check.ok) {
      warnings.push(`新角色「${name}」未建立：${check.reason}`)
      continue
    }
    newNpcs.push({ name, age: age as number, description: str(n.description) })
  }
  return {
    narrativeLine: clip(str(j?.narrativeLine), 60),
    characters: arr(j?.characters)
      .map((c) => ({ name: str(c.name), role: ROLES.includes(c.role as CharacterTag['role']) ? (c.role as CharacterTag['role']) : 'mentioned' }))
      .filter((c) => c.name),
    facts: (Array.isArray(j?.facts) ? j!.facts : []).map(str).filter(Boolean).map((f) => clip(f, 40)),
    npcNotes: arr(j?.npcNotes)
      .map((x) => ({ name: str(x.name), note: clip(str(x.note), 40) }))
      .filter((x) => x.name && x.note),
    newNpcs,
    commands: arr(j?.commands)
      .filter((c) => typeof c.type === 'string' && c.type)
      .map((c) => ({
        id: `xcmd${++cmdSeq}`,
        type: String(c.type),
        params: c.params && typeof c.params === 'object' ? (c.params as Record<string, unknown>) : {},
        source: 'extraction' as const,
        tier: s.kernel.command(String(c.type))?.tier ?? 2,
      })),
    warnings,
    prompt,
    raw: res.text,
  }
}
