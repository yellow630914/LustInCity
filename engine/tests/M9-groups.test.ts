// M9-groups 的驗收測試（dev/work/M9-groups.md；ADR 0059；INV-117、INV-120）。
// 平台是測試自己的四個（名稱是編的），相簿用替身；帳務、訊息用真的模組。型別上用 any 存取狀態。
// 第 1 天是 2025-09-01（週一），9 月 20 日是第 20 天，10 月 1 日是第 31 天。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { phoneModule } from '../src/modules/common/phone'
import { platformModule } from '../src/modules/common/platform'
import { runInstant, undoChange } from '../src/pipeline/changes'
import { crowdCard, runCrowd } from '../src/pipeline/crowd'
import { appView, deviceViews } from '../src/pipeline/device'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { reextractTurn, regenerateTurn, rewindTurn, runTurn, switchVersion, turnVersions, type TurnResult } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60

const PLATFORMS = [
  { id: 'plane', name: '紙飛機', aliases: ['PF'], get: 'store', description: '聊天軟體。', group: true, chat: true },
  { id: 'chatty', name: '綠泡泡', aliases: ['泡泡'], in: 'messages', description: '聊天軟體。', group: true },
  { id: 'strict', name: '嚴格站', description: '管很嚴。', post: true, group: true, warn: 2, ban: 4 },
  { id: 'plain', name: '沒有群的站', description: 'x', post: true },
]
const ECO = { currency: { prefix: '¥', suffix: '' }, payOrder: ['bank'], majorAmount: 100_000, wealthBands: [{ min: 0, label: '普通' }] }
const PHOTOS = [
  { id: 'p1', text: '窗邊側坐', level: 1 },
  { id: 'v1', text: '在窗邊轉圈', level: 1, clip: 15 },
  { id: 'v4', text: '只穿內衣跳了一小段', level: 4, clip: 15 },
]
const cmd = (type: string, params: object = {}) => ({ type, params: any(params) })
const GROUP = { name: '夜貓群', price: 30, count: 40, every: 'month', dueDay: 20, where: '紙飛機', note: '每晚一張照片' }

