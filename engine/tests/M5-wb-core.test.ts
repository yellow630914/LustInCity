// M5 白箱的核心修正（ADR 0043）。
// - M5-WB-02：玩家沒打字、只用介面送了指令（確認卡的「確認／拒絕」）時不做意圖解析——和地點按鈕、面板按鈕一致；
//   重新判定時照樣不做。打了字的照常解析；沒有介面指令的空輸入（開局、直接按送出）照常解析，由提示詞 I3 管。
// - 意圖解析 I3 加「沒有輸入時 commands 給空陣列」；舊的預設文字自動換成新的（OLD_RULE_TEXTS）。
// - body 的萃取說明：判定摘要已經有「睡了 N 小時」時不要再送 record_sleep。
// - M5 白箱 D1（使用者 2026-12-18 照建議 B＋A）：
//   B：等待（wait）把整個夜晚包含在內時，body 算她每晚照常睡覺（07 §2.2）；睡覺、移動、上班、萃取照正文記的時間不算；
//   A：意圖解析 I4 寫明跨夜的睡眠由遊戲算、等待不包含上班（玩家說照常上班時用 carry_on，ADR 0066）。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import type { GameModule } from '../src/kernel/types'
import { bodyModule } from '../src/modules/common/body'
import { answerCommand, undoChange } from '../src/pipeline/changes'
import type { Session } from '../src/pipeline/session'
import { rejudgeTurn, runTurn } from '../src/pipeline/turn'
import { defaultPromptSet } from '../src/prompts/defaults'
import { loadPromptSet } from '../src/prompts/promptset'
import { energyFixture, type EnergyFixtureState } from '../src/testing/fixtures'
import { lustincity } from '../src/worlds/lustincity'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const NAR = '經理把合約推到你面前，指尖在簽名欄上敲了兩下。'.repeat(4)
const ASK = '{"commands":[{"type":"test_sign_contract","params":{},"ask":true}]}'
/** 空輸入的意圖解析若被呼叫，模擬真 AI 自己加一個行動（M5-WB-02 的 work_shift） */
const INVENTED = '{"commands":[{"type":"modify_energy","params":{"delta":-10}}]}'
const fixture = (s: { state: { modules: Record<string, unknown> } }) => s.state.modules['test.energy'] as EnergyFixtureState
const intents = (fake: { calls: { task: string }[] }) => fake.calls.filter((c) => c.task === 'intent').length
const started = (s: { state: { events: { type: string; payload: Record<string, unknown> }[] } }) => s.state.events.filter((e) => e.type === 'turn_started').at(-1)!.payload
const parsed = (s: { state: { events: { type: string; payload: Record<string, unknown> }[] } }) => s.state.events.filter((e) => e.type === 'intent_parsed').at(-1)!.payload

/** 第一輪：玩家的話有歧義，出簽約的確認卡；之後意圖解析若被呼叫就自己加一個行動 */
async function asked() {
  const { session, fake } = testSession({ intent: inSequence(ASK, INVENTED), narration: NAR, extraction: '{}' }, [energyFixture])
  await runTurn(session, '嗯……好吧')
  expect(session.state.pending).toHaveLength(1)
  return { session, fake, id: session.state.pending[0]!.id, energy: fixture(session).energy }
}

