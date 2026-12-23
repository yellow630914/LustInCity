// 場景模式（01 章 §1.1、§7；17 章 §5；ADR 0014）：模組登記場景模式（之後的親密場景、直播……），
// 有自己的 prompt 片段、篇幅與每一輪的流程；判定摘要帶目前的模式；進入與結束依來源把關（主角的重大決定由玩家開口，ADR 0008）。
// 用 src/testing/fixtures.ts 的 sceneFixture：約會（要玩家開口）與偶遇（引擎也可以開始）。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import type { Command } from '../src/core/types'
import { NARRATIVE_MODE } from '../src/core/types'
import { Kernel, KernelError, NARRATIVE_LABEL } from '../src/kernel/kernel'
import type { GameModule } from '../src/kernel/types'
import { CORE_MODULES } from '../src/modules/core'
import { availableActions, runAction } from '../src/pipeline/actions'
import { presentNpcIds, renderBrief } from '../src/pipeline/context'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, sceneLabel, sceneOf, type Session } from '../src/pipeline/session'
import { regenerateTurn, rejudgeTurn, runTurn } from '../src/pipeline/turn'
import {
  DATE_ROUND_MINUTES,
  DATE_ROUNDS,
  energyFixture,
  ENERGY_FIXTURE_ID,
  SCENE_FIXTURE_ID,
  sceneFixture,
  type EnergyFixtureState,
  type SceneFixtureState,
} from '../src/testing/fixtures'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const NONE = '{"commands":[]}'
const BODY = '兩個人沿著河邊走，風有點涼。'.repeat(5)
let n = 0
const cmd = (type: string, params: Record<string, unknown> = {}, source: Command['source'] = 'ui'): Command => ({ id: `${source}.${type}.${++n}`, type, params, source, tier: 1 })
const ofType = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const round = (s: Session) => (s.state.modules[SCENE_FIXTURE_ID] as SceneFixtureState).round
const npcOf = (s: Session) => Object.values(s.state.npcs)[0]!
const narrationUser = (fake: { calls: { task: string; user: string }[] }) => fake.calls.filter((c) => c.task === 'narration').at(-1)!.user
const narrationSystem = (fake: { calls: { task: string; system: string }[] }) => fake.calls.filter((c) => c.task === 'narration').at(-1)!.system

/** 進到約會裡（介面送 start_date） */
async function dating(replies: Parameters<typeof testSession>[0] = {}) {
  const t = testSession({ intent: NONE, narration: BODY, extraction: '{}', ...replies }, [energyFixture, sceneFixture])
  const r = await runTurn(t.session, '約她出去', { commands: [{ type: 'start_date', params: { with: npcOf(t.session).id } }] })
  return { ...t, r }
}

