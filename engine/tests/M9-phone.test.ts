// M9-phone 的驗收測試（dev/work/M9-phone.md；11 章 §2；ADR 0052；INV-104）。用魔都迷途的世界包與全部的題材模組、假的 AI。
// 電梯偶遇與主動傳訊息的機率改成 0（結果固定）。型別上用 any 存取面板與模組狀態。

import { describe, expect, it } from 'vitest'
import { MINUTES_PER_DAY } from '../src/kernel'
import type { AppAt } from '../src/kernel/device'
import { runInstant } from '../src/pipeline/changes'
import { runCrowd } from '../src/pipeline/crowd'
import { appView, contactView, deviceTab, deviceViews, whereIs } from '../src/pipeline/device'
import { availablePanels, personTabs, runStaged, statusTabs } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { presentNpcIds } from '../src/pipeline/context'
import { collectMemory, memoryQuery } from '../src/pipeline/memory'
import { createSession, moduleCtx, type Session } from '../src/pipeline/session'
import { saveGame, switchBranch } from '../src/pipeline/timeline'
import { regenerateTurn, rejudgeTurn, rewindTurn, runTurn, swipeState, switchVersion, turnVersions } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = MINUTES_PER_DAY
/** 訊息 App 在桌面上的 id */
const MSG = 'phone.messages:main'
const ZHOU = 'roommate_zhou'
const KEN = 'bartender_ken'
const XU = 'resident_xu'

type Patch = (w: any) => void
const quiet: Patch = (w) => {
  const enc = structuredClone(w.modules.encounters)
  for (const t of enc.tables) t.chance = 0
  const phone = structuredClone(w.modules.phone)
  phone.proactive = { ...phone.proactive, perDay: 0 }
  for (const p of Object.values<any>(phone.people ?? {})) delete p.perDay
  w.modules = { ...w.modules, encounters: enc, phone }
}
const contacts = (...ids: string[]): Patch => (w) => {
  w.start.modules = { ...w.start.modules, phone: { ...w.start.modules.phone, contacts: ids } }
}
const bank = (amount: number): Patch => (w) => {
  const eco = w.start.modules.economy
  w.start.modules = { ...w.start.modules, economy: { ...eco, accounts: eco.accounts.map((a: any) => (a.id === 'bank' ? { ...a, balance: amount } : a)) } }
}
const without = (...ids: string[]) => lustincity.modules.filter((m) => !ids.includes(m.id))

function stage(o: { patches?: Patch[]; modules?: typeof lustincity.modules } = {}) {
  const next = { intent: [] as unknown[], narration: '她照自己的步調過了這段時間。', reply: '{"text":"好啊，那週六見！"}\n{"text":"我想吃火鍋。"}', extraction: {} as Record<string, unknown> }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    for (const p of [quiet, ...(o.patches ?? [])]) p(x)
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      // 寫對方訊息的那一次呼叫也用正文的模型（ADR 0062），靠角色說明認得
      narration: (req) => (req.system.includes('用手機傳給主角的訊息') ? next.reply : next.narration),
      extraction: () => JSON.stringify(next.extraction),
    },
    o.modules ?? lustincity.modules,
    { world },
  )
  return { s, fake, next }
}

let n = 0
const cmd = (source: string, type: string, params: Record<string, unknown>) => any({ id: `${source}.${type}.${++n}`, type, params, source, tier: source === 'ui' ? 1 : 2 })
const run = (s: Session, type: string, params: Record<string, unknown>, source = 'extraction') => {
  const r = resolveCommands(s, [cmd(source, type, params)], { ambient: false })
  expect(any(r).rejected ?? [], type).toEqual([])
  return r
}
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const wait = (s: Session, minutes: number) => run(s, 'wait', { minutes }, 'system')

/** 訊息 App 的一頁 */
const messages = (s: Session, at: AppAt = {}) => any(appView(s, 'phone.messages', at))
const list = (s: Session) => messages(s).blocks[0]
const chat = (s: Session, id = ZHOU) => messages(s, { page: 'chat', id }).blocks.find((b: any) => b.kind === 'chat')
/** 對話頁的輸入框送出（App 動作，不跑一輪） */
const send = (s: Session, text: string, id = ZHOU) => {
  const b = chat(s, id).send
  expect(runInstant(s, { type: b.command, params: { ...b.params, [b.param]: text } })).toEqual({ ok: true })
}
/** 打開對話頁：請對方說話 */
const open = (s: Session, id = ZHOU) => {
  const { crowd, params } = chat(s, id).more
  return runCrowd(s, crowd, params)
}
/** 對話頁上的每一則（自己的前面加「我：」） */
const texts = (s: Session, id = ZHOU): string[] => chat(s, id).rounds.flatMap((r: any) => [...(r.me ? [`我：${r.me}`] : []), ...r.lines.map((l: any) => l.text)])
const phone = (s: Session) => any(deviceViews(s).find((d) => d.tab.id === 'phone'))
const app = (s: Session, id: string) => phone(s).apps.find((a: any) => a.id === id)
const rowsOf = (sections: any[]) => sections.flatMap((x) => x.rows)
const people = (s: Session) => rowsOf(any(deviceTab(s, 'social')).panels.find((p: any) => p.id === 'relations.people').sections)
const agenda = (s: Session) => any(deviceTab(s, 'calendar')).panels.find((p: any) => p.id === 'calendar.list')
const notices = (s: Session, prefix: string) => phone(s).notices.filter((x: any) => x.id.startsWith(prefix))

