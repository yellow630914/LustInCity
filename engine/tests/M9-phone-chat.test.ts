// M9-phone-chat 的驗收測試（dev/work/M9-phone-chat.md；ADR 0062；INV-124、125）。用魔都迷途的世界包與全部的題材模組、假的 AI。
// 主角在大學（周以寧是室友，開局時她在家）；電梯偶遇與主動傳訊息的機率改成 0（結果固定）；畫面一律照介面的走法：對話頁的 send（run: 'app'）、more（旁人的聲音）、end（跑一輪）。
// 型別上用 any 存取面板與模組狀態。

import { describe, expect, it } from 'vitest'
import type { ChatRequest } from '../src/ai/types'
import { MINUTES_PER_DAY } from '../src/kernel'
import type { AppAt } from '../src/kernel/device'
import type { GameModule } from '../src/kernel/types'
import { runInstant } from '../src/pipeline/changes'
import { runCrowd } from '../src/pipeline/crowd'
import { appView, deviceViews } from '../src/pipeline/device'
import { collectMemory, memoryQuery } from '../src/pipeline/memory'
import { availablePanels, runStaged } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { createSession, moduleCtx, sceneOf, type Session } from '../src/pipeline/session'
import { allEvents, saveGame } from '../src/pipeline/timeline'
import { presentNpcIds } from '../src/pipeline/context'
import { firstCommands, reextractTurn, regenerateTurn, rejudgeTurn, rewindTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = MINUTES_PER_DAY
const MSG = 'phone.messages:main'
const ZHOU = 'roommate_zhou'
const KEN = 'bartender_ken'
const XU = 'resident_xu'
const BODY = '你把手機收進口袋，抬頭看了一眼街角的燈。'

type Patch = (w: any) => void
const contacts = (...ids: string[]): Patch => (w) => {
  w.start.modules = { ...w.start.modules, phone: { ...w.start.modules.phone, contacts: ids } }
}
const proactive = (patch: Record<string, unknown>): Patch => (w) => {
  w.modules = { ...w.modules, phone: { ...w.modules.phone, proactive: { ...w.modules.phone.proactive, ...patch } } }
}

/** 一個不限制指令的場景（在場景裡不能看手機） */
const meet: GameModule = any({
  id: 'x.meet',
  name: '見面（測試）',
  tier: 'common',
  scenes: [{ id: 'x_meet', label: '約會' }],
  commands: [{ type: 'x_meet_start', tier: 1, label: '見面', description: '見面', sources: ['ui'], params: { with: '誰' }, resolve: (ctx: any, c: any) => ctx.scene.enter('x_meet', { participants: [c.params.with] }) }],
})

/** 寫對方訊息的那一次呼叫：用正文的模型，靠角色說明認得 */
const isReply = (c: ChatRequest) => c.task === 'narration' && c.system.includes('用手機傳給主角的訊息')

function stage(o: { patches?: Patch[]; extra?: GameModule[] } = {}) {
  const next = { intent: [] as unknown[], narration: BODY, extraction: {} as Record<string, unknown>, reply: '{"text":"好啊，那週六見！"}\n{"text":"我想吃火鍋。"}' as string | Error }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    const enc = structuredClone(x.modules.encounters)
    for (const t of enc.tables) t.chance = 0
    const phone = structuredClone(x.modules.phone)
    phone.proactive = { ...phone.proactive, perDay: 0 }
    for (const p of Object.values<any>(phone.people ?? {})) delete p.perDay
    x.modules = { ...x.modules, encounters: enc, phone }
    x.start = { ...x.start, locationId: 'university', time: 10 * 60 }
    for (const p of o.patches ?? []) p(x)
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: (req) => {
        if (!isReply(req)) return next.narration
        if (next.reply instanceof Error) throw next.reply
        return next.reply
      },
      extraction: () => JSON.stringify(next.extraction),
    },
    [...lustincity.modules, ...(o.extra ?? [])],
    { world },
  )
  const last = (task: string) => fake.calls.filter((c) => c.task === task && !isReply(c)).at(-1)!
  const replies = () => fake.calls.filter(isReply)
  return { s, fake, next, last, replies }
}

let n = 0
const cmd = (source: string, type: string, params: Record<string, unknown>) => any({ id: `${source}.${type}.${++n}`, type, params, source, tier: source === 'ui' ? 1 : 2 })
const tryRun = (s: Session, type: string, params: Record<string, unknown>, source = 'system') => resolveCommands(s, [cmd(source, type, params)], { ambient: false })
const run = (s: Session, type: string, params: Record<string, unknown>, source = 'system') => expect(tryRun(s, type, params, source).rejected, type).toEqual([])
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const entries = (s: Session): string[] => q(s, 'core.calendar.entries').map((e: any) => e.title)
const money = (s: Session): number => q(s, 'economy.balance')

const page = (s: Session, at: AppAt) => any(appView(s, 'phone.messages', at))
const chat = (s: Session, id = ZHOU) => page(s, { page: 'chat', id }).blocks.find((b: any) => b.kind === 'chat')
const list = (s: Session) => page(s, {}).blocks[0]
const lastRound = (s: Session, id = ZHOU) => chat(s, id).rounds.at(-1)
const texts = (s: Session, id = ZHOU): string[] => chat(s, id).rounds.flatMap((r: any) => [...(r.me ? [`我：${r.me}`] : []), ...r.lines.map((l: any) => l.text)])

