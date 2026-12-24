// M8 審查（dev/reviews/review-2026-12-23-M8.md）屬於核心的修正：
// 必修 1（玩家改過的部位不被同一格蓋掉；INV-85）、必修 3（跟著萃取的記錄扣的錢能一起撤銷；INV-93）、
// 白箱 M8（dev/reviews/whitebox-2026-12-23-M8.md）的 WB-05（欠款跟著卡一起撤銷）、WB-06（未記錄的誤報）與「剛改過的部位」、WB-10（指令寫在 commands 外面）、
// 建議 6（majorDecisions 不和專門的說明打架）、狀態欄的「一週內還有」、開新局時模組補齊開局狀態（onNewGame；INV-94）。

import { describe, expect, it } from 'vitest'
import type { FakeReply } from '../src/ai/fake'
import type { ChatRequest } from '../src/ai/types'
import type { BodyPartId, Protagonist } from '../src/core/state'
import type { GameModule } from '../src/kernel/types'
import { coursesModule } from '../src/modules/common/courses'
import { economyModule } from '../src/modules/common/economy'
import { treatmentModule } from '../src/modules/common/treatment'
import { partsOf, type BodyChange } from '../src/modules/core'
import { STATUS_ROUTINE_MAX } from '../src/modules/core/calendar'
import { answerCommand, runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { LOOKS_RECORD_NOTE } from '../src/pipeline/corrections'
import { eventsSegment, extract } from '../src/pipeline/extract'
import { PARTS_SPEC } from '../src/pipeline/maintain'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { regenerateTurn, rewindTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import { defaultPromptSet } from '../src/prompts/defaults'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60
const jobs = (fake: { calls: ChatRequest[] }) => fake.calls.filter((c) => c.task === 'summarization')

describe('必修 1：玩家改過的部位', () => {
  /** 整理工作：每次都把要更新的部位寫成「AI：〈部位〉」（最後一格也一樣） */
  const ai: FakeReply = (r) => {
    const ids = [...r.user.matchAll(/^\[([a-z]+)\] /gm)].map((m) => m[1]!)
    const from = /\[(T1|N1|D)\]/.exec(r.user)?.[1] ?? 'T1'
    return JSON.stringify({ parts: ids.map((part) => ({ part, text: `AI：${part}`, from: [from] })) })
  }
  const game = (list: BodyChange[], o: { parts?: FakeReply; pc?: Partial<Protagonist>; unsorted?: boolean } = {}) => {
    const t = testSession(
      { intent: '{"commands":[]}', narration: '你在樓下站了一會兒，雨慢慢停了。', extraction: '{"narrativeLine":"閒晃"}', summarization: o.parts ?? ai },
      [{ id: 'test.changes', name: '改變（測試）', tier: 'common', contributes: { bodyChanges: () => list } } as GameModule],
      { unsorted: o.unsorted ?? false },
    )
    for (const pc of [t.session.state.protagonist, t.session.timeline.root.state.protagonist])
      Object.assign(pc, structuredClone({ description: '在外商公司做行政。', ...(o.unsorted ? {} : { parts: { hair: '黑色長直髮', expression: '單眼皮' } }), ...o.pc }))
    return { ...t, s: t.session }
  }
  const change = (step: number, parts: BodyPartId[] = ['expression'], turn = 0): BodyChange => ({ key: 't1', parts, text: '鼻樑挺直', step, line: step === 4 ? '完成' : `大約四分之${step}`, turn })
  const edit = (s: Session, parts: Record<string, string>) => expect(runInstant(s, { type: 'edit_protagonist', params: { parts } })).toEqual({ ok: true })
  const partsNow = (s: Session) => partsOf(s.state.protagonist)
  const go = async (s: Session, n = 1) => {
    for (let i = 0; i < n; i++) await runTurn(s, '繼續走')
  }

  it('做完當天就完成的：這一輪成立、玩家自己寫好，下一輪不改寫、也不呼叫 AI', async () => {
    const { s, fake } = game([change(4, ['expression'], 1)])
    await go(s)
    expect(jobs(fake)).toHaveLength(0) // 這一輪才成立的還可以撤銷
    edit(s, { expression: '鼻樑高了一點，自己喜歡' })
    await go(s, 3)
    expect([partsNow(s).expression, jobs(fake).length]).toEqual(['鼻樑高了一點，自己喜歡', 0])
    // 整個改變都是玩家寫的：算寫到這一格了（別的模組看 partWork.steps 知道不用再列）
    expect(s.state.protagonist.partWork!.steps).toEqual({ t1: 4 })
  })

  it('整理失敗之後玩家自己改好：退避結束也不重試那一格', async () => {
    let broken = true
    const { s, fake } = game([change(4)], { parts: (r) => (broken ? '壞掉的' : (ai as (r: ChatRequest) => string)(r)) })
    await go(s)
    expect(s.state.events.some((e) => e.type === 'upkeep_failed')).toBe(true)
    edit(s, { expression: '玩家寫的' })
    broken = false
    await go(s, 4)
    expect([partsNow(s).expression, jobs(fake).length]).toEqual(['玩家寫的', 1])
  })

  it('整理寫好之後玩家改，再重生成那一輪：新的分支、讀檔之後都不改回去；下一格照常，以玩家寫的為底稿', async () => {
    const list = [change(1)]
    const { s, fake } = game(list)
    await go(s)
    expect(partsNow(s).expression).toBe('AI：expression')
    edit(s, { expression: '玩家寫的' })
    await regenerateTurn(s)
    expect([partsNow(s).expression, jobs(fake).length]).toEqual(['玩家寫的', 1])
    for (const v of turnVersions(s)) {
      switchVersion(s, v.versionId)
      expect(partsNow(s).expression).toBe('玩家寫的')
    }
    eachBranchReplays(s)
    expect(saveAndLoad(s).state.protagonist).toEqual(s.state.protagonist)
    await go(s)
    expect([partsNow(s).expression, jobs(fake).length]).toEqual(['玩家寫的', 1])
    list[0] = change(2)
    await go(s)
    expect(jobs(fake).at(-1)!.user).toContain('[expression] 五官：玩家寫的')
    expect(partsNow(s).expression).toBe('AI：expression')
    eachBranchReplays(s)
  })

  it('一個改變有好幾個部位：只有玩家改過的那個不寫，其他照寫；下一格全部都寫', async () => {
    const list = [change(1, ['expression', 'lips'], 1)]
    const { s, fake } = game(list)
    await go(s)
    edit(s, { expression: '玩家寫的' })
    expect(s.state.protagonist.partWork).toMatchObject({ steps: {}, mine: { t1: { expression: 1 } } })
    await go(s)
    expect(partsNow(s)).toMatchObject({ expression: '玩家寫的', lips: 'AI：lips', hair: '黑色長直髮' })
    list[0] = change(2, ['expression', 'lips'], 1)
    await go(s)
    expect(jobs(fake)).toHaveLength(2)
    expect(partsNow(s).expression).toBe('AI：expression')
    eachBranchReplays(s)
  })

  it('還看不出來的時候改：第一格照常寫', async () => {
    const list = [change(0)]
    const { s, fake } = game(list)
    await go(s)
    edit(s, { expression: '玩家寫的' })
    expect(s.state.events.at(-1)!.payload).not.toHaveProperty('seen')
    list[0] = change(1)
    await go(s)
    expect([jobs(fake).length, partsNow(s).expression]).toEqual([1, 'AI：expression'])
  })

  it('玩家清空的部位：重生成之後不從描述抄回來；改了描述才再抄', async () => {
    const { s } = game([], { unsorted: true, pc: { description: '黑長直髮，臉小。' } })
    await go(s)
    expect(partsNow(s).hair).toBe('AI：hair')
    edit(s, { hair: '' })
    await regenerateTurn(s)
    expect([partsNow(s).hair, partsNow(s).expression]).toEqual([undefined, 'AI：expression'])
    eachBranchReplays(s)
    runInstant(s, { type: 'edit_protagonist', params: { description: '黑長直髮，臉小，左耳有耳洞。' } })
    await go(s)
    expect(partsNow(s).hair).toBe('AI：hair')
  })
})

// ---- 必修 3 ----

const ECONOMY = {
  currency: { prefix: '¥', suffix: '' },
  payOrder: ['bank'],
  lifestyle: { food: [{ id: 'free', name: '不花錢', monthly: 0 }] },
  lifestyleNames: { food: '飲食' },
  majorAmount: 3000,
  overdueStress: 0,
  wealthBands: [{ min: 0, label: '身無分文' }],
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
}
const CARDS = 'test.cards'
/** 記一張卡（可撤銷）、替它扣款、排一筆行程、做一件看不到的整理；same：卡沒有變，只扣款 */
const cards: GameModule = {
  id: CARDS,
  name: '卡（測試）',
  tier: 'common',
  dependencies: ['economy'],
  initState: () => ({ list: [], quiet: 0 }),
  events: {
    card_noted: {
      reduce: (st, e) => void any(st.modules[CARDS]).list.push(e.payload.name),
      summary: (e) => `卡「${String(e.payload.name)}」`,
      undo: (ctx, e) => void ctx.emit('card_dropped', { name: e.payload.name }),
      canUndo: (ctx, e) => any(ctx.state.modules[CARDS]).list.includes(e.payload.name),
      // 為這張卡記的欠款一起撤（故意多給一個不存在的 id）
      undoWith: (ctx, e) => ['ev99999', ...ctx.state.events.filter((x) => x.type === 'debt_noted' && String(any(x.payload.debt).note).includes(String(e.payload.name))).map((x) => x.id)],
    },
    card_dropped: (st, e) => void (any(st.modules[CARDS]).list = any(st.modules[CARDS]).list.filter((x: string) => x !== e.payload.name)),
    card_tidied: { reduce: (st) => void (any(st.modules[CARDS]).quiet += 1), undo: () => { throw new Error('看不到的後續不由 kernel 撤銷') } },
  },
  commands: [
    {
      type: 'note_card', tier: 2, sources: ['extraction', 'intent', 'ui'], label: '卡', description: '卡', params: {},
      resolve(ctx, cmd) {
        const { name, paid, same } = cmd.params as { name: string; paid: number; same?: boolean }
        if (!same) ctx.emit('card_noted', { name })
        ctx.dispatch('charge', { amount: paid, what: name, once: true })
        if (!same) ctx.dispatch('add_calendar_entry', { title: `回來看${name}`, start: ctx.state.time + 3 * DAY })
        if (!same) ctx.dispatch('tidy_card')
      },
    },
    { type: 'tidy_card', tier: 2, sources: ['system'], label: '整理', description: '整理', params: {}, resolve: (ctx) => void ctx.emit('card_tidied') },
  ],
}
const withMoney = (w: World): World => {
  const x = structuredClone(any(w))
  x.modules = { ...x.modules, economy: ECONOMY, treatment: { clinics: {} }, courses: { terms: { weeks: 8, break: 1 }, schools: {}, catalog: [], places: [], interruptions: [] } }
  x.start.modules = { ...x.start.modules, economy: { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 50000 }], expenses: [], lifestyle: { food: 'free' } } }
  return x
}
const money = (s: Session) => any(s.state.modules.economy).accounts[0].balance as number
const debts = (s: Session) => any(s.state.modules.economy).debts.map((d: any) => d.amount) as number[]
const lineOf = (s: Session, text: string) => {
  const hit = turnChanges(s).find((l) => l.text.includes(text))
  expect(hit, `本輪變化裡沒有「${text}」：${turnChanges(s).map((l) => l.text).join('｜')}`).toBeTruthy()
  return hit!
}

