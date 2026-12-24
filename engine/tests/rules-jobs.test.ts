// dev/work/rules-jobs.md B 段（ADR 0063）的驗收測試：故事裡談成的工作是一份邀約，按了才入職；談好的上班日記在工作上。
// 世界：魔都迷途的世界包與全部題材模組（假 AI）。第 1 天是 2025-09-01（週一），開局 9:00 在老小區，每月 28 日發薪。
// 「轉角咖啡」是測試自己講的店，不在世界資料裡。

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

const CAFE = { place: SHOP, name: '轉角咖啡', title: '店員', pay: 18, per: 'hour', when: 'month', hours: 6, days: ['週三', '週五', '週六'], from: '17:00' }
const note = (more: Record<string, unknown> = {}, drop: string[] = []) => {
  const params: Record<string, unknown> = { ...CAFE, ...more }
  for (const k of drop) delete params[k]
  return { type: 'note_job', params }
}
const jobId = (s: Session) => own(s)[0]!.id as string
/** 萃取記下邀約，玩家在確認卡按確認 */
async function hired(s: Session, told: (...c: unknown[]) => Promise<unknown>, more: Record<string, unknown> = {}, drop: string[] = []) {
  await told(note(more, drop))
  expect(s.state.pending).toHaveLength(1)
  await answer(s, 'confirm')
  return jobs(s).find((j) => j.orgName === String(more.name ?? CAFE.name))!.key as string
}
/** 照常的組織工作：邀約、簽下 */
async function hireStudio(s: Session) {
  const o = q(s, 'organization.get', XQ)
  const p = o.positions.find((y: any) => y.id === 'assistant')
  const params = { template: p.contract, party: XQ, partyName: o.name, position: 'assistant', positionTitle: p.title, terms: q(s, 'organization.terms', XQ) }
  run(s, cmd('system', 'offer_contract', params))
  await ui(s, 'sign_contract', { offer: q(s, 'contract.offers').find((y: any) => y.party === XQ).id })
  expect(q(s, 'organization.memberOf', XQ).position).toBe('assistant')
}

describe('談成與答應', () => {
  it('萃取記下來只是邀約：有確認卡、還沒有工作、上班被擋、照常過一天不排', async () => {
    const { s, told } = stage()
    const r = await told(note())
    expect(evs(s, 'job_offered')).toHaveLength(1)
    expect(own(s)).toHaveLength(1)
    expect(own(s)[0]).toMatchObject({ name: '轉角咖啡', title: '店員', place: SHOP, pay: { amount: 18, per: 'hour' }, when: 'month', hours: 6 })
    expect(own(s)[0].offered).toBeGreaterThan(s.state.time)
    expect(schedules(s)[jobId(s)]).toEqual({ days: [2, 4, 5], from: 17 * 60 })
    expect(s.state.pending).toHaveLength(1)
    expect(s.state.pending[0]).toMatchObject({
      title: '到轉角咖啡當店員',
      summary: '轉角咖啡答應用主角了',
      consequences: ['時薪 ¥18，每月 28 日發薪', '一班 6 小時，精力約 −23', '週三、週五、週六，17:00 開始'],
      confirmLabel: '答應',
      declineLabel: '不去',
      unanswered: '不回答也可以：9 月 8 日前都能在「工作」分頁按「答應」',
    })
    expect(jobs(s)).toEqual([])
    expect(r.brief.facts.join('\n') + r.changes.map((c) => c.text).join('\n')).toContain('轉角咖啡答應用主角了')
    await go(s, SHOP)
    expect(rejects(await run(s, cmd('ui', 'work_shift', {})))).toContain('還沒答應轉角咖啡的工作')
    expect(rejects(await run(s, cmd('ui', 'work_shift', { job: '轉角咖啡' })))).toContain('還沒答應轉角咖啡的工作')
    expect(planDay(s).commands.map((c) => c.type)).not.toContain('work_shift')
    eachBranchReplays(s)
  })

  it('確認才入職；上滿一班：時間、精力照算，月結的記進待發', async () => {
    const { s, told } = stage()
    const key = await hired(s, told)
    expect(storyJob(s)).toMatchObject({ key, title: '店員', workplace: SHOP, occupation: '', days: [2, 4, 5], from: 17 * 60, shift: { hours: 6, stamina: 23 }, pay: { hourly: 18, when: 'month' } })
    expect(own(s)[0].offered).toBeUndefined()
    expect(evs(s, 'job_taken')[0]!.summary).toBe('主角成了轉角咖啡的店員')
    await go(s, SHOP)
    const [t, st] = [s.state.time, stamina(s)]
    await ui(s, 'work_shift', { job: key })
    expect(s.state.time).toBe(t + 6 * 60)
    expect(stamina(s)).toBe(st - 23)
    expect(q(s, 'economy.wage', key)).toMatchObject({ owed: 108 })
    expect(paidFor(s, '店員')).toBe(0)
    eachBranchReplays(s)
  })

  it('日結的做完當場拿', async () => {
    const { s, told } = stage()
    const key = await hired(s, told, { when: 'day' })
    expect(evs(s, 'confirmation_requested')[0]!.payload).toBeDefined()
    await go(s, SHOP)
    await ui(s, 'work_shift', { job: key })
    expect(paidFor(s, '店員')).toBe(108)
    expect(q(s, 'economy.wage', key)).toBeNull()
  })

  it('拒絕：邀約不見、有一句事實', async () => {
    const { s, told } = stage()
    await told(note())
    const r = await answer(s, 'decline')
    expect(own(s)).toEqual([])
    expect(schedules(s)).toEqual({})
    expect(jobs(s)).toEqual([])
    expect(r.brief.facts).toContain('主角沒有接轉角咖啡的工作')
    eachBranchReplays(s)
  })

  it('沒回答：卡作廢、邀約還在；分頁有角標與按鈕，按「答應」可以入職', async () => {
    const { s, told } = stage()
    await told(note())
    await runTurn(s, '先去吃飯')
    expect(s.state.pending).toEqual([])
    expect(own(s)).toHaveLength(1)
    expect(panelBadge(s)).toBe(1)
    const [offer] = sections(s)
    expect(offer).toMatchObject({ title: '邀約：轉角咖啡', note: '到 9 月 8 日' })
    const buttons = offer.rows.flatMap((r: any) => r.buttons ?? [])
    expect(buttons.map((b: any) => [b.label, b.command.type])).toEqual([['答應', 'take_job'], ['不去', 'quit_job']])
    await ui(s, buttons[0].command.type, buttons[0].command.params)
    expect(storyJob(s)).toBeDefined()
    expect(panelBadge(s)).toBeUndefined()
    expect(sections(s)[0].title).toBe('店員')
    expect(sections(s)[0].note).toBe('轉角咖啡')
    expect(sections(s)[0].rows[0]).toMatchObject({ text: expect.stringContaining('時薪 ¥18') })
    expect(sections(s)[0].rows[0].buttons.map((b: any) => [b.label, b.command.type])).toEqual([['離職', 'quit_job']])
    expect(sections(s)[0].rows.find((r: any) => r.label === '上班日').text).toBe('週三、週五、週六，17:00 起')
  })

  it('過了七天：邀約不見、按了也沒用', async () => {
    const { s, told } = stage()
    await told(note())
    const id = jobId(s)
    for (let d = 0; d < 8; d++) await wait(s, '09:00')
    expect(sections(s)).toEqual([])
    expect(rejects(run(s, cmd('ui', 'take_job', { job: id })))).toContain('沒有這份工作的邀約')
    expect(prompt(s, 'narration')).not.toContain('轉角咖啡')
    // 下一次寫的時候順手清掉
    await told(note({ name: '巷口書店' }))
    expect(own(s).map((j) => j.name)).toEqual(['巷口書店'])
    expect(Object.keys(schedules(s))).toEqual([jobId(s)])
    eachBranchReplays(s)
  })

  it('打字說要去：同一輪 take_job 和 work_shift 都成立', async () => {
    const { s, told, next } = stage({ intent: [NONE, JSON.stringify({ commands: [{ type: 'take_job', params: { job: '轉角咖啡' } }, { type: 'work_shift', params: { job: '轉角咖啡' } }] })] })
    await told(note({ when: 'day' }))
    await go(s, SHOP)
    next.commands = []
    await runTurn(s, '好，我現在就去上班')
    expect(evs(s, 'job_taken')).toHaveLength(1)
    expect(evs(s, 'shift_worked')).toHaveLength(1)
    expect(paidFor(s, '店員')).toBe(108)
  })

  it('時薪有小數、一班計酬、月薪：一班的錢加起來等於談好的', async () => {
    const a = stage()
    const k1 = await hired(a.s, a.told, { pay: 18.5, when: 'day', days: undefined })
    await go(a.s, SHOP)
    await ui(a.s, 'work_shift', { job: k1 })
    expect(paidFor(a.s, '店員')).toBe(111)

    const b = stage()
    const k2 = await hired(b.s, b.told, { pay: 100, per: 'shift', hours: 8, when: 'day' })
    await go(b.s, SHOP)
    await ui(b.s, 'work_shift', { job: k2, hours: 3 })
    await ui(b.s, 'work_shift', { job: k2 })
    expect(paidFor(b.s, '店員')).toBeGreaterThanOrEqual(99)
    expect(paidFor(b.s, '店員')).toBeLessThanOrEqual(101)

    const c = stage()
    await hired(c.s, c.told, { pay: 4000, per: 'month', hours: 8, days: '週一到週五', from: '10:00' })
    expect(storyJob(c.s).pay).toEqual({ hourly: (4000 * 12) / (52 * 5 * 8), when: 'month' })
    let days = 0
    while (days < 28) days += (await runRoutine(c.s, { days: Math.min(14, 28 - days) })).days
    const shifts = evs(c.s, 'shift_worked')
    expect(shifts).toHaveLength(20)
    const sum = shifts.reduce((x, e) => x + Number(e.payload.pay), 0)
    expect(Math.abs(sum - (4000 * 12 * 4) / 52)).toBeLessThan(40)
    eachBranchReplays(c.s)
  })

  it('地點還不存在：先建地點再記，一份邀約、一張卡', async () => {
    const { s, told } = stage()
    await told(note({ place: '轉角咖啡', inside: SHOP }))
    expect(evs(s, 'location_created')).toHaveLength(1)
    expect(evs(s, 'job_offered')).toHaveLength(1)
    expect(s.state.pending).toHaveLength(1)
    const loc = q(s, 'core.space.find', '轉角咖啡')
    expect(loc.parentId).toBe(SHOP)
    expect(own(s)[0].place).toBe(loc.id)
    eachBranchReplays(s)
  })

  it('inside 寫錯也只建一次；地點建不出來就拒絕、不一直重試', async () => {
    const a = stage()
    await a.told(note({ place: '轉角咖啡', inside: '沒有這種地方' }))
    expect(evs(a.s, 'location_created')).toHaveLength(1)
    expect(evs(a.s, 'job_offered')).toHaveLength(1)

    // 世界不准建新地點（測試用的結構規則）
    const wall: GameModule = any({ id: 'x.wall', name: '測試', tier: 'common', validators: [{ id: 'x.wall.place', appliesTo: ['create_location'], check: () => ({ ok: false, severity: 'reject', reason: '這裡不能有新地點' }) }] })
    const b = stage({ modules: [...lustincity.modules, wall] })
    const r = await b.told(note({ place: '轉角咖啡' }))
    expect(own(b.s)).toEqual([])
    expect(b.s.state.pending).toEqual([])
    expect(rejects(r)).toContain('找不到工作的地方')
    expect(evs(b.s, 'command_rejected')).toHaveLength(2)
  })

  it('沒寫地點＝主角正在的地方', async () => {
    const { s, told } = stage()
    await told(note({}, ['place']))
    expect(own(s)[0].place).toBe(HOME)
  })

  it('缺欄位、金額 0 或文字、時數 0：拒絕並寫缺什麼', async () => {
    const cases: [Record<string, unknown>, string[], string][] = [
      [{}, ['name'], '店名'],
      [{}, ['title'], '職稱'],
      [{}, ['pay'], '薪水'],
      [{}, ['per'], '薪水'],
      [{}, ['hours'], '時數'],
      [{ pay: 0 }, [], '薪水'],
      [{ pay: '面議' }, [], '薪水'],
      [{ hours: 0 }, [], '時數'],
      [{ hours: 30 }, [], '時數'],
    ]
    for (const [more, drop, word] of cases) {
      const { s, told } = stage()
      const r = await told(note(more, drop))
      expect(own(s), JSON.stringify([more, drop])).toEqual([])
      expect(s.state.pending).toEqual([])
      expect(rejects(r), JSON.stringify([more, drop])).toContain(word)
    }
  })

  it('整理：週薪換成月薪、星期的寫法、認不得的丟掉、幾點幾分、時數四捨五入', async () => {
    const offer = async (more: Record<string, unknown>) => {
      const { s, told } = stage()
      await told(note(more))
      return { job: own(s)[0], sched: schedules(s)[own(s)[0].id] ?? {} }
    }
    const week = await offer({ pay: 1000, per: 'week', when: 'week' })
    expect(week.job).toMatchObject({ pay: { amount: 4333, per: 'month' }, when: 'month' })
    expect((await offer({ pay: 150, per: 'day', when: 'day' })).job).toMatchObject({ pay: { amount: 150, per: 'shift' }, when: 'shift' })
    expect((await offer({ per: 'month', when: 'day' })).job.when).toBe('month')
    expect((await offer({ days: '週三、五' })).sched.days).toEqual([2, 4])
    expect((await offer({ days: '每週一到週五' })).sched.days).toEqual([0, 1, 2, 3, 4])
    expect((await offer({ days: ['週三', '休假日', '週六'] })).sched.days).toEqual([2, 5])
    expect((await offer({ days: '星期二和星期四' })).sched.days).toEqual([1, 3])
    expect((await offer({ days: '每天' })).sched.days).toBeUndefined()
    expect((await offer({ days: ['週一', '週二', '週三', '週四', '週五', '週六', '週日'] })).sched.days).toBeUndefined()
    expect((await offer({ from: '晚上7點' })).sched.from).toBe(19 * 60)
    expect((await offer({ from: '看情況' })).sched.from).toBeUndefined()
    expect((await offer({ hours: 5.6 })).job.hours).toBe(6)
  })

  it('沒有星期的曆法：上班日當成沒寫', async () => {
    const { s, told } = stage({ patch: (w) => void delete w.calendar })
    await told(note())
    expect(schedules(s)[jobId(s)]).toEqual({ from: 17 * 60 })
    expect(s.state.pending[0]!.consequences!.join('\n')).not.toContain('週')
  })
})

