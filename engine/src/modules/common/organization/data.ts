// organization 的世界資料（world.modules.organization）：解析（不信任資料，格式不對的項目略過）、資料問題（checkData）、
// 文化與工作人員的計算。預設不寫世界觀名詞；具體的組織、原型、事件都在世界包。工單 M5-organization §1、§2。

import type { ModuleContext, World } from '../../../kernel'
import { nameKey, stableUnit } from '../../../kernel'
import {
  CULTURE_FIELDS,
  HEATS,
  type Culture,
  type DeclineKey,
  type DeclineLevel,
  type Heat,
  type OrgDef,
  type OrgEventDef,
  type OrgEventKind,
  type OrganizationData,
  type PayOverride,
  type PositionDef,
  type RaidData,
  type StaffDef,
  type StaffGroup,
} from './types'

export const ORGANIZATION_ID = 'organization'

export const DEFAULT_DECLINE: Record<DeclineKey, DeclineLevel> = {
  light: { text: '對方說不想做就算了' },
  medium: { factor: 0.85, days: 7, stress: 5, text: '之後的排班變差了' },
  heavy: { factor: 0.7, days: 14, stress: 10, text: '流量扶持被撤，排班被調到冷門時段' },
}
export const DEFAULT_INCIDENT: Record<DeclineKey, number> = { light: 3, medium: 8, heavy: 15 }
export const DEFAULT_REVEAL_AT = 50
export const DEFAULT_CULTURE_JITTER = 10
const NEUTRAL: Culture = { exploitation: 50, transparency: 50, protection: 50, cohesion: 50 }
const EVENT_KINDS: OrgEventKind[] = ['opportunity', 'escalation', 'incident']
const LEVEL_KEYS: DeclineKey[] = ['light', 'medium', 'heavy']

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
const strList = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map(str).filter(Boolean))] : [])
const inRange = (v: unknown) => num(v) && v >= 0 && v <= 100

// ---- 解析 ----

function parseCulture(raw: unknown): Culture | undefined {
  if (!isObj(raw)) return undefined
  const out = { ...NEUTRAL }
  let any = false
  for (const f of CULTURE_FIELDS) {
    const v = raw[f]
    if (num(v)) {
      out[f] = Math.round(clamp(v, 0, 100))
      any = true
    }
  }
  return any ? out : undefined
}

function parsePay(raw: unknown): PayOverride | undefined {
  if (!isObj(raw)) return undefined
  const out: PayOverride = {}
  for (const [k, v] of Object.entries(raw)) {
    // 發薪時機（occupation 的 pay.when）：只收這兩個字，其他當沒寫
    if (k === 'when') {
      if (v === 'month' || v === 'shift') out[k] = v
    } else if (num(v) && v >= 0) out[k] = v
    else if (Array.isArray(v) && v.length === 2 && num(v[0]) && num(v[1]) && v[0] >= 0 && v[1] >= 0) out[k] = v[0] <= v[1] ? [v[0], v[1]] : [v[1], v[0]]
  }
  return Object.keys(out).length ? out : undefined
}

function parsePosition(raw: unknown): PositionDef | null {
  if (!isObj(raw)) return null
  const id = str(raw.id)
  const title = str(raw.title)
  const occupation = str(raw.occupation)
  if (!id || !title || !occupation) return null
  const pay = parsePay(raw.pay)
  return { id, title, occupation, ...(str(raw.contract) ? { contract: str(raw.contract) } : {}), ...(raw.backstage === true ? { backstage: true } : {}), ...(pay ? { pay } : {}) }
}

