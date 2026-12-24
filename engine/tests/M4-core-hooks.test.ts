// M4-core 的補充測試（ADR 0038）：驗收測試（tests/M4-core.test.ts）沒有涵蓋的邊界——世界包的清理（via、level、分鐘、上層的環）、
// Kernel.preview 與 Kernel.mapNodes 的退路、placeNote 形狀不對時略過、標籤的安全網與合併、同行的人、安靜的一輪的細節、舊存檔。
// M4 收尾修正：安靜的一輪遇到劇情鉤子（審查必修-2）、萃取新建的地點保留上層（M4-WB-01）。
// M4 白箱後：萃取沒寫上層時預設掛在當時所在的地點底下、有上層的新地點和上層相連 1 分鐘（另見 tests/M4-whitebox-core.test.ts）。

import { describe, expect, it } from 'vitest'
import { Kernel } from '../src/kernel/kernel'
import type { GameModule } from '../src/kernel/types'
import { CORE_MODULES, TAG_MAX_CHARS, TAGS_MAX } from '../src/modules/core'
import { DEFAULT_TRAVEL_MINUTES, NESTED_TRAVEL_MINUTES } from '../src/modules/core/space'
import { undoChange } from '../src/pipeline/changes'
import { QUIET_MARK } from '../src/pipeline/context'
import { mapView, runTravel } from '../src/pipeline/map'
import { moduleCtx, newGameFromWorld, type Session } from '../src/pipeline/session'
import { allEvents } from '../src/pipeline/timeline'
import { quietBody, rejudgeTurn, runTurn, type TurnStage } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds/lustincity'
import { sanitizeWorldPack } from '../src/world/pack'
import type { LocationDef, World } from '../src/world/types'
import { dataPath, readJson, saveAndLoad, testSession } from './helpers'

const mod = (m: Partial<GameModule> & { id: string }): GameModule => ({ name: m.id, tier: 'common', initState: () => ({}), ...m })
const q = <T = unknown>(s: Session, name: string, ...args: unknown[]) => moduleCtx(s).query<T>(name, ...args)

/** 魔都迷途的世界包加上幾個測試地點（有交通方式） */
const PLACES: LocationDef[] = [
  { id: 't_a', name: '測試甲地', description: '甲', links: [{ to: 't_b', minutes: 4, via: '電梯' }] },
  { id: 't_b', name: '測試乙地', description: '乙', tags: ['咖啡店'] },
]
const withPlaces = (start = 't_a') => (w: World): World => ({ ...w, locations: { ...w.locations, ...Object.fromEntries(PLACES.map((p) => [p.id, p])) }, start: { ...w.start!, locationId: start } })

function stage(modules: GameModule[] = [], extraction: () => string = () => '{}', start = 't_a') {
  const intents: unknown[][] = []
  const { session: s, fake } = testSession(
    { intent: () => JSON.stringify({ commands: intents.shift() ?? [] }), narration: '她到了。', extraction },
    modules,
    { world: withPlaces(start) },
  )
  const play = (cmds: unknown[], input = '繼續') => {
    intents.push(cmds)
    return runTurn(s, input)
  }
  const count = (task: string) => fake.calls.filter((c) => c.task === task).length
  return { s, fake, play, count }
}