describe('不重複、不越界', () => {
  it('同一家店同樣的條件再記一次：沒有事件、沒有新卡', async () => {
    const { s, told } = stage()
    await told(note())
    const count = s.state.events.length
    await told(note())
    expect(evs(s, 'job_offered')).toHaveLength(1)
    expect(evs(s, 'job_changed')).toHaveLength(0)
    expect(evs(s, 'confirmation_requested')).toHaveLength(1)
    expect(own(s)).toHaveLength(1)
    expect(s.state.events.length).toBeGreaterThan(count)
    expect(s.state.events.slice(count).filter((e) => e.type === 'command_rejected')).toEqual([])
  })

  it('還沒答應時條件變了：同一份邀約換成新的、期限重算、再出一次卡', async () => {
    const { s, told } = stage()
    await told(note())
    const [id, offered] = [jobId(s), own(s)[0].offered]
    await wait(s, '15:00')
    await told(note({ pay: 20 }))
    expect(own(s)).toHaveLength(1)
    expect(jobId(s)).toBe(id)
    expect(own(s)[0].pay.amount).toBe(20)
    expect(own(s)[0].offered).toBeGreaterThan(offered)
    expect(s.state.pending.map((p) => p.title)).toEqual(['到轉角咖啡當店員'])
    expect(s.state.pending[0]!.consequences![0]).toContain('時薪 ¥20')
    eachBranchReplays(s)
  })

  it('入職後調薪、改班表：直接生效、本輪變化看得到、可以撤銷', async () => {
    const { s, told } = stage()
    const key = await hired(s, told)
    const r = await told({ type: 'note_job', params: { job: key, pay: 22, per: 'hour', days: '週一、週二' } })
    expect(s.state.pending).toEqual([])
    expect(own(s)[0].pay.amount).toBe(22)
    expect(schedules(s)[key].days).toEqual([0, 1])
    const line = r.changes.find((c) => c.text.includes('22'))!
    expect(line).toBeDefined()
    expect(line.undoable).toBe(true)
    expect(undoChange(s, line.eventId).ok).toBe(true)
    expect(own(s)[0].pay.amount).toBe(18)
    expect(schedules(s)[key]).toEqual({ days: [2, 4, 5], from: 17 * 60 })
    await told(note({ pay: 18 }))
    expect(own(s)).toHaveLength(1)
    eachBranchReplays(s)
  })

  it('店名是資料裡的組織：不建故事工作，出那裡的合約邀約讓玩家簽；帶上班日的先記著，簽約加入就照著排', async () => {
    const a = stage()
    const no = await a.told(note({ name: '星橋', place: STUDIO, days: undefined, from: undefined }, ['days', 'from', 'hours']))
    expect(rejects(no)).toBe('')
    expect(own(a.s)).toEqual([])
    expect(a.s.state.pending.map((p) => p.title)).toEqual(['簽下星橋直播工作室的助理勞務協議'])

    await a.told(note({ name: '星橋', place: undefined, days: '週二、週四', from: '19:00', hours: 5 }))
    expect(own(a.s)).toEqual([])
    expect(a.s.state.pending).toEqual([])
    expect(schedules(a.s)[XQ]).toMatchObject({ days: [1, 3], from: 19 * 60, hours: 5, pay: { amount: 18, per: 'hour' } })
    await hireStudio(a.s)
    expect(jobs(a.s).find((j) => j.key === XQ)).toMatchObject({ days: [1, 3], from: 19 * 60 })
    eachBranchReplays(a.s)
  })

  it('地點是資料裡的組織、名稱對不上：也不建故事工作', async () => {
    const { s, told } = stage()
    await told(note({ name: '那家直播公司', place: STUDIO }))
    expect(own(s)).toEqual([])
    expect(s.state.pending).toEqual([])
    expect(schedules(s)[XQ]).toMatchObject({ days: [2, 4, 5] })
  })

  it('已經加入的組織：職稱寫得不一樣也不會多一份，記上班日與講的薪水', async () => {
    const { s, told } = stage()
    await hireStudio(s)
    await told(note({ name: '星橋直播工作室', place: undefined, title: '實習小助理', pay: 999 }))
    expect(own(s)).toEqual([])
    expect(s.state.pending).toEqual([])
    expect(jobs(s)).toHaveLength(1)
    expect(schedules(s)[XQ]).toMatchObject({ days: [2, 4, 5], from: 17 * 60, hours: 6 })
    expect(q(s, 'occupation.rates', XQ).hourly).toBe(999)
    const r = await told({ type: 'note_job', params: { job: XQ, ended: '不用來了' } })
    expect(rejects(r)).toContain('那裡的工作要照離職或解約')
    expect(q(s, 'organization.memberOf', XQ)).not.toBeNull()
    eachBranchReplays(s)
  })

  it('店家不用主角了：待發的薪水當天結清一次；撤銷時工作、班表、待發的薪水一起回來', async () => {
    const { s, told } = stage()
    const key = await hired(s, told)
    await go(s, SHOP)
    await ui(s, 'work_shift', { job: key })
    const r = await told({ type: 'note_job', params: { job: key, ended: '店要收了' } })
    expect(jobs(s)).toEqual([])
    expect(own(s)).toEqual([])
    expect(schedules(s)).toEqual({})
    expect(evs(s, 'wage_paid')).toHaveLength(1)
    expect(q(s, 'economy.wage', key)).toBeNull()
    const line = r.changes.find((c) => c.eventId === evs(s, 'job_ended')[0]!.id)!
    expect(line.undoable).toBe(true)
    await told({ type: 'note_job', params: { job: key, ended: '店要收了' } })
    expect(evs(s, 'job_ended')).toHaveLength(1)
    expect(evs(s, 'wage_paid')).toHaveLength(1)
    eachBranchReplays(s)

    const y = stage()
    const other = await hired(y.s, y.told)
    await go(y.s, SHOP)
    await ui(y.s, 'work_shift', { job: other })
    const before = JSON.stringify([jobs(y.s), own(y.s), schedules(y.s), q(y.s, 'economy.wage', other), y.s.state.modules.economy])
    await y.told({ type: 'note_job', params: { job: other, ended: '店要收了' } })
    expect(undoChange(y.s, evs(y.s, 'job_ended')[0]!.id).ok).toBe(true)
    expect(JSON.stringify([jobs(y.s), own(y.s), schedules(y.s), q(y.s, 'economy.wage', other), y.s.state.modules.economy])).toBe(before)
    eachBranchReplays(y.s)
  })

  it('沒有待發的結束可以撤銷，工作與上班日回來', async () => {
    const { s, told } = stage()
    const key = await hired(s, told)
    const r = await told({ type: 'note_job', params: { job: key, ended: '不用來了' } })
    const line = r.changes.find((c) => c.eventId === evs(s, 'job_ended')[0]!.id)!
    expect(line.undoable).toBe(true)
    expect(undoChange(s, line.eventId).ok).toBe(true)
    expect(storyJob(s)).toMatchObject({ key, days: [2, 4, 5], from: 17 * 60 })
    eachBranchReplays(s)
  })

  it('自己辭職：確認卡的字、待發結清一次；還沒答應的直接不去', async () => {
    const { s, told } = stage({ intent: [NONE, JSON.stringify({ commands: [{ type: 'quit_job', params: { job: '轉角咖啡' } }] })] })
    const key = await hired(s, told)
    await go(s, SHOP)
    await ui(s, 'work_shift', { job: key })
    const draft = any(s.kernel).command('quit_job').confirm(moduleCtx(s), cmd('ui', 'quit_job', { job: key }))
    expect(draft).toMatchObject({ title: '辭掉轉角咖啡的工作', consequences: ['待發的薪水 ¥108 今天結清'] })
    expect(draft.card).toBeUndefined()
    await runTurn(s, '我不做咖啡店了')
    expect(jobs(s)).toEqual([])
    expect(evs(s, 'wage_paid')).toHaveLength(1)

    const b = stage()
    await b.told(note())
    await ui(b.s, 'quit_job', { job: jobId(b.s) })
    expect(own(b.s)).toEqual([])
    expect(evs(b.s, 'job_dropped')).toHaveLength(1)
  })

  it('組織的工作不能用 quit_job；leave_job 之後那份的上班日不見', async () => {
    const { s, told } = stage()
    await hireStudio(s)
    await told({ type: 'note_job', params: { job: XQ, days: '週二', from: '19:00' } })
    expect(schedules(s)[XQ]).toEqual({ days: [1], from: 19 * 60 })
    expect(rejects(run(s, cmd('ui', 'quit_job', { job: XQ })))).toContain('那裡的工作要用離職')
    const contract = q(s, 'organization.memberOf', XQ).contract
    run(s, cmd('system', 'end_contract', { contract, reason: 'player' }))
    if (q(s, 'organization.memberOf', XQ)) await ui(s, 'leave_job', { org: XQ })
    expect(q(s, 'organization.memberOf', XQ)).toBeNull()
    expect(schedules(s)[XQ]).toBeUndefined()
    eachBranchReplays(s)
  })

  it('萃取、系統、導演直接送 take_job：都不會入職', async () => {
    const { s, told } = stage()
    await told(note())
    await answer(s, 'decline')
    await told(note())
    await runTurn(s, '再想想')
    const id = jobId(s)
    for (const source of ['extraction', 'system', 'director']) {
      run(s, cmd(source, 'take_job', { job: id }))
      expect(evs(s, 'job_taken'), source).toEqual([])
    }
    await told({ type: 'take_job', params: { job: id } })
    expect(evs(s, 'job_taken')).toEqual([])
  })
})

