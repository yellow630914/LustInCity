// M10 邊界：數值與性質（M9b、M9c、M10 合併後的引擎；設計書 10、13、15、17 章）。只用魔都迷途的世界包與假 AI。
//
// | 數值或條件 | 範圍 | 出處 | 測的點 |
// |---|---|---|---|
// | 帳戶餘額 | 0–MAX_SAFE | INV-46 | 0、MAX−100（薪水、固定收入到帳，BD-02） |
// | 每月幾號 | 1–31、−1；小月用月底 | ADR 0059、INV-117 | 28、29、30、31、−1 遇 2 月與 4 月 |
// | 等待多久 | 不設上限；一次等＝分次等 | INV-51、118 | 2–100 天隨機、十年、十年＋1 天 |
// | 粉絲 | 0 以上的安全整數 | 10 §3 | 0、1、99、100、1e9、MAX；資料寫 −5／文字（BD-05） |
// | 一段直播的流水、觀眾 | 每小時 10–500、至少 3 人 | 10 §5 | 粉絲 0 與 MAX |
// | 尺度、投入 | 1–5、0–2 | 10 §5.3 | 0、1、5、6、1e9、文字、NaN |
// | 快速播幾段 | 1–8 | M9-livestream §4 | 0、1、8、9（BD-01）、文字 |
// | 技能加成 | 每張 2 項、每項 1–3、合計 0–0.3 | 13 §2、INV-102 | 0、1、3、4、99、十張疊 |
// | 風聲天數 | 1–90，省略 14 | 13 §1 | 0、1、90、91、−5、1e300、文字 |
// | 臨檢 | 罰款不讓錢變負；留置 10–15 天 | 13 §1、INV-103 | 錢 0、12 個種子、三種結果、份量全 0 |
// | 租約 | 到期前 10 天可續 | 06 §6、15 章 | 1、10、11 天；連續續 5 次；最後一個住處 |
// | 親密場景的三條數值 | 0–100 | 17 章、INV-113 | 隨機 24 輪、等級寫 ±1e9／文字 |
// | 價錢 | 1–1e9 的整數 | 17 章、INV-115 | 0、−5、1、1e9、1e9＋1、1.5 |
// | 參與者 | 成年、年齡是數字 | 16 §1、INV-107 | 17、'30'、NaN、沒寫、混在多人裡、重複 200 次 |
// | 照常過幾天 | 1–14 | INV-123 | 0、1、14、15、1.5、NaN、文字；六個開局 |
//
// BD-NN 是 dev/bugs/2026-12-23-M10-BD-NN.md 的回歸測試。

import { describe, expect, it } from 'vitest'
import { runInstant } from '../src/pipeline/changes'
import { runAction } from '../src/pipeline/actions'
import { ROUTINE_DAYS_MAX, routineClashes, runRoutine } from '../src/pipeline/routine'
import type { Session } from '../src/pipeline/session'
import { accountsOf, any, broken, choosing, cmd, DAY, dice, DOUYIN, evs, full, hire, HOME, MAX, people, q, SCENARIOS, send, STUDIO } from './m10-boundary-stage'
import { coreOf, eachBranchReplays, saveAndLoad } from './helpers'

const eco = (s: Session) => any(s.state.modules.economy)
const acc = (s: Session, i = 0) => any(s.state.modules.platform).accounts[i]
const total = (s: Session) => Object.values(accountsOf(s)).reduce((a, b) => a + b, 0)

// ---- 錢與日期 ----

/** 兩種過法要相同的部分；生活費記幾筆可以不同（連著的日子併成一筆），比合計 */
const books = (s: Session) => {
  const e = eco(s)
  const living = e.ledger.filter((t: any) => t.what === '生活費')
  return {
    time: s.state.time,
    accounts: accountsOf(s),
    living: living.reduce((n: number, t: any) => n + t.amount, 0),
    ledger: e.ledger.filter((t: any) => t.what !== '生活費').map((t: any) => [Math.floor(t.at / DAY), t.amount, t.what, t.parts]),
    bills: e.bills.map((b: any) => [b.name, b.amount, b.due]),
    incomes: e.incomes,
    wages: e.wages,
    reports: e.reports.map((r: any) => ({ ...r, id: '' })),
    homes: q(s, 'housing.homes'),
    expenses: e.expenses.map((x: any) => x.name),
  }
}

