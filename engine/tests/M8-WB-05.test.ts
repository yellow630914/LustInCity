// M8-WB-05（dev/bugs/2026-12-23-M8-WB-05.md；ADR 0050）：撤銷還沒答應過的療程、課程的那一行，這一輪為它記的欠款一起拿掉。
// 核心的 EventDef.undoWith；treatment、courses 的 *_recorded 接上它。最後兩個是「欠款寫在卡前面」不能消失。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { coursesModule } from '../src/modules/common/courses'
import { economyModule } from '../src/modules/common/economy'
import { treatmentModule } from '../src/modules/common/treatment'
import { turnChanges, undoChange } from '../src/pipeline/changes'
import type { Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any
const SAID = '好，就做這個'
const world = (w: World): World => {
  const x = structuredClone(any(w))
  x.modules = {
    ...x.modules,
    economy: { currency: { prefix: '¥', suffix: '' }, payOrder: ['bank'], lifestyle: { food: [{ id: 'free', name: '不花錢', monthly: 0 }] }, lifestyleNames: { food: '飲食' }, majorAmount: 3000, overdueStress: 0, wealthBands: [{ min: 0, label: '身無分文' }], personalLoan: { minScore: -20, yuanPerPoint: 100 }, billLookaheadDays: 7 },
    treatment: { clinics: {} },
    courses: { terms: { weeks: 8, break: 1 }, schools: {}, catalog: [], places: [], interruptions: [] },
  }
  x.start.modules = { ...x.start.modules, economy: { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 50000 }], expenses: [], lifestyle: { food: 'free' } } }
  return x
}
const stage = (modules: GameModule[]) => {
  const next: unknown[] = []
  const { session: s } = testSession(
    { intent: '{"commands":[]}', narration: '她把話聽完。', extraction: () => JSON.stringify({ narrativeLine: '聽完說明', facts: [], commands: next.splice(0) }), summarization: '{"parts":[]}' },
    [economyModule as GameModule, ...modules],
    { world },
  )
  return { s, turn: (input: string, ...commands: unknown[]) => (next.push(...commands), runTurn(s, input)) }
}
const money = (s: Session) => any(s.state.modules.economy).accounts[0].balance as number
const debts = (s: Session) => any(s.state.modules.economy).debts.map((d: any) => d.amount) as number[]
const undo = (s: Session, type: string) => expect(undoChange(s, s.state.events.filter((e) => e.type === type && e.turn === s.state.turn).at(-1)!.id)).toMatchObject({ ok: true })
const owe = (what: string, amount: number) => ({ type: 'owe', params: { to: '櫃台', amount, what } })

describe('M8-WB-05：撤銷卡，為它記的欠款一起拿掉', () => {
  for (const known of [true, false])
    for (const first of known ? ['卡'] : ['卡', '欠款'])
      it(`療程（${known ? '之前談過' : '這一輪新開的卡'}、先記${first}）`, async () => {
        const { s, turn } = stage([treatmentModule as GameModule])
        if (known) await turn('問問看', { type: 'record_treatment', params: { name: '鼻型微調', status: 'proposed', price: 18000 } })
        const card = { type: 'record_treatment', params: { ...(known ? { id: any(s.state.modules.treatment).items[0].id } : {}), name: '鼻型微調', status: 'accepted', said: SAID, price: 18000, paid: 3000 } }
        const rest = owe('鼻型微調尾款', 18000) // 沒減掉付的：引擎會更正成 15,000
        await turn(SAID, ...(first === '卡' ? [card, rest] : [rest, card]), owe('飲料錢', 60))
        expect([money(s), debts(s)]).toEqual([47000, [15000, 60]])
        undo(s, 'treatment_recorded')
        expect([money(s), debts(s)]).toEqual([50000, [60]])
        expect(any(s.state.modules.treatment).items.map((t: any) => t.status)).toEqual(known ? ['proposed'] : [])
        expect(turnChanges(s).filter((l) => l.undoable).map((l) => l.text)).toEqual([expect.stringContaining('60')])
        eachBranchReplays(s)
      })

  it('早就答應的療程：這一輪只是更新，撤銷更新不動欠款', async () => {
    const { s, turn } = stage([treatmentModule as GameModule])
    await turn(SAID, { type: 'record_treatment', params: { name: '鼻型微調', status: 'accepted', said: SAID, price: 18000 } })
    await turn('說好下個月付', { type: 'record_treatment', params: { id: any(s.state.modules.treatment).items[0].id, upkeep: '每個月回來一次' } }, owe('鼻型微調', 18000))
    undo(s, 'treatment_recorded')
    expect(debts(s)).toEqual([18000])
  })

  it('課程：之前問過、這一輪報名，撤銷後回到還沒報名，欠的學費一起拿掉', async () => {
    const { s, turn } = stage([coursesModule as GameModule])
    await turn('問問看', { type: 'record_course', params: { name: '短影音剪輯', status: 'proposed', price: 3600 } })
    const before = structuredClone(any(s.state.modules.courses).items)
    await turn(SAID, { type: 'record_course', params: { id: before[0]?.id, name: '短影音剪輯', status: 'taking', said: SAID, time: '週四 19:00-21:00', paid: 1000 } }, owe('短影音剪輯學費', 2600))
    expect([money(s), debts(s)]).toEqual([49000, [2600]])
    undo(s, 'course_recorded')
    expect([money(s), debts(s)]).toEqual([50000, []])
    expect(any(s.state.modules.courses).items.map((c: any) => !!c.joined)).toEqual([false])
    eachBranchReplays(s)
  })

  it('課程：撤銷報名，欠的學費一起拿掉', async () => {
    const { s, turn } = stage([coursesModule as GameModule])
    await turn(SAID, { type: 'record_course', params: { name: '短影音剪輯', status: 'taking', said: SAID, time: '週四 19:00-21:00', paid: 1000 } }, owe('短影音剪輯學費', 2600))
    expect([money(s), debts(s)]).toEqual([49000, [2600]])
    undo(s, 'course_recorded')
    expect([money(s), debts(s), any(s.state.modules.courses).items]).toEqual([50000, [], []])
    eachBranchReplays(s)
  })
})

// 寫這份測試時發現的另一個問題（和撤銷無關）：以前談過的，這一輪萃取先寫 owe、後寫「已接受」時，owe 一記下就因為「還沒答應」被拿掉，接受之後也不補
describe('以前談過、這一輪答應：欠款寫在卡的前面也要留著', () => {
  it('療程', async () => {
    const { s, turn } = stage([treatmentModule as GameModule])
    await turn('問問看', { type: 'record_treatment', params: { name: '鼻型微調', status: 'proposed', price: 18000 } })
    await turn(SAID, owe('鼻型微調尾款', 15000), { type: 'record_treatment', params: { id: any(s.state.modules.treatment).items[0].id, status: 'accepted', said: SAID, paid: 3000 } })
    expect([money(s), debts(s)]).toEqual([47000, [15000]])
  })
  it('課程', async () => {
    const { s, turn } = stage([coursesModule as GameModule])
    await turn('問問看', { type: 'record_course', params: { name: '短影音剪輯', status: 'proposed', price: 3600 } })
    await turn(SAID, owe('短影音剪輯學費', 2600), { type: 'record_course', params: { id: any(s.state.modules.courses).items[0]?.id, name: '短影音剪輯', status: 'taking', said: SAID, time: '週四 19:00-21:00', paid: 1000 } })
    expect([money(s), debts(s)]).toEqual([49000, [2600]])
  })
})