describe('上班日', () => {
  it('週三、五、六照常過 7 天只排三班；沒寫上班日的另一份照舊每天', async () => {
    const { s, told } = stage()
    const cafe = await hired(s, told, { hours: 3 })
    await runRoutine(s, { days: 7 })
    const worked = evs(s, 'shift_worked').filter((e) => e.payload.job === cafe)
    expect(worked).toHaveLength(3)
    expect(worked.map((e) => e.payload.day)).toEqual([3, 5, 6])
    expect(worked.map((e) => e.at - 3 * 60)).toEqual([at(3, 17), at(5, 17), at(6, 17)])
    expect(q(s, 'economy.wage', cafe).owed).toBe(3 * 54)

    const b = stage()
    await hired(b.s, b.told, { hours: 2 })
    await hired(b.s, b.told, { name: '巷口書店', hours: 2 }, ['days', 'from'])
    await runRoutine(b.s, { days: 7 })
    const book = jobs(b.s).find((j) => j.orgName === '巷口書店')!.key
    expect(evs(b.s, 'shift_worked').filter((e) => e.payload.job === book)).toHaveLength(7)
  })

  it('沒排班的日子自己按上班：可以上、錢照算、按鈕寫今天沒有排班', async () => {
    const { s, told } = stage()
    await hired(s, told)
    await go(s, SHOP)
    const hint = availableActions(s).find((a) => a.id === 'occupation.work')!.hint!
    expect(hint).toContain('今天沒有排班；')
    await runAction(s, 'occupation.work')
    expect(evs(s, 'shift_worked')).toHaveLength(1)
    for (let d = 0; d < 2; d++) await wait(s, '10:00')
    expect(availableActions(s).find((a) => a.id === 'occupation.work')!.hint).not.toContain('今天沒有排班')
  })

  for (const [label, from, start] of [
    ['夜班 22:00', '22:00', 22],
    ['大夜班 00:00', '00:00', 24],
  ] as const) {
    it(`${label} 八小時：照常過三天排三班整班`, async () => {
      const { s, told } = stage()
      await hired(s, told, { from, hours: 8, when: 'day' }, ['days'])
      await runRoutine(s, { days: 3 })
      const worked = evs(s, 'shift_worked')
      expect(worked.map((e) => e.payload.minutes)).toEqual([480, 480, 480])
      expect(worked.map((e) => e.at - 480)).toEqual([0, 1, 2].map((d) => d * MINUTES_PER_DAY + start * 60))
      expect(s.state.time).toBeGreaterThan(at(4, 9))
      eachBranchReplays(s)
    })
  }

  it('組織的工作寫 19:00、五小時：照常過從 19:00 上五小時；自己按仍可做滿一班', async () => {
    const { s, told } = stage()
    await hireStudio(s)
    const full = q(s, 'occupation.shift', XQ).hours
    await told({ type: 'note_job', params: { job: XQ, from: '19:00', hours: 5 } })
    await runRoutine(s, { days: 2 })
    const worked = evs(s, 'shift_worked')
    expect(worked.map((e) => e.payload.minutes)).toEqual([300, 300])
    expect(worked.map((e) => e.at - 300)).toEqual([at(1, 19), at(2, 19)])
    await wait(s, '19:00')
    await go(s, STUDIO)
    await ui(s, 'work_shift', { job: XQ })
    expect(evs(s, 'shift_worked').at(-1)!.payload.minutes).toBe(full * 60)
  })
})

