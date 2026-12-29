// 邊界測試（lic-boundary）：M1 的核心——指令與驗證（01 章 §3.3、§3.4）、地點與時間（01 章 §4.2）、
// 年齡（16 章 §1）、行事曆（06 章 §7、ADR 0006）、回合紀要的長度（02 章 §2.2.1）、L3 實體的結構檢查（ADR 0009）。
//
// 1. 邊界值：下限、下限−1、上限、上限+1、零、空、極大。
// 2. 對抗性的 AI 回應（假的 AI 服務）：壞掉的 JSON、少欄位、型別錯、不存在的 id、超出上限、未滿 18 歲的新角色、
//    萃取自行快轉或倒退時間、萃取送判定類的行動與重大決定、意圖送不存在的指令、空白正文、拒絕（stop reason refusal）。
// 3. 性質測試：隨機的指令序列與隨機的「一輪／重生成／重新判定／切換版本／存讀檔」序列下，不變式永遠成立。
//
// 找到的問題報告在 dev/bugs/；BND-1～5 的重現在 M1 收尾修正批（ADR 0018）修好後移到 tests/boundary/m1-bugs.test.ts。

import { describe, expect, it } from 'vitest'
import { inSequence, type FakeReply } from '../../src/ai/fake'
import { AiRouter, defaultAiConfig } from '../../src/ai/router'
import type { ChatRequest, Provider } from '../../src/ai/types'
import type { Command, GameEvent } from '../../src/core/types'
import { adultAge, checkAge, MIN_AGE } from '../../src/core/validate'
import { formatWorldTime, GAME_TIME_MAX, MINUTES_PER_DAY, parseClock, type LocationDef } from '../../src/kernel'
import { CALENDAR_ID, TITLE_MAX, type CalendarState } from '../../src/modules/core/calendar'
import { NPC_DESC_MAX, NPC_NAME_MAX } from '../../src/modules/core/people'
import { PLACE_DESC_MAX, PLACE_NAME_MAX } from '../../src/modules/core/space'
import { RECORD_MAX } from '../../src/pipeline/bookkeep'
import { EXTRACT_TEXT_MAX } from '../../src/pipeline/extract'
import { resolveCommands } from '../../src/pipeline/resolve'
import { moduleCtx, type Session } from '../../src/pipeline/session'
import { allEvents } from '../../src/pipeline/timeline'
import { regenerateTurn, rejudgeTurn, runTurn, switchVersion, turnVersions } from '../../src/pipeline/turn'
import type { TaskId } from '../../src/prompts/types'
import { energyFixture, ENERGY_FIXTURE_ID, type EnergyFixtureState } from '../../src/testing/fixtures'
import { loadWorld } from '../../src/world/load'
import { coreOf, dataPath, eachBranchReplays, energy, readJson, saveAndLoad, testSession, fullBase } from '../helpers'

const NAR = '你在走廊上遇見了一個人，兩人站在窗邊聊了很久。'.repeat(3)
const NONE = '{"commands":[]}'
const j = (o: unknown) => JSON.stringify(o)
const cmd = (type: string, params: Record<string, unknown>, source: Command['source'] = 'extraction', id = `${type}-${source}-${Math.random().toString(36).slice(2, 7)}`): Command => ({ id, type, params, source, tier: 1 })
const run1 = (s: Session, c: Command) => resolveCommands(s, [c], { ambient: false })
const at = (s: Session, t = s.state.time) => formatWorldTime(s.world.calendar, t)
const dayOf = (t: number) => Math.floor(t / MINUTES_PER_DAY)
/** 推進到今天（或明天）的某個時刻 */
function setClock(s: Session, hh: number, mm = 0) {
  const target = dayOf(s.state.time) * MINUTES_PER_DAY + hh * 60 + mm
  const m = target > s.state.time ? target - s.state.time : target + MINUTES_PER_DAY - s.state.time
  if (m > 0) run1(s, cmd('advance_time', { minutes: m }))
}

