// core.facts：已確認的事實（通用事實；01 章 §4、02 章）。prompt 會列出「已確定的事實」，避免正文與事實矛盾。
//
// - 完整的紀錄在模組狀態（FactsState.items：id、記下的輪次與時間、已經不成立的）；GameState.facts 是現在成立的事實的文字
//   （依產生的順序），狀態區與介面讀它。兩邊只由這裡的 reducer 一起改（sync），重播一致。
// - 事實的 id（S-7、ADR 0027）：g + 寫入它的 fact_added 的事件序號；事實整理合併產生的是 g + 序號 + _第幾條；
//   舊存檔讀進來時從事件日誌推回同樣的 id，推不出來的是 go1、go2…。所有分支唯一、重播一致，撤銷別的事實也不會變。
// - 事實整理（ADR 0027）：一輪的最後（pipeline/maintain.ts）請 AI 看已知事實，回報哪些已經不成立、哪些說的是同一件事要合併。
//   結果是 facts_tidied 事件（AI 的輸出在 payload，重播不呼叫 AI）：過期的、被合併的標 supersededBy（不刪），
//   不進狀態區、不進檢索。合併後的事實的輪次與時間取被合併的事實裡最晚的那一條（P-5）。
// - 狀態區只放最後 STATE_FACTS 條；更早的事實由記憶檢索提供（記憶掛點 facts，ADR 0010）。
// - 玩家可以直接改（ADR 0046）：edit_fact（補一條、改寫一條）、delete_fact，都是立刻生效的指令，事件標 manual、每個分支都有。
//   改過的事實和 AI 記的一樣進狀態區、檢索與整理；改了什麼另外告訴 AI（pipeline/corrections.ts）。

import type { Command, GameEvent, GameModule, GameState, GameTime, MemoryItem, ModuleContext, ValidationResult } from '../../kernel'
import { earlier } from '../../kernel'

export const FACTS_ID = 'core.facts'

/** 狀態區（「已知事實」）帶進 prompt 的事實條數：更早的事實是記憶的候選（ADR 0010） */
export const STATE_FACTS = 20
/**
 * 一條通用事實的長度安全網（字）：只擋失控的超長輸出（事實整理合併後的文字；萃取的事實在解析時已經用同樣的長度截過）。
 * 「40 字內」寫在提示詞（E3、事實整理的「要寫的」；ADR 0019、0021、0027）
 */
export const FACT_TEXT_MAX = 200

/** 一條通用事實（02 章、ADR 0027）。只經由 core.facts 的事件改變（fact_added、fact_removed、facts_tidied；玩家手動改的 fact_edited、fact_deleted） */
export interface FactRecord {
  /** g + 寫入它的事件序號（合併產生的是 g + 序號 + _第幾條）；舊存檔推不出來的是 go1、go2… */
  id: string
  text: string
  /** 記下的輪次（合併產生的：被合併的事實裡最晚的；舊存檔推不出來的是 0） */
  turn: number
  /** 記下的遊戲時間（合併產生的：被合併的事實裡最晚的）；舊存檔推不出來的沒有 */
  time?: GameTime
  /** 已經不成立：被合併進哪一條（事實 id），或在哪一次整理判定過期（那一次整理的事件 id，同時有 expired） */
  supersededBy?: string
  /** 事實整理判定過期（已經不成立；不是被合併） */
  expired?: true
  /** 合併產生的：合併了哪些事實 */
  mergedFrom?: string[]
}

export interface FactsState {
  /** 全部的事實（含已經不成立的），依產生的順序（合併產生的放在被合併的最後一條後面） */
  items: FactRecord[]
  /** 上一次事實整理的輪次（整理看的是這一輪以前的事實）；沒有整理過時沒有 */
  lastTidy?: number
}

const textOf = (p: Record<string, unknown>) => String(p.text ?? '').trim()
/** 以字元計的截斷（不切壞代理對） */
const cut = (t: string, n: number) => ([...t].length > n ? [...t].slice(0, n).join('') : t)

/** 現在成立的事實（沒有 supersededBy 的），依產生的順序 */
export function activeFactRecords(st: Pick<FactsState, 'items'> | undefined): FactRecord[] {
  return (st?.items ?? []).filter((f) => !f.supersededBy)
}

/** 狀態裡的事實紀錄（給管線與介面）：沒有模組狀態的舊狀態，從事件日誌推回（不改狀態） */
export function factsStateOf(state: Pick<GameState, 'facts' | 'events' | 'modules'>): FactsState {
  return (state.modules?.[FACTS_ID] as FactsState | undefined) ?? deriveFactsState(state)
}