describe('一致與相容', () => {
  it('重生成、再記一次、倒回、存讀檔：工作、上班日、待發一致，不重複', async () => {
    const { s, told, next } = stage()
    await told(note())
    next.commands = [note()]
    await regenerateTurn(s)
    expect(own(s)).toHaveLength(1)
    next.commands = [note()]
    await reextractTurn(s)
    expect(own(s)).toHaveLength(1)
    expect(s.state.pending).toHaveLength(1)
    await answer(s, 'confirm')
    await go(s, SHOP)
    await ui(s, 'work_shift', {})
    const back = saveAndLoad(s)
    expect(back.state.modules.occupation).toEqual(s.state.modules.occupation)
    expect(jobs(back)).toEqual(jobs(s))
    rewindTurn(s)
    expect(evs(s, 'shift_worked')).toHaveLength(0)
    expect(q(s, 'economy.wage', jobId(s))).toBeNull()
    expect(storyJob(s)).toBeDefined()
    eachBranchReplays(s)
  })

  it('沒有故事工作與上班日：狀態沒有新欄位，面板、提示詞、排班照舊', async () => {
    const { s } = stage()
    await hireStudio(s)
    expect(Object.keys(any(s.state.modules.occupation)).sort()).toEqual(['month', 'today'])
    for (const task of ['narration', 'intent', 'extraction'] as const) {
      const text = prompt(s, task)
      for (const word of ['note_job', '等主角答應的工作', '上班日', 'quit_job']) expect(text, `${task} ${word}`).not.toContain(word)
    }
    expect(s.kernel.describe('intent')).not.toMatch(/take_job|quit_job|note_job/)
    expect(sections(s)[0].rows.map((r: any) => r.id)).not.toContain('days')
    expect(panelBadge(s)).toBeUndefined()
    // 照舊：開門起排一班（工作室 18:00 開）
    await runRoutine(s, { days: 7 })
    const worked = evs(s, 'shift_worked')
    expect(worked).toHaveLength(7)
    for (const e of worked) expect((e.at - Number(e.payload.minutes)) % MINUTES_PER_DAY).toBeGreaterThanOrEqual(17 * 60)
  })

  it('提到打工才送記法；不提不送', async () => {
    const a = stage()
    await a.told()
    expect(prompt(a.s, 'extraction')).not.toContain('note_job')
    await runTurn(a.s, '想去找個兼職')
    expect(prompt(a.s, 'extraction')).toContain('note_job')
    await a.told(note())
    await runTurn(a.s, '看看窗外')
    const text = prompt(a.s, 'extraction')
    expect(text).toContain('note_job')
    expect(text).toContain(`id：${jobId(a.s)}`)
    expect(prompt(a.s, 'narration')).toContain('主角還沒答應，不要寫成已經在那裡上班')
    expect(prompt(a.s, 'narration')).not.toContain(jobId(a.s))
    expect(prompt(a.s, 'intent')).toContain(jobId(a.s))
    expect(prompt(a.s, 'intent')).toContain('take_job')
  })

  it('不載入 organization、economy 也能跑', async () => {
    const { s, told } = stage({ modules: [bodyModule as GameModule, occupationModule as GameModule] })
    const key = await hired(s, told)
    await go(s, SHOP)
    const st = stamina(s)
    await ui(s, 'work_shift', { job: key })
    expect(evs(s, 'shift_worked')).toHaveLength(1)
    expect(stamina(s)).toBe(st - 23)
    await runRoutine(s, { days: 7 })
    expect(evs(s, 'shift_worked').length).toBeGreaterThan(1)
    await told({ type: 'note_job', params: { job: key, ended: '店收了' } })
    expect(jobs(s)).toEqual([])
    eachBranchReplays(s)
  })

  it('應徵資料裡沒有的店：通過、有事實、不出卡；什麼都沒寫、這裡沒有組織時照舊拒絕', async () => {
    const { s } = stage({ intent: [JSON.stringify({ commands: [{ type: 'apply_job', params: { org: '巷口那家咖啡店' } }] })] })
    const r = await runTurn(s, '我去巷口那家咖啡店應徵')
    expect(r.rejected).toEqual([])
    expect(r.brief.facts).toContain('去巷口那家咖啡店應徵')
    expect(r.brief.hooks).toContain('去巷口那家咖啡店應徵；對方怎麼回答、職稱、薪水、上班的日子由正文寫清楚')
    expect(s.state.pending).toEqual([])
    expect(q(s, 'organization.members')).toEqual([])
    expect(rejects(run(s, cmd('ui', 'apply_job', {})))).toContain('這裡沒有可以應徵的地方')
  })
})

describe('不改錯店、不多出一份、撤銷只退自己那一次（整合版審查）', () => {
  const bal = (s: Session) => q(s, 'economy.balance') as number
  const conds = (r: { changes: { kind: string; text: string; eventId: string; undoable: boolean; undoWhy?: string }[] }) => r.changes.filter((c) => c.text.includes('的工作條件改成') || c.text.includes('的上班時間'))
  const twoShops = async () => {
    const x = stage()
    await hired(x.s, x.told)
    await hired(x.s, x.told, { name: '便利店', place: HOME })
    return x
  }

  it('店家不用主角了、同一輪又寫結清薪水：待發的只給一次（兩種順序）', async () => {
    for (const earnFirst of [true, false]) {
      const { s, told } = stage()
      const key = await hired(s, told)
      await go(s, SHOP)
      await ui(s, 'work_shift', {})
      const before = bal(s)
      const earn = { type: 'earn', params: { amount: 108, what: '結清薪水', from: '老闆' } }
      const end = { type: 'note_job', params: { job: key, ended: '店收了' } }
      await told(...(earnFirst ? [earn, end] : [end, earn]))
      expect(bal(s) - before, earnFirst ? '先 earn' : '先 note_job').toBe(108)
      expect(jobs(s)).toEqual([])
      eachBranchReplays(s)
    }
  })

  it('用職稱找到兩家：拒絕並寫是哪兩家；寫了店名就照店名', async () => {
    const { s, told } = await twoShops()
    for (const params of [{ job: '店員', ended: '關門' }, { job: '店員', pay: 30, per: 'hour' }]) {
      const r = await told({ type: 'note_job', params })
      expect(rejects(r)).toContain('轉角咖啡')
      expect(rejects(r)).toContain('便利店')
    }
    expect(own(s).map((j) => [j.name, j.pay.amount])).toEqual([['轉角咖啡', 18], ['便利店', 18]])

    const quit = await run(s, cmd('ui', 'quit_job', { job: '店員' }))
    expect(rejects(quit)).toContain('便利店')
    expect(s.state.pending).toEqual([])
    expect(own(s)).toHaveLength(2)

    await told({ type: 'note_job', params: { job: '店員', name: '便利店', ended: '店收了' } })
    expect(own(s).map((j) => j.name)).toEqual(['轉角咖啡'])
    eachBranchReplays(s)
  })

  it('兩份邀約同一個職稱：用職稱答應或不去都被拒絕', async () => {
    const { s, told } = stage()
    await told(note())
    await told(note({ name: '便利店', place: HOME }))
    for (const type of ['take_job', 'quit_job']) {
      const r = await run(s, cmd('ui', type, { job: '店員' }))
      expect(rejects(r), type).toContain('轉角咖啡')
      expect(rejects(r), type).toContain('便利店')
    }
    expect(own(s).every((j) => j.offered !== undefined)).toBe(true)
    expect(own(s)).toHaveLength(2)
  })

  it('故事工作和組織的職位同名：用職稱記不改任何一份', async () => {
    const { s, told } = stage()
    await hireStudio(s)
    await hired(s, told, { title: '助理' })
    const before = structuredClone(schedules(s))
    const r = await told({ type: 'note_job', params: { job: '助理', days: '週一' } })
    expect(rejects(r)).toContain('星橋直播工作室')
    expect(rejects(r)).toContain('轉角咖啡')
    expect(schedules(s)).toEqual(before)
  })

  it('還沒答應時同一家店換了職稱：還是那一份邀約，卡換成新職稱', async () => {
    const { s, told } = stage()
    await told(note())
    const id = jobId(s)
    await told(note({ title: '咖啡師', pay: 25 }))
    expect(own(s).map((j) => [j.id, j.title, j.pay.amount])).toEqual([[id, '咖啡師', 25]])
    expect(s.state.pending.map((p) => p.title)).toEqual(['到轉角咖啡當咖啡師'])
    eachBranchReplays(s)
  })

  it('入職後升職：帶 id 或只寫店名都改原本那份；同名的店在別的地方才是另一份', async () => {
    for (const params of [(key: string) => ({ job: key, title: '店長', pay: 25 }), () => ({ ...CAFE, title: '店長', pay: 25 }), () => ({ ...CAFE, place: undefined, title: '店長', pay: 25 })]) {
      const { s, told } = stage()
      const key = await hired(s, told)
      const r = await told({ type: 'note_job', params: params(key) })
      expect(s.state.pending).toEqual([])
      expect(own(s).map((j) => [j.id, j.title, j.pay.amount])).toEqual([[key, '店長', 25]])
      expect(jobs(s).map((j) => j.title)).toEqual(['店長'])
      const line = conds(r)[0]!
      expect(line.text).toContain('店長')
      expect(undoChange(s, line.eventId).ok).toBe(true)
      expect(own(s).map((j) => [j.title, j.pay.amount])).toEqual([['店員', 18]])
      eachBranchReplays(s)
    }
    const other = stage()
    await hired(other.s, other.told)
    await other.told(note({ place: HOME, title: '店長' }))
    expect(own(other.s).map((j) => [j.title, j.place])).toEqual([['店員', SHOP], ['店長', HOME]])
  })

  it('萃取說明寫了升職、換職位怎麼記', async () => {
    const { s, told } = stage()
    await hired(s, told)
    expect(prompt(s, 'extraction')).toMatch(/升職、換職位.*title 寫新職稱/)
  })

  it('同一輪改了兩個欄位：撤銷前一次不動後一次', async () => {
    const { s, told } = stage()
    const key = await hired(s, told)
    const r = await told({ type: 'note_job', params: { job: key, pay: 20 } }, { type: 'note_job', params: { job: key, days: ['週一'] } })
    const [first, second] = conds(r)
    expect(undoChange(s, first!.eventId).ok).toBe(true)
    expect(own(s)[0].pay.amount).toBe(18)
    expect(schedules(s)[key]).toEqual({ days: [0], from: 17 * 60 })
    expect(undoChange(s, second!.eventId).ok).toBe(true)
    expect(schedules(s)[key]).toEqual({ days: [2, 4, 5], from: 17 * 60 })
    eachBranchReplays(s)
  })

  it('同一欄後面又改過：前一次不能撤銷並寫理由；後一次撤銷之後就可以', async () => {
    const { s, told } = stage()
    const key = await hired(s, told)
    const r = await told({ type: 'note_job', params: { job: key, pay: 20 } }, { type: 'note_job', params: { job: key, pay: 22 } })
    const [first, second] = conds(r)
    expect(first!.undoable).toBe(false)
    expect(first!.undoWhy).toContain('薪水')
    expect(second!.undoable).toBe(true)
    expect(undoChange(s, first!.eventId).ok).toBe(false)
    expect(own(s)[0].pay.amount).toBe(22)
    expect(undoChange(s, second!.eventId).ok).toBe(true)
    expect(undoChange(s, first!.eventId).ok).toBe(true)
    expect(own(s)[0].pay.amount).toBe(18)
    eachBranchReplays(s)
  })

  it('組織工作的上班日也一樣：撤銷只退那一次改的', async () => {
    const { s, told } = stage()
    await hireStudio(s)
    const r = await told({ type: 'note_job', params: { job: XQ, days: '週一' } }, { type: 'note_job', params: { job: XQ, from: '19:00' } })
    const [first] = conds(r)
    expect(undoChange(s, first!.eventId).ok).toBe(true)
    expect(schedules(s)[XQ]).toEqual({ from: 19 * 60 })
    const x = stage()
    await hireStudio(x.s)
    const two = await x.told({ type: 'note_job', params: { job: XQ, days: '週一' } }, { type: 'note_job', params: { job: XQ, days: '週二' } })
    expect(conds(two)[0]!.undoable).toBe(false)
    expect(conds(two)[0]!.undoWhy).toContain('上班日')
    eachBranchReplays(x.s)
  })
})

