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
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const loaded = loadWorld(lustincity.packs as any)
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
