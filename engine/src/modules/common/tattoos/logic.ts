// 刺青與紋身的資料、位置與遮不遮得住。每個位置各一欄文字：刺青一直留著，紋身幾天後自己消失。

import type { ListDef, ModuleContext, World } from '../../../kernel'
import { clipText, nameKey } from '../../../kernel'

export const TATTOOS_ID = 'tattoos'
export const TEXT_MAX = 40
export const KINDS = { ink: '刺青', temp: '紋身' } as const
export type Kind = keyof typeof KINDS

export interface Tattoo {
  /** 圖案、大小、顏色，一句話（「細線玫瑰，黑灰」） */
  text: string
  at: number
  /** 紋身才有：到什麼時候自己消失 */
  until?: number
}

export interface TattoosState {
  /** 位置 id → 刺青 */
  ink: Record<string, Tattoo>
  /** 位置 id → 紋身 */
  temp: Record<string, Tattoo>
}

export interface Spot {
  id: string
  name: string
  aliases?: string[]
  /** 哪些部位的衣物會遮住（衣櫃的部位 id） */
  coveredBy?: string[]
  /** 名稱有這些字的衣物遮不住（「低胸」露出胸口） */
  shownBy?: string[]
  /** 只有名稱有這些字的衣物才遮得住（「長褲」才遮小腿） */
  onlyBy?: string[]
  /** 私密的位置：不畫進形象圖 */
  intimate?: boolean
}

export const SIZES = ['小', '中', '大'] as const
export type Size = (typeof SIZES)[number]

export interface Design {
  text: string
  spots: string[]
  /** 分類（面板的分節） */
  group?: string
  size?: Size
}

