// M3-body 的驗收測試（dev/work/M3-body.md；07 章 §1、§2.1–2.6；ADR 0031 §9–11）。
// 測試自己帶資料（world.modules.body、world.start.modules.body），不依賴魔都迷途的世界包。
// 工單完成前會失敗（模組還不存在）；型別上用 any 存取，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../../src/kernel/types'
import { undoChange } from '../../src/pipeline/changes'
import { AMBIENT_MINUTES } from '../../src/pipeline/resolve'
import { moduleCtx, type Session } from '../../src/pipeline/session'
import { runTurn, type CommandInput, type TurnResult } from '../../src/pipeline/turn'
import type { World } from '../../src/world/types'
// @ts-ignore 工單完成前還不存在
import { bodyModule } from '../../src/modules/common/body'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from '../helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60
/** 開局：第 1 天 09:00 */
const START = 9 * 60

const DATA = {
  bands: {
    stamina: [
      { min: 0, label: '筋疲力盡' },
      { min: 21, label: '疲憊' },
      { min: 51, label: '尚可' },
    ],
    stress: [
      { min: 0, label: '平靜' },
      { min: 40, label: '緊繃' },
      { min: 70, label: '壓力很大' },
    ],
  },
  sleep: { perHour: 10, wake: '07:00', stressPenaltyAt: 70, stressPenalty: 0.7 },
  slump: { resetTo: 60, tag: '擺爛', blocks: [] },
  exhausted: { tag: '精疲力盡' },
  defaultHours: 24,
  statusTemplates: [
    { id: 'hangover', name: '宿醉', aliases: ['喝多了'], description: '頭痛、反胃', hours: 12, staminaMax: -20, look: '眼睛浮腫', visible: true, blocks: ['test_study'] },
    { id: 'cold', name: '感冒', description: '鼻塞、喉嚨痛', untilTreated: true, stressDaily: 5, recovery: -10 },
  ],
}

/** 一個會被狀態標籤擋住的行動（宿醉的 blocks） */
const studyModule: GameModule<{ count: number }> = any({
  id: 'x.study',
  name: '讀書（測試）',
  tier: 'common',
  initState: () => ({ count: 0 }),
  events: { studied: { reduce: (state: any) => void (state.modules['x.study'].count += 1), summary: () => '讀了書' } },
  commands: [{ type: 'test_study', tier: 1, label: '讀書', description: '讀書', params: {}, resolve: (ctx: any, _c: any, out: any) => (ctx.emit('studied'), out.facts.push('讀了書')) }],
})

function bodySession(start?: Record<string, unknown>, opts: { data?: unknown; modules?: GameModule[] } = {}) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => any({ ...w, modules: { body: opts.data ?? DATA }, start: { ...w.start, modules: start ? { body: start } : {} } })
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她照自己的步調過了這段時間。',
      extraction: () => JSON.stringify({ narrativeLine: '過了一段時間', facts: [], commands: next.extraction.splice(0) }),
    },
    [bodyModule, ...(opts.modules ?? [])],
    { world },
  )
  /** 意圖解析送 intent 的指令、萃取送 extraction 的指令 */
  const play = (intent: unknown[] = [], extraction: unknown[] = [], input = '繼續') => {
    next.intent = [...intent]
    next.extraction = [...extraction]
    return runTurn(s, input)
  }
  /** 介面直接送的指令 */
  const ui = (commands: CommandInput[], input = '按下按鈕') => runTurn(s, input, { commands })
  return { s, fake, play, ui }
}

const cmd = (type: string, params: Record<string, unknown> = {}) => ({ type, params })
const body = (s: Session) => any(s.state.modules.body)
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(`body.${name}`, ...args)
const facts = (r: TurnResult) => [...r.brief.facts, ...r.record.facts]
const lastEvent = (s: Session, type: string) => s.state.events.filter((e) => e.type === type).at(-1)
const change = (r: TurnResult, prefix: string) => r.changes.find((c) => c.text.startsWith(prefix))
const tag = (s: Session, name: string) => body(s).statuses.find((t: any) => t.name === name)
const pc = (s: Session) => s.state.protagonist.name

