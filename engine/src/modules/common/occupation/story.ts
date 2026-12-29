// occupation 的故事工作與上班日（dev/work/rules-jobs.md B 段；ADR 0063、0068；08 章 §2）：正文裡談成的工作是一份邀約，
// 主角答應了才入職（玩家按了、說了，或正文寫主角答應了）；談好的上班日與時間記在工作上，「照常過幾天」照著排。
//
// - note_job（萃取、系統；unlisted，記法由狀態片段 occupation.jobs 說明）：記下邀約、改已經有的工作、記上班日。
//   對方答應了是邀約：note_job 接著送 take_job（主角的重大決定；草稿帶 card，萃取引起的也先問玩家）。
//   參數 taken（正文寫主角也答應了）：note_job 自己就是那個決定（和 take_job 同一個標題），接著的 take_job 不再問。
// - take_job（介面、意圖解析）：答應。quit_job（介面、意圖解析、萃取）：不去／辭職。
// - 故事工作由這個模組自己貢獻 jobs（只給已經答應的），薪水換算成時薪；JobView 的 shift 蓋掉職業的一班。
// - 上班日（schedule）一份工作一筆，組織的工作也記在這裡（組織只用查詢認得：organization.get／at／members，查不到就當沒有）。
// - 邀約留 7 天：過了的讀的時候當不存在，下一次寫的時候清掉（不加 tick）。
// - 薪水合不合行情寫在提示詞，程式只檢查結構。

import type { Command, CommandHandler, ConfirmationDraft, EventDef, GameEvent, ModuleContext, PromptFragment, Resolution, Standing, ValidationResult } from '../../../kernel'
import { calendarDate, clipText, foldText, formatDay, MINUTES_PER_DAY, nameKey, parseClock, stableUnit, weekdayNames } from '../../../kernel'
import { OCCUPATION_ID } from './data'
import { matchJobs, type Named } from './match'
import type { JobView, OccupationState } from './types'

/** 故事裡談成的工作 */
export interface StoryJob {
  /** `job${輪次}-${名稱加職稱的雜湊}`；也是 JobView.key */
  id: string
  /** 店名 */
  name: string
  /** 職稱 */
  title: string
  /** 工作的地點 id */
  place: string
  /** 照談好的寫法存 */
  pay: { amount: number; per: Per }
  /** 做完當場給，或每月發薪日一起；per 是 month 時一定是 month */
  when: 'shift' | 'month'
  /** 一班幾小時（1–24 的整數） */
  hours: number
  since: number
  /** 主角還沒答應：留到什麼時候。答應後拿掉 */
  offered?: number
}

export type Per = 'hour' | 'shift' | 'month'

/** 上班日與時間：一份工作一筆 */
export interface JobSchedule {
  /** weekdayNames(calendar) 的索引，由小到大；省略＝每天 */
  days?: number[]
  /** 幾點開始（當天第幾分鐘） */
  from?: number
  /** 一班幾小時；只給組織的工作用（故事工作的寫在 StoryJob.hours） */
  hours?: number
  /** 正文或對話講定的薪水：蓋過組織職位表的（組織的工作）。position：講的是哪個職位 */
  pay?: { amount: number; per: Per; when?: 'shift' | 'month'; position?: string }
  /** 同一個組織別的職位講定的（應徵前講過好幾個職位時），一個職位一份 */
  others?: JobSchedule[]
}

const NAME_MAX = 30
const TITLE_MAX = 20
const WHY_MAX = 80
/** 邀約留幾天 */
export const OFFER_DAYS = 7

export const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
export const stateOf = (ctx: ModuleContext): OccupationState => ctx.slice<OccupationState>(OCCUPATION_ID) ?? { today: {}, month: {} }
export const placeName = (ctx: ModuleContext, id: string) => ctx.query<{ name: string }>('core.space.find', id)?.name ?? id
export const money = (ctx: ModuleContext, n: number) => ctx.query<string>('economy.format', n) ?? `${n} 元`

const clean = (v: unknown, max: number) => clipText(str(v).replace(/\s+/g, ' '), max)
const reject = (reason: string) => ({ ok: false as const, severity: 'reject' as const, reason })
const findPlace = (ctx: ModuleContext, ref: string) => ctx.query<{ id: string }>('core.space.find', ref)?.id

// ---- 讀 ----

const live = (j: StoryJob, now: number) => j.offered === undefined || now < j.offered
/** 故事工作與等回覆的邀約（過期的不算） */
export const ownJobs = (ctx: ModuleContext): StoryJob[] => (stateOf(ctx).own ?? []).filter((j) => live(j, ctx.state.time))
export const invitations = (ctx: ModuleContext): StoryJob[] => ownJobs(ctx).filter((j) => j.offered !== undefined)
const acceptedJobs = (ctx: ModuleContext): StoryJob[] => ownJobs(ctx).filter((j) => j.offered === undefined)
export const scheduleOf = (ctx: ModuleContext, key: string): JobSchedule | undefined => stateOf(ctx).schedule?.[key]

/** 講給這份工作那個職位的一份；那個職位沒講過是最後講的那份（它的薪水不算，見 agreedPay） */
export function agreedOf(ctx: ModuleContext, job: { key: string; position?: string }): JobSchedule | undefined {
  const s = scheduleOf(ctx, job.key)
  if (!job.position || !s?.pay?.position || s.pay.position === job.position) return s
  return s.others?.find((x) => x.pay?.position === job.position) ?? s
}

/** 講定給這個職位的薪水；別的職位的不算 */
export function agreedPay(ctx: ModuleContext, job: { key: string; position?: string }): JobSchedule['pay'] {
  const pay = agreedOf(ctx, job)?.pay
  return pay && (!pay.position || !job.position || pay.position === job.position) ? pay : undefined
}

const named = (j: { id: string; name: string; title: string }): Named => ({ id: j.id, name: j.name, titles: [j.title] })

/** 對得上的那幾份（match.ts）；沒寫是全部 */
export function matchesOf(list: StoryJob[], ref: unknown): StoryJob[] {
  const r = str(ref)
  return r ? matchJobs(list, r, named) : list
}

/** 只對到一份才算；兩份以上當沒對到，免得改錯店 */
export function matchStory(list: StoryJob[], ref: unknown): StoryJob | undefined {
  const found = matchesOf(list, ref)
  return found.length === 1 ? found[0] : undefined
}

/** 對到好幾份時的理由：寫是哪幾家；店名一樣的加地點 */
export function unclear(ctx: ModuleContext, list: { name: string; place: string }[]): string {
  const each = list.map((j) => (list.filter((x) => x.name === j.name).length > 1 ? `${j.name}（${placeName(ctx, j.place)}）` : j.name))
  return `有好幾份工作對得上，分不出是哪一份：${each.join('、')}`
}

/** 換算成時薪（可以有小數，收入最後才取整）。月薪照一週幾天攤，沒有上班日的當 7 天 */
export function hourlyOf({ amount, per }: StoryJob['pay'], hours: number, days: number[] | undefined): number {
  if (per === 'hour') return amount
  if (per === 'shift') return amount / hours
  return (amount * 12) / (52 * (days?.length || 7) * hours)
}

/** 沒講一班幾小時的當幾小時 */
const USUAL_HOURS = 8
/** 講了月薪、沒講一週幾天的，先當上這幾天（週一到週五；寫進班表，卡片看得到）。曆法的一週不到五天時不寫 */
const usualDays = (ctx: ModuleContext): number[] | undefined => (weekdayNames(ctx.world.calendar).length >= 5 ? [0, 1, 2, 3, 4] : undefined)

/** 班表沒寫上班日、這次講成月薪（原本不是）、也沒說每天：補上一週五天 */
function withUsualDays(ctx: ModuleContext, s: JobSchedule | undefined, n: Noted, per: Per | undefined, was: Per | undefined): JobSchedule | undefined {
  const days = per === 'month' && was !== 'month' && !s?.days && n.days !== 'all' ? usualDays(ctx) : undefined
  return days ? tidy({ ...s, days }) : s
}
const staminaOfShift = (hours: number) => Math.round((30 * hours) / 8)

