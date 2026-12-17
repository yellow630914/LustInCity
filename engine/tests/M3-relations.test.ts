// M3-relations 的驗收測試（dev/work/M3-relations.md；12 章 §1；ADR 0031 §14）。
// 測試自己帶開局資料（world.start.modules.relations），人物用魔都迷途世界包的周以寧（在場）與阿Ken（還沒登場）。
// 型別上用 any 存取模組的狀態。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { undoChange } from '../src/pipeline/changes'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn, type TurnResult } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { ATTITUDE_MAX, relationsModule } from '../src/modules/common/relations'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any

const START_DATA = { roommate_zhou: { affinity: 20, trust: 15, attitude: '把你當成好相處的室友，但不太過問你的事' } }

function relSession(opts: { start?: unknown; modules?: GameModule[] } = {}) {
  const next: { intent: unknown[]; extraction: Record<string, unknown> } = { intent: [], extraction: {} }
  const world = (w: World): World => any({ ...w, modules: {}, start: { ...w.start, modules: { relations: opts.start ?? START_DATA } } })
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '以寧從房間探出頭來，和她聊了幾句。',
      extraction: () => {
        const out = JSON.stringify({ narrativeLine: '和室友聊天', facts: [], commands: [], ...next.extraction })
        next.extraction = {}
        return out
      },
    },
    [relationsModule, ...(opts.modules ?? [])],
    { world },
  )
  /** intent：意圖解析的指令；extraction：萃取的 JSON（commands、characters…） */
  const play = (intent: unknown[] = [], extraction: Record<string, unknown> = {}, input = '和以寧聊天') => {
    next.intent = [...intent]
    next.extraction = extraction
    return runTurn(s, input)
  }
  return { s, fake, play }
}

const cmd = (type: string, params: Record<string, unknown> = {}) => ({ type, params })
const rel = (s: Session) => any(s.state.modules.relations)
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(`relations.${name}`, ...args)
const change = (r: TurnResult, prefix: string) => r.changes.find((c) => c.text.startsWith(prefix))

describe('開局', () => {
  it('讀 start.modules.relations；沒有紀錄的人是 0 / 0；資料沒有問題', () => {
    const { s } = relSession()
    expect(rel(s).roommate_zhou).toMatchObject({ affinity: 20, trust: 15 })
    expect(q(s, 'get', 'roommate_zhou')).toMatchObject({ affinity: 20, trust: 15, leverage: 0, attitude: '把你當成好相處的室友，但不太過問你的事' })
    expect(q(s, 'get', 'bartender_ken')).toMatchObject({ affinity: 0, trust: 0, leverage: 0 })
    expect(any(s.kernel).dataProblems(s.world)).toEqual([])
  })

  it('開局的值夾在 −100–100；不是世界包角色的由 checkData 回報', () => {
    const { s } = relSession({ start: { roommate_zhou: { affinity: 500, trust: -500 }, nobody_here: { affinity: 10 } } })
    expect(rel(s).roommate_zhou).toMatchObject({ affinity: 100, trust: -100 })
    const problems = any(s.kernel).dataProblems(s.world)
    expect(problems.some((p: any) => p.module === 'relations' && String(p.problem).includes('nobody_here'))).toBe(true)
  })
})

describe('adjust_relation 與 set_attitude', () => {
  it('不設一次的上限，只夾 −100–100；事件記實際變化量；撤銷精確；用名字找人', async () => {
    const { s, play } = relSession()
    const r = await play([], { commands: [cmd('adjust_relation', { npc: '周以寧', affinity: 95, trust: -40, reason: '她幫了大忙' })] })
    expect(rel(s).roommate_zhou).toMatchObject({ affinity: 100, trust: -25 })
    const c = change(r, '周以寧：好感 +80、信任 -40')!
    expect(c).toMatchObject({ undoable: true, source: 'extraction' })
    expect(undoChange(s, c.eventId).ok).toBe(true)
    expect(rel(s).roommate_zhou).toMatchObject({ affinity: 20, trust: 15 })
  })

  it('不認得的人、主角、兩個都沒給的拒絕；世界包還沒登場的角色也能有關係', async () => {
    const { s, play } = relSession()
    const r = await play([], {
      commands: [
        cmd('adjust_relation', { npc: '不存在的人', affinity: 5 }),
        cmd('adjust_relation', { npc: s.state.protagonist.name, affinity: 5 }),
        cmd('adjust_relation', { npc: 'roommate_zhou' }),
        cmd('adjust_relation', { npc: '阿Ken', affinity: 5 }),
      ],
    })
    expect(r.rejected.some((x) => x.includes('沒有這個人'))).toBe(true)
    expect(r.rejected.some((x) => x.includes('不能和自己建立關係'))).toBe(true)
    expect(r.rejected.length).toBe(3)
    expect(rel(s).bartender_ken).toMatchObject({ affinity: 5, trust: 0 })
    expect(Object.keys(rel(s))).not.toContain(s.state.protagonist.name)
  })

  it('set_attitude：60 字以上照記，超過安全網才截；撤銷還原', async () => {
    const { s, play } = relSession()
    const long = '她'.repeat(120)
    const r = await play([], { commands: [cmd('set_attitude', { npc: 'roommate_zhou', attitude: long })] })
    expect(rel(s).roommate_zhou.attitude).toBe(long)
    expect(undoChange(s, change(r, '周以寧的態度')!.eventId).ok).toBe(true)
    expect(rel(s).roommate_zhou.attitude).toBe('把你當成好相處的室友，但不太過問你的事')
    await play([], { commands: [cmd('set_attitude', { npc: 'roommate_zhou', attitude: '她'.repeat(ATTITUDE_MAX + 50) })] })
    expect(rel(s).roommate_zhou.attitude.length).toBeLessThanOrEqual(ATTITUDE_MAX)
    expect(rel(s).roommate_zhou.attitude.length).toBeGreaterThan(60)
  })
})

