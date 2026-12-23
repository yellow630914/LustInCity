// 手上的方向還算不算數、現在能不能給下一個（工單 §2）。全部只讀。

import type { ModuleContext, TurnRecord } from '../../../kernel'
import { foldText, mentions, MINUTES_PER_DAY, NARRATIVE_MODE } from '../../../kernel'
import { BREATH_IMPORTANCE, BREATH_RECORDS, DIRECTOR_ID, GAP_TURNS, PACE, SHOWN_TURNS, type Direction, type DirectorState } from './types'

const EMPTY: DirectorState = { level: 'off', wish: '', avoid: '', current: null, seeds: [], asked: null, past: [] }

export const stateOf = (ctx: ModuleContext): DirectorState => ctx.slice<DirectorState>(DIRECTOR_ID) ?? EMPTY

/**
 * 給過這個方向的紀要：從它看得到的那一輪起、有正文（narrativeLine 不是空的）、不在場景模式的（場景中不給）。
 * 安靜的一輪沒有 narrativeLine，不算
 */
const shown = (ctx: ModuleContext, d: Direction): TurnRecord[] =>
  ctx.state.records.filter((r) => r.turn >= d.turn && r.sceneMode === NARRATIVE_MODE && !!r.narrativeLine.trim())

/** 手上還算數的方向；給滿了的當作沒有（下一個寫進來時蓋掉） */
export function liveDirection(ctx: ModuleContext): Direction | null {
  const d = stateOf(ctx).current
  return d && shown(ctx, d).length < SHOWN_TURNS ? d : null
}

/** 上一個方向是哪一輪離手的：給滿的那一輪，或玩家拿掉的那一輪 */
function freedAt(ctx: ModuleContext): number | undefined {
  const st = stateOf(ctx)
  return (st.current ? shown(ctx, st.current)[SHOWN_TURNS - 1]?.turn : undefined) ?? st.freed
}

/** 現在寫下的方向第一個看得到它的是哪一輪：這一輪的正文已經寫了就是下一輪 */
export const visibleTurn = (ctx: ModuleContext): number => ctx.state.narrative.at(-1)?.turn === ctx.state.turn ? ctx.state.turn + 1 : ctx.state.turn

/** 身上有沒有擋住移動的狀態（例：被關著）；沒有身體模組時沒有 */
const heldInPlace = (ctx: ModuleContext): boolean =>
  (ctx.query<{ blocks?: string[] }[]>('body.statuses') ?? []).some((s) => s.blocks?.includes('move'))

/** 不管是鉤子還是 AI 想的，現在能不能接一個新的方向 */
function canTake(ctx: ModuleContext): boolean {
  const st = stateOf(ctx)
  if (st.level === 'off' || ctx.state.scene || liveDirection(ctx) || heldInPlace(ctx)) return false
  const freed = freedAt(ctx)
  return freed === undefined || visibleTurn(ctx) - freed >= GAP_TURNS
}

/** 到日子、該給的那一個鉤子（照日子，同一天照資料順序；一次一個） */
export function dueSeed(ctx: ModuleContext) {
  const today = Math.floor(ctx.state.time / MINUTES_PER_DAY) + 1
  const next = stateOf(ctx)
    .seeds.filter((s) => !s.used && s.day <= today)
    .sort((a, b) => a.day - b.day)[0]
  return next && canTake(ctx) ? next : null
}

/** 現在要不要請 AI 想一個（一輪的最後） */
export function shouldAsk(ctx: ModuleContext): boolean {
  const st = stateOf(ctx)
  // 鉤子還沒給完以前不另外問
  if (st.level === 'off' || st.seeds.some((s) => !s.used) || !canTake(ctx)) return false
  const pace = PACE[st.level]
  // 沒問過時從開局算起
  const last = st.asked ?? { turn: 0, time: ctx.world.start?.time ?? 0 }
  if (ctx.state.turn - last.turn < pace.turns || ctx.state.time - last.time < pace.days * MINUTES_PER_DAY) return false
  return !ctx.state.records.slice(-BREATH_RECORDS).some((r) => (r.importance ?? 2) >= BREATH_IMPORTANCE)
}

/** 這段文字有沒有提到玩家移除掉的人（移除的人不再出現） */
export function removedFilter(ctx: ModuleContext): (text: string) => boolean {
  const names = Object.values(ctx.state.npcs)
    .filter((n) => n.removed)
    .flatMap((n) => ctx.query<string[]>('core.people.names', n.id) ?? [n.name])
  return (text) => {
    if (!names.length) return false
    const folded = foldText(text)
    return names.some((n) => mentions(folded, n))
  }
}