/** 已經答應的故事工作（貢獻點 jobs） */
export function storyViews(ctx: ModuleContext): JobView[] {
  return acceptedJobs(ctx).map((j) => ({
    key: j.id,
    title: j.title,
    occupation: '',
    workplace: j.place,
    orgName: j.name,
    shift: { hours: j.hours, stamina: staminaOfShift(j.hours) },
    pay: { hourly: hourlyOf(j.pay, j.hours, scheduleOf(ctx, j.id)?.days), when: j.when },
  }))
}

/** 已經答應的故事工作（貢獻點 standing：正文回頭提到時不再記一次，ADR 0068） */
export function storyStanding(ctx: ModuleContext): Standing[] {
  return acceptedJobs(ctx).map((j) => ({ id: j.id, what: j.title, who: j.name, amount: payTerms(ctx, j.pay) }))
}

/** 把上班日、講定的薪水併進工作。講定的蓋過職位表與職業的時薪；別的職位的不算。shiftHours：職位表的一班 */
export function withSchedule(ctx: ModuleContext, job: JobView, shiftHours: number): JobView {
  const s = agreedOf(ctx, job)
  if (!s) return job
  const agreed = agreedPay(ctx, job)
  if (!s.days && s.from === undefined && !agreed) return job
  return {
    ...job,
    ...(s.days ? { days: [...s.days] } : {}),
    ...(s.from !== undefined ? { from: s.from } : {}),
    ...(agreed ? { pay: { ...job.pay, hourly: hourlyOf(agreed, s.hours ?? shiftHours, s.days), ...(agreed.when ? { when: agreed.when } : {}) } } : {}),
  }
}

/** 那一刻是不是這份工作的上班日（沒寫上班日、曆法沒有星期時都是） */
export function worksOn(ctx: ModuleContext, job: { days?: number[] }, at: number): boolean {
  const day = calendarDate(ctx.world.calendar, at).weekday
  return !job.days || day === undefined || job.days.includes(day)
}

// ---- 文字 ----

const clockText = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
const daysText = (ctx: ModuleContext, days: number[]) => {
  const names = weekdayNames(ctx.world.calendar)
  return days.map((d) => names[d] ?? '').join('、')
}

/** 「週三、週五 17:00 起」；什麼都沒寫是 null。只有時間時前面寫 every（空字串就不寫） */
export function scheduleText(ctx: ModuleContext, s: Pick<JobSchedule, 'days' | 'from'> | undefined, sep = '，', tail = '起', every = '每天'): string | null {
  if (!s?.days && s?.from === undefined) return null
  const days = s.days ? daysText(ctx, s.days) : every
  return [days, s.from !== undefined ? `${clockText(s.from)} ${tail}` : ''].filter(Boolean).join(sep)
}

export function payTerms(ctx: ModuleContext, pay: StoryJob['pay']): string {
  return `${pay.per === 'hour' ? '時薪' : pay.per === 'shift' ? '一班' : '月薪'} ${money(ctx, pay.amount)}`
}

function dateText(ctx: ModuleContext, at: number): string {
  const d = calendarDate(ctx.world.calendar, at)
  return d.month === undefined ? formatDay(ctx.world.calendar, at) : `${d.monthName ?? `${d.month} 月`} ${d.day} 日`
}

/** 「到 9 月 8 日」 */
export const untilText = (ctx: ModuleContext, job: StoryJob) => `到 ${dateText(ctx, job.offered!)}`

/** 一份邀約的條件：「時薪 ¥18，週三、週五 17:00 起」 */
export function offerTerms(ctx: ModuleContext, job: StoryJob): string {
  return [payTerms(ctx, job.pay), scheduleText(ctx, scheduleOf(ctx, job.id), ' ')].filter(Boolean).join('，')
}

/** 狀態區的邀約一行；ids：給意圖解析（帶 id） */
export function invitationLine(ctx: ModuleContext, ids: boolean): string | null {
  const list = invitations(ctx)
  if (!list.length) return null
  const each = list.map((j) => `${j.name}${j.title}${ids ? `（id：${j.id}）` : ''}，${offerTerms(ctx, j)}，${untilText(ctx, j)}`)
  return `談好、等主角答應的工作：${each.join('；')}。主角還沒答應，不要寫成已經在那裡上班`
}

// ---- 整理 note_job 的參數 ----

interface Noted {
  job: string
  place: string
  inside: string
  name: string
  title: string
  amount?: number | 'bad'
  per?: Per
  when?: 'shift' | 'month'
  hours?: number | 'bad'
  /** 'all'：每天 */
  days?: number[] | 'all'
  from?: number
  /** null：沒有寫 */
  ended: string | null
}

const given = (v: unknown) => v !== undefined && v !== null && v !== ''
const PER: Record<string, Per | 'week'> = { hour: 'hour', 小時: 'hour', 時: 'hour', shift: 'shift', day: 'shift', 班: 'shift', 天: 'shift', 日: 'shift', month: 'month', 月: 'month', week: 'week', 週: 'week', 周: 'week' }
const WHEN: Record<string, 'shift' | 'month'> = { shift: 'shift', day: 'shift', month: 'month', week: 'month' }

function numberOf(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  const t = str(v).replace(/[¥￥,，\s]|元|塊|個?小時/g, '')
  const n = t ? Number(t) : NaN
  return Number.isFinite(n) ? n : undefined
}

/** 摺疊全形與簡繁；「星期」「禮拜」當成「週」（和課程的時段同一種寫法） */
const plain = (t: string) => foldText(t).replace(/星期|礼拜/g, '周')

/**
 * 星期：清單或一句話（「週三、週五」「週三、五」「週一到週五」「每天」），認不得的丟掉。
 * 七天都有是 'all'；一天也認不出、世界沒有星期時是 undefined
 */
function parseDays(names: string[], v: unknown): number[] | 'all' | undefined {
  if (!names.length || !given(v)) return undefined
  const full = names.map(plain)
  // 星期名稱共同的開頭（「周」）：接在一個星期後面的可以只寫尾巴（「周三、五」）
  const head = full.every((n) => n[0] === full[0]![0]) ? full[0]![0]! : ''
  const tokens = full.flatMap((n, i) => [{ n, i }, ...(head && n === `${head}日` ? [{ n: `${head}天`, i }] : [])]).sort((a, b) => b.n.length - a.n.length)
  const tails = head ? tokens.map((t) => ({ n: t.n.slice(head.length), i: t.i })).filter((t) => t.n) : []
  const out = new Set<number>()
  for (const part of Array.isArray(v) ? v : [v]) {
    let rest = plain(str(part))
    // 上一個認出來的星期；range：它後面接了「到」
    let last: number | null = null
    let range = false
    while (rest) {
      const every = /^(每天|天天|每日)/.exec(rest)
      if (every) {
        names.forEach((_, i) => out.add(i))
        rest = rest.slice(every[0].length)
        continue
      }
      const link: string | undefined = last === null ? undefined : /^(到|至|[-~–—])/.exec(rest)?.[0]
      if (link) {
        range = true
        rest = rest.slice(link.length)
        continue
      }
      const hit: { n: string; i: number } | undefined = tokens.find((t) => rest.startsWith(t.n)) ?? (last === null ? undefined : tails.find((t) => rest.startsWith(t.n)))
      if (hit) {
        if (range) for (let d: number = last!; d !== hit.i; d = (d + 1) % names.length) out.add(d)
        out.add(hit.i)
        last = hit.i
        range = false
        rest = rest.slice(hit.n.length)
        continue
      }
      const sep: string | undefined = /^[\s、,;/和及與与跟]+/.exec(rest)?.[0]
      if (sep) rest = rest.slice(sep.length)
      else {
        last = null
        range = false
        rest = rest.slice(1)
      }
    }
  }
  if (!out.size) return undefined
  return out.size === names.length ? 'all' : [...out].sort((a, b) => a - b)
}

