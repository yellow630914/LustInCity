// M5-contract 的驗收測試（dev/work/M5-contract.md；06 章 §6；08 章 §5.4–5.5；01 章 §3.6；ADR 0042 §2、§5、§6；INV-61、INV-62、INV-63）。
// 測試自己帶合約範本（world.modules.contract）；錢用真的 economy（開局改成一個銀行帳戶、沒有固定支出，金額才好算），
// body 用替身（modify_stamina、modify_stress 記下來），上班用替身（x.shifts 發 shift_worked；這裡沒有載入 occupation）。
// 型別上用 any 存取。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import { MINUTES_PER_DAY } from '../src/kernel'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { answerCommand } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { contractModule } from '../src/modules/common/contract'
import { stateLines } from '../src/modules/common/contract/present'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = MINUTES_PER_DAY

const T_JOB = {
  id: 't_job',
  kind: 'employment',
  title: '測試主播合約',
  readMinutes: 30,
  clauses: [
    { number: '3.1', type: 'revenue_share', text: '乙方分得直播流水的 {share%}', params: { share: [0.4, 0.2] } },
    { number: '4.2', type: 'min_hours', text: '乙方每月直播不少於 {hours} 小時', params: { hours: 10 } },
    { number: '4.3', type: 'guarantee', text: '時數達標時保底 {amount} 元', params: { amount: 3000 } },
    { number: '6.3', text: '甲方有權安排乙方參與商務活動', hidden: true, trigger: { afterDays: [30, 40], text: '公司開始安排商務飯局', stress: 5 } },
    { number: '7.1', type: 'debt_offset', text: '甲方前期投入 {total} 元，每月從乙方收入扣回 {monthly} 元', params: { total: 3000, monthly: 1000 } },
    { number: '9.2', type: 'penalty', text: '乙方單方解約須賠償 {amount} 元', params: { amount: [10000, 30000] }, hidden: 60 },
  ],
}
const T_JOB2 = {
  id: 't_job2',
  kind: 'employment',
  title: '測試主播合約（續）',
  clauses: [
    { number: '1', type: 'revenue_share', text: '乙方分得 {share%}', params: { share: 0.5 } },
    { number: '2', type: 'debt_offset', text: '新的前期投入 {total} 元，每月扣 {monthly} 元', params: { total: 500, monthly: 500 } },
  ],
}
const T_LEASE = {
  id: 't_lease',
  kind: 'lease',
  title: '測試租約',
  clauses: [
    { number: '1', type: 'rent', text: '月租 {amount} 元，先付 {prepay} 個月', params: { amount: 2000, prepay: 3 } },
    { number: '2', type: 'deposit', text: '押金 {amount} 元', params: { amount: 2000 } },
  ],
}
const T_FEE = { id: 't_fee', kind: 'service', title: '測試服務約', clauses: [{ number: '1', type: 'fee', text: '簽約費 {amount} 元', params: { amount: 500 } }] }
const START = { contracts: [{ id: 'lease_home', template: 't_lease', party: 'landlord_x', partyName: '測試房東', subject: 'home_x' }] }

/** body 的替身：精力與壓力的變化記下來 */
const bodyStub: GameModule = any({
  id: 'body',
  name: '身體替身',
  tier: 'common',
  initState: () => ({ stamina: [] as number[], stress: [] as number[] }),
  events: {
    stub_stamina: (st: any, e: any) => void st.modules.body.stamina.push(e.payload.delta),
    stub_stress: (st: any, e: any) => void st.modules.body.stress.push(e.payload.delta),
  },
  commands: [
    { type: 'modify_stamina', tier: 2, description: '精力', sources: ['intent', 'extraction', 'system', 'director'], params: { delta: '', reason: '' }, resolve: (ctx: any, c: any) => void ctx.emit('stub_stamina', { delta: Number(c.params.delta) }) },
    { type: 'modify_stress', tier: 2, description: '壓力', sources: ['intent', 'extraction', 'system', 'director'], params: { delta: '', reason: '' }, resolve: (ctx: any, c: any) => void ctx.emit('stub_stress', { delta: Number(c.params.delta) }) },
  ],
  queries: { stamina: () => ({ value: 100, max: 100 }) },
})

/** 上班的替身：系統送 stub_shift → shift_worked（payload 照 occupation 的約定） */
const shiftStub: GameModule = any({
  id: 'x.shifts',
  name: '上班替身',
  tier: 'common',
  events: { shift_worked: () => {} },
  commands: [
    {
      type: 'stub_shift',
      tier: 2,
      description: '上了一班',
      sources: ['system'],
      params: { contract: '', minutes: '', pay: '', period: '' },
      resolve: (ctx: any, c: any) =>
        void ctx.emit('shift_worked', { job: 'j1', contract: c.params.contract, occupation: 'o1', title: '主播', workplace: 'w1', minutes: Number(c.params.minutes), pay: Number(c.params.pay), revenue: 0, share: 0, factor: 1, stamina: 0, day: 0, ...(c.params.period === undefined ? {} : { period: Number(c.params.period) }) }),
    },
  ],
})

