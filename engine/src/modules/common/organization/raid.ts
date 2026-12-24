// 風聲與查緝（13 章 §1；ADR 0054；dev/work/M9-heat.md）。
//
// - 組織的資料寫 heat 才有風聲；set_heat 只是有期限的改動。開關 organization.raid 關掉時：不擲、不顯示、提示詞改送 H2。
// - 在有風聲的組織上班多一個中斷候選（排在組織事件之後）；中了抽沒事、罰款、被帶走，之後那裡降到低。
// - 被帶走掛有期限的狀態，資料寫了留置的地點就移過去（只花路上的時間）；玩家可以照過，或按「等到出來」。
// - 文字（場面、標籤、經歷）來自世界資料；不寫規避的方法、不引用法條。

import type { ActionDef, CommandHandler, GameEvent, ModuleContext, PromptFragment, Resolution, SwitchDef, GameModule } from '../../../kernel'
import { MINUTES_PER_DAY, nameKey } from '../../../kernel'
import { dataOf, findOrg, ORGANIZATION_ID, RAID_ENTRY } from './data'
import { HEATS, type Heat, type Member, type OrganizationState, type OrgDef, type RaidData } from './types'

export const RAID_SWITCH = 'organization.raid'
const HEAT_DAYS = 14
const HEAT_DAYS_MAX = 90

export const raidSwitch: SwitchDef = {
  id: RAID_SWITCH,
  label: '有人來查場子',
  hint: '在風聲緊的地方上班，可能遇到臨檢。關掉後不會發生，正文也不會主動安排。',
  default: true,
}

const stateOf = (ctx: ModuleContext) => ctx.slice<OrganizationState>(ORGANIZATION_ID)
const slice = (state: { modules: Record<string, unknown> }) => state.modules[ORGANIZATION_ID] as OrganizationState

/** 這個組織現在的風聲（不看開關）；沒有風聲的組織、沒有查緝資料時 undefined */
function heatOf(ctx: ModuleContext, org: OrgDef): Heat | undefined {
  if (!org.heat || !dataOf(ctx.world).raid) return undefined
  const set = stateOf(ctx)?.heat?.[org.id]
  return set && set.until > ctx.state.time ? set.level : org.heat
}

/** 給玩家與正文看的風聲（「中」）；開關關掉時沒有 */
export function heatLabel(ctx: ModuleContext, org: OrgDef): string | undefined {
  const level = ctx.isOn(RAID_SWITCH) ? heatOf(ctx, org) : undefined
  return level && dataOf(ctx.world).raid!.levels[level].label
}

// ---- 中斷 ----

/** shiftRisks 多的那一項；沒有風聲、開關關掉時沒有 */
export function raidRisk(ctx: ModuleContext, org: OrgDef): { id: string; chance: number; text: string }[] {
  const level = ctx.isOn(RAID_SWITCH) ? heatOf(ctx, org) : undefined
  const raid = dataOf(ctx.world).raid
  return level && raid ? [{ id: RAID_ENTRY, chance: raid.levels[level].chance, text: raid.text }] : []
}

/** 應對的加成（ADR 0053）：沒有 skills、不是 0–1 的數當 0 */
export function poiseOf(ctx: ModuleContext): number {
  const skill = ctx.query<unknown>('skills.bonus', 'poise')
  return typeof skill === 'number' && skill > 0 && skill <= 1 ? skill : 0
}

export function raided(ctx: ModuleContext, org: OrgDef, member: Member, out: Resolution): void {
  const raid = dataOf(ctx.world).raid
  const level = heatOf(ctx, org)
  if (!raid || !level) return
  const b = poiseOf(ctx)
  const [clear, fine, held] = raid.levels[level].weights
  // 後勤一定沒事；應對越好，罰款與被帶走的份量越輕，差額算沒事
  const outcome = member.backstage
    ? 'clear'
    : (ctx.rng.weighted<'clear' | 'fine' | 'held'>([
        { value: 'clear', weight: clear + (fine + held) * b },
        { value: 'fine', weight: fine * (1 - b) },
        { value: 'held', weight: held * (1 - b) },
      ]) ?? 'clear')
  const amount = outcome === 'fine' ? ctx.rng.int(...raid.levels[level].fine) : 0
  const days = outcome === 'held' ? ctx.rng.int(...raid.held.days) : 0
  ctx.emit('org_raided', { org: org.id, outcome, ...(amount ? { amount } : {}), ...(days ? { days } : {}) })
  const money = ctx.query<string>('economy.format', amount) ?? `${amount} 元`
  out.hooks.push({ ai: raid.hooks[outcome].replaceAll('{amount}', money).replaceAll('{days}', String(days)), player: raid.text })
  if (amount && ctx.has('economy')) ctx.dispatch('charge', { amount, what: '罰款', order: 'fine' })
  const stress = Math.round(raid.stress[outcome === 'clear' ? 0 : outcome === 'fine' ? 1 : 2] * (1 - b))
  if (stress > 0 && ctx.has('body')) ctx.dispatch('modify_stress', { delta: stress, reason: raid.text })
  if (outcome === 'held') {
    // 人被帶走了：進行中的場景（直播）到此為止
    if (ctx.scene.current) ctx.scene.exit('被帶走了')
    if (ctx.has('body')) {
      const { tag, description, blocks, experience } = raid.held
      ctx.dispatch('add_status_tag', { name: tag, hours: days * 24, description, blocks })
      if (experience) ctx.dispatch('record_experience', { key: experience, context: `在${org.name}被帶走，留置了 ${days} 天` })
    }
    // 人在哪裡由引擎記（AI-10、78）：有寫留置的地點就移過去，出來時也在那裡（門口）。排在狀態標籤後面：路上不擲偶遇
    if (raid.held.place) ctx.dispatch('move', { to: raid.held.place })
  }
  const before = stateOf(ctx)?.heat?.[org.id]
  ctx.emit('heat_set', { org: org.id, level: 'low', until: ctx.state.time + raid.calmDays * MINUTES_PER_DAY, ...(before ? { before } : {}), reason: 'calm' })
}

