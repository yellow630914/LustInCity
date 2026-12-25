// M9b 的資料（dev/work/M9-stage-data.md B 段）與舞台的整合測試（dev/work/M9-wiring.md B 段；附錄 C 階段 10；M9-overview §6）：
// 魔都迷途的世界包與 lustincity.modules（登錄 livestream 之後）、假 AI。編號對著 M9-wiring B 段。
// 平台、帳號用名稱或資料裡的關係去找，不寫死 id。偶遇、主動傳訊息、上班與直播途中的事改成 0（結果固定），要它發生的那一條自己打開。
//
// 這個檔案在 pending/，主套件不會跑。「資料」那一組給做資料工單的人（-t 資料），其他給接線的人：
//   npx vitest run tests/pending/M9-stage-b.test.ts
// 已用拋棄式的參考實作與最小的資料跑通過。做完移到 engine/tests/。如果是測試自己寫錯，照工單改測試並在回報寫明，不要反過來改模組。

import { describe, expect, it } from 'vitest'
import type { SideLine } from '../src/core/types'
import type { GameModule } from '../src/kernel/types'
import { runAction } from '../src/pipeline/actions'
import { runInstant } from '../src/pipeline/changes'
import { appView, sceneView } from '../src/pipeline/device'
import { runQuiet, runStaged } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { createSession, moduleCtx, type Session } from '../src/pipeline/session'
import { saveGame } from '../src/pipeline/timeline'
import { regenerateTurn, rejudgeTurn, rewindTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { coreOf, dataPath, eachBranchReplays, readJson, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const HOUR = 60
const DAY = 24 * HOUR
const XQ = 'org_xingqiao'
/** 9 月 1 日是第 1 天；10 月 1 日是第 31 天、11 月 1 日是第 62 天 */
const day = (n: number, h = 0) => (n - 1) * DAY + h * HOUR

type Patch = (w: any) => void
const startAt = (locationId: string): Patch => (w) => void (w.start.locationId = locationId)
const bank = (amount: number): Patch => (w) => void (w.start.modules.economy.accounts = w.start.modules.economy.accounts.map((a: any) => ({ ...a, balance: a.id === 'bank' ? amount : a.balance })))
const calm: Patch = (w) => {
  for (const e of w.modules.organization.events) e.chance = 0
  for (const t of w.modules.encounters.tables) t.chance = 0
  w.modules.phone.proactive = { ...w.modules.phone.proactive, perDay: 0 }
  for (const p of Object.values<any>(w.modules.phone.people ?? {})) delete p.perDay
  for (const e of w.modules.livestream.events) e.chance = 0
}
/** 直播途中的事：只留一件，每小時的機率 */
const trouble = (id: string, chance: number): Patch => (w) => { for (const e of w.modules.livestream.events) e.chance = e.id === id ? chance : 0 }

const chatter = (user: string) => Array.from({ length: Number(/剛好 (\d+) 則/.exec(user)?.[1] ?? 0) }, (_, i) => JSON.stringify({ n: i + 1, who: `網友${i + 1}`, text: `第${i + 1}句` })).join('\n')

function stage(o: { patches?: Patch[]; without?: string[] } = {}) {
  if (!o.without) expect(lustincity.modules.map((m) => m.id)).toContain('livestream')
  const next: { intent: unknown[]; extraction: object } = { intent: [], extraction: {} }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她照自己的步調過了這段時間。',
      extraction: () => { const e = next.extraction; next.extraction = {}; return JSON.stringify({ narrativeLine: '過了一會兒', facts: [], ...e }) },
      summarization: JSON.stringify({ text: '這段日子的摘要。', keyFacts: [], facts: [] }),
      crowd: (r: any) => chatter(r.user),
    },
    lustincity.modules.filter((m) => !o.without?.includes(m.id)) as GameModule[],
    {
      world: (w: World): World => {
        const x = structuredClone(any(w))
        for (const p of [calm, ...(o.patches ?? [])]) p(x)
        return x
      },
    },
  )
  const ui = (type: string, params: object = {}) => runTurn(s, '', { commands: [{ type, params: any(params) }] })
  const wait = (minutes: number) => ui('wait', { minutes })
  const until = async (t: number) => (t > s.state.time ? wait(t - s.state.time) : undefined)
  /** 玩家打一句話，意圖解析送這些 */
  const say = (input: string, ...intent: unknown[]) => { next.intent = intent; return runTurn(s, input) }
  const crowds = () => fake.calls.filter((c) => String(c.task) === 'crowd').length
  return { s, fake, next, ui, wait, until, say, crowds }
}

