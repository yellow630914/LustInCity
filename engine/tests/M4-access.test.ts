// M4-access 的驗收測試（dev/work/M4-access.md；04 章 §4；ADR 0039 §2–4）。
// 測試自己帶資料（a_ 開頭的地點、world.modules.access、測試的門禁卡），不依賴四季國際中心的資料。
import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { inventoryModule } from '../src/modules/common/inventory'
import { relationsModule } from '../src/modules/common/relations'
import { undoChange } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { allEvents } from '../src/pipeline/timeline'
import { resolveCommands } from '../src/pipeline/resolve'
import { runTurn, type CommandInput } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { accessModule } from '../src/modules/common/access'
import { mapView, runTravel } from '../src/pipeline/map'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any

/**
 *   a_lobby ──電梯 2── a_f5（住宅區 a_res 的五樓）── 1 ── a_501
 *      ├──電梯 2── a_res（住宅區）
 *      └──電梯 3── a_top（頂樓區）
 */
const PLACES = [
  { id: 'a_lobby', name: '門禁測試大堂', description: '大堂', level: 1, links: [{ to: 'a_f5', minutes: 2, via: '電梯' }, { to: 'a_res', minutes: 2, via: '電梯' }, { to: 'a_top', minutes: 3, via: '電梯' }] },
  { id: 'a_res', name: '門禁測試住宅區', description: '住宅區', level: 5 },
  { id: 'a_f5', name: '門禁測試五樓', description: '五樓', parentId: 'a_res', level: 5, links: [{ to: 'a_res', minutes: 1 }] },
  { id: 'a_501', name: '五樓的測試房間', description: '501', parentId: 'a_f5', links: [{ to: 'a_f5', minutes: 1 }] },
  { id: 'a_top', name: '門禁測試頂樓', description: '頂樓區', level: 30 },
]

const DENIED_RES = '住宅區要刷住戶卡'
const DENIED_TOP = '進不去頂樓：沒有門禁卡'

const ACCESS = {
  levels: [
    { id: 'resident', name: '住宅區', order: 1, denied: DENIED_RES },
    { id: 'top', name: '頂樓', order: 2 },
  ],
  places: { a_res: 'resident', a_top: 'top' },
  holders: { roommate_zhou: ['resident'] },
  escort: { minAffinity: 0 },
}

const CARDS = [
  { id: 'test_card_res', name: '測試住戶卡', description: '住宅區的卡', components: { access: { grants: ['resident'] } } },
  { id: 'test_card_top', name: '測試頂樓卡', description: '頂樓的卡', components: { access: { grants: ['top', 'resident'] } } },
]

interface Opts {
  start?: string
  /** 開局的卡：[目錄 id, 容器] */
  cards?: [string, string][]
  /** 開局的容器（地點專屬的容器） */
  containers?: { id: string; name: string; location?: string }[]
  access?: Record<string, unknown>
  modules?: GameModule[]
}

function stage(o: Opts = {}) {
  const next: { intent: unknown[]; extraction: Record<string, unknown> } = { intent: [], extraction: {} }
  const world = (w: World): World => {
    const x = any(w)
    const inv = x.modules.inventory ?? {}
    const startInv = x.start.modules?.inventory ?? {}
    return any({
      ...x,
      locations: { ...x.locations, ...Object.fromEntries(PLACES.map((p) => [p.id, p])) },
      modules: { ...x.modules, inventory: { ...inv, items: [...(inv.items ?? []), ...CARDS] }, access: { ...ACCESS, ...(o.access ?? {}) } },
      start: {
        ...x.start,
        locationId: o.start ?? 'a_lobby',
        modules: {
          ...x.start.modules,
          inventory: { ...startInv, containers: [...(startInv.containers ?? []), ...(o.containers ?? [])], items: [...(startInv.items ?? []), ...(o.cards ?? []).map(([def, container], i) => ({ id: `it_card${i}`, def, container }))] },
        },
      },
    })
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她試著過去。',
      extraction: () => {
        const out = JSON.stringify({ narrativeLine: '試著過去', facts: [], commands: [], ...next.extraction })
        next.extraction = {}
        return out
      },
    },
    [inventoryModule, accessModule as GameModule, ...(o.modules ?? [])],
    { world },
  )
  const play = (intent: unknown[] = [], extraction: Record<string, unknown> = {}, input = '繼續') => {
    next.intent = [...intent]
    next.extraction = extraction
    return runTurn(s, input)
  }
  const ui = (commands: CommandInput[], input = '按下按鈕') => runTurn(s, input, { commands, intent: false })
  return { s, fake, play, ui }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const line = (s: Session, reason: string) => s.kernel.rejectionText('move', reason)
const go = (to: string, extra: Record<string, unknown> = {}) => [{ type: 'move', params: { to, ...extra } }]

