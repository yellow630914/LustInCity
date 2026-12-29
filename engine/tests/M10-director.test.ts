// M10-director 的驗收測試（dev/work/M10-director.md；ADR 0055、0058 §1；INV-105、106、114）。
// 每隔幾輪請便宜的 AI 給正文一句方向；玩家的「想看到／不想看到」。測試自己帶世界資料，不依賴魔都迷途的資料。
//
// 時間都是遊戲開始起算的分鐘數；開局是第 1 天 08:00。一輪會補 5 分鐘環境時間。

import { describe, expect, it } from 'vitest'
import type { FakeReply } from '../src/ai/fake'
import type { GameModule } from '../src/kernel/types'
import { COMMON_MODULES } from '../src/modules/common'
import { directorModule } from '../src/modules/common/director'
import { DIRECTION_SPEC } from '../src/modules/common/director/ask'
import { economyModule } from '../src/modules/common/economy'
import { phoneModule } from '../src/modules/common/phone'
import { relationsModule } from '../src/modules/common/relations'
import { runInstant, turnChanges } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { createSession, moduleCtx, type Session } from '../src/pipeline/session'
import { saveGame } from '../src/pipeline/timeline'
import { regenerateTurn, rejudgeTurn, rewindTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import { sceneFixture } from '../src/testing/fixtures'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60
const HOME = 'old_compound'
const ECONOMY = {
  currency: { prefix: '¥', suffix: '' },
  payOrder: ['cash', 'bank'],
  lifestyle: { food: [{ id: 'free', name: '不花錢', monthly: 0 }] },
  lifestyleNames: { food: '飲食' },
  majorAmount: 3000,
  overdueStress: 10,
  wealthBands: [{ min: 0, label: '身無分文' }],
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
}
const THEMES = ['樓裡的人互相打聽，消息多半從洗衣店傳開。', '房租是每個月的大事。']

interface Opts {
  seeds?: { id?: string; day: number; text: string }[]
  themes?: unknown
  modules?: GameModule[]
  /** 導演模組要不要載入（舊存檔、對照組用） */
  without?: boolean
  economyStart?: Record<string, unknown>
}

/** 導演回什麼、萃取給多重要：測試中途可以改 */
interface Dial {
  director: string
  importance: number
  extraction: Record<string, unknown>[]
  intent: unknown[]
}

const worldFor = (o: Opts) => (w: World): World => {
  const x = structuredClone(any(w))
  delete x.tabs
  x.modules = { ...x.modules, economy: ECONOMY, ...(o.themes !== undefined ? { director: { themes: o.themes } } : {}) }
  if (o.themes === undefined) delete x.modules.director
  x.start = { ...x.start, locationId: HOME, time: 8 * 60 }
  x.start.modules = {
    ...x.start.modules,
    economy: { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 100000 }], expenses: [], lifestyle: { food: 'free' }, ...o.economyStart },
  }
  delete x.start.modules.director
  if (o.seeds) x.start.modules.director = { seeds: o.seeds }
  return x
}

const replies = (dial: Dial): Partial<Record<'intent' | 'narration' | 'extraction' | 'summarization', FakeReply>> => ({
  intent: () => JSON.stringify({ commands: dial.intent.splice(0) }),
  narration: '她把筆記本收進包裡，看了一眼窗外。',
  extraction: () => JSON.stringify({ narrativeLine: '過了一會兒', importance: dial.importance, facts: [], commands: dial.extraction.splice(0) }),
  summarization: (r) => (r.user.includes('"direction"') ? dial.director : '{"text":"摘要","keyFacts":[],"parts":[],"facts":[]}'),
})

function stage(o: Opts = {}) {
  const dial: Dial = { director: '{"direction":"樓下的人提起一件舊事。"}', importance: 2, extraction: [], intent: [] }
  const { session, fake } = testSession(replies(dial), [economyModule as GameModule, ...(o.modules ?? []), ...(o.without ? [] : [directorModule as GameModule])], { world: worldFor(o) })
  return wrap(session, fake, dial)
}

