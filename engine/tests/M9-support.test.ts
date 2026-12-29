// M9-support 的驗收測試（dev/work/M9-support.md；INV-102、INV-103）：半小時一段的工作、動詞、別的模組給的流水、技能的加成。
// 工作、流水、中斷、技能由替身模組給；body 用替身，economy、shop、organization 用真的。程式不認得「直播」，那兩個字只在替身裡。

import { describe, expect, it } from 'vitest'
import type { Command, CommandSource } from '../src/core/types'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { occupationModule } from '../src/modules/common/occupation'
import { organizationModule } from '../src/modules/common/organization'
import { shopModule } from '../src/modules/common/shop'
import { inventoryModule } from '../src/modules/common/inventory'
import { availableActions } from '../src/pipeline/actions'
import { availablePanels } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const PLACES = [
  { id: 'w_hall', name: '測試直播間', description: '直播間', links: [{ to: 'w_street', minutes: 5 }] },
  { id: 'w_street', name: '測試街口', description: '街口' },
]
const OCC = {
  occupations: [
    { id: 'o_flat', name: '測試店員', category: 'service', pay: { hourly: 60 }, shift: { hours: 6, stamina: 24 } },
    { id: 'o_host', name: '測試主持', category: 'gig', pay: { revenue: [100, 200], commission: 0.5 }, shift: { hours: 6, stamina: 30 } },
    { id: 'o_mix', name: '測試領班', category: 'gig', pay: { hourly: 20, revenue: 200, commission: 0.5, tips: 40 }, shift: { hours: 6, stamina: 30 } },
    { id: 'o_model', name: '測試模特兒', category: 'gig', bonus: 'pose', pay: { hourly: 100 }, shift: { hours: 6, stamina: 30 } },
    { id: 'o_waiter', name: '測試服務員', category: 'food', pay: { hourly: 100 } },
    { id: 'o_both', name: '測試領檯', category: 'food', bonus: 'pose', pay: { hourly: 100 } },
  ],
  categories: { service: { hours: 6, stamina: 24 }, food: { hours: 6, stamina: 24, bonus: 'service' } },
}
const FLAT = { key: 'flat', title: '店員', occupation: 'o_flat', workplace: 'w_hall' }
const HOST = { key: 'host', title: '主持', occupation: 'o_host', workplace: 'w_hall' }
const MIX = { key: 'mix', title: '領班', occupation: 'o_mix', workplace: 'w_hall' }
/** 有動詞的工作：直播模組以後就是這樣給 */
const LIVE = { key: 'live:a1', title: '直播（小夏）', occupation: 'o_host', workplace: 'w_hall', verb: '直播' }

const give = (contributes: Record<string, unknown>, id = 'x.jobs'): GameModule => any({ id, name: '替身', tier: 'common', contributes })
const terms = (v: unknown, id = 'x.terms') => give({ shiftTerms: () => v }, id)
const skills = (table: Record<string, unknown>): GameModule => any({ id: 'skills', name: '技能替身', tier: 'common', queries: { bonus: (_ctx: unknown, code: unknown) => table[String(code)] ?? 0 } })
const body = (stamina = 100): GameModule =>
  any({
    id: 'body', name: '身體替身', tier: 'common',
    initState: () => ({ stamina, stress: [] as number[] }),
    events: { stub_stamina: (st: any, e: any) => void (st.modules.body.stamina += e.payload.delta), stub_stress: (st: any, e: any) => void st.modules.body.stress.push(e.payload.delta) },
    commands: [
      { type: 'modify_stamina', tier: 2, description: '精力', sources: ['system'], params: { delta: '' }, resolve: (ctx: any, c: any) => void ctx.emit('stub_stamina', { delta: Number(c.params.delta) }) },
      { type: 'modify_stress', tier: 2, description: '壓力', sources: ['system'], params: { delta: '' }, resolve: (ctx: any, c: any) => void ctx.emit('stub_stress', { delta: Number(c.params.delta) }) },
    ],
    queries: { stamina: (ctx: any) => ({ value: ctx.state.modules.body.stamina, max: 100 }) },
  })

