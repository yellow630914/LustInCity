// 邊界測試（lic-boundary，M1 收尾）：M1 新增的系統（dev/work/M1-*.md、ADR 0004–0017）。
//
// 和 tests/boundary/m1-core.test.ts 分工：那一份測指令與驗證的數值邊界（等待、年齡、L3 欄位、行事曆欄位、萃取時間、紀要長度）；
// 這一份測 M1 的系統：
//   S1 種子亂數與重播（ADR 0005、INV-16）       S2 曆法與行事曆（ADR 0006、INV-18、19）
//   S3 確認卡只活一輪（ADR 0008、INV-22）       S4 撤銷鏈（INV-13）
//   S5 分支時間線與 Swipe（ADR 0004、INV-14、15） S6 被拒絕的指令整個退回（ADR 0016、INV-29）
//   S7 名稱正規化、別名與同名（ADR 0009、0015、INV-23、28）  S8 新人物年齡補 18（ADR 0015、INV-1）
//   S9 訂閱深度上限 4（ADR 0012、INV-25）       S10 地點動作（ADR 0013、INV-26）
//   S11 場景模式一次一個（ADR 0014、INV-27）    S12 對抗性的 AI 回應（萃取／意圖解析）
//
// 每一節：邊界值（下限、下限−1、上限、上限+1、零、空、極大）＋性質測試（隨機輸入下不變式成立）。
// 找到的問題用 it.fails 標出（期望的行為寫在測試裡，修好之後 it.fails 會變紅，改回 it），報告在
// dev/reviews/2026-12-16-M1-boundary.md 與 dev/bugs/2026-12-16-BND-6～9.md。
// BND-6～8 在 M1 收尾修正批修好、已改回 it（ADR 0018）；BND-9 照使用者的裁決修好、已改回 it（ADR 0019）。

import { describe, expect, it } from 'vitest'
import type { GameState } from '../../src/core/state'
import { fmix32, makeRng, rngUnit } from '../../src/core/rng'
import type { Command, GameEvent } from '../../src/core/types'
import { adultAge, checkAge } from '../../src/core/validate'
import { SUBSCRIPTION_DEPTH_MAX } from '../../src/kernel/kernel'
import type { GameModule } from '../../src/kernel/types'
import { calendarDate, dayNumberOfDate, findDay, formatWorldTime, periodIndex } from '../../src/world/calendar'
import { nameKey, sameName } from '../../src/world/names'
import type { CalendarDef, World } from '../../src/world/types'
import { CALENDAR_ID, NPC_DESC_MAX, NPC_NAME_MAX, PLACE_NAME_MAX, type CalendarState } from '../../src/modules/core'
import { EXTRACT_TEXT_MAX } from '../../src/pipeline/extract'
import { availableActions, runAction } from '../../src/pipeline/actions'
import { answerCommand, turnChanges, undoChange } from '../../src/pipeline/changes'
import { resolveCommands } from '../../src/pipeline/resolve'
import { moduleCtx, type Session } from '../../src/pipeline/session'
import { allEvents } from '../../src/pipeline/timeline'
import { regenerateTurn, rejudgeTurn, runTurn, switchVersion, turnVersions } from '../../src/pipeline/turn'
import { energyFixture, ENERGY_FIXTURE_ID, sceneFixture, type EnergyFixtureState } from '../../src/testing/fixtures'
import { coreOf, eachBranchReplays, energy, saveAndLoad, testSession } from '../helpers'

const NAR = '你在走廊上遇見了一個人，兩人站在窗邊聊了很久。'.repeat(3)
const NONE = '{"commands":[]}'
const j = (o: unknown) => JSON.stringify(o)
let cmdN = 0
const cmd = (type: string, params: Record<string, unknown> = {}, source: Command['source'] = 'ui'): Command => ({ id: `b.${source}.${type}.${++cmdN}`, type, params, source, tier: 1 })
const run1 = (s: Session, c: Command, scene = false) => resolveCommands(s, [c], { ambient: false, scene })
const ofType = (s: { state: GameState } | GameState, type: string) => ('state' in s ? s.state : s).events.filter((e) => e.type === type)

