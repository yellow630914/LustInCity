// M2 的驗收目標（dev/plan.md）：50 輪後重遇的角色，能正確提起以前的事。假的 AI 跑 52 輪的長局（ADR 0010）。
// 跑法（engine/）：npx vitest run tests/pending/M2-longplay.test.ts
// 前置：M2-retrieval、M2-chapter、M2-entity、M2-knowledge 全部完成（這是 M2 收尾的總驗收；真 AI 的版本見 dev/work/M2-whitebox.md）。
//
// 劇情：第 1–2 輪在四季國際中心 1F 大堂酒吧向阿Ken借兩百元、聊到他老家在漁村；第 3 輪回合租房；
// 第 4–50 輪在合租房和周以寧過日子（每輪一條周以寧的筆記，會觸發合併；每 4 輪睡一覺推進時間；15 輪一章）；
// 第 51 輪回到大堂酒吧（預算收緊），第 52 輪主動問借的錢。
// 引擎要保證的：阿Ken在場時檔案帶著借錢與漁村；重要的舊紀要（第 2 輪）想得起來；預算守得住；章節與合併有發生；重播與存讀檔一致。
//
// 工單完成前，還不存在的模組與匯出以 @ts-ignore 引入、新欄位以 any 讀取，讓 `npm run typecheck` 不變紅。

import { describe, expect, it } from 'vitest'
import type { ChatRequest } from '../../src/ai/types'
import type { Session } from '../../src/pipeline/session'
import { runTurn, type TurnResult } from '../../src/pipeline/turn'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from '../helpers'
// @ts-ignore 工單完成前還不存在（M2-chapter：modules/core/memory.ts）
import { MEMORY_ID } from '../../src/modules/core/memory'

/* eslint-disable @typescript-eslint/no-explicit-any */
const any = (x: unknown) => x as any

const KEN = { id: 'bartender_ken', name: '阿Ken', role: 'present' }
const ZHOU = { id: 'roommate_zhou', name: '周以寧', role: 'present' }
const note = (who: { id: string; name: string }, text: string, importance: number) => ({ id: who.id, name: who.name, note: text, importance })
const MOVE = (to: string, recall?: string[]) => JSON.stringify({ commands: [{ type: 'move', params: { to } }], summary: '移動', ...(recall ? { recall } : {}) })

const LOAN_NOTE = '借給主角兩百元，說好月底還'
const HOME_NOTE = '老家在海邊的漁村'

function intentFor(t: number): string {
  if (t === 1) return MOVE('fsic_1f')
  if (t === 3) return MOVE('old_compound')
  if (t === 51) return MOVE('fsic_1f', ['阿Ken'])
  if (t === 52) return JSON.stringify({ commands: [], summary: '問借的錢', recall: ['阿Ken', '借的錢', '兩百元'] })
  return '{"commands":[]}'
}

function extractionFor(t: number): Record<string, unknown> {
  if (t === 1) return { narrativeLine: '主角第一次走進大堂酒吧，和調酒師阿Ken搭上話', characters: [KEN] }
  if (t === 2)
    return {
      narrativeLine: '阿Ken借給主角兩百元，說好月底還；他說老家在海邊的漁村',
      characters: [KEN],
      npcNotes: [note(KEN, LOAN_NOTE, 4), note(KEN, HOME_NOTE, 3)],
      facts: ['主角欠阿Ken兩百元'],
      importance: 4,
    }
  if (t === 3) return { narrativeLine: '主角搭地鐵回到合租房', characters: [ZHOU] }
  if (t >= 51) return { narrativeLine: '主角在大堂酒吧和阿Ken說話', characters: [KEN] }
  return {
    narrativeLine: `主角和周以寧在合租房聊天（第${t}輪）`,
    characters: [ZHOU],
    npcNotes: [note(ZHOU, `第${t}輪聊到她公司的事`, 2)],
    facts: [`第${t}輪的小事`],
    ...(t % 4 === 0 ? { scene: { minutes: 600 } } : {}),
  }
}

/** 假的摘要：人物筆記的整理保留兩條；章節摘要照紀要裡有沒有阿Ken寫 */
function summarize(req: ChatRequest): string {
  if (req.user.includes('要整理的人物筆記')) {
    return JSON.stringify({ facts: [{ text: '周以寧常聊她公司的事', importance: 2 }, { text: '周以寧是精打細算的室友', importance: 3 }] })
  }
  const turns = [...req.user.matchAll(/第 (\d+) 輪〔/g)].map((m) => Number(m[1]))
  const range = `第${Math.min(...turns)}到${Math.max(...turns)}輪`
  return JSON.stringify({
    text: req.user.includes('阿Ken') ? `${range}：主角向大堂酒吧的阿Ken借了兩百元，之後在合租房和周以寧過日子。` : `${range}：主角在合租房和周以寧過日子。`,
    keyFacts: req.user.includes('阿Ken') ? ['主角欠阿Ken兩百元，說好月底還'] : [],
  })
}

