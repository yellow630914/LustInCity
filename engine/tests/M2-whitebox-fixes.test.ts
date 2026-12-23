// M2 白箱（真 AI）之後的修正批（ADR 0032；dev/reports/M2-whitebox.md、dev/bugs/2026-12-17-M2-WB-01～04）：
// - WB-01：回想線索的相關度逐個線索算、取最大（和「明確指到」cueHits 一致）：被一個線索指到的舊紀要不被其他線索稀釋。
// - WB-02：意圖解析規則 I6 寫明回想線索寫要想起的那件事、不要只寫人名（提示詞；程式不過濾人名）；存著舊預設的提示詞組讀進來換成新的。
// - WB-04：知識片段「分到多少」：線索沒有明確指到這個條目（關鍵詞不到一半在條目裡）時是背景（× KNOWLEDGE_KEY_HIT），
//   一組偶然重疊的二字詞不再給滿分。
// - WB-05：事實整理的提示詞：依序做的步驟、瑣事也算過期、目標 15 條以下，附上現在的條數與至少要少幾條。
// - WB-06：萃取的提示詞：瑣碎、一次性的小事不記；記下的文字用提示詞組的語言（E7）；人物筆記不記一時的行程。
// - WB-07：沒排進人物檔案的人物事實不算人物分數（在場只決定是不是候選），相關度只比對事實本身：不相關時不再每輪都送。
// - WB-08：整理記憶與萃取失敗的警告只寫簡短中文；原始錯誤在除錯紀錄（TurnResult.errors、upkeep_failed 的 detail）。
// - P-7：Anthropic 在 user 的穩定前段（開頭區塊與最近的正文，一輪一塊）之後加第二個 cache_control 斷點。
//   （ADR 0034 之後：開頭區塊＋固定的任務說明＋前情摘要是第一層、最近正文是第二層，各自一個斷點；詳見 tests/M2-cache-window.test.ts）

import { describe, expect, it } from 'vitest'
import { anthropicUserContent } from '../src/ai/anthropic'
import { AiHttpError, errorBrief, errorDetail } from '../src/ai/errors'
import type { ChatRequest } from '../src/ai/types'
import { MINUTES_PER_DAY } from '../src/core/types'
import type { GameModule, MemoryItem, RecallQuery } from '../src/kernel/types'
import { extract, EXTRACTION_SEGMENTS } from '../src/pipeline/extract'
import { INTENT_RECENT } from '../src/pipeline/intent'
import { FACT_TIDY_SPEC, FACT_TIDY_TARGET, factTidyCount } from '../src/pipeline/maintain'
import { aboveFloor, CUE_HIT, keywordScores, KNOWLEDGE_KEY_HIT, rankMemory, RECALL_MIN_SCORE, recallMemory } from '../src/pipeline/memory'
import type { Session } from '../src/pipeline/session'
import { runTurn, type TurnResult } from '../src/pipeline/turn'
import { composePrompt } from '../src/prompts/compose'
import { defaultPromptSet } from '../src/prompts/defaults'
import type { PackUnit } from '../src/prompts/packer'
import { loadPromptSet } from '../src/prompts/promptset'
import type { LoreEntry } from '../src/world/types'
import { testSession } from './helpers'

/* eslint-disable @typescript-eslint/no-explicit-any */
const any = (x: unknown) => x as any

const ZHOU_ID = 'roommate_zhou'
const ZHOU = { id: ZHOU_ID, name: '周以寧', role: 'present' }

/** 真 AI 白箱長局第 18 輪的回想線索與第 9 輪的紀要（dev/bugs/2026-12-17-M2-WB-01.md） */
const L18_CUES = ['期末報告', '《城市社會學》應還日期', '白鯨的米色風衣', '週日留貨截止']
const REC9 = '[第 2 天 08:30｜商圈｜小蔓] 林夏在商圈白鯨試穿米色風衣，店員小蔓可幫忙留貨至週日。'
const OTHERS = [
  '[第 1 天 13:00｜大學｜周以寧] 上完課，在圖書館借了《城市社會學》，借期兩週。',
  '[第 1 天 10:45｜老小區合租房｜周以寧] 周以寧向林夏說明自己對花生過敏。',
  '[第 4 天 06:30｜老小區合租房｜周以寧] 林夏向周以寧說想找兼職，周以寧建議去公司樓下的咖啡店問問。',
]

