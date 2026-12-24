// M1-changes：本輪狀態變化面板（01 章 §3.4、§4.4）與撤銷（02 章 §2.2.1 撤銷連動）。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import type { Command } from '../src/core/types'
import { turnChanges, undoChange } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { runTurn } from '../src/pipeline/turn'
import { energyFixture } from '../src/testing/fixtures'
import { energy, saveAndLoad, testSession } from './helpers'

const NAR = '你在大堂繞了一圈，腿痠得厲害，吧檯後面的人說酒吧晚上才開。'.repeat(3)
const FACT = '大堂酒吧晚上八點後才營業'
const EXTRACTION = JSON.stringify({
  narrativeLine: '在大堂閒晃',
  characters: [{ name: '蘇曼', role: 'present' }],
  facts: [FACT],
  newNpcs: [{ name: '蘇曼', age: 31, description: '穿套裝的女人' }],
  commands: [
    { type: 'modify_energy', params: { delta: -20 } },
    { type: 'try_luck', params: {} },
  ],
})

function busyTurn() {
  return testSession(
    {
      intent: inSequence('{"commands":[{"type":"fly","params":{}},{"type":"move","params":{"to":"月球"}}]}', '{"commands":[]}'),
      narration: NAR,
      extraction: inSequence(EXTRACTION, '{}'),
    },
    [energyFixture],
  )
}