function parseNoted(ctx: ModuleContext, p: Record<string, unknown>): Noted {
  const raw = numberOf(p.pay)
  let amount: number | 'bad' | undefined = !given(p.pay) ? undefined : raw !== undefined && raw > 0 ? raw : 'bad'
  const unit = PER[str(p.per).toLowerCase()]
  // 週薪換成月薪
  if (unit === 'week' && typeof amount === 'number') amount = Math.round((amount * 52) / 12)
  const per = unit === 'week' ? 'month' : unit
  const when = WHEN[str(p.when).toLowerCase()]
  const h = numberOf(p.hours)
  const hours = !given(p.hours) ? undefined : h !== undefined && Math.round(h) >= 1 && Math.round(h) <= 24 ? Math.round(h) : 'bad'
  const days = parseDays(weekdayNames(ctx.world.calendar), p.days)
  const clock = given(p.from) ? parseClock(p.from) : undefined
  return {
    job: str(p.job),
    place: str(p.place),
    inside: str(p.inside),
    name: clean(p.name, NAME_MAX),
    title: clean(p.title, TITLE_MAX),
    ...(amount !== undefined ? { amount } : {}),
    ...(per ? { per } : {}),
    ...(when ? { when } : {}),
    ...(hours !== undefined ? { hours } : {}),
    ...(days !== undefined ? { days } : {}),
    ...(clock !== undefined ? { from: clock % MINUTES_PER_DAY } : {}),
    ended: p.ended === true ? '' : str(p.ended) ? clean(p.ended, WHY_MAX) : null,
  }
}

// ---- note_job 是哪一種 ----

interface Snapshot {
  job: StoryJob
  schedule?: JobSchedule
}

type Decision =
  | { kind: 'reject'; reason: string }
  | { kind: 'none'; job?: StoryJob }
  | { kind: 'create'; place: string; inside?: string; job: StoryJob; schedule?: JobSchedule }
  | { kind: 'apply'; org: string; position: string; story: 'signed' | 'agreed' | 'hired'; draft: ConfirmationDraft | null; schedule: Decision }
  | { kind: 'offer'; job: StoryJob; schedule?: JobSchedule }
  | { kind: 'change'; before: Snapshot; after: Snapshot }
  | { kind: 'cancel'; job: StoryJob; why: string }
  | { kind: 'end'; job: StoryJob; why: string }
  | { kind: 'schedule'; key: string; name: string; before?: JobSchedule; after: JobSchedule }

const no = (reason: string): Decision => ({ kind: 'reject', reason })

/** 欄位照固定順序、拿掉沒寫的；什麼都沒有是 undefined（也拿來比兩份是不是一樣） */
function tidy(s: JobSchedule | undefined): JobSchedule | undefined {
  if (!s) return undefined
  const out: JobSchedule = { ...(s.days ? { days: [...s.days] } : {}), ...(s.from !== undefined ? { from: s.from } : {}), ...(s.hours !== undefined ? { hours: s.hours } : {}), ...(s.pay ? { pay: { ...s.pay } } : {}), ...(s.others?.length ? { others: s.others.map((x) => tidy(x)!) } : {}) }
  return Object.keys(out).length ? out : undefined
}
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** 寫到的上班日、時間（組織的工作還有一班多久）蓋在原本的上面 */
function merged(s: JobSchedule | undefined, n: Noted, hours: boolean): JobSchedule | undefined {
  const out: JobSchedule = { ...s }
  if (n.days === 'all') delete out.days
  else if (n.days) out.days = n.days
  if (n.from !== undefined) out.from = n.from
  if (hours && typeof n.hours === 'number') out.hours = n.hours
  return tidy(out)
}

/** 組織（用查詢認得；沒有組織模組時都是空的） */
const orgOf = (ctx: ModuleContext, ref: string) => (ref ? (ctx.query<{ id: string; name: string } | null>('organization.get', ref) ?? null) : null)
const orgsAt = (ctx: ModuleContext, place: string | undefined) => (place ? (ctx.query<string[]>('organization.at', place) ?? []) : [])
const memberOrgs = (ctx: ModuleContext) => new Set((ctx.query<{ org: string }[]>('organization.members') ?? []).map((m) => m.org))
const orgJobs = (ctx: ModuleContext) => (ctx.query<JobView[]>('occupation.jobs') ?? []).filter((j) => j.org)
/** 指到的工作：故事工作與組織的職位一起比（它們可能同名）。done：這一輪已經處理掉的 */
interface Hit {
  name: string
  place: string
  named: Named
  story?: StoryJob
  org?: string
  done?: true
}

type Done = { id: string; name: string; title: string }

function hitsOf(ctx: ModuleContext, list: StoryJob[], ref: string, done: Done[] = []): Hit[] {
  const all: Hit[] = [
    ...done.map((j): Hit => ({ name: j.name, place: '', named: named(j), done: true })),
    ...list.map((j): Hit => ({ name: j.name, place: j.place, named: named(j), story: j })),
    ...orgJobs(ctx).map((j): Hit => ({ name: j.orgName ?? j.title, place: j.workplace, named: { id: j.key, ...(j.orgName ? { name: j.orgName } : {}), titles: [j.title] }, org: j.org! })),
  ]
  return matchJobs(all, ref, (h) => h.named)
}

