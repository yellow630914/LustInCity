// phone 的事件（11 章 §3、§5；工單 M6-phone §6）。

import type { GameModule, GameTime } from '../../../kernel'
import { clipText } from '../../../kernel'
import { nameOf, sliceOf } from './logic'
import { LOG_KEEP, type PhoneState } from './types'

const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** 在 log 記一筆：最後一筆已經是同一輪、同一個人時併成一筆（有 text 的留 text）；每個人最多保留 LOG_KEEP 筆 */
function record(s: PhoneState, who: string, turn: number, at: GameTime, text?: string) {
  const last = s.log.at(-1)
  if (last && last.turn === turn && last.with === who) {
    if (text !== undefined) last.text = text
    return
  }
  s.log.push({ with: who, turn, at, ...(text !== undefined ? { text } : {}) })
  const mine = s.log.filter((l) => l.with === who)
  if (mine.length > LOG_KEEP) {
    const drop = new Set(mine.slice(0, mine.length - LOG_KEEP))
    s.log = s.log.filter((l) => !drop.has(l))
  }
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
  message_sent: {
    reduce(state, e) {
      record(sliceOf(state), str(e.payload.with), e.turn, e.at, str(e.payload.text))
    },
    summary: (e, ctx) => `傳訊息給${nameOf(ctx, str(e.payload.with))}：${clipText(str(e.payload.text), 20)}`,
    icon: 'message',
  },
  messages_read: {
    reduce(state, e) {
      const s = sliceOf(state)
      const who = str(e.payload.with)
      record(s, who, e.turn, e.at)
      s.inbox = s.inbox.filter((m) => m.from !== who)
    },
    summary(e, ctx) {
      const n = Array.isArray(e.payload.items) ? e.payload.items.length : 0
      return `看了${nameOf(ctx, str(e.payload.with))}的 ${n} 則訊息`
    },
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
  },
}