/** 對話頁送出一句（App 動作） */
function send(s: Session, text: string, id = ZHOU) {
  const b = chat(s, id).send
  return runInstant(s, { type: b.command, params: { ...b.params, [b.param]: text } })
}
/** 打開對話頁：要請對方說話時就請 */
async function open(s: Session, id = ZHOU) {
  const more = chat(s, id).more
  return more ? runCrowd(s, more.crowd, more.params) : null
}
async function talk(s: Session, text: string, id = ZHOU) {
  expect(send(s, text, id)).toMatchObject({ ok: true })
  return open(s, id)
}
/** 按對話頁的按鈕（結束以外都是 App 動作） */
const tap = (s: Session, label: string, id = ZHOU) => {
  const b = (lastRound(s, id).buttons ?? []).find((x: any) => x.label === label)
  expect(b, label).toMatchObject({ run: 'app' })
  return runInstant(s, { type: b.command, params: b.params })
}
/** 按「結束」：立刻跑一輪 */
const finish = (s: Session, id = ZHOU) => {
  const b = chat(s, id).end
  return runStaged(s, '', [{ label: b.label, command: { type: b.command, params: b.params } }])
}
const count = (text: string, part: string) => text.split(part).length - 1

describe('傳一則：不跑一輪', () => {
  it('不寫正文、不萃取、時間不動；對方的回覆馬上在對話頁；一個人一段', async () => {
    const { s, fake, next, replies } = stage()
    const before = { turn: s.state.turn, time: s.state.time, calls: fake.calls.length }
    expect(chat(s)).not.toHaveProperty('more')
    expect(chat(s)).not.toHaveProperty('end')
    expect(chat(s).send).toMatchObject({ run: 'app', command: 'send_message', params: { with: ZHOU }, param: 'text' })
    expect(send(s, '週六一起吃飯？')).toMatchObject({ ok: true })
    expect(chat(s).rounds).toMatchObject([{ me: '週六一起吃飯？', lines: [] }])
    expect(chat(s).more).toMatchObject({ crowd: 'phone.reply', params: { with: ZHOU } })
    expect(await open(s)).toMatchObject({ source: 'ai' })
    expect(lastRound(s)).toMatchObject({ me: '週六一起吃飯？', lines: [{ who: 'them', text: '好啊，那週六見！' }, { who: 'them', text: '我想吃火鍋。' }] })
    expect(chat(s)).not.toHaveProperty('more')
    next.reply = '{"text":"七點，老地方。"}'
    await talk(s, '幾點？')
    expect(texts(s)).toEqual(['我：週六一起吃飯？', '好啊，那週六見！', '我想吃火鍋。', '我：幾點？', '七點，老地方。'])
    expect(list(s).rows[0]).toMatchObject({ id: ZHOU, text: '七點，老地方。' })
    expect({ turn: s.state.turn, time: s.state.time }).toEqual({ turn: before.turn, time: before.time })
    expect(fake.calls.length - before.calls).toBe(2)
    expect(replies()).toHaveLength(2)
    expect(evs(s, 'turn_started')).toEqual([])
    expect(s.state.scene).toBeUndefined()
    expect(chat(s).end).toMatchObject({ label: '結束', run: 'turn', command: 'tell_chats' })
    expect(chat(s).note).toBe('下一次行動時寫進故事')
    expect(saveAndLoad(s).state).toEqual(s.state)
    // 每個分支都有的事件：同一則再套用一次不會多一則（ADR 0046、0060）
    const twice = structuredClone(s.state)
    for (const e of allEvents(s).filter((x) => x.type === 'chat_sent' || x.type === 'chat_written')) s.kernel.apply(twice, e)
    expect(twice.modules.phone).toEqual(s.state.modules.phone)
    expect(page(saveAndLoad(s), { page: 'chat', id: ZHOU })).toEqual(page(s, { page: 'chat', id: ZHOU }))
  })

  it('不能傳：空的、不是聯絡人、在場景裡（舊存檔停在手機訊息裡的可以）', () => {
    const { s } = stage({ extra: [meet] })
    expect(send(s, '   ')).toMatchObject({ ok: false })
    expect(runInstant(s, { type: 'send_message', params: { with: XU, text: '你好' } })).toMatchObject({ ok: false, reason: expect.stringContaining('還沒有') })
    expect(runInstant(s, { type: 'send_message', params: { text: '沒寫給誰' } })).toMatchObject({ ok: false })
    s.state.scene = any({ mode: 'phone_chat', since: s.state.time, turns: 0, participants: [ZHOU], state: {} })
    expect(send(s, '在嗎')).toMatchObject({ ok: true })
    s.state.scene = undefined
    run(s, 'x_meet_start', { with: KEN }, 'ui')
    expect(send(s, '在嗎')).toMatchObject({ ok: false, reason: expect.stringContaining('約會') })
    expect(chat(s)).not.toHaveProperty('more')
  })

  it('很長的截到 500 字；一個人最多留 200 則', () => {
    const { s } = stage()
    send(s, '長'.repeat(600))
    expect([...lastRound(s).me].length).toBeLessThanOrEqual(501)
    const all = () => any(s.state.modules.phone).chat.filter((b: any) => b.with === ZHOU)
    for (let i = 1; i < 200; i++) any(s.state.modules.phone).chat.push({ ...all()[0], id: `old${i}`, text: `第 ${i} 句` })
    send(s, '再一句')
    expect(all()).toHaveLength(200)
    expect(all()[0].text).toBe('第 1 句')
    expect(all().at(-1).text).toBe('再一句')
    expect(chat(s).rounds.length).toBeLessThanOrEqual(20)
  })

  it('介面以外送的一輪不能用 App 動作；一輪裡意圖解析送的可以：記進手機、寫進這一輪，回覆在手機上看', async () => {
    const { s, next, last } = stage()
    next.intent = [{ type: 'send_message', params: { with: '周以寧', text: '我會晚到' } }]
    const r = await runTurn(s, '傳訊息跟周以寧說我會晚到，然後去買咖啡')
    expect(r.rejected).toEqual([])
    expect(r.brief.facts.join('\n')).toContain('傳訊息給周以寧')
    expect(last('narration').user).toContain('我會晚到')
    expect(texts(s)).toEqual(['我：我會晚到'])
    expect(chat(s)).not.toHaveProperty('end')
    expect(chat(s).more).toMatchObject({ crowd: 'phone.reply' })
    expect(r.record.characters).toContainEqual(expect.objectContaining({ id: ZHOU, role: 'remote' }))
    await open(s)
    expect(texts(s)).toHaveLength(3)
    // 對方回的是在那一輪之後：下一次才寫
    expect(chat(s).end).toBeDefined()
    expect(last('intent').user).toContain('對方的回覆玩家在手機上看')
  })
})

