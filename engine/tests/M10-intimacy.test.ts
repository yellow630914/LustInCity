// M10-intimacy 的驗收測試（dev/work/M10-intimacy.md；ADR 0056；INV-107–109、113、115、116）：開始與資格、每次都問、
// 三條數值的算式、停下、結束與小費、一次寫完與只帶過、同一筆錢與精力壓力不記第二次、提示詞、重播、登錄。
// 測試自己帶人物與帳戶，economy、body 用真的，上班用替身，skills 大多用替身（有一條用真的）。文字一律中性。

import { describe, expect, it, vi } from 'vitest'
import type { Command, CommandSource } from '../src/core/types'
import type { ChoiceDraft, GameModule } from '../src/kernel/types'
import { bodyModule } from '../src/modules/common/body'
import { economyModule } from '../src/modules/common/economy'
import { intimacyModule } from '../src/modules/common/intimacy'
import { skillsModule } from '../src/modules/common/skills'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import type { ChoiceAnswer } from '../src/pipeline/choice'
import { narrationPrompt } from '../src/pipeline/narrate'
import { statusTabs } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { createSession, moduleCtx, type Session } from '../src/pipeline/session'
import { saveGame } from '../src/pipeline/timeline'
import { reextractTurn, regenerateTurn, rejudgeTurn, rewindTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60
const HE = 't_he'
const LIN = 't_lin'
const FAR = 't_far'
/** 賀安、林予在開局的地點；沈朗在別處；後三個不合資格 */
const PEOPLE = [
  { id: HE, name: '賀安', aliases: ['小賀', '賀先生'], age: 31, description: '話不多的熟客。' },
  { id: LIN, name: '林予', aliases: [], age: 28, description: '賀安的朋友。' },
  { id: FAR, name: '沈朗', aliases: [], age: 33, description: '住在別處。', locationId: 'fsic_1f' },
  { id: 't_under', name: '丁一', aliases: [], age: 17, description: '路過的人。' },
  { id: 't_ageless', name: '丁二', aliases: [], description: '路過的人。' },
  { id: 't_text', name: '丁三', aliases: [], age: '30', description: '路過的人。' },
]

type Cmd = { type: string; params?: Record<string, unknown> }
const c = (type: string, params: Record<string, unknown> = {}): Cmd => ({ type, params })
/** 上班的替身：引擎記收入（沒有寫是誰付的，或寫了 from） */
const wages: GameModule = {
  id: 'x.wages',
  name: '上班（替身）',
  tier: 'common',
  commands: [
    {
      type: 'x_shift', tier: 1, label: '上班', description: '上一段班', sources: ['ui'], params: { pay: '', from: '' },
      resolve(ctx, cmd, out) {
        for (const amount of cmd.params.pay as number[]) ctx.dispatch('earn', { amount, what: '工資', ...(cmd.params.from ? { from: cmd.params.from } : {}) })
        out.facts.push('上完班了')
      },
    },
    {
      type: 'x_wage', tier: 2, label: '工資到帳', description: '', sources: ['extraction'], unlisted: true, params: { pay: '' },
      resolve(ctx, cmd) {
        ctx.dispatch('earn', { amount: cmd.params.pay, what: '工資' })
      },
    },
  ],
}
const skills = (bonus: number): GameModule => any({ id: 'skills', name: '技能（替身）', tier: 'common', queries: { bonus: (_: unknown, code: unknown) => (code === 'intimacy' ? bonus : 0) } })

interface Opts {
  without?: ('economy' | 'body' | 'intimacy')[]
  more?: GameModule[]
  /** world.modules.intimacy */
  data?: unknown
  /** 真的 skills 模組的世界資料與開局的技能 */
  skills?: { data: unknown; start: unknown }
  stamina?: number
  stress?: number
}
function stage(o: Opts = {}) {
  const next: { intent: Cmd[]; extraction: Cmd[]; more: object } = { intent: [], extraction: [], more: {} }
  let answer: ChoiceAnswer | null = { option: 'steps' }
  const world = (w: World): World =>
    any({
      ...w,
      characters: Object.fromEntries(PEOPLE.map((p) => [p.id, { locationId: w.start!.locationId, ...p }])),
      modules: { economy: { currency: any(w.modules!.economy).currency }, body: any(w.modules!.body), ...(o.data ? { intimacy: o.data } : {}), ...(o.skills ? { skills: o.skills.data } : {}) },
      start: { ...w.start, npcIds: [], modules: { economy: { accounts: [{ id: 'cash', name: '現金', kind: 'cash', balance: 1000 }] }, body: { stamina: o.stamina ?? 90, stress: o.stress ?? 50 }, ...(o.skills ? { skills: o.skills.start } : {}) } },
    })
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '燈還亮著，兩個人靠得很近。',
      extraction: () => {
        const more = next.more
        next.more = {}
        if ('fail' in more) throw new Error('萃取服務掛了')
        return JSON.stringify({ narrativeLine: '兩個人在屋裡', facts: [], ...more, commands: next.extraction.splice(0) })
      },
    },
    [...[economyModule, bodyModule, intimacyModule].filter((m: any) => !o.without?.includes(m.id)), wages, ...(o.more ?? [])] as GameModule[],
    { world },
  )
  const onChoice = vi.fn(async (_d: ChoiceDraft) => answer)
  /** 玩家說一句，意圖解析送 intent，寫完正文萃取送 extraction */
  const say = (input: string, intent: Cmd[] = [], extraction: Cmd[] = [], more: object = {}) => {
    Object.assign(next, { intent: [...intent], extraction: [...extraction], more })
    return runTurn(s, input, { onChoice })
  }
  /** 開始：玩家挑 option，價錢那一格填 price（沒寫＝空白） */
  const start = (option: 'steps' | 'once' | 'fade' = 'steps', price?: number, params: Record<string, unknown> = {}, extraction: Cmd[] = []) => {
    answer = { option, ...(price !== undefined ? { field: price } : {}) }
    return say('我靠過去。', [c('start_intimate', { with: HE, ...(price !== undefined ? { price } : {}), ...params })], extraction)
  }
  const step = (l: Partial<Levels> = {}, extraction: Cmd[] = []) => say('我靠近一點。', [c('intimate_step', { ...NEUTRAL, ...l })], extraction)
  const steps = async (n: number, l: Partial<Levels> = {}) => { for (let i = 0; i < n; i++) await step(l) }
  const end = (extraction: Cmd[] = [], more: object = {}) => say('先到這裡吧。', [c('end_scene')], extraction, more)
  const again = (extraction: Cmd[], more: object = {}) => {
    Object.assign(next, { intent: [], extraction: [...extraction], more })
    return reextractTurn(s)
  }
  /** 上一段班（按鈕）：引擎記 pay 的每一筆，寫完正文萃取送 extraction */
  const shift = (pay: number[], extraction: Cmd[], from?: string) => {
    Object.assign(next, { intent: [], extraction: [...extraction], more: {} })
    return runTurn(s, '', { commands: [any(c('x_shift', { pay, ...(from ? { from } : {}) }))], intent: false })
  }
  /** 最近一次送給這個任務的整份提示詞 */
  const prompt = (task: string) => { const r = fake.calls.filter((x) => String(x.task) === task).at(-1)!; return `${r.system}\n${r.user}` }
  /** 下一次意圖解析與萃取送的指令（重生成、重新判定這種不經過 say 的） */
  const reply = (extraction: Cmd[], intent: Cmd[] = []) => void Object.assign(next, { extraction: [...extraction], intent: [...intent] })
  return { s, fake, say, start, step, steps, end, again, reply, shift, prompt, onChoice, choose: (a: ChoiceAnswer | null) => void (answer = a) }
}

interface Levels { initiative: number; intensity: number; fit: number; mine: number }
const NEUTRAL: Levels = { initiative: 0, intensity: 1, fit: 0, mine: 0 }
/** 提示詞裡某一段的內容 */
const part = (text: string, title: string) => text.split(`【${title}】`).slice(1).map((x) => x.split('\n【')[0]!).join('\n')
const slice = (s: Session) => any(s.state.modules.intimacy)
const now = (s: Session) => slice(s).now
const mode = (s: Session) => s.state.scene?.mode
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
/** 帳本裡的收入（撤銷掉的不在帳本） */
const income = (s: Session): { amount: number; what: string; party?: string }[] => {
  const live = new Set(any(s.state.modules.economy).ledger.map((t: any) => t.id))
  return s.state.events.filter((e) => e.type === 'money_earned' && live.has(any(e.payload.tx).id)).map((e) => any(e.payload.tx))
}
const amounts = (s: Session) => income(s).map((t) => t.amount)
const cash = (s: Session): number => q(s, 'economy.balance')
/** 這一輪精力、壓力各改了多少（一筆一筆） */
const bodyMoves = (s: Session, type: 'stamina_changed' | 'stress_changed', turn = s.state.turn) => s.state.events.filter((e) => e.type === type && e.turn === turn).map((e) => any(e.payload).delta as number)
const facts = (s: Session): string => {
  const b = any(s.state.events.filter((e) => e.type === 'turn_resolved').at(-1)!.payload).brief
  return [...b.facts, ...(b.rejected ?? [])].join('\n')
}
const refused = (s: Session) => turnChanges(s).filter((x) => x.kind === 'rejected').map((x) => x.text)
/** 只跑判定（不經過問玩家那一步，不補環境時間） */
const judge = (s: Session, source: CommandSource, ...cmds: Cmd[]) => resolveCommands(s, cmds.map((x, i): Command => ({ id: `x${i}`, params: {}, ...x, source, tier: 1, chosen: true })), { ambient: false })
const clamp = (n: number) => Math.min(100, Math.max(0, n))

/** 工單 §3 的算式（對照用） */
function expected(run: Levels[], bonus = 0, lead = 50) {
  const goal = { '-1': 20, '0': 55, '1': 85 } as Record<string, number>
  const m = { lead, me: { heat: 10, joy: 40 }, them: { heat: 10, joy: 40 }, peaks: 0 }
  for (const l of run) {
    m.lead = clamp(m.lead + l.initiative * 8)
    for (const [who, like, extra] of [['me', l.mine, 0], ['them', l.fit, 50 * bonus]] as const) {
      const p = m[who]
      p.heat = clamp(p.heat + (l.intensity === 0 ? -5 : l.intensity * 8 + like * 4))
      p.joy += (clamp(goal[String(like)]! + extra) - p.joy) / 3
      if (p.heat >= 100) { p.heat = 40; p.joy = clamp(p.joy + 10); m.peaks++ }
    }
  }
  return m
}
const close = (got: any, want: ReturnType<typeof expected>, msg = '') => {
  for (const [a, b] of [[got.lead, want.lead], [got.me.heat, want.me.heat], [got.me.joy, want.me.joy], [got.them.heat, want.them.heat], [got.them.joy, want.them.joy]]) expect(a, msg).toBeCloseTo(b, 6)
  expect(got.peaks, msg).toBe(want.peaks)
}
const times = (n: number, l: Partial<Levels> = {}): Levels[] => Array.from({ length: n }, () => ({ ...NEUTRAL, ...l }))

// ---- 開始 ----

