// kernel 內建的常駐指令（ADR 0036；審查 M3 的 M-1 (b)）：回答確認（answer）、撤銷（undo）、結束場景（end_scene）
// 不套用模組的驗證規則（GameModule.validators），所以任何模組都擋不住撤銷（INV-13）、結束場景（INV-27）與回答確認（INV-7）。
// 用一個測試模組登記「擋住所有指令」的驗證規則：合理性規則、結構規則、要玩家同意的規則各測一次。

import { describe, expect, it } from 'vitest'
import type { Command } from '../src/core/types'
import { ALWAYS_COMMANDS, Kernel, KernelError, KERNEL_MODULE_ID } from '../src/kernel'
import type { GameModule, ValidationResult } from '../src/kernel/types'
import { CORE_MODULES } from '../src/modules/core'
import { availableActions } from '../src/pipeline/actions'
import { answerCommand, undoChange } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import type { Session } from '../src/pipeline/session'
import { energyFixture, sceneFixture, type EnergyFixtureState } from '../src/testing/fixtures'
import { energy, testSession } from './helpers'

type Mode = 'off' | 'plausibility' | 'structural' | 'ask_player'
const BLOCKED = '全部擋住'
const MODES: { mode: Exclude<Mode, 'off'>; label: string }[] = [
  { mode: 'plausibility', label: '合理性規則' },
  { mode: 'structural', label: '結構規則' },
  { mode: 'ask_player', label: '要玩家同意的規則' },
]

/** 擋住所有指令的測試模組（appliesTo 省略＝全部）。set 切換哪一條規則生效；off 時都放行（先把要撤銷、要回答的東西做出來） */
function blocker() {
  let mode: Mode = 'off'
  const OK: ValidationResult = { ok: true }
  const module: GameModule = {
    id: 'test.block_all',
    name: '全部擋住（測試）',
    tier: 'world',
    validators: [
      { id: 'block_all.plausibility', plausibility: true, check: () => (mode === 'plausibility' ? { ok: false, severity: 'reject', reason: BLOCKED } : OK) },
      { id: 'block_all.structural', check: () => (mode === 'structural' ? { ok: false, severity: 'reject', reason: BLOCKED } : OK) },
      { id: 'block_all.ask', check: () => (mode === 'ask_player' ? { ok: false, severity: 'ask_player', reason: '要你同意' } : OK) },
    ],
  }
  return { module, set: (m: Mode) => void (mode = m) }
}

let n = 0
const cmd = (type: string, params: Record<string, unknown> = {}, source: Command['source'] = 'ui', extra: Partial<Command> = {}): Command => ({ id: `${source}.${type}.${++n}`, type, params, source, tier: 1, ...extra })
const signedOf = (s: Session) => (s.state.modules['test.energy'] as EnergyFixtureState).signed
const declinedOf = (s: Session) => (s.state.modules['test.energy'] as EnergyFixtureState).declined
const ofType = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
/** 判定一批指令（不補環境時間：tick 不會插進來改精力） */
const run = (s: Session, cmds: Command[]) => resolveCommands(s, cmds, { ambient: false })

/** 規則真的在擋：一般的指令被拒絕（要玩家同意的規則：系統送的被拒絕，玩家送的直接執行） */
function expectBlocking(s: Session, mode: Exclude<Mode, 'off'>) {
  if (mode === 'ask_player') expect(run(s, [cmd('modify_energy', { delta: 0 }, 'system')]).rejected).toEqual(['精力變化：主角的重大決定要等玩家開口'])
  else expect(run(s, [cmd('modify_energy', { delta: 0 }, 'intent')]).rejected).toEqual([`精力變化：${BLOCKED}`])
}