describe('對方的回覆', () => {
  it('用正文的模型、不思考；材料有這個人的檔案、在場或聯絡過的紀要、說話的樣子、和他有關的事、手機上的訊息', async () => {
    const { s, next, replies } = stage()
    next.narration = '周以寧靠在門邊笑：「欸，妳今天回來得好早。」她把外套掛好。'
    next.extraction = { narrativeLine: '在客廳和周以寧聊了幾句', characters: [{ id: ZHOU, role: 'present' }] }
    await runTurn(s, '和周以寧打招呼')
    next.narration = '主角一個人在天台發呆，想著那筆沒告訴任何人的錢。'
    next.extraction = { narrativeLine: '在天台想著沒告訴任何人的錢', characters: [] }
    await runTurn(s, '去天台')
    s.state.facts.push('周以寧怕貓', '阿Ken 在存錢')
    run(s, 'add_calendar_entry', { title: '和周以寧看電影', day: q(s, 'core.calendar.date').dayNumber + 2, time: '19:00' })
    expect(await talk(s, '在忙嗎')).toMatchObject({ source: 'ai' })
    const c = replies()[0]!
    expect(c.effort).toBe('off')
    expect(c.model).toBe(s.ai.config.routes.narration!.model)
    for (const t of ['成年人', '不替主角說話', '周以寧']) expect(c.system + c.user, t).toContain(t)
    for (const t of ['在客廳和周以寧聊了幾句', '欸，妳今天回來得好早。', '周以寧怕貓', '和周以寧看電影', '主角：在忙嗎', '把你當成好相處的室友']) expect(c.user, t).toContain(t)
    // 他不在場的事不給
    for (const t of ['在天台想著', '沒告訴任何人的錢', '阿Ken 在存錢']) expect(c.user, t).not.toContain(t)
    // 還沒收到、還沒答應的事
    for (const t of ['不要說收到了', '等主角自己答應', '"read":true']) expect(c.user, t).toContain(t)
    // 資料在前、說明在後
    expect(c.user.indexOf('主角：在忙嗎')).toBeLessThan(c.user.indexOf('不要說收到了'))
  })

  it('看了不回：一行（已讀），理由不露出來；之後不再請對方說話；又寫了話的時候只留話', async () => {
    const { s, next } = stage()
    next.reply = '{"read":true,"why":"還在氣昨天的事"}'
    await talk(s, '在嗎')
    expect(lastRound(s).lines).toEqual([{ who: 'note', text: '（已讀）' }])
    expect(chat(s)).not.toHaveProperty('more')
    expect(JSON.stringify([page(s, {}), page(s, { page: 'chat', id: ZHOU }), deviceViews(s), availablePanels(s, 'game')])).not.toContain('還在氣昨天的事')
    next.reply = '{"read":true}\n{"text":"嗯"}\n{"read":true}\n{"text":"怎麼了"}'
    await talk(s, '你還好嗎')
    expect(lastRound(s).lines.map((l: any) => l.text)).toEqual(['嗯', '怎麼了'])
  })

  it('一次最多五則；前面寫了名字的拿掉；讀不懂的行略過', async () => {
    const { s, next } = stage()
    next.reply = ['{"text":"周以寧：第1則"}', '她想了想', '{"text":""}', ...[2, 3, 4, 5, 6, 7].map((i) => `{"text":"第${i}則"}`)].join('\n')
    await talk(s, '說說看')
    expect(lastRound(s).lines.map((l: any) => l.text)).toEqual(['第1則', '第2則', '第3則', '第4則', '第5則'])
  })

  it('AI 失敗、拒寫：原文照給、不換模型、不編話；主角那一則還在，可以再試', async () => {
    const { s, next, fake } = stage()
    next.reply = new Error('fetch failed')
    expect(await talk(s, '在嗎')).toMatchObject({ source: 'none', reason: expect.any(String) })
    next.reply = '抱歉，這個我沒辦法寫。'
    expect(await open(s)).toMatchObject({ source: 'none', reason: '抱歉，這個我沒辦法寫。' })
    expect(texts(s)).toEqual(['我：在嗎'])
    expect(new Set(fake.calls.map((c) => c.model)).size).toBe(1)
    next.reply = '{"text":"在"}'
    expect(await open(s)).toMatchObject({ source: 'ai' })
    expect(texts(s)).toEqual(['我：在嗎', '在'])
  })

  it('對方還在寫時按了行動：先停下存好，再寫進故事', async () => {
    const { s, last } = stage()
    send(s, '在嗎')
    const writing = open(s)
    await runTurn(s, '去地鐵站')
    await writing
    expect(last('narration').user).toContain('在嗎')
    expect(any(s.state.modules.phone).chat.filter((b: any) => b.me)).toHaveLength(1)
    eachBranchReplays(s)
  })
})