type Opt = { accounts?: object[]; crowd?: string | (() => string); platforms?: object[]; noPhotos?: boolean; noPhone?: boolean; noEconomy?: boolean; groups?: object }
function stage(o: Opt = {}) {
  const album = structuredClone(PHOTOS) as any[]
  const next = { narration: '她照自己的步調過了這段時間。', extraction: {} as Record<string, unknown> }
  const photos: GameModule = any({
    id: 'photos', name: '相簿替身', tier: 'common',
    queries: { get: (_: unknown, id: unknown) => album.find((p) => p.id === id), list: () => album, factor: () => 1, pic: (_: unknown, id: unknown) => { const p = album.find((x) => x.id === id); return p && { scene: 'window', text: p.text, photo: p.id, ...(p.clip ? { clip: '0:15' } : {}) } } },
    events: { photo_taken: { reduce: () => {}, summary: () => null } },
    commands: [{ type: 'record_photo', tier: 2, description: 'x', sources: ['extraction'], params: {}, resolve(ctx: any, c: any) { const photo = { id: `n${ctx.state.nextSeq}`, text: c.params.text, level: 1, ...(c.params.video ? { clip: 15 } : {}) }; album.push(photo); ctx.emit('photo_taken', { photo, minutes: 0 }) } }],
  })
  const { session: s, fake } = testSession(
    {
      intent: '{"commands":[]}',
      narration: () => next.narration,
      extraction: () => {
        const out = JSON.stringify({ narrativeLine: '過了一段時間', facts: [], ...next.extraction })
        next.extraction = {}
        return out
      },
      crowd: typeof o.crowd === 'function' ? o.crowd : (o.crowd ?? replies('甲', '乙', '丙', '丁', '戊', '己', '庚')),
    },
    [...(o.noEconomy ? [] : [economyModule as GameModule]), ...(o.noPhotos ? [] : [photos]), ...(o.noPhone ? [] : [phoneModule as GameModule]), platformModule as GameModule],
    {
      world: (w: World) =>
        any({
          ...w,
          modules: { ...w.modules, economy: ECO, platform: { platforms: o.platforms ?? PLATFORMS, ...(o.groups ? { groups: o.groups } : {}) } },
          start: { ...w.start, time: 600, modules: { economy: { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 1000 }], expenses: [] }, phone: {}, platform: { accounts: o.accounts ?? [] } } },
        }),
    },
  )
  const told = (commands: unknown[], input = '聊天', narration = '她照自己的步調過了這段時間。') => {
    next.extraction = { commands }
    next.narration = narration
    return runTurn(s, input)
  }
  const wait = (minutes: number) => runTurn(s, '過日子', { commands: [cmd('wait', { minutes, activity: '過日子' })] })
  return { s, fake, next, told, wait, album, until: (day: number) => wait((day - 1) * DAY + 60 - s.state.time), open: async (more: object = {}) => { await told([cmd('add_income', { ...GROUP, ...more })]); return incomes(s).at(-1).id as string } }
}
const replies = (...who: string[]) => who.map((w) => JSON.stringify({ who: w, text: `${w}說的` })).join('\n')
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const incomes = (s: Session): any[] => q(s, 'economy.incomes') ?? []
const sent = (s: Session, id: string): any[] => any(s.state.modules.platform).sent?.[id] ?? []
const now = (s: Session, type: string, params: object) => runInstant(s, { type, params: any(params) })
const give = (s: Session, group: string, params: object) => expect(now(s, 'send_to_group', { group, ...params })).toEqual({ ok: true })
const user = (fake: { calls: any[] }, task: string) => fake.calls.filter((c) => c.task === task).at(-1)!.user as string
const app = (s: Session, key: string, at: object = {}) => any(appView(s, 'platform.app', { key, ...at }))
const message = (s: Session, at: object = {}) => any(appView(s, 'phone.messages', at))
const block = (v: any, kind: string) => v.blocks.find((b: any) => b.kind === kind)
const icons = (s: Session) => (deviceViews(s).find((d) => d.tab.id === 'phone')?.apps ?? []).map((a) => a.id)
const listed = (s: Session, key: string): string[] => (app(s, key, { page: 'groups' })?.blocks.find((b: any) => b.kind === 'rows')?.rows ?? []).map((r: any) => r.title)
const change = (r: TurnResult, text: string) => r.changes.find((c) => c.text.includes(text))
const care = (s: Session, id: string, from: number, to: number) => any(moduleCtx(s)).gather('incomeCare', { id, from, to }).map((c: any) => c.value)[0]

describe('哪些固定收入是群', () => {
  it('看「在哪裡」：id、名稱、別名、大小寫、前後空白都認得；沒寫時看名稱；整筆的、對不到的、平台沒有群的不算', async () => {
    const at = async (more: object) => {
      const { s, open } = stage()
      const id = await open(more)
      if (!id) return []
      return ['plane', 'strict', 'plain'].filter((k) => icons(s).includes(`platform.app:${k}`) && listed(s, k).length).concat(message(s).blocks[0].rows?.some((r: any) => r.title === '夜貓群' || r.title.includes('群')) ? ['messages'] : [])
    }
    for (const where of ['plane', '紙飛機', 'pf', ' PF ', 'Plane']) expect(await at({ where }), where).toEqual(['plane'])
    expect(await at({ where: '泡泡' })).toEqual(['messages'])
    expect(await at({ where: '嚴格站' })).toEqual(['strict'])
    expect(await at({ where: undefined, name: '紙飛機收費群' })).toEqual(['plane'])
    for (const where of ['沒有群的站', '某個論壇']) expect(await at({ where }), where).toEqual([])
    expect(await at({ where: undefined })).toEqual([])
  })

  it('有群的平台當作裝好了；沒有群時什麼都不出現；銀行那一筆照常入帳', async () => {
    const { s, open, until } = stage()
    expect(icons(s)).not.toContain('platform.app:plane')
    await open()
    expect(icons(s)).toContain('platform.app:plane')
    // 沒有發文功能的平台：群就是第一頁
    expect(app(s, 'plane').at.page).toBe('groups')
    expect(block(app(s, 'plane'), 'rows').rows[0]).toMatchObject({ title: '夜貓群', text: expect.stringContaining('40 人'), side: expect.stringContaining('¥1,200') })
    const other = stage()
    await other.open({ where: '某個論壇' })
    for (const x of [{ s, until }, other]) {
      await x.until(21)
      expect(any(x.s.state.modules.economy).accounts[0].balance).toBe(2200)
    }
  })

  it('一個都沒有：一句話加「開一個收費群」（放進輸入框，不直接做）', () => {
    const { s } = stage()
    now(s, 'install_app', { platform: 'plane' })
    const v = app(s, 'plane')
    expect(v.blocks[0]).toMatchObject({ kind: 'text' })
    const all = JSON.stringify(v)
    expect(all).toContain('"run":"say"')
    expect(all).toContain('紙飛機')
  })
})

