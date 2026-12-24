// M9-livestream 的驗收測試（dev/work/M9-livestream.md；10 章 §5；ADR 0051；INV-95、INV-100、INV-101）。
// 平台、帳號、直播資料是測試自己的（名稱是編的）。平台、上班、帳務用真的模組；身體、住處、物品、組織、衣櫃、技能、相簿、別人的帳號用替身，
// 替身的資料放在 `is`，測試直接改。金額都和公式比，不和某一次擲骰的結果比；同一個種子比倍率的，照工單 §3 的擲骰順序。
//

import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AiRefusal } from '../src/ai/errors'
import type { SideLine } from '../src/core/types'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { feedModule } from '../src/modules/common/feed'
import { livestreamModule } from '../src/modules/common/livestream'
import { occupationModule } from '../src/modules/common/occupation'
import { photosModule } from '../src/modules/common/photos'
import { platformModule } from '../src/modules/common/platform'
import { runInstant } from '../src/pipeline/changes'
import { appView, sceneView } from '../src/pipeline/device'
import { runQuiet, runStaged } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { rerunSide } from '../src/pipeline/side'
import { regenerateTurn, rejudgeTurn, rewindTurn, runTurn, switchVersion, turnVersions, type TurnResult } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const PLACES = [
  { id: 't_home', name: '測試住處', description: '住處', links: [{ to: 't_street', minutes: 5 }] },
  { id: 't_bedroom', name: '測試臥室', description: '臥室', parentId: 't_home' },
  { id: 't_home2', name: '測試新家', description: '新家', links: [{ to: 't_street', minutes: 5 }] },
  { id: 't_street', name: '測試街口', description: '街口' },
  { id: 't_studio', name: '測試工作室', description: '工作室', links: [{ to: 't_street', minutes: 5 }] },
  { id: 't_booth', name: '測試直播間', description: '直播間', parentId: 't_studio' },
]
const PLATFORMS = [
  { id: 'glow', name: '微光', description: '年輕人看的直播平台。', post: true, live: true, warn: 3, ban: 4, tip: 1, grow: 1, cut: 0.5, hot: [[19, 24]] },
  { id: 'open', name: '自由站', description: '什麼都能播。', live: true, tip: 1.8, cut: 0.2 },
  { id: 'bay', name: '港灣', description: '老觀眾很多的平台。', live: true, warn: 3, ban: 4, tip: 1, cut: 0.5, paid: { name: '港灣船票', unit: '船員', joined: '上了船', every: 'month', price: 60, perRoot: 0.05, minFans: 100, needs: 'live' } },
  { id: 'mute', name: '圖牆', description: '只能貼圖。', post: true },
]
const NAMES = Array.from({ length: 60 }, (_, i) => `觀眾${String(i + 1).padStart(2, '0')}`)
const FILLER = Array.from({ length: 40 }, (_, i) => `通用留言${i + 1}`)
const GIFTS = [1, 5, 10, 30, 52, 99, 188, 520].map((price) => ({ name: `禮物${price}`, price }))
const LIVE = {
  occupation: 'o_stream',
  kinds: [{ id: 'talk', label: '聊天' }, { id: 'sing', label: '唱歌' }],
  gifts: GIFTS, names: NAMES, filler: FILLER,
  lines: { good: ['{who}送了好幾次，這一段很熱鬧。'], normal: ['聊了一會兒。'], low: ['沒什麼人。'] },
  events: [] as object[],
  rigs: [{ match: ['直播主機'], label: '高階主機', boost: 1.35 }, { match: ['直播電腦'], label: '入門電腦', boost: 1.2 }],
  studios: [{ location: 't_studio', org: 'o1', label: '工作室的設備', boost: 1.35, light: 90 }],
}
const OCC = {
  occupations: [
    { id: 'o_stream', name: '直播主', category: 'gig', pay: { revenue: 40, commission: 0.5 }, shift: { hours: 6, stamina: 30 } },
    { id: 'o_studio', name: '工作室主播', category: 'gig', pay: { revenue: 40, commission: 0.2 }, shift: { hours: 6, stamina: 30 } },
  ],
  categories: {},
}
const STUDIO_JOB = { key: 'org:o1', title: '主播', occupation: 'o_studio', workplace: 't_studio', org: 'o1' }
const A = { id: 'g', platform: 'glow', name: '小夏還沒睡', fans: 40_000 }
const OPEN = { id: 'f', platform: 'open', name: '小夏不睡', fans: 40_000 }
const cmd = (type: string, params: object = {}) => ({ type, params: any(params) })

const REFUSAL = new AiRefusal({ stop_reason: 'refusal', category: 'x', explanation: 'I can’t help with that.' })
/** 假的聊天室：照要求的則數寫；暱稱是「這次來的觀眾」以外的也收 */
const asked = (user: string) => Number(/剛好 (\d+) 則/.exec(user)?.[1] ?? 0)
const chatter = (user: string, n = asked(user), from = 1) => Array.from({ length: n }, (_, i) => JSON.stringify({ n: from + i, who: `網友${from + i}`, text: `第${from + i}句` })).join('\n')

type Opt = {
  accounts?: object[]; data?: object; seed?: number; time?: number; at?: string; stamina?: number; crowd?: (user: string) => string
  others?: object[]; bare?: boolean; money?: number; drop?: boolean; bank?: boolean
}
function stage(o: Opt = {}) {
  /** 替身的資料：住處、物品與容器、在職、技能、鏡頭、衣櫃 */
  const is = {
    homes: ['t_home'], items: [] as any[], containers: [] as any[], member: true, skill: 0,
    camera: { score: 50, level: 1 }, light: undefined as unknown, outfits: [] as unknown[], seen: [] as string[], others: (o.others ?? []) as any[],
  }
  const next = { intent: [] as unknown[], body: '她對著鏡頭聊了一會兒。', crowd: undefined as undefined | ((user: string) => string) }
  const stub = (id: string, m: object): GameModule[] => (o.bare ? [] : [any({ id, name: `${id}替身`, tier: 'common', ...m })])
  const modules: GameModule[] = [
    ...stub('body', {
      initState: () => ({ stamina: o.stamina ?? 100 }),
      events: { x_stamina: (st: any, e: any) => void (st.modules.body.stamina += e.payload.delta) },
      commands: [{ type: 'modify_stamina', tier: 2, description: 'x', sources: ['system'], params: { delta: '' }, resolve: (ctx: any, c: any) => void ctx.emit('x_stamina', { delta: c.params.delta }) }],
      queries: { stamina: (ctx: any) => ({ value: ctx.state.modules.body.stamina, max: 100 }) },
    }),
    ...stub('housing', { queries: { homes: () => [...is.homes] } }),
    ...stub('inventory', {
      queries: {
        items: () => structuredClone(is.items), containers: () => structuredClone(is.containers),
        accessible(ctx: any, id: unknown) { const at = is.containers.find((c) => c.id === is.items.find((i) => i.id === id)?.container); return !!at && (!at.location || ctx.query('core.space.within', ctx.state.locationId, at.location)) },
      },
    }),
    ...stub('organization', { queries: { memberOf: (_: unknown, ref: unknown) => (is.member && ref === 'o1' ? { org: 'o1', title: '主播' } : null) }, contributes: { jobs: () => (is.member ? [STUDIO_JOB] : []) } }),
    ...stub('wardrobe', {
      queries: { seen: () => [...is.seen], presets: () => [{ id: 'w1', name: '白襯衫' }] }, events: { x_worn: () => {} },
      commands: [{ type: 'equip_outfit', tier: 1, description: 'x', sources: ['ui', 'system'], params: { preset: '' }, resolve: (ctx: any, c: any) => { is.outfits.push(c.params.preset); ctx.emit('x_worn', { preset: c.params.preset }) } }],
    }),
    ...stub('skills', { queries: { bonus: (_: unknown, code: unknown) => (code === 'stream' ? is.skill : 0) } }),
    ...stub('photos', { queries: { camera: (_: unknown, x: any) => { is.light = x?.light; return { ...is.camera, camera: 3, light: '' } }, lookKey: () => 'k', factor: () => 1, scenes: () => [], list: () => [], get: () => undefined } }),
    ...stub('feed', { queries: { others: () => structuredClone(is.others) } }),
  ]
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: () => next.body,
      extraction: '{"narrativeLine":"播了一段","facts":[]}',
      crowd: (req: any) => (next.crowd ?? o.crowd ?? chatter)(req.user),
    },
    [economyModule as GameModule, ...modules, occupationModule as GameModule, platformModule as GameModule, ...(o.drop ? [] : [livestreamModule as GameModule])],
    {
      seed: o.seed ?? 7,
      world: (w: World) =>
        any({
          ...w,
          locations: { ...w.locations, ...Object.fromEntries(PLACES.map((p) => [p.id, p])) },
          modules: { ...w.modules, platform: { platforms: PLATFORMS }, occupation: OCC, livestream: { ...LIVE, ...o.data } },
          start: { ...w.start, locationId: o.at ?? 't_home', time: o.time ?? 600, modules: { economy: { accounts: [{ id: 'cash', name: '現金', kind: 'cash', balance: o.money ?? 5000 }, ...(o.bank ? [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 0 }] : [])] }, platform: { accounts: o.accounts ?? [A] } } },
        }),
    },
  )
  const play = (type: string, params: object = {}) => runTurn(s, '', { commands: [cmd(type, params)] })
  const go = (params: object = {}) => play('go_live', { with: 'phone', ...params })
  /** 玩家打字，意圖解析送這些 */
  const say = (input: string, ...commands: unknown[]) => { next.intent = commands; return runTurn(s, input) }
  const act = (level: number, effort = 1, more: object = {}) => say('照我說的播', cmd('stream_act', { level, effort, ...more }))
  return { s, fake, is, next, play, go, say, act, crowds: () => fake.calls.filter((c) => c.task === 'crowd') }
}
const st = (s: Session) => any(s.state.modules.livestream)
const live = (s: Session) => st(s).live
const seg = (s: Session) => live(s).segments.at(-1)
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type).map((e) => any(e.payload))
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const gather = (s: Session, point: string, ...args: unknown[]): any[] => moduleCtx(s).gather(point, ...args).map((c) => c.value)
const account = (s: Session, id = 'g') => q(s, 'platform.account', id)
const cash = (s: Session): number => q(s, 'economy.balance') ?? any(s.state.modules.economy).accounts.reduce((n: number, a: any) => n + a.balance, 0)
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const side = (s: Session) => s.state.narrative.at(-1)!.side!
const gifts = (lines: SideLine[]) => lines.filter((l) => l.kind === 'gift')
const plain = (lines: SideLine[]) => lines.filter((l) => !l.kind)
const task = (fake: { calls: any[] }, name: string): string => fake.calls.filter((c) => c.task === name).at(-1)?.user ?? ''
const whole = (r: TurnResult, name: 'intent' | 'narration' | 'extraction') => { const p = any(r.prompts)[name]; return p ? `${p.system}\n${p.user}` : '' }
/** 沒有做成的行動 */
const refused = (r: TurnResult) => r.rejected
const told = (s: Session): string[] => any(evs(s, 'turn_resolved').at(-1)).brief.facts
/** 工單 §3 的公式：每小時的流水 */
const LEVEL = [1, 1.15, 1.35, 1.6, 1.9]
const EFFORT = [0.85, 1, 1.15]
type F = { fans: number; tip?: number; time?: number; camera?: number; rig?: number; level?: number; effort?: number; skill?: number; limit?: number }
const rate = (f: F) => Math.min(500, Math.max(10, 0.5 * Math.sqrt(f.fans) * (f.tip ?? 1) * (f.time ?? 1) * (0.7 + ((f.camera ?? 50) / 100) * 0.6) * (f.rig ?? 1) * LEVEL[(f.level ?? 1) - 1]! * EFFORT[f.effort ?? 1]! * (1 + (f.skill ?? 0)) * (f.limit ?? 1)))
/** 沒在直播時，上班模組問到的每小時流水 */
const asks = (s: Session, key = 'live:g'): number => gather(s, 'shiftTerms', q(s, 'occupation.jobs').find((j: any) => j.key === key))[0]?.revenue
/** 一段的流水：每小時的一半，再乘 0.5–1.5 */
const inRange = (n: number, perHour: number) => {
  expect(n).toBeGreaterThanOrEqual(Math.floor(perHour * 0.25))
  expect(n).toBeLessThanOrEqual(Math.ceil(perHour * 0.75))
}

