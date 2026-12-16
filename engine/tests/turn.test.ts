import { describe, expect, it } from 'vitest'
import { parseJsonLoose } from '../src/ai/json'
import { runTurn } from '../src/pipeline/turn'
import { testSession } from './helpers'

const NARRATION = '你推開合租房的門，樓道裡飄著隔壁煎蛋的油煙味。'.repeat(5)

describe('parseJsonLoose', () => {
  it('容忍圍欄與尾端逗號', () => {
    expect(parseJsonLoose('好的\n```json\n{"a":[1,2,],}\n```')).toEqual({ a: [1, 2] })
    expect(parseJsonLoose('沒有 JSON')).toBeNull()
  })
})

describe('runTurn', () => {
  it('完整一輪：意圖 → 判定 → 敘事 → 萃取 → 紀要', async () => {
    const { session, fake } = testSession({
      intent: '{"commands":[{"type":"move","params":{"to":"fsic_1f"}}],"summary":"去大樓"}',
      narration: `<think>先想想</think>${NARRATION}`,
      extraction: JSON.stringify({
        narrativeLine: '林夏第一次走進四季國際中心的大堂，被調酒師阿Ken搭話',
        characters: [
          { name: '阿Ken', role: 'present' },
          { name: '路人', role: 'present' },
        ],
        facts: ['大堂酒吧晚上八點後才營業'],
        npcNotes: [{ name: '阿Ken', note: '知道林夏是新來的' }],
        newNpcs: [
          { name: '蘇曼', age: 31, description: '穿套裝的女人' },
          { name: '小孩', age: 12, description: 'x' },
        ],
      }),
    })
    const stages: string[] = []
    let streamed = ''
    const r = await runTurn(session, '我想去四季國際中心看看', { onStage: (s) => stages.push(s), onText: (d) => (streamed += d) })

    expect(stages).toEqual(['intent', 'resolve', 'narration', 'extraction', 'bookkeeping'])
    expect(streamed).toContain('先想想') // 串流是原文，清理在結尾
    expect(r.body).toBe(NARRATION)
    expect(session.state.locationId).toBe('fsic_1f')
    expect(session.state.time).toBe(540 + 45)
    expect(r.brief.facts[0]).toContain('四季國際中心 1F 大堂')

    // 判定摘要放在 user，敘事 prompt 帶到大樓的常駐與觸發世界書
    const narCall = fake.calls.find((c) => c.task === 'narration')!
    expect(narCall.user).toContain('判定摘要')
    expect(narCall.system).toContain('魔都求生')
    expect(narCall.user).toContain('四季國際中心（垂直城中城）')

    // 萃取：年齡不合格或沒有寫年齡的新角色不建立（本輪變化標「沒有記錄」，ADR 0009）；世界角色第一次登場建立狀態
    const names = Object.values(session.state.npcs).map((n) => n.name)
    expect(names).toContain('蘇曼')
    expect(names).not.toContain('小孩')
    expect(names).not.toContain('路人')
    expect(session.state.npcs.bartender_ken!.notes).toContain('知道林夏是新來的')
    expect(r.rejected).toEqual(expect.arrayContaining(['新人物：「小孩」年齡 12 未滿 18', '新人物：「路人」缺少年齡']))
    expect(r.changes.filter((c) => c.kind === 'rejected').map((c) => c.text)).toEqual(expect.arrayContaining(['沒有記錄：新人物：「小孩」年齡 12 未滿 18']))

    // 紀要
    expect(r.record.text.length).toBeLessThanOrEqual(120)
    expect(r.record.characters.map((c) => c.name)).toEqual(['阿Ken'])
    expect(r.record.ownedEventIds.length).toBeGreaterThan(0)
    expect(session.state.records).toHaveLength(1)
    expect(session.state.narrative[0]!.body).toBe(NARRATION)
  })

  it('未知或無效的指令被拒絕並告知敘事', async () => {
    const { session, fake } = testSession({
      intent: '{"commands":[{"type":"fly","params":{}},{"type":"move","params":{"to":"月球"}}]}',
      narration: NARRATION,
      extraction: '{}',
    })
    const r = await runTurn(session, '飛到月球')
    expect(r.brief.rejected).toHaveLength(2)
    expect(session.state.locationId).toBe('old_compound')
    expect(session.state.time).toBe(545) // 只有環境時間
    expect(fake.calls.find((c) => c.task === 'narration')!.user).toContain('沒有發生的行動')
  })

  it('敘事失敗時狀態還原', async () => {
    const { session } = testSession({
      intent: '{"commands":[{"type":"wait","params":{"minutes":60}}]}',
      narration: () => {
        throw new Error('網路錯誤')
      },
    })
    const before = structuredClone(session.state)
    await expect(runTurn(session, '睡一下')).rejects.toThrow('網路錯誤')
    expect(session.state).toEqual(before)
  })

  it('萃取壞掉時仍保留正文，紀要只有引擎事實', async () => {
    const { session } = testSession({ intent: '不是 JSON', narration: NARRATION, extraction: '壞掉' })
    const r = await runTurn(session, '發呆')
    expect(r.body).toBe(NARRATION)
    expect(r.warnings.length).toBeGreaterThanOrEqual(2)
    expect(r.record.narrativeLine).toBe('')
  })

  it('第二輪會帶入上一輪的正文與在場人物', async () => {
    const { session, fake } = testSession({
      intent: '{"commands":[]}',
      narration: NARRATION,
      extraction: '{"narrativeLine":"和室友聊天","characters":[{"name":"周以寧","role":"present"}]}',
    })
    await runTurn(session, '跟室友打招呼')
    await runTurn(session, '問她附近哪裡有工作')
    const second = fake.calls.filter((c) => c.task === 'narration')[1]!
    expect(second.user).toContain('最近的正文')
    expect(second.user).toContain('跟室友打招呼')
    expect(second.user).toContain('周以寧（24 歲')
  })
})