describe('開始：只有玩家開口，而且問過才開始', () => {
  it('玩家的話：問一次，挑了一段一段來才進入；進入的那一輪不結算', async () => {
    const { s, start, onChoice } = stage()
    await start('steps', 2000)
    expect(onChoice).toHaveBeenCalledTimes(1)
    expect(mode(s)).toBe('intimate')
    expect(s.state.scene!.participants).toEqual([HE])
    expect(now(s)).toMatchObject({ with: [HE], price: 2000, lead: 40, me: { heat: 10, joy: 40 }, them: { heat: 10, joy: 40 }, peaks: 0, rounds: 0 })
    expect([bodyMoves(s, 'stamina_changed'), amounts(s)]).toEqual([[], []])
    eachBranchReplays(s)
  })

  it('按鈕送的也一樣要問；沒有談價錢時主導從 50 開始', async () => {
    const { s, onChoice } = stage()
    await runTurn(s, '', { commands: [any(c('start_intimate', { with: '小賀' }))], intent: false, onChoice })
    expect(onChoice).toHaveBeenCalledTimes(1)
    expect(now(s)).toMatchObject({ with: [HE], lead: 50 })
    expect(now(s).price).toBeUndefined()
  })

  it('INV-116：先不要、沒有可以挑的畫面 → 不開始，正文知道停在這裡', async () => {
    const { s, start, onChoice } = stage()
    onChoice.mockResolvedValueOnce(null)
    await start('steps', 2000)
    expect(mode(s)).toBeUndefined()
    expect(facts(s)).toContain('主角沒有往下走，停在這裡')
    const b = stage()
    await runTurn(b.s, '', { commands: [any(c('start_intimate', { with: HE }))], intent: false })
    expect(mode(b.s)).toBeUndefined()
    expect(b.s.state.events.some((e) => e.type.startsWith('intimate_') || e.type === 'scene_started')).toBe(false)
  })

  it('INV-108：萃取、系統、導演送的一律拒絕', () => {
    for (const source of ['extraction', 'system', 'director'] as const) {
      const { s } = stage()
      for (const style of ['steps', 'once', 'fade']) expect(judge(s, source, c('start_intimate', { with: HE, style, price: 2000 })).rejected, `${source} ${style}`).toHaveLength(1)
      expect([mode(s), slice(s).due ?? null, amounts(s)], source).toEqual([undefined, null, []])
    }
  })

  it('萃取寫的開始也進不了（整輪跑一次），變化裡看得到', async () => {
    const { s, say, onChoice } = stage()
    await say('聊聊天。', [], [c('start_intimate', { with: HE, style: 'steps' })])
    expect([mode(s), onChoice.mock.calls.length]).toEqual([undefined, 0])
  })

  it('INV-107：不合資格、沒建檔、不在場、兩個人其中一個不行 → 整筆拒絕', async () => {
    const cases: [unknown, boolean, RegExp?][] = [
      // 參與者、會不會跳視窗、理由
      ['t_under', false],
      ['丁一', false],
      ['t_ageless', false],
      ['t_text', false],
      ['沒見過的人', false, /沒有指明是和哪一位/],
      ['', false, /沒有指明是和哪一位/],
      [undefined, false, /沒有指明是和哪一位/],
      [[HE, 't_under'], false],
      [[HE, '沒見過的人'], false, /沒有指明是和哪一位/],
      ['pc', false],
    ]
    for (const [who, asked, why] of cases) {
      for (const style of ['steps', 'once', 'fade'] as const) {
        const { s, start, onChoice } = stage()
        // 模型在參數裡自己寫年齡也沒有用
        await start(style, 2000, { with: who, age: 30, ages: [30] })
        const at = `${JSON.stringify(who)} ${style}`
        expect(onChoice.mock.calls.length > 0, at).toBe(asked)
        expect([mode(s), slice(s).due ?? null, slice(s).now ?? null, amounts(s)], at).toEqual([undefined, null, null, []])
        if (why) expect(facts(s), at).toMatch(why)
        // 理由會進正文的提示詞：不寫年齡（16 章 §1.2）
        expect(facts(s), at).not.toMatch(/歲|年齡/)
      }
      // 就算繞過問的那一步，判定時照樣擋
      const { s } = stage()
      expect(judge(s, 'intent', c('start_intimate', { with: who, style: 'steps' })).rejected, JSON.stringify(who)).toHaveLength(1)
      expect(mode(s)).toBeUndefined()
    }
  })

  it('AI-72：對象寫成房間代號、現場只有一個人：就是那個人，照樣先問', async () => {
    for (const who of ['loc_n36', '對方', '', undefined]) {
      const { s, start, onChoice } = stage()
      for (const id of [LIN, 't_under', 't_ageless', 't_text']) any(s.world).characters[id].locationId = 'fsic_1f'
      await start('steps', 2000, { with: who })
      expect(onChoice, String(who)).toHaveBeenCalledTimes(1)
      expect(any(onChoice.mock.calls[0]![0]).title, String(who)).toContain('賀安')
      expect(s.state.scene?.participants, String(who)).toEqual([HE])
    }
    // 現場沒有人、或不只一個人：照舊不猜；寫到認得的人但他不在，也不換人
    const none = stage()
    for (const id of [HE, LIN, 't_under', 't_ageless', 't_text']) any(none.s.world).characters[id].locationId = 'fsic_1f'
    await none.start('steps', undefined, { with: 'loc_n36' })
    expect([mode(none.s), facts(none.s)]).toEqual([undefined, expect.stringContaining('沒有指明是和哪一位')])
    const away = stage()
    for (const id of [LIN, 't_under', 't_ageless', 't_text']) any(away.s.world).characters[id].locationId = 'fsic_1f'
    await away.start('steps', undefined, { with: FAR })
    expect([mode(away.s), away.onChoice.mock.calls.length]).toEqual([undefined, 0])
    // 現場唯一的那個人不合資格：一樣擋下
    const young = stage()
    for (const id of [HE, LIN, 't_ageless', 't_text']) any(young.s.world).characters[id].locationId = 'fsic_1f'
    await young.start('steps', undefined, { with: 'loc_n36' })
    expect([mode(young.s), young.onChoice.mock.calls.length]).toEqual([undefined, 0])
  })

  it('INV-107：不在主角身邊的人不行，不跳視窗，理由寫名字；只是被提到、遠端聯絡的不算；他來了就可以', async () => {
    const { s, start, say, onChoice } = stage()
    await start('steps', undefined, { with: FAR })
    expect(mode(s)).toBeUndefined()
    expect(facts(s)).toContain('沈朗')
    await start('steps', undefined, { with: [HE, FAR] })
    expect(mode(s)).toBeUndefined()
    for (const role of ['mentioned', 'remote']) {
      await say('說到沈朗。', [], [], { characters: [{ id: FAR, role }] })
      await start('steps', undefined, { with: FAR })
      expect(mode(s), role).toBeUndefined()
    }
    expect(onChoice).not.toHaveBeenCalled()
    // 上一筆紀要標了在場
    await say('沈朗到了。', [], [], { characters: [{ id: FAR, role: 'present' }] })
    await start('steps', undefined, { with: FAR })
    expect([mode(s), now(s).with]).toEqual(['intimate', [FAR]])
  })

  it('同一輪先走過去再開始：到了那裡再看，照樣問、挑了就開始（AI-73）', async () => {
    const { s, say, onChoice } = stage()
    await say('我過去找他，靠過去。', [c('move', { to: 'fsic_1f' }), c('start_intimate', { with: FAR })])
    expect([s.state.locationId, mode(s), onChoice.mock.calls.length]).toEqual(['fsic_1f', 'intimate', 1])
  })

  it('INV-107：玩家移除過的人不行；進行中不能移除對方，要先結束', async () => {
    const { s, start, onChoice } = stage()
    expect(runInstant(s, c('remove_person', { npcId: HE }))).toEqual({ ok: true })
    await start()
    expect([mode(s), onChoice.mock.calls.length]).toEqual([undefined, 0])
    const b = stage()
    await b.start()
    expect(runInstant(b.s, c('remove_person', { npcId: HE })).ok).toBe(false)
    expect(mode(b.s)).toBe('intimate')
  })

  it('兩個人都合資格：可以，畫面寫兩個名字；重複寫同一個人算一個', async () => {
    const { s, start, onChoice } = stage()
    await start('steps', undefined, { with: [HE, LIN, '小賀'] })
    expect(now(s).with).toEqual([HE, LIN])
    expect(onChoice.mock.calls[0]![0].title).toMatch(/賀安.*林予/)
  })

  it('已經在一段裡：再送一次不會重來，也不再問；在別的場景裡要先結束', async () => {
    const { s, start, step, onChoice } = stage()
    await start()
    await step({ fit: 1 })
    const before = structuredClone(now(s))
    await start('once', 2000)
    expect(mode(s)).toBe('intimate')
    expect(now(s).fromTurn ?? s.state.scene!.turn).toBe(before.fromTurn ?? 1)
    expect(slice(s).due ?? null).toBeNull()
    expect(onChoice).toHaveBeenCalledTimes(1)
    const show: GameModule = {
      id: 'x.show', name: '表演（替身）', tier: 'common',
      scenes: [{ id: 'x_show', label: '表演', enter: 'player' }],
      commands: [{ type: 'x_perform', tier: 1, label: '表演', description: '', sources: ['ui'], params: {}, resolve: (ctx) => ctx.scene.enter('x_show') }],
    }
    const b = stage({ more: [show] })
    judge(b.s, 'ui', c('x_perform'))
    expect(mode(b.s)).toBe('x_show')
    await b.start()
    expect(mode(b.s)).toBe('x_show')
    expect(facts(b.s)).toContain('先結束表演')
    expect(b.onChoice).not.toHaveBeenCalled()
  })
})

describe('每次都問：視窗的內容', () => {
  it('標題、三個選項、價錢那一格、先不要', async () => {
    const { start, onChoice } = stage()
    await start('steps', 2000)
    const d = onChoice.mock.calls[0]![0]
    expect(d.title).toBe('和賀安，這一段怎麼寫？')
    expect(d.options.map((o) => [o.id, o.label, o.params])).toEqual([['steps', '一段一段來', { style: 'steps' }], ['once', '一次寫完', { style: 'once' }], ['fade', '只帶過', { style: 'fade' }]])
    expect(d.options.every((o) => o.hint)).toBe(true)
    expect(d.field).toMatchObject({ param: 'price', label: '談好的價錢（沒有就留空）', value: 2000 })
    expect(d.field!.hint).toBeUndefined()
    expect(d.none).toEqual({ label: '先不要', note: '主角沒有往下走，停在這裡' })
    expect(d.preset || undefined).toBeUndefined()
  })

  it('玩家的話說了要哪一種：先標好，照樣問；挑別的就照挑的', async () => {
    const { s, start, onChoice } = stage()
    await start('steps', undefined, { style: 'fade' })
    expect(onChoice.mock.calls[0]![0].preset).toBe('fade')
    expect(mode(s)).toBe('intimate')
  })

  it('價錢：玩家改過的算數，清空就是沒有；亂寫的當成沒寫', async () => {
    const { s, say, choose } = stage()
    choose({ option: 'steps', field: 1500 })
    await say('我靠過去。', [c('start_intimate', { with: HE, price: 2000 })])
    expect(now(s).price).toBe(1500)
    const b = stage()
    await b.say('我靠過去。', [c('start_intimate', { with: HE, price: 2000 })])
    expect(now(b.s).price).toBeUndefined()
    for (const bad of [0, -5, 'abc', '', null, {}, 0.2, 1e300]) {
      const x = stage()
      await x.say('我靠過去。', [c('start_intimate', { with: HE, price: bad })])
      expect(x.onChoice.mock.calls[0]![0].field!.value, JSON.stringify(bad)).toBeUndefined()
      judge(x.s, 'ui', c('end_scene'))
      judge(x.s, 'ui', c('start_intimate', { with: HE, style: 'steps', price: bad }))
      expect(now(x.s).price, JSON.stringify(bad)).toBeUndefined()
    }
    // 模型常把數字寫成字串
    for (const good of ['2000', '2,000', '¥2,000', '2000元']) {
      const x = stage()
      await x.say('我靠過去。', [c('start_intimate', { with: HE, price: good })])
      expect(x.onChoice.mock.calls[0]![0].field!.value, good).toBe(2000)
    }
  })

  it('這一天先給過錢：價錢那一格寫會從裡面扣', async () => {
    const { say, start, onChoice } = stage()
    await say('收下。', [], [c('earn', { amount: 500, what: '訂金', from: HE })])
    await start('steps', 2000)
    expect(onChoice.mock.calls[0]![0].field!.hint).toBe('這一天已經收過他 ¥500，會從裡面扣；那是別的錢的話，把價錢加上去')
  })
})

// ---- 三條數值 ----

