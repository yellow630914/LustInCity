// M7-core：玩家直接改資料（dev/work/M7-core.md；ADR 0046）——立刻生效的指令、manual 事件屬於每個分支、
// 事實與人物的編輯指令、移除與恢復。提示詞與萃取的部分在 M7-core-prompt.test.ts，世界包的部分在 M7-core-world.test.ts。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import { Kernel } from '../src/kernel'
import type { CommandHandler, GameModule } from '../src/kernel/types'
import { CORE_MODULES, activeFactRecords, factsStateOf, type FactRecord } from '../src/modules/core'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { allEvents } from '../src/pipeline/timeline'
import { regenerateTurn, rejudgeTurn, rewindTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import { sceneFixture } from '../src/testing/fixtures'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const NAR = '你在樓下站了一會兒，雨慢慢停了。'.repeat(4)
const SUMAN = { name: '蘇曼', age: 31, description: '穿套裝的女人' }
const ex = (o: Record<string, unknown> = {}) => JSON.stringify({ narrativeLine: '閒晃', ...o })
const withSuman = (o: Record<string, unknown> = {}) => ex({ characters: [{ name: '蘇曼', role: 'present' }], newNpcs: [SUMAN], npcNotes: [{ name: '蘇曼', note: '在九樓上班' }], ...o })

const game = (extraction: string[], modules: GameModule[] = [], intent = '{"commands":[]}') => testSession({ intent, narration: NAR, extraction: inSequence(...extraction, ex()) }, modules)
const run = (s: Session, type: string, params: Record<string, unknown> = {}) => runInstant(s, { type, params })
const ok = (s: Session, type: string, params: Record<string, unknown> = {}) => expect(run(s, type, params), type).toEqual({ ok: true })
const facts = (s: Session) => activeFactRecords(factsStateOf(s.state))
const factId = (s: Session, text: string) => facts(s).find((f) => f.text === text)!.id
const npc = (s: Session, name: string) => Object.values(s.state.npcs).find((n) => n.name === name)
const notes = (s: Session, id: string) => (s.state.npcs[id]?.facts ?? []).filter((f) => !f.supersededBy)
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
/** 不能執行時：理由、狀態與日誌完全不變 */
function refused(s: Session, type: string, params: Record<string, unknown>, reason: string) {
  const before = structuredClone(s.state)
  expect(run(s, type, params)).toEqual({ ok: false, reason })
  expect(s.state).toEqual(before)
}

const instantModule = (def: Partial<CommandHandler>, extra: Partial<GameModule> = {}): GameModule =>
  any({
    id: 'test.instant',
    name: '改資料（測試）',
    tier: 'common',
    initState: () => ({ note: '' }),
    events: { test_note_set: { reduce: (st: any, e: any) => void (st.modules['test.instant'].note = String(e.payload.note)), summary: (e: any) => `備註改成「${e.payload.note}」` } },
    commands: [
      { type: 'set_test_note', tier: 1, label: '改備註', params: { note: '備註' }, sources: ['ui'], instant: true, resolve: (ctx: any, cmd: any) => void ctx.emit('test_note_set', { note: cmd.params.note }), ...def },
    ],
    ...extra,
  })

describe('立刻生效的指令（instant）', () => {
  it('建立 kernel 時檢查：要開放給介面；不能同時有判定、確認、玩家的話、限定的場景', () => {
    const build = (def: Partial<CommandHandler>) => () => new Kernel([...CORE_MODULES, instantModule(def)])
    expect(build({})).not.toThrow()
    expect(build({ sources: ['intent'] })).toThrow('要開放給介面')
    expect(build({ judged: true })).toThrow('judged')
    expect(build({ confirm: () => null } as any)).toThrow('confirm')
    expect(build({ input: 'note' })).toThrow('input')
    expect(build({ scenes: true } as any)).toThrow('scenes')
  })

  it('立刻執行：不花一輪、不呼叫 AI、時間與正文紀要不變；事件標 manual，本輪變化標「你改的」、不能撤銷', async () => {
    const { session: s, fake } = game([ex({ facts: ['酒吧八點開'] })])
    await runTurn(s, '看看')
    const calls = fake.calls.length
    const before = structuredClone(s.state)
    ok(s, 'edit_fact', { factId: factId(s, '酒吧八點開'), text: '酒吧九點開' })
    expect(fake.calls.length).toBe(calls)
    expect(s.state).toMatchObject({ turn: before.turn, time: before.time, locationId: before.locationId, records: before.records, narrative: before.narrative, pending: [] })
    const e = s.state.events.at(-1)!
    expect(e).toMatchObject({ type: 'fact_edited', manual: true, source: 'ui', turn: 1 })
    const line = turnChanges(s).find((c) => c.eventId === e.id)!
    expect(line).toMatchObject({ kind: 'change', text: '已知事實「酒吧八點開」改成「酒吧九點開」', manual: true, undoable: false })
    expect(undoChange(s, e.id).ok).toBe(false)
    // 其他變化不標
    expect(turnChanges(s).filter((c) => c.manual)).toHaveLength(1)
  })

  it('還沒玩第一輪也可以改；不是 instant 的指令丟錯', () => {
    const { session: s } = game([])
    ok(s, 'edit_fact', { text: '開局前補的' })
    expect(s.state.facts).toEqual(['開局前補的'])
    expect(() => run(s, 'wait', { minutes: 10 })).toThrow('不是立刻生效的')
    expect(() => run(s, 'no_such')).toThrow('不是立刻生效的')
  })

  it('只有介面能用：萃取、意圖解析送來的不執行，也不寫進給 AI 的指令說明', async () => {
    const { session: s, fake } = game([ex({ facts: ['甲'], commands: [{ type: 'edit_fact', params: { text: '乙' } }] })], [], '{"commands":[{"type":"edit_fact","params":{"text":"丙"}}]}')
    await runTurn(s, '看看')
    expect(s.state.facts).toEqual(['甲'])
    for (const c of fake.calls) for (const t of ['edit_fact', 'delete_fact', 'edit_person', 'edit_note', 'delete_note', 'remove_person', 'restore_person']) expect(JSON.stringify(c)).not.toContain(t)
  })

  it('做了改資料以外的事（推進時間、寫事實、送後續指令）是寫錯程式：丟錯，狀態不變', () => {
    const cases: [Partial<CommandHandler>, string][] = [
      [{ resolve: (ctx) => void ctx.emit('time_advanced', { minutes: 10, reason: '等' }) }, 'time'],
      [{ resolve: (_c, _cmd, out) => void out.facts.push('寫事實') }, 'facts'],
      [{ resolve: (_c, _cmd, out) => void out.hooks.push({ ai: '鉤子', player: '鉤子' }) }, 'hooks'],
      [{ resolve: (ctx) => void ctx.dispatch('wait', { minutes: 5 }) }, 'time'],
    ]
    for (const [def, word] of cases) {
      const { session: s } = game([], [instantModule(def)])
      const before = structuredClone(s.state)
      expect(() => run(s, 'set_test_note', { note: 'x' }), word).toThrow('改資料以外的事')
      expect(s.state, word).toEqual(before)
    }
  })

  it('訂閱手動修改的模組產生的事件也標 manual', () => {
    const follower: GameModule = any({
      id: 'test.follower',
      name: '跟著改（測試）',
      tier: 'common',
      initState: () => ({ n: 0 }),
      events: { test_followed: (st: any) => void st.modules['test.follower'].n++ },
      subscribe: [{ id: 'follow', events: ['test_note_set'], run: (ctx: any) => void ctx.emit('test_followed', {}) }],
    })
    const { session: s } = game([], [instantModule({}), follower])
    ok(s, 'set_test_note', { note: 'x' })
    expect(s.state.events.map((e) => [e.type, e.manual])).toEqual([
      ['test_note_set', true],
      ['test_followed', true],
    ])
  })

  it('面板的按鈕標 instant（介面收在「編輯」裡），ask 可以帶先填好的字', () => {
    const panel = any({
      id: 'note',
      title: '備註',
      render: () => [{ rows: [{ id: 'r', label: '備註', buttons: [{ id: 'b', label: '改', command: 'set_test_note', ask: { param: 'note', label: '備註', value: '原來的字' } }] }] }],
    })
    const { session: s } = game([], [instantModule({}, { panels: [panel] })])
    const b = JSON.stringify(availablePanels(s))
    expect(b).toContain('"instant":true')
    expect(b).toContain('"value":"原來的字"')
  })

  it('進行中的場景模式限制了指令清單時，照樣可以改資料', async () => {
    const { session: s } = game([withSuman()], [sceneFixture])
    await runTurn(s, '看看')
    const id = npc(s, '蘇曼')!.id
    s.state.scene = { mode: 'test_date', turn: 1, since: s.state.time, participants: [id] }
    ok(s, 'edit_fact', { text: '場景中補的' })
    // 正在進行的場景的參與者不能移除（少了他會接不下去）；其他資料可以改
    const r = run(s, 'remove_person', { npcId: id })
    expect(r.ok).toBe(false)
    expect(r.reason).toBe('蘇曼正在約會裡，先結束再移除')
    ok(s, 'edit_person', { npcId: id, age: 32 })
  })
})

describe('改過的東西跟著玩家走（manual 事件屬於每個分支；INV-79）', () => {
  const twoTurns = async () => {
    const g = game([withSuman({ facts: ['甲'] }), ex({ facts: ['乙'] }), ex({ facts: ['丙'] }), ex({ facts: ['丁'] })])
    await runTurn(g.session, '第一輪')
    await runTurn(g.session, '第二輪')
    return g
  }

  it('重生成、重新判定：改過的還在；新的正文與萃取看到的是改過的資料；版本清單不變', async () => {
    for (const again of [regenerateTurn, rejudgeTurn]) {
      const { session: s, fake } = await twoTurns()
      const id = npc(s, '蘇曼')!.id
      ok(s, 'edit_fact', { factId: factId(s, '甲'), text: '甲改' })
      ok(s, 'edit_person', { npcId: id, name: '蘇小曼' })
      expect(turnVersions(s).map((v) => [v.versionId, v.current])).toEqual([['t2v1', true]])
      const r = await again(s)
      expect(s.state.facts).toEqual(['甲改', '丙'])
      expect(s.state.npcs[id]!.name).toBe('蘇小曼')
      const nar = fake.calls.filter((c) => c.task === 'narration').at(-1)!
      expect(nar.user).toContain('甲改')
      expect(r.versionId).toBe('t2v2')
      expect(turnVersions(s).map((v) => [v.versionId, v.current])).toEqual([
        ['t2v1', false],
        ['t2v2', true],
      ])
      switchVersion(s, 't2v1')
      expect(s.state.facts).toEqual(['甲改', '乙'])
      expect(s.state.npcs[id]!.name).toBe('蘇小曼')
      eachBranchReplays(s)
    }
  })

  it('改完再重來兩次，三個版本都在清單上（跳過手動修改認同一輪）', async () => {
    const { session: s } = await twoTurns()
    ok(s, 'edit_fact', { text: '一' })
    await regenerateTurn(s)
    ok(s, 'edit_fact', { text: '二' })
    await rejudgeTurn(s)
    ok(s, 'delete_fact', { factId: factId(s, '一') })
    expect(turnVersions(s).map((v) => v.versionId)).toEqual(['t2v1', 't2v2', 't2v3'])
    for (const v of ['t2v1', 't2v2', 't2v3']) {
      switchVersion(s, v)
      expect(turnVersions(s).map((x) => x.versionId), v).toEqual(['t2v1', 't2v2', 't2v3'])
      expect(s.state.facts, v).toContain('二')
      expect(s.state.facts, v).not.toContain('一')
    }
    eachBranchReplays(s)
  })

  it('回到這輪之前：故事退回，改過的還在；那個版本沒有的人與筆記照改過的補上（規則 3）', async () => {
    const { session: s } = await twoTurns()
    const id = npc(s, '蘇曼')!.id
    ok(s, 'edit_fact', { factId: factId(s, '甲'), text: '甲改' })
    ok(s, 'edit_note', { npcId: id, factId: notes(s, id)[0]!.id, text: '在十樓上班' })
    ok(s, 'edit_note', { npcId: id, text: '左手有一道疤' })
    rewindTurn(s)
    rewindTurn(s)
    expect(s.state.turn).toBe(0)
    expect(s.state.narrative).toEqual([])
    expect(s.state.facts).toEqual(['甲改'])
    expect(notes(s, id).map((f) => f.text)).toEqual(['在十樓上班', '左手有一道疤'])
    // 補上的人與筆記的輪次、時間不會在未來
    for (const f of notes(s, id)) expect(f.turn).toBeLessThanOrEqual(s.state.turn)
    for (const f of notes(s, id)) expect(f.time).toBeLessThanOrEqual(s.state.time)
    expect(s.state.npcs[id]!.lastSeenTurn ?? 0).toBeLessThanOrEqual(0)
    for (const f of facts(s)) expect(f.time ?? 0).toBeLessThanOrEqual(s.state.time)
    eachBranchReplays(s)
    // 接著玩、存讀檔照常
    await runTurn(s, '重新來過')
    const loaded = saveAndLoad(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
    expect(allEvents(loaded)).toEqual(allEvents(s))
    eachBranchReplays(loaded)
  })

  it('之後的正文寫到新的發展，AI 照樣更新：最後寫的為準（規則 2）', async () => {
    const { session: s } = game([withSuman()])
    await runTurn(s, '第一輪')
    const id = npc(s, '蘇曼')!.id
    ok(s, 'edit_note', { npcId: id, factId: notes(s, id)[0]!.id, text: '在十樓上班' })
    const note = notes(s, id)[0]!
    const { session: s2 } = testSession({ intent: '{"commands":[]}', narration: NAR, extraction: ex({ npcNotes: [{ id, note: '調到一樓上班了', replaces: note.id }] }) })
    s2.state = s.state
    s2.timeline = s.timeline
    await runTurn(s2, '第二輪')
    expect(notes(s2, id).map((f) => f.text)).toEqual(['調到一樓上班了'])
    // 玩家再改一次，又以玩家的為準
    ok(s2, 'edit_note', { npcId: id, factId: notes(s2, id)[0]!.id, text: '調到二樓' })
    expect(notes(s2, id).map((f) => f.text)).toEqual(['調到二樓'])
    eachBranchReplays(s2)
  })

  it('在舊版本上改，切到新版本也看得到；兩邊的狀態不同時只改同一件事', async () => {
    const { session: s } = await twoTurns()
    await regenerateTurn(s) // t2v2：甲、丙
    switchVersion(s, 't2v1') // 甲、乙
    ok(s, 'delete_fact', { factId: factId(s, '乙') })
    ok(s, 'delete_fact', { factId: factId(s, '甲') })
    expect(s.state.facts).toEqual([])
    switchVersion(s, 't2v2')
    expect(s.state.facts).toEqual(['丙'])
    eachBranchReplays(s)
  })

  it('重生成失敗時還原，手動修改也還在', async () => {
    let fail = false
    const { session: s } = testSession({
      intent: '{"commands":[]}',
      narration: () => {
        if (fail) throw new Error('網路錯誤')
        return NAR
      },
      extraction: ex({ facts: ['甲'] }),
    })
    await runTurn(s, '第一輪')
    ok(s, 'edit_fact', { factId: factId(s, '甲'), text: '甲改' })
    const before = structuredClone(s.state)
    fail = true
    await expect(regenerateTurn(s)).rejects.toThrow('網路錯誤')
    expect(s.state).toEqual(before)
  })

  it('紀要的重要度不受手動修改影響；事件的歸屬是玩家改的那一輪', async () => {
    const { session: s } = await twoTurns()
    ok(s, 'edit_fact', { text: '補一條' })
    expect(s.state.events.at(-1)!.turn).toBe(2)
    expect(turnChanges(s, 1).some((c) => c.manual)).toBe(false)
  })
})

describe('撤銷 AI 的變化不會弄丟玩家改過的', () => {
  it('改寫過的事實、筆記、改過的新人物：那一行不能再撤銷；沒改過的照樣可以', async () => {
    const { session: s } = game([withSuman({ facts: ['甲', '乙'] })])
    await runTurn(s, '看看')
    const id = npc(s, '蘇曼')!.id
    const undoable = () => turnChanges(s).filter((c) => c.undoable).map((c) => c.text)
    expect(undoable()).toEqual(['新人物：蘇曼（31 歲）', '蘇曼：在九樓上班', '甲', '乙'])
    ok(s, 'edit_fact', { factId: factId(s, '甲'), text: '甲改' })
    ok(s, 'edit_note', { npcId: id, factId: notes(s, id)[0]!.id, text: '在十樓上班' })
    expect(undoable()).toEqual(['乙'])
    expect(undoChange(s, s.state.events.find((e) => e.type === 'fact_added')!.id)).toMatchObject({ ok: false, reason: '撤銷：現在退不乾淨，要退就「回到這一輪之前」' })
    expect(s.state.facts).toEqual(['甲改', '乙'])
  })
})

describe('已知事實：edit_fact、delete_fact', () => {
  it('補一條、改寫、刪除；id 不變；理由寫給人看', async () => {
    const { session: s } = game([ex({ facts: ['甲', '乙'] })])
    await runTurn(s, '看看')
    ok(s, 'edit_fact', { text: '  多一點\n空白  ' })
    expect(s.state.facts).toEqual(['甲', '乙', '多一點 空白'])
    const added = facts(s).at(-1) as FactRecord
    expect(added).toMatchObject({ id: `g${s.state.events.at(-1)!.seq}`, turn: 1, time: s.state.time })
    const id = factId(s, '甲')
    ok(s, 'edit_fact', { factId: id, text: '甲改' })
    expect(facts(s)[0]).toMatchObject({ id, text: '甲改', turn: 1 })
    ok(s, 'delete_fact', { factId: id })
    expect(s.state.facts).toEqual(['乙', '多一點 空白'])
    refused(s, 'edit_fact', { text: '   ' }, '要寫內容')
    refused(s, 'edit_fact', { factId: id, text: '甲' }, '這一條已經不在了')
    refused(s, 'edit_fact', { factId: factId(s, '乙'), text: '乙' }, '沒有要改的')
    refused(s, 'edit_fact', { text: '乙' }, '已經有一樣的一條')
    refused(s, 'delete_fact', { factId: id }, '這一條已經不在了')
    expect(turnChanges(s).filter((c) => c.manual).map((c) => c.text)).toEqual(['補上已知事實：多一點 空白', '已知事實「甲」改成「甲改」', '刪掉已知事實：甲改'])
    eachBranchReplays(s)
  })

  it('太長的只截到安全網；別的版本裡改完和另一條一樣時併成一條', async () => {
    const { session: s } = game([ex({ facts: ['甲'] }), ex({ facts: ['乙'] }), ex({ facts: ['甲改'] })])
    await runTurn(s, '一')
    await runTurn(s, '二')
    await regenerateTurn(s) // 甲、甲改
    switchVersion(s, 't2v1') // 甲、乙
    ok(s, 'edit_fact', { factId: factId(s, '甲'), text: '甲改' })
    switchVersion(s, 't2v2')
    expect(s.state.facts).toEqual(['甲改'])
    ok(s, 'edit_fact', { text: '長'.repeat(500) })
    expect([...s.state.facts.at(-1)!].length).toBe(200)
    eachBranchReplays(s)
  })

  it('舊存檔（沒有 core.facts 的模組狀態）讀進來，手動修改過的事實推得回來', async () => {
    const { session: s } = game([ex({ facts: ['甲', '乙'] })])
    await runTurn(s, '看看')
    ok(s, 'edit_fact', { factId: factId(s, '甲'), text: '甲改' })
    ok(s, 'delete_fact', { factId: factId(s, '乙') })
    const derived = structuredClone(s.state)
    const want = facts(s)
    delete (derived.modules as Record<string, unknown>)['core.facts']
    expect(activeFactRecords(factsStateOf(derived)).map((f) => [f.id, f.text])).toEqual(want.map((f) => [f.id, f.text]))
  })
})

describe('人物：edit_person、edit_note、delete_note', () => {
  it('改名字、年齡、描述、稱呼；改名時舊的名字留成稱呼，以前的寫法照樣認得', async () => {
    const { session: s } = game([withSuman()])
    await runTurn(s, '看看')
    const id = npc(s, '蘇曼')!.id
    ok(s, 'edit_person', { npcId: id, name: ' 蘇小曼 ', age: 35, description: '總是穿白襯衫' })
    expect(s.state.npcs[id]).toMatchObject({ name: '蘇小曼', age: 35, description: '總是穿白襯衫', aliases: ['蘇曼'] })
    expect(turnChanges(s).find((c) => c.manual)!.text).toBe('「蘇曼」改名叫「蘇小曼」，也改了年齡、描述、稱呼')
    expect(moduleCtx(s).entities.find('npc', '蘇曼').map((e) => e.id)).toEqual([id])
    ok(s, 'edit_person', { npcId: id, aliases: ['曼姐', '曼姐', '', '蘇小曼'] })
    expect(s.state.npcs[id]!.aliases).toEqual(['曼姐'])
    expect(turnChanges(s).filter((c) => c.manual).at(-1)!.text).toBe('改了蘇小曼的稱呼')
    refused(s, 'edit_person', { npcId: id, name: '  ' }, '名字不能空白')
    refused(s, 'edit_person', { npcId: id, name: '蘇小曼' }, '沒有要改的')
    refused(s, 'edit_person', { npcId: id }, '沒有要改的')
    refused(s, 'edit_person', { npcId: 'pc', name: '別人' }, '主角的資料不在這裡改')
    refused(s, 'edit_person', { npcId: 'nobody', name: '別人' }, '沒有這個人')
    eachBranchReplays(s)
  })

  it('INV-1：年齡照 core/validate.ts 的結構檢查；不合格的整筆不改（不默默換成別的數字）', async () => {
    const { session: s } = game([withSuman()])
    await runTurn(s, '看看')
    const id = npc(s, '蘇曼')!.id
    for (const age of [17, 0, -5, 17.9, '十七', '', null, 'abc', NaN]) {
      const before = structuredClone(s.state)
      const r = run(s, 'edit_person', { npcId: id, name: '改了的名字', age })
      expect(r.ok, String(age)).toBe(false)
      expect(r.reason, String(age)).toBeTruthy()
      expect(s.state, String(age)).toEqual(before)
    }
    for (const [age, want] of [[18, 18], ['25', 25], [40.7, 40]] as const) {
      ok(s, 'edit_person', { npcId: id, age })
      expect(s.state.npcs[id]!.age).toBe(want)
    }
  })

  it('筆記：補一條（重要度 4）、改寫（重要度不變）、刪除；理由寫給人看', async () => {
    const { session: s } = game([withSuman()])
    await runTurn(s, '看看')
    const id = npc(s, '蘇曼')!.id
    const first = notes(s, id)[0]!
    ok(s, 'edit_note', { npcId: id, text: '欠你一頓飯' })
    expect(notes(s, id).at(-1)).toMatchObject({ text: '欠你一頓飯', importance: 4, turn: 1 })
    ok(s, 'edit_note', { npcId: id, factId: first.id, text: '在十樓上班' })
    expect(notes(s, id)[0]).toMatchObject({ id: first.id, text: '在十樓上班', importance: first.importance })
    refused(s, 'edit_note', { npcId: id, text: '' }, '要寫內容')
    refused(s, 'edit_note', { npcId: id, text: '欠你一頓飯' }, '已經有一樣的一條')
    refused(s, 'edit_note', { npcId: id, factId: 'f999', text: '新的' }, '這一條已經不在了')
    ok(s, 'delete_note', { npcId: id, factId: first.id })
    expect(notes(s, id).map((f) => f.text)).toEqual(['欠你一頓飯'])
    refused(s, 'delete_note', { npcId: id, factId: first.id }, '這一條已經不在了')
    expect(turnChanges(s).filter((c) => c.manual).map((c) => c.text)).toEqual(['補上蘇曼的筆記：欠你一頓飯', '蘇曼的筆記「在九樓上班」改成「在十樓上班」', '刪掉蘇曼的筆記：在十樓上班'])
    eachBranchReplays(s)
  })

  it('還沒登場的世界角色也可以先改、先寫筆記：照世界包建檔，之後登場用改過的', async () => {
    const { session: s } = game([])
    const def = Object.values(s.world.characters).find((c) => !s.state.npcs[c.id])!
    ok(s, 'edit_person', { npcId: def.id, description: '改過的描述' })
    expect(s.state.npcs[def.id]).toMatchObject({ name: def.name, age: def.age, description: '改過的描述', origin: 'world' })
    expect(s.state.npcs[def.id]!.lastSeenTurn).toBeUndefined()
    ok(s, 'edit_note', { npcId: def.id, text: '其實很怕黑' })
    expect(q(s, 'core.people.profile', def.id)).toContain('其實很怕黑')
    eachBranchReplays(s)
  })
})

describe('移除與恢復人物：remove_person、restore_person（INV-80）', () => {
  it('只標記：不在名單、在場、檢索；資料、紀要照樣在，名字照樣查得到；可以恢復', async () => {
    const { session: s } = game([withSuman({ facts: ['蘇曼請你喝酒'] })])
    await runTurn(s, '看看')
    const id = npc(s, '蘇曼')!.id
    const records = structuredClone(s.state.records)
    ok(s, 'remove_person', { npcId: id })
    expect(s.state.npcs[id]).toMatchObject({ name: '蘇曼', removed: true })
    expect(notes(s, id)).toHaveLength(1)
    expect(s.state.records).toEqual(records)
    expect(s.state.facts).toEqual(['蘇曼請你喝酒'])
    expect(moduleCtx(s).entities.list('npc').some((e) => e.id === id)).toBe(false)
    expect(moduleCtx(s).entities.find('npc', '蘇曼')).toEqual([])
    expect(q(s, 'core.people.active', id)).toBe(false)
    expect(q(s, 'core.people.label', id)).toBe('蘇曼')
    expect(turnChanges(s).find((c) => c.manual)!.text).toBe('移除蘇曼：之後不再出現')
    refused(s, 'remove_person', { npcId: id }, '這個人已經移除了')
    refused(s, 'edit_person', { npcId: id, name: '別的' }, '這個人已經移除了，先恢復再改')
    refused(s, 'edit_note', { npcId: id, text: '別的' }, '這個人已經移除了，先恢復再改')
    ok(s, 'restore_person', { npcId: id })
    expect(s.state.npcs[id]!.removed).toBeUndefined()
    expect(moduleCtx(s).entities.find('npc', '蘇曼')).toHaveLength(1)
    refused(s, 'restore_person', { npcId: id }, '這個人沒有被移除')
    eachBranchReplays(s)
  })

  it('主角不能移除；不認得的 id 不能移除', () => {
    const { session: s } = game([])
    refused(s, 'remove_person', { npcId: s.state.protagonist.id }, '主角不能移除')
    refused(s, 'remove_person', { npcId: 'nobody' }, '沒有這個人')
    refused(s, 'remove_person', {}, '沒有這個人')
  })

  it('重來、倒回之後還是移除的；世界包的角色移除後不會當成還沒登場的又列出來', async () => {
    const { session: s } = game([withSuman(), ex(), ex()])
    const def = Object.values(s.world.characters).find((c) => !s.state.npcs[c.id])!
    ok(s, 'remove_person', { npcId: def.id })
    expect(moduleCtx(s).entities.list('npc').some((e) => e.id === def.id)).toBe(false)
    await runTurn(s, '一')
    const id = npc(s, '蘇曼')!.id
    ok(s, 'remove_person', { npcId: id })
    await regenerateTurn(s)
    expect([s.state.npcs[id]!.removed, s.state.npcs[def.id]!.removed]).toEqual([true, true])
    rewindTurn(s)
    expect([s.state.npcs[id]!.removed, s.state.npcs[def.id]!.removed]).toEqual([true, true])
    eachBranchReplays(s)
  })
})
