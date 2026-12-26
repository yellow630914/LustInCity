// M10-start-data 的驗收測試（dev/work/M10-start-data.md；15 章 §3；M10-overview §6.2；ADR 0055、0057；INV-82、110、111）：
// 五個劇本的錢、債、住處、人物、聯絡人、鉤子；雲帆貿易公司與會所前台的職缺；一室戶與 2312；可以改的錢。
// 工單完成前會失敗（資料還不存在）；型別上用 any 存取。已用拋棄式的最小資料跑通過。
// 如果是測試自己寫錯，照工單改測試並在回報寫明。
// 跑法（engine/）：npx vitest run tests/M10-start-data.test.ts

import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { checkAge } from '../src/core/validate'
import { availableActions, runAction } from '../src/pipeline/actions'
import { runInstant } from '../src/pipeline/changes'
import { moduleCtx, newGameFromWorld, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { sanitizeWorldPack } from '../src/world/pack'
import { applyStart, startNumbers, type StartExtra } from '../src/world/start'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { dataPath, eachBranchReplays, readJson, testSession } from './helpers'

const any = (x: unknown) => x as any
const HOUR = 60
const DAY = 24 * HOUR
const ZHOU = 'roommate_zhou'
const base = () => any(readJson(dataPath('base.json')))
const mod = (name: string) => any(base().modules?.[name] ?? {})
const options = () => (base().start.options ?? []) as any[]
const option = (id: string) => any(options().find((o) => o.id === id) ?? {})
const person = (id: string) => any(base().characters.find((c: any) => c.id === id))
const loc = (id: string) => any(base().locations.find((l: any) => l.id === id))

/** 工單的表。money：帳戶合計；debt：金額與備註（due：有沒有期限）；known：開局就認識的既有人物；fresh：新人物幾位 */
const TABLE = {
  poor_student: { money: 1500, debt: { amount: 24000, note: '畢業', due: false }, home: 'university_dorm', at: 'university_dorm', known: ['dorm_lu', 'dorm_song'], fresh: 2, seeds: [2, 6], rent: 200 },
  fresh_graduate: { money: 5000, debt: null, home: 'old_compound', at: 'old_compound', known: [ZHOU], fresh: 1, seeds: [1, 2, 5], rent: 2500 },
  laid_off: { money: 12000, debt: { amount: 21600, note: '1,800', due: false }, home: 'midtown_flat', at: 'midtown_flat', known: [], fresh: 1, seeds: [2, 7], rent: 5000 },
  newcomer: { money: 2000, debt: null, home: 'fsic_2312', at: 'fsic_2312', known: [], fresh: 1, seeds: [2, 6], rent: 800 },
  in_debt: { money: 1500, debt: { amount: 80000, note: '', due: true }, home: 'old_compound', at: 'old_compound', known: [ZHOU], fresh: 2, seeds: [2, 8], rent: 2500 },
} as const
type Id = keyof typeof TABLE
const IDS = Object.keys(TABLE) as Id[]
/** 劇本的人物裡，不是既有人物的 */
const freshOf = (id: Id): string[] => ((option(id).npcIds ?? []) as string[]).filter((x) => !(TABLE[id].known as readonly string[]).includes(x))
/** 全部的新人物：七位、不重複 */
function everyone(): string[] {
  const all = IDS.flatMap(freshOf)
  expect(new Set(all).size).toBe(7)
  return all
}

/** 選這個劇本開一局（選修用資料的預設）；沒有偶遇、沒有主動的訊息、上班沒有事 */
function open(chosen: string[], extra: StartExtra = {}, patch: (w: any) => void = () => {}) {
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.start = applyStart(x, chosen.map((id) => ({ id })), extra)
    for (const t of x.modules.encounters.tables) t.chance = 0
    for (const e of x.modules.organization.events) e.chance = 0
    x.modules.phone.proactive = { ...x.modules.phone.proactive, perDay: 0 }
    patch(x)
    return x
  }
  const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: '窗外有人在搬東西，聲音斷斷續續。', extraction: '{"narrativeLine":"待了一會兒","facts":[]}', summarization: '{"parts":[],"facts":[],"courses":[],"direction":"","text":"摘要。","keyFacts":[]}' }, lustincity.modules, { world })
  const narrated = () => fake.calls.filter((c) => c.task === 'narration').at(-1)?.user ?? ''
  return { s, fake, narrated }
}
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const seedsOf = (s: Session) => any(s.state.modules.director).seeds as { day: number; text: string; used?: true }[]