function wrap(s: Session, fake: ReturnType<typeof testSession>['fake'], dial: Dial) {
  const calls = (task: string) => fake.calls.filter((c) => c.task === task)
  const x = {
    s,
    fake,
    dial,
    calls,
    /** 導演被問的幾次 */
    asks: () => calls('summarization').filter((c) => c.user.includes('"direction"')),
    /** 玩家打字的一輪 */
    play: (input = '我看了看窗外。') => runTurn(s, input),
    async plays(n: number) {
      let last
      for (let i = 0; i < n; i++) last = await x.play()
      return last
    },
    /** 安靜的一輪：等幾分鐘 */
    wait: (minutes: number) => runTurn(s, '', { commands: [{ type: 'wait', params: { minutes } }], intent: false, quiet: true }),
    /** 一輪有正文的、同時等幾分鐘 */
    spend: (minutes: number) => runTurn(s, '我歇一下。', { commands: [{ type: 'wait', params: { minutes } }] }),
    set: (params: Record<string, unknown>) => runInstant(s, { type: 'set_story_pref', params }),
    state: () => any(s.state.modules.director),
    current: () => any(s.state.modules.director).current?.text as string | undefined,
    narration: () => calls('narration').at(-1)!.user,
    /** 最後一輪正文裡有沒有「接下來可以發生」 */
    shown: () => calls('narration').at(-1)!.user.includes('接下來可以發生'),
    /** 走到導演給出第一個方向（第 6 輪、超過一天） */
    async directed() {
      await x.wait(DAY)
      await x.plays(5)
      expect(x.current()).toBeDefined()
    },
  }
  return x
}

const narrationOnly = (x: ReturnType<typeof stage>, needle: string) => {
  for (const c of x.fake.calls.filter((c) => c.task !== 'narration' && !(c.task === 'summarization' && c.user.includes('"direction"')))) expect(c.system + c.user, c.task).not.toContain(needle)
}

describe('指令與狀態', () => {
  it('開新局是「一般」、兩格空白；設定只寫有給的欄位，不花一輪、不進本輪變化', async () => {
    const x = stage()
    expect(x.state()).toMatchObject({ level: 'normal', wish: '', avoid: '', current: null, asked: null, past: [] })
    await x.play()
    const turn = x.s.state.turn
    expect(x.set({ wish: '想多和室友相處' })).toEqual({ ok: true })
    expect(x.set({ avoid: '不要有人催債' })).toEqual({ ok: true })
    expect(x.state()).toMatchObject({ level: 'normal', wish: '想多和室友相處', avoid: '不要有人催債' })
    expect(x.set({ level: 'light' })).toEqual({ ok: true })
    expect(x.set({ wish: '' })).toEqual({ ok: true })
    expect(x.state()).toMatchObject({ level: 'light', wish: '', avoid: '不要有人催債' })
    expect(x.s.state.turn).toBe(turn)
    expect(turnChanges(x.s).some((l) => /推力|不想|想看|催債/.test(l.text))).toBe(false)
  })

  it('看不懂的檔位、什麼都沒給、不是文字：拒絕；文字最多 300 字', () => {
    const x = stage()
    for (const params of [{ level: 'max' }, {}, { wish: 3 }]) expect(x.set(params).ok, JSON.stringify(params)).toBe(false)
    x.set({ wish: '甲'.repeat(500), avoid: '乙'.repeat(500) })
    expect([...x.state().wish].length).toBeLessThanOrEqual(301)
    expect([...x.state().avoid].length).toBeLessThanOrEqual(301)
  })

  it('偏好是每個分支都有的：重生成、倒回不退回', async () => {
    const x = stage()
    await x.plays(2)
    x.set({ level: 'light', wish: '安靜一點' })
    await regenerateTurn(x.s)
    expect(x.state()).toMatchObject({ level: 'light', wish: '安靜一點' })
    rewindTurn(x.s)
    expect(x.state()).toMatchObject({ level: 'light', wish: '安靜一點' })
    eachBranchReplays(x.s)
  })

  it('drop_direction 拿掉手上的方向；沒有時拒絕；不進本輪變化', async () => {
    const x = stage()
    expect(runInstant(x.s, { type: 'drop_direction' }).ok).toBe(false)
    await x.directed()
    expect(runInstant(x.s, { type: 'drop_direction' })).toEqual({ ok: true })
    expect(x.current()).toBeUndefined()
    expect(turnChanges(x.s).some((l) => l.text.includes('舊事'))).toBe(false)
    await x.play()
    expect(x.shown()).toBe(false)
    eachBranchReplays(x.s)
  })
})

