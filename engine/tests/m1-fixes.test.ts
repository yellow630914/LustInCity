// M1 收尾修正批（ADR 0018）：探針 P-1、P-2、P-6、P-7、P-8、P-10、P-11、P-14，白箱 WB-2，提示詞 N3。
// P-10 f、g、i 在 M2 第二批處理（ADR 0023）。
// 報告：dev/reviews/2026-12-16-M1-probe.md、2026-12-16-M1-whitebox.md。
// 邊界測試的 BND-1～8 在 tests/boundary/m1-bugs.test.ts 與 m1-systems.test.ts；拒絕理由的格式（P-12）在各自的測試裡。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import { parseClock, type LocationDef } from '../src/kernel'
import { DEFAULT_TRAVEL_MINUTES } from '../src/modules/core/space'
import { EXTRACTION_JUMP_WARN } from '../src/pipeline/bookkeep'
import { answerCommand } from '../src/pipeline/changes'
import { MAJOR_DECISION_NOTE, renderBrief } from '../src/pipeline/context'
import { defaultPromptSet } from '../src/prompts/defaults'
import { renderTemplate } from '../src/prompts/template'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { regenerateTurn, rejudgeTurn, runTurn } from '../src/pipeline/turn'
import { energyFixture, ENERGY_FIXTURE_ID, FIRST_SHIFT, scheduleFixture, sceneFixture, type EnergyFixtureState } from '../src/testing/fixtures'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const NONE = '{"commands":[]}'
const BODY = '兩個人在屋裡說了一會兒話，窗外的天色慢慢變了。'.repeat(4)
const j = (o: unknown) => JSON.stringify(o)
const DAY = 24 * 60
type Calls = { calls: { task: string; system: string; user: string }[] }
const last = (fake: Calls, task: string) => fake.calls.filter((c) => c.task === task).at(-1)!
const count = (text: string, part: string) => text.split(part).length - 1
const signed = (s: Session) => (s.state.modules[ENERGY_FIXTURE_ID] as EnergyFixtureState).signed
const texts = (r: { changes: { text: string }[] }) => r.changes.map((c) => c.text)
const zhou = (s: Session) => Object.values(s.state.npcs)[0]!.id

describe('P-1：場景模式中，萃取照正文同步的地點與時間不受模式的指令清單限制（ADR 0014、INV-27）', () => {
  it('約會中萃取寫了地點與時間：照記，沒有「約會中不能這樣做」；模式的清單仍然限制萃取的其他指令', async () => {
    const { session: s } = testSession(
      {
        intent: NONE,
        narration: BODY,
        extraction: inSequence('{}', j({ scene: { location: 'shopping_district', time: '10:30' }, commands: [{ type: 'modify_energy', params: { delta: -5 } }] })),
      },
      [energyFixture, sceneFixture],
    )
    await runTurn(s, '約她出去', { commands: [{ type: 'start_date', params: { with: zhou(s) } }] })
    const r = await runTurn(s, '我們一起走去商圈')
    expect(s.state.scene?.mode).toBe('test_date')
    expect(s.state.locationId).toBe('shopping_district')
    expect(s.state.time % DAY).toBe(10 * 60 + 30)
    // 同步指令（sync）照記；模式沒有開放的一般指令仍然被擋
    expect(r.rejected).toEqual(['精力變化：約會中不能這樣做'])
    expect(texts(r)).toEqual(expect.arrayContaining(['來到商圈', expect.stringMatching(/^時間過了 1 小時 15 分鐘/)]))
    expect(texts(r).join('\n')).not.toMatch(/地點：約會中|時間：約會中/)
  })
})

