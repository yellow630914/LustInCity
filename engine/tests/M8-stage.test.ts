// M8 舞台的整合測試（dev/work/M8-wiring.md；附錄 C 階段 9；M8-overview §6、§7）：魔都迷途的世界包與 lustincity.modules
// （登錄 treatment、courses 之後）、假 AI。編號對著工單的十二條。偶遇的機率、主動傳訊息、上班與上課途中的事都改成 0（結果固定）。
//
// 已用拋棄式的原型（課程模組與校園資料是簡化的）跑通過；開局的勾選項目與開選修清單走的是真的 applyStart 與 upkeepJobs。
// 如果是測試自己寫錯，照工單改測試並在回報寫明，不要反過來改模組。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { runAction } from '../src/pipeline/actions'
import { answerCommand, runInstant } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { createSession, moduleCtx, type Session } from '../src/pipeline/session'
import { saveGame } from '../src/pipeline/timeline'
import { regenerateTurn, rewindTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

/** 開局的勾選項目（M8-start） */
const START = '../src/world/start'

const any = (x: unknown) => x as any
const DAY = 24 * 60
const WEEK = 7 * DAY
const at = (h: number, m = 0) => h * 60 + m
const XU = 'resident_xu'
const HALL = 'fsic_b3'
const INNER = 'fsic_b3_inner'

type Patch = (w: any) => void
const startAt = (locationId: string, time?: number): Patch => (w) => void (w.start = { ...w.start, locationId, ...(time !== undefined ? { time } : {}) })
const bank = (amount: number): Patch => (w) => void (w.start.modules.economy.accounts = w.start.modules.economy.accounts.map((a: any) => ({ ...a, balance: a.id === 'bank' ? amount : 0 })))
/** 沒有偶遇、沒有主動的訊息、上班與上課途中沒有事 */
const calm: Patch = (w) => {
  for (const e of w.modules.organization.events) e.chance = 0
  for (const t of w.modules.encounters.tables) t.chance = 0
  w.modules.phone.proactive = { ...w.modules.phone.proactive, perDay: 0 }
  for (const p of Object.values<any>(w.modules.phone.people ?? {})) delete p.perDay
  if (w.modules.courses) w.modules.courses.interruptions = []
}

interface Opts {
  patches?: Patch[]
  /** 不登錄這幾個模組（和登錄之前比） */
  without?: string[]
  /** 假 AI 開的選修清單（沒有給就是壞掉的 JSON） */
  offer?: unknown
}

function stage(o: Opts = {}) {
  if (!o.without) for (const id of ['treatment', 'courses']) expect(lustincity.modules.map((m) => m.id), id).toContain(id)
  const next: { intent: unknown[]; extraction: Record<string, unknown> } = { intent: [], extraction: {} }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    for (const p of [calm, ...(o.patches ?? [])]) p(x)
    return x
  }
  const modules = lustincity.modules.filter((m) => !o.without?.includes(m.id)) as GameModule[]
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她把話聽完，低頭看了一眼時間。',
      extraction: () => {
        const e = next.extraction
        next.extraction = {}
        return JSON.stringify({ narrativeLine: '過了一會兒', facts: [], ...e })
      },
      summarization: (r) => {
        if (r.user.includes('要更新的部位（主角）')) return rewrite(r.user)
        if (r.user.includes('"courses"')) return o.offer ? JSON.stringify({ courses: o.offer }) : '壞掉的'
        return JSON.stringify({ text: '這段日子的摘要。', keyFacts: [], facts: [] })
      },
    },
    modules,
    { world },
  )
  const play = (input: string, p: { intent?: unknown[]; commands?: unknown[]; extraction?: Record<string, unknown> } = {}) => {
    next.intent = [...(p.intent ?? [])]
    next.extraction = { ...(p.extraction ?? {}), ...(p.commands ? { commands: p.commands } : {}) }
    return runTurn(s, input)
  }
  const ui = (...commands: { type: string; params?: Record<string, unknown> }[]) => runTurn(s, '', { commands })
  const wait = (minutes: number) => ui({ type: 'wait', params: { minutes } })
  /** 等到某個時間（已經過了就不等） */
  const until = async (t: number) => void (t > s.state.time && (await wait(t - s.state.time)))
  const calls = (task: string) => fake.calls.filter((x) => x.task === task).map((x) => `${x.system}\n${x.user}`)
  const last = (task: string) => calls(task).at(-1) ?? ''
  return { s, fake, play, ui, wait, until, calls, last }
}
/** 假的部位維護：請它改的每一個都改成「改寫過的〈id〉」，依據寫上全部的編號 */
const rewrite = (prompt: string) => {
  const ids = [...prompt.matchAll(/^\[([a-z]+)\] /gm)].map((m) => m[1]!)
  const from = [...prompt.matchAll(/^\[([A-Z]\d*)\] /gm)].map((m) => m[1]!)
  return JSON.stringify({ parts: ids.map((part) => ({ part, text: `改寫過的${part}`, from })) })
}