describe('傳到群裡', () => {
  it('照片、影片、只有字：立刻傳出去，不算一輪、不花時間與錢；事件記五分鐘；兩樣都沒有、沒有的照片、結束的群拒絕', async () => {
    const { s, open } = stage()
    const id = await open()
    const before = { turn: s.state.turn, time: s.state.time, money: any(s.state.modules.economy).accounts[0].balance }
    give(s, id, { photo: 'v1', text: '欠你們的' })
    give(s, id, { photo: 'p1' })
    give(s, id, { text: '明天補' })
    // 同一張可以再傳
    give(s, id, { photo: 'p1' })
    expect(sent(s, id)).toMatchObject([{ photo: 'v1', text: '欠你們的', level: 1, replies: [] }, { photo: 'p1', text: '' }, { text: '明天補', level: 1 }, { photo: 'p1' }])
    expect({ turn: s.state.turn, time: s.state.time, money: any(s.state.modules.economy).accounts[0].balance }).toEqual(before)
    expect(s.state.events.filter((e) => e.type === 'group_sent').map((e) => e.payload.minutes)).toEqual([5, 5, 5, 5])
    for (const bad of [{ group: id }, { group: id, text: ' ' }, { group: id, photo: 'nope' }, { group: 'nope', text: 'x' }]) {
      const r = now(s, 'send_to_group', bad)
      expect(r.ok, JSON.stringify(bad)).toBe(false)
      expect(r.reason).toBeTruthy()
    }
    expect(now(s, 'delete_income', { income: id })).toEqual({ ok: true })
    expect(now(s, 'send_to_group', { group: id, text: 'x' }).ok).toBe(false)
    expect(listed(s, 'plane')).toEqual([])
  })

  it('一個群留最近 30 則；刪一則', async () => {
    const { s, open } = stage()
    const id = await open()
    for (let i = 0; i < 31; i++) give(s, id, { text: `第 ${i} 則` })
    expect(sent(s, id)).toHaveLength(30)
    expect(sent(s, id)[0].text).toBe('第 1 則')
    const chat = block(app(s, 'plane', { page: 'group', id }), 'chat')
    const del = chat.rounds[0].buttons.find((b: any) => b.run === 'edit')
    expect(now(s, del.command, del.params)).toEqual({ ok: true })
    expect(sent(s, id)[0].text).toBe('第 2 則')
  })

  it('平台有線、主角在那裡有帳號：過警告線與封禁線都只記一次警告；停用中不能傳；沒有線、沒有帳號都沒事', async () => {
    const { s, open } = stage({ accounts: [{ id: 'a', platform: 'strict', name: '小夏' }] })
    const id = await open({ where: '嚴格站' })
    give(s, id, { photo: 'p1' })
    expect(q(s, 'platform.standing', 'a').warns).toBe(0)
    give(s, id, { photo: 'v4' })
    expect(q(s, 'platform.standing', 'a')).toMatchObject({ state: '正常', warns: 1 })
    any(s.state.modules.platform).accounts[0].stopped = { until: null, why: 'x' }
    expect(now(s, 'send_to_group', { group: id, text: 'x' }).ok).toBe(false)
    const free = stage()
    const g = await free.open()
    give(free.s, g, { photo: 'v4' })
    expect(sent(free.s, g)[0].level).toBe(4)
  })
})

