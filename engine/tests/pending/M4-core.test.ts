// M4-core 的驗收測試（dev/work/M4-core.md、ADR 0038）：最短路徑與路程、地點的層級、地點標籤（遊戲中加的與功能衍生的）、
// 同行的人、地圖（mapNodes、placeNote、Kernel.preview、pipeline/map.ts）、安靜的一輪。
// 測試世界：魔都迷途的世界包加上一組 t_ 開頭的地點；規則與功能用測試裡的模組（不依賴題材模組）。
// 工單完成前會失敗（新的欄位與函式還不存在）；型別上用 any 存取新東西，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../../src/kernel/types'
import { DEFAULT_TRAVEL_MINUTES } from '../../src/modules/core/space'
import { undoChange } from '../../src/pipeline/changes'
import { moduleCtx, type Session } from '../../src/pipeline/session'
import { allEvents } from '../../src/pipeline/timeline'
import { regenerateTurn, rejudgeTurn, runTurn, type CommandInput } from '../../src/pipeline/turn'
import type { World } from '../../src/world/types'
// @ts-ignore 工單完成前還不存在
import { mapView, runTravel } from '../../src/pipeline/map'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from '../helpers'

const any = (x: unknown) => x as any

/**
 * 測試地圖：
 *   t_home ──地鐵 30── t_lobby ──電梯 2── t_f9 ── 1 ── t_room
 *     │ 5                 │ └──電梯 3── t_top
 *   t_cafe ───── 25 ──────┘（和直達同分：段數少的優先）
 *   t_bldg（大樓，t_lobby、t_f9、t_top 的上層）── 1 ── t_lobby
 *   t_island（沒有路）
 */
const PLACES = [
  { id: 't_home', name: '測試公寓', description: '測試用的住處', links: [{ to: 't_lobby', minutes: 30, via: '地鐵' }, { to: 't_cafe', minutes: 5 }] },
  { id: 't_bldg', name: '測試大樓', description: '測試用的大樓', links: [{ to: 't_lobby', minutes: 1 }] },
  { id: 't_lobby', name: '測試大樓大堂', description: '大堂', parentId: 't_bldg', level: 1, links: [{ to: 't_f9', minutes: 2, via: '電梯' }, { to: 't_top', minutes: 3, via: '電梯' }] },
  { id: 't_f9', name: '測試大樓九樓', description: '辦公樓層', parentId: 't_bldg', level: 9, tags: ['辦公'] },
  { id: 't_room', name: '九樓的測試辦公室', description: '一間辦公室', parentId: 't_f9', links: [{ to: 't_f9', minutes: 1 }] },
  { id: 't_top', name: '測試大樓頂樓', description: '頂樓', parentId: 't_bldg', level: 30 },
  { id: 't_cafe', name: '測試咖啡店', description: '街角的咖啡店', tags: ['咖啡店'], links: [{ to: 't_lobby', minutes: 25 }] },
  { id: 't_island', name: '測試離島', description: '沒有路的地方' },
]

const ROOM_FACT = `主角從測試公寓來到九樓的測試辦公室（經地鐵、電梯，約 33 分鐘）`

function stage(opts: { modules?: GameModule[]; start?: string; worldModules?: Record<string, unknown> } = {}) {
  const next: { intent: unknown[]; extraction: Record<string, unknown> } = { intent: [], extraction: {} }
  const world = (w: World): World =>
    any({
      ...w,
      locations: { ...w.locations, ...Object.fromEntries(PLACES.map((p) => [p.id, p])) },
      modules: { ...(w.modules ?? {}), ...(opts.worldModules ?? {}) },
      start: { ...w.start, locationId: opts.start ?? 't_home' },
    })
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她到了。',
      extraction: () => {
        const out = JSON.stringify({ narrativeLine: '到了', facts: [], commands: [], ...next.extraction })
        next.extraction = {}
        return out
      },
    },
    opts.modules ?? [],
    { world },
  )
  const play = (intent: unknown[] = [], extraction: Record<string, unknown> = {}, input = '繼續') => {
    next.intent = [...intent]
    next.extraction = extraction
    return runTurn(s, input)
  }
  const ui = (commands: CommandInput[], input = '按下按鈕', more: Record<string, unknown> = {}) => runTurn(s, input, any({ commands, intent: false, ...more }))
  const count = (task: string) => fake.calls.filter((c) => c.task === task).length
  const last = (task: string) => JSON.stringify(fake.calls.filter((c) => c.task === task).at(-1))
  return { s, fake, play, ui, count, last }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const moves = (s: Session) => allEvents(s).filter((e) => e.type === 'moved')
