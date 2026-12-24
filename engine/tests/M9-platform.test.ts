// M9-platform 的驗收測試（dev/work/M9-platform.md；10 章 §2–§4；ADR 0052；INV-95、INV-97、INV-99）。
// 平台是測試自己的四個（名稱是編的），相簿、技能、上班、合約用替身；訊息與帳務用真的模組。型別上用 any 存取狀態。
// 第 1 天是 2025-09-01（週一），10 月 1 日是第 31 天。

import { describe, expect, it } from 'vitest'
import { stableUnit } from '../src/kernel'
import type { GameModule } from '../src/kernel/types'
import { parseContractData } from '../src/modules/common/contract/data'
import { economyModule } from '../src/modules/common/economy'
import { phoneModule } from '../src/modules/common/phone'
import { platformModule } from '../src/modules/common/platform'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { crowdCard, runCrowd } from '../src/pipeline/crowd'
import { appView, deviceViews } from '../src/pipeline/device'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { reextractTurn, regenerateTurn, rejudgeTurn, rewindTurn, runTurn, switchVersion, turnVersions, type TurnResult } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60

const PLATFORMS = [
  { id: 'gram', name: '晨露', aliases: ['露露'], description: '分享生活的地方。', layout: 'masonry', post: true, live: true, chat: true, warn: 2, ban: 4, reach: 1.2, grow: 1.1, video: 1.5, hot: [[12, 14], [21, 26]] },
  { id: 'tube', name: '長片站', description: '影片站。', post: true, live: true, warn: 3, ban: 5, reach: 0.8, grow: 0.8, paid: { name: '長片站會員', unit: '船員', joined: '開通了會員', every: 'month', price: 168, perRoot: 0.12, minFans: 1000, needs: 'live' } },
  { id: 'free', name: '自由站', get: 'store', description: '什麼都能發。', post: true, reach: 0.9, grow: 0.12, cut: 0.2, paid: { name: '自由站訂閱', unit: '訂閱者', joined: '訂閱了', every: 'week', price: 15, perRoot: 1, minFans: 100, needs: 'post' } },
  { id: 'dark', name: '暗房', get: 'invite', description: '要有人帶。', live: true, chat: true },
  { id: 'chatty', name: '綠泡泡', aliases: ['泡泡'], in: 'messages', description: '聊天軟體。', group: true, circle: { name: '泡泡圈' } },
]
const DATA = {
  platforms: PLATFORMS,
  levels: [['日常', '平常的穿著'], ['養眼', '貼身'], ['擦邊', '布料很少'], ['大膽', '內衣'], ['露骨', '直接的']].map(([name, hint]) => ({ name, hint })),
  starts: 500,
  perFan: 0.35,
  rules: { warnKeepDays: 30, limitDays: 7, stopDays: 7, relapseDays: 30 },
  studio: { platform: 'gram', fans: [5000, 30000] },
}
const PHOTOS = [
  { id: 'p1', text: '窗邊側坐', level: 1, clip: undefined, factor: 1.1 },
  { id: 'v1', text: '在窗邊轉圈', level: 1, clip: 15, factor: 1.1 },
  { id: 'p4', text: '只穿內衣的自拍', level: 4, clip: undefined, factor: 1 },
]
const stub = (id: string, queries: Record<string, unknown>, more: object = {}): GameModule => any({ id, name: id, tier: 'common', queries, ...more })

type Opt = {
  accounts?: object[]; installed?: string[]; time?: number; crowd?: string | (() => string); bare?: boolean; platforms?: object[]; data?: object
  modules?: GameModule[]; pages?: (arg: any) => unknown; seed?: number; without?: boolean
}
function stage(o: Opt = {}) {
  const kit = { bonus: 0, month: {} as Record<string, { minutes: number; pay: number }> }
  const next = { intent: [] as unknown[], narration: '她照自己的步調過了這段時間。', extraction: {} as Record<string, unknown> }
  const find = (id: unknown) => PHOTOS.find((p) => p.id === id)
  const mods = o.bare
    ? []
    : [
        stub('photos', {
          get: (_: unknown, id: unknown) => find(id),
          list: () => PHOTOS,
          factor: (_: unknown, id: unknown) => find(id)?.factor ?? 0.85,
          pic: (_: unknown, id: unknown) => { const p = find(id); return p && { scene: 'window', text: p.text, badge: '出片', photo: p.id, ...(p.clip ? { clip: '0:15' } : {}) } },
        }),
        stub('skills', { bonus: (_: unknown, k: string) => (k === 'post' ? kit.bonus : 0) }),
        stub('occupation', { month: (_: unknown, key: string) => kit.month[key] ?? { minutes: 0, pay: 0 } }),
        any({
          id: 'x.contract', name: '合約替身', tier: 'common', events: { contract_signed: () => {}, contract_ended: () => {} },
          commands: [
            { type: 'x_sign', tier: 1, description: 'x', sources: ['ui'], params: {}, resolve: (ctx: any, c: any) => void ctx.emit('contract_signed', { contract: { id: c.params.id, party: 'org_studio', partyName: '測試工作室', kind: 'employment', title: '主播約', clauses: c.params.plain ? [] : [{ number: '5.1', type: 'account_ownership', text: '帳號歸工作室' }] } }) },
            { type: 'x_end', tier: 1, description: 'x', sources: ['ui'], params: {}, resolve: (ctx: any, c: any) => void ctx.emit('contract_ended', { id: c.params.id, reason: c.params.reason ?? 'player', contract: { id: c.params.id, party: 'org_studio', partyName: '測試工作室' } }) },
          ],
        }),
        ...(o.pages ? [any({ id: 'x.pages', name: '別的頁', tier: 'common', contributes: { platformPages: (_: unknown, arg: unknown) => o.pages!(arg) } })] : []),
      ]
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: () => next.narration,
      extraction: () => {
        const out = JSON.stringify({ narrativeLine: '過了一段時間', facts: [], ...next.extraction })
        next.extraction = {}
        return out
      },
      crowd: typeof o.crowd === 'function' ? o.crowd : (o.crowd ?? ''),
    },
    [...mods, ...(o.modules ?? []), ...(o.without ? [] : [platformModule as GameModule])],
    {
      ...(o.seed ? { seed: o.seed } : {}),
      world: (w: World) =>
        any({
          ...w,
          modules: { ...w.modules, platform: { ...DATA, ...o.data, platforms: o.platforms ?? PLATFORMS } },
          start: { ...w.start, time: o.time ?? 10 * 60, modules: { economy: ECO_START, phone: {}, platform: { accounts: o.accounts ?? [], installed: o.installed ?? [] } } },
        }),
    },
  )
  const ui = (type: string, params: object, input = '') => runTurn(s, input, { commands: [{ type, params: any(params) }] })
  return { s, fake, kit, next, ui, wait: (minutes: number) => ui('wait', { minutes, activity: '過日子' }, '過日子') }
}
const ECO_START = { accounts: [{ id: 'cash', name: '現金', kind: 'cash', balance: 300 }, { id: 'bank', name: '銀行卡', kind: 'bank', balance: 1000 }], expenses: [] }

