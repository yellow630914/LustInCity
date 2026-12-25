// organization：組織與主角在組織裡的位置（08 章 §1、§2.3、§2.6、§3.1、§4、§5、§6.4、§7；01 章 §3.6；工單 M5-organization；ADR 0042 §3、§4、§7）。
//
// - 世界資料 world.modules.organization（data.ts）：組織、原型、職能名稱、組織事件、拒絕的三檔、暗流的壓力。
// - 文化（剝削、透明、保護、內部關係）是引擎用的數值：原型的四個數值＋穩定偏移（stableUnit，INV-67）；它只決定合約條件、升級壓力、拒絕的檔位、
//   暗流的機率、看穿的速度。**不進 prompt、不進面板**（INV-66）：介面只顯示印象（沒有時是表層氛圍），AI 只看到氛圍的描述。
// - 雇用跟著合約：訂閱 contract_signed（加入或換職位）、contract_ended（離開）；沒有合約範本的職位（應徵、換職位）才直接生效。
//   職位只由 apply_job、change_position、簽約改（玩家下令，或正文寫主角決定了，ADR 0068）；任何後果都不改職位、不送重大決定（INV-65）。
// - 上班：貢獻點 jobs、shiftRisks、shiftTerms（occupation 收集；這裡不認得 occupation）；訂閱 shift_worked（看穿）、shift_interrupted（自己的事件）。
//   組織的要求（頂班、升級）由 org_ask（L2、系統、重大決定）提出：在玩家操作引起的連鎖裡變成確認請求，確認＝答應、拒絕＝有後果、沒回答＝周旋。
// - 其他貢獻：hoursPass（hours：員工的營業時段例外，INV-68）、contractInsight（contract：你見過這條）、placeNote（core.space：地圖註記）、
//   feedNews（feed 收集：組織事件傳出去的一句）。
// - 風聲與查緝（13 章 §1；ADR 0054）在 raid.ts。
// - 限制靠提示詞，程式只做結構檢查；系統可以施壓，不能替主角做決定。
// 不 import 其他模組：合約只用 offer_contract、contract_signed、contract_ended 與查詢 contract.get（都可選）；壓力用 modify_stress（可選）。

import type { ActionDef, ConfirmationDraft, GameEvent, GameModule, GameState, ModuleContext, PanelRow, PanelSection, Resolution, World } from '../../../kernel'
import { clipText, MINUTES_PER_DAY, moot, nameKey } from '../../../kernel'
import { cultureOf, dataOf, declineKeyOf, findOrg, ORGANIZATION_ID, organizationDataProblems, pressureOf, RAID_ENTRY, staffOf, staffText, startMembers, termsOf } from './data'
import { heatLabel, poiseOf, raided, raidEvents, raidNews, raidPrompt, raidRisk, raidSwitch, releaseAction, setHeat } from './raid'
import type { Culture, DeclineKey, Member, OrgDef, OrgEventDef, OrganizationState, PositionDef } from './types'

export { ORGANIZATION_ID, parseOrganizationData } from './data'
export type { Culture, Heat, Member, OrgDef, OrgEventDef, OrganizationData, OrganizationState, PositionDef, RaidData, StaffGroup } from './types'

// ---- 小工具 ----

const IMPRESSION_MAX = 80
const NOTE_MAX = 80
const INSIGHT_STEP = 10
const SEVERITY_TEXT: Record<DeclineKey, string> = { light: '輕微', medium: '中等', heavy: '嚴重' }

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const stateOf = (ctx: ModuleContext): OrganizationState => ctx.slice<OrganizationState>(ORGANIZATION_ID) ?? emptyState()
const slice = (state: { modules: Record<string, unknown> }) => state.modules[ORGANIZATION_ID] as OrganizationState
const emptyState = (): OrganizationState => ({ members: [], history: [], views: {}, cold: [], seen: {} })
const within = (ctx: ModuleContext, loc: string, area: string) => ctx.query<boolean>('core.space.within', loc, area) === true
const placeName = (ctx: ModuleContext, id: string) => ctx.query<{ name: string }>('core.space.find', id)?.name ?? id
const clean = (v: unknown, max: number) => clipText(str(v).replace(/\s+/g, ' '), max)

const orgById = (ctx: ModuleContext, id: string): OrgDef | undefined => dataOf(ctx.world).orgs.find((o) => o.id === id)
const memberOf = (ctx: ModuleContext, org: string): Member | undefined => stateOf(ctx).members.find((m) => m.org === org)
const positionOf = (org: OrgDef, id: string | undefined): PositionDef | undefined => (id ? org.positions.find((p) => p.id === id) : undefined)
const cultureFor = (ctx: ModuleContext, org: OrgDef): Culture => cultureOf(dataOf(ctx.world), ctx.state.seed, org)
const termsFor = (ctx: ModuleContext, org: OrgDef) => termsOf(cultureFor(ctx, org))
const viewOf = (ctx: ModuleContext, org: string) => stateOf(ctx).views[org] ?? { revealed: 0 }
const seenThrough = (ctx: ModuleContext, org: string) => viewOf(ctx, org).revealed >= dataOf(ctx.world).revealAt
const hireOf = (org: OrgDef): PositionDef | undefined => positionOf(org, org.hire)

/** 開出的職位的薪水（occupation 算的；沒有 occupation 時 null） */
const payOf = (ctx: ModuleContext, org: OrgDef, pos: PositionDef): string | null =>
  ctx.query<string | null>('occupation.offerPay', { key: org.id, occupation: pos.occupation, position: pos.id, ...(pos.pay ? { pay: pos.pay } : {}), ...(pos.contract ? { contract: true } : {}) }) ?? null

/** 「（時薪 ¥34）」；查不到是空字串 */
const paren = (text: string | null) => (text ? `（${text}）` : '')

/** 職位的 id 或名稱 */
function findPosition(org: OrgDef, ref: unknown): PositionDef | undefined {
  const r = str(ref)
  if (!r) return undefined
  const k = nameKey(r)
  return org.positions.find((p) => p.id === r) ?? org.positions.find((p) => nameKey(p.title) === k)
}

/** 主角在這裡（含下層）的組織 */
const orgsHere = (ctx: ModuleContext): OrgDef[] => dataOf(ctx.world).orgs.filter((o) => within(ctx, ctx.state.locationId, o.location))