const tagsOf = (s: Session, id: string): string[] => q(s, 'core.space.tags', id)

// ---- 測試模組 ----

/** 頂樓要預約：合理性規則（像門禁、營業時間）＋地圖註記 */
const gateModule = (): GameModule =>
  any({
    id: 'test.gate',
    name: '預約（測試）',
    tier: 'common',
    dependencies: ['core.space'],
    validators: [
      {
        id: 'test.gate.move',
        appliesTo: ['move'],
        plausibility: true,
        check: (ctx: any, cmd: any) => (ctx.query('core.space.within', cmd.params.to, 't_top') ? { ok: false, severity: 'reject', reason: '頂樓要預約' } : { ok: true }),
      },
    ],
    contributes: { placeNote: (_ctx: any, id: string) => (id === 't_top' ? { text: '要預約', icon: 'lock' } : null) },
  })

/** 擺攤：會建立資料的功能（只開放給介面）；開了的地點衍生 shop 功能 */
const stallModule = (): GameModule =>
  any({
    id: 'test.stall',
    name: '擺攤（測試）',
    tier: 'common',
    dependencies: ['core.space'],
    initState: () => ({ stalls: [] }),
    events: {
      stall_opened: { reduce: (st: any, e: any) => void st.modules['test.stall'].stalls.push(String(e.payload.location)), summary: () => '擺了攤位' },
      stall_closed: { reduce: (st: any, e: any) => void (st.modules['test.stall'].stalls = st.modules['test.stall'].stalls.filter((x: string) => x !== String(e.payload.location))), summary: () => '收了攤位' },
    },
    commands: [
      { type: 'open_stall', tier: 1, label: '擺攤', description: '在這裡擺攤（建立商品清單）', params: {}, sources: ['ui'], resolve: (ctx: any) => void ctx.emit('stall_opened', { location: ctx.state.locationId }) },
      { type: 'close_stall', tier: 1, label: '收攤', description: '收掉這裡的攤位', params: {}, sources: ['ui'], resolve: (ctx: any) => void ctx.emit('stall_closed', { location: ctx.state.locationId }) },
    ],
    contributes: { placeFeatures: (ctx: any, id: string) => (ctx.slice('test.stall').stalls.includes(id) ? ['shop'] : null) },
  })

/** 坐電梯撞見熟人：引擎進入的短場景（像偶遇的 form: scene） */
const bumpModule = (): GameModule =>
  any({
    id: 'test.bump',
    name: '撞見（測試）',
    tier: 'common',
    dependencies: ['core.space'],
    scenes: [{ id: 'test_bump', label: '撞見', enter: 'engine', length: { min: 100, max: 300 }, turn: (ctx: any) => ctx.scene.exit('擦身而過') }],
    subscribe: [
      {
        id: 'test.bump.moved',
        events: ['moved'],
        run(ctx: any, e: any, out: any) {
          const legs = (e.payload.legs ?? []) as { via?: string }[]
          if (!legs.some((l) => l.via === '電梯')) return
          ctx.scene.enter('test_bump')
          out.facts.push('電梯裡撞見熟人')
        },
      },
    ],
  })

// ---- 路程 ----