const c = (type: string, params: object = {}) => ({ type, params: any(params) })
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const ok = (s: Session, type: string, params: object = {}) => expect(runInstant(s, { type, params: any(params) }), type).toEqual({ ok: true })
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type).map((e) => any(e.payload))
const total = (s: Session): number => q(s, 'economy.balance')
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const P = (s: Session, name: string): string => q(s, 'platform.find', name).id
const page = (s: Session, name: string, at: object = {}) => any(appView(s, 'platform.app', { key: P(s, name), ...at }))
const block = (v: any, kind: string) => v.blocks.find((b: any) => b.kind === kind)
const values = (form: any, more: object = {}) => ({ ...form.submit.params, ...Object.fromEntries(form.fields.map((f: any) => [f.key, f.value ?? ''])), ...more })
/** 在平台的「我」開一個帳號，粉絲改成這麼多 */
const account = (s: Session, name: string, title: string, fans = 0): any => {
  const form = block(page(s, name, { page: 'me' }), 'form')
  ok(s, form.submit.command, values(form, { name: title }))
  const a = q(s, 'platform.accounts', P(s, name)).at(-1)
  if (fans) ok(s, 'edit_account', { account: a.id, fans })
  return q(s, 'platform.account', a.id)
}
const acc = (s: Session, id: string) => q(s, 'platform.account', id)
/** 從平台 App 的開播頁送出 */
const start = async (s: Session, a: any, more: object = {}) => {
  const form = block(any(appView(s, 'platform.app', { key: a.platform, page: 'live', id: a.id })), 'form')
  return runQuiet(s, { label: form.submit.label, command: { type: form.submit.command, params: values(form, { quick: '', ...more }) } })
}
const st = (s: Session) => any(s.state.modules.livestream)
const live = (s: Session) => st(s).live
const last = (s: Session) => st(s).last
const seg = (s: Session) => live(s).segments.at(-1)
const facts = (s: Session): string => any(evs(s, 'turn_resolved').at(-1)).brief.facts.join('\n')
const side = (s: Session): SideLine[] => s.state.narrative.at(-1)!.side?.lines ?? []
const jobs = (s: Session): any[] => q(s, 'occupation.jobs')
/** 上班模組問到的每小時流水 */
const flow = (s: Session, key: string): number | undefined => any(moduleCtx(s)).gather('shiftTerms', jobs(s).find((j) => j.key === key)).map((x: any) => x.value.revenue).find((x: unknown) => typeof x === 'number')
const system = (s: Session, type: string, params: Record<string, unknown>) => resolveCommands(s, [any({ id: `sys.${type}.${s.state.nextSeq}`, type, params, source: 'system', tier: 2 })], { ambient: false })
async function hire(x: ReturnType<typeof stage>, position: 'assistant' | 'streamer') {
  const org = q(x.s, 'organization.get', XQ)
  const p = org.positions.find((y: any) => y.id === position)
  system(x.s, 'offer_contract', { template: p.contract, party: XQ, partyName: org.name, position, positionTitle: p.title, terms: q(x.s, 'organization.terms', XQ) })
  const r = await x.ui('sign_contract', { offer: q(x.s, 'contract.offers').find((y: any) => y.party === XQ).id })
  expect(r.rejected).toEqual([])
  expect(q(x.s, 'organization.memberOf', XQ).position).toBe(position)
}
const contractOf = (s: Session) => q(s, 'contract.active', XQ)[0]
const theirs = (s: Session) => q(s, 'platform.accounts').find((a: any) => a.org === XQ)
const consistent = (s: Session) => { eachBranchReplays(s); expect(coreOf(saveAndLoad(s).state)).toEqual(coreOf(s.state)) }

// ---- 資料 ----

