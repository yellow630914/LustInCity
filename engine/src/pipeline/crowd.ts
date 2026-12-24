// 旁人的聲音（ADR 0052）：在一輪之外請便宜的 AI（任務 crowd）寫一批短的字——別人寫的東西、別人的反應、看一眼給一行判斷。
//
// - 要寫什麼、寫幾則、格式由模組給（GameModule.crowd 的 CrowdDef）；這裡只管呼叫、邊收邊讀、存回。
// - AI 的輸出是一行一個 JSON 物件：寫完一行就讀、就給介面（onItem），不等整批寫完。
// - 寫完由模組自己的立刻生效的指令存回（CrowdDef.save，runInstant）：事件標 manual，每個分支都有，不會再寫一次。
// - 不改輪次、時間、地點、場景、紀要、正文；前後的狀態只差那個指令的事件（INV-98）。
// - 場景的側欄（一輪之內、和萃取同時寫；pipeline/side.ts）用同一個呼叫與讀法（ask）。
// - 一輪進行中不能跑。反過來，一輪開始時還沒寫完的先停下、把寫好的存起來（settleCrowds；turn.ts 呼叫），兩邊不會同時改狀態。

import { errorBrief, errorDetail, type ErrorNote } from '../ai/errors'
import type { AppCard, AppComment, ChatLine } from '../kernel/device'
import type { CrowdBrief, CrowdDef } from '../kernel/types'
import { composePrompt, type ComposedPrompt } from '../prompts/compose'
import { estimateTokens, type PackUnit } from '../prompts/packer'
import { runInstant } from './changes'
import { settingSections } from './context'
import { linkApps } from './device'
import { aboveFloor, memoryUnit, recallMemory } from './memory'
import { moduleCtx, promptVars, type Session } from './session'

/** 同時最多幾批（目前這一頁，加滑到六成時先要的下一頁）；多的等前面的寫完 */
export const CROWD_MAX = 2
/** 觸發的世界知識最多帶多少 token（世界書條目要自己選了 crowd 才送） */
export const CROWD_LORE_TOKENS = 600
/** 一行寫到一半、接到下一行還讀不出來的，最多接幾個字 */
const CARRY_MAX = 4000

/** ai：AI 寫的（可能中途停下，寫到哪算到哪）；fallback：引擎寫的；none：沒有（不用寫、中止、失敗又沒有準備引擎寫的） */
export interface CrowdResult {
  items: unknown[]
  source: 'ai' | 'fallback' | 'none'
  /** 沒有照平常寫完的理由（給玩家看）：簡短中文；服務回傳的拒答、模型沒照格式只說了一段話時是**原文** */
  reason?: string
  /** 除錯紀錄：錯誤的原文 */
  errors?: ErrorNote[]
  /** 送出的提示詞（給介面的「檢視」）；沒有呼叫 AI 時沒有 */
  prompt?: ComposedPrompt
}

export interface CrowdCallbacks {
  /** 收到一則就呼叫；index 是整批裡的第幾則（含引擎排進去的） */
  onItem?: (item: unknown, index: number) => void
  signal?: AbortSignal
}

const STOPPED = '已停止'
const UNREADABLE = 'AI 沒有照格式回答'
/** 讀得出 JSON、但模組一則都不收 */
const ALL_DROPPED = 'AI 寫的內容一則都用不上'

// ---- 讀一行一個 JSON ----

/** 一段文字裡完整的物件（最外層的大括號對得起來的），與最後沒寫完的那一段 */
function objectsIn(text: string): { found: string[]; tail: string } {
  const found: string[] = []
  let depth = 0
  let start = -1
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      if (c === '\\') i++
      else if (c === '"') quoted = false
    } else if (c === '"') quoted = depth > 0
    else if (c === '{') {
      if (depth++ === 0) start = i
    } else if (c === '}' && depth > 0 && --depth === 0) {
      found.push(text.slice(start, i + 1))
      start = -1
    }
  }
  return { found, tail: start >= 0 ? text.slice(start) : '' }
}

