// 工單 dev/work/M2-chapter.md 的驗收測試：章節摘要（每 15 輪或跨一個遊戲週壓縮一次）、summarization 任務、整理記憶的階段（ADR 0010、0023）。
// 不變式：INV-35（章節涵蓋的紀要）、INV-36（記憶的內容只經由事件改變，重播不呼叫 AI）。
//
// 篇幅與條數（摘要 300–500 字、重要事實最多 8 條、每條 40 字內）寫在提示詞，程式只截到寬鬆的安全網（ADR 0019、0021、0023）。

import { describe, expect, it } from 'vitest'
import { AiRouter, defaultAiConfig } from '../src/ai/router'
import { createFakeProvider, inSequence } from '../src/ai/fake'
import type { ChatRequest } from '../src/ai/types'
import { MINUTES_PER_DAY } from '../src/core/types'
import { defaultPromptSet } from '../src/prompts/defaults'
import { loadPromptSet } from '../src/prompts/promptset'
import { TASK_IDS } from '../src/prompts/types'
import { createSession, moduleCtx, type Session } from '../src/pipeline/session'
import { saveGame } from '../src/pipeline/timeline'
import { regenerateTurn, runTurn, switchVersion, turnVersions, type TurnResult } from '../src/pipeline/turn'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'
import {
  CHAPTER_MAX_RECORDS,
  CHAPTER_MIN_TURNS,
  CHAPTER_SPAN,
  CHAPTER_TEXT_MAX,
  CHAPTER_TURNS,
  KEY_FACT_TEXT_MAX,
  MEMORY_ID,
  PINNED_CHAPTERS,
  chapterDue,
} from '../src/modules/core/memory'
import { CHAPTER_PREV_NOTE, CHAPTER_SPEC, maintainMemory } from '../src/pipeline/maintain'
import { recallMemory } from '../src/pipeline/memory'

/* eslint-disable @typescript-eslint/no-explicit-any */
const any = (x: unknown) => x as any

const ZHOU = { id: 'roommate_zhou', name: '周以寧', role: 'present' }

/** 假的摘要：從「要壓縮的回合紀要」讀出輪次範圍，寫出可以辨認的摘要 */
function chapterReply(req: ChatRequest): string {
  const turns = [...req.user.matchAll(/第 (\d+) 輪〔/g)].map((m) => Number(m[1]))
  const a = Math.min(...turns)
  const b = Math.max(...turns)
  return JSON.stringify({ text: `摘要：第${a}到${b}輪，主角在合租房和周以寧相處。`, keyFacts: [`第${b}輪確立的事`] })
}

type Reply = string | ((req: ChatRequest) => string)

/**
 * 在合租房和周以寧聊天的長局。每輪：意圖沒有指令（+5 分鐘）；萃取可以照正文推進 minutes 分鐘。
 * 第 2 輪的紀要重要度 4，其他沒給（2）。
 */
function story(opts: { minutes?: number; summarization?: Reply; body?: (t: number) => string; line?: (t: number) => string } = {}) {
  let s: Session
  const { session, fake } = testSession(
    any({
      intent: '{"commands":[]}',
      narration: () => (opts.body ?? ((t: number) => `第 ${t} 輪的正文。`))(s.state.turn),
      extraction: () => {
        const t = s.state.turn
        return JSON.stringify({
          narrativeLine: opts.line?.(t) ?? `主角和周以寧聊天（第${t}輪）`,
          characters: [ZHOU],
          ...(t === 2 ? { importance: 4 } : {}),
          ...(opts.minutes ? { scene: { minutes: opts.minutes } } : {}),
        })
      },
      summarization: opts.summarization ?? chapterReply,
    }),
  )
  s = session
  return { session, fake }
}

async function play(s: Session, n: number): Promise<TurnResult[]> {
  const out: TurnResult[] = []
  for (let i = 0; i < n; i++) out.push(await runTurn(s, '和周以寧聊天'))
  return out
}

const chapters = (s: Session) => ((s.state.modules[MEMORY_ID] as { chapters?: any[] } | undefined)?.chapters ?? []) as any[]
const summarized = (s: Session) => s.state.events.filter((e) => e.type === 'chapter_summarized')
const summaries = (fake: { calls: ChatRequest[] }) => fake.calls.filter((c) => (c.task as string) === 'summarization')