function parseOrg(raw: unknown): OrgDef | null {
  if (!isObj(raw)) return null
  const id = str(raw.id)
  const name = str(raw.name)
  const location = str(raw.location)
  if (!id || !name || !location) return null
  const positions: PositionDef[] = []
  if (Array.isArray(raw.positions))
    for (const p of raw.positions) {
      const def = parsePosition(p)
      if (def && !positions.some((x) => x.id === def.id)) positions.push(def)
    }
  const aliases = strList(raw.aliases)
  const policies = strList(raw.policies)
  const culture = parseCulture(raw.culture)
  const opt = (k: string) => (str(raw[k]) ? { [k]: str(raw[k]) } : {})
  return {
    id,
    name,
    ...(aliases.length ? { aliases } : {}),
    type: str(raw.type),
    location,
    scale: num(raw.scale) ? Math.max(1, Math.round(raw.scale)) : 1,
    ...opt('archetype'),
    ...(culture ? { culture } : {}),
    ...opt('vibe'),
    presentedVibe: str(raw.presentedVibe),
    description: str(raw.description),
    ...opt('facade'),
    ...opt('trueBusiness'),
    positions,
    ...opt('hire'),
    ...(policies.length ? { policies } : {}),
    ...(HEATS.includes(raw.heat as Heat) ? { heat: raw.heat as Heat } : {}),
  }
}

/** 查緝用的組織事件 id：資料的事件不能叫這個 */
export const RAID_ENTRY = 'raid'

function parseRaid(raw: unknown): RaidData | undefined {
  if (!isObj(raw) || !isObj(raw.levels) || !isObj(raw.hooks) || !isObj(raw.held)) return undefined
  const pos = (v: unknown): v is number => num(v) && v >= 0
  /** 兩個整數（低、高）；min 以上 */
  const range = (v: unknown, min: number): [number, number] | undefined =>
    Array.isArray(v) && v.length === 2 && v.every((n) => Number.isSafeInteger(n) && n >= min) && v[0] <= v[1] ? [v[0] as number, v[1] as number] : undefined
  const triple = (v: unknown): [number, number, number] | undefined => (Array.isArray(v) && v.length === 3 && v.every(pos) ? (v.slice() as [number, number, number]) : undefined)
  const levels = {} as RaidData['levels']
  for (const h of HEATS) {
    const l = raw.levels[h]
    if (!isObj(l)) return undefined
    const weights = triple(l.weights)
    const fine = range(l.fine, 0)
    if (!str(l.label) || !num(l.chance) || l.chance < 0 || l.chance > 1 || !weights || !weights.some((w) => w > 0) || !fine) return undefined
    levels[h] = { label: str(l.label), chance: l.chance, weights, fine }
  }
  const { hooks, held } = raw as { hooks: Record<string, unknown>; held: Record<string, unknown> }
  const days = range(held.days, 1)
  const hookText = { clear: str(hooks.clear), fine: str(hooks.fine), held: str(hooks.held) }
  if (!str(raw.text) || !hookText.clear || !hookText.fine || !hookText.held || !days || !str(held.tag)) return undefined
  return {
    levels,
    text: str(raw.text),
    hooks: hookText,
    stress: triple(raw.stress) ?? [0, 0, 0],
    held: { days, tag: str(held.tag), description: str(held.description), blocks: strList(held.blocks), experience: str(held.experience), ...(str(held.place) ? { place: str(held.place) } : {}) },
    calmDays: num(raw.calmDays) && raw.calmDays >= 1 ? Math.round(raw.calmDays) : 30,
  }
}

function parseEvent(raw: unknown): OrgEventDef | null {
  if (!isObj(raw)) return null
  const id = str(raw.id)
  const kind = raw.kind as OrgEventKind
  if (!id || id === RAID_ENTRY || !EVENT_KINDS.includes(kind) || !num(raw.chance) || !str(raw.text)) return null
  const orgs = strList(raw.orgs)
  const positions = strList(raw.positions)
  const offerPos = isObj(raw.offer) ? str(raw.offer.position) : ''
  const opt = (k: string) => (str(raw[k]) ? { [k]: str(raw[k]) } : {})
  return {
    id,
    kind,
    ...(orgs.length ? { orgs } : {}),
    ...(positions.length ? { positions } : {}),
    chance: clamp(raw.chance, 0, 1),
    text: str(raw.text),
    ...opt('hook'),
    ...opt('ask'),
    ...(offerPos ? { offer: { position: offerPos } } : {}),
    ...(raw.once === true ? { once: true } : {}),
    ...(num(raw.cooldownDays) && raw.cooldownDays > 0 ? { cooldownDays: raw.cooldownDays } : {}),
  }
}