describe('P-2：萃取把時間推過行事曆的提醒：提醒的鉤子進下一輪的判定摘要（ADR 0012、0018）', () => {
  const play = () =>
    testSession({
      intent: inSequence(j({ commands: [{ type: 'add_calendar_entry', params: { title: '和阿Ken碰面', time: '14:00' } }] }), NONE),
      narration: BODY,
      extraction: inSequence('{}', j({ scene: { time: '13:45' } }), '{}'),
    })

  it('提醒在萃取推進時間的那一輪發出（本輪變化）；下一輪的判定摘要帶著它，只帶一次；重生成、重新判定、存讀檔都一樣', async () => {
    const { session: s, fake } = play()
    await runTurn(s, '約好下午兩點')
    const r2 = await runTurn(s, '在家待到快兩點')
    expect(r2.brief.hooks).toBeUndefined()
    expect(texts(r2)).toContainEqual(expect.stringMatching(/^提醒：和阿Ken碰面/))
    const hook = expect.stringMatching(/^行事曆提醒：.*14:00 和阿Ken碰面，還有 15 分鐘$/)
    const base = structuredClone(s.timeline.root.state)
    const loaded = saveAndLoad(s)
    const r3 = await runTurn(s, '出門')
    expect(r3.brief.hooks).toEqual([hook])
    expect(last(fake, 'narration').user).toMatch(/可用的劇情鉤子：\n- 行事曆提醒：.*和阿Ken碰面/)
    // 重生成沿用判定摘要；重新判定從上一輪的紀要再讀一次
    expect((await regenerateTurn(s)).brief.hooks).toEqual([hook])
    expect((await rejudgeTurn(s)).brief.hooks).toEqual([hook])
    // 存讀檔之後照樣帶入
    expect((await runTurn(loaded, '出門')).brief.hooks).toEqual([hook])
    // 只帶一次
    expect((await runTurn(s, '再等等')).brief.hooks).toBeUndefined()
    // INV-3：carry 存在 record_written 的 payload，重播一致
    expect(coreOf(s.kernel.replay(base, s.state.events))).toEqual(coreOf(s.state))
    eachBranchReplays(s)
  })
})

describe('P-14：訂閱與 tick 的判定結果進判定摘要與紀要（scheduleFixture 的範本寫 out.facts）', () => {
  // 第一輪是介面指令、沒有打字：不做意圖解析（ADR 0043），意圖解析的回應從第二輪開始用
  const play = (intent: string, extraction: string) =>
    testSession({ intent: inSequence(intent, NONE), narration: BODY, extraction: inSequence('{}', extraction, '{}') }, [energyFixture, scheduleFixture])

  it('判定時：行程結束的缺席判定進這一輪的判定摘要與紀要', async () => {
    const { session: s } = play(j({ commands: [1, 2, 3].map(() => ({ type: 'wait', params: { minutes: 720 } })) }), '{}')
    const r1 = await runTurn(s, '', { commands: [{ type: 'test_sign_contract' }] })
    expect(r1.brief.facts).toEqual(expect.arrayContaining(['簽了約', '排班：第一次上工']))
    const r2 = await runTurn(s, '睡很久')
    expect(r2.brief.facts).toContain(`${FIRST_SHIFT.title}：缺席`)
    expect(r2.record.facts).toContain(`${FIRST_SHIFT.title}：缺席`)
    expect(texts(r2)).toContain(`${FIRST_SHIFT.title}：缺席`)
  })

  it('萃取推進時間時：缺席判定進這一輪的紀要；下一輪的判定摘要寫在「上一段正文之後，遊戲判定」', async () => {
    const { session: s, fake } = play(NONE, j({ scene: { time: '14:00', day: '2' } }))
    await runTurn(s, '', { commands: [{ type: 'test_sign_contract' }] })
    const r2 = await runTurn(s, '一覺睡到隔天下午')
    expect(r2.brief.facts).not.toContain(`${FIRST_SHIFT.title}：缺席`)
    expect(r2.record.facts).toContain(`${FIRST_SHIFT.title}：缺席`)
    const r3 = await runTurn(s, '起床')
    expect(r3.brief.carried).toEqual([`${FIRST_SHIFT.title}：缺席`])
    // 行程在推進的時間裡開始又結束：提醒的鉤子也帶過來
    expect(r3.brief.hooks).toEqual([expect.stringMatching(/^這段時間裡排了行程：.*第一次上工$/)])
    expect(last(fake, 'narration').user).toContain(`上一段正文之後，遊戲判定：\n- ${FIRST_SHIFT.title}：缺席`)
    // 這一輪自己的紀要不重複記上一輪的判定
    expect(r3.record.facts).not.toContain(`${FIRST_SHIFT.title}：缺席`)
  })
})