describe('M2-chapter：summarization 任務', () => {
  it('提示詞組與 AI 路由有 summarization；S1、S2 鎖定', () => {
    expect(TASK_IDS).toContain('summarization')
    const t = any(defaultPromptSet().tasks).summarization
    expect(t.preamble).toContain('章節摘要')
    expect(t.rules.find((r: { id: string }) => r.id === 'S1').locked).toBe(true)
    expect(t.rules.find((r: { id: string }) => r.id === 'S2').locked).toBe(true)
    expect(t.rules.find((r: { id: string }) => r.id === 'S3')).toBeDefined()
    expect(any(defaultAiConfig().routes).summarization).toBeDefined()
  })

  it('舊的使用者提示詞組（沒有 summarization）讀進來時補上預設', () => {
    const old = JSON.parse(JSON.stringify(defaultPromptSet()))
    delete old.tasks.summarization
    old.tasks.narration.preamble = '自訂的正文說明'
    const set = loadPromptSet(old)
    expect(set.tasks.narration.preamble).toBe('自訂的正文說明')
    expect(any(set.tasks).summarization).toEqual(any(defaultPromptSet().tasks).summarization)
  })

  it('常數：章節的時機；文字的安全網寬鬆（要求的 300–500 字、每條 40 字寫在提示詞）', () => {
    expect([CHAPTER_TURNS, CHAPTER_MIN_TURNS, CHAPTER_SPAN, PINNED_CHAPTERS, CHAPTER_MAX_RECORDS]).toEqual([15, 3, 7 * MINUTES_PER_DAY, 3, 45])
    expect([CHAPTER_TEXT_MAX, KEY_FACT_TEXT_MAX]).toEqual([3000, 200])
    for (const t of ['300–500 字', '最多 8 條', '40 字內']) expect(CHAPTER_SPEC).toContain(t)
  })

  it('舊的 AI 設定（沒有 summarization 的路由）沿用萃取的路由', async () => {
    const fake = createFakeProvider({ summarization: '{"text":"摘要"}' }, 'cheap')
    const config = defaultAiConfig()
    config.sources.push({ id: 'cheap', name: '便宜的', kind: 'fake' })
    config.routes.extraction = { ...config.routes.extraction, sourceId: 'cheap', model: 'small' }
    delete any(config.routes).summarization
    const router = new AiRouter(config, [fake])
    expect(router.route('summarization').route).toMatchObject({ sourceId: 'cheap', model: 'small' })
    await router.chat('summarization', { system: 's', user: 'u' })
    expect(fake.calls.map((c) => [c.task, c.model])).toEqual([['summarization', 'small']])
  })
})