/** reducer 用：模組狀態沒有時（沒有經過 ensureState 的狀態）照這個事件之前的事件日誌補上 */
function slice(state: GameState, e: GameEvent): FactsState {
  return ((state.modules[FACTS_ID] as FactsState | undefined) ??= deriveFactsState(state, e.seq))
}

/** GameState.facts ＝ 現在成立的事實的文字（依產生的順序） */
function sync(state: GameState, st: FactsState): void {
  state.facts = activeFactRecords(st).map((f) => f.text)
}

function addFact(state: GameState, e: GameEvent): void {
  const st = slice(state, e)
  const text = textOf(e.payload)
  if (!text || activeFactRecords(st).some((f) => f.text === text)) return
  st.items.push({ id: `g${e.seq}`, text, turn: e.turn, time: e.at })
  sync(state, st)
}

/** { text, factId? }：移除那一條（撤銷 fact_added；撤銷＝沒有發生，所以整條拿掉）。M2 之前的事件只有 text：照文字找現在成立的那一條 */
function removeFact(state: GameState, e: GameEvent): void {
  const st = slice(state, e)
  const text = textOf(e.payload)
  const byId = typeof e.payload.factId === 'string' ? st.items.find((f) => f.id === e.payload.factId) : undefined
  const target = byId ?? activeFactRecords(st).find((f) => f.text === text)
  if (target) st.items = st.items.filter((f) => f !== target)
  // 舊的寫法：照文字移除（模組狀態和 GameState.facts 對不上時也一致）
  else st.items = st.items.filter((f) => f.supersededBy || f.text !== text)
  sync(state, st)
}

/** facts_tidied 的一筆合併：{ from: 事實 id[], text } */
interface TidyMerge {
  from?: unknown
  text?: unknown
}

/**
 * 事實整理：{ expired: 事實 id[], merged: { from: 事實 id[], text }[] }。AI 的輸出（解析過、只留得到的 id）在 payload，重播不呼叫 AI。
 * - merged 依序處理：from 裡現在成立的事實標 supersededBy＝新事實（id g<序號>_<第幾條>，1 起），新事實放在它們最後一條的後面，
 *   輪次與時間取它們最晚的（P-5）。已經有同樣文字的其他有效事實時不另外記一條，併進那一條。
 * - expired：現在成立的標 supersededBy＝這個事件的 id、expired。
 * - lastTidy＝這一輪。
 */
function tidyFacts(state: GameState, e: GameEvent): void {
  const st = slice(state, e)
  const live = (id: unknown) => st.items.find((f) => f.id === String(id) && !f.supersededBy)
  const merged = Array.isArray(e.payload.merged) ? (e.payload.merged as TidyMerge[]) : []
  merged.forEach((m, i) => {
    const from = [...new Set(Array.isArray(m?.from) ? m.from : [])].map(live).filter((f): f is FactRecord => !!f)
    const text = cut(String(m?.text ?? '').trim(), FACT_TEXT_MAX)
    if (!from.length || !text) return
    const twin = activeFactRecords(st).find((f) => f.text === text && !from.includes(f))
    const id = twin?.id ?? `g${e.seq}_${i + 1}`
    if (!twin) {
      const times = from.map((f) => f.time).filter((t): t is GameTime => t !== undefined)
      const made: FactRecord = {
        id,
        text,
        turn: Math.max(...from.map((f) => f.turn)),
        ...(times.length ? { time: Math.max(...times) } : {}),
        mergedFrom: from.map((f) => f.id),
      }
      st.items.splice(Math.max(...from.map((f) => st.items.indexOf(f))) + 1, 0, made)
    }
    for (const f of from) f.supersededBy = id
  })
  for (const id of Array.isArray(e.payload.expired) ? e.payload.expired : []) {
    const f = live(id)
    if (!f) continue
    f.supersededBy = e.id
    f.expired = true
  }
  st.lastTidy = e.turn
  sync(state, st)
}

// ---- 玩家直接改（ADR 0046） ----

/** 手動修改的對象：先用 id，再用文字（別的版本裡同一句話是另一條、另一個 id）；只看現在成立的 */
const findLive = (st: FactsState, id: unknown, text: unknown) => {
  const live = activeFactRecords(st)
  return live.find((f) => f.id === id) ?? (typeof text === 'string' && text ? live.find((f) => f.text === text) : undefined)
}

