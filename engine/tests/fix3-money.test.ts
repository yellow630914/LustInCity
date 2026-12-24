// 療程與課程的付款帳戶（dev/bugs/2026-12-24-AI-90.md）：正文寫付現金、掃碼、刷卡時扣對帳戶。測試自己帶經濟與療程的資料。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { coursesModule } from '../src/modules/common/courses'
import { economyModule } from '../src/modules/common/economy'
import { treatmentModule } from '../src/modules/common/treatment'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn, type TurnResult } from '../src/pipeline/turn'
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
  majorAmount: 30000,
  overdueStress: 10,
  wealthBands: [{ min: 0, label: '身無分文' }],
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
}

function stage() {
  const next: { extraction: unknown[] } = { extraction: [] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.modules = { ...x.modules, economy: ECONOMY, treatment: { clinics: { [x.start.locationId]: { prices: [100, 30000] } } } }
    const accounts = [
      { id: 'cash', name: '現金', kind: 'cash', balance: 1000 },
      { id: 'wallet', name: '微信', kind: 'wallet', balance: 1000 },
      { id: 'bank', name: '銀行卡', kind: 'bank', balance: 10000 },
    ]
    x.start.modules = { ...x.start.modules, economy: { accounts, expenses: [], debts: [], lifestyle: { food: 'free' } } }
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: [] }),
      narration: '她照著話做了。',
      extraction: () => JSON.stringify({ narrativeLine: '做了一件事', facts: [], commands: next.extraction.splice(0) }),
    },
    [economyModule, treatmentModule, coursesModule] as GameModule[],
    { world },
  )
  const play = (input: string, extraction: unknown[] = []): Promise<TurnResult> => {
    next.extraction = [...extraction]
    return runTurn(s, input)
  }
  const prompt = (task: string) => {
    const x = fake.calls.filter((y) => y.task === task).at(-1)!
    return `${x.system}\n${x.user}`
  }
  return { s, play, prompt }
}

const balances = (s: Session) => Object.fromEntries((any(moduleCtx(s)).query('economy.accounts') as any[]).map((a) => [a.id, a.balance]))
const START = { cash: 1000, wallet: 1000, bank: 10000 }

const treat = (account?: string, paid = 500) => c('record_treatment', { name: '鼻型微調', status: 'accepted', said: '就做這個', price: 2000, paid, ...(account ? { account } : {}) })
const course = (account?: string, paid = 500) => c('record_course', { name: '素描課', status: 'taking', said: '我報名', paid, ...(account ? { account } : {}) })

const CASES = [
  ['療程', treat, '就做這個'],
  ['課程', course, '我報名'],
] as const

describe('AI-90 療程與課程照正文寫的帳戶扣', () => {
  for (const [label, record, said] of CASES) {
    it(`${label}：付現金、掃碼、刷卡各扣各的（帳戶寫 id 或名稱都行）`, async () => {
      for (const [account, expected] of [
        ['cash', { ...START, cash: 500 }],
        ['微信', { ...START, wallet: 500 }],
        ['bank', { ...START, bank: 9500 }],
      ] as const) {
        const { s, play } = stage()
        await play(said, [record(account)])
        expect(balances(s), account).toEqual(expected)
        eachBranchReplays(s)
      }
    })

    it(`${label}：沒寫或寫了沒有的帳戶照扣款順序；寫的帳戶不夠，剩下的從別的帳戶付`, async () => {
      for (const account of [undefined, '支票']) {
        const { s, play } = stage()
        await play(said, [record(account)])
        expect(balances(s), String(account)).toEqual({ ...START, wallet: 500 })
      }
      const { s, play } = stage()
      const r = await play(said, [record('cash', 1500)])
      expect(balances(s)).toEqual({ ...START, cash: 0, wallet: 500 })
      expect(r.changes.map((x) => x.text).join('\n')).toContain('從現金、微信付')
    })

    it(`${label}：同一批又送一次 spend，只扣一次`, async () => {
      const { s, play } = stage()
      await play(said, [c('spend', { amount: 500, what: '付款', account: 'cash' }), record('cash')])
      expect(balances(s)).toEqual({ ...START, cash: 500 })
    })
  }

  it('萃取說明：療程與課程寫明怎麼付的寫在 account，付現金尤其要寫', async () => {
    const { play, prompt } = stage()
    // 清單上有一門課之後，課程的說明才會出現
    await play('看看', [c('record_course', { name: '素描課', status: 'proposed' })])
    await play('看看')
    const text = prompt('extraction')
    expect(text.match(/怎麼付的寫在 account/g)).toHaveLength(2)
  })

  it('房租、水電這類帳單用 spend 記時，說明要它填銀行卡（不照類別的文字猜）', async () => {
    const { s, play, prompt } = stage()
    await play('看看')
    for (const task of ['intent', 'extraction']) expect(prompt(task), task).toContain('房租水電走銀行卡')
    await play('交房租', [c('spend', { amount: 500, what: '房租', category: '房租' })])
    expect(balances(s)).toEqual({ ...START, wallet: 500 })
  })
})

describe('AI-87 大額花費與還款不出卡（ADR 0068）', () => {
  it('付不起記成沒有付成、通知；錢不扣，欠款照舊', async () => {
    const { s, play } = stage()
    const before = balances(s)
    const r = await play('看看', [c('spend', { amount: 40000, what: '相機', category: '購物' })])
    expect(s.state.pending).toHaveLength(0)
    expect(balances(s)).toEqual(before)
    expect(r.changes.flatMap((x) => (x.notice ? [x.notice] : [])).join()).toContain('沒有付成')
    await play('欠了阿明', [c('owe', { to: '阿明', amount: 40000, what: '周轉' })])
    const paid = await play('還他', [c('repay', { debt: '阿明', amount: 40000 })])
    expect(s.state.pending).toHaveLength(0)
    expect(balances(s)).toEqual(before)
    expect((moduleCtx(s) as any).query('economy.debts')).toMatchObject([{ amount: 40000 }])
    expect(paid.changes.flatMap((x) => (x.notice ? [x.notice] : [])).join()).toContain('沒有付成')
  })
})