describe('INV-71、M5-WB-02：沒打字、只用介面送指令時不做意圖解析（ADR 0043）', () => {
  it.each(['confirm', 'decline'] as const)('確認卡按「%s」、沒打字：不呼叫意圖解析，也不執行玩家沒說的行動', async (ans) => {
    const { session, fake, id, energy } = await asked()
    const before = intents(fake)
    const r = await runTurn(session, '', { commands: [answerCommand(id, ans)] })
    expect(intents(fake)).toBe(before)
    expect(fixture(session).signed).toBe(ans === 'confirm')
    expect(fixture(session).energy).toBe(energy)
    expect(session.state.pending).toEqual([])
    expect(r.prompts.intent).toBeUndefined()
    // 記進 turn_started 與 intent_parsed（和地點按鈕一樣）
    expect(started(session)).toMatchObject({ input: '', intent: false })
    expect(parsed(session)).toMatchObject({ commands: [], skipped: true })
    // 正文與萃取照常
    expect(r.body).toBe(NAR)
    expect(fake.calls.filter((c) => c.task === 'extraction').length).toBeGreaterThan(0)
  })

  it('只有空白也算沒打字', async () => {
    const { session, fake, id } = await asked()
    const before = intents(fake)
    await runTurn(session, '  \n ', { commands: [answerCommand(id, 'confirm')] })
    expect(intents(fake)).toBe(before)
    expect(started(session)).toMatchObject({ input: '', intent: false })
  })

  it('重新判定照樣不做意圖解析；重播一致', async () => {
    const { session, fake, id, energy } = await asked()
    await runTurn(session, '', { commands: [answerCommand(id, 'confirm')] })
    const before = intents(fake)
    await rejudgeTurn(session)
    expect(intents(fake)).toBe(before)
    expect(fixture(session).signed).toBe(true)
    expect(fixture(session).energy).toBe(energy)
    expect(started(session)).toMatchObject({ intent: false })
    eachBranchReplays(session)
  })

  it('一起打了字：照常做意圖解析（玩家的話可能還有別的行動）', async () => {
    const { session, fake, id, energy } = await asked()
    const before = intents(fake)
    await runTurn(session, '簽完就去搬箱子', { commands: [answerCommand(id, 'confirm')] })
    expect(intents(fake)).toBe(before + 1)
    expect(started(session).intent).toBeUndefined()
    expect(fixture(session).signed).toBe(true)
    expect(fixture(session).energy).toBe(energy - 10)
  })

  it('其他介面指令（不是回答確認卡）也一樣：沒打字就不做意圖解析', async () => {
    const { session, fake } = testSession({ intent: INVENTED, narration: NAR, extraction: '{}' }, [energyFixture])
    const energy = fixture(session).energy
    const r = await runTurn(session, '', { commands: [{ type: 'test_sign_contract' }] })
    expect(intents(fake)).toBe(0)
    expect(r.brief.facts).toContain('簽了約')
    expect(fixture(session).energy).toBe(energy)
  })

  it('沒有介面指令的空輸入（開局直接寫第一段、直接按送出）照常做意圖解析：由提示詞 I3 管', async () => {
    const { session, fake } = testSession({ intent: '{"commands":[]}', narration: NAR, extraction: '{}' }, [energyFixture])
    const r = await runTurn(session, '')
    expect(intents(fake)).toBe(1)
    expect(started(session).intent).toBeUndefined()
    expect(r.prompts.intent?.system).toContain('玩家這一輪沒有輸入時，不推測玩家想做什麼，commands 給空陣列')
  })
})

describe('意圖解析 I3：沒有輸入時 commands 給空陣列（ADR 0043）', () => {
  const OLD_I3 = '純粹的對話、表情、小動作不需要指令，交給正文處理；只有會改變地點、時間或其他狀態的行動才產生指令。'
  const i3 = (set: ReturnType<typeof defaultPromptSet>) => set.tasks.intent.rules.find((r) => r.id === 'I3')!

  it('預設的 I3 有這一句', () => {
    expect(i3(defaultPromptSet()).text).toContain('玩家這一輪沒有輸入時，不推測玩家想做什麼，commands 給空陣列')
  })

  it('舊存的提示詞組（I3 還是舊的預設文字）換成現在的預設；玩家自己改過的照舊；關掉的照樣關著', () => {
    const saved = (text: string, on = true) => {
      const set = defaultPromptSet()
      set.tasks.intent.rules = set.tasks.intent.rules.map((r) => (r.id === 'I3' ? { ...r, text, on } : r))
      return JSON.parse(JSON.stringify(set))
    }
    expect(i3(loadPromptSet(saved(OLD_I3))).text).toBe(i3(defaultPromptSet()).text)
    expect(i3(loadPromptSet(saved('我自己的規則'))).text).toBe('我自己的規則')
    expect(i3(loadPromptSet(saved(OLD_I3, false)))).toMatchObject({ text: i3(defaultPromptSet()).text, on: false })
  })
})

