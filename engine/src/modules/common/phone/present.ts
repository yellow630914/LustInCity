// phone 給人與 AI 看的東西：prompt、萃取提示、狀態欄、面板、App 畫面、通知、記憶掛點（工單 M6-phone §7–§9、M9-phone §1、§3）。
// prompt 寫「手機」「訊息」，不寫死通訊軟體的名稱（世界包取了名字就換成它：world.modules.phone.app）；年齡只由驗證器把關。
// 訊息 App 的氣泡不另存：主角的話在 log，對方的話是那一輪正文切出來的（kernel 的 chatLines）。

import type { AppAt, AppBlock, AppRow, AppView, ExtractionHint, GameTime, MemoryItem, ModuleContext, Notice, PanelDef, PanelRow, PanelSection, PromptFragment, StatusGroup } from '../../../kernel'
import { chatLines, clipText, formatWorldTime } from '../../../kernel'
import { appLook } from './data'
import { bodyOf, chattingWith, contactsOf, inboxAll, inboxOf, nameOf, oneLine, roundsOf, stateOf, unreadOf } from './logic'
import { PHONE_ID, type MessagePage } from './types'

const CONTACTS_MAX = 20

/** 訊息 App 的名稱 */
const appTitle = (ctx: ModuleContext) => appLook(ctx.world).title ?? '訊息'
/** 提示詞裡「用什麼傳」：世界包取的名稱，沒有時是「手機」 */
const channel = (ctx: ModuleContext) => appLook(ctx.world).title ?? '手機'

// ---- prompt ----

/** 有未讀的人（依最早的未讀） */
const unreadFrom = (ctx: ModuleContext): string[] => [...new Set(inboxAll(ctx).map((m) => m.from))]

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
      return lines.length ? lines.map((l) => `${channel(ctx)}：${l}`).join('\n') : null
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
      const names = contactsOf(ctx).slice(0, CONTACTS_MAX).map((id) => nameOf(ctx, id))
      if (!names.length) return null
      // 通則：不論是不是已經在聊天中（按鈕送出的第一則訊息，意圖解析還看不到 phone.chat.intent）都適用
      return `${channel(ctx)}的聯絡人：${names.join('、')}\n「玩家這一輪已經用介面做的事」裡的「傳訊息：……」是主角用${channel(ctx)}傳給對方的話：傳訊息本身已經記下；訊息裡約好的事（時間、地點）照常記進行事曆（add_calendar_entry）；訊息裡說要去做的事（例：我現在過去）不是現在做，不送移動或其他行動；主角不在對方身邊。`
    },
  },
]

/** phone_chat 的三段（對象的名字用 core.people.label） */
const chatPrompt = (task: 'intent' | 'narration' | 'extraction', text: (name: string, via: string) => string): PromptFragment => ({
  id: `phone.chat.${task}`,
  title: '手機訊息',
  placement: 'state',
  tasks: [task],
  order: 46,
  render(ctx) {
    const who = chattingWith(ctx)
    return who ? text(nameOf(ctx, who), channel(ctx)) : null
  },
})

export const chatPrompts: PromptFragment[] = [
  chatPrompt('intent', (n, via) => `現在在用${via}傳訊息給${n}：玩家的話是傳給${n}的訊息，不是當面說的話；主角不在${n}身邊。訊息裡約好的事記進行事曆（add_calendar_entry，title 寫和${n}做什麼）；說要轉給${n}的錢用 spend（to 寫${n}）；訊息裡說要去做的事（例：我現在過去）不是現在做，不送移動或其他行動。傳訊息這件事已經記下，不要再送。`),
  chatPrompt('narration', (n, via) => `這一段是${via}訊息：只寫${n}傳來的訊息，一行一則，格式「${n}：內容」；不寫旁白、場景與主角的動作，也不重複主角傳的話。${n}照自己現在的處境、心情與和主角的關係回：可以馬上回、只回一兩句，也可以只寫一行（已讀）或（沒有回覆）。判定摘要裡主角現在才看的訊息先寫。`),
  chatPrompt('extraction', (n, via) => `這一段是${via}訊息：${n}不在主角身邊（人物標籤 remote）；主角的位置與時間照舊，不寫移動。`),
]

export const extractionHints: ExtractionHint[] = [
  { id: 'phone.contact', segment: 'events', text: '正文寫主角和某人交換了聯絡方式 → add_contact（person）。店家為了開票、送貨、會員問號碼不算。' },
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
      if (!inboxAll(ctx).length) return null
      return unreadFrom(ctx).map((id) => ({ text: `${nameOf(ctx, id)}：${unreadOf(ctx, id)} 則未讀` }))
    },
  },
]

// ---- 面板 ----

const ROUNDS_GAME = 3
const ROUNDS_PERSON = 20
/** 訊息 App 的對話最多列幾輪 */
const CHAT_ROUNDS = 20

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