interface Opts {
  jobs?: unknown[]
  more?: GameModule[]
  seed?: number
  stamina?: number
  modules?: Record<string, unknown>
  start?: Record<string, unknown>
}
function stage(o: Opts = {}) {
  const intent: unknown[] = []
  const world = (w: World): World =>
    any({
      ...w,
      locations: { ...w.locations, ...Object.fromEntries(PLACES.map((p) => [p.id, p])) },
      modules: { ...w.modules, occupation: OCC, ...o.modules },
      start: { ...w.start, locationId: 'w_hall', time: 9 * 60, modules: { ...w.start?.modules, ...o.start } },
    })
  const { session: s, fake } = testSession(
    { intent: () => JSON.stringify({ commands: intent.splice(0) }), narration: '她把手上的事做完。', extraction: '{"narrativeLine":"上班","facts":[]}' },
    [economyModule as GameModule, body(o.stamina), give({ jobs: () => o.jobs ?? [HOST] }), ...(o.more ?? []), occupationModule as GameModule],
    { world, seed: o.seed ?? 7 },
  )
  return { s, fake, intent }
}
let n = 0
const send = (s: Session, type: string, params: Record<string, unknown>, source: CommandSource = 'system') => resolveCommands(s, [{ id: `t${n++}`, type, params, source, tier: 1 } as Command], { ambient: false })
const work = (s: Session, params: Record<string, unknown>, source?: CommandSource) => send(s, 'work_shift', params, source)
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type).map((e) => any(e.payload))
const shift = (s: Session) => evs(s, 'shift_worked').at(-1)
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const button = (s: Session) => availableActions(s).find((a) => a.id === 'occupation.work')
const rows = (s: Session, title: string) => any(availablePanels(s).find((p) => p.id === 'occupation.work')!.sections.find((x) => x.title === title)!).rows as { id: string; text: string }[]

describe('沒有新欄位時和以前一字不差（INV-102、INV-103）', () => {
  /** 改之前的程式跑出來的：分鐘、流水、收入、精力、中斷 */
  const BEFORE = [
    [360, 1333, 1011, 30, null],
    [60, 154, 128, 5, 'r'],
    [120, 310, 274, 10, 'r'],
    [300, 884, 718, 25, 'r'],
  ]
  const RISK = { id: 'r', chance: 0.25, text: '店裡停電了' }

  it('同一個種子：收入、擲骰、中斷、事件的內容', () => {
    const got = [1, 2, 3, 4].map((seed) => {
      const { s } = stage({ jobs: [MIX], seed, more: [give({ shiftRisks: () => [RISK] }, 'x.risk')] })
      work(s, { hours: 6 }, 'ui')
      return shift(s)
    })
    expect(got.map((p) => [p.minutes, p.revenue, p.pay, p.stamina, p.interrupted?.entry ?? null])).toEqual(BEFORE)
    expect(Object.keys(got[0]).sort()).toEqual(['job', 'occupation', 'title', 'workplace', 'minutes', 'pay', 'revenue', 'share', 'factor', 'stamina', 'day', 'period', ...(got[0].interrupted ? ['interrupted'] : [])].sort())
  })

  it('技能模組沒有加成時，議價、職場事件的擲骰與結果不變', () => {
    for (const seed of [1, 2, 3]) {
      const run = (more: GameModule[]) => {
        const { s } = stage({ seed, more })
        work(s, { hours: 3 }, 'ui')
        return s.state.events.map((e) => [e.type, e.payload])
      }
      expect(run([skills({})])).toEqual(run([]))
    }
  })
})

