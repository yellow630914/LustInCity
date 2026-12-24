// AI-91、AI-92：先給押金再簽約只付一次；同價、名目有幾個字一樣的兩件事各扣各的。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { contractModule } from '../src/modules/common/contract'
import { coursesModule } from '../src/modules/common/courses'
import { economyModule } from '../src/modules/common/economy'
import { inventoryModule } from '../src/modules/common/inventory'
import { treatmentModule } from '../src/modules/common/treatment'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any
const c = (type: string, params: Record<string, unknown> = {}) => ({ type, params })

const ECONOMY = {
  currency: { prefix: '¥', suffix: '' },
  payOrder: ['wallet', 'cash', 'bank'],
  billOrder: ['bank', 'wallet', 'cash'],
  fineOrder: ['cash', 'wallet', 'bank'],
  lifestyle: { food: [{ id: 'free', name: '不花錢', monthly: 0 }] },
  lifestyleNames: { food: '飲食' },
  majorAmount: 3000,
  overdueStress: 10,
  wealthBands: [{ min: 0, label: '身無分文' }],
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
}

const lease = (rent: number, deposit: number) => ({
  id: 't_room',
  kind: 'lease',
  title: '小套房租約',
  clauses: [
    { number: '1.1', type: 'rent', text: '月租 {amount} 元，先付 {prepay} 個月', params: { amount: rent, prepay: 1 } },
    { number: '1.2', type: 'deposit', text: '押金 {amount} 元', params: { amount: deposit } },
  ],
})

function stage(o: { lease?: [number, number] } = {}) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.modules = { ...x.modules, economy: ECONOMY, inventory: { items: [], marks: [] }, treatment: { clinics: { [x.start.locationId]: { prices: [100, 30000] } } } }
    if (o.lease) x.modules.contract = { templates: [lease(...o.lease)] }
    const accounts = [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 30000 }]
    x.start.modules = { ...x.start.modules, economy: { accounts, expenses: [], debts: [], lifestyle: { food: 'free' } }, inventory: { containers: [], items: [] } }
    return x
  }
  const { session: s } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她照著話做了。',
      extraction: () => JSON.stringify({ narrativeLine: '做了一件事', facts: [], commands: next.extraction.splice(0) }),
    },
    [economyModule, inventoryModule, treatmentModule, coursesModule, ...(o.lease ? [contractModule as GameModule] : [])] as GameModule[],
    { world },
  )
  const play = (input: string, p: { intent?: unknown[]; extraction?: unknown[] } = {}) => {
    next.intent = [...(p.intent ?? [])]
    next.extraction = [...(p.extraction ?? [])]
    return runTurn(s, input)
  }
  const place = s.state.locationId
  return { s, play, place }
}

type Stage = ReturnType<typeof stage>
const q = (g: Stage, name: string, ...args: unknown[]) => any(moduleCtx(g.s)).query(name, ...args)
const spent = (g: Stage) => 30000 - (q(g, 'economy.balance') as number)

const spend = (amount: number, what: string, category?: string, to?: string) => c('spend', { amount, what, ...(category ? { category } : {}), ...(to ? { to } : {}) })
const course = (g: Stage, paid = 300) => c('record_course', { name: '素描入門', status: 'taking', said: '我報名', place: g.place, paid })

/** 兩兩不同的排法 */
const orders = <T>(x: T[]): T[][] => (x.length < 2 ? [x] : x.flatMap((head, i) => orders([...x.slice(0, i), ...x.slice(i + 1)]).map((tail) => [head, ...tail])))

