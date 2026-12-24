// 刺青與紋身的指令與事件。
//
// 店裡：玩家決定了才刺（按鈕、自己的話），扣錢、花時間。貼紙：貼上用掉一張。紋身隨時可以清空。
// 正文寫到的由萃取記；刺青（刺、改、除掉）是重大決定，和店裡做的用同一個標題（ADR 0068）。

import type { CommandHandler, EventDef, GameState, ModuleContext, ValidationResult } from '../../../kernel'
import { MINUTES_PER_DAY } from '../../../kernel'
import { dataOf, KINDS, kindOf, money, SIZES, spotOf, stateOf, stickerOf, studioHere, studioOpen, TATTOOS_ID, textArg, type Kind, type Size, type Tattoo, type TattoosState } from './logic'

const OK: ValidationResult = { ok: true }
const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })
const slice = (state: Pick<GameState, 'modules'>) => (state.modules[TATTOOS_ID] ??= { ink: {}, temp: {} }) as TattoosState

interface Payload {
  kind: Kind
  spot: string
  /** 位置的名稱（給摘要用） */
  name: string
  /** 沒有＝清空 */
  item?: Tattoo
  before?: Tattoo
}
const payload = (e: { payload: unknown }) => e.payload as Payload
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

function set(ctx: ModuleContext, type: string, spot: { id: string; name: string }, kind: Kind, text: string): void {
  const before = stateOf(ctx)[kind][spot.id]
  const { time } = ctx.state
  const item: Tattoo | undefined = text ? { text, at: time, ...(kind === 'temp' ? { until: time + dataOf(ctx.world).days * MINUTES_PER_DAY } : {}) } : undefined
  ctx.emit(type, { kind, spot: spot.id, name: spot.name, ...(item ? { item } : {}), ...(before ? { before: structuredClone(before) } : {}) })
}

const reduce: EventDef['reduce'] = (state, e) => {
  const p = payload(e)
  if (p.item) slice(state)[p.kind][p.spot] = structuredClone(p.item)
  else delete slice(state)[p.kind][p.spot]
}
const summary = (p: Payload) => (p.item ? `${p.name}的${KINDS[p.kind]}：${p.item.text}` : `${p.name}的${KINDS[p.kind]}沒有了`)

export const tattooEvents: Record<string, EventDef> = {
  /** 店裡刺的、畫的、除掉的，貼上的貼紙，玩家清掉的紋身 */
  tattoo_set: { reduce, summary: (e) => summary(payload(e)), icon: 'heart', undo: true },
  /** 照正文記的（可撤銷） */
  tattoo_recorded: {
    reduce,
    summary: (e) => summary(payload(e)),
    // 只有正文替主角刺、改、除掉刺青會用到（ADR 0068）
    notice(e, _ctx, told) {
      if (!told) return null
      const { name, item, before } = payload(e)
      if (!item) return `主角除掉了${name}的刺青。`
      return before ? `主角把${name}的刺青改成「${item.text}」。` : `主角在${name}刺了青：「${item.text}」。`
    },
    icon: 'heart',
    undo: (ctx, e) => {
      const { before, item: _item, ...p } = payload(e)
      ctx.emit('tattoo_reverted', { ...p, ...(before ? { item: before } : {}) })
    },
    // 之後又改過就不能退回
    canUndo: (ctx, e) => same(stateOf(ctx)[payload(e).kind][payload(e).spot], payload(e).item),
  },
  tattoo_reverted: { reduce },
  /** 紋身到期 */
  tattoo_faded: { reduce, summary: (e) => `${payload(e).name}的紋身掉了`, icon: 'heart' },
}

/** 店裡花多久（分鐘） */
const MINUTES: Record<Size, number> = { 小: 60, 中: 150, 大: 360 }
const TEMP_MINUTES = 20
const CLEAR_MINUTES = 60

interface Job {
  spot: { id: string; name: string }
  kind: Kind
  /** 空的＝除掉 */
  text: string
  price: number
  minutes: number
}