describe('WB-01：回想線索的相關度逐個線索算、取最大', () => {
  it('keywordScores：被一個線索指到的段，線索再多也和只有那一個線索時一樣（不稀釋）', () => {
    const texts = [REC9, ...OTHERS]
    const all = keywordScores(texts, { text: '', focus: L18_CUES })[0]!.relFocus
    const one = keywordScores(texts, { text: '', focus: ['白鯨的米色風衣'] })[0]!.relFocus
    expect(all).toBe(one)
    expect(all).toBeGreaterThan(0.6)
    // 原本把四個線索併成一個集合算比例（白箱實測 0.29）
    expect(all).toBeGreaterThan(2 * 0.29)
    // 線索的順序、多一個無關的線索都不影響
    expect(keywordScores(texts, { text: '', focus: [...L18_CUES].reverse() })[0]!.relFocus).toBe(all)
    expect(keywordScores(texts, { text: '', focus: [...L18_CUES, '公司樓下咖啡店的週末店員'] })[0]!.relFocus).toBe(all)
  })

  it('沒有關鍵詞的線索（一個字、只有標點）不算相關度；空的線索清單是 0', () => {
    expect(keywordScores(['在海邊'], { text: '', focus: ['海', '。。。'] })[0]!.relFocus).toBe(0)
    expect(keywordScores(['在海邊'], { text: '', focus: [] })[0]!.relFocus).toBe(0)
  })

  it('一局裡：被章節涵蓋的舊紀要，四個線索之一明確指到 → 候選、相關度和單一線索相同、過分數下限', () => {
    let s!: Session
    const mod: GameModule = {
      id: 'test.oldrec',
      name: '舊紀要（測試）',
      tier: 'common',
      memory: [
        {
          id: 'old',
          collect: () => [
            // 重要度 2、三天前、沒有人物：只靠相關度
            { id: 'test.oldrec:9', kind: 'record', text: REC9, importance: 2, time: s.state.time - 3 * MINUTES_PER_DAY, onlyWhenCued: true },
            ...OTHERS.map((text, i): MemoryItem => ({ id: `test.oldrec:o${i}`, kind: 'record', text, importance: 2, time: s.state.time - 3 * MINUTES_PER_DAY })),
          ],
        },
      ],
    } as unknown as GameModule
    s = testSession(any({ intent: '{"commands":[]}', narration: '正文。', extraction: '{}' }), [mod]).session
    const pick = (focus: string[]) => recallMemory(s, 'narration', { text: '我在合租房寫報告', focus }).ranked.find((x) => x.item.id === 'test.oldrec:9')
    const many = pick(L18_CUES)!
    const single = pick(['白鯨的米色風衣'])!
    expect(many.reasons.join('、')).toContain('回想線索：白鯨的米色風衣')
    expect(many.parts.relevance).toBeCloseTo(single.parts.relevance, 12)
    expect(aboveFloor(many)).toBe(true)
    expect(many.score).toBeGreaterThanOrEqual(RECALL_MIN_SCORE)
  })

  it('rankMemory：relFocus 取最大，線索越多分數不會越低', () => {
    const q = (focus: string[]): RecallQuery => ({ task: 'narration', text: '', focus, turn: 1, time: 0, location: 'x', present: [], mentioned: [] })
    const items: MemoryItem[] = [REC9, ...OTHERS].map((text, i) => ({ id: `r${i}`, kind: 'record', text }))
    const rel = (focus: string[]) => rankMemory(items, q(focus)).find((x) => x.item.id === 'r0')!.parts.relevance
    expect(rel(L18_CUES)).toBe(rel(['白鯨的米色風衣']))
    expect(rel(['白鯨的米色風衣', '期末報告'])).toBe(rel(['白鯨的米色風衣']))
  })
})