describe('M2-chapter：何時壓縮', () => {
  it('第 16 輪的最後壓縮第 1–15 輪（最新一輪還能撤銷，不壓縮；審查 M-2）；第 15 輪還沒有；只有到期的那一輪有 memory 階段', async () => {
    const { session: s, fake } = story()
    const stages: string[][] = []
    for (let i = 0; i < 16; i++) {
      const st: string[] = []
      const r = await runTurn(s, '和周以寧聊天', { onStage: (x) => st.push(x) })
      stages.push(st)
      if (i === 14) {
        expect(chapters(s)).toEqual([])
        expect(chapterDue(s.state)).toBeNull()
        expect(any(r).memoryPrompts).toBeUndefined()
      }
      if (i === 15) {
        expect(any(r).memoryPrompts).toHaveLength(1)
        expect(any(r).memoryPrompts[0].user).toContain('要壓縮的回合紀要')
        expect(any(r).memoryPrompts[0].user).not.toMatch(/第 16 輪〔/)
      }
    }
    expect(stages[14]).not.toContain('memory')
    expect(stages[15]!.at(-1)).toBe('memory')
    expect(stages[15]!.indexOf('memory')).toBeGreaterThan(stages[15]!.indexOf('bookkeeping'))
    expect(summaries(fake)).toHaveLength(1)
    const [ch] = chapters(s)
    expect(ch).toMatchObject({ id: 'ch1', fromTurn: 1, toTurn: 15, text: '摘要：第1到15輪，主角在合租房和周以寧相處。', keyFacts: ['第15輪確立的事'], characters: ['roommate_zhou'] })
    expect(ch.fromTime).toBe(s.state.records[0]!.time)
    expect(ch.toTime).toBe(s.state.records[14]!.time)
    // AI 的輸出存在事件 payload（重播不呼叫 AI，INV-36）
    expect(summarized(s)).toHaveLength(1)
    expect(summarized(s)[0]!.payload.chapter).toMatchObject({ text: ch.text })
    expect(chapterDue(s.state)).toBeNull()
    expect(moduleCtx(s).query('core.memory.chapterOf', 7)).toMatchObject({ id: 'ch1' })
    expect(moduleCtx(s).query('core.memory.chapterOf', 16)).toBeUndefined()
    expect(s.state.records).toHaveLength(16)
    expect(moduleCtx(s).query('core.memory.chapters')).toHaveLength(1)
  })

  it('跨一個遊戲週（至少 3 輪）也會壓縮', async () => {
    // 每輪約兩天（5 + 2880 分鐘）：第 5 輪的紀要距第 1 輪超過 7 天，第 6 輪的最後壓縮（最新一輪不壓縮）
    const { session: s } = story({ minutes: 2880 })
    await play(s, 5)
    expect(chapters(s)).toEqual([])
    await play(s, 1)
    expect(chapters(s)).toHaveLength(1)
    expect(chapters(s)[0]).toMatchObject({ fromTurn: 1, toTurn: 5 })
    // 第二章從第 6 輪開始，起點是上一章的 toTime
    await play(s, 4)
    expect(chapters(s).map((c) => [c.fromTurn, c.toTurn])).toEqual([[1, 5], [6, 9]])
  })

  it('摘要與重要事實照收（篇幅與條數的要求寫在提示詞，ADR 0019、0023）；第二章的 prompt 帶上一章的摘要', async () => {
    const facts = Array.from({ length: 10 }, (_, i) => `事實${i}`.padEnd(50, '。'))
    const long = JSON.stringify({ text: '長'.repeat(700), keyFacts: facts })
    const { session: s } = story({ minutes: 2880, summarization: long })
    const rs = await play(s, 10)
    const [c1] = chapters(s)
    // 比提示詞要的長、多：照樣記（不是故事上的上限，ADR 0019）
    expect([...c1.text].length).toBe(700)
    expect(c1.keyFacts).toEqual(facts)
    // 要求寫在「要寫的」一段；第一章沒有上一章
    const p1 = any(rs[5]).memoryPrompts[0]
    expect(p1.user).toContain(`【要寫的】\n${CHAPTER_SPEC}`)
    expect(p1.user).not.toContain('上一章的摘要')
    expect(p1.user).not.toContain(CHAPTER_PREV_NOTE)
    // 摘要只看紀要：沒有狀態區、記憶、最近正文
    for (const t of ['【狀態】', '【相關記憶與知識】', '【最近的正文】', '第 5 輪的正文']) expect(p1.user).not.toContain(t)
    expect(p1.user).toContain('第 1 輪〔第 ')
    expect(p1.user).toContain('｜周以寧〕主角和周以寧聊天（第1輪）')
    const p2 = any(rs[9]).memoryPrompts[0]
    expect(p2.user).toContain('【上一章的摘要】\n〈第 1–5 輪的摘要（第 ')
    expect(p2.user).toContain(CHAPTER_PREV_NOTE)
    expect(p2.user).toContain('要寫的')
    expect(p2.user).toMatch(/第 6 輪〔/)
    expect(p2.user).not.toMatch(/第 5 輪〔/)
  })

  it('失控的超長輸出才截斷：摘要截到 CHAPTER_TEXT_MAX、每條事實截到 KEY_FACT_TEXT_MAX（以字元計）；空的與重複的事實不記', async () => {
    const huge = JSON.stringify({ text: '𠀋'.repeat(CHAPTER_TEXT_MAX + 500), keyFacts: ['甲'.repeat(KEY_FACT_TEXT_MAX + 50), '乙', '乙', '', '  ', 7] })
    const { session: s } = story({ summarization: huge })
    await play(s, 16)
    const [c1] = chapters(s)
    expect([...c1.text]).toHaveLength(CHAPTER_TEXT_MAX)
    expect(c1.keyFacts).toEqual(['甲'.repeat(KEY_FACT_TEXT_MAX), '乙', '7'])
  })

  it('重要事實的格式不對：摘要照記，事實不記、有警告；沒有寫 keyFacts 不警告', async () => {
    const { session: s } = story({ summarization: inSequence('{"text":"第一章","keyFacts":"不是清單"}', '{"text":"第二章","keyFacts":[null, {"x":1}, "有一條"]}', '{"text":"第三章"}') })
    const rs = await play(s, 46)
    expect(chapters(s).map((c) => [c.text, c.keyFacts])).toEqual([['第一章', []], ['第二章', ['有一條']], ['第三章', []]])
    expect(rs[15]!.warnings).toContain('章節摘要的重要事實不是清單，沒有記錄')
    expect(rs[30]!.warnings).toContain('章節摘要的重要事實有 2 筆格式不對，沒有記錄')
    expect(rs[45]!.warnings.filter((w) => w.includes('章節摘要'))).toEqual([])
  })

  it('一章最多壓縮 CHAPTER_MAX_RECORDS 筆（送給 AI 看的篇幅）：累積太多時較早的先壓縮，其餘下一次', async () => {
    let s!: Session
    // 累積到 47 筆以上才成功（之前的失敗依退避再送，ADR 0026）：第一章是第 1–45 輪，之後的留給下一章
    const st = story({ summarization: (req) => (s.state.records.length >= 47 ? chapterReply(req) : '還不行') })
    s = st.session
    const rs: TurnResult[] = []
    while (!chapters(s).length && s.state.turn < 80) rs.push(...(await play(s, 1)))
    expect(chapters(s).map((c) => [c.fromTurn, c.toTurn])).toEqual([[1, 45]])
    expect(any(rs.at(-1)).memoryPrompts[0].user).toMatch(/第 45 輪〔/)
    expect(any(rs.at(-1)).memoryPrompts[0].user).not.toMatch(/第 46 輪〔/)
    expect(chapterDue(s.state)).toBeNull()
  })
})

