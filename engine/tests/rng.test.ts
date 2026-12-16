// M1-rng：亂數由「存檔種子 + 事件序號」決定，重播得到相同結果（01 章 §3.5、ADR 0005；INV-16、INV-17）。
// 測試模組 energyFixture 的 try_luck：擲 1–100，結果寫進 luck_rolled 的 payload。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import { makeRng, newSeed, rngUnit, seedFromText } from '../src/core/rng'
import type { Command, GameEvent } from '../src/core/types'
import type { GameModule } from '../src/kernel/types'
import { createSession, moduleCtx, type Session } from '../src/pipeline/session'
import { resolveCommands } from '../src/pipeline/resolve'
import { allEvents, saveGame } from '../src/pipeline/timeline'
import { regenerateTurn, rejudgeTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import { energyFixture } from '../src/testing/fixtures'
import { coreOf, eachBranchReplays, saveAndLoad, testSession, TEST_SEED } from './helpers'

const LUCK = '{"commands":[{"type":"try_luck","params":{}}]}'
const NAR = '你閉上眼睛，把硬幣拋了出去。'.repeat(3)
const cmd = (type: string, source: Command['source'] = 'ui', id = type): Command => ({ id, type, params: {}, source, tier: 1 })
const rolls = (events: GameEvent[]) => events.filter((e) => e.type === 'luck_rolled')
/** try_luck 在 luck_rolled 之前擲一次：點數 = 1 + floor(rngUnit(種子, 那個事件的序號, 0) × 100) */
const expectedRoll = (seed: number, e: GameEvent) => 1 + Math.floor(rngUnit(seed, e.seq, 0) * 100)

/** 測試裡產生隨機操作用的小亂數（和引擎的亂數無關） */
function mulberry32(a: number) {
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('亂數的計算（core/rng.ts）', () => {
  it('純函數：同樣的（種子, 序號, 第幾次）永遠得到同樣的值；值在 [0, 1)', () => {
    for (let i = 0; i < 200; i++) {
      const v = rngUnit(i * 7919, i, i % 3)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThan(1)
      expect(rngUnit(i * 7919, i, i % 3)).toBe(v)
    }
    // 序號超過 32 位元也分得開
    expect(rngUnit(1, 2 ** 32 + 5, 0)).not.toBe(rngUnit(1, 5, 0))
  })

  it('分布大致均勻；換種子、換序號、換第幾次，值都不同', () => {
    const buckets = Array(10).fill(0) as number[]
    const N = 20000
    for (let seq = 1; seq <= N; seq++) buckets[Math.floor(rngUnit(TEST_SEED, seq, 0) * 10)]! += 1
    for (const b of buckets) expect(Math.abs(b - N / 10)).toBeLessThan(N / 10 * 0.08)
    const vals = new Set<number>()
    for (let seed = 0; seed < 20; seed++) for (let seq = 0; seq < 20; seq++) for (let n = 0; n < 3; n++) vals.add(rngUnit(seed, seq, n))
    expect(vals.size).toBe(20 * 20 * 3)
  })

  it('makeRng：int 含兩端、chance 的邊界、pick / weighted / shuffle，每個方法消耗的擲骰數固定', () => {
    let calls = 0
    const src = mulberry32(42)
    const rng = makeRng(() => (calls++, src()))
    const seen = new Set<number>()
    for (let i = 0; i < 500; i++) {
      const v = rng.int(1, 6)
      expect(Number.isInteger(v) && v >= 1 && v <= 6).toBe(true)
      seen.add(v)
    }
    expect(seen.size).toBe(6)
    expect(rng.int(6, 1)).toBeGreaterThanOrEqual(1) // 對調
    expect(rng.int(3, 3)).toBe(3)
    calls = 0
    expect(rng.chance(0)).toBe(false)
    expect(rng.chance(1)).toBe(true)
    expect(rng.chance(-1)).toBe(false)
    expect(calls).toBe(3) // 邊界也消耗一次：序列不因機率不同而錯開
    expect(rng.pick([])).toBeUndefined()
    expect(['a', 'b', 'c']).toContain(rng.pick(['a', 'b', 'c']))
    expect(rng.weighted([{ value: 'x', weight: 0 }, { value: 'y', weight: 5 }])).toBe('y')
    expect(rng.weighted([{ value: 'x', weight: 0 }])).toBeUndefined()
    const arr = [1, 2, 3, 4, 5, 6, 7]
    const sh = rng.shuffle(arr)
    expect([...sh].sort()).toEqual(arr)
    expect(arr).toEqual([1, 2, 3, 4, 5, 6, 7]) // 不改原陣列
  })

  it('seedFromText 固定；newSeed 是 32 位元無號整數', () => {
    expect(seedFromText('林')).toBe(seedFromText('林'))
    expect(seedFromText('a')).not.toBe(seedFromText('b'))
    const s = newSeed()
    expect(Number.isInteger(s) && s >= 0 && s < 2 ** 32).toBe(true)
  })
})

describe('ModuleContext.rng（INV-16）', () => {
  it('擲出的值由「存檔種子 + 下一個事件的序號」決定；結果寫進事件 payload，進判定事實與變化面板', () => {
    const { session } = testSession({}, [energyFixture])
    const r = resolveCommands(session, [cmd('try_luck')], { ambient: false })
    const e = rolls(session.state.events)[0]!
    expect(e.payload.roll).toBe(expectedRoll(TEST_SEED, e))
    expect(e.payload.target).toBe(80)
    expect(e.payload.success).toBe(Number(e.payload.roll) <= 80)
    expect(r.facts).toEqual([e.summary])
    expect((session.state.modules['test.energy'] as { lastRoll: number }).lastRoll).toBe(e.payload.roll)
  })

  it('同一個序號之前擲好幾次，以「第幾次」區分；發出事件之後從 0 重新算', () => {
    const twice: GameModule = {
      id: 'test.twice',
      name: '擲兩次',
      tier: 'common',
      events: { rolled: () => {} },
      commands: [
        {
          type: 'roll_twice',
          tier: 1,
          description: '',
          params: {},
          resolve(ctx) {
            const a = ctx.rng.next()
            const b = ctx.rng.next()
            ctx.emit('rolled', { a, b })
            ctx.emit('rolled', { a: ctx.rng.next(), b: -1 })
          },
        },
      ],
    }
    const { session } = testSession({}, [twice])
    resolveCommands(session, [cmd('roll_twice')], { ambient: false })
    const [e1, e2] = session.state.events.filter((e) => e.type === 'rolled')
    expect(e1!.payload).toEqual({ a: rngUnit(TEST_SEED, e1!.seq, 0), b: rngUnit(TEST_SEED, e1!.seq, 1) })
    expect(e2!.payload.a).toBe(rngUnit(TEST_SEED, e2!.seq, 0))
  })

  it('只能在判定裡用：resolve、declined、tick 可以；validate、confirm、summary、prompt、狀態欄、查詢裡會出錯', () => {
    const roll = (ctx: { rng: { next(): number } }) => ctx.rng.next()
    const mod = (patch: Partial<GameModule>, extra: Partial<GameModule['commands'] extends (infer C)[] | undefined ? C : never> = {}): GameModule => ({
      id: 'test.dice',
      name: '骰子',
      tier: 'common',
      events: { diced: { reduce: () => {} } },
      commands: [{ type: 'dice', tier: 1, description: '', params: {}, resolve: (ctx) => void ctx.emit('diced', { v: roll(ctx) }), ...extra }],
      ...patch,
    })
    const run = (m: GameModule) => {
      const { session } = testSession({}, [m])
      resolveCommands(session, [cmd('dice')])
      return session
    }
    // 可以：resolve、tick
    expect(() => run(mod({ ticks: [{ id: 't', interval: 'on_time_advance', run: (ctx) => void ctx.emit('diced', { v: roll(ctx) }) }] }))).not.toThrow()
    // 不可以
    expect(() => run(mod({}, { validate: (ctx) => (roll(ctx), { ok: true }) }))).toThrow(/亂數只能/)
    expect(() => run(mod({}, { confirm: (ctx) => (roll(ctx), null) }))).toThrow(/亂數只能/)
    expect(() => run(mod({ events: { diced: { reduce: () => {}, summary: (_e, ctx) => String(roll(ctx)) } } }))).toThrow(/亂數只能/)
    const s1 = run(mod({ prompt: [{ id: 'p', title: 'p', placement: 'state', render: (ctx) => String(roll(ctx)) }] }))
    expect(() => s1.kernel.promptFragments(moduleCtx(s1), 'narration', 'state')).toThrow(/亂數只能/)
    const s2 = run(mod({ status: [{ id: 's', title: 's', render: (ctx) => [{ text: String(roll(ctx)) }] }] }))
    expect(() => s2.kernel.status(moduleCtx(s2))).toThrow(/亂數只能/)
    // 查詢從 resolve 裡呼叫也不能擲
    expect(() => run(mod({ queries: { q: (ctx) => roll(ctx) } }, { resolve: (ctx) => void ctx.query('test.dice.q') }))).toThrow(/亂數只能/)
    // 判定以外直接擲
    const { session } = testSession({}, [mod({})])
    expect(() => moduleCtx(session).rng.int(1, 6)).toThrow(/亂數只能/)
  })

  it('同樣的種子、同樣的輸入 → 同樣的結果；不同的種子 → 結果不同', async () => {
    const play = async (seed: number) => {
      const { session } = testSession({ intent: LUCK, narration: NAR, extraction: '{}' }, [energyFixture], { seed })
      for (let i = 0; i < 8; i++) await runTurn(session, '碰碰運氣')
      return rolls(session.state.events).map((e) => e.payload.roll)
    }
    expect(await play(7)).toEqual(await play(7))
    expect(await play(7)).not.toEqual(await play(8))
  })

  it('重播不擲骰：從開局重播只跑 reducer，得到一樣的狀態', async () => {
    let resolves = 0
    const counted: GameModule = {
      ...energyFixture,
      commands: energyFixture.commands!.map((c) => (c.type === 'try_luck' ? { ...c, resolve: (ctx, cm, out) => (resolves++, c.resolve(ctx, cm, out)) } : c)),
    }
    const { session } = testSession({ intent: LUCK, narration: NAR, extraction: '{}' }, [counted])
    const base = structuredClone(session.state)
    await runTurn(session, '碰碰運氣')
    await runTurn(session, '再一次')
    expect(resolves).toBe(2)
    const replayed = session.kernel.replay(base, session.state.events)
    expect(resolves).toBe(2)
    expect(coreOf(replayed)).toEqual(coreOf(session.state))
  })

  it('重生成正文不重擲（沿用判定的事件）；重新判定在新的序號上重擲', async () => {
    const { session } = testSession({ intent: LUCK, narration: inSequence(NAR, NAR + '二', NAR + '三'), extraction: '{}' }, [energyFixture])
    await runTurn(session, '碰碰運氣')
    const first = rolls(session.state.events)[0]!
    await regenerateTurn(session)
    expect(rolls(session.state.events)).toEqual([first]) // 同一個事件（同一個 id、同一個點數）
    const maxSeq = Math.max(...allEvents(session).map((e) => e.seq))
    await rejudgeTurn(session)
    const again = rolls(session.state.events)
    expect(again).toHaveLength(1)
    expect(again[0]!.id).not.toBe(first.id)
    expect(again[0]!.seq).toBeGreaterThan(maxSeq)
    expect(again[0]!.payload.roll).toBe(expectedRoll(TEST_SEED, again[0]!))
    // 切回原本那一版：原本的點數
    switchVersion(session, turnVersions(session)[0]!.versionId)
    expect(rolls(session.state.events)).toEqual([first])
  })

  it('一輪失敗（例：正文斷線）後重試：同樣的序號、同樣的點數（失敗的那一次不算數，也不能拿來重擲）', async () => {
    const seen: string[] = []
    let fail = true
    const { session } = testSession(
      {
        intent: LUCK,
        narration: (req) => {
          seen.push(req.user.match(/碰運氣：擲出 \d+/)![0])
          if (fail) {
            fail = false
            throw new Error('網路錯誤')
          }
          return NAR
        },
        extraction: '{}',
      },
      [energyFixture],
    )
    await expect(runTurn(session, '碰碰運氣')).rejects.toThrow('網路錯誤')
    expect(rolls(session.state.events)).toEqual([])
    await runTurn(session, '碰碰運氣')
    expect(seen).toHaveLength(2)
    expect(seen[1]).toBe(seen[0])
  })

  it('存讀檔不改種子；沒有種子的舊存檔由內容推導固定的種子，切換分支也不變', async () => {
    const { session } = testSession({ intent: LUCK, narration: inSequence(NAR, NAR + '二'), extraction: '{}' }, [energyFixture])
    await runTurn(session, '碰碰運氣')
    expect(saveAndLoad(session).state.seed).toBe(TEST_SEED)
    // 模擬加入種子之前的存檔（有時間線，但狀態與根都沒有種子）
    const old = JSON.parse(JSON.stringify(saveGame(session))) as ReturnType<typeof saveGame>
    delete (old.state as Partial<typeof old.state>).seed
    delete (old.timeline.root.state as Partial<typeof old.state>).seed
    const load = () => createSession({ world: session.world, prompts: session.prompts, ai: session.ai, modules: [energyFixture], ...structuredClone(old) })
    const a = load()
    const b = load()
    expect(Number.isInteger(a.state.seed)).toBe(true)
    expect(a.state.seed).toBe(b.state.seed)
    expect(a.timeline.root.state.seed).toBe(a.state.seed)
    await rejudgeTurn(a)
    expect(a.state.seed).toBe(b.state.seed)
    switchVersion(a, turnVersions(a)[0]!.versionId)
    expect(a.state.seed).toBe(b.state.seed)
    const e = rolls(a.state.events)[0]!
    expect(e.payload.roll).toBe(rolls(session.state.events)[0]!.payload.roll) // 舊的點數照舊（讀 payload）
    switchVersion(a, turnVersions(a)[1]!.versionId)
    expect(rolls(a.state.events)[0]!.payload.roll).toBe(expectedRoll(a.state.seed, rolls(a.state.events)[0]!))
  })

  it('種子不進 prompt（03 章 §5：隨機種子屬於隱藏類）', async () => {
    const seed = 3141592653
    const { session } = testSession({ intent: LUCK, narration: NAR, extraction: '{}' }, [energyFixture], { seed })
    const r = await runTurn(session, '碰碰運氣')
    for (const p of [r.prompts.intent!, r.prompts.narration, r.prompts.extraction!]) expect(`${p.system}\n${p.user}`).not.toContain(String(seed))
  })
})

describe('性質測試：隨機的種子與操作序列', () => {
  const INTENTS = [LUCK, '{"commands":[]}', '{"commands":[{"type":"wait","params":{"minutes":45}}]}', '{"commands":[{"type":"rest","params":{}},{"type":"try_luck","params":{}}]}']
  const EXTRACTIONS = ['{}', '{"commands":[{"type":"modify_energy","params":{"delta":-7}}]}']

  /** 依呼叫次數決定回應：同一串操作在兩個 session 得到同樣的回應 */
  function scripted(seed: number, pick: (i: number) => number) {
    let i = 0
    let j = 0
    return testSession(
      {
        intent: () => INTENTS[pick(i++) % INTENTS.length]!,
        narration: () => `${NAR}${j}`,
        extraction: () => EXTRACTIONS[pick(1000 + j++) % EXTRACTIONS.length]!,
      },
      [energyFixture],
      { seed },
    ).session
  }

  it('INV-16、INV-3：同種子的兩個 session 跑同一串輸入，事件逐一相同；從開局重播一致', async () => {
    for (let trial = 0; trial < 15; trial++) {
      const r = mulberry32(trial + 1)
      const seed = Math.floor(r() * 2 ** 32)
      const table = Array.from({ length: 2000 }, () => Math.floor(r() * 100))
      const turns = 2 + Math.floor(r() * 5)
      const a = scripted(seed, (i) => table[i]!)
      const b = scripted(seed, (i) => table[i]!)
      const base = structuredClone(a.state)
      for (let t = 0; t < turns; t++) {
        await runTurn(a, `第 ${t} 輪`)
        await runTurn(b, `第 ${t} 輪`)
      }
      const shape = (s: Session) => s.state.events.map((e) => [e.seq, e.type, e.payload])
      expect(shape(a)).toEqual(shape(b))
      for (const e of rolls(a.state.events)) expect(e.payload.roll).toBe(expectedRoll(seed, e))
      expect(coreOf(a.kernel.replay(base, a.state.events))).toEqual(coreOf(a.state))
    }
  })

  it('INV-3、14、15、16：隨機的「一輪／重生成／重新判定／切換版本／存讀檔」之後，每個擲骰都等於 f(種子, 序號)，序號唯一，每個分支都能重播', async () => {
    for (let trial = 0; trial < 12; trial++) {
      const r = mulberry32(1000 + trial)
      const seed = Math.floor(r() * 2 ** 32)
      const table = Array.from({ length: 2000 }, () => Math.floor(r() * 100))
      let s = scripted(seed, (i) => table[i]!)
      await runTurn(s, '開始')
      const steps = 4 + Math.floor(r() * 6)
      for (let k = 0; k < steps; k++) {
        const op = Math.floor(r() * 5)
        const before = allEvents(s)
        const maxSeq = Math.max(...before.map((e) => e.seq))
        if (op === 0) await runTurn(s, `第 ${k} 步`)
        else if (op === 1) {
          const judged = s.state.events.filter((e) => e.turn === s.state.turn && e.seq <= s.state.events.find((x) => x.type === 'turn_resolved' && x.turn === s.state.turn)!.seq).map((e) => e.id)
          await regenerateTurn(s)
          // INV-14：判定的事件（含擲骰）原樣沿用
          expect(s.state.events.filter((e) => e.turn === s.state.turn).slice(0, judged.length).map((e) => e.id)).toEqual(judged)
        } else if (op === 2) {
          await rejudgeTurn(s)
          // 重新判定：這一輪的擲骰都在新的序號上
          for (const e of rolls(s.state.events.filter((x) => x.turn === s.state.turn))) expect(e.seq).toBeGreaterThan(maxSeq)
        } else if (op === 3) {
          const vs = turnVersions(s)
          switchVersion(s, vs[Math.floor(r() * vs.length)]!.versionId)
        } else s = saveAndLoad(s)
        const all = allEvents(s)
        expect(new Set(all.map((e) => e.seq)).size).toBe(all.length)
        // 不管在哪個分支、讀檔幾次：每一個擲骰的點數 = f(種子, 那個事件的序號)
        for (const e of rolls(all)) expect(e.payload.roll).toBe(expectedRoll(seed, e))
        expect(s.state.seed).toBe(seed)
        // 切換、存讀檔不丟事件（INV-15）
        expect(all.length).toBeGreaterThanOrEqual(before.length)
      }
      eachBranchReplays(s)
    }
  })
})
