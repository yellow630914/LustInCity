// M3-body 的驗收測試（dev/work/M3-body.md；07 章 §1、§2.1–2.6；ADR 0031 §9–11）。
// 測試自己帶資料（world.modules.body、world.start.modules.body），不依賴魔都迷途的世界包。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { undoChange } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { AMBIENT_MINUTES } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn, type CommandInput, type TurnResult } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { bodyModule } from '../src/modules/common/body'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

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

    // 撤銷只限最新一輪（kernel 的 undoBlocker）：精力的先撤銷，壓力的兩項放同一輪、由後往前撤銷
    expect(undoChange(s, c1.eventId).ok).toBe(true)
    expect(body(s).stamina).toBe(70)
    const r2 = await play([cmd('modify_stress', { delta: 55 }), cmd('modify_stress', { delta: -100 })])
    expect(body(s).stress).toBe(0)
    expect(lastEvent(s, 'stress_changed')!.payload.delta).toBe(-85)
    expect(undoChange(s, change(r2, '壓力 -85')!.eventId).ok).toBe(true)
    expect(body(s).stress).toBe(85)
    expect(undoChange(s, change(r2, '壓力 +55')!.eventId).ok).toBe(true)
    expect(body(s).stress).toBe(30)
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

  it('意圖解析送的一次睡超過 30 天先問；八小時不問', async () => {
    const { s, play } = bodySession({ stamina: 30, stress: 0 })
    await play([cmd('sleep', { hours: 900 })], [], '睡一下')
    expect(s.state.time - START).toBeLessThan(60)
    expect(s.state.pending.map((p) => p.title)).toEqual(['一次睡過 37 天'])
    await play([cmd('sleep', { hours: 8 })], [], '先睡八小時')
    expect(s.state.time - START).toBeGreaterThanOrEqual(8 * 60)
    expect(s.state.pending).toEqual([])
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

  it('M-1：blocks 只擋玩家的行動（介面、意圖解析）；後續指令、系統送的不擋', async () => {
    // 一個行動做完會送後續指令 test_study（系統來源）
    const chain: GameModule<{ n: number }> = any({
      id: 'x.chain',
      name: '連動（測試）',
      tier: 'common',
      initState: () => ({ n: 0 }),
      events: { chained: { reduce: (state: any) => void (state.modules['x.chain'].n += 1), summary: () => '連動了' } },
      commands: [{ type: 'test_chain', tier: 1, label: '連動', description: '連動', params: {}, resolve: (ctx: any) => (ctx.emit('chained'), ctx.dispatch('test_study', {})) }],
    })
    const { s, play, ui } = bodySession({ stamina: 60, stress: 10 }, { modules: [studyModule, chain] })
    await play([cmd('add_status_tag', { name: '宿醉' })])
    // 介面與意圖解析直接送：擋
    const r1 = await ui([cmd('test_study')])
    expect(r1.rejected.some((x) => x.includes('宿醉，現在做不了'))).toBe(true)
    const r2 = await play([cmd('test_study')], [], '去讀書')
    expect(r2.rejected.some((x) => x.includes('宿醉，現在做不了'))).toBe(true)
    expect(any(s.state.modules['x.study']).count).toBe(0)
    // 別的行動引起的後續指令（來源 system）：不擋
    const r3 = await play([cmd('test_chain')], [], '連動')
    expect(r3.rejected.filter((x) => x.includes('現在做不了'))).toEqual([])
    expect(any(s.state.modules['x.study']).count).toBe(1)
  })

  it('M-1 探針：萃取加的標籤 blocks 列了 undo、answer、end_scene、sleep、wait：意圖解析的 sleep、wait 照擋，撤銷這個標籤與結束場景不受影響', async () => {
    const { s, play } = bodySession({ stamina: 60, stress: 10 })
    const r = await play([], [cmd('add_status_tag', { name: '怪病', blocks: ['undo', 'answer', 'end_scene', 'sleep', 'wait'] })], '她病了')
    const added = r.changes.find((c) => c.text.includes('怪病'))!
    expect(added).toMatchObject({ source: 'extraction', undoable: true })
    // (c) 加標籤時 blocks 去掉 kernel 內建、永遠要能用的指令；其餘照存
    expect(tag(s, '怪病').blocks).toEqual(['sleep', 'wait'])
    // sleep、wait 是玩家想做的行動：照擋
    const r1 = await play([cmd('wait', { minutes: 10 })], [], '等一下')
    expect(r1.rejected.some((x) => x.includes('怪病，現在做不了'))).toBe(true)
    // 撤銷（介面）與結束場景（意圖解析）、回答確認：不受標籤影響
    expect(undoChange(s, added.eventId).ok).toBe(false) // 不是最新一輪了
    const r2 = await play([], [cmd('add_status_tag', { name: '怪病二號', blocks: ['undo', 'answer', 'end_scene'] })], '又病了')
    const added2 = r2.changes.find((c) => c.text.includes('怪病二號'))!
    expect(tag(s, '怪病二號').blocks).toBeUndefined()
    // 就算舊存檔或別的路徑讓 blocks 帶了常駐指令，kernel 也不讓驗證規則擋它們（ADR 0036）
    tag(s, '怪病二號').blocks = ['undo', 'answer', 'end_scene']
    expect(undoChange(s, added2.eventId)).toMatchObject({ ok: true })
    const r3 = await play([cmd('end_scene')], [], '結束')
    expect(r3.rejected.some((x) => x.includes('怪病，現在做不了'))).toBe(false)
    expect(r3.rejected.some((x) => x.includes('怪病二號'))).toBe(false)
  })

  it('M-1：世界資料範本與擺爛日標籤的 blocks 也去掉常駐指令', async () => {
    const data = { ...DATA, slump: { ...DATA.slump, blocks: ['undo', 'test_study'] }, statusTemplates: [{ id: 'bad', name: '壞範本', blocks: ['answer', 'end_scene', 'test_study'] }] }
    const { s, play } = bodySession({ stamina: 60, stress: 10 }, { data })
    await play([cmd('add_status_tag', { name: '壞範本' })])
    expect(tag(s, '壞範本').blocks).toEqual(['test_study'])
    await play([cmd('modify_stress', { delta: 100 })])
    expect(tag(s, '擺爛').blocks).toEqual(['test_study'])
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

  it('同一輪的同一段經歷只記一次（AI-61：意圖解析記過、萃取又記）', async () => {
    const { s, play } = bodySession()
    const e = cmd('record_experience', { key: '第一次直播', context: '第一次在鏡頭前直播' })
    const r = await play([e], [e, e])
    expect(q(s, 'experience', '第一次直播')).toMatchObject({ count: 1 })
    expect(r.changes.filter((c) => c.text.includes('第一次在鏡頭前直播'))).toHaveLength(1)
    await play([], [e, e])
    expect(q(s, 'experience', '第一次直播')).toMatchObject({ count: 2 })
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

// ---- 補充：驗收測試沒有涵蓋的邊角 ----

describe('補充：資料與結構檢查', () => {
  it('壞資料丟掉用預設，不丟錯；checkData 回報格式問題與開局的範本', () => {
    const bad = { bands: { stamina: [{ min: 'x', label: '' }, 5] }, sleep: { perHour: 'many', wake: '不是時間' }, slump: { resetTo: 500 }, statusTemplates: [{ id: 'a', name: '甲' }, { id: 'a', name: '乙' }, 'junk'] }
    const { s } = bodySession({ statuses: [{ name: '甲', template: 'missing' }, { hours: 3 }] }, { data: bad })
    const problems = any(s.kernel).dataProblems(s.world) as { module: string; message?: string }[]
    expect(problems.length).toBeGreaterThanOrEqual(5)
    expect(problems.every((p) => p.module === 'body')).toBe(true)
    // 仍可以玩：預設的檔位、起床時間
    expect(any(s.kernel.status(moduleCtx(s))).find((x: any) => x.id === 'body').items[0].note).toBe('尚可')
    expect(body(s).statuses).toHaveLength(1)
  })

  it('S-2、白箱：add_status_tag 的效果參數寫常見範圍、blocks 不列基本行動；sleep 的 until 寫明「下一次到這個時刻」', () => {
    const find = (t: string) => bodyModule.commands!.find((c) => c.type === t)!
    const add = find('add_status_tag').params
    expect(add.staminaMax).toMatch(/-10～-30/)
    expect(add.recovery).toMatch(/-5～-20/)
    expect(add.stressDaily).toMatch(/\+2～\+10/)
    expect(add.blocks).toContain('不要列移動、等待、睡覺')
    const until = find('sleep').params.until
    expect(until).toContain('下一次')
    expect(until).toContain('wait')
    expect(until).toContain('不要睡超過一夜')
  })

  it('指令的參數說明不含「；」（描述清單用它分隔）', () => {
    for (const c of bodyModule.commands ?? []) for (const [k, v] of Object.entries(c.params)) expect(v, `${c.type}.${k}`).not.toContain('；')
  })
})

describe('補充：睡覺與狀態', () => {
  it('睡覺的參數看不懂時拒絕；record_sleep 沒有時數時拒絕', async () => {
    const { s, ui, play } = bodySession({ stamina: 50, stress: 0 })
    const t0 = s.state.time
    const r1 = await ui([cmd('sleep', { hours: -2 })])
    expect(r1.rejected.some((x) => x.includes('睡多久看不懂'))).toBe(true)
    const r2 = await ui([cmd('sleep', { until: '不知道' })])
    expect(r2.rejected.length).toBeGreaterThan(0)
    expect(body(s).stamina).toBe(50)
    expect(s.state.time - t0).toBeLessThan(60)
    const r3 = await play([], [cmd('record_sleep', {})], '睡了一覺')
    expect(r3.rejected.some((x) => x.includes('睡了多久不清楚'))).toBe(true)
  })

  it('S-3：睡覺的恢復量本身夾在 0 以上（07 §2.2）：標籤的 recovery 太負只會讓睡覺沒有恢復，精力不會越睡越少', async () => {
    const { s, play, ui } = bodySession({ stamina: 5, stress: 0 })
    await play([cmd('add_status_tag', { name: '感冒' })])
    await ui([cmd('sleep', { hours: 0.5 })])
    // 0.5 小時 × 10 − 10 = −5 → 夾到 0
    expect(lastEvent(s, 'slept')!.payload.delta).toBe(0)
    expect(body(s).stamina).toBe(5)
    const r = await ui([cmd('sleep', { hours: 0.5 })])
    expect(facts(r)).toContain('睡了 30 分鐘，精力 +0')
  })

  it('S-3：很負的 recovery 標籤與貢獻點的負加減都不會讓睡覺變成扣精力（含萃取記錄的 record_sleep）', async () => {
    const bad: GameModule = any({ id: 'x.bad', name: 'bad', tier: 'common', initState: () => ({}), contributes: { staminaRecovery: () => ({ delta: -500, why: '睡在工地' }) } })
    const { s, play, ui } = bodySession({ stamina: 60, stress: 0 }, { modules: [bad] })
    await play([cmd('add_status_tag', { name: '怪病', recovery: -9999 })])
    await ui([cmd('sleep', { hours: 8 })])
    expect(lastEvent(s, 'slept')!.payload.delta).toBe(0)
    expect(body(s).stamina).toBe(60)
    await play([], [cmd('sleep', { hours: 6 })], '她睡了一覺')
    expect(lastEvent(s, 'slept')!.payload.delta).toBe(0)
    expect(body(s).stamina).toBe(60)
  })

  it('精疲力盡後再睡不夠醒也不會重複加標籤', async () => {
    const { s, play } = bodySession({ stamina: 10, stress: 0 })
    await play([cmd('modify_stamina', { delta: -50 })])
    await play([cmd('modify_stamina', { delta: -5 })])
    expect(body(s).statuses.filter((t: any) => t.name === '精疲力盡')).toHaveLength(1)
  })

  it('擺爛日期間壓力又到 100：標籤換成新的、壓力再回到 60', async () => {
    const { s, play } = bodySession({ stamina: 70, stress: 90 })
    await play([cmd('modify_stress', { delta: 50 })])
    expect(body(s).stress).toBe(60)
    await play([cmd('modify_stress', { delta: 50 })])
    expect(body(s).stress).toBe(60)
    expect(body(s).statuses.filter((t: any) => t.name === '擺爛')).toHaveLength(1)
  })

  it('撤銷 remove_status_tag 還回標籤；標籤被取代後撤銷新的，舊的回來', async () => {
    const { s, play } = bodySession({ stamina: 95, stress: 10 })
    await play([cmd('add_status_tag', { name: '宿醉' })])
    const oldId = tag(s, '宿醉').id
    const r = await play([cmd('add_status_tag', { name: '宿醉', hours: 2, staminaMax: -50 })])
    expect(q(s, 'stamina')).toEqual({ value: 50, max: 50 })
    expect(undoChange(s, change(r, '新狀態：宿醉')!.eventId).ok).toBe(true)
    expect(tag(s, '宿醉').id).toBe(oldId)
    expect(q(s, 'stamina')).toEqual({ value: 80, max: 80 })
  })

  it('標籤到期不還精力', async () => {
    const { s, play, ui } = bodySession({ stamina: 95, stress: 10 })
    await play([cmd('add_status_tag', { name: '宿醉' })])
    expect(q(s, 'stamina')).toEqual({ value: 80, max: 80 })
    await ui([cmd('wait', { minutes: 800, activity: '補眠' })])
    expect(q(s, 'stamina')).toEqual({ value: 80, max: 100 })
  })

  it('exhausted 與 slump 是引擎判定，不能撤銷', async () => {
    const { s, play } = bodySession({ stamina: 10, stress: 99 })
    const r = await play([cmd('modify_stamina', { delta: -10 }), cmd('modify_stress', { delta: 5 })])
    for (const type of ['exhausted', 'slump_started']) {
      const e = lastEvent(s, type)!
      expect(r.changes.find((c) => c.eventId === e.id)?.undoable).toBe(false)
    }
  })
})

describe('補充：面板與查詢', () => {
  it('人物頁面板只在主角（pc）有內容；狀態（角色狀態分頁）與經歷（經歷分頁）各一個面板（ADR 0035）', async () => {
    const { s, play } = bodySession({ stamina: 60, stress: 10 })
    for (const id of ['body.person', 'body.experiences']) expect(availablePanels(s, 'person', 'roommate_zhou').some((p) => p.id === id)).toBe(false)
    const pcPanel = (id: string) => availablePanels(s, 'person', 'pc').find((p) => p.id === id)!
    let panel = pcPanel('body.person')
    let exp = pcPanel('body.experiences')
    expect(panel).toMatchObject({ title: '身體', tab: 'condition' })
    expect(exp).toMatchObject({ title: '經歷', tab: 'history' })
    expect(panel.sections.map((x) => x.id)).toEqual(['status'])
    expect(exp.sections.map((x) => x.id)).toEqual(['experiences'])
    expect(panel.sections[0]!.rows[0]).toMatchObject({ text: '沒有特別的狀況', muted: true })
    expect(exp.sections[0]!.rows[0]).toMatchObject({ text: '還沒有', muted: true })
    await play([cmd('add_status_tag', { name: '宿醉' }), cmd('record_experience', { key: 'a', context: '第一件事' })])
    await play([cmd('record_experience', { key: 'a', context: '又一件' })])
    panel = pcPanel('body.person')
    exp = pcPanel('body.experiences')
    expect(panel.sections[0]!.rows[0]).toMatchObject({ label: '宿醉', text: '頭痛、反胃' })
    expect(panel.sections[0]!.rows[0]!.sub).toContain('還有')
    expect(panel.sections[0]!.rows[0]!.sub).toContain('眼睛浮腫')
    expect(exp.sections[0]!.rows[0]!.sub).toContain('（共 2 次）')
    const g = any(s.kernel.status(moduleCtx(s))).find((x: any) => x.id === 'body')
    expect(g.items[2]).toMatchObject({ label: '狀態', kind: 'tags' })
    expect(g.items[2].tags[0]).toMatch(/^宿醉（\d+h）$/)
  })

  it('查詢：statuses 與 experiences 是複本，改了不影響狀態', async () => {
    const { s, play } = bodySession({ stamina: 60, stress: 10 })
    await play([cmd('add_status_tag', { name: '宿醉' })])
    q(s, 'statuses')[0].name = '被改了'
    expect(q(s, 'has', '宿醉')).toBe(true)
    expect(q(s, 'experience', '沒有')).toBeNull()
  })
})

describe('INV-47（body）：精力、壓力在 0–100，精力不超過上限', () => {
  it('隨機的指令序列之後，每一輪的狀態都在值域內；重播一致', async () => {
    // 簡單的可重現亂數（不依賴 Math.random）
    let seed = 47
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
    const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]!
    const { s, play, ui } = bodySession({ stamina: 60, stress: 40 })
    const names = ['宿醉', '感冒', '扭到腳', '喝多了', '宿醉']
    for (let i = 0; i < 40; i++) {
      const delta = Math.round((rnd() - 0.5) * 400)
      const choice = Math.floor(rnd() * 7)
      if (choice === 0) await play([cmd('modify_stamina', { delta })])
      else if (choice === 1) await play([cmd('modify_stress', { delta })])
      else if (choice === 2) await play([cmd('add_status_tag', { name: pick(names), staminaMax: Math.round((rnd() - 0.7) * 300), hours: 1 + Math.floor(rnd() * 30) })])
      else if (choice === 3) await play([cmd('remove_status_tag', { tag: pick(names) })])
      else if (choice === 4) await ui([cmd('sleep', { hours: 0.5 + rnd() * 12 })])
      else if (choice === 5) await ui([cmd('wait', { minutes: 60 + Math.floor(rnd() * 3000), activity: '等' })])
      else await play([], [cmd('record_sleep', { hours: rnd() * 10 })])
      const b = body(s)
      const max = q(s, 'stamina').max as number
      expect(Number.isInteger(b.stamina) && Number.isInteger(b.stress), `第 ${i} 輪`).toBe(true)
      expect(b.stamina).toBeGreaterThanOrEqual(0)
      expect(b.stamina).toBeLessThanOrEqual(max)
      expect(max).toBeLessThanOrEqual(100)
      expect(max).toBeGreaterThanOrEqual(0)
      expect(b.stress).toBeGreaterThanOrEqual(0)
      expect(b.stress).toBeLessThanOrEqual(100)
    }
    eachBranchReplays(s)
  })

  it('沒有指令能直接把精力設超過上限或壓力設出值域（資料給再大的數字也夾住）', async () => {
    const { s, play } = bodySession({ stamina: 9999, stress: -50 })
    expect(body(s)).toMatchObject({ stamina: 100, stress: 0 })
    await play([cmd('modify_stamina', { delta: 1e300 }), cmd('modify_stress', { delta: -1e300 })])
    expect(body(s)).toMatchObject({ stamina: 100, stress: 0 })
    const r = await play([cmd('modify_stamina', { delta: Infinity }), cmd('modify_stress', { delta: 'abc' })])
    expect(r.rejected.length).toBe(2)
  })
})

describe('AI-58：沒說睡在哪', () => {
  it('意圖解析的說明寫明：在不能過夜的地方先回住處，說了睡在哪就在那裡睡', async () => {
    const { play } = bodySession()
    const r = await play()
    const intent = JSON.stringify(r.prompts.intent)
    expect(intent).toContain('玩家沒說睡在哪、主角又在不能過夜的地方（超市、店裡、公司、工作室）時，先 move 回住處再 sleep')
    expect(intent).toContain('在別人家、旅館、車上，或玩家說了睡在哪裡，就在那裡睡')
  })
})