describe('籌碼（貢獻點 leverage）', () => {
  const secret: GameModule = any({ id: 'x.secret', name: 'secret', tier: 'common', initState: () => ({}), contributes: { leverage: (_c: any, id: string) => (id === 'roommate_zhou' ? { value: 70, why: '知道她的秘密' } : null) } })
  const debt: GameModule = any({ id: 'x.debt', name: 'debt', tier: 'common', initState: () => ({}), contributes: { leverage: (_c: any, id: string) => (id === 'roommate_zhou' ? { value: 50, why: '欠她 ¥5,000' } : null) } })
  const junk: GameModule = any({ id: 'x.junk', name: 'junk', tier: 'common', initState: () => ({}), contributes: { leverage: () => ({ value: '很多', why: '寫錯的' }) } })

  it('收集別的模組的貢獻、夾在 0–100、帶理由；形狀不對的略過', () => {
    const { s } = relSession({ modules: [secret, debt, junk] })
    expect(q(s, 'leverage', 'roommate_zhou')).toEqual({ value: 100, why: ['知道她的秘密', '欠她 ¥5,000'] })
    expect(q(s, 'leverage', 'bartender_ken')).toEqual({ value: 0, why: [] })
    expect(q(s, 'get', 'roommate_zhou').leverage).toBe(100)
  })

  it('沒有指令能改籌碼', () => {
    const cmds = (relationsModule as GameModule).commands ?? []
    expect(cmds.map((c) => c.type).sort()).toEqual(['adjust_relation', 'set_attitude'])
    for (const c of cmds) expect(Object.keys(c.params ?? {})).not.toContain('leverage')
  })
})

describe('人物檔案、撤銷新人物', () => {
  it('正文的 prompt 在場人物有關係行（貢獻點 personProfile）', async () => {
    const { s, play } = relSession({ modules: [any({ id: 'x.debt2', name: 'debt2', tier: 'common', initState: () => ({}), contributes: { leverage: (_c: any, id: string) => (id === 'roommate_zhou' ? { value: 5, why: '欠她 ¥500' } : null) } })] })
    expect(any(moduleCtx(s)).gather('personProfile', 'roommate_zhou')).toEqual([{ module: 'relations', value: expect.stringContaining('關係：好感 20、信任 15、籌碼 5') }])
    expect(any(moduleCtx(s)).gather('personProfile', 'bartender_ken')).toEqual([])
    const r = await play()
    const narration = JSON.stringify(r.prompts.narration)
    expect(narration).toContain('關係：好感 20、信任 15、籌碼 5（欠她 ¥500）')
    expect(narration).toContain('把你當成好相處的室友')
  })

  it('撤銷新人物時關係一起清掉', async () => {
    const { s, play } = relSession()
    await play([], {
      characters: [{ new: true, name: '阿青', age: 25, description: '新搬來的鄰居', role: 'present' }],
      commands: [cmd('adjust_relation', { npc: '阿青', affinity: 10, trust: 5 })],
    })
    const id = moduleCtx(s).entities.find('npc', '阿青')[0]!.id
    expect(rel(s)[id]).toMatchObject({ affinity: 10, trust: 5 })
    const created = s.state.events.find((e) => e.type === 'npc_created' && JSON.stringify(e.payload).includes('阿青'))!
    expect(undoChange(s, created.id).ok).toBe(true)
    expect(rel(s)[id]).toBeUndefined()
  })
})

