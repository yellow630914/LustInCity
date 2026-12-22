// M7-relations 的驗收測試（dev/work/M7-relations.md；12 章 §1；ADR 0046 §3、ADR 0047 §3）。做完移到 engine/tests/。
// 兩件事：玩家直接改好感、信任、態度（set_relation，立刻生效）；籌碼的數字拿掉、只留一句話的理由。
// 型別上用 any 存取模組的狀態。跑法（engine/）：npx vitest run tests/pending/M7-relations.test.ts

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../../src/kernel/types'
import { economyModule } from '../../src/modules/common/economy'
import { relationsModule } from '../../src/modules/common/relations'
import { runInstant, turnChanges } from '../../src/pipeline/changes'
import { availablePanels, statusTabs } from '../../src/pipeline/panels'
import { moduleCtx, type Session } from '../../src/pipeline/session'
import { regenerateTurn, rewindTurn, runTurn } from '../../src/pipeline/turn'
import type { World } from '../../src/world/types'
import { eachBranchReplays, readJson, dataPath, testSession } from '../helpers'

const any = (x: unknown) => x as any
const ZHOU = 'roommate_zhou'
const KEN = 'bartender_ken'
const ATTITUDE = '把你當成好相處的室友，但不太過問你的事'
const START = { [ZHOU]: { affinity: 20, trust: 15, attitude: ATTITUDE } }

function stage(o: { modules?: GameModule[]; debts?: unknown[]; economy?: Record<string, unknown> } = {}) {
  let extraction: Record<string, unknown> = {}
  const eco = { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 5000 }], ...(o.debts ? { debts: o.debts } : {}) }
  const world = (w: World): World => any({ ...w, modules: { economy: { currency: any(w.modules!.economy).currency, ...(o.economy ?? {}) } }, start: { ...w.start, modules: { relations: START, economy: eco } } })
  const { session: s, fake } = testSession(
    { intent: '{"commands":[]}', narration: '以寧從房間探出頭來，和你聊了幾句。', extraction: () => JSON.stringify({ narrativeLine: '聊天', ...extraction }) },
    [relationsModule as GameModule, economyModule as GameModule, ...(o.modules ?? [])],
    { world },
  )
  const play = (x: Record<string, unknown> = {}) => {
    extraction = x
    return runTurn(s, '和以寧聊天')
  }
  return { s, fake, play }
}
const set = (s: Session, params: Record<string, unknown>) => runInstant(s, { type: 'set_relation', params })
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const get = (s: Session, id = ZHOU) => q(s, 'relations.get', id)
const profile = (s: Session, id = ZHOU) => q(s, 'core.people.profile', id) as string
const panel = (s: Session, id = ZHOU) => any(availablePanels(s, 'person', id).find((p) => p.id === 'relations.person'))
const rows = (s: Session, id = ZHOU) => (panel(s, id)?.sections ?? []).flatMap((x: any) => x.rows) as any[]
const buttons = (s: Session, id = ZHOU) => rows(s, id).flatMap((r) => r.buttons ?? []) as any[]
const statusText = (s: Session) => JSON.stringify(statusTabs(s))