/** 聯絡人的順序：有未讀的（最早的未讀在前）→ 最近往來的 → 聯絡人的順序 */
function sortedContacts(ctx: ModuleContext) {
  const inbox = inboxAll(ctx)
  const earliest = (id: string) => inbox.find((m) => m.from === id)?.at
  const order = contactsOf(ctx).map((id, i) => ({ id, i, unread: unreadOf(ctx, id), first: earliest(id), last: lastAt(ctx, id) }))
  order.sort((a, b) => {
    if (!!a.unread !== !!b.unread) return a.unread ? -1 : 1
    if (a.unread) return a.first! - b.first! || a.i - b.i
    if (a.last !== undefined && b.last !== undefined) return b.last - a.last || a.i - b.i
    if (a.last !== undefined) return -1
    if (b.last !== undefined) return 1
    return a.i - b.i
  })
  return order
}

function messageSections(ctx: ModuleContext): PanelSection[] {
  return sortedContacts(ctx).map((o) => ({
    id: o.id,
    title: nameOf(ctx, o.id),
    note: o.unread ? `${o.unread} 則未讀` : o.last !== undefined ? formatWorldTime(ctx.world.calendar, o.last) : undefined,
    ...(o.unread ? {} : { collapsed: true }),
    rows: [...roundRows(ctx, o.id, ROUNDS_GAME), buttonRow(ctx, o.id)],
  }))
}

// ---- App 畫面（ADR 0052） ----

const MESSAGES = 'phone.messages'

/** 對話裡對方的話：那一輪的正文照這個人的名字與稱呼切開 */
const linesOf = (ctx: ModuleContext, id: string, turn: number) => chatLines(bodyOf(ctx, turn), ctx.query<string[]>('core.people.names', id) ?? [])

/** 列表上的最後一句：對方最後一個氣泡，沒有就是主角傳的話；那一輪兩個都沒有就往前找 */
function lastLine(ctx: ModuleContext, id: string): string | undefined {
  const rounds = roundsOf(ctx, id, CHAT_ROUNDS)
  for (let i = rounds.length - 1; i >= 0; i--) {
    const l = rounds[i]!
    const them = linesOf(ctx, id, l.turn).filter((x) => x.who === 'them').at(-1)
    if (them) return them.text
    if (l.text) return `你：${oneLine(l.text)}`
  }
  return undefined
}

/** 對話列表的每一列與它的時間（沒往來過的沒有時間） */
const conversationRows = (ctx: ModuleContext): { row: AppRow; at?: GameTime }[] =>
  sortedContacts(ctx).map((o) => {
    const text = o.unread ? '傳來訊息' : lastLine(ctx, o.id)
    const at = o.unread ? inboxOf(ctx, o.id).at(-1)!.at : o.last
    const row: AppRow = {
      id: o.id,
      title: nameOf(ctx, o.id),
      face: o.id,
      ...(text ? { text: clipText(text, 60) } : {}),
      ...(at !== undefined ? { side: formatWorldTime(ctx.world.calendar, at) } : {}),
      ...(o.unread ? { badge: o.unread } : {}),
      open: { page: 'chat', id: o.id },
    }
    return { row, at }
  })

// ---- 別的模組併進訊息 App 的頁（貢獻點 messagePages） ----

const extraPages = (ctx: ModuleContext, at: AppAt): MessagePage[] =>
  ctx.gather<unknown>('messagePages', at).flatMap((c) => (c.value && typeof c.value === 'object' ? [c.value as MessagePage] : []))

const rank = (x: { row: AppRow; at?: GameTime }) => (x.row.badge ? 0 : x.at !== undefined ? 1 : 2)

/** 首頁：別的模組給的列和對話一起排（有未讀的 → 有時間的由新到舊 → 其他；一樣時對話在前）；有人給底列時第一個是「訊息」 */
function listView(ctx: ModuleContext, extra: MessagePage[]): AppView {
  const added = extra.flatMap((p) => p.rows ?? [])
  const list = [...conversationRows(ctx), ...added]
  // sort 是穩定的；沒有別人的列時不重排
  if (added.length) list.sort((a, b) => rank(a) - rank(b) || (rank(a) === 1 ? b.at! - a.at! : 0))
  const rows = list.map((x) => x.row)
  const nav = extra.flatMap((p) => p.nav ?? [])
  return {
    at: nav.length ? { page: 'home' } : {},
    title: appTitle(ctx),
    blocks: [rows.length ? { kind: 'rows', rows } : { kind: 'text', text: '還沒有聯絡人' }],
    ...(nav.length ? { nav: [{ page: 'home', label: '訊息', icon: 'message' }, ...nav] } : {}),
  }
}

