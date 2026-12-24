// M5-organization 的驗收測試（dev/work/M5-organization.md；08 章 §1–§7；01 章 §3.6；ADR 0042 §3、§4、§7；INV-61、INV-65、INV-66、INV-67）。
// 測試自己帶地點（g_ 開頭）、職業與組織資料；occupation 用真的（上班、中斷交棒），contract 用替身（id 'contract'：記下收到的邀約、
// 用系統指令發 contract_signed／contract_ended、查詢 contract.get），body 用替身。
// 工單完成前會失敗（模組還不存在）；型別上用 any 存取，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import { MINUTES_PER_DAY } from '../src/kernel'
import type { GameModule } from '../src/kernel/types'
import { availableActions, runAction } from '../src/pipeline/actions'
import { answerCommand } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { occupationModule } from '../src/modules/common/occupation'
import { organizationModule, parseOrganizationData } from '../src/modules/common/organization'
import { organizationDataProblems } from '../src/modules/common/organization/data'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = MINUTES_PER_DAY

/**
 *   g_floor
 *     ├ g_room_a（甲）└ g_desk_a
 *     ├ g_room_b（乙）
 *     ├ g_room_c（丙）
 *     └ g_room_d（丁）
 */
const PLACES = [
  { id: 'g_floor', name: '測試樓層', description: '走廊' },
  { id: 'g_room_a', name: '甲室', description: '工作室', parentId: 'g_floor', links: [{ to: 'g_floor', minutes: 1 }] },
  { id: 'g_desk_a', name: '甲室的工位', description: '工位', parentId: 'g_room_a', links: [{ to: 'g_room_a', minutes: 1 }] },
  { id: 'g_room_b', name: '乙室', description: '工作室', parentId: 'g_floor', links: [{ to: 'g_floor', minutes: 1 }] },
  { id: 'g_room_c', name: '丙室', description: '工作室', parentId: 'g_floor', links: [{ to: 'g_floor', minutes: 1 }] },
  { id: 'g_room_d', name: '丁室', description: '辦公室', parentId: 'g_floor', links: [{ to: 'g_floor', minutes: 1 }] },
]

const OCC = {
  occupations: [
    { id: 'o_assist', name: '測試助理', category: 'service', pay: { hourly: 20 }, shift: { hours: 4, stamina: 10 }, description: '跑腿' },
    { id: 'o_stream', name: '測試主播', category: 'gig', pay: { revenue: [100, 200], commission: 0.5 }, shift: { hours: 3, stamina: 30 }, description: '直播' },
    { id: 'o_clerk', name: '測試文員', category: 'office', pay: { hourly: 25 }, shift: { hours: 8, stamina: 30 }, description: '文書' },
  ],
}

const STUDIO_POSITIONS = [
  { id: 'assistant', title: '小助理', occupation: 'o_assist', contract: 't_assist', backstage: true },
  { id: 'streamer', title: '主播', occupation: 'o_stream', contract: 't_stream' },
]

