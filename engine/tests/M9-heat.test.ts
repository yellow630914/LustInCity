// M9-heat 的驗收測試（dev/work/M9-heat.md「要測的」；13 章 §1；ADR 0054）。組織、職業、查緝的資料是測試自己的（名稱是編的）。
// 組織、上班、身體、帳務、課程用真的模組；入職、技能、場景用替身。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { bodyModule } from '../src/modules/common/body'
import { coursesModule } from '../src/modules/common/courses'
import { economyModule } from '../src/modules/common/economy'
import { encountersModule } from '../src/modules/common/encounters'
import { occupationModule } from '../src/modules/common/occupation'
import { organizationModule } from '../src/modules/common/organization'
import { availableActions, runAction } from '../src/pipeline/actions'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { gameSwitches } from '../src/pipeline/switches'
import { regenerateTurn, runTurn, switchVersion, turnVersions, type TurnResult } from '../src/pipeline/turn'
import type { Command, CommandSource } from '../src/core/types'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60
const PLACES = [
  { id: 'q_street', name: '測試街口', description: '街口', links: [{ to: 'q_room', minutes: 5 }] },
  { id: 'q_room', name: '測試包廂', description: '包廂', links: [{ to: 'q_street', minutes: 5 }] },
  { id: 'q_club', name: '測試會所', description: '會所', links: [{ to: 'q_street', minutes: 5 }] },
  { id: 'q_plain', name: '測試公司', description: '公司', links: [{ to: 'q_street', minutes: 5 }] },
  { id: 'q_hold', name: '測試派出所', description: '派出所', links: [{ to: 'q_street', minutes: 5 }] },
]
const OCC = { occupations: [{ id: 'o_host', name: '測試服務員', category: 'service', pay: { hourly: 100 }, shift: { hours: 12, stamina: 0 }, description: '陪客' }], categories: {} }

type W = [number, number, number]
const raidData = (chance: number, weights: W, days: [number, number] = [10, 15]) => {
  const level = (label: string) => ({ label, chance, weights, fine: [1000, 1500] })
  return {
    levels: { low: level('低'), medium: level('中'), high: level('高') },
    text: '有人來查場子',
    hooks: { clear: '問了幾句就走了', fine: '罰款 {amount}，當天能走', held: '要留置 {days} 天' },
    stress: [2, 8, 20],
    held: { days, tag: '拘留中', description: '被留置', blocks: ['move', 'work_shift'], experience: '被拘留過' },
    calmDays: 30,
  }
}

interface Opt {
  /** 包廂那一間的風聲；null＝沒有 */
  heat?: 'low' | 'medium' | 'high' | null
  chance?: number
  weights?: W
  days?: [number, number]
  /** 留置的地點（raid.held.place） */
  place?: string
  /** false＝世界資料沒有 raid */
  raid?: false
  backstage?: boolean
  poise?: number
  money?: number
  eventChance?: number
  seed?: number
  bare?: boolean
  noBody?: boolean
  modules?: GameModule[]
  extra?: (x: any) => void
}

/** 入職與技能的替身 */
const stubs = (o: Opt): GameModule =>
  any({
    id: 'x.stub',
    name: '替身',
    tier: 'common',
    commands: [
      {
        type: 'x_join', tier: 2, description: 'x', sources: ['system'], params: {},
        resolve: (ctx: any, c: any) => void ctx.emit('org_joined', { org: c.params.org, position: 'p', title: '服務員', occupation: 'o_host', backstage: !!o.backstage }),
      },
      { type: 'x_enter', tier: 2, description: 'x', sources: ['system'], params: {}, resolve: (ctx: any) => void ctx.scene.enter('x_scene') },
    ],
    scenes: [{ id: 'x_scene', label: '測試場景', enter: 'engine', commands: ['work_shift'] }],
  })
const skills = (poise: number): GameModule => any({ id: 'skills', name: '技能替身', tier: 'common', queries: { bonus: (_: unknown, code: string) => (code === 'poise' ? poise : 0) } })