describe('什麼時候問', () => {
  it('隔 6 輪以上：天數夠了輪數不夠不問', async () => {
    const x = stage()
    await x.wait(2 * DAY)
    await x.plays(4)
    expect(x.asks()).toHaveLength(0)
    await x.play()
    expect(x.asks()).toHaveLength(1)
  })

  it('隔 1 個遊戲日以上：輪數夠了天數不夠不問', async () => {
    const x = stage()
    await x.plays(9)
    expect(x.asks()).toHaveLength(0)
    await x.wait(DAY)
    expect(x.asks()).toHaveLength(1)
  })

  it('「少」：15 輪、3 天', async () => {
    const x = stage()
    x.set({ level: 'light' })
    await x.wait(3 * DAY)
    await x.plays(13)
    expect(x.asks()).toHaveLength(0)
    await x.play()
    expect(x.asks()).toHaveLength(1)
    const y = stage()
    y.set({ level: 'light' })
    await y.plays(16)
    await y.wait(DAY)
    expect(y.asks()).toHaveLength(0)
  })

  it('「關」：不問、不給', async () => {
    const x = stage()
    x.set({ level: 'off' })
    await x.wait(5 * DAY)
    await x.plays(8)
    expect(x.asks()).toHaveLength(0)
    expect(x.shown()).toBe(false)
  })

  it('手上有方向時不問；收掉之後照間隔再問', async () => {
    const x = stage()
    await x.directed()
    expect(x.asks()).toHaveLength(1)
    await x.wait(3 * DAY)
    for (let i = 0; i < 8; i++) await x.wait(60)
    // 安靜的一輪不算「給過」，方向一直在手上
    expect(x.current()).toBeDefined()
    expect(x.asks()).toHaveLength(1)
    await x.plays(3)
    expect(x.shown()).toBe(true)
    // 兩個方向之間至少隔 2 輪
    expect(x.asks()).toHaveLength(1)
    await x.play()
    expect(x.asks()).toHaveLength(2)
  })

  it('喘息：最近 3 筆紀要有重要度 4 以上的不問', async () => {
    const x = stage()
    await x.wait(DAY)
    await x.plays(3)
    x.dial.importance = 4
    await x.play()
    x.dial.importance = 2
    await x.plays(2)
    expect(x.asks()).toHaveLength(0)
    await x.play()
    expect(x.asks()).toHaveLength(1)
  })

  it('場景模式中不問、不給；結束後照常', async () => {
    const x = stage({ modules: [sceneFixture] })
    const npc = Object.keys(x.s.state.npcs)[0]!
    await x.directed()
    x.dial.director = '{"direction":""}'
    expect(x.shown()).toBe(false)
    await x.play()
    expect(x.shown()).toBe(true)
    await runTurn(x.s, '約會。', { commands: [{ type: 'start_date', params: { with: npc } }] })
    expect(x.s.state.scene?.mode).toBe('test_date')
    expect(x.shown()).toBe(false)
    const y = stage({ modules: [sceneFixture] })
    await y.wait(DAY)
    await y.plays(3)
    await runTurn(y.s, '約會。', { commands: [{ type: 'start_date', params: { with: npc } }] })
    await y.play()
    expect(y.s.state.scene).toBeDefined()
    expect(y.s.state.turn).toBeGreaterThanOrEqual(6)
    expect(y.asks()).toHaveLength(0)
    await runTurn(y.s, '到這裡吧。', { commands: [{ type: 'end_scene' }] })
    expect(y.asks()).toHaveLength(1)
  })

  it('身上有擋住移動的狀態時不問', async () => {
    let held = true
    const body: GameModule = {
      id: 'body',
      name: '身體（替身）',
      tier: 'common',
      queries: { statuses: () => (held ? [{ id: 's', name: '拘留中', blocks: ['move'] }] : []) },
    }
    const x = stage({ modules: [body] })
    await x.wait(DAY)
    await x.plays(8)
    expect(x.asks()).toHaveLength(0)
    held = false
    await x.play()
    expect(x.asks()).toHaveLength(1)
  })

  it('回空字串：沒有方向，但間隔重新算', async () => {
    const x = stage()
    x.dial.director = '{"direction":""}'
    await x.wait(DAY)
    await x.plays(5)
    expect(x.asks()).toHaveLength(1)
    expect(x.current()).toBeUndefined()
    expect(x.state().asked).toMatchObject({ turn: 6 })
    await x.wait(DAY)
    await x.plays(4)
    expect(x.asks()).toHaveLength(1)
    await x.play()
    expect(x.asks()).toHaveLength(2)
    expect(x.shown()).toBe(false)
  })

  it.each([
    ['壞掉的 JSON', '我覺得不需要。'],
    ['沒有 direction', '{"note":"x"}'],
    ['direction 不是文字', '{"direction":null}'],
  ])('%s：算失敗，照 upkeepJobs 的退避', async (_name, reply) => {
    const x = stage()
    x.dial.director = reply
    await x.wait(DAY)
    await x.plays(4)
    const r = await x.play()
    expect(r!.warnings.some((w) => w.includes('失敗'))).toBe(true)
    expect(x.state().asked).toBeNull()
    expect(x.asks()).toHaveLength(1)
    await x.play()
    expect(x.asks()).toHaveLength(1)
    await x.play()
    expect(x.asks()).toHaveLength(2)
  })

  it('note_direction：手上有方向時拒絕（同時最多一個）；超過 200 字截短', async () => {
    const x = stage()
    x.dial.director = JSON.stringify({ direction: '丙'.repeat(400) })
    await x.directed()
    const text = x.current()!
    expect([...text].length).toBeLessThanOrEqual(201)
    const res = resolveCommands(x.s, [{ id: 'n1', type: 'note_direction', params: { result: { direction: '另一件事' } }, source: 'system', tier: 1 }], { ambient: false })
    expect(res.rejected).toHaveLength(1)
    expect(x.current()).toBe(text)
    // 只有系統能送
    for (const source of ['ui', 'intent', 'extraction', 'director'] as const) {
      const r = resolveCommands(x.s, [{ id: `n-${source}`, type: 'note_direction', params: { result: { direction: '偷塞' } }, source, tier: 1 }], { ambient: false })
      expect(r.rejected.length, source).toBe(1)
    }
  })
})