/** 這個人的對話打得開嗎：聯絡人或有過往來，而且沒有被玩家移除 */
const threadExists = (ctx: ModuleContext, id: string) => contactsOf(ctx).includes(id) || (stateOf(ctx).log.some((l) => l.with === id) && ctx.query<boolean>('core.people.active', id) !== false)

function chatView(ctx: ModuleContext, id: string): AppView {
  const name = nameOf(ctx, id)
  const contact = contactsOf(ctx).includes(id)
  const chat: AppBlock = {
    kind: 'chat',
    with: id,
    rounds: roundsOf(ctx, id, CHAT_ROUNDS).map((l) => ({ turn: l.turn, at: formatWorldTime(ctx.world.calendar, l.at), ...(l.text ? { me: l.text } : {}), lines: linesOf(ctx, id, l.turn) })),
    ...(unreadOf(ctx, id) ? { open: { label: '看訊息', run: 'turn', command: 'read_messages', params: { with: id } } } : {}),
    ...(contact ? { send: { label: '傳訊息', run: 'turn', command: 'send_message', params: { with: id }, param: 'text', placeholder: `傳給${name}的訊息` } } : { note: '沒有聯絡方式' }),
  }
  return { at: { page: 'chat', id }, title: name, back: {}, blocks: [chat] }
}

function messagesApp(ctx: ModuleContext, at: AppAt): AppView {
  const view = at.page === 'chat' && at.id && threadExists(ctx, at.id) ? chatView(ctx, at.id) : otherView(ctx, at)
  const { accent } = appLook(ctx.world)
  return accent ? { ...view, accent } : view
}

/** 對話以外：別的模組有那一頁就用它的（底列上的頁掛同一份底列），沒有就是首頁 */
function otherView(ctx: ModuleContext, at: AppAt): AppView {
  const home = listView(ctx, extraPages(ctx, {}))
  if (!at.page || at.page === 'chat' || at.page === 'home') return home
  const view = extraPages(ctx, at).find((p) => p.view)?.view
  if (!view) return home
  return home.nav?.some((n) => n.page === at.page) ? { ...view, nav: home.nav } : view
}

// ---- 通知 ----

/** 有未讀的一個人一則；又傳一則時 id 會變，就是新的通知 */
export const messageNotices = (ctx: ModuleContext): Notice[] =>
  unreadFrom(ctx).map((id) => {
    const list = inboxOf(ctx, id)
    const at = Math.max(...list.map((m) => m.at))
    return { id: `msg:${id}:${at}:${list.length}`, app: MESSAGES, title: nameOf(ctx, id), text: `傳來 ${list.length} 則訊息`, at, to: { page: 'chat', id } }
  })

export const phonePanels: PanelDef[] = [
  {
    id: 'phone.messages',
    title: appTitle,
    icon: 'message',
    order: 10,
    scope: 'game',
    tab: 'phone',
    group: 'dock',
    online: true,
    render: (ctx) => messageSections(ctx),
    // 桌面的圖示照世界資料取名、上色：面板自己宣告一個圖示（桌面的 id 是 phone.messages:main）
    apps: (ctx) => {
      const { icon, accent } = appLook(ctx.world)
      return [{ key: 'main', title: appTitle(ctx), ...(icon ? { icon } : {}), ...(accent ? { accent } : {}), badge: unreadOf(ctx) }]
    },
    app: messagesApp,
    badge: (ctx) => unreadOf(ctx) || null,
  },
  {
    id: 'phone.thread',
    title: appTitle,
    icon: 'message',
    order: 10,
    scope: 'person',
    tab: 'phone',
    when(ctx, subject) {
      if (!subject || subject === 'pc') return false
      return contactsOf(ctx).includes(subject) || stateOf(ctx).log.some((l) => l.with === subject)
    },
    render(ctx, subject) {
      if (!subject) return null
      const contact = contactsOf(ctx).includes(subject)
      const rows = roundRows(ctx, subject, ROUNDS_PERSON)
      return [{ id: 'thread', ...(contact ? {} : { note: '沒有聯絡方式' }), rows: contact ? [...rows, buttonRow(ctx, subject)] : rows }]
    },
    badge: (ctx, subject) => (subject ? unreadOf(ctx, subject) || null : null),
    // 裝置的聯絡人頁上是一顆按鈕，開到訊息 App 的對話
    jump: (ctx, subject) => ({ app: MESSAGES, to: { page: 'chat', id: subject }, label: contactsOf(ctx).includes(subject) ? '傳訊息' : '看訊息' }),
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
      text: clipText(`和${nameOf(ctx, id)}的${channel(ctx)}訊息（${formatWorldTime(ctx.world.calendar, (rounds[0] ?? last).at)}起）：\n${lines.join('\n')}`, MEMORY_MAX),
      importance: 3,
      time: last.at,
      entities: [id],
      reasons: [`${channel(ctx)}訊息`],
      coveredBy: [`turn:${last.turn}`],
    })
  }
  return out
}
