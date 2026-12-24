// phone 的事件（11 章 §3、§5；ADR 0062）。

import type { GameEvent, GameModule, GameState, GameTime } from '../../../kernel'
import { lastTurnSeq, nameOf, sliceOf } from './logic'
import { CHAT_KEEP, type Bubble, type PhoneState } from './types'

const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** 舊存檔：在 log 記一筆，最後一筆已經是同一輪、同一個人時併成一筆（有 text 的留 text） */
function record(s: PhoneState, who: string, turn: number, at: GameTime, text?: string) {
  const last = s.log.at(-1)
  if (last && last.turn === turn && last.with === who) {
    if (text !== undefined) last.text = text
  } else s.log.push({ with: who, turn, at, ...(text !== undefined ? { text } : {}) })
}

/**
 * App 動作的事件每個分支都有（manual，依序號排）：倒回、重新判定、切換版本之後，發生在別條時間線上的不算——
 * 這條時間線上，它前面最近的一輪不是它記的那一輪（INV-124）
 */
const sameLine = (state: GameState, e: GameEvent) => e.payload.after === lastTurnSeq(state)

/** 加幾則：已經有的不再加（事件每個分支都有，可能重套）；一個人最多留 CHAT_KEEP 則 */
function add(s: PhoneState, who: string, bubbles: Bubble[]) {
  const have = new Set(s.chat?.map((b) => b.id))
  const all = [...(s.chat ?? []), ...structuredClone(bubbles.filter((b) => !have.has(b.id)))]
  const drop = new Set(all.filter((b) => b.with === who).slice(0, -CHAT_KEEP))
  s.chat = all.filter((b) => !drop.has(b))
}

export const phoneEvents: NonNullable<GameModule<PhoneState>['events']> = {
  contact_added: {
    reduce(state, e) {
      const s = sliceOf(state)
      const id = str(e.payload.person)
      if (id && !s.contacts.includes(id)) s.contacts = [...s.contacts, id]
    },
    summary: (e, ctx) => `加了${nameOf(ctx, str(e.payload.person))}的聯絡方式`,
    icon: 'message',
    undo: (ctx, e) => void ctx.emit('contact_removed', { person: e.payload.person }),
    canUndo: (ctx, e) => (ctx.slice<PhoneState>('phone')?.contacts ?? []).includes(str(e.payload.person)),
  },
  contact_removed: (state, e) => {
    const s = sliceOf(state)
    const id = str(e.payload.person)
    s.contacts = s.contacts.filter((c) => c !== id)
    s.inbox = s.inbox.filter((m) => m.from !== id)
  },
  // 舊存檔的（一輪一筆；ADR 0045）：只有重播時會遇到，摘要當初已經存在事件裡
  message_sent: (state, e) => record(sliceOf(state), str(e.payload.with), e.turn, e.at, str(e.payload.text)),
  messages_read(state, e) {
    const s = sliceOf(state)
    const who = str(e.payload.with)
    record(s, who, e.turn, e.at)
    s.inbox = s.inbox.filter((m) => m.from !== who)
  },
  // 下面三個的 after：發生的時候最近一次 turn_started 的序號（lastTurnSeq）
  /** { with, bubbles, after }：主角傳了一則（對方先傳的那一則排在前面） */
  chat_sent: (state, e) => {
    if (sameLine(state, e)) add(sliceOf(state), str(e.payload.with), e.payload.bubbles as Bubble[])
  },
  /** { with, bubbles, after }：對方說的話寫好了；第一則的 was 那幾筆未讀也看過了 */
  chat_written: (state, e) => {
    if (!sameLine(state, e)) return
    const s = sliceOf(state)
    const who = str(e.payload.with)
    const bubbles = e.payload.bubbles as Bubble[]
    add(s, who, bubbles)
    let seen = bubbles[0]?.was?.length ?? 0
    s.inbox = s.inbox.filter((m) => !(m.from === who && seen-- > 0))
  },
  /** { ids, after }：收回（還沒寫進故事的）。寫那幾則時清掉的未讀放回去 */
  chat_dropped: (state, e) => {
    if (!sameLine(state, e)) return
    const s = sliceOf(state)
    const ids = new Set(e.payload.ids as string[])
    const back = (s.chat ?? []).flatMap((b) => (ids.has(b.id) ? (b.was ?? []) : []))
    if (s.chat) s.chat = s.chat.filter((b) => !ids.has(b.id))
    if (back.length) s.inbox = [...s.inbox, ...structuredClone(back)].sort((a, b) => a.at - b.at)
  },
  /** { ids, people: [人物 id, 幾則][] }：寫進這一輪的故事 */
  chat_told: {
    reduce(state, e) {
      const ids = new Set(e.payload.ids as string[])
      for (const b of sliceOf(state).chat ?? []) if (ids.has(b.id)) b.told = e.turn
    },
    summary: (e, ctx) => (e.payload.people as [string, number][]).map(([id, n]) => `和${nameOf(ctx, id)}傳了 ${n} 則訊息`).join('、'),
    icon: 'message',
  },
  message_queued: {
    reduce(state, e) {
      const s = sliceOf(state)
      const at = typeof e.payload.at === 'number' ? e.payload.at : e.at
      s.inbox = [...s.inbox, { from: str(e.payload.from), reason: str(e.payload.reason), at }]
    },
    summary: (e, ctx) => `${nameOf(ctx, str(e.payload.from))}傳來訊息`,
    icon: 'message',
    undo: true,
  },
}