describe('方向給誰看', () => {
  it('只在正文的提示詞；給過三輪有正文的就不再出現；意圖解析、萃取、整理記憶都沒有（INV-106）', async () => {
    const x = stage()
    await x.directed()
    x.dial.director = '{"direction":""}'
    for (let i = 1; i <= 3; i++) {
      await x.play()
      expect(x.narration(), `第 ${i} 輪`).toContain('樓下的人提起一件舊事。')
      expect(x.narration()).toContain('接下來可以發生')
      expect(x.narration()).toContain('這只是一個方向，不是一定要寫。')
    }
    await x.plays(12)
    expect(x.shown()).toBe(false)
    expect(x.narration()).not.toContain('樓下的人提起一件舊事')
    for (const c of x.fake.calls.filter((c) => c.task === 'intent' || c.task === 'extraction')) expect(c.system + c.user).not.toContain('樓下的人提起一件舊事')
    for (const c of x.fake.calls.filter((c) => c.task === 'summarization' && !c.user.includes('"direction"'))) expect(c.user).not.toContain('樓下的人提起一件舊事')
  })

  it('安靜的一輪不算三輪裡', async () => {
    const x = stage()
    await x.directed()
    x.dial.director = '{"direction":""}'
    await x.play()
    for (let i = 0; i < 5; i++) await x.wait(10)
    await x.play()
    expect(x.shown()).toBe(true)
    await x.play()
    expect(x.shown()).toBe(true)
    await x.play()
    expect(x.shown()).toBe(false)
  })

  it('方向不改別的東西：只寫自己的狀態（INV-105）', async () => {
    const x = stage()
    await x.directed()
    const events = x.s.state.events
    const noted = events.filter((e) => e.type === 'direction_noted')
    expect(noted).toHaveLength(1)
    // 導演的指令引起的只有自己的事件
    expect(events.filter((e) => e.causedBy === noted[0]!.causedBy).map((e) => e.type)).toEqual(['direction_noted'])
    expect(noted[0]!.summary).toBeUndefined()
    expect(x.s.state.facts).toEqual([])
  })

  it('不想看到的：正文一定帶（「關」也帶），意圖解析與萃取不帶；沒寫時一個字都沒有', async () => {
    const x = stage()
    await x.play()
    expect(x.narration()).not.toContain('玩家不想看到的')
    x.set({ level: 'off', avoid: '不要有人催債' })
    await x.play()
    expect(x.narration()).toContain('玩家不想看到的')
    expect(x.narration()).toContain('不要有人催債')
    expect(x.narration()).toContain('劇情不往這裡帶；走到了就換個方向或一句帶過，不要解釋為什麼。')
    narrationOnly(x, '不要有人催債')
  })

  it('不想看到的：場景模式中也帶', async () => {
    const x = stage({ modules: [sceneFixture] })
    x.set({ avoid: '不要下雨' })
    const npc = Object.keys(x.s.state.npcs)[0]!
    await runTurn(x.s, '約會。', { commands: [{ type: 'start_date', params: { with: npc } }] })
    expect(x.narration()).toContain('不要下雨')
  })

  it('想看到的只給導演，不給正文', async () => {
    const x = stage()
    x.set({ wish: '多和室友相處' })
    await x.directed()
    for (const c of x.calls('narration')) expect(c.user).not.toContain('多和室友相處')
    expect(x.asks()[0]!.user).toContain('多和室友相處')
  })
})