describe('主動傳來的訊息', () => {
  it('打開對話時才寫，先寫未讀的、再回主角剛傳的；看過就沒有角標；不花一輪', async () => {
    const { s, next, replies } = stage()
    run(s, 'npc_message', { from: ZHOU, reason: '問房租什麼時候繳' })
    run(s, 'npc_message', { from: ZHOU, reason: '說包裹到了' })
    expect(list(s).rows[0]).toMatchObject({ badge: 2 })
    expect(JSON.stringify([page(s, {}), page(s, { page: 'chat', id: ZHOU })])).not.toContain('包裹到了')
    next.reply = '{"read":true}\n{"text":"房租記得這兩天轉我。"}\n{"text":"你的包裹我拿進來了。"}'
    await open(s)
    for (const t of ['問房租什麼時候繳', '說包裹到了']) expect(replies()[0]!.user).toContain(t)
    expect(replies()[0]!.user).not.toContain('"read":true')
    expect(texts(s)).toEqual(['房租記得這兩天轉我。', '你的包裹我拿進來了。'])
    expect(q(s, 'phone.unread')).toBe(0)
    expect(any(deviceViews(s).find((d) => d.tab.id === 'phone')).apps.find((a: any) => a.id === MSG)).not.toHaveProperty('badge')
    expect(s.state.turn).toBe(0)
    // 只看了、沒有回：也寫進故事
    const r = await finish(s)
    expect(r.rejected).toEqual([])
    expect(evs(s, 'turn_started').at(-1)!.payload).toMatchObject({ input: expect.stringContaining('看了周以寧傳來的訊息') })
  })

  it('先傳了再開：一次寫完未讀與回覆', async () => {
    const { s, next } = stage()
    run(s, 'npc_message', { from: ZHOU, reason: '問在哪' })
    next.reply = '{"text":"你在哪？"}\n{"text":"喔，那我先吃了。"}'
    await talk(s, '我還在外面')
    expect(texts(s)).toEqual(['我：我還在外面', '你在哪？', '喔，那我先吃了。'])
    expect(q(s, 'phone.unread', ZHOU)).toBe(0)
  })

  it('還沒看的：正文知道有幾則，不寫內容；萃取看得到理由、不重記', async () => {
    const { s, last } = stage()
    run(s, 'npc_message', { from: ZHOU, reason: '補充鍋底的事' })
    await runTurn(s, '去地鐵站')
    expect(last('narration').user).toContain('周以寧傳來 1 則訊息還沒看')
    expect(last('narration').user).toContain('正文不寫內容')
    expect(last('narration').user).not.toContain('補充鍋底的事')
    expect(last('extraction').user).toContain('補充鍋底的事')
    expect(texts(s)).toEqual([])
  })

  it('主動傳訊息：剛聊完的人這一輪不傳；上次看了沒回的，理由換成回上次那一則', async () => {
    const { s, next } = stage({ patches: [contacts(ZHOU, KEN), proactive({ perDay: 24, hours: [0, 24], minAffinity: -100, reasons: ['問吃飯沒'] })] })
    next.reply = '{"read":true}'
    await talk(s, '在嗎')
    await runStaged(s, '', [{ label: '等', command: { type: 'wait', params: { minutes: 60 } } }])
    expect(evs(s, 'message_queued').map((e) => e.payload.from)).toEqual([KEN])
    await runStaged(s, '', [{ label: '等', command: { type: 'wait', params: { minutes: 60 } } }])
    const late = evs(s, 'message_queued').find((e) => e.payload.from === ZHOU)!
    expect(late.payload.reason).toContain('上次')
  })
})