describe('body 的萃取說明：判定過的睡眠不再記', () => {
  it('寫明判定摘要已經有「睡了 N 小時」時不要再送 record_sleep', () => {
    const text = (bodyModule.extraction ?? []).map((x) => x.text).join('\n')
    expect(text).toContain('判定摘要已經有「睡了 N 小時」「睡了一覺」「睡了 N 晚」時')
    expect(text).toContain('不要再送 record_sleep')
  })
})

// ---- D1-B：等待跨過整夜 ----

const any = (x: unknown) => x as any
const H = 60
const DAY = 24 * H
/** 測試自己帶 body 的資料（起床 07:00、每小時 +10；nightHours 省略時預設 8：夜晚是 23:00–07:00） */
const BODY_DATA = {
  sleep: { perHour: 10, wake: '07:00', stressPenaltyAt: 70, stressPenalty: 0.7 },
  exhausted: { tag: '精疲力盡' },
  statusTemplates: [{ id: 'insomnia', name: '失眠', description: '睡不沉', untilTreated: true, recovery: -50 }],
}

/** 開局第 1 天 09:00（內建世界包的開局時刻）；意圖解析送 next.intent、萃取送 next.extraction */
function nightSession(start: Record<string, unknown> = {}, data: Record<string, unknown> = BODY_DATA, modules: GameModule[] = []) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => any({ ...w, modules: { body: data }, start: { ...w.start, time: 9 * H, modules: { body: start } } })
  const { session: s } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她照自己的步調過了這段時間。'.repeat(3),
      extraction: () => JSON.stringify({ narrativeLine: '過了一段時間', facts: [], commands: next.extraction.splice(0) }),
    },
    [bodyModule, ...modules],
    { world },
  )
  const play = (intent: unknown[] = [], extraction: unknown[] = [], input = '繼續') => {
    next.intent = [...intent]
    next.extraction = [...extraction]
    return runTurn(s, input)
  }
  return { s, play }
}
const wait = (minutes: number) => ({ type: 'wait', params: { minutes } })
const stamina = (s: Session) => any(s.state.modules.body).stamina as number
const sleptEvents = (s: Session) => s.state.events.filter((e) => e.type === 'slept')
const clock = (s: Session) => s.state.time % DAY

