// M3-core 的驗收測試（dev/work/M3-core.md、ADR 0030）：世界包的模組資料、貢獻點（ctx.gather）、面板（panels）、
// 狀態欄的 panel / collapsed / note、介面指令的標籤進意圖解析、core.people 的人物檔案收集 personProfile。
// 工單完成前會失敗（新的欄位與函式還不存在）；型別上用 any 存取新東西，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
import { KernelError } from '../../src/kernel/kernel'
import type { GameModule } from '../../src/kernel/types'
import { moduleCtx } from '../../src/pipeline/session'
import { runTurn } from '../../src/pipeline/turn'
import * as fixtures from '../../src/testing/fixtures'
import * as pack from '../../src/world/pack'
import { exportWorldPack, mergePacks, sanitizeWorldPack } from '../../src/world/pack'
import type { World } from '../../src/world/types'
// @ts-ignore 工單完成前還不存在
import { availablePanels, runStaged } from '../../src/pipeline/panels'
import { dataPath, readJson, testSession } from '../helpers'

const any = (x: unknown) => x as any
const NONE = '{"commands":[]}'
const REPLIES = { intent: NONE, narration: '（正文）', extraction: '{}' }
const panelFixture = (): GameModule => any(fixtures).panelFixture
const withWorld = (patch: (w: any) => any) => (w: World): World => any(patch(any(w)))

describe('世界包的模組資料', () => {
  const base = () => readJson(dataPath('base.json'))

  it('清理：modules 與 start.modules 保留 JSON 物件；不是物件的丟掉並記問題；匯出再讀回來相同', () => {
    const b = base()
    const raw = { ...b, modules: { body: { sleep: { perHour: 12 } }, bad: 3, list: [1, 2] }, start: { ...b.start, modules: { body: { stamina: 50 }, nope: 'x' } } }
    const { pack: p, problems } = sanitizeWorldPack(raw)
    expect(any(p).modules).toEqual({ body: { sleep: { perHour: 12 } } })
    expect(any(p).start.modules).toEqual({ body: { stamina: 50 } })
    expect(problems.some((x) => x.where === 'modules.bad')).toBe(true)
    expect(problems.some((x) => x.where === 'modules.list')).toBe(true)
    expect(problems.some((x) => x.where === 'start.modules.nope')).toBe(true)
    const again = sanitizeWorldPack(JSON.parse(exportWorldPack(p))).pack
    expect(any(again).modules).toEqual(any(p).modules)
    expect(any(again).start.modules).toEqual(any(p).start.modules)
  })

  it('清理：資料是深拷貝（改原始 JSON 不影響清過的包）', () => {
    const b = base()
    const raw = { ...b, modules: { inv: { items: [{ id: 'a', name: 'A' }] } } }
    const { pack: p } = sanitizeWorldPack(raw)
    raw.modules.inv.items[0]!.name = '改掉'
    expect(any(p).modules.inv.items[0].name).toBe('A')
  })

  it('沒有模組資料的包合併後 world.modules 是 {}', () => {
    const b = base()
    delete b.modules
    const w = mergePacks([sanitizeWorldPack(b).pack])
    expect(any(w).modules).toEqual({})
  })

  it('mergeModuleData：有 id 的陣列依 id 合併、物件淺合併、其他取代；不改輸入', () => {
    const merge = any(pack).mergeModuleData as (a: unknown, b: unknown) => unknown
    const a = { inv: { items: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], markHours: { wet: 3, dirty: 0 }, note: 'x', tags: ['p'] } }
    const b = { inv: { items: [{ id: 'b', name: 'B2' }, { id: 'c', name: 'C' }], markHours: { wet: 5 }, note: 'y', tags: ['q'] }, other: { k: 1 } }
    const snapA = JSON.stringify(a)
    const snapB = JSON.stringify(b)
    expect(merge(a, b)).toEqual({
      inv: { items: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B2' }, { id: 'c', name: 'C' }], markHours: { wet: 5, dirty: 0 }, note: 'y', tags: ['q'] },
      other: { k: 1 },
    })
    expect(JSON.stringify(a)).toBe(snapA)
    expect(JSON.stringify(b)).toBe(snapB)
  })

  it('mergePacks：所有包的 modules 依序合併；start.modules 取 base 的', () => {
    const b = base()
    const basePack = sanitizeWorldPack({ ...b, modules: { inv: { items: [{ id: 'a', name: 'A' }] } }, start: { ...b.start, modules: { inv: { gold: 1 } } } }).pack
    const addon = sanitizeWorldPack({ format: 'lic-world', version: 1, kind: 'addon', meta: { id: 'addon' }, setting: '', lore: [], locations: [], characters: [], modules: { inv: { items: [{ id: 'z', name: 'Z' }] } } }).pack
    const w = any(mergePacks([basePack, addon]))
    expect(w.modules.inv.items.map((x: any) => x.id)).toEqual(['a', 'z'])
    expect(w.start.modules).toEqual({ inv: { gold: 1 } })
  })

  it('開局：initState 從 world.start.modules 讀到值；checkData → kernel.dataProblems', () => {
    const mod: GameModule<{ v: number }> = any({
      id: 'x.start',
      name: '開局測試',
      tier: 'common',
      initState: (world: any) => ({ v: Number(world.start?.modules?.['x.start']?.v ?? 0) }),
      checkData: (world: any) => (world.modules?.['x.start'] ? [] : ['沒有 x.start 的資料']),
    })
    const plain = testSession(REPLIES, [mod], { world: withWorld((w) => ({ ...w, modules: {}, start: { ...w.start, modules: { 'x.start': { v: 7 } } } })) }).session
    expect(any(plain.state.modules['x.start']).v).toBe(7)
    expect(any(plain.kernel).dataProblems(plain.world)).toEqual([{ module: 'x.start', problem: '沒有 x.start 的資料' }])
    const ok = testSession(REPLIES, [mod], { world: withWorld((w) => ({ ...w, modules: { 'x.start': {} } })) }).session
    expect(any(ok.kernel).dataProblems(ok.world)).toEqual([])
  })
})