describe('進入場景模式：玩家開口才進得去', () => {
  it('介面送的 start_date 進入約會：state.scene 記下模式、開始的輪次與時間、參與者；判定摘要帶目前的模式', async () => {
    const { session: s, r } = await dating()
    const npc = npcOf(s)
    expect(s.state.scene).toEqual({ mode: 'test_date', turn: r.turn, since: expect.any(Number), participants: [npc.id] })
    const started = ofType(s, 'scene_started')
    expect(started).toHaveLength(1)
    expect(started[0]!.source).toBe('ui')
    // 先進入模式，再發模組自己的事件
    expect(started[0]!.seq).toBeLessThan(ofType(s, 'date_started')[0]!.seq)
    expect(r.brief.sceneMode).toBe('test_date')
    // 模組自己寫了「和某人開始約會」：進入模式的那一句不再重複寫進判定的事實（P-10）；本輪變化照樣有
    expect(r.brief.facts).toContain(`和${npc.name}開始約會`)
    expect(r.brief.facts).not.toContain('開始：約會')
    expect(r.changes.map((c) => c.text)).toContain('開始：約會')
    // 進入的那一輪不跑模式的回合（回合從下一輪開始）
    expect(round(s)).toBe(0)
    expect(sceneOf(s)).toEqual({ mode: 'test_date', label: '約會', turn: r.turn, since: s.state.scene!.since, participants: [{ id: npc.id, name: npc.name }] })
  })

  it('玩家打字（意圖解析）也能進入；名字由指令的驗證換成 id', async () => {
    const npc = npcOf(testSession({}, [energyFixture, sceneFixture]).session)
    const { session: s } = testSession({ intent: JSON.stringify({ commands: [{ type: 'start_date', params: { with: npc.name } }] }), narration: BODY, extraction: '{}' }, [energyFixture, sceneFixture])
    await runTurn(s, `約${npc.name}去散步`)
    expect(s.state.scene).toMatchObject({ mode: 'test_date', participants: [npc.id] })
    expect(ofType(s, 'scene_started')[0]!.source).toBe('intent')
  })

  it('系統、導演、萃取都不能讓主角進入要玩家開口的模式：被拒絕的一行是給人看的句子', async () => {
    const { session: s } = testSession({ intent: NONE, narration: BODY, extraction: JSON.stringify({ commands: [{ type: 'start_date', params: { with: 'roommate_zhou' } }] }) }, [energyFixture, sceneFixture])
    const id = npcOf(s).id
    for (const source of ['system', 'director'] as const) {
      const out = resolveCommands(s, [cmd('start_date', { with: id }, source)])
      expect(out.rejected).toEqual(['約會：進入約會要等玩家開口'])
    }
    const r = await runTurn(s, '在家發呆')
    expect(r.rejected).toContain('約會：場景的開始與結束要在寫正文之前決定，正文寫的不算')
    expect(s.state.scene).toBeUndefined()
    expect(ofType(s, 'scene_started')).toHaveLength(0)
    expect(ofType(s, 'date_started')).toHaveLength(0)
  })

  it('後續指令（訂閱送的）也不能：即使觸發它的是玩家的指令', async () => {
    const matchmaker: GameModule = {
      id: 'x.matchmaker',
      name: '媒人',
      tier: 'common',
      subscribe: [{ id: 'x.on_signed', events: ['test_contract_signed'], run: (ctx) => ctx.dispatch('start_date', { with: Object.keys(ctx.state.npcs)[0] }) }],
    }
    const { session: s } = testSession({ intent: NONE, narration: BODY, extraction: '{}' }, [energyFixture, sceneFixture, matchmaker])
    const r = await runTurn(s, '', { commands: [{ type: 'test_sign_contract' }] })
    expect((s.state.modules[ENERGY_FIXTURE_ID] as EnergyFixtureState).signed).toBe(true)
    expect(r.rejected).toContain('約會：進入約會要等玩家開口')
    expect(s.state.scene).toBeUndefined()
  })

  it('玩家的指令自己接著做的後續（byPlayer）可以；同一個指令由系統送、在訂閱裡寫都不行', async () => {
    const mod: GameModule = {
      id: 'x.reply',
      name: '回信',
      tier: 'common',
      commands: [{ type: 'x_reply', tier: 1, description: 'x', sources: ['ui', 'intent', 'system'], params: { plain: '' }, resolve: (ctx, c) => ctx.dispatch('start_date', { with: Object.keys(ctx.state.npcs)[0] }, c.params.plain ? undefined : { byPlayer: true }) }],
    }
    const start = (params: object, ...more: GameModule[]) => runTurn(testSession({ intent: NONE, narration: BODY, extraction: '{}' }, [energyFixture, sceneFixture, mod, ...more]).session, '', { commands: [{ type: 'x_reply', params: params as Record<string, unknown> }] })
    const s = testSession({ intent: NONE, narration: BODY, extraction: '{}' }, [energyFixture, sceneFixture, mod]).session
    await runTurn(s, '', { commands: [{ type: 'x_reply', params: {} }] })
    expect(s.state.scene).toMatchObject({ mode: 'test_date' })
    // 事件照舊記在系統帳上
    expect(ofType(s, 'scene_started')[0]!.source).toBe('system')
    expect((await start({ plain: true })).rejected).toContain('約會：進入約會要等玩家開口')
    const t = testSession({}, [energyFixture, sceneFixture, mod]).session
    expect(() => resolveCommands(t, [cmd('x_reply', {}, 'system')])).toThrow(KernelError)
    const pushy: GameModule = { id: 'x.pushy', name: 'x', tier: 'common', subscribe: [{ id: 'x.on', events: ['turn_started'], run: (ctx) => ctx.dispatch('start_date', {}, { byPlayer: true }) }] }
    await expect(start({}, pushy)).rejects.toThrow(KernelError)
  })

  it('ctx.scene.blocked 先問得到理由；判定以外（查詢、狀態欄、算按鈕）不能進入或結束', () => {
    const { session: s } = testSession({}, [energyFixture, sceneFixture])
    const ctx = moduleCtx(s)
    expect(ctx.scene.current).toBeNull()
    expect(ctx.scene.def('test_date')?.label).toBe('約會')
    expect(ctx.scene.blocked('test_date', 'system')).toBe('進入約會要等玩家開口')
    expect(ctx.scene.blocked('test_date', 'ui')).toBeNull()
    expect(ctx.scene.blocked('test_encounter', 'system')).toBeNull()
    expect(ctx.scene.blocked('nope', 'ui')).toBe('遊戲裡沒有這種場景')
    expect(ctx.scene.blocked(undefined, 'ui')).toBe('現在沒有進行中的場景')
    expect(ctx.scene.blocked('test_encounter', 'extraction')).toBe('場景的開始與結束要在寫正文之前決定，正文寫的不算')
    expect(() => ctx.scene.enter('test_encounter')).toThrow(KernelError)
    expect(s.state.scene).toBeUndefined()
  })

  it('模式 id 不能重複，narrative 保留給一般正文', () => {
    const mod = (id: string, mode: string): GameModule => ({ id, name: id, tier: 'common', scenes: [{ id: mode, label: mode }] })
    const base = [...CORE_MODULES, energyFixture, sceneFixture]
    expect(() => new Kernel([...base, mod('x.a', 'test_date')])).toThrow(/test_date/)
    expect(() => new Kernel([...base, mod('x.b', NARRATIVE_MODE)])).toThrow(/保留給一般正文/)
    expect(sceneLabel(testSession({}, [energyFixture, sceneFixture]).session, NARRATIVE_MODE)).toBe(NARRATIVE_LABEL)
  })
})

