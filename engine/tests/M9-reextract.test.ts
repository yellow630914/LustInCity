// 再記一次（dev/work/M9-reextract.md；ADR 0060；INV-122）：正文、版本 id、判定、擲骰不變，只重跑萃取、記帳、整理記憶。
// 沒記到就整個退回原狀；玩家改過的照玩家改的。

import { describe, expect, it } from 'vitest'
import { AiRefusal } from '../src/ai/errors'
import type { GameModule } from '../src/kernel/types'
import { coursesModule } from '../src/modules/common/courses'
import { economyModule } from '../src/modules/common/economy'
import { relationsModule } from '../src/modules/common/relations'
import { treatmentModule } from '../src/modules/common/treatment'
import { runAction } from '../src/pipeline/actions'
import { runCrowd } from '../src/pipeline/crowd'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { allEvents, saveGame } from '../src/pipeline/timeline'
import { reextractState, reextractTurn, regenerateTurn, rejudgeTurn, rewindTurn, runTurn, switchVersion, turnVersions, type TurnResult } from '../src/pipeline/turn'
import { BOARD_FIXTURE_ID, boardFixture, energyFixture, mailboxFixture, panelFixture, sceneFixture, type BoardFixtureState } from '../src/testing/fixtures'
import type { World } from '../src/world/types'
import { coreOf, eachBranchReplays, energy, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
type Cmd = { type: string; params?: Record<string, unknown> }
interface Ex {
  line?: string
  facts?: string[]
  commands?: Cmd[]
  [k: string]: unknown
}
const NPC = { new: true, name: '林小滿', age: 24, description: '便利店店員', role: 'present' }
const ex = ({ line = '在店裡聊了幾句', ...x }: Ex = {}) => JSON.stringify({ narrativeLine: line, facts: [], ...x })
const REFUSAL = 'stop_reason: refusal · category: general_harms'

/** reply：下一次（起）萃取回什麼；字串照送，錯誤照丟 */
function stage(modules: GameModule[] = [energyFixture], opts: { world?: (w: World) => World; intent?: Cmd[] } = {}) {
  let reply: string | Error = ex()
  let n = 0
  const next = { intent: [...(opts.intent ?? [])] as Cmd[] }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: () => `第 ${++n} 段：你在便利店裡站了一會兒，林小滿把找的錢推過來。`,
      extraction: () => {
        if (reply instanceof Error) throw reply
        return reply
      },
      summarization: '{"text":"這幾天都在店裡。","keyFacts":[]}',
      crowd: '{"who":"甲","text":"新貼的字條"}',
    },
    modules,
    opts.world ? { world: opts.world } : {},
  )
  const play = (x: Ex | string | Error = {}, input = '進去看看', intent: Cmd[] = []) => {
    reply = typeof x === 'string' || x instanceof Error ? x : ex(x)
    next.intent = intent
    return runTurn(s, input)
  }
  const again = (x: Ex | string | Error = {}, to: Session = s) => {
    reply = typeof x === 'string' || x instanceof Error ? x : ex(x)
    return reextractTurn(to)
  }
  const calls = (task: string) => fake.calls.filter((c) => c.task === task).length
  return { s, fake, play, again, calls, says: (x: Ex | string | Error) => void (reply = typeof x === 'string' || x instanceof Error ? x : ex(x)) }
}
/** 這一輪到正文為止的事件 */
const judged = (s: Session) => {
  const end = s.state.events.filter((e) => e.type === 'narration_written').at(-1)!.seq
  return s.state.events.filter((e) => e.seq <= end && !e.manual)
}
const drain = (delta: number): Cmd => ({ type: 'modify_energy', params: { delta } })
const everything = (s: Session) => JSON.parse(JSON.stringify(saveGame(s)))

