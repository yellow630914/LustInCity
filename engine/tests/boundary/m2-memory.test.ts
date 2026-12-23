// M2 記憶的邊界測試（02 章 §2.2–§3、01 章 §10；ADR 0010、0019、0021–0024；INV-33～38）。
// 跑法（engine/）：npx vitest run tests/boundary/m2-memory.test.ts
//
// - 純函式的數值邊界：打分（rankMemory、keywordScores）、回想線索（parseRecall）、章節摘要與人物筆記整理的解析
//   （parseChapter、parseMerge）、到期判斷（chapterDue、mergeDue）、人物檔案（profileFacts）、知識片段（chunkLore）。
// - 假的 AI 送對抗性的回應：壞掉的 JSON、拒絕、丟例外、空白、少欄位、型別錯、超出上限、不存在的 id、未滿 18 歲的新人物、
//   萃取自行快轉時間。
// - 性質測試：隨機輸入下打分在 [0, 1]、與輸入順序無關；隨機的長局（含撤銷、重生成、存讀檔）下年齡、夾值、時間只前進、
//   記憶的結構與重播一致永遠成立。隨機數用自己的 mulberry32，不用引擎的 rng。
//
// 找到的問題用 it.fails 標出（修好之後會變紅，提醒拿掉 .fails），重現在 tests/pending/bug-boundary-m2.test.ts。

import { describe, expect, it } from 'vitest'
import { AiRouter, defaultAiConfig } from '../../src/ai/router'
import type { ChatRequest, ChatResult, Provider } from '../../src/ai/types'
import { MINUTES_PER_DAY } from '../../src/core/types'
import type { MemoryItem, RecallQuery } from '../../src/kernel/types'
import { CHAPTER_MAX_RECORDS, CHAPTER_MIN_TURNS, CHAPTER_SPAN, CHAPTER_TEXT_MAX, CHAPTER_TURNS, KEY_FACT_TEXT_MAX, MEMORY_ID, PINNED_CHAPTERS, chapterDue } from '../../src/modules/core/memory'
import { NPC_FACT_TEXT_MAX, PROFILE_FACTS, factImportance, profileFacts } from '../../src/modules/core/people'
import { turnChanges, undoChange } from '../../src/pipeline/changes'
import { MERGE_AT, MERGE_PER_TURN, mergeDue, parseChapter, parseMerge } from '../../src/pipeline/maintain'
import { DEFAULT_IMPORTANCE, KNOWLEDGE_PER_ENTRY, RECALL_WEIGHTS, RECENCY_HALF_LIFE, keywordScores, rankMemory, recallMemory } from '../../src/pipeline/memory'
import { RECALL_TEXT_MAX, parseRecall } from '../../src/pipeline/intent'
import type { Session } from '../../src/pipeline/session'
import { regenerateTurn, runTurn, type TurnResult } from '../../src/pipeline/turn'
import { CHUNK_MAX, CHUNK_MIN, chunkLore } from '../../src/world/knowledge'
import { estimateTokens } from '../../src/prompts/packer'
import type { LoreEntry } from '../../src/world/types'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from '../helpers'

/* eslint-disable @typescript-eslint/no-explicit-any */
const any = (x: unknown) => x as any
const len = (t: string) => [...t].length