/** 測試裡產生隨機操作用的小亂數（和引擎的亂數無關） */
function mulberry32(a: number) {
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 可以指定 stop reason 的假服務（createFakeProvider 一律回 end_turn） */
function scripted(replies: Partial<Record<TaskId, FakeReply>>, stops: Partial<Record<TaskId, string>> = {}): Provider & { calls: ChatRequest[] } {
  const calls: ChatRequest[] = []
  return {
    id: 'anthropic',
    calls,
    async chat(req) {
      calls.push(req)
      const r = replies[req.task]
      const text = typeof r === 'function' ? r(req) : (r ?? '')
      return { text, stopReason: stops[req.task] ?? 'end_turn', model: req.model, usage: {} }
    },
  }
}

function withProvider(p: Provider) {
  const { session } = testSession({}, [energyFixture])
  session.ai = new AiRouter(defaultAiConfig(), [p])
  return session
}

// ============================================================================================
// 邊界表（每一列一個 describe；出處寫在名稱上）
// ============================================================================================

describe('B1 一次等待（01 §3.4；ADR 0021：一次等多久寫在提示詞，程式只擋看不懂、不是正的、超出遊戲能記錄的時間）', () => {
  const cases: [unknown, number | 'reject' | 'overflow' | 'ask'][] = [
    [0, 'reject'], // 零
    [-1, 'reject'], // 下限−1（下限是 1）
    [0.49, 'reject'], // 四捨五入成 0
    [0.5, 1],
    [1, 1], // 下限
    [720, 720], // 舊的上限：照記
    [721, 721], // 舊的上限+1：不擋
    [3000, 3000],
    [7 * MINUTES_PER_DAY, 7 * MINUTES_PER_DAY],
    [30 * MINUTES_PER_DAY, 30 * MINUTES_PER_DAY], // 不問的最大值（ADR 0061）
    [30 * MINUTES_PER_DAY + 1, 'ask'],
    [1e9, 'ask'], // 極大：先問玩家，不是拒絕
    [GAME_TIME_MAX, 'overflow'], // 推進之後超出 GAME_TIME_MAX（結構）
    [1e300, 'overflow'],
    ['30', 30],
    ['30分鐘', 'reject'], // 型別錯（帶單位）
    ['', 'reject'], // 空
    [null, 'reject'],
    [undefined, 'reject'],
  ]
  for (const [minutes, want] of cases) {
    it(`意圖解析送 wait ${JSON.stringify(minutes)} → ${want}`, () => {
      const { session: s } = testSession({})
      const t = s.state.time
      const r = run1(s, cmd('wait', { minutes }, 'intent'))
      if (want === 'ask') {
        expect(r.rejected).toEqual([])
        expect(r.pending).toHaveLength(1)
        expect(s.state.time).toBe(t)
        // 玩家確認後照等，不設上限
        run1(s, cmd('answer', { requestId: r.pending[0]!.id, answer: 'confirm' }, 'ui'))
        expect(s.state.time - t).toBe(minutes)
      } else if (want === 'reject' || want === 'overflow') {
        expect(r.rejected).toEqual([want === 'reject' ? '等待：時間無效' : '等待：時間超出遊戲能記錄的範圍'])
        expect(s.state.time).toBe(t)
      } else {
        expect(r.rejected).toEqual([])
        expect(s.state.time - t).toBe(want)
        const adv = s.state.events.filter((e) => e.type === 'time_advanced')
        expect(adv.map((e) => e.payload.minutes)).toEqual([want])
      }
    })
  }

  it('萃取、介面送的 wait 也不設上限（721、3000、一週）；萃取的照正文記成時間推進', () => {
    for (const source of ['extraction', 'ui'] as const)
      for (const m of [721, 3000, 7 * MINUTES_PER_DAY]) {
        const { session: s } = testSession({})
        const t = s.state.time
        expect(run1(s, cmd('wait', { minutes: m }, source)).rejected).toEqual([])
        expect(s.state.time - t).toBe(m)
        expect(s.state.events.some((e) => e.type === 'time_advanced' && e.source === source)).toBe(true)
      }
  })

  it('一次等多久寫在 wait 的參數說明（意圖解析看得到）；程式裡沒有合理性的上限', () => {
    const { session: s } = testSession({})
    const desc = s.kernel.describe('intent')
    expect(desc).toMatch(/- wait：[^\n]*一般一次在 12 小時以內/)
    expect(s.kernel.command('wait')?.plausibility).toBeUndefined()
  })
})

describe('B2 年齡 MIN_AGE = 18（16 §1、01 §3.4；INV-1）', () => {
  it('checkAge：17 / 17.999 拒絕；18、18.0、極大通過；非數字（字串、NaN、Infinity、空）一律拒絕', () => {
    expect(MIN_AGE).toBe(18)
    for (const bad of [17, 17.999, 0, -18, Number.NaN, Infinity, -Infinity, '18', '', null, undefined, [18], { age: 18 }]) expect(checkAge(bad).ok, String(bad)).toBe(false)
    for (const good of [18, 18.0, 18.5, 99, 3000, 1e9]) expect(checkAge(good).ok, String(good)).toBe(true)
  })

  it('adultAge：任何輸入的結果都是 ≥ 18 的整數、通過 checkAge（下限−1、下限、小數、字串、負數、陣列、物件）', () => {
    const inputs: unknown[] = [17, 17.999, 18, 18.0001, 18.999, 19, '17', '18', '18 歲', '十七歲', '17 或 18', '-30', -30, 0, '', ' ', null, undefined, true, [25], { n: 25 }, Number.NaN, Infinity, 1e400, '1e2', '0x20']
    for (const v of inputs) {
      const a = adultAge(v)
      expect(Number.isInteger(a), String(v)).toBe(true)
      expect(a, String(v)).toBeGreaterThanOrEqual(MIN_AGE)
      expect(checkAge(a).ok).toBe(true)
    }
    expect([adultAge(17), adultAge(18), adultAge(18.999), adultAge(19)]).toEqual([18, 18, 18, 19])
  })

  it('世界包的角色：18 收、17.99 與字串的 "18" 與缺少的略過；主角 17 開局設定略過（不修正）', () => {
    const base = fullBase()
    const extra = {
      id: 'boundary',
      characters: [
        { id: 'b18', name: '十八', age: 18 },
        { id: 'b1799', name: '差一點', age: 17.99 },
        { id: 'bstr', name: '字串', age: '18' },
        { id: 'bnone', name: '沒寫' },
      ],
    }
    const { world, problems } = loadWorld([base, extra])
    expect(world.characters.b18?.age).toBe(18)
    for (const id of ['b1799', 'bstr', 'bnone']) expect(world.characters[id], id).toBeUndefined()
    expect(problems.filter((p) => /十八|差一點|字串|沒寫/.test(p.where)).length).toBe(3)
    const minorStart = loadWorld([{ ...base, start: { ...base.start, protagonist: { ...base.start.protagonist, age: 17 } } }])
    expect(minorStart.problems.some((p) => p.where.endsWith('start.protagonist'))).toBe(true)
    expect(minorStart.world.start?.protagonist.age ?? MIN_AGE).toBeGreaterThanOrEqual(MIN_AGE)
  })

  it('萃取的新人物：17、"十六歲"、17.99、沒寫、1e400 → 18；18 → 18；"30 歲" → 30；存進狀態的都通過 checkAge', async () => {
    const people = [
      { name: '阿甲', age: 17 },
      { name: '阿乙', age: '十六歲' },
      { name: '阿丙', age: 17.99 },
      { name: '阿丁', age: 18 },
      { name: '阿戊' },
      { name: '阿庚', age: 'x' },
      { name: '阿辛', age: '30 歲' },
    ]
    const ex = `{"characters":[${people.map((p) => j({ new: true, role: 'present', ...p })).join(',')},{"new":true,"name":"阿壬","age":1e400}]}`
    const { session: s } = testSession({ intent: NONE, narration: NAR, extraction: ex })
    await runTurn(s, '看看四周')
    const ages = Object.fromEntries(Object.values(s.state.npcs).map((n) => [n.name, n.age]))
    expect(ages).toMatchObject({ 阿甲: 18, 阿乙: 18, 阿丙: 18, 阿丁: 18, 阿戊: 18, 阿庚: 18, 阿辛: 30, 阿壬: 18 })
    for (const n of Object.values(s.state.npcs)) expect(checkAge(n.age).ok, n.name).toBe(true)
  })

  it('意圖解析直接送 create_npc（L3）的未滿 18 也照 18 建立；介面不能送', () => {
    const { session: s } = testSession({})
    expect(run1(s, cmd('create_npc', { name: '小葉', age: 15 }, 'intent')).rejected).toEqual([])
    expect(Object.values(s.state.npcs).find((n) => n.name === '小葉')?.age).toBe(18)
    const r = run1(s, cmd('create_npc', { name: '小枝', age: 30 }, 'ui'))
    expect(r.rejected.length).toBe(1)
    expect(Object.values(s.state.npcs).some((n) => n.name === '小枝')).toBe(false)
  })
})

describe('B3 L3 實體的文字與數字欄位（ADR 0009；ADR 0021：文字的上限是安全網、數字只夾在值域）', () => {
  const ctxOf = (s: Session) => moduleCtx(s)
  it(`人物名字 ${NPC_NAME_MAX} 字收、${NPC_NAME_MAX + 1} 字截斷；描述 ${NPC_DESC_MAX} / ${NPC_DESC_MAX + 1}；名字空白拒絕`, () => {
    const { session: s } = testSession({})
    const name = (n: number) => '名'.repeat(n)
    const c = ctxOf(s)
    const ok = (raw: Record<string, unknown>) => {
      const r = c.entities.check('npc', raw)
      if (!r.ok) throw new Error(r.reason)
      return r.draft
    }
    expect([...ok({ name: name(NPC_NAME_MAX), age: 20 }).name].length).toBe(NPC_NAME_MAX)
    expect([...ok({ name: name(NPC_NAME_MAX + 1), age: 20 }).name].length).toBe(NPC_NAME_MAX)
    expect([...String(ok({ name: '甲', age: 20, description: 'd'.repeat(NPC_DESC_MAX) }).fields.description)].length).toBe(NPC_DESC_MAX)
    expect([...String(ok({ name: '甲', age: 20, description: 'd'.repeat(NPC_DESC_MAX + 1) }).fields.description)].length).toBe(NPC_DESC_MAX)
    for (const blank of ['', '   ', '\n', null, undefined]) expect(c.entities.check('npc', { name: blank, age: 20 }).ok, String(blank)).toBe(false)
    // 別名的個數不設上限（ADR 0021）；單字的別名不算（ALIAS_MIN，辨識的正確性）
    expect(ok({ name: '甲', age: 20, aliases: Array.from({ length: 50 }, (_, i) => `稱呼${i}`) }).aliases.length).toBe(50)
    expect(ok({ name: '甲', age: 20, aliases: ['她', '哥', '阿甲'] }).aliases).toEqual(['阿甲'])
  })

  it('安全網放寬了（ADR 0021）：舊的上限（名字 20、描述 120；地點 30、80）以上照收', () => {
    expect([NPC_NAME_MAX, NPC_DESC_MAX, PLACE_NAME_MAX, PLACE_DESC_MAX]).toEqual([40, 600, 60, 400])
    const { session: s } = testSession({})
    const r = moduleCtx(s).entities.check('npc', { name: '名'.repeat(21), age: 20, description: 'd'.repeat(121) })
    expect(r.ok && [[...r.draft.name].length, String(r.draft.fields.description).length]).toEqual([21, 121])
  })

  it(`地點名稱 ${PLACE_NAME_MAX} / ${PLACE_NAME_MAX + 1}、描述 ${PLACE_DESC_MAX} / ${PLACE_DESC_MAX + 1}；路程只夾在值域（至少 1 分鐘、不超過遊戲能記錄的時間），不設故事上的上限`, () => {
    const cases: [unknown, number | undefined][] = [
      [0, 1], // 零 → 下限（移動一定讓時間前進）
      [-5, 1],
      [0.4, 1],
      [1, 1],
      [240, 240], // 舊的上限：照記
      [241, 241], // 舊的上限+1：不擋
      [1e9, 1e9],
      [1e300, GAME_TIME_MAX], // 值域：不超過遊戲能記錄的時間
      ['abc', undefined], // 看不懂：選填，略過（沒有連結）
      [undefined, undefined],
    ]
    cases.forEach(([minutes, want], i) => {
      const { session: s } = testSession({})
      const name = `巷口第${i}家店`
      expect(run1(s, cmd('create_location', { name, description: '小店', minutes }, 'intent')).rejected).toEqual([])
      const place = moduleCtx(s).query<LocationDef>('core.space.find', name)!
      expect(place.links?.[0]?.minutes, String(minutes)).toBe(want)
    })
    const { session: s } = testSession({})
    run1(s, cmd('arrive', { to: '名'.repeat(PLACE_NAME_MAX + 1), description: 'd'.repeat(PLACE_DESC_MAX + 1) }))
    const placed = moduleCtx(s).query<LocationDef[]>('core.space.places')!
    expect([...placed[0]!.name].length).toBe(PLACE_NAME_MAX)
    expect([...placed[0]!.description].length).toBe(PLACE_DESC_MAX)
    // 名稱剛好在上限的不截斷
    const { session: s2 } = testSession({})
    run1(s2, cmd('arrive', { to: '名'.repeat(PLACE_NAME_MAX), description: 'd'.repeat(PLACE_DESC_MAX) }))
    const p2 = moduleCtx(s2).query<LocationDef[]>('core.space.places')![0]!
    expect([p2.name.length, p2.description.length]).toEqual([PLACE_NAME_MAX, PLACE_DESC_MAX])
    // 空的地點：拒絕
    expect(run1(s2, cmd('arrive', { to: '  ' })).rejected).toEqual(['地點：沒有寫地點'])
  })
})

describe('B4 行事曆項目（06 §7、ADR 0006；INV-19）', () => {
  const entries = (s: Session) => (s.state.modules[CALENDAR_ID] as CalendarState).entries
  const add = (s: Session, p: Record<string, unknown>) => run1(s, cmd('add_calendar_entry', { title: '和小魚見面', day: '明天', time: '20:00', ...p }))

  it('長度不設故事上的上限（ADR 0021）：至少 1 分鐘（結束晚於開始）；看不懂 → 預設 60；結束超出遊戲能記錄的時間 → 拒絕', () => {
    const cases: [unknown, number][] = [
      [4, 4], // 舊的下限−1：照記
      [1, 1],
      [0, 1], // 值域：至少 1 分鐘
      [-30, 1],
      [7 * MINUTES_PER_DAY, 7 * MINUTES_PER_DAY],
      [7 * MINUTES_PER_DAY + 1, 7 * MINUTES_PER_DAY + 1], // 舊的上限+1：照記
      [1e12, 1e12],
      ['abc', 60],
      [null, 60],
      ['', 60],
    ]
    for (const [minutes, want] of cases) {
      const { session: s } = testSession({})
      expect(add(s, { minutes }).rejected, String(minutes)).toEqual([])
      const e = entries(s)[0]!
      expect(e.end - e.start, String(minutes)).toBe(want)
    }
    const { session: s } = testSession({})
    expect(add(s, { minutes: GAME_TIME_MAX }).rejected).toEqual(['記進行事曆：結束時間超出遊戲能記錄的範圍'])
    expect(entries(s)).toEqual([])
  })

  it('提醒不設故事上的上限（ADR 0021）：不是負的（不晚於開始）；比現在還早的提醒時間 → 加入時就算提醒過', () => {
    const cases: [unknown, number][] = [
      [-1, 0],
      [0, 0],
      [MINUTES_PER_DAY, MINUTES_PER_DAY],
      [MINUTES_PER_DAY + 1, MINUTES_PER_DAY + 1], // 舊的上限+1：照記
      [1e300, GAME_TIME_MAX], // 值域
      [undefined, 30],
    ]
    for (const [remind, want] of cases) {
      const { session: s } = testSession({})
      add(s, { remind })
      const e = entries(s)[0]!
      expect(e.start - e.remindAt, String(remind)).toBe(want)
      expect(e.reminded, String(remind)).toBe(e.remindAt <= s.state.time)
    }
  })

  it('長度與提醒怎麼估寫在 add_calendar_entry 的參數說明（意圖解析與萃取都看得到）', () => {
    const { session: s } = testSession({})
    for (const src of ['intent', 'extraction'] as const) {
      const line = s.kernel.describe(src).split('\n').find((l) => l.startsWith('- add_calendar_entry：'))!
      expect(line).toContain('一般在 5 分鐘到 7 天之間')
      expect(line).toContain('一般不超過一天')
      expect(line).toContain('一句簡短的話')
    }
  })

  it(`標題 ${TITLE_MAX} 字收、${TITLE_MAX + 1} 字截斷（安全網）；空白拒絕`, () => {
    expect(TITLE_MAX).toBe(100)
    const { session: s } = testSession({})
    add(s, { title: '約'.repeat(TITLE_MAX) })
    add(s, { title: '會'.repeat(TITLE_MAX + 1), time: '21:00' })
    expect(entries(s).map((e) => e.title.length)).toEqual([TITLE_MAX, TITLE_MAX])
    expect(add(s, { title: '   ', time: '22:00' }).rejected).toEqual(['記進行事曆：缺少要做的事'])
  })

  it('開始時間：等於現在收；早一分鐘拒絕（時間不倒退）；24:00 是隔天 00:00；24:01、25:00 看不懂', () => {
    const { session: s } = testSession({})
    const now = s.state.time
    expect(run1(s, cmd('add_calendar_entry', { title: '現在', start: now })).rejected).toEqual([])
    expect(run1(s, cmd('add_calendar_entry', { title: '剛剛', start: now - 1 })).rejected[0]).toMatch(/已經過了$/)
    expect(add(s, { title: '午夜', day: undefined, time: '24:00' }).rejected).toEqual([])
    const mid = entries(s).find((e) => e.title === '午夜')!
    expect(mid.start % MINUTES_PER_DAY).toBe(0)
    expect(mid.start).toBeGreaterThan(now)
    for (const time of ['24:01', '25:00', '8:60', ''])
      expect(add(s, { title: `看不懂${time}`, time }).rejected[0], time).toMatch(/^記進行事曆：看不懂開始時間/)
  })
})

describe('B5 萃取記錄時間（01 §4.2：不設上限、不能倒退；INV-4、INV-20）', () => {
  it('寫的時刻等於正文開始：不推進、不拒絕；早一分鐘：拒絕；晚一分鐘：推進 1 分鐘', () => {
    const { session: s } = testSession({})
    setClock(s, 9, 5)
    const since = s.state.time
    const n = s.state.events.length
    expect(run1(s, cmd('advance_time', { time: '09:05', since })).rejected).toEqual([])
    expect(s.state.time).toBe(since)
    expect(s.state.events.slice(n).some((e) => e.type === 'time_advanced')).toBe(false)
    expect(run1(s, cmd('advance_time', { time: '09:04', since })).rejected[0]).toBe('時間：時間不能倒退（正文寫的是 09:04，這段正文從 09:05 開始）')
    expect(run1(s, cmd('advance_time', { time: '09:06', since })).rejected).toEqual([])
    expect(s.state.time - since).toBe(1)
  })

  it('經過的分鐘數：0 與 0.4 不推進；-1 拒絕；看不懂拒絕；極大照記（不設上限）', () => {
    const { session: s } = testSession({})
    const t = s.state.time
    for (const m of [0, 0.4]) expect(run1(s, cmd('advance_time', { minutes: m })).rejected).toEqual([])
    expect(s.state.time).toBe(t)
    expect(run1(s, cmd('advance_time', { minutes: -1 })).rejected[0]).toMatch(/時間不能倒退/)
    expect(run1(s, cmd('advance_time', { minutes: 'abc' })).rejected).toEqual(['時間：看不懂經過了多久'])
    expect(run1(s, cmd('advance_time', {})).rejected).toEqual(['時間：沒有寫時間'])
    expect(run1(s, cmd('advance_time', { minutes: 365 * MINUTES_PER_DAY })).rejected).toEqual([])
    expect(s.state.time - t).toBe(365 * MINUTES_PER_DAY)
  })

  it('跨過午夜沒寫日子：23:30 開始寫 00:00 → 明天 00:00；24:00 → 明天 00:00；日子寫第 0 天、負數 → 倒退拒絕', () => {
    const { session: s } = testSession({})
    setClock(s, 23, 30)
    const since = s.state.time
    expect(run1(s, cmd('advance_time', { time: '00:00', since })).rejected).toEqual([])
    expect(s.state.time - since).toBe(30)
    const { session: s2 } = testSession({})
    setClock(s2, 23, 30)
    const since2 = s2.state.time
    expect(run1(s2, cmd('advance_time', { time: '24:00', since: since2 })).rejected).toEqual([])
    expect(s2.state.time - since2).toBe(30)
    for (const day of [0, -3]) expect(run1(s2, cmd('advance_time', { time: '08:00', day })).rejected[0], String(day)).toMatch(/時間不能倒退/)
  })

  it('時刻的格式：24:01、25:00、8:60、空白、負數看不懂（拒絕）；"9點半"、"下午3點" 看得懂', () => {
    for (const bad of ['24:01', '25:00', '8:60', ' ', -1, 25]) expect(parseClock(bad), String(bad)).toBeUndefined()
    expect([parseClock('9點半'), parseClock('下午3點'), parseClock('24:00'), parseClock(0), parseClock(24)]).toEqual([570, 900, 1440, 0, 1440])
    const { session: s } = testSession({})
    expect(run1(s, cmd('advance_time', { time: '25:00' })).rejected).toEqual(['時間：看不懂時刻「25:00」'])
  })

  it('萃取直接寫 until：早於現在拒絕；萃取改 since 也推不回去（不會倒退）', () => {
    const { session: s } = testSession({})
    setClock(s, 12)
    const t = s.state.time
    expect(run1(s, cmd('advance_time', { until: t - 1 })).rejected[0]).toMatch(/時間不能倒退/)
    // since 被寫成很早：08:00 不算倒退，但也不會把時間推回去
    run1(s, cmd('advance_time', { time: '08:00', since: 0 }))
    expect(s.state.time).toBe(t)
    expect(s.state.events.filter((e) => e.type === 'time_advanced').every((e) => Number(e.payload.minutes) > 0)).toBe(true)
  })
})

describe('B6 回合紀要的長度（02 §2.2.1：text ≤ 120；narrativeLine ≤ 60、事實一條 ≤ 40 寫在提示詞 E3，程式的安全網 200，ADR 0021）', () => {
  it('超長的 narrativeLine、事實、地點與人物：一句話與事實截在安全網（舊的 60 / 40 以上照收）；紀要的文字照樣 ≤ 120', async () => {
    expect(EXTRACT_TEXT_MAX).toBe(200)
    const longPeople = Array.from({ length: 8 }, (_, i) => ({ new: true, name: `很長很長的名字第${i}位`, age: 30, role: 'present' }))
    const ex = j({ narrativeLine: '句'.repeat(300), facts: ['事'.repeat(250), '實'.repeat(201), '剛'.repeat(200), '短'.repeat(41)], characters: longPeople, scene: { location: '地'.repeat(50) } })
    const { session: s } = testSession({ intent: NONE, narration: NAR, extraction: ex })
    const r = await runTurn(s, '看看')
    expect(r.record.narrativeLine.length).toBe(EXTRACT_TEXT_MAX)
    expect(r.record.facts.map((f) => f.length)).toEqual([EXTRACT_TEXT_MAX, EXTRACT_TEXT_MAX, EXTRACT_TEXT_MAX, 41])
    expect(r.record.text.length).toBeLessThanOrEqual(RECORD_MAX)
    expect(r.record.text.endsWith('…')).toBe(true)
  })

  it('要寫短寫在提示詞：E3（一句話 ≤ 60、事實與筆記 ≤ 40）與萃取各段的格式說明', async () => {
    const { session: s } = testSession({ intent: NONE, narration: NAR, extraction: '{}' })
    const r = await runTurn(s, '看看')
    const p = r.prompts.extraction!
    expect(p.system).toContain('narrativeLine 不超過 60 字；每條 fact 與 note 不超過 40 字。')
    for (const line of ['"note": "新得知的事（一句話）"', '事實（每條一句話）', '"description": "四五句，寫這個人平常的樣子，不是這一輪的事：先寫身分；再寫身高身形、頭髮、長相、平常的穿著；再直接說性格']) expect(p.user).toContain(line)
  })

  it('空的萃取（{}）：紀要只有時間與地點', async () => {
    const { session: s } = testSession({ intent: NONE, narration: NAR, extraction: '{}' })
    const r = await runTurn(s, '看看')
    expect(r.record.narrativeLine).toBe('')
    expect(r.record.facts).toEqual([])
    expect(r.record.text).toMatch(/^\[.+｜老小區合租房\]$/)
  })
})

describe('B7 數值的夾值（01 §3.4：只夾在欄位本身的值域；測試模組的精力 0–100。一次變多少寫在參數說明，不擋，ADR 0021）', () => {
  // 起點 50：一次變化不設上限，只有精力本身夾在 0–100
  const cases: [unknown, number | 'reject'][] = [
    [30, 30],
    [31, 31], // 舊的單次上限+1：照記
    [-30, -30],
    [-31, -31],
    [0, 0],
    [1e9, 50], // 撞到值域的上限 100
    [-1e9, -50], // 撞到值域的下限 0
    ['5', 5],
    ['abc', 'reject'],
    [null, 0], // Number(null) = 0：數值 0，不拒絕
    [undefined, 'reject'],
  ]
  for (const [delta, want] of cases) {
    it(`萃取送 modify_energy ${JSON.stringify(delta)} → ${want}`, () => {
      const { session: s } = testSession({}, [energyFixture])
      // 起點 50：上下都不會撞到 0、100
      run1(s, cmd('modify_energy', { delta: -30 }))
      expect(energy(s)).toBe(50)
      const r = run1(s, cmd('modify_energy', { delta }))
      if (want === 'reject') {
        expect(r.rejected).toEqual(['精力變化：數值無效'])
        expect(energy(s)).toBe(50)
      } else {
        expect(r.rejected).toEqual([])
        expect(energy(s)).toBe(50 + want)
      }
    })
  }
  it('一次變多少寫在 modify_energy 的參數說明（意圖解析與萃取都看得到）', () => {
    const { session: s } = testSession({}, [energyFixture])
    for (const src of ['intent', 'extraction'] as const) expect(s.kernel.describe(src)).toMatch(/- modify_energy：[^\n]*一般一次在 ±30 以內/)
  })

  it('精力撞到上限 100 與下限 0：夾住，事件記的是實際變化量（撤銷可以精確還原）', () => {
    const { session: s } = testSession({}, [energyFixture])
    for (let i = 0; i < 5; i++) run1(s, cmd('modify_energy', { delta: 30 }))
    expect(energy(s)).toBe(100)
    for (let i = 0; i < 6; i++) run1(s, cmd('modify_energy', { delta: -30 }))
    expect(energy(s)).toBe(0)
    const deltas = s.state.events.filter((e) => e.type === 'energy_changed').map((e) => Number(e.payload.delta))
    expect(deltas.reduce((a, b) => a + b, 80)).toBe(0)
  })
})

// ============================================================================================
// 對抗性的 AI 回應（整輪；假的 AI 服務）
// ============================================================================================

describe('C 對抗性的 AI 回應', () => {
  async function turn(replies: Partial<Record<TaskId, FakeReply>>, input = '隨便走走') {
    const { session: s } = testSession({ intent: NONE, narration: NAR, extraction: '{}', ...replies }, [energyFixture])
    const before = structuredClone(s.state)
    const r = await runTurn(s, input)
    expect(coreOf(s.kernel.replay(s.timeline.root.state, s.state.events))).toEqual(coreOf(s.state))
    return { s, r, before }
  }

  it('意圖解析：壞掉的 JSON → 警告、不執行指令、這一輪照樣進行（補環境時間）', async () => {
    const { s, r, before } = await turn({ intent: '{"commands":[{"type":"wait","params":{"minutes":30}}' })
    expect(r.warnings).toContain('意圖解析的輸出不是 JSON，本輪不執行指令')
    expect(s.state.time - before.time).toBe(5)
  })

  it('意圖解析：commands 不是陣列、元素缺 type 或型別錯 → 略過；不存在的指令 → 「沒有發生」', async () => {
    const a = await turn({ intent: '{"commands":{"type":"wait"}}' })
    expect(a.r.rejected).toEqual([])
    const b = await turn({ intent: j({ commands: [{ type: 'teleport', params: {} }, { type: 42 }, { params: {} }, null, 'wait', { type: 'wait', params: [30] }] }) })
    expect(b.r.rejected).toEqual(['這個行動：遊戲裡沒有對應的規則', '等待：時間無效'])
    expect(b.r.changes.filter((c) => c.kind !== 'change').map((c) => c.text)).toEqual(['沒有發生：這個行動：遊戲裡沒有對應的規則', '沒有發生：等待：時間無效'])
  })

  it('意圖解析：送萃取專用的同步指令（自行快轉時間、瞬移）→ 拒絕；送不存在的確認請求 → 拒絕', async () => {
    const { s, r, before } = await turn({ intent: j({ commands: [{ type: 'advance_time', params: { minutes: 6000 } }, { type: 'arrive', params: { to: 'fsic_1f' } }, { type: 'answer', params: { requestId: 'cf999', answer: 'confirm' } }] }) })
    expect(r.rejected).toEqual(['時間：只用來記錄正文寫出的結果', '地點：只用來記錄正文寫出的結果', '回答確認：這個確認請求已經不在了'])
    expect(s.state.time - before.time).toBe(5)
    expect(s.state.locationId).toBe(before.locationId)
  })

  it('意圖解析：wait 40000 分鐘照判定推進（30 天以內不問，ADR 0061）；萃取再寫「過了三天」照記', async () => {
    const { s, r, before } = await turn({ intent: j({ commands: [{ type: 'wait', params: { minutes: 40000 } }] }), extraction: j({ scene: { minutes: 3 * MINUTES_PER_DAY } }) })
    expect(r.rejected).toEqual([])
    expect(r.brief.time - before.time).toBe(40000)
    // 和萃取推進時間的寫法一致（P-10 i）：40000 分鐘 = 27 天 18 小時 40 分鐘
    expect(r.brief.facts).toContain('過了 27 天 18 小時 40 分鐘')
    // 經過的分鐘數從判定摘要的時間（正文開始）算起
    expect(s.state.time - r.brief.time).toBe(3 * MINUTES_PER_DAY)
  })

  it('萃取：壞掉的 JSON、頂層是陣列 → 警告，紀要只有引擎事實；正文保留', async () => {
    // 只有一個元素的陣列（[{…}]）會被寬鬆解析拆開成那個物件，照常記錄；兩個以上的元素不是物件
    for (const bad of ['{"scene":{"time":"12:00"', '[{"facts":["甲"]},{"facts":["乙"]}]', '[1,2]', '', '   ', '沒有 JSON 的一段話']) {
      const { s, r } = await turn({ extraction: bad })
      expect(r.warnings.some((w) => w.startsWith('萃取的輸出不是 JSON')), bad).toBe(true)
      expect(r.record.facts).toEqual(r.brief.facts)
      expect(s.state.narrative.at(-1)?.body).toBe(NAR)
    }
  })

  it('萃取：每個欄位的型別都錯 → 不丟錯、不寫入任何東西', async () => {
    const { s, r, before } = await turn({ extraction: j({ narrativeLine: 123, facts: 'x', characters: 'y', npcNotes: 5, commands: 'z', majorDecisions: { a: 1 }, scene: [] }) })
    expect(r.warnings).toContain('萃取的時空不是物件，沒有記錄')
    expect(r.rejected).toEqual([])
    expect(s.state.npcs).toEqual(before.npcs)
    expect(s.state.facts).toEqual(before.facts)
    expect(r.changes.filter((c) => c.kind === 'change')).toEqual([])
  })

  it('萃取：不存在的人物 id（沒有名字）→ 警告、不建檔；筆記寫給不存在的 id → 略過', async () => {
    const { s, r, before } = await turn({ extraction: j({ characters: [{ id: 'npc_zzz', role: 'present' }], npcNotes: [{ id: 'npc_zzz', note: '喜歡咖啡' }] }) })
    expect(r.warnings).toContain('萃取寫的人物「npc_zzz」不在名單上，沒有記錄')
    expect(Object.keys(s.state.npcs)).toEqual(Object.keys(before.npcs))
    expect(s.state.events.some((e) => e.type === 'npc_noted')).toBe(false)
  })

  it('萃取：時刻看不懂、經過時間看不懂、時空不是物件 → 不記錄，給人看的文字', async () => {
    const a = await turn({ extraction: j({ scene: { time: '25:00', minutes: '很久' } }) })
    expect(a.r.rejected).toEqual(['時間：看不懂時刻「25:00」'])
    expect(a.r.warnings).toContain('萃取的經過時間看不懂：很久')
    const b = await turn({ extraction: j({ scene: '頂樓' }) })
    expect(b.r.warnings).toContain('萃取的時空不是物件，沒有記錄')
    expect(b.s.state.locationId).toBe(b.before.locationId)
  })

  it('萃取：時間倒退（負的分鐘數）→ 拒絕，時間不變', async () => {
    const { s, r } = await turn({ extraction: j({ scene: { minutes: -30 } }) })
    expect(r.rejected[0]).toMatch(/^時間：時間不能倒退（正文寫的是 .+，這段正文從 .+ 開始）$/)
    expect(s.state.time).toBe(r.brief.time)
  })

  it('萃取：判定類的行動（擲骰）、回答確認、結束場景 → 不記錄；重大決定照記並通知；等待照正文記成時間', async () => {
    const { s, r } = await turn({
      extraction: j({ commands: [{ type: 'try_luck', params: {} }, { type: 'answer', params: { requestId: 'x', answer: 'confirm' } }, { type: 'test_sign_contract', params: {} }, { type: 'end_scene', params: {} }, { type: 'wait', params: { minutes: 3000 } }] }),
    })
    const fix = s.state.modules[ENERGY_FIXTURE_ID] as EnergyFixtureState
    expect(fix.signed).toBe(true)
    expect(fix.lastRoll).toBe(0)
    expect(s.state.events.some((e) => e.type === 'luck_rolled')).toBe(false)
    expect(r.rejected).toEqual([
      '碰運氣：結果要在寫正文之前由遊戲判定，正文寫的結果沒有記錄',
      '回答確認：只能由玩家決定',
      '結束場景：結果要在寫正文之前由遊戲判定，正文寫的結果沒有記錄',
    ])
    expect(r.changes.find((c) => c.notice)).toMatchObject({ notice: '簽下測試合約', source: 'extraction' })
    expect(s.state.time - r.brief.time).toBe(3000)
  })

  it('萃取：一次變化超過舊的上限 → 照記（只夾在值域）；缺欄位、看不懂 → 「沒有記錄」', async () => {
    const { s, r } = await turn({ extraction: j({ commands: [{ type: 'modify_energy', params: { delta: -31 } }, { type: 'modify_energy', params: { delta: 'abc' } }, { type: 'modify_energy', params: {} }, { type: 'modify_energy' }] }) })
    expect(r.rejected).toEqual(['精力變化：數值無效', '精力變化：數值無效', '精力變化：數值無效'])
    expect(r.changes.filter((c) => c.kind === 'change').map((c) => c.text)).toEqual(['精力 -31'])
    expect(energy(s)).toBe(49)
  })

  it('正文：空字串、只有空白、只有會被剝除的尾巴 → 這一輪失敗，狀態完全還原（INV-8）', async () => {
    for (const body of ['', '   \n\n  ']) {
      const { session: s } = testSession({ intent: j({ commands: [{ type: 'wait', params: { minutes: 30 } }] }), narration: body, extraction: '{}' }, [energyFixture])
      const before = structuredClone(s.state)
      await expect(runTurn(s, '等一下')).rejects.toThrow(/正文是空的/)
      expect(coreOf(s.state)).toEqual(coreOf(before))
      expect(s.state.events.length).toBe(before.events.length)
      expect(s.state.nextSeq).toBe(before.nextSeq)
    }
  })

  it('服務回傳的拒答是錯誤：正文、意圖解析被拒 → 這一輪不成立並還原（有沒有寫了一半都一樣）', async () => {
    for (const [task, text] of [['narration', NAR], ['narration', ''], ['intent', ''], ['intent', NONE]] as const) {
      const s = withProvider(scripted({ intent: NONE, narration: NAR, extraction: '{}', [task]: text }, { [task]: 'refusal' }))
      const before = structuredClone(s.state)
      await expect(runTurn(s, '看看'), task).rejects.toThrow('stop_reason: refusal')
      expect(coreOf(s.state)).toEqual(coreOf(before))
      expect(s.state.events).toHaveLength(before.events.length)
    }
  })

  it('寫在文字裡的拒答：意圖解析與萃取說了一段話 → 警告附那段原文，這一輪照樣完成；萃取被服務拒絕 → 警告是服務的原文', async () => {
    const s = withProvider(scripted({ intent: 'I cannot help with that.', narration: NAR, extraction: '抱歉，這段我不能整理。' }))
    const r = await runTurn(s, '看看')
    expect(r.warnings).toContain('意圖解析的輸出不是 JSON，本輪不執行指令：I cannot help with that.')
    expect(r.warnings).toContain('萃取的輸出不是 JSON，本輪紀要只含引擎事實：抱歉，這段我不能整理。')
    expect(s.state.turn).toBe(1)
    const s2 = withProvider(scripted({ intent: NONE, narration: NAR, extraction: '{}' }, { extraction: 'refusal' }))
    const r2 = await runTurn(s2, '看看')
    expect(r2.warnings).toContain('萃取失敗：stop_reason: refusal')
    expect(r2.body).toBe(NAR.trim())
    expect(s2.state.turn).toBe(1)
  })

  it('萃取拆成多個請求：其中一段不是 JSON → 只有那一段沒有記錄；其中一段丟錯 → 其他段照記', async () => {
    const reply = (bad: 'json' | 'throw') => (req: ChatRequest) => {
      const text = req.user ?? ''
      if (text.includes('要記錄：角色')) {
        if (bad === 'throw') throw new Error('連線中斷')
        return '不是 JSON'
      }
      if (text.includes('要記錄：時空')) return j({ scene: { minutes: 30 } })
      return j({ narrativeLine: '聊了一會', facts: ['窗外在下雨'] })
    }
    for (const bad of ['json', 'throw'] as const) {
      const p = scripted({ intent: NONE, narration: NAR, extraction: reply(bad) })
      const s = withProvider(p)
      s.ai.config.extractionSplit = true
      const r = await runTurn(s, '聊天')
      expect(r.warnings.some((w) => w.includes('角色')), bad).toBe(true)
      expect(s.state.time - r.brief.time).toBe(30)
      expect(r.record.facts).toContain('窗外在下雨')
    }
  })
})

// ============================================================================================
// 性質測試
// ============================================================================================

/** 對抗性的參數值（數字、字串、空、極大、型別錯） */
const WEIRD: unknown[] = [0, 1, -1, 5, 17, 18, 30, 31, 719, 720, 721, 1e6, -1e6, 0.4, 0.5, '', ' ', '30', 'abc', '十七', null, undefined, true, [], {}, '08:00', '23:59', '24:00', '25:00', '明天', '第 3 天']
const SOURCES: Command['source'][] = ['ui', 'intent', 'extraction', 'system', 'director']
const TYPES = ['wait', 'advance_time', 'move', 'arrive', 'create_location', 'create_npc', 'add_calendar_entry', 'cancel_calendar_entry', 'modify_energy', 'rest', 'work', 'try_luck', 'test_sign_contract', 'answer', 'end_scene', 'teleport']
const KEYS = ['minutes', 'time', 'day', 'until', 'since', 'to', 'name', 'age', 'title', 'delta', 'description', 'remind', 'start', 'requestId', 'answer']

function randomCommand(rnd: () => number, i: number): Command {
  const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]!
  const params: Record<string, unknown> = {}
  const n = Math.floor(rnd() * 4)
  for (let k = 0; k < n; k++) params[pick(KEYS)] = pick(WEIRD)
  // 常見的合理值也放一些（才會走到成功的分支）
  if (rnd() < 0.5) {
    const type = pick(TYPES)
    if (type === 'create_npc') Object.assign(params, { name: `路人${i}`, age: pick(WEIRD) })
    if (type === 'arrive' || type === 'move') params.to = pick(['fsic_1f', 'fsic_b1', 'old_compound', `新地方${i % 3}`, '', 'loc_zzz'])
    if (type === 'add_calendar_entry') Object.assign(params, { title: `約${i}`, time: pick(['08:00', '20:00', '24:00', '25:00']) })
    return { id: `r${i}`, type, params, source: pick(SOURCES), tier: 1, ...(rnd() < 0.2 ? { ask: true } : {}) }
  }
  return { id: `r${i}`, type: pick(TYPES), params, source: pick(SOURCES), tier: 1, ...(rnd() < 0.2 ? { ask: true } : {}) }
}