describe('五個劇本（start.options）', () => {
  it('排在「學生」「住宿舍」後面、照工單的順序；每個都有卡片上的話、背景、開場；窮學生連帶學生與宿舍；世界包沒有問題', () => {
    const ids = options().map((o) => o.id)
    expect(ids.slice(0, 7)).toEqual(['student', 'dorm', ...IDS])
    for (const id of IDS) {
      const o = option(id)
      expect(o.scenario?.pitch, id).toMatch(/^.{8,80}$/)
      expect([...(o.description ?? '')].length, `${id} 的背景`).toBeGreaterThanOrEqual(60)
      expect([...(o.description ?? '')].length, `${id} 的背景`).toBeLessThanOrEqual(120)
      expect(o.opening, id).toMatch(/^.{8,120}$/)
      expect(o.includes, id).toEqual(id === 'poor_student' ? ['student', 'dorm'] : undefined)
      expect(o.needs, id).toBeUndefined()
    }
    for (const id of ['student', 'dorm']) expect(option(id).scenario, id).toBeUndefined()
    expect(sanitizeWorldPack(base()).problems).toEqual([])
  })

  for (const id of IDS)
    it(`${id}：錢、欠款、住處、房租、人物、聯絡人、關係、鉤子都對得上表；資料檢查沒有問題；玩一輪看得到開場`, async () => {
      const t = TABLE[id]
      const { s, narrated } = open([id])
      expect(s.kernel.dataProblems(s.world)).toEqual([])
      expect(q(s, 'economy.balance')).toBe(t.money)
      const debts = q(s, 'economy.debts')
      expect(debts).toHaveLength(t.debt ? 1 : 0)
      if (t.debt) {
        expect(debts[0].amount).toBe(t.debt.amount)
        expect(debts[0].note ?? '').toContain(t.debt.note)
        if (t.debt.due) expect([debts[0].due > 80 * DAY, debts[0].due < 100 * DAY, freshOf(id).includes(debts[0].creditor)], '三個月後到期，欠的是新人物').toEqual([true, true, true])
        else expect(debts[0].due).toBeUndefined()
      }
      expect([s.state.locationId, q(s, 'housing.homes')]).toEqual([t.at, [t.home]])
      const rent = any(s.state.modules.economy).expenses.filter((e: any) => e.category === '住房')
      expect(rent.map((e: any) => [e.id, e.amount, e.every, e.dueDay])).toEqual([['rent', t.rent, 'month', -1]])

      expect(freshOf(id)).toHaveLength(t.fresh)
      const people = [...t.known, ...freshOf(id)].sort()
      expect([Object.keys(s.state.npcs).sort(), [...q(s, 'phone.contacts')].sort(), Object.keys(q(s, 'relations.all')).sort()]).toEqual([people, people, people])
      const seeds = seedsOf(s)
      expect(seeds.map((x) => x.day)).toEqual(t.seeds)
      for (const x of seeds) expect([...x.text].length, x.text).toBeLessThanOrEqual(120)

      expect(s.state.opening).toBe(option(id).opening)
      const r = await runTurn(s, '')
      expect(r.warnings).toEqual([])
      expect(narrated()).toContain(`故事從這裡開始：${option(id).opening}`)
      expect(narrated()).toContain(option(id).description)
    })

  it('窮學生就是學生：有學籍與預設的選修、住宿約', () => {
    const { s } = open(['poor_student'])
    expect(any(s.world.start!.modules).courses).toMatchObject({ school: { id: 'huhai' }, take: expect.arrayContaining(option('student').picks.default) })
    expect(q(s, 'contract.contracts').map((c: any) => c.template)).toEqual(['lease_dorm'])
  })

  it('墜落的白領：一室戶的租約；家裡至少五件正式的衣物；衣物拿得到，周以寧不在', () => {
    const { s } = open(['laid_off'])
    expect(q(s, 'contract.contracts')).toEqual([expect.objectContaining({ id: 'lease_home', template: 'lease_midtown', subject: 'midtown_flat' })])
    const boxes = q(s, 'inventory.containers').filter((c: any) => ['home_closet', 'home_room'].includes(c.id))
    expect(boxes.map((c: any) => c.location)).toEqual(['midtown_flat', 'midtown_flat'])
    const defs = new Map<string, any>(mod('inventory').items.map((i: any) => [i.id, i]))
    const formal = q(s, 'inventory.items').filter((i: any) => i.container === 'home_closet' && (defs.get(i.def)?.components?.wearable?.formality ?? 0) >= 60)
    expect(formal.length).toBeGreaterThanOrEqual(5)
    expect(q(s, 'inventory.accessible', formal[0].id)).toBe(true)
  })

  it('來滬投奔：開局就在樓裡，沒有租約，身上有住戶卡，下樓再上樓不會被擋；衣物搬到 2312', async () => {
    const { s } = open(['newcomer'])
    expect(q(s, 'contract.contracts')).toEqual([])
    expect(any(s.state.modules.economy).expenses.find((e: any) => e.id === 'rent')).not.toHaveProperty('ref')
    expect(q(s, 'inventory.items').some((i: any) => i.def === 'card_resident' && i.container === 'carried')).toBe(true)
    expect(q(s, 'inventory.accessible', 'it_pajama_top')).toBe(true)
    for (const to of ['fsic_1f', 'fsic_2312']) expect((await runTurn(s, '', { commands: [{ type: 'move', params: { to } }] })).rejected, to).toEqual([])
    expect(s.state.locationId).toBe('fsic_2312')
  })

  it('INV-111：同時送兩個劇本只算前面那個', () => {
    const { s } = open(['in_debt', 'fresh_graduate'])
    expect([q(s, 'economy.balance'), q(s, 'economy.debts')]).toEqual([5000, []])
  })
})

