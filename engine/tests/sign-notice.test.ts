// 玩家的話直接簽約、明顯通知、可以退回（ADR 0065；INV-129）。
// 意圖怎麼判讀是提示詞的事（程式不看玩家的字）：這裡測說明寫了什麼，以及意圖解析送了簽約之後發生什麼。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { runAction } from '../src/pipeline/actions'
import { answerCommand, turnChanges, undoChange } from '../src/pipeline/changes'
import { runStaged } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx } from '../src/pipeline/session'
import { switchBranch } from '../src/pipeline/timeline'
import { canRewind, regenerateTurn, rejudgeTurn, rewindTurn, runTurn, typedInput } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60
const NAR = '直播間的補光燈一直亮著，走廊盡頭有人在講電話。'.repeat(3)

/** 真的模組與世界資料；主角在 at，銀行卡有十萬；沒有偶遇、沒有主動的訊息 */
function stage(at: string, time = 10 * 60, more?: (x: any) => void) {
  const next: { intent: unknown[] } = { intent: [] }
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
  const { session: s, fake } = testSession({ intent: () => JSON.stringify({ commands: next.intent.splice(0) }), narration: NAR, extraction: '{}' }, lustincity.modules, { world })
  const q = (name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
  const say = (input: string, ...commands: unknown[]) => {
    next.intent = commands
    return runTurn(s, input)
  }
  const sign = (offer: string, extra: object = {}) => ({ type: 'sign_contract', params: { offer }, ...extra })
  const notices = (turn?: number) => turnChanges(s, turn).flatMap((l) => (l.notice ? [l.notice] : []))
  return { s, fake, next, q, say, sign, notices, money: () => q('economy.balance') as number }
}

/** 主角在 2307 看過房，手上有租約的邀約 */
async function withLease() {
  const x = stage('fsic_2307')
  await runAction(x.s, 'housing.rent')
  const offer = x.q('contract.offers').find((o: any) => o.subject === 'fsic_2307')
  return { ...x, offer }
}

describe('通知：玩家的話簽的才有', () => {
  it('租約：直接簽，那一行帶一句通知，寫清楚和誰、簽了什麼、付了多少；其他行沒有', async () => {
    const x = await withLease()
    const had = x.money()
    const r = await x.say('我先把押金付了。', x.sign(x.offer.id))
    expect(r.pending).toEqual([])
    const paid = had - x.money()
    expect(paid).toBe(18_000) // 押一付三
    const line = r.changes.filter((l) => l.notice)
    expect(line).toHaveLength(1)
    expect(line[0]).toMatchObject({ kind: 'change', undoable: true, undone: false })
    for (const word of [x.offer.partyName, x.offer.title, '¥18,000']) expect(line[0]!.notice).toContain(word)
    // 本輪變化照舊有一般的那一行
    expect(line[0]!.text).toBe(`簽下${x.offer.title}`)
    // 之後的輪次沒有；回頭看那一輪還在
    await x.say('我去窗邊站一下。')
    expect(x.notices()).toEqual([])
    expect(x.notices(r.turn)).toEqual([line[0]!.notice])
  })

  it('工作合約：寫職位；沒有要先付的錢就不提錢', async () => {
    const x = stage('fsic_15f_studio', 19 * 60)
    await runAction(x.s, 'organization.apply')
    const offer = x.q('contract.offers').find((o: any) => o.party === 'org_xingqiao')
    await x.say('好，我簽。', x.sign(offer.id))
    expect(x.q('organization.memberOf', 'org_xingqiao').position).toBe('assistant')
    const [n] = x.notices()
    // 薪水照寫（AI-112），但沒有付任何錢
    for (const word of [offer.partyName, offer.title, offer.positionTitle, '時薪']) expect(n).toContain(word)
    expect(n).not.toContain('付了')
  })

  it('按鈕簽的、確認卡按的：沒有通知', async () => {
    const x = await withLease()
    await runStaged(x.s, '', [any({ label: '簽字', command: x.sign(x.offer.id) })])
    expect(x.q('housing.homes')).toContain('fsic_2307')
    expect(x.notices()).toEqual([])

    const y = await withLease()
    const r = await y.say('好像也行……', y.sign(y.offer.id, { ask: true }))
    expect(r.pending).toHaveLength(1)
    expect(y.q('housing.homes')).toEqual(['old_compound'])
    expect(y.notices()).toEqual([])
    await runTurn(y.s, '', { commands: [answerCommand(r.pending[0]!.id, 'confirm')] })
    expect(y.q('housing.homes')).toContain('fsic_2307')
    expect(y.notices()).toEqual([])
  })

  it('猶豫時出卡，卡上寫簽約時一起付多少；下一句話說好才簽：是玩家的話簽的，有通知', async () => {
    const x = await withLease()
    const r = await x.say('好像也行……', x.sign(x.offer.id, { ask: true }))
    expect(r.pending[0]!.consequences[0]).toBe('簽約時一起付 ¥18,000')
    await x.say('好，就這間。', { type: 'answer', params: { requestId: r.pending[0]!.id, answer: 'confirm' } })
    expect(x.q('housing.homes')).toContain('fsic_2307')
    expect(x.notices()).toHaveLength(1)
  })

  it('續租：寫租到哪一天', async () => {
    const x = stage('old_compound', 10 * 60, (w) => {
      for (const c of w.start.modules.contract.contracts) c.termDays = 5
    })
    const home = x.q('contract.contracts')[0]
    resolveCommands(x.s, [any({ id: 'sys.renew', tier: 2, source: 'system', type: 'offer_contract', params: { renews: home.id } })], { ambient: false })
    const [offer] = x.q('contract.offers')
    const had = x.money()
    await x.say('跟二房東說我續租。', x.sign(offer.id))
    expect(x.money()).toBe(had)
    const [n] = x.notices()
    expect(n).toContain(home.title)
    expect(n).toMatch(/租到.*\d/)
    expect(n).not.toContain('¥')
    expect(x.q('contract.get', home.id).endsAt).toBeGreaterThan(5 * DAY)
  })

  it('解約照舊：明說就解約（不是這種通知）；標 ask 先出卡，合約還在', async () => {
    const x = stage('fsic_15f_studio', 19 * 60)
    await runAction(x.s, 'organization.apply')
    await x.say('好，我簽。', x.sign(x.q('contract.offers')[0].id))
    const id = x.q('organization.memberOf', 'org_xingqiao').contract
    const r = await x.say('要不然就做到這裡？', { type: 'terminate_contract', params: { contract: id }, ask: true })
    expect(r.pending).toHaveLength(1)
    expect(x.q('contract.get', id).status).toBe('active')
    const done = await x.say('我要解約，今天就走。', { type: 'terminate_contract', params: { contract: id } })
    expect(done.pending).toEqual([])
    expect(x.q('contract.get', id).status).not.toBe('active')
    expect(x.notices()).toEqual([])
  })

  it('錢不夠：簽不了，沒有通知', async () => {
    const x = stage('fsic_2307', 10 * 60, (w) => {
      for (const a of w.start.modules.economy.accounts) a.balance = 100
    })
    await runAction(x.s, 'housing.rent')
    const r = await x.say('我要租。', x.sign(x.q('contract.offers')[0].id))
    expect(r.rejected.join()).toContain('錢不夠')
    expect(x.notices()).toEqual([])
  })
})

describe('退回：回到這一輪之前、重新判定', () => {
  it('回到這一輪之前：錢、合約、邀約、住處、物品、容器都還原；原本那一輪留著，可以切回去；存讀檔之後也能退', async () => {
    for (const loaded of [false, true]) {
      const x = await withLease()
      const before = structuredClone(coreOf(x.s.state))
      await x.say('我要租這間，押金我現在付。', x.sign(x.offer.id))
      expect(x.q('housing.homes')).toEqual(['old_compound', 'fsic_2307'])
      const signed = structuredClone(coreOf(x.s.state))
      const s = loaded ? saveAndLoad(x.s) : x.s
      const q = (name: string) => any(moduleCtx(s)).query(name)
      expect(canRewind(s)).toBeNull()
      const b = rewindTurn(s)
      expect(coreOf(s.state)).toEqual(before)
      expect(q('housing.homes')).toEqual(['old_compound'])
      expect(q('contract.offers').map((o: any) => o.id)).toEqual([x.offer.id])
      expect(q('contract.contracts').filter((c: any) => c.subject === 'fsic_2307')).toEqual([])
      expect(turnChanges(s).filter((l) => l.notice)).toEqual([])
      eachBranchReplays(s)
      switchBranch(s, b.parentId!)
      expect(coreOf(s.state)).toEqual(signed)
      expect(turnChanges(s).filter((l) => l.notice)).toHaveLength(1)
    }
  })

  it('工作合約退回：不再是那裡的人，換掉的舊合約也回來', async () => {
    const x = stage('fsic_15f_studio', 19 * 60)
    await runAction(x.s, 'organization.apply')
    await x.say('好，我簽。', x.sign(x.q('contract.offers')[0].id))
    const first = x.q('organization.memberOf', 'org_xingqiao')
    // 換約：主播的合約取代助理的
    const org = x.q('organization.get', 'org_xingqiao')
    const p = org.positions.find((y: any) => y.id === 'streamer')
    resolveCommands(x.s, [any({ id: 'sys.offer', tier: 2, source: 'system', type: 'offer_contract', params: { template: p.contract, party: org.id, partyName: org.name, position: p.id, positionTitle: p.title } })], { ambient: false })
    const before = structuredClone(coreOf(x.s.state))
    await x.say('主播的合約我簽了。', x.sign(x.q('contract.offers')[0].id))
    expect(x.q('organization.memberOf', 'org_xingqiao').position).toBe('streamer')
    rewindTurn(x.s)
    expect(coreOf(x.s.state)).toEqual(before)
    expect(x.q('organization.memberOf', 'org_xingqiao')).toEqual(first)
    expect(x.q('contract.get', first.contract).status).toBe('active')
    // 再退一輪：連助理也不是
    rewindTurn(x.s)
    expect(x.q('organization.memberOf', 'org_xingqiao')).toBeNull()
    expect(x.q('contract.offers')).toHaveLength(1)
    eachBranchReplays(x.s)
  })

  it('重新判定：這次意圖解析沒有要簽 → 沒簽、錢回來；又要簽 → 只簽一次、只付一次、照樣通知', async () => {
    const x = await withLease()
    const had = x.money()
    await x.say('我先把押金付了。', x.sign(x.offer.id))
    x.next.intent = []
    await rejudgeTurn(x.s)
    expect(x.money()).toBe(had)
    expect(x.q('housing.homes')).toEqual(['old_compound'])
    expect(x.q('contract.offers')).toHaveLength(1)
    expect(x.notices()).toEqual([])
    x.next.intent = [x.sign(x.offer.id)]
    await rejudgeTurn(x.s)
    expect(x.money()).toBe(had - 18_000)
    expect(x.q('contract.contracts').filter((c: any) => c.subject === 'fsic_2307')).toHaveLength(1)
    expect(x.notices()).toHaveLength(1)
    eachBranchReplays(x.s)
  })

  it('只重生成正文不會取消簽約（簽約在判定裡）：通知照樣在；要退就撤銷那一行（ADR 0070）', async () => {
    const x = await withLease()
    const r = await x.say('我要租這間。', x.sign(x.offer.id))
    const money = x.money()
    const [n] = x.notices()
    const again = await regenerateTurn(x.s)
    expect(again.versionId).not.toBe(r.versionId)
    expect(x.q('housing.homes')).toContain('fsic_2307')
    expect(x.money()).toBe(money)
    expect(x.notices()).toEqual([n])
    expect(undoChange(x.s, again.changes.find((l) => l.notice)!.eventId).ok).toBe(true)
    expect([x.q('housing.homes').includes('fsic_2307'), x.money(), x.notices()]).toEqual([false, money + 18_000, []])
    eachBranchReplays(x.s)
  })

  it('通知不存進事件：舊存檔讀得到，事件的形狀沒有變', async () => {
    const x = await withLease()
    await x.say('我要租這間。', x.sign(x.offer.id))
    const e = x.s.state.events.find((v) => v.type === 'contract_signed')!
    expect(JSON.stringify(e)).not.toContain('notice')
    expect(Object.keys(e.payload).sort()).toEqual(['contract', 'offer', 'replaces'])
    const s = saveAndLoad(x.s)
    expect(turnChanges(s)).toEqual(turnChanges(x.s))
  })
})

describe('意圖解析的說明', () => {
  it('要、不要、還在考慮三種並列；付押金算要；猶豫標 ask', async () => {
    const x = await withLease()
    await x.say('看看')
    const c = x.fake.calls.filter((y) => y.task === 'intent').at(-1)!
    const prompt = `${c.system}\n${c.user}`
    for (const part of [
      '要（說要租、要簽，或付這份的押金、訂金、首月）→ sign_contract，只有一份或看得出哪一份就不標 ask',
      '不要（不租、不簽、不用了、回絕對方，話裡順帶道謝也一樣）→ decline_offer',
      '還在考慮（再想想、改天再說、只是看房問價）→ 都不送；偏向要但猶豫（「好像也行」「要不要……」）→ sign_contract 標 ask',
      '付別的錢（仲介服務費、看房費、還錢……）不是簽',
      '租房押金簽約時一起付，不另送 spend',
      // 住處那一段：已經有邀約的那一間照三種回答，不要又去看房
      '狀態區「邀約」已經有那一間，就照合約的三種回答，不送 ask_lease',
    ]) expect(prompt).toContain(part)
    // 解約照舊：明確說了才送
    expect(prompt).toContain('解約是主角自己的決定，玩家明確說了才送')
  })
})

describe('通用的欄位', () => {
  const mod = (notice: (kind: unknown, source?: string) => string | null | undefined): GameModule =>
    any({
      id: 'bell',
      name: '鈴',
      tier: 'common',
      dependencies: [],
      initState: () => ({ n: 0 }),
      events: {
        rang: {
          reduce: (state: any) => void state.modules.bell.n++,
          summary: () => '鈴響了',
          notice: (e: any) => notice(e.payload.kind, e.source),
          undo: (ctx: any) => void ctx.emit('unrang', {}),
        },
        unrang: { reduce: (state: any) => void state.modules.bell.n--, hidden: true },
        hushed: { reduce: () => {}, notice: () => '沒有摘要的不列' },
      },
      commands: [{ type: 'ring', tier: 1, label: '按鈴', description: '按鈴', params: { kind: '哪一種' }, resolve: (ctx: any, cmd: any) => (ctx.emit('rang', { kind: cmd.params.kind }), ctx.emit('hushed', {})) }],
    })
  const play = async (notice: Parameters<typeof mod>[0], kind = 'loud') => {
    const { session: s } = testSession({ intent: JSON.stringify({ commands: [{ type: 'ring', params: { kind } }] }), narration: NAR, extraction: '{}' }, [mod(notice)])
    const r = await runTurn(s, '按鈴')
    return { s, r }
  }

  it('擁有事件的模組決定要不要通知、寫什麼；空白、沒有寫的沒有這個欄位', async () => {
    const { r } = await play((k, source) => (k === 'loud' ? ` 鈴聲很大（${source}） ` : null))
    expect(r.changes.map((l) => [l.text, l.notice])).toEqual([['鈴響了', '鈴聲很大（intent）']])
    for (const none of [null, undefined, '  '])
      for (const l of (await play(() => none)).r.changes) expect('notice' in l).toBe(false)
  })

  it('撤銷掉的不再通知', async () => {
    const { s, r } = await play(() => '鈴聲很大')
    const { ok, changes } = undoChange(s, r.changes[0]!.eventId)
    expect(ok).toBe(true)
    expect(changes[0]).toMatchObject({ undone: true })
    expect('notice' in changes[0]!).toBe(false)
  })
})

describe('那一輪玩家自己打的字（typedInput）', () => {
  const words: GameModule = any({
    id: 'mail',
    name: '信',
    tier: 'common',
    dependencies: [],
    initState: () => ({ due: false }),
    events: { mailed: { reduce: (state: any) => void (state.modules.mail.due = false), summary: () => '寄了信' }, waiting: { reduce: (state: any) => void (state.modules.mail.due = true) } },
    commands: [
      { type: 'mail', tier: 1, label: '寄信', description: '寄信', params: { text: '信的內容' }, input: 'text', sources: ['ui'], resolve: (ctx: any) => ctx.emit('mailed', {}) },
      { type: 'knock', tier: 1, label: '敲門', description: '敲門', params: {}, resolve: (ctx: any) => ctx.emit('waiting', {}) },
    ],
    contributes: { turnFirst: (ctx: any) => (ctx.slice('mail').due ? { type: 'mail', params: { text: '信裡的話' } } : null) },
  })
  const open = () => testSession({ intent: '{"commands":[]}', narration: NAR, extraction: '{}' }, [words]).session
  const MAIL = { label: '寄信', command: { type: 'mail', params: { text: '晚點回你' } } }
  const KNOCK = { label: '敲門', command: { type: 'knock', params: {} } }

  it('打的字原樣拿回來；沒打字、只按按鈕、指令帶的話都不算', async () => {
    const s = open()
    expect(typedInput(s)).toBe('')
    await runTurn(s, '  我要租這間。\n押金現在付。 ')
    expect(typedInput(s)).toBe('我要租這間。\n押金現在付。')
    await runStaged(s, '', [MAIL])
    expect(typedInput(s)).toBe('')
    await runStaged(s, '順便出門走走', [MAIL])
    expect(typedInput(s)).toBe('順便出門走走')
    await runStaged(s, '開門', [KNOCK])
    expect(typedInput(s)).toBe('開門')
    // 找得到以前的輪次，找不到的是空字串
    expect([typedInput(s, 1), typedInput(s, 2), typedInput(s, 99)]).toEqual(['我要租這間。\n押金現在付。', '', ''])
  })

  it('要先做的事（turnFirst）帶的話也不算：打字的拿打的字，按鈕的一輪是空字串；重新判定、存讀檔之後一樣', async () => {
    const s = open()
    await runStaged(s, '', [KNOCK])
    expect(typedInput(s)).toBe('')
    await runTurn(s, '我出門')
    expect(s.state.events.filter((e) => e.type === 'turn_started').at(-1)!.payload.input).toBe('信裡的話\n我出門')
    expect(typedInput(s)).toBe('我出門')
    await runTurn(s, '敲門', { commands: [{ type: 'knock' }], intent: false })
    await runTurn(s, '敲門', { commands: [{ type: 'knock' }], intent: false })
    // 有要先做的事時按鈕的一輪也做意圖解析：按鈕上的字仍然不是玩家打的
    expect(s.state.events.filter((e) => e.type === 'turn_started').at(-1)!.payload.input).toBe('信裡的話\n敲門')
    expect(typedInput(s)).toBe('')
    await rejudgeTurn(s)
    expect(typedInput(s)).toBe('')
    expect(typedInput(saveAndLoad(s))).toBe('')
  })
})
