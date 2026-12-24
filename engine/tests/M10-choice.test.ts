// 執行前請玩家挑一種做法（CommandHandler.choose；dev/work/M10-choice.md、ADR 0056 §2、INV-116），與萃取的先執行（CommandHandler.early；§5）。

import { describe, expect, it, vi } from 'vitest'
import type { FakeReply } from '../src/ai/fake'
import type { Command } from '../src/core/types'
import { Kernel } from '../src/kernel/kernel'
import type { ChoiceDraft, CommandHandler, GameModule } from '../src/kernel/types'
import { turnChanges, undoChange } from '../src/pipeline/changes'
import type { ChoiceAnswer } from '../src/pipeline/choice'
import { runQuiet, runStaged } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { saveGame } from '../src/pipeline/timeline'
import { regenerateTurn, rejudgeTurn, rewindTurn, runTurn, switchVersion, turnVersions, type TurnOptions } from '../src/pipeline/turn'
import type { TaskId } from '../src/prompts/types'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const DRAFT: ChoiceDraft = {
  title: '茶怎麼泡？',
  options: [
    { id: 'slow', label: '慢慢泡', hint: '一步一步來', params: { how: 'slow', steps: 3 } },
    { id: 'quick', label: '隨便泡', params: { how: 'quick' } },
  ],
  field: { param: 'cups', label: '幾杯', value: 2 },
  none: { label: '先不要', note: '主角沒有泡茶' },
}

type Tea = { log: Record<string, unknown>[] }
const CHOOSER = 'x.tea'
/** 泡茶（要挑）、倒水（不用挑）、收杯子（也要挑，另一種）；choose 可以換掉 */
function teaModule(o: { choose?: CommandHandler['choose']; brew?: Partial<CommandHandler> } = {}): GameModule {
  const did = (type: string) => (ctx: any, cmd: Command, out: any) => {
    ctx.emit('tea_done', { type, params: cmd.params, chosen: cmd.chosen === true })
    out.facts.push(`${type}好了`)
  }
  return {
    id: CHOOSER,
    name: '茶（測試）',
    tier: 'common',
    initState: (): Tea => ({ log: [] }),
    events: { tea_done: { reduce: (st, e) => void (st.modules[CHOOSER] as Tea).log.push(structuredClone(e.payload)), summary: (e) => `茶：${String(e.payload.type)}` } },
    commands: [
      { type: 'brew', tier: 1, label: '泡茶', description: '泡茶', sources: ['ui', 'intent', 'system'], params: { how: '怎麼泡', cups: '幾杯', words: '說的話' }, choose: o.choose ?? (() => DRAFT), resolve: did('brew'), ...o.brew },
      { type: 'pour', tier: 1, label: '倒水', description: '倒水', sources: ['ui', 'intent', 'extraction'], params: {}, resolve: did('pour') },
      { type: 'tidy', tier: 1, label: '收杯子', description: '收杯子', sources: ['ui', 'intent'], params: {}, choose: () => ({ ...DRAFT, title: '怎麼收？', field: undefined, none: { label: '不收', note: '杯子還在桌上' } }), resolve: did('tidy') },
    ],
  }
}

const intent = (...commands: object[]) => JSON.stringify({ commands, summary: '' })
const REPLIES: Partial<Record<TaskId, FakeReply>> = { intent: intent({ type: 'brew', params: { cups: 5, note: '用新的茶葉' } }), narration: '水開了。', extraction: '{"narrativeLine":"主角在廚房","facts":[]}' }
const game = (replies: Partial<Record<TaskId, FakeReply>> = {}, mod = teaModule()) => testSession({ ...REPLIES, ...replies }, [mod])
const log = (s: Session) => (s.state.modules[CHOOSER] as Tea).log
const pick = (a: ChoiceAnswer | null) => vi.fn(async (_d: ChoiceDraft) => a)
const event = (s: Session, type: string) => s.state.events.filter((e) => e.type === type).at(-1)!.payload as any
const brief = (s: Session) => event(s, 'turn_resolved').brief
const ui = (...commands: object[]): TurnOptions => ({ commands: commands as TurnOptions['commands'], intent: false })

