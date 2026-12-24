// 真 AI 長局找到的錯誤，核心管線的五項（dev/bugs/2026-12-23-AI-51、66、77、06、01）。
// 使用者原則：限制寫在提示詞，程式只做結構檢查（ADR 0019、0021）。程式只改了一處：意圖解析的 ask 寫在 params 裡也認（AI-51）；
// 其餘四項是提示詞，這裡看它們真的送出去、舊的提示詞組也拿得到，效果由真 AI 複測。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import { runAction } from '../src/pipeline/actions'
import { answerCommand, runInstant } from '../src/pipeline/changes'
import { runStaged } from '../src/pipeline/panels'
import { parseIntent } from '../src/pipeline/intent'
import { appView } from '../src/pipeline/device'
import { FACT_TIDY_SPEC } from '../src/pipeline/maintain'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { defaultPromptSet } from '../src/prompts/defaults'
import { loadPromptSet } from '../src/prompts/promptset'
import type { TaskId } from '../src/prompts/types'
import { energyFixture, type EnergyFixtureState } from '../src/testing/fixtures'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any
const j = (...commands: unknown[]) => JSON.stringify({ commands })
const NAR = '你把杯子放回桌上，等對方先開口。'
const NONE = '{"commands":[]}'

const saved = (patch: (raw: any) => void) => {
  const raw = JSON.parse(JSON.stringify(defaultPromptSet()))
  patch(raw)
  return loadPromptSet(raw)
}
const ruleText = (task: TaskId, id: string, set = defaultPromptSet()) => set.tasks[task].rules.find((r) => r.id === id)!.text

// ---- AI-51 ----