describe('鉤子（director.seeds）', () => {
  it('每個劇本至少一個指得到大樓：文字寫到，或開局就在樓裡；兩封面試通知分別是貿易公司、工作室與會所', () => {
    for (const id of IDS) {
      const { s } = open([id])
      const text = seedsOf(s).map((x) => x.text).join('\n')
      expect(/四季|\d+F|\d+ ?樓|樓裡|樓上/.test(text) || TABLE[id].at.startsWith('fsic'), id).toBe(true)
    }
    const [first, second] = seedsOf(open(['fresh_graduate']).s)
    expect(first!.text).toMatch(/雲帆|貿易公司/)
    expect(second!.text).toMatch(/會所/)
    expect(second!.text).toMatch(/工作室/)
  })

  it('到了日子就變成給正文的方向；一個接一個，不會兩個一起', async () => {
    const { s, narrated } = open(['newcomer'])
    const [first, second] = seedsOf(s)
    await runTurn(s, '整理行李')
    expect(narrated()).not.toContain(first!.text)
    await runTurn(s, '', { commands: [{ type: 'wait', params: { minutes: (first!.day - 1) * DAY + 12 * HOUR - s.state.time } }] })
    expect([narrated().includes(first!.text), narrated().includes(second!.text)]).toEqual([true, false])
    eachBranchReplays(s)
  })
})

