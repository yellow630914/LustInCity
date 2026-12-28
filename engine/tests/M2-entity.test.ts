// 工單 dev/work/M2-entity.md 的驗收測試：人物事實（重要度、取代、撤銷、合併）、人物檔案、舊存檔（ADR 0010、0024）。
// 跑法（engine/）：npx vitest run tests/M2-entity.test.ts
// 前置：M1-entities（萃取以 id 回報人物）、M2-retrieval、M2-chapter。
//
// 萃取的人物寫法同時給 id 與 name（M1-entities 之後以 id 為準，舊寫法以 name 比對），兩種都能過。
//
// 修訂（2026-12-16，ADR 0019、0021、0023、0024）：對 AI 輸出的條數與長度要求寫在提示詞，程式只做結構檢查與寬鬆的安全網。
// 筆記與整理後的事實不截到 40 字（安全網 NPC_FACT_TEXT_MAX 200）；整理後的條數不截（MERGE_TO 拿掉，「最多 6 條」寫在
// NPC_MERGE_SPEC）。送整理請求的時機（MERGE_AT、MERGE_PER_TURN）與檔案帶幾條（PROFILE_FACTS）留在程式。

import { describe, expect, it } from 'vitest'
import type { ChatRequest } from '../src/ai/types'
import { turnChanges, undoChange } from '../src/pipeline/changes'
import { createSession, moduleCtx, type Session } from '../src/pipeline/session'
import { saveGame } from '../src/pipeline/timeline'
import { runTurn, type TurnResult } from '../src/pipeline/turn'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'
import { NPC_FACT_TEXT_MAX, PROFILE_FACTS } from '../src/modules/core/people'
import * as maintain from '../src/pipeline/maintain'
import { MERGE_AT, MERGE_PER_TURN, NPC_MERGE_SPEC } from '../src/pipeline/maintain'
import { recallMemory } from '../src/pipeline/memory'

/* eslint-disable @typescript-eslint/no-explicit-any */
const any = (x: unknown) => x as any

const ZHOU_ID = 'roommate_zhou'
const ZHOU = { id: ZHOU_ID, name: '周以寧', role: 'present' }
const KEN = { id: 'bartender_ken', name: '阿Ken', role: 'present' }
const note = (who: { id: string; name: string }, text: string, more: Record<string, unknown> = {}) => ({ id: who.id, name: who.name, note: text, ...more })

type Fact = { id: string; text: string; turn: number; time?: number; importance: number; supersededBy?: string; mergedFrom?: string[] }
const factsOf = (s: Session, id = ZHOU_ID) => (any(s.state.npcs[id])?.facts ?? []) as Fact[]
const active = (s: Session, id = ZHOU_ID) => factsOf(s, id).filter((f) => !f.supersededBy)
const factId = (s: Session, text: string, id = ZHOU_ID) => factsOf(s, id).find((f) => f.text === text)!.id
const profile = (s: Session, id = ZHOU_ID, opts?: unknown) => moduleCtx(s).query<string>('core.people.profile', id, opts)!

/** 每輪的萃取依 plan[輪次]；摘要任務（章節或人物筆記）由 summarization 回應 */
function story(plan: Record<number, (s: Session) => Record<string, unknown>>, summarization?: (req: ChatRequest) => string) {
  let s: Session
  const { session, fake } = testSession(
    any({
      intent: '{"commands":[]}',
      narration: () => `第 ${s.state.turn} 輪的正文。`,
      extraction: () => JSON.stringify({ narrativeLine: `第${s.state.turn}輪`, characters: [ZHOU], ...(plan[s.state.turn]?.(s) ?? {}) }),
      summarization: summarization ?? (() => '{}'),
    }),
  )
  s = session
  return { session, fake }
}

async function play(s: Session, n: number, input = '和周以寧聊天'): Promise<TurnResult[]> {
  const out: TurnResult[] = []
  for (let i = 0; i < n; i++) out.push(await runTurn(s, input))
  return out
}

