// M9-feed 的驗收測試（dev/work/M9-feed.md；10 章 §6；ADR 0052；INV-96、INV-98、INV-120）。
// 平台與帳號是測試自己的（名稱是編的），相簿、帳務、關係用替身，平台與訊息用真的模組。型別上用 any 存取狀態。
// 人物用魔都迷途世界包的：周以寧 roommate_zhou 是聯絡人，阿Ken bartender_ken 不是。第 1 天是 2025-09-01（週一）。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { feedModule } from '../src/modules/common/feed'
import { mask } from '../src/modules/common/feed/logic'
import { phoneModule } from '../src/modules/common/phone'
import { platformModule } from '../src/modules/common/platform'
import { runInstant, undoChange } from '../src/pipeline/changes'
import { crowdCard, runCrowd } from '../src/pipeline/crowd'
import { appView, deviceViews, leaveDevice } from '../src/pipeline/device'
import { runStaged } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { reextractTurn, regenerateTurn, rejudgeTurn, rewindTurn, runTurn, switchVersion, turnVersions, type TurnResult } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60
const ZHOU = 'roommate_zhou'
const KEN = 'bartender_ken'

const PLATFORMS = [
  { id: 'gram', name: '晨露', aliases: ['露露'], description: '分享生活的地方。', voice: '句子短，愛用表情。', layout: 'masonry', post: true, live: true, chat: true, warn: 2, ban: 4 },
  { id: 'reel', name: '一分鐘', description: '短影片。', layout: 'reel', post: true },
  { id: 'free', name: '自由站', get: 'store', description: '什麼都能發。', post: true, chat: true, paid: { name: '自由站訂閱', unit: '訂閱者', joined: '訂閱了', every: 'week', price: 15, perRoot: 1, minFans: 100, needs: 'post' } },
  { id: 'chatty', name: '綠泡泡', aliases: ['泡泡'], in: 'messages', description: '聊天軟體。', group: true, circle: { name: '泡泡圈' } },
]
const names = (n: number, k: string) => Array.from({ length: n }, (_, i) => `${k}${i + 1}`)
const DATA = {
  accounts: [
    { id: 'joan', platform: 'gram', name: '喬安的衣櫃', text: '平價穿搭號，實在，愛算錢', fans: 8000, perDay: 2, topics: ['一條坐下不會皺的裙子', '鞋櫃大掃除', '三件一百的背心', '染壞的毛衣'] },
    { id: 'zhouzhou', platform: 'gram', name: '以寧今天也值班', text: '護理師的日常', fans: 600, npc: ZHOU, perDay: 1, topics: ['值完大夜的早餐', '買到打折的冬瓜', '新的保溫瓶'] },
    { id: 'ken_acc', platform: 'gram', name: '吧檯後面', text: '調酒', fans: 900, npc: KEN, perDay: 0.5, topics: ['新調的酒', '冰塊機壞了'] },
  ],
  recipes: [
    { platforms: ['gram'], people: names(16, '人物'), topics: names(24, '題材'), tones: [...names(8, '口氣').map((text) => ({ text })), { text: '求助', ask: true }, { text: '只丟一句', short: true }], lengths: [[10, 2], [30, 3], [70, 3]] },
    { people: names(5, '人'), topics: names(7, '事'), tones: [{ text: '平常' }, { text: '求助', ask: true }] },
  ],
  city: [{ text: '南路這週封路', clue: true }, { text: '電梯又停在 17 樓' }, { text: '凌晨有人在頂樓唱歌' }, { text: '便利店的關東煮漲價' }],
  starters: [
    { platform: 'gram', tab: 'rec', who: '晚風不加冰', text: '今天的夕陽像打翻的橘子汽水。', tags: ['夕陽'], pic: 'sky', picText: '橘色的天空' },
    { platform: 'gram', tab: 'rec', who: '三樓的貓', text: '貓把我的耳機當成老鼠了。', tags: ['貓'], pic: 'other', picText: '一隻貓' },
  ],
  dms: [{ kind: '合作', weight: 1, minFans: 0, hint: '想找主角合作拍照的人' }, { kind: '同行', weight: 1, minFans: 999_999, hint: '不該出現' }],
  circle: { perDay: 0.2, max: 4, topics: ['下班路上', '自己做的菜', '等紅燈', '週末睡過頭', '加班的窗外'] },
  perPage: 8,
}
const PHOTOS = [{ id: 'p1', text: '窗邊側坐', level: 1 }, { id: 'p2', text: '傍晚的晚霞', level: 1 }]
const SCENES = [{ id: 'nude', name: '裸露', adult: true }, { id: 'sky', name: '天空' }, { id: 'cafe', name: '咖啡店' }, { id: 'other', name: '其他' }]
const cmd = (type: string, params: object = {}) => ({ type, params: any(params) })

type Opt = {
  accounts?: object[]; installed?: string[]; followed?: string[]; contacts?: string[]; data?: object; platforms?: object[]; modules?: GameModule[]
  crowd?: string | ((user: string) => string); money?: number; seed?: number; bare?: boolean; relations?: Record<string, { affinity: number; attitude?: string }>
}
function stage(o: Opt = {}) {
  const album = structuredClone(PHOTOS) as any[]
  const next = { intent: [] as unknown[], narration: '她照自己的步調過了這段時間。', extraction: {} as Record<string, unknown> }
  const wallet = { left: o.money ?? 1000 }
  const stubs: GameModule[] = o.bare
    ? []
    : [
        any({
          id: 'photos', name: '相簿替身', tier: 'common',
          queries: { get: (_: unknown, id: unknown) => album.find((p) => p.id === id), list: () => album, factor: () => 1, scenes: () => SCENES, pic: (_: unknown, id: unknown) => { const p = album.find((x) => x.id === id); return p && { scene: 'sky', text: p.text, photo: p.id } } },
          events: { photo_taken: { reduce: () => {}, summary: () => null } },
          commands: [
            { type: 'x_shoot', tier: 1, description: 'x', sources: ['ui'], app: true, params: {}, resolve: (ctx: any) => void ctx.emit('photo_taken', { photo: { id: 'p1' }, minutes: 5 }) },
            { type: 'record_photo', tier: 2, description: 'x', sources: ['extraction'], params: {}, resolve(ctx: any, c: any) { const photo = { id: `n${ctx.state.nextSeq}`, text: c.params.text, level: 1 }; album.push(photo); ctx.emit('photo_taken', { photo, minutes: 0 }) } },
          ],
        }),
        any({
          id: 'economy', name: '帳務替身', tier: 'common', events: { x_spent: () => {} },
          commands: [{ type: 'spend', tier: 2, description: 'x', sources: ['system'], afterApp: true, params: {}, validate: (ctx: any, c: any) => (spentOf(ctx.state) + c.params.amount > wallet.left ? { ok: false, severity: 'reject', reason: '錢不夠' } : { ok: true }), resolve: (ctx: any, c: any) => void ctx.emit('x_spent', { amount: c.params.amount }) }],
        }),
        any({ id: 'relations', name: '關係替身', tier: 'common', queries: { get: (_: unknown, id: string) => o.relations?.[id] ?? { affinity: 0, trust: 0 } } }),
      ]
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: () => next.narration,
      extraction: () => {
        const out = JSON.stringify({ narrativeLine: '過了一段時間', facts: [], ...next.extraction })
        next.extraction = {}
        return out
      },
      crowd: (req: any) => (typeof o.crowd === 'function' ? o.crowd(req.user) : (o.crowd ?? answer(req.user))),
    },
    [...stubs, ...(o.modules ?? []), ...(o.bare ? [] : [phoneModule as GameModule]), platformModule as GameModule, feedModule as GameModule],
    {
      ...(o.seed ? { seed: o.seed } : {}),
      world: (w: World) =>
        any({
          ...w,
          modules: { ...w.modules, platform: { platforms: o.platforms ?? PLATFORMS }, feed: { ...DATA, ...o.data } },
          start: { ...w.start, time: 600, modules: { phone: { contacts: o.contacts ?? [ZHOU] }, platform: { accounts: o.accounts ?? [], installed: o.installed ?? [] }, feed: { followed: o.followed ?? [] } } },
        }),
    },
  )
  const told = (extraction: object, input = '走走', narration = '她照自己的步調過了這段時間。') => {
    next.extraction = extraction as Record<string, unknown>
    next.narration = narration
    return runTurn(s, input)
  }
  const wait = (minutes: number) => runTurn(s, '過日子', { commands: [cmd('wait', { minutes, activity: '過日子' })] })
  return { s, fake, next, told, wait, album, wallet }
}
const spentOf = (state: any): number => state.events.filter((e: any) => e.type === 'x_spent').reduce((n: number, e: any) => n + e.payload.amount, 0)
/** 假的 AI：照單子（或留言、私訊、朋友圈的說明）給一批合格的 */
function answer(user: string): string {
  const row = (n: string, i: number) => JSON.stringify({ n: Number(n), who: `網友${n}`, text: `第${n}則的內容`, tags: ['#日常'], pic: 'cafe', picText: '一杯咖啡', mood: i % 2 ? 0 : 1 })
  const list = [...user.matchAll(/^(\d+)｜/gm)].map((m) => m[1]!)
  if (list.length) return list.map(row).join('\n')
  if (user.includes('有人私訊')) return '{"who":"阿拍","text":"你好，看到你的照片很喜歡"}'
  return ['路過看風景', '半糖去冰', '一號桌', '南風', '木頭人', '小島', '海苔', '紙杯', '樓下的樹'].map((who) => JSON.stringify({ who, text: `${who}說的` })).join('\n')
}
const st = (s: Session) => any(s.state.modules.feed)
const seeds = (s: Session, tab?: string): any[] => st(s).seeds.filter((x: any) => !tab || x.tab === tab)
const now = (s: Session, type: string, params: object = {}) => runInstant(s, { type, params: any(params) })
const ok = (s: Session, type: string, params: object = {}) => expect(now(s, type, params), type).toEqual({ ok: true })
const user = (fake: { calls: any[] }, task: string) => fake.calls.filter((c) => c.task === task).at(-1)?.user as string
const calls = (fake: { calls: any[] }) => fake.calls.filter((c) => c.task === 'crowd').length
const page = (s: Session, at: object = {}, key = 'gram') => any(appView(s, 'platform.app', { key, ...at }))
const message = (s: Session, at: object = {}) => any(appView(s, 'phone.messages', at))
const block = (v: any, kind: string) => v.blocks.find((b: any) => b.kind === kind)
const cards = (s: Session, at: object = {}, key = 'gram'): any[] => block(page(s, at, key), 'cards').cards
const more = (v: any) => (v.blocks.find((b: any) => b.more) as any)?.more
/** 打開一頁就會送的那一次 */
const open = async (s: Session, v: any) => { const m = more(v); const r = await runCrowd(s, m.crowd, m.params); return { ...r, cards: r.items.map((x) => any(crowdCard(s, m.crowd, x, m.params))) } }
const change = (r: TurnResult, text: string) => r.changes.find((c) => c.text.includes(text))
/** 單子：每一列的欄位 */
const sheet = (text: string) => text.split('\n').filter((l) => /^\d+｜/.test(l)).map((l) => l.split('｜'))
const GRAM = { id: 'g', platform: 'gram', name: '小夏還沒睡' }