export interface TattoosData {
  /** 紋身幾天後消失 */
  days: number
  /** 可以刺青的地點 id（名稱有「刺青」「紋身」的地點也算） */
  studios: string[]
  /** 店裡的價錢（元）：刺青照大小，紋身與除掉各一個價 */
  prices: { ink: Record<Size, number>; temp: number; clear: number }
  spots: Spot[]
  /** 圖案建議：填的時候可以直接點 */
  designs: Design[]
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const list = (v: unknown) => (Array.isArray(v) ? v : []).filter(isObj)

const DEFAULT_PRICES = { ink: { 小: 600, 中: 1800, 大: 6000 }, temp: 120, clear: 1200 }

const strs = (v: unknown) => (Array.isArray(v) ? v : []).map(str).filter(Boolean)
const cost = (v: unknown, dflt: number) => (Number.isInteger(v) && (v as number) >= 1 ? (v as number) : dflt)

/** 不信任資料（玩家改得到，也可能是匯入的）：認不出來的位置、圖案略過，價錢不對用預設 */
function parse(raw: Record<string, unknown>): TattoosData {
  const prices = isObj(raw.prices) ? raw.prices : {}
  const ink = isObj(prices.ink) ? prices.ink : {}
  const spots = list(raw.spots).filter((s) => str(s.id) && str(s.name)) as unknown as Spot[]
  return {
    days: typeof raw.days === 'number' && raw.days > 0 ? raw.days : 5,
    studios: strs(raw.studios),
    prices: { ink: { 小: cost(ink.小, DEFAULT_PRICES.ink.小), 中: cost(ink.中, DEFAULT_PRICES.ink.中), 大: cost(ink.大, DEFAULT_PRICES.ink.大) }, temp: cost(prices.temp, DEFAULT_PRICES.temp), clear: cost(prices.clear, DEFAULT_PRICES.clear) },
    spots,
    designs: list(raw.designs).flatMap((d): Design[] => {
      const text = textArg(d.text)
      const size = SIZES.find((s) => s === d.size)
      return text ? [{ text, spots: strs(d.spots).filter((id) => spots.some((s) => s.id === id)), ...(str(d.group) ? { group: str(d.group) } : {}), ...(size ? { size } : {}) }] : []
    }),
  }
}

// World 載入後不變，可以快取
const cache = new WeakMap<World, TattoosData>()

export function dataOf(world: World): TattoosData {
  let d = cache.get(world)
  if (!d) {
    const raw = world.modules?.[TATTOOS_ID]
    cache.set(world, (d = parse(isObj(raw) ? raw : {})))
  }
  return d
}

/** 玩家可以在世界書畫面編輯的圖案目錄（ADR 0072） */
export const tattooLists: ListDef[] = [
  {
    id: 'tattoos.designs',
    title: '刺青',
    unit: '款刺青',
    note: '刺青店的圖案目錄。店裡也可以直接說想要的，不一定要在這裡。',
    path: ['designs'],
    key: 'text',
    fields: (world) => [
      { id: 'text', label: '圖案', kind: 'text', chars: TEXT_MAX, required: true, hint: '圖案與顏色，一句話（例：細線玫瑰，黑灰）' },
      { id: 'group', label: '分類', kind: 'text', chars: 10, filter: true, brief: true, hint: '店裡照這個分組' },
      { id: 'size', label: '大小', kind: 'choice', options: SIZES.map((s) => ({ id: s, name: s })), required: true, filter: true, brief: true, hint: '決定價錢與花多久' },
      { id: 'spots', label: '建議的位置', kind: 'choices', options: dataOf(world).spots.map((s) => ({ id: s.id, name: s.name })), required: true },
    ],
  },
]

export function dataProblems(raw: unknown): string[] {
  if (raw === undefined) return []
  if (!isObj(raw)) return ['刺青的資料要是物件']
  const out: string[] = []
  const ids = new Set<string>()
  for (const s of list(raw.spots)) {
    if (!str(s.id) || !str(s.name)) out.push('刺青的位置有一筆沒有 id 或 name')
    else if (ids.has(str(s.id))) out.push(`刺青的位置「${str(s.id)}」重複`)
    ids.add(str(s.id))
  }
  for (const d of list(raw.designs)) {
    if (!str(d.text) || [...str(d.text)].length > TEXT_MAX) out.push(`刺青的圖案「${str(d.text)}」要是 1–${TEXT_MAX} 個字`)
    if (!Array.isArray(d.spots) || !d.spots.length) out.push(`刺青的圖案「${str(d.text)}」沒有 spots`)
    else for (const s of d.spots) if (!ids.has(String(s))) out.push(`刺青的圖案「${str(d.text)}」的位置「${String(s)}」不在 spots`)
  }
  if (raw.prices !== undefined) {
    const p = raw.prices as Partial<TattoosData['prices']>
    for (const n of [p.ink?.小, p.ink?.中, p.ink?.大, p.temp, p.clear]) if (!Number.isInteger(n) || n! < 1) out.push('刺青的 prices 要有 ink 的小、中、大與 temp、clear，都是正整數')
  }
  if (raw.days !== undefined && !(typeof raw.days === 'number' && raw.days > 0)) out.push('刺青的 days 要是正數')
  return out
}

export const stateOf = (ctx: ModuleContext): TattoosState => ctx.slice<TattoosState>(TATTOOS_ID) ?? { ink: {}, temp: {} }

export const kindOf = (v: unknown): Kind | undefined => (['ink', 'temp'] as const).find((k) => v === k || v === KINDS[k])
export const textArg = (v: unknown) => clipText(str(v).replace(/\s+/g, ' ').replace(/。$/, ''), TEXT_MAX)

/** 位置：id、名稱、別名；都對不到時，寫的字裡包含的最長一個（「左邊腳踝內側」→ 腳踝） */
export function spotOf(ctx: ModuleContext, ref: unknown): Spot | undefined {
  const key = nameKey(str(ref))
  if (!key) return undefined
  const { spots } = dataOf(ctx.world)
  const names = (s: Spot) => [s.name, ...(s.aliases ?? [])].map(nameKey)
  return (
    spots.find((s) => nameKey(s.id) === key || names(s).includes(key)) ??
    spots
      .map((s) => ({ s, n: Math.max(0, ...names(s).filter((x) => key.includes(x)).map((x) => x.length)) }))
      .filter((x) => x.n)
      .sort((a, b) => b.n - a.n)[0]?.s
  )
}

/** 現在的穿著遮不遮得住這個位置 */
export function covered(ctx: ModuleContext, spot: Spot): boolean {
  const worn = ctx.query<{ item: string; slots: string[] }[]>('wardrobe.worn') ?? []
  return worn.some((w) => {
    if (!w.slots.some((s) => spot.coveredBy?.includes(s))) return false
    const name = ctx.query<{ name: string } | null>('inventory.item', w.item)?.name ?? ''
    if (spot.shownBy?.some((k) => name.includes(k))) return false
    return !spot.onlyBy || spot.onlyBy.some((k) => name.includes(k))
  })
}

export interface TattooView extends Tattoo {
  kind: Kind
  spot: Spot
  covered: boolean
}

/** 身上有的，照位置的順序 */
export function tattoosOf(ctx: ModuleContext): TattooView[] {
  const st = stateOf(ctx)
  return dataOf(ctx.world).spots.flatMap((spot) =>
    (['ink', 'temp'] as const).flatMap((kind) => {
      const t = st[kind][spot.id]
      return t ? [{ ...t, kind, spot, covered: covered(ctx, spot) }] : []
    }),
  )
}

// ---- 店與貼紙 ----

/** 這裡可以刺青嗎：世界資料列的店，或正文新建的、名稱看得出來的地點 */
export function studioHere(ctx: ModuleContext): boolean {
  const here = ctx.state.locationId
  const name = ctx.query<{ name: string } | null>('core.space.find', here)?.name ?? ''
  return dataOf(ctx.world).studios.includes(here) || /刺青|紋身/.test(name)
}

export const studioOpen = (ctx: ModuleContext): boolean => ctx.query<boolean>('hours.isOpen', ctx.state.locationId) !== false

export const money = (ctx: ModuleContext, n: number) => ctx.query<string>('economy.format', n) ?? `${n} 元`

const STICKER = '紋身貼紙'

export interface Sticker {
  id: string
  name: string
  quantity: number
  /** 貼上去的樣子：名稱拿掉「紋身貼紙」，加上顏色或細節 */
  text: string
}

/** 身邊的紋身貼紙（名稱裡有「紋身貼紙」的物品） */
export function stickersOf(ctx: ModuleContext): Sticker[] {
  return (ctx.query<{ id: string; name: string; detail?: string; quantity: number }[]>('inventory.items') ?? [])
    .filter((i) => i.name.includes(STICKER) && ctx.query<boolean>('inventory.accessible', i.id) === true)
    .map((i) => ({ id: i.id, name: i.name, quantity: i.quantity, text: textArg([i.name.replace(STICKER, '').replace(/[（）()]/g, '').trim() || '貼紙圖案', i.detail].filter(Boolean).join('，')) }))
}

export function stickerOf(ctx: ModuleContext, ref: unknown): Sticker | undefined {
  const id = ctx.query<string | null>('inventory.find', ref)
  return stickersOf(ctx).find((s) => s.id === id)
}
