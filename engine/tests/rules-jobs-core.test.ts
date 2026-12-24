// dev/work/rules-jobs.md A 段（ADR 0063）的驗收測試：核心的兩個小掛點。
// A1 確認卡可以由萃取的記錄引起的後續指令提出（ConfirmationDraft.card）；A2 出了卡就不再標「未記錄」；
// A3 照常過幾天時，有些事可以在就寢之後才開始（RoutineStep.late）。模組是這裡自己寫的小模組，核心不認得它們是什麼。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import type { Command } from '../src/core/types'
import { MINUTES_PER_DAY } from '../src/kernel'
import type { ConfirmationDraft, GameModule } from '../src/kernel/types'
import { answerCommand, undoChange } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { planDay, routineClashes, runRoutine, type RoutineStep } from '../src/pipeline/routine'
import type { Session } from '../src/pipeline/session'
import { reextractTurn, regenerateTurn, rejudgeTurn, runTurn, switchVersion } from '../src/pipeline/turn'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const NAR = '你把那張紙條摺好，收進口袋。'.repeat(3)
const NONE = '{"commands":[]}'

const ID = 'test.offers'
interface Offers {
  /** 談到這裡的（還沒答應） */
  noted: string[]
  taken: string[]
  dropped: string[]
}
const offersOf = (s: Session) => s.state.modules[ID] as Offers

/**
 * 邀請：萃取送 note_offer（記下對方答應了），它接著送 take_offer（主角的重大決定）。
 * card：take_offer 的草稿要不要標 card
 */
const offers = (card: boolean): GameModule => {
  const slice = (st: any) => st.modules[ID] as Offers
  return any({
    id: ID,
    name: '邀請（測試）',
    tier: 'common',
    initState: () => ({ noted: [], taken: [], dropped: [] }),
    events: {
      offer_noted: { reduce: (st: any, e: any) => void slice(st).noted.push(e.payload.name), summary: (e: any) => `談到：${e.payload.name}`, undo: () => {} },
      offer_taken: { reduce: (st: any, e: any) => void slice(st).taken.push(e.payload.name), summary: (e: any) => `答應了${e.payload.name}` },
      offer_dropped: { reduce: (st: any, e: any) => void slice(st).dropped.push(e.payload.name) },
      bell_rang: () => {},
    },
    commands: [
      {
        type: 'note_offer',
        tier: 2,
        label: '記下邀請',
        description: '對方答應了',
        sources: ['ui', 'extraction', 'system', 'director'],
        params: { name: '哪一件' },
        resolve(ctx: any, cmd: any) {
          ctx.emit('offer_noted', { name: cmd.params.name })
          ctx.dispatch('take_offer', { name: cmd.params.name })
        },
      },
      {
        type: 'take_offer',
        tier: 1,
        label: '答應邀請',
        description: '主角答應',
        sources: ['ui', 'intent', 'extraction', 'system', 'director'],
        params: { name: '哪一件' },
        validate: (ctx: any, cmd: any) => (slice(ctx.state).taken.includes(cmd.params.name) ? { ok: false, severity: 'reject', reason: '已經答應過了' } : { ok: true }),
        confirm: (_ctx: any, cmd: any): ConfirmationDraft => ({ title: `答應${cmd.params.name}`, summary: `${cmd.params.name}等你一句話`, consequences: ['下週開始'], ...(card ? { card: true as const } : {}) }),
        declined(ctx: any, cmd: any, out: any) {
          ctx.emit('offer_dropped', { name: cmd.params.name })
          out.facts.push(`主角沒有答應${cmd.params.name}`)
        },
        resolve(ctx: any, cmd: any, out: any) {
          ctx.emit('offer_taken', { name: cmd.params.name })
          out.facts.push(`主角答應了${cmd.params.name}`)
        },
      },
    ],
    // 鬧鐘：開著時每過一小時響一次，響了就有人提那件事（tick 引起的後續）
    ticks: [{ id: 'bell', interval: 'hour', run: (ctx: any) => void ctx.emit('bell_rang') }],
    subscribe: [{ id: 'bell.note', events: ['bell_rang'], run: (ctx: any) => slice(ctx.state).noted.length === 0 && ctx.dispatch('take_offer', { name: '代班' }) }],
  })
}

const REPAIR = '修屋頂'
const note = (name = REPAIR) => ({ type: 'note_offer', params: { name } })
const take = (name = REPAIR) => ({ type: 'take_offer', params: { name } })
const ex = (commands: unknown[], more: Record<string, unknown> = {}) => JSON.stringify({ narrativeLine: '談到一半', facts: [], commands, ...more })

