// 萃取分三組送（ADR 0069；INV-132）：會是同一件事的放同一組。每一組只列自己的指令、不提別組的欄位；送錯組的丟掉；
// 已經記好的清單與已知名單三組都給；預設不分，合成一個請求。
// 這裡測核心的規則；各模組的指令放在哪一組，由 tests/pending/extraction-groups.test.ts 檢查。

import { describe, expect, it } from 'vitest'
import type { ChatRequest } from '../src/ai/types'
import type { GameModule } from '../src/kernel/types'
import { turnChanges } from '../src/pipeline/changes'
import { extractionPrompt } from '../src/pipeline/extract'
import { reextractState, reextractTurn, runTurn } from '../src/pipeline/turn'
import { defaultPromptSet } from '../src/prompts/defaults'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any
const NAR = '小棠把外套掛好，收下主角遞來的錢。'.repeat(4)

const cmd = (type: string, extra: object = {}) => ({
  type,
  tier: 2,
  description: `記下 ${type}`,
  params: { what: '什麼' },
  sources: ['intent', 'extraction'],
  resolve: (ctx: any, c: any, out: any) => void out.facts.push(ctx.emit(`did_${type}`, { what: c.params.what }).summary),
  ...extra,
})
const ev = (type: string) => ({ [`did_${type}`]: { reduce: () => {}, summary: (e: any) => `${type}：${e.payload.what}` } })

/** 錢的模組：整個模組放在 deals；其中一個指令自己說放 look */
const money: GameModule = any({
  id: 'test.money',
  name: '錢（測試）',
  tier: 'common',
  extractionGroup: 'deals',
  commands: [cmd('pay_for'), cmd('try_on', { group: 'look' })],
  events: { ...ev('pay_for'), ...ev('try_on') },
  extraction: [{ id: 'm1', text: '付錢用 pay_for，不要再寫進 facts', grouped: '付錢用 pay_for' }, { id: 'm2', text: '試穿用 try_on', group: 'look' }, { id: 'm3', text: '', grouped: '試穿不用付錢', group: 'look' }],
  prompt: [
    { id: 'm.data', title: '帳戶', tasks: ['extraction'], placement: 'state', render: () => '現金一千' },
    { id: 'm.how', title: '怎麼記帳', tasks: ['extraction'], placement: 'state', group: 'deals', render: (_ctx: any, group?: string) => `分期的寫 pay_for 一次${group ? '' : '，試穿的用 try_on'}` },
    { id: 'm.setting', title: '記帳的習慣', tasks: ['extraction'], placement: 'setting', group: 'deals', render: () => '零頭四捨五入' },
  ],
  contributes: { standing: () => [{ id: 'd1', what: '欠款', who: '阿海', amount: '¥300' }] },
})
/** 沒有寫組的模組：人與事 */
const talk: GameModule = any({ id: 'test.talk', name: '人（測試）', tier: 'common', commands: [cmd('hear_of')], events: ev('hear_of'), extraction: [{ id: 't1', text: '聽說的用 hear_of' }] })

const DEALS = '這一次只記：錢、東西與約定。'
const LOOK = '這一次只記：穿著、身體與外觀。'
const groupOf = (r: ChatRequest) => (r.user.includes(DEALS) ? 'deals' : r.user.includes(LOOK) ? 'look' : 'story')

type Reply = Partial<Record<'deals' | 'look' | 'story', unknown>>
function stage(reply: Reply = {}, { intent = [] as object[], mode = 'groups' as 'groups' | null } = {}) {
  const answer = { ...reply }
  const { session: s, fake } = testSession(
    {
      intent: JSON.stringify({ commands: intent }),
      narration: NAR,
      extraction: (r: ChatRequest) => {
        const a = answer[groupOf(r)]
        if (a instanceof Error) throw a
        return typeof a === 'string' ? a : JSON.stringify(a ?? (groupOf(r) === 'story' ? { narrativeLine: '一段往來' } : {}))
      },
    },
    [money, talk],
  )
  if (mode) s.ai.config.extractionSplit = mode
  return { s, answer, sent: () => fake.calls.filter((r) => r.task === 'extraction') }
}
const c = (type: string, what = 'x') => ({ type, params: { what } })