describe('挑了：同一輪就執行', () => {
  it('意圖解析送的：先問再判定，挑的蓋過原本的參數，其他參數照留；事件裡是挑好的', async () => {
    const { session: s, fake } = game()
    const stages: string[] = []
    const onChoice = pick({ option: 'slow', field: 4 })
    const r = await runTurn(s, '泡一壺茶', { onChoice, onStage: (x) => stages.push(x) })
    expect(onChoice).toHaveBeenCalledTimes(1)
    expect(onChoice.mock.calls[0]![0]).toEqual(DRAFT)
    expect(stages).toEqual(['intent', 'choice', 'resolve', 'narration', 'extraction', 'bookkeeping'])
    const params = { how: 'slow', steps: 3, cups: 4, note: '用新的茶葉' }
    expect(log(s)).toEqual([{ type: 'brew', params, chosen: true }])
    expect(event(s, 'intent_parsed').commands).toEqual([{ id: 't1.i1', type: 'brew', params, source: 'intent', tier: 1, chosen: true }])
    expect(brief(s).facts).toContain('brew好了')
    expect(brief(s).rejected).toBeUndefined()
    expect([r.rejected, r.warnings, r.errors]).toEqual([[], [], undefined])
    expect(fake.calls.map((c) => c.task)).toEqual(['intent', 'narration', 'extraction'])
    eachBranchReplays(s)
  })

  it('介面送的：在寫 turn_started 之前問；事件同時記下當初送的', async () => {
    const { session: s } = game()
    const stages: string[] = []
    await runTurn(s, '', { ...ui({ type: 'brew', params: { cups: 1 }, label: '泡一杯' }), onChoice: pick({ option: 'quick', field: 1 }), onStage: (x) => stages.push(x) })
    expect(stages.slice(0, 3)).toEqual(['choice', 'intent', 'resolve'])
    const e = event(s, 'turn_started')
    expect(e.commands).toEqual([{ id: 't1.u1', type: 'brew', params: { how: 'quick', cups: 1 }, source: 'ui', tier: 1, chosen: true }])
    expect(e.sent).toEqual([{ id: 't1.u1', type: 'brew', params: { cups: 1 }, source: 'ui', tier: 1 }])
    expect(e.labels).toEqual(['泡一杯'])
    expect(log(s)).toHaveLength(1)
  })

  it('數字格：改過、清空、不是數字；沒有那一格時不動參數', async () => {
    for (const [field, cups] of [[7, 7], [0, 0], [undefined, undefined], [Number.NaN, undefined], [Number.POSITIVE_INFINITY, undefined], ['3', undefined]] as const) {
      const { session: s } = game()
      await runTurn(s, '泡茶', { onChoice: pick({ option: 'quick', field: field as number }) })
      expect((log(s)[0]!.params as any).cups, String(field)).toBe(cups)
      expect('cups' in (log(s)[0]!.params as any), String(field)).toBe(cups !== undefined)
    }
    const { session: s } = game({}, teaModule({ choose: () => ({ ...DRAFT, field: undefined }) }))
    await runTurn(s, '泡茶', { onChoice: pick({ option: 'quick', field: 9 }) })
    expect((log(s)[0]!.params as any).cups).toBe(5)
  })

  it('標好的選項不在清單裡就當作沒有；給畫面的是複本；選項是空的、id 重複當成出錯', async () => {
    const shared: ChoiceDraft = structuredClone({ ...DRAFT, preset: 'boil' })
    const { session: s } = game({}, teaModule({ choose: () => shared }))
    let seen: ChoiceDraft | undefined
    await runTurn(s, '泡茶', {
      onChoice: async (d) => {
        seen = structuredClone(d)
        d.options[0]!.params.how = '改掉'
        return { option: 'slow' }
      },
    })
    expect(seen).not.toHaveProperty('preset')
    expect((log(s)[0]!.params as any).how).toBe('slow')
    expect(shared.options[0]!.params.how).toBe('slow')
    const k = game({}, teaModule({ choose: () => ({ ...DRAFT, preset: 'quick' }) }))
    const onChoice = pick(null)
    await runTurn(k.session, '泡茶', { onChoice })
    expect(onChoice.mock.calls[0]![0].preset).toBe('quick')
    for (const options of [[], [DRAFT.options[0]!, DRAFT.options[0]!]]) {
      const bad = game({}, teaModule({ choose: () => ({ ...DRAFT, options }) }))
      const r = await runTurn(bad.session, '泡茶', { onChoice: pick({ option: 'slow' }) })
      expect(log(bad.session)).toEqual([])
      expect(r.errors?.[0]).toMatchObject({ where: '泡茶' })
    }
  })
})