const GRAM = { id: 'g', platform: 'gram', name: '小夏還沒睡' }
const TUBE = { id: 't', platform: 'tube', name: '小夏的長片' }
const FREE = { id: 'f', platform: 'free', name: 'xiaxia' }
const st = (s: Session) => any(s.state.modules.platform)
const acc = (s: Session, id: string) => st(s).accounts.find((a: any) => a.id === id)
const posts = (s: Session): any[] => st(s).posts
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const now = (s: Session, type: string, params: object) => runInstant(s, { type, params: any(params) })
const publish = (s: Session, params: object = {}) => {
  expect(now(s, 'publish_post', { account: 'g', text: '今天的光很好', ...params })).toEqual({ ok: true })
  return posts(s).at(-1)
}
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type).map((e) => any(e.payload))
const user = (fake: { calls: any[] }, task: string) => fake.calls.filter((c) => c.task === task).at(-1)!.user as string
const page = (s: Session, key: string, at: object = {}) => any(appView(s, 'platform.app', { key, ...at }))
const block = (v: any, kind: string) => v.blocks.find((b: any) => b.kind === kind)
const change = (r: TurnResult, text: string) => r.changes.find((c) => c.text.includes(text))
const phone = (s: Session) => any(deviceViews(s).find((d) => d.tab.id === 'phone'))
const icon = (s: Session, id: string) => phone(s).apps.find((a: any) => a.id === `platform.app:${id}`)
const read = (level: number, o: object = {}) => JSON.stringify({ level, fit: 2, tags: ['#日常', '滬漂'], ...o })

const curve = (x: number, c = { rise: 1500, fall: 12000, gain: 1.25 }) => ((0.5 + (0.5 * x) / (x + c.rise)) / (1 + (x / c.fall) ** 1.5)) * c.gain
/** 照工單的公式算一則的目標 */
function goal(s: Session, id: string, o: { fans: number; reach?: number; grow?: number; hour: number; photo?: number; video?: number; level?: number; fit?: number; bonus?: number; limited?: boolean; nth?: number }) {
  const u = stableUnit(s.state.seed, `post:${id}`)
  const [lo, hi] = u < 0.5 ? [0.5, 0.9] : u < 0.88 ? [0.9, 1.6] : u < 0.985 ? [2, 4] : [8, 20]
  const luck = lo! + (hi! - lo!) * stableUnit(s.state.seed, `post2:${id}`)
  const views = Math.round(((500 + o.fans * 0.35) * (o.reach ?? 1.2) * o.hour * [0.7, 1, 1.25][o.fit ?? 1]! * (o.photo ?? 0.85) * (o.video ?? 1) * [1, 1.1, 1.2, 1.3, 1.4][(o.level ?? 1) - 1]! * luck * (1 + (o.bonus ?? 0)) * (o.limited ? 0.5 : 1)) / (o.nth ?? 1))
  const likes = Math.round(views * (0.04 + 0.05 * stableUnit(s.state.seed, `post3:${id}`)))
  const grow = o.grow ?? 1.1
  return { views, likes, comments: Math.round(likes * 0.06), saves: Math.round(likes * 0.1), fans: Math.round(views * 0.01 * grow * curve(o.fans / grow)) }
}

describe('反應的公式', () => {
  it('粉絲、時段、契合、鏡頭、影片、尺度、技能、限流、今天第幾則：每一項單獨變化', async () => {
    const one = async (setup: { fans?: number; time?: number; account?: object; bonus?: number; seen?: string }, params: object, want: object) => {
      const { s, kit } = stage({ accounts: [{ ...GRAM, fans: setup.fans ?? 0, ...setup.account }], time: setup.time ?? 10 * 60, ...(setup.seen ? { crowd: setup.seen } : {}) })
      kit.bonus = setup.bonus ?? 0
      if (setup.seen) await runCrowd(s, 'platform.preview', { account: 'g', text: '今天的光很好', ...params })
      const p = publish(s, params)
      expect(p.goal, JSON.stringify([setup, params])).toEqual(goal(s, p.id, { fans: setup.fans ?? 0, hour: 1, ...want }))
    }
    for (const fans of [0, 1000, 100_000]) await one({ fans }, {}, {})
    // 熱門時段（含跨夜）、深夜、熱門蓋過深夜
    for (const [h, hour] of [[12, 1.2], [14, 1], [21, 1.2], [23, 1.2], [1, 1.2], [2, 0.7], [5, 0.7], [6, 1]] as const) await one({ time: h * 60 }, {}, { hour })
    await one({}, { photo: 'p1' }, { photo: 1.1 })
    await one({}, { photo: 'v1' }, { photo: 1.1, video: 1.5 })
    await one({ seen: read(3) }, {}, { fit: 2, level: 3 })
    await one({ seen: JSON.stringify({ level: 1, fit: 0, tags: [] }) }, {}, { fit: 0 })
    await one({ bonus: 0.2 }, {}, { bonus: 0.2 })
    await one({ account: { limitedUntil: 3 * DAY } }, {}, { limited: true })
  })

  it('同一天的第二、三則除以 2、3；隔天重新算；平台沒有影片倍率就是 1', async () => {
    const { s, wait } = stage({ accounts: [GRAM, { ...TUBE, fans: 0 }] })
    for (const nth of [1, 2, 3]) {
      // 前一則一發出去就可能多一兩個粉絲
      const fans = acc(s, 'g').fans
      const p = publish(s)
      expect(p.goal).toEqual(goal(s, p.id, { fans, hour: 1, nth }))
    }
    const v = publish(s, { account: 't', photo: 'v1' })
    expect(v.goal).toEqual(goal(s, v.id, { fans: 0, reach: 0.8, grow: 0.8, hour: 1, photo: 1.1 }))
    await wait(DAY)
    const fans = acc(s, 'g').fans
    const next = publish(s)
    expect(next.goal).toEqual(goal(s, next.id, { fans, hour: 1 }))
  })

  it('長的過程：發布當下 8%，之後照時間，三天到頂；一次跳和一段一段等一樣；粉絲加起來剛好', async () => {
    const at = (g: any, h: number) => { const f = h >= 72 ? 1 : Math.max(0.08, 1 - Math.exp(-h / 12)); return { views: Math.round(g.views * f), likes: Math.round(g.likes * f), comments: Math.round(g.comments * f), fans: Math.round(g.fans * f) } }
    const { s, wait } = stage({ accounts: [{ ...GRAM, fans: 5000 }] })
    const p = publish(s)
    expect(p.now).toEqual(at(p.goal, 0))
    expect(acc(s, 'g').fans).toBe(5000 + p.now.fans)
    let last = 0
    for (const h of [2, 8, 24, 72, 100]) {
      await wait((h - last) * 60)
      last = h
      expect(posts(s)[0].now, `${h} 小時`).toEqual(at(p.goal, h))
      expect(acc(s, 'g')).toMatchObject({ fans: 5000 + posts(s)[0].now.fans, likes: posts(s)[0].now.likes })
    }
    expect(posts(s)[0].now.fans).toBe(p.goal.fans)
    // 一段時間一個事件；長完就不再有
    expect(evs(s, 'numbers_grew').length).toBeLessThanOrEqual(4)
    const jump = stage({ accounts: [{ ...GRAM, fans: 5000 }] })
    publish(jump.s)
    await jump.wait(100 * 60)
    expect(evs(jump.s, 'numbers_grew')).toHaveLength(1)
    expect(posts(jump.s)[0].now).toEqual(posts(s)[0].now)
  })

  it('漲粉曲線：前期慢、中期快、後期慢；三個參數是資料；平台大小照 grow 換算', () => {
    const { s } = stage({ accounts: [{ ...TUBE, fans: 0 }] })
    const at = (x: number) => { acc(s, 't').fans = Math.round(x * 0.8); return q(s, 'platform.growth', 't') as number }
    for (const [x, want] of [[0, 0.63], [1000, 0.85], [2650, 0.93], [10_000, 0.66], [30_000, 0.25], [100_000, 0.05]] as const) expect(at(x), String(x)).toBeCloseTo(want, 1)
    const xs = Array.from({ length: 200 }, (_, i) => i * 250)
    const ys = xs.map(at)
    const top = ys.indexOf(Math.max(...ys))
    expect(xs[top]).toBeGreaterThan(1500)
    expect(xs[top]).toBeLessThan(4000)
    for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!, String(xs[i])).toSatisfy((d: number) => (i <= top ? d >= 0 : d <= 0))
    for (const x of [0, 1_000_000]) expect(at(x)).toBeGreaterThan(0)
    const other = stage({ accounts: [{ ...TUBE, fans: 8000 }], data: { curve: { rise: 1, fall: 5000, gain: 2 } } })
    expect(q(other.s, 'platform.growth', 't')).toBeCloseTo(curve(10_000, { rise: 1, fall: 5000, gain: 2 }), 5)
  })
})

