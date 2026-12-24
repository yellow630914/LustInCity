// M1-swipe：事件溯源的快照、分支與 Swipe（01 章 §3.5、§5）。
// 重生成正文不重擲骰、判定不變；重新判定回到這一輪開始前重跑整輪；原版本保留可切換。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import { newGameFromWorld } from '../src/pipeline/session'
import { allEvents, stateAt } from '../src/pipeline/timeline'
import { regenerateTurn, rejudgeTurn, runTurn, swipeState, switchVersion, turnVersions } from '../src/pipeline/turn'
import { answerCommand } from '../src/pipeline/changes'
import { energyFixture } from '../src/testing/fixtures'
import { coreOf, eachBranchReplays, energy, saveAndLoad, testSession } from './helpers'
import type { GameState } from '../src/core/state'
import type { GameModule } from '../src/kernel/types'

const NAR_A = '版本 A：你在樓下的便利店前站了一會兒。'.repeat(4)
const NAR_B = '版本 B：雨停了，你沿著騎樓慢慢走。'.repeat(4)
const NAR_C = '版本 C：手機響了，是房東。'.repeat(4)
const ex = (fact: string, delta = 0) => JSON.stringify({ narrativeLine: fact, characters: [], facts: [fact], ...(delta ? { commands: [{ type: 'modify_energy', params: { delta } }] } : {}) })
const WAIT = (m: number) => JSON.stringify({ commands: [{ type: 'wait', params: { minutes: m, activity: '發呆' } }] })

/** 結果相關的狀態（不含事件日誌與序號） */
const core = coreOf

function swipeSession() {
  return testSession(
    {
      intent: inSequence(WAIT(30), WAIT(90), WAIT(10)),
      narration: inSequence(NAR_A, NAR_B, NAR_C),
      extraction: inSequence(ex('事實 A', -10), ex('事實 B', -20), ex('事實 C')),
    },
    [energyFixture],
  )
}


describe('M1-swipe：快照與 LLM 輸出的保存', () => {
  it('每一輪開始前保存快照；從快照還原得到那一刻的狀態', async () => {
    const { session } = swipeSession()
    await runTurn(session, '等一下')
    const before2 = structuredClone(session.state)
    const lastSeq = session.state.events.at(-1)!.seq
    await runTurn(session, '再等一下')
    expect(session.snapshots.has(lastSeq)).toBe(true)
    expect(core(stateAt(session, session.state.branchId, lastSeq))).toEqual(core(before2))
  })

  it('INV-3：LLM 的輸出以事件 payload 保存，重播得到同樣的輪次、正文、紀要、模組狀態', async () => {
    const { session, fake } = swipeSession()
    const base = structuredClone(session.state)
    await runTurn(session, '等一下')
    await runTurn(session, '再等一下')
    const types = session.state.events.map((e) => e.type)
    for (const t of ['turn_started', 'intent_parsed', 'turn_resolved', 'narration_written', 'extraction_parsed', 'record_written']) expect(types.filter((x) => x === t)).toHaveLength(2)
    const intent = session.state.events.find((e) => e.type === 'intent_parsed')!
    expect(intent.payload.commands).toMatchObject([{ type: 'wait', params: { minutes: 30 } }])
    const calls = fake.calls.length
    const replayed = session.kernel.replay(base, session.state.events)
    expect(fake.calls.length).toBe(calls) // 重播不呼叫 LLM
    expect(core(replayed)).toEqual(core(session.state))
  })
})

