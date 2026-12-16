// M1-entities（ADR 0009、0011）：L3 實體的建立與辨識。
// 人物與地點都有別名；萃取對名單上的實體回報 id，新的才回報名字；名字先正規化（簡繁、全形、空白）再比對；
// 人物標籤裡的未知角色照正文建檔（年齡驗證）；同名的兩個人以 id 分開；玩家要去世界裡沒有的地方，合理的照玩家的描述新建。

import { describe, expect, it } from 'vitest'
import type { FakeReply } from '../src/ai/fake'
import type { Command } from '../src/core/types'
import { adultAge, checkAge } from '../src/core/validate'
import { Kernel, KernelError, type GameModule, type LocationDef } from '../src/kernel'
import { CORE_MODULES, NPC_DESC_MAX, NPC_NAME_MAX, npcKind } from '../src/modules/core'
import { undoChange } from '../src/pipeline/changes'
import { KNOWN_MAX, knownList } from '../src/pipeline/extract'
import { resolveCommands } from '../src/pipeline/resolve'
import { locationOf, moduleCtx, personAliases, personName, type Session } from '../src/pipeline/session'
import { runTurn, type TurnResult } from '../src/pipeline/turn'
import { SHOP_FIXTURE_ID, shopFixture, type ShopFixtureState } from '../src/testing/fixtures'
import { cleanName, nameKey, sameName, spellingIn } from '../src/world/names'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'
import { defaultPromptSet } from '../src/prompts/defaults'
import { loadPromptSet } from '../src/prompts/promptset'
import { createSession, newGameFromWorld } from '../src/pipeline/session'

const NAR = '你在吧台邊坐下，蘇曼端著酒杯走過來，周以寧的訊息在手機上亮起。'.repeat(3)
const NONE = '{"commands":[]}'
const ex = (o: object) => JSON.stringify({ narrativeLine: '一輪過去', ...o })

/** 依序回傳的假回應；函式在送出時才求值（後面的回應要用前面幾輪才產生的 id） */
function script(...replies: (string | (() => string))[]): FakeReply {
  let i = 0
  return () => {
    const r = replies[Math.min(i++, replies.length - 1)]!
    return typeof r === 'function' ? r() : r
  }
}

function session(extraction: FakeReply, intent: FakeReply = NONE, modules: GameModule[] = []) {
  return testSession({ intent, narration: NAR, extraction }, modules)
}

const npcsNamed = (s: Session, name: string) => Object.values(s.state.npcs).filter((n) => n.name === name)
const idOf = (s: Session, name: string) => npcsNamed(s, name)[0]!.id
/** 本輪變化裡某一種的文字（預設：狀態變化；時間的變化不看） */
const lines = (r: Pick<TurnResult, 'changes'>, kind = 'change') => r.changes.filter((c) => c.kind === kind && c.icon !== 'clock').map((c) => c.text)
const place = (s: Session, ref: string) => moduleCtx(s).query<LocationDef>('core.space.find', ref)
const newPlaces = (s: Session) => moduleCtx(s).query<LocationDef[]>('core.space.places')!
const cmd = (type: string, params: Record<string, unknown>, source: Command['source'], id = `${type}-${source}`): Command => ({ id, type, params, source, tier: 3 })
const lastExtraction = (fake: { calls: { task: string; user: string }[] }) => fake.calls.filter((c) => c.task === 'extraction').at(-1)!.user
const replays = (s: Session, base: Session['state']) => expect(coreOf(s.kernel.replay(base, s.state.events))).toEqual(coreOf(s.state))
/** 世界包寫的別名（測試用的叫法刻意和世界包的不同；世界包加了別名，預期照樣成立） */
const worldAliases = (s: Session, id: string) => [...(s.world.characters[id]?.aliases ?? s.world.locations[id]?.aliases ?? [])]

describe('INV-23 名字的正規化（world/names.ts）', () => {
  it('簡繁、全形、大小寫、空白、間隔號與引號都摺成同一個比對鍵', () => {
    expect(nameKey('周以寧')).toBe(nameKey('周以宁'))
    expect(nameKey('巷口的舊書店')).toBe(nameKey('巷口的旧书店'))
    expect(nameKey('阿Ken')).toBe(nameKey('阿 ＫＥＮ'))
    expect(nameKey('「小林」')).toBe(nameKey('小林'))
    expect(nameKey('安娜·卡列尼娜')).toBe(nameKey('安娜・卡列尼娜'))
    // 一個簡體字對應好幾個繁體字：往簡體摺，「范」「頭髮」的簡體寫法才認得出來
    expect(sameName('范曉', '范晓')).toBe(true)
    expect(sameName('頭髮', '头发')).toBe(true)
    expect(sameName('小雅', '小雨')).toBe(false)
    expect(nameKey('   ')).toBe('')
  })

  it('顯示的名字照正文的寫法；整理名字時去掉多餘的空白與外層引號、截到上限', () => {
    expect(spellingIn('蘇曼端著酒杯走過來', '苏曼')).toBe('蘇曼')
    expect(spellingIn('Ken哥擦著杯子', 'ｋｅｎ哥')).toBe('Ken哥')
    expect(spellingIn('沒有提到', '蘇曼')).toBeUndefined()
    expect(cleanName('  「小　林」 ', 20)).toBe('小 林')
    expect([...cleanName('很長的名字'.repeat(10), 30)]).toHaveLength(30)
  })
})