describe('資料', () => {
  const world = () => readJson(dataPath('base.json'))
  const L = () => world().modules.livestream

  it('沒有問題；選項、禮物、暱稱、句子夠用', () => {
    const { s } = stage()
    expect(s.kernel.dataProblems(s.world)).toEqual([])
    const d = L()
    expect(d.occupation).toBe('streamer')
    expect(d.kinds.map((k: any) => k.label)).toEqual(['聊天', '唱歌', '跳舞', '遊戲', '助眠'])
    const prices = d.gifts.map((g: any) => g.price)
    expect(prices).toEqual([...prices].sort((a, b) => a - b))
    for (const p of [1, 3, 5, 10, 15, 20, 30, 52, 66, 99, 188, 366, 520, 999]) expect(prices, `¥${p}`).toContain(p)
    expect(new Set(d.gifts.map((g: any) => g.name)).size).toBe(prices.length)
    expect(new Set(d.names).size).toBe(d.names.length)
    expect(d.names.length).toBeGreaterThanOrEqual(60)
    expect(d.names.filter((n: string) => n.startsWith('路過'))).toEqual([])
    // 暱稱不和人物、別人的帳號同名（同名的留言會被丟掉）
    const known = new Set([...Object.values<any>(s.world.characters).flatMap((p) => [p.name, ...(p.aliases ?? [])]), ...world().modules.feed.accounts.map((a: any) => a.name)])
    expect(d.names.filter((n: string) => known.has(n))).toEqual([])
    expect(new Set(d.filler).size).toBeGreaterThanOrEqual(40)
    for (const k of ['good', 'normal', 'low']) expect(new Set(d.lines[k]).size, k).toBeGreaterThanOrEqual(6)
    for (const text of [...d.names, ...d.filler]) expect([...text].length, text).toBeLessThanOrEqual(20)
  })

  it('突發事件：機率與條件', () => {
    const id = (name: string) => world().modules.platform.platforms.find((p: any) => p.name === name).id
    const got = Object.fromEntries(L().events.map((e: any) => [e.id, [e.chance, e.minLevel, [...(e.platforms ?? [])].sort()]]))
    const [of, night] = [id('OnlyFans'), id('夜蝶直播')]
    expect(got).toEqual({ meet: [0.01, undefined, []], area: [0.006, undefined, []], trolls: [0.012, undefined, []], clip: [0.008, undefined, [of, night].sort()], down: [0.006, undefined, [night]] })
    for (const e of L().events) expect(e.text.length, e.id).toBeGreaterThan(5)
  })

  it('直播電腦：網購買得到兩種，名稱認得出是哪一種；兩間工作室各一行', () => {
    const { s } = stage({ without: ['livestream'] })
    const rigOf = (name: string) => L().rigs.find((r: any) => r.match.some((m: string) => name.includes(m)))
    expect(L().rigs.map((r: any) => [r.slot ?? 'computer', r.boost])).toEqual([['computer', 1.08], ['computer', 1.05], ['camera', 1.04], ['camera', 1.08], ['mic', 1.08], ['mic', 1.06], ['mic', 1.03]])
    expect(Object.fromEntries(L().kinds.map((k: any) => [k.label, k.needs]))).toEqual({ 聊天: undefined, 唱歌: 'mic', 跳舞: 'camera', 遊戲: 'computer', 助眠: 'mic' })
    const shops = world().modules.shop.shops
    const goods = (price: number) => shops.shop_online.goods.find((g: any) => g.price === price)
    expect(goods(4800)).toMatchObject({ kind: '其他' })
    expect(goods(12_800)).toMatchObject({ kind: '其他' })
    expect(rigOf(goods(4800).name)?.boost).toBe(1.05)
    expect(rigOf(goods(12_800).name)?.boost).toBe(1.08)
    // 其他商品不會被當成直播設備（相機、麥克風、電腦除外）
    for (const shop of Object.values<any>(shops)) for (const g of shop.goods) if (!/微單相機|二手相機|麥克風|直播電腦|直播主機/.test(g.name)) expect(rigOf(g.name), g.name).toBeUndefined()
    expect(L().studios.map((x: any) => [x.org, x.boost, x.light])).toEqual([[XQ, 1.35, 90], ['org_studio_b', 1.35, 90]])
    for (const x of L().studios) expect(x.location).toBe(q(s, 'organization.get', x.org).location)
  })

  it('別人的帳號：開播時段是清單，至少兩個會播', () => {
    const on = world().modules.feed.accounts.filter((a: any) => a.live !== undefined)
    expect(on.length).toBeGreaterThanOrEqual(2)
    for (const a of on) {
      expect(Array.isArray(a.live), a.name).toBe(true)
      expect(world().modules.platform.platforms.find((p: any) => p.id === a.platform).live, a.name).toBe(true)
      for (const x of a.live) expect([Array.isArray(x.days), x.from >= 0 && x.from < 24, x.hours > 0 && x.hours <= 12, x.kind.length > 0], a.name).toEqual([true, true, true, true])
    }
  })

  it('總覽 §6.1 的流水表：用這份資料算出來相同（手機、日常、一般時段、鏡頭 50）', () => {
    const table: [string, number[]][] = [['小紅書', [11, 35, 111, 350]], ['抖音', [16, 50, 158, 500]], ['OnlyFans', [28, 90, 285, 500]], ['夜蝶直播', [24, 75, 237, 500]]]
    const fans = [1000, 10_000, 100_000, 1_000_000]
    const accounts: Patch = (w) => void (w.start.modules.platform = { accounts: table.flatMap(([name]) => { const p = w.modules.platform.platforms.find((x: any) => x.name === name); return fans.map((n) => ({ id: `${p.id}${n}`, platform: p.id, name: `${p.id}${n}`, fans: n })) }) })
    // 沒有相簿時鏡頭分是 50
    const { s } = stage({ patches: [accounts], without: ['photos'] })
    for (const [name, want] of table) expect(fans.map((n) => Math.round(flow(s, `live:${P(s, name)}${n}`)!)), name).toEqual(want)
  })
})

