// M5 舞台的整合測試（dev/work/M5-wiring.md；附錄 C 階段 6；M5-overview §11）：魔都迷途的世界包與 lustincity.modules（登錄後的十二個題材模組）、假 AI。
// （已由 M5-wiring 登錄，從 pending 移入主套件。）

import { describe, expect, it } from 'vitest'
import { MINUTES_PER_DAY } from '../src/kernel'
import { mapView, runTravel } from '../src/pipeline/map'
import { availableActions, runAction } from '../src/pipeline/actions'
import { answerCommand } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds/lustincity'
import type { World } from '../src/world/types'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const at = (h: number, m = 0) => h * 60 + m
const DAY = MINUTES_PER_DAY
const STAGE = ['inventory', 'wardrobe', 'body', 'economy', 'relations', 'access', 'hours', 'encounters', 'occupation', 'contract', 'organization', 'housing']
const XQ = 'org_xingqiao'

type Patch = (w: any) => void

const startAt = (locationId: string, time?: number): Patch => (w) => {
  w.start = { ...w.start, locationId, ...(time !== undefined ? { time } : {}) }
}

/** 銀行卡的餘額（租房要先付的錢） */
const bank = (amount: number): Patch => (w) => {
  const eco = w.start.modules.economy
  w.start.modules = { ...w.start.modules, economy: { ...eco, accounts: eco.accounts.map((a: any) => (a.id === 'bank' ? { ...a, balance: amount } : a)) } }
}

/** 組織事件只留一個（機率 1），其他的機率 0；null：都不擲 */
const onlyEvent = (id: string | null): Patch => (w) => {
  const org = structuredClone(w.modules.organization)
  for (const e of org.events) e.chance = e.id === id ? 1 : 0
  w.modules = { ...w.modules, organization: org }
}

const noEncounters: Patch = (w) => {
  const enc = structuredClone(w.modules.encounters)
  for (const t of enc.tables) t.chance = 0
  w.modules = { ...w.modules, encounters: enc }
}

function stage(...patches: Patch[]) {
  const next: { intent: unknown[] } = { intent: [] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    for (const p of patches) p(x)
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '直播間的補光燈一直亮著。'.repeat(3),
      extraction: '{"narrativeLine":"在工作室","facts":[],"commands":[]}',
    },
    lustincity.modules,
    { world },
  )
  const play = (intent: unknown[] = [], input = '繼續') => {
    next.intent = [...intent]
    return runTurn(s, input)
  }
  /** 介面送的指令（按鈕、確認卡） */
  const ui = (...commands: { type: string; params?: Record<string, unknown> }[]) => runTurn(s, '', { commands })
  const count = (task: string) => fake.calls.filter((c) => c.task === task).length
  return { s, play, ui, count }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const node = (s: Session, id: string) => (mapView(s) as any[]).find((n) => n.id === id)
const sys = (s: Session, type: string, params: Record<string, unknown>) => resolveCommands(s, [any({ id: `sys.${type}.${s.state.nextSeq}`, type, params, source: 'system', tier: 2 })], { ambient: false })
const waitUi = (s: Session, minutes: number) => resolveCommands(s, [any({ id: `ui.wait.${s.state.nextSeq}`, type: 'wait', params: { minutes }, source: 'ui', tier: 1 })], { ambient: false })

/** 系統送某個職位的邀約、介面簽下（直接進到那個職位） */
async function hire(x: ReturnType<typeof stage>, position: 'assistant' | 'streamer') {
  const o = q(x.s, 'organization.get', XQ)
  const p = o.positions.find((y: any) => y.id === position)
  sys(x.s, 'offer_contract', { template: p.contract, party: XQ, partyName: o.name, position, positionTitle: p.title, terms: q(x.s, 'organization.terms', XQ) })
  const offer = q(x.s, 'contract.offers').find((y: any) => y.party === XQ)
  const r = await x.ui({ type: 'sign_contract', params: { offer: offer.id } })
  expect(r.rejected).toEqual([])
  expect(q(x.s, 'organization.memberOf', XQ).position).toBe(position)
}

