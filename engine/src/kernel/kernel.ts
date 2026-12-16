// Kernel：把載入的模組組成一個遊戲。指令匯流排（01 章 §3）、事件的唯一寫入點（§5）、
// tick、prompt 片段、萃取提示與狀態欄都從這裡出入。kernel 本身不認得任何具體的系統。
//
// kernel 自己帶一個內建模組（id「kernel」），負責任何世界觀都需要的機制：
// - 主角的重大決定（01 章 §3.6、ADR 0008）：玩家自己的話（意圖解析）與介面按鈕直接執行；玩家的話有歧義時先問
//   （confirmation_requested，只活一輪：confirmed / declined / confirmation_expired）；answer 指令只開放給介面與意圖解析；
//   萃取寫到的重大決定不執行，記成 decision_unrecorded。
// - 被拒絕的嘗試（01 章 §3.4）：command_rejected 事件，給「本輪狀態變化」面板與除錯。拒絕原因是給人看的文字（ADR 0007）。
// - 撤銷（01 章 §4.4）：undo 指令（只開放給介面），由事件擁有者的 undo 發出反向事件，再記一筆 undone。
//
// 萃取（ADR 0007）：正文寫出來就是結果，萃取的指令只做結構檢查（validate、非合理性的規則），不做合理性檢查（plausibility）、
// 不擲骰；判定類的行動（judged）萃取送來時改用 recordAs 記錄。
//
// 亂數（01 章 §3.5、ADR 0005）也由 kernel 提供（ModuleContext.rng）：由「存檔種子 + 事件序號」決定，只能在判定裡用。
//
// L3 實體（01 章 §3.3、ADR 0009）：模組用 GameModule.entities 登記自己擁有的實體種類（一種只能有一個擁有者），
// kernel 組成 ModuleContext.entities（辨識：id、名字、別名；新建前的結構檢查；entities.ts）。

import type { GameState } from '../core/state'
import { makeRng, rngUnit, seedFromText, type Rng } from '../core/rng'
import type { Command, CommandSource, ConfirmationRequest, GameEvent } from '../core/types'
import { MAIN_BRANCH, MINUTES_PER_DAY } from '../core/types'
import type { TaskId } from '../prompts/types'
import { periodIndex } from '../world/calendar'
import type { World } from '../world/types'
import { entityRegistry } from './entities'
import type {
  ChangeLine,
  CommandHandler,
  ConfirmationDraft,
  EntityKind,
  EntityRef,
  EventDef,
  ExtractionHint,
  GameModule,
  ModuleContext,
  PromptFragment,
  QueryFn,
  Resolution,
  StatusGroup,
  StatusItem,
  TickHandler,
  TimeSpan,
  ValidationRule,
} from './types'

export class KernelError extends Error {}

/** 在不能擲骰的地方擲骰（ADR 0005）。萃取的指令擲骰時，kernel 把那個指令改成「沒有記錄」（ADR 0007） */
export class RollError extends KernelError {}

/** kernel 操作的對象：狀態 + 世界（Session 就符合） */
export interface Scope {
  state: GameState
  world: World
}

/** 接下來產生的事件記在誰的帳上（GameEvent.causedBy / source） */
export interface Cause {
  commandId?: string
  source?: CommandSource
}

/** 預設的來源（ADR 0007：萃取可以用所有指令記錄正文的結果；judged 的行動除外，見 sourcesOf） */
const DEFAULT_SOURCES: Record<1 | 2 | 3, CommandSource[]> = {
  1: ['ui', 'intent', 'extraction', 'system', 'director'],
  2: ['intent', 'extraction', 'system', 'director'],
  3: ['intent', 'extraction', 'system', 'director'],
}

/** 給人看的行動名稱（拒絕原因、確認卡的標題） */
const labelOf = (def: CommandHandler) => def.label || def.description || '這個行動'

/** 由 AI 提出、玩家可以撤銷的來源（01 章 §4.4：萃取與意圖解析可能誤判） */
const UNDOABLE_SOURCES: CommandSource[] = ['intent', 'extraction']