// 使用者決定 2026-12-24：同一輪裡花費和決定扣的同金額就是同一筆，不看名目與付給誰（吃的與交通除外）；一筆扣款抵一筆
describe('AI-92 同一輪同價：決定扣的抵掉一筆花費', () => {
  const kit = (to: string | undefined = '樓下美術社') => spend(300, '買素描畫具套組', '購物', to)
  const tuition = spend(300, '素描入門課學費', '教育', '溫老師')

  it('課程：同一批只另外送了畫具，兩種順序都只扣一次', async () => {
    for (const to of ['樓下美術社', undefined]) {
      for (const at of [0, 1]) {
        const g = stage()
        const x = [course(g), kit(to)]
        await g.play('我報名素描課，再去買畫具', { extraction: at ? x.reverse() : x })
        expect(spent(g), `${to} ${at}`).toBe(300)
      }
    }
  })

  it('課程：學費與畫具都送了，任何順序都是兩筆', async () => {
    for (const at of orders([0, 1, 2])) {
      const g = stage()
      const x = [course(g), tuition, kit()]
      await g.play('我報名素描課，再去買畫具', { extraction: at.map((i) => x[i]) })
      expect(spent(g), at.join('')).toBe(600)
      eachBranchReplays(g.s)
    }
  })

  it('課程：學費換個說法重記照樣只扣一次', async () => {
    for (const again of [tuition, spend(300, '素描入門', '娛樂'), spend(300, '報名費', '教育'), spend(300, '課程費用', '娛樂')]) {
      const g = stage()
      await g.play('我報名素描課', { extraction: [course(g), again] })
      expect(spent(g), JSON.stringify(again)).toBe(300)
    }
  })

  it('療程：在別家買同價的東西也抵掉（真的是兩件的按補記）', async () => {
    const g = stage()
    await g.play('就做這個，做完再去買貼片', {
      extraction: [c('record_treatment', { name: '鼻型微調', status: 'accepted', said: '就做這個', price: 2000, paid: 500 }), spend(500, '鼻型矯正貼', '購物', '藥妝店')],
    })
    expect(spent(g)).toBe(500)
  })

  it('商店（系統扣款）：之後同一輪同金額的花費抵一次，再下一筆照扣', () => {
    const g = stage()
    const send = (source: string, id: string, type: string, params: Record<string, unknown>) => resolveCommands(g.s, [any({ id, source, tier: 2, type, params })], { ambient: false })
    send('system', 'buy', 'charge', { amount: 300, what: '素描本', category: '購物', to: '樓下美術社' })
    send('extraction', 'x1', 'spend', { amount: 300, what: '素描課學費', category: '教育', to: '溫老師' })
    expect(spent(g)).toBe(300)
    send('extraction', 'x2', 'spend', { amount: 300, what: '買素描本', category: '購物' })
    expect(spent(g)).toBe(600)
  })

  it('大額：同一批兩筆名目不同的各扣各的；有幾個字一樣、分不出來的只扣一次，標一行可以補記（ADR 0068）', async () => {
    const g = stage()
    await g.play('做事', { extraction: [spend(5000, '素描課學費', '教育'), spend(5000, '鋼琴', '購物')] })
    expect(g.s.state.pending).toHaveLength(0)
    expect(spent(g)).toBe(10000)
    const h = stage()
    const r = await h.play('做事', { extraction: [spend(5000, '素描課學費', '教育'), spend(5000, '素描畫具', '購物')] })
    expect(spent(h)).toBe(5000)
    expect(r.changes.filter((x) => x.kind === 'rejected')).toMatchObject([{ again: true }])
  })

  it('大額：同一批同一件寫兩次只扣一次', async () => {
    const g = stage()
    await g.play('做事', { extraction: [spend(5000, '相機', '購物'), spend(5000, '買相機', '購物')] })
    expect(g.s.state.pending).toHaveLength(0)
    expect(spent(g)).toBe(5000)
  })
})

describe('AI-91 先給押金再簽約，總共只付一次', () => {
  const offer = () => {
    const g = stage({ lease: [2900, 2900] })
    resolveCommands(g.s, [any({ id: 'u.offer', tier: 2, source: 'system', type: 'offer_contract', params: { template: 't_room', party: '蔣先生' } })], { ambient: false })
    expect(q(g, 'contract.offers')).toHaveLength(1)
    return g
  }
  const SIGN = c('sign_contract', { offer: '小套房租約' })
  const DEPOSIT = spend(2900, '支付 2106 房的押金', '住房', '蔣姓房東')

  it('同一輪：付押金與簽約，兩種順序都只扣簽約那兩筆', async () => {
    for (const at of [0, 1]) {
      const g = offer()
      const x = [DEPOSIT, SIGN]
      await g.play('先把押金給房東，然後簽約。', { intent: at ? x.reverse() : x })
      expect(q(g, 'contract.offers'), String(at)).toHaveLength(0)
      expect(spent(g), String(at)).toBe(5800)
      eachBranchReplays(g.s)
    }
  })

  it('前一輪先給押金：不扣、說簽約時一起付、不替玩家簽；下一輪簽約才扣', async () => {
    const g = offer()
    const r = await g.play('先把押金給房東。', { intent: [DEPOSIT], extraction: [DEPOSIT] })
    expect(spent(g)).toBe(0)
    expect(r.rejected.join('\n')).toContain('簽約時一起付')
    expect(q(g, 'contract.offers')).toHaveLength(1)
    await g.play('簽約。', { intent: [SIGN] })
    expect(spent(g)).toBe(5800)
  })

  it('說法是預付、合計也一樣', async () => {
    for (const what of [spend(2900, '預付首月房租'), spend(5800, '押金和首月租金')]) {
      const g = offer()
      await g.play('先付錢。', { intent: [what] })
      expect(spent(g)).toBe(0)
    }
  })

  it('沒有邀約、金額對不上、不是押金的照扣', async () => {
    const none = stage({ lease: [2900, 2900] })
    await none.play('付押金', { intent: [DEPOSIT] })
    expect(spent(none)).toBe(2900)
    const g = offer()
    await g.play('花錢', { intent: [spend(2900, '檯燈', '購物'), spend(500, '房卡押金')] })
    expect(spent(g)).toBe(3400)
  })

  it('簽約那一輪另外寫了同價的花費：和押金當成同一筆', async () => {
    const g = offer()
    const r = await g.play('簽約，再去買家具。', { intent: [SIGN, spend(2900, '套房的書櫃', '購物', '家具行')] })
    expect(spent(g)).toBe(5800)
    expect(r.changes).toContainEqual(expect.objectContaining({ again: true, text: expect.stringContaining('套房的書櫃 ¥2,900') }))
  })
})