describe('INV-72、D1-B：等待跨過整夜，每晚照常睡覺（ADR 0043、07 §2.2）', () => {
  it('09:00 等 23 小時到隔天 08:00：包含 23:00–07:00 的整夜 → 夜裡照常睡了一覺（8 小時），精力照睡覺的公式恢復；事實進判定摘要；引擎判定不能撤銷', async () => {
    const { s, play } = nightSession({ stamina: 10 })
    const r = await play([wait(23 * H)])
    expect(clock(s)).toBe(8 * H)
    expect(stamina(s)).toBe(90)
    expect(sleptEvents(s).map((e) => e.payload)).toEqual([{ minutes: 8 * H, delta: 80, nights: 1, perNight: 8 * H }])
    expect(r.brief.facts).toEqual(['過了 23 小時', '夜裡照常睡了一覺（8 小時），精力 +80'])
    const line = r.changes.find((c) => c.text === '夜裡照常睡了一覺（8 小時），精力 +80')!
    // 和 sleep 一樣是引擎判定的結果：不能撤銷（判錯時重新判定或回到這一輪之前）
    expect(line).toMatchObject({ undoable: false })
    expect(undoChange(s, line.eventId).ok).toBe(false)
    expect(stamina(s)).toBe(90)
    eachBranchReplays(s)
  })

  it('46 天（M5 白箱 D1）：一個睡眠事件記 46 晚，精力到上限；存讀檔、重播一致', async () => {
    const { s } = nightSession({ stamina: 15 })
    // 超過 30 天意圖解析會先問（ADR 0061）：由介面送
    const r = await runTurn(s, '接下來一個半月照常過日子，直接跳到 46 天後', { commands: [wait(46 * DAY)] })
    expect(sleptEvents(s)).toHaveLength(1)
    expect(sleptEvents(s)[0]!.payload).toMatchObject({ nights: 46, perNight: 8 * H, minutes: 46 * 8 * H, delta: 85 })
    expect(stamina(s)).toBe(100)
    expect(r.brief.facts).toContain('每晚照常睡覺：睡了 46 晚（每晚 8 小時），精力 +85')
    expect(stamina(saveAndLoad(s))).toBe(100)
    eachBranchReplays(s)
  })

  it('只包含一部分的夜晚不算：等到 22:00、熬夜等到 06:30、06:30 等到半夜 01:00、半夜 01:00 才開始等到中午', async () => {
    const { s, play } = nightSession({ stamina: 10 })
    await play([wait(13 * H)])
    expect(clock(s)).toBe(22 * H)
    await play([wait(8 * H + 30)])
    expect(clock(s)).toBe(6 * H + 30)
    await play([wait(18 * H + 30)])
    expect(clock(s)).toBe(1 * H)
    await play([wait(11 * H)])
    expect(clock(s)).toBe(12 * H)
    expect(sleptEvents(s)).toEqual([])
    expect(stamina(s)).toBe(10)
  })

  it('剛好包含：22:00 等到 07:00、23:00 等到 07:00 都算一晚；23:01 開始就不算', async () => {
    for (const [startAt, n] of [[22 * H, 1], [23 * H, 1], [23 * H + 1, 0]] as const) {
      const { s, play } = nightSession({ stamina: 10 })
      await play([wait(startAt - 9 * H)])
      await play([wait(DAY + 7 * H - startAt)])
      expect(clock(s)).toBe(7 * H)
      expect(sleptEvents(s).length, `從 ${startAt / H} 點開始`).toBe(n)
    }
  })

  it('每晚的加減每晚都算：失眠（每次睡覺 −50）兩晚 → 每晚 +30，共 +60（不是一次扣 −50 的 +100）', async () => {
    const { s, play } = nightSession({ stamina: 0, statuses: [{ name: '失眠', template: 'insomnia' }] })
    await play([wait(47 * H)])
    expect(sleptEvents(s)[0]!.payload).toMatchObject({ nights: 2, delta: 60 })
    expect(stamina(s)).toBe(60)
  })

  it('世界資料的 nightHours：一晚睡 6 小時（夜晚是 01:00–07:00）→ 半夜 01:00 開始等到中午也算一晚，+60', async () => {
    const { s, play } = nightSession({ stamina: 10 }, { ...BODY_DATA, sleep: { ...BODY_DATA.sleep, nightHours: 6 } })
    await play([wait(16 * H)])
    expect(clock(s)).toBe(1 * H)
    expect(sleptEvents(s)).toEqual([])
    const r = await play([wait(11 * H)])
    expect(r.brief.facts).toContain('夜裡照常睡了一覺（6 小時），精力 +60')
    expect(stamina(s)).toBe(70)
  })

  it('睡醒：精疲力盡的標籤拿掉', async () => {
    const { s, play } = nightSession({ stamina: 0, statuses: [{ name: '精疲力盡', untilTreated: true }] })
    expect(any(s.state.modules.body).statuses.map((t: { name: string }) => t.name)).toEqual(['精疲力盡'])
    await play([wait(23 * H)])
    expect(any(s.state.modules.body).statuses).toEqual([])
  })

  it('不是 wait 推進的時間不算：sleep 從 23:00 睡到 07:00 只算睡覺那一次；萃取照正文記的跨夜時間不加', async () => {
    const { s, play } = nightSession({ stamina: 10 })
    await play([wait(14 * H)])
    expect(clock(s)).toBe(23 * H)
    await play([{ type: 'sleep', params: {} }])
    expect(clock(s)).toBe(7 * H)
    expect(sleptEvents(s).map((e) => e.payload.nights)).toEqual([undefined])
    // 萃取送 wait（改記 advance_time，照正文記錄）：跨過整夜也不算睡眠（正文寫了睡覺由萃取 record_sleep 記）
    await play([], [wait(DAY)])
    expect(sleptEvents(s)).toHaveLength(1)
  })

  it('世界資料的 nightHours 不是 0–24 的數字：checkData 回報，照預設 8 小時', () => {
    const problems = (v: unknown) => (bodyModule.checkData!({ modules: { body: { sleep: { nightHours: v } } } } as unknown as World) ?? []).filter((p) => p.includes('nightHours'))
    expect(problems(30)).toHaveLength(1)
    expect(problems(0)).toHaveLength(1)
    expect(problems('八')).toHaveLength(1)
    expect(problems(7.5)).toEqual([])
  })
})

