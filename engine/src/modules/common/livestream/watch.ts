// 看別人直播（dev/work/M9-livestream.md §6）：進直播間、每輪十五分鐘、送禮、播完下播。
// 時間用後續指令 wait 走（INV-95：這個模組不發時間事件）。送禮的錢用後續指令 charge 扣：玩家按的、說的就是決定，
// 多少錢都不另外問（spend 到了大額門檻會出確認卡，禮物卻已經送出）；付不出來的在 validate 就擋下，不送。

import type { CommandHandler, EventDef, EventSubscription, GameEvent, ModuleContext, Resolution } from '../../../kernel'
import { dataOf } from './data'
import { OK, reject } from './host'
import { money, onAir, stateOf, str, watching } from './logic'
import { LIVESTREAM_ID, WATCH_MINUTES, WATCH_MODE, type Gift, type Live, type LivestreamState, type WatchGift } from './types'

const slice = (state: { modules: Record<string, unknown> }) => state.modules[LIVESTREAM_ID] as LivestreamState
const watched = (state: { modules: Record<string, unknown> }) => {
  const live = slice(state).live
  return live?.role === 'watch' ? live : null
}

export const watchEvents: Record<string, EventDef | ((state: any, e: GameEvent) => void)> = {
  watch_started: {
    reduce(state, e) {
      const s = slice(state)
      const live = structuredClone(e.payload.live) as Live
      const mine = (s.loose ?? []).filter((g) => g.account === live.account && g.turn === live.since)
      if (mine.length) live.sent = [...(live.sent ?? []), ...mine]
      delete s.loose
      s.live = live
    },
    summary: (e) => `進了「${(e.payload.live as Live).name}」的直播間`,
    icon: 'video',
  },
  /** { gift: WatchGift }：按鈕送的每個分支都有（錢也是）。重新判定時它比進直播間先套用：先放著，進去時併進去 */
  gift_sent: {
    reduce(state, e) {
      const live = watched(state)
      const gift = structuredClone(e.payload.gift) as WatchGift
      if (live && (gift.account === undefined || gift.account === live.account)) (live.sent ??= []).push(gift)
      else (slice(state).loose ??= []).push(gift)
    },
    hidden: true,
  },
  watch_closed: {
    reduce(state) {
      if (watched(state)) slice(state).live = null
    },
    hidden: true,
  },
}

/** 一次最多送幾個（結構上的上限） */
const GIFT_MAX = 99
const giftCount = (v: unknown) => Math.min(GIFT_MAX, Math.max(1, Math.floor(Number(v)) || 1))

/** 玩家要送的禮物：寫了名字照名字；只寫金額挑價錢最接近的（最多超過一成；沒有夠近的就最便宜那個） */
function giftFor(ctx: ModuleContext, params: Record<string, unknown>): Gift | string {
  const gifts = dataOf(ctx.world).gifts
  const name = str(params.gift)
  if (name) return gifts.find((g) => g.name === name) ?? '沒有這個禮物'
  const amount = Number(params.amount)
  if (!gifts.length || !(amount > 0)) return '要送什麼禮物'
  return gifts.filter((g) => g.price <= amount * 1.1).reduce((best, g) => (Math.abs(g.price - amount) < Math.abs(best.price - amount) ? g : best), gifts[0]!)
}

export const watchCommands: CommandHandler[] = [
  {
    type: 'watch_live',
    tier: 1,
    label: '看直播',
    description: '進某人的直播間',
    sources: ['ui', 'intent'],
    unlisted: true,
    params: { account: '帳號 id' },
    validate(ctx, cmd) {
      const live = stateOf(ctx).live
      if (live) return reject(live.role === 'host' ? '正在直播' : '正在看直播')
      const ref = str(cmd.params.account)
      if (!onAir(ctx).some((o) => o.id === ref || o.name === ref)) return reject('現在沒有在直播')
      const blocked = ctx.scene.blocked(WATCH_MODE, cmd.source)
      return blocked ? reject(blocked) : OK
    },
    resolve(ctx, cmd) {
      const ref = str(cmd.params.account)
      const o = onAir(ctx).find((x) => x.id === ref || x.name === ref)!
      ctx.scene.enter(WATCH_MODE)
      const live: Live = {
        role: 'watch', account: o.id, platform: o.platform, job: '', kind: o.kind, camera: 0, segments: [],
        name: o.name, viewers: o.viewers, end: o.end, since: ctx.state.turn, ...(o.npc ? { npc: o.npc } : {}),
      }
      ctx.emit('watch_started', { live })
      ctx.dispatch('wait', { minutes: WATCH_MINUTES, activity: '看直播' })
    },
  },
  {
    type: 'tip_host',
    tier: 1,
    label: '送禮',
    description: '在直播間送禮物給主播',
    sources: ['ui', 'intent'],
    app: true,
    unlisted: true,
    params: { gift: '禮物名稱', amount: '金額', count: '幾個' },
    validate(ctx, cmd) {
      if (!watching(ctx)) return reject('沒有在看直播')
      const gift = giftFor(ctx, cmd.params)
      if (typeof gift === 'string') return reject(gift)
      const broke = ctx.query<string | null>('economy.canPay', gift.price * giftCount(cmd.params.count))
      return broke ? reject(broke) : OK
    },
    resolve(ctx, cmd) {
      const live = watching(ctx)!
      const gift = giftFor(ctx, cmd.params) as Gift
      const count = giftCount(cmd.params.count)
      if (ctx.has('economy')) ctx.dispatch('charge', { amount: gift.price * count, what: `打賞「${live.name}」（${gift.name}${count > 1 ? `×${count}` : ''}）`, category: '娛樂' })
      const sent: WatchGift = { turn: ctx.state.turn, account: live.account, gift: gift.name, amount: gift.price, ...(cmd.source === 'intent' ? { typed: true as const } : {}) }
      // 聊天室一個一列
      for (let i = 0; i < count; i++) ctx.emit('gift_sent', { gift: sent })
    },
  },
]

/** 按鈕送的、還沒寫進任何一輪的（剛按的那幾個） */
export const freshGifts = (ctx: ModuleContext, live: Live) => (live.sent ?? []).filter((g) => !g.typed && g.turn === ctx.state.turn)

export function watchTurn(ctx: ModuleContext, out: Resolution) {
  const live = watching(ctx)
  if (!live) return void ctx.scene.exit()
  if (ctx.state.time >= (live.end ?? 0)) {
    out.facts.push(`「${live.name}」下播了`)
    return void ctx.scene.exit()
  }
  ctx.dispatch('wait', { minutes: WATCH_MINUTES, activity: '看直播' })
}

export const watchSubscriptions: EventSubscription[] = [
  {
    id: 'livestream.left',
    events: ['scene_ended'],
    run(ctx, e) {
      if ((e.payload.scene as { mode?: string }).mode === WATCH_MODE && watching(ctx)) ctx.emit('watch_closed', {})
    },
  },
]

export const giftLabel = (ctx: ModuleContext, g: Gift) => `${g.name} ${money(ctx, g.price)}`