describe('路程：最短路徑（INV-53）', () => {
  it('查詢 route：各段相加、交通方式、同分時段數少的優先、沒有路時一段預設分鐘', () => {
    const { s } = stage()
    expect(q(s, 'core.space.route', 't_home', 't_room')).toEqual({
      minutes: 33,
      legs: [
        { from: 't_home', to: 't_lobby', minutes: 30, via: '地鐵' },
        { from: 't_lobby', to: 't_f9', minutes: 2, via: '電梯' },
        { from: 't_f9', to: 't_room', minutes: 1 },
      ],
    })
    // 直達 30 與經咖啡店 5 + 25 同分：一段的優先
    expect(q(s, 'core.space.route', 't_home', 't_lobby').legs).toHaveLength(1)
    // 反方向也走得通（連結雙向）
    expect(q(s, 'core.space.route', 't_room', 't_home').minutes).toBe(33)
    expect(q(s, 'core.space.route', 't_home', 't_island')).toEqual({ minutes: DEFAULT_TRAVEL_MINUTES, legs: [{ from: 't_home', to: 't_island', minutes: DEFAULT_TRAVEL_MINUTES }] })
    expect(q(s, 'core.space.route', 't_home', 't_home')).toBeNull()
    expect(q(s, 'core.space.route', 't_home', 'nowhere')).toBeNull()
  })

  it('判定的移動：花的時間是各段相加，事實寫交通方式，moved 記下各段', async () => {
    const { s, play } = stage()
    const r = await play([{ type: 'move', params: { to: 't_room' } }], {}, '去九樓的辦公室')
    expect(r.brief.facts).toContain(ROOM_FACT)
    expect(r.brief.time - r.brief.start!).toBe(33)
    expect(s.state.locationId).toBe('t_room')
    const ev = moves(s).at(-1)!
    expect(any(ev.payload).legs).toHaveLength(3)
    expect(any(ev.payload).legs[0]).toEqual({ from: 't_home', to: 't_lobby', minutes: 30, via: '地鐵' })
  })

  it('沒有交通方式的路：事實的寫法不變', async () => {
    const { play } = stage()
    const r = await play([{ type: 'move', params: { to: 't_cafe' } }])
    expect(r.brief.facts).toContain('主角從測試公寓來到測試咖啡店（約 5 分鐘）')
  })

  it('萃取記錄的到達與撤銷的反向移動沒有路程', async () => {
    const { s, play } = stage()
    await play([], { scene: { location: 't_cafe' } }, '走到咖啡店')
    expect(s.state.locationId).toBe('t_cafe')
    expect(any(moves(s).at(-1)!.payload).legs).toBeUndefined()

    await play([{ type: 'move', params: { to: 't_home' } }])
    const moved = moves(s).at(-1)!
    expect(any(moved.payload).legs).toHaveLength(1)
    expect(undoChange(s, moved.id).ok).toBe(true)
    expect(s.state.locationId).toBe('t_cafe')
    expect(any(moves(s).at(-1)!.payload).legs).toBeUndefined()
  })
})

// ---- 層級 ----

describe('地點的層級（INV-55 的結構部分）', () => {
  it('ancestors、within、children（世界包的依資料順序）', () => {
    const { s } = stage()
    expect(q(s, 'core.space.ancestors', 't_room')).toEqual(['t_f9', 't_bldg'])
    expect(q(s, 'core.space.ancestors', 't_home')).toEqual([])
    expect(q(s, 'core.space.within', 't_room', 't_bldg')).toBe(true)
    expect(q(s, 'core.space.within', 't_bldg', 't_bldg')).toBe(true)
    expect(q(s, 'core.space.within', 't_cafe', 't_bldg')).toBe(false)
    expect(q(s, 'core.space.children', 't_bldg')).toEqual(['t_lobby', 't_f9', 't_top'])
    expect(q(s, 'core.space.children', 't_f9')).toEqual(['t_room'])
  })

  it('敘事新建的地點掛在樓層底下：在大樓裡；給的 level 被忽略（敘事不能建立樓層）', async () => {
    const { s, play } = stage({ start: 't_f9' })
    await play([], { commands: [{ type: 'create_location', params: { name: '九樓的茶水間', description: '小小的茶水間', parentId: 't_f9', level: 99 } }] })
    const made = q(s, 'core.space.places').find((p: any) => p.name === '九樓的茶水間')
    expect(made.parentId).toBe('t_f9')
    expect(made.level).toBeUndefined()
    expect(q(s, 'core.space.within', made.id, 't_bldg')).toBe(true)
    expect(q(s, 'core.space.children', 't_f9')).toContain(made.id)
  })
})

