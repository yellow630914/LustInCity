// M2 白箱第三次之後的提示詞修正（ADR 0033 補註；dev/reports/M2-whitebox.md §8、dev/bugs/2026-12-17-M2-WB-14、15）。
// 使用者原則：限制寫在提示詞，不用程式（ADR 0019、0021）。這一批只改提示詞，程式沒有改。
//
// - WB-14：意圖解析 I6 的例子正好是白箱長局的情節，被照抄成線索。例子換成和任何劇本無關的日常詞，
//   寫明「例子只示範寫法，不要照抄」、線索的詞用玩家的說法或那件事原本的關鍵詞。舊存檔沒改過的 ADR 0033 版 I6 換成新的。
// - WB-15：萃取把別人借給主角的錢寫成「收到還款」。萃取新增規則 E8：錢與東西的往來寫清楚誰給誰、是哪一種，照正文的事實與前因。
//   新規則照合併規則補進舊存檔（和 N10、S5 一樣）。

import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CUE_HIT, tokenize } from '../src/pipeline/memory'
import { runTurn } from '../src/pipeline/turn'
import { defaultPromptSet } from '../src/prompts/defaults'
import { loadPromptSet } from '../src/prompts/promptset'
import type { PromptSet, TaskId } from '../src/prompts/types'
import { renderTemplate } from '../src/prompts/template'
import { testSession } from './helpers'

const rule = (set: PromptSet, task: TaskId, id: string) => set.tasks[task].rules.find((r) => r.id === id)
const rendered = (t: string) => renderTemplate(t, { language: defaultPromptSet().language })
/** 框架的提示詞不寫特定世界的名詞（同 layers.test.ts 的清單，再加白箱劇本的人名） */
const WORLD_WORDS = /四季國際|塞壬|夜蝶|滬海|魔都迷途|林夏|周以寧|阿Ken|白鯨/

/** 白箱劇本（真 AI 的長局與 M1 白箱）的全文：玩家輸入、檢查與註解 */
const E2E = resolve(import.meta.dirname, '../../ui/tests/e2e')
const whiteboxText = readdirSync(E2E)
  .filter((f) => /^whitebox-.*\.spec\.ts$/.test(f))
  .map((f) => readFileSync(resolve(E2E, f), 'utf8'))
  .join('\n')

// ---- WB-14 ----

describe('WB-14：I6 的例子和任何劇本無關，寫明例子只示範寫法、不要照抄', () => {
  /** ADR 0033 的 I6（舊存檔裡沒改過的預設；例子是白箱長局的情節） */
  const I6_0033 =
    '玩家這一輪提到、或要接續的過去的事（事件、約定、物品、地方），列在 recall，遊戲會用它們去找相關的舊事：一件事一條，最多 5 個。每條只寫那件事的關鍵詞，越短越好，通常 2–8 個字、最長 20 字；不加細節與說明，也不必加人名（例：「借的兩百元」「留貨的風衣」「送走的貓」「上週的飯局」「房租」）。在場與被提到的人遊戲已經會帶上他們的檔案，只寫人名的線索沒有用；沒有就省略 recall。'
  const i6 = () => rule(defaultPromptSet(), 'intent', 'I6')!.text
  const examples = () => [...i6().matchAll(/「([^」]+)」/g)].map((m) => m[1]!)

  it('寫明例子只示範寫法、不要照抄；線索的詞用玩家這一輪的說法或那件事原本的關鍵詞；這一輪沒提到過去的事就省略', () => {
    for (const t of [
      '例子只示範寫法，不要照抄',
      '用玩家這一輪的說法，或那件事原本的關鍵詞（物品、地方、名稱）',
      '這一輪沒有提到或接續過去的事就省略 recall',
    ])
      expect(i6()).toContain(t)
    // ADR 0033 的要求照舊
    for (const t of ['一件事一條，最多 5 個', '每條只寫那件事的關鍵詞', '通常 2–8 個字、最長 20 字', '不加細節與說明，也不必加人名', '只寫人名的線索沒有用'])
      expect(i6()).toContain(t)
  })

  it('例子仍然示範「短、寫事」：至少 3 個、每個 8 個字以內、沒有人名', () => {
    expect(examples().length).toBeGreaterThanOrEqual(3)
    for (const e of examples()) expect([...e].length, e).toBeLessThanOrEqual(8)
    expect(i6()).not.toMatch(WORLD_WORDS)
  })

  it('例子不是 ADR 0033 那幾個（白箱長局的情節），也不會「明確指到」白箱劇本裡的任何文字', () => {
    for (const old of ['借的兩百元', '留貨的風衣', '送走的貓', '上週的飯局', '房租']) expect(i6()).not.toContain(`「${old}」`)
    expect(whiteboxText.length).toBeGreaterThan(1000)
    const script = tokenize(whiteboxText)
    for (const e of examples()) {
      expect(whiteboxText, e).not.toContain(e)
      // 和回想線索「明確指到」同一個量法（二字詞的覆蓋率，CUE_HIT）：例子拿去當線索，在白箱劇本裡都找不到
      const keys = [...tokenize(e)]
      const hit = keys.filter((k) => script.has(k)).length / keys.length
      expect(hit, e).toBeLessThan(CUE_HIT)
    }
  })

  it('舊存檔：ADR 0033 與 0032 版本的 I6（沒改過）換成新的；改過的照舊', () => {
    const now = i6()
    const withI6 = (text: string) => {
      const raw = JSON.parse(JSON.stringify(defaultPromptSet()))
      raw.tasks.intent.rules = raw.tasks.intent.rules.map((r: { id: string }) => (r.id === 'I6' ? { ...r, text } : r))
      return loadPromptSet(raw).tasks.intent.rules.find((r) => r.id === 'I6')!.text
    }
    expect(withI6(I6_0033)).toBe(now)
    expect(
      withI6(
        '玩家這一輪提到、或要接續的過去的事（事件、約定、物品、地方），列在 recall，遊戲會依它們想起相關的舊事：最多 5 個，每個是 20 字以內的短詞。回想線索寫要想起的那件事，不要只寫人名：在場與被提到的人遊戲已經會帶上他們的檔案，線索寫和那個人有關的那件事（例：「欠房東的房租」「上週的飯局」「借走的雨傘」「和室友約好的週末」）；沒有就省略 recall。',
      ),
    ).toBe(now)
    // 玩家改過的（哪怕只差一個字）照舊
    expect(withI6(I6_0033.replace('房租', '水電費'))).toContain('水電費')
  })

  it('意圖解析實際送出的 prompt 帶著新的 I6，沒有舊例子', async () => {
    const { session, fake } = testSession({ intent: '{"commands":[]}', narration: '你站在窗邊。', extraction: '{}' })
    await runTurn(session, '我看著窗外')
    const call = fake.calls.find((c) => c.task === 'intent')!
    expect(call.system + call.user).toContain(i6())
    expect(call.system + call.user).not.toContain('「留貨的風衣」')
  })
})

