// M5-occupation 的驗收測試（dev/work/M5-occupation.md；08 章 §2；01 章 §3 批次動作；ADR 0042 §3、§4；INV-64、INV-67）。
// 測試自己帶資料（w_ 開頭的地點、world.modules.occupation）；主角的工作、中斷、分成由替身模組用貢獻點給（jobs、shiftRisks、shiftTerms）。
// body 用替身（id 'body'：modify_stamina、body.stamina），economy 用真的（earn）。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { availableActions, runAction } from '../src/pipeline/actions'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { occupationModule } from '../src/modules/common/occupation'
import { hoursModule } from '../src/modules/common/hours'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const at = (h: number, m = 0) => h * 60 + m

/**
 *   w_shop（便利店）── 5 ── w_street ── 5 ── w_hall（直播間）
 *     └ w_backroom（便利店的後間，在店裡面）
 */
const PLACES = [
  { id: 'w_shop', name: '測試便利店', description: '一間小店', links: [{ to: 'w_street', minutes: 5 }] },
  { id: 'w_backroom', name: '測試便利店的後間', description: '倉庫', parentId: 'w_shop', links: [{ to: 'w_shop', minutes: 1 }] },
  { id: 'w_street', name: '測試街口', description: '街口' },
  { id: 'w_hall', name: '測試直播間', description: '直播間', links: [{ to: 'w_street', minutes: 5 }] },
]

const OCC = {
  occupations: [
    { id: 'o_clerk', name: '測試店員', category: 'service', pay: { hourly: 20 }, shift: { hours: 4, stamina: 20 }, description: '收銀、補貨' },
    { id: 'o_host', name: '測試主持', category: 'gig', pay: { revenue: [100, 200], commission: 0.5 }, shift: { hours: 3, stamina: 30 }, description: '對著鏡頭聊天' },
    { id: 'o_range', name: '測試工讀', category: 'service', pay: { hourly: [10, 30] }, description: '雜事' },
    { id: 'o_odd', name: '測試怪工作', category: 'mystery', pay: { hourly: 1 }, description: '沒有類別預設' },
  ],
  categories: { service: { hours: 6, stamina: 24 } },
}

const CLERK = { key: 'j_shop', title: '店員', occupation: 'o_clerk', workplace: 'w_shop', org: 'org_shop', orgName: '測試便利店集團' }
const HOST = { key: 'j_hall', title: '主持', occupation: 'o_host', workplace: 'w_hall', contract: 'ct_1' }

/** 主角的工作（與可選的中斷、條件）由這個替身給 */
const jobsMod = (jobs: unknown[], extra: Record<string, unknown> = {}): GameModule =>
  any({ id: 'x.jobs', name: '工作替身', tier: 'common', contributes: { jobs: () => jobs, ...extra } })

/** 另一個給條件的替身（倍率要相乘） */
const coldMod = (factor: number): GameModule =>
  any({ id: 'x.cold', name: '冷處理替身', tier: 'common', contributes: { shiftTerms: () => ({ factor, why: '被冷處理' }) } })

/** body 的替身：精力與 modify_stamina */
const bodyStub = (stamina: number): GameModule =>
  any({
    id: 'body',
    name: '身體替身',
    tier: 'common',
    initState: () => ({ stamina, log: [] as unknown[] }),
    events: {
      stub_stamina: (st: any, e: any) => {
        st.modules.body.stamina += e.payload.delta
        st.modules.body.log.push(e.payload)
      },
    },
    commands: [
      {
        type: 'modify_stamina',
        tier: 2,
        description: '精力變化',
        sources: ['intent', 'extraction', 'system', 'director'],
        params: { delta: '變化量', reason: '原因' },
        resolve: (ctx: any, cmd: any) => void ctx.emit('stub_stamina', { delta: Number(cmd.params.delta), reason: cmd.params.reason }),
      },
    ],
    queries: { stamina: (ctx: any) => ({ value: ctx.state.modules.body.stamina, max: 100 }) },
  })