function decide(ctx: ModuleContext, params: Record<string, unknown>, source: string): Decision {
  const n = parseNoted(ctx, params)
  if (n.amount === 'bad') return no('薪水要是大於 0 的數')
  if (n.hours === 'bad') return no('時數要是 1 到 24 小時')
  const own = ownJobs(ctx)
  const placeId = n.place ? findPlace(ctx, n.place) : ctx.state.locationId
  const members = memberOrgs(ctx)

  // 1. 已經有的工作或邀約
  let story: StoryJob | undefined
  let org: string | undefined
  if (n.job) {
    let hits = hitsOf(ctx, own, n.job)
    // 對到兩份以上：有寫店名、地點的再分一次，分不出來就不改
    if (hits.length > 1) {
      const narrowed = hits.filter((h) => (!n.name || nameKey(h.name) === nameKey(n.name)) && (!n.place || h.place === placeId))
      if (!(n.name || n.place) || narrowed.length !== 1) return no(unclear(ctx, hits))
      hits = narrowed
    }
    story = hits[0]?.story
    org = hits[0]?.org
    if (!hits.length) {
      const named = orgOf(ctx, n.job)
      org = named && members.has(named.id) ? named.id : undefined
    }
    if (!story && !org && !n.name && !yes(params.quote)) return no('沒有這份工作')
  }
  if (!story && !org && n.name) {
    // 同店同地點就是那一份（換了職稱也是，不多出一份）。沒寫地點的不比地點；同名的好幾家時看職稱，再看主角在哪一家
    const k = nameKey(n.name)
    let shops = own.filter((j) => nameKey(j.name) === k && (!n.place || !placeId || j.place === placeId))
    for (const narrow of [(j: StoryJob) => !!n.title && nameKey(j.title) === nameKey(n.title), (j: StoryJob) => j.place === placeId]) {
      const left = shops.filter(narrow)
      if (shops.length > 1 && left.length) shops = left
    }
    if (shops.length > 1) return no(unclear(ctx, shops))
    story = shops[0]
    if (!story) {
      const named = orgOf(ctx, n.name)
      org = (named ? [named.id] : orgsAt(ctx, placeId)).find((id) => members.has(id))
    }
  }
  // quote：面試、介紹講的條件，或「轉正後給多少」。已經在那裡工作的不改現在的條件（正文真的調薪時再記）
  const quote = yes(params.quote) && !agreedTo(params)
  if (story) return quote && story.offered === undefined ? { kind: 'none', job: story } : decideStory(ctx, story, n)
  if (org) return n.ended !== null ? no('那裡的工作要照離職或解約') : quote ? { kind: 'none' } : decideSchedule(ctx, org, n)
  if (n.ended !== null) return no('沒有這份工作')

  // 這一輪玩家說了不要的（不去邀約、辭掉），同一家再寫答應、再提條件都不記
  if (matchJobs(refusedNow(ctx), n.name || n.job, named).length) return no('你這一輪說了不要')

  // 2. 資料裡的組織、主角還不是成員：不建故事工作。錄用了：要簽約的出邀約（簽了就成立），不用簽約的主角答應了就入職、
  // 還沒回答就出卡問；招不了人的只把講定的班表先記著
  const shop = orgOf(ctx, n.name || (quote ? n.job : ''))?.id
  // 只是講條件（quote）：寫了別的店名的不算在這裡的組織頭上
  const data = shop ?? (quote && (n.name || n.job) ? undefined : orgsAt(ctx, placeId)[0])
  if (quote) {
    if (!data || members.has(data)) return { kind: 'none' }
    return decideSchedule(ctx, data, n, ctx.query<Hiring | null>('organization.hiring', { org: data, title: n.title })?.position)
  }
  if (data) {
    if (refusedNow(ctx).some((j) => j.id === data)) return no('你這一輪說了不要')
    // 寫了別的店名的不算這一家
    const signed = yes(params.signed)
    const hiring = shop || !n.name ? ctx.query<Hiring | null>('organization.hiring', { org: data, title: n.title, signed }) : null
    // 同一張卡已經在問的不再出
    const asking = !!hiring && !hiring.contract && !agreedTo(params) && ctx.state.pending.some((p) => p.title === hiring.draft?.title)
    if (hiring && !asking) {
      const story = signed ? 'signed' : agreedTo(params) ? 'agreed' : 'hired'
      return { kind: 'apply', org: data, position: hiring.position, story, draft: hiring.draft, schedule: decideSchedule(ctx, data, n, hiring.position) }
    }
    return merged(undefined, n, true) || n.amount !== undefined ? decideSchedule(ctx, data, n) : no('那裡的工作要先應徵')
  }

  // 3. 新的
  const missing = [
    ...(n.name ? [] : ['店名']),
    ...(n.title ? [] : ['職稱']),
    ...(n.amount !== undefined && n.per ? [] : ['薪水（多少錢，按小時、一班還是月）']),
  ]
  if (missing.length) return no(`缺少：${missing.join('、')}`)
  const hash = Math.floor(stableUnit(0, nameKey(`${n.name}${n.title}`)) * 36 ** 6).toString(36)
  const job: StoryJob = {
    id: `job${ctx.state.turn}-${hash}`,
    name: n.name,
    title: n.title,
    place: placeId ?? '',
    pay: { amount: n.amount as number, per: n.per! },
    when: n.per === 'month' ? 'month' : (n.when ?? 'shift'),
    // 正文常只講月薪：沒寫一班幾小時的先當 8 小時（卡片與通知看得到，之後講定了照改）
    hours: typeof n.hours === 'number' ? n.hours : USUAL_HOURS,
    since: ctx.state.time,
    offered: ctx.state.time + OFFER_DAYS * MINUTES_PER_DAY,
  }
  const schedule = withUsualDays(ctx, merged(undefined, n, false), n, n.per, undefined)
  const offer = { job, ...(schedule ? { schedule } : {}) }
  if (!placeId) {
    // 先建地點再記一次；第二次（系統送的）還找不到就算了
    if (source === 'system') return no('找不到工作的地方')
    const inside = n.inside ? findPlace(ctx, n.inside) : undefined
    return { kind: 'create', place: n.place, ...(inside ? { inside } : {}), ...offer }
  }
  return { kind: 'offer', ...offer }
}

/** 這次記完之後，等主角答應的那一份邀約；沒有是 null */
function offerAfter(ctx: ModuleContext, d: Decision): Snapshot | null {
  if (d.kind === 'offer' || d.kind === 'create') return d
  if (d.kind === 'change') return d.after.job.offered !== undefined ? d.after : null
  if (d.kind !== 'none' || d.job?.offered === undefined) return null
  const schedule = scheduleOf(ctx, d.job.id)
  return { job: d.job, ...(schedule ? { schedule } : {}) }
}

const yes = (v: unknown) => v === true || str(v) === 'true'
/** 主角已經答應去做（taken），或合約簽了（signed） */
const agreedTo = (p: Record<string, unknown>) => yes(p.taken) || yes(p.signed)

/** organization.hiring 的回答 */
interface Hiring {
  position: string
  contract: boolean
  draft: ConfirmationDraft | null
}

/** 故事工作：寫了、而且和現在不同的欄位才改 */
function decideStory(ctx: ModuleContext, job: StoryJob, n: Noted): Decision {
  // 玩家在辭職卡上還沒回答、或這一輪按了不要：正文寫成工作沒了也不記
  if (n.ended !== null) {
    if (ctx.state.pending.some((p) => p.title === quitTitle(job))) return no('還在等你回答')
    if (thisTurn(ctx, ['declined']).some((e) => e.payload.title === quitTitle(job))) return no('你這一輪說了不要')
  }
  if (n.ended !== null) return { kind: job.offered !== undefined ? 'cancel' : 'end', job, why: n.ended }
  const pay = typeof n.amount === 'number' ? { amount: n.amount, per: n.per ?? job.pay.per } : job.pay
  const title = n.title && nameKey(n.title) !== nameKey(job.title) ? n.title : job.title
  const next: StoryJob = { ...job, title, pay, when: pay.per === 'month' ? 'month' : (n.when ?? job.when), hours: typeof n.hours === 'number' ? n.hours : job.hours }
  const before = tidy(scheduleOf(ctx, job.id))
  const schedule = withUsualDays(ctx, merged(before, n, false), n, pay.per, job.pay.per)
  if (next.title === job.title && same(next.pay, job.pay) && next.when === job.when && next.hours === job.hours && same(schedule, before)) return { kind: 'none', job }
  // 還沒答應的：條件變了，期限重算
  if (next.offered !== undefined) next.offered = ctx.state.time + OFFER_DAYS * MINUTES_PER_DAY
  return {
    kind: 'change',
    before: { job: structuredClone(job), ...(before ? { schedule: before } : {}) },
    after: { job: structuredClone(next), ...(schedule ? { schedule } : {}) },
  }
}

/** 組織的工作：上班日、時間、一班多久、講定的薪水。position：還沒加入時講的是哪個職位 */
function decideSchedule(ctx: ModuleContext, key: string, n: Noted, position?: string): Decision {
  const before = tidy(scheduleOf(ctx, key))
  const job = orgJobs(ctx).find((j) => j.key === key)
  const pos = job?.position ?? position ?? before?.pay?.position
  // 講的是別的職位：接著那個職位講定過的改，原本那份收進 others。沒講過的從空白開始（已經在做的沿用班表）
  const { others = [], ...top } = before ?? {}
  const mine = others.find((x) => x.pay?.position === pos)
  const swap = !!pos && !!top.pay?.position && top.pay.position !== pos && (!!mine || typeof n.amount === 'number')
  const { pay: _, ...shifts } = top
  const base = tidy(swap ? (mine ?? (job ? shifts : undefined)) : top)
  let after = merged(base, n, true)
  // 沒寫按什麼算：照以前講的；已經在做的照狀態區寫的時薪；還沒加入、也沒講過的不記（免得月薪當時薪）。和現在算的一樣的不記
  const per = n.per ?? base?.pay?.per ?? (job ? 'hour' : undefined)
  if (typeof n.amount === 'number' && per) {
    // 什麼時候給照職位表（模型常自己填）；月薪一定是每月
    const when = per === 'month' ? ('month' as const) : undefined
    const current = job ? ctx.query<{ hourly: number } | null>('occupation.rates', key)?.hourly : undefined
    const hours = after?.hours ?? ctx.query<{ hours: number } | null>('occupation.shift', key)?.hours ?? USUAL_HOURS
    const dated = withUsualDays(ctx, after, n, per, base?.pay?.per)
    if (current !== hourlyOf({ amount: n.amount, per }, hours, dated?.days)) after = tidy({ ...dated, pay: { amount: n.amount, per, ...(when ? { when } : {}), ...(pos ? { position: pos } : {}) } })
  }
  if (!after || same(after, base)) return { kind: 'none' }
  const rest = [...(swap ? [top] : []), ...others.filter((x) => x.pay?.position !== pos)]
  if (rest.length) after = { ...after, others: rest }
  return { kind: 'schedule', key, name: orgOf(ctx, key)?.name ?? key, ...(before ? { before } : {}), after }
}

