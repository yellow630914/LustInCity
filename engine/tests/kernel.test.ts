// kernel 的模組系統（01 章 §3、§6；dev/architecture.md）：用測試專用的模組驗證每一個掛點。
// 測試模組在 src/testing/fixtures.ts（energyFixture），寫新模組的測試時可以照抄。

import { describe, expect, it } from 'vitest'
import { emptyResolution, Kernel, KernelError, KERNEL_MODULE_ID } from '../src/kernel/kernel'
import type { GameModule } from '../src/kernel/types'
import type { Command } from '../src/core/types'
import { CORE_MODULES } from '../src/modules/core'
import { moduleCtx } from '../src/pipeline/session'
import { resolveCommands } from '../src/pipeline/resolve'
import { runTurn } from '../src/pipeline/turn'
import { buildPrompt } from '../src/pipeline/context'
import { energyFixture as energyModule } from '../src/testing/fixtures'
import { locationOf, personName } from '../src/pipeline/session'
import { coreOf, eachBranchReplays, energy, saveAndLoad, testSession } from './helpers'

const cmd = (type: string, params: Record<string, unknown> = {}, source: Command['source'] = 'ui', id = type): Command => ({ id, type, params, source, tier: 1 })

describe('Kernel：模組的載入', () => {
  it('依 dependencies 排序；缺依賴、循環、重複的事件與指令都拒絕', () => {
    const a: GameModule = { id: 'a', name: 'a', tier: 'common', dependencies: ['b'] }
    const b: GameModule = { id: 'b', name: 'b', tier: 'common' }
    expect(new Kernel([a, b]).modules.map((m) => m.id)).toEqual([KERNEL_MODULE_ID, 'b', 'a'])
    expect(() => new Kernel([a])).toThrow(KernelError)
    expect(() => new Kernel([{ ...a, dependencies: ['c'] }, { id: 'c', name: 'c', tier: 'common', dependencies: ['a'] }])).toThrow(/循環/)
    const ev = (id: string): GameModule => ({ id, name: id, tier: 'common', events: { x: () => {} } })
    expect(() => new Kernel([ev('p'), ev('q')])).toThrow(/同時屬於/)
    expect(() => new Kernel([...CORE_MODULES, { id: 'z', name: 'z', tier: 'world', commands: [{ type: 'move', tier: 1, description: '', params: {}, resolve() {} }] }])).toThrow(/move/)
    // kernel 內建的事件與指令也不能被模組搶走
    expect(() => new Kernel([{ id: 'y', name: 'y', tier: 'common', events: { declined: () => {} } }])).toThrow(/declined/)
    expect(() => new Kernel([{ id: KERNEL_MODULE_ID, name: 'x', tier: 'common' }])).toThrow(/重複/)
  })

  it('開局建立模組狀態；舊存檔缺少的模組狀態與欄位也補上', () => {
    const { session } = testSession({}, [energyModule])
    expect(energy(session)).toBe(80)
    delete session.state.modules['test.energy']
    const old = session.state as unknown as Record<string, unknown>
    delete old.pending
    delete old.branchId
    session.kernel.ensureState(session.state, session.world)
    expect(energy(session)).toBe(80)
    expect(session.state.pending).toEqual([])
    expect(session.state.branchId).toBe('main')
  })
})

