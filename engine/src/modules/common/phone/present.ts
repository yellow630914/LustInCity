// phone 給人與 AI 看的東西：prompt、萃取提示、狀態欄、面板、記憶掛點（工單 M6-phone §7–§9）。
// prompt 寫「手機」「訊息」，不寫真實的通訊軟體名稱；年齡只由驗證器把關。

import type { ExtractionHint, MemoryItem, ModuleContext, PanelDef, PanelRow, PanelSection, PromptFragment, StatusGroup } from '../../../kernel'
import { clipText, formatWorldTime } from '../../../kernel'
import { bodyOf, chattingWith, inboxOf, nameOf, oneLine, roundsOf, stateOf, unreadOf } from './logic'
import { PHONE_ID } from './types'

const CONTACTS_MAX = 20

// ---- prompt ----

/** 有未讀的人（依最早的未讀） */
const unreadFrom = (ctx: ModuleContext): string[] => [...new Set(stateOf(ctx).inbox.map((m) => m.from))]

const unreadLine = (ctx: ModuleContext, id: string): string => `${nameOf(ctx, id)}傳來 ${unreadOf(ctx, id)} 則訊息還沒看`

/** 還沒看的訊息：「周以寧傳來 2 則訊息還沒看」 */
const unreadLines = (ctx: ModuleContext): string[] => unreadFrom(ctx).map((id) => unreadLine(ctx, id))

export const statePrompts: PromptFragment[] = [
  {
    id: 'phone.state',
    title: '手機',
    placement: 'state',
    tasks: ['narration', 'intent'],
    order: 44,
    render(ctx) {
      const lines = unreadLines(ctx)
      return lines.length ? lines.map((l) => `手機：${l}`).join('\n') : null
    },
  },
  // 萃取看得到已經記下的未讀（誰、理由），正文再提到時不重記（M6-WB-05：只靠提示詞，程式不擋）。
  // 理由只給 AI 對照：主角還沒看，介面不顯示
  {
    id: 'phone.state.extraction',
    title: '手機的未讀訊息',
    placement: 'state',
    tasks: ['extraction'],
    order: 44,
    render(ctx) {
      const ids = unreadFrom(ctx)
      if (!ids.length) return null
      const lines = ids.map((id) => `${unreadLine(ctx, id)}（${inboxOf(ctx, id).map((m) => m.reason).join('；')}）`)
      return [
        '遊戲已經記下、主角還沒看的訊息（括號裡是理由，主角還不知道：不要寫進紀要、事實或人物筆記）：',
        ...lines,
        '已列出的未讀，正文再提到是同一則，不要再送 npc_message。',
      ].join('\n')
    },
  },
  {
    id: 'phone.contacts',
    title: '手機的聯絡人',
    placement: 'state',
    tasks: ['intent'],
    order: 45,
    render(ctx) {
      const names = stateOf(ctx).contacts.slice(0, CONTACTS_MAX).map((id) => nameOf(ctx, id))
      if (!names.length) return null
      // 通則：不論是不是已經在聊天中（按鈕送出的第一則訊息，意圖解析還看不到 phone.chat.intent）都適用
      return `手機的聯絡人：${names.join('、')}\n「玩家這一輪已經用介面做的事」裡的「傳訊息：……」是主角用手機傳給對方的話：傳訊息本身已經記下；訊息裡約好的事（時間、地點）照常記進行事曆（add_calendar_entry）；訊息裡說要去做的事（例：我現在過去）不是現在做，不送移動或其他行動；主角不在對方身邊。`
    },
  },
]

/** phone_chat 的三段（對象的名字用 core.people.label） */
const chatPrompt = (task: 'intent' | 'narration' | 'extraction', text: (name: string) => string): PromptFragment => ({
  id: `phone.chat.${task}`,
  title: '手機訊息',
  placement: 'state',
  tasks: [task],
  order: 46,
  render(ctx) {
    const who = chattingWith(ctx)
    return who ? text(nameOf(ctx, who)) : null
  },
})

export const chatPrompts: PromptFragment[] = [
  chatPrompt('intent', (n) => `現在在用手機傳訊息給${n}：玩家的話是傳給${n}的訊息，不是當面說的話；主角不在${n}身邊。訊息裡約好的事記進行事曆（add_calendar_entry，title 寫和${n}做什麼）；說要轉給${n}的錢用 spend（to 寫${n}）；訊息裡說要去做的事（例：我現在過去）不是現在做，不送移動或其他行動。傳訊息這件事已經記下，不要再送。`),
  chatPrompt('narration', (n) => `這一段是手機訊息：只寫${n}傳來的訊息，一行一則，格式「${n}：內容」；不寫旁白、場景與主角的動作，也不重複主角傳的話。${n}照自己現在的處境、心情與和主角的關係回：可以馬上回、只回一兩句，也可以只寫一行（已讀）或（沒有回覆）。判定摘要裡主角現在才看的訊息先寫。`),
  chatPrompt('extraction', (n) => `這一段是手機訊息：${n}不在主角身邊（人物標籤 remote）；主角的位置與時間照舊，不寫移動。`),
]

export const extractionHints: ExtractionHint[] = [
  { id: 'phone.contact', segment: 'events', text: '正文寫主角和某人交換了聯絡方式 → add_contact（person）。' },
  { id: 'phone.incoming', segment: 'events', text: '正文寫某人傳訊息或打電話來、主角還沒看 → npc_message（from、reason 用一句話寫他想說什麼）。正文只提到手機震動、沒寫明是誰傳來的，不要送 npc_message。判定摘要已經寫了某人傳來訊息（還沒看）的，是遊戲記的，不要再送 npc_message。' },
]