/** 測試裡產生隨機輸入用的小亂數（和引擎的亂數無關） */
function mulberry32(a: number) {
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pickOf = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!

/** 每一個 AI 任務的回應可以在測試中途換（函式讀這個物件） */
function scriptedSession(modules: GameModule[] = [energyFixture], opts: Parameters<typeof testSession>[2] = {}) {
  type Reply = string | (() => string)
  const ai: { intent: Reply; narration: Reply; extraction: Reply } = { intent: NONE, narration: NAR, extraction: '{}' }
  const read = (r: Reply) => (typeof r === 'function' ? r() : r)
  const { session, fake } = testSession({ intent: () => read(ai.intent), narration: () => read(ai.narration), extraction: () => read(ai.extraction) }, modules, opts)
  return { s: session, ai, fake }
}

/** 重播一致（INV-3）：從開局狀態重播目前分支的全部事件 */
function replays(s: Session, base: GameState) {
  expect(coreOf(s.kernel.replay(base, s.state.events))).toEqual(coreOf(s.state))
}

/** 所有分支的事件 seq 與 id 唯一、目前分支的 seq 遞增（INV-15） */
function seqUnique(s: Session) {
  const all = allEvents(s)
  expect(new Set(all.map((e) => e.seq)).size).toBe(all.length)
  expect(new Set(all.map((e) => e.id)).size).toBe(all.length)
  const seqs = s.state.events.map((e) => e.seq)
  expect([...seqs].sort((a, b) => a - b)).toEqual(seqs)
}

// ============================================================================================
// S1 種子亂數與重播（ADR 0005、INV-16）
// ============================================================================================

describe('S1 種子亂數（ADR 0005；INV-16）', () => {
  it('rngUnit：任何種子（0、2^32−1、負數、超過 32 位元）、序號（0、2^32 以上、安全整數上限）、次數都落在 [0, 1)，而且是純函數', () => {
    const seeds = [0, 1, 0xffffffff, -1, 2 ** 32, 2 ** 40 + 7, 123456789]
    const seqs = [0, 1, 2 ** 31, 2 ** 32 - 1, 2 ** 32, 2 ** 32 + 1, Number.MAX_SAFE_INTEGER]
    for (const seed of seeds)
      for (const seq of seqs)
        for (const n of [0, 1, 1000]) {
          const u = rngUnit(seed, seq, n)
          expect(u >= 0 && u < 1, `${seed},${seq},${n}`).toBe(true)
          expect(rngUnit(seed, seq, n)).toBe(u)
        }
    // 種子只取 32 位元：-1 與 2^32−1 是同一個種子（存檔的種子一律 >>> 0）
    expect(rngUnit(-1, 5, 0)).toBe(rngUnit(0xffffffff, 5, 0))
    // 序號的高位也參與（2^32 以上的序號不會和低位撞號）
    expect(rngUnit(7, 3, 0)).not.toBe(rngUnit(7, 3 + 2 ** 32, 0))
  })

  it('性質：隨機的 (種子, 序號, 次數) → [0,1)；同一個種子相鄰序號的值不相同；fmix32 一律是 32 位元無號整數', () => {
    const r = mulberry32(5)
    const seen = new Set<number>()
    for (let i = 0; i < 3000; i++) {
      const seed = Math.floor(r() * 2 ** 32)
      const seq = Math.floor(r() * 2 ** 40)
      const u = rngUnit(seed, seq, Math.floor(r() * 50))
      expect(u >= 0 && u < 1).toBe(true)
      seen.add(u)
      const h = fmix32(Math.floor(r() * 2 ** 32))
      expect(Number.isInteger(h) && h >= 0 && h < 2 ** 32).toBe(true)
    }
    expect(seen.size).toBeGreaterThan(2990)
  })

  it('makeRng.int 的邊界：min = max、min > max 對調、範圍裡沒有整數、最小與最大的擲骰值剛好落在兩端', () => {
    const at = (u: number) => makeRng(() => u)
    expect(at(0.5).int(5, 5)).toBe(5)
    expect(at(0).int(1, 100)).toBe(1)
    expect(at(0.9999999999).int(1, 100)).toBe(100)
    expect(at(0).int(10, 1)).toBe(1)
    expect(at(0.9999999999).int(10, 1)).toBe(10)
    expect(at(0.5).int(1.2, 1.8)).toBe(1)
    expect(at(0).int(-3, 3)).toBe(-3)
    expect(at(0.9999999999).int(-3, 3)).toBe(3)
    // 性質：有限的 min、max → 結果是 [ceil(min), floor(max)] 裡的整數
    const r = mulberry32(9)
    const rng = makeRng(r)
    for (let i = 0; i < 2000; i++) {
      const a = Math.floor(r() * 2000) - 1000
      const b = Math.floor(r() * 2000) - 1000
      const v = rng.int(a, b)
      expect(Number.isInteger(v) && v >= Math.min(a, b) && v <= Math.max(a, b)).toBe(true)
    }
  })

  it('每個方法消耗的擲骰次數固定：chance(0)、chance(1)、chance(NaN)、chance(-1)、chance(2) 都消耗一次；pick([])、weighted（全部 ≤ 0、NaN、Infinity）不消耗', () => {
    let calls = 0
    const rng = makeRng(() => (calls++, 0.3))
    for (const p of [0, 1, Number.NaN, -1, 2, 0.5]) {
      const before = calls
      rng.chance(p)
      expect(calls - before, String(p)).toBe(1)
    }
    expect(rng.chance(0)).toBe(false)
    expect(rng.chance(1)).toBe(true)
    expect(rng.chance(Number.NaN)).toBe(false)
    const before = calls
    expect(rng.pick([])).toBeUndefined()
    expect(rng.weighted([])).toBeUndefined()
    expect(rng.weighted([{ value: 'a', weight: 0 }, { value: 'b', weight: -1 }, { value: 'c', weight: Number.NaN }, { value: 'd', weight: Infinity }])).toBeUndefined()
    expect(calls).toBe(before)
    expect(rng.weighted([{ value: 'a', weight: 0 }, { value: 'b', weight: 1e-9 }])).toBe('b')
    // shuffle：n 個元素消耗 n−1 次；結果是原陣列的排列，不改原陣列
    const xs = [1, 2, 3, 4, 5]
    const b2 = calls
    const out = rng.shuffle(xs)
    expect(calls - b2).toBe(4)
    expect([...out].sort()).toEqual(xs)
    expect(xs).toEqual([1, 2, 3, 4, 5])
    expect(rng.shuffle([])).toEqual([])
  })

  it('同一個存檔種子、同樣的指令 → 同樣的點數；不同的種子 → 點數序列不同；擲骰的結果寫進 payload，重播不擲骰', () => {
    const rolls = (seed: number) => {
      const { session: s } = testSession({}, [energyFixture], { seed })
      const base = structuredClone(s.state)
      for (let i = 0; i < 20; i++) run1(s, cmd('try_luck'))
      replays(s, base)
      return ofType(s, 'luck_rolled').map((e) => Number(e.payload.roll))
    }
    for (const seed of [0, 1, 0xffffffff, 20251216]) {
      const a = rolls(seed)
      expect(a).toHaveLength(20)
      expect(a.every((x) => Number.isInteger(x) && x >= 1 && x <= 100)).toBe(true)
      expect(rolls(seed)).toEqual(a)
    }
    expect(rolls(0)).not.toEqual(rolls(1))
  })

  it('種子的邊界（0、2^32−1、−1、2^32）：存成 32 位元無號整數；存讀檔不變；不出現在任何 prompt', async () => {
    for (const seed of [0, 0xffffffff, -1, 2 ** 32 + 5]) {
      const { s, fake } = scriptedSession([energyFixture], { seed })
      expect(s.state.seed).toBe(seed >>> 0)
      await runTurn(s, '碰運氣', { commands: [{ type: 'try_luck' }] })
      const loaded = saveAndLoad(s)
      expect(loaded.state.seed).toBe(seed >>> 0)
      // 太短的數字（0、5）在 prompt 裡一定會出現，只檢查夠長的種子
      if (String(s.state.seed).length >= 6) for (const c of fake.calls) expect(c.system + c.user).not.toContain(String(s.state.seed))
    }
  })

  it('一輪失敗後重試：用同樣的序號、擲出同樣的點數（ADR 0005 失敗重試不重擲）', async () => {
    const roll = (s: Session) => Number(ofType(s, 'luck_rolled').at(-1)!.payload.roll)
    const ok = scriptedSession()
    await runTurn(ok.s, '碰運氣', { commands: [{ type: 'try_luck' }] })
    const flaky = scriptedSession()
    flaky.ai.narration = '   '
    await expect(runTurn(flaky.s, '碰運氣', { commands: [{ type: 'try_luck' }] })).rejects.toThrow()
    expect(ofType(flaky.s, 'luck_rolled')).toHaveLength(0)
    flaky.ai.narration = NAR
    await runTurn(flaky.s, '碰運氣', { commands: [{ type: 'try_luck' }] })
    expect(roll(flaky.s)).toBe(roll(ok.s))
  })
})

// ============================================================================================
// S2 曆法與行事曆（ADR 0006、INV-18、INV-19）
// ============================================================================================

const GREG = (start: string): CalendarDef => ({ system: 'gregorian', start })
const DAY = 24 * 60

describe('S2 曆法：跨月、跨年、閏年、極大的時間（ADR 0006；INV-18）', () => {
  it('閏年：2028-02-28 → 02-29 → 03-01；2100（不是閏年）02-28 → 03-01；2000（是閏年）有 02-29；2024-02-29 可以當開局；2025-02-29 不行', () => {
    const d = (start: string, day: number) => calendarDate(GREG(start), day * DAY)
    expect([1, 2].map((i) => d('2028-02-28', i).label)).toEqual(['2028 年 2 月 29 日', '2028 年 3 月 1 日'])
    expect(d('2100-02-28', 1).label).toBe('2100 年 3 月 1 日')
    expect(d('2000-02-28', 1).label).toBe('2000 年 2 月 29 日')
    expect(d('2024-02-29', 0).label).toBe('2024 年 2 月 29 日')
    expect(d('2024-02-29', 365).label).toBe('2025 年 2 月 28 日')
    // 2025-02-29 不存在：曆法不採用，只用「第 N 天」
    expect(calendarDate(GREG('2025-02-29'), 0).label).toBeUndefined()
    expect(formatWorldTime(GREG('2025-02-29'), 0)).toBe('第 1 天 00:00')
    expect(dayNumberOfDate(GREG('2025-09-01'), 2025, 2, 29)).toBeUndefined()
    expect(dayNumberOfDate(GREG('2025-09-01'), 2028, 2, 29)).toBe(912)
  })

  it('跨年的一分鐘：2025-12-31 23:59 → 2026-01-01 00:00；日、月的 tick 各跑一次，週的不跑（2026-01-01 是週四）', () => {
    const counts: Record<string, number> = {}
    const counter: GameModule = {
      id: 'test.ticks',
      name: 'tick 計數',
      tier: 'common',
      ticks: (['day', 'week', 'month', 'hour'] as const).map((interval) => ({ id: interval, interval, run: () => void (counts[interval] = (counts[interval] ?? 0) + 1) })),
    }
    const { session: s } = testSession({}, [counter], { world: (w) => ({ ...w, calendar: GREG('2025-12-31') }) })
    // 開局 09:00 → 23:59
    run1(s, cmd('advance_time', { minutes: 23 * 60 + 59 - s.state.time }, 'extraction'))
    expect(calendarDate(s.world.calendar, s.state.time)).toMatchObject({ year: 2025, month: 12, day: 31, clock: '23:59', weekdayName: '週三' })
    for (const k of Object.keys(counts)) delete counts[k]
    run1(s, cmd('advance_time', { minutes: 1 }, 'extraction'))
    expect(calendarDate(s.world.calendar, s.state.time)).toMatchObject({ year: 2026, month: 1, day: 1, clock: '00:00', weekdayName: '週四' })
    expect(counts).toEqual({ day: 1, month: 1, hour: 1 })
    // 週日 23:59 → 週一 00:00：週的 tick 跑
    for (const k of Object.keys(counts)) delete counts[k]
    run1(s, cmd('advance_time', { time: '23:59', day: '2026-01-04' }, 'extraction'))
    for (const k of Object.keys(counts)) delete counts[k]
    run1(s, cmd('advance_time', { minutes: 1 }, 'extraction'))
    expect(formatWorldTime(s.world.calendar, s.state.time)).toBe('第 6 天（週一）00:00')
    expect(counts).toEqual({ day: 1, week: 1, hour: 1 })
  })

  it('性質：公曆的日期、星期與 JavaScript 的 UTC 日期一致（隨機 ±100 萬天）；dayNumberOfDate 是 calendarDate 的反函數', () => {
    const cal = GREG('2025-09-01')
    const epoch = Date.UTC(2025, 8, 1)
    const r = mulberry32(17)
    for (let i = 0; i < 2000; i++) {
      const idx = Math.floor(r() * 2_000_000) - 1_000_000
      const minute = Math.floor(r() * DAY)
      const d = calendarDate(cal, idx * DAY + minute)
      const js = new Date(epoch + idx * 86_400_000)
      expect([d.year, d.month, d.day, d.weekday], String(idx)).toEqual([js.getUTCFullYear(), js.getUTCMonth() + 1, js.getUTCDate(), (js.getUTCDay() + 6) % 7])
      expect(d.dayNumber).toBe(idx + 1)
      expect(d.clock).toBe(`${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`)
      expect(dayNumberOfDate(cal, d.year!, d.month!, d.day!)).toBe(idx + 1)
    }
  })

  it('性質：periodIndex（日、週、月）隨時間單調不減；一年又一天裡的月界線剛好 12 次、週界線 52 或 53 次（公曆、自訂曆法、沒有曆法）', () => {
    const cals: (CalendarDef | undefined)[] = [
      GREG('2025-09-01'),
      GREG('2028-01-01'),
      { system: 'custom', start: '1-1-1', months: [{ name: '霜月', days: 30 }, { name: '雪月', days: 31 }, { name: '花月', days: 29 }], weekdays: ['一', '二', '三', '四', '五'], startWeekday: 3 },
      undefined,
    ]
    for (const cal of cals) {
      for (const p of ['day', 'week', 'month'] as const) {
        let prev = -Infinity
        let changes = 0
        for (let t = 0; t <= 367 * DAY; t += 37) {
          const v = periodIndex(cal, t, p)
          expect(v).toBeGreaterThanOrEqual(prev)
          if (prev !== -Infinity && v > prev) changes++
          prev = v
        }
        if (p === 'month' && cal?.system === 'gregorian') expect(changes).toBe(12)
        if (p === 'week' && cal?.system === 'gregorian') expect([52, 53]).toContain(changes)
      }
    }
  })

  it('自訂曆法：月份循環、年份進位、星期從 startWeekday 開始循環；startWeekday 超過星期數照樣取模', () => {
    const cal: CalendarDef = { system: 'custom', start: '7-3-29', months: [{ name: '霜月', days: 30 }, { name: '雪月', days: 31 }, { name: '花月', days: 29 }], weekdays: ['一', '二', '三', '四', '五'], startWeekday: 12 }
    const d0 = calendarDate(cal, 0)
    expect([d0.year, d0.monthName, d0.day, d0.weekdayName]).toEqual([7, '花月', 29, '三'])
    const d1 = calendarDate(cal, DAY)
    expect([d1.year, d1.monthName, d1.day, d1.weekdayName]).toEqual([8, '霜月', 1, '四'])
    for (let i = 0; i < 300; i++) {
      const a = calendarDate(cal, i * DAY)
      const b = calendarDate(cal, (i + 1) * DAY)
      expect(b.weekday).toBe((a.weekday! + 1) % 5)
      const next = a.day! < [30, 31, 29][a.month! - 1]! ? [a.year, a.month, a.day! + 1] : a.month! < 3 ? [a.year, a.month! + 1, 1] : [a.year! + 1, 1, 1]
      expect([b.year, b.month, b.day]).toEqual(next)
    }
  })

  it('極大的遊戲時間（約 1900 年、19 億年、安全整數上限）：日期與時刻都算得出來，不出現 NaN 或 undefined', () => {
    for (const cal of [GREG('2025-09-01'), undefined, { system: 'custom', start: '1-1-1', months: [{ name: '月', days: 30 }] } as CalendarDef]) {
      for (const t of [1e9, 1e15, Number.MAX_SAFE_INTEGER]) {
        const text = formatWorldTime(cal, t)
        expect(text).not.toMatch(/NaN|undefined|Infinity/)
        const d = calendarDate(cal, t)
        expect(Number.isFinite(d.dayNumber)).toBe(true)
        if (d.label) expect(d.label).not.toMatch(/NaN|undefined/)
      }
    }
  })

  it('萃取寫一次推進 100 萬分鐘（約 1.9 年）：tick 只跑一次、時間照記、行事曆照樣能在遠方的那一天排入', () => {
    const { session: s } = testSession({}, [energyFixture])
    const t0 = s.state.time
    run1(s, cmd('advance_time', { minutes: 1_000_000 }, 'extraction'))
    expect(s.state.time - t0).toBe(1_000_000)
    expect(ofType(s, 'time_advanced')).toHaveLength(1)
    expect(energy(s)).toBe(0) // 每小時 −2 的 tick 只跑一次，一次扣到 0
    const day = Math.floor(s.state.time / DAY) + 2
    expect(run1(s, cmd('add_calendar_entry', { title: '遠方的約', day: `第 ${day} 天`, time: '20:00' }, 'intent')).rejected).toEqual([])
    expect((s.state.modules[CALENDAR_ID] as CalendarState).entries.at(-1)!.start).toBe((day - 1) * DAY + 20 * 60)
  })

  it('日期的寫法：跨年的「1/1」取下一年；「2028-02-29」取得到；「2/30」「13/1」「0/1」看不懂', () => {
    const cal = GREG('2025-09-01')
    // 第 122 天 = 2025-12-31
    expect(calendarDate(cal, 121 * DAY).label).toBe('2025 年 12 月 31 日')
    expect(findDay(cal, '1/1', 122)).toBe(123)
    expect(findDay(cal, '12/31', 122)).toBe(122)
    expect(findDay(cal, '2028-02-29', 1)).toBe(912)
    for (const bad of ['2/30', '13/1', '0/1', '2025-02-29']) expect(findDay(cal, bad, 1), bad).toBeUndefined()
  })

  it('BND-8：「2/29」在不是閏年的年份裡取最近的 2 月 29 日（2028；最多往後找 8 年）', () => {
    const cal = GREG('2025-09-01')
    expect(findDay(cal, '2/29', 1)).toBe(912)
  })
})

// ============================================================================================
// S7（純函數部分）名稱正規化（ADR 0009；INV-23）
// ============================================================================================

describe('S7a 名稱的比對鍵 nameKey（簡繁、全半形、空白；ADR 0009）', () => {
  const same: [string, string][] = [
    ['周以寧', '周以宁'],
    ['周以寧', '周 以寧'],
    ['周以寧', '周　以寧'], // 全形空白
    ['周以寧', '周\t以寧'],
    ['周以寧', '周 以寧'], // 不斷行空白
    ['周以寧', '周·以寧'],
    ['周以寧', '「周以寧」'],
    ['周以寧', ' 周以寧\n'],
    ['阿Ken', '阿ken'],
    ['阿Ken', '阿ＫＥＮ'],
    ['阿Ken', '阿 Ｋｅｎ'],
    ['臺北', '台北'],
    ['1F 大堂', '１Ｆ大堂'],
    ['四季國際中心', '四季国际中心'],
  ]
  for (const [a, b] of same)
    it(`同一個名字：「${a}」＝「${JSON.stringify(b).slice(1, -1)}」`, () => {
      expect(sameName(a, b)).toBe(true)
      expect(sameName(b, a)).toBe(true)
    })

  it('不同的名字不會被摺成同一個；只有分隔符號或空白的名字沒有比對鍵（不和任何名字相同）', () => {
    for (const [a, b] of <[string, string][]>[
      ['周以寧', '周以靜'],
      ['林夏', '林霞'],
      ['小雅', '小亞'],
      ['Ken', 'Kenny'],
      ['B1', 'B2'],
    ])
      expect(sameName(a, b), `${a}/${b}`).toBe(false)
    for (const blank of ['', ' ', '　', '·', '「」', '\n\t'])
      expect(nameKey(blank), JSON.stringify(blank)).toBe('')
    expect(sameName('', '')).toBe(false)
    expect(sameName(' ', '·')).toBe(false)
  })

  it('性質：nameKey 冪等、對稱；ASCII 換成全形、名字中間插入空白與間隔號、繁體換簡體，比對鍵不變', () => {
    const r = mulberry32(23)
    const pool = [...'周以寧林夏阿蘇曼陳鍾發髮臺灣國際中心大堂樓層abcXYZ019']
    const t2s: Record<string, string> = { 寧: '宁', 蘇: '苏', 陳: '陈', 鍾: '钟', 發: '发', 髮: '发', 臺: '台', 灣: '湾', 國: '国', 際: '际', 樓: '楼', 層: '层' }
    const full = (c: string) => (/[!-~]/.test(c) ? String.fromCharCode(c.charCodeAt(0) + 0xfee0) : c)
    for (let i = 0; i < 500; i++) {
      const chars = Array.from({ length: 1 + Math.floor(r() * 8) }, () => pickOf(r, pool))
      const name = chars.join('')
      const k = nameKey(name)
      expect(k).not.toBe('')
      expect(nameKey(k)).toBe(k)
      expect(nameKey(chars.map(full).join(''))).toBe(k)
      expect(nameKey(chars.map((c) => t2s[c] ?? c).join(''))).toBe(k)
      expect(nameKey(chars.map((c) => c + pickOf(r, ['', ' ', '　', '·', '\t'])).join(''))).toBe(k)
      const other = Array.from({ length: 1 + Math.floor(r() * 8) }, () => pickOf(r, pool)).join('')
      expect(sameName(name, other)).toBe(sameName(other, name))
    }
  })

  it('BND-7：零寬字元（U+200B、U+200C、U+200D、U+2060）不算數：「周\\u200b以寧」＝「周以寧」', () => {
    for (const z of ['​', '‌', '‍', '⁠']) expect(sameName(`周${z}以寧`, '周以寧'), JSON.stringify(z)).toBe(true)
  })
})

// ============================================================================================
// S3 確認卡只活一輪（ADR 0008；INV-22）
// ============================================================================================

const ASK = j({ commands: [{ type: 'test_sign_contract', params: {}, ask: true }] })
const signed = (s: Session) => (s.state.modules[ENERGY_FIXTURE_ID] as EnergyFixtureState).signed
const answerBy = (id: string | undefined, answer: unknown) => j({ commands: [{ type: 'answer', params: { requestId: id, answer } }] })

describe('S3 確認卡只活一輪（ADR 0008；INV-22）', () => {
  it('第 N 輪問的請求：第 N+1 輪（下一次輸入）還能回答；第 N+2 輪已經作廢（不是拒絕：沒有 declined、沒有摘要）', async () => {
    const { s, ai } = scriptedSession()
    ai.intent = ASK
    await runTurn(s, '要不要簽呢')
    const req = s.state.pending[0]!
    expect(req.turn).toBe(1)
    // 第 N+1 輪：按卡片確認 → 簽了
    ai.intent = NONE
    const r2 = await runTurn(s, '嗯', { commands: [answerCommand(req.id, 'confirm')] })
    expect(signed(s)).toBe(true)
    expect(r2.brief.facts).toContain('玩家確認：簽署：測試合約')

    // 另一局：第 N+1 輪沒有回答 → 作廢；第 N+2 輪再回答 → 「已經不在了」，只是警告（介面送的被拒絕不進面板）
    const b = scriptedSession()
    b.ai.intent = ASK
    await runTurn(b.s, '要不要簽呢')
    const id = b.s.state.pending[0]!.id
    b.ai.intent = NONE
    const r = await runTurn(b.s, '先看看別的')
    expect(b.s.state.pending).toEqual([])
    const expired = ofType(b.s, 'confirmation_expired')
    expect(expired.map((e) => e.payload.requestId)).toEqual([id])
    expect(expired[0]!.summary).toBeUndefined()
    expect(ofType(b.s, 'declined')).toHaveLength(0)
    expect((b.s.state.modules[ENERGY_FIXTURE_ID] as EnergyFixtureState).declined).toBe(0)
    expect(r.brief.facts.join()).not.toContain('拒絕')
    const r3 = await runTurn(b.s, '我簽', { commands: [answerCommand(id, 'confirm')] })
    expect(signed(b.s)).toBe(false)
    expect(r3.warnings).toContain('沒有執行：回答確認：這個確認請求已經不在了')
    expect(ofType(b.s, 'command_rejected').filter((e) => e.payload.type === 'answer')).toHaveLength(0)
  })

  it('回答的值只收 confirm 與 decline（大小寫不同、yes、空、null、數字都拒絕）；同一個請求同一輪回答兩次，第二次「已經不在了」', async () => {
    for (const bad of ['CONFIRM', 'yes', '', null, 1, true]) {
      const { s, ai } = scriptedSession()
      ai.intent = ASK
      await runTurn(s, '要不要簽呢')
      const id = s.state.pending[0]!.id
      ai.intent = answerBy(id, bad)
      const r = await runTurn(s, '嗯')
      expect(r.rejected, String(bad)).toEqual(['回答確認：回答只能是確認或拒絕'])
      expect(signed(s)).toBe(false)
    }
    const { s, ai } = scriptedSession()
    ai.intent = ASK
    await runTurn(s, '要不要簽呢')
    const id = s.state.pending[0]!.id
    ai.intent = NONE
    const r = await runTurn(s, '簽', { commands: [answerCommand(id, 'confirm'), answerCommand(id, 'decline')] })
    expect(signed(s)).toBe(true)
    expect(r.warnings).toContain('沒有執行：回答確認：這個確認請求已經不在了')
    expect(ofType(s, 'declined')).toHaveLength(0)
  })

  it('意圖解析回答不存在、作廢、別的局的請求 id → 拒絕（記在意圖解析的帳上）', async () => {
    for (const id of ['cf999999', '', undefined, '__proto__', 'constructor']) {
      const { s, ai } = scriptedSession()
      ai.intent = answerBy(id as string, 'confirm')
      const r = await runTurn(s, '我確認')
      expect(r.rejected, String(id)).toEqual(['回答確認：這個確認請求已經不在了'])
      expect(ofType(s, 'command_rejected')[0]!.source).toBe('intent')
    }
  })

  it('同一輪問兩次同一件事只建立一個請求；下一輪又問 → 新的請求、舊的作廢（永遠最多一個）', async () => {
    const { s, ai } = scriptedSession()
    ai.intent = j({ commands: [{ type: 'test_sign_contract', params: {}, ask: true }, { type: 'test_sign_contract', params: {}, ask: true }] })
    await runTurn(s, '簽嗎？簽嗎？')
    expect(s.state.pending).toHaveLength(1)
    const first = s.state.pending[0]!.id
    await runTurn(s, '還是想問')
    expect(s.state.pending).toHaveLength(1)
    expect(s.state.pending[0]!.id).not.toBe(first)
    expect(ofType(s, 'confirmation_expired').map((e) => e.payload.requestId)).toEqual([first])
  })

  it('請求存讀檔後仍在、下一輪照樣作廢；重新判定回答的那一輪：請求回來、再回答一次', async () => {
    const { s, ai } = scriptedSession()
    ai.intent = ASK
    await runTurn(s, '要不要簽呢')
    const loaded = saveAndLoad(s)
    expect(loaded.state.pending.map((p) => p.id)).toEqual(s.state.pending.map((p) => p.id))
    ai.intent = NONE
    const id = loaded.state.pending[0]!.id
    await runTurn(loaded, '簽', { commands: [answerCommand(id, 'confirm')] })
    expect(signed(loaded)).toBe(true)
    await rejudgeTurn(loaded)
    expect(signed(loaded)).toBe(true)
    expect(ofType(loaded, 'confirmed').map((e) => e.payload.requestId)).toEqual([id])
    eachBranchReplays(loaded)
  })

  it('性質：隨機的「問／直接做／回答（確認、拒絕、亂寫、別的 id）／不理」序列：每輪結束時留下的請求都是這一輪的、同一件事最多一個；每個請求最多結束一次；重播一致', async () => {
    for (const seed of [1, 2, 3, 4]) {
      const r = mulberry32(seed)
      const { s, ai } = scriptedSession()
      const base = structuredClone(s.state)
      for (let i = 0; i < 25; i++) {
        const cur = s.state.pending[0]?.id
        const k = Math.floor(r() * 7)
        ai.intent = [ASK, ASK, NONE, j({ commands: [{ type: 'test_sign_contract', params: {} }] }), answerBy(cur, pickOf(r, ['confirm', 'decline'])), answerBy(cur, 'maybe'), answerBy('cf1', 'confirm')][k]!
        const ui = r() < 0.2 && cur ? [answerCommand(cur, pickOf(r, ['confirm', 'decline'] as const))] : []
        await runTurn(s, `第 ${i} 輪`, { commands: ui })
        for (const p of s.state.pending) expect(p.turn).toBe(s.state.turn)
        const keys = s.state.pending.map((p) => p.command.type + j(p.command.params))
        expect(new Set(keys).size).toBe(keys.length)
      }
      const ends = s.state.events.filter((e) => ['confirmed', 'declined', 'confirmation_expired'].includes(e.type)).map((e) => String(e.payload.requestId))
      expect(new Set(ends).size).toBe(ends.length)
      // 合約只簽一次
      expect(ofType(s, 'test_contract_signed').length).toBeLessThanOrEqual(1)
      replays(s, base)
    }
  })
})

// ============================================================================================
// S4 撤銷鏈（01 §4.4；INV-13）
// ============================================================================================

describe('S4 撤銷鏈（INV-13）', () => {
  /** 一輪萃取：到一個新地點、建一個新人物、給周以寧加一個稱呼、一條事實、精力 −10 */
  async function richTurn() {
    const { s, ai } = scriptedSession()
    ai.extraction = j({
      scene: { location: '巷口的麵攤', description: '老闆會多給一顆滷蛋' },
      characters: [
        { new: true, name: '麵攤老闆', age: 50, role: 'present' },
        { id: 'roommate_zhou', role: 'present', aliases: ['寧寧'] },
      ],
      npcNotes: [{ id: 'roommate_zhou', note: '不吃香菜' }],
      facts: ['巷口有一家麵攤'],
      commands: [{ type: 'modify_energy', params: { delta: -10 } }],
    })
    const start = s.state.locationId
    const e0 = energy(s)
    await runTurn(s, '出去吃麵')
    return { s, ai, start, e0 }
  }

  it('地點的鏈：主角還在新地點時不能撤銷「新地點」；先撤銷「來到」，再撤銷「新地點」；紀要的地點跟著改；重播一致', async () => {
    const { s, start } = await richTurn()
    const created = ofType(s, 'location_created')[0]!
    const moved = ofType(s, 'moved').at(-1)!
    expect(undoChange(s, created.id)).toMatchObject({ ok: false, reason: '撤銷：現在退不乾淨，要退就「回到這一輪之前」' })
    expect(undoChange(s, moved.id).ok).toBe(true)
    expect(s.state.locationId).toBe(start)
    expect(s.state.records.at(-1)!.location).toBe(start)
    expect(undoChange(s, created.id).ok).toBe(true)
    expect(moduleCtx(s).entities.find('location', '巷口的麵攤')).toEqual([])
    eachBranchReplays(s)
  })

  it('撤銷的邊界：同一個變化撤銷兩次、撤銷「撤銷產生的變化」、撤銷 undone、撤銷時間、撤銷不存在／空白的 id、撤銷上一輪的變化 → 全部拒絕，狀態不變', async () => {
    const { s, ai } = await richTurn()
    const ev = ofType(s, 'energy_changed').find((e) => e.source === 'extraction')!
    expect(undoChange(s, ev.id).ok).toBe(true)
    const inverse = s.state.events.find((e) => e.causedBy === `undo:${ev.id}` && e.type === 'energy_changed')!
    const undone = ofType(s, 'undone').at(-1)!
    const time = ofType(s, 'time_advanced').at(-1)!
    const snapshot = j(coreOf(s.state))
    const why = (id: string) => undoChange(s, id).reason
    expect(why(ev.id)).toBe('撤銷：已經撤銷過了')
    expect(why(inverse.id)).toBe('撤銷：撤銷產生的變化不能再撤銷')
    expect(why(undone.id)).toMatch(/^撤銷：/)
    expect(why(time.id)).toBe('撤銷：這種變化不能單獨撤銷，要退就「回到這一輪之前」')
    for (const id of ['', 'ev0', 'ev999999', '__proto__']) expect(why(id)).toBe('撤銷：找不到這個變化')
    expect(j(coreOf(s.state))).toBe(snapshot)
    // 下一輪：上一輪的變化不能再撤銷
    ai.extraction = '{}'
    await runTurn(s, '回家')
    const fact = ofType(s, 'fact_added')[0]!
    expect(why(fact.id)).toBe('撤銷：只能撤銷最新一輪的變化')
  })

  it('性質：把這一輪所有能撤銷的變化以隨機順序反覆撤銷（含被擋的）：每個變化最多撤銷一次、最後沒有能撤銷的；萃取的結果全部回到這一輪之前；重播一致', async () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const r = mulberry32(seed)
      const { s, start, e0 } = await richTurn()
      const npcsBefore = Object.keys(s.state.npcs).filter((id) => s.state.npcs[id]!.origin === 'world')
      for (let round = 0; round < 10; round++) {
        const lines = turnChanges(s).filter((c) => c.kind === 'change')
        const shuffled = [...lines].sort(() => r() - 0.5)
        let any = false
        for (const l of shuffled) {
          const res = undoChange(s, l.eventId)
          if (res.ok) any = true
          else expect(res.reason).toMatch(/^撤銷：(已經撤銷過了|現在退不乾淨，要退就「回到這一輪之前」|這種變化不能單獨撤銷，要退就「回到這一輪之前」)$/)
        }
        if (!any) break
      }
      expect(turnChanges(s).some((c) => c.undoable)).toBe(false)
      const undone = ofType(s, 'undone').map((e) => String(e.payload.eventId))
      expect(new Set(undone).size).toBe(undone.length)
      expect(s.state.locationId).toBe(start)
      expect(energy(s)).toBe(e0)
      expect(Object.values(s.state.npcs).filter((n) => n.origin === 'narrative')).toEqual([])
      expect(Object.keys(s.state.npcs).filter((id) => s.state.npcs[id]!.origin === 'world')).toEqual(npcsBefore)
      expect(s.state.npcs.roommate_zhou!.aliases).not.toContain('寧寧')
      expect(s.state.npcs.roommate_zhou!.facts).toEqual([])
      expect(s.state.facts).not.toContain('巷口有一家麵攤')
      eachBranchReplays(s)
    }
  })
})