describe('種子', () => {
  it('一段一段等和一次等，長出來的一樣；話題避開最近三則；別人的帳號、同城都有', async () => {
    const a = stage({ data: { accounts: DATA.accounts.map((x) => ({ ...x, perDay: x.perDay / 2 })), city: DATA.city } })
    const b = stage({ data: { accounts: DATA.accounts.map((x) => ({ ...x, perDay: x.perDay / 2 })), city: DATA.city } })
    for (let i = 0; i < 6; i++) await a.wait(240)
    await b.wait(DAY)
    const view = (s: Session) => seeds(s).map((x) => [x.platform, x.tab, x.who, x.at, x.fact])
    expect(view(a.s)).toEqual(view(b.s))
    await a.wait(3 * DAY)
    expect(seeds(a.s, 'city').length).toBeGreaterThan(0)
    const joan = seeds(a.s, 'follow').filter((x) => x.who === 'joan').map((x) => x.fact)
    for (let i = 1; i < joan.length; i++) expect(joan.slice(Math.max(0, i - 3), i)).not.toContain(joan[i])
    // 沒寫過的只有一句事實
    for (const x of seeds(a.s)) expect(x).not.toHaveProperty('text')
    // 沒裝的平台沒有
    expect(seeds(a.s).some((x) => x.platform === 'free')).toBe(false)
  })

  it('一次跳十天：每個帳號最多三則；一直過下去，每個分頁最多 20 則、十四天', async () => {
    const { s, wait } = stage({ data: { accounts: [{ ...DATA.accounts[0], perDay: 20 }] } })
    await wait(10 * DAY)
    expect(seeds(s, 'follow')).toHaveLength(3)
    for (let i = 0; i < 40; i++) await wait(180)
    expect(seeds(s, 'follow').length).toBeLessThanOrEqual(20)
    for (const x of seeds(s)) expect(s.state.time - x.at).toBeLessThan(14 * DAY)
    for (const id of new Set(seeds(s).map((x) => x.id))) expect(seeds(s).filter((x) => x.id === id)).toHaveLength(1)
  })

  it('別的模組給的新聞：同一個 id 只收一次；自己的貼文爆了也有人議論', async () => {
    const news: GameModule = any({ id: 'x.news', name: 'x', tier: 'common', contributes: { feedNews: () => [{ id: 'n1', text: '霓虹那棟昨晚好像有人上去查', clue: true, platforms: ['gram'] }] } })
    const { s, wait } = stage({ modules: [news], accounts: [GRAM] })
    await wait(60)
    await wait(300)
    expect(seeds(s, 'city').filter((x) => x.fact.includes('霓虹'))).toMatchObject([{ clue: true, who: '', platform: 'gram' }])
    any(s.state.modules.platform).posts.push({ id: 'po1', account: 'g', at: s.state.time, text: '今天的光很好', tags: [], level: 1, fit: 1, burst: true, goal: { views: 0, likes: 0, comments: 0, saves: 0, fans: 0 }, now: { views: 0, likes: 0, comments: 0, fans: 0 }, comments: [], wrote: 0 })
    await wait(300)
    expect(seeds(s, 'city').filter((x) => x.fact.includes('今天的光很好'))).toHaveLength(1)
  })

  it('正文裡某人發了動態（萃取）：有帳號的記在帳號、沒有的看寫的平台建一個；主角自己的平台貼文不記；撤銷', async () => {
    const { s, told, fake } = stage({ accounts: [GRAM] })
    const heard = (params: object, input = '看晨露') => told({ commands: [cmd('record_post', params)] }, input)
    const r = await heard({ who: '周以寧', platform: '晨露', text: '她升了小組長' })
    expect(user(fake, 'extraction')).toContain('record_post')
    expect(seeds(s, 'follow')).toMatchObject([{ who: 'zhouzhou', platform: 'gram', fact: '她升了小組長' }])
    undoChange(s, change(r, '她升了小組長')!.eventId)
    expect(seeds(s, 'follow')).toEqual([])
    await heard({ who: '喬安的衣櫃', text: '出了新影片' })
    expect(seeds(s).at(-1)).toMatchObject({ who: 'joan', fact: '出了新影片' })
    await heard({ who: '某個攝影師', platform: '一分鐘', text: '拍了外灘的夜景' })
    const other = seeds(s).at(-1)
    expect(other).toMatchObject({ platform: 'reel' })
    expect(st(s).others.find((x: any) => x.id === other.who)).toMatchObject({ name: '某個攝影師' })
    const n = seeds(s).length
    for (const who of [s.state.protagonist.name, '主角', '小夏還沒睡']) await heard({ who, platform: '晨露', text: '發了一張照片' })
    expect(seeds(s)).toHaveLength(n)
  })
})

