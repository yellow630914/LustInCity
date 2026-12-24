// M9-core A 段（dev/work/M9-core.md §1–§3、§5；ADR 0052）：任務 crowd、一輪之外寫一批字（runCrowd）、App 動作（app）、收起裝置（leave）。
// 核心不認得社群與直播：這裡用測試模組的「布告欄」（boardFixture）與一個小模組。

import { describe, expect, it, vi } from 'vitest'
import { anthropicEffort } from '../src/ai/anthropic'
import { AiRouter, defaultAiConfig } from '../src/ai/router'
import type { ChatRequest, Provider } from '../src/ai/types'
import { hasWord, Kernel, KernelError, RollError } from '../src/kernel'
import type { AppBlock, AppCard } from '../src/kernel/device'
import type { CommandHandler, CrowdDef, GameModule } from '../src/kernel/types'
import { CORE_MODULES } from '../src/modules/core'
import { runInstant, turnChanges } from '../src/pipeline/changes'
import { crowdCard, crowdPrompt, inTurn, LineReader, runCrowd } from '../src/pipeline/crowd'
import { appView, deviceViews, leaveDevice } from '../src/pipeline/device'
import { availablePanels, runQuiet, runStaged } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { regenerateTurn, rejudgeTurn, rewindTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import { defaultPromptSet } from '../src/prompts/defaults'
import { loadPromptSet } from '../src/prompts/promptset'
import { TASK_IDS } from '../src/prompts/types'
import { ALL_FIXTURE_MODULES, BOARD_FIXTURE_ID, BOARD_MINUTES, boardFixture, mailboxFixture, panelFixture, type BoardFixtureState, type BoardNote, type PanelFixtureState } from '../src/testing/fixtures'
import { COMMON_MODULES } from '../src/modules/common'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const NONE = '{"commands":[]}'
const REPLIES = { intent: NONE, narration: '（正文）'.repeat(20), extraction: '{}' }
const FIXTURES = [panelFixture, mailboxFixture, boardFixture]
const PAGE = `${BOARD_FIXTURE_ID}.page`
const GRADE = `${BOARD_FIXTURE_ID}.grade`
const TALK = `${BOARD_FIXTURE_ID}.talk`
const WALL = `${BOARD_FIXTURE_ID}.wall`
const line = (text: string, who = '路人') => JSON.stringify({ who, text })
const LINES = ['一', '二', '三', '四'].map((t) => line(t)).join('\n')
const board = (s: Session) => s.state.modules[BOARD_FIXTURE_ID] as BoardFixtureState
const coins = (s: Session) => (s.state.modules['test.panel'] as PanelFixtureState).coins
const texts = (items: unknown[]) => items.map((x) => (x as BoardNote).text)
const OFFICE = '張貼滿七天的字條會收走。'

/** 回什麼就回什麼的布告欄 */
const game = (crowd: string | ((req: ChatRequest) => string) = LINES, modules: GameModule[] = FIXTURES) => testSession({ ...REPLIES, crowd }, modules)

/** 自己控制每一段什麼時候到的服務 */
function manual(s: Session, opts: { deaf?: boolean } = {}) {
  const calls: { req: ChatRequest; say: (t: string) => void; end: (stopReason?: string) => void; fail: (e: unknown) => void }[] = []
  const provider: Provider = {
    id: 'anthropic',
    chat: (req) =>
      new Promise((resolve, reject) => {
        let text = ''
        if (!opts.deaf) req.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Request was aborted.'), { name: 'AbortError' })))
        calls.push({ req, say: (t) => ((text += t), req.onText?.(t)), end: (stopReason = 'end_turn') => resolve({ text, stopReason, model: req.model, usage: {} }), fail: reject })
      }),
  }
  s.ai = new AiRouter(defaultAiConfig(), [provider])
  return calls
}
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('任務 crowd', () => {
  it('預設路由、思考一律關；舊設定沒有這條路由時沿用萃取的來源與模型，照樣不思考', async () => {
    expect(TASK_IDS).toContain('crowd')
    expect(defaultAiConfig().routes.crowd).toMatchObject({ maxTokens: 4000, effort: 'off' })
    const calls: ChatRequest[] = []
    const provider: Provider = { id: 'anthropic', chat: async (req) => (calls.push(req), { text: '', stopReason: 'end_turn', model: req.model, usage: {} }) }
    const config = defaultAiConfig()
    config.routes.extraction = { ...config.routes.extraction, model: 'cheap', effort: 'high' }
    delete any(config.routes).crowd
    delete any(config.routes).summarization
    const router = new AiRouter(config, [provider])
    await router.chat('crowd', { system: '', user: '' })
    await router.chat('summarization', { system: '', user: '' })
    await router.chat('extraction', { system: '', user: '' })
    expect(calls.map((c) => [c.model, c.effort])).toEqual([['cheap', 'off'], ['cheap', 'high'], ['cheap', 'high']])
  })

  it('Anthropic：關思考依模型——能關的送 disabled、Sonnet 5.5 送 between_tools、關不掉的用最低；其他照舊', () => {
    const off = (m: string) => anthropicEffort(m, 'off')
    expect(off('claude-haiku-5-5')).toEqual({ thinking: { type: 'disabled' } })
    expect(off('claude-haiku-5-5-20261001')).toEqual({ thinking: { type: 'disabled' } })
    expect(off('claude-sonnet-5')).toEqual({ thinking: { type: 'disabled' } })
    expect(off('claude-opus-4-8')).toEqual({ thinking: { type: 'disabled' } })
    expect(off('claude-sonnet-5-5')).toEqual({ thinking: { type: 'between_tools' } })
    for (const m of ['claude-opus-5-5', 'claude-fable-5-1', 'claude-mythos-5']) expect(off(m)).toEqual({ output_config: { effort: 'low' } })
    expect(off('claude-haiku-4-5')).toEqual({})
    expect(anthropicEffort('claude-haiku-5-5', 'low')).toEqual({ output_config: { effort: 'low' } })
    expect(anthropicEffort('claude-haiku-5-5', undefined)).toEqual({})
  })

  it('提示詞組：五種角色說明；舊的提示詞組讀進來補上，玩家改過的留著', () => {
    const set = defaultPromptSet()
    const old = JSON.parse(JSON.stringify(set))
    delete old.tasks.crowd
    expect(loadPromptSet(old).tasks.crowd).toEqual(set.tasks.crowd)
    const mine = JSON.parse(JSON.stringify(set))
    mine.tasks.crowd.preambles.chat = '我自己寫的'
    delete mine.tasks.crowd.preambles.judge
    delete mine.tasks.crowd.preambles.person
    const got = loadPromptSet(mine).tasks.crowd
    expect(got.preambles).toEqual({ judge: set.tasks.crowd.preambles!.judge, classify: set.tasks.crowd.preambles!.classify, chat: '我自己寫的', person: set.tasks.crowd.preambles!.person })
    // 其他任務沒有多出欄位
    for (const t of TASK_IDS) if (t !== 'crowd') expect(loadPromptSet(old).tasks[t]).not.toHaveProperty('preambles')
  })

  it('沒有呼叫 runCrowd 時不會用到：一輪只呼叫原本的三個任務', async () => {
    const { session: s, fake } = game()
    await runTurn(s, '走走')
    expect(new Set(fake.calls.map((c) => c.task))).toEqual(new Set(['intent', 'narration', 'extraction']))
  })
})

describe('提示詞（crowdPrompt）', () => {
  const lore = (over: object = {}) => ({ id: 'x1', name: '老街', category: 'knowledge', keys: ['第 1 頁'], content: '老街的燈籠是紅的。', constant: false, enabled: true, order: 1, ...over })
  const promptOf = (s: Session, id: string, params: Record<string, unknown>) => {
    const def = s.kernel.crowdDef(id)!
    return crowdPrompt(s, def, def.build(moduleCtx(s), params)!)
  }

  it('角色說明依 kind；城市名用世界的；voice、judge 的資料在後，chat 在前；沒有世界概述、狀態、正文', async () => {
    const { session: s } = game()
    await runTurn(s, '走走')
    await runCrowd(s, PAGE, { page: 1 })
    const [page, grade, talk] = [promptOf(s, PAGE, { page: 2 }), promptOf(s, GRADE, { id: '1-0' }), promptOf(s, TALK, { id: '1-0' })]
    const crowd = s.prompts.tasks.crowd
    expect(page.system).toBe(crowd.preamble.replace('{{city}}', s.world.meta.city))
    expect(page.system).toContain(`城市叫${s.world.meta.city}`)
    expect(grade.system).toBe(crowd.preambles!.judge)
    expect(talk.system).toContain('聊天室')
    expect(talk.system).not.toContain('{{')
    expect(page.user).toBe(`替布告欄寫 4 張字條，一張一行：{"who":"署名","text":"內容"}\n\n第 2 頁。主角：${s.state.protagonist.name}。`)
    expect(talk.user.indexOf('大家圍著看的字條')).toBeLessThan(talk.user.indexOf('照上面的資料'))
    for (const p of [page, grade, talk]) {
      expect(p.system).not.toContain(s.world.setting.slice(0, 20))
      expect(p.user).not.toContain('【')
      expect(p.user).not.toContain('（正文）')
    }
  })

  it('世界書條目自己選了 crowd 才送：常駐的在 system，觸發的在 user，最多 600 token', () => {
    const { session: s } = game()
    const n = s.world.lore.length
    s.world.lore.push(any(lore()))
    expect(promptOf(s, PAGE, { page: 1 }).user).not.toContain('燈籠')
    s.world.lore.length = n
    s.world.lore.push(any(lore({ tasks: ['crowd'] })), any(lore({ id: 'x2', constant: true, keys: [], content: '這裡的人都怕鐘聲。', tasks: ['crowd'] })), any(lore({ id: 'x3', tasks: ['crowd'], content: '很長的一段。'.repeat(120) })))
    const p = promptOf(s, PAGE, { page: 1 })
    expect(p.user).toContain('燈籠')
    expect(p.system).toContain('鐘聲')
    expect(p.user).not.toContain('很長的一段')
    s.world.lore.length = n
  })
})

describe('一行一個 JSON（LineReader）', () => {
  const read = (text: string, opts: { single?: boolean; step?: number } = {}) => {
    const r = new LineReader(opts.single)
    const out: unknown[] = []
    for (let i = 0; i < text.length; i += opts.step ?? 7) out.push(...r.push(text.slice(i, i + (opts.step ?? 7))))
    out.push(...r.end())
    return { out, refused: r.refused }
  }
  const [a, b] = [{ who: '甲', text: '說 "好" {吧}' }, { who: '乙', text: '反斜線 \\ 與\n換行' }]

  it.each([1, 3, 16, 9999])('一段切成 %d 個字：一行一個、沒有最後的換行', (step) => {
    expect(read(`${JSON.stringify(a)}\n${JSON.stringify(b)}`, { step }).out).toEqual([a, b])
  })

  it('圍欄、尾端逗號、陣列的括號、編號、一行好幾個、一個拆成好幾行', () => {
    const j = JSON.stringify
    expect(read(`\`\`\`json\n${j(a)},\n${j(b)},\n\`\`\``).out).toEqual([a, b])
    expect(read(`\`\`\`json ${j(a)}\`\`\``).out).toEqual([a])
    expect(read(`[${j(a)},${j(b)}]`).out).toEqual([a, b])
    expect(read(`1. ${j(a)}\n2. ${j(b)}`).out).toEqual([a, b])
    expect(read('{"who":"甲","text":"好",}').out).toEqual([{ who: '甲', text: '好' }])
    expect(read(JSON.stringify([a, b], null, 2)).out).toEqual([a, b])
  })

  it('結尾多寫了逗號、引號：去掉再讀一次', () => {
    const j = JSON.stringify
    for (const bad of ['{"who":"甲","text":"好","}', '{"who":"甲","text":"好",",}', '{"who":"甲","text":"好""}', '{"who":"甲","text":"好"},"']) {
      expect(read(`${bad}\n${j(b)}`).out, bad).toEqual([{ who: '甲', text: '好' }, b])
      expect(read(bad, { single: true }).out, bad).toEqual([{ who: '甲', text: '好' }])
    }
    expect(read('{"level":4,"}').out).toEqual([{ level: 4 }])
    expect(read(`{"who":"甲","text":"好"\n}\n${j(b)}`).out).toEqual([{ who: '甲', text: '好' }, b])
  })

  it('壞掉的一行只丟那一行', () => {
    const j = JSON.stringify
    expect(read(`${j(a)}\n{"who":"乙","text":"寫到一半\n${j(b)}`).out).toEqual([a, b])
    expect(read(`${j(a)}\n這一行不是\n{"who": 壞}\n${j(b)}`).out).toEqual([a, b])
    expect(read('').out).toEqual([])
    expect(read('我不能寫這個。').out).toEqual([])
  })

  it('single：第一個非空白行不是物件就整個不要', () => {
    expect(read('\n```json\n{"level":3}\n```', { single: true })).toEqual({ out: [{ level: 3 }], refused: false })
    expect(read('我沒辦法描述這張照片。\n{"level":1}', { single: true })).toEqual({ out: [], refused: true })
    expect(read('{"level":3}\n說明：姿勢平常。', { single: true }).out).toEqual([{ level: 3 }])
  })
})

describe('runCrowd', () => {
  it('一則一則給、排好的照位置插進來、寫完存回一次；同一頁再要就不呼叫', async () => {
    const { session: s, fake } = game()
    const got: [string, number][] = []
    const r = await runCrowd(s, PAGE, { page: 1 }, { onItem: (x, i) => got.push([(x as BoardNote).text, i]) })
    expect(r).toMatchObject({ source: 'ai' })
    expect(r.reason).toBeUndefined()
    expect(texts(r.items)).toEqual(['一', '二', OFFICE, '三', '四'])
    expect(got).toEqual([['一', 0], ['二', 1], [OFFICE, 2], ['三', 3], ['四', 4]])
    expect(board(s).pages['1']).toEqual(r.items)
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]).toMatchObject({ task: 'crowd', effort: 'off' })
    expect(await runCrowd(s, PAGE, { page: 1 })).toMatchObject({ items: [], source: 'none' })
    expect(fake.calls).toHaveLength(1)
  })

  it('INV-98：前後只差存回的那個指令的事件；輪次、時間、地點、場景、正文、紀要、本輪變化都不變', async () => {
    const { session: s } = game()
    await runTurn(s, '走走')
    const before = structuredClone(s.state)
    const lines = turnChanges(s)
    await runCrowd(s, PAGE, { page: 1 })
    const added = s.state.events.slice(before.events.length)
    expect(added.map((e) => [e.type, e.manual, e.turn])).toEqual([['board_page_kept', true, before.turn]])
    const rest = ({ events: _e, nextSeq: _n, modules: { [BOARD_FIXTURE_ID]: _b, ...modules }, ...x }: any) => ({ ...x, modules })
    expect(rest(s.state)).toEqual(rest(before))
    expect(turnChanges(s)).toEqual(lines)
  })

  it('多寫的不要：夠了就叫它停；寫得少的時候，排好的排在最後', async () => {
    const { session: s } = game()
    const calls = manual(s)
    const p = runCrowd(s, PAGE, { page: 1 })
    calls[0]!.say(`${LINES}\n`)
    expect(calls[0]!.req.signal!.aborted).toBe(false)
    calls[0]!.say(`${line('五')}\n${line('六')}\n`)
    expect(calls[0]!.req.signal!.aborted).toBe(true)
    const r = await p
    expect(texts(r.items)).toEqual(['一', '二', OFFICE, '三', '四'])
    expect(r).toMatchObject({ source: 'ai' })
    expect(r.reason).toBeUndefined()
    const few = game(line('只有一張')).session
    expect(texts((await runCrowd(few, PAGE, { page: 1 })).items)).toEqual(['只有一張', OFFICE])
  })

  it('不合格的不算則數，也不佔號碼', async () => {
    const { session: s } = game([line('一'), '{"who":"","text":"沒有署名"}', '{"text":3}', line('二')].join('\n'))
    const r = await runCrowd(s, PAGE, { page: 1 })
    expect(r.items.map((x) => (x as BoardNote).id)).toEqual(['1-0', '1-1', '1-office'])
  })

  it('失敗：不丟錯，給引擎寫的，排好的也在；理由是簡短的中文，原文在除錯紀錄', async () => {
    const { session: s } = game()
    const calls = manual(s)
    const p = runCrowd(s, PAGE, { page: 1 })
    calls[0]!.fail(Object.assign(new Error('529 overloaded request_id=abc'), { status: 529 }))
    const r = await p
    expect(r).toMatchObject({ source: 'fallback', reason: 'AI 服務忙碌中' })
    expect(texts(r.items)).toEqual(['字條被雨淋濕了。', OFFICE])
    expect(r.errors![0]!.detail).toContain('request_id')
    expect(board(s).pages['1']).toEqual(r.items)
    // 讀不懂、空的：一樣；AI 說了什麼就照原文當理由
    for (const [text, reason] of [['我不能寫這個。', '我不能寫這個。'], ['', 'AI 沒有照格式回答']]) expect(await runCrowd(game(text).session, PAGE, { page: 1 })).toMatchObject({ source: 'fallback', reason })
  })

  it('中途斷線：寫好的留著，寫完整的最後一則也算', async () => {
    const { session: s } = game()
    const calls = manual(s)
    const p = runCrowd(s, PAGE, { page: 1 })
    calls[0]!.say(`${line('一')}\n${line('二')}`)
    calls[0]!.fail(new Error('fetch failed'))
    const r = await p
    expect(r).toMatchObject({ source: 'ai', reason: '連不上 AI 服務' })
    expect(texts(r.items)).toEqual(['一', '二', OFFICE])
  })

  it('沒有準備引擎寫的：none；看一眼的判斷先寫一段說明再附 JSON → 不採用', async () => {
    const { session: s } = game()
    await runCrowd(s, PAGE, { page: 1 })
    const reply = (text: string) => void (s.ai = new AiRouter(defaultAiConfig(), [{ id: 'anthropic', chat: async (req) => (req.onText?.(text), { text, stopReason: 'end_turn', model: '', usage: {} }) }]))
    reply('這張字條我不方便評論，改成：\n{"level":1}')
    const before = s.state.events.length
    expect(await runCrowd(s, GRADE, { id: '1-0' })).toMatchObject({ items: [], source: 'none', reason: '這張字條我不方便評論，改成：\n{"level":1}' })
    reply('```json\n{"level":4}\n```\n理由是……')
    expect(await runCrowd(s, GRADE, { id: '1-0' })).toMatchObject({ items: [{ level: 4 }], source: 'ai' })
    // 沒有 save 的不留下任何事件
    expect(s.state.events).toHaveLength(before)
  })

  it('不串流的服務一次給全部也讀得到', async () => {
    const { session: s } = game()
    s.ai = new AiRouter(defaultAiConfig(), [{ id: 'anthropic', chat: async (req) => ({ text: LINES, stopReason: 'end_turn', model: req.model, usage: {} }) }])
    expect((await runCrowd(s, PAGE, { page: 1 })).items).toHaveLength(5)
  })

  it('中止：已經寫完整的照存；一則都沒有時什麼都不存；停不下來的服務也不等它', async () => {
    const { session: s } = game()
    const calls = manual(s, { deaf: true })
    const stop = new AbortController()
    const p = runCrowd(s, PAGE, { page: 1 }, { signal: stop.signal })
    calls[0]!.say(`${line('一')}\n${line('二')}`)
    stop.abort()
    const r = await p
    expect(r).toMatchObject({ source: 'ai', reason: '已停止' })
    expect(texts(r.items)).toEqual(['一', OFFICE])
    expect(board(s).pages['1']).toEqual(r.items)
    // 之後才到的不算
    calls[0]!.say(`\n${line('三')}\n`)
    calls[0]!.end()
    await tick()
    expect(board(s).pages['1']).toEqual(r.items)
    const again = new AbortController()
    const p2 = runCrowd(s, PAGE, { page: 2 }, { signal: again.signal })
    again.abort()
    expect(await p2).toMatchObject({ source: 'none', reason: '已停止' })
    expect(board(s).pages['2']).toBeUndefined()
    expect(await runCrowd(s, PAGE, { page: 2 }, { signal: again.signal })).toMatchObject({ items: [], source: 'none' })
    expect(calls).toHaveLength(2)
  })

  it('同一個 id、相同參數不送第二次：後來的接著收；只有一個離開時整批繼續', async () => {
    const { session: s } = game()
    const calls = manual(s)
    const [a, b]: string[][] = [[], []]
    const leave = new AbortController()
    const p1 = runCrowd(s, PAGE, { page: 1 }, { onItem: (x) => a!.push((x as BoardNote).text), signal: leave.signal })
    calls[0]!.say(`${line('一')}\n`)
    const p2 = runCrowd(s, PAGE, { page: 1 }, { onItem: (x) => b!.push((x as BoardNote).text) })
    expect(b).toEqual(['一'])
    leave.abort()
    expect((await p1).reason).toBe('已停止')
    calls[0]!.say(`${line('二')}\n`)
    calls[0]!.end()
    expect(texts((await p2).items)).toEqual(['一', '二', OFFICE])
    expect(a).toEqual(['一'])
    expect(b).toEqual(['一', '二', OFFICE])
    expect(calls).toHaveLength(1)
    expect(s.state.events.filter((e) => e.type === 'board_page_kept')).toHaveLength(1)
  })

  it('同時最多兩批，第三批等前面的寫完', async () => {
    const { session: s } = game()
    const calls = manual(s)
    const ps = [1, 2, 3].map((page) => runCrowd(s, PAGE, { page }))
    await tick()
    expect(calls).toHaveLength(2)
    calls[1]!.say(`${line('第二頁')}\n`)
    calls[1]!.end()
    await ps[1]
    await tick()
    expect(calls).toHaveLength(3)
    for (const c of [calls[0]!, calls[2]!]) c.end()
    await Promise.all(ps)
    expect(Object.keys(board(s).pages).sort()).toEqual(['1', '2', '3'])
  })

  it('一輪進行中不能跑；一輪開始時還沒寫完的先停下、存好，再開始', async () => {
    const { session: s, fake } = game()
    const normal = s.ai
    let during: unknown
    const p = runTurn(s, '走走', { onStage: () => (during ??= runCrowd(s, PAGE, { page: 1 }).catch((e) => e)) })
    expect(inTurn(s)).toBe(true)
    await p
    expect(String(await during)).toContain('一輪進行中')
    expect(inTurn(s)).toBe(false)
    const n = fake.calls.length
    const calls = manual(s, { deaf: true })
    const writing = runCrowd(s, PAGE, { page: 1 })
    calls[0]!.say(`${line('一')}\n`)
    s.ai = normal
    await runTurn(s, '再走走')
    expect(texts((await writing).items)).toEqual(['一', OFFICE])
    const kept = s.state.events.find((e) => e.type === 'board_page_kept')!
    expect(kept.seq).toBeLessThan(s.state.events.filter((e) => e.type === 'turn_started').at(-1)!.seq)
    expect(fake.calls.length).toBeGreaterThan(n)
    // 一輪失敗還原時，存好的還在
    s.ai = new AiRouter(defaultAiConfig(), [{ id: 'anthropic', chat: async () => Promise.reject(new Error('壞了')) }])
    await expect(runTurn(s, '第三輪')).rejects.toThrow()
    expect(inTurn(s)).toBe(false)
    expect(board(s).pages['1']).toHaveLength(2)
  })

  it('寫好的字每一個版本都有：重生成、重新判定、切換版本、倒回、存讀檔；重播一致', async () => {
    const { session: s } = game()
    await runTurn(s, '走走')
    await runCrowd(s, PAGE, { page: 1 })
    const page = structuredClone(board(s).pages['1'])
    await regenerateTurn(s)
    expect(board(s).pages['1']).toEqual(page)
    await rejudgeTurn(s)
    expect(board(s).pages['1']).toEqual(page)
    switchVersion(s, turnVersions(s)[0]!.versionId)
    expect(board(s).pages['1']).toEqual(page)
    rewindTurn(s)
    expect(board(s).pages['1']).toEqual(page)
    const s2 = saveAndLoad(s)
    expect(coreOf(s2.state)).toEqual(coreOf(s.state))
    eachBranchReplays(s2)
  })

  it('不認得的 id 丟錯；模組的 parse 丟的錯照樣往外丟，不當成 AI 失敗', async () => {
    const { session: s } = game()
    await expect(runCrowd(s, 'x.y')).rejects.toThrow('x.y')
    const bad: GameModule = { id: 'x', name: 'x', tier: 'common', crowd: [{ id: 'x.bad', build: () => ({ task: '', context: '', max: 3 }), parse: () => { throw new Error('寫錯了') } }] }
    const t = game(LINES, [bad]).session
    await expect(runCrowd(t, 'x.bad')).rejects.toThrow('寫錯了')
    const dice: GameModule = { id: 'x', name: 'x', tier: 'common', crowd: [{ id: 'x.dice', build: (ctx) => ({ task: String(ctx.rng.next()), context: '', max: 1 }), parse: () => null }] }
    await expect(runCrowd(game(LINES, [dice]).session, 'x.dice')).rejects.toThrow(RollError)
  })

  it('建立 kernel 時檢查：id 不能重複；save 要是自己模組的、立刻生效、不列給 AI', () => {
    const cmd = (o: Partial<CommandHandler> = {}): CommandHandler => ({ type: 'x_keep', tier: 1, description: 'x', params: {}, sources: ['ui'], instant: true, unlisted: true, resolve: () => {}, ...o })
    const crowd = (o: Partial<CrowdDef> = {}): CrowdDef => ({ id: 'x.a', build: () => null, parse: () => null, save: 'x_keep', ...o })
    const build = (c: CommandHandler, ...list: CrowdDef[]) => () => new Kernel([...CORE_MODULES, { id: 'x', name: 'x', tier: 'common', commands: [c], crowd: list }])
    expect(build(cmd(), crowd())).not.toThrow()
    expect(build(cmd({ instant: false, app: true }), crowd())).not.toThrow()
    expect(build(cmd(), crowd(), crowd())).toThrow('同時屬於')
    for (const c of [cmd({ instant: false }), cmd({ unlisted: false }), cmd({ type: 'other' })]) expect(build(c, crowd())).toThrow('save')
  })
})

