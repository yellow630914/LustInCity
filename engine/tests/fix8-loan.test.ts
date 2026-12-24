// AI-111：對方在故事裡答應借的，照借（不看好感）；AI-106：放進不能裝東西的地方，改放隨身、不整筆丟掉；
// AI-110：玩家的話記過的收入，萃取又寫一次不再進帳。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { inventoryModule } from '../src/modules/common/inventory'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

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

/** 假的 relations 模組：好感、信任都是 -50，什麼都借不到 */
const cold: GameModule = any({ id: 'relations', name: '關係（測試）', tier: 'common', initState: () => ({}), queries: { get: () => ({ affinity: -50, trust: -50 }) } })

function stage() {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.modules = { ...x.modules, economy: ECONOMY, inventory: { items: [], marks: [] } }
    const accounts = [
      { id: 'bank', name: '銀行卡', kind: 'bank', balance: 1000 },
      { id: 'cash', name: '現金', kind: 'cash', balance: 100 },
    ]
    x.start.modules = { ...x.start.modules, economy: { accounts, expenses: [], debts: [], lifestyle: { food: 'free' } }, inventory: { containers: [], items: [] } }
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她照著話做了。',
      extraction: () => JSON.stringify({ narrativeLine: '做了一件事', facts: [], commands: next.extraction.splice(0) }),
    },
    [economyModule, inventoryModule, cold] as GameModule[],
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
  const items = () => any(s.state.modules.inventory).items as { name: string; container: string }[]
  return { s, fake, play, send, eco, balance, items }
}

const borrow = (more: Record<string, unknown> = {}) => c('borrow', { from: '沈曼琳', amount: 20000, ...more })