describe('訊息的 App 畫面', () => {
  it('主角傳一句、對方回兩行 → 一段裡自己一個氣泡、對方兩個；送出與打開都不跑一輪', async () => {
    const { s } = stage()
    expect(chat(s).send).toMatchObject({ run: 'app', command: 'send_message', params: { with: ZHOU }, param: 'text' })
    expect(chat(s).rounds).toEqual([])
    send(s, '週六一起吃飯？')
    await open(s)
    expect(chat(s)).toMatchObject({ kind: 'chat', with: ZHOU })
    expect(chat(s).rounds).toEqual([
      expect.objectContaining({ at: expect.any(String), me: '週六一起吃飯？', lines: [{ who: 'them', text: '好啊，那週六見！' }, { who: 'them', text: '我想吃火鍋。' }] }),
    ])
    expect(messages(s, { page: 'chat', id: ZHOU })).toMatchObject({ at: { page: 'chat', id: ZHOU }, title: '周以寧', back: {} })
    expect(s.state.turn).toBe(0)
  })

  it('玩家改名之後，以前的往來照樣是氣泡', async () => {
    const { s } = stage()
    send(s, '週六一起吃飯？')
    await open(s)
    expect(runInstant(s, { type: 'edit_person', params: { npcId: ZHOU, name: '周寧' } }).ok).toBe(true)
    expect(messages(s, { page: 'chat', id: ZHOU }).title).toBe('周寧')
    expect(chat(s).rounds[0].lines.map((l: any) => l.who)).toEqual(['them', 'them'])
  })

  it('有未讀：列表寫「傳來訊息」與則數，不露出理由；打開對話才寫內容；看過就沒有角標', async () => {
    const { s, next } = stage()
    run(s, 'npc_message', { from: ZHOU, reason: '問她房租什麼時候繳' })
    run(s, 'npc_message', { from: ZHOU, reason: '說她的包裹到了' })
    expect(list(s).rows[0]).toMatchObject({ id: ZHOU, title: '周以寧', face: ZHOU, text: '傳來訊息', badge: 2, open: { page: 'chat', id: ZHOU } })
    const seen = JSON.stringify([deviceViews(s), messages(s), messages(s, { page: 'chat', id: ZHOU })])
    for (const secret of ['房租什麼時候繳', '包裹到了']) expect(seen).not.toContain(secret)
    expect(app(s, MSG).badge).toBe(2)
    next.reply = '{"text":"房租記得這兩天轉我。"}\n{"text":"你的包裹我拿進來了。"}'
    await open(s)
    expect(texts(s)).toEqual(['房租記得這兩天轉我。', '你的包裹我拿進來了。'])
    expect(chat(s)).not.toHaveProperty('more')
    expect(app(s, MSG)).not.toHaveProperty('badge')
    expect(list(s).rows[0]).toMatchObject({ text: '你的包裹我拿進來了。' })
  })

  it('列表：最後一句（自己的前面加「你：」）、時間；順序照有未讀 → 最近往來 → 聯絡人；沒有聯絡人時一句話，App 還在', () => {
    const { s } = stage({ patches: [contacts(ZHOU, KEN, XU)] })
    expect(list(s).rows.map((r: any) => r.id)).toEqual([ZHOU, KEN, XU])
    send(s, '晚上有開嗎？', KEN)
    expect(list(s).rows.map((r: any) => r.id)).toEqual([KEN, ZHOU, XU])
    expect(list(s).rows[0]).toMatchObject({ text: '你：晚上有開嗎？', side: expect.any(String) })
    run(s, 'npc_message', { from: XU, reason: '約她喝茶' })
    expect(list(s).rows.map((r: any) => r.id)).toEqual([XU, KEN, ZHOU])

    const { s: lonely } = stage({ patches: [contacts()] })
    expect(app(lonely, MSG)).toBeDefined()
    expect(messages(lonely).blocks).toEqual([{ kind: 'text', text: '還沒有聯絡人' }])
  })

  it('寫進故事之後、存讀檔、倒回，對話頁都對', async () => {
    const { s } = stage()
    send(s, '週六一起吃飯？')
    await open(s)
    const before = texts(s)
    await runTurn(s, '去樓下走走')
    expect(texts(s)).toEqual(before)
    expect(messages(saveAndLoad(s), { page: 'chat', id: ZHOU })).toEqual(messages(s, { page: 'chat', id: ZHOU }))
    rewindTurn(s)
    expect(texts(s)).toEqual(before)
    eachBranchReplays(s)
  })

  // 登錄 feed 之後訊息 App 多一個朋友圈，底下有兩個分頁，位置寫得出是哪一頁（home＝列表）
  it('玩家移除的人不在列表、對話打不開；不認得的位置回到列表', () => {
    const { s } = stage({ patches: [contacts(ZHOU, KEN)] })
    send(s, '週六一起吃飯？')
    expect(runInstant(s, { type: 'remove_person', params: { npcId: ZHOU } }).ok).toBe(true)
    expect(list(s).rows.map((r: any) => r.id)).toEqual([KEN])
    for (const at of [{ page: 'chat', id: ZHOU }, { page: 'chat', id: 'nobody' }, { page: 'nope' }, { page: 'chat' }]) expect(messages(s, at).at, JSON.stringify(at)).toEqual({ page: 'home' })
  })
})