describe('介面', () => {
  it('人物頁的關係面板（不在主角頁）；狀態欄「人際」預設摺疊', async () => {
    const { s, play } = relSession()
    const panels = any(s.kernel).panels(moduleCtx(s), 'person', 'roommate_zhou')
    const p = panels.find((x: any) => x.id === 'relations.person')
    expect(p).toMatchObject({ title: '關係', scope: 'person' })
    const rows = p.sections[0].rows
    expect(rows[0]).toMatchObject({ label: '好感', kind: 'meter', value: 20, min: -100, max: 100 })
    expect(rows[1]).toMatchObject({ label: '信任', kind: 'meter', value: 15, min: -100, max: 100 })
    expect(rows[2]).toMatchObject({ label: '籌碼', kind: 'meter', value: 0, min: 0, max: 100 })
    expect(p.sections[1].rows[0].text).toBe('把你當成好相處的室友，但不太過問你的事')
    expect(any(s.kernel).panels(moduleCtx(s), 'person', 'pc').some((x: any) => x.id === 'relations.person')).toBe(false)

    const g = any(s.kernel.status(moduleCtx(s))).find((x: any) => x.id === 'relations')
    expect(g).toMatchObject({ title: '人際', icon: 'users' })
    expect(g?.collapsed).toBeFalsy() // 自己一頁，不預設摺疊（ADR 0035）
    expect(g.items[0]).toMatchObject({ label: '周以寧', text: '好感 20｜信任 15' })
    // 這一輪周以寧在場（萃取的人物標籤）；阿Ken 只是被談到、好感信任加得多
    await play([], { characters: [{ id: 'roommate_zhou', role: 'present' }], commands: [cmd('adjust_relation', { npc: '阿Ken', affinity: 40, trust: 40 })] })
    const g2 = any(s.kernel.status(moduleCtx(s))).find((x: any) => x.id === 'relations')
    // 最近在場的在前（lastSeenTurn），再依 |好感|＋|信任|
    expect(g2.items.map((i: any) => i.label)).toEqual(['周以寧', '阿Ken'])
  })

  it('沒有任何紀錄時不顯示狀態欄群組', () => {
    const { s } = relSession({ start: {} })
    expect(any(s.kernel.status(moduleCtx(s))).some((x: any) => x.id === 'relations')).toBe(false)
  })
})