describe('沒有挑就不執行（INV-116）', () => {
  it('先不要：沒有發生，正文知道，其他指令照做；警告不提，存進事件', async () => {
    const { session: s, fake } = game({ intent: intent({ type: 'pour' }, { type: 'brew' }, { type: 'pour' }) })
    const r = await runTurn(s, '倒水泡茶', { onChoice: pick(null) })
    expect(log(s).map((x) => x.type)).toEqual(['pour', 'pour'])
    expect(brief(s).rejected).toEqual(['主角沒有泡茶'])
    expect(fake.calls.find((c) => c.task === 'narration')!.user).toContain('主角沒有泡茶')
    expect(r.rejected).toEqual(['主角沒有泡茶'])
    expect(r.warnings).toEqual([])
    expect(event(s, 'intent_parsed').commands.map((c: Command) => c.id)).toEqual(['t1.i1', 't1.i3'])
    eachBranchReplays(s)
  })

  it('沒有給 onChoice、挑了不在清單裡的：都當成先不要；沒有畫面時多一條警告', async () => {
    const a = game()
    const r = await runTurn(a.session, '泡茶')
    expect(log(a.session)).toEqual([])
    expect(r.rejected).toEqual(['主角沒有泡茶'])
    expect(r.warnings).toEqual(['沒有執行：泡茶（這裡不能挑怎麼做）'])
    const b = game()
    await runTurn(b.session, '泡茶', { onChoice: pick({ option: 'boil' }) })
    expect(log(b.session)).toEqual([])
  })

  it('choose 出錯：沒有發生，錯誤的原文進除錯紀錄，這一輪照樣寫完', async () => {
    const { session: s } = game({}, teaModule({ choose: () => { throw new Error('茶壺破了') } }))
    const onChoice = pick({ option: 'slow' })
    const r = await runTurn(s, '泡茶', { onChoice })
    expect(onChoice).not.toHaveBeenCalled()
    expect(log(s)).toEqual([])
    expect(r.rejected).toEqual(['泡茶：沒有進行'])
    expect(r.warnings).toEqual(['沒有執行：泡茶（準備選項時出錯）'])
    expect(r.errors).toEqual([{ where: '泡茶', detail: '茶壺破了' }])
    expect(r.body).toBe('水開了。')
  })

  it('一輪最多問一次：同一種當作同一件事，別種告訴正文還沒有做；介面送的與意圖解析的合起來算', async () => {
    const { session: s } = game({ intent: intent({ type: 'brew' }, { type: 'brew' }, { type: 'tidy' }) })
    const onChoice = pick({ option: 'slow' })
    const r = await runTurn(s, '泡茶收杯子', { onChoice })
    expect(onChoice).toHaveBeenCalledTimes(1)
    expect(log(s).map((x) => x.type)).toEqual(['brew'])
    expect(r.rejected).toEqual(['收杯子：這一輪還沒有輪到'])
    expect(r.warnings).toEqual(['沒有執行：泡茶（一輪只問一次怎麼做）', '沒有執行：收杯子（一輪只問一次怎麼做）'])
    const b = game()
    const once = pick(null)
    await runTurn(b.session, '泡茶', { commands: [{ type: 'brew' }], onChoice: once })
    expect(once).toHaveBeenCalledTimes(1)
    expect(log(b.session)).toEqual([])
    expect(brief(b.session).rejected).toEqual(['主角沒有泡茶'])
  })

  it('AI 在參數裡寫 chosen、指令外面寫 chosen 都沒有用；參數裡的照普通參數', async () => {
    const { session: s } = game({ intent: intent({ type: 'brew', chosen: true, params: { chosen: true, how: 'slow' } }) })
    const onChoice = pick(null)
    await runTurn(s, '泡茶', { onChoice })
    expect(onChoice).toHaveBeenCalledTimes(1)
    expect(log(s)).toEqual([])
    const b = game()
    await runTurn(b.session, '', { ...ui({ type: 'brew', chosen: true }), onChoice })
    expect(log(b.session)).toEqual([])
  })

  it('問的時候還不用問、執行時變成要問了：拒絕，不會沒問就做', async () => {
    const { session: s } = game({ intent: intent({ type: 'pour' }, { type: 'brew' }) }, teaModule({ choose: (ctx) => (ctx.state.events.some((e) => e.type === 'intent_parsed') ? DRAFT : null) }))
    const onChoice = pick({ option: 'slow' })
    const r = await runTurn(s, '倒水泡茶', { onChoice })
    expect(onChoice).not.toHaveBeenCalled()
    expect(log(s).map((x) => x.type)).toEqual(['pour'])
    expect(r.rejected).toEqual(['泡茶：還沒有挑要怎麼做'])
  })

  it('前面還有別的指令：先試跑再看要不要問（AI-73），試跑不留下任何改變；挑了照順序各做一次', async () => {
    const { session: s } = game({ intent: intent({ type: 'pour' }, { type: 'brew' }) }, teaModule({ choose: (ctx) => ((ctx.state.modules[CHOOSER] as Tea).log.length ? DRAFT : null) }))
    let seen: unknown
    const onChoice = vi.fn(async () => {
      seen = [log(s).length, s.state.events.at(-1)!.type, s.state.nextSeq - s.state.events.at(-1)!.seq]
      return { option: 'slow' }
    })
    const r = await runTurn(s, '倒水泡茶', { onChoice })
    expect(onChoice).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([0, 'turn_started', 1])
    expect(log(s).map((x) => [x.type, x.chosen])).toEqual([['pour', false], ['brew', true]])
    expect(r.rejected).toEqual([])
    eachBranchReplays(s)
  })

  it('choose 回 null：不問，照平常檢查與執行；本來就會擋掉的（來源、場景）也不問', async () => {
    const free = game({}, teaModule({ choose: () => null }))
    const onChoice = pick({ option: 'slow' })
    await runTurn(free.session, '泡茶', { onChoice })
    expect(log(free.session)).toEqual([{ type: 'brew', params: { cups: 5, note: '用新的茶葉' }, chosen: false }])
    const refused = game({}, teaModule({ choose: () => null, brew: { validate: () => ({ ok: false, severity: 'reject', reason: '沒有茶葉' }) } }))
    expect((await runTurn(refused.session, '泡茶', { onChoice })).rejected).toEqual(['泡茶：沒有茶葉'])
    for (const brew of [{ sources: ['ui'] as const }, { scenes: ['party'] }]) {
      const x = game({}, teaModule({ brew: brew as Partial<CommandHandler> }))
      const r = await runTurn(x.session, '泡茶', { onChoice })
      expect(r.rejected).toHaveLength(1)
    }
    expect(onChoice).not.toHaveBeenCalled()
  })

  it('系統送的不問，照平常執行；安靜的一輪沒有挑就寫正文', async () => {
    const { session: s, fake } = game()
    s.kernel.resolve(moduleCtx(s), [{ id: 'x', type: 'brew', params: {}, source: 'system', tier: 1 }])
    expect(log(s)).toHaveLength(1)
    const r = await runQuiet(s, { label: '泡茶', command: { type: 'brew', params: {} } }, { onChoice: pick(null) })
    expect(r.quiet).toBeUndefined()
    expect(fake.calls.map((c) => c.task)).toEqual(['narration', 'extraction'])
    const again = await runQuiet(s, { label: '泡茶', command: { type: 'brew', params: {} } }, { onChoice: pick({ option: 'quick' }) })
    expect(again.quiet).toBe(true)
  })

  it('沒有挑的不列在「已經用介面做的事」；玩家打的字照常解析', async () => {
    const { session: s, fake } = game({ intent: intent() })
    await runStaged(s, '順便開窗', [{ label: '泡一壺', command: { type: 'brew', params: {} } }, { label: '倒一杯水', command: { type: 'pour', params: {} } }], { onChoice: pick(null) })
    const asked = fake.calls.find((c) => c.task === 'intent')!.user
    expect(asked).toContain('倒一杯水')
    expect(asked).not.toContain('泡一壺')
    const e = event(s, 'turn_started')
    expect([e.commands.map((c: Command) => c.type), e.sent.map((c: Command) => c.type), e.labels]).toEqual([['pour'], ['brew', 'pour'], ['泡一壺', '倒一杯水']])
  })
})

