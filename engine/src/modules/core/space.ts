// core.space：地點與移動（04 章）。
//
// - 地點是 L3 實體（種類 location，ADR 0009）：世界包的地點（world.locations）與敘事生成的地點（存在這個模組的狀態）。
//   名字或別名相同就是同一個地點（sameName: merge）；比對前先正規化（簡繁、全形、空白）。
//   正文用過的其他叫法記成別名（location_alias_added），之後用名字或別名都找得到。
// - 寫正文之前（意圖解析、介面）：move 是判定類的行動，移動花的時間由引擎決定（01 章 §4.2）。
//   玩家要去世界裡沒有的地方：合不合理由意圖解析在寫正文之前判斷（ADR 0011），合理的用 create_location
//   照玩家的描述建立，再 move 過去；世界觀的限制（例：大樓裡不能多出樓層）寫成 create_location 的合理性規則。
// - 寫正文之後（萃取）：正文寫出來就是結果（ADR 0007）。「時空」一段照正文記錄成 arrive：不檢查到不到得了，
//   地點不存在就照正文新建（和當時所在的地點相連，路程用預設值；04 章 §6.4）；時間另外由 advance_time 記錄（不加移動時間）。
//   萃取送來 move 時也改用 arrive 記錄。名單上沒有、寫法像 id 的（loc_n99）是寫錯的 id，不新建（BND-5）。
// - 世界觀專屬的空間規則（門禁、時段、偶遇）寫成自己的模組：寫正文之前的檢查用合理性規則（plausibility）疊在 move 上。

import type { Command, EntityKind, EntityRef, GameModule, LocationDef, ModuleContext, ValidationResult } from '../../kernel'
import { echo, GAME_TIME_MAX, isGameTime, looksLikeId } from '../../kernel'

export const SPACE_ID = 'core.space'

/** 沒有登記連結的兩地之間，移動預設花的分鐘數 */
export const DEFAULT_TRAVEL_MINUTES = 15
/**
 * 地點：名稱（與別名）與描述的長度安全網（ADR 0021）：只擋失控的超長輸出。要寫多短寫在提示詞
 * （create_location 的參數說明、萃取「時空」一段），不是故事上的限制
 */
export const PLACE_NAME_MAX = 60
export const PLACE_DESC_MAX = 400
/**
 * 新地點的路程（分鐘）怎麼估：寫在 create_location 的參數說明（提示詞），程式不設上限（ADR 0021）。
 * 程式只做結構檢查：路程至少 1 分鐘（移動一定讓時間前進，INV-4）、不超過 GAME_TIME_MAX；移動時推進後超出遊戲能記錄的時間就拒絕
 */
export const PLACE_MINUTES_HINT = '從目前的地點過去大約幾分鐘（照玩家的描述估計，一般在 1–240 之間）'
/** 名單上給 AI 分辨地點的描述長度 */
const HINT_MAX = 16

export interface SpaceState {
  /** 敘事生成的地點（id → 地點）；世界包的地點在 world.locations */
  places: Record<string, LocationDef>
  /** 正文用過的其他叫法（世界包的地點與敘事生成的地點都可以有）：地點 id → 別名。舊存檔沒有 */
  aliases?: Record<string, string[]>
}

const sliceOf = (ctx: ModuleContext) => ctx.slice<SpaceState>(SPACE_ID)
const placesOf = (ctx: ModuleContext) => sliceOf(ctx)?.places ?? {}
const learnedOf = (ctx: ModuleContext, id: string) => sliceOf(ctx)?.aliases?.[id] ?? []
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const clip = (t: string, n: number) => ([...t].length > n ? `${[...t].slice(0, n).join('')}…` : t)
const aliasOf = (p: Record<string, unknown>) => String(p.alias ?? '').trim()

const placeOf = (ctx: ModuleContext, id: string): LocationDef | undefined => ctx.world.locations[id] ?? placesOf(ctx)[id]
const nameOf = (ctx: ModuleContext, id: string) => placeOf(ctx, id)?.name ?? id
/** 地點的所有別名：定義裡的（世界包、新建時）＋正文用過的 */
const aliasesOf = (ctx: ModuleContext, id: string) => [...(placeOf(ctx, id)?.aliases ?? []), ...learnedOf(ctx, id)]
const locationOf = (p: Record<string, unknown>) => p.location as LocationDef

/** 地點的定義加上正文用過的別名（複本） */
function withAliases(ctx: ModuleContext, def: LocationDef): LocationDef {
  const aliases = aliasesOf(ctx, def.id)
  return { ...structuredClone(def), ...(aliases.length ? { aliases } : {}) }
}

