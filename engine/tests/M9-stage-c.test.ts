// M9c 舞台的整合測試（dev/work/M9-wiring.md C 段；附錄 C 階段 10；INV-102、INV-103）：技能的加成、兩個夜場、查緝與開關，
// 加上照常過幾天與直播。魔都迷途的世界包與 lustincity.modules、假 AI。編號對著 C 段的五條，6、7 是另外加的。
// 組織、平台、商品用名稱或資料裡的關係去找，不寫死 id。偶遇、主動傳訊息、上班、上課、直播途中的事與查緝的機率改成 0（結果固定），
// 要它發生的那一條自己打開；權重、罰款、天數都是資料原本的。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { availableActions, runAction } from '../src/pipeline/actions'
import { answerCommand, runInstant, turnChanges } from '../src/pipeline/changes'
import { appView, deviceTab, deviceViews } from '../src/pipeline/device'
import { mapView } from '../src/pipeline/map'
import { availablePanels, runQuiet, statusTabs } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { routineClashes, runRoutine } from '../src/pipeline/routine'
import { createSession, moduleCtx, type Session } from '../src/pipeline/session'
import { saveGame } from '../src/pipeline/timeline'
import { regenerateTurn, rejudgeTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const HOUR = 60
const DAY = 24 * HOUR
/** 9 月 1 日（週一）是第 1 天 */
const day = (n: number, h = 0) => (n - 1) * DAY + h * HOUR

type Patch = (w: any) => void
const orgOf = (w: any, type: 'ktv' | 'club') => w.modules.organization.orgs.find((o: any) => o.type === type)
/** 開局就在那一家夜場的地點 */
const startIn = (type: 'ktv' | 'club'): Patch => (w) => void (w.start.locationId = orgOf(w, type).location)
const startAt = (locationId: string): Patch => (w) => void (w.start.locationId = locationId)
const clock = (time: number): Patch => (w) => void (w.start.time = time)
const bank = (amount: number): Patch => (w) => void (w.start.modules.economy.accounts = w.start.modules.economy.accounts.map((a: any) => ({ ...a, balance: a.id === 'bank' ? amount : 0 })))
/** 開局就會的技能：[名稱, 代號, 級] */
const knows = (...items: [string, string, number][]): Patch => (w) => void (w.start.modules.skills = { items: items.map(([name, to, level]) => ({ name, bonus: [{ to, level }] })) })
const calm: Patch = (w) => {
  for (const e of w.modules.organization.events) e.chance = 0
  for (const l of Object.values<any>(w.modules.organization.raid.levels)) l.chance = 0
  for (const t of w.modules.encounters.tables) t.chance = 0
  for (const e of w.modules.courses.interruptions) e.chance = 0
  w.modules.phone.proactive = { ...w.modules.phone.proactive, perDay: 0 }
  for (const p of Object.values<any>(w.modules.phone.people ?? {})) delete p.perDay
  for (const e of w.modules.livestream.events) e.chance = 0
}
type Outcome = 'clear' | 'fine' | 'held'
/** 上班的第一個小時一定有人來查；only：一定是那個結果（後勤與技能的規則照樣算） */
const raid = (only?: Outcome): Patch => (w) => {
  for (const l of Object.values<any>(w.modules.organization.raid.levels)) {
    l.chance = 1
    if (only) l.weights = (['clear', 'fine', 'held'] as const).map((o) => (o === only ? 100 : 0))
  }
}
/** 上班途中一定發生這一件 */
const event = (id: string): Patch => (w) => void (w.modules.organization.events.find((e: any) => e.id === id).chance = 1)

const patched = (patches: Patch[]) => (w: World): World => {
  const x = structuredClone(any(w))
  for (const p of [calm, ...patches]) p(x)
  return x
}

function stage(o: { patches?: Patch[]; without?: string[]; seed?: number } = {}) {
  const next: { intent: unknown[]; extraction: object } = { intent: [], extraction: {} }
  const { session, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '燈一盞一盞暗下來，她照自己的步調過了這段時間。',
      extraction: () => { const e = next.extraction; next.extraction = {}; return JSON.stringify({ narrativeLine: '過了一會兒', facts: [], ...e }) },
      summarization: JSON.stringify({ text: '這段日子的摘要。', keyFacts: [], facts: [] }),
      crowd: (r: any) => Array.from({ length: Number(/剛好 (\d+) 則/.exec(r.user)?.[1] ?? 0) }, (_, i) => JSON.stringify({ n: i + 1, who: `網友${i + 1}`, text: `第${i + 1}句` })).join('\n'),
    },
    lustincity.modules.filter((m) => !o.without?.includes(m.id)) as GameModule[],
    { world: patched(o.patches ?? []), ...(o.seed !== undefined ? { seed: o.seed } : {}) },
  )
  const x = {
    s: session,
    fake,
    next,
    ui: (type: string, params: object = {}) => runTurn(x.s, '', { commands: [{ type, params: any(params) }] }),
    wait: (minutes: number) => x.ui('wait', { minutes }),
    until: async (t: number) => (t > x.s.state.time ? x.wait(t - x.s.state.time) : undefined),
    /** 玩家打一句話，意圖解析送 intent，寫完正文萃取給 extraction */
    say: (input: string, intent: unknown[] = [], extraction: object = {}) => {
      Object.assign(next, { intent: [...intent], extraction })
      return runTurn(x.s, input)
    },
    /** 換一份世界資料接著玩（查緝、途中的事從這裡起照新的） */
    change(...patches: Patch[]) {
      const save = JSON.parse(JSON.stringify(saveGame(x.s))) as ReturnType<typeof saveGame>
      const world = structuredClone(any(x.s.world))
      for (const p of [calm, ...patches]) p(world)
      x.s = createSession({ world, prompts: x.s.prompts, ai: x.s.ai, modules: lustincity.modules as GameModule[], state: save.state, timeline: save.timeline })
    },
    prompt: (task: string) => { const r = fake.calls.filter((y) => String(y.task) === task).at(-1)!; return `${r.system}\n${r.user}` },
  }
  return x
}
type Stage = ReturnType<typeof stage>