// ---- 標籤 ----

describe('地點標籤（INV-56）', () => {
  it('新地點的 tags：去空白、去重、太長的去掉', async () => {
    const { s, play } = stage()
    await play([], { commands: [{ type: 'create_location', params: { name: '巷口的花店', description: '賣花', tags: ['商店', ' 商店 ', '花店', '這個標籤寫得實在是太長了吧真的'] } }] })
    const made = q(s, 'core.space.places').find((p: any) => p.name === '巷口的花店')
    expect(tagsOf(s, made.id)).toEqual(['商店', '花店'])
  })

  it('tag_location：世界包的標籤＋遊戲中加的；只記新加的；全部重複時拒絕；可以撤銷', async () => {
    const { s, play } = stage()
    const r = await play([], { commands: [{ type: 'tag_location', params: { location: 't_cafe', tags: ['咖啡店', '安靜'] } }] })
    expect(tagsOf(s, 't_cafe')).toEqual(['咖啡店', '安靜'])
    const ev = allEvents(s).filter((e) => e.type === 'location_tagged').at(-1)!
    expect(any(ev.payload)).toEqual({ id: 't_cafe', tags: ['安靜'] })
    expect(r.changes.length).toBeGreaterThan(0)
    expect(undoChange(s, ev.id).ok).toBe(true)
    expect(tagsOf(s, 't_cafe')).toEqual(['咖啡店'])

    const tagged = () => allEvents(s).filter((e) => e.type === 'location_tagged').length
    const before = tagged()
    const r2 = await play([{ type: 'tag_location', params: { location: 't_cafe', tags: ['咖啡店'] } }])
    expect(r2.rejected.length).toBe(1)
    expect(tagged()).toBe(before)
  })

  it('到達時（萃取）可以加標籤；Kernel.locationOf 的 tags 是合併後的', async () => {
    const { s, play } = stage()
    await play([], { scene: { location: 't_cafe', tags: ['老店'] } })
    expect(tagsOf(s, 't_cafe')).toEqual(['咖啡店', '老店'])
    expect(s.kernel.locationOf(moduleCtx(s), 't_cafe')!.tags).toEqual(['咖啡店', '老店'])
  })

  it('prompt：意圖解析的「所有地點」有〔標籤〕；正文的地點行有上層與標籤', async () => {
    const { play, last } = stage({ start: 't_f9' })
    await play()
    expect(last('intent')).toContain('t_cafe=測試咖啡店〔咖啡店〕')
    expect(last('narration')).toContain('地點：測試大樓九樓（測試大樓）〔辦公〕')
  })

  it('標籤不影響規則：同樣的移動有沒有標籤，結果一樣', async () => {
    const a = stage()
    const b = stage()
    await b.play([], { commands: [{ type: 'tag_location', params: { location: 't_room', tags: ['禁地'] } }] })
    const ra = await a.play([{ type: 'move', params: { to: 't_room' } }])
    const rb = await b.play([{ type: 'move', params: { to: 't_room' } }])
    expect(rb.brief.facts).toEqual(ra.brief.facts)
    expect(rb.rejected).toEqual(ra.rejected)
  })
})

// ---- 功能 ----

