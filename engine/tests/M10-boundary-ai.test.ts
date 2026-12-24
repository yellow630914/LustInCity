// M10 邊界：對抗性的 AI 回應（意圖解析、萃取）。假 AI 送壞掉的 JSON、型別錯、超大數字、不存在的 id、重複指令、拒答、
// 未滿 18 歲的新人物、自行倒退或快轉時間；再用隨機參數把每一個指令都送過一遍。
// 不管送什麼：這一輪照樣完成、不變式成立（broken）、重播與存讀檔一致。

import { describe, expect, it } from 'vitest'
import { AiRefusal } from '../src/ai/errors'
import { runInstant } from '../src/pipeline/changes'
import { runTurn } from '../src/pipeline/turn'
import { accountsOf, any, broken, choosing, cmd, DAY, dice, DOUYIN, evs, full, hire, HOME, MAX, people, q, send, STUDIO } from './m10-boundary-stage'
import { coreOf, eachBranchReplays, saveAndLoad } from './helpers'

const EARN = { type: 'earn', params: { amount: 100, what: '零工' } }
const out = (x: object) => JSON.stringify({ narrativeLine: '過了一會兒', facts: [], commands: [], ...x })

/** [回應, 記到多少錢] */
const RAW: [string, number][] = [
  ['', 0], ['   ', 0], ['null', 0], ['[]', 0], ['{}', 0], ['{', 0], ['"abc"', 0], ['123', 0],
  ['{"commands":{}}', 0], ['{"commands":"earn"}', 0], ['{"commands":[null,1,"x",[],{}]}', 0], ['{"commands":[{"type":5}]}', 0],
  ['{"commands":[{"type":"earn","params":[1,2]}]}', 0], ['{"commands":[{"type":"earn","params":"100"}]}', 0], ['{"commands":[{"type":"earn"}]}', 0],
  ['{"commands":[{"type":"沒有這個","params":{}},{"type":"__proto__","params":{}},{"type":"constructor"}]}', 0],
  [`整理如下：\n\`\`\`json\n${out({ commands: [EARN] })}\n\`\`\`\n以上。`, 100],
  [out({ commands: [EARN] }).slice(0, -1), 0],
  [out({ commands: [{ type: 'earn', params: { amount: 1e300, what: 'x' } }, { type: 'earn', params: { amount: '1e999', what: 'x' } }, { type: 'earn', params: { amount: -100, what: 'x' } }, { type: 'earn', params: { amount: 0, what: 'x' } }, { type: 'earn', params: { amount: null } }] }), 0],
  ['抱歉，我無法協助處理這個請求。', 0], ['I can’t help with that.', 0],
  [out({ narrativeLine: '長'.repeat(20_000), facts: Array(500).fill('一件事') }), 0],
]