// ---- 舞台 ----

it('1. 手機開播三段 → 下播：每一筆收入都是「上班」，帳上的錢對得起來；帳號頁看得到這個月的收入', async () => {
  const { s, say, ui } = stage()
  const a = account(s, '抖音', '小夏還沒睡', 20_000)
  const money = total(s)
  await start(s, a)
  expect(live(s)).toMatchObject({ role: 'host', account: a.id, job: `live:${a.id}` })
  expect(live(s).rig).toBeUndefined()
  await say('唱一首歌', c('stream_act', { level: 1, effort: 2 }))
  await say('繼續')
  await ui('end_scene')
  const shifts = evs(s, 'shift_worked')
  expect(shifts.map((x) => [x.job, x.minutes])).toEqual(Array(3).fill([`live:${a.id}`, 30]))
  expect(total(s) - money).toBe(sum(shifts.map((x) => x.pay)))
  expect(last(s)).toMatchObject({ minutes: 90, pay: total(s) - money })
  expect(acc(s, a.id).fans).toBe(20_000 + last(s).fans)
  expect(any(sceneView(s))).toMatchObject({ over: true })
  expect(JSON.stringify(page(s, '抖音', { page: 'me', id: a.id }))).toContain(q(s, 'economy.format', last(s).pay))
  consistent(s)
})

it('2. 買入門直播電腦 → 隔天送到 → 在家用電腦播，流水多一點 → 出門只能用手機 → 搬家後還能用', async () => {
  const x = stage({ patches: [bank(100_000)] })
  const { s } = x
  const a = account(s, '抖音', '小夏還沒睡', 40_000)
  const goods = q(s, 'shop.get', 'shop_online').goods.find((g: any) => g.price === 4800)
  await x.ui('buy', { shop: 'shop_online', item: goods.name })
  expect(q(s, 'livestream.rig') ?? null).toBeNull()
  const before = flow(s, `live:${a.id}`)!
  await x.wait(DAY)
  expect(q(s, 'livestream.rig')).toMatchObject({ boost: 1.05 })
  expect(flow(s, `live:${a.id}`)! / before).toBeCloseTo(1.05, 5)
  await start(s, a)
  expect(live(s)).toMatchObject({ rig: { boost: 1.05 }, place: 'old_compound' })
  await x.ui('end_scene')
  await x.ui('move', { to: 'fsic_1f' })
  expect(s.state.locationId).toBe('fsic_1f')
  expect(q(s, 'livestream.rig') ?? null).toBeNull()
  await start(s, a)
  expect(live(s).rig).toBeUndefined()
  await x.ui('end_scene')
  // 搬到 2307、退掉老小區：把東西搬過去
  await x.ui('ask_lease', { place: 'fsic_2307' })
  await x.ui('sign_contract', { offer: q(s, 'contract.offers').find((o: any) => o.subject === 'fsic_2307').id })
  await x.ui('terminate_contract', { contract: 'lease_home' })
  expect(q(s, 'housing.homes')).toEqual(['fsic_2307'])
  await x.ui('collect_belongings')
  await x.ui('move', { to: 'fsic_2307' })
  expect(s.state.locationId).toBe('fsic_2307')
  expect(q(s, 'livestream.rig')).toMatchObject({ boost: 1.05 })
  consistent(s)
})