/** 對 party 的內情（contractInsight） */
const insightStub = (party: string): GameModule => any({ id: 'x.insight', name: '內情替身', tier: 'common', contributes: { contractInsight: (_ctx: unknown, p: string) => (p === party ? { why: '在這裡待過' } : null) } })

let n = 0
const cmd = (source: string, type: string, params: Record<string, unknown>, extra: Record<string, unknown> = {}) => any({ id: `${source}.${type}.${++n}`, type, params, source, tier: source === 'ui' ? 1 : 2, ...extra })
const run = (s: Session, ...cmds: unknown[]) => resolveCommands(s, cmds as any, { ambient: false })
const wait = (s: Session, minutes: number) => run(s, cmd('ui', 'wait', { minutes }))
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const eco = (s: Session) => any(s.state.modules.economy)
const total = (s: Session) => eco(s).accounts.reduce((a: number, x: any) => a + x.balance, 0)
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const types = (r: { events: { type: string }[] }) => r.events.map((e) => e.type)
const NONE = '{"commands":[]}'
const JOB_OFFER = { template: 't_job', party: 'org_x', partyName: '測試公司', position: 'streamer', positionTitle: '主播', terms: { tilt: 0.5, transparency: 50 } }

function stage(o: { money?: number; more?: GameModule[]; intent?: string; cash?: boolean } = {}) {
  const world = (w: World): World =>
    any({
      ...w,
      modules: { ...(w.modules ?? {}), contract: { templates: [T_JOB, T_JOB2, T_LEASE, T_FEE] } },
      start: { ...w.start, modules: { ...(w.start?.modules ?? {}), contract: START, economy: { accounts: [...(o.cash ? [{ id: 'cash', name: '現金', kind: 'cash', balance: 0 }] : []), { id: 'bank', name: '銀行卡', kind: 'bank', balance: o.money ?? 100000 }], expenses: [], lifestyle: {} } } },
    })
  const { session: s, fake } = testSession(
    { intent: o.intent ? inSequence(o.intent, NONE) : NONE, narration: '她把合約翻到最後一頁。'.repeat(3), extraction: '{}' },
    [economyModule, bodyStub, shiftStub, ...(o.more ?? []), contractModule as GameModule],
    { world },
  )
  return { s, fake }
}

/** 系統送一份邀約，回傳邀約 */
function offer(s: Session, params: Record<string, unknown> = JOB_OFFER) {
  const r = run(s, cmd('system', 'offer_contract', params))
  expect(r.rejected).toEqual([])
  return q(s, 'contract.offers').at(-1)
}

/** 介面簽約，回傳合約 */
function sign(s: Session, of: any) {
  const r = run(s, cmd('ui', 'sign_contract', { offer: of.id }))
  expect(r.rejected).toEqual([])
  return q(s, 'contract.get', any(evs(s, 'contract_signed').at(-1)!.payload).contract.id)
}

const clause = (x: any, number: string) => x.clauses.find((c: any) => c.number === number)

