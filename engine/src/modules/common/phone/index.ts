// phone：手機的訊息、通訊錄、NPC 主動傳訊息（11 章 §1–§3、§5、§6、§8；02 章 §2.1、§3.1；ADR 0045 §4、0062）。題材模組。
//
// - 傳訊息是 App 動作：不跑一輪、不動時間。對方的話由旁人的聲音 phone.reply 寫（正文的模型），寫完存起來，不再變。
// - 還沒寫進故事的，下一輪開始時一次全部寫（貢獻點 turnFirst → tell_chats）；對話頁的「結束」就是只做這件事的一輪。
//   主角說的話是那一輪的輸入，照常做意圖解析：約定、轉帳、重大決定都從那裡來。這一輪的正文與萃取拿到整段原文。
// - 事件每個分支都有（manual），「寫過」只屬於那個分支；倒回之後，傳在那一輪之後的不算數（logic.ts 的 chatOf；INV-124）。
// - NPC 主動傳訊息：hour tick 依資料擲骰（一次推進最多一則），結果存進 message_queued；內容只存理由，打開對話時才寫（INV-75）。
//   別的模組與導演用 npc_message。同一個人最多 3 則未讀。
// - 不檢查手機這件物品（決定 D13）；限制靠提示詞，程式只做結構檢查。
// - 玩家移除過的人（core.people.active）：聯絡人、訊息面板、未讀、通訊錄提示、主動傳訊息都不列、不挑；資料留著，
//   恢復後照樣在（ADR 0046 §4）。讀取一律走 logic.ts 的 contactsOf、inboxAll、chatOf。
// - 查詢：phone.contacts、phone.unread。
// - 介面樞紐（ADR 0052、工單 M9-phone）：分頁是裝置版面；訊息的 App 畫面、通知（notices）、身上標籤擋著傳訊息時
//   手機不在身上（deviceOff）。這些只讀，不存檔、不進提示詞。
// - 舊存檔：以前的往來（log）從那幾輪的正文切成氣泡；停在 phone_chat 場景裡的，下一輪自動離開。
// 不 import 其他模組：只用查詢與事件。

import type { GameModule, ModuleContext } from '../../../kernel'
import { phoneCommands } from './commands'
import { initialState, phoneDataProblems } from './data'
import { phoneEvents } from './events'
import { contactsOf, toldNow, unreadOf } from './logic'
import { extractionHints, messageNotices, phonePanels, recentMessages, statePrompts, statusGroups, tellFirst, toldPrompts } from './present'
import { phoneCrowd } from './reply'
import { phoneTicks } from './ticks'
import { PHONE_CHAT, PHONE_ID, type PhoneState } from './types'

export { PHONE_ID } from './types'
export type { Bubble, MessagePage, PhoneData, PhoneInboxEntry, PhoneLogEntry, PhoneStart, PhoneState } from './types'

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
  prompt: [...statePrompts, ...toldPrompts],
  extraction: extractionHints,
  crowd: phoneCrowd,

  // 舊存檔停在手機訊息場景裡的：下一輪自動離開（ADR 0062）
  scenes: [{ id: PHONE_CHAT, label: '手機訊息', enter: 'player', away: true, turn: (ctx) => ctx.scene.exit('放下了手機') }],

  queries: {
    /** → 聯絡人 id（複本；玩家移除過的人不列，資料留著） */
    contacts: (ctx) => contactsOf(ctx),
    /** (id?) → 未讀則數（省略：全部）；移除過的人的不算 */
    unread: (ctx, id) => unreadOf(ctx, id === undefined ? undefined : String(id)),
  },

  memory: [{ id: 'phone.recent', tasks: ['narration'], collect: (ctx, q) => recentMessages(ctx, q.present, q.mentioned) }],

  tabs: [{ id: 'phone', title: '手機', icon: 'phone', order: 30, layout: 'device' }],
  status: statusGroups,
  panels: phonePanels,
  contributes: {
    notices: (ctx) => messageNotices(ctx),
    turnFirst: (ctx) => tellFirst(ctx),
    remotePeople: (ctx) => toldNow(ctx).map((b) => b.with),
    deviceOff: (ctx, tab) => (tab === 'phone' ? offReason(ctx) : null),
  },
}