describe('人物', () => {
  it('每一位都有明確的年齡、18 以上，描述寫得出外貌，彼此與既有人物不同名；背債者的弟弟比預設的主角小', () => {
    const all = base().characters as any[]
    expect(new Set(all.map((c) => c.name)).size).toBe(all.length)
    for (const n of everyone()) {
      const c = person(n)
      expect(checkAge(c?.age).ok, n).toBe(true)
      expect(c.description, n).toMatch(/1\d\d 公分/)
      if (c.description.includes('弟弟')) expect(c.age, n).toBeLessThan(base().start.protagonist.age)
    }
  })

  it('前同事與老鄉姐姐是住戶（帶得上樓）；都有常駐地點；和主角有舊交情的認識了才自己出現（knownOnly）', () => {
    const holders = mod('access').holders
    const [sister] = freshOf('newcomer')
    const [mate] = freshOf('laid_off')
    expect([holders[sister!], holders[mate!]]).toEqual([expect.arrayContaining(['resident']), expect.arrayContaining(['resident'])])
    expect(person(sister!).locationId).toBe('fsic_2312')
    // 描述寫到主角過去的人，別的開局走到他家也不該遇到
    for (const id of everyone()) {
      expect(person(id).locationId, id).toBeTruthy()
      if (/主角/.test(person(id).description)) expect(person(id).knownOnly, id).toBe(true)
    }
    expect(person(mate!).description).toContain('33F')
    // 別的開局也可能走到 2312：描述寫成誰看都成立的，「老鄉」寫在劇本的背景與關係
    expect(person(sister!).description).not.toMatch(/老鄉|同鄉|主角/)
  })

  it('INV-82：新人物只有自己的劇本與門禁提到，一般開局用不到', () => {
    const w = base()
    w.start.options = w.start.options.filter((o: any) => !IDS.includes(o.id))
    const fresh = everyone()
    w.characters = w.characters.filter((c: any) => !fresh.includes(c.id))
    for (const id of fresh) delete w.modules.access.holders[id]
    // 住家記著是誰的（地圖用），不算用到
    for (const l of w.locations) delete l.homeOf
    for (const id of fresh) expect(JSON.stringify(w), id).not.toContain(`"${id}"`)
  })

  it('移除任何一位新人物不丟錯：開局之後移除，或世界包裡沒有這個人', async () => {
    everyone()
    for (const id of IDS)
      for (const n of freshOf(id)) {
        const a = open([id])
        expect(runInstant(a.s, { type: 'remove_person', params: { npcId: n } }), n).toEqual({ ok: true })
        await runTurn(a.s, '坐一會兒')
        const b = open([id], {}, (w) => void delete w.characters[n])
        await runTurn(b.s, '坐一會兒')
        expect([a.s.state.records.length, b.s.state.records.length], n).toEqual([1, 1])
      }
  })
})

describe('共用的新資料', () => {
  it('雲帆貿易公司招行政專員：正規、時薪照經濟表、每月發薪；應徵、簽約、上一班，薪水記在待發', async () => {
    const org = mod('organization').orgs.find((o: any) => o.id === 'org_yunfan')
    expect(org).toMatchObject({ location: 'fsic_15f_trade', archetype: 'cold_fair', presentedVibe: expect.stringMatching(/./) })
    const pos = org.positions.find((p: any) => p.id === org.hire)
    expect(pos).toMatchObject({ title: '行政專員', occupation: 'office_clerk', contract: 'office_standard' })
    const job = mod('occupation').occupations.find((o: any) => o.id === 'office_clerk')
    expect(job).toMatchObject({ category: 'formal', pay: { when: 'month' } })
    // 經濟表的入門行政 ¥4,000–7,000，一個月 26 天、一天 8 小時
    expect([job.pay.hourly[0] >= 18, job.pay.hourly[1] <= 36]).toEqual([true, true])
    expect(mod('contract').templates.find((t: any) => t.id === 'office_standard')).toMatchObject({ kind: 'employment' })

    const { s } = open(['fresh_graduate'], {}, (w) => void ((w.start.locationId = 'fsic_15f_trade'), (w.start.time = 10 * HOUR)))
    await runAction(s, 'organization.apply')
    const offer = q(s, 'contract.offers').find((o: any) => o.party === 'org_yunfan')
    expect(offer).toMatchObject({ template: 'office_standard' })
    await runTurn(s, '', { commands: [{ type: 'sign_contract', params: { offer: offer.id } }] })
    await runAction(s, 'occupation.work')
    expect(s.state.events.filter((e) => e.type === 'shift_worked')).toHaveLength(1)
    expect([q(s, 'economy.wage', 'org_yunfan')?.owed > 0, q(s, 'economy.balance')]).toEqual([true, 5000])
  })

  it('雲上會所招前台：時薪 ¥28–36、每月發薪、沒有合約、不在台前', () => {
    const org = mod('organization').orgs.find((o: any) => o.location === 'fsic_15f_club')
    const pos = org?.positions.find((p: any) => p.id === org.hire)
    expect(pos).toMatchObject({ backstage: true })
    expect(pos.contract).toBeUndefined()
    const job = mod('occupation').occupations.find((o: any) => o.id === pos.occupation)
    expect({ hourly: job.pay.hourly, when: job.pay.when, ...pos.pay }).toMatchObject({ hourly: [28, 36], when: 'month' })
  })

  it('一室戶與 2312：地點連得回去、雙向；一室戶的租約 ¥5,000', () => {
    const rent = mod('contract').templates.find((t: any) => t.id === 'lease_midtown')?.clauses.find((c: any) => c.type === 'rent')
    expect([rent?.params.amount, mod('housing').places.midtown_flat?.lease]).toEqual([5000, 'lease_midtown'])
    expect(loc('fsic_2312')).toMatchObject({ parentId: 'fsic_23f' })
    for (const id of ['midtown_flat', 'fsic_2312']) {
      const links = (loc(id)?.links ?? []) as any[]
      expect(links.length, id).toBeGreaterThan(0)
      for (const l of links) expect(loc(l.to).links, `${l.to} → ${id}`).toContainEqual(expect.objectContaining({ to: id, minutes: l.minutes }))
    }
  })

  it('常見的事：十到十二句', () => {
    const themes = mod('director').themes as string[]
    expect([themes.length >= 10, themes.length <= 12]).toEqual([true, true])
  })
})