describe('人數怎麼變', () => {
  const fans = (n: number) => ({ accounts: [{ id: 'a', platform: 'strict', name: '小夏', fans: n }] })

  it('這一期沒傳就不回答；傳過回最後一次的時間；只傳字不多人；照片一則撐七天、滿了就不再多', async () => {
    const { s, open } = stage(fans(40_000))
    const id = await open({ count: 10 })
    expect(care(s, id, 0, 30 * DAY)).toBeUndefined()
    give(s, id, { text: '晚安' })
    expect(care(s, id, 0, 30 * DAY)).toEqual({ at: s.state.time, more: 0 })
    // √40000 = 200：每天補差額的千分之三
    const more = (n: number, days = 30) => Math.floor((200 - 10) * 0.003 * Math.min(days, 7 * n))
    for (const n of [1, 2, 3, 4, 5, 6, 7]) {
      give(s, id, { photo: 'p1' })
      expect(care(s, id, 0, 30 * DAY).more, String(n)).toBe(more(n))
    }
    expect(care(s, id, 0, 7 * DAY).more).toBe(more(7, 7))
    // 這一期之外傳的不算
    expect(care(s, id, DAY, 31 * DAY)).toBeUndefined()
    // 同一個狀態算兩次一樣
    expect(care(s, id, 0, 30 * DAY)).toEqual(care(s, id, 0, 30 * DAY))
  })

  it('上限：粉絲 0、已經超過、兩個群平分、單價貴的照比例少、週費與日費換成一個月來比；停用的帳號不算', async () => {
    const more = async (o: { fans?: number; group?: object; two?: boolean; stopped?: boolean }) => {
      const { s, open } = stage({ accounts: [{ id: 'a', platform: 'strict', name: '小夏', fans: o.fans ?? 40_000, ...(o.stopped ? { stopped: { until: null, why: 'x' } } : {}) }] })
      const id = await open({ count: 10, ...o.group })
      if (o.two) await open({ name: '第二個群' })
      for (let i = 0; i < 5; i++) give(s, id, { photo: 'p1' })
      return care(s, id, 0, 30 * DAY).more as number
    }
    const want = (cap: number, count = 10) => Math.floor(Math.max(0, cap - count) * 0.003 * 30)
    expect(await more({})).toBe(want(200))
    expect(await more({ fans: 0 })).toBe(0)
    expect(await more({ group: { count: 300 } })).toBe(0)
    expect(await more({ two: true })).toBe(want(100))
    expect(await more({ group: { price: 50 } })).toBe(want(200))
    expect(await more({ group: { price: 300 } })).toBe(want(200 / 6))
    expect(await more({ group: { price: 30, every: 'week', dueDay: undefined } })).toBe(want(200 * (50 / (30 * (30 / 7)))))
    expect(await more({ stopped: true })).toBe(0)
  })

  it('接上帳務：一次等三個月，只有傳過的那一期不少；傳照片的會多', async () => {
    const quiet = stage()
    await quiet.open()
    await quiet.until(85)
    expect(incomes(quiet.s)[0].count).toBeLessThan(33)
    const busy = stage(fans(40_000))
    const id = await busy.open()
    await busy.until(21)
    const count = () => incomes(busy.s)[0].count as number
    const a = count()
    for (let i = 0; i < 5; i++) give(busy.s, id, { photo: 'p1' })
    await busy.until(51)
    const b = count()
    expect(b).toBeGreaterThan(a)
    await busy.until(82)
    expect(count()).toBeLessThan(b)
  })
})

describe('正文裡傳的（萃取）', () => {
  it('接上這一輪拍的那一張（同一種的最後一張）；寫 id 或名稱都可以；撤銷之後變回沒有', async () => {
    const { s, open, told, fake, album } = stage()
    const id = await open()
    const r = await told([cmd('record_photo', { text: '鏡子前的背影' }), cmd('record_photo', { text: '轉了一圈', video: true }), cmd('sent_to_group', { group: '夜貓群', text: '轉了一圈給大家看', media: 'video' })], '把剛剛錄的傳到群裡')
    expect(user(fake, 'extraction')).toContain('sent_to_group')
    expect(sent(s, id)).toMatchObject([{ photo: album.at(-1).id, text: '轉了一圈給大家看' }])
    expect(care(s, id, 0, 30 * DAY)).toBeTruthy()
    undoChange(s, change(r, '夜貓群')!.eventId)
    expect(sent(s, id)).toEqual([])
    expect(care(s, id, 0, 30 * DAY)).toBeUndefined()
    await told([cmd('sent_to_group', { group: id, text: '以前拍的', photo: 'v1' }), cmd('sent_to_group', { group: id, text: '一張找不到的照片', media: 'photo' }), cmd('sent_to_group', { group: id, text: '明天補' })], '傳到群裡')
    expect(sent(s, id)).toMatchObject([{ photo: 'v1' }, { media: 'photo', text: '一張找不到的照片' }, { text: '明天補' }])
    expect(sent(s, id)[1]).not.toHaveProperty('photo')
    // 時間由正文過，不再加分鐘
    expect(new Set(s.state.events.filter((e) => e.type === 'group_sent').map((e) => e.payload.minutes))).toEqual(new Set([0]))
    const bad = await told([cmd('sent_to_group', { group: '沒有這個群', text: 'x' })], '傳到群裡')
    expect(sent(s, id)).toHaveLength(3)
    expect(bad.changes.some((c) => c.kind === 'rejected')).toBe(true)
  })

  it('同一輪剛開的群：add_income 在前面，名稱找得到', async () => {
    const { s, told } = stage()
    await told([cmd('add_income', GROUP), cmd('sent_to_group', { group: '夜貓群', text: '第一張', media: 'photo' })])
    expect(sent(s, incomes(s)[0].id)).toHaveLength(1)
  })
})

