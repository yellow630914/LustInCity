// core.space：地點與移動（04 章）。
//
// - 地點由世界包定義（world.locations）；正文去了世界裡沒有的地點時，萃取照正文新建（敘事生成的地點，存在這個模組的狀態）。
//   完整的 L3 地點 schema（上層地點、連結、標籤的驗證）排在 M1-entities。
// - 寫正文之前（意圖解析、介面）：move 是判定類的行動，移動花的時間由引擎決定（01 章 §4.2）。
// - 寫正文之後（萃取）：正文寫出來就是結果（ADR 0007）。「時空」一段照正文記錄成 arrive：不檢查到不到得了，
//   地點不存在就照正文新建；時間另外由 advance_time 記錄（不加移動時間）。萃取送來 move 時也改用 arrive 記錄。
// - 世界觀專屬的空間規則（門禁、時段、偶遇）寫成自己的模組：寫正文之前的檢查用合理性規則（plausibility）疊在 move 上。

import type { GameModule, LocationDef, ModuleContext } from '../../kernel'

export const SPACE_ID = 'core.space'

/** 沒有登記連結的兩地之間，移動預設花的分鐘數 */
export const DEFAULT_TRAVEL_MINUTES = 15
/** 敘事生成的地點：名稱與描述的長度上限 */
export const PLACE_NAME_MAX = 30
export const PLACE_DESC_MAX = 80

export interface SpaceState {
  /** 敘事生成的地點（id → 地點）；世界包的地點在 world.locations */
  places: Record<string, LocationDef>
}

const placesOf = (ctx: ModuleContext) => ctx.slice<SpaceState>(SPACE_ID)?.places ?? {}
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n) : t)

/** 依 id 或名稱找地點（世界包的地點與敘事生成的地點） */
export function findLocation(ctx: ModuleContext, ref: unknown): LocationDef | undefined {
  const key = str(ref)
  if (!key) return undefined
  const extra = placesOf(ctx)
  return ctx.world.locations[key] ?? extra[key] ?? [...Object.values(ctx.world.locations), ...Object.values(extra)].find((l) => l.name === key)
}

const placeOf = (ctx: ModuleContext, id: string): LocationDef | undefined => ctx.world.locations[id] ?? placesOf(ctx)[id]
const nameOf = (ctx: ModuleContext, id: string) => placeOf(ctx, id)?.name ?? id
const locationOf = (p: Record<string, unknown>) => p.location as LocationDef