describe('分頁', () => {
  it('推薦：第一次先給寫好的，同時可以要第一頁；一頁寫完換下一頁；路人的不進存檔', async () => {
    const { s, fake } = stage()
    const v = page(s)
    expect(v.at.page).toBe('home')
    expect(v.tabs.map((t: any) => t.label).slice(0, 3)).toEqual(['關注', '推薦', '同城'])
    expect(block(v, 'cards')).toMatchObject({ layout: 'masonry', more: { crowd: 'feed.page', ahead: true } })
    expect(cards(s).map((c) => c.text)).toEqual(DATA.starters.map((x) => x.text))
    expect(calls(fake)).toBe(0)
    const before = st(s)
    const r = await open(s, v)
    expect(r.cards).toHaveLength(8)
    expect(r.cards[0]).toMatchObject({ who: { name: '網友1' }, text: '第1則的內容', tags: ['日常'], pic: { scene: 'cafe', text: '一杯咖啡' }, keep: { command: 'keep_post' }, buttons: expect.arrayContaining([expect.objectContaining({ label: '讚' })]) })
    for (const b of r.cards[0].buttons) expect(b).not.toHaveProperty('disabled')
    expect(new Set(r.cards.map((c) => c.id)).size).toBe(8)
    expect(st(s).seeds).toEqual(before.seeds)
    expect(JSON.stringify(st(s).others)).not.toContain('網友')
    expect(more(page(s)).params).not.toEqual(more(v).params)
    // 同一頁不會再寫一次
    expect(await runCrowd(s, more(v).crowd, more(v).params)).toMatchObject({ items: [] })
    expect(calls(fake)).toBe(1)
  })

  it('路人：做任何動作之前先存起來（keep），之後在推薦裡；內容照規則清過；重生成、存讀檔都在', async () => {
    const { s } = stage()
    await runTurn(s, '走走')
    const card = (await open(s, page(s))).cards[2]
    ok(s, card.keep.command, card.keep.params)
    ok(s, card.keep.command, card.keep.params)
    ok(s, 'like_post', { id: card.id })
    const kept = () => cards(s).find((c) => c.id === card.id)
    expect(kept()).toMatchObject({ text: card.text, who: { name: card.who.name }, liked: true })
    expect(kept()).not.toHaveProperty('keep')
    expect(kept().counts.like).toBe(card.counts.like + 1)
    await regenerateTurn(s)
    expect(kept().liked).toBe(true)
    expect(any(appView(saveAndLoad(s), 'platform.app', { key: 'gram' })).blocks[0].cards.some((c: any) => c.id === card.id)).toBe(true)
    ok(s, 'like_post', { id: card.id })
    expect(kept()).not.toHaveProperty('liked')
    // 寫好的那幾則也一樣
    const starter = stage().s
    const first = cards(starter)[0]
    ok(starter, first.keep.command, first.keep.params)
    expect(cards(starter).filter((c) => c.text === first.text)).toHaveLength(1)
    for (const bad of [{}, { seed: { ...card.keep.params.seed, platform: 'nope' }, other: card.keep.params.other }, { seed: { ...card.keep.params.seed, text: '' }, other: card.keep.params.other }]) expect(now(s, 'keep_post', bad).ok).toBe(false)
  })

  it('關注：追蹤的與認識的人；沒打開不呼叫；打開一次寫完、之後一字不差', async () => {
    const { s, fake, wait } = stage({ data: { accounts: DATA.accounts.map((x) => ({ ...x, perDay: 6 })) } })
    await wait(DAY)
    expect(calls(fake)).toBe(0)
    // 周以寧是聯絡人；喬安、阿Ken 沒有追蹤
    expect(new Set(seeds(s, 'follow').map((x) => x.who)).size).toBe(3)
    const follow = () => page(s, { page: 'follow' })
    const n = seeds(s).filter((x) => x.who === 'zhouzhou').length
    const r = await open(s, follow())
    expect(r.cards).toHaveLength(n)
    for (const c of r.cards) expect(c.who.name).toBe('以寧今天也值班')
    expect(more(follow())).toBeUndefined()
    expect(calls(fake)).toBe(1)
    const text = () => cards(s, { page: 'follow' }).map((c) => [c.id, c.text])
    const written = text()
    ok(s, 'follow_account', { id: 'joan' })
    expect(more(follow())).toBeDefined()
    await open(s, follow())
    expect(cards(s, { page: 'follow' }).some((c) => c.who.name === '喬安的衣櫃')).toBe(true)
    await regenerateTurn(s)
    switchVersion(s, turnVersions(s)[0]!.versionId)
    expect(text()).toEqual(expect.arrayContaining(written))
    expect(calls(fake)).toBe(2)
    ok(s, 'follow_account', { id: 'joan' })
    expect(cards(s, { page: 'follow' }).some((c) => c.who.name === '喬安的衣櫃')).toBe(false)
  })

  it('只寫了幾則：寫好的留著，沒寫的下次再寫；推薦少寫的就算了；一則都沒有就什麼都不存、顯示原文', async () => {
    let mode = 'two'
    const { s, wait } = stage({ data: { accounts: DATA.accounts.map((x) => ({ ...x, perDay: 6 })) }, followed: ['joan'], crowd: (u) => (mode === 'two' ? answer(u).split('\n').slice(0, 2).join('\n') : mode === 'no' ? '抱歉，這個我不能寫。' : answer(u)) })
    await wait(DAY)
    const follow = () => page(s, { page: 'follow' })
    const all = Math.min(8, seeds(s).filter((x) => ['joan', 'zhouzhou'].includes(x.who)).length)
    await open(s, follow())
    expect(cards(s, { page: 'follow' })).toHaveLength(2)
    mode = 'no'
    const state = JSON.stringify(st(s))
    for (const at of [{ page: 'follow' }, {}]) expect(await open(s, page(s, at))).toMatchObject({ source: 'none', items: [], reason: '抱歉，這個我不能寫。' })
    expect(JSON.stringify(st(s))).toBe(state)
    mode = 'all'
    await open(s, follow())
    expect(cards(s, { page: 'follow' }).length).toBeGreaterThanOrEqual(all)
    mode = 'two'
    const rec = page(s)
    expect((await open(s, rec)).cards).toHaveLength(2)
    expect(more(page(s)).params).not.toEqual(more(rec).params)
  })

  it('同城：匿名；真的消息可以記下來（只有那種有），記過就不能再記', async () => {
    const { s, wait, fake } = stage()
    await wait(6 * DAY)
    const city = () => page(s, { page: 'city' })
    const r = await open(s, city())
    for (const c of r.cards) expect(c.who.name).toBe('匿名')
    expect(sheet(user(fake, 'crowd')).every((x) => x[1]!.includes('匿名'))).toBe(true)
    // AI 自己說的「這是消息」不算
    const list = cards(s, { page: 'city' })
    const noting = (c: any) => c.buttons.find((b: any) => b.command === 'note_clue')
    for (const c of list) expect(!!noting(c), c.id).toBe(!!seeds(s).find((x) => x.id === c.id).clue)
    const clue = list.find(noting)
    ok(s, 'note_clue', noting(clue).params)
    expect(s.state.facts).toContain('南路這週封路')
    expect(noting(cards(s, { page: 'city' }).find((c) => c.id === clue.id)).disabled).toBeTruthy()
  })

  it('推薦裡最多混兩則還沒追蹤的固定帳號；寫好的存著', async () => {
    const { s, fake, wait } = stage({ data: { accounts: DATA.accounts.map((x) => ({ ...x, perDay: 6 })) } })
    await wait(DAY)
    const r = await open(s, page(s))
    expect(sheet(user(fake, 'crowd')).filter((x) => x[1]!.includes('帳號「'))).toHaveLength(2)
    const fixed = r.cards.filter((c) => !c.keep)
    expect(fixed).toHaveLength(2)
    for (const c of fixed) expect(['喬安的衣櫃', '吧檯後面']).toContain(c.who.name)
    expect(cards(s).filter((c) => fixed.some((f) => f.id === c.id))).toHaveLength(2)
  })

  it('平台沒有動態的、住在訊息裡的沒有首頁；直播中要有人給才有', async () => {
    const { s } = stage({ platforms: [...PLATFORMS, { id: 'plane', name: '紙飛機', description: 'x', chat: true }] })
    expect(page(s, {}, 'plane').nav.map((n: any) => n.page)).toEqual(['dm'])
    expect(page(s, {}, 'reel').tabs.map((t: any) => t.label)).toEqual(['關注', '推薦', '同城'])
    expect(page(s, {}, 'reel').nav.map((n: any) => n.page)).toEqual(['home', 'post', 'me'])
    const live: GameModule = any({ id: 'livestream', name: 'x', tier: 'common', contributes: { feedLive: (_: unknown, a: any) => (a.platform === 'gram' ? [{ id: 'l1', who: { name: '夜燈' }, text: '唱歌', live: '1,204 人在看' }] : []) } })
    const on = stage({ modules: [live] }).s
    const tab = page(on).tabs.find((t: any) => t.label === '直播中')
    expect(block(page(on, { page: tab.id }), 'cards')).toMatchObject({ layout: 'rooms', cards: [{ id: 'l1', live: '1,204 人在看' }] })
  })
})

