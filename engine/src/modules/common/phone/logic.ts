// phone 的共用小工具：找聯絡人、未讀、訊息、往來。

import type { ChatLine, EntityRef, GameState, GameTime, ModuleContext } from '../../../kernel'
import { chatLines, echo } from '../../../kernel'
import { PHONE_CHAT, PHONE_ID, UNREAD_MAX, type Bubble, type PhoneInboxEntry, type PhoneState } from './types'

const EMPTY: PhoneState = { contacts: [], log: [], inbox: [] }

export const stateOf = (ctx: ModuleContext): PhoneState => ctx.slice<PhoneState>(PHONE_ID) ?? EMPTY
export const sliceOf = (state: { modules: Record<string, unknown> }) => state.modules[PHONE_ID] as PhoneState

export const nameOf = (ctx: ModuleContext, id: string): string => ctx.query<string>('core.people.label', id) ?? id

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

/** 紀要裡隔空聊過（角色標 remote，例：招聘 App 的站內訊息）、還在的人，最近的在前面 */
export function remoteChatted(ctx: ModuleContext): string[] {
  const ids = [...ctx.state.records].reverse().flatMap((r) => r.characters.filter((c) => c.role === 'remote').map((c) => c.id))
  return [...new Set(ids)].filter((id) => active(ctx, id))
}

/** 不是聯絡人、但隔空聊過的那一位；沒有時 null（AI-62） */
export function chattedWith(ctx: ModuleContext, ref: unknown): string | null {
  const text = typeof ref === 'string' ? ref.trim() : ''
  const found = text ? (ctx.query<EntityRef[]>('core.people.find', text) ?? []) : []
  const remote = new Set(remoteChatted(ctx))
  return found.find((e) => remote.has(e.id))?.id ?? null
}

/** 某一輪的正文；找不到時空字串 */
export function bodyOf(ctx: ModuleContext, turn: number): string {
  const list = ctx.state.narrative
  for (let i = list.length - 1; i >= 0; i--) if (list[i]!.turn === turn) return list[i]!.body
  return ''
}

/** 最近一次 turn_started 的序號；沒有時 0 */
export function lastTurnSeq(state: GameState): number {
  const { events } = state
  for (let i = events.length - 1; i >= 0; i--) if (events[i]!.type === 'turn_started') return events[i]!.seq
  return 0
}

/** 手機上的訊息，依順序（移除過的人不列）；其他地方一律從這裡讀 */
export const chatOf = (ctx: ModuleContext, id?: string): Bubble[] => (stateOf(ctx).chat ?? []).filter((b) => (id === undefined || b.with === id) && active(ctx, b.with))

/** 還沒寫進故事的 */
export const untold = (ctx: ModuleContext, id?: string): Bubble[] => chatOf(ctx, id).filter((b) => b.told === undefined)
/** 這一輪寫進故事的 */
export const toldNow = (ctx: ModuleContext): Bubble[] => chatOf(ctx).filter((b) => b.told === ctx.state.turn)
/** 要不要請對方說話：有未讀，或最後一則是主角的 */
export const awaiting = (ctx: ModuleContext, id: string): boolean => unreadOf(ctx, id) > 0 || !!chatOf(ctx, id).at(-1)?.me

/** 請對方說話時對話停在哪：寫的時候收回、倒回、切版本、又傳一句就對不上，那一批不存 */
export const cursorOf = (ctx: ModuleContext, id: string): string => `${lastTurnSeq(ctx.state)}/${chatOf(ctx, id).filter((b) => b.me).at(-1)?.id ?? ''}`

/** 在場景模式裡不能看手機（舊存檔的手機訊息除外） */
export function busy(ctx: ModuleContext): string | null {
  const sc = ctx.scene.current
  return !sc || sc.mode === PHONE_CHAT ? null : `現在不方便看手機（${ctx.scene.def(sc.mode)?.label ?? sc.mode}中）`
}

/** 對話的一段：主角的一則，和對方接著說的 */
export interface Round {
  at: GameTime
  me?: string
  /** 主角那一則的 id（舊存檔的往來沒有） */
  id?: string
  lines: ChatLine[]
}

export const lineOf = (b: Bubble): ChatLine => (b.read ? { who: 'note', text: '（已讀）' } : { who: 'them', text: b.text })

/** 和這個人的最後 n 段往來（舊的在前）：舊存檔的在前面，從那幾輪的正文切 */
export function roundsOf(ctx: ModuleContext, id: string, n: number): Round[] {
  const names = ctx.query<string[]>('core.people.names', id) ?? []
  const old = stateOf(ctx).log.filter((l) => l.with === id).slice(-n)
  const out: Round[] = old.map((l) => ({ at: l.at, ...(l.text ? { me: l.text } : {}), lines: chatLines(bodyOf(ctx, l.turn), names) }))
  let open: Round | null = null
  for (const b of chatOf(ctx, id)) {
    if (b.me) out.push((open = { at: b.at, me: b.text, id: b.id, lines: [] }))
    else {
      if (!open || open.at !== b.at) out.push((open = { at: b.at, lines: [] }))
      open.lines.push(lineOf(b))
    }
  }
  return out.slice(-n)
}

/** 一行：把空白整理掉 */
export const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim()