export const KERNEL_MODULE_ID = 'kernel'
export const UNDO_PREFIX = 'undo:'

export const emptyResolution = (): Resolution => ({ facts: [], events: [], rejected: [], pending: [], hooks: [] })

/** 事件 payload 建立後不可變：凍結，讓「reducer 把 payload 物件直接放進狀態再改它」立刻出錯（INV-12） */
function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o)
    for (const v of Object.values(o as Record<string, unknown>)) deepFreeze(v)
  }
  return o
}

const sameParams = (a: Record<string, unknown>, b: Record<string, unknown>) => JSON.stringify(a) === JSON.stringify(b)

/** 依 dependencies 排序；缺少依賴或循環依賴時丟出錯誤 */
function sortModules(mods: GameModule[]): GameModule[] {
  const byId = new Map<string, GameModule>()
  for (const m of mods) {
    if (byId.has(m.id)) throw new KernelError(`模組 id 重複：${m.id}`)
    byId.set(m.id, m)
  }
  const out: GameModule[] = []
  const state = new Map<string, 'visiting' | 'done'>()
  const visit = (m: GameModule, path: string[]) => {
    const st = state.get(m.id)
    if (st === 'done') return
    if (st === 'visiting') throw new KernelError(`模組循環依賴：${[...path, m.id].join(' → ')}`)
    state.set(m.id, 'visiting')
    for (const d of m.dependencies ?? []) {
      const dep = byId.get(d)
      if (!dep) throw new KernelError(`模組「${m.id}」依賴「${d}」，但它沒有載入`)
      visit(dep, [...path, m.id])
    }
    state.set(m.id, 'done')
    out.push(m)
  }
  for (const m of mods) visit(m, [])
  return out
}

export class Kernel {
  readonly modules: readonly GameModule[]
  private defs = new Map<string, { module: string; def: EventDef }>()
  private handlers = new Map<string, { module: string; def: CommandHandler }>()
  private queries = new Map<string, QueryFn>()
  private validators: ValidationRule[] = []
  private ticks: TickHandler[] = []
  private fragments: PromptFragment[] = []
  private hints: ExtractionHint[] = []
  private groups: StatusGroup[] = []
  private kinds = new Map<string, EntityKind>()
  private kindOwner = new Map<string, string>()
  private cause: Cause | null = null
  /** 現在能不能擲骰：只有指令的 resolve、declined 與 tick 的 run 裡可以（ADR 0005） */
  private rollable = false
  /** 同一個錨（狀態物件 + 下一個事件序號）之下已經擲了幾次；錨一變就歸零 */
  private draws: { state: GameState | null; seq: number; n: number } = { state: null, seq: 0, n: 0 }

  constructor(modules: GameModule[]) {
    this.modules = sortModules([this.builtin(), ...modules])
    for (const m of this.modules) {
      for (const [type, d] of Object.entries(m.events ?? {})) {
        const prev = this.defs.get(type)
        if (prev) throw new KernelError(`事件「${type}」同時屬於「${prev.module}」與「${m.id}」`)
        this.defs.set(type, { module: m.id, def: typeof d === 'function' ? { reduce: d } : d })
      }
      for (const def of m.commands ?? []) {
        const prev = this.handlers.get(def.type)
        if (prev) throw new KernelError(`指令「${def.type}」同時屬於「${prev.module}」與「${m.id}」`)
        this.handlers.set(def.type, { module: m.id, def })
      }
      for (const [name, fn] of Object.entries(m.queries ?? {})) this.queries.set(`${m.id}.${name}`, fn)
      this.validators.push(...(m.validators ?? []))
      this.ticks.push(...(m.ticks ?? []))
      this.fragments.push(...(m.prompt ?? []))
      this.hints.push(...(m.extraction ?? []))
      this.groups.push(...(m.status ?? []))
      for (const k of m.entities ?? []) {
        const prev = this.kindOwner.get(k.kind)
        if (prev) throw new KernelError(`實體種類「${k.kind}」同時屬於「${prev}」與「${m.id}」`)
        this.kindOwner.set(k.kind, m.id)
        this.kinds.set(k.kind, k)
      }
    }
    this.fragments.sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
    this.groups.sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
  }