describe('INV-72、D1-B 用魔都迷途的世界與全部模組', () => {
  /** 開局在老小區（住處，睡眠品質 0.9）：start 時刻、精力 */
  function stage(time: number, stamina: number) {
    const next: { intent: unknown[] } = { intent: [] }
    const world = (w: World): World => {
      const x = structuredClone(any(w))
      x.start = { ...x.start, time, modules: { ...x.start.modules, body: { ...x.start.modules.body, stamina } } }
      return x
    }
    const { session: s } = testSession(
      { intent: () => JSON.stringify({ commands: next.intent.splice(0) }), narration: '日子照常過去。'.repeat(4), extraction: '{"narrativeLine":"過了幾天","facts":[],"commands":[]}' },
      lustincity.modules,
      { world },
    )
    const play = (intent: unknown[], input = '繼續') => ((next.intent = [...intent]), runTurn(s, input))
    return { s, play }
  }

  it('跨夜的等待和在住處睡一覺的恢復量相同（住處品質、飲食檔次、壓力都照睡覺的公式）', async () => {
    const a = stage(22 * H, 15)
    await a.play([wait(10 * H)])
    const b = stage(23 * H, 15)
    await b.play([{ type: 'sleep', params: {} }])
    const waited = sleptEvents(a.s)[0]!.payload
    const slept = sleptEvents(b.s)[0]!.payload
    expect(waited).toMatchObject({ nights: 1, minutes: 8 * H })
    expect(slept.minutes).toBe(8 * H)
    expect(waited.delta).toBe(slept.delta)
    expect(stamina(a.s)).toBe(stamina(b.s))
  })

  it('M5 白箱 D1：在住處「照常過日子，直接跳到 46 天後」→ 精力回滿、事實寫每晚照常睡覺；重播一致', async () => {
    const { s } = stage(19 * H + 5, 15)
    const r = await runTurn(s, '接下來一個半月照常過日子，直接跳到 46 天後', { commands: [wait(46 * DAY)] })
    expect(r.rejected).toEqual([])
    expect(stamina(s)).toBe(100)
    expect(r.brief.facts.some((f) => f.startsWith('每晚照常睡覺：睡了 46 晚'))).toBe(true)
    eachBranchReplays(s)
  })
})

describe('D1-A：意圖解析 I4——跨夜的睡眠由遊戲算、等待不包含上班（ADR 0043）', () => {
  const i4 = (set: ReturnType<typeof defaultPromptSet>) => set.tasks.intent.rules.find((r) => r.id === 'I4')!
  const BEFORE = '玩家說要等待、休息、做一段時間的事時，用 wait 指令：玩家說了要等到哪一天幾點，就照玩家的話寫 until（不自己換算），否則估計分鐘數。'

  it('預設的 I4 寫明：跨過整夜遊戲會算睡覺、等待不包含上班、照常上班時用 carry_on（ADR 0066）；不寫世界觀的名詞', () => {
    const text = i4(defaultPromptSet()).text
    expect(text.startsWith(BEFORE)).toBe(true)
    expect(text).toContain('跨過整夜時遊戲會算主角每晚照常睡覺，不用另外送睡覺的指令')
    expect(text).toContain('等待不包含上班這類有自己指令的行動')
    expect(text).toContain('用 carry_on 過到玩家說的那個時候，不要用 wait 跳過去')
  })

  it('舊存的 I4（ADR 0037 的預設文字）換成現在的預設；玩家改過的照舊', () => {
    const saved = (text: string) => {
      const set = defaultPromptSet()
      set.tasks.intent.rules = set.tasks.intent.rules.map((r) => (r.id === 'I4' ? { ...r, text } : r))
      return JSON.parse(JSON.stringify(set))
    }
    expect(i4(loadPromptSet(saved(BEFORE))).text).toBe(i4(defaultPromptSet()).text)
    expect(i4(loadPromptSet(saved('我的寫法'))).text).toBe('我的寫法')
  })
})