describe('P-8：萃取照正文新建的地點和當時所在的地點相連（04 章 §6.4）', () => {
  it('連接邊的路程用預設值；兩邊的「可前往」都看得到；回程花預設的時間', async () => {
    const { session: s, fake } = testSession({
      intent: inSequence(NONE, NONE, j({ commands: [{ type: 'move', params: { to: 'old_compound' } }] })),
      narration: BODY,
      extraction: inSequence(j({ scene: { location: '巷口舊書店', description: '堆滿舊書的小店' } }), '{}'),
    })
    await runTurn(s, '去巷口逛逛')
    const place = moduleCtx(s).query<LocationDef[]>('core.space.places')!.find((p) => p.name === '巷口舊書店')!
    expect(place.links).toEqual([{ to: 'old_compound', minutes: DEFAULT_TRAVEL_MINUTES }])
    expect(s.state.locationId).toBe(place.id)
    await runTurn(s, '看看書')
    expect(last(fake, 'intent').user).toContain(`- old_compound（老小區合租房，約 ${DEFAULT_TRAVEL_MINUTES} 分鐘）`)
    const r = await runTurn(s, '回家')
    expect(r.brief.facts).toContain(`主角從巷口舊書店來到老小區合租房（約 ${DEFAULT_TRAVEL_MINUTES} 分鐘）`)
    await runTurn(s, '看看四周')
    expect(last(fake, 'intent').user).toContain(`- ${place.id}（巷口舊書店，約 ${DEFAULT_TRAVEL_MINUTES} 分鐘）`)
  })
})

describe('P-6：玩家在確認卡上回答了，意圖解析又送同一種行動：不再判定第二次', () => {
  const ask = j({ commands: [{ type: 'test_sign_contract', params: {}, ask: true }] })
  const sign = j({ commands: [{ type: 'test_sign_contract', params: {} }] })

  it('卡上確認：簽一次，判定摘要沒有「已經簽過了」', async () => {
    const { session: s } = testSession({ intent: inSequence(ask, sign), narration: BODY, extraction: '{}' }, [energyFixture])
    const r1 = await runTurn(s, '嗯……好吧')
    const r2 = await runTurn(s, '簽吧', { commands: [answerCommand(r1.pending[0]!.id, 'confirm')] })
    expect(signed(s)).toBe(true)
    expect(r2.brief.facts).toEqual(expect.arrayContaining(['玩家確認：簽署：測試合約', '簽了約']))
    expect(r2.rejected).toEqual([])
    expect(r2.brief.rejected).toBeUndefined()
  })

  it('卡上拒絕：意圖解析送的簽約不執行（卡上的回答就是玩家的決定）', async () => {
    const { session: s } = testSession({ intent: inSequence(ask, sign), narration: BODY, extraction: '{}' }, [energyFixture])
    const r1 = await runTurn(s, '嗯……好吧')
    const r2 = await runTurn(s, '我再想想', { commands: [answerCommand(r1.pending[0]!.id, 'decline')] })
    expect(signed(s)).toBe(false)
    expect(r2.brief.facts).toContain('玩家拒絕：簽署：測試合約')
    expect(r2.brief.facts).not.toContain('簽了約')
  })
})

describe('P-7：萃取用指令和 majorDecisions 回報同一個重大決定時只標一行', () => {
  const decisions = (r: { changes: { kind: string; text: string }[] }) => r.changes.filter((c) => c.kind === 'decision').map((c) => c.text)

  it('同一個決定（有共同的詞）：一行，以指令的那一行為準；不同的決定照樣各一行', async () => {
    const one = testSession({ intent: NONE, narration: BODY, extraction: j({ commands: [{ type: 'test_sign_contract' }], majorDecisions: ['簽下合約'] }) }, [energyFixture])
    expect(decisions(await runTurn(one.session, '看看'))).toEqual(['正文寫了主角的重大決定，未記錄：簽署：測試合約'])
    const two = testSession(
      { intent: NONE, narration: BODY, extraction: j({ commands: [{ type: 'test_sign_contract' }], majorDecisions: ['簽下合約', '向地下錢莊借錢', '向地下錢莊借錢'] }) },
      [energyFixture],
    )
    expect(decisions(await runTurn(two.session, '看看'))).toEqual(['正文寫了主角的重大決定，未記錄：簽署：測試合約', '正文寫了主角的重大決定，未記錄：向地下錢莊借錢'])
  })
})