describe('送出', () => {
  it('預設不分：合成一個請求；設定 groups 才分三個', async () => {
    const one = stage({}, { mode: null })
    await runTurn(one.s, '付錢')
    expect(one.sent()).toHaveLength(1)
    const three = stage()
    await runTurn(three.s, '付錢')
    expect(three.sent().map(groupOf)).toEqual(['deals', 'look', 'story'])
  })

  it('沒有自己的指令的組不送', async () => {
    const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: NAR, extraction: '{"narrativeLine":"一段往來"}' }, [talk])
    s.ai.config.extractionSplit = 'groups'
    await runTurn(s, '聊聊')
    const sent = fake.calls.filter((r) => r.task === 'extraction')
    // 核心只有「身體的改變」是身體那一組的，沒有錢的指令
    expect(sent.map(groupOf)).toEqual(['look', 'story'])
  })

  it('每一組只列自己的指令、提示與片段；沒寫組的片段（只有資料）三組都給', async () => {
    const x = stage()
    await runTurn(x.s, '付錢')
    const [deals, look, story] = x.sent().map((r) => `${r.system}\n${r.user}`) as [string, string, string]
    const has = (t: string) => ['pay_for', 'try_on', 'hear_of', 'note_body_change'].filter((k) => t.includes(k))
    expect(has(deals)).toEqual(['pay_for'])
    expect(has(look)).toEqual(['try_on', 'note_body_change'])
    expect(has(story)).toEqual(['hear_of'])
    expect([deals, look, story].map((t) => t.includes('怎麼記帳'))).toEqual([true, false, false])
    expect([deals, look, story].map((t) => t.includes('零頭四捨五入'))).toEqual([true, false, false])
    for (const t of [deals, look, story]) expect(t).toContain('現金一千')
    // 只有分組送時才需要的提醒
    expect([deals, look, story].map((t) => t.includes('- 試穿不用付錢'))).toEqual([false, true, false])
  })

  it('只記指令的兩組：說明與規則都不提別組的欄位；規則是換過說法的那幾條', async () => {
    const x = stage()
    await runTurn(x.s, '付錢')
    for (const r of x.sent().slice(0, 2)) {
      for (const field of ['narrativeLine', 'facts', 'npcNotes', '"scene"', 'characters', 'importance', 'aliases', '寫在 scene']) expect(`${r.system}\n${r.user}`, field).not.toContain(field)
      expect(r.system).toContain('判定摘要列著已經記好的事')
      expect(r.system).toContain('正文寫主角已經做了的決定')
      expect(r.system).toContain('記下的每一段文字一律用')
      expect(r.system).not.toContain('寫年齡')
      expect(r.user).toContain('其他的有別人記，不用寫、不用提醒，也不用補。')
    }
    const story = x.sent()[2]!
    // 人與事那一組：規則和合成一個時一樣
    for (const e of defaultPromptSet().tasks.extraction.rules.filter((e) => !e.text.includes('{{'))) expect(story.system, e.id).toContain(e.text)
    expect(story.user).toContain('由遊戲另外記，不寫進 facts 與 npcNotes')
  })

  it('已經記好的清單（這一輪的、之前還算數的）與已知名單三組都給；別組的指令名稱不寫出來', async () => {
    const x = stage({}, { intent: [c('pay_for', '午飯')] })
    await runTurn(x.s, '付午飯錢')
    const [deals, look, story] = x.sent().map((r) => r.user) as [string, string, string]
    expect(deals).toContain('- pay_for：pay_for：午飯')
    for (const t of [look, story]) {
      expect(t).toContain('- pay_for：午飯')
      expect(t).not.toContain('- pay_for：pay_for：午飯')
    }
    for (const t of [deals, look, story]) {
      expect(t).toContain('〔d1〕欠款｜阿海｜¥300')
      expect(t).toContain('已知的人物')
      expect(t).toContain('已知的地點')
    }
  })
})