describe('兩條線', () => {
  it('警告：三十天內三次就限流七天並歸零；三十天後自己消；限流到期恢復', async () => {
    const { s, wait } = stage({ accounts: [GRAM], crowd: () => read(2) })
    const risky = async () => {
      await runCrowd(s, 'platform.preview', { account: 'g', text: '今天的光很好' })
      publish(s)
    }
    await risky()
    expect(q(s, 'platform.standing', 'g')).toMatchObject({ state: '正常', warns: 1 })
    await wait(31 * DAY)
    expect(q(s, 'platform.standing', 'g').warns).toBe(0)
    for (const n of [1, 2]) {
      await risky()
      expect(q(s, 'platform.standing', 'g').warns).toBe(n)
    }
    await risky()
    expect(q(s, 'platform.standing', 'g')).toMatchObject({ state: '限流中', warns: 0, until: s.state.time + 7 * DAY })
    await wait(7 * DAY)
    expect(q(s, 'platform.standing', 'g').state).toBe('正常')
  })

  it('封禁線：沒看過效果只記警告；看過還是發就下架、停用七天；三十天內再一次是永久；粉絲留著', async () => {
    const { s, wait } = stage({ accounts: [{ ...GRAM, fans: 800 }], crowd: () => read(4) })
    publish(s, { photo: 'p4' })
    expect(q(s, 'platform.standing', 'g')).toMatchObject({ state: '正常', warns: 1 })
    expect(posts(s)[0]).not.toHaveProperty('removed')
    const see = () => runCrowd(s, 'platform.preview', { account: 'g', text: '今天的光很好', photo: 'p4' })
    await see()
    // 看過之後又改了文案：當作沒看過
    publish(s, { photo: 'p4', text: '改過的文案' })
    expect(q(s, 'platform.standing', 'g')).toMatchObject({ state: '正常', warns: 2 })
    await see()
    const fans = acc(s, 'g').fans
    publish(s, { photo: 'p4' })
    expect(posts(s).at(-1)).toMatchObject({ removed: true, goal: { views: 0, fans: 0 } })
    expect(q(s, 'platform.standing', 'g')).toMatchObject({ state: '停用中', until: s.state.time + 7 * DAY })
    expect(acc(s, 'g').fans).toBe(fans)
    const r = now(s, 'publish_post', { account: 'g', text: '還在嗎' })
    expect(r).toMatchObject({ ok: false })
    expect(r.reason).toBeTruthy()
    await wait(7 * DAY)
    expect(q(s, 'platform.standing', 'g').state).toBe('正常')
    await see()
    publish(s, { photo: 'p4' })
    expect(q(s, 'platform.standing', 'g').state).toBe('已封')
    await wait(60 * DAY)
    expect(q(s, 'platform.standing', 'g').state).toBe('已封')
  })

  it('沒有線的平台永遠沒事；給 livestream 用的查詢與系統指令走同一套', async () => {
    const { s } = stage({ accounts: [FREE, GRAM], installed: ['free'], crowd: () => read(5) })
    for (let i = 0; i < 4; i++) {
      await runCrowd(s, 'platform.preview', { account: 'f', text: '今天的光很好', photo: 'p4' })
      publish(s, { account: 'f', photo: 'p4' })
    }
    expect(q(s, 'platform.standing', 'f')).toMatchObject({ state: '正常', warns: 0 })
    expect(q(s, 'platform.crossed', 'f', 5, { when: 'live' })).toEqual({ text: '' })
    expect(q(s, 'platform.crossed', 'g', 1, { when: 'live' })).toEqual({ text: '' })
    expect(q(s, 'platform.crossed', 'g', 2, { when: 'live' })).toMatchObject({ warn: true })
    expect(q(s, 'platform.crossed', 'g', 4, { when: 'live' })).toMatchObject({ stop: true })
    expect(q(s, 'platform.crossed', 'g', 4, { when: 'post', previewed: false })).toMatchObject({ warn: true })
    expect(q(s, 'platform.crossed', 'g', 4, { when: 'post', previewed: true })).toMatchObject({ stop: true })
    expect(acc(s, 'g').warns).toEqual([])
  })
})

describe('引流', () => {
  it('新粉絲的一成跟著連結過去，再乘那個帳號的漲粉曲線；零頭累積，不會每小時都捨掉', async () => {
    const { s, wait } = stage({ accounts: [{ ...GRAM, fans: 20_000, link: 'f' }, { ...FREE, fans: 300 }], installed: ['free'] })
    const p = publish(s)
    for (let i = 0; i < 36; i++) await wait(120)
    const moved = acc(s, 'f').fans - 300
    const rate = curve(300 / 0.12)
    expect(p.goal.fans).toBeGreaterThan(10)
    expect(moved).toBeGreaterThan(0)
    expect(Math.abs(moved - p.goal.fans * 0.1 * rate)).toBeLessThanOrEqual(1.5)
    expect(acc(s, 'g').fans).toBe(20_000 + p.goal.fans)
  }, 30_000)

  it('連到停用的、已經刪掉的、互相連、連到自己', async () => {
    const { s, wait } = stage({ accounts: [{ ...GRAM, fans: 20_000 }, { ...FREE, fans: 300, stopped: { until: null, why: 'x' } }, { ...TUBE, fans: 100 }], installed: ['free'] })
    expect(now(s, 'set_link', { account: 'g', link: 'g' }).ok).toBe(false)
    expect(now(s, 'set_link', { account: 'g', link: 'nope' }).ok).toBe(false)
    expect(now(s, 'set_link', { account: 'g', link: 'f' })).toEqual({ ok: true })
    publish(s)
    await wait(3 * DAY)
    expect(acc(s, 'f').fans).toBe(300)
    expect(now(s, 'set_link', { account: 'g', link: 't' })).toEqual({ ok: true })
    expect(now(s, 'set_link', { account: 't', link: 'g' })).toEqual({ ok: true })
    const before = acc(s, 'g').fans
    const p = publish(s)
    await wait(3 * DAY)
    expect(acc(s, 't').fans).toBeGreaterThan(100)
    // 帶過去的不會再帶回來
    expect(acc(s, 'g').fans).toBe(before + p.goal.fans)
    expect(now(s, 'delete_account', { account: 't' })).toEqual({ ok: true })
    publish(s)
    await wait(DAY)
  })

  it('系統給的漲粉照數字加，不再乘一次；帶上直播的時間與訂閱人數', async () => {
    const live: GameModule = any({ id: 'x.live', name: 'x', tier: 'common', commands: [{ type: 'x_live', tier: 1, description: 'x', sources: ['ui'], params: {}, resolve: (ctx: any, c: any) => { ctx.dispatch('add_fans', c.params); ctx.dispatch('add_warn', { account: c.params.account, why: '尺度' }) } }] })
    const { s, ui } = stage({ accounts: [{ ...TUBE, fans: 100_000 }], modules: [live] })
    await ui('x_live', { account: 't', n: 37, live: true, members: 38 })
    expect(acc(s, 't')).toMatchObject({ fans: 100_037, lastLive: 600, members: 38, warns: [{ at: 600, why: '尺度' }] })
  })
})