function parseLevel(raw: unknown, fallback: DeclineLevel): DeclineLevel {
  if (!isObj(raw)) return { ...fallback }
  const factor = num(raw.factor) && raw.factor >= 0 ? raw.factor : undefined
  const days = num(raw.days) && raw.days > 0 ? raw.days : undefined
  const stress = num(raw.stress) && raw.stress > 0 ? raw.stress : undefined
  return { ...(factor !== undefined ? { factor } : {}), ...(days !== undefined ? { days } : {}), ...(stress !== undefined ? { stress } : {}), text: str(raw.text) || fallback.text }
}

/** 重複的職能、packs 裡不認得的職能略過；一個職能都沒有＝沒有 */
function parseStaff(raw: unknown): StaffDef | undefined {
  if (!isObj(raw) || !Array.isArray(raw.functions)) return undefined
  const functions: StaffDef['functions'] = []
  for (const f of raw.functions) {
    if (!isObj(f) || !str(f.id) || !str(f.name) || functions.some((x) => x.id === str(f.id))) continue
    functions.push({ id: str(f.id), name: str(f.name), ...(str(f.title) ? { title: str(f.title) } : {}) })
  }
  if (!functions.length) return undefined
  const packs = (Array.isArray(raw.packs) ? raw.packs : []).flatMap((p) => {
    if (!isObj(p) || !num(p.upTo) || !Array.isArray(p.groups)) return []
    const groups = p.groups.map((g) => strList(g).filter((id) => functions.some((f) => f.id === id))).filter((g) => g.length)
    return groups.length ? [{ upTo: p.upTo, groups }] : []
  })
  return { functions, packs: packs.sort((a, b) => a.upTo - b.upTo) }
}

/** 世界資料 → 解析好的資料。不丟錯：格式不對的項目略過（問題由 organizationDataProblems 回報） */
export function parseOrganizationData(raw: unknown): OrganizationData {
  const r = isObj(raw) ? raw : {}
  const archetypes: OrganizationData['archetypes'] = {}
  if (isObj(r.archetypes))
    for (const [k, v] of Object.entries(r.archetypes)) {
      const culture = isObj(v) ? parseCulture(v.culture) : undefined
      if (k.trim() && isObj(v) && culture) archetypes[k.trim()] = { name: str(v.name) || k.trim(), culture, ...(str(v.vibe) ? { vibe: str(v.vibe) } : {}) }
    }
  const functionTitles: OrganizationData['functionTitles'] = {}
  if (isObj(r.functionTitles))
    for (const [k, v] of Object.entries(r.functionTitles)) {
      if (!isObj(v) || !k.trim()) continue
      functionTitles[k.trim()] = Object.fromEntries(Object.entries(v).flatMap(([f, t]) => (str(t) ? [[f, str(t)]] : [])))
    }
  const staff: OrganizationData['staff'] = {}
  if (isObj(r.staff))
    for (const [k, v] of Object.entries(r.staff)) {
      const def = parseStaff(v)
      if (def && k.trim()) staff[k.trim()] = def
    }
  const orgs: OrgDef[] = []
  if (Array.isArray(r.orgs))
    for (const o of r.orgs) {
      const def = parseOrg(o)
      if (def && !orgs.some((x) => x.id === def.id)) orgs.push(def)
    }
  const events: OrgEventDef[] = []
  if (Array.isArray(r.events))
    for (const e of r.events) {
      const def = parseEvent(e)
      if (def && !events.some((x) => x.id === def.id)) events.push(def)
    }
  const d = isObj(r.decline) ? r.decline : {}
  const decline = Object.fromEntries(LEVEL_KEYS.map((k) => [k, parseLevel(d[k], DEFAULT_DECLINE[k])])) as Record<DeclineKey, DeclineLevel>
  const raid = parseRaid(r.raid)
  const inc = isObj(r.incident) ? r.incident : {}
  const incident = Object.fromEntries(LEVEL_KEYS.map((k) => [k, num(inc[k]) && inc[k] >= 0 ? (inc[k] as number) : DEFAULT_INCIDENT[k]])) as Record<DeclineKey, number>
  return {
    archetypes,
    staff,
    functionTitles,
    orgs,
    events,
    decline,
    incident,
    ...(raid ? { raid } : {}),
    revealAt: num(r.revealAt) ? clamp(r.revealAt, 0, 100) : DEFAULT_REVEAL_AT,
    cultureJitter: num(r.cultureJitter) && r.cultureJitter >= 0 ? r.cultureJitter : DEFAULT_CULTURE_JITTER,
  }
}

