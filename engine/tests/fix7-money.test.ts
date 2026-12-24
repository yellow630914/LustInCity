// AI-102：租約的預付月份照扣款日算，不少扣也不提早扣。AI-104：邀約裡沒有的不送簽約。AI-105：帳上沒有欠款的還錢照樣扣。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { MINUTES_PER_DAY, calendarDate } from '../src/kernel'
import { contractModule } from '../src/modules/common/contract'
import { economyModule } from '../src/modules/common/economy'
import { nextDue, type Schedule } from '../src/modules/common/economy/rules'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { loadWorld } from '../src/world/load'
import { lustincity } from '../src/worlds'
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

const LEASE = {
  id: 't_room',
  kind: 'lease',
  title: '小套房租約',
  clauses: [{ number: '1.1', type: 'rent', text: '月租 {amount} 元，先付 {prepay} 個月', params: { amount: 2900, prepay: 1 } }],
}

function stage(o: { debts?: unknown[]; bills?: boolean } = {}) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.modules = { ...x.modules, economy: ECONOMY, contract: { templates: [LEASE] } }
    const accounts = [
      { id: 'bank', name: '銀行卡', kind: 'bank', balance: 30000 },
      { id: 'wallet', name: '錢包', kind: 'wallet', balance: 10000 },
    ]
    x.start.modules = { ...x.start.modules, economy: { accounts, expenses: [], debts: o.debts ?? [], lifestyle: { food: 'free' } } }
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她照著話做了。',
      extraction: () => JSON.stringify({ narrativeLine: '做了一件事', facts: [], commands: next.extraction.splice(0) }),
    },
    [economyModule, contractModule as GameModule] as GameModule[],
    { world },
  )
  const play = (input: string, p: { intent?: unknown[]; extraction?: unknown[] } = {}) => {
    next.intent = [...(p.intent ?? [])]
    next.extraction = [...(p.extraction ?? [])]
    return runTurn(s, input)
  }
  const send = (source: string, type: string, params: Record<string, unknown>) =>
    resolveCommands(s, [any({ id: `t.${type}.${s.state.events.length}`, tier: s.kernel.command(type)!.tier, source, type, params })], { ambient: true })
  const eco = () => any(s.state.modules.economy)
  const balance = (id: string) => eco().accounts.find((a: any) => a.id === id).balance as number
  const spent = () => 40000 - balance('bank') - balance('wallet')
  return { s, fake, play, send, eco, balance, spent }
}

describe('AI-102 預付的月份之後，第一次扣租在下一個該扣的扣款日', () => {
  const cal = any(loadWorld(lustincity.packs as any).world).calendar
  const first = Math.floor(540 / MINUTES_PER_DAY)

  it('三年裡任何一天簽、預付 1–3、6、12 個月：不少扣、不提早（含 28、30、31 天與閏年的 2 月、月底簽約）', () => {
    const wrong: string[] = []
    for (let d = first; d < first + 365 * 3; d++) {
      const signedAt = d * MINUTES_PER_DAY + 9 * 60 + 5
      const dueDay = calendarDate(cal, signedAt)!.day!
      const plain: Schedule = { every: 'month', dueDay, since: signedAt }
      for (const prepay of [1, 2, 3, 6, 12]) {
        let want = signedAt
        for (let i = 0; i < prepay; i++) want = nextDue(cal, plain, want)!
        // 合約寫的開始時間（舊存檔存的也是這個）
        const got = nextDue(cal, { ...plain, start: signedAt + prepay * 30 * MINUTES_PER_DAY }, signedAt)
        if (got !== want) wrong.push(`${calendarDate(cal, signedAt)!.label} 預付 ${prepay}：要 ${calendarDate(cal, want!)!.label}，實際 ${calendarDate(cal, got!)!.label}`)
      }
    }
    expect(wrong.slice(0, 8)).toEqual([])
  })

  it('9/1 簽、預付一個月：9 月不扣，10/1、11/1 各扣一次', () => {
    const g = stage()
    const { s, send, eco } = g
    expect(send('system', 'offer_contract', { template: 't_room', party: '房東', partyName: '房東' }).rejected).toEqual([])
    const offer = any(s.state.modules.contract).offers[0]
    s.state.time = 9 * 60 + 5
    expect(send('ui', 'sign_contract', { offer: offer.id }).rejected).toEqual([])
    const charged = () => eco().ledger.filter((t: any) => t.category === '租金').map((t: any) => calendarDate(s.world.calendar, t.at)!.label)
    const days = (n: number) => {
      for (let i = 0; i < n; i++) expect(send('ui', 'wait', { minutes: MINUTES_PER_DAY }).rejected).toEqual([])
    }
    days(29)
    expect(charged()).toEqual([])
    days(2)
    expect(charged()).toHaveLength(1)
    days(31)
    expect(charged()).toHaveLength(2)
  })

  it('世界資料的租約條文不寫「月底」：實際是簽約那一天扣', () => {
    const data = JSON.stringify(any(loadWorld(lustincity.packs as any).world.modules).contract)
    expect(data).not.toContain('月底')
  })
})