describe('必修 3：萃取的記錄引起的後續一起撤銷', () => {
  const play = (modules: GameModule[]) => {
    const next: { extraction: unknown[]; intent: unknown[] } = { extraction: [], intent: [] }
    const t = testSession(
      {
        intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
        narration: '她把話聽完。',
        extraction: () => JSON.stringify({ narrativeLine: '聽完說明', facts: [], commands: next.extraction.splice(0) }),
        summarization: '{"parts":[]}',
      },
      [economyModule as GameModule, ...modules],
      { world: withMoney },
    )
    const turn = (input: string, extraction: unknown[] = [], intent: unknown[] = []) => {
      next.extraction = [...extraction]
      next.intent = [...intent]
      return runTurn(t.session, input)
    }
    return { ...t, s: t.session, turn, next }
  }
  const NOTE = { type: 'note_card', params: { name: '會員卡', paid: 2000 } }

  it('撤銷卡的那一行：扣的錢、排的行程一起退回，各行都標已撤銷，紀要不再寫那筆錢；看不到的整理不動', async () => {
    const { s, turn } = play([cards])
    await turn('好', [NOTE])
    expect(money(s)).toBe(48000)
    expect(s.state.records.at(-1)!.facts.some((f) => f.includes('2,000'))).toBe(true)
    // 後續跟著卡走，自己沒有撤銷；介面只有一個按鈕
    expect(turnChanges(s).filter((l) => l.undoable).map((l) => l.text)).toEqual(['卡「會員卡」'])
    expect(undoChange(s, lineOf(s, '2,000').eventId)).toMatchObject({ ok: false })
    expect(money(s)).toBe(48000)

    expect(undoChange(s, lineOf(s, '卡「會員卡」').eventId).ok).toBe(true)
    expect([money(s), any(s.state.modules[CARDS])]).toEqual([50000, { list: [], quiet: 1 }])
    expect(any(moduleCtx(s)).query('core.calendar.entries')).toEqual([])
    expect(turnChanges(s).filter((l) => l.undone)).toHaveLength(3)
    expect(turnChanges(s).filter((l) => l.undoable)).toEqual([])
    expect(s.state.records.at(-1)!.facts.some((f) => f.includes('2,000'))).toBe(false)
    expect(undoChange(s, lineOf(s, '卡「會員卡」').eventId)).toMatchObject({ ok: false, reason: '撤銷：已經撤銷過了' })
  })

  it('重播、重生成、切換版本、存讀檔都一致；讀檔之後也能撤銷；過了一輪就不能', async () => {
    const { s, turn, next } = play([cards])
    await turn('好', [NOTE])
    undoChange(s, lineOf(s, '卡「會員卡」').eventId)
    next.extraction = [NOTE]
    await regenerateTurn(s)
    expect(money(s)).toBe(48000)
    const seen = turnVersions(s).map((v) => (switchVersion(s, v.versionId), money(s)))
    expect(seen.sort()).toEqual([48000, 50000])
    eachBranchReplays(s)
    switchVersion(s, turnVersions(s).at(-1)!.versionId)
    const loaded = saveAndLoad(s)
    expect(undoChange(loaded, lineOf(loaded, '卡「會員卡」').eventId).ok).toBe(true)
    expect(money(loaded)).toBe(50000)
    eachBranchReplays(loaded)
    await turn('走吧')
    expect(undoChange(s, s.state.events.find((e) => e.type === 'card_noted')!.id)).toMatchObject({ ok: false, reason: '撤銷：只能撤銷最新一輪的變化' })
  })

  it('那個指令自己沒有寫變化（只有扣款）：扣款那一行自己可以撤銷', async () => {
    const { s, turn } = play([cards])
    await turn('好', [{ type: 'note_card', params: { name: '會員卡', paid: 2000, same: true } }])
    const line = lineOf(s, '2,000')
    expect(line.undoable).toBe(true)
    expect(undoChange(s, line.eventId).ok).toBe(true)
    expect(money(s)).toBe(50000)
    eachBranchReplays(s)
  })

  it('玩家自己決定的（意圖解析、按鈕）引起的扣款照舊不能撤銷，也不標 origin', async () => {
    const { s, turn } = play([cards])
    await turn('好', [], [{ type: 'note_card', params: { name: '會員卡', paid: 2000 } }])
    expect(lineOf(s, '2,000').undoable).toBe(false)
    expect(s.state.events.filter((e) => e.origin)).toEqual([])
    // 卡是意圖解析記的，本來就能撤銷；玩家要付的錢不跟著退
    expect(undoChange(s, lineOf(s, '卡「會員卡」').eventId).ok).toBe(true)
    expect(money(s)).toBe(48000)
  })

  it('WB-05：擁有者說要一起撤的（undoWith）——這一輪為它記的欠款一起拿掉；別的欠款、以前欠的不動', async () => {
    const { s, turn } = play([cards])
    const owe = (what: string, amount: number) => ({ type: 'owe', params: { to: '櫃台', amount, what } })
    await turn('先問問', [owe('會員卡的押金', 500)])
    await turn('好', [owe('會員卡尾款', 9000), NOTE, owe('飲料錢', 60)])
    expect([money(s), debts(s)]).toEqual([48000, [500, 9000, 60]])
    expect(undoChange(s, lineOf(s, '卡「會員卡」').eventId).ok).toBe(true)
    expect([money(s), debts(s)]).toEqual([50000, [500, 60]])
    // 介面：那一行也標「已撤銷」，不用再按一次；飲料錢照舊自己撤
    expect(turnChanges(s).filter((l) => l.undone).map((l) => l.text).some((x) => x.includes('9,000'))).toBe(true)
    expect(turnChanges(s).filter((l) => l.undoable).map((l) => l.text)).toEqual([expect.stringContaining('60')])
    eachBranchReplays(s)
    // 反過來：只撤銷欠款，卡與錢不動
    const b = play([cards])
    await b.turn('好', [NOTE, owe('會員卡尾款', 9000)])
    expect(undoChange(b.s, lineOf(b.s, '9,000').eventId).ok).toBe(true)
    expect([money(b.s), debts(b.s), any(b.s.state.modules[CARDS]).list]).toEqual([48000, [], ['會員卡']])
    // 已經自己撤過的不會再撤一次
    expect(undoChange(b.s, lineOf(b.s, '卡「會員卡」').eventId).ok).toBe(true)
    expect([money(b.s), debts(b.s)]).toEqual([50000, []])
    eachBranchReplays(b.s)
  })

  it('療程的回診：改約之後撤銷，行事曆回到原本那一筆', async () => {
    const { s, turn } = play([treatmentModule as GameModule])
    const SAID = '好，就做這個'
    await turn(SAID, [{ type: 'record_treatment', params: { name: '鼻型微調', status: 'accepted', said: SAID, price: 15000, next: 7 } }])
    const visits = () => (any(moduleCtx(s)).query('core.calendar.entries') as { title: string; start: number }[]).map((e) => [e.title, e.start])
    const [before, item] = [visits(), structuredClone(any(s.state.modules.treatment).items[0])]
    expect(before).toHaveLength(1)
    await turn('改約晚一點', [{ type: 'record_treatment', params: { id: item.id, next: 14 } }])
    expect(visits()).not.toEqual(before)
    expect(undoChange(s, lineOf(s, '鼻型微調').eventId).ok).toBe(true)
    expect([visits(), any(s.state.modules.treatment).items[0]]).toEqual([before, item])
    eachBranchReplays(s)
  })

  it('報名課程付的學費：跟著課程卡一起撤銷', async () => {
    const { s, turn } = play([coursesModule as GameModule])
    const SAID = '好，我報名'
    await turn(SAID, [{ type: 'record_course', params: { name: '短影音剪輯', status: 'taking', said: SAID, time: '週四 19:00-21:00', fee: 2400, paid: 2400 } }])
    expect(money(s)).toBe(47600)
    expect(any(moduleCtx(s)).query('core.calendar.entries').length).toBeGreaterThan(0)
    expect(undoChange(s, s.state.events.find((e) => e.type === 'course_recorded')!.id).ok).toBe(true)
    expect([money(s), any(moduleCtx(s)).query('core.calendar.entries')]).toEqual([50000, []])
    eachBranchReplays(s)
  })

  it('療程付尾款：撤銷之後卡、錢、欠款一起回到付款之前；同一輪另外記的欠款照舊自己撤銷', async () => {
    const { s, turn } = play([treatmentModule as GameModule])
    const SAID = '好，就做這個'
    await turn(SAID, [
      { type: 'record_treatment', params: { name: '鼻型微調', status: 'accepted', said: SAID, effect: '鼻樑挺直', parts: ['expression'], price: 15000, paid: 3000 } },
      { type: 'owe', params: { to: '診所', amount: 15000, what: '鼻型微調尾款' } },
    ])
    // 欠款寫錯了（沒減掉付的）：引擎核成 12,000
    expect([money(s), debts(s)]).toEqual([47000, [12000]])
    const before = structuredClone(any(s.state.modules.treatment).items)
    await turn('把尾款付清', [{ type: 'record_treatment', params: { id: before[0].id, paid: 12000 } }])
    expect([money(s), debts(s), any(s.state.modules.treatment).items[0].paid]).toEqual([35000, [], 15000])
    expect(undoChange(s, lineOf(s, '療程').eventId).ok).toBe(true)
    expect([money(s), debts(s), any(s.state.modules.treatment).items]).toEqual([47000, [12000], before])
    eachBranchReplays(s)

    // 接受的那一輪：欠款是另一個指令記的，自己一行；引擎核對的更正跟著它退
    const again = play([treatmentModule as GameModule])
    await again.turn(SAID, [
      { type: 'record_treatment', params: { name: '鼻型微調', status: 'accepted', said: SAID, price: 15000, paid: 3000 } },
      { type: 'owe', params: { to: '診所', amount: 15000, what: '鼻型微調尾款' } },
    ])
    const owe = again.s.state.events.find((e) => e.type === 'debt_noted' && !e.payload.before)!
    expect(undoChange(again.s, owe.id).ok).toBe(true)
    expect([money(again.s), debts(again.s)]).toEqual([47000, []])
    expect(undoChange(again.s, again.s.state.events.find((e) => e.type === 'treatment_recorded')!.id).ok).toBe(true)
    expect([money(again.s), any(again.s.state.modules.treatment).items]).toEqual([50000, []])
    eachBranchReplays(again.s)
  })
})