const cache = new WeakMap<World, OrganizationData>()
/** World 載入後不變，解析結果快取 */
export function dataOf(world: World): OrganizationData {
  let d = cache.get(world)
  if (!d) {
    d = parseOrganizationData(world.modules?.[ORGANIZATION_ID])
    cache.set(world, d)
  }
  return d
}

// ---- 資料問題 ----

function cultureProblems(label: string, v: unknown): string[] {
  if (!isObj(v)) return [`${label}的文化格式不對`]
  return CULTURE_FIELDS.filter((f) => v[f] !== undefined && !inRange(v[f])).map((f) => `${label}的 ${f} 要在 0 到 100 之間`)
}

/** world.modules.organization 的格式問題（給人看的句子）；沒有資料不算問題（沒有組織）。職業與合約範本 id 跨模組，不在這裡查 */
const rawMembers = (world: World): unknown => {
  const raw = world.start?.modules?.[ORGANIZATION_ID]
  return isObj(raw) ? raw.members : undefined
}

/** 開局就在的組織與職位（world.start.modules.organization.members：{ org, position, contract? }，都是 id；合約寫在 contract 的開局資料） */
export function startMembers(world: World): { org: OrgDef; pos: PositionDef; contract?: string }[] {
  const raw = rawMembers(world)
  return (Array.isArray(raw) ? raw : []).flatMap((m) => {
    const org = isObj(m) ? dataOf(world).orgs.find((o) => o.id === m.org) : undefined
    const pos = isObj(m) ? org?.positions.find((p) => p.id === m.position) : undefined
    return org && pos ? [{ org, pos, ...(str((m as Record<string, unknown>).contract) ? { contract: str((m as Record<string, unknown>).contract) } : {}) }] : []
  })
}

function startProblems(world: World): string[] {
  const raw = rawMembers(world)
  if (raw === undefined) return []
  if (!Array.isArray(raw)) return ['開局的工作（members）要是清單']
  const bad = raw.length - startMembers(world).length
  return bad ? [`開局的工作有 ${bad} 筆對不到組織或職位`] : []
}

export const organizationDataProblems = (world: World): string[] => [...tableProblems(world), ...startProblems(world)]

