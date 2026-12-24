// 第二批 A 組（dev/work/fix-batch2.md）：AI-05 打字說照常過到某時（carry_on；ADR 0066、INV-130）、AI-21 天亮前的「明天」、
// AI-73 前面還有別的指令時照樣問怎麼寫、AI-02／08／57 的意圖解析字句。魔都迷途的世界包與全部題材模組、假 AI。
// 第 1 天是 2025-09-01（週一）。工作室 18:00 開、離老小區 50 分鐘。

import { describe, expect, it, vi } from 'vitest'
import { MINUTES_PER_DAY, parseDateTime, parseDayRef } from '../src/kernel'
import type { ChoiceDraft } from '../src/kernel/types'
import { resolveCommands } from '../src/pipeline/resolve'
import { planDay, ROUTINE_DAYS_MAX, routineClashes, runRoutine } from '../src/pipeline/routine'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { rejudgeTurn, runTurn, type TurnOptions } from '../src/pipeline/turn'
import { defaultPromptSet } from '../src/prompts/defaults'
import { loadPromptSet } from '../src/prompts/promptset'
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

function stage(o: { time?: number; place?: string; take?: string[]; patch?: (w: any) => void } = {}) {
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    if (o.take) x.start = applyStart(x, [{ id: 'student', picks: o.take }])
    if (o.time !== undefined) x.start.time = o.time
    if (o.place) x.start.locationId = o.place
    for (const e of [...x.modules.organization.events, ...x.modules.courses.interruptions]) e.chance = 0
    for (const t of x.modules.encounters.tables) t.chance = 0
    o.patch?.(x)
    return x
  }
  const next: { intent: object[] } = { intent: [] }
  const { session: s, fake } = testSession({ intent: () => JSON.stringify({ commands: next.intent, summary: '' }), narration: () => BODY, extraction: '{}' }, [...lustincity.modules], { world })
  /** 玩家打一句話，意圖解析送這些指令 */
  const say = (commands: object[], more: TurnOptions = {}) => {
    next.intent = commands
    return runTurn(s, '照玩家說的做', more)
  }
  return { s, fake, say, count: (task: string) => fake.calls.filter((c) => c.task === task).length }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const carryOn = (until: string) => ({ type: 'carry_on', params: { until } })
const system = (s: Session, type: string, params: object) => expect(resolveCommands(s, [any({ id: `sys${s.state.nextSeq}`, type, params, source: 'system', tier: 2 })], { ambient: false }).rejected).toEqual([])
/** 約好的事（週六晚上 18:00，提早半小時提醒） */
const date = (s: Session, more: object = {}) => system(s, 'add_calendar_entry', { title: '和周以寧吃火鍋', day: '第 6 天', time: '18:00', minutes: 120, ...more })

async function hire(s: Session) {
  const o = q(s, 'organization.get', XQ)
  const p = o.positions.find((y: any) => y.id === 'assistant')
  system(s, 'offer_contract', { template: p.contract, party: XQ, partyName: o.name, position: p.id, positionTitle: p.title, terms: q(s, 'organization.terms', XQ) })
  await runTurn(s, '', { commands: [{ type: 'sign_contract', params: { offer: q(s, 'contract.offers').find((y: any) => y.party === XQ).id } }] })
}
const books = (s: Session) => ({
  time: s.state.time,
  place: s.state.locationId,
  accounts: q(s, 'economy.accounts'),
  ledger: any(s.state.modules.economy)
    .ledger.map((t: any) => ({ at: t.at, amount: t.amount, what: t.what }))
    .sort((a: any, b: any) => a.at - b.at || a.amount - b.amount),
  bills: q(s, 'economy.bills').map((b: any) => ({ name: b.name, amount: b.amount, due: b.due })),
  wage: q(s, 'economy.wage', XQ),
  month: q(s, 'occupation.month', XQ),
  courses: q(s, 'courses.items').map((c: any) => [c.name, c.attended, c.held]),
  stamina: q(s, 'body.stamina'),
  stress: q(s, 'body.stress'),
})