describe('Kernel：指令匯流排', () => {
  it('L1 指令由 UI 發出，事件經 reducer 改變狀態，事件日誌可重播', () => {
    const { session } = testSession({}, [energyModule])
    const base = structuredClone(session.state)
    const t0 = session.state.time
    const r = resolveCommands(session, [cmd('rest')], { ambient: false })
    expect(r.facts).toContain('休息了一小時')
    expect(session.state.time).toBe(t0 + 60)
    const replayed = session.kernel.replay(base, session.state.events)
    expect(replayed.time).toBe(session.state.time)
    expect(energy({ state: replayed })).toBe(energy(session))
  })

  it('INV-6：來源檢查，L2 指令不能由 UI 發出；未知指令拒絕；非介面的拒絕記成事件；拒絕原因是給人看的文字', () => {
    const { session } = testSession({}, [energyModule])
    const r = resolveCommands(session, [cmd('modify_energy', { delta: 5 }), cmd('fly')], { ambient: false })
    // 遊戲裡沒有的指令也寫成「行動名稱：理由」，名稱是「這個行動」（不出現指令 id；P-12）
    expect(r.rejected).toEqual(['精力變化：不能從畫面上直接操作', '這個行動：遊戲裡沒有對應的規則'])
    expect(energy(session)).toBe(80)
    // 介面自己的拒絕直接回傳，不寫日誌
    expect(session.state.events.filter((e) => e.type === 'command_rejected')).toHaveLength(0)
    resolveCommands(session, [cmd('fly', {}, 'extraction', 'x1')], { ambient: false })
    const logged = session.state.events.filter((e) => e.type === 'command_rejected')
    expect(logged).toHaveLength(1)
    expect(logged[0]!.summary).toBe('這個行動：遊戲裡沒有對應的規則')
    expect(logged[0]!.source).toBe('extraction')
    // 指令 id 還留在 payload（除錯用），只是不出現在給人看的文字
    expect(logged[0]!.payload).toMatchObject({ type: 'fly', source: 'extraction' })
  })

  it('INV-6：預設來源——萃取可以用 L1 / L2 / L3；判定類（judged）的行動不行；萃取的同步指令只開放給萃取', () => {
    const { session } = testSession({}, [energyModule])
    const k = session.kernel
    const src = (type: string) => k.sourcesOf(k.command(type)!)
    expect(src('rest')).toEqual(['ui', 'intent', 'extraction', 'system', 'director'])
    expect(src('modify_energy')).toEqual(['intent', 'extraction', 'system', 'director'])
    expect(src('try_luck')).not.toContain('extraction')
    expect(src('move')).not.toContain('extraction')
    expect(src('wait')).not.toContain('extraction')
    expect(src('arrive')).toEqual(['extraction'])
    expect(src('advance_time')).toEqual(['extraction'])
    expect(src('answer')).toEqual(['ui', 'intent'])
    expect(src('undo')).toEqual(['ui'])
    const r = resolveCommands(session, [cmd('arrive', { to: '別處' }, 'intent', 'i1'), cmd('undo', { eventId: 'ev1' }, 'intent', 'i2')], { ambient: false })
    expect(r.rejected).toEqual(['地點：只用來記錄正文寫出的結果', '撤銷：只能由玩家在畫面上操作'])
  })

  it('驗證：只夾在值域（精力 0–100，一次變多少不擋，ADR 0021）、無效的拒絕', () => {
    const { session } = testSession({}, [energyModule])
    resolveCommands(session, [cmd('modify_energy', { delta: -50 }, 'extraction')], { ambient: false })
    expect(energy(session)).toBe(30)
    resolveCommands(session, [cmd('modify_energy', { delta: -90 }, 'extraction')], { ambient: false })
    expect(energy(session)).toBe(0)
    expect(session.state.events.filter((e) => e.type === 'energy_changed').map((e) => e.payload.delta)).toEqual([-50, -30])
    const r = resolveCommands(session, [cmd('modify_energy', { delta: 'x' }, 'extraction')], { ambient: false })
    expect(r.rejected[0]).toContain('數值無效')
  })

  it('INV-7：主角的重大決定依來源處理——介面與玩家的話直接執行、含糊時問、萃取照記（ADR 0068）、系統與導演拒絕', () => {
    const run = (c: Command) => {
      const { session } = testSession({}, [energyModule])
      const r = resolveCommands(session, [c], { ambient: false })
      return { session, r, signed: (session.state.modules['test.energy'] as { signed: boolean }).signed, types: session.state.events.map((e) => e.type) }
    }
    expect(run(cmd('test_sign_contract', {}, 'ui')).signed).toBe(true)
    expect(run(cmd('test_sign_contract', {}, 'intent')).signed).toBe(true)
    const asked = run({ ...cmd('test_sign_contract', {}, 'intent'), ask: true })
    expect(asked.signed).toBe(false)
    expect(asked.r.pending[0]?.title).toBe('簽署：測試合約')
    expect(asked.session.state.pending).toHaveLength(1)
    // ask 只對重大決定有作用
    expect(run({ ...cmd('rest', {}, 'intent'), ask: true }).r.facts).toEqual(['休息了一小時'])
    const ex = run(cmd('test_sign_contract', {}, 'extraction'))
    expect(ex.signed).toBe(true)
    expect(ex.types).not.toContain('decision_unrecorded')
    expect(ex.session.state.pending).toEqual([])
    for (const source of ['system', 'director'] as const) {
      const sys = run(cmd('test_sign_contract', {}, source))
      expect(sys.signed).toBe(false)
      expect(sys.r.rejected).toEqual(['簽署：測試合約：主角的重大決定要等玩家開口'])
    }
  })

  it('tick：跨過整點才跑 hour 的 tick；tick 的事件記在 system 帳上', () => {
    const { session } = testSession({}, [energyModule])
    session.state.time = 9 * 60 + 50
    resolveCommands(session, [cmd('wait', { minutes: 5 })])
    expect(energy(session)).toBe(80)
    resolveCommands(session, [cmd('wait', { minutes: 130 })])
    expect(energy(session)).toBe(74) // 9:55 → 12:05 跨過三個整點
    expect(session.state.events.filter((e) => e.type === 'energy_changed').every((e) => e.source === 'system')).toBe(true)
  })

  it('核心模組：move 用名稱也能指定；等待不設故事上的上限（ADR 0021）', () => {
    const { session } = testSession({})
    const t0 = session.state.time
    resolveCommands(session, [cmd('wait', { minutes: 5000 })])
    expect(session.state.time).toBe(t0 + 5000)
    const dest = Object.values(session.world.locations).find((l) => l.id !== session.state.locationId)!
    const r = resolveCommands(session, [cmd('move', { to: dest.name })])
    expect(session.state.locationId).toBe(dest.id)
    expect(r.events.map((e) => e.type)).toContain('moved')
    // 事件帶著摘要、分支與原因
    const moved = r.events.find((e) => e.type === 'moved')!
    expect(moved.summary).toBe(`來到${dest.name}`)
    expect(moved.branchId).toBe('main')
    expect(moved.causedBy).toBe('move')
    expect(moved.source).toBe('ui')
  })
})