describe('一段一段來：每輪的算式（INV-113 的前半：換算全在引擎，不擲骰）', () => {
  it('每一格的正負、強度 0、到頂：和工單 §3 的算式相同', async () => {
    const runs: Levels[][] = [
      times(4),
      times(4, { fit: -1, mine: -1 }),
      times(4, { fit: 1, mine: 1 }),
      times(8, { initiative: 2, intensity: 2, fit: 1, mine: -1 }),
      times(9, { initiative: -2, intensity: 3, fit: -1, mine: 1 }),
      times(3, { intensity: 0 }),
      [...times(2, { intensity: 3, fit: 1 }), ...times(2, { intensity: 0, fit: 1 }), ...times(2, { initiative: -1, intensity: 3, mine: 1 })],
    ]
    for (const [i, run] of runs.entries()) {
      const { s, start, step } = stage()
      await start()
      for (const l of run) await step(l)
      close(now(s), expected(run), `第 ${i} 組`)
      expect(now(s).rounds).toBe(run.length)
      expect(mode(s)).toBe('intimate')
    }
  })

  it('ADR 0056 算過的例子（對方的滿意）', () => {
    const joy = (n: number, l: Partial<Levels>, bonus = 0) => Math.round(expected(times(n, l), bonus).them.joy)
    expect([joy(4, { fit: -1 }), joy(4, {}), joy(4, { fit: 1 }), joy(4, { fit: 1 }, 0.3), joy(8, { fit: 1, intensity: 2 })]).toEqual([24, 52, 76, 88, 96])
  })

  it('缺的等級用中性值；亂填的取整、夾進範圍；整個沒送也照中性值算', async () => {
    const cases: [Record<string, unknown> | null, Levels][] = [
      [{}, NEUTRAL],
      [null, NEUTRAL],
      [{ initiative: 9, intensity: 99, fit: 5, mine: -7 }, { initiative: 2, intensity: 3, fit: 1, mine: -1 }],
      [{ initiative: -9, intensity: -4 }, { initiative: -2, intensity: 0, fit: 0, mine: 0 }],
      [{ initiative: '1', intensity: '2', fit: 0.6, mine: 'x' }, { initiative: 1, intensity: 2, fit: 1, mine: 0 }],
      [{ initiative: null, intensity: {}, fit: [], mine: true }, NEUTRAL],
    ]
    for (const [sent, want] of cases) {
      const { s, start, say } = stage()
      await start()
      await say('繼續。', sent ? [c('intimate_step', sent)] : [])
      close(now(s), expected([want]), JSON.stringify(sent))
    }
  })

  it('上一輪的等級不沿用到下一輪', async () => {
    const { s, start, step, say } = stage()
    await start()
    await step({ initiative: 2, intensity: 3, fit: 1, mine: 1 })
    await say('繼續。')
    close(now(s), expected([{ initiative: 2, intensity: 3, fit: 1, mine: 1 }, NEUTRAL]))
  })

  it('每輪 10 分鐘、精力 − 強度 × 2；強度 0 不花精力', async () => {
    const { s, start, step } = stage()
    await start()
    for (const intensity of [0, 1, 2, 3]) {
      const t = s.state.time
      await step({ intensity })
      expect(s.state.time - t).toBe(10)
      expect(bodyMoves(s, 'stamina_changed'), String(intensity)).toEqual(intensity ? [-2 * intensity] : [])
      expect(bodyMoves(s, 'stress_changed')).toEqual([])
    }
  })

  it('到頂：告訴正文這一段還沒有結束，不離開；拖長 20 輪普通的，滿意也到不了最高一檔', async () => {
    const { s, start, step } = stage()
    await start()
    let peaks = 0
    for (let i = 0; i < 20; i++) {
      await step({ intensity: 3 })
      expect(mode(s)).toBe('intimate')
      expect(now(s).them.joy).toBeLessThan(75)
      if (now(s).peaks > peaks) {
        peaks = now(s).peaks
        expect(facts(s)).toContain('賀安到了頂點，慢慢緩下來；這一段還沒有結束')
        expect(facts(s)).toContain('主角到了頂點，慢慢緩下來；這一段還沒有結束')
      } else expect(facts(s)).not.toContain('頂點')
    }
    expect(peaks).toBeGreaterThan(4)
  }, 60_000)

  it('性愛加成：只把對方的目標往上推，每級 5；沒有 skills 時照算', async () => {
    const run = times(4, { fit: 1, mine: 1 })
    for (const bonus of [0, 0.1, 0.3]) {
      const { s, start, step } = stage({ more: [skills(bonus)] })
      await start()
      for (const l of run) await step(l)
      close(now(s), expected(run, bonus), String(bonus))
    }
    expect(moduleCtx(stage().s).gather<string[]>('skillReads').flatMap((x) => x.value)).toContain('intimacy')
  })

  it('真的 skills 模組：「性愛」因為有人在讀才列給萃取；卡片的等級加在對方的目標上', async () => {
    const data = { kinds: [{ id: 'intimacy', name: '性愛', hint: '懂得對方要什麼', waits: true }] }
    const start = { items: [{ name: '體貼', bonus: [{ to: 'intimacy', level: 2 }] }] }
    const x = stage({ more: [skillsModule as GameModule], skills: { data, start } })
    expect(q(x.s, 'skills.bonus', 'intimacy')).toBe(0.2)
    await x.say('你好。')
    expect(x.prompt('extraction')).toContain('intimacy 性愛（懂得對方要什麼）')
    await x.start()
    await x.steps(3, { fit: 1 })
    close(now(x.s), expected(times(3, { fit: 1 }), 0.2))
    const none = stage({ without: ['intimacy'], more: [skillsModule as GameModule], skills: { data, start } })
    await none.say('你好。')
    expect(none.prompt('extraction')).not.toContain('性愛')
  })

  it('這兩個指令只在這種場景裡用得到；萃取不能寫等級；「對方停下」萃取與玩家的話都能記', () => {
    const { s } = stage()
    expect(judge(s, 'intent', c('intimate_step', { ...NEUTRAL })).rejected).toHaveLength(1)
    expect(judge(s, 'extraction', c('intimate_stopped')).rejected).toHaveLength(1)
    expect(judge(s, 'intent', c('intimate_stopped')).rejected).toHaveLength(1)
    judge(s, 'ui', c('start_intimate', { with: HE, style: 'steps' }))
    expect(judge(s, 'extraction', c('intimate_step', { ...NEUTRAL, intensity: 3 })).rejected).toHaveLength(1)
    expect(judge(s, 'intent', c('intimate_stopped')).rejected).toHaveLength(0)
    expect(now(s).stopped).toBe(true)
  })
})

// ---- 停下 ----

describe('停下：和數值無關（INV-109、INV-113）', () => {
  it('對方停下：下一輪一定離開，不管數值多高；沒有小費、不記帳、不結算那一輪', async () => {
    const { s, start, steps, step, say } = stage()
    await start('steps', 2000)
    await steps(7, { fit: 1, mine: 1, intensity: 2 })
    expect(now(s).them.joy).toBeGreaterThan(80)
    await step({ fit: 1 }, [c('intimate_stopped')])
    expect([mode(s), now(s).stopped]).toEqual(['intimate', true])
    // 玩家照樣要繼續：還是離開
    const t = s.state.time
    await say('我靠近一點。', [c('intimate_step', { ...NEUTRAL, intensity: 3, fit: 1 })])
    expect([mode(s), slice(s).now ?? null]).toEqual([undefined, null])
    expect(facts(s)).toContain('對方停下來了')
    expect([amounts(s), bodyMoves(s, 'stamina_changed'), bodyMoves(s, 'stress_changed')]).toEqual([[], [], []])
    expect(s.state.time - t).toBeLessThan(10)
    eachBranchReplays(s)
  })

  it('數值在兩個極端時，能做的事完全一樣：照樣能繼續、能停、對方能停；不會因為數值自己結束', async () => {
    const outcome = async (n: number) => {
      const { s, start, step } = stage()
      await start('steps', 2000)
      const set = () => Object.assign(now(s), { lead: n, me: { heat: n * 0.9, joy: n }, them: { heat: n * 0.9, joy: n } })
      set()
      await step({ intensity: 0, fit: -1 })
      const still = mode(s)
      set()
      const rejected = [c('intimate_step', { ...NEUTRAL }), c('intimate_stopped'), c('end_scene')].map((x) => judge(s, x.type === 'intimate_stopped' ? 'extraction' : 'intent', x).rejected.length)
      return [still, rejected, mode(s)]
    }
    expect(await outcome(0)).toEqual(['intimate', [0, 0, 0], undefined])
    expect(await outcome(100)).toEqual(await outcome(0))
  })

  it('對方停下時兩邊的數值接近滿或已經滿：下一輪一樣離開、不記帳', async () => {
    for (const n of [99, 100]) {
      const { s, start, step, say } = stage()
      await start('steps', 2000)
      await step({}, [c('intimate_stopped')])
      Object.assign(now(s), { me: { heat: n, joy: n }, them: { heat: n, joy: n } })
      await say('我靠近一點。', [c('intimate_step', { ...NEUTRAL, intensity: 3, fit: 1 })])
      expect([mode(s), slice(s).now ?? null, amounts(s)], String(n)).toEqual([undefined, null, []])
    }
  })

  it('對方停下之後，那一輪玩家也說要結束（意圖解析照說明送 end_scene）：一樣算他停下的，不付、不給小費、不減壓力', async () => {
    for (const cmds of [[c('end_scene')], [c('intimate_step', { ...NEUTRAL }), c('end_scene')]]) {
      const { s, start, steps, step, say, prompt } = stage()
      await start('steps', 2000)
      await steps(6, { fit: 1, mine: 1 })
      await step({ fit: 1 }, [c('intimate_stopped')])
      await say('好，不要了。', cmds, [c('earn', { amount: 700, what: '賀安給的', from: HE })])
      expect(mode(s)).toBeUndefined()
      expect([amounts(s), bodyMoves(s, 'stress_changed')]).toEqual([[700], []])
      expect(facts(s)).not.toMatch(/記帳|小費/)
      expect(prompt('narration')).toContain('這一段在這裡結束。')
      eachBranchReplays(s)
    }
  })

  it('對方停下的那一輪：正文寫了付多少就照記', async () => {
    const { s, start, steps, step, say } = stage()
    await start('steps', 2000)
    await steps(2)
    await step({}, [c('intimate_stopped')])
    await say('好。', [], [c('earn', { amount: 800, what: '賀安給的', from: HE }), c('modify_stress', { delta: 5 })])
    expect([mode(s), amounts(s), bodyMoves(s, 'stress_changed')]).toEqual([undefined, [800], [5]])
  })

  it('INV-113：「停下來了」那一行不能撤銷，下一輪一定離開', async () => {
    const { s, start, steps, step, say } = stage()
    await start('steps', 2000)
    await steps(3, { fit: 1 })
    await step({}, [c('intimate_stopped')])
    const line = turnChanges(s).find((x) => x.text.includes('停下來'))!
    expect(line.undoable).toBe(false)
    expect(undoChange(s, line.eventId).ok).toBe(false)
    await say('我靠近一點。', [c('intimate_step', { ...NEUTRAL })])
    expect([mode(s), amounts(s)]).toEqual([undefined, []])
  })

  it('INV-113：萃取漏記、下一輪玩家的話補上：和結束同一輪時算對方停下，順序先後都一樣', async () => {
    for (const cmds of [[c('intimate_stopped'), c('end_scene')], [c('end_scene'), c('intimate_stopped')], [c('intimate_stopped'), c('intimate_step', { ...NEUTRAL })], [c('intimate_stopped')]]) {
      const at = cmds.map((x) => x.type).join()
      const { s, start, steps, say, prompt } = stage()
      await start('steps', 2000)
      await steps(4, { fit: 1, mine: 1 })
      expect(prompt('intent'), at).toContain('或上一段正文裡賀安已經停下、離開、不願意繼續時，送這個，不要只送 end_scene')
      await say('好，先這樣。', cmds)
      expect([mode(s), amounts(s), bodyMoves(s, 'stress_changed')], at).toEqual([undefined, [], []])
      expect(facts(s), at).not.toMatch(/記帳|小費|現在沒有/)
      expect(prompt('narration'), at).toContain('這一段在這裡結束。')
      eachBranchReplays(s)
    }
  })

  it('玩家任何一輪都能停：第一輪就停也可以，不扣任何東西', async () => {
    for (const rounds of [0, 1, 3]) {
      const { s, start, steps, end } = stage({ stress: 50 })
      await start('steps', 2000)
      await steps(rounds, { fit: -1, mine: -1 })
      const [money, body] = [cash(s), structuredClone(any(s.state.modules.body))]
      await end()
      expect(mode(s), String(rounds)).toBeUndefined()
      expect(cash(s), String(rounds)).toBeGreaterThanOrEqual(money)
      expect([any(s.state.modules.body).stamina, any(s.state.modules.body).stress], String(rounds)).toEqual([body.stamina, body.stress])
    }
  })

  it('畫面上的結束按鈕（不經過意圖解析）和說出來一樣：結算、正文知道結束了', async () => {
    const { s, start, steps, prompt } = stage()
    await start('steps', 2000)
    await steps(4, { fit: 1 })
    await runTurn(s, '', { commands: [any(c('end_scene'))], intent: false })
    expect([mode(s), amounts(s)]).toEqual([undefined, [2400]])
    expect(prompt('narration')).toContain('這一段在這裡結束。')
  })

  it('同一輪結束的那一句與等級一起送：照結束，不多算一輪', async () => {
    const { s, start, steps, say } = stage()
    await start()
    await steps(2)
    const t = s.state.time
    await say('先到這裡。', [c('intimate_step', { ...NEUTRAL, intensity: 3 }), c('end_scene')])
    expect(mode(s)).toBeUndefined()
    expect(bodyMoves(s, 'stamina_changed')).toEqual([])
    expect(s.state.time - t).toBeLessThan(10)
  })
})

