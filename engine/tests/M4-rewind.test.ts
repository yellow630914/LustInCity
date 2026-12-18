// 回到這一輪之前（ADR 0040；01 章 §5.2）：rewindTurn、canRewind。
// 在最新一輪開始前（重新判定分出的同一個位置）分出新分支、不重跑；原本那一輪留在原分支，可以切回去。
// 任何一輪都適用：玩家輸入、面板按鈕（付清）、地圖移動（安靜的一輪、偶遇）。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import type { GameState } from '../src/core/state'
import { answerCommand } from '../src/pipeline/changes'
import { runTravel } from '../src/pipeline/map'
import { runStaged } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { allEvents, switchBranch } from '../src/pipeline/timeline'
import { canRewind, regenerateTurn, rejudgeTurn, rewindTurn, runTurn, swipeState, switchVersion, turnVersions } from '../src/pipeline/turn'
import { economyModule } from '../src/modules/common/economy'
import { energyFixture } from '../src/testing/fixtures'
import { lustincity } from '../src/worlds/lustincity'
import type { World } from '../src/world/types'
import { coreOf, eachBranchReplays, energy, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const WAIT = (m: number) => JSON.stringify({ commands: [{ type: 'wait', params: { minutes: m, activity: '發呆' } }] })
const ex = (fact: string, delta = 0) => JSON.stringify({ narrativeLine: fact, characters: [], facts: [fact], ...(delta ? { commands: [{ type: 'modify_energy', params: { delta } }] } : {}) })

/** 一般輸入：每輪等 30、60、90……分鐘，精力 -5、-10、-15…… */
function inputSession() {
  return testSession(
    {
      intent: inSequence(WAIT(30), WAIT(60), WAIT(90), WAIT(120), WAIT(150)),
      narration: inSequence('第一段。', '第二段。', '第三段。', '第四段。', '第五段。'),
      extraction: inSequence(ex('事實 1', -5), ex('事實 2', -10), ex('事實 3', -15), ex('事實 4', -20), ex('事實 5', -25)),
    },
    [energyFixture],
  )
}

const snap = (s: Session) => structuredClone(s.state)
const ids = (st: GameState) => st.events.map((e) => e.id)
const aiCalls = (fake: { calls: unknown[] }) => fake.calls.length

describe('回到這一輪之前：一般輸入', () => {
  it('狀態回到這一輪開始前、不呼叫 AI；分支的 reason 是 rewind、位置和重新判定相同；原本那一輪留在原分支', async () => {
    const { session: s, fake } = inputSession()
    await runTurn(s, '等一下')
    const before = snap(s)
    await runTurn(s, '再等一下')
    const after = snap(s)
    const calls = aiCalls(fake)
    expect(canRewind(s)).toBeNull()

    const b = rewindTurn(s)
    expect(aiCalls(fake)).toBe(calls)
    // 分出的位置＝這一輪開始前最後一個事件（重新判定分出的同一個位置）
    expect(b).toEqual({ id: b.id, parentId: 'main', forkedAtSeq: before.events.at(-1)!.seq, turn: 2, reason: 'rewind' })
    expect(s.state.branchId).toBe(b.id)
    expect(s.timeline.branches.map((x) => x.id)).toEqual(['main', b.id])
    // 輪次、時間、地點、事實、正文、紀要、模組狀態都回到這一輪開始前；事件就是那一刻的事件
    expect(coreOf(s.state)).toEqual(coreOf(before))
    expect(ids(s.state)).toEqual(ids(before))
    expect(s.state.turn).toBe(1)
    expect(energy(s)).toBe(75)
    // 原分支的事件一個都沒丟
    expect(allEvents(s).map((e) => e.id)).toEqual(ids(after))
    switchBranch(s, b.parentId!)
    expect(coreOf(s.state)).toEqual(coreOf(after))
    eachBranchReplays(s)
  })

  it('倒回後再玩一輪：輪次接著原本的編號；原本那一輪和新的一輪是同一輪的兩個版本，可以互相切換', async () => {
    const { session: s } = inputSession()
    await runTurn(s, '等一下')
    const t1 = s.state.time
    await runTurn(s, '再等一下')
    const original = snap(s)
    const b = rewindTurn(s)
    const r = await runTurn(s, '改去散步')
    expect(r.turn).toBe(2)
    expect(r.branchId).toBe(b.id)
    expect(s.state.turn).toBe(2)
    expect(s.state.time).toBe(t1 + 90) // 新的一輪重新判定（第三個意圖）
    expect(s.state.narrative.map((n) => n.playerInput)).toEqual(['等一下', '改去散步'])
    expect(turnVersions(s).map((v) => [v.versionId, v.kind, v.current, v.branchId])).toEqual([
      ['t2v1', 'original', false, 'main'],
      ['t2v2', 'rewind', true, b.id],
    ])
    switchVersion(s, 't2v1')
    expect(coreOf(s.state)).toEqual(coreOf(original))
    switchVersion(s, 't2v2')
    expect(s.state.narrative.at(-1)!.playerInput).toBe('改去散步')
    // 倒回之後的這一輪也能照常重新判定
    await rejudgeTurn(s)
    expect(turnVersions(s).map((v) => v.kind)).toEqual(['original', 'rewind', 'rejudge'])
    const seqs = allEvents(s).map((e) => e.seq)
    expect(new Set(seqs).size).toBe(seqs.length)
    eachBranchReplays(s)
  })

  it('連續倒回兩次：第二次倒回的是前一輪（倒回之後它就是最新一輪）；可以一步一步切回去', async () => {
    const { session: s } = inputSession()
    await runTurn(s, '一')
    const after1 = snap(s)
    await runTurn(s, '二')
    const after2 = snap(s)
    await runTurn(s, '三')
    const after3 = snap(s)

    const b1 = rewindTurn(s)
    expect(coreOf(s.state)).toEqual(coreOf(after2))
    expect(b1).toMatchObject({ parentId: 'main', turn: 3, reason: 'rewind' })
    const b2 = rewindTurn(s)
    expect(coreOf(s.state)).toEqual(coreOf(after1))
    expect(b2).toMatchObject({ parentId: b1.id, forkedAtSeq: after1.events.at(-1)!.seq, turn: 2, reason: 'rewind' })
    expect(s.state.turn).toBe(1)

    // 一步一步切回去：b1 是第二輪之後、main 是第三輪之後
    switchBranch(s, b2.parentId!)
    expect(coreOf(s.state)).toEqual(coreOf(after2))
    switchBranch(s, b1.parentId!)
    expect(coreOf(s.state)).toEqual(coreOf(after3))
    eachBranchReplays(s)
  })

  it('倒回第一輪回到開局；之後沒有可以倒回的一輪，再玩一輪照常', async () => {
    const { session: s } = inputSession()
    const start = snap(s)
    await runTurn(s, '等一下')
    const b = rewindTurn(s)
    expect(b.forkedAtSeq).toBe(s.timeline.root.seq)
    expect(coreOf(s.state)).toEqual(coreOf(start))
    expect(s.state.events).toEqual([])
    expect(canRewind(s)).toBe('還沒有可以倒回的一輪')
    const r = await runTurn(s, '換個做法')
    expect(r.turn).toBe(1)
    expect(s.state.narrative.map((n) => n.playerInput)).toEqual(['換個做法'])
    eachBranchReplays(s)
  })

  it('確認請求跟著倒回：倒回回答的那一輪，請求回到等待回答，下一輪可以重新回答', async () => {
    const { session: s } = testSession(
      { intent: inSequence('{"commands":[{"type":"test_sign_contract","params":{},"ask":true}]}', '{"commands":[]}'), narration: '她想了想。', extraction: '{}' },
      [energyFixture],
    )
    await runTurn(s, '好吧……')
    const asked = snap(s)
    expect(s.state.pending).toHaveLength(1)
    const id = s.state.pending[0]!.id
    await runTurn(s, '', { commands: [answerCommand(id, 'confirm')] })
    expect(s.state.modules['test.energy']).toMatchObject({ signed: true })
    rewindTurn(s)
    expect(s.state.pending).toEqual(asked.pending)
    expect(s.state.modules['test.energy']).toMatchObject({ signed: false })
    await runTurn(s, '', { commands: [answerCommand(id, 'decline')] })
    expect(s.state.pending).toEqual([])
    expect(s.state.modules['test.energy']).toMatchObject({ signed: false, declined: 1 })
    eachBranchReplays(s)
  })

  it('不能倒回：還沒有任何一輪、舊存檔（沒有回合事件）；丟出 canRewind 的理由，狀態與分支不變', async () => {
    const { session: s } = inputSession()
    expect(canRewind(s)).toBe('還沒有可以倒回的一輪')
    const fresh = snap(s)
    expect(() => rewindTurn(s)).toThrow('還沒有可以倒回的一輪')
    expect(s.state).toEqual(fresh)
    expect(s.timeline.branches).toHaveLength(1)

    // 模擬 M0 的存檔：有輪次與正文，事件裡沒有回合紀錄、沒有分支
    await runTurn(s, '等一下')
    const old = structuredClone(s.state) as unknown as Record<string, unknown>
    old.events = (old.events as { type: string }[]).filter((e) => !['turn_started', 'intent_parsed', 'turn_resolved', 'narration_written', 'extraction_parsed', 'record_written'].includes(e.type)).map((e) => ({ ...e, branchId: undefined }))
    delete old.branchId
    const { session: s2 } = inputSession()
    s2.state = old as unknown as GameState
    const migrated = saveAndLoad({ ...s2, timeline: undefined as never })
    const why = canRewind(migrated)
    expect(why).toBe('這一輪是在舊版本存的，不能倒回')
    expect(() => rewindTurn(migrated)).toThrow(why!)
    // 之後的新一輪可以倒回，回到讀檔時的狀態
    const loaded = snap(migrated)
    await runTurn(migrated, '繼續')
    expect(canRewind(migrated)).toBeNull()
    rewindTurn(migrated)
    expect(coreOf(migrated.state)).toEqual(coreOf(loaded))
    eachBranchReplays(migrated)
  })

  it('舊存檔（有回合事件、沒有時間線）只有一輪：不能倒回、也不能重來，狀態與分支不變；之後的新一輪可以（M4 審查建議-2）', async () => {
    const { session: s } = inputSession()
    await runTurn(s, '等一下')
    // 讀進來時以讀檔那一刻為根：這一輪的 turn_started 已經在根裡（它是日誌第一筆，以前 beforeSeq 退回根的序號而被當成可以倒回）
    const loaded = saveAndLoad({ ...s, timeline: undefined as never })
    expect(loaded.state.events[0]!.type).toBe('turn_started')
    expect(loaded.timeline.root.seq).toBe(loaded.state.events.at(-1)!.seq)
    const at = snap(loaded)
    const why = canRewind(loaded)
    expect(why).toBe('這一輪是在舊版本存的，不能倒回')
    expect(() => rewindTurn(loaded)).toThrow(why!)
    expect(swipeState(loaded)).toEqual({ canRegenerate: false, canRejudge: false, reason: '這一輪是在舊版本存的，不能重來' })
    await expect(rejudgeTurn(loaded)).rejects.toThrow('這一輪是在舊版本存的，不能重來')
    await expect(regenerateTurn(loaded)).rejects.toThrow('這一輪是在舊版本存的，不能重來')
    expect(loaded.state).toEqual(at)
    expect(loaded.timeline.branches).toHaveLength(1)
    // 之後的新一輪可以倒回（回到讀檔時的狀態）、可以重來
    await runTurn(loaded, '再等一下')
    expect(canRewind(loaded)).toBeNull()
    expect(swipeState(loaded)).toMatchObject({ canRegenerate: true, canRejudge: true })
    rewindTurn(loaded)
    expect(coreOf(loaded.state)).toEqual(coreOf(at))
    eachBranchReplays(loaded)
  })
})

describe('回到這一輪之前：存讀檔', () => {
  it('倒回後存讀檔：狀態一樣、每個分支都能重播，讀檔後還能切回原分支、再玩一輪', async () => {
    const { session: s } = inputSession()
    await runTurn(s, '等一下')
    await runTurn(s, '再等一下')
    const after = snap(s)
    const b = rewindTurn(s)
    const loaded = saveAndLoad(s)
    expect(loaded.state.branchId).toBe(b.id)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
    expect(canRewind(loaded)).toBeNull()
    eachBranchReplays(loaded)
    switchBranch(loaded, b.parentId!)
    expect(coreOf(loaded.state)).toEqual(coreOf(after))
    switchBranch(loaded, b.id)
    const r = await runTurn(loaded, '改去散步')
    expect(r.turn).toBe(2)
    eachBranchReplays(loaded)
  })

  it('讀檔後倒回（記憶體裡沒有快照，從根重播）：和沒存讀檔時倒回的結果相同', async () => {
    const { session: s } = inputSession()
    await runTurn(s, '等一下')
    const before = snap(s)
    await runTurn(s, '再等一下')
    const loaded = saveAndLoad(s)
    expect(loaded.snapshots.size).toBe(0)
    rewindTurn(loaded)
    rewindTurn(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(before))
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
    eachBranchReplays(loaded)
  })
})

// ---- 面板按鈕：付清（economy；資料照 M3-economy 的測試） ----

const DAY = 24 * 60
const ECON_DATA = {
  currency: { prefix: '¥', suffix: '' },
  payOrder: ['cash', 'wallet', 'bank'],
  lifestyle: {
    food: [{ id: 'frugal', name: '極限節約', monthly: 1200, recovery: 0.9 }],
    transport: [{ id: 'public', name: '公共交通', monthly: 300 }],
  },
  lifestyleNames: { food: '飲食', transport: '交通' },
  majorAmount: 3000,
  overdueStress: 10,
  wealthBands: [
    { min: 0, label: '身無分文' },
    { min: 1, label: '捉襟見肘' },
  ],
  leverage: { per: 1000, points: 10, max: 60 },
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
}
/** 現金 300、銀行卡 2800；房租 2500 月底從銀行卡扣（locked）；生活費每天 50：9/30 房租逾期 */
const ECON_START = {
  accounts: [
    { id: 'cash', name: '現金', kind: 'cash', balance: 300 },
    { id: 'bank', name: '銀行卡', kind: 'bank', balance: 2800 },
  ],
  expenses: [{ id: 'rent', name: '房租', amount: 2500, every: 'month', dueDay: -1, account: 'bank', category: '住', locked: true }],
  lifestyle: { food: 'frugal', transport: 'public' },
}

function econSession() {
  const next: { extraction: unknown[] } = { extraction: [] }
  const world = (w: World): World => any({ ...w, modules: { economy: ECON_DATA }, start: { ...w.start, modules: { economy: ECON_START } } })
  const { session: s, fake } = testSession(
    {
      intent: '{"commands":[]}',
      narration: '她照自己的步調過了這段時間。',
      extraction: () => JSON.stringify({ narrativeLine: '過了一段時間', facts: [], commands: next.extraction.splice(0) }),
    },
    [economyModule],
    { world },
  )
  return { s, fake, next }
}

const econ = (s: Session) => any(s.state.modules.economy)
const payButton = (s: Session) => any(s.kernel).panels(moduleCtx(s)).find((p: any) => p.id === 'economy.finance').sections.find((x: any) => x.title === '逾期帳單')?.rows[0].buttons[0]

describe('回到這一輪之前：面板按鈕（付清）', () => {
  it('倒回付清的一輪：帳單與帳戶回到付清前，「付清」又可以按；原分支保留已付清', async () => {
    const { s, fake, next } = econSession()
    await runTurn(s, '過日子', { commands: [{ type: 'wait', params: { minutes: 29 * DAY + 60 - s.state.time, activity: '過日子' } }] })
    next.extraction = [{ type: 'earn', params: { amount: 2000, what: '打工的薪水' } }]
    await runTurn(s, '去打工')
    const button = payButton(s)
    expect(button.label).toBe('付清')
    expect(button.disabled).toBeUndefined()
    const before = snap(s)
    const r = await runStaged(s, '', [{ label: '付清：房租', command: button.command }])
    expect(r.rejected).toEqual([])
    expect(econ(s).bills).toEqual([])
    const paid = snap(s)

    const calls = aiCalls(fake)
    const b = rewindTurn(s)
    expect(aiCalls(fake)).toBe(calls)
    expect(coreOf(s.state)).toEqual(coreOf(before))
    expect(econ(s).bills).toHaveLength(1)
    expect(econ(s).accounts).toEqual(any(before.modules.economy).accounts)
    expect(payButton(s).disabled).toBeUndefined()

    switchBranch(s, b.parentId!)
    expect(coreOf(s.state)).toEqual(coreOf(paid))
    expect(payButton(s)).toBeUndefined()
    eachBranchReplays(s)
  })
})

// ---- 地圖移動（安靜的一輪）與偶遇（魔都迷途的世界包；patch 照 M4-stage 的測試） ----

type Patch = (w: any) => void

const startAt = (locationId: string): Patch => (w) => {
  w.start = { ...w.start, locationId }
}

/** 電梯表一定中、只留一則（vignette：只發生一次；scene：拿掉時段，留冷卻）；其他表不擲 */
const liftOne = (form: 'vignette' | 'scene'): Patch => (w) => {
  const enc = structuredClone(w.modules.encounters)
  for (const t of enc.tables) {
    if ((t.on?.via ?? []).includes('電梯')) {
      t.chance = 1
      const e = t.entries.find((x: any) => (x.form ?? 'vignette') === form && (form === 'scene' || !x.npc))
      const { parts: _p, ...rest } = e
      t.entries = [form === 'vignette' ? { ...rest, once: true } : rest]
    } else t.chance = 0
  }
  w.modules = { ...w.modules, encounters: enc }
}

function stage(...patches: Patch[]) {
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    for (const p of patches) p(x)
    return x
  }
  return testSession({ intent: '{"commands":[]}', narration: '電梯門開了，她走了出去。', extraction: '{"narrativeLine":"搭電梯","facts":[],"commands":[]}' }, lustincity.modules, { world })
}