describe('開局與狀態欄', () => {
  it('讀 start.modules.body；狀態欄兩條數值條與檔位字', () => {
    const { s } = bodySession({ stamina: 45, stress: 72 })
    expect(body(s)).toMatchObject({ stamina: 45, stress: 72, statuses: [], experiences: [] })
    const g = any(s.kernel.status(moduleCtx(s))).find((x: any) => x.id === 'body')
    expect(g).toMatchObject({ title: '身體', icon: 'heart' })
    expect(g.items[0]).toMatchObject({ label: '精力', kind: 'meter', value: 45, max: 100, note: '疲憊' })
    expect(g.items[1]).toMatchObject({ label: '壓力', kind: 'meter', value: 72, max: 100, note: '壓力很大' })
    expect(any(s.kernel).dataProblems(s.world)).toEqual([])
  })

  it('沒有開局資料時用預設（精力 80、壓力 20）；開局的標籤 id 是 st0_n', () => {
    expect(body(bodySession().s)).toMatchObject({ stamina: 80, stress: 20, statuses: [] })
    const { s } = bodySession({ stamina: 60, stress: 10, statuses: [{ name: '感冒', template: 'cold' }] })
    expect(body(s).statuses).toHaveLength(1)
    expect(body(s).statuses[0]).toMatchObject({ id: 'st0_1', name: '感冒', template: 'cold', until: null })
  })

  it('資料的問題由 checkData 回報（範本沒有名稱）', () => {
    const { s } = bodySession(undefined, { data: { ...DATA, statusTemplates: [{ id: 'nameless' }] } })
    const problems = any(s.kernel).dataProblems(s.world)
    expect(problems.length).toBeGreaterThan(0)
    expect(problems.every((p: any) => p.module === 'body')).toBe(true)
  })
})

describe('精力與壓力', () => {
  it('不設一次的上限，只夾值域；事件記實際的變化量；撤銷精確', async () => {
    const { s, play } = bodySession({ stamina: 70, stress: 30 })
    const r1 = await play([cmd('modify_stamina', { delta: 50, reason: '睡了午覺' })])
    expect(body(s).stamina).toBe(100)
    expect(lastEvent(s, 'stamina_changed')!.payload.delta).toBe(30)
    const c1 = change(r1, '精力 +30')!
    expect(c1.undoable).toBe(true)

    const r2 = await play([cmd('modify_stress', { delta: 55 })])
    expect(body(s).stress).toBe(85)
    const r3 = await play([cmd('modify_stress', { delta: -100 })])
    expect(body(s).stress).toBe(0)
    expect(lastEvent(s, 'stress_changed')!.payload.delta).toBe(-85)

    expect(undoChange(s, change(r3, '壓力 -85')!.eventId).ok).toBe(true)
    expect(body(s).stress).toBe(85)
    expect(undoChange(s, change(r2, '壓力 +55')!.eventId).ok).toBe(true)
    expect(body(s).stress).toBe(30)
    expect(undoChange(s, c1.eventId).ok).toBe(true)
    expect(body(s).stamina).toBe(70)
  })

  it('精力到 0 → 精疲力盡（標籤、事實）；睡覺拿掉', async () => {
    const { s, play, ui } = bodySession({ stamina: 30, stress: 30 })
    const r = await play([cmd('modify_stamina', { delta: -200 })])
    expect(body(s).stamina).toBe(0)
    expect(tag(s, '精疲力盡')).toMatchObject({ until: null, visible: true })
    expect(q(s, 'has', '精疲力盡')).toBe(true)
    expect(facts(r)).toContain(`${pc(s)}的精力耗盡了，撐不下去`)
    const t0 = s.state.time
    await ui([cmd('sleep', { hours: 8 })], '睡覺')
    expect(s.state.time).toBe(t0 + 8 * 60)
    expect(body(s).stamina).toBe(80)
    expect(q(s, 'has', '精疲力盡')).toBe(false)
  })

  it('壓力到 100 → 擺爛日（壓力回到 60、標籤到隔天起床、事實）；行事曆的行程不取消', async () => {
    const { s, play } = bodySession({ stamina: 70, stress: 50 })
    await play([cmd('add_calendar_entry', { title: '下午上課', day: 1, time: '14:00' })])
    const entries = () => any(moduleCtx(s)).query('core.calendar.entries') as unknown[]
    expect(entries()).toHaveLength(1)
    const r = await play([cmd('modify_stress', { delta: 60 })])
    expect(body(s).stress).toBe(60)
    expect(tag(s, '擺爛')).toMatchObject({ until: DAY + 7 * 60 })
    expect(facts(r)).toContain(`壓力到了極限，${pc(s)}今天什麼都不想做（擺爛日）`)
    expect(entries()).toHaveLength(1)
  })
})