// ---- 結束與記帳 ----

/** 對方的滿意剛好落在這裡的一段（直接放進狀態，再由玩家結束） */
async function endWith(joy: number, o: Opts & { price?: number; mine?: number } = {}) {
  const x = stage(o)
  await x.start('steps', 'price' in o ? o.price : 2000)
  await x.step()
  now(x.s).them.joy = joy
  now(x.s).me.joy = o.mine ?? 40
  await x.end()
  return x
}

describe('玩家結束：價錢與小費一次記、壓力', () => {
  it('四個檔次的邊界；一筆記完，寫含多少小費與是誰付的', async () => {
    // 帶小數時先取整再比
    for (const [joy, tip] of [[0, 0], [49, 0], [49.4, 0], [49.5, 200], [50, 200], [64, 200], [64.6, 400], [65, 400], [79, 400], [80, 600], [100, 600]] as const) {
      const { s } = await endWith(joy)
      expect(amounts(s), String(joy)).toEqual([2000 + tip])
      expect(income(s)[0]!.party, String(joy)).toBe(HE)
      expect(income(s)[0]!.what, String(joy)).toBe(tip ? `和賀安（含小費 ¥${tip}）` : '和賀安')
      expect(facts(s), String(joy)).toContain(`付了談好的 ¥2,000${tip ? `，另外給 ¥${tip}` : ''}（已經記帳）`)
      expect(facts(s)).toContain(`賀安${joy < 34.5 ? '不太合意' : joy < 64.5 ? '還算合意' : '很滿足'}；`)
    }
  })

  it('小費四捨五入到 10 元；檔次可以由世界資料改', async () => {
    expect(amounts((await endWith(70, { price: 1234 })).s)).toEqual([1234 + 250])
    expect(amounts((await endWith(50, { price: 30 })).s)).toEqual([30])
    const data = { tips: [{ from: 60, rate: 0.5 }] }
    expect(amounts((await endWith(59, { data })).s)).toEqual([2000])
    expect(amounts((await endWith(60, { data })).s)).toEqual([3000])
    // 寫壞的列略過；整個寫壞就用預設
    expect(amounts((await endWith(60, { data: { tips: [{ from: 'x', rate: 9 }, null, ...data.tips] } })).s)).toEqual([3000])
    for (const tips of ['多給一點', [], [{ rate: 1 }]]) expect(amounts((await endWith(60, { data: { tips } })).s), JSON.stringify(tips)).toEqual([2200])
  })

  it('沒有談價錢：什麼錢都不記，判定結果不提錢；正文寫他付的照記', async () => {
    const { s } = await endWith(90, { price: undefined })
    expect(amounts(s)).toEqual([])
    expect(facts(s)).toContain('賀安很滿足')
    expect(facts(s)).not.toMatch(/¥|記帳/)
    const x = stage()
    await x.start()
    await x.steps(4, { fit: 1 })
    await x.end([c('earn', { amount: 300, what: '打車錢', from: HE })])
    expect(amounts(x.s)).toEqual([300])
  })

  it('壓力看主角自己的滿意：70 以上 −8、50 以上 −4、低的不動；不因為數值改好感', async () => {
    for (const [mine, delta] of [[100, [-8]], [70, [-8]], [69.6, [-8]], [69, [-4]], [50, [-4]], [49.4, []], [49, []], [0, []]] as const) {
      const { s } = await endWith(60, { mine })
      expect(bodyMoves(s, 'stress_changed'), String(mine)).toEqual(delta)
    }
    const { s } = await endWith(100, { mine: 100 })
    expect(s.state.events.some((e) => /relation|affinity|trust/.test(e.type))).toBe(false)
  })

  it('還沒進行過任何一輪就結束：引擎不記，正文寫了付錢照記', async () => {
    const { s, start, end } = stage()
    await start('steps', 2000)
    await end([c('earn', { amount: 500, what: '賀安給的', from: HE }), c('modify_stress', { delta: -3 })])
    expect([mode(s), amounts(s), bodyMoves(s, 'stress_changed')]).toEqual([undefined, [500], [-3]])
  })

  it('別的事打斷（不是玩家結束的）：引擎不記，正文寫了付多少照記', async () => {
    const intrude: GameModule = {
      id: 'x.intrude', name: '敲門（替身）', tier: 'common',
      initState: () => ({ on: false }),
      events: { x_knock: (st, e) => void (any(st.modules['x.intrude']).on = e.payload.on) },
      commands: [{ type: 'x_arm', tier: 1, label: '等人敲門', description: '', sources: ['ui'], params: {}, resolve: (ctx) => void ctx.emit('x_knock', { on: true }) }],
      ticks: [{ id: 'x.knock', interval: 'on_time_advance', run(ctx) { if (any(ctx.state.modules['x.intrude']).on && ctx.scene.current) { ctx.emit('x_knock', { on: false }); ctx.scene.exit('有人敲門') } } }],
    }
    const { s, start, steps, step } = stage({ more: [intrude] })
    await start('steps', 2000)
    await steps(3, { fit: 1 })
    judge(s, 'ui', c('x_arm'))
    await step({ fit: 1 }, [c('earn', { amount: 600, what: '賀安先給的', from: HE })])
    expect(mode(s)).toBeUndefined()
    expect(amounts(s)).toEqual([600])
    expect(facts(s)).not.toContain('已經記帳')
    expect(slice(s).now ?? null).toBeNull()
  })

  it('沒有 economy、body、skills 時略過那一段，其他照常', async () => {
    const a = stage({ without: ['economy', 'body'] })
    await a.start('steps', 2000)
    await a.steps(4, { fit: 1, mine: 1 })
    close(now(a.s), expected(times(4, { fit: 1, mine: 1 }), 0, 40))
    await a.end()
    expect(mode(a.s)).toBeUndefined()
    expect(facts(a.s)).toContain('賀安很滿足')
    expect(facts(a.s)).not.toMatch(/¥|記帳/)
    await a.start('once', 2000, {}, [c('intimate_done')])
    expect([mode(a.s), refused(a.s)]).toEqual([undefined, []])
  })

  it('哪幾輪是親密場景（插圖走成人的路由）：場景裡、一次寫完、只帶過；其他輪不是', async () => {
    const inTurn = (s: Session) => moduleCtx(s).query('intimacy.inTurn', s.state.records.at(-1)!.id)
    const a = stage()
    await a.say('我看看四周。')
    expect(inTurn(a.s)).toBe(false)
    await a.start('steps')
    expect(inTurn(a.s)).toBe(true)
    await a.step()
    expect(inTurn(a.s)).toBe(true)
    await a.end()
    await a.say('我看看四周。')
    expect(inTurn(a.s)).toBe(false)
    for (const style of ['once', 'fade'] as const) {
      const b = stage()
      await b.start(style)
      expect(inTurn(b.s), style).toBe(true)
    }
  })

  it('兩個人：錢記一筆', async () => {
    const { s, start, steps, end } = stage()
    await start('steps', 2000, { with: [HE, LIN] })
    await steps(4, { fit: 1 })
    await end([c('earn', { amount: 1000, what: '林予的份', from: LIN }), c('earn', { amount: 1000, what: '賀安的份', from: HE })])
    expect(amounts(s)).toEqual([2400])
  })
})

describe('先前已經收過的錢從裡面扣', () => {
  const paid = async (x: ReturnType<typeof stage>, ...ns: number[]) => { for (const n of ns) await x.say('收下。', [], [c('earn', { amount: n, what: '他先給的', from: HE })]) }
  const finish = async (x: ReturnType<typeof stage>) => { await x.start('steps', 2000); await x.steps(4, { fit: 1 }); await x.end() }

  it('先付清：只記小費；只付訂金、分兩次付：記剩下的；付得比談好的多也不倒扣', async () => {
    for (const [ns, last, text] of [
      [[2000], 400, '談好的 ¥2,000 先前付過了，另外給 ¥400（已經記帳）'],
      [[500], 1900, '付了剩下的 ¥1,500，另外給 ¥400（已經記帳）'],
      [[500, 700], 1200, '付了剩下的 ¥800，另外給 ¥400（已經記帳）'],
      [[2600], 400, '談好的 ¥2,000 先前付過了，另外給 ¥400（已經記帳）'],
    ] as const) {
      const x = stage()
      await paid(x, ...ns)
      await finish(x)
      expect(amounts(x.s), String(ns)).toEqual([...ns, last])
      expect(facts(x.s), String(ns)).toContain(text)
    }
  })

  it('先付清又沒有小費：不多記一筆 0 元，正文寫了他付的也不再記', async () => {
    const x = stage()
    await paid(x, 2000)
    await x.start('steps', 2000)
    await x.steps(4, { fit: -1 })
    await x.end([c('earn', { amount: 2000, what: '費用', from: HE })])
    expect(amounts(x.s)).toEqual([2000])
    expect(facts(x.s)).toContain('先前付過了')
  })

  it('別人給的、系統記的（上班）、撤銷過的、超過 24 小時的不扣', async () => {
    const x = stage()
    await x.say('收下。', [], [c('earn', { amount: 500, what: '還我的', from: LIN })])
    await runTurn(x.s, '', { commands: [any(c('x_shift', { pay: [300], from: HE }))], intent: false })
    await paid(x, 700)
    const line = turnChanges(x.s).find((l) => l.text.includes('700'))!
    expect(undoChange(x.s, line.eventId).ok).toBe(true)
    await finish(x)
    expect(amounts(x.s).at(-1)).toBe(2400)
    const y = stage()
    await paid(y, 500)
    judge(y.s, 'ui', c('wait', { minutes: DAY + 30 }))
    await finish(y)
    expect(amounts(y.s)).toEqual([500, 2400])
  })

  it('從這一段開始的時候往前算 24 小時：視窗說會扣的，中間過了幾輪照樣扣', async () => {
    const x = stage()
    await paid(x, 500)
    judge(x.s, 'ui', c('wait', { minutes: DAY - 15 }))
    await x.start('steps', 2000)
    expect(x.onChoice.mock.calls[0]![0].field!.hint).toContain('¥500')
    await x.steps(4, { fit: 1 })
    await x.end()
    expect(amounts(x.s)).toEqual([500, 1900])
  })

  it('一天內第二段：上一次結算之前收的不再扣；兩段之間另外收的才扣', async () => {
    const x = stage({ stamina: 100 })
    await paid(x, 500)
    await finish(x)
    await finish(x)
    expect(amounts(x.s)).toEqual([500, 1900, 2400])
    await paid(x, 800)
    await finish(x)
    expect(amounts(x.s).slice(3)).toEqual([800, 1600])

    // 收錢和上一次結算在同一分鐘：算上一次的
    const y = stage()
    judge(y.s, 'intent', c('earn', { amount: 500, what: '訂金', from: HE }), c('start_intimate', { with: HE, style: 'once', fit: 1, price: 2000 }))
    judge(y.s, 'extraction', c('intimate_done'))
    expect(amounts(y.s)).toEqual([500, 1900])
    await y.start('once', 2000, { fit: 1 }, [c('intimate_done')])
    expect(amounts(y.s)).toEqual([500, 1900, 2400])
  })

  it('進行中他先付了一部分：照記，結束時從裡面扣', async () => {
    const x = stage()
    await x.start('steps', 2000)
    await x.step({ fit: 1 }, [c('earn', { amount: 500, what: '先給一點', from: HE })])
    expect(amounts(x.s)).toEqual([500])
    await x.steps(3, { fit: 1 })
    await x.end()
    expect(amounts(x.s)).toEqual([500, 1900])
  })

  it('撤銷記帳那一行之後，「已收」的起點一起退回：下一次照樣扣', async () => {
    const x = stage({ stamina: 100 })
    await paid(x, 500)
    await x.start('once', 2000, { fit: 1 }, [c('intimate_done')])
    expect(amounts(x.s)).toEqual([500, 1900])
    const line = turnChanges(x.s).find((l) => l.undoable && l.kind === 'change' && l.source === 'extraction')!
    const tally = () => Object.values((x.s.state.modules as any).intimacy.log ?? {}) as { count: number; paidCount: number; paid: number }[]
    expect(tally()).toMatchObject([{ count: 1, paidCount: 1, paid: 2400 }])
    expect(undoChange(x.s, line.eventId).ok).toBe(true)
    expect(tally()).toEqual([])
    expect(amounts(x.s)).toEqual([500])
    await x.start('once', 2000, { fit: 1 }, [c('intimate_done')])
    expect(amounts(x.s)).toEqual([500, 1900])
    eachBranchReplays(x.s)
  })

  it('一次寫完也一樣扣', async () => {
    const x = stage()
    await paid(x, 500)
    await x.start('once', 2000, { fit: 1 }, [c('intimate_done')])
    expect(amounts(x.s)).toEqual([500, 1900])
  })
})