function stage(extraction: string[], o: { card?: boolean; intent?: string } = {}) {
  return testSession({ intent: o.intent ?? NONE, narration: NAR, extraction: inSequence(...extraction, ex([])) }, [offers(o.card !== false)]).session
}
const pendingLines = (r: { changes: { kind: string; text: string }[] }) => r.changes.filter((c) => c.kind === 'pending').map((c) => c.text)
const decisionLines = (r: { changes: { kind: string; text: string }[] }) => r.changes.filter((c) => c.kind === 'decision').map((c) => c.text)
const texts = (r: { changes: { text: string }[] }) => r.changes.map((c) => c.text)
const answer = (s: Session, a: 'confirm' | 'decline') => runTurn(s, '', { commands: [answerCommand(s.state.pending[0]!.id, a)] })
const count = (s: Session, type: string) => s.state.events.filter((e) => e.type === type).length

describe('A1：萃取的記錄引起的後續，標了 card 就出確認卡', () => {
  it('出一張卡、還沒生效；卡上的字照草稿；記下的那一件照記', async () => {
    const s = stage([ex([note()])])
    const r = await runTurn(s, '聊天')
    expect(offersOf(s)).toEqual({ noted: [REPAIR], taken: [], dropped: [] })
    expect(r.pending).toHaveLength(1)
    expect(s.state.pending).toHaveLength(1)
    expect(s.state.pending[0]).toMatchObject({ title: `答應${REPAIR}`, summary: `${REPAIR}等你一句話`, consequences: ['下週開始'], turn: 1, command: { type: 'take_offer', source: 'system', by: ID } })
    expect(texts(r)).toEqual([`談到：${REPAIR}`, `需要確認：答應${REPAIR}`])
    expect(pendingLines(r)).toHaveLength(1)
    expect(r.rejected).toEqual([])
    eachBranchReplays(s)
  })

  it('確認才執行一次，記在玩家帳上；拒絕呼叫 declined；下一輪沒回答就作廢、沒有後果', async () => {
    const yes = stage([ex([note()])])
    await runTurn(yes, '聊天')
    const r = await answer(yes, 'confirm')
    expect(offersOf(yes)).toMatchObject({ taken: [REPAIR], dropped: [] })
    expect(yes.state.pending).toEqual([])
    expect(r.brief.facts).toContain(`主角答應了${REPAIR}`)
    expect(yes.state.events.find((e) => e.type === 'offer_taken')!.source).toBe('ui')
    eachBranchReplays(yes)

    const no = stage([ex([note()])])
    await runTurn(no, '聊天')
    const d = await answer(no, 'decline')
    expect(offersOf(no)).toMatchObject({ taken: [], dropped: [REPAIR] })
    expect(d.brief.facts).toContain(`主角沒有答應${REPAIR}`)

    const quiet = stage([ex([note()])])
    await runTurn(quiet, '聊天')
    await runTurn(quiet, '先去吃飯')
    expect(quiet.state.pending).toEqual([])
    expect(offersOf(quiet)).toMatchObject({ noted: [REPAIR], taken: [], dropped: [] })
    expect(count(quiet, 'confirmation_expired')).toBe(1)
    eachBranchReplays(quiet)
  })

  it('打字也能回答：意圖解析看得到那張卡；自己再說一次要做的，直接做、卡不留著', async () => {
    const { session: s } = testSession({ intent: inSequence(NONE, JSON.stringify({ commands: [take()] })), narration: NAR, extraction: inSequence(ex([note()]), ex([])) }, [offers(true)])
    await runTurn(s, '聊天')
    await runTurn(s, '好，我去')
    expect(offersOf(s).taken).toEqual([REPAIR])
    expect(s.state.pending).toEqual([])
    expect(count(s, 'confirmed')).toBe(1)
  })

  it('沒有標 card：照舊拒絕，理由不變', async () => {
    const s = stage([ex([note()])], { card: false })
    const r = await runTurn(s, '聊天')
    expect(s.state.pending).toEqual([])
    expect(offersOf(s)).toEqual({ noted: [REPAIR], taken: [], dropped: [] })
    expect(r.changes.filter((c) => c.kind === 'rejected').map((c) => c.text)).toEqual([`沒有記錄：答應${REPAIR}：主角的重大決定要等玩家開口`])
  })

  it('萃取直接送的：標了 card 也只有一行「未記錄」，沒有卡', async () => {
    const s = stage([ex([take()])])
    const r = await runTurn(s, '聊天')
    expect(s.state.pending).toEqual([])
    expect(offersOf(s).taken).toEqual([])
    expect(texts(r)).toEqual([`正文寫了主角的重大決定，未記錄：答應${REPAIR}`])
    expect(count(s, 'confirmation_requested')).toBe(0)
  })

  it('tick、導演、系統引起的：標了 card 也拒絕；玩家自己的操作引起的照舊先問', () => {
    const run = (cmd: Partial<Command>) => {
      const s = stage([])
      resolveCommands(s, [any({ id: 'x', params: { name: REPAIR }, tier: 1, ...cmd })], { ambient: false })
      return s
    }
    const why = (s: Session) => s.state.events.filter((e) => e.type === 'command_rejected').map((e) => e.summary)
    for (const source of ['director', 'system'] as const) {
      const s = run({ type: 'note_offer', source })
      expect(s.state.pending, source).toEqual([])
      expect(why(s), source).toEqual([`答應${REPAIR}：主角的重大決定要等玩家開口`])
    }
    const bell = run({ type: 'wait', params: { minutes: 60 }, source: 'ui' })
    expect(bell.state.pending).toEqual([])
    expect(why(bell)).toEqual(['答應代班：主角的重大決定要等玩家開口'])
    expect(run({ type: 'note_offer', source: 'ui' }).state.pending).toHaveLength(1)
  })

  it('萃取照正文推進時間、時間到了才發生的（tick）：也不出卡', async () => {
    const s = stage([JSON.stringify({ narrativeLine: '過了一陣子', facts: [], commands: [], scene: { minutes: 90 } })])
    await runTurn(s, '聊天')
    expect(count(s, 'bell_rang')).toBeGreaterThan(0)
    expect(s.state.pending).toEqual([])
  })

  it('同一輪不重複問：同一件寫兩次只有一張卡；玩家這一輪自己答應過的不再問，寫「沒有記錄」', async () => {
    const twice = stage([ex([note(), note()])])
    await runTurn(twice, '聊天')
    expect(twice.state.pending).toHaveLength(1)
    expect(count(twice, 'confirmation_requested')).toBe(1)

    // 結構檢查先擋的（已經答應過了）和決定過的都不出卡；換一件照問
    const done = testSession({ intent: JSON.stringify({ commands: [take()] }), narration: NAR, extraction: inSequence(ex([note(), note('顧店')])) }, [loose(offers(true))]).session
    const r = await runTurn(done, '好，我去')
    expect(offersOf(done).taken).toEqual([REPAIR])
    expect(done.state.pending.map((p) => p.title)).toEqual(['答應顧店'])
    expect(r.changes.filter((c) => c.kind === 'rejected').map((c) => c.text)).toEqual(['沒有記錄：答應邀請：這一輪已經決定過了'])
  })

  it('存讀檔後卡還在、答得了；重生成、再記一次、重新判定：卡跟著那一版走', async () => {
    // 依序：第一輪、讀檔後回答的那一輪、重生成、再記一次、重新判定
    const s = stage([ex([note()]), ex([]), ex([]), ex([note('顧店')]), ex([])])
    await runTurn(s, '聊天')
    const v1 = s.state.narrative.at(-1)!.versionId
    const back = saveAndLoad(s)
    expect(back.state.pending).toEqual(s.state.pending)
    await answer(back, 'confirm')
    expect(offersOf(back).taken).toEqual([REPAIR])

    await regenerateTurn(s)
    expect(s.state.pending).toEqual([])
    expect(offersOf(s).noted).toEqual([])
    switchVersion(s, v1)
    expect(s.state.pending.map((p) => p.title)).toEqual([`答應${REPAIR}`])
    await reextractTurn(s)
    expect(s.state.pending.map((p) => p.title)).toEqual(['答應顧店'])
    expect(offersOf(s).noted).toEqual(['顧店'])
    await rejudgeTurn(s)
    expect(s.state.pending).toEqual([])
    eachBranchReplays(s)
  })

  it('卡上的字可以換：草稿寫了就跟著請求走、存讀檔後還在；沒寫的不多出欄位；不影響回答', async () => {
    const words = { confirmLabel: '去', declineLabel: '不去', unanswered: '不回答也可以，下週前都能答應' }
    const m = offers(true)
    const worded: GameModule = { ...m, commands: m.commands!.map((c) => (c.confirm ? { ...c, confirm: (ctx, cmd) => ({ ...c.confirm!(ctx, cmd)!, ...words }) } : c)) }
    const s = testSession({ intent: NONE, narration: NAR, extraction: inSequence(ex([note()]), ex([])) }, [worded]).session
    const r = await runTurn(s, '聊天')
    expect(s.state.pending[0]).toMatchObject(words)
    expect(texts(r)).toContain(`需要確認：答應${REPAIR}`)
    expect(saveAndLoad(s).state.pending[0]).toMatchObject(words)
    await answer(s, 'decline')
    expect(offersOf(s).dropped).toEqual([REPAIR])
    eachBranchReplays(s)

    const plain = stage([ex([note()])])
    await runTurn(plain, '聊天')
    expect(Object.keys(plain.state.pending[0]!).sort()).toEqual(['command', 'consequences', 'id', 'summary', 'title', 'turn'])
  })

  it('撤銷記下的那一行：不丟錯；卡留著，照樣可以回答', async () => {
    const s = stage([ex([note()])])
    const r = await runTurn(s, '聊天')
    expect(undoChange(s, r.changes[0]!.eventId).ok).toBe(true)
    expect(s.state.pending).toHaveLength(1)
    await answer(s, 'decline')
    expect(offersOf(s).dropped).toEqual([REPAIR])
  })
})