describe('INV-23 人物：同一個人換了稱呼', () => {
  it('名單上的人寫 id：新的稱呼記成別名，之後只寫稱呼也認得出來；不重複建檔', async () => {
    let su = ''
    const { session: s } = session(
      script(
        ex({ characters: [{ new: true, name: '蘇曼', age: 31, description: '穿套裝的女人', role: 'present' }] }),
        // 第二輪：萃取寫 id，正文叫她「蘇小姐」「曼姐」
        () => ex({ characters: [{ id: su, name: '蘇小姐', role: 'present', aliases: ['曼姐'] }] }),
        // 第三輪：萃取沒有寫 id，只寫稱呼
        ex({ characters: [{ name: '曼姐', role: 'mentioned' }], npcNotes: [{ name: '蘇小姐', note: '在大樓裡做中介' }] }),
      ),
    )
    const base = structuredClone(s.state)
    await runTurn(s, '喝一杯')
    su = idOf(s, '蘇曼')
    expect(su).toMatch(/^npc_/)
    const r2 = await runTurn(s, '聊天')
    expect(lines(r2)).toEqual(['蘇曼又叫「蘇小姐」', '蘇曼又叫「曼姐」'])
    for (const c of r2.changes.filter((x) => x.text.includes('又叫'))) expect(c).toMatchObject({ icon: 'link', source: 'extraction', undoable: true })
    expect(s.state.npcs[su]!.aliases).toEqual(['蘇小姐', '曼姐'])
    expect(personAliases(s, su)).toEqual(['蘇小姐', '曼姐'])
    expect(r2.record.characters).toEqual([{ id: su, name: '蘇曼', role: 'present' }])
    const r3 = await runTurn(s, '再聊')
    expect(npcsNamed(s, '蘇曼')).toHaveLength(1)
    expect(Object.keys(s.state.npcs).sort()).toEqual(['roommate_zhou', su].sort())
    expect(r3.record.characters).toEqual([{ id: su, name: '蘇曼', role: 'mentioned' }])
    expect(s.state.npcs[su]!.facts.map((f) => f.text)).toEqual(['在大樓裡做中介'])
    expect(r3.warnings).toEqual([])
    replays(s, base)
    expect(saveAndLoad(s).state.npcs[su]).toEqual(s.state.npcs[su])
  })

  it('世界包的角色：寫 id 和新稱呼 → 別名；之後只寫稱呼也認得；還沒登場的世界包角色用名字（全形、空白）也認得', async () => {
    const { session: s } = session(
      script(
        ex({ characters: [{ id: 'roommate_zhou', name: '周大小姐', role: 'present' }] }),
        ex({ characters: [{ name: '周大小姐', role: 'present' }, { name: '阿 ＫＥＮ', role: 'mentioned' }] }),
      ),
    )
    const r1 = await runTurn(s, '叫室友')
    expect(s.state.npcs.roommate_zhou!.aliases).toEqual([...worldAliases(s, 'roommate_zhou'), '周大小姐'])
    const line = r1.changes.find((c) => c.text === '周以寧又叫「周大小姐」')!
    expect(line).toMatchObject({ icon: 'link', undoable: true })
    const r2 = await runTurn(s, '出門')
    expect(r2.record.characters).toEqual([
      { id: 'roommate_zhou', name: '周以寧', role: 'present' },
      { id: 'bartender_ken', name: '阿Ken', role: 'mentioned' },
    ])
    expect(Object.keys(s.state.npcs).sort()).toEqual(['bartender_ken', 'roommate_zhou'])
    // 只是寫法不同（全形、空白）不算新的稱呼
    expect(s.state.npcs.bartender_ken!.aliases).toEqual(worldAliases(s, 'bartender_ken'))
    // 只能撤銷最新一輪的：第一輪的別名已經不能撤銷
    expect(undoChange(s, line.eventId).ok).toBe(false)
  })

  it('撤銷別名：別名拿掉，之後只寫那個稱呼就認不出來', async () => {
    const { session: s } = session(ex({ characters: [{ id: 'roommate_zhou', role: 'present', aliases: ['周大姐頭'] }] }))
    const r = await runTurn(s, '叫室友')
    const line = r.changes.find((c) => c.text === '周以寧又叫「周大姐頭」')!
    expect(undoChange(s, line.eventId).ok).toBe(true)
    expect(s.state.npcs.roommate_zhou!.aliases).toEqual(worldAliases(s, 'roommate_zhou'))
    expect(moduleCtx(s).entities.find('npc', '周大姐頭')).toEqual([])
  })
})