describe('訂閱（貢獻點 incomes）', () => {
  const offer = (s: Session, from: number, to: number) => any(moduleCtx(s)).gather('incomes', { from, to }).flatMap((c: any) => c.value)

  it('人數照粉絲的平方根、過門檻才有；這一期沒發文、沒開播、停用中時有理由；抽成照平台', () => {
    const { s } = stage({ accounts: [{ ...FREE, fans: 99 }, { ...TUBE, fans: 1000 }], installed: ['free'] })
    expect(offer(s, 0, DAY)).toMatchObject([{ ref: 'paid:t', name: '長片站會員', unit: '船員', every: 'month', price: 168, count: 3, cut: 0.5 }])
    expect(offer(s, 0, DAY)[0].skip).toBeTruthy()
    acc(s, 'f').fans = 100
    publish(s, { account: 'f' })
    const free = () => offer(s, 0, DAY).find((x: any) => x.ref === 'paid:f')
    expect(free()).toMatchObject({ count: 10, price: 15, every: 'week', cut: 0.2 })
    expect(free()).not.toHaveProperty('skip')
    // 只發文不算開播；開播的時間要在這一期裡，尾端不算
    publish(s, { account: 't' })
    const tube = (from: number, to: number) => offer(s, from, to).find((x: any) => x.ref === 'paid:t')
    expect(tube(0, DAY).skip).toBeTruthy()
    acc(s, 't').lastLive = 600
    expect(tube(0, DAY)).not.toHaveProperty('skip')
    expect(tube(0, 600).skip).toBeTruthy()
    acc(s, 'f').stopped = { until: null, why: 'x' }
    expect(free().skip).toBeTruthy()
    acc(s, 't').fans = 1_000_000
    expect(tube(0, DAY).count).toBe(120)
    acc(s, 't').fans = 0
    expect(tube(0, DAY)).toBeUndefined()
    expect(q(s, 'platform.paid', 't')).toBeNull()
    expect(q(s, 'platform.paid', 't', 10_000)).toMatchObject({ unit: '船員', joined: '開通了會員', count: 12, price: 168, every: 'month' })
  })

  it('接上帳務：一次跳三週只有發過文的那一週入帳；平台自己不送任何收支', async () => {
    const { s, wait } = stage({ accounts: [{ ...FREE, fans: 400 }], installed: ['free'], modules: [economyModule as GameModule] })
    publish(s, { account: 'f' })
    await wait(21 * DAY)
    const paid = evs(s, 'income_paid')
    expect(paid).toHaveLength(1)
    expect(paid[0].tx).toMatchObject({ at: 7 * DAY, ref: 'paid:f' })
    // 人數用入帳那時的粉絲
    expect(paid[0].tx.amount).toBe(Math.round(15 * paid[0].count * 0.8))
    expect(paid[0].count).toBeGreaterThanOrEqual(20)
    expect(evs(s, 'money_earned')).toHaveLength(0)
    // 「我」那一頁：人數與本月收入
    const me = block(page(s, 'free', { page: 'me' }), 'profile')
    expect(me.counts.find((c: any) => c.label === '訂閱者').value).toBe(String(Math.floor(Math.sqrt(acc(s, 'f').fans))))
    expect(me.counts.find((c: any) => c.label === '本月收入').value).toContain(String(paid[0].tx.amount))
  })
})

describe('帳號', () => {
  it('開帳號、改、刪：立刻生效；同平台同名是同一個；發文到不存在的、空的都拒絕', async () => {
    const { s } = stage()
    for (let i = 0; i < 2; i++) expect(now(s, 'open_account', { platform: 'gram', name: '小夏還沒睡', bio: '夜裡醒著' })).toEqual({ ok: true })
    expect(st(s).accounts).toHaveLength(1)
    const id = st(s).accounts[0].id
    expect(st(s).accounts[0]).toMatchObject({ platform: 'gram', bio: '夜裡醒著', fans: 0, warns: [] })
    for (const bad of [{ platform: 'nope', name: 'x' }, { platform: 'gram', name: ' ' }, { platform: 'chatty', name: 'x' }, { platform: 'dark', name: 'x' }]) expect(now(s, 'open_account', bad).ok, JSON.stringify(bad)).toBe(false)
    for (const bad of [{ account: 'nope', text: 'x' }, { account: id, text: '' }, { account: id, photo: 'nope' }]) expect(now(s, 'publish_post', bad).ok, JSON.stringify(bad)).toBe(false)
    expect(now(s, 'publish_post', { account: id, photo: 'p1' })).toEqual({ ok: true })
    const me = block(page(s, 'gram', { page: 'me' }), 'profile')
    const edit = me.buttons.find((b: any) => b.run === 'edit' && b.ask?.param === 'fans')
    expect(now(s, edit.command, { ...edit.params, fans: 12_000 })).toEqual({ ok: true })
    expect(acc(s, id).fans).toBe(12_000)
    expect(now(s, edit.command, { ...edit.params, fans: -1 }).ok).toBe(false)
    expect(now(s, 'delete_account', { account: id })).toEqual({ ok: true })
    expect(st(s)).toMatchObject({ accounts: [], posts: [] })
  })

  it('用說的開帳號、發文（意圖解析）：發文花十分鐘；對到不能發文的平台什麼都不做，也不算被拒絕', async () => {
    const { s, next, fake } = stage()
    next.intent = [{ type: 'open_account_said', params: { platform: '露露', name: '小夏' } }]
    await runTurn(s, '在晨露開個帳號叫小夏')
    expect(st(s).accounts).toMatchObject([{ platform: 'gram', name: '小夏' }])
    expect(user(fake, 'intent')).toContain('open_account_said')
    const t = s.state.time
    next.intent = [{ type: 'post_said', params: { platform: '晨露', text: '今天的光很好', level: 1 } }]
    const r = await runTurn(s, '把照片發到晨露')
    expect(posts(s)).toMatchObject([{ text: '今天的光很好', level: 1 }])
    expect(s.state.time).toBeGreaterThanOrEqual(t + 10)
    expect(r.brief.facts.join()).toContain('晨露')
    // 時間由這一輪過：事件的分鐘是 0（從 App 發的才是 10，算進滑手機的時間）
    expect(evs(s, 'post_published').at(-1).minutes).toBe(0)
    publish(s, { account: st(s).accounts[0].id })
    expect(evs(s, 'post_published').at(-1).minutes).toBe(10)
    next.intent = [{ type: 'post_said', params: { platform: '泡泡', text: '晚安', level: 1 } }]
    const r2 = await runTurn(s, '發個泡泡')
    expect(posts(s)).toHaveLength(2)
    expect(r2.changes.filter((c) => c.kind === 'rejected')).toEqual([])
  })

  it('合約資料：不認得的條款類型照留（帳號歸誰），引擎認得但缺參數的當敘事條款', () => {
    const clause = (type: string, params?: object) => ({ number: '1.1', text: 'x', type, ...(params ? { params } : {}) })
    const read = (c: object) => parseContractData({ templates: [{ id: 't', kind: 'employment', title: 't', clauses: [c] }] }).templates[0]!.clauses[0]!
    expect(read(clause('account_ownership')).type).toBe('account_ownership')
    expect(read(clause('rent', { amount: 100 })).type).toBe('rent')
    expect(read(clause('rent'))).not.toHaveProperty('type')
    expect(read({ number: '1.1', text: 'x' })).not.toHaveProperty('type')
  })

  it('工作室的帳號：簽約給、換約照留、解約收走、同一家再簽接回；玩家自己的不受影響；沒有那一條就沒有', async () => {
    const { s, ui } = stage({ accounts: [GRAM] })
    await ui('x_sign', { id: 'ct0', plain: true })
    expect(st(s).accounts).toHaveLength(1)
    await ui('x_sign', { id: 'ct1' })
    const work = () => st(s).accounts.find((a: any) => a.org === 'org_studio')
    expect(work()).toMatchObject({ platform: 'gram', contract: 'ct1' })
    expect(work().fans).toBeGreaterThanOrEqual(5000)
    expect(work().fans).toBeLessThanOrEqual(30_000)
    const fans = work().fans
    await ui('x_end', { id: 'ct1', reason: 'replaced' })
    await ui('x_sign', { id: 'ct2' })
    expect(st(s).accounts).toHaveLength(2)
    expect(work()).toMatchObject({ contract: 'ct2', fans })
    await ui('x_end', { id: 'ct2' })
    expect(q(s, 'platform.standing', work().id).state).toBe('已封')
    expect(q(s, 'platform.standing', 'g').state).toBe('正常')
    await ui('x_sign', { id: 'ct3' })
    expect(st(s).accounts).toHaveLength(2)
    expect(q(s, 'platform.standing', work().id).state).toBe('正常')
  })

  it('正文寫到帳號的處境（萃取）：記下、可以撤銷；粉絲只在這一輪引擎沒有改過時收', async () => {
    const { s, next, fake } = stage({ accounts: [{ ...GRAM, fans: 100 }] })
    const told = async (params: object, input = '看晨露') => {
      next.extraction = { commands: [{ type: 'record_account', params }] }
      return runTurn(s, input)
    }
    const r = await told({ id: 'g', now: '有品牌來問合作', fans: 5000 })
    expect(user(fake, 'extraction')).toContain('record_account')
    expect(acc(s, 'g')).toMatchObject({ now: '有品牌來問合作', fans: 5000 })
    undoChange(s, change(r, '有品牌來問合作')!.eventId)
    expect(acc(s, 'g').fans).toBe(100)
    expect(acc(s, 'g')).not.toHaveProperty('now')
    // 模型會把 id 寫成 account；負數、小數、文字不收
    for (const fans of [-5, 1.5, '很多']) await told({ account: 'g', now: '換了方向', fans })
    expect(acc(s, 'g')).toMatchObject({ now: '換了方向', fans: 100 })
    // 這一輪貼文正在長：不收
    publish(s)
    next.extraction = { commands: [{ type: 'record_account', params: { id: 'g', fans: 99_999 } }] }
    await runTurn(s, '等晨露的數字', { commands: [{ type: 'wait', params: { minutes: 600 } }] })
    expect(acc(s, 'g').fans).toBeLessThan(1000)
    // 正文裡多了一個帳號、被停用
    await told({ platform: '晨露', name: '小夏的備用' })
    expect(st(s).accounts.map((a: any) => a.name)).toEqual(['小夏還沒睡', '小夏的備用'])
    await told({ id: 'g', stopped: true, now: '帳號被檢舉停用' })
    expect(q(s, 'platform.standing', 'g').state).toBe('停用中')
  })
})

