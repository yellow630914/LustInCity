// 地點動作（01 章 §3.2、§6；04 章 §3.1；ADR 0013）：模組登記按鈕；引擎算顯示條件與灰掉的理由；
// 按下按鈕送 L1 指令（來源 ui），不經意圖解析。附錄 C 階段 1 的驗證：介面按鈕和正文都能扣精力。

import { describe, expect, it } from 'vitest'
import { Kernel, KernelError } from '../src/kernel/kernel'
import type { GameModule } from '../src/kernel/types'
import { CORE_MODULES } from '../src/modules/core'
import { availableActions, runAction } from '../src/pipeline/actions'
import { resolveCommands } from '../src/pipeline/resolve'
import { rejudgeTurn, regenerateTurn, runTurn } from '../src/pipeline/turn'
import { energyFixture, ENERGY_FIXTURE_ID, WORK_COST, WORK_MINUTES, type EnergyFixtureState } from '../src/testing/fixtures'
import { inSequence } from '../src/ai/fake'
import type { World } from '../src/world/types'
import { coreOf, eachBranchReplays, energy, saveAndLoad, testSession } from './helpers'

const NONE = '{"commands":[]}'
const BODY = '你換好衣服出門，到了該去的地方。'.repeat(4)
const setEnergy = (s: { state: { modules: Record<string, unknown> } }, v: number) => void ((s.state.modules[ENERGY_FIXTURE_ID] as EnergyFixtureState).energy = v)
const ids = (s: Parameters<typeof availableActions>[0]) => availableActions(s).map((a) => a.id)

/** 一個只在列了它的地點出現的按鈕（at: listed），和一個自己決定灰不灰的按鈕（blocked） */
const desk: GameModule<{ used: number }> = {
  id: 'x.desk',
  name: '書桌',
  tier: 'common',
  initState: () => ({ used: 0 }),
  events: { desk_used: (st) => void ((st.modules['x.desk'] as { used: number }).used += 1) },
  commands: [
    {
      type: 'use_desk',
      tier: 1,
      label: '讀書',
      description: '在書桌前讀書',
      params: { minutes: '分鐘' },
      resolve(ctx, cmd, out) {
        ctx.emit('desk_used')
        ctx.emit('time_advanced', { minutes: Number(cmd.params.minutes) || 30 })
        out.facts.push('讀了一會兒書')
      },
    },
  ],
  actions: [
    { id: 'x.desk.study', label: (ctx) => `讀書（第 ${(ctx.slice<{ used: number }>('x.desk')?.used ?? 0) + 1} 次）`, command: 'use_desk', params: { minutes: 45 }, at: 'listed', order: 5 },
    { id: 'x.desk.late', label: '熬夜', command: 'use_desk', params: { minutes: 120 }, order: 6, blocked: (ctx) => (ctx.state.time % 1440 < 20 * 60 ? '還沒到晚上' : null) },
    { id: 'x.desk.hidden', label: '隱藏', command: 'use_desk', when: () => false },
  ],
}

/** 開局地點列出 x.desk.study */
const listedAtStart = (w: World): World => {
  const start = w.start!.locationId
  return { ...w, locations: { ...w.locations, [start]: { ...w.locations[start]!, actions: ['x.desk.study'] } } }
}

