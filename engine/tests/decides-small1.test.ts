// 「正文寫了就照記」量測找到的三件小問題（模型的指令照量測時存下的回應重播）：
// 第二次借同樣的錢不記（ADR 0068 第 4 點）、離職把住處鑰匙交出去、錢不夠時通知仍寫付了全額。

import { describe, expect, it } from 'vitest'
import { turnChanges, undoChange } from '../src/pipeline/changes'
import { moduleCtx } from '../src/pipeline/session'
import { resolveCommands } from '../src/pipeline/resolve'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any
const c = (type: string, params: Record<string, unknown>) => ({ type, params })

function stage(at: string, bank: number) {
  const next: { extraction: unknown[] } = { extraction: [] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.start = { ...x.start, locationId: at, time: 2 * 1440 + 840 }
    for (const a of x.start.modules.economy.accounts) a.balance = a.id === 'bank' ? bank : 0
    for (const t of x.modules.encounters.tables) t.chance = 0
    for (const e of x.modules.organization.events) e.chance = 0
    x.modules.phone.proactive = { ...x.modules.phone.proactive, perDay: 0 }
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: '{"commands":[]}',
      narration: '桌上的茶涼了。',
      extraction: () => JSON.stringify({ narrativeLine: '在家', facts: [], commands: next.extraction }),
    },
    lustincity.modules,
    { world },
  )
  const q = (name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
  const sys = (type: string, params: Record<string, unknown>) => {
    const r = resolveCommands(s, [any({ id: `z${s.state.nextSeq}`, tier: 1, source: 'system', type, params })], { ambient: false })
    expect(r.rejected).toEqual([])
  }
  const play = (...extraction: unknown[]) => {
    next.extraction = extraction
    return runTurn(s, '嗯')
  }
  const debts = () => any(s.state.modules.economy).debts.map((d: any) => d.amount) as number[]
  const borrowLines = () => turnChanges(s).filter((l) => l.text.includes('借'))
  const notices = () => turnChanges(s).flatMap((l) => (l.notice ? [l.notice] : []))
  return { s, fake, q, sys, play, debts, borrowLines, notices }
}

describe('第二次向同一個人借同樣的錢', () => {
  const FIRST = c('borrow', { from: 'roommate_zhou', amount: 1000, agreed: true, account: 'bank' })
  const AGAIN = c('borrow', { from: 'roommate_zhou', amount: 1000, agreed: true, note: '再借一千，連同先前共欠兩千', account: 'bank' })

  it('跨輪照記、標「可能是同一筆」、可以單獨撤銷；第三次也一樣', async () => {
    const x = stage('old_compound', 900)
    await x.play(FIRST)
    expect(x.borrowLines()[0]!.maybeSame).toBeUndefined()
    await x.play(AGAIN)
    expect(x.debts()).toEqual([1000, 1000])
    expect(x.q('economy.balance')).toBe(2900)
    const second = x.borrowLines()[0]!
    expect(second.maybeSame).toBe('和第 1 輪的「向周以寧借錢 ¥1,000」可能是同一筆')
    expect(second.undoable).toBe(true)
    expect(x.notices()).toEqual(['向周以寧借了 ¥1,000（入銀行卡）'])
    await x.play(AGAIN)
    expect(x.debts()).toEqual([1000, 1000, 1000])
    expect(undoChange(x.s, x.borrowLines()[0]!.eventId)).toMatchObject({ ok: true })
    expect(x.debts()).toEqual([1000, 1000])
    expect(x.q('economy.balance')).toBe(2900)
    eachBranchReplays(x.s)
  })

  it('同一輪同金額仍只記一次', async () => {
    const x = stage('old_compound', 900)
    await x.play(FIRST, AGAIN)
    expect(x.debts()).toEqual([1000])
    await x.play(AGAIN, AGAIN)
    expect(x.debts()).toEqual([1000, 1000])
  })

  it('同一批還舊借新：照記、不標', async () => {
    const x = stage('old_compound', 900)
    await x.play(FIRST)
    await x.play(c('repay', { debt: 'roommate_zhou', account: 'bank' }), AGAIN)
    expect(x.debts()).toEqual([1000])
    expect(x.borrowLines().some((l) => l.maybeSame)).toBe(false)
  })
})

describe('住處的鑰匙看得出是哪裡的', () => {
  it('送給萃取的物品清單寫明是合租的；老闆給的鑰匙不會套用它的說明', async () => {
    const x = stage('shopping_district', 900)
    await x.play(c('create_item', { name: '鑰匙', from: '阿凱', to: '隨身' }))
    expect(x.fake.calls.filter((k) => k.task === 'extraction').at(-1)!.user).toContain('[it_keys] 合租鑰匙')
    const got = any(x.s.state.modules.inventory).items.find((i: any) => i.name === '鑰匙')
    expect(got.def).not.toBe('keys')
    expect(got.description ?? '').not.toContain('合租')
  })
})

describe('錢不夠時的通知寫實際付了多少、還欠多少', () => {
  const tail = (paid: string, owed: string) => `錢不夠，實際付了 ${paid}，還欠 ${owed}（記成逾期帳單）`

  it('簽約：只付得出押金', async () => {
    const x = stage('fsic_2307', 6000)
    x.sys('offer_contract', { template: 'lease_2307', party: '林姐', subject: 'fsic_2307' })
    await x.play(c('sign_contract', { offer: x.q('contract.offers')[0].id }))
    expect(x.notices()).toEqual([`主角和林姐簽下2307 小開間租約。${tail('¥4,500', '¥13,500')}`])
  })

  it('簽約：付得出時照舊', async () => {
    const x = stage('fsic_2307', 20_000)
    x.sys('offer_contract', { template: 'lease_2307', party: '林姐', subject: 'fsic_2307' })
    await x.play(c('sign_contract', { offer: x.q('contract.offers')[0].id }))
    expect(x.notices()).toEqual(['主角和林姐簽下2307 小開間租約，付了 ¥18,000'])
  })

  it('療程：沒付成', async () => {
    const x = stage('hospital', 3000)
    await x.play(c('record_treatment', { name: '鼻型微調', status: 'proposed', effect: '鼻樑挺直，側面線條順', parts: ['expression'], price: 18000 }))
    const id = any(x.s.state.modules.treatment).items[0].id
    await x.play(c('record_treatment', { id, status: 'accepted', start: 0, parts: ['expression'], paid: 18000, account: 'bank' }))
    expect(x.notices()).toEqual([`主角決定做「鼻型微調」（¥18,000）。${tail('¥0', '¥18,000')}。`])
  })
})