const c = (type: string, params: object = {}) => ({ type, params: any(params) })
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const ok = (s: Session, type: string, params: object = {}) => expect(runInstant(s, { type, params: any(params) }), type).toEqual({ ok: true })
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type).map((e) => any(e.payload))
const total = (s: Session): number => q(s, 'economy.balance')
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const brief = (s: Session) => any(evs(s, 'turn_resolved').at(-1)).brief
const venue = (s: Session, type: 'ktv' | 'club') => orgOf(any(s.world), type)
const post = (s: Session, type: 'ktv' | 'club') => q(s, 'organization.memberOf', venue(s, type).id)
const heat = (s: Session, type: 'ktv' | 'club') => any(s.state.modules.organization).heat?.[venue(s, type).id]
const phone = (s: Session) => any(deviceViews(s).find((d) => d.tab.id === 'phone'))
const app = (s: Session, title: string) => phone(s).apps.find((a: any) => a.title === title)
const status = (s: Session, name: string) => q(s, 'body.statuses').find((t: any) => t.name === name)
const consistent = (s: Session) => { eachBranchReplays(s); expect(coreOf(saveAndLoad(s).state)).toEqual(coreOf(s.state)) }
const sys = (s: Session, type: string, params: object, source: 'system' | 'intent' = 'system') => resolveCommands(s, [any({ id: `t.${type}.${s.state.nextSeq}`, type, params, source, tier: 1 })], { ambient: false })
/** 上一段班（玩家按的），不補環境時間 */
const shift = (s: Session, job: string, hours = 1) => sys(s, 'work_shift', { job, hours }, 'intent')
/** 應徵、升職都走遊戲的規則 */
const join = async (x: Stage, type: 'ktv' | 'club') => {
  const r = await x.ui('apply_job', { org: venue(x.s, type).id })
  expect(r.rejected).toEqual([])
  expect(post(x.s, type)).toMatchObject({ position: venue(x.s, type).hire, backstage: true })
}
const promote = async (x: Stage, type: 'ktv' | 'club') => {
  await x.ui('change_position', { org: venue(x.s, type).id, position: 'companion' })
  expect(post(x.s, type).position).toBe('companion')
}

