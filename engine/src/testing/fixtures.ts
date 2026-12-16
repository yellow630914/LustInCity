// 測試用的模組（測試基礎建設，dev/test-harness.md）：用到 kernel 每一個掛點的最小模組。
// engine 的測試與 ui 的 e2e 測試模式共用；不在任何 WorldDefinition 裡，正式遊戲不會載入。
// 寫新模組時可以照抄：事件定義（摘要、圖示、撤銷）、L1 / L2 指令、驗證與夾值、玩家確認與拒絕的後果、
// tick、prompt 片段、萃取提示、狀態欄、查詢。

import type { GameModule } from '../kernel'

export interface EnergyFixtureState {
  energy: number
  signed: boolean
  /** 拒絕簽約的次數（拒絕的後果由模組決定） */
  declined: number
}

export const ENERGY_FIXTURE_ID = 'test.energy'

const slice = (state: { modules: Record<string, unknown> }) => state.modules[ENERGY_FIXTURE_ID] as EnergyFixtureState
const clamp = (v: number) => Math.max(0, Math.min(100, v))

export const energyFixture: GameModule<EnergyFixtureState> = {
  id: ENERGY_FIXTURE_ID,
  name: '精力（測試）',
  tier: 'common',
  dependencies: ['core.time'],
  initState: () => ({ energy: 80, signed: false, declined: 0 }),
  events: {
    // payload 的 delta 是實際的變化量（resolve 先夾好值），撤銷時反向就能精確還原
    energy_changed: {
      reduce(state, e) {
        const st = slice(state)
        st.energy = clamp(st.energy + Number(e.payload.delta))
      },
      summary: (e) => (Number(e.payload.delta) ? `精力 ${Number(e.payload.delta) > 0 ? '+' : ''}${Number(e.payload.delta)}` : null),
      icon: 'heart',
      undo: (ctx, e) => void ctx.emit('energy_changed', { delta: -Number(e.payload.delta) }),
    },
    contract_signed: {
      reduce: (state) => void (slice(state).signed = true),
      summary: () => '簽下測試合約',
      icon: 'scroll',
    },
    contract_declined: {
      reduce: (state) => void (slice(state).declined += 1),
      summary: () => '對方記下你拒絕了',
      icon: 'frown',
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
        const cur = ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)!.energy
        ctx.emit('energy_changed', { delta: clamp(cur + 20) - cur })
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
        const cur = ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)!.energy
        ctx.emit('energy_changed', { delta: clamp(cur + Number(cmd.params.delta)) - cur })
      },
    },
    {
      type: 'sign_contract',
      tier: 1,
      description: '簽下測試合約',
      params: {},
      validate: (ctx) => (ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)!.signed ? { ok: false, severity: 'reject', reason: '已經簽過了' } : { ok: true }),
      confirm: () => ({ title: '簽署：測試合約', summary: '簽了就不能反悔', consequences: ['每天要上工'] }),
      declined(ctx, _cmd, out) {
        ctx.emit('contract_declined')
        out.facts.push('對方臉色沉了下來')
      },
      resolve(ctx, _cmd, out) {
        ctx.emit('contract_signed')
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
        const cur = ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)!.energy
        const delta = clamp(cur - 2 * hours) - cur
        if (delta) ctx.emit('energy_changed', { delta })
      },
    },
  ],
  prompt: [{ id: 'energy', title: '精力', placement: 'state', tasks: ['narration'], render: (ctx) => `精力 ${ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)?.energy}` }],
  extraction: [{ id: 'energy', text: '主角明顯變累或恢復精神時，用 modify_energy 記下' }],
  status: [{ id: 'energy', title: '身體', render: (ctx) => [{ label: '精力', kind: 'meter', value: ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)!.energy, max: 100 }] }],
  queries: { current: (ctx) => ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)?.energy },
}

/** 測試模式載入的模組 */
export const FIXTURE_MODULES: GameModule[] = [energyFixture]
