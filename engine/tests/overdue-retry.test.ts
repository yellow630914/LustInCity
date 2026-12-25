// 逾期的固定支出與分期帳單（06 章 §2.2）：扣款的帳戶有錢了自動補扣一次；看得到、能撤能退；正文又寫付不重複扣。

import { describe, expect, it } from 'vitest'
import { economyModule } from '../src/modules/common/economy'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const cmd = (type: string, params: Record<string, unknown> = {}) => ({ type, params })
const ECO = { currency: { name: '元', prefix: '¥', suffix: '' }, payday: 28, wealthLabels: [{ min: 0, label: '吃緊' }], lifestyle: { food: [{ id: 'plain', name: '日常', monthly: 0 }] } }

function stage() {
  const next: { extraction: unknown[] } = { extraction: [] }
  const world = (w: World): World =>
    any({
      ...w,
      modules: { economy: ECO },
      start: {
        ...w.start,
        time: 9 * 60,
        modules: {
          economy: {
            accounts: [
              { id: 'cash', name: '現金', kind: 'cash', balance: 10_000 },
              { id: 'bank', name: '銀行卡', kind: 'bank', balance: 0 },
            ],
            expenses: [],
            lifestyle: { food: 'plain' },
          },
        },
      },
    })
  const { session: s, fake } = testSession(
    { intent: () => JSON.stringify({ commands: [] }), narration: '她照自己的步調過了這段時間。', extraction: () => JSON.stringify({ narrativeLine: '過了一段時間', facts: [], commands: next.extraction.splice(0) }) },
    [economyModule],
    { world },
  )
  const ui = (commands: unknown[]) => runTurn(s, '過日子', { commands: any(commands) })
  const told = (...commands: unknown[]) => {
    next.extraction = commands
    return runTurn(s, '聊天')
  }
  const eco = () => any(s.state.modules.economy)
  const bal = (id = 'bank') => eco().accounts.find((a: any) => a.id === id).balance as number
  const days = (n: number) => ui([cmd('wait', { minutes: n * 1440, activity: '過日子' })])
  /** 銀行卡空的，過到手機費逾期 */
  const overdue = async (amount = 60, name = '手機費') => {
    await told(cmd('add_expense', { name, amount, every: 'month', dueDay: 15, account: 'bank' }))
    for (let i = 0; i < 20 && !eco().bills.length; i++) await days(1)
    expect(eco().bills).toEqual([expect.objectContaining({ name, amount, account: 'bank' })])
  }
  const fund = (amount: number) => ui([cmd('transfer', { from: 'cash', to: 'bank', amount })])
  const lines = () => turnChanges(s).filter((l) => l.text.startsWith('補扣'))
  const check = () => {
    eachBranchReplays(s)
    saveAndLoad(s)
  }
  return { s, fake, ui, told, eco, bal, days, overdue, fund, lines, check }
}

describe('逾期的固定支出自動補扣', () => {
  it('帳戶有錢了隔天補扣一次，變化清單看得到；只從原本的帳戶', async () => {
    const g = stage()
    await g.overdue()
    await g.days(3)
    // 現金夠也不動
    expect(g.eco().bills).toHaveLength(1)
    await g.fund(100)
    await g.days(1)
    expect(g.eco().bills).toEqual([])
    expect(g.bal()).toBe(40)
    expect(g.lines().map((l) => l.text)).toEqual(['補扣逾期的手機費 ¥60，從銀行卡付'])
    g.check()
  })

  it('不夠扣先等；房租這種大筆一樣', async () => {
    const g = stage()
    await g.overdue(2500, '房租')
    await g.fund(2000)
    await g.days(2)
    expect(g.eco().bills).toHaveLength(1)
    await g.fund(500)
    await g.days(1)
    expect(g.eco().bills).toEqual([])
    g.check()
  })

  it('撤銷補扣：帳單回來、不再自動扣；退掉：只退錢', async () => {
    for (const how of ['undo', 'refund']) {
      const g = stage()
      await g.overdue()
      await g.fund(1000)
      await g.days(1)
      if (how === 'undo') expect(undoChange(g.s, g.lines()[0]!.eventId).ok).toBe(true)
      else expect(runInstant(g.s, { type: 'refund_tx', params: { tx: g.eco().ledger.at(-1).id } }).ok).toBe(true)
      await g.days(5)
      expect(g.bal()).toBe(1000)
      expect(g.eco().bills).toHaveLength(how === 'undo' ? 1 : 0)
      g.check()
    }
  })

  it('補扣之前正文寫付了：就是付那一張，不會再扣', async () => {
    const g = stage()
    await g.overdue()
    await g.fund(1000)
    await g.told(cmd('spend', { amount: 60, what: '手機費', account: 'bank' }))
    expect(g.eco().bills).toEqual([])
    expect(g.bal()).toBe(940)
    await g.days(3)
    expect(g.bal()).toBe(940)
    g.check()
  })

  it('補扣之後正文又寫付了：不扣', async () => {
    const g = stage()
    await g.overdue()
    await g.fund(1000)
    await g.days(1)
    const r = await g.told(cmd('spend', { amount: 60, what: '手機費', account: 'bank' }))
    expect(JSON.stringify(r)).toContain('已經扣過了')
    expect(g.bal()).toBe(940)
    g.check()
  })

  it('分期的逾期帳單同一套：補扣就是還那一期，正文又寫還錢不扣', async () => {
    const g = stage()
    await g.told(cmd('owe', { to: '手機行', amount: 900, what: '手機分期', via: 'bank', per: 300, times: 3 }))
    for (let i = 0; i < 40 && !g.eco().bills.length; i++) await g.days(1)
    await g.fund(1000)
    await g.days(1)
    expect(g.eco().bills).toEqual([])
    expect(g.eco().debts[0].amount).toBe(600)
    expect(g.lines().map((l) => l.text)).toEqual(['補扣逾期的手機行分期 ¥300（還欠 ¥600），從銀行卡付'])
    await g.told(cmd('repay', { debt: '手機行', amount: 300, account: 'bank' }))
    expect(g.eco().debts[0].amount).toBe(600)
    g.check()
  })

  it('撤銷分期的補扣：欠款與帳單回來、不再自動扣', async () => {
    const g = stage()
    await g.told(cmd('owe', { to: '手機行', amount: 900, what: '手機分期', via: 'bank', per: 300, times: 3 }))
    for (let i = 0; i < 40 && !g.eco().bills.length; i++) await g.days(1)
    await g.fund(1000)
    await g.days(1)
    expect(undoChange(g.s, g.lines()[0]!.eventId).ok).toBe(true)
    await g.days(3)
    expect(g.eco().debts[0].amount).toBe(900)
    expect(g.eco().bills).toEqual([expect.objectContaining({ amount: 300 })])
    expect(g.eco().bills[0].account).toBeUndefined()
    g.check()
  })
})

describe('帳戶那一行', () => {
  it('給正文的寫明是本輪收付後的數字；意圖解析與萃取照舊（AI-59）', async () => {
    const g = stage()
    await g.told()
    const line = (task: string) => g.fake.calls.filter((c) => c.task === task).at(-1)!.user
    expect(line('narration')).toContain('錢（本輪收付後）：')
    expect(line('extraction')).toContain('錢：')
    expect(line('extraction')).not.toContain('本輪收付後')
  })
})
