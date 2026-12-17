// 提示快取：以章節為界的最近正文、依穩定度重排、多層斷點、token 估算校正（ADR 0034；dev/bugs/2026-12-17-M2-WB-11.md）
// - 最近正文的窗：只帶最後一章的最後 RECENT_CHAPTER_OVERLAP 輪起的輪次（重疊，使用者決定）；窗只往後加，
//   放不下時從最舊的一端一次讓出 RECENT_SLIDE_TURNS 段（重疊的輪次也可以讓掉）；
//   窗的上限只用穩定的量算（狀態、輸入、記憶每輪變也不動）；窗的位置只看狀態（重生成、讀檔一樣）。
// - user 的順序：開頭區塊 → 固定的任務說明 → 前情摘要（釘選的章節）→〔斷點〕→ 最近的正文 →〔斷點〕→ 記憶 → 狀態 → 輸入 → 結尾。
// - userBlocks 最多兩個斷點；Anthropic 與 OpenAI 相容路徑的內容函式；estimateTokens 的校正。

import { describe, expect, it } from 'vitest'
import { anthropicUserContent } from '../src/ai/anthropic'
import { cacheBlocks, USER_CACHE_MARKS_MAX } from '../src/ai/cache'
import { openAIUserContent } from '../src/ai/openai'
import type { ChatRequest, UserBlock } from '../src/ai/types'
import { chaptersOf, MEMORY_ID } from '../src/modules/core/memory'
import { RECENT_CHAPTER_OVERLAP, recentFloor } from '../src/pipeline/context'
import { narrationPrompt } from '../src/pipeline/narrate'
import type { Session } from '../src/pipeline/session'
import { regenerateTurn, runTurn, type TurnResult } from '../src/pipeline/turn'
import { composePrompt, PINNED_TITLE, type ComposedPrompt } from '../src/prompts/compose'
import { defaultPromptSet } from '../src/prompts/defaults'
import { estimateTokens, packContext, RECENT_SLIDE_TURNS, RECENT_WINDOW_SHARE, type PackUnit, type PackPolicy } from '../src/prompts/packer'
import { saveAndLoad, testSession } from './helpers'

/* eslint-disable @typescript-eslint/no-explicit-any */
const any = (x: unknown) => x as any

// ---------------------------------------------------------------------------------------------
// 共用的小工具
// ---------------------------------------------------------------------------------------------

/** 到最後一個斷點為止的前段（快取會讀到的部分）；沒有斷點時 null */
function stablePrefix(blocks: UserBlock[] | undefined): string | null {
  if (!blocks) return null
  const at = blocks.map((b) => !!b.cache).lastIndexOf(true)
  return at < 0 ? null : blocks.slice(0, at + 1).map((b) => b.text).join('')
}

/** 到第一個斷點為止（開頭區塊＋固定的任務說明＋前情摘要） */
function firstLayer(blocks: UserBlock[] | undefined): string | null {
  if (!blocks) return null
  const at = blocks.findIndex((b) => b.cache)
  return at < 0 ? null : blocks.slice(0, at + 1).map((b) => b.text).join('')
}

/** 每一個區塊邊界的前綴（快取往回找得到的位置） */
const boundaries = (blocks: UserBlock[]) => blocks.map((_, k) => blocks.slice(0, k + 1).map((b) => b.text).join(''))

/** INV-41：接起來等於 user、每一塊都有字、斷點最多兩個 */
function checkBlocks(p: ComposedPrompt) {
  const b = p.userBlocks!
  expect(b.map((x) => x.text).join('')).toBe(p.user)
  for (const x of b) expect(x.text.trim()).not.toBe('')
  expect(b.filter((x) => x.cache).length).toBeGreaterThanOrEqual(1)
  expect(b.filter((x) => x.cache).length).toBeLessThanOrEqual(2)
}

/** 這一個正文 prompt 載入的最近正文是哪幾輪（正文裡寫著「（第 N 輪）」） */
const recentTurns = (p: ComposedPrompt) => p.pack.recent.map((u) => Number(/（第 (\d+) 輪）/.exec(u.text)?.[1]))

const BODY = (t: number, rep = 60) => `（第 ${t} 輪）` + '雨一直下，樓道裡有人拖著行李箱經過，周以寧在廚房煮麵。'.repeat(rep)

const isChapter = (req: ChatRequest) => req.user.includes('要壓縮的回合紀要')
function summarize(req: ChatRequest): string {
  if (!isChapter(req)) return '{}'
  const turns = [...req.user.matchAll(/第 (\d+) 輪〔/g)].map((m) => Number(m[1]))
  return JSON.stringify({ text: `第${Math.min(...turns)}到${Math.max(...turns)}輪：主角在合租房和周以寧過日子，雨一直下。`, keyFacts: ['周以寧在廚房煮麵'] })
}

