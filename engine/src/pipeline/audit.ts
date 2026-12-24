// 覆盤（ADR 0069）：萃取全部記好之後，在背景請便宜的 AI 對一次正文與這一輪記好的清單，找「正文寫了、清單上沒有」的。
//
// - 只提醒，不寫入：每一件一個 maybe_missed 事件（正文的原句、漏了什麼、建議的指令），本輪變化列成「可能沒記到」；
//   玩家按了補記才照那個指令記（recordAgain，和「看起來相同，沒有再記」同一條路：可以撤銷、重播不呼叫 AI）。
// - 不擋下一輪：在一輪之外跑，下一輪開始時還沒看完的停下、丟掉（inJob、settleCrowds）。失敗、看不懂都不顯示。
// - 屬於這一版正文：重生成、再記一次、回到這一輪之前都會跟著退掉，之後由介面再跑一次。
// - 程式只做結構檢查：原句真的在正文裡、指令是萃取能用的、不是已經記過的（和萃取同一套比對，kernel.recordedBefore）。
// - 設定 AiConfig.extractionAudit 打開才跑；走萃取的模型。輸入只有正文、玩家的話、清單、指令的簡表，沒有狀態、記憶與說明。

import { errorBrief, errorDetail } from '../ai/errors'
import { parseJsonLoose, withWords } from '../ai/json'
import { markSpokenNumbers, unmarkSpokenNumbers } from '../core/spoken-numbers'
import { clipText } from '../core/text'
import { composePrompt, type ComposedPrompt } from '../prompts/compose'
import { turnChanges } from './changes'
import { recordedLines, standingLines } from './context'
import { aborted, inJob, inTurn, type CrowdResult } from './crowd'
import { emit, moduleCtx, promptVars, type Session } from './session'

/** 一輪最多提醒幾件：多的多半是雞毛蒜皮 */
export const AUDIT_MAX = 5
/** 「漏了什麼」與原句最多存幾個字（結構上的上限，要多短寫在說明裡） */
export const AUDIT_TEXT_MAX = 60
export const AUDIT_QUOTE_MAX = 200

/** 一件可能沒記到的（maybe_missed 的 payload） */
export interface MissedItem {
  /** 漏了什麼 */
  text: string
  /** 正文的原句 */
  quote: string
  /** 建議的指令；看不懂、萃取不能用的沒有，只提醒 */
  command?: { type: string; params: Record<string, unknown> }
}

const AUDIT_ROLE = '你替文字遊戲檢查紀錄有沒有漏。正文寫出來的就是發生了的事；遊戲已經照正文記過一次，你只找正文寫了、清單上沒有的。'

const AUDIT_SPEC = [
  '要回報的，三點都符合：',
  '- 正文寫它這一輪已經發生或說定了：錢付了、收了，東西到手、用掉、送出去，答應了什麼、說好了什麼，身體留下改變，有名字的人第一次出現。',
  '- 「這一輪記好的」和「之前就記好、還算數的」都沒有同一件。換個說法、口語的數字、兩筆合成一筆的，都算同一件。',
  '- 「可以補的指令」裡有合用的。',
  '不回報：只是提議、還在談、打算之後做的；回頭提到以前的事；心情、精力、關係的小變化；當下的動作與場景；「看過、沒有記的」裡面的。',
  '多半什麼都沒有漏，寫 {"missed": []}；不確定的不寫。',
  `{"missed": [{"quote": "正文的原句，照抄一句", "what": "漏了什麼（20 字以內）", "command": {"type": "指令", "params": {…}}}]}，最多 ${AUDIT_MAX} 件，重要的在前。`,
].join('\n')

const NONE: CrowdResult = { items: [], source: 'none' }
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const textOf = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
/** 比對原句用：只留字與數字（AI 抄的標點、空白、引號常常不一樣） */
const bare = (t: string) => t.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '')

/** 這一輪記好的、看過沒有記的（玩家撤銷掉的也算：不用再提醒） */
function lists(s: Session): { did: string[]; refused: string[] } {
  // 平常不列給玩家的（moot）也要給 AI 看，才不會被當成漏掉的
  const lines = turnChanges(s, s.state.turn, { all: true })
  const rec = s.state.records.at(-1)
  const did = [...(rec?.turn === s.state.turn ? rec.facts : []), ...lines.filter((l) => !l.undone && (l.kind === 'change' || l.kind === 'pending')).map((l) => l.text)]
  return { did: [...new Set(did)], refused: lines.filter((l) => l.undone || l.kind === 'rejected' || l.kind === 'decision').map((l) => l.text) }
}

