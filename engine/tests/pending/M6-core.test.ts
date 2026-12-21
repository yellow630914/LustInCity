// M6-core 的驗收測試（dev/work/M6-core.md；ADR 0044）：遠端場景、玩家的話在參數裡（CommandHandler.input）、
// 場景的輸入（SceneModeDef.input）、面板角標、App 版面、最近正文標出場景。
// 用一個測試模組 x.chat（通話＝遠端的場景、拜訪＝一般的場景）；主角放在大學（那裡沒有世界包的人物），周以寧在老小區。
// 工單完成前會失敗（新欄位還不存在）；型別上用 any 存取，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
import { Kernel, KernelError } from '../../src/kernel/kernel'
import type { GameModule } from '../../src/kernel/types'
import { CORE_MODULES } from '../../src/modules/core'
import * as context from '../../src/pipeline/context'
import { memoryQuery } from '../../src/pipeline/memory'
import { availablePanels, personTabs, runStaged, statusTabs } from '../../src/pipeline/panels'
import { sceneOf, type Session } from '../../src/pipeline/session'
import { rejudgeTurn, runTurn } from '../../src/pipeline/turn'
import { eachBranchReplays, testSession } from '../helpers'

const any = (x: unknown) => x as any
const X = 'x.chat'
const ZHOU = 'roommate_zhou'
const ZHOU_NAME = '周以寧'
const NONE = '{"commands":[]}'
const BODY = '電話那頭安靜了一下。'.repeat(4)

const section = (text: string) => [{ id: 'a', rows: [{ id: 'r', text }] }]

const chat: GameModule = any({
  id: X,
  name: '聯絡（測試）',
  tier: 'common',
  initState: () => ({ said: [], unread: 0 }),
  events: {
    x_said: (st: any, e: any) => void st.modules[X].said.push(String(e.payload.text)),
    x_unread: (st: any, e: any) => void (st.modules[X].unread = Number(e.payload.n)),
  },
  scenes: [
    { id: 'x_call', label: '通話', remote: true, input: 'x_say', length: { min: 10, max: 200 } },
    { id: 'x_visit', label: '拜訪' },
  ],
  commands: [
    {
      type: 'x_call_start',
      tier: 1,
      label: '打電話',
      description: '打電話給某人',
      sources: ['ui'],
      params: { with: '對象' },
      resolve(ctx: any, cmd: any, out: any) {
        ctx.scene.enter('x_call', { participants: [String(cmd.params.with)] })
        out.facts.push('打了電話')
      },
    },
    {
      type: 'x_visit_start',
      tier: 1,
      label: '拜訪',
      description: '去拜訪某人',
      sources: ['ui'],
      params: { with: '對象' },
      resolve(ctx: any, cmd: any, out: any) {
        ctx.scene.enter('x_visit', { participants: [String(cmd.params.with)] })
        out.facts.push('去拜訪')
      },
    },
    {
      type: 'x_say',
      tier: 1,
      label: '說',
      description: '在通話裡說一句',
      sources: ['ui'],
      input: 'text',
      params: { text: '說的話', with: '對象（省略：通話中的人）' },
      resolve(ctx: any, cmd: any, out: any) {
        if (ctx.scene.current?.mode !== 'x_call') ctx.scene.enter('x_call', { participants: [String(cmd.params.with)] })
        ctx.emit('x_said', { text: cmd.params.text })
        out.facts.push('說了一句')
      },
    },
    {
      type: 'x_set_unread',
      tier: 1,
      label: '設定未讀',
      description: '設定未讀',
      sources: ['ui'],
      params: { n: '數量' },
      resolve(ctx: any, cmd: any) {
        ctx.emit('x_unread', { n: cmd.params.n })
      },
    },
  ],
  tabs: [
    { id: 'x_tab', title: '聯絡', icon: 'message', order: 90, layout: 'apps' },
    { id: 'x_tab2', title: '其他', order: 91 },
    { id: 'x_tab3', title: '另一頁', order: 92 },
  ],
  panels: [
    { id: 'x.inbox', title: '收件匣', tab: 'x_tab', badge: (ctx: any) => ctx.slice(X).unread, render: () => section('收件匣') },
    { id: 'x.odd', title: '小數角標', tab: 'x_tab', badge: () => 1.5, render: () => section('小數') },
    { id: 'x.neg', title: '負角標', tab: 'x_tab', badge: () => -1, render: () => section('負') },
    { id: 'x.other', title: '其他', tab: 'x_tab2', render: () => section('其他') },
    { id: 'x.other3', title: '另一頁', tab: 'x_tab3', render: () => section('另一頁') },
    {
      id: 'x.person',
      title: '往來',
      scope: 'person',
      tab: 'x_tab',
      badge: (_ctx: any, subject: string) => (subject === ZHOU ? 3 : null),
      render: (_ctx: any, subject: string) => (subject === 'pc' ? null : section('往來')),
    },
  ],
})

