// kernel 的模組系統（01 章 §3、§6；dev/architecture.md）：用測試專用的模組驗證每一個掛點。

import { describe, expect, it } from 'vitest'
import { emptyResolution, Kernel, KernelError } from '../src/kernel/kernel'
import type { GameModule } from '../src/kernel/types'
import type { Command } from '../src/core/types'
import { CORE_MODULES } from '../src/modules/core'
import { moduleCtx } from '../src/pipeline/session'
import { resolveCommands } from '../src/pipeline/resolve'
import { runTurn } from '../src/pipeline/turn'
import { buildPrompt } from '../src/pipeline/context'
import { testSession } from './helpers'

/** 測試用的「精力」模組：狀態、事件、L1 與 L2 指令、驗證、tick、prompt 片段、萃取提示、狀態欄、查詢 */
interface EnergyState {
  energy: number
}
const energyModule: GameModule<EnergyState> = {
  id: 'test.energy',
  name: '精力',
  tier: 'common',
  dependencies: ['core.time'],
  initState: () => ({ energy: 80 }),
  events: {
    energy_changed(state, e) {
      const st = state.modules['test.energy'] as EnergyState
      st.energy = Math.max(0, Math.min(100, st.energy + Number(e.payload.delta)))
    },
  },
  commands: [
    {
      type: 'rest',
      tier: 1,
      description: '休息，恢復精力',
      params: {},
      resolve(ctx, _cmd, out) {
        ctx.emit('time_advanced', { minutes: 60 })
        ctx.emit('energy_changed', { delta: 20 })
        out.facts.push('休息了一小時')
      },
    },
    {
      type: 'modify_energy',
      tier: 2,
      description: '正文中精力明顯變化時記下',
      params: { delta: '變化量（-30～30）' },
      validate(_ctx, cmd) {
        const d = Number(cmd.params.delta)
        if (!Number.isFinite(d)) return { ok: false, severity: 'reject', reason: '數值無效' }
        if (Math.abs(d) > 30) return { ok: false, severity: 'clamp', reason: '超出單次上限', fixed: { ...cmd, params: { delta: Math.sign(d) * 30 } } }
        return { ok: true }
      },
      resolve(ctx, cmd) {
        ctx.emit('energy_changed', { delta: Number(cmd.params.delta) })
      },
    },
    {
      type: 'sign_contract',
      tier: 1,
      description: '簽約',
      params: {},
      confirm: (_ctx, cmd) => ({ command: cmd, title: '簽署：測試合約', summary: '要玩家確認', consequences: [] }),
      resolve(_ctx, _cmd, out) {
        out.facts.push('簽了約')
      },
    },
  ],
  ticks: [
    {
      id: 'drain',
      interval: 'hour',
      run(ctx, span) {
        const hours = Math.floor(span.to / 60) - Math.floor(span.from / 60)
        ctx.emit('energy_changed', { delta: -2 * hours })
      },
    },
  ],
  prompt: [{ id: 'energy', title: '精力', placement: 'state', tasks: ['narration'], render: (ctx) => `精力 ${ctx.slice<EnergyState>('test.energy')?.energy}` }],
  extraction: [{ id: 'energy', text: '主角明顯變累或恢復精神時，用 modify_energy 記下' }],
  status: [{ id: 'energy', title: '身體', render: (ctx) => [{ label: '精力', kind: 'meter', value: ctx.slice<EnergyState>('test.energy')!.energy, max: 100 }] }],
  queries: { current: (ctx) => ctx.slice<EnergyState>('test.energy')?.energy },
}

const cmd = (type: string, params: Record<string, unknown> = {}, source: Command['source'] = 'ui', id = type): Command => ({ id, type, params, source, tier: 1 })
const energy = (s: { state: { modules: Record<string, unknown> } }) => (s.state.modules['test.energy'] as EnergyState).energy