describe('世界包的清理（ADR 0038 §1、§2；INV-55 的結構部分）', () => {
  const pack = (locations: unknown[]) => sanitizeWorldPack({ format: 'lic-world', kind: 'base', meta: { id: 'x' }, locations })

  it('via：1–20 字的字串才留，否則丟掉並回報；level：整數才留', () => {
    const { pack: p, problems } = pack([
      { id: 'a', name: '甲', level: 3, links: [{ to: 'b', minutes: 2, via: ' 電梯 ' }, { to: 'c', minutes: 2, via: '一'.repeat(21) }, { to: 'd', minutes: 2, via: 7 }] },
      { id: 'b', name: '乙', level: 1.5 },
      { id: 'c', name: '丙', level: '3' },
      { id: 'd', name: '丁', level: -2 },
    ])
    const [a, b, c, d] = p.locations
    expect(a!.level).toBe(3)
    expect(a!.links).toEqual([{ to: 'b', minutes: 2, via: '電梯' }, { to: 'c', minutes: 2 }, { to: 'd', minutes: 2 }])
    expect(b!.level).toBeUndefined()
    expect(c!.level).toBeUndefined()
    expect(d!.level).toBe(-2)
    expect(problems.filter((x) => x.message.includes('交通方式'))).toHaveLength(2)
    expect(problems.filter((x) => x.message.includes('level'))).toHaveLength(2)
  })

  it('連結的分鐘數：正整數（取整、至少 1），不是時回報', () => {
    const { pack: p, problems } = pack([{ id: 'a', name: '甲', links: [{ to: 'b', minutes: 0 }, { to: 'b', minutes: 2.4 }, { to: 'b', minutes: 5 }] }, { id: 'b', name: '乙' }])
    expect(p.locations[0]!.links!.map((l) => l.minutes)).toEqual([1, 2, 5])
    expect(problems.filter((x) => x.message.includes('正整數'))).toHaveLength(2)
  })

  it('上層：指到不存在的地點回報（不丟掉）；形成環時回報並丟掉造成環的那一個', () => {
    const { pack: p, problems } = pack([
      { id: 'a', name: '甲', parentId: 'b' },
      { id: 'b', name: '乙', parentId: 'a' },
      { id: 'c', name: '丙', parentId: 'nowhere' },
      { id: 'd', name: '丁', parentId: 'd' },
    ])
    const [a, b, c, d] = p.locations
    expect(a!.parentId).toBeUndefined()
    expect(b!.parentId).toBe('a')
    expect(c!.parentId).toBe('nowhere')
    expect(d!.parentId).toBeUndefined()
    expect(problems.filter((x) => x.message.includes('繞回自己'))).toHaveLength(2)
    expect(problems.filter((x) => x.message.includes('不在這個世界包裡'))).toHaveLength(1)
  })

  it('魔都迷途的世界包沒有新的問題', () => {
    expect(sanitizeWorldPack(readJson(dataPath('base.json'))).problems).toEqual([])
  })
})

describe('Kernel.preview 與 Kernel.mapNodes 的退路（INV-54）', () => {
  it('preview：指令不存在、來源不對時回傳理由（不丟錯）；可以送時 null', () => {
    const { s } = stage()
    const ctx = moduleCtx(s)
    expect(s.kernel.preview(ctx, { type: 'no_such_thing' })).toBe('遊戲裡沒有對應的規則')
    expect(s.kernel.preview(ctx, { type: 'tag_location', params: { tags: ['安靜'] } }, 'ui')).toBeTruthy()
    expect(s.kernel.preview(ctx, { type: 'tag_location', params: { tags: ['安靜'] } }, 'intent')).toBeNull()
    expect(s.kernel.preview(ctx, { type: 'move', params: { to: 't_b' } }, 'ui')).toBeNull()
    expect(s.kernel.preview(ctx, { type: 'move', params: { to: '沒有的地方' } }, 'ui')).toBe('沒有「沒有的地方」這個地點')
    // 萃取送來判定類的行動：照送出時一樣換成記錄方式（arrive 不檢查到不到得了）
    expect(s.kernel.preview(ctx, { type: 'move', params: { to: 't_b' } }, 'extraction')).toBeNull()
  })

  it('preview 不改狀態', () => {
    const { s } = stage()
    const before = JSON.stringify(s.state)
    s.kernel.preview(moduleCtx(s), { type: 'move', params: { to: 't_b' } }, 'ui')
    expect(JSON.stringify(s.state)).toBe(before)
  })

  it('沒有提供 mapNodes 的模組：世界包的地點、標籤，沒有註記、路程與指令', () => {
    const world = testSession({}).session.world
    const k = new Kernel([])
    const state = newGameFromWorld(world)
    k.ensureState(state, world)
    const nodes = k.mapNodes(k.ctx({ state, world }))
    expect(nodes.map((n) => n.id)).toEqual(Object.keys(world.locations))
    expect(nodes.every((n) => n.go === null && n.route === null && n.notes.length === 0)).toBe(true)
    expect(nodes.find((n) => n.id === 'fsic_1f')!.tags).toEqual(world.locations.fsic_1f!.tags)
  })
})