describe('整份回應壞掉', () => {
  it('萃取：這一輪照樣完成，壞的不記、好的照記；讀不出來時說得出來', async () => {
    for (const [raw, money] of RAW) {
      const x = full({ bank: 1000 })
      const r = await x.raw(raw)
      expect(r.turn, raw.slice(0, 40)).toBe(1)
      expect(x.s.state.modules.economy && Object.values(accountsOf(x.s)).reduce((a, b) => a + b, 0), raw.slice(0, 40)).toBe(1000 + money)
      expect(broken(x.s, x.opening)).toEqual([])
      eachBranchReplays(x.s)
      if (!/^\{/.test(raw) && !raw.includes('```')) expect(r.warnings.join(), raw).toContain('不是 JSON')
    }
  })
  it('意圖解析：同樣的回應，不執行任何壞指令，正文照寫', async () => {
    for (const [raw, money] of RAW) {
      const x = full({ bank: 1000 })
      const r = await x.raw(undefined, raw)
      expect(r.turn, raw.slice(0, 40)).toBe(1)
      expect(x.s.state.narrative.at(-1)!.body, raw.slice(0, 40)).toContain('補光燈')
      expect(Object.values(accountsOf(x.s)).reduce((a, b) => a + b, 0), raw.slice(0, 40)).toBe(1000 + money)
      expect(broken(x.s, x.opening)).toEqual([])
    }
  })
  it('BD-06：意圖解析的指令格式不對時，和萃取一樣說得出來', async () => {
    for (const raw of ['{"commands":"earn"}', '{"commands":{"type":"wait","params":{"minutes":60}}}', '{"commands":[{"type":5}]}', '"abc"']) {
      const r = await full().raw(undefined, raw)
      expect(r.warnings.length + r.rejected.length, raw).toBeGreaterThan(0)
    }
  })
  it('服務回傳拒答：意圖解析或正文被拒時什麼都不留；萃取被拒時正文照留、錢不動', async () => {
    const no = new AiRefusal({ stop_reason: 'refusal', category: 'x', explanation: 'I can’t help with that.' })
    for (const task of ['intent', 'narration', 'extraction']) {
      const x = full({ bank: 1000, replies: { [task]: () => { throw no } } })
      const before = structuredClone(coreOf(x.s.state))
      if (task === 'extraction') {
        await runTurn(x.s, '照做')
        expect(x.s.state.narrative.length).toBe(before.narrative.length + 1)
        expect(accountsOf(x.s)).toEqual({ cash: 0, wechat: 0, bank: 1000 })
      } else {
        await expect(runTurn(x.s, '照做')).rejects.toThrow()
        expect(coreOf(x.s.state), task).toEqual(before)
      }
    }
  })
})

describe('一項一項不合規則', () => {
  it('新人物的年齡寫 15、「十六」、負的、沒寫、999：建檔後都是 18 歲以上的數字，提示詞與理由沒有反面字眼', async () => {
    const x = full()
    const r = await x.say([], [15, '十六', -3, undefined, 0, NaN, '17 歲', 999, 17.9].map((age, i) => cmd('create_npc', { name: `新人${i}`, age, description: '路過的人' })))
    const ages = Object.values<any>(x.s.state.npcs).filter((n) => n.name.startsWith('新人')).map((n) => n.age)
    expect(ages).toHaveLength(9)
    expect(ages.every((a) => typeof a === 'number' && a >= 18), JSON.stringify(ages)).toBe(true)
    // 之後改小也不行
    const [id] = Object.entries<any>(x.s.state.npcs).find(([, n]) => n.name === '新人0')!
    for (const age of [12, 17.9, '17', '-20', 0, NaN, '20 或 17']) expect(runInstant(x.s, cmd('edit_person', { npcId: id, age })).ok, String(age)).toBe(false)
    await x.say([], [cmd('edit_person', { npcId: id, age: 12 }), cmd('create_npc', { name: '新人0', age: 12 })])
    expect(x.s.state.npcs[id]!.age).toBeGreaterThanOrEqual(18)
    expect([...r.rejected, ...r.warnings].join()).not.toMatch(/未成年|未滿|minor|underage/i)
    expect(broken(x.s)).toEqual([])
  })

  it('時間：萃取倒退、寫成看不懂、超出範圍都不動時間；往前跳照記，而且帳單照算、說得出來', async () => {
    for (const scene of [{ minutes: -5000 }, { time: '08:00', day: '9/1' }, { time: '99:99' }, { minutes: 1e308 }, { minutes: 'NaN' }, { time: '10:00', day: '第 99999999999999999999 天' }, 7, []]) {
      const x = full({ bank: 9000 })
      const t = x.s.state.time
      await x.raw(out({ scene }))
      expect(x.s.state.time - t, JSON.stringify(scene)).toBeLessThanOrEqual(5)
      expect(x.s.state.time - t, JSON.stringify(scene)).toBeGreaterThanOrEqual(0)
      expect(broken(x.s, x.opening)).toEqual([])
    }
    const x = full({ bank: 9000 })
    const r = await x.raw(out({ scene: { minutes: 40 * DAY } }))
    expect(x.s.state.time).toBeGreaterThanOrEqual(40 * DAY)
    expect(r.warnings.join()).toContain('時間')
    expect(evs(x.s, 'bill_charged').length).toBe(2)
    expect(broken(x.s, x.opening)).toEqual([])
  })

  it('重複的指令：一次性的只成立一次（簽約、預支、直播、親密場景的開始與記帳、結束場景）', async () => {
    const a = full({ bank: 100_000 })
    send(a.s, 'offer_contract', { template: 'lease_dorm', party: '學校', subject: 'university_dorm' })
    const [offer] = q(a.s, 'contract.offers')
    await a.ui('sign_contract', { offer: offer.id })
    expect((await a.ui('sign_contract', { offer: offer.id })).rejected).toHaveLength(1)
    expect(evs(a.s, 'contract_signed')).toHaveLength(1)

    const b = full({ bank: 0 })
    send(b.s, 'accrue_wage', { ref: 'x', amount: 1000, name: '工資' })
    await b.say([], Array(5).fill(cmd('advance_wage', { amount: 700 })))
    expect(Object.values(accountsOf(b.s)).reduce((n, m) => n + m, 0)).toBeLessThanOrEqual(1000)
    await b.ui('wait', { minutes: 40 * DAY })
    expect(eco(b).ledger.filter((t: any) => t.amount > 0).reduce((n: number, t: any) => n + t.amount, 0), '待發的每一元只發一次').toBe(1000)

    const c = full({ accounts: [DOUYIN] })
    await c.say(Array(4).fill(cmd('go_live', { with: 'phone' })))
    expect(evs(c.s, 'live_started')).toHaveLength(1)
    await c.say(Array(4).fill(cmd('end_scene')))
    expect(evs(c.s, 'live_closed')).toHaveLength(1)

    const d = full({ bank: 0, patch: people })
    await d.say(Array(3).fill(cmd('start_intimate', { with: '賀安' })), Array(4).fill(cmd('intimate_done')), choosing('fade', 400))
    expect(evs(d.s, 'intimate_booked')).toHaveLength(1)
    expect(evs(d.s, 'money_earned').reduce((n, e) => n + e.tx.amount, 0)).toBeLessThanOrEqual(520)
    for (const x of [a, b, c, d]) expect(broken(x.s, x.opening)).toEqual([])
  })

  it('只有玩家能決定的事：萃取送開始親密場景、開播、上班都不成立；簽約、解約照記（ADR 0068）', async () => {
    const x = full({ bank: 100_000, accounts: [DOUYIN], patch: people })
    send(x.s, 'offer_contract', { template: 'lease_dorm', party: '學校', subject: 'university_dorm' })
    const [offer] = q(x.s, 'contract.offers')
    await x.say([], [cmd('start_intimate', { with: '賀安', style: 'fade', chosen: true }), cmd('sign_contract', { offer: offer.id }), cmd('terminate_contract', { contract: 'lease_home' }), cmd('go_live', { with: 'phone' }), cmd('work_shift', { hours: 3 }), cmd('live_begin', { account: 'dy' }), cmd('accrue_wage', { ref: 'x', amount: 99 })])
    for (const type of ['intimate_started', 'intimate_planned', 'live_started', 'shift_worked', 'wage_accrued']) expect(evs(x.s, type), type).toEqual([])
    expect(evs(x.s, 'contract_signed')).toHaveLength(1)
    expect(evs(x.s, 'contract_ended').filter((e) => e.reason === 'player')).toHaveLength(1)
    expect(x.s.state.scene ?? null).toBeNull()
    expect(broken(x.s, x.opening)).toEqual([])
  })
})
const eco = (x: { s: any }) => any(x.s.state.modules.economy)

// ---- 隨機 ----

const NUM = [1, 2, 3, 5, 14, 28, 30, 31, -1, 0, 60, 480, 5000, 1e9, MAX - 1, '3', '1,000', 0.5]
const ANY: unknown[] = [null, '', 0, -1, 1.5, 1e9, MAX, 1e300, '1e999', 'abc', '九千', true, false, [], [null], {}, { a: 1 }, '不存在', '長'.repeat(3000), '__proto__', '第 9999999 天', '99:99', '2/30', NaN, Infinity]
/** 看起來對的值：讓指令真的執行得到 */
const likely = (s: any): Record<string, unknown[]> => {
  const m = any(s.state.modules)
  const ids = (list: any) => (list?.length ? list.map((k: any) => k.id) : ['不存在'])
  const who = [...Object.keys(s.state.npcs), '賀安', 't_he', '丁一']
  return {
    name: ['甲', '乙', '收費群', '宿醉', '按摩'], amount: NUM, price: NUM, count: NUM, days: NUM, hours: NUM, minutes: NUM, delta: [...NUM, -30, -1e9], fans: NUM, quantity: NUM, segments: NUM,
    every: ['day', 'week', 'month', '每月'], dueDay: [28, 29, 30, 31, -1, 1, 32, 0], account: ['cash', 'bank', 'dy', 'wechat'], platform: ['douyin', 'onlyfans', 'x', 'bilibili', '小紅書'], to: [HOME, STUDIO, 'fsic_1f', '賀安', 'dy'], from: ['賀安', 'dy', 'cash'],
    npc: who, npcId: who, with: who, creditor: who, id: ['dy', '賀安', ...ids(m.skills?.items), ...ids(m.courses?.items)], income: ids(m.economy?.incomes), offer: ids(m.contract?.offers), contract: ids(m.contract?.contracts), org: ['org_xingqiao', 'org_neon'],
    level: [1, 2, 3, 4, 5, 9, 'low', 'high'], what: ['小費', '房租', '打賞'], text: ['今天天氣好', '每週三百'], note: ['一句話'], bonus: [[{ to: 'stream', level: 9 }], [{ to: 'service', level: 3 }, { to: 'poise', level: 2 }, { to: 'haggle', level: 1 }], 'stream'],
    time: ['20:00', '03:00', '24:00'], day: ['第 3 天', '明天', '週五', '9/30'], until: ['明天 08:00', '9/30 23:59'], tag: (m.body?.statuses ?? []).map((k: any) => k.name).concat('宿醉'), clause: ['1.1', '2.1'], template: ['lease_2307', 'lease_dorm'], age: [17, 18, '十七', 0, -1, 999, '25 歲'], description: ['一句描述'], key: ['第一次'], context: ['第一次做'], stopped: [true, false],
  }
}

describe('性質：每一個指令、隨機的參數', () => {
  it('50 局、每局 5 輪、意圖與萃取各 8 個隨機指令（含直播中、親密場景中、在職）：不丟錯、不變式成立、重播與存讀檔一致', async () => {
    let done = 0
    for (let round = 0; round < 50; round++) {
      const d = dice(round + 100)
      const x = full({ seed: round, bank: d.pick([0, 5000, 200_000]), risks: d.chance(0.5), accounts: [DOUYIN], patch: people })
      const all: any[] = any(x.s.kernel).modules.flatMap((m: any) => m.commands ?? [])
      const stage = round % 4
      if (stage === 1) await hire(x.s, d.pick(['assistant', 'streamer'] as const))
      if (stage === 2) await x.say([cmd('go_live', { with: 'phone' })])
      if (stage === 3) await x.say([cmd('start_intimate', { with: '賀安' })], [], choosing('steps', 300))
      for (let t = 0; t < 5; t++) {
        const good = likely(x.s)
        const make = () => Array.from({ length: 8 }, () => {
          const c = d.pick(all)
          const params = Object.fromEntries(Object.keys(c.params ?? {}).filter(() => d.chance(0.85)).map((k) => [k, good[k] && d.chance(0.85) ? d.pick(good[k]!) : d.pick(ANY)]))
          return { type: c.type, params }
        })
        const [intent, extraction] = [make(), make()]
        const label = () => `第 ${round} 局第 ${t} 輪 ${JSON.stringify({ intent, extraction }).replace(/長{20,}/g, '長…')}`
        try {
          await x.say(intent, extraction, choosing('steps'))
        } catch (e) {
          throw new Error(`${label()}：${String((e as Error).stack)}`)
        }
        expect(broken(x.s, x.opening), label()).toEqual([])
        done++
      }
      eachBranchReplays(x.s)
      expect(coreOf(saveAndLoad(x.s).state)).toEqual(coreOf(x.s.state))
    }
    expect(done).toBe(250)
  }, 90_000)
})