describe('單子與讀回來', () => {
  it('連續五頁沒有重複的人物與題材組合；長短的則數、問一句最多一列、求助最多一則、只丟一句配最短的', async () => {
    const { s, fake } = stage()
    const seen = new Set<string>()
    for (let i = 0; i < 5; i++) {
      await open(s, page(s))
      const rows = sheet(user(fake, 'crowd'))
      expect(rows).toHaveLength(8)
      for (const [, who, topic] of rows) {
        expect(seen.has(`${who}${topic}`)).toBe(false)
        seen.add(`${who}${topic}`)
      }
      const at = (n: number) => rows.map((x) => x[n]!)
      expect(['十字', '三十字', '七十字'].map((t) => at(4).filter((x) => x.startsWith(t)).length)).toEqual([2, 3, 3])
      expect(at(5).filter((x) => x === '問一句').length).toBeLessThanOrEqual(1)
      expect(at(3).filter((x) => x === '求助').length).toBeLessThanOrEqual(1)
      for (const r of rows) {
        if (r[3] === '求助') expect(r[5]).toBe('問一句')
        else expect(r[5]).toBe('直接停')
        if (r[3] === '只丟一句') expect(r[4]).toContain('十字')
      }
    }
    // 沒有寫長短的配方：整欄拿掉
    await open(s, page(s, {}, 'reel'))
    expect(user(fake, 'crowd')).not.toContain('長短')
    expect(sheet(user(fake, 'crowd'))[0]).toHaveLength(5)
  })

  it('送出去的：平台的寫法、帳號名（不給本名）、認識的人、最近的開頭、人物的描述與最近的筆記', async () => {
    const { s, fake, wait } = stage({ accounts: [GRAM], data: { accounts: DATA.accounts.map((x) => ({ ...x, perDay: 6 })) } })
    s.state.npcs[ZHOU]!.facts.push(...['剛換了病房', '買了冬瓜', '想養貓'].map((text, i) => any({ id: `z${i}`, text, turn: 0, importance: 3 })))
    await wait(DAY)
    await open(s, page(s, { page: 'follow' }))
    const said = user(fake, 'crowd')
    for (const t of ['小夏還沒睡', '周以寧', '句子短，愛用表情', '護理師的日常', '剛換了病房', '買了冬瓜', '想養貓', 'cafe']) expect(said, t).toContain(t)
    expect(said).not.toContain(s.state.protagonist.name)
    await open(s, page(s))
    await open(s, page(s))
    expect(user(fake, 'crowd')).toContain('第1則的內容')
    const none = stage()
    await open(none.s, page(none.s))
    expect(user(none.fake, 'crowd')).toContain('還沒有帳號')
  })

  it('太長切在句號；標籤去掉井號；不認得的圖用其他；想買什麼；編號重複、對不到的不要；種子的名字不看 AI 寫的；認識的人不當路人', async () => {
    const { s, wait } = stage({
      accounts: [GRAM], data: { accounts: DATA.accounts.map((x) => ({ ...x, perDay: 6 })) },
      crowd: () =>
        [
          { n: 1, who: '小夏還沒睡', text: `${'很長的一句話'.repeat(20)}。${'後面'.repeat(50)}`, tags: ['#夕陽', '海邊'], pic: 'nope', mood: 5, want: '玻璃杯', clue: true },
          { n: 1, who: '又一個', text: '重複的' }, { n: 9, who: '沒有這一列', text: '多的' }, { who: '沒寫編號', text: 'x' },
          { n: 2, who: '別的名字', text: '帳號自己的', want: '無' }, { n: 3, who: '周以寧', text: '像本人', want: null }, { n: 4, who: '路人', text: '' },
        ].map((x) => JSON.stringify(x)).join('\n'),
    })
    await wait(DAY)
    const r = await open(s, page(s))
    expect(r.cards).toHaveLength(3)
    const [a, b, c] = r.cards
    expect(a.text).toBe(`${'很長的一句話'.repeat(20)}。`)
    expect(a).toMatchObject({ tags: ['夕陽', '海邊'], pic: { scene: 'other' } })
    expect(a.who.name).toMatch(/^用戶\d{4}$/)
    expect(a.buttons.find((x: any) => x.run === 'say')).toMatchObject({ label: '想買', text: '想買玻璃杯' })
    expect(a.buttons.some((x: any) => x.command === 'note_clue')).toBe(false)
    expect(['喬安的衣櫃', '吧檯後面']).toContain(b.who.name)
    expect(b.buttons.some((x: any) => x.run === 'say')).toBe(false)
    expect(c.who.name).toMatch(/^用戶\d{4}$/)
  })
})

describe('一則貼文', () => {
  it('留言寫一次；自己留言之後有人回；名字是主角、帳號、認識的人的不要；沒有帳號時要先開', async () => {
    const wrote = ['小夏還沒睡', '周以寧', '南風', '半糖去冰', '一號桌', '木頭人', '小島', '海苔', '紙杯'].map((who) => JSON.stringify({ who, text: `${who}說的` })).join('\n')
    const { s, fake } = stage({ accounts: [GRAM], crowd: (u) => (/^\d+｜/m.test(u) ? answer(u) : wrote) })
    const card = (await open(s, page(s))).cards[0]
    ok(s, card.keep.command, card.keep.params)
    const read = () => page(s, card.open)
    expect(read().back).toBeTruthy()
    const r = await open(s, read())
    expect(r.items.length).toBeGreaterThanOrEqual(4)
    expect(r.items.length).toBeLessThanOrEqual(8)
    expect(r.items.map((x: any) => x.who)).not.toEqual(expect.arrayContaining(['周以寧']))
    expect(user(fake, 'crowd')).toContain(card.text)
    expect(user(fake, 'crowd')).toMatch(/who 是網友隨手取的暱稱，不可以寫這些名字：[^\n]*（主角認識的人，沒有來留言）。$/)
    expect(user(fake, 'crowd')).not.toMatch(/(^|\n)認識的人：/)
    expect(more(read())).toBeUndefined()
    const reply = block(read(), 'post').reply
    ok(s, reply.command, { ...reply.params, [reply.ask.param]: '好看' })
    expect(block(read(), 'post').comments.at(-1)).toMatchObject({ who: '小夏還沒睡', text: '好看', me: true })
    const back = await open(s, read())
    expect(back.items.length).toBeGreaterThanOrEqual(1)
    expect(back.items.length).toBeLessThanOrEqual(2)
    expect(user(fake, 'crowd')).toContain('好看')
    expect(user(fake, 'crowd')).not.toContain(s.state.protagonist.name)
    expect(more(read())).toBeUndefined()
    const guest = stage()
    const other = (await open(guest.s, page(guest.s))).cards[0]
    ok(guest.s, other.keep.command, other.keep.params)
    expect(now(guest.s, 'comment_post', { id: other.id, text: '好看' })).toMatchObject({ ok: false, reason: expect.stringContaining('帳號') })
    expect(block(page(guest.s, other.open), 'post').reply).toMatchObject({ run: 'go', to: { page: 'me' } })
    ok(guest.s, 'like_post', { id: other.id })
    ok(guest.s, 'follow_account', { id: other.id })
  })

  it('要付費的：價錢由引擎定、打開還是同一個；錢夠扣一次、不夠整個不算；每個版本都有', async () => {
    const run = async (money: number) => {
      const { s } = stage({ installed: ['free'], money })
      await runTurn(s, '走走')
      let locked: any
      for (let i = 0; i < 6 && !locked; i++) locked = (await open(s, page(s, {}, 'free'))).cards.find((c) => c.locked)
      expect(locked).toBeTruthy()
      ok(s, locked.keep.command, locked.keep.params)
      return { s, card: () => cards(s, {}, 'free').find((c) => c.id === locked.id) }
    }
    const rich = await run(1000)
    const lock = rich.card().locked
    expect(rich.card().pic.text).not.toContain('咖啡')
    ok(rich.s, lock.command, lock.params)
    expect(spentOf(rich.s.state)).toBeGreaterThanOrEqual(18)
    expect(spentOf(rich.s.state)).toBeLessThanOrEqual(88)
    expect(rich.card()).not.toHaveProperty('locked')
    expect(rich.card().pic.text).toContain('咖啡')
    expect(now(rich.s, lock.command, lock.params).ok).toBe(false)
    const paid = spentOf(rich.s.state)
    await regenerateTurn(rich.s)
    expect(spentOf(rich.s.state)).toBe(paid)
    expect(rich.card()).not.toHaveProperty('locked')
    const poor = await run(5)
    expect(now(poor.s, poor.card().locked.command, poor.card().locked.params)).toMatchObject({ ok: false, reason: expect.stringContaining('錢不夠') })
    expect(poor.card()).toHaveProperty('locked')
  })
})