describe('模式中：指令、按鈕、prompt、篇幅', () => {
  it('模式限制玩家能用的指令：清單外的（休息）被拒絕；回答確認、撤銷、結束場景一律可以；系統的後續指令不受限', async () => {
    const { session: s } = await dating()
    expect(resolveCommands(s, [cmd('rest')]).rejected).toEqual(['休息：約會中不能這樣做'])
    expect(resolveCommands(s, [cmd('rest', {}, 'intent')]).rejected).toEqual(['休息：約會中不能這樣做'])
    expect(resolveCommands(s, [cmd('date_act', { act: '遞了一杯熱茶' }, 'intent')]).facts).toContain('主角遞了一杯熱茶')
    expect(resolveCommands(s, [cmd('wait', { minutes: 5 })]).rejected).toEqual([])
    expect(resolveCommands(s, [cmd('rest', {}, 'system')]).rejected).toEqual([])
    expect(s.state.scene?.mode).toBe('test_date')
  })

  it('只在模式中可用的指令：模式外被拒絕，理由說明現在不在哪裡', () => {
    const { session: s } = testSession({}, [energyFixture, sceneFixture])
    expect(resolveCommands(s, [cmd('date_act', {}, 'intent')]).rejected).toEqual(['約會的行動：現在沒有進行中的場景'])
    expect(resolveCommands(s, [cmd('end_scene', {}, 'intent')]).rejected).toEqual(['結束場景：現在沒有進行中的場景'])
  })

  it('意圖解析與萃取的指令清單跟著模式變：模式中只列模式允許的；模式外不列模式專用的', async () => {
    const { session: s, fake } = await dating()
    const firstIntent = fake.calls.find((c) => c.task === 'intent')!.user + fake.calls.find((c) => c.task === 'intent')!.system
    expect(firstIntent).toContain('- start_date')
    expect(firstIntent).not.toContain('- date_act')
    await runTurn(s, '牽她的手')
    const inMode = fake.calls.filter((c) => c.task === 'intent').at(-1)!
    const text = inMode.system + inMode.user
    expect(text).toContain('- date_act')
    expect(text).toContain('- end_scene')
    expect(text).not.toContain('- rest')
    expect(text).not.toContain('- start_date')
  })

  it('按鈕跟著模式變：模式中只剩模式允許的與「結束約會」；模式外沒有結束按鈕', async () => {
    const { session: s } = testSession({ narration: BODY, extraction: '{}' }, [energyFixture, sceneFixture])
    expect(availableActions(s).map((a) => a.id)).toEqual(['test.rest', 'test.work', 'test.start_date'])
    await runAction(s, 'test.start_date')
    expect(s.state.scene?.mode).toBe('test_date')
    expect(availableActions(s).map((a) => [a.id, a.label])).toEqual([
      ['test.hold_hands', '牽手'],
      ['end_scene', '結束約會'],
    ])
  })

  it('模式的 prompt 片段只在模式中出現；篇幅換成模式的；判定摘要寫模式的名稱', async () => {
    const { session: s, fake, r } = await dating()
    // 進入的那一輪：正文已經在模式裡
    expect(narrationUser(fake)).toContain('約會的第 0 回合')
    expect(narrationSystem(fake) + narrationUser(fake)).toContain('正文約 300–600 字')
    expect(renderBrief(s, r.brief)).toContain('場景：約會')
    expect(renderBrief(s, { ...r.brief, sceneMode: NARRATIVE_MODE })).toContain(`場景：${NARRATIVE_LABEL}`)
    // 參與者算在場
    expect(presentNpcIds(s)).toContain(npcOf(s).id)
    await runAction(s, 'end_scene')
    await runTurn(s, '回家')
    expect(narrationUser(fake)).not.toContain('約會的第')
    expect(narrationSystem(fake) + narrationUser(fake)).not.toContain('正文約 300–600 字')
  })

  it('狀態欄的「場景」：模式、開始的輪次與經過的時間、參與者；一般正文時不顯示', async () => {
    const { session: s } = await dating()
    const group = s.kernel.status(moduleCtx(s)).find((g) => g.id === 'scene')!
    expect(group.items).toEqual([
      { label: '模式', text: '約會', hint: expect.stringContaining(`從第 ${s.state.scene!.turn} 輪開始`) },
      { label: '參與', text: npcOf(s).name },
    ])
    await runAction(s, 'end_scene')
    expect(s.kernel.status(moduleCtx(s)).find((g) => g.id === 'scene')).toBeUndefined()
  })
})