function stage(o: Opt = {}) {
  let extraction: { type: string; params?: object }[] = []
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.locations = { ...x.locations, ...Object.fromEntries(PLACES.map((p) => [p.id, p])) }
    const heat = o.heat === undefined ? 'medium' : o.heat
    const org = (id: string, name: string, location: string, h?: string | null) => ({ id, name, type: 'venue', location, scale: 3, presentedVibe: '熱鬧', description: `${name}的樣子`, positions: [{ id: 'p', title: '服務員', occupation: 'o_host' }], ...(h ? { heat: h } : {}) })
    x.modules = {
      ...x.modules,
      occupation: OCC,
      organization: {
        orgs: [org('q_ktv', '霓虹那棟', 'q_room', heat), org('q_spa', '水岸會所', 'q_club', o.heat === null ? null : 'low'), org('q_co', '一般公司', 'q_plain')],
        events: [{ id: 'noise', kind: 'incident', chance: o.eventChance ?? 0, text: '隔壁吵了起來' }],
        ...(o.raid === false ? {} : { raid: ((r) => (o.place ? { ...r, held: { ...r.held, place: o.place } } : r))(raidData(o.chance ?? 1, o.weights ?? [1, 0, 0], o.days)) }),
      },
    }
    x.start.locationId = 'q_room'
    x.start.time = 9 * 60
    x.start.modules = { ...x.start.modules, economy: { accounts: [{ id: 'cash', name: '現金', kind: 'cash', balance: o.money ?? 50000 }], expenses: [], lifestyle: {} } }
    delete x.start.modules.courses
    delete x.start.modules.organization
    o.extra?.(x)
    return x
  }
  const { session: s } = testSession(
    {
      intent: '{"commands":[]}',
      narration: '她把手上的事做完。',
      extraction: () => JSON.stringify({ narrativeLine: '過了一會兒', facts: [], commands: extraction }),
      summarization: '{"text":"摘要","keyFacts":[],"parts":[],"facts":[]}',
      crowd: '{}',
    },
    [economyModule as GameModule, ...(o.noBody ? [] : [bodyModule as GameModule]), ...(o.bare ? [] : [skills(o.poise ?? 0)]), occupationModule as GameModule, organizationModule as GameModule, stubs(o), ...(o.modules ?? [])],
    { world, seed: o.seed ?? 7 },
  )
  for (const org of ['q_ktv', 'q_spa', 'q_co']) send(s, 'x_join', { org }, 'system')
  const play = (commands: typeof extraction = [], input = '看看', ui: { type: string; params?: object }[] = []) => {
    extraction = commands
    return runTurn(s, ui.length ? '' : input, ui.length ? { commands: any(ui) } : {})
  }
  return { s, play }
}

let n = 0
function send(s: Session, type: string, params: object = {}, source: CommandSource = 'ui') {
  return resolveCommands(s, [{ id: `h${n++}`, type, params: any(params), source, tier: 1 } as Command], { ambient: false })
}
const work = (s: Session, job = 'q_ktv', source: CommandSource = 'ui') => send(s, 'work_shift', { job, hours: 1 }, source)
const st = (s: Session) => any(s.state.modules.organization)
const body = (s: Session) => any(s.state.modules.body)
const tag = (s: Session) => body(s).statuses.find((t: any) => t.name === '拘留中')
const money = (s: Session): number => any(moduleCtx(s)).query('economy.balance')
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type).map((e) => any(e.payload))
const raids = (s: Session) => evs(s, 'org_raided')
const button = (s: Session) => availableActions(s).find((a) => a.id === 'organization.release')
const gather = (s: Session, point: string, ...args: unknown[]): any[] => moduleCtx(s).gather(point, ...args).flatMap((c: any) => c.value)
const news = (s: Session) => gather(s, 'feedNews', { since: 0 }).filter((x) => x.text.includes('查'))
const whole = (r: TurnResult, name: 'intent' | 'narration' | 'extraction') => {
  const p = any(r.prompts)[name]
  return p ? `${p.system}\n${p.user}` : ''
}
const off = (s: Session) => runInstant(s, { type: 'set_switch', params: { id: 'organization.raid', on: false } })
const H1 = '查緝只寫看得見的場面與手續'
const H2 = '這一局不安排有人來查場子'