describe('正文寫主角答應了：note_job 帶 taken（ADR 0068）', () => {
  const notices = (s: Session) => turnChanges(s).flatMap((l) => (l.notice ? [l.notice] : []))
  const taken = (more: Record<string, unknown> = {}) => note({ ...more, taken: true })

  it('地點還沒有：先建地點再入職，不出卡，一則通知', async () => {
    const { s, told } = stage()
    const r = await told(taken({ place: '河堤邊的小店' }))
    expect(rejects(r)).toBe('')
    expect(s.state.pending).toEqual([])
    expect(own(s)).toMatchObject([{ name: '轉角咖啡', title: '店員' }])
    expect(own(s)[0].offered).toBeUndefined()
    expect(q(s, 'core.space.find', '河堤邊的小店').id).toBe(own(s)[0].place)
    expect(notices(s)).toEqual(['主角答應到轉角咖啡當店員（時薪 ¥18）。'])
    eachBranchReplays(s)
  })

  it('還沒答應的邀約：改了條件或內容沒變，帶 taken 都直接入職', async () => {
    for (const more of [{ pay: 20 }, {}]) {
      const { s, told } = stage()
      await told(note())
      const r = await told(taken({ ...more, job: jobId(s) }))
      expect(rejects(r)).toBe('')
      expect(s.state.pending).toEqual([])
      expect(own(s)).toHaveLength(1)
      expect(own(s)[0].offered).toBeUndefined()
      expect(own(s)[0].pay.amount).toBe(more.pay ?? 18)
      expect(notices(s)).toEqual([`主角答應到轉角咖啡當店員（時薪 ¥${more.pay ?? 18}）。`])
    }
  })

  it('已經在做的工作帶 taken：只改條件，不算又答應一次', async () => {
    const { s, told } = stage()
    await hired(s, told)
    const r = await told(taken({ pay: 25 }))
    expect(rejects(r)).toBe('')
    expect(evs(s, 'job_taken').filter((e) => e.turn === s.state.turn)).toEqual([])
    expect(own(s)).toMatchObject([{ pay: { amount: 25 } }])
    expect(notices(s)).toEqual(['轉角咖啡的工作條件改成：時薪 ¥25。'])
  })

  it('玩家這一輪在卡上按了不去，正文寫成答應了也不記', async () => {
    const { s, next, told } = stage()
    await told(note())
    next.commands = [taken()]
    const r = await answer(s, 'decline')
    expect(rejects(r)).toContain('你這一輪說了不要')
    expect(own(s)).toEqual([])
  })
})

describe('真 AI 複測：招人的說法、辭職寫成離職、去上班就是答應', () => {
  const leave = (org?: string) => ({ type: 'leave_job', params: org === undefined ? {} : { org } })
  const quit = (job: string) => ({ type: 'quit_job', params: { job } })
  const said = (...commands: unknown[]) => JSON.stringify({ commands })
  /** 入職轉角咖啡，下一句話的意圖是 commands */
  async function working(...commands: unknown[]) {
    const x = stage({ intent: [NONE, said(...commands)] })
    const key = await hired(x.s, x.told)
    return { ...x, key }
  }

  it('招人的常見說法都送記法；一般的閒話不送', async () => {
    const lines = ['店裡正缺人', '你們缺不缺人', '門口貼著招工', '老闆想請人幫忙', '最近人手不夠', '那明天來吧', '明天過來看看', '先試一天', '這裡在徵人', '招聘啟事', '工資當天結', '下週過去顧店']
    for (const line of lines) {
      const { s } = stage()
      await runTurn(s, line)
      expect(prompt(s, 'extraction'), line).toContain('note_job')
    }
    for (const line of ['看看窗外', '明天天氣不知道怎樣', '店員端來一杯咖啡', '請朋友吃飯', '來試試這件外套']) {
      const { s } = stage()
      await runTurn(s, line)
      expect(prompt(s, 'extraction'), line).not.toContain('note_job')
    }
  })

  it('辭故事工作寫成 leave_job：轉給 quit_job，出辭職的確認卡，不報錯', async () => {
    for (const org of ['轉角咖啡', '咖啡店', '羅姐', undefined]) {
      const { s, key } = await working(leave(org))
      const r = await runTurn(s, '我不做咖啡店了')
      expect(rejects(r), String(org)).toBe('')
      expect(s.state.pending.map((p) => p.title), String(org)).toEqual(['辭掉轉角咖啡的工作'])
      expect(own(s)).toHaveLength(1)
      await answer(s, 'confirm')
      expect(own(s)).toEqual([])
      expect(evs(s, 'job_ended').map((e) => any(e.payload).id)).toEqual([key])
      eachBranchReplays(s)
    }
  })

  it('還沒答應的邀約寫成 leave_job：直接不去', async () => {
    const x = stage({ intent: [NONE, said(leave('咖啡店'))] })
    await x.told(note())
    const r = await runTurn(x.s, '我不做咖啡店了')
    expect(rejects(r)).toBe('')
    expect(own(x.s)).toEqual([])
    expect(evs(x.s, 'job_dropped')).toHaveLength(1)
  })

  it('意圖同時送 quit_job 和 leave_job：辭一次，哪一邊都不報錯', async () => {
    for (const commands of [[quit('轉角咖啡'), leave('咖啡店')], [leave('咖啡店'), quit('轉角咖啡')]]) {
      const { s } = await working(...commands)
      const r = await runTurn(s, '我不做咖啡店了')
      expect(rejects(r)).toBe('')
      expect(own(s)).toEqual([])
      expect(evs(s, 'job_ended')).toHaveLength(1)
      eachBranchReplays(s)
    }
  })

  it('萃取送 leave_job：轉給 quit_job 照記、通知（ADR 0068）；這一輪工作已經結束了就不理', async () => {
    const a = stage()
    await hired(a.s, a.told)
    const r = await a.told(leave('轉角咖啡'))
    expect(rejects(r)).toBe('')
    expect(own(a.s)).toEqual([])
    expect(a.s.state.pending).toEqual([])
    expect(evs(a.s, 'job_ended')).toHaveLength(1)
    expect(turnChanges(a.s).flatMap((l) => (l.notice ? [l.notice] : []))).toEqual(['主角辭掉了轉角咖啡的工作'])
    eachBranchReplays(a.s)

    const b = stage()
    const key = await hired(b.s, b.told)
    const r2 = await b.told({ type: 'note_job', params: { job: key, ended: '店收了' } }, leave('轉角咖啡'))
    expect(rejects(r2)).toBe('')
    expect(own(b.s)).toEqual([])
  })

  it('組織的工作照舊；沒有故事工作時照舊「沒有這個組織」；分不出哪一份時寫明', async () => {
    const none = stage()
    expect(rejects(await run(none.s, cmd('ui', 'leave_job', { org: '咖啡店' })))).toContain('沒有這個組織')

    const member = stage()
    await hireStudio(member.s)
    await hired(member.s, member.told)
    expect(rejects(await run(member.s, cmd('intent', 'leave_job', { org: '星橋' })))).toContain('要先解約')
    expect(rejects(await run(member.s, cmd('intent', 'leave_job', { org: '羅姐' })))).toContain('沒有這個組織')
    await run(member.s, cmd('intent', 'leave_job', { org: '咖啡店' }))
    expect(member.s.state.pending.map((p) => p.title)).toEqual(['辭掉轉角咖啡的工作'])

    const two = stage()
    await hired(two.s, two.told)
    await hired(two.s, two.told, { name: '便利店', place: HOME })
    const r = await run(two.s, cmd('intent', 'leave_job', { org: '羅姐' }))
    expect(rejects(r)).toContain('轉角咖啡')
    expect(rejects(r)).toContain('便利店')
    expect(own(two.s)).toHaveLength(2)
  })

  it('意圖說明：有故事工作時兩段都指到 quit_job，並有「去上開店班＝答應」的例子', async () => {
    const x = stage()
    await x.told()
    expect(prompt(x.s, 'intent')).not.toContain('quit_job')
    await x.told(note())
    const text = prompt(x.s, 'intent')
    expect(text).toContain('辭職、離開 → leave_job（故事裡的店不是組織，辭那份用 quit_job）')
    expect(text).toContain('「我不做咖啡店了」')
    expect(text).toMatch(/「我去上開店班」.*take_job.*work_shift/)
  })
})