describe('貢獻點（ctx.gather）', () => {
  const contributor = (id: string, fn: (ctx: any, ...args: any[]) => unknown): GameModule => any({ id, name: id, tier: 'common', initState: () => ({}), contributes: { demo: fn } })

  it('依模組順序；略過 null / undefined；傳參數', () => {
    const { session: s } = testSession(REPLIES, [contributor('x.a', (_c, n) => n * 2), contributor('x.b', () => null), contributor('x.c', (_c, n) => `c${n}`), contributor('x.d', () => undefined)])
    expect(any(moduleCtx(s)).gather('demo', 3)).toEqual([
      { module: 'x.a', value: 6 },
      { module: 'x.c', value: 'c3' },
    ])
    expect(any(moduleCtx(s)).gather('沒有人貢獻')).toEqual([])
  })

  it('唯讀：判定中收集時，貢獻裡送後續指令會被擋下（KernelError）', async () => {
    const bad: GameModule = any({ id: 'x.bad', name: 'bad', tier: 'common', initState: () => ({}), contributes: { risky: (ctx: any) => (ctx.dispatch('wait', { minutes: 1 }), 1) } })
    const probe: GameModule = any({
      id: 'x.probe',
      name: 'probe',
      tier: 'common',
      initState: () => ({}),
      commands: [
        {
          type: 'probe_gather',
          tier: 1,
          label: '試收集',
          description: '試收集',
          params: {},
          resolve(ctx: any, _cmd: any, out: any) {
            try {
              ctx.gather('risky')
              out.facts.push('收集成功')
            } catch (e) {
              out.facts.push(e instanceof KernelError ? '收集被擋下' : '其他錯誤')
            }
          },
        },
      ],
    })
    const { session: s } = testSession(REPLIES, [bad, probe])
    const r = await runTurn(s, '試試看', { commands: [{ type: 'probe_gather', params: {} }] })
    expect(r.brief.facts).toContain('收集被擋下')
  })

  it('core.people 的人物檔案帶上 personProfile 的貢獻（正文的 prompt 看得到）', async () => {
    const rel: GameModule = any({ id: 'x.rel', name: 'rel', tier: 'common', initState: () => ({}), contributes: { personProfile: (_c: any, id: string) => (id === 'roommate_zhou' ? '關係：測試的一行' : null) } })
    const { session: s } = testSession(REPLIES, [rel])
    const r = await runTurn(s, '和室友聊天')
    expect(JSON.stringify(r.prompts.narration)).toContain('關係：測試的一行')
  })
})

