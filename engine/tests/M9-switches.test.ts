// 「這一局」的開關（dev/work/M9-core.md §7；要測的第 9 條）：預設、改、存讀檔、切換版本；沒有登記的 id。

import { describe, expect, it } from 'vitest'
import type { GameModule, ModuleContext } from '../src/kernel/types'
import { runInstant } from '../src/pipeline/changes'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { gameSwitches } from '../src/pipeline/switches'
import { regenerateTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const mod = (id: string, switches: GameModule['switches']): GameModule => ({
  id,
  name: '有開關的模組',
  tier: 'common',
  switches,
  queries: { on: (ctx: ModuleContext, key) => ctx.isOn(key as string) },
})
const M = mod('x.sw', [
  { id: 'x.sw.a', label: '甲', hint: '甲的說明', default: true },
  { id: 'x.sw.b', label: '乙', default: false },
])

const stage = (modules: GameModule[] = [M]) => testSession({ intent: '{"commands":[]}', narration: '過了一會兒。', extraction: '{"narrativeLine":"過了一會兒","facts":[]}' }, modules).session
const on = (s: Session, id: string) => moduleCtx(s).query<boolean>('x.sw.on', id)
const set = (s: Session, id: unknown, v: unknown) => runInstant(s, { type: 'set_switch', params: { id, on: v } })
const stored = (s: Session) => s.state.modules['core.switches']
const count = (s: Session) => s.state.events.filter((e) => e.type === 'switch_set').length

describe('GameModule.switches', () => {
  it('預設；沒有登記的 id 是關；清單給名稱、說明與現在的值', () => {
    const s = stage()
    expect([on(s, 'x.sw.a'), on(s, 'x.sw.b'), on(s, 'x.sw.nope')]).toEqual([true, false, false])
    expect(gameSwitches(s)).toEqual([
      { id: 'x.sw.a', label: '甲', hint: '甲的說明', on: true },
      { id: 'x.sw.b', label: '乙', on: false },
    ])
    expect(stored(s)).toBeUndefined()
    expect(gameSwitches(stage([]))).toEqual([])
  })

  it('改：立刻生效、只存和預設不同的、和現在一樣不發事件', () => {
    const s = stage()
    const { turn, time } = s.state
    expect(set(s, 'x.sw.a', true)).toEqual({ ok: true })
    expect(count(s)).toBe(0)
    expect(set(s, 'x.sw.a', false)).toEqual({ ok: true })
    expect(set(s, 'x.sw.b', true)).toEqual({ ok: true })
    expect([on(s, 'x.sw.a'), on(s, 'x.sw.b')]).toEqual([false, true])
    expect(stored(s)).toEqual({ 'x.sw.a': false, 'x.sw.b': true })
    expect(gameSwitches(s).map((x) => x.on)).toEqual([false, true])
    set(s, 'x.sw.a', true)
    set(s, 'x.sw.b', false)
    expect(stored(s)).toBeUndefined()
    expect([s.state.turn, s.state.time]).toEqual([turn, time])
    eachBranchReplays(s)
  })

  it('沒有登記的 id、不是布林值：拒絕', () => {
    const s = stage()
    expect(set(s, 'x.sw.nope', true).ok).toBe(false)
    expect(set(s, 'x.sw.a', 'false').ok).toBe(false)
    expect(set(s, 'x.sw.a', undefined).ok).toBe(false)
    expect(count(s)).toBe(0)
  })

  it('存讀檔、重生成、切換版本都留著', async () => {
    const s = stage()
    await runTurn(s, '走走')
    set(s, 'x.sw.a', false)
    expect(on(saveAndLoad(s), 'x.sw.a')).toBe(false)
    await regenerateTurn(s)
    expect(on(s, 'x.sw.a')).toBe(false)
    switchVersion(s, turnVersions(s, s.state.turn)[0]!.versionId)
    expect(on(s, 'x.sw.a')).toBe(false)
    eachBranchReplays(s)
  })

  it('兩個模組登記同一個 id 是寫錯程式', () => {
    expect(() => stage([M, mod('x.sw2', [{ id: 'x.sw.a', label: '又一個', default: true }])])).toThrow()
  })

  it('AI 開不了：只開放給介面、不列給 AI', () => {
    const def = stage().kernel.command('set_switch')!
    expect([def.sources, def.instant, def.unlisted]).toEqual([['ui'], true, true])
  })
})