describe('M1-swipe：重生成正文', () => {
  it('INV-14：判定不變、不重擲骰、不重跑意圖解析；新版本在新分支，原版本保留可以切回去', async () => {
    const { session, fake } = swipeSession()
    const r1 = await runTurn(session, '等一下')
    const original = structuredClone(session.state)
    const resolvedIds = session.state.events.slice(0, session.state.events.findIndex((e) => e.type === 'turn_resolved') + 1).map((e) => e.id)
    const intentCalls = fake.calls.filter((c) => c.task === 'intent').length

    const r2 = await regenerateTurn(session)
    expect(fake.calls.filter((c) => c.task === 'intent').length).toBe(intentCalls)
    // 判定的事件原樣沿用（同一批事件、同一個判定摘要）
    expect(session.state.events.slice(0, resolvedIds.length).map((e) => e.id)).toEqual(resolvedIds)
    expect(r2.brief).toEqual(r1.brief)
    expect(r2.turn).toBe(1)
    expect(session.state.time).toBe(original.time)
    // 敘事與萃取重跑：新的正文、新的事實與數值
    expect(r2.body).toBe(NAR_B)
    expect(session.state.facts).toEqual(['事實 B'])
    expect(energy(session)).toBe(60)
    expect(session.state.narrative).toHaveLength(1)
    expect(session.state.records).toHaveLength(1)
    expect(r2.versionId).toBe('t1v2')
    expect(r2.branchId).not.toBe(r1.branchId)
    expect(r2.prompts.intent).toBeUndefined()
    expect(turnVersions(session)).toEqual([
      { versionId: 't1v1', branchId: 'main', index: 1, kind: 'original', current: false },
      { versionId: 't1v2', branchId: r2.branchId, index: 2, kind: 'regenerate', current: true },
    ])

    switchVersion(session, 't1v1')
    expect(core(session.state)).toEqual(core(original))
    switchVersion(session, 't1v2')
    expect(session.state.narrative[0]!.body).toBe(NAR_B)
    eachBranchReplays(session)
  })

  /** 正文替主角答應一件事（重大決定，萃取可以送） */
  const promise: GameModule = {
    id: 'test.promise', name: '答應（測試）', tier: 'common',
    events: { promised: { reduce: () => {}, summary: () => '主角答應了' } },
    commands: [{ type: 'promise', tier: 1, description: '答應', params: {}, confirm: () => ({ title: '答應', summary: '' }), resolve: (ctx) => void ctx.emit('promised') }],
  }

  it('萃取記下的變化與正文替主角做的決定，重生成時一起丟掉；判定時提出的確認請求保留', async () => {
    const { session } = testSession(
      {
        intent: '{"commands":[{"type":"test_sign_contract","params":{},"ask":true}]}',
        narration: inSequence(NAR_A, NAR_B),
        extraction: inSequence(JSON.stringify({ ...JSON.parse(ex('事實 A', -10)), commands: [...JSON.parse(ex('事實 A', -10)).commands, { type: 'promise', params: {} }] }), ex('事實 B')),
      },
      [energyFixture, promise],
    )
    const t1 = await runTurn(session, '好吧……')
    expect(session.state.pending).toHaveLength(1)
    expect(t1.changes.flatMap((c) => c.notice ?? [])).toEqual(['主角答應了'])
    const r = await regenerateTurn(session)
    expect(session.state.pending).toHaveLength(1)
    expect(r.pending).toHaveLength(1)
    expect(r.changes.some((c) => c.notice)).toBe(false)
    expect(energy(session)).toBe(80)
    expect(session.state.facts).toEqual(['事實 B'])
    expect(session.state.modules['test.energy']).toMatchObject({ signed: false })
  })
})

describe('M1-swipe：重新判定', () => {
  it('回到這一輪開始前，用同樣的輸入重跑整輪（意圖重新解析、判定重新做）', async () => {
    const { session, fake } = swipeSession()
    await runTurn(session, '等一下')
    const before = session.state.time
    const r = await rejudgeTurn(session)
    expect(fake.calls.filter((c) => c.task === 'intent')).toHaveLength(2)
    expect(fake.calls.filter((c) => c.task === 'intent')[1]!.user).toContain('等一下')
    expect(session.state.time).toBe(before + 60) // 30 → 90 分鐘
    expect(r.turn).toBe(1)
    expect(r.body).toBe(NAR_B)
    expect(session.state.narrative.map((n) => n.body)).toEqual([NAR_B])
    expect(turnVersions(session).map((v) => [v.versionId, v.kind, v.current])).toEqual([
      ['t1v1', 'original', false],
      ['t1v2', 'rejudge', true],
    ])
    // 重新判定的新事件序號和原版本不同（之後的亂數由「存檔種子 + 序號」決定，自然重擲）
    const seqs = allEvents(session).map((e) => e.seq)
    expect(new Set(seqs).size).toBe(seqs.length)
    eachBranchReplays(session)
  })

  it('原本那一輪有回答確認請求時，重新判定照樣回答', async () => {
    const { session } = testSession({ intent: inSequence('{"commands":[{"type":"test_sign_contract","params":{},"ask":true}]}', '{"commands":[]}'), narration: NAR_A, extraction: '{}' }, [energyFixture])
    await runTurn(session, '好吧……')
    await runTurn(session, '', { commands: [answerCommand(session.state.pending[0]!.id, 'confirm')] })
    await rejudgeTurn(session)
    expect(session.state.pending).toEqual([])
    expect(session.state.modules['test.energy']).toMatchObject({ signed: true })
  })
})