// ============================================================================================
// S5 分支時間線與 Swipe（ADR 0004；INV-14、INV-15）
// ============================================================================================

describe('S5 分支時間線與 Swipe（ADR 0004；INV-14、15）', () => {
  it('還沒有任何一輪：重生成、重新判定都丟錯、狀態不變；正文失敗的重生成不留下分支', async () => {
    const { s, ai } = scriptedSession()
    const before = j(s.state)
    await expect(regenerateTurn(s)).rejects.toThrow()
    await expect(rejudgeTurn(s)).rejects.toThrow()
    expect(j(s.state)).toBe(before)
    await runTurn(s, '你好')
    const branches = s.timeline.branches.length
    const events = allEvents(s).length
    ai.narration = ''
    await expect(regenerateTurn(s)).rejects.toThrow()
    await expect(rejudgeTurn(s)).rejects.toThrow()
    expect(s.timeline.branches).toHaveLength(branches)
    expect(allEvents(s)).toHaveLength(events)
  })

  it('同一輪重生成 20 次、重新判定 10 次（超過記憶體快照 8 份），中途存讀檔：31 個版本、id 唯一；切到每一版都拿回那一版的正文；重生成不重擲、重新判定重擲；每個分支都能從根重播', async () => {
    let n = 0
    const { s: s0, ai } = scriptedSession()
    ai.narration = () => `第 ${++n} 版的正文。`.repeat(5)
    ai.intent = j({ commands: [{ type: 'try_luck', params: {} }] })
    let s = s0
    await runTurn(s, '開場')
    await runTurn(s, '碰運氣')
    const first = Number(ofType(s, 'luck_rolled').at(-1)!.payload.roll)
    const rolls = new Set<number>()
    for (let i = 0; i < 30; i++) {
      if (i < 20) {
        const judged = Number(ofType(s, 'luck_rolled').at(-1)!.payload.roll)
        await regenerateTurn(s)
        // 重生成正文沿用判定（INV-14）：點數和這一版所在的判定相同
        expect(Number(ofType(s, 'luck_rolled').at(-1)!.payload.roll)).toBe(judged)
        if (i === 0) expect(judged).toBe(first)
      } else {
        await rejudgeTurn(s)
        rolls.add(Number(ofType(s, 'luck_rolled').at(-1)!.payload.roll))
      }
      if (i === 12) s = saveAndLoad(s)
    }
    const vs = turnVersions(s)
    expect(vs).toHaveLength(31)
    expect(new Set(vs.map((v) => v.versionId)).size).toBe(31)
    expect(vs.filter((v) => v.current)).toHaveLength(1)
    expect(vs.map((v) => v.kind).filter((k) => k === 'regenerate')).toHaveLength(20)
    expect(vs.map((v) => v.kind).filter((k) => k === 'rejudge')).toHaveLength(10)
    // 重新判定在新的序號上擲：10 次不會全部一樣
    expect(rolls.size).toBeGreaterThan(1)
    // 切到每一版：拿回那一版的正文；同一次判定（重生成）的版本擲骰相同
    const bodies = new Map<string, string>()
    for (const v of [...vs].reverse()) {
      switchVersion(s, v.versionId)
      const entry = s.state.narrative.at(-1)!
      expect(entry.versionId).toBe(v.versionId)
      expect(s.state.turn).toBe(2)
      bodies.set(v.versionId, entry.body)
    }
    expect(new Set(bodies.values()).size).toBe(31)
    switchVersion(s, vs[0]!.versionId)
    expect(Number(ofType(s, 'luck_rolled').at(-1)!.payload.roll)).toBe(first)
    seqUnique(s)
    eachBranchReplays(s)
  })

  it('切換版本到不存在的 id、空字串 → 丟錯、狀態不變；切到目前的版本是空操作', async () => {
    const { s } = scriptedSession()
    await runTurn(s, '你好')
    await regenerateTurn(s)
    const before = j(s.state)
    for (const id of ['', 't9v9', 't1v99', '__proto__']) expect(() => switchVersion(s, id)).toThrow()
    switchVersion(s, turnVersions(s).find((v) => v.current)!.versionId)
    expect(j(s.state)).toBe(before)
  })

  it('性質：隨機的「一輪／重生成／重新判定／切到隨機版本／存讀檔」：事件 seq 與 id 在所有分支間唯一、分支只增不減、每個分支都能重播、目前的版本只有一個', async () => {
    for (const seed of [11, 12, 13]) {
      const r = mulberry32(seed)
      const { s: s0, ai } = scriptedSession()
      let s = s0
      let branches = s.timeline.branches.length
      for (let i = 0; i < 25; i++) {
        ai.intent = pickOf(r, [NONE, j({ commands: [{ type: 'try_luck' }] }), j({ commands: [{ type: 'wait', params: { minutes: 30 } }] })])
        const k = r()
        if (k < 0.35 || s.state.turn === 0) await runTurn(s, `第 ${i} 步`)
        else if (k < 0.55) await regenerateTurn(s)
        else if (k < 0.7) await rejudgeTurn(s)
        else if (k < 0.9) {
          const vs = turnVersions(s)
          switchVersion(s, pickOf(r, vs).versionId)
        } else s = saveAndLoad(s)
        expect(s.timeline.branches.length).toBeGreaterThanOrEqual(branches)
        branches = s.timeline.branches.length
        if (s.state.turn > 0) expect(turnVersions(s).filter((v) => v.current)).toHaveLength(1)
      }
      seqUnique(s)
      eachBranchReplays(s)
    }
  })
})

