// M6-phone 的驗收測試（dev/work/M6-phone.md；11 章；02 章 §2.1、§2.2；ADR 0045 §4、0062；INV-73、INV-75）。
// 用魔都迷途的世界包（周以寧 roommate_zhou 住老小區、好感 20；阿Ken bartender_ken 在 1F、沒有關係資料＝好感 0；
// 許曼青 resident_xu 不是聯絡人）。測試自己帶 phone 的資料與開局聯絡人；主角在大學（那裡沒有世界包的人物）。
// 型別上用 any 存取模組狀態與測試模組。

import { describe, expect, it } from 'vitest'
import { formatWorldTime, formatMemoryTime } from '../src/kernel'
import type { GameModule } from '../src/kernel/types'
import { relationsModule } from '../src/modules/common/relations'
import { phoneModule } from '../src/modules/common/phone'
import { runInstant, undoChange } from '../src/pipeline/changes'
import { runCrowd } from '../src/pipeline/crowd'
import { appView } from '../src/pipeline/device'
import { collectMemory, memoryQuery } from '../src/pipeline/memory'
import { availablePanels } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const ZHOU = 'roommate_zhou'
const KEN = 'bartender_ken'
const XU = 'resident_xu'

/** 一個不限制指令的場景（在別的場景模式裡不能看手機） */
const meet: GameModule = any({
  id: 'x.meet',
  name: '見面（測試）',
  tier: 'common',
  scenes: [{ id: 'x_meet', label: '約會' }],
  commands: [
    {
      type: 'x_meet_start',
      tier: 1,
      label: '見面',
      description: '見面',
      sources: ['ui'],
      params: {},
      resolve(ctx: any) {
        ctx.scene.enter('x_meet', { participants: [KEN] })
      },
    },
  ],
})

interface StageOpts {
  proactive?: Record<string, unknown>
  people?: Record<string, unknown>
  contacts?: string[]
  extra?: GameModule[]
  seed?: number
}

function stage(o: StageOpts = {}) {
  const next = { intent: [] as unknown[], narration: '周以寧：好啊。', reply: '{"text":"好啊。"}', extraction: {} as Record<string, unknown> }
  const world = (w: World): World =>
    any({
      ...w,
      modules: { ...(w.modules ?? {}), phone: { ...(o.proactive ? { proactive: o.proactive } : {}), ...(o.people ? { people: o.people } : {}) } },
      start: {
        ...w.start,
        locationId: 'university',
        time: 10 * 60,
        modules: { ...(w.start?.modules ?? {}), phone: { contacts: o.contacts ?? [ZHOU, KEN, 'nobody_here'] } },
      },
    })
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      // 寫對方訊息的那一次呼叫也用正文的模型（ADR 0062），靠角色說明認得
      narration: (req) => (req.system.includes('用手機傳給主角的訊息') ? next.reply : next.narration),
      extraction: () => JSON.stringify(next.extraction),
    },
    [relationsModule, phoneModule as GameModule, ...(o.extra ?? [])],
    { world, ...(o.seed !== undefined ? { seed: o.seed } : {}) },
  )
  return { s, fake, next }
}

let n = 0
const cmd = (source: string, type: string, params: Record<string, unknown>) => any({ id: `${source}.${type}.${++n}`, type, params, source, tier: source === 'ui' ? 1 : 2 })
const run = (s: Session, ...cmds: unknown[]) => resolveCommands(s, cmds as any, { ambient: false })
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const chat = (s: Session) => (any(s.state.modules.phone).chat ?? []) as { with: string; me?: true; text: string; at: number }[]
const lastNarration = (fake: { calls: { task: string; user: string }[] }) => fake.calls.filter((c) => c.task === 'narration').at(-1)!.user
const panel = (s: Session, id: string, scope: 'game' | 'person' = 'game', subject?: string) => any(availablePanels(s, scope, subject).find((p) => p.id === id))
const waitSys = (s: Session, minutes: number) => run(s, cmd('system', 'wait', { minutes }))

/** 對話頁送出一句（App 動作）、打開對話頁請對方說話 */
const send = (s: Session, text: string, who = ZHOU) => runInstant(s, { type: 'send_message', params: { with: who, text } })
const reply = async (s: Session, who = ZHOU) => {
  const { more } = any(appView(s, 'phone.messages', { page: 'chat', id: who })).blocks[0]
  if (more) await runCrowd(s, more.crowd, more.params)
}