const P = (s: Session, name: string): string => q(s, 'platform.find', name).id
const block = (v: any, kind: string) => v.blocks.find((b: any) => b.kind === kind)
const values = (form: any, more: object = {}) => ({ ...form.submit.params, ...Object.fromEntries(form.fields.map((f: any) => [f.key, f.value ?? ''])), ...more })
const account = (s: Session, name: string, title: string, fans = 0): any => {
  const form = block(any(appView(s, 'platform.app', { key: P(s, name), page: 'me' })), 'form')
  ok(s, form.submit.command, values(form, { name: title }))
  const a = q(s, 'platform.accounts', P(s, name)).at(-1)
  if (fans) ok(s, 'edit_account', { account: a.id, fans })
  return q(s, 'platform.account', a.id)
}
const goLive = (s: Session, a: any, more: object = {}) => {
  const form = block(any(appView(s, 'platform.app', { key: a.platform, page: 'live', id: a.id })), 'form')
  return runQuiet(s, { label: form.submit.label, command: { type: form.submit.command, params: values(form, { quick: '', ...more }) } })
}
/** 上班模組問到的每小時流水 */
const flow = (s: Session, key: string): number => any(moduleCtx(s)).gather('shiftTerms', q(s, 'occupation.jobs').find((j: any) => j.key === key)).map((y: any) => y.value.revenue).find((y: unknown) => typeof y === 'number')

it('資料：沒有問題；兩個夜場、技能清單、查緝都接上了', () => {
  const { s } = stage()
  expect(s.kernel.dataProblems(s.world)).toEqual([])
  expect(lustincity.modules.map((m) => m.id)).toEqual(expect.arrayContaining(['skills', 'livestream', 'organization']))
  expect([venue(s, 'ktv').heat, venue(s, 'club').heat]).toEqual(['medium', 'high'])
  expect(any(s.world.modules).skills.kinds.map((k: any) => k.id)).toEqual(['stream', 'post', 'service', 'haggle', 'poise', 'intimacy'])
})

// ---- 1. 技能 ----

describe('1. 技能的加成', () => {
  /** 同一則貼文、同一份運氣，加成改成這樣之後的目標 */
  const goalWith = (s: Session, a: any, bonus: string) => {
    const t = saveAndLoad(s)
    // 每一份都改一句話：事件數一樣多，貼文的編號（運氣）才會一樣
    ok(t, 'edit_skill', { id: q(t, 'skills.items')[0].id, bonus, note: `換成「${bonus}」` })
    const form = block(any(appView(t, 'platform.app', { key: a.platform, page: 'post', id: a.id })), 'form')
    ok(t, form.submit.command, values(form, { text: '剪了一支短片' }))
    return q(t, 'platform.posts', a.id)[0].goal
  }

  it('上完進修班，萃取記下「剪輯」→ 發文漲粉變多', async () => {
    const x = stage({ patches: [bank(20_000)] })
    const { s } = x
    const course = any(s.world.modules).courses.catalog.find((y: any) => y.fee && !y.elective)
    expect((await x.ui('enroll_course', { course: course.id })).rejected).toEqual([])
    const card = q(s, 'courses.items')[0]
    for (const d of [2, 4]) {
      await x.until(day(d, 18))
      await x.ui('move', { to: course.place })
      await x.until(day(d, 19))
      if (d === 4) x.next.extraction = { commands: [c('record_skill', { name: '剪輯', note: '會從腳本剪到上字幕', bonus: [{ to: 'post', level: 1 }] })] }
      expect((await x.ui('attend_class', { course: card.id })).rejected, `第 ${d} 天`).toEqual([])
    }
    expect(q(s, 'courses.items')[0]).toMatchObject({ name: course.name, attended: 2 })
    expect(q(s, 'skills.items')).toMatchObject([{ name: '剪輯', bonus: [{ to: 'post', level: 1 }] }])
    expect(turnChanges(s).some((y) => y.text.includes('剪輯') && y.undoable)).toBe(true)
    expect(JSON.stringify(statusTabs(s))).toContain('剪輯')
    const a = account(s, '抖音', '小夏還沒睡', 5000)
    const [none, one, three] = ['', '貼文 1', '貼文 3'].map((b) => goalWith(s, a, b))
    expect(one.views / none.views).toBeCloseTo(1.1, 2)
    expect(three.views / none.views).toBeCloseTo(1.3, 2)
    expect(one.fans).toBeGreaterThan(none.fans)
    consistent(s)
  })

  it('會殺價：同樣的運氣，原本談成的照樣成，另外多談成一些', () => {
    const won = (seed: number, ...more: Patch[]) => {
      const { s } = stage({ seed, patches: [startAt('fsic_b1_market'), clock(day(1, 10)), ...more] })
      expect(sys(s, 'haggle', {}, 'intent').rejected).toEqual([])
      return evs(s, 'price_haggled')[0].success as boolean
    }
    const seeds = Array.from({ length: 30 }, (_, i) => i + 1)
    const plain = seeds.filter((n) => won(n))
    const skilled = seeds.filter((n) => won(n, knows(['殺價', 'haggle', 3])))
    expect(skilled).toEqual(expect.arrayContaining(plain))
    expect(skilled.length).toBeGreaterThan(plain.length)
  })

  it('三個直播技能只算最高的；只進流水，不在薪水上再乘一次', async () => {
    // 有相簿時技能也算進鏡頭分（M9-photos），流水會再多一點；這裡只看技能那一格
    const rate = (...more: Patch[]) => {
      const { s } = stage({ patches: more, without: ['photos'] })
      const a = account(s, '抖音', '小夏還沒睡', 20_000)
      return { s, a, flow: flow(s, `live:${a.id}`) }
    }
    const none = rate()
    const top = rate(knows(['唱歌', 'stream', 2]))
    const three = rate(knows(['唱歌', 'stream', 2], ['跳舞', 'stream', 1], ['帶氣氛', 'stream', 1]))
    expect(top.flow / none.flow).toBeCloseTo(1.2, 5)
    expect(three.flow).toBe(top.flow)
    await goLive(three.s, three.a)
    await runTurn(three.s, '', { commands: [c('end_scene')] })
    const [y] = evs(three.s, 'shift_worked')
    expect(y.factor).toBe(1)
    expect(Math.abs(y.pay - y.revenue * (y.share ?? 1))).toBeLessThanOrEqual(1)
  })
})

