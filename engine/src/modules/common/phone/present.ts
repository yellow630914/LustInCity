// phone 給人與 AI 看的東西：prompt、萃取提示、狀態欄、面板、App 畫面、通知、記憶掛點（工單 M6-phone §7–§9、M9-phone §1、§3；ADR 0062）。
// prompt 寫「手機」「訊息」，不寫死通訊軟體的名稱（世界包取了名字就換成它：world.modules.phone.app）；年齡只由驗證器把關。

import type { AppAt, AppBlock, AppButton, AppRow, AppView, ChatLine, ExtractionHint, GameTime, MemoryItem, ModuleContext, Notice, PanelDef, PanelRow, PanelSection, PromptFragment, StatusGroup } from '../../../kernel'
import { clipText, formatMemoryTime, formatWorldTime, markSpokenNumbers } from '../../../kernel'
import { appLook } from './data'
import { awaiting, busy, chatOf, contactsOf, cursorOf, findContact, inboxAll, inboxOf, nameOf, oneLine, remoteChatted, roundsOf, toldNow, unreadOf, untold } from './logic'
import { REPLY } from './reply'
import { PHONE_ID, TELL_CHATS, type Bubble, type MessagePage } from './types'

const CONTACTS_MAX = 20
const CHATTED_MAX = 5

/** 訊息 App 的名稱 */
const appTitle = (ctx: ModuleContext) => appLook(ctx.world).title ?? '訊息'
/** 提示詞裡「用什麼傳」：世界包取的名稱，沒有時是「手機」 */
const channel = (ctx: ModuleContext) => appLook(ctx.world).title ?? '手機'

// ---- prompt ----

/** 有未讀的人（依最早的未讀） */
const unreadFrom = (ctx: ModuleContext): string[] => [...new Set(inboxAll(ctx).map((m) => m.from))]

const unreadLine = (ctx: ModuleContext, id: string): string => `${nameOf(ctx, id)}傳來 ${unreadOf(ctx, id)} 則訊息還沒看`

/** 還沒看的訊息（「周以寧傳來 2 則訊息還沒看」）；正文另外交代內容怎麼辦 */
const unreadPrompt = (id: string, task: 'intent' | 'narration', note: string[] = []): PromptFragment => ({
  id,
  title: '手機',
  placement: 'state',
  tasks: [task],
  order: 44,
  render(ctx) {
    const lines = unreadFrom(ctx).map((from) => `${channel(ctx)}：${unreadLine(ctx, from)}`)
    return lines.length ? [...lines, ...note].join('\n') : null
  },
})

export const statePrompts: PromptFragment[] = [
  unreadPrompt('phone.state', 'intent'),
  unreadPrompt('phone.state.narration', 'narration', ['這些訊息的內容玩家在手機上看時才寫：正文不寫內容，也不替主角回。']),
  // 萃取看得到已經記下的未讀（誰、理由），正文再提到時不重記（M6-WB-05：只靠提示詞，程式不擋）。
  // 理由只給 AI 對照：主角還沒看，介面不顯示
  {
    id: 'phone.state.extraction',
    // 只和記傳來的訊息有關
    group: 'story',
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
      const contacts = contactsOf(ctx)
      const names = contacts.slice(0, CONTACTS_MAX).map((id) => nameOf(ctx, id))
      // 還沒加聯絡人、但隔空聊過的人也回得了（AI-62）
      const chatted = remoteChatted(ctx).filter((id) => !contacts.includes(id)).slice(0, CHATTED_MAX).map((id) => nameOf(ctx, id))
      if (!names.length && !chatted.length) return null
      return [
        ...(names.length ? [`${channel(ctx)}的聯絡人：${names.join('、')}`] : []),
        ...(chatted.length ? [`還沒加聯絡人、但在別的地方傳訊聊過的（例：招聘 App 的站內訊息）：${chatted.join('、')}。主角說要回他們 → 和聯絡人一樣送 send_message。`] : []),
        '主角說要傳訊息給聯絡人 → send_message（text 寫主角要傳的話）。對方的回覆玩家在手機上看：不要替對方回，也不要為了看訊息產生指令。',
      ].join('\n')
    },
  },
]

// ---- 寫進故事的對話（ADR 0062 §2） ----

/** 一次最多寫幾則：沒給 AI 看的不能算寫過，多的留到下一次 */
const TOLD_MAX = 80
const nextTell = (ctx: ModuleContext): Bubble[] => untold(ctx).slice(0, TOLD_MAX)

/** 原文：一行一則。不回的理由只給 AI */
const transcript = (ctx: ModuleContext, list: Bubble[]): string =>
  list
    .map((b) => {
      const name = nameOf(ctx, b.with)
      if (b.read) return `（${name}看了，沒有回${b.why ? `：${b.why}；主角不知道為什麼` : ''}）`
      return b.me ? `主角→${name}：${oneLine(b.text)}` : `${name}→主角：${oneLine(b.text)}`
    })
    .join('\n')