describe('看看效果、留言（便宜的呼叫）', () => {
  it('看看效果：尺度、契合、標籤（去掉井號）；沒寫文案才有代寫的；填回發文頁，照它發出去', async () => {
    const { s, fake } = stage({ accounts: [GRAM], crowd: () => read(3, { draft: '光自己找上門' }) })
    const r = await runCrowd(s, 'platform.preview', { account: 'g', photo: 'p1' })
    expect(r.items).toMatchObject([{ level: 3, fit: 2, text: '光自己找上門' }])
    expect(user(fake, 'crowd')).toContain('窗邊側坐')
    expect(user(fake, 'crowd')).toContain(`${s.state.protagonist.age} 歲`)
    const v = page(s, 'gram', { page: 'post' })
    const form = block(v, 'form')
    const field = (key: string) => form.fields.find((f: any) => f.key === key)
    expect(field('text').value).toBe('光自己找上門')
    expect(field('photo').value).toBe('p1')
    expect(field('tags').value).toContain('日常')
    expect(field('tags').value).not.toContain('#')
    expect(block(v, 'gauge')).toMatchObject({ steps: 5, at: 3, lines: [{ at: 2, tone: 'warn' }, { at: 4, tone: 'danger' }] })
    expect(block(v, 'gauge').text).toContain('警告')
    expect(form.preview).toMatchObject({ crowd: 'platform.preview' })
    expect(now(s, form.submit.command, { ...form.submit.params, text: field('text').value, photo: 'p1', tags: field('tags').value })).toEqual({ ok: true })
    expect(posts(s)[0]).toMatchObject({ level: 3, fit: 2, tags: ['日常', '滬漂'] })
    // 寫了文案時，AI 多回的 draft 不採用
    const own = await runCrowd(s, 'platform.preview', { account: 'g', text: '我自己寫的' })
    expect(own.items[0]).not.toHaveProperty('text')
    expect(user(fake, 'crowd')).not.toContain('draft')
  })

  it('看看效果失敗：用照片的尺度，不當作看過（最多記警告）；尺度 1 與 4 送的欄位相同', async () => {
    const { s, fake } = stage({ accounts: [GRAM], crowd: '我沒辦法幫這張照片評分。' })
    const r = await runCrowd(s, 'platform.preview', { account: 'g', text: '今天的光很好', photo: 'p4' })
    expect(r).toMatchObject({ source: 'fallback', items: [{ level: 4, fit: 1 }] })
    expect(r.reason).toContain('我沒辦法')
    expect(user(fake, 'crowd')).toContain('只穿內衣的自拍')
    publish(s, { photo: 'p4' })
    expect(q(s, 'platform.standing', 'g')).toMatchObject({ state: '正常', warns: 1 })
    const bold = user(fake, 'crowd').replace('只穿內衣的自拍', '窗邊側坐').replace('尺度 4', '尺度 1')
    const plain = stage({ accounts: [GRAM], crowd: read(1) })
    await runCrowd(plain.s, 'platform.preview', { account: 'g', text: '今天的光很好', photo: 'p1' })
    expect(user(plain.fake, 'crowd')).toBe(bold)
  })

  it('最高那一檔沒有留言可看（AI-12）：不向 AI 要，畫面拿得到標記；第四檔照舊；以前寫過的照樣顯示', async () => {
    const { s, fake } = stage({ accounts: [{ ...GRAM, fans: 20_000 }], crowd: () => '{"who":"路過的","text":"好看"}' })
    publish(s)
    const post = () => posts(s)[0]
    const detail = () => block(page(s, 'gram', { page: 'mine', id: post().id }), 'post')
    post().now.likes = 100
    post().level = 5
    expect(detail()).toMatchObject({ noComments: true, comments: [] })
    expect(detail().more).toBeUndefined()
    expect(await runCrowd(s, 'platform.comments', { post: post().id })).toMatchObject({ source: 'none', items: [] })
    expect(fake.calls.filter((c) => c.task === 'crowd')).toHaveLength(0)
    post().level = 4
    expect(detail().more).toBeDefined()
    expect(detail()).not.toHaveProperty('noComments')
    post().level = 5
    post().comments = [{ id: 'old', who: '老粉', text: '舊留言', at: 0 }]
    expect(detail()).not.toHaveProperty('noComments')
    expect(detail().comments).toMatchObject([{ text: '舊留言' }])
  })

  it('留言：讚不到 5 不要；則數照讚數；寫過之後讚變成三倍才再寫；失敗什麼都不存', async () => {
    let reply = ''
    const { s, fake, wait } = stage({ accounts: [{ ...GRAM, fans: 20_000 }], crowd: () => reply })
    publish(s)
    const post = posts(s)[0]
    const set = (likes: number) => (posts(s)[0].now.likes = likes)
    const calls = () => fake.calls.filter((c) => c.task === 'crowd').length
    set(4)
    expect(await runCrowd(s, 'platform.comments', { post: post.id })).toMatchObject({ source: 'none', items: [] })
    expect(calls()).toBe(0)
    set(16)
    reply = '抱歉，我不能寫。'
    expect(await runCrowd(s, 'platform.comments', { post: post.id })).toMatchObject({ source: 'none', items: [], reason: '抱歉，我不能寫。' })
    expect(posts(s)[0]).toMatchObject({ comments: [], wrote: 0 })
    const pc = s.state.protagonist.name
    reply = [['路過看風景', '這光'], ['小夏還沒睡', '謝謝大家'], [pc, '嗨'], ['周以寧', '下班了？'], ...'甲乙丙丁戊'.split('').map((x) => [x, '好看'])].map(([who, text]) => JSON.stringify({ who, text })).join('\n')
    s.state.npcs.n1 = any({ id: 'n1', name: '周以寧', description: '', facts: [], lastSeenTurn: 1 })
    const detail = () => block(page(s, 'gram', { page: 'mine', id: post.id }), 'post')
    expect(detail().more).toEqual({ crowd: 'platform.comments', params: { post: post.id } })
    const r = await runCrowd(s, 'platform.comments', { post: post.id })
    // 16 個讚：4 則；主角、她的帳號、認識的人不要
    expect(user(fake, 'crowd')).toMatch(/who 是網友隨手取的暱稱，不可以寫這些名字：[^\n]*周以寧[^\n]*（主角認識的人，沒有來留言）。$/)
    expect(user(fake, 'crowd')).not.toContain('認識的人：周以寧')
    expect(r.items.map((x: any) => x.who)).toEqual(['路過看風景', '甲', '乙', '丙'])
    expect(crowdCard(s, 'platform.comments', r.items[0], { post: post.id })).toMatchObject({ who: '路過看風景', text: '這光' })
    expect(posts(s)[0].comments).toHaveLength(4)
    expect(detail()).not.toHaveProperty('more')
    set(47)
    expect(await runCrowd(s, 'platform.comments', { post: post.id })).toMatchObject({ items: [] })
    set(48)
    await runCrowd(s, 'platform.comments', { post: post.id })
    expect(posts(s)[0].comments.length).toBeGreaterThan(4)
    const mine = detail().reply
    expect(now(s, mine.command, { ...mine.params, [mine.ask?.param ?? 'text']: '謝謝' })).toEqual({ ok: true })
    expect(detail().comments.at(-1)).toMatchObject({ me: true, text: '謝謝' })
    await wait(60)
  })
})