  has(moduleId: string): boolean {
    return this.modules.some((m) => m.id === moduleId)
  }

  /** 補上缺少的狀態欄位與模組狀態（新局，或讀到加了新欄位、新模組之前的存檔） */
  ensureState(state: GameState, world: World): void {
    state.modules ??= {}
    state.pending ??= []
    state.branchId ??= MAIN_BRANCH
    // 沒有種子的舊存檔：由存檔內容推導，同一個存檔每次讀進來都一樣（ADR 0005）
    state.seed ??= seedFromText(JSON.stringify([state.protagonist?.name, state.protagonist?.description, state.nextSeq, state.time, state.turn]))
    for (const m of this.modules) {
      if (m.initState && !(m.id in state.modules)) state.modules[m.id] = m.initState(world, state)
    }
  }

  // ---- 事件 ----

  eventDef(type: string): EventDef | undefined {
    return this.defs.get(type)?.def
  }

  /** 套用一個事件：記進日誌，交給擁有者的 reducer；沒有擁有者的事件只記錄 */
  apply(state: GameState, e: GameEvent): void {
    deepFreeze(e.payload)
    state.events.push(e)
    this.defs.get(e.type)?.def.reduce(state, e)
  }

  /**
   * 產生一個事件並套用。summary 與 visibility 由擁有者的定義在套用後算好存進事件；
   * causedBy / source 取自目前的 cause（指令執行中、萃取寫入中、撤銷中）。
   */
  emit(s: Scope, type: string, payload: Record<string, unknown> = {}, meta: { turn?: number } = {}): GameEvent {
    const st = s.state
    const e: GameEvent = { id: `ev${st.nextSeq}`, seq: st.nextSeq, turn: meta.turn ?? st.turn, type, payload, at: st.time, branchId: st.branchId ?? MAIN_BRANCH }
    if (this.cause?.commandId) e.causedBy = this.cause.commandId
    if (this.cause?.source) e.source = this.cause.source
    st.nextSeq += 1
    this.apply(st, e)
    const def = this.defs.get(type)?.def
    if (def) {
      const summary = this.scoped(false, () => def.summary?.(e, this.ctx(s)))
      if (summary) e.summary = summary
      if (typeof def.hidden === 'function' ? def.hidden(e) : def.hidden) e.visibility = 'hidden'
    }
    return e
  }

  /** 在「可以擲骰 / 不可以擲骰」之下執行 fn（巢狀時結束後還原） */
  private scoped<T>(rollable: boolean, fn: () => T): T {
    const prev = this.rollable
    this.rollable = rollable
    try {
      return fn()
    } finally {
      this.rollable = prev
    }
  }

  /**
   * 擲一次：[0, 1)。值由（存檔種子, 下一個事件的序號, 這個序號之前已經擲了幾次）決定（ADR 0005）。
   * 下一個事件的序號整個存檔唯一，所以重新判定會擲出新的值；重播不經過這裡。
   */
  private draw(s: Scope): number {
    if (!this.rollable) throw new RollError('亂數只能在判定裡使用：指令的 resolve、拒絕確認的後果（declined）、tick 的 run；萃取記錄的指令不能擲骰')
    const st = s.state
    const d = this.draws
    if (d.state !== st || d.seq !== st.nextSeq) this.draws = { state: st, seq: st.nextSeq, n: 0 }
    return rngUnit(st.seed, st.nextSeq, this.draws.n++)
  }

  /** 在 cause 之下執行 fn：期間產生的事件都記在它的帳上（巢狀時結束後還原） */
  withCause<T>(cause: Cause, fn: () => T): T {
    const prev = this.cause
    this.cause = cause
    try {
      return fn()
    } finally {
      this.cause = prev
    }
  }

  /** 從事件日誌重建狀態（事件溯源）：base 是開局時的狀態 */
  replay(base: GameState, events: GameEvent[]): GameState {
    const s = structuredClone(base)
    s.events = []
    for (const e of events) this.apply(s, e)
    s.nextSeq = (events.at(-1)?.seq ?? 0) + 1
    return s
  }