describe('按鈕的清單：顯示條件、地點、順序', () => {
  it('依 order 排序；at: listed 只在地點列了它時出現；when 不成立的不出現；沒有進行中的場景時沒有「結束場景」', () => {
    const { session: s } = testSession({}, [energyFixture, desk], { world: listedAtStart })
    expect(ids(s)).toEqual(['x.desk.study', 'x.desk.late', 'test.rest', 'test.work'])
    const other = Object.keys(s.world.locations).find((id) => id !== s.state.locationId)!
    s.state.locationId = other
    expect(ids(s)).toEqual(['x.desk.late', 'test.rest', 'test.work'])
  })

  it('按鈕帶著要送的指令、提示與圖示；標籤可以由狀態決定；算清單不改狀態', () => {
    const { session: s } = testSession({}, [energyFixture, desk], { world: listedAtStart })
    const before = structuredClone(s.state)
    const list = availableActions(s)
    expect(list[0]).toEqual({ id: 'x.desk.study', module: 'x.desk', label: '讀書（第 1 次）', command: { type: 'use_desk', params: { minutes: 45 } } })
    expect(list.find((a) => a.id === 'test.work')).toEqual({
      id: 'test.work',
      module: ENERGY_FIXTURE_ID,
      label: '上班',
      hint: `花 ${WORK_MINUTES / 60} 小時，精力 −${WORK_COST}`,
      icon: 'briefcase',
      command: { type: 'work', params: {} },
    })
    expect(s.state).toEqual(before)
  })

  it('不能按的按鈕附上給人看的理由：模組的 blocked，或用指令的驗證試算（精力不夠）', () => {
    const { session: s } = testSession({}, [energyFixture, desk])
    s.state.time = 9 * 60
    expect(availableActions(s).find((a) => a.id === 'x.desk.late')!.disabled).toBe('還沒到晚上')
    expect(availableActions(s).find((a) => a.id === 'test.work')!.disabled).toBeUndefined()
    setEnergy(s, WORK_COST - 1)
    expect(availableActions(s).find((a) => a.id === 'test.work')!.disabled).toBe('精力不夠')
    s.state.time = 21 * 60
    expect(availableActions(s).find((a) => a.id === 'x.desk.late')!.disabled).toBeUndefined()
  })

  it('INV-26：按鈕上的字和指令的名稱不同時，灰掉的理由就是真的送出時被拒絕的理由；按下去的錯誤就是送出時被拒絕的那一行', async () => {
    interface Shift {
      tired: boolean
    }
    const shift: GameModule<Shift> = {
      id: 'x.shift',
      name: '值班',
      tier: 'common',
      initState: () => ({ tired: true }),
      events: { shift_done: () => {} },
      commands: [
        {
          type: 'shift',
          tier: 1,
          label: '值班',
          description: '值一次班',
          params: {},
          // 結構檢查與合理性各擋一種情形：兩條路的理由都要一致
          validate: (_ctx, c) => (c.params.slot === 'bad' ? { ok: false, severity: 'reject', reason: '沒有這個班' } : { ok: true }),
          plausibility: (ctx) => (ctx.slice<Shift>('x.shift')!.tired ? { ok: false, severity: 'reject', reason: '太累了，撐不住' } : { ok: true }),
          resolve: (ctx, _c, out) => {
            ctx.emit('shift_done')
            out.facts.push('值了一次班')
          },
        },
      ],
      actions: [
        { id: 'x.shift.overtime', label: '加班到晚上', command: 'shift', params: { slot: 'night' } },
        { id: 'x.shift.ghost', label: '代別人的班', command: 'shift', params: { slot: 'bad' } },
      ],
    }
    const { session: s, fake } = testSession({ narration: BODY, extraction: '{}' }, [shift])
    const before = structuredClone(s.state)
    for (const id of ['x.shift.overtime', 'x.shift.ghost']) {
      const a = availableActions(s).find((x) => x.id === id)!
      expect(a.disabled).toBeTruthy()
      // 真的送出同一個指令（來源 ui，不經按鈕的檢查）：被拒絕的那一行是「指令的名稱：理由」
      const sent = resolveCommands(s, [{ id: `u-${id}`, type: a.command.type, params: a.command.params, source: 'ui', tier: 1 }], { ambient: false })
      expect(sent.rejected).toEqual([`值班：${a.disabled}`])
      expect(s.kernel.rejectionText(a.command.type, a.disabled!)).toBe(sent.rejected[0])
      // 按下灰掉的按鈕：錯誤就是那一行（行動名稱是指令的，不是按鈕上的字），不開始這一輪
      await expect(runAction(s, id)).rejects.toThrow(new Error(sent.rejected[0]))
    }
    expect(availableActions(s).find((x) => x.id === 'x.shift.overtime')!.disabled).toBe('太累了，撐不住')
    expect(availableActions(s).find((x) => x.id === 'x.shift.ghost')!.disabled).toBe('沒有這個班')
    expect(s.state).toEqual(before)
    expect(fake.calls).toHaveLength(0)
  })

  it('按鈕只能送介面能送的指令：沒載入的、不開放給介面的（L2）在建立時就報錯；動作 id 不能重複', () => {
    const mod = (actions: GameModule['actions'], id = 'x.bad'): GameModule => ({ id, name: id, tier: 'common', actions })
    const base = [...CORE_MODULES, energyFixture]
    expect(() => new Kernel([...base, mod([{ id: 'x.fly', label: '飛', command: 'fly' }])])).toThrow(/送的指令「fly」沒有載入/)
    expect(() => new Kernel([...base, mod([{ id: 'x.tired', label: '累', command: 'modify_energy' }])])).toThrow(/不開放給介面/)
    expect(() => new Kernel([...base, mod([{ id: 'test.rest', label: '休息', command: 'rest' }])])).toThrow(KernelError)
    expect(() => new Kernel([...base, mod([{ id: 'x.rest', label: '休息', command: 'rest' }])])).not.toThrow()
  })
})