function jobOf(ctx: ModuleContext, p: Record<string, unknown>): { ok: true; job: Job } | { ok: false; reason: string } {
  const no = (reason: string) => ({ ok: false as const, reason })
  const kind = kindOf(p.kind) ?? 'ink'
  const spot = spotOf(ctx, p.spot)
  if (!spot) return no('還沒決定在身上哪個位置')
  const text = p.cleared === true ? '' : textArg(p.text)
  if (!text && p.cleared !== true) return no('還沒決定圖案')
  if (text === (stateOf(ctx)[kind][spot.id]?.text ?? '')) return no(text ? `${spot.name}已經是這個圖案` : `${spot.name}沒有${KINDS[kind]}`)
  const { prices, designs } = dataOf(ctx.world)
  const size = SIZES.find((s) => s === p.size) ?? designs.find((d) => d.text === text)?.size ?? '小'
  if (!text) return { ok: true, job: { spot, kind, text, price: prices.clear, minutes: CLEAR_MINUTES } }
  return { ok: true, job: { spot, kind, text, price: kind === 'temp' ? prices.temp : prices.ink[size], minutes: kind === 'temp' ? TEMP_MINUTES : MINUTES[size] } }
}

/** 「哪一個決定」的標題：get_tattoo 與 record_tattoo 要一字不差（ADR 0068） */
const tattooTitle = (spot: { name: string }, kind: Kind) => `${spot.name}${KINDS[kind]}`

const jobText = (j: Pick<Job, 'spot' | 'kind' | 'text'>, replacing: boolean) => (!j.text ? `除掉${j.spot.name}的${KINDS[j.kind]}` : `在${j.spot.name}${j.kind === 'ink' ? (replacing ? '把刺青改成' : '刺') : '畫紋身：'}「${j.text}」`)

const getTattoo: CommandHandler = {
  type: 'get_tattoo',
  tier: 1,
  label: '刺青',
  description: '主角在刺青店決定刺、改、除掉刺青，或畫紋身（錢與時間由遊戲算）',
  sources: ['ui', 'intent'],
  // 用法由狀態片段 tattoos.intent 說明（在店裡才出現）
  unlisted: true,
  params: { kind: '刺青／紋身', spot: '位置', text: '圖案與顏色', size: '小／中／大', cleared: '除掉寫 true' },
  validate(ctx, cmd) {
    const r = jobOf(ctx, cmd.params)
    if (!r.ok) return reject(r.reason)
    const why = ctx.has('economy') ? ctx.query<string | null>('economy.canPay', r.job.price) : null
    return why ? reject(why) : OK
  },
  plausibility(ctx) {
    if (!studioHere(ctx)) return reject('要在刺青店才能刺')
    return studioOpen(ctx) ? OK : reject('刺青店現在沒開')
  },
  // 話裡有猶豫（ask）時先問；按鈕與說定了的話直接成立
  confirm(ctx, cmd) {
    const r = jobOf(ctx, cmd.params)
    if (!r.ok) return null
    const what = jobText(r.job, !!stateOf(ctx)[r.job.kind][r.job.spot.id])
    const title = r.job.text ? tattooTitle(r.job.spot, r.job.kind) : `除掉${tattooTitle(r.job.spot, r.job.kind)}`
    return { title, summary: `${what}：${money(ctx, r.job.price)}` }
  },
  resolve(ctx, cmd, out) {
    const r = jobOf(ctx, cmd.params)
    if (!r.ok) return
    const { spot, kind, text, price, minutes } = r.job
    const what = jobText(r.job, !!stateOf(ctx)[kind][spot.id])
    if (ctx.has('economy')) ctx.dispatch('charge', { amount: price, what: `${spot.name}的${KINDS[kind]}`, category: '打理', once: true })
    if (!ctx.state.scene) ctx.emit('time_advanced', { minutes })
    set(ctx, 'tattoo_set', spot, kind, text)
    out.facts.push(`${what}（${money(ctx, price)}，已經做好）`)
  },
}

/** 確認卡上的刺青要多少錢（貢獻點 heldMoney） */
export const heldTattoos = (ctx: ModuleContext, cards: { command: { type: string; params: Record<string, unknown> }; refused: boolean; event?: string }[]) =>
  cards.flatMap(({ command, refused, event }) => {
    const r = command.type === 'get_tattoo' ? jobOf(ctx, command.params) : null
    return r?.ok ? [{ amounts: [r.job.price], what: `${r.job.spot.name}的${KINDS[r.job.kind]}`, refused, event }] : []
  })