describe('萃取引起的後續指令略過合理性（ADR 0030）', () => {
  // gate_open 只開放給後續指令，合理性一律擋；trigger_gate 送它當後續指令
  const gate: GameModule<{ opened: number }> = any({
    id: 'x.gate',
    name: 'gate',
    tier: 'common',
    initState: () => ({ opened: 0 }),
    events: { gate_opened: { reduce: (state: any) => void (state.modules['x.gate'].opened += 1), summary: () => '門開了' } },
    commands: [
      { type: 'gate_open', tier: 2, label: '開門', description: '開門', params: {}, sources: ['system'], plausibility: () => ({ ok: false, severity: 'reject', reason: '門鎖著' }), resolve: (ctx: any) => void ctx.emit('gate_opened') },
      { type: 'trigger_gate', tier: 2, label: '推門', description: '推門', params: {}, resolve: (ctx: any) => void ctx.dispatch('gate_open') },
    ],
  })
  const opened = (s: any) => s.state.modules['x.gate'].opened

  it('意圖解析引起的照樣被擋；萃取引起的略過合理性', async () => {
    const a = testSession({ ...REPLIES, intent: JSON.stringify({ commands: [{ type: 'trigger_gate', params: {} }] }) }, [gate]).session
    const r = await runTurn(a, '推門')
    expect(opened(a)).toBe(0)
    expect(r.rejected.some((x) => x.includes('門鎖著'))).toBe(true)
    const b = testSession({ ...REPLIES, extraction: JSON.stringify({ commands: [{ type: 'trigger_gate', params: {} }] }) }, [gate]).session
    await runTurn(b, '她推開了門')
    expect(opened(b)).toBe(1)
  })
})

describe('面板與狀態欄（panelFixture）', () => {
  const buttons = (p: any) => p.sections.flatMap((x: any) => x.rows.flatMap((r: any) => r.buttons ?? []))

  it('遊戲面板：分節、數值條、按鈕；灰掉的理由和真的送出時被拒絕的一行相同；ask 的按鈕不試算', async () => {
    const { session: s } = testSession(REPLIES, [panelFixture()])
    const panels = any(s.kernel).panels(moduleCtx(s))
    const main = panels.find((p: any) => p.id === 'test.panel.main')
    expect(main).toMatchObject({ module: 'test.panel', title: '測試面板', toolbar: true, scope: 'game', icon: 'clipboard' })
    expect(panels.some((p: any) => p.id === 'test.panel.person')).toBe(false)
    expect(main.sections.map((x: any) => x.id)).toEqual(['coins', 'acts', 'notes'])
    expect(main.sections[0].rows[0]).toMatchObject({ kind: 'meter', value: 5, max: 10 })
    expect(main.sections[2].collapsed).toBe(true)
    const bs = buttons(main)
    const one = bs.find((b: any) => b.label === '花掉 1 枚')
    const many = bs.find((b: any) => b.label === '花掉 99 枚')
    const note = bs.find((b: any) => b.label === '記一筆')
    expect(one.disabled).toBeUndefined()
    expect(one.command).toEqual({ type: 'test_spend', params: { amount: 1 } })
    expect(many.disabled).toBe('硬幣不夠（只有 5 枚）')
    expect(note.ask).toMatchObject({ param: 'text', kind: 'text' })
    expect(note.disabled).toBeUndefined()
    const r = await runTurn(s, '花錢', { commands: [many.command] })
    expect(r.rejected).toContain(s.kernel.rejectionText('test_spend', many.disabled))
  })

  it('人物頁：只在 person 範圍，subject 是 pc 或人物 id', () => {
    const { session: s } = testSession(REPLIES, [panelFixture()])
    const pc = any(s.kernel).panels(moduleCtx(s), 'person', 'pc')
    expect(pc.map((p: any) => p.id)).toEqual(['test.panel.person'])
    expect(pc[0].sections[0].rows[0].text).toBe(s.state.protagonist.name)
    const zhou = any(availablePanels)(s, 'person', 'roommate_zhou')
    expect(zhou[0].sections[0].rows[0].text).toBe('周以寧')
  })

  it('按鈕送不開放給介面的指令 → KernelError', () => {
    const wrong: GameModule = any({
      id: 'x.wrong',
      name: 'wrong',
      tier: 'common',
      initState: () => ({}),
      commands: [{ type: 'secret_change', tier: 2, label: '偷改', description: '偷改', params: {}, resolve: () => undefined }],
      panels: [{ id: 'x.wrong.p', title: '錯的面板', render: () => [{ id: 's', rows: [{ id: 'r', buttons: [{ label: '偷改', command: 'secret_change' }] }] }] }],
    })
    const { session: s } = testSession(REPLIES, [wrong])
    expect(() => any(s.kernel).panels(moduleCtx(s))).toThrow(KernelError)
  })

  it('狀態欄：panel、collapsed、note 原樣帶出', () => {
    const { session: s } = testSession(REPLIES, [panelFixture()])
    const g = any(s.kernel.status(moduleCtx(s))).find((x: any) => x.id === 'test.panel')
    expect(g).toMatchObject({ title: '測試面板', panel: 'test.panel.main', collapsed: true })
    expect(g.items[0]).toMatchObject({ label: '硬幣', kind: 'meter', value: 5, max: 10, note: '夠用' })
  })
})