describe('找工作共用同一個比對（AI-95）', () => {
  const REFS = ['轉角咖啡', '店員', '轉角咖啡店員', '轉角咖啡的店員', '咖啡店', '咖啡店員', '轉角咖啡的工作']
  const said = (...commands: unknown[]) => JSON.stringify({ commands })
  const c = (type: string, params: Record<string, unknown>) => ({ type, params })
  const offered = async () => {
    const x = stage()
    await x.told(note())
    return x
  }
  const working = async () => {
    const x = stage()
    await hired(x.s, x.told)
    await go(x.s, SHOP)
    return x
  }
  const both = async (other: string) => {
    const x = stage()
    await hired(x.s, x.told)
    await hired(x.s, x.told, { name: other, place: HOME })
    return x
  }

  it('take_job、work_shift、quit_job、note_job、leave_job 轉接：id、店名、職稱、店名＋職稱、部分相符都認', async () => {
    for (const ref of ['id', ...REFS]) {
      const job = (s: Session) => (ref === 'id' ? jobId(s) : ref)

      const a = await offered()
      expect(rejects(await run(a.s, cmd('ui', 'take_job', { job: job(a.s) }))), `take_job ${ref}`).toBe('')
      expect(own(a.s)[0].offered, `take_job ${ref}`).toBeUndefined()

      const b = await working()
      expect(rejects(await run(b.s, cmd('ui', 'work_shift', { job: job(b.s) }))), `work_shift ${ref}`).toBe('')
      expect(evs(b.s, 'shift_worked'), `work_shift ${ref}`).toHaveLength(1)

      const d = await working()
      await d.told(c('note_job', { job: job(d.s), pay: 20 }))
      expect(own(d.s).map((j) => j.pay.amount), `note_job ${ref}`).toEqual([20])

      const e = await offered()
      expect(rejects(await run(e.s, cmd('ui', 'quit_job', { job: job(e.s) }))), `quit_job ${ref}`).toBe('')
      expect(own(e.s), `quit_job ${ref}`).toEqual([])

      if (ref === 'id') continue
      const f = await offered()
      expect(rejects(await run(f.s, cmd('intent', 'leave_job', { org: ref }))), `leave_job ${ref}`).toBe('')
      expect(own(f.s), `leave_job ${ref}`).toEqual([])
    }
  })

  it('組織的工作也認「組織名＋職稱」', async () => {
    const { s } = stage()
    await hireStudio(s)
    await go(s, STUDIO)
    await wait(s, '14:00')
    expect(rejects(await run(s, cmd('ui', 'work_shift', { job: '星橋直播工作室的助理' })))).toBe('')
    expect(evs(s, 'shift_worked')).toHaveLength(1)
  })

  it('對到兩份以上照舊拒絕並列出；寫了店名＋職稱就分得出來', async () => {
    const x = await both('街口咖啡')
    // 兩家都不在這裡，「上班」也分不出來
    await go(x.s, 'university')
    expect(x.s.state.locationId).toBe('university')
    for (const ref of ['店員', '咖啡店']) {
      for (const [type, params] of [['quit_job', { job: ref }], ['note_job', { job: ref, pay: 30, per: 'hour' }], ['work_shift', { job: ref }]] as const) {
        const why = rejects(await run(x.s, cmd(type === 'note_job' ? 'system' : 'ui', type, params)))
        expect(why, `${type} ${ref}`).toContain('轉角咖啡')
        expect(why, `${type} ${ref}`).toContain('街口咖啡')
      }
    }
    expect(own(x.s).map((j) => j.pay.amount)).toEqual([18, 18])
    await run(x.s, cmd('system', 'note_job', { job: '街口咖啡店員', pay: 30, per: 'hour' }))
    expect(own(x.s).map((j) => j.pay.amount)).toEqual([18, 30])
    // 人在其中一家：上班照舊算這一家
    await go(x.s, SHOP)
    expect(rejects(await run(x.s, cmd('ui', 'work_shift', { job: '店員' })))).toBe('')
    expect(evs(x.s, 'shift_worked').map((e) => any(e.payload).job)).toEqual([own(x.s)[0].id])
  })

  it('打字「我去上開店班」：job 寫成店名＋職稱，答應了也上到班', async () => {
    const ref = '轉角咖啡店員'
    const take = c('take_job', { job: ref })
    const shift = c('work_shift', { job: ref })
    for (const order of ['take', 'answer-take']) {
      let reply = NONE
      const x = stage({ reply: () => reply })
      await x.told(note())
      await go(x.s, SHOP)
      // 前往會讓卡作廢：再談一次同一份，卡重出
      await x.told(note({ pay: 20 }))
      const answer = c('answer', { requestId: x.s.state.pending[0]!.id, answer: 'confirm' })
      const commands = order === 'take' ? [take, shift] : [answer, take, shift]
      reply = said(...commands)
      const r = await runTurn(x.s, '我去上開店班。')
      expect(rejects(r), order).toBe('')
      expect(evs(x.s, 'job_taken'), order).toHaveLength(1)
      expect(evs(x.s, 'shift_worked'), order).toHaveLength(1)
      // 卡也收掉了，不會留一張「答應／不去」給已經入職的工作
      expect(x.s.state.pending, order).toEqual([])
      expect(evs(x.s, 'confirmed'), order).toHaveLength(1)
      eachBranchReplays(x.s)
    }
  })

  it('同一輪已經答應的那一份，重複的 take_job 不會換成答應另一家', async () => {
    let reply = NONE
    const { s, told } = stage({ reply: () => reply })
    await told(note())
    await told(note({ name: '街口咖啡', place: HOME }))
    reply = said(c('take_job', { job: '轉角咖啡' }), c('take_job', { job: '轉角咖啡' }), c('take_job', { job: '轉角咖啡店員' }))
    const r = await runTurn(s, '轉角那家我去')
    expect(rejects(r)).toBe('')
    expect(own(s).map((j) => [j.name, j.offered === undefined])).toEqual([['轉角咖啡', true], ['街口咖啡', false]])
  })
})

describe('沒有合約範本的職位：正文寫主角應徵上了照記（ADR 0068）', () => {
  const KTV = 'org_neon'
  const member = (s: Session, org = KTV) => q(s, 'organization.memberOf', org)
  const notices = (s: Session) => turnChanges(s).flatMap((l) => (l.notice ? [l.notice] : []))
  /** 萃取照工作的記法寫：店名是組織、主角答應了 */
  const hiredAt = (more: Record<string, unknown> = {}) => ({ type: 'note_job', params: { name: '霓虹唱享 KTV', title: '包廂服務員', pay: 21, per: 'hour', hours: 6, taken: true, ...more } })
  const apply = () => ({ type: 'apply_job', params: { org: KTV } })
  const atKtv = (o: Opt = {}) => {
    const x = stage(o)
    x.s.state.locationId = 'fsic_15f_ktv'
    return x
  }

  it('直接入職、不出卡、一則通知、班表記著；同一輪寫兩次、下一輪又提到都不再記', async () => {
    const { s, told } = atKtv()
    const r = await told(hiredAt({ days: ['週三'] }), hiredAt({ days: ['週三'] }))
    expect(rejects(r)).toBe('')
    expect(member(s)).toMatchObject({ position: 'server' })
    expect(evs(s, 'org_joined')).toHaveLength(1)
    expect(own(s)).toEqual([])
    expect(schedules(s)[KTV]).toMatchObject({ days: [2], hours: 6, pay: { amount: 21 } })
    expect(s.state.pending).toEqual([])
    expect(notices(s)).toEqual([expect.stringMatching(/^主角成為霓虹唱享 KTV的包廂服務員（.+）。$/)])
    eachBranchReplays(s)
    const again = await told(hiredAt())
    expect(rejects(again)).toBe('')
    expect(evs(s, 'org_joined')).toHaveLength(1)
    expect(notices(s)).toEqual([])
  })

  it('玩家自己應徵、正文同一輪又寫：只記一次，沒有「替你決定」的通知', async () => {
    const { s, told } = atKtv({ intent: [JSON.stringify({ commands: [apply()] })] })
    await told(hiredAt())
    expect(evs(s, 'org_joined')).toHaveLength(1)
    expect(own(s)).toEqual([])
    expect(notices(s)).toEqual([])
  })

  it('和玩家自己應徵是同一個決定：卡上按了不要，正文寫成應徵上了也不記', async () => {
    const x = atKtv({ intent: [JSON.stringify({ commands: [{ ...apply(), ask: true }] })] })
    await x.told()
    expect(x.s.state.pending.map((p) => p.title)).toEqual(['到霓虹唱享 KTV當包廂服務員'])
    x.next.commands = [hiredAt()]
    const r = await answer(x.s, 'decline')
    expect(rejects(r)).toContain('你這一輪說了不要')
    expect(member(x.s)).toBeNull()
  })

  it('沒寫主角答應的、要簽約的、寫別的店名的：不入職', async () => {
    const a = atKtv()
    await a.told(hiredAt({ taken: false }))
    expect(member(a.s)).toBeNull()

    const b = stage()
    b.s.state.locationId = STUDIO
    await b.told(hiredAt({ name: '星橋直播工作室', title: '助理' }))
    expect(member(b.s, XQ)).toBeNull()

    const c = atKtv()
    await c.told(hiredAt({ name: '轉角咖啡' }))
    expect(member(c.s)).toBeNull()
  })
})

