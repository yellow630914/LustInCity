// 每個存檔記住自己的角色名單（ADR 0073；INV-137）：開局時的整份名單跟著存檔走，世界書之後怎麼改都不影響；
// 讀進來的名單照世界包的角色清理；名單不進狀態與快照。

import { describe, expect, it } from 'vitest'
import { availablePanels, statusTabs } from '../src/pipeline/panels'
import { createSession, newGameFromWorld, type Session } from '../src/pipeline/session'
import { allEvents, saveGame, switchBranch, type SavedGame } from '../src/pipeline/timeline'
import { regenerateTurn, rewindTurn, runTurn } from '../src/pipeline/turn'
import { loadWorld } from '../src/world/load'
import type { World, WorldPack } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { coreOf, eachBranchReplays, saveAndLoad, testSession, fullPacks } from './helpers'

const NAR = '你在樓下站了一會兒，雨慢慢停了。'.repeat(4)
const mods = lustincity.modules
const load = (...packs: unknown[]): World => loadWorld([...fullPacks(), ...packs]).world
const edits = (o: Record<string, unknown>) => ({ format: 'lic-world', version: 1, kind: 'addon', meta: { id: 'overrides', name: '玩家修改' }, ...o })
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v))

const W = load()
const ids = Object.keys(W.characters)
/** 還沒登場、也不在開局名單的兩個人：一個改名改描述，一個停用 */
const [renamed, disabled] = ids.filter((id) => !W.start!.npcIds!.includes(id)).slice(3, 5) as [string, string]
/** 玩家後來在世界書裡改過的世界 */
const changed = () => load(edits({ characters: [{ ...W.characters[renamed]!, name: '換掉的人', description: '全新的描述。' }], removeCharacters: [disabled] }))
/** 內建的人整批換掉：id 與名字都是新的，資料裡引用的 id 也一起改 */
const replaced = (): World => {
  let text = JSON.stringify(fullPacks())
  for (const id of ids) text = text.replaceAll(`"${id}"`, `"new_${id}"`)
  const packs = JSON.parse(text) as WorldPack[]
  for (const p of packs) p.characters = (p.characters ?? []).map((c, i) => ({ ...c, name: `新人${i + 1}號`, aliases: [] }))
  return loadWorld(packs).world
}

function play(world = load()) {
  const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: NAR, extraction: JSON.stringify({ narrativeLine: '閒晃' }) }, mods, { world: () => world })
  return { s, fake }
}
const reopen = (s: Session, world: World, data: Partial<SavedGame>) => createSession({ world, prompts: s.prompts, ai: s.ai, modules: mods, ...json(data) })
const visible = (s: Session, calls: { system: string; user: string }[]) => {
  const text = (v: unknown) => JSON.stringify(v, (k, x) => (k === 'command' || k === 'id' ? undefined : x))
  return [...calls.flatMap((c) => [c.system, c.user]), text(availablePanels(s)), text(statusTabs(s))].join('\n')
}

describe('存檔各記名單', () => {
  it('開局時的整份名單（停用的不在）寫進存檔；只有一份，不在狀態、時間線與事件裡', async () => {
    const { s } = play(changed())
    await runTurn(s, '看看四周')
    const data = json(saveGame(s))
    expect(data.characters.map((c) => c.id)).toEqual(ids.filter((id) => id !== disabled))
    expect(data.characters.find((c) => c.id === renamed)).toEqual({ ...W.characters[renamed], name: '換掉的人', description: '全新的描述。' })
    expect(JSON.stringify([data.state, data.timeline])).not.toContain('全新的描述')
    expect([...s.snapshots.values()].every((st) => !JSON.stringify(st).includes('全新的描述'))).toBe(true)
  })

  it('世界書改名、停用之後讀回來：名單和開局一樣，下一輪的提示詞一字不差；新開的遊戲用新的', async () => {
    const a = play()
    await runTurn(a.s, '看看四周')
    const data = json(saveGame(a.s))
    const next = async (world: World) => {
      const s = reopen(a.s, world, data)
      a.fake.calls.length = 0
      await runTurn(s, '去樓下走走')
      return { s, calls: a.fake.calls.map((c) => [c.task, c.system, c.user]) }
    }
    const same = await next(load())
    const later = await next(changed())
    expect(later.s.world.characters).toEqual(W.characters)
    expect(Object.keys(later.s.world.characters)).toEqual(ids)
    expect(later.calls).toEqual(same.calls)
    expect(later.calls.flat().join('\n')).toContain(W.characters[renamed]!.name)
    // 再存一次還是原本的名單
    expect(json(saveGame(later.s)).characters).toEqual(data.characters)
    const fresh = createSession({ world: changed(), prompts: a.s.prompts, ai: a.s.ai, modules: mods })
    expect(fresh.world.characters[renamed]!.name).toBe('換掉的人')
    expect(fresh.world.characters[disabled]).toBeUndefined()
  })

  it('只有角色跟著存檔：條目、地點、模組資料用現在的世界', () => {
    const { s } = play()
    const now = load(edits({ lore: [{ id: 'later', name: '後來加的', category: 'setting', keys: [], content: '內容', constant: true, enabled: true, order: 1 }], locations: [{ id: 'later_place', name: '後來蓋的樓', description: '' }] }))
    const back = reopen(s, now, saveGame(s))
    expect(back.world.lore).toEqual(now.lore)
    expect(back.world.locations).toEqual(now.locations)
    expect(back.world.modules).toEqual(now.modules)
    expect(back.world.characters).toEqual(W.characters)
  })

  it('內建的人整批換掉（id 也換了）：舊存檔照舊玩，畫面與提示詞沒有新的人也沒有 id；新遊戲只有新的人', async () => {
    const a = play()
    await runTurn(a.s, '看看四周')
    const now = replaced()
    const s = reopen(a.s, now, saveGame(a.s))
    a.fake.calls.length = 0
    await runTurn(s, '等一會兒', { commands: [{ type: 'wait', params: { minutes: 600 } }], intent: false })
    await runTurn(s, '去一樓', { commands: [{ type: 'move', params: { to: 'fsic_1f' } }], intent: false })
    await runTurn(s, '再等等', { commands: [{ type: 'wait', params: { minutes: 1430 } }], intent: false })
    const text = visible(s, a.fake.calls)
    expect(text).toContain(W.characters[renamed]!.name)
    expect(text).not.toContain('new_')
    expect(text).not.toMatch(/新人\d+號/)
    eachBranchReplays(s)
    const b = play(now)
    await runTurn(b.s, '看看四周')
    const fresh = visible(b.s, b.fake.calls)
    expect(fresh).toMatch(/新人\d+號/)
    expect(Object.keys(b.s.world.characters)).toEqual(ids.map((id) => `new_${id}`))
  })

  it('沒有名單的舊存檔：讀進來用當下的世界，下一次存檔就記下來', async () => {
    const { s } = play()
    await runTurn(s, '看看四周')
    const { characters: _, ...old } = saveGame(s)
    const back = reopen(s, changed(), old)
    expect(back.world.characters).toEqual(changed().characters)
    const again = reopen(s, load(), saveGame(back))
    expect(again.world.characters).toEqual(changed().characters)
    expect(coreOf(again.state)).toEqual(coreOf(s.state))
  })

  it('重生成、切換版本、倒回、存讀檔都是同一份名單，每個分支都能重播', async () => {
    const { s: first, fake } = play()
    await runTurn(first, '看看四周')
    const s = reopen(first, changed(), saveGame(first))
    await runTurn(s, '去樓下走走')
    const main = s.state.branchId!
    await regenerateTurn(s)
    switchBranch(s, main)
    rewindTurn(s)
    fake.calls.length = 0
    await runTurn(s, '再看看')
    expect(s.world.characters).toEqual(W.characters)
    expect(fake.calls.map((c) => c.user).join('\n')).not.toContain('換掉的人')
    eachBranchReplays(s)
    expect(allEvents(s).length).toBeGreaterThan(0)
    expect(saveAndLoad(s).world.characters).toEqual(W.characters)
  })
})

