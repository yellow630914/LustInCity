// 對方說的話（ADR 0062 §4）：在一輪之外請正文的 AI 照這個人的樣子寫，一則一則給，寫完由 save_reply 存回，之後不再變。
// 材料只放他自己知道的：他在場或聯絡過的紀要、他出現過的正文；他不在場的事不給，不然他會說出不該知道的。

import type { ChatLine, CrowdDef, ModuleContext } from '../../../kernel'
import { calendarDate, clipText, formatMemoryTime, formatWorldTime, MINUTES_PER_DAY } from '../../../kernel'
import { awaiting, bodyOf, busy, chatOf, contactsOf, inboxOf, lineOf, nameOf, oneLine, unreadOf } from './logic'
import { REASON_MAX, REPLY_MAX, TEXT_MAX, type Bubble } from './types'

export const REPLY = 'phone.reply'
/** 寫好的一則 */
export type Reply = Pick<Bubble, 'text' | 'read' | 'why'>

const RECORDS = 5
const BODY_MAX = 600
const FACTS = 8
const CHAT = 20
const AHEAD = 7 * MINUTES_PER_DAY

/** 對話的原文，一行一則 */
const lineText = (ctx: ModuleContext, b: Bubble): string => (b.me ? `主角：${oneLine(b.text)}` : b.read ? `（${nameOf(ctx, b.with)}看了，沒有回${b.why ? `：${b.why}` : ''}）` : `${nameOf(ctx, b.with)}：${oneLine(b.text)}`)

function material(ctx: ModuleContext, id: string): string {
  const { state, world } = ctx
  const cal = world.calendar
  const pc = state.protagonist
  const name = nameOf(ctx, id)
  const names = ctx.query<string[]>('core.people.names', id) ?? [name]
  const about = (text: string) => names.some((n) => n && text.includes(n))
  const met = state.records.filter((r) => r.characters.some((c) => c.id === id && c.role !== 'mentioned'))
  const seen = met.filter((r) => r.characters.some((c) => c.id === id && c.role === 'present')).at(-1)
  const body = seen ? bodyOf(ctx, seen.turn).trim() : ''
  const plans = (ctx.query<{ title: string; start: number }[]>('core.calendar.upcoming', AHEAD) ?? []).filter((e) => about(e.title)).map((e) => `${formatWorldTime(cal, e.start)}　${e.title}`)
  const debts = (ctx.query<{ creditor: string; amount: number }[]>('economy.debts') ?? [])
    .filter((d) => d.creditor === id)
    .map((d) => `主角欠${name} ${ctx.query<string>('economy.format', d.amount) ?? d.amount}`)
  const date = calendarDate(cal, state.time).label
  // 平台私訊認識的陌生人：他只看得到主角的帳號（AI-13）
  const stranger = ctx.query<string | null>('feed.stranger', id)
  const sections: [string, string[]][] = [
    ['傳訊息的人：', [ctx.query<string>('core.people.profile', id) ?? name]],
    ['', stranger ? [stranger] : []],
    ['', [`主角：${pc.name}（${pc.age} 歲，${pc.pronouns}）`, `現在：${formatWorldTime(cal, state.time)}${date ? `，${date}` : ''}`]],
    ['他們最近的往來：', met.slice(-RECORDS).map((r) => `- ${formatMemoryTime(cal, r.time)}　${r.text}`)],
    [`${name}上次出現的那一段（說話的樣子照這裡）：`, body ? [[...body].slice(-BODY_MAX).join('')] : []],
    [`和${name}有關的事：`, [...state.facts.filter(about).slice(-FACTS), ...plans, ...debts].map((x) => `- ${x}`)],
    ['手機上的訊息（舊的在前）：', chatOf(ctx, id).slice(-CHAT).map((b) => lineText(ctx, b))],
    [`${name}先前傳來、主角現在才看的：`, inboxOf(ctx, id).map((m) => `- ${m.reason}（${formatWorldTime(cal, m.at)}）`)],
  ]
  return sections
    .filter(([, lines]) => lines.length)
    .map(([title, lines]) => [...(title ? [title] : []), ...lines].join('\n'))
    .join('\n')
}

export const phoneCrowd: CrowdDef[] = [
  {
    id: REPLY,
    kind: 'person',
    by: 'narration',
    save: 'save_reply',
    build(ctx, params) {
      const id = String(params.with)
      if (!contactsOf(ctx).includes(id) || busy(ctx) || !awaiting(ctx, id)) return null
      const name = nameOf(ctx, id)
      const unread = unreadOf(ctx, id)
      const answer = !!chatOf(ctx, id).at(-1)?.me
      const max = unread + (answer ? REPLY_MAX : 0)
      return {
        max,
        context: material(ctx, id),
        task: [
          `照上面的資料，寫${name}這次傳來的訊息，${max > 1 ? `最多 ${max} 則` : '一則'}，一行一則：{"text":"訊息的內容"}`,
          ...(unread ? [`- 「主角現在才看的」是前面括號裡的時間就傳出去的：每一則照理由、照那個時候的口氣寫，那時還不知道主角會這麼晚才回。${answer ? '寫完再回主角剛傳的' : '主角還沒有回，不要多寫'}。`] : ['- 可以看了不回：只寫一行 {"read":true,"why":"一句話，為什麼不回"}。why 主角看不到。']),
          // ADR 0080
          ...((ctx.query<{ secret?: true }[]>('core.people.facts', id) ?? []).some((f) => f.secret) ? [`- 標著（主角不知道）的，是${name}瞞著主角、或主角還沒發現的事，不會在訊息裡說破。`] : []),
          '- 約見面、借錢、轉帳、簽約可以提、可以催，要等主角自己答應。主角說要做的事，沒寫做完的就還沒做完：說要轉錢，還沒有轉到，不要說收到了、看到入帳了。',
          `- 上面主角自己知道、${name}不會知道的事，不要讓${name}說出來。`,
        ].join('\n'),
      }
    },
    parse(ctx, raw, params, index): Reply | null {
      if (!raw || typeof raw !== 'object') return null
      const { text, read, why } = raw as Record<string, unknown>
      const id = String(params.with)
      if (typeof text === 'string' && text.trim()) {
        let t = text.trim()
        const said = (ctx.query<string[]>('core.people.names', id) ?? []).find((n) => t.startsWith(`${n}：`) || t.startsWith(`${n}:`))
        if (said) t = t.slice(said.length + 1).trim()
        return t ? { text: clipText(t, TEXT_MAX) } : null
      }
      if (read !== true || index > 0 || unreadOf(ctx, id)) return null
      return { text: '', read: true, ...(typeof why === 'string' && why.trim() ? { why: clipText(why.trim(), REASON_MAX) } : {}) }
    },
    card: (_ctx, item): ChatLine => lineOf(item as Bubble),
  },
]
