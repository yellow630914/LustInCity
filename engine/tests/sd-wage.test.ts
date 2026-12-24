// 整局白箱 2026-12-25 §1 第 4 列：正文與介紹人講的時薪與班表蓋過組織職位表（假 AI）。
import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import { MINUTES_PER_DAY } from '../src/kernel'
import type { GameModule } from '../src/kernel/types'
import { availableActions, runAction } from '../src/pipeline/actions'
import { answerCommand, turnChanges, undoChange } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { planDay, runRoutine } from '../src/pipeline/routine'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { reextractTurn, regenerateTurn, rewindTurn, runTurn } from '../src/pipeline/turn'
import { bodyModule } from '../src/modules/common/body'
import { occupationModule } from '../src/modules/common/occupation'
import { lustincity } from '../src/worlds/lustincity'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const at = (day: number, h: number, m = 0) => (day - 1) * MINUTES_PER_DAY + h * 60 + m
const HOME = 'old_compound'
const SHOP = 'shopping_district'
const XQ = 'org_xingqiao'
const STUDIO = 'fsic_15f_studio'
const BODY = '店裡的咖啡機一直在響。'.repeat(3)
const NONE = '{"commands":[]}'

interface Opt {
  modules?: GameModule[]
  patch?: (w: any) => void
  intent?: string[]
  /** 意圖解析的回應要看當下的狀態才寫得出來時 */
  reply?: () => string
}

function stage(o: Opt = {}) {
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    for (const e of x.modules.organization.events) e.chance = 0
    for (const e of x.modules.courses.interruptions) e.chance = 0
    for (const t of x.modules.encounters.tables) t.chance = 0
    o.patch?.(x)
    return x
  }
  const next: { commands: unknown[] } = { commands: [] }
  const { session: s, fake } = testSession(
    {
      intent: o.reply ?? inSequence(...(o.intent ?? []), NONE),
      narration: BODY,
      extraction: () => JSON.stringify({ narrativeLine: '聊了一會兒', facts: [], commands: next.commands.splice(0) }),
    },
    o.modules ?? [...lustincity.modules],
    { world },
  )
  /** 正文講完、萃取記下這些指令的一輪 */
  const told = (...commands: unknown[]) => {
    next.commands = commands
    return runTurn(s, '聊天')
  }
  return { s, fake, next, told }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const own = (s: Session) => (any(s.state.modules.occupation).own ?? []) as any[]
const schedules = (s: Session) => (any(s.state.modules.occupation).schedule ?? {}) as Record<string, any>
const jobs = (s: Session) => q(s, 'occupation.jobs') as any[]
const storyJob = (s: Session) => jobs(s).find((j) => j.orgName === '轉角咖啡')
const stamina = (s: Session) => q(s, 'body.stamina').value as number
const ledger = (s: Session) => any(s.state.modules.economy).ledger as any[]
const paidFor = (s: Session, title: string) => ledger(s).filter((t) => String(t.what).startsWith(`${title}，`)).reduce((n, t) => n + t.amount, 0)
const rejects = (r: { rejected: string[] }) => r.rejected.join('\n')
const sections = (s: Session) => (s.kernel.panels(moduleCtx(s)).find((p) => p.id === 'occupation.work')?.sections ?? []) as any[]
const panelBadge = (s: Session) => s.kernel.panels(moduleCtx(s)).find((p) => p.id === 'occupation.work')?.badge
const prompt = (s: Session, task: 'narration' | 'intent' | 'extraction') =>
  (['setting', 'state'] as const).flatMap((p) => s.kernel.promptFragments(moduleCtx(s), task, p).map((f) => f.text)).join('\n')

let n = 0
const cmd = (source: string, type: string, params: Record<string, unknown>) => any({ id: `${source}.${type}.${++n}`, type, params, source, tier: source === 'ui' ? 1 : 2 })
const run = (s: Session, ...cmds: unknown[]) => resolveCommands(s, cmds as any, { ambient: false })

const ui = (s: Session, type: string, params: Record<string, unknown> = {}) => runTurn(s, '', { commands: [{ type, params }], intent: false, quiet: true })
const wait = (s: Session, until: string) => ui(s, 'wait', { until })
const go = (s: Session, to: string) => ui(s, 'move', { to })
const answer = (s: Session, a: 'confirm' | 'decline') => runTurn(s, '', { commands: [answerCommand(s.state.pending[0]!.id, a)] })

