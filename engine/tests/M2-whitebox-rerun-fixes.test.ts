// M2 白箱長局重跑之後的修正批（ADR 0033；dev/reports/M2-whitebox.md §7、dev/bugs/2026-12-17-M2-WB-09、10、12、13）。
// 使用者原則：限制寫在提示詞，程式只做結構檢查（ADR 0019、0021）。程式只改了兩處，都不是限制 AI 的輸出：
// - 打分：沒排進人物檔案的人物事實（nf:）比對文字不含名字，回想線索裡那個人的名字也不算（MemoryItem.cueOmit）。
// - 萃取的人物筆記沒有寫 note 的一筆略過、不警告（沒有丟掉任何筆記）。
//
// - WB-09：正文規則 N10「照玩家說的做」、N5 先寫完玩家要做的事；舊存檔沒改過的 N5 換成新的，N10 補進來。
// - WB-10：整理已知事實只合併同一件事、要看到結果才算過期、條數是盡量的目標；摘要不寫遊戲的記錄用語（S5）。
// - WB-12：意圖解析 I6 寫那件事的關鍵詞、一件事一條；nf: 的線索拿掉那個人的名字再算相關度（名字不放回比對文字）。
// - WB-13：人物筆記每一筆都要有 note、新的人只把 id 換成 name；沒有 note 的一筆略過不警告。
// - 地點的別名：只放同一個地點的其他叫法，地點裡的設施、房間不是別名（萃取的時空一段）。

