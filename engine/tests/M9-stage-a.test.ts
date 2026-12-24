// M9a 舞台的整合測試（dev/work/M9-wiring.md A 段；附錄 C 階段 10；M9-overview §3–§6）：魔都迷途的世界包與 lustincity.modules
// （登錄 photos、platform、feed 之後，資料是 M9-stage-data A 段）、假 AI。編號對著工單的十四條。
// 平台、帳號都用名稱或資料裡的關係去找，不寫死 id。偶遇、主動傳訊息、上班途中的事改成 0（結果固定）。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { runAction } from '../src/pipeline/actions'
import { runInstant, turnChanges } from '../src/pipeline/changes'
import { crowdCard, runCrowd } from '../src/pipeline/crowd'
import { appView, deviceViews, leaveDevice } from '../src/pipeline/device'
import { availablePanels, runStaged } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { createSession, moduleCtx, type Session } from '../src/pipeline/session'
import { saveGame } from '../src/pipeline/timeline'
import { regenerateTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const HOUR = 60
const DAY = 24 * HOUR
const ZHOU = 'roommate_zhou'
const XQ = 'org_xingqiao'
const NEW = ['photos', 'platform', 'feed', 'livestream']
/** 9 月 1 日是第 1 天；10 月 1 日是第 31 天、11 月 1 日是第 62 天 */
const day = (n: number, h = 0) => (n - 1) * DAY + h * HOUR

type Patch = (w: any) => void
const startAt = (locationId: string): Patch => (w) => void (w.start.locationId = locationId)
const bank = (amount: number): Patch => (w) => void (w.start.modules.economy.accounts = w.start.modules.economy.accounts.map((a: any) => ({ ...a, balance: a.id === 'bank' ? amount : a.balance })))
const calm: Patch = (w) => {
  for (const e of w.modules.organization.events) e.chance = 0
  for (const t of w.modules.encounters.tables) t.chance = 0
  w.modules.phone.proactive = { ...w.modules.phone.proactive, perDay: 0 }
  for (const p of Object.values<any>(w.modules.phone.people ?? {})) delete p.perDay
}

/** 假的社群 AI：有單子的照單子寫；其他的給九個人各一句 */
const crowd = (user: string): string => {
  const list = [...user.matchAll(/^(\d+)｜/gm)].map((m) => m[1]!)
  if (list.length) return list.map((n) => JSON.stringify({ n: Number(n), who: `網友${n}`, text: `第${n}則的內容`, tags: ['日常'], pic: 'cafe', picText: '一杯咖啡', mood: 1 })).join('\n')
  return ['路過看風景', '半糖去冰', '一號桌', '南風', '木頭人', '小島', '海苔', '紙杯', '樓下的樹'].map((who) => JSON.stringify({ who, text: `${who}說的` })).join('\n')
}

function stage(o: { patches?: Patch[]; without?: string[] } = {}) {
  if (!o.without) for (const id of NEW) expect(lustincity.modules.map((m) => m.id), id).toContain(id)
  const next: { narration?: string; extraction: Record<string, unknown>; crowd?: string } = { extraction: {} }
  const { session: s, fake } = testSession(
    {
      intent: '{"commands":[]}',
      narration: () => next.narration ?? '她照自己的步調過了這段時間。',
      extraction: () => {
        const e = next.extraction
        next.extraction = {}
        return JSON.stringify({ narrativeLine: '過了一會兒', facts: [], ...e })
      },
      summarization: JSON.stringify({ text: '這段日子的摘要。', keyFacts: [], facts: [] }),
      crowd: (r: any) => {
        const t = next.crowd ?? crowd(r.user)
        delete next.crowd
        return t
      },
    },
    lustincity.modules.filter((m) => !o.without?.includes(m.id)) as GameModule[],
    {
      world: (w: World): World => {
        const x = structuredClone(any(w))
        for (const p of [calm, ...(o.patches ?? [])]) p(x)
        return x
      },
    },
  )
  const ui = (type: string, params: object = {}) => runTurn(s, '', { commands: [{ type, params: any(params) }] })
  const wait = (minutes: number) => ui('wait', { minutes })
  const until = async (t: number) => (t > s.state.time ? wait(t - s.state.time) : undefined)
  /** 玩家打一句話，正文與萃取照給的 */
  const told = (extraction: object, input = '走走', narration = '她照自己的步調過了這段時間。') => {
    next.extraction = extraction as Record<string, unknown>
    next.narration = narration
    return runTurn(s, input)
  }
  const last = (task: string) => fake.calls.filter((c) => c.task === task).at(-1)?.user ?? ''
  return { s, fake, next, ui, wait, until, told, last }
}

const c = (type: string, params: object = {}) => ({ type, params })
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const now = (s: Session, type: string, params: object = {}) => runInstant(s, { type, params: any(params) })
const ok = (s: Session, type: string, params: object = {}) => expect(now(s, type, params), type).toEqual({ ok: true })
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type).map((e) => any(e.payload))
const total = (s: Session): number => q(s, 'economy.balance')
/** 平台的 id：用名稱找 */
const P = (s: Session, name: string): string => q(s, 'platform.find', name).id
const phone = (s: Session) => any(deviceViews(s).find((d) => d.tab.id === 'phone'))
const icon = (s: Session, name: string) => phone(s).apps.find((a: any) => a.id === `platform.app:${P(s, name)}`)
const page = (s: Session, name: string, at: object = {}) => any(appView(s, 'platform.app', { key: P(s, name), ...at }))
const message = (s: Session, at: object = {}) => any(appView(s, 'phone.messages', at))
const album = (s: Session, at: object = {}) => any(appView(s, 'photos.album', at))
const block = (v: any, kind: string) => v.blocks.find((b: any) => b.kind === kind)
const cards = (v: any): any[] => block(v, 'cards')?.cards ?? []
const more = (v: any) => (v.blocks.find((b: any) => b.more) as any)?.more
const open = async (s: Session, v: any) => { const m = more(v); const r = await runCrowd(s, m.crowd, m.params); return { ...r, cards: r.items.map((x) => any(crowdCard(s, m.crowd, x, m.params))) } }
/** 照表單現在的值送出 */
const submit = (s: Session, form: any, values: object = {}) => ok(s, form.submit.command, { ...form.submit.params, ...Object.fromEntries(form.fields.map((f: any) => [f.key, f.value ?? ''])), ...values })
const account = (s: Session, name: string, title: string): any => {
  submit(s, block(page(s, name, { page: 'me' }), 'form'), { name: title })
  return q(s, 'platform.accounts', P(s, name)).at(-1)
}
const acc = (s: Session, id: string) => q(s, 'platform.account', id)
const feed = (s: Session) => any(s.state.modules.feed)
/** 拍一張（或錄一段），描述立刻補上 */
const shoot = async (x: ReturnType<typeof stage>, o: { text?: string; level?: number; clip?: number } = {}): Promise<string> => {
  submit(x.s, block(album(x.s, album(x.s).bar[0].to), 'form'), o.clip ? { clip: String(o.clip) } : {})
  const id = q(x.s, 'photos.list')[0].id
  x.next.crowd = JSON.stringify({ text: o.text ?? '逆光的窗邊', pic: 'window', level: o.level ?? 1, camera: 4, why: '' })
  const m = more(album(x.s, { page: 'photo', id }))
  expect((await runCrowd(x.s, m.crowd, m.params)).source).toBe('ai')
  return id
}
const publish = (s: Session, a: any, values: object) => { submit(s, block(any(appView(s, 'platform.app', { key: a.platform, page: 'post', id: a.id })), 'form'), values); return q(s, 'platform.posts', a.id).at(-1) }
const system = (s: Session, type: string, params: Record<string, unknown>) => resolveCommands(s, [any({ id: `sys.${type}.${s.state.nextSeq}`, type, params, source: 'system', tier: 2 })], { ambient: false })
/** 系統送某個職位的邀約、介面簽下（直接進到那個職位） */
async function hire(x: ReturnType<typeof stage>, position: 'assistant' | 'streamer') {
  const org = q(x.s, 'organization.get', XQ)
  const p = org.positions.find((y: any) => y.id === position)
  system(x.s, 'offer_contract', { template: p.contract, party: XQ, partyName: org.name, position, positionTitle: p.title, terms: q(x.s, 'organization.terms', XQ) })
  const r = await x.ui('sign_contract', { offer: q(x.s, 'contract.offers').find((y: any) => y.party === XQ).id })
  expect(r.rejected).toEqual([])
  expect(q(x.s, 'organization.memberOf', XQ).position).toBe(position)
}
const contractOf = (s: Session) => q(s, 'contract.active', XQ)[0]
const bankRows = (s: Session): any[] => any(availablePanels(s)).find((p: any) => p.id === 'economy.finance').sections.find((x: any) => x.id === 'income')?.rows ?? []
const consistent = (s: Session) => { eachBranchReplays(s); expect(coreOf(saveAndLoad(s).state)).toEqual(coreOf(s.state)) }

