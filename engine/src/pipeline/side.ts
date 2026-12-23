// 場景的側欄（SceneModeDef.side；ADR 0051、dev/architecture.md §37）：正文寫好之後、和萃取同時，請便宜的 AI 寫場邊的人打的字、說的話。
//
// - 屬於那一版正文：寫進 NarrativeEntry.side，所以重生成、切換版本、倒回之後跟著對；再記一次不重寫。
// - 引擎排的（CrowdBrief.fixed：送東西、系統訊息）一定全部出現、各一次；AI 只寫其他人的話，寫不出來也不影響這一輪。
// - 沒寫出來時不補假的：source 'none' 加原因（原樣給玩家看），玩家可以再試一次（rerunSide）。通用的句子只在玩家關掉這種 AI 時用。
// - 一輪之外沒有輪次、判定、存回：呼叫與讀法和旁人的聲音同一套（pipeline/crowd.ts 的 ask）。

import { errorBrief, errorDetail, type ErrorNote } from '../ai/errors'
import { stableUnit } from '../core/rng'
import { clipText } from '../core/text'
import type { GameEvent, NarrativeBrief, NarrativeEntry, NarrativeSide, SideLine } from '../core/types'
import type { CrowdDef } from '../kernel/types'
import type { ComposedPrompt } from '../prompts/compose'
import { stageOf } from './context'
import { ask, inJob, inTurn } from './crowd'
import type { Session } from './session'
import { emit, moduleCtx, sceneLabel, turnScenes } from './session'
import { stateAt, syncTimeline } from './timeline'

/** 沒寫出來的原因最多存幾個字 */
export const SIDE_REASON_MAX = 500
/** 全部跳完最久多少毫秒 */
export const SIDE_SPAN_MAX = 45_000

export interface SideCallbacks {
  /** 側欄收到一則（照順序，含引擎排的）。介面用 releaseOffsets 決定什麼時候讓它出現 */
  onSide?: (line: SideLine) => void
  signal?: AbortSignal
}

export interface SideResult {
  side: NarrativeSide
  errors: ErrorNote[]
  /** 送出的提示詞；沒有呼叫 AI 時沒有 */
  prompt?: ComposedPrompt
}

const KINDS: ReadonlySet<unknown> = new Set(['gift', 'event', 'host', 'me'])
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/** 一則整理成 SideLine；不合格回 null。byAi：送東西、系統訊息、數字都不收（只有引擎能排），要寫是誰說的 */
function lineOf(x: unknown, byAi: boolean): SideLine | null {
  const o = (x && typeof x === 'object' ? x : {}) as Partial<Record<keyof SideLine, unknown>>
  const [who, said] = [text(o.who), text(o.text)]
  if (!said || (byAi && (!who || o.kind === 'gift' || o.kind === 'event'))) return null
  return {
    who,
    text: said,
    ...(KINDS.has(o.kind) ? { kind: o.kind as SideLine['kind'] } : {}),
    ...(!byAi && text(o.amount) ? { amount: text(o.amount) } : {}),
    ...(!byAi && typeof o.value === 'number' && Number.isFinite(o.value) ? { value: o.value } : {}),
    ...(o.regular === true ? { regular: true as const } : {}),
    ...(o.hot === true ? { hot: true as const } : {}),
  }
}

/** 這一輪的側欄是哪一種字：進行中的場景的；沒有時，這一輪剛離開的那一個的 */
function sideOf(s: Session): { def: CrowdDef; where: string } | null {
  for (const { scene } of turnScenes(s)) {
    const id = s.kernel.sceneMode(scene.mode)?.side
    const def = id === undefined ? undefined : s.kernel.crowdDef(id)
    if (def) return { def, where: `側欄（${sceneLabel(s, scene.mode)}）` }
  }
  return null
}

/**
 * 寫這一輪的側欄。不丟錯：呼叫失敗、拒答、模組寫錯的都變成 source 'none' 與原因，只剩引擎排的。這一輪不用寫（沒有側欄的場景、
 * 模組說沒有）→ null。hold：AI 寫出第一則之前先不給 onSide（再試一次時，沒寫出來畫面就不動）
 */