/** 長局：每輪一段約 1500 字的正文，15 輪一章（第 16、31、46 輪的最後產生） */
function longGame(budget?: number, rep = 60) {
  let s!: Session
  const t = testSession(
    any({
      intent: '{"commands":[]}',
      narration: () => BODY(s.state.turn, rep),
      extraction: () => JSON.stringify({ narrativeLine: `第${s.state.turn}輪和周以寧聊天`, characters: [{ id: 'roommate_zhou', role: 'present' }] }),
      summarization: summarize,
    }),
  )
  s = t.session
  if (budget) s.ai.config.contextBudget = budget
  return { s, fake: t.fake }
}

async function play(s: Session, n: number): Promise<{ r: TurnResult; chapters: number }[]> {
  const out: { r: TurnResult; chapters: number }[] = []
  for (let i = 0; i < n; i++) {
    const r = await runTurn(s, `和周以寧聊天（${s.state.turn + 1}）`)
    out.push({ r, chapters: chaptersOf(s.state).length })
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// 1. 裝填：窗（packContext 的 window）
// ---------------------------------------------------------------------------------------------

/** tokens 固定的段 */
const unit = (id: string, tokens: number, category: 'memory' | 'recent' = 'recent', o: Partial<PackUnit> = {}): PackUnit => ({ id, category, text: `段${id}`, tokens, ...o })
/** 由新到舊的最近正文：r<m-1>（最新）…r0（最舊）。每段 10 */
const recentOf = (m: number, size = 10) => Array.from({ length: m }, (_, i) => unit(`r${m - 1 - i}`, size))
const policy = (budget: number, stable: number, o: Partial<PackPolicy> = {}): PackPolicy => ({
  budget,
  shares: { memory: 0.4, recent: 0.6 },
  window: { step: 5, share: 0.75, stable },
  ...o,
})
const ids = (xs: PackUnit[]) => xs.map((x) => x.id)

describe('窗：只往後加，放不下時從最舊的一端一次讓出 step 段（ADR 0034）', () => {
  it('放得下時全部載入；放不下時讓出 5、10……段（起點從最舊的一段起算），不是一段一段讓', () => {
    // 上限＝(budget − stable) × 0.75 ＝ (200 − 40) × 0.75 ＝ 120：12 段
    const fits = packContext([], [], recentOf(12), policy(200, 40))
    expect(fits.window).toEqual({ cap: 120, dropped: 0 })
    expect(ids(fits.recent)).toEqual(Array.from({ length: 12 }, (_, i) => `r${i}`))
    // 13 段：放不下 → 讓出 5 段（r0–r4），留 r5–r12
    const over = packContext([], [], recentOf(13), policy(200, 40))
    expect(over.window!.dropped).toBe(5)
    expect(ids(over.recent)[0]).toBe('r5')
    // 18 段：13 段（r5–r17）放不下 → 讓出 10 段，留 r10–r17
    const more = packContext([], [], recentOf(18), policy(200, 40))
    expect(more.window!.dropped).toBe(10)
    expect(ids(more.recent)[0]).toBe('r10')
  })

  it('INV-42：一段一段往後加：窗的起點只會往前跳 step 段，不會退回；沒跳的那幾輪都是上一輪的窗再多一段', () => {
    let prev: string[] = []
    let jumps = 0
    for (let m = 1; m <= 40; m++) {
      const r = packContext([], [], recentOf(m), policy(200, 40))
      const now = ids(r.recent)
      const start = Number(now[0]!.slice(1))
      const prevStart = prev.length ? Number(prev[0]!.slice(1)) : 0
      expect(start).toBeGreaterThanOrEqual(prevStart)
      if (start === prevStart) expect(now.slice(0, -1)).toEqual(prev)
      else {
        jumps++
        expect((start - prevStart) % RECENT_SLIDE_TURNS).toBe(0)
        expect(start % RECENT_SLIDE_TURNS).toBe(0)
      }
      prev = now
    }
    // 40 段、一次最多 12 段：跳了 6 次（每 5 輪一次），不是 28 次
    expect(jumps).toBe(6)
  })

  it('窗的上限只看穩定的量：保護類（狀態、輸入）與記憶每輪變，窗不動；穩定部分或釘選的章節變了，窗才變', () => {
    const recent = recentOf(12)
    const a = packContext(['字'.repeat(8)], [unit('m1', 5, 'memory')], recent, policy(300, 40))
    const b = packContext(['字'.repeat(40)], [unit('m1', 5, 'memory'), unit('m2', 30, 'memory'), unit('m3', 30, 'memory')], recent, policy(300, 40))
    expect(ids(a.recent)).toEqual(ids(b.recent))
    expect(a.window).toEqual(b.window)
    // 穩定部分變大：上限變小
    const c = packContext(['字'.repeat(8)], [], recent, policy(300, 160))
    expect(c.window!.cap).toBeLessThan(a.window!.cap)
    expect(c.window!.dropped).toBe(5)
    // 釘選的段算進穩定部分（章節約 15 輪才變）
    const pinned = packContext([], [unit('ch3', 80, 'memory', { pinned: true })], recent, policy(200, 40))
    expect(pinned.window!.cap).toBe((200 - 40 - 80) * 0.75)
    expect(ids(pinned.memory)).toEqual(['ch3'])
  })

  it('這一輪的狀態特別大、硬上限放不下窗時：照同樣的步子再讓，總量不超過預算', () => {
    // 上限 120（12 段都放得下），但保護類 100：硬上限剩 100
    const r = packContext(['a'.repeat(400)], [], recentOf(12), policy(200, 40))
    expect(r.protectedTokens).toBe(100)
    expect(r.recent.length).toBe(7)
    expect(r.totalTokens).toBeLessThanOrEqual(200)
    // 連最新一段都放不下：照舊警告
    const none = packContext(['a'.repeat(800)], [], recentOf(3), policy(200, 40))
    expect(none.recent).toEqual([])
    expect(none.warnings).toContain('最新一段正文超過可用預算，未能載入')
  })

  it('釘選的段在最新一段之後、其餘最近正文之前裝；其餘記憶只拿剩下的（窗不回流給記憶以外）', () => {
    const memory = [unit('m1', 30, 'memory'), unit('ch2', 20, 'memory', { pinned: true }), unit('m2', 30, 'memory')]
    const r = packContext([], memory, recentOf(6), policy(200, 40))
    expect(ids(r.memory).slice(0, 1)).toEqual(['ch2'])
    expect(ids(r.recent)).toHaveLength(6)
    // 釘選的不論在 memory 的哪裡都先裝
    expect(r.memory.filter((u) => u.pinned)).toHaveLength(1)
    expect(r.totalTokens).toBeLessThanOrEqual(200)
  })

  it('任何預算下：總量不超過預算；窗是最新的連續幾段', () => {
    const memory = [unit('ch1', 15, 'memory', { pinned: true }), ...Array.from({ length: 10 }, (_, i) => unit(`m${i}`, (i * 7) % 13 + 1, 'memory'))]
    for (let budget = 0; budget <= 300; budget += 3) {
      for (const stable of [0, 20, 60]) {
        const r = packContext(['字'.repeat(stable / 2)], memory, recentOf(20, 7), policy(budget, stable))
        expect(r.totalTokens).toBeLessThanOrEqual(Math.max(budget, r.protectedTokens))
        const order = r.recent.map((x) => Number(x.id.slice(1)))
        expect(order).toEqual(order.map((_, i) => 20 - order.length + i))
      }
    }
  })
})

// ---------------------------------------------------------------------------------------------
// 2. user 的順序與斷點（composePrompt）
// ---------------------------------------------------------------------------------------------

describe('user 依穩定度排：開頭區塊 → 固定的任務說明 → 前情摘要 →〔斷點〕→ 最近的正文 →〔斷點〕→ 記憶 → 狀態 → 輸入', () => {
  const nar = (n: number): PackUnit => ({ id: `nar:${n}`, category: 'recent', text: `第${n}輪的正文。`, covers: [`turn:${n}`] })
  const ch = (n: number): PackUnit => ({ id: `ch:ch${n}`, category: 'memory', text: `〈第 ${n} 章〉摘要 ${n}`, pinned: true, kind: 'chapter' })
  function compose(o: { head?: string; lead?: boolean; window?: boolean; recent?: PackUnit[]; recentTotal?: number } = {}) {
    const set = defaultPromptSet()
    if (o.head) set.blocks.push({ id: 'h', name: '開頭', text: o.head, on: true, position: 'user_start', tasks: ['narration'] })
    return composePrompt({
      task: 'narration',
      set,
      vars: {},
      setting: [],
      ...(o.lead ? { lead: [{ id: 'l', title: '固定的說明', text: '每輪都一樣的任務說明' }] } : {}),
      state: [{ id: 'st', title: '狀態', text: '現在的狀態' }],
      // 依分數排：釘選的排最前面、新的先（rankMemory 的順序）
      memory: [ch(3), ch(2), { id: 'rec:9', category: 'memory', text: '一段記憶', kind: 'record', score: 0.5 }],
      recent: o.recent ?? [nar(3), nar(2), nar(1)],
      ...(o.window ? { recentWindow: true } : {}),
      ...(o.recentTotal !== undefined ? { recentTotal: o.recentTotal } : {}),
      input: [{ id: 'in', title: '玩家輸入', text: '我出門' }],
      budget: 60000,
    })
  }

  it('INV-40：順序：前情摘要（依時間由舊到新）在最近的正文前面，其餘記憶在最近的正文後面', () => {
    const p = compose({ head: '玩家的開頭區塊', lead: true, window: true })
    const at = (x: string) => p.user.indexOf(x)
    expect(at('玩家的開頭區塊')).toBe(0)
    expect(at('【固定的說明】')).toBeGreaterThan(at('玩家的開頭區塊'))
    expect(at(`【${PINNED_TITLE}】`)).toBeGreaterThan(at('【固定的說明】'))
    expect(at('【最近的正文】')).toBeGreaterThan(at(`【${PINNED_TITLE}】`))
    expect(at('【相關記憶與知識】')).toBeGreaterThan(at('【最近的正文】'))
    expect(at('【狀態】')).toBeGreaterThan(at('【相關記憶與知識】'))
    expect(at('【玩家輸入】')).toBeGreaterThan(at('【狀態】'))
    // 前情摘要：第 2 章在第 3 章前面；章節不在「相關記憶與知識」裡
    expect(at('摘要 2')).toBeLessThan(at('摘要 3'))
    expect(p.user.slice(at('【相關記憶與知識】'))).not.toContain('摘要')
    expect(p.user.slice(at('【相關記憶與知識】'))).toContain('一段記憶')
  })

  it('INV-41：斷點：第一層（開頭區塊＋說明＋前情摘要）一塊、最近正文一輪一塊（最後一輪標斷點）、其餘一塊；接起來等於 user', () => {
    const p = compose({ head: '玩家的開頭區塊', lead: true, window: true })
    checkBlocks(p)
    const b = p.userBlocks!
    expect(b).toHaveLength(5)
    expect(b.map((x) => !!x.cache)).toEqual([true, false, false, true, false])
    expect(b[0]!.text.endsWith('摘要 3')).toBe(true)
    expect(b[1]!.text).toBe('\n\n【最近的正文】\n第1輪的正文。')
    expect(b[3]!.text).toBe('\n\n---\n\n第3輪的正文。')
    expect(b[4]!.text.startsWith('\n\n【相關記憶與知識】')).toBe(true)
  })

  it('用窗的正文：窗讓出幾段（沒有全部載入）也標最近正文的斷點；沒用窗、沒有全部載入時只標第一層', () => {
    const windowed = compose({ window: true })
    expect(windowed.userBlocks!.filter((x) => x.cache)).toHaveLength(2)
    const sliding = compose({ recent: [nar(3), nar(2)], recentTotal: 5 })
    checkBlocks(sliding)
    expect(sliding.userBlocks!.filter((x) => x.cache)).toHaveLength(1)
    expect(sliding.userBlocks![0]!.text.endsWith('摘要 3')).toBe(true)
  })

  it('沒有章節、沒有開頭區塊與說明：只有最近正文一層；什麼都沒有時不切', () => {
    const set = defaultPromptSet()
    const base = { task: 'narration' as const, set, vars: {}, setting: [], state: [{ id: 'st', title: '狀態', text: '現在' }], input: [{ id: 'in', title: '輸入', text: '我出門' }], budget: 60000 }
    const only = composePrompt({ ...base, memory: [], recent: [nar(2), nar(1)], recentWindow: true })
    checkBlocks(only)
    expect(only.userBlocks!.filter((x) => x.cache)).toHaveLength(1)
    expect(only.userBlocks![0]!.text.startsWith('【最近的正文】')).toBe(true)
    expect(composePrompt({ ...base, memory: [], recent: [] }).userBlocks).toBeUndefined()
  })

  it('INV-40：前情摘要的框算進預算：整個 prompt 的估計不超過裝填的總數，總數不超過預算', () => {
    for (const budget of [400, 600, 900, 2000]) {
      const set = defaultPromptSet()
      const p = composePrompt({
        task: 'narration',
        set,
        vars: {},
        setting: [],
        lead: [{ id: 'l', title: '說明', text: '固定'.repeat(20) }],
        state: [{ id: 'st', title: '狀態', text: '現在的狀態' }],
        memory: [ch(3), ch(2), { id: 'rec:9', category: 'memory', text: '一段記憶'.repeat(10) }],
        recent: Array.from({ length: 10 }, (_, i) => ({ ...nar(10 - i), text: `第${10 - i}輪。`.repeat(15) })),
        recentWindow: true,
        input: [{ id: 'in', title: '玩家輸入', text: '我出門' }],
        budget,
      })
      if (p.pack.protectedTokens > budget) continue
      expect(estimateTokens(p.system) + estimateTokens(p.user), `budget ${budget}`).toBeLessThanOrEqual(p.pack.totalTokens)
      expect(p.pack.totalTokens).toBeLessThanOrEqual(budget)
    }
  })
})

// ---------------------------------------------------------------------------------------------
// 3. 長局：第 30 輪之後，連續多輪的 user 前段不變
// ---------------------------------------------------------------------------------------------

describe('長局模擬：章節為界的窗讓正文的前段每輪命中（ADR 0034、M2-WB-11）', () => {
  it('INV-42：預設預算（60000）：第 30 輪之後，前段只在產生新的一章的下一輪換；其餘每一輪，上一輪的前段都是這一輪的前綴、而且在區塊邊界上', { timeout: 120_000 }, async () => {
    const { s } = longGame()
    const turns = await play(s, 48)
    // 章節：第 16 輪最後壓縮 1–15、第 31 輪最後壓縮 16–30、第 46 輪最後壓縮 31–45
    expect(chaptersOf(s.state).map((c) => [c.fromTurn, c.toTurn])).toEqual([[1, 15], [16, 30], [31, 45]])
    let hits = 0
    let misses = 0
    for (let t = 30; t < 48; t++) {
      const prev = turns[t - 1]!.r.prompts.narration
      const next = turns[t]!.r.prompts.narration
      checkBlocks(prev)
      checkBlocks(next)
      const prefix = stablePrefix(prev.userBlocks)!
      // 上一輪的最後產生了章節：這一輪前段換掉（章節接手）；其他每一輪都命中
      const chapterBetween = turns[t - 1]!.chapters !== (turns[t - 2]?.chapters ?? 0)
      if (chapterBetween) {
        misses++
        expect(next.user.startsWith(prefix)).toBe(false)
      } else {
        hits++
        expect(next.user.startsWith(prefix), `第 ${t + 1} 輪`).toBe(true)
        expect(boundaries(next.userBlocks!)).toContain(prefix)
        // 第一層（前情摘要）一章之內都一樣
        expect(firstLayer(next.userBlocks)).toBe(firstLayer(prev.userBlocks))
      }
      // 窗沒有讓出（預算夠一整章）
      expect(next.pack.window!.dropped).toBe(0)
    }
    // 第 31、46 輪最後產生章節：第 32、47 輪換前段（2 次），其餘 16 次命中
    expect(misses).toBe(2)
    expect(hits).toBe(16)
    // 窗：只帶最後一章的最後 3 輪（重疊）起的輪次，最新一輪一定在
    const last = turns.at(-1)!.r.prompts.narration
    expect(recentFloor(s)).toBe(45 - RECENT_CHAPTER_OVERLAP)
    expect(recentTurns(last)).toEqual([43, 44, 45, 46, 47])
    expect(last.user).toContain(`【${PINNED_TITLE}】`)
    // 章節產生後的下一輪（第 32、47 輪）：從章節的最後 3 輪帶起；一章之內最多 18 輪，預設預算放得下（不讓）
    expect(recentTurns(turns[31]!.r.prompts.narration)).toEqual([28, 29, 30, 31])
    expect(recentTurns(turns[46]!.r.prompts.narration)).toEqual([43, 44, 45, 46])
    expect(recentTurns(turns[45]!.r.prompts.narration)).toEqual(Array.from({ length: 18 }, (_, i) => 28 + i))
    // 預算守得住
    for (const { r } of turns) expect(r.prompts.narration.pack.totalTokens).toBeLessThanOrEqual(60000)
  })

  it('INV-42：預算不夠一章：窗一次讓出 5 輪；讓出的那一輪前情摘要那一層照樣命中，之後幾輪又每輪命中', { timeout: 120_000 }, async () => {
    const { s } = longGame(22000)
    const turns = await play(s, 48)
    let slides = 0
    let chaptersSeen = 0
    for (let t = 30; t < 48; t++) {
      const prev = turns[t - 1]!.r.prompts.narration
      const next = turns[t]!.r.prompts.narration
      expect(next.pack.totalTokens).toBeLessThanOrEqual(22000)
      const a = recentTurns(prev)
      const b = recentTurns(next)
      const chapterBetween = turns[t - 1]!.chapters !== (turns[t - 2]?.chapters ?? 0)
      if (chapterBetween) {
        chaptersSeen++
        continue
      }
      if (a[0] === b[0]) {
        // 只往後加：上一輪的窗再多一輪
        expect(b.slice(0, -1)).toEqual(a)
        expect(next.user.startsWith(stablePrefix(prev.userBlocks)!), `第 ${t + 1} 輪`).toBe(true)
      } else {
        // 讓出：起點一次往前 5 輪；前情摘要那一層照樣是前綴
        slides++
        expect(b[0]! - a[0]!).toBe(RECENT_SLIDE_TURNS)
        expect(next.user.startsWith(firstLayer(prev.userBlocks)!)).toBe(true)
        expect(boundaries(next.userBlocks!)).toContain(firstLayer(prev.userBlocks))
      }
    }
    expect(chaptersSeen).toBe(2)
    // 有讓出，但不是每輪：18 輪裡最多幾次
    expect(slides).toBeGreaterThan(0)
    expect(slides).toBeLessThanOrEqual(4)
    // 讓出時重疊的輪次也讓掉：這一輪之前最後一章涵蓋到第 k 輪（起點 k − 3），窗卻從 k 以後才開始
    const overlapDropped = turns.filter(({ r }, i) => {
      const k = 15 * (turns[i - 1]?.chapters ?? 0)
      const p = r.prompts.narration
      return k > 0 && p.pack.window!.dropped >= RECENT_CHAPTER_OVERLAP && recentTurns(p)[0]! > k
    })
    expect(overlapDropped.length).toBeGreaterThan(0)
    for (const { r } of overlapDropped) expect(r.prompts.narration.pack.window!.dropped % RECENT_SLIDE_TURNS).toBe(0)
  })

  it('INV-42：窗的位置只看狀態：重生成正文、存讀檔之後，正文的 prompt 和原本一字不差', { timeout: 120_000 }, async () => {
    const { s } = longGame()
    const turns = await play(s, 34)
    const original = turns.at(-1)!.r.prompts.narration
    // 重生成第 34 輪：判定不變，正文的 prompt 一樣（快取照樣命中）
    const again = await regenerateTurn(s)
    expect(again.prompts.narration.user).toBe(original.user)
    expect(again.prompts.narration.userBlocks).toEqual(original.userBlocks)
    // 存讀檔：下一輪的正文 prompt 一樣
    const loaded = saveAndLoad(s)
    const brief = again.brief
    const a = narrationPrompt(s, '下一輪', brief, '下一輪')
    const b = narrationPrompt(loaded, '下一輪', brief, '下一輪')
    expect(b.user).toBe(a.user)
    expect(b.userBlocks).toEqual(a.userBlocks)
    expect(recentFloor(loaded)).toBe(30 - RECENT_CHAPTER_OVERLAP)
  })

  it('章節產生之後：它涵蓋的輪次除了最後 3 輪（重疊）一次讓出，之後只往後加', async () => {
    const { s } = longGame(undefined, 4)
    const turns = await play(s, 18)
    // 第 16 輪最後壓縮第 1–15 輪：第 17 輪的正文帶第 13–16 輪（第 13–15 輪是重疊，同時也在章節摘要裡）
    expect(turns[15]!.r.prompts.narration.pack.recent).toHaveLength(15)
    const p17 = turns[16]!.r.prompts.narration
    expect(recentTurns(p17)).toEqual([13, 14, 15, 16])
    expect(p17.user).toContain(`【${PINNED_TITLE}】\n〈第 1–15 輪的摘要`)
    // 被章節涵蓋的紀要不重複（只有線索明確指到時才回來）；重疊那幾輪的紀要被它們的正文蓋掉
    expect(p17.pack.memory.filter((u) => u.kind === 'record')).toEqual([])
    // 一章之內只往後加：第 18 輪同一個起點、多一輪，上一輪的前段是前綴
    const p18 = turns[17]!.r.prompts.narration
    expect(recentTurns(p18)).toEqual([13, 14, 15, 16, 17])
    expect(p18.user.startsWith(stablePrefix(p17.userBlocks)!)).toBe(true)
  })
})

// ---------------------------------------------------------------------------------------------
// 3b. 章節的重疊（使用者決定：最近正文保留章節的最後 3 輪）：回想不重複送同一筆紀要
// ---------------------------------------------------------------------------------------------

describe('章節的重疊：最近正文保留章節最後 RECENT_CHAPTER_OVERLAP 輪的原文（ADR 0034 §5）', () => {
  /** 只有 chapters 的狀態 */
  const withChapters = (...to: number[]) =>
    any({ state: { modules: { [MEMORY_ID]: { chapters: to.map((n, i) => ({ id: `ch${i + 1}`, fromTurn: i ? to[i - 1]! + 1 : 1, toTurn: n })) } } } })

  it('recentFloor＝最後一章的 toTurn − 3（不小於 0）；沒有章節時 0', () => {
    expect(RECENT_CHAPTER_OVERLAP).toBe(3)
    expect(recentFloor(withChapters())).toBe(0)
    expect(recentFloor(withChapters(15))).toBe(12)
    expect(recentFloor(withChapters(15, 30))).toBe(27)
    // 很短的一章（跨週、至少 3 筆）：重疊可以落到上一章裡，照樣只看最後一章
    expect(recentFloor(withChapters(15, 18))).toBe(15)
    expect(recentFloor(withChapters(2))).toBe(0)
  })

  /** 有記號的紀要：第 5 輪（章節涵蓋、不在最近正文）、第 14 輪（章節涵蓋、在重疊裡）、第 19 輪（章節沒涵蓋、在最近正文裡） */
  const MARK: Record<number, string> = {
    5: '主角去便利店買了一把透明雨傘',
    14: '主角在頂樓晾床單時遇到房東',
    19: '主角在洗衣房撿到一隻珍珠耳環',
  }
  const CUE: Record<number, string> = { 5: '便利店買的透明雨傘', 14: '頂樓晾床單遇到房東', 19: '洗衣房撿到的珍珠耳環' }
  function markedGame(cues: (turn: number) => number[]) {
    let s!: Session
    const t = testSession(
      any({
        intent: () => JSON.stringify({ commands: [], recall: cues(s.state.turn).map((n) => CUE[n]) }),
        narration: () => BODY(s.state.turn),
        extraction: () => JSON.stringify({ narrativeLine: MARK[s.state.turn] ?? `第${s.state.turn}輪和周以寧聊天`, characters: [{ id: 'roommate_zhou', role: 'present' }] }),
        summarization: summarize,
      }),
    )
    s = t.session
    return s
  }
  type Item = { id: string; status: string }
  const statusOf = (p: ComposedPrompt, id: string) => (any(p).recall.items as Item[]).find((x) => x.id === id)?.status
  /** 同一筆紀要的文字在 user 裡出現幾次 */
  const times = (p: ComposedPrompt, text: string) => p.user.split(text).length - 1

  it('重疊的輪次：回想線索指到它的紀要時，被那一輪的正文蓋掉（covered），不重複送；章節涵蓋、不在正文裡的照常帶', { timeout: 60_000 }, async () => {
    const s = markedGame((turn) => (turn === 17 ? [5, 14] : []))
    const turns = await play(s, 17)
    const p = turns[16]!.r.prompts.narration
    expect(recentTurns(p)).toEqual([13, 14, 15, 16])
    // 第 14 輪：章節涵蓋（只在線索指到時是候選）而且在重疊裡 → 被正文蓋掉
    expect(statusOf(p, 'rec:rec14')).toBe('covered')
    expect(p.pack.covered).toContain('rec:rec14')
    expect(p.pack.memory.map((u) => u.id)).not.toContain('rec:rec14')
    expect(times(p, MARK[14]!)).toBe(0)
    // 第 5 輪：章節涵蓋、不在最近正文 → 線索指到時帶入，只一次
    expect(statusOf(p, 'rec:rec5')).toBe('included')
    expect(times(p, MARK[5]!)).toBe(1)
    // 沒有線索的重疊輪次（第 13、15 輪）：不是候選
    expect(statusOf(p, 'rec:rec13')).toBeUndefined()
    expect(statusOf(p, 'rec:rec15')).toBeUndefined()
  })

  it('預算不夠、窗讓掉重疊的輪次時：那幾輪的紀要在線索指到時回來（只一次）；還在窗裡的照樣被正文蓋掉', { timeout: 60_000 }, async () => {
    const s = markedGame((turn) => (turn === 22 ? [14, 19] : []))
    const turns = await play(s, 21)
    // 上限只放得下約 6 輪：第 22 輪可以載入第 13–21 輪（9 段）→ 讓出 5 段（第 13–17 輪，含重疊的 13–15）
    // 上限＝(預算 − 穩定部分 − 章節) × 0.75：從上一輪的上限反推穩定部分與章節，把上限調成約 6.5 段
    const last = turns.at(-1)!.r.prompts.narration
    const fixed = s.ai.config.contextBudget - last.pack.window!.cap / RECENT_WINDOW_SHARE
    s.ai.config.contextBudget = Math.floor(fixed + (estimateTokens(last.pack.recent.at(-1)!.text) * 6.5) / RECENT_WINDOW_SHARE)
    const p = (await play(s, 1))[0]!.r.prompts.narration
    expect(recentFloor(s)).toBe(12)
    expect(p.pack.window!.dropped).toBe(RECENT_SLIDE_TURNS)
    expect(recentTurns(p)).toEqual([18, 19, 20, 21])
    // 第 14 輪：重疊被讓掉了，線索指到 → 紀要帶入，只一次
    expect(statusOf(p, 'rec:rec14')).toBe('included')
    expect(times(p, MARK[14]!)).toBe(1)
    // 第 19 輪：還在窗裡 → 被正文蓋掉
    expect(statusOf(p, 'rec:rec19')).toBe('covered')
    expect(times(p, MARK[19]!)).toBe(0)
    expect(p.pack.totalTokens).toBeLessThanOrEqual(s.ai.config.contextBudget)
  })
})

// ---------------------------------------------------------------------------------------------
// 4. 意圖解析與萃取：固定的任務說明在前面、標斷點
// ---------------------------------------------------------------------------------------------

describe('意圖解析與萃取：同一局幾乎不變的說明集中在 user 開頭、標斷點（ADR 0034）', () => {
  it('意圖解析：可用指令在最前面一塊、標斷點；連續幾輪一字不差', async () => {
    const { s, fake } = longGame(undefined, 4)
    await play(s, 4)
    const intents = fake.calls.filter((c) => c.task === 'intent')
    const layers = intents.map((c) => firstLayer(c.userBlocks))
    for (const l of layers) {
      expect(l!.startsWith('【可用指令】')).toBe(true)
      expect(l).toBe(layers[0])
    }
    // 最近正文還沒滑動時（≤ 2 輪）最近正文也標；之後只有可用指令
    expect(intents[1]!.userBlocks!.filter((x) => x.cache)).toHaveLength(2)
    expect(intents[3]!.userBlocks!.filter((x) => x.cache)).toHaveLength(1)
  })

  it('萃取：要記錄的各段（不含名單）在最前面一塊、標斷點；名單在輸入；連續幾輪一字不差。拆成三個請求時各自一樣', async () => {
    const { s, fake } = longGame(undefined, 4)
    await play(s, 3)
    const ex = fake.calls.filter((c) => c.task === 'extraction')
    const layers = ex.map((c) => firstLayer(c.userBlocks))
    expect(layers[0]!.startsWith('【要記錄：時空】')).toBe(true)
    expect(layers[0]).toContain('【要記錄：角色】')
    expect(layers[0]).toContain('【要記錄：事件與狀態】')
    expect(layers[0]).not.toContain('已知的地點')
    for (const l of layers) expect(l).toBe(layers[0])
    expect(ex[0]!.user).toContain('【已知名單】\n已知的地點（名單上的寫 id）：')
    // 斷點之前（system＋固定說明）夠長：Claude 5 世代的最小快取長度 512 token 以上
    expect(estimateTokens(ex[0]!.system) + estimateTokens(layers[0]!)).toBeGreaterThan(2000)
    s.ai.config.extractionSplit = true
    await play(s, 2)
    const split = fake.calls.filter((c) => c.task === 'extraction').slice(ex.length)
    expect(split).toHaveLength(6)
    for (const seg of ['時空', '角色', '事件與狀態']) {
      const same = split.filter((c) => firstLayer(c.userBlocks)!.startsWith(`【要記錄：${seg}】`))
      expect(same).toHaveLength(2)
      expect(firstLayer(same[0]!.userBlocks)).toBe(firstLayer(same[1]!.userBlocks))
    }
  })
})

// ---------------------------------------------------------------------------------------------
// 5. 服務的內容：Anthropic、OpenAI 相容
// ---------------------------------------------------------------------------------------------

describe('斷點送給服務：Anthropic 與 OpenAI 相容（ADR 0034）', () => {
  const req = { user: 'abc', userBlocks: [{ text: 'a', cache: true }, { text: 'b', cache: true }, { text: 'c' }] }

  it('cacheBlocks：接起來不等於 user、有空白的一塊時 null；標太多時留最後 max 個', () => {
    expect(cacheBlocks({ user: 'abcd', userBlocks: req.userBlocks })).toBeNull()
    expect(cacheBlocks({ user: 'a c', userBlocks: [{ text: 'a', cache: true }, { text: ' ' }, { text: 'c' }] })).toBeNull()
    expect(cacheBlocks({ user: 'abc' })).toBeNull()
    expect(cacheBlocks(req, 1)!.map((x) => x.mark)).toEqual([false, true, false])
    expect(USER_CACHE_MARKS_MAX).toBe(3)
  })

  it('anthropicUserContent：兩個斷點都送 cache_control', () => {
    const c = anthropicUserContent(req) as { text: string; cache_control?: unknown }[]
    expect(c.map((x) => x.cache_control ?? null)).toEqual([{ type: 'ephemeral' }, { type: 'ephemeral' }, null])
  })

  it('openAIUserContent：這個來源不標（null）送原本的字串；要標時送 text 區塊陣列，cache_control 照來源的設定（TTL）', () => {
    expect(openAIUserContent(req, null)).toBe('abc')
    const parts = openAIUserContent(req, {}) as { type: string; text: string; cache_control?: unknown }[]
    expect(parts).toEqual([
      { type: 'text', text: 'a', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'b', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'c' },
    ])
    const hour = openAIUserContent(req, { ttl: '1h' }) as { cache_control?: unknown }[]
    expect(hour[0]!.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' })
    // 只認最後一個斷點的服務（OpenRouter 上的 Gemini）可以只標最後一個
    const last = openAIUserContent(req, {}, 1) as { cache_control?: unknown }[]
    expect(last.map((x) => !!x.cache_control)).toEqual([false, true, false])
    // 對不上時照原本送
    expect(openAIUserContent({ user: 'abcd', userBlocks: req.userBlocks }, {})).toBe('abcd')
  })

  it('一局裡的正文請求：OpenAI 相容的區塊接起來等於 user', async () => {
    const { s } = longGame(undefined, 4)
    const turns = await play(s, 3)
    const p = turns.at(-1)!.r.prompts.narration
    const parts = openAIUserContent(p, {}) as { text: string; cache_control?: unknown }[]
    expect(parts.map((x) => x.text).join('')).toBe(p.user)
    expect(parts.filter((x) => x.cache_control).length).toBeGreaterThanOrEqual(1)
  })
})

// ---------------------------------------------------------------------------------------------
// 6. token 估算的校正
// ---------------------------------------------------------------------------------------------

describe('estimateTokens 的校正（ADR 0034）：接近 Anthropic 的實際用量', () => {
  // 白箱長局（ui/tests/e2e/.out/whitebox-m2/L.json）：正文 user 的中日韓字數、其他字數、實際 token（扣掉 system 5006）
  const DATA = [
    { name: 'L10 正文 user', cjk: 17073, other: 853, actual: 21928 },
    { name: 'L29 正文 user', cjk: 54107, other: 2684, actual: 69290 },
    { name: 'L30 正文 user', cjk: 54246, other: 2807, actual: 69475 },
  ]

  it('正文 user 的誤差在 ±3% 以內（原本少約 21%）', () => {
    for (const d of DATA) {
      const est = estimateTokens('字'.repeat(d.cjk) + 'a'.repeat(d.other))
      expect(Math.abs(est / d.actual - 1), d.name).toBeLessThan(0.03)
    }
  })

  it('次可加：分開估計的和不小於合起來估計', () => {
    const parts = ['字', 'ab', '字字c', '', '。\n', 'abcde', '字'.repeat(7)]
    for (const a of parts) for (const b of parts) expect(estimateTokens(a) + estimateTokens(b)).toBeGreaterThanOrEqual(estimateTokens(a + b))
  })

  it('窗的上限佔比：留四分之一給每輪會變的部分', () => {
    expect(RECENT_WINDOW_SHARE).toBe(0.75)
    expect(RECENT_SLIDE_TURNS).toBe(5)
  })
})