function stage(replies: Record<string, unknown> = {}, world?: (w: any) => any) {
  const t = testSession(any({ intent: NONE, narration: BODY, extraction: '{}', ...replies }), [chat], world ? { world } : {})
  t.session.state.locationId = 'university'
  return t
}

const started = (s: Session) => s.state.events.filter((e) => e.type === 'turn_started').at(-1)!.payload as any
const intents = (fake: { calls: { task: string }[] }) => fake.calls.filter((c) => c.task === 'intent').length
const lastNarration = (fake: { calls: { task: string; user: string }[] }) => fake.calls.filter((c) => c.task === 'narration').at(-1)!.user
const remoteNpcIds = (s: Session): string[] => any(context).remoteNpcIds(s)

/** 打給周以寧（介面送 x_call_start），回傳那一輪的結果 */
const call = (s: Session) => runTurn(s, '打給她', { commands: [{ type: 'x_call_start', params: { with: ZHOU } }] })

describe('遠端場景（SceneModeDef.remote，INV-74）', () => {
  it('參與者不在場：presentNpcIds 沒有她，remoteNpcIds 有她；sceneOf 標 remote', async () => {
    const { session: s } = stage()
    await call(s)
    expect(s.state.scene).toMatchObject({ mode: 'x_call', participants: [ZHOU] })
    expect(context.presentNpcIds(s)).not.toContain(ZHOU)
    expect(remoteNpcIds(s)).toEqual([ZHOU])
    expect(any(sceneOf(s))).toMatchObject({ mode: 'x_call', remote: true, participants: [{ id: ZHOU, name: ZHOU_NAME }] })
  })

  it('正文的狀態區另列「遠端的人物」（含檔案）；判定摘要帶 remote，「場景」那一行寫遠端的名字', async () => {
    const { session: s, fake } = stage()
    const r = await call(s)
    expect(any(r.brief).remote).toEqual([ZHOU])
    expect(r.brief.participants).not.toContain(ZHOU)
    const user = lastNarration(fake)
    expect(user).toContain('遠端的人物')
    expect(user).toContain(ZHOU_NAME)
    expect(user).toContain(`場景：通話（遠端：${ZHOU_NAME}）`)
    // 不在「在場人物」那一段
    const present = user.split('在場人物')[1]?.split('遠端的人物')[0] ?? ''
    expect(present).not.toContain(ZHOU_NAME)
  })

  it('紀要：萃取沒有標她時，引擎補 remote 的人物標籤；萃取標了的照萃取', async () => {
    const { session: s } = stage()
    const r = await call(s)
    expect(r.record.characters).toContainEqual({ id: ZHOU, name: ZHOU_NAME, role: 'remote' })
    const { session: s2 } = stage({ extraction: JSON.stringify({ characters: [{ id: ZHOU, name: ZHOU_NAME, role: 'mentioned' }] }) })
    const r2 = await call(s2)
    const tag = r2.record.characters.filter((c) => c.id === ZHOU)
    expect(tag).toHaveLength(1)
    expect(tag[0]!.role).toBe('mentioned')
  })

  it('記憶檢索：遠端的參與者照在場打分（RecallQuery.present 有她）', async () => {
    const { session: s } = stage()
    await call(s)
    expect(memoryQuery(s, 'narration', { text: '' }).present).toContain(ZHOU)
  })

  it('遠端場景那一輪的 remote 標籤不決定她在哪裡（決定 D15）；一般正文的 remote 照舊算不在（ADR 0020）', async () => {
    const { session: s } = stage()
    await call(s)
    await runTurn(s, '掛電話', { commands: [{ type: 'end_scene', params: {} }] })
    expect(s.state.scene).toBeUndefined()
    // 同一個時段回到她的常駐地點（老小區）：她在
    s.state.locationId = 'old_compound'
    expect(context.presentNpcIds(s)).toContain(ZHOU)
    // 一般正文裡萃取標她 remote（她打電話說在別處）：同一個時段不在
    const { session: s2 } = stage({ extraction: JSON.stringify({ characters: [{ id: ZHOU, name: ZHOU_NAME, role: 'remote' }] }) })
    await runTurn(s2, '打電話問周以寧在哪')
    s2.state.locationId = 'old_compound'
    expect(context.presentNpcIds(s2)).not.toContain(ZHOU)
    expect(any(s.kernel).sceneRemote('x_call')).toBe(true)
    expect(any(s.kernel).sceneRemote('x_visit')).toBe(false)
    expect(any(s.kernel).sceneRemote('nope')).toBe(false)
  })

  it('一般的場景照舊：參與者在場、沒有 remote', async () => {
    const { session: s, fake } = stage()
    const r = await runTurn(s, '去找她', { commands: [{ type: 'x_visit_start', params: { with: ZHOU } }] })
    expect(context.presentNpcIds(s)).toContain(ZHOU)
    expect(remoteNpcIds(s)).toEqual([])
    expect(any(r.brief).remote).toBeUndefined()
    expect(any(sceneOf(s)).remote).toBeUndefined()
    expect(lastNarration(fake)).not.toContain('遠端的人物')
  })
})

