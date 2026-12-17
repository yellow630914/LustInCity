// M2 記憶的邊界測試（二）：裝填與去重、IDF、名字正規化、章節連續失敗、知識切段的格式邊界、舊存檔轉換。
// 跑法（engine/）：npx vitest run tests/boundary/m2-pack.test.ts
//
// 和 tests/boundary/m2-memory.test.ts 互補（那邊是打分、解析器、到期判斷、對抗性的 AI 回應與隨機長局）：
// - packContext：預算 0、剛好、多 1；門檻剛好與跨過；硬上限剛好與多 1；去重（covers / coveredBy、同 id、同文字）不佔預算。
// - keywordScores：空語料、單一段、全部相同、線索不在語料、打亂順序。
// - 名字與關鍵詞的正規化：全形、大小寫、簡繁。
// - 章節摘要連續失敗累積超過 CHAPTER_MAX_RECORDS：一章最多 45 筆，較早的先做，其餘下一次補；失敗之後依退避再送（ADR 0026）。
// - chunkLore：只有標題、只有標題與空行、CRLF、單一字。
// - 舊存檔：notes → facts（migrateNpc）、沒有 importance 的紀要。
// 找到的問題用 it.fails 標出，bug 報告在 dev/bugs/2026-12-16-M2-BND-*.md。

import { describe, expect, it } from 'vitest'
import type { ChatRequest } from '../../src/ai/types'
import { migrateNpc, migrateNpcNotes, OLD_NOTE_IMPORTANCE, type NpcState } from '../../src/core/state'
import { MINUTES_PER_DAY } from '../../src/core/types'
import type { MemoryItem, RecallQuery } from '../../src/kernel/types'
import { CHAPTER_MAX_RECORDS, CHAPTER_TURNS, MEMORY_ID } from '../../src/modules/core/memory'
import { mergeDue } from '../../src/pipeline/maintain'
import { DEFAULT_IMPORTANCE, keywordScores, memoryUnit, rankMemory, recallMemory, tokenize } from '../../src/pipeline/memory'
import { createSession, type Session } from '../../src/pipeline/session'
import { runTurn } from '../../src/pipeline/turn'
import { saveGame } from '../../src/pipeline/timeline'
import { DEFAULT_SHARES, estimateTokens, packContext, type PackUnit } from '../../src/prompts/packer'
import { chunkLore } from '../../src/world/knowledge'
import { foldText } from '../../src/world/names'
import type { LoreEntry } from '../../src/world/types'
import { coreOf, eachBranchReplays, testSession } from '../helpers'

/* eslint-disable @typescript-eslint/no-explicit-any */
const any = (x: unknown) => x as any

const ZHOU_ID = 'roommate_zhou'
const KEN_ID = 'bartender_ken'
const ZHOU = { id: ZHOU_ID, name: '周以寧', role: 'present' }
const isChapter = (req: ChatRequest) => req.user.includes('要壓縮的回合紀要')
const chapters = (s: Session) => ((s.state.modules[MEMORY_ID] as { chapters?: any[] } | undefined)?.chapters ?? []) as any[]

// ---------------------------------------------------------------------------------------------
// 裝填：預算與門檻
// ---------------------------------------------------------------------------------------------

/** tokens 固定的段（不靠 estimateTokens，邊界才算得準） */
const u = (id: string, tokens: number, category: 'memory' | 'recent' = 'memory', o: Partial<PackUnit> = {}): PackUnit => ({ id, category, text: `段${id}`, tokens, ...o })
const pol = (budget: number) => ({ budget, shares: { memory: 0.4, recent: 0.6 } })
const ids = (xs: PackUnit[]) => xs.map((x) => x.id)