describe('錢與日期', () => {
  it('性質：隨機的收入、薪水、帳單、租約、存款，一次跳過 2–100 天＝分好幾次過（含跨過 2 月）', async () => {
    for (let round = 0; round < 25; round++) {
      const make = () => {
        const d = dice(round)
        const x = full({
          bank: d.pick([0, 1000, 3000, 20000]),
          time: d.int(0, 150) * DAY + d.pick([0, 1, 539, 1439]),
          patch: (w) => {
            for (const y of w.start.modules.economy.expenses) y.dueDay = d.pick([28, 29, 30, 31, -1, 1, 15])
            if (d.chance(0.4)) w.start.modules.contract.contracts[0].termDays = d.int(1, 80)
          },
        })
        for (let i = d.int(0, 3); i > 0; i--) runInstant(x.s, cmd('note_income', { name: `房客${i}`, amount: d.int(1, 900), every: d.pick(['week', 'month']), dueDay: d.pick([28, 29, 30, 31, -1, 1]) }))
        if (d.chance(0.6)) send(x.s, 'add_income', { name: '收費群', price: d.int(1, 50), count: d.int(1, 60), every: d.pick(['week', 'month']), dueDay: d.pick([29, 30, 31, -1]) })
        if (d.chance(0.6)) send(x.s, 'accrue_wage', { ref: 'x', amount: d.int(1, 5000), name: '工資' })
        return { x, days: d.int(2, 100), d }
      }
      const [once, split] = [make(), make()]
      await once.x.ui('wait', { minutes: once.days * DAY })
      for (let left = split.days * DAY; left > 0; ) {
        const m = Math.min(left, split.d.pick([DAY, 3 * DAY, 17 * DAY, 1000, 100]))
        await split.x.ui('wait', { minutes: m })
        left -= m
      }
      expect(books(once.x.s), `種子 ${round}`).toEqual(books(split.x.s))
      expect([...broken(once.x.s, once.x.opening), ...broken(split.x.s, split.x.opening)], `種子 ${round}`).toEqual([])
    }
  })

  it('每月 28、29、30、31 號與月底：小月用那個月的最後一天，每個月剛好一次（2025-12 到 2026-04）', async () => {
    // 第 1 天是 2025-09-01；12/1 是第 92 天。月底依序 12/31、1/31、2/28、3/31、4/30
    const first = [92, 123, 154, 182, 213]
    const last = [31, 31, 28, 31, 30]
    for (const dueDay of [28, 29, 30, 31, -1]) {
      const x = full({ bank: 1_000_000, time: 91 * DAY, patch: (w) => { w.start.modules.economy.expenses = [{ id: 'fee', name: '會費', amount: 7, every: 'month', dueDay, account: 'bank' }] } })
      runInstant(x.s, cmd('note_income', { name: '房客', amount: 5, every: 'month', dueDay }))
      // 整筆的固定收入 60 天沒往來就停：每個月碰一下
      for (let i = 0; i < 5; i++) {
        send(x.s, 'set_income', { income: '房客' }, 'extraction')
        await x.ui('wait', { minutes: (first[i]! + last[i]! - 1) * DAY - x.s.state.time })
      }
      const want = first.map((f, i) => f + (dueDay === -1 ? last[i]! : Math.min(dueDay, last[i]!)) - 1)
      const days = (what: string) => eco(x.s).ledger.filter((t: any) => t.what === what).map((t: any) => Math.floor(t.at / DAY) + 1)
      expect(days('會費'), `支出 ${dueDay} 號`).toEqual(want)
      expect(days('房客'), `收入 ${dueDay} 號`).toEqual(want)
    }
  })

  it('一次等十年、十年又一天、五千天：不丟錯、帳對得起來', async () => {
    for (const days of [3660, 3661, 5000]) {
      const x = full({ bank: 100_000 })
      runInstant(x.s, cmd('note_income', { name: '房客', amount: 900, every: 'week' }))
      await x.ui('wait', { minutes: days * DAY })
      expect(broken(x.s, x.opening)).toEqual([])
      expect(x.s.state.time).toBe(540 + days * DAY)
    }
  })

  it('存款 0 過一百天：錢不會變負，欠的都記成逾期帳單', async () => {
    const x = full({ bank: 0 })
    await x.ui('wait', { minutes: 100 * DAY })
    expect(total(x.s)).toBe(0)
    expect(eco(x.s).bills.map((b: any) => b.name).sort()).toEqual(['房租', '房租', '房租', '水電網路通訊', '水電網路通訊', '水電網路通訊'].sort())
    expect(broken(x.s, x.opening)).toEqual([])
  })

  it('固定收入的人數與單價：0、負的、小數、乘起來溢位都拒絕，不留下東西', () => {
    const x = full({ bank: 0 })
    for (const p of [{ price: 0, count: 5 }, { price: 5, count: 0 }, { price: 5, count: -3 }, { price: 5, count: 2.5 }, { price: MAX, count: 2 }, { price: 1e9, count: 1e9 }, { price: 1e300, count: 1 }])
      expect(send(x.s, 'add_income', { name: '收費群', every: 'week', ...p }).rejected, JSON.stringify(p)).toHaveLength(1)
    expect(eco(x.s).incomes ?? []).toEqual([])
    expect(send(x.s, 'add_income', { name: '收費群', every: 'week', price: MAX, count: 1 }).rejected).toEqual([])
  })

  it('BD-02：存款快到能記錄的上限時，固定收入到帳後餘額和明細仍然對得起來', async () => {
    const x = full({ bank: MAX - 100 })
    runInstant(x.s, cmd('note_income', { name: '房客', amount: 1000, every: 'week' }))
    await x.ui('wait', { minutes: 8 * DAY })
    expect(broken(x.s, x.opening)).toEqual([])
  })
  it('BD-02：發薪也一樣', async () => {
    const x = full({ bank: MAX - 100 })
    send(x.s, 'accrue_wage', { ref: 'x', amount: 5000, name: '工資' })
    await x.ui('wait', { minutes: 28 * DAY })
    expect(broken(x.s, x.opening)).toEqual([])
  })
  it('BD-04：類別剛好是程式的內建名稱時，月報的數字仍然是數字', async () => {
    const x = full({ bank: 1000 })
    await x.say([], [cmd('earn', { amount: 100, what: '零工', category: 'constructor' })])
    await x.ui('wait', { minutes: 35 * DAY })
    expect(broken(x.s, x.opening)).toEqual([])
  })
})

