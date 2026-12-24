// M3-core 的補充測試（ADR 0030）：驗收測試（tests/M3-core.test.ts）沒有涵蓋的邊界——建立 kernel 時的檢查、
// 貢獻點與面板只讀（INV-43）、場景模式中的面板按鈕（INV-44）、萃取以外引起的後續指令照樣檢查合理性、
// 排程的指令先於意圖解析判定、重新判定帶回標籤、模組資料的合併與清理的邊界。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import { KernelError, RollError } from '../src/kernel/kernel'
import type { GameModule, PanelButtonView, PanelView } from '../src/kernel/types'
import { CORE_MODULES } from '../src/modules/core'
import { availablePanels, runStaged } from '../src/pipeline/panels'
import { moduleCtx } from '../src/pipeline/session'
import { rejudgeTurn, runTurn } from '../src/pipeline/turn'
import { Kernel } from '../src/kernel/kernel'
import { PANEL_FIXTURE_ID, panelFixture, sceneFixture, type PanelFixtureState } from '../src/testing/fixtures'
import { mergeModuleData, sanitizeWorldPack } from '../src/world/pack'
import { dataPath, readJson, testSession } from './helpers'

const NONE = '{"commands":[]}'
const REPLIES = { intent: NONE, narration: '（正文）', extraction: '{}' }
const mod = (m: Partial<GameModule> & { id: string }): GameModule => ({ name: m.id, tier: 'common', initState: () => ({}), ...m })
const buttonsOf = (p: PanelView | undefined): PanelButtonView[] => (p?.sections ?? []).flatMap((x) => x.rows.flatMap((r) => r.buttons ?? []))
const coins = (s: { state: { modules: Record<string, unknown> } }) => (s.state.modules[PANEL_FIXTURE_ID] as PanelFixtureState).coins

describe('建立 kernel 時的檢查', () => {
  const panel = (id: string, scope?: 'game' | 'person') => ({ id, title: id, ...(scope ? { scope } : {}), render: () => [{ id: 's', rows: [{ id: 'r', text: 'x' }] }] })

  it('面板 id 重複 → KernelError', () => {
    expect(() => new Kernel([...CORE_MODULES, mod({ id: 'x.a', panels: [panel('p')] }), mod({ id: 'x.b', panels: [panel('p')] })])).toThrow(KernelError)
  })

  it('狀態欄的群組打開的面板不存在、或不是遊戲的面板 → KernelError', () => {
    const group = (p: string) => ({ id: 'g', title: 'g', panel: p, render: () => [{ text: '1' }] })
    expect(() => new Kernel([...CORE_MODULES, mod({ id: 'x.a', status: [group('nope')] })])).toThrow(/沒有載入/)
    expect(() => new Kernel([...CORE_MODULES, mod({ id: 'x.a', panels: [panel('who', 'person')], status: [group('who')] })])).toThrow(/不是遊戲的面板/)
    expect(() => new Kernel([...CORE_MODULES, mod({ id: 'x.a', panels: [panel('main')], status: [group('main')] })])).not.toThrow()
  })

  it('貢獻點不是函式 → KernelError', () => {
    expect(() => new Kernel([...CORE_MODULES, mod({ id: 'x.a', contributes: { demo: 3 as never } })])).toThrow(KernelError)
  })
})

