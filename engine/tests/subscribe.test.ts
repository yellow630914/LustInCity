// 事件訂閱與後續指令（01 章 §3.5、§6；ADR 0012）：模組聽別的模組的事件（不直接 import），觸發後續事件；
// 後續指令走同一條匯流排與驗證。用 src/testing/fixtures.ts 的 scheduleFixture（合約 → 排班 → 行事曆 → 有沒有到）
// 與測試裡的小模組驗證：重播一致、連鎖有上限、擲骰只在判定裡、重大決定只聽玩家的。

import { describe, expect, it } from 'vitest'
import { KernelError, SUBSCRIPTION_DEPTH_MAX } from '../src/kernel/kernel'
import type { GameModule } from '../src/kernel/types'
import type { Command } from '../src/core/types'
import { rngUnit } from '../src/core/rng'
import { CALENDAR_ID, type CalendarState } from '../src/modules/core'
import { answerCommand, turnChanges, undoChange } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { regenerateTurn, runTurn } from '../src/pipeline/turn'
import { inSequence } from '../src/ai/fake'
import { energyFixture, FIRST_SHIFT, scheduleFixture, SCHEDULE_FIXTURE_ID, type ScheduleFixtureState } from '../src/testing/fixtures'
import { coreOf, eachBranchReplays, energy, saveAndLoad, testSession } from './helpers'

const NONE = '{"commands":[]}'
const BODY = '測試正文。'.repeat(10)
const cmd = (type: string, params: Record<string, unknown> = {}, source: Command['source'] = 'ui', id = `${source}.${type}`): Command => ({ id, type, params, source, tier: 1 })
const entries = (s: Session) => (s.state.modules[CALENDAR_ID] as CalendarState).entries
const shifts = (s: Session) => (s.state.modules[SCHEDULE_FIXTURE_ID] as ScheduleFixtureState).shifts
const ofType = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)

/** 系統的等待把時間推到 t（每次最多 720 分鐘，分幾次：中間的 tick 照樣一段一段跑） */
function advanceTo(s: Session, t: number) {
  while (s.state.time < t) resolveCommands(s, [cmd('wait', { minutes: Math.min(720, t - s.state.time) }, 'system', `sys.wait.${s.state.nextSeq}`)])
}

/** 一個只有事件與計數的小模組：聽 listen，發 emit（測連鎖用） */
function echo(id: string, listen: string, emitType: string, extra: Partial<GameModule> = {}): GameModule {
  return {
    id,
    name: id,
    tier: 'common',
    initState: () => ({ n: 0 }),
    events: { [emitType]: (st) => void ((st.modules[id] as { n: number }).n += 1) },
    subscribe: [{ id: `${id}.on_${listen}`, events: [listen], run: (ctx) => void ctx.emit(emitType) }],
    ...extra,
  }
}

