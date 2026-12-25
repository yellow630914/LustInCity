// treatment 的指令（工單「指令」）。玩家（按鈕、自己的話）與正文（寫主角做了，ADR 0068）都能接受；不因為錢、地點、沒有卡而拒絕。
// 付款與欠款用後續指令（charge、owe、行事曆）；這裡不扣錢、不改部位的文字。

import type { Command, CommandHandler, ModuleContext, ValidationResult } from '../../../kernel'
import { dayNumberOf, dayStart, isGameTime, moot, parseClock } from '../../../kernel'
import { checkDebt, oldDebt, voidDebts } from './debts'
import { acceptedText, declinedText } from './events'
import { asked, byId, byName, clinicAt, countArg, countOf, daysArg, decisionTitle, done, findRef, itemsOf, money, moneyArg, more, nameArg, nameKeyOf, ownVisit, paidBefore, partsArg, stepOf, str, waiting, type Visit } from './logic'
import { DAY, DONE, NAME_MAX, TEXT_MAX, TREATMENT_ID, VISIT_MINUTE, type Treatment, type TreatmentStatus } from './types'

const OK: ValidationResult = { ok: true }
const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })

const newCard = (ctx: ModuleContext, name: string): Treatment => ({ id: `tr${ctx.state.nextSeq}`, name, status: 'proposed', place: ctx.state.locationId, at: ctx.state.time })

/** 改成已接受：記時間與輪次。還沒做：正文寫做完了（start 0）才算（使用者決定 2026-12-24） */
function markAccepted(ctx: ModuleContext, t: Treatment): void {
  t.status = 'accepted'
  t.acceptedAt = ctx.state.time
  t.acceptedTurn = ctx.state.turn
  t.pending = true
  delete t.stoppedStep
  delete t.opAt
  delete t.startAt
  delete t.performedTurn
}

/** 「鼻型微調（第二次）」 */
function againName(ctx: ModuleContext, name: string): string {
  const key = nameKeyOf(name)
  const n = itemsOf(ctx).filter((t) => nameKeyOf(t.name) === key).length + 1
  const suffix = `（第${'一二三四五六七八九十'[n - 1] ?? n}次）`
  const base = name.replace(/（第[^）]*次）$/, '')
  return `${[...base].slice(0, NAME_MAX - suffix.length).join('')}${suffix}`
}

/** 同一種再做一次的新卡：做什麼照舊，價錢、付款、回診重新來 */
function again(ctx: ModuleContext, old: Treatment): Treatment {
  const { effect, parts, days, upkeep, aliases } = old
  return { ...newCard(ctx, againName(ctx, old.name)), ...structuredClone({ ...(effect ? { effect } : {}), ...(parts ? { parts } : {}), ...(days ? { days } : {}), ...(upkeep ? { upkeep } : {}), ...(aliases ? { aliases } : {}) }) }
}

// ---- accept_treatment、decline_treatment ----

/** 玩家接受、不做時認的卡：主角不知道的那幾筆玩家指不到 */
const ownRef = (ctx: ModuleContext, ref: unknown) => {
  const t = findRef(ctx, ref)
  return t?.secret ? undefined : t
}
const refName = (ctx: ModuleContext, cmd: Command) => ownRef(ctx, cmd.params.treatment)?.name ?? nameArg(cmd.params.treatment)

