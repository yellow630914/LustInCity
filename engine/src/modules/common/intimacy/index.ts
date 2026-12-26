// intimacy（題材模組）：親密場景（17 章、ADR 0056；工單 M10-intimacy）。
//
// - 只有玩家的話與按鈕能開始，而且每次都問怎麼寫（choose）。參與者用結構檢查：建檔、沒被移除、成年、在主角身邊。
// - 一段一段來：場景模式 intimate，每一輪由引擎換算主導、興奮、滿意。玩家結束時記帳（價錢與小費一筆、壓力）。
//   對方停下（intimate_stopped；萃取記，漏記時意圖解析補）時下一輪一定離開，不結算，記下的停下撤不掉。
//   主角自己走開（換了地點）或睡了：離開場景，照玩家結束算。
// - 一次寫完、只帶過：不進模式，用同一組公式連算四輪；萃取回報 intimate_done 才記，回報 intimate_stopped（正文寫對方沒答應、
//   中途停下，或正文不是故事）不記，兩個都送算停下。兩個都沒送（含萃取整次失敗）也不記，在 record_written 寫一行「沒有記成做完」，
//   玩家用「再記一次」或「重生成」（AI-71）。
// - 三條數值只說明氣氛：任何檢查（能不能開始、能不能繼續）都不讀它們。
// - 這一輪引擎記過的錢、精力、壓力用貢獻點 settledThisTurn 告訴 economy 與 body，萃取不再記第二次（INV-115）。
// 不 import 別的模組；沒有載入 economy、body、skills 時略過那一段。

import type { ActiveScene, Command, GameModule, GameTime, ModuleContext, PanelRow, PanelSection, Resolution, StatusItem, ValidationResult } from '../../../kernel'
import { checkAge, formatDay, MINUTES_PER_DAY, moot } from '../../../kernel'
import {
  advance,
  heatWord,
  INTIMACY_ID,
  INTIMATE,
  joyWord,
  leadWord,
  levelsOf,
  NEUTRAL,
  PLANNED_ROUNDS,
  priceOf,
  priceTooBig,
  ROUND_MINUTES,
  slice,
  startMeters,
  stateOf,
  stressDelta,
  tipDataProblems,
  tipOf,
  type Due,
  type IntimacyState,
  type Last,
  type Left,
  type Levels,
  type Meters,
  type Now,
  type Style,
  type Tally,
} from './rules'
import * as T from './text'

export { INTIMACY_ID, INTIMATE } from './rules'
export type { Due, IntimacyState, Last, Now, TipRow } from './rules'

/** 場景的名稱；也是精力、壓力變化寫的原因 */
const LABEL = '親密場景'

const reject = (reason: string): ValidationResult => ({ ok: false, severity: 'reject', reason })
const nameOf = (ctx: ModuleContext, id: string) => ctx.query<string>('core.people.label', id) ?? id
const namesOf = (ctx: ModuleContext, ids: readonly string[]) => ids.map((id) => nameOf(ctx, id)).join('、')
const yuan = (ctx: ModuleContext, n: number) => ctx.query<string>('economy.format', n) ?? `${n}`
const bonusOf = (ctx: ModuleContext) => Math.max(0, Math.min(0.3, ctx.query<number>('skills.bonus', 'intimacy') ?? 0))

// ---- 參與者 ----

/** 在主角身邊：上一筆紀要（在這個地點）標了在場，或他這個時段平常就在這裡 */
function isHere(ctx: ModuleContext, id: string): boolean {
  const here = ctx.state.locationId
  const last = ctx.state.records.at(-1)
  if (last?.location === here && last.characters.some((c) => c.id === id && c.role === 'present')) return true
  return ctx.query<string>('core.people.usualPlace', id) === here
}

/** 年齡讀實體上的那個數字（不相信參數） */
const isAdult = (ctx: ModuleContext, id: string) => checkAge((ctx.state.npcs[id] ?? ctx.world.characters[id])?.age).ok