describe('畫面', () => {
  it('一個群：人數、這一期傳過幾則、下次入帳；沒傳會提醒；一則一輪，右邊是主角、左邊是回覆；附件去選照片', async () => {
    const { s, open, until } = stage()
    const id = await open()
    const v = () => app(s, 'plane', { page: 'group', id })
    const count = (label: RegExp) => block(v(), 'profile').counts.find((c: any) => label.test(c.label)).value
    expect(count(/人數/)).toBe('40')
    expect(block(v(), 'text').tone).toBe('warn')
    expect(block(v(), 'text').text).toContain('9 月 20 日')
    give(s, id, { photo: 'v1', text: '欠你們的' })
    await runCrowd(s, 'platform.group', { sent: sent(s, id)[0].id })
    expect(block(v(), 'text').tone).not.toBe('warn')
    expect(count(/傳過/)).toContain('1')
    const chat = block(v(), 'chat')
    expect(chat.rounds[0]).toMatchObject({ me: '欠你們的', pic: { clip: '0:15', photo: 'v1' } })
    expect(chat.rounds[0].lines[0]).toMatchObject({ who: 'them', name: '甲', text: '甲說的' })
    expect(chat.rounds[0]).not.toHaveProperty('turn')
    expect(chat.send).toMatchObject({ run: 'app', command: 'send_to_group', param: 'text' })
    const pick = app(s, 'plane', chat.attach.to)
    expect(block(pick, 'form').submit).toMatchObject({ run: 'app', command: 'send_to_group' })
    expect(block(pick, 'form').fields.find((f: any) => f.key === 'photo').options.map((o: any) => o.value)).toEqual(expect.arrayContaining(['p1', 'v1']))
    // 過了到期日：這一期又還沒傳
    await until(22)
    expect(block(v(), 'text').tone).toBe('warn')
  })

  it('住在訊息 App 裡的：群是對話列表裡的一列；點進去、傳、附件都在訊息 App；相簿的「傳到」指得到對的 App', async () => {
    const { s, open } = stage()
    const id = await open({ where: '綠泡泡' })
    expect(icons(s)).not.toContain('platform.app:chatty')
    const row = () => block(message(s), 'rows')?.rows.find((r: any) => r.title === '夜貓群')
    expect(row().text).toContain('40 人')
    give(s, id, { photo: 'v1', text: '欠你們的' })
    expect(row()).toMatchObject({ text: '你：[影片]' })
    expect(row().side).toBeTruthy()
    const v = message(s, row().open)
    expect(v).toMatchObject({ title: '夜貓群', back: {} })
    expect(block(v, 'chat').rounds).toHaveLength(1)
    expect(block(message(s, block(v, 'chat').attach.to), 'form')).toBeTruthy()
    const gives = () => any(moduleCtx(s)).gather('photoActions', { id: 'p1' }).flatMap((c: any) => c.value).filter((b: any) => b.label.includes('夜貓群'))
    expect(gives()).toMatchObject([{ run: 'go', to: { app: 'phone.messages' } }])
    const picked = block(message(s, gives()[0].to), 'form')
    expect(picked.fields.find((f: any) => f.key === 'photo').value).toBe('p1')
    // 改平台：從訊息搬到紙飛機，傳過的都在；改成沒有的地方兩邊都沒有、改回來還在
    const move = (where: string) => expect(now(s, 'edit_income', { income: id, where })).toEqual({ ok: true })
    move('紙飛機')
    expect(row()).toBeUndefined()
    expect(listed(s, 'plane')).toEqual(['夜貓群'])
    expect(gives()).toMatchObject([{ to: { app: 'platform.app:plane' } }])
    move('某個論壇')
    expect(icons(s)).not.toContain('platform.app:plane')
    expect(row()).toBeUndefined()
    move('綠泡泡')
    expect(sent(s, id)).toHaveLength(1)
    expect(row()).toBeTruthy()
  })
})