describe('動詞（JobView.verb）', () => {
  it('紀錄的寫法；整點寫小時，其他寫分鐘；payload 帶 verb；沒有動詞的照舊', () => {
    const { s } = stage({ jobs: [LIVE] })
    const r = work(s, { job: LIVE.key, minutes: 30 })
    expect(r.facts).toContain('在測試直播間直播了 30 分鐘（直播（小夏））')
    expect(shift(s)).toMatchObject({ job: 'live:a1', verb: '直播', minutes: 30 })
    expect(work(s, { job: LIVE.key, minutes: 120 }).facts).toContain('在測試直播間直播了 2 小時（直播（小夏））')
    expect(work(s, { job: LIVE.key, minutes: 90 }).facts).toContain('在測試直播間直播了 90 分鐘（直播（小夏））')
    const plain = stage()
    expect(work(plain.s, { hours: 2 }, 'ui').facts).toContain('在測試直播間上了 2 小時的班（主持）')
    expect(shift(plain.s)).not.toHaveProperty('verb')
  })

  it('「上班」按鈕不挑有動詞的：旁邊有別的工作就挑那一份，只有它時按鈕不出現；面板照列', () => {
    expect(any(button(stage({ jobs: [LIVE, FLAT] }).s)).command.params).toEqual({ job: 'flat' })
    const { s } = stage({ jobs: [LIVE] })
    expect(button(s)).toBeUndefined()
    expect(rows(s, LIVE.title).length).toBeGreaterThan(0)
  })

  it('沒指定哪一份時也不挑有動詞的；指定了照上', () => {
    const { s } = stage({ jobs: [LIVE] })
    expect(work(s, { hours: 1 }, 'ui').rejected).toEqual(['上班：這裡沒有主角的工作'])
    expect(shift(s)).toBeUndefined()
    expect(work(s, { job: LIVE.key, hours: 1 }, 'ui').rejected).toEqual([])
    const both = stage({ jobs: [LIVE, FLAT] })
    work(both.s, { hours: 1 }, 'ui')
    expect(shift(both.s).job).toBe('flat')
  })
})