  ctx(s: Scope): ModuleContext {
    const k = this
    const rng: Rng = makeRng(() => k.draw(s))
    // 實體的名單只讀狀態，不能擲骰
    const entities = entityRegistry(this.kinds, (kind): EntityRef[] => k.scoped(false, () => kind.list(k.ctx(s))))
    return {
      rng,
      entities,
      get state() {
        return s.state
      },
      world: s.world,
      emit: (type, payload) => k.emit(s, type, payload ?? {}),
      slice: <T>(id: string) => s.state.modules?.[id] as T | undefined,
      query: <T>(name: string, ...args: unknown[]) => {
        const fn = k.queries.get(name)
        // 查詢只讀狀態，不能擲骰
        return fn ? (k.scoped(false, () => fn(k.ctx(s), ...args)) as T) : undefined
      },
      has: (id) => k.has(id),
    }
  }

  // ---- 指令 ----

  command(type: string): CommandHandler | undefined {
    return this.handlers.get(type)?.def
  }

  sourcesOf(def: CommandHandler): CommandSource[] {
    if (def.sources) return def.sources
    const base = DEFAULT_SOURCES[def.tier]
    // 判定類的行動：結果要在寫正文之前決定，萃取不能用（萃取送來時改用 recordAs）
    return def.judged ? base.filter((x) => x !== 'extraction') : base
  }

  /** 某個來源可以用的指令清單（給意圖解析器、萃取器的說明）；unlisted 的不列出 */
  describe(source: CommandSource, opts: { exclude?: string[] } = {}): string {
    return [...this.handlers.values()]
      .map((h) => h.def)
      .filter((d) => !(Array.isArray(d.unlisted) ? d.unlisted.includes(source) : d.unlisted) && !opts.exclude?.includes(d.type) && this.sourcesOf(d).includes(source))
      .map((d) => {
        const ps = Object.entries(d.params)
          .map(([k, v]) => `${k}: ${v}`)
          .join('；')
        return `- ${d.type}：${d.description}${ps ? `（參數 ${ps}）` : ''}`
      })
      .join('\n')
  }

  /**
   * 執行一批指令：來源檢查 → 結構檢查（validate、結構規則）→ 合理性檢查（寫正文之前的來源才做）→ 重大決定 → resolve。
   * 主角的重大決定（confirm、ask_player）：介面與玩家自己的話直接執行；話有歧義時先問；萃取寫到的不執行；系統與導演提出的拒絕。
   */
  resolve(ctx: ModuleContext, cmds: Command[], out: Resolution = emptyResolution()): Resolution {
    const before = ctx.state.events.length
    this.run(ctx, cmds, out, null)
    out.events.push(...ctx.state.events.slice(before).filter((e) => !out.events.includes(e)))
    return out
  }