describe('寫進故事', () => {
  it('打字行動：整段對話在這一輪之前寫；意圖解析看得到原文、記一次約定；正文與萃取都拿到原文；對方標成隔空', async () => {
    const { s, next, last, fake } = stage()
    await talk(s, '週六一起吃飯？')
    next.reply = '{"text":"七點，老地方。"}'
    await talk(s, '好，幾點？')
    const calls = fake.calls.length
    next.intent = [{ type: 'add_calendar_entry', params: { title: '和周以寧吃火鍋', day: q(s, 'core.calendar.date').dayNumber + 2, time: '19:00' } }]
    const r = await runTurn(s, '去地鐵站')
    expect(r.rejected).toEqual([])
    expect(fake.calls.length - calls).toBe(3)
    expect(evs(s, 'turn_started')).toHaveLength(1)
    const started = evs(s, 'turn_started')[0]!.payload as any
    expect(started.commands.map((c: any) => c.type)).toEqual(['tell_chats'])
    expect(started.input).toContain('去地鐵站')
    expect(started.input).toContain('週六一起吃飯？')
    for (const task of ['intent', 'narration', 'extraction'])
      for (const t of ['週六一起吃飯？', '好啊，那週六見！', '好，幾點？', '七點，老地方。']) expect(last(task).user, `${task} ${t}`).toContain(t)
    expect(last('intent').user).toContain('對方說的話不能當成主角答應')
    expect(last('narration').user).toContain('先用一小段敘述帶過這段對話，寫成已經聊完的事：主角在哪裡、手上在做什麼、聊出了什麼、怎麼想。玩家剛在手機上一則一則看過，故事裡不要再照順序重播；不引用訊息的原文，用自己的話講（例：對方抱怨了幾句工作，約好幾點見）。不補雙方沒傳過的話、貼圖與表情，不替主角多答應什麼。畫面上看得到對方已讀。接著才寫這一輪其他的行動；沒有別的行動時，停在主角放下手機。')
    expect(last('narration').user).toContain('遠端的人物')
    expect(last('extraction').user).toContain('和正文一樣算數')
    expect(r.brief.facts.join('\n')).toContain('和周以寧傳了 5 則訊息')
    expect(r.record.characters).toContainEqual(expect.objectContaining({ id: ZHOU, role: 'remote', apart: true }))
    expect(entries(s)).toEqual(expect.arrayContaining(['和周以寧吃火鍋']))
    // 寫過的留在手機上，不再排進下一輪
    expect(texts(s)).toHaveLength(5)
    expect(chat(s)).not.toHaveProperty('end')
    expect(chat(s)).not.toHaveProperty('note')
    expect(lastRound(s)).not.toHaveProperty('buttons')
    await runTurn(s, '坐車')
    expect(evs(s, 'chat_told')).toHaveLength(1)
    expect(last('narration').user).not.toContain('已經傳完')
    expect(count(JSON.stringify(entries(s)), '吃火鍋')).toBe(1)
    eachBranchReplays(s)
  })

  it('按鈕的行動也算：平常不做意圖解析的一輪這次會做；沒有聊天時照舊不做', async () => {
    const { s, fake } = stage()
    const intents = () => fake.calls.filter((c) => c.task === 'intent').length
    const wait = [{ label: '等', command: { type: 'wait', params: { minutes: 10 } } }]
    await runStaged(s, '', wait)
    expect(intents()).toBe(0)
    await talk(s, '在嗎')
    const t = s.state.time
    const r = await runTurn(s, '', { commands: [{ type: 'wait', params: { minutes: 10 } }], intent: false })
    expect(intents()).toBe(1)
    expect(r.rejected).toEqual([])
    expect(s.state.time - t).toBe(10)
    expect((evs(s, 'turn_started').at(-1)!.payload as any).commands.map((c: any) => c.type)).toEqual(['tell_chats', 'wait'])
    expect(r.brief.facts.join('\n')).toContain('傳了 3 則訊息')
  })

  it('按「結束」：只寫這段對話，過 5 分鐘；只收起手機、換頁不觸發', async () => {
    const { s, last } = stage()
    await talk(s, '在嗎')
    page(s, {})
    deviceViews(s)
    expect(s.state.turn).toBe(0)
    const t = s.state.time
    const r = await finish(s)
    expect(r.rejected).toEqual([])
    expect(evs(s, 'chat_told')).toHaveLength(1)
    expect(s.state.time - t).toBe(5)
    expect(last('narration').user).toContain('放下手機')
    expect(s.state.narrative.at(-1)!.body).toBe(BODY)
    expect(chat(s)).not.toHaveProperty('end')
    eachBranchReplays(s)
  })

  it('同時和兩個人聊：一輪寫兩段，兩個人都標；不會張冠李戴', async () => {
    const { s, next, last } = stage({ patches: [contacts(ZHOU, KEN)] })
    await talk(s, '週六一起吃飯？')
    next.reply = '{"text":"今晚有新酒。"}'
    await talk(s, '今晚有開嗎？', KEN)
    const ken = s.state.npcs[KEN]?.name ?? s.world.characters[KEN]!.name
    const r = await finish(s)
    for (const line of ['主角→周以寧：週六一起吃飯？', '周以寧→主角：我想吃火鍋。', `主角→${ken}：今晚有開嗎？`, `${ken}→主角：今晚有新酒。`]) expect(last('narration').user, line).toContain(line)
    expect(r.record.characters.filter((c) => c.role === 'remote').map((c) => c.id).sort()).toEqual([KEN, ZHOU].sort())
    expect(chat(s, KEN)).not.toHaveProperty('end')
  })

  it('說好轉的錢只扣一次；錢不夠時沒有扣，訊息照樣留著', async () => {
    const { s, next } = stage()
    await talk(s, '我轉五百給你')
    next.intent = [{ type: 'spend', params: { amount: 500, to: '周以寧', reason: '還飯錢' } }]
    const before = money(s)
    expect((await finish(s)).rejected).toEqual([])
    expect(before - money(s)).toBe(500)
    await runTurn(s, '去地鐵站')
    expect(before - money(s)).toBe(500)
    await talk(s, '再轉九百萬給你')
    next.intent = [{ type: 'spend', params: { amount: 9_000_000, to: '周以寧', reason: '玩笑' } }]
    const r = await finish(s)
    expect(r.rejected).toHaveLength(1)
    expect(before - money(s)).toBe(500)
    expect(texts(s).join('\n')).toContain('再轉九百萬給你')
  })

  it('聊完就去見他：萃取標在場的照萃取；他就在身邊時不算隔空', async () => {
    const { s, next } = stage()
    await talk(s, '我到樓下了')
    next.extraction = { characters: [{ id: ZHOU, role: 'present' }] }
    const r = await runTurn(s, '上樓找她')
    expect(r.record.characters.filter((c) => c.id === ZHOU)).toEqual([{ id: ZHOU, name: '周以寧', role: 'present' }])
    expect(presentNpcIds(s)).toContain(ZHOU)
    next.extraction = {}
    await talk(s, '你看手機')
    const again = await finish(s)
    expect(again.brief.participants).toContain(ZHOU)
    expect(again.brief).not.toHaveProperty('remote')
    expect(again.record.characters).toEqual([])
  })

  it('對方看了不回：正文知道主角不知道理由', async () => {
    const { s, next, last } = stage()
    next.reply = '{"read":true,"why":"手機沒電"}'
    await talk(s, '在嗎')
    const r = await finish(s)
    expect(last('narration').user).toContain('手機沒電')
    expect(last('narration').user).toContain('主角不知道為什麼')
    expect(JSON.stringify([r.brief.facts, r.record.facts])).not.toContain('手機沒電')
  })

  it('在提到他的時候想得起來：記憶有寫過的訊息；這一輪正在寫的不重複', async () => {
    const { s } = stage()
    await talk(s, '週六一起吃飯？')
    const items = () => collectMemory(s, memoryQuery(s, 'narration', { text: '周以寧' })).items.filter((x) => x.id.startsWith(`phone:${ZHOU}:`))
    expect(items()).toEqual([])
    await finish(s)
    expect(items()).toEqual([])
    await runTurn(s, '去地鐵站')
    expect(items()).toHaveLength(1)
    for (const t of ['週六一起吃飯？', '我想吃火鍋。', '微信訊息']) expect(items()[0]!.text).toContain(t)
  })
})