// ---- 2. 每一項加成 ----

describe('2. 每一項加成都有人讀（INV-102）', () => {
  /** 有它、沒有它，同一個種子算出來的一個數字 */
  const probes: Record<string, (more: Patch[]) => number | Promise<number>> = {
    stream: (more) => { const { s } = stage({ patches: more, without: ['photos'] }); return flow(s, `live:${account(s, '抖音', '小夏還沒睡', 20_000).id}`) },
    post: (more) => {
      const { s } = stage({ patches: more })
      const a = account(s, '抖音', '小夏還沒睡', 5000)
      const form = block(any(appView(s, 'platform.app', { key: a.platform, page: 'post', id: a.id })), 'form')
      ok(s, form.submit.command, values(form, { text: '今天的光很好' }))
      return q(s, 'platform.posts', a.id)[0].goal.views
    },
    service: async (more) => {
      const x = stage({ patches: [startIn('ktv'), clock(day(1, 19)), ...more] })
      await join(x, 'ktv')
      shift(x.s, venue(x.s, 'ktv').id, 3)
      return evs(x.s, 'shift_worked')[0].pay
    },
    haggle: (more) => Array.from({ length: 30 }, (_, i) => stage({ seed: i + 1, patches: [startAt('fsic_b1_market'), clock(day(1, 10)), ...more] }).s).filter((s) => { sys(s, 'haggle', {}, 'intent'); return evs(s, 'price_haggled')[0].success }).length,
    // 有人來查時的壓力
    poise: async (more) => {
      const x = stage({ patches: [startIn('ktv'), clock(day(1, 19)), raid('clear'), ...more] })
      await join(x, 'ktv')
      shift(x.s, venue(x.s, 'ktv').id)
      return -sum(evs(x.s, 'stress_changed').map((e) => e.delta))
    },
  }

  it('清單上列出來的每一項：有它的時候數字比較好', async () => {
    const { s } = stage()
    const reading = new Set(moduleCtx(s).gather<string[]>('skillReads').flatMap((y) => y.value))
    for (const k of any(s.world.modules).skills.kinds) {
      if (k.waits) {
        // 「性愛」等 M10 的親密場景接上才有人讀；數字的測試在那一張
        expect(probes[k.id], k.id).toBeUndefined()
        continue
      }
      const [without, having] = [await probes[k.id]!([]), await probes[k.id]!([knows(['拿手的', k.id, 3])])]
      expect(having, k.name).toBeGreaterThan(without)
    }
    expect([...reading].every((id) => any(s.world.modules).skills.kinds.some((k: any) => k.id === id && k.waits))).toBe(true)
  }, 60_000)

  it('「性愛」：沒有人讀時不列給 AI、寫了也不收、面板看不到；有人讀時都有', async () => {
    const x = stage({ patches: [knows(['拿手的', 'intimacy', 2])] })
    const reading = moduleCtx(x.s).gather<string[]>('skillReads').some((y) => y.value.includes('intimacy'))
    await x.say('去上課', [], { commands: [c('record_skill', { name: '新學的', bonus: [{ to: 'intimacy', level: 1 }, { to: 'service', level: 1 }] })] })
    expect(x.prompt('extraction').includes('intimacy 性愛')).toBe(reading)
    expect(q(x.s, 'skills.items').find((y: any) => y.name === '新學的').bonus.some((b: any) => b.to === 'intimacy')).toBe(reading)
    expect(JSON.stringify(statusTabs(x.s)).includes('性愛')).toBe(reading)
    expect(x.prompt('extraction')).toContain('service 服務')
  })
})