describe('手頭的錢與一般開局', () => {
  it('可以改的數字：銀行卡裡的錢；自己來、選了劇本都改得到', () => {
    const w = any(open([]).s.world)
    const list = startNumbers(w.start)
    expect(list).toEqual([expect.objectContaining({ module: 'economy', list: 'accounts', item: 'bank', key: 'balance', min: 0, value: 2650 })])
    const [n] = list
    expect(n!.max).toBeGreaterThanOrEqual(100000)
    expect(q(open([], { numbers: { [n!.id]: 0 } }).s, 'economy.balance')).toBe(450)
    const { s } = open(['in_debt'], { numbers: { [n!.id]: 50000 } })
    expect(any(s.state.modules.economy).accounts.find((a: any) => a.id === 'bank').balance).toBe(50000)
  })

  it('INV-110：什麼都沒選，開局和加這些資料之前一字不差', () => {
    const { options: _options, numbers: _numbers, ...start } = base().start
    expect(createHash('sha256').update(JSON.stringify(start)).digest('hex')).toBe('a49cf550eab671c8b2e8006d654887569a50cc0a0d46f5657d47f4011ba86eeb')
    const { s } = open([])
    expect('opening' in s.state).toBe(false)
    expect([seedsOf(s), q(s, 'phone.contacts'), Object.keys(s.state.npcs)]).toEqual([[], [ZHOU], [ZHOU]])
    expect(newGameFromWorld({ ...s.world, start: applyStart(s.world, []) }, { seed: 1 })).toEqual(newGameFromWorld(s.world, { seed: 1 }))
  })
})

describe('頭兩個月付得出房租（每月 28 日發薪）', () => {
  /** 每週上五班、一班的薪水照現有最低的助理（中間值）；第一個鉤子的隔天開始上工。回傳付不出的房租 */
  function late(id: Id): string[] {
    const { s } = open([id])
    const e = any(s.state.modules.economy)
    const job = mod('occupation').occupations.find((o: any) => o.id === 'studio_assistant')
    const shift = Math.round(((job.pay.hourly[0] + job.pay.hourly[1]) / 2) * job.shift.hours)
    const [living, from] = [q(s, 'economy.dailyLiving'), TABLE[id].seeds[0] + 1]
    let [money, owed] = [q(s, 'economy.balance'), 0]
    const out: string[] = []
    // 第 1 天是 9 月 1 日；9 月 30 天、10 月 31 天
    for (let day = 2; day <= 61; day++) {
      const [m, d] = day <= 30 ? [9, day] : [10, day - 30]
      if (day > from && (day - 1) % 7 < 5) owed += shift
      if (d === 28) [money, owed] = [money + owed, 0]
      money = Math.max(0, money - living)
      for (const x of e.expenses) if (d === (x.dueDay === -1 ? (m === 9 ? 30 : 31) : x.dueDay)) (money < x.amount && x.id === 'rent' ? out.push(`${m}/${d}`) : (money = Math.max(0, money - x.amount)))
    }
    return out
  }

  it('照自己的鉤子找到工作時，9 月與 10 月的房租都不逾期', () => {
    expect(IDS.map((id) => option(id).id)).toEqual(IDS)
    for (const id of IDS) expect(late(id), id).toEqual([])
  })
})