describe('AI-51：AI 說要先問玩家的，一定先問', () => {
  const signed = (s: Session) => (s.state.modules['test.energy'] as EnergyFixtureState).signed
  const one = (first: string, then = NONE) => testSession({ intent: inSequence(first, then), narration: NAR, extraction: '{}' }, [energyFixture]).session

  it('ask 寫在 params 裡面：跳確認、不簽；參數裡不留 ask；按確認才簽', async () => {
    const s = one(j({ type: 'test_sign_contract', params: { offer: 'of1139', ask: true } }))
    const r = await runTurn(s, '這間多少錢、押金多少？可以的話我想租。')
    expect(signed(s)).toBe(false)
    expect(r.pending).toHaveLength(1)
    expect(s.state.pending[0]!.command).toMatchObject({ type: 'test_sign_contract', params: { offer: 'of1139' }, ask: true })
    expect(s.state.pending[0]!.command.params).not.toHaveProperty('ask')
    await runTurn(s, '', { commands: [answerCommand(s.state.pending[0]!.id, 'confirm')] })
    expect(signed(s)).toBe(true)
    eachBranchReplays(s)
  })

  it('兩個位置、寫成文字的 true 都認；沒有要問的照舊直接做，參數裡也不留 ask', async () => {
    const parse = async (c: Record<string, unknown>) => (await parseIntent(one(j(c)), '好吧……', '')).commands[0]!
    for (const c of [{ params: { a: 1 }, ask: true }, { params: { a: 1, ask: true } }, { params: { a: 1 }, ask: 'true' }, { params: { a: 1, ask: 'true' } }, { params: { a: 1, ask: true }, ask: false }])
      expect(await parse({ type: 'test_sign_contract', ...c }), JSON.stringify(c)).toMatchObject({ params: { a: 1 }, ask: true })
    for (const c of [{ params: { a: 1 } }, { params: { a: 1 }, ask: false }, { params: { a: 1, ask: false } }]) {
      const got = await parse({ type: 'test_sign_contract', ...c })
      expect(got, JSON.stringify(c)).not.toHaveProperty('ask')
      expect(got.params).toEqual({ a: 1 })
    }
  })

  it('問過之後玩家說清楚：和卡上那件事對得起來，做一次、卡不留著', async () => {
    const s = one(j({ type: 'test_sign_contract', params: { offer: 'x', ask: true } }), j({ type: 'test_sign_contract', params: { offer: 'x' } }))
    await runTurn(s, '好像可以吧……')
    await runTurn(s, '好，我簽')
    expect(signed(s)).toBe(true)
    expect(s.state.pending).toEqual([])
    expect(s.state.events.filter((e) => e.type === 'confirmed')).toHaveLength(1)
  })

  it('給 AI 的寫法：有一個完整的例子，照抄就會被當成要問；鎖定的 I2 也寫明位置（輸出格式被玩家改過的也看得到）', async () => {
    const { outputSpec } = defaultPromptSet().tasks.intent
    const example = /\{"type":"指令","params":\{"參數":"值"\},"ask":true\}/.exec(outputSpec)
    expect(example, outputSpec).not.toBeNull()
    expect(outputSpec).toContain('和 params 並排')
    const got = await parseIntent(one(j(JSON.parse(example![0]))), '嗯', '')
    expect(got.commands[0]).toMatchObject({ params: { 參數: '值' }, ask: true })
    const i2 = defaultPromptSet().tasks.intent.rules.find((r) => r.id === 'I2')!
    expect(i2.locked).toBe(true)
    expect(i2.text).toContain('"ask": true（和 params 並排，不寫在 params 裡）')
  })

  it('存著的提示詞組：沒改過的輸出格式換成新的，玩家自己寫的照舊', () => {
    const OLD =
      '只輸出一個 JSON 物件，不要其他文字：\n{"commands":[{"type":"指令","params":{}}],"summary":"一句話描述玩家這輪想做什麼","recall":["那件事的關鍵詞（一件事一條，可省略）"]}\n沒有指令時 commands 為空陣列；重大行動的話有歧義時，那個指令加上 "ask": true。'
    const now = defaultPromptSet().tasks.intent.outputSpec
    expect(now).not.toBe(OLD)
    expect(saved((r) => (r.tasks.intent.outputSpec = OLD)).tasks.intent.outputSpec).toBe(now)
    expect(saved((r) => (r.tasks.intent.outputSpec = '我自己的')).tasks.intent.outputSpec).toBe('我自己的')
  })

  describe('全部的題材模組一起', () => {
    it('沒有一個指令的參數叫 ask（會被當成要問玩家而拿掉）', () => {
      const commands = lustincity.modules.flatMap((m) => m.commands ?? [])
      expect(commands.length).toBeGreaterThan(50)
      expect(commands.filter((c) => Object.hasOwn(c.params ?? {}, 'ask')).map((c) => c.type)).toEqual([])
    })

    /** 主角在 at，銀行卡有十萬；沒有偶遇、沒有主動的訊息 */
    function stage(at: string, time = 10 * 60) {
      const next: { intent: unknown[] } = { intent: [] }
      const world = (w: World): World => {
        const x = structuredClone(any(w))
        x.start = { ...x.start, locationId: at, time }
        for (const a of x.start.modules.economy.accounts) if (a.id === 'bank') a.balance = 100_000
        for (const t of x.modules.encounters.tables) t.chance = 0
        for (const e of x.modules.organization.events) e.chance = 0
        x.modules.phone.proactive = { ...x.modules.phone.proactive, perDay: 0 }
        for (const p of Object.values<any>(x.modules.phone.people ?? {})) delete p.perDay
        return x
      }
      const { session: s } = testSession({ intent: () => j(...next.intent.splice(0)), narration: NAR, extraction: '{}' }, lustincity.modules, { world })
      const q = (name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
      const say = (input: string, type: string, params: Record<string, unknown>) => {
        next.intent = [{ type, params: { ...params, ask: true } }]
        return runTurn(s, input)
      }
      const confirm = () => runTurn(s, '', { commands: [answerCommand(s.state.pending[0]!.id, 'confirm')] })
      return { s, q, say, confirm, money: () => q('economy.balance') as number }
    }

    it('租約：先問，錢沒少、住處沒變；確認之後才簽、只付一次', async () => {
      const x = stage('fsic_2307')
      await runAction(x.s, 'housing.rent')
      const offer = x.q('contract.offers').find((o: any) => o.subject === 'fsic_2307')
      const before = x.money()
      const r = await x.say('這間多少錢、押金多少？可以的話我想租。', 'sign_contract', { offer: offer.id })
      expect(r.pending).toHaveLength(1)
      expect(x.money()).toBe(before)
      expect(x.q('housing.homes')).toEqual(['old_compound'])
      await x.confirm()
      expect(x.q('housing.homes')).toEqual(['old_compound', 'fsic_2307'])
      expect(x.money()).toBeLessThan(before)
      expect(x.q('contract.contracts').filter((c: any) => c.subject === 'fsic_2307')).toHaveLength(1)
      eachBranchReplays(x.s)
    })

    it('工作合約、辭職：先問；確認才進、才離職', async () => {
      const x = stage('fsic_15f_studio', 19 * 60)
      await runAction(x.s, 'organization.apply')
      const offer = x.q('contract.offers').find((o: any) => o.party === 'org_xingqiao')
      expect((await x.say('聽起來好像可以吧……那就先這樣？', 'sign_contract', { offer: offer.id })).pending).toHaveLength(1)
      expect(x.q('organization.memberOf', 'org_xingqiao')).toBeNull()
      await x.confirm()
      const job = x.q('organization.memberOf', 'org_xingqiao')
      expect(job.position).toBe('assistant')
      const r = await x.say('要不然助理這份工作就做到這裡吧？', 'terminate_contract', { contract: job.contract })
      expect(r.pending).toHaveLength(1)
      expect(x.q('organization.memberOf', 'org_xingqiao').position).toBe('assistant')
    })

    it('借錢：先問，沒有債；療程：猶豫時只問，沒有接受', async () => {
      const x = stage('university')
      const before = x.money()
      expect((await x.say('要不要跟以寧借個兩千塊……好像也行吧。', 'borrow', { from: 'roommate_zhou', amount: 500 })).pending).toHaveLength(1)
      expect(x.money()).toBe(before)
      expect(any(x.s.state.modules.economy).debts).toEqual([])
      const y = stage('fsic_b3', 14 * 60)
      expect((await y.say('聽起來好像可以吧……應該不會太痛？', 'accept_treatment', { treatment: '鼻型微調' })).pending).toHaveLength(1)
      expect((y.q('treatment.items') ?? []).filter((t: any) => t.status === 'accepted')).toEqual([])
    })
  })
})

// ---- AI-66 ----

describe('AI-66：寫進故事那一輪不把付過的錢再付一次（提示詞）', () => {
  const MSG = 'phone.messages'
  const ONLY = 'spend 只在主角這幾句話自己寫了要轉多少錢時才送，金額照那一句寫。'

  function stage() {
    const { session: s, fake } = testSession({ intent: NONE, narration: NAR, extraction: '{}' }, lustincity.modules, {
      world: (w) => {
        const x = structuredClone(any(w))
        x.start = { ...x.start, locationId: 'university', time: 10 * 60 }
        return x
      },
    })
    const page = () => any(appView(s, MSG, { page: 'chat', id: 'roommate_zhou' })).blocks.find((b: any) => b.kind === 'chat')
    const intent = () => fake.calls.filter((c) => c.task === 'intent').at(-1)!.user
    return { s, page, intent }
  }

  it('按「結束」：意圖解析知道訊息都傳完了、以前付過的不要再付；說好現在轉的照樣要送', async () => {
    const { s, page, intent } = stage()
    const send = page().send
    expect(runInstant(s, { type: send.command, params: { ...send.params, [send.param]: '我搬好了，改天請你吃飯，米我會還你。' } })).toMatchObject({ ok: true })
    const end = page().end
    await runStaged(s, '', [{ label: end.label, command: { type: end.command, params: end.params } }])
    const user = intent()
    expect(user).toContain('主角→周以寧：我搬好了')
    expect(user).toContain(ONLY)
    expect(user).not.toContain('只補這些話裡新答應的事')
    expect(user).not.toContain('再付一次')
    expect(user).toContain('一定送 spend')
    // 沒有要寫進故事的對話：沒有這一段
    await runTurn(s, '喝水')
    expect(intent()).not.toContain(ONLY)
  })
})

// ---- AI-77 ----

describe('AI-77：主角的別名只記固定的（提示詞）', () => {
  it('萃取的角色一段寫明哪些不記；合在一起與拆開都看得到；花名照記', async () => {
    const LINE = '主角的別名只記固定的稱呼或花名：隨口叫的、別人名牌上的名字、叫錯的都不記。'
    const { session: s, fake } = testSession({ intent: NONE, narration: NAR, extraction: JSON.stringify({ characters: [{ id: 'pc', aliases: ['小夜'] }] }) })
    await runTurn(s, '自我介紹')
    expect(fake.calls.filter((c) => c.task === 'extraction').at(-1)!.user).toContain(LINE)
    expect(s.state.protagonist.aliases).toEqual(['小夜'])
    s.ai.config.extractionSplit = true
    await runTurn(s, '聊天')
    expect(fake.calls.filter((c) => c.task === 'extraction').slice(1).filter((c) => c.user.includes(LINE))).toHaveLength(1)
  })
})

// ---- AI-06 ----

describe('AI-06：整理已知事實不收掉還成立的事（提示詞；字句已用真 AI 試過）', () => {
  const KEEP =
    '下面這些不管多久以前記的都不是瑣事，要紀要寫明已經結束才收：過敏與身體狀況；密碼、帳號、證件期限；借出去、借進來、答應要送的東西；還沒到日期的約定、考試、來電；還在進行的申請、訂單、療程、欠款；現在的工作與固定的時段。'
  const WHOLE = '合併後仍是一句 40 字內的話，每一條裡的數字、金額、日期（第幾天）、條件、人名都要還在；40 字寫不下就不合併，分開留著。'

  it('兩句照試過的寫在第 2、第 3 步，真的送出去', async () => {
    const steps = FACT_TIDY_SPEC.split('\n')
    expect(steps.find((l) => l.startsWith('2.'))).toMatch(new RegExp(`某個時刻的小事。${KEEP}$`))
    expect(steps.find((l) => l.startsWith('3.'))!.endsWith(WHOLE)).toBe(true)
    let n = 0
    const { session: s, fake } = testSession({
      intent: NONE,
      narration: NAR,
      extraction: () => JSON.stringify(n++ ? {} : { facts: ['對芒果過敏', ...Array.from({ length: 21 }, (_, i) => `櫃子裡的東西${i}`)] }),
      summarization: '{"expired":[],"merged":[]}',
    })
    await runTurn(s, '整理')
    await runTurn(s, '再整理')
    const tidy = fake.calls.find((c) => c.task === 'summarization' && c.user.includes('要整理的已知事實'))!
    expect(tidy.user).toContain(KEEP)
    expect(tidy.user).toContain(WHOLE)
  })
})

// ---- AI-01（只有正文那一半） ----

describe('AI-01：說去買東西就寫到付完錢、拿到手（提示詞）', () => {
  const BUY = '玩家說去買某樣東西，這一輪就寫到付了錢、拿到手；店裡沒有、錢不夠時，寫清楚沒買成。不要停在選貨或結帳之前。'
  const OLD_N10 =
    '玩家這一輪說主角要做的事，正文寫成主角做了、寫到有結果（說要還書，就寫到書還掉）；判定摘要寫成沒有發生、失敗或等玩家回答的行動，和結果裡沒有的重大決定，照判定摘要寫。不替主角改變、拖延或放棄玩家的意圖。上一段正文停在半途、玩家說過要做的事，這一輪玩家沒有再提時，當作照玩家原本說的做完了，帶過即可（例：「還完書之後」），不寫成主角改了主意。'

  it('寫在 N10（照玩家說的做）裡，正文的請求帶著', async () => {
    const { session: s, fake } = testSession({ intent: NONE, narration: NAR, extraction: '{}' })
    await runTurn(s, '拿上鑰匙，下樓去買洗衣精')
    // 「和結果裡沒有的重大決定」拿掉了：正文可以替主角決定（ADR 0068）
    expect(ruleText('narration', 'N10')).toBe(`${OLD_N10.replace('，和結果裡沒有的重大決定', '')}${BUY}`)
    expect(fake.calls.find((c) => c.task === 'narration')!.system).toContain(BUY)
  })

  it('存著的提示詞組：沒改過的 N10 換成新的，改過的照舊，關掉的還是關著', () => {
    const n10 = (text: string, on = true) => saved((r) => (r.tasks.narration.rules = [{ id: 'N10', name: '照玩家說的做', text, on }])).tasks.narration.rules.find((x) => x.id === 'N10')!
    expect(n10(OLD_N10).text).toBe(ruleText('narration', 'N10'))
    expect(n10(OLD_N10, false).on).toBe(false)
    expect(n10('我自己寫的').text).toBe('我自己寫的')
  })
})