// ---- 3. KTV 的一條線 ----

it('3. KTV：應徵服務員 → 有人來查都沒事 → 答應陪唱 → 罰款一次 → 被帶走一次 → 等到出來；期間帳單照扣、課程照算、合約沒有被解', async () => {
  const x = stage({ patches: [startIn('ktv'), bank(60_000), clock(day(19, 18))] })
  const org = venue(x.s, 'ktv')
  // 晚上的進修班：留置的時候應到照樣增加
  await x.ui('enroll_course', { course: any(x.s.world.modules).courses.catalog.find((y: any) => y.fee && !y.elective).id })
  await join(x, 'ktv')
  expect(app(x.s, '訊息') ?? app(x.s, '微信')).toBeTruthy()

  // 後勤遇到一定沒事，就算資料寫一定被帶走
  x.change(raid('held'))
  let money = total(x.s)
  let r = await runAction(x.s, 'occupation.work')
  expect(r.rejected).toEqual([])
  expect(r.quiet).toBeFalsy()
  expect(evs(x.s, 'org_raided')).toEqual([{ org: org.id, outcome: 'clear' }])
  expect(brief(x.s).hooks.join('\n')).toContain(any(x.s.world.modules).organization.raid.hooks.clear)
  expect(status(x.s, '拘留中')).toBeUndefined()
  // 收入當場結，沒有別的錢進出
  expect(total(x.s) - money).toBe(sum(evs(x.s, 'shift_worked').map((y) => y.pay)))
  expect(heat(x.s, 'ktv').level).toBe('low')

  // 包廂缺人：系統只能問，答應才換職位
  x.change(event('ktv_fill_in'))
  await x.until(day(20, 18))
  await runAction(x.s, 'occupation.work')
  expect(post(x.s, 'ktv').position).toBe('server')
  const ask = x.s.state.pending[0]!
  expect(ask.title).toBe('包廂缺人')
  await runTurn(x.s, '', { commands: [answerCommand(ask.id, 'confirm')] })
  expect(post(x.s, 'ktv')).toMatchObject({ position: 'companion', title: '陪唱' })
  expect(post(x.s, 'ktv').backstage).toBeFalsy()

  // 罰款：從餘額扣一次
  x.change(raid('fine'))
  await x.until(day(21, 18))
  money = total(x.s)
  const paid = sum(evs(x.s, 'shift_worked').map((y) => y.pay))
  await runAction(x.s, 'occupation.work')
  const fine = evs(x.s, 'org_raided').at(-1)
  expect(fine).toMatchObject({ outcome: 'fine', amount: expect.any(Number) })
  const [lo, hi] = any(x.s.world.modules).organization.raid.levels.low.fine
  expect(fine.amount).toBeGreaterThanOrEqual(lo)
  expect(fine.amount).toBeLessThanOrEqual(hi)
  expect(total(x.s) - money).toBe(sum(evs(x.s, 'shift_worked').map((y) => y.pay)) - paid - fine.amount)

  // 被帶走。留置至少十天，跨過 9 月 30 日的房租與週二、週四的課
  x.change(raid('held'), (w) => void (w.modules.phone.proactive.perDay = 24))
  await x.until(day(22, 18))
  const before = { homes: q(x.s, 'housing.homes'), contracts: q(x.s, 'contract.active').map((y: any) => y.id), held: q(x.s, 'courses.items')[0].held, unread: app(x.s, '微信')?.badge ?? 0 }
  r = await runAction(x.s, 'occupation.work')
  const held = evs(x.s, 'org_raided').at(-1)
  expect(held).toMatchObject({ outcome: 'held' })
  expect(brief(x.s).hooks.join('\n')).toContain(`留置 ${held.days} 天`)
  const tag = status(x.s, '拘留中')
  expect(tag.until - x.s.state.time).toBeGreaterThan((held.days - 1) * DAY)
  expect(q(x.s, 'body.experiences')?.some?.((y: any) => y.key === '被拘留過') ?? JSON.stringify(x.s.state.modules).includes('被拘留過')).toBe(true)
  // 訊息與平台灰掉、自己的資料看得到
  expect(phone(x.s).off).toBeTruthy()
  for (const n of ['小紅書', '抖音', '微信']) expect(app(x.s, n).off, n).toBeTruthy()
  const money0 = app(x.s, '銀行')
  expect(money0.off).toBeUndefined()
  expect(deviceTab(x.s, any(money0.open).tab)).toBeTruthy()
  // 走不掉、不能上班；時間沒有自己前進
  const t = x.s.state.time
  for (const cmd of [c('move', { to: 'fsic_1f' }), c('work_shift', { job: org.id, hours: 1 })]) {
    const y = await runTurn(x.s, '', { commands: [cmd] })
    expect(y.rejected.join('\n'), cmd.type).toContain('拘留中')
  }
  expect(x.s.state.time - t).toBeLessThan(HOUR)
  // 等到出來：一般的一輪，剛好到期
  const rent = () => evs(x.s, 'bill_charged').filter((y) => y.expense === 'rent').length
  expect(rent()).toBe(0)
  expect(availableActions(x.s).find((y) => y.id === 'organization.release')).toMatchObject({ label: '等到出來' })
  r = await runAction(x.s, 'organization.release')
  expect(r.rejected).toEqual([])
  expect(r.quiet).toBeFalsy()
  expect(x.s.state.time).toBe(tag.until)
  expect(status(x.s, '拘留中')).toBeUndefined()
  expect(rent()).toBe(1)
  expect(q(x.s, 'courses.items')[0].held).toBeGreaterThan(before.held)
  expect(app(x.s, '微信').badge ?? 0).toBeGreaterThan(0)
  expect(phone(x.s).off).toBeUndefined()
  expect(q(x.s, 'housing.homes')).toEqual(before.homes)
  expect(q(x.s, 'contract.active').map((y: any) => y.id)).toEqual(before.contracts)
  expect(post(x.s, 'ktv').position).toBe('companion')
  expect((await x.ui('move', { to: 'fsic_1f' })).rejected).toEqual([])
  consistent(x.s)
}, 60_000)