describe('收回、換個回覆：那一批順手寫掉的未讀放回去', () => {
  const REPLY = '{"text":"房租記得轉我。"}\n{"text":"快到了喔？"}'
  /** 對方先傳了、主角沒看就回一句，打開時未讀的和回覆一起寫 */
  async function answered() {
    const t = stage()
    run(t.s, 'npc_message', { from: ZHOU, reason: '問她房租什麼時候繳' })
    send(t.s, '快到了')
    t.next.reply = REPLY
    await open(t.s)
    expect(q(t.s, 'phone.unread', ZHOU)).toBe(0)
    return t
  }
  const undo = (s: Session, keep?: boolean) => {
    const b = chat(s).rounds.at(-1).buttons.find((x: any) => !!x.params.keep === !!keep)
    expect(runInstant(s, { type: b.command, params: b.params })).toEqual({ ok: true })
  }
  const unread = (s: Session) => q(s, 'phone.unread', ZHOU)
  const BOTH = ['我：快到了', '房租記得轉我。', '快到了喔？']

  it('換個回覆：未讀回來，再請一次時理由還在；收回：連自己那一句拿掉，未讀一樣回來', async () => {
    const { s, fake } = await answered()
    undo(s, true)
    expect(texts(s)).toEqual(['我：快到了'])
    expect([unread(s), app(s, MSG).badge]).toEqual([1, 1])
    await open(s)
    expect(fake.calls.at(-1)!.user).toContain('問她房租什麼時候繳')
    expect([texts(s), unread(s)]).toEqual([BOTH, 0])
    undo(s)
    expect([texts(s), unread(s)]).toEqual([[], 1])
    // 主角那一句收回了：只寫未讀的那一則
    await open(s)
    expect(fake.calls.at(-1)!.user).toContain('問她房租什麼時候繳')
    expect([texts(s), unread(s)]).toEqual([['房租記得轉我。'], 0])
    eachBranchReplays(s)
  })

  it('寫到一半停下：只有寫出來的算看過，其餘留著未讀；寫完的併成一則也全部算看過', async () => {
    const three = () => {
      const t = stage()
      for (const reason of ['問她房租什麼時候繳', '說她的包裹到了', '問她在哪']) run(t.s, 'npc_message', { from: ZHOU, reason })
      return t
    }
    const { s, next, fake } = three()
    next.reply = '{"text":"房租記得這兩天轉我喔。"}\n{"text":"你的包裹我拿進來放著了。"}\n{"text":"你現在人在哪裡啊？"}'
    const stop = new AbortController()
    const { crowd, params } = chat(s).more
    await runCrowd(s, crowd, params, { signal: stop.signal, onItem: () => queueMicrotask(() => stop.abort()) })
    const written = texts(s).length
    expect([written > 0, written < 3]).toEqual([true, true])
    expect(unread(s)).toBe(3 - written)
    await open(s)
    expect(fake.calls.at(-1)!.user).toContain('問她在哪')
    expect(unread(s)).toBe(0)
    eachBranchReplays(s)

    const merged = three()
    merged.next.reply = '{"text":"房租、包裹的事晚點說，你在哪？"}'
    await open(merged.s)
    expect([texts(merged.s).length, unread(merged.s)]).toEqual([1, 0])
  })

  it('回覆寫到一半時收回、又傳一句、倒回、切換版本：那一批不存，下次打開再請', async () => {
    const replies = (s: Session) => any(s.state.modules.phone).chat?.filter((b: any) => !b.me) ?? []
    for (const how of ['收回', '又傳一句', '倒回', '切換版本']) {
      const { s } = stage()
      await runTurn(s, '起床')
      const first = turnVersions(s).find((v) => v.current)!.versionId
      await rejudgeTurn(s) // 重新判定的兩個版本各走各的；重生成的兩版共用之後傳的訊息
      send(s, '打錯了')
      const origin = s.state.branchId
      const writing = open(s)
      if (how === '收回') undo(s)
      if (how === '又傳一句') send(s, '不對，晚一點')
      if (how === '倒回') rewindTurn(s)
      if (how === '切換版本') switchVersion(s, first)
      await writing
      expect(replies(s), how).toEqual([])
      if (how === '又傳一句') expect(chat(s).more, how).toBeDefined()
      if (how === '倒回' || how === '切換版本') {
        switchBranch(s, origin)
        expect([texts(s), replies(s)], how).toEqual([['我：打錯了'], []])
      }
      eachBranchReplays(s)
    }
  })

  it('倒回之後收回：只算在新的那條線上；切回原本的，回覆與未讀照舊；存讀檔一樣', async () => {
    const { s } = await answered()
    await runTurn(s, '去樓下走走')
    const origin = s.state.branchId
    rewindTurn(s)
    undo(s)
    expect([texts(s), unread(s)]).toEqual([[], 1])
    const fork = s.state.branchId
    expect(unread(saveAndLoad(s))).toBe(1)
    switchBranch(s, origin)
    expect([texts(s), unread(s)]).toEqual([BOTH, 0])
    switchBranch(s, fork)
    expect([texts(s), unread(s)]).toEqual([[], 1])
    eachBranchReplays(s)
  })

  it('換個回覆之後重生成、切換版本：未讀只回來一次，不多不少', async () => {
    const { s } = stage()
    await runTurn(s, '起床')
    run(s, 'npc_message', { from: ZHOU, reason: '問她房租什麼時候繳' })
    send(s, '快到了')
    await open(s)
    undo(s, true)
    await runTurn(s, '去樓下走走')
    const first = turnVersions(s).find((v) => v.current)!.versionId
    await regenerateTurn(s)
    expect([texts(s), unread(s)]).toEqual([['我：快到了'], 1])
    switchVersion(s, first)
    expect([texts(s), unread(s)]).toEqual([['我：快到了'], 1])
    expect(any(s.state.modules.phone).inbox).toHaveLength(1)
    eachBranchReplays(s)
  })
})

