// M2 收尾修正批 A（ADR 0025；使用者裁決 2026-12-17 第 2–5 點）的驗收測試：
// - 世界知識的觸發：掃描深度（預設 1、玩家可調 0–10、世界包值只當預設）；玩家輸入、回想線索、目前地點一律參與；
//   每一段依自己的內容算相關度（條目名稱不算，M2-BND-14）。
// - 相關度下限（RECALL_MIN_SCORE 0.35）與檢索紀錄的 low；釘選章節只受硬上限（M2-BND-13，另見 boundary/m2-memory）。
// - 章節涵蓋的紀要只在回想線索明確指到時才是候選（cueHits；M2-chapter 另有一局裡的測試）。
// - 審查 M-1（常駐條目「只給敘事」）、M-2（最新一輪不壓縮）；探針 P-7（prompt 順序）、P-9（人物分數）、P-10（裝填計入框）、
//   P-11（知識切段）；審查 S-6（進入模式的那一句只和同一個指令寫的事實比）。

import { describe, expect, it } from 'vitest'
import type { ChatRequest } from '../src/ai/types'
import type { TurnRecord } from '../src/core/types'
import type { GameModule, MemoryItem, RecallQuery } from '../src/kernel/types'
import { recordMemory } from '../src/modules/core'
import { MEMORY_ID } from '../src/modules/core/memory'
import { turnChanges, undoChange } from '../src/pipeline/changes'
import { scanTextFor } from '../src/pipeline/context'
import { aboveFloor, CUE_HIT, cueHits, ENTITY_SCORES, RECALL_MIN_SCORE, rankMemory, recallMemory } from '../src/pipeline/memory'
import { resolveCommands } from '../src/pipeline/resolve'
import { createSession, locationName, scanDepthOf, type Session } from '../src/pipeline/session'
import { runTurn, type TurnResult } from '../src/pipeline/turn'
import { estimateTokens } from '../src/prompts/packer'
import { energyFixture, sceneFixture } from '../src/testing/fixtures'
import { chunkLore } from '../src/world/knowledge'
import { loadWorld } from '../src/world/load'
import { appliesTo, clampScanDepth, DEFAULT_SCAN_DEPTH, NARRATOR_ONLY_NOTE, SCAN_DEPTH_MAX } from '../src/world/lore'
import type { LoreEntry } from '../src/world/types'
import { eachBranchReplays, testSession } from './helpers'

/* eslint-disable @typescript-eslint/no-explicit-any */
const any = (x: unknown) => x as any

const lore = (o: Partial<LoreEntry> & { id: string }): LoreEntry => any({ name: o.id, category: 'knowledge', keys: [], content: '', constant: false, enabled: true, order: 100, ...o })
const withLore = (entries: LoreEntry[], replies: Record<string, unknown> = {}, modules: GameModule[] = []) =>
  testSession(any({ intent: '{"commands":[]}', narration: '正文。', extraction: '{}', ...replies }), modules, { world: (w) => ({ ...w, lore: [...w.lore, ...entries] }) })
const knIds = (s: Session, text: string, focus: string[] = [], entry = 'tea') =>
  recallMemory(s, 'narration', { text, focus })
    .ranked.filter((r) => aboveFloor(r))
    .map((r) => r.item.id)
    .filter((id) => id.startsWith(`kn:${entry}#`))
    .sort()

/** 每節 6 行、每行約 40 字（一節自成一段） */
const sec = (title: string, word: string) => [`# ${title}`, ...Array.from({ length: 6 }, (_, i) => `${word}第${i}行：${word}${word}的說明，內容足夠長，${'描述'.repeat(10)}`)].join('\n')

