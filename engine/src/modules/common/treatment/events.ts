// treatment 的事件。卡片一律整張寫進 payload（改完的值），撤銷帶改之前的整張卡。

import type { EventDef, GameEvent, GameState } from '../../../kernel'
import { flat, keysOf, money, nameKeyOf } from './logic'
import { TREATMENT_ID, type Treatment, type TreatmentState } from './types'

const slice = (state: GameState) => state.modules[TREATMENT_ID] as TreatmentState
const itemOf = (e: GameEvent) => e.payload.item as Treatment
const beforeOf = (e: GameEvent) => e.payload.before as Treatment | undefined

function upsert(state: GameState, item: Treatment): void {
  const st = slice(state)
  const i = st.items.findIndex((t) => t.id === item.id)
  if (i >= 0) st.items[i] = structuredClone(item)
  else st.items.push(structuredClone(item))
}
const remove = (state: GameState, id: unknown) => {
  const st = slice(state)
  st.items = st.items.filter((t) => t.id !== id)
}

/** 玩家直接改的事件在別的版本：先用 id 找，再用改之前的名稱找 */
const locate = (state: GameState, id: unknown, name: unknown) => {
  const items = slice(state).items
  return items.find((t) => t.id === id) ?? items.find((t) => nameKeyOf(t.name) === nameKeyOf(String(name)))
}

export const STATUS_WORD = { proposed: '等你決定', accepted: '已接受', stopped: '中途停了' } as const

/** 判定事實與事件摘要共用同一句 */
export const acceptedText = (t: Treatment, price: string) => `主角決定做「${t.name}」${price ? `（談好的價錢 ${price}）` : ''}`
export const declinedText = (name: string) => `主角不做「${name}」`

export const treatmentEvents: Record<string, EventDef> = {
  /** { item, before? }：照正文新增或更新一張卡（可撤銷） */
  treatment_recorded: {
    reduce: (state, e) => upsert(state, itemOf(e)),
    summary(e, ctx) {
      const t = itemOf(e)
      // 主角不知道的：玩家看得到的地方不寫名稱與真相
      if (t.secret) return '身體有了原因不明的變化'
      const n = t.log?.at(-1)?.n
      if (n && t.log!.length > (beforeOf(e)?.log?.length ?? 0)) return `療程「${t.name}」：做了第 ${n} 次`
      if (beforeOf(e)?.status === t.status) return `療程「${t.name}」更新`
      return `療程「${t.name}」：${STATUS_WORD[t.status]}${t.status === 'proposed' && t.price ? `（${money(ctx, t.price)}）` : ''}`
    },
    icon: 'heart',
    notice(e, ctx, told) {
      if (!told) return null
      const t = itemOf(e)
      const short = ctx.query<string | null>('economy.shortfall', e.id)
      return `主角決定做「${t.name}」${t.price ? `（${money(ctx, t.price)}）` : ''}。${short ? `${short}。` : ''}`
    },
    undo: (ctx, e) => void ctx.emit('treatment_reverted', { item: itemOf(e), ...(beforeOf(e) ? { before: beforeOf(e) } : {}) }),
    // 之後又改過（例：玩家直接改了）就不能退回，免得把那次修改一起蓋掉
    canUndo: (ctx, e) => JSON.stringify(ctx.slice<TreatmentState>(TREATMENT_ID)?.items.find((t) => t.id === itemOf(e).id)) === JSON.stringify(itemOf(e)),
    // 這一輪才接受的（這一行記的，或玩家先說了要做、這一行是更新）：為它記的欠款一起撤（ADR 0050）
    undoWith(ctx, e) {
      const newly = itemOf(e).acceptedAt !== undefined && beforeOf(e)?.acceptedAt === undefined
      const byPlayer = () => ctx.state.events.some((x) => x.turn === e.turn && x.type === 'treatment_accepted' && itemOf(x).id === itemOf(e).id)
      if (!newly && !byPlayer()) return []
      const keys = keysOf(itemOf(e))
      return ctx.state.events.filter((x) => x.turn === e.turn && x.type === 'debt_noted' && keys.some((k) => flat((x.payload.debt as { note?: string }).note ?? '').includes(k))).map((x) => x.id)
    },
  },
  /** { item, before? }：撤銷 treatment_recorded（新建的拿掉、改過的退回 before） */
  treatment_reverted: {
    reduce(state, e) {
      const before = beforeOf(e)
      if (before) upsert(state, before)
      else remove(state, itemOf(e).id)
    },
  },
  /** { item }：玩家接受（按鈕或自己的話） */
  treatment_accepted: {
    reduce: (state, e) => upsert(state, itemOf(e)),
    summary: (e, ctx) => acceptedText(itemOf(e), itemOf(e).price ? money(ctx, itemOf(e).price!) : ''),
    icon: 'heart',
    importance: 4,
    undo: true,
  },
  /** { id, name }：玩家不做 */
  treatment_declined: {
    reduce: (state, e) => remove(state, e.payload.id),
    summary: (e) => declinedText(String(e.payload.name)),
    icon: 'heart',
    undo: true,
  },
  /** { id, was, set, item }：玩家直接改（set 是改到的欄位，null＝清掉；item 是改完的整張） */
  treatment_edited: {
    reduce(state, e) {
      const target = locate(state, e.payload.id, e.payload.was)
      if (!target) {
        // 付掉的錢是另外記的事，這個版本沒有扣過：不跟著補（不然再記到付款時會以為付過了）
        const { paid: _paid, billed: _billed, paidMark: _mark, ...item } = itemOf(e)
        upsert(state, { ...item, at: Math.min(item.at, state.time) })
        return
      }
      for (const [k, v] of Object.entries(e.payload.set as Record<string, unknown>)) {
        if (v === null) delete (target as unknown as Record<string, unknown>)[k]
        else (target as unknown as Record<string, unknown>)[k] = v
      }
      // 玩家改過名稱的，萃取不再改
      if ('name' in (e.payload.set as object)) delete target.stub
    },
    summary: (e) => (itemOf(e).secret ? '改了原因不明的變化' : `改了療程「${itemOf(e).name}」`),
    icon: 'heart',
  },
  /** { id, next?, seen? }：回診的行程被取消（清掉）或又回來了；seen＝去過了（清掉，記下去的時間） */
  treatment_visit_set: {
    reduce(state, e) {
      const t = slice(state).items.find((x) => x.id === e.payload.id)
      if (!t) return
      if (typeof e.payload.next === 'number') t.next = e.payload.next
      else delete t.next
      if (typeof e.payload.seen === 'number') t.seen = e.payload.seen
    },
  },
  /** { id, at? }：約好做的那一天過了還沒做，改成日期未定（at 只有舊存檔有：那時走進診所就算做了） */
  treatment_started: {
    reduce(state, e) {
      const t = slice(state).items.find((x) => x.id === e.payload.id)
      if (!t) return
      delete t.opAt
      if (typeof e.payload.at === 'number') t.startAt = e.payload.at
      else t.pending = true
    },
    hidden: true,
  },
  /** { id, name }：玩家直接刪 */
  treatment_deleted: {
    reduce(state, e) {
      const target = locate(state, e.payload.id, e.payload.name)
      if (target) remove(state, target.id)
    },
    summary: (e) => (e.payload.secret ? '刪掉原因不明的變化' : `刪掉療程「${String(e.payload.name)}」`),
    icon: 'heart',
  },
}