describe('INV-23 人物：同名的兩個人', () => {
  it('萃取標新的人：同名也另外建檔，以 id 分開；名單附描述讓 AI 分辨；只寫名字時取最近出現的並警告', async () => {
    const { session: s, fake } = session(
      script(
        ex({ characters: [{ new: true, name: '小雅', age: 25, description: '咖啡店店員', role: 'present' }] }),
        ex({ characters: [{ new: true, name: '小雅', age: 40, description: '房東太太', role: 'mentioned' }] }),
        ex({ characters: [{ name: '小雅', role: 'present' }] }),
      ),
    )
    const base = structuredClone(s.state)
    await runTurn(s, '買咖啡')
    const a = idOf(s, '小雅')
    const r2 = await runTurn(s, '回家')
    const both = npcsNamed(s, '小雅')
    expect(both).toHaveLength(2)
    const b = both.find((n) => n.id !== a)!.id
    expect(s.state.npcs[b]).toMatchObject({ age: 40, description: '房東太太', origin: 'narrative' })
    expect(r2.record.characters).toEqual([{ id: b, name: '小雅', role: 'mentioned' }])
    // 同名的新人物照樣建立，本輪變化多一行提示（不擋、不能撤銷；ADR 0015）
    expect(lines(r2)).toEqual(['新人物：小雅（40 歲）', '新人物「小雅」和既有人物同名'])
    expect(r2.changes.find((c) => c.text === '新人物「小雅」和既有人物同名')).toMatchObject({ undoable: false, source: 'extraction' })
    // 介面用的名稱：同名的加上描述分辨
    expect(personName(s, a)).toBe('小雅（25 歲，咖啡店店員）')
    expect(personName(s, b)).toBe('小雅（40 歲，房東太太）')
    expect(personName(s, 'roommate_zhou')).toBe('周以寧')
    expect(personName(s, 'pc')).toBe('林夏')
    // 第三輪：萃取的名單兩位都列出（id 與描述）
    const r3 = await runTurn(s, '再去買咖啡')
    const prompt = lastExtraction(fake)
    expect(prompt).toContain(`- ${a}：小雅（25 歲，咖啡店店員）`)
    expect(prompt).toContain(`- ${b}：小雅（40 歲，房東太太）`)
    // 只寫名字：記在最近出現（在場）的那一位，並警告
    expect(r3.record.characters).toEqual([{ id: a, name: '小雅', role: 'present' }])
    expect(r3.warnings).toContain('「小雅」有 2 位，萃取沒有寫是哪一位：記在最近出現的那一位')
    expect(npcsNamed(s, '小雅')).toHaveLength(2)
    replays(s, base)
  })

  it('寫 id 的就是那一位；同一輪寫了兩次的新的人只建一次', async () => {
    let a = ''
    const { session: s } = session(
      script(
        ex({
          characters: [
            { new: true, name: '小雅', age: 25, description: '店員', role: 'mentioned' },
            { new: true, name: '小雅', age: 25, description: '店員', role: 'present' },
          ],
        }),
        () => ex({ characters: [{ new: true, name: '小雅', age: 40, description: '房東', role: 'present' }, { id: a, role: 'mentioned' }] }),
      ),
    )
    const r1 = await runTurn(s, '買咖啡')
    expect(npcsNamed(s, '小雅')).toHaveLength(1)
    a = idOf(s, '小雅')
    // 同一個人寫了兩次：取最強的標籤
    expect(r1.record.characters).toEqual([{ id: a, name: '小雅', role: 'present' }])
    const r2 = await runTurn(s, '回家')
    const b = npcsNamed(s, '小雅').find((n) => n.id !== a)!.id
    expect(r2.record.characters).toEqual([
      { id: b, name: '小雅', role: 'present' },
      { id: a, name: '小雅', role: 'mentioned' },
    ])
  })

  it('舊格式（newNpcs、characters 只寫名字）：沒有標新的人，同名就看成同一個', async () => {
    const { session: s } = session(
      script(
        ex({ characters: [{ name: '蘇曼', role: 'present' }], newNpcs: [{ name: '蘇曼', age: 31, description: '穿套裝的女人' }] }),
        ex({ characters: [{ name: '蘇曼', role: 'present' }], newNpcs: [{ name: '蘇曼', age: 31, description: '又寫了一次' }] }),
      ),
    )
    const r1 = await runTurn(s, '喝一杯')
    expect(lines(r1)).toEqual(['新人物：蘇曼（31 歲）'])
    const r2 = await runTurn(s, '再喝一杯')
    expect(npcsNamed(s, '蘇曼')).toHaveLength(1)
    expect(lines(r2)).toEqual([])
    expect(r2.record.characters.map((c) => c.name)).toEqual(['蘇曼'])
  })

  it('萃取寫了名單上沒有的 id、又沒有名字：不記錄，警告', async () => {
    const { session: s } = session(ex({ characters: [{ id: 'npc_zzz', role: 'present' }] }))
    const r = await runTurn(s, '看看')
    expect(r.record.characters).toEqual([])
    expect(r.warnings).toContain('萃取寫的人物「npc_zzz」不在名單上，沒有記錄')
  })
})

describe('INV-23 人物與地點：簡繁混用', () => {
  it('簡體寫的名字認得出繁體的人；新角色的名字照正文的寫法（繁體）建檔', async () => {
    const { session: s } = session(
      script(
        ex({ characters: [{ name: '周以宁', role: 'present' }, { new: true, name: '苏曼', age: 31, description: '穿套装的女人', role: 'present' }] }),
        ex({ characters: [{ name: '苏曼', role: 'mentioned' }, { name: '周 以寧', role: 'mentioned' }] }),
      ),
    )
    const r1 = await runTurn(s, '喝一杯')
    // 簡體的「周以宁」就是室友（不是新的人，也不記成別名：只是寫法不同）
    expect(r1.record.characters.map((c) => c.id)).toEqual(['roommate_zhou', idOf(s, '蘇曼')])
    expect(s.state.npcs.roommate_zhou!.aliases).toEqual(worldAliases(s, 'roommate_zhou'))
    // 正文是繁體的「蘇曼」：照正文建檔
    expect(npcsNamed(s, '蘇曼')).toHaveLength(1)
    expect(npcsNamed(s, '苏曼')).toHaveLength(0)
    expect(lines(r1)).toEqual(['新人物：蘇曼（31 歲）'])
    const r2 = await runTurn(s, '聊天')
    expect(r2.record.characters.map((c) => c.name)).toEqual(['蘇曼', '周以寧'])
    expect(Object.keys(s.state.npcs)).toHaveLength(2)
    expect(lines(r2)).toEqual([])
  })

  it('地點：簡體寫的地名認得出繁體的地點', async () => {
    const { session: s } = session(
      script(ex({ scene: { location: '巷口的舊書店', description: '堆滿二手書的小店' } }), ex({ scene: { location: 'old_compound' } }), ex({ scene: { location: '巷口的旧书店' } })),
    )
    for (const t of ['出門', '回家', '再出門']) await runTurn(s, t)
    expect(newPlaces(s).map((p) => p.name)).toEqual(['巷口的舊書店'])
    expect(s.state.locationId).toBe(place(s, '巷口的舊書店')!.id)
    expect(place(s, '巷口的舊書店')!.aliases).toBeUndefined()
  })
})

