// 商店購買的付款帳戶（dev/bugs/2026-12-24-AI-90.md）：玩家自己說付現金、掃碼、刷卡時扣對帳戶；沒說與介面按鈕照扣款順序。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { hoursModule } from '../src/modules/common/hours'
import { inventoryModule } from '../src/modules/common/inventory'
import { shopModule } from '../src/modules/common/shop'
import { runStaged } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any
const c = (type: string, params: Record<string, unknown> = {}) => ({ type, params })

const SHOP = {
  shops: { t_net: { name: '測試網購', goods: [{ name: '補光燈', price: 500, kind: '其他' }] } },
  openTags: ['商店'],
  maxGoods: 3,
  haggle: { chance: 1 },
  delivery: { pickup: 'old_compound' },
}

function stage() {
  const next = { intent: [] as unknown[] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.modules = { ...x.modules, shop: SHOP }
    const accounts = [
      { id: 'cash', name: '現金', kind: 'cash', balance: 1000 },
      { id: 'wallet', name: '微信', kind: 'wallet', balance: 1000 },
      { id: 'bank', name: '銀行卡', kind: 'bank', balance: 10000 },
    ]
    x.start.modules = { ...x.start.modules, economy: { ...x.start.modules.economy, accounts, expenses: [], debts: [] } }
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她下了單。',
      extraction: JSON.stringify({ narrativeLine: '買了東西', facts: [], commands: [] }),
    },
    [economyModule, inventoryModule, hoursModule, shopModule] as GameModule[],
    { world },
  )
  const play = (input: string, intent: unknown[] = []) => {
    next.intent = [...intent]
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
const buy = (account?: string) => c('buy', { shop: 't_net', item: '補光燈', ...(account ? { account } : {}) })

describe('AI-90 商店購買照玩家說的帳戶扣', () => {
  it('付現金、掃碼、刷卡各扣各的；沒說或寫了沒有的帳戶照扣款順序', async () => {
    for (const [account, expected] of [
      ['cash', { ...START, cash: 500 }],
      ['bank', { ...START, bank: 9500 }],
      ['微信', { ...START, wallet: 500 }],
      [undefined, { ...START, wallet: 500 }],
      ['支票', { ...START, wallet: 500 }],
    ] as const) {
      const { s, play } = stage()
      const r = await play('買補光燈', [buy(account)])
      expect(r.rejected, String(account)).toEqual([])
      expect(balances(s), String(account)).toEqual(expected)
      eachBranchReplays(s)
    }
  })

  it('指定的帳戶不夠：剩下的從別的帳戶付', async () => {
    const { s, play } = stage()
    await play('用現金買三個', [c('buy', { shop: 't_net', item: '補光燈', quantity: 3, account: 'cash' })])
    expect(balances(s)).toEqual({ ...START, cash: 0, wallet: 500 })
  })

  it('意圖解析的說明寫明要填帳戶', async () => {
    const { play, prompt } = stage()
    await play('看看')
    expect(prompt('intent')).toContain('玩家說付現金、掃碼、刷卡、轉帳的一定要填')
  })

  it('介面按鈕購買照平常的順序', async () => {
    const { s } = stage()
    await runStaged(s, '', [{ label: '買：補光燈', command: { type: 'buy', params: { shop: 't_net', item: '補光燈' } } }])
    expect(balances(s)).toEqual({ ...START, wallet: 500 })
  })
})