describe('第六個劇本「被收號的主播」（15 章 §3 ⑥；開局資料用 M9 的平台與技能）', () => {
  it('錢、違約金、22F、停用中的帳號、拿手的直播技能、三個聯絡人；資料檢查沒有問題', () => {
    const { s } = open(['revoked_streamer'])
    expect(s.kernel.dataProblems(s.world)).toEqual([])
    expect(q(s, 'economy.balance')).toBe(6000)
    expect(q(s, 'economy.debts').map((d: any) => d.amount)).toEqual([12_000])
    expect([s.state.locationId, q(s, 'housing.homes')]).toEqual(['fsic_2209', ['fsic_2209']])
    const [account] = q(s, 'platform.accounts') as any[]
    expect([account.fans, q(s, 'platform.standing', account.id).state]).toEqual([300_000, '已封'])
    expect(q(s, 'skills.bonus', 'stream')).toBeCloseTo(0.3, 5)
    expect(q(s, 'phone.contacts')).toEqual(option('revoked_streamer').npcIds)
    for (const id of option('revoked_streamer').npcIds) expect(person(id).age, id).toBeGreaterThanOrEqual(18)
  })

  it('租約剩一個月：第 31 天到期，押金退回、房租停、搬出；之後可以重新看房簽約，先付一個月租金與押金', async () => {
    const { s } = open(['revoked_streamer'])
    const [lease] = q(s, 'contract.contracts') as any[]
    expect(lease.endsAt).toBe(30 * DAY)
    await runTurn(s, '', { commands: [{ type: 'wait', params: { minutes: 29 * DAY } }], intent: false, quiet: true })
    expect(q(s, 'contract.get', 'lease_home').status).toBe('active')
    await runTurn(s, '', { commands: [{ type: 'wait', params: { minutes: DAY } }], intent: false, quiet: true })
    expect(q(s, 'contract.get', 'lease_home').status).toBe('ended')
    expect(q(s, 'housing.homes')).toEqual([])
    const e = () => any(s.state.modules.economy)
    expect(e().expenses.filter((x: any) => x.ref === 'lease_home')).toEqual([])
    expect(e().ledger.filter((t: any) => t.what.includes('押金退回')).map((t: any) => t.amount)).toEqual([3500])
    expect(q(s, 'contract.preview', 'lease_2209').upfront).toBe(7000)
    await runTurn(s, '', { commands: [{ type: 'ask_lease', params: { place: 'fsic_2209' } }], intent: false, quiet: true })
    expect(q(s, 'contract.offers')).toHaveLength(1)
    eachBranchReplays(s)
  })

  it('到期前十天可以續租：照原條件延一期，不收押金與預付；原到期日不搬出，新到期日才結束', async () => {
    const { s } = open(['revoked_streamer'])
    const act = (type: string, params: object = {}) => runTurn(s, '', { commands: [{ type, params: any(params) }], intent: false, quiet: true })
    const pass = (days: number) => act('wait', { minutes: days * DAY })
    const button = () => availableActions(s).find((a) => a.id === 'housing.rent')
    // 第 20 天：還太早
    await pass(19)
    expect(button()).toBeUndefined()
    expect((await act('ask_lease', { place: 'fsic_2209' })).rejected.join()).toContain('已經是主角的住處')
    // 第 23 天：房東來問的那一天
    await pass(3)
    expect(button()).toMatchObject({ label: '續租' })
    await act('ask_lease', { place: 'fsic_2209' })
    const [offer] = q(s, 'contract.offers') as any[]
    expect(offer).toMatchObject({ renews: 'lease_home', template: 'lease_2209', expires: 30 * DAY })
    expect((await act('ask_lease', { place: 'fsic_2209' })).rejected.join()).toContain('已經有續租的邀約')
    const had = q(s, 'economy.balance')
    const signed = await runTurn(s, '', { commands: [{ type: 'sign_contract', params: { offer: offer.id } }] })
    expect(signed.rejected).toEqual([])
    expect(q(s, 'economy.balance')).toBe(had)
    expect(q(s, 'contract.get', 'lease_home')).toMatchObject({ status: 'active', endsAt: 60 * DAY })
    expect(q(s, 'contract.contracts')).toHaveLength(1)
    expect(q(s, 'contract.offers')).toEqual([])
    await pass(10)
    expect(q(s, 'housing.homes')).toEqual(['fsic_2209'])
    expect(any(s.state.modules.economy).expenses.filter((x: any) => x.ref === 'lease_home')).toHaveLength(1)
    await pass(30)
    expect(q(s, 'contract.get', 'lease_home').status).toBe('ended')
    eachBranchReplays(s)
  })

  it('沒簽續約：邀約和租約一起結束；一次跳過到期日，到期之後的房租不扣', async () => {
    const { s } = open(['revoked_streamer'])
    const act = (type: string, params: object = {}) => runTurn(s, '', { commands: [{ type, params: any(params) }], intent: false, quiet: true })
    await act('wait', { minutes: 22 * DAY })
    await act('ask_lease', { place: 'fsic_2209' })
    // 一次跳過到期日與 10 月底：只扣 9 月那一期
    await act('wait', { minutes: 50 * DAY })
    expect(q(s, 'contract.offers')).toEqual([])
    expect(q(s, 'housing.homes')).toEqual([])
    const rent = any(s.state.modules.economy).ledger.filter((t: any) => t.what === '房租')
    expect(rent.map((t: any) => t.amount)).toEqual([-3500])
    expect(any(s.state.modules.economy).bills.filter((b: any) => b.name === '房租')).toEqual([])
    eachBranchReplays(s)
  })

  it('全域別名只有專屬稱呼：一般開局查通稱是空的', () => {
    const { s } = open([])
    for (const word of ['學姐', '弟弟', '輔導員', '糖糖', '魏哥', '老魏', '錢哥', '夏姐']) expect(q(s, 'core.people.find', word), word).toEqual([])
    expect(q(s, 'core.people.find', '佳穎學姐').map((x: any) => x.id)).toEqual(['senior_cheng'])
    expect(q(s, 'core.people.find', '韓老師').map((x: any) => x.id)).toEqual(['counselor_han'])
  })

  it('照現有最低的助理上班、每月付一期違約金，9 月的房租與兩期違約金不逾期（10 月 1 日租約到期、押金退回）', () => {
    const { s } = open(['revoked_streamer'])
    const e = any(s.state.modules.economy)
    const job = mod('occupation').occupations.find((o: any) => o.id === 'studio_assistant')
    const shift = Math.round(((job.pay.hourly[0] + job.pay.hourly[1]) / 2) * job.shift.hours)
    let [money, owed] = [q(s, 'economy.balance') as number, 0]
    const out: string[] = []
    const pay = (amount: number, what: string) => {
      if (money < amount) out.push(what)
      money = Math.max(0, money - amount)
    }
    for (let day = 2; day <= 61; day++) {
      const [m, d] = day <= 30 ? [9, day] : [10, day - 30]
      if (day > 3 && (day - 1) % 7 < 5) owed += shift
      if (d === 28) [money, owed] = [money + owed, 0]
      money = Math.max(0, money - q(s, 'economy.dailyLiving'))
      if (d === 14) pay(1000, `分期 ${m}/${d}`)
      // 第 31 天租約到期：退押金，原來的房租不再扣
      if (day === 31) money += 3500
      for (const x of e.expenses) if (day <= 30 && d === (x.dueDay === -1 ? 30 : x.dueDay)) pay(x.amount, `${x.id} ${m}/${d}`)
    }
    expect(out).toEqual([])
  })
})