it('資料：沒有問題；開局的桌面有裝好的平台、相簿與應用商店；助理約不再寫每班就入帳', () => {
  const { s } = stage()
  expect(s.kernel.dataProblems(s.world)).toEqual([])
  for (const n of ['小紅書', '抖音', 'B站']) expect(icon(s, n), n).toBeTruthy()
  for (const n of ['X', 'OnlyFans', 'Telegram', '微信', '夜蝶直播']) expect(icon(s, n), n).toBeUndefined()
  const ids = phone(s).apps.map((a: any) => a.id)
  for (const id of ['phone.messages', 'photos.album', 'platform.store']) expect(ids.some((x: string) => x.startsWith(id)), id).toBe(true)
  const wage = any(s.world.modules).contract.templates.find((t: any) => t.id === 'assistant_basic').clauses.map((x: any) => x.text).join()
  expect(wage).not.toContain('每班結束即入帳')
  expect(wage).toContain('28')
})

it('1. 從零開始：看兩頁 → 拍照 → 開帳號 → 看效果 → 發文 → 睡一覺：讚與粉絲長好、有留言', async () => {
  const x = stage()
  const { s } = x
  expect(cards(page(s, '小紅書')).length).toBeGreaterThan(0)
  const first = await open(s, page(s, '小紅書'))
  const second = await open(s, page(s, '小紅書'))
  expect(first.cards.length + second.cards.length).toBeGreaterThanOrEqual(12)
  expect(new Set([...first.cards, ...second.cards].map((y) => y.id)).size).toBe(first.cards.length + second.cards.length)
  const photo = await shoot(x)
  const a = account(s, '小紅書', '小夏還沒睡')
  expect(a).toMatchObject({ name: '小夏還沒睡', fans: 0 })
  const form = () => block(page(s, '小紅書', { page: 'post', id: photo }), 'form')
  expect(form().fields.find((f: any) => f.key === 'photo').value).toBe(photo)
  x.next.crowd = JSON.stringify({ level: 1, fit: 2, tags: ['#滬漂'] })
  const seen = await runCrowd(s, form().preview.crowd, { ...form().submit.params, photo, text: '今天的光很好' })
  expect(seen.source).toBe('ai')
  submit(s, form(), { photo, text: '今天的光很好' })
  const post = () => q(s, 'platform.posts', a.id)[0]
  expect(post()).toMatchObject({ text: '今天的光很好', photo, level: 1, fit: 2, tags: ['滬漂'] })
  const early = post().now
  expect(page(s, '小紅書', { page: 'posted', id: post().id }).blocks[0].kind).toBe('numbers')
  await x.wait(9 * HOUR)
  expect(post().now.likes).toBeGreaterThan(early.likes)
  await x.wait(3 * DAY)
  expect(post().now).toMatchObject({ views: post().goal.views, likes: post().goal.likes, fans: post().goal.fans })
  expect(acc(s, a.id).fans).toBe(post().goal.fans)
  const mine = () => page(s, '小紅書', { page: 'mine', id: post().id })
  expect((await open(s, mine())).items.length).toBeGreaterThan(0)
  expect(block(mine(), 'post').comments.length).toBeGreaterThan(0)
  consistent(s)
})

