// M5-core 的驗收測試（dev/work/M5-core.md；ADR 0041）：安靜的地點動作、穩定雜湊、測試模組讓出合約的名稱。
// 工單完成前會失敗（欄位與函式還不存在）；型別上用 any 存取，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../../src/kernel/types'
import { availableActions, runAction } from '../../src/pipeline/actions'
import { ALL_FIXTURE_MODULES, energyFixture } from '../../src/testing/fixtures'
// @ts-ignore 工單完成前還不存在
import { stableUnit } from '../../src/kernel'
import { eachBranchReplays, testSession } from '../helpers'

const any = (x: unknown) => x as any

describe('stableUnit：同一個存檔固定、和 key 有關的 [0, 1) 值（INV-67）', () => {
  it('在 [0, 1)；同樣的輸入同樣的值；換 key 或 seed 值不同', () => {
    expect(typeof stableUnit).toBe('function')
    const a = stableUnit(1234, 'org:a:exploitation')
    expect(a).toBeGreaterThanOrEqual(0)
    expect(a).toBeLessThan(1)
    expect(stableUnit(1234, 'org:a:exploitation')).toBe(a)
    expect(stableUnit(1234, 'org:b:exploitation')).not.toBe(a)
    expect(stableUnit(1235, 'org:a:exploitation')).not.toBe(a)
    // 中文的 key 也一樣
    expect(stableUnit(1234, '星橋:剝削')).toBe(stableUnit(1234, '星橋:剝削'))
    expect(stableUnit(1234, '星橋:剝削')).not.toBe(stableUnit(1234, '星橋:透明'))
  })

  it('1000 個 key 的平均在 0.45–0.55，都在範圍內', () => {
    let sum = 0
    for (let i = 0; i < 1000; i++) {
      const v = stableUnit(42, `k${i}`)
      expect(v >= 0 && v < 1).toBe(true)
      sum += v
    }
    expect(sum / 1000).toBeGreaterThan(0.45)
    expect(sum / 1000).toBeLessThan(0.55)
  })

  it('和 rngUnit 放在 core/rng（kernel 匯出的是同一個）', async () => {
    const rng = any(await import('../../src/core/rng'))
    expect(rng.stableUnit(7, 'x')).toBe(stableUnit(7, 'x'))
  })
})

/** 一個有三個按鈕的模組：安靜的、安靜但會留鉤子的、一般的 */
const chores: GameModule = any({
  id: 'x.chores',
  name: '家事',
  tier: 'common',
  initState: () => ({ done: 0 }),
  events: { chore_done: (st: any) => void (st.modules['x.chores'].done += 1) },
  commands: [
    {
      type: 'do_chores',
      tier: 1,
      label: '做家事',
      description: '做家事',
      params: { hook: '有人來嗎' },
      resolve(ctx: any, cmd: any, out: any) {
        ctx.emit('chore_done')
        ctx.emit('time_advanced', { minutes: 60 })
        out.facts.push('做了一小時家事')
        if (cmd.params.hook) out.hooks.push('門鈴響了，有人在門外')
      },
    },
  ],
  actions: [
    { id: 'x.chores.quiet', label: '做家事', command: 'do_chores', quiet: true, order: 1 },
    { id: 'x.chores.hook', label: '做家事（會有人來）', command: 'do_chores', params: { hook: true }, quiet: true, order: 2 },
    { id: 'x.chores.loud', label: '大掃除', command: 'do_chores', order: 3 },
  ],
})

function stage() {
  const { session: s, fake } = testSession(
    {
      narration: '她捲起袖子，把房間整理了一遍。',
      extraction: JSON.stringify({ narrativeLine: '做家事', facts: [], commands: [] }),
    },
    [chores],
  )
  const count = (task: string) => fake.calls.filter((c) => c.task === task).length
  return { s, count }
}

describe('安靜的地點動作（ActionDef.quiet；ADR 0041 §1）', () => {
  it('ActionView 帶 quiet；沒有寫的按鈕沒有這個欄位', () => {
    const { s } = stage()
    const views = availableActions(s)
    expect(any(views.find((a) => a.id === 'x.chores.quiet')).quiet).toBe(true)
    expect(any(views.find((a) => a.id === 'x.chores.loud')).quiet).toBeUndefined()
  })

  it('按下安靜的按鈕：不呼叫正文與萃取，正文是系統紀錄，時間照走', async () => {
    const { s, count } = stage()
    const t0 = s.state.time
    const r = await runAction(s, 'x.chores.quiet')
    expect(count('narration')).toBe(0)
    expect(count('extraction')).toBe(0)
    expect(r.quiet).toBe(true)
    expect(r.body).toContain('做了一小時家事')
    expect(any(s.state.narrative.at(-1)).quiet).toBe(true)
    expect(s.state.time).toBe(t0 + 60)
    eachBranchReplays(s)
  })

  it('describe: true（介面的設定「上班時寫正文」）：照常寫正文', async () => {
    const { s, count } = stage()
    const r = await any(runAction)(s, 'x.chores.quiet', { describe: true })
    expect(count('narration')).toBe(1)
    expect(r.quiet).toBeFalsy()
  })

  it('有鉤子時自動改寫正文（中斷交棒）', async () => {
    const { s, count } = stage()
    const r = await runAction(s, 'x.chores.hook')
    expect(count('narration')).toBe(1)
    expect(r.quiet).toBeFalsy()
  })

  it('沒有 quiet 的按鈕照舊寫正文', async () => {
    const { s, count } = stage()
    await runAction(s, 'x.chores.loud')
    expect(count('narration')).toBe(1)
  })
})

describe('測試模組讓出合約的名稱（I1）', () => {
  it('energyFixture 的指令是 test_sign_contract，事件是 test_contract_signed、test_contract_declined', () => {
    const types = (energyFixture.commands ?? []).map((c) => c.type)
    expect(types).toContain('test_sign_contract')
    expect(types).not.toContain('sign_contract')
    const events = Object.keys(energyFixture.events ?? {})
    expect(events).toContain('test_contract_signed')
    expect(events).toContain('test_contract_declined')
  })

  it('所有測試模組都沒有 sign_contract、contract_signed、contract_declined', () => {
    for (const m of ALL_FIXTURE_MODULES) {
      expect((m.commands ?? []).map((c) => c.type)).not.toContain('sign_contract')
      expect(Object.keys(m.events ?? {})).not.toContain('contract_signed')
      expect(Object.keys(m.events ?? {})).not.toContain('contract_declined')
      for (const sub of any(m).subscribe ?? []) expect(sub.events).not.toContain('contract_signed')
    }
  })
})