// ============================================================================================
// S6 被拒絕的指令整個退回（ADR 0016；INV-29）
// ============================================================================================

const HALF = 'test.half'
interface HalfState {
  log: string[]
  nested: { a: number; list: number[] }
  followed: number
  subbed: number
}
/**
 * resolve 做到一半才被拒絕的指令：發事件（改模組狀態與巢狀物件）、寫事實與鉤子、送後續指令、觸發訂閱、擲骰，
 * 最後依 params.fail：'scene'（要玩家開口的模式由系統進入 → SceneError）、'roll'（萃取擲骰 → RollError）、'none'（成功）
 */
const halfModule: GameModule<HalfState> = {
  id: HALF,
  name: '半套（測試）',
  tier: 'common',
  dependencies: ['test.scene'],
  initState: () => ({ log: [], nested: { a: 0, list: [] }, followed: 0, subbed: 0 }),
  events: {
    half_step: (st, e) => {
      const m = st.modules[HALF] as HalfState
      m.log = [...m.log, String(e.payload.tag)]
      m.nested.a += 1
      m.nested.list.push(Number(e.payload.roll))
    },
    half_followed: (st) => void ((st.modules[HALF] as HalfState).followed += 1),
    half_subbed: (st) => void ((st.modules[HALF] as HalfState).subbed += 1),
  },
  commands: [
    {
      type: 'half',
      tier: 1,
      label: '半套',
      description: '測試用',
      params: {},
      sources: ['ui', 'intent', 'extraction', 'system', 'director'],
      resolve(ctx, cmd, out) {
        const roll = cmd.source === 'extraction' ? 0 : ctx.rng.int(1, 100)
        ctx.emit('half_step', { tag: String(cmd.params.tag ?? 'x'), roll })
        ctx.emit('npc_noted', { npcId: 'roommate_zhou', note: '半套的筆記' })
        out.facts.push('半套的事實')
        out.hooks.push({ ai: '半套的鉤子', player: '半套' })
        ctx.dispatch('half_follow', {})
        if (cmd.params.fail === 'scene') ctx.scene.enter('test_date', { participants: ['roommate_zhou'] })
        if (cmd.params.fail === 'roll') ctx.rng.next()
      },
    },
    {
      type: 'half_follow',
      tier: 1,
      label: '後續',
      description: '測試用',
      params: {},
      sources: ['system'],
      resolve: (ctx) => void ctx.emit('half_followed'),
    },
  ],
  subscribe: [{ id: 'half.sub', events: ['half_step'], run: (ctx) => void ctx.emit('half_subbed') }],
}