  /** confirmed：玩家回答「確認」的那一個指令，與回答的來源（只有 answer 指令會傳） */
  private run(ctx: ModuleContext, cmds: Command[], out: Resolution, confirmed: { cmd: Command; source: CommandSource } | null): void {
    for (const incoming of cmds) {
      let raw = incoming
      let def = this.command(raw.type)
      if (!def) {
        this.reject(ctx, raw, '遊戲裡沒有對應的規則', out)
        continue
      }
      // 萃取送來判定類的行動（例：move）：改用它的記錄方式（例：arrive）
      if (raw.source === 'extraction' && !this.sourcesOf(def).includes('extraction') && def.recordAs) {
        const rec = def.recordAs(raw)
        const recDef = rec ? this.command(rec.type) : undefined
        if (rec && recDef) {
          raw = { ...rec, id: raw.id, source: raw.source, tier: recDef.tier }
          def = recDef
        }
      }
      if (!this.sourcesOf(def).includes(raw.source)) {
        this.reject(ctx, raw, this.sourceText(def, raw.source), out)
        continue
      }
      const d = def
      const isConfirmed = confirmed?.cmd === incoming
      // 萃取：記錄正文已經寫出的結果，只做結構檢查、不擲骰（ADR 0007）
      const recording = raw.source === 'extraction'
      let cmd = raw
      let major: ConfirmationDraft | null = null
      let ok = true
      const checks = [
        ...(d.validate ? [(c: Command) => d.validate!(ctx, c)] : []),
        ...(!recording && d.plausibility ? [(c: Command) => d.plausibility!(ctx, c)] : []),
        ...this.rulesFor(raw.type)
          .filter((r) => !(recording && r.plausibility))
          .map((r) => (c: Command) => r.check(ctx, c)),
      ]
      for (const check of checks) {
        // 驗證必須是確定的：不能擲骰
        const r = this.scoped(false, () => check(cmd))
        if (r.ok) continue
        if (r.severity === 'clamp' && r.fixed) {
          cmd = r.fixed
          continue
        }
        if (r.severity === 'ask_player') {
          major ??= { title: labelOf(d), summary: r.reason }
          continue
        }
        this.reject(ctx, cmd, `${labelOf(d)}：${r.reason}`, out)
        ok = false
        break
      }
      if (!ok) continue
      if (!isConfirmed && d.confirm) {
        const draft = this.scoped(false, () => d.confirm!(ctx, cmd))
        if (draft) major = draft
      }
      if (major && !isConfirmed) {
        // 玩家自主權（ADR 0008）
        if (cmd.source === 'extraction') {
          this.holdDecision(ctx, major.title, cmd)
          continue
        }
        if (cmd.source === 'intent' && cmd.ask) {
          this.request(ctx, cmd, major, out)
          continue
        }
        if (cmd.source !== 'ui' && cmd.source !== 'intent') {
          this.reject(ctx, cmd, `${major.title}：主角的重大決定要等玩家開口`, out)
          continue
        }
        // 玩家自己的話（或介面按鈕）就是確認：之前問過同一件事的請求一起結束
        const asked = ctx.state.pending.find((p) => p.command.type === cmd.type && sameParams(p.command.params, cmd.params))
        if (asked) this.withCause({ commandId: cmd.id, source: cmd.source }, () => ctx.emit('confirmed', { requestId: asked.id, title: asked.title }))
      }
      const source = isConfirmed ? confirmed!.source : cmd.source
      try {
        this.withCause({ commandId: cmd.id, source }, () => this.scoped(!recording, () => d.resolve(ctx, cmd, out)))
      } catch (err) {
        if (!(recording && err instanceof RollError)) throw err
        // 萃取的指令擲骰：結果要在寫正文之前判定，正文寫的結果不記錄（模組應該把這個行動標成 judged）
        this.reject(ctx, cmd, `${labelOf(d)}：結果要在寫正文之前由遊戲判定，正文寫的結果沒有記錄`, out)
      }
    }
  }

  /** 來源不對時給人看的理由（不出現指令 id 與來源名稱） */
  private sourceText(def: CommandHandler, source: CommandSource): string {
    const allowed = this.sourcesOf(def)
    const why =
      allowed.length === 1 && allowed[0] === 'ui'
        ? '只能由玩家在畫面上操作'
        : allowed.every((x) => x === 'ui' || x === 'intent')
          ? '只能由玩家決定'
          : source === 'extraction' && def.judged
          ? '結果要在寫正文之前由遊戲判定，正文寫的結果沒有記錄'
          : allowed.length === 1 && allowed[0] === 'extraction'
            ? '只用來記錄正文寫出的結果'
            : source === 'ui'
              ? '不能從畫面上直接操作'
              : '這時候不能用'
    return `${labelOf(def)}：${why}`
  }

  /** 被拒絕：告訴正文；不是介面發出的，另外記成事件（01 章 §3.4：不靜默丟棄，面板灰色顯示）。text 是給人看的文字 */
  private reject(ctx: ModuleContext, cmd: Command, text: string, out: Resolution): void {
    out.rejected.push(text)
    if (cmd.source === 'ui') return
    this.withCause({ commandId: cmd.id, source: cmd.source }, () =>
      ctx.emit('command_rejected', { commandId: cmd.id, type: cmd.type, source: cmd.source, text }),
    )
  }