function orgData(chances: Record<string, number>) {
  const c = (id: string) => chances[id] ?? 0
  return {
    archetypes: {
      warm_trap: { name: '溫水', culture: { exploitation: 80, transparency: 20, protection: 40, cohesion: 70 }, vibe: '溫暖底下是控制' },
      fair: { name: '公道', culture: { exploitation: 30, transparency: 80, protection: 70, cohesion: 60 } },
    },
    staff: {
      studio: {
        functions: [
          { id: 'lead', name: '管理', title: '老闆' },
          { id: 'ops', name: '經營', title: '運營' },
          { id: 'care', name: '客戶維護' },
          { id: 'control', name: '控場' },
        ],
        packs: [
          { upTo: 10, groups: [['lead'], ['ops', 'care'], ['control']] },
          { upTo: 3, groups: [['lead', 'ops'], ['control', 'care']] },
        ],
      },
    },
    functionTitles: { warm_trap: { ops: '運營小姐姐', care: '用不到' } },
    orgs: [
      { id: 'org_a', name: '測試工作室甲', aliases: ['甲室工作室'], type: 'studio', location: 'g_room_a', scale: 8, archetype: 'warm_trap', presentedVibe: '像一家人', description: '一間直播工作室', trueBusiness: '經營客戶關係', hire: 'assistant', positions: STUDIO_POSITIONS, policies: ['不准私下聯絡客戶'] },
      { id: 'org_b', name: '測試工作室乙', type: 'studio', location: 'g_room_b', scale: 3, archetype: 'warm_trap', presentedVibe: '小而溫馨', description: '小工作室', hire: 'assistant', positions: STUDIO_POSITIONS },
      { id: 'org_c', name: '測試工作室丙', type: 'studio', location: 'g_room_c', scale: 20, culture: { exploitation: 30, transparency: 85, protection: 60, cohesion: 40 }, presentedVibe: '公事公辦', description: '大工作室', positions: [STUDIO_POSITIONS[1]] },
      { id: 'org_d', name: '測試公司丁', type: 'company', location: 'g_room_d', scale: 5, archetype: 'fair', presentedVibe: '普通公司', description: '一間公司', hire: 'clerk', positions: [{ id: 'clerk', title: '文員', occupation: 'o_clerk' }] },
    ],
    events: [
      { id: 'sub', kind: 'opportunity', orgs: ['studio'], positions: ['assistant'], chance: c('sub'), text: '主播臨時請假，運營問主角能不能頂班', ask: '頂班上播', offer: { position: 'streamer' }, once: true },
      { id: 'dinner', kind: 'escalation', orgs: ['org_a', 'org_b'], positions: ['streamer'], chance: c('dinner'), text: '運營說有位客戶想請主角吃飯', ask: '陪客戶吃飯' },
      { id: 'overtime', kind: 'escalation', orgs: ['org_c'], chance: c('overtime'), text: '經理要主角加班', ask: '加班' },
      { id: 'grope', kind: 'incident', orgs: ['studio'], chance: c('grope'), text: '有人在背後動手動腳' },
    ],
  }
}

/** contract 的替身：offer_contract 記下來；stub_sign／stub_end 發合約事件（payload 照 contract 的約定） */
const contractStub: GameModule = any({
  id: 'contract',
  name: '合約替身',
  tier: 'common',
  initState: () => ({ offers: [] as unknown[], contracts: {} as Record<string, any> }),
  events: {
    stub_offer: (st: any, e: any) => void st.modules.contract.offers.push(e.payload),
    contract_signed: (st: any, e: any) => void (st.modules.contract.contracts[e.payload.contract.id] = { ...e.payload.contract }),
    contract_ended: (st: any, e: any) => void (st.modules.contract.contracts[e.payload.id].status = 'ended'),
  },
  commands: [
    { type: 'offer_contract', tier: 2, description: '邀約', sources: ['system', 'director'], params: {}, resolve: (ctx: any, c: any) => void ctx.emit('stub_offer', c.params) },
    {
      type: 'stub_sign',
      tier: 2,
      description: '替身簽約',
      sources: ['system'],
      params: {},
      resolve(ctx: any, c: any) {
        const p = c.params
        for (const old of (p.replaces ?? []) as string[]) ctx.emit('contract_ended', { id: old, reason: 'replaced', contract: { ...ctx.state.modules.contract.contracts[old], status: 'ended' } })
        const contract = { id: p.id, template: p.template, kind: 'employment', title: '替身合約', party: p.party, position: p.position, positionTitle: p.positionTitle, status: 'active', clauses: [], owed: 0, breaches: [] }
        ctx.emit('contract_signed', { contract, offer: 'of_stub', replaces: p.replaces ?? [] })
      },
    },
    {
      type: 'stub_end',
      tier: 2,
      description: '替身終止',
      sources: ['system'],
      params: {},
      resolve: (ctx: any, c: any) => void ctx.emit('contract_ended', { id: c.params.id, reason: c.params.reason, contract: { ...ctx.state.modules.contract.contracts[c.params.id], status: 'ended' } }),
    },
  ],
  queries: { get: (ctx: any, id: string) => ctx.state.modules.contract.contracts[id] ?? null },
})

/** 介面的一個按鈕引起 org_ask（玩家的操作引起的連鎖 → 確認請求） */
const pokeStub: GameModule = any({
  id: 'x.poke',
  name: '戳一下',
  tier: 'common',
  commands: [{ type: 'stub_poke', tier: 1, description: '戳', sources: ['ui'], params: {}, resolve: (ctx: any, c: any) => void ctx.dispatch('org_ask', c.params) }],
})