/** 有合約範本、而且有合約模組才要簽約（沒有合約模組時直接生效） */
const needsContract = (ctx: ModuleContext, pos: PositionDef | undefined): pos is PositionDef & { contract: string } => !!pos?.contract && ctx.has('contract')

const contractOf = (ctx: ModuleContext, id: string | undefined) => (id ? ctx.query<{ status?: string; template?: string } | null>('contract.get', id) ?? null : null)

/**
 * 應徵的對象：寫了就照寫的找；省略時找所在地點的組織（優先：還不是成員、在招人的）。
 * 寫了但資料裡沒有的店（elsewhere）照樣能去應徵，結果由正文寫（ADR 0063）
 */
function applyTarget(ctx: ModuleContext, params: Record<string, unknown>): { org: OrgDef } | { elsewhere: string } | { reason: string } {
  if (str(params.org)) {
    const org = findOrg(ctx, params.org)
    return org ? { org } : { elsewhere: clean(params.org, NOTE_MAX) }
  }
  const here = orgsHere(ctx)
  const org = here.find((o) => !memberOf(ctx, o.id) && o.hire) ?? here[0]
  return org ? { org } : { reason: '這裡沒有可以應徵的地方' }
}

const offerParams = (ctx: ModuleContext, org: OrgDef, pos: PositionDef & { contract: string }, title: string) => ({
  template: pos.contract,
  party: org.id,
  partyName: org.name,
  position: pos.id,
  positionTitle: title,
  terms: termsFor(ctx, org),
})

const memberPayload = (org: OrgDef, pos: PositionDef, title: string, contract?: string) => ({
  org: org.id,
  position: pos.id,
  title,
  occupation: pos.occupation,
  backstage: !!pos.backstage,
  ...(contract ? { contract } : {}),
})

// ---- 貢獻：組織事件（shiftRisks） ----

function eligible(ctx: ModuleContext, org: OrgDef, m: Member, ev: OrgEventDef): boolean {
  if (ev.orgs && !ev.orgs.some((k) => k === org.id || k === org.type || k === org.archetype)) return false
  if (ev.positions && !(m.position && ev.positions.includes(m.position))) return false
  const seen = stateOf(ctx).seen[`${org.id}:${ev.id}`]
  if (seen && ev.once) return false
  if (seen && ev.cooldownDays && ctx.state.time < seen.last + ev.cooldownDays * MINUTES_PER_DAY) return false
  return true
}

function chanceOf(ctx: ModuleContext, org: OrgDef, ev: OrgEventDef): number {
  const c = cultureFor(ctx, org)
  const k = ev.kind === 'escalation' ? pressureOf(c) / 50 : ev.kind === 'incident' ? (100 - c.protection) / 50 : 1
  return Math.min(1, Math.max(0, ev.chance * k))
}

// ---- 文字 ----

const joinedText = (ctx: ModuleContext, p: Record<string, unknown>) => `成為${orgById(ctx, String(p.org))?.name ?? String(p.org)}的${String(p.title)}`
const askOf = (ctx: ModuleContext, entry: unknown) => dataOf(ctx.world).events.find((e) => e.id === entry)?.ask ?? String(entry)
/** 外面的人聽到的一句（動態的同城；不寫主角，事件的文字是寫給主角看的，不照抄） */
const NEWS_TEXT: Record<OrgEventDef['kind'], (org: string) => string> = {
  incident: (org) => `聽說${org}裡面最近鬧得不太愉快`,
  opportunity: (org) => `聽說${org}那邊最近有臨時的機會`,
  escalation: (org) => `聽說${org}最近催得很緊`,
}

// ---- 事件 ----

type Sink = { modules: Record<string, unknown> }

function closeMember(s: OrganizationState, m: Member, until: number) {
  s.history.push({ org: m.org, ...(m.position ? { position: m.position } : {}), title: m.title, backstage: m.backstage, since: m.since, until })
}

const memberFrom = (p: Record<string, unknown>, since: number): Member => ({
  org: String(p.org),
  ...(str(p.position) ? { position: String(p.position) } : {}),
  title: String(p.title),
  occupation: String(p.occupation),
  backstage: p.backstage === true,
  ...(str(p.contract) ? { contract: String(p.contract) } : {}),
  since,
})

function bumpView(s: OrganizationState, org: string) {
  s.views[org] = { ...(s.views[org] ?? { revealed: 0 }) }
  return s.views[org]!
}

/** 開局就在的組織（world.start.modules.organization.members）：對不到組織、職位的略過（checkData 回報），同一個組織只算第一筆 */
function initState(world: World, state: GameState): OrganizationState {
  const members: Member[] = []
  for (const { org, pos, contract } of startMembers(world)) if (!members.some((m) => m.org === org.id)) members.push(memberFrom(memberPayload(org, pos, pos.title, contract), state.time))
  return { ...emptyState(), members }
}