/** 地點（location）：世界包的與敘事生成的 */
export const locationKind: EntityKind = {
  kind: 'location',
  label: '地點',
  nameMax: PLACE_NAME_MAX,
  sameName: 'merge',
  segment: 'scene',
  fields: {
    description: { type: 'text', label: '描述', max: PLACE_DESC_MAX },
    parentId: { type: 'ref', label: '上層地點', kind: 'location' },
    // 值域（結構）：至少 1 分鐘、不超過遊戲能記錄的時間。多遠才合理寫在提示詞（PLACE_MINUTES_HINT）
    minutes: { type: 'number', label: '路程', min: 1, max: GAME_TIME_MAX, integer: true },
  },
  list(ctx) {
    const here = ctx.state.locationId
    const ref = (l: LocationDef, origin: EntityRef['origin'], rank: number): EntityRef => ({
      id: l.id,
      name: l.name,
      aliases: aliasesOf(ctx, l.id),
      ...(l.description ? { hint: clip(l.description, HINT_MAX) } : {}),
      origin,
      // 目前所在的地點最優先；敘事生成的地點新的在前
      rank: l.id === here ? Number.MAX_SAFE_INTEGER : rank,
    })
    return [
      ...Object.values(ctx.world.locations).map((l) => ref(l, 'world', 0)),
      ...Object.values(placesOf(ctx)).map((l) => ref(l, 'narrative', Number(l.id.replace(/\D/g, '')) || 1)),
    ]
  },
}

/** 依 id、名稱或別名找地點（世界包的地點與敘事生成的地點）；同名的有好幾個時取目前所在、最新的那一個 */
export function findLocation(ctx: ModuleContext, ref: unknown): LocationDef | undefined {
  const hit = ctx.entities.find('location', ref)[0]
  return hit ? placeOf(ctx, hit.id) : undefined
}

/** 兩地之間移動花的分鐘數：任一方登記了連結就用它，否則用預設值 */
function travelMinutes(ctx: ModuleContext, from: string, to: string): number {
  return placeOf(ctx, from)?.links?.find((l) => l.to === to)?.minutes ?? placeOf(ctx, to)?.links?.find((l) => l.to === from)?.minutes ?? DEFAULT_TRAVEL_MINUTES
}

/** 從目前的地點可以直接去的地點（雙向的連結） */
function reachable(ctx: ModuleContext): { to: string; minutes: number }[] {
  const here = ctx.state.locationId
  const out = new Map<string, number>()
  for (const l of placeOf(ctx, here)?.links ?? []) out.set(l.to, l.minutes)
  for (const p of [...Object.values(ctx.world.locations), ...Object.values(placesOf(ctx))]) {
    const back = p.links?.find((l) => l.to === here)
    if (back && p.id !== here && !out.has(p.id)) out.set(p.id, back.minutes)
  }
  return [...out].map(([to, minutes]) => ({ to, minutes }))
}

/**
 * 新地點的結構檢查（create_location 與 arrive 共用）。整理好的參數：
 * - 已經有同名（或別名相同）的地點：{ to: 既有的 id, aliases: 要加的新別名 }
 * - 真的是新的：{ name, aliases, description, parentId?, minutes? }
 */
function checkNewPlace(ctx: ModuleContext, raw: Record<string, unknown>): { ok: true; params: Record<string, unknown> } | { ok: false; reason: string } {
  const r = ctx.entities.check('location', raw)
  if (!r.ok) return r
  const { name, aliases, fields, same } = r.draft
  // 名字或別名相同就是同一個地點（sameName: merge）：正文的叫法記成別名
  if (same[0]) return { ok: true, params: { to: same[0].id, aliases: ctx.entities.newAliases('location', same[0].id, [name, ...aliases]) } }
  return { ok: true, params: { name, aliases, description: fields.description ?? '', ...('parentId' in fields ? { parentId: fields.parentId } : {}), ...('minutes' in fields ? { minutes: fields.minutes } : {}) } }
}

/** 照整理好的參數新建地點（id 用事件序號，整個存檔唯一）；回傳新地點的 id */
function createPlace(ctx: ModuleContext, p: Record<string, unknown>): string {
  const aliases = (p.aliases as string[] | undefined) ?? []
  const def: LocationDef = {
    id: `loc_n${ctx.state.nextSeq}`,
    name: String(p.name),
    ...(aliases.length ? { aliases: [...aliases] } : {}),
    description: String(p.description ?? ''),
    ...(p.parentId ? { parentId: String(p.parentId) } : {}),
    // 玩家說的路程：和建立時所在的地點相連（移動時兩個方向都算）
    ...(p.minutes ? { links: [{ to: ctx.state.locationId, minutes: Number(p.minutes) }] } : {}),
  }
  ctx.emit('location_created', { location: def })
  return def.id
}