import { describe, expect, it } from 'vitest'
import { MINUTES_PER_DAY } from '../src/core/types'
import type { MemoryItem, RecallQuery } from '../src/kernel/types'
import { NPC_NOTES_SPEC } from '../src/pipeline/extract'
import { CHAPTER_SPEC, FACT_TIDY_SPEC, factTidyCount } from '../src/pipeline/maintain'
import { cueWithout, keywordScores, rankMemory, recallMemory, tokenize } from '../src/pipeline/memory'
import type { Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { defaultPromptSet } from '../src/prompts/defaults'
import { loadPromptSet } from '../src/prompts/promptset'
import type { PromptSet, TaskId } from '../src/prompts/types'
import { renderTemplate } from '../src/prompts/template'
import { testSession } from './helpers'

/* eslint-disable @typescript-eslint/no-explicit-any */
const any = (x: unknown) => x as any

const ZHOU_ID = 'roommate_zhou'
const ZHOU = { id: ZHOU_ID, name: '周以寧', role: 'present' }
const rule = (set: PromptSet, task: TaskId, id: string) => set.tasks[task].rules.find((r) => r.id === id)
const rendered = (t: string) => renderTemplate(t, { language: defaultPromptSet().language })
/** 存著的提示詞組：預設整組，某個任務的規則換掉 */
const savedWith = (task: TaskId, rules: unknown[]) => {
  const raw = JSON.parse(JSON.stringify(defaultPromptSet()))
  raw.tasks[task].rules = rules
  return loadPromptSet(raw)
}

// ---- WB-09 ----

describe('WB-09：正文照玩家說的做（提示詞 N10、N5）', () => {
  const OLD_N5 = '正文結束在一個讓玩家可以接著行動的時刻。'

  it('N10：玩家說要做的事寫成做了、不替主角改變或放棄玩家的意圖；引擎判定的照判定摘要；上一輪停在半途的照原意帶過', () => {
    const n10 = rule(defaultPromptSet(), 'narration', 'N10')!
    expect(n10).toBeDefined()
    expect(n10.on).toBe(true)
    expect(n10.locked).toBeFalsy()
    for (const t of ['玩家這一輪說主角要做的事，正文寫成主角做了', '沒有發生、失敗或等玩家回答的行動', '結果裡沒有的重大決定，照判定摘要寫', '不替主角改變、拖延或放棄玩家的意圖', '「還完書之後」', '不寫成主角改了主意'])
      expect(n10.text).toContain(t)
    // N5：先寫完玩家要做的事，再收在可回應處
    const n5 = rule(defaultPromptSet(), 'narration', 'N5')!
    expect(n5.text).toBe('寫完玩家這一輪要做的事之後，正文結束在一個讓玩家可以接著行動的時刻。')
  })

  it('正文實際送出的 system 帶著 N10 與新的 N5', async () => {
    const { session: s, fake } = testSession(any({ intent: '{"commands":[]}', narration: '正文。', extraction: '{}' }))
    await runTurn(s, '我去圖書館還書')
    const sys = fake.calls.find((c) => c.task === 'narration')!.system
    expect(sys).toContain(rule(defaultPromptSet(), 'narration', 'N10')!.text)
    expect(sys).toContain('寫完玩家這一輪要做的事之後')
    expect(sys).not.toContain(`】${OLD_N5}`)
  })

  it('舊存檔：沒改過的 N5 換成新的、N10 補進來（開著）；改過的 N5 照舊；關掉的 N10 照樣關著', () => {
    const now = defaultPromptSet()
    const noN10 = now.tasks.narration.rules.filter((r) => r.id !== 'N10').map((r) => (r.id === 'N5' ? { ...r, text: OLD_N5 } : r))
    const old = savedWith('narration', noN10)
    expect(rule(old, 'narration', 'N5')!.text).toBe(rule(now, 'narration', 'N5')!.text)
    expect(rule(old, 'narration', 'N10')).toEqual(rule(now, 'narration', 'N10'))
    const mine = savedWith('narration', [{ id: 'N5', name: '收尾', text: '停在懸念上。', on: true }])
    expect(rule(mine, 'narration', 'N5')!.text).toBe('停在懸念上。')
    const off = savedWith('narration', [{ id: 'N10', name: '照玩家說的做', text: rule(now, 'narration', 'N10')!.text, on: false }])
    expect(rule(off, 'narration', 'N10')!.on).toBe(false)
  })
})

// ---- AI-69 ----

describe('AI-69：寫過的背景小東西和路人不每段再寫（提示詞 N12）', () => {
  it('正文帶著 N12；重要的人和約好的事照樣寫；舊存檔補進來、關掉的照樣關著', async () => {
    const now = defaultPromptSet()
    const n12 = rule(now, 'narration', 'N12')!
    expect(n12).toMatchObject({ on: true })
    for (const t of ['背景小東西和路人', '玩家提到', '重要的人和約好的事照樣寫']) expect(n12.text).toContain(t)
    const { session: s, fake } = testSession(any({ intent: '{"commands":[]}', narration: '正文。', extraction: '{}' }))
    await runTurn(s, '看看窗外')
    expect(fake.calls.find((c) => c.task === 'narration')!.system).toContain(n12.text)
    const without = savedWith('narration', now.tasks.narration.rules.filter((r) => r.id !== 'N12'))
    expect(rule(without, 'narration', 'N12')).toEqual(n12)
    const off = savedWith('narration', [{ ...n12, on: false }])
    expect(rule(off, 'narration', 'N12')!.on).toBe(false)
  })
})

// ---- WB-10 ----

describe('WB-10：整理已知事實與摘要的提示詞', () => {
  it('FACT_TIDY_SPEC：只合併同一件事、同一個人的不同事分開；要看到結果才算過期；條數是盡量的目標，正確優先', () => {
    for (const t of [
      '說同一件事的幾條合併成一條',
      '同一個人的不同事情（老家、工作、養過的寵物）是不同的事，分開留著',
      '合併後仍是一句 40 字內的話',
      '要看到結果才算',
      '「準備」「打算」「正要」「還沒」的事不算已經做完',
      '這是盡量達到的目標，正確比條數重要',
      '仍然成立的事不列進 expired，不同的事不接成一條',
    ])
      expect(FACT_TIDY_SPEC).toContain(t)
    // 原本的「同一類合併」「同一個人的處境」「直到 15 條以下」是湊數的來源
    for (const t of ['同一類', '同一個人的處境', '直到 15 條以下']) expect(FACT_TIDY_SPEC).not.toContain(t)
    expect(factTidyCount(22)).toBe('現在有 22 條，要達到目標得少 7 條。')
    expect(factTidyCount(22)).not.toContain('至少')
  })

  it('章節摘要的重要事實：一條一件事，放不下時挑重要的，不把不同的事接成一條（篇幅與條數照舊）', () => {
    for (const t of ['一條一件事', '最多 8 條', '40 字內', '不把不同的事接成一條', '300–500 字']) expect(CHAPTER_SPEC).toContain(t)
  })

  it('S5：摘要與整理不寫遊戲的記錄用語（例子不寫特定世界的名字）', () => {
    const s5 = rule(defaultPromptSet(), 'summarization', 'S5')!
    expect(s5.on).toBe(true)
    for (const t of ['「紀要」', '「第幾輪」', '「回合」', '「已知事實」', '「玩家」', '不寫「紀要記載']) expect(s5.text).toContain(t)
  })

  it('一局裡：整理已知事實的請求帶著 S5 與新的規格；存檔裡沒有 S5 的提示詞組讀進來補上', async () => {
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
    expect(tidy.system).toContain(rendered(rule(defaultPromptSet(), 'summarization', 'S5')!.text))
    expect(tidy.user).toContain(`${FACT_TIDY_SPEC}\n現在有 22 條，要達到目標得少 7 條。`)
    const old = savedWith(
      'summarization',
      defaultPromptSet().tasks.summarization.rules.filter((r) => r.id !== 'S5'),
    )
    expect(rule(old, 'summarization', 'S5')).toEqual(rule(defaultPromptSet(), 'summarization', 'S5'))
  })
})

// ---- WB-12 ----

describe('WB-12：回想線索寫短、寫關鍵詞（I6）；nf: 的線索拿掉那個人的名字', () => {
  /** ADR 0032 的 I6 與輸出格式（舊存檔裡沒改過的預設） */
  const I6_0032 =
    '玩家這一輪提到、或要接續的過去的事（事件、約定、物品、地方），列在 recall，遊戲會依它們想起相關的舊事：最多 5 個，每個是 20 字以內的短詞。回想線索寫要想起的那件事，不要只寫人名：在場與被提到的人遊戲已經會帶上他們的檔案，線索寫和那個人有關的那件事（例：「欠房東的房租」「上週的飯局」「借走的雨傘」「和室友約好的週末」）；沒有就省略 recall。'
  const OUTPUT_0032 =
    '只輸出一個 JSON 物件，不要其他文字：\n{"commands":[{"type":"指令","params":{}}],"summary":"一句話描述玩家這輪想做什麼","recall":["要想起的事、約定、物品（可省略）"]}\n沒有指令時 commands 為空陣列；重大行動的話有歧義時，那個指令加上 "ask": true。'

  it('I6：一件事一條、只寫關鍵詞、通常 2–8 個字、不加細節說明與人名；例子都很短', () => {
    const i6 = rule(defaultPromptSet(), 'intent', 'I6')!.text
    for (const t of ['一件事一條，最多 5 個', '每條只寫那件事的關鍵詞', '通常 2–8 個字、最長 20 字', '不加細節與說明，也不必加人名', '只寫人名的線索沒有用']) expect(i6).toContain(t)
    const examples = [...i6.matchAll(/「([^」]+)」/g)].map((m) => m[1]!)
    // 例子在 M2-WB-14 換成和劇本無關的 3 個（tests/M2-whitebox-third-fixes.test.ts）
    expect(examples.length).toBeGreaterThanOrEqual(3)
    for (const e of examples) expect([...e].length, e).toBeLessThanOrEqual(8)
    expect(defaultPromptSet().tasks.intent.outputSpec).toContain('"recall":["那件事的關鍵詞（一件事一條，可省略）"]')
  })

  it('舊存檔：ADR 0032 版本的 I6 與輸出格式（沒改過）換成新的；改過的照舊', () => {
    const now = defaultPromptSet().tasks.intent
    const raw = JSON.parse(JSON.stringify(defaultPromptSet()))
    raw.tasks.intent.rules = raw.tasks.intent.rules.map((r: { id: string }) => (r.id === 'I6' ? { ...r, text: I6_0032 } : r))
    raw.tasks.intent.outputSpec = OUTPUT_0032
    const old = loadPromptSet(raw).tasks.intent
    expect(old.rules.find((r) => r.id === 'I6')!.text).toBe(now.rules.find((r) => r.id === 'I6')!.text)
    expect(old.outputSpec).toBe(now.outputSpec)
    raw.tasks.intent.rules = raw.tasks.intent.rules.map((r: { id: string }) => (r.id === 'I6' ? { ...r, text: '線索寫人名就好' } : r))
    raw.tasks.intent.outputSpec = '我自己的輸出格式'
    const mine = loadPromptSet(raw).tasks.intent
    expect(mine.rules.find((r) => r.id === 'I6')!.text).toBe('線索寫人名就好')
    expect(mine.outputSpec).toBe('我自己的輸出格式')
  })

  it('cueWithout：正規化後拿掉（大小寫、全形、簡繁），拿掉的地方不接成新的二字詞；一個字的詞不拿', () => {
    expect([...tokenize(cueWithout('向阿Ken借的兩百元', ['阿Ken']))].sort()).toEqual([...tokenize('借的兩百元')].sort())
    expect([...tokenize(cueWithout('向阿ＫＥＮ借的两百元', ['阿Ken']))].sort()).toEqual([...tokenize('借的兩百元')].sort())
    // 「周以寧」先拿（長的先），「以寧」「小周」也拿
    expect([...tokenize(cueWithout('小周和周以寧的生日', ['周以寧', '以寧', '小周']))].sort()).toEqual([...tokenize('和 的生日')].sort())
    // 一個字的稱呼會誤傷別的詞（「周」→「週末」），不拿
    expect(cueWithout('週末的約', ['周'])).toBe('週末的約')
    expect(cueWithout('週末的約', undefined)).toBe('週末的約')
    // 模組寫錯（不是清單、清單裡不是文字）：當作沒有寫，不丟例外
    expect(cueWithout('週末的約', any('週末'))).toBe('週末的約')
    expect([...tokenize(cueWithout('向阿Ken借的錢', any([null, 3, '阿Ken'])))].sort()).toEqual([...tokenize('借的錢')].sort())
  })

  /** 白箱 L31：線索「向阿Ken借的兩百元」，阿Ken 的 nf:f18「林夏曾開口向他借兩百元…」只有 0.24 */
  const F18 = '林夏曾開口向他借兩百元，他沒有答應，只說「月底再說」'
  const F19 = '知道B1外賣櫃旁的公告欄每週一換新招工，點名某些招聘可能有問題'
  const OTHERS = [
    '[第 1 天 09:52｜四季國際中心 1F 大堂｜阿Ken] 林夏向阿Ken開口借兩百元，阿Ken婉拒，只說月底再說。',
    '[第 15 天 08:26｜四季國際中心 1F 大堂｜阿Ken] 林夏想還阿Ken兩百元，阿Ken說她從沒借過，帳上記為零。',
    '[第 14 天 12:38｜老小區合租房｜周以寧] 林夏買了一包含花生的糖帶回合租房。',
    '阿Ken（29 歲）：1F 大堂酒吧的調酒師，記得每個熟客的酒和八卦。',
  ]
  const KEN = ['阿Ken', 'Ken', 'Ken哥']
  const rel = (focus: string[], omit: boolean, withName = false) => {
    const nf = [F18, F19].map((t) => (withName ? `阿Ken：${t}` : t))
    const kw = keywordScores([...nf, ...OTHERS], { text: '', focus }, omit ? [KEN, KEN] : [])
    return { f18: kw[0]!.relFocus, f19: kw[1]!.relFocus, rec: kw[2]!.relFocus }
  }

  it('keywordScores 的 omit：線索帶不帶名字，對那個人的 nf 結果一樣；只有名字的線索是 0；別的段不受影響', () => {
    const withName = rel(['向阿Ken借的兩百元'], true)
    const noName = rel(['借的兩百元'], true)
    expect(withName.f18).toBeCloseTo(noName.f18, 10)
    // 原本（不拿掉名字）：名字的二字詞與「ken」只在分母，被稀釋
    expect(withName.f18).toBeGreaterThan(rel(['向阿Ken借的兩百元'], false).f18)
    expect(withName.f19).toBe(0)
    expect(rel(['阿Ken'], true).f18).toBe(0)
    // 紀要（沒有 omit）照舊：名字在紀要裡，照樣算
    expect(withName.rec).toBe(rel(['向阿Ken借的兩百元'], false).rec)
  })

  it('不把名字放回比對文字的理由：只寫名字的線索會讓那個人的每一條都滿分、無關的線索也讓每一條都有相關度', () => {
    // 名字放回比對文字（選項 A）：線索「阿Ken」對 f18、f19 都是 1
    expect(rel(['阿Ken'], false, true)).toMatchObject({ f18: 1, f19: 1 })
    // 和 f19 無關、只是帶著名字的線索，也讓 f19 有相關度
    expect(rel(['阿Ken的老家漁村'], false, true).f19).toBeGreaterThan(0)
    // 現在的做法（比對文字不含名字＋線索拿掉名字）：兩個都是 0
    expect(rel(['阿Ken'], true)).toMatchObject({ f18: 0, f19: 0 })
    expect(rel(['阿Ken的老家漁村'], true).f19).toBe(0)
  })

  it('rankMemory：入選理由「回想線索」也照 cueOmit 算（只因名字重疊不算命中）', () => {
    const q: RecallQuery = { task: 'narration', text: '', focus: ['阿Ken的老家漁村'], turn: 2, time: MINUTES_PER_DAY, location: 'x', present: [], mentioned: [] }
    const items: MemoryItem[] = [
      { id: 'nf:a', kind: 'fact', text: '阿Ken：阿Ken的妹妹在讀書', matchText: '阿Ken的妹妹在讀書', importance: 3, cueOmit: KEN },
      { id: 'nf:b', kind: 'fact', text: '阿Ken：老家是海邊漁村', matchText: '老家是海邊漁村', importance: 3, cueOmit: KEN },
    ]
    const r = Object.fromEntries(rankMemory(items, q).map((x) => [x.item.id, x.reasons]))
    expect(r['nf:a']!.some((x) => x.startsWith('回想線索'))).toBe(false)
    expect(r['nf:b']).toContain('回想線索：阿Ken的老家漁村')
  })

  it('一局裡：人物檔案以外的事實帶 cueOmit（名字與稱呼）；線索帶不帶她的名字，相關度一樣', async () => {
    async function play(recall: string[]) {
      let s!: Session
      const notes = [
        ...Array.from({ length: 8 }, (_, i) => ({ id: ZHOU_ID, note: `第${i + 1}件要緊的事`, importance: 4 })),
        { id: ZHOU_ID, note: '林夏曾開口向她借兩百元，她說月底再說', importance: 1 },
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
      const { ranked } = recallMemory(s, 'narration', { text: '', focus: recall })
      return ranked.find((x) => x.item.id.startsWith(`nf:${ZHOU_ID}:`))!
    }
    const a = await play(['向周以寧借的兩百元'])
    const b = await play(['借的兩百元'])
    expect(a.item.cueOmit).toEqual(['周以寧', '以寧', '小周', '周小姐'])
    expect(a.item.matchText).toBe('林夏曾開口向她借兩百元，她說月底再說')
    expect(a.parts.relevance).toBeCloseTo(b.parts.relevance, 10)
    expect(a.parts.relevance).toBeGreaterThan(0.4)
  })
})

// ---- WB-13 ----

describe('WB-13：萃取的人物筆記每一筆都要有 note；沒有 note 的略過、不警告', () => {
  /** 白箱 L24 的萃取輸出（Haiku）：第二筆是新人物的寫法，沒有 note */
  const L24 = {
    narrativeLine: '一輪',
    characters: [ZHOU],
    npcNotes: [
      { id: ZHOU_ID, note: '練習向王總開口談多承擔工作，開場白仍在修改', importance: 3 },
      { new: true, name: '王總', age: 42, description: '周以寧的直屬主管，轉崗申請表的主管意見欄由他簽', role: 'mentioned', aliases: [] },
    ],
  }

  it('NPC_NOTES_SPEC 與角色一段：每一筆都要寫 note；新的人只把 id 換成 name；外貌、身分、年齡寫在 characters', async () => {
    for (const t of ['每一筆都要寫 note', '沒有新得知的事就不必替這個人寫筆記', '名單上沒有的人把 "id" 換成 "name"', '寫在 characters 那一筆（"new": true），不寫在 npcNotes'])
      expect(NPC_NOTES_SPEC).toContain(t)
    const { session: s } = testSession(any({ intent: '{"commands":[]}', narration: '正文。', extraction: '{}' }))
    const r = await runTurn(s, '看看')
    expect(r.prompts.extraction!.user).toContain('名單上沒有、有名字、之後可能再見到的人，在 characters 裡寫一筆：{"new": true')
    expect(r.prompts.extraction!.user).toContain(NPC_NOTES_SPEC)
  })

  it('白箱 L24 的輸出：周以寧的筆記照記；王總那一筆沒有 note → 略過、沒有「格式不對」的警告', async () => {
    const { session: s } = testSession(any({ intent: '{"commands":[]}', narration: '正文。', extraction: JSON.stringify(L24) }))
    const r = await runTurn(s, '和周以寧聊天')
    expect(r.warnings.filter((w) => w.includes('人物筆記'))).toEqual([])
    expect(s.state.npcs[ZHOU_ID]!.facts.map((f) => f.text)).toContain('練習向王總開口談多承擔工作，開場白仍在修改')
  })

  it('寫了 note 卻丟掉的照舊警告：沒有對象、note 不是文字、整筆是字串；null 與空白的 note 不警告', async () => {
    const notes = [
      { note: '沒有對象的筆記' },
      { id: ZHOU_ID, note: { text: '包成物件的筆記' } },
      '一段文字',
      null,
      { id: ZHOU_ID, note: '   ' },
      { id: ZHOU_ID, note: null, importance: 3 },
      { id: ZHOU_ID, note: '好好寫的一條' },
    ]
    const { session: s } = testSession(any({ intent: '{"commands":[]}', narration: '正文。', extraction: JSON.stringify({ narrativeLine: '一輪', characters: [ZHOU], npcNotes: notes }) }))
    const r = await runTurn(s, '和周以寧聊天')
    expect(r.warnings.filter((w) => w.includes('人物筆記'))).toEqual(['萃取的人物筆記有 3 筆格式不對，沒有記錄'])
    expect(s.state.npcs[ZHOU_ID]!.facts.map((f) => f.text)).toEqual(['好好寫的一條'])
  })
})

// ---- 地點的別名 ----

describe('萃取的地點別名：只放同一個地點的其他叫法，地點裡的設施、房間不是別名', () => {
  it('時空一段寫明（合成一個請求與拆開送都在）', async () => {
    const line = '地點的 aliases 只放同一個地點的其他叫法（簡稱、俗稱、別的寫法）；地點裡面的建築、設施、房間、店面（例：大學裡的圖書館、大樓裡的某間辦公室）不是這個地點的別名，不寫進 aliases。'
    const { session: s } = testSession(any({ intent: '{"commands":[]}', narration: '正文。', extraction: '{}' }))
    const r = await runTurn(s, '看看')
    expect(r.prompts.extraction!.user).toContain(line)
    s.ai.config.extractionSplit = true
    const r2 = await runTurn(s, '再看看')
    const scene = r2.extractionPrompts!.find((p) => p.user.includes('要記錄：時空'))!
    expect(scene.user).toContain(line)
  })
})