describe('玩家的話在參數裡（CommandHandler.input，INV-73）', () => {
  it('排程的指令帶了話、玩家沒打字：那句話是這一輪的輸入，照常做意圖解析', async () => {
    const { session: s, fake } = stage()
    const before = intents(fake)
    await runStaged(s, '', [{ label: '說：週六見', command: { type: 'x_say', params: { text: '週六見', with: ZHOU } } }])
    expect(intents(fake)).toBe(before + 1)
    const p = started(s)
    expect(p.input).toBe('週六見')
    expect(p.intent).toBeUndefined()
    const parsed = s.state.events.filter((e) => e.type === 'intent_parsed').at(-1)!.payload as any
    expect(parsed.skipped).toBeUndefined()
    expect(any(s.state.modules[X]).said).toEqual(['週六見'])
    // 意圖解析看得到「玩家這一輪已經用介面做的事」
    expect(JSON.stringify(fake.calls.filter((c) => c.task === 'intent').at(-1))).toContain('說：週六見')
  })

  it('直接用 runTurn 送介面指令（沒有打字）也一樣', async () => {
    const { session: s, fake } = stage()
    const before = intents(fake)
    await runTurn(s, '', { commands: [{ type: 'x_say', params: { text: '明天見', with: ZHOU } }] })
    expect(intents(fake)).toBe(before + 1)
    expect(started(s).input).toBe('明天見')
  })

  it('沒有帶話的按鈕照舊不做意圖解析（INV-71）；話是空白的也一樣', async () => {
    const { session: s, fake } = stage()
    const before = intents(fake)
    await runStaged(s, '', [{ label: '打電話', command: { type: 'x_call_start', params: { with: ZHOU } } }])
    expect(intents(fake)).toBe(before)
    expect(started(s).intent).toBe(false)
    await runStaged(s, '', [{ label: '說：', command: { type: 'x_say', params: { text: '   ', with: ZHOU } } }])
    expect(intents(fake)).toBe(before)
    expect(started(s).intent).toBe(false)
  })

  it('建立 kernel 時檢查：input 要是參數的鍵、指令要開放給介面', () => {
    const bad = (def: Record<string, unknown>) => any({ id: 'x.bad', name: '壞', tier: 'common', commands: [{ type: 'x_bad', tier: 1, description: '壞', resolve() {}, ...def }] })
    expect(() => new Kernel([...CORE_MODULES, bad({ sources: ['ui'], params: { text: '話' }, input: 'words' })])).toThrow(KernelError)
    expect(() => new Kernel([...CORE_MODULES, bad({ sources: ['intent'], params: { text: '話' }, input: 'text' })])).toThrow(KernelError)
    expect(() => new Kernel([...CORE_MODULES, bad({ sources: ['ui'], params: { text: '話' }, input: 'text' })])).not.toThrow()
  })
})

