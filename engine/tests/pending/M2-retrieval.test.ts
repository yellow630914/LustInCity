// 工單 dev/work/M2-retrieval.md 的驗收測試：記憶檢索（撈候選 → 打分 → 裝填）、回想線索、檢索紀錄（ADR 0010）。
// 跑法（engine/）：npx vitest run tests/pending/M2-retrieval.test.ts
//
// 工單完成前，還不存在的模組與匯出以 @ts-ignore 引入、新欄位以 any 讀取，讓 `npm run typecheck` 不變紅。
// 工單完成、搬到 tests/ 時，可以把 @ts-ignore 與 any 拿掉（不拿也能過）。
// 測試裡的 M2-INV-n 是 ADR 0010 暫定的不變式編號，寫進 dev/invariants.md 時一起改成正式編號。

import { describe, expect, it } from 'vitest'
import { MINUTES_PER_DAY } from '../../src/core/types'
import type { GameModule } from '../../src/kernel/types'
import { packContext, DEFAULT_SHARES, estimateTokens } from '../../src/prompts/packer'
import { defaultPromptSet } from '../../src/prompts/defaults'
import { renderBrief, stateSections } from '../../src/pipeline/context'
import { emit, type Session } from '../../src/pipeline/session'
import { regenerateTurn, runTurn, type TurnResult } from '../../src/pipeline/turn'
import { energyFixture } from '../../src/testing/fixtures'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from '../helpers'
// @ts-ignore 工單完成前還不存在（M2-retrieval：pipeline/memory.ts）
import { DEFAULT_IMPORTANCE, RECALL_WEIGHTS, RECENCY_HALF_LIFE, ENTITY_SCORES, memoryQuery, memoryUnit, rankMemory, recallMemory } from '../../src/pipeline/memory'
// @ts-ignore 工單完成前還不存在（STATE_FACTS 從 context.ts 搬到 modules/core/facts.ts）
import { STATE_FACTS } from '../../src/modules/core/facts'

/* eslint-disable @typescript-eslint/no-explicit-any */
const any = (x: unknown) => x as any

// ---- 共用的劇本 ----

const NONE = '{"commands":[]}'
const MOVE = (to: string) => JSON.stringify({ commands: [{ type: 'move', params: { to } }] })
const KEN = { id: 'bartender_ken', name: '阿Ken', role: 'present' }
const ZHOU = { id: 'roommate_zhou', name: '周以寧', role: 'present' }
/** 每輪約 1000 token 的正文；和紀要沒有共同的詞 */
const BODY = (t: number) => `（第 ${t} 輪）` + '雨從傍晚一直下到現在，窗玻璃上的水痕慢慢往下爬。'.repeat(40)
const LOAN = { narrativeLine: '主角向阿Ken借錢兩百元，說好月底還', characters: [KEN], facts: ['主角欠阿Ken兩百元'], importance: 4 }
/** 圖書館的日常（紀要約 50 token，和借錢、阿Ken沒有共同的詞） */
const LIBRARY = (t: number) => ({ narrativeLine: `主角在圖書館讀第${t}章，筆記寫滿了整整三頁，操場上有人在跑步`, characters: [], facts: [] })

type Plan = Record<number, { intent?: string; ex?: Record<string, unknown> }>

/** 依輪次回應的假 AI（session.state.turn 在 turn_started 之後就是這一輪） */
function playSession(plan: Plan, modules: GameModule[] = []) {
  let s: Session
  const at = () => plan[s.state.turn] ?? {}
  const { session, fake } = testSession(
    {
      intent: () => at().intent ?? NONE,
      narration: () => BODY(s.state.turn),
      extraction: () => JSON.stringify(at().ex ?? {}),
    },
    modules,
  )
  s = session
  return { session, fake }
}

/**
 * 第 1 輪去大堂酒吧向阿Ken借錢（重要度 4），第 2 輪去大學，之後都在圖書館（沒有人物）。
 * 回傳前 lastTurn 輪的結果；第 lastTurn + 1 輪由測試自己跑。
 */