describe('開局與資料', () => {
  it('開局聯絡人是世界包的人物（不存在的拿掉）；資料的問題寫出 id', () => {
    const { s } = stage()
    expect(q(s, 'phone.contacts')).toEqual([ZHOU, KEN])
    expect(JSON.stringify(s.kernel.dataProblems(s.world))).toContain('nobody_here')
  })

  it('checkData：一天幾次、清醒時段、理由', () => {
    const { s } = stage({ contacts: [ZHOU], proactive: { perDay: 99, hours: [23, 9], reasons: [''] } })
    expect(s.kernel.dataProblems(s.world).length).toBeGreaterThanOrEqual(3)
    const { s: ok } = stage({ contacts: [ZHOU], proactive: { perDay: 0.5, minAffinity: 10, hours: [9, 23], reasons: ['問你吃飯沒'] } })
    expect(ok.kernel.dataProblems(ok.world)).toEqual([])
  })

  it('手機分頁是 App 格；訊息 App 在手機分頁', () => {
    const { s } = stage()
    expect(any(s.kernel.tabs(s.world).find((t) => t.id === 'phone'))).toMatchObject({ title: '手機', layout: 'device' })
    expect(panel(s, 'phone.messages')).toMatchObject({ tab: 'phone', title: '訊息' })
  })
})

describe('傳訊息（附錄 C 驗證一；INV-73）', () => {
  it('傳一則不跑一輪；下一輪開始時寫進故事：意圖解析看到那句話、約定記進行事曆；紀要標隔空的人', async () => {
    const { s, fake, next } = stage()
    expect(send(s, '週六晚上一起吃飯？')).toEqual({ ok: true })
    expect(s.state.turn).toBe(0)
    expect(fake.calls).toEqual([])
    const day = q(s, 'core.calendar.date').dayNumber + 2
    next.intent = [{ type: 'add_calendar_entry', params: { title: '和周以寧吃火鍋', day, time: '19:00' } }]
    const r = await runTurn(s, '去圖書館')
    expect(r.rejected).toEqual([])
    expect(JSON.stringify(fake.calls.filter((c) => c.task === 'intent').at(-1))).toContain('週六晚上一起吃飯？')
    expect(q(s, 'core.calendar.entries').map((e: any) => e.title)).toContain('和周以寧吃火鍋')
    expect(s.state.scene).toBeUndefined()
    const user = lastNarration(fake)
    expect(user).toContain('週六晚上一起吃飯？')
    expect(user).toContain('遠端的人物')
    expect(r.record.characters).toContainEqual({ id: ZHOU, name: '周以寧', role: 'remote', apart: true })
    expect(r.brief.facts).toContain('和周以寧傳了 1 則訊息')
  })

  it('不是聯絡人、空的訊息、沒寫給誰、別的場景模式中 → 被拒絕；意圖解析送的可以', () => {
    const { s } = stage({ extra: [meet] })
    const why = (params: Record<string, unknown>) => runInstant(s, { type: 'send_message', params }).reason
    expect(why({ with: XU, text: '你好' })).toContain('還沒有')
    expect(why({ with: ZHOU, text: '   ' })).toContain('訊息是空的')
    expect(why({ text: '沒寫給誰' })).toContain('傳給誰')
    expect(chat(s)).toEqual([])
    expect(run(s, cmd('intent', 'send_message', { with: ZHOU, text: '在嗎' })).rejected).toEqual([])
    run(s, cmd('ui', 'x_meet_start', {}))
    expect(why({ with: ZHOU, text: '在嗎' })).toContain('現在不方便看手機')
    expect(chat(s)).toHaveLength(1)
  })

  it('名字也認得；傳給別人是另一個對話', () => {
    const { s } = stage()
    expect(send(s, '在嗎？', '周以寧').ok).toBe(true)
    expect(send(s, '今晚有開嗎？', KEN).ok).toBe(true)
    expect(chat(s).map((b) => b.with)).toEqual([ZHOU, KEN])
  })

  it('對話紀錄的面板：遊戲的訊息 App 與人物對話框，一則一列、沒有按鈕', async () => {
    const { s, next } = stage()
    next.reply = '{"text":"好啊，週六見！"}'
    send(s, '週六一起吃飯？')
    await reply(s)
    const sec = panel(s, 'phone.messages').sections.find((x: any) => x.title === '周以寧')
    expect(sec.rows.map((r: any) => r.text)).toEqual(['你：週六一起吃飯？', '周以寧：好啊，週六見！'])
    expect(sec.rows.flatMap((r: any) => r.buttons ?? [])).toEqual([])
    const thread = panel(s, 'phone.thread', 'person', ZHOU)
    expect(JSON.stringify(thread.sections)).toContain('週六一起吃飯？')
    expect(panel(s, 'phone.thread', 'person', 'pc')).toBeUndefined()
  })
})