it('3. 工作室：簽主播約 → 用工作室的電腦與帳號播滿一個月：時數、分成、保底、墊付和現在的規則一致 → 解約 → 帳號與電腦都不能用', async () => {
  // 一個月都待在工作室，睡不好：精力不是這裡要測的，主播一班改成 12
  const light: Patch = (w) => void (w.modules.occupation.occupations.find((o: any) => o.id === 'streamer').shift.stamina = 12)
  const x = stage({ patches: [startAt('fsic_15f_studio'), bank(200_000), light] })
  const { s } = x
  await x.until(day(3, 9))
  await hire(x, 'assistant')
  // 助理也在那裡工作：電腦用得到，但帳號是主播約才有
  expect(q(s, 'livestream.rig')).toMatchObject({ boost: 1.35 })
  expect(theirs(s)).toBeUndefined()
  await hire(x, 'streamer')
  const a = theirs(s)
  const job = jobs(s).find((j) => j.org === XQ).key
  const contract = contractOf(s)
  const clause = (type: string) => contract.clauses.find((k: any) => k.type === type)?.params
  // 十月：每週五天、一天六小時（簽約當月不算）
  await x.until(day(31, 1))
  const n = evs(s, 'shift_worked').length
  let played = 0
  for (let d = 31; d < 61 && played < 120; d++) {
    if ((d - 1) % 7 >= 5) continue
    await x.until(day(d, 18))
    for (const segments of [8, 4]) {
      const r = await start(s, a, { quick: 'quick', segments })
      expect(r.rejected, `第 ${d} 天`).toEqual([])
    }
    played += 6
  }
  const shifts = evs(s, 'shift_worked').slice(n)
  expect(shifts.every((y) => y.job === job && y.contract === contract.id)).toBe(true)
  expect(sum(shifts.map((y) => y.minutes))).toBe(played * HOUR)
  for (const y of shifts) {
    expect(y.share).toBeCloseTo(clause('revenue_share').share, 5)
    expect(Math.abs(y.pay - y.revenue * y.share * y.factor)).toBeLessThanOrEqual(8)
  }
  const paid = sum(shifts.map((y) => y.pay))
  await x.until(day(62, 1))
  const met = played >= clause('min_hours').hours
  expect(evs(s, 'hours_checked').at(-1)).toMatchObject({ contract: contract.id, minutes: played * HOUR, met })
  const topUp = any(s.state.modules.economy).ledger.filter((t: any) => t.amount > 0 && String(t.what).includes('4.3'))
  expect(sum(topUp.map((t: any) => t.amount))).toBe(met ? Math.max(0, clause('guarantee').amount - paid) : 0)
  expect(evs(s, 'offset_charged').length).toBeGreaterThan(0)
  await x.ui('terminate_contract', { contract: contract.id })
  expect(q(s, 'platform.standing', a.id).state).toBe('已封')
  expect(q(s, 'livestream.rig') ?? null).toBeNull()
  expect((await x.ui('go_live', { account: a.id })).rejected).toHaveLength(1)
  expect(live(s)).toBeNull()
  eachBranchReplays(s)
}, 180_000)