describe('Kernel：事件', () => {
  it('INV-12：事件 payload 不可變；reducer 不能把 payload 物件直接放進狀態', () => {
    const { session } = testSession({}, [energyModule])
    const e = session.kernel.emit(session, 'npc_created', { npc: { id: 'n1', name: '甲', age: 30, description: '', facts: [], origin: 'narrative' } })
    expect(Object.isFrozen(e.payload)).toBe(true)
    expect(() => ((e.payload.npc as { name: string }).name = '乙')).toThrow()
    // core.people 的 reducer 複製了 payload：之後改狀態不受影響、也不會改到日誌
    session.kernel.emit(session, 'npc_noted', { npcId: 'n1', note: '喜歡咖啡' })
    expect(session.state.npcs.n1!.facts.map((f) => f.text)).toEqual(['喜歡咖啡'])
    expect((e.payload.npc as { facts: unknown[] }).facts).toEqual([])

    const bad: GameModule = { id: 'bad', name: 'bad', tier: 'common', initState: () => ({ list: [] as string[] }), events: { put: (state, ev) => void (state.modules.bad = ev.payload.obj), poke: (state) => void (state.modules.bad as { list: string[] }).list.push('x') } }
    const { session: s2 } = testSession({}, [bad])
    s2.kernel.emit(s2, 'put', { obj: { list: [] } })
    expect(() => s2.kernel.emit(s2, 'poke')).toThrow()
  })
})