describe('未讀（INV-75）', () => {
  it('npc_message（系統）→ 未讀、角標、狀態欄；打開對話才寫內容（照理由）；看過就沒有角標、不花一輪', async () => {
    const { s, fake, next } = stage()
    expect(run(s, cmd('system', 'npc_message', { from: ZHOU, reason: '問你今晚回不回來吃飯' })).rejected).toEqual([])
    expect(q(s, 'phone.unread', ZHOU)).toBe(1)
    expect(q(s, 'phone.unread')).toBe(1)
    expect(panel(s, 'phone.messages').badge).toBe(1)
    const group = s.kernel.status(moduleCtx(s)).find((g) => g.id === 'phone.unread')!
    expect(JSON.stringify(group.items)).toContain('1 則未讀')
    expect(chat(s)).toEqual([])
    next.reply = '{"text":"今晚回來吃飯嗎？"}'
    await reply(s)
    expect(fake.calls.at(-1)!.user).toContain('問你今晚回不回來吃飯')
    expect(chat(s)).toMatchObject([{ with: ZHOU, text: '今晚回來吃飯嗎？' }])
    expect(q(s, 'phone.unread')).toBe(0)
    expect(panel(s, 'phone.messages').badge).toBeUndefined()
    expect(s.state.turn).toBe(0)
  })

  it('傳訊息給有未讀的人：打開時未讀的和回覆一次寫完', async () => {
    const { s, fake } = stage()
    run(s, cmd('system', 'npc_message', { from: ZHOU, reason: '分享好笑的影片' }))
    send(s, '哈哈哈')
    expect(q(s, 'phone.unread', ZHOU)).toBe(1)
    await reply(s)
    expect(fake.calls.at(-1)!.user).toContain('分享好笑的影片')
    expect(q(s, 'phone.unread', ZHOU)).toBe(0)
  })

  it('上限 3 則；不是聯絡人被拒絕；萃取可以送、意圖解析不行', () => {
    const { s } = stage()
    for (let i = 0; i < 3; i++) expect(run(s, cmd('system', 'npc_message', { from: ZHOU, reason: `第${i}件事` })).rejected).toEqual([])
    expect(run(s, cmd('system', 'npc_message', { from: ZHOU, reason: '第四件事' })).rejected[0]).toContain('3 則')
    expect(run(s, cmd('system', 'npc_message', { from: XU, reason: '嗨' })).rejected[0]).toContain('不在聯絡人裡')
    expect(run(s, cmd('extraction', 'npc_message', { from: KEN, reason: '問你今晚來不來' })).rejected).toEqual([])
    expect(run(s, cmd('intent', 'npc_message', { from: KEN, reason: '嗨' })).rejected).toHaveLength(1)
    expect(q(s, 'phone.unread')).toBe(4)
  })

  it('沒有未讀、主角也沒傳：打開對話不請對方說話', async () => {
    const { s, fake } = stage()
    await reply(s)
    expect(fake.calls).toEqual([])
  })
})

