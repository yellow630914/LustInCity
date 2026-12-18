// access：門禁（04 章 §4.1–4.3、§6.4；05 章 §2；ADR 0039 §2–4）。題材模組：等級、區域、卡名都在世界包資料，模組的預設資料是空的（沒有資料時什麼都不擋）。
//
// - 等級是區域的種類（world.modules.access.levels）；地點的等級由資料的 places 指定，沒有時沿 core.space 的層級找最近的上層（INV-55：
//   敘事新建的地點掛在哪一層就要那一層的門禁；敘事不能建立樓層，所以不能繞過有門禁的區域）。不讀地點標籤（INV-56）。
// - 門禁卡是物品（inventory 的目錄組件 components.access = { grants }）：主角拿得到（隨身或所在地點的容器）就算有。
//   這個模組不建立、不發放卡（INV-50：access 不是安全組件，create_item 建不出來；卡只來自資料或之後的引擎模組）。
// - 規則 access.move（合理性）：沿路程（core.space.route）一段一段走，「從等級不同的地方進到有等級的地方」要過門禁：
//   主角有授權的卡，或同行的人裡有持有者（有 relations 時好感夠才肯帶）。只擋玩家的行動（介面、意圖解析）：萃取記錄的到達、系統、導演與後續指令不擋（INV-54，同 hours.move）。
// - 護送：訂閱有 legs 的 moved（INV-53），主角沒有卡、由同行的持有者帶進去的每一段發 escorted（引擎判定，之後的訪客紀錄訂閱它）。
// - 持有者：資料的 holders ∪ 遊戲中記下的（note_access，L2，可撤銷）。
// - 貢獻 placeNote（core.space 收集）：區域的入口標「門禁：〈等級〉」，主角沒有能進的卡時加「（沒有卡）」。
// - 這個模組不 import 別的模組：用 core.space 的 route / ancestors、core.people 的 label、inventory 與 relations 的查詢（有才用）。

import type { Command, GameModule, ModuleContext, PanelRow, ValidationResult } from '../../../kernel'
import { echo, looksLikeId, sameName, spaceAfter } from '../../../kernel'
import { accessDataProblems, dataOf, grantsOf } from './data'
import { ACCESS_ID, PLACE_NOTE_POINT, type AccessLevel, type AccessState, type Credential } from './types'

export { ACCESS_ID }
export type { AccessComponent, AccessData, AccessLevel, AccessState, Credential } from './types'

const slice = (state: { modules: Record<string, unknown> }) => state.modules[ACCESS_ID] as AccessState
const knownOf = (ctx: ModuleContext): Record<string, string[]> => ctx.slice<AccessState>(ACCESS_ID)?.known ?? {}

const levelsOf = (ctx: ModuleContext) => dataOf(ctx.world).levels
const levelById = (ctx: ModuleContext, id: string | null | undefined): AccessLevel | undefined => (id ? levelsOf(ctx).find((l) => l.id === id) : undefined)
const nameOfPerson = (ctx: ModuleContext, id: string) => ctx.query<string>('core.people.label', id) ?? ctx.entities.find('npc', id)[0]?.name ?? id

/** 等級的順序（卡包、提示的排序）：資料已經依 order 排好，位置就是順序 */
const rank = (ctx: ModuleContext, id: string) => levelsOf(ctx).findIndex((l) => l.id === id)

/** 等級 id 或名稱 → 等級 */
function findLevel(ctx: ModuleContext, ref: unknown): AccessLevel | undefined {
  const s = typeof ref === 'string' ? ref.trim() : ''
  if (!s) return undefined
  const levels = levelsOf(ctx)
  return levels.find((l) => l.id === s) ?? levels.find((l) => sameName(l.name, s))
}

// ---- 等級與憑證 ----

/** 地點的等級 id：資料的 places，沒有時沿上層找第一個有的；都沒有 → null */
function levelOf(ctx: ModuleContext, place: string): string | null {
  const { places } = dataOf(ctx.world)
  if (places[place]) return places[place]!
  for (const a of ctx.query<string[]>('core.space.ancestors', place) ?? []) if (places[a]) return places[a]!
  return null
}

/** 主角拿得到的卡的授權（一般：inventory.accessible；atPlace：把「在那個地點的容器」也算進去，護送記錄用——移動之後原地的容器已經拿不到了） */
function credentials(ctx: ModuleContext, atPlace?: string): Credential[] {
  if (!ctx.has('inventory')) return []
  const items = ctx.query<{ id: string; name: string; container?: string }[]>('inventory.items') ?? []
  const boxes = atPlace ? (ctx.query<{ id: string; location?: string }[]>('inventory.containers') ?? []) : []
  const out: Credential[] = []
  for (const it of items) {
    const reach = ctx.query<boolean>('inventory.accessible', it.id) || (!!atPlace && boxes.some((b) => b.id === it.container && b.location === atPlace))
    if (!reach) continue
    const grants = grantsOf((ctx.query<Record<string, unknown> | null>('inventory.components', it.id) ?? {}).access)
    if (grants) out.push({ item: it.id, name: it.name, grants })
  }
  return out
}