/** 覆盤的 prompt：角色說明與規則在 system；要回報的、可以補的指令（同一局幾乎不變）在前，清單與正文在後 */
export function auditPrompt(s: Session, body: string, input: string): ComposedPrompt {
  const { did, refused } = lists(s)
  const reg = moduleCtx(s).entities
  const known = reg.kinds().flatMap((k) => reg.mentionedIn(k.kind, body).map((e) => `- ${e.id}：${e.name}`))
  const section = (id: string, title: string, lines: string[]) => (lines.length ? [{ id, title, text: lines.join('\n') }] : [])
  return composePrompt({
    task: 'extraction',
    set: s.prompts,
    vars: promptVars(s),
    role: AUDIT_ROLE,
    commandsOnly: true,
    setting: [],
    lead: [
      { id: 'audit', title: '要記錄：可能漏掉的', text: AUDIT_SPEC },
      { id: 'commands', title: '可以補的指令', text: s.kernel.describe('extraction', { scene: s.state.scene, brief: true }) },
    ],
    state: [],
    memory: [],
    recent: [],
    input: [
      ...section('did', '這一輪記好的', did.length ? recordedLines(s, did) : ['（沒有）']),
      ...section('standing', '之前就記好、還算數的', standingLines(s).slice(1)),
      ...section('refused', '看過、沒有記的', refused.map((t) => `- ${t}`)),
      ...section('known', '已知名單（正文提到的）', known),
      { id: 'player', title: '玩家這一輪的輸入', text: input || '（沒有輸入）' },
      { id: 'body', title: '本輪正文', text: markSpokenNumbers(body) },
    ],
    budget: s.ai.config.contextBudget,
  })
}

/** AI 回報的 → 留下原句對得上、指令沒有記過的。dropped：丟掉幾件（量測用） */
function parse(s: Session, body: string, text: string): { items: MissedItem[]; dropped: number } | null {
  const raw = parseJsonLoose<Record<string, unknown>>(unmarkSpokenNumbers(text))
  if (!isObj(raw)) return null
  const list = Array.isArray(raw.missed) ? raw.missed : []
  const ctx = moduleCtx(s)
  const whole = bare(body)
  const items: MissedItem[] = []
  for (const x of list) {
    if (!isObj(x)) continue
    const quote = textOf(x.quote)
    const what = textOf(x.what)
    // 抄不出原句的是自己想的
    if (!what || bare(quote).length < 2 || !whole.includes(bare(quote))) continue
    const c = isObj(x.command) && typeof x.command.type === 'string' ? { type: x.command.type, params: isObj(x.command.params) ? x.command.params : {} } : null
    const known = c && s.kernel.listedFor('extraction', c.type, s.state.scene)
    // 萃取送過、判定做過的同一件：和萃取用同一套比對
    if (known && s.kernel.recordedBefore(ctx, c)) continue
    if (items.length < AUDIT_MAX) items.push({ text: clipText(what, AUDIT_TEXT_MAX), quote: clipText(quote, AUDIT_QUOTE_MAX), ...(known ? { command: c } : {}) })
  }
  return { items, dropped: list.length - items.length }
}

export interface AuditResult extends Omit<CrowdResult, 'items'> {
  items: MissedItem[]
  /** 結構檢查丟掉的件數（量測用） */
  dropped: number
}

/**
 * 覆盤最新一輪。介面在一輪（含重生成、再記一次）結束之後呼叫，不用等它。
 * 沒有打開、一輪進行中、這一輪沒有正文或沒有萃取到、已經覆盤過：什麼都不做。不丟 AI 的錯（reason、errors 給除錯看，不顯示給玩家）
 */
export async function auditTurn(s: Session, cb: { signal?: AbortSignal } = {}): Promise<AuditResult> {
  const turn = s.state.turn
  const entry = s.state.narrative.at(-1)
  const now = s.state.events.filter((e) => e.turn === turn)
  const parsed = now.find((e) => e.type === 'extraction_parsed')
  if (!s.ai.config.extractionAudit || inTurn(s) || !entry || entry.turn !== turn || entry.quiet || !parsed?.payload.narrativeLine || now.some((e) => e.type === 'maybe_missed')) return { ...NONE, items: [], dropped: 0 }
  const { versionId, body } = entry
  const { branchId } = s.state
  let dropped = 0
  const got = await inJob(s, `audit ${branchId} ${versionId}`, cb, async (signal) => {
    const prompt = auditPrompt(s, body, entry.playerInput)
    try {
      const res = await Promise.race([s.ai.chat('extraction', prompt, { signal }), aborted(signal).then(() => null)])
      if (!res || signal.aborted) return { ...NONE, prompt }
      const read = parse(s, body, res.text)
      if (!read) return { ...NONE, prompt, errors: [{ where: '覆盤', detail: withWords('輸出不是 JSON', res.text) }] }
      dropped = read.dropped
      // 看的時候玩家換了版本：不是這一版的
      if (s.state.branchId !== branchId || s.state.narrative.at(-1)?.versionId !== versionId) return { ...NONE, prompt }
      s.kernel.withCause({ source: 'extraction' }, () => read.items.forEach((x) => emit(s, 'maybe_missed', { ...x })))
      return { items: read.items, source: 'ai', prompt }
    } catch (e) {
      return signal.aborted ? { ...NONE, prompt } : { ...NONE, prompt, reason: errorBrief(e), errors: [{ where: '覆盤', detail: errorDetail(e) }] }
    }
  })
  return { ...got, items: got.items as MissedItem[], dropped }
}
