// 同一輪的同一筆錢只扣一次（使用者決定 2026-12-24；ADR 0068）：一筆花費和一個決定（簽約、解約、療程、課程、買東西）
// 實際扣掉的一筆或合計金額相同，就是同一筆——不看名目與付給誰、不管先後、不管意圖或萃取。吃的與交通照扣。
// 案例照不接 AI 的重現（真 AI 找到的重複扣款）。

import { describe, expect, it } from 'vitest'
import { recordAgain, turnChanges, undoChange } from '../src/pipeline/changes'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { resolveCommands } from '../src/pipeline/resolve'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const c = (type: string, params: Record<string, unknown>) => ({ type, params })

/** 銀行卡十萬、其他帳戶空的；沒有偶遇與主動訊息 */
function stage(bank = 100_000) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.start = { ...x.start, locationId: 'fsic_2307', time: 2 * 1440 + 840 }
    for (const a of x.start.modules.economy.accounts) a.balance = a.id === 'bank' ? bank : 0
    for (const t of x.modules.encounters.tables) t.chance = 0
    for (const e of x.modules.organization.events) e.chance = 0
    x.modules.phone.proactive = { ...x.modules.phone.proactive, perDay: 0 }
    return x
  }
  const { session: s } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent }),
      narration: '桌上的茶涼了。'.repeat(8),
      extraction: () => JSON.stringify({ narrativeLine: '在家', facts: [], commands: next.extraction }),
    },
    lustincity.modules,
    { world },
  )
  const q = (name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
  const sys = (source: string, type: string, params: Record<string, unknown>) => {
    const r = resolveCommands(s, [any({ id: `z${s.state.nextSeq}`, tier: 1, source, type, params })], { ambient: false })
    expect(r.rejected).toEqual([])
  }
  const play = (intent: unknown[] = [], extraction: unknown[] = []) => {
    next.intent = intent
    next.extraction = extraction
    return runTurn(s, '嗯', { onChoice: async (d: any) => ({ option: d.preset ?? d.options?.[0]?.id }) })
  }
  const balance = () => q('economy.balance') as number
  return { s, q, sys, play, balance }
}
type Stage = ReturnType<typeof stage>

type Way = '意圖' | '萃取'
/** 兩個指令照某個先後、由某一邊送出；回傳扣掉多少 */
async function pay(x: Stage, way: Way, cmds: unknown[]) {
  const had = x.balance()
  await x.play(way === '意圖' ? cmds : [], way === '萃取' ? cmds : [])
  return had - x.balance()
}
const BOTH_WAYS: Way[] = ['意圖', '萃取']
const flips = <T>(a: T, b: T): [string, T[]][] => [['決定在前', [a, b]], ['花費在前', [b, a]]]

/** 不扣的那一行（寫出名目與金額，可以補記） */
const skipped = (s: Session) => turnChanges(s).filter((l) => l.kind === 'rejected' && l.again)

const contractOf = (x: Stage) => any(x.s.state.modules.contract).contracts.find((k: any) => k.party === 'org_xingqiao').id as string
/** 已經簽了主播合約（違約金一萬二） */
function signed() {
  const x = stage()
  x.sys('system', 'offer_contract', { template: 'streamer_standard', party: 'org_xingqiao', partyName: '星橋傳媒', position: 'streamer', positionTitle: '主播', amounts: { penalty: { amount: 12000 }, debt_offset: null } })
  x.sys('ui', 'sign_contract', { offer: x.q('contract.offers')[0].id })
  return x
}

describe('解約＋違約金的花費：只扣一次', () => {
  const NAMES: [string, string | undefined][] = [
    ['主播經紀合作協議違約金（解約）', '星橋傳媒'],
    ['違約金', '星橋傳媒'],
    ['解約違約金', '方若瑜'],
    ['主播經紀合作協議第 9.2 條違約金', 'org_xingqiao'],
    ['付解約的錢', undefined],
  ]
  for (const [what, to] of NAMES)
    for (const way of BOTH_WAYS)
      for (const order of [0, 1]) {
        it(`${way}・${order ? '花費在前' : '解約在前'}：「${what}」`, async () => {
          const x = signed()
          const spend = c('spend', { amount: 12000, what, account: 'bank', category: '違約', ...(to ? { to } : {}) })
          const [, list] = flips<unknown>(c('terminate_contract', { contract: contractOf(x) }), spend)[order]!
          expect(await pay(x, way, list)).toBe(12000)
          expect(turnChanges(x.s).some((l) => l.maybeSame)).toBe(false)
          eachBranchReplays(x.s)
        })
      }
})

