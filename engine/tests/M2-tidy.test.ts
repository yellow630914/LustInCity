// M2 收尾修正批 B 的驗收測試：已知事實的整理（裁決 1、探針 P-5、審查 S-7；ADR 0027）與整理記憶的排程、退避
// （探針 P-6、審查 S-1；ADR 0026）。人物事實的 P-8、BND-11、12、15 在 M2-entity 與 boundary/m2-*.test.ts。
// 跑法（engine/）：npx vitest run tests/M2-tidy.test.ts
//
// - 整理後幾條、每條多長是對 AI 輸出的要求，寫在 FACT_TIDY_SPEC（提示詞）；程式只檢查 id 對得上、文字截到安全網 FACT_TEXT_MAX。
// - 已經不成立的（過期、被合併）標 supersededBy，不刪；不進狀態區（GameState.facts）、不進檢索。
// - 一輪最多 UPKEEP_PER_TURN 個整理請求（章節 → 已知事實 → 人物）；失敗依 UPKEEP_BACKOFF 隔幾輪再試，不每輪重送。

import { describe, expect, it } from 'vitest'
import type { ChatRequest } from '../src/ai/types'
import type { GameModule } from '../src/kernel/types'
import { FACTS_ID, FACT_TEXT_MAX, STATE_FACTS, activeFactRecords, deriveFactsState, factsStateOf, type FactRecord, type FactsState } from '../src/modules/core/facts'
import { MEMORY_ID } from '../src/modules/core/memory'
import { turnChanges, undoChange } from '../src/pipeline/changes'
import {
  FACT_TIDY_AT,
  FACT_TIDY_GAP,
  FACT_TIDY_RECORDS,
  FACT_TIDY_SPEC,
  FACT_TIDY_TARGET,
  FACT_TIDY_TURNS,
  UPKEEP_BACKOFF,
  UPKEEP_PER_TURN,
  factsTidyDue,
  parseTidy,
  upkeepWait,
} from '../src/pipeline/maintain'
import { recallMemory } from '../src/pipeline/memory'
import { createSession, moduleCtx, type Session } from '../src/pipeline/session'
import { saveGame } from '../src/pipeline/timeline'
import { runTurn, type TurnResult } from '../src/pipeline/turn'
import { defaultPromptSet } from '../src/prompts/defaults'
import { loadPromptSet } from '../src/prompts/promptset'
import { MINUTES_PER_DAY } from '../src/core/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

/* eslint-disable @typescript-eslint/no-explicit-any */
const any = (x: unknown) => x as any

const ZHOU_ID = 'roommate_zhou'
const KEN_ID = 'bartender_ken'
const ZHOU = { id: ZHOU_ID, name: '周以寧', role: 'present' }

const isTidy = (req: ChatRequest) => req.user.includes('【要整理的已知事實】')
const isChapter = (req: ChatRequest) => req.user.includes('【要壓縮的回合紀要】')
const isMerge = (req: ChatRequest) => req.user.includes('【要整理的人物筆記】')
/** 送出的事實 id（依送出的順序） */
const sentIds = (req: ChatRequest) => [...req.user.matchAll(/^\[(g[\w]+)\] /gm)].map((m) => m[1]!)

type Plan = Record<number, (s: Session) => Record<string, unknown>>

/** 每輪的萃取依 plan[輪次]；摘要任務由 summarization 回應（預設 {}） */
function story(plan: Plan = {}, summarization?: (req: ChatRequest, s: Session) => string, modules: GameModule[] = []) {
  let s!: Session
  const { session, fake } = testSession(
    any({
      intent: '{"commands":[]}',
      narration: () => `第 ${s.state.turn} 輪的正文。`,
      extraction: () => JSON.stringify({ narrativeLine: `第${s.state.turn}輪和周以寧聊天`, characters: [ZHOU], ...(plan[s.state.turn]?.(s) ?? {}) }),
      summarization: (req: ChatRequest) => (summarization ? summarization(req, s) : '{}'),
    }),
    modules,
  )
  s = session
  return { session, fake }
}