describe('M1-changes：事件摘要與本輪變化', () => {
  it('摘要在事件產生時算好存進事件；流程事件、引擎推進的時間沒有摘要', async () => {
    const { session } = busyTurn()
    session.state.time = 9 * 60 + 50
    resolveCommands(session, [{ id: 'r', type: 'rest', params: {}, source: 'intent', tier: 1 }], { ambient: false })
    await runTurn(session, '四處看看')
    const byType = (t: string) => session.state.events.filter((e) => e.type === t)
    expect(byType('fact_added')[0]!.summary).toBe(FACT)
    expect(byType('energy_changed').find((e) => e.source === 'extraction')!.summary).toBe('精力 -20')
    expect(byType('npc_created')[0]!.summary).toBe('新人物：蘇曼（31 歲）')
    for (const t of ['turn_started', 'intent_parsed', 'turn_resolved', 'narration_written', 'extraction_parsed', 'record_written', 'time_advanced', 'npc_seen']) {
      expect(byType(t).length, t).toBeGreaterThan(0)
      expect(byType(t).every((e) => !e.summary), t).toBe(true)
    }
  })

  it('萃取照正文推進的時間有摘要（玩家才看得到正文讓時間過了多久）', () => {
    const { session } = testSession({}, [energyFixture])
    session.state.time = 10 * 60
    const r = resolveCommands(session, [{ id: 'x', type: 'rest', params: {}, source: 'extraction', tier: 1 }], { ambient: false })
    const t = r.events.find((e) => e.type === 'time_advanced')!
    expect(t.source).toBe('extraction')
    expect(t.summary).toMatch(/^時間過了 1 小時（現在 .*11:00）$/)
  })

  it('TurnResult.changes：變化可撤銷、被拒絕的嘗試附理由與來源', async () => {
    const { session } = busyTurn()
    const r = await runTurn(session, '四處看看')
    const rejected = r.changes.filter((c) => c.kind === 'rejected')
    expect(rejected.map((c) => [c.source, c.text])).toEqual([
      ['intent', '沒有發生：這個行動：遊戲裡沒有對應的規則'],
      ['intent', '沒有發生：移動：沒有「月球」這個地點'],
      ['extraction', '沒有記錄：碰運氣：結果要在寫正文之前由遊戲判定，正文寫的結果沒有記錄'],
    ])
    expect(rejected.every((c) => !c.undoable)).toBe(true)
    const changes = r.changes.filter((c) => c.kind === 'change')
    expect(changes.map((c) => [c.text, c.icon, c.source, c.undoable])).toEqual([
      ['新人物：蘇曼（31 歲）', 'userPlus', 'extraction', true],
      [FACT, 'bookmark', 'extraction', true],
      ['精力 -20', 'heart', 'extraction', true],
    ])
    expect(turnChanges(session)).toEqual(r.changes)
    // 存讀檔後一樣（被拒絕的嘗試也在日誌裡）
    expect(turnChanges(saveAndLoad(session))).toEqual(r.changes)
  })

  it('INV-13：撤銷寫成反向事件、紀要連動、重播一致；同一項不能撤銷兩次', async () => {
    const { session } = busyTurn()
    const base = structuredClone(session.state)
    const r = await runTurn(session, '四處看看')
    expect(r.record.facts).toContain(FACT)
    const id = (text: string) => r.changes.find((c) => c.text === text)!.eventId

    const before = session.state.records.at(-1)!
    const u1 = undoChange(session, id(FACT))
    expect(u1.ok).toBe(true)
    expect(session.state.facts).not.toContain(FACT)
    const rec = session.state.records.at(-1)!
    // 紀要換成新物件（介面以物件參照判斷要不要重畫那一輪）
    expect(rec).not.toBe(before)
    expect(rec.facts).not.toContain(FACT)
    expect(rec.text).not.toContain(FACT)
    expect(u1.changes.find((c) => c.text === FACT)).toMatchObject({ undone: true, undoable: false })
    // 撤銷產生的事件不另外列出
    expect(u1.changes).toHaveLength(r.changes.length)

    expect(undoChange(session, id('精力 -20')).ok).toBe(true)
    expect(energy(session)).toBe(80)
    expect(undoChange(session, id('新人物：蘇曼（31 歲）')).ok).toBe(true)
    expect(Object.values(session.state.npcs).map((n) => n.name)).not.toContain('蘇曼')

    const again = undoChange(session, id(FACT))
    expect(again.ok).toBe(false)
    expect(again.reason).toContain('已經撤銷過了')

    const undoEvents = session.state.events.filter((e) => e.causedBy?.startsWith('undo:'))
    // 撤銷新人物：紀要的人物標籤拿掉那個人（ADR 0009）
    expect(undoEvents.map((e) => e.type)).toEqual(['fact_removed', 'undone', 'record_revised', 'energy_changed', 'undone', 'npc_removed', 'undone', 'record_revised'])
    expect(session.state.records.at(-1)!.characters.map((c) => c.name)).not.toContain('蘇曼')
    expect(session.state.records.at(-1)!.text).not.toContain('蘇曼')
    expect(undoEvents.every((e) => e.source === 'ui' && e.turn === 1)).toBe(true)

    const replayed = session.kernel.replay(base, session.state.events)
    expect(replayed.facts).toEqual(session.state.facts)
    expect(replayed.npcs).toEqual(session.state.npcs)
    expect(replayed.records).toEqual(session.state.records)
    expect(replayed.modules).toEqual(session.state.modules)
  })

  it('INV-13：只看有沒有寫怎麼退、是不是最新一輪，不看是誰引起的（ADR 0070）；舊的輪次、不存在的事件不行', async () => {
    const { session } = busyTurn()
    const cmd = (type: string, params: Record<string, unknown>, source: Command['source']): Command => ({ id: `${type}-${source}`, type, params, source, tier: 1 })
    session.state.time = 9 * 60 + 50
    const r = resolveCommands(session, [cmd('rest', {}, 'ui')])
    const fromUi = r.events.find((e) => e.type === 'energy_changed' && e.source === 'ui')!
    expect(undoChange(session, fromUi.id).ok).toBe(true)
    const tick = r.events.find((e) => e.type === 'energy_changed' && e.source === 'system')!
    expect(undoChange(session, tick.id).ok).toBe(true)
    const time = r.events.find((e) => e.type === 'time_advanced')!
    expect(undoChange(session, time.id).reason).toBe('撤銷：這種變化不能單獨撤銷，要退就「回到這一輪之前」')
    expect(undoChange(session, 'ev99999').reason).toContain('找不到')

    const t1 = await runTurn(session, '四處看看')
    await runTurn(session, '繼續')
    const old = t1.changes.find((c) => c.text === FACT)!
    expect(turnChanges(session, 1).find((c) => c.text === FACT)!.undoable).toBe(false)
    expect(undoChange(session, old.eventId).reason).toContain('最新一輪')
  })

  it('INV-6：AI 不能送出撤銷（undo 只開放給介面）', () => {
    const { session } = testSession({}, [energyFixture])
    const r = resolveCommands(session, [{ id: 'x', type: 'undo', params: { eventId: 'ev1' }, source: 'extraction', tier: 1 }], { ambient: false })
    expect(r.rejected).toEqual(['撤銷：只能由玩家在畫面上操作'])
  })
})
