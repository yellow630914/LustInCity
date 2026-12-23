// M8-start（dev/work/M8-start.md；ADR 0049 §2、§5、§6）：開局的勾選項目（INV-92）、模組請 AI 開一份清單、例行的行程（INV-91）。
// 三個都是給任何模組用的掛點，這裡用測試自己的模組與世界，不依賴課程。

import { describe, expect, it } from 'vitest'
import type { FakeReply } from '../src/ai/fake'
import type { ChatRequest } from '../src/ai/types'
import type { GameModule } from '../src/kernel/types'
import type { CalendarEntry } from '../src/modules/core/calendar'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { stateSections } from '../src/pipeline/context'
import { mergePrompt, MERGE_AT, UPKEEP_PER_TURN, type UpkeepJob } from '../src/pipeline/maintain'
import { runStaged } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { emit, moduleCtx, newGameFromWorld, type Session } from '../src/pipeline/session'
import { regenerateTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import { defaultPromptSet } from '../src/prompts/defaults'
import { mergePacks, sanitizeWorldPack } from '../src/world/pack'
import { applyStart, pickList } from '../src/world/start'
import type { StartOption, World } from '../src/world/types'
import { dataPath, eachBranchReplays, readJson, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60

describe('開局的勾選項目（applyStart；INV-92）', () => {
  const OPTIONS: StartOption[] = [
    {
      id: 'a', label: '身分甲', description: '換過的描述。',
      modules: { shelf: { mark: { id: 'm1' } }, purse: { coins: [{ id: 'cash', n: 5 }, { id: 'gem', n: 1 }], rates: { low: null, mid: 3 } } },
      picks: { module: 'shelf', from: 'books', where: 'open', to: 'take', title: '挑幾本', default: ['b1', 'b3'] },
    },
    { id: 'b', label: '身分乙', needs: 'a', locationId: 'fsic_1f', npcIds: ['x', 'y'], modules: { ties: { roommate: null, mate: { n: 1 } } } },
    { id: 'c', label: '身分丙', needs: 'b', description: '第三份描述。' },
  ]
  const books = [{ id: 'b1', name: '一', open: true }, { id: 'b2', name: '二' }, { id: 'b3', name: '三', open: true }, { id: 'b4', name: '四', open: true }, { name: '沒有 id', open: true }]
  const world = (options: StartOption[] | null = OPTIONS): World => {
    const { pack } = sanitizeWorldPack(readJson(dataPath('base.json')))
    const w = mergePacks([pack])
    w.modules = { shelf: { books } }
    w.start = { ...w.start!, modules: { purse: { coins: [{ id: 'cash', n: 1 }, { id: 'card', n: 2 }], rates: { low: 1, high: 9 } }, ties: { roommate: { n: 9 }, other: { n: 2 } } }, ...(options ? { options } : {}) }
    if (!options) delete w.start.options
    return w
  }
  const pick = (...ids: string[]) => ids.map((id) => ({ id }))

  it('沒有 options、有但沒勾、勾了不認得的：就是原本那一份，開局的狀態一字不差', () => {
    const [plain, w] = [world(null), world()]
    for (const chosen of [[], pick('nope'), pick('b')]) expect(applyStart(w, chosen)).toBe(w.start)
    expect(applyStart(plain, pick('a'))).toBe(plain.start)
    expect(newGameFromWorld({ ...w, start: applyStart(w, []) }, { seed: 1 })).toEqual(newGameFromWorld(plain, { seed: 1 }))
  })

  it('照順序疊：描述、地點、人物取代；模組資料同 id 取代、淺合併；null 的鍵拿掉；挑的 id 寫進去；世界資料沒有被改', () => {
    const w = world()
    const before = structuredClone(w)
    const s = applyStart(w, pick('b', 'a'))
    expect(s.protagonist).toEqual({ ...w.start!.protagonist, description: '換過的描述。' })
    expect([s.locationId, s.npcIds, s.time]).toEqual(['fsic_1f', ['x', 'y'], w.start!.time])
    expect(s.modules).toEqual({
      purse: { coins: [{ id: 'cash', n: 5 }, { id: 'card', n: 2 }, { id: 'gem', n: 1 }], rates: { mid: 3, high: 9 } },
      ties: { other: { n: 2 }, mate: { n: 1 } },
      shelf: { mark: { id: 'm1' }, take: ['b1', 'b3'] },
    })
    expect(applyStart(w, pick('a', 'b', 'c')).protagonist.description).toBe('第三份描述。')
    expect(w).toEqual(before)
  })

  it('前提沒勾的略過（前提自己被略過也算）；挑的只收清單上的，照清單的順序；挑零個就是零個', () => {
    const w = world()
    expect(applyStart(w, pick('a', 'c')).protagonist.description).toBe('換過的描述。')
    expect(applyStart(w, pick('c'))).toBe(w.start)
    const take = (picks: string[]) => any(applyStart(w, [{ id: 'a', picks }]).modules).shelf.take
    expect(take(['b4', 'b2', 'zzz', 'b1'])).toEqual(['b1', 'b4'])
    expect(take([])).toEqual([])
    expect(pickList(w, OPTIONS[0]!).map((x) => x.id)).toEqual(['b1', 'b3', 'b4'])
    // 清單不在：不寫那個鍵
    expect(any(applyStart({ ...w, modules: {} }, pick('a')).modules).shelf).toEqual({ mark: { id: 'm1' } })
    expect(pickList({ ...w, modules: {} }, OPTIONS[0]!)).toEqual([])
    expect(pickList(w, OPTIONS[1]!)).toEqual([])
  })

  it('世界包的檢查：id、名稱必填、不重複；前提要排在前面；挑選的欄位不全就拿掉；都回報', () => {
    const raw = any(readJson(dataPath('base.json')))
    const read = (options: unknown) => {
      const r = sanitizeWorldPack({ ...raw, modules: { ...raw.modules, shelf: { books } }, start: { ...raw.start, options } })
      return { options: r.pack.start!.options, problems: r.problems.filter((p) => p.where.startsWith('start.options')).map((p) => p.where) }
    }
    expect(read(OPTIONS)).toEqual({ options: OPTIONS, problems: [] })
    expect(read(undefined)).toEqual({ options: undefined, problems: [] })
    expect(read('x').problems).toEqual(['start.options'])
    const bad = read([{ label: '沒有 id' }, { id: 'n' }, 3, { id: 'late', label: '太早', needs: 'a' }, { id: 'a', label: '甲', picks: { module: 'shelf', from: 'books' } }, { id: 'a', label: '又一個' }, { id: 'd', label: '丁', modules: { ok: { k: null }, no: null }, picks: { module: 'shelf', from: 'none', to: 't', title: '挑' } }, { id: 'e', label: '戊', picks: { module: 'shelf', from: 'books', to: 't', title: '挑', default: ['zzz'] } }])
    expect(bad.options!.map((o) => o.id)).toEqual(['a', 'd', 'e'])
    expect(bad.options![0]).toEqual({ id: 'a', label: '甲' })
    expect(bad.options![1]!.modules).toEqual({ ok: { k: null } })
    expect(bad.problems).toEqual(['start.options[0]', 'start.options[1]', 'start.options[2]', 'start.options[3]', 'start.options[4].picks', 'start.options[5]', 'start.options[6].modules.no', 'start.options[6].picks', 'start.options[7].picks'])
  })
})

// ---- upkeepJobs ----

/** 測試模組：want 是現在要的工作；結果用 take_list 收下，名單空的拒絕，boom 會丟例外，echo 是它引起的後續指令 */
function lister(want: (ctx: any) => unknown): GameModule {
  return {
    id: 'test.list', name: '清單（測試）', tier: 'common',
    initState: () => ({ names: [] }),
    events: {
      list_taken: { reduce: (state, e) => void (any(state.modules['test.list']).names = [...any(state.modules['test.list']).names, ...(e.payload.names as string[])]), summary: (e) => `清單：${(e.payload.names as string[]).join('、')}` },
      list_boom: () => {
        throw new Error('reducer 壞掉')
      },
    },
    commands: [
      {
        type: 'take_list', tier: 2, sources: ['system'], unlisted: true, label: '開清單', description: '收下清單', params: {},
        validate: (_ctx, cmd) => (any(cmd.params.result).names?.length ? { ok: true } : { ok: false, severity: 'reject', reason: '一個都沒有' }),
        resolve(ctx, cmd) {
          ctx.emit('list_taken', { names: any(cmd.params.result).names.map((n: string) => `${cmd.params.term ?? ''}${n}`) })
          if (any(cmd.params.result).boom) ctx.emit('list_boom')
          if (any(cmd.params.result).echo) ctx.dispatch('take_list', { result: { names: [] } })
        },
      },
    ],
    contributes: { upkeepJobs: (ctx) => want(ctx) },
  }
}
const JOB: UpkeepJob = { key: 'k1', label: '開一份清單', input: [{ title: '這間店', text: '巷口的書店' }], spec: '"names": ["名稱"]', command: 'take_list', params: { term: '秋' } }

function game(want: (ctx: any) => unknown, reply: FakeReply, modules: GameModule[] = []) {
  const t = testSession({ intent: '{"commands":[]}', narration: '她在書店門口站了一會兒。', extraction: '{"narrativeLine":"閒晃","facts":[]}', summarization: reply }, [lister(want), ...modules])
  const sent = () => t.fake.calls.filter((c) => c.task === 'summarization')
  return { ...t, s: t.session, sent }
}
const names = (s: Session) => any(s.state.modules['test.list']).names as string[]
const failed = (s: Session) => s.state.events.filter((e) => e.type === 'upkeep_failed')
const until = (names: number, job: unknown = JOB) => (ctx: any) => (any(ctx.state.modules['test.list']).names.length < names ? job : null)

describe('模組請 AI 開一份清單（貢獻點 upkeepJobs；INV-91）', () => {
  it('在一輪最後送出：只有模組給的段落與要寫的；結果由模組自己的指令收下，進本輪變化、不能撤銷', async () => {
    const { s, sent } = game(until(1), '{"names":["詩集","地圖"]}')
    const r = await runTurn(s, '走進書店')
    expect(sent()).toHaveLength(1)
    const text = sent()[0]!.user
    for (const t of ['這間店', '巷口的書店', '要寫的', JOB.spec]) expect(text).toContain(t)
    expect(text).not.toContain('她在書店門口')
    expect([names(s), r.warnings]).toEqual([['秋詩集', '秋地圖'], []])
    expect(r.changes.find((c) => c.text === '清單：秋詩集、秋地圖')).toMatchObject({ undoable: false })
    expect(r.prompts && r.memoryPrompts).toHaveLength(1)
    await runTurn(s, '繼續走')
    expect(sent()).toHaveLength(1)
  })

  it('沒有人貢獻、貢獻 null：和沒有這個模組時一字不差', async () => {
    const run = async (modules: GameModule[]) => {
      const t = testSession({ intent: '{"commands":[]}', narration: '她在門口。', extraction: '{}' }, modules)
      for (const x of ['走走', '看看']) await runTurn(t.session, x)
      return t.fake.calls.map((c) => [c.task, c.system, c.user])
    }
    const plain = await run([])
    expect(await run([{ ...lister(() => null) }])).toEqual(plain)
    expect(await run([{ ...lister(() => null), contributes: {} }])).toEqual(plain)
  })

  it('形狀不對的、不是自己的指令、同名的第二個略過；同一個模組可以有好幾個', async () => {
    const bad = [null, 3, { ...JOB, key: '' }, { ...JOB, input: 'x' }, { ...JOB, input: [{ title: 1, text: '' }] }, { ...JOB, spec: ' ' }, { ...JOB, params: [] }, { ...JOB, command: 'wait' }, { ...JOB, command: 'nope' }]
    const { s, sent } = game(until(1, [...bad, JOB, { ...JOB, label: '重複' }, { ...JOB, key: 'k2', params: undefined }]), '{"names":["詩集"]}')
    const r = await runTurn(s, '走進書店')
    expect(sent()).toHaveLength(2)
    expect([names(s), r.warnings]).toEqual([['秋詩集', '詩集'], []])
  })

  it('自己帶角色說明：取代記錄員那一段，記錄員的規則也不放；用語的規則、玩家自己加的規則與世界概述照放；沒帶的一字不差', async () => {
    const run = async (job: unknown, set = defaultPromptSet()) => {
      const { s, sent } = game(until(1, job), '{"names":["詩集"]}')
      s.prompts = set
      const r = await runTurn(s, '走進書店')
      expect([names(s), r.warnings]).toEqual([['秋詩集'], []])
      return { ...sent()[0]!, city: s.world.meta.city, setting: s.world.setting }
    }
    const mine = defaultPromptSet()
    mine.tasks.summarization.rules.push({ id: 'my1', name: '我的', text: '書名加書名號。', on: true })
    const [, S2, S3, S4] = mine.tasks.summarization.rules.map((r) => r.text)
    const plain = await run(JOB, mine)
    const own = await run({ ...JOB, role: '你是{{city}}的書店老闆。用{{language}}。' }, mine)
    expect(plain.system.startsWith(mine.tasks.summarization.preamble)).toBe(true)
    for (const t of [S2!, S3!, '書名加書名號。', plain.setting]) expect(plain.system).toContain(t)
    expect(own.system.startsWith(`你是${own.city}的書店老闆。用${mine.language}。\n\n【規則】\n1. ${S4!.replaceAll('{{language}}', mine.language)}\n2. 書名加書名號。\n\n`)).toBe(true)
    expect(own.system).toContain(own.setting)
    for (const t of ['記錄員', '不預告', '紀要']) expect(own.system).not.toContain(t)
    // 要寫的、資料、輸出格式相同；沒帶的和內建的整理工作是同一份 system
    expect(own.user).toBe(plain.user)
    const { s } = game(() => null, '{}')
    s.prompts = mine
    expect(plain.system).toBe(mergePrompt(s, { npcId: 'x', facts: [] }).system)
    // 寫錯的（空白、不是文字）：和其他寫錯的欄位一樣，這個工作略過
    for (const role of ['  ', 3]) {
      const bad = game(until(1, { ...JOB, role }), '{"names":["詩集"]}')
      await runTurn(bad.s, '走進書店')
      expect(bad.sent()).toEqual([])
    }
  })

  it('壞掉的 JSON、不是物件、指令拒絕、AI 丟例外、寫入丟例外：都不影響這一輪，什麼都沒寫，照 2、4 輪退避；成功後歸零', async () => {
    let n = 0
    const replies: FakeReply[] = ['不是 JSON', '["詩集"]', '{"names":[]}', () => { throw new Error('服務掛了') }, '{"names":["詩集"],"boom":true}']
    for (const [i, reply] of replies.entries()) {
      const { s, sent } = game(until(1), reply)
      const r = await runTurn(s, '走進書店')
      expect([names(s), s.state.records.length, r.warnings.length], `第 ${i + 1} 種`).toEqual([[], 1, 1])
      expect(r.warnings[0]).toMatch(/^開一份清單失敗：.+（2 輪後再試）$/)
      expect(s.state.events.filter((e) => ['list_taken', 'command_rejected'].includes(e.type))).toEqual([])
      expect(failed(s).map((e) => e.payload.job)).toEqual(['mod:test.list:k1'])
      const turns: number[] = []
      for (let k = 0; k < 7; k++) {
        const c = sent().length
        await runTurn(s, '繼續走')
        if (sent().length > c) turns.push(s.state.turn)
      }
      expect(turns, `第 ${i + 1} 種`).toEqual([3, 7])
      eachBranchReplays(s)
    }
    // 成功過一次之後，再失敗又從 2 輪開始
    const { s, sent } = game(until(2), () => (++n === 2 ? '{"names":["詩集"]}' : '壞的'))
    const at: number[] = []
    for (let k = 0; k < 6; k++) {
      const c = sent().length
      await runTurn(s, '繼續走')
      if (sent().length > c) at.push(s.state.turn)
    }
    expect(at).toEqual([1, 3, 4, 6])
    expect(failed(s).map((e) => e.payload.fails)).toEqual([1, 1, 2])
  })

  it('它引起的後續指令被拒絕不算失敗', async () => {
    const { s } = game(until(1), '{"names":["詩集"],"echo":true}')
    const r = await runTurn(s, '走進書店')
    expect([names(s), failed(s), r.warnings]).toEqual([['秋詩集'], [], []])
  })

  it('once：失敗過就不再試；換一個 key 又可以；玩家按停止的不算失敗', async () => {
    let key = 'k1'
    const { s, sent } = game((ctx) => until(1, { ...JOB, key, once: true })(ctx), '壞的')
    const r = await runTurn(s, '走進書店')
    expect(r.warnings).toEqual(['開一份清單失敗：輸出不是 JSON：壞的（不再試）'])
    for (let i = 0; i < 12; i++) await runTurn(s, '繼續走')
    expect(sent()).toHaveLength(1)
    key = 'k2'
    await runTurn(s, '繼續走')
    expect(sent()).toHaveLength(2)

    const stop = new AbortController()
    let halt = true
    const b = game(until(1, { ...JOB, once: true }), () => {
      if (!halt) return '{"names":["詩集"]}'
      stop.abort()
      throw new Error('aborted')
    })
    const r2 = await runTurn(b.s, '走進書店', { signal: stop.signal })
    expect([r2.warnings.length, failed(b.s)]).toEqual([1, []])
    expect(r2.warnings[0]).toContain('已停止')
    halt = false
    await runTurn(b.s, '繼續走')
    expect(names(b.s)).toEqual(['秋詩集'])
  })

  it(`內建的工作已經 ${UPKEEP_PER_TURN} 個時排到下一輪`, async () => {
    // 主角的部位一個、筆記太多的人物兩個＝三個內建的，同一輪到期
    const parts: GameModule = { id: 'test.changes', name: '改變（測試）', tier: 'common', contributes: { bodyChanges: () => ({ key: 'x', parts: ['chest'], text: '變化', step: 4, line: '完成', turn: 0 }) } }
    const { s, sent } = game(until(1), (r: ChatRequest) => (r.user.includes(JOB.spec) ? '{"names":["詩集"]}' : r.user.includes('要更新的部位') ? '{"parts":[]}' : '{"facts":["整理成一條"]}'), [parts])
    for (const id of ['p1', 'p2']) {
      emit(s, 'npc_created', { npc: { id, name: `人物${id}`, age: 25, description: '同事', aliases: [], facts: [], origin: 'narrative' } })
      for (let i = 0; i <= MERGE_AT; i++) emit(s, 'npc_noted', { npcId: id, note: `${id} 的第 ${i} 件事`, importance: 3 })
    }
    await runTurn(s, '走走')
    expect(sent().map((c) => c.user.includes(JOB.spec))).toEqual([false, false, false])
    expect(names(s)).toEqual([])
    await runTurn(s, '走走')
    expect(sent().slice(UPKEEP_PER_TURN).map((c) => c.user.includes(JOB.spec))).toEqual([true])
    expect(names(s)).toEqual(['秋詩集'])
  })

  it('重播、切換版本、存讀檔不呼叫 AI；重生成的新版本自己開一次', async () => {
    let n = 0
    const { s, sent, fake } = game(until(1), () => `{"names":["第 ${++n} 份"]}`)
    await runTurn(s, '走進書店')
    await regenerateTurn(s)
    expect([sent().length, names(s)]).toEqual([2, ['秋第 2 份']])
    const calls = fake.calls.length
    const first = turnVersions(s)[0]!
    switchVersion(s, first.versionId)
    expect(names(s)).toEqual(['秋第 1 份'])
    expect(names(saveAndLoad(s))).toEqual(['秋第 1 份'])
    eachBranchReplays(s)
    expect(fake.calls).toHaveLength(calls)
  })
})

// ---- 例行的行程 ----

/** 測試模組：book / unbook 送後續指令排入、取消；記下結束的行程 */
const planner: GameModule = {
  id: 'test.plan', name: '排程（測試）', tier: 'common',
  initState: () => ({ ended: [] }),
  events: { plan_ended: (state, e) => void (any(state.modules['test.plan']).ended = [...any(state.modules['test.plan']).ended, e.payload.ref]) },
  commands: [
    { type: 'book', tier: 2, sources: ['ui'], label: '排', description: '排', params: {}, resolve: (ctx, cmd) => { for (const e of cmd.params.entries as Record<string, unknown>[]) ctx.dispatch('add_calendar_entry', { routine: true, ...e }) } },
    { type: 'unbook', tier: 2, sources: ['ui'], label: '取消', description: '取消', params: {}, resolve: (ctx, cmd) => ctx.dispatch('cancel_calendar_entry', { id: cmd.params.id }) },
  ],
  subscribe: [{ id: 'plan.ended', events: ['calendar_entry_ended'], run: (ctx, e) => { if (e.payload.owner === 'test.plan') ctx.emit('plan_ended', { ref: e.payload.ref }) } }],
}

describe('例行的行程（routine；INV-91）', () => {
  const plan = (extraction: unknown[] = []) => {
    const t = testSession({ intent: '{"commands":[]}', narration: '她看了一眼時間。', extraction: () => JSON.stringify({ narrativeLine: '過日子', facts: [], commands: extraction.splice(0) }) }, [planner])
    const s = t.session
    const at = (day: number, h: number) => day * DAY + h * 60
    const cmd = (type: string, params: Record<string, unknown>, source = 'ui') => resolveCommands(s, [any({ id: `t${s.state.nextSeq}`, type, params, source, tier: 2 })], { ambient: false })
    const entries = () => any(moduleCtx(s)).query('core.calendar.entries') as CalendarEntry[]
    const count = (task: string) => t.fake.calls.filter((c) => c.task === task).length
    return { ...t, s, at, cmd, entries, count }
  }
  const LESSON = { title: '每週的課', minutes: 120, ref: 'c1@1', location: 'fsic_1f' }

  it('安靜地排入與取消：沒有判定結果、不進本輪變化；結束時照常發事件（帶 owner、ref）', async () => {
    const { s, at, cmd, entries } = plan()
    const r = cmd('book', { entries: [{ ...LESSON, start: at(1, 10) }, { ...LESSON, ref: 'c1@2', start: at(3, 10) }] })
    expect([r.facts, r.rejected, r.hooks]).toEqual([[], [], []])
    expect(entries()).toEqual([expect.objectContaining({ owner: 'test.plan', ref: 'c1@1', routine: true, start: at(1, 10), end: at(1, 12) }), expect.objectContaining({ ref: 'c1@2', routine: true })])
    const r2 = cmd('unbook', { id: entries()[1]!.id })
    expect([r2.facts, entries().length]).toEqual([[], 1])
    expect(s.state.events.filter((e) => e.type.startsWith('calendar_') && e.summary)).toEqual([])
    await runStaged(s, '', [{ label: '等', command: { type: 'wait', params: { minutes: 2 * DAY } } }])
    expect([entries(), any(s.state.modules['test.plan']).ended]).toEqual([[], ['c1@1']])
    eachBranchReplays(s)
  })

  it('一輪跨過它：不提醒、沒有鉤子，安靜的還是安靜的；一般的行程照舊改寫正文', async () => {
    for (const [routine, quiet] of [[true, true], [false, false]] as const) {
      const { s, at, cmd, count } = plan()
      cmd('book', { entries: [{ ...LESSON, start: at(0, 14), routine }] })
      const r = await runTurn(s, '', { commands: [{ type: 'wait', params: { minutes: 8 * 60 } }], quiet: true } as any)
      expect([!!r.quiet, count('narration'), r.changes.some((c) => c.text.includes('提醒'))], `routine: ${routine}`).toEqual([quiet, quiet ? 0 : 1, !quiet])
    }
  })

  it('只有模組能用：AI 送的 routine、ref 沒有作用', async () => {
    const x = plan([{ type: 'add_calendar_entry', params: { title: '和朋友吃飯', day: '明天', time: '18:00', routine: true, ref: 'c1@9' } }])
    const r = await runTurn(x.s, '約她吃飯')
    expect(x.entries()).toEqual([expect.objectContaining({ title: '和朋友吃飯' })])
    expect([x.entries()[0]!.routine, x.entries()[0]!.ref]).toEqual([undefined, undefined])
    expect(r.changes.some((c) => c.text.includes('和朋友吃飯') && c.undoable)).toBe(true)
    // 也躲不過「已經有這個行程」
    expect(x.cmd('add_calendar_entry', { title: '和朋友吃飯', day: '明天', time: '18:00', routine: true, ref: 'c1@8' }, 'extraction').rejected).toHaveLength(1)
    expect(x.entries()).toHaveLength(1)
  })

  it('AI 已經記了一筆名稱差不多的，照樣排得進來；同一堂不排兩次', () => {
    const { at, cmd, entries } = plan()
    cmd('add_calendar_entry', { title: '去上每週的課', day: '明天', time: '10:00' }, 'extraction')
    cmd('book', { entries: [{ ...LESSON, start: at(1, 10) }] })
    cmd('book', { entries: [{ ...LESSON, start: at(1, 10) }] })
    expect(entries().map((e) => !!e.routine).sort()).toEqual([false, true])
  })

  it('正文寫取消（停課）的照樣列出來，可以撤銷；撤銷後還是例行的', async () => {
    const list: unknown[] = []
    const x = plan(list)
    x.cmd('book', { entries: [{ ...LESSON, start: x.at(1, 10) }] })
    list.push({ type: 'cancel_calendar_entry', params: { id: x.entries()[0]!.id } })
    await runTurn(x.s, '看公告')
    expect(x.entries()).toEqual([])
    const line = turnChanges(x.s, x.s.state.turn).find((c) => c.text === '取消行程：每週的課')!
    expect(undoChange(x.s, line.eventId)).toMatchObject({ ok: true })
    expect(x.entries()).toEqual([expect.objectContaining({ routine: true, reminded: true })])
  })

  it('狀態欄逐筆只列今天與明天的，之後一週內的收成一行；其他約定照舊七天；給 AI 的行程與時間衝突照舊', () => {
    const { s, at, cmd, entries } = plan()
    cmd('book', { entries: [1, 2, 3].map((d) => ({ ...LESSON, title: `第 ${d} 天的課`, ref: `c1@${d}`, start: at(d, 10) })) })
    cmd('add_calendar_entry', { title: '看牙醫', day: '第 4 天', time: '11:00' }, 'extraction')
    const group = any(s.kernel.status(moduleCtx(s)).find((g) => g.id === 'calendar'))
    const shown = group.items.map((i: any) => i.text)
    expect(shown.filter((t: string) => t.includes('課'))).toEqual(['第 1 天的課', '週三 10:00 第 2 天的課、週四 10:00 第 3 天的課（時間衝突）'])
    expect(shown).toContain('看牙醫（時間衝突）')
    expect(any(moduleCtx(s)).query('core.calendar.conflicts')).toHaveLength(2)
    expect(entries()).toHaveLength(4)
    const text = (task: 'narration' | 'intent') => stateSections(s, task).map((x) => x.text).join('\n')
    expect(text('narration')).toContain('第 1 天的課')
    for (const t of ['第 2 天的課', '第 3 天的課', '看牙醫']) expect(text('intent')).toContain(t)
  })
})