describe('功能由介面按鈕開，自動帶標籤（INV-57）', () => {
  const SHOP = { 'core.space': { featureTags: { shop: ['商店'] } } }

  it('按鈕開了功能 → 衍生「商店」；收掉 → 消失；上下層都能開，互不阻擋', async () => {
    const { s, ui, play } = stage({ modules: [stallModule()], start: 't_lobby', worldModules: SHOP })
    await ui([{ type: 'open_stall' }], '擺攤')
    expect(tagsOf(s, 't_lobby')).toContain('商店')
    await play([{ type: 'move', params: { to: 't_bldg' } }])
    const r = await ui([{ type: 'open_stall' }], '擺攤')
    expect(r.rejected).toEqual([])
    expect(tagsOf(s, 't_bldg')).toContain('商店')
    expect(tagsOf(s, 't_lobby')).toContain('商店')
    await ui([{ type: 'close_stall' }], '收攤')
    expect(tagsOf(s, 't_bldg')).not.toContain('商店')
    // 衍生的標籤不存進狀態
    expect(JSON.stringify(s.state.modules['core.space'])).not.toContain('商店')
  })

  it('意圖解析與萃取送那個指令都不執行', async () => {
    const { s, play } = stage({ modules: [stallModule()], start: 't_lobby', worldModules: SHOP })
    const r = await play([{ type: 'open_stall', params: {} }], { commands: [{ type: 'open_stall', params: {} }] }, '我在這裡擺攤')
    expect(r.rejected.length).toBeGreaterThan(0)
    expect(tagsOf(s, 't_lobby')).not.toContain('商店')
  })

  it('featureTags 的格式不對：dataProblems 回報', () => {
    const { s } = stage({ worldModules: { 'core.space': { featureTags: { shop: '商店' } } } })
    expect(any(s.kernel).dataProblems(s.world).length).toBeGreaterThan(0)
  })
})

// ---- 同行的人 ----

describe('同行的人（move.with）', () => {
  it('名字換成 id、不認得的去掉；事實寫「主角和…」', async () => {
    const { s, play } = stage()
    const r = await play([{ type: 'move', params: { to: 't_lobby', with: ['阿Ken', '不存在的路人'] } }], {}, '和阿Ken一起去大堂')
    expect(r.brief.facts).toContain('主角和阿Ken從測試公寓來到測試大樓大堂（經地鐵，約 30 分鐘）')
    expect(any(moves(s).at(-1)!.payload).with).toEqual(['bartender_ken'])
  })
})

// ---- 地圖 ----

describe('地圖：mapView、runTravel、Kernel.preview（INV-54）', () => {
  it('節點：上層、樓層、標籤、註記、從這裡過去的路程；目前地點沒有路程與指令', () => {
    const { s } = stage({ modules: [gateModule()] })
    const nodes = mapView(s) as any[]
    const by = (id: string) => nodes.find((n) => n.id === id)
    expect(by('t_home')).toMatchObject({ here: true, route: null, go: null, disabled: null })
    expect(by('t_room')).toMatchObject({ parentId: 't_f9', here: false, route: { minutes: 33, via: ['地鐵', '電梯'] }, disabled: null })
    expect(by('t_f9')).toMatchObject({ parentId: 't_bldg', level: 9, tags: ['辦公'] })
    expect(by('t_top').notes).toEqual([{ text: '要預約', icon: 'lock' }])
    // 世界包的地點都在（魔都迷途的也是）
    expect(nodes.some((n) => n.id === 'fsic_1f')).toBe(true)
  })

  it('灰掉的理由＝送出時被拒絕的理由；runTravel 不開始這一輪；打字也是同一句；萃取照記', async () => {
    const { s, play } = stage({ modules: [gateModule()] })
    const top = (mapView(s) as any[]).find((n) => n.id === 't_top')
    expect(top.disabled).toBe('頂樓要預約')
    expect(any(s.kernel).preview(moduleCtx(s), top.go, 'ui')).toBe('頂樓要預約')
    const line = s.kernel.rejectionText('move', '頂樓要預約')
    const turn = s.state.turn
    await expect(runTravel(s, 't_top')).rejects.toThrow(line)
    expect(s.state.turn).toBe(turn)
    const r = await play([{ type: 'move', params: { to: 't_top' } }], {}, '上頂樓')
    expect(r.rejected).toContain(line)
    expect(s.state.locationId).toBe('t_home')
    // 萃取記錄的到達不擋（正文寫了就照記）
    await play([], { scene: { location: 't_top' } }, '被人帶上頂樓')
    expect(s.state.locationId).toBe('t_top')
  })

  it('mapView 只讀；已經在這裡、不認得的地點丟錯', async () => {
    const { s } = stage({ modules: [gateModule()] })
    const before = JSON.stringify(coreOf(s.state))
    mapView(s)
    expect(JSON.stringify(coreOf(s.state))).toBe(before)
    await expect(runTravel(s, 't_home')).rejects.toThrow()
    await expect(runTravel(s, 'nowhere')).rejects.toThrow()
  })
})