describe('INV-43：貢獻點與面板只讀', () => {
  it('面板的 render 裡送後續指令、擲骰都被擋下；算面板不改狀態', () => {
    const dispatching = mod({ id: 'x.d', panels: [{ id: 'x.d.p', title: 'd', render: (ctx) => (ctx.dispatch('wait', { minutes: 1 }), null) }] })
    const rolling = mod({ id: 'x.r', panels: [{ id: 'x.r.p', title: 'r', render: (ctx) => [{ id: 's', rows: [{ id: 'r', value: ctx.rng.int(1, 6) }] }] }] })
    const a = testSession(REPLIES, [dispatching]).session
    expect(() => availablePanels(a)).toThrow(KernelError)
    const b = testSession(REPLIES, [rolling]).session
    expect(() => availablePanels(b)).toThrow(RollError)
    const c = testSession(REPLIES, [panelFixture, sceneFixture]).session
    const before = JSON.stringify(c.state)
    availablePanels(c)
    availablePanels(c, 'person', 'pc')
    c.kernel.status(moduleCtx(c))
    expect(JSON.stringify(c.state)).toBe(before)
  })

  it('判定中收集完，回到判定（照樣可以擲骰）；收集裡可以再收集', async () => {
    const inner = mod({ id: 'x.inner', contributes: { inner: () => 2 } })
    const outer = mod({ id: 'x.outer', contributes: { outer: (ctx) => ctx.gather<number>('inner').reduce((n, c) => n + c.value, 0) * 10 } })
    const probe = mod({
      id: 'x.probe',
      commands: [
        {
          type: 'probe',
          tier: 1,
          label: '試',
          description: '試',
          params: {},
          resolve(ctx, _cmd, out) {
            const v = ctx.gather<number>('outer')[0]?.value
            const roll = ctx.rng.int(1, 6)
            out.facts.push(`收集到 ${v}，擲出 ${roll >= 1 && roll <= 6 ? '有效' : '無效'}`)
          },
        },
      ],
    })
    const { session: s } = testSession(REPLIES, [inner, outer, probe])
    const r = await runTurn(s, '', { commands: [{ type: 'probe' }] })
    expect(r.brief.facts).toContain('收集到 20，擲出 有效')
  })

  it('人物檔案略過不是字串、空白的貢獻；依模組順序一行一個', async () => {
    const a = mod({ id: 'x.a', contributes: { personProfile: () => '  第一行  ' } })
    const b = mod({ id: 'x.b', contributes: { personProfile: () => ({ text: '形狀不對' }) } })
    const c = mod({ id: 'x.c', contributes: { personProfile: () => '   ' } })
    const d = mod({ id: 'x.d', contributes: { personProfile: (_ctx, id: string) => `第二行：${id}` } })
    const { session: s } = testSession(REPLIES, [a, b, c, d])
    const profile = String(s.kernel.ctx(s).query('core.people.profile', 'roommate_zhou'))
    const lines = profile.split('\n')
    expect(lines.slice(1, 3)).toEqual(['第一行', '第二行：roommate_zhou'])
    expect(profile).not.toContain('形狀不對')
  })
})