// ---- 直播與平台 ----

describe('直播與平台', () => {
  it('粉絲從 0 到最大：每段的觀眾、打賞、漲粉都是 0 以上的整數，一段的流水在 2–375 裡，實拿不超過流水', async () => {
    for (const fans of [0, 1, 99, 100, 5000, 1e9, 1e15, MAX]) {
      const x = full({ bank: 0, accounts: [{ ...DOUYIN, fans }] })
      await x.say([cmd('go_live', { with: 'phone' })])
      for (let i = 0; i < 3; i++) await x.say([cmd('stream_act', { level: 1, effort: 2 })])
      const { segments } = any(x.s.state.modules.livestream).live
      expect(segments).toHaveLength(4)
      for (const g of segments) {
        expect([g.revenue, g.pay, g.fans, ...g.viewers].every((n: number) => Number.isSafeInteger(n) && n >= 0), `${fans}：${JSON.stringify(g)}`).toBe(true)
        // 一段是每小時流水（10–500）的兩成五到七成五
        expect(g.revenue).toBeGreaterThanOrEqual(2)
        expect(g.revenue).toBeLessThanOrEqual(375)
        expect(g.pay).toBeLessThanOrEqual(g.revenue)
        expect(g.viewers[1]).toBeGreaterThanOrEqual(3)
        expect(g.tips.reduce((n: number, t: any) => n + t.amount, 0)).toBe(g.revenue)
      }
      expect(acc(x.s).fans).toBeGreaterThanOrEqual(fans)
      expect(broken(x.s, x.opening)).toEqual([])
    }
  })

  it('尺度、投入、分鐘寫什麼都不會壞：看不懂或出界時當日常檔，時間只走這一段的三十分鐘', async () => {
    for (const p of [{ level: 0 }, { level: 6 }, { level: 1e9, effort: -99 }, { level: 'x', effort: null }, { level: NaN }, { level: 2.5 }, { minutes: 1e308 }, { minutes: MAX }, { minutes: -30 }, { minutes: 0 }, { minutes: '一小時' }]) {
      const x = full({ bank: 0, accounts: [DOUYIN] })
      await x.say([cmd('go_live', { with: 'phone' })])
      await x.say([cmd('stream_act', p)])
      const at = x.s.state.time
      await x.say([cmd('stream_act', p)])
      const g = any(x.s.state.modules.livestream).live.segments.at(-1)
      expect([g.level, g.effort], JSON.stringify(p)).toEqual([1, 1])
      expect(x.s.state.time - at, JSON.stringify(p)).toBe(30)
      expect(broken(x.s, x.opening), JSON.stringify(p)).toEqual([])
    }
  })

  const played = async (segments: unknown) => {
    const x = full({ bank: 0, accounts: [DOUYIN], patch: (w) => { w.start.modules.body.stamina = 100 } })
    await x.say([cmd('go_live', { with: 'phone', quick: true, segments })])
    return any(x.s.state.modules.livestream).last.segments.length
  }
  it('快速播 1 段與 8 段照做；0、看不懂時一段', async () => {
    expect([await played(1), await played(8), await played(0), await played('很多')]).toEqual([1, 8, 1, 1])
  })
  it('BD-01：說播五小時（10 段）時播到上限 8 段，不是只播一段', async () => {
    expect([await played(9), await played(10)]).toEqual([8, 8])
    const x = full({ bank: 0, accounts: [DOUYIN], patch: (w) => { w.start.modules.body.stamina = 100 } })
    const r = await x.say([cmd('go_live', { with: 'phone', quick: true, segments: 10 })])
    expect(r.brief.facts.join()).toContain('先播四小時')
  })

  it('越線：第一次最後警告、第二次切斷停用，停用期間不能開播；停用到期之後可以再播', async () => {
    const x = full({ bank: 100, accounts: [{ ...DOUYIN, fans: 100_000 }] })
    await x.say([cmd('go_live', { with: 'phone' }), cmd('stream_act', { level: 5, effort: 2 })])
    expect([acc(x.s).stopped, x.s.state.scene?.mode]).toEqual([undefined, 'livestream'])
    await x.say([cmd('stream_act', { level: 5, effort: 2 })])
    expect([acc(x.s).stopped?.until > x.s.state.time, x.s.state.scene ?? null]).toEqual([true, null])
    expect((await x.say([cmd('go_live', { with: 'phone' })])).rejected.join()).toContain('停用')
    await x.ui('wait', { minutes: acc(x.s).stopped.until - x.s.state.time - 1 })
    expect((await x.ui('go_live', { with: 'phone' })).rejected.join()).toContain('停用')
    await x.ui('wait', { minutes: 10 })
    expect((await x.say([cmd('go_live', { with: 'phone' })])).rejected).toEqual([])
    expect(broken(x.s, x.opening)).toEqual([])
  })

  it('送禮：錢不夠、金額 0、負的、不存在的禮物都送不出去；再大的金額也只送最貴的那一個，不會變負', async () => {
    for (const [bank, p, ok] of [[500, { amount: 0 }, false], [500, { amount: -5 }, false], [500, { gift: '不存在' }, false], [500, { gift: '滿城煙花' }, false], [500, { amount: 1e9 }, false], [5000, { amount: 1e9 }, true], [1, { amount: 1 }, true], [0, { amount: 1 }, false]] as const) {
      // 第 2 天（週二）21:00：阿K 在播
      const x = full({ bank, time: DAY + 21 * 60 })
      expect((await x.say([cmd('watch_live', { account: 'acc_ak' })])).rejected).toEqual([])
      const had = total(x.s)
      await x.say([cmd('tip_host', p)])
      const spent = had - total(x.s)
      expect(spent > 0, JSON.stringify([bank, p])).toBe(ok)
      expect(spent).toBeLessThanOrEqual(999)
      expect(broken(x.s, x.opening)).toEqual([])
    }
  })

  it('訂閱：粉絲 99、100、最大，跳過 40 天：到帳的是單價×人數扣抽成，粉絲不溢位', async () => {
    for (const fans of [0, 99, 100, 1e9, MAX]) {
      const x = full({ bank: 0, accounts: [{ id: 'of', platform: 'onlyfans', name: '小夏', fans }] })
      await x.say([cmd('post_said', { account: 'of', text: '今天天氣好', level: 1 })])
      await x.ui('wait', { minutes: 40 * DAY })
      const paid = eco(x.s).ledger.filter((t: any) => t.category === '訂閱')
      const count = fans < 100 ? 0 : Math.floor(Math.sqrt(fans))
      expect(paid.map((t: any) => t.amount), `${fans}`).toEqual(count ? [Math.round(count * 15 * 0.8)] : [])
      expect(broken(x.s, x.opening), `${fans}`).toEqual([])
    }
  })

  it('BD-05：開局帳號的粉絲寫負的或文字：資料檢查要說出來', () => {
    for (const fans of [-5, '5000', MAX + 1]) expect(any(full({ accounts: [{ ...DOUYIN, fans }] }).s).kernel.dataProblems(full({ accounts: [{ ...DOUYIN, fans }] }).s.world), String(fans)).not.toEqual([])
  })
  it('BD-07：正文寫「1.2 萬」「12,000」粉絲時，記得到或說得出沒記到', async () => {
    for (const fans of ['12,000', '1.2萬']) {
      const x = full({ accounts: [DOUYIN] })
      const r = await x.say([], [cmd('record_account', { id: 'dy', fans })])
      expect(acc(x.s).fans, fans).toBe(12000)
      expect(r.rejected, fans).toEqual([])
    }
    const x = full({ accounts: [DOUYIN] })
    const before = acc(x.s).fans
    await x.say([], [cmd('record_account', { id: 'dy', fans: '一萬多', now: '爆紅' })])
    expect([acc(x.s).fans, acc(x.s).now]).toEqual([before, '爆紅'])
    expect(evs(x.s, 'account_fans_unread').map((e) => e.text)).toEqual(['一萬多'])
  })
  it('BD-08：很長的帳號名截斷時不切斷一個字', async () => {
    const x = full()
    await x.say([], [cmd('record_account', { platform: 'x', name: `a${'😀'.repeat(60)}` })])
    // 切在代理對中間會留下半個字
    expect(/[\ud800-\udbff](?![\udc00-\udfff])/.test(acc(x.s).name)).toBe(false)
  })
})