const REMOTE_TAG = '只有訊息往來的人，人物標籤寫 remote。'

const told = (task: 'intent' | 'narration' | 'extraction', which: (ctx: ModuleContext) => Bubble[], text: (via: string, lines: string) => string): PromptFragment => ({
  id: `phone.told.${task}`,
  title: '手機訊息',
  placement: 'state',
  tasks: [task],
  order: 46,
  render(ctx, group) {
    const list = which(ctx)
    if (!list.length) return null
    const out = text(channel(ctx), transcript(ctx, list))
    // 傳過的話和正文一樣，分組送時三組都要看（錢、約定在裡面）；人物標籤只有人與事那一組記
    return group && group !== 'story' ? out.replace(REMOTE_TAG, '') : out
  },
})

/** 「寫進故事」那一輪正文怎麼帶過這段對話（試過的原文，AI-68） */
const TELL_NARRATION = '先用一小段敘述帶過這段對話，寫成已經聊完的事：主角在哪裡、手上在做什麼、聊出了什麼、怎麼想。玩家剛在手機上一則一則看過，故事裡不要再照順序重播；不引用訊息的原文，用自己的話講（例：對方抱怨了幾句工作，約好幾點見）。不補雙方沒傳過的話、貼圖與表情，不替主角多答應什麼。畫面上看得到對方已讀。接著才寫這一輪其他的行動；沒有別的行動時，停在主角放下手機。'

export const toldPrompts: PromptFragment[] = [
  told('intent', nextTell, (via, lines) => `主角在這一輪的行動之前，用${via}傳過這些訊息：\n${markSpokenNumbers(lines)}\n先把主角傳的每一句看過一遍，該送的指令排在這一輪其他行動的前面，不要因為玩家後面又打了別的事就漏掉：主角說「我轉…給你」，就是現在轉 → 一定送 spend（to 寫那個人；錢夠不夠由遊戲判定，不夠也照送）；約好的時間地點 → add_calendar_entry（title 寫和誰做什麼）；答應的重大決定照平常的規則。說要去做的事（例：我現在過去）不是現在做，不送移動或其他行動。對方說的話不能當成主角答應。傳訊息本身已經記下，不要再送 send_message。spend 只在主角這幾句話自己寫了要轉多少錢時才送，金額照那一句寫。`),
  told('narration', toldNow, (via, lines) => `主角這一輪用${via}傳過這些訊息，已經傳完，玩家看過原文：\n${lines}\n${TELL_NARRATION}`),
  told('extraction', toldNow, (via, lines) => `這一輪主角用${via}傳過這些訊息，和正文一樣算數（約定、錢、答應的事、對方說的近況都從這裡記）：\n${markSpokenNumbers(lines)}\n對方說的話不能當成主角答應；對方說要給錢、已經轉了，主角沒有收下就不記。主角不知道的理由不要記。${REMOTE_TAG}訊息裡說要做、還沒做的事不要記成已經發生。`),
]

/** 貢獻點 turnFirst：還沒寫進故事的，下一輪開始時一次全部寫；對話頁的「結束」用同一份 */
export function tellFirst(ctx: ModuleContext): { type: string; params: { ids: string[]; text: string }; label: string } | null {
  const list = nextTell(ctx)
  if (!list.length) return null
  const names = [...new Set(list.map((b) => b.with))].map((id) => nameOf(ctx, id)).join('、')
  const mine = list.filter((b) => b.me).map((b) => `（傳給${nameOf(ctx, b.with)}）${b.text}`)
  return { type: TELL_CHATS, params: { ids: list.map((b) => b.id), text: mine.length ? mine.join('\n') : `（看了${names}傳來的訊息）` }, label: `和${names}傳訊息` }
}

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

/** 對話頁最多列幾段；面板與列表看最後幾則 */
const SHOWN = 20

/** 和這個人的往來拆成一則一則（舊的在前） */
const messagesOf = (ctx: ModuleContext, id: string): ((ChatLine | { who: 'me'; text: string }) & { at: GameTime })[] =>
  roundsOf(ctx, id, SHOWN).flatMap((r) => [...(r.me ? [{ who: 'me' as const, text: r.me, at: r.at }] : []), ...r.lines.map((l) => ({ ...l, at: r.at }))])

const messageRows = (ctx: ModuleContext, id: string): PanelRow[] =>
  messagesOf(ctx, id)
    .slice(-SHOWN)
    .map((m, i) => {
      const who = m.who === 'me' ? '你：' : m.who === 'them' ? `${nameOf(ctx, id)}：` : ''
      return { id: `r${i}`, label: formatWorldTime(ctx.world.calendar, m.at), text: who + clipText(oneLine(m.text), 80) }
    })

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
    rows: messageRows(ctx, o.id),
  }))
}

// ---- App 畫面（ADR 0052） ----

const MESSAGES = 'phone.messages'