export async function writeSide(s: Session, x: { brief: NarrativeBrief; body: string }, cb: SideCallbacks = {}, hold = false): Promise<SideResult | null> {
  const found = sideOf(s)
  if (!found) return null
  const { def, where } = found
  const params: Record<string, unknown> = { ...x }
  const errors: ErrorNote[] = []
  const note = (e: unknown) => void errors.push({ where, detail: errorDetail(e) })
  const lines: SideLine[] = []
  let fixed: SideLine[] = []
  let pace = 0.5
  let held: SideLine[] | null = hold ? [] : null
  const send = (line: SideLine, byAi: boolean) => {
    lines.push(line)
    if (held && byAi) {
      const before = held
      held = null
      for (const l of before) show(l)
    }
    if (held) held.push(line)
    else show(line)
  }
  const show = (line: SideLine) => {
    try {
      cb.onSide?.(line)
    } catch (e) {
      note(e)
    }
  }
  const done = (side: Pick<NarrativeSide, 'source' | 'reason'>, prompt?: ComposedPrompt): SideResult => ({
    side: { lines, pace, source: side.source, ...(side.reason ? { reason: clipText(side.reason, SIDE_REASON_MAX - 1) } : {}) },
    errors,
    ...(prompt ? { prompt } : {}),
  })
  try {
    const brief = s.kernel.readOnly(() => def.build(moduleCtx(s), params))
    if (!brief) return null
    if (Number.isFinite(brief.pace)) pace = Math.min(1, Math.max(0, brief.pace!))
    const own = (brief.fixed ?? []).flatMap(({ after, item }) => {
      const line = lineOf(item, false)
      return line ? [{ after, item: line }] : []
    })
    // 和 ask 排的順序相同（sort 是穩定的）
    fixed = [...own].sort((a, b) => a.after - b.after).map((f) => f.item)
    const mine = new Set<unknown>(fixed)
    const off = s.options.side === false
    const r = await ask(
      s,
      {
        ...def,
        // 一行讀壞了只丟那一行：正文已經寫好了，不因為側欄整輪重來。id 留著擋重複，不存
        parse(ctx, raw, p, i) {
          try {
            const made = def.parse(ctx, raw, p, i)
            const line = lineOf(made, true)
            const id = (made as { id?: unknown } | null)?.id
            return line && typeof id === 'string' ? { ...line, id } : line
          } catch (e) {
            note(e)
            return null
          }
        },
        ...(def.fallback ? { fallback: (ctx, p) => def.fallback!(ctx, p).flatMap((l) => lineOf(l, true) ?? []) } : {}),
      },
      { ...brief, fixed: own },
      params,
      {
        signal: cb.signal ?? new AbortController().signal,
        spare: off ? 'only' : 'never',
        send(item) {
          const { id: _id, ...line } = item as SideLine & { id?: string }
          send(line, !mine.has(item))
        },
      },
    )
    errors.push(...(r.errors ?? []).map((e) => ({ ...e, where })))
    // 停下、一則都沒寫：引擎排的照樣全部在
    if (r.source === 'none') for (const l of fixed.slice(lines.length)) send(l, false)
    return done({ source: off ? 'fallback' : r.source, reason: r.reason }, r.prompt)
  } catch (e) {
    note(e)
    lines.splice(0, lines.length, ...fixed)
    return done({ source: 'none', reason: errorBrief(e) })
  }
}

/**
 * 最近一輪的側欄沒寫出來（source 'none'）時，用同一批素材再要一次。寫出來才存（side_written 標 manual、帶版本 id：每個分支都有，
 * 那一版不在的分支略過），沒寫出來就維持原樣。回傳這一次的結果。onSide 從 AI 寫出第一則才開始，順序是新的整份（介面把舊的清掉重跳）。
 * 一輪進行中、或已經寫好了時丟 Error
 */
export async function rerunSide(s: Session, cb: SideCallbacks = {}): Promise<NarrativeSide> {
  if (inTurn(s)) throw new Error('這一輪還在進行')
  const entry = s.state.narrative.at(-1)
  if (entry?.side?.source !== 'none') throw new Error(entry?.side ? '這一段已經寫好了' : '這一輪沒有側欄')
  const { versionId, body, side } = entry
  const at = (test: (e: GameEvent) => boolean) => s.state.events.filter(test).at(-1)
  const told = at((e) => e.type === 'narration_written' && (e.payload.entry as NarrativeEntry).versionId === versionId)
  const resolved = at((e) => e.type === 'turn_resolved')
  if (!told || !resolved || told.seq <= s.timeline.root.seq) throw new Error('這一輪是在舊版本存的，不能再寫一次')
  // 正文剛寫好的那一刻：材料、排好的都和第一次相同
  const past: Session = { ...s, state: stateAt(s, s.state.branchId, told.seq) }
  const { quiet: _quiet, remote: _remote, ...judged } = structuredClone(resolved.payload.brief as NarrativeBrief)
  const brief: NarrativeBrief = { ...judged, ...stageOf(past) }
  const { items, source, reason } = await inJob(
    s,
    `side ${versionId}`,
    { ...(cb.onSide ? { onItem: (l) => cb.onSide!(l as SideLine) } : {}), ...(cb.signal ? { signal: cb.signal } : {}) },
    async (signal, send) => {
      const got = await writeSide(past, { brief, body }, { onSide: send, signal }, true)
      if (!got) return { items: [], source: 'none' }
      if (got.side.source !== 'none') {
        syncTimeline(s)
        s.kernel.withCause({ source: 'ui', manual: true }, () => emit(s, 'side_written', { versionId, ...got.side }))
      }
      const { lines, pace: _pace, ...rest } = got.side
      return { items: lines, ...rest }
    },
  )
  return { lines: items.length ? (items as SideLine[]) : side.lines, pace: side.pace, source, ...(reason ? { reason } : {}) }
}

const lively = (l: SideLine | undefined) => l?.kind === 'gift' || l?.kind === 'event' || l?.hot === true

/**
 * 每一則什麼時候出現：相對第一則的毫秒（純函式，遞增）。pace 0 平均 2.4 秒一則、1 平均 0.5 秒；同一個 seed（例：版本 id）結果相同。
 * 送東西、系統訊息、熱鬧的前後跳得快；全部不超過 SIDE_SPAN_MAX。收到新的一則就整份再算一次
 */
export function releaseOffsets(lines: readonly SideLine[], pace: number, seed: string): number[] {
  const p = Math.min(1, Math.max(0, Number.isFinite(pace) ? pace : 0.5))
  let at = 0
  const out = lines.map((l, i) => (i === 0 ? 0 : (at += (2400 + (500 - 2400) * p) * (0.5 + stableUnit(i, seed)) * (lively(l) || lively(lines[i - 1]) ? 0.4 : 1))))
  const scale = at > SIDE_SPAN_MAX ? SIDE_SPAN_MAX / at : 1
  return out.map((t) => Math.round(t * scale))
}