async function play(s: Session, n: number, input = '和周以寧聊天', signal?: AbortSignal): Promise<TurnResult[]> {
  const out: TurnResult[] = []
  for (let i = 0; i < n; i++) out.push(await runTurn(s, input, signal ? { signal } : {}))
  return out
}

/** n 條新的事實（文字帶輪次，彼此不同） */
const facts = (turn: number, n: number) => Array.from({ length: n }, (_, i) => `第${turn}輪的事${i + 1}`)
const records = (s: Session): FactRecord[] => factsStateOf(s.state).items
const live = (s: Session) => activeFactRecords(factsStateOf(s.state))
const byText = (s: Session, text: string) => records(s).find((f) => f.text === text)!
const tidyCalls = (fake: { calls: ChatRequest[] }) => fake.calls.filter((c) => (c.task as string) === 'summarization' && isTidy(c))

describe('M2 收尾 批 B：已知事實的整理（ADR 0027）', () => {
  it('常數：時機留在程式（暫定 20 條／10 輪，條數觸發至少隔 3 輪）；整理後幾條、每條多長寫在提示詞（FACT_TIDY_SPEC）', () => {
    expect([FACT_TIDY_AT, FACT_TIDY_TURNS, FACT_TIDY_GAP, FACT_TIDY_RECORDS]).toEqual([20, 10, 3, 20])
    expect(FACT_TIDY_AT).toBe(STATE_FACTS)
    expect(FACT_TEXT_MAX).toBe(200)
    expect(FACT_TIDY_SPEC).toContain('"expired"')
    expect(FACT_TIDY_SPEC).toContain('"merged"')
    expect(FACT_TIDY_SPEC).toContain('40 字內')
    // 整理後的目標條數寫在提示詞（M2-WB-05：依序做的步驟，瑣事也算過期，做完還超過就繼續；
    // M2-WB-10：條數是盡量的目標，正確優先，ADR 0033）
    expect(FACT_TIDY_TARGET).toBe(15)
    expect(FACT_TIDY_SPEC).toContain('目標是整理後留下的已知事實在 15 條以下')
    expect(FACT_TIDY_SPEC).toContain('瑣碎、一次性、之後的劇情用不到的也列進 expired')
    expect(FACT_TIDY_SPEC).toContain('做完還超過 15 條時')
    // summarization 的前言說明它也整理已知事實；存著舊預設前言（沒改過）的提示詞組讀進來時換成新的，改過的照舊
    const preamble = defaultPromptSet().tasks.summarization.preamble
    expect(preamble).toContain('已知事實')
    const saved = (text: string) => {
      const set: any = structuredClone(defaultPromptSet())
      set.tasks.summarization.preamble = text
      return loadPromptSet(JSON.parse(JSON.stringify(set))).tasks.summarization.preamble
    }
    expect(saved('你是文字遊戲的記錄員，負責把一段時間的回合紀要整理成章節摘要，或把一個人物的筆記整理得更精簡。只根據提供的內容。')).toBe(preamble)
    expect(saved('我自己寫的前言')).toBe('我自己寫的前言')
  })

  it('到期：只看上一輪以前記下的（這一輪的還能撤銷）；多於 20 條才因條數送出；prompt 列出每條的 id 與日子、最近的紀要', async () => {
    const { session: s, fake } = story({ 1: () => ({ facts: facts(1, 20) }), 2: () => ({ facts: facts(2, 1) }) })
    const [r1, r2, r3] = await play(s, 3)
    // 第 1 輪：20 條都是這一輪的；第 2 輪：上一輪以前的 20 條，不多於 20；第 3 輪：21 條
    expect(r1!.memoryPrompts).toBeUndefined()
    expect(r2!.memoryPrompts).toBeUndefined()
    const sent = tidyCalls(fake)
    expect(sent).toHaveLength(1)
    expect(r3!.memoryPrompts?.[0]?.user).toBe(sent[0]!.user)
    const ids = sentIds(sent[0]!)
    expect(ids).toEqual(live(s).map((f) => f.id))
    expect(ids).toHaveLength(21)
    for (const f of live(s)) expect(sent[0]!.user).toContain(`[${f.id}] ${f.text}（9/1（週一，第 1 天）`)
    for (const title of ['【現在】', '【最近的回合紀要（判斷用，不必整理）】', '【要寫的】']) expect(sent[0]!.user).toContain(title)
    expect(sent[0]!.user).toContain('第1輪和周以寧聊天')
    expect(sent[0]!.user).not.toContain('第3輪和周以寧聊天')
    expect(sent[0]!.user).toContain(FACT_TIDY_SPEC)
    // 只看提供的內容：不放狀態區、記憶與最近正文
    expect(sent[0]!.user).not.toContain('【最近的正文】')
  })

  it('滿 FACT_TIDY_TURNS 輪也整理（過了期的約定沒有新的事實也會過期）；沒有事實時不送', async () => {
    const { session: s, fake } = story({ 1: () => ({ facts: ['主角約了周以寧週末吃飯'] }) })
    const rs = await play(s, 11)
    expect(rs.findIndex((r) => r.memoryPrompts?.some((p) => p.user.includes('【要整理的已知事實】')))).toBe(FACT_TIDY_TURNS - 1)
    expect(tidyCalls(fake)).toHaveLength(1)
    const { session: empty, fake: f2 } = story()
    await play(empty, 11)
    expect(tidyCalls(f2)).toHaveLength(0)
  })

  it('過期與合併：標 supersededBy、不刪；GameState.facts 只放現在成立的；合併後的時間與輪次取被合併的最晚那一條（P-5）；本輪變化一行、不能撤銷', async () => {
    const { session: s } = story(
      {
        1: () => ({ facts: ['主角欠周以寧兩百元', ...facts(1, 10)] }),
        2: () => ({ facts: ['主角還了周以寧一百元', ...facts(2, 10)], scene: { minutes: 2 * MINUTES_PER_DAY } }),
      },
      (req) => {
        if (!isTidy(req)) return '{}'
        const id = (t: string) => req.user.match(new RegExp(`^\\[(g\\w+)\\] ${t}`, 'm'))![1]
        return JSON.stringify({ expired: [id('第1輪的事1'), id('第2輪的事1')], merged: [{ from: [id('主角欠周以寧兩百元'), id('主角還了周以寧一百元')], text: '主角還欠周以寧一百元' }] })
      },
    )
    const [, , r3] = await play(s, 3)
    const owe = byText(s, '主角欠周以寧兩百元')
    const paid = byText(s, '主角還了周以寧一百元')
    const made = byText(s, '主角還欠周以寧一百元')
    const ev = s.state.events.find((e) => e.type === 'facts_tidied')!
    expect(ev.turn).toBe(3)
    expect(ev.source).toBe('system')
    // 合併：新的一條 id g<序號>_1，排在被合併的最後一條後面；輪次與時間取最晚的（第 2 輪），不是整理的那一輪
    expect(made).toMatchObject({ id: `g${ev.seq}_1`, turn: 2, time: paid.time, mergedFrom: [owe.id, paid.id] })
    expect(made.time).toBeGreaterThan(owe.time!)
    expect(records(s).indexOf(made)).toBe(records(s).indexOf(paid) + 1)
    expect([owe.supersededBy, paid.supersededBy]).toEqual([made.id, made.id])
    // 過期：supersededBy＝那一次整理的事件 id、expired
    expect(byText(s, '第1輪的事1')).toMatchObject({ supersededBy: ev.id, expired: true })
    expect(byText(s, '第2輪的事1')).toMatchObject({ supersededBy: ev.id, expired: true })
    // 不刪：全部 22 條加上合併的 1 條都在紀錄裡
    expect(records(s)).toHaveLength(23)
    expect(s.state.facts).toEqual(live(s).map((f) => f.text))
    expect(s.state.facts).toHaveLength(19)
    for (const t of ['主角欠周以寧兩百元', '主角還了周以寧一百元', '第1輪的事1', '第2輪的事1']) expect(s.state.facts).not.toContain(t)
    expect(s.state.facts).toContain('主角還欠周以寧一百元')
    // 本輪變化：一行（不能撤銷：引擎的流程）
    const line = r3!.changes.find((c) => c.eventId === ev.id)!
    expect(line.text).toBe('整理已知事實：2 條已經不成立、2 條合併成 1 條')
    expect(line.undoable).toBe(false)
    expect(undoChange(s, ev.id).ok).toBe(false)
    // 查詢 core.facts.records（給介面）：含已經不成立的
    const q = moduleCtx(s).query<FactRecord[]>('core.facts.records')!
    expect(q).toEqual(records(s))
    expect(q).not.toBe(records(s))
    eachBranchReplays(s)
    const loaded = saveAndLoad(s)
    expect(factsStateOf(loaded.state)).toEqual(factsStateOf(s.state))
    expect(loaded.state.facts).toEqual(s.state.facts)
  })

  it('已經不成立的不進檢索；現在成立的舊事實是候選，id 是 fact:g<序號>（S-7），撤銷別的事實之後 id 不變', async () => {
    const { session: s } = story(
      { 1: () => ({ facts: ['周以寧的老家在海邊的漁村', '周以寧養了一隻貓', ...facts(1, 20)] }), 3: () => ({ facts: ['第3輪的新事'] }) },
      (req) => {
        if (!isTidy(req)) return '{}'
        const id = req.user.match(/^\[(g\w+)\] 周以寧養了一隻貓/m)![1]
        return JSON.stringify({ expired: [id] })
      },
    )
    await play(s, 2)
    const fishing = byText(s, '周以寧的老家在海邊的漁村')
    const added = s.state.events.find((e) => e.type === 'fact_added' && e.payload.text === '周以寧的老家在海邊的漁村')!
    expect(fishing.id).toBe(`g${added.seq}`)
    const ids = (q: string) => recallMemory(s, 'narration', { text: q }).ranked.map((x) => x.item.id)
    // 21 條有效、狀態區放最後 20 條：最早的一條（漁村）是候選；已經不成立的（貓）不是
    expect(live(s)).toHaveLength(21)
    expect(ids('漁村')).toContain(`fact:${fishing.id}`)
    expect(ids('貓').some((id) => id === `fact:${byText(s, '周以寧養了一隻貓').id}`)).toBe(false)
    // 撤銷這一輪的事實（第 3 輪）：其他事實的 id 不變
    const [r3] = await play(s, 1)
    const before = live(s).map((f) => f.id).filter((id) => id !== byText(s, '第3輪的新事').id)
    const line = r3!.changes.find((c) => c.text === '第3輪的新事')!
    expect(line.undoable).toBe(true)
    expect(undoChange(s, line.eventId).ok).toBe(true)
    expect(live(s).map((f) => f.id)).toEqual(before)
    expect(ids('漁村')).toContain(`fact:${fishing.id}`)
    eachBranchReplays(s)
  })

  it('AI 回報沒有要改的（{}）：記 facts_tidied（下一次從這一輪算起），本輪變化沒有一行；格式不對、對不上的幾筆略過並警告', async () => {
    let reply = '{}'
    const { session: s, fake } = story({ 1: () => ({ facts: facts(1, 21) }) }, (req) => (isTidy(req) ? reply : '{}'))
    const [, r2] = await play(s, 2)
    const ev = s.state.events.filter((e) => e.type === 'facts_tidied')
    expect(ev).toHaveLength(1)
    expect(ev[0]!.payload).toEqual({ expired: [], merged: [] })
    expect(r2!.changes.some((c) => c.eventId === ev[0]!.id)).toBe(false)
    expect(r2!.warnings).toEqual([])
    expect(factsStateOf(s.state).lastTidy).toBe(2)
    // 整理過、還是 21 條：沒有新的事實，不重送；下一次是距離上一次整理滿 10 輪
    await play(s, FACT_TIDY_TURNS - 1)
    expect(tidyCalls(fake)).toHaveLength(1)
    reply = JSON.stringify({ expired: ['g_nope', 42, null], merged: [{ from: ['g_nope'], text: '對不上' }, { text: '沒有 from' }, 'x'] })
    const [r] = await play(s, 1)
    expect(tidyCalls(fake)).toHaveLength(2)
    expect(r!.warnings).toEqual(['整理已知事實：有 6 筆格式不對或對不上，沒有記錄'])
    expect(live(s)).toHaveLength(21)
  })

  it('整理後還多於 20 條：有新的事實、而且距離上一次整理至少 FACT_TIDY_GAP 輪才再送（不每輪重送）', async () => {
    const plan: Plan = { 1: () => ({ facts: facts(1, 21) }) }
    for (let t = 2; t <= 8; t++) plan[t] = () => ({ facts: facts(t, 1) })
    const { session: s, fake } = story(plan, () => '{}')
    const rs = await play(s, 8)
    const at = rs.map((r, i) => (r.memoryPrompts?.some((p) => p.user.includes('【要整理的已知事實】')) ? i + 1 : 0)).filter(Boolean)
    expect(at).toEqual([2, 2 + FACT_TIDY_GAP, 2 + 2 * FACT_TIDY_GAP])
    expect(tidyCalls(fake)).toHaveLength(3)
  })

  it('合併的文字和另一條現在成立的事實一樣：併進那一條，不另記；同一條事實只算一次（先合併、後過期）', async () => {
    const { session: s } = story({ 1: () => ({ facts: ['甲', '乙', '丙', ...facts(1, 18)] }) }, (req) => {
      if (!isTidy(req)) return '{}'
      const [a, b, c] = sentIds(req)
      return JSON.stringify({ merged: [{ from: [a, b], text: '丙' }], expired: [a, c] })
    })
    await play(s, 2)
    const c = byText(s, '丙')
    expect([byText(s, '甲').supersededBy, byText(s, '乙').supersededBy]).toEqual([c.id, c.id])
    // a 已經被合併，過期那一筆略過；c 過期
    expect(byText(s, '甲').expired).toBeUndefined()
    expect(c.expired).toBe(true)
    expect(records(s).filter((f) => f.text === '丙')).toHaveLength(1)
    expect(s.state.facts).not.toContain('丙')
  })

  it('parseTidy：只留送出的 id；merged 要有文字與至少一個 id；文字截到 FACT_TEXT_MAX；不是 JSON 才算失敗', () => {
    const ids = ['g1', 'g2', 'g3', 'g4']
    expect(parseTidy('{}', ids)).toEqual({ ok: true, expired: [], merged: [], bad: 0 })
    expect(parseTidy('{"expired": [], "merged": []}', ids)).toEqual({ ok: true, expired: [], merged: [], bad: 0 })
    const r = parseTidy(JSON.stringify({ expired: ['g1', 'g1', ' g4 ', 'g9'], merged: [{ from: ['g1', 'g2', 'g2', 'g9'], text: '長'.repeat(250) }, { from: ['g3'], text: '  ' }, { from: 'g3', text: 'x' }] }), ids)
    expect(r).toEqual({ ok: true, expired: ['g4'], merged: [{ from: ['g1', 'g2'], text: '長'.repeat(FACT_TEXT_MAX) }], bad: 4 })
    expect(parseTidy('{"expired": "g1"}', ids)).toEqual({ ok: true, expired: [], merged: [], bad: 1 })
    for (const raw of ['', '壞掉', '[]', '抱歉，我不能協助。', '{"expired": [']) expect(parseTidy(raw, ids).ok, raw).toBe(false)
  })
})