describe('主動傳訊息（tick；INV-75）', () => {
  const P = { perDay: 24, hours: [0, 24], reasons: ['問你吃飯沒'], minAffinity: 10 }

  it('機率 1：過一小時 → 周以寧傳來一則；好感不夠的阿Ken 不傳；已經有未讀不再傳', () => {
    const { s } = stage({ proactive: P })
    waitSys(s, 60)
    const queued = evs(s, 'message_queued')
    expect(queued).toHaveLength(1)
    expect(queued[0]!.payload).toMatchObject({ from: ZHOU, reason: '問你吃飯沒' })
    expect(q(s, 'phone.unread', ZHOU)).toBe(1)
    waitSys(s, 60)
    expect(evs(s, 'message_queued')).toHaveLength(1)
  })

  it('一次推進最多一則；個別的理由', () => {
    const { s } = stage({ proactive: { ...P, minAffinity: -100 }, people: { [KEN]: { reasons: ['問你今晚來不來'] } } })
    waitSys(s, 60)
    expect(evs(s, 'message_queued')).toHaveLength(1)
    waitSys(s, 60)
    const queued = evs(s, 'message_queued').map((e) => e.payload as any)
    expect(queued).toHaveLength(2)
    expect(new Set(queued.map((x) => x.from))).toEqual(new Set([ZHOU, KEN]))
    expect(queued.find((x) => x.from === KEN).reason).toBe('問你今晚來不來')
  })

  it('沒有 proactive、perDay 0、清醒時段外：不傳', () => {
    const none = stage().s
    waitSys(none, 120)
    expect(evs(none, 'message_queued')).toHaveLength(0)
    const zero = stage({ proactive: { ...P, perDay: 0 } }).s
    waitSys(zero, 120)
    expect(evs(zero, 'message_queued')).toHaveLength(0)
    // 10:00 → 11:00 不在 0–9 點
    const asleep = stage({ proactive: { ...P, hours: [0, 9] } }).s
    waitSys(asleep, 60)
    expect(evs(asleep, 'message_queued')).toHaveLength(0)
  })

  it('同一個種子結果相同', () => {
    const half = { ...P, perDay: 6, minAffinity: -100, reasons: ['甲', '乙', '丙'] }
    const a = stage({ proactive: half, seed: 7 }).s
    const b = stage({ proactive: half, seed: 7 }).s
    for (let i = 0; i < 6; i++) {
      waitSys(a, 60)
      waitSys(b, 60)
    }
    expect(evs(a, 'message_queued').map((e) => e.payload)).toEqual(evs(b, 'message_queued').map((e) => e.payload))
  })
})

describe('聯絡人（add_contact）', () => {
  it('意圖解析與萃取可以；重複、不認得、介面送的被拒絕', () => {
    const { s } = stage({ contacts: [ZHOU] })
    expect(run(s, cmd('intent', 'add_contact', { person: KEN })).rejected).toEqual([])
    expect(q(s, 'phone.contacts')).toEqual([ZHOU, KEN])
    expect(run(s, cmd('extraction', 'add_contact', { person: KEN })).rejected[0]).toContain('已經在聯絡人裡')
    expect(run(s, cmd('intent', 'add_contact', { person: '不存在的人' })).rejected[0]).toContain('不認得')
    expect(run(s, cmd('ui', 'add_contact', { person: XU })).rejected).toHaveLength(1)
  })

  it('萃取加的聯絡人可以撤銷', async () => {
    const { s, next } = stage({ contacts: [ZHOU] })
    next.narration = '許曼青把手機遞過來，你們交換了聯絡方式。'.repeat(2)
    next.extraction = { commands: [{ type: 'add_contact', params: { person: XU } }] }
    await runTurn(s, '跟許曼青交換聯絡方式')
    expect(q(s, 'phone.contacts')).toContain(XU)
    const added = evs(s, 'contact_added').at(-1)!
    expect(undoChange(s, added.id).ok).toBe(true)
    expect(q(s, 'phone.contacts')).not.toContain(XU)
  })
})