describe('邀約：參數照 tilt 內插、隱藏照透明度（INV-62）', () => {
  it('系統送：條文換好參數；分成 30%、違約金 20,000（透明度 50 < 60 → 隱藏）；6.3 一律隱藏', () => {
    const { s } = stage()
    const r = run(s, cmd('system', 'offer_contract', JOB_OFFER))
    expect(types(r)).toContain('offer_made')
    expect(r.facts.join('\n')).toContain('測試公司提出測試主播合約')
    const of = q(s, 'contract.offers')[0]
    expect(of.id).toMatch(/^of/)
    expect(clause(of, '3.1').params.share).toBe(0.3)
    expect(clause(of, '3.1').text).toContain('30%')
    expect(clause(of, '3.1').hidden).toBe(false)
    expect(clause(of, '9.2').params.amount).toBe(20000)
    expect(clause(of, '9.2').text).toContain('20,000')
    expect(clause(of, '9.2').hidden).toBe(true)
    expect(clause(of, '6.3').hidden).toBe(true)
    expect(of.expires - of.at).toBe(3 * DAY)
  })

  it('透明度高於門檻時違約金看得到；沒有 terms：tilt 0.5、透明度 100', () => {
    const { s } = stage()
    expect(clause(offer(s, { ...JOB_OFFER, terms: { tilt: 0.5, transparency: 80 } }), '9.2').hidden).toBe(false)
    const plain = offer(s, { template: 't_job', party: 'org_y' })
    expect(clause(plain, '9.2').hidden).toBe(false)
    expect(clause(plain, '3.1').params.share).toBe(0.3)
  })

  it('tilt 0 → 範圍的第一個；1 → 第二個；超出範圍夾值（不拒絕）', () => {
    const { s } = stage()
    expect(clause(offer(s, { template: 't_job', party: 'p0', terms: { tilt: 0 } }), '3.1').params.share).toBe(0.4)
    expect(clause(offer(s, { template: 't_job', party: 'p1', terms: { tilt: 1 } }), '3.1').params.share).toBe(0.2)
    expect(clause(offer(s, { template: 't_job', party: 'p5', terms: { tilt: 5 } }), '9.2').params.amount).toBe(30000)
  })

  it('意圖解析、萃取不能送邀約；範本不存在；同一份邀約不能送兩次', () => {
    const { s } = stage()
    expect(run(s, cmd('intent', 'offer_contract', JOB_OFFER)).rejected.length).toBe(1)
    expect(run(s, cmd('extraction', 'offer_contract', JOB_OFFER)).rejected.length).toBe(1)
    expect(run(s, cmd('system', 'offer_contract', { template: 'nope', party: 'x' })).rejected.join('\n')).toContain('沒有這個合約範本')
    offer(s)
    expect(run(s, cmd('system', 'offer_contract', JOB_OFFER)).rejected.join('\n')).toContain('已經有這份邀約')
    expect(q(s, 'contract.offers').length).toBe(1)
  })

  it('過期：沒有回覆的邀約在期限後消失（offer_expired），沒有其他後果', () => {
    const { s } = stage()
    offer(s, { ...JOB_OFFER, days: 1 })
    wait(s, 2 * DAY)
    expect(q(s, 'contract.offers')).toEqual([])
    expect(evs(s, 'offer_expired').length).toBe(1)
    expect(evs(s, 'stub_stress').length).toBe(0)
  })

  it('拒絕邀約：不是重大決定，直接執行；沒有後果', () => {
    const { s } = stage()
    const of = offer(s)
    const r = run(s, cmd('intent', 'decline_offer', { offer: of.id }))
    expect(r.rejected).toEqual([])
    expect(types(r)).toContain('offer_declined')
    expect(q(s, 'contract.offers')).toEqual([])
  })
})

describe('看得到的條款（INV-63）', () => {
  it('view 只給沒隱藏的條款與摺疊數；文字不含隱藏的內容', () => {
    const { s } = stage()
    const of = offer(s)
    const v = q(s, 'contract.view', of.id)
    expect(v.status).toBe('offer')
    expect(v.clauses.map((c: any) => c.number)).toEqual(['3.1', '4.2', '4.3', '7.1'])
    expect(v.folded).toBe(2)
    expect(JSON.stringify(v)).not.toContain('20,000')
    expect(JSON.stringify(v)).not.toContain('商務')
  })

  it('細讀：花 readMinutes、精力 −5、攤開附件（事實列出原本看不到的）；再讀一次被拒絕', () => {
    const { s } = stage()
    const of = offer(s)
    const t0 = s.state.time
    const r = run(s, cmd('ui', 'read_contract', { target: of.id }))
    expect(r.rejected).toEqual([])
    expect(s.state.time).toBe(t0 + 30)
    expect(types(r)).toContain('contract_read')
    expect(any(s.state.modules.body).stamina).toEqual([-5])
    // 細讀那一輪給正文條文全文（原本摺疊的標「附件」），並要求不要自己編條號與內容
    const facts = r.facts.join('\n')
    expect(facts).toContain('條文全文')
    expect(facts).toContain('第 6.3 條（附件）甲方有權安排乙方參與商務活動')
    expect(facts).toContain('第 9.2 條（附件）乙方單方解約須賠償 20,000 元')
    expect(facts).toContain('第 3.1 條乙方分得直播流水的 30%')
    expect(facts).toContain('只寫這些條款，不要自己編條號與內容')
    const v = q(s, 'contract.view', of.id)
    expect(v.folded).toBe(0)
    expect(v.clauses.length).toBe(6)
    expect(run(s, cmd('ui', 'read_contract', { target: '測試主播合約' })).rejected.join('\n')).toContain('已經細讀過了')
  })

  it('收集到 contractInsight(party)：隱藏的條款看得到、標「你見過這條」；別家不受影響', () => {
    const { s } = stage({ more: [insightStub('org_x')] })
    const mine = offer(s)
    const other = offer(s, { ...JOB_OFFER, party: 'org_z' })
    const v = q(s, 'contract.view', mine.id)
    expect(v.folded).toBe(0)
    expect(v.clauses.find((c: any) => c.number === '6.3').seen).toBe(true)
    expect(v.clauses.find((c: any) => c.number === '3.1').seen).toBeFalsy()
    expect(q(s, 'contract.view', other.id).folded).toBe(2)
  })

  it('prompt、面板不含看不到的條文；有「還有 2 條附件沒細讀」', () => {
    const { s } = stage()
    sign(s, offer(s))
    const prompt = s.kernel.promptFragments(moduleCtx(s), 'narration', 'state').map((f) => f.text).join('\n')
    expect(prompt).toContain('測試主播合約')
    expect(prompt).toContain('30%')
    expect(prompt).toContain('還有 2 條附件沒細讀')
    expect(prompt).not.toContain('20,000')
    expect(prompt).not.toContain('商務')
    const panels = JSON.stringify(s.kernel.panels(moduleCtx(s)).filter((p) => p.module === 'contract'))
    expect(panels).toContain('測試主播合約')
    expect(panels).not.toContain('20,000')
    expect(panels).not.toContain('商務')
  })
})