describe('掃描深度（裁決 2：預設 1、玩家可調 0–10、世界包值只當預設）', () => {
  it('常數與夾值：不是有限的數字用預設，四捨五入，夾在 0–10', () => {
    expect([DEFAULT_SCAN_DEPTH, SCAN_DEPTH_MAX]).toEqual([1, 10])
    expect([undefined, null, '3', NaN, Infinity, -3, 0, 2.4, 2.6, 10, 11].map((v) => clampScanDepth(v))).toEqual([1, 1, 1, 1, 1, 0, 0, 2, 3, 10, 10])
    expect(clampScanDepth(undefined, 4)).toBe(4)
  })

  it('世界包：省略時 1；超出範圍的夾值並列出問題；魔都迷途的世界包是 1', () => {
    const base = { format: 'lic-world', version: 1, kind: 'base', meta: { id: 'w', name: 'w' }, setting: '', locations: [{ id: 'a', name: '甲地' }], characters: [], start: { locationId: 'a', time: 480, protagonist: { name: '主角', age: 20 } }, lore: [] }
    expect(loadWorld([base]).world.scanDepth).toBe(1)
    const far = loadWorld([{ ...base, scanDepth: 25 }])
    expect(far.world.scanDepth).toBe(10)
    expect(far.problems.some((p) => p.where.endsWith('scanDepth') && p.message.includes('0–10'))).toBe(true)
    expect(loadWorld([{ ...base, scanDepth: 3 }]).problems.filter((p) => p.where.endsWith('scanDepth'))).toEqual([])
    expect(testSession({}).session.world.scanDepth).toBe(1)
  })

  it('玩家設定（session.options.scanDepth）優先；省略時用世界包的值；0 不帶正文，玩家輸入與地點照樣在', async () => {
    const { session: s } = testSession({ intent: '{"commands":[]}', narration: '第一段正文。', extraction: '{}' })
    for (const body of ['茶館的老闆在擦杯子。', '雨停了。', '街上很安靜。']) {
      s.state.narrative.push(any({ turn: s.state.narrative.length + 1, playerInput: '走走', body }))
    }
    expect(scanDepthOf(s)).toBe(1)
    expect(scanTextFor(s, '我的話')).toContain('街上很安靜')
    expect(scanTextFor(s, '我的話')).not.toContain('雨停了')
    s.options.scanDepth = 3
    expect(scanTextFor(s, '我的話')).toContain('茶館的老闆')
    s.options.scanDepth = 0
    const zero = scanTextFor(s, '我的話')
    expect(zero).not.toContain('街上很安靜')
    expect(zero).toContain('我的話')
    expect(zero).toContain(locationName(s))
    s.options.scanDepth = 99
    expect(scanDepthOf(s)).toBe(10)
    // createSession 也可以給
    const s2 = createSession({ world: s.world, prompts: s.prompts, ai: s.ai, state: structuredClone(s.state), options: { scanDepth: 5 } })
    expect(scanDepthOf(s2)).toBe(5)
  })

  it('一局裡：兩輪前正文提到的關鍵字，預設（1 輪）不觸發；玩家調成 3 輪就觸發；0 輪不看正文；玩家輸入一律觸發', async () => {
    const entry = lore({ id: 'tea', name: '老茶館', keys: ['茶館'], content: [sec('概述', '城北'), sec('一', '紅茶')].join('\n') })
    let s!: Session
    const t = withLore([entry], { narration: () => (s.state.turn === 1 ? '路過一家茶館，門口掛著燈籠。' : '雨一直下。') })
    s = t.session
    await runTurn(s, '散步')
    await runTurn(s, '散步')
    const narrationMem = (r: TurnResult) => r.prompts.narration.pack.memory.map((u) => u.id)
    // 第 3 輪：預設只看第 2 輪的正文
    expect(narrationMem(await runTurn(s, '散步'))).not.toContain('kn:tea#0')
    // 第 4 輪：看第 1–3 輪
    s.options.scanDepth = 3
    expect(narrationMem(await runTurn(s, '散步'))).toContain('kn:tea#0')
    s.options.scanDepth = 0
    expect(narrationMem(await runTurn(s, '散步'))).not.toContain('kn:tea#0')
    expect(narrationMem(await runTurn(s, '去茶館坐坐'))).toContain('kn:tea#0')
    eachBranchReplays(s)
  })
})