describe('M2 收尾 批 B：舊存檔的已知事實（ADR 0027）', () => {
  async function played() {
    const { session: s } = story({ 1: () => ({ facts: ['舊事實一', '舊事實二'] }), 2: () => ({ facts: ['舊事實三'] }) })
    await play(s, 2)
    return s
  }
  /** M2 收尾之前的存檔：沒有 core.facts 的模組狀態，fact_removed 只有 text */
  function downgrade(data: any, keepTimeline: boolean) {
    const fix = (st: any) => {
      delete st.modules[FACTS_ID]
      for (const e of st.events ?? []) if (e.type === 'fact_removed') e.payload = { text: e.payload.text }
    }
    fix(data.state)
    if (keepTimeline) {
      fix(data.timeline.root.state)
      for (const e of data.timeline.offline) if (e.type === 'fact_removed') e.payload = { text: e.payload.text }
    } else delete data.timeline
    return data
  }
  const load = (s: Session, data: any) => createSession({ world: s.world, prompts: s.prompts, ai: s.ai, modules: [], state: data.state, timeline: data.timeline })

  it('沒有時間線：從事件日誌推回同樣的 id（g<序號>）；日誌推不出來的補 go1…（輪次 0）', async () => {
    const s = await played()
    const want = live(s).map((f) => [f.id, f.text, f.turn])
    const data = downgrade(JSON.parse(JSON.stringify(saveGame(s))), false)
    data.state.facts.push('日誌裡沒有的事實')
    const loaded = load(s, data)
    expect(live(loaded).map((f) => [f.id, f.text, f.turn])).toEqual([...want, ['go1', '日誌裡沒有的事實', 0]])
    expect(loaded.state.facts).toEqual([...s.state.facts, '日誌裡沒有的事實'])
    // 推回的和用 deriveFactsState 算的一樣（純函式、不改狀態）
    expect(deriveFactsState(data.state)).toEqual(factsStateOf(loaded.state))
  })

  it('有時間線：從根重播重建；舊格式的撤銷（fact_removed 只有 text）照樣能重播；讀進來之後照常整理', async () => {
    // 第 2 輪記一條、撤銷（存檔降級成舊格式的 fact_removed）
    const { session: s2 } = story({ 1: () => ({ facts: ['舊事實一'] }), 2: () => ({ facts: ['要撤銷的'] }) })
    const [, r2] = await play(s2, 2)
    expect(undoChange(s2, r2!.changes.find((c) => c.text === '要撤銷的')!.eventId).ok).toBe(true)
    const loaded = load(s2, downgrade(JSON.parse(JSON.stringify(saveGame(s2))), true))
    expect(loaded.state.facts).toEqual(['舊事實一'])
    expect(live(loaded).map((f) => f.id)).toEqual(live(s2).map((f) => f.id))
    eachBranchReplays(loaded)
    await play(loaded, 1)
    eachBranchReplays(loaded)
  })
})