/** 十班（不含開關與入職的事件） */
function tenShifts(o: Opt, switchOff = false) {
  const { s } = stage({ eventChance: 0.3, chance: 0.5, weights: [1, 1, 1], ...o })
  if (switchOff) off(s)
  const from = s.state.events.length
  for (let i = 0; i < 10; i++) work(s)
  return s.state.events.slice(from).map((e) => [e.type, e.payload])
}

describe('沒有風聲、開關關掉（INV-103）', () => {
  it('沒有 heat 的組織：同一個種子十班，和沒有查緝資料時一字不差', () => {
    for (const seed of [1, 2, 3]) expect(tenShifts({ seed, heat: null })).toEqual(tenShifts({ seed, heat: null, raid: false }))
  })

  it('開關關掉：有風聲的組織也和沒有時一字不差', () => {
    for (const seed of [1, 2, 3]) expect(tenShifts({ seed, chance: 1 }, true)).toEqual(tenShifts({ seed, heat: null }, true))
  })

  it('查緝排在組織事件之後', () => {
    const { s } = stage({ eventChance: 0.3 })
    const job = gather(s, 'jobs').find((j) => j.key === 'q_ktv')
    expect(gather(s, 'shiftRisks', job).map((r) => r.id)).toEqual(['noise', 'raid'])
    expect(gather(s, 'shiftRisks', gather(s, 'jobs').find((j) => j.key === 'q_co')).map((r) => r.id)).toEqual(['noise'])
  })
})

describe('開關', () => {
  it('清單上有「有人來查場子」，預設開', () => {
    expect(gameSwitches(stage().s)).toContainEqual({ id: 'organization.raid', label: '有人來查場子', hint: '在風聲緊的地方上班，可能遇到臨檢。關掉後不會發生，正文也不會主動安排。', on: true })
  })

  it('查詢 organization.heat：有風聲的組織給字，沒有的、開關關掉時是 null', () => {
    const { s } = stage()
    const heat = (id: string) => any(moduleCtx(s)).query('organization.heat', id)
    expect([heat('q_ktv'), heat('q_co')]).toEqual([expect.any(String), null])
    off(s)
    expect(heat('q_ktv')).toBeNull()
  })

  it('關掉後上一百班沒有查緝；風聲不顯示；提示詞改送 H2', async () => {
    const { s, play } = stage({ weights: [1, 1, 1] })
    off(s)
    for (let i = 0; i < 100; i++) {
      expect(work(s).rejected).toEqual([])
      if (i % 10 === 9) send(s, 'wait', { minutes: DAY })
    }
    expect(evs(s, 'shift_worked')).toHaveLength(100)
    expect(raids(s)).toEqual([])
    expect(tag(s)).toBeUndefined()
    const r = await play()
    for (const t of ['narration', 'intent', 'extraction'] as const) {
      expect(whole(r, t)).not.toContain('這裡的風聲')
      expect(whole(r, t)).not.toContain('set_heat')
      expect(whole(r, t)).not.toContain(H1)
    }
    expect(whole(r, 'narration')).toContain(H2)
    expect(gather(s, 'placeNote', 'q_room')[0].text).not.toContain('風聲')
    expect(JSON.stringify(availablePanels(s))).not.toContain('風聲')
  })

  it('中途改、存讀檔、切換版本', async () => {
    const { s, play } = stage()
    await play()
    off(s)
    expect(any(gameSwitches(saveAndLoad(s))[0]).on).toBe(false)
    await regenerateTurn(s)
    switchVersion(s, turnVersions(s, s.state.turn)[0]!.versionId)
    work(s)
    expect(raids(s)).toEqual([])
    expect(runInstant(s, { type: 'set_switch', params: { id: 'organization.raid', on: true } })).toEqual({ ok: true })
    work(s)
    expect(raids(s)).toHaveLength(1)
    eachBranchReplays(s)
  })

  it('拘留中關掉：照常走完，不送 H2', async () => {
    const { s, play } = stage({ weights: [0, 0, 1] })
    work(s)
    off(s)
    const r = await play()
    expect(whole(r, 'narration')).toContain(H1)
    expect(whole(r, 'narration')).not.toContain(H2)
    expect(tag(s)).toBeDefined()
    expect(button(s)).toBeDefined()
    await runAction(s, 'organization.release')
    expect(tag(s)).toBeUndefined()
  })
})