/** 組織工作講定的班表 */
function setOrgSchedule(ctx: ModuleContext, d: Decision, out: Resolution): void {
  if (d.kind !== 'schedule') return
  // member：現在就在做的工作才通知（應徵前講的條件、和入職同一批記的寫在入職那一則裡）
  const member = orgJobs(ctx).some((j) => j.key === d.key)
  const e = ctx.emit('job_schedule_set', { job: d.key, name: d.name, before: d.before ?? null, after: d.after, ...(member ? { member } : {}) })
  if (e.summary) out.facts.push(e.summary)
}

/** 這一輪的事件說的那幾份工作 */
const thisTurn = (ctx: ModuleContext, types: string[]) => ctx.state.events.filter((e) => e.turn === ctx.state.turn && types.includes(e.type))

/** 這一輪已經辭掉、不去或被收回的工作 */
const removedNow = (ctx: ModuleContext): Done[] =>
  thisTurn(ctx, ['job_ended', 'job_dropped']).map((e) => ({ id: String(e.payload.id), name: String(e.payload.name), title: str((e.payload.job as StoryJob | undefined)?.title) }))

/** 這一輪玩家（打字、按鈕，或正文替他）不去、辭掉的 */
const refusedNow = (ctx: ModuleContext): Done[] => {
  const by = new Set(thisTurn(ctx, ['job_ended', 'job_dropped']).filter((e) => e.payload.by === 'player').map((e) => String(e.payload.id)))
  return removedNow(ctx).filter((j) => by.has(j.id))
}

/** 「辭掉這份工作」的標題（quit_job 的卡） */
const quitTitle = (job: Pick<StoryJob, 'name'>) => `辭掉${job.name}的工作`

/** 這一輪已經答應的工作 */
const takenNow = (ctx: ModuleContext): Done[] => thisTurn(ctx, ['job_taken']).map((e) => ({ id: String(e.payload.id), name: String(e.payload.name), title: String(e.payload.title) }))

/**
 * 查詢 occupation.quitting：玩家說辭職，卻被寫成離開一個不存在的組織（organization 的 leave_job）時，指的是哪一份故事工作。
 * gone：這一輪已經結束了。對不上任何名稱時，只有主角沒在任何組織時才認（剛結束的那一份，不然是手上的）
 */
export function quitting(ctx: ModuleContext, ref: unknown): { id: string; name: string; gone?: true }[] {
  const r = str(ref)
  const live = ownJobs(ctx)
  const gone = removedNow(ctx)
  const open = (list: StoryJob[]) => list.map((j) => ({ id: j.id, name: j.name }))
  const closed = (list: Done[]) => list.map((j) => ({ id: j.id, name: j.name, gone: true as const }))
  if (r) {
    const now = matchesOf(live, r)
    if (now.length) return open(now)
    const before = matchJobs(gone, r, named)
    if (before.length) return closed(before)
  }
  if (memberOrgs(ctx).size) return []
  return gone.length ? closed(gone) : open(live)
}

/** 工作結束：待發的當天結清 */
function endJob(ctx: ModuleContext, job: StoryJob, by: 'player' | 'shop', why: string, out: Resolution, account?: unknown): void {
  const owed = ctx.query<{ owed: number } | null>('economy.wage', job.id)?.owed ?? 0
  const schedule = scheduleOf(ctx, job.id)
  const e = ctx.emit('job_ended', { id: job.id, name: job.name, why, by, job: structuredClone(job), ...(schedule ? { schedule: structuredClone(schedule) } : {}), ...(owed > 0 ? { owed } : {}) })
  if (e.summary) out.facts.push(e.summary)
  if (owed > 0) ctx.dispatch('settle_wage', { ref: job.id, ...(account ? { account } : {}) })
}

/** 邀約不成 */
function dropJob(ctx: ModuleContext, job: StoryJob, by: 'player' | 'shop', why: string, out: Resolution): void {
  const e = ctx.emit('job_dropped', { id: job.id, name: job.name, by, why })
  if (e.summary) out.facts.push(e.summary)
}

/** 主角說不去資料裡的組織：那裡開的邀約一起回絕，這一輪正文再寫錄取、答應、簽了都不記 */
function refuseOrg(ctx: ModuleContext, org: { id: string; name: string }, out: Resolution): void {
  for (const o of ctx.query<{ id: string; party: string; renews?: string }[]>('contract.offers') ?? [])
    if (o.party === org.id && !o.renews) ctx.dispatch('decline_offer', { offer: o.id })
  const e = ctx.emit('job_dropped', { id: org.id, name: org.name, by: 'player', why: '' })
  if (e.summary) out.facts.push(e.summary)
}

// ---- 指令 ----

/** 答應一份邀約的草稿（take_job 與帶 taken 的 note_job 共用：同一個決定同一個標題） */
function takeDraft(ctx: ModuleContext, { job, schedule }: Snapshot): ConfirmationDraft {
  const payday = job.when === 'month' ? ctx.query<{ day: number }>('economy.payday')?.day : undefined
  const pay = [
    payTerms(ctx, job.pay),
    job.when === 'shift' ? '做完當天領' : payday === undefined ? '' : `每月${payday === -1 ? '月底' : ` ${payday} 日`}發薪`,
    job.pay.per === 'month' ? '照上班日算，沒去的不算' : '',
  ].filter(Boolean)
  const when = scheduleText(ctx, schedule, '，', '開始', '')
  return {
    title: `到${job.name}當${job.title}`,
    summary: `${job.name}答應用主角了`,
    consequences: [pay.join('，'), `一班 ${job.hours} 小時${ctx.has('body') ? `，精力約 −${staminaOfShift(job.hours)}` : ''}`, ...(when ? [when] : [])],
    confirmLabel: '答應',
    declineLabel: '不去',
    unanswered: `不回答也可以：${dateText(ctx, job.offered!)}前都能在「工作」分頁按「答應」`,
  }
}

type Target = { job: StoryJob } | { done: true } | { reason: string } | { org: { id: string; name: string } }

/** take_job 的對象。這一輪已經答應過的那一份（按了卡、意圖又寫一次）是 done，不會換成答應另一家 */
function takeTarget(ctx: ModuleContext, ref: unknown): Target {
  const r = str(ref)
  const list = invitations(ctx)
  const taken = takenNow(ctx)
  const no = '沒有這份工作的邀約'
  if (!r) return taken.length ? { done: true } : list.length === 1 ? { job: list[0]! } : { reason: list.length ? unclear(ctx, list) : no }
  const hits = matchJobs<{ done?: true; job?: StoryJob; named: Named }>(
    [...taken.map((j) => ({ done: true as const, named: named(j) })), ...list.map((j) => ({ job: j, named: named(j) }))],
    r,
    (h) => h.named,
  )
  if (hits.some((h) => h.done)) return { done: true }
  if (hits.length > 1) return { reason: unclear(ctx, hits.map((h) => h.job!)) }
  return hits[0] ? { job: hits[0].job! } : { reason: no }
}

