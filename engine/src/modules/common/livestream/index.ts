// livestream（題材模組）：直播（10 章 §5，以 ADR 0051 為準；dev/work/M9-livestream.md）。
//
// - 自己開播是一份動詞為「直播」的工作：錢、精力、花的時間走 occupation 的 work_shift（INV-95），每三十分鐘補成一段；
//   觀眾、打賞的名單、漲粉、訂閱、尺度的兩條線在這裡算，引擎決定、不由 AI 決定（過線不擲骰）。
// - 聊天室是場景的側欄：送禮、訂閱、平台訊息由引擎排進去，AI 只寫留言。
// - 看別人直播：誰在播照 feed 帳號的開播時段算。
// - 平台、暱稱、禮物、事件、直播電腦都是世界資料；程式不寫任何平台的名稱。
// - 不 import 其他模組：只用查詢、貢獻點與後續指令；housing、inventory、organization、wardrobe、skills、photos、feed、body、
//   relations、economy 都可以沒有載入。

import type { GameModule, ModuleContext } from '../../../kernel'
import { chatCrowds } from './chat'
import { dataProblems } from './data'
import { hostCommands, hostEvents, hostSubscriptions, hostTurn, jobs, onAirRule, shiftRisks, shiftTerms } from './host'
import { onAir, rigHere } from './logic'
import { livestreamPrompts } from './prompts'
import { HOST_MODE, LIVESTREAM_ID, WATCH_MODE, type LivestreamState } from './types'
import { feedLive, hostView, platformPages, watchView } from './view'
import { watchCommands, watchEvents, watchSubscriptions, watchTurn } from './watch'

export { LIVESTREAM_ID } from './types'
export type { Live, LiveSegment, LiveSummary, LivestreamData, LivestreamState, Tip, WatchGift } from './types'

export const livestreamModule: GameModule<LivestreamState> = {
  id: LIVESTREAM_ID,
  name: '直播',
  tier: 'common',
  chapter: '10 章 §5',
  dependencies: ['core.space', 'core.time', 'core.calendar', 'core.people', 'core.turn', 'platform', 'occupation'],

  initState: () => ({ live: null, last: null }),
  checkData: dataProblems,
  events: { ...hostEvents, ...watchEvents },
  commands: [...hostCommands, ...watchCommands],
  validators: [{ id: 'livestream.on_air', appliesTo: ['work_shift', 'start_shift', 'wait'], plausibility: true, check: onAirRule }],
  subscribe: [...hostSubscriptions, ...watchSubscriptions],
  crowd: chatCrowds,
  prompt: livestreamPrompts,
  scenes: [
    { id: HOST_MODE, label: '直播', enter: 'player', length: { min: 700, max: 1200 }, side: 'livestream.chat', turn: hostTurn, view: hostView },
    { id: WATCH_MODE, label: '看直播', enter: 'player', length: { min: 300, max: 700 }, side: 'livestream.watch', turn: watchTurn, view: watchView },
  ],

  queries: {
    /** (平台 id?) → 現在在播的別人 */
    on: (ctx: ModuleContext, platform?: unknown) => onAir(ctx, typeof platform === 'string' ? platform : undefined),
    /** () → 這裡用得到的直播電腦 { label, boost } 或 null */
    rig: (ctx: ModuleContext) => {
      const rig = rigHere(ctx)
      return rig ? { label: rig.label, boost: rig.boost } : null
    },
  },

  contributes: { jobs, shiftTerms, shiftRisks, platformPages, feedLive },
}
