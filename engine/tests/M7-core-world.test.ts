// M7-core：停用內建人物（WorldPack.removeCharacters）、世界資料的提醒（worldProblems）、
// 引用不存在或已移除的人物時不壞、不露出 id（ADR 0046 §4、§6；INV-82）。

import { describe, expect, it } from 'vitest'
import { availableActions } from '../src/pipeline/actions'
import { runInstant } from '../src/pipeline/changes'
import { availablePanels, statusTabs } from '../src/pipeline/panels'
import { moduleCtx, worldProblems, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { loadWorld } from '../src/world/load'
import { sanitizeWorldPack } from '../src/world/pack'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { eachBranchReplays, saveAndLoad, testSession, fullPacks } from './helpers'

const any = (x: unknown) => x as any
const NAR = '你在樓下站了一會兒，雨慢慢停了。'.repeat(4)
const overrides = (o: Record<string, unknown>) => ({ format: 'lic-world', version: 1, kind: 'addon', meta: { id: 'overrides', name: '玩家修改' }, ...o })
const load = (...packs: unknown[]): World => loadWorld([...fullPacks(), ...packs]).world
const BUILTIN = Object.values(load().characters).map((c) => [c.id, c.name] as const)

function play(world: World, extraction: Record<string, unknown> = {}) {
  let intent: unknown[] = []
  const { session: s, fake } = testSession(
    { intent: () => JSON.stringify({ commands: intent.splice(0) }), narration: NAR, extraction: () => JSON.stringify({ narrativeLine: '閒晃', ...extraction }) },
    lustincity.modules,
    { world: () => world },
  )
  const turn = (commands: unknown[] = [], input = '繼續') => {
    intent = [...commands]
    return runTurn(s, input)
  }
  return { s, fake, turn }
}
/** 玩家與 AI 看得到的文字 */
const visible = (s: Session, fake: { calls: { system: string; user: string }[] }) =>
  [
    ...fake.calls.flatMap((c) => [c.system, c.user]),
    JSON.stringify(availablePanels(s), (k, v) => (k === 'command' || k === 'id' ? undefined : v)),
    JSON.stringify(statusTabs(s), (k, v) => (k === 'command' || k === 'id' ? undefined : v)),
    JSON.stringify(availableActions(s).map((a) => [a.label, a.disabled])),
  ].join('\n')

describe('WorldPack.removeCharacters', () => {
  it('疊加時拿掉前面的包與自己的同 id 人物；後面的包可以再加回來', () => {
    const [id] = BUILTIN[0]!
    const def = load().characters[id]!
    expect(load(overrides({ removeCharacters: [id] })).characters[id]).toBeUndefined()
    // 玩家改過又停用：修改留在包裡，拿掉停用就回來
    const edited = { ...def, name: '改過的名字' }
    expect(load(overrides({ characters: [edited], removeCharacters: [id] })).characters[id]).toBeUndefined()
    expect(load(overrides({ characters: [edited] })).characters[id]!.name).toBe('改過的名字')
    expect(load(overrides({ removeCharacters: [id] }), { ...overrides({ characters: [def] }), meta: { id: 'later', name: '後面的' } }).characters[id]!.name).toBe(def.name)
    // 其他人不受影響
    expect(Object.keys(load(overrides({ removeCharacters: [id] })).characters)).toHaveLength(BUILTIN.length - 1)
  })

  it('清洗：只留文字、去頭尾空白、不重複；空的不留；不存在的 id 沒有影響', () => {
    expect(sanitizeWorldPack(overrides({ removeCharacters: [' a ', 'a', 3, null, '', 'b'] })).pack.removeCharacters).toEqual(['a', 'b'])
    for (const bad of [[], '', 'a', null, undefined, {}]) expect(sanitizeWorldPack(overrides({ removeCharacters: bad })).pack, JSON.stringify(bad)).not.toHaveProperty('removeCharacters')
    expect(Object.keys(load(overrides({ removeCharacters: ['nobody'] })).characters)).toHaveLength(BUILTIN.length)
  })
})

describe('worldProblems：給世界書畫面的提醒', () => {
  it('內建的世界沒有問題；停用被引用的人物時說得出是哪個模組、哪一個人', () => {
    expect(worldProblems(load(), lustincity.modules)).toEqual([])
    const w = load()
    const start = w.start!.npcIds![0]!
    const got = worldProblems(load(overrides({ removeCharacters: [start] })), lustincity.modules)
    expect(got.length).toBeGreaterThan(0)
    expect(got).toContainEqual({ module: '人物', problem: `開局名單的 ${start} 不是世界包的人物` })
    for (const p of got) expect(p.module).not.toMatch(/^[a-z.]+$/)
  })

  it('人物的所在地不存在', () => {
    const def = { ...load().characters[BUILTIN[0]![0]]!, name: '迷路的人', locationId: 'nowhere' }
    expect(worldProblems(load(overrides({ characters: [def] })))).toContainEqual({ module: '人物', problem: '迷路的人的所在地 nowhere 不存在' })
  })

  it('沒有開局資料的世界也可以檢查', () => {
    const w = load()
    expect(() => worldProblems({ ...w, start: undefined } as unknown as World, lustincity.modules)).not.toThrow()
  })
})

describe('停用或移除任何一個內建人物，遊戲照常（INV-82）', () => {
  it('對照：沒有移除時，給萃取的人物名單寫得出每個人的 id（下面兩組檢查的是同一份文字）', async () => {
    const { s, fake, turn } = play(load())
    await turn()
    for (const [id] of BUILTIN) expect(visible(s, fake), id).toContain(id)
  })

  it.each(BUILTIN)('開局就停用 %s（%s）：玩兩輪、存讀檔都正常，畫面與提示詞沒有出現 id', async (id) => {
    const { s, fake, turn } = play(load(overrides({ removeCharacters: [id] })))
    expect(s.state.npcs[id]).toBeUndefined()
    await turn([{ type: 'wait', params: { minutes: 90 } }])
    await turn([{ type: 'move', params: { to: 'fsic_1f' } }])
    expect(visible(s, fake)).not.toContain(id)
    saveAndLoad(s)
    eachBranchReplays(s)
  })

  it.each(BUILTIN)('遊戲中移除 %s（%s）：玩兩輪都正常，畫面與提示詞沒有出現 id', async (id, name) => {
    const { s, fake, turn } = play(load())
    await turn()
    fake.calls.length = 0
    expect(runInstant(s, { type: 'remove_person', params: { npcId: id } })).toEqual({ ok: true })
    await turn([{ type: 'wait', params: { minutes: 90 } }])
    const r = await turn([{ type: 'move', params: { to: 'fsic_1f' } }])
    expect(r.brief.participants).not.toContain(id)
    expect(visible(s, fake)).not.toContain(id)
    expect(any(moduleCtx(s)).query('core.people.label', id)).toBe(name)
    eachBranchReplays(s)
  })

  it('房東被停用：看房的租約寫「房東」，不寫 id；遊戲中移除的照樣寫名字，租約照樣有效', async () => {
    const at = (w: World): World => any({ ...w, start: { ...w.start, locationId: 'fsic_2307' } })
    const landlord = any(load()).modules.housing.places.fsic_2307.landlord as string
    const offer = (s: Session) => JSON.stringify(any(s.state.modules).contract)
    const a = play(at(load(overrides({ removeCharacters: [landlord] }))))
    await runTurn(a.s, '看房', { commands: [{ type: 'ask_lease', params: {} }], intent: false })
    expect(offer(a.s)).toContain('"partyName":"房東"')
    expect(visible(a.s, a.fake)).not.toContain(landlord)
    const b = play(at(load()))
    const name = b.s.world.characters[landlord]!.name
    await runTurn(b.s, '看房', { commands: [{ type: 'ask_lease', params: {} }], intent: false })
    const before = offer(b.s)
    expect(before).toContain(`"partyName":"${name}"`)
    expect(runInstant(b.s, { type: 'remove_person', params: { npcId: landlord } })).toEqual({ ok: true })
    expect(offer(b.s)).toBe(before)
  })

  it('債主被移除：欠款照樣列著、照樣寫名字、照樣還得了（用名字或帳上的 id）', async () => {
    const [id, name] = BUILTIN[0]!
    const w = load()
    const start = any(w.start).modules
    const eco = { ...start.economy, debts: [{ creditor: id, amount: 300 }] }
    const { s, fake, turn } = play(any({ ...w, start: { ...w.start, modules: { ...start, economy: eco } } }))
    const debts = () => any(s.state.modules.economy).debts as { id: string; amount: number }[]
    expect(debts()).toHaveLength(1)
    runInstant(s, { type: 'remove_person', params: { npcId: id } })
    await turn()
    expect(fake.calls.filter((c) => c.task === 'narration').at(-1)!.user).toContain(name)
    expect(visible(s, fake)).not.toContain(id)
    await turn([{ type: 'repay', params: { debt: name, amount: 100 } }])
    expect(debts()[0]!.amount).toBe(200)
    await turn([{ type: 'repay', params: { debt: debts()[0]!.id, amount: 200 } }])
    expect(debts()).toEqual([])
    eachBranchReplays(s)
  })

  it('偶遇：玩家移除的人不會再被抽到；恢復之後又會', async () => {
    const [id] = BUILTIN[1]!
    const w = load()
    const table = { tables: [{ id: 't', on: { to: ['fsic_1f'] }, chance: 1, entries: [{ id: 'e', npc: id, text: '{npc}迎面走來' }] }] }
    const world: World = any({ ...w, modules: { ...w.modules, encounters: table }, start: { ...w.start, locationId: 'fsic_9f' } })
    const { s, turn } = play(world)
    const met = () => s.state.events.filter((e) => e.type === 'encounter_happened').length
    runInstant(s, { type: 'remove_person', params: { npcId: id } })
    const there = Object.keys(world.locations).find((l) => l !== 'fsic_1f' && l.startsWith('fsic_'))!
    await turn([{ type: 'move', params: { to: 'fsic_1f' } }])
    expect(met()).toBe(0)
    runInstant(s, { type: 'restore_person', params: { npcId: id } })
    await turn([{ type: 'move', params: { to: there } }])
    await turn([{ type: 'move', params: { to: 'fsic_1f' } }])
    expect(met()).toBeGreaterThan(0)
  })
})