describe('INV-44：面板按鈕灰掉的理由和真的送出時被拒絕的相同', () => {
  it('場景模式不開放的指令：按鈕照樣列出、灰掉；送出時被拒絕的就是那一行', async () => {
    const { session: s } = testSession({ ...REPLIES, intent: inSequence(JSON.stringify({ commands: [{ type: 'start_date', params: { with: 'roommate_zhou' } }] }), NONE) }, [panelFixture, sceneFixture])
    await runTurn(s, '約以寧出去')
    expect(s.state.scene?.mode).toBe('test_date')
    const one = buttonsOf(availablePanels(s).find((p) => p.id === 'test.panel.main')).find((b) => b.label === '花掉 1 枚')!
    expect(one.disabled).toBe('約會中不能這樣做')
    // 有 ask 的按鈕：參數還沒有、不試算驗證，但場景模式的限制照樣灰掉
    const note = buttonsOf(availablePanels(s).find((p) => p.id === 'test.panel.main')).find((b) => b.label === '記一筆')!
    expect(note.disabled).toBe('約會中不能這樣做')
    const r = await runStaged(s, '', [{ label: one.label, command: one.command }])
    expect(r.rejected).toContain(s.kernel.rejectionText(one.command.type, one.disabled!))
    expect(coins(s)).toBe(5)
  })

  it('面板的參數是複本：改回傳的值不影響下一次', () => {
    const { session: s } = testSession(REPLIES, [panelFixture])
    const one = buttonsOf(availablePanels(s)[0]).find((b) => b.label === '花掉 1 枚')!
    one.command.params.amount = 3
    expect(buttonsOf(availablePanels(s)[0]).find((b) => b.label === '花掉 1 枚')!.command.params).toEqual({ amount: 1 })
  })

  it('要填好幾格的按鈕（fields）：表原樣交給介面、不試算；不能又寫 ask，指令要立刻生效', () => {
    const table = [{ kind: 'text' as const, key: 'who', label: '誰' }, { kind: 'number' as const, key: 'amount', label: '多少', min: 1, max: 9999, unit: '元' }]
    const make = (def: object, button: object) =>
      testSession(REPLIES, [
        mod({
          id: 'x.t',
          commands: [{ type: 'x_put', tier: 1, description: 'x', params: { who: '誰', amount: '多少' }, sources: ['ui'], validate: () => ({ ok: false, severity: 'reject', reason: '沒寫' }), resolve: () => {}, ...def }],
          panels: [{ id: 'x.t.main', title: 'x', render: () => [{ id: 's', rows: [{ id: 'add', buttons: [{ label: '加一筆', command: 'x_put', fields: table, ...button }] }] }] }],
        }),
      ]).session
    const b = buttonsOf(availablePanels(make({ instant: true }, {})).find((p) => p.id === 'x.t.main'))[0]!
    expect(b).toMatchObject({ label: '加一筆', fields: table, instant: true })
    expect(b.disabled).toBeUndefined()
    expect(() => availablePanels(make({ instant: true }, { ask: { param: 'who', label: '誰' } }))).toThrow('不能又寫 ask')
    expect(() => availablePanels(make({}, {}))).toThrow('立刻生效')
  })

  it('篩 when、空的不列、依 order 再依登記順序；標題可以依 subject；人物頁不放工具列', () => {
    const rows = [{ id: 's', rows: [{ id: 'r', text: 'x' }] }]
    const m = mod({
      id: 'x.p',
      panels: [
        { id: 'x.p.late', title: '後', order: 200, render: () => rows },
        { id: 'x.p.hidden', title: '藏', when: () => false, render: () => rows },
        { id: 'x.p.empty', title: '空', render: () => [] },
        { id: 'x.p.b', title: 'B', render: () => rows },
        { id: 'x.p.a', title: 'A', order: 10, render: () => rows },
        { id: 'x.p.c', title: 'C', render: () => rows },
        { id: 'x.p.who', title: (_ctx, subject) => `人物頁：${subject}`, scope: 'person', toolbar: true, render: () => rows },
      ],
    })
    const { session: s } = testSession(REPLIES, [m])
    // 只看這個模組的（核心模組也可能有面板）
    expect(availablePanels(s).filter((p) => p.module === 'x.p').map((p) => p.id)).toEqual(['x.p.a', 'x.p.b', 'x.p.c', 'x.p.late'])
    const who = availablePanels(s, 'person', 'roommate_zhou')
    expect(who).toEqual([expect.objectContaining({ id: 'x.p.who', title: '人物頁：roommate_zhou', toolbar: false, scope: 'person', module: 'x.p' })])
  })
})