describe('App 動作（app）', () => {
  const start = async () => {
    const { session: s } = game()
    await runTurn(s, '走走')
    await runCrowd(s, PAGE, { page: 1 })
    return s
  }
  const same = (s: Session, fn: () => unknown) => {
    const before = structuredClone(s.state)
    const r = fn()
    expect(s.state).toEqual(before)
    return r
  }

  it('立刻生效、不花一輪、事件標 manual；按鈕平常就顯示', async () => {
    const s = await start()
    const [turn, time] = [s.state.turn, s.state.time]
    expect(runInstant(s, { type: 'test_board_like', params: { id: '1-0' } })).toEqual({ ok: true })
    expect(board(s).liked).toEqual(['1-0'])
    expect([s.state.turn, s.state.time]).toEqual([turn, time])
    expect(s.state.events.at(-1)).toMatchObject({ type: 'board_liked', manual: true, source: 'ui' })
    expect(same(s, () => runInstant(s, { type: 'test_board_like', params: { id: '沒有' } }))).toEqual({ ok: false, reason: '沒有這張字條' })
    const mod: GameModule = {
      id: 'x', name: 'x', tier: 'common',
      commands: [{ type: 'x_app', tier: 1, description: 'x', params: {}, sources: ['ui'], app: true, resolve: () => {} }],
      panels: [{ id: 'x.p', title: 'x', render: () => [{ id: 'a', rows: [{ id: 'a', buttons: [{ label: '按', command: 'x_app' }] }] }] }],
    }
    const b = availablePanels(game('', [mod]).session).find((p) => p.id === 'x.p')!.sections[0]!.rows[0]!.buttons![0]!
    expect(b).toMatchObject({ app: true })
    expect(b).not.toHaveProperty('instant')
  })

  it('花錢：錢夠就扣，那一筆也是 manual、每個分支都有；不寫事實、不進判定摘要', async () => {
    const s = await start()
    expect(coins(s)).toBe(5)
    expect(runInstant(s, { type: 'test_board_tip', params: { id: '1-0', amount: 2 } })).toEqual({ ok: true })
    expect(coins(s)).toBe(3)
    expect(s.state.events.slice(-2).map((e) => [e.type, e.manual])).toEqual([['board_tipped', true], ['coins_spent', true]])
    await regenerateTurn(s)
    expect(coins(s)).toBe(3)
    switchVersion(s, turnVersions(s)[0]!.versionId)
    expect(coins(s)).toBe(3)
    rewindTurn(s)
    expect(coins(s)).toBe(3)
    const r = await runTurn(s, '走走')
    expect(JSON.stringify(r.brief)).not.toContain('硬幣')
    eachBranchReplays(saveAndLoad(s))
  })

  it('錢不夠：整個退回，回傳理由（不含行動名稱），狀態與日誌不變', async () => {
    const s = await start()
    expect(same(s, () => runInstant(s, { type: 'test_board_tip', params: { id: '1-0', amount: 9 } }))).toEqual({ ok: false, reason: '硬幣不夠（只有 5 枚）' })
    // 之後照樣可以用
    expect(runInstant(s, { type: 'test_board_tip', params: { id: '1-0', amount: 5 } })).toEqual({ ok: true })
    expect(coins(s)).toBe(0)
  })

  it('真的錢（economy 的 spend）：大額也不再問一次；錢不夠退回', () => {
    const shop: GameModule = {
      id: 'x', name: 'x', tier: 'common',
      commands: [{ type: 'x_buy', tier: 1, description: 'x', params: {}, sources: ['ui'], app: true, resolve: (ctx, cmd) => void ctx.dispatch('spend', { amount: cmd.params.amount, what: '付費內容' }) }],
    }
    const { session: s } = testSession(REPLIES, [...Object.values(COMMON_MODULES), shop])
    const cash = () => any(moduleCtx(s)).query('economy.cash') ?? any(s.state.modules.economy).accounts
    const before = structuredClone(cash())
    expect(same(s, () => runInstant(s, { type: 'x_buy', params: { amount: 99_999_999 } }))).toMatchObject({ ok: false })
    expect(runInstant(s, { type: 'x_buy', params: { amount: 1 } })).toEqual({ ok: true })
    expect(cash()).not.toEqual(before)
    expect(s.state.pending).toEqual([])
    const e = s.state.events.filter((x) => x.type === 'money_spent')
    expect(e).toHaveLength(1)
    expect(e[0]!.manual).toBe(true)
  })

  it('寫錯程式：送花錢以外的後續、推進時間、寫事實、擲骰、進出場景；狀態不變', () => {
    const make = (resolve: CommandHandler['resolve']) => {
      const mod: GameModule = { id: 'x', name: 'x', tier: 'common', commands: [{ type: 'x_app', tier: 1, description: 'x', params: {}, sources: ['ui'], app: true, resolve }] }
      return game('', [...FIXTURES, mod]).session
    }
    const cases: [CommandHandler['resolve'], string | typeof RollError][] = [
      [(ctx) => ctx.dispatch('test_note', { text: '嗨' }), 'afterApp'],
      [(ctx) => ctx.dispatch('wait', { minutes: 5 }), 'afterApp'],
      [(ctx) => void ctx.emit('time_advanced', { minutes: 5 }), 'time'],
      [(_ctx, _cmd, out) => void out.facts.push('發生了一件事'), 'facts'],
      [(ctx) => void ctx.rng.next(), RollError],
    ]
    for (const [resolve, why] of cases) {
      const s = make(resolve)
      same(s, () => expect(() => runInstant(s, { type: 'x_app' })).toThrow(any(why)))
    }
  })

  it('建立 kernel 時檢查：instant 與 app 不能同時標；要開放給介面；不能有判定、確認、玩家的話、限定的場景', () => {
    const build = (o: Partial<CommandHandler>) => () => new Kernel([...CORE_MODULES, { id: 'x', name: 'x', tier: 'common', commands: [{ type: 'x_app', tier: 1, description: 'x', params: { a: 'a' }, sources: ['ui'], app: true, resolve: () => {}, ...o }] }])
    expect(build({})).not.toThrow()
    expect(build({ instant: true })).toThrow('app')
    expect(build({ sources: ['intent'] })).toThrow('要開放給介面')
    for (const o of [{ judged: true }, { confirm: () => null }, { input: 'a' }, { scenes: true as const }]) expect(build(o)).toThrow(Object.keys(o)[0])
  })

  it('不能排進一輪；其他來源送的照一般的指令處理', async () => {
    const s = await start()
    await expect(runTurn(s, '', { commands: [{ type: 'test_board_like', params: { id: '1-0' } }] })).rejects.toThrow('不能排進一輪')
    const both: GameModule = {
      id: 'x', name: 'x', tier: 'common', initState: () => ({ n: 0 }),
      events: { x_done: { reduce: (st, _e) => void any(st.modules.x).n++, summary: () => '做了' } },
      commands: [{ type: 'x_app', tier: 1, description: 'x', params: {}, sources: ['ui', 'intent'], app: true, resolve: (ctx, _cmd, out) => (ctx.emit('x_done'), void out.facts.push('做了')) }],
    }
    const { session: t } = testSession({ ...REPLIES, intent: '{"commands":[{"type":"x_app","params":{}}]}' }, [both])
    const r = await runTurn(t, '做')
    expect(r.brief.facts).toContain('做了')
    expect(t.state.events.find((e) => e.type === 'x_done')).not.toHaveProperty('manual')
  })
})