describe('收回來的', () => {
  it('三組的指令接在一起：錢 → 身體 → 其他，id 不重複；紀要、事實、人物、時空只用人與事那一組的', async () => {
    const x = stage({
      deals: { commands: [c('pay_for', '襯衫')], facts: ['花了錢'], narrativeLine: '錢那一組寫的' },
      look: { commands: [c('try_on', '襯衫')], characters: [{ name: '路人', new: true, age: 30, role: 'present' }] },
      story: { narrativeLine: '小棠陪主角買襯衫', facts: ['小棠下週生日'], commands: [c('hear_of', '小棠的生日')] },
    })
    const r = await runTurn(x.s, '買襯衫')
    const parsed = x.s.state.events.find((e) => e.type === 'extraction_parsed')!.payload as any
    expect(parsed.commands.map((k: any) => [k.id, k.type])).toEqual([['t1.x1', 'pay_for'], ['t1.x2', 'try_on'], ['t1.x3', 'hear_of']])
    expect(parsed.narrativeLine).toBe('小棠陪主角買襯衫')
    expect(parsed.facts).toEqual(['小棠下週生日'])
    expect(parsed.characters).toEqual([])
    expect(turnChanges(x.s).filter((l) => l.kind === 'change').map((l) => l.text)).toEqual(expect.arrayContaining(['pay_for：襯衫', 'try_on：襯衫', 'hear_of：小棠的生日']))
    expect(r.warnings).toEqual([])
    expect(r.extractionPrompts).toHaveLength(3)
    eachBranchReplays(x.s)
  })

  it('送錯組的丟掉：不執行、不警告玩家，記在請求上給量測看；不認得的指令照舊說沒有記錄', async () => {
    const { extract } = await import('../src/pipeline/extract')
    const x = stage({ story: { narrativeLine: '一段往來', commands: [c('pay_for', '重複的'), c('hear_of', '一件事'), c('fly_away')] }, deals: { commands: [c('pay_for', '午飯'), c('hear_of', '錢那一組寫的')], scene: { time: '09:00' }, mood: '好' } })
    const r = await runTurn(x.s, '付錢')
    const did = x.s.state.events.filter((e) => e.type.startsWith('did_')).map((e) => e.payload.what)
    expect(did).toEqual(['午飯', '一件事'])
    expect(r.warnings).toEqual([])
    expect(r.rejected).toHaveLength(1)
    const ex = await extract(x.s, { brief: r.brief, body: r.body, input: '付錢' })
    expect(ex.requests.map((q) => [q.group, q.dropped?.length ?? 0])).toEqual([['deals', 3], ['look', 0], ['story', 1]])
    expect(ex.requests[2]!.dropped).toEqual(['pay_for'])
  })

  it('一組失敗：其他兩組照記，說清楚是哪一組；再記一次整個重來', async () => {
    const x = stage({ deals: new Error('連不上'), look: { commands: [c('try_on', '襯衫')] } })
    const r = await runTurn(x.s, '買襯衫')
    expect(r.warnings.join('\n')).toContain('萃取（錢、東西與約定）失敗')
    expect(x.s.state.events.some((e) => e.type === 'did_try_on')).toBe(true)
    await expect(reextractTurn(x.s)).rejects.toThrow()
    x.answer.deals = { commands: [c('pay_for', '襯衫')] }
    expect(reextractState(x.s).can).toBe(true)
    await reextractTurn(x.s)
    expect(x.s.state.events.filter((e) => e.type.startsWith('did_')).map((e) => e.type)).toEqual(['did_pay_for', 'did_try_on'])
    eachBranchReplays(x.s)
  })

  it('不是 JSON 的那一組：警告寫哪一組', async () => {
    const x = stage({ look: '沒有要記的。' })
    const r = await runTurn(x.s, '買襯衫')
    expect(r.warnings.join('\n')).toContain('萃取（穿著、身體與外觀）的輸出不是 JSON')
  })
})

describe('不分組時不變', () => {
  it('合成一個與拆三段的提示詞和有沒有寫 group 無關', () => {
    const plain = ({ extractionGroup: _g, ...m }: any): GameModule => ({
      ...m,
      commands: m.commands.map(({ group: _x, ...k }: any) => k),
      extraction: m.extraction.map(({ group: _x, grouped: _y, ...k }: any) => k),
      prompt: m.prompt.map(({ group: _x, ...k }: any) => k),
    })
    const make = (m: GameModule) => testSession({}, [m, talk]).session
    const x = { brief: { facts: [], sceneMode: 'narrative', location: '家', time: 0, participants: [] } as any, body: NAR, input: '' }
    const [a, b] = [money, plain(money)].map((m) => extractionPrompt(make(m), x))
    expect(a!.user).toBe(b!.user)
    expect(a!.system).toBe(b!.system)
  })
})