function leaseOffer(bank?: number) {
  const x = stage(bank)
  x.sys('system', 'offer_contract', { template: 'lease_2307', party: '林姐', subject: 'fsic_2307' })
  return { x, sign: c('sign_contract', { offer: x.q('contract.offers')[0].id }) }
}

describe('簽約＋押金與預付的花費：只扣簽約那幾筆', () => {
  const spend = (amount: number, what: string, to?: string) => c('spend', { amount, what, account: 'bank', ...(to ? { to } : {}) })
  const CASES: [string, ReturnType<typeof spend>[]][] = [
    ['合計一筆', [spend(18000, '2307 押金與三個月房租', '林姐')]],
    ['分兩筆', [spend(4500, '2307 押金', '林姐'), spend(13500, '2307 預付三個月房租', '林姐')]],
    ['合計一筆、名目與對象都看不出來', [spend(18000, '付錢')]],
    ['分兩筆、名目看不出來', [spend(4500, '付錢'), spend(13500, '轉帳給人')]],
    ['合計一筆、付給別人', [spend(18000, '給她的錢', '周以寧')]],
  ]
  for (const [name, spends] of CASES)
    for (const way of BOTH_WAYS)
      for (const first of [true, false]) {
        it(`${way}・${first ? '簽約在前' : '花費在前'}：${name}`, async () => {
          const { x, sign } = leaseOffer()
          const list = first ? [sign, ...spends] : [...spends, sign]
          expect(await pay(x, way, list)).toBe(18000)
          eachBranchReplays(x.s)
          expect(any(moduleCtx(saveAndLoad(x.s))).query('economy.balance')).toBe(82000)
        })
      }

  it('先花了合計、後面簽約認掉：那一筆退回，不能再撤銷它（不然退兩次）', async () => {
    const { x, sign } = leaseOffer()
    expect(await pay(x, '意圖', [spend(18000, '付錢'), sign])).toBe(18000)
    const mine = turnChanges(x.s).find((l) => l.kind === 'change' && l.text.includes('付錢') && l.source === 'intent')!
    expect(mine.undoable).toBe(false)
    expect(undoChange(x.s, mine.eventId).ok).toBe(false)
    expect(x.balance()).toBe(82000)
  })
})

/** 已經有一張提案中的療程卡（一萬八） */
async function proposed() {
  const x = stage()
  await x.play([], [c('record_treatment', { name: '鼻型微調', status: 'proposed', effect: '鼻樑挺直', parts: ['expression'], price: 18000 })])
  return x
}

describe('療程、課程、會籍、還錢、買東西', () => {
  const card = c('record_treatment', { name: '鼻型微調', status: 'accepted', paid: 18000, account: 'bank' })
  const spendNose = c('spend', { amount: 18000, what: '鼻型微調', account: 'bank' })

  for (const [name, order] of [['接受在前', 0], ['花費在前', 1]] as const)
    it(`意圖接受療程＋花費、萃取記付款（${name}）`, async () => {
      const x = await proposed()
      const had = x.balance()
      const [, intent] = flips<unknown>(c('accept_treatment', { treatment: '鼻型微調' }), spendNose)[order]!
      await x.play(intent, [card])
      expect(had - x.balance()).toBe(18000)
      eachBranchReplays(x.s)
    })

  for (const way of BOTH_WAYS)
    for (const order of [0, 1])
      it(`${way}・會籍簽約＋「會員費」（${order ? '花費在前' : '簽約在前'}）`, async () => {
        const x = stage()
        x.sys('system', 'offer_contract', { template: 'b3_membership', party: 'org_siren', partyName: '塞壬' })
        const sign = c('sign_contract', { offer: x.q('contract.offers')[0].id })
        const [, list] = flips<unknown>(sign, c('spend', { amount: 50000, what: '會員費', to: '塞壬', account: 'bank' }))[order]!
        expect(await pay(x, way, list)).toBe(50000)
        eachBranchReplays(x.s)
      })

  for (const way of BOTH_WAYS)
    for (const order of [0, 1])
      it(`${way}・還錢＋花費（${order ? '花費在前' : '還錢在前'}）：扣一次、欠款還掉`, async () => {
        const x = stage()
        x.sys('system', 'owe', { to: 'roommate_zhou', amount: 5000, what: '周轉' })
        const repay = c('repay', { debt: any(x.s.state.modules.economy).debts[0].id, amount: 5000, account: 'bank' })
        const [, list] = flips<unknown>(repay, c('spend', { amount: 5000, what: '還周以寧的錢', to: '周以寧', account: 'bank' }))[order]!
        expect(await pay(x, way, list)).toBe(5000)
        expect(any(x.s.state.modules.economy).debts).toEqual([])
        eachBranchReplays(x.s)
      })

  const course = c('record_course', { name: '光影攝影課', status: 'taking', weeks: 8, paid: 3200, account: 'bank' })
  const tuition = c('spend', { amount: 3200, what: '攝影課學費', account: 'bank' })
  for (const [name, intent, extraction] of [
    ['意圖花費、萃取記課程', [tuition], [course]],
    ['萃取：課程在前', [], [course, tuition]],
    ['萃取：花費在前', [], [tuition, course]],
    ['意圖花費、萃取又寫一次花費再記課程', [tuition], [tuition, course]],
  ] as const)
    it(`課程：${name}`, async () => {
      const x = stage()
      const had = x.balance()
      await x.play([...intent], [...extraction])
      expect(had - x.balance()).toBe(3200)
      eachBranchReplays(x.s)
    })

  const item = c('create_item', { name: '筆電', kind: '其他', price: 6800, bought: 6800 })
  const mine = c('spend', { amount: 6800, what: '二手筆電', account: 'bank' })
  const again = c('spend', { amount: 6800, what: '電腦', account: 'bank' })
  for (const [name, intent, extraction] of [
    ['意圖花費、萃取記物品再記花費', [mine], [item, again]],
    ['意圖花費、萃取記花費再記物品', [mine], [again, item]],
    ['意圖花費、萃取只記花費', [mine], [again]],
    ['意圖花費、萃取只記物品', [mine], [item]],
    ['萃取：物品在前', [], [item, again]],
    ['萃取：花費在前', [], [again, item]],
  ] as const)
    it(`買東西：${name}`, async () => {
      const x = stage()
      const had = x.balance()
      await x.play([...intent], [...extraction])
      expect(had - x.balance()).toBe(6800)
      eachBranchReplays(x.s)
    })
})

