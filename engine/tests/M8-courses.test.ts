// M8-courses 的驗收測試（dev/work/M8-courses.md；ADR 0049 §1–§5）：一門課一張卡，上課像另一種上班。
// 前面 22 個測試的編號對著工單 §7 的表；最後一段是工單其他寫明的規則。測試自己帶課程與經濟資料，不依賴魔都迷途世界包的課。
//
// 已用拋棄式的原型跑通過。如果是測試自己寫錯，照工單改測試並在回報寫明，不要反過來改模組。
// 第 1 天是週一；時間都是遊戲開始起算的分鐘數，day(1, 19) ＝ 第 2 天（週二）19:00。

import { beforeAll, describe, expect, it } from 'vitest'
import type { FakeReply } from '../src/ai/fake'
import type { GameModule } from '../src/kernel/types'
import { bodyModule } from '../src/modules/common/body'
import { economyModule } from '../src/modules/common/economy'
import { occupationModule } from '../src/modules/common/occupation'
import { availableActions, runAction } from '../src/pipeline/actions'
import { answerCommand, runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { createSession, moduleCtx, type Session } from '../src/pipeline/session'
import { saveGame } from '../src/pipeline/timeline'
import { regenerateTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const PATH = '../src/modules/common/courses'
let courses: GameModule[] = []
beforeAll(async () => {
  try {
    const m = (await import(/* @vite-ignore */ PATH)) as { coursesModule?: GameModule }
    courses = m.coursesModule ? [m.coursesModule] : []
  } catch {
    courses = [] // 還沒做：每個測試在 stage() 失敗
  }
})

const any = (x: unknown) => x as any
const DAY = 24 * 60
const WEEK = 7 * DAY
const day = (d: number, h = 0, m = 0) => d * DAY + h * 60 + m
const SCHOOL = 'university'
const HOME = 'old_compound'
const CLUB = 'shopping_district'

const PHOTO = { id: 'photo', name: '攝影史', place: SCHOOL, time: '週二、週四 19:00-21:00', note: '看片子，也要自己拍', elective: true }
const EDIT = { id: 'edit', name: '影像剪輯', place: SCHOOL, time: '週三 14:00-16:00', note: '電腦教室，兩人一組', elective: true }
const DRAMA = { id: 'drama', name: '戲劇概論', place: SCHOOL, time: '週二 18:00-20:00', note: '要上台', elective: true }
const NIGHT = { id: 'night', name: '夜間進修班', place: SCHOOL, time: '週二、週四 19:00-21:00', note: '下了班的人來上', weeks: 6, fee: 3600 }
const LOOSE = { id: 'poise', name: '形象課', place: CLUB, note: '五六個人，老師很溫和' }
const COURSES = {
  terms: { weeks: 8, break: 1 },
  schools: { test: { name: '測試大學', place: SCHOOL, note: '校風自由' } },
  catalog: [PHOTO, EDIT, DRAMA, NIGHT, LOOSE],
  places: [SCHOOL],
  interruptions: [],
}
const ECONOMY = {
  currency: { prefix: '¥', suffix: '' },
  payOrder: ['cash', 'wallet', 'bank'],
  lifestyle: { food: [{ id: 'free', name: '不花錢', monthly: 0 }] },
  lifestyleNames: { food: '飲食' },
  majorAmount: 3000,
  overdueStress: 10,
  wealthBands: [{ min: 0, label: '身無分文' }],
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
}
const c = (type: string, params: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ type, params, ...extra })
const rec = (params: Record<string, unknown>) => c('record_course', params)
const enroll = (course: string, ask = false) => c('enroll_course', { course }, ask ? { ask: true } : {})
const OFFER_ASK = '"courses"'

interface Opts {
  /** 是學生：開局就在修的課（目錄 id） */
  take?: string[]
  /** 主角在哪裡、從什麼時候開始（預設：家裡、第 1 天 08:00） */
  place?: string
  time?: number
  data?: Record<string, unknown>
  modules?: GameModule[]
  /** AI 開的選修清單 */
  offer?: FakeReply
  /** 每一輪的正文 */
  narration?: string
  /** 不載入 courses（和沒載入時比） */
  without?: boolean
}

function stage(o: Opts = {}) {
  if (!o.without) expect(courses, 'engine/src/modules/common/courses 還沒有匯出 coursesModule').toHaveLength(1)
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    // 測模組自己宣告的分頁，不看世界包放哪裡
    delete x.tabs
    x.modules = { ...x.modules, economy: ECONOMY, courses: { ...COURSES, ...o.data } }
    x.start = { ...x.start, locationId: o.place ?? HOME, time: o.time ?? day(0, 8) }
    x.start.modules = { ...x.start.modules, economy: { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 100000 }], expenses: [], lifestyle: { food: 'free' } } }
    delete x.start.modules.courses
    if (o.take) x.start.modules.courses = { school: { id: 'test', note: '廣告系大三' }, take: o.take }
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: o.narration ?? '她把筆記本收進包裡，看了一眼窗外。',
      extraction: () => JSON.stringify({ narrativeLine: '過了一會兒', facts: [], commands: next.extraction.splice(0) }),
      summarization: (r) => (r.user.includes(OFFER_ASK) ? (typeof o.offer === 'function' ? o.offer(r) : ((o.offer ?? '壞掉的') as string)) : '{"text":"摘要","keyFacts":[],"parts":[],"facts":[]}'),
    },
    [economyModule as GameModule, ...(o.modules ?? []), ...(o.without ? [] : courses)],
    { world },
  )
  const play = (input: string, p: { intent?: unknown[]; extraction?: unknown[]; signal?: AbortSignal } = {}) => {
    next.intent = [...(p.intent ?? [])]
    next.extraction = [...(p.extraction ?? [])]
    return runTurn(s, input, p.signal ? { signal: p.signal } : {})
  }
  /** 按介面的按鈕送出（安靜的一輪：沒有鉤子就不寫正文） */
  const ui = (...commands: { type: string; params?: Record<string, unknown> }[]) => runTurn(s, '', { commands, intent: false, quiet: true })
  const wait = (minutes: number) => ui({ type: 'wait', params: { minutes } })
  const until = async (t: number) => {
    expect(t, `現在 ${s.state.time}`).toBeGreaterThan(s.state.time)
    return wait(t - s.state.time)
  }
  const calls = (task: string) => fake.calls.filter((x) => x.task === task)
  const last = (task: string) => {
    const x = calls(task).at(-1)!
    return `${x.system}\n${x.user}`
  }
  const asked = () => calls('summarization').filter((x) => x.user.includes(OFFER_ASK)).length
  return { s, fake, play, ui, wait, until, calls, last, asked }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const st = (s: Session) => any(s.state.modules.courses)