describe('訊息 App 的名稱與樣子（world.modules.phone.app）', () => {
  const plain: Patch = (w) => {
    const { app: _app, ...phone } = w.modules.phone
    w.modules = { ...w.modules, phone }
  }

  it('世界包取的名稱與底色：桌面圖示、App 頁、人物對話框的頁', async () => {
    const { s } = stage()
    expect(app(s, MSG)).toMatchObject({ title: '微信', accent: '#07c160', icon: 'message', group: 'dock' })
    expect(messages(s)).toMatchObject({ title: '微信', accent: '#07c160' })
    send(s, '週六一起吃飯？')
    expect(messages(s, { page: 'chat', id: ZHOU })).toMatchObject({ title: '周以寧', accent: '#07c160' })
    expect(availablePanels(s, 'person', ZHOU).find((p) => p.id === 'phone.thread')!.title).toBe('微信')
    expect(whereIs(s, 'phone.messages')).toEqual({ device: 'phone', app: MSG })
  })

  it('沒寫：叫「訊息」、沒有底色，提示詞照舊寫「手機」；寫了：提示詞用那個名稱', async () => {
    const play = async (patches: Patch[]) => {
      const { s, fake } = stage({ patches: [contacts(ZHOU, KEN), ...patches] })
      send(s, '週六一起吃飯？')
      run(s, 'npc_message', { from: KEN, reason: '問她在哪' })
      await runTurn(s, '去樓下走走')
      return { s, text: fake.calls.map((c) => `${c.system}\n${c.user}`).join('\n') }
    }
    const before = await play([plain])
    expect(app(before.s, MSG)).toMatchObject({ title: '訊息' })
    expect(app(before.s, MSG)).not.toHaveProperty('accent')
    expect(messages(before.s)).not.toHaveProperty('accent')
    for (const line of ['手機的聯絡人：', '手機：阿Ken傳來 1 則訊息還沒看', '主角這一輪用手機傳過這些訊息']) expect(before.text, line).toContain(line)
    // 別的地方本來就有「微信」（例：帳戶名），只看和訊息有關的這幾句
    for (const line of ['微信的聯絡人：', '微信：阿Ken傳來', '用微信傳']) expect(before.text, line).not.toContain(line)

    const after = await play([])
    for (const line of ['微信的聯絡人：', '微信：阿Ken傳來 1 則訊息還沒看', '主角這一輪用微信傳過這些訊息']) expect(after.text, line).toContain(line)
    for (const line of ['手機的聯絡人：', '手機：阿Ken傳來', '用手機傳過']) expect(after.text, line).not.toContain(line)
  })

  it('寫錯的欄位照預設，資料檢查列出來', () => {
    const { s } = stage({ patches: [(w) => void (w.modules = { ...w.modules, phone: { ...w.modules.phone, app: { title: ' ', icon: 3, accent: 'green' } } })] })
    expect(app(s, MSG)).toMatchObject({ title: '訊息', icon: 'message' })
    expect(app(s, MSG)).not.toHaveProperty('accent')
    const problems = JSON.stringify(s.kernel.dataProblems(s.world))
    for (const field of ['app.title', 'app.icon', 'app.accent']) expect(problems, field).toContain(field)
  })
})