describe('INV-1、INV-24 人物：人物標籤裡的未知角色', () => {
  it('沒有標新的人、名單上也沒有：照正文建檔並放進人物標籤；年齡缺少、看不懂或未滿 18 時照 18 歲建立（ADR 0015）', async () => {
    const { session: s } = session(
      ex({
        characters: [
          { name: '書店老闆', role: 'present', age: 58, description: '戴老花眼鏡的男人' },
          { name: '保全', role: 'present' },
          { new: true, name: '學弟', age: 12, description: 'x', role: 'present' },
          { name: '店員', role: 'mentioned', age: '二十多歲' },
          { new: true, name: '常客', age: '三十', role: 'mentioned' },
          { new: true, name: '店長', age: 41.7, role: 'mentioned' },
        ],
      }),
    )
    const r = await runTurn(s, '逛書店')
    expect(r.record.characters.map((c) => c.name)).toEqual(['書店老闆', '保全', '學弟', '店員', '常客', '店長'])
    expect(s.state.npcs[idOf(s, '書店老闆')]).toMatchObject({ age: 58, origin: 'narrative', description: '戴老花眼鏡的男人' })
    expect(['保全', '學弟', '店員', '常客', '店長'].map((n) => s.state.npcs[idOf(s, n)]!.age)).toEqual([18, 18, 18, 18, 41])
    expect(lines(r)).toEqual(['新人物：書店老闆（58 歲）', '新人物：保全（18 歲）', '新人物：學弟（18 歲）', '新人物：店員（18 歲）', '新人物：常客（18 歲）', '新人物：店長（41 歲）'])
    expect(lines(r, 'rejected')).toEqual([])
    expect(r.rejected).toEqual([])
    // INV-1：存進狀態的年齡一律通過年齡檢查
    for (const n of Object.values(s.state.npcs)) expect(checkAge(n.age).ok, n.name).toBe(true)
  })

  it('INV-1：年齡的結構保證（adultAge）：缺少、看不懂、未滿 18 一律是 18，其餘取整數；結果都通過 checkAge', () => {
    const cases: [unknown, number][] = [[undefined, 18], [null, 18], ['', 18], ['二十多歲', 18], [12, 18], [-3, 18], ['17 歲', 18], [Number.NaN, 18], [Infinity, 18], [18, 18], [25, 25], ['25 歲', 25], [33.9, 33]]
    for (const [v, want] of cases) {
      expect(adultAge(v), String(v)).toBe(want)
      expect(checkAge(adultAge(v)).ok).toBe(true)
    }
  })

  it('年齡寫成「25 歲」也看得懂；名字與描述截在安全網（ADR 0021）', async () => {
    const { session: s } = session(ex({ characters: [{ new: true, name: '很長的名字'.repeat(10), age: '25 歲', description: '描述'.repeat(400), role: 'present' }] }))
    await runTurn(s, '看看')
    const n = Object.values(s.state.npcs).find((x) => x.origin === 'narrative')!
    expect(n.age).toBe(25)
    expect([...n.name]).toHaveLength(NPC_NAME_MAX)
    expect([...n.description]).toHaveLength(NPC_DESC_MAX)
  })

  it('撤銷新人物：人物標籤與紀要文字都拿掉那個人', async () => {
    const { session: s } = session(ex({ characters: [{ new: true, name: '蘇曼', age: 31, description: '穿套裝的女人', role: 'present' }] }))
    const r = await runTurn(s, '喝一杯')
    expect(r.record.text).toContain('蘇曼')
    expect(undoChange(s, r.changes.find((c) => c.text === '新人物：蘇曼（31 歲）')!.eventId).ok).toBe(true)
    const rec = s.state.records.at(-1)!
    expect(rec.characters).toEqual([])
    expect(rec.text).not.toContain('蘇曼')
  })
})

describe('INV-23 人物：主角不會被建成人物', () => {
  it('主角的名字與正文用過的稱呼都認得是主角；和主角同名的另一個人要標新的人', async () => {
    const { session: s } = session(
      script(
        ex({ characters: [{ name: '林夏', role: 'present' }, { id: 'pc', aliases: ['小林', '周以寧'] }] }),
        ex({ characters: [{ name: '小林', role: 'mentioned', age: 22, description: '主角' }] }),
        ex({ characters: [{ new: true, name: '林夏', age: 30, description: '同名的學姐', role: 'present' }] }),
      ),
    )
    const r1 = await runTurn(s, '照鏡子')
    // 別人的名字不會變成主角的稱呼
    expect(s.state.protagonist.aliases).toEqual(['小林'])
    expect(personAliases(s, 'pc')).toEqual(['小林'])
    expect(lines(r1)).toEqual(['林夏又叫「小林」'])
    expect(r1.record.characters).toEqual([])
    await runTurn(s, '被叫住')
    expect(Object.values(s.state.npcs).map((n) => n.name)).toEqual(['周以寧'])
    const r3 = await runTurn(s, '遇見學姐')
    expect(npcsNamed(s, '林夏')).toHaveLength(1)
    expect(r3.record.characters.map((c) => c.name)).toEqual(['林夏'])
  })

  it('萃取的名單：主角在最前面（id pc），名單上的人附 id、描述與別名；還沒登場的世界包角色也在', async () => {
    const { session: s, fake } = session(ex({ characters: [{ id: 'roommate_zhou', role: 'present', aliases: ['周大小姐'] }, { id: 'pc', aliases: ['小林'] }] }))
    await runTurn(s, '聊天')
    await runTurn(s, '再聊')
    const prompt = lastExtraction(fake)
    expect(prompt).toContain('已知的人物（名單上的寫 id）：\n- pc：林夏（主角），又叫小林\n- roommate_zhou：周以寧（24 歲，')
    expect(prompt).toContain(`，又叫${[...worldAliases(s, 'roommate_zhou'), '周大小姐'].join('、')}\n`)
    expect(prompt).toContain('- bartender_ken：阿Ken（29 歲，')
  })
})