describe('排進下一輪的介面指令（runStaged）', () => {
  const coins = (s: any) => s.state.modules['test.panel'].coins
  const notes = (s: any) => s.state.modules['test.panel'].notes

  it('沒有輸入：不做意圖解析，按鈕的標籤當這一輪的行動；介面指令照順序判定', async () => {
    const { session: s, fake } = testSession(REPLIES, [panelFixture()])
    const r = await runStaged(s, '', [
      { label: '花掉 1 枚', command: { type: 'test_spend', params: { amount: 1 } } },
      { label: '記一筆：買牛奶', command: { type: 'test_note', params: { text: '買牛奶' } } },
    ])
    expect(coins(s)).toBe(4)
    expect(notes(s)).toEqual(['買牛奶'])
    expect(fake.calls.some((c) => c.task === 'intent')).toBe(false)
    expect(r.brief.facts).toEqual(expect.arrayContaining(['花掉 1 枚硬幣', '記下：買牛奶']))
    const narration = fake.calls.find((c) => c.task === 'narration')!
    expect(narration.system + narration.user).toContain('花掉 1 枚；記一筆：買牛奶')
  })

  it('有輸入：意圖解析的 prompt 看得到「玩家這一輪已經用介面做的事」；介面指令先判定', async () => {
    const { session: s, fake } = testSession(REPLIES, [panelFixture()])
    await runStaged(s, '出門散步', [{ label: '記一筆：買牛奶', command: { type: 'test_note', params: { text: '買牛奶' } } }])
    const intent = fake.calls.find((c) => c.task === 'intent')!
    expect(intent.user + intent.system).toContain('玩家這一輪已經用介面做的事')
    expect(intent.user + intent.system).toContain('記一筆：買牛奶')
    expect(notes(s)).toEqual(['買牛奶'])
  })

  it('沒有排程就是一般的一輪；兩個都空丟錯', async () => {
    const { session: s, fake } = testSession(REPLIES, [panelFixture()])
    await runStaged(s, '發呆', [])
    expect(fake.calls.some((c) => c.task === 'intent')).toBe(true)
    await expect(runStaged(s, '  ', [])).rejects.toThrow()
  })

  it('runTurn 的介面指令帶 label 時，意圖解析看得到那個標籤', async () => {
    const { session: s, fake } = testSession(REPLIES, [panelFixture()])
    await runTurn(s, '出門', { commands: [any({ type: 'test_note', params: { text: '帶傘' }, label: '記一筆：帶傘' })] })
    const intent = fake.calls.find((c) => c.task === 'intent')!
    expect(intent.user + intent.system).toContain('記一筆：帶傘')
  })
})