const met = (st: GameState) => st.events.filter((e) => e.type === 'encounter_happened')

describe('回到這一輪之前：地圖移動', () => {
  it('倒回安靜的一輪：時間、地點、偶遇的「只發生一次」都回到出發前；再走一次照樣遇到，原分支已經用掉', async () => {
    const { session: s, fake } = stage(startAt('fsic_23f'), liftOne('vignette'))
    const before = snap(s)
    const r = await runTravel(s, 'fsic_1f')
    expect(r.quiet).toBe(true)
    expect(s.state.locationId).toBe('fsic_1f')
    expect(met(s.state)).toHaveLength(1)
    expect(Object.keys(any(s.state.modules.encounters).seen)).toHaveLength(1)

    expect(canRewind(s)).toBeNull()
    const b = rewindTurn(s)
    expect(fake.calls).toHaveLength(0)
    expect(coreOf(s.state)).toEqual(coreOf(before))
    expect(s.state.locationId).toBe('fsic_23f')
    expect(s.state.time).toBe(before.time)
    expect(any(s.state.modules.encounters).seen).toEqual({})
    expect(met(s.state)).toHaveLength(0)

    // 新分支：只一次的偶遇還沒發生，再走一次照樣遇到（也還是安靜的一輪）
    const again = await runTravel(s, 'fsic_1f')
    expect(again.quiet).toBe(true)
    expect(met(s.state)).toHaveLength(1)
    // 原分支：已經遇過，再搭電梯（1F → 15F）不會再遇到
    switchBranch(s, b.parentId!)
    const up = await runTravel(s, 'fsic_15f')
    expect(up.brief.facts.join('\n')).toContain('電梯')
    expect(met(s.state)).toHaveLength(1)
    expect(fake.calls).toHaveLength(0)
    eachBranchReplays(s)
    const loaded = saveAndLoad(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
    eachBranchReplays(loaded)
  })

  it('倒回進了偶遇短場景的一輪：場景模式與冷卻回到出發前', async () => {
    const { session: s } = stage(startAt('fsic_23f'), liftOne('scene'))
    const before = snap(s)
    await runTravel(s, 'fsic_1f')
    expect(s.state.scene?.mode).toBe('encounter')
    rewindTurn(s)
    expect(s.state.scene).toEqual(before.scene)
    expect(any(s.state.modules.encounters).seen).toEqual({})
    expect(coreOf(s.state)).toEqual(coreOf(before))
    // 冷卻也回到出發前：再走一次又進短場景
    await runTravel(s, 'fsic_1f')
    expect(s.state.scene?.mode).toBe('encounter')
    expect(swipeState(s).canRejudge).toBe(true)
    eachBranchReplays(s)
  })
})