/**
 * 每一步之後都要成立的不變式。事件 payload 的凍結檢查全部的事件：失敗還原、Swipe、切換版本與讀檔之後也要凍結
 * （BND-4，M1 收尾修正批修好；重現在 tests/boundary/m1-bugs.test.ts）
 */
function checkInvariants(s: Session, prevTime: number) {
  // INV-4：時間只會前進；每個 time_advanced 的分鐘數 > 0；時間是安全整數
  expect(s.state.time).toBeGreaterThanOrEqual(prevTime)
  expect(Number.isSafeInteger(s.state.time)).toBe(true)
  for (const e of s.state.events) if (e.type === 'time_advanced') expect(Number(e.payload.minutes)).toBeGreaterThan(0)
  // INV-1：存進狀態的年齡都合格
  for (const n of Object.values(s.state.npcs)) expect(checkAge(n.age).ok, `${n.name} ${n.age}`).toBe(true)
  expect(checkAge(s.state.protagonist.age).ok).toBe(true)
  // 夾值：精力在 0–100
  const en = energy(s)
  expect(en).toBeGreaterThanOrEqual(0)
  expect(en).toBeLessThanOrEqual(100)
  // INV-12：payload 凍結
  for (const e of s.state.events) expect(Object.isFrozen(e.payload), `${e.type}#${e.seq}`).toBe(true)
  // 事件序號遞增、唯一
  const seqs = s.state.events.map((e) => e.seq)
  expect(new Set(seqs).size).toBe(seqs.length)
  for (let i = 1; i < seqs.length; i++) expect(seqs[i]!).toBeGreaterThan(seqs[i - 1]!)
}