describe('地圖的註記與節點', () => {
  it('placeNote：單一或清單；text 要是非空白字串，icon 是字串才留；形狀不對的略過', () => {
    const noisy = mod({
      id: 'test.notes',
      contributes: {
        placeNote: (_ctx, id: string) =>
          id === 't_b' ? [{ text: ' 第一則 ', icon: 'lock' }, { text: '' }, 5, '純文字', { text: '第二則', icon: 3 }] : id === 't_a' ? { text: '這裡' } : null,
      },
    })
    const { s } = stage([noisy])
    const nodes = mapView(s)
    expect(nodes.find((n) => n.id === 't_b')!.notes).toEqual([{ text: '第一則', icon: 'lock' }, { text: '第二則' }])
    expect(nodes.find((n) => n.id === 't_a')!.notes).toEqual([{ text: '這裡' }])
    expect(nodes.find((n) => n.id === 't_b')!.route).toEqual({ minutes: 4, via: ['電梯'] })
  })

  it('敘事新建的地點接在世界包的後面；沒有 level', async () => {
    const { s, play } = stage()
    await play([{ type: 'create_location', params: { name: '巷口的花店', description: '賣花', minutes: 3, level: 5 } }])
    const nodes = mapView(s)
    const made = nodes.at(-1)!
    expect(made.name).toBe('巷口的花店')
    expect(made.level).toBeUndefined()
    expect(made.route).toEqual({ minutes: 3, via: [] })
  })
})

describe('標籤的結構檢查與合併（INV-56）', () => {
  it('合計最多 TAGS_MAX 個（超過的去掉）；滿了再加 → 拒絕；字串用頓號分開也收', async () => {
    const { s, play } = stage()
    const many = Array.from({ length: TAGS_MAX + 5 }, (_, i) => `標籤${i}`)
    await play([{ type: 'tag_location', params: { location: 't_a', tags: many } }])
    expect(q<string[]>(s, 'core.space.tags', 't_a')).toHaveLength(TAGS_MAX)
    const r = await play([{ type: 'tag_location', params: { location: 't_a', tags: '另一個、又一個' } }])
    expect(r.rejected).toEqual(['地點標籤：這個地點的標籤已經夠多了'])
    await play([{ type: 'tag_location', params: { location: 't_b', tags: '安靜、老店' } }])
    expect(q(s, 'core.space.tags', 't_b')).toEqual(['咖啡店', '安靜', '老店'])
  })

  it('照 nameKey 去重（全形與半形、簡繁算同一個）；剛好 TAG_MAX_CHARS 字的收', async () => {
    const { s, play } = stage()
    const max = '長'.repeat(TAG_MAX_CHARS)
    await play([{ type: 'tag_location', params: { location: 't_b', tags: ['KTV', 'ＫＴＶ', '咖啡店', max] } }])
    expect(q(s, 'core.space.tags', 't_b')).toEqual(['咖啡店', 'KTV', max])
  })

  it('沒有寫標籤、地點不存在 → 拒絕；省略地點 → 目前地點', async () => {
    const { s, play } = stage()
    const r = await play([
      { type: 'tag_location', params: { location: 't_a', tags: [] } },
      { type: 'tag_location', params: { location: '沒有的地方', tags: ['安靜'] } },
      { type: 'tag_location', params: { tags: ['安靜'] } },
    ])
    expect(r.rejected).toEqual(['地點標籤：沒有寫標籤', '地點標籤：沒有「沒有的地方」這個地點'])
    expect(q(s, 'core.space.tags', 't_a')).toEqual(['安靜'])
  })

  it('撤銷新地點時，遊戲中加給它的標籤一起拿掉', async () => {
    const { s, play } = stage()
    await play([{ type: 'create_location', params: { name: '巷口的花店', description: '賣花', tags: ['商店'] } }])
    const made = q<LocationDef[]>(s, 'core.space.places')!.find((p) => p.name === '巷口的花店')!
    expect(made.tags).toEqual(['商店'])
    const created = allEvents(s).find((e) => e.type === 'location_created')!
    expect(undoChange(s, created.id).ok).toBe(true)
    expect(JSON.stringify(s.state.modules['core.space'])).not.toContain('商店')
  })

  it('功能 id 不在對照表：不顯示；對照表在世界包', () => {
    const stall = mod({ id: 'test.feat', contributes: { placeFeatures: (_ctx, id: string) => (id === 't_a' ? ['shop', 'unknown_feature'] : 'shop') } })
    const { session: s } = testSession({}, [stall], {
      world: (w) => ({ ...withPlaces()(w), modules: { ...w.modules, 'core.space': { featureTags: { shop: ['商店', '店'] } } } }),
    })
    expect(q(s, 'core.space.tags', 't_a')).toEqual(['商店', '店'])
    expect(q(s, 'core.space.tags', 't_b')).toEqual(['咖啡店', '商店', '店'])
    expect(s.kernel.dataProblems(s.world)).toEqual([])
  })

  it('舊存檔的模組狀態沒有 tags：照樣讀得到、加得上', async () => {
    const { s, play } = stage()
    delete (s.state.modules['core.space'] as { tags?: unknown }).tags
    expect(q(s, 'core.space.tags', 't_b')).toEqual(['咖啡店'])
    await play([{ type: 'tag_location', params: { location: 't_b', tags: ['安靜'] } }])
    expect(q(s, 'core.space.tags', 't_b')).toEqual(['咖啡店', '安靜'])
  })
})