/** 列表上的最後一句：最後一則有話的（自己的前面加「你：」） */
function lastLine(ctx: ModuleContext, id: string): string | undefined {
  const m = messagesOf(ctx, id).filter((x) => x.who !== 'note').at(-1)
  return m && (m.who === 'me' ? `你：${oneLine(m.text)}` : m.text)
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
const threadExists = (ctx: ModuleContext, id: string) => contactsOf(ctx).includes(id) || (lastAt(ctx, id) !== undefined && ctx.query<boolean>('core.people.active', id) !== false)

function chatView(ctx: ModuleContext, id: string): AppView {
  const name = nameOf(ctx, id)
  const contact = contactsOf(ctx).includes(id)
  const rounds = roundsOf(ctx, id, SHOWN)
  const time = (t: GameTime) => formatWorldTime(ctx.world.calendar, t)
  const open = untold(ctx, id)
  // 最後一則主角傳的還沒寫進故事：可以收回，或請對方換個回覆
  const mine = open.filter((b) => b.me).at(-1)
  const buttons: AppButton[] = mine
    ? [
        { label: '收回', run: 'app', command: 'unsend_message', params: { id: mine.id } },
        ...(chatOf(ctx, id).at(-1) !== mine ? [{ label: '換個回覆', run: 'app' as const, command: 'unsend_message', params: { id: mine.id, keep: true } }] : []),
      ]
    : []
  const end = tellFirst(ctx)
  const chat: AppBlock = {
    kind: 'chat',
    with: id,
    rounds: rounds.map((r, i) => ({
      // 同一個時間只寫一次
      at: rounds[i - 1]?.at === r.at ? '' : time(r.at),
      ...(r.me ? { me: r.me } : {}),
      lines: r.lines,
      ...(mine && r.id === mine.id ? { buttons } : {}),
    })),
    ...(contact && awaiting(ctx, id) && !busy(ctx) ? { more: { crowd: REPLY, params: { with: id, from: cursorOf(ctx, id) } } } : {}),
    ...(open.length && end ? { end: { label: '結束', run: 'turn' as const, command: end.type, params: end.params } } : {}),
    ...(contact ? { send: { label: '傳訊息', run: 'app' as const, command: 'send_message', params: { with: id }, param: 'text', placeholder: `傳給${name}的訊息` } } : {}),
    ...(!contact ? { note: '沒有聯絡方式' } : open.length ? { note: '下一次行動時寫進故事' } : {}),
  }
  return { at: { page: 'chat', id }, title: name, back: {}, blocks: [chat] }
}

function messagesApp(ctx: ModuleContext, at: AppAt): AppView {
  // 別的 App 指過來的可能是名字（那個人是按下去才建立的，按鈕上還沒有 id）
  const id = at.page === 'chat' && at.id ? (threadExists(ctx, at.id) ? at.id : findContact(ctx, at.id).id) : null
  const view = id ? chatView(ctx, id) : otherView(ctx, at)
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
      return contactsOf(ctx).includes(subject) || lastAt(ctx, subject) !== undefined
    },
    render(ctx, subject) {
      if (!subject) return null
      const contact = contactsOf(ctx).includes(subject)
      return [{ id: 'thread', ...(contact ? {} : { note: '沒有聯絡方式' }), rows: messageRows(ctx, subject) }]
    },
    badge: (ctx, subject) => (subject ? unreadOf(ctx, subject) || null : null),
    // 裝置的聯絡人頁上是一顆按鈕，開到訊息 App 的對話
    jump: (ctx, subject) => ({ app: MESSAGES, to: { page: 'chat', id: subject }, label: contactsOf(ctx).includes(subject) ? '傳訊息' : '看訊息' }),
  },
]

// ---- 記憶掛點（02 §2.1「最近訊息」、§3.1） ----

const MEMORY_BUBBLES = 12
const MEMORY_BODY = 200
const MEMORY_MAX = 600

/** 寫進故事的最後幾則（這一輪的原文已經整段給了） */
export function recentMessages(ctx: ModuleContext, present: string[], mentioned: string[]): MemoryItem[] {
  const out: MemoryItem[] = []
  for (const id of [...new Set([...present, ...mentioned])]) {
    let list = chatOf(ctx, id).filter((b) => b.told !== undefined && b.told !== ctx.state.turn && !b.read).slice(-MEMORY_BUBBLES)
    const last = list.at(-1)
    if (!last) continue
    const name = nameOf(ctx, id)
    const text = () => `和${name}的${channel(ctx)}訊息（${formatMemoryTime(ctx.world.calendar, list[0]!.at)}起）：\n${list.map((b) => `${b.me ? '主角' : name}：${clipText(oneLine(b.text), MEMORY_BODY)}`).join('\n')}`
    // 超過上限時從最舊的丟
    while (list.length > 1 && [...text()].length > MEMORY_MAX) list = list.slice(1)
    out.push({
      id: `${PHONE_ID}:${id}:${last.id}`,
      kind: 'message',
      text: text(),
      importance: 3,
      time: last.at,
      entities: [id],
      reasons: [`${channel(ctx)}訊息`],
    })
  }
  return out
}