describe('set_relation：玩家直接改好感、信任、態度', () => {
  it('寫改完的值，不寫增量；沒寫的欄位不動；夾在 −100–100、四捨五入', () => {
    const { s } = stage()
    expect(set(s, { npc: ZHOU, affinity: 50 })).toEqual({ ok: true })
    expect(get(s)).toMatchObject({ affinity: 50, trust: 15, attitude: ATTITUDE })
    expect(set(s, { npc: ZHOU, affinity: 999, trust: -40.4 })).toEqual({ ok: true })
    expect(get(s)).toMatchObject({ affinity: 100, trust: -40 })
    expect(set(s, { npc: ZHOU, attitude: '  覺得你變了  ' })).toEqual({ ok: true })
    expect(get(s)).toMatchObject({ affinity: 100, trust: -40, attitude: '覺得你變了' })
    // 清空態度：回到「還不清楚」
    expect(set(s, { npc: ZHOU, attitude: '' })).toEqual({ ok: true })
    expect(get(s).attitude).toBeUndefined()
    const e = s.state.events.at(-1)!
    expect(e).toMatchObject({ type: 'relation_set', manual: true })
  })

  it('沒有紀錄的人也可以改；全部回到 0 且沒有態度時紀錄拿掉', () => {
    const { s } = stage()
    expect(set(s, { npc: KEN, trust: 10 })).toEqual({ ok: true })
    expect(get(s, KEN)).toMatchObject({ affinity: 0, trust: 10 })
    expect(set(s, { npc: KEN, trust: 0 })).toEqual({ ok: true })
    expect(any(s.state.modules.relations)[KEN]).toBeUndefined()
    eachBranchReplays(s)
  })

  it('不能改的理由：不認得、主角、沒有要改的、看不懂的數字；狀態不變', () => {
    const { s } = stage()
    const before = structuredClone(s.state)
    expect(set(s, { npc: 'nobody', affinity: 1 })).toEqual({ ok: false, reason: '沒有這個人' })
    expect(set(s, { npc: 'pc', affinity: 1 }).ok).toBe(false)
    expect(set(s, { npc: ZHOU })).toEqual({ ok: false, reason: '沒有要改的' })
    expect(set(s, { npc: ZHOU, affinity: 20, trust: 15, attitude: ATTITUDE })).toEqual({ ok: false, reason: '沒有要改的' })
    expect(set(s, { npc: ZHOU, affinity: '很高' })).toEqual({ ok: false, reason: '要寫數字' })
    expect(s.state).toEqual(before)
  })

  it('本輪變化寫得出改成多少，標「你改的」', async () => {
    const { s, play } = stage()
    await play()
    set(s, { npc: ZHOU, affinity: 50, attitude: '覺得你變了' })
    const line = turnChanges(s).find((c) => c.manual)!
    expect(line.text).toBe('周以寧：好感改成 50、態度改成「覺得你變了」')
    expect(line.undoable).toBe(false)
  })

  it('重生成、回到這輪之前都不退回；那個版本裡 AI 又調整時從改過的值算起', async () => {
    const { s, play } = stage()
    await play({ commands: [{ type: 'adjust_relation', params: { npc: ZHOU, affinity: 5 } }] })
    expect(get(s).affinity).toBe(25)
    set(s, { npc: ZHOU, affinity: 60 })
    await regenerateTurn(s) // 萃取又 +5
    expect(get(s)).toMatchObject({ affinity: 65, trust: 15 })
    rewindTurn(s)
    expect(get(s)).toMatchObject({ affinity: 60, trust: 15 })
    eachBranchReplays(s)
  })

  it('玩家改過之後，更早的那幾筆關係變化不能再撤銷（撤銷會蓋掉玩家改的）；之後的照樣可以', async () => {
    const { s, play } = stage()
    await play({ commands: [{ type: 'adjust_relation', params: { npc: ZHOU, affinity: 5 } }, { type: 'set_attitude', params: { npc: ZHOU, attitude: '有點擔心你' } }] })
    const undoable = () => turnChanges(s).filter((c) => c.undoable).map((c) => c.text)
    expect(undoable()).toEqual(['周以寧：好感 +5', '周以寧的態度：有點擔心你'])
    set(s, { npc: ZHOU, affinity: 60 })
    expect(undoable()).toEqual([])
    await play({ commands: [{ type: 'adjust_relation', params: { npc: ZHOU, affinity: 5 } }] })
    expect(undoable()).toEqual(['周以寧：好感 +5'])
  })

  it('AI 不能用這個指令，指令說明裡也沒有', async () => {
    const { s, fake, play } = stage()
    await play({ commands: [{ type: 'set_relation', params: { npc: ZHOU, affinity: 99 } }] })
    expect(get(s).affinity).toBe(20)
    expect(JSON.stringify(fake.calls)).not.toContain('set_relation')
  })

  it('人物框的面板：好感、信任、態度各有一個改資料的按鈕（instant），輸入框先填現在的值', () => {
    const { s } = stage()
    const b = buttons(s).filter((x) => x.command.type === 'set_relation')
    expect(b).toHaveLength(3)
    expect(b.every((x) => x.instant === true && x.command.params.npc === ZHOU)).toBe(true)
    expect(b.map((x) => [x.ask.param, x.ask.kind ?? 'text', x.ask.value])).toEqual([
      ['affinity', 'number', '20'],
      ['trust', 'number', '15'],
      ['attitude', 'text', ATTITUDE],
    ])
    // 沒有態度時是空的輸入框
    expect(buttons(s, KEN).find((x) => x.ask?.param === 'attitude').ask.value ?? '').toBe('')
  })

  it('移除的人不列在狀態欄的「人際」；資料留著，恢復後照樣列', () => {
    const { s } = stage()
    expect(statusText(s)).toContain('周以寧')
    runInstant(s, { type: 'remove_person', params: { npcId: ZHOU } })
    expect(statusText(s)).not.toContain('好感 20')
    expect(set(s, { npc: ZHOU, affinity: 1 })).toEqual({ ok: false, reason: '沒有這個人' })
    runInstant(s, { type: 'restore_person', params: { npcId: ZHOU } })
    expect(statusText(s)).toContain('好感 20')
  })
})