/** 持有者（人物 id）：資料的 holders ∪ 遊戲中記下的 */
function holdersOf(ctx: ModuleContext, level: string): string[] {
  const ids = new Set<string>()
  for (const [npc, list] of Object.entries(dataOf(ctx.world).holders)) if (list.includes(level)) ids.add(npc)
  for (const [npc, list] of Object.entries(knownOf(ctx))) if (list.includes(level)) ids.add(npc)
  return [...ids]
}

/** 對方肯不肯帶主角：有 relations 時好感 ≥ 門檻，沒有時一律肯 */
function willing(ctx: ModuleContext, npc: string): boolean {
  if (!ctx.has('relations')) return true
  const r = ctx.query<{ affinity?: number }>('relations.get', npc)
  return (r?.affinity ?? 0) >= dataOf(ctx.world).minAffinity
}

/** 路程裡要過的門禁：每一段「進到有等級、而且和上一個地點不同等級」的地方 */
function gates(ctx: ModuleContext, from: string, legs: readonly { to: string }[]): { place: string; level: AccessLevel }[] {
  const out: { place: string; level: AccessLevel }[] = []
  let prev = from
  for (const leg of legs) {
    const l = levelById(ctx, levelOf(ctx, leg.to))
    if (l && l.id !== levelOf(ctx, prev)) out.push({ place: leg.to, level: l })
    prev = leg.to
  }
  return out
}

interface Leg {
  to: string
}
const legsOf = (ctx: ModuleContext, from: string, to: string): Leg[] => ctx.query<{ legs: Leg[] } | null>('core.space.route', from, to)?.legs ?? []

/** 這張卡組裡有沒有授權 level 的 */
const hasCard = (cards: Credential[], level: string) => cards.some((c) => c.grants.includes(level))

/** 現在能不能走到 to（同行的人 withIds）：null 可以，否則理由。規則 access.move、查詢 access.can 與地圖共用 */
function denial(ctx: ModuleContext, to: string, withIds: readonly string[]): string | null {
  if (!levelsOf(ctx).length) return null
  const cards = credentials(ctx)
  for (const g of gates(ctx, ctx.state.locationId, legsOf(ctx, ctx.state.locationId, to))) {
    if (hasCard(cards, g.level.id)) continue
    const holders = withIds.filter((id) => holdersOf(ctx, g.level.id).includes(id))
    if (holders.some((id) => willing(ctx, id))) continue
    if (holders.length) return `${spaceAfter(nameOfPerson(ctx, holders[0]!))}不肯帶你進${g.level.name}`
    return g.level.denied ?? `進不去${g.level.name}：沒有門禁卡`
  }
  return null
}

// ---- 給人看與給 AI 看 ----

/** 授權的區域名稱（依等級的順序；不認得的等級略過） */
function areaNames(ctx: ModuleContext, grants: readonly string[]): string[] {
  return grants
    .filter((g) => rank(ctx, g) >= 0)
    .sort((a, b) => rank(ctx, a) - rank(ctx, b))
    .map((g) => levelById(ctx, g)!.name)
}

function cardsPrompt(ctx: ModuleContext): string | null {
  if (!levelsOf(ctx).length) return null
  const cards = credentials(ctx)
    .map((c) => ({ name: c.name, areas: areaNames(ctx, c.grants) }))
    .filter((c) => c.areas.length)
  if (!cards.length) return '門禁：主角沒有任何門禁卡'
  return `門禁：主角拿得到的卡——${cards.map((c) => `${c.name}（能進${c.areas.join('、')}）`).join('、')}`
}

function cardsPanel(ctx: ModuleContext) {
  if (!levelsOf(ctx).length) return null
  const rows = credentials(ctx).map((c): PanelRow => {
    const areas = areaNames(ctx, c.grants)
    return { id: c.item, text: c.name, sub: areas.length ? `能進：${areas.join('、')}` : '沒有授權的區域' }
  })
  return [{ id: 'cards', title: '門禁卡', rows: rows.length ? rows : [{ id: 'none', text: '沒有門禁卡', muted: true }] }]
}

// ---- 指令 note_access ----

type FoundNpc = { ok: true; id: string } | { ok: false; reason: string }

