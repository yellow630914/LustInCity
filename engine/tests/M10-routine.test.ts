// M10-routine 的驗收測試（dev/work/M10-routine.md）：照常過幾天。魔都迷途的世界包與全部題材模組、假 AI。
// 第 1 天是 2025-09-01（週一），9 月 28 日發薪，水電 15 日、房租月底扣。工作室 18:00 開、離老小區 50 分鐘。

import { describe, expect, it } from 'vitest'
import { MINUTES_PER_DAY } from '../src/kernel'
import type { GameModule } from '../src/kernel/types'
import { runAction } from '../src/pipeline/actions'
import { runTravel } from '../src/pipeline/map'
import { resolveCommands } from '../src/pipeline/resolve'
import { planDay, ROUTINE_LABEL, ROUTINE_STOPPED, runRoutine, type RoutineStep } from '../src/pipeline/routine'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { allEvents, saveGame, stateAt } from '../src/pipeline/timeline'
import { regenerateTurn, rejudgeTurn, rewindTurn, runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds/lustincity'
import { applyStart } from '../src/world/start'
import type { World } from '../src/world/types'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const at = (day: number, h: number, m = 0) => (day - 1) * MINUTES_PER_DAY + h * 60 + m
const XQ = 'org_xingqiao'
const STUDIO = 'fsic_15f_studio'
const HOME = 'old_compound'
const BODY = '補光燈亮了一整晚。'.repeat(3)

interface Opt {
  /** 銀行卡的餘額 */
  bank?: number
  time?: number
  /** 開局就在修的課（目錄的 id）；有寫就是學生 */
  take?: string[]
  /** 組織事件的機率、移動的偶遇：預設都不擲 */
  risks?: boolean
  encounters?: number
  patch?: (w: any) => void
  seed?: number
}

function stage(o: Opt = {}) {
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    if (o.take) x.start = applyStart(x, [{ id: 'student', picks: o.take }])
    const start = x.start.modules
    if (o.bank !== undefined) for (const a of start.economy.accounts) a.balance = a.id === 'bank' ? o.bank : 0
    if (o.time !== undefined) x.start.time = o.time
    if (!o.risks) {
      for (const e of x.modules.organization.events) e.chance = 0
      for (const e of x.modules.courses.interruptions) e.chance = 0
    }
    for (const t of x.modules.encounters.tables) t.chance = o.encounters ?? 0
    o.patch?.(x)
    return x
  }
  const next: { commands: unknown[]; narrate: () => string } = { commands: [], narrate: () => BODY }
  // 上班途中一定會被打斷（on 是 true 時）
  const trouble = { on: false }
  const troubles: GameModule = any({
    id: 'x.trouble',
    name: '測試',
    tier: 'common',
    contributes: { shiftRisks: () => (trouble.on ? [{ id: 'leak', chance: 1, text: '天花板漏水，機器全停了', hook: '天花板漏水：正文寫大家怎麼收拾' }] : []) },
  })
  const { session: s, fake } = testSession(
    { intent: '{"commands":[]}', narration: () => next.narrate(), extraction: () => JSON.stringify({ narrativeLine: '過了一天', facts: [], commands: next.commands.splice(0) }) },
    [...lustincity.modules, troubles],
    { world, ...(o.seed !== undefined ? { seed: o.seed } : {}) },
  )
  const count = (task: string) => fake.calls.filter((c) => c.task === task).length
  const told = (...commands: unknown[]) => {
    next.commands = commands
    return runTurn(s, '聊天')
  }
  return { s, fake, next, count, told, trouble }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const wait = (s: Session, until: string) => runTurn(s, '', { commands: [{ type: 'wait', params: { until } }], intent: false, quiet: true })

/** 系統送邀約、介面簽下 */
async function hire(s: Session, position: 'assistant' | 'streamer' = 'assistant') {
  const o = q(s, 'organization.get', XQ)
  const p = o.positions.find((y: any) => y.id === position)
  const params = { template: p.contract, party: XQ, partyName: o.name, position, positionTitle: p.title, terms: q(s, 'organization.terms', XQ) }
  resolveCommands(s, [any({ id: 'sys.offer', type: 'offer_contract', params, source: 'system', tier: 2 })], { ambient: false })
  await runTurn(s, '', { commands: [{ type: 'sign_contract', params: { offer: q(s, 'contract.offers').find((y: any) => y.party === XQ).id } }] })
  expect(q(s, 'organization.memberOf', XQ).position).toBe(position)
}

/** 自己一個一個按：等到該出門、去工作室、上班、回家、睡八小時 */
async function byHand(s: Session, days: number) {
  for (let n = 0; n < days; n++) {
    await wait(s, '17:10')
    await runTravel(s, STUDIO)
    await runAction(s, 'occupation.work')
    await runTravel(s, HOME)
    await runTurn(s, '', { commands: [{ type: 'sleep', params: { hours: 8 } }], intent: false, quiet: true })
  }
}

/** 照發生的時間排的進出（單號依事件序號，兩邊不同，不比） */
const ledger = (s: Session) =>
  any(s.state.modules.economy)
    .ledger.map((t: any) => ({ at: t.at, amount: t.amount, what: t.what, ref: t.ref }))
    .sort((a: any, b: any) => a.at - b.at || a.amount - b.amount)
/** 收入、時數、精力、帳單、時間 */
const books = (s: Session) => ({
  time: s.state.time,
  place: s.state.locationId,
  accounts: q(s, 'economy.accounts'),
  ledger: ledger(s),
  bills: q(s, 'economy.bills').map((b: any) => ({ name: b.name, amount: b.amount, due: b.due })),
  wage: q(s, 'economy.wage', XQ),
  month: q(s, 'occupation.month', XQ),
  stamina: q(s, 'body.stamina'),
  stress: q(s, 'body.stress'),
})

describe('和自己一天一天按相同', () => {
  it('有工作的人過七天：收入、時數、精力、帳單、時間都相同；一天一輪，不叫 AI', async () => {
    const a = stage()
    const b = stage()
    await hire(a.s)
    await hire(b.s)
    const asked = () => ['intent', 'narration', 'extraction'].map(a.count)
    const calls = asked()
    const turn = a.s.state.turn
    const seen: number[] = []
    const r = await runRoutine(a.s, { days: 7, onDay: (n) => void seen.push(n) })
    expect(r).toMatchObject({ days: 7, missed: [] })
    expect(r.stopped).toBeUndefined()
    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(a.s.state.turn).toBe(turn + 7)
    expect(asked()).toEqual(calls)
    expect(a.s.state.narrative.slice(-7).every((n) => n.quiet && n.playerInput === ROUTINE_LABEL)).toBe(true)
    expect(a.s.state.records.length).toBe(turn + 7)
    await byHand(b.s, 7)
    expect(books(a.s)).toEqual(books(b.s))
    expect(evs(a.s, 'shift_worked').map((e) => [e.at, e.payload.minutes])).toEqual(evs(b.s, 'shift_worked').map((e) => [e.at, e.payload.minutes]))
    expect(evs(a.s, 'shift_worked')).toHaveLength(7)
    // 每天睡醒在家，還沒到下午
    expect(a.s.state).toMatchObject({ locationId: HOME, time: at(8, 8, 50) })
  })

  it('跨過群的結算、發薪、房租、訂閱入帳：和一天一天過相同；停下來時列得出這幾天進出的錢', async () => {
    const make = async () => {
      const x = stage({ bank: 6000, time: at(18, 9), patch: (w) => void (w.start.modules.platform = { accounts: [{ platform: 'onlyfans', handle: 'x', followers: 900, subs: 12, price: 60, level: 3 }] }) })
      await hire(x.s)
      await x.told({ type: 'add_income', params: { name: '夜貓群', price: 30, count: 40, every: 'month', dueDay: 20, note: '每晚一張照片' } })
      expect(q(x.s, 'economy.incomes')).toHaveLength(1)
      return x
    }
    const [a, one, hand] = [await make(), await make(), await make()]
    const from = a.s.state.time
    // 房租扣款前一天行事曆會提醒，停一次
    const first = await runRoutine(a.s, { days: 14 })
    expect([first.days, first.stopped]).toEqual([11, expect.stringMatching(/^行事曆提醒：.*房租扣款/)])
    const rest = await runRoutine(a.s, { days: 3 })
    expect([rest.days, rest.stopped]).toEqual([3, undefined])
    for (let n = 0; n < 14; n++) await runRoutine(one.s, { days: 1 })
    expect(coreOf(one.s.state)).toEqual(coreOf(a.s.state))
    await byHand(hand.s, 14)
    expect(books(hand.s)).toEqual(books(a.s))
    const got = ledger(a.s).filter((t: any) => t.at >= from)
    expect(got.map((t: any) => t.at)).toEqual(expect.arrayContaining([at(20, 0), at(28, 0), at(30, 0)]))
    // 結果裡的變化清單：群、薪水、房租都在，和各輪的清單同一份
    const text = [...first.changes, ...rest.changes].map((c) => c.text).join('\n')
    for (const word of ['夜貓群', '薪水', '房租', '生活費']) expect(text).toContain(word)
  })

  it('十四天：存檔比自己按的小，一天不到 12 KB；一天的時間短', async () => {
    const a = stage({ bank: 20000 })
    const b = stage({ bank: 20000 })
    await hire(a.s)
    await hire(b.s)
    const size = (s: Session) => JSON.stringify(saveGame(s)).length
    const [before, began] = [size(a.s), performance.now()]
    let days = 0
    while (days < 14) days += (await runRoutine(a.s, { days: 14 - days })).days
    const ms = (performance.now() - began) / 14
    await byHand(b.s, 14)
    expect(size(a.s)).toBeLessThan(size(b.s))
    expect((size(a.s) - before) / 14).toBeLessThan(12_000)
    // 平常約 30 毫秒；機器忙的時候會慢好幾倍
    expect(ms).toBeLessThan(500)
  })
})

describe('一天怎麼排', () => {
  it('有課又有班：白天的課上完再去上班；撞在一起的留先開始的，沒去的列出來，不記到課', async () => {
    // 品牌（週一、週三 10–12）、剪輯（週四 19–21）；班是 18–24
    const { s } = stage({ take: ['el_brand', 'el_edit'], time: at(1, 8) })
    await hire(s)
    const { commands } = planDay(s)
    expect(commands.map((c) => c.type)).toEqual(['wait', 'move', 'attend_class', 'wait', 'move', 'work_shift', 'move', 'sleep'])
    const r = await runRoutine(s, { days: 7 })
    expect([r.days, r.stopped]).toEqual([7, undefined])
    expect(evs(s, 'shift_worked')).toHaveLength(7)
    expect(evs(s, 'class_attended').map((e) => [e.at, e.payload.start])).toEqual([[at(1, 12), at(1, 10)], [at(3, 12), at(3, 10)]])
    const card = (id: string) => q(s, 'courses.items').find((c: any) => c.name === id)
    const [brand, edit] = q(s, 'courses.items')
    expect(brand).toMatchObject({ attended: 2, held: 2 })
    expect(edit).toMatchObject({ attended: 0, held: 1 })
    expect(r.missed).toEqual([`上課（${card(edit.name).name}）`])
    // 沒有兩件事疊在一起
    const busy = [...evs(s, 'shift_worked').map((e) => [e.at - Number(e.payload.minutes), e.at]), ...evs(s, 'class_attended').map((e) => [Number(e.payload.start), Number(e.payload.start) + Number(e.payload.minutes)])].sort((a, b) => a[0]! - b[0]!)
    for (let i = 1; i < busy.length; i++) expect(busy[i]![0]).toBeGreaterThanOrEqual(busy[i - 1]![1]!)
  })

  it('只是路上會遲到的照樣去：體能課 17:30 下課，18:15 才到工作室，一樣上滿一班；連著的兩堂都上得到', async () => {
    const { s } = stage({ take: ['el_fitness'], time: at(1, 8) })
    await hire(s)
    const r = await runRoutine(s, { days: 1 })
    expect(r.missed).toEqual([])
    expect(evs(s, 'class_attended')).toHaveLength(1)
    expect(evs(s, 'shift_worked').map((e) => [e.at, e.payload.minutes])).toEqual([[at(2, 0, 15), 360]])
    expect(s.state.time).toBe(at(2, 9, 5))

    // 9:30 出門，10:05 才到學校：第一堂上剩下的，接著上第二堂
    const two = stage({
      time: at(1, 9, 30),
      patch: (w) => {
        w.modules.courses.catalog.push(...[['a', '10:00-12:00'], ['b', '12:00-13:00']].map(([id, time]) => ({ id, name: `測試課${id}`, place: 'university', time: `週一 ${time}`, note: 'x' })))
        w.start.modules.courses = { take: ['a', 'b'] }
      },
    })
    expect((await runRoutine(two.s, { days: 1 })).missed).toEqual([])
    expect(evs(two.s, 'class_attended').map((e) => e.payload.minutes)).toEqual([115, 60])
  })

  it('從一天的中間開始：晚了的班上剩下的；半夜只睡到起床；已經上完的不再上', async () => {
    const late = stage({ time: at(1, 19) })
    await hire(late.s)
    await runRoutine(late.s, { days: 1 })
    // 19:55 才到：到 24:00 還有四個整點
    expect(evs(late.s, 'shift_worked').map((e) => e.payload.minutes)).toEqual([240])

    const night = stage({ time: at(2, 1) })
    await hire(night.s)
    await runRoutine(night.s, { days: 1 })
    expect(night.s.state.time).toBe(at(2, 7))
    expect(evs(night.s, 'shift_worked')).toHaveLength(0)

    // 快到起床時間、人還在外面：回家只補那半小時，不會睡到隔天
    const dawn = stage({ time: at(2, 6, 30), patch: (w) => void (w.start.locationId = STUDIO) })
    await runRoutine(dawn.s, { days: 1 })
    expect(dawn.s.state).toMatchObject({ locationId: HOME, time: at(2, 7, 50) })

    const done = stage({ time: at(1, 17) })
    await hire(done.s)
    await runTravel(done.s, STUDIO)
    await runAction(done.s, 'occupation.work')
    await runRoutine(done.s, { days: 1 })
    expect(evs(done.s, 'shift_worked')).toHaveLength(1)
  })

  it('沒有工作也沒有課：待在家，照常睡覺；精力不夠的班不去，不會每次都停在門口', async () => {
    const idle = stage()
    const r = await runRoutine(idle.s, { days: 3 })
    expect([r.days, r.stopped]).toEqual([3, undefined])
    expect(idle.s.state).toMatchObject({ locationId: HOME, time: at(4, 7) })
    expect(evs(idle.s, 'moved')).toHaveLength(0)
    expect(evs(idle.s, 'slept').map((e) => e.payload.minutes)).toEqual([480, 480, 480])

    const tired = stage({ patch: (w) => void (w.start.modules.body.stamina = 10) })
    await hire(tired.s)
    const x = await runRoutine(tired.s, { days: 2 })
    expect([x.days, x.stopped]).toEqual([2, undefined])
    expect(evs(tired.s, 'shift_worked')).toHaveLength(1)
  })

  it('沒有模組說要做什麼：一天就是等二十四小時；形狀不對的貢獻略過，撞在一起時留先開始的', async () => {
    const plain = testSession({}, []).session
    const from = plain.state.time
    expect((await runRoutine(plain, { days: 2 })).days).toBe(2)
    expect(plain.state.time).toBe(from + 2 * MINUTES_PER_DAY)

    const step = (h: number, to: number, label: string, more: object = {}): RoutineStep => ({ start: at(1, h), end: at(1, to), label, commands: [{ type: 'wait', params: { minutes: (to - h) * 60, activity: label } }], ...more })
    const chores: GameModule = any({
      id: 'x.chores',
      name: '測試',
      tier: 'common',
      contributes: { routine: () => [step(14, 16, '練琴'), step(12, 15, '打掃'), step(16, 17, '澆花'), step(23, 30, '睡覺', { last: true }), step(23.5, 24, '太晚了'), null, { start: 1 }, step(10, 9, '倒著走'), { ...step(18, 19, 'x'), commands: 'wait' }] },
    })
    const { session } = testSession({}, [chores])
    expect(planDay(session)).toMatchObject({ missed: ['練琴'] })
    const labels = planDay(session).commands.map((c) => any(c.params).activity ?? any(c.params).minutes)
    expect(labels).toEqual([3 * 60, '打掃', 60, '澆花', 6 * 60, '睡覺'])
  })
})

describe('有事就停', () => {
  it('第三天被打斷：停在那一刻，正文寫那件事，剩下的不做；前兩天的帳都在', async () => {
    const { s, count, trouble } = stage()
    await hire(s)
    const [narrations, extractions] = [count('narration'), count('extraction')]
    const r = await runRoutine(s, { days: 7, onDay: (n) => void (trouble.on = n === 3) })
    expect(r.days).toBe(3)
    expect(r.stopped).toBe('天花板漏水')
    expect([count('narration') - narrations, count('extraction') - extractions]).toEqual([1, 1])
    expect(r.last).toMatchObject({ body: BODY })
    expect(r.last!.quiet).toBeUndefined()
    // 還在工作室，沒有自己走回家睡覺
    expect(s.state).toMatchObject({ locationId: STUDIO, time: at(3, 19) })
    expect(evs(s, 'shift_worked').map((e) => e.payload.minutes)).toEqual([360, 360, 60])
    expect(evs(s, 'slept')).toHaveLength(2)
    const hourly = q(s, 'occupation.rates', XQ).hourly
    expect(q(s, 'economy.wage', XQ).owed).toBe(Math.round(hourly * 6) * 2 + Math.round(hourly))
    // 再按一次：把剩下的班上完、回家睡
    trouble.on = false
    const again = await runRoutine(s, { days: 1 })
    expect(again.stopped).toBeUndefined()
    expect(q(s, 'occupation.month', XQ).minutes).toBe(3 * 360)
    expect(s.state.locationId).toBe(HOME)
    eachBranchReplays(s)
  })

  it('要玩家回答的：理由是那個問題；重新判定停在同一個地方；不替玩家決定', async () => {
    const { s } = stage({ patch: (w) => void (w.modules.organization.events.find((e: any) => e.id === 'substitute_stream').chance = 1) })
    await hire(s)
    const r = await runRoutine(s, { days: 5 })
    expect(r.days).toBe(1)
    expect(r.stopped).toContain('頂班上播')
    expect(s.state.pending).toHaveLength(1)
    const [time, place] = [s.state.time, s.state.locationId]
    const again = await rejudgeTurn(s)
    expect(again.quiet).toBeUndefined()
    expect([s.state.time, s.state.locationId, s.state.pending.length]).toEqual([time, place, 1])
    expect(q(s, 'organization.memberOf', XQ).position).toBe('assistant')
    eachBranchReplays(s)
  })

  it('路上遇到人：停在那裡；還在場景裡時不能照常過', async () => {
    const scenes = (w: any) => {
      for (const t of w.modules.encounters.tables) t.entries = t.entries.filter((e: any) => e.form === 'scene' && t.id === 'elevator').map((e: any) => ({ ...e, parts: undefined }))
    }
    const { s } = stage({ encounters: 1, patch: scenes })
    await hire(s)
    const r = await runRoutine(s, { days: 3 })
    expect([r.days, r.stopped]).toEqual([1, '偶遇'])
    expect(s.state.locationId).toBe(STUDIO)
    expect(evs(s, 'shift_worked')).toHaveLength(0)
    const turn = s.state.turn
    const no = await runRoutine(s, { days: 3 })
    expect(no).toMatchObject({ days: 0, stopped: '偶遇還沒結束' })
    expect(s.state.turn).toBe(turn)
  })

  it('錢花光了只停一次：再按就不為同一件事停；進過帳、又花光時才再停', async () => {
    const { s, count } = stage({ bank: 100, patch: (w) => void (w.start.modules.economy.expenses = []) })
    const first = await runRoutine(s, { days: 14 })
    expect(first.stopped).toBe('錢花光了')
    expect(first.days).toBeLessThan(5)
    const n = count('narration')
    const next = await runRoutine(s, { days: 8 })
    expect([next.days, next.stopped]).toEqual([8, undefined])
    expect(count('narration')).toBe(n)
    // 每天的系統紀錄照寫
    expect(next.last!.body).toContain('錢花光了')
    resolveCommands(s, [any({ id: 'sys.earn', type: 'earn', params: { amount: 150, what: '打零工' }, source: 'system', tier: 2 })], { ambient: false })
    expect((await runRoutine(s, { days: 14 })).stopped).toBe('錢花光了')
  })

  it('按停止：停在上一天結束的地方；正文寫到一半按停止，那一天不算', async () => {
    const { s, next, trouble } = stage()
    await hire(s)
    const stop = new AbortController()
    const r = await runRoutine(s, { days: 9, signal: stop.signal, onDay: async (n) => void (n === 3 && stop.abort()) })
    expect([r.days, r.stopped]).toEqual([2, ROUTINE_STOPPED])
    expect(s.state.time).toBe(at(3, 8, 50))

    const mid = new AbortController()
    trouble.on = true
    const before = structuredClone(coreOf(s.state))
    next.narrate = () => {
      mid.abort()
      throw new Error('aborted')
    }
    expect(await runRoutine(s, { days: 2, signal: mid.signal })).toMatchObject({ days: 0, stopped: ROUTINE_STOPPED })
    expect(coreOf(s.state)).toEqual(before)
  })

  it('要寫正文時 AI 失敗：錯誤照樣丟出來，那一天還原，前面幾天都在', async () => {
    const { s, next, trouble } = stage()
    await hire(s)
    next.narrate = () => {
      throw new Error('連不上')
    }
    await expect(runRoutine(s, { days: 5, onDay: (n) => void (trouble.on = n === 3) })).rejects.toThrow('連不上')
    expect(s.state.time).toBe(at(3, 8, 50))
    expect(evs(s, 'shift_worked')).toHaveLength(2)
  })

  it('天數要是 1 到 14 的整數', async () => {
    const { s } = stage()
    for (const days of [0, 15, 1.5, NaN]) await expect(runRoutine(s, { days })).rejects.toThrow('1 到 14 天')
  })
})

describe('每一天都是一般的一輪', () => {
  it('倒回到第二天：狀態回到那時；重生成寫真正的正文；存讀檔、重播一致', async () => {
    const { s, count } = stage()
    await hire(s)
    await runRoutine(s, { days: 2 })
    const second = structuredClone(coreOf(s.state))
    await runRoutine(s, { days: 2 })
    rewindTurn(s)
    rewindTurn(s)
    expect(coreOf(s.state)).toEqual(second)
    await runRoutine(s, { days: 1 })
    const n = count('narration')
    const r = await regenerateTurn(s)
    expect(r.quiet).toBeUndefined()
    expect(count('narration')).toBe(n + 1)
    eachBranchReplays(s)
    const back = saveAndLoad(s)
    expect(coreOf(back.state)).toEqual(coreOf(s.state))
    expect(coreOf(stateAt(back, back.state.branchId, allEvents(back).at(-1)!.seq))).toEqual(coreOf(s.state))
    expect((await runRoutine(back, { days: 1 })).days).toBe(1)
  })

  it('不是安靜的一輪照舊：前面的指令被拒絕，後面的照樣判定', async () => {
    const { s } = stage()
    const from = s.state.time
    const r = await runTurn(s, '', { commands: [{ type: 'move', params: { to: '沒有這個地方' } }, { type: 'wait', params: { minutes: 60 } }] })
    expect(r.rejected).toHaveLength(1)
    expect(s.state.time).toBe(from + 60)
  })

  it('意圖解析的等待寫明不要一次跳過去', () => {
    const { s } = stage()
    expect(s.kernel.command('wait')!.description).toContain('照常過幾天')
  })
})