describe('按下按鈕：送 L1 指令，不經意圖解析', () => {
  it('不呼叫意圖解析；按鈕上的字是玩家這一輪的行動；正文與萃取照常；結果和打字一樣由引擎判定', async () => {
    const { session: s, fake } = testSession({ narration: BODY, extraction: '{}' }, [energyFixture])
    const before = energy(s)
    const t0 = s.state.time
    const r = await runAction(s, 'test.work')
    expect(fake.calls.filter((c) => c.task === 'intent')).toHaveLength(0)
    expect(fake.calls.filter((c) => c.task === 'narration')).toHaveLength(1)
    const started = s.state.events.find((e) => e.type === 'turn_started' && e.payload.turn === r.turn)!
    expect(started.payload).toMatchObject({ input: '上班', intent: false, commands: [expect.objectContaining({ type: 'work', source: 'ui' })] })
    expect(s.state.events.find((e) => e.type === 'intent_parsed' && e.turn === r.turn)!.payload).toMatchObject({ commands: [], skipped: true })
    expect(s.state.time).toBe(t0 + WORK_MINUTES)
    expect(energy(s)).toBeLessThanOrEqual(before - WORK_COST)
    expect(r.brief.facts).toContain(`上了 ${WORK_MINUTES / 60} 小時的班`)
    // 玩家的行動欄寫按鈕上的字
    expect(fake.calls.find((c) => c.task === 'narration')!.user).toContain('上班')
    // 本輪變化列出按鈕的結果；介面送的指令是玩家自己的決定，不能撤銷（01 章 §4.4：只有 AI 提出的才能撤銷）
    const line = r.changes.find((c) => c.text.startsWith('精力 -'))!
    expect(line).toMatchObject({ source: 'ui', undoable: false })
  })

  it('按鈕和打字送一樣的指令、得到一樣的結果（同一個種子）', async () => {
    const byButton = testSession({ narration: BODY, extraction: '{}' }, [energyFixture]).session
    await runAction(byButton, 'test.work')
    const byText = testSession({ intent: '{"commands":[{"type":"work","params":{}}]}', narration: BODY, extraction: '{}' }, [energyFixture]).session
    await runTurn(byText, '去上班')
    expect(energy(byButton)).toBe(energy(byText))
    expect(byButton.state.time).toBe(byText.state.time)
  })

  it('灰掉的按鈕與不在清單上的按鈕丟出給人看的錯誤，不開始這一輪', async () => {
    const { session: s, fake } = testSession({ narration: BODY, extraction: '{}' }, [energyFixture, desk])
    setEnergy(s, 3)
    const before = structuredClone(s.state)
    await expect(runAction(s, 'test.work')).rejects.toThrow('上班：精力不夠')
    await expect(runAction(s, 'x.desk.hidden')).rejects.toThrow('現在沒有這個動作')
    await expect(runAction(s, 'nope')).rejects.toThrow('現在沒有這個動作')
    expect(s.state).toEqual(before)
    expect(fake.calls).toHaveLength(0)
  })

  it('參數由按鈕決定；重生成正文、重新判定都不經意圖解析；存讀檔後重播一致', async () => {
    const { session: s, fake } = testSession({ narration: inSequence(BODY, `${BODY}又一版。`, `${BODY}第三版。`), extraction: '{}' }, [energyFixture, desk], { world: listedAtStart })
    const t0 = s.state.time
    await runAction(s, 'x.desk.study')
    expect(s.state.time).toBe(t0 + 45)
    expect((s.state.modules['x.desk'] as { used: number }).used).toBe(1)
    expect(availableActions(s)[0]!.label).toBe('讀書（第 2 次）')
    await regenerateTurn(s)
    const r = await rejudgeTurn(s)
    expect(fake.calls.filter((c) => c.task === 'intent')).toHaveLength(0)
    const started = s.state.events.filter((e) => e.type === 'turn_started' && e.payload.turn === r.turn).at(-1)!
    expect(started.payload).toMatchObject({ input: '讀書（第 1 次）', intent: false })
    expect(s.state.time).toBe(t0 + 45)
    expect((s.state.modules['x.desk'] as { used: number }).used).toBe(1)
    const loaded = saveAndLoad(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
    eachBranchReplays(loaded)
  })
})

describe('附錄 C 階段 1：介面按鈕和正文都能扣精力', () => {
  it('按鈕（上班）、打字（意圖解析出 work）、正文（萃取記下 modify_energy）三條路都會扣精力', async () => {
    const { session: s } = testSession(
      {
        intent: inSequence('{"commands":[{"type":"work","params":{}}]}', NONE),
        narration: BODY,
        extraction: inSequence('{}', '{}', JSON.stringify({ commands: [{ type: 'modify_energy', params: { delta: -10 } }] })),
      },
      [energyFixture],
    )
    s.state.time = 8 * 60
    const e0 = energy(s)
    await runAction(s, 'test.work')
    const e1 = energy(s)
    expect(e1).toBeLessThan(e0)
    await runTurn(s, '去上班')
    const e2 = energy(s)
    expect(e2).toBeLessThan(e1)
    // 正文寫主角累了：萃取記錄（L2，引擎照正文的結果記下）
    const hour = Math.floor(s.state.time / 60)
    await runTurn(s, '撐著寫完報告')
    expect(Math.floor(s.state.time / 60)).toBe(hour)
    expect(energy(s)).toBe(e2 - 10)
  })
})