/** 課程卡（查詢：held 是算到現在的應到） */
const items = (s: Session) => q(s, 'courses.items') as any[]
const only = (s: Session) => {
  expect(items(s)).toHaveLength(1)
  return items(s)[0]
}
const named = (s: Session, name: string) => items(s).find((x) => x.name === name)
const count = (s: Session, name?: string) => {
  const x = name ? named(s, name) : only(s)
  return [x.attended, x.held]
}
/** 行事曆上這門課的行程（ref 是「卡 id@開始時間」） */
const booked = (s: Session, id = only(s).id as string) => (q(s, 'core.calendar.entries') as any[]).filter((e) => String(e.ref ?? '').startsWith(`${id}@`))
const starts = (s: Session, id?: string) => booked(s, id).map((e) => e.start as number)
/** 這一輪的劇情鉤子（沒有時判定摘要不寫這一欄） */
const hooks = (r: { brief: { hooks?: string[] } }) => r.brief.hooks ?? []
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const total = (s: Session) => q(s, 'economy.accounts').reduce((a: number, x: any) => a + x.balance, 0) as number
const button = (s: Session) => availableActions(s).find((a) => a.id === 'courses.attend')
const attend = (s: Session) => runAction(s, 'courses.attend')
const panel = (s: Session) => any(availablePanels(s).find((p) => p.title === '課程'))
const buttons = (p: any) => (p?.sections ?? []).flatMap((x: any) => x.rows.flatMap((r: any) => r.buttons ?? [])) as any[]
const system = (s: Session, type: string, params: Record<string, unknown>) => resolveCommands(s, [any({ id: `sys${s.state.nextSeq}`, type, params, source: 'system', tier: 2 })], { ambient: false })
/** 這一輪說「上完了」的事實（判定結果或已知事實，同一句只算一次） */
const doneFacts = (s: Session, r: { brief: { facts: string[] } }) => [...new Set([...r.brief.facts, ...s.state.facts])].filter((f) => f.includes('上完了'))
const ending = (names: string, counts: string, term = '這學期') => `${names}${term}上完了（到課 ${counts}）。成績與老師的反應由你寫，要和到課的情形對得上，不寫出次數。`

describe('AI-53：今天沒有課，正文不要去上不存在的課', () => {
  const NONE = '今天主角沒有要上的課'
  it('在修的課今天沒有時段：正文知道；這裡開的課寫明不是主角的；有課那天不寫', async () => {
    const x = stage({ take: [PHOTO.id], place: SCHOOL, time: day(0, 9) })
    await x.play('我照課表去上今天的第一堂課。')
    expect(x.last('narration')).toContain(NONE)
    expect(x.last('narration')).toContain('這裡開的課（主角沒有選，不是主角的課）：')
    await x.until(day(1, 9))
    await x.play('吃早餐')
    expect(x.last('narration')).not.toContain(NONE)
  })

  it('不是學生、沒有卡：不提今天有沒有課', async () => {
    const y = stage({ place: SCHOOL })
    await y.play('看看公布欄')
    expect(y.last('narration')).not.toContain(NONE)
  })
})