describe('世界知識：每一段依自己的內容算相關度（裁決 2、M2-BND-14、探針 P-2）', () => {
  const content = [sec('概述', '城北'), sec('一', '紅茶'), sec('二', '綠茶'), sec('三', '烏龍'), sec('四', '普洱')].join('\n')

  it('第 0 段代表整個條目：被觸發就過下限；其餘的段要自己有命中（關鍵字、這一輪的話、回想線索、地點）', () => {
    const { session: s } = withLore([lore({ id: 'tea', name: '茶館', keys: ['茶館'], content })])
    expect(knIds(s, '去茶館')).toEqual(['kn:tea#0'])
    expect(knIds(s, '去茶館點烏龍')).toEqual(['kn:tea#0', 'kn:tea#3'])
    expect(knIds(s, '去茶館', ['上次喝的普洱'])).toEqual(['kn:tea#0', 'kn:tea#4'])
    // 條目名稱不算：名稱寫在每一段開頭，比對時不看（matchText）；沒有命中的段（相關度 0）不是候選
    const ranked = recallMemory(s, 'narration', { text: '去茶館' }).ranked
    const first = ranked.find((x) => x.item.id === 'kn:tea#0')!
    expect(first.item.text.startsWith('〈茶館〉\n')).toBe(true)
    expect(first.item.matchText?.startsWith('〈')).toBe(false)
    expect(ranked.some((x) => x.item.id === 'kn:tea#1')).toBe(false)
  })

  it('目前地點的名稱也算：寫到目前地點的那一段過下限（最多和關鍵字命中同一級）', () => {
    const { session: s } = withLore([])
    const here = locationName(s)
    const placeSec = ['# 二', ...Array.from({ length: 6 }, (_, i) => `${here}附近第${i}行：這一帶的說明，內容足夠長，${'描述'.repeat(10)}`)].join('\n')
    const { session: s2 } = withLore([lore({ id: 'tea', name: '茶館', keys: ['茶館'], content: [sec('概述', '城北'), sec('一', '紅茶'), placeSec, sec('三', '烏龍')].join('\n') })])
    expect(knIds(s2, '去茶館')).toEqual(['kn:tea#0', 'kn:tea#2'])
    const r = recallMemory(s2, 'narration', { text: '去茶館' }).ranked.find((x) => x.item.id === 'kn:tea#2')!
    expect(r.parts.relevance).toBeCloseTo(0.5, 10)
  })

  it('這一輪的話集中在某一段（例：港稅）→ 那一段過下限；散在每一段的詞不算', () => {
    const doc = [sec('概述', '城北'), ['# 規費', ...Array.from({ length: 6 }, (_, i) => `規費第${i}行：進港的船按噸位繳港稅，${'描述'.repeat(10)}`)].join('\n'), sec('燈塔', '燈塔')].join('\n')
    const { session: s } = withLore([lore({ id: 'tea', name: '港口', keys: ['碼頭'], content: doc })])
    expect(knIds(s, '我想去碼頭問問港稅怎麼算')).toEqual(['kn:tea#0', 'kn:tea#1'])
    // 「描述」每一段都有：分不出哪一段
    expect(knIds(s, '我想去碼頭看看描述')).toEqual(['kn:tea#0'])
  })
})

describe('相關度下限（裁決 4）與釘選（裁決 5）', () => {
  const probe: GameModule = {
    id: 'test.floor',
    name: '下限（測試）',
    tier: 'common',
    memory: [
      {
        id: 'items',
        collect: () => [
          { id: 'test.floor:weak', kind: 'note', text: '一件無關的小事', importance: 1 },
          { id: 'test.floor:strong', kind: 'note', text: '一件要記得的事', minRelevance: 1 },
          { id: 'test.floor:pinned', kind: 'note', text: '一律帶入的事', importance: 1, pinned: true },
        ],
      },
    ],
  } as unknown as GameModule

  it('RECALL_MIN_SCORE 0.35；不到下限的不載入、檢索紀錄記 low；釘選的不看下限', async () => {
    expect(RECALL_MIN_SCORE).toBe(0.35)
    const { session: s } = withLore([], {}, [probe])
    const r = await runTurn(s, '聊天')
    const ids = r.prompts.narration.pack.memory.map((u) => u.id)
    expect(ids).toContain('test.floor:strong')
    expect(ids).toContain('test.floor:pinned')
    expect(ids).not.toContain('test.floor:weak')
    const items = any(r.prompts.narration).recall.items as { id: string; status: string; score: number }[]
    const weak = items.find((x) => x.id === 'test.floor:weak')!
    expect(weak.status).toBe('low')
    expect(weak.score).toBeLessThan(RECALL_MIN_SCORE)
    expect(items.find((x) => x.id === 'test.floor:pinned')!.score).toBeLessThan(RECALL_MIN_SCORE)
    expect(items.find((x) => x.id === 'test.floor:pinned')!.status).toBe('included')
  })
})