describe('WB-02：意圖解析的回想線索寫要想起的那件事，不要只寫人名（提示詞）', () => {
  const OLD_I6 = '玩家這一輪提到、或要接續的過去的人、事、約定、物品，列在 recall，遊戲會依它們想起相關的舊事：最多 5 個，每個是 20 字以內的短詞（例：「房東」「欠的錢」「上週的飯局」）；沒有就省略 recall。'
  const OLD_OUTPUT =
    '只輸出一個 JSON 物件，不要其他文字：\n{"commands":[{"type":"指令","params":{}}],"summary":"一句話描述玩家這輪想做什麼","recall":["需要回想的人、事、約定（可省略）"]}\n沒有指令時 commands 為空陣列；重大行動的話有歧義時，那個指令加上 "ask": true。'

  // ADR 0033（M2-WB-12）改寫了 I6：寫那件事的關鍵詞、一件事一條、不必加人名；「只寫人名的線索沒有用」仍在
  it('I6 寫明：只寫人名的線索沒有用、不必加人名；例子沒有只有人名的；輸出格式的說明也不寫「人」', () => {
    const intent = defaultPromptSet().tasks.intent
    const i6 = intent.rules.find((r) => r.id === 'I6')!.text
    expect(i6).toContain('只寫人名的線索沒有用')
    expect(i6).toContain('也不必加人名')
    expect(i6).toContain('最多 5 個')
    expect(i6).not.toContain('「房東」')
    expect(intent.outputSpec).toContain('"recall":["那件事的關鍵詞（一件事一條，可省略）"]')
    expect(intent.outputSpec).not.toContain('需要回想的人')
  })

  it('意圖解析實際送出的 system 帶著新的 I6', async () => {
    const { session: s, fake } = testSession(any({ intent: '{"commands":[]}', narration: '正文。', extraction: '{}' }))
    await runTurn(s, '聊天')
    const req = fake.calls.find((c) => c.task === 'intent')!
    expect(req.system).toContain(defaultPromptSet().tasks.intent.rules.find((r) => r.id === 'I6')!.text)
    expect(req.system).toContain('只寫人名的線索沒有用')
  })

  it('存著舊預設的提示詞組（沒改過）讀進來換成新的；玩家改過的照舊；人名不由程式過濾', () => {
    const saved = (i6: string, outputSpec: string) =>
      loadPromptSet({ ...JSON.parse(JSON.stringify(defaultPromptSet())), tasks: { intent: { outputSpec, rules: [{ id: 'I6', name: '回想線索', text: i6, on: true }] } } })
    const now = defaultPromptSet().tasks.intent
    const old = saved(OLD_I6, OLD_OUTPUT).tasks.intent
    expect(old.rules.find((r) => r.id === 'I6')!.text).toBe(now.rules.find((r) => r.id === 'I6')!.text)
    expect(old.outputSpec).toBe(now.outputSpec)
    const mine = saved('我自己寫的回想線索規則', '我自己的輸出格式').tasks.intent
    expect(mine.rules.find((r) => r.id === 'I6')!.text).toBe('我自己寫的回想線索規則')
    expect(mine.outputSpec).toBe('我自己的輸出格式')
    // 關掉的舊預設：文字換新、照樣關著
    const off = loadPromptSet({ tasks: { intent: { rules: [{ id: 'I6', name: '回想線索', text: OLD_I6, on: false }] } } }).tasks.intent.rules.find((r) => r.id === 'I6')!
    expect([off.text, off.on]).toEqual([now.rules.find((r) => r.id === 'I6')!.text, false])
  })
})

describe('WB-04：知識片段的「分到多少」：偶然重疊的一組二字詞不再給滿分', () => {
  const lore = (o: Partial<LoreEntry> & { id: string }): LoreEntry => any({ name: o.id, category: 'knowledge', keys: [], content: '', constant: false, enabled: true, order: 100, ...o })
  /** 每節 6 行、每行約 40 字（一節自成一段） */
  const sec = (title: string, line: (i: number) => string) => [`# ${title}`, ...Array.from({ length: 6 }, (_, i) => `${line(i)}，${'描述'.repeat(10)}`)].join('\n')
  const content = [
    sec('概述', (i) => `城北人力公司第${i}行：招募店員與門市人員的說明`),
    sec('面試', (i) => `面試第${i}行：主管會問應徵者的社會經驗與排班意願`),
    sec('薪資', (i) => `薪資第${i}行：時薪與夜班津貼的計算方式`),
  ].join('\n')
  const session = () =>
    testSession(any({ intent: '{"commands":[]}', narration: '正文。', extraction: '{}' }), [], { world: (w) => ({ ...w, lore: [...w.lore, lore({ id: 'job', name: '人力公司', keys: ['人力公司'], content })] }) }).session
  const rel = (s: Session, focus: string[]) =>
    Object.fromEntries(
      recallMemory(s, 'narration', { text: '路過人力公司', focus })
        .ranked.filter((x) => x.item.id.startsWith('kn:job#'))
        .map((x) => [x.item.id, x.parts.relevance]),
    )

  it('白箱的例子：「《城市社會學》應還日期」只和「社會經驗」共用「社會」→ 那一段是背景（0.5），第 0 段不因它變成 1', () => {
    expect(KNOWLEDGE_KEY_HIT).toBe(0.5)
    expect(CUE_HIT).toBe(0.5)
    const r = rel(session(), ['《城市社會學》應還日期'])
    expect(r['kn:job#0']).toBe(KNOWLEDGE_KEY_HIT)
    expect(r['kn:job#1']).toBeLessThanOrEqual(KNOWLEDGE_KEY_HIT)
    expect(r['kn:job#1']).toBeGreaterThan(0)
    expect(Object.values(r).every((v) => v < 1)).toBe(true)
  })

  it('明確指到這個條目的線索（關鍵詞至少一半在條目裡）照舊：集中在一段 → 那一段 1', () => {
    const r = rel(session(), ['應徵者的社會經驗'])
    expect(r['kn:job#1']).toBe(1)
    const p = rel(session(), ['夜班津貼怎麼算'])
    expect(p['kn:job#2']).toBe(1)
  })
})

