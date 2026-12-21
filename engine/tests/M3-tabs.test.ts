// 狀態欄與面板的分頁（ADR 0035，INV-52）：模組宣告分頁、群組與面板指定分頁、世界包覆蓋（改名、改順序、加分頁、改放），
// Kernel.tabs / status / panels 帶出分頁，pipeline 的 statusTabs / personTabs 依分頁整理；世界包分頁設定的清理與合併。

import { describe, expect, it } from 'vitest'
import { DEFAULT_TAB_ID, Kernel, KernelError } from '../src/kernel/kernel'
import type { GameModule, PanelDef, StatusGroup } from '../src/kernel/types'
import { COMMON_MODULES } from '../src/modules/common'
import { CORE_MODULES } from '../src/modules/core'
import { availablePanels, personTabs, statusTabs } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { exportWorldPack, mergePacks, mergeTabLayouts, sanitizeWorldPack } from '../src/world/pack'
import type { TabLayout, World } from '../src/world/types'
import { dataPath, readJson, saveAndLoad, testSession } from './helpers'

const NONE = '{"commands":[]}'
const REPLIES = { intent: NONE, narration: '（正文）', extraction: '{}' }
const any = (x: unknown) => x as any
const mod = (m: Partial<GameModule> & { id: string }): GameModule => ({ name: m.id, tier: 'common', initState: () => ({}), ...m })
const group = (id: string, tab?: string, extra: Partial<StatusGroup> = {}): StatusGroup => ({ id, title: id, ...(tab ? { tab } : {}), render: () => [{ text: id }], ...extra })
const panel = (id: string, tab?: string, extra: Partial<PanelDef> = {}): PanelDef => ({ id, title: id, ...(tab ? { tab } : {}), render: () => [{ id: 's', rows: [{ id: 'r', text: id }] }], ...extra })

/** 兩個互不認識的模組：a 宣告 alpha、beta，b 也宣告 beta（名稱不同，以先載入的為準） */
const modA = mod({
  id: 'x.a',
  tabs: [
    { id: 'alpha', title: '甲', icon: 'heart', order: 20 },
    { id: 'beta', title: '乙', order: 10 },
  ],
  status: [group('g.alpha', 'alpha'), group('g.plain')],
  panels: [panel('p.alpha', 'alpha'), panel('p.person', 'beta', { scope: 'person' })],
})
const modB = mod({
  id: 'x.b',
  tabs: [{ id: 'beta', title: '乙乙', order: 99 }],
  status: [group('g.beta', 'beta')],
  panels: [panel('p.beta', 'beta')],
})

const session = (modules: GameModule[], tabs?: TabLayout) => testSession(REPLIES, modules, tabs ? { world: (w: World) => ({ ...w, tabs }) } : {}).session
const tabOfGroup = (s: Session, id: string) => s.kernel.status(moduleCtx(s)).find((g) => g.id === id)?.tab
const tabOfPanel = (s: Session, id: string, scope: 'game' | 'person' = 'game', subject?: string) => availablePanels(s, scope, subject).find((p) => p.id === id)?.tab