describe('同行的人與意圖解析的「可前往」（INV-53）', () => {
  it('主角不算同行的人；同一個人寫兩次只算一次；用頓號分開的字串也收', async () => {
    const { s, play } = stage()
    const pc = s.state.protagonist.name
    const r = await play([{ type: 'move', params: { to: 't_b', with: `阿Ken、${pc}、bartender_ken` } }])
    expect(r.brief.facts).toContain('主角和阿Ken從測試甲地來到測試乙地（經電梯，約 4 分鐘）')
    expect(allEvents(s).filter((e) => e.type === 'moved').at(-1)!.payload.with).toEqual(['bartender_ken'])
  })

  it('沒有同行的人：moved 沒有 with；可前往寫交通方式', async () => {
    const { s, play, fake } = stage()
    await play([{ type: 'move', params: { to: 't_b', with: ['不認得的人'] } }])
    expect(allEvents(s).filter((e) => e.type === 'moved').at(-1)!.payload.with).toBeUndefined()
    const intent = () => JSON.stringify(fake.calls.filter((c) => c.task === 'intent').at(-1))
    expect(intent()).toContain('- t_b（測試乙地，電梯，約 4 分鐘）')
    // 反方向（對方登記的連結）也列
    await play([], '看看四周')
    expect(intent()).toContain('- t_a（測試甲地，電梯，約 4 分鐘）')
  })
})