it('2. 過警告線三次 → 限流 → 到期恢復；看過效果還是發到封禁線 → 停用 → 到期恢復', async () => {
  const x = stage()
  const { s } = x
  const def = q(s, 'platform.find', '小紅書')
  const { limitDays, stopDays } = any(s.world.modules).platform.rules
  const a = account(s, '小紅書', '小夏還沒睡')
  const state = () => q(s, 'platform.standing', a.id)
  const warm = await shoot(x, { level: def.warn })
  const hot = await shoot(x, { level: def.ban })
  for (let i = 1; i <= 3; i++) {
    publish(s, a, { photo: warm, text: `第${i}則` })
    // 滿三次：限流，警告清空
    expect(state()).toMatchObject(i < 3 ? { state: '正常', warns: i } : { state: '限流中', warns: 0 })
  }
  await x.wait(limitDays * DAY + 10)
  expect(state().state).toBe('正常')
  // 沒看效果：只多記一次警告，不停用
  const other = account(s, '抖音', '另一個')
  publish(s, other, { photo: hot, text: '沒看效果' })
  expect(q(s, 'platform.standing', other.id)).toMatchObject({ state: '正常', warns: 1 })
  x.next.crowd = JSON.stringify({ level: def.ban, fit: 1, tags: [] })
  const form = block(page(s, '小紅書', { page: 'post', id: a.id }), 'form')
  await runCrowd(s, form.preview.crowd, { ...form.submit.params, photo: hot, text: '看過了' })
  expect(publish(s, a, { photo: hot, text: '看過了' })).toMatchObject({ removed: true, goal: { views: 0, fans: 0 } })
  expect(state().state).toBe('停用中')
  expect(now(s, 'publish_post', { account: a.id, text: '再發' }).ok).toBe(false)
  await x.wait(stopDays * DAY + 10)
  expect(state().state).toBe('正常')
  consistent(s)
})

