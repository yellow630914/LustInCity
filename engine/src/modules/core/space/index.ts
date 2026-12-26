// core.space：地點與移動（04 章）。
//
// - 地點是 L3 實體（種類 location，ADR 0009）：世界包的地點（world.locations）與敘事生成的地點（存在這個模組的狀態）。
//   名字或別名相同就是同一個地點（sameName: merge）；比對前先正規化（簡繁、全形、空白）。
//   正文用過的其他叫法記成別名（location_alias_added），之後用名字或別名都找得到。
// - 寫正文之前（意圖解析、介面）：move 是判定類的行動，移動花的時間由引擎決定（01 章 §4.2）：沿連結走最短路徑，
//   各段相加（route.ts；ADR 0038 §1）。moved 記下各段（legs）與同行的人（with）；萃取的到達與撤銷沒有路程（INV-53）。
//   玩家要去世界裡沒有的地方：合不合理由意圖解析在寫正文之前判斷（ADR 0011），合理的用 create_location
//   照玩家的描述建立，再 move 過去。
// - 寫正文之後（萃取）：正文寫出來就是結果（ADR 0007）。「時空」一段照正文記錄成 arrive：不檢查到不到得了，
//   地點不存在就照正文新建（上層照時空段寫的 parentId；沒有寫時掛在當時所在的地點底下，當時在城市層級（沒有上層）的地點時是獨立的地點。
//   有上層時和上層相連、路程 1 分鐘，獨立的地點和當時所在的地點相連、路程用預設值；04 章 §6.4、ADR 0038「實作」第 11 點）；
//   時間另外由 advance_time 記錄（不加移動時間）。
//   萃取送來 move 時也改用 arrive 記錄。名單上沒有、寫法像 id 的（loc_n99）是寫錯的 id，不新建（BND-5）。
// - 層級（places.ts；ADR 0038 §2）：parentId 表示在哪裡面（大樓 → 區 → 樓層 → 單位），查詢 ancestors、within、children。
//   level（樓層）只來自世界包，create_location 不收（敘事不能建立樓層，INV-55）。
// - 標籤（tags.ts；ADR 0038 §3–4）：只是描述（INV-56）。世界包的＋遊戲中加的（tag_location、create_location / arrive 的 tags）
//   ＋功能衍生的（貢獻點 placeFeatures 經世界包的 featureTags 對照）。
// - 地圖（map.ts；ADR 0038 §7）：services.mapNodes，註記由貢獻點 placeNote 收集。
// - 世界觀與題材的空間規則（門禁、時段、偶遇）寫成自己的模組：寫正文之前的檢查用合理性規則（plausibility）疊在 move 上，
//   用這裡的查詢（route、ancestors、within）；偶遇與護送訂閱有 legs 的 moved。
//
// 收集的貢獻點（名稱只出現在這個模組；dev/architecture.md §24）：placeNote（地圖的註記）、placeFeatures（地點開了的功能 id）。

import type { Command, EntityKind, EntityRef, GameModule, LocationDef, ModuleContext, ValidationResult } from '../../../kernel'
import { echo, GAME_TIME_MAX, isGameTime, looksLikeId, spaceAfter } from '../../../kernel'
import { mapNodes } from './map'
import { aliasesOf, allPlaces, ancestors, children, learnedOf, nameOf, placeOf, placesOf, SPACE_ID, type SpaceState, within } from './places'
import { DEFAULT_TRAVEL_MINUTES, directRoute, NESTED_TRAVEL_MINUTES, route, type Route, viasOf } from './route'
import { addedTags, cleanTags, featureDataProblems, storedTags, tagsOf } from './tags'