describe('收回、換個回覆（還沒寫進故事的）', () => {
  it('收回：連對方的回覆一起不見；上一則才接著可以收回；全部收回就沒有要寫的', async () => {
    const { s, next } = stage()
    await talk(s, '第一句')
    next.reply = '{"text":"嗯？"}'
    await talk(s, '打錯了')
    expect(chat(s).rounds[0]).not.toHaveProperty('buttons')
    expect(tap(s, '收回')).toMatchObject({ ok: true })
    expect(texts(s)).toEqual(['我：第一句', '好啊，那週六見！', '我想吃火鍋。'])
    expect(tap(s, '收回')).toMatchObject({ ok: true })
    expect(texts(s)).toEqual([])
    expect(chat(s)).not.toHaveProperty('end')
    const r = await runTurn(s, '去地鐵站')
    expect(r.brief.facts.join('\n')).not.toContain('訊息')
    expect((evs(s, 'turn_started').at(-1)!.payload as any).input).toBe('去地鐵站')
    eachBranchReplays(s)
  })

  it('換個回覆：只拿掉對方的，再請一次；沒有回覆時沒有這個按鈕', async () => {
    const { s, next } = stage()
    send(s, '在嗎')
    expect(lastRound(s).buttons.map((b: any) => b.label)).toEqual(['收回'])
    await open(s)
    next.reply = '{"text":"在洗澡"}'
    expect(tap(s, '換個回覆')).toMatchObject({ ok: true })
    expect(texts(s)).toEqual(['我：在嗎'])
    await open(s)
    expect(texts(s)).toEqual(['我：在嗎', '在洗澡'])
  })

  it('寫進故事之後不能收回；不是最後一則的不能收回', async () => {
    const { s } = stage()
    await talk(s, '第一句')
    const first = any(s.state.modules.phone).chat[0].id
    await talk(s, '第二句')
    expect(runInstant(s, { type: 'unsend_message', params: { id: first } })).toMatchObject({ ok: false })
    const { params } = lastRound(s).buttons[0]
    await finish(s)
    expect(runInstant(s, { type: 'unsend_message', params })).toMatchObject({ ok: false, reason: '已經寫進故事了' })
  })
})

describe('重來的時候：不重複、不遺失（INV-124）', () => {
  /** 聊兩則、約好、按行動 */
  async function story() {
    const x = stage()
    const { s, next } = x
    await talk(s, '週六一起吃飯？')
    const day = q(s, 'core.calendar.date').dayNumber + 2
    const plan = () => void (next.intent = [{ type: 'add_calendar_entry', params: { title: '和周以寧吃火鍋', day, time: '19:00' } }])
    plan()
    await runTurn(s, '去地鐵站')
    return { ...x, plan, said: ['我：週六一起吃飯？', '好啊，那週六見！', '我想吃火鍋。'] }
  }
  const fine = (s: Session, said: string[]) => {
    expect(texts(s)).toEqual(said)
    expect(chat(s)).not.toHaveProperty('end')
    expect(firstCommands(s)).toEqual([])
    expect(entries(s).filter((x) => x === '和周以寧吃火鍋')).toHaveLength(1)
    expect(saveAndLoad(s).state).toEqual(s.state)
    eachBranchReplays(s)
  }

  it('重生成正文：訊息不變、不再寫一次；正文還是拿到原文', async () => {
    const { s, said, last, fake, replies } = await story()
    const asked = replies().length
    await regenerateTurn(s)
    expect(last('narration').user).toContain('主角→周以寧：週六一起吃飯？')
    expect(replies()).toHaveLength(asked)
    expect(fake.calls.filter((c) => c.task === 'intent')).toHaveLength(1)
    fine(s, said)
  })

  it('重新判定：同一段對話再寫一次，約定還是一筆', async () => {
    const { s, said, plan, last } = await story()
    plan()
    const r = await rejudgeTurn(s)
    expect(r.rejected).toEqual([])
    expect(last('intent').user).toContain('主角→周以寧：週六一起吃飯？')
    expect((evs(s, 'turn_started').at(-1)!.payload as any).commands.map((c: any) => c.type)).toEqual(['tell_chats'])
    fine(s, said)
  })

  it('再記一次：萃取從原文重記，不多一筆、不把看過的又記成未讀', async () => {
    const { s, said, next, last } = await story()
    next.extraction = { commands: [{ type: 'add_contact', params: { person: XU } }] }
    await reextractTurn(s)
    expect(last('extraction').user).toContain('主角→周以寧：週六一起吃飯？')
    expect(q(s, 'phone.contacts')).toContain(XU)
    fine(s, said)
  })

  it('倒回那一輪：對話還在、還沒寫，再做一次別的行動時寫；切回去原本那一版照舊', async () => {
    const { s, said, plan } = await story()
    const v1 = turnVersions(s).find((v) => v.current)!.versionId
    rewindTurn(s)
    expect(texts(s)).toEqual(said)
    expect(chat(s).end).toBeDefined()
    expect(entries(s)).not.toContain('和周以寧吃火鍋')
    expect(saveAndLoad(s).state).toEqual(s.state)
    plan()
    await runTurn(s, '回家')
    fine(s, said)
    switchVersion(s, v1)
    fine(s, said)
  })

  it('那一輪之後又聊了幾句：重生成、重新判定、再記一次、倒回、切版本，新的那幾句都不重複', async () => {
    const { s, said, next, plan } = await story()
    next.reply = '{"text":"路上小心"}'
    await talk(s, '我出門了')
    const more = [...said, '我：我出門了', '路上小心']
    expect(texts(s)).toEqual(more)
    expect(firstCommands(s)).toHaveLength(1)
    // 再記一次：正文沒變，之後聊的還在、還沒寫；萃取把看過的又寫成傳來一則：不收
    next.extraction = { commands: [{ type: 'npc_message', params: { from: ZHOU, reason: '叫他路上小心' } }] }
    await reextractTurn(s)
    next.extraction = {}
    expect(q(s, 'phone.unread')).toBe(0)
    expect(texts(s)).toEqual(more)
    expect(any(firstCommands(s)[0]).params.ids).toHaveLength(2)
    const v1 = turnVersions(s).find((v) => v.current)!.versionId
    // 重新判定：那一輪重來了，在它之後聊的不算
    plan()
    await rejudgeTurn(s)
    fine(s, said)
    // 切回來又算數
    switchVersion(s, v1)
    expect(texts(s)).toEqual(more)
    await finish(s)
    fine(s, more)
    // 倒回兩輪：只剩第一段
    rewindTurn(s)
    rewindTurn(s)
    expect(texts(s)).toEqual(said)
    expect(chat(s).end).toBeDefined()
    eachBranchReplays(s)
  })

  it('倒回之後改了對話：只算在新的那條線上；切回原本的，回覆與未讀都是原來的', async () => {
    const { s, said, next, plan } = await story()
    const v1 = turnVersions(s).find((v) => v.current)!.versionId
    run(s, 'npc_message', { from: ZHOU, reason: '說她先睡了' })
    rewindTurn(s)
    next.reply = '{"text":"週六不行。"}'
    expect(tap(s, '換個回覆')).toMatchObject({ ok: true })
    await open(s)
    next.reply = '{"text":"改天吧。"}'
    await talk(s, '那週日？')
    const other = ['我：週六一起吃飯？', '週六不行。', '我：那週日？', '改天吧。']
    expect(texts(s)).toEqual(other)
    switchVersion(s, v1)
    fine(s, said)
    expect(q(s, 'phone.unread')).toBe(1)
    plan()
    await runTurn(s, '回家')
    expect(texts(s)).toEqual(said)
  })

  it('開局先玩一輪、再聊、再倒回：那一輪之後聊的不在；重新做一次也不會跑出來', async () => {
    const { s } = stage()
    await runTurn(s, '去地鐵站')
    const v1 = turnVersions(s).find((v) => v.current)!.versionId
    await talk(s, '在嗎')
    rewindTurn(s)
    expect(texts(s)).toEqual([])
    expect(firstCommands(s)).toEqual([])
    expect(saveAndLoad(s).state).toEqual(s.state)
    await runTurn(s, '回家')
    expect(texts(s)).toEqual([])
    eachBranchReplays(s)
    switchVersion(s, v1)
    expect(texts(s)).toHaveLength(3)
    expect(firstCommands(s)).toHaveLength(1)
  })

  it('寫進故事那一輪失敗（正文沒寫成）：對話沒有不見，再寫也只算一次', async () => {
    const { s, next } = stage()
    await talk(s, '在嗎')
    next.narration = ''
    await runTurn(s, '去地鐵站').catch(() => null)
    next.narration = BODY
    expect(texts(s)).toHaveLength(3)
    if (firstCommands(s).length) expect((await finish(s)).rejected).toEqual([])
    expect(evs(s, 'chat_told')).toHaveLength(1)
    eachBranchReplays(s)
  })
})