describe('M2-chapter：章節在記憶裡', () => {
  it('最近 3 章釘在記憶最前面（新的在前），文字標出輪次與日子', async () => {
    const { session: s } = story({ minutes: 2880 })
    await play(s, 18)
    expect(chapters(s).map((c) => c.id)).toEqual(['ch1', 'ch2', 'ch3', 'ch4'])
    const r = (await play(s, 1))[0]!
    const mem = r.prompts.narration.pack.memory
    expect(mem.slice(0, 3).map((u) => u.id)).toEqual(['ch:ch4', 'ch:ch3', 'ch:ch2'])
    const ch4 = chapters(s)[3]
    expect(mem[0]!.text.startsWith(`〈第 ${ch4.fromTurn}–${ch4.toTurn} 輪的摘要（第 `)).toBe(true)
    expect(mem[0]!.text).toContain(ch4.text)
    expect(mem[0]!.text).toContain(`- ${ch4.keyFacts[0]}`)
    const items = any(r.prompts.narration).recall.items
    expect(items.find((x: { id: string }) => x.id === 'ch:ch4').pinned).toBe(true)
    expect(items.find((x: { id: string }) => x.id === 'ch:ch1').pinned).toBe(false)
  })

  it('有章節之後，它涵蓋的紀要不另外帶（不論重要度）；回想線索明確指到時才是候選（使用者裁決 3、INV-35、ADR 0025）', async () => {
    // 正文每輪約 1000 token、預算收緊：最近正文只載入最後兩輪，舊紀要只看章節涵蓋
    const body = (t: number) => `（第 ${t} 輪）` + '雨從傍晚一直下到現在，窗玻璃上的水痕慢慢往下爬。'.repeat(40)
    const line = (t: number) => (t === 2 ? '主角和周以寧約好週末去海邊看日出' : `主角和周以寧聊天（第${t}輪）`)
    const { session: s } = story({ minutes: 2880, body, line })
    const rs = await play(s, 7)
    expect(chapters(s)).toHaveLength(1) // 第 1–5 輪（第 6 輪的最後壓縮）
    const recall = (focus: string[]) => recallMemory(s, 'narration', { text: '', focus }).ranked
    const ids = (focus: string[]) => recall(focus).map((x: { item: { id: string } }) => x.item.id)
    // 沒有線索：第 1–5 輪的紀要（含重要度 4 的第 2 輪）都不是候選；章節沒涵蓋的第 6、7 輪照常
    const plain = ids([])
    for (const id of ['rec:rec1', 'rec:rec2', 'rec:rec3', 'rec:rec4', 'rec:rec5']) expect(plain, id).not.toContain(id)
    expect(plain).toContain('rec:rec6')
    // 線索明確指到第 2 輪（線索的關鍵詞至少一半在紀要裡）：第 2 輪的紀要回來，其他被涵蓋的照樣不帶
    const cued = recall(['去海邊看日出'])
    const rec2 = cued.find((x: { item: { id: string } }) => x.item.id === 'rec:rec2')!
    expect(rec2.item.onlyWhenCued).toBe(true)
    expect(rec2.reasons.join('、')).toContain('回想線索')
    for (const id of ['rec:rec1', 'rec:rec3']) expect(ids(['去海邊看日出']), id).not.toContain(id)
    // 只沾到邊（線索的關鍵詞不到一半）不算
    expect(ids(['海邊的燒烤攤'])).not.toContain('rec:rec2')
    // 一局裡沒有線索：載入章節，被涵蓋的紀要不在檢索紀錄裡（不是候選）
    s.ai.config.contextBudget = rs.at(-1)!.prompts.narration.pack.protectedTokens + 3000
    const r = (await play(s, 1))[0]!
    const items = any(r.prompts.narration).recall.items as { id: string; status: string }[]
    expect(items.find((x) => x.id === 'ch:ch1')?.status).toBe('included')
    for (const id of ['rec:rec1', 'rec:rec2', 'rec:rec5']) expect(items.find((x) => x.id === id), id).toBeUndefined()
  })
})