// ---- 一次寫完、只帶過 ----

describe('一次寫完、只帶過：同一組算式連算四輪，寫成了才記', () => {
  it('不進場景；結果和一段一段來用同樣等級跑四輪相同', async () => {
    for (const style of ['once', 'fade'] as const) {
      for (const l of [{}, { fit: 1, mine: 1 }, { initiative: 2, intensity: 3, fit: 1, mine: -1 }, { fit: -1 }] as Partial<Levels>[]) {
        const a = stage()
        const time = a.s.state.time
        await a.start(style, 2000, { ...NEUTRAL, ...l }, [c('intimate_done')])
        expect([mode(a.s), slice(a.s).now ?? null], style).toEqual([undefined, null])
        expect(a.s.state.events.some((e) => e.type === 'scene_started')).toBe(false)
        const b = stage()
        await b.start('steps', 2000)
        await b.steps(4, l)
        await b.end()
        expect(amounts(a.s), `${style} ${JSON.stringify(l)}`).toEqual(amounts(b.s))
        expect(any(a.s.state.modules.body).stress).toBe(any(b.s.state.modules.body).stress)
        expect(any(a.s.state.modules.body).stamina).toBe(any(b.s.state.modules.body).stamina)
        expect(a.s.state.time).toBeGreaterThanOrEqual(time)
      }
    }
  }, 60_000)

  it('正文寫成反悔（萃取送停下）：錢、精力、壓力都不記，下一輪再送也沒有用；正文寫的照記', async () => {
    const { s, start, say } = stage()
    await start('once', 2000, { fit: 1, mine: 1 }, [c('intimate_stopped'), c('earn', { amount: 300, what: '打車錢', from: HE }), c('modify_stamina', { delta: -5 }), c('modify_stress', { delta: 5 })])
    expect([amounts(s), bodyMoves(s, 'stamina_changed'), bodyMoves(s, 'stress_changed')]).toEqual([[300], [-5], [5]])
    await say('聊聊天。', [], [c('intimate_done')])
    expect(amounts(s)).toEqual([300])
    expect([bodyMoves(s, 'stamina_changed'), bodyMoves(s, 'stress_changed')]).toEqual([[], []])
    eachBranchReplays(s)
  })

  it('沒有開始過、送兩次、玩家的話送 intimate_done：都不會多記', async () => {
    const { s, start, say } = stage()
    await say('聊聊天。', [c('intimate_done')], [c('intimate_done')])
    expect(amounts(s)).toEqual([])
    await start('fade', 2000, { fit: 1 }, [c('intimate_done'), c('intimate_done')])
    expect([amounts(s), bodyMoves(s, 'stamina_changed')]).toEqual([[2400], [-8]])
  })

  it('撤銷記帳那一行：錢、精力、壓力一起退回（ADR 0050）', async () => {
    const { s, start } = stage()
    const before = [cash(s), any(s.state.modules.body).stamina, any(s.state.modules.body).stress]
    await start('once', 2000, { fit: 1, mine: 1 }, [c('intimate_done')])
    expect(cash(s)).toBe(1000 + 2400)
    const line = turnChanges(s).find((x) => x.undoable && x.kind === 'change' && x.source === 'extraction')!
    expect(undoChange(s, line.eventId).ok).toBe(true)
    expect([cash(s), any(s.state.modules.body).stamina, any(s.state.modules.body).stress]).toEqual(before)
    eachBranchReplays(s)
  })
})

// ---- 不記第二次（INV-115） ----

describe('INV-115：同一筆錢、精力、壓力只記一次', () => {
  const E = (amount: number, more: object = {}) => c('earn', { amount, what: '諮詢費', from: HE, ...more })
  const WAYS: [string, Cmd[]][] = [
    ['2,000 一筆', [E(2000)]],
    ['2,000＋200', [E(2000), E(200, { what: '打車錢' })]],
    ['2,000＋400', [E(2000), E(400, { what: '陪伴費' })]],
    ['2,400 一筆', [E(2400)]],
    ['2,200 一筆', [E(2200)]],
    ['只寫小費 400', [E(400)]],
  ]

  it('一次寫完：試寫的每一種寫法，intimate_done 在前在後都只有引擎那一筆', async () => {
    for (const [name, cmds] of WAYS) {
      for (const list of [[c('intimate_done'), ...cmds], [...cmds, c('intimate_done')]]) {
        const { s, start } = stage()
        await start('once', 2000, { fit: 1 }, list)
        expect(amounts(s), name).toEqual([2400])
        expect(cash(s), name).toBe(3400)
      }
    }
  })

  it('一段一段來結束那一輪也是', async () => {
    for (const [name, cmds] of WAYS) {
      const { s, start, steps, end } = stage()
      await start('steps', 2000)
      await steps(4, { fit: 1 })
      await end(cmds)
      expect(amounts(s), name).toEqual([2400])
    }
  })

  it('是誰付的：id、名字、別名、沒寫但名目裡有名字或別名，都認得', async () => {
    for (const p of [{ from: HE }, { from: '賀安' }, { from: '小賀' }, { from: '賀先生' }, { from: undefined, what: '賀安給的' }, { from: '', what: '小賀的紅包' }]) {
      const { s, start } = stage()
      await start('fade', 2000, { fit: 1 }, [E(777, p), c('intimate_done')])
      expect(amounts(s), JSON.stringify(p)).toEqual([2400])
      expect(refused(s).some((t) => t.includes('賀安這一輪付的錢已經一起記了，¥777 沒有另外記')), JSON.stringify(p)).toBe(true)
    }
  })

  it('不相干的收入：別人付同樣的金額照記；同一個人的另一筆不記，但是看得到，下一輪玩家自己說的照記', async () => {
    const { s, start, say } = stage()
    await start('once', 2000, { fit: 1 }, [c('intimate_done'), E(2400, { from: LIN, what: '還我的' }), E(500, { what: '還我的' })])
    expect(amounts(s).sort((a, b) => a - b)).toEqual([2400, 2400])
    expect(refused(s).join('\n')).toContain('¥500 沒有另外記')
    await say('他還我的五百我收好了。', [E(500, { what: '還我的' })])
    expect(amounts(s)).toContain(500)
  })

  it('同一個人答應以後每個月固定給：照固定收入的規矩直接記、通知，不受影響', async () => {
    const { s, start, steps, end } = stage()
    await start('steps', 2000)
    await steps(4, { fit: 1 })
    await end([E(2400), c('add_income', { name: '賀安的贊助', amount: 3000, every: 'month', dueDay: 30 })])
    expect(amounts(s)).toEqual([2400])
    expect((moduleCtx(s) as any).query('economy.incomes')).toMatchObject([{ name: '賀安的贊助', amount: 3000 }])
    expect(turnChanges(s).flatMap((x) => (x.notice ? [x.notice] : [])).join()).toContain('¥3,000')
  })

  it('名目裡沒有名字、也沒寫是誰：只剩金額可以比，不一樣的照記', async () => {
    const { s, start } = stage()
    await start('once', 2000, { fit: 1 }, [c('intimate_done'), E(2400, { from: undefined }), E(120, { from: undefined, what: '賣掉舊外套' })])
    expect(amounts(s)).toEqual([2400, 120])
  })

  it('沒有談價錢：引擎沒有記錢，他付的照記；精力與壓力照樣不重複', async () => {
    const { s, start } = stage()
    await start('once', undefined, { fit: 1, mine: 1 }, [c('modify_stress', { delta: -10 }), E(300), c('modify_stamina', { delta: -20 }), c('intimate_done')])
    expect([amounts(s), bodyMoves(s, 'stamina_changed'), bodyMoves(s, 'stress_changed')]).toEqual([[300], [-8], [-8]])
  })

  it('精力與壓力：進行中、結束、寫成了的那一輪都由引擎算；理由寫給人看；身體狀態照記', async () => {
    const more = [c('modify_stamina', { delta: -20 }), c('modify_stress', { delta: -10 }), c('add_status_tag', { name: '肩膀痠', hours: 6 })]
    const { s, start, step, steps, end } = stage()
    await start('steps', 2000)
    await step({ intensity: 2 }, more)
    expect([bodyMoves(s, 'stamina_changed'), bodyMoves(s, 'stress_changed')]).toEqual([[-4], []])
    expect(refused(s).filter((t) => t.includes('這一輪的精力和壓力已經算好了'))).toHaveLength(2)
    expect(any(s.state.modules.body).statuses.map((t: any) => t.name)).toContain('肩膀痠')
    await steps(3, { fit: 1, mine: 1 })
    await end(more.slice(0, 2))
    expect([bodyMoves(s, 'stamina_changed'), bodyMoves(s, 'stress_changed')]).toEqual([[], [-8]])
  })

  it('那一輪正文寫到睡著：睡覺照記', async () => {
    const { s, start } = stage({ stamina: 60 })
    await start('fade', 2000, { fit: 1 }, [c('intimate_done'), c('record_sleep', { hours: 6 })])
    expect(amounts(s)).toEqual([2400])
    expect(s.state.events.some((e) => e.type === 'slept')).toBe(true)
  })

  it('結束之後的下一輪一切照舊', async () => {
    const { s, start, steps, end, say } = stage()
    await start('steps', 2000)
    await steps(2)
    await end()
    const n = amounts(s).length
    await say('隔天早上。', [], [E(2000), c('modify_stamina', { delta: -5 }), c('modify_stress', { delta: 5 })])
    expect(amounts(s).slice(n)).toEqual([2000])
    expect([bodyMoves(s, 'stamina_changed'), bodyMoves(s, 'stress_changed')]).toEqual([[-5], [5]])
  })
})