describe('App 與應用商店', () => {
  it('桌面：裝好的平台各一個圖示；沒有的功能沒有那一頁；沒有帳號時是開帳號的表單', () => {
    const { s } = stage()
    expect(icon(s, 'gram')).toMatchObject({ title: '晨露' })
    for (const id of ['free', 'dark', 'chatty']) expect(icon(s, id), id).toBeUndefined()
    const nav = (key: string) => page(s, key).nav.map((n: any) => n.page)
    // 首頁、私訊、開播由別的模組給；沒有人給就不列
    expect(nav('gram')).toEqual(['post', 'me'])
    expect(block(page(s, 'gram', { page: 'post' }), 'form').submit).toMatchObject({ command: 'open_account', run: 'app' })
    expect(appView(s, 'platform.app', { key: 'free' })).toBeNull()
  })

  it('別的模組貢獻的頁接得上：底列、第一頁、角標；不認得的頁回第一頁', () => {
    const seen: any[] = []
    const { s } = stage({ accounts: [GRAM], pages: (a) => (seen.push(a), a.page === 'home' ? { title: '首頁', blocks: [{ kind: 'text', text: '動態' }] } : a.page === 'dm' ? { blocks: [], badge: 2 } : a.page === 'live' ? { blocks: [{ kind: 'text', text: '開播' }] } : null) })
    const v = page(s, 'gram')
    expect(v.at).toEqual({ key: 'gram', page: 'home' })
    expect(v.nav.map((n: any) => n.page)).toEqual(['home', 'dm', 'post', 'live', 'me'])
    expect(v.nav.find((n: any) => n.page === 'dm').badge).toBe(2)
    expect(v.nav.find((n: any) => n.page === 'post').main).toBe(true)
    expect(page(s, 'gram', { page: 'nope' }).at.page).toBe('home')
    // 平台沒有的功能，就算有人給也不列
    expect(page(s, 'tube').nav.map((n: any) => n.page)).toEqual(['home', 'post', 'live', 'me'])
    expect(seen).toContainEqual(expect.objectContaining({ platform: 'gram', page: 'home' }))
  })

  it('發出去之後：數字從零跳、過兩個小時再看；警告、停用、爆了有通知與角標，一天後沒了', async () => {
    const { s, wait } = stage({ accounts: [GRAM], crowd: () => read(4) })
    publish(s)
    const v = page(s, 'gram', { page: 'posted' })
    expect(block(v, 'numbers').items[0]).toMatchObject({ from: 0, value: posts(s)[0].now.views })
    expect(v.bar.find((b: any) => b.command === 'wait')).toMatchObject({ params: { minutes: 120 } })
    expect(phone(s).notices).toEqual([])
    await runCrowd(s, 'platform.preview', { account: 'g', text: '今天的光很好', photo: 'p4' })
    publish(s, { photo: 'p4' })
    expect(phone(s).notices).toMatchObject([{ app: 'platform.app:gram' }])
    expect(icon(s, 'gram').badge).toBe(1)
    expect(block(page(s, 'gram', { page: 'me' }), 'gauge').text).toContain('停用')
    await wait(DAY)
    expect(phone(s).notices).toEqual([])
    expect(icon(s, 'gram').badge ?? 0).toBe(0)
  })

  it('應用商店：下載後多一個圖示；要邀請碼的沒聽過不列、聽過灰掉、拿到才能下載；清單外的平台', async () => {
    const { s, next, fake } = stage()
    const rows = () => any(appView(s, 'platform.store')).blocks[0].rows as any[]
    const row = (title: string) => rows().find((r) => r.title === title)
    expect(rows().map((r) => r.title)).toEqual(['晨露', '長片站', '自由站'])
    expect(row('晨露').button).toMatchObject({ run: 'go' })
    expect(now(s, row('自由站').button.command, row('自由站').button.params)).toEqual({ ok: true })
    expect(icon(s, 'free')).toBeTruthy()
    const told = async (params: object, input: string) => {
      next.extraction = { commands: [{ type: 'know_platform', params }] }
      return runTurn(s, input)
    }
    await told({ name: '暗房', description: '聽說要有人帶' }, '聊到暗房')
    expect(user(fake, 'extraction')).toContain('know_platform')
    expect(row('暗房').button).toMatchObject({ disabled: expect.stringContaining('邀請碼') })
    const got = await told({ name: '暗房', invited: true }, '拿到暗房的邀請碼')
    expect(row('暗房').button).not.toHaveProperty('disabled')
    undoChange(s, change(got, '暗房')!.eventId)
    expect(row('暗房').button).toHaveProperty('disabled')
    await told({ name: '暗房', invited: true }, '又拿到暗房的邀請碼')
    expect(now(s, 'install_app', { platform: 'dark' })).toEqual({ ok: true })
    expect(icon(s, 'dark')).toBeTruthy()
    // 已經有的平台又送一次：略過，不算拒絕、沒有新的事件
    const n = evs(s, 'platform_known').length
    const again = await told({ name: '自由站', description: '老樣子' }, '聊到自由站')
    expect(evs(s, 'platform_known')).toHaveLength(n)
    expect(again.changes).toEqual([])
    await told({ name: '回聲', description: '只聽聲音的平台' }, '有人提到回聲')
    const other = q(s, 'platform.find', '回聲')
    expect(other).toMatchObject({ name: '回聲', post: true, live: true, group: true, get: 'store' })
    expect(other).not.toHaveProperty('warn')
    expect(row('回聲').text).toBe('只聽聲音的平台')
    // 存讀檔、重生成、倒回：裝好的都在
    await regenerateTurn(s)
    const loaded = saveAndLoad(s)
    for (const x of [s, loaded]) for (const id of ['free', 'dark']) expect(icon(x, id), id).toBeTruthy()
    rewindTurn(s)
    expect(icon(s, 'free')).toBeTruthy()
  })
})