describe('S6 被拒絕的指令整個退回（ADR 0016；INV-29）', () => {
  const setup = () => testSession({}, [energyFixture, sceneFixture, halfModule])
  const half = (s: Session) => s.state.modules[HALF] as HalfState

  for (const [fail, source, why] of [
    ['scene', 'system', '半套：進入約會要等玩家開口'],
    ['scene', 'director', '半套：進入約會要等玩家開口'],
    ['scene', 'extraction', '半套：場景的開始與結束要在寫正文之前決定，正文寫的不算'],
    ['roll', 'extraction', null],
  ] as const) {
    it(`resolve 做到一半被拒絕（${fail}，來源 ${source}）：狀態、事件、序號、事實、鉤子、佇列全部退回，只留 command_rejected；物件參照不變；重播一致`, () => {
      const { session: s } = setup()
      const base = structuredClone(s.state)
      run1(s, cmd('half', { tag: 'ok' }, 'intent')) // 先成功一次（模組狀態有內容）
      run1(s, cmd('end_scene', {}, 'ui'))
      const mod = half(s)
      const nested = mod.nested
      const zhou = s.state.npcs.roommate_zhou
      const before = structuredClone(s.state)
      const out = resolveCommands(s, [cmd('half', { tag: 'bad', fail }, source)], { ambient: false })
      expect(out.rejected).toHaveLength(1)
      if (why) expect(out.rejected[0]).toBe(why)
      else expect(out.rejected[0]).toMatch(/^半套：/)
      expect(out.facts).toEqual([])
      expect(out.hooks).toEqual([])
      expect(s.state.events.slice(before.events.length).map((e) => e.type)).toEqual(['command_rejected'])
      expect(s.state.nextSeq).toBe(before.nextSeq + 1)
      expect(s.state.events.at(-1)!.seq).toBe(before.nextSeq)
      const { events: _a, nextSeq: _b, ...restAfter } = s.state
      const { events: _c, nextSeq: _d, ...restBefore } = before
      expect(restAfter).toEqual(restBefore)
      expect(half(s)).toBe(mod)
      expect(half(s).nested).toBe(nested)
      expect(s.state.npcs.roommate_zhou).toBe(zhou)
      expect(s.state.scene).toBeUndefined()
      replays(s, base)
    })
  }

  it('resolve 先結束目前的模式（或先進入引擎模式）再被擋：模式回到原本那一個（同一個物件），進出事件都不留', () => {
    const flip: GameModule = {
      id: 'test.flip',
      name: '翻轉',
      tier: 'common',
      dependencies: ['test.scene'],
      commands: [
        {
          type: 'flip',
          tier: 1,
          label: '翻轉',
          description: '',
          params: {},
          sources: ['system', 'ui'],
          resolve(ctx, c) {
            if (c.params.first === 'exit') ctx.scene.exit('先結束')
            else ctx.scene.enter('test_encounter')
            ctx.scene.enter('test_date', { participants: ['roommate_zhou'] })
          },
        },
      ],
    }
    // 沒有模式時：先進入偶遇（引擎可以）、再進入約會（系統不行）→ 退回，沒有模式
    const { session: s } = testSession({}, [energyFixture, sceneFixture, flip])
    expect(run1(s, cmd('flip', { first: 'enter' }, 'system')).rejected).toEqual(['翻轉：進入約會要等玩家開口'])
    expect(s.state.scene).toBeUndefined()
    expect('scene' in s.state).toBe(false)
    expect(ofType(s, 'scene_started')).toHaveLength(0)
    // 約會中：系統先結束約會、再進入約會（不行）→ 退回，約會留著（同一個物件）
    run1(s, cmd('start_date', { with: 'roommate_zhou' }, 'ui'))
    const scene = s.state.scene
    const n = s.state.events.length
    expect(run1(s, cmd('flip', { first: 'exit' }, 'system')).rejected).toEqual(['翻轉：進入約會要等玩家開口'])
    expect(s.state.scene).toBe(scene)
    expect(s.state.events.slice(n).map((e) => e.type)).toEqual(['command_rejected'])
  })

  it('被拒絕之後的下一次擲骰照常：點數由下一個事件的序號決定（第 0 次），和沒有發生過那一半的擲骰無關', () => {
    const { session: s } = setup()
    run1(s, cmd('half', { fail: 'scene' }, 'system'))
    const seq = s.state.nextSeq
    run1(s, cmd('try_luck', {}, 'ui'))
    const e = ofType(s, 'luck_rolled').at(-1)!
    expect(e.seq).toBe(seq)
    expect(Number(e.payload.roll)).toBe(1 + Math.floor(rngUnit(s.state.seed, seq, 0) * 100))
  })

  it('在模式中被拒絕：原本的模式留著（不會被「換成」新模式的結束事件帶走）', () => {
    const { session: s } = setup()
    run1(s, cmd('start_date', { with: 'roommate_zhou' }, 'ui'))
    expect(s.state.scene?.mode).toBe('test_date')
    const scene = s.state.scene
    const n = s.state.events.length
    // 玩家在約會中送模式不允許的指令：resolve 之前就被擋
    expect(run1(s, cmd('half', { fail: 'scene' }, 'intent')).rejected).toEqual(['半套：約會中不能這樣做'])
    // 系統的指令不受模式的指令清單限制，resolve 到一半要再進入約會 →「已經在約會裡了」，整個退回
    expect(run1(s, cmd('half', { fail: 'scene' }, 'system')).rejected).toEqual(['半套：已經在約會裡了'])
    expect(s.state.scene).toBe(scene)
    expect(s.state.events.slice(n).map((e) => e.type)).toEqual(['command_rejected', 'command_rejected'])
    // 偶遇中（引擎開始的模式）：系統要進入約會被擋在結束偶遇之前，偶遇留著
    const { session: t } = setup()
    resolveCommands(t, [cmd('start_date', { with: 'roommate_zhou' }, 'ui'), cmd('end_scene', {}, 'ui')], { ambient: false })
    // 碰運氣成功 → 訂閱進入偶遇（引擎開始的模式）
    for (let i = 0; i < 20 && !t.state.scene; i++) run1(t, cmd('try_luck', {}, 'ui'))
    expect(t.state.scene?.mode).toBe('test_encounter')
    expect(run1(t, cmd('half', { fail: 'scene' }, 'system')).rejected).toEqual(['半套：進入約會要等玩家開口'])
    expect(t.state.scene?.mode).toBe('test_encounter')
    expect(ofType(t, 'scene_ended')).toHaveLength(1)
  })

  it('一批指令裡夾著被拒絕的：前後成功的照常，被拒絕的那一個不留痕跡；後續指令與訂閱只跑成功的', () => {
    const { session: s } = setup()
    const out = resolveCommands(s, [cmd('half', { tag: 'a' }, 'intent'), cmd('half', { tag: 'b', fail: 'scene' }, 'system'), cmd('half', { tag: 'c' }, 'intent')], { ambient: false })
    expect(half(s).log).toEqual(['a', 'c'])
    expect(half(s).nested.a).toBe(2)
    expect(half(s).followed).toBe(2)
    expect(half(s).subbed).toBe(2)
    expect(out.facts).toEqual(['半套的事實', '半套的事實'])
    expect(out.rejected).toEqual(['半套：進入約會要等玩家開口'])
    const seqs = s.state.events.map((e) => e.seq)
    expect(seqs).toEqual(seqs.map((_, i) => seqs[0]! + i)) // 序號連續，沒有被吃掉的洞
  })

  it('性質：隨機來源、隨機成敗的 half 指令 80 個：成功的次數 = 模組記錄的次數；被拒絕的不留下任何事件；序號連續；重播一致', () => {
    for (const seed of [1, 2, 3]) {
      const r = mulberry32(seed)
      const { session: s } = setup()
      const base = structuredClone(s.state)
      let ok = 0
      for (let i = 0; i < 80; i++) {
        const source = pickOf(r, ['ui', 'intent', 'system', 'director', 'extraction'] as const)
        const fail = pickOf(r, ['none', 'none', 'scene', 'roll'] as const)
        const n = s.state.events.length
        const willFail = (fail === 'scene' && source !== 'ui' && source !== 'intent') || (fail === 'roll' && source === 'extraction')
        const out = run1(s, cmd('half', { tag: String(i), fail }, source))
        if (out.rejected.length) {
          const added = s.state.events.slice(n).map((e) => e.type)
          expect(added.filter((t) => t !== 'command_rejected')).toEqual([])
        } else ok++
        if (fail === 'none') expect(out.rejected).toEqual([])
        if (willFail) expect(out.rejected).toHaveLength(1)
        // 約會中（ui / intent 成功進入）時結束它，讓下一次的 scene 失敗只看來源
        if (s.state.scene) run1(s, cmd('end_scene', {}, 'ui'))
      }
      expect(half(s).log).toHaveLength(ok)
      const seqs = s.state.events.map((e) => e.seq)
      expect(seqs).toEqual(seqs.map((_, i) => seqs[0]! + i))
      replays(s, base)
    }
  })
})

// ============================================================================================
// S7b 實體的辨識：名字、別名、同名（ADR 0009、0015；INV-23、INV-28）
// ============================================================================================