describe('陌生私訊的第一句', () => {
  /** 平台上一封打開過的陌生私訊（他先傳了一句） */
  function stranger() {
    const x = stage()
    const { s } = x
    const { id: site } = Object.values<any>(any(s.world).modules.platform.platforms).find((p) => p.chat && !p.in)
    any(s.state.modules.feed).dms.push({ id: 'dm1', platform: site, account: 'x', kind: '合作', at: s.state.time, who: '阿拍', text: '你好，看到你的照片很喜歡' })
    const dm = any(appView(s, 'platform.app', { key: site, page: 'dm', id: 'dm1' }))
    return { ...x, send: dm.blocks.find((b: any) => b.kind === 'chat').send }
  }

  it('也是 App 動作：不跑一輪，變成人物與聯絡人；送出後換到訊息 App 的那個對話，他先傳的那一句在前面', async () => {
    const { s, send: b } = stranger()
    expect(b).toMatchObject({ run: 'app', command: 'answer_dm', param: 'text', to: { app: MSG, page: 'chat', id: '阿拍' } })
    expect(b.disabled).toBeUndefined()
    expect(runInstant(s, { type: b.command, params: { ...b.params, [b.param]: '你好，是什麼合作？' } })).toMatchObject({ ok: true })
    expect(s.state.turn).toBe(0)
    const who = Object.values(s.state.npcs).find((x) => x.name === '阿拍')!
    expect(who.age).toBeGreaterThanOrEqual(18)
    expect(q(s, 'phone.contacts')).toContain(who.id)
    // 按鈕上寫的是名字：頁面認得，位置換成人物 id
    const { app: _app, ...to } = b.to
    expect(page(s, to)).toMatchObject({ at: { page: 'chat', id: who.id }, title: '阿拍' })
    expect(texts(s, who.id)).toEqual(['你好，看到你的照片很喜歡', '我：你好，是什麼合作？'])
    expect(chat(s, who.id).more).toMatchObject({ crowd: 'phone.reply', params: { with: who.id } })
  })

  // AI-13：陌生人不知道主角發過什麼，就會編「你上次那張很好看」
  it('寫他的回覆時給他看得到的東西：帳號與粉絲；沒發過貼文就寫明，發過列最近三則；碰過面之後不給', async () => {
    const { s, send: b, next, replies } = stranger()
    const platform = any(s.state.modules.platform)
    const site = any(s.state.modules.feed).dms[0].platform
    const siteName = any(s.world).modules.platform.platforms[site]?.name ?? Object.values<any>(any(s.world).modules.platform.platforms).find((p) => p.id === site).name
    platform.accounts.push({ id: 'x', platform: site, name: '小夜', fans: 120, likes: 0, warns: [] })
    runInstant(s, { type: b.command, params: { ...b.params, [b.param]: '你好' } })
    const { id } = Object.values(s.state.npcs).find((x) => x.name === '阿拍')!
    next.reply = '{"text":"你好呀。"}'
    await open(s, id)
    expect(replies().at(-1)!.user).toContain(`阿拍是在${siteName}看到主角的陌生人，只看過主角的帳號「小夜」（粉絲 120）。主角在那裡還沒有發過任何貼文、照片或影片：不要說看過主角的貼文、內容或風格。`)
    for (const n of [1, 2, 3, 4]) platform.posts.push({ id: `p${n}`, account: 'x', at: s.state.time, text: `第${n}則`, tags: [], level: 1 })
    await talk(s, '在嗎', id)
    await open(s, id)
    const asked = replies().at(-1)!.user
    expect(asked).toContain('阿拍是在')
    expect(asked).not.toContain('還沒有發過')
    expect(asked).toContain('主角在那裡最近發的貼文：「第2則」「第3則」「第4則」')
    s.state.records.push(any({ time: s.state.time, turn: 0, locationId: 'university', characters: [{ id, role: 'present' }], text: '見了面' }))
    await talk(s, '掰', id)
    await open(s, id)
    expect(replies().at(-1)!.user).not.toContain('看到主角的陌生人')
  })

  it('他寫下一句、寫進故事的那一輪、再下一輪，都看得到他在平台上先傳的那一句', async () => {
    const { s, send: b, next, last, replies } = stranger()
    const opener = '你好，看到你的照片很喜歡'
    runInstant(s, { type: b.command, params: { ...b.params, [b.param]: '你好，是什麼合作？' } })
    const { id } = Object.values(s.state.npcs).find((x) => x.name === '阿拍')!
    next.reply = '{"text":"想約你拍一組街景。"}'
    await open(s, id)
    const asked = replies().at(-1)!.user
    expect(asked).toContain(`阿拍：${opener}`)
    expect(asked.indexOf(opener)).toBeLessThan(asked.indexOf('主角：你好，是什麼合作？'))
    const r = await finish(s, id)
    expect(r.brief.facts.join('\n')).toContain('和阿拍傳了 3 則訊息')
    for (const task of ['intent', 'narration', 'extraction']) for (const t of [`阿拍→主角：${opener}`, '主角→阿拍：你好，是什麼合作？', '阿拍→主角：想約你拍一組街景。']) expect(last(task).user, `${task} ${t}`).toContain(t)
    await talk(s, '什麼時候？', id)
    expect(replies().at(-1)!.user).toContain(`阿拍：${opener}`)
    eachBranchReplays(s)
  })
})