describe('M2-entity：人物事實', () => {
  it('萃取的筆記帶重要度變成事實；沒給時 3；同樣的話不重複；notes 欄位拿掉了', async () => {
    const { session: s } = story({
      1: () => ({ npcNotes: [note(ZHOU, '下個月要搬去濱江金融區', { importance: 4 }), note(ZHOU, '喜歡半夜敷面膜追劇')] }),
      2: () => ({ npcNotes: [note(ZHOU, '喜歡半夜敷面膜追劇'), note(ZHOU, '重要度亂寫的筆記', { importance: 'x' }), note(ZHOU, '重要度超過上限', { importance: 9 })] }),
    })
    await play(s, 2)
    const fs = factsOf(s)
    expect(fs.map((f) => [f.text, f.importance, f.turn])).toEqual([
      ['下個月要搬去濱江金融區', 4, 1],
      ['喜歡半夜敷面膜追劇', 3, 1],
      ['重要度亂寫的筆記', 3, 2],
      ['重要度超過上限', 5, 2],
    ])
    for (const f of fs) {
      expect(f.id).toMatch(/^f\d+$/)
      expect(typeof f.time).toBe('number')
    }
    expect(new Set(fs.map((f) => f.id)).size).toBe(fs.length)
    expect('notes' in s.state.npcs[ZHOU_ID]!).toBe(false)
  })

  it('筆記的長度：要求寫在提示詞（E3「40 字內」），程式只截到安全網 200', async () => {
    expect(NPC_FACT_TEXT_MAX).toBe(200)
    const long = '記'.repeat(100)
    const huge = '超'.repeat(300)
    const { session: s, fake } = story({ 1: () => ({ npcNotes: [note(ZHOU, long), note(ZHOU, huge)] }) })
    await play(s, 1)
    expect(factsOf(s).map((f) => f.text)).toEqual([long, '超'.repeat(NPC_FACT_TEXT_MAX)])
    const ex = fake.calls.find((c) => c.task === 'extraction')!
    expect(ex.system + ex.user).toContain('每條 fact 與 note 不超過 40 字')
  })

  it('replaces 對不上這個人現在的筆記：新筆記照記、不取代，警告', async () => {
    const { session: s } = story({
      1: () => ({ npcNotes: [note(ZHOU, '下個月要搬去濱江金融區', { importance: 4 })] }),
      2: () => ({ npcNotes: [note(ZHOU, '已經和房東談好月底退租', { replaces: 'f99999' })] }),
    })
    const [, r2] = await play(s, 2)
    expect(active(s).map((f) => f.text)).toEqual(['下個月要搬去濱江金融區', '已經和房東談好月底退租'])
    expect(r2!.warnings.some((w) => w.includes('f99999'))).toBe(true)
  })

  it('萃取的提示詞有 importance 與 replaces 的說明', async () => {
    const { session: s, fake } = story({})
    await play(s, 1)
    const ex = fake.calls.find((c) => c.task === 'extraction')!
    expect(ex.user).toContain('"importance"')
    expect(ex.user).toContain('"replaces"')
  })

  it('取代：舊的不再出現在檔案；萃取的 prompt 看得到事實的 id，正文的看不到；變化寫出取代了什麼', async () => {
    const { session: s, fake } = story({
      1: () => ({ npcNotes: [note(ZHOU, '下個月要搬去濱江金融區', { importance: 4 })] }),
      2: (st) => ({ npcNotes: [note(ZHOU, '已經和房東談好月底退租', { importance: 4, replaces: factId(st, '下個月要搬去濱江金融區') })] }),
    })
    await play(s, 1)
    const oldId = factId(s, '下個月要搬去濱江金融區')
    // 第 2 輪萃取時，prompt 裡的在場人物帶著 id
    await play(s, 1)
    const ex2 = fake.calls.filter((c) => c.task === 'extraction')[1]!
    expect(ex2.user).toContain(`[${oldId}] 下個月要搬去濱江金融區`)
    const newId = factId(s, '已經和房東談好月底退租')
    expect(factsOf(s).find((f) => f.id === oldId)!.supersededBy).toBe(newId)
    expect(profile(s)).toContain('已經和房東談好月底退租')
    expect(profile(s)).not.toContain('搬去濱江')
    expect(turnChanges(s, 2).map((c) => c.text).join('\n')).toContain('（取代：下個月要搬去濱江金融區）')
    // 正文的 prompt 不帶 id，也不帶被取代的事實
    const r3 = (await play(s, 1))[0]!
    expect(r3.prompts.narration.user).not.toMatch(/\[f\d+\]/)
    expect(r3.prompts.narration.user).not.toContain('搬去濱江')
    expect(r3.prompts.narration.user).toContain('已經和房東談好月底退租')
  })

  it('撤銷：新事實移除，被它取代的舊事實回來', async () => {
    const { session: s } = story({
      1: () => ({ npcNotes: [note(ZHOU, '下個月要搬去濱江金融區', { importance: 4 })] }),
      2: (st) => ({ npcNotes: [note(ZHOU, '已經和房東談好月底退租', { importance: 4, replaces: factId(st, '下個月要搬去濱江金融區') })] }),
    })
    await play(s, 2)
    const line = turnChanges(s, 2).find((c) => c.text.includes('已經和房東談好月底退租'))!
    expect(line.undoable).toBe(true)
    expect(undoChange(s, line.eventId).ok).toBe(true)
    expect(factsOf(s).map((f) => f.text)).toEqual(['下個月要搬去濱江金融區'])
    expect(active(s)).toHaveLength(1)
    expect(profile(s)).toContain('下個月要搬去濱江金融區')
    eachBranchReplays(s)
  })

  it('人物檔案：第一行是名字、年齡、描述；只放重要度最高的 8 條，依時間排；可以帶 id', async () => {
    expect(PROFILE_FACTS).toBe(8)
    const imp = [5, 1, 4, 3, 2, 5, 1, 4, 3, 2]
    const { session: s } = story({ 1: () => ({ npcNotes: imp.map((v, i) => note(ZHOU, `第${i + 1}條筆記`, { importance: v })) }) })
    await play(s, 1)
    const lines = profile(s).split('\n')
    const s0 = s.world
    expect(lines[0]).toBe(`周以寧（24 歲）：${s0.characters[ZHOU.id]!.description}`)
    expect(lines).toHaveLength(1 + 8)
    // 重要度 1 的兩條（第 2、7 條）不在檔案裡；其他依原本的順序
    expect(lines.slice(1).map((l) => l.match(/第(\d+)條筆記/)![1])).toEqual(['1', '3', '4', '5', '6', '8', '9', '10'])
    expect(lines[1]).toMatch(/^- 第1條筆記（9\/1（週一，第 1 天））$/)
    const withIds = profile(s, ZHOU_ID, { ids: true }).split('\n')
    expect(withIds[1]).toMatch(/^- \[f\d+\] 第1條筆記/)
    // 在場人物（狀態區，保護類）用的就是這個檔案
    const r = (await play(s, 1))[0]!
    expect(r.prompts.narration.user).toContain(lines[1]!)
    // 沒排進檔案的（第 2、7 條）不在狀態區的檔案裡，是記憶檢索的候選（P-8、ADR 0027）：每條一段，照分數載入
    const { ranked } = recallMemory(s, 'narration', { text: '' })
    const extra = ranked.filter((x) => x.item.id.startsWith(`nf:${ZHOU_ID}:`)).map((x) => x.item)
    expect(extra.map((x) => x.text).sort()).toEqual([expect.stringMatching(/^周以寧：第2條筆記（9\/1（週一，第 1 天/), expect.stringMatching(/^周以寧：第7條筆記（9\/1（週一，第 1 天/)].sort())
    // 人物分數不算（在場只決定是不是候選）；相關度只比對事實本身（M2-WB-07、ADR 0032）
    for (const x of extra) expect([x.kind, x.importance, x.entities, x.mentions]).toEqual(['fact', 1, undefined, undefined])
    expect(extra.map((x) => x.matchText).sort()).toEqual(['第2條筆記', '第7條筆記'])
  })

  it('最後出現的時間', async () => {
    const { session: s } = story({})
    await play(s, 1)
    const t1 = any(s.state.npcs[ZHOU_ID]).lastSeenTime
    expect(typeof t1).toBe('number')
    await play(s, 1)
    expect(any(s.state.npcs[ZHOU_ID]).lastSeenTime).toBeGreaterThan(t1)
  })

  it('沒在場、被提到的人物：檔案（含事實）是記憶段，重要度取有效事實的最高值', async () => {
    let s: Session
    const { session } = testSession({
      intent: () => (s.state.turn === 1 ? '{"commands":[{"type":"move","params":{"to":"fsic_1f"}}]}' : '{"commands":[{"type":"move","params":{"to":"old_compound"}}]}'),
      narration: '你和阿Ken聊了幾句。',
      extraction: () =>
        s.state.turn === 1
          ? JSON.stringify({ narrativeLine: '阿Ken借錢給主角', characters: [KEN], npcNotes: [note(KEN, '借給主角兩百元，說好月底還', { importance: 4 }), note(KEN, '老家在海邊的漁村')] })
          : JSON.stringify({ narrativeLine: '主角回到合租房', characters: [ZHOU] }),
    })
    s = session
    await runTurn(s, '我去大堂酒吧找阿Ken')
    await runTurn(s, '我回家')
    const { ranked } = recallMemory(s, 'narration', { text: '我想起阿Ken' })
    const ken = ranked.find((x: { item: { id: string } }) => x.item.id === 'ent:bartender_ken')!.item
    expect(ken.text).toContain('借給主角兩百元，說好月底還')
    expect(ken.text).toContain('老家在海邊的漁村')
    expect(ken.importance).toBe(4)
    expect(ken.time).toBe(any(s.state.npcs.bartender_ken).lastSeenTime)
  })
})