/** 拿掉「已經答應過了」的結構檢查：看核心自己擋不擋得住同一輪再問一次 */
const loose = (m: GameModule): GameModule => ({ ...m, commands: m.commands!.map(({ validate: _v, ...c }) => c) })

describe('A2：出了卡，就不再標「未記錄」', () => {
  const told = async (majorDecisions: string[], commands: unknown[] = [note()]) => {
    const s = stage([ex(commands, { majorDecisions })])
    return { s, r: await runTurn(s, '聊天') }
  }

  it('萃取又把同一件事寫進 majorDecisions：變化面板只有卡；卡的標題或說明對得上都算', async () => {
    for (const text of ['主角答應了修屋頂', '主角說好下週去修屋頂', '他等你一句話']) {
      const { s, r } = await told([text])
      expect(s.state.pending, text).toHaveLength(1)
      expect(pendingLines(r), text).toHaveLength(1)
      expect(decisionLines(r), text).toEqual([])
    }
  })

  it('寫的是另一件事：照標，卡也在；只有「主角」「答應」這種每一句都有的字一樣不算同一件', async () => {
    const { s, r } = await told(['主角答應搬去河邊', '主角答應借三百元給阿弟'])
    expect(s.state.pending).toHaveLength(1)
    expect(decisionLines(r)).toEqual(['正文寫了主角的重大決定，未記錄：主角答應搬去河邊', '正文寫了主角的重大決定，未記錄：主角答應借三百元給阿弟'])
  })

  it('金額要整個一樣才算同一個數字', async () => {
    const note8 = note('付 ¥8,000')
    expect(decisionLines((await told(['每月拿 3000 元'], [note8])).r)).toHaveLength(1)
    expect(decisionLines((await told(['刷掉 8000 元'], [note8])).r)).toEqual([])
  })

  it('寫正文之前就問了玩家、正文卻替主角答應了：照標（玩家可以重生成）', async () => {
    const intent = JSON.stringify({ commands: [{ ...take(), ask: true }] })
    const s = testSession({ intent, narration: NAR, extraction: ex([], { majorDecisions: ['主角答應了修屋頂'] }) }, [offers(true)]).session
    const r = await runTurn(s, '好吧……')
    expect(s.state.pending).toHaveLength(1)
    expect(decisionLines(r)).toEqual(['正文寫了主角的重大決定，未記錄：主角答應了修屋頂'])
  })

  it('上一輪的卡不算：這一輪又寫了才標', async () => {
    const s = stage([ex([note()]), ex([], { majorDecisions: ['主角答應了修屋頂'] })])
    await runTurn(s, '聊天')
    expect(decisionLines(await runTurn(s, '走走'))).toEqual(['正文寫了主角的重大決定，未記錄：主角答應了修屋頂'])
  })
})