// ---- 事件 ----

const orgName = (ctx: ModuleContext, id: unknown) => dataOf(ctx.world).orgs.find((o) => o.id === id)?.name ?? String(id)

function mark(s: OrganizationState, key: string, at: number) {
  s.seen[key] = { count: (s.seen[key]?.count ?? 0) + 1, last: at }
}

export const raidEvents: NonNullable<GameModule<OrganizationState>['events']> = {
  /** { org, outcome: 'clear' | 'fine' | 'held', amount?, days? } */
  org_raided: {
    reduce: (state, e: GameEvent) => mark(slice(state), `${String(e.payload.org)}:!raid`, e.at),
    summary(e, ctx) {
      const p = e.payload
      const what = p.outcome === 'fine' ? `罰款 ${ctx.query<string>('economy.format', p.amount) ?? `${String(p.amount)} 元`}` : p.outcome === 'held' ? `留置 ${String(p.days)} 天` : '沒事'
      return `${orgName(ctx, p.org)}有人來查：${what}`
    },
    icon: 'siren',
    importance: 4,
  },
  /** { org, level, until, before?, reason: 'narrative' | 'calm', raised?, news? }（news：調高之前記的那一筆，撤銷時放回去） */
  heat_set: {
    reduce(state, e) {
      const s = slice(state)
      const id = String(e.payload.org)
      s.heat = { ...s.heat, [id]: { level: e.payload.level as Heat, until: e.payload.until as number } }
      if (e.payload.raised) mark(s, `${id}:!heat`, e.at)
    },
    summary(e, ctx) {
      const label = dataOf(ctx.world).raid?.levels[e.payload.level as Heat]?.label
      return ctx.isOn(RAID_SWITCH) && label ? `${orgName(ctx, e.payload.org)}的風聲：${label}` : null
    },
    icon: 'siren',
    undo: (ctx, e) => void ctx.emit('heat_reverted', { org: e.payload.org, ...(e.payload.before ? { before: e.payload.before } : {}), ...(e.payload.raised ? { raised: true, news: e.payload.news ?? null } : {}) }),
    canUndo(ctx, e) {
      const now = stateOf(ctx)?.heat?.[String(e.payload.org)]
      return e.payload.reason === 'narrative' && now?.level === e.payload.level && now?.until === e.payload.until
    },
  },
  /** { org, before?, raised?, news? }：撤銷 heat_set */
  heat_reverted: {
    reduce(state, e) {
      const s = slice(state)
      const id = String(e.payload.org)
      const heat = { ...s.heat }
      if (e.payload.before) heat[id] = e.payload.before as { level: Heat; until: number }
      else delete heat[id]
      if (Object.keys(heat).length) s.heat = heat
      else delete s.heat
      if (!e.payload.raised) return
      if (e.payload.news) s.seen[`${id}:!heat`] = e.payload.news as { count: number; last: number }
      else delete s.seen[`${id}:!heat`]
    },
  },
}

// ---- set_heat ----

const reject = (reason: string) => ({ ok: false as const, severity: 'reject' as const, reason })

/** 改哪些組織：寫了 org 就那一個，省略是全部有風聲的 */
function targets(ctx: ModuleContext, ref: unknown): OrgDef[] | string {
  if (ref !== undefined && ref !== null && ref !== '') {
    const org = findOrg(ctx, ref)
    if (!org) return '沒有這個組織'
    return heatOf(ctx, org) ? [org] : `${org.name}沒有風聲可改`
  }
  const all = dataOf(ctx.world).orgs.filter((o) => heatOf(ctx, o))
  return all.length ? all : '沒有查得到風聲的地方'
}

const levelArg = (v: unknown) => HEATS.find((h) => h === v || (typeof v === 'string' && h === v.trim().toLowerCase()))