describe('睡覺', () => {
  it('時數 × 每小時；判定的指令自己推進時間；事實和摘要同一句', async () => {
    const { s, ui } = bodySession({ stamina: 30, stress: 20 })
    const r = await ui([cmd('sleep', { hours: 3 })], '睡一下')
    expect(s.state.time).toBe(START + 180)
    expect(body(s).stamina).toBe(60)
    expect(facts(r)).toContain('睡了 3 小時，精力 +30')
  })

  it('壓力太大睡不好（× 0.7）；不超過上限', async () => {
    const a = bodySession({ stamina: 20, stress: 80 })
    await a.ui([cmd('sleep', { hours: 5 })])
    expect(body(a.s).stamina).toBe(55)
    const b = bodySession({ stamina: 90, stress: 0 })
    await b.ui([cmd('sleep', { hours: 8 })])
    expect(body(b.s).stamina).toBe(100)
    expect(lastEvent(b.s, 'slept')!.payload.delta).toBe(10)
  })

  it('貢獻點 staminaRecovery：倍率相乘、加減相加、形狀不對的略過、參數是時數', async () => {
    const seen: unknown[] = []
    const sofa: GameModule = any({ id: 'x.sofa', name: 'sofa', tier: 'common', initState: () => ({}), contributes: { staminaRecovery: (_c: any, hours: number) => (seen.push(hours), { factor: 0.5, why: '睡在沙發上' }) } })
    const tea: GameModule = any({ id: 'x.tea', name: 'tea', tier: 'common', initState: () => ({}), contributes: { staminaRecovery: () => ({ delta: 5, why: '睡前喝了熱茶' }) } })
    const junk: GameModule = any({ id: 'x.junk', name: 'junk', tier: 'common', initState: () => ({}), contributes: { staminaRecovery: () => ({ factor: '很多' }) } })
    const { s, ui } = bodySession({ stamina: 20, stress: 0 }, { modules: [sofa, tea, junk] })
    await ui([cmd('sleep', { hours: 6 })])
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((h) => h === 6)).toBe(true)
    expect(body(s).stamina).toBe(55)
  })

  it('until：睡到隔天的那個時刻；都沒寫時睡到資料的起床時間', async () => {
    const a = bodySession({ stamina: 10, stress: 0 })
    await a.ui([cmd('sleep', { until: '07:00' })])
    expect(a.s.state.time).toBe(DAY + 7 * 60)
    expect(body(a.s).stamina).toBe(100)
    const b = bodySession({ stamina: 10, stress: 0 })
    await b.ui([cmd('sleep')])
    expect(b.s.state.time).toBe(DAY + 7 * 60)
  })

  it('萃取送來的 sleep 改成 record_sleep：恢復精力、不推進時間、可以撤銷', async () => {
    const { s, play } = bodySession({ stamina: 20, stress: 0 })
    const r = await play([], [cmd('sleep', { hours: 6 })], '回房間睡覺')
    expect(body(s).stamina).toBe(80)
    expect(s.state.time - START).toBeLessThan(60)
    expect(lastEvent(s, 'slept')!.payload).toMatchObject({ recorded: true, delta: 60 })
    const c = r.changes.find((x) => x.text.includes('精力 +60'))!
    expect(c).toMatchObject({ source: 'extraction', undoable: true })
    expect(undoChange(s, c.eventId).ok).toBe(true)
    expect(body(s).stamina).toBe(20)
  })
})