const CLUB = 'org_yunshang'
const CLUB_AT = 'fsic_15f_club'
const QUOTE = { name: '雲上會所', title: '前台接待', pay: 44, per: 'hour', from: '20:00', hours: 4, quote: true }
const quote = (more: Record<string, unknown> = {}) => ({ type: 'note_job', params: { ...QUOTE, ...more } })
const rate = (s: Session) => q(s, 'occupation.rates', CLUB).hourly as number
const club = (s: Session) => jobs(s).find((j) => j.key === CLUB)
const notices = (s: Session) => turnChanges(s).flatMap((l) => (l.notice ? [l.notice] : []))
const owedShift = (s: Session) => evs(s, 'shift_worked').map((e) => any(e.payload).pay as number)

async function join(s: Session) {
  await ui(s, 'apply_job', { org: CLUB })
  if (s.state.pending.length) await answer(s, 'confirm')
  expect(club(s)).toBeTruthy()
}
const shift = async (s: Session) => {
  await go(s, CLUB_AT)
  await ui(s, 'work_shift', { job: CLUB, hours: 4 })
}
const stageClub = () => {
  const x = stage({ modules: [...lustincity.modules] })
  x.s.state.locationId = CLUB_AT
  return x
}

describe('講定的薪水蓋過組織職位表（整局第 28–62 輪）', () => {
  it('面試時講的條件先記著：不錄取、不通知；入職卡、工作清單、狀態區、發薪都是講定的數', async () => {
    const { s, told } = stageClub()
    await told(quote())
    expect(q(s, 'organization.memberOf', CLUB)).toBeNull()
    expect(s.state.pending).toEqual([])
    expect(notices(s)).toEqual([])
    const card = q(s, 'occupation.offerPay', { key: CLUB, occupation: 'club_reception', position: 'reception' }) as string
    expect(card).toContain('時薪 ¥44')
    expect(card).toContain('20:00')
    expect(card).toContain('一班 4 小時')
    await join(s)
    expect(rate(s)).toBe(44)
    expect(club(s)).toMatchObject({ from: 20 * 60 })
    expect(prompt(s, 'narration')).toMatch(/工作：前台接待（雲上會所）：時薪 ¥44，一班 4 小時/)
    expect(JSON.stringify(sections(s))).toContain('¥44')
    await shift(s)
    expect(owedShift(s)).toEqual([176])
  })

  it('沒講過才用職位表；別的職位講的、不是組織的店講的不算', async () => {
    const plain = stageClub()
    await join(plain.s)
    expect(rate(plain.s)).toBeGreaterThanOrEqual(28)
    expect(rate(plain.s)).toBeLessThanOrEqual(36)
    const other = stageClub()
    await other.told(quote({ title: '陪侍', pay: 99 }))
    await join(other.s)
    expect(rate(other.s)).not.toBe(99)
    const shop = stageClub()
    await shop.told(quote({ name: '轉角咖啡', title: '店員' }))
    expect(shop.s.state.pending).toEqual([])
    expect(own(shop.s)).toEqual([])
    expect(schedules(shop.s)).toEqual({})
  })

  it('入職之後正文說的薪水不一樣：改到現在的工作上、通知玩家，只改之後的班，撤銷回原本的', async () => {
    const { s, told } = stageClub()
    await join(s)
    const before = rate(s)
    await shift(s)
    const [first] = owedShift(s)
    await told({ type: 'note_job', params: { job: '雲上會所', pay: 44, per: 'hour' } })
    expect(rate(s)).toBe(44)
    expect(notices(s).join()).toContain('雲上會所的薪水改成時薪 ¥44')
    expect(owedShift(s)).toEqual([first])
    const change = turnChanges(s).find((l) => l.notice?.includes('薪水改成'))!
    await ui(s, 'wait', { until: '明天 20:00' })
    await shift(s)
    expect(owedShift(s).at(-1)).toBe(176)
    expect(change.undoable).toBe(true)
  })

  it('同一個數字的不記；撤銷改薪回到職位表', async () => {
    const { s, told } = stageClub()
    await join(s)
    const before = rate(s)
    await told({ type: 'note_job', params: { job: CLUB, pay: before, per: 'hour' } })
    expect(schedules(s)).toEqual({})
    await told({ type: 'note_job', params: { job: CLUB, pay: 44, per: 'hour' } })
    expect(undoChange(s, turnChanges(s).find((l) => l.notice)!.eventId).ok).toBe(true)
    expect(rate(s)).toBe(before)
  })

  it('現在的工作改了班表也通知；故事工作改條件通知；還沒答應的邀約改條件不另外通知', async () => {
    const { s, told } = stageClub()
    await join(s)
    await told({ type: 'note_job', params: { job: CLUB, days: ['週五'], from: '20:00' } })
    expect(notices(s)).toEqual([expect.stringContaining('雲上會所的上班時間')])
    const cafe = stage()
    await cafe.told({ type: 'note_job', params: { place: SHOP, name: '轉角咖啡', title: '店員', pay: 18, per: 'hour', hours: 4 } })
    await cafe.told({ type: 'note_job', params: { job: own(cafe.s)[0].id, pay: 20 } })
    expect(notices(cafe.s)).toEqual([])
    await answer(cafe.s, 'confirm')
    await cafe.told({ type: 'note_job', params: { job: own(cafe.s)[0].id, pay: 24, per: 'hour' } })
    const line = turnChanges(cafe.s).find((l) => l.notice)!
    expect(line.notice).toBe('轉角咖啡的工作條件改成：時薪 ¥24。')
    expect(undoChange(cafe.s, line.eventId).ok).toBe(true)
    expect(own(cafe.s)[0].pay.amount).toBe(20)
  })

  it('在上班的地方，正文沒講到薪水的字也送記法；狀態區寫現在的時薪；調薪沒寫按什麼算照時薪', async () => {
    const { s, told, fake } = stageClub()
    await join(s)
    await told({ type: 'note_job', params: { job: CLUB, pay: 40 } })
    const user = fake.calls.filter((c) => c.task === 'extraction').at(-1)!.user
    expect(user).toContain('談好的工作用 note_job')
    expect(user).toMatch(/雲上會所的前台接待，時薪 ¥\d+/)
    expect(rate(s)).toBe(40)
  })

  it('店家錄用時講的薪水：出卡就寫講定的', async () => {
    const { s, told } = stageClub()
    await told({ type: 'note_job', params: { name: '雲上會所', title: '前台接待', pay: 44, per: 'hour' } })
    expect(s.state.pending.flatMap((p) => p.consequences ?? []).join()).toContain('時薪 ¥44')
    await answer(s, 'confirm')
    expect(rate(s)).toBe(44)
  })
})

