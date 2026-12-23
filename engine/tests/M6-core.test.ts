// M6-core 的驗收測試（dev/work/M6-core.md；ADR 0044）：玩家的話在參數裡（CommandHandler.input）、面板角標、App 版面、最近正文標出場景。
// 遠端的人、一輪開始前先做的事在 M9-phone-core（ADR 0062）。用一個測試模組 x.chat（通話是一個場景）；主角放在大學（那裡沒有世界包的人物），周以寧在老小區。
// 新欄位都有型別（M6-core 完成，2026-12-21）；測試模組與模組狀態仍用 any 存取。

import { describe, expect, it } from 'vitest'
import { Kernel, KernelError } from '../src/kernel/kernel'
import type { GameModule } from '../src/kernel/types'
import { CORE_MODULES } from '../src/modules/core'
import * as context from '../src/pipeline/context'
import { availablePanels, personTabs, runStaged, statusTabs } from '../src/pipeline/panels'
import type { Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { testSession } from './helpers'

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
    { id: 'x_call', label: '通話', length: { min: 10, max: 200 } },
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

/** 打給周以寧（介面送 x_call_start），回傳那一輪的結果 */
const call = (s: Session) => runTurn(s, '打給她', { commands: [{ type: 'x_call_start', params: { with: ZHOU } }] })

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

describe('面板角標與 App 版面（PanelDef.badge、TabDef.layout）', () => {
  it('PanelView.badge 只有正整數；分頁的 badge 是加總', async () => {
    const { session: s } = stage()
    const panel = (id: string) => availablePanels(s).find((p) => p.id === id)!
    expect(panel('x.inbox').badge).toBeUndefined()
    expect(panel('x.odd').badge).toBeUndefined()
    expect(panel('x.neg').badge).toBeUndefined()
    await runTurn(s, '', { commands: [{ type: 'x_set_unread', params: { n: 2 } }] })
    expect(panel('x.inbox').badge).toBe(2)
    const tab = statusTabs(s).find((t) => t.tab.id === 'x_tab')!
    expect(tab.badge).toBe(2)
    expect(statusTabs(s).find((t) => t.tab.id === 'x_tab2')?.badge).toBeUndefined()
    // 人物對話框的分頁：那個人的面板角標
    expect(personTabs(s, ZHOU).find((t) => t.tab.id === 'x_tab')?.badge).toBe(3)
    expect(availablePanels(s, 'person', ZHOU).find((p) => p.id === 'x.person')?.badge).toBe(3)
  })

  it('模組宣告的 layout 進 TabView；世界包可以改；不合格的值不寫', () => {
    const { session: s } = stage({}, (w) => ({ ...w, tabs: { defs: [{ id: 'x_tab2', title: '其他', layout: 'apps' }, { id: 'x_tab3', title: '另一頁', layout: 'grid' }] } }))
    const tabs = s.kernel.tabs(s.world)
    const of = (id: string) => tabs.find((t) => t.id === id)!
    expect(of('x_tab').layout).toBe('apps')
    expect(of('x_tab2').layout).toBe('apps')
    expect(of('x_tab3').layout).toBeUndefined()
    // 一般的分頁沒有 layout
    expect(tabs.filter((t) => !t.id.startsWith('x_')).every((t) => t.layout === undefined)).toBe(true)
  })
})

describe('最近正文標出場景', () => {
  it('一般正文不標；場景的那一輪標「〔名稱〕」；下一輪的正文 prompt 看得到', async () => {
    const { session: s, fake } = stage()
    await runTurn(s, '在校園裡走走')
    await call(s)
    await runTurn(s, '還有嗎')
    const units = context.recentUnits(s)
    const byTurn = (t: number) => units.find((u) => u.covers?.includes(`turn:${t}`))!.text
    expect(byTurn(1).startsWith('> 在校園裡走走')).toBe(true)
    expect(byTurn(2).startsWith('〔通話〕')).toBe(true)
    expect(lastNarration(fake)).toContain('〔通話〕')
  })

  it('舊存檔的隔空對話（紀要標 remote、沒有 apart）照舊寫出名字', async () => {
    const { session: s } = stage()
    await call(s)
    s.state.records.at(-1)!.characters.push({ id: ZHOU, name: ZHOU_NAME, role: 'remote' })
    expect(context.recentUnits(s)[0]!.text.startsWith(`〔通話：${ZHOU_NAME}〕`)).toBe(true)
  })
})