  /** 存一個確認請求（這一輪已經問過同一個指令時不重複；之前輪次的請求會在這一輪結束前作廢） */
  private request(ctx: ModuleContext, cmd: Command, draft: ConfirmationDraft, out: Resolution): void {
    const same = ctx.state.pending.find((p) => p.turn === ctx.state.turn && p.command.type === cmd.type && sameParams(p.command.params, cmd.params))
    if (same) {
      out.pending.push(same)
      return
    }
    const req: ConfirmationRequest = {
      id: `cf${ctx.state.nextSeq}`,
      command: cmd,
      title: draft.title,
      summary: draft.summary,
      consequences: draft.consequences ?? [],
      turn: ctx.state.turn,
    }
    this.withCause({ commandId: cmd.id, source: cmd.source }, () => ctx.emit('confirmation_requested', { request: req }))
    out.pending.push(req)
  }

  /**
   * 正文寫了主角的重大決定、但玩家沒有下令：不記錄，在本輪變化標出（玩家可以重生成這段正文，ADR 0008）。
   * 萃取提出的重大指令由 kernel 呼叫；萃取器自己回報的（majorDecisions）由記帳呼叫。
   */
  holdDecision(ctx: ModuleContext, text: string, cmd?: Command): void {
    const t = text.trim()
    if (!t) return
    this.withCause({ ...(cmd ? { commandId: cmd.id } : {}), source: 'extraction' }, () =>
      ctx.emit('decision_unrecorded', { text: t, ...(cmd ? { commandId: cmd.id, type: cmd.type } : {}) }),
    )
  }

  /**
   * 確認請求只活一輪（ADR 0008）：玩家這一輪的輸入判定完之後，之前輪次還沒回答的請求作廢（confirmation_expired）。
   * 作廢不是拒絕：不呼叫 declined，也不進判定摘要。
   */
  expirePending(ctx: ModuleContext): void {
    for (const p of [...ctx.state.pending]) {
      if (p.turn >= ctx.state.turn) continue
      this.withCause({ commandId: p.command.id, source: 'system' }, () => ctx.emit('confirmation_expired', { requestId: p.id, title: p.title }))
    }
  }

  private rulesFor(type: string): ValidationRule[] {
    return this.validators.filter((r) => !r.appliesTo || r.appliesTo.includes(type))
  }

  // ---- 撤銷（01 章 §4.4） ----

  /** 這個事件現在能不能撤銷；不能時回傳原因 */
  undoBlocker(ctx: ModuleContext, eventId: string): string | null {
    const e = ctx.state.events.find((x) => x.id === eventId)
    if (!e) return '找不到這個變化'
    if (e.turn !== ctx.state.turn) return '只能撤銷最新一輪的變化'
    if (e.causedBy?.startsWith(UNDO_PREFIX)) return '撤銷產生的變化不能再撤銷'
    if (!e.source || !UNDOABLE_SOURCES.includes(e.source)) return '這是引擎判定或玩家決定的結果，不能撤銷'
    if (ctx.state.events.some((x) => x.type === 'undone' && x.payload.eventId === e.id)) return '已經撤銷過了'
    const def = this.eventDef(e.type)
    if (!def?.undo) return '這種變化不能撤銷'
    if (def.canUndo && !this.scoped(false, () => def.canUndo!(ctx, e))) return '這個變化現在不能撤銷'
    return null
  }

  // ---- 本輪狀態變化（01 章 §4.4） ----