it('3. 周以寧的動態：打開寫成文字 → 留言 → 收起手機 → 下一輪有這兩件事，時間與壓力對', async () => {
  const x = stage()
  const { s } = x
  const his = any(s.world.modules).feed.accounts.find((a: any) => a.npc === ZHOU)
  const site = q(s, 'platform.find', his.platform).name
  for (let i = 0; i < 10 && !feed(s).seeds.some((y: any) => y.who === his.id); i++) await x.wait(DAY)
  const follow = () => page(s, site, { page: 'follow' })
  expect((await open(s, follow())).source).toBe('ai')
  const card = cards(follow()).find((y) => y.who.name === his.name)
  expect(card).toBeTruthy()
  account(s, site, '小夏還沒睡')
  const reply = block(page(s, site, card.open), 'post').reply
  ok(s, reply.command, { ...reply.params, [reply.ask.param]: '值班辛苦了' })
  const [tag, ...rest] = leaveDevice(s, 'phone')
  expect(rest).toEqual([])
  expect(tag!.label).toContain('5 分鐘')
  const [t, stress] = [s.state.time, q(s, 'body.stress') ?? any(s.state.modules.body).stress]
  const r = await runStaged(s, '', [tag!])
  expect(s.state.time).toBeGreaterThanOrEqual(t + 5)
  for (const w of [his.name, '值班辛苦了']) expect(r.brief.facts.join('\n'), w).toContain(w)
  expect(x.last('narration')).toContain('值班辛苦了')
  expect(q(s, 'body.stress') ?? any(s.state.modules.body).stress).toBeLessThanOrEqual(stress)
  expect(leaveDevice(s, 'phone')).toEqual([])
  consistent(s)
})

it('4. 陌生私訊 → 回覆 → 變成人物與聯絡人，對話在訊息裡；重生成沒有多一個人', async () => {
  const x = stage()
  const { s } = x
  const a = account(s, '小紅書', '小夏還沒睡')
  ok(s, 'edit_account', { account: a.id, fans: 40_000 })
  await x.wait(2 * DAY)
  const rows = () => block(page(s, '小紅書', { page: 'dm' }), 'rows').rows
  // 「騙子」那一種第一句用現成的（AI-11），這一條要看 AI 寫的
  const row = rows().filter((r: any) => any(s.state.modules.feed).dms.find((d: any) => d.id === r.id).kind !== '騙子').at(-1)
  const to = row.open
  const v = () => page(s, '小紅書', to)
  x.next.crowd = '{"who":"阿拍","text":"你好，看到你的照片很喜歡"}'
  expect((await open(s, v())).source).toBe('ai')
  const { send } = block(page(s, '小紅書', to), 'chat')
  const n = Object.keys(s.state.npcs).length
  ok(s, send.command, { ...send.params, [send.param]: '你好，是什麼合作？' })
  const who = Object.values(s.state.npcs).find((y) => y.name === '阿拍')!
  expect(who.age).toBeGreaterThanOrEqual(18)
  expect(Object.keys(s.state.npcs)).toHaveLength(n + 1)
  expect(q(s, 'phone.contacts')).toContain(who.id)
  expect(block(message(s, { page: 'chat', id: who.id }), 'chat').rounds.at(-1).me).toBe('你好，是什麼合作？')
  // 下一輪把對話寫進故事；重生成那一輪
  await x.wait(60)
  await regenerateTurn(s)
  expect(Object.values(s.state.npcs).filter((y) => y.name === '阿拍')).toHaveLength(1)
  consistent(s)
})