describe('S7b 實體的辨識：名字的寫法變體、別名、同名（INV-23、28）', () => {
  const npcs = (s: Session) => Object.values(s.state.npcs)
  const created = (s: Session) => npcs(s).filter((n) => n.origin === 'narrative')

  it('同一個人的各種寫法（簡體、全形、空白、間隔號、引號、別名的簡體）都認成名單上的那一位：不建新人物、不加重複的別名', async () => {
    const { s, ai } = scriptedSession()
    for (const name of ['周以宁', '周 以寧', '周·以寧', '「周以寧」', '周　以寧', '小周', '以宁', '周小姐']) {
      ai.extraction = j({ characters: [{ name, role: 'present' }] })
      const r = await runTurn(s, `遇到${name}`)
      expect(created(s), name).toEqual([])
      expect(r.record.characters.map((c) => c.id), name).toEqual(['roommate_zhou'])
    }
    expect(s.state.npcs.roommate_zhou!.aliases).toEqual(['以寧', '小周', '周小姐'])
    expect(ofType(s, 'npc_alias_added')).toHaveLength(0)
  })

  it('世界包還沒登場的角色：用全形或大小寫不同的名字提到時，登場的是世界包的那一位（不另外建檔）', async () => {
    const { s, ai } = scriptedSession()
    ai.narration = '吧台後面的阿ＫＥＮ朝你點點頭。'.repeat(3)
    ai.extraction = j({ characters: [{ name: '阿ＫＥＮ', role: 'present' }] })
    await runTurn(s, '去酒吧')
    expect(s.state.npcs.bartender_ken?.origin).toBe('world')
    expect(created(s)).toEqual([])
  })

  it('主角的名字與稱呼（含寫法變體）不建成人物；萃取標 new 的同名人物照樣建立，本輪變化多一行「和主角同名」（不能撤銷）', async () => {
    const { s, ai } = scriptedSession()
    for (const name of ['林夏', '林 夏', '「林夏」', 'ＬＩＮ']) {
      ai.extraction = j({ characters: [{ name, role: 'present' }] })
      await runTurn(s, '照鏡子')
    }
    // ＬＩＮ 不是主角的稱呼：照正文建檔
    expect(created(s).map((n) => n.name)).toEqual(['ＬＩＮ'])
    ai.extraction = j({ characters: [{ new: true, name: '林夏', age: 30, role: 'present' }] })
    const r = await runTurn(s, '遇到同名的人')
    expect(created(s).map((n) => n.name)).toEqual(['ＬＩＮ', '林夏'])
    const line = r.changes.find((c) => c.text === '新人物「林夏」和主角同名')!
    expect(line.undoable).toBe(false)
  })

  it('主角的稱呼：別人的名字（含寫法變體）不會變成主角的稱呼；記下的稱呼（寫法變體）之後不會建成人物', async () => {
    const { s, ai } = scriptedSession()
    ai.extraction = j({ characters: [{ id: 'pc', aliases: ['周以宁', '周 以寧', '阿Ｋｅｎ', '阿夏', '夏', '阿 夏'] }] })
    await runTurn(s, '大家叫我阿夏')
    expect(s.state.protagonist.aliases).toEqual(['阿夏'])
    ai.extraction = j({ characters: [{ name: '阿 夏', role: 'present' }] })
    await runTurn(s, '照鏡子')
    expect(Object.values(s.state.npcs).filter((n) => n.origin === 'narrative')).toEqual([])
  })

  it('BND-9：名單上別人的稱呼（別名「小周」）不會變成主角的稱呼（警告）；之後正文寫「小周」認得是周以寧（ADR 0019）', async () => {
    const { s, ai } = scriptedSession()
    ai.extraction = j({ characters: [{ id: 'pc', aliases: ['小周'] }] })
    const r1 = await runTurn(s, '萃取誤把周以寧的稱呼記到主角身上')
    expect(r1.warnings).toContain('「小周」是周以寧的稱呼，沒有記成林夏的稱呼')
    ai.extraction = j({ characters: [{ name: '小周', role: 'present' }] })
    const r = await runTurn(s, '小周回來了')
    expect(s.state.protagonist.aliases ?? []).not.toContain('小周')
    expect(r.record.characters.map((c) => c.id)).toEqual(['roommate_zhou'])
  })

  it('同名的兩位：第二位標 new 才另外建；之後只寫名字 → 取最近出現的那一位並警告；寫 id → 就是那一位', async () => {
    const { s, ai } = scriptedSession()
    ai.extraction = j({ characters: [{ new: true, name: '小雅', age: 25, description: '咖啡店店員', role: 'present' }] })
    await runTurn(s, '喝咖啡')
    ai.extraction = j({ characters: [{ name: '小雅', role: 'present' }] })
    await runTurn(s, '又遇到小雅')
    expect(created(s)).toHaveLength(1)
    ai.extraction = j({ characters: [{ new: true, name: '小雅', age: 31, description: '健身教練', role: 'present' }] })
    const r3 = await runTurn(s, '健身房的小雅')
    expect(created(s)).toHaveLength(2)
    expect(r3.changes.some((c) => c.text === '新人物「小雅」和既有人物同名')).toBe(true)
    const [cafe, gym] = created(s)
    ai.extraction = j({ characters: [{ name: '小雅', role: 'present' }] })
    const r4 = await runTurn(s, '小雅')
    expect(r4.warnings).toContain('「小雅」有 2 位，萃取沒有寫是哪一位：記在最近出現的那一位')
    expect(r4.record.characters.map((c) => c.id)).toEqual([gym!.id])
    ai.extraction = j({ characters: [{ id: cafe!.id, name: '小雅', role: 'present' }] })
    const r5 = await runTurn(s, '小雅')
    expect(r5.record.characters.map((c) => c.id)).toEqual([cafe!.id])
    expect(r5.warnings.join()).not.toContain('有 2 位')
  })

  it('地點的寫法變體（簡體、全形、別名的簡體）都是同一個地點：不建新地點，新的叫法記成別名', async () => {
    const { s, ai } = scriptedSession()
    for (const loc of ['四季国际中心 1F 大堂', '四季國際中心１Ｆ大堂', '一楼大堂', '1F大堂', 'fsic_1f']) {
      ai.extraction = j({ scene: { location: loc } })
      await runTurn(s, '去大堂')
      expect(s.state.locationId, loc).toBe('fsic_1f')
      ai.extraction = j({ scene: { location: 'old_compound' } })
      await runTurn(s, '回家')
    }
    expect(ofType(s, 'location_created')).toHaveLength(0)
    expect(ofType(s, 'location_alias_added')).toHaveLength(0)
  })

  it('別名不設個數上限（ADR 0021）：一次給 30 個新稱呼 → 全部記下；太短（1 字，辨識的正確性）、重複（寫法變體）、別人的名字、主角的名字都不算', async () => {
    const { s, ai } = scriptedSession()
    const many = Array.from({ length: 30 }, (_, i) => `阿寧${i}號`)
    ai.extraction = j({ characters: [{ id: 'roommate_zhou', role: 'present', aliases: ['她', '寧', '小周', '小 周', '阿Ken', '林夏', ...many] }] })
    await runTurn(s, '聊天')
    const aliases = s.state.npcs.roommate_zhou!.aliases!
    const world = s.world.characters.roommate_zhou!.aliases ?? []
    expect(aliases).toEqual([...world, ...many])
    expect(aliases.slice(0, 3)).toEqual(['以寧', '小周', '周小姐'])
    for (const bad of ['她', '寧', '小 周', '阿Ken', '林夏']) expect(aliases).not.toContain(bad)
  })
})

// ============================================================================================
// S8 新人物的年齡補 18（ADR 0015；INV-1）
// ============================================================================================