  /**
   * 把一段事件整理成面板的項目：有摘要且不隱藏的變化、沒有發生或沒有記錄的事、等玩家回答的請求、未記錄的重大決定；
   * 撤銷產生的事件不列出。文字是給人看的完整句子（ADR 0007）。
   */
  changeLines(ctx: ModuleContext, events: GameEvent[]): ChangeLine[] {
    const undone = new Set(ctx.state.events.filter((e) => e.type === 'undone').map((e) => String(e.payload.eventId)))
    // 確認請求的結果（之前輪次的那一行標上「已確認／已拒絕／沒有回答」）
    const outcome = new Map<string, string>()
    for (const e of ctx.state.events) {
      const word = e.type === 'confirmed' ? '已確認' : e.type === 'declined' ? '已拒絕' : e.type === 'confirmation_expired' ? '沒有回答' : null
      if (word) outcome.set(String(e.payload.requestId), word)
    }
    const out: ChangeLine[] = []
    for (const e of events) {
      if (!e.summary || e.visibility === 'hidden' || e.causedBy?.startsWith(UNDO_PREFIX)) continue
      const def = this.eventDef(e.type)
      const line: ChangeLine = {
        eventId: e.id,
        kind: 'change',
        text: e.summary,
        ...(def?.icon ? { icon: def.icon } : {}),
        ...(e.source ? { source: e.source } : {}),
        undoable: false,
        undone: undone.has(e.id),
      }
      if (e.type === 'command_rejected') {
        line.kind = 'rejected'
        // 萃取的：正文寫了，但沒有記錄；其他：沒有發生
        line.text = `${e.source === 'extraction' ? '沒有記錄' : '沒有發生'}：${e.summary}`
      } else if (e.type === 'decision_unrecorded') line.kind = 'decision'
      else if (e.type === 'confirmation_requested') {
        const id = (e.payload.request as ConfirmationRequest).id
        if (ctx.state.pending.some((p) => p.id === id)) {
          line.kind = 'pending'
          line.requestId = id
        } else if (outcome.has(id)) line.text = `${e.summary}（${outcome.get(id)}）`
      } else line.undoable = this.undoBlocker(ctx, e.id) === null
      out.push(line)
    }
    return out
  }

  // ---- 時間推進 ----

  /** 時間從 span.from 推進到 span.to 之後，跑 tick（依模組順序）。週與月的界線照世界包的曆法 */
  runTicks(ctx: ModuleContext, span: TimeSpan, out: Resolution = emptyResolution()): Resolution {
    if (span.to <= span.from) return out
    const before = ctx.state.events.length
    const crossed = (unit: number) => Math.floor(span.to / unit) > Math.floor(span.from / unit)
    const cal = ctx.world.calendar
    const due: Record<TickHandler['interval'], () => boolean> = {
      on_time_advance: () => true,
      hour: () => crossed(60),
      day: () => crossed(MINUTES_PER_DAY),
      week: () => periodIndex(cal, span.to, 'week') > periodIndex(cal, span.from, 'week'),
      month: () => periodIndex(cal, span.to, 'month') > periodIndex(cal, span.from, 'month'),
    }
    this.withCause({ source: 'system' }, () => {
      for (const t of this.ticks) if (due[t.interval]()) this.scoped(true, () => t.run(ctx, span, out))
    })
    out.events.push(...ctx.state.events.slice(before))
    return out
  }

  // ---- 給 AI 與介面 ----

  promptFragments(ctx: ModuleContext, task: TaskId, placement: PromptFragment['placement']): { id: string; title: string; text: string }[] {
    const out: { id: string; title: string; text: string }[] = []
    for (const f of this.fragments) {
      if (f.placement !== placement || !(f.tasks ?? ['narration']).includes(task)) continue
      const text = this.scoped(false, () => f.render(ctx))
      if (text && text.trim()) out.push({ id: `mod:${f.id}`, title: f.title, text })
    }
    return out
  }

  extractionHints(): ExtractionHint[] {
    return [...this.hints]
  }

  status(ctx: ModuleContext): { id: string; title: string; icon?: string; items: StatusItem[] }[] {
    const out: { id: string; title: string; icon?: string; items: StatusItem[] }[] = []
    for (const g of this.groups) {
      const items = this.scoped(false, () => g.render(ctx))
      if (items && items.length) out.push({ id: g.id, title: g.title, ...(g.icon ? { icon: g.icon } : {}), items })
    }
    return out
  }

  // ---- 內建模組 ----