/** 給既有的地點加上正文用過的叫法 */
function addAliases(ctx: ModuleContext, id: string, aliases: unknown): void {
  for (const alias of ctx.entities.newAliases('location', id, aliases)) ctx.emit('location_alias_added', { id, alias })
}

const clamped = (cmd: Command, params: Record<string, unknown>, reason: string): ValidationResult =>
  JSON.stringify(cmd.params) === JSON.stringify(params) ? { ok: true } : { ok: false, severity: 'clamp', reason, fixed: { ...cmd, params } }

export const spaceModule: GameModule<SpaceState> = {
  id: SPACE_ID,
  name: '空間',
  tier: 'core',
  chapter: '04 章',
  dependencies: ['core.time'],
  initState: () => ({ places: {}, aliases: {} }),
  entities: [locationKind],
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
    /** 敘事生成的地點：{ location }（ADR 0007、0009；location 可以帶 aliases、parentId、links） */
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
    /** 正文對這個地點用了新的叫法：{ id, alias }（ADR 0009） */
    location_alias_added: {
      reduce(state, e) {
        const st = state.modules[SPACE_ID] as SpaceState
        const id = String(e.payload.id)
        const list = st.aliases?.[id] ?? []
        const alias = aliasOf(e.payload)
        if (alias && !list.includes(alias)) st.aliases = { ...(st.aliases ?? {}), [id]: [...list, alias] }
      },
      summary: (e, ctx) => `${nameOf(ctx, String(e.payload.id))}又叫「${aliasOf(e.payload)}」`,
      icon: 'link',
      undo: (ctx, e) => void ctx.emit('location_alias_removed', { id: e.payload.id, alias: aliasOf(e.payload) }),
      canUndo: (ctx, e) => learnedOf(ctx, String(e.payload.id)).includes(aliasOf(e.payload)),
    },
    location_alias_removed(state, e) {
      const st = state.modules[SPACE_ID] as SpaceState
      const id = String(e.payload.id)
      st.aliases = { ...(st.aliases ?? {}), [id]: (st.aliases?.[id] ?? []).filter((a) => a !== aliasOf(e.payload)) }
    },
  },
  commands: [
    {
      type: 'move',
      tier: 1,
      label: '移動',
      description: '移動到另一個地點',
      params: { to: '目的地的 id 或名稱（見「可前往」「所有地點」）' },
      // 移動花的時間由引擎決定；萃取送來時改用 arrive 照正文記錄
      judged: true,
      recordAs: (cmd) => ({ ...cmd, type: 'arrive', params: { to: cmd.params.to } }),
      validate(ctx, cmd) {
        const dest = findLocation(ctx, cmd.params.to)
        if (!dest) return { ok: false, severity: 'reject', reason: `沒有「${echo(cmd.params.to)}」這個地點` }
        // 結構檢查：路程推進之後還在遊戲能記錄的時間之內（新地點的路程不設故事上的上限，ADR 0021）
        const here = ctx.state.locationId
        if (dest.id !== here && !isGameTime(ctx.state.time + travelMinutes(ctx, here, dest.id))) return { ok: false, severity: 'reject', reason: '時間超出遊戲能記錄的範圍' }
        return clamped(cmd, { ...cmd.params, to: dest.id }, '以名稱指定地點')
      },
      resolve(ctx, cmd, out) {
        const to = String(cmd.params.to)
        const from = ctx.state.locationId
        if (to === from) return
        const minutes = travelMinutes(ctx, from, to)
        ctx.emit('time_advanced', { minutes })
        ctx.emit('moved', { from, to })
        out.facts.push(`主角從${nameOf(ctx, from)}來到${nameOf(ctx, to)}（約 ${minutes} 分鐘）`)
      },
    },
    {
      // L3 新實體（01 章 §3.3、ADR 0011）：玩家要去世界裡沒有、但合理存在的地方時，意圖解析照玩家的描述建立，再 move 過去。
      // 合不合理由意圖解析在寫正文之前判斷；世界觀的限制寫成這個指令的合理性規則（ValidationRule.plausibility）。
      // 萃取照正文記錄地點用 arrive（萃取的清單不列這個指令）
      type: 'create_location',
      tier: 3,
      label: '新地點',
      description: '玩家要去「所有地點」裡沒有、但在這個世界合理存在的地方：照玩家的描述建立，接著用 move 前往',
      params: {
        name: '地點名稱（照玩家的說法，簡短、具體到能分辨，例「公司樓下的便利店」）',
        description: '一句簡短的描述',
        aliases: '其他叫法（清單，可省略）',
        minutes: PLACE_MINUTES_HINT,
      },
      unlisted: ['extraction'],
      validate(ctx, cmd) {
        const r = checkNewPlace(ctx, cmd.params)
        if (!r.ok) return { ok: false, severity: 'reject', reason: r.reason }
        return clamped(cmd, r.params, '整理地點')
      },
      resolve(ctx, cmd, out) {
        const p = cmd.params
        // 已經有這個地點：只記下新的叫法
        if (p.to) return addAliases(ctx, String(p.to), p.aliases)
        createPlace(ctx, p)
        // 寫正文之前建立的：讓正文知道這個地點存在（和事件的摘要同一句，撤銷時一起從紀要移除）
        if (cmd.source !== 'extraction') out.facts.push(`新地點：${String(p.name)}`)
      },
    },
    {
      // 萃取的時空同步（ADR 0007）：正文結束時主角在哪裡。不檢查到不到得了；地點不存在就照正文新建。
      // 已經有的地點，正文的新叫法記成別名（ADR 0009）
      type: 'arrive',
      tier: 3,
      label: '地點',
      description: '正文結束時主角所在的地點（照正文記錄）',
      params: { to: '地點 id 或名稱', description: '新地點的一句描述', aliases: '其他叫法（清單）' },
      sources: ['extraction'],
      unlisted: true,
      // 照正文同步：場景模式的指令清單不限制它（P-1、ADR 0014）
      sync: true,
      validate(ctx, cmd) {
        const to = str(cmd.params.to)
        if (!to) return { ok: false, severity: 'reject', reason: '沒有寫地點' }
        const dest = findLocation(ctx, to)
        if (dest) return clamped(cmd, { to: dest.id, aliases: ctx.entities.newAliases('location', dest.id, cmd.params.aliases) }, '整理地點')
        // 名單上沒有、寫法像 id（loc_n99）：是寫錯的 id，不是新地點的名稱（BND-5）。時空一段的地點由記帳先擋下、只警告；
        // 這裡擋從指令送來的（萃取的 move / arrive）。不回顯原文（INV-21：不出現程式用的英文）
        if (looksLikeId(to)) return { ok: false, severity: 'reject', reason: '名單上沒有這個地點' }
        // 照正文新建：結構檢查（名稱、描述、別名）；別名和既有的地點相同就是那個地點
        const r = checkNewPlace(ctx, { name: to, description: cmd.params.description, aliases: cmd.params.aliases })
        if (!r.ok) return { ok: false, severity: 'reject', reason: r.reason }
        const { minutes: _m, parentId: _p, ...params } = r.params
        return clamped(cmd, params, '整理地點')
      },
      resolve(ctx, cmd) {
        const p = cmd.params
        let to: string
        if (p.to) {
          to = String(p.to)
          addAliases(ctx, to, p.aliases)
        }
        // 照正文新建的地點和萃取當時所在的地點相連（04 章 §6.4 的連接邊；P-8），路程用預設值
        else to = createPlace(ctx, { ...p, minutes: DEFAULT_TRAVEL_MINUTES })
        const from = ctx.state.locationId
        if (to !== from) ctx.emit('moved', { from, to })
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
        // 場景模式不開放移動時不列（P-10 g）
        if (ctx.scene.commandBlocked('move', 'intent')) return null
        return reachable(ctx).map((l) => `- ${l.to}（${nameOf(ctx, l.to)}，約 ${l.minutes} 分鐘）`).join('\n') || '（附近沒有登記的出口）'
      },
    },
    {
      // 萃取的已知地點名單在「時空」一段（含別名，ADR 0009），這裡只給意圖解析
      id: 'space.places',
      title: '所有地點',
      tasks: ['intent'],
      placement: 'state',
      order: 11,
      render(ctx) {
        // 移動與新地點都不能用時（場景模式的限制）不列（P-10 g）
        if (ctx.scene.commandBlocked('move', 'intent') && ctx.scene.commandBlocked('create_location', 'intent')) return null
        return ctx.entities
          .list('location')
          .map((l) => `${l.id}=${l.name}${l.aliases.length ? `（又叫${l.aliases.join('、')}）` : ''}`)
          .join('、')
      },
    },
  ],
  queries: {
    /** 依 id、名稱或別名找地點（世界包與敘事生成的）；回傳的定義含正文用過的別名（複本） */
    find: (ctx, ref) => {
      const def = findLocation(ctx, ref)
      return def ? withAliases(ctx, def) : undefined
    },
    /** 敘事生成的地點（複本，含正文用過的別名） */
    places: (ctx) => Object.values(placesOf(ctx)).map((l) => withAliases(ctx, l)),
  },
  // kernel 與管線要用的地點定義（ADR 0017）：只認 id；含正文用過的別名（複本）
  services: {
    locationDef(ctx, id) {
      const def = placeOf(ctx, id)
      return def ? withAliases(ctx, def) : undefined
    },
  },
}