const bodyStub: GameModule = any({
  id: 'body',
  name: '身體替身',
  tier: 'common',
  initState: () => ({ stress: [] as number[] }),
  events: { stub_stamina: () => {}, stub_stress: (st: any, e: any) => void st.modules.body.stress.push(e.payload.delta) },
  commands: [
    { type: 'modify_stamina', tier: 2, description: '精力', sources: ['intent', 'extraction', 'system', 'director'], params: {}, resolve: (ctx: any, c: any) => void ctx.emit('stub_stamina', { delta: Number(c.params.delta) }) },
    { type: 'modify_stress', tier: 2, description: '壓力', sources: ['intent', 'extraction', 'system', 'director'], params: {}, resolve: (ctx: any, c: any) => void ctx.emit('stub_stress', { delta: Number(c.params.delta) }) },
  ],
  queries: { stamina: () => ({ value: 100, max: 100 }) },
})

const NONE = '{"commands":[]}'

function stage(o: { chances?: Record<string, number>; start?: string; seed?: number; intent?: string[] } = {}) {
  const world = (w: World): World =>
    any({
      ...w,
      locations: { ...w.locations, ...Object.fromEntries(PLACES.map((p) => [p.id, p])) },
      modules: { ...(w.modules ?? {}), occupation: OCC, organization: orgData(o.chances ?? {}) },
      start: { ...w.start, locationId: o.start ?? 'g_room_a', time: 10 * 60 },
    })
  const { session: s, fake } = testSession(
    { intent: inSequence(...(o.intent ?? []), NONE), narration: '工作室的燈一直亮著。'.repeat(3), extraction: '{}' },
    [bodyStub, contractStub, pokeStub, occupationModule as GameModule, organizationModule as GameModule],
    { world, ...(o.seed !== undefined ? { seed: o.seed } : {}) },
  )
  return { s, fake }
}

let n = 0
const cmd = (source: string, type: string, params: Record<string, unknown>) => any({ id: `${source}.${type}.${++n}`, type, params, source, tier: source === 'ui' ? 1 : 2 })
const run = (s: Session, ...cmds: unknown[]) => resolveCommands(s, cmds as any, { ambient: false })
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const gather = (s: Session, point: string, ...args: unknown[]) => any(moduleCtx(s)).gather(point, ...args).map((c: any) => c.value).filter(Boolean)
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const offers = (s: Session) => any(s.state.modules.contract).offers as any[]
const stress = (s: Session) => any(s.state.modules.body).stress as number[]
const join = (s: Session, org: string, position: string, id: string, replaces: string[] = []) => {
  const r = run(s, cmd('system', 'stub_sign', { id, party: org, position, template: position === 'assistant' ? 't_assist' : 't_stream', replaces }))
  expect(r.rejected).toEqual([])
  return r
}
const prompt = (s: Session) => s.kernel.promptFragments(moduleCtx(s), 'narration', 'state').map((f) => f.text).join('\n')
const levelOf = (c: { exploitation: number; protection: number }) => {
  const score = 0.6 * c.exploitation + 0.4 * (100 - c.protection)
  return score < 40 ? 'light' : score < 65 ? 'medium' : 'heavy'
}

describe('文化：原型＋穩定偏移（08 §4；INV-67）', () => {
  const FIELDS = ['exploitation', 'transparency', 'protection', 'cohesion'] as const
  const BASE = { exploitation: 80, transparency: 20, protection: 40, cohesion: 70 }

  it('同原型的兩間各在 ±10 之內、彼此不同；讀檔不變；換種子會變', () => {
    const { s } = stage()
    const a = q(s, 'organization.culture', 'org_a')
    const b = q(s, 'organization.culture', 'org_b')
    for (const f of FIELDS) {
      expect(Math.abs(a[f] - BASE[f])).toBeLessThanOrEqual(10)
      expect(Math.abs(b[f] - BASE[f])).toBeLessThanOrEqual(10)
      expect(Number.isInteger(a[f])).toBe(true)
    }
    expect(a).not.toEqual(b)
    expect(q(saveAndLoad(s), 'organization.culture', 'org_a')).toEqual(a)
    const other = stage({ seed: 4242 }).s
    expect([q(other, 'organization.culture', 'org_a'), q(other, 'organization.culture', 'org_b')]).not.toEqual([a, b])
  })

  it('直接給的文化不偏移；升級壓力與合約條件照公式', () => {
    const { s } = stage()
    expect(q(s, 'organization.culture', 'org_c')).toEqual({ exploitation: 30, transparency: 85, protection: 60, cohesion: 40 })
    expect(q(s, 'organization.pressure', 'org_c')).toBe(26)
    expect(q(s, 'organization.terms', 'org_c')).toEqual({ tilt: 0.3, transparency: 85 })
  })
})