describe('M5 舞台（魔都迷途）', () => {
  it('載入十二個題材模組；資料沒有問題；開局有老小區的租約與住處', () => {
    const ids = lustincity.modules.map((m) => m.id)
    for (const id of STAGE) expect(ids, id).toContain(id)
    const { s } = stage()
    expect(s.kernel.dataProblems(s.world)).toEqual([])
    expect(q(s, 'housing.homes')).toEqual(['old_compound'])
    expect(q(s, 'contract.get', 'lease_home')).toMatchObject({ status: 'active', kind: 'lease', subject: 'old_compound' })
  })

  it('附錄 C（一）：同原型的兩間工作室，文化、工作人員、合約條件都不同', () => {
    const { s } = stage()
    expect(q(s, 'organization.culture', XQ)).not.toEqual(q(s, 'organization.culture', 'org_studio_b'))
    expect(q(s, 'organization.staff', XQ).length).toBe(7)
    expect(q(s, 'organization.staff', 'org_studio_b').length).toBe(2)
    const a = q(s, 'contract.preview', 'streamer_standard', q(s, 'organization.terms', XQ))
    const b = q(s, 'contract.preview', 'streamer_standard', q(s, 'organization.terms', 'org_studio_b'))
    const terms = (p: any) => p.clauses.filter((c: any) => ['revenue_share', 'penalty', 'debt_offset'].includes(c.type)).map((c: any) => c.params)
    expect(terms(a)).not.toEqual(terms(b))
  })

  it('上班是安靜的一輪（決定 D3）', async () => {
    const x = stage(startAt('fsic_15f_studio', at(19)), onlyEvent(null), noEncounters)
    await hire(x, 'assistant')
    const n = x.count('narration')
    const r = await runAction(x.s, 'occupation.work')
    expect(r.quiet).toBe(true)
    expect(x.count('narration')).toBe(n)
    expect(evs(x.s, 'shift_worked')[0]!.payload).toMatchObject({ org: XQ, position: 'assistant', workplace: 'fsic_15f_studio' })
  })

  it('附錄 C（二）：應徵 → 助理 → 頂班打斷 → 確認 → 細讀 → 簽主播約 → 以主播上班，分成照合約', async () => {
    const x = stage(startAt('fsic_15f_studio', at(19)), onlyEvent('substitute_stream'), noEncounters)
    const { s } = x
    // 應徵（按鈕）→ 助理約的邀約 → 簽字
    expect(availableActions(s).some((a) => a.id === 'organization.apply')).toBe(true)
    await runAction(s, 'organization.apply')
    const assist = q(s, 'contract.offers').find((o: any) => o.party === XQ)
    expect(assist).toMatchObject({ template: 'assistant_basic', position: 'assistant' })
    await x.ui({ type: 'sign_contract', params: { offer: assist.id } })
    const first = q(s, 'organization.memberOf', XQ)
    expect(first.position).toBe('assistant')
    // 上班被頂班打斷 → 確認請求
    const r = await runAction(s, 'occupation.work')
    expect(evs(s, 'shift_interrupted')[0]!.payload).toMatchObject({ module: 'organization', entry: 'substitute_stream' })
    expect(r.pending.length).toBe(1)
    await x.ui(answerCommand(r.pending[0]!.id, 'confirm'))
    const stream = q(s, 'contract.offers').find((o: any) => o.template === 'streamer_standard')
    expect(stream).toMatchObject({ party: XQ, position: 'streamer' })
    expect(q(s, 'organization.memberOf', XQ).position).toBe('assistant')
    // 細讀 → 簽字（換約）
    await x.ui({ type: 'read_contract', params: { target: stream.id } })
    expect(q(s, 'contract.view', stream.id).folded).toBe(0)
    await x.ui({ type: 'sign_contract', params: { offer: stream.id } })
    expect(q(s, 'contract.get', first.contract)).toMatchObject({ status: 'ended', endReason: 'replaced' })
    const now = q(s, 'organization.memberOf', XQ)
    expect(now.position).toBe('streamer')
    const signed = q(s, 'contract.get', now.contract)
    // 以主播上班：分成照合約第 3.1 條
    const w = await runAction(s, 'occupation.work')
    expect(w.rejected).toEqual([])
    const shift = evs(s, 'shift_worked').at(-1)!.payload as any
    expect(shift).toMatchObject({ position: 'streamer', contract: signed.id })
    expect(shift.share).toBe(signed.clauses.find((c: any) => c.number === '3.1').params.share)
  })

  it('附錄 C（三）：簽主播約後等 60 天：第 6.3 條生效，事實與鉤子；介面的檢視攤開', async () => {
    const x = stage(startAt('fsic_15f_studio', at(19)), onlyEvent(null), noEncounters)
    await hire(x, 'streamer')
    const id = q(x.s, 'organization.memberOf', XQ).contract
    expect(q(x.s, 'contract.view', id).clauses.map((c: any) => c.number)).not.toContain('6.3')
    const r = waitUi(x.s, 60 * DAY)
    const t = evs(x.s, 'clause_triggered').find((e) => (e.payload as any).number === '6.3')
    expect(t).toBeDefined()
    expect(r.facts.join('\n')).toContain('第 6.3 條生效')
    expect(r.hooks.map((h) => h.ai).join('\n')).toContain(String((t!.payload as any).text))
    expect(q(x.s, 'contract.view', id).clauses.find((c: any) => c.number === '6.3').triggered).toBeTruthy()
  })

  it('附錄 C（四）：飯局被拒絕 → 之後的班收入倍率 < 1；職位、合約不變；沒有接受', async () => {
    const x = stage(startAt('fsic_15f_studio', at(19)), onlyEvent('patron_dinner'), noEncounters)
    await hire(x, 'streamer')
    const before = q(x.s, 'organization.memberOf', XQ)
    const r = await runAction(x.s, 'occupation.work')
    expect(r.pending.length).toBe(1)
    await x.ui(answerCommand(r.pending[0]!.id, 'decline'))
    expect(['medium', 'heavy']).toContain((evs(x.s, 'org_declined')[0]!.payload as any).level)
    waitUi(x.s, DAY)
    await runAction(x.s, 'occupation.work')
    expect((evs(x.s, 'shift_worked').at(-1)!.payload as any).factor).toBeLessThan(1)
    expect(q(x.s, 'organization.memberOf', XQ)).toMatchObject({ position: before.position, contract: before.contract })
    expect(evs(x.s, 'org_accepted')).toEqual([])
  })

  it('附錄 C（四）：不回答 → 作廢，沒有後果', async () => {
    const x = stage(startAt('fsic_15f_studio', at(19)), onlyEvent('patron_dinner'), noEncounters)
    await hire(x, 'streamer')
    await runAction(x.s, 'occupation.work')
    expect(x.s.state.pending.length).toBe(1)
    await x.play([], '我先去補個妝')
    expect(evs(x.s, 'confirmation_expired').length).toBe(1)
    expect(evs(x.s, 'org_declined')).toEqual([])
  })

  it('員工例外：白天的星橋，成員通過、不是成員被擋（決定 D16）', async () => {
    const out = stage(startAt('fsic_15f', at(10)), onlyEvent(null), noEncounters)
    expect(node(out.s, 'fsic_15f_studio').disabled).toMatch(/到達時沒開/)
    const x = stage(startAt('fsic_15f', at(10)), onlyEvent(null), noEncounters)
    await hire(x, 'assistant')
    expect(node(x.s, 'fsic_15f_studio').disabled).toBeNull()
    expect(node(x.s, 'fsic_15f_studio').notes.map((n: any) => n.text).join('\n')).toContain('營業時間外')
    await runTravel(x.s, 'fsic_15f_studio')
    expect(x.s.state.locationId).toBe('fsic_15f_studio')
  })

  it('租下 2307：看房 → 簽約 → 住戶卡（能自己上 23F）、月租、收納；老小區仍是住處', async () => {
    const x = stage(startAt('fsic_2307', at(10)), bank(100000), onlyEvent(null), noEncounters)
    const { s } = x
    await runAction(s, 'housing.rent')
    const offer = q(s, 'contract.offers').find((o: any) => o.subject === 'fsic_2307')
    expect(offer.template).toBe('lease_2307')
    await x.ui({ type: 'sign_contract', params: { offer: offer.id } })
    expect(q(s, 'housing.homes')).toEqual(['old_compound', 'fsic_2307'])
    const lease = q(s, 'contract.contracts').find((c: any) => c.subject === 'fsic_2307')
    expect(any(s.state.modules.economy).expenses.some((e: any) => e.ref === lease.id && e.locked)).toBe(true)
    expect(q(s, 'inventory.items').some((i: any) => i.def === 'card_resident' && i.ref === lease.id)).toBe(true)
    expect(q(s, 'inventory.containers').filter((c: any) => c.location === 'fsic_2307').length).toBeGreaterThanOrEqual(2)
    await runTravel(s, 'fsic_1f')
    expect(node(s, 'fsic_23f').disabled).toBeNull()
    await runTravel(s, 'fsic_23f')
    expect(s.state.locationId).toBe('fsic_23f')
  })

  it('退掉老小區（開局的租約 lease_home）：房租停、住處只剩 2307；2307 的月租照扣、名稱不露地點 id（M5 必修-1、WB-01）', async () => {
    const x = stage(startAt('fsic_2307', at(10)), bank(100000), onlyEvent(null), noEncounters)
    const { s } = x
    const eco = () => any(s.state.modules.economy).expenses as any[]
    expect(eco().some((e) => e.ref === 'lease_home' && e.locked)).toBe(true)
    await runAction(s, 'housing.rent')
    const offer = q(s, 'contract.offers').find((o: any) => o.subject === 'fsic_2307')
    await x.ui({ type: 'sign_contract', params: { offer: offer.id } })
    const lease = q(s, 'contract.contracts').find((c: any) => c.subject === 'fsic_2307')
    const r = await x.ui({ type: 'terminate_contract', params: { contract: 'lease_home' } })
    expect(r.rejected).toEqual([])
    expect(q(s, 'contract.get', 'lease_home')).toMatchObject({ status: 'ended', endReason: 'player' })
    expect(eco().some((e) => e.ref === 'lease_home')).toBe(false)
    expect(q(s, 'housing.homes')).toEqual(['fsic_2307'])
    // 新租約的月租還在，名稱不帶地點 id
    const rent = eco().find((e) => e.ref === lease.id)
    expect(rent).toBeDefined()
    expect(rent.name).not.toMatch(/fsic_/)
  })

  it('顧明遠能帶主角上居住層（決定 D12）', async () => {
    const x = stage(startAt('fsic_1f', at(10)), onlyEvent(null), noEncounters)
    const r = await x.play([{ type: 'move', params: { to: 'fsic_23f', with: ['manager_gu'] } }], '和顧明遠一起上樓')
    expect(r.rejected).toEqual([])
    expect(x.s.state.locationId).toBe('fsic_23f')
  })

  it('存讀檔、每個分支都能重播', async () => {
    const x = stage(startAt('fsic_15f_studio', at(19)), onlyEvent(null), noEncounters)
    await hire(x, 'assistant')
    await runAction(x.s, 'occupation.work')
    await x.play()
    const loaded = saveAndLoad(x.s)
    expect(coreOf(loaded.state)).toEqual(coreOf(x.s.state))
    eachBranchReplays(x.s)
  })
})
