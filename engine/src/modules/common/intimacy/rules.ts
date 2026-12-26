// intimacy 的型別與算式（工單 M10-intimacy §1、§3–§5；ADR 0056）。換算全在這裡，不擲骰。

import type { GameState, GameTime, ModuleContext, World } from '../../../kernel'

export const INTIMACY_ID = 'intimacy'
/** 場景模式的 id */
export const INTIMATE = 'intimate'
/** 一段一段來：每一輪花的分鐘數 */
export const ROUND_MINUTES = 10
/** 一次寫完、只帶過：連算幾輪 */
export const PLANNED_ROUNDS = 4

export type Style = 'steps' | 'once' | 'fade'
export type Left = 'moved' | 'slept'
export interface Levels {
  initiative: number
  intensity: number
  fit: number
  mine: number
}
/** 一邊的興奮與滿意（存的不取整） */
export interface Side {
  heat: number
  joy: number
}
export interface Meters {
  /** 主角那一份主導；對方是 100 減它 */
  lead: number
  me: Side
  them: Side
  /** 到頂的次數（兩邊合計） */
  peaks: number
}
/** 進行中的一段 */
export interface Now extends Meters {
  with: string[]
  price?: number
  rounds: number
  /** 開始的地點：主角不在這裡了就離開場景 */
  place: string
  stopped?: true
  /** 主角自己走開或睡了：下一次結算這一輪之前離開，照玩家結束算 */
  left?: Left
  /** 這一輪意圖解析看出的等級；只在同一輪有效 */
  step?: Levels & { turn: number }
}
/** 一次寫完、只帶過：結果先算好，正文寫成了才記 */
export interface Due extends Meters {
  turn: number
  since: GameTime
  with: string[]
  price?: number
  style: Exclude<Style, 'steps'>
  intensity: number
  done?: true
  /** 正文寫對方沒答應或中途停下：不記 */
  stopped?: true
}
/** 一段一段來剛結束的那一段 */
export interface Last {
  with: string[]
  fromTurn: number
  turn: number
  how: 'end' | 'stopped' | 'early' | 'interrupted'
  /** 判定結果的一句（沒有時空字串） */
  result: string
}
export interface IntimacyState {
  now: Now | null
  due: Due | null
  last: Last | null
  /** 最近一次引擎記好帳的輪次（貢獻點 settledThisTurn） */
  booked: { turn: number; from: string[]; body: boolean } | null
  /** 上一次和這個人結算的時間 */
  settledAt: Record<string, GameTime>
  /** 和每個人做完幾次、收過錢的幾次與總額（舊存檔沒有） */
  log?: Record<string, Tally>
}

export interface Tally {
  count: number
  last: GameTime
  paidCount: number
  paid: number
}

export const stateOf = (ctx: ModuleContext) => ctx.state.modules[INTIMACY_ID] as IntimacyState
export const slice = (state: GameState) => state.modules[INTIMACY_ID] as IntimacyState

// ---- 參數 ----

const numberOf = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) ? n : undefined
}
const level = (v: unknown, min: number, max: number, neutral: number) => {
  const n = numberOf(v)
  return n === undefined ? neutral : Math.max(min, Math.min(max, Math.round(n))) || 0
}
export const NEUTRAL: Levels = { initiative: 0, intensity: 1, fit: 0, mine: 0 }
export const levelsOf = (p: Record<string, unknown>): Levels => ({
  initiative: level(p.initiative, -2, 2, NEUTRAL.initiative),
  intensity: level(p.intensity, 0, 3, NEUTRAL.intensity),
  fit: level(p.fit, -1, 1, NEUTRAL.fit),
  mine: level(p.mine, -1, 1, NEUTRAL.mine),
})

/** 價錢的上限：再大帳務可能拒收（超出能記錄的範圍），當沒寫 */
const PRICE_MAX = 1_000_000_000

/** 價錢：1 到上限的整數（逗號、貨幣符號略過）；看不懂時當沒寫 */
const priceNumber = (v: unknown) => numberOf(typeof v === 'string' ? v.replace(/[,，\s¥￥$元]/g, '') : v)
export const priceTooBig = (v: unknown): boolean => (priceNumber(v) ?? 0) > PRICE_MAX
export function priceOf(v: unknown): number | undefined {
  const n = priceNumber(v)
  return n !== undefined && n >= 1 && n <= PRICE_MAX && Number.isInteger(n) ? n : undefined
}