function tableProblems(world: World): string[] {
  const raw = world.modules?.[ORGANIZATION_ID]
  if (raw === undefined) return []
  if (!isObj(raw)) return ['組織資料的格式不對']
  const out: string[] = []
  if (raw.archetypes !== undefined && !isObj(raw.archetypes)) out.push('組織資料的 archetypes 格式不對')
  else
    for (const [k, v] of Object.entries(raw.archetypes ?? {})) {
      if (!isObj(v)) out.push(`原型 ${k} 的格式不對`)
      else out.push(...cultureProblems(`原型 ${k}`, v.culture))
    }
  /** 各類組織寫過的職能 */
  const known = new Set<string>()
  if (raw.staff !== undefined && !isObj(raw.staff)) out.push('組織資料的 staff 格式不對')
  else
    for (const [k, v] of Object.entries(raw.staff ?? {})) {
      const def = parseStaff(v)
      if (!def || def.functions.length !== (v as { functions: unknown[] }).functions.length) out.push(`staff 的 ${k} 格式不對（functions 要有 id、name，id 不能重複）`)
      if (!def) continue
      const ids = new Set(def.functions.map((f) => f.id))
      for (const id of ids) known.add(id)
      const packs = (v as { packs?: unknown }).packs
      if (packs === undefined) continue
      if (!Array.isArray(packs) || def.packs.length !== packs.length) out.push(`staff 的 ${k} 的 packs 格式不對（upTo、groups）`)
      else for (const f of new Set((packs as { groups: unknown[] }[]).flatMap((p) => p.groups.flatMap(strList)))) if (!ids.has(f)) out.push(`staff 的 ${k} 的 packs 有不認得的職能 ${f}`)
    }
  if (raw.functionTitles !== undefined && !isObj(raw.functionTitles)) out.push('組織資料的 functionTitles 格式不對')
  else
    for (const [k, v] of Object.entries(raw.functionTitles ?? {})) {
      if (!isObj(v)) out.push(`functionTitles 的 ${k} 格式不對`)
      else for (const f of Object.keys(v)) if (!known.has(f)) out.push(`functionTitles 的 ${k} 有不認得的職能 ${f}`)
    }
  const orgs = Array.isArray(raw.orgs) ? raw.orgs : []
  if (raw.orgs !== undefined && !Array.isArray(raw.orgs)) out.push('組織資料的 orgs 要是清單')
  const seen = new Set<string>()
  const positionIds = new Map<string, Set<string>>()
  for (const [i, o] of orgs.entries()) {
    if (!isObj(o)) {
      out.push(`第 ${i + 1} 個組織的格式不對`)
      continue
    }
    const id = str(o.id)
    const label = id ? `組織 ${id}` : `第 ${i + 1} 個組織`
    if (!id) out.push(`${label}沒有 id`)
    else if (seen.has(id)) out.push(`${label}的 id 重複`)
    seen.add(id)
    if (!str(o.name)) out.push(`${label}沒有名稱`)
    if (!str(o.location)) out.push(`${label}沒有地點`)
    else if (!world.locations?.[str(o.location)]) out.push(`${label}的地點 ${str(o.location)} 不在世界包裡`)
    if (o.heat !== undefined && !HEATS.includes(o.heat as Heat)) out.push(`${label}的 heat 要是 low、medium 或 high`)
    if (o.culture !== undefined) out.push(...cultureProblems(label, o.culture))
    if (str(o.archetype) && isObj(raw.archetypes) && !(str(o.archetype) in raw.archetypes)) out.push(`${label}的原型 ${str(o.archetype)} 沒有定義`)
    const ids = new Set<string>()
    for (const [j, p] of (Array.isArray(o.positions) ? o.positions : []).entries()) {
      if (!isObj(p)) {
        out.push(`${label}的第 ${j + 1} 個職位格式不對`)
        continue
      }
      const pid = str(p.id)
      if (!pid) out.push(`${label}的第 ${j + 1} 個職位沒有 id`)
      else if (ids.has(pid)) out.push(`${label}的職位 ${pid} 重複`)
      ids.add(pid)
      if (!str(p.title)) out.push(`${label}的職位 ${pid || j + 1} 沒有名稱`)
      if (!str(p.occupation)) out.push(`${label}的職位 ${pid || j + 1} 沒有職業`)
    }
    if (id) positionIds.set(id, ids)
    if (str(o.hire) && !ids.has(str(o.hire))) out.push(`${label}的 hire ${str(o.hire)} 不是它的職位`)
  }
  const evSeen = new Set<string>()
  for (const [i, e] of (Array.isArray(raw.events) ? raw.events : []).entries()) {
    if (!isObj(e)) {
      out.push(`第 ${i + 1} 個組織事件的格式不對`)
      continue
    }
    const id = str(e.id)
    const label = id ? `組織事件 ${id}` : `第 ${i + 1} 個組織事件`
    if (!id) out.push(`${label}沒有 id`)
    else if (evSeen.has(id)) out.push(`${label}的 id 重複`)
    else if (id === RAID_ENTRY) out.push(`${label}的 id 保留給查緝`)
    evSeen.add(id)
    if (!EVENT_KINDS.includes(e.kind as OrgEventKind)) out.push(`${label}的 kind 要是 opportunity、escalation 或 incident`)
    if (!num(e.chance) || e.chance < 0 || e.chance > 1) out.push(`${label}的 chance 要在 0 到 1 之間`)
    if (!str(e.text)) out.push(`${label}沒有 text`)
    if ((e.kind === 'opportunity' || e.kind === 'escalation') && !str(e.ask)) out.push(`${label}沒有 ask（確認卡的標題）`)
    if (e.offer !== undefined) {
      const pos = isObj(e.offer) ? str(e.offer.position) : ''
      if (!pos || ![...positionIds.values()].some((s) => s.has(pos))) out.push(`${label}的 offer.position ${pos} 不是任何組織的職位`)
    }
  }
  for (const k of LEVEL_KEYS) {
    const v = isObj(raw.decline) ? raw.decline[k] : undefined
    if (v !== undefined && !isObj(v)) out.push(`decline 的 ${k} 格式不對`)
  }
  if (raw.raid !== undefined && !parseRaid(raw.raid))
    out.push('組織資料的 raid 格式不對（levels 要有 low、medium、high 的 label、chance、weights、fine；text、hooks 的 clear、fine、held；held 的 days、tag）')
  const place = parseRaid(raw.raid)?.held.place
  if (place && !world.locations?.[place]) out.push(`查緝的留置地點 ${place} 不在世界包裡`)
  if (raw.revealAt !== undefined && !inRange(raw.revealAt)) out.push('revealAt 要在 0 到 100 之間')
  if (raw.cultureJitter !== undefined && !(num(raw.cultureJitter) && raw.cultureJitter >= 0)) out.push('cultureJitter 要是 ≥ 0 的數')
  return out
}