describe('事件訂閱：合約 → 排班 → 行事曆（模組之間不直接 import）', () => {
  it('合約簽下後，排班模組用後續指令排進行事曆；項目記下排入的模組與鍵；後續事件記在 system 帳上', async () => {
    const { session: s } = testSession({ intent: NONE, narration: BODY, extraction: '{}' }, [energyFixture, scheduleFixture])
    const base = structuredClone(s.state)
    const r = await runTurn(s, '', { commands: [{ type: 'test_sign_contract' }] })
    const signed = ofType(s, 'test_contract_signed')[0]!
    const planned = ofType(s, 'shift_planned')[0]!
    const added = ofType(s, 'calendar_entry_added')[0]!
    // 依序：觸發的事件 → 訂閱的事件 → 後續指令的事件
    expect(signed.seq).toBeLessThan(planned.seq)
    expect(planned.seq).toBeLessThan(added.seq)
    expect(signed.source).toBe('ui')
    expect([planned.source, added.source]).toEqual(['system', 'system'])
    // 訂閱的事件沿用觸發事件的 causedBy；後續指令有自己的 id
    expect(planned.causedBy).toBe(signed.causedBy)
    expect(added.causedBy).toMatch(/^f\d+/)
    const start = 24 * 60 + FIRST_SHIFT.hour * 60
    expect(entries(s)).toEqual([expect.objectContaining({ title: FIRST_SHIFT.title, start, end: start + FIRST_SHIFT.minutes, owner: SCHEDULE_FIXTURE_ID, ref: FIRST_SHIFT.ref })])
    // 後續指令寫的事實進判定摘要；本輪變化列出；寫了怎麼退的能單獨撤（ADR 0070）
    expect(r.brief.facts).toEqual(expect.arrayContaining(['簽了約', expect.stringContaining(FIRST_SHIFT.title)]))
    const lines = r.changes.filter((c) => c.text.includes(FIRST_SHIFT.title))
    expect(lines.map((c) => c.text)).toEqual(['排班：第一次上工', expect.stringMatching(/^行事曆：.*第一次上工$/)])
    expect(lines.map((c) => [c.source, c.undoable])).toEqual([['system', false], ['system', true]])
    // INV-3：重播只套用事件，不再執行訂閱，得到一樣的狀態
    expect(coreOf(s.kernel.replay(base, s.state.events))).toEqual(coreOf(s.state))
    expect(s.kernel.replay(base, s.state.events).events).toHaveLength(s.state.events.length)
  })

  it('行程結束時，排入它的模組判定有沒有到（訂閱行事曆的事件）；存讀檔後照樣運作、重播一致', async () => {
    const play = async (work: boolean) => {
      const { session } = testSession({ intent: NONE, narration: BODY, extraction: '{}' }, [energyFixture, scheduleFixture])
      const base = structuredClone(session.state)
      await runTurn(session, '', { commands: [{ type: 'test_sign_contract' }] })
      const s = saveAndLoad(session)
      const start = entries(s)[0]!.start
      advanceTo(s, start)
      if (work) resolveCommands(s, [cmd('work')])
      advanceTo(s, start + FIRST_SHIFT.minutes + 30)
      expect(entries(s)).toEqual([])
      expect(coreOf(s.kernel.replay(base, s.state.events))).toEqual(coreOf(s.state))
      return { s, checked: ofType(s, 'shift_checked') }
    }
    const done = await play(true)
    expect(done.checked.map((e) => e.summary)).toEqual(['第一次上工：有到'])
    expect(shifts(done.s)[FIRST_SHIFT.ref]!.status).toBe('done')
    const missed = await play(false)
    expect(missed.checked.map((e) => e.summary)).toEqual(['第一次上工：缺席'])
    // 提醒的事件也帶著 owner 與 ref
    expect(ofType(missed.s, 'calendar_reminded')[0]!.payload).toMatchObject({ owner: SCHEDULE_FIXTURE_ID, ref: FIRST_SHIFT.ref })
  })

  it('AI 送的 add_calendar_entry 不能冒充模組：沒有 owner，ref 不讀', () => {
    const { session: s } = testSession({}, [])
    resolveCommands(s, [{ ...cmd('add_calendar_entry', { title: '吃飯', day: 2, time: '12:00', ref: 'fake', owner: 'x' }, 'intent'), tier: 2 }])
    expect(entries(s)[0]).not.toHaveProperty('owner')
    expect(entries(s)[0]).not.toHaveProperty('ref')
  })
})