const events: GameModule<OrganizationState>['events'] = {
  org_joined: {
    reduce(state: Sink, e: GameEvent) {
      const s = slice(state)
      const m = memberFrom(e.payload, e.at)
      s.members = [...s.members.filter((x) => x.org !== m.org), m]
    },
    summary: (e, ctx) => joinedText(ctx, e.payload),
    notice(e, ctx, told) {
      if (!told) return null
      const org = orgById(ctx, String(e.payload.org))
      const pos = org && positionOf(org, String(e.payload.position))
      return `主角${joinedText(ctx, e.payload)}${pos ? paren(payOf(ctx, org!, pos)) : ''}。`
    },
    icon: 'briefcase',
    importance: 4,
    undo: true,
  },
  position_changed: {
    reduce(state: Sink, e: GameEvent) {
      const s = slice(state)
      const p = e.payload
      const old = s.members.find((x) => x.org === p.org)
      const next = memberFrom(p, e.at)
      if (!old) {
        s.members = [...s.members, next]
        return
      }
      const moved = old.position !== next.position || old.title !== next.title
      if (moved) closeMember(s, old, e.at)
      s.members = s.members.map((x) => (x.org === next.org ? { ...next, ...(next.contract || !old.contract ? {} : { contract: old.contract }), since: moved ? e.at : old.since } : x))
    },
    summary: (e, ctx) => (e.payload.renewed === true ? null : `在${orgById(ctx, String(e.payload.org))?.name ?? String(e.payload.org)}改當${String(e.payload.title)}`),
    icon: 'briefcase',
    importance: 4,
    undo: true,
  },
  org_left: {
    reduce(state: Sink, e: GameEvent) {
      const s = slice(state)
      const old = s.members.find((x) => x.org === e.payload.org)
      if (!old) return
      closeMember(s, old, e.at)
      s.members = s.members.filter((x) => x.org !== old.org)
    },
    summary: (e, ctx) => `離開了${orgById(ctx, String(e.payload.org))?.name ?? String(e.payload.org)}`,
    icon: 'briefcase',
    importance: 4,
    undo: true,
  },
  org_event: {
    reduce(state: Sink, e: GameEvent) {
      const s = slice(state)
      const key = `${String(e.payload.org)}:${String(e.payload.entry)}`
      s.seen[key] = { count: (s.seen[key]?.count ?? 0) + 1, last: e.at }
    },
  },
  org_accepted: {
    reduce: () => {},
    summary: (e, ctx) => `答應了：${askOf(ctx, e.payload.entry)}`,
    icon: 'briefcase',
    undo: true,
  },
  org_declined: {
    reduce(state: Sink, e: GameEvent) {
      const s = slice(state)
      const p = e.payload
      s.cold = s.cold.filter((c) => c.until > e.at)
      if (typeof p.factor === 'number' && typeof p.until === 'number') s.cold.push({ org: String(p.org), factor: p.factor, until: p.until, why: String(p.why) })
    },
    summary: (e) => String(e.payload.why),
    icon: 'close',
    undo: true,
  },
  impression_noted: {
    reduce(state: Sink, e: GameEvent) {
      const s = slice(state)
      const v = bumpView(s, String(e.payload.org))
      const text = str(e.payload.text)
      if (text) v.impression = text
      else delete v.impression
    },
    summary: (e, ctx) => (str(e.payload.text) ? `對${orgById(ctx, String(e.payload.org))?.name ?? String(e.payload.org)}的印象：${String(e.payload.text)}` : null),
    icon: 'note',
    undo: (ctx, e) => void ctx.emit('impression_noted', { org: e.payload.org, text: str(e.payload.previous) }),
  },
  insight_gained: {
    reduce(state: Sink, e: GameEvent) {
      const s = slice(state)
      const v = bumpView(s, String(e.payload.org))
      v.revealed = Math.min(100, Math.max(0, v.revealed + Number(e.payload.amount)))
    },
    summary: (e, ctx) => (str(e.payload.note) ? `看清了${orgById(ctx, String(e.payload.org))?.name ?? String(e.payload.org)}一點：${String(e.payload.note)}` : null),
    icon: 'eye',
    undo: (ctx, e) => void ctx.emit('insight_gained', { org: e.payload.org, amount: -Number(e.payload.amount), reason: 'undo' }),
    canUndo: (_ctx, e) => e.payload.reason === 'narrative' && Number(e.payload.amount) > 0,
  },
  ...raidEvents,
}

// ---- 指令 ----

const reject = (reason: string) => ({ ok: false as const, severity: 'reject' as const, reason })

/** 送合約邀約（應徵、換職位、機會）：事實寫在呼叫的地方 */
function offerContract(ctx: ModuleContext, org: OrgDef, pos: PositionDef & { contract: string }, title: string) {
  ctx.dispatch('offer_contract', offerParams(ctx, org, pos, title))
}

/** 故事寫主角被錄用了（occupation 的 note_job 送的）：'signed' 簽了、'agreed' 答應了、'hired' 還沒回答 */
const storyOf = (p: Record<string, unknown>) => (p.story === 'signed' || p.story === 'agreed' || p.story === 'hired' ? p.story : undefined)

const signDraft = (ctx: ModuleContext, org: OrgDef, pos: PositionDef & { contract: string }) =>
  ctx.query<ConfirmationDraft | null>('contract.signDraft', offerParams(ctx, org, pos, pos.title)) ?? null

/**
 * 要簽約的職位：還沒有邀約就送一份，再接 sign_contract。簽了的直接成立；沒提到簽的出卡讓玩家簽（條款還沒看過，不替他簽）。
 * 只是錄取、邀約早就在的不再出卡
 */
function hiredByStory(ctx: ModuleContext, org: OrgDef, pos: PositionDef & { contract: string }, story: 'signed' | 'agreed' | 'hired', out: Resolution) {
  // 玩家這一輪回絕了這一份：不要就是不要
  const no = ctx.state.events.some((e) => e.turn === ctx.state.turn && e.type === 'offer_declined' && isObj(e.payload.offer) && e.payload.offer.party === org.id && e.payload.offer.template === pos.contract)
  if (no) return
  const open = (ctx.query<{ party: string; template: string; renews?: string }[]>('contract.offers') ?? []).some((o) => o.party === org.id && o.template === pos.contract && !o.renews)
  if (!open) offerContract(ctx, org, pos, pos.title)
  if (open && story === 'hired') return
  if (story !== 'signed') out.facts.push(`${org.name}拿出了${pos.title}的合約，等你簽`)
  ctx.dispatch('sign_contract', { party: org.id, template: pos.contract })
}

function applyJob(ctx: ModuleContext, params: Record<string, unknown>, out: Resolution) {
  const t = applyTarget(ctx, params)
  if ('reason' in t) throw new Error(t.reason)
  if ('elsewhere' in t) {
    const went = `去${t.elsewhere}應徵`
    out.facts.push(went)
    out.hooks.push({ ai: `${went}；對方怎麼回答、職稱、薪水、上班的日子由正文寫清楚`, player: went })
    return
  }
  const org = t.org
  const story = storyOf(params)
  const pos = story ? storyPosition(org, params.position)! : hireOf(org)!
  if (needsContract(ctx, pos)) {
    if (story) return hiredByStory(ctx, org, pos, story, out)
    offerContract(ctx, org, pos, pos.title)
    out.facts.push(`向${org.name}應徵${pos.title}`)
    return
  }
  ctx.emit('org_joined', memberPayload(org, pos, pos.title))
  out.facts.push(joinedText(ctx, { org: org.id, title: pos.title }))
}

/** 故事寫的職稱對得上的職位，不然是招人的那一個 */
const storyPosition = (org: OrgDef, ref: unknown): PositionDef | undefined => findPosition(org, ref) ?? hireOf(org)

/** 應徵上就直接加入時的那一張草稿（重大決定）；沒在招人、要簽約、已經在那裡的是 null */
function joinDraft(ctx: ModuleContext, org: OrgDef, pos = hireOf(org)): ConfirmationDraft | null {
  if (!pos || memberOf(ctx, org.id) || needsContract(ctx, pos)) return null
  return { title: `到${org.name}當${pos.title}`, summary: `應徵${org.name}的${pos.title}，直接加入`, consequences: [`成為${org.name}的${pos.title}${paren(payOf(ctx, org, pos))}`] }
}