describe('群裡的回覆（便宜的呼叫 platform.group）', () => {
  it('則數照人數；存回之後不再要；熟面孔與素材都送；主角與不在群裡的熟人不要，備註裡有的可以', async () => {
    const { s, fake, open } = stage({ crowd: () => replies('阿貓', me(), '周以寧', '陸遲', '丙', '丁', '戊', '己', '庚') })
    const me = () => s.state.protagonist.name
    for (const [id, name] of [['n1', '周以寧'], ['n2', '陸遲']] as const) s.state.npcs[id] = any({ id, name, description: '', facts: [] })
    const id = await open({ note: '每晚一張照片，陸遲也在' })
    give(s, id, { photo: 'v1', text: '欠你們的' })
    const one = sent(s, id)[0].id
    expect(block(app(s, 'plane', { page: 'group', id }), 'chat').more).toEqual({ crowd: 'platform.group', params: { sent: one } })
    const r = await runCrowd(s, 'platform.group', { sent: one })
    expect(r.items.map((x: any) => x.who)).toEqual(['阿貓', '陸遲', '丙', '丁', '戊', '己'])
    expect(crowdCard(s, 'platform.group', r.items[0], { sent: one })).toMatchObject({ who: 'them', name: '阿貓' })
    const pc = s.state.protagonist
    for (const t of [pc.name, `${pc.age} 歲`, '紙飛機', '夜貓群', '40', '每晚一張照片', '15 秒', '在窗邊轉圈', '欠你們的', '周以寧', '陸遲']) expect(user(fake, 'crowd'), t).toContain(t)
    expect(sent(s, id)[0].replies).toHaveLength(6)
    expect(block(app(s, 'plane', { page: 'group', id }), 'chat')).not.toHaveProperty('more')
    expect(await runCrowd(s, 'platform.group', { sent: one })).toMatchObject({ items: [] })
    give(s, id, { text: '明天補' })
    await runCrowd(s, 'platform.group', { sent: sent(s, id)[1].id })
    expect(user(fake, 'crowd')).toContain('阿貓')
  })

  it('還沒有常說話的人：群外的熟人列在任務最後，不用「她認識的人」開頭；有常說話的人之後不列', async () => {
    const { s, fake, open } = stage({ crowd: () => replies('阿貓') })
    s.state.npcs['n1'] = any({ id: 'n1', name: '蔡小芬', description: '', facts: [] })
    const id = await open()
    give(s, id, { text: '今晚早點睡' })
    await runCrowd(s, 'platform.group', { sent: sent(s, id)[0].id })
    expect(user(fake, 'crowd')).toMatch(/常說話的人：還沒有，這次自己取。暱稱像網路上隨手取的 ID，不用一般人的姓名。\n主角另外認識這些人：[^\n]*蔡小芬[^\n]*。他們不在群裡，也不知道群裡說了什麼，who 不可以寫他們的名字。/)
    expect(user(fake, 'crowd')).not.toContain('她認識的人')
    give(s, id, { text: '明天補' })
    await runCrowd(s, 'platform.group', { sent: sent(s, id)[1].id })
    expect(user(fake, 'crowd')).toContain('常說話的人：阿貓。至少一則是他們說的。')
    expect(user(fake, 'crowd')).not.toContain('主角另外認識這些人')
  })

  it('從這個群建檔的人物是群友：建群那一輪建的、資料提到群名的都能回話；一則都不收時給一句理由，不印 JSON', async () => {
    let reply = replies('阿凱', '老王')
    const { s, open } = stage({ crowd: () => reply })
    s.state.npcs['n2'] = any({ id: 'n2', name: '老王', description: '夜貓群的老粉', facts: [] })
    s.state.npcs['n1'] = any({ id: 'n1', name: '周以寧', description: '', facts: [] })
    const id = await open()
    // 建群那一輪記下的群友（沒有提到群名）
    const turn = s.state.events.find((e) => e.type === 'income_added')!.turn
    s.state.npcs['n3'] = any({ id: 'n3', name: '阿凱', description: '付費的粉絲', facts: [] })
    s.state.events.push(any({ id: 'e.fan', seq: s.state.nextSeq, turn, type: 'npc_created', payload: { npc: { id: 'n3' } } }))
    give(s, id, { text: '晚安' })
    const r = await runCrowd(s, 'platform.group', { sent: sent(s, id)[0].id })
    expect(r.items.map((x: any) => x.who)).toEqual(['阿凱', '老王'])
    reply = replies('周以寧')
    give(s, id, { text: '再一則' })
    const dropped = await runCrowd(s, 'platform.group', { sent: sent(s, id)[1].id })
    expect(dropped).toMatchObject({ items: [], source: 'none', reason: 'AI 寫的內容一則都用不上' })
  })

  it('人少的群一則；拒寫、連不上：什麼都不存、原文給玩家、還能再要；傳過照樣算有經營', async () => {
    let reply = '我不能替這段影片寫回覆。'
    const { s, open } = stage({ crowd: () => reply })
    const id = await open({ count: 1 })
    give(s, id, { photo: 'v4' })
    const params = { sent: sent(s, id)[0].id }
    expect(await runCrowd(s, 'platform.group', params)).toMatchObject({ source: 'none', items: [], reason: '我不能替這段影片寫回覆。' })
    expect(sent(s, id)[0].replies).toEqual([])
    expect(care(s, id, 0, 30 * DAY)).toBeTruthy()
    reply = replies('甲', '乙')
    expect((await runCrowd(s, 'platform.group', params)).items).toHaveLength(1)
  })

  it('尺度 1 與 4 送出去的素材一樣完整', async () => {
    const send = async (photo: string) => {
      const { s, fake, open } = stage()
      const id = await open()
      give(s, id, { photo, text: '欠你們的' })
      await runCrowd(s, 'platform.group', { sent: sent(s, id)[0].id })
      return fake.calls.filter((c: any) => c.task === 'crowd').map((c: any) => `${c.system}\n${c.user}`).join()
    }
    expect((await send('v4')).replace('只穿內衣跳了一小段', '在窗邊轉圈')).toBe(await send('v1'))
  })
})