describe('AI-104 邀約裡沒有的不送簽約', () => {
  it('意圖解析的合約說明帶那一句（白箱量過的原文）', async () => {
    const g = stage()
    g.send('system', 'offer_contract', { template: 't_room', party: '房東', partyName: '房東' })
    await g.play('好，我簽。')
    const call = g.fake.calls.filter((x) => x.task === 'intent').at(-1)!
    expect(`${call.system}\n${call.user}`).toContain('狀態區「邀約」裡沒有的，不要送 sign_contract；正文裡談好的借錢，玩家說要簽、要借時照借錢的指令送。只是看房、問價')
  })
})

const repay = (amount?: number, debt = '沈曼琳', more: Record<string, unknown> = {}) => c('repay', { debt, ...(amount === undefined ? {} : { amount }), ...more })

const spendBack = (amount: number, what = '還沈曼琳', to?: string) => c('spend', { amount, what, ...(to ? { to } : {}) })

describe('AI-105 說明讓沒有欠款的還錢用 spend', () => {
  it('意圖的 repay 說明與萃取的經濟段是白箱試過的原文', async () => {
    const g = stage()
    await g.play('我把錢還給沈曼琳')
    const sent = (task: string) => {
      const call = g.fake.calls.filter((x) => x.task === task).at(-1)!
      return `${call.system}\n${call.user}`
    }
    expect(sent('intent')).toContain('還狀態區「欠款」裡有的那筆、付尾款（欠人、欠店家的都算；還清或還一部分）；「欠款」裡沒有、玩家說要還的，照他說的金額用 spend，what 寫「還〈名字〉」')
    expect(sent('extraction')).toContain('主角還別人：狀態區「欠款」有這筆用 repay，沒有的用 spend，what 寫「還〈名字〉」；')
  })

  it('意圖先扣、萃取又寫「還沈曼琳」同金額：只扣一次（有沒有寫付給誰都一樣）', async () => {
    for (const a of [undefined, '沈曼琳']) {
      for (const b of [undefined, '沈曼琳']) {
        const g = stage()
        await g.play('我把五百還給沈曼琳', { intent: [spendBack(500, '還沈曼琳', a)], extraction: [spendBack(500, '還沈曼琳', b)] })
        expect(g.spent(), `${a} ${b}`).toBe(500)
      }
    }
    const g = stage()
    await g.play('我把五百還給沈曼琳', { intent: [spendBack(500, '還沈曼琳的錢')], extraction: [spendBack(500, '還沈曼琳 500')] })
    expect(g.spent()).toBe(500)
  })

  it('帳上原本有欠款、意圖還清了，萃取看不到欠款改用 spend 寫：只扣一次', async () => {
    const g = stage({ debts: [{ creditor: '沈曼琳', amount: 500 }] })
    await g.play('我把五百還給沈曼琳', { intent: [repay(500)], extraction: [spendBack(500)] })
    expect(g.spent()).toBe(500)
    expect(g.eco().debts).toEqual([])
  })

  it('別人、別的金額、別的輪次、不是還錢的花費：照記', async () => {
    const g = stage()
    await g.play('我把五百還給沈曼琳', { intent: [spendBack(500)], extraction: [spendBack(200), spendBack(500, '還王房東'), c('spend', { amount: 500, what: '買外套' })] })
    expect(g.spent()).toBe(1700)
    await g.play('又還了她一次', { extraction: [spendBack(500)] })
    expect(g.spent()).toBe(2200)
  })

  it('大額：玩家這一輪還過了，萃取再寫不出確認卡', async () => {
    const g = stage()
    await g.play('我把五千還給沈曼琳', { intent: [spendBack(5000)], extraction: [spendBack(5000, '還沈曼琳的錢')] })
    expect(g.spent()).toBe(5000)
    expect(g.s.state.pending).toEqual([])
  })
})