describe('住在訊息 App 裡的平台', () => {
  const message = (s: Session, at: object = {}) => any(appView(s, 'phone.messages', at))
  const circle = (a: any) => (a.platform === 'chatty' && a.page === 'circle' ? { title: '泡泡圈', blocks: [{ kind: 'text', text: '還沒有動態' }], bar: [] } : null)

  it('沒有圖示、不在商店；沒有人給頁面時訊息 App 和沒有這個模組時一字不差', async () => {
    const contacts = (x: Session) => { any(x.state.modules.phone).contacts = Object.keys(x.world.characters).slice(0, 2); return x }
    const plain = contacts(stage({ modules: [phoneModule as GameModule], without: true }).s)
    const s = contacts(stage({ modules: [phoneModule as GameModule] }).s)
    expect(message(s).blocks[0].rows).toHaveLength(2)
    expect(message(s)).toEqual(message(plain))
    expect(any(appView(s, 'platform.store')).blocks[0].rows.map((r: any) => r.title)).not.toContain('綠泡泡')
    expect(icon(s, 'chatty')).toBeUndefined()
  })

  it('有人給「圈」這一頁：底列兩項、那一頁由平台組；不認得的頁回首頁；對話照舊', () => {
    const { s } = stage({ modules: [phoneModule as GameModule], pages: circle })
    const home = message(s)
    expect(home.nav.map((n: any) => n.label)).toEqual(['訊息', '泡泡圈'])
    const v = message(s, { page: 'circle' })
    expect(v).toMatchObject({ at: { page: 'circle' }, title: '泡泡圈', blocks: [{ kind: 'text', text: '還沒有動態' }] })
    expect(v.nav).toEqual(home.nav)
    expect(message(s, { page: 'nope' }).blocks).toEqual(home.blocks)
    // 不是住在訊息裡的平台的頁不會跑進來
    expect(message(s, { page: 'post' }).blocks).toEqual(home.blocks)
  })

  it('別的模組加的列：有未讀的在前、有時間的由新到舊、其他在後；頁名撞到 chat 時以對話為準', () => {
    const extra: GameModule = any({
      id: 'x.rows', name: 'x', tier: 'common',
      contributes: { messagePages: (_: unknown, at: any) => (at.page === 'chat' ? { view: { at: {}, title: '搶走', blocks: [] } } : at.page ? null : { rows: [{ row: { id: 'r1', title: '舊的' }, at: 10 }, { row: { id: 'r2', title: '沒時間的' } }, { row: { id: 'r3', title: '新的' }, at: 500 }, { row: { id: 'r4', title: '未讀的', badge: 1 }, at: 5 }] }) },
    })
    const { s } = stage({ modules: [phoneModule as GameModule, extra] })
    const titles = block(message(s), 'rows').rows.map((r: any) => r.title)
    expect(titles.filter((t: string) => ['舊的', '沒時間的', '新的', '未讀的'].includes(t))).toEqual(['未讀的', '新的', '舊的', '沒時間的'])
    expect(message(s, { page: 'chat', id: 'nobody' }).title).not.toBe('搶走')
  })

  it('資料檢查：最多一個；不能同時有自己的 App 的功能；圈只能寫在它身上', () => {
    const problems = (platforms: object[]) => {
      const { s } = stage({ platforms })
      return s.kernel.dataProblems(s.world).filter((p) => p.module === 'platform')
    }
    expect(problems(PLATFORMS)).toEqual([])
    expect(problems([...PLATFORMS, { id: 'c2', name: '另一個', description: 'x', in: 'messages' }]).length).toBeGreaterThan(0)
    for (const more of [{ get: 'store' }, { post: true }, { live: true }, { warn: 3 }]) expect(problems([{ id: 'c', name: '泡', description: 'x', in: 'messages', ...more }]).length, JSON.stringify(more)).toBeGreaterThan(0)
    expect(problems([{ id: 'a', name: '甲', description: 'x', circle: { name: '圈' } }]).length).toBeGreaterThan(0)
  })
})

describe('提示詞', () => {
  const prompts = (fake: { calls: any[] }) => fake.calls.filter((c) => c.task !== 'crowd').map((c) => `${c.task}\n${c.system}\n${c.user}`)
  const talk = ['買菜', '用綠泡泡付了 16 元', '回家睡覺']
  const run = async (modules: GameModule[], accounts: object[]) => {
    const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: '她用綠泡泡付了錢，傳了訊息。', extraction: '{}' }, modules, {
      world: (w: World) => any({ ...w, modules: { ...w.modules, platform: DATA }, start: { ...w.start, modules: { platform: { accounts } } } }),
    })
    for (const t of talk) await runTurn(s, t)
    return prompts(fake)
  }

  it('沒有帳號、沒提到平台：三種提示詞和沒載入時一字不差；提到住在訊息裡的平台不算', async () => {
    expect(await run([platformModule as GameModule], [])).toEqual(await run([], []))
  })

  it('第一次出現的平台認不出名字：提到邀請碼、平台這類字時，萃取照樣收到記法（字由世界資料覆蓋）', async () => {
    const sent = async (narration: string, data?: object) => {
      const { s, next, fake } = stage(data ? { data } : {})
      next.narration = narration
      await runTurn(s, '聊天')
      return user(fake, 'extraction').includes('know_platform')
    }
    expect(await sent('朋友塞給她一組邀請碼。')).toBe(true)
    expect(await sent('聽說有個新平台。')).toBe(true)
    // AI-14：聽說就要送，不用等主角安裝
    const { s, next, fake } = stage()
    next.narration = '朋友說她在用一個新的交友平台。'
    await runTurn(s, '聊天')
    expect(user(fake, 'extraction')).toContain('正文第一次說到清單上沒有的平台、App 或直播間時，一定要送 know_platform（name、description 一句話；主角拿到邀請碼、安裝連結時 invited 寫 true）：不用等主角安裝或註冊，邀請碼寫在杯墊、紙條上也一樣要送。已經寫進「主角的帳號」或已經送過的平台不用再送。')
    expect(await sent('她喝了一杯水。')).toBe(false)
    expect(await sent('朋友塞給她一組邀請碼。', { newWords: ['暗號'] })).toBe(false)
    expect(await sent('朋友告訴她一個暗號。', { newWords: ['暗號'] })).toBe(true)
  })

  it('有帳號但沒提到：一樣不送；提到平台、帳號名，或剛發過文時才送', async () => {
    expect(await run([platformModule as GameModule], [{ ...GRAM, fans: 8020 }])).toEqual(await run([], []))
    const { s, fake, wait } = stage({ accounts: [{ ...GRAM, fans: 8020, link: 't' }, { ...TUBE, fans: 24_000 }] })
    await runTurn(s, '看露露')
    for (const task of ['intent', 'narration', 'extraction']) {
      const text = user(fake, task)
      for (const t of ['小夏還沒睡', '8,020', '船員 18 人', '簡介放了長片站帳號的連結']) expect(text, `${task} ${t}`).toContain(t)
    }
    await runTurn(s, '發呆')
    expect(user(fake, 'narration')).not.toContain('小夏還沒睡')
    publish(s, { text: '今天的光很好' })
    await runTurn(s, '發呆')
    expect(user(fake, 'narration')).toContain('今天的光很好')
    await runTurn(s, '發呆')
    // 「剛發的」只有一次；帳號那一段一天內都送
    expect(user(fake, 'narration')).toContain('小夏還沒睡')
    await wait(DAY)
    await runTurn(s, '發呆')
    expect(user(fake, 'narration')).not.toContain('小夏還沒睡')
  })
})