describe('WB-05：事實整理的提示詞', () => {
  // ADR 0033（M2-WB-10）：只合併同一件事、條數是盡量的目標、user 段只說差幾條
  it('依序做的步驟、瑣事也算過期、目標 FACT_TIDY_TARGET 條以下；附上現在的條數與差幾條', () => {
    expect(FACT_TIDY_TARGET).toBe(15)
    for (const line of ['已經不成立的列進 expired', '瑣碎、一次性、之後的劇情用不到的也列進 expired', '說同一件事的幾條合併成一條', '做完還超過 15 條時']) expect(FACT_TIDY_SPEC).toContain(line)
    expect(factTidyCount(32)).toBe('現在有 32 條，要達到目標得少 17 條。')
    expect(factTidyCount(15)).toBe('現在有 15 條。')
    expect(factTidyCount(3)).toBe('現在有 3 條。')
  })

  it('一局裡：整理請求的「要寫的」帶著規格與條數', async () => {
    let s!: Session
    const { session, fake } = testSession(
      any({
        intent: '{"commands":[]}',
        narration: '正文。',
        extraction: () => JSON.stringify({ narrativeLine: '一輪', characters: [ZHOU], ...(s.state.turn === 1 ? { facts: Array.from({ length: 22 }, (_, i) => `第一輪的事${i + 1}`) } : {}) }),
        summarization: '{}',
      }),
    )
    s = session
    await runTurn(s, '聊天')
    await runTurn(s, '聊天')
    const tidy = fake.calls.find((c) => c.task === 'summarization' && c.user.includes('【要整理的已知事實】'))!
    expect(tidy.user).toContain(`${FACT_TIDY_SPEC}\n現在有 22 條，要達到目標得少 7 條。`)
  })
})

describe('WB-06：萃取的提示詞', () => {
  it('瑣碎、一次性的小事不記成事實；人物筆記不記一時的行程；記下的文字用提示詞組的語言（E7，合成與拆開都在）', async () => {
    const { session: s } = testSession(any({ intent: '{"commands":[]}', narration: '正文。', extraction: '{}' }))
    const r = await runTurn(s, '看看')
    const ex = r.prompts.extraction!
    expect(ex.user).toContain('瑣碎、一次性的小事留在正文裡，不寫進 facts')
    expect(ex.user).toContain('一輪通常 0–2 條')
    expect(ex.user).toContain('一時的狀態與當天的行程（今天幾點下班、正在做什麼）留在正文裡')
    expect(ex.system).toContain('記下的每一段文字（narrativeLine、facts、筆記、新人物與新地點的名稱與描述、指令參數裡的文字）一律用繁體中文寫，字形也照繁體中文')
    expect(ex.system).not.toContain('{{language}}')
    s.ai.config.extractionSplit = true
    const r2 = await runTurn(s, '再看看')
    const sys = (seg: string) => r2.extractionPrompts!.find((p) => p.user.includes(`要記錄：${seg}`))!.system
    // ADR 0037：三段都帶（時空也寫新地點的名稱與描述）
    for (const seg of ['時空', '角色', '事件與狀態']) expect(sys(seg)).toContain('一律用繁體中文寫')
  })

  it('提示詞組換了語言：E7 跟著換（{{language}}）；summarization 也有同樣的一條（S4）', async () => {
    const { session: s, fake } = testSession(any({ intent: '{"commands":[]}', narration: '正文。', extraction: '{}' }))
    s.prompts.language = '日本語'
    await runTurn(s, '看看')
    expect(fake.calls.find((c) => c.task === 'extraction')!.system).toContain('一律用日本語寫')
    expect(defaultPromptSet().tasks.summarization.rules.find((r) => r.id === 'S4')!.text).toContain('一律用{{language}}寫')
  })
})