function changePosition(ctx: ModuleContext, params: Record<string, unknown>, out: Resolution) {
  const org = findOrg(ctx, params.org)!
  const m = memberOf(ctx, org.id)!
  const def = findPosition(org, params.position)
  const given = clean(params.title, NOTE_MAX)
  if (def) {
    const title = given || def.title
    if (needsContract(ctx, def) && contractOf(ctx, m.contract)?.template !== def.contract) {
      offerContract(ctx, org, def, title)
      out.facts.push(`${org.name}拿出了${title}的合約`)
      return
    }
    ctx.emit('position_changed', memberPayload(org, def, title, m.contract))
    out.facts.push(`在${org.name}的職位改為${title}`)
    return
  }
  // 沒有資料的職位：敘事的升遷或新名稱（08 §5.1），職業沿用
  const title = given || clean(params.position, NOTE_MAX)
  ctx.emit('position_changed', { org: org.id, title, occupation: m.occupation, backstage: m.backstage, ...(m.contract ? { contract: m.contract } : {}) })
  out.facts.push(`在${org.name}的職位改為${title}`)
}

function askLevel(ctx: ModuleContext, org: OrgDef): DeclineKey {
  return declineKeyOf(cultureFor(ctx, org))
}

function askTarget(ctx: ModuleContext, params: Record<string, unknown>): { org: OrgDef; ev: OrgEventDef } | { reason: string } {
  const org = findOrg(ctx, params.org)
  if (!org) return { reason: '沒有這個組織' }
  const ev = dataOf(ctx.world).events.find((e) => e.id === str(params.entry))
  if (!ev || ev.kind === 'incident' || !ev.ask) return { reason: '沒有這個要求' }
  return { org, ev }
}

/** leave_job 寫的不是任何組織時：指的是哪一份故事工作（occupation）。all 含這一輪已經結束的 */
function storyQuit(ctx: ModuleContext, ref: unknown) {
  const all = ctx.query<{ id: string; name: string; gone?: true }[]>('occupation.quitting', ref) ?? []
  return { all, live: all.filter((j) => !j.gone) }
}