describe('AI-105 帳上沒有欠款的「還錢」照樣扣，記成付款', () => {
  it('意圖與萃取都一樣：扣一次，寫「還〈名字〉的錢」、記對方；沒寫帳戶從銀行卡', async () => {
    for (const where of ['intent', 'extraction'] as const) {
      const g = stage()
      const r = await g.play('我把上次欠沈曼琳的五百還給她', { [where]: [repay(500)] })
      expect(g.spent(), where).toBe(500)
      expect(g.balance('bank'), where).toBe(29500)
      expect(g.eco().ledger.at(-1), where).toMatchObject({ amount: -500, what: '還沈曼琳的錢', party: 'mate_shen' })
      expect(r.rejected).toEqual([])
      eachBranchReplays(g.s)
    }
    const g = stage()
    await g.play('用錢包還她', { intent: [repay(500, '沈曼琳', { account: 'wallet' })] })
    expect(g.balance('wallet')).toBe(9500)
  })

  it('意圖與萃取各寫一次、同一批寫兩次、意圖改用 spend 寫：都只扣一次', async () => {
    const cases: { intent?: unknown[]; extraction?: unknown[] }[] = [
      { intent: [repay(500)], extraction: [repay(500)] },
      { extraction: [repay(500), repay(500)] },
      { intent: [c('spend', { amount: 500, what: '還沈曼琳的錢' })], extraction: [repay(500)] },
    ]
    for (const [i, x] of cases.entries()) {
      const g = stage()
      await g.play('我把五百還給沈曼琳', x)
      expect(g.spent(), String(i)).toBe(500)
    }
  })

  it('判定摘要寫成「花了」：萃取照說明不會再送', async () => {
    const g = stage()
    const r = await g.play('我把五百還給沈曼琳', { intent: [repay(500)] })
    expect(r.brief.facts.join()).toContain('花了 ¥500（還沈曼琳的錢）')
  })

  it('帳上有欠款：照原本還欠款；剛還清、萃取又寫一次，不會再扣一次', async () => {
    const g = stage({ debts: [{ creditor: '沈曼琳', amount: 500 }] })
    await g.play('我把五百還給沈曼琳', { intent: [repay(500)], extraction: [repay(500)] })
    expect(g.spent()).toBe(500)
    expect(g.eco().debts).toEqual([])
    expect(g.eco().ledger.filter((t: any) => t.category !== '收入')).toHaveLength(1)
    // 下一輪又還一次（帳上已經沒有）：是新的一筆
    await g.play('再給沈曼琳兩百', { intent: [repay(200)] })
    expect(g.spent()).toBe(700)
  })

  it('這一輪還過同一個人（金額寫法不同）也不再扣', async () => {
    const g = stage({ debts: [{ creditor: '沈曼琳', amount: 500 }] })
    await g.play('我把錢還給沈曼琳', { intent: [repay(500)], extraction: [repay(550)] })
    expect(g.spent()).toBe(500)
  })

  it('不轉的情況照原本拒絕：沒寫金額、沒寫對象、欠款 id、對得到待付帳單', async () => {
    const g = stage()
    g.eco().bills.push({ id: 'b9', name: '水電費', amount: 200, due: g.s.state.time })
    for (const p of [repay(undefined), repay(500, ''), repay(500, 'debt7'), repay(500, 'debt_s1'), repay(200, '水電費'), repay(200, 'b9')]) {
      const r = g.send('intent', 'repay', p.params)
      expect(r.rejected.join(), JSON.stringify(p.params)).toContain('沒有這筆欠款')
    }
    expect(g.spent()).toBe(0)
  })

  it('大額：萃取寫的、玩家自己說的都直接扣，不出卡（ADR 0068）', async () => {
    const told = stage()
    await told.play('聊天', { extraction: [repay(5000)] })
    expect(told.spent()).toBe(5000)
    expect(told.s.state.pending).toHaveLength(0)
    const said = stage()
    await said.play('我把五千還給沈曼琳', { intent: [repay(5000)] })
    expect(said.spent()).toBe(5000)
  })

  it('試算和送出一致：帳上沒有的債主可以送', () => {
    const g = stage()
    expect(g.s.kernel.preview(moduleCtx(g.s), { type: 'repay', params: { debt: '沈曼琳', amount: 500 } }, 'intent')).toBeNull()
    expect(g.s.kernel.preview(moduleCtx(g.s), { type: 'repay', params: { debt: '沈曼琳' } }, 'intent')).toContain('沒有這筆欠款')
  })
})