describe('WB-07：沒排進人物檔案的人物事實：不算人物分數，照相關度與分數下限', () => {
  async function zhouWithOverflow() {
    let s!: Session
    const notes = [
      ...Array.from({ length: 8 }, (_, i) => ({ id: ZHOU_ID, name: '周以寧', note: `第${i + 1}件要緊的事`, importance: 4 })),
      { id: ZHOU_ID, name: '周以寧', note: '喜歡吃花生糖', importance: 1 },
      { id: ZHOU_ID, name: '周以寧', note: '週一視訊例會開到十一點半', importance: 1 },
    ]
    const { session } = testSession(
      any({
        intent: '{"commands":[]}',
        narration: '正文。',
        extraction: () => JSON.stringify({ narrativeLine: '一輪', characters: [ZHOU], ...(s.state.turn === 1 ? { npcNotes: notes } : {}) }),
      }),
    )
    s = session
    await runTurn(s, '和周以寧聊天')
    return s
  }
  const trace = (r: TurnResult) => any(r.prompts.narration).recall.items as { id: string; status: string; score: number; parts: { entity: number }; reasons: string[] }[]

  it('她在場、這一輪和那兩件事無關：兩條都是 low（原本人物分數 1 加上新近度就過下限、每輪都送）', async () => {
    const s = await zhouWithOverflow()
    const r = await runTurn(s, '和周以寧聊天')
    const nf = trace(r).filter((x) => x.id.startsWith(`nf:${ZHOU_ID}:`))
    expect(nf).toHaveLength(2)
    for (const x of nf) {
      expect(x.status).toBe('low')
      expect(x.parts.entity).toBe(0)
      expect(x.reasons).toContain('人物檔案以外：周以寧')
    }
  })

  it('這一輪講到那件事：那一條照相關度載入，另一條照樣不送', async () => {
    const s = await zhouWithOverflow()
    const r = await runTurn(s, '我想起周以寧喜歡吃花生糖')
    const nf = trace(r).filter((x) => x.id.startsWith(`nf:${ZHOU_ID}:`))
    const sugar = nf.find((x) => r.prompts.narration.pack.memory.some((u) => u.id === x.id))
    expect(sugar).toBeDefined()
    expect(r.prompts.narration.user).toContain('周以寧：喜歡吃花生糖')
    expect(r.prompts.narration.user).not.toContain('週一視訊例會開到十一點半（')
  })
})