describe('Kernel：給 AI 與介面的內容', () => {
  it('prompt 片段只進指定的任務；可前往由 core.space 提供給意圖解析', () => {
    const { session } = testSession({}, [energyModule])
    const nar = buildPrompt(session, { task: 'narration', input: [], scanText: '' })
    const intent = buildPrompt(session, { task: 'intent', input: [], scanText: '' })
    expect(nar.user).toContain('精力 80')
    expect(intent.user).not.toContain('精力 80')
    expect(intent.user).toContain('可前往')
    expect(nar.user).not.toContain('可前往')
  })

  it('狀態欄與查詢', () => {
    const { session } = testSession({}, [energyModule])
    const ctx = moduleCtx(session)
    // 只比對測試模組的面板：世界包有沒有曆法（行事曆面板）不影響這個測試
    // 沒有指定分頁的群組放在預設分頁（ADR 0035）
    expect(session.kernel.status(ctx).find((g) => g.id === 'energy')).toEqual({ id: 'energy', title: '身體', tab: 'other', items: [{ label: '精力', kind: 'meter', value: 80, max: 100 }] })
    expect(ctx.query('test.energy.current')).toBe(80)
    expect(ctx.query('nope.x')).toBeUndefined()
  })

  it('萃取提出的指令走同一條匯流排：結構的夾值照做；L1 行動也能記錄；判定類的行動（擲骰）不記錄', async () => {
    const { session } = testSession(
      {
        intent: '{"commands":[]}',
        narration: '你在走廊裡跑了好幾趟，腿都軟了。',
        extraction: JSON.stringify({
          narrativeLine: '跑了好幾趟',
          characters: [],
          facts: [],
          commands: [
            { type: 'modify_energy', params: { delta: -50 } },
            { type: 'try_luck', params: {} },
          ],
        }),
      },
      [energyModule],
    )
    const r = await runTurn(session, '跑腿')
    expect(r.prompts.extraction?.user).toContain('modify_energy')
    expect(r.prompts.extraction?.user).toContain('用 modify_energy 記下')
    // 判定類的行動不列給萃取
    expect(r.prompts.extraction?.user).not.toContain('try_luck')
    expect(energy(session)).toBe(30)
    expect(r.rejected).toEqual(['碰運氣：結果要在寫正文之前由遊戲判定，正文寫的結果沒有記錄'])
    expect(session.state.events.some((e) => e.type === 'luck_rolled')).toBe(false)
    expect(r.record.ownedEventIds.length).toBeGreaterThan(0)
    // L1 行動（休息）照正文記錄
    resolveCommands(session, [cmd('rest', {}, 'extraction', 'x9')], { ambient: false })
    // +20，再過一小時的消耗 -2
    expect(energy(session)).toBe(48)
  })

  it('INV-20：萃取只做結構檢查：合理性檢查（plausibility）只看寫正文之前的指令；結構規則所有來源都看', () => {
    const gate: GameModule = {
      id: 'test.gate',
      name: '門禁',
      tier: 'world',
      dependencies: ['test.energy'],
      commands: [
        {
          type: 'enter_vip',
          tier: 1,
          label: '進 VIP 室',
          description: '進 VIP 室',
          params: {},
          plausibility: () => ({ ok: false, severity: 'reject', reason: '沒有門卡' }),
          resolve: (_ctx, _c, out) => void out.facts.push('進了 VIP 室'),
        },
      ],
      validators: [
        { id: 'curfew', appliesTo: ['rest'], plausibility: true, check: () => ({ ok: false, severity: 'reject', reason: '現在不能休息' }) },
        { id: 'shape', appliesTo: ['rest', 'enter_vip'], check: (_ctx, c) => (c.params.bad ? { ok: false, severity: 'reject', reason: '格式不對' } : { ok: true }) },
      ],
    }
    const { session } = testSession({}, [energyModule, gate])
    const before = resolveCommands(session, [cmd('enter_vip', {}, 'intent', 'a'), cmd('rest', {}, 'intent', 'b')], { ambient: false })
    expect(before.rejected).toEqual(['進 VIP 室：沒有門卡', '休息：現在不能休息'])
    const after = resolveCommands(session, [cmd('enter_vip', {}, 'extraction', 'c'), cmd('rest', {}, 'extraction', 'd'), cmd('rest', { bad: 1 }, 'extraction', 'e')], { ambient: false })
    expect(after.facts).toEqual(['進了 VIP 室', '休息了一小時'])
    expect(after.rejected).toEqual(['休息：格式不對'])
  })

  it('INV-20：萃取的指令裡擲骰：那個指令不記錄（不會讓整輪失敗）；寫正文之前照常擲', () => {
    const dice: GameModule = {
      id: 'test.dice',
      name: '骰子',
      tier: 'common',
      events: { rolled: { reduce: () => {}, summary: (e) => `擲出 ${Number(e.payload.n)}` } },
      // 忘了標 judged 的擲骰行動
      commands: [{ type: 'roll', tier: 1, label: '擲骰', description: '擲骰', params: {}, resolve: (ctx) => void ctx.emit('rolled', { n: ctx.rng.int(1, 6) }) }],
    }
    const { session } = testSession({}, [dice])
    const r = resolveCommands(session, [cmd('roll', {}, 'extraction', 'x')], { ambient: false })
    expect(r.rejected).toEqual(['擲骰：結果要在寫正文之前由遊戲判定，正文寫的結果沒有記錄'])
    expect(session.state.events.some((e) => e.type === 'rolled')).toBe(false)
    expect(resolveCommands(session, [cmd('roll', {}, 'intent', 'i')], { ambient: false }).events.some((e) => e.type === 'rolled')).toBe(true)
  })

  it('只載入核心模組時，萃取可用的指令只有核心的行事曆、地點標籤與身體的改變；介面專用的指令不出現', () => {
    const { session } = testSession({})
    const lines = session.kernel.describe('extraction').split('\n').map((l) => l.split('：')[0])
    // tag_location（L2，ADR 0038 §3）：萃取可以照正文標記地點是什麼樣的地方
    // note_body_change（ADR 0048）：只有萃取能用
    expect(lines).toEqual(['- add_calendar_entry', '- cancel_calendar_entry', '- tag_location', '- note_body_change'])
    expect(session.kernel.describe('intent')).not.toContain('answer')
    expect(session.kernel.describe('intent')).not.toContain('undo')
    expect(emptyResolution()).toEqual({ facts: [], events: [], rejected: [], pending: [], hooks: [] })
  })
})