describe('章節涵蓋的紀要：回想線索明確指到才是候選（裁決 3）', () => {
  it('cueHits：線索的關鍵詞至少一半（CUE_HIT）在文字裡才算指到', () => {
    expect(CUE_HIT).toBe(0.5)
    expect(cueHits('周以寧說房租欠了九千', ['房租欠了多少', '上週的飯局', '房租'])).toEqual(['房租欠了多少', '房租'])
    expect(cueHits('和小美吃飯', ['上週的飯局'])).toEqual([])
    // 一個字的線索：看正規化後的文字有沒有包含
    expect(cueHits('在海邊', ['海'])).toEqual(['海'])
    expect(cueHits('任何文字', [])).toEqual([])
  })

  it('onlyWhenCued 的段：沒有線索指到時不是候選（也不在檢索紀錄）；指到時照常打分', () => {
    const mod: GameModule = {
      id: 'test.cued',
      name: '只在指到時（測試）',
      tier: 'common',
      memory: [{ id: 'old', collect: () => [{ id: 'test.cued:a', kind: 'record', text: '主角和周以寧約好週末去海邊看日出', importance: 5, onlyWhenCued: true }] }],
    } as unknown as GameModule
    const { session: s } = withLore([], {}, [mod])
    const ids = (focus: string[]) => recallMemory(s, 'narration', { text: '去海邊看日出', focus }).ranked.map((x) => x.item.id)
    // 掃描文字提到也不算：只看回想線索
    expect(ids([])).not.toContain('test.cued:a')
    expect(ids(['海邊的燒烤攤'])).not.toContain('test.cued:a')
    expect(ids(['去海邊看日出'])).toContain('test.cued:a')
  })
})

describe('紀要的人物依角色分開（探針 P-9）', () => {
  const rec = (characters: TurnRecord['characters']): TurnRecord => any({ id: 'r1', turn: 1, time: 0, location: 'x', sceneMode: 'narrative', characters, facts: [], narrativeLine: '', text: '一件事', ownedEventIds: [], refRecordIds: [], status: 'final' })

  it('recordMemory：在場與遠端算 entities，只被提到的算 mentions；同一個人兩種角色時算 entities', () => {
    const m = recordMemory(
      rec([
        { id: 'a', name: '甲', role: 'present' },
        { id: 'b', name: '乙', role: 'mentioned' },
        { id: 'c', name: '丙', role: 'remote' },
        { id: 'a', name: '甲', role: 'mentioned' },
      ]),
    )
    expect(m.entities).toEqual(['a', 'c'])
    expect(m.mentions).toEqual(['b'])
    expect(recordMemory(rec([{ id: 'a', name: '甲', role: 'present' }])).mentions).toBeUndefined()
  })

  it('rankMemory：在場 × 在場 1（理由「在場」）；其中一邊只是提到 0.6、兩邊都是 0.36（理由「提到」）', () => {
    const q: RecallQuery = { task: 'narration', text: '', focus: [], turn: 1, time: 0, location: 'y', present: ['a'], mentioned: ['b'], names: { a: '甲', b: '乙' } }
    const item = (id: string, o: Partial<MemoryItem>): MemoryItem => ({ id, kind: 'record', text: id, time: 0, ...o })
    const by = Object.fromEntries(
      rankMemory([item('pp', { entities: ['a'] }), item('mp', { mentions: ['a'] }), item('pm', { entities: ['b'] }), item('mm', { mentions: ['b'] })], q).map((r) => [r.item.id, r]),
    )
    const { present: P, mentioned: M } = ENTITY_SCORES
    expect([by.pp!.parts.entity, by.mp!.parts.entity, by.pm!.parts.entity, by.mm!.parts.entity]).toEqual([P * P, M * P, P * M, M * M])
    expect(by.pp!.reasons).toContain('在場：甲')
    expect(by.mp!.reasons).toContain('提到：甲')
    expect(by.mp!.reasons.some((x) => x.startsWith('在場'))).toBe(false)
    expect(by.pm!.reasons).toContain('提到：乙')
  })
})