describe('起始衣物（女裝／男裝／兩種都有）', () => {
  const defs = (chosen: string[]) => {
    const m = any(open(chosen).s.state.modules)
    return { items: any(m.inventory).items.map((x: any) => x.def) as string[], presets: any(m.wardrobe).presets.map((p: any) => p.name) as string[] }
  }
  const female = ['black_skirt', 'low_heels', 'lace_bra', 'sports_bra', 'blouse', 'high_heels', 'evening_dress']

  it('男裝：沒有女裝（劇本帶來的也拿掉），上班裝照換；墜落的白領有西裝外套與領帶', () => {
    const d = defs(['laid_off', 'clothes_male'])
    for (const id of female) expect(d.items, id).not.toContain(id)
    expect(d.items).toEqual(expect.arrayContaining(['slacks', 'leather_shoes', 'suit_jacket', 'tie']))
    expect(d.presets).toEqual(['上班裝', '休假裝', '睡衣'])
    expect(defs(['clothes_male']).items).not.toContain('suit_jacket')
  })

  it('兩種都有：兩套名稱分得出來；女裝＝原本那一份；一次只算一個', () => {
    expect(defs(['clothes_both']).presets).toEqual(['上班裝（女裝）', '休假裝（女裝）', '睡衣', '上班裝（男裝）', '休假裝（男裝）'])
    expect(defs(['clothes_female'])).toEqual(defs([]))
    expect(defs(['clothes_female', 'clothes_male'])).toEqual(defs([]))
  })
})