// ---- 4. 開關 ----

describe('4. 「有人來查場子」的開關', () => {
  it('開著：雲上會所的風聲寫在地圖、工作面板與萃取；第一天的班就遇到，照常過幾天停在那裡', async () => {
    const x = stage({ patches: [startIn('club'), bank(60_000), clock(day(8, 18)), raid()] })
    await join(x, 'club')
    expect(JSON.stringify(mapView(x.s))).toContain('風聲：高')
    const rows = any(availablePanels(x.s)).find((p: any) => p.id === 'organization.jobs').sections.flatMap((y: any) => y.rows)
    expect(rows.find((y: any) => y.id === 'heat')).toMatchObject({ label: '風聲', text: '高' })
    await x.say('跟櫃台的人聊兩句')
    expect(x.prompt('extraction')).toContain('set_heat')
    expect(x.prompt('narration')).not.toContain('這一局不安排有人來查場子')
    const r = await runRoutine(x.s, { days: 14 })
    expect(r).toMatchObject({ days: 1, stopped: expect.any(String) })
    expect(evs(x.s, 'org_raided')).toHaveLength(1)
    expect(heat(x.s, 'club').level).toBe('low')
  })

  it('關掉：照常過下去，上了一百班沒有任何查緝；提示詞與畫面都沒有風聲；重生成、存讀檔之後還是關的', async () => {
    const x = stage({ patches: [startIn('club'), bank(500_000), clock(day(8, 18)), raid()] })
    ok(x.s, 'set_switch', { id: 'organization.raid', on: false })
    await join(x, 'club')
    const worked = () => evs(x.s, 'shift_worked').length
    while (worked() < 100) {
      const [n, before] = [x.s.state.turn, worked()]
      const r = await runRoutine(x.s, { days: 14 })
      expect(x.s.state.turn, r.stopped).toBeGreaterThan(n)
      expect(worked(), r.stopped).toBeGreaterThan(before)
    }
    expect(evs(x.s, 'org_raided')).toEqual([])
    expect(any(x.s.state.modules.organization).heat).toBeUndefined()
    await x.ui('move', { to: venue(x.s, 'club').location })
    await x.say('跟櫃台的人聊兩句')
    for (const task of ['intent', 'narration', 'extraction']) expect(x.prompt(task), task).not.toMatch(/風聲|set_heat|查緝/)
    expect(x.prompt('narration')).toContain('這一局不安排有人來查場子')
    expect(JSON.stringify([mapView(x.s), availablePanels(x.s)])).not.toContain('風聲')
    await regenerateTurn(x.s)
    expect(moduleCtx(x.s).isOn('organization.raid')).toBe(false)
    expect(moduleCtx(saveAndLoad(x.s)).isOn('organization.raid')).toBe(false)
  }, 180_000)
})