describe('M2-entity：合併', () => {
  const MERGED = JSON.stringify({ facts: [{ text: '周以寧是精打細算的行政助理', importance: 3 }, { text: '周以寧下個月要搬走', importance: 4 }] })
  const notes = (from: number, n: number) => Array.from({ length: n }, (_, i) => note(ZHOU, `第${from + i}條筆記`))
  const isMerge = (req: ChatRequest) => req.user.includes('要整理的人物筆記')

  it('常數：送整理請求的時機留在程式；整理成幾條、每條多長寫在提示詞（NPC_MERGE_SPEC），程式不截', () => {
    expect([MERGE_AT, MERGE_PER_TURN]).toEqual([12, 2])
    expect('MERGE_TO' in maintain).toBe(false)
    expect(NPC_MERGE_SPEC).toContain('最多 6 條')
    expect(NPC_MERGE_SPEC).toContain('40 字內')
  })

  it('有效事實超過 12 條時請 AI 合併（只整理上一輪以前記下的，ADR 0026）：舊的標成被合併、不再出現在檔案；prompt 列出每條事實的 id', async () => {
    const { session: s, fake } = story({ 1: () => ({ npcNotes: notes(1, 7) }), 2: () => ({ npcNotes: notes(8, 6) }) }, (req) => (isMerge(req) ? MERGED : '{}'))
    const [r1, r2b, r2] = await play(s, 3)
    expect(any(r1).memoryPrompts).toBeUndefined() // 7 條，還不用合併
    expect(any(r2b).memoryPrompts).toBeUndefined() // 第 2 輪的 6 條這一輪還可以撤銷，下一輪才整理
    const before = factsOf(s).filter((f) => f.text.startsWith('第'))
    expect(before).toHaveLength(13)
    const merges = fake.calls.filter((c) => (c.task as string) === 'summarization' && isMerge(c))
    expect(merges).toHaveLength(1)
    expect(merges[0]!.user).toContain('周以寧（24 歲）')
    for (const f of before) expect(merges[0]!.user).toContain(`[${f.id}] ${f.text}（重要度 3`)
    expect(any(r2).memoryPrompts.some((p: { user: string }) => p.user.includes('要整理的人物筆記'))).toBe(true)
    // 結果
    const now = active(s)
    expect(now.map((f) => f.text)).toEqual(['周以寧是精打細算的行政助理', '周以寧下個月要搬走'])
    expect(now[0]!.mergedFrom!.sort()).toEqual(before.map((f) => f.id).sort())
    for (const f of factsOf(s).filter((x) => x.text.startsWith('第'))) expect(f.supersededBy).toBe(now[0]!.id)
    const ev = s.state.events.filter((e) => e.type === 'npc_facts_merged')
    expect(ev).toHaveLength(1)
    expect(profile(s)).not.toContain('第1條筆記')
    expect(profile(s)).toContain('周以寧下個月要搬走')
    // 「要寫的」就是 NPC_MERGE_SPEC
    expect(merges[0]!.user).toContain(NPC_MERGE_SPEC)
  })

  it('整理後的條數與長度不截（要求在提示詞）：AI 寫 8 條就記 8 條，41–200 字照記，超過 200 才截；重要度省略時取被合併的最高值', async () => {
    const eight = Array.from({ length: 8 }, (_, i) => ({ text: i === 0 ? '長'.repeat(60) : i === 1 ? '爆'.repeat(250) : `整理後第${i + 1}條`, ...(i === 2 ? {} : { importance: 2 }) }))
    const { session: s } = story({ 1: () => ({ npcNotes: [...notes(1, 12), note(ZHOU, '第13條筆記', { importance: 5 })] }) }, (req) => (isMerge(req) ? JSON.stringify({ facts: eight }) : '{}'))
    await play(s, 2)
    const now = active(s)
    expect(now).toHaveLength(8)
    expect(now[0]!.text).toBe('長'.repeat(60))
    expect(now[1]!.text).toBe('爆'.repeat(NPC_FACT_TEXT_MAX))
    expect(now[2]!.importance).toBe(5)
  })

  it('整理後的事實全都是整理產生的：就算還超過 12 條，下一輪也不重送；有新的事實進來才再整理', async () => {
    const many = JSON.stringify({ facts: Array.from({ length: 13 }, (_, i) => ({ text: `整理後第${i + 1}條`, importance: 3 })) })
    const { session: s, fake } = story({ 1: () => ({ npcNotes: notes(1, 13) }), 3: () => ({ npcNotes: [note(ZHOU, '新的一條')] }) }, (req) => (isMerge(req) ? many : '{}'))
    const merges = () => fake.calls.filter((c) => isMerge(c)).length
    await play(s, 2)
    expect(merges()).toBe(1)
    expect(active(s)).toHaveLength(13)
    // 整理產生的事實的輪次取被整理的最晚那一條（P-5）：第 1 輪
    expect(active(s).map((f) => f.turn)).toEqual(Array(13).fill(1))
    await play(s, 1)
    expect(merges()).toBe(1)
    // 第 3 輪的新事實第 4 輪才算
    await play(s, 1)
    expect(merges()).toBe(2)
  })

  it('一輪最多整理 MERGE_PER_TURN 個人：有效事實多的先送，一樣多時依 id；事件依人物 id 排；沒輪到的下一輪整理', async () => {
    const MEI = { new: true, name: '林小美', age: 25, description: '樓下花店的店員', role: 'present' }
    const many = (who: { name: string; id?: string }, n: number) => Array.from({ length: n }, (_, i) => ({ ...(who.id ? { id: who.id } : {}), name: who.name, note: `${who.name}的第${i + 1}條` }))
    let s: Session
    const { session, fake } = testSession(
      any({
        intent: '{"commands":[]}',
        narration: '大家都在。',
        extraction: () =>
          s.state.turn === 1
            ? JSON.stringify({ narrativeLine: '大家都在', characters: [ZHOU, KEN, MEI], npcNotes: [...many(ZHOU, 13), ...many(KEN, 14), ...many(MEI, 15)] })
            : JSON.stringify({ narrativeLine: '又一輪', characters: [ZHOU] }),
        summarization: (req: ChatRequest) => (isMerge(req) ? MERGED : '{}'),
      }),
    )
    s = session
    const mei = Object.values(s.state.npcs).find((n) => n.name === '林小美')
    expect(mei).toBeUndefined()
    const [, r1] = await play(s, 2)
    const meiId = Object.values(s.state.npcs).find((n) => n.name === '林小美')!.id
    const sent = fake.calls.filter((c) => isMerge(c))
    expect(sent).toHaveLength(MERGE_PER_TURN)
    // 送出的順序：有效事實多的先（林小美 15、阿Ken 14；周以寧 13 這一輪沒輪到）
    expect(sent[0]!.user).toContain('林小美的第1條')
    expect(sent[1]!.user).toContain('阿Ken的第1條')
    expect(any(r1).memoryPrompts).toHaveLength(2)
    // 事件依人物 id 排
    expect(s.state.events.filter((e) => e.type === 'npc_facts_merged').map((e) => e.payload.npcId)).toEqual(['bartender_ken', meiId].sort())
    expect(active(s)).toHaveLength(13)
    await play(s, 1)
    expect(fake.calls.filter((c) => isMerge(c))).toHaveLength(3)
    expect(active(s)).toHaveLength(2)
  })
})

