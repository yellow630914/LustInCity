// M2 邊界測試找到的問題的重現（dev/bugs/2026-12-16-M2-BND-10～15.md）。主套件不跑；修好後這些測試會通過，
// 屆時把 tests/boundary/m2-memory.test.ts、m2-pack.test.ts 對應的 it.fails 改回 it，這個檔可以刪掉。
// 跑法（engine/）：npx vitest run tests/pending/bug-boundary-m2.test.ts

import { describe, expect, it } from 'vitest'
import type { ChatRequest } from '../../src/ai/types'
import { migrateNpc, type NpcState } from '../../src/core/state'
import { MINUTES_PER_DAY } from '../../src/core/types'
import type { MemoryItem, RecallQuery } from '../../src/kernel/types'
import { MEMORY_ID } from '../../src/modules/core/memory'
import { undoChange } from '../../src/pipeline/changes'
import { rankMemory, recallMemory } from '../../src/pipeline/memory'
import { createSession, type Session } from '../../src/pipeline/session'
import { saveGame } from '../../src/pipeline/timeline'
import { runTurn } from '../../src/pipeline/turn'
import type { LoreEntry } from '../../src/world/types'
import { testSession } from '../helpers'

/* eslint-disable @typescript-eslint/no-explicit-any */
const any = (x: unknown) => x as any

const ZHOU_ID = 'roommate_zhou'
const ZHOU = { id: ZHOU_ID, name: '周以寧', role: 'present' }

/** 每輪的萃取依 plan[輪次]（預設：周以寧在場）；summarization 依請求回應 */
function story(plan: Record<number, (s: Session) => Record<string, unknown>>, summarization: (req: ChatRequest) => string = () => '{}') {
  let s: Session
  const { session } = testSession(
    any({
      intent: '{"commands":[]}',
      narration: () => `第 ${s.state.turn} 輪的正文。`,
      extraction: () => JSON.stringify({ narrativeLine: `第${s.state.turn}輪`, characters: [ZHOU], ...(plan[s.state.turn]?.(s) ?? {}) }),
      summarization,
    }),
  )
  s = session
  return session
}

describe('M2-BND-10：打分遇到不是有限數字的重要度或時間', () => {
  it('重要度 NaN、時間 NaN：分數仍是有限的數字，排序與輸入順序無關', () => {
    const q: RecallQuery = { task: 'narration', text: '', focus: [], turn: 1, time: 1000, location: 'x', present: [], mentioned: [] }
    const items: MemoryItem[] = [
      { id: 'a', kind: 'record', text: '甲', importance: NaN, time: 1000 },
      { id: 'b', kind: 'record', text: '乙', importance: 3, time: NaN },
      { id: 'c', kind: 'record', text: '丙', importance: 5, time: 1000 },
    ]
    const r1 = rankMemory(items, q)
    for (const x of r1) expect(Number.isFinite(x.score), x.item.id).toBe(true) // 實際：a、b 的分數是 NaN
    expect(rankMemory([...items].reverse(), q).map((x) => x.item.id)).toEqual(r1.map((x) => x.item.id))
  })
})

describe('M2-BND-11：人物筆記的對象不在狀態裡時靜靜丟掉', () => {
  it('世界包還沒登場的阿Ken：角色一段沒有列出他，筆記要記下（或至少警告）；名單上沒有的 id 要警告', async () => {
    const s = story({ 1: () => ({ npcNotes: [{ id: 'bartender_ken', name: '阿Ken', note: '阿Ken借給主角兩百元' }, { id: 'npc_nobody', note: '沒有這個人' }] }) })
    const r = await runTurn(s, '想起阿Ken')
    const recorded = ((any(s.state.npcs.bartender_ken)?.facts ?? []) as { text: string }[]).some((f) => f.text === '阿Ken借給主角兩百元')
    expect(recorded || r.warnings.some((w) => w.includes('阿Ken'))).toBe(true) // 實際：沒記、沒警告
    expect(r.warnings.some((w) => w.includes('npc_nobody') || w.includes('不在名單上'))).toBe(true) // 實際：沒警告
  })
})

describe('M2-BND-12：撤銷取代之後出現兩條同樣文字的有效事實', () => {
  it('第 1 輪「欠房租」；第 2 輪「房租還清了」取代它、又寫一次「欠房租」；撤銷「房租還清了」→「欠房租」只能有一條有效的', async () => {
    let a = ''
    const s = story({
      1: () => ({ npcNotes: [{ id: ZHOU_ID, note: '欠房租' }] }),
      2: (s) => {
        a = ((any(s.state.npcs[ZHOU_ID]).facts ?? []) as { id: string; text: string }[]).find((f) => f.text === '欠房租')!.id
        return { npcNotes: [{ id: ZHOU_ID, note: '房租還清了', replaces: a }, { id: ZHOU_ID, note: '欠房租' }] }
      },
    })
    await runTurn(s, '聊天')
    await runTurn(s, '聊天')
    const b = s.state.events.find((e) => e.type === 'npc_noted' && e.payload.note === '房租還清了')!
    expect(undoChange(s, b.id).ok).toBe(true)
    const act = ((any(s.state.npcs[ZHOU_ID]).facts ?? []) as { text: string; supersededBy?: string }[]).filter((f) => !f.supersededBy)
    expect(act.filter((f) => f.text === '欠房租')).toHaveLength(1) // 實際：2 條
  })
})