it('5. 應用商店：下載 X、簡介放連結帶粉絲過去；夜蝶提到才出現、拿到邀請碼才能裝', async () => {
  const x = stage()
  const { s } = x
  const store = (name: string) => any(appView(s, 'platform.store', {})).blocks[0].rows.find((r: any) => r.id === P(s, name))
  const b = store('X').button
  expect(b.label).toBe('下載')
  ok(s, b.command, b.params)
  expect(icon(s, 'X')).toBeTruthy()
  expect(store('X').button).toMatchObject({ run: 'go' })
  const [from, to] = [account(s, '小紅書', '小夏還沒睡'), account(s, 'X', 'xiaxia')]
  ok(s, 'edit_account', { account: from.id, fans: 20_000 })
  ok(s, 'set_link', { account: from.id, link: to.id })
  ok(s, 'set_link', { account: to.id, link: from.id })
  publish(s, from, { text: '看我的簡介' })
  await x.wait(4 * DAY)
  const gained = acc(s, from.id).fans - 20_000
  const carried = acc(s, to.id).fans
  expect(gained).toBeGreaterThan(0)
  // 一成，再乘那個帳號自己的漲粉倍率（剛開的約 0.63）
  expect(Math.abs(carried - gained * 0.1 * q(s, 'platform.growth', to.id))).toBeLessThanOrEqual(Math.max(2, gained * 0.02))
  // 夜蝶
  expect(store('夜蝶直播')).toBeUndefined()
  await x.told({ commands: [c('know_platform', { name: '夜蝶', description: '說關就關的站' })] }, '聽她講夜蝶')
  expect(store('夜蝶直播').button.disabled).toContain('邀請碼')
  await x.told({ commands: [c('know_platform', { name: '夜蝶', invited: true })] }, '跟她要夜蝶的邀請碼')
  expect(store('夜蝶直播').button).not.toHaveProperty('disabled')
  ok(s, store('夜蝶直播').button.command, store('夜蝶直播').button.params)
  expect(icon(s, '夜蝶直播')).toBeTruthy()
  await regenerateTurn(s)
  expect(icon(s, 'X')).toBeTruthy()
  consistent(s)
})

it('6. 簽主播約 → 有工作室的帳號；解約 → 收走，自己的還在', async () => {
  const x = stage({ patches: [startAt('fsic_15f_studio'), bank(100_000)] })
  const { s } = x
  const { platform, fans } = any(s.world.modules).platform.studio
  const mine = account(s, q(s, 'platform.find', platform).name, '小夏還沒睡')
  await hire(x, 'streamer')
  const theirs = q(s, 'platform.accounts', platform).find((a: any) => a.org === XQ)
  expect(theirs.fans).toBeGreaterThanOrEqual(fans[0])
  expect(theirs.fans).toBeLessThanOrEqual(fans[1])
  expect(q(s, 'platform.standing', theirs.id).state).toBe('正常')
  await x.ui('terminate_contract', { contract: contractOf(s).id })
  expect(contractOf(s)).toBeUndefined()
  expect(q(s, 'platform.standing', theirs.id).state).toBe('已封')
  expect(acc(s, theirs.id).stopped.why).toContain('星橋')
  expect(q(s, 'platform.standing', mine.id).state).toBe('正常')
  consistent(s)
})

it('7. 不碰手機的十輪：三種提示詞和登錄之前一字不差；一次跳十天、再過兩個月，存檔不會一直長', async () => {
  const run = async (without?: string[]) => {
    const x = stage(without ? { without } : {})
    const lines: [string, string][] = [['整理房間', '她把行李箱攤開，衣服一件件掛好。'], ['去樓下買早餐，用微信付了 16 元', '她用微信付了 ¥16，拎著豆漿上樓。'], ['傳訊息給周以寧說晚點回去', '她打了一行字傳過去，周以寧回了個表情。'], ['試穿 XL 的外套', '外套是 XL 的，袖子蓋過了手背。'], ['睡覺', '她很快睡著了。']]
    for (let i = 0; i < 10; i++) await x.told({}, ...lines[i % lines.length]!)
    await x.wait(DAY)
    return { ...x, prompts: x.fake.calls.map((y) => `${y.task}\n${y.system}\n${y.user}`) }
  }
  const x = await run()
  expect(x.fake.calls.some((y) => String(y.task) === 'crowd')).toBe(false)
  expect(x.prompts).toEqual((await run(NEW)).prompts)
  await x.wait(10 * DAY)
  const size = () => NEW.reduce((n, id) => n + JSON.stringify(x.s.state.modules[id] ?? null).length, 0)
  expect(size()).toBeLessThan(30_000)
  for (let i = 0; i < 60; i++) await x.wait(DAY)
  expect(size()).toBeLessThan(60_000)
})

/** 這幾條看的是發薪，不是營業時段：工作室整天開著（沒開時上班會先等到開門，AI-56） */
const allDay = (w: any) => void delete w.modules.hours.places.fsic_15f_studio.open