describe('P-11：萃取的欄位型別不對時警告，不靜默丟掉', () => {
  it('看得懂的照記，看不懂的各有一條警告', async () => {
    const { session: s } = testSession({
      intent: NONE,
      narration: BODY,
      extraction: j({
        characters: ['周以寧', { id: 'roommate_zhou', role: 'present' }, { role: 'present' }],
        facts: 'y',
        npcNotes: 'x',
        commands: [1, null, { type: 5 }],
        majorDecisions: 7,
        narrativeLine: { a: 1 },
        scene: { aliases: '巷口' },
      }),
    })
    const r = await runTurn(s, '打招呼')
    expect(r.warnings).toEqual(
      expect.arrayContaining([
        '萃取的地點的其他叫法不是清單，沒有記錄',
        '萃取的角色有 2 筆格式不對，沒有記錄',
        '萃取的人物筆記不是清單，沒有記錄',
        '萃取的一句話摘要不是文字，沒有記錄',
        '萃取的事實不是清單，沒有記錄',
        '萃取的指令有 3 筆格式不對，沒有記錄',
        '萃取的重大決定不是清單，沒有記錄',
      ]),
    )
    expect(r.record.characters).toEqual([{ id: 'roommate_zhou', name: '周以寧', role: 'present' }])
  })

  it('沒有寫的欄位（省略、null）不警告', async () => {
    const { session: s } = testSession({ intent: NONE, narration: BODY, extraction: j({ facts: null, characters: [], narrativeLine: '聊了天' }) })
    expect((await runTurn(s, '打招呼')).warnings).toEqual([])
  })
})

