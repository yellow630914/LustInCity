// core.space：地點與移動。地點由世界包定義（world.locations），移動花的時間由引擎決定（01 章 §4.2）。
// 世界觀專屬的空間規則（門禁、時段、偶遇）寫成自己的模組，用驗證規則與 tick 疊在這上面。

import type { GameModule, ModuleContext, LocationDef } from '../../kernel'

/** 沒有登記連結的兩地之間，移動預設花的分鐘數 */
export const DEFAULT_TRAVEL_MINUTES = 15

export function findLocation(ctx: ModuleContext, ref: unknown): LocationDef | undefined {
  const key = String(ref ?? '').trim()
  if (!key) return undefined
  return ctx.world.locations[key] ?? Object.values(ctx.world.locations).find((l) => l.name === key)
}

const nameOf = (ctx: ModuleContext, id: string) => ctx.world.locations[id]?.name ?? id

export const spaceModule: GameModule = {
  id: 'core.space',
  name: '空間',
  tier: 'core',
  chapter: '04 章',
  dependencies: ['core.time'],
  events: {
    moved: {
      reduce(state, e) {
        state.locationId = String(e.payload.to)
      },
      summary: (e, ctx) => `來到${nameOf(ctx, String(e.payload.to))}`,
      icon: 'pin',
    },
  },
  commands: [
    {
      type: 'move',
      tier: 1,
      description: '移動到另一個地點',
      params: { to: '目的地的 id 或名稱（見「可前往」）' },
      validate(ctx, cmd) {
        const dest = findLocation(ctx, cmd.params.to)
        if (!dest) return { ok: false, severity: 'reject', reason: `沒有「${String(cmd.params.to ?? '')}」這個地點` }
        return dest.id === cmd.params.to ? { ok: true } : { ok: false, severity: 'clamp', reason: '以名稱指定地點', fixed: { ...cmd, params: { ...cmd.params, to: dest.id } } }
      },
      resolve(ctx, cmd, out) {
        const to = String(cmd.params.to)
        const from = ctx.state.locationId
        if (to === from) return
        const minutes = ctx.world.locations[from]?.links?.find((l) => l.to === to)?.minutes ?? DEFAULT_TRAVEL_MINUTES
        ctx.emit('time_advanced', { minutes })
        ctx.emit('moved', { from, to })
        out.facts.push(`主角從${nameOf(ctx, from)}來到${nameOf(ctx, to)}（約 ${minutes} 分鐘）`)
      },
    },
  ],
  prompt: [
    {
      id: 'space.reachable',
      title: '可前往',
      tasks: ['intent'],
      placement: 'state',
      order: 10,
      render(ctx) {
        const links = ctx.world.locations[ctx.state.locationId]?.links ?? []
        return links.map((l) => `- ${l.to}（${nameOf(ctx, l.to)}，約 ${l.minutes} 分鐘）`).join('\n') || '（附近沒有登記的出口）'
      },
    },
    {
      id: 'space.places',
      title: '所有地點',
      tasks: ['intent'],
      placement: 'state',
      order: 11,
      render(ctx) {
        return Object.values(ctx.world.locations)
          .map((l) => `${l.id}=${l.name}`)
          .join('、')
      },
    },
  ],
  queries: {
    find: (ctx, ref) => findLocation(ctx, ref),
  },
}