describe('提示詞（必修-2、白箱建議 4）', () => {
  it('寫進故事那一輪的意圖解析：約定記行事曆、說要去做的事不是現在做、對方的話不能當成主角答應', async () => {
    const { s, fake } = stage()
    send(s, '那我現在過去找妳')
    await runTurn(s, '去圖書館')
    const intent = JSON.stringify(fake.calls.filter((c) => c.task === 'intent')[0])
    expect(intent).toContain('那我現在過去找妳')
    expect(intent).toContain('add_calendar_entry')
    expect(intent).toContain('不是現在做')
    expect(intent).toContain('對方說的話不能當成主角答應')
  })

  it('寫進故事那一輪的萃取：對方說的話、給的錢，主角沒有答應、沒有收下就不記', async () => {
    const { s, fake } = stage()
    send(s, '我再想想')
    await runTurn(s, '去圖書館')
    expect(fake.calls.filter((c) => c.task === 'extraction').at(-1)!.user).toContain('對方說的話不能當成主角答應；對方說要給錢、已經轉了，主角沒有收下就不記。')
  })

  it('沒有聯絡人時沒有這一段', async () => {
    const { s, fake } = stage({ contacts: [] })
    await runTurn(s, '你好')
    expect(JSON.stringify(fake.calls.filter((c) => c.task === 'intent').at(-1))).not.toContain('不是現在做')
  })

  it('萃取：判定摘要已經寫了「傳來訊息」的，不要再送 npc_message', async () => {
    const { s, fake } = stage()
    await runTurn(s, '你好')
    const extraction = JSON.stringify(fake.calls.filter((c) => c.task === 'extraction').at(-1))
    expect(extraction).toContain('npc_message')
    expect(extraction).toContain('是遊戲記的，不要再送 npc_message')
    expect(extraction).toContain('正文只提到手機震動、沒寫明是誰傳來的，不要送 npc_message')
  })

  it('萃取看得到未讀清單（誰、理由）與不要重記；沒有未讀時沒有清單（M6-WB-05）', async () => {
    const { s, fake } = stage()
    const last = (task: string) => fake.calls.filter((c) => c.task === task).at(-1)!.user
    const RULE = '已列出的未讀，正文再提到是同一則，不要再送 npc_message'
    await runTurn(s, '你好')
    expect(last('extraction')).not.toContain('遊戲已經記下、主角還沒看的訊息')
    expect(last('extraction')).not.toContain(RULE)
    run(s, cmd('system', 'npc_message', { from: ZHOU, reason: '補充鍋底的事' }))
    run(s, cmd('system', 'npc_message', { from: KEN, reason: '問你今晚來不來' }))
    run(s, cmd('system', 'npc_message', { from: ZHOU, reason: '週六的安排' }))
    await runTurn(s, '再逛一圈')
    const extraction = last('extraction')
    expect(extraction).toContain('周以寧傳來 2 則訊息還沒看（補充鍋底的事；週六的安排）')
    expect(extraction).toContain('傳來 1 則訊息還沒看（問你今晚來不來）')
    expect(extraction).toContain(RULE)
    // 理由只給萃取對照：正文、意圖解析與介面看不到
    for (const text of [last('narration'), last('intent'), JSON.stringify(panel(s, 'phone.messages')), JSON.stringify(s.kernel.status(moduleCtx(s)))]) {
      expect(text).not.toContain('補充鍋底的事')
      expect(text).not.toContain('問你今晚來不來')
    }
  })

  it('同一個人已經有未讀時，萃取的 npc_message 照收（限制只寫在提示詞）', () => {
    const { s } = stage()
    run(s, cmd('system', 'npc_message', { from: ZHOU, reason: '第一件事' }))
    expect(run(s, cmd('extraction', 'npc_message', { from: ZHOU, reason: '第二件事' })).rejected).toEqual([])
    expect(q(s, 'phone.unread', ZHOU)).toBe(2)
  })
})

