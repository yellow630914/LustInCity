// 意圖解析（01 章 §4 第一步）：玩家輸入 → 指令。
// 玩家自己的話就是確認（ADR 0008）：從玩家的話解析出的重大行動直接執行；話有歧義時指令加上 ask，先問玩家。

import { parseJsonLoose, withWords } from '../ai/json'
import { markSpokenNumbers, unmarkSpokenNumbers } from '../core/spoken-numbers'
import type { Command } from '../core/types'
import type { ComposedPrompt, PromptSection } from '../prompts/compose'
import { buildPrompt } from './context'
import type { Session } from './session'

export interface IntentResult {
  commands: Command[]
  summary: string
  /**
   * 回想線索（02 章 §3.1、ADR 0010）：玩家這一輪提到、或要接續的過去的人、事、約定。正文的記憶檢索用它（判定摘要的 recall）。
   * 舊的使用者提示詞組（沒有規則 I6、輸出格式沒有 recall）不會輸出：空陣列，檢索退化成只用掃描文字
   */
  recall: string[]
  prompt: ComposedPrompt
  raw: string
  warnings: string[]
}

/**
 * 意圖解析帶幾輪最近正文（P-9）：它要的是玩家這句話的上下文（剛剛在做什麼、對方剛說了什麼），不是整段故事；
 * 更早的事由狀態、已知事實與回想線索（交給正文的記憶檢索）處理
 */
export const INTENT_RECENT = 2

/**
 * 回想線索每一個的長度安全網（ADR 0019、0021）：只擋失控的超長輸出。幾個、多長寫在提示詞（意圖解析規則 I6），程式不限個數
 */
export const RECALL_TEXT_MAX = 100

/** AI 寫的「是」：true，或寫成文字的 "true" */
const yes = (v: unknown): boolean => v === true || v === 'true'

/** 回想線索：只取字串、去頭尾空白、丟掉空的與重複的，每個夾到安全網的長度。不是陣列時是空陣列 */
export function parseRecall(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const x of v) {
    if (typeof x !== 'string') continue
    const t = [...x.trim()].slice(0, RECALL_TEXT_MAX).join('').trim()
    if (t && !out.includes(t)) out.push(t)
  }
  return out
}

/**
 * 等玩家回答的事（ADR 0008）：上一輪玩家的話有歧義時問的。玩家這一輪的話在回答它時，意圖解析送 answer；
 * 沒有回答的，這一輪判定完就作廢。answered：玩家這一輪已經在確認卡上回答的請求 id（不再列出 id，只告訴意圖解析不要重複）。
 */
export function pendingSection(s: Session, answered: readonly string[] = []): PromptSection | null {
  const list = s.state.pending.filter((p) => !answered.includes(p.id))
  const done = s.state.pending.filter((p) => answered.includes(p.id))
  if (!list.length && !done.length) return null
  return {
    id: 'pending',
    title: list.length ? '等玩家回答的事' : '玩家已經回答的事',
    text: [
      ...(list.length
        ? [
            ...list.map((p) => `- ${p.id}：${p.title}${p.summary ? `——${p.summary}` : ''}${p.consequences.length ? `（後果：${p.consequences.join('、')}）` : ''}`),
            '玩家這一輪的話在回答上面的事時：明確同意 → {"type":"answer","params":{"requestId":"id","answer":"confirm"}}；明確拒絕 → answer 用 "decline"；',
            '仍然含糊 → 不要回答（需要時重新產生那個行動的指令並加上 "ask": true）；沒有提到 → 不要回答（這件事會作廢）。',
          ]
        : []),
      ...(done.length ? [`玩家這一輪已經在確認卡上回答了：${done.map((p) => p.title).join('、')}。不要再為這些事產生指令或回答。`] : []),
    ].join('\n'),
  }
}

/** 「玩家這一輪已經用介面做的事」的標題（ADR 0030） */
export const STAGED_TITLE = '玩家這一輪已經用介面做的事'

/** 「玩家這一輪已經用介面做的事」的說明：它們會先判定，不要再為這些事產生指令 */
export const STAGED_NOTE = '這些已經排好、會先執行；不要再為這些事產生指令。'

/**
 * 介面指令帶了玩家的話（CommandHandler.input；ADR 0044 §2、INV-73）時接在 STAGED_NOTE 後面的一句（M6-WB-02）：
 * 只說「不要再為這些事產生指令」時，AI 連話裡的約定也不記（按鈕送出的第一則訊息沒有記進行事曆）。
 * 排好的只是那件事本身，話裡提到的其他行動照常產生指令。框架的提示詞，用通用的說法（不寫特定模組的名詞）
 */
export const STAGED_WORDS_NOTE = '「玩家輸入」裡的話是上面某件事帶的內容（主角說出或寫下的話）：排好的只是那件事本身，話裡提到的約定、轉帳等照常產生指令；約好之後才做的事記成約定，不當成現在就做。'

/** 「玩家這一輪已經用介面做的事」的說明的後半：提示裡的狀態是這些事執行之前的樣子 */
const STAGED_STATE_NOTE = '提示裡列的狀態（穿著、物品、地點等）是這些事執行之前的樣子，執行後會照它們改變（例：排好了換裝，就當作已經換好），不要為了配合舊狀態補送指令。'