// ---- 被拒絕＝沒有發生（01 章 §3.4、ADR 0016）：resolve 進行到一半才被拒絕時，退回這個指令已經造成的一切 ----

interface ProbeState {
  half: number
  list: string[]
  heard: number
  followed: number
  extra?: { at: number }
}
const PROBE = 'test.probe'
const probeOf = (st: { modules: Record<string, unknown> }) => st.modules[PROBE] as ProbeState

/**
 * 忘了標 judged、先寫一部分結果才擲骰的模組（審查 M-1 的重現）：發事件（改模組狀態、加新欄位、往陣列加東西）、
 * 寫事實與鉤子、送後續指令、被別的訂閱聽到，最後才擲骰。另有一個先發事件才進入要玩家開口的場景模式的指令。
 */
const probeModule: GameModule<ProbeState> = {
  id: PROBE,
  name: '半套',
  tier: 'common',
  initState: () => ({ half: 0, list: ['原本'], heard: 0, followed: 0 }),
  events: {
    probe_half: {
      reduce(state) {
        const p = probeOf(state)
        p.half += 1
        p.list.push('半套')
        p.extra = { at: state.time }
        state.facts.push('半套的事實（直接寫進狀態）')
      },
      summary: () => '半套的結果',
      icon: 'warning',
    },
    probe_heard: (state) => void (probeOf(state).heard += 1),
    probe_followed: (state) => void (probeOf(state).followed += 1),
    probe_roll: () => {},
  },
  commands: [
    {
      type: 'probe_cmd',
      tier: 1,
      label: '試探',
      description: '試探一下',
      params: {},
      resolve(ctx, _cmd, out) {
        ctx.emit('probe_half')
        ctx.emit('time_advanced', { minutes: 30 })
        out.facts.push('半套的事實')
        out.hooks.push({ ai: '半套的鉤子', player: '半套' })
        ctx.dispatch('probe_follow')
        ctx.emit('probe_roll', { r: ctx.rng.int(1, 6) })
      },
    },
    { type: 'probe_follow', tier: 1, label: '跟著做', description: '後續', params: {}, sources: ['system'], unlisted: true, resolve: (ctx) => void ctx.emit('probe_followed') },
    {
      type: 'probe_talk',
      tier: 1,
      label: '閒聊',
      description: '開始閒聊',
      params: {},
      sources: ['ui', 'intent', 'system'],
      // 先發事件才進入模式（ADR 0014 建議反過來寫；這裡故意寫錯，驗證 kernel 兜得住）
      resolve(ctx, _cmd, out) {
        ctx.emit('probe_half')
        out.facts.push('半套的事實')
        ctx.scene.enter('probe_chat')
      },
    },
  ],
  subscribe: [{ id: 'probe.hear', events: ['probe_half'], run: (ctx) => void ctx.emit('probe_heard') }],
  scenes: [{ id: 'probe_chat', label: '閒聊', enter: 'player' }],
}