describe('access：沒有卡', () => {
  it('意圖解析與介面的移動都被擋；理由是資料的 denied，沒有時用預設句；狀態不變', async () => {
    const { s, play, ui } = stage()
    const before = s.state.locationId
    const r = await play(go('a_f5'), {}, '上五樓')
    expect(r.rejected).toContain(line(s, DENIED_RES))
    expect(s.state.locationId).toBe(before)
    const r2 = await ui(go('a_f5'))
    expect(r2.rejected).toContain(line(s, DENIED_RES))
    const r3 = await play(go('a_top'))
    expect(r3.rejected).toContain(line(s, DENIED_TOP))
    expect(s.state.locationId).toBe(before)
  })

  it('萃取記錄的到達不擋（正文寫了就照記）', async () => {
    const { s, play } = stage()
    await play([], { scene: { location: 'a_f5' } }, '被人帶上五樓')
    expect(s.state.locationId).toBe('a_f5')
  })

  it('系統來源的移動與玩家指令引起的後續移動不擋（同 hours.move）', () => {
    const move = { type: 'move', params: { to: 'a_f5' }, tier: 2 as const }
    const a = stage()
    expect(resolveCommands(a.s, [{ ...move, id: 'system.move.1', source: 'system' }] as any).rejected).toEqual([])
    expect(a.s.state.locationId).toBe('a_f5')
    const b = stage()
    expect(resolveCommands(b.s, [{ ...move, id: 'ui.move.1', source: 'ui', parentCommandId: 'ui.parent' }] as any).rejected).toEqual([])
    const c = stage()
    expect(resolveCommands(c.s, [{ ...move, id: 'ui.move.2', source: 'ui' }] as any).rejected).toContain(line(c.s, DENIED_RES))
  })

  it('從區裡面走：同一區不檢查、離開不檢查', async () => {
    const { s, play } = stage({ start: 'a_f5' })
    const r = await play(go('a_501'))
    expect(r.rejected).toEqual([])
    expect(s.state.locationId).toBe('a_501')
    const r2 = await play(go('a_lobby'))
    expect(r2.rejected).toEqual([])
    expect(s.state.locationId).toBe('a_lobby')
  })
})

describe('access：門禁卡是物品', () => {
  it('隨身的卡：通過；只授權住宅區的卡進不了頂樓', async () => {
    const { s, play } = stage({ cards: [['test_card_res', 'carried']] })
    expect(q(s, 'access.credentials')).toEqual([{ item: 'it_card0', name: '測試住戶卡', grants: ['resident'] }])
    const r = await play(go('a_501'))
    expect(r.rejected).toEqual([])
    expect(s.state.locationId).toBe('a_501')
    const r2 = await play(go('a_top'))
    expect(r2.rejected).toContain(line(s, DENIED_TOP))
  })

  it('卡不在身邊（放在別的地點的容器）：不算', async () => {
    const { s, play } = stage({ cards: [['test_card_res', 'home_closet']] })
    expect(q(s, 'access.credentials')).toEqual([])
    const r = await play(go('a_f5'))
    expect(r.rejected).toContain(line(s, DENIED_RES))
  })

  it('卡放在原地點的容器：走之前拿得到、通過；護送不重複記', async () => {
    const { s, play } = stage({ containers: [{ id: 'lobby_box', name: '大堂的置物櫃', location: 'a_lobby' }], cards: [['test_card_res', 'lobby_box']] })
    expect(q(s, 'access.credentials')).toHaveLength(1)
    const r = await play(go('a_f5', { with: ['周以寧'] }))
    expect(r.rejected).toEqual([])
    expect(s.state.locationId).toBe('a_f5')
    expect(allEvents(s).filter((e) => e.type === 'escorted')).toEqual([])
  })

  it('沿層級繼承：敘事新建、掛在五樓底下的地點也要卡', async () => {
    const { s, play } = stage()
    await play([], { commands: [{ type: 'create_location', params: { name: '五樓的儲藏室', description: '沒有門牌', parentId: 'a_f5', minutes: 3 } }] })
    const made = q(s, 'core.space.places').find((p: any) => p.name === '五樓的儲藏室')
    expect(q(s, 'access.levelOf', made.id)).toBe('resident')
    const r = await play(go(made.id))
    expect(r.rejected).toContain(line(s, DENIED_RES))
  })
})