describe('幾分鐘（minutes）：半小時一步', () => {
  it('30、90、360：時間、精力照比例，steps 一步一筆，加起來就是 pay', () => {
    for (const minutes of [30, 90, 360]) {
      const { s } = stage({ jobs: [MIX] })
      const t0 = s.state.time
      expect(work(s, { job: 'mix', minutes }).rejected).toEqual([])
      const p = shift(s)
      expect(s.state.time - t0).toBe(minutes)
      expect([p.minutes, p.steps.length]).toEqual([minutes, minutes / 30])
      expect(p.stamina).toBe(Math.round((30 * minutes) / 360))
      expect(Math.abs(sum(p.steps.map((x: any) => x.pay)) - p.pay)).toBeLessThanOrEqual(1)
      expect(Math.abs(sum(p.steps.map((x: any) => x.revenue)) - p.revenue)).toBeLessThanOrEqual(minutes / 30)
      // 每一步的流水是一小時的一半，上下五成
      for (const x of p.steps) {
        expect(x.revenue).toBeGreaterThanOrEqual(49)
        expect(x.revenue).toBeLessThanOrEqual(151)
      }
      expect(q(s, 'occupation.today', 'mix')).toBe(minutes)
    }
  })

  it('不是 30 的倍數、不是正數、不是數字：拒絕，時間不動', () => {
    for (const minutes of [45, 0, -30, 30.5, 'x', '30 分鐘', Number.NaN]) {
      const { s } = stage()
      const t0 = s.state.time
      expect(work(s, { job: 'host', minutes }).rejected, String(minutes)).toHaveLength(1)
      expect([s.state.time - t0, evs(s, 'shift_worked')]).toEqual([0, []])
    }
  })

  it('只收系統送的：介面、意圖解析送 minutes 時忽略（照 hours）；萃取照舊不能送（INV-64）；給 AI 的說明沒有 minutes', async () => {
    const { s, intent } = stage()
    work(s, { hours: 1, minutes: 30 }, 'ui')
    expect(shift(s)).toMatchObject({ minutes: 60 })
    expect(shift(s)).not.toHaveProperty('steps')
    intent.push({ type: 'work_shift', params: { hours: 2, minutes: 45 } })
    await runTurn(s, '再上兩個小時')
    expect(shift(s)).toMatchObject({ minutes: 120 })
    const before = evs(s, 'shift_worked').length
    work(s, { minutes: 30 }, 'extraction')
    expect(evs(s, 'shift_worked')).toHaveLength(before)
    expect(s.kernel.describe('intent')).not.toContain('minutes: 30')
  })

  it('剩餘時數：不到 30 分鐘才拒絕；剩 30 分鐘時要 90 也只做 30；照小時上班做完剩下的分鐘（ADR 0084）', () => {
    const { s } = stage()
    work(s, { job: 'host', minutes: 330 })
    expect(work(s, { job: 'host', minutes: 90 }).rejected).toEqual([])
    expect(shift(s)).toMatchObject({ minutes: 30, steps: [expect.anything()] })
    expect(work(s, { job: 'host', minutes: 30 }).rejected).toEqual(['上班：今天的班已經上完了'])
    const b = stage()
    work(b.s, { job: 'host', minutes: 330 })
    expect(work(b.s, { job: 'host', hours: 1 }, 'ui').rejected).toEqual([])
    expect(shift(b.s)).toMatchObject({ minutes: 30 })
  })

  it('精力不夠：照這一段要的算', () => {
    const { s } = stage({ stamina: 3 })
    expect(work(s, { job: 'host', minutes: 30 }).rejected).toEqual([])
    expect(work(s, { job: 'host', minutes: 30 }).rejected[0]).toContain('精力不夠')
  })

  it('中斷：每一步擲一次，第一個中的就停，那一步算做完；幾小時寫得出半小時', () => {
    const risk = give({ shiftRisks: () => [{ id: 'stop', chance: 1, text: '有人敲門', hook: '門外有人' }] }, 'x.risk')
    // 每小時一定中＝每半小時五成：換種子找一場第二步才中的
    const runs = Array.from({ length: 40 }, (_, i) => {
      const { s } = stage({ jobs: [LIVE], more: [risk], seed: i + 1 })
      return { s, r: work(s, { job: LIVE.key, minutes: 180 }) }
    })
    const lengths = runs.map((x) => shift(x.s).steps.length as number)
    expect(new Set(lengths).size, '每小時一定中的，也可能第一個半小時沒中').toBeGreaterThan(1)
    const { s, r } = runs.find((x) => shift(x.s).steps.length === 2)!
    expect(shift(s)).toMatchObject({ minutes: 60, interrupted: { module: 'x.risk', entry: 'stop' } })
    expect(evs(s, 'shift_interrupted')).toEqual([expect.objectContaining({ entry: 'stop', hour: 1 })])
    expect(r.hooks.map((h) => h.ai)).toEqual(['門外有人'])
    expect(sum(shift(s).steps.map((x: any) => x.pay))).toBeCloseTo(shift(s).pay, -1)
  })

  it('兩種寫法的平均收入與中斷率相近（各 2,000 次，差 5% 以內）', () => {
    const RUNS = 2000
    const tally = (params: Record<string, unknown>) => {
      let pay = 0
      let hits = 0
      const { s } = stage({ jobs: [MIX], more: [give({ shiftRisks: () => [{ id: 'r', chance: 0.1, text: '停電' }] }, 'x.risk')] })
      const base = structuredClone(s.state)
      for (let i = 0; i < RUNS; i++) {
        Object.assign(s.state, structuredClone(base), { seed: i + 1 })
        work(s, { job: 'mix', ...params })
        pay += shift(s).pay
        if (shift(s).interrupted) hits++
      }
      return { pay: pay / RUNS, hits: hits / RUNS }
    }
    const [a, b] = [tally({ hours: 6 }), tally({ minutes: 360 })]
    expect(Math.abs(b.pay / a.pay - 1)).toBeLessThan(0.05)
    expect(Math.abs(b.hits - a.hits)).toBeLessThan(0.05)
  }, 60_000)

  it('每月發薪的：底薪那一份照實際分鐘進待發，分成當場給', () => {
    const { s } = stage({ jobs: [{ ...MIX, pay: { when: 'month' } }], more: [terms({ share: 0.5 })] })
    work(s, { job: 'mix', minutes: 90 })
    expect(shift(s).owed).toBe(30)
    expect(q(s, 'economy.wage', 'mix')).toMatchObject({ owed: 30 })
  })
})