function findNpc(ctx: ModuleContext, ref: unknown): FoundNpc {
  if (typeof ref !== 'string' || !ref.trim()) return { ok: false, reason: '沒有這個人' }
  const found = ctx.entities.find('npc', ref)
  const exact = found.find((e) => e.id === ref.trim())
  if (exact) return { ok: true, id: exact.id }
  if (ref.trim() === 'pc' || ctx.query<boolean>('core.people.isProtagonist', ref)) return { ok: false, reason: '不能記主角自己' }
  if (found.length === 0) return { ok: false, reason: '沒有這個人' }
  if (found.length > 1) return { ok: false, reason: `有好幾個〈${echo(ref)}〉，請用 id` }
  return { ok: true, id: found[0]!.id }
}

function validateNote(ctx: ModuleContext, cmd: Command): ValidationResult {
  const npc = findNpc(ctx, cmd.params.npc)
  if (!npc.ok) return { ok: false, severity: 'reject', reason: npc.reason }
  const level = findLevel(ctx, cmd.params.level)
  if (!level) {
    // 寫法像程式 id 的不回顯（INV-21，同 core.space 的 arrive）
    const given = typeof cmd.params.level === 'string' ? cmd.params.level.trim() : ''
    return { ok: false, severity: 'reject', reason: !given || looksLikeId(given) ? '名單上沒有這個區域' : `沒有「${echo(given)}」這個區域` }
  }
  if (holdersOf(ctx, level.id).includes(npc.id)) return { ok: false, severity: 'reject', reason: `已經知道${nameOfPerson(ctx, npc.id)}有${level.name}的門禁` }
  const params = { npc: npc.id, level: level.id }
  return cmd.params.npc === params.npc && cmd.params.level === params.level ? { ok: true } : { ok: false, severity: 'clamp', reason: '整理人物與區域', fixed: { ...cmd, params } }
}

const placesNoteText = (ctx: ModuleContext, level: AccessLevel) => `門禁：${level.name}${hasCard(credentials(ctx), level.id) ? '' : '（沒有卡）'}`

