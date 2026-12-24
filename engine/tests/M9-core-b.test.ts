// M9-core B 段（ADR 0051；dev/architecture.md §37）：場景的側欄、再試一次、什麼時候跳出來、場景自己的畫面。
// 核心不認得直播：這裡用測試模組的「說書」（boardFixture 的 test_tale）與幾個小模組。

import { describe, expect, it, vi } from 'vitest'
import { AiRefusal } from '../src/ai/errors'
import { createFakeProvider, type FakeReply } from '../src/ai/fake'
import { AiRouter, defaultAiConfig } from '../src/ai/router'
import type { ChatRequest, Provider } from '../src/ai/types'
import type { NarrativeEntry, SideLine } from '../src/core/types'
import type { SceneScreen } from '../src/kernel/device'
import type { CrowdDef, GameModule, SceneModeDef, UndoRefusal } from '../src/kernel/types'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { appView, sceneView } from '../src/pipeline/device'
import { runQuiet, runStaged } from '../src/pipeline/panels'
import type { Session } from '../src/pipeline/session'
import { releaseOffsets, rerunSide, SIDE_REASON_MAX, SIDE_SPAN_MAX } from '../src/pipeline/side'
import { allEvents } from '../src/pipeline/timeline'
import { canRewind, reextractTurn, regenerateTurn, rejudgeTurn, rewindTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import { BOARD_FIXTURE_ID, boardFixture, mailboxFixture, panelFixture, TALE_ROUNDS, type BoardFixtureState, type PanelFixtureState } from '../src/testing/fixtures'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const FIXTURES = [panelFixture, mailboxFixture, boardFixture]
const REPLIES = { intent: '{"commands":[]}', narration: '他清了清嗓子，把故事接下去。', extraction: '{"narrativeLine":"說了一段","characters":[],"facts":["故事說到一半"]}' }
const line = (text: string, who = '挑夫') => JSON.stringify({ who, text })
const LINES = [line('然後呢'), line('噓', '賣花的'), line('老樣子', '老鐵匠')].join('\n')
const START = { type: 'test_tale_start' }

const board = (s: Session) => s.state.modules[BOARD_FIXTURE_ID] as BoardFixtureState
const last = (s: Session): NarrativeEntry => s.state.narrative.at(-1)!
const side = (s: Session) => last(s).side
const types = (s: Session, turn = s.state.turn) => s.state.events.filter((e) => e.turn === turn).map((e) => e.type)
const own = (lines: SideLine[]) => lines.filter((l) => l.kind)
const said = (lines: SideLine[]) => lines.filter((l) => !l.kind).map((l) => l.text)

function game(crowd: FakeReply = LINES, more: GameModule[] = []) {
  const { session, fake } = testSession({ ...REPLIES, crowd }, [...FIXTURES, ...more])
  return { s: session, fake, asked: (task: string) => fake.calls.filter((c) => c.task === task) }
}
/** 開始說書（第一段就在這一輪） */
const start = (s: Session, cb = {}) => runTurn(s, '', { commands: [START], ...cb })

/** 每一種呼叫自己控制什麼時候到的服務 */
function manual(s: Session) {
  const calls: { task: string; req: ChatRequest; say: (t: string) => void; end: () => void; fail: (e: unknown) => void }[] = []
  const provider: Provider = {
    id: 'anthropic',
    chat: (req) =>
      new Promise((resolve, reject) => {
        let text = ''
        req.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Request was aborted.'), { name: 'AbortError' })))
        calls.push({ task: req.task, req, say: (t) => ((text += t), req.onText?.(t)), end: () => resolve({ text, stopReason: 'end_turn', model: req.model, usage: {} }), fail: reject })
      }),
  }
  s.ai = new AiRouter(defaultAiConfig(), [provider])
  return calls
}
const tick = () => new Promise((r) => setTimeout(r, 0))
/** crowd 用這個回應，其他任務照平常 */
function crowdFails(s: Session, how: (req: ChatRequest) => string) {
  const fake = createFakeProvider({ ...REPLIES, crowd: how }, 'anthropic')
  s.ai = new AiRouter(defaultAiConfig(), [fake])
  return fake
}
const thrown = (e: unknown) => () => {
  throw e
}

/** 只有一個場景的模組：side 怎麼組由測試給 */
const stage = (def: Partial<CrowdDef>, mode: Partial<SceneModeDef> = {}): GameModule => ({
  id: 'x',
  name: 'x',
  tier: 'common',
  crowd: [{ id: 'x.side', kind: 'chat', build: () => ({ task: 't', context: 'c', max: 5 }), parse: (_c, raw) => raw, ...def }],
  scenes: [{ id: 'x_stage', label: '台上', side: 'x.side', ...mode }],
  commands: [{ type: 'x_go', tier: 1, label: '上台', description: '上台', sources: ['ui'], params: {}, resolve: (ctx) => ctx.scene.enter('x_stage') }],
})
const GO = { commands: [{ type: 'x_go' }] }

describe('側欄：和萃取同時寫', () => {
  it('正文寫好之後兩個一起送；側欄先好、萃取先好，事件順序都一樣；一則一則給介面', async () => {
    for (const first of ['crowd', 'extraction']) {
      const { s } = game()
      const calls = manual(s)
      const got: SideLine[] = []
      const stages: string[] = []
      const turn = start(s, { onSide: (l: SideLine) => got.push(l), onStage: (x: string) => stages.push(x) })
      await tick()
      expect(calls.map((c) => c.task)).toEqual(['narration'])
      calls[0]!.say(REPLIES.narration)
      calls[0]!.end()
      await tick()
      expect(calls.map((c) => c.task)).toEqual(['narration', 'extraction', 'crowd'])
      const [, ex, crowd] = calls as [unknown, (typeof calls)[0], (typeof calls)[0]]
      const write = () => {
        crowd!.say(`${line('然後呢')}\n`)
        crowd!.say(line('噓', '賣花的'))
        crowd!.end()
      }
      const read = () => {
        ex!.say(REPLIES.extraction)
        ex!.end()
      }
      if (first === 'crowd') write()
      else read()
      await tick()
      // 第一則到了就給；另一個還沒好時什麼都還沒寫進狀態
      if (first === 'crowd') expect(said(got)).toEqual(['然後呢', '噓'])
      expect(side(s)).toBeUndefined()
      expect(types(s)).not.toContain('extraction_parsed')
      if (first === 'crowd') read()
      else write()
      const r = await turn
      const seq = types(s)
      expect(seq.slice(seq.indexOf('narration_written'), seq.indexOf('narration_written') + 3)).toEqual(['narration_written', 'side_written', 'extraction_parsed'])
      expect(side(s)).toMatchObject({ source: 'ai', lines: got })
      expect(side(s)).not.toHaveProperty('reason')
      expect(stages).toEqual(['intent', 'resolve', 'narration', 'extraction', 'bookkeeping'])
      expect(r.warnings).toEqual([])
      expect(r.prompts.side!.user).toContain(REPLIES.narration)
      expect(r.prompts.side!.system).toContain('聊天室')
    }
  })

  it('材料：判定摘要、這一輪的正文；引擎排的照位置插進去、全部都在；一批最多幾則照 build', async () => {
    const { s } = game([LINES, line('多的')].join('\n'))
    const r = await start(s)
    const round = board(s).tale!.rounds[0]!
    const lines = side(s)!.lines
    expect(said(lines)).toEqual(['然後呢', '噓', '老樣子'])
    expect(own(lines).filter((l) => l.kind === 'gift')).toEqual(round.tips.map((x) => ({ who: x.who, text: '丟了硬幣', kind: 'gift', amount: `${x.coins} 枚`, value: x.coins })))
    expect(lines[1]!.kind).toBe('gift')
    expect(lines.find((l) => l.who === '老鐵匠' && !l.kind)).toEqual({ who: '老鐵匠', text: '老樣子', regular: true })
    expect(side(s)!.pace).toBeCloseTo(Math.min(1, round.hearers[1] / 20))
    // 下一輪的正文看得到上一段最後說的；「最近正文」與萃取不變
    const r2 = await runTurn(s, '說下去')
    expect(r2.prompts.narration.user).toContain('圍觀的人剛才說')
    expect(r2.prompts.narration.user).toContain(`${lines.at(-1)!.who}：${lines.at(-1)!.text}`)
    expect(r2.prompts.extraction!.user).not.toContain('丟了硬幣')
    expect(r.prompts.narration.user).not.toContain('圍觀的人剛才說')
  })

  it('AI 不能寫送東西、系統訊息、金額；沒寫是誰說的、不是物件的略過；同一個 id 只收一次、不存', async () => {
    const out = [
      { id: '1', who: '甲', text: '一', amount: '¥99', value: 99, hot: true, extra: 1 },
      { id: '1', who: '甲', text: '又一' },
      { who: '乙', text: '送了一座城堡', kind: 'gift' },
      { who: '乙', text: '警告', kind: 'event' },
      { who: ' ', text: '沒有名字' },
      { who: '乙', text: 3 },
      { who: '主人', text: '謝謝', kind: 'host' },
      { who: '丙', text: '二', kind: 'boss' },
    ]
    const { s } = game(out.map((x) => JSON.stringify(x)).join('\n'), [stage({ build: () => ({ task: 't', context: 'c', max: 5, pace: 9, fixed: [{ after: 1, item: { who: '', text: '開始了', kind: 'event', junk: 1 } }, { after: 0, item: { text: '沒寫是誰' } }, { after: 0, item: null }] }) })])
    await runTurn(s, '', GO)
    expect(side(s)).toEqual({
      lines: [{ who: '', text: '沒寫是誰' }, { who: '甲', text: '一', hot: true }, { who: '', text: '開始了', kind: 'event' }, { who: '主人', text: '謝謝', kind: 'host' }, { who: '丙', text: '二' }],
      pace: 1,
      source: 'ai',
    })
  })

  it('離開場景的那一輪也寫；這一輪沒有說新的一段時沒有側欄；其他場景、一般正文、安靜的一輪都沒有', async () => {
    const { s, asked } = game()
    await start(s)
    for (let i = 1; i < TALE_ROUNDS; i++) await runTurn(s, '說下去')
    expect(s.state.scene).toBeUndefined()
    expect(types(s)).toEqual(expect.arrayContaining(['scene_ended', 'side_written']))
    expect(own(side(s)!.lines).length).toBeGreaterThan(0)
    expect(asked('crowd')).toHaveLength(TALE_ROUNDS)
    await runTurn(s, '回家')
    await runQuiet(s, { label: '貼一張', command: { type: 'test_board_post', params: { text: '找貓' } } })
    await start(s)
    await runStaged(s, '', [{ label: '收攤', command: { type: 'end_scene', params: {} } }])
    // 這一輪收攤，沒有新的一段：build 回 null
    expect(types(s)).toContain('scene_ended')
    for (const n of [-1, -3, -4]) expect(s.state.narrative.at(n)).not.toHaveProperty('side')
    expect(asked('crowd')).toHaveLength(TALE_ROUNDS + 1)
    expect(s.state.events.filter((e) => e.type === 'side_written')).toHaveLength(TALE_ROUNDS + 1)
    eachBranchReplays(s)
  })
})

describe('側欄：沒寫出來', () => {
  const REFUSAL = new AiRefusal({ stop_reason: 'refusal', category: 'x', explanation: 'I can’t help with that.' })
  const cases: [string, () => string, string][] = [
    ['連不上', thrown(Object.assign(new Error('Connection error.'), { name: 'APIConnectionError' })), '連不上 AI 服務'],
    ['逾時', thrown(Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' })), '連線逾時'],
    ['服務回傳的拒答', thrown(REFUSAL), REFUSAL.message],
    ['模型只說了一段話', () => 'I’d rather not write this one.\n換個方向我可以幫忙。', 'I’d rather not write this one.\n換個方向我可以幫忙。'],
    ['空的回應', () => '', 'AI 沒有照格式回答'],
  ]
  it.each(cases)('%s：只有引擎排的，原因照原文，這一輪照樣完成、沒有警告、不補通用的句子；讀檔之後還在', async (_n, how, reason) => {
    const { s } = game()
    crowdFails(s, how)
    const got: SideLine[] = []
    const r = await start(s, { onSide: (l: SideLine) => got.push(l) })
    const round = board(s).tale!.rounds[0]!
    expect(side(s)).toEqual({ lines: got, pace: expect.any(Number), source: 'none', reason })
    expect(got).toHaveLength(round.tips.length + (round.heckled ? 1 : 0))
    expect(said(got)).toEqual([])
    expect(r.warnings).toEqual([])
    expect(r.errors).toEqual([{ where: '側欄（說書）', detail: expect.any(String) }])
    // 萃取照記
    expect(s.state.facts).toContain('故事說到一半')
    expect(side(saveAndLoad(s))).toEqual(side(s))
  })

  it(`原因最多存 ${SIDE_REASON_MAX} 字；除錯紀錄是全文`, async () => {
    const { s } = game('不'.repeat(SIDE_REASON_MAX * 2))
    const r = await start(s)
    expect([...side(s)!.reason!]).toHaveLength(SIDE_REASON_MAX)
    expect(r.errors![0]!.detail.length).toBeGreaterThan(SIDE_REASON_MAX * 2)
  })

  it('寫到一半斷掉：寫完整的留著，還是 AI 寫的，附上原因', async () => {
    const { s } = game()
    const calls = manual(s)
    const turn = start(s)
    await tick()
    calls[0]!.say(REPLIES.narration)
    calls[0]!.end()
    await tick()
    calls[2]!.say(`${line('然後呢')}\n{"who":"賣`)
    calls[2]!.fail(REFUSAL)
    calls[1]!.say(REPLIES.extraction)
    calls[1]!.end()
    await turn
    expect(side(s)).toMatchObject({ source: 'ai', reason: REFUSAL.message })
    expect(said(side(s)!.lines)).toEqual(['然後呢'])
    expect(own(side(s)!.lines).length).toBeGreaterThan(0)
  })

  it('萃取失敗、側欄寫好：側欄照樣在；兩個都失敗也完成這一輪', async () => {
    for (const crowd of [LINES, '不行']) {
      const { s } = game(crowd)
      s.ai = new AiRouter(defaultAiConfig(), [createFakeProvider({ ...REPLIES, crowd, extraction: thrown(REFUSAL) }, 'anthropic')])
      const r = await start(s)
      expect(r.warnings).toEqual([`萃取失敗：${REFUSAL.message}`])
      expect(types(s).filter((t) => ['side_written', 'extraction_parsed', 'record_written'].includes(t))).toEqual(['side_written', 'record_written'])
      expect(side(s)!.source).toBe(crowd === LINES ? 'ai' : 'none')
    }
  })

  it('按停止：引擎排的都在，這一輪照樣完成', async () => {
    const { s } = game()
    const calls = manual(s)
    const stop = new AbortController()
    const turn = start(s, { signal: stop.signal })
    await tick()
    calls[0]!.say(REPLIES.narration)
    calls[0]!.end()
    await tick()
    stop.abort()
    const r = await turn
    expect(side(s)).toMatchObject({ source: 'none', reason: '已停止' })
    expect(own(side(s)!.lines).length).toBeGreaterThan(0)
    expect(r.warnings).toEqual(['萃取失敗：已停止'])
  })

  it('模組寫錯：讀壞的一行只丟那一行；build 丟錯時沒有側欄的字；都不影響這一輪；介面的回呼丟錯也是', async () => {
    const bad = stage({
      parse(_c, raw) {
        if ((raw as { text: string }).text === '壞') throw new Error('寫錯了')
        return raw
      },
    })
    const { s } = game([line('一'), line('壞'), line('二')].join('\n'), [bad])
    const r = await runTurn(s, '', { ...GO, onSide: thrown(new Error('畫面壞了')) })
    expect(said(side(s)!.lines)).toEqual(['一', '二'])
    expect(r.errors!.map((e) => e.detail).sort()).toEqual(['寫錯了', '畫面壞了', '畫面壞了'].sort())
    const broken = game(LINES, [stage({ build: thrown(new Error('build error')) })])
    const r2 = await runTurn(broken.s, '', GO)
    expect(side(broken.s)).toEqual({ lines: [], pace: 0.5, source: 'none', reason: '發生了預期之外的錯誤' })
    expect(r2.errors).toEqual([{ where: '側欄（台上）', detail: 'build error' }])
    expect(broken.asked('crowd')).toEqual([])
  })

  it('玩家關掉 AI：不呼叫，用準備好的句子，引擎排的照樣在；沒有準備的只有引擎排的', async () => {
    const { s, asked } = game()
    s.options.side = false
    const r = await start(s)
    expect(asked('crowd')).toEqual([])
    expect(r.prompts).not.toHaveProperty('side')
    expect(side(s)!.source).toBe('fallback')
    expect(side(s)).not.toHaveProperty('reason')
    expect(said(side(s)!.lines)).toEqual(['好！', '再來一段'])
    expect(own(side(s)!.lines).length).toBeGreaterThan(0)
    // 不是「沒寫出來」：不用再試
    await expect(rerunSide(s)).rejects.toThrow('已經寫好了')
    const none = game(LINES, [stage({ build: () => ({ task: 't', context: 'c', max: 1, fixed: [{ after: 5, item: { who: '', text: '開始了', kind: 'event' } }] }) })]).s
    none.options.side = false
    await runTurn(none, '', GO)
    expect(side(none)).toEqual({ lines: [{ who: '', text: '開始了', kind: 'event' }], pace: 0.5, source: 'fallback' })
  })
})

describe('側欄屬於那一版正文', () => {
  it('重生成換新的、引擎排的不變；切換版本換回來；重新判定重跑；倒回消失；存讀檔、重播一致', async () => {
    let n = 0
    const { s, asked } = game(() => line(`第 ${++n} 次`))
    await start(s)
    const first = structuredClone(side(s)!)
    await regenerateTurn(s)
    expect(said(side(s)!.lines)).toEqual(['第 2 次'])
    expect(own(side(s)!.lines)).toEqual(own(first.lines))
    const [v1, v2] = turnVersions(s)
    switchVersion(s, v1!.versionId)
    expect(side(s)).toEqual(first)
    switchVersion(s, v2!.versionId)
    expect(said(side(s)!.lines)).toEqual(['第 2 次'])
    expect(asked('crowd')).toHaveLength(2)
    await rejudgeTurn(s)
    expect(said(side(s)!.lines)).toEqual(['第 3 次'])
    const loaded = saveAndLoad(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
    eachBranchReplays(loaded)
    expect(canRewind(s)).toBeNull()
    rewindTurn(s)
    expect(s.state.narrative).toEqual([])
    expect(sceneView(s)).toBeNull()
    expect(asked('crowd')).toHaveLength(3)
    eachBranchReplays(s)
  })

  it('再記一次不重寫：多叫的只有萃取，側欄一字不差；玩家這之後改的照樣在', async () => {
    const { s, asked, fake } = game()
    await start(s)
    const before = structuredClone(last(s))
    const [event] = s.state.events.filter((e) => e.type === 'side_written')
    expect(runInstant(s, { type: 'test_tale_treat' })).toEqual({ ok: true })
    const n = fake.calls.length
    const stages: string[] = []
    const r = await reextractTurn(s, { onStage: (x) => stages.push(x) })
    expect(fake.calls.slice(n).map((c) => c.task)).toEqual(['extraction'])
    expect(stages).toEqual(['extraction', 'bookkeeping'])
    expect(last(s)).toEqual(before)
    expect(s.state.events.filter((e) => e.type === 'side_written')).toEqual([event])
    expect(s.timeline.branches.at(-1)).toMatchObject({ reason: 'reextract', forkedAtSeq: event!.seq, versionId: before.versionId })
    expect(board(s).tale!.treats).toEqual([1])
    expect(r.warnings).toEqual([])
    expect(asked('crowd')).toHaveLength(1)
    // 重生成過的那一版也各自對得上
    await regenerateTurn(s)
    await reextractTurn(s)
    expect(asked('crowd')).toHaveLength(2)
    switchVersion(s, before.versionId)
    expect(last(s)).toEqual(before)
    eachBranchReplays(s)
  })
})

describe('再試一次（rerunSide）', () => {
  /** 第一次沒寫出來，之後照 later */
  async function failed(later: string | (() => string) = LINES) {
    let n = 0
    const g = game(() => (n++ === 0 ? '這段我不寫。' : typeof later === 'string' ? later : later()))
    await start(g.s)
    expect(side(g.s)!.source).toBe('none')
    return g
  }

  it('用同一批素材再要一次；寫出來才存，記在每個分支；引擎排的不變；輪次、時間、紀要不動', async () => {
    const { s, asked } = await failed()
    const own1 = side(s)!.lines
    // 正文之後又發生的事（萃取記的、玩家按的）不影響素材
    runInstant(s, { type: 'test_tale_treat' })
    const { events: _e, nextSeq: _n, narrative: _w, ...before } = structuredClone(s.state)
    const got: SideLine[] = []
    const r = await rerunSide(s, { onSide: (l) => got.push(l) })
    expect(asked('crowd')[1]!.user).toBe(asked('crowd')[0]!.user)
    expect(asked('crowd')[1]!.system).toBe(asked('crowd')[0]!.system)
    expect(r).toEqual(side(s))
    expect(r).toMatchObject({ source: 'ai', lines: got })
    expect(r).not.toHaveProperty('reason')
    expect(own(got)).toEqual(own1)
    expect(said(got)).toHaveLength(3)
    const { events: _e2, nextSeq: _n2, narrative: _w2, ...after } = structuredClone(s.state)
    expect(after).toEqual(before)
    expect(s.state.events.at(-1)).toMatchObject({ type: 'side_written', manual: true, turn: 1 })
    await expect(rerunSide(s)).rejects.toThrow('已經寫好了')
    expect(side(saveAndLoad(s))).toEqual(r)
    eachBranchReplays(s)
    // 再記一次、切換版本之後還是寫好的那一份
    const [v] = turnVersions(s)
    await reextractTurn(s)
    expect(side(s)).toEqual(r)
    await regenerateTurn(s)
    expect(side(s)).toMatchObject({ source: 'ai' })
    switchVersion(s, v!.versionId)
    expect(side(s)).toEqual(r)
    expect(asked('crowd')).toHaveLength(3)
    eachBranchReplays(s)
  })

  it('又沒寫出來：維持原樣，畫面什麼都不跳，回傳這一次的原因', async () => {
    const { s } = await failed(() => '還是不寫。')
    const before = structuredClone(side(s))
    const n = s.state.events.length
    const onSide = vi.fn()
    expect(await rerunSide(s, { onSide })).toEqual({ ...before, reason: '還是不寫。' })
    expect(side(s)).toEqual(before)
    expect(s.state.events).toHaveLength(n)
    expect(onSide).not.toHaveBeenCalled()
  })

  it('另一版不會被錯放：寫的時候切到別版、倒回，都只補在原本那一版', async () => {
    const { s } = await failed()
    const v1 = last(s).versionId
    const calls = manual(s)
    const again = rerunSide(s)
    await tick()
    calls[0]!.say(LINES)
    // 還沒寫完就切走（介面會擋；引擎也不會放錯）
    rewindTurn(s)
    calls[0]!.end()
    expect(await again).toMatchObject({ source: 'ai' })
    expect(s.state.narrative).toEqual([])
    switchVersion(s, v1)
    expect(side(s)!.source).toBe('ai')
    eachBranchReplays(s)
  })

  it('同時按兩次只送一次；下一輪開始時還沒寫完就停下，寫完整的留著', async () => {
    const { s } = await failed()
    const calls = manual(s)
    const got: SideLine[] = []
    const [a, b] = [rerunSide(s), rerunSide(s, { onSide: (l) => got.push(l) })]
    await tick()
    expect(calls).toHaveLength(1)
    calls[0]!.say(`${line('然後呢')}\n{"who"`)
    const turn = runTurn(s, '說下去')
    expect(await a).toMatchObject({ source: 'ai', reason: '已停止' })
    expect(await b).toMatchObject({ source: 'ai', lines: got })
    await tick()
    expect(calls.map((c) => c.task)).toEqual(['crowd', 'intent'])
    expect(said(s.state.narrative[0]!.side!.lines)).toEqual(['然後呢'])
    await expect(rerunSide(s)).rejects.toThrow('還在進行')
    calls[1]!.fail(new Error('停'))
    await expect(turn).rejects.toThrow('停')
    // 那一輪不成立，補好的側欄還在
    expect(said(side(s)!.lines)).toEqual(['然後呢'])
  })

  it('一則都沒寫就停下：什麼都不存；沒有側欄的一輪、還沒玩過時丟錯；之後關掉 AI 時用準備好的句子', async () => {
    const { s } = await failed()
    const calls = manual(s)
    const stop = new AbortController()
    const again = rerunSide(s, { signal: stop.signal })
    await tick()
    expect(calls).toHaveLength(1)
    stop.abort()
    expect(await again).toMatchObject({ source: 'none', reason: '已停止', lines: side(s)!.lines })
    expect(s.state.events.filter((e) => e.type === 'side_written')).toHaveLength(1)
    s.options.side = false
    expect(await rerunSide(s)).toMatchObject({ source: 'fallback' })
    expect(said(side(s)!.lines)).toEqual(['好！', '再來一段'])
    const { s: plain } = game()
    await expect(rerunSide(plain)).rejects.toThrow('沒有側欄')
    await runTurn(plain, '走走')
    await expect(rerunSide(plain)).rejects.toThrow('沒有側欄')
  })
})

describe('什麼時候跳出來（releaseOffsets）', () => {
  const many = (n: number, more: Partial<SideLine> = {}): SideLine[] => Array.from({ length: n }, (_, i) => ({ who: `甲${i}`, text: '哈', ...more }))
  const steps = (o: number[]) => o.slice(1).map((t, i) => t - o[i]!)

  it('同一個種子一樣、不同種子不同；從 0 開始、一直往後；0 則、1 則', () => {
    expect(releaseOffsets([], 0.5, 'a')).toEqual([])
    expect(releaseOffsets(many(1), 0.5, 'a')).toEqual([0])
    const a = releaseOffsets(many(12), 0.5, 't1v1')
    expect(releaseOffsets(many(12), 0.5, 't1v1')).toEqual(a)
    expect(releaseOffsets(many(12), 0.5, 't1v2')).not.toEqual(a)
    expect(a[0]).toBe(0)
    expect(steps(a).every((d) => d > 0)).toBe(true)
    expect(a.every(Number.isInteger)).toBe(true)
  })

  it('越熱鬧越快：間隔在基本值的一半到一倍半之間；送東西、系統訊息、熱鬧的前後各乘 0.4', () => {
    for (const [pace, base] of [[0, 2400], [0.5, 1450], [1, 500], [-3, 2400], [9, 500], [Number.NaN, 1450]] as const) {
      const d = steps(releaseOffsets(many(8), pace, 's'))
      expect(Math.min(...d)).toBeGreaterThanOrEqual(base * 0.5 - 1)
      expect(Math.max(...d)).toBeLessThanOrEqual(base * 1.5 + 1)
    }
    const plain = steps(releaseOffsets(many(5), 0.5, 's'))
    for (const x of [{ kind: 'gift' }, { kind: 'event' }, { hot: true }] as Partial<SideLine>[]) {
      const lines = many(5)
      lines[2] = { ...lines[2]!, ...x }
      const d = steps(releaseOffsets(lines, 0.5, 's'))
      for (const i of [1, 2]) expect(d[i]! / plain[i]!).toBeCloseTo(0.4, 1)
      for (const i of [0, 3]) expect(Math.abs(d[i]! - plain[i]!)).toBeLessThanOrEqual(1)
    }
    const host = many(5)
    host[2] = { ...host[2]!, kind: 'host' }
    expect(releaseOffsets(host, 0.5, 's')).toEqual(releaseOffsets(many(5), 0.5, 's'))
  })

  it('再多則也不超過上限，照比例壓縮、還是一直往後', () => {
    const o = releaseOffsets(many(200), 0, 's')
    expect(o.at(-1)).toBe(SIDE_SPAN_MAX)
    expect(steps(o).every((d) => d > 0)).toBe(true)
  })
})

describe('場景自己的畫面（sceneView）', () => {
  it('進行中：數字、分隔線、按鈕；只讀；灰掉的理由和送出時相同；離開的那一輪是結算，下一輪就沒有', async () => {
    const { s } = game()
    expect(sceneView(s)).toBeNull()
    const go = appView(s, `${BOARD_FIXTURE_ID}.wall`)!.bar!.find((b) => b.label === '說書')!
    expect(go).toMatchObject({ run: 'turn', command: 'test_tale_start' })
    await runStaged(s, '', [{ label: go.label, command: { type: go.command!, params: {} } }])
    const before = structuredClone(s.state)
    const v = sceneView(s)!
    const round = board(s).tale!.rounds[0]!
    const coins = round.tips.reduce((n, x) => n + x.coins, 0)
    expect(v).toMatchObject({
      mode: 'test_tale',
      turn: 1,
      title: '布告欄前',
      stats: [{ label: '聽眾', from: 2, value: round.hearers[1] }, { label: '收到', from: 0, value: coins, by: 'lines' }],
      segments: [{ turn: 1, text: '第 1 段' }],
      progress: { done: 1, total: TALE_ROUNDS },
      placeholder: '接下來說什麼？',
    })
    expect(v).not.toHaveProperty('over')
    // 合計等於側欄裡跳出來的數字加起來
    expect(side(s)!.lines.reduce((n, l) => n + (l.value ?? 0), 0)).toBe(coins)
    v.stats[0]!.label = '改掉'
    expect(sceneView(s)!.stats[0]!.label).toBe('聽眾')
    expect(s.state).toEqual(before)
    // 按鈕：現在按得下去的沒有理由；硬幣花光之後的理由和真的送出時相同
    expect(v.tools![0]).not.toHaveProperty('disabled')
    ;(s.state.modules['test.panel'] as PanelFixtureState).coins = 0
    expect(runInstant(s, { type: 'test_tale_treat' })).toMatchObject({ ok: false })
    ;(s.state.modules['test.panel'] as PanelFixtureState).coins = 5
    for (let i = 1; i < TALE_ROUNDS; i++) await runTurn(s, '說下去')
    const end = sceneView(s)!
    expect(end).toMatchObject({ mode: 'test_tale', turn: 1, over: true, title: '說完了' })
    expect(end.rows).toHaveLength(TALE_ROUNDS)
    expect(end).not.toHaveProperty('buttons')
    expect(sceneView(saveAndLoad(s))).toEqual(end)
    await runTurn(s, '回家')
    expect(sceneView(s)).toBeNull()
  })

  it('場景裡的 App 動作：立刻接在側欄後面；下一段的側欄排在最前面；重生成不會變成兩份', async () => {
    const { s } = game()
    await start(s)
    expect(sceneView(s)).not.toHaveProperty('lines')
    const [treat] = sceneView(s)!.tools!
    expect(treat).toMatchObject({ run: 'app' })
    expect(runInstant(s, { type: treat!.command!, params: treat!.params ?? {} })).toEqual({ ok: true })
    const mine = { who: s.state.protagonist.name, text: '請大家喝了一杯', kind: 'me', hot: true }
    expect(sceneView(s)!.lines).toEqual([mine])
    await regenerateTurn(s)
    expect(side(s)!.lines.filter((l) => l.kind === 'me')).toEqual([])
    expect(sceneView(s)!.lines).toEqual([mine])
    await runTurn(s, '說下去')
    expect(side(s)!.lines[0]).toEqual(mine)
    expect(side(s)!.lines.filter((l) => l.kind === 'me')).toHaveLength(1)
    expect(sceneView(s)).not.toHaveProperty('lines')
    eachBranchReplays(s)
  })

  const screen = (view: SceneModeDef['view']) => stage({}, view ? { view } : {})
  const plain: SceneScreen = { title: '台上', stats: [] }

  it('不能擲骰、不能寫事件；按鈕寫錯是寫錯程式；指令被驗證擋下時按鈕灰掉、理由相同', async () => {
    const open = async (view: SceneModeDef['view'], more: GameModule[] = []) => {
      const { s } = game(LINES, [screen(view), ...more])
      await runTurn(s, '', GO)
      return s
    }
    for (const view of [(ctx) => ({ ...plain, title: String(ctx.rng.next()) }), (ctx) => (ctx.scene.exit(), plain)] as SceneModeDef['view'][]) {
      const s = await open(view)
      const before = structuredClone(s.state)
      expect(() => sceneView(s)).toThrow()
      expect(s.state).toEqual(before)
    }
    const wrong = await open(() => ({ ...plain, buttons: [{ label: '讚', run: 'turn', command: 'test_board_like' }] }))
    expect(() => sceneView(wrong)).toThrow('run 要寫 app')
    const s = await open(() => ({ ...plain, buttons: [{ label: '上台', run: 'turn', command: 'x_go' }, { label: '讚', run: 'app', command: 'test_board_like', params: { id: '沒有' } }, { label: '問', run: 'say', text: '問一句' }], tools: [{ label: '去別的地方', run: 'go', to: { app: '沒有的' } }] }))
    const v = sceneView(s)!
    expect(v.buttons!.map((b) => b.disabled)).toEqual([undefined, '沒有這張字條', undefined])
    expect(v.tools![0]!.disabled).toBe('現在打不開')
    expect(runInstant(s, { type: 'test_board_like', params: { id: '沒有' } })).toEqual({ ok: false, reason: '沒有這張字條' })
    expect(sceneView(await open(() => null))).toBeNull()
    expect(sceneView(await open(undefined))).toBeNull()
  })
})

describe('登記', () => {
  it('side 要是載入了的、沒有 save 的那一種字', () => {
    const load = (m: GameModule) => testSession(REPLIES, [...FIXTURES, m])
    expect(() => load(stage({}, { side: 'x.none' }))).toThrow('沒有載入')
    expect(() => load(stage({}, { side: `${BOARD_FIXTURE_ID}.page` }))).toThrow('不能有 save')
    expect(() => load(stage({}))).not.toThrow()
  })

  it('說書的指令不列給 AI；沒有開始說書時，提示詞和沒有這個場景時一樣', async () => {
    const without: GameModule = { ...boardFixture, scenes: [], subscribe: [] }
    const run = async (m: GameModule) => {
      const { session, fake } = testSession({ ...REPLIES, crowd: LINES }, [panelFixture, mailboxFixture, m])
      await runTurn(session, '看看四周')
      await runTurn(session, '走走')
      return { prompts: fake.calls.map((c) => [c.task, c.system, c.user]), events: allEvents(session).map((e) => [e.type, e.payload]) }
    }
    expect(await run(boardFixture)).toEqual(await run(without))
  })
})

describe('不能撤銷的理由（EventDef.canUndo 可以回傳一句話）', () => {
  /** 掛牌子：能不能撤銷由 can 決定；掛第二塊時，撤銷它會想連第一塊一起撤 */
  const signs = (can: (name: string) => boolean | UndoRefusal): GameModule => ({
    id: 'x.signs',
    name: '牌子（測試）',
    tier: 'common',
    initState: () => ({ up: [] as string[] }),
    events: {
      sign_up: {
        reduce: (st, e) => void (st.modules['x.signs'] as { up: string[] }).up.push(String(e.payload.name)),
        summary: (e) => `掛上「${String(e.payload.name)}」`,
        undo: (ctx, e) => void ctx.emit('sign_down', { name: e.payload.name }),
        canUndo: (_ctx, e) => can(String(e.payload.name)),
        undoWith: (ctx, e) => ctx.state.events.filter((x) => x.type === 'sign_up' && x.id !== e.id).map((x) => x.id),
      },
      sign_down: (st, e) => {
        const m = st.modules['x.signs'] as { up: string[] }
        m.up = m.up.filter((x) => x !== e.payload.name)
      },
    },
    commands: [{ type: 'hang', tier: 2, label: '掛牌子', description: '掛牌子', sources: ['extraction', 'intent'], params: { name: '名稱' }, resolve: (ctx, c) => void ctx.emit('sign_up', { name: c.params.name }) }],
  })
  const hang = async (can: (name: string) => boolean | UndoRefusal, ...names: string[]) => {
    const { session: s } = testSession({ ...REPLIES, extraction: JSON.stringify({ narrativeLine: '掛牌子', facts: [], commands: names.map((name) => ({ type: 'hang', params: { name } })) }) }, [signs(can)])
    await runTurn(s, '掛牌子')
    const at = (name: string) => turnChanges(s).find((l) => l.text === `掛上「${name}」`)!
    return { s, at, up: () => (s.state.modules['x.signs'] as { up: string[] }).up }
  }

  it('寫了理由：那一行帶著，按了也是同一句；沒寫理由的寫「現在退不乾淨」（ADR 0070）', async () => {
    const no = await hang(() => '釘死了', '甲')
    expect(no.at('甲')).toMatchObject({ undoable: false, undoWhy: '釘死了' })
    expect(no.at('甲')).not.toHaveProperty('rewindOnly')
    expect(undoChange(no.s, no.at('甲').eventId)).toMatchObject({ ok: false, reason: expect.stringContaining('釘死了') })
    expect(no.up()).toEqual(['甲'])
    for (const quiet of [false, '', '  ']) {
      const { s, at } = await hang(() => quiet, '甲')
      expect(at('甲')).toMatchObject({ undoable: false, undoWhy: '現在退不乾淨，要退就「回到這一輪之前」', rewindOnly: true })
      expect(undoChange(s, at('甲').eventId).reason).toContain('現在退不乾淨')
    }
    // 要整輪退回的：模組只寫原因，那句話與欄位由 kernel 補（介面看欄位，不比字）
    const stuck = await hang(() => ({ why: '掛了別的東西', rewind: true }), '甲')
    expect(stuck.at('甲')).toMatchObject({ undoable: false, undoWhy: '掛了別的東西，要退就「回到這一輪之前」', rewindOnly: true })
  })

  it('可以撤銷的、撤銷過的、之前輪次的不帶理由；一起撤的那些也認得這句話，撤不了的留著', async () => {
    const { s, at, up } = await hang((name) => (name === '甲' ? '釘死了' : true), '甲', '乙')
    expect(at('乙')).toMatchObject({ undoable: true })
    expect(at('乙')).not.toHaveProperty('undoWhy')
    expect(undoChange(s, at('乙').eventId).ok).toBe(true)
    expect(up()).toEqual(['甲'])
    expect(at('乙')).toMatchObject({ undoable: false, undone: true })
    expect(at('乙')).not.toHaveProperty('undoWhy')
    const before = s.state.turn
    await runTurn(s, '走走')
    expect(turnChanges(s, before).some((l) => 'undoWhy' in l)).toBe(false)
    eachBranchReplays(s)
  })
})

describe('拒絕附資料（ValidationResult.data）', () => {
  const due = { code: 'already_paid', amount: 30, list: [1] }
  /** 付錢：fee 已經付過（資料想蓋掉引擎的欄位），toll 只給一句話；rule 是驗證規則擋的 */
  const gate: GameModule = {
    id: 'x.gate',
    name: '收費站（測試）',
    tier: 'common',
    commands: ['fee', 'toll', 'rule'].map((type) => ({
      type,
      tier: 1 as const,
      label: '付錢',
      description: '付錢',
      params: {},
      validate: () => {
        if (type === 'rule') return { ok: true as const }
        return { ok: false as const, severity: 'reject' as const, reason: '付過了', ...(type === 'fee' ? { data: { ...due, text: '假的', type: 'x', source: 'x', commandId: 'x' } } : {}) }
      },
      resolve: () => {},
    })),
    validators: [{ id: 'x.gate', appliesTo: ['rule'], check: () => ({ ok: false, severity: 'reject', reason: '規則', data: { code: 'by_rule' } }) }],
  }
  const logged = (s: Session) => s.state.events.filter((e) => e.type === 'command_rejected')

  it('併進 command_rejected，蓋不掉引擎的欄位；沒附的和以前一字不差；給人看的字不變', async () => {
    const { session: s } = testSession({ ...REPLIES, extraction: JSON.stringify({ narrativeLine: '路過收費站', facts: [], commands: ['fee', 'toll', 'rule'].map((type) => ({ type, params: {} })) }) }, [gate])
    const r = await runTurn(s, '走過去')
    const [fee, toll, rule] = logged(s)
    expect(fee!.payload).toEqual({ ...due, commandId: fee!.causedBy, type: 'fee', source: 'extraction', text: '付錢：付過了' })
    expect(toll!.payload).toEqual({ commandId: toll!.causedBy, type: 'toll', source: 'extraction', text: '付錢：付過了' })
    expect(rule!.payload).toMatchObject({ code: 'by_rule', text: '付錢：規則' })
    expect(r.changes.filter((l) => l.kind === 'rejected').map((l) => l.text)).toEqual(['沒有記錄：付錢：付過了', '沒有記錄：付錢：付過了', '沒有記錄：付錢：規則'])
    // 事件裡的是複本：模組之後改自己的那一份，事件不變
    due.list.push(2)
    expect(fee!.payload.list).toEqual([1])
    eachBranchReplays(s)
    expect(logged(saveAndLoad(s)).map((e) => e.payload)).toEqual(logged(s).map((e) => e.payload))
  })

  it('介面送的不記事件，只回理由', async () => {
    const { session: s } = testSession(REPLIES, [gate])
    const r = await runTurn(s, '', { commands: [{ type: 'fee' }] })
    expect(r.rejected).toEqual(['付錢：付過了'])
    expect(logged(s)).toEqual([])
  })
})