describe('P-10：prompt 裡重複的指示', () => {
  it('萃取的判定摘要不帶給正文的「重大決定停在選擇點」；正文的判定摘要照舊有', async () => {
    const { session: s, fake } = testSession({ intent: NONE, narration: BODY, extraction: '{}' })
    await runTurn(s, '看看')
    expect(last(fake, 'narration').user).toContain(MAJOR_DECISION_NOTE)
    expect(last(fake, 'extraction').user).not.toContain(MAJOR_DECISION_NOTE)
  })

  it('新角色的年齡寫法只在規則 E2（角色一段只給格式）', async () => {
    const { session: s, fake } = testSession({ intent: NONE, narration: BODY, extraction: '{}' })
    await runTurn(s, '看看')
    const p = last(fake, 'extraction')
    expect(count(p.system + p.user, '18 歲以上的整數')).toBe(1)
    expect(p.system).toContain('18 歲以上的整數')
  })

  it('場景模式：「場景：約會」正文與萃取各只出現一次（判定摘要），意圖解析在狀態段落；進出模式時正文的 system 不變，篇幅寫在 user', async () => {
    const { session: s, fake } = testSession({ intent: NONE, narration: BODY, extraction: '{}' }, [energyFixture, sceneFixture])
    await runTurn(s, '看看')
    const before = last(fake, 'narration').system
    await runTurn(s, '約她出去', { commands: [{ type: 'start_date', params: { with: zhou(s) } }] })
    await runTurn(s, '牽她的手')
    const nar = last(fake, 'narration')
    expect(nar.system).toBe(before)
    expect(count(nar.user, '場景：約會')).toBe(1)
    expect(nar.user).toContain('【篇幅】\n這一段是約會：正文約 300–600 字（取代規則裡的篇幅）。')
    expect(count(last(fake, 'extraction').user, '場景：約會')).toBe(1)
    expect(last(fake, 'intent').user).toContain('場景：約會')
    await runTurn(s, '', { commands: [{ type: 'end_scene' }] })
    expect(last(fake, 'narration').system).toBe(before)
    expect(last(fake, 'narration').user).not.toContain('【篇幅】')
  })

  it('f：萃取拆成三個請求時，規則依段挑（E2、E6 只在角色，E4 只在事件與狀態，E5 三段都有）；合成一個請求時全帶', async () => {
    // 規則裡的 {{language}} 照預設提示詞組代入（送出的 prompt 是代入之後的）
    const set = defaultPromptSet()
    const rules = set.tasks.extraction.rules.map((x) => ({ ...x, text: renderTemplate(x.text, { language: set.language }) }))
    const text = (id: string) => rules.find((x) => x.id === id)!.text
    const { session: s, fake } = testSession({ intent: NONE, narration: BODY, extraction: '{}' })
    await runTurn(s, '看看')
    const one = last(fake, 'extraction').system
    for (const x of rules) expect(one).toContain(x.text)
    s.ai.config.extractionSplit = true
    const r = await runTurn(s, '再看看')
    const sys = (seg: string) => r.extractionPrompts!.find((p) => p.user.includes(`要記錄：${seg}`))!.system
    const has = (seg: string) => rules.filter((x) => sys(seg).includes(x.text)).map((x) => x.id)
    // E7（用語，M2-WB-06；ADR 0037 起三段都帶：時空也寫新地點的名稱與描述）、E8（錢與東西的往來，M2-WB-15）：記下文字的兩段
    // E9（看完整段，記結果，ADR 0037 補充 3）：通則，三段都帶（長正文結束時的地點與時間、人物、狀態都要對得上）
    expect(has('時空')).toEqual(['E1', 'E5', 'E7', 'E9'])
    expect(has('角色')).toEqual(['E2', 'E3', 'E5', 'E6', 'E7', 'E8', 'E9'])
    expect(has('事件與狀態')).toEqual(['E1', 'E3', 'E4', 'E5', 'E7', 'E8', 'E9'])
    // 規則重新編號（1. 2. …），不留空號
    expect(sys('時空')).toContain(`1. ${text('E1')}\n2. ${text('E5')}`)
    // 玩家自己加的規則（沒有 segments）每個請求都帶
    s.prompts.tasks.extraction.rules.push({ id: 'U1', name: '自訂', text: '玩家自己加的規則。', on: true })
    const r2 = await runTurn(s, '再看看')
    for (const p of r2.extractionPrompts!) expect(p.system).toContain('玩家自己加的規則。')
  })

  it('g：場景模式不開放移動時，意圖解析不列「可前往」「所有地點」；一般正文照列', async () => {
    const { session: s, fake } = testSession({ intent: NONE, narration: BODY, extraction: '{}' }, [energyFixture, sceneFixture])
    await runTurn(s, '看看')
    expect(last(fake, 'intent').user).toContain('【可前往】')
    expect(last(fake, 'intent').user).toContain('【所有地點】')
    await runTurn(s, '約她出去', { commands: [{ type: 'start_date', params: { with: zhou(s) } }] })
    await runTurn(s, '牽她的手')
    expect(s.state.scene?.mode).toBe('test_date')
    expect(last(fake, 'intent').user).not.toContain('【可前往】')
    expect(last(fake, 'intent').user).not.toContain('【所有地點】')
    // kernel 的判斷和指令判定同一套規則
    const ctx = moduleCtx(s)
    expect(ctx.scene.commandBlocked('move', 'intent')).toBe('約會中不能這樣做')
    expect(ctx.scene.commandBlocked('wait', 'intent')).toBeNull()
    expect(ctx.scene.commandBlocked('end_scene', 'intent')).toBeNull()
    expect(ctx.scene.commandBlocked('fly', 'intent')).toBe('遊戲裡沒有對應的規則')
  })

  it('i：等待的事實和萃取推進時間用同樣的寫法（「1 天 1 小時」）', async () => {
    const { session: s } = testSession({ intent: j({ commands: [{ type: 'wait', params: { minutes: 1500, activity: '睡覺' } }] }), narration: BODY, extraction: '{}' })
    const r = await runTurn(s, '睡一整天')
    expect(r.brief.facts).toContain('過了 1 天 1 小時（睡覺）')
  })
})

