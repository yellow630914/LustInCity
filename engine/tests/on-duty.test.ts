// 上班中（ADR 0084）：開始上班之後在工作的地方過的時間都算這一班，離開、做滿、下班時結算。
import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { turnChanges, undoChange } from '../src/pipeline/changes'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { intentPrompt } from '../src/pipeline/intent'
import { runAction } from '../src/pipeline/actions'
import { runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds/lustincity'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const SHOP = 'shopping_district'
const q = (s: Session, name: string, ...a: unknown[]) => any(moduleCtx(s)).query(name, ...a)
const shifts = (s: Session) => s.state.events.filter((e) => e.type === 'shift_worked').map((e) => any(e.payload))
const duty = (s: Session) => any(s.state.modules.occupation).duty
const bal = (s: Session) => q(s, 'economy.balance') as number
const vigor = (s: Session) => q(s, 'body.stamina').value as number
const c = (type: string, params: object = {}) => ({ type, params })
const composedIntent = (s: Session) => { const p = intentPrompt(s, '發呆', ''); return JSON.stringify(p) }
const START = c('start_shift')
const wait = (minutes: number) => c('wait', { minutes, activity: '做事' })

/** 早上九點、站在店裡、有一份時薪 25、一班 8 小時的工作。risk：每小時的中斷機率 */
async function stage(more: { risk?: number; month?: boolean } = {}) {
  let mine: unknown[] = []
  let told: unknown[] = []
  let scene: object | undefined
  const risk: GameModule = { id: 'x.risk', name: '測試', tier: 'common', contributes: { shiftRisks: () => ({ id: 'spill', chance: more.risk ?? 0, text: '有客人打翻了整排飲料' }) } }
  const { session: s } = testSession(
    { intent: () => JSON.stringify({ commands: mine.splice(0) }), narration: '店裡的咖啡機一直在響。'.repeat(3), extraction: () => JSON.stringify({ narrativeLine: '忙了一會兒', facts: [], ...(scene ? { scene } : {}), commands: told.splice(0) }) },
    [...(lustincity.modules as GameModule[]), risk],
    { world: (w) => { const x = structuredClone(any(w)); for (const t of x.modules.encounters.tables) t.chance = 0; x.start.modules.economy.expenses = []; x.start.modules.economy.lifestyle = {}; return x } },
  )
  const play = async (intent: unknown[], ex: unknown[] = [], where?: object) => {
    mine = [...intent]
    told = [...ex]
    scene = where
    return runTurn(s, '我繼續忙')
  }
  await play([], [c('note_job', { place: SHOP, name: '轉角咖啡', title: '店員', pay: 25, per: 'hour', hours: 8, from: '09:00', taken: true, ...(more.month ? { when: 'month' } : {}) })])
  await play([c('wait', { until: '明天 08:00' }), c('move', { to: SHOP })])
  await play([c('wait', { until: '09:00' })])
  expect([s.state.locationId, s.state.time % 1440]).toEqual([SHOP, 540])
  return { s, play, t0: s.state.time, b0: bal(s), e0: vigor(s) }
}

describe('上班中', () => {
  it('人在工作的地方、還沒開始時每一輪都問意圖解析；回答不是來上班的，什麼都不發生', async () => {
    const x = await stage()
    const asked = () => q(x.s, 'occupation.jobs').length && composedIntent(x.s).includes('主角是來上班的嗎')
    expect(asked()).toBe(true)
    const r = await x.play([c('start_shift', { working: false }), wait(30)])
    expect([duty(x.s), r.rejected, turnChanges(x.s, x.s.state.turn, { all: true }).filter((l) => l.text.includes('上班'))]).toEqual([undefined, [], []])
    expect(asked()).toBe(true)
    await x.play([c('start_shift', { working: true }), wait(30)])
    expect([duty(x.s).since, asked()]).toEqual([x.t0 + 30, false])
    // 做滿了、離開了不問
    await x.play([wait(480)])
    expect([duty(x.s), asked()]).toEqual([undefined, false])
    await x.play([wait(960), c('move', { to: 'old_compound' })])
    expect(asked()).toBe(false)
    eachBranchReplays(x.s)
  })

  it('八小時切成好幾段：只說一次開始，做事、聊天、五分鐘的小事都算；做滿自動下班，結算一次', async () => {
    const x = await stage()
    await x.play([START, wait(55)])
    expect(duty(x.s)).toMatchObject({ since: x.t0, room: 480 })
    expect([shifts(x.s), bal(x.s) - x.b0]).toEqual([[], 0])
    await x.play([])
    await x.play([wait(60)])
    expect(q(x.s, 'occupation.today', q(x.s, 'occupation.jobs')[0].key)).toBe(x.s.state.time - x.t0)
    expect(vigor(x.s)).toBeLessThan(x.e0)
    saveAndLoad(x.s)
    for (let i = 0; i < 5; i++) await x.play([wait(80)])
    expect(duty(x.s)).toBeUndefined()
    expect(shifts(x.s)).toHaveLength(1)
    expect(shifts(x.s)[0]).toMatchObject({ minutes: 480, pay: 200, stamina: 30 })
    expect([bal(x.s) - x.b0, x.e0 - vigor(x.s)]).toEqual([200, 30])
    eachBranchReplays(x.s)
  })

  it('提早下班照實際的分鐘算；再開始只剩剩下的；一天最多一班', async () => {
    const x = await stage()
    await x.play([START, wait(90)])
    await x.play([c('end_shift')])
    expect(shifts(x.s)).toMatchObject([{ minutes: 90, pay: 38 }])
    const t = x.s.state.time
    await x.play([START, wait(600)])
    expect(shifts(x.s)[1]).toMatchObject({ minutes: 390 })
    expect(x.s.state.time - t).toBeGreaterThanOrEqual(600)
    expect((await x.play([START])).rejected.join()).toContain('今天的班已經上完了')
    eachBranchReplays(x.s)
  })

  it('離開店裡就下班：路上的時間不算', async () => {
    const x = await stage()
    await x.play([START, wait(120), c('move', { to: 'old_compound' })])
    expect(shifts(x.s)).toMatchObject([{ minutes: 120, pay: 50 }])
    expect(duty(x.s)).toBeUndefined()
    // 正文把主角帶到別處不算下班；還做得完，時數可以有小數
    const y = await stage()
    await y.play([START, wait(60)], [], { location: 'old_compound' })
    expect([duty(y.s)?.since, shifts(y.s)]).toEqual([y.t0, []])
    expect((await y.play([c('work_shift', { hours: 1.5 })])).rejected).toEqual([])
    expect(shifts(y.s).map((p) => p.minutes)).toEqual([60, 90])
    await y.play([c('move', { to: SHOP })])
    expect(duty(y.s)).toBeTruthy()
  })

  it('正文寫主角上工、下班：正文裡過的時間算進去；中間不算兩次', async () => {
    const x = await stage()
    const t = x.s.state.time
    await x.play([wait(1)], [START], { time: '11:00' })
    expect(duty(x.s).since).toBe(t + 1)
    await x.play([wait(30)], [c('end_shift')], { time: '13:00' })
    expect(shifts(x.s)).toMatchObject([{ minutes: 239 }])
    // 沒寫過了多久：算到寫下班的那一刻，之後的不算
    await x.play([START, wait(60)], [c('end_shift')])
    await x.play([wait(200)])
    expect(shifts(x.s)[1]).toMatchObject({ minutes: 60 })
    eachBranchReplays(x.s)
  })

  it('一次跳過：上班中按「上班」把剩下的上完，前面的照算；沒在上班時說上兩小時，做完就是下班', async () => {
    const x = await stage()
    await x.play([START, wait(100)])
    expect(x.s.kernel.actions(moduleCtx(x.s)).map((a: any) => a.id)).toContain('occupation.leave')
    await runAction(x.s, 'occupation.work')
    expect(shifts(x.s).map((p) => p.minutes)).toEqual([100, 380])
    expect(bal(x.s) - x.b0).toBeGreaterThanOrEqual(200)
    expect(bal(x.s) - x.b0).toBeLessThanOrEqual(201)
    const y = await stage()
    await y.play([c('work_shift', { hours: 2 })])
    await y.play([wait(300)])
    expect(shifts(y.s).map((p) => p.minutes)).toEqual([120])
  })

  it('「下班」按鈕；一班最多一個突發事件，發生之後還在上班', async () => {
    const x = await stage({ risk: 1 })
    const r = await x.play([START, wait(70)])
    expect(JSON.stringify(r.brief)).toContain('有客人打翻了整排飲料')
    await x.play([wait(130)])
    expect(x.s.state.events.filter((e) => e.type === 'shift_interrupted')).toHaveLength(1)
    expect(duty(x.s)).toBeTruthy()
    await runAction(x.s, 'occupation.leave')
    expect(shifts(x.s)).toMatchObject([{ minutes: 200, interrupted: { module: 'x.risk', entry: 'spill' } }])
  })

  it('月薪的記進待發；做到一半辭職，做過的當場結清', async () => {
    const x = await stage({ month: true })
    await x.play([START, wait(120)])
    await x.play([c('end_shift')])
    const key = q(x.s, 'occupation.jobs')[0].key
    expect([bal(x.s) - x.b0, q(x.s, 'economy.wage', key).owed]).toEqual([0, 50])
    await x.play([START, wait(60)])
    await x.play([c('quit_job', { job: key })])
    expect([duty(x.s), bal(x.s) - x.b0]).toEqual([undefined, 75])
  })

  it('沒有工作、不在店裡時擋下；已經在上班又記一次不出訊息；開始上班可以撤銷', async () => {
    const x = await stage()
    await x.play([START])
    expect(turnChanges(x.s).map((l) => l.text).join()).toContain('開始上班（店員）')
    await x.play([START])
    expect(turnChanges(x.s).filter((l) => l.kind === 'rejected')).toEqual([])
    const y = await stage()
    await y.play([], [START])
    const line = turnChanges(y.s).find((l) => l.text.includes('開始上班'))!
    expect(line.undoable).toBe(true)
    expect(undoChange(y.s, line.eventId).ok).toBe(true)
    expect(duty(y.s)).toBeUndefined()
    await y.play([c('move', { to: 'old_compound' })])
    expect((await y.play([START])).rejected.join()).toContain('這裡沒有主角的工作')
  })
})