describe('通訊錄與聯絡人頁', () => {
  it('認識的人都列（沒有關係資料的也列），主角不在；點一列看那個人；移除過的不列', () => {
    const { s } = stage()
    run(s, 'create_npc', { name: '陳店長', age: 35, description: '街角咖啡店的店長。三十多歲。' })
    const id = Object.keys(s.state.npcs).find((x) => s.state.npcs[x]!.name === '陳店長')!
    const rows = people(s)
    expect(rows.map((r) => r.person).sort()).toEqual([id, ZHOU].sort())
    expect(rows.every((r) => r.id === r.person)).toBe(true)
    expect(rows.find((r) => r.person === ZHOU)).toMatchObject({ label: '周以寧', text: '好感 20｜信任 15', sub: '把你當成好相處的室友，但不太過問你的事' })
    const chen = rows.find((r) => r.person === id)!
    expect(chen).toMatchObject({ label: '陳店長', sub: '街角咖啡店的店長' })
    expect(chen).not.toHaveProperty('text')
    expect(runInstant(s, { type: 'remove_person', params: { npcId: id } }).ok).toBe(true)
    expect(people(s).map((r) => r.person)).toEqual([ZHOU])
  })

  it('側欄「人際」的群組點開是通訊錄（同一頁時群組不重複列）', () => {
    const { s } = stage()
    expect(whereIs(s, 'relations')).toEqual({ device: 'phone', app: 'tab:social' })
    expect(any(deviceTab(s, 'social')).groups).toEqual([])
  })

  it('聯絡人頁：關係、傳訊息的按鈕；沒有身體那些面板；人物對話框照舊（頁籤叫「人際」、有訊息）', () => {
    const { s } = stage()
    send(s, '週六一起吃飯？')
    const c = any(contactView(s, ZHOU))
    expect(c.panels.map((p: any) => p.id)).toEqual(['relations.person'])
    expect(c.buttons).toEqual([expect.objectContaining({ id: 'phone.thread', label: '傳訊息', app: MSG, to: { page: 'chat', id: ZHOU } })])
    expect(personTabs(s, ZHOU).map((t) => t.tab.title)).toEqual(expect.arrayContaining(['人際', '手機']))
    expect(personTabs(s, ZHOU).flatMap((t) => t.panels.map((p) => p.id))).toEqual(expect.arrayContaining(['relations.person', 'phone.thread']))
  })
})

describe('行事曆', () => {
  it('今天起十四天，一天一節，一列一項；沒有事的日子不列；第十五天不列；全空時一句話', () => {
    const { s } = stage()
    expect(rowsOf(agenda(s).sections)).toEqual([expect.objectContaining({ text: '這兩週沒有排事情' })])
    run(s, 'add_calendar_entry', { title: '和周以寧吃火鍋', day: 3, time: '19:00', location: 'fsic_1f' })
    run(s, 'add_calendar_entry', { title: '第十四天', day: 14, time: '10:00' })
    run(s, 'add_calendar_entry', { title: '第十五天', day: 15, time: '10:00' })
    const sections = agenda(s).sections
    expect(sections).toHaveLength(2)
    expect(sections[0].title).toContain(q(s, 'core.calendar.date', 2 * DAY).weekdayName)
    expect(sections[0].rows).toHaveLength(1)
    expect(sections[0].rows[0].label).toContain('19:00')
    expect(sections[0].rows[0].text).toBe('和周以寧吃火鍋')
    expect(JSON.stringify(sections[0].rows[0])).toContain(q(s, 'core.space.name', 'fsic_1f') ?? '四季')
    expect(rowsOf(sections).map((r) => r.text)).toEqual(['和周以寧吃火鍋', '第十四天'])
    expect(whereIs(s, 'calendar')).toEqual({ device: 'phone', app: 'tab:calendar' })
  })

  it('衝突的標出來；自己的約定可以取消（排進下一輪）；模組排的沒有取消', async () => {
    const { s } = stage()
    run(s, 'add_calendar_entry', { title: '看牙醫', day: 2, time: '10:00', minutes: 60 })
    run(s, 'add_calendar_entry', { title: '和阿Ken喝咖啡', day: 2, time: '10:30', minutes: 60 })
    const rows = rowsOf(agenda(s).sections)
    expect(rows.map((r) => r.tags)).toEqual([['時間衝突'], ['時間衝突']])
    const button = rows[0].buttons[0]
    expect(button).toMatchObject({ label: '取消', command: { type: 'cancel_calendar_entry' } })
    expect(button.disabled).toBeUndefined()
    const r = await runStaged(s, '', [{ label: '取消', command: button.command }])
    expect(r.rejected).toEqual([])
    expect(rowsOf(agenda(s).sections).map((x) => x.text)).toEqual(['和阿Ken喝咖啡'])
    expect(rowsOf(agenda(s).sections)[0]).not.toHaveProperty('tags')

    const { s: t } = stage()
    // 帳單的提醒是 economy 排的（有 owner）
    wait(t, 12 * DAY)
    const owned = rowsOf(agenda(t).sections).filter((x) => String(x.text).includes('扣款'))
    expect(owned.length).toBeGreaterThan(0)
    for (const x of owned) expect(x).not.toHaveProperty('buttons')
  })
})