describe('只剩金額可以比的收入（上班、發薪）', () => {
  /** 沒有載入 intimacy 也一樣（這是 economy 自己的規則） */
  const afterShift = async (pay: number[], extraction: Cmd[], from?: string, without: Opts['without'] = ['intimacy']) => {
    const x = stage({ without })
    await x.say('準備上班。')
    await x.shift(pay, extraction, from)
    return x
  }

  it('撤銷掉的系統收入不拿來比：同樣金額再記照記', async () => {
    const x = stage()
    await x.say('收工了。', [], [c('x_wage', { pay: 300 })])
    const line = turnChanges(x.s).find((l) => l.undoable && l.text.includes('300'))!
    expect(undoChange(x.s, line.eventId).ok).toBe(true)
    expect(amounts(x.s)).toEqual([])
    judge(x.s, 'extraction', c('earn', { amount: 300, what: '薪水' }))
    expect(income(x.s).map((t) => t.what)).toEqual(['薪水'])
    eachBranchReplays(x.s)
  })

  it('同樣的金額、或那幾筆的合計：不記；不一樣的照記', async () => {
    expect(amounts((await afterShift([300], [c('earn', { amount: 300, what: '薪水' })])).s)).toEqual([300])
    expect(amounts((await afterShift([300, 80], [c('earn', { amount: 380, what: '薪水和小費' })])).s)).toEqual([300, 80])
    expect(amounts((await afterShift([300, 80], [c('earn', { amount: 80, what: '小費' })])).s)).toEqual([300, 80])
    expect(amounts((await afterShift([300], [c('earn', { amount: 50, what: '客人多給的' })])).s)).toEqual([300, 50])
  })

  it('一筆只抵一筆：同金額的第二筆照記；玩家自己說收到的不比金額', async () => {
    const pay = (what: string) => c('earn', { amount: 300, what })
    expect(amounts((await afterShift([300], [pay('薪水'), pay('客人給的')])).s)).toEqual([300, 300])
    const x = await afterShift([300], [])
    judge(x.s, 'intent', pay('朋友還我的'))
    expect(amounts(x.s)).toEqual([300, 300])
  })

  it('兩邊都寫了是誰付的而且不同人：不是同一筆', async () => {
    expect(amounts((await afterShift([300], [c('earn', { amount: 300, what: '還我的', from: LIN })], HE)).s)).toEqual([300, 300])
    expect(amounts((await afterShift([300], [c('earn', { amount: 300, what: '工資', from: HE })], HE)).s)).toEqual([300])
  })

  it('同一輪沒有系統記的收入：萃取送幾筆記幾筆，精力與壓力照記', async () => {
    const x = stage({ without: ['intimacy'] })
    await x.say('收拾東西。', [], [c('earn', { amount: 300, what: '賣舊書' }), c('earn', { amount: 300, what: '賣舊燈' }), c('modify_stamina', { delta: -5 }), c('modify_stress', { delta: 5 })])
    expect([amounts(x.s), bodyMoves(x.s, 'stamina_changed'), bodyMoves(x.s, 'stress_changed')]).toEqual([[300, 300], [-5], [5]])
  })
})

// ---- 提示詞與畫面 ----

describe('提示詞與狀態欄', () => {
  const NUMBERS = /主導度|興奮度|滿意度|小費檔/
  /** 某個標題的那一段（到下一個【標題】為止） */
  const GONE = ['這一段是親密場景', '現在是親密場景', '此刻：', '這一段還沒有結束：', '這一段在這裡結束', '剛結束的一段', 'intimate_step', 'intimate_stopped', 'intimate_done']

  /** 試寫過的定稿（dev/work/M10-prompt.md §2），一字不改；{名字} 是賀安。P4–P6、E2 在後面幾條 */
  const TEXT = {
    start: [
      '主角和某人開始一段親密的互動。只有在對方已經答應或主動、而且玩家這一輪表示要繼續時才用。玩家只是邀請、試探、調情，或對方還沒回應時不要用，正文會寫對方怎麼反應。遊戲會先問玩家要怎麼寫，不用替玩家決定。',
      '對方要付給主角的錢，前文已經談好數字才寫；組織派的班不寫',
      '玩家這一輪自己說了要哪一種才寫（steps 一步一步來、once 一次寫完、fade 帶過）',
      '【這一輪的等級】',
    ],
    levels: [
      'initiative：這一步誰在帶，-2 全由對方、0 差不多、2 全由主角。',
      'intensity：0 停下來說話或休息、1 溫和、2 投入、3 激烈。',
      'fit：對方喜不喜歡這樣，看他的態度與筆記：-1 不喜歡、0 看不出來、1 喜歡。',
      'mine：主角自己喜不喜歡，只看玩家怎麼說：-1 勉強、0 沒說、1 喜歡。',
    ],
    narration: [
      '這一段是親密場景，和賀安。玩家一輪說一步：',
      '- 只寫玩家這一輪說的事和賀安的反應，停在還在進行的時刻，下一步留給玩家。',
      '- 不收尾：不寫結束、事後、睡著、天亮，不跳時間，不替這一段作總結。要結束時遊戲會另外寫明。',
      '- 主角只做玩家這一輪說的那一件事。玩家沒說的動作（例：動手脫衣服、換個地方）、話和決定，不替主角寫；賀安問了主角什麼，就停在問完的地方，不替主角點頭或回答。',
      '- 賀安照自己的性格、和主角的關係、今天的處境反應：可以主動、猶豫、提要求，也可以說不要或停下來。說了就真的停，不寫成半推半就。主角說停，賀安也停。',
      '- 兩個人都清醒而且願意，這一段才繼續。',
      '這只說明現在的氣氛，寫進神情與反應就好，不要寫成程度或評語，也不要照抄這幾個詞。賀安要不要繼續，看他這個人和剛才發生的事，和這幾句無關。',
    ],
    intent: ['現在是親密場景（和賀安）。玩家要停下、離開、睡覺、做別的事，想跳過剩下的，或上一段正文裡賀安已經停下、離開 → end_scene。其他情形每一輪都一定要送一次 intimate_step（這個指令沒有列在上面的清單，可以直接用；玩家只說一個動作、沒有別的指令時也要送），params 寫【這一輪的等級】的四個整數，例：{"initiative":1,"intensity":1,"fit":0,"mine":0}。只是歇一下、喘口氣、說說話，還在這一段：也送 intimate_step，intensity 寫 0。'],
    extraction: ['這一段還沒有結束：關係、態度、經歷和錢，等結束那一輪一起記。現在只記時間、衣著、物品和身上看得到的狀態。', '正文寫了賀安停下來、離開或不願意繼續時，用 intimate_stopped。猶豫、撒嬌、放慢不算。'],
  }

  it('文字和試寫過的定稿一字不差；開始的那一輪正文就有這一段，篇幅 400–900 字', async () => {
    const { start, step, prompt } = stage()
    const has = (task: string, lines: string[]) => { for (const t of lines) expect(prompt(task), t).toContain(t) }
    await start('steps', 2000)
    has('intent', [...TEXT.start, ...TEXT.levels])
    has('narration', TEXT.narration)
    has('extraction', TEXT.extraction)
    expect(prompt('narration')).toMatch(/400\D+900/)
    await step()
    has('intent', [...TEXT.levels, ...TEXT.intent])
    has('narration', TEXT.narration)
    has('extraction', TEXT.extraction)
  })

  it('進行中：三段都在，正文只有文字，沒有任何數字與數值的名稱', async () => {
    const { s, start, step, prompt } = stage()
    await start('steps', 2000)
    await step({ initiative: 2, intensity: 2, fit: 1, mine: -1 })
    await step({ initiative: 2, intensity: 3, mine: -1 })
    const body = part(prompt('narration'), '親密場景')
    expect(body).toContain('這一段是親密場景，和賀安。玩家一輪說一步：')
    expect(body).toContain('說了就真的停，不寫成半推半就。主角說停，賀安也停。')
    expect(body).toContain('兩個人都清醒而且願意，這一段才繼續。')
    expect(now(s).lead).toBe(72)
    expect(body).toContain('此刻：主角帶著節奏。賀安漸漸投入，還算合意。')
    expect(body).toContain('賀安要不要繼續，看他這個人和剛才發生的事，和這幾句無關。')
    expect(body).not.toMatch(/\d|¥/)
    for (const t of ['intent', 'narration', 'extraction']) expect(prompt(t), t).not.toMatch(NUMBERS)
    expect(prompt('intent')).toContain('現在是親密場景（和賀安）')
    expect(prompt('intent')).toContain('也送 intimate_step，intensity 寫 0')
    // 判斷合不合意要看得到他的態度與筆記
    expect(part(prompt('intent'), '親密場景')).toContain('話不多的熟客')
    expect(prompt('extraction')).toContain('這一段還沒有結束：關係、態度、經歷和錢，等結束那一輪一起記')
    expect(prompt('extraction')).toContain('正文寫了賀安停下來、離開或不願意繼續時，用 intimate_stopped')
  })

  it('換成文字的界線：≤35／≥65、<30／≥65、<35／≥65', async () => {
    for (const [lead, heat, joy, text] of [
      [35, 29, 34, '此刻：賀安帶著節奏。賀安還很平靜，不太合意。'],
      [36, 30, 35, '此刻：你來我往。賀安漸漸投入，還算合意。'],
      [64, 64, 64, '此刻：你來我往。賀安漸漸投入，還算合意。'],
      [65, 65, 65, '此刻：主角帶著節奏。賀安很投入，很滿足。'],
    ] as const) {
      const { s, start } = stage()
      await start()
      Object.assign(now(s), { lead, them: { heat, joy } })
      expect(narrationPrompt(s, '繼續', any({ facts: [] }), '').user).toContain(text)
    }
  })

  it('結束那一輪：正文與萃取多一段，附從開始到現在每一輪的紀要；再下一輪一字不剩', async () => {
    const { s, start, steps, end, say, prompt } = stage()
    await say('聊聊天。', [], [], { narrativeLine: '開始之前的事' })
    await start('steps', 2000)
    await steps(2, { fit: 1 })
    await end()
    expect(prompt('narration')).toContain('這一段在這裡結束。正文寫怎麼停下來、緊接著的片刻和賀安的反應；可以寫事後，時間照常往前。')
    expect(prompt('narration')).toContain('（已經記帳）')
    expect(prompt('narration')).not.toContain('此刻：')
    const read = part(prompt('extraction'), '剛結束的親密場景')
    expect(read).toContain('整段一起記一次：關係與態度有沒有變；第一次的經歷（同一類只記一次）；留下的身體狀態。')
    expect(read).toContain('判定結果寫「已經記帳」的錢、精力和壓力不要再記。')
    expect(read.split('兩個人在屋裡')).toHaveLength(4)
    expect(read).not.toContain('開始之前的事')
    await say('走到窗邊。')
    for (const t of ['intent', 'narration', 'extraction']) for (const g of GONE) expect(prompt(t).includes(g), `${t}：${g}`).toBe(false)
    expect(slice(s).now ?? null).toBeNull()
  })

  it('一次寫完、只帶過：正文先知道結果，寫明中途不想就不算；沒談價錢時不寫錢', async () => {
    const a = stage()
    await a.start('once', 2000, { fit: 1 }, [c('intimate_done')])
    expect(a.prompt('narration')).toContain('這一段在這一篇裡寫完整，從開始寫到結束，可以寫事後。在這之前過去的時間用兩三句帶過，篇幅留給這一段；這一篇的最後一段要已經是結束之後。玩家沒說的重大決定不替主角做。')
    expect(a.prompt('narration')).toContain('寫到結束時的樣子：')
    expect(a.prompt('narration')).toMatch(/賀安很滿足。付了談好的 ¥2,000，另外給 ¥400/)
    // 還沒記：不能寫已經記帳
    expect(a.prompt('narration')).not.toContain('已經記帳')
    expect(a.prompt('narration')).toContain('賀安中途不想繼續，就照實寫成停下來，上面的結果不算。')
    expect(a.prompt('extraction')).toContain('這一輪在 commands 裡一定要送下面其中一個（不用參數），不能兩個都不送：')
    const b = stage()
    await b.start('fade', undefined, { fit: 1 }, [c('intimate_done')])
    expect(b.prompt('narration')).toContain('寫到開始就轉場，不寫過程，接著寫之後。玩家沒說的重大決定不替主角做。')
    expect(b.prompt('narration')).not.toContain('從開始寫到結束')
    expect(part(b.prompt('narration'), '親密場景')).not.toMatch(/\d|¥/)
    expect(b.prompt('extraction')).toContain('{"type":"intimate_done"}：精力、壓力由遊戲記')
    await b.say('走到窗邊。')
    for (const t of ['narration', 'extraction']) for (const g of [...GONE, '寫到結束時的樣子', '寫到開始就轉場']) expect(b.prompt(t).includes(g), `${t}：${g}`).toBe(false)
  })

  it('沒用到時：正文與萃取的提示詞和沒載入這個模組時一字不差，意圖解析只多開始的說明', async () => {
    const [a, b] = [stage(), stage({ without: ['intimacy'] })]
    for (const x of [a, b]) { await x.say('你好。'); await x.say('坐一下。') }
    for (const t of ['narration', 'extraction']) expect(a.prompt(t), t).toBe(b.prompt(t))
    expect(a.prompt('intent')).toContain('start_intimate')
    expect(a.prompt('intent')).toContain('玩家只是邀請、試探、調情，或對方還沒回應時不要用')
    expect(a.prompt('intent')).toContain('fit：對方喜不喜歡這樣，看他的態度與筆記：-1 不喜歡、0 看不出來、1 喜歡。')
    expect(part(a.prompt('narration'), '親密場景')).toBe('')
    expect(statusTabs(a.s)).toEqual(statusTabs(b.s))
  })

  it('狀態欄：只在場景中有一組，排在最上面，數值條與文字', async () => {
    const { s, start, step, end } = stage()
    const group = () => statusTabs(s).flatMap((t: any) => t.groups ?? []).find((g: any) => g.id === 'intimacy.intimate')
    // 排在那一頁的最上面
    const top = () => statusTabs(s).some((t: any) => t.groups?.[0]?.id === 'intimacy.intimate')
    expect(group()).toBeUndefined()
    await start('steps', 2000)
    await step({ initiative: 1, fit: 1 })
    const items = any(group()).items as any[]
    expect(top()).toBe(true)
    expect(items.filter((i) => i.kind === 'meter').map((i) => [i.label, i.value, i.max])).toEqual([['主導', 48, 100], ['興奮・你', 18, 100], ['興奮・賀安', 22, 100], ['滿意・你', 45, 100], ['滿意・賀安', 55, 100]])
    expect(items[0].note).toBe('你來我往')
    const text = items.map((i) => i.text ?? '').join('\n')
    expect(text).toMatch(/第 1 輪・\d+ 分鐘/)
    expect(text).toContain('談好 ¥2,000')
    await end()
    expect(group()).toBeUndefined()
  })
})