describe('照常過到某時（AI-05）', () => {
  it('和按鈕一天一天過相同：班、課、睡覺、薪水、帳單；只有一輪、正文寫一次，事實一天一行', async () => {
    const make = async () => {
      const x = stage({ take: ['el_brand'], time: at(1, 8) })
      await hire(x.s)
      return x
    }
    const [a, b] = [await make(), await make()]
    const turn = a.s.state.turn
    const button = await runRoutine(b.s, { days: 7 })
    expect([button.days, button.stopped]).toEqual([7, undefined])
    const r = await a.say([carryOn('第 8 天 08:50')])
    expect(b.s.state.time).toBe(at(8, 8, 50))
    expect(books(a.s)).toEqual(books(b.s))
    expect(evs(a.s, 'shift_worked').map((e) => [e.at, e.payload.minutes])).toEqual(evs(b.s, 'shift_worked').map((e) => [e.at, e.payload.minutes]))
    expect(evs(a.s, 'class_attended')).toHaveLength(2)
    expect([a.s.state.turn, a.count('intent'), a.count('narration')]).toEqual([turn + 1, 1, 2])
    expect(r.quiet).toBeUndefined()
    expect(r.rejected).toEqual([])
    const days = r.brief.facts.filter((f) => /^第 \d+ 天/.test(f))
    expect(days).toHaveLength(7)
    expect(days[0]).toMatch(/上課|上了/)
    expect(r.brief.facts.join()).not.toContain('過了 ')
    eachBranchReplays(a.s)
    expect(coreOf(saveAndLoad(a.s).state)).toEqual(coreOf(a.s.state))
  })

  it('過到那時才做後面的事；停在說的那一刻（班上到一半、還在睡都一樣）；重新判定相同', async () => {
    const { s, say } = stage()
    await hire(s)
    await say([carryOn('週三 21:00'), { type: 'move', params: { to: 'fsic_1f' } }])
    // 週三的班 18:00 開始，21:00 走
    expect(evs(s, 'shift_worked').map((e) => [e.at, e.payload.minutes])).toEqual([[at(2, 0), 360], [at(3, 0), 360], [at(3, 21), 180]])
    expect(s.state.locationId).toBe('fsic_1f')
    const [time, core] = [s.state.time, books(s)]
    await rejudgeTurn(s)
    expect(s.state.time).toBe(time)
    expect(books(s)).toEqual(core)
    await say([carryOn('明天 05:30')])
    expect(s.state).toMatchObject({ time: at(4, 5, 30), locationId: HOME })
    expect(evs(s, 'slept').at(-1)!.payload.minutes).toBe(330)
    eachBranchReplays(s)
  })

  it('沒有工作、沒有課：每天睡覺，到那時為止', async () => {
    const { s, say } = stage()
    const r = await say([carryOn('週日 20:00')])
    expect(s.state).toMatchObject({ time: at(7, 20), locationId: HOME })
    expect(evs(s, 'slept')).toHaveLength(6)
    expect(r.brief.hooks ?? []).toEqual([])
  })

  it('約好的事快到了就停在提醒那時，後面的事不做，正文知道停在哪裡', async () => {
    const { s, say } = stage()
    date(s)
    const r = await say([carryOn('第 10 天 08:00'), { type: 'move', params: { to: STUDIO } }])
    expect(s.state).toMatchObject({ time: at(6, 17, 30), locationId: HOME })
    expect(r.brief.hooks!.join()).toMatch(/快到約好的事了（和周以寧吃火鍋）.*後面的事還沒發生/)
    expect(r.rejected).toEqual([])
    // 再說一次：過到開始那一刻，再停一次；第三次才過去
    await say([carryOn('第 10 天 08:00')])
    expect(s.state.time).toBe(at(6, 18))
    await say([carryOn('第 10 天 08:00')])
    expect(s.state.time).toBe(at(10, 8))
    eachBranchReplays(s)
  })

  it('路遠的提早停，趕得上；就是過到約好的那時：到了，後面的事照做', async () => {
    const far = stage()
    date(far.s, { location: 'fsic_1f' })
    await far.say([carryOn('第 10 天 08:00')])
    expect(far.s.state.time).toBe(at(6, 17, 15))
    const { s, say } = stage()
    date(s)
    const r = await say([carryOn('第 6 天 18:00'), { type: 'move', params: { to: STUDIO } }])
    expect(s.state).toMatchObject({ time: at(6, 18, 50), locationId: STUDIO })
    expect(r.brief.hooks!.join()).not.toContain('原本要照常過到')
  })

  it('途中要玩家決定的事：停在那裡；超過十四天：先過十四天', async () => {
    const a = stage({ patch: (w) => void (w.modules.organization.events.find((e: any) => e.id === 'substitute_stream').chance = 1) })
    await hire(a.s)
    const r = await a.say([carryOn('週日 08:00'), { type: 'move', params: { to: 'fsic_1f' } }])
    expect(a.s.state.pending).toHaveLength(1)
    expect(a.s.state.time).toBeLessThan(at(2, 0))
    expect(a.s.state.locationId).toBe(STUDIO)
    expect(r.brief.hooks!.join()).toContain('途中有事')
    const b = stage()
    const long = await b.say([carryOn('9/30 08:00')])
    // 生活費之類的帳單提醒也會停
    expect(b.s.state.time).toBeLessThanOrEqual(at(1, 9) + ROUTINE_DAYS_MAX * MINUTES_PER_DAY)
    expect(long.brief.hooks!.join()).toContain('原本要照常過到')
  })

  it('時間看不懂、已經過了、沒寫：沒有發生，後面的照做；只開放給意圖解析', async () => {
    const { s, say } = stage()
    for (const until of ['', '週五', '第 1 天 07:00']) {
      const r = await say([carryOn(until)])
      expect(r.rejected, until).toHaveLength(1)
      expect(r.rejected[0]).toMatch(/^照常過日子：/)
    }
    expect(dayOf(s)).toBe(1)
    await say([{ type: 'start_intimate', params: { with: '周以寧' } }], { onChoice: async (d) => ({ option: d.options[0]!.id }) })
    expect(s.state.scene?.mode).toBe('intimate')
    expect((await say([carryOn('週五 08:00')])).rejected.join()).toMatch(/^照常過日子：先結束/)
    expect(dayOf(s)).toBe(1)
    expect(s.kernel.command('carry_on')!.sources).toEqual(['intent'])
  })
})
const dayOf = (s: Session) => Math.floor(s.state.time / MINUTES_PER_DAY) + 1