describe('App 畫面接上（appView、crowdCard、runQuiet、leaveDevice）', () => {
  const cards = (s: Session) => (appView(s, WALL)!.blocks[0] as Extract<AppBlock, { kind: 'cards' }>)

  it('cards.more 指到下一頁；收到一則就能畫成卡片，按鈕灰掉的理由照填；之後打開是同一張', async () => {
    const { session: s } = game()
    expect(cards(s)).toMatchObject({ cards: [], more: { crowd: PAGE, params: { page: 1 }, ahead: true } })
    const { crowd, params } = cards(s).more!
    const live: unknown[] = []
    await runCrowd(s, crowd, params, { onItem: (x) => live.push(crowdCard(s, crowd, x, params)) })
    expect(live[0]).toMatchObject({ id: '1-0', text: '一', buttons: [{ label: '讚', run: 'app', disabled: '沒有這張字條' }, { run: 'app' }] })
    // 存好之後按得下去
    expect((cards(s).cards[0] as AppCard).buttons![0]).not.toHaveProperty('disabled')
    expect(cards(s).cards.map((c) => c.id)).toEqual(['1-0', '1-1', '1-office', '1-2', '1-3'])
    expect(cards(s).more!.params).toEqual({ page: 2 })
    expect(crowdCard(s, GRADE, { level: 3 })).toBeNull()
    expect(crowdCard(s, TALK, { who: '阿姨', text: '真的假的' }, { id: '1-0' })).toEqual({ who: 'them', name: '阿姨', text: '真的假的' })
  })

  it('對話：沒有輪次的一句、打開就要的 more、附件鍵', async () => {
    const { session: s } = game()
    await runCrowd(s, PAGE, { page: 1 })
    const chat = appView(s, WALL, { page: 'talk', id: '1-0' })!.blocks[0] as Extract<AppBlock, { kind: 'chat' }>
    expect(chat).toMatchObject({ kind: 'chat', more: { crowd: TALK, params: { id: '1-0' } }, attach: { label: '附上封印', run: 'say' } })
    expect(chat.rounds[0]).not.toHaveProperty('turn')
    expect((await runCrowd(s, chat.more!.crowd, chat.more!.params)).items).toHaveLength(3)
  })

  it('按鈕的 run 和指令要對得上', () => {
    const view = (run: string, command: string) => {
      const mod: GameModule = { id: 'x', name: 'x', tier: 'common', panels: [{ id: 'x.p', title: 'x', tab: 'mailbox', render: () => null, app: () => ({ at: {}, title: 'x', blocks: [], bar: [any({ label: '按', run, command, params: {} })] }) }] }
      return () => appView(game('', [...FIXTURES, mod]).session, 'x.p')
    }
    expect(view('app', 'test_board_like')).not.toThrow()
    expect(view('quiet', 'test_board_post')).not.toThrow()
    expect(view('turn', 'test_board_like')).toThrow(KernelError)
    expect(view('app', 'test_board_post')).toThrow(KernelError)
    expect(view('app', 'test_board_keep')).toThrow(KernelError)
    // 改資料的指令（instant）只能用 edit，edit 也只能送改資料的
    expect(view('edit', 'test_board_keep')).not.toThrow()
    for (const c of ['test_board_like', 'test_board_post']) expect(view('edit', c)).toThrow(KernelError)
  })

  it('App 動作可以記一條已知事實：每個版本都有，撤銷走原本的刪除', async () => {
    const mod: GameModule = { id: 'x', name: 'x', tier: 'common', commands: [{ type: 'x_note', tier: 1, description: 'x', sources: ['ui'], app: true, params: {}, resolve: (ctx) => ctx.dispatch('edit_fact', { text: '南路這週封路' }) }] }
    const { session: s, fake } = game('', [mod])
    await runTurn(s, '走走')
    expect(runInstant(s, { type: 'x_note', params: {} })).toEqual({ ok: true })
    expect(s.state.facts).toContain('南路這週封路')
    await regenerateTurn(s)
    expect(s.state.facts).toContain('南路這週封路')
    await runTurn(s, '回家')
    expect(fake.calls.filter((c) => c.task === 'narration').at(-1)!.user).toContain('南路這週封路')
  })

  it('還沒存的卡片（keep）：按鈕不試算；keep 的指令要標 app', async () => {
    const card = (command: string, more: object = { keep: { command, params: { id: 'x' } } }) => {
      const mod: GameModule = { id: 'x', name: 'x', tier: 'common', panels: [{ id: 'x.p', title: 'x', tab: 'mailbox', render: () => null, app: () => ({ at: {}, title: 'x', blocks: [{ kind: 'cards', layout: 'list', cards: [{ id: 'c', ...more, buttons: [{ label: '讚', run: 'app', command: 'test_board_like', params: { id: '沒有這張' } }] }] }] }) }] }
      return () => any(appView(game('', [...FIXTURES, mod]).session, 'x.p')).blocks[0].cards[0]
    }
    expect(card('test_board_like')().buttons[0]).not.toHaveProperty('disabled')
    expect(card('', {})().buttons[0].disabled).toBeTruthy()
    for (const c of ['test_board_post', 'test_board_keep', 'nope']) expect(card(c)).toThrow(KernelError)
  })

  it('有 id 的一則：同一批裡重複的不收、不算則數；沒有 id 的照收', async () => {
    const mod = (id: boolean): GameModule => ({ id: 'x', name: 'x', tier: 'common', crowd: [{ id: 'x.list', build: () => ({ task: 't', context: 'c', max: 2 }), parse: (_c, raw) => ({ ...(id ? { id: `n${any(raw).n}` } : {}), text: any(raw).text }) }] })
    const out = '{"n":1,"text":"一"}\n{"n":1,"text":"又一"}\n{"n":2,"text":"二"}\n'
    expect(texts((await runCrowd(game(out, [mod(true)]).session, 'x.list')).items)).toEqual(['一', '二'])
    expect(texts((await runCrowd(game(out, [mod(false)]).session, 'x.list')).items)).toEqual(['一', '又一'])
  })

  it('quiet：立刻跑安靜的一輪，只有這一個指令，不呼叫 AI', async () => {
    const { session: s, fake } = game()
    const b = appView(s, WALL)!.bar![0]!
    expect(b).toMatchObject({ run: 'quiet', command: 'test_board_post' })
    const onText = vi.fn()
    const r = await runQuiet(s, { label: `${b.label}：找貓`, command: { type: b.command!, params: { text: '找貓' } } }, { onText })
    expect(r).toMatchObject({ quiet: true, turn: 1, body: '在布告欄貼了一張字條。' })
    expect(board(s).mine).toEqual(['找貓'])
    expect(fake.calls).toEqual([])
    expect(onText).toHaveBeenCalledOnce()
  })

  it('收起裝置：看過才有一個小標籤；看幾頁都只有一個；送出後清掉；別的裝置沒有', async () => {
    const { session: s } = game()
    expect(leaveDevice(s, 'mailbox')).toEqual([])
    await runCrowd(s, PAGE, { page: 1 })
    await runCrowd(s, PAGE, { page: 2 })
    expect(leaveDevice(s, 'nowhere')).toEqual([])
    const list = leaveDevice(s, 'mailbox')
    expect(list).toEqual([{ panel: WALL, label: `看布告欄 ${BOARD_MINUTES * 2} 分鐘`, command: { type: 'test_board_read', params: { minutes: BOARD_MINUTES * 2 } } }])
    const t = s.state.time
    const r = await runStaged(s, '', list)
    expect(s.state.time).toBe(t + BOARD_MINUTES * 2)
    expect(r.brief.facts).toContain('看了 10 分鐘的布告欄')
    expect(leaveDevice(s, 'mailbox')).toEqual([])
  })

  it('收起時排的指令不能是立刻生效的', () => {
    const mod: GameModule = { id: 'x', name: 'x', tier: 'common', panels: [{ id: 'x.p', title: 'x', tab: 'mailbox', render: () => null, leave: () => ({ label: '讚', command: { type: 'test_board_like', params: {} } }) }] }
    expect(() => leaveDevice(game('', [...FIXTURES, mod]).session, 'mailbox')).toThrow(KernelError)
  })
})