describe('A3：照常過幾天，可以在就寢之後才開始的事', () => {
  const DAY = MINUTES_PER_DAY
  const at = (day: number, h: number, m = 0) => (day - 1) * DAY + h * 60 + m
  const BED = 22 * 60
  const SLEEP = 8 * 60

  /**
   * 一種作息：晚上十點到早上六點在家（省略的地點＝在原地）；每天 start 分（從那天零點算，可以超過一天）開始做 minutes 分鐘的事。
   * 睡覺的寫法照現成的模組：往後找下一個早上六點，已經過了十點就從現在睡
   */
  const routineOf = (o: { start: number; minutes: number; late?: boolean; place?: string; home?: string; more?: RoutineStep[] }): GameModule =>
    any({
      id: 'test.nights',
      name: '作息（測試）',
      tier: 'common',
      contributes: {
        routine(_ctx: any, { time: now }: { time: number }): RoutineStep[] {
          const wake = (Math.floor((now - 6 * 60) / DAY) + 1) * DAY + 6 * 60
          const bed = Math.max(now, wake - SLEEP)
          const day = Math.floor(now / DAY)
          const start = [day * DAY + o.start, (day + 1) * DAY + o.start].find((t) => t >= now)!
          const work: RoutineStep = { start, end: start + o.minutes, label: '夜裡的事', commands: [{ type: 'wait', params: { minutes: o.minutes } }], ...(o.place ? { place: o.place } : {}), ...(o.late ? { late: true } : {}) }
          return [work, ...(o.more ?? []), { start: bed, end: Math.max(bed + 1, wake), label: '睡覺', last: true, ...(o.home ? { place: o.home } : {}), commands: [{ type: 'wait', params: { minutes: wake - bed } }] }]
        },
      },
    })
  const night = (o: Parameters<typeof routineOf>[0], time = at(1, 9)) => testSession({ intent: NONE, narration: NAR, extraction: '{}' }, [routineOf(o)], { world: (w) => ({ ...w, start: { ...w.start!, time } }) }).session
  const waits = (cmds: { type: string; params?: Record<string, unknown> }[]) => cmds.map((c) => (c.type === 'wait' ? Number(c.params!.minutes) : c.type))

  it('排在就寢之後：做完才睡，睡滿同樣的時數', () => {
    const s = night({ start: 23 * 60, minutes: 6 * 60, late: true })
    const plan = planDay(s)
    // 等到 23:00 → 做六小時 → 睡八小時（不是只睡到六點）
    expect(waits(plan.commands)).toEqual([14 * 60, 6 * 60, SLEEP])
    expect(plan.missed).toEqual([])
    expect(plan.next.time).toBe(at(2, 13))
  })

  it('過了午夜才開始的也一樣；開始之前的空檔醒著等', () => {
    const plan = planDay(night({ start: DAY + 30, minutes: 5 * 60, late: true }))
    expect(waits(plan.commands)).toEqual([15 * 60 + 30, 5 * 60, SLEEP])
    expect(plan.next.time).toBe(at(2, 13, 30))
  })

  it('隔天從醒來的時間接著排：三天做三次，每次都是整段；真的過一遍時間相同', async () => {
    const s = night({ start: 23 * 60, minutes: 6 * 60, late: true })
    const r = await runRoutine(s, { days: 3 })
    expect(r).toMatchObject({ days: 3, missed: [] })
    expect(s.state.time).toBe(at(4, 13))
    expect(s.state.events.filter((e) => e.type === 'turn_started').map((e) => waits(any(e.payload.commands)))).toEqual([
      [14 * 60, 6 * 60, SLEEP],
      [10 * 60, 6 * 60, SLEEP],
      [10 * 60, 6 * 60, SLEEP],
    ])
    eachBranchReplays(s)
  })

  it('沒有標 late：照舊不算這一天的，也不列在沒去成的', () => {
    const plan = planDay(night({ start: 23 * 60, minutes: 6 * 60 }))
    expect(waits(plan.commands)).toEqual([13 * 60, SLEEP])
    expect(plan.missed).toEqual([])
    expect(plan.next.time).toBe(at(2, 6))
  })

  it('在別的地方做：準時到，做完走回去才睡，睡滿', () => {
    const [home, there] = ['old_compound', 'fsic_15f_studio']
    const s = night({ start: 23 * 60, minutes: 6 * 60, late: true, place: there, home })
    expect(s.state.locationId).toBe(home)
    const plan = planDay(s)
    const way = 50
    expect(waits(plan.commands)).toEqual([14 * 60 - way, 'move', 6 * 60, 'move', SLEEP])
    expect(plan.next).toEqual({ time: at(2, 13) + way, place: home })
  })

  it('和別的事撞在一起照一般的規則', () => {
    const before: RoutineStep = { start: at(1, 20), end: at(1, 23, 30), label: '聚會', commands: [{ type: 'wait', params: { minutes: 210 } }], kind: { id: 'party', name: '聚會' } }
    const s = night({ start: 23 * 60, minutes: 60, late: true, more: [before] })
    const plan = planDay(s)
    // 聚會先開始：夜裡的事沒去成
    expect(plan.missed).toEqual(['夜裡的事'])
    expect(waits(plan.commands)).toEqual([11 * 60, 210, SLEEP])
    expect(routineClashes(s, 1).kinds).toEqual([])
  })
})
