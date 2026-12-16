// 故事性限制移到提示詞（使用者裁決 2026-12-16；ADR 0021，延續 ADR 0019）。
//
// - 一次等多久（舊：720 分鐘）、新地點的路程（舊：1–240）、行程的長度（舊：5 分鐘～7 天）與提前提醒（舊：最多一天）、
//   測試模組的精力一次變多少（舊：±30）、別名的個數（舊：12）：程式不擋，寫在指令的參數說明（提示詞）。
// - 文字的截斷保留當安全網、放寬（事實、人物筆記、一句話摘要、重大決定 200；人物名字 40、描述 600；地點名字 60、描述 400；
//   行程標題 100）；要寫短寫在提示詞（E3、各段的格式說明）。
// - 01 章 §3.4 的「金錢變動超出合理範圍」「意圖與已確定的事實矛盾」：意圖解析的規則 I7（提示詞），程式不擋。
// - 結構檢查照舊：看不懂、不是正的、超出遊戲能記錄的時間（GAME_TIME_MAX）、精力的值域 0–100、單字的別名（ALIAS_MIN）。
// - 每輪沒有花時間的行動時補 5 分鐘（AMBIENT_MINUTES）保留。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import type { Command } from '../src/core/types'
import { GAME_TIME_MAX, MINUTES_PER_DAY, type LocationDef } from '../src/kernel'
import { ALIAS_MIN } from '../src/kernel/entities'
import { CALENDAR_ID, PLACE_MINUTES_HINT, WAIT_MINUTES_HINT, type CalendarState } from '../src/modules/core'
import { ENTRY_MINUTES_HINT, REMIND_MINUTES_HINT } from '../src/modules/core/calendar'
import { EXTRACT_TEXT_MAX } from '../src/pipeline/extract'
import { AMBIENT_MINUTES, resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { defaultPromptSet } from '../src/prompts/defaults'
import { energyFixture } from '../src/testing/fixtures'
import { energy, testSession } from './helpers'

const NONE = '{"commands":[]}'
const BODY = '兩個人在屋裡說了一會兒話，窗外的天色慢慢變了。'.repeat(4)
const j = (o: unknown) => JSON.stringify(o)
const cmd = (type: string, params: Record<string, unknown>, source: Command['source'] = 'intent', id = `${type}.${source}`): Command => ({ id, type, params, source, tier: 1 })
const entries = (s: { state: { modules: Record<string, unknown> } }) => (s.state.modules[CALENDAR_ID] as CalendarState).entries

describe('ADR 0021：故事上的限制寫在提示詞', () => {
  it('意圖解析與萃取實際收到的 prompt 有各項的說明（參數說明、E3、各段的格式）', async () => {
    const { session: s } = testSession({ intent: NONE, narration: BODY, extraction: '{}' }, [energyFixture])
    const r = await runTurn(s, '看看四周')
    const intent = r.prompts.intent!.user
    const ex = r.prompts.extraction!
    // 意圖解析：等待、新地點的路程、行程、精力
    for (const line of [WAIT_MINUTES_HINT, PLACE_MINUTES_HINT, ENTRY_MINUTES_HINT, REMIND_MINUTES_HINT, '一般一次在 ±30 以內', '要做的事，一句簡短的話']) expect(intent).toContain(line)
    // 萃取：行程、精力的說明；簡短的要求
    for (const line of [ENTRY_MINUTES_HINT, REMIND_MINUTES_HINT, '一般一次在 ±30 以內', '"note": "新得知的事（一句話）"', '事實（每條一句話）', '外貌與身分（一兩句）']) expect(ex.user).toContain(line)
    expect(ex.system).toContain('narrativeLine 不超過 60 字；每條 fact 與 note 不超過 40 字。')
    // 01 §3.4 的金錢範圍與事實矛盾改由意圖解析的提示詞判斷（規則 I7，不鎖定）
    const i7 = defaultPromptSet().tasks.intent.rules.find((x) => x.id === 'I7')!
    expect(i7).toMatchObject({ name: '對照已知的事', on: true })
    expect(i7.locked).toBeFalsy()
    expect(r.prompts.intent!.system).toContain(i7.text)
    // 參數說明不用「；」（kernel 用它分開參數）
    for (const hint of [WAIT_MINUTES_HINT, PLACE_MINUTES_HINT, ENTRY_MINUTES_HINT, REMIND_MINUTES_HINT]) expect(hint).not.toContain('；')
  })

  it('程式不擋：精力一次 -60、等 2000 分鐘、路程 600 分鐘的新地點、10 天的行程提前 2 天提醒 → 都照記', async () => {
    const { session: s } = testSession(
      {
        intent: inSequence(
          j({ commands: [{ type: 'modify_energy', params: { delta: -60 } }, { type: 'wait', params: { minutes: 2000, activity: '累得睡了一整天' } }] }),
          j({ commands: [{ type: 'create_location', params: { name: '山上的老廟', description: '要搭很久的車', minutes: 600 } }, { type: 'move', params: { to: '山上的老廟' } }] }),
          j({ commands: [{ type: 'add_calendar_entry', params: { title: '跟團出國', day: '後天', time: '08:00', minutes: 10 * MINUTES_PER_DAY, remind: 2 * MINUTES_PER_DAY } }] }),
        ),
        narration: BODY,
        extraction: '{}',
      },
      [energyFixture],
    )
    const t0 = s.state.time
    const r1 = await runTurn(s, '累得睡了一整天')
    expect(r1.rejected).toEqual([])
    expect(r1.brief.time - t0).toBe(2000)
    // 精力一次 -60 照記（只夾在值域 0–100）；之後的 tick 另外扣
    expect(s.state.events.find((x) => x.type === 'energy_changed')?.payload.delta).toBe(-60)

    const t1 = s.state.time
    const r2 = await runTurn(s, '搭車去山上的老廟')
    expect(r2.rejected).toEqual([])
    expect(r2.brief.time - t1).toBe(600)
    expect(moduleCtx(s).query<LocationDef>('core.space.find', '山上的老廟')?.id).toBe(s.state.locationId)

    const r3 = await runTurn(s, '報名出國團')
    expect(r3.rejected).toEqual([])
    const e = entries(s).find((x) => x.title === '跟團出國')!
    expect([e.end - e.start, e.start - e.remindAt]).toEqual([10 * MINUTES_PER_DAY, 2 * MINUTES_PER_DAY])
  })

  it('文字的截斷是安全網：舊的上限（一句話 60、事實與筆記 40、重大決定 60）以上照收，超過 200 才截', async () => {
    const t = (c: string, n: number) => c.repeat(n)
    const { session: s } = testSession({
      intent: NONE,
      narration: BODY,
      extraction: j({
        narrativeLine: t('句', 100),
        facts: [t('事', 100), t('長', 300)],
        npcNotes: [{ id: 'roommate_zhou', note: t('記', 100) }],
        majorDecisions: [t('定', 100)],
      }),
    })
    const r = await runTurn(s, '聊天')
    expect(r.record.narrativeLine).toBe(t('句', 100))
    expect(r.record.facts).toEqual([t('事', 100), t('長', EXTRACT_TEXT_MAX)])
    expect(s.state.npcs.roommate_zhou?.facts.map((f) => f.text)).toEqual([t('記', 100)])
    expect(r.changes.map((c) => c.text)).toContain(`正文寫了主角的重大決定，未記錄：${t('定', 100)}`)
  })
})

describe('ADR 0021：結構檢查照舊', () => {
  it('等待推進之後超出遊戲能記錄的時間 → 拒絕（不夾值）', () => {
    const { session: s } = testSession({})
    const t = s.state.time
    const r = resolveCommands(s, [cmd('wait', { minutes: GAME_TIME_MAX })], { ambient: false })
    expect(r.rejected).toEqual(['等待：時間超出遊戲能記錄的範圍'])
    expect(s.state.time).toBe(t)
  })

  it('新地點的路程夾在值域（至少 1 分鐘、不超過 GAME_TIME_MAX）；移動之後超出遊戲能記錄的時間 → 拒絕，位置與時間不變', () => {
    const { session: s } = testSession({})
    const here = s.state.locationId
    const t = s.state.time
    resolveCommands(s, [cmd('create_location', { name: '天涯海角', description: '很遠', minutes: 1e300 })], { ambient: false })
    const far = moduleCtx(s).query<LocationDef>('core.space.find', '天涯海角')!
    expect(far.links?.[0]?.minutes).toBe(GAME_TIME_MAX)
    const r = resolveCommands(s, [cmd('move', { to: '天涯海角' })], { ambient: false })
    expect(r.rejected).toEqual(['移動：時間超出遊戲能記錄的範圍'])
    expect([s.state.locationId, s.state.time]).toEqual([here, t])
    // 萃取照正文記錄的到達不加移動時間：照樣到得了
    expect(resolveCommands(s, [cmd('arrive', { to: '天涯海角' }, 'extraction')], { ambient: false }).rejected).toEqual([])
    expect(s.state.locationId).toBe(far.id)
  })

  it('行程：長度至少 1 分鐘、提醒不晚於開始；結束超出遊戲能記錄的時間 → 拒絕', () => {
    const { session: s } = testSession({})
    resolveCommands(s, [cmd('add_calendar_entry', { title: '一瞬間', day: '明天', time: '09:00', minutes: 0, remind: -10 }, 'extraction')], { ambient: false })
    const e = entries(s)[0]!
    expect([e.end - e.start, e.start - e.remindAt]).toEqual([1, 0])
    const r = resolveCommands(s, [cmd('add_calendar_entry', { title: '永遠', day: '明天', time: '10:00', minutes: GAME_TIME_MAX }, 'extraction')], { ambient: false })
    expect(r.rejected).toEqual(['記進行事曆：結束時間超出遊戲能記錄的範圍'])
  })

  it('精力夾在值域 0–100（模組的規則），事件記實際的變化量', () => {
    const { session: s } = testSession({}, [energyFixture])
    resolveCommands(s, [cmd('modify_energy', { delta: 500 }, 'extraction')], { ambient: false })
    expect(energy(s)).toBe(100)
    resolveCommands(s, [cmd('modify_energy', { delta: -500 }, 'extraction', 'x2')], { ambient: false })
    expect(energy(s)).toBe(0)
    expect(s.state.events.filter((e) => e.type === 'energy_changed').map((e) => e.payload.delta)).toEqual([20, -100])
  })

  it('單字的別名不記（辨識的正確性，ALIAS_MIN）；個數不設上限', () => {
    expect(ALIAS_MIN).toBe(2)
    const { session: s } = testSession({})
    const many = Array.from({ length: 30 }, (_, i) => `第${i}個叫法`)
    resolveCommands(s, [cmd('arrive', { to: '巷口的書報攤', aliases: ['攤', '她', ...many] }, 'extraction')], { ambient: false })
    expect(moduleCtx(s).query<LocationDef>('core.space.find', '巷口的書報攤')?.aliases).toEqual(many)
  })

  it('每輪沒有花時間的行動時，時間仍前進 AMBIENT_MINUTES（5 分鐘）', async () => {
    expect(AMBIENT_MINUTES).toBe(5)
    const { session: s } = testSession({ intent: NONE, narration: BODY, extraction: '{}' })
    const t = s.state.time
    const r = await runTurn(s, '發呆')
    expect(r.brief.time - t).toBe(AMBIENT_MINUTES)
  })
})