/** 現場只有一個人時是他（AI-72：AI 把對象寫成房間代號）；沒有人、或不只一個就不猜 */
function onlyOneHere(ctx: ModuleContext): { id: string }[] {
  const ids = [...new Set([...Object.keys(ctx.world.characters), ...Object.keys(ctx.state.npcs)])].filter((id) => ctx.query<boolean>('core.people.active', id) && isHere(ctx, id))
  return ids.length === 1 ? [{ id: ids[0]! }] : []
}

type Who = { ok: true; ids: string[] } | { ok: false; reason: string }

/** 理由會進正文的提示詞：不寫年齡（16 章 §1.2） */
function participants(ctx: ModuleContext, raw: unknown): Who {
  // 這句會進正文的提示詞：寫成指令沒指明，免得被當成故事裡對方不認識主角（AI-72）
  const unknown: Who = { ok: false, reason: '沒有指明是和哪一位' }
  const refs = Array.isArray(raw) ? raw : [raw]
  const ids: string[] = []
  for (const ref of refs) {
    const t = typeof ref === 'string' ? ref.trim() : ''
    const known = t ? ctx.entities.find('npc', t) : []
    // 寫的不是任何一個認得的人：現場只有一個人就是他（照樣先問玩家）
    const found = known.length ? known.filter((x) => ctx.query<boolean>('core.people.active', x.id)) : onlyOneHere(ctx)
    if (!found.length) return unknown
    // 同名的挑在身邊的那一位
    const id = (found.find((x) => isHere(ctx, x.id)) ?? found[0]!).id
    if (!ids.includes(id)) ids.push(id)
  }
  if (!ids.length) return unknown
  if (!checkAge(ctx.state.protagonist.age).ok || !ids.every((id) => isAdult(ctx, id))) return { ok: false, reason: '不能這樣做' }
  const away = ids.find((id) => !isHere(ctx, id))
  if (away !== undefined) return { ok: false, reason: `${nameOf(ctx, away)}不在身邊` }
  return { ok: true, ids }
}

/** 能不能開始（開始指令的 validate 與 choose 共用）。和三條數值無關 */
function startCheck(ctx: ModuleContext, cmd: Command): Who {
  const who = participants(ctx, cmd.params.with)
  if (!who.ok) return who
  // 狀態標籤擋住的（例：拘留中）：body 的驗證規則會拒絕，這裡先擋，免得問了怎麼寫才說不行
  const held = ctx.query<{ name: string; blocks?: string[] }[]>('body.statuses')?.find((t) => t.blocks?.includes('start_intimate'))
  if (held) return { ok: false, reason: `${held.name}，現在做不了` }
  const scene = ctx.state.scene
  if (scene && scene.mode !== INTIMATE) return { ok: false, reason: `先結束${ctx.scene.def(scene.mode)?.label ?? '目前的場景'}` }
  const why = ctx.scene.blocked(INTIMATE, cmd.source)
  return why ? { ok: false, reason: why } : who
}

/**
 * 這一輪 AI 是不是送了「對方停下」（還沒執行到也算）：意圖解析排在 end_scene 後面、萃取排在 intimate_done 後面時用。
 * 從這一輪的 intent_parsed／extraction_parsed 讀（指令都記在那裡）
 */
function stopAsked(ctx: ModuleContext, from: 'intent_parsed' | 'extraction_parsed' = 'intent_parsed'): boolean {
  const commands = [...ctx.state.events].reverse().find((e) => e.turn === ctx.state.turn && e.type === from)?.payload.commands
  return Array.isArray(commands) && commands.some((c) => (c as { type?: unknown } | null)?.type === 'intimate_stopped')
}

/** 一次寫完、只帶過還沒記的那一段擋下別處寫的錢、精力、壓力時給的理由 */
const PENDING_REASON = '這一段記成做完時由遊戲一起算'

// ---- 錢 ----

/** 這些人先前付給主角、還沒算進任何一次結算的錢：start 的 24 小時前起，上一次結算（同一分鐘不算）之後 */
function receivedSince(ctx: ModuleContext, ids: readonly string[], start: GameTime): number {
  const { settledAt } = stateOf(ctx)
  return ids.reduce((n, id) => n + (ctx.query<number>('economy.receivedFrom', [id], Math.max(start - MINUTES_PER_DAY, (settledAt[id] ?? -Infinity) + 1)) ?? 0), 0)
}