describe('簽約：重大決定（INV-61）', () => {
  it('介面送的直接執行：合約 ct…、邀約拿掉、owed 是墊付總額、觸發日子在 30–40 天之間', () => {
    const { s } = stage()
    const c = sign(s, offer(s))
    expect(c.id).toMatch(/^ct/)
    expect(c.status).toBe('active')
    expect(c.position).toBe('streamer')
    expect(c.owed).toBe(3000)
    expect(q(s, 'contract.offers')).toEqual([])
    const at = clause(c, '6.3').trigger.at
    expect(at).toBeGreaterThanOrEqual(c.signedAt + 30 * DAY)
    expect(at).toBeLessThanOrEqual(c.signedAt + 40 * DAY)
    expect(evs(s, 'contract_signed')[0]!.payload).toMatchObject({ offer: expect.stringMatching(/^of/), replaces: [] })
  })

  it('用名稱也能簽', () => {
    const { s } = stage()
    offer(s)
    expect(run(s, cmd('intent', 'sign_contract', { offer: '測試主播合約' })).rejected).toEqual([])
    expect(q(s, 'contract.active', 'org_x').length).toBe(1)
  })

  it('系統、導演不能簽；萃取寫到的簽約直接簽（ADR 0068）', () => {
    const { s } = stage()
    const of = offer(s)
    run(s, cmd('system', 'sign_contract', { offer: of.id }), cmd('director', 'sign_contract', { offer: of.id }))
    expect(evs(s, 'contract_signed').length).toBe(0)
    expect(q(s, 'contract.offers').length).toBe(1)
    expect(run(s, cmd('extraction', 'sign_contract', { offer: of.id })).rejected).toEqual([])
    expect(evs(s, 'contract_signed').length).toBe(1)
    expect(q(s, 'contract.offers')).toEqual([])
  })

  it('意圖解析標 ask：確認卡只寫看得到的條款與「還有 2 條附件沒細讀」；確認後才簽', async () => {
    const { s } = stage({ intent: '{"commands":[{"type":"sign_contract","params":{"offer":"測試主播合約"},"ask":true}]}' })
    offer(s)
    const r = await runTurn(s, '好像……也行吧')
    expect(r.pending.length).toBe(1)
    const card = r.pending[0]!
    expect(card.title).toContain('測試主播合約')
    const lines = card.consequences.join('\n')
    expect(lines).toContain('30%')
    expect(lines).toContain('每月至少 10 小時')
    expect(lines).toContain('職位：主播')
    expect(lines).toContain('還有 2 條附件沒細讀')
    expect(lines).not.toContain('20,000')
    expect(lines).not.toContain('商務')
    expect(evs(s, 'contract_signed').length).toBe(0)
    await runTurn(s, '', { commands: [answerCommand(card.id, 'confirm')] })
    expect(evs(s, 'contract_signed').length).toBe(1)
  })

  it('一次付清：fee 在簽約時付', () => {
    const { s } = stage()
    const before = total(s)
    sign(s, offer(s, { template: 't_fee', party: 'svc' }))
    expect(total(s)).toBe(before - 500)
  })
})

