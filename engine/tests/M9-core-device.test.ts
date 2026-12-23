// 裝置（ADR 0052 §手機、INV-104）：分頁或面板變成裝置裡的一個 App；桌面、角標、通知、不在手上、App 畫面的資料、對話的一行一行。
// 核心不認得手機：這裡用測試模組的「信匣」（mailboxFixture）與幾個小模組。

import { describe, expect, it } from 'vitest'
import type { AppAt, AppView } from '../src/kernel/device'
import { chatLines } from '../src/kernel/device'
import { Kernel, KernelError } from '../src/kernel/kernel'
import type { GameModule, PanelDef, StatusGroup } from '../src/kernel/types'
import { COMMON_MODULES } from '../src/modules/common'
import { CORE_MODULES } from '../src/modules/core'
import { appView, contactView, deviceTab, deviceViews, NOTICES_MAX, whereIs } from '../src/pipeline/device'
import { runInstant } from '../src/pipeline/changes'
import { availablePanels, personTabs, runStaged, statusTabs } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { saveGame } from '../src/pipeline/timeline'
import { regenerateTurn, rewindTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import { ALL_FIXTURE_MODULES, boardFixture, MAILBOX_FIXTURE_ID, mailboxFixture, type MailboxFixtureState } from '../src/testing/fixtures'
import { sanitizeWorldPack } from '../src/world/pack'
import type { TabLayout, World } from '../src/world/types'
import { WORLDS } from '../src/worlds'
import { saveAndLoad, testSession } from './helpers'

const NONE = '{"commands":[]}'
const REPLIES = { intent: NONE, narration: '（正文）', extraction: '{}' }
const any = (x: unknown) => x as any
const mod = (m: Partial<GameModule> & { id: string }): GameModule => ({ name: m.id, tier: 'common', initState: () => ({}), ...m })
const group = (id: string, tab?: string, extra: Partial<StatusGroup> = {}): StatusGroup => ({ id, title: id, ...(tab ? { tab } : {}), render: () => [{ text: id }], ...extra })
const panel = (id: string, tab?: string, extra: Partial<PanelDef> = {}): PanelDef => ({ id, title: id, ...(tab ? { tab } : {}), render: () => [{ id: 's', rows: [{ id: 'r', text: id }] }], ...extra })
const withTabs = (tabs: TabLayout) => (w: World): World => ({ ...w, tabs })
const session = (modules: GameModule[], tabs?: TabLayout) => testSession(REPLIES, modules, tabs ? { world: withTabs(tabs) } : {}).session
const appIds = (s: Session, tab = 'dev') => deviceViews(s).find((d) => d.tab.id === tab)?.apps.map((a) => a.id)
const NPC = (s: Session) => Object.keys(s.state.npcs)[0] ?? Object.keys(s.world.characters)[0]!

/** 一支空的裝置；錢與名冊兩頁：錢有群組（指到同頁的面板）、面板、角標、按鈕 */
const device = (extra: Partial<GameModule> = {}) => mod({ id: 'x.dev', tabs: [{ id: 'dev', title: '裝置', icon: 'phone', order: 5, layout: 'device' }], ...extra })
const money = mod({
  id: 'x.money',
  tabs: [{ id: 'cash', title: '錢', icon: 'wallet', order: 20 }],
  status: [group('x.money', 'cash', { panel: 'x.money.book' }), group('x.money.note', 'cash')],
  panels: [
    panel('x.money.book', 'cash', {
      toolbar: true,
      badge: () => 2,
      render: () => [{ id: 's', rows: [{ id: 'r', buttons: [{ label: '付', command: 'x_pay', params: { n: 1 } }, { label: '付太多', command: 'x_pay', params: { n: 99 } }] }] }],
    }),
    panel('x.money.person', 'cash', { scope: 'person' }),
  ],
  commands: [{ type: 'x_pay', tier: 1, label: '付錢', description: '付', sources: ['ui'], params: { n: '多少' }, validate: (_c, cmd) => (Number(cmd.params.n) > 9 ? { ok: false, severity: 'reject', reason: '不夠' } : { ok: true }), resolve: (_c, _cmd, out) => void out.facts.push('付了') }],
})
const INTO: TabLayout = { defs: [{ id: 'cash', title: '錢', app: { on: 'dev', title: '錢包', accent: '#112233', order: 7, group: '生活' } }] }

describe('沒有用到新欄位', () => {
  it('所有測試模組＋魔都迷途的模組：分頁沒有 device、沒有 app；三個函式和分頁自己組出來的相同', () => {
    const def = Object.values(WORLDS)[0]!
    const s = testSession(REPLIES, [...def.modules, ...ALL_FIXTURE_MODULES.filter((m) => m !== mailboxFixture && m !== boardFixture)], { world: (w) => ({ ...w, tabs: { defs: [], assign: { 'shop.online': 'phone' } } }) }).session
    const ctx = moduleCtx(s)
    const tabs = s.kernel.tabs(s.world).filter((t) => t.layout !== 'device')
    expect(tabs.every((t) => !('app' in t))).toBe(true)
    const [groups, game, pc] = [s.kernel.status(ctx), s.kernel.panels(ctx, 'game'), s.kernel.panels(ctx, 'person', 'pc')]
    const onDevice = new Set(s.kernel.tabs(s.world).filter((t) => t.layout === 'device').map((t) => t.id))
    expect(statusTabs(s).map((t) => [t.tab, t.groups, t.panels, t.person])).toEqual(
      tabs.map((t) => [t, groups.filter((g) => g.tab === t.id), game.filter((p) => p.tab === t.id), pc.filter((p) => p.tab === t.id)]).filter(([, a, b, c]) => any(a).length || any(b).length || any(c).length),
    )
    expect(availablePanels(s)).toEqual(game)
    // 沒有放進裝置的面板照舊在工具列
    for (const m of def.modules) for (const p of m.panels ?? []) if (p.toolbar && !onDevice.has(p.tab ?? '')) expect(game.find((x) => x.id === p.id)?.toolbar ?? true, p.id).toBe(true)
  })

  it('沒有任何裝置：deviceViews 是空的、whereIs 是 null、deviceTab 是 null', () => {
    const s = session([money])
    expect(deviceViews(s)).toEqual([])
    expect(deviceTab(s, 'cash')).toBeNull()
    expect(whereIs(s, 'x.money.book')).toBeNull()
    expect(statusTabs(s).map((t) => t.tab.id)).toContain('cash')
  })
})

describe('整個分頁放進裝置', () => {
  it('側欄沒有那一頁、工具列沒有那個面板；裝置桌面有一個圖示，角標是裡面的加總', () => {
    const s = session([device(), money], INTO)
    expect(statusTabs(s).map((t) => t.tab.id)).not.toContain('cash')
    expect(statusTabs(s).map((t) => t.tab.id)).not.toContain('dev')
    expect(availablePanels(s).find((p) => p.id === 'x.money.book')!.toolbar).toBe(false)
    expect(deviceViews(s)).toEqual([
      expect.objectContaining({
        tab: expect.objectContaining({ id: 'dev', layout: 'device' }),
        apps: [{ id: 'tab:cash', title: '錢包', icon: 'wallet', accent: '#112233', order: 7, group: '生活', badge: 2, open: { tab: 'cash' } }],
        notices: [],
        badge: 2,
      }),
    ])
    expect(deviceViews(s)[0]).not.toHaveProperty('off')
  })

  it('deviceTab：同樣的群組、面板、按鈕與灰掉的理由；指到同一頁面板的群組不重複列', () => {
    const before = statusTabs(session([device(), money])).find((t) => t.tab.id === 'cash')!
    const after = deviceTab(session([device(), money], INTO), 'cash')!
    expect(after.groups).toEqual(before.groups.filter((g) => g.id !== 'x.money'))
    expect(after.panels.map((p) => p.sections)).toEqual(before.panels.map((p) => p.sections))
    expect(after.panels[0]!.sections[0]!.rows[0]!.buttons!.map((b) => b.disabled)).toEqual([undefined, '不夠'])
    expect(after.person).toEqual(before.person)
    expect(after.badge).toBe(before.badge)
    expect(deviceTab(session([device(), money], INTO), 'dev')).toBeNull()
    expect(deviceTab(session([device(), money], INTO), 'nope')).toBeNull()
  })

  it('群組指到別頁的面板、或那個面板現在沒有內容時照樣列', () => {
    const m = mod({ id: 'x.m', tabs: [{ id: 'a', title: 'A', app: { on: 'dev' } }], status: [group('x.m.g', 'a', { panel: 'x.m.p' })], panels: [panel('x.m.p', 'a', { when: () => false })] })
    expect(deviceTab(session([device(), m]), 'a')!.groups.map((g) => g.id)).toEqual(['x.m.g'])
  })

  it('INV-104：裝置沒有載入時留在側欄，和沒有寫 app 時一字不差', () => {
    const plain = session([money], { defs: [{ id: 'cash', title: '錢' }] })
    const s = session([money], INTO)
    expect(statusTabs(s)).toEqual(statusTabs(plain))
    expect(availablePanels(s)).toEqual(availablePanels(plain))
    expect(deviceViews(s)).toEqual([])
  })

  it('personTabs 完全不變（人物對話框的頁籤照舊的名稱）', () => {
    const before = session([device(), money])
    const after = session([device(), money], INTO)
    for (const who of ['pc', NPC(before)]) expect(personTabs(after, who)).toEqual(personTabs(before, who))
  })

  it('app.on 指到的不是裝置版面、指到自己、裝置分頁自己放進別的裝置：當成沒寫', () => {
    const other = mod({ id: 'x.o', tabs: [{ id: 'dev2', title: '第二支', layout: 'device' }], panels: [panel('x.o.p', 'dev2')] })
    for (const on of ['cash', 'other', 'dev3']) {
      const s = session([device(), money], { defs: [{ id: 'cash', title: '錢', app: { on } }] })
      expect(statusTabs(s).map((t) => t.tab.id), on).toContain('cash')
      expect(deviceViews(s), on).toEqual([])
    }
    const s = session([device({ panels: [panel('x.dev.p', 'dev')] }), other], { defs: [{ id: 'dev2', title: '第二支', app: { on: 'dev' } }] })
    expect(deviceViews(s).map((d) => [d.tab.id, d.apps.map((a) => a.id)])).toEqual([['dev', ['x.dev.p']], ['dev2', ['x.o.p']]])
  })

  it('INV-104：放進去前後，三種提示詞與存檔一字不差', async () => {
    const play = async (tabs?: TabLayout) => {
      const t = testSession({ ...REPLIES, narration: '她把帳本翻過來。' }, [device(), money], tabs ? { world: withTabs(tabs) } : {})
      await runTurn(t.session, '看帳本')
      await runStaged(t.session, '', [{ label: '付', command: { type: 'x_pay', params: { n: 1 } } }])
      return { calls: t.fake.calls.map((c) => [c.task, c.system, c.user]), save: JSON.stringify(saveGame(t.session)).replace(/"(savedAt|id)":"[^"]*"/g, '') }
    }
    const [a, b] = [await play(), await play(INTO)]
    expect(b.calls).toEqual(a.calls)
    expect(b.save).toBe(a.save)
  })
})

describe('宣告的檢查', () => {
  const defs = (list: unknown[]) => sanitizeWorldPack({ meta: { name: '測試', kind: 'addon' }, tabs: { defs: list } })

  it('世界包：layout 留 apps 與 device；app 要有 on，欄位型別不對的拿掉；app 整個壞掉時拿掉並記問題', () => {
    const { pack, problems } = defs([
      { id: 'a', title: 'A', layout: 'device' },
      { id: 'b', title: 'B', app: { on: ' dev ', title: 3, icon: 'coins', accent: 'red', order: 'x', group: ' 生活 ', extra: 1 } },
      { id: 'c', title: 'C', app: { title: '沒有 on' } },
      { id: 'd', title: 'D', app: 'dev' },
      { id: 'b', title: 'B2' },
    ])
    expect(pack.tabs?.defs).toEqual([
      { id: 'a', title: 'A', layout: 'device' },
      { id: 'b', title: 'B2', app: { on: 'dev', icon: 'coins', group: '生活' } },
      { id: 'c', title: 'C' },
      { id: 'd', title: 'D' },
    ])
    expect(problems.map((p) => p.where).filter((w) => w.startsWith('tabs'))).toEqual(['tabs.defs[2].app', 'tabs.defs[3].app'])
  })

  it('dataProblems：app.on 指到目錄裡都沒有的分頁 → 回報；指到沒載入的模組宣告的 → 略過；指到不是裝置的 → 回報', () => {
    const s = (on: string) => session([money], { defs: [{ id: 'cash', title: '錢', app: { on } }] })
    const say = (x: Session, catalog?: GameModule[]) => x.kernel.dataProblems(x.world, catalog).filter((p) => p.module === 'kernel').map((p) => p.problem)
    expect(say(s('dev'), [device()])).toEqual([])
    expect(say(s('dev'))).toEqual([])
    expect(say(s('nope'), [device()])).toEqual(['分頁「cash」要放進的裝置「nope」不存在'])
    expect(say(s('other'), [device()])).toEqual(['分頁「cash」要放進的「other」不是裝置的分頁'])
    const both = session([device()], { defs: [{ id: 'dev', title: '裝置', app: { on: 'dev' } }] })
    expect(say(both, [])).toEqual(['分頁「dev」是裝置，不能再放進別的裝置'])
  })

  it('World 字面值沒經過清理、模組自己宣告壞掉的 app', () => {
    const s = session([device(), money], { defs: [any({ id: 'cash', title: '錢', app: { on: 3 }, layout: 'x' })] })
    expect(statusTabs(s).map((t) => t.tab.id)).toContain('cash')
    expect(() => new Kernel([...CORE_MODULES, mod({ id: 'x.a', tabs: [any({ id: 'a', title: 'A', app: {} })] })])).toThrow(KernelError)
  })

  it('世界包可以把裝置改回圖示格：放進去的分頁全部回到側欄', () => {
    const s = session([device({ panels: [panel('x.dev.p', 'dev')] }), money], { defs: [...INTO.defs!, { id: 'dev', title: '裝置', layout: 'apps' }] })
    expect(statusTabs(s).map((t) => t.tab.id)).toEqual(expect.arrayContaining(['dev', 'cash']))
    expect(deviceViews(s)).toEqual([])
  })
})

describe('直接放在裝置裡的面板', () => {
  it('一個面板一個圖示；依 order；when 不成立、沒有內容時沒有圖示；直接放的群組不在桌面', () => {
    const s = session([
      device({
        status: [group('x.dev.unread', 'dev')],
        panels: [panel('x.dev.b', 'dev', { order: 20, icon: 'cart', group: 'dock', badge: () => 1 }), panel('x.dev.a', 'dev', { order: 10 }), panel('x.dev.no', 'dev', { when: () => false }), panel('x.dev.empty', 'dev', { render: () => null })],
      }),
      money,
    ], INTO)
    const d = deviceViews(s)[0]!
    expect(d.apps.map((a) => a.id)).toEqual(['tab:cash', 'x.dev.a', 'x.dev.b'])
    expect(d.apps[2]).toEqual({ id: 'x.dev.b', title: 'x.dev.b', icon: 'cart', order: 20, group: 'dock', badge: 1, open: { panel: 'x.dev.b' } })
    expect(d.badge).toBe(3)
    expect(JSON.stringify(d)).not.toContain('x.dev.unread')
  })

  it('有 app 的面板 render 沒有內容也有圖示', () => {
    const s = session([device({ panels: [panel('x.dev.a', 'dev', { render: () => null, app: (_c, at) => ({ at, title: '甲', blocks: [] }) })] })])
    expect(appIds(s)).toEqual(['x.dev.a'])
  })

  it('apps：0 個沒有圖示；2 個各一個（沒寫的照面板的）；鍵重複與不合格的略過', () => {
    const icons = (list: unknown[]) => session([device({ panels: [panel('x.dev.a', 'dev', { icon: 'grid', order: 30, group: '平台', render: () => null, apps: () => any(list), app: (_c, at) => ({ at, title: at.key ?? '', blocks: [] }) })] })])
    expect(deviceViews(icons([]))).toEqual([])
    const s = icons([{ key: 'r', title: '紅', glyph: '紅', accent: '#AA0000', badge: 3, order: 40 }, { key: 'b', title: '藍', accent: 'blue', badge: 0 }, { key: 'r', title: '又是紅' }, { key: '', title: '沒有鍵' }, null])
    expect(deviceViews(s)[0]!.apps).toEqual([
      { id: 'x.dev.a:b', title: '藍', icon: 'grid', order: 30, group: '平台', open: { panel: 'x.dev.a', key: 'b' } },
      { id: 'x.dev.a:r', title: '紅', icon: 'grid', glyph: '紅', accent: '#AA0000', order: 40, group: '平台', badge: 3, open: { panel: 'x.dev.a', key: 'r' } },
    ])
    expect(deviceViews(s)[0]!.badge).toBe(3)
  })

  it('whereIs：面板、面板:鍵、分頁、群組、放進去的分頁裡的面板與群組', () => {
    const s = session([device({ status: [group('x.dev.u', 'dev', { panel: 'x.dev.a' })], panels: [panel('x.dev.a', 'dev'), panel('x.dev.m', 'dev', { apps: () => [{ key: 'r', title: '紅' }, { key: 'b', title: '藍' }] })] }), money], INTO)
    const at = (app: string) => ({ device: 'dev', app })
    expect(whereIs(s, 'x.dev.a')).toEqual(at('x.dev.a'))
    expect(whereIs(s, 'x.dev.m:b')).toEqual(at('x.dev.m:b'))
    expect(whereIs(s, 'x.dev.m')).toEqual(at('x.dev.m:r'))
    expect(whereIs(s, 'x.dev.u')).toEqual(at('x.dev.a'))
    for (const id of ['cash', 'tab:cash', 'x.money', 'x.money.note', 'x.money.book']) expect(whereIs(s, id), id).toEqual(at('tab:cash'))
    for (const id of ['nope', 'calendar', '']) expect(whereIs(s, id), id).toBeNull()
  })
})

describe('不在手上（deviceOff）', () => {
  const build = (off: unknown) =>
    session([
      device({
        panels: [panel('x.dev.on', 'dev', { online: true, badge: () => 5, app: (_c, at) => ({ at, title: '線上', blocks: [] }) }), panel('x.dev.me', 'dev', { badge: () => 1 })],
        contributes: { deviceOff: (_c, tab) => (tab === 'dev' ? off : null), notices: () => [{ id: 'n1', app: 'x.dev.on', title: '甲', text: '一', at: 3 }, { id: 'n2', app: 'x.dev.me', title: '乙', text: '二', at: 2 }] },
      }),
      money,
    ], INTO)

  it('online 的灰掉、角標不進總數、通知不列、打不開；其他照常', () => {
    const s = build('拘留中，不在身上')
    const d = deviceViews(s)[0]!
    expect(d.off).toBe('拘留中，不在身上')
    expect(d.apps.map((a) => [a.id, a.off])).toEqual([['tab:cash', undefined], ['x.dev.on', '拘留中，不在身上'], ['x.dev.me', undefined]])
    expect(d.apps[1]!.badge).toBe(5)
    expect(d.badge).toBe(3)
    expect(d.notices.map((n) => n.id)).toEqual(['n2'])
    expect(appView(s, 'x.dev.on', {})).toBeNull()
    expect(appView(s, 'x.dev.me', {})).not.toBeNull()
    expect(deviceTab(s, 'cash')).not.toBeNull()
  })

  it('沒有值、空白、不是文字：照常', () => {
    for (const off of [null, '  ', 3]) {
      const d = deviceViews(build(off))[0]!
      expect(d).not.toHaveProperty('off')
      expect(d.apps.every((a) => !('off' in a))).toBe(true)
      expect(d.notices.map((n) => n.id)).toEqual(['n1', 'n2'])
    }
  })
})

describe('通知（notices）', () => {
  const build = (list: unknown) => session([device({ panels: [panel('x.dev.a', 'dev'), panel('x.dev.m', 'dev', { apps: () => [{ key: 'r', title: '紅' }, { key: 'b', title: '藍' }] })], contributes: { notices: () => list } }), money], INTO)
  const n = (id: string, at: number, app = 'x.dev.a', extra: object = {}) => ({ id, app, title: id, text: '一句', at, ...extra })

  it('依時間新到舊；app 換成圖示 id；同 id 只留一則；找不到 App、欄位不對的略過', () => {
    const s = build([n('old', 1), n('new', 9, 'x.money.book', { to: { page: 'p', id: 'i' } }), n('old', 5), n('plat', 4, 'x.dev.m', { to: { key: 'b' } }), n('lost', 7, 'nope'), { id: 'bad' }, null, n('nan', Number.NaN)])
    expect(deviceViews(s)[0]!.notices).toEqual([
      { id: 'new', app: 'tab:cash', title: 'new', text: '一句', at: 9, to: { page: 'p', id: 'i' } },
      { id: 'plat', app: 'x.dev.m:b', title: 'plat', text: '一句', at: 4, to: { key: 'b' } },
      { id: 'old', app: 'x.dev.a', title: 'old', text: '一句', at: 1 },
    ])
  })

  it('最多 20 則（留新的）；不是陣列時沒有', () => {
    const s = build(Array.from({ length: 25 }, (_, i) => n(`n${i}`, i)))
    const ids = deviceViews(s)[0]!.notices.map((x) => x.id)
    expect(NOTICES_MAX).toBe(20)
    expect(ids).toHaveLength(NOTICES_MAX)
    expect([ids[0], ids.at(-1)]).toEqual(['n24', 'n5'])
    expect(deviceViews(build('x'))[0]!.notices).toEqual([])
  })
})

describe('App 的畫面（appView）', () => {
  const build = (app: (ctx: unknown, at: AppAt) => unknown, extra: Partial<PanelDef> = {}) => session([device({ panels: [panel('x.dev.a', 'dev', { app: any(app), ...extra })] }), money], INTO)
  const pay = (n: number, extra: object = {}) => ({ label: `付 ${n}`, run: 'turn', command: 'x_pay', params: { n }, ...extra })

  it('按鈕灰掉的理由由引擎填（和面板同一個試算）；模組自己寫的理由留著；要玩家先填的不試算；不寫指令的照舊', () => {
    const s = build((_c, at) => ({
      at,
      title: '甲',
      accent: '#0f0f0f',
      bar: [pay(1), pay(99, { run: 'stage' }), pay(99, { disabled: '已經付了' }), { label: '往下', run: 'go', to: { page: 'b' } }, { label: '說', run: 'say', text: '你好' }],
      blocks: [
        { kind: 'chat', with: 'x', rounds: [], open: pay(99), send: { ...pay(99), param: 'text' } },
        { kind: 'rows', rows: [{ id: 'r', title: 'R', button: pay(99, { ask: { param: 'n', label: '多少' } }) }, { id: 'q', title: 'Q', button: pay(99) }] },
        { kind: 'form', id: 'f', fields: [], submit: pay(99) },
        { kind: 'post', card: { id: 'c', buttons: [pay(99)] }, comments: [{ id: 'k', who: '甲', text: '一', reply: pay(99) }] },
      ],
    }))
    const v = appView(s, 'x.dev.a', { page: 'p' })! as any
    expect(v.at).toEqual({ page: 'p' })
    expect(v.bar.map((b: any) => b.disabled)).toEqual([undefined, '不夠', '已經付了', undefined, undefined])
    expect(v.blocks[0].open.disabled).toBe('不夠')
    expect(v.blocks[0].send).not.toHaveProperty('disabled')
    expect(v.blocks[1].rows.map((r: any) => r.button.disabled)).toEqual([undefined, '不夠'])
    expect(v.blocks[2].submit).not.toHaveProperty('disabled')
    expect(v.blocks[3].card.buttons[0].disabled).toBe('不夠')
    expect(v.blocks[3].comments[0].reply.disabled).toBe('不夠')
  })

  it('送的指令沒有載入、不開放給介面、少了 to 或指令 → KernelError（寫錯程式）', () => {
    const bad = (b: object) => () => appView(build((_c, at) => ({ at, title: '甲', blocks: [], bar: [b] })), 'x.dev.a', {})
    expect(bad({ label: '沒有', run: 'turn', command: 'x_nope' })).toThrow(/沒有載入/)
    expect(bad({ label: '移動', run: 'turn', command: 'set_scene' })).toThrow(KernelError)
    expect(bad({ label: '少了', run: 'turn' })).toThrow(KernelError)
    expect(bad({ label: '去哪', run: 'go' })).toThrow(KernelError)
  })

  it('沒有 app 的面板：一塊「把面板的節畫在這裡」；沒有內容、不認得、不是遊戲面板 → null', () => {
    const s = session([device({ panels: [panel('x.dev.a', 'dev'), panel('x.dev.no', 'dev', { when: () => false })] }), money], INTO)
    expect(appView(s, 'x.dev.a', { page: '亂寫' })).toEqual({ at: {}, title: 'x.dev.a', blocks: [{ kind: 'sections', panel: 'x.dev.a' }] })
    for (const id of ['x.dev.no', 'nope', 'x.money.person']) expect(appView(s, id, {}), id).toBeNull()
  })

  it('at 只收文字的 key、page、id；畫面是複本；唯讀（不能擲骰）；accent 不是 #rrggbb 的拿掉', () => {
    let seen: unknown
    const shared = { at: {}, title: '甲', accent: '紅色', blocks: [{ kind: 'text', text: '一' }] }
    const s = build((_c, at) => ((seen = at), shared))
    const v = appView(s, 'x.dev.a', any({ key: 'k', page: 3, id: 'i', other: 1 }))! as any
    expect(seen).toEqual({ key: 'k', id: 'i' })
    expect(v).not.toHaveProperty('accent')
    v.blocks[0].text = '被改了'
    expect(shared.blocks[0]!.text).toBe('一')
    expect(() => appView(build((c: any, at) => ({ at, title: String(c.rng?.int(1, 2) ?? c.dispatch('x_pay')), blocks: [] })), 'x.dev.a', {})).toThrow()
  })
})

describe('聯絡人頁（contactView）', () => {
  const m = device({
    panels: [
      panel('x.dev.a', 'dev', { online: true }),
      panel('x.dev.talk', 'dev', { scope: 'person', title: '往來', icon: 'mail', jump: (_c, who) => ({ app: 'x.dev.a', to: { page: 'chat', id: who }, label: '寫信' }) }),
      panel('x.dev.side', undefined, { scope: 'person' }),
    ],
    contributes: { deviceOff: (c) => ((c.slice<any>('x.dev') ?? {}).off as string) ?? null },
  })

  it('名字、一行簡介、放在裝置裡的人物面板；有 jump 的變成按鈕；側欄的面板不列', () => {
    const s = session([m, money], INTO)
    const who = NPC(s)
    const v = contactView(s, who)!
    expect(v).toMatchObject({ id: who, name: s.kernel.personLabel(moduleCtx(s), who) })
    expect(v.text).toBeTruthy()
    expect(v.text).not.toContain('\n')
    expect(v.panels.map((p) => p.id)).toEqual(['x.money.person'])
    expect(v.buttons).toEqual([{ id: 'x.dev.talk', label: '寫信', icon: 'mail', app: 'x.dev.a', to: { page: 'chat', id: who } }])
    any(s.state.modules)['x.dev'] = { off: '不在身上' }
    expect(contactView(s, who)!.buttons[0]!.disabled).toBe('不在身上')
  })

  it('jump 沒有值：照舊是面板；主角、不認得的、移除過的人 → null', () => {
    const none = device({ panels: [panel('x.dev.talk', 'dev', { scope: 'person', jump: () => null }), panel('x.dev.lost', 'dev', { scope: 'person', jump: () => ({ app: 'nope', to: {} }) })] })
    const s = session([none])
    const who = NPC(s)
    expect(contactView(s, who)).toMatchObject({ buttons: [] })
    expect(contactView(s, who)!.panels.map((p) => p.id)).toEqual(['x.dev.talk', 'x.dev.lost'])
    for (const id of ['pc', 'nobody', '']) expect(contactView(s, id), id).toBeNull()
    s.state.npcs[who] = { ...(s.state.npcs[who] ?? { id: who, name: '甲', age: 30, description: '', facts: [], origin: 'world' as const }), removed: true }
    expect(contactView(s, who)).toBeNull()
  })
})

describe('認舊正文裡的名字（core.people.names）', () => {
  it('現在的名字、其他稱呼、世界包寫的、玩家改名之前的；不重複；不認得的人是空的', () => {
    const { session: s } = testSession(REPLIES, [])
    const names = (id: string) => any(moduleCtx(s)).query('core.people.names', id)
    const who = NPC(s)
    const old = s.state.npcs[who]?.name ?? s.world.characters[who]!.name
    expect(names(who)).toContain(old)
    expect(runInstant(s, { type: 'edit_person', params: { npcId: who, name: '新名字', aliases: '小新、阿新' } }).ok).toBe(true)
    expect(names(who)).toEqual(expect.arrayContaining([old, '新名字', '小新', '阿新']))
    expect(new Set(names(who)).size).toBe(names(who).length)
    // 改名之前的對話照樣認得出是他說的
    expect(chatLines(`${old}：在嗎`, names(who))).toEqual([{ who: 'them', text: '在嗎' }])
    expect(names('nobody')).toEqual([])
  })
})

describe('一行一行的對話（chatLines）', () => {
  const N = ['林曼', '曼姐']
  const them = (text: string) => ({ who: 'them', text })
  const note = (text: string) => ({ who: 'note', text })
  it.each([
    ['全形冒號', '林曼：到了嗎', [them('到了嗎')]],
    ['半形冒號與空白', ' 林曼 : 到了嗎 ', [them('到了嗎')]],
    ['粗體在名字', '**林曼**：到了嗎', [them('到了嗎')]],
    ['粗體包住冒號', '**林曼：** 到了嗎', [them('到了嗎')]],
    ['粗體包住整行', '**林曼：到了嗎**', [them('到了嗎')]],
    ['內容裡的粗體留著', '林曼：**一定**要來', [them('**一定**要來')]],
    ['別的稱呼', '曼姐：到了嗎\n林曼：回我', [them('到了嗎'), them('回我')]],
    ['內容裡有冒號', '林曼：地址：和平路 3 號', [them('地址：和平路 3 號')]],
    ['中間夾一行旁白', '林曼：在嗎\n過了十分鐘。\n\n林曼：算了', [them('在嗎'), note('過了十分鐘。'), them('算了')]],
    ['別人的名字是旁白', '林曼：在嗎\n阿Ken：我也在', [them('在嗎'), note('阿Ken：我也在')]],
    ['只有已讀', '（已讀）', [note('（已讀）')]],
    ['半形括號', '林曼：好\n(已讀)', [them('好'), note('(已讀)')]],
    ['沒有寫名字', '到了嗎\n（已讀）\n回我', [them('到了嗎'), note('（已讀）'), them('回我')]],
    ['名字後面沒有內容', '林曼：\n林曼：在嗎', [them('在嗎')]],
    ['空字串', '', []],
    ['只有空行', ' \n\n', []],
  ])('%s', (_name, body, want) => {
    expect(chatLines(body, N)).toEqual(want)
  })

  it('沒有名字清單時全部是對方的', () => {
    expect(chatLines('你好\n在嗎', [])).toEqual([them('你好'), them('在嗎')])
    expect(chatLines('你好', [' '])).toEqual([them('你好')])
  })

  it('串流到一半的最後一行：還看不出是誰說的先不畫；括號先當灰字；寫完就和整段的結果相同', () => {
    const live = (t: string) => chatLines(t, N, true)
    for (const t of ['林', '林曼', '**林', '**林曼**', '林曼：', '曼']) expect(live(`林曼：在嗎\n${t}`), t).toEqual([them('在嗎')])
    expect(live('林')).toEqual([])
    expect(live('林曼：到')).toEqual([them('到')])
    expect(live('林曼：好\n（已')).toEqual([them('好'), note('（已')])
    const whole = '林曼：在嗎\n過了十分鐘。\n林曼：算了'
    expect(live(`${whole}\n`)).toEqual(chatLines(whole, N))
    // 沒有在串流時，和名字開頭一樣的字照樣是內容
    expect(chatLines('林', N)).toEqual([them('林')])
  })
})

describe('測試模組「信匣」（mailboxFixture）', () => {
  const start = (narration: any = '（正文）') => testSession({ ...REPLIES, narration }, ALL_FIXTURE_MODULES)
  const mail = (s: Session) => deviceViews(s).find((d) => d.tab.id === 'mailbox')!
  const letters = `${MAILBOX_FIXTURE_ID}.letters`
  const chat = (s: Session, id = 'office') => (appView(s, letters, { page: 'letter', id })!.blocks[0] as Extract<AppView['blocks'][number], { kind: 'chat' }>)

  it('桌面：信、兩個封印、委託板、布告欄；側欄沒有這兩頁；一則通知指到那封信', () => {
    const { session: s } = start()
    expect(ALL_FIXTURE_MODULES).toContain(mailboxFixture)
    expect(mail(s).apps.map((a) => a.id)).toEqual([letters, 'tab:board', `${MAILBOX_FIXTURE_ID}.seals:red`, `${MAILBOX_FIXTURE_ID}.seals:blue`, 'test.board.wall'])
    expect(statusTabs(s).map((t) => t.tab.id)).not.toEqual(expect.arrayContaining(['mailbox']))
    expect(statusTabs(s).map((t) => t.tab.id)).not.toContain('board')
    expect(mail(s).notices).toMatchObject([{ app: letters, title: '委託所', to: { page: 'letter', id: 'office' } }])
    expect(mail(s).badge).toBe(1)
    expect(appView(s, letters, {})!.blocks[0]).toMatchObject({ kind: 'rows', rows: [{ id: 'office', title: '委託所', badge: 1, open: { page: 'letter', id: 'office' } }] })
  })

  it('寄信（立刻跑一輪）：自己的一句與對方的幾行；重生成換掉、切回來是原來的、倒回就沒了、存讀檔還在', async () => {
    let n = 0
    const { session: s, fake } = start(() => (n++ === 0 ? '委託所：收到了\n委託所：三天內回覆\n（已讀）' : '委託所：不收'))
    const send = chat(s).send!
    expect(send).toMatchObject({ run: 'turn', param: 'text' })
    const t0 = s.state.turn
    const first0 = mail(s).notices
    await runStaged(s, '', [{ label: send.label, command: { type: send.command!, params: { ...send.params, [send.param]: '請問還收委託嗎' } } }])
    // 帶的話就是這一輪的輸入（INV-73）
    expect(fake.calls.find((c) => c.task === 'narration')!.user).toContain('請問還收委託嗎')
    const first = [{ who: 'them', text: '收到了' }, { who: 'them', text: '三天內回覆' }, { who: 'note', text: '（已讀）' }]
    expect(chat(s).rounds).toMatchObject([{ turn: t0 + 1, me: '請問還收委託嗎', lines: first }])
    expect(mail(s).notices).toEqual([])
    expect(mail(s)).not.toHaveProperty('badge')
    await regenerateTurn(s)
    expect(chat(s).rounds).toMatchObject([{ me: '請問還收委託嗎', lines: [{ who: 'them', text: '不收' }] }])
    switchVersion(s, turnVersions(s)[0]!.versionId)
    expect(chat(s).rounds[0]!.lines).toEqual(first)
    expect(chat(saveAndLoad(s)).rounds[0]!.lines).toEqual(first)
    rewindTurn(s)
    expect(chat(s).rounds).toEqual([])
    // 倒回之後通知跟著回來，而且是同一則
    expect(mail(s).notices).toEqual(first0)
  })

  it('委託板的按鈕排進下一輪；把信匣留在家裡：信與通知停掉、委託板照看', async () => {
    const { session: s } = start()
    const btn = (label: string) => deviceTab(s, 'board')!.panels.flatMap((p) => p.sections.flatMap((x) => x.rows.flatMap((r) => r.buttons ?? []))).find((b) => b.label === label)!
    await runStaged(s, '', [{ label: '接下', command: btn('接下').command }])
    expect(btn('接下').disabled).toBe('已經接下了')
    await runStaged(s, '', [{ label: '留在家裡', command: btn('留在家裡').command }])
    expect((s.state.modules[MAILBOX_FIXTURE_ID] as MailboxFixtureState).away).toBe(true)
    expect(mail(s).off).toBe('信匣留在家裡')
    expect(mail(s).apps.find((a) => a.id === letters)!.off).toBe('信匣留在家裡')
    expect(mail(s).notices).toEqual([])
    expect(btn('拿回來').disabled).toBeUndefined()
  })

  it('聯絡人頁有「寫信」；全部的指令只開放給介面，給 AI 的指令說明沒有它們', () => {
    const { session: s } = start()
    expect(contactView(s, NPC(s))!.buttons).toMatchObject([{ label: '寫信', app: letters, to: { page: 'letter', id: NPC(s) } }])
    for (const src of ['intent', 'extraction', 'narrative', 'director'] as const) for (const c of mailboxFixture.commands ?? []) expect(s.kernel.describe(any(src))).not.toContain(c.type)
  })
})

describe('題材模組（還沒有搬進裝置）', () => {
  it('每一個模組宣告的分頁都通過檢查', () => {
    expect(() => new Kernel([...CORE_MODULES, ...Object.values(COMMON_MODULES)])).not.toThrow()
  })
})