/**
 * fact_edited：{ fact: FactRecord, before? }。fact 是改完的整條，before 是改之前的文字（自己補的一條沒有）。
 * 對象在 → 只換文字；不在（那個版本沒有這一條，或已經被整理掉）→ 用 fact 補上。改完和另一條一樣時併成一條
 */
function editFact(state: GameState, e: GameEvent): void {
  const st = slice(state, e)
  const made = e.payload.fact as FactRecord
  const text = textOf(made as unknown as Record<string, unknown>)
  if (!text) return
  const target = findLive(st, made.id, e.payload.before)
  const twin = activeFactRecords(st).find((f) => f !== target && f.text === text)
  if (twin) st.items = st.items.filter((f) => f !== target)
  else if (target) target.text = text
  else
    st.items.push({
      id: st.items.some((f) => f.id === made.id) ? `g${e.seq}` : made.id,
      text,
      turn: earlier(made.turn, state.turn),
      ...(made.time !== undefined ? { time: earlier(made.time, state.time) } : {}),
    })
  sync(state, st)
}

/** fact_deleted：{ factId, text }。對象不在就什麼都不做；被它取代過的舊事實不恢復（玩家刪掉的就是這一條） */
function deleteFact(state: GameState, e: GameEvent): void {
  const st = slice(state, e)
  const target = findLive(st, e.payload.factId, e.payload.text)
  if (!target) return
  st.items = st.items.filter((f) => f !== target)
  sync(state, st)
}

const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })
const paramText = (v: unknown) => cut(typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '', FACT_TEXT_MAX)

function checkEdit(ctx: ModuleContext, cmd: Command): ValidationResult {
  const st = factsStateOf(ctx.state)
  const text = paramText(cmd.params.text)
  if (!text) return reject('要寫內容')
  const id = cmd.params.factId
  const cur = id === undefined ? undefined : activeFactRecords(st).find((f) => f.id === id)
  if (id !== undefined && !cur) return reject('這一條已經不在了')
  if (cur?.text === text) return reject('沒有要改的')
  if (activeFactRecords(st).some((f) => f.text === text)) return reject('已經有一樣的一條')
  return { ok: true }
}

const REDUCERS: Record<string, (state: GameState, e: GameEvent) => void> = {
  fact_added: addFact,
  fact_removed: removeFact,
  facts_tidied: tidyFacts,
  fact_edited: editFact,
  fact_deleted: deleteFact,
}

/**
 * 從事件日誌推回事實的紀錄（舊存檔讀進來時：M2 收尾之前的存檔沒有 core.facts 的模組狀態）：用同樣的 reducer 在空白的狀態上
 * 重播事實的事件（序號小於 beforeSeq 的），得到和「從開局重播」一樣的 id；推出來的和 GameState.facts 對不上時以 GameState.facts 為準
 * （事件推不出來的補成 go1、go2…，輪次 0、沒有時間；推出來但不在 GameState.facts 的拿掉），順序照 GameState.facts。確定的
 */
export function deriveFactsState(state: Pick<GameState, 'facts' | 'events'>, beforeSeq = Infinity): FactsState {
  const scratch = { facts: [] as string[], modules: { [FACTS_ID]: { items: [] } as FactsState } } as unknown as GameState
  for (const e of state.events ?? []) if (e.seq < beforeSeq && REDUCERS[e.type]) REDUCERS[e.type]!(scratch, e)
  const st = scratch.modules[FACTS_ID] as FactsState
  const want = [...new Set((state.facts ?? []).map((t) => String(t).trim()).filter(Boolean))]
  const live = new Map(activeFactRecords(st).map((f) => [f.text, f]))
  let n = 0
  const ordered = want.map((text): FactRecord => live.get(text) ?? { id: `go${++n}`, text, turn: 0 })
  return { ...st, items: [...st.items.filter((f) => f.supersededBy), ...ordered] }
}

/** 事實整理的結果給人看的一句（本輪變化）；沒有改到任何事實時沒有 */
function tidySummary(e: GameEvent): string | null {
  const expired = Array.isArray(e.payload.expired) ? e.payload.expired.length : 0
  const merged = Array.isArray(e.payload.merged) ? (e.payload.merged as TidyMerge[]) : []
  const from = merged.reduce((n, m) => n + (Array.isArray(m?.from) ? m.from.length : 0), 0)
  const parts = [...(expired ? [`${expired} 條已經不成立`] : []), ...(merged.length ? [`${from} 條合併成 ${merged.length} 條`] : [])]
  return parts.length ? `整理已知事實：${parts.join('、')}` : null
}