describe('工作人員：職能打包（08 §4.2）', () => {
  it('職能與怎麼併都看資料：規模 8 → 3 組、3 → 2 組、20 → 一個職能一組；名稱：原型 → title → name', () => {
    const { s } = stage()
    expect(q(s, 'organization.staff', 'org_a')).toEqual([
      { title: '老闆', functions: ['lead'] },
      { title: '運營小姐姐', functions: ['ops', 'care'] },
      { title: '控場', functions: ['control'] },
    ])
    expect(q(s, 'organization.staff', 'org_b')).toEqual([
      { title: '老闆', functions: ['lead', 'ops'] },
      { title: '控場', functions: ['control', 'care'] },
    ])
    expect(q(s, 'organization.staff', 'org_c').map((x: any) => x.title)).toEqual(['老闆', '運營', '客戶維護', '控場'])
  })

  it('這一類組織沒有寫：正文的提示詞與工作面板都沒有工作人員那一行', async () => {
    const { s, fake } = stage({ start: 'g_room_d' })
    expect(q(s, 'organization.staff', 'org_d')).toEqual([])
    await runTurn(s, '看看四周。')
    const said = fake.calls.filter((c) => c.task === 'narration').at(-1)!
    expect(`${said.system}\n${said.user}`).toContain('測試公司丁')
    expect(`${said.system}\n${said.user}`).not.toContain('工作人員')
    const a = stage()
    await runTurn(a.s, '看看四周。')
    const there = a.fake.calls.filter((c) => c.task === 'narration').at(-1)!
    expect(`${there.system}\n${there.user}`).toContain('工作人員：老闆（管理）、運營小姐姐（經營、客戶維護）、控場（控場）')
  })

  it('資料問題：缺名稱、職能重複、packs 或原型的叫法寫了不認得的職能；寫壞的略過', () => {
    const raw = {
      staff: {
        ok: { functions: [{ id: 'a', name: '甲' }] },
        twice: { functions: [{ id: 'a', name: '甲' }, { id: 'a', name: '乙' }, { id: 'b' }] },
        packs: { functions: [{ id: 'a', name: '甲' }], packs: [{ upTo: 3, groups: [['a', 'z']] }, { groups: [] }] },
        lost: { functions: [{ id: 'a', name: '甲' }], packs: [{ upTo: 3, groups: [['a', 'z']] }] },
        bad: '店長',
      },
      functionTitles: { x: { a: '甲姐', q: '沒有這個' } },
      orgs: [],
    }
    const text = organizationDataProblems(any({ modules: { organization: raw } })).join('\n')
    for (const t of ['staff 的 twice', 'staff 的 packs 的 packs', 'staff 的 lost 的 packs 有不認得的職能 z', 'staff 的 bad', 'functionTitles 的 x 有不認得的職能 q']) expect(text).toContain(t)
    expect(text).not.toMatch(/staff 的 ok|職能 a/)
    const d = parseOrganizationData(raw)
    expect(Object.keys(d.staff)).toEqual(['ok', 'twice', 'packs', 'lost'])
    expect(d.staff.twice!.functions).toEqual([{ id: 'a', name: '甲' }])
    expect(d.staff.lost!.packs).toEqual([{ upTo: 3, groups: [['a']] }])
  })
})

