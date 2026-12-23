// M3 白箱（真 AI）之後的核心修正（ADR 0037；dev/reviews/whitebox-2026-12-17-M3-life.md）：
// - AI 問題 1：萃取把面試大樓的「大堂」對到名單上另一處、別名有通稱「大堂」的地點，主角瞬移。萃取的時空一段寫明：
//   只有正文寫主角去了另一個地點才寫 location；地點裡面的大樓、大堂、樓層、房間不是另一個已知地點；名稱只有一部分相同不算同一個地點。
//   限制寫在提示詞，程式不判斷移動合不合理（ADR 0007、0019）。
// - AI 問題 4：萃取的輸出混了簡體字。意圖解析（新規則 I8）、萃取（E7）、整理記憶（S4）的 system 寫明輸出的文字一律用提示詞組的語言，
//   字形也照它；三條都鎖定（舊的提示詞組讀進來自動換成新的），語言照提示詞組的 language，不寫死在框架。
// - 建議 8（費用）：意圖解析與萃取的路由帶思考強度 low（LIGHT_TASK_EFFORT）；正文的思考設定不動。介面怎麼換算成各服務的參數見
//   ui/tests/e2e/anthropic-cache.spec.ts。

import { describe, expect, it } from 'vitest'
import { defaultAiConfig, LIGHT_TASK_EFFORT } from '../src/ai/router'
import { sceneSegment } from '../src/pipeline/extract'
import { runTurn } from '../src/pipeline/turn'
import { defaultPromptSet } from '../src/prompts/defaults'
import { loadPromptSet } from '../src/prompts/promptset'
import { renderTemplate } from '../src/prompts/template'
import type { TaskId } from '../src/prompts/types'
import { testSession } from './helpers'

const BODY = '她從地鐵站出來，走進面試那棟大樓的大堂，在櫃台登記之後搭電梯上樓。'.repeat(3)
const NONE = '{"commands":[]}'
const rule = (task: TaskId, id: string) => defaultPromptSet().tasks[task].rules.find((r) => r.id === id)!

describe('AI 問題 1：萃取的地點（時空一段的提示詞）', () => {
  const LINES = [
    '只有正文寫主角離開判定摘要的地點、去了另一個地點時，才寫 location。',
    '主角還在原本的地點（包括在那裡面走動：走進那裡的大樓、大堂、某一層、某個房間）不算移動，不寫 location。',
    '地點裡面的大樓、大堂、樓層、房間不是另一個已知地點：不要因為正文寫到這些地方，就換成名單上別處的地點。',
    '名單上另外列出的地點（例：同一棟大樓裡分開列出的樓層）要正文寫明主角到了那裡，才寫它的 id。',
    '正文的地名和名單上的地點只有一部分相同（例：都有「大堂」「門口」這類通稱）時，不算同一個地點',
  ]

  it('時空一段寫明：去了另一個地點才記；地點裡面的地方不是另一個已知地點；名稱部分相同不算同一個地點', () => {
    const { session: s } = testSession({})
    const spec = sceneSegment.spec(s)
    for (const line of LINES) expect(spec).toContain(line)
    // 原本的別名規則照舊（ADR 0033）
    expect(spec).toContain('地點裡面的建築、設施、房間、店面')
  })

  it('萃取實際送出的 prompt 帶著這幾句（合成一個請求、拆成三個請求的時空那一個）', async () => {
    const { session: s } = testSession({ intent: NONE, narration: BODY, extraction: '{}' })
    const r = await runTurn(s, '去面試')
    for (const line of LINES) expect(r.prompts.extraction!.user).toContain(line)
    s.ai.config.extractionSplit = true
    const r2 = await runTurn(s, '上樓')
    const scene = r2.extractionPrompts!.find((p) => p.user.includes('要記錄：時空'))!
    for (const line of LINES) expect(scene.user).toContain(line)
    // 在快取前段（ADR 0034：要記錄的說明是第一個斷點之前的固定部分）
    for (const line of LINES) expect(scene.userBlocks![0]!.text).toContain(line)
  })
})

