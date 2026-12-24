// M10-polish（dev/work/M10-polish.md；總覽 M10-overview §9.2）：每件小修一個 it。
// 測試自己帶資料，不依賴魔都迷途世界包的數字。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { bodyModule } from '../src/modules/common/body'
import { contractModule } from '../src/modules/common/contract'
import { coursesModule } from '../src/modules/common/courses'
import { economyModule } from '../src/modules/common/economy'
import { housingModule } from '../src/modules/common/housing'
import { inventoryModule } from '../src/modules/common/inventory'
import { phoneModule } from '../src/modules/common/phone'
import { treatmentModule } from '../src/modules/common/treatment'
import { undoChange } from '../src/pipeline/changes'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any
const SCHOOL = 'university'
const ECONOMY = {
  currency: { prefix: '¥', suffix: '' },
  payOrder: ['cash', 'wallet', 'bank'],
  lifestyle: { food: [{ id: 'free', name: '不花錢', monthly: 0 }] },
  lifestyleNames: { food: '飲食' },
  majorAmount: 3000,
  overdueStress: 10,
  wealthBands: [{ min: 0, label: '身無分文' }],
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
}
const c = (type: string, params: Record<string, unknown> = {}) => ({ type, params })

function stage(modules: GameModule[], o: { world?: (w: any) => void; money?: number } = {}) {
  const next = { intent: [] as unknown[], extraction: {} as { commands?: unknown[]; characters?: unknown[] } }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.modules = { ...x.modules, economy: ECONOMY }
    x.start.modules = { ...x.start.modules, economy: { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: o.money ?? 100000 }], expenses: [], lifestyle: { food: 'free' } } }
    o.world?.(x)
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '過了一會兒。',
      extraction: () => {
        const x = next.extraction
        next.extraction = {}
        return JSON.stringify({ narrativeLine: '過了一會兒', facts: [], ...x })
      },
      summarization: '{"text":"摘要","keyFacts":[],"parts":[],"facts":[]}',
    },
    modules,
    { world },
  )
  const play = (p: { intent?: unknown[]; extraction?: unknown[]; characters?: unknown[] } = {}, input = '繼續') => {
    next.intent = [...(p.intent ?? [])]
    next.extraction = { commands: [...(p.extraction ?? [])], ...(p.characters ? { characters: p.characters } : {}) }
    return runTurn(s, input)
  }
  const last = (task: string) => {
    const x = fake.calls.filter((y) => y.task === task).at(-1)!
    return `${x.system}\n${x.user}`
  }
  return { s, fake, play, last }
}
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const events = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)