/** quit_job 的對象：故事工作或邀約；組織的工作要走離職。這一輪已經辭掉的是 done */
function quitTarget(ctx: ModuleContext, ref: unknown): Target {
  const r = str(ref)
  const gone = removedNow(ctx)
  const own = ownJobs(ctx)
  if (!r) return gone.length ? { done: true } : own.length === 1 ? { job: own[0]! } : { reason: own.length ? unclear(ctx, own) : '沒有這份工作' }
  const hits = hitsOf(ctx, own, r, gone)
  if (hits.some((h) => h.done)) return { done: true }
  if (hits.length > 1) return { reason: unclear(ctx, hits) }
  if (hits[0]?.story) return { job: hits[0].story }
  // 資料裡的組織、主角還不是成員：說不去
  const org = hits.length ? null : orgOf(ctx, r)
  if (org && !memberOrgs(ctx).has(org.id)) return { org }
  return { reason: hits.length ? '那裡的工作要用離職' : '沒有這份工作' }
}

/** 指令的 job 換成 id：和確認卡上的那一個一樣，玩家用說的答應或辭職時卡才收得掉 */
function byId(cmd: Command, t: Target): ValidationResult {
  if ('reason' in t) return reject(t.reason)
  const id = 'org' in t ? t.org.id : 'job' in t ? t.job.id : undefined
  if (id === undefined || cmd.params.job === id) return { ok: true }
  return { ok: false, severity: 'clamp', reason: '', fixed: { ...cmd, params: { ...cmd.params, job: id } } }
}

export const storyCommands: CommandHandler[] = [
  {
    type: 'note_job',
    tier: 2,
    label: '記下工作',
    description: '故事裡談成的工作：店家答應用主角了，或講定了上班日、薪水',
    sources: ['extraction', 'system'],
    // 記法由狀態片段 occupation.jobs 說明（平常只講新工作，用得到時完整）
    unlisted: true,
    // 先於同一輪的其他指令：店家不用主角了時先結清，正文又記的那筆 earn 才擋得掉
    early: true,
    params: {
      job: '已經有的工作（id）',
      place: '工作的地方',
      inside: '新地點在哪個地點裡面',
      name: '店名',
      title: '職稱',
      pay: '多少錢',
      per: 'hour、shift 或 month',
      when: 'day 或 month',
      hours: '一班幾小時',
      days: '一週哪幾天',
      from: '幾點開始',
      ended: '不用主角了的原因',
      taken: '主角已經答應去做',
      signed: '主角簽了合約',
      quote: '還沒錄取，只是講明了薪水、班表',
    },
    validate(ctx, cmd) {
      const d = decide(ctx, cmd.params, cmd.source)
      return d.kind === 'reject' ? reject(d.reason) : { ok: true }
    },
    // 沒有 taken 只是對方答應（邀約），不是主角的決定
    confirm(ctx, cmd) {
      if (!agreedTo(cmd.params)) return null
      const d = decide(ctx, cmd.params, cmd.source)
      if (d.kind === 'apply') return d.draft
      const offer = offerAfter(ctx, d)
      return offer ? takeDraft(ctx, offer) : null
    },
    resolve(ctx, cmd, out) {
      const d = decide(ctx, cmd.params, cmd.source)
      switch (d.kind) {
        case 'reject':
          out.rejected.push(d.reason)
          return
        case 'none':
          // 邀約的條件沒變、主角這次答應了
          if (agreedTo(cmd.params) && d.job?.offered !== undefined) ctx.dispatch('take_job', { job: d.job.id })
          return
        case 'create':
          ctx.dispatch('create_location', { name: d.place, ...(d.inside ? { parentId: d.inside } : {}) })
          ctx.dispatch('note_job', cmd.params)
          return
        case 'offer': {
          ctx.emit('job_offered', { job: d.job, ...(d.schedule ? { schedule: d.schedule } : {}) })
          const terms = [d.job.title, payTerms(ctx, d.job.pay), scheduleText(ctx, d.schedule, ' '), `一班 ${d.job.hours} 小時`]
          out.facts.push(`${d.job.name}答應用主角了（${terms.filter(Boolean).join('，')}）`)
          ctx.dispatch('take_job', { job: d.job.id })
          return
        }
        case 'change': {
          const e = ctx.emit('job_changed', { id: d.after.job.id, before: d.before, after: d.after })
          if (e.summary) out.facts.push(e.summary)
          // 還沒答應的：照新的條件再問一次
          if (d.after.job.offered !== undefined) ctx.dispatch('take_job', { job: d.after.job.id })
          return
        }
        case 'cancel':
          dropJob(ctx, d.job, 'shop', d.why, out)
          return
        case 'end':
          endJob(ctx, d.job, 'shop', d.why, out)
          return
        case 'apply':
          setOrgSchedule(ctx, d.schedule, out)
          ctx.dispatch('apply_job', { org: d.org, position: d.position, story: d.story })
          return
        case 'schedule':
          setOrgSchedule(ctx, d, out)
      }
    },
  },
  {
    type: 'take_job',
    tier: 1,
    label: '答應工作',
    description: '主角答應一份談好的工作',
    sources: ['ui', 'intent', 'system'],
    // 用法寫在 occupation.intent（有邀約時才出現）
    unlisted: true,
    params: { job: '哪一份邀約（id 或店名）' },
    validate: (ctx, cmd) => byId(cmd, takeTarget(ctx, cmd.params.job)),
    confirm(ctx, cmd) {
      const t = takeTarget(ctx, cmd.params.job)
      if (!('job' in t)) return null
      const schedule = scheduleOf(ctx, t.job.id)
      // card：對方答應、只差主角點頭，萃取引起的也問
      return { ...takeDraft(ctx, { job: t.job, ...(schedule ? { schedule } : {}) }), card: true }
    },
    resolve(ctx, cmd, out) {
      const t = takeTarget(ctx, cmd.params.job)
      if (!('job' in t)) return
      const e = ctx.emit('job_taken', { id: t.job.id, name: t.job.name, title: t.job.title, pay: { ...t.job.pay } })
      if (e.summary) out.facts.push(e.summary)
    },
    declined(ctx, cmd, out) {
      const t = takeTarget(ctx, cmd.params.job)
      if ('job' in t) dropJob(ctx, t.job, 'player', '', out)
    },
  },
  {
    type: 'quit_job',
    tier: 1,
    label: '辭掉工作',
    description: '主角不去一份邀約（含還沒加入的組織），或辭掉故事裡的工作',
    // system：organization 的 leave_job 指的其實是故事工作時接過來
    sources: ['ui', 'intent', 'extraction', 'system'],
    // 萃取的記法寫在 occupation.jobs
    unlisted: true,
    // 和 note_job 一樣先執行：先結清，正文又記的那筆 earn 才擋得掉
    early: true,
    params: { job: '哪一份（id 或店名）', account: '結清的薪水入哪個帳戶（有說才寫）' },
    validate: (ctx, cmd) => byId(cmd, quitTarget(ctx, cmd.params.job)),
    confirm(ctx, cmd) {
      const t = quitTarget(ctx, cmd.params.job)
      // 不去一份邀約不是重大決定
      if (!('job' in t) || t.job.offered !== undefined) return null
      const owed = ctx.query<{ owed: number } | null>('economy.wage', t.job.id)?.owed ?? 0
      return { title: quitTitle(t.job), summary: `主角辭掉${t.job.name}的${t.job.title}`, ...(owed > 0 ? { consequences: [`待發的薪水 ${money(ctx, owed)} 今天結清`] } : {}) }
    },
    resolve(ctx, cmd, out) {
      const t = quitTarget(ctx, cmd.params.job)
      if ('org' in t) return refuseOrg(ctx, t.org, out)
      if (!('job' in t)) return
      if (t.job.offered !== undefined) dropJob(ctx, t.job, 'player', '', out)
      else endJob(ctx, t.job, 'player', '', out, cmd.params.account)
    },
  },
]

// ---- 事件 ----

type Sink = { modules: Record<string, unknown> }