describe('Kernel：模組的載入', () => {
  it('依 dependencies 排序；缺依賴、循環、重複的事件與指令都拒絕', () => {
    const a: GameModule = { id: 'a', name: 'a', tier: 'common', dependencies: ['b'] }
    const b: GameModule = { id: 'b', name: 'b', tier: 'common' }
    expect(new Kernel([a, b]).modules.map((m) => m.id)).toEqual(['b', 'a'])
    expect(() => new Kernel([a])).toThrow(KernelError)
    expect(() => new Kernel([{ ...a, dependencies: ['c'] }, { id: 'c', name: 'c', tier: 'common', dependencies: ['a'] }])).toThrow(/循環/)
    const ev = (id: string): GameModule => ({ id, name: id, tier: 'common', events: { x: () => {} } })
    expect(() => new Kernel([ev('p'), ev('q')])).toThrow(/同時屬於/)
    expect(() => new Kernel([...CORE_MODULES, { id: 'z', name: 'z', tier: 'world', commands: [{ type: 'move', tier: 1, description: '', params: {}, resolve() {} }] }])).toThrow(/move/)
  })

  it('開局建立模組狀態；舊存檔缺少的模組狀態也補上', () => {
    const { session } = testSession({}, [energyModule])
    expect(energy(session)).toBe(80)
    delete session.state.modules['test.energy']
    session.kernel.ensureState(session.state, session.world)
    expect(energy(session)).toBe(80)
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

  it('來源檢查：L2 指令不能由 UI 發出；未知指令拒絕', () => {
    const { session } = testSession({}, [energyModule])
    const r = resolveCommands(session, [cmd('modify_energy', { delta: 5 }), cmd('fly')], { ambient: false })
    expect(r.rejected).toHaveLength(2)
    expect(energy(session)).toBe(80)
  })

  it('驗證：超出上限的夾值、無效的拒絕', () => {
    const { session } = testSession({}, [energyModule])
    resolveCommands(session, [cmd('modify_energy', { delta: -90 }, 'extraction')], { ambient: false })
    expect(energy(session)).toBe(50)
    const r = resolveCommands(session, [cmd('modify_energy', { delta: 'x' }, 'extraction')], { ambient: false })
    expect(r.rejected[0]).toContain('數值無效')
  })

  it('玩家確認：先擱置，不執行；確認過的 id 才執行', () => {
    const { session } = testSession({}, [energyModule])
    const c = cmd('sign_contract', {}, 'intent', 'c1')
    const r1 = resolveCommands(session, [c], { ambient: false })
    expect(r1.pending[0]?.title).toBe('簽署：測試合約')
    expect(r1.facts).toEqual([])
    const r2 = resolveCommands(session, [c], { ambient: false, confirmed: ['c1'] })
    expect(r2.facts).toEqual(['簽了約'])
  })

  it('tick：跨過整點才跑 hour 的 tick', () => {
    const { session } = testSession({}, [energyModule])
    session.state.time = 9 * 60 + 50
    resolveCommands(session, [cmd('wait', { minutes: 5 })])
    expect(energy(session)).toBe(80)
    resolveCommands(session, [cmd('wait', { minutes: 130 })])
    expect(energy(session)).toBe(74) // 9:55 → 12:05 跨過三個整點
  })

  it('核心模組：move 用名稱也能指定，等待超過上限會被夾值', () => {
    const { session } = testSession({})
    const t0 = session.state.time
    resolveCommands(session, [cmd('wait', { minutes: 5000 })])
    expect(session.state.time).toBe(t0 + 720)
    const dest = Object.values(session.world.locations).find((l) => l.id !== session.state.locationId)!
    const r = resolveCommands(session, [cmd('move', { to: dest.name })])
    expect(session.state.locationId).toBe(dest.id)
    expect(r.events.map((e) => e.type)).toContain('moved')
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
    expect(session.kernel.status(ctx)).toEqual([{ id: 'energy', title: '身體', items: [{ label: '精力', kind: 'meter', value: 80, max: 100 }] }])
    expect(ctx.query('test.energy.current')).toBe(80)
    expect(ctx.query('nope.x')).toBeUndefined()
  })

  it('萃取提出的指令走同一條匯流排：夾值、L1 指令不能由萃取發出', async () => {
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
            { type: 'rest', params: {} },
          ],
        }),
      },
      [energyModule],
    )
    const r = await runTurn(session, '跑腿')
    expect(r.prompts.extraction?.user).toContain('modify_energy')
    expect(r.prompts.extraction?.user).toContain('用 modify_energy 記下')
    expect(energy(session)).toBe(50)
    expect(r.rejected.some((x) => x.includes('rest'))).toBe(true)
    expect(r.record.ownedEventIds.length).toBeGreaterThan(0)
  })

  it('沒有模組提出萃取指令時，萃取 prompt 不出現指令區塊', () => {
    const { session } = testSession({})
    expect(session.kernel.describe('extraction')).toBe('')
    expect(emptyResolution()).toEqual({ facts: [], events: [], rejected: [], pending: [] })
  })
})
