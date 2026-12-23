// 時間過去數字就長（一段時間一個事件）；簽約、解約時工作室的帳號。

import { stableUnit, type EventSubscription, type ModuleContext, type TickHandler } from '../../../kernel'
import { dataOf } from './data'
import { cut, turnId } from './commands'
import { nowOf, platformOf, stateOf, transfer, type Transfer } from './logic'
import { NAME_MAX, type Numbers } from './types'

export const numbersTick: TickHandler = {
  id: 'platform.numbers',
  interval: 'on_time_advance',
  run(ctx, span) {
    const st = stateOf(ctx)
    const posts: { id: string; now: Numbers }[] = []
    const gained = new Map<string, { fans: number; likes: number }>()
    for (const p of st.posts) {
      if (p.removed) continue
      const now = nowOf(p.goal, (span.to - p.at) / 60)
      if (JSON.stringify(now) === JSON.stringify(p.now)) continue
      posts.push({ id: p.id, now })
      const g = gained.get(p.account) ?? { fans: 0, likes: 0 }
      gained.set(p.account, { fans: g.fans + now.fans - p.now.fans, likes: g.likes + now.likes - p.now.likes })
    }
    if (!posts.length) return
    // 引流只拿自己長出來的
    const carried = new Map<string, Transfer>()
    for (const [id, g] of gained) {
      const a = st.accounts.find((x) => x.id === id)
      if (a) transfer(ctx, a, g.fans, carried)
    }
    const accounts = st.accounts.flatMap((a) => {
      const g = gained.get(a.id)
      const t = carried.get(a.id)
      return g || t ? [{ id: a.id, fans: a.fans + (g?.fans ?? 0) + (t?.add ?? 0), likes: a.likes + (g?.likes ?? 0), ...(t ? { carry: t.carry } : {}) }] : []
    })
    ctx.emit('numbers_grew', { posts, accounts })
  },
}

/** 合約替身與真的合約模組送的那一份 */
interface Signed {
  id: string
  party: string
  partyName?: string
  clauses?: { type?: string }[]
}

/** 這幾份合約結束：掛在上面的帳號歸公司，停用 */
function release(ctx: ModuleContext, contracts: unknown[], c: Signed | undefined): void {
  for (const a of stateOf(ctx).accounts.filter((x) => contracts.includes(x.contract)))
    ctx.emit('account_stopped', { id: a.id, standing: { warns: a.warns.map((w) => ({ ...w })), stopped: { until: null, why: `合約結束，帳號歸${c?.partyName ?? '公司'}`, since: ctx.state.time } } })
}

/** 合約寫了帳號歸誰：同一個組織有舊的就接回，沒有就開一個。換約而新約沒有寫：照舊約結束處理 */
function signed(ctx: ModuleContext, c: Signed, replaces: unknown[]): void {
  const { studio } = dataOf(ctx.world)
  if (!c.clauses?.some((x) => x.type === 'account_ownership')) return release(ctx, replaces, c)
  if (!studio) return
  const platform = platformOf(ctx, studio.platform)
  if (!platform || platform.in) return
  const old = stateOf(ctx).accounts.find((a) => a.org === c.party)
  if (old) return void ctx.emit('account_attached', { id: old.id, contract: c.id })
  const [lo, hi] = studio.fans
  ctx.emit('account_opened', {
    account: {
      id: turnId(ctx, 'pa', `org:${c.party}`),
      platform: platform.id,
      name: cut(`${c.partyName ?? '公司'}・${ctx.state.protagonist.name}`, NAME_MAX),
      fans: lo + Math.floor(stableUnit(ctx.state.seed, `studio:${c.party}`) * (hi - lo + 1)),
      likes: 0,
      warns: [],
      regulars: [],
      org: c.party,
      contract: c.id,
      at: ctx.state.time,
    },
  })
}

export const platformSubscriptions: EventSubscription[] = [
  { id: 'platform.contract_signed', events: ['contract_signed'], run: (ctx, e) => signed(ctx, e.payload.contract as Signed, (e.payload.replaces as unknown[] | undefined) ?? []) },
  {
    id: 'platform.contract_ended',
    events: ['contract_ended'],
    run(ctx, e) {
      // 換約：等新的那一份簽下來再看
      if (e.payload.reason !== 'replaced') release(ctx, [e.payload.id], e.payload.contract as Signed | undefined)
    },
  },
]
