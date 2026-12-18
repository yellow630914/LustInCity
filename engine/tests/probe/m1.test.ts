// M1 里程碑探針（lic-probe）：用假的 AI 跑幾個代表性劇本，把指令、事件、tick、prompt 片段、萃取結果、
// 狀態欄、本輪變化、場景模式、地點動作、訂閱鏈原樣記下來，給人（和 dev/reviews/2026-12-16-M1-probe.md）對照設計書。
//
// 探針不下判斷，只記錄；少數 expect 只擋「探針自己壞掉」。紀錄寫到環境變數 PROBE_OUT（預設是系統暫存目錄的 lic-m1-probe-trace.md，不入版控）。
//   PROBE_OUT=/tmp/x.md npx vitest run tests/probe/m1.test.ts
// 發現與對照寫在 dev/reviews/2026-12-16-M1-probe.md。

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { inSequence, type FakeReply } from '../../src/ai/fake'
import type { GameEvent } from '../../src/core/types'
import type { GameModule } from '../../src/kernel/types'
import { availableActions, runAction } from '../../src/pipeline/actions'
import { answerCommand, turnChanges, undoChange } from '../../src/pipeline/changes'
import { resolveCommands } from '../../src/pipeline/resolve'
import { moduleCtx, type Session } from '../../src/pipeline/session'
import { regenerateTurn, rejudgeTurn, runTurn, switchVersion, turnVersions, type TurnResult } from '../../src/pipeline/turn'
import { energyFixture, scheduleFixture, sceneFixture } from '../../src/testing/fixtures'
import { testSession } from '../helpers'

const OUT = process.env.PROBE_OUT ?? join(tmpdir(), 'lic-m1-probe-trace.md')
const w = (t = '') => appendFileSync(OUT, t + '\n')
const j = (v: unknown) => JSON.stringify(v)
const BODY = '你在這裡待了一會兒，周圍的聲音慢慢遠去，直到有人叫你的名字。'.repeat(3)

beforeAll(() => {
  mkdirSync(dirname(OUT), { recursive: true })
  writeFileSync(OUT, `# M1 探針原始紀錄\n\n（由 engine/tests/probe/m1.test.ts 產生）\n`)
})

/** 時間與 tick 探針：每種間隔記一筆事件（from / to 寫在 payload） */
const tickProbe: GameModule<{ log: string[] }> = {
  id: 'probe.ticks',
  name: 'tick 探針',
  tier: 'common',
  dependencies: ['core.time'],
  initState: () => ({ log: [] }),
  events: { probe_tick: { reduce: (st, e) => void (st.modules['probe.ticks'] as { log: string[] }).log.push(`${e.payload.id}@${e.payload.from}->${e.payload.to}`), summary: (e) => `tick ${e.payload.id}`, hidden: false } },
  ticks: (['on_time_advance', 'hour', 'day', 'week', 'month'] as const).map((interval) => ({
    id: `probe.${interval}`,
    interval,
    run: (ctx, span) => void ctx.emit('probe_tick', { id: interval, from: span.from, to: span.to }),
  })),
}

const eventLine = (e: GameEvent) => {
  const p = j(e.payload)
  return `  #${e.seq} ${e.type} [src=${e.source ?? '-'} cause=${e.causedBy ?? '-'}] ${e.summary ? `「${e.summary}」` : ''} ${p.length > 260 ? p.slice(0, 260) + '…' : p}`
}

function section(title: string) {
  w(`\n\n## ${title}\n`)
}

function dumpStatus(s: Session) {
  w('狀態欄：')
  for (const g of s.kernel.status(moduleCtx(s))) w(`  [${g.id}] ${g.title}: ${j(g.items)}`)
}

/** 一段 prompt 的段落標題（【…】）與完整文字 */
function dumpPrompt(name: string, p: { system: string; user: string } | undefined, full: boolean) {
  if (!p) return w(`${name}：（沒有送出）`)
  const heads = (t: string) => [...t.matchAll(/^【(.+?)】$/gm)].map((m) => m[1])
  w(`${name}：system ${p.system.length} 字，段落 ${j(heads(p.system))}`)
  w(`${name}：user ${p.user.length} 字，段落 ${j(heads(p.user))}`)
  if (full) w(`--- ${name} system ---\n${p.system}\n--- ${name} user ---\n${p.user}\n--- end ---`)
}

function dumpTurn(s: Session, label: string, r: TurnResult, opts: { full?: boolean; since?: number } = {}) {
  w(`\n### ${label}（第 ${r.turn} 輪，分支 ${r.branchId}，版本 ${r.versionId}，stop=${r.stopReason}）`)
  w(`brief：${j(r.brief)}`)
  dumpPrompt('intent', r.prompts.intent, !!opts.full)
  dumpPrompt('narration', r.prompts.narration, !!opts.full)
  dumpPrompt('extraction', r.prompts.extraction, !!opts.full)
  if (r.extractionPrompts) r.extractionPrompts.forEach((p, i) => dumpPrompt(`extraction[${i}]`, p, !!opts.full))
  const evs = s.state.events.filter((e) => e.turn === r.turn && e.seq > (opts.since ?? 0))
  w('事件：')
  for (const e of evs) w(eventLine(e))
  w(`record：${j(r.record)}`)
  w(`rejected：${j(r.rejected)}`)
  w(`warnings：${j(r.warnings)}`)
  w(`pending：${j(r.pending)}  state.pending：${j(s.state.pending.map((p) => p.id))}`)
  w('changes（本輪變化面板）：')
  for (const c of r.changes) w(`  ${j(c)}`)
  w(`時間=${s.state.time} 地點=${s.state.locationId} 場景=${s.state.scene ? j(s.state.scene) : '無'}`)
  dumpStatus(s)
}

