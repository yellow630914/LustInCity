// occupation：職業與上班（08 章 §2.1、§2.3；01 章 §3 批次動作；02 章 §5；工單 M5-occupation；ADR 0042 §3、§4）。
//
// - 世界資料 world.modules.occupation：職業（時薪、流水、分成、小費、一班幾小時扣多少精力）與類別的預設班長（data.ts）。
//   數值可以是範圍 [a, b]，每份工作的落點依存檔種子固定（stableUnit，INV-67）。沒有資料時沒有職業，什麼工作都上不了。
// - 主角有哪些工作、會被什麼打斷、分成多少，這個模組不認得組織與合約，由別的模組用貢獻點告訴它：
//   jobs（JobView[]）、shiftRisks（參數 job；{ id, chance, text, hook? }[]）、shiftTerms（參數 job；{ revenue?, share?, factor?, why? }）。
//   JobView.verb：有動詞的工作紀錄寫「在〈地點〉〈動詞〉了 30 分鐘」，「上班」按鈕不挑它。
// - 加成（ADR 0053）：職業或類別寫了 bonus（技能的代號）時，收入再乘 1 + skills.bonus(代號)。
// - 指令 work_shift（L1，ui 與意圖解析；判定類：萃取不能記，INV-64）：一次批次——逐小時模擬，每小時對每個中斷候選擲一次，
//   第一個中的就停（那一小時算做完；一班最多一個中斷）；收入 ＝ （時薪 × 時數 ＋ 流水 × 分成 ＋ 小費）× 倍率，精力依做了的比例扣，時間前進。
//   收入與精力用後續指令 earn、modify_stamina（有 economy、body 才送）。
// - work_shift 的 minutes（30 的倍數，只收 system 送的）：半小時一步，流水、小費、中斷的機率都是每小時的一半；shift_worked 多 steps。
// - 上班中（ADR 0084）：start_shift 只記從幾點開始，之後在工作的地方過的時間都算這一班；每次時間推進扣精力、每滿一小時擲中斷。
//   玩家離開工作的地方、做滿一班、工作沒了、end_shift 時結算成一個 shift_worked（時間已經過了，不再推進）。
//   work_shift 是一次跳過一段：先結清正在上的，做完還有剩就接著上班中；本來沒在上班的做完就是下班（被打斷的除外）。
// - 按鈕 occupation.work 是安靜的一輪（ActionDef.quiet，INV-59）：中斷時寫鉤子交棒給正文。
// - 事件 shift_worked（一班一個）、shift_interrupted；payload 是和 contract、organization 的約定（見工單 §4）。
// - 狀態：today、month（各工作的分鐘與收入）。查詢：jobs、get、rates、shift、today、month。
// - 每月發薪（工單 M9-income §5）：pay.when 是 month 的工作，底薪送 accrue_wage 記進待發（economy 到發薪日才給），
//   分成與小費照樣當場；離職、換職位時送 settle_wage 結清。shift_worked 的 pay 仍是這一班賺的全部，owed 是其中記進薪水的。
// - 故事裡談成的工作與上班日（ADR 0063、0068）在 story.ts：已經答應的由這裡貢獻 jobs、hoursPass 與 standing；上班日併進 JobView，
//   照常過幾天照著排；自己按上班不看上班日。
// 不 import 其他模組；不讀組織、合約的狀態；限制（頂班、冷處理）靠貢獻點與提示詞，程式只做結構檢查。

import type { GameModule, ModuleContext, PanelRow, PanelSection, PromptFragment, Resolution } from '../../../kernel'
import { dayNumberOf, dayStart, moot, MINUTES_PER_DAY, nameKey, periodIndex } from '../../../kernel'
import { dataOf, DEFAULT_SHIFT, occupationDataProblems, OCCUPATION_ID, parsePay, parseShift, resolveAmount } from './data'
import {
  invitationLine,
  invitations,
  jobsExtractionPrompt,
  matchesOf,
  money,
  ownJobs,
  payTerms,
  placeName,
  quitting,
  agreedOf,
  agreedPay,
  scheduleOf,
  scheduleText,
  stateOf,
  STORY_INTENT_TEXT,
  storyCommands,
  storyEvents,
  storyStanding,
  storyViews,
  str,
  unclear,
  untilText,
  offerTerms,
  withSchedule,
  worksOn,
} from './story'
import { matchJobs } from './match'
import { PAY_FIELDS, type Duty, type JobRates, type JobView, type OccupationDef, type OccupationState, type ShiftRisk, type ShiftSpec, type ShiftTerms } from './types'

export { OCCUPATION_ID, parseOccupationData, resolveAmount } from './data'
export type { Amount, JobRates, JobView, OccupationData, OccupationDef, OccupationState, ShiftRisk, ShiftSpec, ShiftTerms } from './types'
export type { JobSchedule, StoryJob } from './story'

// ---- 小工具 ----

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const atPlace = (ctx: ModuleContext, area: string) => ctx.query<boolean>('core.space.within', ctx.state.locationId, area) === true
const hoursText = (minutes: number) => String(Math.round(minutes / 6) / 10)
const percent = (n: number) => `${Math.round(n * 100)}%`
const defOf = (ctx: ModuleContext, id: string): OccupationDef | undefined => dataOf(ctx.world).occupations.find((o) => o.id === id)

// ---- 主角的工作（貢獻點 jobs） ----

function parseJob(ctx: ModuleContext, raw: unknown): JobView | null {
  if (!isObj(raw)) return null
  const key = str(raw.key)
  const title = str(raw.title)
  const occupation = str(raw.occupation)
  const workplace = str(raw.workplace)
  if (!key || !title || !workplace) return null
  const pay = isObj(raw.pay) ? parsePay(raw.pay) : undefined
  const shift = parseShift(raw.shift)
  // 沒有職業的（故事工作）：自己要有薪水與一班
  if (occupation ? !defOf(ctx, occupation) : !shift || !pay || !Object.keys(pay).length) return null
  if (!ctx.query('core.space.find', workplace)) return null
  const opt = (k: string) => (str(raw[k]) ? { [k]: str(raw[k]) } : {})
  return { key, title, occupation, workplace, ...opt('org'), ...opt('orgName'), ...opt('position'), ...opt('contract'), ...(pay && Object.keys(pay).length ? { pay } : {}), ...opt('verb'), ...opt('refusal'), ...(shift ? { shift } : {}) }
}

/** 收集、檢查形狀（必填欄位是非空字串；職業與地點要認得）；同一個 key 取第一個，形狀不對的略過；併上班日 */
function jobsOf(ctx: ModuleContext): JobView[] {
  const out: JobView[] = []
  for (const c of ctx.gather<unknown>('jobs')) {
    for (const raw of Array.isArray(c.value) ? c.value : [c.value]) {
      const j = parseJob(ctx, raw)
      if (j && !out.some((x) => x.key === j.key)) out.push(withSchedule(ctx, j, agreedOf(ctx, j)?.hours ?? shiftOf(ctx, j).hours))
    }
  }
  return out
}

const jobOf = (ctx: ModuleContext, key: unknown): JobView | undefined => jobsOf(ctx).find((j) => j.key === key)

/** 工資的落點（INV-67）：每個欄位取 job.pay 的、再取職業的；範圍依存檔種子與工作的 key 固定。流水有模組給時用它的 */
function ratesOf(ctx: ModuleContext, job: JobView, terms: Terms = termsOf(ctx, job)): JobRates {
  const def = defOf(ctx, job.occupation)
  const at = (f: (typeof PAY_FIELDS)[number]) => resolveAmount(ctx.state.seed, `occupation:${job.key}:${f}`, job.pay?.[f] ?? def?.pay[f])
  return { hourly: at('hourly'), revenue: terms.revenue ?? at('revenue'), commission: at('commission'), tips: at('tips') }
}

