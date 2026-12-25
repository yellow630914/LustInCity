// 整局白箱 2026-12-25 §3 第 2 列：試工那幾小時的薪水沒算（假 AI）。
import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { recordAgain, turnChanges } from '../src/pipeline/changes'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds/lustincity'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const SHOP = 'shopping_district'
const NONE = '{"commands":[]}'

function stage() {
  const next: { intent: unknown[]; told: unknown[] } = { intent: [], told: [] }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '店裡的咖啡機一直在響。'.repeat(3),
      extraction: () => JSON.stringify({ narrativeLine: '聊了一會兒', facts: [], commands: next.told.splice(0) }),
    },
    lustincity.modules as GameModule[],
    {
      world: (w) => {
        const x = structuredClone(any(w))
        for (const e of x.modules.organization.events) e.chance = 0
        for (const e of x.modules.courses.interruptions) e.chance = 0
        for (const t of x.modules.encounters.tables) t.chance = 0
        return x
      },
    },
  )
  s.state.locationId = SHOP
  const play = async (mine: unknown[], told: unknown[] = []) => {
    next.intent = mine
    next.told = told
    return runTurn(s, '我留下來把中午的班上完。')
  }
  return { s, fake, play }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const bal = (s: Session) => q(s, 'economy.balance') as number
const wages = (s: Session) => (any(s.state.modules.economy).wages ?? []) as any[]
const stamina = (s: Session) => q(s, 'body.stamina').value as number
const HELP = { type: 'work_shift', params: { hours: 2 } }
const PAY = (more: object = {}) => ({ type: 'earn', params: { amount: 44, what: '試工', payday: true, ...more } })
const rejected = (s: Session) => turnChanges(s).filter((l) => l.kind === 'rejected')

describe('試工、幫忙做的那幾小時', () => {
  it('還沒入職就說要做兩小時：時間過、精力扣、不出「沒有工作」；正文說月底一起發的記進待發薪水', async () => {
    const x = stage()
    const t0 = x.s.state.time
    const e0 = stamina(x.s)
    const b0 = bal(x.s)
    const r = await x.play([HELP], [PAY()])
    expect(r.rejected).toEqual([])
    expect(x.s.state.time - t0).toBeGreaterThanOrEqual(120)
    expect(e0 - stamina(x.s)).toBeGreaterThanOrEqual(8)
    expect(bal(x.s)).toBe(b0)
    expect(wages(x.s)).toMatchObject([{ name: '試工', amount: 44 }])
    expect(turnChanges(x.s).map((l) => l.text).join()).toContain('試工 ¥44 記進薪水')
    saveAndLoad(x.s)
    eachBranchReplays(x.s)
  })

  it('只記一次：同一輪寫兩次、之後又提到，都不重複記；「再記一次」照記', async () => {
    const x = stage()
    await x.play([HELP], [PAY(), PAY({ what: '中午的工錢' })])
    expect(wages(x.s).reduce((n, w) => n + w.amount, 0)).toBe(44)
    await x.play([], [PAY({ what: '第一天中午那四十四塊' })])
    expect(wages(x.s).reduce((n, w) => n + w.amount, 0)).toBe(44)
    const line = rejected(x.s).find((l) => /之前就記過/.test(l.text))!
    recordAgain(x.s, line.eventId)
    expect(wages(x.s).reduce((n, w) => n + w.amount, 0)).toBe(88)
    eachBranchReplays(x.s)
  })

  it('當場給現金照舊用 earn 入帳，只記一次', async () => {
    const x = stage()
    const b0 = bal(x.s)
    await x.play([HELP], [{ type: 'earn', params: { amount: 44, what: '試工工錢', account: 'cash' } }])
    expect(bal(x.s)).toBe(b0 + 44)
    expect(wages(x.s)).toEqual([])
  })

  it('發薪日照發', async () => {
    const x = stage()
    await x.play([HELP], [PAY()])
    const b0 = bal(x.s)
    const day = q(x.s, 'economy.payday').day as number
    await x.play([{ type: 'wait', params: { until: `${day === -1 ? 30 : day + 1} 日 12:00` } }])
    for (let i = 0; i < 3 && wages(x.s).length; i++) await x.play([{ type: 'wait', params: { minutes: 14 * 1440 } }])
    expect(wages(x.s)).toEqual([])
    expect(any(x.s.state.modules.economy).ledger.some((t: any) => t.amount === 44)).toBe(true)
    expect(bal(x.s)).not.toBe(b0)
  })

  it('有等回覆的邀約時照舊要先答應；沒寫時數照舊', async () => {
    const x = stage()
    await x.play([], [{ type: 'note_job', params: { name: '轉角咖啡', title: '店員', pay: 22, per: 'hour', hours: 4 } }])
    const t0 = x.s.state.time
    const r = await x.play([HELP])
    expect(r.rejected.join()).toContain('還沒答應轉角咖啡的工作')
    expect(x.s.state.time - t0).toBeLessThan(120)
    const y = stage()
    const r2 = await y.play([{ type: 'work_shift', params: {} }])
    expect(r2.rejected.join()).toContain('主角現在沒有工作')
  })

  it('萃取的說明：臨時活與試工怎麼記（每一輪都帶）；收入指令有 payday', async () => {
    const x = stage()
    await x.play([])
    const k = x.fake.calls.filter((c) => c.task === 'extraction').at(-1)!
    expect(`${k.system}\n${k.user}`).toContain('臨時活、試工用 earn')
    expect(`${k.system}\n${k.user}`).toContain('payday')
  })
})