describe('驗收條件', () => {
  it('1. 不是學生、沒有卡、不在談得到課的地點：提示詞、按鈕、面板和沒載入時一字不差；沒有事件', async () => {
    const run = async (without: boolean) => {
      const x = stage({ without })
      await x.play('整理房間')
      await x.wait(9 * DAY)
      await x.play('去樓下買早餐')
      return { calls: x.fake.calls.map((k) => [k.task, k.system, k.user]), actions: availableActions(x.s), panels: availablePanels(x.s), events: x.s.state.events.map((e) => e.type), s: x.s }
    }
    const [a, b] = [await run(false), await run(true)]
    expect(a.calls.map((k) => k[0])).toEqual(b.calls.map((k) => k[0]))
    a.calls.forEach((k, i) => expect(k[1] === b.calls[i]![1] && k[2] === b.calls[i]![2], `第 ${i + 1} 個請求（${k[0]}）`).toBe(true))
    expect([a.actions, a.panels, a.events]).toEqual([b.actions, b.panels, b.events])
    expect([st(a.s).school, items(a.s)]).toEqual([undefined, []])
  })

  it('2. 每週二、四的課過三週：行事曆最多排到 7 天後；應到 6；沒有鉤子', async () => {
    const x = stage()
    expect((await x.ui(enroll(NIGHT.name))).rejected).toEqual([])
    expect(starts(x.s)).toEqual([day(1, 19), day(3, 19)])
    expect(booked(x.s)[0]).toMatchObject({ title: NIGHT.name, end: day(1, 21), location: SCHOOL, routine: true, owner: 'courses' })
    for (let i = 0; i < 21; i++) {
      const r = await x.wait(DAY)
      expect([hooks(r), r.quiet], `第 ${i + 2} 天`).toEqual([[], true])
      expect(Math.max(...starts(x.s))).toBeLessThanOrEqual(x.s.state.time + WEEK)
      expect(starts(x.s)).toHaveLength(2)
    }
    expect(count(x.s)).toEqual([0, 6])
    expect(x.calls('narration')).toHaveLength(0)
    eachBranchReplays(x.s)
  })

  it('3. 一次跳過三週：應到一樣是 6，只算一次；跳到一堂課的中間，那一堂也只算一次、沒有被拒絕的行程', async () => {
    const x = stage()
    await x.ui(enroll(NIGHT.name))
    const r = await x.wait(3 * WEEK)
    expect([count(x.s), hooks(r)]).toEqual([[0, 6], []])
    await x.wait(60)
    expect(count(x.s)).toEqual([0, 6])
    expect(starts(x.s)).toEqual([day(22, 19), day(24, 19)])

    const y = stage()
    await y.ui(enroll(NIGHT.name))
    const r2 = await y.until(day(15, 20))
    expect(r2.rejected).toEqual([])
    expect(evs(y.s, 'command_rejected')).toEqual([])
    await y.until(day(16, 8))
    expect(count(y.s)).toEqual([0, 5])
  })

  it('4. 上課前 40 分鐘按「上課」：時間到下課、扣精力、到課與應到各 1、不呼叫正文與萃取', async () => {
    const x = stage({ take: ['photo'], place: SCHOOL, modules: [bodyModule as GameModule] })
    await x.until(day(1, 18, 20))
    expect(button(x.s)).toMatchObject({ label: '上課', quiet: true })
    expect(button(x.s)!.disabled).toBeUndefined()
    const from = x.s.state.nextSeq
    const r = await attend(x.s)
    expect(r.quiet).toBe(true)
    expect(x.s.state.time).toBe(day(1, 21))
    expect(x.s.state.events.filter((e) => e.seq >= from && e.type === 'stamina_changed').map((e) => e.payload.delta)).toEqual([-10])
    expect(count(x.s)).toEqual([1, 1])
    expect(r.brief.facts.join('\n')).toContain(`上了 2 小時的課（${PHOTO.name}）`)
    expect(evs(x.s, 'class_attended').map((e) => e.payload)).toEqual([expect.objectContaining({ id: only(x.s).id, start: day(1, 19), minutes: 120 })])
    expect([x.calls('narration').length, x.calls('extraction').length]).toEqual([0, 0])
    eachBranchReplays(x.s)
  })

  it('5. 同一堂只記一次：按了之後萃取又寫、玩家說去上課而同一輪萃取也寫；再按一次是灰的，寫下一堂是什麼時候', async () => {
    const x = stage({ take: ['photo'], place: SCHOOL })
    await x.until(day(1, 18, 20))
    await attend(x.s)
    expect(button(x.s)!.disabled).toMatch(/週四.*19:00/)
    await expect(attend(x.s)).rejects.toThrow()
    await x.play('下課了，收東西', { extraction: [rec({ id: only(x.s).id, name: PHOTO.name, attended: 1 })] })
    expect(count(x.s)).toEqual([1, 1])
    await x.until(day(3, 18, 30))
    const r = await x.play('去上攝影史', { intent: [c('attend_class')], extraction: [rec({ id: only(x.s).id, name: PHOTO.name, attended: 1 })] })
    expect([r.rejected, count(x.s)]).toEqual([[], [2, 2]])
  })

  it('6. 沒按，正文寫到上了課：快上課、上課中、同一天下課後都記到同一堂；隔天不記，也不提示；寫 2 記最近的兩堂', async () => {
    const x = stage({ take: ['photo'], place: SCHOOL })
    const wrote = async (n = 1) => {
      const [t, stamina] = [x.s.state.time, evs(x.s, 'stamina_changed').length]
      const r = await x.play('坐進教室', { extraction: [rec({ id: only(x.s).id, name: PHOTO.name, attended: n })] })
      expect(r.rejected).toEqual([])
      expect([x.s.state.time - t < 60, evs(x.s, 'stamina_changed').length]).toEqual([true, stamina])
      return count(x.s)
    }
    // 早上寫到的不算今晚那一堂；開始前一小時內才算
    await x.until(day(1, 10))
    expect((await wrote())[0]).toBe(0)
    await x.until(day(1, 18, 30))
    expect((await wrote())[0]).toBe(1)
    await x.until(day(1, 19, 30))
    expect((await wrote())[0]).toBe(1)
    await x.until(day(1, 22))
    expect(await wrote()).toEqual([1, 1])
    // 週四：只在下課後寫 → 記；隔天才寫 → 不記
    await x.until(day(3, 21, 30))
    expect(await wrote()).toEqual([2, 2])
    await x.until(day(8, 23))
    await x.until(day(9, 10))
    expect(await wrote()).toEqual([2, 3])
    // 一輪裡過了兩堂（週四、週二）：寫 2 兩堂都記；寫 5 也最多記到可以記的
    const r = await x.play('這幾天都有去上課', { intent: [c('wait', { minutes: 7 * DAY })], extraction: [rec({ id: only(x.s).id, name: PHOTO.name, attended: 5 })] })
    expect([r.rejected, count(x.s)]).toEqual([[], [4, 5]])
    eachBranchReplays(x.s)
  })

  it('7. 途中有事：停在第一小時、有鉤子、寫正文、算到課', async () => {
    const x = stage({ take: ['photo'], place: SCHOOL, data: { interruptions: [{ id: 'ask', chance: 1, text: '老師點到主角', hook: '老師點到主角回答' }] } })
    await x.until(day(1, 18, 20))
    const r = await attend(x.s)
    expect([!!r.quiet, hooks(r), x.calls('narration').length]).toEqual([false, ['老師點到主角回答'], 1])
    expect(x.s.state.events.find((e) => e.type === 'class_attended')!.payload).toMatchObject({ minutes: 60, interrupted: expect.anything() })
    expect(only(x.s).attended).toBe(1)
    expect(x.s.state.time).toBeLessThan(day(1, 21))
    await x.until(day(1, 21, 30))
    expect(count(x.s)).toEqual([1, 1])
  })

  it('8. 沒有固定時段的課：不進行事曆、沒有應到；一次 2 小時（或寫的時數）；一天一次', async () => {
    const x = stage({ place: CLUB })
    await x.ui(enroll(LOOSE.name))
    expect([booked(x.s), only(x.s).status]).toEqual([[], 'taking'])
    const t = x.s.state.time
    expect((await attend(x.s)).quiet).toBe(true)
    expect([x.s.state.time - t, count(x.s)]).toEqual([120, [1, 0]])
    expect(button(x.s)!.disabled).toBeTruthy()
    await x.play('又聊了一下', { extraction: [rec({ id: only(x.s).id, name: LOOSE.name, attended: 1 })] })
    expect(count(x.s)).toEqual([1, 0])
    await x.until(day(1, 9))
    expect(button(x.s)!.disabled).toBeUndefined()
    await x.play('去上形象課', { extraction: [rec({ id: only(x.s).id, name: LOOSE.name, time: '每次 3 小時', attended: 1 })] })
    expect(count(x.s)).toEqual([2, 0])
    await x.until(day(2, 9))
    await attend(x.s)
    expect([x.s.state.time, count(x.s), booked(x.s)]).toEqual([day(2, 12), [3, 0], []])
  })

  it('9. 上班蓋過一堂課：班照上、應到加一、到課不變，其他和沒有這門課時一樣', async () => {
    const job: GameModule = { id: 'test.job', name: '工作（測試）', tier: 'common', contributes: { jobs: () => ({ key: 'j', title: '助理', occupation: 'studio_assistant', workplace: SCHOOL, pay: { hourly: 30 } }) } }
    const run = async (take: string[]) => {
      const x = stage({ take, place: SCHOOL, modules: [bodyModule as GameModule, occupationModule as GameModule, job] })
      await x.until(day(1, 18))
      const r = await x.ui(c('work_shift', { hours: 4 }))
      expect([r.rejected, hooks(r)]).toEqual([[], []])
      await x.until(day(2, 9))
      const body = any(x.s.state.modules.body)
      return { s: x.s, rest: [evs(x.s, 'shift_worked').length, total(x.s), body.stress, body.stamina, q(x.s, 'economy.debts')] }
    }
    const [a, b] = [await run(['photo']), await run([])]
    expect(count(a.s)).toEqual([0, 1])
    expect(a.rest).toEqual(b.rest)
    expect(a.rest[0]).toBe(1)
  })

  it('10. 猶豫的報名先出確認卡、等回答時不算；正文寫主角報了名就照記（ADR 0068）；只是介紹的是等決定、不排課', async () => {
    const card = { name: '花藝班', status: 'taking', place: CLUB, time: '週六 10:00-12:00' }
    const maybe = '嗯……好像可以報'
    const a = stage()
    const r = await a.play(maybe, { intent: [enroll(card.name, true)], extraction: [rec({ ...card, said: maybe })] })
    expect(r.pending).toHaveLength(1)
    expect([only(a.s).status, booked(a.s)]).toEqual(['proposed', []])
    await a.ui(answerCommand(r.pending[0]!.id, 'confirm'))
    expect([only(a.s).status, starts(a.s)]).toEqual(['taking', [day(5, 10)]])
    // 沒有卡也先問；拒絕就沒有
    const b = stage()
    const r2 = await b.play(maybe, { intent: [enroll(NIGHT.name, true)] })
    expect([r2.pending.length, items(b.s).filter((x) => x.status === 'taking')]).toEqual([1, []])
    await b.ui(answerCommand(r2.pending[0]!.id, 'decline'))
    expect(items(b.s).filter((x) => x.status === 'taking')).toEqual([])
    const x = stage()
    await x.play('聽她介紹', { extraction: [rec({ ...card, status: 'proposed' })] })
    expect(only(x.s).status).toBe('proposed')
    await x.wait(2 * WEEK)
    expect([booked(x.s), count(x.s)]).toEqual([[], [0, 0]])
    // 不用玩家的原話：正文寫主角報了名
    const y = stage()
    await y.play('聽她介紹', { extraction: [rec(card)] })
    expect([only(y.s).status, starts(y.s).length > 0]).toEqual(['taking', true])
  })

  it('10b. 正文替主角報名、離校有通知；在修的列在「還算數的」；玩家這一輪退掉的，正文寫成報了名不記', async () => {
    const card = { name: '花藝班', status: 'taking', place: CLUB, time: '週六 10:00-12:00' }
    const notices = (s: Session) => turnChanges(s).flatMap((l) => (l.notice ? [l.notice] : []))
    const x = stage()
    const money = total(x.s)
    await x.play('聽她介紹', { extraction: [rec({ ...card, paid: 900 })] })
    expect(money - total(x.s)).toBe(900)
    expect(notices(x.s)).toEqual(['主角報名了「花藝班」（¥900）。'])
    expect(any(moduleCtx(x.s)).gather('standing').flatMap((g: any) => g.value)).toContainEqual(expect.objectContaining({ id: only(x.s).id, what: '課程「花藝班」' }))
    eachBranchReplays(x.s)
    // 自己按鈕報的：沒有「替你決定」的通知
    const y = stage()
    await y.ui(enroll(NIGHT.name))
    expect(notices(y.s)).toEqual([])
    await y.play('不上了', { intent: [c('drop_course', { course: NIGHT.name })], extraction: [rec({ name: NIGHT.name, status: 'taking', paid: 3600 })] })
    expect(items(y.s)).toEqual([])
    eachBranchReplays(y.s)
    const z = stage({ take: ['photo'] })
    await z.play('通知', { extraction: [c('note_school', { text: '已經離校', left: true })] })
    expect(notices(z.s)).toEqual(['主角離開了測試大學。'])
  })

  it('11. 沒有卡當場報名，萃取補上時段與學費（又送一次同金額的 spend）：一張卡、排進行事曆、錢只扣一次', async () => {
    const said = '我要報名插畫班，學費現在付'
    const fill = rec({ name: '商業插畫進修班', status: 'taking', said, place: SCHOOL, time: '週二、週四 19:00-21:00', note: '小班', paid: 3600 })
    const spend = c('spend', { amount: 3600, what: '插畫班學費' })
    for (const extraction of [[fill, spend], [spend, fill]]) {
      const x = stage()
      const money = total(x.s)
      const r = await x.play(said, { intent: [enroll('插畫班')], extraction })
      expect([r.pending, r.rejected.filter((t) => !t.includes('已經記過了'))]).toEqual([[], []])
      expect(only(x.s)).toMatchObject({ status: 'taking', note: '小班', place: SCHOOL })
      expect(starts(x.s)).toEqual([day(1, 19), day(3, 19)])
      expect(money - total(x.s)).toBe(3600)
      eachBranchReplays(x.s)
    }
  })

  it('12. 學期結束，到課 0 與全到：都只有一條事實與一個鉤子，沒有別的後果；同一天結束的合成一個', async () => {
    const x = stage({ take: ['photo', 'edit'] })
    const money = total(x.s)
    const r = await x.wait(8 * WEEK)
    expect(items(x.s).map((k) => [k.status, k.attended, k.held])).toEqual([['ended', 0, 16], ['ended', 0, 8]])
    expect(doneFacts(x.s, r).sort()).toEqual([`${EDIT.name}上完了，到課 0／8`, `${PHOTO.name}上完了，到課 0／16`].sort())
    expect(hooks(r)).toEqual([ending(`${PHOTO.name}、${EDIT.name}`, '0／16、0／8')])
    expect([total(x.s), st(x.s).school.note, evs(x.s, 'course_ended').length]).toEqual([money, '廣告系大三', 2])

    const y = stage({ take: ['photo'], place: SCHOOL })
    for (let w = 0; w < 8; w++)
      for (const d of [1, 3]) {
        await y.until(day(w * 7 + d, 18, 30))
        await attend(y.s)
      }
    expect(count(y.s)).toEqual([16, 16])
    const r2 = await y.until(8 * WEEK)
    expect([only(y.s).status, hooks(r2)]).toEqual(['ended', [ending(PHOTO.name, '16／16')]])
    expect(doneFacts(y.s, r2)).toEqual([`${PHOTO.name}上完了，到課 16／16`])
    await y.wait(DAY)
    expect(evs(y.s, 'course_ended')).toHaveLength(1)
    eachBranchReplays(y.s)
  })

  describe('13. 新的學期', () => {
    const LIST = ['城市散步', '品牌與敘事', '羽球（初級）', '聲音與錄音', '展覽導讀'].map((name, i) => ({ name, time: `週${'一二三四五'[i]} 1${i}:00-1${i + 1}:30`, note: '說明' }))
    const GOOD = JSON.stringify({ courses: [...LIST, { name: '時段看不懂的', time: '有空就來', note: '' }, { time: '週一 08:00-09:00' }] })
    const names = (s: Session) => st(s).offer.courses.map((k: any) => k.name)
    const CATALOG = [EDIT.name, DRAMA.name]

    it('AI 回五門：同一輪換上去，一個學期只請一次；重播與切換版本不呼叫 AI', async () => {
      const x = stage({ take: ['photo'], offer: GOOD })
      await x.wait(8 * WEEK)
      expect([names(x.s), st(x.s).offer.term, x.asked()]).toEqual([LIST.map((k) => k.name), 2, 1])
      expect(st(x.s).offer.courses.every((k: any) => k.place === SCHOOL)).toBe(true)
      const prompt = x.calls('summarization').find((k) => k.user.includes(OFFER_ASK))!.user
      for (const t of ['測試大學', '廣告系大三', PHOTO.name, EDIT.name, '4 到 6 門選修課']) expect(prompt).toContain(t)
      await x.play('看看選課系統')
      await regenerateTurn(x.s)
      const n = x.fake.calls.length
      for (const v of turnVersions(x.s)) switchVersion(x.s, v.versionId)
      eachBranchReplays(x.s)
      expect(names(saveAndLoad(x.s))).toEqual(LIST.map((k) => k.name))
      expect([x.fake.calls.length, x.asked()]).toEqual([n, 1])
      // 選一門：從開學那天開始，那個學期結束就上完
      await x.ui(enroll('品牌與敘事'))
      expect(named(x.s, '品牌與敘事')).toMatchObject({ status: 'taking', from: 9 * WEEK, until: 17 * WEEK, term: 2 })
      await x.until(17 * WEEK)
      expect(count(x.s, '品牌與敘事')).toEqual([0, 8])
      expect([named(x.s, '品牌與敘事').status, st(x.s).offer.term]).toEqual(['ended', 3])
    })

    it('壞掉的 JSON、一門都沒有、丟例外：照目錄的清單（修過的不列），不再呼叫，照樣選得到', async () => {
      const replies: FakeReply[] = ['壞掉的', '{"courses":[]}', '{"courses":[{"name":"只有名字怪怪的","time":"有空就來"}]}', () => { throw new Error('服務掛了') }]
      for (const [i, offer] of replies.entries()) {
        const x = stage({ take: ['photo'], offer })
        await x.wait(8 * WEEK)
        for (let k = 0; k < 4; k++) await x.play('過日子')
        expect([names(x.s), x.asked()], `第 ${i + 1} 種`).toEqual([CATALOG, 1])
        expect((await x.ui(enroll(EDIT.name))).rejected).toEqual([])
        expect(named(x.s, EDIT.name).status).toBe('taking')
      }
    })

    it('玩家已經選了：不換清單，也不再請 AI', async () => {
      const stop = new AbortController()
      const x = stage({ take: ['photo'], offer: () => { stop.abort(); throw new Error('aborted') } })
      // 玩家按了停止（不算失敗）：下一輪本來會再請一次
      await runTurn(x.s, '發呆到學期結束', { commands: [c('wait', { minutes: 8 * WEEK })], signal: stop.signal })
      expect([names(x.s), x.asked()]).toEqual([CATALOG, 1])
      await x.ui(enroll(EDIT.name))
      await x.play('過日子')
      expect(x.asked()).toBe(1)
      const r = system(x.s, 'offer_courses', { term: 2, result: JSON.parse(GOOD) })
      expect([names(x.s), r.rejected.length]).toEqual([CATALOG, 1])
    })

    it('一次跳過好幾個學期：只開現在用得到的那一個', async () => {
      const x = stage({ take: ['photo'], offer: GOOD })
      await x.until(17 * WEEK + DAY)
      expect([[...new Set(evs(x.s, 'courses_offered').map((e) => e.payload.term))], st(x.s).offer.term, x.asked()]).toEqual([[3], 3, 1])
      const y = stage({ take: ['photo'], offer: GOOD })
      await y.until(19 * WEEK)
      expect(st(y.s).offer.term).toBe(3)
    })
  })

  it('14. 一次選兩門撞時間的：都在修，行事曆標衝突；學期中加選的從現在算，到這個學期結束', async () => {
    const x = stage({ take: [] })
    const r = await x.ui(enroll(PHOTO.name), enroll(DRAMA.name))
    expect([r.rejected, items(x.s).map((k) => k.status)]).toEqual([[], ['taking', 'taking']])
    const clash = q(x.s, 'core.calendar.conflicts') as string[]
    expect(clash.sort()).toEqual([PHOTO.name, DRAMA.name].map((n) => booked(x.s, named(x.s, n).id)[0].id).sort())
    await x.until(2 * WEEK + day(2, 9))
    await x.ui(enroll(EDIT.name))
    expect(named(x.s, EDIT.name)).toMatchObject({ until: 8 * WEEK, term: 1 })
    await x.until(8 * WEEK)
    expect([count(x.s, EDIT.name), count(x.s, PHOTO.name)]).toEqual([[0, 6], [0, 16]])
  })

  it('15. 玩家改時段再重生成：還是改過的；舊的行程在下一次時間推進時消失；之前的應到不變、改掉的那堂不算', async () => {
    const x = stage({ take: ['photo'] })
    await x.until(day(3, 8))
    await x.play('吃早餐')
    const id = only(x.s).id
    expect([count(x.s), starts(x.s)]).toEqual([[0, 1], [day(3, 19), day(8, 19)]])
    expect(runInstant(x.s, c('edit_course', { id, time: '週五 10:00-12:00' }))).toEqual({ ok: true })
    await regenerateTurn(x.s)
    for (const v of turnVersions(x.s)) {
      switchVersion(x.s, v.versionId)
      expect([only(x.s).time, count(x.s)], v.versionId).toEqual(['週五 10:00-12:00', [0, 1]])
    }
    await x.wait(30)
    expect(starts(x.s)).toEqual([day(4, 10)])
    await x.until(day(5, 8))
    expect(count(x.s)).toEqual([0, 2])
    expect(starts(x.s)).toEqual([day(11, 10)])
    eachBranchReplays(x.s)
    // 改了之後一次跳過原本那一堂：不算
    const y = stage({ take: ['photo'] })
    await y.until(day(3, 8))
    runInstant(y.s, c('edit_course', { id: only(y.s).id, time: '週五 10:00-12:00' }))
    await y.until(day(5, 8))
    expect(count(y.s)).toEqual([0, 2])
  })

  it('16. 行程被取消（停課）：不算應到，也沒有再排回去', async () => {
    const x = stage({ take: ['photo'] })
    const [first] = booked(x.s).length ? booked(x.s) : (await x.wait(10), booked(x.s))
    expect(first.start).toBe(day(1, 19))
    await x.play('班群說這週二停課', { extraction: [c('cancel_calendar_entry', { id: first.id })] })
    expect(starts(x.s)).toEqual([day(3, 19)])
    await x.wait(60)
    expect(starts(x.s)).toEqual([day(3, 19)])
    await x.until(day(2, 8))
    expect(count(x.s)).toEqual([0, 0])
    await x.until(day(4, 8))
    expect(count(x.s)).toEqual([0, 1])
  })

  it('17. note_school 帶 left：不再是學生、選修結束、之後不再有清單；撤銷之後都回來；不是學生時略過', async () => {
    const x = stage({ take: ['photo'], offer: '{"courses":[]}' })
    await x.until(day(2, 9))
    const seen = () => [st(x.s).school, only(x.s).status, count(x.s), st(x.s).offer]
    const before = structuredClone(seen())
    const r = await x.play('學校的通知寄到了', { extraction: [c('note_school', { text: '已經離校', left: true })] })
    expect(r.rejected).toEqual([])
    expect([st(x.s).school, only(x.s).status]).toEqual([undefined, 'ended'])
    expect(buttons(panel(x.s)).filter((b) => b.command.type === 'enroll_course')).toEqual([])
    const lines = r.changes.filter((k) => k.undoable)
    expect(lines).toHaveLength(1)
    expect(undoChange(x.s, lines[0]!.eventId).ok).toBe(true)
    expect(seen()).toEqual(before)
    // 不撤銷：學期過去也沒有清單
    const y = stage({ take: ['photo'] })
    await y.play('通知', { extraction: [c('note_school', { text: '已經離校', left: true })] })
    await y.wait(9 * WEEK)
    expect([evs(y.s, 'courses_offered').length, y.asked(), booked(y.s)]).toEqual([0, 0, []])
    // 只改一行
    const z = stage({ take: ['photo'] })
    await z.play('升上大四', { extraction: [c('note_school', { text: '廣告系大四' })] })
    expect([st(z.s).school, only(z.s).status]).toEqual([{ id: 'test', note: '廣告系大四' }, 'taking'])
    const n = stage()
    const r2 = await n.play('聊起學校', { extraction: [c('note_school', { text: '廣告系大四' })] })
    expect([st(n.s).school, r2.rejected]).toEqual([undefined, []])
  })

  it('18. 舊存檔（沒有這個模組時存的）：讀得進來，沒有學籍、沒有課，照樣能玩', async () => {
    const old = stage({ without: true })
    await old.play('整理房間')
    const data = JSON.parse(JSON.stringify(saveGame(old.s)))
    expect(data.state.modules.courses).toBeUndefined()
    expect(courses).toHaveLength(1)
    const s = createSession({ world: old.s.world, prompts: old.s.prompts, ai: old.s.ai, modules: [economyModule as GameModule, ...courses], state: data.state, timeline: data.timeline })
    await runTurn(s, '出門')
    expect([st(s).school, items(s), panel(s)]).toEqual([undefined, [], undefined])
    await runTurn(s, '', { commands: [enroll(NIGHT.name)] })
    expect(starts(s)).toHaveLength(2)
  })

  it('19. weeks: 6、starts: 7，過八週：開課前不排、沒有應到、按鈕是灰的；應到 12；自己上完，一條事實、一個鉤子', async () => {
    const x = stage({ place: SCHOOL })
    const said = '我要報名'
    await x.play(said, { extraction: [rec({ name: '寫作班', status: 'taking', said, place: SCHOOL, time: '週二、週四 19:00-21:00', weeks: 6, starts: 7 })] })
    expect(only(x.s)).toMatchObject({ from: WEEK, until: 7 * WEEK })
    expect(starts(x.s).filter((t) => t < WEEK)).toEqual([])
    await x.until(day(1, 18, 30))
    expect(button(x.s)!.disabled).toBeTruthy()
    await x.play('站在教室外面', { extraction: [rec({ id: only(x.s).id, name: '寫作班', attended: 1 })] })
    await x.until(day(6, 8))
    expect(count(x.s)).toEqual([0, 0])
    const r = await x.until(8 * WEEK)
    expect([only(x.s).status, count(x.s), booked(x.s)]).toEqual(['ended', [0, 12], []])
    expect(doneFacts(x.s, r)).toEqual(['寫作班上完了，到課 0／12'])
    expect(hooks(r)).toEqual([ending('寫作班', '0／12', '')])
  })

  it('20. 沒有寫期限：從下一個時段開始排，不會自己上完；寫壞的只略過那一欄', async () => {
    const said = '我要報名'
    const base = { name: '寫作班', status: 'taking', said, place: SCHOOL, time: '週二、週四 19:00-21:00', note: '小班' }
    for (const extra of [{}, { weeks: '六週', starts: -1 }, { weeks: -2, starts: '下週' }, { weeks: 0, starts: 1.5 }]) {
      const x = stage()
      const r = await x.play(said, { extraction: [rec({ ...base, ...extra })] })
      const label = JSON.stringify(extra)
      expect([r.rejected, starts(x.s)], label).toEqual([[], [day(1, 19), day(3, 19)]])
      expect([only(x.s).note, only(x.s).until], label).toEqual(['小班', undefined])
      await x.wait(12 * WEEK)
      expect([only(x.s).status, count(x.s)], label).toEqual(['taking', [0, 24]])
    }
  })

  it('21. 等決定的卡有 weeks、starts：開課前報名從記下的那天、開課後才報名從報名那天；都上滿 weeks 週', async () => {
    const card = { name: '寫作班', status: 'proposed', place: SCHOOL, time: '週二、週四 19:00-21:00', weeks: 2, starts: 7 }
    for (const [on, from] of [[day(2, 8), WEEK], [day(10, 8), day(10, 8)]] as const) {
      const x = stage()
      await x.play('問問看', { extraction: [rec(card)] })
      await x.until(on)
      expect([only(x.s).status, booked(x.s), count(x.s)]).toEqual(['proposed', [], [0, 0]])
      await x.ui(enroll('寫作班'))
      expect(only(x.s)).toMatchObject({ status: 'taking', from, until: from + 2 * WEEK })
      await x.until(5 * WEEK)
      expect([only(x.s).status, count(x.s)]).toEqual(['ended', [0, 4]])
    }
  })

  it('22. 時段的寫法：「每週六 10:00-11:30」每週六一堂；每天、兩段、好幾天都看得懂；看不懂的照樣記下、不排', async () => {
    const forms: [string, number[]][] = [
      ['每週六 10:00-11:30', [day(5, 10)]],
      ['週六 10:00-11:30', [day(5, 10)]],
      ['週二、週四 19:00-21:00', [day(1, 19), day(3, 19)]],
      ['週一 09:00-11:00、週五 14:00-16:00', [day(0, 9), day(4, 14)]],
      ['每天 10:00-16:00', [0, 1, 2, 3, 4, 5, 6].map((d) => day(d, 10))],
      ['有空的時候', []],
      ['每次 3 小時', []],
    ]
    for (const [time, want] of forms) {
      const x = stage()
      await x.play('我要報名', { extraction: [rec({ name: '寫作班', status: 'taking', said: '我要報名', place: SCHOOL, time })] })
      expect([only(x.s).time, starts(x.s)], time).toEqual([time, want])
    }
    const x = stage()
    await x.play('我要報名', { extraction: [rec({ name: '寫作班', status: 'taking', said: '我要報名', place: SCHOOL, time: '每週六 10:00-11:30' })] })
    expect(booked(x.s)[0].end).toBe(day(5, 11, 30))
    await x.wait(3 * WEEK)
    expect(count(x.s)).toEqual([0, 3])
  })
})

