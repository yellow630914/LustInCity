// phone：手機的訊息、通訊錄、NPC 主動傳訊息（11 章 §1–§3、§5、§6、§8；02 章 §2.1、§3.1；ADR 0044、0045 §1–§4、§9、§10；工單 M6-phone）。題材模組。
//
// - 聯絡人（開局資料、add_contact）、一對一的訊息：傳出的話（send_message）經過意圖解析，進入遠端的場景模式 phone_chat；
//   對方的話不另外存：那一輪的正文就是對方的訊息（log 記輪次，面板與記憶照輪次去拿）。
// - 對方回不回、怎麼回交給那一輪的正文（可以只寫「（已讀）」）；不做回覆排程器、群組、平台私訊、通知中心、相簿、手機鎖。
// - NPC 主動傳訊息：hour tick 依資料擲骰（一次推進最多一則），結果存進 message_queued；內容只存理由，讀的那一輪由正文寫（INV-75）。
//   別的模組與導演用 npc_message。同一個人最多 3 則未讀。
// - 約定與轉帳不在這裡處理：意圖解析照提示詞送 add_calendar_entry、spend。
// - 不檢查手機這件物品（決定 D13）；限制靠提示詞，程式只做結構檢查。
// - 玩家移除過的人（core.people.active）：聯絡人、訊息面板、未讀、通訊錄提示、主動傳訊息都不列、不挑；資料留著，
//   恢復後照樣在（ADR 0046 §4）。讀取一律走 logic.ts 的 contactsOf、inboxAll。
// - 查詢：phone.contacts、phone.isContact、phone.unread、phone.chatting。
// - 介面樞紐（ADR 0052、工單 M9-phone）：分頁是裝置版面；訊息的 App 畫面、通知（notices）、身上標籤擋著傳訊息時
//   手機不在身上（deviceOff）。這些只讀，不存檔、不進提示詞。
// 不 import 其他模組：只用查詢（core.people.find / label、relations.get）與事件。

import type { GameModule, ModuleContext } from '../../../kernel'
import { phoneCommands } from './commands'
import { initialState, phoneDataProblems } from './data'
import { phoneEvents } from './events'
import { chattingWith, contactsOf, stateOf, unreadOf } from './logic'
import { chatPrompts, extractionHints, messageNotices, phonePanels, recentMessages, statePrompts, statusGroups } from './present'
import { phoneTicks } from './ticks'
import { PHONE_CHAT, PHONE_ID, type PhoneState } from './types'

export { PHONE_CHAT, PHONE_ID } from './types'
export type { MessagePage, PhoneData, PhoneInboxEntry, PhoneLogEntry, PhoneStart, PhoneState } from './types'

/** 身上擋著傳訊息的標籤（body 的查詢；沒有載入 body 時沒有）→ 手機不在身上的理由 */
function offReason(ctx: ModuleContext): string | null {
  const tag = ctx.query<{ name: string; blocks?: string[] }[]>('body.statuses')?.find((t) => t.blocks?.includes('send_message'))
  return tag ? `${tag.name}，手機不在身上` : null
}

export const phoneModule: GameModule<PhoneState> = {
  id: PHONE_ID,
  name: '手機',
  tier: 'common',
  chapter: '11 章',

  initState: (world) => initialState(world),
  checkData: (world) => phoneDataProblems(world),
  events: phoneEvents,
  commands: phoneCommands,
  ticks: phoneTicks,
  prompt: statePrompts,
  extraction: extractionHints,

  scenes: [
    {
      id: PHONE_CHAT,
      label: '手機訊息',
      enter: 'player',
      remote: true,
      input: 'send_message',
      length: { min: 10, max: 300 },
      prompt: chatPrompts,
      // 這一輪沒有傳也沒有讀（log 的最後一筆不是這一輪）→ 放下手機
      turn(ctx) {
        if (stateOf(ctx).log.at(-1)?.turn !== ctx.state.turn) ctx.scene.exit('放下了手機')
      },
    },
  ],

  queries: {
    /** → 聯絡人 id（複本；玩家移除過的人不列，資料留著） */
    contacts: (ctx) => contactsOf(ctx),
    isContact: (ctx, id) => contactsOf(ctx).includes(String(id)),
    /** (id?) → 未讀則數（省略：全部）；移除過的人的不算 */
    unread: (ctx, id) => unreadOf(ctx, id === undefined ? undefined : String(id)),
    /** → 正在傳訊息的對象 id；沒有時 null */
    chatting: (ctx) => chattingWith(ctx),
  },

  memory: [{ id: 'phone.recent', tasks: ['narration'], collect: (ctx, q) => recentMessages(ctx, q.present, q.mentioned) }],

  tabs: [{ id: 'phone', title: '手機', icon: 'phone', order: 30, layout: 'device' }],
  status: statusGroups,
  panels: phonePanels,
  contributes: {
    notices: (ctx) => messageNotices(ctx),
    deviceOff: (ctx, tab) => (tab === 'phone' ? offReason(ctx) : null),
  },
}