describe('換約：同一方、同一種、同一個標的', () => {
  it('舊的 replaced、owed 併進新合約；別家的不受影響', () => {
    const { s } = stage()
    const old = sign(s, offer(s))
    const other = sign(s, offer(s, { ...JOB_OFFER, party: 'org_other' }))
    const next = sign(s, offer(s, { template: 't_job2', party: 'org_x', position: 'streamer' }))
    expect(q(s, 'contract.get', old.id)).toMatchObject({ status: 'ended', endReason: 'replaced' })
    expect(next.owed).toBe(3000 + 500)
    expect(q(s, 'contract.get', other.id).status).toBe('active')
    expect(evs(s, 'contract_signed').at(-1)!.payload.replaces).toEqual([old.id])
    const ended = evs(s, 'contract_ended').at(-1)!.payload as any
    expect(ended).toMatchObject({ id: old.id, reason: 'replaced' })
    expect(ended.contract.party).toBe('org_x')
  })
})

describe('租約：先付、鎖住的月租、押金', () => {
  const LEASE = { template: 't_lease', party: 'landlord_y', partyName: '測試房東乙', subject: 'room_y' }

  it('簽約付 2000×3 ＋ 2000；月租是鎖住的固定支出（ref 合約 id、start 在預付之後）', () => {
    const { s } = stage()
    const before = total(s)
    const c = sign(s, offer(s, LEASE))
    expect(total(s)).toBe(before - 8000)
    const ex = eco(s).expenses.find((e: any) => e.ref === c.id)
    expect(ex).toMatchObject({ amount: 2000, locked: true, every: 'month' })
    expect(ex.start).toBe(c.signedAt + 90 * DAY)
  })

  it('錢不夠：「錢不夠：簽約時要先付 ¥8,000」', () => {
    const { s } = stage({ money: 5000 })
    const of = offer(s, LEASE)
    expect(run(s, cmd('ui', 'sign_contract', { offer: of.id })).rejected.join('\n')).toContain('錢不夠：簽約時要先付 ¥8,000')
  })

  it('主角解約（重大決定）：房租停、押金不退', () => {
    const { s } = stage()
    const c = sign(s, offer(s, LEASE))
    const before = total(s)
    const r = run(s, cmd('ui', 'terminate_contract', { contract: c.id }))
    expect(r.rejected).toEqual([])
    expect(eco(s).expenses.find((e: any) => e.ref === c.id)).toBeUndefined()
    expect(total(s)).toBe(before)
    expect(q(s, 'contract.get', c.id)).toMatchObject({ status: 'ended', endReason: 'player' })
  })

  it('對方終止（end_contract，系統）：房租停、押金退；介面不能送', () => {
    const { s } = stage()
    const c = sign(s, offer(s, LEASE))
    expect(run(s, cmd('ui', 'end_contract', { contract: c.id })).rejected.length).toBe(1)
    const before = total(s)
    const r = run(s, cmd('system', 'end_contract', { contract: c.id, note: '房東要收回' }))
    expect(r.rejected).toEqual([])
    expect(total(s)).toBe(before + 2000)
    expect(eco(s).expenses.find((e: any) => e.ref === c.id)).toBeUndefined()
    expect(q(s, 'contract.get', c.id)).toMatchObject({ status: 'ended', endReason: 'party' })
  })

  it('開局的合約：生效中、簽約時間是開局、沒有多扣錢', () => {
    const { s } = stage()
    expect(q(s, 'contract.get', 'lease_home')).toMatchObject({ status: 'active', party: 'landlord_x', subject: 'home_x', signedAt: s.state.time })
    expect(total(s)).toBe(100000)
  })
})

describe('解約：違約金與墊付', () => {
  it('確認卡不列沒看到的違約金、提醒可能還有；解約後照條文結算，付不起的變成逾期帳單', async () => {
    const { s } = stage({ money: 1000, intent: '{"commands":[{"type":"terminate_contract","params":{"contract":"測試主播合約"},"ask":true}]}' })
    const c = sign(s, offer(s))
    const r = await runTurn(s, '要不……不幹了？')
    // 決定 1：確認卡只列看得到的違約金（9.2 透明度 50 < 60 → 隱藏，沒細讀看不到）；提醒可能還有沒細讀的條款
    const lines = r.pending[0]!.consequences.join('\n')
    expect(lines).not.toContain('20,000')
    expect(lines).toContain('3,000')
    expect(lines).toContain('可能還有你沒細讀的條款')
    await runTurn(s, '', { commands: [answerCommand(r.pending[0]!.id, 'confirm')] })
    expect(q(s, 'contract.get', c.id)).toMatchObject({ status: 'ended', endReason: 'player' })
    const bills = eco(s).bills.map((b: any) => b.amount)
    expect(bills).toContain(20000)
    expect(bills).toContain(3000)
    expect(q(s, 'contract.get', c.id).clauses.every((x: any) => x.read)).toBe(true)
  })
})