describe('狀態標籤', () => {
  it('範本（別名也認）；上限削掉的精力撤銷時還回去', async () => {
    const { s, play } = bodySession({ stamina: 95, stress: 10 })
    const r = await play([cmd('add_status_tag', { name: '喝多了' })])
    expect(tag(s, '宿醉')).toMatchObject({ template: 'hangover', until: START + 12 * 60, staminaMax: -20, look: '眼睛浮腫', visible: true })
    expect(q(s, 'stamina')).toEqual({ value: 80, max: 80 })
    const c = change(r, '新狀態：宿醉')!
    expect(c.undoable).toBe(true)
    expect(undoChange(s, c.eventId).ok).toBe(true)
    expect(body(s).statuses).toEqual([])
    expect(q(s, 'stamina')).toEqual({ value: 95, max: 100 })
  })

  it('同名的取代舊的；remove_status_tag 用 id 或名稱，可以撤銷', async () => {
    const { s, play } = bodySession({ stamina: 60, stress: 10 })
    await play([cmd('add_status_tag', { name: '宿醉' })])
    await play([cmd('add_status_tag', { name: '宿醉', hours: 2 })])
    expect(body(s).statuses.filter((t: any) => t.name === '宿醉')).toHaveLength(1)
    // 第二輪判定時已經過了第一輪的環境時間
    expect(tag(s, '宿醉').until).toBe(START + AMBIENT_MINUTES + 120)
    const id = tag(s, '宿醉').id as string
    expect(id).toMatch(/^st\d+$/)
    const r = await play([cmd('remove_status_tag', { tag: id })])
    expect(q(s, 'has', '宿醉')).toBe(false)
    expect(facts(r).join('\n') + r.changes.map((c) => c.text).join('\n')).toContain('宿醉好了')
    expect(undoChange(s, change(r, '宿醉好了')!.eventId).ok).toBe(true)
    expect(q(s, 'has', '宿醉')).toBe(true)
    const r2 = await play([cmd('remove_status_tag', { tag: '不存在的狀態' })])
    expect(r2.rejected.some((x) => x.includes('沒有這個狀態'))).toBe(true)
  })

  it('要治療的不會過期；stressDaily 每過一天加一次', async () => {
    const { s, play, ui } = bodySession({ stamina: 60, stress: 10 })
    await play([cmd('add_status_tag', { name: '感冒' })])
    expect(tag(s, '感冒').until).toBeNull()
    await ui([cmd('wait', { minutes: 2 * DAY, activity: '在家躺著' })])
    expect(q(s, 'has', '感冒')).toBe(true)
    expect(body(s).stress).toBe(20)
  })

  it('到期自己好（事實「宿醉好了」）', async () => {
    const { s, play, ui } = bodySession({ stamina: 60, stress: 10 })
    await play([cmd('add_status_tag', { name: '宿醉' })])
    const r = await ui([cmd('wait', { minutes: 800, activity: '補眠' })])
    expect(q(s, 'has', '宿醉')).toBe(false)
    expect(facts(r)).toContain('宿醉好了')
  })

  it('沒有範本、沒有期限：用 defaultHours；數字欄位不是數字的丟掉', async () => {
    const { s, play } = bodySession({ stamina: 60, stress: 10 })
    await play([cmd('add_status_tag', { name: '嗓子啞了', staminaMax: '很多', description: '說話沙啞', look: '聲音沙啞', visible: true })])
    const t = tag(s, '嗓子啞了')
    expect(t.until).toBe(START + 24 * 60)
    expect(t.staminaMax).toBeUndefined()
  })

  it('blocks 擋意圖解析（合理性），不擋萃取', async () => {
    const { s, play } = bodySession({ stamina: 60, stress: 10 }, { modules: [studyModule] })
    await play([cmd('add_status_tag', { name: '宿醉' })])
    const r = await play([cmd('test_study')], [], '去讀書')
    expect(r.rejected.some((x) => x.includes('宿醉，現在做不了'))).toBe(true)
    expect(any(s.state.modules['x.study']).count).toBe(0)
    await play([], [cmd('test_study')], '還是翻了幾頁書')
    expect(any(s.state.modules['x.study']).count).toBe(1)
  })

  it('外觀的貢獻：看得出來而且有 look 的標籤', async () => {
    const { s, play } = bodySession({ stamina: 60, stress: 10 })
    expect(any(moduleCtx(s)).gather('appearance')).toEqual([])
    await play([cmd('add_status_tag', { name: '宿醉' }), cmd('add_status_tag', { name: '感冒' })])
    expect(any(moduleCtx(s)).gather('appearance')).toEqual([{ module: 'body', value: { text: '宿醉：眼睛浮腫' } }])
  })
})