const commands: GameModule<OrganizationState>['commands'] = [
  {
    type: 'apply_job',
    tier: 1,
    label: '應徵',
    description: '主角去應徵一個地方的工作（組織開出的職位；結果是一份合約的邀約，或直接加入）',
    // system：occupation 的 note_job 記到「主角答應了」、而那裡不用簽約時送（ADR 0068）
    sources: ['ui', 'intent', 'system'],
    params: { org: '組織的 id 或名稱（見狀態區；省略：這裡的組織）' },
    validate(ctx, cmd) {
      const t = applyTarget(ctx, cmd.params)
      return 'reason' in t ? reject(t.reason) : { ok: true }
    },
    plausibility(ctx, cmd) {
      const t = applyTarget(ctx, cmd.params)
      if ('reason' in t) return reject(t.reason)
      if ('elsewhere' in t) return { ok: true }
      if (memberOf(ctx, t.org.id)) return reject(`主角已經在${t.org.name}工作`)
      if (!hireOf(t.org)) return reject(`${t.org.name}現在沒有在招人`)
      return { ok: true }
    },
    // 職位沒有合約範本時應徵就是加入：重大決定；有範本時只是拿到邀約（簽約才是決定）
    confirm(ctx, cmd) {
      const t = applyTarget(ctx, cmd.params)
      if (!('org' in t)) return null
      const pos = storyOf(cmd.params) ? storyPosition(t.org, cmd.params.position) : hireOf(t.org)
      // 正文寫簽了：這個指令就是那個決定，接著的 sign_contract 不再問
      if (pos && needsContract(ctx, pos) && cmd.params.story === 'signed') return signDraft(ctx, t.org, pos)
      const draft = joinDraft(ctx, t.org, pos)
      // 正文寫錄取、主角還沒回答：出卡問（ADR 0063）
      if (!draft || cmd.params.story !== 'hired') return draft
      return { ...draft, card: true, confirmLabel: '答應', declineLabel: '不去', unanswered: `不回答也可以：之後應徵${t.org.name}一樣能加入` }
    },
    resolve: (ctx, cmd, out) => applyJob(ctx, cmd.params, out),
  },
  {
    type: 'change_position',
    group: 'deals',
    tier: 1,
    label: '換職位',
    description: '主角在組織裡換職位（升遷、調職、換跑道）；資料裡有的職位要簽那個職位的合約，敘事給的新職稱直接改',
    sources: ['ui', 'intent', 'extraction'],
    params: { org: '組織的 id 或名稱', position: '職位的 id 或名稱（見狀態區；沒有資料的新職稱寫在 title）', title: '新的職稱（可省略）' },
    validate(ctx, cmd) {
      const org = findOrg(ctx, cmd.params.org)
      if (!org) return reject('沒有這個組織')
      if (!memberOf(ctx, org.id)) return reject(`主角不在${org.name}工作`)
      if (!str(cmd.params.position) && !str(cmd.params.title)) return reject('要寫新的職位')
      return { ok: true }
    },
    plausibility(ctx, cmd) {
      const org = findOrg(ctx, cmd.params.org)
      const m = org && memberOf(ctx, org.id)
      const def = org && findPosition(org, cmd.params.position)
      if (m && def && m.position === def.id && !str(cmd.params.title)) return moot(`主角已經是${org!.name}的${m.title}`)
      return { ok: true }
    },
    confirm(ctx, cmd) {
      const org = findOrg(ctx, cmd.params.org)
      const m = org && memberOf(ctx, org.id)
      if (!org || !m) return null
      const def = findPosition(org, cmd.params.position)
      const title = clean(cmd.params.title, NOTE_MAX) || def?.title || clean(cmd.params.position, NOTE_MAX)
      const consequences: string[] = [`職位從${m.title}改為${title}${paren(def ? payOf(ctx, org, def) : null)}`]
      if (needsContract(ctx, def) && contractOf(ctx, m.contract)?.template !== def.contract) consequences.push('要簽新的合約')
      return { title: `在${org.name}改當${title}`, summary: `主角在${org.name}從${m.title}換成${title}`, consequences, ...(m.title === title ? { standing: true } : {}) }
    },
    resolve: (ctx, cmd, out) => changePosition(ctx, cmd.params, out),
  },
  {
    type: 'leave_job',
    group: 'deals',
    tier: 1,
    label: '離職',
    description: '主角離開一個組織（辭職）；有生效中的合約要先解約',
    sources: ['ui', 'intent', 'extraction'],
    // 和 quit_job 一樣先執行：先結清，正文又記的那筆 earn 才擋得掉
    early: true,
    params: { org: '組織的 id 或名稱' },
    validate(ctx, cmd) {
      const org = findOrg(ctx, cmd.params.org)
      if (!org) {
        const story = storyQuit(ctx, cmd.params.org)
        if (!story.all.length) return reject('沒有這個組織')
        if (story.live.length > 1) return reject(`有好幾份工作對得上，分不出要辭哪一份：${story.live.map((j) => j.name).join('、')}`)
        return { ok: true }
      }
      const m = memberOf(ctx, org.id)
      // 玩家打字說不去還沒加入的那一家：交給 quit_job 回絕
      if (!m) return cmd.source === 'intent' && ctx.has('occupation') ? { ok: true } : reject(`主角不在${org.name}工作`)
      if (contractOf(ctx, m.contract)?.status === 'active') return reject(`和${org.name}還有合約：要先解約`)
      return { ok: true }
    },
    confirm(ctx, cmd) {
      const org = findOrg(ctx, cmd.params.org)
      const m = org && memberOf(ctx, org.id)
      if (!org) {
        // 故事工作：玩家說的由 quit_job 問；正文寫的在這裡就是那個決定，標題和 quit_job 的一樣
        const job = cmd.source === 'extraction' ? storyQuit(ctx, cmd.params.org).live[0] : undefined
        if (!job) return null
        return { title: `辭掉${job.name}的工作`, summary: `主角辭掉${job.name}的工作` }
      }
      if (!m) return null
      return { title: `離開${org.name}`, summary: `主角辭去${org.name}的${m.title}`, consequences: [`不再是${org.name}的${m.title}`] }
    },
    resolve(ctx, cmd, out) {
      const org = findOrg(ctx, cmd.params.org)
      if (!org) {
        // 接給 quit_job；這一輪已經結束了的不用再做
        const job = storyQuit(ctx, cmd.params.org).live[0]
        if (job) ctx.dispatch('quit_job', { job: job.id })
        return
      }
      if (!memberOf(ctx, org.id)) return void ctx.dispatch('quit_job', { job: org.id })
      ctx.emit('org_left', { org: org.id, reason: 'player' })
      out.facts.push(`離開了${org.name}`)
    },
  },
  {
    type: 'org_ask',
    tier: 2,
    label: '組織的要求',
    description: '組織向主角提出的要求（頂班、加班、陪客戶）；只有系統用，玩家確認後才執行',
    sources: ['system'],
    params: { org: '組織 id', entry: '事件 id' },
    // 重大決定（決定 D5）：玩家操作引起的連鎖裡 kernel 把它變成確認請求；其他連鎖被拒絕（系統可以施壓，不能替玩家決定）
    validate(ctx, cmd) {
      const t = askTarget(ctx, cmd.params)
      return 'reason' in t ? reject(t.reason) : { ok: true }
    },
    confirm(ctx, cmd) {
      const t = askTarget(ctx, cmd.params)
      if ('reason' in t) return null
      const { org, ev } = t
      const consequences: string[] = []
      // 升級的拒絕有後果（依文化）；機會的拒絕沒有（使用者決定 3），也寫出來，讓玩家兩邊都看得到再選
      consequences.push(`拒絕的話：${ev.kind === 'escalation' ? dataOf(ctx.world).decline[askLevel(ctx, org)].text : '這次就算了'}`)
      const offer = ev.offer && positionOf(org, ev.offer.position)
      if (offer) consequences.push(needsContract(ctx, offer) ? `答應的話：會拿到${offer.title}的合約` : `答應的話：職位會改為${offer.title}`)
      return { title: ev.ask!, summary: ev.text, consequences }
    },
    resolve(ctx, cmd, out) {
      const { org, ev } = askTarget(ctx, cmd.params) as { org: OrgDef; ev: OrgEventDef }
      ctx.emit('org_accepted', { org: org.id, entry: ev.id })
      out.facts.push(`答應了：${ev.ask}`)
      out.hooks.push({ ai: `主角答應了${ev.ask}`, player: `答應了：${ev.ask}` })
      const offer = ev.offer && positionOf(org, ev.offer.position)
      if (!offer) return
      const m = memberOf(ctx, org.id)
      if (needsContract(ctx, offer)) offerContract(ctx, org, offer, offer.title)
      else if (m) ctx.emit('position_changed', memberPayload(org, offer, offer.title, m.contract))
    },
    // 拒絕：機會沒有後果；升級依文化三檔。不改職位、不送別的重大決定（INV-65）。沒回答（作廢）kernel 不呼叫這裡
    declined(ctx, cmd, out) {
      const t = askTarget(ctx, cmd.params)
      if ('reason' in t) return
      const { org, ev } = t
      if (ev.kind === 'opportunity') {
        ctx.emit('org_declined', { org: org.id, entry: ev.id, level: 'none', why: `推掉了：${ev.ask}` })
        out.facts.push(`推掉了：${ev.ask}`)
        return
      }
      const level = askLevel(ctx, org)
      const d = dataOf(ctx.world).decline[level]
      const cold = d.factor !== undefined && d.days !== undefined
      ctx.emit('org_declined', {
        org: org.id,
        entry: ev.id,
        level,
        ...(cold ? { factor: d.factor, until: ctx.state.time + d.days! * MINUTES_PER_DAY } : {}),
        why: d.text,
      })
      out.facts.push(d.text)
      out.hooks.push({ ai: `主角拒絕了${ev.ask}：${d.text}`, player: d.text })
      if (d.stress && ctx.has('body')) ctx.dispatch('modify_stress', { delta: d.stress, reason: `拒絕了${ev.ask}` })
    },
  },
  {
    type: 'note_impression',
    tier: 2,
    label: '記下印象',
    description: '主角對一個組織的看法（一句話）；換新的看法就蓋掉舊的',
    sources: ['intent', 'extraction', 'system', 'director'],
    params: { org: '組織的 id 或名稱', text: `主角對這個組織的看法（${IMPRESSION_MAX} 字內）` },
    validate(ctx, cmd) {
      if (!findOrg(ctx, cmd.params.org)) return reject('沒有這個組織')
      return clean(cmd.params.text, IMPRESSION_MAX) ? { ok: true } : reject('印象要有內容')
    },
    resolve(ctx, cmd) {
      const org = findOrg(ctx, cmd.params.org)!
      const previous = viewOf(ctx, org.id).impression
      ctx.emit('impression_noted', { org: org.id, text: clean(cmd.params.text, IMPRESSION_MAX), ...(previous ? { previous } : {}) })
    },
  },
  {
    type: 'note_insight',
    tier: 2,
    label: '看清組織',
    description: '主角看清了一個組織的一點底細（細讀附件、看到別人的下場、同事交心）',
    sources: ['extraction', 'system', 'director'],
    params: { org: '組織的 id 或名稱', note: `看清了什麼（${NOTE_MAX} 字內，可省略）` },
    validate: (ctx, cmd) => (findOrg(ctx, cmd.params.org) ? { ok: true } : reject('沒有這個組織')),
    resolve(ctx, cmd) {
      const org = findOrg(ctx, cmd.params.org)!
      const note = clean(cmd.params.note, NOTE_MAX)
      const amount = Math.min(INSIGHT_STEP, 100 - viewOf(ctx, org.id).revealed)
      ctx.emit('insight_gained', { org: org.id, amount, reason: 'narrative', ...(note ? { note } : {}) })
    },
  },
  setHeat,
]