describe('每天：條款發作', () => {
  it('41 天後 6.3 發作一次：事實、鉤子、壓力 +5、攤開', () => {
    const { s } = stage()
    const c = sign(s, offer(s))
    let facts = ''
    let hooks = ''
    for (let i = 0; i < 41; i++) {
      const r = wait(s, DAY)
      facts += r.facts.join('\n')
      hooks += r.hooks.map((h) => h.ai).join('\n')
    }
    expect(evs(s, 'clause_triggered').length).toBe(1)
    expect(facts).toContain('第 6.3 條生效：公司開始安排商務飯局')
    expect(hooks).toContain('公司開始安排商務飯局')
    expect(any(s.state.modules.body).stress).toContain(5)
    const now = q(s, 'contract.get', c.id)
    expect(clause(now, '6.3').read).toBe(true)
    expect(clause(now, '6.3').triggered).toBeDefined()
    expect(q(s, 'contract.view', c.id).clauses.map((x: any) => x.number)).toContain('6.3')
  })
})

describe('每月：時數、保底、墊付', () => {
  it('簽約當月不算；時數不足不發保底；達標補差額；墊付扣到完', () => {
    const { s } = stage()
    const c = sign(s, offer(s))
    const shift = (minutes: number, pay: number) => run(s, cmd('system', 'stub_shift', { contract: c.id, minutes, pay }))
    // 九月（簽約當月）
    shift(120, 100)
    let r = wait(s, 30 * DAY) // 到 10/1
    expect(evs(s, 'hours_checked').length).toBe(0)
    expect(q(s, 'contract.get', c.id).owed).toBe(2000)
    // 十月：5 小時，不足
    shift(300, 500)
    r = wait(s, 31 * DAY) // 到 11/1
    const oct = evs(s, 'hours_checked').at(-1)!.payload as any
    expect(oct).toMatchObject({ contract: c.id, number: '4.2', minutes: 300, needed: 600, met: false })
    expect(r.hooks.map((h) => h.ai).join('\n')).toContain('時數不足')
    expect(eco(s).ledger.some((t: any) => t.amount > 0 && String(t.what).includes('4.3'))).toBe(false)
    expect(q(s, 'contract.get', c.id).owed).toBe(1000)
    // 十一月：12 小時，達標 → 保底補 3000 − 1000
    shift(720, 1000)
    wait(s, 30 * DAY) // 到 12/1
    expect((evs(s, 'hours_checked').at(-1)!.payload as any).met).toBe(true)
    expect(eco(s).ledger.some((t: any) => t.amount === 2000 && String(t.what).includes('4.3'))).toBe(true)
    expect(q(s, 'contract.get', c.id).owed).toBe(0)
    // 十二月：墊付已經扣完
    wait(s, 31 * DAY)
    expect(evs(s, 'offset_charged').map((e) => (e.payload as any).amount)).toEqual([1000, 1000, 1000])
    eachBranchReplays(s)
  })

  it('直播合約（這間公司有主角的帳號）的保底補差額入銀行帳戶；不是直播的照舊', () => {
    for (const [org, into] of [['org_x', 'bank'], ['org_other', 'cash']] as const) {
      const platform: GameModule = any({ id: 'platform', name: '平台替身', tier: 'common', queries: { accounts: () => [{ org }] } })
      const { s } = stage({ cash: true, more: [platform] })
      const c = sign(s, offer(s))
      wait(s, 30 * DAY)
      run(s, cmd('system', 'stub_shift', { contract: c.id, minutes: 720, pay: 0 }))
      wait(s, 31 * DAY)
      const tx = eco(s).ledger.find((t: any) => String(t.what).includes('4.3'))
      expect(tx.parts, org).toEqual([{ account: into, amount: 3000 }])
    }
  })

  it('意圖解析與萃取看得到條款編號（note_breach 要寫），正文看不到', () => {
    const { s } = stage()
    const c = sign(s, offer(s))
    const k = any(c).clauses.find((x: any) => x.text && !x.hidden)
    const line = (ids: boolean) => stateLines(moduleCtx(s), ids).find((l) => l.startsWith(`合約：${any(c).title}`))!
    expect(line(true)).toContain(`${k.number} ${k.text}`)
    expect(line(false)).toContain(k.text)
    expect(line(false)).not.toContain(`${k.number} ${k.text}`)
  })

  it('那個月有違約紀錄：不發保底', () => {
    const { s } = stage()
    const c = sign(s, offer(s))
    wait(s, 30 * DAY)
    run(s, cmd('system', 'stub_shift', { contract: c.id, minutes: 720, pay: 0 }))
    expect(run(s, cmd('extraction', 'note_breach', { contract: c.id, clause: '6.3', note: '推掉了公司安排的飯局' })).rejected).toEqual([])
    wait(s, 31 * DAY)
    expect(eco(s).ledger.some((t: any) => t.amount > 0 && String(t.what).includes('4.3'))).toBe(false)
  })
})