describe('應徵：送邀約（決定 D15）', () => {
  it('在組織的地點（含下層）應徵：offer_contract 帶職位與文化算出的條件；還不是成員', () => {
    const { s } = stage({ start: 'g_desk_a' })
    const r = run(s, cmd('ui', 'apply_job', {}))
    expect(r.rejected).toEqual([])
    expect(r.facts.join('\n')).toContain('向測試工作室甲應徵小助理')
    expect(offers(s)).toEqual([expect.objectContaining({ template: 't_assist', party: 'org_a', partyName: '測試工作室甲', position: 'assistant', positionTitle: '小助理', terms: q(s, 'organization.terms', 'org_a') })])
    expect(q(s, 'organization.memberOf', 'org_a')).toBeNull()
  })

  it('按鈕：有在招人的地方才有；不招人、已經是成員時沒有', () => {
    const { s } = stage()
    const apply = () => availableActions(s).find((a) => a.id === 'organization.apply')
    expect(apply()?.hint ?? '').toContain('小助理')
    s.state.locationId = 'g_room_c'
    expect(apply()).toBeUndefined()
    s.state.locationId = 'g_room_a'
    join(s, 'org_a', 'assistant', 'ct_a1')
    expect(apply()).toBeUndefined()
  })

  it('拒絕的理由：不招人、已經是成員、這裡沒有', () => {
    const { s } = stage({ start: 'g_floor' })
    expect(run(s, cmd('ui', 'apply_job', {})).rejected.join('\n')).toContain('這裡沒有可以應徵的地方')
    expect(run(s, cmd('ui', 'apply_job', { org: '測試工作室丙' })).rejected.join('\n')).toContain('測試工作室丙現在沒有在招人')
    join(s, 'org_a', 'assistant', 'ct_a1')
    expect(run(s, cmd('intent', 'apply_job', { org: '甲室工作室' })).rejected.join('\n')).toContain('主角已經在測試工作室甲工作')
  })

  it('沒有合約範本的職位：應徵是重大決定，介面送的直接加入', () => {
    const { s } = stage({ start: 'g_room_d' })
    const r = run(s, cmd('ui', 'apply_job', {}))
    expect(r.rejected).toEqual([])
    expect(q(s, 'organization.memberOf', 'org_d')).toMatchObject({ org: 'org_d', position: 'clerk', title: '文員', occupation: 'o_clerk' })
    expect(offers(s)).toEqual([])
  })
})

describe('雇用跟著合約（ADR 0042 §3）', () => {
  it('contract_signed → 加入；jobs 有這份工作；換約 → 換職位（replaced 不離開）；主角解約 → 離開', () => {
    const { s } = stage()
    join(s, 'org_a', 'assistant', 'ct_a1')
    expect(q(s, 'organization.memberOf', 'org_a')).toMatchObject({ position: 'assistant', title: '小助理', backstage: true, contract: 'ct_a1' })
    expect(q(s, 'occupation.jobs')).toEqual([expect.objectContaining({ key: 'org_a', title: '小助理', occupation: 'o_assist', workplace: 'g_room_a', org: 'org_a', orgName: '測試工作室甲', contract: 'ct_a1' })])
    join(s, 'org_a', 'streamer', 'ct_a2', ['ct_a1'])
    expect(q(s, 'organization.memberOf', 'org_a')).toMatchObject({ position: 'streamer', title: '主播', contract: 'ct_a2' })
    expect(evs(s, 'org_left').length).toBe(0)
    run(s, cmd('system', 'stub_end', { id: 'ct_a2', reason: 'player' }))
    expect(q(s, 'organization.memberOf', 'org_a')).toBeNull()
    expect(evs(s, 'org_left')[0]!.payload).toMatchObject({ org: 'org_a', reason: 'player' })
    expect(q(s, 'occupation.jobs')).toEqual([])
    eachBranchReplays(s)
  })

  it('員工例外（hoursPass）：成員在組織的地點與下層；別家沒有', () => {
    const { s } = stage()
    expect(gather(s, 'hoursPass', 'g_desk_a')).toEqual([])
    join(s, 'org_a', 'assistant', 'ct_a1')
    expect(gather(s, 'hoursPass', 'g_desk_a')).toEqual([{ why: '主角在測試工作室甲工作' }])
    expect(gather(s, 'hoursPass', 'g_room_b')).toEqual([])
  })

  it('你見過這條（contractInsight）：做過後台職位的組織，離開之後也算；別家沒有', () => {
    const { s } = stage()
    expect(gather(s, 'contractInsight', 'org_a')).toEqual([])
    join(s, 'org_a', 'assistant', 'ct_a1')
    join(s, 'org_a', 'streamer', 'ct_a2', ['ct_a1'])
    run(s, cmd('system', 'stub_end', { id: 'ct_a2', reason: 'party' }))
    expect(gather(s, 'contractInsight', 'org_a').length).toBe(1)
    expect(gather(s, 'contractInsight', 'org_b')).toEqual([])
  })

  it('地圖註記：成員「你在這裡當…」；在招人「在招人：…」', () => {
    const { s } = stage()
    join(s, 'org_a', 'assistant', 'ct_a1')
    expect(gather(s, 'placeNote', 'g_room_a').map((x: any) => x.text).join('\n')).toContain('你在這裡當小助理')
    expect(gather(s, 'placeNote', 'g_room_b').map((x: any) => x.text).join('\n')).toContain('在招人：小助理')
  })
})

