// INV-9（16 章 §1.2、D19）：prompt 不出現反面年齡字眼。年齡只由 core/validate.ts 以結構方式把關，提示詞只用正面寫法。
//
// 預設提示詞組之外，管線與模組組出來、會送進 prompt 的文字也要守（審查 M1 的 L-1、L-2）：
// - 判定摘要：MAJOR_DECISION_NOTE、沒有發生的行動（拒絕理由，含模組直接拿 checkAge 的理由當拒絕理由）、等玩家回答的行動、鉤子
// - 意圖解析：等玩家回答的事（pendingSection）、可用指令
// - 萃取：時空、角色、事件與狀態三段（合成一個請求、拆成三個請求），含重要度的說明
// - 意圖解析的回想線索（規則 I6 與輸出格式的 recall；ADR 0010、0022）
// - 模組的 prompt 片段、場景模式的片段與名稱
// - 整理記憶：章節摘要（summarization 的規則 S1–S3、要寫的、上一章的摘要；ADR 0023）
// - 人物事實（ADR 0024）：萃取角色一段的筆記寫法（重要度、取代：NPC_NOTES_SPEC）、在場人物帶事實 id 的檔案、
//   人物筆記的整理（要整理的人物筆記、NPC_MERGE_SPEC）
// - 已知事實的整理（ADR 0027）：現在、要整理的已知事實、最近的回合紀要、FACT_TIDY_SPEC、summarization 的前言
// - 世界知識：只給敘事的知識片段前面的提示（NARRATOR_ONLY_NOTE；ADR 0023）
// - 真正的模組（審查 M3 的 S-1）：魔都迷途實際載入的模組（lustincity.modules：身體、經濟、物品、衣櫃、關係……）的
//   指令說明、prompt 片段、鉤子、拒絕理由與事實——模組清單換了，這個案例自動跟著換
// 這裡掃的是實際送給 AI 的每一個請求（假的 AI 服務記下的 system 與 user）。
// 玩家匯入的世界書照原樣用（我們不做內容審查），所以測試拿掉世界書條目，只看程式與模組產生的文字。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import { checkAge } from '../src/core/validate'
import { PLACE_MINUTES_HINT, WAIT_MINUTES_HINT } from '../src/modules/core'
import { ENTRY_MINUTES_HINT, REMIND_MINUTES_HINT } from '../src/modules/core/calendar'
import type { GameModule } from '../src/kernel/types'
import { MAJOR_DECISION_NOTE } from '../src/pipeline/context'
import { NARRATOR_ONLY_NOTE } from '../src/world/lore'
import { CHAPTER_PREV_NOTE, CHAPTER_SPEC, FACT_TIDY_SPEC, NPC_MERGE_SPEC } from '../src/pipeline/maintain'
import { NPC_NOTES_SPEC } from '../src/pipeline/extract'
import { runTurn } from '../src/pipeline/turn'
import { defaultPromptSet } from '../src/prompts/defaults'
import { renderTemplate } from '../src/prompts/template'
import { ALL_FIXTURE_MODULES } from '../src/testing/fixtures'
import { lustincity } from '../src/worlds/lustincity'
import { testSession } from './helpers'

/** 規則裡的 {{language}} 之類照預設提示詞組代入（送出的 prompt 是代入之後的） */
const rendered = (t: string) => renderTemplate(t, { language: defaultPromptSet().language })

/** 反面年齡字眼（16 章 §1.2）：prompt 裡一律不出現 */
export const NEGATIVE_AGE_WORDS = ['未成年', '幼態', '兒童', '蘿莉', '未滿'] as const

const found = (text: string) => NEGATIVE_AGE_WORDS.filter((w) => text.includes(w))

const BODY = '你在走廊盡頭停下，聽見有人叫你的名字，回頭看見一張陌生又帶點熟悉的臉。'.repeat(3)