describe('WB-08：失敗的警告只寫簡短中文，原始錯誤在除錯紀錄', () => {
  const RAW =
    '400 {"type":"error","error":{"type":"invalid_request_error","message":"You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC."},"request_id":"req_011CTestRequestId"}'
  const apiError = (status: number, message: string, name = 'BadRequestError') => Object.assign(new Error(message), { status, name })
  const hasLatin = (t: string) => /[A-Za-z]/.test(t)

  it('errorBrief：依狀態碼、錯誤名稱與常見字樣分類，不帶 request_id 與英文；errorDetail 保留原文', () => {
    expect(errorBrief(apiError(400, RAW))).toBe('API 額度用完或帳戶餘額不足')
    expect(errorBrief(apiError(400, '400 invalid model parameter'))).toBe('AI 服務拒絕了這個請求')
    expect(errorBrief(apiError(401, 'invalid x-api-key', 'AuthenticationError'))).toBe('API 金鑰無效')
    expect(errorBrief(apiError(429, 'rate limited', 'RateLimitError'))).toBe('請求太頻繁，請稍後再試')
    expect(errorBrief(apiError(529, 'Overloaded', 'InternalServerError'))).toBe('AI 服務忙碌中')
    expect(errorBrief(apiError(503, 'Service Unavailable', 'InternalServerError'))).toBe('AI 服務暫時出錯')
    expect(errorBrief(apiError(418, 'teapot', 'APIError'))).toBe('AI 服務回應錯誤，狀態碼 418')
    expect(errorBrief(Object.assign(new Error('Connection error.'), { name: 'APIConnectionError' }))).toBe('連不上 AI 服務')
    expect(errorBrief(new Error('Connection to api.anthropic.com failed: TypeError'))).toBe('連不上 AI 服務')
    expect(errorBrief(Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' }))).toBe('連線逾時')
    expect(errorBrief(Object.assign(new Error('Request was aborted.'), { name: 'APIUserAbortError' }))).toBe('已停止')
    expect(errorBrief(new AiHttpError('OpenRouter: HTTP 401 {"error":"bad key"}', 401))).toBe('API 金鑰無效')
    expect(errorBrief(new AiHttpError('OpenRouter: HTTP 429 {"error":{"code":"insufficient_quota"}}', 429))).toBe('API 額度用完或帳戶餘額不足')
    // 引擎與介面自己的訊息（以中日韓文字開頭）：照原樣，只取第一行、太長的截斷；英文或程式錯誤改成通用的一句
    expect(errorBrief(new Error('連線中斷'))).toBe('連線中斷')
    expect(errorBrief(new Error('「summarization」使用的模型來源（Claude）還沒設定好：請到設定 → AI 服務'))).toBe('「summarization」使用的模型來源（Claude）還沒設定好：請到設定 → AI 服務')
    expect(errorBrief(new Error('模型拒絕了這次請求\n第二行的細節'))).toBe('模型拒絕了這次請求')
    expect([...errorBrief(new Error('很長的訊息'.repeat(30)))]).toHaveLength(60)
    expect(errorBrief(new Error('很長的訊息'.repeat(30))).endsWith('…')).toBe(true)
    expect(errorBrief(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe('發生了預期之外的錯誤')
    expect(errorBrief('出了點問題')).toBe('出了點問題')
    expect(errorBrief(undefined)).toBe('發生了預期之外的錯誤')
    // 不帶服務回傳的英文、request_id（「API」「AI」是固定的用詞）
    for (const e of [apiError(400, RAW), new Error('Connection error.'), new TypeError('x is undefined')]) expect(hasLatin(errorBrief(e).replace(/\bAPI\b|\bAI\b/g, ''))).toBe(false)
    expect(errorDetail(apiError(400, RAW))).toBe(`BadRequestError: ${RAW}`)
    expect(errorDetail(new Error('連線中斷'))).toBe('連線中斷')
    expect(errorDetail('文字')).toBe('文字')
  })

  it('整理已知事實失敗（API 額度）：警告是簡短中文；TurnResult.errors 與 upkeep_failed 的 detail 留原文', async () => {
    let s!: Session
    const { session } = testSession(
      any({
        intent: '{"commands":[]}',
        narration: '正文。',
        extraction: () => JSON.stringify({ narrativeLine: '一輪', characters: [ZHOU], ...(s.state.turn === 1 ? { facts: Array.from({ length: 21 }, (_, i) => `第一輪的事${i + 1}`) } : {}) }),
        summarization: (req: ChatRequest) => {
          if (req.user.includes('【要整理的已知事實】')) throw apiError(400, RAW)
          return '{}'
        },
      }),
    )
    s = session
    await runTurn(s, '聊天')
    const r = await runTurn(s, '聊天')
    const w = r.warnings.filter((x) => x.startsWith('整理已知事實'))
    expect(w).toEqual(['整理已知事實失敗：API 額度用完或帳戶餘額不足（2 輪後再試）'])
    expect(w.some((x) => x.includes('request_id') || x.includes('req_'))).toBe(false)
    expect(r.errors).toEqual([{ where: '整理已知事實', detail: `BadRequestError: ${RAW}` }])
    const failed = s.state.events.filter((e) => e.type === 'upkeep_failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]!.payload).toMatchObject({ job: 'facts', reason: 'API 額度用完或帳戶餘額不足', fails: 1 })
    expect(String(failed[0]!.payload.detail)).toContain('req_011CTestRequestId')
  })

  it('解析失敗（不是 JSON）：簡短的理由；AI 只說了一段話時接原文；沒有除錯紀錄、upkeep_failed 沒有 detail', async () => {
    let s!: Session
    const { session } = testSession(
      any({
        intent: '{"commands":[]}',
        narration: '正文。',
        extraction: () => JSON.stringify({ narrativeLine: '一輪', ...(s.state.turn === 1 ? { facts: Array.from({ length: 21 }, (_, i) => `第一輪的事${i + 1}`) } : {}) }),
        summarization: '這不是 JSON',
      }),
    )
    s = session
    await runTurn(s, '聊天')
    const r = await runTurn(s, '聊天')
    expect(r.warnings).toContain('整理已知事實失敗：輸出不是 JSON：這不是 JSON（2 輪後再試）')
    expect(r.errors).toBeUndefined()
    const failed = s.state.events.find((e) => e.type === 'upkeep_failed')!
    expect('detail' in failed.payload).toBe(false)
  })

  it('萃取整個失敗：警告「萃取失敗：連不上 AI 服務」，原文在 TurnResult.errors；成功時沒有 errors', async () => {
    let fail = true
    const { session: s } = testSession(
      any({
        intent: '{"commands":[]}',
        narration: '正文。',
        extraction: () => {
          if (fail) throw Object.assign(new Error('Connection error.'), { name: 'APIConnectionError' })
          return '{}'
        },
      }),
    )
    const r = await runTurn(s, '看看')
    expect(r.warnings).toContain('萃取失敗：連不上 AI 服務')
    expect(r.errors).toEqual([{ where: '萃取', detail: 'APIConnectionError: Connection error.' }])
    fail = false
    expect((await runTurn(s, '看看')).errors).toBeUndefined()
  })

  it('萃取拆開送、一段失敗：那一段的警告是簡短中文；extraction_parsed 的 payload 不帶除錯紀錄', async () => {
    const { session: s } = testSession(
      any({
        intent: '{"commands":[]}',
        narration: '正文。',
        extraction: (req: ChatRequest) => {
          if (req.user.includes('要記錄：角色')) throw apiError(503, '503 {"type":"error","error":{"type":"api_error"},"request_id":"req_x"}', 'InternalServerError')
          return '{"narrativeLine":"一輪"}'
        },
      }),
    )
    s.ai.config.extractionSplit = true
    const r = await runTurn(s, '看看')
    expect(r.warnings).toContain('萃取（角色）失敗：AI 服務暫時出錯')
    expect(r.errors).toEqual([{ where: '萃取（角色）', detail: expect.stringContaining('req_x') }])
    const parsed = s.state.events.find((e) => e.type === 'extraction_parsed')!
    expect(Object.keys(parsed.payload)).not.toContain('errors')
    expect(Object.keys(parsed.payload)).not.toContain('warnings')
    // extract 本身也回傳 errors（給呼叫端）
    const ex = await extract(s, { brief: r.brief, body: '正文。', input: '看看' }, undefined, 'split')
    expect(ex.errors.map((e) => e.where)).toEqual(['萃取（角色）'])
    expect(EXTRACTION_SEGMENTS.map((x) => x.id)).toEqual(['scene', 'people', 'events'])
  })
})

describe('P-7：Anthropic 在 user 的穩定前段之後加第二個快取斷點', () => {
  const unit = (n: number, text = `第${n}輪的正文。`): PackUnit => ({ id: `nar:${n}`, category: 'recent', text, covers: [`turn:${n}`] })
  const compose = (recent: PackUnit[], o: { recentTotal?: number; head?: string } = {}) => {
    const set = defaultPromptSet()
    if (o.head) set.blocks.push({ id: 'h', name: '開頭', text: o.head, on: true, position: 'user_start', tasks: ['narration'] })
    return composePrompt({
      task: 'narration',
      set,
      vars: {},
      setting: [],
      state: [{ id: 'st', title: '狀態', text: '現在的狀態' }],
      memory: [{ id: 'm1', category: 'memory', text: '一段記憶' }],
      recent,
      ...(o.recentTotal !== undefined ? { recentTotal: o.recentTotal } : {}),
      input: [{ id: 'in', title: '玩家輸入', text: '我出門' }],
      budget: 60000,
    })
  }

  it('composePrompt：最近正文一輪一塊，接起來等於 user；cache 標在最後一段正文；開頭區塊自己一塊、也標 cache（ADR 0034）', () => {
    const p = compose([unit(3), unit(2), unit(1)], { head: '玩家的開頭區塊' })
    const b = p.userBlocks!
    expect(b.map((x) => x.text).join('')).toBe(p.user)
    expect(b).toHaveLength(5)
    expect(b[0]!.text).toBe('玩家的開頭區塊')
    expect(b[1]!.text).toBe('\n\n【最近的正文】\n第1輪的正文。')
    expect(b[2]!.text).toBe('\n\n---\n\n第2輪的正文。')
    expect(b[3]!.text).toBe('\n\n---\n\n第3輪的正文。')
    expect(b.map((x) => !!x.cache)).toEqual([true, false, false, true, false])
    expect(b[4]!.text).toContain('【相關記憶與知識】')
    expect(b[4]!.text).toContain('【玩家輸入】')
    for (const x of b) expect(x.text.trim()).not.toBe('')
  })

  it('沒有最近正文、或最近正文沒有全部載入（窗開始滑動）：沒有 userBlocks', () => {
    expect(compose([]).userBlocks).toBeUndefined()
    expect(compose([unit(2), unit(1)], { recentTotal: 3 }).userBlocks).toBeUndefined()
    expect(compose([unit(2), unit(1)], { recentTotal: 2 }).userBlocks).toHaveLength(3)
  })

  it('正文頭尾有空白、或有一輪是空的：照 user 裡實際的字切，空白的一塊併進前一塊', () => {
    const p = compose([unit(3, '  第三輪  '), unit(2, '   '), unit(1, '\n第一輪')])
    const b = p.userBlocks!
    expect(b.map((x) => x.text).join('')).toBe(p.user)
    for (const x of b) expect(x.text.trim()).not.toBe('')
    expect(b.filter((x) => x.cache)).toHaveLength(1)
  })

  it('一局裡：正文的請求帶 userBlocks；上一輪標記的前段在這一輪仍是區塊的邊界（往回找得到）', async () => {
    const { session: s, fake } = testSession(any({ intent: '{"commands":[]}', narration: () => `正文${fake.calls.length}。`, extraction: '{}' }))
    for (let i = 0; i < 4; i++) await runTurn(s, `第${i + 1}次輸入`)
    const nar = fake.calls.filter((c) => c.task === 'narration')
    expect(nar[0]!.userBlocks).toBeUndefined()
    const stableOf = (req: ChatRequest) => {
      const b = req.userBlocks!
      const at = b.findIndex((x) => x.cache)
      return b.slice(0, at + 1).map((x) => x.text).join('')
    }
    for (let i = 1; i < nar.length; i++) {
      const b = nar[i]!.userBlocks!
      expect(b.map((x) => x.text).join('')).toBe(nar[i]!.user)
      // 第 i+1 輪：前面 i 輪的正文各一塊、其餘一塊
      expect(b).toHaveLength(i + 1)
      if (i > 1) {
        const prev = stableOf(nar[i - 1]!)
        const bounds = b.map((_, k) => b.slice(0, k + 1).map((x) => x.text).join(''))
        expect(bounds).toContain(prev)
      }
    }
    // 意圖解析只帶最近 INTENT_RECENT 輪：正文多於它之後最近正文不標（每輪都滑動）；可用指令（固定的任務說明）照樣標（ADR 0034）
    const intents = fake.calls.filter((c) => c.task === 'intent')
    expect(INTENT_RECENT).toBe(2)
    const marks = (req: ChatRequest) => req.userBlocks!.filter((x) => x.cache).map((x) => x.text)
    expect(marks(intents[3]!)).toHaveLength(1)
    expect(marks(intents[3]!)[0]!.startsWith('【可用指令】')).toBe(true)
    // 萃取不帶最近正文：只有固定的任務說明（要記錄的各段）一個斷點
    for (const c of fake.calls.filter((x) => x.task === 'extraction')) {
      expect(marks(c)).toHaveLength(1)
      expect(marks(c)[0]!.startsWith('【要記錄：時空】')).toBe(true)
    }
  })

  it('anthropicUserContent：拆成 text 區塊，只有一塊有 cache_control；對不上或有空白的一塊時照原本送一段文字', () => {
    const p = compose([unit(2), unit(1)])
    const content = anthropicUserContent(p) as { type: string; text: string; cache_control?: unknown }[]
    expect(Array.isArray(content)).toBe(true)
    expect(content.map((x) => x.text).join('')).toBe(p.user)
    expect(content.filter((x) => x.cache_control)).toEqual([{ type: 'text', text: p.userBlocks![1]!.text, cache_control: { type: 'ephemeral' } }])
    expect(anthropicUserContent({ user: p.user })).toBe(p.user)
    expect(anthropicUserContent({ user: `${p.user}多`, userBlocks: p.userBlocks })).toBe(`${p.user}多`)
    expect(anthropicUserContent({ user: 'a  b', userBlocks: [{ text: 'a' }, { text: '  ', cache: true }, { text: 'b' }] })).toBe('a  b')
    // 標了好幾塊：user 最多 3 個（加上 system 不超過 4 個斷點），太多時留最後 3 個（ADR 0034）
    const two = anthropicUserContent({ user: 'abc', userBlocks: [{ text: 'a', cache: true }, { text: 'b', cache: true }, { text: 'c' }] }) as { cache_control?: unknown }[]
    expect(two.map((x) => !!x.cache_control)).toEqual([true, true, false])
    const four = anthropicUserContent({ user: 'abcde', userBlocks: [{ text: 'a', cache: true }, { text: 'b', cache: true }, { text: 'c', cache: true }, { text: 'd', cache: true }, { text: 'e' }] }) as { cache_control?: unknown }[]
    expect(four.map((x) => !!x.cache_control)).toEqual([false, true, true, true, false])
  })
})
