// 分次做的療程（套餐）：正文做完一次記一次（次數、日期），回頭提到不再記、不重複扣錢，下次時間排進行事曆。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { treatmentModule } from '../src/modules/common/treatment'
import { turnChanges, undoChange } from '../src/pipeline/changes'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60
const PACK = '皮膚管理十二次套餐'

function stage() {
  const next: { extraction: unknown[]; intent: unknown[]; minutes: number } = { extraction: [], intent: [], minutes: 0 }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.modules = {
      ...x.modules,
      treatment: { clinics: { [x.start.locationId]: { prices: [100, 30000] } } },
      economy: { currency: { prefix: '¥', suffix: '' }, payOrder: ['bank'], lifestyle: { food: [{ id: 'free', name: '不花錢', monthly: 0 }] }, lifestyleNames: { food: '飲食' }, majorAmount: 100000, overdueStress: 10, wealthBands: [{ min: 0, label: '身無分文' }], personalLoan: { minScore: -20, yuanPerPoint: 100 }, billLookaheadDays: 7 },
    }
    x.start.modules = { ...x.start.modules, economy: { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 10000 }], expenses: [], lifestyle: { food: 'free' } } }
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她在診間裡坐著，把話聽完。',
      extraction: () => JSON.stringify({ narrativeLine: '做完保養', facts: [], ...(next.minutes ? { scene: { minutes: next.minutes } } : {}), commands: next.extraction.splice(0) }),
      summarization: '{"parts":[]}',
    },
    [economyModule as GameModule, treatmentModule],
    { world },
  )
  // days：先過幾天（時間在指令之後才走，所以另跑一輪）
  const play = async (extraction: unknown[], days = 0, intent: unknown[] = []) => {
    if (days) {
      next.minutes = days * DAY
      await runTurn(s, '嗯')
      next.minutes = 0
    }
    next.extraction = [...extraction]
    next.intent = [...intent]
    await runTurn(s, '嗯')
  }
  return { s, fake, play }
}

const rec = (params: Record<string, unknown>) => ({ type: 'record_treatment', params })
const card = (s: Session) => (any(moduleCtx(s)).query('treatment.items') as any[])[0]
const count = (s: Session) => any(moduleCtx(s)).query('treatment.items').length as number
const balance = (s: Session) => any(s.state.modules.economy).accounts[0].balance as number
const visits = (s: Session) => (any(moduleCtx(s)).query('core.calendar.entries') as any[]).filter((e) => e.title?.startsWith('回診'))
const lines = (s: Session) => turnChanges(s).map((l) => l.text)
const day = (t: number) => Math.floor(t / DAY)

/** 第一次做完（套餐付清） */
async function first(times: number | undefined = 12) {
  const x = stage()
  await x.play([rec({ name: PACK, status: 'proposed', effect: '膚質均勻透亮', parts: ['skin'], price: 3800, ...(times ? { times } : {}) })])
  await x.play([rec({ id: card(x.s).id, status: 'accepted', start: 0, paid: 3800, account: 'bank' })])
  return { ...x, id: card(x.s).id as string }
}

describe('分次做的療程', () => {
  it('第一次記在套餐上；清單寫做了幾次，不寫「做完了」', async () => {
    const { s, play, fake } = await first()
    expect(card(s).log).toMatchObject([{ n: 1 }])
    expect(balance(s)).toBe(6200)
    await play([], 3)
    fake.calls.length = 0
    await play([])
    const prompt = fake.calls.filter((k) => k.task === 'extraction').map((k) => `${k.system}\n${k.user}`).join()
    expect(prompt).toContain(`${PACK}（已做 1／12 次，上次 3 天前）`)
    expect(prompt).not.toContain(`${PACK}（做完了）`)
  })

  it('第二次做完記一次（次數、日期）、下次時間排進行事曆、不扣錢、可撤銷', async () => {
    const { s, play, id } = await first()
    await play([rec({ id, session: 2, next: 14 })], 7)
    expect(card(s).log.map((x: any) => x.n)).toEqual([1, 2])
    expect(day(card(s).log[1].at)).toBe(day(s.state.time))
    expect(lines(s)).toContain(`療程「${PACK}」：做了第 2 次`)
    expect(balance(s)).toBe(6200)
    expect(visits(s).map((e) => day(e.start) - day(s.state.time))).toContain(14)
    expect(count(s)).toBe(1)
    eachBranchReplays(s)
    const line = turnChanges(s).find((l) => l.text.endsWith('做了第 2 次'))!
    expect(undoChange(s, line.eventId)).toMatchObject({ ok: true })
    expect(card(s).log.map((x: any) => x.n)).toEqual([1])
    eachBranchReplays(s)
  })

  it('回頭提到不再記：同一次重送（當天、隔幾天）都不變；同一天不記第二次', async () => {
    const { s, play, id } = await first()
    await play([rec({ id, session: 2 })], 7)
    const after = structuredClone(card(s))
    await play([rec({ id, session: 2 })])
    await play([rec({ id, session: 3 })])
    await play([rec({ id, session: 2, paid: 3800, account: 'bank' })], 2)
    expect(card(s).log).toEqual(after.log)
    expect(balance(s)).toBe(6200)
    expect(count(s)).toBe(1)
  })

  it('舊存檔的卡（沒有總次數與紀錄）：寫 session 就接著記', async () => {
    const { s, play, id } = await first(0)
    expect(card(s).log).toBeUndefined()
    await play([rec({ id, session: 2 })], 7)
    expect(card(s).log).toMatchObject([{ n: 2 }])
    await play([rec({ id, session: 2 })], 2)
    expect(card(s).log).toHaveLength(1)
  })

  it('單次的療程：回頭寫 start 0 或 session 1 不記次數', async () => {
    const { s, play, id } = await first(0)
    await play([rec({ id, start: 0 })], 3)
    await play([rec({ id, session: 1 })], 1)
    expect(card(s).log).toBeUndefined()
    expect(count(s)).toBe(1)
  })

  it('還有次數的套餐：玩家說要做不另開新卡；做滿之後超過的不記', async () => {
    const { s, play, id } = await first(2)
    await play([], 7, [{ type: 'accept_treatment', params: { treatment: id } }])
    expect(count(s)).toBe(1)
    await play([rec({ id, session: 2 })], 1)
    await play([rec({ id, session: 3 })], 1)
    expect(card(s).log.map((x: any) => x.n)).toEqual([1, 2])
  })
})