describe('不併的與補記', () => {
  it('吃的與交通照扣', async () => {
    for (const category of ['餐飲', '交通']) {
      const x = signed()
      const list = [c('terminate_contract', { contract: contractOf(x) }), c('spend', { amount: 12000, what: '回家路上', category, account: 'bank' })]
      expect(await pay(x, '意圖', list)).toBe(24000)
    }
  })

  it('一筆扣款只抵一筆：同價的第二筆照扣', async () => {
    const x = signed()
    const spend = (what: string) => c('spend', { amount: 12000, what, account: 'bank' })
    expect(await pay(x, '意圖', [c('terminate_contract', { contract: contractOf(x) }), spend('違約金'), spend('另一件事')])).toBe(24000)
  })

  for (const way of BOTH_WAYS)
    it(`${way}寫的那一筆沒扣：寫出名目與金額，按補記就扣、可以撤銷`, async () => {
      const x = signed()
      const had = x.balance()
      await pay(x, way, [c('terminate_contract', { contract: contractOf(x) }), c('spend', { amount: 12000, what: '買相機', account: 'bank' })])
      const [line] = skipped(x.s)
      expect(line).toMatchObject({ text: expect.stringContaining('買相機 ¥12,000') })
      expect(recordAgain(x.s, line!.eventId)).toMatchObject({ ok: true })
      expect(had - x.balance()).toBe(24000)
      expect(skipped(x.s)).toEqual([])
      const added = turnChanges(x.s).find((l) => l.kind === 'change' && l.text.includes('買相機') && l.undoable)!
      expect(undoChange(x.s, added.eventId).ok).toBe(true)
      expect(had - x.balance()).toBe(12000)
      eachBranchReplays(x.s)
    })

  it('意圖花費、萃取又寫同金額的大額：第二筆不扣、可以補記', async () => {
    const x = stage()
    const had = x.balance()
    await x.play([c('spend', { amount: 6800, what: '二手筆電', account: 'bank' })], [c('spend', { amount: 6800, what: '電腦', account: 'bank' })])
    expect(had - x.balance()).toBe(6800)
    expect(skipped(x.s)).toHaveLength(1)
    expect(recordAgain(x.s, skipped(x.s)[0]!.eventId).ok).toBe(true)
    expect(had - x.balance()).toBe(13600)
  })

  it('前一輪付過、這一輪解約：照扣、那一行提醒（跨輪不變）', async () => {
    const x = signed()
    await x.play([], [c('spend', { amount: 12000, what: '交給星橋的錢', account: 'bank' })])
    expect(await pay(x, '意圖', [c('terminate_contract', { contract: contractOf(x) })])).toBe(12000)
    expect(turnChanges(x.s).some((l) => l.maybeSame)).toBe(true)
  })
})