describe('M5 修正批：合約面板（使用者決定 5）', () => {
  const sections = (s: Session) => any(s.kernel.panels(moduleCtx(s)).filter((p) => p.module === 'contract').flatMap((p) => p.sections ?? []))
  const buttons = (s: Session) => sections(s).flatMap((x: any) => x.rows.flatMap((r: any) => (r.buttons ?? []).map((b: any) => `${x.id}:${b.label}`)))

  it('生效中的合約沒有「解約」按鈕；沒有摺疊條款時連「細讀」也不顯示', () => {
    const { s } = stage()
    sign(s, offer(s)) // 6.3、9.2 摺疊
    expect(buttons(s).join()).toContain('細讀')
    expect(buttons(s).join()).not.toContain('解約')
    run(s, cmd('ui', 'terminate_contract', { contract: 'lease_home' })) // 指令本身還在，給正文（意圖解析）用；只是面板不再有按鈕
    expect(buttons(s).filter((b: string) => b.includes('lease_home'))).toEqual([])
    const { s: s2 } = stage()
    const c = sign(s2, offer(s2))
    run(s2, cmd('ui', 'read_contract', { target: c.id }))
    expect(buttons(s2).filter((b: string) => b.startsWith(`contract:${c.id}`))).toEqual([])
  })

  it('一般邀約：細讀（有摺疊時）、簽字、拒絕；沒有摺疊條款的邀約沒有「細讀」', () => {
    const { s } = stage()
    const of = offer(s)
    expect(buttons(s)).toEqual([`offer:${of.id}:細讀`, `offer:${of.id}:簽字`, `offer:${of.id}:拒絕`])
    run(s, cmd('ui', 'read_contract', { target: of.id }))
    expect(buttons(s)).toEqual([`offer:${of.id}:簽字`, `offer:${of.id}:拒絕`])
    const { s: s2 } = stage()
    const plain = offer(s2, { template: 't_job2', party: 'org_p' })
    expect(buttons(s2)).toEqual([`offer:${plain.id}:簽字`, `offer:${plain.id}:拒絕`])
  })

  it('換約的邀約（會取代現有的合約）沒有「簽字」，面板寫「要換約請在正文裡說」；用文字簽照舊能換', () => {
    const { s } = stage()
    sign(s, offer(s))
    const next = offer(s, { template: 't_job2', party: 'org_x', position: 'streamer' })
    expect(buttons(s)).toContain(`offer:${next.id}:拒絕`)
    expect(buttons(s).filter((b: string) => b.startsWith('offer:'))).not.toContain(`offer:${next.id}:簽字`)
    expect(JSON.stringify(sections(s))).toContain('要換約請在正文裡說')
    // 一般邀約的面板不寫這句
    const { s: s2 } = stage()
    offer(s2)
    expect(JSON.stringify(sections(s2))).not.toContain('要換約請在正文裡說')
    // 正文（意圖解析）說的話照樣能簽
    expect(run(s, cmd('intent', 'sign_contract', { offer: next.id })).rejected).toEqual([])
    expect(any(evs(s, 'contract_signed').at(-1)!.payload).replaces.length).toBe(1)
  })
})

describe('M5 修正批：提示詞與確認卡', () => {
  it('簽約確認卡的標題帶對象；換約時寫出併進來的墊付', async () => {
    const { s } = stage({ intent: '{"commands":[{"type":"sign_contract","params":{"offer":"測試主播合約（續）"},"ask":true}]}' })
    sign(s, offer(s))
    offer(s, { template: 't_job2', party: 'org_x', partyName: '測試公司', position: 'streamer' })
    const r = await runTurn(s, '好像……可以換？')
    const card = r.pending[0]!
    expect(card.title).toBe('簽下測試公司的測試主播合約（續）')
    const lines = card.consequences.join('\n')
    expect(lines).toContain('取代測試主播合約')
    expect(lines).toContain('測試主播合約沒扣完的墊付 ¥3,000 併進這份合約')
  })

  it('意圖解析說明：換約與解約只由正文；多份同名邀約看最後細讀、提到的那份，分不出來就 ask', () => {
    const { s } = stage()
    offer(s)
    const text = s.kernel.promptFragments(moduleCtx(s), 'intent', 'setting').map((f) => f.text).join('\n')
    expect(text).toContain('同名')
    expect(text).toContain('最後細讀')
    expect(text).toContain('分不出就標 ask')
  })

  it('萃取說明：end_contract 只在對方明確說出終止、而且已經生效時才用；不要把條款內容記成事實', () => {
    const text = contractModule.extraction!.map((x) => x.text).join('\n')
    expect(text).toContain('明確說出終止')
    expect(text).toContain('已經生效')
    expect(text).toContain('不要把正文提到的條款內容記成事實')
    expect(text).toContain('條款以合約為準')
  })
})