describe('萃取以外引起的後續指令照樣檢查合理性（ADR 0030）', () => {
  const gate = (extra: Partial<GameModule> = {}): GameModule =>
    mod({
      id: 'x.gate',
      initState: () => ({ opened: 0 }),
      events: {
        gate_opened: { reduce: (state) => void ((state.modules['x.gate'] as { opened: number }).opened += 1), summary: () => '門開了' },
        door_seen: { reduce: () => {}, summary: () => '看到門' },
      },
      commands: [
        { type: 'gate_open', tier: 2, label: '開門', description: '開門', params: {}, sources: ['system'], plausibility: () => ({ ok: false, severity: 'reject', reason: '門鎖著' }), resolve: (ctx) => void ctx.emit('gate_opened') },
        { type: 'gate_strict', tier: 2, label: '撬門', description: '撬門', params: {}, sources: ['system'], validate: () => ({ ok: false, severity: 'reject', reason: '門是實心的' }), resolve: (ctx) => void ctx.emit('gate_opened') },
        { type: 'see_door', tier: 2, label: '看門', description: '看門', params: {}, resolve: (ctx) => void ctx.emit('door_seen') },
      ],
      ...extra,
    })
  const opened = (s: { state: { modules: Record<string, unknown> } }) => (s.state.modules['x.gate'] as { opened: number }).opened

  it('萃取的事件引起的訂閱送的後續指令也略過合理性；結構檢查（validate）照舊', async () => {
    const m = gate({ subscribe: [{ id: 'on_door', events: ['door_seen'], run: (ctx) => (ctx.dispatch('gate_open'), ctx.dispatch('gate_strict')) }] })
    const { session: s } = testSession({ ...REPLIES, extraction: JSON.stringify({ commands: [{ type: 'see_door', params: {} }] }) }, [m])
    const r = await runTurn(s, '她看了看門')
    expect(opened(s)).toBe(1)
    expect(r.changes.some((c) => c.kind === 'rejected' && c.text.includes('門是實心的'))).toBe(true)
  })

  it('tick 引起的後續指令照樣被合理性擋下', async () => {
    const m = gate({ ticks: [{ id: 'hourly', interval: 'hour', run: (ctx) => ctx.dispatch('gate_open') }] })
    const { session: s } = testSession({ ...REPLIES, intent: JSON.stringify({ commands: [{ type: 'wait', params: { minutes: 120 } }] }) }, [m])
    const r = await runTurn(s, '等兩個小時')
    expect(opened(s)).toBe(0)
    expect(r.changes.some((c) => c.kind === 'rejected' && c.text.includes('門鎖著'))).toBe(true)
  })

  it('萃取推進時間之後的 tick 引起的後續指令也照樣檢查（起點是系統，不是萃取）', async () => {
    const m = gate({ ticks: [{ id: 'hourly', interval: 'hour', run: (ctx) => ctx.dispatch('gate_open') }] })
    const { session: s } = testSession({ ...REPLIES, extraction: JSON.stringify({ scene: { minutes: 180 } }) }, [m])
    const t0 = s.state.time
    const r = await runTurn(s, '她睡了一會兒')
    expect(s.state.time - t0).toBeGreaterThanOrEqual(180)
    expect(opened(s)).toBe(0)
    expect(r.changes.some((c) => c.kind === 'rejected' && c.text.includes('門鎖著'))).toBe(true)
  })
})