const ROLLED = '試探：結果要在寫正文之前由遊戲判定，正文寫的結果沒有記錄'

describe('Kernel：被拒絕的指令不留下半套結果（ADR 0016）', () => {
  it('INV-29、INV-20：萃取的指令先發事件、寫事實、送後續指令再擲骰：整個指令退回，只留 command_rejected；本輪變化只有「沒有記錄」；重播一致', async () => {
    const extraction = JSON.stringify({ narrativeLine: '試探了一下', facts: [], commands: [{ type: 'probe_cmd' }] })
    const { session: s } = testSession({ intent: '{"commands":[]}', narration: '你停下腳步，試探地看了對方一眼。'.repeat(3), extraction }, [probeModule])
    const base = structuredClone(s.state)
    const slice = probeOf(s.state)
    const list = slice.list
    const before = structuredClone(slice)
    const r = await runTurn(s, '試探')
    const types = s.state.events.filter((e) => e.turn === r.turn).map((e) => e.type)
    expect(types.slice(types.indexOf('extraction_parsed'))).toEqual(['extraction_parsed', 'command_rejected', 'record_written'])
    // 模組狀態整個退回，物件參照不變（外面拿著參照的程式讀到的是原本的內容）
    expect(probeOf(s.state)).toBe(slice)
    expect(slice.list).toBe(list)
    expect(slice).toEqual(before)
    expect(s.state.facts.some((f) => f.includes('半套'))).toBe(false)
    // 事實、鉤子、後續指令、訂閱都沒有留下
    expect(r.rejected).toContain(ROLLED)
    expect(r.record.facts.some((f) => f.includes('半套'))).toBe(false)
    expect(r.record.text).not.toContain('半套')
    expect(r.changes.filter((c) => c.text.includes('半套'))).toEqual([])
    expect(r.changes.filter((c) => c.kind === 'rejected').map((c) => c.text)).toEqual([`沒有記錄：${ROLLED}`])
    // 序號也退回：被拒絕的那一行接在萃取之後
    const ex = s.state.events.find((e) => e.type === 'extraction_parsed' && e.turn === r.turn)!
    expect(s.state.events.find((e) => e.type === 'command_rejected' && e.turn === r.turn)!.seq).toBe(ex.seq + 1)
    expect(s.state.nextSeq).toBe(s.state.events.at(-1)!.seq + 1)
    // 重播一致：從開局、每個分支、存讀檔之後
    expect(coreOf(s.kernel.replay(base, s.state.events))).toEqual(coreOf(s.state))
    eachBranchReplays(s)
    expect(coreOf(saveAndLoad(s).state)).toEqual(coreOf(s.state))
  })

  it('同一個指令寫正文之前照常執行（擲骰、事件、事實、後續指令、訂閱都在）', () => {
    const { session: s } = testSession({}, [probeModule])
    const r = resolveCommands(s, [cmd('probe_cmd', {}, 'intent', 'i1')], { ambient: false })
    expect(r.rejected).toEqual([])
    expect(r.facts).toEqual(['半套的事實'])
    expect(r.hooks).toEqual([{ ai: '半套的鉤子', player: '半套' }])
    expect(probeOf(s.state)).toMatchObject({ half: 1, heard: 1, followed: 1, list: ['原本', '半套'] })
    expect(r.events.map((e) => e.type)).toEqual(expect.arrayContaining(['probe_half', 'probe_roll', 'probe_heard', 'probe_followed']))
  })

  it('INV-29：場景模式不讓進入（SceneError）時，進入之前發的事件與寫的事實一起退回；前後的指令不受影響；重播一致', () => {
    const { session: s } = testSession({}, [probeModule, energyModule])
    const base = structuredClone(s.state)
    const before = structuredClone(probeOf(s.state))
    const t0 = s.state.time
    // 系統提出：要玩家開口的模式進不去
    const r = resolveCommands(s, [cmd('rest', {}, 'system', 's0'), cmd('probe_talk', {}, 'system', 's1'), cmd('rest', {}, 'system', 's2')], { ambient: false })
    expect(r.rejected).toEqual(['閒聊：進入閒聊要等玩家開口'])
    expect(r.facts).toEqual(['休息了一小時', '休息了一小時'])
    expect(probeOf(s.state)).toEqual(before)
    expect(s.state.scene).toBeUndefined()
    expect(s.state.time).toBe(t0 + 120)
    const types = r.events.map((e) => e.type)
    expect(types).not.toContain('probe_half')
    expect(types).not.toContain('probe_heard')
    expect(types.filter((t) => t === 'command_rejected')).toHaveLength(1)
    // 玩家自己說的：照常進入
    const ok = resolveCommands(s, [cmd('probe_talk', {}, 'intent', 'i1')], { ambient: false })
    expect(ok.rejected).toEqual([])
    expect(s.state.scene?.mode).toBe('probe_chat')
    expect(probeOf(s.state)).toMatchObject({ half: 1, heard: 1 })
    expect(coreOf(s.kernel.replay(base, s.state.events))).toEqual(coreOf(s.state))
  })
})