describe('開新局的補齊（onNewGame；INV-94）', () => {
  const PHOTO = { id: 'photo', name: '攝影史', place: 'fsic_1f', time: '週二、週四 19:00-21:00', note: '看片子', elective: true }
  const student = (w: World): World => {
    const x = structuredClone(any(w))
    x.modules = { ...x.modules, courses: { terms: { weeks: 8, break: 1 }, schools: { test: { name: '測試大學', place: 'fsic_1f' } }, catalog: [PHOTO], places: [], interruptions: [] } }
    x.start = { ...x.start, time: 8 * 60, modules: { courses: { school: { id: 'test', note: '廣告系大三' }, take: ['photo'] } } }
    return x
  }
  const booked = (s: Session) => (any(moduleCtx(s)).query('core.calendar.entries') as { title: string; start: number; routine?: boolean }[]).filter((e) => e.routine)
  const open = (reply = '{"narrativeLine":"閒晃"}') => testSession({ intent: '{"commands":[]}', narration: '她看了一眼時間。', extraction: reply, summarization: '{"courses":[]}' }, [coursesModule as GameModule], { world: student }).session

  it('學生開局：第一輪之前行事曆與狀態欄就有這週的課；日誌是空的，沒有本輪變化', () => {
    const s = open()
    expect(booked(s).map((e) => [e.title, e.start])).toEqual([['攝影史', DAY + 19 * 60], ['攝影史', 3 * DAY + 19 * 60]])
    expect([s.state.events, turnChanges(s), s.state.turn]).toEqual([[], [], 0])
    expect(any(s.kernel.status(moduleCtx(s)).find((g) => g.id === 'calendar')).items.map((i: any) => [i.label, i.text]).slice(1)).toEqual([['明天 19:00', '攝影史'], ['一週內還有', '週四 19:00 攝影史']])
  })

  it('是時間線的根的一部分：第一輪照常、倒回與重生成之後還在、每個分支重播一致；存讀檔不會多排', async () => {
    const s = open()
    expect(booked(saveAndLoad(s))).toEqual(booked(s))
    const before = structuredClone(booked(s))
    await runTurn(s, '四處看看')
    await regenerateTurn(s)
    eachBranchReplays(s)
    expect(booked(s).map((e) => e.start)).toEqual(before.map((e) => e.start))
    const loaded = saveAndLoad(s)
    expect(booked(loaded)).toEqual(booked(s))
    eachBranchReplays(loaded)
    expect(rewindTurn(s)).toBeTruthy()
    expect(booked(s)).toEqual(before)
  })

  it('讀檔不跑；沒有模組要做時，開局的狀態一字不差', () => {
    let runs = 0
    const probe: GameModule = { id: 'test.open', name: '開局（測試）', tier: 'common', onNewGame: () => void (runs += 1) }
    const { session: s } = testSession({}, [probe])
    expect(runs).toBe(1)
    saveAndLoad(s)
    expect(runs).toBe(1)
    const { session: plain } = testSession({})
    expect([s.state.nextSeq, s.state]).toEqual([1, { ...plain.state, modules: s.state.modules }])
  })
})

