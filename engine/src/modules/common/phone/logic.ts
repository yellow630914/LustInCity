// phone 的共用小工具：找聯絡人、未讀、往來、對方的話（那一輪的正文）。

import type { EntityRef, ModuleContext } from '../../../kernel'
import { echo } from '../../../kernel'
import { PHONE_CHAT, PHONE_ID, UNREAD_MAX, type PhoneInboxEntry, type PhoneLogEntry, type PhoneState } from './types'

const EMPTY: PhoneState = { contacts: [], log: [], inbox: [] }

export const stateOf = (ctx: ModuleContext): PhoneState => ctx.slice<PhoneState>(PHONE_ID) ?? EMPTY
export const sliceOf = (state: { modules: Record<string, unknown> }) => state.modules[PHONE_ID] as PhoneState

export const nameOf = (ctx: ModuleContext, id: string): string => ctx.query<string>('core.people.label', id) ?? id

/** 正在傳訊息的對象（在 phone_chat 裡時），否則 null */
export function chattingWith(ctx: ModuleContext): string | null {
  const sc = ctx.scene.current
  return sc?.mode === PHONE_CHAT ? (sc.participants[0] ?? null) : null
}

/** 還在故事裡嗎（玩家移除過的人不是）；沒有這個查詢時當成還在 */
const active = (ctx: ModuleContext, id: string): boolean => ctx.query<boolean>('core.people.active', id) !== false

/** 還在故事裡的聯絡人（玩家移除過的不列；資料留著，恢復後照樣在） */
export const contactsOf = (ctx: ModuleContext): string[] => stateOf(ctx).contacts.filter((id) => active(ctx, id))

/** 還在故事裡的人傳來的未讀 */
export const inboxAll = (ctx: ModuleContext): PhoneInboxEntry[] => stateOf(ctx).inbox.filter((m) => active(ctx, m.from))

export const unreadOf = (ctx: ModuleContext, id?: string): number => inboxAll(ctx).filter((m) => id === undefined || m.from === id).length

/** 這個人沒讀的訊息（依時間，早的在前） */
export const inboxOf = (ctx: ModuleContext, id: string): PhoneInboxEntry[] => inboxAll(ctx).filter((m) => m.from === id)

export const canQueue = (ctx: ModuleContext, id: string): boolean => unreadOf(ctx, id) < UNREAD_MAX

/** 照 id、名字或別名找聯絡人：是聯絡人時回傳 id；不是時回傳給人看的名字（找不到人物時是原文的回顯） */
export function findContact(ctx: ModuleContext, ref: unknown): { id: string } | { id: null; name: string } {
  const text = typeof ref === 'string' ? ref.trim() : ''
  const contacts = contactsOf(ctx)
  if (text && contacts.includes(text)) return { id: text }
  const found = text ? (ctx.query<EntityRef[]>('core.people.find', text) ?? []) : []
  const hit = found.find((e) => contacts.includes(e.id))
  if (hit) return { id: hit.id }
  // 參數可能是移除過的人的 id（名單上找不到）：寫名字，不露出 id
  return { id: null, name: found[0] ? nameOf(ctx, found[0].id) : (ctx.query<string>('core.people.label', text) ?? echo(text)) }
}

/** 某一輪的正文（對方的訊息）；找不到時空字串 */
export function bodyOf(ctx: ModuleContext, turn: number): string {
  const list = ctx.state.narrative
  for (let i = list.length - 1; i >= 0; i--) if (list[i]!.turn === turn) return list[i]!.body
  return ''
}

/** 和這個人最後 n 輪往來（舊的在前） */
export const roundsOf = (ctx: ModuleContext, id: string, n: number): PhoneLogEntry[] => stateOf(ctx).log.filter((l) => l.with === id).slice(-n)

/** 一行：把空白整理掉 */
export const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim()
