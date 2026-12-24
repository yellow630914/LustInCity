// 情趣用品的資料與判斷。物品本身在 inventory（組件 toy、wearable、bulky）；這裡只記開關與遙控器。

import type { ModuleContext } from '../../../kernel'

export const TOYS_ID = 'toys'

/** worn 戴在身上（肛塞、跳蛋）；held 拿在手上用（按摩棒）；fixed 大件，放在一個地方，搬不走（砲機） */
export type ToyUse = 'worn' | 'held' | 'fixed'
export const USE_NAMES: Record<ToyUse, string> = { worn: '穿戴', held: '手持', fixed: '大件' }

export const LEVELS = ['關', '弱', '強'] as const

export interface ToysState {
  /** 開著的：物品 id → 1 弱、2 強（關著的不記） */
  on: Record<string, number>
  /** 遙控器在別人手上的：物品 id → 人物 id */
  remote: Record<string, string>
}

export interface ToyView {
  id: string
  name: string
  description?: string
  use: ToyUse
  /** 有沒有開關 */
  power: boolean
  level: number
  /** 拿著遙控器的人（人物 id） */
  remote?: string
  worn: boolean
  /** 現在用得到：在身上、隨身，或在這裡 */
  near: boolean
  /** 開得了：穿戴的要戴著，其他的要在身邊 */
  ready: boolean
}

export const stateOf = (ctx: ModuleContext): ToysState => ctx.slice<ToysState>(TOYS_ID) ?? { on: {}, remote: {} }
export const personName = (ctx: ModuleContext, id: string) => ctx.query<string>('core.people.label', id) ?? id
export const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

interface Item {
  id: string
  name: string
  detail?: string
  description?: string
}

function viewOf(ctx: ModuleContext, it: Item): ToyView | null {
  const c = ctx.query<Record<string, unknown> | null>('inventory.components', it.id)
  const toy = c?.toy as { use?: unknown; power?: unknown } | undefined
  if (!toy || typeof toy !== 'object') return null
  const use: ToyUse = toy.use === 'worn' || toy.use === 'fixed' ? toy.use : 'held'
  const st = stateOf(ctx)
  const worn = ctx.query<boolean>('wardrobe.isWorn', it.id) === true
  const near = worn || ctx.query<boolean>('inventory.accessible', it.id) === true
  return {
    id: it.id,
    name: it.detail ? `${it.name}（${it.detail}）` : it.name,
    ...(it.description ? { description: it.description } : {}),
    use,
    power: toy.power === true,
    level: st.on[it.id] ?? 0,
    ...(st.remote[it.id] ? { remote: st.remote[it.id] } : {}),
    worn,
    near,
    ready: use === 'worn' ? worn : near,
  }
}

/** 現在開不了的原因；開得了時是空字串 */
export const whyNotReady = (t: ToyView) => (t.ready ? '' : t.near ? '要先戴上' : '不在身邊')

export const toysOf = (ctx: ModuleContext): ToyView[] => (ctx.query<Item[]>('inventory.items') ?? []).flatMap((i) => viewOf(ctx, i) ?? [])

export function toyOf(ctx: ModuleContext, ref: unknown): ToyView | null {
  const id = ctx.query<string | null>('inventory.find', ref)
  const it = id ? ctx.query<Item | null>('inventory.item', id) : null
  return it ? viewOf(ctx, it) : null
}

/** 「開著：弱，遙控器在陳先生手上」；都沒有時空字串 */
export function statusText(ctx: ModuleContext, t: Pick<ToyView, 'level' | 'remote'>): string {
  return [...(t.level ? [`開著：${LEVELS[t.level]}`] : []), ...(t.remote ? [`遙控器在${personName(ctx, t.remote)}手上`] : [])].join('，')
}