describe('給導演的輸入', () => {
  it('角色說明是試寫過的那一份，不是記錄員；世界名與城市照世界資料填', async () => {
    const x = stage()
    await x.directed()
    const { system, user } = x.asks()[0]!
    expect(system).toMatch(
      /^你是《魔都迷途》的劇情導演，舞台是架空城市滬海市。閱讀提供的資料，替接下來幾輪想一件可以發生的事。只根據提供的內容，用繁體中文。\n只輸出一個 JSON 物件：\{ "avoid": "…", "direction": "…" \}\n/,
    )
    for (const t of ['記錄員', '過去式', '不預告', '紀要與筆記']) expect(system).not.toContain(t)
    expect(user).toContain(DIRECTION_SPEC)
  })

  // AI-23：先列要避開的人與事，再寫方向；遊戲只讀 direction
  it('要 AI 先列 avoid 再寫方向；回來的 avoid 不存', async () => {
    const x = stage()
    x.dial.director = '{"avoid":"蔡先生、那筆欠款","direction":"室友提起週末想逛市場。"}'
    await x.directed()
    const { system, user } = x.asks()[0]!
    const all = `${system}\n${user}`
    expect(all).toContain('"avoid"：先把資料裡和【玩家不想看到的】有關的人與事列出來（誰、哪筆錢、哪個話題），沒有這一項就寫空字串。\n"direction"：')
    expect(all).toContain('資料裡有那件事，不代表要寫它。列在 "avoid" 裡的人與事，"direction" 裡一個都不能出現，也不要提到。')
    const kept = JSON.stringify(x.s.state.modules.director)
    expect(kept).toContain('室友提起週末想逛市場。')
    expect(kept).not.toContain('蔡先生、那筆欠款')
  })

  it('照順序給現況；空的段落略過', async () => {
    const x = stage()
    await x.wait(DAY)
    await x.plays(5)
    const user = x.asks()[0]!.user
    expect(user).toContain('【現在】')
    expect(user).toContain('重要度 2')
    const headings = user.split('\n').filter((l) => /^【.+】$/.test(l))
    expect(headings).toEqual(['【現在】', '【最近的紀要】', '【要寫的】'])
    // 要寫的
    expect(user).toContain('現在不需要就寫空字串')
    expect(user).toContain('主角只能是別人說話、做事的對象')
    expect(user).toContain('換不到就寫空字串')
  })

  it('帳單、欠款、固定收入、訊息、世界的常事、偏好、前幾次的方向都在', async () => {
    const npc = Object.keys(stage().s.state.npcs)[0]!
    const x = stage({
      themes: THEMES,
      modules: [phoneModule as GameModule, relationsModule as GameModule],
      economyStart: {
        expenses: [{ id: 'rent', name: '房租', amount: 1800, every: 'month', dueDay: 15, account: 'bank' }],
        debts: [{ creditor: npc, amount: 80000, due: 40, note: '家裡的債' }],
      },
    })
    x.set({ wish: '想多和室友相處', avoid: '不要下雨' })
    resolveCommands(
      x.s,
      [
        { id: 'a', type: 'add_income', params: { name: '讀者群', amount: 600, every: 'week' }, source: 'extraction', tier: 2 },
        { id: 'b', type: 'edit_fact', params: { text: '主角在老小區合租' }, source: 'system', tier: 2 },
        { id: 'c', type: 'npc_message', params: { from: npc, reason: '問你週末有沒有空' }, source: 'system', tier: 1 },
      ],
      { ambient: false },
    )
    await x.wait(DAY)
    await x.plays(5)
    const first = x.asks()[0]!.user
    const order = ['【現在】', '【最近的紀要】', '【已知事實】', '【認識的人】', '【接下來的日子】', '【放著沒回的訊息】', '【這個世界常見的事】', '【玩家想看到的】', '【玩家不想看到的】', '【要寫的】']
    const at = order.map((t) => first.indexOf(`${t}\n`))
    expect(at.every((i) => i >= 0), `${order} → ${at}`).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(first).toContain('主角在老小區合租')
    expect(first).toContain('房租 ¥1,800')
    expect(first).toContain('¥80,000')
    expect(first).toContain('家裡的債')
    expect(first).toContain('讀者群')
    expect(first).toContain('樓裡的人互相打聽')
    // 第二次帶上第一次的方向
    x.dial.director = '{"direction":""}'
    await x.plays(3)
    await x.wait(2 * DAY)
    await x.plays(4)
    const second = x.asks().at(-1)!.user
    expect(x.asks().length).toBeGreaterThan(1)
    expect(second).toContain('【前幾次的方向】')
    expect(second).toContain('樓下的人提起一件舊事。')
  })

  it('移除的人不出現在輸入裡', async () => {
    const x = stage({ modules: [phoneModule as GameModule] })
    const [a] = Object.keys(x.s.state.npcs)
    const name = x.s.state.npcs[a!]!.name
    resolveCommands(
      x.s,
      [
        { id: 'b', type: 'edit_fact', params: { text: `${name}借過主角一把傘` }, source: 'system', tier: 2 },
        { id: 'c', type: 'npc_message', params: { from: a, reason: '問你週末有沒有空' }, source: 'system', tier: 1 },
      ],
      { ambient: false },
    )
    await x.wait(DAY)
    await x.plays(3)
    expect(runInstant(x.s, { type: 'remove_person', params: { npcId: a } })).toEqual({ ok: true })
    await x.plays(2)
    expect(x.asks()).toHaveLength(1)
    expect(x.asks()[0]!.user).not.toContain(name)
  })

  it('沒有 themes、themes 不是清單：照跑', async () => {
    for (const themes of [undefined, '一句', [1, null, '']]) {
      const x = stage({ themes })
      await x.wait(DAY)
      await x.plays(5)
      expect(x.asks()).toHaveLength(1)
      expect(x.asks()[0]!.user).not.toContain('【這個世界常見的事】')
    }
    const bad = stage({ themes: '一句' })
    expect(bad.s.kernel.dataProblems(bad.s.world).some((p) => p.module === 'director')).toBe(true)
    expect(stage({ themes: THEMES }).s.kernel.dataProblems(stage({ themes: THEMES }).s.world).filter((p) => p.module === 'director')).toEqual([])
  })

  it('只載核心模組也能跑', async () => {
    const dial: Dial = { director: '{"direction":"有人敲門。"}', importance: 2, extraction: [], intent: [] }
    const { session, fake } = testSession(replies(dial), [directorModule as GameModule], { world: worldFor({}) })
    const x = wrap(session, fake, dial)
    await x.directed()
    await x.play()
    expect(x.narration()).toContain('有人敲門。')
  })
})