const intentSeq = (...r: unknown[]) => inSequence(...r.map((x) => (typeof x === 'string' ? x : j(x))))
const NONE = '{"commands":[]}'

describe('M1 探針', () => {
  it('S1 主幹：打字移動／建立地點／等待、地點按鈕、萃取的各種輸出、本輪變化', async () => {
    section('S1 主幹（測試模組 energy、schedule、scene、tick 探針；開局老小區合租房 09:00，週一）')
    const extraction: FakeReply = inSequence(
      // 第 1 輪：正文去了便利店、遇到新角色（沒寫年齡）、既有角色用暱稱、筆記、精力、majorDecisions
      j({
        scene: { location: '巷口便利店', aliases: ['小店'], description: '巷口的二十四小時便利店', time: '09:50' },
        characters: [
          { new: true, name: '店員小林', role: 'present', description: '便利店的夜班店員' },
          { id: 'roommate_zhou', role: 'mentioned', aliases: ['以寧姐'] },
        ],
        npcNotes: [{ id: 'roommate_zhou', note: '最近在趕稿，常熬夜' }],
        narrativeLine: '你去巷口便利店買了早餐。',
        facts: ['便利店的店員叫小林'],
        commands: [{ type: 'modify_energy', params: { delta: -45 } }],
        majorDecisions: ['答應週末去試鏡'],
      }),
      // 第 2 輪（按鈕 work）：萃取送判定類指令、重大決定、倒退的時間
      j({
        scene: { time: '08:00' },
        characters: [],
        narrativeLine: '你上了一段班。',
        facts: [],
        commands: [{ type: 'work' }, { type: 'try_luck' }, { type: 'test_sign_contract' }, { type: 'nonexistent_cmd' }, { type: 'modify_energy', params: { delta: 'abc' } }, { type: 'create_npc', params: { name: '不該出現', age: 15 } }],
      }),
      // 第 3 輪：跨過午夜、時間經過用 minutes、回到原地
      j({ scene: { location: 'old_compound', minutes: 1500 }, characters: [{ id: 'roommate_zhou', role: 'present' }], narrativeLine: '你回家睡了一覺。', facts: [], commands: [{ type: 'add_calendar_entry', params: { title: '和阿Ken吃飯', day: '第 3 天', time: '20:00', minutes: 90 } }] }),
    )
    const { session: s } = testSession(
      {
        intent: intentSeq(
          { commands: [{ type: 'create_location', params: { name: '巷口便利店', description: '二十四小時便利店', minutes: 5 } }, { type: 'move', params: { to: '巷口便利店' } }, { type: 'wait', params: { minutes: 30, activity: '買早餐' } }], summary: '去便利店買早餐' },
          NONE,
          { commands: [{ type: 'move', params: { to: 'old_compound' } }], summary: '回家' },
        ),
        narration: BODY,
        extraction,
      },
      [energyFixture, scheduleFixture, sceneFixture, tickProbe],
    )
    w('開局：')
    dumpStatus(s)
    w(`可用按鈕（開局）：${j(availableActions(s).map((a) => ({ id: a.id, label: a.label, disabled: a.disabled })))}`)
    const r1 = await runTurn(s, '我去巷口的便利店買早餐')
    dumpTurn(s, '第 1 輪（打字）', r1, { full: true })
    w(`可用按鈕（第 1 輪後）：${j(availableActions(s).map((a) => ({ id: a.id, label: a.label, disabled: a.disabled })))}`)

    const before2 = s.state.events.length
    const r2 = await runAction(s, 'test.work')
    dumpTurn(s, '第 2 輪（按鈕 test.work，intent: false）', r2, { full: false, since: s.state.events[before2 - 1]!.seq })
    w(`turn_started payload：${j(s.state.events.find((e) => e.type === 'turn_started' && e.turn === 2)?.payload)}`)
    w(`intent_parsed payload：${j(s.state.events.find((e) => e.type === 'intent_parsed' && e.turn === 2)?.payload)}`)

    const r3 = await runTurn(s, '我回家睡覺，睡到隔天晚上')
    dumpTurn(s, '第 3 輪（萃取 minutes: 1500，跨日；加行事曆）', r3)
    w(`tick 探針紀錄：${j((s.state.modules['probe.ticks'] as { log: string[] }).log)}`)
    expect(r3.turn).toBe(3)
  })

  it('S2 週與月的 tick（一次推進跨過週一與月底）', async () => {
    section('S2 週／月 tick')
    const { session: s } = testSession({ intent: NONE, narration: BODY, extraction: inSequence(j({ scene: { minutes: 60 * 24 * 6 + 60 * 16 } }), j({ scene: { minutes: 60 * 24 * 25 } })) }, [energyFixture, tickProbe])
    w(`開局 time=${s.state.time}`)
    const r1 = await runTurn(s, '我睡了很久')
    dumpTurn(s, '第 1 輪：推進 6 天 16 小時（從週一 09:00 到週日 01:00 附近，尚未跨週）', r1)
    w(`tick：${j((s.state.modules['probe.ticks'] as { log: string[] }).log)}`)
    const r2 = await runTurn(s, '又過了很久')
    dumpTurn(s, '第 2 輪：再推進 25 天（跨週、跨月）', r2)
    w(`tick：${j((s.state.modules['probe.ticks'] as { log: string[] }).log)}`)
  })

  it('S3 確認：歧義的簽約 → 確認卡 → 下一輪回答；沒回答就作廢；明確的直接執行；萃取的重大決定不生效', async () => {
    section('S3 玩家確認（ask / answer / 作廢）')
    const { session: s } = testSession(
      {
        intent: intentSeq(
          { commands: [{ type: 'test_sign_contract', ask: true }], summary: '玩家含糊地應了一聲' },
          // 第 2 輪：玩家在回答
          (() => ({ commands: [{ type: 'answer', params: { requestId: 'PLACEHOLDER', answer: 'confirm' } }], summary: '同意簽約' }))(),
          NONE,
          { commands: [{ type: 'test_sign_contract', ask: true }] },
          NONE,
          { commands: [{ type: 'test_sign_contract' }] },
        ),
        narration: BODY,
        extraction: inSequence(
          j({ narrativeLine: 'x', commands: [{ type: 'test_sign_contract' }], majorDecisions: ['簽下合約'] }),
          '{}',
          '{}',
          '{}',
          '{}',
          '{}',
        ),
      },
      [energyFixture, scheduleFixture],
    )
    // 先讓意圖解析能拿到真實的請求 id：第 2 輪的回應用函式產生
    const sess = s
    const r1 = await runTurn(sess, '好吧……')
    dumpTurn(sess, '第 1 輪（含糊）', r1, { full: false })
    const reqId = sess.state.pending[0]?.id ?? '(沒有請求)'
    w(`請求 id：${reqId}；request=${j(sess.state.pending[0])}`)
    // 第 2 輪：玩家在確認卡上按確認（UI 路徑），同時意圖解析也「回答」同一個請求（探針：不能回答兩次）
    sess.ai.config // touch
    const fake2 = (sess.ai as unknown as { providers?: unknown }).providers
    void fake2
    const r2 = await runTurn(sess, '我答應', { commands: [answerCommand(reqId, 'confirm')] })
    dumpTurn(sess, '第 2 輪（UI 確認卡按確認 + 意圖解析又回了 answer 一個佔位 id）', r2, { full: true })
    w(`簽約後 modules：${j(sess.state.modules['test.energy'])}；schedule：${j(sess.state.modules['test.schedule'])}`)
    const r3 = await runTurn(sess, '隨便聊聊')
    dumpTurn(sess, '第 3 輪（無歧義、無請求）', r3)
    const r4 = await runTurn(sess, '嗯……')
    dumpTurn(sess, '第 4 輪（又含糊；合約已經簽過）', r4)
    const r5 = await runTurn(sess, '沒有回答這件事，說別的')
    dumpTurn(sess, '第 5 輪（沒有回答，請求應作廢）', r5)
    w(`第 5 輪後 state.pending：${j(sess.state.pending)}`)
    const turn4Events = sess.state.events.filter((e) => e.type === 'confirmation_expired').map(eventLine)
    w(`confirmation_expired：${j(turn4Events)}`)
    const r6 = await runTurn(sess, '我簽')
    dumpTurn(sess, '第 6 輪（明確要簽：已經簽過）', r6)
  })

  it('S3b 確認：正文含糊後玩家文字回答（意圖解析送 answer）；拒絕的後果', async () => {
    section('S3b 確認：文字回答與拒絕')
    const { session: s, fake } = testSession(
      {
        intent: (req) => {
          const m = /- (c\w+\.?\w*)：簽署/.exec(req.user)
          if (m) return j({ commands: [{ type: 'answer', params: { requestId: m[1], answer: 'decline' } }], summary: '拒絕' })
          return j({ commands: [{ type: 'test_sign_contract', ask: true }], summary: '含糊' })
        },
        narration: BODY,
        extraction: '{}',
      },
      [energyFixture, scheduleFixture],
    )
    const r1 = await runTurn(s, '呃……好吧')
    dumpTurn(s, '第 1 輪（含糊）', r1)
    const r2 = await runTurn(s, '不了，我不簽')
    dumpTurn(s, '第 2 輪（文字拒絕）', r2, { full: true })
    w(`模組狀態：${j(s.state.modules['test.energy'])}`)
    void fake
  })

  it('S4 行事曆提醒、時間跨過行程、訂閱鏈（簽約 → 排班 → 行事曆 → 結束 → 有沒有到）、連鎖上限', async () => {
    section('S4 行事曆與訂閱鏈')
    const { session: s } = testSession(
      {
        intent: intentSeq({ commands: [{ type: 'test_sign_contract' }] }, { commands: [{ type: 'wait', params: { minutes: 720 } }] }, { commands: [{ type: 'wait', params: { minutes: 700 } }] }, { commands: [{ type: 'wait', params: { minutes: 240 } }] }, { commands: [{ type: 'wait', params: { minutes: 30 } }] }),
        narration: BODY,
        extraction: '{}',
      },
      [energyFixture, scheduleFixture, tickProbe],
    )
    const r1 = await runTurn(s, '我簽')
    dumpTurn(s, '第 1 輪（簽約，訂閱排班）', r1, { full: false })
    const r2 = await runTurn(s, '等十二小時')
    dumpTurn(s, '第 2 輪（等 720 分鐘，提醒應該響）', r2, { full: true })
    const r3 = await runTurn(s, '再等一陣')
    dumpTurn(s, '第 3 輪', r3)
    const r4 = await runTurn(s, '再等四小時（班結束）')
    dumpTurn(s, '第 4 輪（班結束：缺席判定）', r4)
    w(`schedule：${j(s.state.modules['test.schedule'])}  calendar：${j(s.state.modules['core.calendar'])}`)
    const r5 = await runTurn(s, '再等 30 分鐘（班已結束，沒去上班）')
    dumpTurn(s, '第 5 輪（行程結束：訂閱判定缺席）', r5)
    w(`schedule：${j(s.state.modules['test.schedule'])}  calendar：${j(s.state.modules['core.calendar'])}`)

    // 連鎖上限
    section('S4b 連鎖上限（A→B→A 互相觸發）')
    const mk = (id: string, listen: string, out: string): GameModule => ({
      id,
      name: id,
      tier: 'common',
      initState: () => ({ n: 0 }),
      events: { [out]: { reduce: (st) => void ((st.modules[id] as { n: number }).n += 1), summary: () => `${id} 反應` } },
      subscribe: [{ id: `${id}.on`, events: [listen], run: (ctx) => void ctx.emit(out) }],
    })
    const { session: s2 } = testSession({ intent: NONE, narration: BODY, extraction: '{}' }, [mk('probe.a', 'ping', 'pong'), mk('probe.b', 'pong', 'ping'), energyFixture])
    const rr = await runTurn(s2, '', { commands: [{ type: 'rest' }] })
    s2.kernel.emit(s2, 'ping', {})
    w(`ping 之後事件：${j(s2.state.events.slice(-14).map((e) => e.type))}`)
    w(`halted：${j(s2.state.events.filter((e) => e.type === 'subscription_halted').map((e) => e.payload))}`)
    w(`本輪變化（rest 輪）：${j(rr.changes.map((c) => c.text))}`)
  })

  it('S5 場景模式：約會（玩家開口、限制指令、每輪 turn、自動結束、篇幅、prompt 片段）、偶遇、end_scene', async () => {
    section('S5 場景模式')
    const { session: s } = testSession(
      {
        intent: intentSeq(
          { commands: [{ type: 'start_date', params: { with: '阿Ken' } }] },
          { commands: [{ type: 'date_act', params: { act: '握住她的手' } }, { type: 'move', params: { to: 'fsic_1f' } }, { type: 'work' }] },
          { commands: [{ type: 'date_act', params: {} }] },
          { commands: [{ type: 'date_act', params: {} }] },
          NONE,
        ),
        narration: BODY,
        extraction: inSequence(j({ scene: { location: 'fsic_1f', time: '12:00' }, commands: [{ type: 'start_date', params: { with: 'roommate_zhou' } }, { type: 'end_scene' }] }), '{}', '{}', '{}', '{}'),
      },
      [energyFixture, sceneFixture],
    )
    w(`模式外的按鈕：${j(availableActions(s).map((a) => ({ id: a.id, label: a.label, disabled: a.disabled })))}`)
    const r1 = await runTurn(s, '我約阿Ken去走走')
    dumpTurn(s, '第 1 輪（進入約會；intent 指令清單應含 date_act、不含 start_date？）', r1, { full: true })
    w(`模式中的按鈕：${j(availableActions(s).map((a) => ({ id: a.id, label: a.label, disabled: a.disabled })))}`)
    w(`模式中 intent 指令清單：\n${s.kernel.describe('intent', { scene: s.state.scene })}`)
    w(`模式中 extraction 指令清單：\n${s.kernel.describe('extraction', { scene: s.state.scene })}`)
    const r2 = await runTurn(s, '我握住她的手，順便搭電梯去一樓、上班')
    dumpTurn(s, '第 2 輪（模式中送 move / work：應被擋；萃取送 start_date / end_scene：應被擋）', r2)
    const r3 = await runTurn(s, '繼續')
    dumpTurn(s, '第 3 輪（第 3 回合，引擎結束模式）', r3)
    w(`第 3 輪後 scene=${j(s.state.scene)}`)
    // 偶遇：碰運氣成功時由訂閱進入；用探針掃一個會成功的種子
    for (let seed = 1; seed < 400; seed++) {
      const t = testSession({ intent: NONE, narration: BODY, extraction: '{}' }, [energyFixture, sceneFixture], { seed })
      resolveCommands(t.session, [{ id: 'u1', type: 'try_luck', params: {}, source: 'ui', tier: 1 }])
      if (t.session.state.scene) {
        w(`偶遇：seed=${seed}，事件：${j(t.session.state.events.map((e) => e.type))}`)
        const r = await runTurn(t.session, '', { commands: [{ type: 'try_luck' }] })
        dumpTurn(t.session, '偶遇後的一輪（再碰運氣）', r, { full: false })
        w(`end_scene 按鈕：${j(availableActions(t.session).map((a) => ({ id: a.id, label: a.label })))}`)
        break
      }
    }
    // 玩家按結束
    const t2 = testSession({ intent: NONE, narration: BODY, extraction: '{}' }, [energyFixture, sceneFixture])
    resolveCommands(t2.session, [{ id: 'u1', type: 'start_date', params: { with: 'bartender_ken' }, source: 'ui', tier: 1 }])
    const re = await runAction(t2.session, 'end_scene').catch((e) => (e as Error).message)
    w(`按鈕結束場景：${typeof re === 'string' ? re : '成功'}`)
    if (typeof re !== 'string') dumpTurn(t2.session, '結束約會', re, { full: false })
    else w(`可用按鈕：${j(availableActions(t2.session).map((a) => a.id))}`)
  })

  it('S6 Swipe：重生成正文（判定不重擲）、重新判定（換結果）、版本切換、分支與事件', async () => {
    section('S6 Swipe 與亂數')
    const { session: s } = testSession(
      { intent: intentSeq({ commands: [{ type: 'try_luck' }] }), narration: inSequence(BODY + 'A', BODY + 'B', BODY + 'C'), extraction: inSequence(j({ narrativeLine: '一', scene: { minutes: 20 } }), j({ narrativeLine: '二', scene: { minutes: 20 } }), j({ narrativeLine: '三' })) },
      [energyFixture],
    )
    const r1 = await runTurn(s, '我碰碰運氣')
    dumpTurn(s, '原版', r1)
    const roll1 = s.state.events.find((e) => e.type === 'luck_rolled')
    w(`原版擲骰：${j(roll1?.payload)} seq=${roll1?.seq}`)
    const r2 = await regenerateTurn(s)
    dumpTurn(s, '重生成正文', r2)
    const roll2 = s.state.events.find((e) => e.type === 'luck_rolled')
    w(`重生成後的擲骰：${j(roll2?.payload)} seq=${roll2?.seq}`)
    const r3 = await rejudgeTurn(s)
    dumpTurn(s, '重新判定', r3)
    const roll3 = s.state.events.find((e) => e.type === 'luck_rolled')
    w(`重新判定後的擲骰：${j(roll3?.payload)} seq=${roll3?.seq}`)
    w(`版本：${j(turnVersions(s))}`)
    w(`branches：${j(s.timeline.branches)}`)
    switchVersion(s, r1.versionId)
    w(`切回原版後：narrative=${j(s.state.narrative.map((n) => [n.versionId, n.body.slice(-3)]))} 時間=${s.state.time} 紀要數=${s.state.records.length} turn=${s.state.turn}`)
    dumpStatus(s)
  })

  it('S7 撤銷：AI 提出的變化可撤銷；引擎判定的不行；紀要連動；地點與新地點的先後', async () => {
    section('S7 撤銷')
    const { session: s } = testSession(
      {
        intent: intentSeq({ commands: [{ type: 'wait', params: { minutes: 10 } }] }),
        narration: BODY,
        extraction: j({
          scene: { location: '巷口舊書店', description: '一間很小的舊書店', time: '10:30' },
          characters: [{ new: true, name: '書店老闆', age: 40, role: 'present', description: '話很少' }],
          narrativeLine: '你逛了書店。',
          facts: ['書店老闆愛喝茶'],
          commands: [{ type: 'modify_energy', params: { delta: -10 } }],
        }),
      },
      [energyFixture],
    )
    const r = await runTurn(s, '我隨便走走')
    dumpTurn(s, '原輪', r)
    for (const c of [...r.changes].reverse()) {
      const u = c.undoable ? undoChange(s, c.eventId) : null
      w(`撤銷 ${c.text} (undoable=${c.undoable}) → ${u ? j({ ok: u.ok, reason: u.reason }) : '不可撤銷'}`)
    }
    // 依序撤銷：先來到、再新地點
    const all = turnChanges(s)
    w(`本輪變化（撤銷嘗試後）：${j(all.map((c) => [c.text, c.undoable, c.undone ?? false]))}`)
    w(`紀要：${j(s.state.records.at(-1))}`)
    dumpStatus(s)
  })

  it('S8 prompt 彙整：同一個情境下三段 prompt 的完整文字（檢查重複、遺漏、矛盾）', async () => {
    section('S8 完整 prompt（場景模式 + 待確認 + 行程 + 提醒 + 拒絕 + 新地點）')
    const { session: s } = testSession(
      {
        intent: intentSeq({ commands: [{ type: 'add_calendar_entry', params: { title: '和阿Ken碰面', day: '第 1 天', time: '09:20', minutes: 30, remind: 15 } }] }, { commands: [{ type: 'start_date', params: { with: 'bartender_ken' } }, { type: 'move', params: { to: '月球' } }, { type: 'test_sign_contract', ask: true }, { type: 'wait', params: { minutes: 15 } }] }),
        narration: BODY,
        extraction: j({ scene: { time: '09:40' }, narrativeLine: 'n' }),
      },
      [energyFixture, scheduleFixture, sceneFixture],
    )
    await runTurn(s, '我約阿Ken九點二十碰面')
    const r = await runTurn(s, '我約阿Ken，去月球，簽約，等十五分鐘')
    dumpTurn(s, '第 2 輪（完整 prompt）', r, { full: true })
    w(`extractionSplit：改成拆三段再跑一輪`)
    s.ai.config.extractionSplit = true
    const r3 = await runTurn(s, '再等一下')
    dumpTurn(s, '第 3 輪（extractionSplit 開）', r3, { full: false })
    r3.extractionPrompts?.forEach((p, i) => dumpPrompt(`extraction[${i}]`, p, true))
  })

  it('S3c 確認作廢：含糊 → 下一輪沒有回答 → 作廢（不是拒絕）；舊輪的那一行改標沒有回答', async () => {
    section('S3c 確認只活一輪')
    const { session: s } = testSession(
      { intent: intentSeq({ commands: [{ type: 'test_sign_contract', ask: true }] }, NONE, { commands: [{ type: 'test_sign_contract', ask: true }] }, { commands: [{ type: 'test_sign_contract' }] }), narration: BODY, extraction: '{}' },
      [energyFixture, scheduleFixture],
    )
    const r1 = await runTurn(s, '嗯……')
    dumpTurn(s, '第 1 輪（含糊）', r1)
    const r2 = await runTurn(s, '聊別的')
    dumpTurn(s, '第 2 輪（沒有回答）', r2)
    w(`第 1 輪的變化面板（事後重取）：${j(turnChanges(s, 1).map((c) => [c.kind, c.text]))}`)
    w(`confirmation_expired：${j(s.state.events.filter((e) => e.type === 'confirmation_expired').map(eventLine))}`)
    const r3 = await runTurn(s, '呃……')
    dumpTurn(s, '第 3 輪（又含糊：再問一次，id 應不同）', r3)
    // 玩家按確認卡，但同時 intent 也不重複
    const r4 = await runTurn(s, '簽', { commands: [answerCommand(s.state.pending[0]!.id, 'confirm')] })
    dumpTurn(s, '第 4 輪（確認卡 confirm + 意圖解析也送 test_sign_contract：同一輪簽兩次？）', r4)
    w(`簽約事件數：${s.state.events.filter((e) => e.type === 'test_contract_signed').length}`)
  })

  it('S5b 場景：約會到引擎結束；玩家按結束鈕；結束後篇幅與片段恢復', async () => {
    section('S5b 約會跑完與結束鈕')
    const { session: s } = testSession(
      { intent: intentSeq({ commands: [{ type: 'start_date', params: { with: 'bartender_ken' } }] }, { commands: [{ type: 'date_act', params: { act: 'a' } }] }, { commands: [{ type: 'date_act', params: { act: 'b' } }] }, { commands: [{ type: 'date_act', params: { act: 'c' } }] }, NONE), narration: BODY, extraction: '{}' },
      [energyFixture, sceneFixture],
    )
    for (const t of ['約會', '行動一', '行動二', '行動三', '之後']) {
      const r = await runTurn(s, t)
      w(`\n[${t}] sceneMode(brief)=${r.brief.sceneMode} state.scene=${j(s.state.scene)} facts=${j(r.brief.facts)}`)
      w(`  narration 規則：${/正文約 (\S+) 字/.exec(r.prompts.narration.system)?.[1]}；片段：${j([...r.prompts.narration.user.matchAll(/^【(.+?)】$/gm)].map((m) => m[1]))}`)
      w(`  changes：${j(r.changes.map((c) => c.text))}`)
    }
    // 結束鈕
    const t2 = testSession({ intent: NONE, narration: BODY, extraction: '{}' }, [energyFixture, sceneFixture])
    await runTurn(t2.session, '', { commands: [{ type: 'start_date', params: { with: 'bartender_ken' } }] })
    w(`\n結束鈕前按鈕：${j(availableActions(t2.session).map((a) => [a.id, a.label, a.disabled]))}`)
    const re = await runAction(t2.session, 'end_scene')
    dumpTurn(t2.session, '按結束鈕', re)
  })

  it('S9 空間：萃取新建的地點有沒有連接邊；可前往；移動耗時；不存在的地點；別名', async () => {
    section('S9 地點與移動')
    const { session: s } = testSession(
      {
        intent: intentSeq({ commands: [{ type: 'move', params: { to: '月球' } }] }, { commands: [{ type: 'move', params: { to: '合租房' } }] }, { commands: [{ type: 'create_location', params: { name: '大堂', description: '重複的地點', minutes: 3 } }, { type: 'move', params: { to: '大堂' } }] }, { commands: [{ type: 'move', params: { to: 'fsic_1f' } }] }, { commands: [{ type: 'create_location', params: { name: '巷口舊書店', description: 'x', minutes: 2000 } }] }),
        narration: BODY,
        extraction: inSequence(j({ scene: { location: '巷口舊書店', description: '舊書店', time: '10:00' } }), '{}', '{}', '{}', '{}'),
      },
      [energyFixture],
    )
    const show = (label: string) => {
      const ctx = moduleCtx(s)
      w(`${label}：地點=${s.state.locationId}  可前往=${j(s.kernel.promptFragments(ctx, 'intent', 'state').filter((f) => f.title === '可前往').map((f) => f.text))}`)
    }
    show('開局')
    const r1 = await runTurn(s, '我去月球')
    dumpTurn(s, '去月球', r1)
    const r2 = await runTurn(s, '回合租房（已經在這裡）')
    dumpTurn(s, '移動到目前所在地', r2)
    show('第 2 輪後')
    const r3 = await runTurn(s, '建立已存在的地點（大堂）並前往')
    dumpTurn(s, 'create_location 大堂（別名重複）+ move', r3)
    show('第 3 輪後')
    const r4 = await runTurn(s, '回到大堂（id）')
    dumpTurn(s, 'move fsic_1f', r4)
    show('第 4 輪後')
    w(`地點清單 links 數：${j(Object.values((s.state.modules['core.space'] as { locations?: Record<string, { links?: unknown[] }> }).locations ?? {}).map((l) => l.links?.length))}`)
    const r5 = await runTurn(s, '創立很遠的地點')
    dumpTurn(s, 'create_location minutes 2000（夾值？）', r5)
  })

  it('S9b 萃取新地點：沒有連接邊的地點能不能走回去', async () => {
    section('S9b 萃取新地點的連接')
    const { session: s } = testSession(
      { intent: intentSeq(NONE, { commands: [{ type: 'move', params: { to: 'old_compound' } }] }, { commands: [{ type: 'move', params: { to: '舊書店' } }] }), narration: BODY, extraction: inSequence(j({ scene: { location: '巷口舊書店', description: '舊書店', aliases: ['書店'], time: '10:00' } }), '{}', '{}') },
      [energyFixture],
    )
    await runTurn(s, '我走走')
    const ctx = moduleCtx(s)
    w(`新地點內：可前往=${j(s.kernel.promptFragments(ctx, 'intent', 'state').filter((f) => f.title === '可前往').map((f) => f.text))}`)
    w(`舊地點的連接：${j(s.world.locations['old_compound']?.links)}  新地點定義：${j(Object.values(s.state.modules['core.space'] ?? {}))}`)
    const r2 = await runTurn(s, '回家')
    dumpTurn(s, '從新地點回合租房', r2)
    const r3 = await runTurn(s, '去書店（別名）')
    dumpTurn(s, '用別名去書店', r3)
  })

  it('S10 prompt 增長：30 輪後三種 prompt 的大小、最近正文數、記憶段、事實上限', async () => {
    section('S10 prompt 增長（30 輪，每輪正文 900 字）')
    const body = '路燈把你的影子拉得很長，風裡有外賣的味道。'.repeat(45)
    const { session: s } = testSession({ intent: NONE, narration: body, extraction: (req) => j({ narrativeLine: `第幾輪的事 ${req.user.length}`, facts: [`事實 ${Math.random().toString(36).slice(2, 8)}`], scene: { minutes: 20 } }) }, [energyFixture])
    for (let i = 1; i <= 30; i++) {
      const r = await runTurn(s, `第 ${i} 輪的行動`)
      if ([1, 2, 3, 4, 5, 10, 20, 30].includes(i)) {
        const heads = (t: string) => [...t.matchAll(/^【(.+?)】$/gm)].map((m) => m[1])
        const recentN = (r.prompts.narration.user.match(/^> 第 \d+ 輪的行動/gm) ?? []).length
        const recentI = (r.prompts.intent!.user.match(/^> 第 \d+ 輪的行動/gm) ?? []).length
        w(`第 ${i} 輪：intent user ${r.prompts.intent!.user.length} 字（最近正文 ${recentI} 輪）；narration user ${r.prompts.narration.user.length} 字（最近正文 ${recentN} 輪，段落 ${j(heads(r.prompts.narration.user))}）；extraction user ${r.prompts.extraction!.user.length} 字`)
        w(`   narration pack：${j({ memory: r.prompts.narration.pack.memory.length, recent: r.prompts.narration.pack.recent.length })}`)
      }
    }
    w(`state.facts 數=${s.state.facts.length}；narrative 數=${s.state.narrative.length}；records=${s.state.records.length}；events=${s.state.events.length}`)
  })

  it('S11 壞掉的 AI 回應：意圖與萃取不是 JSON、型別錯、拒絕、空白正文', async () => {
    section('S11 對抗性回應')
    const cases: { label: string; intent: FakeReply; extraction: FakeReply }[] = [
      { label: '兩者都不是 JSON', intent: '我不知道', extraction: '這輪發生了很多事' },
      { label: '型別錯', intent: j({ commands: 'move', summary: 3 }), extraction: j({ scene: 'old_compound', characters: ['周以寧'], npcNotes: 'x', facts: 'y', commands: [1, null, { type: 5 }], majorDecisions: 7 }) },
      { label: '意圖送萃取專用／內建指令', intent: j({ commands: [{ type: 'arrive', params: { to: 'fsic_1f' } }, { type: 'advance_time', params: { minutes: 600 } }, { type: 'create_npc', params: { name: 'X', age: 30 } }, { type: 'undo', params: { eventId: 'ev1' } }, { type: 'answer', params: { requestId: 'zz', answer: 'confirm' } }, { type: 'end_scene' }, { type: 'add_fact', params: { text: 'T' } }] }), extraction: j({ commands: [{ type: 'answer', params: { requestId: 'zz', answer: 'confirm' } }, { type: 'undo', params: { eventId: 'ev1' } }, { type: 'wait', params: { minutes: 9999 } }, { type: 'move', params: { to: 'fsic_1f' } }, { type: 'rest' }] }) },
      { label: '萃取的人物：未滿 18、沒寫年齡、文字年齡、同名', intent: NONE, extraction: j({ characters: [{ new: true, name: '甲', age: 15, role: 'present' }, { new: true, name: '乙', role: 'present' }, { new: true, name: '丙', age: '二十出頭', role: 'present' }, { new: true, name: '周以寧', age: 24, role: 'present' }, { new: true, name: '林夏', age: 22, role: 'mentioned' }, { id: 'npc_zzz', role: 'present' }, { new: true, name: '丁', age: 30, role: 'present', aliases: ['甲'] }] }) },
    ]
    for (const c of cases) {
      const { session: s } = testSession({ intent: c.intent, narration: BODY, extraction: c.extraction }, [energyFixture])
      try {
        const r = await runTurn(s, `探針：${c.label}`)
        dumpTurn(s, c.label, r)
      } catch (e) {
        w(`\n### ${c.label}：拋出 ${(e as Error).message}`)
      }
    }
    const empty = testSession({ intent: NONE, narration: '', extraction: '{}' }, [energyFixture])
    const re = await runTurn(empty.session, '空白正文').catch((e: Error) => e.message)
    w(`\n空白正文：${typeof re === 'string' ? re : '成功'}；turn=${empty.session.state.turn}；events=${empty.session.state.events.length}`)
    const thrown = testSession({ intent: NONE, narration: BODY, extraction: () => { throw new Error('服務掛了') } }, [energyFixture])
    const rt = await runTurn(thrown.session, '萃取丟例外')
    dumpTurn(thrown.session, '萃取丟例外', rt)
    const split = testSession({ intent: NONE, narration: BODY, extraction: (req) => { if (/要記錄：角色/.test(req.user)) throw new Error('角色段失敗'); if (/要記錄：事件與狀態/.test(req.user)) return '不是 JSON'; return j({ scene: { minutes: 10 } }) } }, [energyFixture])
    split.session.ai.config.extractionSplit = true
    const rs = await runTurn(split.session, '拆三段，兩段失敗')
    dumpTurn(split.session, '拆三段，角色段丟例外、事件段不是 JSON', rs)
  })

  it('S12 地點按鈕：灰掉的理由與直接送指令被拒絕的理由是否一致（INV-26）；精力不足', async () => {
    section('S12 按鈕灰掉的理由')
    const { session: s } = testSession({ intent: NONE, narration: BODY, extraction: '{}' }, [energyFixture, sceneFixture])
    ;(s.state.modules['test.energy'] as { energy: number }).energy = 10
    const acts = availableActions(s)
    w(`按鈕：${j(acts.map((a) => [a.id, a.label, a.disabled ?? null]))}`)
    const err = await runAction(s, 'test.work').catch((e: Error) => e.message)
    w(`按下灰掉的 test.work：${typeof err === 'string' ? err : '（成功？）'}`)
    const direct = resolveCommands(s, [{ id: 'd1', type: 'work', params: {}, source: 'ui', tier: 1 }])
    w(`直接送 work（ui）：rejected=${j(direct.rejected)}`)
    const viaIntent = resolveCommands(s, [{ id: 'd2', type: 'work', params: {}, source: 'intent', tier: 1 }])
    w(`意圖送 work：rejected=${j(viaIntent.rejected)}`)
    const noAct = await runAction(s, 'nope').catch((e: Error) => e.message)
    w(`不存在的按鈕：${noAct}`)
    w(`時間=${s.state.time}（被拒絕的按鈕不應開始一輪）turn=${s.state.turn}`)
  })

  it('S13 把所有紀錄掃一遍：反面年齡字眼、真實地名', () => {
    section('S13 掃描')
    // 由外部 grep 做（見 review 報告）；這裡只標記完成
    w('（掃描在報告階段用 grep 對本檔執行）')
  })

  it('S14 萃取推進時間跨過行程提醒：提醒的鉤子有沒有進下一輪的判定摘要', async () => {
    section('S14 萃取推進時間後的提醒與缺席')
    const { session: s } = testSession(
      {
        intent: intentSeq({ commands: [{ type: 'add_calendar_entry', params: { title: '和阿Ken碰面', day: '第 1 天', time: '14:00', minutes: 30, remind: 30 } }] }, NONE, NONE),
        narration: BODY,
        extraction: inSequence('{}', j({ scene: { time: '13:45' } }), '{}'),
      },
      [energyFixture, scheduleFixture],
    )
    await runTurn(s, '約阿Ken下午兩點')
    const r2 = await runTurn(s, '睡到快中午以後')
    dumpTurn(s, '第 2 輪（萃取推進到 13:45，跨過 13:30 的提醒）', r2)
    w(`第 2 輪 brief.hooks=${j(r2.brief.hooks)}；record.facts=${j(r2.record.facts)}`)
    const r3 = await runTurn(s, '下一輪')
    dumpTurn(s, '第 3 輪（提醒有沒有進來）', r3)
    w(`第 3 輪 brief.hooks=${j(r3.brief.hooks)}`)
  })
})