describe('模式的每一輪與結束', () => {
  it(`每一輪由模式推進（${DATE_ROUND_MINUTES} 分鐘、擲一次氣氛）；第 ${DATE_ROUNDS} 回合後引擎結束（時間到了）`, async () => {
    const { session: s } = await dating()
    const t0 = s.state.time
    for (let i = 1; i <= DATE_ROUNDS; i++) {
      const r = await runTurn(s, '繼續聊')
      expect(ofType(s, 'date_round')).toHaveLength(i)
      expect(r.brief.facts.some((f) => f.startsWith(`約會第 ${i} 回合`))).toBe(true)
      if (i < DATE_ROUNDS) expect(r.brief.sceneMode).toBe('test_date')
      else {
        expect(r.brief.facts).toContain('結束：約會（時間到了）')
        expect(r.brief.sceneMode).toBe(NARRATIVE_MODE)
      }
    }
    expect(s.state.time - t0).toBeGreaterThanOrEqual(DATE_ROUNDS * DATE_ROUND_MINUTES)
    expect(s.state.scene).toBeUndefined()
    const ended = ofType(s, 'scene_ended')
    expect(ended).toHaveLength(1)
    expect(ended[0]!.payload).toMatchObject({ label: '約會', reason: '時間到了' })
    expect(ended[0]!.source).toBe('system')
    // 擲骰的結果在 payload：1–6
    for (const e of ofType(s, 'date_round')) expect(Number(e.payload.mood)).toBeGreaterThanOrEqual(1)
  })

  it('玩家隨時可以結束：按鈕（玩家停止）或打字（意圖解析，原因照玩家的話）；這一輪不跑模式的回合', async () => {
    const byButton = (await dating()).session
    const r = await runAction(byButton, 'end_scene')
    expect(byButton.state.scene).toBeUndefined()
    expect(ofType(byButton, 'scene_ended')[0]!.payload).toMatchObject({ reason: '玩家停止' })
    expect(r.brief.facts).toContain('結束：約會（玩家停止）')
    expect(ofType(byButton, 'date_round')).toHaveLength(0)

    const byText = (await dating({ intent: inSequence(NONE, '{"commands":[{"type":"end_scene","params":{"reason":"臨時有事"}}]}') })).session
    await runTurn(byText, '說臨時有事，先走了')
    expect(byText.state.scene).toBeUndefined()
    expect(ofType(byText, 'scene_ended')[0]!.payload).toMatchObject({ reason: '臨時有事' })
  })

  it('萃取寫的「結束」不算：場景照樣進行', async () => {
    const { session: s } = await dating({ extraction: inSequence('{}', JSON.stringify({ commands: [{ type: 'end_scene', params: {} }] })) })
    const r = await runTurn(s, '繼續聊')
    expect(r.rejected).toContain('結束場景：結果要在寫正文之前由遊戲判定，正文寫的結果沒有記錄')
    expect(s.state.scene?.mode).toBe('test_date')
  })

  it('引擎可以開始的模式：碰運氣成功時由訂閱進入偶遇（記在 system 帳上），下一輪結束', async () => {
    const { session: s } = testSession({ intent: NONE, narration: BODY, extraction: '{}' }, [energyFixture, sceneFixture])
    ;(s.state.modules[ENERGY_FIXTURE_ID] as EnergyFixtureState).energy = 100
    const r = await runTurn(s, '', { commands: [{ type: 'try_luck' }] })
    expect(s.state.scene?.mode).toBe('test_encounter')
    expect(ofType(s, 'scene_started')[0]!.source).toBe('system')
    expect(r.brief.sceneMode).toBe('test_encounter')
    expect(r.changes.find((c) => c.text === '開始：偶遇')).toMatchObject({ undoable: false })
    await runTurn(s, '回頭看')
    expect(s.state.scene).toBeUndefined()
    expect(ofType(s, 'scene_ended')[0]!.payload).toMatchObject({ label: '偶遇', reason: '擦身而過' })
  })

  it('換模式：引擎在約會中開始別的模式時，先結束約會（換成…）', async () => {
    const interrupt: GameModule = {
      id: 'x.interrupt',
      name: '插曲',
      tier: 'common',
      commands: [{ type: 'interrupt', tier: 2, description: '插曲', label: '插曲', params: {}, resolve: (ctx) => ctx.scene.enter('test_encounter') }],
    }
    const t = testSession({ intent: NONE, narration: BODY, extraction: '{}' }, [energyFixture, sceneFixture, interrupt])
    await runTurn(t.session, '', { commands: [{ type: 'start_date', params: { with: npcOf(t.session).id } }] })
    const s = t.session
    resolveCommands(s, [cmd('interrupt', {}, 'system')])
    expect(s.state.scene?.mode).toBe('test_encounter')
    expect(ofType(s, 'scene_ended')[0]!.payload).toMatchObject({ label: '約會', reason: '換成偶遇' })
  })
})