describe('滑手機的時間', () => {
  const tag = (s: Session) => leaveDevice(s, 'phone').find((x) => x.panel.startsWith('feed'))
  const stress: GameModule = any({ id: 'body', name: 'x', tier: 'common', events: { x_stress: () => {} }, commands: [{ type: 'modify_stress', tier: 2, description: 'x', sources: ['system'], params: {}, resolve: (ctx: any, c: any) => void ctx.emit('x_stress', { delta: c.params.delta }) }] })

  it('要一頁五分鐘，拍照、發文照它們的分鐘；收起時變成一件事：推進時間、改壓力、判定摘要最多三句；送出後清空', async () => {
    const { s, fake, wait } = stage({ accounts: [GRAM], modules: [stress], data: { accounts: DATA.accounts.map((x) => ({ ...x, perDay: 6 })) } })
    await wait(DAY)
    expect(tag(s)).toBeUndefined()
    const seen = await open(s, page(s, { page: 'follow' }))
    ok(s, 'x_shoot')
    ok(s, 'publish_post', { account: 'g', text: '今天的光很好' })
    ok(s, 'comment_post', { id: seen.cards[0].id, text: '辛苦了' })
    expect(tag(s)).toMatchObject({ label: '滑手機 20 分鐘' })
    const t = s.state.time
    const r = await runStaged(s, '', [tag(s)!])
    expect(s.state.time).toBeGreaterThanOrEqual(t + 20)
    const facts = r.brief.facts.join('\n')
    for (const x of ['滑手機 20 分鐘', '以寧今天也值班', '辛苦了']) expect(facts).toContain(x)
    expect(user(fake, 'narration')).toContain('辛苦了')
    // 那一頁一半的貼文讓人放鬆
    const delta = s.state.events.filter((e) => e.type === 'x_stress').map((e) => any(e.payload).delta)
    expect(delta).toHaveLength(1)
    expect(delta[0]).toBeLessThan(0)
    expect(delta[0]).toBeGreaterThanOrEqual(-5)
    expect(tag(s)).toBeUndefined()
    await regenerateTurn(s)
    expect(tag(s)).toBeUndefined()
  })

  it('把小標籤拿掉：下一輪開始就不算了，不補；正文裡拍的、發的不算進來', async () => {
    const { s, told } = stage({ accounts: [GRAM] })
    await open(s, page(s))
    expect(tag(s)).toMatchObject({ label: '滑手機 5 分鐘' })
    await runTurn(s, '走走')
    expect(tag(s)).toBeUndefined()
    await told({ commands: [cmd('record_photo', { text: '路燈' })] })
    expect(tag(s)).toBeUndefined()
    await open(s, page(s))
    expect(tag(s)).toMatchObject({ label: '滑手機 5 分鐘' })
    await runTurn(s, '走走', { commands: [cmd('use_phone')] })
    expect(tag(s)).toBeUndefined()
  })
})

describe('陌生私訊', () => {
  const dms = (s: Session): any[] => st(s).dms
  const many = { accounts: [{ ...GRAM, fans: 50_000 }] }

  it('粉絲多才有；最多八封；沒回的三天後消失；沒有私訊功能的平台沒有；通知只寫種類', async () => {
    const none = stage({ accounts: [{ ...GRAM, fans: 0 }, { id: 'r', platform: 'reel', name: 'x', fans: 50_000 }] })
    await none.wait(3 * DAY)
    expect(dms(none.s)).toEqual([])
    const { s, wait } = stage(many)
    await wait(2 * DAY)
    expect(dms(s).length).toBeGreaterThan(0)
    expect(dms(s).every((d) => d.kind === '合作')).toBe(true)
    expect(page(s).nav.find((n: any) => n.page === 'dm').badge).toBe(dms(s).length)
    const notice = any(deviceViews(s).find((d) => d.tab.id === 'phone')).notices.find((n: any) => n.app === 'platform.app:gram')
    expect(notice.text).toContain('私訊')
    const old = dms(s).map((d) => d.id)
    await wait(3 * DAY)
    expect(dms(s).filter((d) => old.includes(d.id))).toEqual([])
    expect(dms(s).length).toBeLessThanOrEqual(8)
  })

  it('有現成第一句的那一種（AI-11）：打開不呼叫 AI；句子從資料挑，用過的不重複', async () => {
    const lines = ['您好，帳號有一筆異常登入。', '恭喜您中獎了，看到請回覆。', '在嗎？我換號了。']
    const { s, fake, wait } = stage({ ...many, data: { dms: [{ kind: '騙子', weight: 1, minFans: 0, hint: '想騙錢', lines: { 假客服: lines.slice(0, 1), 其他: lines.slice(1) } }] } })
    await wait(2 * DAY)
    expect(dms(s).length).toBeGreaterThanOrEqual(3)
    const calls = () => fake.calls.filter((c) => c.task === 'crowd').length
    const before = calls()
    const got: string[] = []
    for (const d of dms(s).slice(0, 3)) {
      const at = { page: 'dm', id: d.id }
      expect(more(page(s, at))).toEqual({ crowd: 'feed.dm', params: { id: d.id } })
      const r = await runCrowd(s, 'feed.dm', { id: d.id })
      expect(r.source).toBe('fallback')
      got.push((r.items[0] as any).text)
      expect(block(page(s, at), 'chat').rounds[0].lines).toEqual([{ who: 'them', text: got.at(-1) }])
    }
    expect([...got].sort()).toEqual([...lines].sort())
    expect(calls()).toBe(before)
    expect(dms(s)[0].who).toMatch(/^用戶\d{4}$/)
    eachBranchReplays(s)
  })

  it('打開才寫；材料有她發過的；回了不跑一輪、變成認識的人，落在訊息裡的那個對話；寫進故事那一輪重生成不會多一個人', async () => {
    const { s, fake, wait } = stage(many)
    ok(s, 'publish_post', { account: 'g', text: '今天的光很好', photo: 'p1' })
    await wait(DAY)
    const row = () => block(page(s, { page: 'dm' }), 'rows').rows
    const first = row()[0]
    expect(first.badge).toBe(1)
    const chat = () => block(page(s, first.open), 'chat')
    await open(s, page(s, first.open))
    for (const t of ['想找主角合作拍照的人', '今天的光很好', '窗邊側坐']) expect(user(fake, 'crowd')).toContain(t)
    expect(chat().rounds[0].lines).toMatchObject([{ who: 'them', text: '你好，看到你的照片很喜歡' }])
    expect(chat()).not.toHaveProperty('more')
    const n = Object.keys(s.state.npcs).length
    const send = chat().send
    expect(send).toMatchObject({ run: 'app', param: 'text', to: { app: expect.stringContaining('phone.messages'), page: 'chat', id: '阿拍' } })
    ok(s, send.command, { ...send.params, text: '你好，是什麼合作？' })
    expect(s.state.turn).toBe(1)
    const who = Object.values(s.state.npcs).find((x) => x.name === '阿拍')!
    expect(who.age).toBeGreaterThanOrEqual(18)
    expect(who.description).toContain('合作')
    expect(Object.keys(s.state.npcs)).toHaveLength(n + 1)
    expect(q(s, 'phone.contacts')).toContain(who.id)
    expect(block(message(s, { page: 'chat', id: who.id }), 'chat').rounds.flatMap((x: any) => [x.me, ...x.lines.map((l: any) => l.text)]).filter(Boolean))
      .toEqual(['你好，看到你的照片很喜歡', '你好，是什麼合作？'])
    // 私訊頁那一列改成開到訊息
    expect(row().find((r: any) => r.title === '阿拍')).toMatchObject({ open: { app: expect.stringContaining('phone.messages'), page: 'chat', id: who.id } })
    await runTurn(s, '走走')
    await regenerateTurn(s)
    expect(Object.values(s.state.npcs).filter((x) => x.name === '阿拍')).toHaveLength(1)
    expect(page(s, first.open).at.page).toBe('dm')
  })
  const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
})

