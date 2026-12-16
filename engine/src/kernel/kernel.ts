// Kernel：把載入的模組組成一個遊戲。指令匯流排（01 章 §3）、事件的唯一寫入點（§5）、
// tick、prompt 片段、萃取提示與狀態欄都從這裡出入。kernel 本身不認得任何具體的系統。

import type { GameState } from '../core/state'
import type { Command, CommandSource, GameEvent } from '../core/types'
import { MINUTES_PER_DAY } from '../core/types'
import type { TaskId } from '../prompts/types'
import type { World } from '../world/types'
import type {
  CommandHandler,
  EventReducer,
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

const DEFAULT_SOURCES: Record<1 | 2 | 3, CommandSource[]> = {
  1: ['ui', 'intent', 'system', 'director'],
  2: ['intent', 'extraction', 'system', 'director'],
  3: ['intent', 'extraction', 'system', 'director'],
}

export const emptyResolution = (): Resolution => ({ facts: [], events: [], rejected: [], pending: [] })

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
  private reducers = new Map<string, { module: string; fn: EventReducer }>()
  private handlers = new Map<string, { module: string; def: CommandHandler }>()
  private queries = new Map<string, QueryFn>()
  private validators: ValidationRule[] = []
  private ticks: TickHandler[] = []
  private fragments: PromptFragment[] = []
  private hints: ExtractionHint[] = []
  private groups: StatusGroup[] = []

  constructor(modules: GameModule[]) {
    this.modules = sortModules(modules)
    for (const m of this.modules) {
      for (const [type, fn] of Object.entries(m.events ?? {})) {
        const prev = this.reducers.get(type)
        if (prev) throw new KernelError(`事件「${type}」同時屬於「${prev.module}」與「${m.id}」`)
        this.reducers.set(type, { module: m.id, fn })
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
    }
    this.fragments.sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
    this.groups.sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
  }

  has(moduleId: string): boolean {
    return this.modules.some((m) => m.id === moduleId)
  }

  /** 補上缺少的模組狀態（新局，或讀到加了新模組之前的存檔） */
  ensureState(state: GameState, world: World): void {
    state.modules ??= {}
    for (const m of this.modules) {
      if (m.initState && !(m.id in state.modules)) state.modules[m.id] = m.initState(world, state)
    }
  }

  // ---- 事件 ----

  /** 套用一個事件：記進日誌，交給擁有者的 reducer；沒有擁有者的事件只記錄 */
  apply(state: GameState, e: GameEvent): void {
    state.events.push(e)
    this.reducers.get(e.type)?.fn(state, e)
  }

  emit(state: GameState, type: string, payload: Record<string, unknown> = {}): GameEvent {
    const e: GameEvent = { id: `ev${state.nextSeq}`, seq: state.nextSeq, turn: state.turn, type, payload, at: state.time }
    state.nextSeq += 1
    this.apply(state, e)
    return e
  }

  /** 從事件日誌重建狀態（事件溯源）：base 是開局時的狀態 */
  replay(base: GameState, events: GameEvent[]): GameState {
    const s = structuredClone(base)
    s.events = []
    for (const e of events) this.apply(s, e)
    s.nextSeq = (events.at(-1)?.seq ?? 0) + 1
    return s
  }

  ctx(s: { state: GameState; world: World }): ModuleContext {
    const k = this
    return {
      get state() {
        return s.state
      },
      world: s.world,
      emit: (type, payload) => k.emit(s.state, type, payload ?? {}),
      slice: <T>(id: string) => s.state.modules?.[id] as T | undefined,
      query: <T>(name: string, ...args: unknown[]) => {
        const fn = k.queries.get(name)
        return fn ? (fn(k.ctx(s), ...args) as T) : undefined
      },
      has: (id) => k.has(id),
    }
  }

  // ---- 指令 ----

  command(type: string): CommandHandler | undefined {
    return this.handlers.get(type)?.def
  }

  sourcesOf(def: CommandHandler): CommandSource[] {
    return def.sources ?? DEFAULT_SOURCES[def.tier]
  }

  /** 某個來源可以用的指令清單（給意圖解析器、萃取器的說明） */
  describe(source: CommandSource): string {
    return [...this.handlers.values()]
      .map((h) => h.def)
      .filter((d) => this.sourcesOf(d).includes(source))
      .map((d) => {
        const ps = Object.entries(d.params)
          .map(([k, v]) => `${k}: ${v}`)
          .join('；')
        return `- ${d.type}：${d.description}${ps ? `（參數 ${ps}）` : ''}`
      })
      .join('\n')
  }

  /**
   * 執行一批指令：來源檢查 → 驗證（模組的 validate 與跨指令規則）→ 需要確認的先擱置 → resolve。
   * confirmed：玩家已在介面上確認過的指令 id（不再要求確認）。
   */
  resolve(ctx: ModuleContext, cmds: Command[], out: Resolution = emptyResolution(), confirmed: string[] = []): Resolution {
    const before = ctx.state.events.length
    for (const raw of cmds) {
      const def = this.command(raw.type)
      if (!def) {
        out.rejected.push(`「${raw.type}」不是可用的行動`)
        continue
      }
      if (!this.sourcesOf(def).includes(raw.source)) {
        out.rejected.push(`「${raw.type}」不能由 ${raw.source} 發出`)
        continue
      }
      let cmd = raw
      let ok = true
      const checks = [
        ...(def.validate ? [(c: Command) => def.validate!(ctx, c)] : []),
        ...this.rulesFor(raw.type).map((r) => (c: Command) => r.check(ctx, c)),
      ]
      for (const check of checks) {
        const r = check(cmd)
        if (r.ok) continue
        if (r.severity === 'clamp' && r.fixed) {
          cmd = r.fixed
          continue
        }
        if (r.severity === 'ask_player') {
          if (confirmed.includes(cmd.id)) continue
          out.pending.push({ command: cmd, title: cmd.type, summary: r.reason, consequences: [] })
        } else {
          out.rejected.push(`${cmd.type}：${r.reason}`)
        }
        ok = false
        break
      }
      if (!ok) continue
      if (def.confirm && !confirmed.includes(cmd.id)) {
        const req = def.confirm(ctx, cmd)
        if (req) {
          out.pending.push(req)
          continue
        }
      }
      def.resolve(ctx, cmd, out)
    }
    out.events.push(...ctx.state.events.slice(before).filter((e) => !out.events.includes(e)))
    return out
  }

  private rulesFor(type: string): ValidationRule[] {
    return this.validators.filter((r) => !r.appliesTo || r.appliesTo.includes(type))
  }

  // ---- 時間推進 ----

  /** 時間從 span.from 推進到 span.to 之後，跑 tick（依模組順序） */
  runTicks(ctx: ModuleContext, span: TimeSpan, out: Resolution = emptyResolution()): Resolution {
    if (span.to <= span.from) return out
    const before = ctx.state.events.length
    const crossed = (unit: number) => Math.floor(span.to / unit) > Math.floor(span.from / unit)
    for (const t of this.ticks) {
      if (t.interval === 'on_time_advance' || (t.interval === 'hour' && crossed(60)) || (t.interval === 'day' && crossed(MINUTES_PER_DAY))) {
        t.run(ctx, span, out)
      }
    }
    out.events.push(...ctx.state.events.slice(before))
    return out
  }

  // ---- 給 AI 與介面 ----

  promptFragments(ctx: ModuleContext, task: TaskId, placement: PromptFragment['placement']): { id: string; title: string; text: string }[] {
    const out: { id: string; title: string; text: string }[] = []
    for (const f of this.fragments) {
      if (f.placement !== placement || !(f.tasks ?? ['narration']).includes(task)) continue
      const text = f.render(ctx)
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
      const items = g.render(ctx)
      if (items && items.length) out.push({ id: g.id, title: g.title, ...(g.icon ? { icon: g.icon } : {}), items })
    }
    return out
  }
}