describe('INV-23 地點：別名', () => {
  it('新地點帶別名；之後用別名到達、用新的叫法記成別名；意圖解析也能用別名前往', async () => {
    let shop = ''
    const { session: s, fake } = session(
      script(
        ex({ scene: { location: '巷口的舊書店', aliases: ['舊書店'], description: '堆滿二手書的小店' } }),
        ex({ scene: { location: 'old_compound' } }),
        ex({ scene: { location: '舊書店' } }),
        () => ex({ scene: { location: shop, aliases: ['書店', '巷口的舊書店', '舊書店'] } }),
      ),
    )
    const base = structuredClone(s.state)
    const r1 = await runTurn(s, '出門')
    expect(place(s, '巷口的舊書店')).toMatchObject({ name: '巷口的舊書店', aliases: ['舊書店'], description: '堆滿二手書的小店' })
    shop = place(s, '巷口的舊書店')!.id
    expect(lines(r1)).toEqual(['新地點：巷口的舊書店', '來到巷口的舊書店'])
    await runTurn(s, '回家')
    const r3 = await runTurn(s, '再去')
    // 用別名到達同一個地點，沒有另外建立
    expect(lines(r3)).toEqual(['來到巷口的舊書店'])
    expect(s.state.locationId).toBe(shop)
    expect(newPlaces(s)).toHaveLength(1)
    // 寫 id 並附上叫法：已經有的叫法不重複
    const r4 = await runTurn(s, '逛逛')
    expect(lines(r4)).toEqual(['巷口的舊書店又叫「書店」'])
    expect(r4.changes.find((c) => c.text.includes('又叫'))).toMatchObject({ icon: 'link', undoable: true })
    expect(locationOf(s, shop)!.aliases).toEqual(['舊書店', '書店'])
    // 萃取的名單（時空一段）列出 id、描述與別名；目前所在的地點在最前面
    expect(lastExtraction(fake)).toContain(`已知的地點（名單上的寫 id）：\n- ${shop}：巷口的舊書店（堆滿二手書的小店），又叫舊書店\n`)
    // 用新的叫法前往
    resolveCommands(s, [cmd('move', { to: 'old_compound' }, 'intent', 'm1')])
    const back = resolveCommands(s, [cmd('move', { to: '書店' }, 'intent', 'm2')])
    expect(back.rejected).toEqual([])
    expect(s.state.locationId).toBe(shop)
    replays(s, base)
    expect(place(saveAndLoad(s), '書店')).toEqual(place(s, '書店'))
  })

  it('世界包的地點也能學別名；新地點的別名和既有的地點相同時，就是那個地點', async () => {
    const { session: s } = session(script(ex({ scene: { location: 'fsic_1f', aliases: ['水晶廳', '金色大廳'] } }), ex({ scene: { location: '大樓的底層', aliases: ['金色大廳'] } })))
    const W = worldAliases(s, 'fsic_1f')
    const r1 = await runTurn(s, '去大樓')
    expect(lines(r1)).toEqual(['四季國際中心 1F 大堂又叫「水晶廳」', '四季國際中心 1F 大堂又叫「金色大廳」', '來到四季國際中心 1F 大堂'])
    expect(locationOf(s, 'fsic_1f')!.aliases).toEqual([...W, '水晶廳', '金色大廳'])
    const r2 = await runTurn(s, '還在大廳')
    // 「大樓的底層」的別名「金色大廳」已經是 fsic_1f：不另外建立，新的名字記成別名
    expect(newPlaces(s)).toEqual([])
    expect(lines(r2)).toEqual(['四季國際中心 1F 大堂又叫「大樓的底層」'])
    expect(locationOf(s, 'fsic_1f')!.aliases).toEqual([...W, '水晶廳', '金色大廳', '大樓的底層'])
    // 意圖解析的「所有地點」列出別名
    expect(r2.prompts.intent!.user).toContain(`fsic_1f=四季國際中心 1F 大堂（又叫${[...W, '水晶廳', '金色大廳'].join('、')}）`)
  })

  it('別名的數量不設上限（ADR 0021）；單字的不算（辨識的正確性）、和名字相同的不算', () => {
    const { session: s } = session('{}')
    const many = Array.from({ length: 20 }, (_, i) => `叫法${i}`)
    resolveCommands(s, [cmd('arrive', { to: '新地點', aliases: ['書', '新地點', ...many] }, 'extraction')], { ambient: false })
    const p = place(s, '新地點')!
    expect(p.aliases).toEqual(many)
    expect(p.aliases).not.toContain('書')
    expect(p.aliases).not.toContain('新地點')
    expect(p.aliases![0]).toBe('叫法0')
  })
})