describe('其他寫明的規則', () => {
  it('提示詞：意圖解析與萃取每一輪都有課的清單（帶 id）；正文只在有關的時候有，不寫 id', async () => {
    const x = stage({ take: ['photo'] })
    const id = only(x.s).id as string
    await x.play('整理房間')
    for (const task of ['narration', 'intent', 'extraction']) expect(x.last(task), task).toContain('學籍：測試大學，廣告系大三（第 1 學期第 1 週，共 8 週）')
    for (const task of ['intent', 'extraction']) expect(x.last(task), task).toContain(`- ${id} ${PHOTO.name}（`)
    // 明天的課由行事曆的那一行告訴正文，這裡不重複
    expect(x.last('narration')).not.toContain('在修的課')
    expect(x.last('narration')).not.toContain('到課的次數是遊戲在記的')
    expect(x.last('intent')).toContain('attend_class：玩家說去上課、把這堂課上完時用')
    expect(x.last('extraction')).toContain('課程（學校的課、進修班、培訓、教練課這類要去很多次的）用 record_course 記')
    expect(x.last('extraction')).toContain('主角的學籍有變化時用 note_school 記')
    // 今天有課：正文也有，帶怎麼寫；沒去的隔天起才寫
    await x.until(day(3, 9))
    await x.play('吃早餐')
    expect(x.last('narration')).toContain(`- ${PHOTO.name}（`)
    expect(x.last('narration')).toContain('到課 0／1，上一堂沒去')
    expect(x.last('narration')).toContain('到課的次數是遊戲在記的，只給你參考')
    expect(x.last('narration')).not.toContain(`${id} `)
    // 不是學生、沒有卡，但人在談得到課的地點：這裡開的課、報名與記錄的用法；沒有學籍的那一段
    const y = stage({ place: SCHOOL })
    await y.play('看看公布欄')
    expect(y.last('narration')).toContain(NIGHT.name)
    expect(y.last('intent')).toContain('enroll_course：')
    expect(y.last('extraction')).toContain('用 record_course 記')
    expect(y.last('extraction')).not.toContain('note_school')
    // 還沒開課的寫哪天開課
    await y.play('我要報名', { extraction: [rec({ name: '寫作班', status: 'taking', said: '我要報名', place: SCHOOL, time: '週二 19:00-21:00', starts: 8 })] })
    await y.play('回座位')
    expect(y.last('intent')).toContain('第 9 天（週二）開課')
  })

  it('面板：學籍、在修的、選修清單；退掉；還沒選時有角標；玩家改、刪；沒有學籍也沒有卡時沒有', async () => {
    const x = stage({ take: ['photo'], place: SCHOOL })
    const text = () => JSON.stringify(panel(x.s))
    expect(text()).toContain('廣告系大三')
    expect(text()).toContain('第 1 學期')
    expect(panel(x.s).tab).toBe('work')
    const labels = (label: string) => buttons(panel(x.s)).filter((b) => b.label === label)
    expect(labels('退掉')).toHaveLength(1)
    expect(labels('選').map((b) => b.command.params.course).sort()).toHaveLength(2)
    await x.until(day(1, 18, 30))
    await attend(x.s)
    expect(text()).toContain('到課 1／1')
    await x.ui(labels('退掉')[0]!.command)
    expect(items(x.s).filter((k) => k.status === 'taking')).toEqual([])
    await x.wait(10)
    expect(q(x.s, 'core.calendar.entries')).toEqual([])
    await x.until(8 * WEEK + 60)
    expect(panel(x.s).badge).toBeGreaterThan(0)
    await x.ui(labels('選')[0]!.command)
    expect(panel(x.s).badge).toBeUndefined()

    const y = stage()
    expect(panel(y.s)).toBeUndefined()
    await y.play('問問看', { extraction: [rec({ name: '花藝班', status: 'proposed', place: CLUB })] })
    expect(buttons(panel(y.s)).map((b) => b.label)).toEqual(expect.arrayContaining(['報名', '不要']))
    await y.ui(buttons(panel(y.s)).find((b) => b.label === '不要').command)
    expect([items(y.s), panel(y.s)]).toEqual([[], undefined])
  })

  it('drop_course 帶 ask 什麼都不做；record_course 的撤銷只還原這次改的欄位', async () => {
    const x = stage({ take: ['photo'] })
    const id = only(x.s).id
    const r = await x.play('不想上了吧……', { intent: [c('drop_course', { course: id }, { ask: true })] })
    expect([only(x.s).status, r.pending, r.rejected, r.brief.facts]).toEqual(['taking', [], [], []])
    await x.until(day(1, 19, 10))
    const note = only(x.s).note
    const r2 = await x.play('老師在群組說要交作業', { extraction: [rec({ id, name: PHOTO.name, now: '下週交一組街拍', attended: 1 })] })
    expect(only(x.s)).toMatchObject({ now: '下週交一組街拍', attended: 1, note })
    runInstant(x.s, c('edit_course', { id, note: '玩家自己寫的' }))
    const line = r2.changes.find((k) => k.undoable && k.text.includes(PHOTO.name))!
    expect(undoChange(x.s, line.eventId).ok).toBe(true)
    expect(only(x.s)).toMatchObject({ attended: 0, note: '玩家自己寫的' })
    expect(only(x.s).now).toBeUndefined()
    eachBranchReplays(x.s)
  })

  it('玩家直接改：加一門、改次數、刪掉、學籍清空；每個版本都有，重播一致；來源各自限制', async () => {
    const x = stage({ take: ['photo'] })
    await x.play('整理房間')
    await regenerateTurn(x.s)
    const id = only(x.s).id
    for (const cmd of [c('edit_course', { name: '花藝班', place: CLUB, time: '週六 10:00-12:00' }), c('edit_course', { id, held: 5, attended: 4 }), c('edit_school', { text: '廣告系大四' })]) expect(runInstant(x.s, cmd), cmd.type).toEqual({ ok: true })
    for (const v of turnVersions(x.s)) {
      switchVersion(x.s, v.versionId)
      expect([count(x.s, PHOTO.name), named(x.s, '花藝班').status, st(x.s).school.note], v.versionId).toEqual([[4, 5], 'taking', '廣告系大四'])
    }
    await x.wait(10)
    expect(starts(x.s, named(x.s, '花藝班').id)).toEqual([day(5, 10)])
    expect(runInstant(x.s, c('delete_course', { id }))).toEqual({ ok: true })
    expect(runInstant(x.s, c('edit_school', { text: '' }))).toEqual({ ok: true })
    expect([items(x.s).map((k) => k.name), st(x.s).school]).toEqual([['花藝班'], undefined])
    eachBranchReplays(x.s)
    expect(st(saveAndLoad(x.s))).toEqual(st(x.s))

    const src = (t: string) => x.s.kernel.sourcesOf(x.s.kernel.command(t)!).slice().sort()
    for (const t of ['enroll_course', 'drop_course', 'attend_class']) expect(src(t), t).toEqual(['intent', 'ui'])
    for (const t of ['record_course', 'note_school']) expect(src(t), t).toEqual(['extraction'])
    for (const t of ['edit_course', 'delete_course', 'edit_school']) expect(src(t), t).toEqual(['ui'])
    expect(src('offer_courses')).toEqual(['system'])
  })

  it('停掉的堂不能按「上課」、改了期限也不排回去、不算應到；撤銷取消就排回來', async () => {
    const x = stage({ take: ['poise'], place: SCHOOL })
    await x.ui(enroll(NIGHT.name))
    const id = named(x.s, NIGHT.name).id
    const [first] = booked(x.s, id)
    const r = await x.play('班群說這週二停課', { extraction: [c('cancel_calendar_entry', { id: first.id })] })
    const undone = structuredClone(starts(x.s, id))
    expect([undone, named(x.s, NIGHT.name).off]).toEqual([[day(3, 19)], [day(1, 19)]])
    expect(undoChange(x.s, r.changes.find((k) => k.undoable && k.text.includes('取消行程'))!.eventId).ok).toBe(true)
    expect([starts(x.s, id), named(x.s, NIGHT.name).off]).toEqual([[day(1, 19), day(3, 19)], undefined])
    await x.play('又說停課了', { extraction: [c('cancel_calendar_entry', { id: first.id })] })
    runInstant(x.s, c('edit_course', { id, weeks: 3 }))
    await x.until(day(1, 18, 30))
    expect(starts(x.s, id)).toEqual([day(3, 19)])
    await expect(runTurn(x.s, '', { commands: [c('attend_class', { course: id })], intent: false })).resolves.toMatchObject({ rejected: [expect.stringContaining('下一堂是 第 4 天（週四）19:00')] })
    await x.until(day(2, 9))
    expect(count(x.s, NIGHT.name)).toEqual([0, 0])
    eachBranchReplays(x.s)
  })

  it('改課名或地點：還沒開始的行程跟著改', async () => {
    const x = stage()
    await x.ui(enroll(NIGHT.name))
    runInstant(x.s, c('edit_course', { id: only(x.s).id, name: '寫作班', place: CLUB }))
    await x.wait(10)
    expect(booked(x.s).map((e) => [e.title, e.location, e.start])).toEqual([day(1, 19), day(3, 19)].map((t) => ['寫作班', CLUB, t]))
    expect(evs(x.s, 'class_cancelled')).toEqual([])
  })

  it('沒有東西可選時不說清單出來了；AI 開好才說', async () => {
    const data = { catalog: [LOOSE] }
    const offer = JSON.stringify({ courses: [{ name: '城市散步', time: '週五 10:00-12:00', note: '' }] })
    for (const [reply, want] of [['壞掉的', 0], [offer, 1]] as const) {
      const x = stage({ take: [], data, offer: reply })
      await x.wait(8 * WEEK)
      expect(x.s.state.events.filter((e) => e.type === 'courses_offered' && e.summary).length, reply).toBe(want)
    }
  })
})