describe('讀進來的名單照世界包的角色清理', () => {
  const good = { id: 'old_friend', name: '老朋友', age: 30, description: '會彈吉他。' }
  const open = (characters: unknown) => {
    const { s } = play()
    return reopen(s, load(), { ...saveGame(s), characters: characters as SavedGame['characters'] })
  }

  it('未滿 18、沒寫年齡、年齡不是數字、沒有 id、不是物件的略過；其他人照用，遊戲照玩、再存就乾淨了', async () => {
    const s = open([good, { ...good, id: 'x1', age: 17 }, { ...good, id: 'x2', age: undefined }, { ...good, id: 'x3', age: '25' }, { ...good, id: 'x4', age: 17.9 }, { ...good, id: '' }, null, 3, 'x', []])
    expect(s.world.characters).toEqual({ old_friend: good })
    await runTurn(s, '看看四周')
    expect(saveGame(s).characters).toEqual([good])
  })

  it('欄位型別不對的只丟那一欄；同 id 用後面的；空的名單就是沒有人', () => {
    expect(open([{ ...good, aliases: ['小友', 3, ' '], tags: 'x', locationId: 5, extra: { a: 1 } }]).world.characters.old_friend).toEqual({ ...good, aliases: ['小友'] })
    expect(open([good, { ...good, name: '後面的' }]).world.characters.old_friend!.name).toBe('後面的')
    expect(open([]).world.characters).toEqual({})
  })

  it.each([null, 'x', 3, {}, { old_friend: good }])('不是清單（%j）：當成舊存檔，用當下的世界', (bad) => {
    expect(open(bad).world.characters).toEqual(W.characters)
  })

  it('開局的狀態也從清理過的名單來（沒有 state 只有名單時）', () => {
    const { s } = play()
    const start = W.start!.npcIds![0]!
    const back = createSession({ world: load(), prompts: s.prompts, ai: s.ai, modules: mods, characters: [{ ...W.characters[start]!, age: 16 }] })
    expect(back.state.npcs).toEqual({})
    expect(newGameFromWorld(W).npcs[start]).toBeDefined()
  })
})

it('名單上的人所在的地點後來沒有了：當成沒有固定地點，照樣玩，畫面與提示詞不出現地點的 id', async () => {
  const { s, fake } = play()
  const now = load()
  const gone = W.characters[renamed]!.locationId!
  const back = reopen(s, now, saveGame({ ...s, world: { ...s.world, characters: Object.fromEntries(Object.entries(s.world.characters).map(([id, c]) => [id, c.locationId === gone ? { ...c, locationId: 'torn_down' } : c])) } }))
  await runTurn(back, '去一樓', { commands: [{ type: 'move', params: { to: 'fsic_1f' } }], intent: false })
  await runTurn(back, '等一會兒', { commands: [{ type: 'wait', params: { minutes: 1430 } }], intent: false })
  expect(back.world.characters[renamed]!.locationId).toBe('torn_down')
  expect(visible(back, fake.calls)).not.toContain('torn_down')
})