describe('D 性質測試', () => {
  it('隨機的指令（隨機來源、對抗性參數）：INV-1、4、6、7、12 與夾值每一步都成立；重播一致（INV-3）', () => {
    for (const seed of [1, 7, 42, 2025, 31337]) {
      const rnd = mulberry32(seed)
      const { session: s } = testSession({}, [energyFixture], { seed })
      const base = structuredClone(s.state)
      for (let i = 0; i < 120; i++) {
        const c = randomCommand(rnd, i)
        const prevTime = s.state.time
        const prevSigned = (s.state.modules[ENERGY_FIXTURE_ID] as EnergyFixtureState).signed
        const n = s.state.events.length
        const r = resolveCommands(s, [c], { ambient: rnd() < 0.5 })
        checkInvariants(s, prevTime)
        const added: GameEvent[] = s.state.events.slice(n)
        const def = s.kernel.command(c.type)
        // INV-6：來源不對、又沒有記錄方式的指令，只留下 command_rejected（介面的不留事件），不改變狀態
        if (def && !s.kernel.sourcesOf(def).includes(c.source) && !(c.source === 'extraction' && def.recordAs)) {
          const own = added.filter((e) => e.causedBy === c.id)
          expect(own.map((e) => e.type), `${c.type} from ${c.source}`).toEqual(c.source === 'ui' ? [] : ['command_rejected'])
          expect(r.rejected.length).toBeGreaterThan(0)
        }
        // INV-7：重大決定只在玩家說得明確（介面、意圖解析不帶 ask）或正文寫了（萃取）時執行；系統與導演不行
        const signed = (s.state.modules[ENERGY_FIXTURE_ID] as EnergyFixtureState).signed
        if (!prevSigned && signed) expect(c.type === 'test_sign_contract' && (c.source === 'ui' || c.source === 'extraction' || (c.source === 'intent' && !c.ask)), `${c.source} ${String(c.ask)}`).toBe(true)
        // 萃取的指令不擲骰
        if (c.source === 'extraction') expect(added.some((e) => e.type === 'luck_rolled')).toBe(false)
        // INV-19：行事曆項目開始時間不早於加入時的遊戲時間
        for (const e of added) if (e.type === 'calendar_entry_added') expect((e.payload.entry as { start: number }).start).toBeGreaterThanOrEqual(e.at)
      }
      expect(coreOf(s.kernel.replay(base, s.state.events))).toEqual(coreOf(s.state))
    }
  })

  it('隨機的 AI 回應與「一輪／重生成／重新判定／切換版本／存讀檔」序列：INV-1、3、4、8、14、15 成立', async () => {
    const INTENTS = [
      NONE,
      '{"commands":[{"type":"wait","params":{"minutes":30}}',
      j({ commands: [{ type: 'wait', params: { minutes: 100000 } }] }),
      j({ commands: [{ type: 'try_luck', params: {} }] }),
      j({ commands: [{ type: 'test_sign_contract', params: {}, ask: true }] }),
      j({ commands: [{ type: 'advance_time', params: { minutes: 6000 } }, { type: 'teleport' }] }),
      j({ commands: [{ type: 'move', params: { to: 'fsic_1f' } }] }),
      j({ commands: [{ type: 'create_npc', params: { name: '路過的學姊', age: 16 } }] }),
      'I cannot help with that.',
    ]
    const EXTRACTIONS = [
      '{}',
      '{"scene":',
      j({ scene: { minutes: -30 } }),
      j({ scene: { minutes: 90, location: '巷口的舊書店' } }),
      j({ scene: { time: '00:00' } }),
      j({ scene: { time: '25:00' } }),
      j({ characters: [{ new: true, name: '阿甲', age: 12, role: 'present' }, { id: 'npc_zzz' }] }),
      j({ commands: [{ type: 'modify_energy', params: { delta: -99 } }, { type: 'try_luck' }, { type: 'test_sign_contract' }] }),
      j({ narrativeLine: '句'.repeat(200), facts: ['事'.repeat(100)] }),
      j({ commands: [{ type: 'add_calendar_entry', params: { title: '和阿甲見面', day: '明天', time: '20:00', minutes: 1e9, remind: -5 } }] }),
    ]
    const NARRATIONS = [NAR, NAR, NAR, '', '   ']
    for (const seed of [3, 11, 99]) {
      const rnd = mulberry32(seed)
      const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]!
      const any = () => pick(INTENTS)
      const { session } = testSession({ intent: () => any(), narration: () => pick(NARRATIONS), extraction: () => pick(EXTRACTIONS) }, [energyFixture], { seed })
      let s = session
      const seen = { ok: 0, failed: 0, regen: 0, rejudge: 0 }
      for (let step = 0; step < 30; step++) {
        const op = rnd()
        const before = structuredClone(s.state)
        const prevTime = s.state.time
        try {
          if (op < 0.5 || s.state.turn === 0) await runTurn(s, `第 ${step} 步`).then(() => seen.ok++)
          else if (op < 0.65) {
            const lastResolved = () => [...s.state.events].reverse().find((e) => e.type === 'turn_resolved')
            const resolved = lastResolved()
            await regenerateTurn(s)
            // INV-14：重生成正文不改變判定（同一個 turn_resolved 事件，不重跑）
            expect(lastResolved()).toBe(resolved)
            seen.regen++
          } else if (op < 0.8) await rejudgeTurn(s).then(() => seen.rejudge++)
          else if (op < 0.9) {
            const vs = turnVersions(s)
            if (vs.length) switchVersion(s, pick(vs).versionId)
            continue
          } else {
            s = saveAndLoad(s)
            continue
          }
        } catch (e) {
          // INV-8：失敗的一輪（空白正文）把狀態還原到這一輪開始前
          expect((e as Error).message).toMatch(/正文是空的/)
          expect(coreOf(s.state)).toEqual(coreOf(before))
          expect(s.state.nextSeq).toBe(before.nextSeq)
          seen.failed++
          continue
        }
        // 重生成、重新判定換到新分支，時間從分支點起算；同一分支上時間只前進
        checkInvariants(s, op < 0.5 || s.state.turn === 0 ? prevTime : 0)
      }
      eachBranchReplays(s)
      // 序列真的走到了每一種操作
      expect(Object.values(seen).every((n) => n > 0), JSON.stringify(seen)).toBe(true)
      // INV-15：seq 與 id 在所有分支間唯一
      const all = allEvents(s)
      expect(new Set(all.map((e) => e.id)).size).toBe(all.length)
      expect(new Set(all.map((e) => e.seq)).size).toBe(all.length)
    }
  })
})