describe('打開另一個 App（AppTo.app）', () => {
  const at = (away: boolean, app = 'test.mailbox.seals') => {
    const mod: GameModule = {
      id: 'x', name: 'x', tier: 'common',
      panels: [{
        id: 'x.p', title: 'x', tab: 'mailbox', order: 1, render: () => null,
        app: () => ({
          at: {}, title: 'x',
          blocks: [{ kind: 'rows', rows: [{ id: 'a', title: '一', open: { app, key: 'blue', page: 'p', id: '3' } }, { id: 'b', title: '二', open: { page: 'q' } }] }],
          bar: [{ label: '去', run: 'go', to: { app, key: 'blue' } }, { label: '換頁', run: 'go', to: { page: 'q' } }],
        }),
      }],
    }
    const { session: s } = game('', [...FIXTURES, mod])
    if (away) any(s.state.modules['test.mailbox']).away = true
    const v = appView(s, 'x.p')!
    return { rows: (v.blocks[0] as Extract<AppBlock, { kind: 'rows' }>).rows, bar: v.bar!, off: deviceViews(s)[0]!.off }
  }

  it('換成桌面上那個 App 的 id；同一個 App 裡的不變', () => {
    const { rows, bar } = at(false)
    expect(rows.map((r) => r.open)).toEqual([{ app: 'test.mailbox.seals:blue', key: 'blue', page: 'p', id: '3' }, { page: 'q' }])
    expect(bar.map((b) => [b.to, b.disabled])).toEqual([[{ app: 'test.mailbox.seals:blue', key: 'blue' }, undefined], [{ page: 'q' }, undefined]])
  })

  it('沒有那個 App：按鈕灰掉、列點不下去；那個 App 現在打不開：寫它的理由', () => {
    const none = at(false, 'y.nothing')
    expect(none.rows[0]).not.toHaveProperty('open')
    expect(none.bar[0]!.disabled).toBe('現在打不開')
    const off = at(true, 'test.mailbox.letters')
    expect(off.off).toBeTruthy()
    expect(off.rows[0]).not.toHaveProperty('open')
    expect(off.bar[0]!.disabled).toBe(off.off)
  })
})