describe('三種結果', () => {
  const run = (weights: W, o: Opt = {}) => {
    const x = stage({ weights, ...o })
    const before = { money: money(x.s), stress: body(x.s).stress as number }
    const res = work(x.s)
    return { ...x, res, before }
  }

  it('沒事：鉤子、壓力，風聲降到低', () => {
    const { s, res, before } = run([1, 0, 0])
    expect(raids(s)).toEqual([{ org: 'q_ktv', outcome: 'clear' }])
    expect(res.facts).toContain('有人來查場子')
    expect(res.hooks.map((h) => h.ai)).toContain('問了幾句就走了')
    expect(body(s).stress).toBe(before.stress + 2)
    expect(money(s)).toBe(before.money + 100)
    expect(st(s).heat.q_ktv).toEqual({ level: 'low', until: s.state.time + 30 * DAY })
    expect(tag(s)).toBeUndefined()
    expect(gather(s, 'placeNote', 'q_room')[0].text).toContain('風聲：低')
    send(s, 'wait', { minutes: 31 * DAY })
    expect(gather(s, 'placeNote', 'q_room')[0].text).toContain('風聲：中')
  })

  it('罰款：扣款、鉤子寫金額', () => {
    const { s, res, before } = run([0, 1, 0])
    const { amount } = raids(s)[0]
    expect(amount).toBeGreaterThanOrEqual(1000)
    expect(amount).toBeLessThanOrEqual(1500)
    expect(money(s)).toBe(before.money + 100 - amount)
    expect(body(s).stress).toBe(before.stress + 8)
    expect(res.hooks.map((h) => h.ai).find((h) => h.includes('罰款'))).toContain(amount.toLocaleString('en-US'))
    expect(tag(s)).toBeUndefined()
  })

  it('罰款錢不夠：逾期帳單', () => {
    const { s } = run([0, 1, 0], { money: 0 })
    expect(any(moduleCtx(s)).query('economy.bills')).toMatchObject([{ name: '罰款', amount: raids(s)[0].amount }])
    expect(money(s)).toBe(100)
  })

  it('被帶走：有期限的標籤、經歷、壓力、風聲降到低', () => {
    const { s, res, before } = run([0, 0, 1])
    const { days } = raids(s)[0]
    expect(days).toBeGreaterThanOrEqual(10)
    expect(days).toBeLessThanOrEqual(15)
    expect(tag(s)).toMatchObject({ description: '被留置', blocks: ['move', 'work_shift'], until: s.state.time + days * DAY })
    expect(body(s).experiences.map((x: any) => x.key)).toContain('被拘留過')
    expect(body(s).stress).toBe(before.stress + 20)
    expect(res.hooks.map((h) => h.ai)).toContain(`要留置 ${days} 天`)
    expect(st(s).heat.q_ktv.level).toBe('low')
    eachBranchReplays(s)
  })

  it('後勤職位五十次都是沒事', () => {
    const { s } = stage({ weights: [0, 1, 1], backstage: true })
    for (let i = 0; i < 50; i++) {
      work(s)
      if (i % 10 === 9) send(s, 'wait', { minutes: DAY })
    }
    expect(raids(s)).toHaveLength(50)
    expect(new Set(raids(s).map((r) => r.outcome))).toEqual(new Set(['clear']))
  })

  it('應對的加成 0.3：被帶走的份量乘 0.7、差額算沒事；壓力也乘 0.7', () => {
    const clear = Array.from({ length: 200 }, (_, seed) => {
      const { s, before } = run([0, 0, 1], { poise: 0.3, seed })
      const r = raids(s)[0]
      expect(body(s).stress - before.stress).toBe(Math.round((r.outcome === 'clear' ? 2 : 20) * 0.7))
      return r.outcome === 'clear'
    }).filter(Boolean).length
    expect(clear).toBeGreaterThan(40)
    expect(clear).toBeLessThan(80)
  }, 60000)

  it('沒有技能模組時照原本的權重', () => {
    const { s } = run([0, 0, 1], { bare: true })
    expect(raids(s)[0].outcome).toBe('held')
  })
})