function stage(o: { jobs?: unknown[]; extra?: Record<string, unknown>; more?: GameModule[]; start?: string; time?: number; stamina?: number; seed?: number } = {}) {
  const next: { intent: unknown[]; extraction: Record<string, unknown> } = { intent: [], extraction: {} }
  const world = (w: World): World =>
    any({
      ...w,
      locations: { ...w.locations, ...Object.fromEntries(PLACES.map((p) => [p.id, p])) },
      modules: { ...(w.modules ?? {}), occupation: OCC },
      start: { ...w.start, locationId: o.start ?? 'w_shop', time: o.time ?? at(9) },
    })
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她把手上的事做完。',
      extraction: () => {
        const out = JSON.stringify({ narrativeLine: '上班', facts: [], commands: [], ...next.extraction })
        next.extraction = {}
        return out
      },
    },
    [economyModule, bodyStub(o.stamina ?? 100), jobsMod(o.jobs ?? [CLERK, HOST], o.extra), ...(o.more ?? []), occupationModule as GameModule],
    { world, ...(o.seed !== undefined ? { seed: o.seed } : {}) },
  )
  const play = (intent: unknown[] = [], extraction: Record<string, unknown> = {}, input = '繼續') => {
    next.intent = [...intent]
    next.extraction = extraction
    return runTurn(s, input)
  }
  const count = (task: string) => fake.calls.filter((c) => c.task === task).length
  return { s, play, count }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const money = (s: Session) => any(s.state.modules.economy).accounts.reduce((a: number, x: any) => a + x.balance, 0)
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const work = (s: Session) => availableActions(s).find((a) => a.id === 'occupation.work')
const staminaLog = (s: Session) => any(s.state.modules.body).log as { delta: number }[]
const waitUi = (s: Session, minutes: number) => resolveCommands(s, [any({ id: `ui.wait.${s.state.nextSeq}`, type: 'wait', params: { minutes }, source: 'ui', tier: 1 })], { ambient: false })

describe('主角的工作：收集 jobs', () => {
  it('替身給的工作；形狀不對、職業或地點不認得的略過', () => {
    const { s } = stage({ jobs: [CLERK, HOST, { key: 'bad1', title: '壞的', occupation: 'nope', workplace: 'w_shop' }, { key: 'bad2', title: '壞的', occupation: 'o_clerk', workplace: 'nowhere' }, { key: 'bad3' }] })
    expect(q(s, 'occupation.jobs').map((j: any) => j.key)).toEqual(['j_shop', 'j_hall'])
  })

  it('一班的長度：職業的 shift → 類別的預設 → 8 小時 30 精力', () => {
    const { s } = stage({ jobs: [CLERK, { key: 'r1', title: '工讀', occupation: 'o_range', workplace: 'w_shop' }, { key: 'odd', title: '怪', occupation: 'o_odd', workplace: 'w_hall' }] })
    expect(q(s, 'occupation.shift', 'j_shop')).toEqual({ hours: 4, stamina: 20 })
    expect(q(s, 'occupation.shift', 'r1')).toEqual({ hours: 6, stamina: 24 })
    expect(q(s, 'occupation.shift', 'odd')).toEqual({ hours: 8, stamina: 30 })
  })
})

describe('「上班」按鈕：安靜的一輪（決定 D3；INV-64）', () => {
  it('只在工作地點（含裡面）出現；quiet；params 帶這份工作', () => {
    const { s } = stage()
    const a = any(work(s))
    expect(a).toBeDefined()
    expect(a.quiet).toBe(true)
    expect(a.command).toEqual({ type: 'work_shift', params: { job: 'j_shop' } })
    s.state.locationId = 'w_backroom'
    expect(work(s)).toBeDefined()
    s.state.locationId = 'w_street'
    expect(work(s)).toBeUndefined()
  })

  it('按下去：不呼叫正文與萃取；時間前進一班；收入照時薪；精力照比例；shift_worked', async () => {
    const { s, count } = stage()
    const t0 = s.state.time
    const m0 = money(s)
    const r = await runAction(s, 'occupation.work')
    expect(count('narration')).toBe(0)
    expect(count('extraction')).toBe(0)
    expect(r.quiet).toBe(true)
    expect(s.state.time).toBe(t0 + 240)
    expect(money(s)).toBe(m0 + 80)
    expect(staminaLog(s).map((x) => x.delta)).toEqual([-20])
    const w = evs(s, 'shift_worked')
    expect(w.length).toBe(1)
    expect(w[0]!.payload).toMatchObject({ job: 'j_shop', org: 'org_shop', occupation: 'o_clerk', title: '店員', workplace: 'w_shop', minutes: 240, pay: 80 })
    expect(r.body).toContain('上了 4 小時的班')
    expect(q(s, 'occupation.today', 'j_shop')).toBe(240)
    expect(q(s, 'occupation.month', 'j_shop')).toEqual({ minutes: 240, pay: 80 })
    eachBranchReplays(s)
  })

  it('今天上完之後灰掉「今天的班已經上完了」，打字也被拒絕；隔天又可以', async () => {
    const { s, play } = stage()
    await runAction(s, 'occupation.work')
    expect(work(s)?.disabled).toBe('今天的班已經上完了')
    const r = await play([{ type: 'work_shift', params: {} }], {}, '再上一班')
    expect(r.rejected.join('\n')).toContain('今天的班已經上完了')
    waitUi(s, at(20))
    expect(work(s)?.disabled).toBeUndefined()
  })

  it('時數：只上兩小時；今天剩下的還能再上', async () => {
    const { s, play } = stage()
    const r = await play([{ type: 'work_shift', params: { hours: 2 } }], {}, '我去上兩小時的班')
    expect(r.rejected).toEqual([])
    expect(evs(s, 'shift_worked')[0]!.payload.minutes).toBe(120)
    expect(work(s)?.disabled).toBeUndefined()
    expect(work(s)?.hint ?? '').toContain('還能上 2 小時')
  })
})