it('4. B站到一千粉之後開播：聊天室跳出「開通了艦長」，本場打賞不含它；下個月 1 日入帳一次。邊走邊播、用電腦播到一半離開', async () => {
  const x = stage({ patches: [bank(100_000)] })
  const { s } = x
  const a = account(s, 'B站', '小夏讀信', 4000)
  const paid = q(s, 'platform.paid', a.id)
  expect(paid.count).toBe(7)
  const money = total(s)
  await start(s, a)
  const joined = () => side(s).filter((l) => l.text.includes('開通了艦長'))
  expect(joined()).toHaveLength(2)
  for (const l of joined()) expect(l.amount).toBeUndefined()
  expect(sum(side(s).filter((l) => l.kind === 'gift').map((l) => l.value!))).toBe(seg(s).revenue)
  await x.say('下樓走走，邊走邊播', c('move', { to: 'fsic_1f' }))
  expect(s.state.locationId).toBe('fsic_1f')
  expect(live(s).segments).toHaveLength(2)
  await x.ui('end_scene')
  expect(total(s) - money).toBe(sum(evs(s, 'shift_worked').map((y) => y.pay)))
  expect(q(s, 'economy.received', { ref: `paid:${a.id}` }) ?? 0).toBe(0)
  await x.until(day(31, 1))
  const got = any(s.state.modules.economy).ledger.filter((t: any) => t.amount > 0 && String(t.what).includes(paid.name))
  expect(got).toHaveLength(1)

  await x.ui('move', { to: 'old_compound' })
  await x.ui('buy', { shop: 'shop_online', item: q(s, 'shop.get', 'shop_online').goods.find((g: any) => g.price === 12_800).name })
  await x.wait(DAY)
  await start(s, a)
  expect(live(s).rig).toMatchObject({ boost: 1.08 })
  await x.say('出門', c('move', { to: 'fsic_1f' }))
  expect(live(s)).toBeNull()
  expect(last(s).segments).toHaveLength(1)
  expect(facts(s)).toContain('離開了放電腦的地方')
  consistent(s)
})

it('5. 同一份合約，粉絲從 1.5 萬到 5 萬，流水跟著變；沒有帳號的舊存檔，工作室上班照舊', async () => {
  const x = stage({ patches: [startAt('fsic_15f_studio')] })
  const { s } = x
  await x.until(day(3, 9))
  await hire(x, 'streamer')
  const job = jobs(s).find((j) => j.org === XQ).key
  const at = (fans: number) => { ok(s, 'edit_account', { account: theirs(s).id, fans }); return flow(s, job)! }
  const [low, high] = [at(15_000), at(50_000)]
  expect(high / low).toBeCloseTo(Math.sqrt(50 / 15), 1)
  // M8 的存檔：沒有平台與直播的資料
  const old = JSON.parse(JSON.stringify(saveGame(s))) as ReturnType<typeof saveGame>
  for (const y of [old.state, old.timeline.root.state]) for (const id of ['platform', 'feed', 'photos', 'livestream']) delete y.modules[id]
  const loaded = createSession({ world: s.world, prompts: s.prompts, ai: s.ai, modules: lustincity.modules as GameModule[], state: old.state, timeline: old.timeline })
  expect(flow(loaded, job)).toBeUndefined()
  const r = await runAction(loaded, 'occupation.work')
  expect(r.rejected).toEqual([])
  expect(evs(loaded, 'shift_worked')).toHaveLength(1)
  expect(live(loaded) ?? null).toBeNull()
})

it('6. 快速播六小時：遇到事停下來寫一段 → 播完剩下的，時數與錢都對', async () => {
  const x = stage({ patches: [trouble('trolls', 0.5)] })
  const { s } = x
  const a = account(s, '抖音', '小夏還沒睡', 20_000)
  const money = total(s)
  let stops = 0
  for (const segments of [8, 4]) {
    await start(s, a, { quick: 'quick', segments })
    while (live(s)) {
      stops++
      expect(seg(s).event.id).toBe('trolls')
      expect(s.state.narrative.at(-1)!.quiet).toBeUndefined()
      const b = any(sceneView(s)).buttons.find((y: any) => y.command === 'quick_rest')
      if (b) await runQuiet(s, { label: b.label, command: c('quick_rest') })
      else await x.ui('end_scene')
    }
  }
  expect(stops).toBeGreaterThan(0)
  const shifts = evs(s, 'shift_worked')
  expect(sum(shifts.map((y) => y.minutes))).toBe(6 * HOUR)
  expect(total(s) - money).toBe(sum(shifts.map((y) => y.pay)))
  expect((await x.ui('go_live', { account: a.id })).rejected).toHaveLength(1)
  consistent(s)
})