describe('籌碼改成一句話（貢獻點 leverage 的值是字串）', () => {
  const says = (id: string, value: unknown): GameModule => any({ id, name: id, tier: 'common', initState: () => ({}), contributes: { leverage: (_c: any, npc: string) => (npc === ZHOU ? value : null) } })

  it('欠錢：人物檔案寫「你欠周以寧 ¥1,500」，多筆加總；沒有「籌碼」；還清就不見', async () => {
    const { s } = stage({ debts: [{ creditor: ZHOU, amount: 500 }, { creditor: ZHOU, amount: 1000 }] })
    expect(profile(s)).toContain('關係：好感 20、信任 15；你欠周以寧 ¥1,500；對方怎麼看你：')
    expect(q(s, 'relations.leverage', ZHOU)).toEqual(['你欠周以寧 ¥1,500'])
    expect(q(s, 'relations.leverage', KEN)).toEqual([])
    const debts = any(s.state.modules.economy).debts as { id: string; amount: number }[]
    await runTurn(s, '還錢', { commands: debts.map((d) => ({ type: 'repay', params: { debt: d.id, amount: d.amount } })), intent: false })
    expect(profile(s)).not.toContain('你欠')
    expect(q(s, 'relations.leverage', ZHOU)).toEqual([])
  })

  it('好幾個模組貢獻時依載入順序各一句；空白與不是字串的略過、不丟錯', () => {
    const { s } = stage({ modules: [says('x.a', '她看過你的日記'), says('x.b', '  '), says('x.c', { value: 5, why: '舊的寫法' }), says('x.d', 7)], debts: [{ creditor: ZHOU, amount: 500 }] })
    expect(q(s, 'relations.leverage', ZHOU)).toEqual(['你欠周以寧 ¥500', '她看過你的日記'])
    expect(profile(s)).toContain('；你欠周以寧 ¥500；她看過你的日記；對方怎麼看你：')
  })

  it('沒有關係紀錄、只有欠款的人：檔案照樣有那一句', () => {
    const { s } = stage({ debts: [{ creditor: KEN, amount: 300 }] })
    expect(profile(s, KEN)).toContain('關係：好感 0、信任 0；你欠阿Ken ¥300')
  })

  it('人物框：沒有「籌碼」的數值條；有理由時多一節「把柄與人情」，一句一列；沒有時整節不列', () => {
    const { s } = stage({ debts: [{ creditor: ZHOU, amount: 500 }] })
    expect(JSON.stringify(panel(s))).not.toContain('籌碼')
    expect(panel(s).sections.find((x: any) => x.title === '把柄與人情').rows.map((r: any) => r.text)).toEqual(['你欠周以寧 ¥500'])
    expect(JSON.stringify(panel(s, KEN))).not.toContain('把柄與人情')
    expect(rows(s, KEN).filter((r) => r.kind === 'meter').map((r) => r.label)).toEqual(['好感', '信任'])
  })

  it('查詢 get 不再有 leverage；經濟資料的 leverage 欄位拿掉，舊的世界包留著時略過、不算問題', () => {
    const { s } = stage({ economy: { leverage: { per: -1, points: '很多' } }, debts: [{ creditor: ZHOU, amount: 500 }] })
    expect(get(s)).not.toHaveProperty('leverage')
    expect(s.kernel.dataProblems(s.world).filter((p) => p.module === 'economy')).toEqual([])
    expect(q(s, 'relations.leverage', ZHOU)).toEqual(['你欠周以寧 ¥500'])
    expect(readJson(dataPath('base.json')).modules.economy).not.toHaveProperty('leverage')
  })
})