describe('上不了班的理由', () => {
  it('不在工作地點：「這裡沒有主角的工作」；指定的工作不在這裡：「主持的工作在測試直播間」', async () => {
    const { s, play } = stage({ start: 'w_street' })
    expect((await play([{ type: 'work_shift', params: {} }])).rejected.join('\n')).toContain('這裡沒有主角的工作')
    s.state.locationId = 'w_shop'
    expect((await play([{ type: 'work_shift', params: { job: '主持' } }])).rejected.join('\n')).toContain('主持的工作在測試直播間')
  })

  it('用組織名稱也找得到工作', async () => {
    const { s, play } = stage()
    const r = await play([{ type: 'work_shift', params: { job: '測試便利店集團' } }])
    expect(r.rejected).toEqual([])
    expect(evs(s, 'shift_worked').length).toBe(1)
  })

  it('沒有工作：「主角現在沒有工作」', async () => {
    const { play } = stage({ jobs: [] })
    expect((await play([{ type: 'work_shift', params: {} }])).rejected.join('\n')).toContain('主角現在沒有工作')
  })

  it('精力不夠：按鈕灰掉、打字被拒絕', async () => {
    const { s, play } = stage({ stamina: 10 })
    expect(work(s)?.disabled ?? '').toContain('精力不夠')
    expect((await play([{ type: 'work_shift', params: {} }])).rejected.join('\n')).toContain('精力不夠')
  })

  it('萃取不能記上班（判定的指令）', async () => {
    const { s, play } = stage()
    await play([], { commands: [{ type: 'work_shift', params: {} }] }, '她去上了一班')
    expect(evs(s, 'shift_worked').length).toBe(0)
  })
})

describe('中斷交棒（01 章 §3；決定 D4）', () => {
  const spill = {
    shiftRisks: (_ctx: unknown, job: any) => (job.key === 'j_shop' ? [{ id: 'spill', chance: 1, text: '有客人打翻了整排飲料', hook: '店長叫主角先去收拾' }] : []),
  }

  it('機率 1 的候選：做完第一小時就停；shift_interrupted；寫正文（鉤子）', async () => {
    const { s, count } = stage({ extra: spill })
    const t0 = s.state.time
    const r = await runAction(s, 'occupation.work')
    expect(s.state.time).toBe(t0 + 60)
    expect(evs(s, 'shift_worked')[0]!.payload).toMatchObject({ minutes: 60, pay: 20, interrupted: { module: 'x.jobs', entry: 'spill' } })
    const i = evs(s, 'shift_interrupted')
    expect(i.length).toBe(1)
    expect(i[0]!.payload).toMatchObject({ job: 'j_shop', module: 'x.jobs', entry: 'spill', text: '有客人打翻了整排飲料', hour: 1 })
    expect(count('narration')).toBe(1)
    expect(r.quiet).toBeFalsy()
    expect(JSON.stringify(r.brief)).toContain('店長叫主角先去收拾')
    // 今天還剩三小時（中斷後的班次＝再按一次）
    expect(work(s)?.disabled).toBeUndefined()
    expect(work(s)?.hint ?? '').toContain('還能上 3 小時')
  })

  it('機率 0 的候選不會中斷', async () => {
    const { s } = stage({ extra: { shiftRisks: () => [{ id: 'never', chance: 0, text: '不會發生' }] } })
    await runAction(s, 'occupation.work')
    expect(evs(s, 'shift_interrupted').length).toBe(0)
    expect(evs(s, 'shift_worked')[0]!.payload.minutes).toBe(240)
  })
})