describe('Kernel：kernel 要用的模組能力（ADR 0017）', () => {
  it('地點的定義與人物的名稱由模組提供（只認 id）；沒有提供者時退回世界包的資料與 id', () => {
    const { session: s } = testSession({})
    const ctx = moduleCtx(s)
    const here = s.state.locationId
    expect(s.kernel.locationOf(ctx, here)).toEqual(locationOf(s, here))
    expect(s.kernel.locationOf(ctx, here)?.id).toBe(here)
    // 只認 id：名稱不算
    expect(s.kernel.locationOf(ctx, s.world.locations[here]!.name)).toBeUndefined()
    const npc = Object.keys(s.state.npcs)[0]!
    expect(s.kernel.personLabel(ctx, npc)).toBe(s.state.npcs[npc]!.name)
    expect(personName(s, npc)).toBe(s.state.npcs[npc]!.name)
    expect(s.kernel.personLabel(ctx, s.state.protagonist.id)).toBe(s.state.protagonist.name)
    expect(s.kernel.personLabel(ctx, 'nobody')).toBe('nobody')

    // 沒有任何模組提供（只有 kernel 內建模組）：世界包的地點、人物的名字、id
    const bare = new Kernel([])
    expect(bare.locationOf(ctx, here)).toBe(s.world.locations[here])
    expect(bare.personLabel(ctx, npc)).toBe(s.state.npcs[npc]!.name)
    expect(bare.personLabel(ctx, 'nobody')).toBe('nobody')
  })

  it('一項能力只能有一個提供者', () => {
    const other: GameModule = { id: 'x.places', name: 'x', tier: 'common', services: { locationDef: () => undefined } }
    expect(() => new Kernel([...CORE_MODULES, other])).toThrow(/能力「locationDef」同時由「core.space」與「x.places」提供/)
  })
})