describe('提示詞、版本與存檔', () => {
  const prompts = (fake: { calls: any[] }) => fake.calls.filter((c) => c.task !== 'crowd').map((c) => `${c.task}\n${c.system}\n${c.user}`)

  it('沒有群：三種提示詞與存檔和沒有這個檔案時一字不差（和沒載入平台模組時相同）', async () => {
    const run = async (modules: GameModule[]) => {
      const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: '她把照片傳給朋友，發了一會兒呆。', extraction: '{}' }, modules, { world: (w: World) => any({ ...w, modules: { ...w.modules, economy: ECO, platform: { platforms: PLATFORMS } }, start: { ...w.start, modules: {} } }) })
      for (const t of ['買菜', '傳照片給朋友', '睡覺']) await runTurn(s, t)
      return { prompts: prompts(fake), state: any(s.state.modules.platform) }
    }
    const base = await run([economyModule as GameModule])
    const got = await run([economyModule as GameModule, platformModule as GameModule])
    expect(got.prompts).toEqual(base.prompts)
    expect(got.state).not.toHaveProperty('sent')
  })

  it('從 App 傳過：下一輪正文有一句，再下一輪沒有；萃取只在提到時送，附最近傳過的', async () => {
    const { s, open, told, fake } = stage()
    const id = await open()
    give(s, id, { photo: 'v1' })
    await told([], '發呆')
    expect(user(fake, 'narration')).toContain('夜貓群')
    expect(user(fake, 'narration')).toContain('在窗邊轉圈')
    await told([], '走走')
    expect(user(fake, 'narration')).not.toContain('在窗邊轉圈')
    expect(user(fake, 'extraction')).not.toContain('sent_to_group')
    await told([], '看看群裡')
    expect(user(fake, 'extraction')).toContain('sent_to_group')
    expect(user(fake, 'extraction')).toContain('在窗邊轉圈')
  })

  it('App 裡傳的在每個版本都在；正文寫的跟著那個版本；存讀檔、重播一致', async () => {
    const { s, open, told } = stage()
    const id = await open()
    await told([cmd('sent_to_group', { group: id, text: '正文裡傳的' })], '傳到群裡')
    give(s, id, { text: 'App 裡傳的' })
    await runCrowd(s, 'platform.group', { sent: sent(s, id)[1].id })
    const before = structuredClone(sent(s, id))
    await regenerateTurn(s)
    expect(sent(s, id).map((x) => x.text)).toEqual(['App 裡傳的'])
    expect(sent(s, id)[0].replies).toEqual(before[1].replies)
    switchVersion(s, turnVersions(s)[0]!.versionId)
    expect(new Set(sent(s, id).map((x) => x.text))).toEqual(new Set(['正文裡傳的', 'App 裡傳的']))
    expect(coreOf(saveAndLoad(s).state)).toEqual(coreOf(s.state))
    eachBranchReplays(s)
    rewindTurn(s)
    expect(sent(s, id).map((x) => x.text)).toEqual(['App 裡傳的'])
  })

  it('沒載入帳務就沒有群；沒載入相簿、訊息時照跑', async () => {
    const none = stage({ noEconomy: true })
    now(none.s, 'install_app', { platform: 'plane' })
    expect(app(none.s, 'plane').at.page).toBe('groups')
    const { s, open } = stage({ noPhotos: true, noPhone: true })
    const id = await open()
    give(s, id, { text: '晚安' })
    expect(block(app(s, 'plane', { page: 'group', id }), 'chat').rounds).toHaveLength(1)
    const inside = stage({ noPhone: true })
    await inside.open({ where: '綠泡泡' })
    await inside.until(3)
  })
})