describe('模組宣告與指定', () => {
  it('分頁清單：模組宣告的依 order（同 order 照宣告順序）；同 id 以先載入的為準；預設分頁由 kernel 宣告、排最後', () => {
    const s = session([modA, modB])
    const tabs = s.kernel.tabs(s.world)
    expect(tabs.map((t) => t.id)).toEqual(['beta', 'alpha', DEFAULT_TAB_ID])
    expect(tabs[0]).toEqual({ id: 'beta', title: '乙', order: 10 })
    expect(tabs[1]).toEqual({ id: 'alpha', title: '甲', icon: 'heart', order: 20 })
    expect(tabs.at(-1)).toMatchObject({ id: 'other', title: '其他', order: 1000 })
    // 回傳複本
    tabs[0]!.title = '被改了'
    expect(s.kernel.tabs(s.world)[0]!.title).toBe('乙')
  })

  it('INV-52：狀態欄群組與面板（game、person）帶 tab；沒有指定的放預設分頁', () => {
    const s = session([modA, modB])
    expect(tabOfGroup(s, 'g.alpha')).toBe('alpha')
    expect(tabOfGroup(s, 'g.beta')).toBe('beta')
    expect(tabOfGroup(s, 'g.plain')).toBe(DEFAULT_TAB_ID)
    expect(tabOfPanel(s, 'p.alpha')).toBe('alpha')
    expect(tabOfPanel(s, 'p.beta')).toBe('beta')
    expect(tabOfPanel(s, 'p.person', 'person', 'pc')).toBe('beta')
    // 核心模組的群組（行事曆）沒有指定 → 預設分頁
    expect(tabOfGroup(s, 'calendar')).toBe(DEFAULT_TAB_ID)
  })

  it('建立 kernel 時的檢查：群組或面板指到沒有模組宣告的分頁、分頁沒有 id 或名稱 → KernelError', () => {
    expect(() => new Kernel([...CORE_MODULES, mod({ id: 'x.a', status: [group('g', 'nope')] })])).toThrow(/分頁「nope」沒有模組宣告/)
    expect(() => new Kernel([...CORE_MODULES, mod({ id: 'x.a', panels: [panel('p', 'nope')] })])).toThrow(/分頁「nope」沒有模組宣告/)
    expect(() => new Kernel([...CORE_MODULES, mod({ id: 'x.a', tabs: [{ id: '', title: '空' }] })])).toThrow(KernelError)
    expect(() => new Kernel([...CORE_MODULES, mod({ id: 'x.a', tabs: [{ id: 'x', title: ' ' }] })])).toThrow(KernelError)
    // 別的模組宣告的也算（但建議自己宣告一份）
    expect(() => new Kernel([...CORE_MODULES, modA, mod({ id: 'x.c', status: [group('g.c', 'alpha')] })])).not.toThrow()
    // 預設分頁不用宣告
    expect(() => new Kernel([...CORE_MODULES, mod({ id: 'x.d', status: [group('g.d', DEFAULT_TAB_ID)] })])).not.toThrow()
  })
})

describe('世界包覆蓋', () => {
  it('defs：同 id 逐欄覆蓋（沒寫的欄位照模組的）、新的 id 接在後面；預設分頁也能改名、改順序', () => {
    const s = session([modA, modB], {
      defs: [
        { id: 'alpha', title: '甲甲' },
        { id: 'gamma', title: '丙', order: 15 },
        { id: DEFAULT_TAB_ID, title: '一般', order: 0 },
      ],
    })
    const tabs = s.kernel.tabs(s.world)
    expect(tabs.map((t) => t.id)).toEqual([DEFAULT_TAB_ID, 'beta', 'gamma', 'alpha'])
    expect(tabs.find((t) => t.id === 'alpha')).toEqual({ id: 'alpha', title: '甲甲', icon: 'heart', order: 20 })
    expect(tabs[0]).toMatchObject({ title: '一般', icon: 'more', order: 0 })
  })

  it('assign：把群組與面板改放到別頁（模組的或世界包新加的分頁）；同 id 的群組與面板一起改', () => {
    const shared = mod({ id: 'x.s', status: [group('same')], panels: [panel('same')] })
    const s = session([modA, modB, shared], {
      defs: [{ id: 'gamma', title: '丙' }],
      assign: { 'g.alpha': 'beta', 'p.alpha': 'gamma', 'p.person': 'alpha', same: 'alpha' },
    })
    expect(tabOfGroup(s, 'g.alpha')).toBe('beta')
    expect(tabOfPanel(s, 'p.alpha')).toBe('gamma')
    expect(tabOfPanel(s, 'p.person', 'person', 'pc')).toBe('alpha')
    expect(tabOfGroup(s, 'same')).toBe('alpha')
    expect(tabOfPanel(s, 'same')).toBe('alpha')
    expect(s.kernel.dataProblems(s.world)).toEqual([])
  })

  it('INV-52：assign 指到不存在的分頁：不改（照模組的）；指到沒有載入的群組或面板：沒有作用；兩者都由 dataProblems 回報', () => {
    const s = session([modA, modB], { assign: { 'g.alpha': 'nope', 'g.ghost': 'beta' } })
    expect(tabOfGroup(s, 'g.alpha')).toBe('alpha')
    const problems = s.kernel.dataProblems(s.world)
    expect(problems).toEqual([
      { module: 'kernel', problem: '分頁的指定：「g.alpha」要放的分頁「nope」不存在' },
      { module: 'kernel', problem: '分頁的指定：沒有「g.ghost」這個狀態欄群組或面板' },
    ])
  })

  it('World 字面值沒有 tabs、或 tabs 的定義不合格（沒經過清理）：照模組的，不丟錯', () => {
    const s = session([modA, modB], { defs: [any({ id: 'alpha' }), any(null), any({ title: '沒有 id' })], assign: any({ 'g.alpha': 3 }) })
    expect(s.kernel.tabs(s.world).find((t) => t.id === 'alpha')?.title).toBe('甲')
    expect(tabOfGroup(s, 'g.alpha')).toBe('alpha')
    const plain = session([modA])
    delete any(plain.world).tabs
    expect(plain.kernel.tabs(plain.world).map((t) => t.id)).toEqual(['beta', 'alpha', DEFAULT_TAB_ID])
  })
})