describe('S8 新人物的年齡（ADR 0015；INV-1）', () => {
  const cases: [string, unknown, number][] = [
    ['缺', undefined, 18],
    ['null', null, 18],
    ['0', 0, 18],
    ['-0', -0, 18],
    ['負數', -25, 18],
    ['下限−1', 17, 18],
    ['17.999', 17.999, 18],
    ['下限', 18, 18],
    ['小數', 18.9, 18],
    ['小數 25.5', 25.5, 25],
    ['字串', '25', 25],
    ['字串帶單位', '約 30 歲', 30],
    ['字串小數', '19.5歲', 19],
    ['全形數字', '２５歲', 18],
    ['中文數字', '二十五', 18],
    ['空字串', '', 18],
    ['只有空白', '   ', 18],
    ['布林', true, 18],
    ['陣列', [40], 18],
    ['物件', { age: 40 }, 18],
    ['極大', 1e9, 1e9],
    ['安全整數上限', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
    ['字串極大', '99999999999999999999', 1e20],
  ]
  for (const [label, age, want] of cases) {
    it(`萃取的新人物年齡 ${label}（${JSON.stringify(age)}）→ ${want}；建立成功、通過 checkAge`, () => {
      const { session: s } = testSession({})
      const r = run1(s, { id: 'x', type: 'create_npc', params: { name: '路人甲', age, description: '' }, source: 'extraction', tier: 3 })
      expect(r.rejected).toEqual([])
      const npc = Object.values(s.state.npcs).find((n) => n.name === '路人甲')!
      expect(npc.age).toBe(want)
      expect(checkAge(npc.age).ok).toBe(true)
    })
  }

  it('JSON 裡的 1e400（解析成 Infinity）與負的 1e400：照 18 建立', async () => {
    for (const lit of ['1e400', '-1e400']) {
      const { s, ai } = scriptedSession()
      ai.extraction = `{"characters":[{"new":true,"name":"路人乙","age":${lit},"role":"present"}]}`
      await runTurn(s, '路上')
      expect(Object.values(s.state.npcs).find((n) => n.name === '路人乙')!.age).toBe(18)
    }
  })

  it('性質：隨機的年齡輸入（數字、字串、各種型別）經意圖解析與萃取建立的人物，存進狀態的年齡一律是 ≥ 18 的整數、通過 checkAge；不會因為年齡被拒絕', () => {
    const r = mulberry32(31)
    const gen = (): unknown => {
      const k = Math.floor(r() * 8)
      const n = (r() - 0.5) * 10 ** Math.floor(r() * 12)
      return [n, Math.round(n), String(n), `${Math.round(n)} 歲`, null, undefined, [n], `abc${n}`][k]
    }
    const { session: s } = testSession({})
    for (let i = 0; i < 300; i++) {
      const age = gen()
      const res = run1(s, { id: `p${i}`, type: 'create_npc', params: { name: `人${i}`, age }, source: pickOf(r, ['extraction', 'intent'] as const), tier: 3 })
      expect(res.rejected, j(age)).toEqual([])
      expect(adultAge(age)).toBeGreaterThanOrEqual(18)
    }
    for (const n of Object.values(s.state.npcs)) {
      expect(Number.isInteger(n.age), String(n.age)).toBe(true)
      expect(checkAge(n.age).ok).toBe(true)
    }
  })
})

// ============================================================================================
// S9 訂閱深度上限 4（ADR 0012；INV-25）
// ============================================================================================

/** 鏈的一節：聽 listen、發 emit（計數放在自己的模組狀態） */
function link(id: string, listen: string, emitType: string): GameModule {
  return {
    id,
    name: id,
    tier: 'common',
    initState: () => ({ n: 0 }),
    events: { [emitType]: (st) => void ((st.modules[id] as { n: number }).n += 1) },
    subscribe: [{ id: `${id}.on_${listen}`, events: [listen], run: (ctx) => void ctx.emit(emitType) }],
  }
}
const kicker: GameModule = {
  id: 'test.kick',
  name: '起點',
  tier: 'common',
  events: { c0: () => {}, relayed: () => {} },
  commands: [
    { type: 'kick', tier: 1, label: '起點', description: '', params: {}, resolve: (ctx) => void ctx.emit('c0') },
    {
      // 後續指令的鏈：每一代再送下一個
      type: 'relay',
      tier: 1,
      label: '接力',
      description: '',
      params: {},
      sources: ['ui', 'system'],
      resolve(ctx, c) {
        const n = Number(c.params.n ?? 0)
        ctx.emit('relayed', { n })
        ctx.dispatch('relay', { n: n + 1 })
      },
    },
  ],
  ticks: [{ id: 'kick', interval: 'hour', run: (ctx) => void ctx.emit('c0') }],
}
/** c0 → c1 → … → c6，每一節一個模組 */
const chain = Array.from({ length: 6 }, (_, i) => link(`test.l${i + 1}`, `c${i}`, `c${i + 1}`))

describe(`S9 訂閱與後續指令的深度上限 SUBSCRIPTION_DEPTH_MAX = ${SUBSCRIPTION_DEPTH_MAX}（ADR 0012；INV-25）`, () => {
  const halted = (s: Session) => ofType(s, 'subscription_halted')

  it('一條 6 節的訂閱鏈：第 1～4 代執行（c1～c4），第 5 代停下（不發 c5），記一筆隱藏的 subscription_halted（gen 5）；重播一致、不再執行訂閱', () => {
    expect(SUBSCRIPTION_DEPTH_MAX).toBe(4)
    const { session: s } = testSession({}, [kicker, ...chain])
    const base = structuredClone(s.state)
    const out = run1(s, cmd('kick'))
    const types = s.state.events.map((e) => e.type)
    for (const t of ['c0', 'c1', 'c2', 'c3', 'c4']) expect(types).toContain(t)
    expect(types).not.toContain('c5')
    expect(halted(s)).toHaveLength(1)
    expect(halted(s)[0]!.payload).toMatchObject({ subscription: 'test.l5.on_c4', gen: SUBSCRIPTION_DEPTH_MAX + 1 })
    expect(halted(s)[0]!.visibility).toBe('hidden')
    expect(s.kernel.changeLines(moduleCtx(s), out.events).some((c) => c.eventId === halted(s)[0]!.id)).toBe(false)
    replays(s, base)
    expect(s.kernel.replay(base, s.state.events).events).toHaveLength(s.state.events.length)
  })

  it('後續指令的鏈：起點（第 0 代）＋第 1～4 代執行，第 5 代的指令不執行、記 subscription_halted（command）', () => {
    const { session: s } = testSession({}, [kicker])
    run1(s, cmd('relay', { n: 0 }))
    expect(ofType(s, 'relayed').map((e) => e.payload.n)).toEqual([0, 1, 2, 3, 4])
    expect(halted(s).map((e) => e.payload)).toEqual([expect.objectContaining({ command: 'relay', gen: 5, by: 'test.kick' })])
  })

  it('同一批的兩個起點各自從第 0 代算；tick 引起的鏈、管線直接寫入的事件引起的鏈也一樣受限', () => {
    const { session: s } = testSession({}, [kicker, ...chain])
    run1(s, cmd('kick'))
    run1(s, cmd('kick'))
    expect(ofType(s, 'c4')).toHaveLength(2)
    expect(halted(s)).toHaveLength(2)
    // tick（整點）
    const { session: t } = testSession({}, [kicker, ...chain])
    run1(t, cmd('advance_time', { minutes: 60 }, 'extraction'))
    expect(ofType(t, 'c4')).toHaveLength(1)
    expect(ofType(t, 'c5')).toHaveLength(0)
    // 管線在判定之外直接寫入（立刻執行訂閱）
    const { session: u } = testSession({}, [kicker, ...chain])
    moduleCtx(u).emit('c0')
    expect(ofType(u, 'c4')).toHaveLength(1)
    expect(ofType(u, 'c5')).toHaveLength(0)
  })

  it('扇出：第 4 代的事件有 3 個訂閱者 → 3 個都在第 5 代停下（3 筆 halted），第 4 代以前的都執行', () => {
    const fans = ['a', 'b', 'c'].map((x) => link(`test.fan_${x}`, 'c4', `fan_${x}`))
    const deep = ['a', 'b', 'c'].map((x) => link(`test.fan2_${x}`, `fan_${x}`, `fan2_${x}`))
    const { session: s } = testSession({}, [kicker, ...chain.slice(0, 4), ...fans, ...deep])
    run1(s, cmd('kick'))
    expect(ofType(s, 'c4')).toHaveLength(1)
    expect(['fan_a', 'fan_b', 'fan_c'].every((t) => ofType(s, t).length === 0)).toBe(true)
    expect(halted(s)).toHaveLength(3)
    // 扇出在第 4 代：3 個都執行（fan_*），它們的下一代（第 5 代）3 筆停下
    const fans3 = ['a', 'b', 'c'].map((x) => link(`test.fan_${x}`, 'c3', `fan_${x}`))
    const { session: t } = testSession({}, [kicker, ...chain.slice(0, 3), ...fans3, ...deep])
    run1(t, cmd('kick'))
    expect(['fan_a', 'fan_b', 'fan_c'].map((x) => ofType(t, x).length)).toEqual([1, 1, 1])
    expect(['fan2_a', 'fan2_b', 'fan2_c'].map((x) => ofType(t, x).length)).toEqual([0, 0, 0])
    expect(halted(t)).toHaveLength(3)
  })

  it('性質：隨機長度（1～8 節）的訂閱鏈：執行的節數 = min(長度, 4)，停下的筆數 = 長度 > 4 ? 1 : 0', () => {
    for (let len = 1; len <= 8; len++) {
      const links = Array.from({ length: len }, (_, i) => link(`test.p${i + 1}`, `c${i}`, `c${i + 1}`))
      const { session: s } = testSession({}, [kicker, ...links])
      run1(s, cmd('kick'))
      const ran = Array.from({ length: len }, (_, i) => ofType(s, `c${i + 1}`).length).filter(Boolean).length
      expect(ran, String(len)).toBe(Math.min(len, SUBSCRIPTION_DEPTH_MAX))
      expect(halted(s)).toHaveLength(len > SUBSCRIPTION_DEPTH_MAX ? 1 : 0)
    }
  })
})

// ============================================================================================
// S10 地點動作（ADR 0013；INV-26）
// ============================================================================================

const desk: GameModule = {
  id: 'test.desk',
  name: '書桌（測試）',
  tier: 'common',
  dependencies: ['test.energy'],
  // at: listed：只有地點列了這個動作才出現
  actions: [{ id: 'test.desk', label: '在書桌前休息', command: 'rest', at: 'listed', order: 5 }],
}
const withDesk = (w: World): World => ({ ...w, locations: { ...w.locations, old_compound: { ...w.locations.old_compound!, actions: ['test.desk'] } } })

/** 把精力調到 target（系統的 modify_energy，每次 ±30 分幾次也可以；系統的指令不受場景模式的指令清單限制） */
function setEnergy(s: Session, target: number) {
  for (let i = 0; i < 10 && energy(s) !== target; i++) run1(s, cmd('modify_energy', { delta: Math.max(-30, Math.min(30, target - energy(s))) }, 'system'))
  expect(energy(s)).toBe(target)
}

describe('S10 地點動作（ADR 0013；INV-26）', () => {
  it(`上班的門檻（精力 ≥ 15）：14 灰掉「精力不夠」、按下去丟出「上班：精力不夠」且不開始這一輪；15 可以按、按下去不被拒絕；0、100 也照規則`, async () => {
    for (const [e, disabled] of [
      [14, true],
      [15, false],
      [0, true],
      [100, false],
    ] as const) {
      const { s, fake } = scriptedSession()
      setEnergy(s, e)
      const work = availableActions(s).find((a) => a.id === 'test.work')!
      expect(work.disabled, String(e)).toBe(disabled ? '精力不夠' : undefined)
      const before = j({ state: s.state, timeline: s.timeline })
      if (disabled) {
        await expect(runAction(s, 'test.work')).rejects.toThrow(/^上班：精力不夠$/)
        expect(j({ state: s.state, timeline: s.timeline })).toBe(before)
      } else {
        const r = await runAction(s, 'test.work')
        expect(r.rejected).toEqual([])
        // 上班 −15，加上兩個小時的 tick（每小時 −2）
        expect(energy(s)).toBe(Math.max(0, e - 15 - 4))
        expect(fake.calls.filter((c) => c.task === 'intent')).toHaveLength(0)
      }
    }
  })

  it('不在清單上的動作（空字串、不存在、只在別的地點才有、只在模式中才有）：丟出「現在沒有這個動作」，不開始這一輪', async () => {
    const { s } = scriptedSession([energyFixture, sceneFixture, desk], { world: withDesk })
    expect(availableActions(s).map((a) => a.id)).toContain('test.desk')
    const before = j(s.state)
    for (const id of ['', 'nope', 'test.hold_hands', 'end_scene', '__proto__']) await expect(runAction(s, id), id).rejects.toThrow('現在沒有這個動作')
    expect(j(s.state)).toBe(before)
    run1(s, cmd('move', { to: 'fsic_1f' }, 'ui'))
    expect(availableActions(s).map((a) => a.id)).not.toContain('test.desk')
    await expect(runAction(s, 'test.desk')).rejects.toThrow('現在沒有這個動作')
  })

  it('性質：隨機的精力、地點、場景模式下，算清單不改狀態；灰掉的按下去丟出的就是「指令名稱：灰掉的理由」、狀態不變；能按的按下去，那個指令不被拒絕', async () => {
    for (const seed of [1, 2, 3]) {
      const r = mulberry32(seed)
      const { s } = scriptedSession([energyFixture, sceneFixture, desk], { world: withDesk })
      for (let i = 0; i < 20; i++) {
        setEnergy(s, Math.floor(r() * 101))
        if (r() < 0.3) run1(s, cmd('move', { to: pickOf(r, ['fsic_1f', 'old_compound', 'fsic_b1']) }, 'ui'))
        const snap = j(s.state)
        const list = availableActions(s)
        expect(j(s.state)).toBe(snap)
        expect(new Set(list.map((a) => a.id)).size).toBe(list.length)
        for (const a of list.filter((x) => x.disabled)) {
          await expect(runAction(s, a.id)).rejects.toThrow(s.kernel.rejectionText(a.command.type, a.disabled!))
          expect(j(s.state)).toBe(snap)
        }
        const ok = list.filter((x) => !x.disabled)
        if (ok.length) {
          const a = pickOf(r, ok)
          const label = s.kernel.command(a.command.type)!.label
          const res = await runAction(s, a.id)
          expect(res.rejected.filter((t) => t.startsWith(`${label}：`)), a.id).toEqual([])
        }
      }
      eachBranchReplays(s)
    }
  })
})

// ============================================================================================
// S11 場景模式一次一個（ADR 0014；INV-27）
// ============================================================================================

describe('S11 場景模式一次一個（ADR 0014；INV-27）', () => {
  const setup = () => testSession({}, [energyFixture, sceneFixture])

  it('偶遇中玩家開始約會：先結束偶遇（「換成約會」）再開始約會；任何時刻最多一個模式', () => {
    const { session: s } = setup()
    for (let i = 0; i < 20 && !s.state.scene; i++) run1(s, cmd('try_luck', {}, 'ui'))
    expect(s.state.scene?.mode).toBe('test_encounter')
    run1(s, cmd('start_date', { with: 'roommate_zhou' }, 'intent'))
    expect(s.state.scene?.mode).toBe('test_date')
    const ended = ofType(s, 'scene_ended').at(-1)!
    expect(ended.payload).toMatchObject({ label: '偶遇', reason: '換成約會' })
    expect(ended.seq).toBeLessThan(ofType(s, 'scene_started').at(-1)!.seq)
  })

  it('進出模式的來源邊界：已經在約會裡再開始約會、系統與導演開始約會、萃取開始或結束、沒有模式時結束 → 都拒絕，不留半套（沒有 date_started）', () => {
    const { session: s } = setup()
    const reject = (c: Command) => run1(s, c).rejected
    expect(reject(cmd('start_date', { with: 'roommate_zhou' }, 'system'))).toEqual(['約會：進入約會要等玩家開口'])
    expect(reject(cmd('start_date', { with: 'roommate_zhou' }, 'director'))).toEqual(['約會：進入約會要等玩家開口'])
    expect(reject(cmd('start_date', { with: 'roommate_zhou' }, 'extraction'))).toEqual(['約會：場景的開始與結束要在寫正文之前決定，正文寫的不算'])
    expect(reject(cmd('end_scene', {}, 'ui'))).toEqual(['結束場景：現在沒有進行中的場景'])
    expect(ofType(s, 'date_started')).toHaveLength(0)
    run1(s, cmd('start_date', { with: 'roommate_zhou' }, 'ui'))
    const n = ofType(s, 'date_started').length
    expect(reject(cmd('start_date', { with: 'roommate_zhou' }, 'ui'))).toEqual(['約會：約會中不能這樣做'])
    expect(reject(cmd('end_scene', {}, 'extraction'))).toHaveLength(1)
    expect(ofType(s, 'date_started')).toHaveLength(n)
    expect(s.state.scene?.mode).toBe('test_date')
    expect(reject(cmd('end_scene', {}, 'director'))).toEqual([])
    expect(s.state.scene).toBeUndefined()
  })

  it('性質：隨機來源、隨機的進出與行動（含模式的每一輪）：開始與結束嚴格交替、state.scene 和最後一個進出事件一致；要玩家開口的模式只由 ui / intent 進入；萃取從不進出；重播一致', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const r = mulberry32(seed)
      const { session: s } = setup()
      const base = structuredClone(s.state)
      for (let i = 0; i < 120; i++) {
        const source = pickOf(r, ['ui', 'intent', 'system', 'director', 'extraction'] as const)
        const c = pickOf(r, [
          cmd('start_date', { with: pickOf(r, ['roommate_zhou', '周以宁', 'nobody']) }, source),
          cmd('end_scene', {}, source),
          cmd('try_luck', {}, source),
          cmd('date_act', { act: '笑了' }, source),
          cmd('wait', { minutes: 10 }, source),
        ])
        resolveCommands(s, [c], { scene: r() < 0.5 })
        let open: GameEvent | null = null
        for (const e of s.state.events) {
          if (e.type === 'scene_started') {
            expect(open, `seed ${seed} step ${i}`).toBeNull()
            open = e
            expect(e.source).not.toBe('extraction')
            if ((e.payload.scene as { mode: string }).mode === 'test_date') expect(['ui', 'intent']).toContain(e.source)
          }
          if (e.type === 'scene_ended') {
            expect(open).not.toBeNull()
            expect(e.source).not.toBe('extraction')
            open = null
          }
        }
        expect(!!s.state.scene).toBe(!!open)
        if (open) expect(s.state.scene).toEqual((open as GameEvent).payload.scene)
      }
      replays(s, base)
    }
  })
})