const c = (type: string, params: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ type, params, ...extra })
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const total = (s: Session) => q(s, 'economy.accounts').reduce((a: number, x: any) => a + x.balance, 0) as number
const debts = (s: Session) => q(s, 'economy.debts') as any[]
const cards = (s: Session) => q(s, 'treatment.items') as any[]
const courses = (s: Session) => any(s.state.modules.courses)
const calendar = (s: Session) => q(s, 'core.calendar.entries') as any[]
const system = (s: Session, type: string, params: Record<string, unknown>) => resolveCommands(s, [any({ id: `sys.${type}.${s.state.nextSeq}`, type, params, source: 'system', tier: 2 })], { ambient: false })

const NOSE = { name: '鼻型微調', status: 'proposed', effect: '山根高一點，側面線條順', parts: ['expression'], price: 18000 }
const SAID = '好，就做這個，先付三千'

describe('療程', () => {
  it('1. 前廳打聽 → 等決定 → 要做 → 只扣一次、欠款照總價核成 15,000 → 付尾款，欠款清掉；錢不夠一樣成立', async () => {
    const x = stage({ patches: [startAt(HALL, DAY + at(14)), bank(30000)] })
    await x.play('問問鼻子可以怎麼調', { commands: [c('record_treatment', NOSE)] })
    expect(cards(x.s)).toEqual([expect.objectContaining({ status: 'proposed', price: 18000 })])
    const id = cards(x.s)[0].id
    const money = total(x.s)
    const r = await x.play(SAID, {
      intent: [c('accept_treatment', { treatment: id })],
      commands: [c('record_treatment', { id, name: NOSE.name, status: 'accepted', said: SAID, paid: 3000 }), c('owe', { to: '塞壬生命美學中心', amount: 15800, what: '鼻型微調尾款' }), c('spend', { amount: 3000, what: '鼻型微調訂金' })],
    })
    // 重複的那一筆只留一句提示
    expect(r.rejected.filter((t) => !t.includes('已經記過了'))).toEqual([])
    expect(cards(x.s)).toEqual([expect.objectContaining({ status: 'accepted', paid: 3000 })])
    expect([total(x.s), debts(x.s).map((d) => d.amount)]).toEqual([money - 3000, [15000]])
    await x.play('今天把尾款付掉', { commands: [c('record_treatment', { id, name: NOSE.name, status: 'accepted', paid: 15000 })] })
    expect([total(x.s), debts(x.s)]).toEqual([money - 18000, []])
    eachBranchReplays(x.s)

    const poor = stage({ patches: [startAt(HALL, DAY + at(14)), bank(100)] })
    const r2 = await poor.play('我要做鼻型微調', { intent: [c('accept_treatment', { treatment: '鼻型微調' })] })
    expect([r2.rejected, r2.pending]).toEqual([[], []])
    expect(cards(poor.s)).toEqual([expect.objectContaining({ status: 'accepted' })])
  })

  it('2. 沒有卡當場說要做：另一個名稱補內容還是一張；意圖漏掉、正文寫做了 → 已接受，只寫提案 → 等決定；猶豫 → 確認卡', async () => {
    const here = { patches: [startAt(HALL, DAY + at(14)), bank(30000)] }
    const a = stage(here)
    await a.play(SAID, { intent: [c('accept_treatment', { treatment: '調鼻子' })], commands: [c('record_treatment', { ...NOSE, status: 'accepted', said: SAID })] })
    expect(cards(a.s)).toEqual([expect.objectContaining({ status: 'accepted', effect: NOSE.effect, price: 18000 })])

    for (const status of ['accepted', 'proposed'] as const) {
      const b = stage(here)
      await b.play(SAID, { commands: [c('record_treatment', { ...NOSE, status })] })
      expect(cards(b.s), status).toEqual([expect.objectContaining({ status })])
    }

    const d = stage(here)
    const maybe = '嗯……好像可以吧'
    const r = await d.play(maybe, { intent: [c('accept_treatment', { treatment: NOSE.name }, { ask: true })], commands: [c('record_treatment', { ...NOSE, status: 'accepted', said: maybe })] })
    expect(r.pending).toHaveLength(1)
    expect(cards(d.s).map((t) => t.status)).toEqual(['proposed'])
    await d.play('我再想想', { intent: [c('decline_treatment', { treatment: NOSE.name }, { ask: true })] })
    expect(cards(d.s).map((t) => t.status)).toEqual(['proposed'])
  })

  it('3. 正文替主角做掉、玩家沒說：照記並通知，付的訂金照扣；回到這一輪之前全部復原', async () => {
    const x = stage({ patches: [startAt(HALL, DAY + at(14)), bank(30000)] })
    const money = total(x.s)
    const r = await x.play('坐在沙發上聽她說', { commands: [c('record_treatment', { ...NOSE, status: 'accepted', paid: 3000 })] })
    expect(r.changes.flatMap((l) => (l.notice ? [l.notice] : []))).toEqual(['主角決定做「鼻型微調」（¥18,000）。'])
    expect(cards(x.s)).toEqual([expect.objectContaining({ status: 'accepted' })])
    expect(total(x.s)).toBe(money - 3000)
    rewindTurn(x.s)
    expect([cards(x.s), total(x.s)]).toEqual([[], money])
  })

  describe('4. 六十天的療程', () => {
    const CHEST = { name: '豐胸調理', status: 'accepted', said: '好，就做這個', effect: '胸部豐滿，C 罩杯', parts: ['chest'], days: 60, start: 0 }
    const begin = async () => {
      const x = stage({ patches: [startAt(HALL, DAY + at(14)), bank(300000)] })
      await x.play('好，就做這個', { commands: [c('record_treatment', CHEST)] })
      return { ...x, jobs: () => x.calls('summarization').filter((t) => t.includes(CHEST.effect)) }
    }

    it('逐段走：每過一格改寫一次，拿到部位與進度；寫進提示詞；完成後從清單消失', async () => {
      const x = await begin()
      const seen: string[] = []
      for (const line of ['大約四分之一', '大約一半', '大約四分之三', '完成']) {
        const n = x.jobs().length
        await x.wait(15 * DAY)
        const jobs = x.jobs().slice(n)
        expect(jobs, line).toHaveLength(1)
        expect(jobs[0]).toContain(line)
        expect(jobs[0]).toContain('chest')
        seen.push(line)
      }
      expect(x.s.state.protagonist.parts?.chest).toBe('改寫過的chest')
      const n = x.jobs().length
      await x.play('換件衣服，低頭看看自己的胸部')
      expect(x.last('narration')).toContain('改寫過的chest')
      for (const task of ['narration', 'intent', 'extraction']) expect(x.last(task).includes(CHEST.name), task).toBe(false)
      expect(x.jobs()).toHaveLength(n)
      eachBranchReplays(x.s)
    })

    it('一次跳完：只改寫一次，直接是完成；中途停：停在那一格，之後不再改', async () => {
      const x = await begin()
      await x.wait(61 * DAY)
      expect(x.jobs()).toHaveLength(1)
      expect(x.jobs()[0]).not.toContain('大約')

      const y = await begin()
      await y.wait(20 * DAY)
      expect(y.jobs()).toHaveLength(1)
      await y.play('不想再做下去了', { commands: [c('record_treatment', { name: CHEST.name, status: 'stopped' })] })
      await y.wait(60 * DAY)
      await y.play('照照鏡子')
      expect(y.jobs()).toHaveLength(1)
    })
  })

  it('5. 回診：在行事曆；過期 14 天內正文提一句，之後沒有；錢、壓力、標籤都和沒約時一樣', async () => {
    const run = async (next?: number) => {
      const x = stage({ patches: [startAt(HALL, DAY + at(14)), bank(30000)] })
      await x.play('好，就做這個', { commands: [c('record_treatment', { ...NOSE, status: 'accepted', said: '就做這個', start: 0, ...(next ? { next } : {}) })] })
      return x
    }
    const [x, y] = [await run(7), await run()]
    expect(calendar(x.s).filter((e) => e.title === `回診：${NOSE.name}`)).toHaveLength(1)
    for (const z of [x, y]) {
      await z.wait(9 * DAY)
      await z.play('照常過日子')
    }
    expect([x.last('narration').includes('過了回診'), y.last('narration').includes('過了回診')]).toEqual([true, false])
    for (const z of [x, y]) {
      await z.wait(14 * DAY)
      await z.play('照常過日子')
    }
    expect(x.last('narration')).not.toContain('過了回診')
    expect([total(x.s), any(x.s.state.modules.body)]).toEqual([total(y.s), any(y.s.state.modules.body)])
  })

  // 例外只有一小段：瞞著主角的改變怎麼記，萃取每一輪都帶（不看正文用詞）
  it('8. 沒有療程、不在可以談的地點：提示詞和登錄之前只差那一段怎麼記', async () => {
    const run = async (o: Opts) => {
      const x = stage(o)
      await x.play('整理房間')
      await x.play('和室友說說話')
      return x.fake.calls.map((k) => [k.task, k.system, k.user.replace(/【瞞著主角的改變】\n[^\n]*\n\n/, '')])
    }
    const [a, b] = [await run({}), await run({ without: ['treatment', 'courses'] })]
    expect(a.map((k) => k[0])).toEqual(b.map((k) => k[0]))
    a.forEach((k, i) => expect(k[1] === b[i]![1] && k[2] === b[i]![2], `第 ${i + 1} 個請求（${k[0]}）`).toBe(true))
  })
})