describe('access：被帶進去（護送）', () => {
  it('同行的人是持有者：通過、記下被誰帶進去', async () => {
    const { s, play } = stage()
    const r = await play(go('a_f5', { with: ['周以寧'] }), {}, '和周以寧一起上樓')
    expect(r.rejected).toEqual([])
    expect(s.state.locationId).toBe('a_f5')
    const ev = allEvents(s).filter((e) => e.type === 'escorted').at(-1)!
    expect(any(ev.payload)).toEqual({ by: 'roommate_zhou', level: 'resident', place: 'a_f5' })
    expect([...r.brief.facts].join('\n')).toContain('周以寧刷卡帶主角進了住宅區')
  })

  it('不是持有者：擋；記下他有卡之後可以；撤銷記下又不行', async () => {
    const { s, play } = stage()
    const r = await play(go('a_f5', { with: ['阿Ken'] }))
    expect(r.rejected).toContain(line(s, DENIED_RES))
    await play([], { commands: [{ type: 'note_access', params: { npc: '阿Ken', level: '住宅區' } }] }, '問阿Ken住哪')
    expect(q(s, 'access.holders', 'resident')).toContain('bartender_ken')
    const noted = allEvents(s).filter((e) => e.type === 'access_noted').at(-1)!
    expect(undoChange(s, noted.id).ok).toBe(true)
    expect(q(s, 'access.holders', 'resident')).not.toContain('bartender_ken')
    await play([], { commands: [{ type: 'note_access', params: { npc: 'bartender_ken', level: 'resident' } }] })
    const r2 = await play(go('a_f5', { with: ['阿Ken'] }))
    expect(r2.rejected).toEqual([])
    expect(s.state.locationId).toBe('a_f5')
  })

  it('note_access 區域寫錯被拒：寫法像程式 id 的不回顯，名稱照回顯', async () => {
    const { s, play } = stage()
    const r = await play([], { commands: [{ type: 'note_access', params: { npc: 'bartender_ken', level: 'fsic_1f' } }] })
    expect(r.rejected.join('\n')).toContain('名單上沒有這個區域')
    expect(r.rejected.join('\n')).not.toContain('fsic_1f')
    expect(q(s, 'access.holders', 'resident')).not.toContain('bartender_ken')
    const r2 = await play([], { commands: [{ type: 'note_access', params: { npc: 'bartender_ken', level: '地下室' } }] })
    expect(r2.rejected.join('\n')).toContain('沒有「地下室」這個區域')
  })

  it('有關係模組時好感不到門檻：不肯帶', async () => {
    const { s, play } = stage({ modules: [relationsModule], access: { escort: { minAffinity: 50 } } })
    const r = await play(go('a_f5', { with: ['周以寧'] }))
    expect(r.rejected).toContain(line(s, '周以寧不肯帶你進住宅區'))
    expect(s.state.locationId).toBe('a_lobby')
  })
})

describe('access：介面', () => {
  it('地圖：灰掉的理由＝runTravel 丟出的＝送出時被拒絕的；區域入口的註記', async () => {
    const { s } = stage()
    const nodes = mapView(s) as any[]
    const f5 = nodes.find((n) => n.id === 'a_f5')
    expect(f5.disabled).toBe(DENIED_RES)
    await expect(runTravel(s, 'a_f5')).rejects.toThrow(line(s, DENIED_RES))
    expect(nodes.find((n) => n.id === 'a_res').notes).toContainEqual({ text: '門禁：住宅區（沒有卡）', icon: 'lock' })
    // 繼承來的（和上層同一區）不重複標
    expect(f5.notes.some((n: any) => String(n.text).startsWith('門禁'))).toBe(false)
  })

  it('有卡：地圖不灰、註記沒有「沒有卡」；卡包面板列出卡與能進的區域', () => {
    const { s } = stage({ cards: [['test_card_top', 'carried']] })
    const nodes = mapView(s) as any[]
    expect(nodes.find((n) => n.id === 'a_top').disabled).toBeNull()
    expect(nodes.find((n) => n.id === 'a_res').notes).toContainEqual({ text: '門禁：住宅區', icon: 'lock' })
    const panel = availablePanels(s).find((p) => p.id === 'access.cards')!
    expect(panel).toBeTruthy()
    const text = JSON.stringify(panel)
    expect(text).toContain('測試頂樓卡')
    expect(text).toContain('住宅區')
    expect(text).toContain('頂樓')
  })

  it('prompt：正文看得到主角拿得到的卡', async () => {
    const { s, play, fake } = stage({ cards: [['test_card_res', 'carried']] })
    await play()
    const narration = JSON.stringify(fake.calls.filter((c) => c.task === 'narration').at(-1))
    expect(s.kernel.has('access')).toBe(true)
    expect(narration).toContain('測試住戶卡（能進住宅區）')
  })
})

describe('access：資料', () => {
  it('checkData 抓得到壞資料', () => {
    const { s } = stage({ access: { places: { a_res: 'nope', nowhere: 'resident' }, holders: { nobody: ['resident'] }, escort: { minAffinity: 500 } } })
    const problems: string[] = any(s.kernel).dataProblems(s.world)
    expect(problems.length).toBeGreaterThanOrEqual(4)
  })

  it('沒有資料時什麼都不擋', async () => {
    const { s, play } = stage({ access: { levels: [], places: {}, holders: {} } })
    const r = await play(go('a_top'))
    expect(r.rejected).toEqual([])
    expect(s.state.locationId).toBe('a_top')
  })

  it('存讀檔、每個分支都能重播', async () => {
    const { s, play } = stage()
    await play(go('a_f5', { with: ['周以寧'] }))
    await play([], { commands: [{ type: 'note_access', params: { npc: '阿Ken', level: '住宅區' } }] })
    const loaded = saveAndLoad(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
    expect(q(loaded, 'access.holders', 'resident')).toContain('bartender_ken')
    eachBranchReplays(s)
  })
})