describe('舊存檔', () => {
  /** 以前的往來：一輪一筆，對方的話在那一輪的正文；存檔讀回來時根就是那時候的狀態 */
  const old = (s: Session, scene = false): Session => {
    s.state.narrative.push(any({ turn: 1, versionId: 'old', recordId: 'old', playerInput: '在嗎', body: '周以寧：在啊。\n周以寧：怎麼了？' }))
    s.state.turn = 1
    any(s.state.modules.phone).log.push({ with: ZHOU, turn: 1, at: s.state.time, text: '在嗎' })
    if (scene) s.state.scene = any({ mode: 'phone_chat', since: s.state.time, turns: 1, participants: [ZHOU], state: {} })
    const data = JSON.parse(JSON.stringify(saveGame(s)))
    return createSession({ world: s.world, prompts: s.prompts, ai: s.ai, modules: s.kernel.modules.filter((m) => m.tier !== 'core'), state: data.state })
  }

  it('以前的往來照樣是氣泡，新的接在後面；不排進下一輪', async () => {
    const s = old(stage().s)
    expect(texts(s)).toEqual(['我：在嗎', '在啊。', '怎麼了？'])
    expect(chat(s)).not.toHaveProperty('end')
    expect(chat(s)).not.toHaveProperty('more')
    await talk(s, '沒事')
    expect(texts(s)).toEqual(['我：在嗎', '在啊。', '怎麼了？', '我：沒事', '好啊，那週六見！', '我想吃火鍋。'])
    await finish(s)
    eachBranchReplays(s)
  })

  it('停在手機訊息場景裡的：讀得進來，下一輪自動離開，那一輪照常', async () => {
    const s = old(stage().s, true)
    expect(sceneOf(s)).toMatchObject({ label: '手機訊息' })
    const r = await runTurn(s, '去地鐵站')
    expect(r.rejected).toEqual([])
    expect(s.state.scene).toBeUndefined()
    expect((evs(s, 'turn_started').at(-1)!.payload as any).input).toBe('去地鐵站')
    eachBranchReplays(s)
  })
})

describe('沒有聊天時一字不差', () => {
  it('沒傳過訊息：狀態沒有新欄位，turn_started 沒有多東西；提示詞沒有手機那幾段', async () => {
    const { s, last } = stage()
    await runTurn(s, '去地鐵站')
    expect(any(s.state.modules.phone)).not.toHaveProperty('chat')
    expect((evs(s, 'turn_started')[0]!.payload as any).commands ?? []).toEqual([])
    for (const task of ['intent', 'narration', 'extraction']) for (const t of ['傳過這些訊息', '遠端的人物']) expect(last(task).user, task).not.toContain(t)
    expect(allEvents(s).some((e) => e.type.startsWith('chat_'))).toBe(false)
    expect(JSON.stringify(saveGame(s))).not.toContain('"apart"')
  })
})