describe('INV-6、INV-24 意圖解析：玩家要去世界裡沒有的地方（ADR 0011）', () => {
  const GO = JSON.stringify({
    commands: [
      { type: 'create_location', params: { name: '公司樓下的便利店', description: '二十四小時營業', minutes: 8 } },
      { type: 'move', params: { to: '公司樓下的便利店' } },
    ],
  })

  it('合理的：照玩家的描述建立，再移動過去（路程照意圖解析估的分鐘數）；正文知道這個地點', async () => {
    const { session: s, fake } = session('{}', GO)
    const t0 = s.state.time
    const r = await runTurn(s, '我去公司樓下的便利店買東西')
    const p = place(s, '公司樓下的便利店')!
    expect(p).toMatchObject({ description: '二十四小時營業', links: [{ to: 'old_compound', minutes: 8 }] })
    expect(s.state.locationId).toBe(p.id)
    expect(s.state.time).toBe(t0 + 8)
    expect(r.brief.facts).toEqual(['新地點：公司樓下的便利店', '主角從老小區合租房來到公司樓下的便利店（約 8 分鐘）'])
    expect(r.brief.location).toBe('公司樓下的便利店')
    expect(r.brief.rejected).toBeUndefined()
    // 意圖解析看得到 create_location；萃取的指令清單沒有（萃取照正文記錄地點用時空一段）
    expect(fake.calls.find((c) => c.task === 'intent')!.user).toContain('- create_location：')
    expect(fake.calls.find((c) => c.task === 'extraction')!.user).not.toContain('create_location')
    // 新地點是意圖解析提出的：在本輪變化裡；主角還在那裡時要先撤銷移動
    expect(r.changes.find((c) => c.text === '新地點：公司樓下的便利店')).toMatchObject({ source: 'intent', undoable: false })
    expect(r.changes.find((c) => c.text === '來到公司樓下的便利店')).toMatchObject({ source: 'intent', undoable: true })
    expect(r.record.facts).toContain('新地點：公司樓下的便利店')
    // 回程也照登記的路程（雙向）
    resolveCommands(s, [cmd('move', { to: 'old_compound' }, 'intent', 'back')])
    expect(s.state.time).toBe(t0 + 16)
  })

  it('建立之後從原地可以前往（可前往列出新地點）', async () => {
    const { session: s } = session('{}', script(GO, '{"commands":[{"type":"move","params":{"to":"old_compound"}}]}', NONE))
    await runTurn(s, '去便利店')
    const id = place(s, '公司樓下的便利店')!.id
    await runTurn(s, '回家')
    expect(s.state.locationId).toBe('old_compound')
    const r3 = await runTurn(s, '看看')
    expect(r3.prompts.intent!.user).toContain(`- ${id}（公司樓下的便利店，約 8 分鐘）`)
  })

  it('已經有的地點（名字或別名相同）不另外建立，直接前往', async () => {
    const { session: s } = session('{}', JSON.stringify({ commands: [{ type: 'create_location', params: { name: '金色大廳', description: '重複' } }, { type: 'move', params: { to: '金色大廳' } }] }))
    resolveCommands(s, [cmd('arrive', { to: 'fsic_1f', aliases: ['金色大廳'] }, 'extraction')], { ambient: false })
    resolveCommands(s, [cmd('arrive', { to: 'old_compound' }, 'extraction', 'home')], { ambient: false })
    const r = await runTurn(s, '去金色大廳')
    expect(newPlaces(s)).toEqual([])
    expect(s.state.locationId).toBe('fsic_1f')
    expect(r.brief.rejected).toBeUndefined()
    expect(r.brief.facts).not.toContain('新地點：金色大廳')
  })

  it('不合理的：意圖解析不建立，只寫 move → 去不了；世界觀的合理性規則擋得住意圖解析的新地點；萃取照正文記錄', async () => {
    const noNewFloors: GameModule = {
      id: 'test.building',
      name: '大樓（測試）',
      tier: 'world',
      validators: [
        {
          id: 'no_new_floor',
          appliesTo: ['create_location'],
          plausibility: true,
          check: (_ctx, c) => (String(c.params.name ?? '').includes('樓層') ? { ok: false, severity: 'reject', reason: '大樓不會多出新的樓層' } : { ok: true }),
        },
      ],
    }
    const intent = script(
      '{"commands":[{"type":"move","params":{"to":"月球"}}]}',
      JSON.stringify({ commands: [{ type: 'create_location', params: { name: '秘密樓層', description: '不存在的樓層' } }, { type: 'move', params: { to: '秘密樓層' } }] }),
      NONE,
    )
    const { session: s } = session(script('{}', '{}', ex({ scene: { location: '秘密樓層', description: '正文寫了就照記' } })), intent, [noNewFloors])
    const r1 = await runTurn(s, '飛到月球')
    expect(r1.brief.rejected).toEqual(['移動：沒有「月球」這個地點'])
    const r2 = await runTurn(s, '去秘密樓層')
    expect(r2.brief.rejected).toEqual(['新地點：大樓不會多出新的樓層', '移動：沒有「秘密樓層」這個地點'])
    expect(s.state.locationId).toBe('old_compound')
    expect(newPlaces(s)).toEqual([])
    // 正文寫出來就是結果（ADR 0007）：萃取的時空照記
    await runTurn(s, '再看看')
    expect(place(s, '秘密樓層')).toMatchObject({ description: '正文寫了就照記' })
  })

  it('不開放給介面；名字是空的拒絕', () => {
    const { session: s } = session('{}')
    const r = resolveCommands(s, [cmd('create_location', { name: '便利店' }, 'ui'), cmd('create_location', { name: '  ' }, 'intent')], { ambient: false })
    expect(r.rejected).toEqual(['新地點：不能從畫面上直接操作', '新地點：沒有寫名字'])
  })
})