describe('記憶掛點（附錄 C 驗證二）', () => {
  const memory = (s: Session) => collectMemory(s, memoryQuery(s, 'narration', { text: '周以寧' })).items.find((x) => x.id.startsWith(`phone:${ZHOU}:`))

  it('提到周以寧時有「和周以寧的手機訊息」：主角的話與她的回覆；寫進故事的那一輪不列', async () => {
    const { s, next } = stage()
    next.reply = '{"text":"好啊，週六去吃火鍋！"}'
    send(s, '週六一起吃飯？')
    await reply(s)
    await runTurn(s, '去圖書館')
    expect(memory(s)).toBeUndefined()
    await runTurn(s, '再逛一圈')
    const m = memory(s)!
    expect(m.text).toContain('週六一起吃飯？')
    expect(m.text).toContain('火鍋')
    expect(m.entities).toEqual([ZHOU])
  })

  it('只帶最後 12 則；標題的時間是內容裡第一則的時間', async () => {
    const { s } = stage()
    for (let i = 1; i <= 7; i++) {
      send(s, `第 ${i} 次`)
      await reply(s)
      await runTurn(s, '去圖書館')
      waitSys(s, 24 * 60)
    }
    await runTurn(s, '再逛一圈')
    const all = chat(s)
    expect(all).toHaveLength(14)
    const time = (at: number) => formatMemoryTime(s.world.calendar, at)
    const m = memory(s)!
    const head = m.text.split('\n')[0]!
    expect(head).toContain(`（${time(all.at(-12)!.at)}起）`)
    expect(time(all[0]!.at)).not.toBe(time(all.at(-12)!.at))
    expect(head).not.toContain(time(all[0]!.at))
    expect(m.text).not.toContain('第 1 次')
    expect(m.text).toContain('第 2 次')
  })

  it('沒有往來的人沒有這一段', () => {
    const { s } = stage()
    const items = collectMemory(s, memoryQuery(s, 'narration', { text: '周以寧' })).items
    expect(items.some((x) => x.id.startsWith('phone:'))).toBe(false)
  })
})

describe('存讀檔與重播', () => {
  it('手機的狀態存讀檔一致；每個分支都能重播', async () => {
    const { s } = stage({ proactive: { perDay: 24, hours: [0, 24], minAffinity: -100 } })
    send(s, '在嗎？')
    await reply(s)
    await runTurn(s, '晚點聊')
    run(s, cmd('system', 'npc_message', { from: KEN, reason: '問你今晚來不來' }))
    waitSys(s, 60)
    const loaded = saveAndLoad(s)
    expect(loaded.state.modules.phone).toEqual(s.state.modules.phone)
    eachBranchReplays(s)
  })
})

describe('AI-62：在別的 App 裡聊過的人（沒交換聯絡方式）也回得了', () => {
  const remote = (id: string) => ({ characters: [{ id, role: 'remote' }], narrativeLine: '對方在招聘 App 找主角', facts: [], commands: [] })

  it('紀要裡隔空聊過：打字回得出去，順便加進聯絡人；沒聊過的照舊擋', async () => {
    const { s, next } = stage({ contacts: [ZHOU] })
    expect(run(s, cmd('intent', 'send_message', { with: XU, text: '我再考慮看看' })).rejected.join()).toContain('聯絡方式')
    next.extraction = remote(XU)
    await runTurn(s, '看看招聘 App 的訊息')
    next.intent = [{ type: 'send_message', params: { with: XU, text: '我再考慮看看' } }]
    next.extraction = {}
    const r = await runTurn(s, '回她說我再考慮看看')
    expect(r.rejected).toEqual([])
    expect(chat(s).at(-1)).toMatchObject({ with: XU, me: true, text: '我再考慮看看' })
    expect(q(s, 'phone.contacts')).toContain(XU)
    eachBranchReplays(s)
  })

  it('意圖解析看得到隔空聊過、還沒加聯絡人的人；加了之後歸在聯絡人', async () => {
    const { s, next, fake } = stage({ contacts: [ZHOU] })
    const intent = () => fake.calls.filter((c) => c.task === 'intent').at(-1)!.user
    await runTurn(s, '走走')
    expect(intent()).not.toContain('還沒加聯絡人')
    next.extraction = remote(XU)
    await runTurn(s, '看看招聘 App 的訊息')
    await runTurn(s, '走走')
    expect(intent()).toContain('在別的地方傳訊聊過的（例：招聘 App 的站內訊息）：許曼青。')
    expect(run(s, cmd('ui', 'send_message', { with: XU, text: '好' })).rejected).toEqual([])
    await runTurn(s, '走走')
    expect(intent()).not.toContain('還沒加聯絡人')
  })

  it('只是當面見過、被提到過的不算', async () => {
    const { s, next } = stage({ contacts: [ZHOU] })
    next.extraction = { ...remote(XU), characters: [{ id: XU, role: 'mentioned' }] }
    await runTurn(s, '聽人提起她')
    expect(run(s, cmd('intent', 'send_message', { with: XU, text: '嗨' })).rejected.join()).toContain('聯絡方式')
  })
})