describe('pipeline：statusTabs、personTabs', () => {
  it('INV-52：statusTabs：群組、遊戲面板、主角的人物頁面板依分頁整理；依分頁順序；三樣都沒有的分頁不列', () => {
    const empty = mod({ id: 'x.e', tabs: [{ id: 'empty', title: '空', order: 1 }] })
    const s = session([modA, modB, empty])
    const tabs = statusTabs(s)
    expect(tabs.map((t) => t.tab.id)).toEqual(['beta', 'alpha', DEFAULT_TAB_ID])
    const beta = tabs[0]!
    expect(beta.groups.map((g) => g.id)).toEqual(['g.beta'])
    expect(beta.panels.map((p) => p.id)).toEqual(['p.beta'])
    expect(beta.person.map((p) => p.id)).toEqual(['p.person'])
    const alpha = tabs[1]!
    expect(alpha.groups.map((g) => g.id)).toEqual(['g.alpha'])
    expect(alpha.panels.map((p) => p.id)).toEqual(['p.alpha'])
    expect(alpha.person).toEqual([])
    expect(tabs[2]!.groups.map((g) => g.id)).toContain('g.plain')
    // 每一項都在恰好一頁
    const all = tabs.flatMap((t) => [...t.groups, ...t.panels, ...t.person].map((x) => x.id))
    expect(new Set(all).size).toBe(all.length)
  })

  it('personTabs：人物頁面板依分頁整理；沒有面板的分頁不列；render 回傳空的面板不算', () => {
    const pcOnly = mod({ id: 'x.pc', panels: [panel('p.pc', 'alpha', { scope: 'person', render: (_ctx, subject) => (subject === 'pc' ? [{ id: 's', rows: [{ id: 'r', text: 'pc' }] }] : null) })] })
    const s = session([modA, modB, pcOnly])
    expect(personTabs(s, 'pc').map((t) => [t.tab.id, t.panels.map((p) => p.id)])).toEqual([
      ['beta', ['p.person']],
      ['alpha', ['p.pc']],
    ])
    expect(personTabs(s, 'roommate_zhou').map((t) => t.tab.id)).toEqual(['beta'])
  })

  it('INV-52：只讀：算分頁不改狀態；存讀檔後分頁一樣', () => {
    const s = session([modA, modB])
    const before = JSON.stringify(s.state)
    statusTabs(s)
    personTabs(s, 'pc')
    expect(JSON.stringify(s.state)).toBe(before)
    expect(statusTabs(saveAndLoad(s))).toEqual(statusTabs(s))
  })
})

describe('M3 的五個題材模組（魔都迷途的世界包）', () => {
  const LIFE = ['body', 'economy', 'inventory', 'wardrobe', 'relations'].map((id) => COMMON_MODULES[id]!)

  it('分類：經濟、角色狀態、衣著、物品、經歷、人際；沒有分類的核心群組在「其他」', () => {
    const s = session(LIFE)
    const titles = Object.fromEntries(s.kernel.tabs(s.world).map((t) => [t.id, t.title]))
    expect(titles).toMatchObject({ condition: '角色狀態', money: '經濟', clothing: '衣著', items: '物品', history: '經歷', social: '人際', other: '其他' })
    expect(s.kernel.tabs(s.world).map((t) => t.id)).toEqual(['condition', 'money', 'clothing', 'items', 'history', 'social', 'other'])
    expect(tabOfGroup(s, 'body')).toBe('condition')
    expect(tabOfGroup(s, 'economy')).toBe('money')
    expect(tabOfGroup(s, 'wardrobe')).toBe('clothing')
    expect(tabOfPanel(s, 'economy.finance')).toBe('money')
    expect(tabOfPanel(s, 'wardrobe.closet')).toBe('clothing')
    expect(tabOfPanel(s, 'inventory.items')).toBe('items')
    expect(tabOfPanel(s, 'body.person', 'person', 'pc')).toBe('condition')
    expect(tabOfPanel(s, 'body.experiences', 'person', 'pc')).toBe('history')
    expect(tabOfPanel(s, 'relations.person', 'person', 'roommate_zhou')).toBe('social')
    expect(tabOfGroup(s, 'calendar')).toBe(DEFAULT_TAB_ID)
  })

  it('狀態欄的分頁：經歷頁有主角的經歷時間軸；物品頁有物品面板；世界包可以把物品放到衣著', () => {
    const s = session(LIFE)
    const byId = Object.fromEntries(statusTabs(s).map((t) => [t.tab.id, t]))
    expect(byId.condition!.groups.map((g) => g.id)).toEqual(['body'])
    expect(byId.condition!.person.map((p) => p.id)).toEqual(['body.person'])
    expect(byId.money!.panels.map((p) => p.id)).toEqual(['economy.finance'])
    expect(byId.clothing!.panels.map((p) => p.id)).toEqual(['wardrobe.closet'])
    expect(byId.items!.panels.map((p) => p.id)).toEqual(['inventory.items'])
    expect(byId.history!.person.map((p) => p.id)).toEqual(['body.experiences'])

    const merged = session(LIFE, { assign: { 'inventory.items': 'clothing' } })
    const tabs = statusTabs(merged)
    expect(tabs.map((t) => t.tab.id)).not.toContain('items')
    expect(tabs.find((t) => t.tab.id === 'clothing')!.panels.map((p) => p.id)).toEqual(['wardrobe.closet', 'inventory.items'])
    expect(merged.kernel.dataProblems(merged.world)).toEqual([])
  })
})