// ---- 技能、臨檢、租約 ----

describe('技能、臨檢、開關、租約', () => {
  it('技能：程度寫什麼都落在 1–3 或不收；一張最多兩項；疊十張加成仍不超過 0.3', async () => {
    const x = full()
    const levels = [0, 1, 3, 4, 99, -1, '3', NaN, 1e300, null]
    for (const [i, level] of levels.entries()) await x.say([], [cmd('record_skill', { name: `技能${i}`, description: '會一點', bonus: [{ to: 'stream', level }, { to: 'service', level }, { to: 'poise', level }, { to: '不存在', level }] })])
    const { items } = any(x.s.state.modules.skills)
    expect(items.length).toBeGreaterThan(0)
    for (const k of items) expect(k.bonus.length).toBeLessThanOrEqual(2)
    for (const code of ['stream', 'service', 'haggle', 'poise', 'intimacy', '不存在', '__proto__']) {
      const b = q(x.s, 'skills.bonus', code)
      expect(b >= 0 && b <= 0.3, `${code} ${b}`).toBe(true)
    }
    expect(broken(x.s)).toEqual([])
  })

  it('風聲維持幾天：夾在 1–90，沒寫、0、負的、看不懂是 14 天', () => {
    for (const [days, want] of [[undefined, 14], [0, 14], [-5, 14], ['很久', 14], [1, 1], [90, 90], [91, 90], [1e300, 90]] as const) {
      const x = full()
      expect(send(x.s, 'set_heat', { org: 'org_neon', level: 'high', days }, 'extraction').rejected).toEqual([])
      expect((any(x.s.state.modules.organization).heat.org_neon.until - x.s.state.time) / DAY, String(days)).toBe(want)
    }
  })

  /** 一定有人來查，結果的份量是 weights */
  const raid = (weights: number[], bank: number, seed: number) =>
    full({ bank, seed, at: STUDIO, time: 18 * 60, patch: (w) => {
      for (const l of Object.values<any>(w.modules.organization.raid.levels)) Object.assign(l, { chance: 1, weights })
      w.modules.organization.orgs.find((o: any) => o.id === 'org_xingqiao').heat = 'high'
    } })
  it('臨檢：沒錢時罰款記成帳單、錢不變負；留置 10–15 天，照常過會留在留置的地方過完，出來之後又能上班', async () => {
    const days = new Set<number>()
    for (let seed = 0; seed < 12; seed++) {
      const poor = raid([0, 1, 0], 0, seed)
      await hire(poor.s, 'streamer')
      await runAction(poor.s, 'occupation.work')
      expect(eco(poor.s).bills.some((b: any) => b.name === '罰款' && b.amount >= 2000 && b.amount <= 5000)).toBe(true)
      const held = raid([0, 0, 1], 50_000, seed)
      await hire(held.s, 'streamer')
      await runAction(held.s, 'occupation.work')
      const [tag] = any(held.s.state.modules.body).statuses.filter((t: any) => t.name === '拘留中')
      days.add((tag.until - tag.since) / DAY)
      if (seed < 2) {
        let stopped: string | undefined
        for (let i = 0; i < 8 && held.s.state.time < tag.until; i++) stopped = (await runRoutine(held.s, { days: ROUTINE_DAYS_MAX })).stopped
        expect(held.s.state.time, stopped).toBeGreaterThanOrEqual(tag.until)
        // 被帶去派出所的那一趟不算
        expect(evs(held.s, 'moved').filter((e: any) => e.to !== 'police_station').length, '關著的時候沒有離開').toBeLessThanOrEqual(2)
        eachBranchReplays(held.s)
      }
      expect([...broken(poor.s, poor.opening), ...broken(held.s, held.opening)]).toEqual([])
    }
    expect(Math.min(...days)).toBeGreaterThanOrEqual(10)
    expect(Math.max(...days)).toBeLessThanOrEqual(15)
  })
  it('份量全是 0 是壞資料：資料檢查說得出來，不會有人來；開關關掉就不會有人來', async () => {
    const x = raid([0, 0, 0], 0, 1)
    await hire(x.s, 'streamer')
    await runAction(x.s, 'occupation.work')
    expect(evs(x.s, 'org_raided')).toEqual([])
    expect(any(x.s).kernel.dataProblems(x.s.world)).not.toEqual([])
    for (let seed = 0; seed < 8; seed++) {
      const y = raid([0, 0, 1], 0, seed)
      await hire(y.s, 'streamer')
      expect(runInstant(y.s, cmd('set_switch', { id: 'organization.raid', on: false }))).toEqual({ ok: true })
      await runAction(y.s, 'occupation.work')
      expect(evs(y.s, 'org_raided')).toEqual([])
    }
  })

  const lease = (termDays: number) => full({ bank: 100_000, patch: (w) => { w.start.modules.contract.contracts[0].termDays = termDays } })
  const end = (s: Session) => q(s, 'contract.get', 'lease_home').endsAt / DAY
  it('續租：剩 10 天可以、11 天還不行；連續續五次各加一期；過期的邀約與已經搬走的都續不了', async () => {
    const early = lease(12)
    expect((await early.ui('ask_lease')).rejected).toHaveLength(1)
    const x = lease(10)
    for (let i = 1; i <= 5; i++) {
      // 續到太遠就等到剩 10 天
      const spare = q(x.s, 'contract.get', 'lease_home').endsAt - x.s.state.time - 10 * DAY
      if (spare > 0) await x.ui('wait', { minutes: spare })
      expect((await x.ui('ask_lease')).rejected).toEqual([])
      const [offer] = q(x.s, 'contract.offers')
      // 同時只有一張續租邀約
      expect((await x.ui('ask_lease')).rejected).toHaveLength(1)
      await x.ui('sign_contract', { offer: offer.id })
      expect(end(x.s)).toBe(10 * (i + 1))
    }
    await x.ui('wait', { minutes: 5 * DAY })
    await x.ui('ask_lease')
    const [late] = q(x.s, 'contract.offers')
    await x.ui('wait', { minutes: 60 * DAY })
    expect((await x.ui('sign_contract', { offer: late?.id ?? '沒有' })).rejected).toHaveLength(1)
    expect(q(x.s, 'housing.homes')).toEqual([])
    expect(eco(x.s).expenses.map((e: any) => e.name)).not.toContain('房租')
    expect(broken(x.s, x.opening)).toEqual([])
    // 沒有住處也能照常過
    expect((await runRoutine(x.s, { days: 1 })).days).toBe(1)
    eachBranchReplays(x.s)
  })
})