/** 把 checkAge 的理由直接當成指令拒絕理由的模組（審查 L-2 擔心的寫法）：理由會進判定摘要「沒有發生的行動」 */
const meetModule: GameModule = {
  id: 'x.meet',
  name: '認識新朋友',
  tier: 'common',
  commands: [
    {
      type: 'meet',
      tier: 1,
      label: '認識新朋友',
      description: '認識一位新朋友（參數 age：對方的年齡）',
      params: { age: '對方的年齡' },
      validate(_ctx, cmd) {
        const r = checkAge(cmd.params.age)
        return r.ok ? { ok: true } : { ok: false, severity: 'reject', reason: r.reason! }
      },
      resolve: (_ctx, _cmd, out) => void out.facts.push('認識了新朋友'),
    },
  ],
}

describe('INV-9：prompt 不出現反面年齡字眼（16 章 §1.2）', () => {
  it('預設提示詞組', () => {
    const all = JSON.stringify(defaultPromptSet())
    expect(found(all)).toEqual([])
    expect(all).toContain('18 歲以上')
    // N3 的正面寫法涵蓋路人與背景人物（M1 收尾，ADR 0018）
    expect(defaultPromptSet().tasks.narration.rules.find((r) => r.id === 'N3')!.text).toContain('路人與背景人物也都是成年人')
  })

  it('L-2：checkAge 的理由只用正面寫法（會顯示在畫面上，也可能被模組當成拒絕理由送進 prompt）', () => {
    for (const v of [undefined, null, 'abc', 0, 12, 17.9, Number.NaN]) {
      const r = checkAge(v)
      expect(r.ok).toBe(false)
      expect(found(r.reason ?? '')).toEqual([])
    }
    expect(checkAge(16).reason).toBe('年齡要 18 歲以上（寫的是 16）')
  })

  it('L-1：管線實際送出的每一個 prompt（意圖解析、正文、萃取合成與拆開；確認請求、場景模式、被拒絕的指令、模組片段）', async () => {
    const { session: s, fake } = testSession(
      {
        intent: inSequence(
          // 第 1 輪：含糊的重大決定（確認請求）、被 checkAge 擋下的指令、不認得的指令
          JSON.stringify({ commands: [{ type: 'test_sign_contract', ask: true }, { type: 'meet', params: { age: 16 } }, { type: 'fly' }] }),
          // 第 2 輪：進入約會（場景模式）
          JSON.stringify({ commands: [{ type: 'start_date', params: { with: 'roommate_zhou' } }] }),
          // 第 3 輪：約會中的行動、場景限制下被拒絕的行動
          JSON.stringify({ commands: [{ type: 'date_act', params: { act: '牽起對方的手' } }, { type: 'rest' }] }),
        ),
        narration: BODY,
        extraction: inSequence(
          // 第 1 輪：沒寫年齡與寫錯年齡的新人物、萃取擲骰被拒絕、正文替主角做的重大決定
          JSON.stringify({
            narrativeLine: '在走廊遇見陌生人',
            characters: [
              { new: true, name: '阿青', age: 15, description: '看起來很年輕的學妹', role: 'present' },
              { new: true, name: '小麥', description: '新來的鄰居', role: 'mentioned' },
            ],
            facts: ['走廊的燈壞了'],
            commands: [{ type: 'try_luck' }, { type: 'test_sign_contract' }],
            majorDecisions: ['主角答應了搬去對方家'],
          }),
          '{}',
        ),
      },
      ALL_FIXTURE_MODULES.concat(meetModule),
      // 世界書是玩家的資料（照原樣用）；這裡只看程式與模組產生的文字
      { world: (w) => ({ ...w, lore: [] }) },
    )

    const r1 = await runTurn(s, '回頭看看是誰')
    expect(r1.pending.map((p) => p.title)).toEqual(['簽署：測試合約'])
    // checkAge 的理由進了「沒有發生的行動」（寫法由下面的掃描把關，不在這裡寫死）
    expect(r1.rejected.some((t) => t.startsWith('認識新朋友：'))).toBe(true)
    const r2 = await runTurn(s, '約周以寧出去走走')
    expect(s.state.scene?.mode).toBe('test_date')
    s.ai.config.extractionSplit = true
    const r3 = await runTurn(s, '牽起她的手')
    expect(r3.extractionPrompts).toHaveLength(3)

    // 確認這次掃描真的涵蓋了要守的段落
    const nar1 = r1.prompts.narration.user
    expect(nar1).toContain(MAJOR_DECISION_NOTE)
    expect(nar1).toContain('沒有發生的行動')
    expect(nar1).toContain('- 認識新朋友：')
    expect(nar1).toContain('等玩家回答、還沒有發生的行動')
    expect(nar1).toContain('精力')
    expect(r2.prompts.intent!.user).toContain('等玩家回答的事')
    expect(r2.prompts.intent!.user).toContain('簽署：測試合約')
    expect(r3.prompts.narration.user).toContain('約會中')
    expect(r3.prompts.narration.user).toContain('場景：約會')
    expect(r3.prompts.intent!.user).toContain('date_act')
    expect(r1.prompts.narration.system).toContain('路人與背景人物也都是成年人')
    for (const seg of ['要記錄：時空', '要記錄：角色', '要記錄：事件與狀態']) {
      expect(r1.prompts.extraction!.user).toContain(seg)
      expect(r3.extractionPrompts!.some((p) => p.user.includes(seg))).toBe(true)
    }
    // M1 裁決批的新提示句（ADR 0019）：主角的稱呼（BND-9）、事實只記之後用得到的（合成與拆開都掃到）；
    // M2 白箱：瑣碎、一次性的小事不記（M2-WB-06）、人物筆記不記一時的行程、整理已知事實的條數
    for (const line of ['主角的 aliases 只放正文用來叫主角的稱呼', '之後的劇情或判定用得到的事', '瑣碎、一次性的小事留在正文裡', '一時的狀態與當天的行程']) {
      expect(r1.prompts.extraction!.user).toContain(line)
      expect(r3.extractionPrompts!.some((p) => p.user.includes(line))).toBe(true)
    }
    // 故事性限制移到提示詞（ADR 0021）：指令的參數說明（等多久、路程、行程的長度與提醒、精力一次變多少）與簡短的要求
    for (const line of [WAIT_MINUTES_HINT, PLACE_MINUTES_HINT, ENTRY_MINUTES_HINT, REMIND_MINUTES_HINT, '一般一次在 ±30 以內']) expect(r1.prompts.intent!.user).toContain(line)
    for (const line of [ENTRY_MINUTES_HINT, REMIND_MINUTES_HINT, '一般一次在 ±30 以內']) expect(r1.prompts.extraction!.user).toContain(line)
    // 萃取各段的簡短要求（合成與拆開；第 3 輪在場景模式中，指令清單受模式限制，所以只看各段自己的說明）
    // 人物筆記的寫法：重要度、取代哪一條（ADR 0024）
    for (const line of ['外貌與身分（一兩句）', '"note": "新得知的事（一句話）"', '事實（每條一句話）', NPC_NOTES_SPEC]) {
      expect(r1.prompts.extraction!.user).toContain(line)
      expect(r3.extractionPrompts!.some((p) => p.user.includes(line))).toBe(true)
    }
    // 正文的篇幅（P-4）
    expect(r1.prompts.narration.system).toContain('正文約 1500–2000 字')
    // 記憶檢索（M2-retrieval、ADR 0010、0022）：意圖解析的回想線索（I6 與輸出格式）、萃取的重要度（合成與拆開）
    const i6 = defaultPromptSet().tasks.intent.rules.find((x) => x.id === 'I6')!.text
    for (const r of [r1, r2, r3]) {
      expect(r.prompts.intent!.system + r.prompts.intent!.user).toContain(i6)
      expect(r.prompts.intent!.system + r.prompts.intent!.user).toContain('"recall"')
    }
    const importanceLine = '"importance": 1–5：這一輪對主角的重要度'
    expect(r1.prompts.extraction!.user).toContain(importanceLine)
    expect(r3.extractionPrompts!.some((p) => p.user.includes(importanceLine))).toBe(true)

    // 每一個送給 AI 的請求
    const tasks = new Set(fake.calls.map((c) => c.task))
    expect([...tasks].sort()).toEqual(['extraction', 'intent', 'narration'])
    for (const c of fake.calls) {
      expect(found(c.system), `${c.task} system`).toEqual([])
      expect(found(c.user), `${c.task} user`).toEqual([])
    }
  })

  it('整理記憶：章節摘要的 prompt（規則 S1–S3、要寫的、上一章的摘要；ADR 0023）', async () => {
    const { session: s, fake } = testSession(
      {
        intent: '{"commands":[]}',
        narration: BODY,
        // 每輪約兩天：第 6、10 輪的最後各壓縮一章（最新一輪不壓縮；第二章帶上一章的摘要）
        extraction: JSON.stringify({ narrativeLine: '在走廊遇見陌生人', characters: [{ new: true, name: '阿青', age: 15, description: '新來的鄰居', role: 'present' }], facts: ['走廊的燈壞了'], scene: { minutes: 2880 } }),
        summarization: '{"text":"這段時間主角在走廊遇見新鄰居。","keyFacts":["走廊的燈壞了"]}',
      },
      ALL_FIXTURE_MODULES,
      { world: (w) => ({ ...w, lore: [] }) },
    )
    const rs: Awaited<ReturnType<typeof runTurn>>[] = []
    for (let i = 0; i < 10; i++) rs.push(await runTurn(s, '回頭看看是誰'))
    // 章節摘要的請求（同一個路由的已知事實整理另外測，ADR 0027）
    const sum = fake.calls.filter((c) => c.task === 'summarization' && c.user.includes('要壓縮的回合紀要'))
    expect(sum).toHaveLength(2)
    // 確認掃到了要守的段落
    for (const r of defaultPromptSet().tasks.summarization.rules) expect(sum[0]!.system).toContain(rendered(r.text))
    expect(sum[0]!.user).toContain(CHAPTER_SPEC)
    expect(sum[1]!.user).toContain('上一章的摘要')
    expect(sum[1]!.user).toContain(CHAPTER_PREV_NOTE)
    expect(rs[9]!.memoryPrompts?.[0]?.user).toBe(sum[1]!.user)
    for (const c of sum) {
      expect(found(c.system), 'summarization system').toEqual([])
      expect(found(c.user), 'summarization user').toEqual([])
    }
  })

  it('人物事實：萃取看得到在場人物的事實 id；人物筆記的整理（要整理的人物筆記、NPC_MERGE_SPEC；ADR 0024）', async () => {
    const notes = Array.from({ length: 13 }, (_, i) => ({ id: 'roommate_zhou', note: `周以寧的第${i + 1}件事`, importance: (i % 5) + 1 }))
    const { session: s, fake } = testSession(
      {
        intent: '{"commands":[]}',
        narration: BODY,
        extraction: inSequence(
          JSON.stringify({ narrativeLine: '和室友聊天', characters: [{ id: 'roommate_zhou', role: 'present' }], npcNotes: notes }),
          JSON.stringify({ narrativeLine: '又聊了一會', characters: [{ id: 'roommate_zhou', role: 'present' }] }),
        ),
        summarization: '{"facts":[{"text":"周以寧是合租的室友","importance":3}]}',
      },
      ALL_FIXTURE_MODULES,
      { world: (w) => ({ ...w, lore: [] }) },
    )
    const r1 = await runTurn(s, '和周以寧聊天')
    const r2 = await runTurn(s, '再聊一會')
    const r3 = await runTurn(s, '再聊一會')
    // 確認掃到了要守的段落（第 1 輪的筆記第 2 輪才整理：只整理上一輪以前的，ADR 0026）
    const merge = fake.calls.filter((c) => c.task === 'summarization')
    expect(merge).toHaveLength(1)
    expect(merge[0]!.user).toContain('要整理的人物筆記')
    expect(merge[0]!.user).toContain(NPC_MERGE_SPEC)
    expect(r1.memoryPrompts).toBeUndefined()
    expect(r2.memoryPrompts?.[0]?.user).toBe(merge[0]!.user)
    expect(r3.prompts.extraction!.user).toMatch(/- \[f\d+_1\] 周以寧是合租的室友/)
    expect(r3.prompts.extraction!.user).toContain(NPC_NOTES_SPEC)
    for (const c of fake.calls) {
      expect(found(c.system), `${c.task} system`).toEqual([])
      expect(found(c.user), `${c.task} user`).toEqual([])
    }
  })

  it('已知事實的整理：現在、要整理的已知事實、最近的回合紀要、FACT_TIDY_SPEC（ADR 0027）', async () => {
    expect(found(FACT_TIDY_SPEC)).toEqual([])
    let n = 0
    const { session: s, fake } = testSession(
      {
        intent: '{"commands":[]}',
        narration: BODY,
        // 每輪 3 條新的事實：第 8 輪時上一輪以前的有 21 條（多於 FACT_TIDY_AT），送整理
        extraction: () => {
          n++
          return JSON.stringify({ narrativeLine: `第${n}次在走廊和室友聊天`, characters: [{ id: 'roommate_zhou', role: 'present' }], facts: [`走廊的事${n}甲`, `走廊的事${n}乙`, `走廊的事${n}丙`] })
        },
        // 第一條過期、第二三條合併
        summarization: (req) => {
          const ids = [...req.user.matchAll(/\[(g\d+)\]/g)].map((m) => m[1]!)
          return JSON.stringify({ expired: ids.slice(0, 1), merged: [{ from: ids.slice(1, 3), text: '走廊的事都處理好了' }] })
        },
      },
      ALL_FIXTURE_MODULES,
      { world: (w) => ({ ...w, lore: [] }) },
    )
    const rs: Awaited<ReturnType<typeof runTurn>>[] = []
    for (let i = 0; i < 9; i++) rs.push(await runTurn(s, '在走廊和周以寧聊天'))
    const tidy = fake.calls.filter((c) => c.task === 'summarization')
    expect(tidy).toHaveLength(1)
    // 確認掃到了要守的段落
    for (const r of defaultPromptSet().tasks.summarization.rules) expect(tidy[0]!.system).toContain(rendered(r.text))
    for (const title of ['【現在】', '【要整理的已知事實】', '【最近的回合紀要（判斷用，不必整理）】', '【要寫的】']) expect(tidy[0]!.user).toContain(title)
    expect(tidy[0]!.user).toContain(FACT_TIDY_SPEC)
    expect(rs[7]!.memoryPrompts?.[0]?.user).toBe(tidy[0]!.user)
    // 整理的結果：第一條已經不成立、第二三條合併成一條
    expect(s.state.facts).toContain('走廊的事都處理好了')
    expect(s.state.facts).not.toContain('走廊的事1甲')
    expect(s.state.facts).not.toContain('走廊的事1乙')
    for (const c of fake.calls) {
      expect(found(c.system), `${c.task} system`).toEqual([])
      expect(found(c.user), `${c.task} user`).toEqual([])
    }
  })

  it('世界知識：只給敘事的知識片段前面的提示（NARRATOR_ONLY_NOTE；ADR 0023）', async () => {
    expect(found(NARRATOR_ONLY_NOTE)).toEqual([])
    const { session: s, fake } = testSession(
      { intent: '{"commands":[]}', narration: BODY, extraction: '{}' },
      ALL_FIXTURE_MODULES,
      // 世界書換成一條中性的、只給敘事的條目：只看程式加上的提示
      { world: (w) => ({ ...w, lore: [{ id: 'k1', name: '走廊', category: 'knowledge', keys: ['走廊'], content: '走廊盡頭的門通往頂樓。', constant: false, enabled: true, order: 1, audience: 'narrator' }] }) },
    )
    const r = await runTurn(s, '走到走廊盡頭看看')
    expect(r.prompts.narration.user).toContain(`${NARRATOR_ONLY_NOTE}\n〈走廊〉`)
    for (const c of fake.calls) {
      expect(found(c.system), `${c.task} system`).toEqual([])
      expect(found(c.user), `${c.task} user`).toEqual([])
    }
  })

  it('S-1：魔都迷途實際載入的模組（lustincity.modules）送出的每一個 prompt：意圖解析、正文、萃取（合成與拆開）、整理記憶', async () => {
    const DAY = 24 * 60
    const { session: s, fake } = testSession(
      {
        intent: inSequence(
          // 換裝、花錢、移動；不認得的參數（拒絕理由也會進判定摘要）
          JSON.stringify({ commands: [{ type: 'equip_outfit', params: { preset: 'pre_work' } }, { type: 'spend', params: { amount: 30, what: '地鐵和咖啡' } }, { type: 'move', params: { to: 'riverside_office' } }] }),
          // 含糊的借錢（確認請求）、錢不夠的花費（拒絕理由）
          JSON.stringify({ commands: [{ type: 'borrow', params: { from: 'roommate_zhou', amount: 500 }, ask: true }, { type: 'spend', params: { amount: 999999, what: '名牌包' } }] }),
          // 睡覺
          JSON.stringify({ commands: [{ type: 'sleep', params: {} }] }),
          '{"commands":[]}',
        ),
        narration: BODY,
        extraction: inSequence(
          // 各模組萃取用得到的指令：狀態標籤、經歷、物品、記號、衣物、關係
          JSON.stringify({
            narrativeLine: '面試前在便利店買了早餐',
            commands: [
              { type: 'add_status_tag', params: { name: '感冒', hours: 48, staminaMax: -10, look: '鼻子有點紅', visible: true } },
              { type: 'record_experience', params: { key: '第一次面試', context: '第一次去公司面試' } },
              { type: 'create_item', params: { name: '便利店飯糰' } },
              { type: 'use_item', params: { item: '便利店飯糰' } },
              { type: 'mark_item', params: { item: '白色襯衫', mark: '濕了', note: '被雨淋濕' } },
              { type: 'take_off', params: { item: '絲襪' } },
              { type: 'adjust_relation', params: { npc: 'roommate_zhou', affinity: 3, trust: 2 } },
              { type: 'set_attitude', params: { npc: 'roommate_zhou', attitude: '把主角當成需要照顧的室友' } },
              { type: 'modify_stress', params: { delta: 5 } },
            ],
          }),
          '{}',
        ),
        summarization: '{"text":"這段時間主角去面試、跟室友借了錢。","keyFacts":["主角跟室友借了錢"]}',
      },
      lustincity.modules,
      // 世界書是玩家的資料（照原樣用）；這裡看程式、模組與內建資料產生的文字
      { world: (w) => ({ ...w, lore: [] }) },
    )
    const r1 = await runTurn(s, '換好衣服去面試')
    const r2 = await runTurn(s, '跟以寧借五百塊，再去買那個包')
    const r3 = await runTurn(s, '回家睡覺')
    // 等到月底：固定支出、逾期、行事曆、壓力的鉤子；拆成三個萃取請求
    s.ai.config.extractionSplit = true
    const r4 = await runTurn(s, '這個月都待在家裡投履歷', { commands: [{ type: 'wait', params: { minutes: 29 * DAY - s.state.time, activity: '投履歷' } }] })
    expect(r4.extractionPrompts).toHaveLength(3)

    // 確認這次掃描真的涵蓋了模組的文字：各模組的狀態片段、指令說明、確認請求、拒絕理由、鉤子
    const ids = lustincity.modules.map((m) => m.id)
    for (const id of ['body', 'economy', 'inventory', 'wardrobe', 'relations']) expect(ids).toContain(id)
    const all = (r: typeof r1) => JSON.stringify([r.prompts, r.extractionPrompts ?? []])
    for (const line of ['精力', '現金', '主角的模樣', '隨身']) expect(all(r1)).toContain(line)
    for (const cmd of ['spend', 'borrow', 'equip_outfit', 'sleep']) expect(r1.prompts.intent!.user).toContain(cmd)
    for (const cmd of ['add_status_tag', 'use_item', 'mark_item', 'adjust_relation', 'set_attitude']) expect(r1.prompts.extraction!.user).toContain(cmd)
    expect(r2.pending.length).toBeGreaterThan(0)
    expect(r2.rejected.length).toBeGreaterThan(0)
    expect(r2.prompts.narration.user).toContain('沒有發生的行動')
    expect(r3.prompts.intent!.user).toContain('等玩家回答的事')
    expect(all(r4)).toContain('房租')

    const tasks = new Set(fake.calls.map((c) => c.task))
    for (const t of ['intent', 'narration', 'extraction']) expect(tasks.has(t as never), t).toBe(true)
    for (const c of fake.calls) {
      expect(found(c.system), `${c.task} system`).toEqual([])
      expect(found(c.user), `${c.task} user`).toEqual([])
    }
  })
})