describe('按鈕「照常過幾天」也停在約好的事之前', () => {
  it('停在提醒那時（鉤子寫正文）；再按：停在開始那一刻，說是哪一件；往後看撞課只看到那時為止', async () => {
    const { s } = stage()
    date(s)
    const r = await runRoutine(s, { days: 10 })
    expect([r.days, s.state.time]).toEqual([6, at(6, 17, 30)])
    expect(r.stopped).toMatch(/^行事曆提醒：.*和周以寧吃火鍋/)
    const again = await runRoutine(s, { days: 10 })
    expect([again.days, again.stopped, s.state.time]).toEqual([1, '快到約好的事了（和周以寧吃火鍋）', at(6, 18)])
    const after = await runRoutine(s, { days: 1 })
    expect([after.days, after.stopped]).toEqual([1, undefined])
    eachBranchReplays(s)
  })

  it('例行的、帳單扣款、AI 也記了一筆上班：不停', async () => {
    const { s } = stage({ take: ['el_brand'], time: at(1, 8) })
    await hire(s)
    const work = q(s, 'core.calendar.entries')
    expect(work.some((e: any) => e.routine)).toBe(true)
    system(s, 'add_calendar_entry', { title: '去工作室上班', day: '第 2 天', time: '18:00', minutes: 360 })
    expect(planDay(s, undefined, { time: at(2, 9), place: HOME }).due).toBeUndefined()
    expect(routineClashes(s, 7)).toEqual({ kinds: [], clashes: [] })
  })
})