describe('M2-entity：舊存檔', () => {
  /** 把新存檔改回 M2 之前的格式：人物的 facts 換回 notes，npc_noted 的 payload 只留 npcId 與 note */
  function downgrade(data: any, keepTimeline: boolean) {
    const fix = (st: any) => {
      for (const n of Object.values(st.npcs) as any[]) {
        n.notes = (n.facts ?? []).filter((f: Fact) => !f.supersededBy).map((f: Fact) => f.text)
        delete n.facts
        delete n.lastSeenTime
      }
      for (const e of st.events ?? []) if (e.type === 'npc_noted') e.payload = { npcId: e.payload.npcId, note: e.payload.note }
    }
    fix(data.state)
    if (keepTimeline) {
      fix(data.timeline.root.state)
      for (const e of data.timeline.offline) if (e.type === 'npc_noted') e.payload = { npcId: e.payload.npcId, note: e.payload.note }
    } else delete data.timeline
    return data
  }

  async function oldSave(keepTimeline: boolean) {
    const { session: s } = story({ 1: () => ({ npcNotes: [note(ZHOU, '舊筆記一')] }), 2: () => ({ npcNotes: [note(ZHOU, '舊筆記二')] }) })
    await play(s, 2)
    const data = downgrade(JSON.parse(JSON.stringify(saveGame(s))), keepTimeline)
    return { s, loaded: createSession({ world: s.world, prompts: s.prompts, ai: s.ai, modules: [], state: data.state, timeline: data.timeline }) }
  }

  it('沒有時間線的舊存檔：notes 轉成 fo1、fo2…（重要度 3）', async () => {
    const { loaded } = await oldSave(false)
    const fs = factsOf(loaded)
    expect(fs.map((f) => [f.id, f.text, f.importance])).toEqual([
      ['fo1', '舊筆記一', 3],
      ['fo2', '舊筆記二', 3],
    ])
    expect('notes' in loaded.state.npcs[ZHOU_ID]!).toBe(false)
    expect(profile(loaded)).toContain('舊筆記二')
  })

  it('有時間線的舊存檔：從根重播重建，舊格式的 npc_noted 照樣能重播；讀檔後每個分支都能重播', async () => {
    const { loaded } = await oldSave(true)
    expect(active(loaded).map((f) => [f.text, f.importance])).toEqual([
      ['舊筆記一', 3],
      ['舊筆記二', 3],
    ])
    expect('notes' in loaded.state.npcs[ZHOU_ID]!).toBe(false)
    expect('notes' in loaded.timeline.root.state.npcs[ZHOU_ID]!).toBe(false)
    eachBranchReplays(loaded)
    // 讀進來之後照常玩
    await runTurn(loaded, '和周以寧聊天')
    eachBranchReplays(loaded)
  })
})