const accept: CommandHandler = {
  type: 'accept_treatment',
  tier: 1,
  label: '接受療程',
  description: '主角決定做一個療程',
  sources: ['ui', 'intent'],
  unlisted: true,
  params: { treatment: '療程卡的 id 或名稱' },
  validate(ctx, cmd) {
    const card = ownRef(ctx, cmd.params.treatment)
    // 做完的可以再做一次
    if (card) return card.status === 'accepted' && !done(ctx, card) ? moot('已經接受了') : OK
    const ref = nameArg(cmd.params.treatment)
    if (!ref) return reject('沒有寫是哪一個療程')
    // 寫的是卡的 id、但那張卡已經不在：不拿 id 當名稱建卡
    return /^tr\d+$/.test(ref) ? reject('沒有這張療程卡') : OK
  },
  // 一定回傳內容（有沒有卡都一樣）：沒有的話 kernel 不理會意圖解析的 ask，猶豫的話會直接成立
  confirm(ctx, cmd) {
    const name = refName(ctx, cmd)
    const price = ownRef(ctx, cmd.params.treatment)?.price
    return { title: decisionTitle(name), summary: `決定做「${name}」${price ? `（談好的價錢 ${money(ctx, price)}）` : ''}` }
  },
  resolve(ctx, cmd, out) {
    const old = ownRef(ctx, cmd.params.treatment)
    const item: Treatment = !old ? { ...newCard(ctx, nameArg(cmd.params.treatment)), stub: true } : done(ctx, old) ? again(ctx, old) : structuredClone(old)
    markAccepted(ctx, item)
    item.changedTurn = ctx.state.turn
    ctx.emit('treatment_accepted', { item })
    out.facts.push(acceptedText(item, item.price ? money(ctx, item.price) : ''))
  },
}

const proposal = (ctx: ModuleContext, ref: unknown) => {
  const t = ownRef(ctx, ref)
  return t?.status === 'proposed' ? t : undefined
}

const decline: CommandHandler = {
  type: 'decline_treatment',
  tier: 1,
  label: '不做療程',
  description: '主角決定不做一個療程',
  sources: ['ui', 'intent'],
  unlisted: true,
  params: { treatment: '療程卡的 id 或名稱' },
  // 話裡有猶豫（ask）：什麼都不做，卡留著——不拿掉、不寫判定結果、也不提示
  validate: (ctx, cmd) => (cmd.ask || proposal(ctx, cmd.params.treatment) ? OK : reject('沒有這張等決定的療程')),
  resolve(ctx, cmd, out) {
    if (cmd.ask) return
    const t = proposal(ctx, cmd.params.treatment)!
    ctx.emit('treatment_declined', { id: t.id, name: t.name })
    out.facts.push(declinedText(t.name))
  },
}

// ---- record_treatment ----

/** 做完了或停掉了：同名的療程再被提出來是另一次 */
const finished = (ctx: ModuleContext, t: Treatment) =>
  t.status === 'stopped' || (t.status === 'accepted' && t.acceptedTurn !== ctx.state.turn && !!t.effect && stepOf(ctx, t) >= DONE && !more(t))

/**
 * id → 名稱相同 → 這一輪剛接受、還沒有內容的那一張；都沒有就用 name 建新的。
 * 只寫名稱、又是新的提案（proposed，對到做完或停掉的卡）：另開一張。寫 id 的、付尾款的、正文又寫「做了」的照舊併進去
 * （要再做一次由玩家自己說，accept_treatment）。主角不知道的那幾筆，只有寫了 secret 或 known 才用名稱對
 */
function target(ctx: ModuleContext, params: Record<string, unknown>): { card?: Treatment; name: string; redo?: Treatment } {
  const name = nameArg(params.name)
  const card = byId(ctx, params.id)
  if (card || !name) return { card, name }
  const hit = byName(ctx, name)
  const same = hit?.secret && !str(params.secret) && !knows(params) ? undefined : hit
  if (same && params.status === 'proposed' && finished(ctx, same)) return { name, redo: same }
  return { card: same ?? itemsOf(ctx).find((t) => t.status === 'accepted' && t.acceptedTurn === ctx.state.turn && !t.effect && !t.secret), name }
}

/** 正文寫主角知道了 */
const knows = (params: Record<string, unknown>) => params.known === true || params.known === 'true'


const STATUSES: TreatmentStatus[] = ['proposed', 'accepted', 'stopped']