it('6. 剪頭髮：記一筆依據，下一輪改寫；玩家改掉之後，重生成、切換版本都還是玩家寫的', async () => {
  const x = stage()
  await x.play('把長髮剪了', { commands: [c('note_body_change', { part: 'hair', text: '剪成齊耳短髮' })] })
  expect(x.calls('summarization').filter((t) => t.includes('剪成齊耳短髮'))).toHaveLength(0)
  await x.play('走出理髮店')
  expect(x.calls('summarization').filter((t) => t.includes('剪成齊耳短髮'))).toHaveLength(1)
  expect(x.s.state.protagonist.parts?.hair).toBe('改寫過的hair')
  expect(runInstant(x.s, { type: 'edit_protagonist', params: { parts: { hair: '齊肩的黑色中長髮' } } })).toEqual({ ok: true })
  await regenerateTurn(x.s)
  expect(turnVersions(x.s).length).toBeGreaterThan(1)
  for (const v of turnVersions(x.s)) {
    switchVersion(x.s, v.versionId)
    expect(x.s.state.protagonist.parts?.hair, v.versionId).toBe('齊肩的黑色中長髮')
  }
  await x.play('照照鏡子')
  expect(x.last('narration')).toContain('齊肩的黑色中長髮')
  eachBranchReplays(x.s)
})