describe('劇本的鉤子', () => {
  const seeds = [
    { id: 'late', day: 3, text: '第三天的事：房東打電話來。' },
    { id: 'first', day: 2, text: '第二天的事：學姐說有份兼職。' },
  ]

  it('到日子直接變成方向，不叫 AI；一次一個，隔開至少 2 輪；鉤子沒給完不問 AI', async () => {
    const x = stage({ seeds })
    await x.plays(8)
    expect(x.current()).toBeUndefined()
    await x.spend(DAY)
    expect(x.current()).toBe(seeds[1]!.text)
    expect(x.narration()).toContain(seeds[1]!.text)
    await x.spend(DAY)
    // 第三天到了，但手上還有
    expect(x.current()).toBe(seeds[1]!.text)
    await x.play()
    expect(x.shown()).toBe(true)
    await x.play()
    expect(x.narration()).not.toContain(seeds[0]!.text)
    expect(x.narration()).not.toContain(seeds[1]!.text)
    await x.play()
    expect(x.narration()).toContain(seeds[0]!.text)
    // 鉤子給完以前沒有問過
    expect(x.asks()).toHaveLength(0)
  })

  it('跳過好幾天時照順序補', async () => {
    const x = stage({ seeds })
    await x.spend(10 * DAY)
    expect(x.current()).toBe(seeds[1]!.text)
    await x.plays(4)
    expect(x.current()).toBe(seeds[0]!.text)
    expect(x.asks()).toHaveLength(0)
    await x.plays(8)
    expect(x.asks().length).toBeGreaterThan(0)
  })

  it('「關」時不給；擋住移動、場景中不給', async () => {
    const x = stage({ seeds })
    x.set({ level: 'off' })
    await x.spend(5 * DAY)
    expect(x.current()).toBeUndefined()
    x.set({ level: 'normal' })
    await x.play()
    expect(x.current()).toBe(seeds[1]!.text)

    let held = true
    const body: GameModule = { id: 'body', name: '身體（替身）', tier: 'common', queries: { statuses: () => (held ? [{ blocks: ['move'] }] : []) } }
    const y = stage({ seeds, modules: [body, sceneFixture] })
    await y.spend(5 * DAY)
    expect(y.current()).toBeUndefined()
    held = false
    const npc = Object.keys(y.s.state.npcs)[0]!
    await runTurn(y.s, '約會。', { commands: [{ type: 'start_date', params: { with: npc } }] })
    await y.play()
    if (y.s.state.scene) expect(y.current()).toBeUndefined()
  })

  it('拿掉的鉤子不再給（重新判定也一樣）', async () => {
    const x = stage({ seeds: [seeds[1]!] })
    await x.spend(2 * DAY)
    expect(x.current()).toBe(seeds[1]!.text)
    expect(runInstant(x.s, { type: 'drop_direction' })).toEqual({ ok: true })
    await rejudgeTurn(x.s)
    expect(x.current()).toBeUndefined()
    await x.plays(4)
    expect(x.current()).toBeUndefined()
    eachBranchReplays(x.s)
  })

  it('玩家改這一局的節點（ADR 0086）：改、加、刪立刻生效，重新判定與重播都還在；給過的不能改', async () => {
    const x = stage({ seeds })
    const edit = (params: Record<string, unknown>) => runInstant(x.s, { type: 'edit_seed', params })
    expect(edit({ id: 'first', day: 2, text: ' 改過的事。 ' })).toEqual({ ok: true })
    expect(edit({ id: 'late', remove: true })).toEqual({ ok: true })
    expect(edit({ day: 4, text: '自己加的事。' })).toEqual({ ok: true })
    for (const bad of [{ day: 0, text: 'x' }, { day: 1.5, text: 'x' }, { day: 2, text: ' ' }, { day: 2, text: '字'.repeat(201) }, { id: 'late', day: 2, text: 'x' }, { remove: true }]) expect(edit(bad).ok, JSON.stringify(bad)).toBe(false)
    await x.spend(DAY)
    expect(x.current()).toBe('改過的事。')
    expect(edit({ id: 'first', day: 9, text: '再改' })).toMatchObject({ ok: false, reason: '這一個已經給過正文了' })
    await rejudgeTurn(x.s)
    expect(x.current()).toBe('改過的事。')
    expect(x.state().seeds.map((s: any) => s.text)).toEqual(['改過的事。', '自己加的事。'])
    await x.spend(3 * DAY)
    await x.plays(4)
    expect(x.state().seeds.every((s: any) => s.used)).toBe(true)
    eachBranchReplays(x.s)
  })

  it('資料寫壞的鉤子略過並回報', () => {
    const x = stage({ seeds: [{ day: 0, text: '太早' }, { day: 2, text: '' }, { day: 2, text: '好的' }] })
    expect(x.state().seeds).toHaveLength(1)
    expect(x.s.kernel.dataProblems(x.s.world).filter((p) => p.module === 'director').length).toBeGreaterThan(0)
  })
})