// ---- 安靜的一輪 ----

describe('安靜的一輪（INV-59）', () => {
  it('點地圖前往：不呼叫正文與萃取；正文是判定摘要的事實；下一輪的 prompt 看得到系統紀錄', async () => {
    const { s, count, play, last } = stage()
    const r = any(await runTravel(s, 't_room'))
    expect(count('narration')).toBe(0)
    expect(count('extraction')).toBe(0)
    expect(r.quiet).toBe(true)
    expect(r.body).toContain(ROOM_FACT)
    expect(any(s.state.narrative.at(-1)).quiet).toBe(true)
    expect(s.state.locationId).toBe('t_room')
    expect(s.state.records.at(-1)!.facts.join('\n')).toContain('九樓的測試辦公室')

    await play([], {}, '看看四周')
    expect(last('narration')).toContain('（系統紀錄）')
    expect(last('narration')).toContain(ROOM_FACT)
  })

  it('describe：寫正文', async () => {
    const { s, count } = stage()
    const r = any(await runTravel(s, 't_room', { describe: true }))
    expect(count('narration')).toBe(1)
    expect(r.quiet).toBeFalsy()
  })

  it('判定後進入場景模式（短場景）→ 改寫正文，篇幅照模式', async () => {
    const { s, count, last } = stage({ modules: [bumpModule()] })
    const r = any(await runTravel(s, 't_room'))
    expect(count('narration')).toBe(1)
    expect(r.quiet).toBeFalsy()
    expect(r.brief.facts).toContain('電梯裡撞見熟人')
    expect(last('narration')).toContain('100–300')
  })

  it('有被拒絕的行動 → 改寫正文', async () => {
    const { s, count, ui } = stage({ modules: [gateModule()] })
    await ui([{ type: 'move', params: { to: 't_top' } }], '前往測試大樓頂樓', { quiet: true })
    expect(count('narration')).toBe(1)
    expect(s.state.locationId).toBe('t_home')
  })

  it('重新判定沿用安靜；重生成正文寫真正的正文並萃取', async () => {
    const { s, count } = stage()
    await runTravel(s, 't_room')
    const again = any(await rejudgeTurn(s))
    expect(again.quiet).toBe(true)
    expect(count('narration')).toBe(0)
    expect(s.state.locationId).toBe('t_room')
    const swipe = any(await regenerateTurn(s))
    expect(count('narration')).toBe(1)
    expect(count('extraction')).toBe(1)
    expect(swipe.quiet).toBeFalsy()
    expect(any(s.state.narrative.at(-1)).quiet).toBeFalsy()
  })
})

// ---- 存讀檔與重播 ----

describe('存讀檔與重播', () => {
  it('路程、標籤、安靜的一輪：讀檔後相同、每個分支都能重播', async () => {
    const { s, play } = stage({ modules: [gateModule()] })
    await play([], { commands: [{ type: 'tag_location', params: { location: 't_cafe', tags: ['安靜'] } }] })
    await runTravel(s, 't_room')
    await play([{ type: 'move', params: { to: 't_home', with: ['阿Ken'] } }])
    const loaded = saveAndLoad(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
    expect(tagsOf(loaded, 't_cafe')).toEqual(['咖啡店', '安靜'])
    eachBranchReplays(s)
  })
})