describe('朋友圈（住在訊息 App 裡的平台）', () => {
  const circle = (s: Session) => message(s, { page: 'circle' })
  const list = (s: Session): any[] => block(circle(s), 'cards')?.cards ?? []
  const moments = (s: Session): any[] => st(s).circle ?? []
  const often = { data: { circle: { ...DATA.circle, perDay: 24 } } }

  it('沒有人發時一句話；聯絡人與在場過的人才會發，移除的、沒見過的不會；一天最多幾則；一次跳很多天每人最多一則', async () => {
    const quiet = stage({ contacts: [], data: { circle: { ...DATA.circle, perDay: 0 } } })
    expect(circle(quiet.s)).toMatchObject({ title: '泡泡圈', blocks: [{ kind: 'text' }] })
    const { s, wait } = stage({ ...often, contacts: [ZHOU, KEN] })
    s.state.npcs.seen = any({ id: 'seen', name: '阿青', age: 30, description: '鄰居', facts: [], lastSeenTurn: 0 })
    s.state.npcs.gone = any({ id: 'gone', name: '阿灰', age: 30, description: '鄰居', facts: [], lastSeenTurn: 0, removed: true })
    await wait(10 * DAY)
    expect(new Set(seeds(s, 'circle').map((x) => x.who))).toEqual(new Set([ZHOU, KEN, 'seen']))
    expect(seeds(s, 'circle')).toHaveLength(3)
    for (let i = 0; i < 23; i++) await wait(60)
    const days = seeds(s, 'circle').reduce((m, x) => m.set(Math.floor(x.at / DAY), (m.get(Math.floor(x.at / DAY)) ?? 0) + 1), new Map<number, number>())
    expect(Math.max(...days.values())).toBeLessThanOrEqual(4)
  })

  it('打開寫一次、之後不變；素材有題目、描述、關係、三條筆記；發過的人不給最近的事；名字由引擎填', async () => {
    const { s, fake, wait } = stage({ ...often, relations: { [ZHOU]: { affinity: 60, attitude: '很熟，常一起吃飯' } } })
    s.state.npcs[ZHOU]!.facts.push(...['剛換了病房', '買了冬瓜', '想養貓'].map((text, i) => any({ id: `z${i}`, text, turn: 0, importance: 3 })))
    await wait(DAY)
    const n = seeds(s, 'circle').length
    expect(n).toBeGreaterThan(0)
    const r = await open(s, circle(s))
    expect(r.cards).toHaveLength(n)
    expect(r.cards[0]).toMatchObject({ who: { name: '周以寧' }, text: '第1則的內容' })
    const rows = sheet(user(fake, 'crowd'))
    expect(rows[0]).toHaveLength(4)
    for (const t of ['周以寧', '很熟，常一起吃飯', '剛換了病房', '買了冬瓜', '想養貓', '泡泡圈']) expect(user(fake, 'crowd')).toContain(t)
    // AI-19：題目在前面；照試過的原文
    expect(user(fake, 'crowd')).toContain('單子（編號｜誰｜這一則要寫的題目｜他是什麼樣的人、最近的事，只用來抓口氣）：')
    expect(user(fake, 'crowd')).toContain('一個人剛好一則，第幾列就寫第幾則：n 是那個人的編號。每一則一定要寫那一列的題目；最近的事只有和題目有關時才提。')
    expect(more(circle(s))).toBeUndefined()
    const before = list(s).map((c) => c.text)
    await wait(DAY)
    await open(s, circle(s))
    // AI-19：發過的人單子上沒有最近的事、也沒有上次發過（給了它就照抄）
    const again = sheet(user(fake, 'crowd'))[0]!
    expect(again[3]).toContain('很熟，常一起吃飯')
    for (const t of ['剛換了病房', '買了冬瓜', '想養貓', '第1則的內容']) expect(user(fake, 'crowd')).not.toContain(t)
    expect(list(s).slice(-before.length).map((c) => c.text)).toEqual(before)
    // 沒有描述、沒有往來的人不會讓它壞掉
    const plain = stage({ ...often, contacts: [], bare: false })
    plain.s.state.npcs.x = any({ id: 'x', name: '阿青', age: 30, description: '', facts: [], lastSeenTurn: 0 })
    await plain.wait(DAY)
    await open(plain.s, circle(plain.s))
    expect(sheet(user(plain.fake, 'crowd'))[0]![3]).toContain('不清楚')
  })

  it('按讚、留言：不用帳號、用本名；只有作者回一則', async () => {
    const { s, fake, wait } = stage(often)
    await wait(DAY)
    const c = (await open(s, circle(s))).cards[0]
    ok(s, 'like_post', { id: c.id })
    const read = () => message(s, c.open)
    expect(more(read())).toBeUndefined()
    ok(s, 'comment_post', { id: c.id, text: '看起來好好吃' })
    expect(block(read(), 'post').comments).toMatchObject([{ who: s.state.protagonist.name, text: '看起來好好吃', me: true }])
    const r = await open(s, read())
    expect(r.items).toHaveLength(1)
    expect(block(read(), 'post').comments.at(-1).who).toBe('周以寧')
    expect(user(fake, 'crowd')).toContain('看起來好好吃')
    expect(list(s).find((x) => x.id === c.id)).toMatchObject({ liked: true })
  })

  it('主角發：誰按讚、誰留言發的當下就定好；時間到了才看得到、打開才寫；花十分鐘；失敗可以再試', async () => {
    let reply: string | null = '我不方便寫。'
    const friends = names(12, 'f')
    const { s, wait, fake } = stage({ contacts: [], relations: Object.fromEntries(friends.map((id) => [id, { affinity: 100, attitude: '很熟' }])), crowd: (u) => reply ?? answer(u) })
    for (const id of friends) s.state.npcs[id] = any({ id, name: `朋友${id}`, age: 30, description: '老同學', facts: [], lastSeenTurn: 0 })
    const post = circle(s).bar[0]
    expect(post).toMatchObject({ run: 'go', to: { page: 'circlePost' } })
    const form = block(message(s, post.to), 'form')
    expect(now(s, form.submit.command, {}).ok).toBe(false)
    ok(s, form.submit.command, { ...form.submit.params, text: '今天的晚霞', photo: 'p2' })
    const m = moments(s)[0]
    expect(m).toMatchObject({ text: '今天的晚霞', photo: 'p2' })
    // 好感 100：八成的人會按讚
    expect(m.likes.length).toBeGreaterThanOrEqual(6)
    expect(m.talk.length).toBeLessThanOrEqual(4)
    for (const t of m.talk) expect(m.likes.map((l: any) => l.who)).toContain(t.who)
    for (const l of [...m.likes, ...m.talk]) expect(l.after).toBeLessThanOrEqual(12)
    expect(leaveDevice(s, 'phone')).toMatchObject([{ label: '滑手機 10 分鐘' }])
    const mine = () => list(s).find((c) => c.id === m.id)
    const early = mine().counts.like
    await wait(13 * 60)
    expect(mine().counts.like).toBe(m.likes.length)
    expect(mine().counts.like).toBeGreaterThan(early)
    const read = () => message(s, mine().open)
    expect(m.talk.length).toBeGreaterThan(0)
    expect(await open(s, read())).toMatchObject({ source: 'none', reason: '我不方便寫。' })
    reply = null
    await open(s, read())
    for (const t of ['今天的晚霞', '傍晚的晚霞', '老同學', '很熟']) expect(user(fake, 'crowd')).toContain(t)
    expect(block(read(), 'post').comments).toHaveLength(m.talk.length)
    expect(more(read())).toBeUndefined()
    // 之後認識的人不補；同一個種子結果一樣
    s.state.npcs.late = any({ id: 'late', name: '新朋友', age: 30, description: '', facts: [], lastSeenTurn: 1 })
    await wait(DAY)
    expect(moments(s)[0].likes).toEqual(m.likes)
  })

  it('好感低的少按讚；沒有朋友照樣發得出去', () => {
    const count = (affinity: number) => {
      const ids = names(60, 'f')
      const { s } = stage({ contacts: [], relations: Object.fromEntries(ids.map((id) => [id, { affinity }])) })
      for (const id of ids) s.state.npcs[id] = any({ id, name: `朋友${id}`, age: 30, description: '', facts: [], lastSeenTurn: 0 })
      ok(s, 'post_circle', { text: '晚安' })
      return moments(s)[0].likes.length as number
    }
    const [low, mid, high] = [count(-100), count(0), count(100)]
    expect(low).toBeLessThan(mid)
    expect(mid).toBeLessThan(high)
    expect(low / 60).toBeLessThan(0.25)
    expect(high / 60).toBeGreaterThan(0.6)
    const { s } = stage({ contacts: [] })
    ok(s, 'post_circle', { text: '晚安' })
    expect(moments(s)).toMatchObject([{ likes: [], talk: [] }])
    expect(list(s)).toHaveLength(1)
  })

  it('正文裡發的（萃取）：主角在圈裡發會記、接上這一輪的照片；只寫平台名稱不記；別人的記成動態；撤銷', async () => {
    const { s, told, fake, album } = stage()
    const pc = s.state.protagonist.name
    const r = await told({ commands: [cmd('record_photo', { text: '一碗麵' }), cmd('record_post', { who: pc, platform: '泡泡圈', text: '自己煮的麵' })] }, '把麵拍下來發泡泡圈')
    expect(user(fake, 'extraction')).toContain('泡泡圈')
    expect(moments(s)).toMatchObject([{ text: '自己煮的麵', photo: album.at(-1).id }])
    expect(leaveDevice(s, 'phone')).toEqual([])
    undoChange(s, change(r, '自己煮的麵')!.eventId)
    expect(moments(s)).toEqual([])
    await told({ commands: [cmd('record_post', { who: pc, platform: '綠泡泡', text: '傳給朋友' }), cmd('record_post', { who: '主角', platform: '晨露', text: '發了一則' })] }, '看泡泡圈')
    expect(moments(s)).toEqual([])
    await told({ commands: [cmd('record_post', { who: '周以寧', platform: '泡泡圈', text: '值班看到日出' }), cmd('record_post', { who: '阿Ken', text: '新酒單' })] }, '看泡泡圈')
    // 阿Ken 有自己的帳號：記在帳號上
    expect(seeds(s, 'circle').filter((x) => x.fact === '值班看到日出')).toMatchObject([{ who: ZHOU }])
    expect(seeds(s, 'follow').filter((x) => x.fact === '新酒單')).toMatchObject([{ who: 'ken_acc' }])
  })

  it('從相簿發：按鈕帶到訊息 App，那一張先選好', () => {
    const { s } = stage()
    const b = any(moduleCtx(s)).gather('photoActions', { id: 'p2' }).flatMap((c: any) => c.value).find((x: any) => x.label.includes('泡泡圈'))
    expect(b).toMatchObject({ run: 'go', to: { app: 'phone.messages', page: 'circlePost' } })
    expect(block(message(s, b.to), 'form').fields.find((f: any) => f.key === 'photo').value).toBe('p2')
  })

  it('世界資料沒有朋友圈：沒有那一頁、沒有動態、萃取的說明沒有那一句', async () => {
    for (const o of [{ platforms: PLATFORMS.map(({ circle: _c, ...p }: any) => p) }, { data: { circle: undefined } }]) {
      const { s, told, wait, fake } = stage({ ...often, ...o })
      await wait(DAY)
      expect(seeds(s, 'circle')).toEqual([])
      expect(message(s)).not.toHaveProperty('nav')
      await told({}, '看晨露的動態')
      expect(user(fake, 'extraction')).toContain('record_post')
      expect(user(fake, 'extraction')).not.toContain('泡泡圈')
      expect(now(s, 'post_circle', { text: 'x' }).ok).toBe(false)
    }
  })
})

