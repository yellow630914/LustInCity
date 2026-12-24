// wardrobe 的事件（狀態只在這裡的 reducer 改；payload 不可變，放進狀態的物件要複製，INV-12）。
// 撤銷：萃取記錄的穿脫（recorded）、套裝、額外服飾、凌亂可以；引擎判定的（東西不見了自動脫下、額外服飾到期）不行。

import type { EventDef, GameEvent, GameState, ModuleContext } from '../../../kernel'
import { manyOf } from './commands'
import { clash } from './data'
import { invAccessible, invItem, carriedId } from './inv'
import { stateOf } from './look'
import { WARDROBE_ID } from './types'
import type { ExtraWear, OutfitPreset, WardrobeState, WornEntry } from './types'

const slice = (state: Pick<GameState, 'modules'>) => state.modules[WARDROBE_ID] as WardrobeState
const clone = <T>(x: T): T => structuredClone(x)
const entries = (v: unknown) => (Array.isArray(v) ? (v as WornEntry[]) : [])
const extraOf = (p: Record<string, unknown>) => p.extra as ExtraWear
const presetOf = (v: unknown) => v as OutfitPreset
const names = (e: GameEvent): Record<string, string> => (typeof e.payload.names === 'object' && e.payload.names !== null ? (e.payload.names as Record<string, string>) : {})
const nameOf = (e: GameEvent, w: WornEntry) => names(e)[w.item] ?? w.item
const list = (e: GameEvent, ws: WornEntry[]) => ws.map((w) => nameOf(e, w)).join('、')

/** 穿脫的摘要：換上上班裝／換上白色襯衫／脫下外套（收進衣櫃）／（東西不見了）白色襯衫不在身上了 */
function outfitSummary(e: GameEvent): string | null {
  const on = entries(e.payload.on)
  const off = entries(e.payload.off)
  if (e.payload.reason === 'gone') return off.length ? `${list(e, off)}不在身上了` : null
  if (e.payload.reason === 'undo') return null
  const preset = typeof e.payload.preset === 'string' ? e.payload.preset : ''
  // stowed：脫下的衣物的去處（收進通勤包／收進衣櫃／拿在手上）；舊事件沒有
  const stowed = off.length && typeof e.payload.stowed === 'string' && e.payload.stowed ? `（${e.payload.stowed}）` : ''
  if (on.length) return `換上${preset || list(e, on)}${off.length ? `，換下${list(e, off)}${stowed}` : ''}`
  return off.length ? `脫下${list(e, off)}${stowed}` : null
}

/** 撤銷穿脫：反向（on ↔ off）；要重新穿上的不在隨身時搬回隨身（和一般穿上一樣，由 move_item 做） */
function undoOutfit(ctx: ModuleContext, e: GameEvent) {
  const on = entries(e.payload.on)
  const off = entries(e.payload.off)
  ctx.emit('outfit_changed', { on: clone(off), off: clone(on), names: clone(names(e)), ...manyOf(ctx, off), reason: 'undo' })
  const carried = carriedId(ctx)
  for (const w of off) {
    const it = invItem(ctx, w.item)
    if (it && it.container !== carried) ctx.dispatch('move_item', { item: w.item, to: carried })
  }
}

/** 撤銷時要重新穿上的衣物都還在、而且拿得到（隨身，或在這裡存取得到的容器） */
const canRewear = (ctx: ModuleContext, e: GameEvent) =>
  e.payload.recorded === true && entries(e.payload.off).every((w) => !!invItem(ctx, w.item) && invAccessible(ctx, w.item))