  /** 主角的重大決定與確認請求、被拒絕的嘗試、撤銷：任何世界觀都需要，由 kernel 自己擁有 */
  private builtin(): GameModule {
    const k = this
    const requestOf = (e: GameEvent) => e.payload.request as ConfirmationRequest
    const removePending = (state: GameState, e: GameEvent) => {
      state.pending = state.pending.filter((p) => p.id !== e.payload.requestId)
    }
    return {
      id: KERNEL_MODULE_ID,
      name: '核心機制',
      tier: 'core',
      chapter: '01 章 §3.4、§3.6、§4.4',
      events: {
        confirmation_requested: {
          reduce: (state, e) => void state.pending.push(structuredClone(requestOf(e))),
          summary: (e) => `需要確認：${requestOf(e).title}`,
          icon: 'question',
        },
        confirmed: { reduce: removePending, summary: (e) => `確認：${String(e.payload.title)}`, icon: 'check' },
        declined: { reduce: removePending, summary: (e) => `拒絕：${String(e.payload.title)}`, icon: 'close' },
        /** 沒有回答（只活一輪）：{ requestId, title }。和拒絕分開，不帶劇情意義：沒有摘要、不進判定摘要，原本那一行標「沒有回答」 */
        confirmation_expired: { reduce: removePending },
        /** 正文寫了主角的重大決定、未記錄：{ text, commandId?, type? }（ADR 0008） */
        decision_unrecorded: { reduce: () => {}, summary: (e) => `正文寫了主角的重大決定，未記錄：${String(e.payload.text)}`, icon: 'hand' },
        command_rejected: { reduce: () => {}, summary: (e) => String(e.payload.text), icon: 'warning' },
        undone: { reduce: () => {} },
      },
      commands: [
        {
          type: 'answer',
          tier: 1,
          description: '回答確認請求',
          label: '回答確認',
          params: { requestId: '確認請求的 id', answer: 'confirm 或 decline' },
          // 只有玩家能回答：介面的確認卡，或意圖解析從玩家這一輪的話解析出的回答（ADR 0008）。用法寫在意圖解析的「等玩家回答的事」
          sources: ['ui', 'intent'],
          unlisted: true,
          validate(ctx, cmd) {
            if (!ctx.state.pending.some((p) => p.id === cmd.params.requestId)) return { ok: false, severity: 'reject', reason: '這個確認請求已經不在了' }
            if (cmd.params.answer !== 'confirm' && cmd.params.answer !== 'decline') return { ok: false, severity: 'reject', reason: '回答只能是確認或拒絕' }
            return { ok: true }
          },
          resolve(ctx, cmd, out) {
            const req = ctx.state.pending.find((p) => p.id === cmd.params.requestId)!
            if (cmd.params.answer === 'confirm') {
              ctx.emit('confirmed', { requestId: req.id, title: req.title })
              out.facts.push(`玩家確認：${req.title}`)
              k.run(ctx, [req.command], out, { cmd: req.command, source: cmd.source })
            } else {
              ctx.emit('declined', { requestId: req.id, title: req.title, command: req.command })
              out.facts.push(`玩家拒絕：${req.title}`)
              const def = k.command(req.command.type)
              if (def?.declined) k.withCause({ commandId: req.command.id, source: cmd.source }, () => k.scoped(true, () => def.declined!(ctx, req.command, out)))
            }
          },
        },
        {
          type: 'undo',
          tier: 1,
          description: '撤銷一項變化',
          label: '撤銷',
          unlisted: true,
          params: { eventId: '事件 id' },
          sources: ['ui'],
          validate(ctx, cmd) {
            const why = k.undoBlocker(ctx, String(cmd.params.eventId))
            return why ? { ok: false, severity: 'reject', reason: why } : { ok: true }
          },
          resolve(ctx, cmd) {
            const e = ctx.state.events.find((x) => x.id === cmd.params.eventId)!
            k.withCause({ commandId: `${UNDO_PREFIX}${e.id}`, source: 'ui' }, () => {
              k.eventDef(e.type)!.undo!(ctx, e)
              ctx.emit('undone', { eventId: e.id })
            })
          },
        },
      ],
    }
  }
}