describe('重播、存讀檔、重生成、重新判定', () => {
  it('模式只經由事件改變：重播得到一樣的狀態；存讀檔後接著跑回合；每個分支都能重播', async () => {
    const t = testSession({ intent: NONE, narration: inSequence(BODY, `${BODY}另一版。`), extraction: '{}' }, [energyFixture, sceneFixture])
    const base = structuredClone(t.session.state)
    await runTurn(t.session, '約她出去', { commands: [{ type: 'start_date', params: { with: npcOf(t.session).id } }] })
    await runTurn(t.session, '繼續聊')
    expect(coreOf(t.session.kernel.replay(base, t.session.state.events))).toEqual(coreOf(t.session.state))
    const s = saveAndLoad(t.session)
    expect(s.state.scene).toEqual(t.session.state.scene)
    expect(round(s)).toBe(1)
    // 重生成正文：判定不重做，回合數不變
    await regenerateTurn(s)
    expect(round(s)).toBe(1)
    expect(s.state.scene?.mode).toBe('test_date')
    // 重新判定：回合重做一次（不會多算一回合）
    await rejudgeTurn(s)
    expect(round(s)).toBe(1)
    expect(s.state.scene?.mode).toBe('test_date')
    await runTurn(s, '繼續聊')
    expect(round(s)).toBe(2)
    eachBranchReplays(s)
  })

  it('同一個種子、同樣的輸入：氣氛擲出一樣的點數', async () => {
    const play = async () => {
      const { session } = await dating()
      await runTurn(session, '繼續聊')
      await runTurn(session, '繼續聊')
      return ofType(session, 'date_round').map((e) => e.payload.mood)
    }
    expect(await play()).toEqual(await play())
  })
})