describe('通知與角標', () => {
  it('訊息：一個人一則，寫幾則，點了到那個對話；又傳一則是新的通知；看過就沒了；存讀檔一樣', async () => {
    const { s } = stage({ patches: [contacts(ZHOU, KEN)] })
    expect(phone(s).notices).toEqual([])
    run(s, 'npc_message', { from: ZHOU, reason: '問她在哪' })
    const [one] = notices(s, 'msg:')
    expect(one).toMatchObject({ app: MSG, title: '周以寧', text: '傳來 1 則訊息', at: s.state.time, to: { page: 'chat', id: ZHOU } })
    run(s, 'npc_message', { from: ZHOU, reason: '說她先睡了' })
    run(s, 'npc_message', { from: KEN, reason: '說有新酒' })
    expect(notices(s, 'msg:')).toHaveLength(2)
    const two = notices(s, 'msg:').find((x: any) => x.title === '周以寧')
    expect(two).toMatchObject({ text: '傳來 2 則訊息' })
    expect(two.id).not.toBe(one.id)
    expect(deviceViews(saveAndLoad(s))).toEqual(deviceViews(s))
    await open(s)
    expect(notices(s, 'msg:').map((x: any) => x.title)).toEqual(['阿Ken'])
  })

  it('帳單：三天內要扣、餘額不夠的固定支出；逾期的帳單；補了錢或付清就沒了；銀行的角標是筆數', async () => {
    const { s } = stage({ patches: [bank(100)] })
    const money = () => phone(s).notices.filter((x: any) => x.app === 'tab:money')
    expect(money()).toEqual([])
    // 水電網路通訊：每月 15 號從銀行卡扣 400。走到扣款前兩天
    const due = q(s, 'economy.nextBill') // 先確認測試的前提：最近一筆就是它
    expect(due).toMatchObject({ name: '水電網路通訊', amount: 400 })
    wait(s, due.due - 2 * DAY - s.state.time)
    expect(money()).toHaveLength(1)
    expect(money()[0]).toMatchObject({ title: '水電網路通訊' })
    expect(money()[0].text).toMatch(/400.*餘額不夠/)
    expect(app(s, 'tab:money').badge).toBe(1)
    const id = money()[0].id
    wait(s, 60)
    expect(money()[0].id).toBe(id)

    wait(s, 2 * DAY)
    expect(q(s, 'economy.bills')).toHaveLength(1)
    expect(money()).toHaveLength(1)
    expect(money()[0].id).not.toBe(id)
    expect(app(s, 'tab:money').badge).toBe(1)
    run(s, 'earn', { amount: 5000, what: '借來的', account: 'bank' })
    await runTurn(s, '', { commands: [{ type: 'pay_bill', params: { bill: q(s, 'economy.bills')[0].id } }] })
    expect(money()).toEqual([])
    expect(app(s, 'tab:money')).not.toHaveProperty('badge')
  })

  it('同一帳戶照到期順序累計：各自付得起、合起來付不起時，只通知輪到付不起的那一筆', () => {
    // 房租改成和水電同一天扣（清單裡房租在前）
    const sameDay: Patch = (w) => {
      const eco = w.start.modules.economy
      w.start.modules = { ...w.start.modules, economy: { ...eco, expenses: eco.expenses.map((e: any) => (e.id === 'rent' ? { ...e, dueDay: 15 } : e)) } }
    }
    const { s } = stage({ patches: [bank(2700), sameDay] })
    const money = () => phone(s).notices.filter((x: any) => x.app === 'tab:money')
    wait(s, q(s, 'economy.nextBill').due - DAY - s.state.time)
    expect(money().map((x: any) => x.title)).toEqual(['水電網路通訊'])
    expect(app(s, 'tab:money').badge).toBe(1)
    // 這時銀行卡剩下的錢單看任何一筆都夠
    expect(q(s, 'economy.balance', 'bank')).toBe(2500)
    run(s, 'earn', { amount: 400, what: '借來的', account: 'bank' })
    expect(money()).toEqual([])
  })

  it('錢夠的固定支出不通知', () => {
    const { s } = stage({ patches: [bank(50000)] })
    wait(s, q(s, 'economy.nextBill').due - DAY - s.state.time)
    expect(phone(s).notices.filter((x: any) => x.app === 'tab:money')).toEqual([])
  })

  it('行事曆：兩小時內開始的約定；開始了就沒有', () => {
    const { s } = stage()
    run(s, 'add_calendar_entry', { title: '和周以寧吃火鍋', day: 1, time: '14:00', location: 'fsic_1f' })
    const mine = () => phone(s).notices.filter((x: any) => x.app === 'tab:calendar')
    wait(s, 14 * 60 - 121 - s.state.time)
    expect(mine()).toEqual([])
    wait(s, 1)
    expect(mine()).toEqual([expect.objectContaining({ title: '和周以寧吃火鍋' })])
    expect(mine()[0].text).toContain('14:00')
    wait(s, 120)
    expect(mine()).toEqual([])
  })

  it('合約：等主角回覆的邀約是角標', () => {
    const { s } = stage()
    expect(app(s, 'tab:contracts')).not.toHaveProperty('badge')
    s.state.modules.contract = { ...any(s.state.modules.contract), offers: [{ id: 'o1', template: 'x', kind: 'job', title: '試用約', party: 'x', partyName: '某公司', clauses: [], expires: s.state.time + DAY, at: s.state.time }] }
    expect(app(s, 'tab:contracts').badge).toBe(1)
  })
})