describe('天亮前說的「明天」（AI-21）', () => {
  it('明天、後天從天亮以後的白天算起；今天、星期、第幾天照舊；天亮後照舊', () => {
    const { s } = stage()
    const cal = s.world.calendar
    const night = at(2, 2, 10)
    expect(parseDateTime(cal, '明天 14:00', night)).toEqual({ ok: true, at: at(2, 14) })
    expect(parseDateTime(cal, '後天 14:00', night)).toEqual({ ok: true, at: at(3, 14) })
    expect(parseDateTime(cal, '今天 14:00', night)).toEqual({ ok: true, at: at(2, 14) })
    expect(parseDateTime(cal, '第 3 天 14:00', night)).toEqual({ ok: true, at: at(3, 14) })
    expect(parseDayRef(cal, '週三', night, 840)).toBe(3)
    expect(parseDateTime(cal, '明天 14:00', at(2, 4, 59))).toEqual({ ok: true, at: at(2, 14) })
    expect(parseDateTime(cal, '明天 14:00', at(2, 5))).toEqual({ ok: true, at: at(3, 14) })
    expect(parseDateTime(cal, '明天 14:00', at(1, 23, 50))).toEqual({ ok: true, at: at(2, 14) })
  })

  it('等到明天下午、約在明天下午：都是天亮後的那天；給 AI 的日期對照一致', async () => {
    const { s, say, fake } = stage({ time: at(2, 0, 40) })
    await say([{ type: 'add_calendar_entry', params: { title: '和周以寧看房', day: '明天', time: '15:00' } }])
    expect(q(s, 'core.calendar.entries').find((e: any) => e.title.includes('看房')).start).toBe(at(2, 15))
    const prompt = fake.calls.find((c) => c.task === 'intent')!.user
    expect(prompt).toContain('明天＝第 2 天')
    expect(prompt).toContain('後天＝第 3 天')
    expect(prompt).toContain('天還沒亮')
    await say([{ type: 'wait', params: { until: '明天 14:00' } }])
    expect(s.state.time).toBe(at(2, 14))
    await say([])
    const later = fake.calls.filter((c) => c.task === 'intent').at(-1)!.user
    expect(later).toContain('明天＝第 3 天')
    expect(later).not.toContain('天還沒亮')
  })
})