it('7. 許曼青帶進會員區 → 要會籍合約 → 簽 → 有卡、自己進得去 → 解約 → 卡收回', async () => {
  const x = stage({ patches: [startAt(HALL, DAY + at(14)), bank(80000)] })
  const { s } = x
  const card = () => (q(s, 'access.credentials') as any[]).filter((k) => k.grants.includes('b3_member'))
  const money = total(s)
  await x.play('和許曼青打招呼', { extraction: { characters: [{ id: XU, name: '許曼青', role: 'present' }] } })
  await x.play('跟她進去', { intent: [c('move', { to: INNER, with: [XU] })] })
  expect(s.state.locationId).toBe(INNER)
  const ask = s.kernel.actions(moduleCtx(s)).find((a) => a.command.type === 'ask_contract')!
  await x.ui(any(ask.command))
  const offer = q(s, 'contract.offers')[0]
  expect(offer.template).toBe('b3_membership')
  expect((await x.ui(c('sign_contract', { offer: offer.id }))).rejected).toEqual([])
  expect(money - total(s)).toBe(50000)
  expect(card()).toHaveLength(1)
  await x.play('回前廳', { intent: [c('move', { to: HALL })] })
  await x.play('自己刷卡進去', { intent: [c('move', { to: INNER })] })
  expect(s.state.locationId).toBe(INNER)
  const contract = q(s, 'contract.contracts').find((k: any) => k.template === 'b3_membership' && k.status === 'active')
  await x.ui(c('terminate_contract', { contract: contract.id }))
  expect(card()).toEqual([])
  await x.play('回前廳', { intent: [c('move', { to: HALL })] })
  expect(q(s, 'access.can', INNER)).toContain('只接待會員')
  eachBranchReplays(s)
})