describe('場景的輸入（SceneModeDef.input）', () => {
  it('模式中打字：變成介面指令（排在最前面），意圖解析照做', async () => {
    const { session: s, fake } = stage()
    await call(s)
    const before = intents(fake)
    await runTurn(s, '週六見')
    const p = started(s)
    expect(p.commands[0]).toMatchObject({ type: 'x_say', params: { text: '週六見' }, source: 'ui' })
    expect(intents(fake)).toBe(before + 1)
    expect(any(s.state.modules[X]).said).toEqual(['週六見'])
    expect(any(sceneOf(s)).input).toBe('說')
  })

  it('進入模式的那一輪、intent: false 的一輪、排了 end_scene 的一輪都不包裝', async () => {
    const { session: s } = stage()
    await call(s)
    expect(started(s).commands.map((c: any) => c.type)).toEqual(['x_call_start'])
    await runTurn(s, '前往別處', { intent: false })
    expect(started(s).commands.map((c: any) => c.type)).not.toContain('x_say')
    // intent: false 的一輪沒有傳話：模式照舊（這個測試模組沒有自動結束）
    expect(s.state.scene?.mode).toBe('x_call')
    await runTurn(s, '先這樣', { commands: [{ type: 'end_scene', params: {} }] })
    expect(started(s).commands.map((c: any) => c.type)).toEqual(['end_scene'])
    expect(any(s.state.modules[X]).said).toEqual([])
  })

  it('排程裡已經有同一個指令時不再包一次', async () => {
    const { session: s } = stage()
    await call(s)
    await runTurn(s, '補一句', { commands: [{ type: 'x_say', params: { text: '按鈕的話' } }] })
    expect(started(s).commands.filter((c: any) => c.type === 'x_say')).toHaveLength(1)
    expect(any(s.state.modules[X]).said).toEqual(['按鈕的話'])
  })

  it('重新判定照 turn_started 重跑，不再包一次；每個分支都能重播', async () => {
    const { session: s } = stage()
    await call(s)
    await runTurn(s, '週六見')
    await rejudgeTurn(s)
    expect(started(s).commands.filter((c: any) => c.type === 'x_say')).toHaveLength(1)
    expect(any(s.state.modules[X]).said).toEqual(['週六見'])
    eachBranchReplays(s)
  })

  it('建立 kernel 時檢查：input 指的指令要存在、要有 CommandHandler.input', () => {
    const scene = (input: string) =>
      any({
        id: 'x.scene',
        name: '場景',
        tier: 'common',
        scenes: [{ id: 'x_s', label: '場景', input }],
        commands: [{ type: 'x_plain', tier: 1, description: '一般', sources: ['ui'], params: { text: '話' }, resolve() {} }],
      })
    expect(() => new Kernel([...CORE_MODULES, scene('x_nope')])).toThrow(KernelError)
    expect(() => new Kernel([...CORE_MODULES, scene('x_plain')])).toThrow(KernelError)
  })
})

describe('面板角標與 App 版面（PanelDef.badge、TabDef.layout）', () => {
  it('PanelView.badge 只有正整數；分頁的 badge 是加總', async () => {
    const { session: s } = stage()
    const panel = (id: string) => any(availablePanels(s).find((p) => p.id === id))
    expect(panel('x.inbox').badge).toBeUndefined()
    expect(panel('x.odd').badge).toBeUndefined()
    expect(panel('x.neg').badge).toBeUndefined()
    await runTurn(s, '', { commands: [{ type: 'x_set_unread', params: { n: 2 } }] })
    expect(panel('x.inbox').badge).toBe(2)
    const tab = any(statusTabs(s).find((t) => t.tab.id === 'x_tab'))
    expect(tab.badge).toBe(2)
    expect(any(statusTabs(s).find((t) => t.tab.id === 'x_tab2')).badge).toBeUndefined()
    // 人物對話框的分頁：那個人的面板角標
    expect(any(personTabs(s, ZHOU).find((t) => t.tab.id === 'x_tab')).badge).toBe(3)
    expect(any(availablePanels(s, 'person', ZHOU).find((p) => p.id === 'x.person')).badge).toBe(3)
  })

  it('模組宣告的 layout 進 TabView；世界包可以改；不合格的值不寫', () => {
    const { session: s } = stage({}, (w) => ({ ...w, tabs: { defs: [{ id: 'x_tab2', title: '其他', layout: 'apps' }, { id: 'x_tab3', title: '另一頁', layout: 'grid' }] } }))
    const tabs = s.kernel.tabs(s.world)
    const of = (id: string) => any(tabs.find((t) => t.id === id))
    expect(of('x_tab').layout).toBe('apps')
    expect(of('x_tab2').layout).toBe('apps')
    expect(of('x_tab3').layout).toBeUndefined()
    // 一般的分頁沒有 layout
    expect(tabs.filter((t) => !t.id.startsWith('x_')).every((t) => any(t).layout === undefined)).toBe(true)
  })
})

describe('最近正文標出場景', () => {
  it('遠端場景的那一輪標「〔名稱：名字〕」；一般正文不變；下一輪的正文 prompt 看得到', async () => {
    const { session: s, fake } = stage()
    await runTurn(s, '在校園裡走走')
    await call(s)
    await runTurn(s, '週六見')
    const units = context.recentUnits(s)
    const byTurn = (t: number) => units.find((u) => u.covers?.includes(`turn:${t}`))!.text
    expect(byTurn(1).startsWith('> 在校園裡走走')).toBe(true)
    expect(byTurn(2).startsWith(`〔通話：${ZHOU_NAME}〕`)).toBe(true)
    expect(byTurn(3).startsWith(`〔通話：${ZHOU_NAME}〕`)).toBe(true)
    await runTurn(s, '還有嗎')
    expect(lastNarration(fake)).toContain(`〔通話：${ZHOU_NAME}〕`)
  })

  it('一般的場景只寫名稱', async () => {
    const { session: s } = stage()
    await runTurn(s, '去找她', { commands: [{ type: 'x_visit_start', params: { with: ZHOU } }] })
    const units = context.recentUnits(s)
    expect(units[0]!.text.startsWith('〔拜訪〕')).toBe(true)
  })
})