describe('別的模組給的流水（ShiftTerms.revenue）', () => {
  const rate = (v: unknown, more: GameModule[] = []) => q(stage({ more: [terms({ revenue: v }), ...more] }).s, 'occupation.rates', 'host').revenue

  it('蓋過職業的範圍；0 也算；負數、NaN、文字當沒給；幾個都給時取第一個；面板寫同一個數字', () => {
    const own = q(stage().s, 'occupation.rates', 'host').revenue
    expect(own).toBeGreaterThanOrEqual(100)
    expect(rate(37)).toBe(37)
    expect(rate(0)).toBe(0)
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, '37', null]) expect(rate(bad), String(bad)).toBe(own)
    expect(rate(37, [terms({ revenue: 99 }, 'x.terms2')])).toBe(37)
    expect(rate(Number.NaN, [terms({ revenue: 99 }, 'x.terms2')])).toBe(99)
    expect(rows(stage({ more: [terms({ revenue: 88 })] }).s, '主持').find((r) => r.id === 'share')!.text).toContain('88')
  })

  it('和分成、倍率一起算；沒有流水的工作也能有', () => {
    const { s } = stage({ jobs: [FLAT], more: [terms({ revenue: 100, share: 0.4, why: '平台' }), terms({ factor: 0.5, why: '被冷處理' }, 'x.cold')] })
    work(s, { job: 'flat', minutes: 60 })
    const p = shift(s)
    expect(p).toMatchObject({ share: 0.4, factor: 0.5 })
    expect(p.pay).toBeCloseTo((60 + p.revenue * 0.4) * 0.5, -0.5)
    expect(p.revenue).toBeGreaterThan(0)
  })
})