export const factsModule: GameModule<FactsState> = {
  id: FACTS_ID,
  name: '事實',
  tier: 'core',
  chapter: '02 章',
  // 新局是空的；舊存檔（沒有這個模組狀態）從事件日誌推回
  initState: (_world, state) => deriveFactsState(state),
  events: {
    fact_added: {
      reduce: addFact,
      // 摘要就是事實本身：撤銷時連帶從回合紀要移除（02 章 §2.2.1）
      summary: (e) => textOf(e.payload),
      icon: 'bookmark',
      undo: (ctx, e) => void ctx.emit('fact_removed', { text: textOf(e.payload), factId: `g${e.seq}` }),
      // 這個事件真的記下了一條、而且現在還成立（已經被整理掉的不能撤銷：整理後的事實裡已經有它）；
      // 玩家改寫過的也不能撤銷（文字不一樣了；要拿掉就直接刪那一條，ADR 0046）
      canUndo: (ctx, e) => activeFactRecords(factsStateOf(ctx.state)).some((f) => f.id === `g${e.seq}` && f.text === textOf(e.payload)),
    },
    fact_removed: removeFact,
    /** 事實整理（一輪的最後，pipeline/maintain.ts；ADR 0027）：引擎的流程（system 帳），不能撤銷；有改到事實時本輪變化有一行 */
    facts_tidied: { reduce: tidyFacts, summary: tidySummary, icon: 'notebook' },
    /** 玩家補上或改寫一條：{ fact: FactRecord, before? }（立刻生效，每個分支都有；ADR 0046） */
    fact_edited: {
      reduce: editFact,
      summary: (e) => {
        const text = textOf(e.payload.fact as Record<string, unknown>)
        return typeof e.payload.before === 'string' ? `已知事實「${e.payload.before}」改成「${text}」` : `補上已知事實：${text}`
      },
      icon: 'bookmark',
    },
    /** 玩家刪掉一條：{ factId, text } */
    fact_deleted: { reduce: deleteFact, summary: (e) => `刪掉已知事實：${textOf(e.payload)}`, icon: 'bookmark' },
  },
  commands: [
    {
      type: 'edit_fact',
      tier: 1,
      label: '改已知事實',
      description: '補上或改寫一條已知事實',
      params: { factId: '事實的 id（省略：補一條新的）', text: '改完的內容' },
      // system、afterApp：主角在 App 裡「記下來」一句話，也是補一條（ADR 0052）
      sources: ['ui', 'system'],
      afterApp: true,
      instant: true,
      validate: checkEdit,
      resolve(ctx, cmd) {
        const text = paramText(cmd.params.text)
        const cur = cmd.params.factId === undefined ? undefined : activeFactRecords(factsStateOf(ctx.state)).find((f) => f.id === cmd.params.factId)
        const fact: FactRecord = cur ? { ...structuredClone(cur), text } : { id: `g${ctx.state.nextSeq}`, text, turn: ctx.state.turn, time: ctx.state.time }
        ctx.emit('fact_edited', { fact, ...(cur ? { before: cur.text } : {}) })
      },
    },
    {
      type: 'delete_fact',
      tier: 1,
      label: '刪已知事實',
      description: '刪掉一條已知事實',
      params: { factId: '事實的 id' },
      sources: ['ui'],
      instant: true,
      validate: (ctx, cmd) => (activeFactRecords(factsStateOf(ctx.state)).some((f) => f.id === cmd.params.factId) ? { ok: true } : reject('這一條已經不在了')),
      resolve(ctx, cmd) {
        const cur = activeFactRecords(factsStateOf(ctx.state)).find((f) => f.id === cmd.params.factId)!
        ctx.emit('fact_deleted', { factId: cur.id, text: cur.text })
      },
    },
  ],
  queries: {
    /** 全部的事實紀錄（複本，含已經不成立的） */
    records: (ctx) => structuredClone(factsStateOf(ctx.state).items),
  },
  memory: [
    {
      // 狀態區以外的舊事實（02 章 §3）。紀要文字裡寫到的事實由那一筆紀要蓋掉（coveredBy），不重複載入。
      // 已經不成立的（整理判定過期或合併掉的）不是候選（INV-35）
      id: 'facts',
      collect(ctx) {
        const live = activeFactRecords(factsStateOf(ctx.state))
        const old = live.length - STATE_FACTS
        if (old <= 0) return []
        return live.slice(0, old).map(
          (f): MemoryItem => ({ id: `fact:${f.id}`, kind: 'fact', text: f.text, importance: 3, ...(f.time !== undefined ? { time: f.time } : {}), coveredBy: [`fact:${f.text}`] }),
        )
      },
    },
  ],
}