// ---- 算式 ----

const clamp = (n: number) => Math.max(0, Math.min(100, n))
/** 滿意靠近的目標：依合不合意（−1、0、1） */
const GOAL = [20, 55, 85]

/** 起始值；有談價錢時對方的主導多一點 */
export const startMeters = (price: number | undefined): Meters => ({ lead: price === undefined ? 50 : 40, me: { heat: 10, joy: 40 }, them: { heat: 10, joy: 40 }, peaks: 0 })

function moveSide(p: Side, like: number, extra: number, intensity: number): { side: Side; peak: boolean } {
  let heat = clamp(p.heat + (intensity === 0 ? -5 : intensity * 8 + like * 4))
  let joy = p.joy + (clamp(GOAL[like + 1]! + extra) - p.joy) / 3
  const peak = heat >= 100
  if (peak) {
    heat = 40
    joy = clamp(joy + 10)
  }
  return { side: { heat, joy }, peak }
}

/** 一輪。bonus：性愛加成（0–0.3），只加在對方滿意的目標上 */
export function advance(m: Meters, l: Levels, bonus: number): { next: Meters; mine: boolean; theirs: boolean } {
  const me = moveSide(m.me, l.mine, 0, l.intensity)
  const them = moveSide(m.them, l.fit, 50 * bonus, l.intensity)
  return { next: { lead: clamp(m.lead + l.initiative * 8), me: me.side, them: them.side, peaks: m.peaks + Number(me.peak) + Number(them.peak) }, mine: me.peak, theirs: them.peak }
}

// ---- 換成文字（比較之前先取整） ----

export const leadWord = (lead: number, names: string) => (Math.round(lead) <= 35 ? `${names}帶著節奏` : Math.round(lead) >= 65 ? '主角帶著節奏' : '你來我往')
export const heatWord = (heat: number) => (Math.round(heat) < 30 ? '還很平靜' : Math.round(heat) >= 65 ? '很投入' : '漸漸投入')
export const joyWord = (joy: number) => (Math.round(joy) < 35 ? '不太合意' : Math.round(joy) >= 65 ? '很滿足' : '還算合意')

// ---- 小費與壓力 ----

export interface TipRow {
  from: number
  rate: number
}
const DEFAULT_TIPS: TipRow[] = [
  { from: 50, rate: 0.1 },
  { from: 65, rate: 0.2 },
  { from: 80, rate: 0.3 },
]
const rawTips = (world: World): unknown => (world.modules?.[INTIMACY_ID] as { tips?: unknown } | undefined)?.tips
const isTipRow = (r: unknown): r is TipRow => {
  const x = r as TipRow | null
  return !!x && typeof x === 'object' && Number.isFinite(x.from) && Number.isFinite(x.rate) && x.rate >= 0
}

/** 世界資料的檔次（寫壞的列略過；一列都沒有用預設） */
export function tipRows(world: World): TipRow[] {
  const raw = rawTips(world)
  const rows = Array.isArray(raw) ? raw.filter(isTipRow) : []
  return rows.length ? rows : DEFAULT_TIPS
}

export function tipDataProblems(world: World): string[] {
  const raw = rawTips(world)
  if (raw === undefined) return []
  if (!Array.isArray(raw)) return ['小費檔次（modules.intimacy.tips）要是一個清單']
  return raw.flatMap((r, i) => (isTipRow(r) ? [] : [`小費檔次（modules.intimacy.tips）第 ${i + 1} 列要有數字 from 與 0 以上的 rate`]))
}

/** 價錢乘上對方滿意的檔次，四捨五入到 10 元 */
export function tipOf(world: World, price: number, joy: number): number {
  const j = Math.round(joy)
  const row = tipRows(world)
    .filter((r) => j >= r.from)
    .sort((a, b) => b.from - a.from)[0]
  return row ? Math.round((price * row.rate) / 10) * 10 : 0
}

/** 結束時主角的壓力變化（看主角自己的滿意） */
export const stressDelta = (mine: number) => (Math.round(mine) >= 70 ? -8 : Math.round(mine) >= 50 ? -4 : 0)