it('8. M8 的存檔讀得進來：沒有帳號、種子、待發薪水，手機照常；助理下一班起才開始累積，之前領的不變', async () => {
  const x = stage({ patches: [startAt('fsic_15f_studio'), allDay], without: NEW })
  await hire(x, 'assistant')
  const data = JSON.parse(JSON.stringify(saveGame(x.s))) as ReturnType<typeof saveGame>
  for (const st of [data.state, data.timeline.root.state]) {
    for (const id of NEW) delete st.modules[id]
    for (const k of ['incomes', 'wages']) delete any(st.modules.economy)[k]
  }
  const money = total(x.s)
  const s = createSession({ world: x.s.world, prompts: x.s.prompts, ai: x.s.ai, modules: lustincity.modules as GameModule[], state: data.state, timeline: data.timeline })
  expect(q(s, 'platform.accounts')).toEqual([])
  expect(feed(s)?.seeds ?? []).toEqual([])
  expect(q(s, 'economy.wage', XQ)).toBeNull()
  expect(total(s)).toBe(money)
  expect(cards(page(s, '小紅書')).length).toBeGreaterThan(0)
  expect(message(s).title).toBeTruthy()
  await runTurn(s, '', { commands: [{ type: 'wait', params: { minutes: 3 * HOUR } }] })
  const before = total(s)
  await runAction(s, 'occupation.work')
  expect(total(s)).toBe(before)
  expect(q(s, 'economy.wage', XQ).owed).toBeGreaterThan(0)
  eachBranchReplays(s)
})

describe('每月發薪', () => {
  /** 平日中午上一班；週末不上 */
  const month = async (x: ReturnType<typeof stage>, from: number, to: number) => {
    for (let d = from; d <= to; d++) {
      if ((d - 1) % 7 >= 5) continue
      await x.until(day(d, 12))
      const r = await runAction(x.s, 'occupation.work')
      expect(r.rejected, `第 ${d} 天`).toEqual([])
    }
  }

  it('9. 助理從開局做到第一次發薪：每班錢包不變、待發變多；先入帳再扣房租；判定摘要有一句；離職當場結清', async () => {
    const x = stage({ patches: [startAt('fsic_15f_studio'), allDay] })
    const { s } = x
    await x.until(day(3, 9))
    await hire(x, 'assistant')
    await x.until(day(3, 12))
    const money = total(s)
    await runAction(s, 'occupation.work')
    expect(total(s)).toBe(money)
    const first = q(s, 'economy.wage', XQ).owed
    expect(first).toBeGreaterThan(0)
    expect(q(s, 'economy.wage', XQ).next.at).toBe(day(28))
    await month(x, 4, 26)
    const owed = q(s, 'economy.wage', XQ).owed
    expect(owed).toBeGreaterThan(first * 10)
    expect(q(s, 'core.calendar.entries').filter((e: any) => e.title.includes('發薪'))).toMatchObject([{ start: day(28) }])
    await x.until(day(27, 20))
    const r = await x.wait(8 * HOUR)
    expect(r.brief.facts.join('\n')).toMatch(/發薪/)
    expect(evs(s, 'wage_paid')).toMatchObject([{ ref: XQ, amount: owed }])
    expect(q(s, 'economy.wage', XQ)?.owed ?? 0).toBe(0)
    await x.until(day(31, 9))
    // 房租在發薪之後扣，扣得到
    expect(evs(s, 'bill_overdue').filter((e) => e.bill.name.includes('租'))).toEqual([])
    await x.until(day(31, 12))
    await runAction(s, 'occupation.work')
    const left = q(s, 'economy.wage', XQ).owed
    const had = total(s)
    await x.ui('terminate_contract', { contract: contractOf(s).id })
    expect(evs(s, 'wage_paid').at(-1)).toMatchObject({ ref: XQ, amount: left })
    expect(total(s)).toBe(had + left)
    expect(q(s, 'economy.wage', XQ)?.owed ?? 0).toBe(0)
    eachBranchReplays(s)
  })

  it('10. 合租房照第 3 天上工、一週五班做四個月：房租沒有逾期', async () => {
    const x = stage({ patches: [startAt('fsic_15f_studio'), allDay] })
    await x.until(day(3, 9))
    await hire(x, 'assistant')
    await month(x, 3, 122)
    await x.until(day(124))
    expect(evs(x.s, 'wage_paid').length).toBe(4)
    expect(evs(x.s, 'bill_overdue').map((e) => e.bill.name).filter((n: string) => n.includes('租'))).toEqual([])
  }, 120_000)
})