// ---- 訂閱 ----

const subscribe: GameModule<OrganizationState>['subscribe'] = [
  {
    id: 'organization.contract_signed',
    events: ['contract_signed'],
    run(ctx, e) {
      const c = e.payload.contract
      if (!isObj(c)) return
      const org = orgById(ctx, str(c.party))
      const pos = org && positionOf(org, str(c.position))
      if (!org || !pos) return
      const title = str(c.positionTitle) || pos.title
      const m = memberOf(ctx, org.id)
      const payload = memberPayload(org, pos, title, str(c.id) || undefined)
      if (!m) ctx.emit('org_joined', payload)
      else ctx.emit('position_changed', { ...payload, ...(m.position === pos.id && m.title === title ? { renewed: true } : {}) })
    },
  },
  {
    id: 'organization.contract_ended',
    events: ['contract_ended'],
    run(ctx, e) {
      if (e.payload.reason === 'replaced') return
      const m = stateOf(ctx).members.find((x) => x.contract === e.payload.id)
      if (m) ctx.emit('org_left', { org: m.org, reason: String(e.payload.reason ?? 'ended') })
    },
  },
  {
    id: 'organization.shift_worked',
    events: ['shift_worked'],
    run(ctx, e) {
      const org = orgById(ctx, str(e.payload.org))
      const m = org && memberOf(ctx, org.id)
      if (!org || !m) return
      const rate = (0.5 + cultureFor(ctx, org).transparency / 100) * (m.backstage ? 2 : 1)
      const at = (minutes: number) => Math.round((minutes / 60) * rate)
      const minutes = Number(e.payload.minutes)
      let gain = Math.max(1, at(minutes))
      // 半小時一步上的（帶 steps；直播這類一段一段送的）照累計的分鐘算：切成幾段和一次上完一樣快，不是每段各進位、各保底
      if (e.payload.steps) {
        const total = ctx.state.events.reduce((n, x) => n + (x.type === 'shift_worked' && x.payload.steps && x.payload.org === org.id && x.seq <= e.seq ? Number(x.payload.minutes) : 0), 0)
        gain = at(total) - at(total - minutes)
      }
      const amount = Math.min(gain, 100 - viewOf(ctx, org.id).revealed)
      if (amount > 0) ctx.emit('insight_gained', { org: org.id, amount, reason: 'shift' })
    },
  },
  {
    id: 'organization.shift_interrupted',
    events: ['shift_interrupted'],
    run(ctx, e, out) {
      if (e.payload.module !== 'organization') return
      const org = orgById(ctx, str(e.payload.org))
      if (e.payload.entry === RAID_ENTRY) {
        const m = org && memberOf(ctx, org.id)
        if (org && m) raided(ctx, org, m, out)
        return
      }
      const ev = dataOf(ctx.world).events.find((x) => x.id === e.payload.entry)
      if (!org || !ev || !memberOf(ctx, org.id)) return
      if (ev.kind !== 'incident') {
        ctx.emit('org_event', { org: org.id, entry: ev.id, kind: ev.kind })
        ctx.dispatch('org_ask', { org: org.id, entry: ev.id })
        return
      }
      const severity = ctx.rng.weighted<DeclineKey>([
        { value: 'light', weight: 0.6 },
        { value: 'medium', weight: 0.3 },
        { value: 'heavy', weight: 0.1 },
      ])!
      ctx.emit('org_event', { org: org.id, entry: ev.id, kind: ev.kind, severity })
      const protection = cultureFor(ctx, org).protection
      const backing = protection >= 60 ? '有人會出面處理' : protection < 30 ? '沒有人會替主角出頭' : '看情況'
      out.hooks.push({ ai: `嚴重程度：${SEVERITY_TEXT[severity]}；${backing}`, player: ev.text })
      // 技能的加成：應對越好，壓力越少
      const stress = Math.round(dataOf(ctx.world).incident[severity] * (1 - poiseOf(ctx)))
      if (stress > 0 && ctx.has('body')) ctx.dispatch('modify_stress', { delta: stress, reason: ev.text })
    },
  },
]

// ---- 貢獻 ----