describe('INV-24 L3 實體的 schema（ADR 0009）：換一種實體照樣用', () => {
  it('結構檢查：必填、選項、參照（id、名字或別名都換成 id）、數字夾值、名字整理；同名的回報既有的', () => {
    const { session: s } = session('{}', NONE, [shopFixture])
    resolveCommands(s, [cmd('arrive', { to: 'fsic_b1', aliases: ['地下街'] }, 'extraction')], { ambient: false })
    const ctx = moduleCtx(s)
    expect(ctx.entities.check('shop', { location: 'fsic_b1', category: '餐飲' })).toEqual({ ok: false, reason: '沒有寫名字' })
    expect(ctx.entities.check('shop', { name: '麵店', category: '餐飲' })).toEqual({ ok: false, reason: '沒有寫所在地點' })
    expect(ctx.entities.check('shop', { name: '麵店', location: '月球', category: '餐飲' })).toEqual({ ok: false, reason: '沒有「月球」這個地點' })
    expect(ctx.entities.check('shop', { name: '麵店', location: 'fsic_b1', category: '五金' })).toEqual({ ok: false, reason: '類型只能是餐飲、服飾、便利' })
    expect(ctx.entities.check('shop', { name: '麵店', location: 'fsic_b1' })).toEqual({ ok: false, reason: '沒有寫類型' })
    expect(ctx.entities.check('nothing', { name: '麵店' })).toEqual({ ok: false, reason: '遊戲裡沒有這種東西' })
    expect(ctx.entities.check('shop', { name: '  「巷口麵店」 ', aliases: ['麵店', '巷口麵店', '麵'], location: '地下街', category: '餐飲', price: '9' })).toEqual({
      ok: true,
      draft: { name: '巷口麵店', aliases: ['麵店'], fields: { location: 'fsic_b1', category: '餐飲', price: 5 }, same: [] },
    })
    // 經過指令匯流排：萃取的指令照樣做結構檢查，拒絕的理由是「新店家：……」
    const r = resolveCommands(
      s,
      [
        cmd('create_shop', { name: '巷口麵店', location: '地下街', category: '餐飲', price: 0 }, 'extraction', 'a'),
        cmd('create_shop', { name: '麵店', location: 'fsic_b1', category: '五金' }, 'extraction', 'b'),
        cmd('create_shop', { name: '巷口面店', location: 'fsic_b1', category: '餐飲' }, 'extraction', 'c'),
      ],
      { ambient: false },
    )
    expect(r.rejected).toEqual(['新店家：類型只能是餐飲、服飾、便利', '新店家：已經有「巷口麵店」'])
    const shops = Object.values((s.state.modules[SHOP_FIXTURE_ID] as ShopFixtureState).shops)
    expect(shops).toEqual([{ id: expect.stringMatching(/^shop_/), name: '巷口麵店', aliases: [], locationId: 'fsic_b1', category: '餐飲', price: 1 }])
    // find：id 優先，再比名字與別名（正規化後）；同名的回報既有的
    expect(ctx.entities.find('shop', shops[0]!.id).map((e) => e.name)).toEqual(['巷口麵店'])
    expect(ctx.entities.find('shop', '巷口面店').map((e) => e.id)).toEqual([shops[0]!.id])
    expect(ctx.entities.find('shop', '不存在')).toEqual([])
    expect(ctx.entities.find('nothing', '巷口麵店')).toEqual([])
    const again = ctx.entities.check('shop', { name: '另一家', aliases: ['巷口麵店'], location: 'fsic_b1', category: '餐飲' })
    expect(again.ok && again.draft.same.map((e) => e.id)).toEqual([shops[0]!.id])
  })

  it('新的實體種類的名單自動出現在它登記的萃取段落；各段只有自己的名單', async () => {
    const { session: s, fake } = session('{}', NONE, [shopFixture])
    s.ai.config.extractionSplit = true
    resolveCommands(s, [cmd('create_shop', { name: '巷口麵店', location: 'fsic_b1', category: '餐飲' }, 'extraction')], { ambient: false })
    await runTurn(s, '吃麵')
    const calls = fake.calls.filter((c) => c.task === 'extraction')
    expect(calls).toHaveLength(3)
    const seg = (t: string) => calls.find((c) => c.user.includes(`【要記錄：${t}】`))!.user
    expect(seg('事件與狀態')).toContain('已知的店家（名單上的寫 id）：')
    expect(seg('事件與狀態')).toMatch(/- shop_\w+：巷口麵店/)
    expect(seg('時空')).toContain('已知的地點')
    expect(seg('時空')).not.toContain('已知的人物')
    expect(seg('角色')).toContain('已知的人物')
    expect(seg('角色')).not.toContain('已知的地點')
    expect(seg('事件與狀態')).not.toContain('已知的地點')
    expect(seg('事件與狀態')).not.toContain('已知的人物')
  })

  it('mentionedIn：名字或別名出現在文字裡的實體（簡繁不拘；單字的名字不算）', async () => {
    const { session: s } = session(ex({ characters: [{ id: 'roommate_zhou', role: 'present', aliases: ['周大小姐'] }] }))
    await runTurn(s, '叫室友')
    const reg = moduleCtx(s).entities
    expect(reg.mentionedIn('npc', '我和周大小姐说好了').map((e) => e.id)).toEqual(['roommate_zhou'])
    expect(reg.mentionedIn('npc', '阿KEN在吧台後面').map((e) => e.id)).toEqual(['bartender_ken'])
    expect(reg.mentionedIn('npc', '沒有人')).toEqual([])
    expect(reg.mentionedIn('location', '回到老小區合租房').map((e) => e.id)).toEqual(['old_compound'])
  })

  it('一種實體只能有一個擁有者', () => {
    const twin: GameModule = { id: 'test.twin', name: '重複', tier: 'common', entities: [{ kind: 'npc', label: '人物', nameMax: 10, fields: {}, list: () => [] }] }
    expect(() => new Kernel([...CORE_MODULES, twin])).toThrow(KernelError)
  })

  it('名單太長時只列 KNOWN_MAX 個：正文提到的優先，其餘註明沒有列出', () => {
    const { session: s } = session('{}')
    const n = KNOWN_MAX + 10
    const cmds = Array.from({ length: n }, (_, i) => cmd('create_npc', { name: `路人${String(i).padStart(2, '0')}`, age: 30, description: '' }, 'extraction', `c${i}`))
    expect(resolveCommands(s, cmds, { ambient: false }).rejected).toEqual([])
    const last = `路人${n - 1}`
    const out = knownList(s, npcKind, `${last}向你點頭。`)
    const shown = out.filter((l) => l.startsWith('- '))
    expect(shown).toHaveLength(KNOWN_MAX)
    expect(shown[0]).toContain(last)
    // 名單：n 個新的人，加上世界包的角色（已登場與還沒登場的）
    const all = moduleCtx(s).entities.list('npc').length
    expect(all).toBe(n + Object.keys(s.world.characters).length)
    expect(out.at(-1)).toBe(`（另有 ${all - KNOWN_MAX} 個沒有列出：正文提到他們時寫名字）`)
  })
})