describe('AI 問題 4：只回 JSON 的任務寫明輸出的語言（I8、E7、S4）', () => {
  it('三條都鎖定、照提示詞組的 {{language}}、寫明字形也照它', () => {
    for (const [task, id] of [['intent', 'I8'], ['extraction', 'E7'], ['summarization', 'S4']] as const) {
      const r = rule(task, id)
      expect(r, `${task} ${id}`).toMatchObject({ name: '用語', on: true, locked: true })
      expect(r.text).toContain('一律用{{language}}寫，字形也照{{language}}')
      expect(r.text).not.toContain('繁體')
    }
    // E7 不分段：時空一段也寫新地點的名稱與描述
    expect(rule('extraction', 'E7').segments).toBeUndefined()
    expect(rule('extraction', 'E7').text).toContain('新人物與新地點的名稱與描述')
    expect(rule('intent', 'I8').text).toContain('summary、recall、指令參數裡的名稱與描述')
    // 排在 I7 之後（I6、I7 的順序測試不受影響）
    const order = defaultPromptSet().tasks.intent.rules.map((x) => x.id)
    expect(order.indexOf('I8')).toBe(order.indexOf('I7') + 1)
  })

  it('意圖解析、萃取（合成與拆開的三段）、整理記憶送出的 system 都帶著代入語言的用語規則', async () => {
    const set = defaultPromptSet()
    const text = (task: TaskId, id: string) => renderTemplate(rule(task, id).text, { language: set.language })
    expect(text('extraction', 'E7')).toContain('一律用繁體中文寫，字形也照繁體中文')
    const { session: s, fake } = testSession({
      intent: NONE,
      narration: BODY,
      // 每輪約兩天：幾輪之後壓縮一章（整理記憶）
      extraction: JSON.stringify({ narrativeLine: '去面試', facts: ['面試在週一'], scene: { minutes: 2880 } }),
      summarization: '{"text":"主角去面試。","keyFacts":["面試在週一"]}',
    })
    const r = await runTurn(s, '去面試')
    expect(r.prompts.intent!.system).toContain(text('intent', 'I8'))
    expect(r.prompts.extraction!.system).toContain(text('extraction', 'E7'))
    s.ai.config.extractionSplit = true
    const r2 = await runTurn(s, '再看看')
    expect(r2.extractionPrompts).toHaveLength(3)
    for (const p of r2.extractionPrompts!) expect(p.system).toContain(text('extraction', 'E7'))
    for (let i = 0; i < 8; i++) await runTurn(s, '過日子')
    const sum = fake.calls.filter((c) => c.task === 'summarization')
    expect(sum.length).toBeGreaterThan(0)
    for (const c of sum) expect(c.system).toContain(text('summarization', 'S4'))
  })

  it('提示詞組換了語言：三條跟著換', async () => {
    const { session: s, fake } = testSession({ intent: NONE, narration: BODY, extraction: '{}' })
    s.prompts.language = '日本語'
    await runTurn(s, '看看')
    for (const t of ['intent', 'extraction'] as const) expect(fake.calls.find((c) => c.task === t)!.system).toContain('一律用日本語寫，字形也照日本語')
  })

  it('鎖定：玩家存下的提示詞組（舊的 E7 文字、關掉 S4）讀進來換成現在的規則，而且開著', () => {
    const raw = JSON.parse(JSON.stringify(defaultPromptSet()))
    const e7 = raw.tasks.extraction.rules.find((x: { id: string }) => x.id === 'E7')
    e7.text = '記下的文字（narrativeLine、facts、筆記）一律用{{language}}寫；人名、店名、品牌這類專有名詞照正文的寫法，其餘不夾雜其他語言的字。'
    e7.segments = ['people', 'events']
    raw.tasks.summarization.rules.find((x: { id: string }) => x.id === 'S4').on = false
    // 加 I8 之前存的提示詞組沒有這一條
    raw.tasks.intent.rules = raw.tasks.intent.rules.filter((x: { id: string }) => x.id !== 'I8')
    const set = loadPromptSet(raw)
    expect(set.tasks.extraction.rules.find((x) => x.id === 'E7')).toEqual(rule('extraction', 'E7'))
    expect(set.tasks.summarization.rules.find((x) => x.id === 'S4')).toEqual(rule('summarization', 'S4'))
    expect(set.tasks.intent.rules.find((x) => x.id === 'I8')).toEqual(rule('intent', 'I8'))
  })
})

describe('建議 8：意圖解析、萃取與章節整理的思考強度', () => {
  it('LIGHT_TASK_EFFORT 是意圖解析、萃取、章節整理（low）與旁人的聲音（off，ADR 0052）；正文不在裡面', () => {
    expect(LIGHT_TASK_EFFORT).toEqual({ intent: 'low', extraction: 'low', summarization: 'low', crowd: 'off' })
    expect(defaultAiConfig().routes.summarization.effort).toBe('low')
    const routes = defaultAiConfig().routes
    expect(routes.intent.effort).toBe('low')
    expect(routes.extraction.effort).toBe('low')
    // 正文的思考設定不動
    expect(routes.narration.effort).toBe('medium')
  })

  it('路由的 effort 送到服務：意圖解析與萃取的請求帶 low', async () => {
    const { session: s, fake } = testSession({ intent: NONE, narration: BODY, extraction: '{}' })
    await runTurn(s, '看看')
    for (const c of fake.calls) {
      if (c.task === 'intent' || c.task === 'extraction') expect(c.effort, c.task).toBe('low')
      if (c.task === 'narration') expect(c.effort).toBe('medium')
    }
  })
})