const contributes: GameModule<OrganizationState>['contributes'] = {
  /** 現在的職位：正文回頭提到時不再記一次（ADR 0068） */
  standing: (ctx) => stateOf(ctx).members.map((m) => ({ id: m.org, what: m.title, who: orgById(ctx, m.org)?.name ?? m.org })),
  /** 動態的新聞：組織事件每發生一次一句（M9-feed §2；收的一方照 id 只收一次） */
  feedNews(ctx, arg: unknown) {
    const since = Number((arg as { since?: number } | undefined)?.since ?? 0)
    const { seen } = stateOf(ctx)
    const happened = dataOf(ctx.world).orgs.flatMap((org) =>
      dataOf(ctx.world).events.flatMap((ev) => {
        const s = seen[`${org.id}:${ev.id}`]
        return s && s.last >= since ? [{ id: `org:${org.id}:${ev.id}:${s.last}`, text: NEWS_TEXT[ev.kind](org.name) }] : []
      }),
    )
    return [...happened, ...raidNews(ctx, since)]
  },
  jobs(ctx) {
    return stateOf(ctx).members.flatMap((m) => {
      const org = orgById(ctx, m.org)
      if (!org) return []
      const pay = positionOf(org, m.position)?.pay
      return [{ key: org.id, title: m.title, occupation: m.occupation, workplace: org.location, org: org.id, orgName: org.name, ...(m.position ? { position: m.position } : {}), ...(m.contract ? { contract: m.contract } : {}), ...(pay ? { pay } : {}) }]
    })
  },
  shiftRisks(ctx, job: unknown) {
    const org = isObj(job) ? orgById(ctx, str(job.org)) : undefined
    const m = org && memberOf(ctx, org.id)
    if (!org || !m) return null
    const risks = dataOf(ctx.world)
      .events.filter((ev) => eligible(ctx, org, m, ev))
      .map((ev) => ({ id: ev.id, chance: chanceOf(ctx, org, ev), text: ev.text, hook: ev.hook ?? ev.text }))
    // 查緝排在組織事件之後：沒有風聲時擲骰的順序和以前一樣
    return [...risks, ...raidRisk(ctx, org)]
  },
  shiftTerms(ctx, job: unknown) {
    const org = isObj(job) ? str(job.org) : ''
    const live = stateOf(ctx).cold.filter((c) => c.org === org && c.until > ctx.state.time)
    if (!live.length) return null
    return { factor: live.reduce((f, c) => f * c.factor, 1), why: [...new Set(live.map((c) => c.why))].join('、') }
  },
  hoursPass(ctx, locId: unknown) {
    for (const m of stateOf(ctx).members) {
      const org = orgById(ctx, m.org)
      if (org && within(ctx, String(locId), org.location)) return { why: `主角在${org.name}工作` }
    }
    return null
  },
  offerPay(ctx, arg: unknown) {
    const { party, position } = (isObj(arg) ? arg : {}) as { party?: unknown; position?: unknown }
    const org = orgById(ctx, str(party))
    const pos = org && positionOf(org, str(position))
    return org && pos ? payOf(ctx, org, pos) : null
  },
  contractInsight(ctx, party: unknown) {
    const org = orgById(ctx, String(party))
    if (!org) return null
    const s = stateOf(ctx)
    if (!s.members.some((m) => m.org === org.id && m.backstage) && !s.history.some((h) => h.org === org.id && h.backstage)) return null
    return { why: `主角在${org.name}的後台見過這類合約` }
  },
  placeNote(ctx, locId: unknown) {
    const notes: string[] = []
    for (const org of dataOf(ctx.world).orgs) {
      if (org.location !== locId) continue
      const m = memberOf(ctx, org.id)
      if (m) notes.push(`你在這裡當${m.title}`)
      else if (hireOf(org)) notes.push(`在招人：${hireOf(org)!.title}`)
      const heat = heatLabel(ctx, org)
      if (heat) notes.push(`風聲：${heat}`)
    }
    return notes.length ? { text: notes.join('；'), icon: 'briefcase' } : null
  },
}

// ---- 按鈕、面板 ----

/** 應徵按鈕的對象：所在地點的、還不是成員的、在招人的組織 */
const applicable = (ctx: ModuleContext): OrgDef | undefined => orgsHere(ctx).find((o) => !memberOf(ctx, o.id) && hireOf(o))

const actions: ActionDef[] = [
  {
    id: 'organization.apply',
    label: '應徵',
    command: 'apply_job',
    icon: 'briefcase',
    order: 30,
    when: (ctx) => !!applicable(ctx),
    params: (ctx) => ({ org: applicable(ctx)?.id ?? '' }),
    hint(ctx) {
      const org = applicable(ctx)
      const pos = org && hireOf(org)
      return pos ? `應徵${pos.title}` : null
    },
  },
]

function jobsSections(ctx: ModuleContext): PanelSection[] | null {
  const data = dataOf(ctx.world)
  const out: PanelSection[] = []
  for (const m of stateOf(ctx).members) {
    const org = orgById(ctx, m.org)
    if (!org) continue
    const rows: PanelRow[] = [
      { id: 'position', name: org.name, label: '職位', text: m.title, buttons: [{ label: '離職', command: 'leave_job', params: { org: org.id } }] },
      { id: 'impression', label: '印象', text: viewOf(ctx, org.id).impression ?? org.presentedVibe },
    ]
    const staff = staffText(data, org)
    if (staff) rows.push({ id: 'staff', label: '工作人員', text: staff })
    const heat = heatLabel(ctx, org)
    if (heat) rows.push({ id: 'heat', label: '風聲', text: heat })
    out.push({ id: `org:${org.id}`, title: org.name, note: placeName(ctx, org.location), rows })
  }
  return out.length ? out : null
}

// ---- prompt ----

/** 主角是成員、或正在那裡的組織 */
function relevantOrgs(ctx: ModuleContext): OrgDef[] {
  return dataOf(ctx.world).orgs.filter((o) => memberOf(ctx, o.id) || within(ctx, ctx.state.locationId, o.location))
}

function orgBlock(ctx: ModuleContext, org: OrgDef, ids: boolean): string {
  const data = dataOf(ctx.world)
  const lines = [`${org.name}${ids ? `（id：${org.id}）` : ''}（在${placeName(ctx, org.location)}）：${org.description}`.trim()]
  if (org.facade) lines.push(`明面上：${org.facade}`)
  if (seenThrough(ctx, org.id)) {
    const vibe = org.vibe ?? (org.archetype ? data.archetypes[org.archetype]?.vibe : undefined)
    if (vibe) lines.push(`真實的樣子：${vibe}`)
    if (org.trueBusiness) lines.push(`實際在做：${org.trueBusiness}`)
  } else if (org.presentedVibe) lines.push(`給人的感覺：${org.presentedVibe}`)
  const staff = staffText(data, org)
  if (staff) lines.push(`工作人員：${staff}`)
  const m = memberOf(ctx, org.id)
  if (m) lines.push(`主角：${m.title}`)
  // 還沒到職時正文也要知道開出的薪水，不然問薪水只能自己編（AI-112）
  else if (hireOf(org)) lines.push(`在招人：${hireOf(org)!.title}${paren(payOf(ctx, org, hireOf(org)!))}`)
  const impression = viewOf(ctx, org.id).impression
  if (impression) lines.push(`主角的印象：${impression}`)
  if (ids) lines.push(`職位：${org.positions.map((p) => `${p.title}（${p.id}）`).join('、')}`)
  for (const p of org.policies ?? []) lines.push(`內規：${p}`)
  const heat = heatLabel(ctx, org)
  if (heat) lines.push(`這裡的風聲：${heat}`)
  return lines.join('\n')
}