describe('課程', () => {
  /** 照開局的勾選項目開一局（M8-start 的 applyStart；挑的選修用資料的預設） */
  const enrolled = async (...ids: string[]): Promise<Patch> => {
    const { applyStart } = any(await import(/* @vite-ignore */ START))
    return (w) => void (w.start = applyStart(w, ids.map((id) => ({ id }))))
  }
  const mine = (s: Session, id: string) => calendar(s).filter((e) => String(e.ref ?? '').startsWith(`${id}@`))
  const upcoming = (s: Session) => courses(s).items.flatMap((k: any) => mine(s, k.id).map((e) => ({ ...e, course: k.id }))).filter((e: any) => e.start > s.state.time).sort((a: any, b: any) => a.start - b.start)
  // 查詢的 held 是算到現在的應到
  const of = (s: Session, id: string) => q(s, 'courses.items').find((k: any) => k.id === id)
  /** 班上工作室的助理（系統送約、介面簽下），走到工作的地方 */
  const hire = async (x: ReturnType<typeof stage>) => {
    const o = q(x.s, 'organization.get', 'org_xingqiao')
    const p = o.positions.find((y: any) => y.id === 'assistant')
    system(x.s, 'offer_contract', { template: p.contract, party: o.id, partyName: o.name, position: p.id, positionTitle: p.title, terms: q(x.s, 'organization.terms', o.id) })
    const r = await x.ui(c('sign_contract', { offer: q(x.s, 'contract.offers').find((y: any) => y.party === o.id).id }))
    expect(r.rejected).toEqual([])
    await x.play('去工作室', { intent: [c('move', { to: 'fsic_15f_studio' })] })
    expect(x.s.state.locationId).toBe('fsic_15f_studio')
  }

  it('9. 學生加宿舍：選修進行事曆 → 上一堂、缺一堂、被上班蓋過一堂 → 八週後上完 → 新的清單 → 選兩門 → 照排', async () => {
    const NEW = [
      { name: '城市散步與地方誌', time: '週二 10:00-12:00', note: '每週走一個街區' },
      { name: '品牌與敘事', time: '週四 14:00-16:00', note: '案例多，要上台' },
      { name: '羽球（初級）', time: '週五 08:00-10:00', note: '輕鬆好過' },
      { name: '聲音與錄音', time: '週三 13:00-15:00', note: '要交一段作品' },
    ]
    const x = stage({ patches: [await enrolled('student', 'dorm')], offer: NEW })
    const { s } = x
    expect(s.state.locationId).toBe('university_dorm')
    expect(courses(s).school.note).toContain('廣告系')
    expect(courses(s).items.map((k: any) => k.status)).toEqual(['taking', 'taking'])
    await hire(x)
    const near = upcoming(s)
    expect(near.length).toBeGreaterThan(1)
    expect(Math.max(...near.map((e: any) => e.start))).toBeLessThanOrEqual(s.state.time + WEEK)

    // 上一堂
    await x.play('回學校', { intent: [c('move', { to: 'university' })] })
    const first = upcoming(s)[0]!
    const missed = of(s, first.course).held
    await x.until(first.start - 30)
    const narrated = x.calls('narration').length
    const r = await runAction(s, 'courses.attend')
    expect([r.quiet, x.calls('narration').length]).toEqual([true, narrated])
    expect(s.state.time).toBe(first.end)
    expect(of(s, first.course)).toMatchObject({ attended: 1, held: missed + 1 })
    const attended = () => courses(s).items.reduce((a: number, k: any) => a + k.attended, 0) as number

    // 缺一堂：時間過去，應到多一次
    const second = upcoming(s)[0]!
    const held = of(s, second.course).held
    await x.until(second.end + 10)
    expect([of(s, second.course).held, attended()]).toEqual([held + 1, 1])

    // 上班蓋過一堂：班照上，應到加一，到課不變
    await x.play('去工作室', { intent: [c('move', { to: 'fsic_15f_studio' })] })
    const third = upcoming(s)[0]!
    const before = of(s, third.course).held
    await x.until(third.start - 10)
    const w = await x.ui(c('work_shift', { hours: 4 }))
    expect(w.rejected).toEqual([])
    await x.until(third.end)
    expect(evs(s, 'shift_worked')).toHaveLength(1)
    expect([of(s, third.course).held, attended()]).toEqual([before + 1, 1])

    // 學期上完：只有事實與一個鉤子；到課對得上
    const old = courses(s).items.map((k: any) => k.id)
    await x.until(8 * WEEK + at(12))
    expect(old.map((id: string) => of(s, id).status)).toEqual(['ended', 'ended'])
    expect(attended()).toBe(1)
    for (const id of old) expect(of(s, id).held).toBeGreaterThanOrEqual(7)
    expect(evs(s, 'course_ended')).toHaveLength(2)

    // 休息的那一週：AI 開的清單換上去，只請一次
    await x.wait(60)
    expect(courses(s).offer.courses.map((k: any) => k.name).sort()).toEqual(NEW.map((k) => k.name).sort())
    expect(x.calls('summarization').filter((t) => t.includes('"courses"'))).toHaveLength(1)
    expect((await x.ui(c('enroll_course', { course: NEW[0]!.name }), c('enroll_course', { course: NEW[1]!.name }))).rejected).toEqual([])
    const fresh = courses(s).items.filter((k: any) => k.status === 'taking')
    expect(fresh.map((k: any) => k.name).sort()).toEqual([NEW[0]!.name, NEW[1]!.name].sort())
    // 開學（第 10 週的第一天）之後照排
    await x.until(9 * WEEK + at(9))
    const starts = fresh.flatMap((k: any) => mine(s, k.id).map((e) => e.start)).sort((a: number, b: number) => a - b)
    expect(starts).toEqual([9 * WEEK + DAY + at(10), 9 * WEEK + 3 * DAY + at(14)])
    eachBranchReplays(s)
    const n = x.fake.calls.length
    expect(courses(saveAndLoad(s))).toEqual(courses(s))
    expect(x.fake.calls).toHaveLength(n)
  })

  it('10. 不是學生：當場報名夜間進修班，下週開課、六週後自己上完；B3 的培訓是沒有固定時段的卡', async () => {
    const x = stage({ patches: [startAt('university', at(14)), bank(30000)] })
    const { s } = x
    const money = total(s)
    const said = '我要報夜間進修班，現在就繳'
    const r = await x.play(said, {
      intent: [c('enroll_course', { course: '夜間進修班' })],
      commands: [c('record_course', { name: '夜間進修班', status: 'taking', said, place: 'university', time: '週二、週四 19:00-21:00', weeks: 6, starts: 7, paid: 3600 })],
    })
    expect([r.rejected, r.pending]).toEqual([[], []])
    expect(courses(s).school).toBeUndefined()
    expect(courses(s).items).toEqual([expect.objectContaining({ name: '夜間進修班', status: 'taking', held: 0, attended: 0, from: WEEK })])
    expect(money - total(s)).toBe(3600)
    const id = courses(s).items[0].id
    await x.wait(2 * DAY)
    expect(mine(s, id).filter((e) => e.start < WEEK)).toEqual([])
    expect(of(s, id).held).toBe(0)
    await x.until(8 * WEEK)
    expect(of(s, id)).toMatchObject({ status: 'ended', held: 12, attended: 0 })
    expect(evs(s, 'course_ended')).toHaveLength(1)

    const b = stage({ patches: [startAt(INNER, DAY + at(14))] })
    const yes = '好，我參加'
    await b.play(yes, { commands: [c('record_course', { name: '形象與職能培訓', status: 'taking', said: yes, place: INNER, note: '五六個學員，下午集合' })] })
    expect(courses(b.s).items).toEqual([expect.objectContaining({ name: '形象與職能培訓', status: 'taking' })])
    await b.wait(8 * DAY)
    expect(calendar(b.s).filter((e) => String(e.ref ?? '').includes('@'))).toEqual([])
    expect(courses(b.s).items[0]).toMatchObject({ status: 'taking', held: 0 })
  })

  it('11. 不勾任何項目，十輪普通的事：課程沒有任何事件、提示詞、面板', async () => {
    const x = stage()
    const empty = structuredClone(courses(x.s))
    expect(empty.items).toEqual([])
    for (const [i, input] of ['整理行李', '煮泡麵', '和室友說話', '看手機', '出門走走', '買早餐', '找工作', '回家', '洗澡', '睡前發呆'].entries()) {
      if (i % 3 === 2) await x.wait(8 * 60)
      await x.play(input)
    }
    expect(courses(x.s)).toEqual(empty)
    const types = new Set(Object.keys(x.s.kernel.modules.find((m) => m.id === 'courses')!.events ?? {}))
    expect(x.s.state.events.filter((e) => types.has(e.type))).toEqual([])
    expect(availablePanels(x.s).filter((p) => p.id.startsWith('courses.'))).toEqual([])
    for (const k of x.fake.calls) for (const t of ['學籍', '在修的課', 'attend_class', 'enroll_course', 'record_course', 'note_school']) expect(`${k.system}\n${k.user}`.includes(t), `${k.task}：${t}`).toBe(false)
  })
})

