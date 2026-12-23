// M9-phone-chat A 段的測試（dev/work/M9-phone-chat.md；ADR 0062；INV-74、125）：一輪開始前先做的事（貢獻點 turnFirst）、
// 隔空往來的人（貢獻點 remotePeople）、旁人的聲音裡「一個人的話」（CrowdDef.kind: 'person'、by）。
// 用一個和手機無關的測試模組 x.owl（貓頭鷹送信：在一輪之外寫信，下一輪寄出）；主角在大學（那裡沒有世界包的人物），周以寧在老小區。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import type { GameModule } from '../src/kernel/types'
import { runInstant } from '../src/pipeline/changes'
import { presentNpcIds, recentUnits, remoteNpcIds } from '../src/pipeline/context'
import { crowdPrompt, runCrowd } from '../src/pipeline/crowd'
import { mapView, runTravel } from '../src/pipeline/map'
import { memoryQuery } from '../src/pipeline/memory'
import { runQuiet, runStaged } from '../src/pipeline/panels'
import { ROUTINE_STOPPED, runRoutine } from '../src/pipeline/routine'
import { moduleCtx, sceneOf, type Session } from '../src/pipeline/session'
import { firstCommands, rejudgeTurn, rewindTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const X = 'x.owl'
const ZHOU = 'roommate_zhou'
const ZHOU_NAME = '周以寧'
const NONE = '{"commands":[]}'
const BODY = '窗外的羽毛聲遠了。'.repeat(4)
const KEN_NAME = '阿Ken'
const KEN_PRESENT = JSON.stringify({ characters: [{ new: true, name: KEN_NAME, age: 22, description: '同系的同學', role: 'present' }] })

interface Letter {
  id: string
  to: string
  text: string
  sent?: number
}
const lettersOf = (s: { state: any }) => s.state.modules[X].letters as Letter[]

const owl: GameModule = any({
  id: X,
  name: '送信（測試）',
  tier: 'common',
  initState: () => ({ letters: [], off: false }),
  events: {
    x_written: (st: any, e: any) => void st.modules[X].letters.push(structuredClone(e.payload.letter)),
    x_sent: (st: any, e: any) => st.modules[X].letters.forEach((l: Letter) => void (e.payload.ids.includes(l.id) && (l.sent = e.turn))),
    x_heard: () => {},
  },
  scenes: [{ id: 'x_visit', label: '拜訪' }],
  commands: [
    {
      type: 'x_write',
      tier: 1,
      label: '寫信',
      description: '寫一封信',
      sources: ['ui'],
      app: true,
      params: { to: '給誰', text: '內容', name: '新認識的人' },
      resolve(ctx: any, c: any) {
        if (c.params.name) ctx.dispatch('create_npc', { name: c.params.name, age: 30, description: '寄信來的人' })
        ctx.emit('x_written', { letter: { id: `w${ctx.state.nextSeq}`, to: String(c.params.to ?? c.params.name), text: String(c.params.text) } })
      },
    },
    {
      type: 'x_send',
      tier: 1,
      label: '寄信',
      description: '寄出寫好的信',
      sources: ['ui'],
      input: 'text',
      unlisted: true,
      params: { ids: '哪幾封', text: '信的內容' },
      resolve(ctx: any, c: any, out: any) {
        ctx.emit('x_sent', { ids: c.params.ids })
        out.facts.push(`寄出 ${c.params.ids.length} 封信`)
      },
    },
    {
      type: 'x_visit_start',
      tier: 1,
      label: '拜訪',
      description: '去拜訪某人',
      sources: ['ui'],
      params: { with: '對象' },
      resolve: (ctx: any, c: any) => ctx.scene.enter('x_visit', { participants: [String(c.params.with)] }),
    },
  ],
  crowd: [
    {
      id: 'x.answer',
      kind: 'person',
      by: 'narration',
      build: () => ({ max: 2, context: '寫信的人：周以寧', task: '寫她的回信' }),
      parse: (_ctx: any, raw: any) => (typeof raw.text === 'string' ? { text: raw.text } : null),
    },
    { id: 'x.crowd', kind: 'chat', build: () => ({ max: 2, context: '牆上的塗鴉', task: '寫塗鴉' }), parse: (_ctx: any, raw: any) => raw },
  ],
  contributes: {
    turnFirst: (ctx: any) => {
      const list = (ctx.slice(X).letters as Letter[]).filter((l) => l.sent === undefined)
      return list.length ? { type: 'x_send', params: { ids: list.map((l) => l.id), text: list.map((l) => `（寫給${l.to}）${l.text}`).join('\n') }, label: `寄 ${list.length} 封信` } : null
    },
    remotePeople: (ctx: any) => (ctx.slice(X).letters as Letter[]).filter((l) => l.sent === ctx.state.turn).map((l) => l.to),
  },
})

function stage(replies: Record<string, unknown> = {}, modules: GameModule[] = [owl], at = 'university') {
  const t = testSession(any({ intent: NONE, narration: BODY, extraction: '{}', ...replies }), modules)
  t.session.state.locationId = at
  return { s: t.session, fake: t.fake }
}
const write = (s: Session, text: string, to = ZHOU) => expect(runInstant(s, { type: 'x_write', params: { to, text } }).ok).toBe(true)
const started = (s: Session) => s.state.events.filter((e) => e.type === 'turn_started').at(-1)!.payload as any
const calls = (fake: { calls: { task: string }[] }, task: string) => fake.calls.filter((c) => c.task === task).length
const lastUser = (fake: { calls: { task: string; user: string }[] }, task: string) => fake.calls.filter((c) => c.task === task).at(-1)!.user
const kenOf = (s: Session) => Object.values(s.state.npcs).find((x) => x.name === KEN_NAME)!.id
const wait = (minutes: number) => ({ type: 'wait', params: { minutes } })

describe('一輪開始前先做的事（貢獻點 turnFirst，INV-125）', () => {
  it('排在介面指令的最前面；帶的話在前、打的字在後，照常做意圖解析；做過就沒有了', async () => {
    const { s, fake } = stage()
    write(s, '週六見')
    write(s, '記得帶傘')
    expect(s.state.turn).toBe(0)
    const [first] = firstCommands(s)
    expect(first).toMatchObject({ type: 'x_send', label: '寄 2 封信' })
    // 給介面看的是複本
    any(first).params.ids.length = 0
    expect(any(firstCommands(s)[0]).params.ids).toHaveLength(2)
    const r = await runTurn(s, '去散步', { commands: [wait(10)] })
    expect(started(s).commands.map((c: any) => c.type)).toEqual(['x_send', 'wait'])
    expect(started(s).input).toBe(`（寫給${ZHOU}）週六見\n（寫給${ZHOU}）記得帶傘\n去散步`)
    expect(started(s)).not.toHaveProperty('intent')
    expect(lastUser(fake, 'intent')).toContain('- 寄 2 封信')
    expect(r.brief.facts[0]).toBe('寄出 2 封信')
    expect(calls(fake, 'intent')).toBe(1)
    expect(firstCommands(s)).toEqual([])
    await runTurn(s, '發呆')
    expect(started(s).commands).toEqual([])
    expect(started(s).input).toBe('發呆')
    eachBranchReplays(s)
  })

  it('每一種開始一輪的方式都先做：按鈕、安靜的一輪、地圖、什麼都沒送；這一輪會寫正文，花的時間照那個行動', async () => {
    const begin: [string, (s: Session) => Promise<any>][] = [
      ['排好的指令', (s) => runStaged(s, '', [{ label: '等', command: wait(10) }])],
      ['按鈕（不做意圖解析）', (s) => runTurn(s, '等一下', { commands: [wait(10)], intent: false })],
      ['安靜的一輪', (s) => runQuiet(s, { label: '等', command: wait(10) })],
      ['什麼都沒送', (s) => runTurn(s, '')],
    ]
    for (const [name, go] of begin) {
      const { s, fake } = stage()
      const from = s.state.time
      write(s, '週六見')
      const r = await go(s)
      expect(r.rejected, name).toEqual([])
      expect(r.quiet, name).toBeFalsy()
      expect(started(s).commands[0].type, name).toBe('x_send')
      expect(started(s).input, name).toContain('週六見')
      expect([calls(fake, 'intent'), calls(fake, 'narration')], name).toEqual([1, 1])
      expect(s.state.time - from, name).toBe(name === '什麼都沒送' ? 5 : 10)
      expect(lettersOf(s).every((l) => l.sent === 1), name).toBe(true)
    }
    const { s, fake } = stage()
    write(s, '週六見')
    const to = mapView(s).find((x) => x.go && !x.here && !x.disabled)!.id
    expect((await runTravel(s, to)).rejected).toEqual([])
    expect(started(s).commands.map((c: any) => c.type)).toEqual(['x_send', 'move'])
    expect(calls(fake, 'narration')).toBe(1)
    expect(s.state.locationId).toBe(to)
  })

  it('沒有要先做的事：按鈕與安靜的一輪照舊；沒有這個貢獻點時三種提示詞與事件一字不差', async () => {
    const { contributes: _c, ...plain } = any(owl)
    const seen: string[] = []
    for (const m of [owl, plain]) {
      const { s, fake } = stage({}, [m])
      const quiet = await runQuiet(s, { label: '等', command: wait(10) })
      expect(quiet.quiet).toBe(true)
      await runTurn(s, '去散步')
      await runTurn(s, '等一下', { commands: [wait(10)], intent: false })
      seen.push(JSON.stringify([fake.calls.map((c) => [c.task, c.system, c.user]), s.state.events, s.state.records]))
    }
    expect(seen[0]).toBe(seen[1])
  })

  it('玩家按的就是那一個：不重複做；沒有打字也算', async () => {
    const { s } = stage()
    write(s, '週六見')
    const c = firstCommands(s)[0]!
    const r = await runStaged(s, '', [{ label: c.label!, command: { type: c.type, params: c.params! } }])
    expect(started(s).commands.map((x: any) => x.type)).toEqual(['x_send'])
    expect(started(s).input).toBe(`（寫給${ZHOU}）週六見`)
    expect(r.brief.facts.filter((f) => f.includes('寄出'))).toHaveLength(1)
  })

  it('重新判定照當初的指令重跑，不再問一次；倒回之後還沒做', async () => {
    const { s } = stage()
    write(s, '週六見')
    await runTurn(s, '去散步')
    await rejudgeTurn(s)
    expect(started(s).commands.map((c: any) => c.type)).toEqual(['x_send'])
    expect(started(s).input).toBe(`（寫給${ZHOU}）週六見\n去散步`)
    rewindTurn(s)
    expect(firstCommands(s)).toHaveLength(1)
    eachBranchReplays(s)

    // 那一輪開始時沒有要先做的，後來才有：重新判定不會多做
    const { s: t } = stage()
    await runTurn(t, '去散步')
    const v1 = turnVersions(t).find((v) => v.current)!.versionId
    rewindTurn(t)
    write(t, '週六見')
    await runTurn(t, '發呆')
    switchVersion(t, v1)
    await rejudgeTurn(t)
    expect(started(t).commands).toEqual([])
    expect(firstCommands(t)).toHaveLength(1)
    eachBranchReplays(t)
  })

  it('模組寫錯：不是指令的略過；給了 App 動作的丟錯，狀態不變', async () => {
    const odd = (value: unknown): GameModule => any({ id: 'x.odd', name: '怪（測試）', tier: 'common', contributes: { turnFirst: () => value } })
    for (const v of [null, 3, {}, { type: 5 }]) {
      const { s } = stage({}, [odd(v)])
      expect(firstCommands(s)).toEqual([])
      await runTurn(s, '去散步')
      expect(started(s).commands).toEqual([])
    }
    const { s } = stage({}, [owl, odd({ type: 'x_write', params: { to: ZHOU, text: '嗨' } })])
    await expect(runTurn(s, '去散步')).rejects.toThrow('不能排進一輪')
    expect(s.state.turn).toBe(0)
  })
})

describe('照常過幾天：先把要先做的做完，不算天數', () => {
  const DAY = 24 * 60

  it('先跑一輪寫完，之後每一天照舊是安靜的；變化一起列；沒有要先做的事時不多一輪', async () => {
    const { s, fake } = stage()
    const from = s.state.time
    write(s, '週六見')
    const days: number[] = []
    const r = await runRoutine(s, { days: 2, onDay: (n) => void days.push(n) })
    expect(r).toMatchObject({ days: 2, missed: [] })
    expect(r).not.toHaveProperty('stopped')
    expect(days).toEqual([1, 2])
    expect(s.state.turn).toBe(3)
    expect(s.state.time).toBe(from + 5 + 2 * DAY)
    expect([calls(fake, 'intent'), calls(fake, 'narration')]).toEqual([1, 1])
    expect(lettersOf(s)[0]!.sent).toBe(1)
    expect(await runRoutine(s, { days: 1 })).toMatchObject({ days: 1 })
    expect(s.state.turn).toBe(4)
    eachBranchReplays(s)
  })

  it('寫完之後有要玩家回答的事、進了場景：停在那裡，一天都不過', async () => {
    const offer = JSON.stringify({ commands: [{ type: 'x_ask', params: {}, ask: true }] })
    const asks: GameModule = any({
      id: 'x.ask',
      name: '問（測試）',
      tier: 'common',
      commands: [
        { type: 'x_ask', tier: 3, label: '答應', description: '要玩家回答', params: {}, sources: ['intent'], confirm: () => ({ title: '答應他？', summary: '' }), resolve: () => {} },
      ],
    })
    const { s } = stage({ intent: offer }, [owl, asks])
    write(s, '週六見')
    const r = await runRoutine(s, { days: 3 })
    expect(r).toMatchObject({ days: 0, stopped: '答應他？', last: { turn: 1 } })
    expect(s.state.pending).toHaveLength(1)

    const enter: GameModule = any({ id: 'x.enter', name: '進場景（測試）', tier: 'common', scenes: [{ id: 'x_met', label: '偶遇', enter: 'engine' }], subscribe: [{ id: 'x.enter', events: ['x_sent'], run: (ctx: any) => ctx.scene.enter('x_met', { participants: [ZHOU] }) }] })
    const { s: t } = stage({}, [owl, enter])
    write(t, '週六見')
    expect(await runRoutine(t, { days: 3 })).toMatchObject({ days: 0, stopped: '偶遇' })
  })

  it('那一輪寫到一半按停止、AI 失敗：還原，還沒寄出', async () => {
    const stop = new AbortController()
    const { s } = stage({ narration: () => { stop.abort(); throw new Error('aborted') } })
    write(s, '週六見')
    expect(await runRoutine(s, { days: 3, signal: stop.signal })).toMatchObject({ days: 0, stopped: ROUTINE_STOPPED })
    expect([s.state.turn, firstCommands(s).length]).toEqual([0, 1])
    const { s: t } = stage({ narration: () => { throw new Error('連不上') } })
    write(t, '週六見')
    await expect(runRoutine(t, { days: 3 })).rejects.toThrow('連不上')
    expect([t.state.turn, firstCommands(t).length]).toEqual([0, 1])
  })
})

describe('隔空往來的人（貢獻點 remotePeople，INV-74）', () => {
  const post = async (s: Session, typed = '去散步') => {
    write(s, '週六見')
    return runTurn(s, typed)
  }

  it('不在場；狀態區另列「遠端的人物」（含檔案）；判定摘要帶 remote；記憶檢索照在場打分', async () => {
    const { s, fake } = stage()
    const r = await post(s)
    expect(presentNpcIds(s)).not.toContain(ZHOU)
    expect(remoteNpcIds(s)).toEqual([ZHOU])
    expect(r.brief).toMatchObject({ remote: [ZHOU], participants: [] })
    const user = lastUser(fake, 'narration')
    expect(user).toContain('【遠端的人物】\n（不在主角身邊）')
    expect(user.split('【遠端的人物】')[1]).toContain(`${ZHOU_NAME}（`)
    expect(user.split('【遠端的人物】')[0]).not.toContain('【在場人物】')
    expect(memoryQuery(s, 'narration', { text: '' }).present).toContain(ZHOU)
    // 下一輪沒有了
    await runTurn(s, '發呆')
    expect(remoteNpcIds(s)).toEqual([])
    expect(lastUser(fake, 'narration')).not.toContain('遠端的人物')
  })

  it('紀要：萃取沒有標（含萃取失敗）時補上；標成 remote 的都有 apart；標了在場、被提到的照萃取', async () => {
    const tag = { id: ZHOU, name: ZHOU_NAME, role: 'remote', apart: true }
    expect((await post(stage().s)).record.characters).toEqual([tag])
    const broken = await post(stage({ extraction: () => { throw new Error('壞掉了') } }).s)
    expect(broken.warnings.some((w) => w.startsWith('萃取失敗'))).toBe(true)
    expect(broken.record.characters).toEqual([tag])
    const as = async (role: string) => (await post(stage({ extraction: JSON.stringify({ characters: [{ id: ZHOU, role }] }) }).s)).record.characters
    expect(await as('remote')).toEqual([tag])
    expect(await as('present')).toEqual([{ id: ZHOU, name: ZHOU_NAME, role: 'present' }])
    expect(await as('mentioned')).toEqual([{ id: ZHOU, name: ZHOU_NAME, role: 'mentioned' }])
  })

  it('只有隔空往來不說明她在哪裡：同一個時段回到她的常駐地點，她在；一般正文的 remote 照舊算不在（ADR 0020）', async () => {
    const { s } = stage()
    await post(s)
    s.state.locationId = 'old_compound'
    expect(presentNpcIds(s)).toContain(ZHOU)
    const { s: t } = stage({ extraction: JSON.stringify({ characters: [{ id: ZHOU, role: 'remote' }] }) })
    const r = await runTurn(t, '打電話問周以寧在哪')
    expect(r.record.characters).toEqual([{ id: ZHOU, name: ZHOU_NAME, role: 'remote' }])
    t.state.locationId = 'old_compound'
    expect(presentNpcIds(t)).not.toContain(ZHOU)
  })

  it('就在身邊的人、不認得的 id 不算；身邊的人照舊由萃取標', async () => {
    const { s, fake } = stage({}, [owl], 'old_compound')
    write(s, '週六見')
    write(s, '你是誰', 'nobody')
    const r = await runTurn(s, '去散步')
    expect(r.brief.participants).toContain(ZHOU)
    expect(r.brief).not.toHaveProperty('remote')
    expect(lastUser(fake, 'narration')).not.toContain('遠端的人物')

    const { s: t } = stage({ extraction: inSequence(KEN_PRESENT, JSON.stringify({ characters: [{ name: KEN_NAME, role: 'present' }] })) })
    await runTurn(t, '和阿Ken聊天')
    const both = await post(t)
    expect(both.brief).toMatchObject({ participants: [kenOf(t)], remote: [ZHOU] })
    expect(both.record.characters.map((c) => [c.id, c.role])).toEqual([[kenOf(t), 'present'], [ZHOU, 'remote']])
    expect(presentNpcIds(t)).toEqual([kenOf(t)])
  })

  it('這一輪接著進了別的場景：場景的參與者在場，隔空的人不寫進場景的標記', async () => {
    const { s, fake } = stage({ extraction: KEN_PRESENT })
    await runTurn(s, '和阿Ken聊天')
    write(s, '週六見')
    const r = await runTurn(s, '去找他', { commands: [{ type: 'x_visit_start', params: { with: kenOf(s) } }] })
    expect(sceneOf(s)).toMatchObject({ mode: 'x_visit', participants: [{ id: kenOf(s) }] })
    expect(r.brief).toMatchObject({ participants: [kenOf(s)], remote: [ZHOU] })
    expect(lastUser(fake, 'narration')).toContain('場景：拜訪\n')
    expect(recentUnits(s)[0]!.text.startsWith('〔拜訪〕\n')).toBe(true)
    expect(saveAndLoad(s).state).toEqual(s.state)
    eachBranchReplays(s)
  })
})

describe('一個人的話（CrowdDef.kind person、by narration）', () => {
  it('用正文的模型、一律不思考；資料在前、說明在後；角色說明是 person 的；沒寫 by 的照舊用 crowd', async () => {
    const { s, fake } = stage({ narration: '{"text":"好"}', crowd: '{"text":"嗯"}' })
    s.ai.config.routes = { ...s.ai.config.routes, narration: { ...s.ai.config.routes.narration!, model: 'big', effort: 'high' } }
    expect(await runCrowd(s, 'x.answer')).toMatchObject({ source: 'ai', items: [{ text: '好' }] })
    const c = fake.calls.at(-1)!
    expect(c).toMatchObject({ task: 'narration', model: 'big', effort: 'off' })
    expect(c.system).toContain(s.prompts.tasks.crowd.preambles!.person!.split('{{')[0]!)
    expect(c.user.indexOf('寫信的人')).toBeLessThan(c.user.indexOf('寫她的回信'))
    const def = s.kernel.crowdDef('x.answer')!
    expect(crowdPrompt(s, def, def.build(moduleCtx(s), {})!).system).toBe(c.system)
    await runCrowd(s, 'x.crowd')
    expect(fake.calls.at(-1)).toMatchObject({ task: 'crowd' })
    // 正文那一輪還是照設定思考
    await runTurn(s, '去散步')
    expect(fake.calls.filter((x) => x.task === 'narration').at(-1)).toMatchObject({ model: 'big', effort: 'high' })
  })

  it('角色說明是通用的措辭，不替主角說話、只有成年人', () => {
    const text = stage().s.prompts.tasks.crowd.preambles!.person!
    for (const w of ['成年人', '不替主角說話', '主角做什麼由玩家決定']) expect(text).toContain(w)
    expect(text).not.toMatch(/微信|短信/)
  })
})

describe('App 動作可以建立人物', () => {
  it('create_npc 可以當後續指令；規則不變；那個人每個分支都有', async () => {
    const { s } = stage()
    await runTurn(s, '去散步')
    expect(runInstant(s, { type: 'x_write', params: { name: '阿拍', text: '你好' } }).ok).toBe(true)
    expect(Object.values(s.state.npcs).filter((x) => x.name === '阿拍')).toHaveLength(1)
    eachBranchReplays(s)
  })
})
