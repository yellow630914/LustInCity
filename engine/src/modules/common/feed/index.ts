// feed（題材模組）：別人的帳號、動態（種子與路人）、追蹤、按讚、留言、陌生私訊、滑手機的時間、朋友圈
// （10 章 §6，以 ADR 0052 為準；dev/work/M9-feed.md）。
//
// - 帳號、配方、話題是世界資料（world.modules.feed）；平台來自 platform.*，程式不寫任何平台的名稱。
// - 時間過去只留一句「誰發了什麼事」，打開才寫內文；寫好的不再變。沒互動過的路人貼文不進存檔。
// - 讀到的東西不自動改壓力、錢、事實：壓力只在收起手機的那一輪改，事實只有玩家按「記下來」。
// - 不 import 其他模組：只用查詢（platform.*、photos.*、phone.*、core.people、relations.get、economy.format）與後續指令；
//   phone、relations、photos、economy、body 都可以沒有載入。
// - 收集 feedNews（{ since } → { id, text, clue?, platforms?, who? }[]）與 feedLive（{ platform } → 直播中的卡片）。

import { sameName, type EventSubscription, type GameModule, type ModuleContext, type PanelDef, type World } from '../../../kernel'
import { circleCommands, circleCrowds, circleEvents, circleMemory, circlePhotoActions, circlePhotos, justFragment } from './circle'
import { feedCommands, usedNow } from './commands'
import { feedCrowds } from './crowd'
import { dataOf, dataProblems } from './data'
import { feedEvents } from './events'
import { emptyState, firstSentence, myAccounts, others, stateOf, strangerNote } from './logic'
import { dmNotices, platformPages } from './present'
import { recordFragment } from './prompts'
import { feedTick } from './ticks'
import { FEED_ID, type FeedState } from './types'

export { FEED_ID } from './types'
export type { AccountDef, Dm, FeedData, FeedState, Moment, Other, Seed } from './types'

/** 開局就追蹤的帳號（world.start.modules.feed） */
function initState(world: World): FeedState {
  const followed = new Set(((world.start?.modules?.feed ?? {}) as { followed?: string[] }).followed ?? [])
  const mine = dataOf(world)
    .accounts.filter((a) => followed.has(a.id))
    .map((a) => ({ id: a.id, platform: a.platform, name: a.name, text: a.text, fans: a.fans, ...(a.npc ? { npc: a.npc } : {}), followed: true as const }))
  return { ...emptyState(), others: mine }
}

/** 主角的貼文爆了多久之後有人議論 */
const BURST_AFTER = 120

/** 主角的貼文爆了：一則匿名的議論 */
function burstNews(ctx: ModuleContext, arg: unknown) {
  const since = Number((arg as { since?: number } | undefined)?.since ?? 0)
  const accounts = myAccounts(ctx)
  const posts = ctx.query<{ id: string; account: string; at: number; text: string; burst?: true; removed?: true }[]>('platform.posts') ?? []
  return posts.flatMap((p) => {
    const a = p.burst && !p.removed && p.at >= since && ctx.state.time - p.at >= BURST_AFTER ? accounts.find((x) => x.id === p.account) : undefined
    return a ? [{ id: `burst:${p.id}`, text: `「${a.name}」那則「${firstSentence(p.text, 30) || '照片'}」爆了`, platforms: [a.platform] }] : []
  })
}

const subscriptions: EventSubscription[] = [
  {
    id: 'feed.minutes',
    events: ['post_published', 'photo_taken', 'group_sent', 'moment_posted'],
    run(ctx, e) {
      // 畫面上做的才算滑手機；正文裡做的時間由那一輪過
      const minutes = Number(e.payload.minutes ?? 0)
      if (e.manual && minutes > 0) ctx.emit('feed_used', { minutes })
    },
  },
  {
    id: 'feed.people',
    events: ['npc_created'],
    run(ctx, e) {
      const npc = e.payload.npc as { id: string; name: string }
      for (const d of stateOf(ctx).dms)
        if (d.answered !== undefined && !ctx.state.npcs[d.answered] && !ctx.world.characters[d.answered] && sameName(d.answered, npc.name)) ctx.emit('feed_dm_answered', { id: d.id, answered: npc.id })
      // 和某個帳號同名：接上他，不多一個帳號
      const linked = others(ctx)
        .filter((o) => !o.npc && !o.id.startsWith('o:s:') && sameName(o.name, npc.name))
        .map((o) => ({ ...o, npc: npc.id }))
      if (linked.length) ctx.emit('feed_linked', { others: linked })
    },
  },
]

/** 沒有畫面的面板：收起手機時把滑掉的時間排進下一輪 */
const usedPanel: PanelDef = {
  id: 'feed.used',
  title: '滑手機',
  scope: 'game',
  tab: 'phone',
  render: () => null,
  leave(ctx) {
    const used = usedNow(ctx)
    return used ? { label: `滑手機 ${used.minutes} 分鐘`, command: { type: 'use_phone', params: {} } } : null
  },
}

export const feedModule: GameModule<FeedState> = {
  id: FEED_ID,
  name: '動態',
  tier: 'common',
  chapter: '10 章 §6',
  dependencies: ['core.time', 'core.space', 'core.calendar', 'core.people', 'core.turn', 'platform'],

  initState,
  checkData: dataProblems,
  events: { ...feedEvents, ...circleEvents },
  commands: [...feedCommands, ...circleCommands],
  ticks: [feedTick],
  subscribe: subscriptions,
  queries: {
    /** () → 別人的帳號；有開播時段的帶 live（世界資料；追蹤過、存進存檔的那一筆也帶） */
    others: (ctx) => {
      const slots = new Map(dataOf(ctx.world).accounts.map((a) => [a.id, a.live]))
      return others(ctx).map((o) => structuredClone(slots.get(o.id) ? { ...o, live: slots.get(o.id) } : o))
    },
    /** (人物 id) → 從私訊認識的人看得到主角什麼（寫他的回覆用）；不是、或已經碰過面是 null */
    stranger: (ctx, id) => strangerNote(ctx, String(id)),
  },
  crowd: [...feedCrowds, ...circleCrowds],
  prompt: [justFragment, recordFragment],
  memory: [circleMemory],

  contributes: {
    platformPages,
    notices: dmNotices,
    feedNews: burstNews,
    photoActions: circlePhotoActions,
    photosInUse: circlePhotos,
  },

  // 和 phone 模組宣告同一個分頁：沒有載入 phone 時也建得起來
  tabs: [{ id: 'phone', title: '手機', icon: 'phone', order: 30, layout: 'device' }],
  panels: [usedPanel],
}
