// 正文談成的協議記進合約清單（note_contract；ADR 0068）。真的題材模組與世界資料（假 AI）。
//
// 單跑：npx vitest run tests/sd-storycontract.test.ts

import { describe, expect, it } from 'vitest'
import type { Command } from '../src/core/types'
import type { GameModule } from '../src/kernel/types'
import { turnChanges, undoChange } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds'
import { loadWorld } from '../src/world/load'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession, fullPacks } from './helpers'

const any = (x: unknown) => x as any
const loaded = loadWorld(fullPacks() as any)
const NAR = '桌上的茶涼了，窗外有人按喇叭。'.repeat(4)
type Cmd = { type: string; params: Record<string, unknown> }
const c = (type: string, params: Record<string, unknown> = {}): Cmd => ({ type, params })
const DAY = 24 * 60

function stage() {
  const next: { told: Cmd[] } = { told: [] }
  const world = (): World => {
    const x = structuredClone(any(loaded.world))
    for (const t of x.modules.encounters.tables) t.chance = 0
    for (const e of x.modules.organization.events) e.chance = 0
    if (x.modules.courses) x.modules.courses.interruptions = []
    x.modules.phone.proactive = { ...x.modules.phone.proactive, perDay: 0 }
    for (const p of Object.values<any>(x.modules.phone.people ?? {})) delete p.perDay
    return x
  }
  const { session: s, fake } = testSession(
    { intent: '{"commands":[]}', narration: NAR, extraction: () => JSON.stringify({ narrativeLine: '聊了一會兒', facts: [], commands: next.told }), summarization: '{"parts":[]}' },
    lustincity.modules as GameModule[],
    { world },
  )
  const play = async (told: Cmd[], input = '嗯') => {
    next.told = structuredClone(told)
    const r = await runTurn(s, input)
    next.told = []
    return r
  }
  const q = (name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
  const setup = (source: Command['source'], ...list: Cmd[]) => {
    const r = resolveCommands(s, list.map((x, i): Command => ({ id: `setup${s.state.nextSeq}.${i}`, tier: 1, source, ...x })), { ambient: false })
    expect(r.rejected).toEqual([])
    return r
  }
  return { s, fake, play, q, setup, money: () => q('economy.balance') as number }
}
type Stage = ReturnType<typeof stage>

const stories = (s: Session) => (any(s.state.modules.contract).contracts as any[]).filter((x) => x.kind === 'story' && x.status === 'active')
const notices = (s: Session) => turnChanges(s).flatMap((l) => (l.notice ? [l.notice] : []))
const lines = (s: Session) => turnChanges(s).map((l) => l.text)
const jobOf = (s: Session) => (any(s.state.modules.occupation).own as any[])[0]
const book = (s: Session) => {
  const e = any(s.state.modules.economy)
  return structuredClone({ accounts: e.accounts, debts: e.debts, expenses: e.expenses, incomes: e.incomes })
}
const panel = (x: Stage) => JSON.stringify(x.s.kernel.panels(moduleCtx(x.s)).filter((p) => p.id === 'contract.list'))

const SHOP = { place: 'shopping_district', name: '轉角咖啡', title: '店員', pay: 22, per: 'hour', hours: 2 }
const TERMS = ['時薪二十四元，按實際工時計，月底微信結算', '每週四班，每班兩小時，週一至週四中午十一點半起', '期限半年，自簽署日起算', '提前離職須提前三十天書面告知，否則當月工資順延至次月結算']
const DEAL = (party: string, more: Record<string, unknown> = {}) => c('note_contract', { party, title: '《兼職勞務協議》', terms: TERMS, months: 6, ...more })

/** 先有一份已經到職的故事工作（整局第 79 輪之前的樣子） */
async function hired() {
  const x = stage()
  await x.play([c('note_job', { ...SHOP, taken: true })])
  return { x, job: jobOf(x.s).id as string }
}
/** 第 79 輪萃取送的（存檔輸出），加上現在會送的 note_contract */
const round79 = (job: string): Cmd[] => [c('note_job', { job, days: ['週一', '週二', '週三', '週四'], from: '11:30', hours: 2, pay: 24, per: 'hour', taken: true, signed: true }), DEAL(job)]

describe('正文寫主角簽了邀約以外的協議', () => {
  it('第 79 輪：改工作條件照記；合約清單多一張只存條文的；不動任何錢', async () => {
    const { x, job } = await hired()
    const before = book(x.s)
    await x.play(round79(job))
    expect(stories(x.s)).toMatchObject([{ template: '', title: '兼職勞務協議', partyName: '轉角咖啡', owed: 0 }])
    const k = stories(x.s)[0]
    expect(k.clauses.map((y: any) => [y.text, y.type, y.hidden])).toEqual(TERMS.map((t) => [t, undefined, false]))
    expect(k.endsAt).toBe((Math.floor(k.signedAt / DAY) + 180) * DAY)
    expect(jobOf(x.s).pay).toMatchObject({ per: 'hour', amount: 24 })
    expect(book(x.s)).toEqual(before)
    expect(notices(x.s).join()).toContain('主角和轉角咖啡簽下兼職勞務協議')
    expect(panel(x)).toContain('提前離職須提前三十天')
    eachBranchReplays(x.s)
    const again = saveAndLoad(x.s)
    expect(stories(again)).toHaveLength(1)
    expect(notices(again)).toHaveLength(notices(x.s).length)
  })

  it('撤銷：只拿掉這一張，工作條件不跟著退', async () => {
    const { x, job } = await hired()
    await x.play(round79(job))
    const line = turnChanges(x.s).find((l) => l.text === '簽下兼職勞務協議')!
    expect(line.undoable).toBe(true)
    expect(undoChange(x.s, line.eventId)).toMatchObject({ ok: true })
    expect(stories(x.s)).toEqual([])
    expect(jobOf(x.s).pay).toMatchObject({ amount: 24 })
    expect(notices(x.s).join()).not.toContain('兼職勞務協議')
    eachBranchReplays(x.s)
  })

  it('下一輪又提到：還是一張、不通知；只提到名字不把條文與期限洗掉', async () => {
    const { x, job } = await hired()
    await x.play(round79(job))
    const first = structuredClone(stories(x.s)[0])
    await x.play([c('note_contract', { party: '轉角咖啡', title: '兼職勞務協議' })])
    expect(stories(x.s)).toEqual([first])
    expect(notices(x.s)).toEqual([])
    await x.play([DEAL(job)])
    expect(stories(x.s)).toEqual([first])
    expect(lines(x.s).join()).not.toContain('協議')
  })

  it('條文改了：換掉同一張的條文，不開第二張、不通知；可以撤銷', async () => {
    const { x, job } = await hired()
    await x.play(round79(job))
    const id = stories(x.s)[0].id
    await x.play([DEAL(job, { terms: ['時薪二十六元'] })])
    expect(stories(x.s)).toMatchObject([{ id, clauses: [{ text: '時薪二十六元' }] }])
    expect(notices(x.s)).toEqual([])
    const line = turnChanges(x.s).find((l) => l.text === '兼職勞務協議的條文改了')!
    eachBranchReplays(x.s)
    expect(undoChange(x.s, line.eventId)).toMatchObject({ ok: true })
    expect(stories(x.s)[0].clauses).toHaveLength(TERMS.length)
    eachBranchReplays(x.s)
  })

  it('同一輪送兩次只有一張', async () => {
    const x = stage()
    await x.play([DEAL('老周'), DEAL('老周')])
    expect(stories(x.s)).toHaveLength(1)
    expect(notices(x.s)).toHaveLength(1)
  })

  it('對方有還沒簽的邀約：不另外記；照邀約簽了之後同一輪再送也不多一張', async () => {
    const x = stage()
    x.setup('system', c('offer_contract', { template: 'lease_2307', party: '林姐', subject: 'fsic_2307' }))
    await x.play([c('note_contract', { party: '林姐', title: '租房協議', terms: ['月租照舊'] })])
    expect(stories(x.s)).toEqual([])
    expect(lines(x.s).join()).toContain('邀約還沒簽')
    const offer = (x.q('contract.offers') as any[])[0].id
    await x.play([c('sign_contract', { offer }), c('note_contract', { party: '林姐', title: '租房協議' })])
    expect((x.q('contract.active', '林姐') as any[]).map((k) => k.kind)).toEqual(['lease'])
    expect(lines(x.s).join()).not.toContain('已經簽好')
  })

  it('解約：退得掉、有通知、不扣錢', async () => {
    const x = stage()
    await x.play([DEAL('老周')])
    const money = x.money()
    await x.play([c('terminate_contract', { contract: stories(x.s)[0].id })])
    expect(stories(x.s)).toEqual([])
    expect(notices(x.s).join()).toContain('解除了和老周的兼職勞務協議')
    expect(x.money()).toBe(money)
    eachBranchReplays(x.s)
  })

  it('到期自動結束', async () => {
    const x = stage()
    await x.play([DEAL('老周', { months: 0.1 })])
    expect(stories(x.s)).toHaveLength(1)
    x.setup('ui', c('wait', { minutes: 4 * DAY }))
    expect(stories(x.s)).toEqual([])
    expect(any(x.s.state.modules.contract).contracts.at(-1)).toMatchObject({ status: 'ended', endReason: 'party' })
    eachBranchReplays(x.s)
  })

  it('沒寫條文、沒寫期限（空範本）：合約分頁、狀態欄、細讀都不出錯', async () => {
    const x = stage()
    await x.play([c('note_contract', { party: '老周', title: '口約' })])
    expect(stories(x.s)).toMatchObject([{ template: '', clauses: [] }])
    expect(stories(x.s)[0].endsAt).toBeUndefined()
    expect(panel(x)).toContain('口約')
    expect(JSON.stringify(x.s.kernel.status(moduleCtx(x.s)))).toContain('口約')
    expect(x.q('contract.view', stories(x.s)[0].id)).toMatchObject({ status: 'active', clauses: [], folded: 0 })
    const r = resolveCommands(x.s, [{ id: 'r', tier: 1, source: 'ui', type: 'read_contract', params: { target: stories(x.s)[0].id } }], { ambient: false })
    expect(r.rejected).toHaveLength(1)
  })

  it('沒寫對方或名稱不記；只有萃取能送', async () => {
    const x = stage()
    await x.play([c('note_contract', { title: '協議' }), c('note_contract', { party: '老周' })])
    expect(stories(x.s)).toEqual([])
    const r = resolveCommands(x.s, [{ id: 'i', tier: 1, source: 'intent', ...DEAL('老周') }], { ambient: false })
    expect(r.rejected).toHaveLength(1)
  })

  it('舊存檔（沒有這種合約）讀進來照常，之後可以記', async () => {
    const { x, job } = await hired()
    const old = saveAndLoad(x.s)
    const r = resolveCommands(old, [{ id: 'e', tier: 1, source: 'extraction', ...DEAL(job) }], { ambient: false })
    expect(r.rejected).toEqual([])
    expect(stories(old)).toHaveLength(1)
  })

  it('萃取看得到怎麼記；正文與意圖解析看不到指令', async () => {
    const x = stage()
    await x.play([])
    const text = (task: string) => x.fake.calls.filter((k) => k.task === task).map((k) => `${k.system}\n${k.user}`).join('\n')
    expect(text('extraction')).toContain('note_contract')
    expect(text('narration')).not.toContain('note_contract')
    expect(text('intent')).not.toContain('note_contract')
  })
})

describe('審查後的修正（續約、同一方兩份、照邀約簽過的、違約紀錄）', () => {
  const day = (t: number) => Math.floor(t / DAY)
  const DEAL3 = (more: Record<string, unknown> = {}) => c('note_contract', { party: '老周', title: '代言協議', terms: ['每月拍兩支短片'], months: 3, ...more })
  const active = (s: Session) => (any(s.state.modules.contract).contracts as any[]).filter((k) => k.status === 'active')

  async function near() {
    const x = stage()
    await x.play([DEAL3()])
    x.setup('ui', c('wait', { minutes: 80 * DAY }))
    return { x, first: structuredClone(stories(x.s)[0]) }
  }

  it('續約：從原到期日往後加、有通知、可以撤銷', async () => {
    const { x, first } = await near()
    await x.play([DEAL3({ months: undefined, terms: undefined, renew: 3 })])
    const k = stories(x.s)[0]
    expect(day(k.endsAt) - day(first.endsAt)).toBe(90)
    expect(k.clauses).toEqual(first.clauses)
    expect(notices(x.s).join()).toContain('主角和老周續約了代言協議')
    eachBranchReplays(x.s)
    const line = turnChanges(x.s).find((l) => l.text.startsWith('代言協議續約到'))!
    expect(undoChange(x.s, line.eventId)).toMatchObject({ ok: true })
    expect(stories(x.s)[0].endsAt).toBe(first.endsAt)
    eachBranchReplays(x.s)
  })

  it('續一個月不會讓合約提早結束；下一輪又說一次不再往後推', async () => {
    const { x, first } = await near()
    await x.play([DEAL3({ renew: 1, months: undefined })])
    const end = stories(x.s)[0].endsAt
    expect(end).toBeGreaterThan(first.endsAt)
    x.setup('ui', c('wait', { minutes: DAY }))
    await x.play([DEAL3({ renew: 1, months: undefined })])
    expect(stories(x.s)[0].endsAt).toBe(end)
    expect(notices(x.s)).toEqual([])
  })

  it('剛簽就續約：也是往後加', async () => {
    const x = stage()
    await x.play([DEAL3()])
    const first = structuredClone(stories(x.s))
    await x.play([DEAL3({ renew: 1 })])
    expect(day(stories(x.s)[0].endsAt) - day(first[0].endsAt)).toBe(30)
  })

  it('只是提到（沒有 renew）：寫了別的期限也不變；renew: true 照 months', async () => {
    const { x, first } = await near()
    await x.play([DEAL3({ months: 1 })])
    expect(stories(x.s)).toEqual([first])
    await x.play([DEAL3({ months: 2, renew: true })])
    expect(day(stories(x.s)[0].endsAt) - day(first.endsAt)).toBe(60)
  })

  it('同一方、名稱不同：另開一張，不蓋掉舊的；通知與變化清單標可能是同一份', async () => {
    const x = stage()
    await x.play([DEAL3()])
    await x.play([c('note_contract', { party: '老周', title: '保密協議', terms: ['不得外傳'] })])
    expect(stories(x.s).map((k) => [k.title, k.clauses.length, k.endsAt !== undefined])).toEqual([['代言協議', 1, true], ['保密協議', 1, false]])
    expect(notices(x.s).join()).toContain('可能是同一份')
    const line = turnChanges(x.s).find((l) => l.text === '簽下保密協議')!
    expect(line.maybeSame).toContain('代言協議')
    eachBranchReplays(x.s)
    expect(undoChange(x.s, line.eventId)).toMatchObject({ ok: true })
    expect(stories(x.s).map((k) => k.title)).toEqual(['代言協議'])
  })

  it('同一輪簽兩份不同的：兩張、各通知一次', async () => {
    const x = stage()
    await x.play([DEAL3(), c('note_contract', { party: '老周', title: '保密協議', terms: ['不得外傳'] })])
    expect(stories(x.s).map((k) => k.title)).toEqual(['代言協議', '保密協議'])
    expect(notices(x.s)).toHaveLength(2)
  })

  it('照邀約簽過的：之後又提到（同名或帶那張 id）不多一張、不通知', async () => {
    const x = stage()
    x.setup('system', c('offer_contract', { template: 'assistant_basic', party: 'org_xingqiao', partyName: '星橋傳媒', position: 'assistant', positionTitle: '助理' }))
    x.setup('ui', c('sign_contract', { offer: (x.q('contract.offers') as any[])[0].id }))
    const signed = structuredClone(active(x.s))
    const mine = signed.find((k: any) => k.party === 'org_xingqiao')
    for (let i = 0; i < 5; i++) await x.play([])
    await x.play([c('note_contract', { party: '星橋傳媒', title: mine.title, terms: ['班表照舊'] })])
    await x.play([c('note_contract', { party: mine.id, title: '勞動合約', terms: ['班表照舊'] })])
    expect(active(x.s)).toEqual(signed)
    expect(notices(x.s)).toEqual([])
    expect(lines(x.s).join()).not.toContain('合約清單')
  })

  it('帶正文協議的 id：同名或在續約才是那一張；另一個名稱照樣另開', async () => {
    const x = stage()
    await x.play([DEAL3()])
    const id = stories(x.s)[0].id
    await x.play([c('note_contract', { party: id, title: '代言協議', terms: ['每月拍三支短片'] })])
    expect(stories(x.s)).toMatchObject([{ id, clauses: [{ text: '每月拍三支短片' }] }])
    await x.play([c('note_contract', { party: id, title: '保密協議', terms: ['不得外傳'] })])
    expect(stories(x.s).map((k) => [k.title, k.party])).toEqual([['代言協議', stories(x.s)[0].party], ['保密協議', stories(x.s)[0].party]])
  })

  it('條文抄回來帶著條號：拿掉；句子本身的數字不動', async () => {
    const x = stage()
    await x.play([DEAL3({ terms: ['1 每月拍兩支', '2、不得接競品', '3. 1.5 倍賠償'] })])
    expect(stories(x.s)[0].clauses.map((k: any) => k.text)).toEqual(['每月拍兩支', '不得接競品', '1.5 倍賠償'])
    await x.play([DEAL3({ terms: ['30 天前告知', '1.5 倍賠償'] })])
    expect(stories(x.s)[0].clauses.map((k: any) => k.text)).toEqual(['30 天前告知', '1.5 倍賠償'])
  })

  it('違約紀錄存當時的條文；之後改條文不影響', async () => {
    const x = stage()
    await x.play([DEAL3({ terms: ['每月拍兩支短片', '不得接競品'] })])
    const id = stories(x.s)[0].id
    await x.play([c('note_breach', { contract: id, clause: '2', note: '接了競品的案子' })])
    await x.play([c('note_contract', { party: id, title: '代言協議', terms: ['不得外傳'] })])
    expect(stories(x.s)[0].breaches).toMatchObject([{ number: '2', text: '不得接競品', note: '接了競品的案子' }])
    eachBranchReplays(x.s)
  })
})

describe('改條文與續約的說明', () => {
  it('清單上有正文談成的協議時萃取才帶', async () => {
    const x = stage()
    const extraction = async () => {
      x.fake.calls.length = 0
      await x.play([])
      return x.fake.calls.filter((k) => k.task === 'extraction').map((k) => `${k.system}\n${k.user}`).join()
    }
    expect(await extraction()).not.toContain('renew')
    await x.play([DEAL('老周')])
    expect(await extraction()).toContain('續約加 renew')
  })
})