describe('被帶走之後', () => {
  const held = (o: Opt = {}) => {
    const x = stage({ weights: [0, 0, 1], ...o })
    work(x.s)
    return x
  }

  it('時間沒有自己前進；移動、上班被拒絕；「等到出來」剛好到期', async () => {
    const { s } = held()
    expect(s.state.time).toBe(9 * 60 + 60)
    expect(send(s, 'move', { to: 'q_street' }).rejected.join()).toContain('拘留中')
    expect(work(s).rejected.join()).toContain('拘留中')
    const until = tag(s).until
    expect(button(s)).toMatchObject({ label: '等到出來', command: { type: 'wait', params: { minutes: until - s.state.time } } })
    const r = await runAction(s, 'organization.release')
    expect(r.rejected).toEqual([])
    expect(r.prompts.narration).toBeDefined()
    expect(s.state.time).toBe(until)
    expect(tag(s)).toBeUndefined()
    expect(button(s)).toBeUndefined()
    expect(send(s, 'move', { to: 'q_street' }).rejected).toEqual([])
    eachBranchReplays(s)
  })

  it('資料寫了留置的地點：被帶走時人移到那裡，出來時還在那裡（門口），照樣走得掉（AI-10、78）', async () => {
    const { s } = held({ place: 'q_hold' })
    expect(s.state.locationId).toBe('q_hold')
    expect(tag(s).blocks).toContain('move')
    await runAction(s, 'organization.release')
    expect([tag(s), s.state.locationId]).toEqual([undefined, 'q_hold'])
    expect(send(s, 'move', { to: 'q_street' }).rejected).toEqual([])
    eachBranchReplays(s)
  })

  it('移到留置地點的路上不擲偶遇', () => {
    const always = any({ tables: [{ id: 't', chance: 1, entries: [{ id: 'e', text: '路上遇到熟人' }] }] })
    const { s } = held({ place: 'q_hold', modules: [encountersModule as GameModule], extra: (x) => void (x.modules.encounters = always) })
    expect(s.state.locationId).toBe('q_hold')
    expect(evs(s, 'encounter_happened')).toEqual([])
    // 同一張表，平常走路會遇到
    const b = stage({ modules: [encountersModule as GameModule], extra: (x) => void (x.modules.encounters = always) })
    send(b.s, 'move', { to: 'q_street' })
    expect(evs(b.s, 'encounter_happened')).toHaveLength(1)
  })

  it('留置的地點不存在：資料檢查寫出來', () => {
    const { s } = stage({ place: 'q_nowhere' })
    expect(JSON.stringify(s.kernel.dataProblems(s.world))).toContain('q_nowhere')
  })

  it('提早拿掉標籤也可以', () => {
    const { s } = held()
    expect(send(s, 'remove_status_tag', { tag: tag(s).id }, 'system').rejected).toEqual([])
    expect(button(s)).toBeUndefined()
    expect(send(s, 'move', { to: 'q_street' }).rejected).toEqual([])
  })

  it('進行中的場景結束', () => {
    const { s } = stage({ weights: [0, 0, 1] })
    send(s, 'x_enter', {}, 'system')
    expect(s.state.scene?.mode).toBe('x_scene')
    work(s, 'q_ktv', 'system')
    expect(s.state.scene).toBeUndefined()
  })

  it('沒有 body：只有鉤子，沒有標籤與按鈕', () => {
    const { s } = stage({ weights: [0, 0, 1], noBody: true })
    const res = work(s)
    expect(res.hooks.map((h) => h.ai).join()).toContain('要留置')
    expect(button(s)).toBeUndefined()
    expect(send(s, 'move', { to: 'q_street' }).rejected).toEqual([])
  })

  it('等的期間跨過發薪、房租、課程：帳單照扣、課程應到增加、行程過期，不丟錯', async () => {
    const { s } = held({
      days: [40, 40],
      modules: [coursesModule as GameModule],
      extra: (x) => {
        x.modules.courses = { terms: { weeks: 8, break: 1 }, schools: { t: { name: '測試大學', place: 'q_street' } }, catalog: [{ id: 'photo', name: '攝影史', place: 'q_street', time: '週二、週四 19:00-21:00', note: '看片子', elective: true }], places: ['q_street'], interruptions: [] }
        x.start.modules.courses = { school: { id: 't' }, take: ['photo'] }
        x.start.modules.economy.expenses = [{ id: 'rent', name: '房租', amount: 2000, every: 'month', dueDay: 5, account: 'cash' }]
      },
    })
    const course = () => any(moduleCtx(s)).query('courses.items')[0]
    const before = { money: money(s), held: course().held }
    await runAction(s, 'organization.release')
    expect(tag(s)).toBeUndefined()
    expect(course().held).toBeGreaterThan(before.held)
    expect(money(s)).toBeLessThan(before.money)
    const past = any(s.state.modules['core.calendar']).entries.filter((e: any) => e.start < s.state.time && e.status === 'scheduled')
    expect(past).toEqual([])
  }, 60000)
})