describe('ADR 0015：新人物的名字與年齡（使用者決定 2026-12-16）', () => {
  it('和別名、世界包還沒登場的角色、主角同名也有提示；名字不同就沒有', async () => {
    const { session: s } = session(
      script(
        ex({ characters: [{ id: 'roommate_zhou', role: 'present', aliases: ['小周'] }] }),
        ex({
          characters: [
            { new: true, name: '小周', age: 30, description: '樓下的鄰居', role: 'mentioned' },
            { new: true, name: '林夏', age: 22, description: '同名的學姊', role: 'mentioned' },
            { new: true, name: '阿Ken', age: 35, description: '另一個阿Ken', role: 'mentioned' },
            { new: true, name: '蘇曼', age: 31, description: '穿套裝的女人', role: 'present' },
          ],
        }),
      ),
    )
    await runTurn(s, '回家')
    const r = await runTurn(s, '出門')
    expect(lines(r)).toEqual([
      '新人物：小周（30 歲）',
      '新人物「小周」和既有人物同名',
      '新人物：林夏（22 歲）',
      '新人物「林夏」和主角同名',
      '新人物：阿Ken（35 歲）',
      '新人物「阿Ken」和既有人物同名',
      '新人物：蘇曼（31 歲）',
    ])
    expect(r.rejected).toEqual([])
    // 撤銷新人物：提示那一行留著（說的是建立當時的事），人物拿掉
    const created = r.changes.find((c) => c.text === '新人物：小周（30 歲）')!
    expect(undoChange(s, created.eventId).ok).toBe(true)
    expect(npcsNamed(s, '小周')).toHaveLength(0)
    expect(s.state.events.filter((e) => e.type === 'npc_name_shared')).toHaveLength(3)
    eachBranchReplays(s)
  })

  it('提示詞：正文的 N9 與萃取的 E6 正面寫「新人物取不同的名字」，可以關掉；萃取要每一位都寫年齡（E2，鎖定）', async () => {
    const set = defaultPromptSet()
    const rule = (task: 'narration' | 'extraction', id: string) => set.tasks[task].rules.find((x) => x.id === id)!
    expect(rule('narration', 'N9')).toMatchObject({ on: true, name: '新人物的名字' })
    expect(rule('narration', 'N9').locked).toBeFalsy()
    expect(rule('extraction', 'E6')).toMatchObject({ on: true, name: '同名的人' })
    expect(rule('extraction', 'E6').locked).toBeFalsy()
    expect(rule('extraction', 'E2')).toMatchObject({ on: true, locked: true })
    expect(rule('extraction', 'E2').text).toContain('每一位都寫年齡')
    const { session: s, fake } = session('{}')
    await runTurn(s, '看看')
    expect(fake.calls.find((c) => c.task === 'narration')!.system).toContain(rule('narration', 'N9').text)
    expect(fake.calls.find((c) => c.task === 'extraction')!.system).toContain(rule('extraction', 'E6').text)
    // 關掉之後不送
    const off = loadPromptSet({ ...set, tasks: { ...set.tasks, narration: { ...set.tasks.narration, rules: set.tasks.narration.rules.map((x) => (x.id === 'N9' ? { ...x, on: false } : x)) } } })
    expect(off.tasks.narration.rules.find((x) => x.id === 'N9')!.on).toBe(false)
    const t = createSession({ world: s.world, prompts: off, ai: s.ai, modules: [], state: newGameFromWorld(s.world) })
    fake.calls.length = 0
    await runTurn(t, '看看')
    expect(fake.calls.find((c) => c.task === 'narration')!.system).not.toContain(rule('narration', 'N9').text)
  })
})
