// M10 邊界：長局。假 AI 連跑很多輪，混合平台、直播、上班、照常過、移動、倒回、重生成、重新判定、再記一次、切換版本、存讀檔。
// 另一條：M8 收尾時（5daef40，還沒有 M9、M10 的模組）真的存下來的檔（fixtures/m8-save.json），用現在的引擎讀進來走十幾輪。
// 每一輪檢查不變式（總帳、夾值、時間只前進）；最後每個分支重播一致，量存檔大小與每輪時間。
// 預設 60 輪（主套件）；要跑長的：LONG_TURNS=200 LONG_REPORT=1 npx vitest run tests/M10-boundary-long.test.ts --testTimeout=600000

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { availableActions, runAction } from '../src/pipeline/actions'
import { mapView, runTravel } from '../src/pipeline/map'
import { ROUTINE_DAYS_MAX, runRoutine } from '../src/pipeline/routine'
import { createSession, type Session } from '../src/pipeline/session'
import { saveGame, switchBranch } from '../src/pipeline/timeline'
import { reextractState, reextractTurn, regenerateTurn, rejudgeTurn, rewindTurn, runTurn, switchVersion, swipeState, turnVersions, canRewind } from '../src/pipeline/turn'
import { accountsOf, any, broken, choosing, cmd, dice, DOUYIN, evs, full, hire, HOME, people, STUDIO } from './m10-boundary-stage'
import { coreOf, eachBranchReplays, saveAndLoad } from './helpers'

const TURNS = Number(process.env.LONG_TURNS ?? 60)

interface Step { turn: number; what: string; ms: number; bytes: number; events: number; prompt: number }