it('11. 收費群：正文開群 → 只記一次 → Telegram 出現 → 傳影片、有人回 → 下個月入帳 → 正文又傳了一張 → 玩家改人數、搬到微信 → 沒管就變少', async () => {
  const x = stage()
  const { s } = x
  const a = account(s, '小紅書', '小夏還沒睡')
  ok(s, 'edit_account', { account: a.id, fans: 40_000 })
  await x.until(day(5, 12))
  const money = total(s)
  await x.told({ commands: [c('earn', { amount: 1200, what: '夜貓群第一期' }), c('add_income', { name: '夜貓群', price: 30, count: 40, every: 'month', where: 'Telegram', note: '每晚一張照片' })] }, '在 Telegram 開一個收費群', '四十個人付了錢進來。')
  expect(total(s)).toBe(money + 1200)
  expect(evs(s, 'income_paid')).toEqual([])
  const income = () => q(s, 'economy.incomes')[0]
  expect(income()).toMatchObject({ name: '夜貓群', count: 40, next: { at: day(35) } })
  expect(icon(s, 'Telegram')).toBeTruthy()
  const list = () => block(page(s, 'Telegram', { page: 'groups' }), 'rows').rows
  expect(list().map((r: any) => r.title)).toEqual(['夜貓群'])
  const group = () => page(s, 'Telegram', list()[0].open)
  // 錄一段傳進去
  const video = await shoot(x, { text: '在窗邊轉了一圈', clip: 15 })
  const send = block(page(s, 'Telegram', block(group(), 'chat').attach.to), 'form')
  submit(s, send, { photo: video, text: '今晚的' })
  expect(block(group(), 'chat').rounds.at(-1)).toMatchObject({ me: '今晚的', pic: { clip: '0:15' } })
  expect((await open(s, group())).items.length).toBeGreaterThan(0)
  expect(block(group(), 'chat').rounds.at(-1).lines.length).toBeGreaterThan(0)
  // 下個月：照原本的人數入帳，之後多幾個人（照公式）
  await x.until(day(36, 12))
  expect(evs(s, 'income_paid').filter((e) => e.name === '夜貓群')).toMatchObject([{ count: 40, tx: { amount: 1200 } }])
  const { perDay, keep, price } = any(s.world.modules).platform.groups
  const grown = 40 + Math.floor((Math.sqrt(acc(s, a.id).fans) * Math.min(1, price / 30) - 40) * perDay * Math.min(30, keep))
  expect(grown).toBeGreaterThan(40)
  expect(income().count).toBe(grown)
  // 正文裡又傳了一張
  await x.told({ commands: [c('record_photo', { text: '床頭燈下的側臉' }), c('sent_to_group', { group: '夜貓群', text: '晚安', media: 'photo' })] }, '拍一張傳到群裡', '她拍了一張，傳到群裡。')
  const written = () => block(group(), 'chat').rounds.some((r: any) => r.pic?.text === '床頭燈下的側臉')
  expect(written()).toBe(true)
  // 玩家在銀行改人數、改平台
  const press = (label: string, value: unknown) => { const b = bankRows(s).find((r) => r.id === income().id).buttons.find((y: any) => y.label === label); ok(s, b.command.type, { ...b.command.params, [b.ask.param]: value }) }
  press('改人數', 30)
  press('改平台', '微信')
  expect(income()).toMatchObject({ count: 30, where: '微信' })
  expect(icon(s, 'Telegram')).toBeUndefined()
  const row = () => block(message(s), 'rows').rows.find((r: any) => r.title === '夜貓群')
  const rounds = () => block(message(s, row().open), 'chat').rounds
  expect(rounds()).toHaveLength(2)
  await regenerateTurn(s)
  expect(income()).toMatchObject({ count: 30, where: '微信' })
  // App 裡傳的在每個版本都有；正文寫的只跟著那個版本
  expect(rounds().map((r: any) => r.me)).toEqual(['今晚的'])
  switchVersion(s, turnVersions(s)[0]!.versionId)
  expect(rounds()).toHaveLength(2)
  // 不管它：之後的每一期都變少，照常入帳
  await x.until(day(66, 12))
  await x.until(day(97, 12))
  const paid = evs(s, 'income_paid').filter((e) => e.name === '夜貓群')
  expect(paid).toHaveLength(3)
  expect(income().count).toBeLessThan(30)
  consistent(s)
})