export { SPACE_ID, ancestors, children, within, type SpaceState } from './places'
export { DEFAULT_TRAVEL_MINUTES, NESTED_TRAVEL_MINUTES, route, routesFrom, viasOf, type Route, type RouteLeg } from './route'
export { cleanTags, FEATURE_POINT, featureTagsOf, TAG_MAX_CHARS, TAGS_MAX, tagsOf } from './tags'
export { mapNodes, NOTE_POINT } from './map'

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

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const clip = (t: string, n: number) => ([...t].length > n ? `${[...t].slice(0, n).join('')}…` : t)
const aliasOf = (p: Record<string, unknown>) => String(p.alias ?? '').trim()
const locationOf = (p: Record<string, unknown>) => p.location as LocationDef
const tagListOf = (p: Record<string, unknown>) => (Array.isArray(p.tags) ? p.tags.map(String) : [])

/** 參數說明：標籤（create_location、arrive、tag_location） */
const TAGS_HINT = '這是什麼樣的地方（清單，例：商店、餐廳、診所；只影響描述與顯示）'

/** 地點的定義加上正文用過的別名與合併後的標籤（複本；沒有別名、沒有標籤時不寫那個欄位） */
function withExtras(ctx: ModuleContext, def: LocationDef): LocationDef {
  const { tags: _t, ...rest } = structuredClone(def)
  const aliases = aliasesOf(ctx, def.id)
  const tags = tagsOf(ctx, def.id)
  return { ...rest, ...(aliases.length ? { aliases } : {}), ...(tags.length ? { tags } : {}) }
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

/** 判定的移動走的路：兩地都認得時是最短路徑；目前的地點不認得（例：舊存檔）時一段預設分鐘 */
const travelRoute = (ctx: ModuleContext, from: string, to: string): Route => route(ctx, from, to) ?? directRoute(from, to)

/** 從目前的地點可以直接去的地點（雙向的連結；意圖解析的「可前往」） */
function reachable(ctx: ModuleContext): { to: string; minutes: number; via?: string }[] {
  const here = ctx.state.locationId
  const out = new Map<string, { minutes: number; via?: string }>()
  const add = (to: string, minutes: number, via: string | undefined) => {
    if (to !== here && !out.has(to)) out.set(to, { minutes, ...(via ? { via } : {}) })
  }
  for (const l of placeOf(ctx, here)?.links ?? []) add(l.to, l.minutes, l.via)
  for (const p of allPlaces(ctx)) {
    const back = p.links?.find((l) => l.to === here)
    if (back) add(p.id, back.minutes, back.via)
  }
  return [...out].map(([to, l]) => ({ to, ...l }))
}

/** 人物的名稱（給事實；同名的加上分辨）：問 core.people，沒有時用名單上的名字 */
const personName = (ctx: ModuleContext, id: string) => ctx.query<string>('core.people.label', id) ?? ctx.entities.find('npc', id)[0]?.name ?? id

/**
 * 同行的人（move.params.with，ADR 0038 §8）：人物 id 或名字（清單，或用頓號分開的字串）→ 人物 id。
 * 不認得的去掉（dropped 計數）、去重；主角不算同行的人
 */
function companions(ctx: ModuleContext, raw: unknown): { ids: string[]; dropped: number } {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[、,，;；/]/) : []
  const ids: string[] = []
  let dropped = 0
  for (const x of list) {
    const ref = str(x)
    if (!ref) continue
    if (ref === ctx.state.protagonist.id || ctx.query<boolean>('core.people.isProtagonist', ref)) continue
    const id = ctx.entities.find('npc', ref)[0]?.id
    if (!id) dropped++
    else if (!ids.includes(id)) ids.push(id)
  }
  return { ids, dropped }
}

/** 判定的移動的事實：「主角（和同行的人）從A來到B（經交通方式，約 N 分鐘）」；沒有交通方式、沒有同行者時和以前一樣 */
function moveFact(ctx: ModuleContext, from: string, to: string, r: Route, company: readonly string[]): string {
  const vias = viasOf(r)
  const who = company.length ? `主角和${company.map((id) => personName(ctx, id)).join('、')}` : '主角'
  // 名稱以英數字結尾時（「…23F」）和「來到」之間空一格（M4 白箱）
  return `${who}從${spaceAfter(nameOf(ctx, from))}來到${nameOf(ctx, to)}（${vias.length ? `經${vias.join('、')}，` : ''}約 ${r.minutes} 分鐘）`
}