/** 連跑 turns 步；回傳每一步的時間與存檔大小、違反不變式的句子 */
async function marathon(seed: number, turns: number) {
  const d = dice(seed)
  const x = full({ seed, risks: true, accounts: [DOUYIN, { id: 'of', platform: 'onlyfans', name: '小夏', fans: 900, subs: 12, price: 60, level: 3 }], patch: people })
  let s: Session = x.s
  const onChoice = async () => ({ option: 'steps', field: 300 })
  /** 每一種做法；s 會因存讀檔換掉，所以都讀外面的 s */
  const say = (intent: unknown[], extraction: unknown[] = []) => {
    x.next.intent = intent
    x.next.extraction = extraction
    return runTurn(s, '照自己的步調做事', { onChoice })
  }
  const leave = async () => { if (s.state.scene) await say([cmd('end_scene')]) }
  /** 點地圖前往；灰掉的換成待一會兒（不能去時會丟出理由） */
  const travel = async () => {
    await leave()
    const to = d.pick(mapView(s).filter((n) => [HOME, STUDIO, 'fsic_1f'].includes(n.id) && !n.here && n.go && !n.disabled).concat([undefined as any]))
    if (to) await runTravel(s, to.id)
    else await say([cmd('wait', { minutes: 240 })])
  }
  const act = async (label: RegExp) => {
    const a = d.pick(availableActions(s).filter((y: any) => !y.disabled && label.test(`${y.id} ${y.label}`)).concat([undefined as any]))
    if (a) await runAction(s, a.id)
    else await say([cmd('wait', { minutes: 60 })])
  }
  const moves: [number, string, () => Promise<unknown>][] = [
    [3, '開播', () => say([cmd('go_live', { with: 'phone', level: d.int(1, 5) })])],
    [6, '直播一段', () => say([cmd('stream_act', { level: d.int(1, 5), effort: d.int(0, 2) })])],
    [3, '結束場景', () => say([cmd('end_scene')])],
    [3, '發文', () => say([cmd('post_said', { account: d.pick(['dy', 'of']), text: '今天天氣好', level: d.int(1, 4) })])],
    [3, '上班', () => act(/work|上班/)],
    [2, '移動', travel],
    [3, '照常過', async () => { await leave(); await runRoutine(s, { days: d.int(1, 5) }) }],
    [1, '照常過最多天', async () => { await leave(); await runRoutine(s, { days: ROUTINE_DAYS_MAX }) }],
    [2, '睡覺', () => say([cmd('sleep', { hours: d.int(1, 12) })])],
    [4, '收支', () => say([], [cmd(d.pick(['earn', 'spend']), { amount: d.int(1, 3000), what: d.pick(['小費', '吃飯', '零工']) })])],
    [1, '固定收入', () => say([], [cmd('add_income', { name: d.pick(['收費群', '會員']), price: d.int(1, 40), count: d.int(1, 30), every: d.pick(['week', 'month']), dueDay: d.pick([28, 31, -1]) })])],
    [1, '技能', () => say([], [cmd('record_skill', { name: d.pick(['按摩', '唱歌', '調酒']), description: '會一點', bonus: [{ to: d.pick(['stream', 'service', 'poise']), level: d.int(1, 3) }] })])],
    [1, '借錢', () => say([], [cmd('borrow', { from: '賀安', amount: d.int(100, 3000) })])],
    [1, '親密場景', () => say([cmd('start_intimate', { with: '賀安', price: 300 })])],
    [2, '重生成', async () => { if (swipeState(s).canRegenerate) await regenerateTurn(s) }],
    [2, '重新判定', async () => { if (swipeState(s).canRejudge) await rejudgeTurn(s) }],
    [1, '再記一次', async () => { if (reextractState(s).can) await reextractTurn(s) }],
    [2, '倒回', async () => { if (canRewind(s) === null) rewindTurn(s) }],
    [2, '切換版本', async () => { const v = turnVersions(s); if (v.length > 1) switchVersion(s, d.pick(v).versionId) }],
    [1, '存讀檔', async () => { const z = saveAndLoad(s); expect(coreOf(z.state)).toEqual(coreOf(s.state)); s = z }],
  ]
  const bag = moves.flatMap(([w, ...m]) => Array.from({ length: w }, () => m))
  const steps: Step[] = []
  const bad: string[] = []
  await hire(s, 'streamer')
  for (let n = 1; n <= turns && !bad.length; n++) {
    const [what, run] = d.pick(bag)
    const t = performance.now()
    let error = ''
    try { await run() } catch (e) { error = String((e as Error).stack).split('\n').slice(0, 4).join('|') }
    const ms = performance.now() - t
    steps.push({ turn: s.state.turn, what, ms, bytes: JSON.stringify(saveGame(s)).length, events: s.state.events.length, prompt: x.fake.calls.filter((c) => c.task === 'narration').at(-1)?.user.length ?? 0 })
    bad.push(...(error ? [`第 ${n} 步（${what}）丟錯：${error}`] : []), ...broken(s, x.opening).map((b) => `第 ${n} 步（${what}）：${b}`))
  }
  return { s, steps, bad, chat: () => say([]) }
}