describe('安靜的一輪的細節（INV-59）', () => {
  it('正文一次送完、不經過萃取階段；紀要的人物標籤是在場的人；介面的狀態行看得到', async () => {
    const { session: s, fake } = testSession({ narration: '她到了。', extraction: '{}' })
    const stages: TurnStage[] = []
    const texts: string[] = []
    const r = await runTravel(s, 'fsic_1f', { onStage: (x) => stages.push(x), onText: (t) => texts.push(t) })
    expect(r.quiet).toBe(true)
    expect(stages).toEqual(['intent', 'resolve', 'narration', 'bookkeeping'])
    expect(texts).toEqual([r.body])
    expect(r.prompts.narration.user).toBe('')
    expect(r.prompts.extraction).toBeUndefined()
    expect(fake.calls.filter((c) => c.task === 'narration' || c.task === 'extraction')).toEqual([])
    // 1F 大堂的常駐人物：阿Ken 與物業經理（M4-stage-data 加的）；世界包之後可以再增減人物
    expect(r.record.characters).toEqual(expect.arrayContaining([
      { id: 'bartender_ken', name: '阿Ken', role: 'present' },
      { id: 'manager_gu', name: '顧明遠', role: 'present' },
    ]))
    expect(r.record.characters!.every((c) => c.role === 'present')).toBe(true)
    expect(r.brief.quiet).toBe(true)
  })

  it('quietBody：每句補句號（已經有結尾標點的不補），一句一行', () => {
    expect(quietBody({ carried: ['行事曆提醒'], facts: ['主角從A來到B（約 5 分鐘）', '她說：「好。」', '到了！'] })).toBe('行事曆提醒。\n主角從A來到B（約 5 分鐘）。\n她說：「好。」\n到了！')
  })

  it('要做意圖解析時 quiet 無效；判定摘要沒有事實時寫正文', async () => {
    const noop = mod({ id: 'test.noop', commands: [{ type: 'test_noop', tier: 1, label: '發呆', description: '發呆', params: {}, sources: ['ui'], resolve: () => undefined }] })
    const { s, count } = stage([noop])
    const a = await runTurn(s, '看看四周', { quiet: true })
    expect(a.quiet).toBeUndefined()
    expect(allEvents(s).find((e) => e.type === 'turn_started')!.payload.quiet).toBeUndefined()
    const b = await runTurn(s, '發呆', { commands: [{ type: 'test_noop' }], intent: false, quiet: true })
    expect(b.quiet).toBeUndefined()
    expect(count('narration')).toBe(2)
  })

  it('（系統紀錄）也進意圖解析的最近正文；讀檔後照樣標記', async () => {
    const { s, play, fake } = stage()
    await runTravel(s, 't_b')
    await play([], '看看四周')
    expect(JSON.stringify(fake.calls.filter((c) => c.task === 'intent').at(-1))).toContain(`${QUIET_MARK}主角從測試甲地來到測試乙地`)
    const loaded = saveAndLoad(s)
    expect(loaded.state.narrative[0]!.quiet).toBe(true)
  })

  it('正文的規則說明（系統紀錄）：照它接續（N11，提示詞處理）', async () => {
    const { s, play, fake } = stage()
    await runTravel(s, 't_b')
    await play([], '看看四周')
    const narration = JSON.stringify(fake.calls.filter((c) => c.task === 'narration').at(-1))
    expect(narration).toContain(QUIET_MARK)
    expect(narration).toContain('標著（系統紀錄）的段落')
  })
})