describe('重播與存檔', () => {
  it('重播一致、存讀檔一致', async () => {
    const { s, play } = relSession()
    await play([cmd('adjust_relation', { npc: '周以寧', affinity: -10 })], { commands: [cmd('set_attitude', { npc: '周以寧', attitude: '覺得你最近怪怪的' })] })
    await play([], { commands: [cmd('adjust_relation', { npc: '阿Ken', trust: 8 })] })
    eachBranchReplays(s)
    const loaded = saveAndLoad(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
  })
})

describe('INV-47（relations 的部分）：好感、信任在 −100–100，籌碼在 0–100 且只由貢獻點衍生', () => {
  const big: GameModule = any({ id: 'x.big', name: 'big', tier: 'common', initState: () => ({}), contributes: { leverage: () => ({ value: 1e9, why: '很大' }) } })
  const neg: GameModule = any({ id: 'x.neg', name: 'neg', tier: 'common', initState: () => ({}), contributes: { leverage: () => ({ value: -500, why: '負的' }) } })

  it('任何來源、任何數字（含極端、文字數字）之後，好感與信任都是 −100–100 的整數；撤銷後回到原值', async () => {
    const { s, play } = relSession()
    const inputs = [1e9, -1e9, 33.6, -0.4, '50', '-70', Number.MAX_VALUE, -Number.MAX_VALUE, 7, 0]
    for (const a of inputs) {
      await play([], { commands: [cmd('adjust_relation', { npc: 'roommate_zhou', affinity: a, trust: a })] })
      for (const r of Object.values<any>(rel(s))) {
        for (const v of [r.affinity, r.trust]) {
          expect(Number.isInteger(v)).toBe(true)
          expect(v).toBeGreaterThanOrEqual(-100)
          expect(v).toBeLessThanOrEqual(100)
        }
      }
    }
    // 不是有限數字的拒絕，狀態不變
    const before = structuredClone(rel(s))
    const r = await play([], { commands: [cmd('adjust_relation', { npc: 'roommate_zhou', affinity: Infinity, trust: 'x' }), cmd('adjust_relation', { npc: 'roommate_zhou', affinity: null })] })
    expect(r.rejected.length).toBe(2)
    expect(rel(s)).toEqual(before)
  })

  it('籌碼永遠在 0–100：貢獻再大、再負都夾住；開局資料的極端值也夾住', () => {
    const a = relSession({ modules: [big] })
    expect(q(a.s, 'leverage', 'roommate_zhou').value).toBe(100)
    expect(q(a.s, 'get', 'roommate_zhou').leverage).toBe(100)
    const b = relSession({ modules: [neg] })
    expect(q(b.s, 'leverage', 'roommate_zhou').value).toBe(0)
    const c = relSession({ start: { roommate_zhou: { affinity: Infinity, trust: '999999' } } })
    expect(rel(c.s).roommate_zhou).toMatchObject({ affinity: 0, trust: 100 })
  })

  it('沒有任何指令、事件能直接寫籌碼；狀態裡也沒有籌碼欄位', async () => {
    const { s, play } = relSession({ modules: [big] })
    const cmds = (relationsModule as GameModule).commands ?? []
    for (const c of cmds) expect(JSON.stringify(c.params)).not.toContain('leverage')
    const r = await play([], { commands: [cmd('adjust_relation', { npc: 'roommate_zhou', leverage: 50 }), cmd('set_leverage', { npc: 'roommate_zhou', value: 0 })] })
    expect(r.rejected.length).toBe(2)
    expect(JSON.stringify(rel(s))).not.toContain('leverage')
    expect(q(s, 'leverage', 'roommate_zhou').value).toBe(100)
  })
})

describe('邊角', () => {
  it('同名的好幾個人拒絕、請用 id；用 id 可以指定', async () => {
    const { s, play } = relSession()
    await play([], { characters: [{ new: true, name: '小雅', age: 25, description: '店員', role: 'present' }] })
    await play([], { characters: [{ new: true, name: '小雅', age: 30, description: '房東', role: 'present' }] })
    const twins = moduleCtx(s).entities.find('npc', '小雅')
    expect(twins.length).toBe(2)
    const r = await play([], { commands: [cmd('adjust_relation', { npc: '小雅', affinity: 5 })] })
    expect(r.rejected.some((x) => x.includes('有好幾個〈小雅〉，請用 id'))).toBe(true)
    await play([], { commands: [cmd('adjust_relation', { npc: twins[0]!.id, affinity: 5 })] })
    expect(rel(s)[twins[0]!.id]).toMatchObject({ affinity: 5 })
  })

  it('兩個變化量都是 0、態度和現在一樣時不發事件；回到 0 / 0 且沒有態度的紀錄拿掉', async () => {
    const { s, play } = relSession({ start: {} })
    const r1 = await play([], { commands: [cmd('adjust_relation', { npc: '周以寧', affinity: 0, trust: 0 })] })
    expect(r1.changes.some((c) => c.text.includes('好感'))).toBe(false)
    expect(rel(s).roommate_zhou).toBeUndefined()
    const r2 = await play([], { commands: [cmd('adjust_relation', { npc: '周以寧', affinity: 12 })] })
    expect(rel(s).roommate_zhou).toMatchObject({ affinity: 12, trust: 0 })
    expect(undoChange(s, change(r2, '周以寧：好感 +12')!.eventId).ok).toBe(true)
    expect(rel(s).roommate_zhou).toBeUndefined()
    const a = await play([], { commands: [cmd('set_attitude', { npc: '周以寧', attitude: '客氣但保持距離' })] })
    expect(undoChange(s, change(a, '周以寧的態度')!.eventId).ok).toBe(true)
    expect(rel(s).roommate_zhou).toBeUndefined()
    await play([], { commands: [cmd('set_attitude', { npc: '周以寧', attitude: '客氣但保持距離' })] })
    const again = await play([], { commands: [cmd('set_attitude', { npc: '周以寧', attitude: '客氣但保持距離' })] })
    expect(again.changes.some((c) => c.text.startsWith('周以寧的態度'))).toBe(false)
    expect(rel(s).roommate_zhou.attitude).toBe('客氣但保持距離')
  })

  it('空白態度拒絕；開局資料格式錯的由 checkData 回報、不擋開局', async () => {
    const { s, play } = relSession()
    const r = await play([], { commands: [cmd('set_attitude', { npc: '周以寧', attitude: '   ' })] })
    expect(r.rejected.length).toBe(1)
    const bad = relSession({ start: { roommate_zhou: { affinity: 'abc', attitude: 5 }, bartender_ken: 'x' } })
    const problems: any[] = any(bad.s.kernel).dataProblems(bad.s.world)
    expect(problems.length).toBeGreaterThanOrEqual(3)
    expect(rel(bad.s).roommate_zhou).toBeUndefined()
    expect(s).toBeDefined()
  })
})