describe('排進下一輪的介面指令', () => {
  it('排程的指令先判定，意圖解析的指令後判定', async () => {
    const { session: s } = testSession({ ...REPLIES, intent: JSON.stringify({ commands: [{ type: 'test_spend', params: { amount: 5 } }] }) }, [panelFixture])
    const r = await runStaged(s, '再花五枚', [{ label: '花掉 1 枚', command: { type: 'test_spend', params: { amount: 1 } } }])
    expect(coins(s)).toBe(4)
    expect(r.rejected).toContain('花硬幣：硬幣不夠（只有 4 枚）')
  })

  it('turn_started 記下標籤（沒有 label 的用指令的名稱）；回答確認卡不列進意圖解析的「已經用介面做的事」；重新判定帶回標籤', async () => {
    const { session: s, fake } = testSession(REPLIES, [panelFixture])
    await runTurn(s, '出門', { commands: [{ type: 'test_note', params: { text: '帶傘' }, label: '記一筆：帶傘' }, { type: 'test_spend', params: { amount: 1 } }] })
    const started = s.state.events.filter((e) => e.type === 'turn_started').at(-1)!
    expect(started.payload.labels).toEqual(['記一筆：帶傘', '花硬幣'])
    const intent1 = fake.calls.filter((c) => c.task === 'intent').at(-1)!
    expect(intent1.user).toContain('- 記一筆：帶傘\n- 花硬幣\n這些已經排好、會先執行；不要再為這些事產生指令。')
    expect(intent1.user).toContain('是這些事執行之前的樣子')
    await rejudgeTurn(s)
    const intent2 = fake.calls.filter((c) => c.task === 'intent').at(-1)!
    expect(intent2.user).toContain('- 記一筆：帶傘\n- 花硬幣')
    expect(s.state.events.filter((e) => e.type === 'turn_started').at(-1)!.payload.labels).toEqual(['記一筆：帶傘', '花硬幣'])
    expect((s.state.modules[PANEL_FIXTURE_ID] as PanelFixtureState).notes).toEqual(['帶傘'])
  })

  it('沒有任何標籤時 turn_started 不寫 labels；只有回答確認卡時意圖解析沒有「已經用介面做的事」', async () => {
    const { session: s, fake } = testSession(REPLIES, [panelFixture])
    await runTurn(s, '出門', { commands: [{ type: 'test_spend', params: { amount: 1 } }] })
    expect(s.state.events.filter((e) => e.type === 'turn_started').at(-1)!.payload).not.toHaveProperty('labels')
    await runTurn(s, '好', { commands: [{ type: 'answer', params: { requestId: 'nope', answer: 'confirm' } }] })
    expect(fake.calls.filter((c) => c.task === 'intent').at(-1)!.user).not.toContain('玩家這一輪已經用介面做的事')
  })
})

describe('模組資料的清理與合併（邊界）', () => {
  it('modules 不是物件時記一個問題；值是 null、字串、陣列的模組逐一記問題', () => {
    const b = readJson(dataPath('base.json'))
    const r1 = sanitizeWorldPack({ ...b, modules: [1, 2] })
    expect(r1.pack.modules).toBeUndefined()
    expect(r1.problems.some((x) => x.where === 'modules')).toBe(true)
    const r2 = sanitizeWorldPack({ ...b, modules: { a: null, b: 'x', c: [], d: {} } })
    expect(r2.pack.modules).toEqual({ d: {} })
    expect(r2.problems.filter((x) => x.where.startsWith('modules.')).map((x) => x.where)).toEqual(['modules.a', 'modules.b', 'modules.c'])
  })

  it('空陣列也依 id 合併（後面的包寫 [] 等於沒有要加的）；巢狀物件只淺合併；前面沒有的模組直接用後面的', () => {
    const a = { inv: { items: [{ id: 'a' }], deep: { x: { p: 1 }, y: 1 }, list: [] as unknown[] } }
    const b = { inv: { items: [], deep: { x: { q: 2 } }, list: [{ id: 'z' }] }, body: { k: 1 } }
    expect(mergeModuleData(a, b)).toEqual({ inv: { items: [{ id: 'a' }], deep: { x: { q: 2 }, y: 1 }, list: [{ id: 'z' }] }, body: { k: 1 } })
    // 結果不和輸入共用物件
    const out = mergeModuleData(a, b)
    ;(out.body as { k: number }).k = 9
    expect(b.body.k).toBe(1)
  })

  it('一邊的陣列有沒有 id 的元素 → 整個取代', () => {
    expect(mergeModuleData({ m: { l: [{ id: 'a' }, { name: 'x' }] } }, { m: { l: [{ id: 'b' }] } })).toEqual({ m: { l: [{ id: 'b' }] } })
  })

  it('dataProblems 依模組順序；略過空白的問題', () => {
    const a = mod({ id: 'x.a', checkData: () => ['甲', ' '] })
    const b = mod({ id: 'x.b', checkData: () => ['乙'] })
    const { session: s } = testSession(REPLIES, [a, b])
    expect(s.kernel.dataProblems(s.world)).toEqual([
      { module: 'x.a', problem: '甲' },
      { module: 'x.b', problem: '乙' },
    ])
  })
})