export const setHeat: CommandHandler = {
  type: 'set_heat',
  tier: 2,
  label: '風聲',
  description: '正文寫到某一帶查得更緊或放鬆了',
  sources: ['extraction', 'system'],
  unlisted: true,
  params: { org: '組織 id（省略：全部）', level: 'low、medium、high', days: `維持幾天（省略 ${HEAT_DAYS}）` },
  validate(ctx, cmd) {
    if (!levelArg(cmd.params.level)) return reject('level 要是 low、medium 或 high')
    const t = targets(ctx, cmd.params.org)
    return typeof t === 'string' ? reject(t) : { ok: true }
  },
  resolve(ctx, cmd) {
    const level = levelArg(cmd.params.level)!
    const n = Math.round(Number(cmd.params.days))
    const until = ctx.state.time + (n >= 1 ? Math.min(n, HEAT_DAYS_MAX) : HEAT_DAYS) * MINUTES_PER_DAY
    for (const org of targets(ctx, cmd.params.org) as OrgDef[]) {
      const before = stateOf(ctx)?.heat?.[org.id]
      if (before?.level === level && before.until === until) continue
      const raised = HEATS.indexOf(level) > HEATS.indexOf(heatOf(ctx, org)!)
      const news = stateOf(ctx)?.seen[`${org.id}:!heat`]
      ctx.emit('heat_set', { org: org.id, level, until, ...(before ? { before: { ...before } } : {}), reason: 'narrative', ...(raised ? { raised: true, ...(news ? { news: { ...news } } : {}) } : {}) })
    }
  },
}

// ---- 動態的新聞 ----

export function raidNews(ctx: ModuleContext, since: number): { id: string; text: string }[] {
  if (!ctx.isOn(RAID_SWITCH)) return []
  const seen = stateOf(ctx)?.seen ?? {}
  return dataOf(ctx.world).orgs.flatMap((org) =>
    ([['!raid', `${org.name}好像有人上去查過`], ['!heat', `聽說${org.name}那一帶查得比較緊了`]] as const).flatMap(([key, text]) => {
      const s = seen[`${org.id}:${key}`]
      return s && s.last >= since ? [{ id: `org:${org.id}:${key.slice(1)}:${s.last}`, text }] : []
    }),
  )
}

// ---- 拘留中 ----

/** 還要多久（分鐘）；沒有那個狀態時 0 */
function heldMinutes(ctx: ModuleContext): number {
  const name = dataOf(ctx.world).raid?.held.tag
  if (!name) return 0
  const tag = ctx.query<{ name: string; until: number | null }[]>('body.statuses')?.find((t) => nameKey(t.name) === nameKey(name))
  return tag?.until ? Math.max(0, tag.until - ctx.state.time) : 0
}

export const releaseAction: ActionDef = {
  id: 'organization.release',
  label: '等到出來',
  command: 'wait',
  icon: 'hourglass',
  order: 5,
  when: (ctx) => heldMinutes(ctx) > 0,
  params: (ctx) => ({ minutes: heldMinutes(ctx) }),
  hint: (ctx) => `還要大約 ${Math.ceil(heldMinutes(ctx) / MINUTES_PER_DAY)} 天`,
}

// ---- 提示詞 ----

/** H1、H2（定稿，dev/work/M9-prompt.md） */
const H1 = '查緝只寫看得見的場面與手續：忽然亮起的燈、登記、等待、作息表，用平淡公事的口氣。不寫怎麼躲、怎麼事先知道、怎麼串供，也不引用法條。'
const H2 = '這一局不安排有人來查場子、臨檢、把主角帶走的情節；玩家自己提起時照寫。'
const SET_HEAT =
  '正文寫到這一帶查得更緊或放鬆了，用 set_heat 記，寫在 "commands" 裡，例：{"type": "set_heat", "params": {"level": "high", "days": 14}}。' +
  'level 寫 low、medium 或 high；只有某一間時在 org 寫它的 id；days 是維持幾天。'

/** 這一輪有查緝，或還在拘留中 */
const caught = (ctx: ModuleContext) => heldMinutes(ctx) > 0 || ctx.state.events.some((e) => e.type === 'org_raided' && e.turn === ctx.state.turn)

/** relevant：主角任職或正在那裡的組織 */
export const raidPrompt = (relevant: (ctx: ModuleContext) => OrgDef[]): PromptFragment[] => {
  const near = (ctx: ModuleContext) => relevant(ctx).some((o) => heatOf(ctx, o))
  return [
    { id: 'organization.raid.scene', title: '查緝', placement: 'state', tasks: ['narration'], order: 42, render: (ctx) => (caught(ctx) ? H1 : null) },
    { id: 'organization.raid.off', title: '', placement: 'state', tasks: ['narration'], order: 42, render: (ctx) => (!ctx.isOn(RAID_SWITCH) && near(ctx) && !caught(ctx) ? H2 : null) },
    { id: 'organization.raid.extraction', title: '風聲', placement: 'state', tasks: ['extraction'], group: 'story', order: 42, render: (ctx) => (ctx.isOn(RAID_SWITCH) && (near(ctx) || caught(ctx)) ? SET_HEAT : null) },
  ]
}