/**
 * 新地點的結構檢查（create_location 與 arrive 共用）。整理好的參數：
 * - 已經有同名（或別名相同）的地點：{ to: 既有的 id, aliases: 要加的新別名, tags?: 要加的新標籤 }
 * - 真的是新的：{ name, aliases, description, parentId?, minutes?, tags? }
 * 不收 level（樓層只來自世界包，INV-55）：參數裡有也忽略
 */
function checkNewPlace(ctx: ModuleContext, raw: Record<string, unknown>): { ok: true; params: Record<string, unknown> } | { ok: false; reason: string } {
  const r = ctx.entities.check('location', raw)
  if (!r.ok) return r
  const { name, aliases, fields, same } = r.draft
  // 名字或別名相同就是同一個地點（sameName: merge）：正文的叫法記成別名，標籤加給那個地點
  if (same[0]) {
    const tags = cleanTags(raw.tags, storedTags(ctx, same[0].id)).tags
    return { ok: true, params: { to: same[0].id, aliases: ctx.entities.newAliases('location', same[0].id, [name, ...aliases]), ...(tags.length ? { tags } : {}) } }
  }
  const tags = cleanTags(raw.tags, []).tags
  return {
    ok: true,
    params: {
      name,
      aliases,
      description: fields.description ?? '',
      ...('parentId' in fields ? { parentId: fields.parentId } : {}),
      ...('minutes' in fields ? { minutes: fields.minutes } : {}),
      ...(tags.length ? { tags } : {}),
    },
  }
}

/** 給地點加上遊戲中的標籤（只發新加的；沒有新的不發） */
function addTags(ctx: ModuleContext, id: string, raw: unknown): void {
  const tags = cleanTags(raw, storedTags(ctx, id)).tags
  if (tags.length) ctx.emit('location_tagged', { id, tags })
}

/**
 * 照整理好的參數新建地點（id 用事件序號，整個存檔唯一）；回傳新地點的 id。
 * 連接邊：link 有給時照它（萃取的到達），否則 p.minutes 有值時和建立時所在的地點相連（玩家說的路程；移動時兩個方向都算）
 */
function createPlace(ctx: ModuleContext, p: Record<string, unknown>, link?: { to: string; minutes: number }): string {
  const aliases = (p.aliases as string[] | undefined) ?? []
  const def: LocationDef = {
    id: `loc_n${ctx.state.nextSeq}`,
    name: String(p.name),
    ...(aliases.length ? { aliases: [...aliases] } : {}),
    description: String(p.description ?? ''),
    ...(p.parentId ? { parentId: String(p.parentId) } : {}),
    ...(link ? { links: [link] } : p.minutes ? { links: [{ to: ctx.state.locationId, minutes: Number(p.minutes) }] } : {}),
  }
  ctx.emit('location_created', { location: def })
  // 標籤存在模組狀態（遊戲中加的，可以撤銷），不寫進地點的定義
  addTags(ctx, def.id, p.tags)
  return def.id
}

/** 給既有的地點加上正文用過的叫法 */
function addAliases(ctx: ModuleContext, id: string, aliases: unknown): void {
  for (const alias of ctx.entities.newAliases('location', id, aliases)) ctx.emit('location_alias_added', { id, alias })
}

/**
 * 照正文新建的地點沒有寫上層時的預設上層（M4-WB-01 方向 A；使用者 2026-12-18「先這樣試試看」）：萃取當時所在的地點——
 * 在 23F 建的儲藏室掛 23F、在 KTV 裡建的包廂掛 KTV，承接那裡的門禁與時段（04 §6.4）。當時所在的地點自己沒有上層
 * （城市層級的地方，例：老小區）時不預設（獨立的地點）：那裡沒有門禁與時段要承接，正文多半是去了城裡別處
 */