describe('邊界 M2：packContext 的預算（01 章 §10.2）', () => {
  it('預算 0：什麼都不載入、警告最新一段放不下、總量 0；不丟例外', () => {
    const r = packContext([], [u('m1', 1)], [u('r1', 1, 'recent')], pol(0))
    expect(r.memory).toEqual([])
    expect(r.recent).toEqual([])
    expect(r.totalTokens).toBe(0)
    expect(r.warnings).toContain('最新一段正文超過可用預算，未能載入')
    expect(r.stoppedAt).toEqual({ memory: 'm1', recent: 'r1' })
  })

  it('預算 0、沒有任何段：沒有警告；保護類為空時也不警告比例', () => {
    const r = packContext([], [], [], pol(0))
    expect(r.warnings).toEqual([])
    expect(r.totalTokens).toBe(0)
  })

  it('保護類 + 最新一段剛好等於預算 → 最新一段載入；少 1 → 不載入並警告', () => {
    // 16 字 × 1.25 ＝ 20 token（ADR 0034 的校正）
    const prot = ['字'.repeat(16)]
    const ok = packContext(prot, [u('m1', 1)], [u('r1', 30, 'recent')], pol(50))
    expect(ids(ok.recent)).toEqual(['r1'])
    expect(ok.memory).toEqual([]) // 硬上限用完
    expect(ok.totalTokens).toBe(50)
    const no = packContext(prot, [], [u('r1', 30, 'recent')], pol(49))
    expect(no.recent).toEqual([])
    expect(no.warnings).toContain('最新一段正文超過可用預算，未能載入')
  })

  it('記憶的門檻：剛好用到門檻 → 停在下一段；跨過門檻的那一段完整保留', () => {
    // R=100：recent 先裝 r1（10），memory 的門檻＝40 + (60−10)＝90
    const exact = packContext([], [u('a', 45), u('b', 45), u('c', 1)], [u('r1', 10, 'recent')], pol(100))
    expect(ids(exact.memory)).toEqual(['a', 'b'])
    expect(exact.stoppedAt.memory).toBe('c')
    // 30+30+30＝90 剛好到門檻：第 4 段不載入
    const three = packContext([], [u('a', 30), u('b', 30), u('c', 30), u('d', 1)], [u('r1', 10, 'recent')], pol(100))
    expect(ids(three.memory)).toEqual(['a', 'b', 'c'])
    // 29+29+29＝87 還沒到門檻：第 4 段（3）照樣載入，跨過門檻
    const cross = packContext([], [u('a', 29), u('b', 29), u('c', 29), u('d', 3), u('e', 1)], [u('r1', 10, 'recent')], pol(100))
    expect(ids(cross.memory)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('硬上限：一段剛好等於剩下的預算 → 載入；多 1 → 不載入、停在這一段（不跳過去裝後面的小段）', () => {
    const fit = packContext([], [u('big', 90), u('small', 1)], [u('r1', 10, 'recent')], pol(100))
    expect(ids(fit.memory)).toEqual(['big'])
    expect(fit.totalTokens).toBe(100)
    const over = packContext([], [u('big', 91), u('small', 1)], [u('r1', 10, 'recent')], pol(100))
    expect(ids(over.memory)).toEqual([])
    expect(over.stoppedAt.memory).toBe('big')
  })

  it('任何預算下：總量不超過預算（保護類本身超過時除外）；recent 依時間由舊到新', () => {
    const memory = Array.from({ length: 20 }, (_, i) => u(`m${i}`, (i * 7) % 13 + 1))
    const recent = Array.from({ length: 10 }, (_, i) => u(`r${i}`, (i * 5) % 11 + 1, 'recent'))
    for (let budget = 0; budget <= 200; budget++) {
      const r = packContext([], memory, recent, pol(budget))
      expect(r.totalTokens).toBeLessThanOrEqual(budget)
      const order = r.recent.map((x) => Number(x.id.slice(1)))
      expect(order).toEqual([...order].sort((a, b) => b - a))
      // 只往回連續：載入的 recent 是 r0…rk
      expect([...order].sort((a, b) => a - b)).toEqual(order.map((_, i) => i))
    }
  })

  it('estimateTokens（ADR 0034 校正）：空字串 0；中日韓一字 1.25（無條件進位）；英文 4 字 1；5 字 2；混合的一起進位', () => {
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('字')).toBe(2)
    expect(estimateTokens('字字字字')).toBe(5)
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('abcde')).toBe(2)
    expect(estimateTokens('字abc')).toBe(2)
  })
})

// ---------------------------------------------------------------------------------------------
// 去重（02 章 §2.2.2 原則六、INV-35）
// ---------------------------------------------------------------------------------------------

describe('邊界 M2：去重 covers / coveredBy（不佔預算）', () => {
  it('最近正文蓋掉 turn:n → 那一輪的紀要跳過、記在 covered、不佔預算', () => {
    const r = packContext([], [u('rec:3', 50, 'memory', { coveredBy: ['turn:3'] }), u('rec:2', 30, 'memory', { coveredBy: ['turn:2'] })], [u('t3', 10, 'recent', { covers: ['turn:3'] })], pol(100))
    expect(ids(r.memory)).toEqual(['rec:2'])
    expect(r.covered).toEqual(['rec:3'])
    expect(r.totalTokens).toBe(40)
  })

  it('同一個 id、同樣的文字（去掉頭尾空白後）只載入一次；文字差一個字照樣載入', () => {
    const r = packContext(
      [],
      [u('x', 5, 'memory', { text: '同一段' }), u('x', 5, 'memory', { text: '別的文字' }), u('y', 5, 'memory', { text: '  同一段\n' }), u('z', 5, 'memory', { text: '同一段。' })],
      [],
      pol(100),
    )
    expect(ids(r.memory)).toEqual(['x', 'z'])
    expect(r.covered).toEqual(['x', 'y'])
  })

  it('記憶的文字和最近正文一字不差 → 跳過（recent 先裝）', () => {
    const r = packContext([], [u('m', 5, 'memory', { text: '一模一樣' })], [u('t', 5, 'recent', { text: '一模一樣' })], pol(100))
    expect(r.memory).toEqual([])
    expect(r.covered).toEqual(['m'])
  })

  it('coveredBy、covers 是空陣列或省略：照常載入', () => {
    const r = packContext([], [u('a', 5, 'memory', { coveredBy: [], covers: [] }), u('b', 5)], [], pol(100))
    expect(ids(r.memory)).toEqual(['a', 'b'])
    expect(r.covered).toEqual([])
  })

  it('連鎖：章節（釘選、排前面）蓋掉 chapter:ch1 → 重要度 < 4 的紀要跳過；紀要又蓋掉的事實照樣載入（紀要沒載入，沒有蓋掉）', () => {
    const r = packContext(
      [],
      [
        u('ch:ch1', 20, 'memory', { covers: ['chapter:ch1'] }),
        u('rec:a', 10, 'memory', { coveredBy: ['turn:1', 'chapter:ch1'], covers: ['fact:房租'] }),
        u('fact:0', 5, 'memory', { coveredBy: ['fact:房租'] }),
      ],
      [],
      pol(100),
    )
    expect(ids(r.memory)).toEqual(['ch:ch1', 'fact:0'])
    expect(r.covered).toEqual(['rec:a'])
  })

  it('已知例外（INV-35、ADR 0023）：沒有釘選的較早章節排在它的紀要後面時，紀要先載入、章節也照樣載入', () => {
    const items: MemoryItem[] = [
      { id: 'ch:ch1', kind: 'chapter', text: '〈第 1–15 輪的摘要〉很久以前的一週', importance: 3, time: 0, covers: ['chapter:ch1'] },
      { id: 'rec:2', kind: 'record', text: '周以寧借了主角的吹風機', importance: 2, time: 10, entities: [ZHOU_ID], coveredBy: ['turn:2', 'chapter:ch1'] },
    ]
    const q: RecallQuery = { task: 'narration', text: '吹風機', focus: [], turn: 100, time: 100 * MINUTES_PER_DAY, location: 'x', present: [ZHOU_ID], mentioned: [] }
    const ranked = rankMemory(items, q)
    expect(ranked.map((x) => x.item.id)).toEqual(['rec:2', 'ch:ch1'])
    const r = packContext([], ranked.map(memoryUnit), [], { budget: 10000, shares: DEFAULT_SHARES })
    expect(ids(r.memory)).toEqual(['rec:2', 'ch:ch1'])
  })

  it('去重不改變確定性：同樣的輸入裝出同樣的結果（含 covered 的順序）', () => {
    const mk = () => [u('a', 5, 'memory', { covers: ['k'] }), u('b', 5, 'memory', { coveredBy: ['k'] }), u('c', 5, 'memory', { text: '段a' })]
    expect(packContext([], mk(), [], pol(100))).toEqual(packContext([], mk(), [], pol(100)))
  })
})

// ---------------------------------------------------------------------------------------------
// IDF 與正規化
// ---------------------------------------------------------------------------------------------

describe('邊界 M2：keywordScores 的 IDF（候選集合內算）', () => {
  it('空語料 → 空陣列（有回想線索也不丟例外）', () => {
    expect(keywordScores([], { text: '', focus: [] })).toEqual([])
    expect(keywordScores([], { text: '周以寧', focus: ['房租'] })).toEqual([])
  })

  it('只有一段、空字串、只有標點：相關度 0，不是 NaN', () => {
    for (const t of ['', '。。。', '   ', 'a']) {
      const [k] = keywordScores([t], { text: t, focus: [t] })
      expect(k!.relText).toBe(0)
      expect(k!.relFocus).toBe(0)
    }
  })

  it('只有一段、和掃描文字相同 → relText 1；回想線索全部找得到 → relFocus 1', () => {
    const [k] = keywordScores(['周以寧交房租'], { text: '周以寧交房租', focus: ['房租'] })
    expect(k!.relText).toBe(1)
    expect(k!.relFocus).toBe(1)
  })

  it('全部的段都一樣：每段分數相同', () => {
    const ks = keywordScores(['合租房的冰箱', '合租房的冰箱', '合租房的冰箱'], { text: '冰箱', focus: ['合租'] })
    expect(new Set(ks.map((k) => `${k.relText}/${k.relFocus}`)).size).toBe(1)
    expect(ks[0]!.relFocus).toBe(1)
  })

  it('回想線索的詞不在任何一段：relFocus 全部 0', () => {
    const ks = keywordScores(['周以寧在廚房', '阿Ken在酒吧'], { text: '', focus: ['魔都夜景'] })
    expect(ks.map((k) => k.relFocus)).toEqual([0, 0])
  })

  it('打亂段的順序：每一段的分數不變（IDF 與順序無關）', () => {
    const texts = ['周以寧在廚房煮麵', '阿Ken在酒吧擦杯子', '房租月底要交', '周以寧說房租太貴']
    const q = { text: '周以寧抱怨房租', focus: ['酒吧'] }
    const a = keywordScores(texts, q)
    const b = keywordScores([...texts].reverse(), q).reverse()
    expect(b.map((k) => [k.relText, k.relFocus])).toEqual(a.map((k) => [k.relText, k.relFocus]))
  })

  it('罕見的詞權重較高：只在一段出現的詞命中，比每段都有的詞命中分數高', () => {
    const texts = ['今天周以寧煮麵', '今天阿Ken擦杯子', '今天下雨']
    const rare = keywordScores(texts, { text: '煮麵', focus: [] })[0]!.relText
    const common = keywordScores(texts, { text: '今天', focus: [] })[0]!.relText
    expect(rare).toBeGreaterThan(common)
  })
})

describe('邊界 M2：關鍵詞與名字的正規化（全形、大小寫、簡繁）', () => {
  it('tokenize：簡體與繁體、全形與半形、大小寫得到同樣的關鍵詞', () => {
    expect(tokenize('周以宁交房租')).toEqual(tokenize('周以寧交房租'))
    expect(tokenize('ＫＥＮ　ＢＡＲ')).toEqual(tokenize('ken bar'))
    expect(tokenize('Ken Bar')).toEqual(tokenize('KEN bar'))
  })

  it('foldText 長度不變（簡繁一對一、全形英數一對一）', () => {
    for (const t of ['周以寧', '阿ＫＥＮ', '發髮', '😀表情'])
      expect([...foldText(t)].length).toBe([...t].length)
  })

  it('記憶的文字用繁體、掃描文字用簡體：關鍵詞照樣命中', () => {
    const [k] = keywordScores(['周以寧說房租太貴'], { text: '周以宁说房租太贵', focus: [] })
    expect(k!.relText).toBe(1)
  })

  it('掃描文字用簡體、全形、大小寫不同的名字：照樣認出被提到的人物', () => {
    const { session: s } = testSession({})
    const people = (text: string) => {
      const q = recallMemory(s, 'narration', { text }).query
      return new Set([...q.present, ...q.mentioned])
    }
    expect(people('想起周以宁').has(ZHOU_ID)).toBe(true)
    expect(people('去找阿ＫＥＮ喝一杯').has(KEN_ID)).toBe(true)
    expect(people('ken哥今天沒上班').has(KEN_ID)).toBe(true)
    const none = recallMemory(s, 'narration', { text: '今天下雨' }).query
    expect(none.mentioned).toEqual([])
  })

  it('回想線索裡用簡體寫的名字：算被提到', () => {
    const { session: s } = testSession({})
    const q = recallMemory(s, 'narration', { text: '', focus: ['周以宁的吹风机'] }).query
    expect([...q.present, ...q.mentioned]).toContain(ZHOU_ID)
  })
})

// ---------------------------------------------------------------------------------------------
// 章節：連續失敗累積超過 CHAPTER_MAX_RECORDS
// ---------------------------------------------------------------------------------------------

describe('邊界 M2：章節摘要連續失敗、累積超過 CHAPTER_MAX_RECORDS（45）', () => {
  it('章節摘要一直失敗：依退避送出（隔 2、4、8、8…輪），每次送出才有警告；成功時第一章只有第 1–45 輪；之後再補', async () => {
    expect(CHAPTER_MAX_RECORDS).toBe(3 * CHAPTER_TURNS)
    let ok = false
    const seen: number[] = []
    let s!: Session
    const { session, fake } = testSession(
      any({
        intent: '{"commands":[]}',
        narration: () => `第 ${s.state.turn} 輪的正文。`,
        extraction: () => JSON.stringify({ narrativeLine: `第${s.state.turn}輪`, characters: [ZHOU] }),
        summarization: (req: ChatRequest) => {
          if (!isChapter(req)) return '{}'
          seen.push(s.state.turn)
          return ok ? '{"text":"補上的一章","keyFacts":[]}' : '壞掉'
        },
      }),
    )
    s = session
    const warnedAt: number[] = []
    for (let t = 1; t <= 50; t++) {
      const r = await runTurn(s, '過日子')
      expect(r.turn).toBe(t)
      if (r.warnings.some((w) => w.startsWith('章節摘要失敗'))) warnedAt.push(t)
    }
    expect(chapters(s)).toEqual([])
    // 退避（ADR 0026）：連續第 1 次失敗隔 2 輪、第 2 次 4 輪、之後 8 輪；不在退避中的那一輪才送、才有警告
    const first = seen[0]!
    expect(first).toBeGreaterThanOrEqual(CHAPTER_TURNS)
    const sends = [0, 2, 6, 14, 22, 30].map((d) => first + d)
    expect(seen).toEqual(sends)
    expect(warnedAt).toEqual(sends)
    ok = true
    // 下一次送出（最後一次失敗之後 8 輪）成功
    const next = sends.at(-1)! + 8
    while (s.state.turn < next) await runTurn(s, '過日子')
    expect(seen).toEqual([...sends, next])
    expect(chapters(s).map((c) => [c.id, c.fromTurn, c.toTurn])).toEqual([['ch1', 1, 45]])
    // 送出的 prompt 只含 45 筆（第 46 輪的紀要不在）
    const last = fake.calls.filter((c) => (c.task as string) === 'summarization' && isChapter(c)).at(-1)!
    expect(last.user).toContain('第45輪')
    expect(last.user).not.toContain('第46輪')
    // 剩下第 46 輪以後的不到 15 筆、時間也沒跨一週：下一輪不到期
    const before = fake.calls.length
    await runTurn(s, '過日子')
    expect(fake.calls.slice(before).filter((c) => (c.task as string) === 'summarization' && isChapter(c))).toHaveLength(0)
    eachBranchReplays(s)
  }, 60000)
})

// ---------------------------------------------------------------------------------------------
// 知識切段的格式邊界
// ---------------------------------------------------------------------------------------------

const entry = (content: string, o: Partial<LoreEntry> = {}): LoreEntry => any({ id: 'e1', name: '測試條目', keys: ['觸發'], content, ...o })

describe('邊界 M2：chunkLore 的格式邊界', () => {
  it('只有一個標題行 → 一段（〈名稱〉＋標題）', () => {
    const cs = chunkLore(entry('# 只有標題'))
    expect(cs.map((c) => c.text)).toEqual(['〈測試條目〉\n# 只有標題'])
  })

  it('只有好幾個標題行與空行 → 每個非空行剛好出現一次、依原本順序', () => {
    const cs = chunkLore(entry('\n# 一\n\n## 二\n\n# 三\n'))
    const body = cs.map((c) => c.text.split('\n').slice(1).join('\n')).join('\n')
    expect(body.split('\n').filter((l) => l.trim())).toEqual(['# 一', '## 二', '# 三'])
  })

  it('CRLF 換行與 LF 一樣切', () => {
    const a = chunkLore(entry('# 標題\r\n內容一\r\n內容二'))
    const b = chunkLore(entry('# 標題\n內容一\n內容二'))
    expect(a.map((c) => c.text)).toEqual(b.map((c) => c.text))
  })

  it('一個字 → 一段；空白字元與全形空白 → 沒有片段', () => {
    expect(chunkLore(entry('字'))).toHaveLength(1)
    expect(chunkLore(entry(' \t\n\r\n'))).toEqual([])
  })

  it('片段 id 從 0 起連續；每段都帶條目的觸發詞', () => {
    const cs = chunkLore(entry(Array.from({ length: 6 }, (_, i) => `# 節${i}\n${'內'.repeat(500)}`).join('\n')))
    expect(cs.map((c) => c.id)).toEqual(cs.map((_, i) => `kn:e1#${i}`))
    for (const c of cs) expect(c.keys).toEqual(['觸發'])
  })
})

// ---------------------------------------------------------------------------------------------
// 舊存檔
// ---------------------------------------------------------------------------------------------

const oldNpc = (o: Record<string, unknown>): NpcState => any({ id: 'n1', name: '甲', age: 20, description: '', origin: 'narrative', ...o })

describe('邊界 M2：舊存檔的人物筆記 notes → facts（migrateNpc）', () => {
  it('notes 混了空白、數字、null、物件：只轉文字與數字，去頭尾空白，id 依轉換後的順序 fo1…', () => {
    const n = oldNpc({ notes: ['甲', '  ', 3, null, { x: 1 }, ' 乙 ', ''], lastSeenTurn: 7 })
    expect(migrateNpc(n)).toBe(true)
    expect(n.facts).toEqual([
      { id: 'fo1', text: '甲', turn: 7, importance: OLD_NOTE_IMPORTANCE },
      { id: 'fo2', text: '3', turn: 7, importance: OLD_NOTE_IMPORTANCE },
      { id: 'fo3', text: '乙', turn: 7, importance: OLD_NOTE_IMPORTANCE },
    ])
    expect('notes' in n).toBe(false)
  })

  it('notes 是空陣列、不是陣列、沒有 lastSeenTurn：facts 空、輪次 0', () => {
    const a = oldNpc({ notes: [] })
    const b = oldNpc({ notes: '一段文字' })
    const c = oldNpc({ notes: ['x'] })
    for (const n of [a, b, c]) expect(migrateNpc(n)).toBe(true)
    expect(a.facts).toEqual([])
    expect(b.facts).toEqual([])
    expect(c.facts[0]!.turn).toBe(0)
  })

  it('沒有 notes 也沒有 facts → facts 空；facts 與 notes 都有 → facts 不動、刪掉 notes；新格式 → 不動（回傳 false）；轉兩次 = 轉一次', () => {
    const none = oldNpc({})
    expect(migrateNpc(none)).toBe(true)
    expect(none.facts).toEqual([])
    const both = oldNpc({ facts: [{ id: 'f9', text: '新的', turn: 1, importance: 4 }], notes: ['舊的'] })
    expect(migrateNpc(both)).toBe(true)
    expect(both.facts.map((f) => f.text)).toEqual(['新的'])
    expect('notes' in both).toBe(false)
    expect(migrateNpc(both)).toBe(false)
    const st = { npcs: { a: oldNpc({ notes: ['一'] }) } }
    expect(migrateNpcNotes(st)).toBe(true)
    const once = structuredClone(st)
    expect(migrateNpcNotes(st)).toBe(false)
    expect(st).toEqual(once)
  })

  it('notes 超過 MERGE_AT 條（舊版沒有上限）：全部轉成事實（不截條數），下一輪送整理', () => {
    const n = oldNpc({ notes: Array.from({ length: 40 }, (_, i) => `舊筆記${i + 1}`) })
    migrateNpc(n)
    expect(n.facts).toHaveLength(40)
    expect(mergeDue({ npcs: { n1: n } } as any).map((x: any) => x.npc?.id ?? x.id ?? x)).toHaveLength(1)
  })

  it('M2-BND-15：舊存檔的 notes 有同樣的文字時，轉換後只留一條（INV-38「同樣文字的有效事實只記一次」）', () => {
    const n = oldNpc({ notes: ['欠房租', '欠房租', ' 欠房租 '] })
    migrateNpc(n)
    expect(n.facts.map((f) => f.text)).toEqual(['欠房租'])
  })
})

describe('邊界 M2：舊存檔的紀要沒有 importance', () => {
  async function played(n: number) {
    let s!: Session
    const { session } = testSession(
      any({
        intent: '{"commands":[]}',
        narration: () => `第 ${s.state.turn} 輪的正文，周以寧在客廳。`,
        extraction: () => JSON.stringify({ narrativeLine: `周以寧第${s.state.turn}輪借了吹風機`, characters: [ZHOU] }),
        summarization: '{}',
      }),
    )
    s = session
    for (let i = 0; i < n; i++) await runTurn(s, '和周以寧聊天')
    return s
  }

  it('沒有 importance 的紀要：打分當作預設（DEFAULT_IMPORTANCE 2 → 0.25），不是 NaN', async () => {
    const s = await played(4)
    for (const r of s.state.records) delete (r as any).importance
    const ranked = recallMemory(s, 'narration', { text: '吹風機' }).ranked.filter((x) => x.item.kind === 'record')
    expect(ranked.length).toBeGreaterThan(0)
    for (const x of ranked) {
      expect(x.parts.importance).toBe((DEFAULT_IMPORTANCE - 1) / 4)
      expect(Number.isFinite(x.score)).toBe(true)
      expect('importance' in x.item).toBe(false)
    }
  })

  it('沒有時間線、紀要沒有 importance、人物還是 notes 的舊存檔：讀得進來、繼續玩、每個分支都能重播、存讀檔一致', async () => {
    const s = await played(3)
    const data = JSON.parse(JSON.stringify(saveGame(s)))
    for (const r of data.state.records) delete r.importance
    for (const n of Object.values<any>(data.state.npcs)) {
      n.notes = (n.facts ?? []).map((f: any) => f.text).concat(['舊版的筆記'])
      delete n.facts
    }
    const loaded = createSession({ world: s.world, prompts: s.prompts, ai: s.ai, modules: [], state: data.state })
    for (const n of Object.values(loaded.state.npcs)) {
      expect('notes' in n).toBe(false)
      expect(n.facts.some((f) => f.text === '舊版的筆記' && f.importance === OLD_NOTE_IMPORTANCE)).toBe(true)
    }
    const r = await runTurn(loaded, '和周以寧聊天')
    expect(r.turn).toBe(4)
    expect(loaded.state.records.at(-1)!.importance).toBeDefined()
    expect(loaded.state.records.slice(0, 3).every((x) => x.importance === undefined)).toBe(true)
    eachBranchReplays(loaded)
    const again = JSON.parse(JSON.stringify(saveGame(loaded)))
    const re = createSession({ world: s.world, prompts: s.prompts, ai: s.ai, modules: [], state: again.state, timeline: again.timeline })
    expect(coreOf(re.state)).toEqual(coreOf(loaded.state))
  })
})