// ---- 5. 沒碰到的一局 ----

it('5. 沒有技能、不在夜場、沒有直播的十輪：正文與意圖解析的提示詞和登錄之前一字不差；萃取只多技能那一段', async () => {
  // 登錄之前：沒有 skills，組織資料沒有風聲與查緝
  const before: Patch = (w) => { delete w.modules.organization.raid; for (const o of w.modules.organization.orgs) delete o.heat }
  const play = async (x: Stage) => {
    await x.say('走到外面', [c('move', { to: 'fsic_1f' })])
    await x.say('逛一逛')
    await x.say('在這裡坐一會兒', [c('wait', { minutes: 60 })])
    await x.say('去吃點東西', [], { commands: [c('spend', { amount: 28, what: '吃飯' })] })
    await x.say('跟旁邊的人聊天')
    await x.say('想想接下來要做什麼')
    await x.say('去市場看看', [c('move', { to: 'fsic_b1_market' })])
    await x.say('繼續逛')
    await x.say('回家', [c('move', { to: 'old_compound' })])
    await x.say('睡覺', [c('sleep', { hours: 8 })])
    return x
  }
  const [a, b] = [await play(stage()), await play(stage({ patches: [before], without: ['skills'] }))]
  const prompts = (x: Stage, task: string) => x.fake.calls.filter((y) => y.task === task).map((y) => `${y.system}\n${y.user}`)
  for (const task of ['intent', 'narration', 'summarization']) expect(prompts(a, task), task).toEqual(prompts(b, task))
  expect(prompts(a, 'narration')).toHaveLength(10)
  const [with_, without] = [prompts(a, 'extraction'), prompts(b, 'extraction')]
  expect(with_).toHaveLength(without.length)
  for (const [i, p] of with_.entries()) {
    const old = new Set(without[i]!.split('\n'))
    const now = new Set(p.split('\n'))
    expect([...old].filter((l) => !now.has(l)), `第 ${i + 1} 輪少的`).toEqual([])
    const added = [...now].filter((l) => !old.has(l)).join('\n')
    expect(added, `第 ${i + 1} 輪多的`).toContain('record_skill')
    expect(added, `第 ${i + 1} 輪多的`).not.toMatch(/風聲|set_heat|直播間|查緝/)
  }
  expect(coreOf(a.s.state).time).toBe(coreOf(b.s.state).time)
  expect(total(a.s)).toBe(total(b.s))
})

// ---- 6. 照常過幾天 ----