describe('再記一次', () => {
  it('上一次沒記到：正文、版本 id、判定、擲骰是同一批事件，只叫一次萃取；記錄補上；存讀檔、重播一致，重播不叫 AI', async () => {
    const { s, play, again, calls } = stage()
    const r1 = await play(new AiRefusal({ stop_reason: 'refusal', category: 'general_harms' }), '試試手氣', [{ type: 'try_luck' }])
    expect(r1.warnings).toEqual([`萃取失敗：${REFUSAL}`])
    expect(reextractState(s)).toEqual({ can: true, missed: true })
    expect(reextractState(saveAndLoad(s))).toEqual({ can: true, missed: true })
    const kept = judged(s)
    const roll = any(s.state.modules['test.energy']).lastRoll

    const r2 = await again({ facts: ['林小滿知道你在找工作'], characters: [NPC], commands: [drain(-10)] })
    expect(r2).toMatchObject({ turn: 1, versionId: r1.versionId, body: r1.body, brief: r1.brief, warnings: [], stopReason: r1.stopReason })
    expect(judged(s)).toEqual(kept)
    expect(any(s.state.modules['test.energy']).lastRoll).toBe(roll)
    expect([calls('intent'), calls('narration'), calls('extraction')]).toEqual([1, 1, 2])
    expect(s.state.records).toEqual([expect.objectContaining({ id: 'rec1', narrativeLine: '在店裡聊了幾句', facts: expect.arrayContaining(['林小滿知道你在找工作']) })])
    expect(s.state.narrative).toHaveLength(1)
    expect(energy(s)).toBe(70)
    expect(reextractState(s)).toEqual({ can: true, missed: false })

    const total = calls('extraction') + calls('narration')
    eachBranchReplays(s)
    expect(coreOf(saveAndLoad(s).state)).toEqual(coreOf(s.state))
    expect(calls('extraction') + calls('narration')).toBe(total)
  })

  it('記得不對：先退回那一份造成的改動再記，錢、人物、事實、紀要都不會有兩份；不是新的版本', async () => {
    const { s, play, again } = stage()
    await play({ facts: ['欠林小滿三百元'], characters: [NPC], commands: [drain(-10)] })
    const r = await again({ facts: ['還了林小滿三百元'], characters: [NPC], commands: [drain(-20)] })
    expect(energy(s)).toBe(60)
    expect(s.state.facts).toEqual(['還了林小滿三百元'])
    expect(Object.values(s.state.npcs).filter((n) => n.name === '林小滿')).toHaveLength(1)
    expect(s.state.records).toHaveLength(1)
    expect(r.changes.map((c) => c.text)).not.toContainEqual(expect.stringContaining('欠林小滿'))
    expect(turnVersions(s)).toEqual([{ versionId: 't1v1', branchId: r.branchId, index: 1, kind: 'original', current: true }])
    // 之後照常玩：一次就是一次
    await play({ commands: [drain(-5)] })
    expect(energy(s)).toBe(55)
    expect(s.state.records.map((x) => x.id)).toEqual(['rec1', 'rec2'])
    eachBranchReplays(s)
  })

  it('沒有改過資料時，送出的萃取提示詞和第一次一字不差', async () => {
    const { s, play, again, fake } = stage([energyFixture, relationsModule as GameModule])
    await play({ characters: [NPC], facts: ['甲'], commands: [drain(-10)] })
    await again()
    const sent = fake.calls.filter((c) => c.task === 'extraction')
    expect(sent).toHaveLength(2)
    expect([sent[1]!.system, sent[1]!.user]).toEqual([sent[0]!.system, sent[0]!.user])
    expect(s.state.facts).toEqual([])
  })

  it.each([
    ['服務拒答', new AiRefusal({ stop_reason: 'refusal', category: 'general_harms' }), REFUSAL],
    ['模型用文字拒答', '抱歉，我沒辦法記錄這段內容。', '萃取的輸出不是 JSON：抱歉，我沒辦法記錄這段內容。'],
    ['空的 JSON', '{}', '萃取什麼都沒有寫'],
    ['其他錯誤', new Error('fetch failed'), 'fetch failed'],
  ])('又沒記到（%s）：原樣丟出錯誤，狀態、分支、存檔和按之前一樣', async (_name, reply, message) => {
    const { s, play, again, calls } = stage()
    await play({ facts: ['原本記的'], characters: [NPC], commands: [drain(-10)] })
    const before = everything(s)
    await expect(again(reply)).rejects.toThrow(message)
    expect(everything(s)).toEqual(before)
    expect(calls('extraction')).toBe(2) // 不自動重試、不換模型
    expect(reextractState(s)).toEqual({ can: true, missed: false })
    // 再按一次成功
    await again({ facts: ['重新記的'] })
    expect(s.state.facts).toEqual(['重新記的'])
  })

  it('按停止：和按之前一樣', async () => {
    const { s, play, again } = stage()
    await play({ facts: ['原本記的'] })
    const before = everything(s)
    await expect(again(Object.assign(new Error('Request was aborted.'), { name: 'AbortError' }))).rejects.toThrow('Request was aborted.')
    expect(everything(s)).toEqual(before)
  })

  it('萃取拆成三個請求時，有一段沒記到就整個不算', async () => {
    const { s, play, again } = stage()
    await play({ facts: ['原本記的'] })
    s.ai.config.extractionSplit = true
    const before = everything(s)
    const reply = s.ai.chat.bind(s.ai)
    let n = 0
    s.ai.chat = (async (task: any, ...rest: any[]) => {
      if (task === 'extraction' && ++n === 2) throw new AiRefusal({ finish_reason: 'content_filter' })
      return any(reply)(task, ...rest)
    }) as any
    await expect(again({ facts: ['重新記的'] })).rejects.toThrow('finish_reason: content_filter')
    expect(everything(s)).toEqual(before)
  })

  it('不能用：還沒玩、系統紀錄、舊版本的存檔、一輪進行中；倒回之後可以對前一輪用', async () => {
    const { s, play, again } = stage()
    expect(reextractState(s)).toEqual({ can: false, missed: false, reason: '還沒有可以記的一輪' })
    await expect(again()).rejects.toThrow('還沒有可以記的一輪')
    const p = play({ facts: ['第一輪'] })
    expect(reextractState(s)).toMatchObject({ can: false, reason: '這一輪還在進行' })
    await expect(reextractTurn(s)).rejects.toThrow('這一輪還在進行')
    await p
    expect(s.state.facts).toEqual(['第一輪'])

    await runAction(s, 'test.work', {})
    if (s.state.narrative.at(-1)!.quiet) expect(reextractState(s)).toMatchObject({ can: false, reason: '這一輪是系統紀錄，沒有正文可以記' })
    rewindTurn(s)
    await again({ facts: ['第一輪重新記'] })
    expect(s.state.turn).toBe(1)
    expect(s.state.facts).toEqual(['第一輪重新記'])
    eachBranchReplays(s)

    const { state } = everything(s)
    const old = saveAndLoad(Object.assign(Object.create(Object.getPrototypeOf(s)), s, { state, timeline: undefined }))
    expect(reextractState(old)).toMatchObject({ can: false, reason: '這一輪是在舊版本存的，不能再記一次' })
  })
})