describe('M2-BND-13：預算吃緊時最近 3 章沒有一律帶入', () => {
  it('4 章之後，預算只夠最近正文＋兩章多：ch2（第 3 近的章）也要在記憶裡', async () => {
    const week = () => ({ scene: { minutes: 7 * MINUTES_PER_DAY } })
    const plan: Record<number, () => Record<string, unknown>> = {}
    for (let t = 1; t <= 12; t++) plan[t] = week
    let k = 0
    const s = story(plan, (req) => (req.user.includes('要壓縮的回合紀要') ? JSON.stringify({ text: `第${++k}章：${'這一週主角在合租房裡過日子。'.repeat(40)}`, keyFacts: [] }) : '{}'))
    for (let i = 0; i < 13; i++) await runTurn(s, '過日子')
    expect(((s.state.modules[MEMORY_ID] as any).chapters as unknown[]).length).toBe(4)
    const probe = await runTurn(s, '過日子')
    const pack = probe.prompts.narration.pack
    const chapterTokens = pack.memory.find((u) => u.id === 'ch:ch4')!.tokens ?? 0
    const recentTokens = pack.recent.reduce((a, u) => a + (u.tokens ?? 0), 0)
    s.ai.config.contextBudget = pack.protectedTokens + recentTokens + 2 * chapterTokens + 80
    const r = await runTurn(s, '過日子')
    expect(r.prompts.narration.pack.memory.map((u) => u.id)).toEqual(expect.arrayContaining(['ch:ch4', 'ch:ch3', 'ch:ch2'])) // 實際：只有 ch4、ch3
  })
})

describe('M2-BND-14：條目名稱含觸發詞時，無關的知識片段也被送出', () => {
  it('名稱「茶館」、觸發詞「茶館」：玩家說「去茶館點烏龍」只送概述與烏龍那段', () => {
    const sec = (title: string, word: string) => [`# ${title}`, ...Array.from({ length: 6 }, (_, i) => `${word}第${i}行：${word}${word}${word}的說明，內容足夠長，${'描述'.repeat(10)}`)].join('\n')
    const content = [sec('概述', '城北'), sec('一', '紅茶'), sec('二', '綠茶'), sec('三', '烏龍'), sec('四', '普洱')].join('\n')
    const entry: LoreEntry = any({ id: 'tea', name: '茶館', category: 'knowledge', keys: ['茶館'], content, constant: false, enabled: true, order: 100 })
    const { session: s } = testSession(any({}), [], { world: (w) => ({ ...w, lore: [...w.lore, entry] }) })
    const ids = recallMemory(s, 'narration', { text: '去茶館點烏龍' })
      .ranked.map((r) => r.item.id)
      .filter((id) => id.startsWith('kn:tea#'))
      .sort()
    expect(ids).toEqual(['kn:tea#0', 'kn:tea#3']) // 實際：多了 kn:tea#1（只因為每段開頭都有〈茶館〉）
  })
})

describe('M2-BND-15：舊存檔的 notes 有同樣的文字時轉成兩條同樣的有效事實', () => {
  it('migrateNpc：["欠房租", "欠房租", " 欠房租 "] → 只有一條', () => {
    const n = any({ id: 'n1', name: '甲', age: 20, description: '', origin: 'narrative', notes: ['欠房租', '欠房租', ' 欠房租 '] }) as NpcState
    migrateNpc(n)
    expect(n.facts.map((f) => f.text)).toEqual(['欠房租']) // 實際：三條 fo1、fo2、fo3
  })

  it('讀進一個人物 notes 有重複的舊存檔：周以寧的有效事實沒有重複的文字', async () => {
    const s = story({})
    await runTurn(s, '和周以寧聊天')
    const data = JSON.parse(JSON.stringify(saveGame(s)))
    const zhou = data.state.npcs[ZHOU_ID]
    zhou.notes = ['欠房租', '欠房租']
    delete zhou.facts
    const loaded = createSession({ world: s.world, prompts: s.prompts, ai: s.ai, modules: [], state: data.state })
    const texts = loaded.state.npcs[ZHOU_ID]!.facts.filter((f) => !f.supersededBy).map((f) => f.text)
    expect(texts).toEqual([...new Set(texts)])
  })
})