describe('M2 收尾 批 B：整理記憶的排程與退避（ADR 0026）', () => {
  it('一輪最多 UPKEEP_PER_TURN 個請求：章節 → 已知事實 → 人物（有效事實多的先）；沒輪到的下一輪送；事件依同樣的順序', async () => {
    expect(UPKEEP_PER_TURN).toBe(3)
    const week = { scene: { minutes: 7 * MINUTES_PER_DAY } }
    const notes = (id: string, name: string, n: number) => Array.from({ length: n }, (_, i) => ({ id, name, note: `${name}的第${i + 1}條` }))
    const MERGED = JSON.stringify({ facts: [{ text: '整理後的一條', importance: 3 }] })
    const { session: s, fake } = story(
      {
        1: () => week,
        2: () => week,
        3: () => ({ ...week, facts: facts(3, 21), npcNotes: [...notes(ZHOU_ID, '周以寧', 13), ...notes(KEN_ID, '阿Ken', 14)] }),
      },
      (req) => (isChapter(req) ? '{"text":"三週過去了。","keyFacts":[]}' : isMerge(req) ? MERGED : '{}'),
    )
    const rs: TurnResult[] = []
    while (!rs.some((r) => (r.memoryPrompts?.length ?? 0) >= UPKEEP_PER_TURN) && s.state.turn < 6) rs.push(...(await play(s, 1)))
    const r = rs.at(-1)!
    const kinds = (ps: { user: string }[]) => ps.map((p) => (p.user.includes('【要壓縮的回合紀要】') ? 'chapter' : p.user.includes('【要整理的已知事實】') ? 'facts' : p.user.includes('阿Ken的第1條') ? 'ken' : p.user.includes('周以寧的第1條') ? 'zhou' : '?'))
    expect(kinds(r.memoryPrompts!)).toEqual(['chapter', 'facts', 'ken'])
    const turn = r.turn
    const upkeep = (t: number) => s.state.events.filter((e) => e.turn === t && ['chapter_summarized', 'facts_tidied', 'npc_facts_merged'].includes(e.type)).map((e) => e.type + (e.payload.npcId ? `:${e.payload.npcId}` : ''))
    expect(upkeep(turn)).toEqual(['chapter_summarized', 'facts_tidied', `npc_facts_merged:${KEN_ID}`])
    const [next] = await play(s, 1)
    expect(kinds(next!.memoryPrompts!)).toEqual(['zhou'])
    expect(upkeep(turn + 1)).toEqual([`npc_facts_merged:${ZHOU_ID}`])
    expect(fake.calls.filter((c) => (c.task as string) === 'summarization')).toHaveLength(4)
    eachBranchReplays(s)
  })

  it('失敗：警告「整理已知事實失敗：…（N 輪後再試）」、upkeep_failed（system、不顯示）；依 2、4、8、8 輪再送；成功之後歸零', async () => {
    expect(UPKEEP_BACKOFF).toEqual([2, 4, 8])
    expect([1, 2, 3, 4, 9].map(upkeepWait)).toEqual([2, 4, 8, 8, 8])
    let ok = false
    const sentAt: number[] = []
    const { session: s } = story({ 1: () => ({ facts: facts(1, 21) }) }, (req, st) => {
      if (!isTidy(req)) return '{}'
      sentAt.push(st.state.turn)
      if (!ok) throw new Error('連線中斷')
      return '{}'
    })
    const warned: Record<number, string[]> = {}
    for (let t = 1; t <= 23; t++) {
      if (t === 23) ok = true
      const [r] = await play(s, 1)
      const w = r!.warnings.filter((x) => x.startsWith('整理已知事實'))
      if (w.length) warned[t] = w
      // 失敗不影響這一輪
      expect(r!.turn).toBe(t)
    }
    expect(sentAt).toEqual([2, 4, 8, 16])
    expect(warned).toEqual({
      2: ['整理已知事實失敗：連線中斷（2 輪後再試）'],
      4: ['整理已知事實失敗：連線中斷（4 輪後再試）'],
      8: ['整理已知事實失敗：連線中斷（8 輪後再試）'],
      16: ['整理已知事實失敗：連線中斷（8 輪後再試）'],
    })
    // （章節摘要這裡回 {}，也會失敗：工作各自退避，只看已知事實的）
    const failedOf = (job: string) => s.state.events.filter((e) => e.type === 'upkeep_failed' && e.payload.job === job)
    const failed = failedOf('facts')
    expect(failedOf('chapter').length).toBeGreaterThan(0)
    expect(failed.map((e) => [e.turn, e.payload.job, e.payload.fails])).toEqual([
      [2, 'facts', 1],
      [4, 'facts', 2],
      [8, 'facts', 3],
      [16, 'facts', 4],
    ])
    for (const e of failed) {
      expect(e.source).toBe('system')
      expect(e.visibility).toBe('hidden')
    }
    expect(turnChanges(s, 16).some((c) => c.eventId === failed.at(-1)!.id)).toBe(false)
    // 第 24 輪成功（第 16 輪之後 8 輪）
    await play(s, 1)
    expect(sentAt).toEqual([2, 4, 8, 16, 24])
    expect(s.state.events.filter((e) => e.type === 'facts_tidied')).toHaveLength(1)
    // 成功之後再失敗：從第 1 次算（隔 2 輪）
    ok = false
    await play(s, FACT_TIDY_TURNS)
    expect(failedOf('facts').at(-1)!.payload.fails).toBe(1)
    expect(failedOf('facts').at(-1)!.turn).toBe(24 + FACT_TIDY_TURNS)
    eachBranchReplays(s)
  })

  it('玩家按停止：警告「…已停止（下一輪再試）」，不記失敗；下一輪照樣送', async () => {
    let ctrl = new AbortController()
    let stop = true
    const { session: s, fake } = story({ 1: () => ({ facts: facts(1, 21) }) }, (req) => {
      if (!isTidy(req)) return '{}'
      if (stop) {
        ctrl.abort()
        throw new Error('aborted')
      }
      return '{}'
    })
    await play(s, 1, '和周以寧聊天', ctrl.signal)
    const [r2] = await play(s, 1, '和周以寧聊天', ctrl.signal)
    expect(r2!.warnings).toContain('整理已知事實失敗：已停止（下一輪再試）')
    expect(s.state.events.some((e) => e.type === 'upkeep_failed')).toBe(false)
    stop = false
    ctrl = new AbortController()
    await play(s, 1, '和周以寧聊天', ctrl.signal)
    expect(tidyCalls(fake)).toHaveLength(2)
    expect(s.state.events.some((e) => e.type === 'facts_tidied')).toBe(true)
  })

  it('S-1：寫入時丟出例外（訂閱丟例外）→ 這個工作寫的都退回、算失敗（退避）；同一輪的其他工作照常', async () => {
    let boom = true
    const trap: GameModule = {
      id: 'test.trap',
      name: '寫入時丟例外',
      tier: 'common',
      subscribe: [
        {
          id: 'trap',
          events: ['facts_tidied'],
          run: () => {
            if (boom) throw new Error('訂閱壞掉了')
          },
        },
      ],
    }
    const week = { scene: { minutes: 7 * MINUTES_PER_DAY } }
    const { session: s } = story(
      { 1: () => week, 2: () => week, 3: () => ({ ...week, facts: facts(3, 21) }) },
      (req) => {
        if (isChapter(req)) return '{"text":"三週過去了。","keyFacts":[]}'
        if (isTidy(req)) return JSON.stringify({ expired: sentIds(req).slice(0, 2) })
        return '{}'
      },
      [trap],
    )
    const rs: TurnResult[] = []
    while (!rs.some((r) => r.warnings.some((w) => w.startsWith('整理已知事實失敗'))) && s.state.turn < 6) rs.push(...(await play(s, 1)))
    const r = rs.at(-1)!
    expect(r.warnings).toContain('整理已知事實失敗：訂閱壞掉了（2 輪後再試）')
    // 退回：沒有 facts_tidied、事實沒變、序號沒有空洞以外的影響（重播一致）
    expect(s.state.events.some((e) => e.type === 'facts_tidied')).toBe(false)
    expect(live(s)).toHaveLength(21)
    expect(factsStateOf(s.state).lastTidy).toBeUndefined()
    // 同一輪的章節照常
    expect(s.state.events.filter((e) => e.type === 'chapter_summarized' && e.turn === r.turn)).toHaveLength(1)
    expect((s.state.modules[MEMORY_ID] as { chapters: unknown[] }).chapters).toHaveLength(1)
    eachBranchReplays(s)
    boom = false
    await play(s, 2)
    expect(live(s)).toHaveLength(19)
    eachBranchReplays(s)
  })

  it('factsTidyDue 是純函式：沒有模組狀態的舊狀態也能算（從事件日誌推回），不改狀態', async () => {
    const { session: s } = story({ 1: () => ({ facts: facts(1, 21) }) })
    await play(s, 1)
    const st = structuredClone(s.state)
    delete st.modules[FACTS_ID]
    st.turn = 2
    const before = structuredClone(st)
    const due = factsTidyDue(st)
    expect(due?.facts.map((f) => f.text)).toEqual(facts(1, 21))
    expect(st).toEqual(before)
    const fs = (s.state.modules[FACTS_ID] as FactsState).items
    expect(due?.facts.map((f) => f.id)).toEqual(fs.map((f) => f.id))
  })
})