describe('再記一次與版本、倒回', () => {
  it('切換版本：每一版用自己最新的那一份記錄；重生成、重新判定、再記好幾次都一樣', async () => {
    const { s, play, again, says } = stage()
    await play({ facts: ['一之一'] })
    await again({ facts: ['一之二'] })
    await again({ facts: ['一之三'] })
    says({ facts: ['二之一'] })
    await regenerateTurn(s)
    expect(turnVersions(s).map((v) => [v.versionId, v.kind, v.current])).toEqual([
      ['t1v1', 'original', false],
      ['t1v2', 'regenerate', true],
    ])
    await again({ facts: ['二之二'] })
    const at = (id: string) => {
      switchVersion(s, id)
      expect(turnVersions(s).find((v) => v.current)).toMatchObject({ versionId: id, branchId: s.state.branchId })
      return s.state.facts
    }
    expect(at('t1v1')).toEqual(['一之三'])
    expect(at('t1v2')).toEqual(['二之二'])
    expect(at('t1v1')).toEqual(['一之三'])
    const loaded = saveAndLoad(s)
    switchVersion(loaded, 't1v2')
    expect(loaded.state.facts).toEqual(['二之二'])

    says({ facts: ['三之一'] })
    await rejudgeTurn(s)
    expect(turnVersions(s).map((v) => v.versionId)).toEqual(['t1v1', 't1v2', 't1v3'])
    expect(at('t1v2')).toEqual(['二之二'])
    eachBranchReplays(s)
  })

  it('倒回：回到這一輪開始前；再玩出來的是另一版，切回去是再記過的那一份', async () => {
    const { s, play, again } = stage()
    const start = coreOf(structuredClone(s.state))
    await play({ facts: ['原本'], commands: [drain(-10)] })
    await again({ facts: ['重新記'], commands: [drain(-20)] })
    rewindTurn(s)
    expect(coreOf(s.state)).toEqual(start)
    await play({ facts: ['重玩'] })
    switchVersion(s, 't1v1')
    expect([s.state.facts, energy(s)]).toEqual([['重新記'], 60])
    eachBranchReplays(s)
  })
})