describe('6. 照常過幾天，在夜場上班', () => {
  it('晚上的課和晚上的班撞在一起：問得出來；先上課時班縮短，課都到、班照上，錢對得起來', async () => {
    // 9 月 16 日起：這幾天沒有固定支出要扣款（前一天的提醒會讓照常過幾天停下來）
    const x = stage({ patches: [startIn('ktv'), bank(60_000), clock(day(16, 9))] })
    await x.ui('enroll_course', { course: any(x.s.world.modules).courses.catalog.find((y: any) => y.fee && !y.elective).id })
    await x.until(day(16, 18))
    await join(x, 'ktv')
    await x.ui('move', { to: 'old_compound' })
    await x.ui('sleep', { hours: 8 })
    await x.until(day(17, 9))
    const { kinds, clashes } = routineClashes(x.s, 7)
    expect(kinds.map((k) => k.name).sort()).toEqual(['上班', '上課'])
    expect(clashes).toHaveLength(2)
    const other = createSession({ world: x.s.world, prompts: x.s.prompts, ai: x.s.ai, modules: lustincity.modules as GameModule[], ...(({ state, timeline }) => ({ state, timeline }))(JSON.parse(JSON.stringify(saveGame(x.s)))) })
    const hours = async (s: Session, kind: string) => {
      const [money, n, living, attended] = [total(s), evs(s, 'shift_worked').length, evs(s, 'living_charged').length, q(s, 'courses.items')[0].attended]
      const r = await runRoutine(s, { days: 7, first: kinds.find((k) => k.name === kind)!.id })
      expect(r.stopped, kind).toBeUndefined()
      const shifts = evs(s, 'shift_worked').slice(n)
      // KTV 當場結：進的是薪水，出的只有生活費
      expect(total(s) - money, kind).toBe(sum(shifts.map((y) => y.pay)) - sum(evs(s, 'living_charged').slice(living).map((y) => y.amount)))
      return { minutes: sum(shifts.map((y) => y.minutes)), shifts: shifts.length, attended: q(s, 'courses.items')[0].attended - attended, missed: r.missed }
    }
    const [school, job] = [await hours(x.s, '上課'), await hours(other, '上班')]
    expect(school).toMatchObject({ attended: 2, missed: [] })
    expect(job).toMatchObject({ attended: 0 })
    expect(job.missed).toHaveLength(2)
    expect(school.minutes).toBeLessThan(job.minutes)
    consistent(x.s)
  }, 60_000)

  it('留置中按照常過幾天：不會自己跑出去上班、上課，時間照走或停下來說明原因', async () => {
    const x = stage({ patches: [startIn('ktv'), bank(60_000), clock(day(8, 18))] })
    await join(x, 'ktv')
    await promote(x, 'ktv')
    x.change(raid('held'))
    await runAction(x.s, 'occupation.work')
    expect(status(x.s, '拘留中')).toBeTruthy()
    const [shifts, place] = [evs(x.s, 'shift_worked').length, x.s.state.locationId]
    const r = await runRoutine(x.s, { days: 3 })
    expect(evs(x.s, 'shift_worked')).toHaveLength(shifts)
    expect(x.s.state.locationId).toBe(place)
    if (r.stopped !== undefined) expect(r.stopped).toContain('拘留中')
    else expect(r.days).toBe(3)
    consistent(x.s)
  }, 60_000)
})

// ---- 7. 直播 ----

describe('7. 直播和夜場', () => {
  it('在 KTV 裡用自己的帳號開播：那不是那一家的班，不會有人來查', async () => {
    const x = stage({ patches: [startIn('ktv'), clock(day(8, 18)), raid('held')] })
    await join(x, 'ktv')
    const a = account(x.s, '抖音', '小夏還沒睡', 20_000)
    await goLive(x.s, a)
    await x.say('唱一首歌', [c('stream_act', { level: 1, effort: 2 })])
    await runTurn(x.s, '', { commands: [c('end_scene')] })
    expect(evs(x.s, 'shift_worked').map((y) => y.job)).toEqual(Array(2).fill(`live:${a.id}`))
    expect(evs(x.s, 'org_raided')).toEqual([])
  })

  it('留置中：開不了播，粉絲與錢不動；出來之後照常開播。過程中重新判定、切換版本、存讀檔一致', async () => {
    const x = stage({ patches: [startIn('ktv'), bank(60_000), clock(day(8, 18))] })
    await join(x, 'ktv')
    await promote(x, 'ktv')
    const a = account(x.s, '抖音', '小夏還沒睡', 20_000)
    x.change(raid('held'))
    await runAction(x.s, 'occupation.work')
    const first = structuredClone(evs(x.s, 'org_raided'))
    const before = structuredClone(coreOf(x.s.state))
    // 重新判定骰的還是那一把；再寫一次也不會多一次
    await regenerateTurn(x.s)
    expect(evs(x.s, 'org_raided')).toEqual(first)
    await rejudgeTurn(x.s)
    expect(evs(x.s, 'org_raided')).toHaveLength(1)
    const versions = turnVersions(x.s, x.s.state.turn)
    expect(versions.length).toBeGreaterThan(1)
    switchVersion(x.s, versions[0]!.versionId)
    expect(coreOf(x.s.state)).toEqual(before)

    const [money, fans] = [total(x.s), q(x.s, 'platform.account', a.id).fans]
    const r = await runTurn(x.s, '', { commands: [c('go_live', { account: a.id })] })
    expect(r.rejected.join('\n')).toContain('拘留中')
    expect(x.s.state.scene).toBeFalsy()
    expect([total(x.s), q(x.s, 'platform.account', a.id).fans]).toEqual([money, fans])
    x.change()
    await runAction(x.s, 'organization.release')
    await goLive(x.s, q(x.s, 'platform.account', a.id))
    await runTurn(x.s, '', { commands: [c('end_scene')] })
    expect(evs(x.s, 'shift_worked').at(-1).job).toBe(`live:${a.id}`)
    consistent(x.s)
  }, 60_000)
})