describe('提示詞、版本與存檔', () => {
  const prompts = (fake: { calls: any[] }) => fake.calls.filter((c) => c.task !== 'crowd').map((c) => `${c.task}\n${c.system}\n${c.user}`)

  it('沒碰手機的十輪：三種提示詞和沒載入時一字不差（用綠泡泡付錢、傳訊息也一樣）', async () => {
    const run = async (modules: GameModule[]) => {
      const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: '她用綠泡泡付了錢，傳了訊息給朋友。', extraction: '{}' }, modules, {
        world: (w: World) => any({ ...w, modules: { ...w.modules, platform: { platforms: PLATFORMS }, feed: DATA }, start: { ...w.start, modules: { phone: { contacts: [ZHOU] } } } }),
      })
      for (let i = 0; i < 10; i++) await runTurn(s, ['買菜', '用綠泡泡付了 16 元', '傳訊息給周以寧', '回家睡覺'][i % 4]!, { commands: [cmd('wait', { minutes: 300 })] })
      return prompts(fake)
    }
    const base = [phoneModule as GameModule]
    expect(await run([...base, platformModule as GameModule, feedModule as GameModule])).toEqual(await run(base))
  })

  it('發過朋友圈：下一輪有一句；三天內認識的人在場時有、不在場時沒有；第四天沒有', async () => {
    const { s, fake, wait } = stage()
    const said = () => user(fake, 'narration').includes('今天的晚霞')
    s.state.locationId = 'university'
    ok(s, 'post_circle', { text: '今天的晚霞', photo: 'p2' })
    await runTurn(s, '發呆')
    expect(said()).toBe(true)
    expect(user(fake, 'narration')).toContain('傍晚的晚霞')
    await runTurn(s, '發呆')
    expect(said()).toBe(false)
    await wait(DAY)
    s.state.locationId = s.world.characters[ZHOU]!.locationId!
    await runTurn(s, '回家')
    expect(said()).toBe(true)
    await wait(3 * DAY)
    await runTurn(s, '在家')
    expect(said()).toBe(false)
  })

  it('App 裡發的、按的在每個版本都在；正文寫的跟著那個版本；存讀檔、重播一致', async () => {
    const { s, told, wait } = stage({ accounts: [GRAM] })
    await wait(DAY)
    await told({ commands: [cmd('record_post', { who: '周以寧', platform: '泡泡圈', text: '值班看到日出' })] }, '看泡泡圈')
    ok(s, 'post_circle', { text: '晚安' })
    const card = (await open(s, page(s))).cards[0]
    ok(s, card.keep.command, card.keep.params)
    ok(s, 'comment_post', { id: card.id, text: '好看' })
    await regenerateTurn(s)
    expect(seeds(s, 'circle').some((x) => x.fact === '值班看到日出')).toBe(false)
    const app = () => { expect(st(s).circle).toMatchObject([{ text: '晚安' }]); expect(seeds(s).find((x) => x.id === card.id).comments).toHaveLength(1) }
    app()
    switchVersion(s, turnVersions(s)[0]!.versionId)
    expect(seeds(s, 'circle').some((x) => x.fact === '值班看到日出')).toBe(true)
    app()
    expect(coreOf(saveAndLoad(s).state)).toEqual(coreOf(s.state))
    eachBranchReplays(s)
    rewindTurn(s)
    app()
  })

  it('沒載入訊息、關係、相簿、帳務時照跑', async () => {
    const { s, wait } = stage({ bare: true, accounts: [{ ...GRAM, fans: 50_000 }] })
    await wait(6 * DAY)
    for (const at of [{}, { page: 'follow' }, { page: 'city' }]) if (more(page(s, at))) await open(s, page(s, at))
    expect(cards(s, { page: 'city' }).length).toBeGreaterThan(0)
    expect(page(s, { page: 'dm' }).at.page).toBe('dm')
  })
})