describe('一條收入（INV-95）', () => {
  it('自己的帳號播三段：每段三十分鐘、入帳一次、金額照抽成；粉絲、合計和下播的結算相同', async () => {
    const { s, go, say, play } = stage()
    const [fans, had, t0] = [account(s).fans, cash(s), s.state.time]
    const r = await go()
    expect(refused(r)).toEqual([])
    expect(s.state.scene).toMatchObject({ mode: 'livestream' })
    for (let i = 2; i <= 3; i++) {
      await say('繼續播')
      expect(live(s).segments).toHaveLength(i)
      expect(s.state.time).toBe(t0 + i * 30)
      expect(whole(r, 'narration')).toContain('第 1 段')
      const x = seg(s)
      expect(told(s).join('\n')).toMatch(new RegExp(`第 ${i} 段.*觀眾約 ${x.viewers[1]} 人.*粉絲 \\+${x.fans}`))
      // 實拿、抽成只給畫面
      expect(told(s).join('\n')).not.toMatch(/實拿|抽成/)
    }
    const segs = structuredClone(live(s).segments)
    const shifts = evs(s, 'shift_worked')
    expect(shifts.map((x) => [x.job, x.minutes, x.verb])).toEqual(Array(3).fill(['live:g', 30, '直播']))
    expect(segs.map((x: any) => [x.revenue, x.pay])).toEqual(shifts.map((x) => [x.revenue, x.pay]))
    for (const x of segs) {
      inRange(x.revenue, rate({ fans: 40_000 }) * 1.01)
      expect(Math.abs(x.pay - x.revenue * 0.5)).toBeLessThanOrEqual(1)
      expect(x.at).toBe(t0 + segs.indexOf(x) * 30)
    }
    expect(cash(s) - had).toBe(sum(shifts.map((x) => x.pay)))
    expect(any(s.state.modules.body).stamina).toBe(100 - sum(shifts.map((x) => x.stamina)))
    expect(account(s).fans - fans).toBe(sum(segs.map((x: any) => x.fans)))
    expect(segs.map((x: any) => x.viewers[0])).toEqual([0, segs[0].viewers[1], segs[1].viewers[1]])

    await play('end_scene')
    expect(s.state.scene).toBeUndefined()
    expect(live(s)).toBeNull()
    const last = st(s).last
    expect(last).toMatchObject({ minutes: 90, tips: sum(segs.map((x: any) => x.revenue)), pay: cash(s) - had, fans: account(s).fans - fans, viewers: Math.max(...segs.map((x: any) => x.viewers[1])) })
    expect(last.cut).toBe(last.tips - last.pay)
    expect(last.segments).toHaveLength(3)
    // 前三名是真的送過的人，照金額
    const by = (who: string) => sum(segs.flatMap((x: any) => x.tips.filter((t: any) => t.who === who).map((t: any) => t.amount)))
    expect(last.top.length).toBeLessThanOrEqual(3)
    expect(last.top.map(by)).toEqual([...last.top.map(by)].sort((a, b) => b - a))
    expect(told(s).join('\n')).toContain('90 分鐘')
    eachBranchReplays(s)
  })

  it('工作室的帳號：在工作室才能播，照那份工作的抽成與時數，流水看帳號', async () => {
    const mine = { ...A, id: 'w', name: '工作室給的號', org: 'o1' }
    const { s, go, play, is } = stage({ accounts: [mine] })
    // 自己的工作裡沒有它：它就是那份職位
    expect(q(s, 'occupation.jobs').map((j: any) => j.key)).toEqual(['org:o1'])
    expect(refused(await go({ account: 'w' })).join()).toContain('工作室')
    expect(live(s)).toBeNull()
    await play('move', { to: 't_booth' })
    const had = cash(s)
    await go({ account: 'w', with: undefined })
    expect(live(s)).toMatchObject({ account: 'w', job: 'org:o1', rig: { boost: 1.35 }, place: 't_studio' })
    expect(is.light).toBe(90)
    const [x] = evs(s, 'shift_worked')
    expect(x).toMatchObject({ job: 'org:o1', minutes: 30 })
    inRange(x.revenue, rate({ fans: 40_000, rig: 1.35 }))
    expect(cash(s) - had).toBe(x.pay)
    expect(Math.abs(x.pay - x.revenue * 0.2)).toBeLessThanOrEqual(1)
  })

  it('進場一段一段播、快速一次播完，每一段都落在同一個範圍', async () => {
    for (const seed of [1, 2, 3, 4]) {
      const slow = stage({ seed })
      await slow.go()
      for (let i = 0; i < 3; i++) await slow.say('繼續')
      const fast = stage({ seed })
      await runQuiet(fast.s, { label: '開播', command: cmd('go_live', { with: 'phone', quick: true, segments: 4 }) })
      for (const x of [...live(slow.s).segments, ...st(fast.s).last.segments]) inRange(x.revenue, rate({ fans: 40_600 }))
      expect(evs(fast.s, 'shift_worked')).toHaveLength(1)
    }
  })

  it('程式裡沒有送錢、扣精力、推進時間的指令', () => {
    const dir = resolve(import.meta.dirname, '../src/modules/common/livestream')
    const code = readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.ts')).map((f) => readFileSync(resolve(dir, f), 'utf8')).join('\n')
    expect(code.length).toBeGreaterThan(1000)
    expect(code).not.toMatch(/['"`](earn|modify_stamina|time_advanced|accrue_wage|income_started)['"`]/)
  })
})

describe('流水的公式', () => {
  it('總覽 §6.1 的流水表（一般時段、日常、正常投入）；上下限', () => {
    const tips = { red: 0.7, tik: 1, fans: 1.8, night: 1.5 }
    const table: [number, number[]][] = [[1000, [11, 16, 28, 24]], [10_000, [35, 50, 90, 75]], [100_000, [111, 158, 285, 237]], [1_000_000, [350, 500, 500, 500]]]
    for (const [fans, want] of table) expect(Object.values(tips).map((tip) => Math.round(rate({ fans, tip }))), String(fans)).toEqual(want)
    // 上面是測試自己的公式；下面是模組給上班的數字，要和它相同
    for (const [fans] of [[0], ...table] as [number][]) {
      const { s } = stage({ accounts: [{ ...A, fans }, { ...OPEN, fans }] })
      expect(asks(s), String(fans)).toBeCloseTo(rate({ fans }), 6)
      expect(asks(s, 'live:f'), String(fans)).toBeCloseTo(rate({ fans, tip: 1.8 }), 6)
    }
    expect(rate({ fans: 0 })).toBe(10)
  })

  it('時段、鏡頭、電腦、技能、限流', () => {
    const day = 24 * 60
    const f = { fans: 40_000 }
    expect(asks(stage({ time: 20 * 60 }).s)).toBeCloseTo(rate({ ...f, time: 1.2 }), 6)
    for (const [clock, time] of [[59, 1], [60, 0.7], [359, 0.7], [360, 1]] as const) expect(asks(stage({ time: day + clock }).s), String(clock)).toBeCloseTo(rate({ ...f, time }), 6)
    const { s, is } = stage()
    is.camera.score = 100
    is.skill = 0.3
    is.items = [{ id: 'i1', name: '入門直播電腦', container: 'c1' }]
    is.containers = [{ id: 'c1', name: '桌上', location: 't_home' }]
    expect(asks(s)).toBeCloseTo(rate({ ...f, camera: 100, skill: 0.3, rig: 1.2 }), 6)
    expect(asks(stage({ accounts: [{ ...A, limitedUntil: 10_000 }] }).s)).toBeCloseTo(rate({ ...f, limit: 0.5 }), 6)
  })

  it('尺度與投入：同一個種子，流水照倍率；沒說做什麼的那一段回到日常', async () => {
    const at = async (level: number, effort: number) => {
      const g = stage({ accounts: [{ ...A, fans: 250_000 }] })
      await g.go({ level, effort })
      expect(seg(g.s)).toMatchObject({ level, effort })
      return seg(g.s).revenue
    }
    const base = await at(1, 1)
    for (const [level, effort] of [[2, 1], [3, 1], [1, 0], [1, 2], [2, 2]] as const) expect((await at(level, effort)) / base).toBeCloseTo(LEVEL[level - 1]! * EFFORT[effort]!, 1)
    const { s, go, act, say } = stage()
    await go({ level: 2, effort: 2 })
    await act(2, 0)
    expect(seg(s)).toMatchObject({ level: 2, effort: 0 })
    await say('打一通電話')
    expect(seg(s)).toMatchObject({ level: 1, effort: 1 })
  })
})

describe('直播電腦（工單 §3；查詢 livestream.rig）', () => {
  const PC = { id: 'i1', name: '入門直播電腦', container: 'c1' }
  const BIG = { id: 'i2', name: '黑色的直播主機', container: 'c1' }
  const DESK = { id: 'c1', name: '桌上', location: 't_home' }
  const BAG = { id: 'bag', name: '隨身' }
  const rig = (s: Session) => q(s, 'livestream.rig') ?? null

  it('放在家裡、帶著回家算；帶出門、放在別的住處、送人之後不算；搬家跟著走；兩台取高的', async () => {
    const { s, is, play } = stage()
    expect(rig(s)).toBeNull()
    is.containers = [DESK, BAG]
    is.items = [PC]
    expect(rig(s)).toEqual({ label: '入門電腦', boost: 1.2 })
    is.items = [PC, BIG]
    expect(rig(s)).toEqual({ label: '高階主機', boost: 1.35 })
    is.items = [{ ...PC, container: 'bag' }]
    expect(rig(s)).toMatchObject({ boost: 1.2 })
    await play('move', { to: 't_street' })
    expect(rig(s)).toBeNull()
    is.items = [PC]
    expect(rig(s)).toBeNull()
    await play('move', { to: 't_home2' })
    // 兩個住處，電腦在另一邊
    is.homes = ['t_home', 't_home2']
    expect(rig(s)).toBeNull()
    is.homes = ['t_home2']
    is.containers = [{ ...DESK, location: 't_home2' }]
    expect(rig(s)).toMatchObject({ boost: 1.2 })
    is.items = []
    expect(rig(s)).toBeNull()
  })

  it('工作室的：在那裡工作、人在那裡才算；和自己帶的取高的', async () => {
    const { s, is, play } = stage({ data: { studios: [{ location: 't_studio', org: 'o1', label: '工作室的設備', boost: 1.35, light: 90 }] } })
    expect(rig(s)).toBeNull()
    await play('move', { to: 't_booth' })
    expect(rig(s)).toEqual({ label: '工作室的設備', boost: 1.35 })
    is.member = false
    expect(rig(s)).toBeNull()
  })

  describe('相機與麥克風（10 章 §5.2）', () => {
    const RIGS = [
      { match: ['直播主機'], label: '高階主機', boost: 1.08 },
      { slot: 'camera', match: ['舊相機'], label: '舊相機', boost: 1.04 }, { slot: 'camera', match: ['相機'], label: '相機', boost: 1.08 },
      { slot: 'mic', match: ['好麥克風'], label: '好麥克風', boost: 1.08 }, { slot: 'mic', match: ['麥克風'], label: '麥克風', boost: 1.03 },
    ]
    const KINDS = [{ id: 'talk', label: '聊天' }, { id: 'sing', label: '唱歌', needs: 'mic' }, { id: 'dance', label: '跳舞', needs: 'camera' }, { id: 'game', label: '遊戲', needs: 'computer' }]
    const item = (id: string, name: string, container = 'c1') => ({ id, name, container })
    const ALL = [BIG, item('a', '舊相機'), item('b', '新相機'), item('c', '好麥克風'), item('d', '領夾麥克風')]
    const run = async (params: object, items: any[] = ALL, at = 't_home') => {
      const g = stage({ at, accounts: [{ ...A, fans: 250_000 }], data: { rigs: RIGS, kinds: KINDS } })
      g.is.containers = [DESK, BAG]
      g.is.items = items
      await g.go(params)
      return { ...g, live: live(g.s) }
    }
    const total = (x: any) => (x.gear ?? []).reduce((n: number, y: any) => n * y.boost, x.rig?.boost ?? 1)

    it('每類取最好的一件，三類相乘；看重的那一類加倍；漲粉不變', async () => {
      const bare = await run({ kind: 'talk' }, [])
      expect(bare.live.gear).toBeUndefined()
      for (const [kind, want] of [['talk', 1.08 ** 3], ['sing', 1.16 * 1.08 ** 2], ['dance', 1.16 * 1.08 ** 2], ['game', 1.16 * 1.08 ** 2]] as const) {
        const g = await run({ kind, with: undefined })
        expect(total(g.live), kind).toBeCloseTo(want, 6)
        expect(g.live.gear.map((x: any) => x.label)).toEqual(['新相機', '好麥克風'])
        expect(g.live.segments[0].revenue / bare.live.segments[0].revenue, kind).toBeCloseTo(want, 1)
        expect(g.live.segments[0].viewers[1] / bare.live.segments[0].viewers[1], kind).toBeCloseTo(want, 1)
        expect(g.live.segments[0].fans).toBe(bare.live.segments[0].fans)
      }
    })

    it('隨身帶著，在外面用手機播也算；放在家裡的不算', async () => {
      const g = await run({ kind: 'talk' }, [item('a', '舊相機', 'bag'), item('c', '好麥克風')], 't_street')
      expect(g.live.rig).toBeUndefined()
      expect(g.live.gear).toEqual([{ label: '舊相機', boost: 1.04 }])
    })

    it('工作室的整套設備不疊自己帶的，也不加倍；在工作室改用手機播就用自己的', async () => {
      const mine = [item('b', '新相機', 'bag'), item('c', '好麥克風', 'bag')]
      const g = await run({ kind: 'dance', with: undefined }, mine, 't_booth')
      expect(g.live.rig).toEqual({ label: '工作室的設備', boost: 1.35 })
      expect(g.live.gear).toBeUndefined()
      expect((await run({ kind: 'talk' }, mine, 't_booth')).live.gear).toHaveLength(2)
    })

    it('舊存檔開播中的那一場（只記了電腦）照原本的倍數播完', async () => {
      const g = await run({ kind: 'talk', with: undefined })
      const old = live(g.s)
      delete old.gear
      old.rig = { label: '高階直播主機', boost: 1.35 }
      await g.act(1)
      expect(live(g.s).segments).toHaveLength(2)
      expect(live(g.s).rig.boost).toBe(1.35)
      inRange(seg(g.s).revenue, rate({ fans: live(g.s).segments[0].fans + 250_000, rig: 1.35 }))
    })
  })

  it('同一個種子：流水與觀眾多 boost 倍，漲粉不變；沒有說用什麼時有電腦就用電腦', async () => {
    const run = async (params: object) => {
      const g = stage({ accounts: [{ ...A, fans: 250_000 }] })
      g.is.containers = [DESK]
      g.is.items = [BIG]
      await g.go(params)
      return live(g.s)
    }
    const [pc, phone] = [await run({ with: undefined }), await run({ with: 'phone' })]
    expect(pc.rig).toEqual({ label: '高階主機', boost: 1.35 })
    expect(phone.rig).toBeUndefined()
    const [a, b] = [pc.segments[0], phone.segments[0]]
    expect(a.revenue / b.revenue).toBeCloseTo(1.35, 1)
    expect(a.viewers[1] / b.viewers[1]).toBeCloseTo(1.35, 1)
    expect(a.fans).toBe(b.fans)
    const none = stage()
    expect(refused(await none.go({ with: 'rig' })).join()).toContain('這裡沒有直播用的電腦')
    expect(live(none.s)).toBeNull()
  })
})

describe('直播收入進銀行卡', () => {
  it('自己的帳號與工作室的帳號都入銀行帳戶，變化那一行寫得出來；沒有銀行帳戶照舊入現金', async () => {
    for (const [name, o, into] of [
      ['自己的帳號', { bank: true }, ['bank', '入銀行卡']],
      ['工作室', { bank: true, at: 't_studio', accounts: [{ ...A, org: 'o1' }] }, ['bank', '入銀行卡']],
      ['沒有銀行帳戶', {}, ['cash', '入現金']],
    ] as const) {
      const g = stage(any(o))
      const r = await g.go()
      const tx = evs(g.s, 'money_earned').at(-1).tx
      expect(tx.parts, name).toEqual([{ account: into[0], amount: tx.amount }])
      expect(r.changes.map((c) => c.text).join('\n'), name).toContain(into[1])
    }
  })
})

describe('打賞的名單', () => {
  it('加總等於總額；禮物一律照定價、零頭另外一筆打賞；同一個種子相同；總額很小時一筆', async () => {
    for (const fans of [0, 3000, 40_000, 900_000])
      for (const seed of [1, 2, 3]) {
        const run = async () => { const g = stage({ seed, accounts: [{ ...A, fans }] }); await g.go(); await g.say('繼續'); return live(g.s).segments }
        const segs = await run()
        expect(await run()).toEqual(segs)
        for (const x of segs) {
          expect(sum(x.tips.map((t: any) => t.amount))).toBe(x.revenue)
          const odd = x.tips.filter((t: any) => !t.gift)
          expect(odd.length).toBeLessThanOrEqual(1)
          expect(x.tips.length - odd.length).toBe(x.revenue ? Math.min(4, Math.max(1, Math.round(Math.sqrt(x.revenue) / 3))) : 0)
          for (const t of x.tips) {
            expect(Number.isInteger(t.amount) && t.amount > 0).toBe(true)
            if (t.gift) expect(t.amount, t.gift).toBe(GIFTS.find((g) => g.name === t.gift)!.price)
          }
          expect(new Set(x.tips.map((t: any) => t.who)).size).toBe(x.tips.length)
        }
      }
  })

  it('常來的人：來過兩場以上的才算；下播後記下這一場出現過的，一場只加一次', async () => {
    const regulars = [{ name: '老K', last: 0, times: 3 }, { name: '阿新', last: 0, times: 1 }]
    const { s, go, say, play, crowds } = stage({ accounts: [{ ...A, regulars }] })
    await go()
    for (let i = 0; i < 7; i++) await say('繼續')
    const tips = live(s).segments.flatMap((x: any) => x.tips)
    expect(tips.some((t: any) => t.who === '老K' && t.regular === true)).toBe(true)
    expect(tips.filter((t: any) => t.regular).every((t: any) => t.who === '老K')).toBe(true)
    expect(crowds()[0]!.user).toMatch(/常來的人：老K\n/)
    const who = new Set(tips.map((t: any) => t.who))
    await play('end_scene')
    expect(account(s).regulars.find((r: any) => r.name === '老K').times).toBe(4)
    for (const r of account(s).regulars.filter((x: any) => !['老K', '阿新'].includes(x.name))) {
      expect(who).toContain(r.name)
      expect(r.times).toBe(1)
    }
    expect(account(s).regulars.length).toBeLessThanOrEqual(8)
  })
})

describe('兩條線（INV-101）', () => {
  it('到警告線：一場只記一次，說清楚第幾次；第三次限流', async () => {
    const { s, go, act } = stage()
    await go({ level: 3 })
    expect(account(s).warns).toHaveLength(1)
    expect(told(s).join('\n')).toMatch(/警告（第 1 次，再 2 次/)
    await act(3)
    expect(seg(s).level).toBe(3)
    expect(account(s).warns).toHaveLength(1)
    expect(told(s).join('\n')).not.toContain('警告')
    const third = stage({ accounts: [{ ...A, warns: [{ at: 500, why: 'x' }, { at: 550, why: 'x' }] }] })
    await third.go({ level: 3 })
    expect(q(third.s, 'platform.standing', 'g').state).toBe('限流中')
    expect(told(third.s).join('\n')).toContain('限流')
  })

  it('到封禁線：第一次最後警告，第二次切斷、停用，那一段的錢照算；停用之後不能開播，也不是工作了', async () => {
    const { s, go, act } = stage()
    await go({ level: 4 })
    expect(live(s).last).toBe(true)
    expect(account(s).stopped).toBeUndefined()
    expect(told(s).join('\n')).toContain('最後警告')
    expect(any(sceneView(s)).cards.length).toBeGreaterThan(0)
    const had = cash(s)
    await act(4)
    expect(s.state.scene).toBeUndefined()
    expect(live(s)).toBeNull()
    expect(st(s).last.segments).toHaveLength(2)
    expect(cash(s) - had).toBe(st(s).last.segments[1].pay)
    expect(st(s).last.segments[1].pay).toBeGreaterThan(0)
    expect(account(s).stopped).toBeTruthy()
    expect(told(s).join('\n')).toMatch(/切斷了直播.*停用 7 天/)
    expect(refused(await go()).join()).toContain('停用')
    expect(live(s)).toBeNull()
    expect(q(s, 'occupation.jobs').map((j: any) => j.key)).toEqual(['org:o1'])
  })

  it('最後警告之後沒再碰：不會停用。沒有線的平台沒有這回事', async () => {
    const a = stage()
    await a.go({ level: 4 })
    await a.act(3)
    await a.act(1)
    await a.play('end_scene')
    expect(account(a.s).stopped).toBeUndefined()
    const b = stage({ accounts: [OPEN] })
    await b.go({ level: 5 })
    await b.act(5)
    expect(live(b.s)).not.toBeNull()
    expect(account(b.s, 'f').warns).toEqual([])
    expect(any(sceneView(b.s)).gauge).toBeUndefined()
  })

  it('工作室的帳號停用時，照樣可以上班，流水回到職業自己的', async () => {
    const { s, go, play } = stage({ accounts: [{ ...A, id: 'w', org: 'o1', stopped: { until: 100_000, why: 'x' } }], at: 't_booth' })
    expect(gather(s, 'shiftTerms', STUDIO_JOB)).toEqual([])
    expect(refused(await go({ account: 'w' })).join()).toContain('停用')
    await play('work_shift', { job: 'org:o1', hours: 1 })
    const [x] = evs(s, 'shift_worked')
    expect(x.revenue).toBeLessThanOrEqual(60)
    expect(live(s)).toBeNull()
  })
})

describe('播到不能播', () => {
  it('精力不夠：這一輪自己下播，寫一句，沒有多一筆沒做成的行動', async () => {
    const { s, go, say } = stage({ stamina: 7 })
    await go()
    await say('繼續')
    const n = live(s).segments.length
    let r = await say('繼續')
    while (live(s) && live(s).segments.length < 5) r = await say('繼續')
    expect(n).toBe(2)
    expect(s.state.scene).toBeUndefined()
    expect(st(s).last.segments).toHaveLength(2)
    expect(refused(r)).toEqual([])
    expect(told(s).join('\n')).toContain('精力')
    expect(refused(await go()).join()).toContain('精力')
  })

  it('一天六小時：播滿了自己下播，之後不能再開；快速播只播剩下的', async () => {
    const { s, go, say } = stage()
    await runQuiet(s, { label: '開播', command: cmd('go_live', { with: 'phone', quick: true, segments: 8 }) })
    expect(st(s).last.segments).toHaveLength(8)
    await go()
    for (let i = 0; i < 3; i++) await say('繼續')
    expect(live(s).segments).toHaveLength(4)
    const r = await say('繼續')
    expect(live(s)).toBeNull()
    expect(refused(r)).toEqual([])
    expect(evs(s, 'shift_worked').reduce((n, x) => n + x.minutes, 0)).toBe(360)
    expect(refused(await go()).join()).toContain('播滿')
  })

  it('直播中不能另外上班、等待；沒有可以直播的帳號', async () => {
    const { s, go, play } = stage()
    await go()
    for (const [type, params] of [['wait', { minutes: 60 }], ['work_shift', { job: 'live:g', hours: 1 }]] as const) expect(refused(await play(type, params)).join()).toContain('正在直播')
    expect(live(s).segments).toHaveLength(3)
    // 沒在直播時，自己的帳號不能用「上班」播：那樣沒有聊天室也不會漲粉
    const idle = stage()
    expect(refused(await idle.play('work_shift', { job: 'live:g', hours: 1 })).join()).toContain('開播')
    // 沒指定哪一份（打字「去上班」）、這裡只有直播：理由一樣是這一句
    expect(refused(await idle.say('去上班', cmd('work_shift'))).join()).toContain('直播要用「開播」')
    expect(refused(await idle.play('work_shift')).join()).toContain('直播要用「開播」')
    expect(evs(idle.s, 'shift_worked')).toEqual([])
    const none = stage({ accounts: [{ ...A, platform: 'mute' }] })
    expect(refused(await none.go()).join()).toContain('沒有可以直播的帳號')
  })
})

describe('快速播', () => {
  const quick = (s: Session, params: object = {}) => runQuiet(s, { label: '開播', command: cmd('go_live', { with: 'phone', quick: true, segments: 3, ...params }) })

  it('三段沒事：安靜的一輪，不呼叫 AI，場景結束；一段一句話；結算一段一行', async () => {
    const { s, fake } = stage()
    const [had, fans, t0] = [cash(s), account(s).fans, s.state.time]
    await quick(s, { level: 4 })
    expect(fake.calls).toEqual([])
    expect(s.state.narrative.at(-1)).toMatchObject({ quiet: true })
    expect(s.state.scene).toBeUndefined()
    expect(s.state.time).toBe(t0 + 90)
    const { segments, tips, pay } = st(s).last
    const [x] = evs(s, 'shift_worked')
    expect(segments.map((y: any) => [y.revenue, y.pay])).toEqual(x.steps.map((y: any) => [y.revenue, y.pay]))
    expect(tips).toBe(sum(segments.map((y: any) => y.revenue)))
    expect(cash(s) - had).toBe(x.pay)
    expect(pay).toBe(x.pay)
    expect(account(s).fans - fans).toBe(sum(segments.map((y: any) => y.fans)))
    // 尺度：玩家選的，但不超過警告線的前一檔
    for (const y of segments) {
      expect(y).toMatchObject({ level: 2, effort: 1 })
      expect(y.line).toMatch(/熱鬧|聊了一會兒|沒什麼人/)
      expect(y.line).not.toContain('{who}')
    }
    expect(account(s).warns).toEqual([])
    const v = any(sceneView(s))
    expect(v.over).toBe(true)
    expect(v.rows).toHaveLength(3)
    v.rows.forEach((row: any, i: number) => expect(sum(row.lines.map((l: any) => l.value))).toBe(segments[i].revenue))
    // 下一輪就沒有結算了
    await runTurn(s, '去睡覺')
    expect(sceneView(s)).toBeNull()
  })

  it('尺度照玩家選的，不看外觀；沒說是 1；沒有線的平台選到幾就是幾', async () => {
    const { s, is } = stage({ accounts: [OPEN] })
    is.camera.level = 5
    const levels = () => st(s).last.segments.map((x: any) => x.level)
    await quick(s)
    expect(levels()).toEqual([1, 1, 1])
    // 表單送的是字串
    await quick(s, { level: '4' })
    expect(levels()).toEqual([4, 4, 4])
  })

  it('播完剩下的沿用上一段的尺度，一樣不超過警告線的前一檔', async () => {
    for (const [accounts, level, rest] of [[[OPEN], 4, 4], [[A], 2, 2], [[A], 3, 2]] as const) {
      const { s, go, act } = stage({ accounts: [...accounts] })
      await go()
      await act(level, 1, { minutes: 90 })
      await runQuiet(s, { label: '快速播完剩下的', command: cmd('quick_rest') })
      expect(st(s).last.segments.map((x: any) => x.level)).toEqual([1, level, rest, rest, rest].slice(0, st(s).last.segments.length))
      expect(st(s).last.segments.length).toBeGreaterThan(2)
    }
  })

  it('同一句開播又說了做什麼：第一段照那一輪的 stream_act', async () => {
    const { s, say } = stage({ accounts: [OPEN] })
    await say('開播，然後跳舞', cmd('go_live', { with: 'phone' }), cmd('stream_act', { level: 4, effort: 2 }))
    expect(live(s).segments.map((x: any) => [x.level, x.effort])).toEqual([[4, 2]])
    expect(any(sceneView(s)).segments[0].text).toContain('大膽')
    eachBranchReplays(s)
  })

  it('意圖解析的開播說明：玩家自己說了要播到什麼程度才寫 level', async () => {
    const { s, say, fake } = stage()
    await say('開播')
    expect(task(fake, 'intent')).toContain('玩家自己說了要播到什麼程度才寫，沒說就省略')
  })

  it('中途出事：停在那一段，寫正文，事件記在那一段；播完剩下的，總段數不多不少', async () => {
    const event = { id: 'clip', chance: 0.7, text: '有人把這一段錄下來傳了出去', hook: '聊天室開始有人貼截圖' }
    let stops = 0
    for (let seed = 1; seed <= 8; seed++) {
      const { s, fake } = stage({ seed, data: { events: [event] } })
      await quick(s)
      let done = st(s).last?.segments.length ?? 0
      while (live(s)) {
        stops++
        const l = live(s)
        expect(l.segments.length).toBeGreaterThan(done)
        done = l.segments.length
        expect(l.segments.at(-1).event).toMatchObject({ id: 'clip', text: event.text })
        expect(l.quick.left).toBe(3 - done)
        expect(s.state.narrative.at(-1)!.quiet).toBeUndefined()
        expect(task(fake, 'narration')).toContain(event.hook)
        expect(side(s).lines.some((x) => x.kind === 'event' && x.text.includes(event.text))).toBe(true)
        const v = any(sceneView(s))
        expect(v.cards.some((c: any) => c.text.includes(event.text))).toBe(true)
        const b = v.buttons.find((x: any) => x.command === 'quick_rest')
        if (!l.quick.left) {
          expect(b).toBeUndefined()
          await runTurn(s, '', { commands: [cmd('end_scene')] })
          break
        }
        expect(b).toMatchObject({ run: 'quiet' })
        await runQuiet(s, { label: b.label, command: cmd('quick_rest') })
      }
      expect(st(s).last.segments).toHaveLength(3)
      expect(sum(evs(s, 'shift_worked').map((x) => x.minutes))).toBe(90)
    }
    expect(stops).toBeGreaterThan(2)
  })

  it('突發事件照平台與尺度挑', async () => {
    const events = [{ id: 'other', chance: 2, platforms: ['open'], text: '別的平台的事' }, { id: 'bold', chance: 2, minLevel: 2, text: '大膽才有的事' }]
    const { s, go, act } = stage({ data: { events } })
    await go()
    expect(seg(s).event).toBeUndefined()
    await act(2)
    expect(seg(s).event).toMatchObject({ id: 'bold' })
  })
})

describe('聊天室（INV-100）', () => {
  /** 每一筆打賞、訂閱、平台訊息剛好各一次 */
  const allThere = (s: Session, x = seg(s) ?? st(s).last.segments.at(-1)) => {
    const { lines } = side(s)
    const g = gifts(lines)
    expect(g.map((l) => [l.who, l.value]).sort()).toEqual(x.tips.map((t: any) => [t.who, t.amount]).sort())
    for (const l of g) expect(l.amount).toContain(String(l.value))
    return lines
  }

  it('則數照觀眾；AI 寫得少、寫得多、一則都沒寫時，打賞與警告都剛好一次', async () => {
    for (const write of [(u: string) => chatter(u), (u: string) => chatter(u, 2), (u: string) => chatter(u, 40), () => '我不想寫這個。']) {
      const { s, go, crowds } = stage({ crowd: write })
      await go({ level: 3 })
      const user = crowds()[0]!.user as string
      const want = Math.min(16, Math.max(6, Math.round(4 + Math.sqrt(seg(s).viewers[1]) / 2)))
      expect(asked(user)).toBe(want)
      const lines = allThere(s)
      expect(plain(lines).length).toBe(Math.min(want, write(user).split('\n').filter((l) => l.startsWith('{')).length))
      expect(lines.filter((l) => l.kind === 'event' && l.text.includes('警告'))).toHaveLength(1)
      if (plain(lines).length > 1) expect(lines[0]!.kind).toBeUndefined()
      // 單筆占四成以上而且二十元以上的醒目
      for (const l of gifts(lines)) expect(!!l.hot).toBe(l.value! >= 20 && l.value! >= seg(s).revenue * 0.4)
    }
  })

  it('主角的穿著：看得到的才給，寫明只是背景；沒有穿著資料、看別人直播時不提', async () => {
    const { crowds, go, is } = stage()
    is.seen = ['貓貓睡裙（粉色）——後背一對貓耳']
    await go()
    const user = crowds()[0]!.user as string
    expect(user).toContain('主角的穿著與外表：貓貓睡裙（粉色）——後背一對貓耳')
    expect(user).toContain('正文沒寫到時，最多一則')
    const none = stage()
    await none.go()
    expect(none.crowds()[0]!.user).not.toContain('主角的穿著')
  })

  it('材料：平台、播什麼、觀眾、這次來的人、排好的（不寫金額）、正文全文', async () => {
    const { s, go, next, crowds } = stage()
    next.body = '她把吉他抱起來，唱了一首慢歌。\n\n螢幕的光映在牆上。'
    await go({ kind: 'sing', level: 3 })
    const user = crowds()[0]!.user as string
    for (const x of ['微光', '年輕人看的直播平台。', '唱歌', '第 1 段', `觀眾約 ${seg(s).viewers[1]} 人`, '小夏還沒睡', next.body]) expect(user).toContain(x)
    const own = user.slice(user.indexOf('遊戲會自己顯示的'), user.indexOf('正文'))
    for (const t of seg(s).tips) expect(own).toContain(t.who)
    expect(own).toContain('警告')
    expect(own).not.toMatch(/¥|元/)
    expect(user).toMatch(/常來的人：還沒有/)
    const here = /這次來的觀眾：(.*)/.exec(user)![1]!.split('、')
    expect(here).toHaveLength(10)
    for (const t of seg(s).tips) expect(here).toContain(t.who)
  })

  it('正文引用的留言：零則、三則、七則（最多五則）、主角自己的不算；AI 少寫幾則', async () => {
    for (const n of [0, 3, 7]) {
      const { s, go, next, crowds } = stage()
      const quoted = Array.from({ length: n }, (_, i) => ({ who: `引用${i}`, text: `引用的第${i}句` }))
      next.body = ['她坐回鏡頭前。', ...quoted.map((x) => `> ${x.who}：${x.text}`), `> ${s.state.protagonist.name}：我自己說的`, '她笑了一下。'].join('\n')
      await go()
      const lines = allThere(s)
      const kept = quoted.slice(0, 5)
      expect(plain(lines).filter((l) => l.who.startsWith('引用')).map(({ who, text }) => ({ who, text }))).toEqual(kept)
      expect(lines.some((l) => l.text === '我自己說的')).toBe(false)
      const total = Math.min(16, Math.max(6, Math.round(4 + Math.sqrt(seg(s).viewers[1]) / 2)))
      expect(asked(crowds()[0]!.user)).toBe(Math.max(4, total - kept.length))
    }
  })

  it('不收的：替主角說話、她的帳號名、認識的人、上一段剛說過的、編號重複或太大的；太長的切短', async () => {
    const known = '周以寧'
    const { s, go, say, next, crowds } = stage({ accounts: [{ ...A, regulars: [{ name: '老K', last: 0, times: 3 }] }] })
    await go()
    const before = side(s).lines.slice(-6)
    const repeat = plain(before).at(-1)!
    next.crowd = () =>
      [
        { n: 1, who: s.state.protagonist.name, text: '我來回大家' }, { n: 1, who: '小夏還沒睡', text: '謝謝' }, { n: 1, who: known, text: '是我' },
        { n: 1, who: repeat.who, text: repeat.text }, { n: 1, who: '老K', text: '又來了' }, { n: 1, who: '新來的', text: '編號一樣' },
        { n: 2, who: '囉嗦的', text: '很長'.repeat(40) }, { n: 99, who: '超過的', text: '多的' },
      ].map((x) => JSON.stringify(x)).join('\n')
    const r = await say('繼續')
    const lines = plain(side(s).lines)
    expect(lines.map((l) => l.who)).toEqual(['老K', '囉嗦的'])
    expect(lines[0]!.regular).toBe(true)
    expect([...lines[1]!.text].length).toBeLessThanOrEqual(41)
    // 上一段最後六則：給寫聊天室的，也給寫正文的
    for (const l of before) {
      expect(crowds()[1]!.user).toContain(`${l.who}：${l.text}`)
      expect(whole(r, 'narration')).toContain(`${l.who}：${l.text}`)
    }
  })

  it('整批被拒：沒有 AI 的留言也不補通用的，原因照原文；再試一次之後才有，排好的不會變兩份', async () => {
    const { s, go, next, say } = stage({ crowd: () => { throw REFUSAL } })
    const r = await go({ level: 3 })
    expect(r.warnings).toEqual([])
    expect(plain(allThere(s))).toEqual([])
    expect(side(s)).toMatchObject({ source: 'none', reason: REFUSAL.message })
    const [money, x] = [cash(s), structuredClone(live(s))]
    next.crowd = chatter
    await rerunSide(s)
    expect(plain(allThere(s)).length).toBeGreaterThan(0)
    expect(side(s).source).toBe('ai')
    expect([cash(s), live(s)]).toEqual([money, x])
    await say('繼續')
    expect(live(s).segments).toHaveLength(2)
  })

  it('玩家關掉「聊天室由 AI 寫」：不呼叫，用通用留言，排好的照樣在', async () => {
    const { s, go, crowds } = stage()
    s.options.side = false
    await go()
    expect(crowds()).toEqual([])
    const lines = plain(allThere(s))
    expect(lines.length).toBeGreaterThan(0)
    for (const l of lines) expect(FILLER).toContain(l.text)
  })

  it('這一輪沒有播新的一段時沒有聊天室', async () => {
    const { s, go, play, crowds } = stage()
    await go()
    await play('end_scene')
    expect(s.state.narrative.at(-1)!.side).toBeUndefined()
    expect(crowds()).toHaveLength(1)
  })
})

describe('訂閱（錢由帳務每期入帳）', () => {
  const SHIP = { id: 'b', platform: 'bay', name: '小夏上船', fans: 10_500 }

  it('下播結算：時長、打賞、抽成、實拿、漲粉、新訂閱（有才列）、最高觀眾；前三名與警告各一張卡', async () => {
    const { s, go, play } = stage({ accounts: [SHIP] })
    await go({ level: 3 })
    await play('end_scene')
    const last = st(s).last
    const v = any(sceneView(s))
    expect(v.over).toBe(true)
    expect(v.stats.map((x: any) => [x.label, x.value])).toEqual([
      ['時長', '30 分鐘'],
      ['本場打賞', last.tips],
      ['平台抽成', last.tips - last.pay],
      ['實拿', last.pay],
      ['新增粉絲', last.fans],
      ['新訂閱（每月入帳）', last.joins.length],
      ['最高觀眾', last.viewers],
    ])
    const card = (id: string) => v.cards?.find((c: any) => c.id === id)
    expect(card('top')).toMatchObject({ title: '送最多的', tone: 'info' })
    for (const who of last.top) expect(card('top').text).toContain(`${who} ¥`)
    expect(v.rows[0].side).toBe(`打賞 ¥${last.tips.toLocaleString('en-US')}`)
    // 沒有訂閱、沒有警告的一場不列
    const plain = stage()
    await plain.go()
    await plain.play('end_scene')
    const w = any(sceneView(plain.s))
    expect(w.stats.map((x: any) => x.label)).not.toContain('新訂閱（每月入帳）')
    expect(w.cards?.find((c: any) => c.id === 'warns')).toBeUndefined()
    const warned = stage()
    await warned.go({ level: 3 })
    await warned.play('end_scene')
    expect(any(sceneView(warned.s)).cards.find((c: any) => c.id === 'warns')).toMatchObject({ title: '這一場的警告', tone: 'warn', text: expect.stringContaining('警告（第 1 次') })
  })

  it('一次多好幾個：一段最多報兩個；聊天室各一列、沒有金額；不算進本場打賞，也沒有多的錢', async () => {
    const { s, go, say } = stage({ accounts: [SHIP] })
    expect(q(s, 'platform.paid', 'b').count).toBe(5)
    const had = cash(s)
    await go()
    const seen = [seg(s).joins?.length ?? 0]
    const check = () => {
      const joins: string[] = seg(s).joins ?? []
      const lines = side(s).lines.filter((l) => l.text.includes('上了船'))
      expect(lines.map((l) => l.who).sort()).toEqual([...joins].sort())
      for (const l of lines) {
        expect(l).toMatchObject({ kind: 'event', hot: true })
        expect(l.amount).toBeUndefined()
      }
      if (joins.length) expect(told(s).join('\n')).toContain('上了船')
      expect(account(s, 'b').members).toBe(sum(seen))
    }
    check()
    for (let i = 0; i < 3; i++) {
      await say('繼續')
      seen.push(seg(s).joins?.length ?? 0)
      check()
    }
    expect(seen).toEqual([2, 2, 1, 0])
    expect(cash(s) - had).toBe(sum(evs(s, 'shift_worked').map((x) => x.pay)))
    const v = any(sceneView(s))
    expect(v.stats.find((x: any) => x.by === 'lines').value).toBe(sum(live(s).segments.map((x: any) => x.revenue)))
  })

  it('同一場裡同一個人只訂閱一次（AI-18）', async () => {
    for (let seed = 1; seed <= 8; seed++) {
      const { s, go, say } = stage({ accounts: [SHIP], seed, data: { names: ['甲', '乙', '丙', '丁', '戊', '己'] } })
      await go()
      for (let i = 0; i < 3; i++) await say('繼續')
      const joins: string[] = live(s).segments.flatMap((x: any) => x.joins ?? [])
      expect(joins.length).toBe(5)
      expect(new Set(joins).size, `seed ${seed}: ${joins.join()}`).toBe(5)
      expect(account(s, 'b').members).toBe(5)
    }
  })

  it('人數變少時跟著降，不寫；沒有訂閱的平台沒有這一步', async () => {
    const { s, go } = stage({ accounts: [{ ...SHIP, members: 9 }] })
    await go()
    expect(seg(s).joins ?? []).toEqual([])
    expect(account(s, 'b').members).toBe(5)
    expect(told(s).join('\n')).not.toContain('上了船')
    const none = stage()
    await none.go()
    expect(seg(none.s).joins ?? []).toEqual([])
  })
})

describe('離開、再播多久', () => {
  const PC = (is: any) => { is.items = [{ id: 'i1', name: '直播電腦', container: 'c1' }]; is.containers = [{ id: 'c1', name: '桌上', location: 't_home' }] }

  it('用手機：走到別處照播', async () => {
    const { s, go, say } = stage()
    await go()
    const r = await say('下樓走走，邊走邊播', cmd('move', { to: 't_street' }))
    expect(refused(r)).toEqual([])
    expect(s.state.locationId).toBe('t_street')
    expect(live(s).segments).toHaveLength(2)
  })

  it('用電腦：在同一戶裡走動不算；離開住處就下播、照常結算', async () => {
    const { s, go, say, is } = stage()
    PC(is)
    await go({ with: 'rig' })
    await say('去臥室拿東西', cmd('move', { to: 't_bedroom' }))
    expect(live(s).segments).toHaveLength(2)
    const r = await say('出門', cmd('move', { to: 't_street' }))
    expect(refused(r)).toEqual([])
    expect(live(s)).toBeNull()
    expect(s.state.scene).toBeUndefined()
    expect(st(s).last.segments).toHaveLength(2)
    expect(told(s).join('\n')).toContain('離開了放電腦的地方')
    expect(any(sceneView(s)).over).toBe(true)
  })

  it('工作室的帳號離開工作室就下播；自己的帳號在工作室用手機播，走了照播', async () => {
    const mine = { ...A, id: 'w', name: '工作室給的號', org: 'o1' }
    const a = stage({ accounts: [mine], at: 't_booth' })
    await a.go({ account: 'w' })
    await a.say('出去走走', cmd('move', { to: 't_street' }))
    expect(live(a.s)).toBeNull()
    expect(told(a.s).join('\n')).toContain('離開了工作室')
    const b = stage({ at: 't_booth' })
    await b.go({ with: 'phone' })
    await b.say('出去走走', cmd('move', { to: 't_street' }))
    expect(live(b.s).segments).toHaveLength(2)
  })

  it('「再播兩個小時」：這一輪只播一段；畫面有打算播到幾點、快速播完剩下的；過了時間就沒有', async () => {
    const { s, go, act } = stage()
    await go()
    expect(any(sceneView(s)).progress).toBeUndefined()
    const t = s.state.time
    await act(1, 1, { minutes: 120 })
    expect(live(s).segments).toHaveLength(2)
    expect(live(s).until).toBe(t + 120)
    const v = any(sceneView(s))
    expect(v.progress.label).toContain('12:30')
    const b = v.buttons.find((x: any) => x.command === 'quick_rest')
    expect(b).toMatchObject({ run: 'quiet' })
    expect(b.disabled).toBeUndefined()
    await runQuiet(s, { label: b.label, command: cmd('quick_rest') })
    expect(live(s)).toBeNull()
    expect(st(s).last.segments).toHaveLength(5)
    expect(s.state.time).toBe(t + 120)

    const short = stage()
    await short.go()
    await short.act(1, 1, { minutes: 30 })
    expect(any(sceneView(short.s)).progress).toBeUndefined()
    expect(any(sceneView(short.s)).buttons.some((x: any) => x.command === 'quick_rest')).toBe(false)
    expect(live(short.s)).not.toBeNull()
    expect(refused(await short.play('quick_rest')).length).toBe(1)
  })
})

describe('重來', () => {
  it('重生成一段：錢、粉絲、觀眾不變，聊天室換新；切換版本；倒回到開播之前；直播中存讀檔', async () => {
    let n = 0
    const { s, go, say, crowds } = stage({ crowd: (u) => chatter(u, 3, 1).replaceAll('句"', `句${++n}"`) })
    const start = structuredClone([cash(s), account(s)])
    await go()
    await say('繼續')
    const now = () => structuredClone([cash(s), account(s), live(s), s.state.time])
    const [before, first] = [now(), structuredClone(side(s))]
    await regenerateTurn(s)
    expect(now()).toEqual(before)
    expect(side(s).lines).not.toEqual(first.lines)
    expect(gifts(side(s).lines).map((l) => l.value).sort()).toEqual(gifts(first.lines).map((l) => l.value).sort())
    expect(crowds()).toHaveLength(3)
    switchVersion(s, turnVersions(s)[0]!.versionId)
    expect(side(s)).toEqual(first)
    expect(now()).toEqual(before)

    const loaded = saveAndLoad(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
    expect(sceneView(loaded)).toEqual(sceneView(s))
    await runTurn(loaded, '繼續')
    expect(live(loaded).segments).toHaveLength(3)

    await rejudgeTurn(s)
    expect(live(s).segments).toHaveLength(2)
    expect(cash(s) - (start[0] as number)).toBe(sum(live(s).segments.map((x: any) => x.pay)))
    rewindTurn(s)
    expect(live(s).segments).toHaveLength(1)
    rewindTurn(s)
    expect(live(s)).toBeNull()
    expect([cash(s), account(s)]).toEqual(start)
    expect(sceneView(s)).toBeNull()
    eachBranchReplays(s)
  })
})

describe('看別人直播', () => {
  const JOAN = { id: 'joan', platform: 'glow', name: '喬安的衣櫃', text: '平價穿搭', fans: 9000, perDay: 1, topics: [], live: [{ days: [], from: 9, hours: 2, kind: '試衣服' }] }
  const LATE = { id: 'late', platform: 'open', name: '深夜電台', text: '講故事', fans: 100, perDay: 1, topics: [], live: [{ days: [], from: 23, hours: 3, kind: '聊天' }] }
  const watch = async (o: Opt = {}) => {
    const g = stage({ others: [JOAN, LATE], ...o })
    await g.play('watch_live', { account: 'joan' })
    return g
  }

  it('現在誰在播：照時段（跨夜也算）；給「直播中」分頁的卡片', () => {
    const on = (time: number, p?: string) => q(stage({ others: [JOAN, LATE], time }).s, 'livestream.on', ...(p ? [p] : [])).map((x: any) => x.id)
    expect(on(600)).toEqual(['joan'])
    expect(on(600, 'open')).toEqual([])
    expect(on(11 * 60)).toEqual([])
    expect(on(24 * 60 + 90)).toEqual(['late'])
    const { s } = stage({ others: [JOAN, LATE] })
    const [card] = gather(s, 'feedLive', { platform: 'glow' }).flat()
    expect(card.who.name).toBe('喬安的衣櫃')
    expect(card.buttons[0]).toMatchObject({ run: 'turn', command: 'watch_live' })
    expect(gather(s, 'feedLive', { platform: 'open' }).flat()).toEqual([])
  })

  it('一輪十五分鐘；聊天室是別人打的；時段到了自己下播', async () => {
    const { s, say, crowds } = await watch()
    expect(s.state.scene).toMatchObject({ mode: 'watch_live' })
    expect(s.state.time).toBe(615)
    expect(crowds()[0]!.user).toContain('喬安的衣櫃')
    expect(plain(side(s).lines).length).toBeGreaterThan(0)
    for (let i = 0; i < 3; i++) await say('這件多少錢')
    expect(s.state.time).toBe(660)
    expect(s.state.scene).toBeDefined()
    await say('再看一下')
    expect(s.state.scene).toBeUndefined()
    // 沒有再算一次十五分鐘
    expect(s.state.time).toBeLessThan(675)
    expect(told(s).join('\n')).toContain('下播')
    expect(evs(s, 'shift_worked')).toEqual([])
  })

  it('按鈕送禮：立刻扣錢、出現一列；下一輪的聊天室在最前面有一份，不重複；重生成不會再扣', async () => {
    const { s, say } = await watch()
    const had = cash(s)
    const tool = any(sceneView(s)).tools.find((b: any) => b.params?.gift === '禮物30')
    expect(tool).toMatchObject({ run: 'app', command: 'tip_host' })
    expect(runInstant(s, { type: 'tip_host', params: { gift: '禮物30' } })).toEqual({ ok: true })
    expect(cash(s)).toBe(had - 30)
    expect(any(sceneView(s)).lines).toMatchObject([{ kind: 'me', text: expect.stringContaining('禮物30') }])
    await say('收到了嗎')
    const mine = () => side(s).lines.filter((l) => l.text.includes('禮物30'))
    expect(mine()).toHaveLength(1)
    expect(side(s).lines[0]!.text).toContain('禮物30')
    expect(any(sceneView(s)).lines ?? []).toEqual([])
    await regenerateTurn(s)
    expect(mine()).toHaveLength(1)
    expect(cash(s)).toBe(had - 30)
    await say('再看看')
    expect(mine()).toHaveLength(0)
  })

  it('送禮之後重新判定：錢只扣一次，禮物還在直播間裡', async () => {
    const { s } = await watch()
    const had = cash(s)
    expect(runInstant(s, { type: 'tip_host', params: { gift: '禮物30' } })).toEqual({ ok: true })
    await rejudgeTurn(s)
    expect(cash(s)).toBe(had - 30)
    expect(live(s).sent.map((g: any) => g.gift)).toEqual(['禮物30'])
    expect(st(s).loose).toBeUndefined()
    eachBranchReplays(s)
  })

  // AI-85：「五十塊左右」挑價錢最接近的（最多超過一成），不是不超過的最貴那個
  it('打字送禮只寫金額：挑最接近的，最多超過一成；沒有夠近的就最便宜那個', async () => {
    for (const [amount, price] of [[50, 52], [48, 52], [40, 30], [47, 30], [0.5, 1], [1000, 520]] as const) {
      const { s, say } = await watch()
      const had = cash(s)
      await say('送個禮物', cmd('tip_host', { amount }))
      expect(had - cash(s), `¥${amount}`).toBe(price)
    }
  })

  // AI-85：說兩個就送兩個
  it('打字送禮寫 count：扣幾個的錢、聊天室幾列；亂寫當一個；錢不夠整筆不送', async () => {
    const { s, say } = await watch({ money: 100 })
    await say('送她兩個', cmd('tip_host', { gift: '禮物30', count: 2 }))
    expect(cash(s)).toBe(40)
    expect(side(s).lines.filter((l) => l.kind === 'me' && l.text.includes('禮物30'))).toHaveLength(2)
    await say('再送兩個', cmd('tip_host', { gift: '禮物30', count: 2 }))
    expect(cash(s)).toBe(40)
    await say('送一個', cmd('tip_host', { gift: '禮物30', count: -3 }))
    expect(cash(s)).toBe(10)
  })

  // AI-09：打字說送禮要走 tip_host；同一句開直播又送禮時也要
  it('意圖解析：看直播時、打開直播那一句，都叫它用 tip_host', async () => {
    const before = stage({ others: [JOAN, LATE] })
    await before.say('打開直播看喬安，送她一個小禮物')
    const intent = (g: typeof before) => g.fake.calls.filter((c) => c.task === 'intent').at(-1)!.user
    expect(intent(before)).toContain('同一句話又說要送禮時，後面接著送 tip_host：說了禮物名稱寫 {"gift":"名稱"}，沒說是什麼只寫 {"amount":數字}（沒說多少就估一個小的），不用 spend。')
    const g = await watch()
    await g.say('送她一個五十塊左右的禮物')
    expect(intent(g)).toContain('看別人直播時，玩家說送禮、打賞、刷禮物 → 一定送 tip_host，不用 spend，也不要留給正文處理（這個指令沒有列在上面的清單，可以直接用）：說了禮物名稱寫 {"gift":"名稱"}，沒說是什麼、只說大概多少錢寫 {"amount":數字}。')
    expect(intent(g)).toContain('說要送好幾個時加寫 "count"')
    expect(intent(g)).toContain('玩家說要離開直播間用 end_scene。')
  })

  it('打字送禮：這一輪扣一次，聊天室這一輪就有；只寫金額時挑最接近的；錢不夠、沒在看直播時不行', async () => {
    const { s, say } = await watch({ money: 200 })
    await say('送她一個小禮物', cmd('tip_host', { gift: '', amount: 40 }))
    expect(cash(s)).toBe(170)
    expect(side(s).lines.filter((l) => l.kind === 'me' && l.text.includes('禮物30'))).toHaveLength(1)
    await regenerateTurn(s)
    expect(cash(s)).toBe(170)
    expect(runInstant(s, { type: 'tip_host', params: { gift: '禮物520' } }).ok).toBe(false)
    expect(cash(s)).toBe(170)
    // 打字送的已經在這一輪的聊天室裡：畫面不再接一列，下一輪也不再出現
    expect(any(sceneView(s)).lines ?? []).toEqual([])
    await say('再看看')
    expect(side(s).lines.filter((l) => l.kind === 'me')).toEqual([])
    const idle = stage()
    expect(runInstant(idle.s, { type: 'tip_host', params: { gift: '禮物1' } })).toMatchObject({ ok: false, reason: expect.stringContaining('沒有在看直播') })
  })
})

describe('畫面與提示詞', () => {
  it('開播頁：播什麼、用什麼播、穿什麼、怎麼播；送出就開播；快速播不呼叫 AI', async () => {
    const g = stage()
    const page = () => any(appView(g.s, 'platform.app', { key: 'glow', page: 'live' }))
    const form = () => page().blocks.find((b: any) => b.kind === 'form')
    const field = (key: string) => form().fields.find((f: any) => f.key === key)
    expect(field('kind').options.map((o: any) => o.value)).toEqual(['talk', 'sing'])
    expect(field('with').options.map((o: any) => o.value)).toEqual(['phone'])
    const hint = () => page().blocks.filter((b: any) => b.kind === 'text' && b.text.includes('沒有直播用的電腦'))
    expect(hint()).toHaveLength(1)
    expect(field('outfit').options.some((o: any) => o.value === 'w1')).toBe(true)
    expect(field('level')).toMatchObject({ value: '1' })
    expect(field('level').options.map((o: any) => o.label)).toEqual(['日常', '養眼', '擦邊', '大膽', '露骨'])
    expect(page().blocks.find((b: any) => b.kind === 'gauge').lines.map((l: any) => l.at)).toEqual([3, 4])
    g.is.items = [{ id: 'i1', name: '直播電腦', container: 'c1' }]
    g.is.containers = [{ id: 'c1', name: '桌上', location: 't_home' }]
    expect(field('with')).toMatchObject({ value: 'rig' })
    expect(hint()).toEqual([])
    const { submit } = form()
    expect(submit).toMatchObject({ run: 'quiet', command: 'go_live' })
    const press = (params: object) => runQuiet(g.s, { label: submit.label, command: { type: submit.command, params: { ...submit.params, ...params } } })
    await press({ kind: 'sing', with: 'rig', outfit: 'w1' })
    expect(live(g.s)).toMatchObject({ kind: 'sing', rig: { boost: 1.2 } })
    expect(g.is.outfits).toEqual(['w1'])
    // 進場播：照一般的一輪寫正文
    expect(g.fake.calls.map((c) => c.task)).toEqual(expect.arrayContaining(['narration', 'crowd']))
    expect(g.s.state.narrative.at(-1)!.quiet).toBeUndefined()
    await g.play('end_scene')
    const n = g.fake.calls.length
    await press({ kind: 'talk', with: 'phone', quick: 'quick', segments: 2 })
    expect(g.fake.calls).toHaveLength(n)
    expect(st(g.s).last.segments).toHaveLength(2)
  })

  it('直播的畫面：觀眾與本場打賞從上一段的數字開始；一段一條線；下播；快捷句', async () => {
    const { s, go, say } = stage()
    await go()
    await say('繼續')
    const [a, b] = live(s).segments
    const v = any(sceneView(s))
    expect(v.mode).toBe('livestream')
    expect(v.segments.map((x: any) => x.turn)).toEqual([a.turn, b.turn])
    expect(v.segments[1].text).toContain('10:30')
    expect(v.stats.find((x: any) => x.value === b.viewers[1])).toMatchObject({ from: a.viewers[1] })
    expect(v.stats.find((x: any) => x.by === 'lines')).toMatchObject({ value: a.revenue + b.revenue, from: a.revenue })
    expect(v.gauge.lines.map((l: any) => l.at)).toEqual([3, 4])
    expect(v.buttons.some((x: any) => x.command === 'end_scene')).toBe(true)
    expect(v.chips.some((c: any) => c.text.includes(b.tips[0].who))).toBe(true)
    // 跳完剛好是合計
    expect(sum(gifts(side(s).lines).map((l) => l.value!))).toBe(b.revenue)
  })

  it('沒有能直播的帳號時，三種提示詞和沒有這個模組時一字不差；有帳號時只有意圖解析多了開播', async () => {
    const run = async (accounts: object[], drop = false) => {
      const g = stage({ accounts, drop })
      const r = await g.say('去樓下走走')
      return (['intent', 'narration', 'extraction'] as const).map((k) => whole(r, k))
    }
    const [none, mine] = [await run([]), await run([A])]
    expect(none).toEqual(await run([], true))
    expect(mine[0]).toContain('go_live')
    expect(mine[0]).not.toMatch(/stream_act|tip_host/)
    expect(mine[1]).not.toMatch(/go_live|正在直播/)
  })

  it('直播中：正文知道在哪個平台播、第幾段；意圖解析看得到 stream_act，看直播時看得到 tip_host', async () => {
    const { go, say } = stage()
    await go()
    const r = await say('繼續')
    expect(whole(r, 'narration')).toMatch(/正在直播.*微光/)
    expect(whole(r, 'narration')).toContain('不替主角')
    expect(whole(r, 'intent')).toContain('stream_act')
    expect(whole(r, 'intent')).not.toContain('tip_host')
  })
})

describe('沒有載入別的模組時照跑', () => {
  it('沒有相簿、別人的帳號、住處、物品、技能、身體、衣櫃、組織', async () => {
    const { s, go, say, play } = stage({ bare: true })
    await go({ with: undefined, outfit: 'w1' })
    await say('繼續')
    expect(live(s).segments).toHaveLength(2)
    expect(live(s).camera).toBe(50)
    inRange(live(s).segments[0].revenue, rate({ fans: 40_000 }))
    await play('end_scene')
    await runStaged(s, '', [{ label: '開播', command: cmd('go_live', { quick: true, segments: 2 }) }])
    expect(st(s).last.segments).toHaveLength(2)
    expect(q(s, 'livestream.on')).toEqual([])
    expect(any(appView(s, 'platform.app', { key: 'glow', page: 'live' })).blocks.some((b: any) => b.kind === 'form')).toBe(true)
  })
})

describe('給直播用的兩個查詢（真的模組）', () => {
  it('feed.others 帶世界資料的開播時段：追蹤過、存進存檔的那一筆也帶', () => {
    const slots = [{ days: [], from: 9, hours: 2, kind: '試衣服' }]
    const joan = { id: 'joan', platform: 'glow', name: '喬安的衣櫃', text: '平價穿搭', fans: 9000, perDay: 0, topics: [], live: slots }
    const { session: s } = testSession({ intent: '{"commands":[]}' }, [platformModule as GameModule, feedModule as GameModule], {
      world: (w: World) =>
        any({
          ...w,
          modules: { ...w.modules, platform: { platforms: PLATFORMS }, feed: { accounts: [joan, { ...joan, id: 'quiet', name: '不開播的', live: undefined }] } },
          start: { ...w.start, modules: { feed: { followed: ['joan'] } } },
        }),
    })
    expect(any(s.state.modules.feed).others).toMatchObject([{ id: 'joan', followed: true }])
    const [a, b] = q(s, 'feed.others')
    expect(a).toMatchObject({ id: 'joan', followed: true, live: slots })
    expect(b.live).toBeUndefined()
  })

  it('photos.camera 多回傳現在這身的尺度：沒看過時照暴露度', () => {
    let exposure = 20
    const wardrobe = any({ id: 'wardrobe', name: '衣櫃替身', tier: 'common', queries: { appearance: () => ({ outfit: '白襯衫', hidden: '', extras: [], looks: [], hiddenLooks: [], styleTags: [], exposure }) } })
    const { session: s } = testSession({ intent: '{"commands":[]}' }, [wardrobe, photosModule as GameModule])
    expect(q(s, 'photos.camera', { skill: 'stream' }).level).toBe(1)
    exposure = 60
    expect(q(s, 'photos.camera', { skill: 'stream' }).level).toBe(2)
  })
})