const applySticker: CommandHandler = {
  type: 'apply_sticker',
  tier: 1,
  label: '貼上',
  description: '主角把一張紋身貼紙貼在身上',
  sources: ['ui', 'intent'],
  unlisted: true,
  params: { item: '紋身貼紙的 id 或名稱', spot: '位置' },
  validate(ctx, cmd) {
    if (!stickerOf(ctx, cmd.params.item)) return reject('身邊沒有這張紋身貼紙')
    return spotOf(ctx, cmd.params.spot) ? OK : reject('還沒決定貼在哪個位置')
  },
  resolve(ctx, cmd, out) {
    const s = stickerOf(ctx, cmd.params.item)!
    const spot = spotOf(ctx, cmd.params.spot)!
    set(ctx, 'tattoo_set', spot, 'temp', s.text)
    // 貼上就扣一張
    ctx.dispatch('use_item', { item: s.id, quantity: 1 })
    out.facts.push(`把${s.name}貼在${spot.name}`)
  },
}

const clearTemp: CommandHandler = {
  type: 'clear_temp_tattoo',
  tier: 1,
  label: '清掉紋身',
  description: '玩家直接清掉一個位置的紋身',
  sources: ['ui'],
  instant: true,
  unlisted: true,
  params: { spot: '位置' },
  validate(ctx, cmd) {
    const spot = spotOf(ctx, cmd.params.spot)
    return spot && stateOf(ctx).temp[spot.id] ? OK : reject('這裡沒有紋身')
  },
  resolve: (ctx, cmd) => set(ctx, 'tattoo_set', spotOf(ctx, cmd.params.spot)!, 'temp', ''),
}

const record: CommandHandler = {
  type: 'record_tattoo',
  tier: 2,
  label: '刺青',
  description: '照正文記下主角身上的刺青或紋身',
  sources: ['extraction'],
  // 用法由狀態片段 tattoos.extraction 說明（只在用得到的時候出現）
  unlisted: true,
  params: { kind: '刺青／紋身', spot: '位置', text: '現在完整的樣子', cleared: '除掉了寫 true' },
  validate(ctx, cmd) {
    const p = cmd.params
    const kind = kindOf(p.kind)
    const spot = spotOf(ctx, p.spot)
    if (!kind) return reject('要寫是刺青還是紋身')
    if (!spot) return reject('要寫在哪個位置')
    const text = p.cleared === true ? '' : textArg(p.text)
    if (!text && p.cleared !== true) return reject('要寫是什麼圖案')
    const before = stateOf(ctx)[kind][spot.id]
    if (text === (before?.text ?? '')) return reject('沒有要改的')
    // 這一輪店裡刺的、貼上的、玩家清掉的已經記了
    if (ctx.state.events.some((e) => e.turn === ctx.state.turn && e.type === 'tattoo_set' && payload(e).spot === spot.id && payload(e).kind === kind)) return reject('這一輪已經記過了')
    return OK
  },
  // 刺青（刺、改圖、除掉）是重大決定，標題和 get_tattoo 一樣；紋身幾天就掉，照記就好
  confirm(ctx, cmd) {
    const p = cmd.params
    if (kindOf(p.kind) !== 'ink') return null
    const spot = spotOf(ctx, p.spot)!
    const text = p.cleared === true ? '' : textArg(p.text)
    const summary = jobText({ spot, kind: 'ink', text }, !!stateOf(ctx).ink[spot.id])
    return { title: text ? tattooTitle(spot, 'ink') : `除掉${tattooTitle(spot, 'ink')}`, summary }
  },
  resolve(ctx, cmd) {
    const { params: p } = cmd
    set(ctx, 'tattoo_recorded', spotOf(ctx, p.spot)!, kindOf(p.kind)!, p.cleared === true ? '' : textArg(p.text))
  },
}

export const tattooCommands: CommandHandler[] = [getTattoo, applySticker, clearTemp, record]