describe('安靜的一輪遇到劇情鉤子：寫正文（INV-59；M4 審查必修-2）', () => {
  const HOOK = '行事曆提醒：明早九點要面試'
  /** 移動時推一個鉤子（像行事曆提醒、累垮、帳單逾期那樣：只給正文的可發揮方向） */
  const nudge = mod({ id: 'test.nudge', subscribe: [{ id: 'test.nudge.moved', events: ['moved'], run: (_ctx, _e, out) => void out.hooks.push({ ai: HOOK, player: '有事' }) }] })

  it('判定時推了鉤子：照一般流程寫正文並萃取，正文的 prompt 看得到鉤子', async () => {
    const { s, fake, count } = stage([nudge])
    const r = await runTravel(s, 't_b')
    expect(r.quiet).toBeUndefined()
    expect(r.brief.quiet).toBeUndefined()
    expect(r.brief.hooks).toEqual([HOOK])
    expect(r.body).toBe('她到了。')
    expect(count('narration')).toBe(1)
    expect(count('extraction')).toBe(1)
    expect(JSON.stringify(fake.calls.find((c) => c.task === 'narration'))).toContain(HOOK)
    expect(s.state.narrative.at(-1)!.quiet).toBeUndefined()
    expect(s.state.locationId).toBe('t_b')
  })

  it('上一輪帶過來的鉤子（record_written.carry.hooks）：這一輪的地圖移動寫正文，鉤子不會被系統紀錄吞掉', async () => {
    // 萃取推進時間（正文之後）時 tick 推一個鉤子：帶到下一輪的判定摘要（ADR 0018）。環境時間（5 分鐘）不觸發
    const LATE = '提醒：該去拿包裹了'
    const remind = mod({
      id: 'test.remind',
      ticks: [{ id: 'test.remind.long', interval: 'on_time_advance', run: (_ctx, span, out) => void (span.to - span.from >= 100 && out.hooks.push({ ai: LATE, player: '提醒' })) }],
    })
    const { s, play, fake } = stage([remind], () => JSON.stringify({ narrativeLine: '她發了很久的呆', scene: { minutes: 120 } }))
    const first = await play([], '發呆')
    expect(first.brief.hooks).toBeUndefined()
    const written = [...s.state.events].reverse().find((e) => e.type === 'record_written')!
    expect((written.payload.carry as { hooks?: unknown[] }).hooks).toEqual([{ ai: LATE, player: '提醒' }])
    const r = await runTravel(s, 't_b')
    expect(r.quiet).toBeUndefined()
    expect(r.brief.hooks).toEqual([LATE])
    expect(JSON.stringify(fake.calls.filter((c) => c.task === 'narration').at(-1))).toContain(LATE)
  })

  it('沒有鉤子時照舊安靜；重新判定照新的判定再決定一次（有鉤子就寫正文）', async () => {
    let on = false
    const sometimes = mod({ id: 'test.sometimes', subscribe: [{ id: 'test.sometimes.moved', events: ['moved'], run: (_ctx, _e, out) => void (on && out.hooks.push({ ai: HOOK, player: '有事' })) }] })
    const { s, count } = stage([sometimes])
    const r = await runTravel(s, 't_b')
    expect(r.quiet).toBe(true)
    expect(count('narration')).toBe(0)
    on = true
    const again = await rejudgeTurn(s)
    expect(again.quiet).toBeUndefined()
    expect(again.brief.hooks).toEqual([HOOK])
    expect(count('narration')).toBe(1)
  })
})