/** 一個物件；尾端多的逗號容忍，讀不懂回傳 undefined */
function parseObject(text: string): unknown {
  for (const t of [text, text.replace(/,\s*([}\]])/g, '$1')]) {
    try {
      return JSON.parse(t) as unknown
    } catch {
      // 試下一個
    }
  }
  return undefined
}

/** 結尾多寫了逗號或引號（{"level":4,"why":"…","}）：去掉、補上收尾再讀一次；還是不行回傳 undefined */
function mendTail(tail: string): unknown {
  if (!tail.endsWith('}')) return undefined
  const cut = tail.replace(/[\s,"}]+$/, '')
  return parseObject(`${cut}"}`) ?? parseObject(`${cut}}`)
}

/**
 * 邊收邊讀（JSON Lines）：push 收到的一段、end 收完了，各回傳這一段讀完的物件。
 * 容忍 ``` 圍欄、陣列的括號、尾端多的逗號與引號、同一行好幾個物件、一個物件拆成好幾行；讀不懂的行略過。
 * single：第一個非空白行（圍欄不算）不是物件時 refused，之後的都不要
 */
export class LineReader {
  refused = false
  private line = ''
  private carry = ''
  private begun = false

  constructor(private readonly single = false) {}

  push(text: string): unknown[] {
    const lines = (this.line + text).split('\n')
    this.line = lines.pop()!
    return lines.flatMap((l) => this.take(l))
  }

  end(): unknown[] {
    const last = this.line
    this.line = ''
    return this.take(last)
  }

  private take(raw: string): unknown[] {
    const line = raw.trim().replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/, '')
    if (this.refused || !line) return []
    if (!this.begun) {
      this.begun = true
      if (this.single && !/^\[?\s*\{/.test(line)) {
        this.refused = true
        return []
      }
    }
    const own = objectsIn(line)
    // 這一行自己就是完整的物件：前面沒寫完的那一行是壞的，丟掉
    const got = this.carry && !(own.found.length && line.startsWith('{')) ? objectsIn(`${this.carry} ${line}`) : own
    const mended = mendTail(got.tail)
    this.carry = mended !== undefined || got.tail.length > CARRY_MAX ? '' : got.tail
    return [...got.found.map(parseObject), mended].filter((x) => x !== undefined)
  }
}

// ---- 提示詞 ----

/**
 * 組一批字的提示詞：角色說明（TaskPrompt.preambles 依 kind）、玩家在 crowd 開的規則與區塊、選了 crowd 的世界書條目，
 * 加上模組給的說明與資料。世界概述、狀態、記憶、最近的正文都不帶：要用的由模組放進資料
 */
export function crowdPrompt(s: Session, def: CrowdDef, brief: CrowdBrief): ComposedPrompt {
  const kind = def.kind ?? 'voice'
  const parts = kind === 'chat' || kind === 'person' ? [brief.context, brief.task] : [brief.task, brief.context]
  const lore: PackUnit[] = []
  let room = CROWD_LORE_TOKENS
  for (const r of recallMemory(s, 'crowd', { text: parts.join('\n') }).ranked) {
    const unit = memoryUnit(r)
    const cost = estimateTokens(unit.text)
    if (r.item.kind !== 'knowledge' || !aboveFloor(r) || cost > room) continue
    room -= cost
    lore.push(unit)
  }
  return composePrompt({
    task: 'crowd',
    set: s.prompts,
    vars: promptVars(s),
    preamble: kind,
    setting: settingSections(s, 'crowd', '').filter((x) => x.id !== 'world'),
    state: [],
    memory: lore,
    recent: [],
    input: parts.map((text, i) => ({ id: `crowd${i}`, title: '', text })),
    budget: s.ai.config.contextBudget,
  })
}

// ---- 一輪進行中 ----

const playing = new WeakSet<Session>()

/** 這一局有沒有一輪正在進行 */
export const inTurn = (s: Session) => playing.has(s)

/** 一輪（含重生成、重新判定）從頭到尾用它包起來：開始前先讓還沒寫完的停下、存好（settleCrowds） */
export async function whilePlaying<T>(s: Session, fn: () => Promise<T>): Promise<T> {
  playing.add(s)
  try {
    if (jobsOf(s).size) await settleCrowds(s)
    return await fn()
  } finally {
    playing.delete(s)
  }
}

// ---- 執行 ----

/** 正在寫的一批 */
interface Job {
  key: string
  stop: AbortController
  /** 每一個在等的人：回呼、有沒有自己停下 */
  watchers: Set<Watcher>
  /** 到目前為止給出去的 */
  sent: unknown[]
  done: Promise<CrowdResult>
}

interface Watcher {
  onItem?: CrowdCallbacks['onItem']
}

const jobs = new WeakMap<Session, Set<Job>>()
const jobsOf = (s: Session): Set<Job> => {
  let set = jobs.get(s)
  if (!set) jobs.set(s, (set = new Set()))
  return set
}

/** 停下所有還沒寫完的，等它們把寫好的存起來 */
export async function settleCrowds(s: Session): Promise<void> {
  const all = [...jobsOf(s)]
  for (const j of all) j.stop.abort()
  await Promise.allSettled(all.map((j) => j.done))
}

/**
 * 請 AI 寫一批字，寫完存回。不丟 AI 的錯：失敗時回傳 source 與簡短的理由，有準備引擎寫的（fallback）就用；不自動重試。
 * - 中止（signal）：已經讀到的完整幾則照存；一則都沒有時什麼都不做。
 * - 同一個 id、相同參數的正在寫時不送第二次：接著收同一批。同時最多 CROWD_MAX 批，多的排隊。
 * - 一輪進行中呼叫、不認得的 id 丟 Error（介面會先擋；寫錯程式）
 */
export async function runCrowd(s: Session, id: string, params: Record<string, unknown> = {}, cb: CrowdCallbacks = {}): Promise<CrowdResult> {
  const def = s.kernel.crowdDef(id)
  if (!def) throw new Error(`沒有「${id}」這種旁人的聲音`)
  if (inTurn(s)) throw new Error('一輪進行中，不能同時寫旁人的聲音')
  // 參數一律是 JSON：複製一份（介面的響應式物件也收）
  const given = JSON.parse(JSON.stringify(params)) as Record<string, unknown>
  return inJob(s, `${id} ${JSON.stringify(given)}`, cb, (signal, send) => write(s, def, given, signal, send))
}

/**
 * 在一輪之外寫一批字：同一個 key 的正在寫時接著收同一批；最多 CROWD_MAX 批，多的排隊；一輪開始時先收好（settleCrowds）。
 * run：真的去寫，send 一則一則給出去
 */
export async function inJob(s: Session, key: string, cb: CrowdCallbacks, run: (signal: AbortSignal, send: (item: unknown) => void) => Promise<CrowdResult>): Promise<CrowdResult> {
  if (cb.signal?.aborted) return { items: [], source: 'none', reason: STOPPED }
  const all = jobsOf(s)
  let job = [...all].find((j) => j.key === key && !j.stop.signal.aborted)
  const watcher: Watcher = cb.onItem ? { onItem: cb.onItem } : {}
  if (job) {
    job.watchers.add(watcher)
    job.sent.forEach((x, i) => cb.onItem?.(x, i))
  } else {
    const made: Job = { key, stop: new AbortController(), watchers: new Set([watcher]), sent: [], done: Promise.resolve({ items: [], source: 'none' }) }
    const ahead = [...all]
    all.add(made)
    const send = (item: unknown) => {
      made.sent.push(item)
      for (const w of [...made.watchers]) w.onItem?.(item, made.sent.length - 1)
    }
    const go = async (): Promise<CrowdResult> => {
      if (ahead.length >= CROWD_MAX) await room(ahead, made.stop.signal)
      return made.stop.signal.aborted ? { items: [], source: 'none', reason: STOPPED } : run(made.stop.signal, send)
    }
    made.done = go().finally(() => all.delete(made))
    job = made
  }
  const mine = job
  // 自己停下：沒有別人在等時整批停下；還有別人時只有自己離開
  const leave = () => {
    mine.watchers.delete(watcher)
    if (!mine.watchers.size) mine.stop.abort()
  }
  if (!cb.signal) return mine.done
  return new Promise((resolve, reject) => {
    const stop = () => {
      leave()
      if (mine.watchers.size) resolve({ items: [...mine.sent], source: mine.sent.length ? 'ai' : 'none', reason: STOPPED })
    }
    cb.signal!.addEventListener('abort', stop, { once: true })
    mine.done.then(resolve, reject).finally(() => cb.signal!.removeEventListener('abort', stop))
  })
}

/** 排隊：前面的寫完到剩 CROWD_MAX - 1 批 */
async function room(ahead: Job[], signal: AbortSignal): Promise<void> {
  const waiting = new Set(ahead)
  for (const j of ahead) void j.done.finally(() => waiting.delete(j)).catch(() => {})
  while (waiting.size >= CROWD_MAX && !signal.aborted) await Promise.race([...waiting].map((j) => j.done.catch(() => {})).concat(aborted(signal)))
}

async function write(s: Session, def: CrowdDef, params: Record<string, unknown>, signal: AbortSignal, give: (item: unknown) => void): Promise<CrowdResult> {
  const ctx = moduleCtx(s)
  const brief = s.kernel.readOnly(() => def.build(ctx, params))
  if (!brief) return { items: [], source: 'none' }
  const items: unknown[] = []
  const { source, ...extra } = await ask(s, def, brief, params, {
    signal,
    // 一則都不用 AI 寫：不呼叫，直接用模組現成的（fallback）
    ...(brief.max === 0 ? { spare: 'only' as const } : {}),
    send: (item) => {
      items.push(item)
      give(item)
    },
  })
  // 一則都沒有（AI 失敗、也沒有準備）：排好的照樣給，但不存，下次打開再寫
  if (source !== 'none' && def.save) {
    const kept = runInstant(s, { type: def.save, params: { ...params, items: [...items], ...(signal.aborted ? { stopped: true } : {}) } })
    if (!kept.ok) (extra.errors ??= []).push({ where: def.id, detail: `沒有存回：${kept.reason ?? ''}` })
  }
  return { items, source, ...extra }
}

export interface AskOptions {
  signal: AbortSignal
  /** 照畫面的順序一則一則給（含引擎排的） */
  send: (item: unknown) => void
  /** 用不用 CrowdDef.fallback：failed（預設）AI 失敗時用；never 不用；only 不呼叫 AI，直接用 */
  spare?: 'failed' | 'never' | 'only'
}

/**
 * 呼叫一次、邊收邊讀、把引擎排的插進去。不存回。AI 的錯不丟出來（reason、errors）；模組的 parse、send 丟的錯照樣往外丟。
 * source 是 none 時（除了停下的）排好的已經都給了
 */
export async function ask(s: Session, def: CrowdDef, brief: CrowdBrief, params: Record<string, unknown>, { signal, send, spare = 'failed' }: AskOptions): Promise<Omit<CrowdResult, 'items'>> {
  const prompt = spare === 'only' ? undefined : crowdPrompt(s, def, brief)
  const max = def.single || def.kind === 'judge' ? 1 : brief.max
  // sort 是穩定的：同一個位置照給的順序
  const fixed = [...(brief.fixed ?? [])].sort((a, b) => a.after - b.after)
  let written = 0
  /** 排在第 n 則以前的（含）都放進來 */
  const insert = (n: number) => {
    while (fixed.length && fixed[0]!.after <= n) send(fixed.shift()!.item)
  }
  const add = (item: unknown) => {
    insert(written)
    send(item)
    written++
    insert(written)
  }

  const reader = new LineReader(max === 1 && (def.single === true || def.kind === 'judge'))
  const enough = new AbortController()
  const ids = new Set<string>()
  let parsed = 0
  const read = (raws: unknown[]) => {
    parsed += raws.length
    for (const raw of raws) {
      // 夠了還在寫：不要了，叫它停
      if (written >= max) return enough.abort()
      const item = s.kernel.readOnly(() => def.parse(moduleCtx(s), raw, params, written))
      if (item === null || item === undefined) continue
      // 模組給了 id 的：同一批裡重複的不收（模型同一個編號寫兩次）
      const id = (item as { id?: unknown }).id
      if (typeof id === 'string' && id) {
        if (ids.has(id)) continue
        ids.add(id)
      }
      add(item)
    }
  }
  let text = ''
  const errors: ErrorNote[] = []
  let reason: string | undefined
  // 模組的 parse、介面的 onItem 丟的錯是寫錯程式：不當成 AI 失敗，照樣往外丟
  let broken: { error: unknown } | null = null
  const guard = (fn: () => void) => {
    if (broken || signal.aborted || enough.signal.aborted) return
    try {
      fn()
    } catch (error) {
      broken = { error }
      enough.abort()
    }
  }
  insert(0)
  if (prompt)
    try {
      const either = anySignal(signal, enough.signal)
      const chat = s.ai.chat(def.by ?? 'crowd', prompt, {
        signal: either,
        ...(def.by ? { effort: 'off' as const } : {}),
        onText: (d) => {
          text += d
          guard(() => read(reader.push(d)))
        },
      })
      // 停下時不等服務回應（有的服務停不下來）：之後才到的字由 guard 擋掉
      const res = await Promise.race([chat, aborted(either).then(() => null)])
      // 不串流的服務一次給全部
      if (!text && res?.text) {
        text = res.text
        guard(() => read(reader.push(text)))
      }
    } catch (e) {
      // 停下引起的錯（AbortError）不算失敗
      if (!enough.signal.aborted && !signal.aborted) {
        reason = errorBrief(e)
        errors.push({ where: def.id, detail: errorDetail(e) })
      }
    }
  // 最後一行後面沒有換行；中途斷線時，已經寫完整的那一則也算
  guard(() => read(reader.end()))
  if (broken) throw (broken as { error: unknown }).error
  if (signal.aborted) reason = STOPPED
  if (prompt && !written && !reason) {
    // 一則都讀不出來：AI 說了什麼就照原文給玩家看（多半是在文字裡拒絕）；讀得出 JSON 但全部不收的，不把 JSON 印給玩家
    reason = parsed ? ALL_DROPPED : text.trim() || UNREADABLE
    errors.push({ where: def.id, detail: `讀不出任何一則：${text}` })
  }
  const extra = { ...(reason ? { reason } : {}), ...(errors.length ? { errors } : {}), ...(prompt ? { prompt } : {}) }

  if (!written && signal.aborted) return { source: 'none', ...extra }
  let source: CrowdResult['source'] = 'ai'
  if (!written) {
    const own = def.fallback && spare !== 'never' ? s.kernel.readOnly(() => def.fallback!(moduleCtx(s), params)) : []
    for (const item of own) add(item)
    source = own.length ? 'fallback' : 'none'
  }
  insert(Infinity)
  return { source, ...extra }
}

/** 停下時完成的 Promise */
export const aborted = (signal: AbortSignal) => new Promise<void>((resolve) => (signal.aborted ? resolve() : signal.addEventListener('abort', () => resolve(), { once: true })))

/** 任一個停下就停下（不用 AbortSignal.any：舊的瀏覽器沒有） */
function anySignal(...signals: AbortSignal[]): AbortSignal {
  const c = new AbortController()
  for (const x of signals) {
    if (x.aborted) c.abort()
    else x.addEventListener('abort', () => c.abort(), { once: true })
  }
  return c.signal
}

/** 一則變成畫面上的一張卡、一則留言或一個氣泡（CrowdDef.card；AppBlock 的 more 收到一則就畫）；那種字沒有 card 時 null。只讀 */
export function crowdCard(s: Session, id: string, item: unknown, params: Record<string, unknown> = {}): AppCard | AppComment | ChatLine | null {
  const card = s.kernel.crowdCard(moduleCtx(s), id, item, params)
  if (card) linkApps(s, card)
  return card
}