const stateText = (ids: boolean) => (ctx: ModuleContext) => {
  const orgs = relevantOrgs(ctx)
  return orgs.length ? orgs.map((o) => orgBlock(ctx, o, ids)).join('\n\n') : null
}

/** story：主角有故事工作或邀約（它們不是組織，辭職用另一個指令） */
const intentText = (story: boolean) =>
  '玩家說去應徵、投履歷 → apply_job（org 寫狀態區的組織 id 或名稱，在那裡時可以省略）。狀態區沒有的店也可以應徵，org 寫店名。玩家說換職位、升職、轉去別的職位 → change_position；' +
  `說辭職、離開 → leave_job${story ? '（故事裡的店不是組織，辭那份用 quit_job）' : ''}。` +
  '組織提出的要求（頂班、加班、邀約）由引擎在上班時提出，不要替玩家答應或拒絕。'

const JOB_HINT = '主角換了職位用 change_position，離開組織用 leave_job。'
const EXTRACTION_TEXT =
  '正文寫到主角對一個組織有了看法時用 note_impression（一句話，例：「氣氛很好，但每個人都在看時間」）；寫到主角看清了組織的一點底細（細讀附件、看到別人的下場、同事私下說的事）時用 note_insight（note 寫看清了什麼，例：「前任助理是被逼走的」）。' +
  '第一次走進一個組織、被拒絕後受到的對待、同事私下說的事，都該記（不用等到有很深的感受）。' +
  JOB_HINT

// ---- 模組 ----

export const organizationModule: GameModule<OrganizationState> = {
  id: ORGANIZATION_ID,
  name: '組織',
  tier: 'common',
  chapter: '08 章',
  dependencies: ['core.space', 'core.time'],
  initState,
  checkData: (world) => organizationDataProblems(world),
  events,
  commands,
  subscribe,
  contributes,
  actions: [...actions, releaseAction],
  switches: [raidSwitch],
  tabs: [{ id: 'work', title: '工作', icon: 'briefcase', order: 25 }],
  panels: [{ id: 'organization.jobs', title: '組織', icon: 'briefcase', order: 10, tab: 'work', when: (ctx) => stateOf(ctx).members.length > 0, render: jobsSections }],
  prompt: [
    { id: 'organization.state', title: '組織', placement: 'state', tasks: ['narration'], order: 41, render: stateText(false) },
    { id: 'organization.state.ids', title: '組織', placement: 'state', tasks: ['intent', 'extraction'], order: 41, render: stateText(true) },
    { id: 'organization.intent', title: '組織', placement: 'setting', tasks: ['intent'], order: 41, render: (ctx) => (dataOf(ctx.world).orgs.length ? intentText(ctx.query<boolean>('occupation.hasStory') === true) : null) },
    ...raidPrompt(relevantOrgs),
  ],
  extraction: [
    { id: 'organization', segment: 'events', text: EXTRACTION_TEXT, grouped: EXTRACTION_TEXT.replace(JOB_HINT, '') },
    { id: 'organization.position', segment: 'events', group: 'deals', text: '', grouped: JOB_HINT },
  ],
  queries: {
    /** (id、名稱或別名) → OrgDef 複本或 null */
    get: (ctx, ref) => structuredClone(findOrg(ctx, ref) ?? null),
    /** () → 所有組織 id */
    all: (ctx) => dataOf(ctx.world).orgs.map((o) => o.id),
    /** () → Member[] 複本 */
    members: (ctx) => structuredClone(stateOf(ctx).members),
    /** (組織) → Member 複本或 null */
    memberOf: (ctx, ref) => {
      const org = findOrg(ctx, ref)
      return structuredClone((org && memberOf(ctx, org.id)) ?? null)
    },
    /** (組織) → Culture（給引擎與測試；不給 prompt、不給面板，INV-66）或 null */
    culture: (ctx, ref) => {
      const org = findOrg(ctx, ref)
      return org ? cultureFor(ctx, org) : null
    },
    /** (組織) → 升級壓力或 null */
    pressure: (ctx, ref) => {
      const org = findOrg(ctx, ref)
      return org ? pressureOf(cultureFor(ctx, org)) : null
    },
    /** (組織) → { tilt, transparency }（合約條件）或 null */
    terms: (ctx, ref) => {
      const org = findOrg(ctx, ref)
      return org ? termsFor(ctx, org) : null
    },
    /** (組織) → { title, functions }[]（工作人員） */
    staff: (ctx, ref) => {
      const org = findOrg(ctx, ref)
      return org ? staffOf(dataOf(ctx.world), org) : []
    },
    /** (組織) → { impression?, revealed, seenThrough } */
    view: (ctx, ref) => {
      const org = findOrg(ctx, ref)
      return org ? { ...viewOf(ctx, org.id), seenThrough: seenThrough(ctx, org.id) } : null
    },
    /**
     * ({ org, title, signed }) → 故事寫主角被錄用時那個職位要怎麼記，或 null（不招人、已經在那裡）：
     * contract 要不要簽約；draft：直接入職（和 apply_job 同一個標題）或簽了約（和 sign_contract 同一個標題）的草稿
     */
    hiring: (ctx, arg) => {
      const a = arg as { org: string; title?: string; signed?: boolean }
      const org = findOrg(ctx, a.org)
      const pos = org && storyPosition(org, a.title)
      if (!org || !pos || memberOf(ctx, org.id)) return null
      if (needsContract(ctx, pos)) return { position: pos.id, contract: true, draft: a.signed ? signDraft(ctx, org, pos) : null }
      return { position: pos.id, contract: false, draft: joinDraft(ctx, org, pos) }
    },
    /** (地點) → 在那裡（含下層）的組織 id */
    at: (ctx, loc) => dataOf(ctx.world).orgs.filter((o) => within(ctx, String(loc), o.location)).map((o) => o.id),
    /** (組織) → 給人看的風聲（「中」）；沒有風聲、開關關掉時是 null */
    heat: (ctx, ref) => {
      const org = findOrg(ctx, ref)
      return (org && heatLabel(ctx, org)) ?? null
    },
  },
}