/**
 * 玩家這一輪已經用介面做的事（面板按鈕排進下一輪的指令、地點按鈕；回答確認卡的不列；ADR 0030）：
 * 它們會先判定，意圖解析不要再為這些事產生指令。沒有時回傳 null。
 * spoken：其中有指令帶了玩家的話（「玩家輸入」裡有它的內容）——多一句 STAGED_WORDS_NOTE（M6-WB-02）
 */
export function stagedSection(labels: readonly string[], spoken = false): PromptSection | null {
  const list = labels.map((x) => x.trim()).filter(Boolean)
  if (!list.length) return null
  return { id: 'staged', title: STAGED_TITLE, text: [...list.map((x) => `- ${x}`), `${STAGED_NOTE}${spoken ? STAGED_WORDS_NOTE : ''}${STAGED_STATE_NOTE}`].join('\n') }
}

/**
 * staged：玩家這一輪已經用介面做的事（介面指令的標籤，不含回答確認卡；ADR 0030）。
 * spoken：其中有指令帶了玩家的話（CommandHandler.input；M6-WB-02）
 */
export function intentPrompt(s: Session, input: string, scanText: string, answered: readonly string[] = [], staged: readonly string[] = [], spoken = false): ComposedPrompt {
  // 可前往、所有地點這類資訊由模組的 prompt 片段提供（tasks 含 intent）
  const extra = [pendingSection(s, answered), stagedSection(staged, spoken)].filter((x): x is PromptSection => !!x)
  return buildPrompt(s, {
    task: 'intent',
    scanText,
    withMemory: false,
    withRecent: true,
    recentMax: INTENT_RECENT,
    // 口語數字標上數字（AI-93）：只有送出的這一份，掃描文字與存檔都用原文
    recentText: markSpokenNumbers,
    // 可用指令只隨場景模式變：放在 user 開頭的快取前段（ADR 0034）
    lead: [{ id: 'commands', title: '可用指令', text: s.kernel.describe('intent', { scene: s.state.scene }) }],
    ...(extra.length ? { extraState: extra } : {}),
    input: [{ id: 'input', title: '玩家輸入', text: markSpokenNumbers(input) }],
  })
}

/**
 * staged：玩家這一輪已經用介面做的事（介面指令的標籤，ADR 0030），列給意圖解析看；它照樣送了同樣的指令時不特別處理（會照常判定）。
 * spoken：staged 裡有指令帶了玩家的話（CommandHandler.input）：「已經排好」的說明多一句，話裡提到的其他行動照常產生指令（M6-WB-02）。
 * answered：玩家這一輪已經在確認卡上回答的請求 id。不列給意圖解析；意圖解析仍然回答它們、或又送了同一種行動時略過（不算拒絕）：
 * 卡上的回答就是玩家的決定，同一件事不再判定第二次（P-6：卡上確認了又被意圖解析送一次 → 「已經簽過了」；
 * 卡上拒絕了卻被意圖解析送一次 → 替玩家簽下）
 */
export async function parseIntent(
  s: Session,
  input: string,
  scanText: string,
  signal?: AbortSignal,
  answered: readonly string[] = [],
  staged: readonly string[] = [],
  spoken = false,
): Promise<IntentResult> {
  const prompt = intentPrompt(s, input, scanText, answered, staged, spoken)
  const res = await s.ai.chat('intent', prompt, { signal })
  const warnings: string[] = []
  // 訊息內容、名稱會照抄玩家的話：標上去的數字不留在指令裡
  const j = parseJsonLoose<{ commands?: unknown; summary?: unknown; recall?: unknown }>(unmarkSpokenNumbers(res.text, input))
  if (!j) warnings.push(withWords('意圖解析的輸出不是 JSON，本輪不執行指令', res.text))
  else if (typeof j !== 'object' || Array.isArray(j) || (j.commands != null && !Array.isArray(j.commands))) warnings.push('意圖解析的指令不是清單，本輪不執行指令')
  const list = Array.isArray(j?.commands) ? j.commands : []
  let bad = 0
  const decided = new Set(s.state.pending.filter((p) => answered.includes(p.id)).map((p) => p.command.type))
  const commands: Command[] = []
  for (const c of list) {
    if (!c || typeof c !== 'object' || typeof (c as { type?: unknown }).type !== 'string') {
      bad++
      continue
    }
    const { type, params, ask } = c as { type: string; params?: unknown; ask?: unknown }
    if (type === 'answer' && answered.includes(String((params as { requestId?: unknown } | undefined)?.requestId))) continue
    if (decided.has(type)) continue
    const def = s.kernel.command(type)
    // AI 有時把 ask 寫進 params（AI-51：46 次裡 11 次），引擎沒看到就替玩家做了。兩個位置都認；它不是指令的參數，拿掉
    const { ask: inside, ...rest } = params && typeof params === 'object' && !Array.isArray(params) ? (params as Record<string, unknown>) : {}
    commands.push({
      // 指令 id 由輪次決定（存讀檔後不會和存在狀態裡的確認請求撞號）
      id: `t${s.state.turn}.i${commands.length + 1}`,
      type,
      params: rest,
      source: 'intent',
      tier: def?.tier ?? 2,
      // 玩家的話有歧義：重大決定先問玩家（ADR 0008）
      ...(yes(ask) || yes(inside) ? { ask: true } : {}),
    })
  }
  if (bad) warnings.push(`意圖解析的指令有 ${bad} 筆格式不對，沒有執行`)
  return { commands, summary: typeof j?.summary === 'string' ? j.summary : '', recall: parseRecall(j?.recall), prompt, raw: res.text, warnings }
}