// ---- 親密場景（只測規則） ----

describe('親密場景', () => {
  it('參與者的年齡不到、不是數字、沒寫，或混在多人裡：整筆拒絕、不進場景、理由不提年齡；重複的名字算一個', async () => {
    for (const who of ['丁一', '丁二', '丁三', '丁四', ['賀安', '丁一'], ['丁二', '賀安', '林予'], [], null, 5, { id: 't_he' }, 'pc', '__proto__']) {
      const x = full({ patch: people })
      const r = await x.say([cmd('start_intimate', { with: who })], [], choosing('steps'))
      expect(r.rejected, JSON.stringify(who)).toHaveLength(1)
      expect(r.rejected[0]).not.toMatch(/歲|年齡|成年/)
      expect(x.s.state.scene ?? null).toBeNull()
    }
    const x = full({ patch: people })
    await x.say([cmd('start_intimate', { with: Array(200).fill('賀安') })], [], choosing('steps'))
    expect(x.s.state.scene!.participants).toEqual(['t_he'])
  })

  it('性質：等級隨便寫，24 輪裡三條數值都在 0–100；價錢只收 1 到十億的整數，結算最多一次，帳對得起來', async () => {
    const LEVELS = [-1e9, -2, -1, 0, 1, 2, 3, 99, 1.5, 'x', null, NaN, '2']
    for (const [round, price] of [0, -5, 1, 1e9, 1e9 + 1, 1.5].entries()) {
      const d = dice(round)
      const x = full({ bank: 0, patch: people })
      await x.say([cmd('start_intimate', { with: ['賀安', '林予'] })], [], choosing('steps', price))
      for (let i = 0; i < 24; i++) {
        await x.say([cmd('intimate_step', { initiative: d.pick(LEVELS), intensity: d.pick(LEVELS), fit: d.pick(LEVELS), mine: d.pick(LEVELS) })])
        const { now } = any(x.s.state.modules.intimacy)
        for (const n of [now.lead, now.me.heat, now.me.joy, now.them.heat, now.them.joy]) expect(n >= 0 && n <= 100, `${n}`).toBe(true)
      }
      await x.say([cmd('end_scene')], [cmd('earn', { amount: 50, what: '付錢', from: '賀安' })])
      await x.say([cmd('end_scene')])
      const got = evs(x.s, 'money_earned').map((e) => e.tx.amount)
      const valid = price >= 1 && price <= 1e9 && Number.isInteger(price)
      if (valid) {
        expect(got).toHaveLength(1)
        expect(got[0]).toBeGreaterThanOrEqual(price)
        expect(got[0]).toBeLessThanOrEqual(price + Math.max(10, price * 0.3))
      } else expect(got.every((n) => n === 50)).toBe(true)
      expect(broken(x.s, x.opening)).toEqual([])
      eachBranchReplays(x.s)
    }
  })

  it('途中走開、睡覺、一次等三天：照玩家結束，談好的錢記一次', async () => {
    for (const c of [cmd('move', { to: 'fsic_1f' }), cmd('sleep', { hours: 8 }), cmd('wait', { minutes: 3 * DAY })]) {
      const x = full({ bank: 0, patch: people })
      await x.say([cmd('start_intimate', { with: '賀安' })], [], choosing('steps', 500))
      await x.say([cmd('intimate_step', { intensity: 2 })])
      await x.say([c])
      await x.say()
      expect(x.s.state.scene ?? null, c.type).toBeNull()
      expect(evs(x.s, 'money_earned').map((e) => e.tx.amount), c.type).toEqual([500])
      expect(broken(x.s, x.opening), c.type).toEqual([])
    }
  })

  it('拘留中不能開始；已經開始才被關的仍然可以隨時結束', async () => {
    const lock = (s: Session) => send(s, 'add_status_tag', { name: '拘留中', hours: 240, blocks: any(s.world.modules!.organization).raid.held.blocks })
    const a = full({ patch: people })
    lock(a.s)
    expect((await a.say([cmd('start_intimate', { with: '賀安' })], [], choosing('steps'))).rejected).toHaveLength(1)
    const b = full({ patch: people })
    await b.say([cmd('start_intimate', { with: '賀安' })], [], choosing('steps'))
    lock(b.s)
    expect((await b.say([cmd('end_scene')])).rejected).toEqual([])
    expect(b.s.state.scene ?? null).toBeNull()
  })

  it('BD-03：錢沒有入帳時，結果不寫「已經記帳」', async () => {
    const x = full({ bank: MAX - 100, patch: people })
    await x.say([cmd('start_intimate', { with: '賀安' })], [], choosing('steps', 1000))
    await x.say([cmd('intimate_step', {})])
    const r = await x.say([cmd('end_scene')])
    expect(evs(x.s, 'money_earned')).toEqual([])
    expect(r.brief.facts.join()).not.toContain('已經記帳')
  })

  it('價錢超過十億：當成沒寫，說一句', async () => {
    const x = full({ bank: 0, patch: people })
    const r = await x.say([cmd('start_intimate', { with: '賀安' })], [], choosing('steps', 2_000_000_000))
    expect(r.brief.facts.join()).toContain('超過十億')
    expect(any(x.s.state.modules.intimacy).now.price).toBeUndefined()
  })
})