it('7. 過警告線、最後警告、斷播停用；停用時「上班」照舊', async () => {
  const x = stage({ patches: [startAt('fsic_15f_studio')] })
  const { s } = x
  await x.until(day(3, 9))
  await hire(x, 'streamer')
  const a = theirs(s)
  const { warn, ban } = q(s, 'platform.find', a.platform)
  await start(s, a)
  const act = (level: number) => x.say('照我說的播', c('stream_act', { level, effort: 1 }))
  await act(warn)
  expect(q(s, 'platform.standing', a.id).warns).toBe(1)
  await act(ban)
  expect(live(s).last).toBe(true)
  expect(q(s, 'platform.standing', a.id).state).toBe('正常')
  await act(ban)
  expect(live(s)).toBeNull()
  expect(q(s, 'platform.standing', a.id).state).toBe('停用中')
  expect((await x.ui('go_live', { account: a.id })).rejected).toHaveLength(1)
  const n = evs(s, 'shift_worked').length
  const r = await runAction(s, 'occupation.work')
  expect(r.rejected).toEqual([])
  expect(evs(s, 'shift_worked')).toHaveLength(n + 1)
  await x.wait(any(s.world.modules).platform.rules.stopDays * DAY)
  expect(q(s, 'platform.standing', a.id).state).toBe('正常')
  consistent(s)
})

it('8. 「直播中」分頁 → 進去看 → 按鈕與打字送禮，錢各只扣一次；時段到了自己下播', async () => {
  const x = stage({ patches: [bank(5000)] })
  const { s } = x
  const site = q(s, 'platform.list').filter((p: any) => q(s, 'platform.installed').includes(p.id)).map((p: any) => p.id)
  const who = any(s.world.modules).feed.accounts.find((y: any) => y.live && site.includes(y.platform))
  const slot = who.live[0]
  // 9 月 1 日是週一（0）
  const d = 2 + [0, 1, 2, 3, 4, 5, 6].find((i) => !slot.days.length || slot.days.includes((1 + i) % 7))!
  await x.until(day(d, slot.from) + 5)
  const onair = any(appView(s, 'platform.app', { key: who.platform, page: 'onair' }))
  const card = block(onair, 'cards').cards.find((y: any) => y.who.name === who.name)
  expect(card).toBeTruthy()
  const b = card.buttons.find((y: any) => y.command === 'watch_live')
  await runStaged(s, '', [{ label: b.label, command: { type: b.command, params: b.params } }])
  expect(live(s)).toMatchObject({ role: 'watch' })
  const money = total(s)
  const [cheap, more] = any(s.world.modules).livestream.gifts.filter((g: any) => [30, 52].includes(g.price))
  ok(s, 'tip_host', { gift: cheap.name })
  expect(total(s)).toBe(money - 30)
  await x.say('再送她一個', c('tip_host', { gift: more.name }))
  expect(total(s)).toBe(money - 82)
  for (const g of [cheap, more]) expect(side(s).filter((l) => l.text.includes(g.name)), g.name).toHaveLength(1)
  await regenerateTurn(s)
  expect(total(s)).toBe(money - 82)
  for (let i = 0; i < 4 * slot.hours + 1 && live(s); i++) await x.say('繼續看')
  expect(live(s)).toBeNull()
  expect(facts(s)).toContain('下播')
  expect(evs(s, 'shift_worked')).toEqual([])
  consistent(s)
})