describe('組織事件（08 §6.4；決定 D5、D14）', () => {
  it('shiftRisks 依職位篩選；升級 × pressure/50、暗流 × (100 − protection)/50', () => {
    const { s } = stage({ chances: { sub: 0.5, dinner: 0.25, grope: 0.1 } })
    join(s, 'org_a', 'assistant', 'ct_a1')
    const cul = q(s, 'organization.culture', 'org_a')
    const job = q(s, 'occupation.jobs')[0]
    const risks = gather(s, 'shiftRisks', job).flat()
    expect(risks.map((r: any) => r.id).sort()).toEqual(['grope', 'sub'])
    expect(risks.find((r: any) => r.id === 'sub').chance).toBe(0.5)
    expect(risks.find((r: any) => r.id === 'grope').chance).toBeCloseTo(Math.min(1, (0.1 * (100 - cul.protection)) / 50), 6)
    join(s, 'org_a', 'streamer', 'ct_a2', ['ct_a1'])
    const risks2 = gather(s, 'shiftRisks', q(s, 'occupation.jobs')[0]).flat()
    expect(risks2.map((r: any) => r.id).sort()).toEqual(['dinner', 'grope'])
    expect(risks2.find((r: any) => r.id === 'dinner').chance).toBeCloseTo(Math.min(1, (0.25 * q(s, 'organization.pressure', 'org_a')) / 50), 6)
  })

  it('上班被頂班打斷 → 確認請求 → 確認 → 主播合約的邀約；職位還沒變；once', async () => {
    const { s } = stage({ chances: { sub: 1 } })
    join(s, 'org_a', 'assistant', 'ct_a1')
    const r = await runAction(s, 'occupation.work')
    expect(evs(s, 'shift_interrupted')[0]!.payload).toMatchObject({ module: 'organization', entry: 'sub' })
    expect(evs(s, 'org_event')[0]!.payload).toMatchObject({ org: 'org_a', entry: 'sub', kind: 'opportunity' })
    expect(r.pending.length).toBe(1)
    const card = r.pending[0]!
    expect(card.title).toBe('頂班上播')
    expect(card.consequences.join('\n')).toContain('主播')
    await runTurn(s, '', { commands: [answerCommand(card.id, 'confirm')] })
    expect(evs(s, 'org_accepted').length).toBe(1)
    expect(offers(s)).toEqual([expect.objectContaining({ template: 't_stream', party: 'org_a', position: 'streamer', positionTitle: '主播', terms: q(s, 'organization.terms', 'org_a') })])
    expect(q(s, 'organization.memberOf', 'org_a').position).toBe('assistant')
    // once：之後不會再出現
    expect(gather(s, 'shiftRisks', q(s, 'occupation.jobs')[0]).flat().map((x: any) => x.id)).not.toContain('sub')
  })

  it('暗流：嚴重度寫進 org_event、壓力照檔位、鉤子寫保護力的說法', async () => {
    const { s } = stage({ chances: { grope: 1 } })
    join(s, 'org_a', 'assistant', 'ct_a1')
    const r = await runAction(s, 'occupation.work')
    const e = evs(s, 'org_event')[0]!.payload as any
    expect(e).toMatchObject({ org: 'org_a', entry: 'grope', kind: 'incident' })
    expect(['light', 'medium', 'heavy']).toContain(e.severity)
    expect(stress(s)).toEqual([{ light: 3, medium: 8, heavy: 15 }[e.severity as 'light']])
    expect(r.pending).toEqual([])
    expect(JSON.stringify(r.brief)).toMatch(/嚴重程度：(輕微|中等|嚴重)/)
  })
})