describe('技能的加成（ADR 0053）', () => {
  const paid = (occupation: string, table: Record<string, unknown> | null) => {
    const { s } = stage({ jobs: [{ key: 'j', title: '工作', occupation, workplace: 'w_hall' }], ...(table ? { more: [skills(table)] } : {}) })
    work(s, { hours: 2 }, 'ui')
    return { pay: shift(s).pay as number, s }
  }

  it('職業寫了代號：收入多這麼多，面板寫「技能」；類別也能寫，職業的優先', () => {
    expect(paid('o_model', { pose: 0.3 }).pay).toBe(260)
    expect(rows(paid('o_model', { pose: 0.3 }).s, '工作').find((r) => r.id === 'factor')!.text).toBe('×1.3（技能）')
    expect(paid('o_waiter', { service: 0.1, pose: 0.3 }).pay).toBe(220)
    expect(paid('o_both', { service: 0.1, pose: 0.3 }).pay).toBe(260)
  })

  it('沒寫代號、沒有技能模組、代號不認得、加成不是 0–1 的數字：不變，面板不寫', () => {
    expect(paid('o_model', null).pay).toBe(200)
    expect(paid('o_flat', { pose: 0.3, service: 0.3 }).pay).toBe(120)
    for (const bad of [-0.5, 2, Number.NaN, '0.3', null]) {
      const r = paid('o_model', { pose: bad })
      expect(r.pay, String(bad)).toBe(200)
      expect(rows(r.s, '工作').some((x) => x.id === 'factor')).toBe(false)
    }
  })

  const SHOP = { shops: { sh: { name: '測試攤位', location: 'w_hall', goods: [{ name: '帽子', price: 100, kind: '其他' }] } } }
  const haggles = (table: Record<string, unknown>, chance = 0.1) => {
    let won = 0
    for (let seed = 1; seed <= 60; seed++) {
      const { s } = stage({ seed, more: [inventoryModule as GameModule, shopModule as GameModule, skills(table)], modules: { shop: { ...SHOP, haggle: { chance, cooldownHours: 1 } } } })
      send(s, 'haggle', { shop: 'sh' }, 'intent')
      expect(evs(s, 'price_haggled')).toHaveLength(1)
      if (evs(s, 'price_haggled')[0].success) won++
    }
    return won
  }

  it('議價：成功率加上加成（同一批種子，成功的只多不少）；最多是一定成功', () => {
    const [plain, better] = [haggles({}), haggles({ haggle: 0.3 })]
    expect(better).toBeGreaterThan(plain)
    expect(plain).toBeLessThan(60)
    expect(haggles({ haggle: 0.3 }, 0.9)).toBe(60)
    for (const bad of [-1, 5, 'x']) expect(haggles({ haggle: bad })).toBe(plain)
  })

  /** 合約的替身：簽了就是那間公司的人 */
  const signer: GameModule = any({
    id: 'contract', name: '合約替身', tier: 'common',
    events: { contract_signed: () => {} },
    commands: [{ type: 'stub_sign', tier: 2, description: '簽約', sources: ['system'], params: {}, resolve: (ctx: any) => void ctx.emit('contract_signed', { contract: { id: 'ct', kind: 'employment', title: '約', party: 'og', position: 'p1', positionTitle: '店員', status: 'active', clauses: [], owed: 0, breaches: [] }, offer: 'of', replaces: [] }) }],
  })

  it('職場事件：壓力乘「1 − 沉穩」，四捨五入', () => {
    const org = {
      orgs: [{ id: 'og', name: '測試公司', type: 'company', location: 'w_hall', scale: 5, culture: { exploitation: 50, transparency: 50, protection: 0, cohesion: 50 }, presentedVibe: '普通', description: '一間公司', positions: [{ id: 'p1', title: '店員', occupation: 'o_flat' }] }],
      events: [{ id: 'yell', kind: 'incident', chance: 1, text: '客人鬧事' }],
      incident: { light: 7, medium: 7, heavy: 7 },
    }
    const stress = (table: Record<string, unknown>) => {
      const { s } = stage({ jobs: [], more: [signer, organizationModule as GameModule, skills(table)], modules: { organization: org } })
      expect(send(s, 'stub_sign', {}).rejected).toEqual([])
      for (let i = 0; i < 6 && !evs(s, 'shift_interrupted').length; i++) work(s, { hours: 1 }, 'ui')
      expect(evs(s, 'shift_interrupted')).toHaveLength(1)
      return any(s.state.modules.body).stress as number[]
    }
    expect(stress({})).toEqual([7])
    expect(stress({ poise: 0.3 })).toEqual([5])
    expect(stress({ poise: 1 }).filter(Boolean)).toEqual([])
    expect(stress({ poise: 3 })).toEqual([7])
  })
})

it('存讀檔、重播一致', () => {
  const { s } = stage({ jobs: [LIVE, MIX], more: [terms({ revenue: 120 }), skills({ pose: 0.2 })] })
  work(s, { job: LIVE.key, minutes: 90 })
  work(s, { job: 'mix', hours: 1 }, 'ui')
  eachBranchReplays(s)
  expect(q(saveAndLoad(s), 'occupation.month', LIVE.key)).toEqual(q(s, 'occupation.month', LIVE.key))
})