describe('M1-swipe：分支、存讀檔與失敗', () => {
  it('INV-15：第三版、在舊版本上繼續玩、切回去：每個分支各自完整，事件不遺失', async () => {
    const { session } = swipeSession()
    await runTurn(session, '等一下')
    await regenerateTurn(session)
    await regenerateTurn(session)
    expect(turnVersions(session).map((v) => v.versionId)).toEqual(['t1v1', 't1v2', 't1v3'])
    const total = allEvents(session).length
    switchVersion(session, 't1v1')
    expect(allEvents(session).length).toBe(total) // 切換分支不丟事件
    await runTurn(session, '然後呢') // 在第一版上接著玩
    expect(session.state.turn).toBe(2)
    expect(turnVersions(session, 1).find((v) => v.current)!.versionId).toBe('t1v1')
    switchVersion(session, 't1v3')
    expect(session.state.turn).toBe(1)
    expect(session.state.narrative[0]!.body).toBe(NAR_C)
    expect(turnVersions(session, 2)).toEqual([]) // 這個分支沒有第 2 輪
    const ids = allEvents(session).map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    eachBranchReplays(session)
  })

  it('INV-15：存讀檔保留分支：讀檔後還能切換版本、再重生成', async () => {
    const { session } = swipeSession()
    await runTurn(session, '等一下')
    await regenerateTurn(session)
    const loaded = saveAndLoad(session)
    expect(core(loaded.state)).toEqual(core(session.state))
    expect(turnVersions(loaded)).toEqual(turnVersions(session))
    switchVersion(loaded, 't1v1')
    expect(loaded.state.narrative[0]!.body).toBe(NAR_A)
    const r = await regenerateTurn(loaded)
    expect(r.versionId).toBe('t1v3') // 版本 id 在所有分支間唯一
    expect(turnVersions(loaded).map((v) => v.versionId)).toEqual(['t1v1', 't1v2', 't1v3'])
    eachBranchReplays(loaded)
  })

  it('重生成失敗時，狀態與分支都還原', async () => {
    let fail = false
    const { session } = testSession(
      {
        intent: WAIT(30),
        narration: () => {
          if (fail) throw new Error('網路錯誤')
          return NAR_A
        },
        extraction: ex('事實 A'),
      },
      [energyFixture],
    )
    await runTurn(session, '等一下')
    const before = structuredClone(session.state)
    const branches = structuredClone(session.timeline.branches)
    fail = true
    await expect(regenerateTurn(session)).rejects.toThrow('網路錯誤')
    await expect(rejudgeTurn(session)).rejects.toThrow('網路錯誤')
    expect(session.state).toEqual(before)
    expect(session.timeline.branches).toEqual(branches)
    expect(session.timeline.offline).toEqual([])
  })

  it('還沒有一輪、或舊存檔（沒有回合事件）時不能重來；之後的新一輪可以', async () => {
    const { session } = swipeSession()
    expect(swipeState(session)).toMatchObject({ canRegenerate: false, canRejudge: false })
    await expect(regenerateTurn(session)).rejects.toThrow()
    // 模擬 M0 的存檔：有輪次與正文，事件裡沒有回合紀錄、沒有分支
    await runTurn(session, '等一下')
    const old = structuredClone(session.state) as unknown as Record<string, unknown>
    old.events = (old.events as { type: string }[]).filter((e) => !['turn_started', 'intent_parsed', 'turn_resolved', 'narration_written', 'extraction_parsed', 'record_written'].includes(e.type)).map((e) => ({ ...e, branchId: undefined }))
    delete old.branchId
    delete old.pending
    const { session: s2 } = swipeSession()
    s2.state = old as unknown as GameState
    const migrated = saveAndLoad({ ...s2, timeline: undefined as never })
    expect(swipeState(migrated).canRejudge).toBe(false)
    await runTurn(migrated, '繼續')
    expect(swipeState(migrated)).toMatchObject({ canRegenerate: true, canRejudge: true })
    await rejudgeTurn(migrated)
    expect(migrated.state.narrative).toHaveLength(2)
    eachBranchReplays(migrated)
  })

  it('介面先建立 session 再換上開局狀態：第一輪前以新的開局狀態為根', async () => {
    const { session } = swipeSession()
    const start = newGameFromWorld(session.world)
    start.protagonist = { ...start.protagonist, name: '測試主角' }
    session.state = start
    session.kernel.ensureState(session.state, session.world)
    await runTurn(session, '等一下')
    await rejudgeTurn(session)
    expect(session.state.protagonist.name).toBe('測試主角')
    switchVersion(session, 't1v1')
    expect(session.state.protagonist.name).toBe('測試主角')
  })
})