describe('要簽合約的職位：正文寫主角錄取了、簽了（ADR 0068）', () => {
  const TITLE = '簽下星橋直播工作室的助理勞務協議'
  const notices = (s: Session) => turnChanges(s).flatMap((l) => (l.notice ? [l.notice] : []))
  const member = (s: Session) => q(s, 'organization.memberOf', XQ)
  const contracts = (s: Session) => (q(s, 'contract.contracts') as any[]).filter((c) => c.party === XQ)
  const offers = (s: Session) => (q(s, 'contract.offers') as any[]).filter((c) => c.party === XQ)
  const hiredAt = (more: Record<string, unknown> = {}) => ({ type: 'note_job', params: { name: '星橋直播工作室', title: '助理', pay: 31, per: 'hour', hours: 8, ...more } })
  const SIGNED = { taken: true, signed: true }
  const atStudio = (o: Opt = {}) => {
    const x = stage(o)
    x.s.state.locationId = STUDIO
    return x
  }

  it('正文寫簽了：邀約直接成立、入職、一則通知、班表記著；再提到不再記', async () => {
    const { s, told } = atStudio()
    const r = await told(hiredAt({ ...SIGNED, days: ['週三'] }), hiredAt(SIGNED))
    expect(rejects(r)).toBe('')
    expect(contracts(s)).toHaveLength(1)
    expect(offers(s)).toEqual([])
    expect(member(s)).toMatchObject({ position: 'assistant' })
    expect(schedules(s)[XQ]).toMatchObject({ days: [2] })
    expect(s.state.pending).toEqual([])
    expect(notices(s)).toHaveLength(1)
    expect(notices(s)[0]).toContain('主角和星橋直播工作室簽下助理勞務協議')
    expect(notices(s)[0]).toContain('助理')
    eachBranchReplays(s)
    const again = await told(hiredAt(SIGNED))
    expect(rejects(again)).toBe('')
    expect(contracts(s)).toHaveLength(1)
    expect(notices(s)).toEqual([])
  })

  it('寫的是另一個職位：照那個職位的合約', async () => {
    const { s, told } = atStudio()
    await told(hiredAt({ ...SIGNED, title: '主播' }))
    expect(contracts(s)).toMatchObject([{ template: 'streamer_standard', position: 'streamer' }])
    expect(member(s)).toMatchObject({ position: 'streamer' })
  })

  it('只寫錄取：出邀約、卡上簽；按了才入職', async () => {
    const { s, told } = atStudio()
    const r = await told(hiredAt())
    expect(rejects(r)).toBe('')
    expect(offers(s)).toHaveLength(1)
    expect(contracts(s)).toEqual([])
    expect(s.state.pending.map((p) => p.title)).toEqual([TITLE])
    expect(s.state.pending[0]!.unanswered).toContain('「合約」')
    expect(notices(s)).toEqual([])
    await answer(s, 'confirm')
    expect(member(s)).toMatchObject({ position: 'assistant' })
    expect(contracts(s)).toHaveLength(1)
  })

  it('答應去做、沒提合約：一樣出卡，紀要寫等你簽（條款還沒看過）', async () => {
    const { s, told } = atStudio()
    await told(hiredAt({ taken: true }))
    expect(contracts(s)).toEqual([])
    expect(s.state.pending.map((p) => p.title)).toEqual([TITLE])
    expect(s.state.records.at(-1)!.facts.join()).toContain('等你簽')
    // 下一輪又提到：邀約已經在，不重出卡也不報錯
    const again = await told(hiredAt())
    expect(rejects(again)).toBe('')
    expect(offers(s)).toHaveLength(1)
    expect(s.state.pending).toEqual([])
    // 後來簽了：直接成立
    await told(hiredAt(SIGNED))
    expect(member(s)).toMatchObject({ position: 'assistant' })
    expect(contracts(s)).toHaveLength(1)
  })

  it('玩家先應徵拿到邀約、正文寫簽了（工作的記法）：簽那一份，不多一份', async () => {
    const { s, told } = atStudio({ intent: [JSON.stringify({ commands: [{ type: 'apply_job', params: { org: XQ } }] })] })
    const r = await told(hiredAt(SIGNED))
    expect(rejects(r)).toBe('')
    expect(contracts(s)).toHaveLength(1)
    expect(offers(s)).toEqual([])
    expect(notices(s)).toHaveLength(1)
  })

  it('和玩家簽約是同一個決定：卡上按了不要，正文寫簽了也不記', async () => {
    const x = atStudio()
    await x.told(hiredAt())
    expect(x.s.state.pending.map((p) => p.title)).toEqual([TITLE])
    x.next.commands = [hiredAt(SIGNED)]
    const r = await answer(x.s, 'decline')
    expect(rejects(r)).toContain('你這一輪說了不要')
    expect(member(x.s)).toBeNull()
  })

  it('萃取同時送 sign_contract 和簽了的 note_job：簽一次、不報錯', async () => {
    const x = atStudio()
    await x.told(hiredAt())
    const offer = offers(x.s)[0].id
    const r = await x.told({ type: 'sign_contract', params: { offer } }, hiredAt(SIGNED))
    expect(rejects(r)).toBe('')
    expect(contracts(x.s)).toHaveLength(1)
    expect(notices(x.s)).toHaveLength(1)
  })

  it('玩家這一輪回絕了邀約，正文寫簽了、答應了也不記、不重出', async () => {
    for (const more of [SIGNED, { taken: true }]) {
      const x = atStudio({ reply: () => (x.s.state.turn === 2 ? JSON.stringify({ commands: [{ type: 'decline_offer', params: { offer: offers(x.s)[0].id } }] }) : NONE) })
      await x.told(hiredAt())
      await x.told(hiredAt(more))
      expect(contracts(x.s)).toEqual([])
      expect(offers(x.s)).toEqual([])
      expect(x.s.state.pending).toEqual([])
      expect(member(x.s)).toBeNull()
    }
  })

  it('沒在組織的店名、沒記錄的面試：什麼都沒有', async () => {
    const { s, told } = atStudio()
    await told(hiredAt({ ...SIGNED, name: '轉角咖啡' }))
    expect(offers(s)).toEqual([])
    expect(member(s)).toBeNull()
  })

  it('給萃取的說明寫明簽了怎麼記', async () => {
    const x = atStudio()
    await x.told()
    expect(x.fake.calls.filter((c) => c.task === 'extraction').map((c) => c.system + c.user).join('')).not.toContain('"signed"')
    await runTurn(x.s, '我來面試')
    expect(x.fake.calls.filter((c) => c.task === 'extraction').map((c) => c.system + c.user).join('')).toContain('"signed": true')
  })
})