describe('不在手上', () => {
  it('有標籤擋著傳訊息時：訊息與網購灰掉並寫理由，其他照看；標籤消失就恢復', () => {
    const { s } = stage()
    run(s, 'npc_message', { from: ZHOU, reason: '問她在哪' })
    run(s, 'add_status_tag', { name: '拘留中', hours: 24, blocks: ['send_message'] })
    const why = '拘留中，手機不在身上'
    expect(phone(s).off).toBe(why)
    expect(app(s, MSG).off).toBe(why)
    expect(app(s, 'shop.online').off).toBe(why)
    for (const a of phone(s).apps.filter((x: any) => x.id.startsWith('tab:'))) expect(a, a.id).not.toHaveProperty('off')
    expect(appView(s, 'phone.messages')).toBeNull()
    expect(contactView(s, ZHOU)!.buttons[0]!.disabled).toBe(why)
    run(s, 'remove_status_tag', { tag: '拘留中' })
    expect(phone(s)).not.toHaveProperty('off')
    expect(app(s, MSG)).not.toHaveProperty('off')
    expect(messages(s)).not.toBeNull()
  })

  it('擋的是別的行動時手機照用；沒有載入 body 時永遠在手上', () => {
    const { s } = stage()
    run(s, 'add_status_tag', { name: '扭到腳', hours: 24, blocks: ['exercise'] })
    expect(phone(s)).not.toHaveProperty('off')
    // 相依 body 的模組也要拿掉：只留手機與它需要的
    const { s: bare } = stage({ modules: lustincity.modules.filter((m) => ['economy', 'relations', 'phone'].includes(m.id)) })
    expect(phone(bare)).not.toHaveProperty('off')
  })
})

describe('分頁設定', () => {
  it('側欄只剩角色狀態、衣著、物品、經歷；手機有訊息、網購與搬進來的 App；沒有內容的（工作、課程）沒有圖示', () => {
    const { s } = stage()
    expect(s.kernel.dataProblems(s.world)).toEqual([])
    expect(statusTabs(s).map((t) => t.tab.id)).toEqual(['condition', 'clothing', 'items', 'history'])
    expect(phone(s).apps.map((a: any) => [a.id, a.title, a.group])).toEqual([
      [MSG, '微信', 'dock'],
      ['tab:social', '通訊錄', '生活'],
      ['shop.online', '網購', 'dock'],
      ['photos.album', '相簿', 'dock'],
      ['tab:contracts', '合約', '生活'],
      ['tab:money', '銀行', '生活'],
      // M9a：開局就裝好的平台各一個圖示
      ['platform.app:xiaohongshu', '小紅書', '平台'],
      ['platform.app:douyin', '抖音', '平台'],
      ['platform.app:bilibili', 'B站', '平台'],
      ['tab:calendar', '行事曆', '生活'],
      ['platform.store', '應用商店', 'dock'],
    ])
    // 錢那一行留在側欄，點標題打開銀行
    const economy = statusTabs(s).find((t) => t.tab.id === 'condition')!.groups.find((g) => g.id === 'economy')!
    expect(economy.panel).toBe('economy.finance')
    expect(whereIs(s, 'economy.finance')).toEqual({ device: 'phone', app: 'tab:money' })
    // 手機裡的面板不放工具列
    for (const p of availablePanels(s)) if (whereIs(s, p.id)) expect(p.toolbar, p.id).toBe(false)
  })

  it('學生：課程自己一個 App，工作不出現', () => {
    const { s } = stage({ patches: [(w) => void (w.start.modules = { ...w.start.modules, courses: { school: { id: 'huhai', note: '廣告系大三' } } })] })
    expect(app(s, 'tab:courses')).toMatchObject({ title: '課程', group: '生活' })
    expect(app(s, 'tab:work')).toBeUndefined()
    expect(any(deviceTab(s, 'courses')).panels.map((p: any) => p.id)).toEqual(['courses.cards'])
  })

  it('搬進來的 App 的面板和原本分頁裡的一字不差', () => {
    const before = stage({ patches: [(w) => void (w.tabs = { defs: [], assign: {} })] }).s
    const after = stage().s
    const old = Object.fromEntries(statusTabs(before).map((t) => [t.tab.id, t]))
    for (const [tab, id] of [['contracts', 'contract.list'], ['money', 'economy.finance'], ['social', 'relations.people']] as const) {
      const p = any(deviceTab(after, tab)).panels.find((x: any) => x.id === id)
      const o = any(old[tab]).panels.find((x: any) => x.id === id)
      expect(p.sections, id).toEqual(o.sections)
      expect(p.title, id).toBe(o.title)
    }
  })

  it('不載入 phone：六個分頁全部留在側欄，沒有裝置，資料沒有問題', () => {
    // 相簿、平台、動態自己也宣告「手機」這個分頁，要一起拿掉才沒有裝置
    const { s } = stage({ modules: without('phone', 'shop', 'photos', 'platform', 'feed', 'livestream') })
    expect(deviceViews(s)).toEqual([])
    expect(s.kernel.dataProblems(s.world, lustincity.modules)).toEqual([])
    const ids = statusTabs(s).map((t) => t.tab.id)
    for (const id of ['social', 'contracts', 'money', 'calendar']) expect(ids, id).toContain(id)
    expect(availablePanels(s).find((p) => p.id === 'economy.finance')).toMatchObject({ tab: 'money' })
  })

  it('INV-104：有沒有這份分頁設定，三種提示詞與存檔一字不差', async () => {
    const play = async (plain: boolean) => {
      n = 0 // 指令的 id 從頭編，兩次才比得起來
      const { s, fake, next } = stage({ patches: plain ? [(w) => void delete w.tabs] : [] })
      next.intent = [{ type: 'add_calendar_entry', params: { title: '和周以寧吃火鍋', day: '週六', time: '19:00' } }]
      run(s, 'npc_message', { from: ZHOU, reason: '問她在哪' })
      send(s, '週六一起吃飯？')
      await open(s)
      await runTurn(s, '把手機收起來，去樓下走走')
      return { calls: fake.calls.map((c) => [c.task, c.system, c.user]), save: { ...saveGame(s), savedAt: undefined } }
    }
    const [a, b] = [await play(false), await play(true)]
    expect(a.calls).toEqual(b.calls)
    expect(JSON.parse(JSON.stringify(a.save))).toEqual(JSON.parse(JSON.stringify(b.save)))
  })
})