describe('M10-polish', () => {
  it('1. 身體、課程、療程給 AI 的字寫「主角」，不寫死「她」', async () => {
    const { play, last, fake } = stage([economyModule as GameModule, bodyModule as GameModule, coursesModule as GameModule, treatmentModule as GameModule], {
      world(x) {
        x.start.locationId = SCHOOL
        x.modules.treatment = { clinics: { [SCHOOL]: { prices: [3000, 30000] } } }
        x.modules.courses = {
          terms: { weeks: 8, break: 1 },
          schools: { test: { name: '測試大學', place: SCHOOL } },
          catalog: [{ id: 'photo', name: '攝影史', place: SCHOOL, time: '週二 19:00-21:00', elective: true }],
          places: [SCHOOL],
          interruptions: [],
        }
        x.start.modules.courses = { school: { id: 'test', note: '大三' }, take: ['photo'] }
        x.start.modules.body = { stamina: 10, stress: 90 }
      },
    })
    await play({ intent: [c('modify_stamina', { delta: -20 }), c('modify_stress', { delta: 20 })] })
    await play()
    const all = fake.calls.map((x) => `${x.system}\n${x.user}`).join('\n')
    for (const text of ['主角累垮了：正文寫主角撐不住', '擺爛日：正文寫主角提不起勁']) expect(all).toContain(text)
    for (const text of ['今天是擺爛日：主角什麼都提不起勁', '不會因為缺課就讓主角不及格', '不替主角答應']) expect(last('narration')).toContain(text)
    for (const text of ['正文寫主角睡了一覺時用 record_sleep', '主角離校了（畢業、退學、休學辦好了）', '不算替主角決定']) expect(last('extraction')).toContain(text)
  })

  // 第 2 件在 6e3154c 已經修掉（付不出不算 paid）；這裡釘住審查指的情況：還欠款（charge 帶 debt）時錢不夠
  it('2. 還療程的欠款時錢不夠：卡上的已付不加、欠款照舊', async () => {
    const { s, play } = stage([economyModule as GameModule, treatmentModule as GameModule], { money: 5000 })
    const rec = (params: Record<string, unknown>) => c('record_treatment', params)
    const said = '就做這個'
    await play({ extraction: [rec({ name: '鼻型微調', status: 'accepted', said, price: 18000, paid: 2000 }), c('owe', { to: '測試診所', amount: 16000, what: '鼻型微調尾款' })] }, said)
    await play({ extraction: [rec({ name: '鼻型微調', paid: 16000 })] }, '付尾款')
    const [card] = q(s, 'treatment.items')
    expect([card.paid, card.billed]).toEqual([2000, undefined])
    expect(q(s, 'economy.debts').map((d: any) => d.amount)).toEqual([16000])
    expect(events(s, 'bill_overdue')).toEqual([])
    eachBranchReplays(s)
  })

  // 第 3 件在 6e3154c 已經修掉；這裡釘住：跟著萃取記錄扣不到的錢記成帳單，撤銷那一行時帳單一起拿掉
  it('3. 撤銷記錄時，跟著它的逾期帳單一起拿掉', async () => {
    const { s, play } = stage([economyModule as GameModule, coursesModule as GameModule], {
      money: 100,
      world(x) {
        x.start.locationId = SCHOOL
        x.modules.courses = {
          terms: { weeks: 8, break: 1 },
          schools: { test: { name: '測試大學', place: SCHOOL } },
          catalog: [{ id: 'photo', name: '攝影史', place: SCHOOL, time: '週二 19:00-21:00', elective: true }],
          places: [SCHOOL],
          interruptions: [],
        }
        x.start.modules.courses = { school: { id: 'test', note: '大三' }, take: ['photo'] }
      },
    })
    const r = await play({ extraction: [c('record_course', { name: '攝影史', now: '補交了材料費', paid: 500 })] })
    expect(q(s, 'economy.bills')).toMatchObject([{ name: '攝影史', amount: 500 }])
    expect(undoChange(s, r.changes.find((x) => x.text.includes('攝影史') && !x.text.includes('逾期'))!.eventId).ok).toBe(true)
    expect(q(s, 'economy.bills')).toEqual([])
    eachBranchReplays(s)
  })

  it('4. 一般帳單逾期只說催款的人；租約的房租逾期才提房東', async () => {
    const { s } = stage([economyModule as GameModule, contractModule as GameModule, housingModule as GameModule], {
      money: 100,
      world(x) {
        x.modules.contract = { templates: [{ id: 't_old', kind: 'lease', title: '合租房租約', clauses: [{ number: '1', type: 'rent', text: '月租 {amount} 元', params: { amount: 2500, prepay: 0 } }] }] }
        x.modules.housing = { places: {} }
        x.start.modules.contract = { contracts: [{ id: 'lease_home', template: 't_old', party: '老房東', subject: 'old_compound' }] }
        x.start.modules.housing = { homes: ['old_compound'] }
        x.start.modules.economy.expenses = [
          { id: 'rent', name: '房租', amount: 2500, account: 'bank', every: 'month', dueDay: 3, ref: 'lease_home' },
          { id: 'gym', name: '健身房月費', amount: 300, account: 'bank', every: 'month', dueDay: 3 },
        ]
      },
    })
    const r = await runTurn(s, '過日子', { commands: [c('wait', { minutes: 4 * 24 * 60 })] })
    expect(events(s, 'bill_overdue')).toHaveLength(2)
    const hooks = (r.brief.hooks ?? []).join('\n')
    for (const text of ['房租逾期了：催款的人可能會找上門', '健身房月費逾期了：催款的人可能會找上門', '房租逾期了：房東可能會找上門']) expect(hooks).toContain(text)
    expect(hooks).not.toContain('健身房月費逾期了：房東')
    expect(hooks).not.toContain('房東或催款')
  })

  it('5. 撤銷睡眠一起放回精疲力盡；精力上限削到 0 也算耗盡', async () => {
    const a = stage([bodyModule as GameModule], { world: (x) => void (x.start.modules.body = { stamina: 5, stress: 0 }) })
    await a.play({ intent: [c('modify_stamina', { delta: -10 })] })
    await a.play({ intent: [c('modify_stamina', { delta: 10 })] })
    const tags = (s: Session) => any(s.state.modules.body).statuses.map((t: any) => t.name)
    expect([q(a.s, 'body.stamina').value, tags(a.s)]).toEqual([10, ['精疲力盡']])
    const r = await a.play({ extraction: [c('record_sleep', { hours: 6 })] })
    expect(tags(a.s)).toEqual([])
    expect(undoChange(a.s, r.changes.find((x) => x.text.startsWith('睡了'))!.eventId).ok).toBe(true)
    expect([q(a.s, 'body.stamina').value, tags(a.s)]).toEqual([10, ['精疲力盡']])
    expect(events(a.s, 'exhausted')).toHaveLength(1)
    eachBranchReplays(a.s)

    const b = stage([bodyModule as GameModule], { world: (x) => void (x.start.modules.body = { stamina: 80, stress: 0 }) })
    // 上限降了但還有精力：不算
    await b.play({ intent: [c('add_status_tag', { name: '扭到腳', staminaMax: -30, hours: 24 })] })
    expect(events(b.s, 'exhausted')).toEqual([])
    await b.play({ intent: [c('add_status_tag', { name: '高燒', staminaMax: -100, hours: 24 })] })
    expect(q(b.s, 'body.stamina')).toEqual({ value: 0, max: 0 })
    expect(tags(b.s)).toContain('精疲力盡')
    expect(events(b.s, 'exhausted')).toHaveLength(1)
    eachBranchReplays(b.s)
  })

  it('6. 送東西的對象同名好幾個：拒絕、請用 id；用 id 送得出去', async () => {
    const { s, play } = stage([inventoryModule as GameModule], {
      world(x) {
        x.modules.inventory = { items: [{ id: 'painkiller', name: '止痛藥' }] }
        x.start.modules.inventory = { items: [{ def: 'painkiller' }] }
      },
    })
    await play({ characters: [{ new: true, name: '小雅', age: 25, description: '店員', role: 'present' }] })
    await play({ characters: [{ new: true, name: '小雅', age: 30, description: '房東', role: 'present' }] })
    const twins = moduleCtx(s).entities.find('npc', '小雅')
    expect(twins).toHaveLength(2)
    const has = () => any(s.state.modules.inventory).items.length
    const r = await play({ extraction: [c('give_item', { item: '止痛藥', to: '小雅' })] })
    expect(r.rejected.join()).toContain('有好幾個「小雅」，請用 id')
    expect(has()).toBe(1)
    const ok = await play({ extraction: [c('give_item', { item: '止痛藥', to: twins[1]!.id })] })
    expect(ok.rejected).toEqual([])
    expect(has()).toBe(0)
  })

  it('7. 收支的句子帶帳戶名稱；拆好幾個帳戶付的每個都寫', async () => {
    const { s, play } = stage([economyModule as GameModule], {
      world: (x) => void x.start.modules.economy.accounts.push({ id: 'cash', name: '現金', kind: 'cash', balance: 100 }, { id: 'wallet', name: '零錢包', kind: 'wallet', balance: 50 }),
    })
    const texts = async (p: { intent?: unknown[]; extraction?: unknown[] }) => {
      const r = await play(p)
      return [...r.changes.map((x) => x.text), ...r.brief.facts].join('\n')
    }
    expect(await texts({ intent: [c('spend', { amount: 30, what: '午餐' })] })).toContain('花了 ¥30（午餐），從現金付')
    expect(await texts({ intent: [c('spend', { amount: 100, what: '雜貨' })] })).toContain('花了 ¥100（雜貨），從現金、零錢包付')
    expect(await texts({ intent: [c('spend', { amount: 60, what: '車資', account: 'bank' })] })).toContain('花了 ¥60（車資），從銀行卡付')
    expect(await texts({ extraction: [c('earn', { amount: 500, what: '打工' })] })).toMatch(/收入 ¥500（打工），入(銀行卡|現金)/)
    eachBranchReplays(s)
  })

  it('8. 萃取說明寫明店家問號碼不算交換聯絡方式', async () => {
    const { play, last } = stage([phoneModule as GameModule])
    await play()
    expect(last('extraction')).toContain('正文寫主角和某人交換了聯絡方式 → add_contact（person）。店家為了開票、送貨、會員問號碼不算。')
  })

  it('9. ask_contract 只在櫃台出現在意圖解析；用法跟著櫃台清單', async () => {
    const at = (place: string) =>
      stage([contractModule as GameModule], {
        world(x) {
          x.start.locationId = place
          x.modules.contract = {
            templates: [{ id: 't_member', kind: 'service', title: '測試服務約', clauses: [{ number: '1', text: '提供服務' }] }],
            desks: [{ place: SCHOOL, template: 't_member', label: '辦服務', party: 'club_x', partyName: '測試會館' }],
          }
        },
      })
    const away = at('old_compound')
    await away.play()
    expect(away.last('intent')).not.toContain('ask_contract')

    const here = at(SCHOOL)
    await here.play({ intent: [c('ask_contract', { template: 't_member' })] })
    expect(here.fake.calls.find((x) => x.task === 'intent')!.user + here.fake.calls.find((x) => x.task === 'intent')!.system).toContain('主角要一份來看時用 ask_contract')
    expect(q(here.s, 'contract.offers')).toHaveLength(1)
    // 要過了就不再列
    await here.play()
    expect(here.last('intent')).not.toContain('ask_contract')
  })

  it('10. 同一筆錢只記一次的拒絕事件帶代號與金額，不靠比對中文', async () => {
    const enrol: GameModule = any({
      id: 'x_enrol', name: '報名（測試）', tier: 'common',
      commands: [{ type: 'x_enrol', tier: 1, description: 'x', sources: ['intent'], params: {}, resolve: (ctx: any) => ctx.dispatch('charge', { amount: 1200, what: '學費', once: true }) }],
    })
    const { s, play } = stage([economyModule as GameModule, enrol])
    const spend = c('spend', { amount: 1200, what: '學費' })
    const r = await play({ intent: [c('x_enrol')], extraction: [spend, c('spend', { amount: 1200, what: '材料費' })] })
    // 一筆扣款只抵一筆：第二筆照記
    expect(r.rejected).toHaveLength(1)
    const refused = s.state.events.filter((e) => e.type === 'command_rejected')
    expect(refused.map((e) => e.payload)).toMatchObject([{ type: 'spend', code: 'already_charged', amount: 1200 }])
    expect(any(s.state.modules.economy).accounts[0].balance).toBe(100000 - 2400)
    eachBranchReplays(s)
  })
})