describe('prompt 的順序與預算（探針 P-7、P-10）', () => {
  const long = (t: number) => `第 ${t} 輪。` + '雨從傍晚一直下到現在，窗玻璃上的水痕慢慢往下爬。'.repeat(20)

  it('user：最近的正文 → 相關記憶與知識 → 狀態 → 這一輪的輸入（前面的部分在輪與輪之間比較少變，利於提示快取）', async () => {
    let s!: Session
    const t = testSession(any({ intent: '{"commands":[]}', narration: () => long(s.state.turn), extraction: JSON.stringify({ narrativeLine: '聊天', facts: ['周以寧的老家在海邊'] }) }))
    s = t.session
    await runTurn(s, '和周以寧聊天')
    const r = await runTurn(s, '問她老家在哪裡')
    const u = r.prompts.narration.user
    const at = (x: string) => u.indexOf(x)
    expect(r.prompts.narration.pack.recent.length).toBeGreaterThan(0)
    expect(at('【最近的正文】')).toBeGreaterThanOrEqual(0)
    expect(at('【最近的正文】')).toBeLessThan(at('【狀態】'))
    if (r.prompts.narration.pack.memory.length) {
      expect(at('【最近的正文】')).toBeLessThan(at('【相關記憶與知識】'))
      expect(at('【相關記憶與知識】')).toBeLessThan(at('【狀態】'))
    }
    expect(at('【狀態】')).toBeLessThan(at('問她老家在哪裡'))
  })

  it('裝填算進標題與分隔：整個 prompt 的估計不超過裝填的總數，總數不超過預算', async () => {
    let s!: Session
    const t = testSession(any({ intent: '{"commands":[]}', narration: () => long(s.state.turn), extraction: '{}' }))
    s = t.session
    const rs: TurnResult[] = []
    for (let i = 0; i < 6; i++) rs.push(await runTurn(s, '看雨'))
    for (const extra of [400, 900, 1700]) {
      const budget = rs.at(-1)!.prompts.narration.pack.protectedTokens + extra
      s.ai.config.contextBudget = budget
      const r = await runTurn(s, '看雨')
      const p = r.prompts.narration
      expect(estimateTokens(p.system) + estimateTokens(p.user), `extra ${extra}`).toBeLessThanOrEqual(p.pack.totalTokens)
      expect(p.pack.totalTokens, `extra ${extra}`).toBeLessThanOrEqual(budget)
    }
  })
})

describe('只給敘事的常駐條目（審查 M-1、INV-37）', () => {
  const secret = lore({ id: 'cellar', name: '地下室', constant: true, content: '地下室有一扇不對外開放的門。', audience: 'narrator', tasks: ['narration', 'intent', 'extraction'] } as any)

  it('appliesTo：narrator 的條目（常駐與觸發一樣）只送給 narration', () => {
    expect(appliesTo(secret, 'narration')).toBe(true)
    expect(appliesTo(secret, 'intent')).toBe(false)
    expect(appliesTo(secret, 'extraction')).toBe(false)
    expect(appliesTo({ ...secret, audience: undefined } as any, 'intent')).toBe(true)
  })

  it('一局裡：正文的 system 帶它、前面加上「主角不知道」的提示；意圖解析與萃取拿不到', async () => {
    const { session: s, fake } = withLore([secret])
    const r = await runTurn(s, '在家')
    expect(r.prompts.narration.system).toContain(`【地下室】\n${NARRATOR_ONLY_NOTE}\n地下室有一扇不對外開放的門。`)
    expect(r.prompts.intent!.system).not.toContain('不對外開放的門')
    for (const c of fake.calls.filter((x) => x.task !== 'narration')) expect(c.system + c.user, c.task).not.toContain('不對外開放的門')
  })
})

describe('最新一輪不壓縮（審查 M-2）', () => {
  it('第 15 輪新建的人物與事實撤銷之後，第 16 輪壓縮的第 1–15 輪章節沒有被撤銷的內容', async () => {
    let s!: Session
    const seen: string[] = []
    const t = testSession(
      any({
        intent: '{"commands":[]}',
        narration: () => `第 ${s.state.turn} 輪的正文。`,
        extraction: () =>
          s.state.turn === 15
            ? JSON.stringify({ narrativeLine: '有人上門借錢', characters: [{ new: true, name: '李四', age: 30, description: '樓下的鄰居', role: 'present' }], facts: ['李四欠主角一萬元'] })
            : JSON.stringify({ narrativeLine: `第${s.state.turn}輪` }),
        summarization: (req: ChatRequest) => {
          if (!req.user.includes('要壓縮的回合紀要')) return '{}'
          seen.push(req.user)
          return JSON.stringify({ text: '平靜的半個月。', keyFacts: [] })
        },
      }),
    )
    s = t.session
    for (let i = 0; i < 15; i++) await runTurn(s, '過日子')
    const chapters = () => ((s.state.modules[MEMORY_ID] as { chapters: any[] }).chapters ?? []) as any[]
    // 第 15 輪是最新一輪（還能撤銷）：不壓縮
    expect(chapters()).toEqual([])
    const li = Object.values(s.state.npcs).find((n) => n.name === '李四')!
    expect(li).toBeDefined()
    for (let guard = 0; guard < 5; guard++) {
      const c = turnChanges(s).find((x) => x.undoable && !x.undone && x.text.includes('李四'))
      if (!c) break
      expect(undoChange(s, c.eventId).ok).toBe(true)
    }
    expect(s.state.records.at(-1)!.text).not.toContain('李四')
    await runTurn(s, '過日子')
    expect(chapters().map((c) => [c.fromTurn, c.toTurn])).toEqual([[1, 15]])
    expect(seen).toHaveLength(1)
    expect(seen[0]).not.toContain('李四')
    expect(chapters()[0].characters).not.toContain(li.id)
    eachBranchReplays(s)
  })
})