describe('經歷', () => {
  it('第一次：重要度 4、記憶項目；第二次累計次數', async () => {
    const { s, play } = bodySession()
    const r1 = await play([cmd('record_experience', { key: '第一次直播', context: '第一次在鏡頭前直播' })])
    expect(body(s).experiences).toEqual([expect.objectContaining({ key: '第一次直播', context: '第一次在鏡頭前直播', count: 1 })])
    expect(s.kernel.eventImportance('experience_first')).toBe(4)
    expect(r1.changes.some((c) => c.text === '經歷：第一次在鏡頭前直播')).toBe(true)
    const hook = s.kernel.memoryHooks().find((h) => h.moduleId === 'body')!
    const items = hook.hook.collect!(moduleCtx(s), any({}))
    expect(items).toEqual([expect.objectContaining({ id: 'body:exp:第一次直播', kind: 'experience', importance: 4 })])

    const r2 = await play([cmd('record_experience', { key: '第一次直播', context: '又開了一次直播' })])
    expect(q(s, 'experience', '第一次直播')).toMatchObject({ count: 2, context: '第一次在鏡頭前直播' })
    expect(r2.changes.some((c) => c.text === '又一次：第一次在鏡頭前直播（第 2 次）')).toBe(true)
  })
})

describe('給 AI 的內容', () => {
  it('正文看得到精力與壓力；意圖解析與萃取看得到標籤 id', async () => {
    const { s, play } = bodySession({ stamina: 70, stress: 45 })
    const r1 = await play()
    expect(JSON.stringify(r1.prompts.narration)).toContain('精力 70/100（尚可）｜壓力 45（緊繃）')
    await play([cmd('add_status_tag', { name: '感冒' })])
    const id = tag(s, '感冒').id as string
    const r2 = await play()
    expect(JSON.stringify(r2.prompts.narration)).toContain('感冒（要治療）')
    expect(JSON.stringify(r2.prompts.extraction)).toContain(`[${id}] 感冒`)
    expect(JSON.stringify(r2.prompts.intent)).toContain(`[${id}] 感冒`)
  })
})

describe('重播與存檔', () => {
  it('重播一致、存讀檔一致', async () => {
    const { s, play, ui } = bodySession({ stamina: 50, stress: 60 })
    await play([cmd('add_status_tag', { name: '宿醉' }), cmd('modify_stress', { delta: 50 })])
    await ui([cmd('sleep', { hours: 7 })])
    await play([cmd('record_experience', { key: '第一次加班', context: '第一次加班到半夜' })], [cmd('modify_stamina', { delta: -40 })])
    eachBranchReplays(s)
    const loaded = saveAndLoad(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
    expect(any(loaded.kernel.status(moduleCtx(loaded)))).toEqual(any(s.kernel.status(moduleCtx(s))))
  })
})