describe('WB-2：跨夜的一輪', () => {
  const waits = (n: number, minutes = 720) => j({ commands: Array.from({ length: n }, () => ({ type: 'wait', params: { minutes } })) })

  it('判定摘要寫「這一輪從幾點到幾點」：同一天終點只寫時刻，跨日寫完整的日子', async () => {
    const { session: s } = testSession({ intent: inSequence(waits(1, 60), waits(2, 690)), narration: BODY, extraction: '{}' })
    const r1 = await runTurn(s, '休息一小時')
    expect(r1.brief.start).toBe(9 * 60)
    expect(renderBrief(s, r1.brief)).toContain('時間：這一輪從 第 1 天（週一）09:00 到 10:00')
    const r2 = await runTurn(s, '睡到隔天早上八點')
    expect(renderBrief(s, r2.brief)).toContain('時間：這一輪從 第 1 天（週一）10:00 到 第 2 天（週二）09:00')
    // 舊的判定摘要沒有 start：只寫終點
    const { start: _s, ...old } = r2.brief
    expect(renderBrief(s, old)).toContain('時間：第 2 天（週二）09:00\n')
  })

  it('萃取的提示：時空一段寫明判定摘要的時間已經包含移動與等待；角色一段寫明在場以正文結束時為準', async () => {
    const { session: s, fake } = testSession({ intent: NONE, narration: BODY, extraction: '{}' })
    await runTurn(s, '看看')
    const u = last(fake, 'extraction').user
    expect(u).toContain('判定摘要的「時間」已經包含這一輪判定過的移動與等待，正文從那段時間的終點開始；scene 只記正文裡另外經過的時間。')
    expect(u).toContain('present 以正文結束時在主角身邊的人為準；正文中途離開的人寫 mentioned。')
  })

  it('萃取照正文把時間推了一整天以上：警告（時間推進不能撤銷，可以重生成）；不到一天不警告', async () => {
    const jump = testSession({ intent: NONE, narration: BODY, extraction: j({ scene: { minutes: EXTRACTION_JUMP_WARN } }) })
    const r = await runTurn(jump.session, '睡')
    expect(r.warnings).toEqual([expect.stringMatching(/^正文讓時間又過了 1 天（現在 第 2 天（週二）09:05）；不是你要的，可以重生成這段正文$/)])
    const short = testSession({ intent: NONE, narration: BODY, extraction: j({ scene: { minutes: EXTRACTION_JUMP_WARN - 1 } }) })
    expect((await runTurn(short.session, '睡')).warnings).toEqual([])
  })
})

describe('BND-3、BND-5 的補充', () => {
  it('parseClock：冒號 → 「點／時」→ 只有一個數字；「3小時」不是時刻', () => {
    const cases: [string, number | undefined][] = [
      ['2025-09-03 20:00', 1200],
      ['第2天 07:05', 425],
      ['9月3日晚上8點', 1200],
      ['晚上8點15分', 1215],
      ['20：30', 1230],
      ['晚上8', 1200],
      ['下午12點', 720],
      ['凌晨1點', 60],
      ['3小時', undefined],
      ['1小時後', undefined],
    ]
    for (const [text, want] of cases) expect(parseClock(text), text).toBe(want)
  })

  it('萃取用指令送來寫錯的地點 id：拒絕，不建立地點，不回顯原文', async () => {
    const { session: s } = testSession({ intent: NONE, narration: BODY, extraction: j({ commands: [{ type: 'arrive', params: { to: 'loc_n99' } }] }) })
    const places = moduleCtx(s).query<LocationDef[]>('core.space.places')!.length
    const r = await runTurn(s, '走走')
    expect(r.changes.filter((c) => c.kind === 'rejected').map((c) => c.text)).toEqual(['沒有記錄：地點：名單上沒有這個地點'])
    expect(JSON.stringify(r.changes)).not.toContain('loc_n99')
    expect(s.state.locationId).toBe('old_compound')
    expect(moduleCtx(s).query<LocationDef[]>('core.space.places')!.length).toBe(places)
  })
})