describe('審查：玩家說不要的、結薪、通知（ADR 0068）', () => {
  const notices = (s: Session) => turnChanges(s).flatMap((l) => (l.notice ? [l.notice] : []))
  const bank = (s: Session) => q(s, 'economy.balance') as number
  const taken = note({ taken: true })

  it('打字說不去邀約：同一輪正文寫答應了、又提一次條件都不記', async () => {
    for (const told of [[taken], [note()], [note({ pay: 22, taken: true })], [note({ name: '轉角咖啡店', taken: true })]]) {
      const x = stage({ reply: () => (x.s.state.turn === 2 ? JSON.stringify({ commands: [{ type: 'quit_job', params: { job: '轉角咖啡' } }] }) : NONE) })
      await x.told(note())
      expect(x.s.state.pending.map((p) => p.title)).toEqual(['到轉角咖啡當店員'])
      const r = await x.told(...told)
      expect(rejects(r)).toContain('你這一輪說了不要')
      expect(own(x.s)).toEqual([])
      expect(x.s.state.pending).toEqual([])
      eachBranchReplays(x.s)
    }
  })

  it('正文同一批寫不去和答應了：兩種順序最後都沒有這份工作', async () => {
    const quit = { type: 'quit_job', params: { job: '轉角咖啡' } }
    for (const batch of [[quit, taken], [taken, quit]]) {
      const { s, told } = stage()
      await told(note())
      await told(...batch)
      expect(own(s).filter((j) => j.offered === undefined)).toEqual([])
    }
  })

  it('辭職卡按了不要：正文寫店家不用了、辭了都不記', async () => {
    const ended = () => ({ type: 'note_job', params: { job: '轉角咖啡', ended: '主角不做了' } })
    const leave = { type: 'leave_job', params: { org: '轉角咖啡' } }
    for (const batch of [() => [ended()], () => [ended(), leave], () => [leave, ended()]]) {
      let quitting = false
      const x = stage({ reply: () => (quitting ? JSON.stringify({ commands: [{ type: 'quit_job', params: { job: '轉角咖啡' }, ask: true }] }) : NONE) })
      await hired(x.s, x.told)
      // 還在問：不記
      quitting = true
      const asked = await x.told(ended())
      quitting = false
      expect(x.s.state.pending.map((p) => p.title)).toEqual(['辭掉轉角咖啡的工作'])
      expect(rejects(asked)).toContain('還在等你回答')
      expect(own(x.s)).toHaveLength(1)
      x.next.commands = batch()
      await answer(x.s, 'decline')
      expect(own(x.s)).toHaveLength(1)
      expect(own(x.s)[0].offered).toBeUndefined()
      eachBranchReplays(x.s)
    }
  })

  it('正文寫店家不用主角了：記並通知', async () => {
    const { s, told } = stage()
    await hired(s, told)
    await told({ type: 'note_job', params: { job: jobId(s), ended: '生意不好' } })
    expect(own(s)).toEqual([])
    expect(notices(s)).toEqual(['主角不在轉角咖啡工作了（生意不好）。'])
  })

  it('組織入職的通知帶薪水', async () => {
    const { s, told } = stage()
    s.state.locationId = 'fsic_15f_ktv'
    await told({ type: 'note_job', params: { name: '霓虹唱享 KTV', title: '服務員', taken: true } })
    expect(notices(s)).toHaveLength(1)
    expect(notices(s)[0]).toMatch(/^主角成為霓虹唱享 KTV的包廂服務員（.*¥.*）。$/)
  })

  it('辭職結薪只入一次：正文的 earn 寫在 leave_job 前後都一樣', async () => {
    const earn = { type: 'earn', params: { amount: 1800, what: '結清的薪水', from: '霓虹唱享 KTV', account: 'bank' } }
    const leave = { type: 'leave_job', params: { org: '霓虹唱享 KTV' } }
    const story = { type: 'earn', params: { amount: 1800, what: '結清的薪水', from: '轉角咖啡', account: 'bank' } }
    for (const [org, batch] of [[true, [earn, leave]], [true, [leave, earn]], [false, [story, { type: 'leave_job', params: { org: '轉角咖啡' } }]], [false, [{ type: 'leave_job', params: { org: '轉角咖啡' } }, story]]] as const) {
      const x = stage()
      if (org) {
        x.s.state.locationId = 'fsic_15f_ktv'
        await x.told({ type: 'note_job', params: { name: '霓虹唱享 KTV', title: '服務員', taken: true } })
      } else await hired(x.s, x.told)
      const key = jobs(x.s).find((j) => j.orgName === (org ? '霓虹唱享 KTV' : '轉角咖啡')).key
      resolveCommands(x.s, [{ id: 'w1', tier: 1, source: 'system', type: 'accrue_wage', params: { ref: key, name: org ? '霓虹唱享 KTV' : '轉角咖啡', base: 1800, amount: 1800 } }], { ambient: false })
      const before = bank(x.s)
      await x.told(...batch.map((c) => structuredClone(c)))
      expect(bank(x.s) - before, JSON.stringify(batch)).toBe(1800)
      expect(jobs(x.s).find((j) => j.key === key)).toBeUndefined()
      eachBranchReplays(x.s)
    }
  })
})

describe('打字說不去組織、簽約後多送一次、錄取沒回答出卡（ADR 0068）', () => {
  const KTV = 'org_neon'
  const KTV_CARD = '到霓虹唱享 KTV當包廂服務員'
  const member = (s: Session, org: string) => q(s, 'organization.memberOf', org)
  const offers = (s: Session) => q(s, 'contract.offers') as any[]
  const notices = (s: Session) => turnChanges(s).flatMap((l) => (l.notice ? [l.notice] : []))
  const ktv = (more: Record<string, unknown> = {}) => ({ type: 'note_job', params: { name: '霓虹唱享 KTV', title: '包廂服務員', pay: 21, per: 'hour', hours: 6, ...more } })
  const xq = (more: Record<string, unknown> = {}) => ({ type: 'note_job', params: { name: '星橋直播工作室', title: '助理', pay: 31, per: 'hour', hours: 8, ...more } })
  const at = (loc: string, o: Opt = {}) => {
    const x = stage(o)
    x.s.state.locationId = loc
    return x
  }
  /** 第 n 輪玩家打字：意圖解析送這個指令 */
  const typed = (turn: () => number, n: number, command: { type: string; params: Record<string, unknown> }) => () => (turn() === n ? JSON.stringify({ commands: [command] }) : NONE)

  it('打字說不去有邀約的組織：回絕邀約，同一輪正文寫簽了、答應了都不記；下一輪改口照記', async () => {
    const quit = { type: 'quit_job', params: { job: '星橋直播工作室' } }
    for (const told of [[xq({ taken: true, signed: true })], [xq({ taken: true })], [xq()], [xq({ name: '星橋', signed: true })], [xq({ name: undefined, signed: true })]]) {
      let turn = 0
      const x = at(STUDIO, { reply: typed(() => turn, 2, quit) })
      turn = 1
      await x.told(xq())
      expect(offers(x.s)).toHaveLength(1)
      turn = 2
      const r = await x.told(...told.map((c) => structuredClone(c)), { type: 'sign_contract', params: { offer: '助理勞務協議' } })
      expect(member(x.s, XQ), JSON.stringify(told)).toBeNull()
      expect(offers(x.s)).toEqual([])
      expect(x.s.state.pending).toEqual([])
      expect(rejects(r)).toContain('你這一輪說了不要')
      expect(rejects(r)).not.toContain('沒有這份工作')
      eachBranchReplays(x.s)
      turn = 3
      await x.told(xq({ taken: true, signed: true }))
      expect(member(x.s, XQ)).toMatchObject({ position: 'assistant' })
    }
  })

  it('沒有邀約的組織（KTV、或要簽約但還沒出邀約）也記住：quit_job、leave_job 都算', async () => {
    for (const [loc, org, quit, told] of [
      ['fsic_15f_ktv', KTV, { type: 'quit_job', params: { job: '霓虹唱享 KTV' } }, ktv({ taken: true })],
      ['fsic_15f_ktv', KTV, { type: 'quit_job', params: { job: '霓虹唱享 KTV' } }, ktv()],
      ['fsic_15f_ktv', KTV, { type: 'leave_job', params: { org: KTV } }, ktv({ taken: true })],
      ['fsic_15f_ktv', KTV, { type: 'quit_job', params: { job: '霓虹唱享 KTV' } }, ktv({ name: undefined, taken: true })],
      [STUDIO, XQ, { type: 'quit_job', params: { job: '星橋直播工作室' } }, xq({ taken: true, signed: true })],
    ] as const) {
      let turn = 1
      const x = at(loc, { reply: typed(() => turn, 1, structuredClone(quit)) })
      const r = await x.told(structuredClone(told))
      expect(member(x.s, org), JSON.stringify([quit, told])).toBeNull()
      expect(offers(x.s)).toEqual([])
      expect(x.s.state.pending).toEqual([])
      expect(rejects(r)).toContain('你這一輪說了不要')
      expect(rejects(r)).not.toMatch(/沒有這份工作|不在/)
      eachBranchReplays(x.s)
    }
  })

  it('正文自己寫不去、又寫答應了（先不去）：不記', async () => {
    const x = at('fsic_15f_ktv')
    await x.told({ type: 'quit_job', params: { job: '霓虹唱享 KTV' } }, ktv({ taken: true }))
    expect(member(x.s, KTV)).toBeNull()
  })

  it('note_job signed 之後又送 sign_contract（寫合約名稱）：簽一次、沒有多出的行', async () => {
    const byName = [{ offer: '助理勞務協議' }, { offer: '星橋直播工作室' }]
    for (const params of byName) {
      for (const first of [true, false]) {
        const x = at(STUDIO)
        const sign = { type: 'sign_contract', params: { ...params } }
        const job = xq({ taken: true, signed: true })
        const r = await x.told(...(first ? [job, sign] : [sign, job]))
        expect(rejects(r), JSON.stringify([params, first])).toBe('')
        expect(member(x.s, XQ)).toMatchObject({ position: 'assistant' })
        expect(evs(x.s, 'contract_signed')).toHaveLength(1)
        expect(notices(x.s)).toHaveLength(1)
      }
    }
  })

  it('不用簽約的職位：正文寫錄取、主角還沒回答就出卡；按了才入職', async () => {
    const x = at('fsic_15f_ktv')
    const r = await x.told(ktv({ days: ['週三'] }), ktv())
    expect(rejects(r)).toBe('')
    expect(x.s.state.pending.map((p) => p.title)).toEqual([KTV_CARD])
    expect(member(x.s, KTV)).toBeNull()
    expect(notices(x.s)).toEqual([])
    eachBranchReplays(x.s)
    await answer(x.s, 'confirm')
    expect(member(x.s, KTV)).toMatchObject({ position: 'server' })
    expect(schedules(x.s)[KTV]).toMatchObject({ days: [2], hours: 6, pay: { amount: 21 } })
    expect(evs(x.s, 'org_joined')).toHaveLength(1)
  })

  it('卡上按了不要、同一輪又寫錄取：不再出；玩家自己應徵的卡在等時不多出一張', async () => {
    const x = at('fsic_15f_ktv')
    await x.told(ktv())
    x.next.commands = [ktv()]
    await answer(x.s, 'decline')
    expect(x.s.state.pending).toEqual([])
    expect(member(x.s, KTV)).toBeNull()
    eachBranchReplays(x.s)

    const y = at('fsic_15f_ktv', { intent: [JSON.stringify({ commands: [{ type: 'apply_job', params: { org: KTV }, ask: true }] })] })
    await y.told(ktv())
    expect(y.s.state.pending.map((p) => p.title)).toEqual([KTV_CARD])
    expect(member(y.s, KTV)).toBeNull()
  })
})