export const wardrobeEvents: Record<string, EventDef> = {
  /** { on, off, names, many?, stowed?, placed?, preset?, recorded?, reason? }：on 穿上、off 脫下（stowed：脫下的去處，給摘要；placed：{ note, location }，單件脫下放在場景中時的位置描述；reason：gone 東西不見了、undo 撤銷） */
  outfit_changed: {
    reduce(state, e) {
      const st = slice(state)
      const on = clone(entries(e.payload.on))
      const off = new Set(entries(e.payload.off).map((w) => w.item))
      // 同一個部位最多一件（INV-48）：穿上的取代佔用同樣部位的；many（可以戴好幾件的部位）不取代，舊事件沒有就照舊
      const many = new Set(Array.isArray(e.payload.many) ? (e.payload.many as string[]) : [])
      st.worn = st.worn.filter((w) => !off.has(w.item) && !on.some((o) => o.item === w.item || clash(many, o.slots, w.slots)))
      st.worn.push(...on)
      // 脫下的衣物放在場景中時記下位置描述（placed）；穿上或改放別處就清掉
      for (const w of [...on, ...entries(e.payload.off)]) if (st.placed) delete st.placed[w.item]
      const placed = e.payload.placed as { note?: unknown; location?: unknown } | undefined
      if (placed && typeof placed.note === 'string' && typeof placed.location === 'string') {
        for (const w of entries(e.payload.off)) (st.placed ??= {})[w.item] = { note: placed.note, location: placed.location }
      }
    },
    summary: outfitSummary,
    icon: 'shirt',
    canUndo: canRewear,
    undo: undoOutfit,
  },

  /** { preset, replaced? } */
  preset_saved: {
    reduce(state, e) {
      const st = slice(state)
      const p = clone(presetOf(e.payload.preset))
      const i = st.presets.findIndex((x) => x.id === p.id)
      if (i >= 0) st.presets[i] = p
      else st.presets.push(p)
    },
    summary: (e) => `記下套裝：${presetOf(e.payload.preset).name}`,
    icon: 'shirt',
    undo(ctx, e) {
      const replaced = e.payload.replaced as OutfitPreset | undefined
      if (replaced) ctx.emit('preset_saved', { preset: clone(replaced) })
      else ctx.emit('preset_deleted', { preset: clone(presetOf(e.payload.preset)), reason: 'undo' })
    },
    canUndo: (ctx, e) => stateOf(ctx).presets.some((x) => x.id === presetOf(e.payload.preset).id),
  },

  /** { preset, reason? } */
  preset_deleted: {
    reduce(state, e) {
      const st = slice(state)
      st.presets = st.presets.filter((x) => x.id !== presetOf(e.payload.preset).id)
    },
    summary: (e) => (e.payload.reason === 'undo' ? null : `刪掉套裝：${presetOf(e.payload.preset).name}`),
    icon: 'shirt',
    undo: (ctx, e) => void ctx.emit('preset_saved', { preset: clone(presetOf(e.payload.preset)) }),
    canUndo: (ctx, e) => e.payload.reason !== 'undo' && !stateOf(ctx).presets.some((x) => x.id === presetOf(e.payload.preset).id),
  },

  /** { extra } */
  extra_added: {
    reduce(state, e) {
      const st = slice(state)
      const x = clone(extraOf(e.payload))
      if (!st.extras.some((y) => y.id === x.id)) st.extras.push(x)
    },
    summary: (e) => `配戴：${extraOf(e.payload).label}（${extraOf(e.payload).position}）`,
    icon: 'shirt',
    undo: (ctx, e) => void ctx.emit('extra_removed', { extra: clone(extraOf(e.payload)), reason: 'undo' }),
    canUndo: (ctx, e) => stateOf(ctx).extras.some((x) => x.id === extraOf(e.payload).id),
  },

  /** { extra, reason? }：reason 是 undo（撤銷，不寫摘要）或 gone（對應的物品不見了） */
  extra_removed: {
    reduce(state, e) {
      const st = slice(state)
      st.extras = st.extras.filter((x) => x.id !== extraOf(e.payload).id)
    },
    summary: (e) => (e.payload.reason === 'undo' ? null : `拿掉：${extraOf(e.payload).label}`),
    icon: 'shirt',
    undo: (ctx, e) => void ctx.emit('extra_added', { extra: clone(extraOf(e.payload)) }),
    canUndo: (ctx, e) => e.payload.reason !== 'gone' && e.payload.reason !== 'undo' && !stateOf(ctx).extras.some((x) => x.id === extraOf(e.payload).id),
  },

  /** { id, label }：到期自己掉了（引擎判定，不能撤銷） */
  extra_expired: {
    reduce(state, e) {
      const st = slice(state)
      st.extras = st.extras.filter((x) => x.id !== String(e.payload.id))
    },
    summary: (e) => `${String(e.payload.label)}掉了`,
    icon: 'shirt',
  },

  /** { note, previous, tidy? }：note 空白 = 整理好了 */
  disarray_set: {
    reduce(state, e) {
      const st = slice(state)
      const note = typeof e.payload.note === 'string' ? e.payload.note : ''
      if (note) st.disarray = note
      else delete st.disarray
    },
    summary: (e) => (typeof e.payload.note === 'string' && e.payload.note ? `衣著：${e.payload.note}` : '衣著整理好了'),
    icon: 'shirt',
    undo: (ctx, e) => void ctx.emit('disarray_set', { note: typeof e.payload.previous === 'string' ? e.payload.previous : '', previous: typeof e.payload.note === 'string' ? e.payload.note : '' }),
  },
}