describe('事件訂閱：連鎖與防護', () => {
  it(`連鎖最多 ${SUBSCRIPTION_DEPTH_MAX} 代：互相觸發的訂閱會停下來，記一筆隱藏的 subscription_halted；重播一致`, () => {
    const start: Partial<GameModule> = { commands: [{ type: 'ping_start', tier: 1, description: '', params: {}, resolve: (ctx) => void ctx.emit('ping') }] }
    const ping = echo('pinger', 'pong', 'ping', start)
    const pong = echo('ponger', 'ping', 'pong')
    const { session: s } = testSession({}, [ping, pong])
    const base = structuredClone(s.state)
    const r = resolveCommands(s, [cmd('ping_start')])
    // 第 0 代 ping（指令）→ 1 pong → 2 ping → 3 pong → 4 ping → 第 5 代停止
    expect(ofType(s, 'ping')).toHaveLength(3)
    expect(ofType(s, 'pong')).toHaveLength(2)
    const halted = ofType(s, 'subscription_halted')
    expect(halted).toHaveLength(1)
    expect(halted[0]!.payload).toMatchObject({ subscription: 'ponger.on_ping', gen: SUBSCRIPTION_DEPTH_MAX + 1 })
    expect(halted[0]!.visibility).toBe('hidden')
    expect(moduleCtx(s) && s.kernel.changeLines(moduleCtx(s), r.events).some((c) => c.eventId === halted[0]!.id)).toBe(false)
    expect(coreOf(s.kernel.replay(base, s.state.events))).toEqual(coreOf(s.state))
  })

  it('後續指令送自己也會停下來；同一個事件的訂閱依模組載入順序執行', () => {
    const order: string[] = []
    const loop: GameModule = {
      id: 'loop',
      name: 'loop',
      tier: 'common',
      events: { looped: () => {} },
      commands: [{ type: 'again', tier: 1, description: '', params: {}, resolve: (ctx) => (ctx.emit('looped'), ctx.dispatch('again')) }],
    }
    const a: GameModule = { id: 'a', name: 'a', tier: 'common', subscribe: [{ id: 'a.x', events: ['looped'], run: () => void order.push('a') }] }
    const b: GameModule = { id: 'b', name: 'b', tier: 'common', dependencies: ['a'], subscribe: [{ id: 'b.x', events: ['looped'], run: () => void order.push('b') }] }
    const { session: s } = testSession({}, [b, loop, a])
    resolveCommands(s, [cmd('again')])
    expect(ofType(s, 'looped')).toHaveLength(SUBSCRIPTION_DEPTH_MAX + 1)
    // 第 4 代的 looped 的訂閱與第 4 代送出的 again 都在第 5 代停下
    expect(ofType(s, 'subscription_halted').map((e) => e.payload.subscription ?? e.payload.command)).toEqual(['a.x', 'b.x', 'again'])
    expect(order.slice(0, 2)).toEqual(['a', 'b'])
  })

  it('INV-16：訂閱裡可以擲骰（結果寫進 payload，= f(種子, 事件序號)）；送後續指令與擲骰都只能在判定裡', () => {
    const roller: GameModule = {
      id: 'roller',
      name: 'roller',
      tier: 'common',
      events: { rolled: () => {} },
      subscribe: [{ id: 'roller.on_rest', events: ['energy_changed'], run: (ctx) => void ctx.emit('rolled', { roll: ctx.rng.int(1, 100) }) }],
      queries: { bad: (ctx) => ctx.dispatch('rest') },
    }
    const { session: s } = testSession({}, [energyFixture, roller])
    resolveCommands(s, [cmd('rest')])
    const e = ofType(s, 'rolled')[0]!
    expect(e.payload.roll).toBe(1 + Math.floor(rngUnit(s.state.seed, e.seq, 0) * 100))
    expect(() => moduleCtx(s).query('roller.bad')).toThrow(KernelError)
    expect(() => moduleCtx(s).dispatch('rest')).toThrow(KernelError)
  })
})

describe('後續指令：同一條匯流排與驗證', () => {
  /** 聽 trigger，送 type（params） */
  const sender = (trigger: string, type: string, params: Record<string, unknown> = {}): GameModule => ({
    id: `send.${type}`,
    name: 'sender',
    tier: 'common',
    subscribe: [{ id: `send.${type}.on_${trigger}`, events: [trigger], run: (ctx) => ctx.dispatch(type, params) }],
  })

  it('INV-6：來源一律是 system：L2 可以；只開放給介面、只給萃取的指令拒絕；驗證照跑，拒絕的理由是給人看的句子', () => {
    const { session: s } = testSession({}, [energyFixture, sender('worked', 'modify_energy', { delta: -99 }), sender('test_contract_signed', 'arrive', { to: '天台' })])
    resolveCommands(s, [cmd('work'), cmd('test_sign_contract')])
    // modify_energy 照送的值（一次變多少不設上限，ADR 0021），精力夾在值域 0–100：扣到 0
    const drop = ofType(s, 'energy_changed').find((e) => e.causedBy?.startsWith('f'))!
    expect(drop.source).toBe('system')
    expect(energy(s)).toBe(0)
    expect(Number(drop.payload.delta)).toBeLessThan(-30)
    // arrive 只給萃取
    const rej = ofType(s, 'command_rejected').map((e) => e.summary)
    expect(rej).toEqual(['地點：只用來記錄正文寫出的結果'])
    expect(rej.join()).not.toMatch(/arrive|system|extraction/)
  })

  it('INV-7：後續指令裡的主角重大決定——玩家自己的操作引起的先問玩家；tick（系統）引起的拒絕', async () => {
    const { session: s } = testSession({ intent: NONE, narration: '正文。'.repeat(10), extraction: '{}' }, [energyFixture, sender('worked', 'test_sign_contract')])
    const r1 = await runTurn(s, '', { commands: [{ type: 'work' }] })
    expect(ofType(s, 'test_contract_signed')).toHaveLength(0)
    expect(s.state.pending).toHaveLength(1)
    expect(s.state.pending[0]!.command).toMatchObject({ type: 'test_sign_contract', source: 'system', by: 'send.test_sign_contract' })
    expect(r1.brief.pending).toEqual(['簽署：測試合約：簽了就不能反悔'])
    // 玩家確認後執行
    await runTurn(s, '', { commands: [answerCommand(s.state.pending[0]!.id, 'confirm')] })
    expect(ofType(s, 'test_contract_signed')).toHaveLength(1)

    const alarm: GameModule = { id: 'alarm', name: 'alarm', tier: 'common', events: { alarmed: () => {} }, ticks: [{ id: 'alarm', interval: 'hour', run: (ctx) => void ctx.emit('alarmed') }] }
    const { session: t } = testSession({}, [energyFixture, alarm, sender('alarmed', 'test_sign_contract')])
    resolveCommands(t, [cmd('wait', { minutes: 120 })])
    expect(ofType(t, 'test_contract_signed')).toHaveLength(0)
    expect(t.state.pending).toEqual([])
    expect(ofType(t, 'command_rejected').map((e) => e.summary)).toContain('簽署：測試合約：主角的重大決定要等玩家開口')
  })
})