describe('AI-111 對方在故事裡答應的，直接借到', () => {
  it('agreed：好感再低也借到，記欠款、錢入帳；重播與存讀檔一致', async () => {
    for (const agreed of [true, 'true']) {
      const g = stage()
      const r = await g.play('好，我簽。', { intent: [borrow({ agreed, account: 'bank', note: '十二期，每月還兩千' })] })
      expect(g.eco().debts, String(agreed)).toEqual([expect.objectContaining({ creditor: 'mate_shen', amount: 20000, principal: 20000, note: '十二期，每月還兩千' })])
      expect(g.balance('bank')).toBe(21000)
      expect(r.brief.facts.join()).toContain('向沈曼琳借了 ¥20,000（入銀行卡）')
      eachBranchReplays(g.s)
      saveAndLoad(g.s)
    }
  })

  it('沒寫、寫 false：主角開口借的照舊看好感', async () => {
    for (const agreed of [undefined, false, 'false', '']) {
      const g = stage()
      const r = await g.play('跟她借兩萬', { intent: [borrow(agreed === undefined ? {} : { agreed })] })
      expect(g.eco().debts, String(agreed)).toEqual([])
      expect(r.brief.facts.join()).toContain('不肯借 ¥20,000')
    }
  })

  it('答應的是名單上沒有的人（貸款公司）：照借，債主就是那個名字，之後照名字還', async () => {
    const g = stage()
    await g.play('我簽', { intent: [borrow({ from: '快捷小額貸款', agreed: true, account: 'bank' })] })
    expect(g.eco().debts).toEqual([expect.objectContaining({ creditor: '快捷小額貸款', amount: 20000 })])
    await g.play('先還五百', { intent: [c('repay', { debt: '快捷小額貸款', amount: 500 })] })
    expect(g.eco().debts[0].amount).toBe(19500)
    eachBranchReplays(g.s)
  })

  it('名單上沒有的名稱沒寫答應也借得到（公司沒有好感可判定）；借給自己、沒寫對象照舊拒絕', async () => {
    const g = stage()
    g.send('intent', 'borrow', borrow({ from: '快捷小額貸款' }).params)
    expect(g.eco().debts).toHaveLength(1)
    expect(g.send('intent', 'borrow', borrow({ from: g.s.state.protagonist.name, agreed: true }).params).rejected.join()).toContain('不能向自己借錢')
    expect(g.send('intent', 'borrow', borrow({ from: '', agreed: true }).params).rejected.join()).toContain('要說向誰借')
    expect(g.eco().debts).toHaveLength(1)
  })

  it('還款日寫「每月 6 號」這類：答應的不拒絕，寫進 note', async () => {
    const g = stage()
    await g.play('我要借', { intent: [borrow({ agreed: true, due: '每月 6 號', note: '十二期' })] })
    expect(g.eco().debts[0]).toMatchObject({ note: '十二期；還款：每月 6 號' })
    expect(g.eco().debts[0].due).toBeUndefined()
    // 條件給寫正文的 AI 看得到
    await g.play('回家')
    const call = g.fake.calls.filter((x) => x.task === 'narration').at(-1)!
    expect(`${call.system}\n${call.user}`).toContain('十二期；還款：每月 6 號')
  })

  it('猶豫的照舊先問，確認之後一樣照借', async () => {
    const g = stage()
    await g.play('要不……借吧？', { intent: [{ ...borrow({ agreed: true }), ask: true }] })
    expect(g.eco().debts).toEqual([])
    const id = g.s.state.pending[0]!.id
    g.send('ui', 'answer', { requestId: id, answer: 'confirm' })
    expect(g.eco().debts).toEqual([expect.objectContaining({ amount: 20000 })])
  })

  it('萃取寫的借錢照記一次（ADR 0068）；不看關係好壞', async () => {
    const g = stage()
    const r = await g.play('聊天', { extraction: [borrow()] })
    expect(g.eco().debts).toEqual([expect.objectContaining({ amount: 20000 })])
    expect(r.changes.filter((x) => x.notice)).toHaveLength(1)
    // 下一輪又寫到：分不出是不是同一筆，照記並標記（使用者決定 2026-12-24）
    const again = await g.play('再聊', { extraction: [borrow()] })
    expect(g.eco().debts).toHaveLength(2)
    expect(again.changes.filter((x) => x.maybeSame)).toHaveLength(1)
  })

  it('開口借被拒絕：這一輪正文寫借到了也不記；下一輪對方答應了照借，一次', async () => {
    const g = stage()
    const r = await g.play('跟沈曼琳借兩萬', { intent: [borrow()], extraction: [borrow({ account: 'bank' })] })
    expect(g.eco().debts).toEqual([])
    expect(r.changes.filter((l) => l.kind === 'rejected').map((l) => [l.text, l.again])).toEqual([['沒有記錄：向沈曼琳借 ¥20,000：這一輪判定沒有發生', undefined]])
    const r2 = await g.play('再求她一次', { extraction: [borrow({ account: 'bank' })] })
    expect(g.eco().debts).toHaveLength(1)
    expect(g.balance('bank') + g.balance('cash')).toBe(21100)
    expect(r2.changes.filter((l) => l.notice)).toHaveLength(1)
    // 借到之後的輪次又寫到：照記並標記
    const r3 = await g.play('回想', { extraction: [borrow({ account: 'bank' })] })
    expect(g.eco().debts).toHaveLength(2)
    expect(r3.changes.filter((l) => l.maybeSame)).toHaveLength(1)
    eachBranchReplays(g.s)
  })

  it('猶豫時出了確認卡、按了「借」：照借（使用者 2026-12-25），正文又寫一次不多記', async () => {
    const g = stage()
    await g.play('要不要跟她借呢', { intent: [c('borrow', { from: '沈曼琳', amount: 20000 })].map((x) => ({ ...x, ask: true })) })
    await g.play('好，去借', { intent: [c('answer', { requestId: g.s.state.pending[0]!.id, answer: 'confirm' })], extraction: [borrow({ account: 'bank' })] })
    expect(g.s.state.events.some((e) => e.type === 'borrow_refused')).toBe(false)
    expect(g.eco().debts).toHaveLength(1)
    expect(g.balance('bank') + g.balance('cash')).toBe(21100)
    eachBranchReplays(g.s)
  })

  it('意圖解析看得到 agreed 的說明', async () => {
    const g = stage()
    await g.play('我簽')
    const call = g.fake.calls.filter((x) => x.task === 'intent').at(-1)!
    const sent = `${call.system}\n${call.user}`
    expect(sent).toContain('agreed')
    expect(sent).toContain('比答應的多')
  })

  it('借款入哪個帳戶照前面正文說好的怎麼給（只改說明，引擎不猜）', async () => {
    const g = stage()
    await g.play('我簽')
    const call = g.fake.calls.filter((x) => x.task === 'intent').at(-1)!
    expect(`${call.system}\n${call.user}`).toContain('入哪個帳戶（帳戶 id 或「沒說」），必填，照前面正文說好的怎麼給：微信、支付寶轉的是電子錢包，其他轉帳、說好到帳的是銀行卡，當面給現金是現金')
  })
})