describe('重來', () => {
  it('重生成、切換版本、存讀檔、重播都不再問；重新判定再問一次，挑別的不留前一次的參數', async () => {
    const { session: s } = game({}, teaModule({ choose: (_ctx, cmd) => ({ ...DRAFT, ...(cmd.params.how ? { preset: String(cmd.params.how) } : {}) }) }))
    for (const [input, opts] of [['泡茶', {}], ['', ui({ type: 'brew', params: { note: '介面' }, label: '泡茶' })]] as const) {
      await runTurn(s, input, { ...opts, onChoice: pick({ option: 'slow', field: 4 }) })
      const first = structuredClone(log(s))
      const onChoice = pick({ option: 'quick' })
      await regenerateTurn(s, { onChoice })
      expect(log(s)).toEqual(first)
      switchVersion(s, turnVersions(s)[0]!.versionId)
      expect(log(saveAndLoad(s))).toEqual(first)
      eachBranchReplays(s)
      expect(onChoice).not.toHaveBeenCalled()
      await rejudgeTurn(s, { onChoice })
      expect(onChoice).toHaveBeenCalledTimes(1)
      const now = log(s).at(-1)!.params as any
      expect(now.how).toBe('quick')
      expect(now).not.toHaveProperty('steps')
      expect(now).not.toHaveProperty('cups')
      // 上一次說先不要的，重新判定也會再問
      const no = pick(null)
      await rejudgeTurn(s, { onChoice: no })
      expect(log(s)).toHaveLength(first.length - 1)
      await rejudgeTurn(s, { onChoice })
      expect(onChoice).toHaveBeenCalledTimes(2)
      expect(log(s)).toHaveLength(first.length)
      eachBranchReplays(s)
    }
    rewindTurn(s)
    rewindTurn(s)
    expect(log(s)).toEqual([])
  })

  it('等的時候按停止：狀態整個還原，介面的 Promise 不用結束；挑選的畫面出錯也整輪還原', async () => {
    for (const opts of [{}, ui({ type: 'brew' })] as TurnOptions[]) {
      const { session: s } = game()
      await runTurn(s, '走走', { onChoice: pick(null) })
      const before = structuredClone(saveGame(s))
      const stop = new AbortController()
      const turn = runTurn(s, '泡茶', { ...opts, signal: stop.signal, onChoice: () => new Promise(() => setTimeout(() => stop.abort(), 5)) })
      await expect(turn).rejects.toMatchObject({ name: 'AbortError' })
      expect(saveGame(s)).toEqual(before)
      await expect(runTurn(s, '泡茶', { ...opts, onChoice: async () => { throw new Error('畫面壞了') } })).rejects.toThrow('畫面壞了')
      expect(saveGame(s)).toEqual(before)
      await runTurn(s, '泡茶', { ...opts, onChoice: pick({ option: 'quick' }) })
      expect(log(s)).toHaveLength(1)
    }
  })
})