// 審查 2026-12-24-batch2 必修 1：玩家自己說的就是決定，到了大額門檻也不另外問；扣了錢才算送出
it('8-1. 打字一次送好幾個、總額到了大額門檻：直接扣款，不出確認卡；付不出來就一個都不送', async () => {
  const x = stage({ patches: [bank(20000)] })
  const { s } = x
  const who = any(s.world.modules).feed.accounts.find((y: any) => y.live)
  const slot = who.live[0]
  const d = 2 + [0, 1, 2, 3, 4, 5, 6].find((i) => !slot.days.length || slot.days.includes((1 + i) % 7))!
  await x.until(day(d, slot.from) + 5)
  await x.say('看直播', c('watch_live', { account: who.id }))
  expect(live(s)).toMatchObject({ role: 'watch' })
  const gift = any(s.world.modules).livestream.gifts.reduce((a: any, b: any) => (b.price > a.price ? b : a))
  const count = Math.ceil(q(s, 'economy.majorAmount') / gift.price) + 1
  const paid = gift.price * count
  const had = total(s)
  const sent = () => evs(s, 'gift_sent').length
  // 萃取又記了一次同一筆：不再扣、也不出卡
  x.next.extraction = { commands: [c('spend', { amount: paid, what: `打賞${who.name}`, category: '娛樂' })] }
  const r = await x.say(`送她${count}個`, c('tip_host', { gift: gift.name, count }))
  expect(r.rejected).toEqual([expect.stringContaining('已經記過了')])
  expect(s.state.pending).toEqual([])
  expect([total(s), sent()]).toEqual([had - paid, count])
  expect(side(s).filter((l) => l.kind === 'me' && l.text.includes(gift.name))).toHaveLength(count)
  expect(facts(s)).toContain(`${gift.name}×${count}`)
  x.next.intent = [c('tip_host', { gift: gift.name, count })]
  await rejudgeTurn(s)
  expect([total(s), live(s).sent.length]).toEqual([had - paid, count])
  // 按鈕照舊
  ok(s, 'tip_host', { gift: gift.name })
  expect(total(s)).toBe(had - paid - gift.price)
  const n = sent()
  const broke = await x.say('再送她九十九個', c('tip_host', { gift: gift.name, count: 99 }))
  expect(broke.rejected.join()).toContain('錢不夠')
  expect([total(s), sent()]).toEqual([had - paid - gift.price, n])
  expect(any(s.state.modules.economy).bills).toEqual([])
  consistent(s)
})

it('9. 直播中重生成、重新判定、切換版本、倒回、存讀檔：狀態一致、不多呼叫 AI', async () => {
  const x = stage()
  const { s } = x
  const a = account(s, '抖音', '小夏還沒睡', 20_000)
  const begin = [total(s), acc(s, a.id).fans]
  await start(s, a)
  await x.say('繼續')
  const now = () => structuredClone([total(s), acc(s, a.id), live(s), s.state.time])
  const [before, n] = [now(), x.crowds()]
  expect(n).toBe(2)
  await regenerateTurn(s)
  expect(now()).toEqual(before)
  expect(x.crowds()).toBe(n + 1)
  switchVersion(s, turnVersions(s)[0]!.versionId)
  expect(now()).toEqual(before)
  await rejudgeTurn(s)
  expect(live(s).segments).toHaveLength(2)
  expect(x.crowds()).toBe(n + 2)
  const loaded = saveAndLoad(s)
  expect(sceneView(loaded)).toEqual(sceneView(s))
  rewindTurn(s)
  rewindTurn(s)
  expect([total(s), acc(s, a.id).fans]).toEqual(begin)
  expect(live(s)).toBeNull()
  expect(x.crowds()).toBe(n + 2)
  consistent(s)
})

it('10. 漲粉：同一個帳號，一段漲的粉先變多再變少；一直播，收入不會無限往上', async () => {
  const gain = async (fans: number) => {
    const x = stage()
    const a = account(x.s, '抖音', '小夏還沒睡', fans)
    await start(x.s, a, { quick: 'quick', segments: 8 })
    return last(x.s).fans / 8
  }
  const [few, some, many] = [await gain(200), await gain(12_000), await gain(400_000)]
  expect(some).toBeGreaterThan(few * 3)
  expect(some).toBeGreaterThan(many * 3)
})

it('11. 沒有帳號、沒提到直播的五輪：三種提示詞和沒有這個模組時一字不差', async () => {
  const run = async (without?: string[]) => {
    const x = stage(without ? { without } : {})
    for (const line of ['整理房間', '去樓下買早餐', '傳訊息給周以寧說晚點回去', '試穿外套', '睡覺']) await x.say(line)
    return x.fake.calls.map((y) => `${y.task}\n${y.system}\n${y.user}`)
  }
  expect(await run()).toEqual(await run(['livestream']))
})