async function loanStory(lastTurn: number, extra: Plan = {}, modules: GameModule[] = []) {
  const plan: Plan = { 1: { intent: MOVE('fsic_1f'), ex: LOAN }, 2: { intent: MOVE('university'), ex: LIBRARY(2) } }
  for (let t = 3; t <= lastTurn + 1; t++) plan[t] = { ex: LIBRARY(t) }
  Object.assign(plan, extra)
  const { session, fake } = playSession(plan, modules)
  const results: TurnResult[] = []
  results.push(await runTurn(session, '我去大堂酒吧找阿Ken借錢'))
  results.push(await runTurn(session, '我去大學'))
  for (let t = 3; t <= lastTurn; t++) results.push(await runTurn(session, '我在圖書館看書'))
  return { session, fake, results }
}

/** 把預算收緊到「保護類 + extra」：上一輪正文 prompt 的保護類大小加上 extra token */
function tighten(s: Session, last: TurnResult, extra: number) {
  s.ai.config.contextBudget = last.prompts.narration.pack.protectedTokens + extra
}

const memIds = (r: TurnResult) => r.prompts.narration.pack.memory.map((u) => u.id)
const trace = (r: TurnResult) => any(r.prompts.narration).recall as {
  query: { focus: string[]; present: string[]; mentioned: string[]; location: string }
  items: { id: string; kind: string; preview: string; score: number; parts: Record<string, number>; pinned: boolean; reasons: string[]; status: string; by?: string }[]
}

// ---- 打分（純函式）----

const DAY = MINUTES_PER_DAY
const Q = (o: Record<string, unknown> = {}) => ({
  task: 'narration',
  text: '',
  focus: [] as string[],
  turn: 10,
  time: 10 * DAY,
  location: 'fsic_1f',
  present: ['bartender_ken'],
  mentioned: ['roommate_zhou'],
  ...o,
})
const item = (id: string, o: Record<string, unknown> = {}) => ({ id, kind: 'record', text: '一段普通的紀要', time: 10 * DAY, ...o })
type Parts = { relevance: number; importance: number; recency: number; entity: number }
type Ranked = { item: { id: string }; score: number; parts: Parts; reasons: string[] }
const rank = (items: unknown[], q = Q(), opts?: unknown) => rankMemory(items, q, opts) as Ranked[]
const ids = (r: Ranked[]) => r.map((x) => x.item.id)
const byId = (r: Ranked[], id: string) => r.find((x) => x.item.id === id)!