/** 照萃取寫的改卡（只動有寫、看得懂的欄位） */
function apply(ctx: ModuleContext, t: Treatment, params: Record<string, unknown>, isNew: boolean): void {
  const effect = str(params.effect, TEXT_MAX)
  const parts = partsArg(params.parts)
  const upkeep = str(params.upkeep, TEXT_MAX)
  const price = moneyArg(params.price)
  const days = daysArg(params.days)
  // 照短稱建的卡第一次補齊：可以改成全名，短稱留著比對
  if (t.stub && (effect || parts || price !== undefined)) {
    const name = nameArg(params.name)
    if (name && nameKeyOf(name) !== nameKeyOf(t.name)) {
      t.aliases = [...(t.aliases ?? []), t.name]
      t.name = name
    }
    delete t.stub
  }
  if (effect) t.effect = effect
  if (parts) t.parts = parts
  if (upkeep) t.upkeep = upkeep
  if (price !== undefined) t.price = price
  const times = countArg(params.times)
  if (times !== undefined && times > 1) t.times = times
  if (days !== undefined && isGameTime(ctx.state.time + days * DAY)) t.days = days
  // 主角不知道的：新的那一筆直接算已經開始
  const secret = str(params.secret, TEXT_MAX)
  if (secret && (isNew || t.secret)) {
    t.secret = secret
    if (isNew) {
      t.status = 'accepted'
      t.acceptedAt = ctx.state.time
      t.acceptedTurn = ctx.state.turn
    }
  }
  if (t.secret) {
    // 不是主角花錢做的
    delete t.price
    if (knows(params)) delete t.secret
    if (params.status === 'stopped' && t.status === 'accepted') {
      t.stoppedStep = stepOf(ctx, t)
      t.status = 'stopped'
    }
    return
  }
  // 寫 0：這一次不用主角付（免費、別人請、已含在別筆費用裡）
  if (str(params.price) === '0') delete t.price

  const status = STATUSES.find((s) => s === params.status)
  if (status === 'stopped') {
    // 停在當時那一格。還在等決定的卡不照做：那等於替玩家說不做
    if (t.status === 'accepted') {
      t.stoppedStep = stepOf(ctx, t)
      t.status = 'stopped'
    } else if (isNew) t.status = 'stopped'
    return
  }
  if (t.status === 'accepted' || !status) return
  // 同一項還在等玩家回答：只記細節，照「等主角決定」
  if (status === 'accepted' && !asked(ctx, t.name)) markAccepted(ctx, t)
  // 停掉的卡不因為提案變回等決定；再被提案的另開一張（target）
  else if (t.status !== 'stopped') t.status = 'proposed'
}

/** start 欄：幾天後才做（0＝做了）或「未定」；看不懂時 undefined */
function startArg(v: unknown): number | 'unknown' | undefined {
  const s = str(v)
  if (s === '未定' || s === '待定') return 'unknown'
  return s === '0' ? 0 : daysArg(v)
}

/** 照 start 改「什麼時候做」要改到的欄位（null＝清掉） */
function startSet(ctx: ModuleContext, t: Treatment, v: unknown): { opAt?: number | null; pending?: true | null; startAt?: number | null } | undefined {
  const start = startArg(v)
  if (start === undefined) return undefined
  if (start === 'unknown') return t.pending ? undefined : { pending: true, opAt: null, startAt: null }
  // 0：還沒做的那一張現在做了；已經在做的不動
  if (start === 0) return waiting(t) ? { startAt: ctx.state.time, opAt: null, pending: null } : undefined
  const at = dayStart(dayNumberOf(ctx.state.time) + start)
  return isGameTime(at + DAY) && at !== t.opAt ? { opAt: at, pending: null, startAt: null } : undefined
}

/** 改天才做：只有還沒做的、或這一輪剛接受的記得下來（已經在做的不因為後來寫了日子又變回沒做） */
function setStart(ctx: ModuleContext, t: Treatment, v: unknown): void {
  if (t.status !== 'accepted' || !(waiting(t) || t.acceptedTurn === ctx.state.turn)) return
  for (const [k, x] of Object.entries(startSet(ctx, t, v) ?? {})) {
    if (x === null) delete (t as unknown as Record<string, unknown>)[k]
    else (t as unknown as Record<string, unknown>)[k] = x
  }
}