/** 結算的對象 */
interface Deal extends Meters {
  with: string[]
  price?: number
  since: GameTime
}

/** 這一段結束時引擎要付的錢與寫法；沒有談價錢或沒有 economy 時 null */
function payment(ctx: ModuleContext, d: Deal): { pay: number; total: number; tip: number; text: string } | null {
  if (d.price === undefined || !ctx.has('economy')) return null
  const received = receivedSince(ctx, d.with, d.since)
  const rest = Math.max(0, d.price - received)
  const tip = tipOf(ctx.world, d.price, d.them.joy)
  const agreed = received <= 0 ? `付了談好的 ${yuan(ctx, d.price)}` : rest === 0 ? `談好的 ${yuan(ctx, d.price)} 先前付過了` : `付了剩下的 ${yuan(ctx, rest)}`
  return { pay: rest + tip, total: received + rest + tip, tip, text: `${agreed}${tip ? `，另外給 ${yuan(ctx, tip)}` : ''}` }
}

/**
 * 結束時記帳（兩種進行方式共用）：價錢與小費一筆、主角的壓力；記下「這一輪已經記好了」與結算的時間。
 * 回傳判定結果的一句。planned：一次寫完、只帶過的那一段
 */
function settle(ctx: ModuleContext, d: Deal, out: Resolution, planned = false): string {
  const names = namesOf(ctx, d.with)
  const money = payment(ctx, d)
  // 全部的錢會超過能記錄的範圍時 earn 會拒絕（和 economy 的檢查一樣）：不能寫「已經記帳」
  const over = !!money && money.pay > 0 && (ctx.query<number>('economy.balance') ?? 0) + money.pay > Number.MAX_SAFE_INTEGER
  const result = `${names}${joyWord(d.them.joy)}${money ? `；${money.text}（${over ? '帳上的金額到上限了，這筆沒有記帳' : '已經記帳'}）` : ''}`
  const before = stateOf(ctx).settledAt
  ctx.emit('intimate_booked', {
    booked: { turn: ctx.state.turn, from: money ? d.with : [], body: true },
    with: d.with,
    at: ctx.state.time,
    before: Object.fromEntries(d.with.map((id) => [id, before[id] ?? null])),
    ...(planned ? { planned: true } : {}),
    ...(money && !over ? { paid: money.total } : {}),
    result,
  })
  out.facts.push(result)
  if (money && money.pay > 0) ctx.dispatch('earn', { amount: money.pay, what: `和${names}${money.tip ? `（含小費 ${yuan(ctx, money.tip)}）` : ''}`, from: d.with[0] })
  const stress = stressDelta(d.me.joy)
  if (stress && ctx.has('body')) ctx.dispatch('modify_stress', { delta: stress, reason: LABEL })
  return result
}

/** 一次寫完、只帶過那一段記帳（intimate_done）。回報了停下就不記 */
function settlePlanned(ctx: ModuleContext, d: Due, out: Resolution) {
  if (d.done || d.stopped || stopAsked(ctx, 'extraction_parsed')) return
  settle(ctx, d, out, true)
  const stamina = d.intensity * 2 * PLANNED_ROUNDS
  if (stamina && ctx.has('body')) ctx.dispatch('modify_stamina', { delta: -stamina, reason: LABEL })
}

// ---- 提示詞 ----

/** 進行中那一段的名字與數值；不在模式裡是 null */
const ongoing = (ctx: ModuleContext): { now: Now; names: string } | null => {
  const now = stateOf(ctx).now
  return now && ctx.state.scene?.mode === INTIMATE ? { now, names: namesOf(ctx, now.with) } : null
}
const dueNow = (ctx: ModuleContext): Due | null => {
  const d = stateOf(ctx).due
  return d && d.turn === ctx.state.turn ? d : null
}
const endedNow = (ctx: ModuleContext): Last | null => {
  const l = stateOf(ctx).last
  return l && l.turn === ctx.state.turn && ctx.state.scene?.mode !== INTIMATE ? l : null
}

// ---- 狀態欄 ----