describe('沒有記錄的重大決定附一張填好的表（貢獻點 decisionForms）', () => {
  const book = (over: object = {}): GameModule => ({
    id: 'x', name: 'x', tier: 'common', initState: () => ({ list: [] }),
    events: { x_noted: { reduce: (st, e) => void any(st.modules.x).list.push(e.payload), summary: (e) => `記下${String(e.payload.name)}` } },
    commands: [{ type: 'x_note', tier: 1, description: 'x', params: { name: '名稱', amount: '多少' }, sources: ['ui'], instant: true, resolve: (ctx, cmd) => void ctx.emit('x_noted', { ...cmd.params }) }],
    contributes: {
      decisionForms: (ctx, arg: any) =>
        arg.text.includes('每個月') && !any(ctx.slice('x')).list.some((x: any) => x.decision === arg.id)
          ? { label: '記成固定收入', fields: [{ kind: 'text', key: 'name', value: arg.text }, { kind: 'number', key: 'amount', min: 1, max: 9e6, value: 3000, unit: '元' }], command: 'x_note', params: { decision: arg.id }, ...over }
          : null,
    },
  })
  const play = (decision: string, mod = book()) => testSession({ ...REPLIES, extraction: JSON.stringify({ narrativeLine: '談事情', majorDecisions: [decision] }) }, [mod]).session
  const decided = (s: Session) => turnChanges(s).find((l) => l.kind === 'decision')!

  it('認得的那一行有表，按了才記，記過就沒有；別的決定沒有；重生成之後記的還在', async () => {
    const s = play('主角答應對方每個月給三千')
    await runTurn(s, '談')
    const line = decided(s)
    expect(line.form).toMatchObject({ label: '記成固定收入', command: 'x_note', params: { decision: line.eventId } })
    expect(any(s.state.modules.x).list).toEqual([])
    expect(runInstant(s, { type: line.form!.command, params: { ...line.form!.params, name: '陳先生', amount: 3000 } })).toEqual({ ok: true })
    expect(decided(s)).not.toHaveProperty('form')
    await regenerateTurn(s)
    expect(any(s.state.modules.x).list).toHaveLength(1)
    const t = play('主角簽了一張同意書')
    await runTurn(t, '談')
    expect(decided(t)).not.toHaveProperty('form')
  })

  it('指令不是立刻生效的：寫錯程式', async () => {
    const s = play('主角答應對方每個月給三千', book({ command: 'wait' }))
    await expect(runTurn(s, '談')).rejects.toThrow('立刻生效')
  })
})