const BODY = (t: number) => `（第 ${t} 輪）` + '窗外的雨下個不停，樓道裡有人拖著行李箱經過。'.repeat(12)
const INPUT = (t: number) => (t === 1 ? '我去四季國際中心的大堂酒吧' : t === 2 ? '我跟阿Ken借兩百元，說好月底還他' : t === 3 ? '我回合租房' : t === 51 ? '我去大堂酒吧找阿Ken' : t === 52 ? '我問阿Ken：上次借的錢，月底還可以嗎？' : '和周以寧聊天')

describe('M2 驗收：50 輪後重遇的角色，能正確提起以前的事', () => {
  it('假的 AI 長局（52 輪）', { timeout: 120_000 }, async () => {
    let s: Session
    const { session, fake } = testSession(
      any({
        intent: () => intentFor(s.state.turn),
        narration: () => BODY(s.state.turn),
        extraction: () => JSON.stringify(extractionFor(s.state.turn)),
        summarization: summarize,
      }),
    )
    s = session
    const results: TurnResult[] = []
    for (let t = 1; t <= 50; t++) results.push(await runTurn(s, INPUT(t)))

    // ---- 50 輪之後的記憶狀態 ----
    const chapters = (s.state.modules[MEMORY_ID] as { chapters: { fromTurn: number; toTurn: number }[] }).chapters
    expect(chapters.length).toBeGreaterThanOrEqual(3)
    expect(chapters[0]!.fromTurn).toBe(1)
    for (let i = 1; i < chapters.length; i++) expect(chapters[i]!.fromTurn).toBe(chapters[i - 1]!.toTurn + 1)
    expect(s.state.events.some((e) => e.type === 'npc_facts_merged')).toBe(true)
    const zhouActive = (any(s.state.npcs.roommate_zhou).facts as { supersededBy?: string }[]).filter((f) => !f.supersededBy)
    expect(zhouActive.length).toBeLessThanOrEqual(12)
    const kenFacts = (any(s.state.npcs.bartender_ken).facts as { text: string; supersededBy?: string }[]).filter((f) => !f.supersededBy).map((f) => f.text)
    expect(kenFacts).toEqual(expect.arrayContaining([LOAN_NOTE, HOME_NOTE]))
    // 沒有失敗的整理
    expect(results.flatMap((r) => r.warnings).filter((w) => /摘要失敗|筆記失敗/.test(w))).toEqual([])

    // ---- 第 51 輪：回到大堂酒吧，預算收緊 ----
    s.ai.config.contextBudget = results.at(-1)!.prompts.narration.pack.protectedTokens + 4000
    const r51 = await runTurn(s, INPUT(51))
    expect(s.state.locationId).toBe('fsic_1f')
    const p51 = r51.prompts.narration
    // 在場人物的檔案（保護類，一律載入）帶著 50 輪前的事
    const present = p51.user.slice(p51.user.indexOf('【在場人物】'))
    expect(present).toContain(LOAN_NOTE)
    expect(present).toContain(HOME_NOTE)
    // 重要的舊紀要（第 2 輪，重要度 4）想得起來；被章節涵蓋的普通紀要不重複
    const mem = p51.pack.memory.map((u) => u.id)
    expect(mem).toContain('rec:rec2')
    expect(mem.filter((id) => id.startsWith('ch:')).length).toBeGreaterThanOrEqual(3)
    expect(mem).not.toContain('rec:rec5')
    const why = any(p51).recall.items.find((x: { id: string }) => x.id === 'rec:rec2')
    expect(why.reasons).toContain('在場：阿Ken')
    // 預算守得住，而且真的有在選（沒有把 50 輪全部塞進去）
    expect(p51.pack.totalTokens).toBeLessThanOrEqual(s.ai.config.contextBudget)
    expect(p51.pack.recent.length).toBeLessThan(50)

    // ---- 第 52 輪：主動問借的錢（回想線索） ----
    const r52 = await runTurn(s, INPUT(52))
    expect(any(r52.brief).recall).toEqual(['阿Ken', '借的錢', '兩百元'])
    const rec2 = any(r52.prompts.narration).recall.items.find((x: { id: string }) => x.id === 'rec:rec2')
    expect(rec2.status).toBe('included')
    expect(rec2.reasons.find((x: string) => x.startsWith('回想線索'))).toContain('阿Ken')
    expect(r52.prompts.narration.user).toContain('兩百元')

    // ---- 重播與存讀檔 ----
    const calls = fake.calls.length
    eachBranchReplays(s)
    expect(fake.calls.length).toBe(calls)
    expect(coreOf(saveAndLoad(s).state)).toEqual(coreOf(s.state))
  })
})