/** 寫故事工作與上班日：順手清掉過期的邀約 */
function write(state: Sink, at: number, change: (own: StoryJob[], schedule: Record<string, JobSchedule>) => StoryJob[] | void): void {
  const st = state.modules[OCCUPATION_ID] as OccupationState
  const schedule = st.schedule ?? {}
  let own = (st.own ?? []).filter((j) => {
    if (live(j, at)) return true
    delete schedule[j.id]
    return false
  })
  own = change(own, schedule) ?? own
  if (own.length) st.own = own
  else delete st.own
  if (Object.keys(schedule).length) st.schedule = schedule
  else delete st.schedule
}

const setSchedule = (schedule: Record<string, JobSchedule>, key: string, s: JobSchedule | null | undefined) => {
  if (s) schedule[key] = structuredClone(s)
  else delete schedule[key]
}

/** 新的放最後，改的留在原位 */
const upsert = (own: StoryJob[], job: StoryJob) => (own.some((j) => j.id === job.id) ? own.map((j) => (j.id === job.id ? structuredClone(job) : j)) : [...own, structuredClone(job)])

const put = (state: Sink, e: GameEvent, snap: Snapshot) =>
  write(state, e.at, (own, schedule) => {
    setSchedule(schedule, snap.job.id, snap.schedule)
    return upsert(own, snap.job)
  })

const remove = (state: Sink, e: GameEvent) =>
  write(state, e.at, (own, schedule) => {
    delete schedule[String(e.payload.id)]
    return own.filter((j) => j.id !== e.payload.id)
  })

/** 撤銷時一欄一欄退的欄位；邀約的期限不退 */
const FIELDS: { name: string; get: (s: Snapshot) => unknown; set: (to: Snapshot, from: Snapshot) => void }[] = [
  { name: '職稱', get: (s) => s.job.title, set: (to, from) => void (to.job.title = from.job.title) },
  { name: '薪水', get: (s) => s.job.pay, set: (to, from) => void (to.job.pay = { ...from.job.pay }) },
  { name: '發薪方式', get: (s) => s.job.when, set: (to, from) => void (to.job.when = from.job.when) },
  { name: '時數', get: (s) => s.job.hours, set: (to, from) => void (to.job.hours = from.job.hours) },
  ...(['days', 'from', 'hours', 'pay', 'others'] as const).map((key) => ({
    name: key === 'days' ? '上班日' : key === 'from' ? '上班時間' : key === 'pay' ? '薪水' : key === 'others' ? '別的職位的條件' : '時數',
    get: (s: Snapshot) => s.schedule?.[key],
    set: (to: Snapshot, from: Snapshot) => {
      const next: JobSchedule = { ...to.schedule, [key]: from.schedule?.[key] }
      if (next[key] === undefined) delete next[key]
      to.schedule = tidy(next)
    },
  })),
]

/** 把 e 改過的欄位退回改之前；那幾欄後面又改過時不退，回傳理由 */
function reverted(current: Snapshot, before: Snapshot, after: Snapshot): Snapshot | string {
  const out = structuredClone(current)
  for (const f of FIELDS) {
    if (same(f.get(before), f.get(after))) continue
    if (!same(f.get(current), f.get(after))) return `${f.name}後面又改過了，不能撤銷這一次`
    f.set(out, before)
  }
  if (out.job.pay.per === 'month' && out.job.when !== 'month') return '薪水的算法後面又改過了，不能撤銷這一次'
  return out
}

/** job_changed 撤銷後的樣子；工作不在了是 false */
function changeUndone(ctx: ModuleContext, e: GameEvent): { current: Snapshot; next: Snapshot } | string | false {
  const job = ownJobs(ctx).find((j) => j.id === e.payload.id)
  if (!job) return false
  const schedule = tidy(scheduleOf(ctx, job.id))
  const current: Snapshot = { job: structuredClone(job), ...(schedule ? { schedule } : {}) }
  const next = reverted(current, e.payload.before as Snapshot, e.payload.after as Snapshot)
  return typeof next === 'string' ? next : { current, next }
}

/** job_schedule_set 撤銷後的班表（只看上班日那三欄） */
function scheduleUndone(ctx: ModuleContext, e: GameEvent): { current: JobSchedule | null; next: JobSchedule | null } | string {
  // 組織的工作沒有故事工作那幾欄：兩邊放一樣的空殼，只比班表
  const job = { pay: { per: 'hour' }, when: 'shift' } as StoryJob
  const snap = (s: unknown): Snapshot => ({ job, ...(s ? { schedule: s as JobSchedule } : {}) })
  const current = tidy(scheduleOf(ctx, String(e.payload.job)))
  const out = reverted(snap(current), snap(e.payload.before), snap(e.payload.after))
  return typeof out === 'string' ? out : { current: current ?? null, next: out.schedule ?? null }
}

/** 改了哪些條件 */
function changedText(ctx: ModuleContext, before: Snapshot, after: Snapshot): string {
  const a = before.job
  const b = after.job
  const parts = [
    ...(a.title === b.title ? [] : [`職稱 ${b.title}`]),
    ...(same(a.pay, b.pay) ? [] : [payTerms(ctx, b.pay)]),
    ...(a.when === b.when ? [] : [b.when === 'month' ? '每月發薪' : '做完當天領']),
    ...(a.hours === b.hours ? [] : [`一班 ${b.hours} 小時`]),
    ...(same(before.schedule, after.schedule) ? [] : [scheduleText(ctx, after.schedule, ' ') ?? '每天都上']),
  ]
  return `${b.name}的工作條件改成：${parts.join('，')}`
}

const endedText = (e: { payload: Record<string, unknown> }) =>
  e.payload.by === 'player'
    ? `主角辭掉了${String(e.payload.name)}的工作`
    : `主角不在${String(e.payload.name)}工作了${str(e.payload.why) ? `（${str(e.payload.why)}）` : ''}`