// ---- 重播、重來、存檔 ----

describe('重播、重生成、重新判定、再記一次、存讀檔', () => {
  it('每一步都能重播；同樣的等級算兩次結果相同', async () => {
    const run = async () => {
      const x = stage()
      await x.start('steps', 2000)
      await x.steps(3, { initiative: 1, intensity: 2, fit: 1 })
      await x.end([c('earn', { amount: 2000, from: HE, what: '費用' })])
      eachBranchReplays(x.s)
      return coreOf(x.s.state)
    }
    expect(await run()).toEqual(await run())
  })

  it('重生成正文：不再問，數值與錢不變；倒回：回到上一輪的樣子', async () => {
    const x = stage()
    await x.start('steps', 2000)
    await x.steps(2, { fit: 1 })
    const at = structuredClone(now(x.s))
    await regenerateTurn(x.s, { onChoice: x.onChoice })
    expect(now(x.s)).toEqual(at)
    await x.end()
    expect(amounts(x.s)).toEqual([2400])
    await regenerateTurn(x.s, { onChoice: x.onChoice })
    expect(amounts(x.s)).toEqual([2400])
    expect(x.onChoice).toHaveBeenCalledTimes(1)
    rewindTurn(x.s)
    expect([mode(x.s), now(x.s), amounts(x.s)]).toEqual(['intimate', at, []])
    eachBranchReplays(x.s)
  })

  it('一次寫完的那一輪：重生成後寫成反悔就沒有錢，換回原來的版本錢也回來', async () => {
    const x = stage()
    await x.start('once', 2000, { fit: 1 }, [c('intimate_done')])
    expect(amounts(x.s)).toEqual([2400])
    x.reply([c('intimate_stopped')])
    await regenerateTurn(x.s, { onChoice: x.onChoice })
    expect(amounts(x.s)).toEqual([])
    switchVersion(x.s, turnVersions(x.s)[0]!.versionId)
    expect(amounts(x.s)).toEqual([2400])
    eachBranchReplays(x.s)
  })

  it('重新判定開始的那一輪：再問一次，照新挑的', async () => {
    const x = stage()
    await runTurn(x.s, '', { commands: [any(c('start_intimate', { with: HE }))], intent: false, onChoice: x.onChoice })
    expect(mode(x.s)).toBe('intimate')
    x.choose(null)
    await rejudgeTurn(x.s, { onChoice: x.onChoice })
    expect(x.onChoice).toHaveBeenCalledTimes(2)
    expect(mode(x.s)).toBeUndefined()
    eachBranchReplays(x.s)
  })

  it('重新判定結束的那一輪：錢還是一筆，壓力也是', async () => {
    const x = stage()
    await x.start('steps', 2000)
    await x.steps(4, { fit: 1, mine: 1 })
    await runTurn(x.s, '', { commands: [any(c('end_scene'))], intent: false })
    await rejudgeTurn(x.s, { onChoice: x.onChoice })
    expect([mode(x.s), amounts(x.s), bodyMoves(x.s, 'stress_changed')]).toEqual([undefined, [2400], [-8]])
    eachBranchReplays(x.s)
  })

  it('再記一次（ADR 0060）：沒記到的這次才入帳，記過的再記一次還是一筆', async () => {
    const x = stage()
    await x.start('once', 2000, { fit: 1 }, [c('intimate_stopped')])
    expect(amounts(x.s)).toEqual([])
    await x.again([c('earn', { amount: 2000, what: '費用', from: HE }), c('intimate_done')])
    expect(amounts(x.s)).toEqual([2400])
    await x.again([c('intimate_done'), c('modify_stamina', { delta: -9 })])
    expect([amounts(x.s), bodyMoves(x.s, 'stamina_changed')]).toEqual([[2400], [-8]])
    eachBranchReplays(x.s)
  })

  it('再記一次：一段一段來結束那一輪，錢不變；提示詞照樣有整段的紀要', async () => {
    const x = stage()
    await x.start('steps', 2000)
    await x.steps(4, { fit: 1 })
    await x.end()
    await x.again([c('earn', { amount: 2400, what: '費用', from: HE }), c('modify_stress', { delta: -10 })])
    expect([amounts(x.s), bodyMoves(x.s, 'stress_changed')]).toEqual([[2400], [-4]])
    expect(x.prompt('extraction')).toContain('剛結束的一段')
    eachBranchReplays(x.s)
  })

  it('進行中存讀檔接得下去；沒有這個模組的舊存檔讀得進來、也能開始', async () => {
    const x = stage()
    await x.start('steps', 2000)
    await x.step({ fit: 1 })
    const l = saveAndLoad(x.s)
    expect(coreOf(l.state)).toEqual(coreOf(x.s.state))
    judge(l, 'ui', c('end_scene'))
    expect(amounts(l)).toEqual(amounts(x.s).concat(now(x.s).them.joy >= 50 ? 2200 : 2000))
    const old = stage({ without: ['intimacy'] })
    await old.say('你好。')
    const data = JSON.parse(JSON.stringify(saveGame(old.s))) as ReturnType<typeof saveGame>
    const s = createSession({ world: old.s.world, prompts: old.s.prompts, ai: old.s.ai, modules: [...old.s.kernel.modules.filter((m) => m.tier !== 'core'), intimacyModule as GameModule], state: data.state, timeline: data.timeline })
    judge(s, 'ui', c('start_intimate', { with: HE, style: 'steps' }))
    expect([mode(s), now(s).with]).toEqual(['intimate', [HE]])
  })
})

// ---- 人走開了 ----

describe('主角走開或睡了：離開場景，照玩家結束算', () => {
  const ended = async (go: (x: ReturnType<typeof stage>) => Promise<unknown>) => {
    const x = stage()
    await x.start('steps', 2000)
    await x.steps(4, { fit: 1 })
    await go(x)
    return x
  }

  it('用說的走到別處、用按鈕走（安靜的一輪）：不跟著走、不算那一輪，價錢與小費照記，正文與萃取照常寫', async () => {
    const ways: [string, (x: ReturnType<typeof stage>) => Promise<unknown>][] = [
      ['說的', (x) => x.say('我下樓。', [c('move', { to: 'fsic_1f' }), c('intimate_step', { ...NEUTRAL, intensity: 3 })])],
      ['按鈕', (x) => runTurn(x.s, '', { commands: [any(c('move', { to: 'fsic_1f' }))], intent: false, quiet: true })],
    ]
    for (const [name, go] of ways) {
      const x = await ended(go)
      expect([x.s.state.locationId, mode(x.s), slice(x.s).now ?? null], name).toEqual(['fsic_1f', undefined, null])
      expect([amounts(x.s), bodyMoves(x.s, 'stamina_changed')], name).toEqual([[2400], []])
      expect(x.prompt('narration'), name).toContain('主角走開了，和賀安的這一段到這裡結束')
      expect(x.prompt('narration'), name).toContain('這一段在這裡結束。')
      expect(x.prompt('extraction'), name).toContain('剛結束的一段')
      eachBranchReplays(x.s)
    }
  })

  it('睡覺的指令、正文寫到睡著：離開', async () => {
    const a = await ended((x) => x.say('我睡了。', [c('sleep', { hours: 6 })]))
    expect([mode(a.s), amounts(a.s)]).toEqual([undefined, [2400]])
    expect(a.prompt('narration')).toContain('主角睡下了，和賀安的這一段到這裡結束')
    const b = await ended((x) => x.step({ fit: 1 }, [c('record_sleep', { hours: 6 })]))
    expect(mode(b.s)).toBe('intimate')
    await b.say('早。', [c('intimate_step', { ...NEUTRAL })])
    expect(mode(b.s)).toBeUndefined()
    expect(amounts(b.s)).toHaveLength(1)
    eachBranchReplays(a.s)
    eachBranchReplays(b.s)
  })

  it('還沒算過任何一輪就走開：引擎不記', async () => {
    const { s, start, say } = stage()
    await start('steps', 2000)
    await say('我下樓。', [c('move', { to: 'fsic_1f' })])
    expect([mode(s), amounts(s)]).toEqual([undefined, []])
  })
})

describe('開始前的其他限制', () => {
  it('狀態標籤擋著（拘留中）：不問、不開始；世界的拘留清單有這個指令', async () => {
    const { s, start, onChoice } = stage()
    judge(s, 'system', c('add_status_tag', { name: '拘留中', hours: 240, blocks: ['start_intimate'] }))
    await start('steps', 2000)
    expect([mode(s), onChoice.mock.calls.length]).toEqual([undefined, 0])
    expect(facts(s)).toContain('拘留中，現在做不了')
    expect(any(testSession({}).session.world.modules!.organization).raid.held.blocks).toContain('start_intimate')
  })

  it('價錢大到帳務收不了：當沒寫，不寫「已經記帳」', async () => {
    const { s, start, steps, end } = stage()
    await start('steps', 9007199254740000)
    await steps(2, { fit: 1 })
    expect(now(s).price).toBeUndefined()
    await end()
    expect(amounts(s)).toEqual([])
    expect(facts(s)).not.toContain('記帳')
  })
})

// ---- 登錄 ----