describe('知識切段（探針 P-11）', () => {
  const items = Array.from({ length: 8 }, (_, i) => [`  - title: "第${i}篇"`, `    body: "${'內容'.repeat(60)}"`, '    tags: [甲, 乙]']).flat()
  const doc = ['# 內容庫', '# 結構: - title: [標題] | body: [內容]', 'library:', ...items].join('\n')

  it('不切在清單項目中間；接續段只補第一行標題（不重複「# 結構」）；內容（body）不含補上的標題', () => {
    const cs = chunkLore(lore({ id: 'lib', name: '筆記庫', content: doc }))
    expect(cs.length).toBeGreaterThanOrEqual(2)
    for (const c of cs) {
      const lines = c.text.split('\n').slice(1).filter((l) => !l.trimStart().startsWith('#'))
      // 每一段的內容從項目的開頭（或上一層的鍵）開始
      expect(lines[0], c.id).toMatch(/^(library:|  - title)/)
    }
    expect(cs.filter((c) => c.text.includes('# 結構'))).toHaveLength(1)
    const cont = cs[1]!
    expect(cont.text.split('\n')[1]).toBe('# 內容庫')
    expect(cont.body.includes('# 內容庫')).toBe(false)
    // 原文的每一個非空行依序出現在剛好一段（接續段補上的標題不算）
    const out = cs.flatMap((c, i) => c.text.split('\n').slice(i > 0 && c.text.split('\n')[1] === '# 內容庫' ? 2 : 1)).filter((l) => l.trim())
    expect(out).toEqual(doc.split('\n').filter((l) => l.trim()))
  })

  it('相鄰的標題行（中間只隔空行）是同一組：不會只有標題自成一段', () => {
    const cs = chunkLore(lore({ id: 'g', name: '組', content: ['# 一', '', '# 一之註解', '內容'.repeat(50)].join('\n') }))
    expect(cs).toHaveLength(1)
  })
})

describe('進入模式的那一句只和同一個指令寫的事實比（審查 S-6）', () => {
  let n = 0
  const cmd = (type: string) => ({ id: `system.${type}.${++n}`, type, params: {}, source: 'system' as const, tier: 2 as const })
  const mod: GameModule = {
    id: 'x.s6',
    name: 'S-6（測試）',
    tier: 'common',
    commands: [
      { type: 'gossip', tier: 2, description: '閒聊', label: '閒聊', params: {}, resolve: (_ctx: any, _c: any, out: any) => void out.facts.push('鄰居聊起上次的偶遇') },
      { type: 'meet', tier: 2, description: '碰面', label: '碰面', params: {}, resolve: (ctx: any) => ctx.scene.enter('test_encounter') },
      {
        type: 'meet_said',
        tier: 2,
        description: '碰面（自己寫了一句）',
        label: '碰面',
        params: {},
        resolve: (ctx: any, _c: any, out: any) => {
          ctx.scene.enter('test_encounter')
          out.facts.push('在樓梯間偶遇鄰居')
        },
      },
    ],
  } as unknown as GameModule

  it('別的指令剛好寫到模式名稱：照樣寫「開始：偶遇」', () => {
    const { session: s } = testSession({}, [energyFixture, sceneFixture, mod])
    const out = resolveCommands(s, [cmd('gossip'), cmd('meet')] as any)
    expect(s.state.scene?.mode).toBe('test_encounter')
    expect(out.facts).toContain('鄰居聊起上次的偶遇')
    expect(out.facts).toContain('開始：偶遇')
  })

  it('同一個指令自己寫了提到模式的一句：不重複寫「開始：偶遇」', () => {
    const { session: s } = testSession({}, [energyFixture, sceneFixture, mod])
    const out = resolveCommands(s, [cmd('meet_said')] as any)
    expect(out.facts).toContain('在樓梯間偶遇鄰居')
    expect(out.facts).not.toContain('開始：偶遇')
  })
})
