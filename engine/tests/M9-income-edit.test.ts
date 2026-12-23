// 玩家改過、結束過的固定收入，換一個版本、再記一次之後還是玩家改的，而且只有一筆（ADR 0046 §2、0060；dev/work/M9-reextract.md §2）。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { runInstant } from '../src/pipeline/changes'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { reextractTurn, regenerateTurn, runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any
const ECO = {
  currency: { prefix: '¥', suffix: '' },
  payOrder: ['bank'],
  lifestyle: { food: [{ id: 'plain', name: '日常', monthly: 1500 }] },
  lifestyleNames: { food: '飲食' },
  majorAmount: 3000,
  overdueStress: 0,
  wealthBands: [{ min: 0, label: '普通' }],
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
  payday: 28,
}
const NAME = 'Telegram 收費群'
const ADD = { type: 'add_income', params: { name: NAME, price: 30, count: 40, every: 'month', dueDay: 20, where: 'Telegram' } }

async function stage() {
  let commands: unknown[] = [ADD]
  const world = (w: World): World => any({ ...w, modules: { economy: ECO }, start: { ...w.start, modules: { economy: { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 2800 }], expenses: [], lifestyle: { food: 'plain' } } } } })
  const { session: s } = testSession(
    { intent: '{"commands":[]}', narration: '她開了一個收費群，四十個人付了錢。', extraction: () => JSON.stringify({ narrativeLine: '開了收費群', facts: [], commands }) },
    [economyModule as GameModule],
    { world },
  )
  await runTurn(s, '開一個收費群')
  expect(incomes(s)).toHaveLength(1)
  return { s, says: (...c: unknown[]) => void (commands = c) }
}
const incomes = (s: Session) => (any(moduleCtx(s)).query('economy.incomes') ?? []) as { id: string; name: string; price: number; count: number }[]
const edit = (s: Session, type: string, params: Record<string, unknown> = {}) => expect(runInstant(s, { type, params: { income: incomes(s)[0]!.id, ...params } })).toEqual({ ok: true })

describe('玩家改過的固定收入', () => {
  it('改了人數再重生成，新的正文沒有再記到：那一筆還在，是玩家改的', async () => {
    const { s, says } = await stage()
    edit(s, 'edit_income', { count: 55 })
    says()
    await regenerateTurn(s)
    expect(incomes(s)).toEqual([expect.objectContaining({ name: NAME, price: 30, count: 55 })])
    eachBranchReplays(s)
  })

  it('再記一次又記到同一筆：只有一筆、人數是玩家改的，並告訴玩家', async () => {
    const { s } = await stage()
    edit(s, 'edit_income', { count: 55 })
    const r = await reextractTurn(s)
    expect(incomes(s)).toEqual([expect.objectContaining({ name: NAME, price: 30, count: 55 })])
    expect(r.warnings).toEqual([expect.stringMatching(/^你改過的照你改的留著：/)])
    eachBranchReplays(s)
  })

  it('再記一次沒有動到人數，只改了價錢：價錢照新的，人數照玩家的', async () => {
    const { s, says } = await stage()
    edit(s, 'edit_income', { count: 55 })
    says(ADD, { type: 'set_income', params: { income: NAME, price: 50 } })
    await reextractTurn(s)
    expect(incomes(s)).toEqual([expect.objectContaining({ price: 50, count: 55 })])
    eachBranchReplays(s)
  })

  it('玩家結束的那一筆，再記一次又記到：照樣結束，並告訴玩家', async () => {
    const { s } = await stage()
    edit(s, 'delete_income')
    const r = await reextractTurn(s)
    expect(incomes(s)).toEqual([])
    expect(r.warnings).toEqual([expect.stringMatching(/^你改過的照你改的留著：.*收費群/)])
    eachBranchReplays(s)
  })
})