function defaultParent(ctx: ModuleContext): string | undefined {
  const here = ctx.state.locationId
  return ancestors(ctx, here).length ? here : undefined
}

const clamped = (cmd: Command, params: Record<string, unknown>, reason: string): ValidationResult =>
  JSON.stringify(cmd.params) === JSON.stringify(params) ? { ok: true } : { ok: false, severity: 'clamp', reason, fixed: { ...cmd, params } }

export const spaceModule: GameModule<SpaceState> = {
  id: SPACE_ID,
  name: '空間',
  tier: 'core',
  chapter: '04 章',
  dependencies: ['core.time'],
  initState: () => ({ places: {}, aliases: {}, tags: {} }),
  checkData: (world) => featureDataProblems(world),
  entities: [locationKind],
  events: {
    /**
     * 移動：{ from, to, minutes?, legs?, with? }。legs（路上的各段，完整的複本；重播不重算）與 minutes 只有判定的移動（move：介面與意圖解析）；
     * 萃取的到達（arrive）與撤銷的反向移動沒有（INV-53）——偶遇、護送只看有 legs 的。with：同行的人（人物 id）
     */
    moved: {
      reduce(state, e) {
        state.locationId = String(e.payload.to)
      },
      summary: (e, ctx) => `來到${nameOf(ctx, String(e.payload.to))}`,
      icon: 'pin',
      // AI 誤判的移動可以撤銷（回到原地；時間不倒回；沒有路程）
      undo: (ctx, e) => void ctx.emit('moved', { from: e.payload.to, to: e.payload.from }),
      canUndo: (ctx, e) => ctx.state.locationId === e.payload.to && !!placeOf(ctx, String(e.payload.from)),
    },
    /** 敘事生成的地點：{ location }（ADR 0007、0009；location 可以帶 aliases、parentId、links；沒有 level） */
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
      const id = String(e.payload.id)
      const { [id]: _gone, ...rest } = st.places
      st.places = rest
      // 地點不在了，遊戲中加給它的標籤一起拿掉
      if (st.tags?.[id]) {
        const { [id]: _t, ...tags } = st.tags
        st.tags = tags
      }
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
      summary: (e, ctx) => `${spaceAfter(nameOf(ctx, String(e.payload.id)))}又叫「${aliasOf(e.payload)}」`,
      icon: 'link',
      undo: (ctx, e) => void ctx.emit('location_alias_removed', { id: e.payload.id, alias: aliasOf(e.payload) }),
      canUndo: (ctx, e) => learnedOf(ctx, String(e.payload.id)).includes(aliasOf(e.payload)),
    },
    location_alias_removed(state, e) {
      const st = state.modules[SPACE_ID] as SpaceState
      const id = String(e.payload.id)
      st.aliases = { ...(st.aliases ?? {}), [id]: (st.aliases?.[id] ?? []).filter((a) => a !== aliasOf(e.payload)) }
    },
    /** 遊戲中加的標籤：{ id, tags }（只放新加的；ADR 0038 §3）。可以撤銷（世界包的標籤拿不掉） */
    location_tagged: {
      reduce(state, e) {
        const st = state.modules[SPACE_ID] as SpaceState
        const id = String(e.payload.id)
        const list = st.tags?.[id] ?? []
        const add = tagListOf(e.payload).filter((t) => !list.includes(t))
        if (add.length) st.tags = { ...(st.tags ?? {}), [id]: [...list, ...add] }
      },
      summary: (e, ctx) => `${nameOf(ctx, String(e.payload.id))}：標上${tagListOf(e.payload).join('、')}`,
      icon: 'bookmark',
      undo: (ctx, e) => void ctx.emit('location_untagged', { id: e.payload.id, tags: tagListOf(e.payload) }),
      canUndo: (ctx, e) => {
        const now = addedTags(ctx, String(e.payload.id))
        return tagListOf(e.payload).every((t) => now.includes(t))
      },
    },
    location_untagged(state, e) {
      const st = state.modules[SPACE_ID] as SpaceState
      const id = String(e.payload.id)
      const drop = tagListOf(e.payload)
      st.tags = { ...(st.tags ?? {}), [id]: (st.tags?.[id] ?? []).filter((t) => !drop.includes(t)) }
    },
  },
  commands: [
    {
      type: 'move',
      tier: 1,
      label: '移動',
      description: '移動到另一個地點',
      params: { to: '目的地的 id 或名稱（見「可前往」「所有地點」）', with: '一起去的人（人物 id 或名字，清單；只寫真的同行的人）' },
      // 移動花的時間由引擎決定；萃取送來時改用 arrive 照正文記錄
      judged: true,
      recordAs: (cmd) => ({ ...cmd, type: 'arrive', params: { to: cmd.params.to } }),
      validate(ctx, cmd) {
        const dest = findLocation(ctx, cmd.params.to)
        if (!dest) return { ok: false, severity: 'reject', reason: `沒有「${echo(cmd.params.to)}」這個地點` }
        // 結構檢查：路程推進之後還在遊戲能記錄的時間之內（新地點的路程不設故事上的上限，ADR 0021）
        const here = ctx.state.locationId
        if (dest.id !== here && !isGameTime(ctx.state.time + travelRoute(ctx, here, dest.id).minutes)) return { ok: false, severity: 'reject', reason: '時間超出遊戲能記錄的範圍' }
        // 同行的人：名字換成 id；不認得的去掉（不拒絕移動）、去重（ADR 0038 §8）
        const { with: _w, ...rest } = cmd.params
        const company = cmd.params.with === undefined ? { ids: [], dropped: 0 } : companions(ctx, cmd.params.with)
        const params = { ...rest, to: dest.id, ...(company.ids.length ? { with: company.ids } : {}) }
        return clamped(cmd, params, company.dropped ? '不認得的同行者不算' : '以名稱指定地點')
      },
      resolve(ctx, cmd, out) {
        const to = String(cmd.params.to)
        const from = ctx.state.locationId
        if (to === from) return
        const r = travelRoute(ctx, from, to)
        const company = Array.isArray(cmd.params.with) ? cmd.params.with.map(String) : []
        ctx.emit('time_advanced', { minutes: r.minutes })
        // legs 是完整的複本（重播不重算）；NPC 的位置不因同行而改變（仍由紀要的人物標籤推得）
        ctx.emit('moved', { from, to, minutes: r.minutes, legs: structuredClone(r.legs), ...(company.length ? { with: company } : {}) })
        out.facts.push(moveFact(ctx, from, to, r, company))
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
        parentId: '在哪個地點裡面（例：某一層樓、某棟建築；目前所在的地點裡的房間、店面、角落寫目前地點的 id；省略：獨立的地點）',
        tags: TAGS_HINT,
      },
      unlisted: ['extraction'],
      validate(ctx, cmd) {
        const r = checkNewPlace(ctx, cmd.params)
        if (!r.ok) return { ok: false, severity: 'reject', reason: r.reason }
        return clamped(cmd, r.params, '整理地點')
      },
      resolve(ctx, cmd, out) {
        const p = cmd.params
        // 已經有這個地點：只記下新的叫法與標籤
        if (p.to) {
          addAliases(ctx, String(p.to), p.aliases)
          addTags(ctx, String(p.to), p.tags)
          return
        }
        // 記帳時照作息建的（ADR 0078）沒有路程：在哪個地點裡面就和它相連，和 arrive 一樣
        createPlace(ctx, p, cmd.source === 'extraction' && p.parentId && !p.minutes ? { to: String(p.parentId), minutes: NESTED_TRAVEL_MINUTES } : undefined)
        // 寫正文之前建立的：讓正文知道這個地點存在（和事件的摘要同一句，撤銷時一起從紀要移除）
        if (cmd.source !== 'extraction') out.facts.push(`新地點：${String(p.name)}`)
      },
    },
    {
      // 萃取的時空同步（ADR 0007）：正文結束時主角在哪裡。不檢查到不到得了；地點不存在就照正文新建。
      // 已經有的地點，正文的新叫法記成別名（ADR 0009）；tags 是這個地點的標籤（ADR 0038 §3）。
      // parentId：新地點在哪個地點裡面（萃取的時空段寫的；04 §3.2、§6.4：掛在哪一層就承接那一層的門禁、時段）。
      // 不認得的上層去掉（和 create_location 一樣）；沒有寫（或被去掉）時掛在萃取當時所在的地點底下（defaultParent；M4-WB-01）
      type: 'arrive',
      tier: 3,
      label: '地點',
      description: '正文結束時主角所在的地點（照正文記錄）',
      params: { to: '地點 id 或名稱', description: '新地點的一句描述', aliases: '其他叫法（清單）', tags: TAGS_HINT, parentId: '新地點在哪個地點裡面（地點 id；省略：主角當時所在的地點）' },
      sources: ['extraction'],
      unlisted: true,
      // 照正文同步：場景模式的指令清單不限制它（P-1、ADR 0014）
      sync: true,
      validate(ctx, cmd) {
        const to = str(cmd.params.to)
        if (!to) return { ok: false, severity: 'reject', reason: '沒有寫地點' }
        const dest = findLocation(ctx, to)
        if (dest) {
          const tags = cleanTags(cmd.params.tags, storedTags(ctx, dest.id)).tags
          return clamped(cmd, { to: dest.id, aliases: ctx.entities.newAliases('location', dest.id, cmd.params.aliases), ...(tags.length ? { tags } : {}) }, '整理地點')
        }
        // 名單上沒有、寫法像 id（loc_n99）：是寫錯的 id，不是新地點的名稱（BND-5）。時空一段的地點由記帳先擋下、只警告；
        // 這裡擋從指令送來的（萃取的 move / arrive）。不回顯原文（INV-21：不出現程式用的英文）
        if (looksLikeId(to)) return { ok: false, severity: 'reject', reason: '名單上沒有這個地點' }
        // 照正文新建：結構檢查（名稱、描述、別名、標籤、上層）；別名和既有的地點相同就是那個地點。
        // 路程不收（resolve 決定）；上層保留（M4-WB-01：丟掉時新地點變成「區域外、只和那一層相連」，從它出發都要再進入那一層的門禁），
        // 沒有寫時用預設的上層（萃取當時所在的地點）
        const r = checkNewPlace(ctx, { name: to, description: cmd.params.description, aliases: cmd.params.aliases, tags: cmd.params.tags, parentId: cmd.params.parentId })
        if (!r.ok) return { ok: false, severity: 'reject', reason: r.reason }
        const { minutes: _m, ...params } = r.params
        if (!params.to && !params.parentId) {
          const parent = defaultParent(ctx)
          if (parent) params.parentId = parent
        }
        return clamped(cmd, params, '整理地點')
      },
      resolve(ctx, cmd) {
        const p = cmd.params
        let to: string
        if (p.to) {
          to = String(p.to)
          addAliases(ctx, to, p.aliases)
          addTags(ctx, to, p.tags)
        }
        // 照正文新建（04 章 §6.4 的連接邊；P-8）：有上層時和上層相連、路程 1 分鐘（和世界包裡單位與樓層的連結一樣；
        // 上層不是當時所在的地點時也不會只能經過別一區走出來）；獨立的地點和萃取當時所在的地點相連，路程用預設值。上層 validate 整理過
        else to = createPlace(ctx, p, p.parentId ? { to: String(p.parentId), minutes: NESTED_TRAVEL_MINUTES } : { to: ctx.state.locationId, minutes: DEFAULT_TRAVEL_MINUTES })
        const from = ctx.state.locationId
        if (to !== from) ctx.emit('moved', { from, to })
      },
    },
    {
      // 地點標籤（ADR 0038 §3）：只是描述，規則與判定不讀（INV-56）。結構檢查：地點存在、標籤 1–12 字、每個地點最多 20 個、去重
      type: 'tag_location',
      tier: 2,
      label: '地點標籤',
      description: '地點是什麼樣的地方（只影響描述與顯示）',
      params: { location: '地點 id 或名稱（省略：目前地點）', tags: '標籤（清單），例：商店、餐廳、診所' },
      validate(ctx, cmd) {
        const ref = str(cmd.params.location)
        const place = ref ? findLocation(ctx, ref) : placeOf(ctx, ctx.state.locationId)
        if (!place) return { ok: false, severity: 'reject', reason: ref ? `沒有「${echo(ref)}」這個地點` : '不知道是哪個地點' }
        const c = cleanTags(cmd.params.tags, storedTags(ctx, place.id))
        if (!c.tags.length) return { ok: false, severity: 'reject', reason: c.duplicates ? '已經有這些標籤' : c.overflow ? '這個地點的標籤已經夠多了' : '沒有寫標籤' }
        return clamped(cmd, { location: place.id, tags: c.tags }, '整理標籤')
      },
      resolve(ctx, cmd) {
        addTags(ctx, String(cmd.params.location), cmd.params.tags)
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
        return reachable(ctx).map((l) => `- ${l.to}（${nameOf(ctx, l.to)}，${l.via ? `${l.via}，` : ''}約 ${l.minutes} 分鐘）`).join('\n') || '（附近沒有登記的出口）'
      },
    },
    {
      // 萃取的已知地點名單在「時空」一段（含別名，ADR 0009），這裡只給意圖解析。標籤加在最後（〔…〕；ADR 0038 §3）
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
          .map((l) => {
            const tags = tagsOf(ctx, l.id)
            return `${l.id}=${l.name}${l.aliases.length ? `（又叫${l.aliases.join('、')}）` : ''}${tags.length ? `〔${tags.join('、')}〕` : ''}`
          })
          .join('、')
      },
    },
  ],
  queries: {
    /** 依 id、名稱或別名找地點（世界包與敘事生成的）；回傳的定義含正文用過的別名與合併後的標籤（複本） */
    find: (ctx, ref) => {
      const def = findLocation(ctx, ref)
      return def ? withExtras(ctx, def) : undefined
    },
    /** 敘事生成的地點（複本，含正文用過的別名與合併後的標籤） */
    places: (ctx) => Object.values(placesOf(ctx)).map((l) => withExtras(ctx, l)),
    /** 所有地點（世界包的資料順序、敘事的建立順序；複本，含別名與合併後的標籤） */
    all: (ctx) => allPlaces(ctx).map((l) => withExtras(ctx, l)),
    /** (from, to) → Route | null：最短路徑（ADR 0038 §1）。同一個地點或不認得 → null；沒有路 → 一段預設分鐘 */
    route: (ctx, from, to) => route(ctx, String(from), String(to)),
    /** 上層 id，近的在前（不含自己）；不認得 → [] */
    ancestors: (ctx, id) => ancestors(ctx, String(id)),
    /** id 是 area 本身或在 area 裡面 */
    within: (ctx, id, area) => within(ctx, String(id), String(area)),
    /** 直接的下層 id（世界包的依資料順序、敘事的依建立順序） */
    children: (ctx, id) => children(ctx, String(id)),
    /** 合併後的標籤：世界包的＋遊戲中加的＋功能衍生的（只是描述，規則不讀，INV-56） */
    tags: (ctx, id) => tagsOf(ctx, String(id)),
  },
  // kernel 與管線要用的能力（ADR 0017）
  services: {
    // 地點定義：只認 id；含正文用過的別名與合併後的標籤（複本）
    locationDef(ctx, id) {
      const def = placeOf(ctx, id)
      return def ? withExtras(ctx, def) : undefined
    },
    mapNodes: (ctx) => mapNodes(ctx),
  },
}