describe('M8 審查修正', () => {
  const debts = (s: Session) => q(s, 'economy.debts') as any[]
  const card = { name: '花藝班', place: CLUB, time: '週六 10:00-12:00' }

  it('沒報過名的新卡，寫結束也不扣錢、下一輪付也不扣', async () => {
    const x = stage()
    const money = total(x.s)
    await x.play('我看看', { extraction: [rec({ ...card, status: 'ended', paid: 60000 })] })
    await x.play('我看看', { extraction: [rec({ id: only(x.s).id, name: card.name, paid: 3000 })] })
    expect(total(x.s)).toBe(money)
  })

  it('還沒答應的課不記欠款（先到後到都一樣）；報了名的照記', async () => {
    const owe = c('owe', { to: '花藝教室', amount: 3600, what: '花藝班學費' })
    for (const extraction of [[rec({ ...card, status: 'proposed' }), owe], [owe, rec({ ...card, status: 'proposed' })]]) {
      for (const intent of [[enroll(card.name, true)], []]) {
        const x = stage()
        await x.play('嗯……好像可以', { intent, extraction })
        expect(debts(x.s)).toEqual([])
        eachBranchReplays(x.s)
      }
    }
    const y = stage()
    await y.play('我要報花藝班', { extraction: [rec({ ...card, status: 'taking', said: '我要報花藝班' }), owe] })
    expect(debts(y.s).map((d) => d.amount)).toEqual([3600])
  })

  it('同一筆 record_course 送兩次只扣一次', async () => {
    const x = stage()
    const money = total(x.s)
    const one = rec({ ...card, status: 'taking', said: '我要報花藝班', paid: 900 })
    await x.play('我要報花藝班', { extraction: [one, one] })
    expect(money - total(x.s)).toBe(900)
    eachBranchReplays(x.s)
  })

  it('應到是現算的：跳一年也對，沒有另外寫事件', async () => {
    const x = stage({ place: SCHOOL })
    await x.ui(enroll(NIGHT.name))
    runInstant(x.s, c('edit_course', { id: only(x.s).id, weeks: 0 }))
    const from = x.s.state.nextSeq
    await x.wait(52 * WEEK)
    expect(count(x.s)).toEqual([0, 104])
    expect(x.s.state.events.filter((e) => e.seq >= from && e.type.startsWith('course_')).map((e) => e.type)).toEqual([])
    eachBranchReplays(x.s)
  })

  it('結束很久的課不再佔意圖解析與萃取的提示詞；萃取的說明寫了翹課不要取消行事曆', async () => {
    const x = stage()
    await x.play('我要報花藝班', { extraction: [rec({ ...card, status: 'taking', said: '我要報花藝班' })] })
    await x.play('過日子')
    expect(x.last('extraction')).toContain('翹課、不想去也不要用 cancel_calendar_entry 取消')
    await x.play('不上了', { extraction: [rec({ id: only(x.s).id, name: card.name, status: 'ended' })] })
    await x.wait(15 * DAY)
    await x.play('過日子')
    for (const task of ['intent', 'extraction']) expect(x.last(task), task).not.toContain('record_course')
    expect(x.last('intent')).not.toContain('attend_class')
  })
})