export const spaceModule: GameModule<SpaceState> = {
  id: SPACE_ID,
  name: '空間',
  tier: 'core',
  chapter: '04 章',
  dependencies: ['core.time'],
  initState: () => ({ places: {} }),
  events: {
    moved: {
      reduce(state, e) {
        state.locationId = String(e.payload.to)
      },
      summary: (e, ctx) => `來到${nameOf(ctx, String(e.payload.to))}`,
      icon: 'pin',
      // AI 誤判的移動可以撤銷（回到原地；時間不倒回）
      undo: (ctx, e) => void ctx.emit('moved', { from: e.payload.to, to: e.payload.from }),
      canUndo: (ctx, e) => ctx.state.locationId === e.payload.to && !!placeOf(ctx, String(e.payload.from)),
    },
    /** 敘事生成的地點：{ location }（ADR 0007；完整 schema 在 M1-entities） */
    location_created: {
      reduce(state, e) {
        const st = state.modules[SPACE_ID] as SpaceState
        const loc = structuredClone(locationOf(e.payload))
        st.places = { ...st.places, [loc.id]: loc }
      },
      summary: (e) => `新地點：${locationOf(e.payload).name}`,
      icon: 'map',
      undo: (ctx, e) => void ctx.emit('location_removed', { id: locationOf(e.payload).id }),
      // 主角還在那裡時不能撤銷（先撤銷「來到……」）
      canUndo: (ctx, e) => !!placesOf(ctx)[locationOf(e.payload).id] && ctx.state.locationId !== locationOf(e.payload).id,
    },
    location_removed(state, e) {
      const st = state.modules[SPACE_ID] as SpaceState
      const { [String(e.payload.id)]: _gone, ...rest } = st.places
      st.places = rest
    },
  },
  commands: [
    {
      type: 'move',
      tier: 1,
      label: '移動',
      description: '移動到另一個地點',
      params: { to: '目的地的 id 或名稱（見「可前往」）' },
      // 移動花的時間由引擎決定；萃取送來時改用 arrive 照正文記錄
      judged: true,
      recordAs: (cmd) => ({ ...cmd, type: 'arrive', params: { to: cmd.params.to } }),
      validate(ctx, cmd) {
        const dest = findLocation(ctx, cmd.params.to)
        if (!dest) return { ok: false, severity: 'reject', reason: `沒有「${str(cmd.params.to)}」這個地點` }
        return dest.id === cmd.params.to ? { ok: true } : { ok: false, severity: 'clamp', reason: '以名稱指定地點', fixed: { ...cmd, params: { ...cmd.params, to: dest.id } } }
      },
      resolve(ctx, cmd, out) {
        const to = String(cmd.params.to)
        const from = ctx.state.locationId
        if (to === from) return
        const minutes = placeOf(ctx, from)?.links?.find((l) => l.to === to)?.minutes ?? DEFAULT_TRAVEL_MINUTES
        ctx.emit('time_advanced', { minutes })
        ctx.emit('moved', { from, to })
        out.facts.push(`主角從${nameOf(ctx, from)}來到${nameOf(ctx, to)}（約 ${minutes} 分鐘）`)
      },
    },
    {
      // 萃取的時空同步（ADR 0007）：正文結束時主角在哪裡。不檢查到不到得了；地點不存在就照正文新建
      type: 'arrive',
      tier: 3,
      label: '地點',
      description: '正文結束時主角所在的地點（照正文記錄）',
      params: { to: '地點 id 或名稱', description: '新地點的一句描述' },
      sources: ['extraction'],
      unlisted: true,
      validate(ctx, cmd) {
        const to = clip(str(cmd.params.to), PLACE_NAME_MAX)
        if (!to) return { ok: false, severity: 'reject', reason: '沒有寫地點' }
        const dest = findLocation(ctx, to)
        const fixed = { to: dest?.id ?? to, ...(!dest && str(cmd.params.description) ? { description: clip(str(cmd.params.description), PLACE_DESC_MAX) } : {}) }
        return JSON.stringify(cmd.params) === JSON.stringify(fixed) ? { ok: true } : { ok: false, severity: 'clamp', reason: '整理地點', fixed: { ...cmd, params: fixed } }
      },
      resolve(ctx, cmd) {
        let dest = findLocation(ctx, cmd.params.to)
        if (!dest) {
          // 照正文新建（id 用事件序號，整個存檔唯一）
          dest = { id: `loc_n${ctx.state.nextSeq}`, name: String(cmd.params.to), description: str(cmd.params.description) }
          ctx.emit('location_created', { location: dest })
        }
        const from = ctx.state.locationId
        if (dest.id !== from) ctx.emit('moved', { from, to: dest.id })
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
        const links = placeOf(ctx, ctx.state.locationId)?.links ?? []
        return links.map((l) => `- ${l.to}（${nameOf(ctx, l.to)}，約 ${l.minutes} 分鐘）`).join('\n') || '（附近沒有登記的出口）'
      },
    },
    {
      id: 'space.places',
      title: '所有地點',
      tasks: ['intent', 'extraction'],
      placement: 'state',
      order: 11,
      render(ctx) {
        return [...Object.values(ctx.world.locations), ...Object.values(placesOf(ctx))].map((l) => `${l.id}=${l.name}`).join('、')
      },
    },
  ],
  queries: {
    /** 依 id 或名稱找地點（世界包與敘事生成的） */
    find: (ctx, ref) => findLocation(ctx, ref),
    /** 敘事生成的地點（複本） */
    places: (ctx) => structuredClone(Object.values(placesOf(ctx))),
  },
}
