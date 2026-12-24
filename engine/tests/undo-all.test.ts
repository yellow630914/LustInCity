// 每一項紀錄都能單獨撤銷，一個決定帶出的一起退（ADR 0070；INV-13、INV-93、INV-134）。
// 分不出是不是同一筆、照扣的付款，在那一行提醒（ADR 0068 第 4 點）。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { Kernel } from '../src/kernel/kernel'
import { diff, revert } from '../src/kernel/revert'
import { CORE_MODULES } from '../src/modules/core'
import { runAction } from '../src/pipeline/actions'
import { answerCommand, runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { runStaged } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { reextractTurn, regenerateTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const NAR = '櫃台的人把東西推過來，燈管嗡嗡響著，窗外有車開過去。'.repeat(3)
const REWIND = '回到這一輪之前'

/** 真的模組與世界資料；主角在 at，銀行卡有十萬；沒有偶遇、沒有主動的訊息 */
function stage(at: string, time = 10 * 60, more?: (x: any) => void) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.start = { ...x.start, locationId: at, time }
    for (const a of x.start.modules.economy.accounts) if (a.id === 'bank') a.balance = 100_000
    for (const t of x.modules.encounters.tables) t.chance = 0
    for (const e of x.modules.organization.events) e.chance = 0
    x.modules.phone.proactive = { ...x.modules.phone.proactive, perDay: 0 }
    for (const p of Object.values<any>(x.modules.phone.people ?? {})) delete p.perDay
    more?.(x)
    return x
  }
  const { session: s } = testSession(
    { intent: () => JSON.stringify({ commands: next.intent.splice(0) }), narration: NAR, extraction: () => JSON.stringify({ narrativeLine: '在現場', facts: [], commands: next.extraction }) },
    lustincity.modules,
    { world },
  )
  const q = (name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
  const say = (input: string, intent: unknown[] = [], extraction: unknown[] = []) => {
    next.intent = intent
    next.extraction = extraction
    return runTurn(s, input)
  }
  return { s, next, q, say, sign: (offer: string, extra: object = {}) => ({ type: 'sign_contract', params: { offer }, ...extra }) }
}

/** 撤銷之後要回到原樣的東西：模組狀態、等回答的卡 */
const things = (s: Session) => structuredClone({ modules: s.state.modules, pending: s.state.pending })
const lineOf = (s: Session, text: string) => {
  const hit = turnChanges(s).find((l) => l.kind === 'change' && l.text.includes(text))
  expect(hit, `本輪變化裡沒有「${text}」：${turnChanges(s).map((l) => l.text).join('｜')}`).toBeTruthy()
  return hit!
}

/** 主角在 2307 看過房，手上有租約的邀約（這一輪也過去了） */
async function withLease() {
  const x = stage('fsic_2307')
  await runAction(x.s, 'housing.rent')
  await x.say('再看一眼。')
  const offer = x.q('contract.offers').find((o: any) => o.subject === 'fsic_2307')
  return { ...x, offer }
}

describe('簽約：撤銷那一行，押金、預付、住處、門禁卡一起退', () => {
  it('玩家的話簽的：整個回到簽之前，邀約還在；各行標已撤銷；紀要不再寫；之後可以再簽', async () => {
    const x = await withLease()
    const before = things(x.s)
    await x.say('我租了，現在就簽。', [x.sign(x.offer.id)])
    expect(x.q('housing.homes')).toContain('fsic_2307')
    const line = lineOf(x.s, `簽下${x.offer.title}`)
    expect(line.undoable).toBe(true)
    // 先說清楚會一起退什麼
    expect(line.undoes!.join('、')).toMatch(/押金/)
    expect(line.undoes!.join('、')).toMatch(/成了主角的住處/)

    expect(undoChange(x.s, line.eventId)).toMatchObject({ ok: true })
    expect(things(x.s)).toEqual(before)
    expect(turnChanges(x.s).filter((l) => l.undoable)).toEqual([])
    for (const w of [`簽下${x.offer.title}`, '押金', '成了主角的住處']) expect(lineOf(x.s, w)).toMatchObject({ undone: true })
    expect(lineOf(x.s, `簽下${x.offer.title}`).notice).toBeUndefined()
    expect(x.s.state.records.at(-1)!.facts.join('、')).not.toMatch(/簽下|押金|住處/)
    eachBranchReplays(x.s)

    await x.say('還是簽了吧。', [x.sign(x.offer.id)])
    expect(x.q('housing.homes')).toContain('fsic_2307')
    eachBranchReplays(x.s)
  })

  it('帶出來的每一筆錢可以單獨撤銷；單獨退過的，撤銷簽約時不會退兩次；住處跟著簽約走，寫明原因', async () => {
    const x = await withLease()
    const had = x.q('economy.balance')
    await x.say('我租了，現在就簽。', [x.sign(x.offer.id)])
    const paid = had - x.q('economy.balance')
    const deposit = lineOf(x.s, '押金')
    expect(deposit.undoable).toBe(true)
    expect(lineOf(x.s, '成了主角的住處')).toMatchObject({ undoable: false, undoWhy: expect.stringContaining(`跟著「簽下${x.offer.title}」一起撤銷`) })
    expect(undoChange(x.s, deposit.eventId).ok).toBe(true)
    const back = had - x.q('economy.balance')
    expect(back).toBeGreaterThan(0)
    expect(back).toBeLessThan(paid)
    expect(x.q('housing.homes')).toContain('fsic_2307')
    expect(undoChange(x.s, lineOf(x.s, `簽下${x.offer.title}`).eventId).ok).toBe(true)
    expect(x.q('economy.balance')).toBe(had)
    expect(x.q('housing.homes')).not.toContain('fsic_2307')
    eachBranchReplays(x.s)
  })

  it('按鈕簽的、確認卡按的也一樣', async () => {
    const x = await withLease()
    const before = things(x.s)
    await runStaged(x.s, '', [any({ label: '簽字', command: x.sign(x.offer.id) })])
    expect(undoChange(x.s, lineOf(x.s, `簽下${x.offer.title}`).eventId).ok).toBe(true)
    expect(things(x.s)).toEqual(before)
    eachBranchReplays(x.s)

    const y = await withLease()
    const r = await y.say('好像也行……', [y.sign(y.offer.id, { ask: true })])
    const clean = { ...things(y.s), pending: [] }
    await runTurn(y.s, '', { commands: [answerCommand(r.pending[0]!.id, 'confirm')] })
    expect(undoChange(y.s, lineOf(y.s, `簽下${y.offer.title}`).eventId).ok).toBe(true)
    // 玩家回答過了：卡不會回來
    expect(things(y.s)).toEqual(clean)
    eachBranchReplays(y.s)
  })

  it('重新生成、切換版本、再記一次、存讀檔：撤銷跟著那一版；讀檔之後（沒有快照）也能撤銷', async () => {
    const x = await withLease()
    await x.say('我租了，現在就簽。', [x.sign(x.offer.id)])
    const signed = () => x.q('housing.homes').includes('fsic_2307')
    // 判定的結果重生成正文時不變：撤銷是原本那一版的
    undoChange(x.s, lineOf(x.s, `簽下${x.offer.title}`).eventId)
    expect(signed()).toBe(false)
    await regenerateTurn(x.s)
    expect(signed()).toBe(true)
    const [first, second] = turnVersions(x.s)
    switchVersion(x.s, first!.versionId)
    expect(signed()).toBe(false)
    switchVersion(x.s, second!.versionId)
    expect(signed()).toBe(true)
    await reextractTurn(x.s)
    const loaded = saveAndLoad(x.s)
    expect(turnChanges(loaded)).toEqual(turnChanges(x.s))
    expect(undoChange(loaded, lineOf(loaded, `簽下${x.offer.title}`).eventId).ok).toBe(true)
    expect(any(moduleCtx(loaded)).query('housing.homes')).not.toContain('fsic_2307')
    eachBranchReplays(loaded)
    expect(any(moduleCtx(saveAndLoad(loaded))).query('housing.homes')).not.toContain('fsic_2307')
  })

  it('這之間又花了別的錢：只退簽約的那幾筆', async () => {
    const x = await withLease()
    const had = x.q('economy.balance')
    await x.say('簽了，再去買個宵夜。', [x.sign(x.offer.id)], [{ type: 'spend', params: { amount: 45, what: '宵夜' } }])
    expect(undoChange(x.s, lineOf(x.s, `簽下${x.offer.title}`).eventId).ok).toBe(true)
    expect(x.q('economy.balance')).toBe(had - 45)
    expect(lineOf(x.s, '宵夜')).toMatchObject({ undoable: true, undone: false })
    eachBranchReplays(x.s)
  })
})

describe('其他的決定', () => {
  it('入職：職位、合約一起退；解約：回到還在職', async () => {
    const x = stage('fsic_15f_studio', 19 * 60)
    await runAction(x.s, 'organization.apply')
    await x.say('讓我想想。')
    const offer = x.q('contract.offers')[0]
    const before = things(x.s)
    await x.say('好，我簽。', [x.sign(offer.id)])
    expect(x.q('organization.memberOf', 'org_xingqiao')).toBeTruthy()
    expect(undoChange(x.s, lineOf(x.s, `簽下${offer.title}`).eventId).ok).toBe(true)
    expect(things(x.s)).toEqual(before)

    await x.say('還是簽了。', [x.sign(x.q('contract.offers')[0].id)])
    const working = things(x.s)
    await x.say('我要解約，今天就走。', [{ type: 'terminate_contract', params: { contract: x.q('organization.memberOf', 'org_xingqiao').contract } }])
    expect(x.q('organization.memberOf', 'org_xingqiao')).toBeFalsy()
    expect(undoChange(x.s, lineOf(x.s, '終止').eventId).ok).toBe(true)
    expect(things(x.s).modules).toEqual(working.modules)
    eachBranchReplays(x.s)
  })

  it('答應療程之後，萃取又補了內容、扣了訂金：撤銷答應，後面依賴它的一起退；只想退錢就只撤那一筆', async () => {
    const x = stage('fsic_2307')
    const before = x.q('economy.balance')
    const go = () => x.say('好，就做鼻型微調。', [{ type: 'accept_treatment', params: { treatment: '鼻型微調' } }], [{ type: 'record_treatment', params: { name: '鼻型微調', status: 'accepted', said: '好，就做鼻型微調', price: 15000, paid: 3000 } }])
    const clean = things(x.s)
    await go()
    const cards = () => any(x.s.state.modules.treatment).items as unknown[]
    expect(cards()).toHaveLength(1)
    expect(x.q('economy.balance')).toBe(before - 3000)
    const line = lineOf(x.s, '決定做')
    expect(line.undoes!.join('、')).toContain('3,000')
    // 訂金那一筆自己也有撤銷
    expect(lineOf(x.s, '3,000')).toMatchObject({ undoable: true })
    expect(undoChange(x.s, line.eventId).ok).toBe(true)
    expect(x.q('economy.balance')).toBe(before)
    expect(any(things(x.s).modules).treatment).toEqual(any(clean.modules).treatment)
    eachBranchReplays(x.s)
  })

  it('買東西：撤銷拿到的東西，錢一起退、紀要也不再寫；錢可以單獨退，東西還在；讀檔後一樣', async () => {
    const x = stage('fsic_b1_cvs')
    const had = x.q('economy.balance')
    const things0 = things(x.s)
    const r = await x.say('買杯咖啡。', [{ type: 'buy', params: { shop: 'shop_cvs', item: '咖啡', account: 'bank' } }])
    expect(x.q('economy.balance')).toBe(had - 18)
    const fact = '在整點便利店買了咖啡×1（¥18）'
    expect(r.brief.facts).toContain(fact)
    expect(x.s.state.records.at(-1)!.text).toContain(fact)
    const rows = turnChanges(x.s).filter((l) => l.kind === 'change' && l.text.includes('咖啡'))
    expect(rows.map((l) => [l.undoable, l.undoes?.length ?? 0])).toEqual([[true, 0], [true, 1]])
    const loaded = saveAndLoad(x.s)
    // 只退錢：東西與紀要都還在
    expect(undoChange(loaded, rows[0]!.eventId).ok).toBe(true)
    expect(any(moduleCtx(loaded)).query('economy.balance')).toBe(had)
    expect(loaded.state.records.at(-1)!.text).toContain(fact)
    expect(undoChange(loaded, rows[1]!.eventId).ok).toBe(true)
    expect(any(moduleCtx(loaded)).query('economy.balance')).toBe(had)
    // 退掉東西：錢一起
    expect(undoChange(x.s, rows[1]!.eventId).ok).toBe(true)
    expect(things(x.s)).toEqual(things0)
    for (const s of [loaded, x.s]) {
      expect(s.state.records.at(-1)!.text).not.toContain('咖啡')
      eachBranchReplays(s)
    }
  })

  it('買清單沒列的：撤銷鈕一樣在拿到的東西那一行，記進清單的那一樣也一起退', async () => {
    const x = stage('fsic_b1_cvs')
    const before = things(x.s)
    await x.say('買碗餛飩。', [{ type: 'buy', params: { shop: 'shop_cvs', item: '鮮肉餛飩', price: 15, account: 'bank' } }])
    const got = lineOf(x.s, '新物品')
    expect(got.undoes!.join('、')).toMatch(/花了 ¥15/)
    expect(undoChange(x.s, got.eventId).ok).toBe(true)
    expect(things(x.s)).toMatchObject({ pending: [], modules: { inventory: before.modules.inventory, economy: before.modules.economy } })
    expect(turnChanges(x.s).filter((l) => l.text.includes('鮮肉餛飩')).every((l) => l.undone)).toBe(true)
    eachBranchReplays(x.s)
  })

  it('收進來的錢已經花掉、退了會變成負的：那一行寫明是哪個帳戶，指向「回到這一輪之前」', async () => {
    const x = stage('fsic_2307')
    const cash = any(x.s.state.modules.economy).accounts.find((a: any) => a.id === 'cash').balance
    await x.say('收下，然後全部花掉。', [], [
      { type: 'earn', params: { amount: 500, what: '小費', account: 'cash' } },
      { type: 'spend', params: { amount: cash + 500, what: '一桌菜', account: 'cash' } },
    ])
    const [got, spent] = [lineOf(x.s, '小費'), lineOf(x.s, '一桌菜')]
    expect(got.undoable).toBe(false)
    expect(got.undoWhy).toBe(`現金裡的錢已經用掉了，退不回去，要退就「${REWIND}」`)
    expect(got.rewindOnly).toBe(true)
    // 撤得了的沒有這個欄位
    expect(spent).not.toHaveProperty('rewindOnly')
    // 先退掉花的那一筆，就退得了
    expect(undoChange(x.s, spent.eventId).ok).toBe(true)
    expect(undoChange(x.s, lineOf(x.s, '小費').eventId).ok).toBe(true)
    eachBranchReplays(x.s)
  })

  it('退不了的：後面已經用到它（簽了約又上了一班），那一行寫明原因，指向「回到這一輪之前」', async () => {
    const x = stage('fsic_15f_studio', 19 * 60)
    await runAction(x.s, 'organization.apply')
    await x.say('讓我想想。')
    const offer = x.q('contract.offers')[0]
    await x.say('好，我簽，今晚就上班。', [x.sign(offer.id), { type: 'work_shift', params: { hours: 3 } }])
    const worked = turnChanges(x.s).find((l) => /上班|上了/.test(l.text))
    expect(worked, turnChanges(x.s).map((l) => l.text).join('｜')).toBeTruthy()
    const line = lineOf(x.s, `簽下${offer.title}`)
    expect(line.undoable).toBe(false)
    expect(line.undoWhy).toContain('已經用到它')
    expect(line.undoWhy).toContain(REWIND)
    expect(line.rewindOnly).toBe(true)
    const was = things(x.s)
    expect(undoChange(x.s, line.eventId)).toMatchObject({ ok: false, reason: expect.stringContaining(REWIND) })
    expect(things(x.s)).toEqual(was)
  })
})

// ---- 用測試模組看規則本身 ----

const PACT = 'test.pact'
/** pact：一個決定（undo: true），帶出一筆扣款（自己有退法）、一件看得到的整理、一件看不到的；touch：動到它做出來的東西；daily：每天系統扣 5 元 */
const pact: GameModule = {
  id: PACT,
  name: '約定（測試）',
  tier: 'common',
  initState: () => ({ gold: 100, pacts: [], tags: ['a'], log: [] }),
  events: {
    pact_made: {
      reduce(st, e) {
        const s = any(st.modules[PACT])
        s.pacts.push({ id: e.payload.id, who: e.payload.who, seen: 0 })
        s.tags = s.tags.filter((t: string) => t !== 'a')
      },
      summary: (e) => `和${String(e.payload.who)}約定`,
      undo: true,
    },
    gold_paid: {
      reduce: (st, e) => void (any(st.modules[PACT]).gold -= Number(e.payload.n)),
      summary: (e) => `付了 ${String(e.payload.n)}`,
      undo: (ctx, e) => void ctx.emit('gold_back', { n: e.payload.n }),
    },
    gold_back: { reduce: (st, e) => void (any(st.modules[PACT]).gold += Number(e.payload.n)) },
    badge_given: { reduce: (st) => void any(st.modules[PACT]).tags.push('badge'), summary: () => '拿到名牌', undo: true },
    pact_logged: { reduce: (st) => void any(st.modules[PACT]).log.push('x') },
    pact_touched: { reduce: (st, e) => void (any(st.modules[PACT]).pacts.find((p: any) => p.id === e.payload.id).seen += 1), summary: () => '看了一眼約定' },
    tag_set: { reduce: (st, e) => void (any(st.modules[PACT]).tags = [e.payload.tag]), summary: (e) => `標籤：${String(e.payload.tag)}` },
  },
  commands: [
    {
      type: 'make_pact', tier: 2, sources: ['extraction', 'intent', 'ui'], label: '約定', description: '約定', params: {},
      resolve(ctx, cmd) {
        ctx.emit('pact_made', { id: `p${ctx.state.nextSeq}`, who: cmd.params.who })
        ctx.dispatch('pay_gold', { n: 30 })
        ctx.dispatch('give_badge')
      },
    },
    {
      // 重大決定；訂閱替它付一筆
      type: 'big_pact', tier: 1, sources: ['extraction', 'intent', 'ui'], label: '大約定', description: '大約定', params: {},
      confirm: (_ctx, cmd) => ({ title: `和${String(cmd.params.who)}約定`, summary: '約定' }),
      resolve: (ctx, cmd) => void ctx.emit('pact_made', { id: `p${ctx.state.nextSeq}`, who: cmd.params.who, big: true }),
    },
    { type: 'pay_gold', tier: 2, sources: ['system', 'extraction', 'intent', 'ui'], label: '付', description: '付', params: {}, afterApp: true, resolve: (ctx, cmd) => void ctx.emit('gold_paid', { ...cmd.params }) },
    { type: 'give_badge', tier: 2, sources: ['system'], label: '名牌', description: '名牌', params: {}, resolve(ctx) { ctx.emit('badge_given'); ctx.emit('pact_logged') } },
    { type: 'touch_pact', tier: 2, sources: ['extraction', 'intent'], label: '看', description: '看', params: {}, resolve: (ctx) => void ctx.emit('pact_touched', { id: any(ctx.state.modules[PACT]).pacts[0].id }) },
    { type: 'set_tag', tier: 2, sources: ['extraction', 'intent'], label: '標', description: '標', params: {}, resolve: (ctx, cmd) => void ctx.emit('tag_set', { tag: cmd.params.tag }) },
    { type: 'tip', tier: 2, sources: ['ui'], app: true, label: '打賞', description: '打賞', params: {}, resolve: (ctx) => void ctx.dispatch('pay_gold', { n: 7 }) },
  ],
  subscribe: [{ id: 'test.pact.fee', events: ['pact_made'], run: (ctx, e) => void (e.payload.big && ctx.emit('gold_paid', { n: 1 })) }],
  ticks: [{ id: 'test.pact.daily', interval: 'day', run: (ctx) => void ctx.emit('gold_paid', { n: 5 }) }],
}

function play() {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const { session: s } = testSession(
    { intent: () => JSON.stringify({ commands: next.intent.splice(0) }), narration: NAR, extraction: () => JSON.stringify({ narrativeLine: '在現場', facts: [], commands: next.extraction }) },
    [pact],
  )
  const turn = (intent: unknown[] = [], extraction: unknown[] = []) => {
    next.intent = intent
    next.extraction = extraction
    return runTurn(s, '好')
  }
  return { s, next, turn, at: () => any(s.state.modules[PACT]) }
}
const MAKE = { type: 'make_pact', params: { who: '阿海' } }

describe('撤銷的規則', () => {
  it.each(['玩家的話', '萃取'])('%s 引起的決定：帶出來的一起退（看不到的也退），順序照舊', async (from) => {
    const x = play()
    await x.turn(...((from === '萃取' ? [[], [MAKE]] : [[MAKE]]) as [unknown[], unknown[]]))
    expect(x.at()).toMatchObject({ gold: 70, tags: ['badge'], log: ['x'] })
    expect(lineOf(x.s, '和阿海約定')).toMatchObject({ undoable: true, undoes: ['付了 30', '拿到名牌'] })
    expect(lineOf(x.s, '拿到名牌')).toMatchObject({ undoable: false, undoWhy: '跟著「和阿海約定」一起撤銷' })
    // 按那一行就退得了，不必整輪退回
    expect(lineOf(x.s, '拿到名牌')).not.toHaveProperty('rewindOnly')
    expect(undoChange(x.s, lineOf(x.s, '和阿海約定').eventId).ok).toBe(true)
    expect(x.at()).toEqual({ gold: 100, pacts: [], tags: ['a'], log: [] })
    eachBranchReplays(x.s)
    expect(any(saveAndLoad(x.s).state.modules[PACT])).toEqual(x.at())
  })

  it('後面動到它做出來的東西、那一行自己撤不了：寫明原因；動到同一個地方也是', async () => {
    const x = play()
    await x.turn([MAKE], [{ type: 'touch_pact', params: {} }])
    expect(lineOf(x.s, '和阿海約定')).toMatchObject({ undoable: false, undoWhy: `後面的「看了一眼約定」已經用到它，單獨退不乾淨，要退就「${REWIND}」`, rewindOnly: true })
    // 帶出來的錢照樣可以單獨退
    expect(undoChange(x.s, lineOf(x.s, '付了 30').eventId).ok).toBe(true)
    expect(x.at().gold).toBe(100)

    const y = play()
    await y.turn([MAKE], [{ type: 'set_tag', params: { tag: 'z' } }])
    expect(lineOf(y.s, '和阿海約定').undoWhy).toContain('動到同一個地方')
    expect(lineOf(y.s, '和阿海約定').undoWhy).toContain(REWIND)
    expect(lineOf(y.s, '和阿海約定').rewindOnly).toBe(true)
  })

  it('系統到點扣的、App 裡付的也能單獨撤銷；App 的那一筆每個分支都退', async () => {
    const x = play()
    await x.turn([{ type: 'wait', params: { minutes: 24 * 60 } }])
    const daily = lineOf(x.s, '付了 5')
    expect(daily).toMatchObject({ source: 'system', undoable: true })
    expect(undoChange(x.s, daily.eventId).ok).toBe(true)
    expect(x.at().gold).toBe(100)

    expect(runInstant(x.s, { type: 'tip' }).ok).toBe(true)
    expect(x.at().gold).toBe(93)
    expect(undoChange(x.s, lineOf(x.s, '付了 7').eventId).ok).toBe(true)
    expect(x.at().gold).toBe(100)
    await regenerateTurn(x.s)
    expect(x.at().gold).toBe(95)
    eachBranchReplays(x.s)
  })

  it('舊的輪次照舊不能撤銷；時間、擲骰這類沒有寫怎麼退的不放按鈕、也不多寫理由', async () => {
    const x = play()
    await x.turn([MAKE], [{ type: 'set_tag', params: { tag: 'z' } }])
    expect(lineOf(x.s, '標籤').undoable).toBe(false)
    expect(lineOf(x.s, '標籤').undoWhy).toBeUndefined()
    expect(undoChange(x.s, lineOf(x.s, '標籤').eventId).reason).toContain(REWIND)
    const old = lineOf(x.s, '付了 30').eventId
    await x.turn()
    expect(undoChange(x.s, old)).toMatchObject({ ok: false, reason: '撤銷：只能撤銷最新一輪的變化' })
  })

  it('補記的那一筆、再記一次：撤銷過的又記了會提醒', async () => {
    const x = play()
    await x.turn([], [MAKE])
    undoChange(x.s, lineOf(x.s, '和阿海約定').eventId)
    const r = await reextractTurn(x.s)
    // 只提主角撤銷的那一行，不把跟著退的每一行都列出來
    expect(r.warnings.filter((w) => w.includes('撤銷過'))).toEqual(['你撤銷過的又記了一次，不要的話可以再撤銷：和阿海約定'])
  })
})

describe('改回去（kernel/revert.ts）', () => {
  const back = (before: any, after: any, now = structuredClone(after)) => {
    const ok = revert(now, diff(before, after).reverse())
    return [ok, now]
  }
  it('數字補回差額、清單照 id 找、沒有 id 的照內容找', () => {
    const before = { n: 10, list: [{ id: 'a', v: 1 }, { id: 'b', v: 2 }], tags: ['x', 'y'], deep: { k: 1 } }
    const after = { n: 4, list: [{ id: 'b', v: 3 }, { id: 'c', v: 9 }], tags: ['y', 'z'], deep: {}, extra: true }
    expect(back(before, after)).toEqual([true, before])
    // 後面又變過別的地方：留著
    expect(back(before, after, { ...structuredClone(after), n: 3, tags: ['y', 'z', 'w'] })).toEqual([true, { ...before, n: 9, tags: ['x', 'y', 'w'] }])
  })
  it('對不上：東西又改過、不見了、退回去會變成負的', () => {
    expect(back({ a: 'x' }, { a: 'y' }, { a: 'z' })[0]).toBe(false)
    expect(back({ l: [] }, { l: [{ id: 'a', v: 1 }] }, { l: [{ id: 'a', v: 2 }] })[0]).toBe(false)
    expect(back({ l: ['x'] }, { l: ['x', 'y'] }, { l: ['x'] })[0]).toBe(false)
    expect(back({ n: 0 }, { n: 50 }, { n: 20 })).toEqual([false, { n: 20 }])
  })
})

describe('可能重複（ADR 0068 第 4 點）', () => {
  /** 正文引起的付款帶著記號：和哪一筆像 */
  const marked: GameModule = {
    ...pact,
    ticks: [],
    commands: [
      ...pact.commands!.filter((c) => c.type !== 'pay_gold'),
      {
        type: 'pay_gold', tier: 2, sources: ['system', 'extraction', 'intent', 'ui'], label: '付', description: '付', params: {},
        resolve(ctx, cmd) {
          const was = ctx.state.events.filter((e) => e.type === 'gold_paid' && e.payload.n === cmd.params.n).at(-1)
          ctx.emit('gold_paid', { n: cmd.params.n, ...(was ? { maybeSame: was.id, ...(cmd.params.text ? { maybeSameWas: cmd.params.text } : {}) } : {}) })
        },
      },
    ],
  }
  const PAY = (n: number, text?: string) => ({ type: 'pay_gold', params: { n, ...(text ? { text } : {}) } })
  const go = () => {
    const next: { extraction: unknown[] } = { extraction: [] }
    const { session: s } = testSession({ intent: '{"commands":[]}', narration: NAR, extraction: () => JSON.stringify({ narrativeLine: '在現場', facts: [], commands: next.extraction }) }, [marked])
    return { s, turn: (...c: unknown[]) => ((next.extraction = c), runTurn(s, '好')) }
  }

  it('照扣；那一行說和哪一筆像，附撤銷；撤銷之後不再提醒；不用開覆盤', async () => {
    const { s, turn } = go()
    await turn(PAY(9))
    expect(turnChanges(s).some((l) => l.maybeSame)).toBe(false)
    const r = await turn(PAY(9))
    expect(any(s.state.modules[PACT]).gold).toBe(82)
    const line = r.changes.find((l) => l.maybeSame)!
    expect(line).toMatchObject({ kind: 'change', text: '付了 9', maybeSame: '和第 1 輪的「付了 9」可能是同一筆', undoable: true })
    // 存讀檔之後還在
    expect(turnChanges(saveAndLoad(s))).toEqual(turnChanges(s))
    expect(undoChange(s, line.eventId).ok).toBe(true)
    expect(any(s.state.modules[PACT]).gold).toBe(91)
    expect(turnChanges(s).some((l) => l.maybeSame)).toBe(false)
    eachBranchReplays(s)
  })

  it('擁有者寫了說法就照寫；同一輪的兩筆撤銷前一筆，後一筆也不再提醒；過了一輪不再提醒', async () => {
    const { s, turn } = go()
    await turn(PAY(9), PAY(9, '這一輪的「宵夜 ¥9」'))
    const marks = () => turnChanges(s, 1).flatMap((l) => (l.maybeSame ? [l.maybeSame] : []))
    expect(marks()).toEqual(['和這一輪的「宵夜 ¥9」可能是同一筆'])
    undoChange(s, turnChanges(s).find((l) => l.text === '付了 9')!.eventId)
    expect(marks()).toEqual([])
    const b = go()
    await b.turn(PAY(9), PAY(9))
    await b.turn()
    expect(turnChanges(b.s, 1).some((l) => l.maybeSame)).toBe(false)
  })
})

describe('可能重複：真的帳務', () => {
  const COURSE = { type: 'record_course', params: { name: '攝影課', status: 'taking', weeks: 8, paid: 5000, account: 'bank' } }
  const PAID = { type: 'spend', params: { amount: 5000, what: '交給老師的錢', account: 'bank' } }
  const taking = (s: Session) => any(s.state.modules.courses).items.some((i: any) => i.name === '攝影課' && i.status === 'taking')

  it('系統替課程扣的學費和上一輪像：照扣、那一行提醒；只撤銷學費，課還在；讀檔、重生成、切換版本都一樣', async () => {
    const x = stage('fsic_2307')
    const had = x.q('economy.balance')
    await x.say('交錢。', [], [PAID])
    await x.say('報名。', [], [COURSE])
    expect(x.q('economy.balance')).toBe(had - 10_000)
    const dup = () => turnChanges(x.s).filter((l) => l.maybeSame)
    expect(dup()).toEqual([expect.objectContaining({ source: 'system', undoable: true, maybeSame: '和第 1 輪的「交給老師的錢 ¥5,000」可能是同一筆' })])
    const loaded = saveAndLoad(x.s)
    expect(turnChanges(loaded)).toEqual(turnChanges(x.s))
    for (const s of [loaded, x.s]) {
      expect(undoChange(s, turnChanges(s).find((l) => l.maybeSame)!.eventId).ok).toBe(true)
      expect([any(moduleCtx(s)).query('economy.balance'), taking(s), turnChanges(s).some((l) => l.maybeSame)]).toEqual([had - 5000, true, false])
      eachBranchReplays(s)
    }
    // 撤銷跟著那一版正文：重生成的那一版照扣、照提醒；切回去是撤銷過的
    await regenerateTurn(x.s)
    expect([x.q('economy.balance'), dup().length]).toEqual([had - 10_000, 1])
    switchVersion(x.s, turnVersions(x.s)[0]!.versionId)
    expect([x.q('economy.balance'), dup().length]).toEqual([had - 5000, 0])
    eachBranchReplays(x.s)
  })

  it('退掉多扣的那一筆之後再撤銷報名：課拿掉，學費不會退兩次', async () => {
    const x = stage('fsic_2307')
    const had = x.q('economy.balance')
    await x.say('交錢。', [], [PAID])
    await x.say('報名。', [], [COURSE])
    undoChange(x.s, turnChanges(x.s).find((l) => l.maybeSame)!.eventId)
    const card = lineOf(x.s, '攝影課')
    expect(undoChange(x.s, card.eventId).ok).toBe(true)
    expect([x.q('economy.balance'), taking(x.s)]).toEqual([had - 5000, false])
    eachBranchReplays(x.s)
  })
})

describe('只退掉帶出的一行，那個決定還算數', () => {
  it('訂閱替它記的一行（記在同一個指令 id 上）：退掉之後正文又寫到，不會再記一次', async () => {
    const x = play()
    await x.turn([], [{ type: 'big_pact', params: { who: '阿海' } }])
    expect(undoChange(x.s, lineOf(x.s, '付了 1').eventId).ok).toBe(true)
    expect(x.at()).toMatchObject({ gold: 100, pacts: [expect.objectContaining({ who: '阿海' })] })
    await x.turn([], [{ type: 'big_pact', params: { who: '阿海' } }])
    expect(x.at().pacts).toHaveLength(1)
    // 撤銷的是那個決定時，再寫到就照記
    const y = play()
    await y.turn([], [{ type: 'big_pact', params: { who: '阿海' } }])
    expect(undoChange(y.s, lineOf(y.s, '和阿海約定').eventId).ok).toBe(true)
    await y.turn([], [{ type: 'big_pact', params: { who: '阿海' } }])
    expect(y.at().pacts).toHaveLength(1)
  })
})

describe('記了東西的事件都寫了怎麼退', () => {
  /** 沒有寫 undo 的事件與理由。新的事件要寫 undo（函式或 true）；真的不用撤銷的才加在這裡 */
  const NOT_RECORDS: Record<string, string[]> = {
    '流程：等回答、沒有發生、提醒、場景進出': ['confirmation_requested', 'confirmed', 'declined', 'decision_unrecorded', 'command_rejected', 'maybe_missed', 'scene_started', 'scene_ended'],
    '時間過去與到點的事：要退就回到這一輪之前': [
      'time_advanced', 'calendar_reminded', 'facts_tidied', 'protagonist_parts_updated', 'item_mark_expired', 'extra_expired', 'status_expired', 'exhausted', 'slump_started', 'wage_accrued', 'debt_due', 'month_settled',
      'offer_expired', 'clause_triggered', 'hours_checked', 'contract_read', 'parcel_arrived', 'course_ended', 'courses_offered', 'tattoo_faded', 'escorted', 'org_raided',
    ],
    '判定的結果與花時間做的事': ['shift_worked', 'shift_interrupted', 'class_attended', 'price_haggled', 'encounter_happened', 'live_started', 'live_closed', 'watch_started', 'shop_opened', 'intimate_stop_noted', 'intimate_unsettled', 'chat_told'],
    '沒有改任何資料，只是說一聲': ['npc_name_shared', 'item_unpaid', 'borrow_refused', 'story_unpaid', 'account_fans_unread'],
    '撤銷的反向與整理': ['job_restored', 'transaction_reverted', 'debt_note_reverted'],
    '玩家自己動手改的：再改一次就好': [
      'switch_set', 'fact_edited', 'fact_deleted', 'npc_edited', 'npc_note_edited', 'npc_note_deleted', 'npc_dismissed', 'npc_restored', 'protagonist_edited', 'income_edited', 'income_deleted', 'relation_set',
      'treatment_edited', 'treatment_deleted', 'course_edited', 'course_deleted', 'school_edited', 'photo_edited', 'photo_deleted', 'account_edited', 'account_deleted', 'account_linked', 'post_edited', 'post_deleted', 'sent_deleted',
      'skill_added', 'skill_edited', 'skill_deleted', 'tx_refunded', 'tx_refund_cancelled',
    ],
  }
  it('有摘要的事件：有 undo，或列在這裡、寫明是哪一種', () => {
    const mods = [...CORE_MODULES, ...lustincity.modules]
    const kernel = new Kernel(mods)
    const defs = kernel.modules.flatMap((m) => Object.entries(m.events ?? {}).map(([type, d]) => ({ type, def: any(typeof d === 'function' ? {} : d) })))
    const without = defs.filter(({ def }) => def.summary && !def.undo).map((x) => x.type)
    const listed = Object.values(NOT_RECORDS).flat()
    expect(without.filter((t) => !listed.includes(t))).toEqual([])
    expect(listed.filter((t) => !without.includes(t))).toEqual([])
  })
})
