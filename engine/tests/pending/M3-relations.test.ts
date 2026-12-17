// M3-relations 的驗收測試（dev/work/M3-relations.md；12 章 §1；ADR 0031 §14）。
// 測試自己帶開局資料（world.start.modules.relations），人物用魔都迷途世界包的周以寧（在場）與阿Ken（還沒登場）。
// 工單完成前會失敗（模組還不存在）；型別上用 any 存取，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../../src/kernel/types'
import { undoChange } from '../../src/pipeline/changes'
import { moduleCtx, type Session } from '../../src/pipeline/session'
import { runTurn, type TurnResult } from '../../src/pipeline/turn'
import type { World } from '../../src/world/types'
// @ts-ignore 工單完成前還不存在
import { ATTITUDE_MAX, relationsModule } from '../../src/modules/common/relations'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from '../helpers'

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
    expect(g).toMatchObject({ title: '人際', icon: 'users', collapsed: true })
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