describe('M2-chapter：失敗、分支、存讀檔', () => {
  it('AI 失敗：那一輪照樣完成、有警告「（N 輪後再試）」、沒有章節；依退避再送（隔 2、4 輪；ADR 0026），範圍包含失敗那幾輪', async () => {
    let n = 0
    const sentAt: number[] = []
    const { session: s } = story({
      summarization: (req) => {
        sentAt.push(s.state.turn)
        n++
        if (n === 1) return '這不是 JSON'
        if (n === 2) throw new Error('連線中斷')
        return chapterReply(req)
      },
    })
    const rs = await play(s, 25)
    expect(sentAt).toHaveLength(3)
    const [a, b, c] = sentAt as [number, number, number]
    expect([b - a, c - b]).toEqual([2, 4])
    const failed = (t: number) => rs[t - 1]!.warnings.filter((w) => w.includes('章節摘要失敗'))
    expect(failed(a)).toEqual([expect.stringContaining('（2 輪後再試）')])
    // 退避中的那一輪不送、沒有警告（不每輪重送）
    expect(failed(a + 1)).toEqual([])
    expect(failed(b)).toEqual([expect.stringMatching(/連線中斷.*（4 輪後再試）/)])
    expect(rs[a - 1]!.body).toBe(`第 ${a} 輪的正文。`)
    expect(s.state.records).toHaveLength(25)
    expect(chapters(s)).toHaveLength(1)
    expect(chapters(s)[0].fromTurn).toBe(1)
    expect(chapters(s)[0].toTurn).toBeGreaterThanOrEqual(c - 1)
    // 失敗記成 upkeep_failed（system 帳、不顯示在本輪變化）：連續第幾次
    expect(s.state.events.filter((e) => e.type === 'upkeep_failed').map((e) => [e.turn, e.payload.job, e.payload.fails])).toEqual([
      [a, 'chapter', 1],
      [b, 'chapter', 2],
    ])
    eachBranchReplays(s)
  })

  it('maintainMemory 可以單獨呼叫：沒有到期時什麼都不做、不呼叫 AI', async () => {
    const { session: s, fake } = story()
    await play(s, 3)
    const calls = fake.calls.length
    const res = await maintainMemory(s)
    expect(res).toEqual({ warnings: [], errors: [], prompts: [] })
    expect(fake.calls.length).toBe(calls)
  })

  it('重生成正文：新分支重新壓縮；切回原版看得到原本的章節；每個分支都能重播，重播不呼叫 AI', async () => {
    let n = 0
    const { session: s, fake } = story({ summarization: () => JSON.stringify({ text: ++n === 1 ? '原本的第一章' : '重寫後的第一章', keyFacts: [] }) })
    await play(s, 16)
    expect(chapters(s)[0].text).toBe('原本的第一章')
    await regenerateTurn(s)
    expect(chapters(s)).toHaveLength(1)
    expect(chapters(s)[0].text).toBe('重寫後的第一章')
    const original = turnVersions(s, 16).find((v) => v.kind === 'original')!
    switchVersion(s, original.versionId)
    expect(chapters(s)[0].text).toBe('原本的第一章')
    const calls = fake.calls.length
    eachBranchReplays(s)
    expect(fake.calls.length).toBe(calls)
  })

  it('存讀檔保留章節；舊存檔（沒有 core.memory）補上空的', async () => {
    const { session: s } = story()
    await play(s, 16)
    expect(chapters(s)).toHaveLength(1)
    expect(chapters(saveAndLoad(s))).toEqual(chapters(s))
    const { session: fresh } = story()
    await play(fresh, 2)
    const data = JSON.parse(JSON.stringify(saveGame(fresh)))
    delete data.state.modules[MEMORY_ID]
    delete data.timeline.root.state.modules[MEMORY_ID]
    const loaded = createSession({ world: fresh.world, prompts: fresh.prompts, ai: fresh.ai, modules: [], state: data.state, timeline: data.timeline })
    expect(loaded.state.modules[MEMORY_ID]).toEqual({ chapters: [] })
    await runTurn(loaded, '和周以寧聊天')
    eachBranchReplays(loaded)
  })
})