describe('世界包的分頁設定：清理、合併、匯出', () => {
  // 魔都迷途的 base.json 自己有 tabs（M6：shop.online → phone）；這裡測「沒有 tabs 的包」，先拿掉
  const base = () => {
    const b = readJson(dataPath('base.json'))
    delete b.tabs
    return b
  }

  it('清理：不合格的定義與指定丟掉並記問題；合格的留下（id、名稱去掉前後空白；icon、order 合格才留；同 id 逐欄合併）', () => {
    const { pack, problems } = sanitizeWorldPack({
      ...base(),
      tabs: {
        defs: [{ id: ' a ', title: ' 甲 ', icon: 'heart', order: 5 }, { id: 'b', title: '乙', icon: 3, order: 'x' }, { id: 'c' }, 'nope', { id: 'a', title: '甲二' }],
        assign: { 'g.x': 'a', 'g.y': 3, 'g.z': ' ' },
      },
    })
    expect(pack.tabs).toEqual({ defs: [{ id: 'a', title: '甲二', icon: 'heart', order: 5 }, { id: 'b', title: '乙' }], assign: { 'g.x': 'a' } })
    expect(problems.map((p) => p.where)).toEqual(['tabs.defs[2]', 'tabs.defs[3]', 'tabs.assign.g.y', 'tabs.assign.g.z'])
    expect(sanitizeWorldPack({ ...base(), tabs: [] }).problems.map((p) => p.where)).toEqual(['tabs'])
    expect(sanitizeWorldPack({ ...base(), tabs: { defs: {}, assign: [] } }).problems.map((p) => p.where)).toEqual(['tabs.defs', 'tabs.assign'])
    expect(sanitizeWorldPack(base()).pack.tabs).toBeUndefined()
  })

  it('合併：所有包依序；defs 依 id 逐欄覆蓋（位置照第一次出現）、新的接在後面；assign 逐鍵取代；不改輸入', () => {
    const a: TabLayout = { defs: [{ id: 'x', title: 'X', order: 1 }, { id: 'y', title: 'Y' }], assign: { g: 'x', h: 'y' } }
    const b: TabLayout = { defs: [{ id: 'x', title: 'X2' }, { id: 'z', title: 'Z' }], assign: { g: 'z' } }
    const before = JSON.stringify([a, b])
    expect(mergeTabLayouts([a, undefined, b])).toEqual({
      defs: [{ id: 'x', title: 'X2', order: 1 }, { id: 'y', title: 'Y' }, { id: 'z', title: 'Z' }],
      assign: { g: 'z', h: 'y' },
    })
    expect(JSON.stringify([a, b])).toBe(before)
    const p1 = sanitizeWorldPack({ ...base(), tabs: a }).pack
    const p2 = sanitizeWorldPack({ ...base(), kind: 'addon', tabs: b }).pack
    expect(mergePacks([p1, p2]).tabs).toEqual(mergeTabLayouts([a, b]))
    expect(mergePacks([sanitizeWorldPack(base()).pack]).tabs).toEqual({ defs: [], assign: {} })
  })

  it('匯出再讀回來相同', () => {
    const { pack } = sanitizeWorldPack({ ...base(), tabs: { defs: [{ id: 'a', title: '甲', order: 3 }], assign: { 'g.x': 'a' } } })
    expect(sanitizeWorldPack(JSON.parse(exportWorldPack(pack))).pack.tabs).toEqual(pack.tabs)
  })
})