/**
 * 回診：next 是幾天後，at 是幾點。沒寫幾點時，同一天已經約好的照舊、其他 14:00；那天玩家自己記了回診就照那一筆。
 * 原本有一筆就換掉
 */
function setNext(ctx: ModuleContext, t: Treatment, days: number, at: unknown): void {
  const day = dayStart(dayNumberOf(ctx.state.time) + days)
  const kept = t.next !== undefined && dayNumberOf(t.next) === dayNumberOf(day) ? t.next - day : undefined
  const start = day + (parseClock(at) ?? kept ?? VISIT_MINUTE)
  if (!isGameTime(start + DAY)) return
  t.next = ownVisit(ctx, t, start)?.start ?? start
}

function syncVisit(ctx: ModuleContext, t: Treatment): void {
  const old = (ctx.query<Visit[]>('core.calendar.entries') ?? []).filter((e) => e.owner === TREATMENT_ID && e.ref === t.id)
  const own = ownVisit(ctx, t, t.next!)
  if (!own && old.length === 1 && old[0]!.start === t.next) return
  for (const e of old) ctx.dispatch('cancel_calendar_entry', { id: e.id })
  if (!own) ctx.dispatch('add_calendar_entry', { title: `回診：${t.name}`, start: t.next, ref: t.id })
}

/** 扣款付給誰：還舊欠款時照欠款的債主，不另外寫 */
function payee(ctx: ModuleContext, t: Treatment, debt: unknown): string | undefined {
  const clinic = !debt && t.place ? clinicAt(ctx, t.place) : null
  return clinic ? ctx.query<{ name: string }>('core.space.find', clinic.place)?.name : undefined
}

/** 把這一輪付的錢記到卡上：付得出來才算已付；付不出、記成帳單的另外記（核欠款時扣掉）；付不出的還款什麼都不記 */
function notePaid(ctx: ModuleContext, t: Treatment, amount: number): void {
  const debt = ctx.has('economy') ? oldDebt(ctx, t) : undefined
  const ok = ctx.query<boolean>('economy.chargeable', amount, debt?.id, t.name, payee(ctx, t, debt)) !== false
  if (!ok && debt) return
  const key = ok ? 'paid' : 'billed'
  if (Number.isSafeInteger((t[key] ?? 0) + amount)) t[key] = (t[key] ?? 0) + amount
}

/** 這一輪付掉的錢：扣款只記一次；以前欠著的那一筆一起減少。seen：前幾輪付過的，由 economy 標一行、不扣 */
function charge(ctx: ModuleContext, t: Treatment, amount: number, account: unknown, seen: boolean): void {
  if (!ctx.has('economy')) return
  const debt = oldDebt(ctx, t)
  const to = payee(ctx, t, debt)
  // ref：按「補記」扣下時認得是哪一張卡（logic.ts 的 againCharge）
  ctx.dispatch('charge', { amount, what: t.name, ref: t.id, once: true, ...(to ? { to } : {}), ...(debt ? { debt: debt.id } : {}), ...(account ? { account } : {}), ...(seen ? { seen: true } : {}) })
}

/**
 * 分次做的：做完一次記一筆。第幾次照萃取寫的，不比記過的大就是回頭提到（重送也不會多記）；同一天只記一次
 */
function noteSession(ctx: ModuleContext, t: Treatment, had: number, session: number): void {
  if (t.status !== 'accepted' || waiting(t) || t.secret) return
  const n = Math.min(session, t.times ?? session)
  const last = t.log?.at(-1)
  // 第 1 次只在套餐上記（單次的療程不用紀錄）
  if (n <= had || (!t.times && n < 2) || (last && dayNumberOf(last.at) === dayNumberOf(ctx.state.time))) return
  t.log = [...(t.log ?? []), { n, at: ctx.state.time }]
}