describe('set_heat', () => {
  const heats = (s: Session) => st(s).heat ?? {}

  it('一個、全部、天數預設 14 最多 90、到期恢復、沒有風聲的組織不收', async () => {
    const { s, play } = stage({ chance: 0 })
    await play([{ type: 'set_heat', params: { org: '霓虹那棟', level: 'high' } }])
    expect(heats(s)).toEqual({ q_ktv: { level: 'high', until: s.state.time + 14 * DAY } })
    await play([{ type: 'set_heat', params: { level: 'high', days: 500 } }])
    expect(heats(s)).toEqual({ q_ktv: { level: 'high', until: s.state.time + 90 * DAY }, q_spa: { level: 'high', until: s.state.time + 90 * DAY } })
    for (const params of [{ org: 'q_co', level: 'high' }, { org: 'nope', level: 'high' }, { level: 'huge' }]) expect((await play([{ type: 'set_heat', params }])).rejected, JSON.stringify(params)).toHaveLength(1)
    expect(Object.keys(heats(s))).toEqual(['q_ktv', 'q_spa'])
    send(s, 'wait', { minutes: 91 * DAY })
    expect(gather(s, 'placeNote', 'q_room')[0].text).toContain('風聲：中')
    expect(gather(s, 'placeNote', 'q_club')[0].text).toContain('風聲：低')
    eachBranchReplays(s)
  })

  it('撤銷：退回原本的', async () => {
    const { s, play } = stage({ chance: 0 })
    const undo = () => undoChange(s, turnChanges(s).find((c) => c.undoable)!.eventId)
    await play([{ type: 'set_heat', params: { org: 'q_ktv', level: 'high' } }])
    const first = heats(s).q_ktv
    await play([{ type: 'set_heat', params: { org: 'q_ktv', level: 'low' } }])
    expect(undo().ok).toBe(true)
    expect(heats(s)).toEqual({ q_ktv: first })
    await play([{ type: 'set_heat', params: { org: 'q_spa', level: 'high' } }])
    expect(undo().ok).toBe(true)
    expect(heats(s)).toEqual({ q_ktv: first })
    expect(news(s).map((x) => x.text).join()).not.toContain('水岸會所')
    eachBranchReplays(s)
  })

  it('調高、查緝各傳出一句；調低沒有；開關關掉時沒有', async () => {
    const { s, play } = stage({ chance: 0 })
    await play([{ type: 'set_heat', params: { org: 'q_ktv', level: 'low' } }])
    expect(news(s)).toEqual([])
    await play([{ type: 'set_heat', params: { org: 'q_ktv', level: 'high' } }])
    expect(news(s)).toHaveLength(1)
    expect(news(s)[0].text).toContain('霓虹那棟')
    const raid = stage()
    work(raid.s)
    expect(news(raid.s)).toHaveLength(1)
    off(raid.s)
    expect(news(raid.s)).toEqual([])
  })
})