export const storyEvents: Record<string, EventDef> = {
  job_offered: {
    reduce: (state, e) => put(state, e, e.payload as unknown as Snapshot),
    summary: (e) => {
      const { job } = e.payload as unknown as Snapshot
      return `${job.name}答應用主角了（${job.title}）`
    },
    icon: 'briefcase',
    undo: true,
  },
  job_taken: {
    reduce: (state, e) =>
      write(state, e.at, (own) =>
        own.map((j) => {
          if (j.id !== e.payload.id) return j
          const { offered: _offered, ...job } = j
          return job
        }),
      ),
    summary: (e) => `主角成了${String(e.payload.name)}的${String(e.payload.title)}`,
    notice(e, ctx, told) {
      if (!told) return null
      const pay = e.payload.pay as StoryJob['pay'] | undefined
      return `主角答應到${String(e.payload.name)}當${String(e.payload.title)}${pay ? `（${payTerms(ctx, pay)}）` : ''}。`
    },
    importance: 3,
    icon: 'briefcase',
    undo: true,
  },
  job_dropped: {
    reduce: remove,
    summary: (e) =>
      e.payload.by === 'player'
        ? `主角沒有接${String(e.payload.name)}的工作`
        : `${String(e.payload.name)}不用主角了${str(e.payload.why) ? `（${str(e.payload.why)}）` : ''}`,
    icon: 'briefcase',
    undo: true,
  },
  job_ended: {
    reduce: remove,
    summary: (e) => endedText(e),
    // 正文寫店家不用主角了、或替主角辭了（ADR 0068）：要讓玩家知道
    // 重大決定（told）用紀要那一句
    notice: (e, _ctx, told) => (!told && e.source === 'extraction' ? `${endedText(e)}。` : null),
    icon: 'briefcase',
    // 結清的薪水也一起退回待發（ADR 0070）
    undo: true,
  },
  /** 撤銷「不用主角了」。只有舊存檔才有（現在由 kernel 改回去） */
  job_restored: {
    reduce: (state, e) => put(state, e, e.payload as unknown as Snapshot),
    summary: (e) => `${(e.payload as unknown as Snapshot).job.name}的工作恢復了`,
    icon: 'briefcase',
  },
  job_changed: {
    reduce: (state, e) => put(state, e, e.payload.after as Snapshot),
    summary: (e, ctx) => changedText(ctx, e.payload.before as Snapshot, e.payload.after as Snapshot),
    // 正文改了已經在做的工作（ADR 0068）：要讓玩家知道。還沒答應的邀約由確認卡寫
    notice: (e, _ctx, told) => (!told && e.source === 'extraction' && (e.payload.before as Snapshot).job.offered === undefined ? `${e.summary}。` : null),
    icon: 'briefcase',
    canUndo(ctx, e) {
      const r = changeUndone(ctx, e)
      return typeof r === 'object' ? true : r
    },
    undo(ctx, e) {
      const r = changeUndone(ctx, e)
      if (typeof r === 'object') ctx.emit('job_changed', { id: e.payload.id, before: r.current, after: r.next })
    },
  },
  job_schedule_set: {
    reduce: (state, e) => write(state, e.at, (_own, schedule) => void setSchedule(schedule, String(e.payload.job), e.payload.after as JobSchedule | null)),
    summary: (e, ctx) => {
      const s = e.payload.after as JobSchedule | null
      const name = String(e.payload.name)
      if (!s) return `${name}的上班時間不再固定`
      return `${name}的${s.pay ? '條件' : '上班時間'}：${[s.pay ? payTerms(ctx, s.pay) : '', scheduleText(ctx, s, ' '), s.hours !== undefined ? `一班 ${s.hours} 小時` : ''].filter(Boolean).join('，')}`
    },
    // 離開組織時清掉的不顯示
    hidden: (e) => !e.payload.after,
    // 正文改了現在這份工作的條件（ADR 0068）：要讓玩家知道
    notice(e, ctx, told) {
      const [before, after] = [e.payload.before, e.payload.after] as (JobSchedule | null)[]
      if (told || e.source !== 'extraction' || e.payload.member !== true || !after) return null
      if (after.pay && !same(before?.pay, after.pay)) return `${String(e.payload.name)}的薪水改成${payTerms(ctx, after.pay)}，之後的班照這個算。`
      // 剛入職那一輪記的班表是入職的一部分，不另外通知
      return thisTurn(ctx, ['org_joined']).some((x) => x.payload.org === e.payload.job) ? null : `${e.summary}。`
    },
    icon: 'briefcase',
    canUndo(ctx, e) {
      const r = scheduleUndone(ctx, e)
      return typeof r === 'string' ? r : true
    },
    undo(ctx, e) {
      const r = scheduleUndone(ctx, e)
      if (typeof r === 'object') ctx.emit('job_schedule_set', { job: e.payload.job, name: e.payload.name, before: r.current, after: r.next })
    },
  },
}

// ---- 給 AI 的說明 ----

const EXTRACTION_GUIDE = `談好的工作用 note_job：
1. 店家、老闆、個人雇主答應用主角了（錄取、試用就算，主角還沒回答也記），而且上面沒有這家店的工作：place 地點 id 或名稱（主角在那裡就省略）、name 店名（沒講就寫雇主）、title 職稱、pay 多少錢、per（hour 一小時、shift 一班或一天、month 一個月）、when（day 做完當天給、month 每月發薪；週結也寫 month）、hours 一班幾小時、days 一週哪幾天（例 ["週三","週五"]）、from 幾點開始（例 "17:00"）。沒說的照常見的估（兼職三、四天，全職五天），每欄都寫；組織沒講的薪水班表不寫。
2. 上面已有的工作，正文講定了上班日、上班時間、一班多久，或薪水和上面不同（調薪、算錯；到時或達標才漲的不算）：job 寫 id 或店名，只寫講定的。同店升職、換職位（id 是 job 開頭的）也這樣記（title 寫新職稱）。店家不用主角了、店收了（id 是 job 開頭的）：job 寫 id，ended 寫原因；薪水遊戲結清，別用 earn。
只是面試、介紹講了薪水班表：照寫加 "quote": true。等通知、建議、一次性零工（用 earn）不記。主角答應做（說好、去報到、開始上班）寫 "taken": true，合約簽了寫 "signed": true；沒回答就不寫 taken。辭職用 quit_job（job 寫 id 或店名）。用了 note_job 就別寫 facts、add_income。`

// 記法送不送看結構，不比對正文的字（換個說法就漏記）。沒有工作、也不在組織的場所時，每一輪帶這份只講新工作的
// （再短就常漏記：只寫 facts 或行事曆、缺職稱與時數）
const NEW_JOB_GUIDE = `談好的工作用 note_job：
店家、老闆、個人雇主答應用主角了（錄取、試用就算，主角還沒回答也記）：place 地點（主角在那裡就省略）、name 店名（沒講就寫雇主）、title 職稱（沒講就按做的事取）、pay 多少錢、per（hour 一小時、shift 一班或一天、month 一個月）、hours 一班幾小時、days（例 ["週三","週五"]）、from（例 "17:00"）。沒講的照常見的估，每欄都寫。主角答應做寫 "taken": true。面試介紹薪水加 "quote": true；等通知、建議、零工（用 earn）不記。用了 note_job 就別寫 facts、add_income。`

/** 意圖解析：有故事工作或邀約時接在上班的說明後面 */
export const STORY_INTENT_TEXT =
  '「談好、等主角答應的工作」：玩家說答應、要去那裡上班 → 先 take_job（job 寫 id），接著照玩家說的做（例：再 move、start_shift）。說要去上那份工作的班（開店班、晚班、第一天）就是答應：邀約是咖啡店店員，「我去上開店班」→ take_job（job 寫那份邀約的 id），再 start_shift（不在店裡時中間加 move）。玩家說不去 → quit_job；玩家還在猶豫就都不用。\n' +
  '故事裡的店（上面的邀約、「工作」裡 id 是 job 開頭的）不是組織：辭職、不做了一律用 quit_job（job 寫 id；玩家說結的薪水要轉到哪個帳戶時寫 account），不要用 leave_job。例：「我不做咖啡店了」「我跟店長說我要辭職」→ quit_job。'

export const jobsExtractionPrompt: PromptFragment = {
  id: 'occupation.jobs',
  title: '談好的工作怎麼記',
  tasks: ['extraction'],
  group: 'deals',
  placement: 'state',
  order: 42,
  render(ctx, group) {
    // 完整的記法（多了改已有工作那一段）：有工作（故事工作、邀約、組織職位）、有班表，或人在組織的場所（面試、錄用多半在那裡）
    const full = ownJobs(ctx).length > 0 || Object.keys(stateOf(ctx).schedule ?? {}).length > 0 || orgJobs(ctx).length > 0 || orgsAt(ctx, ctx.state.locationId).length > 0
    const jobs = (ctx.query<JobView[]>('occupation.jobs') ?? []).map((j) => {
      const when = scheduleText(ctx, agreedOf(ctx, j), ' ')
      // 現在的薪水：正文講的和它不一樣才看得出來。講定過的照講定的寫（月薪就寫月薪，不寫換算的時薪）
      const agreed = ownJobs(ctx).find((x) => x.id === j.key)?.pay ?? agreedPay(ctx, j)
      const hourly = agreed ? 0 : (ctx.query<{ hourly: number } | null>('occupation.rates', j.key)?.hourly ?? 0)
      const pay = agreed ? `，${payTerms(ctx, agreed)}` : hourly > 0 ? `，時薪 ${money(ctx, Math.round(hourly))}` : ''
      return `- id：${j.key}，${j.orgName ? `${j.orgName}的` : ''}${j.title}${pay}${when ? `，上班日：${when}` : ''}`
    })
    const offers = invitations(ctx).map((j) => `- id：${j.id}，${j.name}的${j.title}，${offerTerms(ctx, j)}`)
    const guide = full ? EXTRACTION_GUIDE : NEW_JOB_GUIDE
    return [...(jobs.length ? ['現在的工作：', ...jobs] : []), ...(offers.length ? ['等主角答應的邀約：', ...offers] : []), group ? guide.replace('就別寫 facts、add_income', '就別用 add_income') : guide].join('\n')
  },
}