const record: CommandHandler = {
  type: 'record_treatment',
  tier: 2,
  // 這一輪付的療程錢由它扣：同一批的 spend 後到，才知道不要再記一次（大額的也不會多出一張付款卡）
  early: true,
  label: '療程',
  description: '照正文記下一個療程',
  sources: ['extraction'],
  // 用法由狀態片段 treatment.extraction 說明（只在用得到的時候出現）
  unlisted: true,
  params: { id: '清單上的 id', name: '短名稱', status: 'proposed／accepted／stopped', secret: '主角不知道的真相', known: 'true：主角知道了', effect: '完成之後的樣子', parts: '部位 id', price: '總價', times: '套餐共幾次', session: '這一輪做完的是第幾次', paid: '這一輪付掉的', account: '怎麼付的（帳戶 id）', days: '幾天', upkeep: '保養', next: '幾天後回診', at: '回診幾點 HH:MM', start: '改天才做的：幾天後，或「未定」；做完寫 0' },
  validate(ctx, cmd) {
    const name = byId(ctx, cmd.params.id)?.name ?? nameArg(cmd.params.name)
    // 按了「不做」之後那張卡已經拿掉：照事件裡的名稱與 id 認
    const no = ctx.state.events.some(
      (e) => e.turn === ctx.state.turn && e.type === 'treatment_declined' && (e.payload.id === cmd.params.id || (!!name && nameKeyOf(String(e.payload.name)) === nameKeyOf(name))),
    )
    if (no) return reject('主角這一輪決定不做')
    return name ? OK : reject('沒有寫是哪一個療程')
  },
  // 正文寫主角做了（從「不是已接受」變成 accepted）：重大決定，一則通知（ADR 0068）。主角不知道的不是主角的決定
  confirm(ctx, cmd) {
    const p = cmd.params
    const { card, name } = target(ctx, p)
    if (p.status !== 'accepted' || card?.status === 'accepted' || card?.secret || (!card && str(p.secret))) return null
    const title = card?.name ?? name
    return asked(ctx, title) ? null : { title: decisionTitle(title), summary: `決定做「${title}」` }
  },
  resolve(ctx, cmd) {
    const p = cmd.params
    const { card: before, name, redo } = target(ctx, p)
    const item = before ? structuredClone(before) : redo ? again(ctx, redo) : newCard(ctx, name)
    apply(ctx, item, p, !before)
    const unstarted = !before || before.status !== 'accepted' || waiting(before)
    // 寫了第幾次就是做了（沒另外寫 start 也算）
    const session = item.secret ? undefined : countArg(p.session)
    setStart(ctx, item, p.start ?? (session ? 0 : undefined))
    // 慢慢變化的這時只是開始，不算做完（費用不在這一輪結清，不自動記欠款）
    if (unstarted && item.status === 'accepted' && !waiting(item) && !item.days && !item.secret) item.performedTurn = ctx.state.turn
    noteSession(ctx, item, before ? countOf(before) : 0, session ?? (unstarted ? 1 : 0))
    // 玩家沒接受過的不扣錢（不管萃取寫什麼狀態）；同一輪同金額送兩次只扣一次
    const mark = `${ctx.state.turn}:${moneyArg(p.paid)}`
    const paid = item.acceptedAt !== undefined && item.status !== 'proposed' && !item.secret && item.paidMark !== mark ? moneyArg(p.paid) : undefined
    // 前幾輪付過的又寫一次：卡上的已付不動，扣款標一行（玩家可以補記）
    const seen = paid !== undefined && !cmd.again && paidBefore(ctx, item, paid)
    if (paid !== undefined && !seen) {
      notePaid(ctx, item, paid)
      item.paidMark = mark
    }
    // 回診只排給已經接受、也做了的（還在等決定的沒有約；還沒做的，正文講的「一週後拆線」是做完之後的事）
    const next = waiting(item) || item.secret ? undefined : daysArg(p.next)
    if (next !== undefined && item.status === 'accepted') setNext(ctx, item, next, p.at)
    const changed = (k: 'status' | 'effect' | 'parts' | 'days' | 'opAt' | 'pending' | 'startAt') => JSON.stringify(before?.[k]) !== JSON.stringify(item[k])
    if ((['status', 'effect', 'parts', 'days', 'opAt', 'pending', 'startAt'] as const).some(changed)) item.changedTurn = ctx.state.turn
    if (!before || JSON.stringify(before) !== JSON.stringify(item)) ctx.emit('treatment_recorded', { item, ...(before ? { before: structuredClone(before) } : {}) })

    if (paid !== undefined) charge(ctx, item, paid, p.account, seen)
    if (next !== undefined && item.status === 'accepted' && item.next !== undefined) syncVisit(ctx, item)
    checkDebt(ctx, item)
    voidDebts(ctx)
  },
}