describe('審查 2026-12-23（M9a-director）', () => {
  const FREE = { id: 'f', platform: 'free', name: 'xx' }
  const paid = () => stage({ accounts: [FREE], installed: ['free'], followed: ['pay'], data: { accounts: [{ id: 'pay', platform: 'free', name: '付費號', text: 'x', fans: 500, perDay: 6, topics: ['甲', '乙', '丙', '丁'] }] } })

  it('解鎖過的付費貼文：重新判定、倒回再等之後還是解開的，寫好的字在，不能再扣一次', async () => {
    for (const how of ['rejudge', 'rewind'] as const) {
      const x = paid()
      await x.wait(DAY)
      await open(x.s, page(x.s, { page: 'follow' }, 'free'))
      const { id } = cards(x.s, { page: 'follow' }, 'free').find((c) => c.locked)
      ok(x.s, 'unlock_post', { id })
      ok(x.s, 'like_post', { id })
      const spent = spentOf(x.s.state)
      const before = structuredClone(seeds(x.s).find((k) => k.id === id))
      if (how === 'rejudge') await rejudgeTurn(x.s)
      else {
        rewindTurn(x.s)
        await x.wait(DAY)
      }
      expect(seeds(x.s).filter((k) => k.id === id), how).toEqual([expect.objectContaining({ paid: before.paid, liked: true, text: before.text })])
      expect(now(x.s, 'unlock_post', { id }).ok, how).toBe(false)
      expect(spentOf(x.s.state), how).toBe(spent)
      eachBranchReplays(x.s)
    }
  })

  it('寫好第一句的私訊：重新判定之後名字與那一句還在', async () => {
    const x = stage({ accounts: [{ ...GRAM, fans: 50_000 }] })
    await x.wait(2 * DAY)
    const { id } = st(x.s).dms[0]
    await open(x.s, page(x.s, { page: 'dm', id }))
    const d = structuredClone(st(x.s).dms.find((k: any) => k.id === id))
    expect(d.text).toBeDefined()
    await rejudgeTurn(x.s)
    expect(st(x.s).dms.filter((k: any) => k.id === id)).toEqual([expect.objectContaining({ who: d.who, text: d.text })])
    eachBranchReplays(x.s)
  })

  it('正文記的朋友圈：刪掉的再記一次不回來，留言過的只有一則、留言還在；別人的動態也是', async () => {
    const mine = { commands: [cmd('record_post', { who: '主角', platform: '泡泡圈', text: '今天的晚霞' })] }
    for (const act of ['delete', 'comment'] as const) {
      const x = stage()
      await x.told(structuredClone(mine), '發泡泡圈')
      const { id } = st(x.s).circle[0]
      if (act === 'delete') ok(x.s, 'delete_moment', { id })
      else ok(x.s, 'comment_post', { id, text: '謝謝大家' })
      x.next.extraction = structuredClone(mine)
      const r = await reextractTurn(x.s)
      expect(r.warnings.join()).not.toContain('對不上')
      expect(st(x.s).circle.map((m: any) => [m.text, m.mine.length]), act).toEqual(act === 'delete' ? [] : [['今天的晚霞', 1]])
      eachBranchReplays(x.s)
    }
    const x = stage({ accounts: [GRAM] })
    const theirs = { commands: [cmd('record_post', { who: '周以寧', platform: '泡泡圈', text: '下班了' })] }
    await x.told(structuredClone(theirs), '看泡泡圈')
    await open(x.s, message(x.s, { page: 'circle' }))
    const k = seeds(x.s, 'circle')[0]
    ok(x.s, 'like_post', { id: k.id })
    ok(x.s, 'comment_post', { id: k.id, text: '辛苦了' })
    x.next.extraction = structuredClone(theirs)
    await reextractTurn(x.s)
    expect(seeds(x.s, 'circle')).toEqual([expect.objectContaining({ id: k.id, liked: true, comments: [expect.objectContaining({ text: '辛苦了' })] })])
    eachBranchReplays(x.s)
  })

  it('帳號名含主角本名：帳號名不重複一截，其他地方的本名寫「主角」', () => {
    const ctx = any({ state: { protagonist: { name: '林夏', aliases: [] } } })
    expect(mask(ctx, '帳號「星光・林夏」。朋友叫她林夏', '星光・林夏')).toBe('帳號「星光・林夏」。朋友叫她主角')
    expect(mask(ctx, '帳號「summer」。朋友叫她林夏', 'summer')).toBe('帳號「summer」。朋友叫她summer')
    expect(mask(ctx, '朋友叫她林夏', undefined)).toBe('朋友叫她主角')
  })

  it('倒回之後，倒回掉的那一輪後面滑的手機不算進重玩的那一輪', async () => {
    const x = stage({ accounts: [GRAM] })
    await x.wait(60)
    await open(x.s, page(x.s))
    expect(leaveDevice(x.s, 'phone')).toHaveLength(1)
    rewindTurn(x.s)
    await x.wait(60)
    expect(leaveDevice(x.s, 'phone')).toEqual([])
    eachBranchReplays(x.s)
  })
})

describe('別人的貼文出圖', () => {
  it('鍵跟著內容走；只有認識的人、圖上拍得到他才帶人', async () => {
    const x = stage({ followed: ['zhouzhou'] })
    const starters = cards(x.s)
    expect(starters.map((c) => c.pic.draw)).toEqual([{ id: expect.stringContaining('s:gram:start:0:'), at: x.s.state.time, place: '天空' }, { id: expect.any(String), at: x.s.state.time }])
    expect(cards(x.s).map((c) => c.pic.draw.id)).toEqual(starters.map((c) => c.pic.draw.id))

    await x.wait(DAY)
    await open(x.s, page(x.s, { page: 'follow' }))
    const seed = seeds(x.s, 'follow').find((k) => k.who === 'zhouzhou' && k.text)
    const draw = () => cards(x.s, { page: 'follow' }).find((c) => c.id === seed.id).pic.draw
    const before = draw()
    expect(before).not.toHaveProperty('by')
    seed.me = true
    expect(draw().by).toBe(ZHOU)
    seed.text = '換了內容'
    expect(draw().id).not.toBe(before.id)
    expect(cards(x.s, { page: 'follow' }).find((c) => c.id === seed.id).pic).not.toHaveProperty('adult')
    seed.pic = 'nude'
    expect(cards(x.s, { page: 'follow' }).find((c) => c.id === seed.id).pic.adult).toBe(true)
    seed.picText = ''
    expect(draw()).toBeUndefined()
  })

  it('付費鎖著的沒有 draw，解開才有', async () => {
    const x = stage({ accounts: [{ id: 'f', platform: 'free', name: 'xx' }], installed: ['free'], followed: ['pay'], data: { accounts: [{ id: 'pay', platform: 'free', name: '付費號', text: 'x', fans: 500, perDay: 6, topics: ['甲', '乙', '丙', '丁'] }] } })
    await x.wait(DAY)
    await open(x.s, page(x.s, { page: 'follow' }, 'free'))
    const locked = cards(x.s, { page: 'follow' }, 'free').find((c) => c.locked)
    expect(locked.pic).toEqual({ scene: 'cafe', text: '付費內容' })
    ok(x.s, 'unlock_post', { id: locked.id })
    expect(cards(x.s, { page: 'follow' }, 'free').find((c) => c.id === locked.id).pic.draw.id).toContain(locked.id)
  })
})