/** 底薪記進待發薪水嗎（職位的 when 優先，其次職業的）；沒有 economy 時照舊當場給 */
const paidMonthly = (ctx: ModuleContext, job: JobView): boolean => ctx.has('economy') && (job.pay?.when ?? defOf(ctx, job.occupation)?.pay.when) === 'month'

/** 一班：工作自己的 → 職業的 shift → 類別的預設 → 8 小時 30 精力 */
function shiftOf(ctx: ModuleContext, job: JobView): ShiftSpec {
  const def = defOf(ctx, job.occupation)
  return job.shift ?? def?.shift ?? dataOf(ctx.world).categories[def?.category ?? ''] ?? DEFAULT_SHIFT
}

const staminaFor = (shift: ShiftSpec, hours: number) => Math.round((shift.stamina * hours) / shift.hours)

// ---- 這一班的中斷與條件（貢獻點 shiftRisks、shiftTerms） ----

interface Risk extends ShiftRisk {
  module: string
}

function risksOf(ctx: ModuleContext, job: JobView): Risk[] {
  const out: Risk[] = []
  for (const c of ctx.gather<unknown>('shiftRisks', job)) {
    for (const raw of Array.isArray(c.value) ? c.value : [c.value]) {
      if (!isObj(raw)) continue
      const id = str(raw.id)
      const text = str(raw.text)
      if (!id || !text || typeof raw.chance !== 'number' || !Number.isFinite(raw.chance)) continue
      out.push({ module: c.module, id, text, chance: Math.min(1, Math.max(0, raw.chance)), ...(str(raw.hook) ? { hook: str(raw.hook) } : {}) })
    }
  }
  return out
}

interface Terms {
  /** 沒有人給流水時是 undefined（用職位、職業的） */
  revenue?: number
  /** 沒有人給分成時是 undefined（用職業的 commission） */
  share?: number
  factor: number
  whys: string[]
  bank?: true
}

/** 這份工作吃的技能加成（職業的優先，其次類別的）；沒寫、查不到、不是 0–1 的數當 0 */
function bonusOf(ctx: ModuleContext, job: JobView): number {
  const def = defOf(ctx, job.occupation)
  const code = def?.bonus ?? dataOf(ctx.world).categoryBonus[def?.category ?? '']
  const v = code ? ctx.query<unknown>('skills.bonus', code) : undefined
  return typeof v === 'number' && v > 0 && v <= 1 ? v : 0
}

function termsOf(ctx: ModuleContext, job: JobView): Terms {
  const shares: number[] = []
  let revenue: number | undefined
  let factor = 1
  const whys: string[] = []
  let bank = false
  for (const c of ctx.gather<ShiftTerms>('shiftTerms', job)) {
    const v = c.value
    if (!isObj(v)) continue
    if (v.bank === true) bank = true
    if (revenue === undefined && typeof v.revenue === 'number' && Number.isFinite(v.revenue) && v.revenue >= 0) revenue = v.revenue
    let used = false
    if (typeof v.share === 'number' && Number.isFinite(v.share) && v.share >= 0 && v.share <= 1) {
      shares.push(v.share)
      used = true
    }
    if (typeof v.factor === 'number' && Number.isFinite(v.factor) && v.factor >= 0) {
      factor *= v.factor
      used = true
    }
    if (used && str(v.why)) whys.push(str(v.why))
  }
  const bonus = bonusOf(ctx, job)
  if (bonus) {
    factor *= 1 + bonus
    whys.push('技能')
  }
  return { ...(revenue !== undefined ? { revenue } : {}), ...(shares.length ? { share: Math.min(...shares) } : {}), factor, whys, ...(bank ? { bank: true as const } : {}) }
}

// ---- 今天與本月 ----

const todayMinutes = (ctx: ModuleContext, key: string): number => {
  const t = stateOf(ctx).today[key]
  const d = stateOf(ctx).duty
  const day = dayNumberOf(ctx.state.time)
  return (t && t.day === day ? t.minutes : 0) + (d?.job.key === key && dayNumberOf(d.since) === day ? dutyMinutes(d, ctx.state.time) : 0)
}

/** 正在上的班到 at 為止算了幾分鐘 */
const dutyMinutes = (d: Duty, at: number): number => Math.max(0, Math.min((d.closing?.at ?? at) - d.since, d.room))

/** 正在上的班（正文已經寫下班、只等結算的不算） */
const onDuty = (ctx: ModuleContext): Duty | undefined => {
  const d = stateOf(ctx).duty
  return d && !d.closing ? d : undefined
}

const monthOf = (ctx: ModuleContext, key: string): { minutes: number; pay: number } => {
  const m = stateOf(ctx).month[key]
  return m && m.period === periodIndex(ctx.world.calendar, ctx.state.time, 'month') ? { minutes: m.minutes, pay: m.pay } : { minutes: 0, pay: 0 }
}

/** 今天還能上幾分鐘（一班 × 60 − 今天已上的；不會小於 0） */
const remainMinutes = (ctx: ModuleContext, job: JobView): number => Math.max(0, shiftOf(ctx, job).hours * 60 - todayMinutes(ctx, job.key))

/** 「上班」按鈕與沒指定工作時挑的那一份：在這裡、沒有另外寫動詞的 */
const jobHere = (ctx: ModuleContext): JobView | undefined => jobsOf(ctx).find((j) => !j.verb && atPlace(ctx, j.workplace))

// ---- 上班的試算（合理性與判定共用） ----