describe('和確認卡一起', () => {
  it('話有歧義的重大決定：先挑，再出確認卡；確認之後照挑的執行，不再問', async () => {
    const { session: s } = game({ intent: intent({ type: 'brew', ask: true }) }, teaModule({ brew: { confirm: () => ({ title: '用最貴的茶葉', summary: '' }) } }))
    const onChoice = pick({ option: 'slow' })
    const r = await runTurn(s, '要不要泡呢', { onChoice })
    expect(log(s)).toEqual([])
    expect(r.pending).toHaveLength(1)
    await runTurn(s, '', { commands: [{ type: 'answer', params: { requestId: r.pending[0]!.id, answer: 'confirm' } }], onChoice })
    expect(onChoice).toHaveBeenCalledTimes(1)
    expect(log(s)).toMatchObject([{ params: { how: 'slow', steps: 3 }, chosen: true }])
    eachBranchReplays(s)
  })
})

describe('登記', () => {
  it('要開放給介面或意圖解析；立刻生效的指令不能有', () => {
    const cmd = (x: Partial<CommandHandler>): GameModule => ({ id: 'x.bad', name: '壞的', tier: 'common', commands: [{ type: 'bad', tier: 1, label: '壞', description: '壞', params: {}, choose: () => null, resolve: () => {}, ...x }] })
    expect(() => new Kernel([cmd({ sources: ['system', 'extraction'] })])).toThrow('choose')
    expect(() => new Kernel([cmd({ sources: ['ui'], instant: true })])).toThrow('choose')
    expect(() => new Kernel([cmd({ sources: ['ui'], app: true })])).toThrow('choose')
    expect(() => new Kernel([cmd({ sources: ['intent'] })])).not.toThrow()
  })
})