describe('事件訂閱：和萃取、撤銷、重生成一起', () => {
  /** 數行事曆項目：加入 +1，移除 −1（自己的事件；撤銷時反向事件也會觸發） */
  const counter: GameModule<{ n: number }> = {
    id: 'counter',
    name: 'counter',
    tier: 'common',
    initState: () => ({ n: 0 }),
    events: { counted: { reduce: (st, e) => void ((st.modules.counter as { n: number }).n += Number(e.payload.d)), summary: (e) => `計數 ${Number(e.payload.d)}` } },
    subscribe: [
      { id: 'counter.add', events: ['calendar_entry_added'], run: (ctx, _e, out) => (ctx.emit('counted', { d: 1 }), void out.facts.push('記下一筆行程')) },
      { id: 'counter.remove', events: ['calendar_entry_removed'], run: (ctx) => void ctx.emit('counted', { d: -1 }) },
      { id: 'counter.npc', events: ['npc_created'], run: (_ctx, _e, out) => void out.facts.push('認識了新的人') },
    ],
  }
  const n = (s: Session) => (s.state.modules.counter as { n: number }).n
  const entry = { type: 'add_calendar_entry', params: { title: '和朋友吃飯', day: 2, time: '19:00' } }

  it('萃取記下的變化也觸發訂閱（事實進紀要）；撤銷的反向事件觸發反應，反應不出現在本輪變化；重生成時跟著重跑', async () => {
    const { session: s } = testSession(
      {
        intent: NONE,
        narration: inSequence('第一版。'.repeat(10), '第二版。'.repeat(10)),
        extraction: JSON.stringify({ narrativeLine: '約好了', commands: [entry], characters: [{ new: true, name: '蘇曼', age: 30, description: '鄰居', role: 'present' }] }),
      },
      [counter],
    )
    const base = structuredClone(s.state)
    const r = await runTurn(s, '約朋友')
    expect(n(s)).toBe(1)
    expect(r.record.facts).toEqual(expect.arrayContaining(['記下一筆行程', '認識了新的人']))
    const added = r.changes.find((c) => c.text.startsWith('行事曆：'))!
    expect(added.undoable).toBe(true)
    expect(undoChange(s, added.eventId).ok).toBe(true)
    expect(n(s)).toBe(0)
    // 撤銷引起的反應（計數 -1）不列在本輪變化
    expect(turnChanges(s).filter((c) => c.text.startsWith('計數')).map((c) => c.text)).toEqual(['計數 1'])
    expect(coreOf(s.kernel.replay(base, s.state.events))).toEqual(coreOf(s.state))
    // 重生成正文：萃取與它引起的訂閱重跑一次
    await regenerateTurn(s)
    expect(n(s)).toBe(1)
    eachBranchReplays(s)
  })
})