describe('版本與存檔', () => {
  it('App 裡發的：重生成、切換版本、倒回、存讀檔後都在，數字照那個時間；重播一致', async () => {
    const { s, wait } = stage({ accounts: [{ ...GRAM, fans: 5000 }] })
    await runTurn(s, '出門')
    const p = structuredClone(publish(s))
    await wait(600)
    const grown = structuredClone(posts(s)[0].now)
    await regenerateTurn(s)
    expect(posts(s)[0].now).toEqual(grown)
    switchVersion(s, turnVersions(s)[0]!.versionId)
    expect(posts(s)[0].now).toEqual(grown)
    expect(coreOf(saveAndLoad(s).state)).toEqual(coreOf(s.state))
    eachBranchReplays(s)
    rewindTurn(s)
    expect(posts(s)).toHaveLength(1)
    expect(posts(s)[0]).toMatchObject({ id: p.id, goal: p.goal, now: p.now })
  })

  it('每個帳號留 30 則；其他模組都沒載入時照跑', async () => {
    const { s, wait } = stage({ accounts: [GRAM], bare: true, crowd: read(1) })
    for (let i = 0; i < 32; i++) publish(s, { text: `第 ${i} 則` })
    expect(posts(s)).toHaveLength(30)
    expect(posts(s)[0].text).toBe('第 2 則')
    await wait(DAY)
    for (const at of [{ page: 'post' }, { page: 'me' }, { page: 'mine', id: posts(s)[0].id }]) expect(page(s, 'gram', at).blocks.length).toBeGreaterThan(0)
  })
})

describe('再記一次正文（ADR 0060）', () => {
  const told = { commands: [{ type: 'record_account', params: { platform: '晨露', name: '備用號', fans: 500, now: '剛開' } }] }

  /** 正文記出一個帳號，玩家改或刪，再記一次（新的記錄排在玩家改的之後） */
  async function redo(how: typeof reextractTurn, act: 'edit' | 'delete', again: boolean) {
    const { s, next } = stage()
    next.extraction = structuredClone(told)
    await runTurn(s, '看晨露')
    const id = st(s).accounts[0].id
    const r = act === 'edit' ? now(s, 'edit_account', { account: id, name: '我改的', fans: 900 }) : now(s, 'delete_account', { account: id })
    expect(r).toEqual({ ok: true })
    next.extraction = again ? structuredClone(told) : {}
    await how(s)
    eachBranchReplays(s)
    return st(s).accounts as any[]
  }

  for (const [name, how] of [['再記一次', reextractTurn], ['重生成', regenerateTurn]] as const)
    it(`${name}：玩家改過、刪掉的帳號，只有玩家那一份`, async () => {
      expect(await redo(how, 'edit', true)).toMatchObject([{ name: '我改的', fans: 900 }])
      expect(await redo(how, 'edit', false)).toMatchObject([{ name: '我改的', fans: 900 }])
      expect(await redo(how, 'delete', true)).toEqual([])
      expect(await redo(how, 'delete', false)).toEqual([])
    })

  it('畫面上開的帳號與發的貼文：改過、刪掉之後再記一次，照玩家的', async () => {
    const { s, next } = stage({ accounts: [GRAM] })
    await runTurn(s, '出門')
    const a = publish(s, { text: '第一則' }).id
    const b = publish(s, { text: '第二則' }).id
    await runTurn(s, '看晨露')
    now(s, 'edit_post', { post: a, text: '改過了' })
    now(s, 'delete_post', { post: b })
    next.extraction = { commands: [{ type: 'record_account', params: { id: 'g', now: '有人找她' } }] }
    await reextractTurn(s)
    expect(posts(s).map((p) => p.text)).toEqual(['改過了'])
    expect(acc(s, 'g').now).toBe('有人找她')
    eachBranchReplays(s)
  })
})

describe('審查 2026-12-23（M9a-director）', () => {
  const told = { commands: [{ type: 'record_account', params: { platform: '晨露', name: '備用號', fans: 500 } }] }

  for (const [name, how] of [['重生成', regenerateTurn], ['再記一次', reextractTurn]] as const)
    it(`${name}：正文記出的帳號上，畫面上發的貼文還掛在同一個帳號，粉絲與讚沒有少`, async () => {
      const { s, next } = stage()
      next.extraction = structuredClone(told)
      await runTurn(s, '看晨露')
      const id = st(s).accounts[0].id
      publish(s, { account: id })
      const before = structuredClone(st(s).accounts)
      next.extraction = structuredClone(told)
      expect((await how(s)).warnings).toEqual([])
      expect(st(s).accounts).toEqual(before)
      expect(posts(s).map((p) => p.account)).toEqual([id])
      eachBranchReplays(s)
    })

  it('清單外的平台：再記一次是同一個 id', async () => {
    const { s, next } = stage()
    const heard = { commands: [{ type: 'know_platform', params: { name: '回聲' } }] }
    next.extraction = structuredClone(heard)
    await runTurn(s, '聽說回聲')
    const id = q(s, 'platform.find', '回聲').id
    next.extraction = structuredClone(heard)
    await reextractTurn(s)
    expect(q(s, 'platform.find', '回聲').id).toBe(id)
  })

  it('刪掉一則貼文後重新判定：不會刪到另一則同樣內文的', async () => {
    const { s, next, wait } = stage({ accounts: [GRAM] })
    const first = publish(s, { text: '早安' }).id
    await wait(60)
    next.intent = [{ type: 'post_said', params: { platform: '晨露', text: '早安', level: 1 } }]
    await runTurn(s, '在晨露發「早安」')
    now(s, 'delete_post', { post: posts(s).at(-1).id })
    next.intent = [{ type: 'post_said', params: { platform: '晨露', text: '早安', level: 1 } }]
    await rejudgeTurn(s)
    expect(posts(s).map((p) => p.id)).toContain(first)
    expect(posts(s)).toHaveLength(2)
    eachBranchReplays(s)
  })

  it('永久停用的帳號，正文寫恢復不收；換約而新約沒有帳號條款，照合約結束處理', async () => {
    const { s, next, ui } = stage()
    await ui('x_sign', { id: 'c1' })
    await ui('x_end', { id: 'c1' })
    const id = st(s).accounts[0].id
    next.extraction = { commands: [{ type: 'record_account', params: { id, stopped: false } }] }
    await runTurn(s, '看晨露')
    expect(q(s, 'platform.standing', id).state).toBe('已封')
    expect(now(s, 'edit_account', { account: id, stopped: false })).toEqual({ ok: true })
    expect(q(s, 'platform.standing', id).state).toBe('正常')

    const other = stage()
    await other.ui('x_sign', { id: 'c1' })
    await other.ui('x_end', { id: 'c1', reason: 'replaced' })
    // 替身的 x_sign 不帶 replaces：直接發事件
    other.s.kernel.emit(other.s, 'contract_signed', { contract: { id: 'c2', party: 'org_studio', partyName: '測試工作室', kind: 'employment', title: '約', clauses: [] }, replaces: ['c1'] })
    await runTurn(other.s, '走走')
    expect(q(other.s, 'platform.standing', st(other.s).accounts[0].id).state).toBe('已封')
  })

  it('畫面上開帳號、發文：本輪變化不標「你改的」；改帳號照樣標', async () => {
    const { s } = stage()
    await runTurn(s, '出門')
    expect(now(s, 'open_account', { platform: '晨露', name: '新的' })).toEqual({ ok: true })
    const id = st(s).accounts[0].id
    publish(s, { account: id })
    for (const l of turnChanges(s)) expect(l, l.text).not.toHaveProperty('manual')
    expect(turnChanges(s).some((l) => l.text.startsWith('開了帳號'))).toBe(true)
    now(s, 'edit_account', { account: id, name: '改名' })
    expect(turnChanges(s).find((l) => l.text.startsWith('改了帳號'))).toMatchObject({ manual: true })
  })
})