describe('M8 真 AI 白箱（M8-WB-01、02、03）', () => {
  const JP = { name: '日語班', place: '樓下語言教室', time: '週二、週四 19:00-21:00', weeks: 6 }

  it('不是學生、在別處：話裡提到報名才送課程說明，卡記得下來', async () => {
    const x = stage()
    await x.play('出去走走')
    for (const task of ['intent', 'extraction']) expect(x.last(task), task).not.toContain('record_course')
    expect(x.last('intent')).not.toContain('enroll_course')
    await x.play('就報名這個日語班', { extraction: [rec({ ...JP, status: 'taking', said: '就報名這個日語班' })] })
    expect(x.last('intent')).toContain('玩家回「好」「做」「就這個」，就是答應那一項，不標 ask')
    expect(x.last('extraction')).toContain('之前付過、這一輪只是提到的（跟室友說、看收據、記帳）省略')
    expect(only(x.s)).toMatchObject({ name: '日語班', status: 'taking' })
  })

  it('正文提到開課也送（簡體也算）', async () => {
    const x = stage({ narration: '櫃台的人說，下週二开课。' })
    await x.play('問問看')
    expect(x.last('extraction')).toContain('record_course')
  })
})

describe('M8 真 AI 補測（M8-WB-05 尾巴、09）', () => {
  const card = { name: '花藝班', time: '週六 10:00-12:00' }

  it('id 和課名寫在一起：報的是清單上那一門', async () => {
    const x = stage()
    await x.play('問問看', { extraction: [rec({ ...card, status: 'proposed' })] })
    await x.play('好', { intent: [enroll(`${only(x.s).id} ${card.name}`)] })
    expect(only(x.s)).toMatchObject({ name: card.name, status: 'taking' })
  })

  it('說「好」由意圖報名、萃取再更新：撤銷更新，這一輪記的欠款一起退', async () => {
    const x = stage()
    await x.play('問問看', { extraction: [rec({ ...card, status: 'proposed' })] })
    await x.play('我要報花藝班', { intent: [enroll(card.name)], extraction: [rec({ name: card.name, paid: 900, now: '下週第一堂' }), c('owe', { to: '花藝教室', amount: 900, what: `${card.name}尾款` })] })
    expect(q(x.s, 'economy.debts')).toHaveLength(1)
    const line = x.s.state.events.filter((e) => e.type === 'course_recorded' && e.turn === x.s.state.turn && e.summary).at(-1)!
    undoChange(x.s, line.id)
    expect([q(x.s, 'economy.debts'), only(x.s).status]).toEqual([[], 'taking'])
    eachBranchReplays(x.s)
  })
})