describe('清單外的平台與再記一次', () => {
  it('正文認識的平台（custom）有收費群：當作裝好了，看得到', async () => {
    const { s, told, open } = stage()
    await told([cmd('know_platform', { name: '回聲' })])
    const id = await open({ where: '回聲' })
    const custom = q(s, 'platform.find', '回聲').id
    expect(icons(s)).toContain(`platform.app:${custom}`)
    give(s, id, { text: '晚安' })
    expect(block(app(s, custom, { page: 'group', id }), 'chat').rounds).toHaveLength(1)
  })

  it('再記一次正文：只有一則；玩家刪掉的不再出現；存讀檔、重播一致', async () => {
    for (const deleted of [false, true]) {
      const { s, next, open, told } = stage()
      const id = await open()
      await told([cmd('sent_to_group', { group: id, text: '正文裡傳的' })], '傳到群裡')
      if (deleted) expect(now(s, 'delete_sent', { sent: sent(s, id)[0].id })).toEqual({ ok: true })
      next.extraction = { commands: [cmd('sent_to_group', { group: id, text: '正文裡傳的' })] }
      await reextractTurn(s)
      expect(sent(s, id).map((x) => x.text), String(deleted)).toEqual(deleted ? [] : ['正文裡傳的'])
      eachBranchReplays(s)
    }
  })
})

describe('審查 2026-12-23（M9a-director）', () => {
  for (const [name, how] of [['重生成', regenerateTurn], ['再記一次', reextractTurn]] as const)
    it(`${name}：開群那一輪重來，是同一筆收入，玩家傳進群的還在`, async () => {
      const { s, next, open } = stage()
      const id = await open()
      give(s, id, { photo: 'p1', text: '第一張' })
      next.extraction = { commands: [cmd('add_income', GROUP)] }
      expect((await how(s)).warnings).toEqual([])
      expect(incomes(s).map((i) => i.id)).toEqual([id])
      expect(sent(s, id).map((x) => x.text)).toEqual(['第一張'])
      eachBranchReplays(s)
    })

  it('撤銷記錯的「傳到群裡」：那一次的警告一起退回', async () => {
    const { s, open, told } = stage({ accounts: [{ id: 'a', platform: 'strict', name: '號' }] })
    const id = await open({ where: '嚴格站' })
    const account = () => any(s.state.modules.platform).accounts[0]
    const before = structuredClone(account())
    const r = await told([cmd('sent_to_group', { group: id, text: '內衣', photo: 'v4' })])
    expect(account().warns).toHaveLength(1)
    expect(undoChange(s, change(r, '傳到')!.eventId).ok).toBe(true)
    expect(account()).toEqual(before)
    eachBranchReplays(s)
  })
})