// 審查 2026-12-25 的 8、9、10（先修 8、之後 8、9、10）
describe('以後才給的薪水、多個職位、月薪（審查 2026-12-25）', () => {
  const XQ_QUOTE = (title: string, pay: number) => ({ type: 'note_job', params: { name: '星橋直播工作室', title, pay, per: 'hour', quote: true } })
  const xqRate = (s: Session) => q(s, 'occupation.rates', XQ).hourly as number
  const xqSign = async (s: Session) => {
    run(s, cmd('system', 'offer_contract', { template: 'assistant_basic', party: XQ, position: 'assistant', positionTitle: '助理' }))
    await ui(s, 'sign_contract', { offer: q(s, 'contract.offers')[0].id })
  }

  it('已經在職時帶 quote（轉正後給 60）：不改現在的薪水；故事工作也一樣', async () => {
    const { s, told } = stageClub()
    await join(s)
    const before = rate(s)
    await told(quote({ pay: 60 }))
    await told({ type: 'note_job', params: { job: CLUB, pay: 60, per: 'hour', quote: true } })
    expect(rate(s)).toBe(before)
    expect(notices(s)).toEqual([])
    const cafe = stage()
    await cafe.told({ type: 'note_job', params: { place: SHOP, name: '轉角咖啡', title: '店員', pay: 30, per: 'hour', hours: 4, taken: true } })
    await cafe.told({ type: 'note_job', params: { job: own(cafe.s)[0].id, pay: 50, per: 'hour', quote: true } })
    await cafe.told({ type: 'note_job', params: { name: '轉角咖啡', pay: 50, per: 'hour', quote: true } })
    expect(own(cafe.s)[0].pay.amount).toBe(30)
    expect(notices(cafe.s)).toEqual([])
  })

  it('應徵前講過兩個職位：各記各的，入職照入的那個職位', async () => {
    const x = stage()
    await x.told(XQ_QUOTE('助理', 60))
    await x.told(XQ_QUOTE('主播', 200))
    expect(schedules(x.s)[XQ]).toMatchObject({ pay: { amount: 200, position: 'streamer' }, others: [{ pay: { amount: 60, position: 'assistant' } }] })
    await x.told(XQ_QUOTE('助理', 65))
    expect(schedules(x.s)[XQ]).toMatchObject({ pay: { amount: 65, position: 'assistant' }, others: [{ pay: { amount: 200, position: 'streamer' } }] })
    const undone = turnChanges(x.s).find((l) => /¥65/.test(l.text))!
    expect(undoChange(x.s, undone.eventId).ok).toBe(true)
    expect(schedules(x.s)[XQ]).toMatchObject({ pay: { amount: 200 }, others: [{ pay: { amount: 60 } }] })
    await xqSign(x.s)
    expect(xqRate(x.s)).toBe(60)
    eachBranchReplays(x.s)
  })

  it('月薪講定：給 AI 的清單寫月薪、不寫換算的時薪；照抄回來不變', async () => {
    const x = stage()
    await xqSign(x.s)
    await x.told({ type: 'note_job', params: { job: XQ, pay: 8000, per: 'month', days: ['週一', '週三', '週五'], hours: 6 } })
    for (const task of ['extraction', 'narration', 'intent'] as const) {
      expect(prompt(x.s, task), task).toContain('月薪 ¥8,000')
      expect(prompt(x.s, task), task).not.toContain('時薪 ¥103')
    }
    const rate0 = xqRate(x.s)
    await x.told({ type: 'note_job', params: { job: XQ, pay: 8000, per: 'month' } })
    expect(xqRate(x.s)).toBe(rate0)
    expect(schedules(x.s)[XQ].pay).toMatchObject({ amount: 8000, per: 'month' })
  })

  it('講了月薪、沒講一週幾天：先當週一到週五（故事工作與組織工作一樣），卡片看得到；明說每天照每天', async () => {
    const x = stage()
    await x.told({ type: 'note_job', params: { place: SHOP, name: '河邊書店', title: '收銀員', pay: 4500, per: 'month', hours: 8 } })
    expect(schedules(x.s)[own(x.s)[0].id]).toEqual({ days: [0, 1, 2, 3, 4] })
    expect(x.s.state.pending[0]!.consequences!.join()).toContain('週一、週二、週三、週四、週五')
    await answer(x.s, 'confirm')
    expect(q(x.s, 'occupation.jobs').find((j: any) => j.orgName === '河邊書店').pay.hourly).toBeCloseTo((4500 * 12) / (52 * 5 * 8))
    const org = stage()
    await org.told({ type: 'note_job', params: { name: '星橋直播工作室', title: '助理', pay: 8000, per: 'month', quote: true } })
    expect(schedules(org.s)[XQ]).toMatchObject({ days: [0, 1, 2, 3, 4] })
    expect(q(org.s, 'occupation.offerPay', { key: XQ, occupation: 'studio_assistant', position: 'assistant' })).toContain('週一、週二、週三、週四、週五')
    const every = stage()
    await every.told({ type: 'note_job', params: { place: SHOP, name: '河邊書店', title: '收銀員', pay: 4500, per: 'month', hours: 8, days: '每天' } })
    expect(schedules(every.s)[own(every.s)[0].id]).toBeUndefined()
    // 時薪的工作不補
    const hourly = stage()
    await hourly.told({ type: 'note_job', params: { place: SHOP, name: '轉角咖啡', title: '店員', pay: 30, per: 'hour' } })
    expect(schedules(hourly.s)).toEqual({})
    // 原本時薪、改成月薪時也補
    await hourly.told({ type: 'note_job', params: { job: own(hourly.s)[0].id, pay: 4000, per: 'month' } })
    expect(schedules(hourly.s)[own(hourly.s)[0].id]).toEqual({ days: [0, 1, 2, 3, 4] })
  })
})