describe('再記一次與玩家改過的資料', () => {
  const relation = (s: Session, id: string) => any(s.state.modules.relations)[id]
  const met = { characters: [NPC], commands: [{ type: 'adjust_relation', params: { npc: '林小滿', affinity: 5 } }] }

  it('玩家改過的關係：新的記錄又動到時，以玩家改的為準，並告訴玩家；沒動到就什麼都不多說', async () => {
    // 有人訂閱玩家的修改（引起的事各記一次）：照著再寫一次時不再引起
    const watcher: GameModule<{ n: number }> = {
      id: 'test.watcher',
      name: '在看的（測試）',
      tier: 'common',
      initState: () => ({ n: 0 }),
      events: { test_watched: (state) => void any(state.modules['test.watcher']).n++ },
      subscribe: [{ id: 'test.watcher', events: ['relation_set'], run: (ctx) => void ctx.emit('test_watched', {}) }],
    }
    const { s, play, again } = stage([relationsModule, watcher] as GameModule[])
    await play(met)
    const id = Object.values(s.state.npcs).find((n) => n.name === '林小滿')!.id
    expect(runInstant(s, { type: 'set_relation', params: { npc: id, affinity: 40 } }).ok).toBe(true)

    const r = await again(met)
    expect(relation(s, id).affinity).toBe(40)
    expect(any(s.state.modules['test.watcher']).n).toBe(1)
    const line = s.state.events.filter((e) => e.restates).at(-1)!
    expect(r.warnings).toEqual([`你改過的照你改的留著：${line.summary}`])
    // 本輪變化只列一行「你改的」，不能撤銷
    expect(r.changes.filter((c) => c.manual)).toEqual([expect.objectContaining({ eventId: line.id, text: line.summary, undoable: false })])
    // 只屬於這個分支：別的版本不多一筆
    expect(line.manual).toBeUndefined()

    expect((await again({ characters: [NPC] })).warnings).toEqual([])
    expect(relation(s, id).affinity).toBe(40)
    expect(coreOf(saveAndLoad(s).state)).toEqual(coreOf(s.state))
    eachBranchReplays(s)
  })

  it('刪掉、改寫過的事實：照樣是玩家改的；AI 又記一模一樣的也拿掉', async () => {
    const { s, play, again } = stage()
    await play({ facts: ['林小滿有個妹妹', '欠林小滿五百元'] })
    const items = () => any(s.state.modules['core.facts']).items as { id: string; text: string }[]
    runInstant(s, { type: 'delete_fact', params: { factId: items().find((f) => f.text === '林小滿有個妹妹')!.id } })
    runInstant(s, { type: 'edit_fact', params: { factId: items().find((f) => f.text === '欠林小滿五百元')!.id, text: '欠林小滿三百元' } })
    const r = await again({ facts: ['林小滿有個妹妹', '店裡在徵人'] })
    expect(new Set(s.state.facts)).toEqual(new Set(['欠林小滿三百元', '店裡在徵人']))
    expect(r.warnings).toEqual(['你改過的照你改的留著：刪掉已知事實：林小滿有個妹妹'])
    eachBranchReplays(s)
  })

  it('改過那一輪才登場的人：人還在，而且只有一個', async () => {
    const { s, play, again } = stage()
    await play({ characters: [NPC] })
    const id = Object.values(s.state.npcs).find((n) => n.name === '林小滿')!.id
    runInstant(s, { type: 'edit_person', params: { npcId: id, npc: id, name: '林曉滿' } })
    const renamed = s.state.npcs[id]!.name
    await again({ characters: [{ id, role: 'present' }] })
    expect(s.state.npcs[id]!.name).toBe(renamed)
    expect(Object.values(s.state.npcs).filter((n) => /林.滿/.test(n.name))).toHaveLength(1)
    eachBranchReplays(s)
  })

  it('撤銷過的又記了一次：告訴玩家，可以再撤銷；沒有再記到的不提', async () => {
    const { s, play, again } = stage()
    const r1 = await play({ commands: [drain(-10)], facts: ['甲'] })
    for (const c of r1.changes.filter((x) => x.undoable)) expect(undoChange(s, c.eventId).ok).toBe(true)
    const r2 = await again({ commands: [drain(-10)] })
    expect(r2.warnings).toEqual(['你撤銷過的又記了一次，不要的話可以再撤銷：精力 -10'])
    expect(energy(s)).toBe(70)
    const line = r2.changes.find((c) => c.undoable)!
    expect(undoChange(s, line.eventId).ok).toBe(true)
    expect(energy(s)).toBe(80)
    expect((await again({ commands: [drain(-3)] })).warnings).toEqual([])
  })

  it('App 裡的小動作（ADR 0052）照樣在；花掉的錢不會多扣一次，也不會再寫一次', async () => {
    const poster: GameModule = {
      id: 'test.poster',
      name: '字條（測試）',
      tier: 'common',
      dependencies: [BOARD_FIXTURE_ID],
      commands: [
        {
          type: 'test_note_seen',
          tier: 2,
          label: '看到字條',
          description: '正文寫到布告欄上的一張字條',
          params: { text: '內容' },
          sources: ['extraction'],
          resolve: (ctx, cmd) => void ctx.emit('board_page_kept', { page: `s${ctx.state.nextSeq}`, notes: [{ id: `n${ctx.state.nextSeq}`, who: '乙', text: String(cmd.params.text) }] }),
        },
      ],
    }
    const { s, play, again } = stage([panelFixture, mailboxFixture, boardFixture, poster])
    const board = () => s.state.modules[BOARD_FIXTURE_ID] as BoardFixtureState
    const seen = { commands: [{ type: 'test_note_seen', params: { text: '徵室友' } }] }
    await play(seen)
    const note = Object.values(board().pages).flat()[0]!
    expect(runInstant(s, { type: 'test_board_tip', params: { id: note.id, amount: 2 } }).ok).toBe(true)
    const coins = JSON.stringify(s.state.modules['test.panel'])
    const r = await again(seen)
    expect(Object.values(board().pages).flat()).toHaveLength(1)
    expect(JSON.stringify(s.state.modules['test.panel'])).toBe(coins)
    expect(board().tipped).toEqual([note.id])
    expect(r.warnings).toEqual([])
    expect(s.state.events.some((e) => e.restates)).toBe(false)
    eachBranchReplays(s)
  })
})