export const accessModule: GameModule<AccessState> = {
  id: ACCESS_ID,
  name: '門禁',
  tier: 'common',
  chapter: '04 章',
  dependencies: ['core.space', 'core.people'],
  initState: () => ({ known: {} }),
  checkData: accessDataProblems,
  events: {
    /** { npc, level }：記下某人有某一區的門禁 */
    access_noted: {
      reduce(state, e) {
        const s = slice(state)
        const npc = String(e.payload.npc)
        const list = s.known[npc] ?? []
        const level = String(e.payload.level)
        if (!list.includes(level)) s.known = { ...s.known, [npc]: [...list, level] }
      },
      summary: (e, ctx) => `記下：${nameOfPerson(ctx, String(e.payload.npc))}有${levelById(ctx, String(e.payload.level))?.name ?? String(e.payload.level)}的門禁`,
      icon: 'lock',
      undo: (ctx, e) => void ctx.emit('access_unnoted', { npc: e.payload.npc, level: e.payload.level }),
      canUndo: (ctx, e) => (knownOf(ctx)[String(e.payload.npc)] ?? []).includes(String(e.payload.level)),
    },
    access_unnoted(state, e) {
      const s = slice(state)
      const npc = String(e.payload.npc)
      const rest = (s.known[npc] ?? []).filter((l) => l !== String(e.payload.level))
      const { [npc]: _gone, ...others } = s.known
      s.known = rest.length ? { ...others, [npc]: rest } : others
    },
    /** { npc, previous }：人物被移除（撤銷新人物）時記下的一起清掉；流程性的事件，不顯示、不能撤銷 */
    access_cleared(state, e) {
      const s = slice(state)
      const { [String(e.payload.npc)]: _gone, ...others } = s.known
      s.known = others
    },
    /** { by, level, place }：主角被持有者帶進了某一區（引擎判定，不能單獨撤銷；之後的訪客紀錄訂閱它） */
    escorted: {
      reduce: () => {},
      summary: (e, ctx) => `${nameOfPerson(ctx, String(e.payload.by))}刷卡帶主角進了${levelById(ctx, String(e.payload.level))?.name ?? String(e.payload.level)}`,
      icon: 'lock',
    },
  },
  commands: [
    {
      type: 'note_access',
      tier: 2,
      label: '記下門禁',
      description: '記下某人有某一區的門禁（例：正文寫他住在樓上、刷卡進了辦公層）',
      params: { npc: '人物 id 或名字', level: '區域（等級 id 或名稱）' },
      sources: ['intent', 'extraction', 'system'],
      validate: validateNote,
      resolve(ctx, cmd) {
        ctx.emit('access_noted', { npc: String(cmd.params.npc), level: String(cmd.params.level) })
      },
    },
  ],
  validators: [
    {
      // 合理性：沿路程一段一段檢查。只擋玩家的行動（介面、意圖解析）；萃取、系統、導演與後續指令不擋（INV-54，同 hours.move、body.blocks）
      id: 'access.move',
      appliesTo: ['move'],
      plausibility: true,
      check(ctx, cmd): ValidationResult {
        if ((cmd.source !== 'ui' && cmd.source !== 'intent') || cmd.parentCommandId !== undefined) return { ok: true }
        const to = typeof cmd.params.to === 'string' ? cmd.params.to : ''
        const withIds = Array.isArray(cmd.params.with) ? cmd.params.with.map(String) : []
        const reason = to ? denial(ctx, to, withIds) : null
        return reason ? { ok: false, severity: 'reject', reason } : { ok: true }
      },
    },
  ],
  subscribe: [
    {
      // 護送的紀錄：只看判定的移動（有 legs，INV-53）；主角沒有卡、由同行的持有者帶的每一段發 escorted
      id: 'access.escort',
      events: ['moved'],
      run(ctx, e, out) {
        const legs = e.payload.legs
        if (!Array.isArray(legs) || !levelsOf(ctx).length) return
        const withIds = Array.isArray(e.payload.with) ? e.payload.with.map(String) : []
        if (!withIds.length) return
        const from = String(e.payload.from)
        const cards = credentials(ctx, from)
        for (const g of gates(ctx, from, legs as Leg[])) {
          if (hasCard(cards, g.level.id)) continue
          const by = withIds.find((id) => holdersOf(ctx, g.level.id).includes(id) && willing(ctx, id))
          if (!by) continue
          const ev = ctx.emit('escorted', { by, level: g.level.id, place: g.place })
          if (ev.summary) out.facts.push(ev.summary)
        }
      },
    },
    {
      id: 'access.cleanup',
      events: ['npc_removed'],
      run(ctx, e) {
        const id = String(e.payload.npcId)
        const previous = knownOf(ctx)[id]
        if (previous) ctx.emit('access_cleared', { npc: id, previous: [...previous] })
      },
    },
  ],
  prompt: [
    {
      id: 'access.cards',
      title: '門禁',
      tasks: ['intent', 'narration'],
      placement: 'state',
      order: 37,
      render: cardsPrompt,
    },
  ],
  extraction: [
    {
      id: 'access',
      segment: 'people',
      text: '正文寫到某人有某一區的門禁（住在那裡、在那裡上班、刷卡進去）時，用 note_access 記下。',
    },
  ],
  tabs: [{ id: 'items', title: '物品', icon: 'backpack', order: 35 }],
  panels: [{ id: 'access.cards', title: '卡包', icon: 'lock', order: 45, tab: 'items', when: (ctx) => levelsOf(ctx).length > 0, render: cardsPanel }],
  contributes: {
    /** 地圖的註記（core.space 收集 placeNote）：區域的入口（等級和上層不同的地點） */
    [PLACE_NOTE_POINT](ctx: ModuleContext, locId: unknown) {
      const id = String(locId)
      const level = levelById(ctx, levelOf(ctx, id))
      if (!level) return null
      const parent = (ctx.query<string[]>('core.space.ancestors', id) ?? [])[0]
      if (parent && levelOf(ctx, parent) === level.id) return null
      return { text: placesNoteText(ctx, level), icon: 'lock' }
    },
  },
  queries: {
    /** (地點 id) → 等級 id 或 null */
    levelOf: (ctx, place) => levelOf(ctx, String(place)),
    /** (等級 id) → AccessLevel 的複本或 null */
    level: (ctx, id) => structuredClone(levelById(ctx, String(id)) ?? null),
    /** → { item, name, grants }[]：主角拿得到的卡 */
    credentials: (ctx) => credentials(ctx),
    /** (等級 id 或名稱) → 人物 id 清單（資料＋記下的） */
    holders: (ctx, level) => {
      const l = findLevel(ctx, level)
      return l ? holdersOf(ctx, l.id) : []
    },
    /** (地點, 同行的人?) → null 可以走到那裡，否則理由（和規則 access.move 同一個函式） */
    can(ctx, place, withRefs) {
      const refs = Array.isArray(withRefs) ? withRefs : []
      const ids = refs.map((r) => ctx.entities.find('npc', String(r))[0]?.id).filter((x): x is string => !!x)
      return denial(ctx, String(place), ids)
    },
  },
}