// ---- 照常過幾天 ----

describe('照常過幾天', () => {
  it('天數只收 1–14 的整數，其他丟錯而且什麼都不動', async () => {
    const x = full()
    const before = structuredClone(coreOf(x.s.state))
    for (const days of [0, -1, 15, 1.5, NaN, Infinity, '3', null]) {
      await expect(runRoutine(x.s, { days: days as number }), String(days)).rejects.toThrow('1 到 14 天')
      expect(() => routineClashes(x.s, days as number)).toThrow('1 到 14 天')
    }
    expect(coreOf(x.s.state)).toEqual(before)
    expect((await runRoutine(x.s, { days: 1 })).days).toBe(1)
  })

  for (const id of [undefined, ...SCENARIOS])
    it(`${id ?? '一般開局'}：一路過 70 天（停了再按）：每次都往前走、最多 14 天；帳、數值、重播都對；跨過兩個月底`, async () => {
      const x = full(id ? { scenario: id } : {})
      let last = x.s.state.time
      let presses = 0
      while (x.s.state.time < 70 * DAY) {
        const r = await runRoutine(x.s, { days: ROUTINE_DAYS_MAX })
        expect(r.days, r.stopped).toBeGreaterThanOrEqual(1)
        expect(r.days).toBeLessThanOrEqual(ROUTINE_DAYS_MAX)
        expect(r.days === ROUTINE_DAYS_MAX || !!r.stopped).toBe(true)
        expect(x.s.state.time).toBeGreaterThan(last)
        expect(x.s.state.time - last).toBeLessThanOrEqual((r.days + 1) * DAY)
        last = x.s.state.time
        if (x.s.state.scene) await x.say([cmd('end_scene')])
        expect(++presses).toBeLessThan(75)
      }
      expect(eco(x.s).reports.length).toBe(2)
      expect(broken(x.s, x.opening)).toEqual([])
      eachBranchReplays(x.s)
      expect(coreOf(saveAndLoad(x.s).state)).toEqual(coreOf(x.s.state))
    })

  it('班與課每天相撞：沒去的一定列出來；先上課時課全到，班縮短了還是去；不認得的類別當沒選', async () => {
    const run = async (first?: string) => {
      const x = full({ bank: 20_000, picks: [{ id: 'student', picks: ['el_photo', 'el_edit', 'el_law'] }] })
      await hire(x.s, 'streamer')
      const r = await runRoutine(x.s, { days: 7, ...(first ? { first } : {}) })
      expect(broken(x.s, x.opening)).toEqual([])
      return { missed: r.missed.length, classes: evs(x.s, 'class_attended').length, shifts: evs(x.s, 'shift_worked').length, days: r.days }
    }
    const plain = await run()
    expect(plain).toEqual({ missed: 3, classes: 0, shifts: 7, days: 7 })
    expect(await run('不存在')).toEqual(plain)
    expect(await run('courses')).toEqual({ missed: 0, classes: 3, shifts: 7, days: 7 })
  })
})