describe('AI-106 放進不能裝東西的地方', () => {
  const bun = (to: string) => c('create_item', { name: '便利店飯糰', kind: '消耗品', quantity: 3, bought: 18, to })

  it('萃取寫的：改放隨身，錢扣了東西在', async () => {
    const g = stage()
    const r = await g.play('我買三個飯糰放進包裡', { extraction: [c('spend', { amount: 18, what: '飯糰' }), bun('it_tote_bag')] })
    expect(r.rejected).toEqual([])
    expect(g.items()).toEqual([expect.objectContaining({ name: '便利店飯糰', container: 'carried' })])
    eachBranchReplays(g.s)
  })

  it('玩家自己指定的、系統送的：照舊回理由', async () => {
    const g = stage()
    for (const source of ['intent', 'system']) {
      const r = g.send(source, 'create_item', bun('it_tote_bag').params)
      expect(r.rejected.join(), source).toContain('沒有「it_tote_bag」這個容器')
    }
    expect(g.items()).toEqual([])
  })

  it('試算和送出一致', async () => {
    const g = stage()
    const k = g.s.kernel
    expect(k.preview(moduleCtx(g.s), bun('不存在的包'), 'extraction')).toBeNull()
    expect(k.preview(moduleCtx(g.s), bun('不存在的包'), 'intent')).toContain('這個容器')
  })
})

const earn = (amount: number, from?: string, more: Record<string, unknown> = {}) => c('earn', { amount, what: '收款', account: 'cash', ...(from ? { from } : {}), ...more })

describe('AI-110 玩家的話記過的收入，萃取不再記一次', () => {
  const got = (g: ReturnType<typeof stage>) => g.balance('cash') + g.balance('bank') - 1100

  it('意圖與萃取各寫一次只進一次；帳戶不同、有一邊沒寫是誰給的也一樣', async () => {
    const cases: [ReturnType<typeof earn>, ReturnType<typeof earn>][] = [
      [earn(1180, '沈曼琳'), earn(1180, '沈曼琳')],
      [earn(1180, '沈曼琳'), earn(1180, undefined, { account: 'bank' })],
      [earn(1180), earn(1180, '沈曼琳')],
    ]
    for (const [i, [a, b]] of cases.entries()) {
      const g = stage()
      const r = await g.play('她轉過來了，我點收款。', { intent: [a], extraction: [b] })
      expect(got(g), String(i)).toBe(1180)
      expect(r.rejected.join(), String(i)).toContain('這一筆已經記過了')
      eachBranchReplays(g.s)
    }
  })

  it('一筆只抵一筆：萃取寫了兩筆時第二筆照記；意圖兩筆、萃取兩筆都抵掉', async () => {
    const g = stage()
    await g.play('收款', { intent: [earn(1180, '沈曼琳')], extraction: [earn(1180, '沈曼琳'), earn(1180, '沈曼琳')] })
    expect(got(g)).toBe(2360)
    const two = stage()
    await two.play('兩筆都收', { intent: [earn(100, '沈曼琳'), earn(100, '沈曼琳')], extraction: [earn(100, '沈曼琳'), earn(100, '沈曼琳')] })
    expect(got(two)).toBe(200)
  })

  it('別人給的、金額不同、下一輪的：照記；意圖的兩筆不併成一筆合計', async () => {
    const g = stage()
    await g.play('收款', { intent: [earn(100, '沈曼琳')], extraction: [earn(100, '周以寧'), earn(150, '沈曼琳')] })
    expect(got(g)).toBe(350)
    await g.play('又收到一次', { extraction: [earn(100, '沈曼琳')] })
    expect(got(g)).toBe(450)
    const sum = stage()
    await sum.play('收兩筆', { intent: [earn(100, '沈曼琳'), earn(200, '沈曼琳')], extraction: [earn(300, '沈曼琳')] })
    expect(got(sum)).toBe(600)
  })

  it('意圖自己寫兩筆（分兩次給）照記兩筆；萃取寫兩筆、沒有別的記錄也照舊', async () => {
    const g = stage()
    await g.play('兩次都收', { intent: [earn(100, '沈曼琳'), earn(100, '沈曼琳')] })
    expect(got(g)).toBe(200)
    await g.play('收款', { extraction: [earn(100, '沈曼琳'), earn(100, '沈曼琳')] })
    expect(got(g)).toBe(400)
  })
})

describe('大額付不起，之後錢夠了', () => {
  it('正文寫付了、錢不夠：沒有付成；下一輪有錢了、正文又寫付了：照扣一次。同一輪又寫、付成之後再提到，都不多扣', async () => {
    const g = stage()
    const pay = c('spend', { amount: 5000, what: '二手相機', account: 'bank' })
    const r = await g.play('買下來', { extraction: [pay, pay] })
    expect(r.changes.filter((l) => l.notice).map((l) => l.notice)).toEqual([expect.stringContaining('沒有付成')])
    expect(g.balance('bank')).toBe(1000)
    g.send('system', 'earn', { amount: 9000, what: '獎金', account: 'bank' })
    const r2 = await g.play('回去買', { extraction: [pay] })
    expect(g.balance('bank')).toBe(5000)
    expect(r2.changes.filter((l) => l.notice)).toHaveLength(1)
    await g.play('拿著相機回家', { extraction: [pay] })
    expect(g.balance('bank')).toBe(5000)
    eachBranchReplays(g.s)
  })
})