// ---- 狀態欄 ----

export const statusGroups: StatusGroup[] = [
  {
    id: 'phone.unread',
    title: '手機',
    order: 10,
    icon: 'message',
    tab: 'phone',
    panel: 'phone.messages',
    render(ctx) {
      if (!stateOf(ctx).inbox.length) return null
      return unreadFrom(ctx).map((id) => ({ text: `${nameOf(ctx, id)}：${unreadOf(ctx, id)} 則未讀` }))
    },
  },
]

// ---- 面板 ----

const ROUNDS_GAME = 3
const ROUNDS_PERSON = 20

/** 最後 n 輪往來，每輪一列 */
function roundRows(ctx: ModuleContext, id: string, n: number): PanelRow[] {
  return roundsOf(ctx, id, n).map((l, i) => {
    const sub = clipText(oneLine(bodyOf(ctx, l.turn)), 80)
    return {
      id: `r${i}`,
      label: formatWorldTime(ctx.world.calendar, l.at),
      text: l.text ? `你：${clipText(oneLine(l.text), 60)}` : '（讀了訊息）',
      ...(sub ? { sub } : {}),
    }
  })
}

/** 最後一列：傳訊息、看訊息的按鈕 */
function buttonRow(ctx: ModuleContext, id: string): PanelRow {
  const name = nameOf(ctx, id)
  return {
    id: 'act',
    buttons: [
      { label: '傳訊息', command: 'send_message', params: { with: id }, ask: { param: 'text', label: `傳給${name}的訊息`, kind: 'text' } },
      ...(unreadOf(ctx, id) ? [{ label: '看訊息', command: 'read_messages', params: { with: id } }] : []),
    ],
  }
}

const lastAt = (ctx: ModuleContext, id: string) => roundsOf(ctx, id, 1)[0]?.at

function messageSections(ctx: ModuleContext): PanelSection[] {
  const s = stateOf(ctx)
  const earliest = (id: string) => s.inbox.find((m) => m.from === id)?.at
  const order = s.contacts.map((id, i) => ({ id, i, unread: unreadOf(ctx, id), first: earliest(id), last: lastAt(ctx, id) }))
  order.sort((a, b) => {
    if (!!a.unread !== !!b.unread) return a.unread ? -1 : 1
    if (a.unread) return a.first! - b.first! || a.i - b.i
    if (a.last !== undefined && b.last !== undefined) return b.last - a.last || a.i - b.i
    if (a.last !== undefined) return -1
    if (b.last !== undefined) return 1
    return a.i - b.i
  })
  return order.map((o) => ({
    id: o.id,
    title: nameOf(ctx, o.id),
    note: o.unread ? `${o.unread} 則未讀` : o.last !== undefined ? formatWorldTime(ctx.world.calendar, o.last) : undefined,
    ...(o.unread ? {} : { collapsed: true }),
    rows: [...roundRows(ctx, o.id, ROUNDS_GAME), buttonRow(ctx, o.id)],
  }))
}

export const phonePanels: PanelDef[] = [
  {
    id: 'phone.messages',
    title: '訊息',
    icon: 'message',
    order: 10,
    scope: 'game',
    tab: 'phone',
    when: (ctx) => stateOf(ctx).contacts.length > 0,
    render: (ctx) => messageSections(ctx),
    badge: (ctx) => unreadOf(ctx) || null,
  },
  {
    id: 'phone.thread',
    title: '訊息',
    icon: 'message',
    order: 10,
    scope: 'person',
    tab: 'phone',
    when(ctx, subject) {
      if (!subject || subject === 'pc') return false
      return stateOf(ctx).contacts.includes(subject) || stateOf(ctx).log.some((l) => l.with === subject)
    },
    render(ctx, subject) {
      if (!subject) return null
      const contact = stateOf(ctx).contacts.includes(subject)
      const rows = roundRows(ctx, subject, ROUNDS_PERSON)
      return [{ id: 'thread', ...(contact ? {} : { note: '沒有聯絡方式' }), rows: contact ? [...rows, buttonRow(ctx, subject)] : rows }]
    },
    badge: (ctx, subject) => (subject ? unreadOf(ctx, subject) || null : null),
  },
]

// ---- 記憶掛點（02 §2.1「最近訊息」、§3.1） ----

const MEMORY_ROUNDS = 3
const MEMORY_BODY = 200
const MEMORY_MAX = 600

export function recentMessages(ctx: ModuleContext, present: string[], mentioned: string[]): MemoryItem[] {
  const out: MemoryItem[] = []
  for (const id of [...new Set([...present, ...mentioned])]) {
    const mine = stateOf(ctx).log.filter((l) => l.with === id)
    if (!mine.length) continue
    const last = mine[mine.length - 1]!
    const rounds = roundsOf(ctx, id, MEMORY_ROUNDS)
    const lines = rounds.flatMap((l) => {
      const body = oneLine(bodyOf(ctx, l.turn))
      return [...(l.text ? [`主角：${oneLine(l.text)}`] : []), ...(body ? [clipText(body, MEMORY_BODY)] : [])]
    })
    out.push({
      id: `${PHONE_ID}:${id}:${last.turn}`,
      kind: 'message',
      text: clipText(`和${nameOf(ctx, id)}的手機訊息（${formatWorldTime(ctx.world.calendar, (rounds[0] ?? last).at)}起）：\n${lines.join('\n')}`, MEMORY_MAX),
      importance: 3,
      time: last.at,
      entities: [id],
      reasons: ['手機訊息'],
      coveredBy: [`turn:${last.turn}`],
    })
  }
  return out
}