it('12. 舊存檔（沒有療程、課程與部位）讀得進來、照樣玩；存讀檔後重播一致，不呼叫 AI', async () => {
  const x = stage()
  await x.play('整理房間')
  const data = JSON.parse(JSON.stringify(saveGame(x.s))) as ReturnType<typeof saveGame>
  for (const st of [data.state, data.timeline.root.state]) {
    delete st.modules.treatment
    delete st.modules.courses
    delete st.protagonist.parts
    delete st.protagonist.partWork
    st.protagonist.description = '剛從外地來的年輕女性。\n頭髮：黑色長直髮'
  }
  const n = x.fake.calls.length
  const s = createSession({ world: x.s.world, prompts: x.s.prompts, ai: x.s.ai, modules: x.s.kernel.modules.filter((m) => m.tier !== 'core'), state: data.state, timeline: data.timeline })
  expect(x.fake.calls).toHaveLength(n)
  expect([cards(s), courses(s).items, courses(s).school]).toEqual([[], [], undefined])
  const r = await runTurn(s, '出門走走')
  expect(r.warnings).toEqual([])
  expect(x.last('narration')).toContain('黑色長直髮')
  const m = x.fake.calls.length
  const t = saveAndLoad(s)
  eachBranchReplays(t)
  expect(x.fake.calls).toHaveLength(m)
  expect(t.state.protagonist).toEqual(s.state.protagonist)
})