describe('ADR 0036：kernel 內建的常駐指令', () => {
  it('ALWAYS_COMMANDS 從 kernel 的公開入口匯出：answer、undo、record_again、end_scene，都是 kernel 內建模組的指令', () => {
    expect([...ALWAYS_COMMANDS].sort()).toEqual(['answer', 'end_scene', 'record_again', 'undo'])
    const { session: s } = testSession({}, [energyFixture])
    const builtin = s.kernel.modules.find((m) => m.id === KERNEL_MODULE_ID)!
    const own = (builtin.commands ?? []).map((c) => c.type)
    for (const type of ALWAYS_COMMANDS) expect(own, type).toContain(type)
  })

  it('驗證規則的 appliesTo 列了常駐指令：建立 kernel 時 KernelError（那條規則不會生效，是寫錯程式）', () => {
    const bad = (appliesTo: string[]): GameModule => ({ id: 'test.bad_rule', name: '寫錯的規則', tier: 'world', validators: [{ id: 'bad', appliesTo, check: () => ({ ok: true }) }] })
    for (const type of ALWAYS_COMMANDS) expect(() => new Kernel([...CORE_MODULES, energyFixture, bad(['rest', type])]), type).toThrow(KernelError)
    expect(() => new Kernel([...CORE_MODULES, energyFixture, bad(['rest', 'undo'])])).toThrow(/bad.*undo/)
    // 沒有指名常駐指令的規則照常登記（appliesTo 省略＝其他全部指令）
    expect(() => new Kernel([...CORE_MODULES, energyFixture, bad(['rest'])])).not.toThrow()
  })

  for (const { mode, label } of MODES) {
    describe(`模組的${label}擋住所有指令時`, () => {
      it('INV-13：AI 提出的變化照樣能撤銷；撤銷不變成重大決定', () => {
        const b = blocker()
        const { session: s } = testSession({}, [energyFixture, b.module])
        const r = run(s, [cmd('modify_energy', { delta: -20 }, 'extraction')])
        expect(energy(s)).toBe(60)
        const changed = r.events.find((e) => e.type === 'energy_changed')!
        b.set(mode)
        expectBlocking(s, mode)

        const u = undoChange(s, changed.id)
        expect(u.ok).toBe(true)
        expect(energy(s)).toBe(80)
        expect(s.state.pending).toEqual([])
        expect(ofType(s, 'undone').map((e) => e.payload.eventId)).toEqual([changed.id])
        // 撤銷自己的檢查照做（ADR 0036：指令自己的 validate 不略過）
        expect(undoChange(s, changed.id).reason).toContain('已經撤銷過了')
      })

      it('INV-27：場景中照樣能結束場景（玩家與引擎的中斷都可以）；結束按鈕不灰掉（試算和送出用同一個驗證，INV-26）', () => {
        const b = blocker()
        const { session: s } = testSession({}, [energyFixture, sceneFixture, b.module])
        const npc = Object.values(s.state.npcs)[0]!.id
        for (const source of ['ui', 'intent', 'system'] as const) {
          b.set('off')
          expect(run(s, [cmd('start_date', { with: npc })]).rejected).toEqual([])
          expect(s.state.scene?.mode).toBe('test_date')
          b.set(mode)
          if (mode !== 'ask_player') expect(run(s, [cmd('date_act', { act: '牽手' }, 'ui')]).rejected).toEqual([`約會的行動：${BLOCKED}`])
          const button = availableActions(s).find((a) => a.id === 'end_scene')!
          expect(button.disabled).toBeUndefined()

          // 系統送的：要玩家同意的規則也不會把它變成「要等玩家開口」
          const out = run(s, [cmd('end_scene', {}, source)])
          expect(out.rejected).toEqual([])
          expect(s.state.scene).toBeUndefined()
          expect(s.state.pending).toEqual([])
          expect(ofType(s, 'scene_ended').at(-1)!.payload.reason).toBe(source === 'system' ? undefined : '玩家停止')
        }
      })

      it('INV-7：確認卡照樣能回答；回答確認後執行的那個指令照樣套用驗證規則（確認時重新驗證）', () => {
        const b = blocker()
        const { session: s } = testSession({}, [energyFixture, b.module])
        const ask = () => {
          b.set('off')
          run(s, [cmd('test_sign_contract', {}, 'intent', { ask: true })])
          expect(s.state.pending).toHaveLength(1)
          const id = s.state.pending[0]!.id
          b.set(mode)
          return id
        }
        const answer = (id: string, a: 'confirm' | 'decline', source: Command['source']) => run(s, [cmd('answer', answerCommand(id, a).params, source)])

        // 拒絕：回答本身不被擋，拒絕的後果照樣發生
        for (const source of ['ui', 'intent'] as const) {
          const out = answer(ask(), 'decline', source)
          expect(out.rejected).toEqual([])
          expect(s.state.pending).toEqual([])
        }
        expect(declinedOf(s)).toBe(2)
        expect(ofType(s, 'declined')).toHaveLength(2)

        // 確認：回答本身不被擋（請求結束）；簽約照樣套用模組的規則
        const out = answer(ask(), 'confirm', 'ui')
        expect(s.state.pending).toEqual([])
        expect(ofType(s, 'confirmed')).toHaveLength(1)
        if (mode === 'ask_player') {
          // 玩家已經確認過，不再問一次
          expect(out.rejected).toEqual([])
          expect(signedOf(s)).toBe(true)
        } else {
          expect(out.rejected).toEqual([`簽約：${BLOCKED}`])
          expect(signedOf(s)).toBe(false)
        }
      })
    })
  }
})