describe('沒有用到', () => {
  it('沒有要問的指令：回傳的事件、提示詞和以前一樣，沒有多的欄位與階段', async () => {
    const { session: s } = game({ intent: intent({ type: 'pour' }) })
    const stages: string[] = []
    const onChoice = pick(null)
    await runTurn(s, '倒水', { commands: [{ type: 'pour' }], onChoice, onStage: (x) => stages.push(x) })
    expect(stages).not.toContain('choice')
    expect(onChoice).not.toHaveBeenCalled()
    expect(Object.keys(event(s, 'turn_started'))).toEqual(['turn', 'input', 'commands'])
    expect(JSON.stringify(s.state.events)).not.toContain('chosen":true')
  })
})

describe('萃取的先執行（early）', () => {
  const recorder = (...early: string[]): GameModule => ({
    id: 'x.rec',
    name: '記帳（測試）',
    tier: 'common',
    initState: () => ({ order: [] as string[], at: [] as string[] }),
    events: { rec: { reduce: (st, e) => void ((st.modules['x.rec'] as any).order.push(e.payload.type), (st.modules['x.rec'] as any).at.push(st.locationId)), summary: (e) => `記：${String(e.payload.type)}`, undo: (ctx) => void ctx.emit('unrec'), }, unrec: () => {} },
    commands: ['a', 'b', 'c', 'd'].map((type) => ({ type, tier: 2 as const, label: type, description: type, params: {}, ...(early.includes(type) ? { early: true as const } : {}), resolve: (ctx) => void ctx.emit('rec', { type }) })),
  })
  const extraction = JSON.stringify({ narrativeLine: '走到廚房', facts: [], scene: { location: 'fsic_1f' }, commands: ['a', 'b', 'c', 'd'].map((type) => ({ type, params: {} })) })
  const order = (s: Session) => (s.state.modules['x.rec'] as any).order

  it('標了的排到前面，其餘與標了的彼此之間都照原本的先後；地點照樣最先；存的順序不變', async () => {
    for (const [early, want] of [[[], 'abcd'], [['c'], 'cabd'], [['d', 'b'], 'bdac']] as [string[], string][]) {
      const { session: s } = testSession({ ...REPLIES, intent: intent(), extraction }, [recorder(...early)])
      await runTurn(s, '去廚房')
      expect(order(s).join(''), want).toBe(want)
      expect(new Set((s.state.modules['x.rec'] as any).at)).toEqual(new Set([s.state.locationId]))
      expect(event(s, 'extraction_parsed').commands.map((c: Command) => c.type).join('')).toBe('abcd')
      eachBranchReplays(s)
      expect(coreOf(saveAndLoad(s).state)).toEqual(coreOf(s.state))
      expect(undoChange(s, turnChanges(s).find((l) => l.text === `記：${want[0]}`)!.eventId).ok).toBe(true)
    }
  })

  it('只排萃取的：意圖解析與介面送的照原本的順序', async () => {
    const cmds = ['a', 'b', 'c'].map((type) => ({ type }))
    const { session: s } = testSession({ ...REPLIES, intent: intent(...cmds) }, [recorder('c')])
    await runTurn(s, '做三件事')
    expect(order(s).join('')).toBe('abc')
  })
})