describe('查詢 core.turn.mentions：這一輪提到這些字詞嗎', () => {
  it('意圖解析與正文只看玩家的話，萃取也看這一輪的正文；上一輪的不算；全形、簡繁不分', async () => {
    const seen: Record<string, boolean[]> = {}
    const words = ['抖音', '收費群', 'Ｔelegram', '月費', '']
    const probe: GameModule = {
      id: 'x', name: 'x', tier: 'common',
      prompt: (['intent', 'narration', 'extraction'] as const).map((task) => ({ id: `x.${task}`, title: 'x', placement: 'state' as const, tasks: [task], render: (ctx) => ((seen[task] = words.map((w) => ctx.query<boolean>('core.turn.mentions', [w])!)), null) })),
    }
    let body = '她把影片放上telegram，算了算月费。'
    const { session: s } = testSession({ ...REPLIES, narration: () => body }, [probe])
    await runTurn(s, '她想開一個收費群')
    expect(seen).toEqual({ intent: [false, true, false, false, false], narration: [false, true, false, false, false], extraction: [false, true, true, true, false] })
    body = '她去買菜。'
    await runTurn(s, '買菜')
    expect(Object.values(seen).flat()).not.toContain(true)
    expect(any(moduleCtx(s)).query('core.turn.mentions', ['抖音', '買菜'])).toBe(true)
    // 英數字要是完整的一個詞，中文照字面找
    for (const [text, word, yes] of [['在X上發了一則', 'x', true], ['Ｘ', 'X', true], ['穿 XL 的外套', 'X', false], ['max', 'X', false], ['加了TG群', 'tg', true], ['B站直播', 'B站', true], ['A3B站', 'B站', false], ['小红书', '小紅書', true], ['XL、X', 'x', true], ['隨便', ' ', false]] as const) expect(hasWord(text, word), `${text}／${word}`).toBe(yes)
  })
})