describe('再記一次與其他機制', () => {
  it('玩家改在原本那份記錄新增的東西上、模組又沒有把它補回來：告訴玩家要再改一次，不默默不見', async () => {
    type Card = { id: string; n: number; from?: string }
    const cards = (state: any) => state.modules['test.cards'].items as Card[]
    const mod: GameModule<{ items: Card[] }> = {
      id: 'test.cards',
      name: '卡片（測試）',
      tier: 'common',
      initState: () => ({ items: [] }),
      events: {
        test_card_added: { reduce: (state, e) => void cards(state).push({ ...(e.payload.card as Card) }), summary: (e) => `一張卡：${any(e.payload.card).n}` },
        // 沒照 instant 的規則寫：找不到就不管
        test_card_edited: {
          reduce(state, e) {
            const c = cards(state).find((x) => x.id === e.payload.id)
            if (c) c.n = Number(e.payload.n)
          },
          summary: (e) => `卡改成 ${Number(e.payload.n)}`,
        },
        // 照規則寫的：找不到就補一張（少帶一個只屬於原本那一版的編號）
        test_card_fixed: { reduce: (state, e) => void (cards(state).some((x) => x.id === e.payload.id) || cards(state).push({ id: String(e.payload.id), n: Number(e.payload.n) })), summary: (e) => `卡補成 ${Number(e.payload.n)}` },
        test_card_dropped: { reduce: (state, e) => void (any(state.modules['test.cards']).items = cards(state).filter((x) => x.id !== e.payload.id)), summary: () => '刪掉一張卡' },
      },
      commands: [
        { type: 'test_card', tier: 2, label: '卡', description: '記一張卡', params: { n: '數字' }, sources: ['extraction'], resolve: (ctx, cmd) => void ctx.emit('test_card_added', { card: { id: `card${ctx.state.nextSeq}`, n: Number(cmd.params.n), from: `from${ctx.state.nextSeq}` } }) },
        { type: 'test_card_edit', tier: 1, label: '改卡', description: '改', params: { id: '', n: '' }, sources: ['ui'], instant: true, resolve: (ctx, cmd) => void ctx.emit('test_card_edited', { id: cmd.params.id, n: cmd.params.n }) },
        { type: 'test_card_fix', tier: 1, label: '補卡', description: '改', params: { id: '', n: '' }, sources: ['ui'], instant: true, resolve: (ctx, cmd) => void ctx.emit('test_card_fixed', { id: cmd.params.id, n: cmd.params.n, was: cards(ctx.state)[0] }) },
        { type: 'test_card_drop', tier: 1, label: '刪卡', description: '刪', params: { id: '' }, sources: ['ui'], instant: true, resolve: (ctx, cmd) => void ctx.emit('test_card_dropped', { id: cmd.params.id }) },
      ],
    }
    const { s, play, again } = stage([mod as GameModule])
    const x = { commands: [{ type: 'test_card', params: { n: 40 } }] }
    await play(x)
    runInstant(s, { type: 'test_card_edit', params: { id: cards(s.state)[0]!.id, n: 55 } })
    expect((await again(x)).warnings).toEqual(['你改在原本那份記錄上的，重新記之後對不上，要的話再改一次：卡改成 55'])
    // 刪掉的本來就不在新的分支上：不用說
    runInstant(s, { type: 'test_card_drop', params: { id: cards(s.state)[0]!.id } })
    expect((await again({})).warnings).toEqual([])
    expect(cards(s.state)).toEqual([])
    // 補得回來的也不用說
    await play(x)
    runInstant(s, { type: 'test_card_fix', params: { id: cards(s.state)[0]!.id, n: 60 } })
    expect((await again({})).warnings).toEqual([])
    expect(cards(s.state).map((c) => c.n)).toEqual([60])
  })

  it('錢只記一次：療程當場付的、那張卡之後又被玩家改過，再記一次還是扣一次', async () => {
    const world = (w: World): World => {
      const x = structuredClone(any(w))
      x.modules = {
        ...x.modules,
        economy: { currency: { prefix: '¥', suffix: '' }, payOrder: ['bank'], lifestyle: { food: [{ id: 'free', name: '不花錢', monthly: 0 }] }, lifestyleNames: { food: '飲食' }, majorAmount: 90000, overdueStress: 10, wealthBands: [{ min: 0, label: '身無分文' }], personalLoan: { minScore: -20, yuanPerPoint: 100 }, billLookaheadDays: 7 },
        treatment: { clinics: { [x.start.locationId]: { prices: [1000, 30000] } } },
        courses: {},
      }
      x.start.modules = { ...x.start.modules, economy: { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 50000 }], expenses: [], lifestyle: { food: 'free' } } }
      return x
    }
    const money = (s: Session) => any(s.state.modules.economy).accounts[0].balance as number
    const said = '好，就做鼻型微調'
    for (const [type, params, edit, key] of [
      ['record_treatment', { name: '鼻型微調', status: 'accepted', said, effect: '鼻樑高一點', price: 9000, paid: 4000 }, { type: 'edit_treatment', set: { effect: '鼻樑細一點' } }, 'treatment'],
      ['record_course', { name: '形體課', status: 'taking', said: '好，就上形體課', paid: 4000 }, { type: 'edit_course', set: { note: '老師很嚴' } }, 'courses'],
    ] as const) {
      const { s, play, again } = stage([economyModule, treatmentModule, coursesModule] as GameModule[], { world })
      const x = { commands: [{ type, params }] }
      await play(x, String(params.said))
      expect(money(s), type).toBe(46000)
      await again(x)
      expect(money(s), type).toBe(46000)
      const card = any(s.state.modules[key]).items[0]
      expect(runInstant(s, { type: edit.type, params: { id: card.id, ...edit.set } }).ok, type).toBe(true)
      // 改過的卡會補回新的分支，付過的記號不能跟著回去：不然那筆錢就沒有扣（重生成也一樣）。補得回來的不說「對不上」
      expect((await again(x)).warnings.filter((w) => w.includes('對不上')), type).toEqual([])
      expect(any(s.state.modules[key]).items[0], type).toMatchObject(edit.set)
      for (const redo of [() => regenerateTurn(s), () => again(x)]) {
        expect(any(s.state.modules[key]).items, type).toHaveLength(1)
        expect(money(s), type).toBe(46000)
        await redo()
      }
      expect(money(s), type).toBe(46000)
      // 改過、最後刪掉了：刪掉的就是要的，不說「對不上」
      expect(runInstant(s, { type: edit.type.replace('edit', 'delete'), params: { id: any(s.state.modules[key]).items[0].id } }).ok, type).toBe(true)
      expect((await again({})).warnings, type).toEqual([])
      expect(any(s.state.modules[key]).items, type).toEqual([])
      expect(money(s), type).toBe(50000)
      eachBranchReplays(s)
    }
  })

  it('這一輪判定時算好、萃取說寫成了才入帳的（親密場景的一次寫完）：沒記到時沒有入帳，再記一次入帳一次', async () => {
    const deal: GameModule<{ due: { turn: number; amount: number } | null; money: number }> = {
      id: 'test.deal',
      name: '談好的事（測試）',
      tier: 'common',
      initState: () => ({ due: null, money: 0 }),
      events: {
        test_due: (state, e) => void (any(state.modules['test.deal']).due = e.payload.due),
        test_paid: (state, e) => void ((any(state.modules['test.deal']).money += Number(e.payload.amount)), (any(state.modules['test.deal']).due = null)),
      },
      commands: [
        { type: 'test_deal', tier: 1, label: '談好', description: '談好一件事', params: {}, resolve: (ctx) => void ctx.emit('test_due', { due: { turn: ctx.state.turn, amount: ctx.rng.int(100, 900) } }) },
        {
          type: 'test_done',
          tier: 2,
          label: '做完了',
          description: '正文寫完了那件事',
          sources: ['extraction'],
          params: {},
          validate: (ctx) => (any(ctx.slice('test.deal')).due?.turn === ctx.state.turn ? { ok: true } : { ok: false, severity: 'reject', reason: '沒有這件事' }),
          resolve: (ctx) => void ctx.emit('test_paid', { amount: any(ctx.slice('test.deal')).due.amount }),
        },
      ],
    }
    const { s, play, again } = stage([deal as GameModule])
    const st = () => any(s.state.modules['test.deal'])
    const done = { commands: [{ type: 'test_done' }] }
    await play(new Error('fetch failed'), '好啊', [{ type: 'test_deal' }])
    const { amount } = st().due
    expect(st().money).toBe(0)
    await again(done)
    expect(st()).toEqual({ due: null, money: amount })
    await again(done)
    expect(st()).toEqual({ due: null, money: amount })
    // 改記成沒有做完：錢跟著退回
    await again({})
    expect(st().money).toBe(0)
  })

  it('整理記憶：章節跟著重新壓縮，不會有兩章', async () => {
    const { s, play, again, calls } = stage()
    for (let i = 0; i < 15; i++) await play({ line: `第 ${i + 1} 天` })
    expect(any(s.state.modules['core.memory']).chapters).toHaveLength(0)
    await play({ line: '第 16 天' })
    expect(any(s.state.modules['core.memory']).chapters).toHaveLength(1)
    const n = calls('summarization')
    const r = await again({ line: '第 16 天，重新記' })
    expect(any(s.state.modules['core.memory']).chapters).toHaveLength(1)
    expect(calls('summarization')).toBe(n + 1)
    expect(r.memoryPrompts).toHaveLength(1)
    expect(s.state.records.at(-1)!.narrativeLine).toBe('第 16 天，重新記')
    eachBranchReplays(s)
  })

  it('等玩家確認的事：判定時問的還在、還是同一張；正文替主角決定的照新的記', async () => {
    const { s, play, again } = stage([energyFixture])
    const r1 = await play({ commands: [{ type: 'test_sign_contract', params: {} }] }, '好吧……', [{ type: 'test_sign_contract', params: {}, ask: true } as Cmd])
    const asked = s.state.pending.map((p) => p.id)
    expect(asked).toHaveLength(1)
    expect(r1.changes.map((c) => c.text)).toContain('沒有記錄：簽署：測試合約：還在等你回答')
    const r2 = await again({})
    expect(s.state.pending.map((p) => p.id)).toEqual(asked)
    expect(r2.pending.map((p) => p.id)).toEqual(asked)
    expect(r2.changes.some((c) => c.kind === 'rejected')).toBe(false)
  })

  it('場景模式與隔空往來的人：紀要的標籤和第一次一樣，還在那個場景裡', async () => {
    const remote: GameModule = {
      id: 'test.call',
      name: '通話（測試）',
      tier: 'common',
      scenes: [{ id: 'test_call', label: '通話', enter: 'player', length: { min: 100, max: 300 } }],
      contributes: { remotePeople: (ctx) => ctx.state.events.filter((e) => e.type === 'test_called' && e.turn === ctx.state.turn).map((e) => e.payload.to) },
      events: { test_called: () => {} },
      commands: [
        {
          type: 'test_call',
          tier: 1,
          label: '打電話',
          description: '打電話給某人',
          params: { to: '誰' },
          resolve(ctx, cmd, out) {
            ctx.scene.enter('test_call')
            ctx.emit('test_called', { to: String(cmd.params.to) })
            out.facts.push('撥出電話')
          },
        },
      ],
    }
    const { s, play, again } = stage([energyFixture, sceneFixture, remote])
    await play({ characters: [NPC] })
    const id = Object.values(s.state.npcs).find((n) => n.name === '林小滿')!.id
    // 她沒有在身邊了（在身邊的不算隔空）
    await play()
    await play(new Error('fetch failed'), '打給她', [{ type: 'test_call', params: { to: id } }])
    const tags = s.state.records.at(-1)!.characters
    expect(tags).toContainEqual(expect.objectContaining({ id, role: 'remote' }))
    await again({ characters: [{ id, role: 'remote' }] })
    expect(s.state.records.at(-1)!.characters).toEqual(tags)
    expect(s.state.scene?.mode).toBe('test_call')
    eachBranchReplays(s)
  })

  it('萃取推進了時間：引擎在那之後判定的事跟著重來，留給下一輪的只有一次', async () => {
    const dawn: GameModule = {
      id: 'test.dawn',
      name: '天亮（測試）',
      tier: 'common',
      ticks: [{ id: 'test.dawn', interval: 'day', run: (_ctx, _span, out) => void out.facts.push('天亮了') }],
    }
    const { s, play, again } = stage([dawn])
    await play({ scene: { minutes: 24 * 60 } })
    const { time } = s.state
    const r = await again({ scene: { minutes: 24 * 60 } })
    expect(s.state.time).toBe(time)
    expect(r.record.facts).toEqual(['天亮了'])
    expect((await play()).brief.carried).toEqual(['天亮了'])
  })

  it('旁人的聲音還在寫：先停下存好，再記一次照常；寫好的那一頁還在', async () => {
    const { s, play, again } = stage([panelFixture, mailboxFixture, boardFixture])
    await play()
    await runCrowd(s, `${BOARD_FIXTURE_ID}.page`, { page: 1 })
    const writing = runCrowd(s, `${BOARD_FIXTURE_ID}.page`, { page: 2 })
    const r: TurnResult = await again({ facts: ['重新記'] })
    await writing
    expect(r.record.facts).toContain('重新記')
    expect(Object.keys((s.state.modules[BOARD_FIXTURE_ID] as BoardFixtureState).pages)).toEqual(['1'])
    expect(s.kernel.preview(moduleCtx(s), { type: 'test_board_like', params: { id: '1-office' } }, 'ui')).toBeNull()
    expect(allEvents(s).filter((e) => e.type === 'board_page_kept')).toHaveLength(1)
    expect(turnChanges(s)).toEqual(r.changes)
    eachBranchReplays(s)
  })
})