describe('M5 修正批：合約的小修', () => {
  it('開局的合約（沒有 expense 旗標）解約：end_expense 送出；經濟裡沒有這個 ref 也不被拒絕', () => {
    const { s } = stage()
    const r = run(s, cmd('ui', 'terminate_contract', { contract: 'lease_home' }))
    expect(r.rejected).toEqual([])
    expect(q(s, 'contract.get', 'lease_home')).toMatchObject({ status: 'ended', endReason: 'player' })
  })

  it('開局資料的房租帶 ref 指向開局的合約：解約後房租停（經濟的 ref 與合約 id 對得上）', () => {
    const world = (w: World): World =>
      any({
        ...w,
        modules: { ...(w.modules ?? {}), contract: { templates: [T_LEASE] } },
        start: {
          ...w.start,
          modules: {
            ...(w.start?.modules ?? {}),
            contract: START,
            economy: { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 10000 }], expenses: [{ id: 'rent', name: '房租', amount: 2000, every: 'month', dueDay: 5, account: 'bank', ref: 'lease_home', locked: true }], lifestyle: {} },
          },
        },
      })
    const { session: s } = testSession({ intent: NONE, narration: '她把合約翻到最後一頁。'.repeat(3), extraction: '{}' }, [economyModule, bodyStub, contractModule as GameModule], { world })
    expect(eco(s).expenses.some((e: any) => e.ref === 'lease_home')).toBe(true)
    expect(run(s, cmd('ui', 'terminate_contract', { contract: 'lease_home' })).rejected).toEqual([])
    expect(eco(s).expenses.some((e: any) => e.ref === 'lease_home')).toBe(false)
  })

  it('累計上班時數用 shift_worked.period（開始上班那個月），不是事件時間的月份', () => {
    const { s } = stage()
    const c = sign(s, offer(s))
    run(s, cmd('system', 'stub_shift', { contract: c.id, minutes: 60, pay: 10, period: 7 }))
    run(s, cmd('system', 'stub_shift', { contract: c.id, minutes: 30, pay: 5 })) // 沒有 period：退回事件時間的月份
    const counted = evs(s, 'work_counted').map((e) => (e.payload as any).period)
    expect(counted[0]).toBe(7)
    expect(counted[1]).not.toBe(7)
  })

  it('offer_contract 的 days 超出 1–30 夾值、不拒絕；非整數照舊拒絕', () => {
    const { s } = stage()
    const long = offer(s, { ...JOB_OFFER, days: 45 })
    expect(long.expires - long.at).toBe(30 * DAY)
    const zero = offer(s, { ...JOB_OFFER, party: 'org_z', days: 0 })
    expect(zero.expires - zero.at).toBe(1 * DAY)
    const neg = offer(s, { ...JOB_OFFER, party: 'org_n', days: -3 })
    expect(neg.expires - neg.at).toBe(1 * DAY)
    expect(run(s, cmd('system', 'offer_contract', { ...JOB_OFFER, party: 'org_f', days: 2.5 })).rejected.length).toBe(1)
  })

  it('月租的名稱不露地點 id：查得到地點名稱就帶名稱，查不到不帶', () => {
    const { s } = stage()
    const c = sign(s, offer(s, { template: 't_lease', party: 'landlord_y', partyName: '測試房東乙', subject: 'room_y' }))
    const name = eco(s).expenses.find((e: any) => e.ref === c.id).name
    expect(name).toBe('測試租約月租（測試房東乙）')
    expect(name).not.toContain('room_y')
  })
})

describe('分成給上班用（shiftTerms）；重播與存讀檔', () => {
  it('job.contract 是這份合約時給 share 與理由；別的合約沒有', () => {
    const { s } = stage()
    const c = sign(s, offer(s))
    const got = any(moduleCtx(s)).gather('shiftTerms', { key: 'j1', contract: c.id }).map((x: any) => x.value)
    expect(got).toEqual([expect.objectContaining({ share: 0.3 })])
    expect(got[0].why).toContain('3.1')
    expect(any(moduleCtx(s)).gather('shiftTerms', { key: 'j2', contract: 'ct_nope' }).filter((x: any) => x.value)).toEqual([])
  })

  it('讀檔後合約、條款、觸發日子不變；每一個分支都能重播', () => {
    const { s } = stage()
    const c = sign(s, offer(s))
    const loaded = saveAndLoad(s)
    expect(q(loaded, 'contract.get', c.id)).toEqual(c)
    eachBranchReplays(s)
  })
})