describe('萃取照正文新建的地點保留上層（M4-WB-01；04 §3.2、§6.4；INV-55）', () => {
  /** 萃取依序回這些時空段 */
  function scenes(...list: Record<string, unknown>[]) {
    const q = list.map((scene) => JSON.stringify({ narrativeLine: '她走進去', scene }))
    return stage([], () => q.shift() ?? '{}')
  }
  const made = (s: Session) => {
    const places = q<LocationDef[]>(s, 'core.space.places')!
    return places.at(-1)!
  }

  it('時空段寫 parentId（id 或名稱）：新地點掛在那裡，地圖畫在它底下、承接它的上層；和上層相連（1 分鐘，不是當時所在的地點）', async () => {
    const { s, play } = scenes({ location: '乙地後面的小倉庫', parentId: 't_b', tags: ['倉庫'] }, { location: '乙地樓上的閣樓', parentId: '測試乙地' })
    await play([])
    const a = made(s)
    expect(a).toMatchObject({ name: '乙地後面的小倉庫', parentId: 't_b', links: [{ to: 't_b', minutes: NESTED_TRAVEL_MINUTES }] })
    expect(s.state.locationId).toBe(a.id)
    expect(q(s, 'core.space.ancestors', a.id)).toEqual(['t_b'])
    expect(q<string[]>(s, 'core.space.children', 't_b')).toContain(a.id)
    expect(mapView(s).find((n) => n.id === a.id)).toMatchObject({ parentId: 't_b', tags: ['倉庫'] })
    // 上層寫名稱也認得（換成 id）
    await play([])
    expect(made(s)).toMatchObject({ name: '乙地樓上的閣樓', parentId: 't_b' })
    // 讀檔、重播一樣
    const loaded = saveAndLoad(s)
    expect(q<LocationDef[]>(loaded, 'core.space.places')!.map((l) => l.parentId)).toEqual(['t_b', 't_b'])
  })

  it('沒有寫 parentId、當時所在的地點在城市層級（沒有上層）：獨立的地點，和當時所在的地點相連（預設路程）；不認得的上層去掉、地點照建；名單上已經有的地點不看 parentId', async () => {
    const { s, play } = scenes({ location: '河邊的小亭子' }, { location: '不知道在哪的密室', parentId: '不存在的地方' }, { location: 't_b', parentId: 't_a' })
    await play([])
    expect(made(s).name).toBe('河邊的小亭子')
    expect(made(s).parentId).toBeUndefined()
    expect(made(s).links).toEqual([{ to: 't_a', minutes: DEFAULT_TRAVEL_MINUTES }])
    const r = await play([])
    expect(made(s)).toMatchObject({ name: '不知道在哪的密室' })
    expect(made(s).parentId).toBeUndefined()
    expect(r.rejected).toEqual([])
    await play([])
    expect(s.state.locationId).toBe('t_b')
    expect(q<LocationDef>(s, 'core.space.find', 't_b')!.parentId).toBeUndefined()
  })

  it('萃取的時空段說明寫了 parentId（提示詞引導；程式只檢查上層存在）', async () => {
    const { play, fake } = stage()
    await play([])
    expect(JSON.stringify(fake.calls.find((c) => c.task === 'extraction'))).toContain('parentId')
  })

  it('魔都迷途：在 23F 照正文新建的房間（沒有寫 parentId）掛在 23F，地圖回得了 23F 與大堂（沒有被居住層的門禁困住）', async () => {
    // 萃取沒寫上層：預設掛在當時所在的地點（M4 白箱後；以前要寫 parentId 才不會被困住）
    const q2 = [
      { narrativeLine: '被帶上 23F', scene: { location: 'fsic_23f' } },
      { narrativeLine: '進了 23F 的儲藏室', scene: { location: '23F 走廊盡頭的儲藏室', tags: ['儲藏室'] } },
    ].map((x) => JSON.stringify(x))
    const { session: s } = testSession({ intent: '{"commands":[]}', narration: '（正文）', extraction: () => q2.shift() ?? '{}' }, lustincity.modules)
    await runTurn(s, '跟著室友上樓')
    expect(s.state.locationId).toBe('fsic_23f')
    await runTurn(s, '推門進去看看')
    const room = made(s)
    expect(s.state.locationId).toBe(room.id)
    expect(room.parentId).toBe('fsic_23f')
    expect(room.links).toEqual([{ to: 'fsic_23f', minutes: NESTED_TRAVEL_MINUTES }])
    const nodes = mapView(s)
    expect(nodes.find((n) => n.id === 'fsic_23f')!.disabled).toBeNull()
    expect(nodes.find((n) => n.id === 'fsic_1f')!.disabled).toBeNull()
    expect(nodes.find((n) => n.id === 'old_compound')!.disabled).toBeNull()
    const back = await runTravel(s, 'fsic_23f')
    expect(back.rejected).toEqual([])
    expect(s.state.locationId).toBe('fsic_23f')
  })
})

describe('核心模組只載入時也能用', () => {
  it('CORE_MODULES 提供 mapNodes 與 locationDef', () => {
    const k = new Kernel(CORE_MODULES)
    const world = testSession({}).session.world
    const state = newGameFromWorld(world)
    k.ensureState(state, world)
    const nodes = k.mapNodes(k.ctx({ state, world }))
    expect(nodes.find((n) => n.id === state.locationId)!.go).toBeNull()
    expect(nodes.find((n) => n.id === 'fsic_1f')!.go).toEqual({ type: 'move', params: { to: 'fsic_1f' } })
    expect(nodes.find((n) => n.id === 'fsic_1f')!.route).toEqual({ minutes: 45, via: ['地鐵'] })
  })
})