describe('M2-retrieval：打分（rankMemory）', () => {
  it('常數照工單（暫定值集中在一處）', () => {
    expect(RECALL_WEIGHTS).toEqual({ relevance: 0.35, importance: 0.25, recency: 0.2, entity: 0.2 })
    expect(RECENCY_HALF_LIFE).toBe(7 * DAY)
    expect(ENTITY_SCORES).toEqual({ present: 1, mentioned: 0.6, location: 0.4 })
    expect(DEFAULT_IMPORTANCE).toBe(2)
  })

  it('人物與地點：在場 1 > 被提到 0.6 > 同一個地點 0.4 > 都沒有 0', () => {
    const r = rank([item('d'), item('c', { location: 'fsic_1f' }), item('b', { entities: ['roommate_zhou'] }), item('a', { entities: ['bartender_ken'] })])
    expect(ids(r)).toEqual(['a', 'b', 'c', 'd'])
    expect([byId(r, 'a'), byId(r, 'b'), byId(r, 'c'), byId(r, 'd')].map((x) => x.parts.entity)).toEqual([1, 0.6, 0.4, 0])
    expect(byId(r, 'a').reasons).toContain('在場：阿Ken')
    expect(byId(r, 'b').reasons).toContain('提到：周以寧')
    expect(byId(r, 'c').reasons).toContain('同一個地點')
  })

  it('重要度：(重要度 − 1) / 4，省略時當 2；夾在 1–5', () => {
    const r = rank([item('none'), item('low', { importance: 1 }), item('high', { importance: 5 }), item('over', { importance: 9 })], Q({ present: [], mentioned: [] }))
    expect(byId(r, 'none').parts.importance).toBeCloseTo(0.25)
    expect(byId(r, 'low').parts.importance).toBe(0)
    expect(byId(r, 'high').parts.importance).toBe(1)
    expect(byId(r, 'over').parts.importance).toBe(1)
    expect(ids(r).indexOf('high')).toBeLessThan(ids(r).indexOf('low'))
    expect(byId(r, 'high').reasons).toContain('重要度 5')
  })

  it('新近度：半衰期 7 個遊戲日；沒有時間取 0.5；未來的時間當作現在', () => {
    const r = rank([item('now'), item('week', { time: 3 * DAY }), item('none', { time: undefined }), item('future', { time: 12 * DAY })])
    expect(byId(r, 'now').parts.recency).toBeCloseTo(1)
    expect(byId(r, 'week').parts.recency).toBeCloseTo(0.5)
    expect(byId(r, 'none').parts.recency).toBeCloseTo(0.5)
    expect(byId(r, 'future').parts.recency).toBeCloseTo(1)
  })

  it('關鍵詞相關度以 IDF 加權：命中少見的詞比命中常見的詞重要（回想線索的覆蓋率）', () => {
    const items = [item('A', { text: '大堂的地毯' }), item('B', { text: '調酒師的手' }), item('C', { text: '大堂的電梯' }), item('D', { text: '大堂的吊燈' })]
    const r = rank(items, Q({ present: [], mentioned: [], focus: ['大堂調酒'] }))
    expect(byId(r, 'B').parts.relevance).toBeGreaterThan(byId(r, 'A').parts.relevance)
    expect(byId(r, 'A').parts.relevance).toBeGreaterThan(0)
    expect(ids(r)[0]).toBe('B')
    expect(byId(r, 'B').reasons.join('、')).toContain('回想線索')
  })

  it('關鍵詞相關度：這一段有多少是在講現在的場景（text）；沒有共同的詞是 0', () => {
    const r = rank([item('hit', { text: '阿Ken借錢給主角' }), item('miss', { text: '周以寧在敷面膜' })], Q({ present: [], mentioned: [], text: '我想起阿Ken借錢的事' }))
    expect(byId(r, 'hit').parts.relevance).toBeGreaterThan(0.3)
    expect(byId(r, 'miss').parts.relevance).toBe(0)
  })

  it('釘選的排最前面（彼此新的在前），不管分數', () => {
    const r = rank([item('top', { importance: 5, entities: ['bartender_ken'] }), item('p1', { pinned: true, time: 5 * DAY, importance: 1 }), item('p2', { pinned: true, time: 8 * DAY, importance: 1 })])
    expect(ids(r)).toEqual(['p2', 'p1', 'top'])
  })

  it('minRelevance 是相關度的下限（被關鍵字觸發的世界知識）', () => {
    const r = rank([item('k', { kind: 'knowledge', time: undefined, minRelevance: 0.5 })], Q({ present: [], mentioned: [] }))
    expect(byId(r, 'k').parts.relevance).toBe(0.5)
  })

  it('分數 = 各項 × 權重；權重可以覆寫；相關度可以換成別的函式（之後加向量的掛點）', () => {
    const items = [item('x', { text: '完全無關的句子' }), item('y', { text: '阿Ken借錢', entities: ['bartender_ken'] })]
    const q = Q({ text: '阿Ken借錢' })
    for (const x of rank(items, q)) {
      const want = Object.entries(RECALL_WEIGHTS as Record<string, number>).reduce((a, [k, w]) => a + w * x.parts[k as keyof Parts], 0)
      expect(x.score).toBeCloseTo(want)
    }
    const onlyRel = rank(items, q, { weights: { importance: 0, recency: 0, entity: 0, relevance: 1 } })
    for (const x of onlyRel) expect(x.score).toBeCloseTo(x.parts.relevance)
    // 換掉相關度：x 給 1，其他回 undefined 退回關鍵詞
    const custom = rank(items, q, { relevance: (it: { id: string }) => (it.id === 'x' ? 1 : undefined) })
    expect(byId(custom, 'x').parts.relevance).toBe(1)
    expect(byId(custom, 'y').parts.relevance).toBeCloseTo(byId(rank(items, q), 'y').parts.relevance)
  })

  it('確定性：同樣的輸入、不同的順序，結果一樣；同分依時間新到舊、再依 id', () => {
    const items = [item('b'), item('a'), item('c', { time: 9 * DAY }), item('d', { time: 9 * DAY })]
    const q = Q({ present: [], mentioned: [] })
    const r1 = rank(items, q)
    const r2 = rank([...items].reverse(), q)
    expect(ids(r1)).toEqual(ids(r2))
    expect(r1.map((x) => x.score)).toEqual(r2.map((x) => x.score))
    expect(ids(r1)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('memoryUnit：轉成裝填單位（帶 kind、score、covers、coveredBy）', () => {
    const [r] = rank([item('rec:rec3', { covers: ['fact:x'], coveredBy: ['turn:3'] })])
    expect(memoryUnit(r)).toMatchObject({ id: 'rec:rec3', category: 'memory', text: '一段普通的紀要', kind: 'record', covers: ['fact:x'], coveredBy: ['turn:3'] })
    expect(typeof memoryUnit(r).score).toBe('number')
  })
})

describe('M2-retrieval：裝填的去重（packer 的 covers / coveredBy）', () => {
  it('被蓋掉的段跳過、不佔預算，記在 covered；recent 先裝，所以最近正文的輪次蓋掉紀要（M2-INV-3）', () => {
    const memory = [
      { id: 'ch:ch1', category: 'memory', text: '第一章的摘要', covers: ['chapter:ch1'] },
      { id: 'rec:rec2', category: 'memory', text: '第二輪的紀要', coveredBy: ['turn:2', 'chapter:ch1'] },
      { id: 'rec:rec3', category: 'memory', text: '第三輪的紀要', coveredBy: ['turn:3'] },
      { id: 'rec:rec9', category: 'memory', text: '第九輪的紀要', coveredBy: ['turn:9'] },
    ]
    const recent = [{ id: 'nar:v3', category: 'recent', text: '第三輪的正文', covers: ['turn:3'] }]
    const r = any(packContext([], any(memory), any(recent), { budget: 10000, shares: DEFAULT_SHARES }))
    expect(r.memory.map((u: { id: string }) => u.id)).toEqual(['ch:ch1', 'rec:rec9'])
    expect(r.covered).toEqual(expect.arrayContaining(['rec:rec2', 'rec:rec3']))
    expect(r.totalTokens).toBe(estimateTokens('第一章的摘要') + estimateTokens('第九輪的紀要') + estimateTokens('第三輪的正文'))
  })
})

describe('M2-retrieval：在一局裡', () => {
  it('預算夠時最近正文全部載入，紀要都被涵蓋、不重複（M2-INV-3）', async () => {
    const { results } = await loanStory(4)
    const last = results.at(-1)!
    expect(memIds(last).filter((id) => id.startsWith('rec:'))).toEqual([])
    const recs = trace(last).items.filter((x) => x.kind === 'record')
    expect(recs.length).toBe(3) // 第 1–3 輪的紀要（第 4 輪的還沒寫）
    for (const x of recs) expect(x.status).toBe('covered')
    expect(any(last.prompts.narration.pack).covered).toEqual(expect.arrayContaining(recs.map((x) => x.id)))
  })

  it('被提到、不在場的人物：舊紀要排在其他紀要前面，人物檔案是記憶段；最新一輪的紀要已在最近正文裡', async () => {
    const { session, results } = await loanStory(7)
    tighten(session, results.at(-1)!, 3000)
    const r = await runTurn(session, '我想起還欠阿Ken錢')
    const mem = memIds(r)
    expect(mem).toContain('rec:rec1')
    expect(mem).toContain('ent:bartender_ken')
    const recs = mem.filter((id) => id.startsWith('rec:'))
    expect(recs[0]).toBe('rec:rec1')
    // 第 7 輪的正文一定在最近正文裡（最新一段一律載入）→ 第 7 輪的紀要不載入
    expect(mem).not.toContain('rec:rec7')
    expect(trace(r).items.find((x) => x.id === 'rec:rec7')?.status).toBe('covered')
    expect(r.prompts.narration.pack.totalTokens).toBeLessThanOrEqual(session.ai.config.contextBudget)
    const t = trace(r)
    expect(t.query.mentioned).toContain('阿Ken')
    expect(t.query.location).toBe('大學')
    const rec1 = t.items.find((x) => x.id === 'rec:rec1')!
    expect(rec1.reasons).toContain('提到：阿Ken')
    expect(rec1.reasons).toContain('重要度 4')
  })

  it('預算不夠的候選標 budget；入選的和 pack.memory 一致、順序相同', async () => {
    const { session, results } = await loanStory(9)
    tighten(session, results.at(-1)!, 1300)
    const r = await runTurn(session, '我想起還欠阿Ken錢')
    const t = trace(r)
    expect(t.items.filter((x) => x.status === 'included').map((x) => x.id)).toEqual(memIds(r))
    expect(t.items.some((x) => x.status === 'budget')).toBe(true)
    for (const x of t.items) {
      expect(['included', 'covered', 'budget', 'filtered']).toContain(x.status)
      expect([...x.preview].length).toBeLessThanOrEqual(40)
      for (const why of x.reasons) expect(why).toMatch(/[一-鿿]/)
    }
  })

  it('狀態區只放最後 STATE_FACTS 條事實，更早的事實是記憶的候選', async () => {
    expect(STATE_FACTS).toBe(20)
    const plan: Plan = { 1: { ex: { narrativeLine: '周以寧說起老家', characters: [ZHOU], facts: ['周以寧的老家在海邊的漁村'] } } }
    for (let t = 2; t <= 8; t++) plan[t] = { ex: { narrativeLine: `第${t}輪`, facts: [`第${t}輪的小事甲`, `第${t}輪的小事乙`, `第${t}輪的小事丙`] } }
    const { session } = playSession(plan)
    for (let t = 1; t <= 8; t++) await runTurn(session, '和周以寧聊天')
    expect(session.state.facts.length).toBe(22)
    const factsText = stateSections(session, 'narration').find((x) => x.id === 'facts')!.text
    expect(factsText).not.toContain('漁村')
    const idx = session.state.facts.indexOf('周以寧的老家在海邊的漁村')
    const { ranked } = recallMemory(session, 'narration', { text: '漁村' })
    const fact = ranked.find((x: { item: { id: string } }) => x.item.id === `fact:${idx}`)
    expect(fact?.item).toMatchObject({ kind: 'fact', text: '周以寧的老家在海邊的漁村', importance: 3, coveredBy: ['fact:周以寧的老家在海邊的漁村'] })
    // 狀態區裡已經有的事實不重複提供
    const inState = new Set(session.state.facts.slice(-20).map((_, i) => `fact:${session.state.facts.length - 20 + i}`))
    expect(ranked.filter((x: { item: { id: string } }) => inState.has(x.item.id))).toEqual([])
  })

  it('紀要蓋掉它文字裡寫到的事實（不重複載入同一件事）', async () => {
    const { session } = await loanStory(2)
    const { ranked } = recallMemory(session, 'narration', { text: '' })
    const rec1 = ranked.find((x: { item: { id: string } }) => x.item.id === 'rec:rec1')!.item
    expect(session.state.records[0]!.text).toContain('主角欠阿Ken兩百元')
    expect(rec1.covers).toContain('fact:主角欠阿Ken兩百元')
    expect(rec1.coveredBy).toContain('turn:1')
    expect(rec1.entities).toContain('bartender_ken')
    expect(rec1.location).toBe('fsic_1f')
  })

  it('人物檔案：被提到的不在場人物（含還沒登場的世界角色）提供檔案；在場的不重複', () => {
    const { session } = testSession({})
    // 開局在合租房，室友周以寧在場；阿Ken還沒登場（不在 state.npcs）
    expect(session.state.npcs.bartender_ken).toBeUndefined()
    const { query, ranked } = recallMemory(session, 'narration', { text: '我想去找阿Ken，也想問周以寧' })
    expect(query.present).toContain('roommate_zhou')
    expect(query.mentioned).toEqual(['bartender_ken'])
    const got = ranked.map((x: { item: { id: string } }) => x.item.id)
    expect(got).toContain('ent:bartender_ken')
    expect(got).not.toContain('ent:roommate_zhou')
    const ken = ranked.find((x: { item: { id: string } }) => x.item.id === 'ent:bartender_ken')!.item
    expect(ken).toMatchObject({ kind: 'entity', entities: ['bartender_ken'] })
    expect(ken.text).toContain('調酒師')
  })

  it('行事曆：24 小時內或進行中的行程標題加進回想線索；更晚的不加', () => {
    const { session } = testSession({})
    const now = session.state.time
    const entry = (id: string, title: string, start: number) => ({ id, title, start, end: start + 60, remindAt: start - 30, reminded: false })
    emit(session, 'calendar_entry_added', { entry: entry('cal_a', '和阿Ken在大堂酒吧見面', now + 120) })
    emit(session, 'calendar_entry_added', { entry: entry('cal_b', '去醫院複診', now + 3 * DAY) })
    const q = memoryQuery(session, 'narration', { text: '' })
    expect(q.focus).toContain('和阿Ken在大堂酒吧見面')
    expect(q.focus).not.toContain('去醫院複診')
    // 行程標題裡的名字也算「被提到」
    expect(q.mentioned).toContain('bartender_ken')
  })

  it('檢索只讀狀態：一輪之外也能單獨呼叫（之後的工具呼叫用），不改狀態、不呼叫 AI', async () => {
    const { session, fake } = await loanStory(3)
    const before = JSON.stringify(session.state)
    const calls = fake.calls.length
    const a = recallMemory(session, 'narration', { text: '', focus: ['阿Ken'] })
    const b = recallMemory(session, 'narration', { text: '', focus: ['阿Ken'] })
    expect(JSON.stringify(session.state)).toBe(before)
    expect(fake.calls.length).toBe(calls)
    expect(a.ranked.map((x: { item: { id: string }; score: number }) => [x.item.id, x.score])).toEqual(b.ranked.map((x: { item: { id: string }; score: number }) => [x.item.id, x.score]))
  })
})

describe('M2-retrieval：紀要的重要度', () => {
  it('萃取給的（夾在 1–5）；沒給或不是數字時 2', async () => {
    const plan: Plan = {
      1: { ex: { narrativeLine: '一', importance: 4 } },
      2: { ex: { narrativeLine: '二' } },
      3: { ex: { narrativeLine: '三', importance: '很高' } },
      4: { ex: { narrativeLine: '四', importance: 9 } },
      5: { ex: { narrativeLine: '五', importance: 0 } },
    }
    const { session } = playSession(plan)
    for (let t = 1; t <= 5; t++) await runTurn(session, '聊天')
    expect(session.state.records.map((r) => any(r).importance)).toEqual([4, 2, 2, 5, 1])
  })

  it('事件的下限：模組在事件上寫 importance，紀要至少是那個值（energyFixture 的 contract_signed 是 4）', async () => {
    const { session } = testSession({ intent: '{"commands":[{"type":"sign_contract","params":{}}]}', narration: '你簽了。', extraction: '{"narrativeLine":"主角簽約","importance":1}' }, [energyFixture])
    expect(any(session.kernel).eventImportance('contract_signed')).toBe(4)
    expect(any(session.kernel).eventImportance('energy_changed')).toBeUndefined()
    await runTurn(session, '我要簽約')
    expect(any(session.state.records[0]).importance).toBe(4)
  })

  it('萃取的提示詞有 importance 的說明（事件與狀態一段）', async () => {
    const { session, fake } = testSession({ narration: '你站在窗邊。', extraction: '{}' })
    await runTurn(session, '我看著窗外')
    const ex = fake.calls.find((c) => c.task === 'extraction')!
    expect(ex.user).toContain('"importance"')
  })

  it('存讀檔、重播都保留重要度', async () => {
    const { session } = await loanStory(2)
    expect(any(saveAndLoad(session).state.records[0]).importance).toBe(4)
    eachBranchReplays(session)
  })
})

describe('M2-retrieval：模組的記憶掛點', () => {
  const probe = {
    id: 'test.memory',
    name: '記憶掛點（測試）',
    tier: 'common',
    memory: [
      {
        id: 'notes',
        tasks: ['narration'],
        query: () => ({ focus: ['祕密基地'] }),
        collect: () => [{ id: 'test.memory:key', kind: 'note', text: '主角在祕密基地藏了一把鑰匙', importance: 5, reasons: ['測試掛點'] }],
        filter: (_ctx: unknown, it: { kind: string; text: string }) => (it.kind === 'record' && it.text.includes('不該想起') ? null : it),
      },
      { id: 'default', collect: () => [{ id: 'test.memory:default', kind: 'note', text: '省略 tasks 時只給正文' }] },
      { id: 'intent', tasks: ['intent'], collect: () => [{ id: 'test.memory:intent', kind: 'note', text: '只給意圖解析' }] },
    ],
  } as unknown as GameModule

  it('collect 提供候選、query 補充回想線索、filter 擋掉候選（記在檢索紀錄）、tasks 限制任務', async () => {
    const { session } = playSession({ 1: { ex: { narrativeLine: '這件事不該想起', importance: 5 } } }, [probe])
    // 被擋掉的紀要不管有沒有被最近正文涵蓋都不載入，檢索紀錄標 filtered
    await runTurn(session, '聊天')
    const r = await runTurn(session, '我想起一些事')
    const t = trace(r)
    expect(memIds(r)).toContain('test.memory:key')
    expect(t.items.find((x) => x.id === 'test.memory:key')!.reasons).toContain('測試掛點')
    expect(t.query.focus).toContain('祕密基地')
    const filtered = t.items.find((x) => x.id === 'rec:rec1')!
    expect(filtered.status).toBe('filtered')
    expect(filtered.by).toBe('test.memory.notes')
    expect(t.items.at(-1)!.status).toBe('filtered') // 被過濾的排最後
    // tasks：省略時只給正文；寫了 intent 的只給意圖解析（意圖解析的 prompt 現在不帶記憶，直接用 recallMemory 驗）
    expect(memIds(r)).toContain('test.memory:default')
    expect(memIds(r)).not.toContain('test.memory:intent')
    const forIntent = recallMemory(session, 'intent', { text: '' }).ranked.map((x: { item: { id: string } }) => x.item.id)
    expect(forIntent).toContain('test.memory:intent')
    expect(forIntent).not.toContain('test.memory:key')
    expect(forIntent).not.toContain('test.memory:default')
    // 意圖解析的 prompt 不帶記憶（現況不變）
    expect(r.prompts.intent!.pack.memory).toEqual([])
  })
})

describe('M2-retrieval：意圖解析的回想線索', () => {
  const RECALL = '{"commands":[],"summary":"問舊事","recall":["阿Ken","  借錢 ",123,"","一二三四五六七八九十一二三四五六七八九十一二三","六","七"]}'

  it('預設提示詞組：規則 I6（不鎖定）與輸出格式有 recall', () => {
    const intent = defaultPromptSet().tasks.intent
    const i6 = intent.rules.find((x) => x.id === 'I6')
    expect(i6).toBeDefined()
    expect(i6!.locked).toBeFalsy()
    expect(i6!.text).toContain('recall')
    expect(intent.outputSpec).toContain('"recall"')
  })

  it('解析：字串、去空白、每個截到 20 字、最多 5 個；寫進判定摘要與 intent_parsed，但不寫進判定摘要的文字', async () => {
    const { session } = await loanStory(3, { 4: { intent: RECALL, ex: LIBRARY(4) } })
    const r = await runTurn(session, '上次那件事，你還記得嗎？')
    const want = ['阿Ken', '借錢', '一二三四五六七八九十一二三四五六七八九十', '六', '七']
    expect(any(r.brief).recall).toEqual(want)
    const ev = session.state.events.filter((e) => e.type === 'intent_parsed').at(-1)!
    expect(ev.payload.recall).toEqual(want)
    expect(renderBrief(session, r.brief)).not.toContain('借錢')
  })

  it('回想線索命中的舊紀要入選，理由寫出命中的線索；線索裡的名字算「被提到」', async () => {
    const { session, results } = await loanStory(7, { 8: { intent: '{"commands":[],"summary":"問舊事","recall":["阿Ken","借錢"]}', ex: LIBRARY(8) } })
    tighten(session, results.at(-1)!, 3000)
    const r = await runTurn(session, '上次那件事，你還記得嗎？')
    const t = trace(r)
    expect(t.query.focus).toEqual(expect.arrayContaining(['阿Ken', '借錢']))
    expect(t.query.mentioned).toContain('阿Ken')
    const rec1 = t.items.find((x) => x.id === 'rec:rec1')!
    expect(rec1.status).toBe('included')
    expect(rec1.reasons.find((x) => x.startsWith('回想線索'))).toMatch(/阿Ken.*借錢|借錢.*阿Ken/)
    expect(memIds(r).filter((id) => id.startsWith('rec:'))[0]).toBe('rec:rec1')
  })

  it('舊的使用者提示詞組（沒有 I6、輸出格式沒有 recall）：退化成只用玩家輸入，不出警告', async () => {
    const { session } = testSession({ intent: '{"commands":[],"summary":"聊天"}', narration: '你們聊了一會。', extraction: '{}' })
    const intent = session.prompts.tasks.intent
    intent.rules = intent.rules.filter((x) => x.id !== 'I6')
    intent.outputSpec = '只輸出 JSON：{"commands":[...],"summary":"一句話描述玩家這輪想做什麼"}'
    const r = await runTurn(session, '和周以寧聊天')
    expect(any(r.brief).recall ?? []).toEqual([])
    expect(r.warnings.filter((w) => /recall|回想/.test(w))).toEqual([])
    expect(trace(r).query.focus).toEqual([])
  })

  it('重生成正文沿用同一組回想線索，不重跑意圖解析', async () => {
    const { session, fake } = await loanStory(3, { 4: { intent: '{"commands":[],"summary":"問舊事","recall":["阿Ken","借錢"]}', ex: LIBRARY(4) } })
    await runTurn(session, '上次那件事，你還記得嗎？')
    const intents = fake.calls.filter((c) => c.task === 'intent').length
    const again = await regenerateTurn(session)
    expect(fake.calls.filter((c) => c.task === 'intent').length).toBe(intents)
    expect(trace(again).query.focus).toEqual(expect.arrayContaining(['阿Ken', '借錢']))
    eachBranchReplays(session)
  })
})

describe('M2-retrieval：確定性與重播（M2-INV-2）', () => {
  it('同樣的劇本跑兩次，每一輪載入的記憶一樣；沒有額外的 AI 呼叫', async () => {
    const run = async () => {
      const { session, fake, results } = await loanStory(6)
      tighten(session, results.at(-1)!, 2500)
      results.push(await runTurn(session, '我想起還欠阿Ken錢'))
      return { results, fake }
    }
    const a = await run()
    const b = await run()
    expect(a.results.map(memIds)).toEqual(b.results.map(memIds))
    // 每一輪剛好三次：意圖解析、正文、萃取
    expect(a.fake.calls.length).toBe(a.results.length * 3)
  })

  it('存讀檔後的狀態一樣，每個分支都能重播', async () => {
    const { session } = await loanStory(4)
    await regenerateTurn(session)
    expect(coreOf(saveAndLoad(session).state)).toEqual(coreOf(session.state))
    eachBranchReplays(session)
  })
})