// ============================================================================================
// S12 對抗性的 AI 回應（萃取、意圖解析）
// ============================================================================================

describe('S12 對抗性的 AI 回應', () => {
  it('萃取：同一個人寫兩次（不同的 role）→ 一個標籤、取最強的；同一個新的人寫兩次 → 只建一次；id 與寫法變體指向同一個人 → 一個標籤', async () => {
    const { s, ai } = scriptedSession()
    ai.extraction = j({
      characters: [
        { id: 'roommate_zhou', role: 'mentioned' },
        { id: 'roommate_zhou', role: 'present' },
        { name: '周以宁', role: 'remote' },
        { new: true, name: '王姐', age: 40, role: 'mentioned' },
        { new: true, name: '王姐', age: 41, role: 'present' },
        { name: '王 姐', role: 'mentioned' },
      ],
    })
    const r = await runTurn(s, '聊天')
    expect(r.record.characters.map((c) => [c.id, c.role])).toEqual([
      ['roommate_zhou', 'present'],
      [expect.stringMatching(/^npc_/), 'present'],
    ])
    expect(Object.values(s.state.npcs).filter((n) => n.name === '王姐')).toHaveLength(1)
  })

  it('萃取：欄位型別錯（characters 是物件／字串、元素是 null／數字、aliases 是字串、role 亂寫、new 是 "yes"、id 是數字）→ 不丟錯，看得懂的照記、看不懂的略過', async () => {
    for (const characters of [{ id: 'roommate_zhou' }, 'roommate_zhou', 42, [null, 7, 'x', [], { aliases: '小周' }], [{ id: 'roommate_zhou', role: 'boss', aliases: '小周、周周' }], [{ name: '老陳', new: 'yes', age: '五十' }], [{ id: 12345, name: '老陳' }]]) {
      const { s, ai } = scriptedSession()
      ai.extraction = j({ characters })
      const r = await runTurn(s, '聊天')
      for (const n of Object.values(s.state.npcs)) expect(checkAge(n.age).ok).toBe(true)
      for (const c of r.record.characters) expect(['present', 'mentioned', 'remote']).toContain(c.role)
    }
  })

  it('萃取：引用不存在的實體（筆記寫給不存在的 id、取消不存在的行程、角色寫了地點的 id、撤銷與回答確認）→ 不建檔、不執行，給人看的「沒有記錄」', async () => {
    const { s, ai } = scriptedSession()
    ai.extraction = j({
      characters: [{ id: 'fsic_1f', role: 'present' }],
      npcNotes: [{ id: 'npc_zzz', note: '不存在' }, { name: '不存在的人', note: '不存在' }],
      commands: [
        { type: 'cancel_calendar_entry', params: { id: 'cal_999' } },
        { type: 'undo', params: { eventId: 'ev1' } },
        { type: 'answer', params: { requestId: 'cf1', answer: 'confirm' } },
        { type: 'create_npc', params: { name: '' } },
        { type: 'no_such_command', params: {} },
      ],
    })
    const npcs = Object.keys(s.state.npcs).length
    const r = await runTurn(s, '隨便')
    expect(Object.keys(s.state.npcs)).toHaveLength(npcs)
    expect(r.warnings).toContain('萃取寫的人物「fsic_1f」不在名單上，沒有記錄')
    expect(ofType(s, 'npc_noted')).toHaveLength(0)
    expect(ofType(s, 'undone')).toHaveLength(0)
    expect(r.rejected).toHaveLength(5)
    for (const line of r.changes.filter((c) => c.kind === 'rejected')) expect(line.text).toMatch(/^沒有記錄：/)
  })

  it('萃取：超長的字串（地點名 1 萬字、描述 1 萬字、50 個 1 萬字的別名、1 萬字的事實與筆記與一句話）→ 都截在安全網（ADR 0021），紀要 ≤ 120 字', async () => {
    const { s, ai } = scriptedSession()
    const big = '長'.repeat(10_000)
    ai.extraction = j({
      scene: { location: `巷${big}`, description: big, aliases: Array.from({ length: 50 }, (_, i) => `${i}${big}`) },
      characters: [{ new: true, name: `人${big}`, age: 30, description: big, aliases: [big, `別${big}`], role: 'present' }],
      npcNotes: [{ id: 'roommate_zhou', note: big }],
      facts: [big, `${big}2`],
      narrativeLine: big,
    })
    const r = await runTurn(s, '走')
    const place = moduleCtx(s).entities.list('location').find((l) => l.name.startsWith('巷'))!
    expect([...place.name].length).toBeLessThanOrEqual(PLACE_NAME_MAX)
    expect(place.aliases.every((a) => [...a].length <= PLACE_NAME_MAX)).toBe(true)
    // 別名的個數不設上限：50 個都記（ADR 0021）
    expect(place.aliases).toHaveLength(50)
    const npc = Object.values(s.state.npcs).find((n) => n.origin === 'narrative')!
    expect([...npc.name].length).toBeLessThanOrEqual(NPC_NAME_MAX)
    expect([...npc.description].length).toBeLessThanOrEqual(NPC_DESC_MAX)
    expect((npc.aliases ?? []).every((a) => [...a].length <= NPC_NAME_MAX)).toBe(true)
    expect(s.state.npcs.roommate_zhou!.facts.every((f) => [...f.text].length <= EXTRACT_TEXT_MAX)).toBe(true)
    expect(r.record.text.length).toBeLessThanOrEqual(120)
    expect(r.record.narrativeLine.length).toBeLessThanOrEqual(EXTRACT_TEXT_MAX)
    for (const f of s.state.facts) expect([...f].length).toBeLessThanOrEqual(EXTRACT_TEXT_MAX)
  })

  it('萃取：300 條事實（含重複）→ 重複的只記一次；本輪變化與紀要不炸（條數不設上限：使用者裁決，ADR 0019）', async () => {
    const { s, ai } = scriptedSession()
    ai.extraction = j({ facts: Array.from({ length: 300 }, (_, i) => `事實${i % 100}`) })
    const r = await runTurn(s, '回想')
    expect(s.state.facts).toHaveLength(100)
    expect(r.record.text.length).toBeLessThanOrEqual(120)
  })

  it('意圖解析：params 帶 __proto__、constructor 的鍵 → 不污染原型；同一個指令重複送 → 各自走驗證', async () => {
    const { s, ai } = scriptedSession()
    ai.intent = '{"commands":[{"type":"wait","params":{"minutes":5,"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":2}}}},{"type":"wait","params":{"minutes":5}},{"type":"start_date","params":{"with":"roommate_zhou"}}]}'
    const t0 = s.state.time
    await runTurn(s, '等一下')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect((Object.prototype as unknown as Record<string, unknown>).polluted).toBeUndefined()
    expect(s.state.time - t0).toBe(10)
  })

  it('意圖解析：一輪送 50 個 wait 9999 → 每一個照記，合計推進 50×9999 分鐘（一次與一輪的合計都不設上限：使用者裁決，ADR 0019、0021）', async () => {
    const { s, ai } = scriptedSession()
    ai.intent = j({ commands: Array.from({ length: 50 }, () => ({ type: 'wait', params: { minutes: 9999 } })) })
    const t0 = s.state.time
    const r = await runTurn(s, '睡很久')
    expect(r.rejected).toEqual([])
    expect(r.brief.time - t0).toBe(50 * 9999)
  })

  it('意圖解析：引用不存在的實體（約會對象、移動目的地、取消行程、回答確認）→ 「沒有發生」，給人看的一句話、不出現指令 id', async () => {
    const { s, ai } = scriptedSession([energyFixture, sceneFixture])
    ai.intent = j({
      commands: [
        { type: 'start_date', params: { with: 'npc_nobody' } },
        { type: 'move', params: { to: '月球' } },
        { type: 'cancel_calendar_entry', params: { id: 'cal_x' } },
        { type: 'answer', params: { requestId: 'cf_x', answer: 'confirm' } },
      ],
    })
    const r = await runTurn(s, '亂來')
    expect(r.rejected).toHaveLength(4)
    expect(r.rejected[0]).toBe('約會：沒有這個人')
    expect(r.rejected[1]).toBe('移動：沒有「月球」這個地點')
    for (const t of r.rejected) expect(t).not.toMatch(/start_date|cancel_calendar_entry|cf_x|intent|extraction/)
    expect(s.state.scene).toBeUndefined()
  })

  it('BND-6：拒絕理由回顯 AI 寫的原文時要截短：1 萬字的地點名、時刻、日期 → 給人看的那一行（本輪變化、判定摘要的「沒有發生」）不超過 200 字', async () => {
    const { s, ai } = scriptedSession()
    const big = '九'.repeat(10_000)
    ai.intent = j({ commands: [{ type: 'move', params: { to: big } }, { type: 'add_calendar_entry', params: { title: '約', day: big, time: '20:00' } }] })
    ai.extraction = j({ scene: { time: big } })
    const r = await runTurn(s, '走')
    expect(r.rejected).toHaveLength(3)
    for (const t of r.rejected) expect(t.length).toBeLessThanOrEqual(200)
    for (const c of r.changes) expect(c.text.length).toBeLessThanOrEqual(200)
  })
})