function statusItems(ctx: ModuleContext): StatusItem[] | null {
  const cur = ongoing(ctx)
  if (!cur) return null
  const { now, names } = cur
  const meter = (label: string, value: number, note?: string): StatusItem => ({ label, kind: 'meter', value: Math.round(value), max: 100, ...(note ? { note } : {}) })
  return [
    meter('主導', now.lead, leadWord(now.lead, names)),
    meter('興奮・你', now.me.heat),
    meter(`興奮・${names}`, now.them.heat),
    meter('滿意・你', now.me.joy),
    meter(`滿意・${names}`, now.them.joy),
    { text: `第 ${now.rounds} 輪・${Math.max(0, ctx.state.time - ctx.state.scene!.since)} 分鐘` },
    ...(now.price !== undefined ? [{ text: `談好 ${yuan(ctx, now.price)}` }] : []),
  ]
}

// ---- 模組 ----

export const intimacyModule: GameModule<IntimacyState> = {
  id: INTIMACY_ID,
  name: LABEL,
  tier: 'common',
  chapter: '17 章',
  dependencies: ['core.time', 'core.people'],
  initState: () => ({ now: null, due: null, last: null, booked: null, settledAt: {} }),
  checkData: tipDataProblems,
  queries: {
    /** (紀要 id) → 這一輪是不是親密場景：在場景裡，或一次寫完、只帶過的那一輪（ADR 0081：插圖走成人的路由） */
    inTurn: (ctx, id) => {
      const r = ctx.state.records.find((x) => x.id === id)
      if (!r) return false
      return r.sceneMode === INTIMATE || ctx.state.events.some((e) => (e.type === 'intimate_planned' || e.type === 'intimate_booked' || e.type === 'intimate_round') && r.ownedEventIds.includes(e.id))
    },
  },

  events: {
    /** { now }：一段一段來的開始 */
    intimate_started: (state, e) => void (slice(state).now = structuredClone(e.payload.now as Now)),
    /** { step }：這一輪的等級 */
    intimate_step_noted: (state, e) => {
      const now = slice(state).now
      if (now) now.step = structuredClone(e.payload.step as Levels & { turn: number })
    },
    /** { now, booked }：引擎結算了一輪 */
    intimate_round: (state, e) => {
      const st = slice(state)
      st.now = structuredClone(e.payload.now as Now)
      st.booked = structuredClone(e.payload.booked as IntimacyState['booked'])
    },
    /** { name, planned? }：對方停下了。沒有反向事件：撤得掉就能繞過停下（記錯時用「回到這一輪之前」） */
    intimate_stop_noted: {
      reduce(state, e) {
        const st = slice(state)
        const target = e.payload.planned ? st.due : st.now
        if (target) target.stopped = true
      },
      summary: (e) => `${String(e.payload.name)}停下來了`,
      icon: 'hand',
    },
    /** { left }：主角自己走開或睡了 */
    intimate_left: (state, e) => {
      const now = slice(state).now
      if (now) now.left = e.payload.left as Left
    },
    /** { last }：離開了場景 */
    intimate_ended: (state, e) => {
      const st = slice(state)
      st.last = structuredClone(e.payload.last as Last)
      st.now = null
    },
    /** { due }：一次寫完、只帶過的結果先算好 */
    intimate_planned: (state, e) => void (slice(state).due = structuredClone(e.payload.due as Due)),
    /** { booked, with, at, before, planned?, result }：引擎記帳了 */
    intimate_booked: {
      reduce(state, e) {
        const st = slice(state)
        st.booked = structuredClone(e.payload.booked as IntimacyState['booked'])
        for (const id of e.payload.with as string[]) st.settledAt[id] = Number(e.payload.at)
        const paid = Number(e.payload.paid ?? 0)
        // 好幾個人一起時，錢記在第一位（和 earn 的 from 一樣）
        for (const [i, id] of (e.payload.with as string[]).entries()) {
          const t = ((st.log ??= {})[id] ??= { count: 0, last: 0, paidCount: 0, paid: 0 })
          t.count += 1
          t.last = Number(e.payload.at)
          if (paid > 0) t.paidCount += 1
          if (i === 0) t.paid += paid
        }
        if (e.payload.planned && st.due) st.due.done = true
      },
      summary: (e) => String(e.payload.result),
      icon: 'heart',
      // 只有 intimate_done（萃取）那一筆撤得了；錢、精力、壓力跟著一起退回（ADR 0050）
      undo: (ctx, e) => void ctx.emit('intimate_unbooked', { before: e.payload.before, with: e.payload.with, paid: e.payload.paid ?? 0 }),
    },
    /** { names, money }：一次寫完、只帶過的那一段兩個都沒回報：沒有記（只是讓玩家看得到） */
    intimate_unsettled: {
      reduce: () => {},
      summary: (e) => `和${String(e.payload.names)}的這一段沒有記成做完：${e.payload.money ? '錢、' : ''}精力、壓力都還沒算（要算的話，做下一步之前按「再記一次」）`,
      icon: 'heart',
    },
    /** { before }：撤銷記帳：結算的時間退回去 */
    intimate_unbooked: (state, e) => {
      const st = slice(state)
      for (const [id, at] of Object.entries(e.payload.before as Record<string, number | null>)) {
        if (at === null) delete st.settledAt[id]
        else st.settledAt[id] = at
      }
      const paid = Number(e.payload.paid ?? 0)
      for (const [i, id] of ((e.payload.with as string[] | undefined) ?? []).entries()) {
        const t = st.log?.[id]
        if (!t) continue
        t.count -= 1
        if (paid > 0) t.paidCount -= 1
        if (i === 0) t.paid -= paid
        t.last = (e.payload.before as Record<string, number | null>)[id] ?? t.last
        if (t.count <= 0) delete st.log![id]
      }
    },
  },

  commands: [
    {
      type: 'start_intimate',
      tier: 1,
      label: '開始親密場景',
      description: T.START_DESCRIPTION,
      sources: ['ui', 'intent'],
      params: {
        with: '對方：人物的 id 或名字，多人時寫陣列',
        price: T.PRICE_HINT,
        style: T.STYLE_HINT,
        initiative: T.LEVEL_HINT,
        intensity: T.LEVEL_HINT,
        fit: T.LEVEL_HINT,
        mine: T.LEVEL_HINT,
      },
      validate(ctx, cmd) {
        const who = startCheck(ctx, cmd)
        return who.ok ? { ok: true } : reject(who.reason)
      },
      // 每次都問；檢查不過就不問，留給 validate 拒絕。沒有挑的 kernel 不會執行（INV-116）
      choose(ctx, cmd) {
        const who = startCheck(ctx, cmd)
        if (!who.ok) return null
        const price = priceOf(cmd.params.price)
        const received = ctx.has('economy') ? receivedSince(ctx, who.ids, ctx.state.time) : 0
        const option = (id: Style, label: string, hint: string) => ({ id, label, hint, params: { style: id } })
        return {
          title: `和${namesOf(ctx, who.ids)}，這一段怎麼寫？`,
          options: [option('steps', '一段一段來', '你說一步寫一步，隨時能停'), option('once', '一次寫完', '一篇寫到結束，結果一次記'), option('fade', '只帶過', '不寫過程，直接接到之後')],
          ...(typeof cmd.params.style === 'string' ? { preset: cmd.params.style } : {}),
          field: {
            param: 'price',
            label: '談好的價錢（沒有就留空）',
            ...(price !== undefined ? { value: price } : {}),
            ...(received > 0 ? { hint: `這一天已經收過他 ${yuan(ctx, received)}，會從裡面扣；那是別的錢的話，把價錢加上去` } : {}),
          },
          none: { label: '先不要', note: '主角沒有往下走，停在這裡' },
        }
      },
      resolve(ctx, cmd, out) {
        const who = startCheck(ctx, cmd)
        if (!who.ok) return
        const price = priceOf(cmd.params.price)
        if (priceTooBig(cmd.params.price)) out.facts.push('談好的價錢超過十億，當成沒有寫價錢')
        const base = { with: who.ids, ...(price !== undefined ? { price } : {}) }
        const style = cmd.params.style
        if (style !== 'once' && style !== 'fade') {
          ctx.scene.enter(INTIMATE, { participants: who.ids })
          ctx.emit('intimate_started', { now: { ...base, ...startMeters(price), rounds: 0, place: ctx.state.locationId } })
          return
        }
        const levels = levelsOf(cmd.params)
        const bonus = bonusOf(ctx)
        let meters = startMeters(price)
        for (let i = 0; i < PLANNED_ROUNDS; i++) meters = advance(meters, levels, bonus).next
        ctx.emit('intimate_planned', { due: { ...base, ...meters, turn: ctx.state.turn, since: ctx.state.time, style, intensity: levels.intensity } })
      },
    },
    {
      type: 'intimate_step',
      tier: 2,
      label: '親密場景的一步',
      description: '記下這一步的四個等級',
      sources: ['intent'],
      scenes: [INTIMATE],
      unlisted: true,
      params: { initiative: T.LEVEL_HINT, intensity: T.LEVEL_HINT, fit: T.LEVEL_HINT, mine: T.LEVEL_HINT },
      resolve(ctx, cmd) {
        ctx.emit('intimate_step_noted', { step: { ...levelsOf(cmd.params), turn: ctx.state.turn } })
      },
    },
    {
      type: 'intimate_stopped',
      tier: 2,
      label: '對方停下來',
      description: '正文寫了對方停下來、離開或不願意繼續',
      sources: ['intent', 'extraction'],
      unlisted: true,
      // 一次寫完的那一輪：要排在同一批的 earn、modify_stress 之前，停下了那些才照記
      early: true,
      params: {},
      // 不用 scenes 限制：玩家的話可能把它排在 end_scene 後面，那時場景已經照停下結束了
      validate(ctx, cmd) {
        const { now, last } = stateOf(ctx)
        if (now) return now.stopped && cmd.source === 'extraction' ? moot('已經記下了') : { ok: true }
        const due = dueNow(ctx)
        if (due && !due.done && cmd.source === 'extraction') return due.stopped ? moot('已經記下了') : { ok: true }
        return cmd.source === 'intent' && last?.turn === ctx.state.turn && last.how === 'stopped' ? { ok: true } : reject('現在沒有進行中的親密場景')
      },
      resolve(ctx, _cmd, out) {
        const { now } = stateOf(ctx)
        const target = now ?? dueNow(ctx)
        if (!target || target.stopped) return
        const e = ctx.emit('intimate_stop_noted', { name: namesOf(ctx, target.with), ...(now ? {} : { planned: true }) })
        if (e.summary) out.facts.push(e.summary)
      },
    },
    {
      type: 'intimate_done',
      tier: 2,
      label: '親密場景記帳',
      description: '一次寫完、只帶過的那一段寫成了',
      sources: ['extraction'],
      unlisted: true,
      // 同一批萃取裡要比錢、精力、壓力的指令先執行
      early: true,
      params: {},
      validate(ctx) {
        const d = dueNow(ctx)
        return d && !d.done ? { ok: true } : reject('這一輪沒有要記的親密場景')
      },
      resolve(ctx, _cmd, out) {
        settlePlanned(ctx, dueNow(ctx)!, out)
      },
    },
  ],

  scenes: [
    {
      id: INTIMATE,
      label: LABEL,
      enter: 'player',
      length: { min: 400, max: 900 },
      turn(ctx, out) {
        const now = stateOf(ctx).now
        if (!now || now.stopped) {
          ctx.scene.exit('對方停下來了')
          return
        }
        // 主角自己走開或睡了：不跟著走、不算這一輪，照玩家結束
        const left = now.left ?? (ctx.state.locationId === now.place ? undefined : 'moved')
        if (left) {
          if (!now.left) ctx.emit('intimate_left', { left })
          const why = left === 'slept' ? '主角睡下了' : '主角走開了'
          out.hooks.push({ ai: T.leftHook(namesOf(ctx, now.with), left === 'slept'), player: why })
          ctx.scene.exit(why)
          return
        }
        const { step, ...rest } = now
        const levels = step?.turn === ctx.state.turn ? step : NEUTRAL
        const { next, mine, theirs } = advance(now, levels, bonusOf(ctx))
        ctx.emit('intimate_round', { now: { ...rest, ...next, rounds: now.rounds + 1 }, booked: { turn: ctx.state.turn, from: [], body: true } })
        const peak = (who: string) => out.facts.push(`${who}到了頂點，慢慢緩下來；這一段還沒有結束`)
        if (theirs) peak(namesOf(ctx, now.with))
        if (mine) peak('主角')
        ctx.emit('time_advanced', { minutes: ROUND_MINUTES })
        if (levels.intensity && ctx.has('body')) ctx.dispatch('modify_stamina', { delta: -levels.intensity * 2, reason: LABEL })
      },
      prompt: [
        {
          id: 'intimacy.ongoing',
          title: LABEL,
          placement: 'state',
          render(ctx) {
            const cur = ongoing(ctx)
            if (!cur) return null
            const { now, names } = cur
            return T.ongoingNarration(names, leadWord(now.lead, names), heatWord(now.them.heat), joyWord(now.them.joy))
          },
        },
        {
          id: 'intimacy.ongoing.intent',
          title: LABEL,
          tasks: ['intent'],
          placement: 'state',
          render(ctx) {
            const cur = ongoing(ctx)
            // 附對方的檔案（態度與筆記），判斷合不合意要看
            return cur ? [T.ongoingIntent(cur.names), T.partnerStopped(cur.names), ...cur.now.with.map((id) => ctx.query<string>('core.people.profile', id) ?? '')].join('\n') : null
          },
        },
        {
          id: 'intimacy.ongoing.extraction',
          title: LABEL,
          tasks: ['extraction'],
          placement: 'state',
          render(ctx, group) {
            const cur = ongoing(ctx)
            if (!cur) return null
            const text = T.ongoingExtraction(cur.names)
            // 分組送時另外兩組不記停下來那一句
            return group && group !== 'story' ? text.split('\n')[0]! : text
          },
        },
      ],
    },
  ],

  prompt: [
    {
      id: 'intimacy.levels',
      title: T.LEVELS_TITLE,
      tasks: ['intent'],
      placement: 'state',
      render: (ctx) => (ctx.scene.commandBlocked('start_intimate', 'intent') ? null : T.LEVELS),
    },
    {
      id: 'intimacy.ended',
      title: LABEL,
      placement: 'state',
      render(ctx) {
        const l = endedNow(ctx)
        return l ? T.endNarration(namesOf(ctx, l.with), l.result) : null
      },
    },
    {
      id: 'intimacy.ended.extraction',
      group: 'story',
      title: T.END_EXTRACTION_TITLE,
      tasks: ['extraction'],
      placement: 'state',
      render(ctx) {
        const l = endedNow(ctx)
        if (!l) return null
        const records = ctx.state.records.filter((r) => r.turn >= l.fromTurn && r.turn < l.turn)
        return [T.END_EXTRACTION, ...records.map((r) => r.text)].join('\n')
      },
    },
    {
      id: 'intimacy.planned',
      title: LABEL,
      placement: 'state',
      render(ctx) {
        const d = dueNow(ctx)
        if (!d) return null
        const names = namesOf(ctx, d.with)
        const money = payment(ctx, d)
        return T.plannedNarration(d.style === 'fade', names, leadWord(d.lead, names), joyWord(d.them.joy), money ? `${money.text}。` : '')
      },
    },
    {
      id: 'intimacy.planned.extraction',
      group: 'story',
      title: LABEL,
      tasks: ['extraction'],
      placement: 'state',
      render(ctx) {
        const d = dueNow(ctx)
        return d ? T.plannedExtraction(namesOf(ctx, d.with), d.price !== undefined && ctx.has('economy')) : null
      },
    },
  ],

  subscribe: [
    {
      // 一次寫完、只帶過：萃取跑完（或失敗）兩個都沒回報的，不記，寫一行讓玩家知道（AI-71）。紀要這時已經寫好，只列在本輪變化
      id: 'intimacy.written',
      events: ['record_written'],
      run(ctx) {
        const d = dueNow(ctx)
        if (d && !d.done && !d.stopped) ctx.emit('intimate_unsettled', { names: namesOf(ctx, d.with), money: d.price !== undefined && ctx.has('economy') })
      },
    },
    {
      // 睡覺、正文裡睡著、等待跨過整夜都算（body 沒有載入時不會有這個事件）
      id: 'intimacy.slept',
      events: ['slept'],
      run(ctx) {
        if (stateOf(ctx).now && ctx.state.scene?.mode === INTIMATE) ctx.emit('intimate_left', { left: 'slept' })
      },
    },
    {
      id: 'intimacy.ended',
      events: ['scene_ended'],
      run(ctx, e, out) {
        const scene = e.payload.scene as ActiveScene
        const now = stateOf(ctx).now
        if (scene.mode !== INTIMATE || !now) return
        const byPlayer = e.source === 'ui' || e.source === 'intent' || !!now.left
        // 對方停下在先：玩家接著說要結束、走開，也算對方停下的
        const how: Last['how'] = now.stopped || stopAsked(ctx) ? 'stopped' : !byPlayer ? 'interrupted' : now.rounds > 0 ? 'end' : 'early'
        let result = ''
        if (how === 'end') result = settle(ctx, { ...now, since: scene.since }, out)
        else if (how === 'stopped' && byPlayer) {
          result = `${namesOf(ctx, now.with)}先停下來了`
          out.facts.push(result)
        }
        ctx.emit('intimate_ended', { last: { with: now.with, fromTurn: scene.turn, turn: ctx.state.turn, how, result } })
      },
    },
  ],

  status: [{ id: `${INTIMACY_ID}.${INTIMATE}`, title: LABEL, icon: 'heart', order: 1, render: statusItems }],

  tabs: [{ id: 'history', title: '經歷', icon: 'hourglass', order: 40 }],
  panels: [
    {
      // 主角的經歷頁：和誰幾次、最近哪一天；談了價錢的另外一節
      id: 'intimacy.log',
      title: '親密與服務的次數',
      icon: 'heart',
      scope: 'person',
      tab: 'history',
      order: 110,
      when: (ctx, subject) => subject === 'pc' && Object.keys(stateOf(ctx).log ?? {}).length > 0,
      render(ctx, subject): PanelSection[] | null {
        if (subject !== 'pc') return null
        const list = Object.entries(stateOf(ctx).log ?? {}).sort((a, b) => b[1].last - a[1].last)
        const row = (id: string, n: number, t: Tally, more = ''): PanelRow => ({ id, person: id, label: namesOf(ctx, [id]), text: `${n} 次${more}`, sub: `最近：${formatDay(ctx.world.calendar, t.last)}` })
        const free = list.filter(([, t]) => t.count > t.paidCount).map(([id, t]) => row(id, t.count - t.paidCount, t))
        const paid = list.filter(([, t]) => t.paidCount > 0).map(([id, t]) => row(id, t.paidCount, t, t.paid ? `，共 ${yuan(ctx, t.paid)}` : ''))
        return [...(free.length ? [{ id: 'free', title: '親密', rows: free }] : []), ...(paid.length ? [{ id: 'paid', title: '服務', rows: paid }] : [])]
      },
    },
  ],
  contributes: {
    /** skills 收集：性愛加成有人在讀 */
    skillReads: () => ['intimacy'],
    /** economy、body 收集：這一輪引擎已經記好帳的事 */
    settledThisTurn(ctx) {
      const b = stateOf(ctx).booked
      // 一次寫完、只帶過還沒記的：同一批的錢、精力、壓力照樣擋（回報做完時由引擎記；兩個都沒回報時這一輪不收也不扣）。
      // 這時還不能說「已經記了」，擋下的理由自己給（意圖解析那一步與最後沒記成都成立）
      const d = dueNow(ctx)
      const pending = d && !d.done && !d.stopped ? { from: d.price !== undefined ? d.with : [], body: true, reason: PENDING_REASON } : null
      const x = pending ?? (b && b.turn === ctx.state.turn ? { from: b.from, body: b.body, reason: undefined } : null)
      return x ? { ...(x.from.length ? { from: x.from } : {}), ...(x.body ? { body: true } : {}), ...(x.reason ? { reason: x.reason } : {}) } : null
    },
  },
}