describe('長局', () => {
  it(`混著做 ${TURNS} 步：總帳對得起來、數值不出界、時間不倒退；每個分支重播一致，存讀檔一樣`, async () => {
    const { s, steps, bad, chat } = await marathon(Number(process.env.LONG_SEED ?? 1), TURNS)
    if (process.env.LONG_REPORT) {
      const tenth = Math.max(1, Math.ceil(steps.length / 10))
      for (let i = 0; i < steps.length; i += tenth) {
        const part = steps.slice(i, i + tenth)
        const by = [...part].sort((a, b) => a.ms - b.ms)
        const last = part.at(-1)!
        console.log(`步 ${i + 1}–${i + part.length}｜輪 ${last.turn}｜中位 ${by[by.length >> 1]!.ms.toFixed(0)} ms｜最久 ${by.at(-1)!.ms.toFixed(0)} ms（${by.at(-1)!.what}）｜存檔 ${(last.bytes / 1024).toFixed(0)} KB｜事件 ${last.events}｜正文提示詞 ${last.prompt} 字`)
      }
      // 同一種輪（聊天）在短局與長局各跑 30 次，輪流量：不受每一段做的事不同影響
      const young = await marathon(1, 10)
      const old = { s, chat }
      const ms: Record<string, number[]> = { young: [], old: [] }
      for (let i = 0; i < 30; i++) for (const [k, m] of [['young', young], ['old', old]] as const) {
        const t0 = performance.now()
        await m.chat()
        ms[k]!.push(performance.now() - t0)
      }
      const mid = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!.toFixed(1)
      console.log(`聊天一輪的中位數：第 ${young.s.state.turn} 輪 ${mid(ms.young!)} ms；第 ${s.state.turn} 輪 ${mid(ms.old!)} ms`)
      const t = performance.now()
      s.kernel.replay(s.timeline.root.state, s.state.events)
      console.log(`整條重播 ${(performance.now() - t).toFixed(0)} ms；分支 ${s.timeline.branches.length}；第 ${(s.state.time / 1440 + 1).toFixed(0)} 天`)
    }
    expect(bad).toEqual([])
    // 真的都做到了（太短的跑法不看）
    if (TURNS >= 60) for (const type of ['live_segment', 'shift_worked', 'slept', 'money_earned', 'money_spent', 'moved']) expect(evs(s, type).length, type).toBeGreaterThan(0)
    if (TURNS >= 60) expect(new Set(s.timeline.branches.map((b) => b.reason)).size).toBeGreaterThanOrEqual(3)
    // 每輪大約 5 KB、線性：每一輪不超過 12 KB
    expect(steps.at(-1)!.bytes).toBeLessThan(100_000 + 12_000 * (s.state.turn + s.timeline.branches.length))
    eachBranchReplays(s)
    expect(coreOf(saveAndLoad(s).state)).toEqual(coreOf(s.state))
  }, 600_000)

  it('M8 時期的存檔：讀得進來、新的模組補上空的資料、每個分支重播一致；之後直播、技能、固定收入、照常過都能用，舊分支切得回去', async () => {
    const data = JSON.parse(readFileSync(new URL('./fixtures/m8-save.json', import.meta.url), 'utf8'))
    const x = full()
    const s = createSession({ world: x.s.world, prompts: x.s.prompts, ai: x.s.ai, modules: x.s.kernel.modules.filter((m) => m.tier !== 'core'), state: data.state, timeline: data.timeline })
    expect(accountsOf(s)).toEqual({ cash: 558, wechat: 150, bank: 2250 })
    expect([s.state.turn, broken(s)]).toEqual([20, []])
    eachBranchReplays(s)
    const say = async (intent: unknown[], extraction: unknown[] = []) => {
      x.next.intent = intent
      x.next.extraction = extraction
      const r = await runTurn(s, '照自己的步調做事', choosing('steps') as any)
      expect(r.rejected).toEqual([])
      expect(broken(s)).toEqual([])
    }
    await say([], [cmd('record_account', { platform: 'douyin', name: '小夏', fans: 300 })])
    await say([cmd('move', { to: HOME })])
    await say([cmd('go_live', { with: 'phone' })])
    await say([cmd('stream_act', { level: 2 })])
    await say([cmd('end_scene')])
    await say([], [cmd('record_skill', { name: '唱歌', description: '會一點', bonus: [{ to: 'stream', level: 2 }] })])
    await say([], [cmd('add_income', { name: '收費群', price: 30, count: 10, every: 'month', dueDay: 10 })])
    await say([], [cmd('earn', { amount: 100, what: '零工' })])
    await regenerateTurn(s)
    rewindTurn(s)
    let days = 0
    for (let i = 0; i < 3; i++) days += (await runRoutine(s, { days: 5 })).days
    expect(days).toBeGreaterThanOrEqual(10)
    expect(any(s.state.modules.economy).ledger.some((t: any) => t.what === '收費群' && t.amount === 300)).toBe(true)
    expect(broken(s)).toEqual([])
    eachBranchReplays(s)
    expect(coreOf(saveAndLoad(s).state)).toEqual(coreOf(s.state))
    for (const b of s.timeline.branches) {
      switchBranch(s, b.id)
      expect(broken(s), b.id).toEqual([])
    }
  })
})