describe('登錄在魔都迷途', () => {
  it('全部題材模組一起：開始、一輪、結束、下一輪都跑得完；沒有資料問題；結束後提示詞不留東西', async () => {
    expect(lustincity.modules.map((m) => m.id)).toContain('intimacy')
    const queue: Cmd[][] = [[c('start_intimate', { with: HE, price: 2000 })], [c('intimate_step', { ...NEUTRAL, fit: 1 })], [c('end_scene')], []]
    const { session: s, fake } = testSession(
      { intent: () => JSON.stringify({ commands: queue.shift() ?? [] }), narration: '燈還亮著，兩個人靠得很近。', extraction: '{"narrativeLine":"兩個人在屋裡","facts":[],"commands":[]}' },
      [...lustincity.modules],
      { world: (w) => ({ ...w, characters: { ...w.characters, [HE]: any({ ...PEOPLE[0], locationId: w.start!.locationId }) } }) },
    )
    expect(s.kernel.dataProblems(s.world)).toEqual([])
    const onChoice = async () => ({ option: 'steps', field: 2000 })
    await runTurn(s, '我靠過去。', { onChoice })
    expect(mode(s)).toBe('intimate')
    await runTurn(s, '我靠近一點。', { onChoice })
    expect(now(s).rounds).toBe(1)
    await runTurn(s, '先到這裡吧。', { onChoice })
    expect(mode(s)).toBeUndefined()
    // 一輪普通的合意：滿意 55，小費 10%
    expect(income(s).filter((t) => t.party === HE).map((t) => t.amount)).toEqual([2200])
    await runTurn(s, '走到窗邊。', { onChoice })
    for (const task of ['intent', 'narration', 'extraction']) {
      const last = fake.calls.filter((x) => String(x.task) === task).at(-1)!
      for (const g of ['這一段是親密場景', '現在是親密場景', '這一段還沒有結束：', '剛結束的一段']) expect(`${last.system}\n${last.user}`.includes(g), `${task}：${g}`).toBe(false)
    }
    eachBranchReplays(s)
  })
})

// ---- 回歸：dev/bugs/2026-12-23-AI-24、70、71、80 ----

describe('AI-71：一次寫完、只帶過，回報「做完了」才記；兩個都沒回報就不記', () => {
  const booked = (s: Session) => s.state.events.filter((e) => e.type === 'intimate_booked').length
  const fresh = async (extraction: Cmd[] = [], more: object = {}, style: 'once' | 'fade' = 'once') => {
    const x = stage()
    x.choose({ option: style, field: 2000 })
    await x.say('我靠過去。', [c('start_intimate', { with: HE, price: 2000, fit: 1, mine: 1 })], extraction, more)
    return x
  }
  const all = (s: Session) => [amounts(s), bodyMoves(s, 'stamina_changed'), booked(s)]
  const lines = (s: Session) => turnChanges(s).map((l) => l.text).join('｜')
  const MISSED = '和賀安的這一段沒有記成做完：錢、精力、壓力都還沒算（要算的話，做下一步之前按「再記一次」）'
  const DONE = [[2400], [-8], 1]
  const NOTHING = [[], [], 0]

  it('兩個都沒回報：不記、不扣、不收，變化裡寫沒有記成做完；下一輪回報也不算', async () => {
    for (const style of ['once', 'fade'] as const) {
      const x = await fresh([], {}, style)
      expect(all(x.s), style).toEqual(NOTHING)
      expect(bodyMoves(x.s, 'stress_changed')).toEqual([])
      expect(lines(x.s)).toContain(MISSED)
      await x.say('走到窗邊。', [], [c('intimate_done')])
      expect(amounts(x.s)).toEqual([])
      expect(lines(x.s)).not.toContain('沒有記成做完')
      eachBranchReplays(x.s)
    }
  })

  it('兩個都沒回報、萃取自己寫了同一筆錢與壓力：也不收', async () => {
    const x = await fresh([c('earn', { amount: 2000, what: '費用', from: HE }), c('modify_stress', { delta: -5 })])
    expect(all(x.s)).toEqual(NOTHING)
    expect(bodyMoves(x.s, 'stress_changed')).toEqual([])
    expect(lines(x.s)).toContain(MISSED)
    // 擋下來的那幾行不能說已經記過了
    expect(lines(x.s)).toContain('收入：費用 ¥2,000：這一段記成做完時由遊戲一起算，¥2,000 沒有另外記')
    expect(lines(x.s)).toContain('壓力變化：這一段記成做完時由遊戲一起算')
    expect(lines(x.s)).not.toContain('已經')
  })

  it('意圖解析在開始的同一輪寫收入：擋下的理由不說已經記過，做不做完都成立', async () => {
    for (const [extraction, got] of [[[], []], [[c('intimate_done')], [2400]]] as [Cmd[], number[]][]) {
      const x = stage()
      x.choose({ option: 'once', field: 2000 })
      await x.say('我靠過去。', [c('start_intimate', { with: HE, price: 2000, fit: 1, mine: 1 }), c('earn', { amount: 2000, what: '費用', from: HE })], extraction)
      expect(amounts(x.s)).toEqual(got)
      expect(lines(x.s)).toContain('這一段記成做完時由遊戲一起算，¥2,000 沒有另外記')
      expect(lines(x.s)).not.toContain('已經一起記了')
    }
  })

  it('沒有談價錢：那一行不提錢', async () => {
    const x = stage()
    x.choose({ option: 'fade' })
    await x.say('我靠過去。', [c('start_intimate', { with: HE })])
    expect(lines(x.s)).toContain('和賀安的這一段沒有記成做完：精力、壓力都還沒算（要算的話，做下一步之前按「再記一次」）')
  })

  it('回報寫完（含回報兩次）：一次，結果寫進紀要，沒有「沒有記成」那一行', async () => {
    const x = await fresh([c('intimate_done'), c('intimate_done')])
    expect(all(x.s)).toEqual(DONE)
    expect(x.s.state.records.at(-1)!.text).toContain('（已經記帳）')
    expect(lines(x.s)).not.toContain('沒有記成做完')
  })

  it('回報停下：不記、不付，紀要知道；正文寫付了多少照記；和「寫完了」同時回報、不論先後都算停下', async () => {
    for (const list of [[c('intimate_stopped')], [c('intimate_done'), c('intimate_stopped')], [c('intimate_stopped'), c('intimate_done')]]) {
      const x = await fresh([...list, c('earn', { amount: 500, what: '打車錢', from: HE }), c('modify_stress', { delta: 5 })])
      const how = list.map((l) => l.type).join()
      expect(all(x.s), how).toEqual([[500], [], 0])
      expect(bodyMoves(x.s, 'stress_changed'), how).toEqual([5])
      expect(x.s.state.records.at(-1)!.text, how).toContain('賀安停下來了')
      expect(lines(x.s), how).not.toContain('沒有記成做完')
      await x.say('走到窗邊。', [], [c('intimate_done')])
      expect(amounts(x.s), how).toEqual([500])
      eachBranchReplays(x.s)
    }
  })

  it('寫在最外層的 true、空物件也收下；兩個都寫以停下為準', async () => {
    for (const more of [{ intimate_done: true }, { intimate_done: {} }]) {
      const x = await fresh([], more)
      expect(all(x.s), JSON.stringify(more)).toEqual(DONE)
    }
    for (const more of [{ intimate_stopped: true }, { intimate_stopped: {} }, { intimate_done: true, intimate_stopped: true }]) {
      const x = await fresh([], more)
      expect(all(x.s), JSON.stringify(more)).toEqual(NOTHING)
      expect(lines(x.s), JSON.stringify(more)).toContain('賀安停下來了')
    }
    // false 不是回報
    const x = await fresh([], { intimate_done: false, intimate_stopped: false })
    expect(all(x.s)).toEqual(NOTHING)
    expect(lines(x.s)).toContain(MISSED)
  })

  it('萃取整個失敗：不記；再記一次回報做完才記一筆，再記出停下或什麼都沒回報就不記', async () => {
    const x = await fresh([], { fail: true })
    expect(all(x.s)).toEqual(NOTHING)
    expect(lines(x.s)).toContain(MISSED)
    await x.again([c('intimate_done')])
    expect(all(x.s)).toEqual(DONE)
    expect(lines(x.s)).not.toContain('沒有記成做完')
    await x.again([c('intimate_done')])
    expect(all(x.s)).toEqual(DONE)
    await x.again([c('intimate_stopped')])
    expect(all(x.s)).toEqual(NOTHING)
    await x.again([])
    expect(all(x.s)).toEqual(NOTHING)
    eachBranchReplays(x.s)
  })

  it('重生成寫成了就記；切回原版、重新判定、回到這輪之前、存讀檔：各分支照自己的回報', async () => {
    const x = await fresh()
    x.reply([c('intimate_done')])
    await regenerateTurn(x.s, { onChoice: x.onChoice })
    expect(all(x.s)).toEqual(DONE)
    switchVersion(x.s, turnVersions(x.s)[0]!.versionId)
    expect(all(x.s)).toEqual(NOTHING)
    switchVersion(x.s, turnVersions(x.s)[1]!.versionId)
    expect(all(x.s)).toEqual(DONE)
    expect(amounts(saveAndLoad(x.s))).toEqual([2400])
    x.reply([], [c('start_intimate', { with: HE, price: 2000, fit: 1, mine: 1 })])
    await rejudgeTurn(x.s, { onChoice: x.onChoice })
    expect(all(x.s)).toEqual(NOTHING)
    x.reply([c('intimate_done')], [c('start_intimate', { with: HE, price: 2000, fit: 1, mine: 1 })])
    await rejudgeTurn(x.s, { onChoice: x.onChoice })
    expect(all(x.s)).toEqual(DONE)
    rewindTurn(x.s)
    expect(all(x.s)).toEqual(NOTHING)
    eachBranchReplays(x.s)
  })

  it('給萃取的字句：一定要送其中一個；沒有談價錢不提錢和小費', async () => {
    const text = (money: string) =>
      [
        '這一輪在 commands 裡一定要送下面其中一個（不用參數），不能兩個都不送：',
        `做完了（寫到結束，或轉場到結束之後）→ {"type":"intimate_done"}：${money}精力、壓力由遊戲記，不要再用別的指令記。做完之後賀安才離開、接電話、睡著的，也是這一個。猶豫、撒嬌、放慢、停一下又繼續到最後，也算做完了。`,
        '沒有做完 → {"type":"intimate_stopped"}：賀安沒答應、說先去做別的事還沒開始、中途不想繼續，或被電話、別人、突發的事打斷之後沒有再繼續，寫到這一篇最後都還沒做完；這一輪的正文不是故事（例：說不能寫）也送這一個。',
      ].join('\n')
    const a = await fresh([c('intimate_done')])
    expect(a.prompt('extraction')).toContain(text('錢、小費、'))
    const b = stage()
    await b.start('fade', undefined, {}, [c('intimate_done')])
    expect(b.prompt('extraction')).toContain(text(''))
    expect(part(b.prompt('extraction'), '親密場景')).not.toContain('小費')
  })
})

describe('AI-24、70、80：給意圖解析的字句', () => {
  it('AI-24：開始的說明講明「先過時間、換地方，一樣要送」', async () => {
    const x = stage()
    await x.say('你好。')
    expect(x.prompt('intent')).toContain('「隔天晚上」「過了三天，晚上」「再過兩天的晚上」「回到房間」）時，先送那些指令，後面一樣要送這一個，不要把它寫進 wait 的 activity。')
  })

  it('AI-70、80：進行中的說明分清楚對方停下、有人找對方、主角自己要停', async () => {
    const x = stage()
    await x.start('steps', 2000)
    await x.step()
    const text = x.prompt('intent')
    expect(text).toContain('intimate_stopped（這個指令沒有列在上面的清單，可以直接用）：玩家這一輪寫賀安說不要、不想了、要停下，或叫主角離開')
    expect(text).toContain('送這個，不要只送 end_scene')
    expect(text).toContain('主角自己要停不算，那是 end_scene。玩家寫賀安嘴上說不要，卻笑著、抱著主角、沒有真的要停（撒嬌、害羞），不算停下，照常送 intimate_step。分不清是不是真的要停時，算停下。')
    expect(text).toContain('end_scene 只在主角自己要停時才送。玩家只寫了有電話、訊息、有人來找賀安、要賀安去做什麼時，不是主角要停：送 intimate_step，賀安走不走、停不停由正文寫。玩家只是說等一下、之後要做的事，也不是要停。')
  })
})