// ---- 玩家直接改（ADR 0046） ----

/** 改到的欄位（null＝清掉）；沒有要改的或寫壞了回傳理由 */
function editOf(ctx: ModuleContext, params: Record<string, unknown>): { ok: true; card: Treatment; set: Record<string, unknown> } | { ok: false; reason: string } {
  const card = byId(ctx, params.id)
  if (!card) return { ok: false, reason: '沒有要改的' }
  const set: Record<string, unknown> = {}
  const name = nameArg(params.name)
  if (name && name !== card.name) set.name = name
  for (const k of ['effect', 'upkeep'] as const) {
    if (typeof params[k] !== 'string') continue
    const v = str(params[k], TEXT_MAX)
    if (v !== (card[k] ?? '')) set[k] = v || null
  }
  if (params.days !== undefined && params.days !== null) {
    const clear = str(params.days) === '' || Number(params.days) === 0
    const days = daysArg(params.days)
    if (!clear && (days === undefined || !isGameTime(ctx.state.time + days * DAY))) return { ok: false, reason: '天數要是正整數' }
    if (days !== card.days) set.days = days ?? null
  }
  // 玩家自己改「什麼時候做」：幾天後，0＝已經做了
  if (card.status === 'accepted') Object.assign(set, startSet(ctx, card, params.start))
  // 停掉：停在當時那一格
  if (card.status === 'accepted' && params.stop === true) Object.assign(set, { status: 'stopped', stoppedStep: stepOf(ctx, card) })
  return Object.keys(set).length ? { ok: true, card, set } : { ok: false, reason: '沒有要改的' }
}

const edit: CommandHandler = {
  type: 'edit_treatment',
  tier: 1,
  label: '改療程',
  description: '玩家直接改一張療程卡',
  sources: ['ui'],
  instant: true,
  unlisted: true,
  params: { id: '療程卡的 id', name: '名稱', effect: '效果', days: '幾天', upkeep: '保養', start: '幾天後做（0＝做了）', stop: 'true：停掉' },
  validate(ctx, cmd) {
    const r = editOf(ctx, cmd.params)
    return r.ok ? OK : reject(r.reason)
  },
  resolve(ctx, cmd) {
    const r = editOf(ctx, cmd.params)
    if (!r.ok) return
    const item = { ...structuredClone(r.card), ...structuredClone(r.set) } as unknown as Record<string, unknown>
    for (const [k, v] of Object.entries(r.set)) if (v === null) delete item[k]
    if (r.set.name !== undefined) delete item.stub
    ctx.emit('treatment_edited', { id: r.card.id, was: r.card.name, set: r.set, item })
  },
}

const del: CommandHandler = {
  type: 'delete_treatment',
  tier: 1,
  label: '刪療程',
  description: '玩家直接刪掉一張療程卡',
  sources: ['ui'],
  instant: true,
  unlisted: true,
  params: { id: '療程卡的 id' },
  validate: (ctx, cmd) => (byId(ctx, cmd.params.id) ? OK : reject('沒有要改的')),
  resolve(ctx, cmd) {
    const t = byId(ctx, cmd.params.id)!
    ctx.emit('treatment_deleted', { id: t.id, name: t.name, ...(t.secret ? { secret: true } : {}) })
  },
}

export const treatmentCommands: CommandHandler[] = [accept, decline, record, edit, del]