describe('收入：流水 × 分成 ＋ 時薪，乘倍率', () => {
  it('shiftTerms 的 share 優先於 commission；factor 相乘', async () => {
    const extra = { shiftTerms: (_ctx: unknown, job: any) => (job.contract === 'ct_1' ? { share: 0.2, why: '合約第 3.1 條' } : null) }
    const { s } = stage({ start: 'w_hall', extra, more: [coldMod(0.5)] })
    const rates = q(s, 'occupation.rates', 'j_hall')
    expect(rates.revenue).toBeGreaterThanOrEqual(100)
    expect(rates.revenue).toBeLessThanOrEqual(200)
    expect(rates.commission).toBe(0.5)
    await runAction(s, 'occupation.work')
    const p = evs(s, 'shift_worked')[0]!.payload as any
    expect(p.share).toBe(0.2)
    expect(p.factor).toBe(0.5)
    expect(p.revenue).toBeGreaterThanOrEqual(Math.floor(rates.revenue * 3 * 0.5) - 2)
    expect(p.revenue).toBeLessThanOrEqual(Math.ceil(rates.revenue * 3 * 1.5) + 2)
    expect(Math.abs(p.pay - p.revenue * 0.2 * 0.5)).toBeLessThanOrEqual(1)
  })

  it('沒有 shiftTerms：用職業的 commission', async () => {
    const { s } = stage({ start: 'w_hall' })
    await runAction(s, 'occupation.work')
    const p = evs(s, 'shift_worked')[0]!.payload as any
    expect(p.share).toBe(0.5)
    expect(p.factor).toBe(1)
  })
})

describe('工資的落點：同一個存檔固定、不同的工作不同（INV-67）', () => {
  const ranged = ['r1', 'r2', 'r3', 'r4', 'r5'].map((key) => ({ key, title: '工讀', occupation: 'o_range', workplace: 'w_shop' }))

  it('範圍內的整數；五份工作不會都一樣；讀檔不變；換種子會變', () => {
    const { s } = stage({ jobs: ranged })
    const hourly = ranged.map((j) => q(s, 'occupation.rates', j.key).hourly as number)
    for (const h of hourly) {
      expect(Number.isInteger(h)).toBe(true)
      expect(h).toBeGreaterThanOrEqual(10)
      expect(h).toBeLessThanOrEqual(30)
    }
    expect(new Set(hourly).size).toBeGreaterThan(1)
    const loaded = saveAndLoad(s)
    expect(ranged.map((j) => q(loaded, 'occupation.rates', j.key).hourly)).toEqual(hourly)
    const other = stage({ jobs: ranged, seed: 777 }).s
    expect(ranged.map((j) => q(other, 'occupation.rates', j.key).hourly)).not.toEqual(hourly)
  })
})

describe('AI-56：店還沒開就不能上班', () => {
  /** 便利店晚上、深夜才開 */
  const nightOnly = any({ ...hoursModule, checkData: () => [] }) as GameModule
  const shop = (o: { time: number; from?: number; open?: string[] }) => {
    const x = stage({ time: o.time, more: [nightOnly] })
    x.s.world.modules!.hours = { places: { w_shop: { open: o.open ?? ['evening', 'night'] } } }
    // 故事裡說好幾點開始（record_job 記的班）
    if (o.from !== undefined) any(x.s.state.modules.occupation).schedule = { j_shop: { from: o.from } }
    return x
  }
  const work = (s: Session, source = 'ui') => resolveCommands(s, [any({ id: `w${source}${s.state.nextSeq}`, type: 'work_shift', params: { job: 'j_shop', hours: 1 }, source, tier: 1 })], { ambient: false })

  it('還沒開門、今天稍後會開：先等到開門再開始算，事實寫出來；開著就直接上', () => {
    for (const source of ['ui', 'intent']) {
      const { s } = shop({ time: at(14, 52) })
      const res = work(s, source)
      expect(res.rejected).toEqual([])
      const opened = /等到 (\d\d):(\d\d) 開門/.exec(res.facts.join())!
      expect(s.state.time).toBe(at(Number(opened[1]), Number(opened[2])) + 60)
      expect(s.state.time).toBeGreaterThan(at(16))
      eachBranchReplays(s)
    }
    expect(availableActions(shop({ time: at(14, 52) }).s).find((a) => a.id === 'occupation.work')!.hint).toMatch(/\d\d:00 開門，先等到那時；/)
    const b = shop({ time: at(20) })
    expect(work(b.s).facts.join()).not.toContain('開門')
    expect(b.s.state.time).toBe(at(21))
  })

  it('今天不會再開：拒絕，時間與錢不動；系統排的與寫了幾點開始的班不看營業時段', () => {
    const { s } = shop({ time: at(23), open: ['day'] })
    const [t, m] = [s.state.time, money(s)]
    expect(work(s).rejected.join()).toContain('測試便利店現在沒開')
    expect([s.state.time, money(s)]).toEqual([t, m])
    expect(work(s, 'system').rejected).toEqual([])
    const c = shop({ time: at(14), from: at(21) })
    expect(work(c.s).rejected).toEqual([])
    expect(c.s.state.time).toBe(at(15))
  })
})

describe('AI-61：頂班、代班也是上班', () => {
  it('意圖解析的說明寫明', async () => {
    const { play } = stage()
    const r = await play()
    expect(JSON.stringify(r.prompts.intent)).toContain('頂班、代班、加班、替人上播這類照安排做的工作也算上班：送 work_shift')
  })
})