describe('要挑做法的指令排在別的指令後面（AI-73）', () => {
  const go = (more: object[] = []) => [{ type: 'move', params: { to: HOME } }, { type: 'wait', params: { until: '明天 20:00' } }, ...more, { type: 'start_intimate', params: { with: '周以寧' } }]
  const pick = () => vi.fn(async (d: ChoiceDraft) => ({ option: d.options[0]!.id }))
  const near = () => stage({ place: 'fsic_1f', time: at(1, 15), patch: (w) => void (Object.values<any>(w.characters).find((x) => x.name === '周以寧').locationId = HOME) })

  it('先試跑前面的再問：問一次、挑了就開始；時間地點只動一次；重新判定、重播一致', async () => {
    const { s, say } = near()
    const onChoice = pick()
    const r = await say(go(), { onChoice })
    expect(onChoice).toHaveBeenCalledTimes(1)
    expect(r.rejected).toEqual([])
    expect(s.state).toMatchObject({ locationId: HOME, scene: { mode: 'intimate' } })
    expect(s.state.time).toBeGreaterThanOrEqual(at(2, 20))
    expect(evs(s, 'time_advanced').filter((e) => e.payload.wait)).toHaveLength(1)
    eachBranchReplays(s)
    const again = await rejudgeTurn(s, { onChoice })
    expect(again.rejected).toEqual([])
    expect(onChoice).toHaveBeenCalledTimes(2)
  })

  // 審查 2026-12-24-batch2 必修 4
  it('前面的照常過停在約好的事之前：後面的還沒輪到，不問；過得到的照問', async () => {
    const { s, say } = near()
    const onChoice = pick()
    const later = (until: string) => [{ type: 'move', params: { to: HOME } }, carryOn(until), { type: 'start_intimate', params: { with: '周以寧' } }]
    date(s)
    const r = await say(later('第 8 天 20:00'), { onChoice })
    expect(onChoice).not.toHaveBeenCalled()
    expect([s.state.time, s.state.scene]).toEqual([at(6, 17, 30), undefined])
    expect(r.rejected).toEqual([])
    await say(later('第 6 天 17:45'), { onChoice })
    expect(onChoice).toHaveBeenCalledTimes(1)
    expect(s.state.scene?.mode).toBe('intimate')
    eachBranchReplays(s)
  })

  it('先不要：前面的照做，沒有開始', async () => {
    const { s, say } = near()
    await say(go(), { onChoice: async () => null })
    expect(s.state.scene).toBeUndefined()
    expect(s.state.time).toBeGreaterThanOrEqual(at(2, 20))
  })

  it('前面的沒做成（人不在那裡）：不問，照舊沒有發生；介面送的排在前面也算', async () => {
    const { s, say } = near()
    const onChoice = pick()
    const r = await say([{ type: 'start_intimate', params: { with: '周以寧' } }], { onChoice })
    expect(onChoice).not.toHaveBeenCalled()
    expect(r.rejected.join()).toContain('不在身邊')
    await say([{ type: 'start_intimate', params: { with: '周以寧' } }], { onChoice, commands: [{ type: 'move', params: { to: HOME } }], intent: true })
    expect(onChoice).toHaveBeenCalledTimes(1)
    expect(s.state.scene?.mode).toBe('intimate')
  })
})

describe('意圖解析的字句', () => {
  const rule = (id: string) => defaultPromptSet().tasks.intent.rules.find((r) => r.id === id)!.text
  it('I4：照常過到某時用 carry_on；今天晚一點才做的事先等到那時（AI-05、AI-57）', () => {
    for (const t of ['用 carry_on 過到玩家說的那個時候', '先用 wait 等到那個時段（下午 14:00、傍晚 17:00、晚上 19:00', '只是和別人約時間、跟別人說、心裡打算的，不用等']) expect(rule('I4')).toContain(t)
  })
  it('I5：去某處做沒有指令的事也要移動；住處裡的房間不移動（AI-08、AI-02）', () => {
    for (const t of ['先送移動，後面的事沒有指令可用（拍照、聊天）也一樣要移動', '指的是這個住處裡的：不送 move', '人在外面說回家做什麼，照平常先 move 回住處', '人不在那裡時，先 move 過去再送上班、上課的指令']) expect(rule('I5')).toContain(t)
  })
  it('舊玩家存下的預設文字換成現在的', () => {
    const raw = JSON.parse(JSON.stringify(defaultPromptSet()))
    const cut: Record<string, string> = { I4: '玩家要跳過一段時間又說', I5: '一句話裡先到某處再做事' }
    for (const r of raw.tasks.intent.rules) if (cut[r.id]) r.text = r.text.slice(0, r.text.indexOf(cut[r.id]!))
    raw.tasks.intent.rules.find((r: any) => r.id === 'I4').text += '玩家要跳過一段時間又說照常上班時，wait 只等到下一次上班開始（不知道幾點就照玩家的話等到下一次），那一次的班交給上班的指令，不要用一個 wait 跳過中間的班。'
    const now = loadPromptSet(raw).tasks.intent.rules
    for (const id of ['I4', 'I5']) expect(now.find((r) => r.id === id)!.text).toBe(rule(id))
  })
})