function mulberry32(a: number) {
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!

const ZHOU_ID = 'roommate_zhou'
const KEN_ID = 'bartender_ken'
const ZHOU = { id: ZHOU_ID, name: '周以寧', role: 'present' }

type Fact = { id: string; text: string; turn: number; time?: number; importance: number; supersededBy?: string; mergedFrom?: string[] }
const factsOf = (s: Session, id = ZHOU_ID) => (any(s.state.npcs[id])?.facts ?? []) as Fact[]
const active = (s: Session, id = ZHOU_ID) => factsOf(s, id).filter((f) => !f.supersededBy)
const chapters = (s: Session) => ((s.state.modules[MEMORY_ID] as { chapters?: any[] } | undefined)?.chapters ?? []) as any[]
const isMerge = (req: ChatRequest) => req.user.includes('要整理的人物筆記')
const isChapter = (req: ChatRequest) => req.user.includes('要壓縮的回合紀要')

type Reply = string | ((req: ChatRequest) => string)

/** 每輪：意圖沒有指令；萃取依 plan[輪次]（預設：周以寧在場）；摘要任務由 summarization 回應 */
function story(opts: { plan?: Record<number, (s: Session) => Record<string, unknown> | string>; summarization?: Reply; intent?: Reply } = {}) {
  let s: Session
  const { session, fake } = testSession(
    any({
      intent: opts.intent ?? '{"commands":[]}',
      narration: () => `第 ${s.state.turn} 輪的正文。周以寧在廚房煮麵。`,
      extraction: () => {
        const p = opts.plan?.[s.state.turn]?.(s)
        if (typeof p === 'string') return p
        return JSON.stringify({ narrativeLine: `第${s.state.turn}輪`, characters: [ZHOU], ...(p ?? {}) })
      },
      summarization: opts.summarization ?? (() => '{}'),
    }),
  )
  s = session
  return { session, fake }
}

async function play(s: Session, n: number, input = '和周以寧聊天'): Promise<TurnResult[]> {
  const out: TurnResult[] = []
  for (let i = 0; i < n; i++) out.push(await runTurn(s, input))
  return out
}

/** 把某些任務換成「拒絕」（stopReason refusal）或丟例外；其他任務照原本的假服務（testSession 回傳的 fake） */
function overrideWith(s: Session, fake: Provider, how: Partial<Record<string, { refusal?: string; throw?: string }>>) {
  const provider: Provider = {
    id: 'anthropic',
    async chat(req): Promise<ChatResult> {
      const h = how[req.task as string]
      if (h?.throw !== undefined) throw new Error(h.throw)
      if (h?.refusal !== undefined) return { text: h.refusal, stopReason: 'refusal', model: req.model, usage: {} }
      return fake.chat(req)
    },
  } as Provider
  ;(s as any).ai = new AiRouter(defaultAiConfig(), [provider])
}

// ---------------------------------------------------------------------------------------------
// 打分
// ---------------------------------------------------------------------------------------------

const T0 = 100 * MINUTES_PER_DAY
const query = (o: Partial<RecallQuery> = {}): RecallQuery => ({ task: 'narration', text: '', focus: [], turn: 10, time: T0, location: 'here', present: [], mentioned: [], ...o })
const item = (o: Partial<MemoryItem> & { id: string }): MemoryItem => ({ kind: 'record', text: `第${o.id}段`, ...o })
const one = (it: MemoryItem, q: RecallQuery = query()) => rankMemory([it], q)[0]!

describe('邊界 M2：打分（02 章 §3.2）', () => {
  it('重要度：0、1、2.5、5、6、−3、1e9、省略 → (clamp(重要度, 1, 5) − 1) / 4', () => {
    const cases: [number | undefined, number][] = [
      [0, 0],
      [1, 0],
      [2.5, 0.375],
      [5, 1],
      [6, 1],
      [-3, 0],
      [1e9, 1],
      [undefined, (DEFAULT_IMPORTANCE - 1) / 4],
    ]
    for (const [imp, want] of cases) expect(one(item({ id: 'a', ...(imp !== undefined ? { importance: imp } : {}) })).parts.importance, String(imp)).toBeCloseTo(want, 10)
  })

  it('新近度：同一刻 1、半衰期 0.5、兩倍 0.25、未來 1、沒有時間 0.5、很久以前接近 0 但不是負數', () => {
    const r = (time: number | undefined) => one(item({ id: 'a', ...(time !== undefined ? { time } : {}) })).parts.recency
    expect(r(T0)).toBe(1)
    expect(r(T0 - RECENCY_HALF_LIFE)).toBeCloseTo(0.5, 12)
    expect(r(T0 - 2 * RECENCY_HALF_LIFE)).toBeCloseTo(0.25, 12)
    expect(r(T0 + 1)).toBe(1)
    expect(r(T0 + 1e12)).toBe(1)
    expect(r(undefined)).toBe(0.5)
    expect(r(0)).toBeGreaterThanOrEqual(0)
    expect(r(0)).toBeLessThan(1e-3)
  })

  it('人物與地點：在場又被提到 → 1；只有地點 → 0.4；地點不同、人物不相干 → 0；沒有 entities → 0', () => {
    const q = query({ present: ['p'], mentioned: ['p', 'm'], location: 'here' })
    expect(one(item({ id: 'a', entities: ['p'] }), q).parts.entity).toBe(1)
    expect(one(item({ id: 'a', entities: ['m'] }), q).parts.entity).toBe(0.6)
    expect(one(item({ id: 'a', location: 'here' }), q).parts.entity).toBe(0.4)
    expect(one(item({ id: 'a', location: 'there', entities: ['x'] }), q).parts.entity).toBe(0)
    expect(one(item({ id: 'a', entities: [] }), q).parts.entity).toBe(0)
  })

  it('相關度：空的掃描文字與線索 → 0；單一個中文字、單一個英文字母、只有標點 → 沒有關鍵詞 → 0；整段相同 → 1', () => {
    expect(one(item({ id: 'a', text: '周以寧借錢' })).parts.relevance).toBe(0)
    for (const text of ['錢', 'a', '，。！？……', '   ']) {
      expect(one(item({ id: 'a', text: '周以寧借錢' }), query({ text })).parts.relevance, text).toBe(0)
      expect(one(item({ id: 'a', text }), query({ text: '周以寧借錢' })).parts.relevance, text).toBe(0)
    }
    expect(one(item({ id: 'a', text: '周以寧借錢' }), query({ text: '周以寧借錢' })).parts.relevance).toBeCloseTo(1, 12)
    // 線索全部在這一段找得到 → relFocus 1
    expect(one(item({ id: 'a', text: '上次向阿Ken借了兩百元' }), query({ focus: ['借了兩百'] })).parts.relevance).toBeCloseTo(1, 12)
    // 線索只有空白
    expect(one(item({ id: 'a', text: '上次借錢' }), query({ focus: ['  ', ''] })).parts.relevance).toBe(0)
  })

  it('minRelevance：0、0.5、1 是相關度的下限；關鍵詞更高時取關鍵詞', () => {
    for (const m of [0, 0.5, 1]) expect(one(item({ id: 'a', minRelevance: m })).parts.relevance).toBe(m)
    expect(one(item({ id: 'a', text: '周以寧借錢', minRelevance: 0.5 }), query({ text: '周以寧借錢' })).parts.relevance).toBeCloseTo(1, 12)
  })

  it('沒有候選 → 空；一個候選 → 一個；權重全部 0 → 分數 0，只依時間與 id 排', () => {
    expect(rankMemory([], query())).toEqual([])
    expect(rankMemory([item({ id: 'a' })], query())).toHaveLength(1)
    const zero = { relevance: 0, importance: 0, recency: 0, entity: 0 }
    const r = rankMemory([item({ id: 'b', time: 1 }), item({ id: 'a', time: 1 }), item({ id: 'c', time: 5 }), item({ id: 'd' })], query(), { weights: zero })
    expect(r.map((x) => x.score)).toEqual([0, 0, 0, 0])
    expect(r.map((x) => x.item.id)).toEqual(['c', 'a', 'b', 'd'])
  })

  it('預設權重加起來是 1：各項都在 [0, 1] 時分數也在 [0, 1]；四項全滿 → 1', () => {
    const w = RECALL_WEIGHTS
    expect(w.relevance + w.importance + w.recency + w.entity).toBeCloseTo(1, 12)
    const full = one(item({ id: 'a', text: '周以寧借錢', importance: 5, time: T0, entities: ['p'] }), query({ text: '周以寧借錢', present: ['p'] }))
    expect(full.score).toBeCloseTo(1, 12)
  })

  it('M2-BND-10：模組給的重要度或時間不是有限的數字（NaN）時，分數仍是有限的數字（夾值），排序與輸入順序無關', () => {
    const items = [item({ id: 'a', importance: NaN, time: T0 }), item({ id: 'b', importance: 3, time: NaN }), item({ id: 'c', importance: 5, time: T0 })]
    const r1 = rankMemory(items, query())
    for (const x of r1) expect(Number.isFinite(x.score), x.item.id).toBe(true)
    const r2 = rankMemory([...items].reverse(), query())
    expect(r2.map((x) => x.item.id)).toEqual(r1.map((x) => x.item.id))
  })
})

// ---------------------------------------------------------------------------------------------
// 回想線索（意圖解析 I6）
// ---------------------------------------------------------------------------------------------

describe('邊界 M2：回想線索 parseRecall（01 章 §4、ADR 0022：不限個數，長度只有安全網）', () => {
  it('不是陣列（字串、物件、數字、null、undefined）→ 空陣列', () => {
    for (const v of ['阿Ken', { a: 1 }, 3, null, undefined, true]) expect(parseRecall(v)).toEqual([])
  })

  it('安全網：RECALL_TEXT_MAX 字照收，多 1 字截掉；以字元計（表情符號不切壞）', () => {
    expect(RECALL_TEXT_MAX).toBe(100)
    const at = '借'.repeat(RECALL_TEXT_MAX)
    expect(parseRecall([at])).toEqual([at])
    expect(parseRecall([at + '錢'])).toEqual([at])
    const emoji = '😀'.repeat(RECALL_TEXT_MAX + 1)
    const [e] = parseRecall([emoji])
    expect(len(e!)).toBe(RECALL_TEXT_MAX)
    expect(e).toBe('😀'.repeat(RECALL_TEXT_MAX))
  })

  it('非字串、空字串、只有空白、重複的丟掉；去頭尾空白；截掉之後相同的只留一個', () => {
    const long = '漁'.repeat(RECALL_TEXT_MAX)
    expect(parseRecall([null, 1, {}, [], '', '   ', ' 借錢 ', '借錢', long + 'A', long + 'B', '\n漁村\t'])).toEqual(['借錢', long, '漁村'])
  })

  it('不限個數：1000 個線索全收', () => {
    const many = Array.from({ length: 1000 }, (_, i) => `線索${i}`)
    expect(parseRecall(many)).toHaveLength(1000)
  })
})

// ---------------------------------------------------------------------------------------------
// 章節摘要的解析（02 章 §2.3）
// ---------------------------------------------------------------------------------------------

describe('邊界 M2：章節摘要 parseChapter（安全網 3000 字、每條重要事實 200 字、不限條數）', () => {
  it('常數', () => {
    expect([CHAPTER_TURNS, CHAPTER_MIN_TURNS, CHAPTER_SPAN, CHAPTER_MAX_RECORDS, PINNED_CHAPTERS]).toEqual([15, 3, 7 * MINUTES_PER_DAY, 45, 3])
    expect([CHAPTER_TEXT_MAX, KEY_FACT_TEXT_MAX]).toEqual([3000, 200])
  })

  it('摘要 3000 字照收、3001 字截到 3000；重要事實 200 照收、201 截到 200（以字元計）', () => {
    const ok = (raw: unknown) => {
      const r = parseChapter(JSON.stringify(raw))
      if (!r.ok) throw new Error(r.reason)
      return r
    }
    expect(len(ok({ text: '摘'.repeat(3000) }).text)).toBe(3000)
    expect(len(ok({ text: '摘'.repeat(3001) }).text)).toBe(3000)
    expect(ok({ text: '😀'.repeat(3001) }).text).toBe('😀'.repeat(3000))
    expect(ok({ text: '摘', keyFacts: ['事'.repeat(200)] }).keyFacts[0]).toBe('事'.repeat(200))
    expect(ok({ text: '摘', keyFacts: ['事'.repeat(201)] }).keyFacts[0]).toBe('事'.repeat(200))
  })

  it('重要事實不限條數：500 條全收；截掉之後相同的只留一條；數字轉成文字；null、物件、陣列算格式不對', () => {
    const many = Array.from({ length: 500 }, (_, i) => `事實${i}`)
    const r = parseChapter(JSON.stringify({ text: '摘要', keyFacts: many }))
    expect(r.ok && r.keyFacts.length).toBe(500)
    const twin = parseChapter(JSON.stringify({ text: '摘要', keyFacts: ['事'.repeat(200) + 'A', '事'.repeat(200) + 'B', 42, null, {}, [], '  '] }))
    if (!twin.ok) throw new Error('應該成功')
    expect(twin.keyFacts).toEqual(['事'.repeat(200), '42'])
    expect(twin.warnings.join('')).toContain('3 筆格式不對')
  })

  it('失敗：空字串、壞掉的 JSON、拒絕的文字、只有空白的摘要、沒有 text、text 不是字串', () => {
    for (const raw of ['', '   ', '{"text": "摘要"', '抱歉，我不能協助這個請求。', 'null', '42', '"摘要"', '{"text": "   "}', '{"keyFacts": ["a"]}', '{"text": 123}', '{"text": ["摘要"]}', '{"text": null}']) {
      const r = parseChapter(raw)
      expect(r.ok, raw).toBe(false)
    }
  })

  it('寬鬆：code fence 包住、結尾多一個逗號照收；keyFacts 是字串、數字時摘要照收並警告', () => {
    const fenced = parseChapter('好的：\n```json\n{"text": "摘要", "keyFacts": ["a",],}\n```')
    expect(fenced.ok && fenced.keyFacts).toEqual(['a'])
    const str = parseChapter('{"text": "摘要", "keyFacts": "a、b"}')
    expect(str.ok && str.warnings.length).toBe(1)
    const none = parseChapter('{"text": "摘要", "keyFacts": null}')
    expect(none.ok && none.warnings.length).toBe(0)
  })
})

// ---------------------------------------------------------------------------------------------
// 人物筆記整理的解析（02 章 §2.4）
// ---------------------------------------------------------------------------------------------

describe('邊界 M2：人物筆記整理 parseMerge 與重要度 factImportance', () => {
  it('重要度：0→1、1、2.4→2、2.5→3、5、6→5、−1→1、"4"→4、" 5 "→5；看不懂（"高"、""、null、true、陣列、物件、Infinity）→ fallback', () => {
    const cases: [unknown, number][] = [
      [0, 1],
      [1, 1],
      [2.4, 2],
      [2.5, 3],
      [5, 5],
      [6, 5],
      [-1, 1],
      ['4', 4],
      [' 5 ', 5],
      ['高', 4],
      ['', 4],
      [null, 4],
      [true, 4],
      [[3], 4],
      [{}, 4],
      [Infinity, 4],
      [NaN, 4],
    ]
    for (const [v, want] of cases) expect(factImportance(v, 4), JSON.stringify(v)).toBe(want)
    expect(factImportance(undefined)).toBe(3)
  })

  it('每條 200 字照收、201 字截到 200；不限條數（100 條全收）；同樣的文字只記一次', () => {
    const r = parseMerge(JSON.stringify({ facts: [{ text: '甲'.repeat(200) }, { text: '乙'.repeat(201) }, { text: '甲'.repeat(200) }] }), 3)
    if (!r.ok) throw new Error(r.reason)
    expect(r.facts.map((f) => len(f.text))).toEqual([200, 200])
    const many = parseMerge(JSON.stringify({ facts: Array.from({ length: 100 }, (_, i) => ({ text: `第${i}條`, importance: 2 })) }), 3)
    expect(many.ok && many.facts.length).toBe(100)
  })

  it('一條是字串或數字也收；null、空白、陣列、物件沒有 text 算格式不對（bad）；全部不對 → 失敗', () => {
    const r = parseMerge(JSON.stringify({ facts: ['住在合租房', 7, null, '  ', [], {}, { text: '' }, { text: '欠房租', importance: 9 }] }), 2)
    if (!r.ok) throw new Error(r.reason)
    expect(r.facts).toEqual([
      { text: '住在合租房', importance: 2, from: [] },
      { text: '7', importance: 2, from: [] },
      { text: '欠房租', importance: 5, from: [] },
    ])
    expect(r.bad).toBe(5)
    // from（整理自哪幾條，P-5）：文字或數字、去重、去掉空的；不是清單時當作沒有寫
    const f = parseMerge(JSON.stringify({ facts: [{ text: '甲', from: ['f1', ' f2 ', 'f1', '', null, 3] }, { text: '乙', from: 'f1' }] }), 2)
    expect(f.ok && f.facts.map((x) => x.from)).toEqual([['f1', 'f2', '3'], []])
    expect(parseMerge(JSON.stringify({ facts: [null, '', {}] }), 3).ok).toBe(false)
  })

  it('失敗：facts 是空清單、不是清單、沒有 facts、壞掉的 JSON、拒絕的文字、空字串', () => {
    for (const raw of ['{"facts": []}', '{"facts": "a"}', '{"facts": {"text": "a"}}', '{}', '{"facts": [', '抱歉，我不能協助。', '', '[]']) {
      expect(parseMerge(raw, 3).ok, raw).toBe(false)
    }
  })
})

// ---------------------------------------------------------------------------------------------
// 何時壓縮、何時整理
// ---------------------------------------------------------------------------------------------

const rec = (turn: number, time: number) => ({ id: `rec${turn}`, turn, time, location: 'x', characters: [], facts: [], narrativeLine: '', text: '' })
const recs = (n: number, step = 10, from = 1) => Array.from({ length: n }, (_, i) => rec(from + i, T0 + i * step))
/** turn：目前輪次，省略時是最後一筆紀要的輪次（整理記憶在這一輪的紀要寫完之後跑） */
const memState = (records: any[], chs: any[] = [], turn = records.at(-1)?.turn ?? 0) => any({ records, turn, modules: { [MEMORY_ID]: { chapters: chs } } })
/** 再加一筆「最新一輪」的紀要（不壓縮，審查 M-2） */
const plusLatest = (records: any[]) => [...records, rec(records.at(-1)!.turn + 1, records.at(-1)!.time + 1)]

describe('邊界 M2：chapterDue（02 章 §2.3：15 段，或跨一週且至少 3 段；一章最多 45 筆；最新一輪不壓縮）', () => {
  it('0 筆 → 沒到期；15 筆（第 15 輪是最新一輪）→ 沒到期；16 筆 → 第 1–15 輪；輪次已經往前走（最後一筆不是這一輪的）→ 15 筆就到期', () => {
    expect(chapterDue(memState([]))).toBeNull()
    expect(chapterDue(memState(recs(CHAPTER_TURNS)))).toBeNull()
    const d = chapterDue(memState(recs(CHAPTER_TURNS + 1)))!
    expect([d.id, d.fromTurn, d.toTurn, d.records.length]).toEqual(['ch1', 1, 15, 15])
    expect(chapterDue(memState(recs(CHAPTER_TURNS), [], CHAPTER_TURNS + 1))?.toTurn).toBe(15)
  })

  it('跨一週：3 筆剛好 7 天 → 到期；差 1 分鐘 → 沒到期；2 筆跨了 100 天 → 沒到期（至少 3 筆）；最新一輪不算進 3 筆', () => {
    const three = (span: number) => [rec(1, T0), rec(2, T0 + 1), rec(3, T0 + span)]
    expect(chapterDue(memState(plusLatest(three(CHAPTER_SPAN))))?.toTurn).toBe(3)
    expect(chapterDue(memState(three(CHAPTER_SPAN)))).toBeNull()
    expect(chapterDue(memState(plusLatest(three(CHAPTER_SPAN - 1))))).toBeNull()
    expect(chapterDue(memState(plusLatest([rec(1, T0), rec(2, T0 + 100 * MINUTES_PER_DAY)])))).toBeNull()
  })

  it('有上一章時從上一章的結束時間算：剛好 7 天 → 到期（就算這幾筆之間不到 7 天）；差 1 分鐘 → 沒到期', () => {
    const prev = { id: 'ch1', fromTurn: 1, toTurn: 15, fromTime: T0 - 20, toTime: T0, text: '摘要', keyFacts: [], characters: [] }
    const after = (end: number) => [rec(16, T0 + end - 2), rec(17, T0 + end - 1), rec(18, T0 + end)]
    const d = chapterDue(memState(plusLatest([...recs(15, 0, 1), ...after(CHAPTER_SPAN)]), [prev]))!
    expect([d.id, d.fromTurn, d.toTurn, d.previous?.id]).toEqual(['ch2', 16, 18, 'ch1'])
    expect(chapterDue(memState(plusLatest([...recs(15, 0, 1), ...after(CHAPTER_SPAN - 1)]), [prev]))).toBeNull()
  })

  it('累積 45 筆 → 一章 45 筆；46 筆 → 先壓縮較早的 45 筆；輪次有缺號照樣照筆數算', () => {
    expect(chapterDue(memState(recs(CHAPTER_MAX_RECORDS + 1)))!.records).toHaveLength(45)
    const d = chapterDue(memState(recs(CHAPTER_MAX_RECORDS + 2)))!
    expect([d.fromTurn, d.toTurn, d.records.length]).toEqual([1, 45, 45])
    const gaps = Array.from({ length: 15 }, (_, i) => rec(1 + i * 3, T0 + i))
    expect(chapterDue(memState(plusLatest(gaps)))?.toTurn).toBe(43)
  })

  it('狀態裡沒有 core.memory（舊存檔）→ 當作沒有章節', () => {
    expect(chapterDue(any({ records: recs(16), turn: 16, modules: {} }))?.id).toBe('ch1')
  })
})

const npcWith = (id: string, n: number, more: (i: number) => Partial<Fact> = () => ({})) => ({
  id,
  facts: Array.from({ length: n }, (_, i): Fact => ({ id: `${id}_f${i}`, text: `${id}的第${i}條`, turn: i, importance: 3, ...more(i) })),
})

describe('邊界 M2：mergeDue（有效事實超過 12 條才整理、一輪最多 2 人）與 profileFacts（8 條）', () => {
  it('常數', () => {
    expect([MERGE_AT, MERGE_PER_TURN, PROFILE_FACTS, NPC_FACT_TEXT_MAX]).toEqual([12, 2, 8, 200])
  })

  it('12 條 → 不整理；13 條 → 整理；13 條其中 1 條被取代 → 不整理；13 條全是整理產生的 → 不整理；混一條新的 → 整理', () => {
    const due = (n: any) => mergeDue(any({ npcs: { [n.id]: n } })).map((x) => x.npcId)
    expect(due(npcWith('a', 12))).toEqual([])
    expect(due(npcWith('a', 13))).toEqual(['a'])
    expect(due(npcWith('a', 13, (i) => (i === 0 ? { supersededBy: 'a_f1' } : {})))).toEqual([])
    expect(due(npcWith('a', 13, () => ({ mergedFrom: ['x'] })))).toEqual([])
    expect(due(npcWith('a', 13, (i) => (i === 12 ? {} : { mergedFrom: ['x'] })))).toEqual(['a'])
  })

  it('3 個人都超過：取有效事實最多的 2 個，一樣多時依 id；沒有人 → 空', () => {
    const npcs = { c: npcWith('c', 13), b: npcWith('b', 13), a: npcWith('a', 14) }
    expect(mergeDue(any({ npcs })).map((x) => x.npcId)).toEqual(['a', 'b'])
    expect(mergeDue(any({ npcs: {} }))).toEqual([])
  })

  it('人物檔案：0、7、8、9 條 → 0、7、8、8；第 9 條刷掉重要度最低的；同重要度留新的輪次；同輪次留先產生的；依產生順序排', () => {
    expect(profileFacts(any(npcWith('a', 0)))).toEqual([])
    expect(profileFacts(any(npcWith('a', 7)))).toHaveLength(7)
    expect(profileFacts(any(npcWith('a', 8)))).toHaveLength(8)
    // 9 條，第 4 條重要度 1 → 被刷掉
    const low = profileFacts(any(npcWith('a', 9, (i) => (i === 4 ? { importance: 1 } : {}))))
    expect(low.map((f) => f.id)).toEqual([0, 1, 2, 3, 5, 6, 7, 8].map((i) => `a_f${i}`))
    // 同重要度：輪次最舊的（turn 0）被刷掉
    expect(profileFacts(any(npcWith('a', 9))).map((f) => f.id)[0]).toBe('a_f1')
    // 同重要度、同輪次：最後產生的被刷掉
    const same = profileFacts(any(npcWith('a', 9, () => ({ turn: 5 }))))
    expect(same.map((f) => f.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map((i) => `a_f${i}`))
    // 被取代的不算
    const sup = profileFacts(any(npcWith('a', 9, (i) => (i < 2 ? { supersededBy: 'x', importance: 5 } : {}))))
    expect(sup.map((f) => f.id)).toEqual([2, 3, 4, 5, 6, 7, 8].map((i) => `a_f${i}`))
  })
})

// ---------------------------------------------------------------------------------------------
// 知識片段（02 章 §2.5、附錄 B）
// ---------------------------------------------------------------------------------------------

const lore = (o: Partial<LoreEntry> & { id: string }): LoreEntry => any({ name: o.id, category: 'knowledge', keys: [], content: '', constant: false, enabled: true, order: 100, ...o })
const bodyOf = (t: string) => t.split('\n').slice(1).join('\n')

describe('邊界 M2：chunkLore（CHUNK_MAX 800、CHUNK_MIN 200）', () => {
  it('一節正文剛好 800 字（兩行）→ 一段；801 字 → 兩段，每段 ≤ 800', () => {
    // 兩行：399 字＋換行＋其餘
    const body = (n: number) => `${'字'.repeat(399)}\n${'詞'.repeat(n - 400)}`
    expect(len(body(CHUNK_MAX))).toBe(CHUNK_MAX)
    expect(chunkLore(lore({ id: 'e', content: body(CHUNK_MAX) }))).toHaveLength(1)
    expect(len(body(CHUNK_MAX + 1))).toBe(CHUNK_MAX + 1)
    const cs = chunkLore(lore({ id: 'e', content: body(CHUNK_MAX + 1) }))
    expect(cs).toHaveLength(2)
    for (const c of cs) expect(len(bodyOf(c.text))).toBeLessThanOrEqual(CHUNK_MAX)
  })

  it('單一行 800 字 → 一段；801 字 → 硬切兩段，接起來等於原文；表情符號不切壞', () => {
    expect(chunkLore(lore({ id: 'e', content: '字'.repeat(CHUNK_MAX) }))).toHaveLength(1)
    const line = '😀'.repeat(CHUNK_MAX + 1)
    const cs = chunkLore(lore({ id: 'e', content: line }))
    expect(cs).toHaveLength(2)
    expect(cs.map((c) => bodyOf(c.text)).join('')).toBe(line)
  })

  it('小節 199 字 → 和下一節合併；200 字 → 自成一段', () => {
    const doc = (n: number) => ['# 甲', '字'.repeat(n), '# 乙', '詞'.repeat(300)].join('\n')
    expect(chunkLore(lore({ id: 'e', content: doc(CHUNK_MIN - 1) }))).toHaveLength(1)
    expect(chunkLore(lore({ id: 'e', content: doc(CHUNK_MIN) }))).toHaveLength(2)
  })

  it('空的、只有空白與空行的條目 → 沒有片段', () => {
    for (const content of ['', '   ', '\n\n\t\n']) expect(chunkLore(lore({ id: 'e', content }))).toEqual([])
  })
})

describe('邊界 M2：一個被觸發的條目最多送 KNOWLEDGE_PER_ENTRY 段（第 0 段一定在）', () => {
  const sec = (title: string, word: string) => [`# ${title}`, ...Array.from({ length: 6 }, (_, i) => `${word}第${i}行：${word}${word}${word}的說明，內容足夠長，${'描述'.repeat(10)}`)].join('\n')
  const content = [sec('概述', '城北'), sec('一', '紅茶'), sec('二', '綠茶'), sec('三', '烏龍'), sec('四', '普洱')].join('\n')
  function withLore(entries: LoreEntry[]) {
    return testSession(any({ intent: '{"commands":[]}', narration: '正文', extraction: '{}' }), [], { world: (w) => ({ ...w, lore: [...w.lore, ...entries] }) }).session
  }
  const kn = (s: Session, text: string, focus: string[] = []) =>
    recallMemory(s, 'narration', { text, focus })
      .ranked.map((r) => r.item.id)
      .filter((id) => id.startsWith('kn:tea#'))
      .sort()

  it('常數', () => expect(KNOWLEDGE_PER_ENTRY).toBe(3))

  it('5 段都相關 → 3 段（第 0 段＋最相關的 2 段）；只有 1 段相關 → 第 0 段＋那 1 段；都不相關 → 只有第 0 段（條目名稱和觸發詞不同時）', () => {
    const s = withLore([lore({ id: 'tea', name: '茶樓', keys: ['茶館'], content })])
    expect(chunkLore(lore({ id: 'tea', content })).length).toBe(5)
    expect(kn(s, '茶館 紅茶 綠茶 烏龍 普洱 城北')).toHaveLength(3)
    expect(kn(s, '茶館 紅茶 綠茶 烏龍 普洱')[0]).toBe('kn:tea#0')
    expect(kn(s, '去茶館點烏龍')).toEqual(['kn:tea#0', 'kn:tea#3'])
    expect(kn(s, '去茶館')).toEqual(['kn:tea#0'])
    // 回想線索也算
    expect(kn(s, '去茶館', ['上次的普洱'])).toEqual(['kn:tea#0', 'kn:tea#4'])
    // 沒有被觸發 → 沒有
    expect(kn(s, '紅茶 綠茶')).toEqual([])
  })

  it('M2-BND-14：條目名稱含觸發詞（魔都迷途的世界書每一條都是）時，和這一輪無關的片段不因為名稱而被當成相關（比對不含〈條目名稱〉）', () => {
    const s = withLore([lore({ id: 'tea', name: '茶館', keys: ['茶館'], content })])
    expect(kn(s, '去茶館點烏龍')).toEqual(['kn:tea#0', 'kn:tea#3'])
    expect(kn(s, '去茶館')).toEqual(['kn:tea#0'])
  })
})

// ---------------------------------------------------------------------------------------------
// 一局裡：對抗性的 AI 回應
// ---------------------------------------------------------------------------------------------

describe('邊界 M2：意圖解析的回想線索（對抗性）', () => {
  it('recall 是字串、物件、混了垃圾 → 只收字串；這一輪照樣完成，判定摘要與事件只帶整理後的', async () => {
    for (const [recall, want] of [
      ['阿Ken', []],
      [{ a: '借錢' }, []],
      [[null, 1, '', '  ', ' 借錢 ', '借錢', { x: 1 }], ['借錢']],
    ] as [unknown, string[]][]) {
      const { session: s } = story({ intent: JSON.stringify({ commands: [], recall }) })
      const [r] = await play(s, 1)
      expect(r!.brief.recall ?? [], JSON.stringify(recall)).toEqual(want)
      const ev = s.state.events.find((e) => e.type === 'intent_parsed')!
      expect(ev.payload.recall ?? []).toEqual(want)
    }
  })

  it('意圖解析壞掉的 JSON、空白、只說了一段話：回想線索是空的，正文照常檢索、這一輪照樣完成', async () => {
    for (const intent of ['{"commands": [', '', '   ', '抱歉，我無法處理。']) {
      const { session: s } = story({ intent })
      const [r] = await play(s, 1)
      expect(r!.brief.recall ?? [], intent).toEqual([])
      expect(r!.prompts.narration.recall).toBeDefined()
    }
    // 服務回傳的拒答是錯誤：這一輪不成立（使用者 2026-12-23）
    const { session: s, fake } = story()
    overrideWith(s, fake, { intent: { refusal: '' } })
    await expect(play(s, 1)).rejects.toThrow('stop_reason: refusal')
    expect(s.state.turn).toBe(0)
  })

  it('不限個數：1000 個線索全部進判定摘要與檢索紀錄；超長的每個截到 100 字', async () => {
    const recall = [...Array.from({ length: 999 }, (_, i) => `線索${i}`), '借'.repeat(500)]
    const { session: s } = story({ intent: JSON.stringify({ commands: [], recall }) })
    const [r] = await play(s, 1)
    expect(r!.brief.recall).toHaveLength(1000)
    expect(len(r!.brief.recall!.at(-1)!)).toBe(RECALL_TEXT_MAX)
    expect(r!.prompts.narration.recall!.query.focus.length).toBeGreaterThanOrEqual(1000)
  })

  it('線索裡寫了不存在的人名、主角的名字：不會變成「被提到」的人物，也不會建檔', async () => {
    const { session: s } = story({ intent: JSON.stringify({ commands: [], recall: ['王小明借的錢', '林夏的房租', 'npc_zzz'] }) })
    const before = Object.keys(s.state.npcs).sort()
    const [r] = await play(s, 1)
    expect(r!.prompts.narration.recall!.query.mentioned).toEqual([])
    expect(Object.keys(s.state.npcs).sort()).toEqual(before)
  })
})

describe('邊界 M2：萃取的人物筆記（對抗性；02 章 §2.4、§4）', () => {
  const note = (text: string, more: Record<string, unknown> = {}) => ({ id: ZHOU_ID, name: '周以寧', note: text, ...more })

  it('重要度：0、6、2.5、"4"、"高"、true、null、1e400（JSON 溢位成 Infinity）→ 1、5、3、4、3、3、3、3；看不懂的有警告', async () => {
    const raws = ['0', '6', '2.5', '"4"', '"高"', 'true', 'null', '1e400']
    const notes = raws.map((v, i) => `{"id":"${ZHOU_ID}","note":"第${i}條","importance":${v}}`).join(',')
    const { session: s } = story({ plan: { 1: () => `{"narrativeLine":"一","characters":[{"id":"${ZHOU_ID}","name":"周以寧","role":"present"}],"npcNotes":[${notes}]}` } })
    const [r] = await play(s, 1)
    const imp = (i: number) => factsOf(s).find((f) => f.text === `第${i}條`)!.importance
    expect(raws.map((_, i) => imp(i))).toEqual([1, 5, 3, 4, 3, 3, 3, 3])
    expect(r!.warnings.filter((w) => w.includes('人物筆記重要度')).length).toBe(3)
  })

  it('筆記 200 字照記、201 字截到 200；同一輪同樣的話寫兩次只記一次；空的筆記不記', async () => {
    const { session: s } = story({ plan: { 1: () => ({ npcNotes: [note('筆'.repeat(200)), note('記'.repeat(201)), note('重複'), note('重複'), note(''), note('   ')] }) } })
    const [r] = await play(s, 1)
    expect(factsOf(s).map((f) => len(f.text))).toEqual([200, 200, 2])
    // 本輪變化沒有空的一行（「周以寧：」）
    for (const c of r!.changes) expect(c.text).not.toMatch(/：$/)
  })

  it('replaces：不存在的 id、別人的事實、數字、已經被取代的 → 新筆記照記、不取代、警告', async () => {
    let first = ''
    const { session: s } = story({
      plan: {
        1: () => ({ characters: [ZHOU, { id: KEN_ID, name: '阿Ken', role: 'mentioned' }], npcNotes: [note('舊的'), { id: KEN_ID, name: '阿Ken', note: 'Ken的事' }] }),
        2: (s) => {
          first = factsOf(s).find((f) => f.text === '舊的')!.id
          return { npcNotes: [note('新的一', { replaces: first })] }
        },
        3: (s) => ({
          npcNotes: [
            note('新的二', { replaces: 'f99999' }),
            note('新的三', { replaces: factsOf(s, KEN_ID)[0]!.id }),
            note('新的四', { replaces: 12 }),
            note('新的五', { replaces: first }),
          ],
        }),
      },
    })
    await play(s, 2)
    expect(factsOf(s).find((f) => f.id === first)!.supersededBy).toBeDefined()
    const [r3] = await play(s, 1)
    for (const t of ['新的二', '新的三', '新的四', '新的五']) expect(active(s).some((f) => f.text === t), t).toBe(true)
    expect(active(s, KEN_ID)).toHaveLength(1)
    expect(r3!.warnings.filter((w) => w.includes('沒有取代')).length).toBe(4)
  })

  it('筆記的對象：主角（pc）、名單上沒有的 id 不建檔、不寫到別人身上', async () => {
    const { session: s } = story({ plan: { 1: () => ({ npcNotes: [{ id: 'pc', note: '主角的事' }, { id: 'npc_nobody', note: '沒有這個人' }, { name: '王小明', note: '沒有這個人二' }] }) } })
    const before = Object.keys(s.state.npcs).sort()
    await play(s, 1)
    expect(Object.keys(s.state.npcs).sort()).toEqual(before)
    for (const n of Object.values(s.state.npcs)) for (const f of any(n).facts ?? []) expect(f.text).not.toContain('沒有這個人')
  })

  it('M2-BND-11（裁決 6）：筆記寫給世界包還沒登場的角色（角色一段沒有列出）：替他建檔並記下；不存在的 id 照舊警告「不在名單上」', async () => {
    const { session: s } = story({ plan: { 1: () => ({ npcNotes: [{ id: KEN_ID, name: '阿Ken', note: '阿Ken借給主角兩百元' }, { id: 'npc_nobody', note: '沒有這個人' }] }) } })
    expect(s.state.npcs[KEN_ID]).toBeUndefined()
    const [r] = await play(s, 1)
    expect(s.state.npcs[KEN_ID]).toBeDefined()
    expect(active(s, KEN_ID).map((f) => f.text)).toEqual(['阿Ken借給主角兩百元'])
    expect(r!.warnings.some((w) => w.includes('阿Ken'))).toBe(false)
    expect(r!.warnings.some((w) => w.includes('npc_nobody') && w.includes('不在名單上'))).toBe(true)
    eachBranchReplays(s)
  })

  it('未滿 18 歲、年齡缺少、看不懂的新人物：照 18 歲建檔；同一份萃取用名字寫的筆記記在新人物身上', async () => {
    for (const age of [17, 0, -5, '十五', null, undefined, 17.9]) {
      const { session: s } = story({
        plan: {
          1: () => ({
            characters: [ZHOU, { new: true, name: '小葵', ...(age !== undefined ? { age } : {}), description: '隔壁的鄰居', role: 'present' }],
            npcNotes: [{ name: '小葵', note: '小葵住在隔壁', importance: 4 }],
          }),
        },
      })
      await play(s, 1)
      const kui = Object.values(s.state.npcs).find((n) => n.name === '小葵')!
      expect(kui.age, String(age)).toBe(18)
      expect(active(s, kui.id).map((f) => [f.text, f.importance])).toEqual([['小葵住在隔壁', 4]])
    }
  })

  it('M2-BND-12：同一輪「B 取代 A」又寫了和 A 同樣的話（C）；撤銷 B 之後 A 不恢復成第二條同樣文字的有效事實（改由 C 取代；INV-38）', async () => {
    let a = ''
    const { session: s } = story({
      plan: {
        1: () => ({ npcNotes: [note('欠房租')] }),
        2: (s) => {
          a = factsOf(s).find((f) => f.text === '欠房租')!.id
          return { npcNotes: [note('房租還清了', { replaces: a }), note('欠房租')] }
        },
      },
    })
    await play(s, 2)
    const b = s.state.events.find((e) => e.type === 'npc_noted' && e.payload.note === '房租還清了')!
    expect(undoChange(s, b.id).ok).toBe(true)
    const texts = active(s).map((f) => f.text)
    expect(texts.filter((t) => t === '欠房租')).toHaveLength(1)
  })
})

describe('邊界 M2：萃取自行快轉時間 × 章節（02 章 §2.3「跨越一週」）', () => {
  it('每輪快轉 7 天：第 3 輪（最新一輪不壓縮，只有 2 筆）還不壓縮，第 4 輪壓縮第 1–3 輪；章節的時間範圍跟紀要一致、只前進', async () => {
    const reply = (req: ChatRequest) => (isChapter(req) ? '{"text":"一週又一週","keyFacts":[]}' : '{}')
    const week = { scene: { minutes: 7 * MINUTES_PER_DAY } }
    const { session: s } = story({ plan: { 1: () => week, 2: () => week, 3: () => week }, summarization: reply })
    const [r1, r2, r3, r4] = await play(s, 4)
    expect(r1!.memoryPrompts).toBeUndefined()
    expect(r2!.memoryPrompts).toBeUndefined()
    expect(r3!.memoryPrompts).toBeUndefined()
    expect(r4!.memoryPrompts?.length).toBe(1)
    const ch = chapters(s)
    expect(ch.map((c) => [c.fromTurn, c.toTurn])).toEqual([[1, 3]])
    expect(ch[0].fromTime).toBeLessThan(ch[0].toTime)
    expect(ch[0].toTime).toBe(s.state.records[2]!.time)
  })

  it('萃取把時間往回寫：不倒退（章節的時間只前進）', async () => {
    const { session: s } = story({ plan: { 2: () => ({ scene: { time: '06:00', day: 1 } }) } })
    await play(s, 3)
    const times = s.state.records.map((r) => r.time)
    for (let i = 1; i < times.length; i++) expect(times[i]!).toBeGreaterThanOrEqual(times[i - 1]!)
  })
})

describe('邊界 M2：章節摘要的 AI 回應（對抗性；失敗不影響這一輪、依退避再試，INV-36、ADR 0026）', () => {
  const week = { scene: { minutes: 7 * MINUTES_PER_DAY } }
  const plan = { 1: () => week, 2: () => week, 3: () => week }
  const bad: [string, string | { refusal?: string; throw?: string }][] = [
    ['壞掉的 JSON', '{"text": "摘要", "keyFacts": ['],
    ['空字串', ''],
    ['只有空白的摘要', '{"text": "   "}'],
    ['少了 text', '{"keyFacts": ["a"]}'],
    ['text 型別錯', '{"text": 42}'],
    ['純文字', '這一章主角過得很好。'],
    ['拒絕', { refusal: 'I cannot help with that.' }],
    ['拒絕（空白）', { refusal: '' }],
    ['丟例外', { throw: 'overloaded' }],
  ]
  for (const [label, reply] of bad) {
    it(`${label}：這一輪完成、警告「章節摘要失敗：…（2 輪後再試）」、沒有章節；下一輪不送，再下一輪成功時涵蓋失敗那一輪`, async () => {
      let n = 0
      const good = '{"text":"補上的摘要","keyFacts":["k"]}'
      const sum = (req: ChatRequest) => (isChapter(req) ? (n++ === 0 && typeof reply === 'string' ? reply : good) : '{}')
      const { session: s, fake } = story({ plan, summarization: sum })
      if (typeof reply !== 'string') {
        let once = true
        const real: Provider = fake
        const provider: Provider = {
          id: 'anthropic',
          async chat(req): Promise<ChatResult> {
            if ((req.task as string) === 'summarization' && once) {
              once = false
              n++
              if (reply.throw !== undefined) throw new Error(reply.throw)
              return { text: reply.refusal ?? '', stopReason: 'refusal', model: req.model, usage: {} }
            }
            return real.chat(req)
          },
        } as Provider
        ;(s as any).ai = new AiRouter(defaultAiConfig(), [provider])
      }
      // 第一次送出（章節到期）的那一輪失敗
      let r!: TurnResult
      while (n === 0 && s.state.turn < 6) r = (await play(s, 1))[0]!
      const t = r.turn
      expect(n).toBe(1)
      expect(r.body).toContain(`第 ${t} 輪`)
      expect(r.warnings.some((w) => w.startsWith('章節摘要失敗：') && w.endsWith('（2 輪後再試）'))).toBe(true)
      expect(chapters(s)).toEqual([])
      expect(s.state.records).toHaveLength(t)
      // 退避中：下一輪不送、沒有警告
      const [r1] = await play(s, 1)
      expect(r1!.warnings.some((w) => w.startsWith('章節摘要失敗'))).toBe(false)
      expect(r1!.memoryPrompts).toBeUndefined()
      expect(n).toBe(1)
      const [r2] = await play(s, 1)
      expect(r2!.warnings.some((w) => w.startsWith('章節摘要失敗'))).toBe(false)
      const [c] = chapters(s)
      expect([c.fromTurn, c.text]).toEqual([1, '補上的摘要'])
      expect(c.toTurn).toBeGreaterThanOrEqual(t + 1)
      eachBranchReplays(s)
    })
  }

  it('重要事實 1000 條、每條 250 字：全收、每條截到 200；摘要 5000 字截到 3000；記憶段照樣能載入', async () => {
    const huge = JSON.stringify({ text: '長'.repeat(5000), keyFacts: Array.from({ length: 1000 }, (_, i) => `${i}`.padEnd(250, '事')) })
    const { session: s } = story({ plan, summarization: (req) => (isChapter(req) ? huge : '{}') })
    await play(s, 4)
    const [c] = chapters(s)
    expect(len(c.text)).toBe(CHAPTER_TEXT_MAX)
    expect(c.keyFacts).toHaveLength(1000)
    for (const k of c.keyFacts) expect(len(k)).toBe(KEY_FACT_TEXT_MAX)
    const got = recallMemory(s, 'narration', { text: '' }).ranked.find((x) => x.item.id === 'ch:ch1')
    expect(got?.item.pinned).toBe(true)
  })
})

describe('邊界 M2：人物筆記整理的 AI 回應（對抗性）', () => {
  const thirteen = Array.from({ length: 13 }, (_, i) => ({ id: ZHOU_ID, name: '周以寧', note: `第${i + 1}條筆記`, importance: (i % 5) + 1 }))
  const plan = { 1: () => ({ npcNotes: thirteen }) }

  for (const [label, raw] of [
    ['facts 空清單', '{"facts": []}'],
    ['壞掉的 JSON', '{"facts": [{"text": "a"'],
    ['facts 不是清單', '{"facts": "a、b"}'],
    ['每一條都不對', '{"facts": [null, "", {"importance": 3}]}'],
    ['空字串', ''],
  ] as [string, string][]) {
    it(`${label}：事實不變（13 條有效）、警告「（2 輪後再試）」；退避中不送，2 輪後再送一次`, async () => {
      const { session: s, fake } = story({ plan, summarization: (req) => (isMerge(req) ? raw : '{}') })
      const merges = () => fake.calls.filter((c) => (c.task as string) === 'summarization' && isMerge(c)).length
      // 第 1 輪記下的筆記，第 2 輪才整理（只整理上一輪以前的，ADR 0026）
      const [r1, r2] = await play(s, 2)
      expect(r1!.warnings.some((w) => w.includes('整理周以寧的筆記'))).toBe(false)
      expect(active(s)).toHaveLength(13)
      expect(r2!.warnings.some((w) => w.includes('整理周以寧的筆記失敗') && w.includes('（2 輪後再試）'))).toBe(true)
      expect(s.state.events.some((e) => e.type === 'npc_facts_merged')).toBe(false)
      expect(merges()).toBe(1)
      await play(s, 1)
      expect(merges()).toBe(1)
      const [r4] = await play(s, 1)
      expect(merges()).toBe(2)
      expect(r4!.warnings.some((w) => w.includes('整理周以寧的筆記失敗') && w.includes('（4 輪後再試）'))).toBe(true)
    })
  }

  it('拒絕、丟例外：事實不變、警告', async () => {
    for (const how of [{ refusal: 'I cannot.' }, { throw: 'timeout' }]) {
      const { session: s, fake } = story({ plan })
      overrideWith(s, fake, { summarization: how })
      const [, r2] = await play(s, 2)
      expect(active(s)).toHaveLength(13)
      expect(r2!.warnings.some((w) => w.includes('整理周以寧的筆記失敗'))).toBe(true)
    }
  })

  it('重要度 0、9、"高"、省略：夾在 1–5，看不懂或省略時取被整理的最高重要度（5）', async () => {
    const out = JSON.stringify({ facts: [{ text: '甲', importance: 0 }, { text: '乙', importance: 9 }, { text: '丙', importance: '高' }, { text: '丁' }] })
    const { session: s } = story({ plan, summarization: (req) => (isMerge(req) ? out : '{}') })
    await play(s, 2)
    expect(active(s).map((f) => [f.text, f.importance])).toEqual([
      ['甲', 1],
      ['乙', 5],
      ['丙', 5],
      ['丁', 5],
    ])
  })

  it('整理成 100 條：全收、不再重送；人物檔案只帶 8 條', async () => {
    const out = JSON.stringify({ facts: Array.from({ length: 100 }, (_, i) => ({ text: `整理${i}`, importance: 3 })) })
    const { session: s, fake } = story({ plan, summarization: (req) => (isMerge(req) ? out : '{}') })
    await play(s, 3)
    expect(active(s)).toHaveLength(100)
    expect(fake.calls.filter((c) => (c.task as string) === 'summarization' && isMerge(c))).toHaveLength(1)
    expect(profileFacts(any(s.state.npcs[ZHOU_ID]))).toHaveLength(PROFILE_FACTS)
  })

  it('這一輪的筆記不會被整理掉（只整理上一輪以前的，ADR 0026）：本輪變化照樣能撤銷；下一輪才整理', async () => {
    const out = JSON.stringify({ facts: [{ text: '整理後', importance: 3 }] })
    const { session: s, fake } = story({ plan, summarization: (req) => (isMerge(req) ? out : '{}') })
    await play(s, 1)
    const noted = s.state.events.filter((e) => e.type === 'npc_noted')
    expect(noted).toHaveLength(13)
    expect(fake.calls.filter((c) => (c.task as string) === 'summarization' && isMerge(c))).toHaveLength(0)
    const lines = turnChanges(s).filter((c) => noted.some((e) => e.id === c.eventId))
    expect(lines.length).toBeGreaterThan(0)
    for (const l of lines) expect(l.undoable, l.text).toBe(true)
    expect(undoChange(s, noted[0]!.id).ok).toBe(true)
    expect(active(s)).toHaveLength(12)
    // 撤銷之後剩 12 條，不到 MERGE_AT 以上：下一輪不整理
    await play(s, 1)
    expect(fake.calls.filter((c) => (c.task as string) === 'summarization' && isMerge(c))).toHaveLength(0)
    eachBranchReplays(s)
  })
})

// ---------------------------------------------------------------------------------------------
// 裝填：最近 3 章一律帶入（02 章 §2.3）
// ---------------------------------------------------------------------------------------------

describe('邊界 M2：最近 3 章一律帶入', () => {
  async function fourChapters() {
    const week = { scene: { minutes: 7 * MINUTES_PER_DAY } }
    const plan: Record<number, () => Record<string, unknown>> = {}
    for (let t = 1; t <= 12; t++) plan[t] = () => week
    let k = 0
    const { session: s } = story({ plan, summarization: (req) => (isChapter(req) ? JSON.stringify({ text: `第${++k}章：${'這一週主角在合租房裡過日子。'.repeat(40)}`, keyFacts: [] }) : '{}') })
    // 最新一輪不壓縮（審查 M-2）：第 4 章（第 10–12 輪）在第 13 輪的最後才壓縮
    await play(s, 13)
    expect(chapters(s)).toHaveLength(4)
    return s
  }

  it('預算夠時：最近 3 章（ch2–ch4）都在 pack.memory，排在最前面、新的在前', async () => {
    const s = await fourChapters()
    const [r] = await play(s, 1)
    const ids = r!.prompts.narration.pack.memory.map((u) => u.id)
    expect(ids.slice(0, 3)).toEqual(['ch:ch4', 'ch:ch3', 'ch:ch2'])
  })

  it('M2-BND-13（裁決 5）：最近 3 章不看記憶的門檻、只受硬上限：緊接在最新一段正文之後裝，最近正文多時也不會被擠掉', async () => {
    const s = await fourChapters()
    // 先讓最近正文多幾段（每段都短）：舊的順序（最近正文先裝到 0.6R、記憶只到 0.4R＋最近正文沒用完的）會擠掉第三章。
    // ADR 0034 之後最近正文只帶最後一章以後的輪次：再玩幾輪（不跨週、不到 15 輪，不會產生新的一章）
    const probe = (await play(s, 4)).at(-1)
    const pack = probe!.prompts.narration.pack
    const tok = (u: { text: string; tokens?: number }) => u.tokens ?? estimateTokens(u.text)
    const pinned = ['ch:ch4', 'ch:ch3', 'ch:ch2'].map((id) => pack.memory.find((u) => u.id === id)!)
    expect(tok(pinned[0]!)).toBeGreaterThan(400)
    const latest = tok(pack.recent.at(-1)!)
    const older = pack.recent.slice(0, -1).reduce((a, u) => a + tok(u), 0)
    expect(older).toBeGreaterThan(60)
    // 硬上限：最新一段＋三章＋標題與分隔（約 20）＋一點餘裕，容不下其餘的最近正文
    const budget = pack.protectedTokens + latest + pinned.reduce((a, u) => a + tok(u), 0) + 40
    s.ai.config.contextBudget = budget
    const [r] = await play(s, 1)
    const got = r!.prompts.narration.pack
    expect(got.memory.map((u) => u.id).slice(0, 3)).toEqual(['ch:ch4', 'ch:ch3', 'ch:ch2'])
    expect(got.recent.length).toBeGreaterThanOrEqual(1)
    expect(got.totalTokens).toBeLessThanOrEqual(budget)
  })

  it('M2-BND-13（裁決 5）：硬上限連第三章都放不下時不超出預算：裝得下的章節照新到舊裝，其餘不裝', async () => {
    const s = await fourChapters()
    const [probe] = await play(s, 1)
    const pack = probe!.prompts.narration.pack
    const tok = (u: { text: string; tokens?: number }) => u.tokens ?? estimateTokens(u.text)
    const ch = (id: string) => tok(pack.memory.find((u) => u.id === id)!)
    const budget = pack.protectedTokens + tok(pack.recent.at(-1)!) + ch('ch:ch4') + ch('ch:ch3') + 40
    s.ai.config.contextBudget = budget
    const [r] = await play(s, 1)
    const got = r!.prompts.narration.pack
    const ids = got.memory.map((u) => u.id)
    expect(ids.slice(0, 2)).toEqual(['ch:ch4', 'ch:ch3'])
    expect(ids).not.toContain('ch:ch2')
    expect(got.totalTokens).toBeLessThanOrEqual(budget)
  })
})

// ---------------------------------------------------------------------------------------------
// 性質測試
// ---------------------------------------------------------------------------------------------

describe('性質 M2：打分（INV-34）', () => {
  const words = ['周以寧', '阿Ken', '借錢', '漁村', '房租', '酒吧', '直播', '合約', 'abc', '😀', '，', ' ', '兩百元', '大堂']
  const text = (r: () => number) => Array.from({ length: Math.floor(r() * 6) }, () => pick(r, words)).join(pick(r, ['', ' ', '，']))
  const ids = ['p1', 'p2', 'p3', 'loc1', 'loc2']

  it('隨機 300 組：每項與分數都在 [0, 1]；釘選的在前；其餘分數不遞增；打亂輸入順序結果一樣', () => {
    const r = mulberry32(2026)
    for (let round = 0; round < 300; round++) {
      const n = Math.floor(r() * 12)
      const items: MemoryItem[] = Array.from({ length: n }, (_, i) => ({
        id: `m${i}`,
        kind: 'record',
        text: text(r),
        ...(r() < 0.8 ? { importance: Math.floor(r() * 9) - 2 } : {}),
        ...(r() < 0.8 ? { time: T0 - Math.floor(r() * 60 * MINUTES_PER_DAY) + Math.floor(r() * 100) } : {}),
        ...(r() < 0.6 ? { entities: [pick(r, ids)] } : {}),
        ...(r() < 0.5 ? { location: pick(r, ['loc1', 'loc2']) } : {}),
        ...(r() < 0.15 ? { pinned: true } : {}),
        ...(r() < 0.2 ? { minRelevance: r() } : {}),
      }))
      const q = query({ text: text(r), focus: Array.from({ length: Math.floor(r() * 3) }, () => text(r)), present: r() < 0.5 ? ['p1'] : [], mentioned: r() < 0.5 ? ['p2'] : [], location: 'loc1' })
      const ranked = rankMemory(items, q)
      for (const x of ranked) {
        for (const [k, v] of Object.entries(x.parts)) {
          expect(Number.isFinite(v), k).toBe(true)
          expect(v).toBeGreaterThanOrEqual(0)
          expect(v).toBeLessThanOrEqual(1 + 1e-12)
        }
        expect(x.score).toBeGreaterThanOrEqual(0)
        expect(x.score).toBeLessThanOrEqual(1 + 1e-12)
      }
      const firstUnpinned = ranked.findIndex((x) => !x.item.pinned)
      if (firstUnpinned >= 0) for (const x of ranked.slice(firstUnpinned)) expect(x.item.pinned ?? false).toBe(false)
      const unpinned = ranked.filter((x) => !x.item.pinned)
      for (let i = 1; i < unpinned.length; i++) expect(unpinned[i]!.score).toBeLessThanOrEqual(unpinned[i - 1]!.score)
      const shuffled = [...items].sort(() => r() - 0.5)
      expect(rankMemory(shuffled, q).map((x) => x.item.id)).toEqual(ranked.map((x) => x.item.id))
    }
  })

  it('keywordScores：隨機文字的 relText、relFocus 都在 [0, 1]', () => {
    const r = mulberry32(7)
    for (let round = 0; round < 300; round++) {
      const texts = Array.from({ length: 1 + Math.floor(r() * 6) }, () => text(r))
      for (const k of keywordScores(texts, { text: text(r), focus: [text(r)] })) {
        expect(k.relText).toBeGreaterThanOrEqual(0)
        expect(k.relText).toBeLessThanOrEqual(1 + 1e-12)
        expect(k.relFocus).toBeGreaterThanOrEqual(0)
        expect(k.relFocus).toBeLessThanOrEqual(1 + 1e-12)
      }
    }
  })
})

describe('性質 M2：解析器對任何垃圾都不丟例外，輸出合乎結構', () => {
  const junk = (r: () => number, depth = 0): unknown => {
    const k = Math.floor(r() * (depth > 2 ? 7 : 9))
    switch (k) {
      case 0:
        return null
      case 1:
        return Math.floor(r() * 20) - 5 + (r() < 0.3 ? 0.5 : 0)
      case 2:
        return '字'.repeat(Math.floor(r() * 260))
      case 3:
        return '  '
      case 4:
        return r() < 0.5
      case 5:
        return '😀'.repeat(Math.floor(r() * 120))
      case 6:
        return `${Math.floor(r() * 5)}`
      case 7:
        return Array.from({ length: Math.floor(r() * 5) }, () => junk(r, depth + 1))
      default:
        return { text: junk(r, depth + 1), importance: junk(r, depth + 1), keyFacts: junk(r, depth + 1), facts: junk(r, depth + 1) }
    }
  }
  const raw = (r: () => number) => {
    const s = JSON.stringify(junk(r)) ?? ''
    return r() < 0.2 ? s.slice(0, Math.floor(r() * s.length)) : s
  }

  it('parseRecall、parseChapter、parseMerge、factImportance：隨機 2000 組', () => {
    const r = mulberry32(99)
    for (let i = 0; i < 2000; i++) {
      const v = junk(r)
      for (const c of parseRecall(Array.isArray(v) ? v : [v])) {
        expect(typeof c).toBe('string')
        expect(c).toBe(c.trim())
        expect(c.length).toBeGreaterThan(0)
        expect(len(c)).toBeLessThanOrEqual(RECALL_TEXT_MAX)
      }
      const ch = parseChapter(raw(r))
      if (ch.ok) {
        expect(ch.text.trim().length).toBeGreaterThan(0)
        expect(len(ch.text)).toBeLessThanOrEqual(CHAPTER_TEXT_MAX)
        expect(new Set(ch.keyFacts).size).toBe(ch.keyFacts.length)
        for (const k of ch.keyFacts) expect(len(k)).toBeLessThanOrEqual(KEY_FACT_TEXT_MAX)
      }
      const fb = 1 + Math.floor(r() * 5)
      const m = parseMerge(raw(r), fb)
      if (m.ok) {
        expect(m.facts.length).toBeGreaterThan(0)
        for (const f of m.facts) {
          expect(f.text.length).toBeGreaterThan(0)
          expect(len(f.text)).toBeLessThanOrEqual(NPC_FACT_TEXT_MAX)
          expect(Number.isInteger(f.importance) && f.importance >= 1 && f.importance <= 5).toBe(true)
        }
      }
      const imp = factImportance(v, fb)
      expect(Number.isInteger(imp) && imp >= 1 && imp <= 5).toBe(true)
    }
  })
})

describe('性質 M2：隨機長局（年齡、夾值、時間只前進、記憶的結構、重播與存讀檔一致）', () => {
  const NAMES = ['小葵', '阿杰', '老陳', '美玲']

  function check(s: Session) {
    // 年齡（INV-1）
    for (const n of Object.values(s.state.npcs)) {
      expect(Number.isInteger(n.age), n.name).toBe(true)
      expect(n.age).toBeGreaterThanOrEqual(18)
    }
    // 時間只前進（INV-4）：紀要的時間不倒退
    const times = s.state.records.map((r) => r.time)
    for (let i = 1; i < times.length; i++) expect(times[i]!).toBeGreaterThanOrEqual(times[i - 1]!)
    expect(s.state.time).toBeGreaterThanOrEqual(times.at(-1) ?? 0)
    // 紀要的重要度（夾值）
    for (const r of s.state.records) if (r.importance !== undefined) expect(Number.isInteger(r.importance) && r.importance >= 1 && r.importance <= 5, `rec${r.turn}`).toBe(true)
    // 人物事實（INV-38）
    for (const n of Object.values(s.state.npcs)) {
      const fs = (any(n).facts ?? []) as Fact[]
      const ids = fs.map((f) => f.id)
      expect(new Set(ids).size, n.name).toBe(ids.length)
      for (const f of fs) {
        expect(f.text.length).toBeGreaterThan(0)
        expect(len(f.text)).toBeLessThanOrEqual(NPC_FACT_TEXT_MAX)
        expect(Number.isInteger(f.importance) && f.importance >= 1 && f.importance <= 5).toBe(true)
        if (f.supersededBy) expect(ids, `${f.id} → ${f.supersededBy}`).toContain(f.supersededBy)
      }
      expect(profileFacts(any(n)).length).toBeLessThanOrEqual(PROFILE_FACTS)
    }
    // 章節：依序、不重疊、id 連號、安全網
    const ch = chapters(s)
    ch.forEach((c, i) => {
      expect(c.id).toBe(`ch${i + 1}`)
      expect(c.fromTurn).toBeLessThanOrEqual(c.toTurn)
      expect(c.fromTime).toBeLessThanOrEqual(c.toTime)
      if (i > 0) expect(c.fromTurn).toBeGreaterThan(ch[i - 1].toTurn)
      expect(c.text.trim().length).toBeGreaterThan(0)
      expect(len(c.text)).toBeLessThanOrEqual(CHAPTER_TEXT_MAX)
      for (const k of c.keyFacts) expect(len(k)).toBeLessThanOrEqual(KEY_FACT_TEXT_MAX)
    })
    // 檢索是確定的、只讀（INV-34）
    const before = JSON.stringify(coreOf(s.state))
    const nEvents = s.state.events.length
    const a = recallMemory(s, 'narration', { text: '周以寧 借錢 房租', focus: ['上次借的錢'] })
    const b = recallMemory(s, 'narration', { text: '周以寧 借錢 房租', focus: ['上次借的錢'] })
    expect(b.ranked.map((x) => [x.item.id, x.score])).toEqual(a.ranked.map((x) => [x.item.id, x.score]))
    expect(JSON.stringify(coreOf(s.state))).toBe(before)
    expect(s.state.events.length).toBe(nEvents)
  }

  for (const seed of [1, 2, 3]) {
    it(`種子 ${seed}：30 步隨機的輪、撤銷、重生成、存讀檔`, async () => {
      const r = mulberry32(seed * 7919)
      let s!: Session
      const extraction = () => {
        if (r() < 0.08) return pick(r, ['{"narrativeLine": "壞', '', '抱歉，我無法處理。'])
        const people = Object.values(s.state.npcs)
        const facts = people.flatMap((n) => ((any(n).facts ?? []) as Fact[]).map((f) => f.id))
        const notes = Array.from({ length: Math.floor(r() * 6) }, () => {
          const who = r() < 0.7 ? { id: ZHOU_ID, name: '周以寧' } : r() < 0.5 ? { id: KEN_ID, name: '阿Ken' } : { name: pick(r, NAMES) }
          return {
            ...who,
            note: r() < 0.1 ? '字'.repeat(250) : `${pick(r, ['欠房租', '借錢', '喜歡貓', '在酒吧打工', '要搬走', '漁村出身'])}${Math.floor(r() * 4)}`,
            ...(r() < 0.7 ? { importance: pick(r, [0, 1, 3, 5, 7, '4', '高', null, 2.5]) } : {}),
            ...(r() < 0.3 && facts.length ? { replaces: r() < 0.7 ? pick(r, facts) : pick(r, ['f0', 'zzz', 3]) } : {}),
          }
        })
        const newcomer = r() < 0.15 ? [{ new: true, name: pick(r, NAMES), age: pick(r, [17, 18, 30, 0, -1, '十六', null, 99]), description: '新面孔', role: 'present' }] : []
        return JSON.stringify({
          narrativeLine: `第${s.state.turn}輪`,
          characters: [ZHOU, ...(r() < 0.3 ? [{ id: KEN_ID, name: '阿Ken', role: 'mentioned' }] : []), ...newcomer],
          npcNotes: notes,
          ...(r() < 0.5 ? { importance: pick(r, [0, 1, 2, 4, 5, 6, '3', 'x']) } : {}),
          ...(r() < 0.35 ? { scene: { minutes: pick(r, [30, 600, 3 * MINUTES_PER_DAY, 8 * MINUTES_PER_DAY]) } } : {}),
        })
      }
      const summarization = (req: ChatRequest) => {
        const roll = r()
        if (roll < 0.2) return pick(r, ['', '{"text": ', '抱歉。', '{"facts": []}', '{"text": "  "}'])
        if (isChapter(req)) return JSON.stringify({ text: `摘要${Math.floor(r() * 100)}`.padEnd(Math.floor(r() * 3200) + 1, '寫'), keyFacts: Array.from({ length: Math.floor(r() * 12) }, (_, i) => `k${i}`.padEnd(Math.floor(r() * 220) + 2, '事')) })
        if (isMerge(req)) return JSON.stringify({ facts: Array.from({ length: Math.floor(r() * 10) }, (_, i) => ({ text: `整理${i}`, importance: pick(r, [0, 3, 6, '高', undefined]) })) })
        return '{}'
      }
      const { session } = testSession(
        any({
          intent: () => JSON.stringify({ commands: [], recall: r() < 0.5 ? [pick(r, ['借錢', '漁村', '房租', '']), 7, null] : 'x' }),
          narration: () => `第 ${s.state.turn} 輪的正文。周以寧在。`,
          extraction,
          summarization,
        }),
        [],
        { seed },
      )
      s = session
      for (let step = 0; step < 30; step++) {
        const roll = r()
        if (roll < 0.65 || s.state.turn === 0) await runTurn(s, pick(r, ['和周以寧聊天', '問上次借的錢', '去睡覺']))
        else if (roll < 0.8) {
          const lines = turnChanges(s).filter((c) => c.undoable)
          if (lines.length) expect(undoChange(s, pick(r, lines).eventId).ok).toBe(true)
        } else if (roll < 0.92) await regenerateTurn(s)
        else {
          const loaded = saveAndLoad(s)
          expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
          ;(loaded as any).ai = s.ai
          s = loaded
        }
        check(s)
      }
      eachBranchReplays(s)
      expect(s.state.turn).toBeGreaterThan(5)
    }, 60_000)
  }
})