describe('拒絕的後果（08 §4.5；INV-65）', () => {
  it('升級被拒絕：檔位依文化；中重檔冷處理讓 shiftTerms 的倍率 < 1、加壓力；職位不變；冷處理會過期', () => {
    const { s } = stage()
    join(s, 'org_a', 'streamer', 'ct_a1')
    const req = run(s, cmd('ui', 'stub_poke', { org: 'org_a', entry: 'dinner' })).pending[0]!
    expect(req.title).toBe('陪客戶吃飯')
    expect(req.consequences.join('\n')).toContain('拒絕的話：')
    const r = run(s, cmd('ui', 'answer', { requestId: req.id, answer: 'decline' }))
    const level = levelOf(q(s, 'organization.culture', 'org_a'))
    expect(level).not.toBe('light')
    const d = evs(s, 'org_declined')[0]!.payload as any
    expect(d.level).toBe(level)
    const want = level === 'medium' ? { factor: 0.85, stress: 5 } : { factor: 0.7, stress: 10 }
    expect(stress(s)).toEqual([want.stress])
    const terms = gather(s, 'shiftTerms', q(s, 'occupation.jobs')[0])
    expect(terms).toEqual([expect.objectContaining({ factor: want.factor })])
    expect(r.hooks.map((h) => h.ai).join('\n')).toContain('陪客戶吃飯')
    expect(q(s, 'organization.memberOf', 'org_a')).toMatchObject({ position: 'streamer', contract: 'ct_a1' })
    expect(offers(s)).toEqual([])
    run(s, cmd('ui', 'wait', { minutes: 15 * DAY }))
    expect(gather(s, 'shiftTerms', q(s, 'occupation.jobs')[0])).toEqual([])
  })

  it('保護力高、剝削度低：輕檔，只有一句話', () => {
    const { s } = stage({ start: 'g_room_c' })
    join(s, 'org_c', 'streamer', 'ct_c1')
    const req = run(s, cmd('ui', 'stub_poke', { org: 'org_c', entry: 'overtime' })).pending[0]!
    const r = run(s, cmd('ui', 'answer', { requestId: req.id, answer: 'decline' }))
    expect((evs(s, 'org_declined')[0]!.payload as any).level).toBe('light')
    expect(r.facts.join('\n')).toContain('對方說不想做就算了')
    expect(stress(s)).toEqual([])
    expect(gather(s, 'shiftTerms', q(s, 'occupation.jobs')[0])).toEqual([])
  })

  it('推掉機會：沒有後果', () => {
    const { s } = stage()
    join(s, 'org_a', 'assistant', 'ct_a1')
    const req = run(s, cmd('ui', 'stub_poke', { org: 'org_a', entry: 'sub' })).pending[0]!
    // 使用者決定 3：機會的確認卡也寫「拒絕的話」，讓玩家兩邊都看得到
    expect(req.consequences).toContain('拒絕的話：這次就算了')
    const r = run(s, cmd('ui', 'answer', { requestId: req.id, answer: 'decline' }))
    expect((evs(s, 'org_declined')[0]!.payload as any).level).toBe('none')
    expect(r.facts.join('\n')).toContain('推掉了：頂班上播')
    expect(stress(s)).toEqual([])
  })

  it('沒有回答（作廢）＝周旋：沒有 org_declined', async () => {
    const { s } = stage()
    join(s, 'org_a', 'streamer', 'ct_a1')
    await runTurn(s, '', { commands: [{ type: 'stub_poke', params: { org: 'org_a', entry: 'dinner' } }] })
    expect(s.state.pending.length).toBe(1)
    await runTurn(s, '我先去洗手間')
    expect(evs(s, 'confirmation_expired').length).toBe(1)
    expect(evs(s, 'org_declined').length).toBe(0)
    expect(stress(s)).toEqual([])
  })

  it('系統直接送的 org_ask（不是玩家操作引起的）：拒絕，不建立請求', () => {
    const { s } = stage()
    join(s, 'org_a', 'streamer', 'ct_a1')
    const r = run(s, cmd('system', 'org_ask', { org: 'org_a', entry: 'dinner' }))
    expect(r.rejected.length).toBe(1)
    expect(s.state.pending).toEqual([])
    expect(evs(s, 'org_accepted').length).toBe(0)
  })
})

describe('change_position、leave_job（重大決定）', () => {
  it('只換名稱（敘事的升遷）：直接改；職業沿用；不送邀約', () => {
    const { s } = stage()
    join(s, 'org_a', 'assistant', 'ct_a1')
    const r = run(s, cmd('ui', 'change_position', { org: 'org_a', title: '資深助理' }))
    expect(r.rejected).toEqual([])
    expect(q(s, 'organization.memberOf', 'org_a')).toMatchObject({ title: '資深助理', occupation: 'o_assist' })
    expect(offers(s)).toEqual([])
  })

  it('換到要簽別份合約的職位：送邀約，職位在簽約時才改；萃取送的照記（ADR 0068），系統與導演不行', () => {
    const { s } = stage()
    join(s, 'org_a', 'assistant', 'ct_a1')
    for (const source of ['system', 'director']) run(s, cmd(source, 'change_position', { org: 'org_a', position: 'streamer' }))
    expect(offers(s)).toEqual([])
    const r = run(s, cmd('extraction', 'change_position', { org: 'org_a', position: '主播' }))
    expect(r.rejected).toEqual([])
    expect(offers(s)).toEqual([expect.objectContaining({ template: 't_stream', position: 'streamer' })])
    expect(q(s, 'organization.memberOf', 'org_a').position).toBe('assistant')
  })

  it('離職：有生效中的合約要先解約；沒有合約的直接離開；不是成員被拒絕', () => {
    const { s } = stage()
    join(s, 'org_a', 'assistant', 'ct_a1')
    expect(run(s, cmd('ui', 'leave_job', { org: 'org_a' })).rejected.join('\n')).toContain('和測試工作室甲還有合約：要先解約')
    run(s, cmd('system', 'stub_end', { id: 'ct_a1', reason: 'player' }))
    expect(run(s, cmd('ui', 'leave_job', { org: 'org_a' })).rejected.join('\n')).toContain('主角不在測試工作室甲工作')
    s.state.locationId = 'g_room_d'
    run(s, cmd('ui', 'apply_job', {}))
    expect(run(s, cmd('ui', 'leave_job', { org: 'org_d' })).rejected).toEqual([])
    expect(q(s, 'organization.memberOf', 'org_d')).toBeNull()
  })
})