describe('其他', () => {
  describe('WB-06：玩家自己說要做的，不列成「未記錄」', () => {
    const play = () => {
      const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
      const t = testSession(
        { intent: () => JSON.stringify({ commands: next.intent.splice(0) }), narration: '她把錢付了。', extraction: () => JSON.stringify({ narrativeLine: '付了錢', facts: [], commands: next.extraction.splice(0) }), summarization: '{"parts":[]}' },
        [economyModule as GameModule],
        { world: withMoney },
      )
      return { s: t.session, next }
    }
    const spend = (amount: number, what: string) => ({ type: 'spend', params: { amount, what } })
    const lines = (s: Session) => turnChanges(s).map((l) => [l.kind, l.text])

    it('玩家這一輪自己付的大筆花費，萃取又送一次：不再扣、不寫成正文替她決定；重生成也一樣', async () => {
      const { s, next } = play()
      next.intent = [spend(10000, '療程首付')]
      next.extraction = [spend(10000, '慢速療程首付')]
      await runTurn(s, '就做這個，先付一萬')
      expect(money(s)).toBe(40000)
      expect(lines(s).filter(([k]) => k === 'decision')).toEqual([])
      expect(lines(s).filter(([k]) => k === 'rejected')).toEqual([['rejected', '沒有記錄：花錢：這一輪已經決定過了']])
      next.extraction = [spend(10000, '慢速療程首付')]
      await regenerateTurn(s)
      expect([money(s), lines(s).filter(([k]) => k === 'decision')]).toEqual([40000, []])
      eachBranchReplays(s)
    })

    it('回答確認卡之後也算；金額不同、上一輪決定的、玩家沒說的，照舊出卡問（AI-87）', async () => {
      const { s, next } = play()
      next.intent = [{ ...spend(10000, '療程首付'), ask: true }]
      await runTurn(s, '好像可以')
      next.extraction = [spend(10000, '療程首付'), spend(20000, '加購')]
      await runTurn(s, '', { commands: [answerCommand(s.state.pending[0]!.id, 'confirm')] })
      expect(money(s)).toBe(40000)
      expect(s.state.pending.map((p) => p.title)).toEqual([expect.stringContaining('20,000')])
      next.extraction = [spend(10000, '又付一次')]
      await runTurn(s, '回家')
      expect(s.state.pending.map((p) => p.title)).toEqual([expect.stringContaining('10,000')])
      expect(money(s)).toBe(40000)
    })
  })

  describe('白箱：玩家剛改過的部位，照著寫的正文不是新的改變', () => {
    const cut = { type: 'note_body_change', params: { part: '頭髮', text: '淺金色短鮑伯' } }
    it('改完重生成：那個部位不記，別的部位照記；下一輪真的又變了照常記', async () => {
      const next: unknown[] = []
      const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: '鏡子裡是淺金色的短髮。', extraction: () => JSON.stringify({ narrativeLine: '照鏡子', facts: [], commands: next.splice(0) }), summarization: '{"parts":[]}' })
      await runTurn(s, '照鏡子')
      expect(runInstant(s, { type: 'edit_protagonist', params: { parts: { hair: '淺金色短鮑伯，髮尾內收' } } }).ok).toBe(true)
      next.push(cut, { type: 'note_body_change', params: { part: '手部', text: '虎口多了一道疤' } })
      await regenerateTurn(s)
      expect(s.state.protagonist.partWork!.notes.map((n) => n.part)).toEqual(['hands'])
      expect(turnChanges(s).filter((l) => l.kind === 'rejected').map((l) => l.text)).toEqual(['沒有記錄：身體的改變：頭髮玩家剛改過，照玩家寫的'])
      await runTurn(s, '回家')
      const last = (task: string) => fake.calls.filter((c) => c.task === task).at(-1)!.user
      expect(last('extraction')).toContain(LOOKS_RECORD_NOTE)
      expect(last('narration')).not.toContain(LOOKS_RECORD_NOTE)
      next.push({ type: 'note_body_change', params: { part: 'hair', text: '染回黑色' } })
      await runTurn(s, '染髮')
      expect(s.state.protagonist.partWork!.notes.some((n) => n.part === 'hair' && n.text === '染回黑色')).toBe(true)
      expect(partsOf(s.state.protagonist).hair).toBe('淺金色短鮑伯，髮尾內收')
      eachBranchReplays(s)
    })
  })

  describe('WB-10：萃取把指令寫在 commands 外面', () => {
    /** 測試用的指令：萃取能用的兩個、沒有參數的一個、只有系統能送的一個、判定類改記的一個 */
    const cmd = (type: string, extra: object = {}) => ({ type, tier: 2 as const, label: type, description: type, params: { name: '名稱' }, resolve: () => {}, ...extra })
    const toys = { id: 'test.toys', name: '玩具（測試）', tier: 'common', commands: [cmd('record_toy'), cmd('sell_toy'), cmd('wind_toy', { params: {} }), cmd('burn_toy', { sources: ['system'] }), cmd('buy_toy', { judged: true, recordAs: (c: object) => ({ ...c, type: 'record_toy' }) })] } as unknown as GameModule
    const read = async (reply: object, mode: 'combined' | 'split' = 'combined') => {
      const { session: s } = testSession({ extraction: JSON.stringify(reply) }, [toys])
      const ex = await extract(s, { body: '她看了看。', input: '看看', brief: { sceneMode: 'narrative', participants: [], location: '', time: 0, facts: [] } as any }, undefined, mode)
      return { got: ex.commands.map((c) => [c.type, c.params]), ids: ex.commands.map((c) => c.id), warnings: ex.warnings, source: ex.commands.every((c) => c.source === 'extraction') }
    }

    it('最外層的欄位名是萃取能用的指令：併進 commands（一筆或清單、有沒有包 params 都可以），不警告', async () => {
      const r = await read({ narrativeLine: '看看', record_toy: [{ name: '熊' }, { name: '兔', extra: 1 }], sell_toy: { params: { name: '車' } }, buy_toy: { type: 'buy_toy', params: { name: '球' } }, commands: [{ type: 'record_toy', params: { name: '狗' } }] })
      expect(r.got).toEqual([['record_toy', { name: '狗' }], ['record_toy', { name: '熊' }], ['record_toy', { name: '兔', extra: 1 }], ['sell_toy', { name: '車' }], ['buy_toy', { name: '球' }]])
      expect([r.ids, r.source, r.warnings]).toEqual([['t0.x1', 't0.x2', 't0.x3', 't0.x4', 't0.x5'], true, []])
    })

    it('「照正文記下」的指令去掉開頭、寫成複數也認得；別的動詞不猜', async () => {
      for (const key of ['toy', 'toys', 'record_toys']) expect(await read({ [key]: [{ name: '熊' }] })).toMatchObject({ got: [['record_toy', { name: '熊' }]], warnings: [] })
      expect(await read({ sell: [{ name: '熊' }] })).toMatchObject({ got: [], warnings: ['萃取寫了不認得的欄位，沒有記錄：sell'] })
    })

    it('裡外各寫一次的只算一次；清單裡格式不對的照舊警告', async () => {
      expect((await read({ sell_toy: { name: '車' }, commands: [{ type: 'sell_toy', params: { name: '車' } }] })).got).toEqual([['sell_toy', { name: '車' }]])
      expect(await read({ record_toy: ['熊', { name: '兔' }] })).toMatchObject({ got: [['record_toy', { name: '兔' }]], warnings: ['萃取的指令有 1 筆格式不對，沒有記錄'] })
      expect(await read({ record_toy: { name: '兔' }, commands: '沒有' })).toMatchObject({ got: [['record_toy', { name: '兔' }]], warnings: ['萃取的指令不是清單，沒有記錄'] })
    })

    it('沒有參數的指令寫成 "x": true、"true" 或 {}：算有；false、[]、null 是沒有，不警告；看不懂的照舊警告（AI-71）', async () => {
      for (const v of [true, 'true', {}, [{}]]) expect(await read({ wind_toy: v }), JSON.stringify(v)).toMatchObject({ got: [['wind_toy', {}]], warnings: [] })
      for (const v of [false, 'false', [], null, '']) expect(await read({ wind_toy: v }), JSON.stringify(v)).toMatchObject({ got: [], warnings: [] })
      expect(await read({ wind_toy: '轉了三圈' })).toMatchObject({ got: [], warnings: ['萃取的指令有 1 筆格式不對，沒有記錄'] })
      // 裡外各寫一次的只算一次（裡面沒寫 params 也一樣）
      for (const c of [{ type: 'wind_toy' }, { type: 'wind_toy', params: {} }]) expect((await read({ wind_toy: true, commands: [c] })).got).toEqual([['wind_toy', {}]])
      // 有參數的指令：true 不知道是哪一個，照舊警告；空的照舊略過
      expect(await read({ record_toy: true })).toMatchObject({ got: [], warnings: ['萃取的指令有 1 筆格式不對，沒有記錄'] })
      expect(await read({ record_toy: {} })).toMatchObject({ got: [], warnings: [] })
    })

    it('不認得的欄位、萃取不能用的指令：一條警告；空的不警告', async () => {
      const r = await read({ burn_toy: { name: '熊' }, mood: '開心', notes: [], memo: '', extra: null, more: {}, facts: [], scene: null, newNpcs: [] })
      expect(r).toMatchObject({ got: [], warnings: ['萃取寫了不認得的欄位，沒有記錄：burn_toy、mood'] })
    })

    it('拆成三個請求：只有「事件與狀態」那一個收指令，別的段寫了只警告', async () => {
      const r = await read({ record_toy: { name: '熊' } }, 'split')
      expect(r.got).toEqual([['record_toy', { name: '熊' }]])
      expect(r.warnings).toEqual(Array(2).fill('萃取寫了不認得的欄位，沒有記錄：record_toy'))
    })

    it('白箱的兩種寫法（record_treatment、treatments）：兩張等決定的卡都記得到', async () => {
      const items = [{ name: '玻尿酸鼻樑墊高', effect: '鼻樑挺高一些', parts: ['expression'], price: 3800, status: 'proposed' }, { name: '假體隆鼻', effect: '鼻樑挺直很多', parts: ['expression'], price: 19800, status: 'proposed' }]
      for (const key of ['record_treatment', 'treatments']) {
        const { session: s } = testSession({ intent: '{"commands":[]}', narration: '她報了兩種做法。', extraction: JSON.stringify({ narrativeLine: '聽介紹', [key]: items }), summarization: '{"parts":[]}' }, [economyModule as GameModule, treatmentModule as GameModule], { world: withMoney })
        const r = await runTurn(s, '問問看')
        expect(any(s.state.modules.treatment).items.map((t: any) => [t.name, t.status, t.price])).toEqual([['玻尿酸鼻樑墊高', 'proposed', 3800], ['假體隆鼻', 'proposed', 19800]])
        expect(r.warnings).toEqual([])
        eachBranchReplays(s)
      }
    })
  })

  it('WB-07：改寫部位的說明——剛開始只寫一點點，不加依據沒有的形狀，不寫和以前比的話', () => {
    for (const x of ['剛開始只寫「略微」，到一半寫「看得出來」，四分之三寫「明顯」', '依據沒寫的形狀（挺、翹）不加', '不寫「近來」「比先前」「還在變化」']) expect(PARTS_SPEC).toContain(x)
  })

  it('majorDecisions 與規則 E4：另外說明了怎麼記的照那個說明；寫進去的不再記成事實、身體的改變；玩家自己說的不寫', () => {
    const { session: s } = testSession({})
    const spec = eventsSegment.spec(s).split('\n').find((l) => l.startsWith('"majorDecisions"'))!
    for (const x of ['另外說明了怎麼記的，照那個說明記', '不要再寫進 facts，也不用 note_body_change 記', '玩家這一輪自己說要做的不寫']) expect(spec).toContain(x)
    expect(JSON.stringify(defaultPromptSet())).toContain('另外說明了怎麼記的，照那個說明')
  })

  it('狀態欄：後天起到一週內的例行行程收成一行，太多時寫還有幾筆；給 AI 的不變', () => {
    const lessons: GameModule = {
      id: 'test.lessons', name: '課（測試）', tier: 'common',
      commands: [{ type: 'book', tier: 2, sources: ['ui'], label: '排', description: '排', params: {}, resolve: (ctx, cmd) => { for (const e of cmd.params.entries as Record<string, unknown>[]) ctx.dispatch('add_calendar_entry', { routine: true, minutes: 120, ...e }) } }],
    }
    const stage = (days: number[]) => {
      const { session: s } = testSession({}, [lessons])
      const cmd = (type: string, params: Record<string, unknown>, source = 'ui') => resolveCommands(s, [any({ id: `t${s.state.nextSeq}`, type, params, source, tier: 2 })], { ambient: false })
      cmd('book', { entries: days.map((d) => ({ title: `課${d}`, start: d * DAY + 19 * 60, ref: `c@${d}` })) })
      return { s, cmd, items: () => any(s.kernel.status(moduleCtx(s)).find((g) => g.id === 'calendar')!.items) as { label?: string; text?: string }[] }
    }
    // 開局是週一（第 1 天）：明天逐筆列，週三起收成一行，一週以後的不列
    const { items, cmd } = stage([1, 2, 5, 8])
    expect(items().filter((i) => i.text?.includes('課'))).toEqual([
      expect.objectContaining({ label: '明天 19:00', text: '課1' }),
      expect.objectContaining({ label: '一週內還有', text: '週三 19:00 課2、週六 19:00 課5' }),
    ])
    cmd('add_calendar_entry', { title: '看牙醫', day: '第 6 天', time: '19:30' }, 'extraction')
    expect(items().find((i) => i.label === '一週內還有')!.text).toBe('週三 19:00 課2、週六 19:00 課5（時間衝突）')
    const many = stage([2, 2, 3, 3, 4, 4, 5, 5].map((d, i) => d + (i % 2) / 24))
    const text = many.items().find((i) => i.label === '一週內還有')!.text!
    expect(text.split('、')).toHaveLength(STATUS_ROUTINE_MAX)
    expect(text).toMatch(/……另外 2 筆$/)
    // 沒有例行的行程：沒有這一行
    expect(stage([]).items().some((i) => i.label === '一週內還有')).toBe(false)
  })
})