describe('重播與分支', () => {
  it('重生成、切換版本、存讀檔、從根重播：方向一樣，不多叫 AI', async () => {
    const x = stage()
    await x.directed()
    x.dial.director = '{"direction":"別的事。"}'
    await x.play()
    const text = x.current()
    const prompt = x.narration()
    await regenerateTurn(x.s)
    expect(x.current()).toBe(text)
    expect(x.narration()).toContain(text!)
    expect(x.narration()).toBe(prompt)
    for (const v of turnVersions(x.s)) {
      switchVersion(x.s, v.versionId)
      expect(x.current()).toBe(text)
    }
    const loaded = saveAndLoad(x.s)
    expect(any(loaded.state.modules.director)).toEqual(x.state())
    eachBranchReplays(x.s)
    expect(x.asks()).toHaveLength(1)
  })

  it('沒有設定偏好的舊存檔：推力是「關」，提示詞一字不差，重播一致（INV-114）', async () => {
    const run = async (s: Session, dial: Dial, n: number) => {
      for (let i = 0; i < n; i++) await runTurn(s, `第 ${i} 件事。`, { commands: [{ type: 'wait', params: { minutes: DAY } }] })
    }
    const make = () => stage({ without: true, seeds: [{ day: 2, text: '舊存檔不該看到的鉤子' }], themes: THEMES })
    const control = make()
    await run(control.s, control.dial, 3)
    const before = control.fake.calls.length
    await run(control.s, control.dial, 9)

    const old = make()
    await run(old.s, old.dial, 3)
    const data = JSON.parse(JSON.stringify(saveGame(old.s))) as ReturnType<typeof saveGame>
    const loaded = createSession({ world: old.s.world, prompts: old.s.prompts, ai: old.s.ai, modules: [economyModule as GameModule, directorModule as GameModule], state: data.state, timeline: data.timeline })
    expect(any(loaded.state.modules.director)).toMatchObject({ level: 'off', current: null })
    const x = wrap(loaded, old.fake, old.dial)
    await run(loaded, old.dial, 9)
    const strip = (cs: typeof old.fake.calls) => cs.map((c) => [c.task, c.system, c.user])
    expect(strip(old.fake.calls.slice(before))).toEqual(strip(control.fake.calls.slice(before)))
    expect(x.asks()).toHaveLength(0)
    expect(loaded.state.events.filter((e) => /^(story_pref|direction)/.test(e.type))).toEqual([])
    expect(loaded.state.records).toEqual(control.s.state.records)
    eachBranchReplays(loaded)
    expect(any(loaded.timeline.root.state.modules.director).level).toBe('off')
  })

  it('查詢 director.prefs 給畫面用', async () => {
    const x = stage()
    const q = () => moduleCtx(x.s).query<any>('director.prefs')
    expect(q()).toEqual({ level: 'normal', wish: '', avoid: '', dual: false, direction: null })
    await x.directed()
    expect(q().direction.text).toBe('樓下的人提起一件舊事。')
    x.set({ level: 'off' })
    expect(q().direction).toBeNull()
  })
})