describe('萃取提示（M5 修正批）', () => {
  it('note_impression、note_insight 有例句，寫明第一次走進組織、被拒絕後的對待、同事私下說的事都該記', () => {
    const text = organizationModule.extraction!.map((x) => x.text).join('\n')
    expect(text).toContain('例：')
    expect(text).toContain('第一次走進一個組織')
    expect(text).toContain('被拒絕後受到的對待')
    expect(text).toContain('同事私下說的事')
  })
})

describe('印象、看穿、prompt 不含數值（INV-66）', () => {
  it('上班慢慢看穿（後台加倍）；note_insight +10；印象可以寫', async () => {
    const { s } = stage()
    join(s, 'org_a', 'assistant', 'ct_a1')
    await runAction(s, 'occupation.work')
    const t = q(s, 'organization.culture', 'org_a').transparency
    expect(q(s, 'organization.view', 'org_a').revealed).toBe(Math.max(1, Math.round(4 * (0.5 + t / 100) * 2)))
    const before = q(s, 'organization.view', 'org_a').revealed
    expect(run(s, cmd('ui', 'note_insight', { org: 'org_a' })).rejected.length).toBe(1)
    run(s, cmd('extraction', 'note_insight', { org: 'org_a', note: '看到前輩被扣錢' }))
    expect(q(s, 'organization.view', 'org_a').revealed).toBe(before + 10)
    run(s, cmd('intent', 'note_impression', { org: 'org_a', text: '表面很溫暖' }))
    expect(q(s, 'organization.view', 'org_a').impression).toBe('表面很溫暖')
  })

  it('半小時一段一段上，看穿的速度和一次上完一樣', () => {
    const { s } = stage()
    join(s, 'org_a', 'assistant', 'ct_a1')
    const t = q(s, 'organization.culture', 'org_a').transparency
    const want = (hours: number) => Math.round(hours * (0.5 + t / 100) * 2)
    for (let half = 1; half <= 8; half++) {
      expect(run(s, cmd('system', 'work_shift', { minutes: 30 })).rejected).toEqual([])
      expect(q(s, 'organization.view', 'org_a').revealed, `${half} 段`).toBe(want(half / 2))
    }
  })

  it('看穿之前寫表層氛圍；到門檻之後寫真實的氛圍與業務；prompt 與面板都不寫文化的數值', () => {
    const { s } = stage()
    join(s, 'org_a', 'assistant', 'ct_a1')
    let p = prompt(s)
    expect(p).toContain('測試工作室甲')
    expect(p).toContain('像一家人')
    expect(p).not.toContain('經營客戶關係')
    expect(p).toContain('不准私下聯絡客戶')
    for (let i = 0; i < 5; i++) run(s, cmd('system', 'note_insight', { org: 'org_a' }))
    expect(q(s, 'organization.view', 'org_a').seenThrough).toBe(true)
    p = prompt(s)
    expect(p).toContain('溫暖底下是控制')
    expect(p).toContain('經營客戶關係')
    const panels = JSON.stringify(s.kernel.panels(moduleCtx(s)).filter((x) => x.module === 'organization'))
    for (const text of [p, panels]) {
      for (const word of ['剝削', '透明度', '保護力', '內部關係', 'pressure', 'exploitation']) expect(text).not.toContain(word)
    }
    expect(panels).not.toContain('"meter"')
  })
})