describe('提示詞與畫面', () => {
  it('開關關掉、不是那裡的人也不在那裡：H2 不送', async () => {
    const x = stage()
    off(x.s)
    any(x.s.state.modules.organization).members = []
    send(x.s, 'move', { to: 'q_street' })
    expect(whole(await x.play(), 'narration')).not.toContain(H2)
    send(x.s, 'move', { to: 'q_room' })
    expect(whole(await x.play(), 'narration')).toContain(H2)
  })

  it('在有風聲的組織：組織那一段多「這裡的風聲：中」、送 set_heat 的說明；不在那裡、沒有風聲的不送', async () => {
    const x = stage({ chance: 0, extra: (w) => void (w.modules.organization.events = []) })
    // 只在包廂那間任職
    for (const org of ['q_spa', 'q_co']) any(x.s.state.modules.organization).members = any(x.s.state.modules.organization).members.filter((m: any) => m.org !== org)
    const r = await x.play()
    expect(whole(r, 'narration')).toContain('這裡的風聲：中')
    expect(whole(r, 'extraction')).toContain('set_heat')
    expect(whole(r, 'narration')).not.toContain(H1)
    expect(whole(r, 'narration')).not.toContain(H2)
    // 不是那裡的人、也不在那裡：不送
    any(x.s.state.modules.organization).members = []
    send(x.s, 'move', { to: 'q_street' })
    const away = await x.play()
    expect(whole(away, 'narration')).not.toContain('這裡的風聲')
    expect(whole(away, 'extraction')).not.toContain('set_heat')
    const none = await stage({ heat: null }).play()
    for (const t of ['narration', 'intent', 'extraction'] as const) {
      expect(whole(none, t)).not.toContain('風聲')
      expect(whole(none, t)).not.toContain('set_heat')
    }
  })

  it('有查緝的那一輪送 H1，下一輪不送；拘留中每一輪都送', async () => {
    const clear = stage()
    const r = await clear.play([], '', [{ type: 'work_shift', params: { job: 'q_ktv', hours: 1 } }])
    expect(raids(clear.s)).toHaveLength(1)
    expect(whole(r, 'narration')).toContain(H1)
    expect(whole(r, 'narration')).toContain('問了幾句就走了')
    expect(whole(await clear.play(), 'narration')).not.toContain(H1)
    const x = stage({ weights: [0, 0, 1] })
    await x.play([], '', [{ type: 'work_shift', params: { job: 'q_ktv', hours: 1 } }])
    expect(whole(await x.play(), 'narration')).toContain(H1)
  })

  it('地圖註記與工作面板寫「風聲：中」', () => {
    const { s } = stage()
    expect(gather(s, 'placeNote', 'q_room')[0].text).toContain('風聲：中')
    expect(gather(s, 'placeNote', 'q_plain')[0].text).not.toContain('風聲')
    const jobs = any(availablePanels(s).find((p) => p.id === 'organization.jobs'))
    expect(jobs.sections.find((x: any) => x.id === 'org:q_ktv').rows).toContainEqual(expect.objectContaining({ label: '風聲', text: '中' }))
    expect(jobs.sections.find((x: any) => x.id === 'org:q_co').rows.map((r: any) => r.id)).not.toContain('heat')
  })

  it('資料有問題時說得出來；壞掉的 raid 等於沒有', () => {
    const { s } = stage({ extra: (x) => { x.modules.organization.raid = { text: 'x' }; x.modules.organization.orgs[0].heat = 'hot' } })
    const problems = s.kernel.dataProblems(s.world).map((p) => p.problem).join('\n')
    expect(problems).toContain('raid')
    expect(problems).toContain('heat')
    const job = gather(s, 'jobs').find((j) => j.key === 'q_ktv')
    expect(gather(s, 'shiftRisks', job).map((r) => r.id)).toEqual(['noise'])
  })
})