describe('登錄', () => {
  it('題材模組目錄與魔都迷途都有', () => {
    expect(COMMON_MODULES.director).toBe(directorModule)
    expect(lustincity.modules).toContain(directorModule)
  })
})

describe('帳號與場所的風聲（M9-M10 剩餘第 9 項）', () => {
  const platform: GameModule = any({
    id: 'platform',
    name: '平台替身',
    tier: 'common',
    queries: {
      accounts: () => [{ id: 'a1', platform: 'p', name: '晚安主播', fans: 1200 }],
      find: () => ({ name: '泡泡圈' }),
      standing: () => ({ state: '限流中', text: '限流到 9/9' }),
    },
  })
  const RAID = 'organization.raid'
  const organization: GameModule = any({
    id: 'organization',
    name: '組織替身',
    tier: 'common',
    switches: [{ id: RAID, label: '有人來查場子', default: true }],
    queries: {
      all: () => ['o1', 'o2'],
      get: (_: unknown, id: string) => ({ id, name: id === 'o1' ? '霓虹酒吧' : '沒去過的店', heat: 'high' }),
      members: () => [{ org: 'o1' }],
      at: () => [],
      heat: (ctx: { isOn(id: string): boolean }) => (ctx.isOn(RAID) ? '高' : null),
    },
  })

  it('帳號與粉絲、自己待的場所的風聲給導演；查緝關掉時不給風聲、叫它別安排', async () => {
    const x = stage({ modules: [platform, organization] })
    await x.directed()
    const on = x.asks().at(-1)!.user
    expect(on).toContain('【帳號與粉絲】\n- 泡泡圈帳號「晚安主播」：粉絲 1200（限流到 9/9）')
    expect(on).toContain('【場所的風聲】\n- 霓虹酒吧：風聲高')
    expect(on).not.toContain('沒去過的店')
    expect(on).not.toContain('不安排有人來查場子')
    expect(runInstant(x.s, { type: 'set_switch', params: { id: RAID, on: false } })).toEqual({ ok: true })
    const n = x.asks().length
    await x.wait(3 * DAY)
    await x.plays(8)
    expect(x.asks().length).toBeGreaterThan(n)
    const off = x.asks().at(-1)!.user
    expect(off).not.toContain('【場所的風聲】')
    expect(off).toContain('這一局不安排有人來查場子、臨檢、把主角帶走的事。')
  })
})
