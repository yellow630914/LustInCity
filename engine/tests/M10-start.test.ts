// M10-start（dev/work/M10-start.md；ADR 0057）：開局的勾選項目多三個欄位（劇本、連帶勾選、開場）與可以改的數字；
// 第一段正文看得到開場。核心不知道「學生」「錢」：前半用測試自己的項目，最後一段用內建的世界疊一個窮學生的樣子。
// INV-110（什麼都沒選就和以前相同）、INV-111（一次一個劇本）、INV-112（開場只在還沒有任何紀要時送）。

import { describe, expect, it } from 'vitest'
import { stateSections } from '../src/pipeline/context'
import { moduleCtx, newGameFromWorld, type Session } from '../src/pipeline/session'
import { regenerateTurn, rejudgeTurn, rewindTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import { mergePacks, sanitizeWorldPack } from '../src/world/pack'
import { applyStart, startNumbers, type StartChoice, type StartExtra } from '../src/world/start'
import type { StartDef, StartNumber, StartOption, World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { dataPath, eachBranchReplays, readJson, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const pick = (...ids: string[]): StartChoice[] => ids.map((id) => ({ id }))

const NUMBERS: StartNumber[] = [{ id: 'gold', label: '手邊的金幣', module: 'purse', list: 'coins', item: 'gold', key: 'n', min: 0, max: 100 }]
const OPTIONS: StartOption[] = [
  { id: 'a', label: '身分甲', description: '甲的描述。', opening: '甲的開場。', modules: { purse: { rate: 1, who: { a: 1 } } }, picks: { module: 'shelf', from: 'books', to: 'take', title: '挑幾本', default: ['b1'] } },
  { id: 'b', label: '身分乙', needs: 'a', locationId: 'fsic_1f', modules: { purse: { rate: 2, who: { b: 1 } } } },
  { id: 's1', label: '劇本一', scenario: { pitch: '從最難的地方開始。' }, includes: ['a', 'b'], description: '劇本一的描述。', opening: '劇本一的開場。', modules: { purse: { rate: 3, coins: [{ id: 'gold', n: 7 }] } } },
  { id: 'c', label: '身分丙', modules: { purse: { who: { c: 1 } } } },
  { id: 's2', label: '劇本二', scenario: { pitch: '從最遠的地方開始。' }, includes: ['c'], description: '劇本二的描述。' },
]

/** 內建的世界，開局換成測試的項目 */
function world(patch: Partial<StartDef> = {}): World {
  const w = mergePacks([sanitizeWorldPack(readJson(dataPath('base.json'))).pack])
  w.modules = { shelf: { books: [{ id: 'b1', name: '一' }, { id: 'b2', name: '二' }] } }
  const { options: _options, numbers: _numbers, opening: _opening, ...start } = w.start!
  w.start = { ...start, modules: { purse: { coins: [{ id: 'gold', n: 1 }, { id: 'gem', n: 2 }] } }, options: OPTIONS, numbers: NUMBERS, ...patch }
  return w
}
const purse = (s: StartDef) => any(s.modules).purse

describe('劇本與連帶勾選（applyStart；INV-110、111）', () => {
  it('INV-110：沒勾、沒寫開場、沒改數字：就是原本那一份，狀態裡沒有開場', () => {
    const w = world()
    for (const extra of [undefined, {}, { opening: ' \n ' }, { numbers: {} }, { numbers: { gold: 1 } }] as (StartExtra | undefined)[]) expect(applyStart(w, [], extra), JSON.stringify(extra)).toBe(w.start)
    expect('opening' in newGameFromWorld(w, { seed: 1 })).toBe(false)
    expect(newGameFromWorld(w, { seed: 1 })).toEqual(newGameFromWorld(world({ options: undefined, numbers: undefined }), { seed: 1 }))
  })

  it('includes 先展開：連帶的項目照 options 的順序先疊，劇本自己的資料疊在最後；世界資料沒有被改', () => {
    const w = world()
    const before = structuredClone(w)
    const s = applyStart(w, pick('s1'))
    expect([s.protagonist.description, s.locationId, s.opening]).toEqual(['劇本一的描述。', 'fsic_1f', '劇本一的開場。'])
    expect(purse(s)).toEqual({ rate: 3, who: { a: 1, b: 1 }, coins: [{ id: 'gold', n: 7 }, { id: 'gem', n: 2 }] })
    expect(any(s.modules).shelf.take).toEqual(['b1'])
    expect(w).toEqual(before)
    // 連帶的項目要挑的，一樣可以自己挑；重複勾沒有差別
    expect(any(applyStart(w, [{ id: 's1' }, { id: 'a', picks: ['b2'] }]).modules).shelf.take).toEqual(['b2'])
    expect(applyStart(w, pick('b', 'a', 's1', 's1'))).toEqual(s)
  })

  it('INV-111：兩個劇本只算排在前面的，另一個連同它帶的都不算；和勾的順序無關', () => {
    const w = world()
    for (const ids of [['s1', 's2'], ['s2', 's1']]) expect(applyStart(w, pick(...ids)), ids.join()).toEqual(applyStart(w, pick('s1')))
    expect([applyStart(w, pick('s2')).protagonist.description, purse(applyStart(w, pick('s2'))).who]).toEqual(['劇本二的描述。', { c: 1 }])
    // 一般的項目照樣可以一起勾
    expect(purse(applyStart(w, pick('s1', 'c'))).who).toEqual({ a: 1, b: 1, c: 1 })
  })

  it('includes 指到不存在的、指到另一個劇本的、繞回自己的都不丟錯；連帶的項目照樣看前提', () => {
    const w = world({ options: [...OPTIONS, { id: 's3', label: '劇本三', scenario: { pitch: '。' }, includes: ['nope', 's1', 's3', 'b'], modules: { purse: { rate: 9 } } }] })
    const s = applyStart(w, pick('s3'))
    // b 的前提 a 沒有勾：略過
    expect([purse(s).rate, purse(s).who, s.locationId]).toEqual([9, undefined, w.start!.locationId])
  })

  it('用 null 拿到一個鍵都不剩：那個模組就當作沒有開局資料；還有別的鍵時只少那一個', () => {
    const lease = { id: 'l', label: '沒有租約', modules: { deeds: { list: null }, purse: { coins: null } } } as unknown as StartOption
    const w = world({ options: [lease], modules: { deeds: { list: [{ id: 'x' }] }, purse: { coins: [], rate: 1 } } })
    expect(applyStart(w, pick('l')).modules).toEqual({ purse: { rate: 1 } })
    expect(applyStart(w, []).modules).toEqual({ deeds: { list: [{ id: 'x' }] }, purse: { coins: [], rate: 1 } })
  })
})

describe('開場與數字（applyStart 的第三個參數）', () => {
  it('開場：玩家寫的取代劇本的；空白視為沒寫；劇本的取代一般開局的', () => {
    const w = world({ opening: '一般的開場。' })
    const at = (chosen: StartChoice[], extra?: StartExtra) => newGameFromWorld({ ...w, start: applyStart(w, chosen, extra) }, { seed: 1 }).opening
    expect([at([]), at(pick('c')), at(pick('s1')), at(pick('s1'), { opening: '  ' })]).toEqual(['一般的開場。', '一般的開場。', '劇本一的開場。', '劇本一的開場。'])
    expect([at(pick('s1'), { opening: ' 剛下車，站在門口。\n' }), at([], { opening: '自己寫的。' })]).toEqual(['剛下車，站在門口。', '自己寫的。'])
  })

  it('數字：寫進疊好的那一筆，其他欄位不動；超界、不是有限數字、對不到的略過；給介面的清單帶目前的值', () => {
    const w = world({ numbers: [...NUMBERS, { ...NUMBERS[0]!, id: 'lost', item: 'none' }, { ...NUMBERS[0]!, id: 'odd', module: 'nowhere' }] })
    const gold = (n: unknown, chosen: StartChoice[] = []) => purse(applyStart(w, chosen, { numbers: { gold: n as number } })).coins
    expect(gold(50)).toEqual([{ id: 'gold', n: 50 }, { id: 'gem', n: 2 }])
    expect([gold(0)[0].n, gold(100)[0].n, gold(42, pick('s1'))[0].n]).toEqual([0, 100, 42])
    for (const bad of [-1, 101, NaN, Infinity, '50', null, undefined]) expect(applyStart(w, [], { numbers: { gold: bad as number } }), String(bad)).toBe(w.start)
    expect(applyStart(w, [], { numbers: { lost: 5, odd: 5, 沒有這個: 5 } })).toBe(w.start)
    expect(w.start!.modules!.purse!.coins).toEqual([{ id: 'gold', n: 1 }, { id: 'gem', n: 2 }])
    const list = (s: StartDef) => startNumbers(s).map((n) => [n.id, n.value, n.max])
    expect([list(applyStart(w, [])), list(applyStart(w, pick('s1'))), startNumbers(world({ numbers: undefined }).start!)]).toEqual([[['gold', 1, 100]], [['gold', 7, 100]], []])
  })
})

describe('世界包的檢查', () => {
  const read = (start: object) => {
    const raw = any(readJson(dataPath('base.json')))
    const { options: _options, numbers: _numbers, opening: _opening, ...plain } = raw.start
    const r = sanitizeWorldPack({ ...raw, modules: { ...raw.modules, shelf: { books: [{ id: 'b1', name: '一' }] } }, start: { ...plain, modules: { purse: { coins: [{ id: 'gold', n: 1 }] } }, ...start } })
    return { start: r.pack.start!, problems: r.problems.filter((p) => p.where.startsWith('start.')).map((p) => p.where) }
  }

  it('寫對的一字不差地留下來；都沒寫時沒有多出欄位', () => {
    const r = read({ options: OPTIONS, numbers: NUMBERS, opening: '一般的開場。' })
    expect([r.start.options, r.start.numbers, r.start.opening, r.problems]).toEqual([OPTIONS, NUMBERS, '一般的開場。', []])
    for (const k of ['options', 'numbers', 'opening']) expect(k in read({ opening: ' ' }).start, k).toBe(false)
  })

  it('scenario 沒有 pitch、includes 對不到或排在後面：回報，拿掉寫錯的，其他照用', () => {
    const r = read({
      options: [
        { id: 'late', label: '太早', includes: ['a', 'zzz'] },
        { id: 'a', label: '甲', scenario: {} },
        { id: 's', label: '劇本', scenario: { pitch: '一句話' }, includes: ['a', 3, 's', 'late'] },
        { id: 't', label: '另一個', scenario: { pitch: ' ' }, includes: 's', opening: ' ' },
        { id: 'u', label: '再一個', scenario: { pitch: '又一句' }, includes: ['s', 'a'] },
      ],
    })
    expect(r.start.options).toEqual([{ id: 'late', label: '太早' }, { id: 'a', label: '甲' }, { id: 's', label: '劇本', scenario: { pitch: '一句話' }, includes: ['a', 'late'] }, { id: 't', label: '另一個' }, { id: 'u', label: '再一個', scenario: { pitch: '又一句' }, includes: ['a'] }])
    expect(r.problems).toEqual(['0].includes', '0].includes', '1].scenario', '2].includes', '2].includes', '3].scenario', '3].includes', '4].includes'].map((x) => `start.options[${x}`))
  })

  it('數字：欄位不全、範圍不對、重複的略過；一般開局裡沒有那一筆只回報', () => {
    const n = NUMBERS[0]!
    const r = read({ numbers: [n, { ...n, id: 'x', min: 5, max: 1 }, { ...n, id: 'y', max: '100' }, { ...n, id: 'z', key: '' }, n, { ...n, id: 'w', item: 'none' }, 7] })
    expect([r.start.numbers!.map((x) => x.id), r.problems]).toEqual([['gold', 'w'], [1, 2, 3, 4, 5, 6].map((i) => `start.numbers[${i}]`)])
    expect(read({ numbers: 'x' }).problems).toEqual(['start.numbers'])
  })
})

describe('第一段正文看得到開場（INV-112）', () => {
  const OPENING = '剛下高鐵，拖著行李箱站在四季中心門口'
  const LINE = `故事從這裡開始：${OPENING}`
  function game(opening?: string, modules = [] as typeof lustincity.modules) {
    const t = testSession({ intent: '{"commands":[]}', narration: '她把行李箱靠在牆邊。', extraction: '{"narrativeLine":"站了一會兒","facts":[]}', summarization: '{"parts":[],"facts":[]}' }, modules, {
      world: (w) => ({ ...w, start: applyStart(w, [], { opening }) }),
    })
    const sent = (task: string) => t.fake.calls.filter((c) => c.task === task).map((c) => `${c.system}\n${c.user}`)
    return { ...t, s: t.session as Session, sent }
  }

  it('只有第一輪的正文有，放在玩家的行動前面；意圖解析與萃取沒有；第二輪沒有', async () => {
    const { s, sent } = game(OPENING)
    expect(s.state.opening).toBe(OPENING)
    await runTurn(s, '抬頭看招牌')
    const [first] = sent('narration')
    expect(first).toContain(`【開場】\n${LINE}`)
    expect(first!.indexOf('【開場】')).toBeLessThan(first!.indexOf('【玩家這一輪的行動】'))
    await runTurn(s, '走進大門')
    expect(sent('narration')).toHaveLength(2)
    expect(sent('narration')[1]).not.toContain(OPENING)
    for (const task of ['intent', 'extraction', 'summarization']) expect(sent(task).join('\n'), task).not.toContain(OPENING)
    expect(stateSections(s, 'narration').some((x) => x.text.includes(OPENING))).toBe(false)
  })

  it('第一輪重生成、重新判定、回到第一輪之前都還在；存讀檔之後還在；每個分支重播一致', async () => {
    const { s, sent } = game(OPENING)
    const loaded = saveAndLoad(s)
    expect([loaded.state.opening, loaded.timeline.root.state.opening]).toEqual([OPENING, OPENING])
    await runTurn(loaded, '')
    expect(sent('narration').at(-1)).toContain(LINE)

    await runTurn(s, '抬頭看招牌')
    await regenerateTurn(s)
    expect(sent('narration').at(-1)).toContain(LINE)
    await rejudgeTurn(s)
    expect(sent('narration').at(-1)).toContain(LINE)
    switchVersion(s, turnVersions(s)[0]!.versionId)
    const again = saveAndLoad(s)
    await runTurn(again, '走進大門')
    expect([again.state.opening, sent('narration').at(-1)!.includes(OPENING)]).toEqual([OPENING, false])
    rewindTurn(again)
    rewindTurn(again)
    expect(again.state.turn).toBe(0)
    await runTurn(again, '換個方向走')
    expect(sent('narration').at(-1)).toContain(LINE)
    eachBranchReplays(again)
  })

  it('INV-110：沒有開場時，每個請求都和沒有這個功能時一字不差', async () => {
    const run = async (g: ReturnType<typeof game>) => {
      await runTurn(g.s, '抬頭看招牌')
      return g.fake.calls.map((c) => [c.task, c.system, c.user])
    }
    const plain = testSession({ intent: '{"commands":[]}', narration: '她把行李箱靠在牆邊。', extraction: '{"narrativeLine":"站了一會兒","facts":[]}', summarization: '{"parts":[],"facts":[]}' }, lustincity.modules)
    const calls = await run(game(' ', lustincity.modules))
    expect(calls).toEqual(await run({ ...plain, s: plain.session } as unknown as ReturnType<typeof game>))
    expect(JSON.stringify(calls)).not.toContain('【開場】')
  })

  it('開場寫到的地方帶得出世界書條目（算進第一段正文的掃描文字）', async () => {
    const lore = { id: 'l_tower', name: '紅塔', category: 'setting' as const, keys: ['紅塔'], content: '紅塔的頂樓有一口鐘。', constant: false, enabled: true, order: 1 }
    const t = testSession({ intent: '{"commands":[]}', narration: '她走了過去。', extraction: '{"narrativeLine":"走路","facts":[]}' }, [], { world: (w) => ({ ...w, lore: [...w.lore, lore], start: { ...w.start!, opening: '她站在紅塔底下。' } }) })
    await runTurn(t.session, '看看四周')
    await runTurn(t.session, '看看四周')
    expect(t.fake.calls.filter((c) => c.task === 'narration').map((c) => c.user.includes('一口鐘'))).toEqual([true, false])
  })
})

describe('用內建的世界：窮學生的樣子', () => {
  it('學生加宿舍，自己的錢與開場疊在後面，選修自己挑；錢可以改；玩一輪', async () => {
    const poor: StartOption = { id: 't_poor', label: '測試的劇本', scenario: { pitch: '開學了。' }, includes: ['student', 'dorm'], description: '大三，家裡幫不上忙。', opening: '宿舍熄燈前十分鐘。', modules: { economy: { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 500 }] } } }
    const bank: StartNumber = { id: 't_bank', label: '銀行卡裡的錢', module: 'economy', list: 'accounts', item: 'bank', key: 'balance', min: 0, max: 100000 }
    const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: '她坐在床邊。', extraction: '{"narrativeLine":"發呆","facts":[]}', summarization: '{"parts":[],"facts":[],"courses":[]}' }, lustincity.modules, {
      world: (w) => {
        const x = { ...w, start: { ...w.start!, options: [...w.start!.options!, poor], numbers: [bank] } }
        return { ...x, start: applyStart(x, [{ id: 't_poor' }, { id: 'student', picks: ['el_edit'] }], { numbers: { t_bank: 640 } }) }
      },
    })
    const q = (name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
    expect([s.state.locationId, q('housing.homes'), s.state.protagonist.description]).toEqual(['university_dorm', ['university_dorm'], poor.description])
    expect(any(s.world.start!.modules).courses.take).toEqual(['el_edit'])
    expect(q('economy.accounts').find((a: any) => a.id === 'bank').balance).toBe(640)
    expect(s.kernel.dataProblems(s.world)).toEqual([])
    await runTurn(s, '')
    expect(fake.calls.find((c) => c.task === 'narration')!.user).toContain('故事從這裡開始：宿舍熄燈前十分鐘。')
  })
})