describe('審查 2026-12-23 的低等級問題', () => {
  it('一次超過 80 則：沒給 AI 看的不算寫過，下一輪再寫', async () => {
    const { s, fake } = stage()
    for (let i = 1; i <= 82; i++) send(s, `第${i}句`)
    const untold = () => any(s.state.modules.phone).chat.filter((b: any) => b.told === undefined).length
    const seen = (task: string) => fake.calls.filter((c) => c.task === task).at(-1)!.user
    await runTurn(s, '走走')
    expect(untold()).toBe(2)
    for (const task of ['intent', 'narration', 'extraction']) expect([seen(task).includes('第80句'), seen(task).includes('第81句')], task).toEqual([true, false])
    await runTurn(s, '走走')
    expect(untold()).toBe(0)
    expect(seen('narration')).toContain('第82句')
  })

  it('記憶超過 600 字時留最新的', async () => {
    const { s, next } = stage()
    next.reply = `{"text":"${'好'.repeat(100)}"}`
    for (let i = 1; i <= 6; i++) {
      send(s, `第${i}句${'話'.repeat(100)}`)
      await open(s)
    }
    await runTurn(s, '走走')
    await runTurn(s, '走走')
    const m = collectMemory(s, memoryQuery(s, 'narration', { text: '周以寧' })).items.find((x) => x.id.startsWith('phone:'))!
    expect([...m.text].length).toBeLessThanOrEqual(600)
    expect(m.text).toContain('第6句')
    expect(m.text).not.toContain('第1句')
  })

  /** 存檔改一改再讀回來（做出舊版本存的樣子） */
  const reload = (s: Session, edit: (save: any) => void) => {
    const save = JSON.parse(JSON.stringify(saveGame(s)))
    edit(save)
    return createSession({ world: s.world, prompts: s.prompts, ai: s.ai, modules: s.kernel.modules.filter((m) => m.tier !== 'core'), state: save.state, timeline: save.timeline })
  }

  it('舊存檔最後一輪是傳訊息：重新判定不能按，理由是給人看的；重生成照常', async () => {
    const { s } = stage()
    await runTurn(s, '走走', { commands: [{ type: 'wait', params: { minutes: 10 } }] })
    const old = reload(s, (save) => {
      const started = save.state.events.find((e: any) => e.type === 'turn_started')
      started.payload.commands[0].type = 'send_message'
    })
    expect(swipeState(old)).toEqual({ canRegenerate: true, canRejudge: false, reason: '這一輪是在舊版本存的，不能重新判定' })
    await expect(rejudgeTurn(old)).rejects.toThrow('這一輪是在舊版本存的，不能重新判定')
  })

  it('舊存檔停在手機訊息：對方不在身邊，不列在場', async () => {
    const { s } = stage()
    const old = reload(s, (save) => {
      save.state.locationId = 'university' // 周以寧的常駐地點是老小區
      save.state.scene = { mode: 'phone_chat', since: save.state.time, turns: 1, participants: [ZHOU], state: {} }
      delete save.timeline
    })
    expect(presentNpcIds(old)).not.toContain(ZHOU)
  })
})