it('12. 朋友圈：聯絡人發了 → 打開寫成文字 → 按讚、留言有人回 → 從相簿發一張 → 下一輪正文知道 → 之後有讚有留言 → 重生成都還在', async () => {
  const friends = ['roommate_zhou', 'bartender_ken', 'resident_xu', 'startup_jiang', 'ops_fang', 'laundry_he', 'guard_liang', 'consultant_ye']
  const x = stage({
    patches: [(w) => {
      w.start.modules.phone.contacts = friends
      w.start.modules.relations = Object.fromEntries(friends.map((id) => [id, { affinity: 100, trust: 50, attitude: '很熟' }]))
      w.modules.feed.circle.perDay = 1
    }],
  })
  const { s } = x
  const name = q(s, 'platform.find', '微信').circle.name
  const nav = message(s).nav.find((n: any) => n.label === name)
  const circle = () => message(s, { page: nav.page })
  await x.wait(3 * DAY)
  const r = await open(s, circle())
  expect(r.cards.length).toBeGreaterThan(0)
  const his = cards(circle())[0]
  expect(friends.map((id) => s.world.characters[id]!.name)).toContain(his.who.name)
  const like = his.buttons.find((b: any) => b.command === 'like_post')
  ok(s, like.command, like.params)
  const read = () => message(s, his.open)
  const { reply } = block(read(), 'post')
  ok(s, reply.command, { ...reply.params, [reply.ask.param]: '早點睡' })
  await open(s, read())
  expect(block(read(), 'post').comments.map((y: any) => [y.who, !!y.me])).toEqual([[s.state.protagonist.name, true], [his.who.name, false]])
  // 從相簿發：三則，一定有人留言
  const photo = await shoot(x, { text: '傍晚的晚霞' })
  const b = [...block(album(s, { page: 'photo', id: photo }), 'post').card.buttons].find((y: any) => y.label.includes(name))
  expect(b.to.app).toContain('phone.messages')
  const { app: _app, ...at } = b.to
  submit(s, block(message(s, at), 'form'), { text: '今天的晚霞' })
  for (const text of ['第二則', '第三則']) ok(s, 'post_circle', { text })
  await x.told({}, '發呆')
  expect(x.last('narration')).toMatch(/第三則/)
  await x.wait(13 * HOUR)
  const mine = () => cards(circle()).filter((y) => y.who.name === s.state.protagonist.name)
  expect(mine()).toHaveLength(3)
  expect(mine().reduce((n, y) => n + y.counts.like, 0)).toBeGreaterThan(0)
  const said = mine().find((y) => more(message(s, y.open)))
  expect(said).toBeTruthy()
  expect((await open(s, message(s, said.open))).items.length).toBeGreaterThan(0)
  const talk = () => block(message(s, said.open), 'post').comments.length
  expect(talk()).toBeGreaterThan(0)
  const n = talk()
  await regenerateTurn(s)
  expect(mine()).toHaveLength(3)
  expect(talk()).toBe(n)
  expect(cards(circle()).find((y) => y.id === his.id)).toMatchObject({ text: his.text, liked: true })
  consistent(s)
})

it('13. 每月整筆：變化那一行有表 → 按了記下 → 下個月入帳；沒按就沒有；兩個月沒往來就停', async () => {
  const deal = '主角答應老顧每個月 1 號收他給的 ¥3,000'
  const x = stage()
  const { s } = x
  await x.told({ majorDecisions: [deal] }, '答應他')
  const line = () => turnChanges(s).find((l) => l.kind === 'decision')!
  const form = any(line().form)
  expect(form.label).toBe('記成固定收入')
  ok(s, form.command, { ...form.params, ...Object.fromEntries(form.fields.map((f: any) => [f.key, f.value ?? ''])) })
  expect(q(s, 'economy.incomes')).toMatchObject([{ amount: 3000, every: 'month', next: { at: day(31) } }])
  const name = q(s, 'economy.incomes')[0].name
  const paid = (y: Session) => evs(y, 'income_paid').filter((e) => e.name === name)
  await x.until(day(32))
  expect(paid(s)).toMatchObject([{ tx: { amount: 3000 } }])
  // 11 月 1 日離記下那天 61 天：沒有往來，不入帳、結束
  await x.until(day(63))
  expect(paid(s)).toHaveLength(1)
  expect(q(s, 'economy.incomes')).toEqual([])
  const none = stage()
  await none.told({ majorDecisions: [deal] }, '答應他')
  await none.until(day(32))
  expect(q(none.s, 'economy.incomes')).toEqual([])
  expect(evs(none.s, 'income_paid')).toEqual([])
})

it('14. X 到一千粉之後：這個月有發文，下個月 1 日入帳；沒發文就沒有', async () => {
  const x = stage()
  const { s } = x
  ok(s, 'install_app', { platform: P(s, 'X') })
  const a = account(s, 'X', 'xiaxia')
  ok(s, 'edit_account', { account: a.id, fans: 5000 })
  const sub = q(s, 'platform.find', 'X').paid
  await x.until(day(20, 12))
  publish(s, a, { text: '九月的一則' })
  const paid = () => evs(s, 'income_paid').filter((e) => e.ref === `paid:${a.id}`)
  await x.until(day(30, 23))
  expect(paid()).toEqual([])
  const count = Math.floor(Math.sqrt(acc(s, a.id).fans) * sub.perRoot)
  await x.until(day(31, 9))
  expect(paid()).toHaveLength(1)
  expect(Math.abs(paid()[0].tx.amount - count * sub.price * (1 - q(s, 'platform.find', 'X').cut))).toBeLessThanOrEqual(sub.price)
  await x.until(day(62, 9))
  expect(paid()).toHaveLength(1)
  consistent(s)
})