// ---- WB-15 ----

describe('WB-15：萃取的錢與東西的往來寫清楚方向與性質（規則 E8）', () => {
  const e8 = () => rule(defaultPromptSet(), 'extraction', 'E8')!

  it('E8：誰給誰、是哪一種（借出、借入、還款、贈與、付款），照正文的事實與前因，不自己換詞；不鎖定、放在角色與事件兩段', () => {
    expect(e8()).toBeDefined()
    expect(e8().on).toBe(true)
    expect(e8().locked).toBeFalsy()
    expect(e8().segments).toEqual(['people', 'events'])
    for (const t of ['寫清楚誰給誰', '借出、借入、還款、贈與或付款', '照正文寫的事實與前因', '收到的錢可能是借來的、還來的或送的', '不自己換詞'])
      expect(e8().text).toContain(t)
    expect(e8().text).not.toMatch(WORLD_WORDS)
    // 排在 E7 之後
    const order = defaultPromptSet().tasks.extraction.rules.map((r) => r.id)
    expect(order.indexOf('E8')).toBe(order.indexOf('E7') + 1)
  })

  it('萃取實際送出的 system 帶著 E8；拆成三段時只在角色與事件與狀態兩段', async () => {
    const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: '正文。', extraction: '{}' })
    const text = rendered(e8().text)
    await runTurn(s, '看看')
    expect(fake.calls.filter((c) => c.task === 'extraction').at(-1)!.system).toContain(text)
    s.ai.config.extractionSplit = true
    const r = await runTurn(s, '再看看')
    const sys = (seg: string) => r.extractionPrompts!.find((p) => p.user.includes(`要記錄：${seg}`))!.system
    expect(sys('角色')).toContain(text)
    expect(sys('事件與狀態')).toContain(text)
    expect(sys('時空')).not.toContain(text)
  })

  it('舊存檔（沒有 E8）：載入時補進來；玩家關掉或改過的照舊；玩家自己加的規則保留', () => {
    const raw = JSON.parse(JSON.stringify(defaultPromptSet()))
    raw.tasks.extraction.rules = raw.tasks.extraction.rules.filter((r: { id: string }) => r.id !== 'E8')
    raw.tasks.extraction.rules.push({ id: 'U1', name: '自訂', text: '玩家自己加的規則。', on: true })
    const loaded = loadPromptSet(raw).tasks.extraction.rules
    expect(loaded.find((r) => r.id === 'E8')!.text).toBe(e8().text)
    expect(loaded.find((r) => r.id === 'E8')!.on).toBe(true)
    expect(loaded.find((r) => r.id === 'U1')!.text).toBe('玩家自己加的規則。')

    const off = JSON.parse(JSON.stringify(defaultPromptSet()))
    off.tasks.extraction.rules = off.tasks.extraction.rules.map((r: { id: string }) => (r.id === 'E8' ? { ...r, on: false, text: '我的寫法' } : r))
    const mine = loadPromptSet(off).tasks.extraction.rules.find((r) => r.id === 'E8')!
    expect(mine.on).toBe(false)
    expect(mine.text).toBe('我的寫法')
  })
})