const clock = (t: number) => {
  const m = t % MINUTES_PER_DAY
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

/**
 * 工作地點還沒開（AI-56）：今天稍後會開的，回開門的時刻（先等到那時再上）；今天不會再開的回理由。開著時 null。
 * 寫了幾點開始的班不看營業時段（和照常過一天一樣）；有自己動詞的工作（開播）不管
 */
function opening(ctx: ModuleContext, job: JobView): { at: number } | { reason: string } | null {
  if (job.verb || job.from !== undefined) return null
  const open = (t: number) => ctx.query<boolean>('hours.isOpen', job.workplace, t) !== false
  const now = ctx.state.time
  if (open(now)) return null
  for (let t = now - (now % 30) + 30; t < dayStart(dayNumberOf(now)) + MINUTES_PER_DAY; t += 30) if (open(t)) return { at: t }
  return { reason: `${placeName(ctx, job.workplace)}現在沒開` }
}

const WORK_LABEL = '上班'
/** 照常上班最早從幾點開始（當天第幾分鐘；開得更早或一直開的地點） */
const WORK_FROM = 9 * 60
/** 寫了幾點開始的班：這個時刻以前的算前一天的夜裡 */
const NIGHT_UNTIL = 4 * 60

interface Plan {
  job: JobView
  shift: ShiftSpec
  /** 這一次要上的分鐘（已經夾在今天剩下的以內） */
  minutes: number
  /** 一步幾分鐘：照小時上班是 60，給了 minutes 的是 30 */
  step: 30 | 60
  /** 這一班的精力（依 minutes 算） */
  stamina: number
  /** 還沒開門：先等到這個時刻 */
  opensAt?: number
}

/**
 * 要上班的是哪一份（match.ts 的比對；職稱含職業的名稱與別名）。對到好幾份時：有動詞的（直播）讓開，
 * 只有一份在這裡就是它；還是好幾份就全部回傳（分不出來）
 */
function targetJobs(ctx: ModuleContext, jobs: JobView[], ref: string): JobView[] {
  let found = matchJobs(jobs, ref, (j) => {
    const def = defOf(ctx, j.occupation)
    return { id: j.key, ...(j.orgName ? { name: j.orgName } : {}), titles: [j.title, def?.name ?? '', ...(def?.aliases ?? [])] }
  })
  if (found.length > 1 && found.some((j) => !j.verb)) found = found.filter((j) => !j.verb)
  const here = found.filter((j) => atPlace(ctx, j.workplace))
  return here.length === 1 ? here : found
}

/** 要上的時數：params.hours（正數，可以有小數）；沒寫是 undefined */
function hoursArg(params: Record<string, unknown>): number | undefined | null {
  const h = params.hours
  if (h === undefined || h === null || h === '') return undefined
  const n = typeof h === 'string' ? Number(h.trim()) : h
  return typeof n === 'number' && Number.isFinite(n) && n >= 1 / 60 ? n : null
}

/** 要做的分鐘（只收系統送的）：30 的正倍數；沒寫是 undefined */
function minutesArg(cmd: { source: string; params: Record<string, unknown> }): number | undefined | null {
  const m = cmd.source === 'system' ? cmd.params.minutes : undefined
  if (m === undefined || m === null || m === '') return undefined
  const n = typeof m === 'string' ? Number(m.trim()) : m
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n % 30 === 0 ? n : null
}

/** 談好了、主角還沒答應的那一份：有指名時照名字找，沒指名時找這裡的 */
function pendingHere(ctx: ModuleContext, ref: string): string | null {
  const list = invitations(ctx)
  const job = ref ? matchesOf(list, ref)[0] : list.find((j) => atPlace(ctx, j.place))
  return job ? `還沒答應${job.name}的工作` : null
}

/** start：只是開始上班（start_shift），不看精力夠不夠上滿 */
function planOf(ctx: ModuleContext, cmd: { source: string; params: Record<string, unknown> }, start = false): Plan | { reason: string } {
  // 只管玩家按的、說的；系統排的（直播的一段一段、後續指令）照舊
  const byPlayer = cmd.source === 'ui' || cmd.source === 'intent'
  const params = cmd.params
  const jobs = jobsOf(ctx)
  const ref = str(params.job)
  // 被擋著不能上班時（例：拘留中人不在店裡），理由寫那個狀態，不寫「工作在哪裡」
  const stuck = byPlayer
    ? ctx.query<{ name: string; blocks?: string[]; until: number | null }[]>('body.statuses')?.find((t) => t.blocks?.includes('work_shift') && (t.until === null || t.until > ctx.state.time))
    : undefined
  if (stuck) return { reason: `${stuck.name}，現在做不了` }
  if (!jobs.length) return { reason: pendingHere(ctx, ref) ?? '主角現在沒有工作' }
  let job: JobView | undefined
  if (ref) {
    const found = targetJobs(ctx, jobs, ref)
    if (!found.length) return { reason: pendingHere(ctx, ref) ?? '沒有這份工作' }
    if (found.length > 1) return { reason: unclear(ctx, found.map((j) => ({ name: j.orgName ?? j.title, place: j.workplace }))) }
    job = found[0]!
    if (!atPlace(ctx, job.workplace) && onDuty(ctx)?.job.key !== job.key) return { reason: `${job.title}的工作在${placeName(ctx, job.workplace)}` }
  } else {
    // 沒指定哪一份時只挑沒有動詞的：有動詞的（直播）有自己的開始方式
    job = jobHere(ctx) ?? jobs.find((j) => j.key === onDuty(ctx)?.job.key)
    if (!job) return { reason: jobs.find((j) => j.refusal && atPlace(ctx, j.workplace))?.refusal ?? pendingHere(ctx, ref) ?? '這裡沒有主角的工作' }
  }
  const closed = byPlayer ? opening(ctx, job) : null
  if (closed && 'reason' in closed) return closed
  const shift = shiftOf(ctx, job)
  const remain = remainMinutes(ctx, job)
  const given = minutesArg(cmd)
  const step = given ? 30 : 60
  if (remain < (given ? step : 1)) return { reason: '今天的班已經上完了' }
  const asked = hoursArg(params)
  // 照小時上的，剩下不滿一小時也做得完（上班中是照分鐘算的）
  const minutes = Math.min(given ?? (asked ? Math.round(asked * 60) : Infinity), given ? Math.floor(remain / step) * step : remain)
  const stamina = staminaFor(shift, minutes / 60)
  if (ctx.has('body') && !start) {
    const have = ctx.query<{ value: number }>('body.stamina')?.value
    if (typeof have === 'number' && stamina > have) return { reason: `精力不夠（要 ${stamina}，現在 ${have}）` }
  }
  return { job, shift, minutes, step, stamina, ...(closed ? { opensAt: closed.at } : {}) }
}

// ---- 事件的文字 ----

function workedText(ctx: ModuleContext, p: Record<string, unknown>): string {
  const place = placeName(ctx, String(p.workplace))
  const minutes = Number(p.minutes)
  const verb = str(p.verb)
  if (!verb) return `在${place}上了 ${hoursText(minutes)} 小時的班（${String(p.title)}）`
  return `在${place}${verb}了 ${minutes % 60 ? `${minutes} 分鐘` : `${minutes / 60} 小時`}（${String(p.title)}）`
}

// ---- 指令：work_shift ----

/**
 * 還沒入職就說要做幾小時（試工、幫忙）：意圖解析送的、寫了時數、主角一份工作都沒有。時間與精力照算，
 * 工錢引擎不知道，正文寫了才記（萃取的 earn）。有等回覆的邀約時照舊要先答應；不是這種情形是 null
 */
function helpingOf(ctx: ModuleContext, cmd: { source: string; params: Record<string, unknown> }): { hours: number; stamina: number } | { reason: string } | null {
  const asked = hoursArg(cmd.params)
  if (cmd.source !== 'intent' || !asked || jobsOf(ctx).length || pendingHere(ctx, str(cmd.params.job))) return null
  const hours = Math.min(asked, DEFAULT_SHIFT.hours)
  const stamina = staminaFor(DEFAULT_SHIFT, hours)
  const have = ctx.has('body') ? ctx.query<{ value: number }>('body.stamina')?.value : undefined
  return typeof have === 'number' && stamina > have ? { reason: `精力不夠（要 ${stamina}，現在 ${have}）` } : { hours, stamina }
}

function helpOut(ctx: ModuleContext, { hours, stamina }: { hours: number; stamina: number }, out: Resolution): void {
  ctx.emit('time_advanced', { minutes: Math.round(hours * 60) })
  ctx.emit('helped_out', { hours })
  out.facts.push(`在${placeName(ctx, ctx.state.locationId)}幫忙做了 ${hours} 小時（還沒入職）`)
  if (ctx.has('body')) ctx.dispatch('modify_stamina', { delta: -stamina, reason: '幫忙上工' })
}

function workShift(ctx: ModuleContext, cmd: { source: string; params: Record<string, unknown> }, out: Resolution): void {
  const plan = planOf(ctx, cmd)
  if ('reason' in plan) {
    out.rejected.push(plan.reason)
    return
  }
  const { job, shift, step } = plan
  // 正在上班時先結清到現在的，再接著做
  const before = stateOf(ctx).duty
  if (before) closeDuty(ctx, before, ctx.state.time, out)
  if (plan.opensAt !== undefined) {
    out.facts.push(`先在${placeName(ctx, job.workplace)}等到 ${clock(plan.opensAt)} 開門`)
    ctx.emit('time_advanced', { minutes: plan.opensAt - ctx.state.time })
  }
  const terms = termsOf(ctx, job)
  const rates = ratesOf(ctx, job, terms)
  const risks = risksOf(ctx, job)
  const startTime = ctx.state.time
  const day = dayNumberOf(startTime)
  const period = periodIndex(ctx.world.calendar, startTime, 'month')

  // 一步一步（一小時，或半小時）：流水與小費各擲一次，再依序對每個中斷候選擲一次，第一個中的就停（這一步算做完）。
  // 半小時一步的，每步的量與中斷的機率都是每小時的一半
  const share = terms.share ?? rates.commission
  let revenue = 0
  let tips = 0
  let worked = 0
  let hit: Risk | undefined
  // 每一步的流水與收入取累計的差，加起來才等於整段的
  const steps: { revenue: number; pay: number }[] = []
  const payAt = (minutes: number) => Math.round((rates.hourly * (minutes / 60) + revenue * share + tips) * terms.factor)
  while (worked < plan.minutes) {
    const before = { revenue: Math.round(revenue), pay: payAt(worked) }
    const now = Math.min(step, plan.minutes - worked)
    const scale = now / 60
    worked += now
    if (rates.revenue) revenue += rates.revenue * (0.5 + ctx.rng.next()) * scale
    if (rates.tips) tips += rates.tips * (0.5 + ctx.rng.next()) * scale
    steps.push({ revenue: Math.round(revenue) - before.revenue, pay: payAt(worked) - before.pay })
    hit = risks.find((r) => ctx.rng.chance(r.chance * scale))
    if (hit) break
  }
  const pay = payAt(worked)
  const stamina = staminaFor(shift, worked / 60)
  // 每月發薪的：底薪那一份記進待發，其餘當場給
  const owed = paidMonthly(ctx, job) ? Math.min(pay, Math.round(rates.hourly * (worked / 60) * terms.factor)) : 0

  const who = whoOf(job)
  const payload: Record<string, unknown> = {
    ...who,
    occupation: job.occupation,
    title: job.title,
    workplace: job.workplace,
    ...(job.verb ? { verb: job.verb } : {}),
    minutes: worked,
    pay,
    ...(owed > 0 ? { owed } : {}),
    revenue: Math.round(revenue),
    share,
    factor: terms.factor,
    stamina,
    day,
    period,
    ...(hit ? { interrupted: { module: hit.module, entry: hit.id } } : {}),
    ...(step === 30 ? { steps } : {}),
  }
  ctx.emit('time_advanced', { minutes: worked })
  finishShift(ctx, job, payload, startTime, out)
  if (stamina > 0 && ctx.has('body')) ctx.dispatch('modify_stamina', { delta: -stamina, reason: job.verb ? job.title : `上班（${job.title}）` })
  if (hit) interrupt(ctx, job, hit, worked, out)
  // 本來就在上班、或被事情打斷：剩下的接著是上班中。只說上幾小時的做完就是下班
  if (!job.verb && (before?.job.key === job.key || (hit && cmd.source !== 'system')) && remainMinutes(ctx, job) > 0) beginDuty(ctx, job, hit)
}

/** 記一班、給錢（月薪的底薪記進待發） */
function finishShift(ctx: ModuleContext, job: JobView, payload: Record<string, unknown>, from: number, out: Resolution): void {
  const pay = Number(payload.pay)
  const owed = Number(payload.owed ?? 0)
  const worked = Number(payload.minutes)
  ctx.emit('shift_worked', payload)
  out.facts.push(workedText(ctx, payload))
  const terms = termsOf(ctx, job)
  const account = terms.bank ? ctx.query<{ id: string; kind: string }[]>('economy.accounts')?.find((a) => a.kind === 'bank')?.id : undefined
  if (pay - owed > 0 && ctx.has('economy')) ctx.dispatch('earn', { amount: pay - owed, what: `${job.title}，${hoursText(worked)} 小時`, category: '工作', ...(account ? { account } : {}) })
  if (owed > 0) ctx.dispatch('accrue_wage', { ref: job.key, name: job.title, amount: owed, from })
}

const whoOf = (job: JobView) => ({ job: job.key, ...(job.org ? { org: job.org } : {}), ...(job.position ? { position: job.position } : {}), ...(job.contract ? { contract: job.contract } : {}) })

function interrupt(ctx: ModuleContext, job: JobView, hit: Risk, worked: number, out: Resolution): void {
  ctx.emit('shift_interrupted', { ...whoOf(job), title: job.title, workplace: job.workplace, module: hit.module, entry: hit.id, text: hit.text, hour: worked / 60 })
  out.facts.push(hit.text)
  out.hooks.push({ ai: hit.hook ?? hit.text, player: hit.text })
}

// ---- 上班中（ADR 0084） ----

function beginDuty(ctx: ModuleContext, job: JobView, hit?: Risk): void {
  const duty: Duty = { job: structuredClone(job), since: ctx.state.time, room: remainMinutes(ctx, job), rolled: 0, stamina: 0, ...(hit ? { hit: { module: hit.module, entry: hit.id } } : {}) }
  ctx.emit('duty_started', { duty })
}

/** 扣掉到 at 為止還沒扣的精力 */
function tire(ctx: ModuleContext, d: Duty, at: number): number {
  const total = staminaFor(shiftOf(ctx, d.job), dutyMinutes(d, at) / 60)
  if (total > d.stamina && ctx.has('body')) ctx.dispatch('modify_stamina', { delta: d.stamina - total, reason: `上班（${d.job.title}）` })
  return Math.max(total, d.stamina)
}

/** 結算正在上的班：到 at 為止的分鐘。時間早就過了，這裡不推進 */
function closeDuty(ctx: ModuleContext, d: Duty, at: number, out: Resolution): void {
  const minutes = dutyMinutes(d, at)
  ctx.emit('duty_ended', {})
  if (minutes < 1) return
  const { job } = d
  const terms = termsOf(ctx, job)
  const rates = ratesOf(ctx, job, terms)
  const share = terms.share ?? rates.commission
  let revenue = 0
  let tips = 0
  for (let done = 0; done < minutes; done += 60) {
    const scale = Math.min(60, minutes - done) / 60
    if (rates.revenue) revenue += rates.revenue * (0.5 + ctx.rng.next()) * scale
    if (rates.tips) tips += rates.tips * (0.5 + ctx.rng.next()) * scale
  }
  const pay = Math.round((rates.hourly * (minutes / 60) + revenue * share + tips) * terms.factor)
  // 工作已經沒了：待發的那一份剛結清過，這裡直接給
  const owed = jobOf(ctx, job.key) && paidMonthly(ctx, job) ? Math.min(pay, Math.round(rates.hourly * (minutes / 60) * terms.factor)) : 0
  const stamina = tire(ctx, d, at)
  finishShift(ctx, job, {
    ...whoOf(job),
    occupation: job.occupation,
    title: job.title,
    workplace: job.workplace,
    minutes,
    pay,
    ...(owed > 0 ? { owed } : {}),
    revenue: Math.round(revenue),
    share,
    factor: terms.factor,
    stamina,
    day: dayNumberOf(d.since),
    period: periodIndex(ctx.world.calendar, d.since, 'month'),
    ...(d.hit ? { interrupted: d.hit } : {}),
  }, d.since, out)
}

const blocked = (ctx: ModuleContext) => ctx.query<{ blocks?: string[]; until: number | null }[]>('body.statuses')?.some((t) => t.blocks?.includes('work_shift') && (t.until === null || t.until > ctx.state.time)) === true

/** 時間過了一段：該結束的結算，還在上的扣精力、每滿一小時擲一次中斷 */
function dutyTick(ctx: ModuleContext, out: Resolution): void {
  const d = stateOf(ctx).duty
  if (!d) return
  const now = ctx.state.time
  if (d.closing) {
    // 同一輪正文後來過的時間也算進去（萃取先記下班、最後才推進時間）
    const { closing, ...open } = d
    return closeDuty(ctx, open, closing.turn === ctx.state.turn ? now : closing.at, out)
  }
  if (now - d.since >= d.room || blocked(ctx)) return closeDuty(ctx, d, now, out)
  const stamina = tire(ctx, d, now)
  const hours = Math.floor((now - d.since) / 60)
  let hit: Risk | undefined
  if (!d.hit && hours > d.rolled) {
    const risks = risksOf(ctx, d.job)
    for (let h = d.rolled; h < hours && !hit; h++) hit = risks.find((r) => ctx.rng.chance(r.chance))
  }
  if (stamina !== d.stamina || hours !== d.rolled) ctx.emit('duty_marked', { rolled: hours, stamina, ...(hit ? { hit: { module: hit.module, entry: hit.id } } : {}) })
  if (hit) interrupt(ctx, d.job, hit, hours * 60, out)
}

const dutyOf = (state: { modules: Record<string, unknown> }) => state.modules[OCCUPATION_ID] as OccupationState

/** 主角人就在那裡、現在可以上、還沒開始上的工作（直播這類有自己開始方式的不算；店沒開、做滿了、場景中不能上班的也不算） */
const idleHere = (ctx: ModuleContext) =>
  onDuty(ctx) || ctx.scene.commandBlocked('start_shift', 'intent')
    ? []
    : jobsOf(ctx).filter((j) => !j.verb && atPlace(ctx, j.workplace) && !('reason' in planOf(ctx, { source: 'intent', params: { job: j.key } }, true)))

/** 給 AI 看的一段：正在上班 */
function dutyText(ctx: ModuleContext, key: string): string {
  const d = onDuty(ctx)
  if (d?.job.key !== key) return ''
  const done = dutyMinutes(d, ctx.state.time)
  return `；正在上班：${clock(d.since)} 開始，已經 ${hoursText(done)} 小時，還有 ${hoursText(d.room - done)} 小時`
}

// ---- 給人看、給 AI 看 ----

function jobLine(ctx: ModuleContext, j: JobView, ids: boolean): string {
  const shift = shiftOf(ctx, j)
  const place = placeName(ctx, j.workplace)
  // 故事工作：店名和地點名不同時兩個都寫；意圖解析要拿 id 辭職
  const story = !j.occupation && !!j.orgName
  const where = story && j.orgName !== place ? `${j.orgName}，在${place}` : place
  const when = scheduleText(ctx, j, ' ')
  // 薪水寫給 AI：正文講的、調薪時比的都是這個數；講定過的照講定的寫（月薪就寫月薪）
  const own = (story ? ownJobs(ctx).find((x) => x.id === j.key)?.pay : undefined) ?? agreedPay(ctx, j)
  const hourly = own ? 0 : ratesOf(ctx, j).hourly
  const pay = own ? `${payTerms(ctx, own)}，` : hourly > 0 ? `時薪 ${money(ctx, Math.round(hourly))}，` : ''
  // 講定了一班幾小時的寫講定的（自己按仍可做滿職位表的一班）
  return `${j.title}（${where}${story && ids ? `；id：${j.key}` : ''}）：${pay}一班 ${Math.min(agreedOf(ctx, j)?.hours ?? shift.hours, shift.hours)} 小時，今天上了 ${hoursText(todayMinutes(ctx, j.key))} 小時，本月 ${hoursText(monthOf(ctx, j.key).minutes)} 小時${when ? `；上班日：${when}` : ''}${dutyText(ctx, j.key)}`
}

/** 狀態區：工作與等回覆的邀約；ids：給意圖解析（帶 id） */
const workText = (ids: boolean) => (ctx: ModuleContext) => {
  const lines = jobsOf(ctx).map((j) => `工作：${jobLine(ctx, j, ids)}`)
  const offers = invitationLine(ctx, ids)
  if (offers) lines.push(offers)
  return lines.length ? lines.join('\n') : null
}

function payText(ctx: ModuleContext, job: JobView): string {
  const day = ctx.query<{ day: number }>('economy.payday')?.day
  const owed = ctx.query<{ owed: number } | null>('economy.wage', job.key)?.owed ?? 0
  return `每月${day === -1 ? '月底' : ` ${day} 日`}・已累積 ${money(ctx, owed)}`
}

function invitationSections(ctx: ModuleContext): PanelSection[] {
  return invitations(ctx).map((j) => ({
    id: `offer:${j.id}`,
    title: `邀約：${j.name}`,
    note: untilText(ctx, j),
    rows: [
      {
        id: 'terms',
        name: j.name,
        label: '條件',
        text: `${j.title}（${placeName(ctx, j.place)}），${offerTerms(ctx, j)}，一班 ${j.hours} 小時`,
        buttons: [
          { label: '答應', command: 'take_job', params: { job: j.id } },
          { label: '不去', command: 'quit_job', params: { job: j.id } },
        ],
      },
    ],
  }))
}

function workSections(ctx: ModuleContext): PanelSection[] | null {
  const jobs = jobsOf(ctx)
  const offers = invitationSections(ctx)
  if (!jobs.length && !offers.length) return null
  const own = ownJobs(ctx)
  return [...offers, ...jobs.map((j): PanelSection => {
    const def = defOf(ctx, j.occupation)
    const rates = ratesOf(ctx, j)
    const shift = shiftOf(ctx, j)
    const terms = termsOf(ctx, j)
    const month = monthOf(ctx, j.key)
    // 故事工作：薪水寫談好的寫法（不寫換算後的時薪），第一列可以離職
    const story = own.find((x) => x.id === j.key)
    const rows: PanelRow[] = []
    if (story) rows.push({ id: 'pay', name: story.name, label: '薪水', text: payTerms(ctx, story.pay), buttons: [{ label: '離職', command: 'quit_job', params: { job: j.key } }] })
    else if (rates.hourly > 0) rows.push({ id: 'hourly', label: '時薪', text: money(ctx, rates.hourly) })
    if (rates.revenue > 0) rows.push({ id: 'share', label: '分成', text: `每小時流水約 ${money(ctx, rates.revenue)}，主角拿 ${percent(terms.share ?? rates.commission)}` })
    if (rates.tips > 0) rows.push({ id: 'tips', label: '小費', text: `每小時約 ${money(ctx, rates.tips)}` })
    if (terms.factor !== 1) rows.push({ id: 'factor', label: '收入倍率', text: `×${Math.round(terms.factor * 100) / 100}${terms.whys.length ? `（${terms.whys.join('、')}）` : ''}`, emphasis: terms.factor < 1 ? 'warn' : undefined })
    const usual = Math.min(agreedOf(ctx, j)?.hours ?? shift.hours, shift.hours)
    rows.push({ id: 'shift', label: '一班', text: `${usual} 小時，精力約 −${staminaFor(shift, usual)}` })
    const when = scheduleText(ctx, j)
    if (when) rows.push({ id: 'days', label: '上班日', text: when })
    rows.push({ id: 'today', label: '今天', text: `${hoursText(todayMinutes(ctx, j.key))} / ${shift.hours} 小時${onDuty(ctx)?.job.key === j.key ? '（上班中）' : ''}` })
    rows.push({ id: 'month', label: '本月', text: `${hoursText(month.minutes)} 小時，收入 ${money(ctx, month.pay)}` })
    if (paidMonthly(ctx, j)) rows.push({ id: 'payday', label: '發薪', text: payText(ctx, j) })
    return { id: `job:${j.key}`, title: j.title, note: story ? story.name : `${def?.name ?? j.occupation}・${placeName(ctx, j.workplace)}`, rows }
  })]
}

/** 意圖解析的說明：有工作時講上班；有故事工作或邀約時再接一句 */
function intentText(ctx: ModuleContext): string | null {
  const story = ownJobs(ctx).length > 0
  if (!story && !jobsOf(ctx).length) return null
  return story ? `${INTENT_TEXT}\n${STORY_INTENT_TEXT}` : INTENT_TEXT
}

// ---- 模組 ----

const INTENT_TEXT =
  '上班（要在工作的地方；job 寫上面「工作」裡的職位名稱或組織名稱，只有一份工作時可以省略）：\n' +
  '- 玩家說去上班、開始上班、到了工作的地方就做起工作 → start_shift。\n' +
  '- 上面寫著「正在上班」：在那裡過的時間自動算進這一班，做事、聊天、休息都不用再寫上班的指令，花了多久照常用 wait。\n' +
  '- 玩家要一次跳過一段班（上完今天的班、一直做到下班、直接上三小時）→ work_shift（說了幾小時才寫 hours）。\n' +
  '- 還沒做滿就要走、提早下班 → end_shift。\n' +
  '頂班、代班、加班、替人上播這類照安排做的工作也算上班；玩家用自己的帳號開播才用直播的指令。上班的收入、精力由引擎算。'

const EXTRACTION_TEXT =
  '狀態區「工作」裡已有的工作，上班的收入、精力、花的時間由引擎算：正文寫到上那份班時不要再用 earn、modify_stamina、wait 記一次。' +
  '臨時活、試工用 earn 記工錢，晚點給的加 "payday": true。'

/** 意圖解析回答「不是來上班的」：什麼都不發生，正文也不會知道問過 */
const notWorking = (cmd: { params: Record<string, unknown> }) => cmd.params.working === false || cmd.params.working === 'false'

/** 人在工作的地方、還沒開始上班時，每一輪都要意圖解析回答一次：只寫在用法裡時，發呆、聊天、傳訊息的那幾輪常常漏掉 */
const herePrompt: PromptFragment = {
  id: 'occupation.here',
  title: '主角是來上班的嗎',
  tasks: ['intent'],
  placement: 'state',
  order: 940,
  render: (ctx) => {
    const list = idleHere(ctx)
    if (!list.length) return null
    return `主角在工作的地方（${list.map((j) => `${j.title}，${placeName(ctx, j.workplace)}`).join('；')}），還沒開始上班。這一輪一定要送一次 start_shift，沒有別的指令時也要送，放在最前面：{"type":"start_shift","params":{"working":true}}。` +
      'working 看主角為什麼在這裡，不看在做什麼：來上班的寫 true，摸魚、聊天、做私事也是；不是來上班的寫 false（放假、已經下班、回來拿東西、陪別人來）。'
  },
}

/** 正文寫主角上工、下班：有工作（直播這類有自己開始方式的不算）時才送 */
const dutyPrompt: PromptFragment = {
  id: 'occupation.duty',
  title: '上工與下班',
  tasks: ['extraction'],
  group: 'deals',
  placement: 'state',
  order: 44,
  render: (ctx) => {
    const d = onDuty(ctx)
    if (d) return `主角正在上「${d.job.title}」的班。正文寫主角下班、收工回家了 → end_shift；中途休息、聊天、出去辦店裡的事不算。薪水與上班花的精力由遊戲算。`
    const jobs = jobsOf(ctx).filter((j) => !j.verb && remainMinutes(ctx, j) > 0)
    return jobs.length ? '主角現在沒在上班。正文寫主角在工作的地方上工了 → start_shift（job 寫上面的 id）；正文裡也下班了再加 end_shift。' : null
  },
}

/** 這一輪主角幫忙做了幾小時時才送的一段：正文常只寫「錢月底一起算」，不講數目也不提薪水，不提醒就只記成一句事實 */
const helpedPrompt: PromptFragment = {
  id: 'occupation.helped',
  title: '這一輪幫忙做的工錢',
  tasks: ['extraction'],
  group: 'deals',
  placement: 'state',
  order: 43,
  render: (ctx) => {
    const e = ctx.state.events.find((x) => x.type === 'helped_out' && x.turn === ctx.state.turn)
    return e
      ? `主角還沒入職就幫忙做了 ${Number(e.payload.hours)} 小時。先看正文有沒有附條件：要主角簽了、入職了才給（不簽就不算）的，這一輪不記。沒有附條件、說好給工錢的（只說「錢月底一起算」、沒講多少也是），一定記一筆 earn，不能只寫筆記：當場沒給的加 "payday": true；沒講數目就照講過的時薪或時數估。`
      : null
  },
}

export const occupationModule: GameModule<OccupationState> = {
  id: OCCUPATION_ID,
  extractionGroup: 'deals',
  name: '職業與上班',
  tier: 'common',
  chapter: '08 章',
  dependencies: ['core.space', 'core.time'],
  initState: () => ({ today: {}, month: {} }),
  checkData: (world) => occupationDataProblems(world),
  events: {
    ...storyEvents,
    // { hours }：還沒入職就做的幾小時，只給萃取的提醒看
    helped_out: { reduce: () => {} },
    shift_worked: {
      reduce(state, e) {
        const st = state.modules[OCCUPATION_ID] as OccupationState
        const p = e.payload
        const job = String(p.job)
        const minutes = Number(p.minutes)
        const day = Number(p.day)
        const period = Number(p.period)
        const t = st.today[job]
        st.today[job] = t && t.day === day ? { day, minutes: t.minutes + minutes } : { day, minutes }
        const m = st.month[job]
        st.month[job] = m && m.period === period ? { period, minutes: m.minutes + minutes, pay: m.pay + Number(p.pay) } : { period, minutes, pay: Number(p.pay) }
      },
      summary: (e, ctx) => workedText(ctx, e.payload),
      icon: 'briefcase',
    },
    duty_started: {
      reduce(state, e) {
        dutyOf(state).duty = structuredClone(e.payload.duty) as Duty
      },
      summary: (e) => `開始上班（${(e.payload.duty as Duty).job.title}）`,
      icon: 'briefcase',
      canUndo: (ctx, e) => stateOf(ctx).duty?.since === (e.payload.duty as Duty).since && !stateOf(ctx).duty?.stamina,
      undo: (ctx) => void ctx.emit('duty_ended', {}),
    },
    duty_marked: {
      reduce(state, e) {
        const d = dutyOf(state).duty
        if (d) Object.assign(d, structuredClone(e.payload))
      },
    },
    duty_closing: {
      reduce(state, e) {
        const d = dutyOf(state).duty
        if (d) d.closing = { at: Number(e.payload.at), turn: Number(e.payload.turn) }
      },
    },
    duty_ended: {
      reduce(state) {
        delete dutyOf(state).duty
      },
    },
    shift_interrupted: {
      reduce: () => {},
      summary: (e) => String(e.payload.text),
      icon: 'alert',
    },
  },
  // 離職、換職位（續約不算）：待發的當天付清；離開組織時那份工作的上班日一起清掉
  subscribe: [
    {
      // 玩家離開工作的地方就下班，算到動身那一刻。正文把主角帶到別處不算（跑腿、去倉庫；萃取也常把店所在的大樓記成移動）：正文寫下班用 end_shift
      id: 'occupation.left',
      events: ['moved', 'job_ended', 'org_left'],
      run(ctx, e, out) {
        const d = stateOf(ctx).duty
        if (!d) return
        if (e.type === 'moved') {
          if (e.source !== 'extraction' && !atPlace(ctx, d.job.workplace)) closeDuty(ctx, d, ctx.state.time - Number(e.payload.minutes ?? 0), out)
        } else if (d.job.key === (e.type === 'org_left' ? e.payload.org : e.payload.id)) closeDuty(ctx, d, ctx.state.time, out)
      },
    },
    {
      id: 'occupation.settle',
      events: ['org_left', 'position_changed'],
      run(ctx, e) {
        const org = str(e.payload.org)
        if (e.type === 'position_changed' && e.payload.renewed) return
        const schedule = e.type === 'org_left' ? scheduleOf(ctx, org) : undefined
        if (schedule) ctx.emit('job_schedule_set', { job: org, name: org, before: structuredClone(schedule), after: null })
        // 沒有待發的不送（沒有 economy 時查不到）
        if (org && ctx.query('economy.wage', org)) ctx.dispatch('settle_wage', { ref: org })
      },
    },
  ],
  ticks: [{ id: 'occupation.duty', interval: 'on_time_advance', run: (ctx, _span, out) => dutyTick(ctx, out) }],
  commands: [
    ...storyCommands,
    {
      type: 'start_shift',
      tier: 1,
      label: '開始上班',
      description: '主角開始上班：之後在工作的地方過的時間都算進這一班',
      sources: ['ui', 'intent', 'extraction', 'system'],
      // 用法寫在 occupation.intent、occupation.duty（有工作時才送）
      unlisted: true,
      params: { job: '哪一份工作（職位或組織的名稱；省略：這裡的工作）', working: 'false：主角不是來上班的' },
      validate(ctx, cmd) {
        if (notWorking(cmd)) return { ok: true }
        const d = stateOf(ctx).duty
        if (d) return moot('已經在上班了')
        const plan = planOf(ctx, cmd, true)
        return 'reason' in plan ? { ok: false, severity: 'reject', reason: plan.reason } : plan.job.verb ? { ok: false, severity: 'reject', reason: '這份工作有自己的開始方式' } : { ok: true }
      },
      resolve(ctx, cmd, out) {
        if (notWorking(cmd)) return
        const plan = planOf(ctx, cmd, true)
        if ('reason' in plan) return
        beginDuty(ctx, plan.job)
        out.facts.push(`開始上班（${plan.job.title}）`)
      },
    },
    {
      type: 'end_shift',
      tier: 1,
      label: '下班',
      description: '主角下班：結算這一班',
      sources: ['ui', 'intent', 'extraction', 'system'],
      unlisted: true,
      params: {},
      validate: (ctx) => (onDuty(ctx) ? { ok: true } : moot('主角沒有在上班')),
      resolve(ctx, cmd, out) {
        const d = onDuty(ctx)
        if (!d) return
        if (cmd.source === 'extraction') ctx.emit('duty_closing', { at: ctx.state.time, turn: ctx.state.turn })
        else closeDuty(ctx, d, ctx.state.time, out)
      },
    },
    {
      type: 'work_shift',
      tier: 1,
      label: WORK_LABEL,
      description: '一次跳過一段班：上完今天的班，或連做幾小時（在工作的地方；收入、精力、時間由引擎算）。只是到班、做起工作不用它，用 start_shift',
      sources: ['ui', 'intent', 'system'],
      // 收入、中斷、精力、花多久由引擎決定：萃取不能記（INV-64）
      judged: true,
      // minutes（半小時一步）不列在 params：只收系統送的，AI 看不到
      params: {
        job: '哪一份工作（職位或組織的名稱；省略：這裡的工作）',
        hours: '上幾小時（可以有小數；省略：今天剩下的）',
      },
      validate(_ctx, cmd) {
        if (minutesArg(cmd) === null) return { ok: false, severity: 'reject', reason: '時間要是 30 分鐘的倍數' }
        return hoursArg(cmd.params) === null ? { ok: false, severity: 'reject', reason: '時數要是正數' } : { ok: true }
      },
      plausibility(ctx, cmd) {
        const plan = helpingOf(ctx, cmd) ?? planOf(ctx, cmd)
        return 'reason' in plan ? { ok: false, severity: 'reject', reason: plan.reason } : { ok: true }
      },
      resolve(ctx, cmd, out) {
        const helping = helpingOf(ctx, cmd)
        if (helping && 'hours' in helping) helpOut(ctx, helping, out)
        else workShift(ctx, cmd, out)
      },
    },
  ],
  queries: {
    /** () → JobView[]：收集並檢查過的主角的工作 */
    jobs: (ctx) => jobsOf(ctx).map((j) => structuredClone(j)),
    /** () → 主角有沒有故事工作或等回覆的邀約 */
    hasStory: (ctx) => ownJobs(ctx).length > 0,
    /** (「上班」寫的 job) → 指到的那一份的 key；分不出來或沒有是 null */
    target: (ctx, ref) => {
      const found = targetJobs(ctx, jobsOf(ctx), str(ref))
      return found.length === 1 ? found[0]!.key : null
    },
    /** (organization 的 leave_job 寫的 org) → 指的故事工作 [{ id, name, gone? }] */
    quitting: (ctx, ref) => quitting(ctx, ref),
    /** (職業 id) → OccupationDef（複本）或 null */
    get: (ctx, id) => {
      const d = defOf(ctx, String(id))
      return d ? structuredClone(d) : null
    },
    /** (工作的 key) → { hourly, revenue, commission, tips }（落點；沒有的欄位是 0）或 null */
    rates: (ctx, key) => {
      const j = jobOf(ctx, key)
      return j ? ratesOf(ctx, j) : null
    },
    /**
     * ({ key, occupation, pay?, contract? }) → 還沒到職的職位的薪水（給人看的一句）或 null。
     * key 用到職之後那份工作的鍵，落點才和實際發的一樣（INV-67）。contract：分成寫在合約條文裡，這裡不寫
     */
    offerPay: (ctx, arg) => {
      const { key, occupation, position, pay: raw, contract } = (isObj(arg) ? arg : {}) as { key?: unknown; occupation?: unknown; position?: unknown; pay?: unknown; contract?: unknown }
      const id = str(occupation)
      if (!str(key) || !defOf(ctx, id)) return null
      const pay = isObj(raw) ? parsePay(raw) : undefined
      // 面試、介紹時講定的條件蓋過職位表的（入職卡寫的和之後發的是同一個數）
      const table: JobView = { key: str(key), title: '', occupation: id, workplace: '', ...(str(position) ? { position: str(position) } : {}), ...(pay ? { pay } : {}) }
      const agreed = agreedOf(ctx, table)
      const job = withSchedule(ctx, table, agreed?.hours ?? shiftOf(ctx, table).hours)
      const rates = ratesOf(ctx, job, { factor: 1, whys: [] })
      const day = paidMonthly(ctx, job) ? ctx.query<{ day: number }>('economy.payday')?.day : undefined
      const parts = [
        ...(rates.hourly > 0 ? [`時薪 ${money(ctx, rates.hourly)}`] : []),
        ...(rates.revenue > 0 ? [`每小時流水約 ${money(ctx, rates.revenue)}${contract ? '' : `，主角拿 ${percent(rates.commission)}`}`] : []),
        ...(rates.tips > 0 ? [`小費每小時約 ${money(ctx, rates.tips)}`] : []),
        ...(day !== undefined && rates.hourly > 0 ? [`每月${day === -1 ? '月底' : ` ${day} 日`}發`] : []),
        ...(agreed ? [scheduleText(ctx, agreed, ' '), agreed.hours !== undefined ? `一班 ${agreed.hours} 小時` : ''].filter((x): x is string => !!x) : []),
      ]
      return parts.length ? parts.join('，') : null
    },
    /** (工作的 key) → { hours, stamina } 或 null */
    shift: (ctx, key) => {
      const j = jobOf(ctx, key)
      return j ? { ...shiftOf(ctx, j) } : null
    },
    /** (工作的 key) → 今天上了幾分鐘（不是今天的記錄算 0） */
    today: (ctx, key) => todayMinutes(ctx, String(key)),
    /** (工作的 key) → { minutes, pay }（不是這個月的算 0） */
    month: (ctx, key) => monthOf(ctx, String(key)),
  },
  contributes: {
    /** 已經答應的故事工作 */
    jobs: (ctx) => storyViews(ctx),
    standing: (ctx) => storyStanding(ctx),
    /** 員工例外：故事工作的地點與它裡面 */
    hoursPass(ctx, locId: unknown) {
      const job = ownJobs(ctx).find((j) => j.offered === undefined && ctx.query<boolean>('core.space.within', String(locId), j.place) === true)
      return job ? { why: `主角在${job.name}工作` } : null
    },
    /**
     * 照常過一天（管線收集）：每份工作一天一班，時段是工作地點開門起（最早 WORK_FROM）一班那麼長、最晚到關門；
     * 已經過了一部分、或要讓開別的事時（shorten）上剩下的整點。精力不夠時不給（往後看時不管）。
     * 有自己動詞的工作（例：開播）要玩家自己開始。
     * 寫了上班日的只排那幾天（看開始那一刻是星期幾）；寫了幾點開始的從那時排滿一班、不看營業時段，04:00 以前的算那天夜裡
     */
    routine(ctx, { time: now, place: here }: { time: number; place: string }) {
      const ahead = now > ctx.state.time
      const day = dayStart(dayNumberOf(now))
      return jobsOf(ctx).flatMap((job) => {
        if (job.verb) return []
        const open = (t: number) => ctx.query<boolean>('hours.isOpen', job.workplace, t) !== false
        const shift = shiftOf(ctx, job)
        // 排班寫的一班（組織的工作），不超過一班
        const length = Math.min(agreedOf(ctx, job)?.hours ?? shift.hours, shift.hours) * 60
        const fixed = job.from
        let from = day + (fixed === undefined ? WORK_FROM : fixed + (fixed < NIGHT_UNTIL ? MINUTES_PER_DAY : 0))
        if (fixed === undefined) while (from < day + MINUTES_PER_DAY && !open(from)) from += 30
        if (!worksOn(ctx, job, from)) return []
        let to = from
        while (to < from + length && (fixed !== undefined || open(to))) to += 30
        const place = ctx.query<boolean>('core.space.within', here, job.workplace) ? here : job.workplace
        // 開始那天就是今天才扣掉今天已經上的
        const today = dayNumberOf(from) === dayNumberOf(ctx.state.time)
        const left = today ? remainMinutes(ctx, job) : shift.hours * 60
        const shorten = (a: number, b: number) => {
          const hours = Math.floor(Math.min(b - a, left, length) / 60)
          return hours < 1 ? null : { start: a, end: a + hours * 60, commands: [{ type: 'work_shift', params: { job: job.key, hours } }] }
        }
        const whole = shorten(Math.max(from, now + (ctx.query<{ minutes: number } | null>('core.space.route', here, place)?.minutes ?? 0)), to)
        if (!whole || (!ahead && staminaFor(shift, (whole.end - whole.start) / 60) > (ctx.query<{ value: number }>('body.stamina')?.value ?? Infinity))) return []
        return [{ ...whole, label: `上班（${job.title}）`, kind: { id: OCCUPATION_ID, name: '上班' }, place, shorten, ...(fixed !== undefined ? { late: true as const } : {}) }]
      })
    },
  },
  actions: [
    {
      id: 'occupation.work',
      label: WORK_LABEL,
      command: 'work_shift',
      icon: 'briefcase',
      order: 20,
      // 安靜的一輪（決定 D3）：有中斷時指令寫鉤子，改寫正文
      quiet: true,
      when: (ctx) => !!jobHere(ctx),
      params: (ctx) => ({ job: jobHere(ctx)?.key ?? '' }),
      hint(ctx) {
        const j = jobHere(ctx)
        if (!j) return null
        const remain = remainMinutes(ctx, j)
        // 沒排班的日子照樣能上，提示一聲
        const off = worksOn(ctx, j, ctx.state.time) ? '' : '今天沒有排班；'
        if (remain < 1) return `${off}${j.title}：今天的班已經上完了`
        const hours = Math.round(remain / 6) / 10
        const closed = opening(ctx, j)
        const wait = closed && 'at' in closed ? `${clock(closed.at)} 開門，先等到那時；` : ''
        return `${off}${wait}${j.title}：一次上完${onDuty(ctx) ? '剩下的' : ''} ${hours} 小時（想一段一段過就直接打字），精力約 −${staminaFor(shiftOf(ctx, j), hours)}`
      },
      // 不寫 blocked：灰掉的理由由引擎用 work_shift 的合理性試算（今天的班已經上完了、精力不夠）
    },
    {
      id: 'occupation.leave',
      label: '下班',
      command: 'end_shift',
      icon: 'briefcase',
      order: 21,
      quiet: true,
      when: (ctx) => !!onDuty(ctx),
      hint(ctx) {
        const d = onDuty(ctx)
        return d ? `${d.job.title}：${clock(d.since)} 開始，已經上了 ${hoursText(dutyMinutes(d, ctx.state.time))} 小時` : null
      },
    },
  ],
  tabs: [{ id: 'work', title: '工作', icon: 'briefcase', order: 25 }],
  panels: [{ id: 'occupation.work', title: '上班', icon: 'briefcase', order: 20, tab: 'work', when: (ctx) => jobsOf(ctx).length > 0 || invitations(ctx).length > 0, render: workSections, badge: (ctx) => invitations(ctx).length }],
  prompt: [
    { id: 'occupation.state', title: '工作', placement: 'state', tasks: ['narration'], order: 40, render: workText(false) },
    { id: 'occupation.state.ids', title: '工作', placement: 'state', tasks: ['intent'], order: 40, render: workText(true) },
    { id: 'occupation.intent', title: '上班', placement: 'setting', tasks: ['intent'], order: 40, render: intentText },
    jobsExtractionPrompt,
    helpedPrompt,
    herePrompt,
    dutyPrompt,
  ],
  extraction: [
    { id: 'occupation', segment: 'events', text: EXTRACTION_TEXT, grouped: EXTRACTION_TEXT.replace('不要再用 earn、modify_stamina、wait 記一次', '不要再用 earn 記一次') },
    { id: 'occupation.stamina', segment: 'events', group: 'look', text: '', grouped: '狀態區「工作」裡已有的工作，上班花的精力由遊戲算，不要另外記。' },
  ],
}