describe('查詢 core.people.parts：主角各部位的文字', () => {
  it('有寫的才有、依固定順序；舊存檔沒分欄時從描述現算；沒寫過是空的', () => {
    const { session: s } = testSession(REPLIES)
    const parts = () => any(moduleCtx(s)).query('core.people.parts')
    s.state.protagonist.description = '學生。\n頭髮：黑色長直髮\n身高：162'
    delete s.state.protagonist.parts
    expect(parts()).toEqual([{ id: 'height', name: '身高', text: '162' }, { id: 'hair', name: '頭髮', text: '黑色長直髮' }])
    s.state.protagonist.parts = { lips: '薄唇' }
    expect(parts()).toEqual([{ id: 'lips', name: '口唇', text: '薄唇' }])
    s.state.protagonist.parts = {}
    expect(parts()).toEqual([])
  })
})

describe('測試模組「布告欄」（boardFixture）', () => {
  it('在 ALL_FIXTURE_MODULES 裡；給 AI 的指令清單沒有它的指令', () => {
    expect(ALL_FIXTURE_MODULES).toContain(boardFixture)
    const { session: s } = game('', ALL_FIXTURE_MODULES)
    for (const src of ['intent', 'extraction'] as const) for (const c of boardFixture.commands!) expect(s.kernel.describe(src)).not.toContain(c.type)
  })
})