// ---- 算出來的東西（不存） ----

/**
 * 文化（INV-67）：直接給的照用；否則原型的四個數值各加穩定偏移 round((stableUnit(seed, 'org:id:欄位') × 2 − 1) × cultureJitter)；
 * 沒有原型時四個都是 50。同一個存檔固定、同原型的不同組織不同
 */
export function cultureOf(data: OrganizationData, seed: number, org: OrgDef): Culture {
  if (org.culture) return { ...org.culture }
  const base = org.archetype ? data.archetypes[org.archetype]?.culture : undefined
  if (!base) return { ...NEUTRAL }
  const out = { ...base }
  for (const f of CULTURE_FIELDS) out[f] = clamp(base[f] + Math.round((stableUnit(seed, `org:${org.id}:${f}`) * 2 - 1) * data.cultureJitter), 0, 100)
  return out
}

/** id、名稱、別名（nameKey 比對）找組織 */
export function findOrg(ctx: ModuleContext, ref: unknown): OrgDef | undefined {
  const r = str(ref)
  if (!r) return undefined
  const orgs = dataOf(ctx.world).orgs
  const k = nameKey(r)
  return orgs.find((o) => o.id === r) ?? orgs.find((o) => [o.name, ...(o.aliases ?? [])].some((n) => nameKey(n) === k)) ?? orgs.find((o) => nameKey(o.id) === k)
}

/** 升級壓力（08 §4.5）：0.7 × 剝削 + 0.3 × (100 − 透明) */
export const pressureOf = (c: Culture) => clamp(Math.round(0.7 * c.exploitation + 0.3 * (100 - c.transparency)), 0, 100)

/** 合約條件：送 offer_contract 時帶（剝削度高 → 範圍的第二個值） */
export const termsOf = (c: Culture) => ({ tilt: c.exploitation / 100, transparency: c.transparency })

/** 拒絕的檔位（08 §4.5）：保護力高、剝削度低 → 不想做就算了；剝削度高 → 調冷門時段 */
export function declineKeyOf(c: Culture): DeclineKey {
  const score = 0.6 * c.exploitation + 0.4 * (100 - c.protection)
  return score < 40 ? 'light' : score < 65 ? 'medium' : 'heavy'
}

/** 工作人員（08 §4.2）：這一類組織的職能，規模決定怎麼併；名稱 functionTitles[原型][第一個職能] → title → name */
export function staffOf(data: OrganizationData, org: OrgDef): StaffGroup[] {
  const def = data.staff[org.type]
  if (!def) return []
  const titles = org.archetype ? data.functionTitles[org.archetype] : undefined
  const groups = def.packs.find((p) => org.scale <= p.upTo)?.groups ?? def.functions.map((f) => [f.id])
  return groups.map((ids) => {
    const first = def.functions.find((f) => f.id === ids[0])!
    return { title: titles?.[first.id] ?? first.title ?? first.name, functions: [...ids] }
  })
}

/** 工作人員寫成一行：「老闆娘（管理）、場控哥（場控）」；沒有時是空字串 */
export function staffText(data: OrganizationData, org: OrgDef): string {
  const name = (id: string) => data.staff[org.type]!.functions.find((f) => f.id === id)!.name
  return staffOf(data, org).map((g) => `${g.title}（${g.functions.map(name).join('、')}）`).join('、')
}
