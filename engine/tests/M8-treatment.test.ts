// M8-treatment 的驗收測試（dev/work/M8-treatment.md；ADR 0048 §3–§5；總覽 §4）：一個療程一張卡。
// 前面 13 個 describe 的編號對著工單的「驗收條件」表；後面是指令、進度、畫面其他寫明的規則。
// 測試自己帶經濟資料與可以談的地點，不依賴魔都迷途世界包的數字。模組還不存在，所以用路徑動態載入
// （做好、移到 engine/tests/ 時，把 PATH 改成 '../src/modules/common/treatment'，或直接改成一般的 import）。型別上用 any 存取。

import { beforeAll, describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { economyModule } from '../src/modules/common/economy'
import { bodyChanges } from '../src/modules/core'
import { answerCommand, recordAgain, runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { regenerateTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const PATH = '../src/modules/common/treatment'
let treatment: GameModule[] = []
beforeAll(async () => {
  try {
    const m = (await import(/* @vite-ignore */ PATH)) as { treatmentModule?: GameModule }
    treatment = m.treatmentModule ? [m.treatmentModule] : []
  } catch {
    treatment = [] // 還沒做：每個測試在 stage() 失敗
  }
})

const any = (x: unknown) => x as any
const DAY = 24 * 60
const CLINIC = '測試診所'
const NOSE = '鼻型微調'
const PRICES: [number, number] = [3000, 30000]
const ECONOMY = {
  currency: { prefix: '¥', suffix: '' },
  payOrder: ['cash', 'wallet', 'bank'],
  lifestyle: { food: [{ id: 'free', name: '不花錢', monthly: 0 }] },
  lifestyleNames: { food: '飲食' },
  majorAmount: 3000,
  overdueStress: 10,
  wealthBands: [{ min: 0, label: '身無分文' }],
  personalLoan: { minScore: -20, yuanPerPoint: 100 },
  billLookaheadDays: 7,
}
const c = (type: string, params: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ type, params, ...extra })
const rec = (params: Record<string, unknown>) => c('record_treatment', params)
const accept = (what: string, ask = false) => c('accept_treatment', { treatment: what }, ask ? { ask: true } : {})
const decline = (what: string, ask = false) => c('decline_treatment', { treatment: what }, ask ? { ask: true } : {})

/** clinic：主角一開始就在可以談的地點（預設否）；without：不載入 treatment（和沒載入時比提示詞） */
const CLINIC_ROOM = 'clinic_room'
function stage(o: { away?: boolean; money?: number; clinic?: boolean; without?: boolean; noEconomy?: boolean } = {}) {
  if (!o.without) expect(treatment, 'engine/src/modules/common/treatment 還沒有匯出 treatmentModule').toHaveLength(1)
  const next: { intent: unknown[]; extraction: unknown[]; minutes: number } = { intent: [], extraction: [], minutes: 0 }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.modules = { ...x.modules, economy: ECONOMY, treatment: { clinics: o.clinic ? { [x.start.locationId]: { prices: PRICES } } : o.away ? { [CLINIC_ROOM]: { prices: PRICES } } : {} } }
    if (o.away) {
      const home = any(x.locations)[x.start.locationId]
      any(x.locations)[CLINIC_ROOM] = { id: CLINIC_ROOM, name: '診間', description: '一間診間', links: [{ to: home.id, minutes: 30 }] }
    }
    x.start.modules = { ...x.start.modules, economy: { accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: o.money ?? 100000 }], expenses: [], lifestyle: { food: 'free' } } }
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她在診間裡坐著，把話聽完。',
      extraction: () => JSON.stringify({ narrativeLine: '聽完說明', facts: [], ...(next.minutes ? { scene: { minutes: next.minutes } } : {}), commands: next.extraction.splice(0) }),
      summarization: '{"parts":[]}',
    },
    [...(o.noEconomy ? [] : [economyModule as GameModule]), ...(o.without ? [] : treatment)],
    { world },
  )
  const play = async (input: string, p: { intent?: unknown[]; extraction?: unknown[]; days?: number } = {}) => {
    next.intent = [...(p.intent ?? [])]
    next.extraction = [...(p.extraction ?? [])]
    next.minutes = (p.days ?? 0) * DAY
    const r = await runTurn(s, input)
    next.minutes = 0
    return r
  }
  const ui = (...commands: { type: string; params?: Record<string, unknown> }[]) => runTurn(s, '', { commands })
  const last = (task: string) => {
    const x = fake.calls.filter((y) => y.task === task).at(-1)!
    return `${x.system}\n${x.user}`
  }
  return { s, fake, play, ui, last, next }
}
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const items = (s: Session) => q(s, 'treatment.items') as any[]
const total = (s: Session) => q(s, 'economy.accounts').reduce((a: number, x: any) => a + x.balance, 0) as number
const debts = (s: Session) => q(s, 'economy.debts') as any[]
const visits = (s: Session) => (q(s, 'core.calendar.entries') as any[]).filter((e) => e.title.includes('回診'))
const changes = (s: Session) => bodyChanges(moduleCtx(s))
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
/** 一張等決定的卡 */
const PROPOSED = { name: NOSE, status: 'proposed', effect: '山根高一點，側面線條順', parts: ['expression'], price: 18000 }
const SAID = '就做這個，今天就做'
/** 直接判定一批萃取的指令（不換輪） */
let n = 0
const direct = (s: Session, source: string, x: { type: string; params: Record<string, unknown> }) => resolveCommands(s, [any({ id: `x${++n}`, source, tier: 2, ...x })], { ambient: false })

describe('1. 猶豫的話先出確認卡', () => {
  it('有卡：確認卡一張，卡還是等決定、錢沒少；按確認後才成立', async () => {
    const { s, play, ui } = stage()
    await play('問問看', { extraction: [rec(PROPOSED)] })
    const money = total(s)
    const r = await play('嗯……好像可以', { intent: [accept(items(s)[0].id, true)] })
    expect(r.pending).toHaveLength(1)
    expect(items(s).map((x) => x.status)).toEqual(['proposed'])
    expect(total(s)).toBe(money)
    await ui(answerCommand(r.pending[0]!.id, 'confirm'))
    expect(items(s)).toEqual([expect.objectContaining({ name: NOSE, status: 'accepted', price: 18000 })])
  })

  it('沒有卡：同樣只有確認卡；確認後建一張只有名稱的', async () => {
    const { s, play, ui } = stage()
    const r = await play('嗯……好像可以', { intent: [accept(NOSE, true)] })
    expect(r.pending).toHaveLength(1)
    expect(items(s).filter((x) => x.status === 'accepted')).toEqual([])
    await ui(answerCommand(r.pending[0]!.id, 'confirm'))
    expect(items(s)).toEqual([expect.objectContaining({ name: NOSE, status: 'accepted' })])
    // 拒絕就沒有
    const b = stage()
    const r2 = await b.play('嗯……好像可以', { intent: [accept(NOSE, true)] })
    await b.ui(answerCommand(r2.pending[0]!.id, 'decline'))
    expect(items(b.s).filter((x) => x.status === 'accepted')).toEqual([])
  })
})

describe('2. 確認卡還沒回答的那一輪，萃取寫接受也不算', () => {
  it('said 一字不差仍然是等決定；之後確認只有一張', async () => {
    const { s, play, ui } = stage()
    const said = '嗯……好像可以'
    const money = total(s)
    const r = await play(said, { intent: [accept(NOSE, true)], extraction: [rec({ ...PROPOSED, status: 'accepted', said })] })
    expect(r.pending).toHaveLength(1)
    expect(items(s).map((x) => x.status)).toEqual(['proposed'])
    expect(total(s)).toBe(money)
    await ui(answerCommand(r.pending[0]!.id, 'confirm'))
    expect(items(s)).toEqual([expect.objectContaining({ name: NOSE, status: 'accepted', effect: PROPOSED.effect })])
  })
})

describe('3. 不做', () => {
  it('帶 ask：什麼都不做（卡還在、判定摘要沒有任何一句）；不帶 ask 才拿掉', async () => {
    const { s, play } = stage()
    await play('問問看', { extraction: [rec(PROPOSED)] })
    const id = items(s)[0].id
    const r = await play('再想想好了', { intent: [decline(id, true)] })
    expect(items(s)).toHaveLength(1)
    expect([r.brief.facts, r.brief.rejected ?? [], r.brief.pending ?? [], r.rejected, r.pending]).toEqual([[], [], [], [], []])
    const r2 = await play('不做了', { intent: [decline(id)] })
    expect(items(s)).toEqual([])
    expect(r2.brief.facts.join('\n')).toContain(`不做「${NOSE}」`)
    // 沒有這張等決定的卡
    expect(direct(s, 'intent', decline(NOSE)).rejected).toHaveLength(1)
  })
})

describe('4. 正文寫主角做了就照記（ADR 0068）', () => {
  it('沒有意圖解析、玩家沒說、這一輪沒有輸入都一樣：已接受、一則通知；沒寫付錢就不扣', async () => {
    const x = stage()
    const money = total(x.s)
    await x.play('她說聽起來不錯', { extraction: [rec({ ...PROPOSED, status: 'accepted' })] })
    expect(items(x.s)).toEqual([expect.objectContaining({ name: NOSE, status: 'accepted', price: 18000 })])
    expect(total(x.s)).toBe(money)
    expect(turnChanges(x.s).flatMap((l) => (l.notice ? [l.notice] : []))).toEqual([`主角決定做「${NOSE}」（¥18,000）。`])
    const y = stage()
    y.next.extraction = [rec({ ...PROPOSED, status: 'accepted' })]
    await y.ui({ type: 'wait', params: { minutes: 30 } })
    expect(items(y.s).map((t) => t.status)).toEqual(['accepted'])
  })

  it('這一輪按了或說了不做：正文寫成做了也不記（寫名稱、寫卡的 id 都一樣）', async () => {
    for (const by of ['name', 'id'] as const) {
      const { s, play } = stage()
      await play('問問看', { extraction: [rec(PROPOSED)] })
      const id = items(s)[0].id as string
      const money = total(s)
      const r = await play('不做了', { intent: [decline(id)], extraction: [rec({ ...(by === 'id' ? { id, name: NOSE } : { name: NOSE }), status: 'accepted', paid: 2000 })] })
      expect(r.rejected.join(), by).toContain('主角這一輪決定不做')
      expect([items(s), total(s)], by).toEqual([[], money])
    }
  })
})

describe('5. 萃取寫接受，附的話對得上', () => {
  it('已接受（標點與空白不同也算）；同一輪、之後再寫 proposed 都不會改回去', async () => {
    const { s, play } = stage()
    await play(`「${SAID}！」我說`, { extraction: [rec({ ...PROPOSED, status: 'accepted', said: '就做這個 今天就做' })] })
    expect(items(s)).toEqual([expect.objectContaining({ status: 'accepted', acceptedTurn: 1 })])
    await play('等著', { extraction: [rec({ id: items(s)[0].id, name: NOSE, status: 'proposed', upkeep: '不用補' })] })
    expect(items(s)).toEqual([expect.objectContaining({ status: 'accepted', upkeep: '不用補', effect: PROPOSED.effect })])
  })
})

describe('6. 同一個療程只有一張卡', () => {
  it('不寫 id、名稱多了括號：併到同一張；這一輪剛接受、還沒有內容的那一張也認得', async () => {
    const { s, play } = stage()
    await play('問問看', { extraction: [rec(PROPOSED)] })
    await play('再問清楚', { extraction: [rec({ name: `${NOSE}（山根）`, status: 'proposed', price: 16800 })] })
    expect(items(s)).toEqual([expect.objectContaining({ name: NOSE, price: 16800, effect: PROPOSED.effect })])

    const b = stage()
    await b.play(SAID, { intent: [accept('鼻子')], extraction: [rec({ ...PROPOSED, name: '山根精雕', status: 'accepted', said: SAID })] })
    expect(items(b.s)).toEqual([expect.objectContaining({ status: 'accepted', effect: PROPOSED.effect, price: 18000 })])
  })
})

describe('7. 寫壞的欄位只略過那一欄', () => {
  it('不認得的部位、不是數字的回診略過；「30 天」收成 30；整筆照記', async () => {
    const { s, play } = stage()
    const r = await play('問問看', { extraction: [rec({ ...PROPOSED, parts: ['nose', 'expression'], next: '一個月後回診', days: '30 天', price: '很貴', paid: -5 })] })
    expect(r.rejected).toEqual([])
    expect(items(s)).toEqual([expect.objectContaining({ name: NOSE, parts: ['expression'], days: 30 })])
    expect(items(s)[0].price).toBeUndefined()
    expect(visits(s)).toEqual([])
    // 沒有名稱也沒有對得上的 id 才拒絕
    expect(direct(s, 'extraction', rec({ id: 'nope', status: 'proposed' })).rejected).toHaveLength(1)
  })
})

describe('8. 付掉的錢只扣一次', () => {
  it('paid 18000 又送 spend 18000，兩種順序：都只少 18,000', async () => {
    const a = rec({ ...PROPOSED, status: 'accepted', said: SAID, paid: 18000 })
    const b = c('spend', { amount: 18000, what: '付鼻子手術費' })
    for (const extraction of [[a, b], [b, a]]) {
      const { s, play } = stage()
      const money = total(s)
      await play(SAID, { extraction })
      expect(total(s)).toBe(money - 18000)
      expect(items(s)).toEqual([expect.objectContaining({ status: 'accepted', paid: 18000 })])
    }
  })
  // 同一輪、同一次萃取寫了兩邊：名目只寫「付給診所」也是同一筆（隔輪的才照扣、留記號）
  it('同一輪又寫「付給診所」：還是同一筆', async () => {
    const a = rec({ ...PROPOSED, status: 'accepted', said: SAID, paid: 18000 })
    const b = c('spend', { amount: 18000, what: '付給診所' })
    for (const extraction of [[a, b], [b, a]]) {
      const { s, play } = stage()
      const money = total(s)
      await play(SAID, { extraction })
      expect(total(s)).toBe(money - 18000)
      expect(s.state.events.filter((e) => e.payload.maybeSame)).toHaveLength(0)
    }
  })
})

describe('9. 欠款由引擎核一次', () => {
  it('總價 18,000、paid 2,000、owe 17,776，兩種順序：欠款 16,000', async () => {
    const a = rec({ ...PROPOSED, status: 'accepted', said: SAID, paid: 2000 })
    const b = c('owe', { to: CLINIC, amount: 17776, what: `${NOSE}尾款，分十二期` })
    for (const extraction of [[a, b], [b, a]]) {
      const { s, play } = stage()
      const money = total(s)
      await play(SAID, { extraction })
      expect(debts(s).map((d) => d.amount)).toEqual([16000])
      expect(total(s)).toBe(money - 2000)
    }
  })

  it('沒有寫 paid、不是這個療程的欠款、金額已經對的：都不動', async () => {
    const { s, play } = stage()
    await play(SAID, { extraction: [rec({ ...PROPOSED, status: 'accepted', said: SAID }), c('owe', { to: CLINIC, amount: 12345, what: NOSE })] })
    expect(debts(s).map((d) => d.amount)).toEqual([12345])
    const b = stage()
    await b.play(SAID, { extraction: [rec({ ...PROPOSED, status: 'accepted', said: SAID, paid: 2000 }), c('owe', { to: CLINIC, amount: 16000, what: NOSE }), c('owe', { to: '周以寧', amount: 880, what: '晚餐' })] })
    expect(debts(b.s).map((d) => d.amount)).toEqual([16000, 880])
    expect(b.s.state.events.filter((e) => e.type === 'debt_noted')).toHaveLength(2)
  })
})

describe('10. 之後付尾款', () => {
  const owing = async () => {
    const x = stage()
    await x.play(SAID, { extraction: [rec({ ...PROPOSED, status: 'accepted', said: SAID, paid: 2000 }), c('owe', { to: CLINIC, amount: 16000, what: `${NOSE}尾款` })] })
    return { ...x, id: items(x.s)[0].id as string, money: total(x.s) }
  }
  const tail = (id: string) => rec({ id, name: NOSE, status: 'accepted', paid: 16000 })

  it('萃取寫 paid 16000：少 16,000，欠款清掉', async () => {
    const { s, play, id, money } = await owing()
    await play('把尾款付了', { extraction: [tail(id)] })
    expect([total(s), debts(s)]).toEqual([money - 16000, []])
  })

  it('玩家自己還錢（repay）已經執行，萃取又寫 paid 16000：還是只少 16,000', async () => {
    const { s, play, id, money } = await owing()
    await play('把尾款付了', { intent: [c('repay', { debt: debts(s)[0].id })], extraction: [tail(id)] })
    expect([total(s), debts(s)]).toEqual([money - 16000, []])
  })
})

describe('11. 不用系統擋', () => {
  it('錢不夠、不在可以談的地點、沒有卡：接受照樣成立', async () => {
    const { s, play } = stage({ money: 100 })
    const r = await play(SAID, { intent: [accept(NOSE)] })
    expect(r.rejected).toEqual([])
    expect(r.pending).toEqual([])
    expect(r.brief.facts.join('\n')).toContain(`決定做「${NOSE}」`)
    expect(items(s)).toEqual([expect.objectContaining({ name: NOSE, status: 'accepted' })])
    expect(total(s)).toBe(100)
    // 沒寫名稱、已經接受了才拒絕
    expect(direct(s, 'intent', accept('  ')).rejected).toHaveLength(1)
    expect(direct(s, 'intent', accept(NOSE)).rejected).toHaveLength(1)
  })

  it('沒有載入 economy：照跑，只是不扣錢', async () => {
    const { s, play } = stage({ noEconomy: true })
    const r = await play(SAID, { extraction: [rec({ ...PROPOSED, status: 'accepted', said: SAID, paid: 2000 })] })
    expect(r.rejected).toEqual([])
    expect(items(s)).toEqual([expect.objectContaining({ status: 'accepted', paid: 2000 })])
  })
})

describe('12. 沒有內容的卡之後補上', () => {
  it('補上之前一直在清單上；補上後照常算進度、貢獻 bodyChanges，仍然是已接受', async () => {
    const { s, play, last } = stage()
    await play(SAID, { intent: [accept(NOSE)] })
    expect(changes(s)).toEqual([])
    const id = items(s)[0].id
    for (let i = 0; i < 2; i++) {
      await play('繼續聊')
      for (const task of ['narration', 'intent', 'extraction']) expect(last(task).includes(`[${id}] ${NOSE}`), task).toBe(true)
    }
    await play('繼續聊', { extraction: [rec({ id, name: NOSE, status: 'accepted', effect: PROPOSED.effect, parts: ['expression'], days: 60, start: 0 })] })
    expect(items(s)).toEqual([expect.objectContaining({ status: 'accepted', effect: PROPOSED.effect, parts: ['expression'], days: 60 })])
    expect(changes(s)).toEqual([expect.objectContaining({ key: id, parts: ['expression'], text: PROPOSED.effect, step: 0 })])
  })
})

describe('13. 平常不多送一個字', () => {
  // 例外只有一小段：瞞著主角的改變怎麼記，萃取每一輪都帶（不看正文用詞）
  it('沒有療程、不在可以談的地點：提示詞和沒載入時只差那一段怎麼記', async () => {
    const run = async (o: { without?: boolean }) => {
      const x = stage(o)
      await x.play('出門走走')
      await x.play('買杯咖啡')
      return x.fake.calls.map((k) => [k.task, k.system, k.user.replace(/【瞞著主角的改變】\n[^\n]*\n\n/, '')])
    }
    const [a, b] = [await run({}), await run({ without: true })]
    expect(a.map((x) => x[0])).toEqual(b.map((x) => x[0]))
    a.forEach((x, i) => expect(x[1] === b[i]![1] && x[2] === b[i]![2], `第 ${i + 1} 個請求（${x[0]}）`).toBe(true))
  })

  it('人在可以談的地點：正文有怎麼寫（帶這裡的價錢）、意圖解析與萃取有指令的用法；清單是空的不寫', async () => {
    const { play, last } = stage({ clinic: true })
    await play('看看價目表')
    expect(last('narration')).toContain('這裡可以談療程，價錢多半在 ¥3,000–30,000。')
    expect(last('intent')).toContain('accept_treatment（療程）：玩家這一輪說主角要做某個療程時用，treatment 寫清單上的 id；清單上沒有時寫療程的短名稱')
    expect(last('intent')).toContain('decline_treatment：玩家明確說不做清單上的某一項')
    expect(last('extraction')).toContain('療程（醫美、整形、調理身體這類會改變身體的服務）用 record_treatment 記')
    expect(last('extraction')).toContain('用 owe 記成欠款')
    expect(last('extraction')).toContain('清潔、小氣泡、補水、敷臉這類護理不算療程')
    expect(last('extraction')).toContain('expression 五官（眉眼、鼻子、臉型）')
  })
})

describe('進度', () => {
  const start = async (extra: Record<string, unknown> = {}) => {
    const x = stage()
    await x.play(SAID, { extraction: [rec({ name: '豐胸調理', status: 'accepted', said: SAID, effect: '胸部豐滿，C 罩杯', parts: ['chest'], days: 60, start: 0, ...extra })] })
    return { ...x, id: items(x.s)[0].id as string }
  }
  const step = (s: Session) => changes(s).map((x) => x.step)

  it('分四格：0、15、30、45、60 天；給 AI 的進度寫第幾天；超過也是完成', async () => {
    const { s, play, last } = await start()
    expect(step(s)).toEqual([0])
    const seen = [15, 15, 15, 14, 1, 30]
    const steps: number[][] = []
    for (const days of seen) {
      await play('過日子', { days })
      steps.push(step(s))
      if (sum(seen.slice(0, steps.length)) === 15) {
        expect(changes(s)[0]!.line).toContain('第 15 天／約 60 天')
        await play('照鏡子')
        expect(last('narration')).toContain('第 15 天／約 60 天')
      }
    }
    expect(steps).toEqual([[1], [2], [3], [3], [4], [4]])
    expect(changes(s)[0]!.line).toContain('完成')
  })

  it('沒有 days：做完當天就是完成', async () => {
    const { s } = await start({ days: undefined })
    expect(step(s)).toEqual([4])
  })

  it('中途停了：停在當時那一格，之後不再往前', async () => {
    const { s, play, id } = await start()
    await play('過日子', { days: 32 })
    await play('不想再去了', { extraction: [rec({ id, name: '豐胸調理', status: 'stopped' })] })
    await play('過日子', { days: 40 })
    expect(items(s)).toEqual([expect.objectContaining({ status: 'stopped' })])
    expect(changes(s).filter((x) => x.step > 2)).toEqual([])
  })
})

describe('回診', () => {
  it('next 是幾天後：行事曆一筆，那天 14:00；改約換成新的；過期 14 天內提醒一句，之後沒有；不動錢', async () => {
    const { s, play, last } = stage()
    await play(SAID, { extraction: [rec({ ...PROPOSED, status: 'accepted', said: SAID, next: 30, start: 0, paid: 18000 })] })
    const id = items(s)[0].id
    const day = (d: number) => Math.floor(s.state.time / DAY) * DAY + d * DAY + 14 * 60
    expect(visits(s)).toEqual([expect.objectContaining({ title: `回診：${NOSE}`, start: day(30), ref: id })])
    await play('改約', { extraction: [rec({ id, name: NOSE, status: 'accepted', next: 10 })] })
    expect(visits(s).map((e) => e.start)).toEqual([day(10)])
    const money = total(s)
    await play('過日子', { days: 13 })
    await play('照常過')
    expect(last('narration')).toContain('過了回診')
    await play('過日子', { days: 14 })
    await play('照常過')
    expect(last('narration')).not.toContain('過了回診')
    expect(total(s)).toBe(money)
    expect(debts(s)).toEqual([])
  })
})

describe('AI-82：手術還沒做，部位不變', () => {
  // 使用者決定 2026-12-24：做完由正文決定（start 0）；沒寫的是還沒動手
  const nose = { ...PROPOSED, status: 'accepted', said: SAID, start: 0 }
  const panelText = (s: Session) => JSON.stringify(s.kernel.panels(moduleCtx(s)).find((p) => p.title === '療程'))
  const stepsOf = (s: Session) => changes(s).map((x) => x.step)

  it('日期還沒定：過多久都不動；正文做完（start: 0）才開始', async () => {
    const { s, play, last } = stage()
    await play(SAID, { extraction: [rec({ ...nose, start: '未定', paid: 2000 })] })
    expect(stepsOf(s)).toEqual([])
    expect(items(s)[0]).toMatchObject({ status: 'accepted', paid: 2000, pending: true })
    await play('過日子', { days: 25 })
    await play('照鏡子')
    expect(stepsOf(s)).toEqual([])
    expect(last('narration')).toContain('還沒動手，日期未定')
    expect(last('extraction')).toContain('還沒動手')
    expect(last('extraction')).toContain('- start：正文寫到主角這一輪把療程做完了')
    expect(panelText(s)).toContain('還沒做（日期未定）')
    await play('做完了', { extraction: [rec({ id: items(s)[0].id, name: NOSE, start: 0 })] })
    expect(stepsOf(s)).toEqual([4])
    expect(items(s)[0].pending).toBeUndefined()
    eachBranchReplays(s)
    expect(items(saveAndLoad(s))).toEqual(items(s))
  })

  it('約好幾天後做：那天之前不動，寫做完那天起算天數', async () => {
    const { s, play, last } = stage({ clinic: true })
    await play(SAID, { extraction: [rec({ ...nose, days: 60, start: 14 })] })
    await play('過日子', { days: 10 })
    await play('照常過')
    expect(stepsOf(s)).toEqual([])
    expect(last('narration')).toContain('預定 4 天後')
    expect(panelText(s)).toContain('還沒做（預定')
    await play('過日子', { days: 4 })
    expect(stepsOf(s)).toEqual([])
    await play('做了', { extraction: [rec({ id: items(s)[0].id, name: NOSE, start: 0 })] })
    expect(stepsOf(s)).toEqual([0])
    await play('過日子', { days: 15 })
    expect(stepsOf(s)).toEqual([1])
    await play('照常過')
    expect(last('narration')).toContain('天／約 60 天')
    eachBranchReplays(s)
  })

  it('約好的那天人沒去：日子過了還是沒做，改成日期未定', async () => {
    // 沒有去診所；或人平常在診所、但一口氣跳過了那一天
    for (const clinic of [false, true]) {
      const { s, play, last } = stage({ clinic })
      await play(SAID, { extraction: [rec({ ...nose, start: 7 })] })
      await play('過日子', { days: clinic ? 20 : 8 })
      await play('照常過')
      expect(stepsOf(s), String(clinic)).toEqual([])
      expect(items(s)[0]).toMatchObject({ pending: true })
      expect(items(s)[0].opAt).toBeUndefined()
      expect(last('narration')).toContain('還沒動手，日期未定')
      await play('去做了', { extraction: [rec({ id: items(s)[0].id, name: NOSE, start: 0 })] })
      expect(stepsOf(s)).toEqual([4])
      eachBranchReplays(s)
    }
  })

  it('已經在做的不會因為後來寫了 start 又變回還沒做；還在等決定的不記 start', async () => {
    const { s, play } = stage()
    await play(SAID, { extraction: [rec(nose)] })
    await play('約拆線', { extraction: [rec({ id: items(s)[0].id, name: NOSE, start: 7 })] })
    expect(stepsOf(s)).toEqual([4])
    expect(items(s)[0].opAt).toBeUndefined()
    const b = stage()
    await b.play('問問看', { extraction: [rec({ ...PROPOSED, start: 7 })] })
    await b.play(SAID, { intent: [accept(NOSE)] })
    expect(items(b.s)[0]).toMatchObject({ pending: true })
    expect(items(b.s)[0].opAt).toBeUndefined()
    expect(stepsOf(b.s)).toEqual([])
  })

  it('玩家自己改：改成幾天後做、或已經做了（0）', async () => {
    const { s, play } = stage()
    await play(SAID, { extraction: [rec({ ...nose, start: '未定' })] })
    const id = items(s)[0].id
    expect(runInstant(s, { type: 'edit_treatment', params: { id, start: 10 } })).toEqual({ ok: true })
    expect([items(s)[0].pending, typeof items(s)[0].opAt, stepsOf(s)]).toEqual([undefined, 'number', []])
    expect(runInstant(s, { type: 'edit_treatment', params: { id, start: 0 } })).toEqual({ ok: true })
    expect(stepsOf(s)).toEqual([4])
    eachBranchReplays(s)
  })
})

describe('AI-83：回診去過了就清掉', () => {
  const taken = { ...PROPOSED, status: 'accepted', said: SAID, start: 0 }
  const panelText = (s: Session) => JSON.stringify(s.kernel.panels(moduleCtx(s)).find((p) => p.title === '療程'))

  it('回診那天人在那間診所：清掉，不寫過了幾天；那天還在清單上，記得到下一次', async () => {
    const { s, play, last } = stage({ clinic: true })
    await play(SAID, { extraction: [rec({ ...taken, next: 3 })] })
    await play('過日子', { days: 1 })
    expect(items(s)[0].next).toBeDefined()
    await play('過日子', { days: 2 })
    expect(items(s)[0].next).toBeUndefined()
    await play('聽醫師說', { extraction: [] })
    expect(last('extraction')).toContain(`[${items(s)[0].id}]`)
    expect(last('extraction')).toContain('正文寫主角做完回診、對方說了下一次什麼時候來（「三個月後」「下個月」）：用 record_treatment 寫清單上的 id 與 next（換成天數，三個月寫 90），一定要送。')
    await play('約下次', { extraction: [rec({ id: items(s)[0].id, name: NOSE, next: 90 })] })
    expect(items(s)[0].next).toBeGreaterThan(s.state.time + 89 * DAY)
    expect(visits(s).map((v) => v.start)).toEqual([items(s)[0].next])
    await play('過日子', { days: 5 })
    await play('照常過')
    expect(last('narration')).not.toContain('過了回診')
    expect(panelText(s)).not.toContain('過了')
    eachBranchReplays(s)
  })

  it('記了下一次、又同時取消舊的那一筆（寫了名稱）：取消不掉剛排好的下一次', async () => {
    // 去過了（next 已清掉）與還沒清掉兩種
    for (const clinic of [true, false]) {
      const { s, play } = stage({ clinic })
      await play(SAID, { extraction: [rec({ ...taken, next: 3 })] })
      await play('過日子', { days: 3 })
      const old = visits(s)[0]
      await play('約下次', { extraction: [rec({ id: items(s)[0].id, next: 30 }), c('cancel_calendar_entry', { id: old?.id ?? 'cal9', title: `回診：${NOSE}` })] })
      expect(items(s)[0].next, String(clinic)).toBeGreaterThan(s.state.time + 29 * DAY)
      expect(visits(s).map((v) => v.start), String(clinic)).toEqual([items(s)[0].next])
      eachBranchReplays(s)
    }
  })

  it('還沒做的療程不排回診（回診是做完才有的）', async () => {
    const { s, play } = stage()
    await play(SAID, { extraction: [rec({ ...taken, start: '未定', next: 7 })] })
    expect([items(s)[0].next, visits(s)]).toEqual([undefined, []])
    await play('做完了', { extraction: [rec({ id: items(s)[0].id, start: 0, next: 7 })] })
    expect(items(s)[0].next).toBeDefined()
    expect(visits(s)).toHaveLength(1)
  })

  it('不在診所：照舊寫過了幾天', async () => {
    const { s, play, last } = stage()
    await play(SAID, { extraction: [rec({ ...taken, next: 3 })] })
    await play('過日子', { days: 5 })
    await play('照常過')
    expect(items(s)[0].next).toBeDefined()
    expect(last('narration')).toContain('過了回診')
  })
})

describe('畫面、撤銷、玩家直接改', () => {
  const panel = (s: Session) => any(s.kernel.panels(moduleCtx(s)).find((p) => p.title === '療程'))
  const buttons = (p: any) => (p?.sections ?? []).flatMap((x: any) => [...(x.buttons ?? []), ...(x.rows ?? []).flatMap((r: any) => r.buttons ?? [])]) as any[]

  it('沒有療程時沒有面板；等決定的有「同意」「不做」；接受後沒有', async () => {
    const { s, play, ui } = stage()
    expect(panel(s)?.sections?.length ?? 0).toBe(0)
    await play('問問看', { extraction: [rec(PROPOSED)] })
    const p = panel(s)
    expect(JSON.stringify(p)).toContain(NOSE)
    expect(JSON.stringify(p)).toContain('¥18,000')
    const yes = buttons(p).find((b) => b.label === '同意')
    expect(buttons(p).some((b) => b.label === '不做')).toBe(true)
    await ui(yes.command)
    expect(items(s)[0].status).toBe('accepted')
    expect(buttons(panel(s)).some((b) => b.label === '同意')).toBe(false)
  })

  it('record_treatment 可以撤銷：回到改之前的整張卡，跟著扣的錢一起退回', async () => {
    const { s, play } = stage()
    await play('問問看', { extraction: [rec(PROPOSED)] })
    const before = structuredClone(items(s))
    const money = total(s)
    const r = await play(SAID, { extraction: [rec({ id: before[0].id, name: NOSE, status: 'accepted', said: SAID, paid: 2000 })] })
    const line = r.changes.find((x) => x.undoable && x.text.includes(NOSE))!
    expect(undoChange(s, line.eventId).ok).toBe(true)
    expect(items(s)).toEqual(before)
    expect(total(s)).toBe(money)
    eachBranchReplays(s)
  })

  it('edit_treatment、delete_treatment：立刻生效、每個版本都有；重播與存讀檔一致', async () => {
    const { s, play } = stage()
    await play('問問看', { extraction: [rec(PROPOSED)] })
    const id = items(s)[0].id
    await play('照常過')
    await regenerateTurn(s)
    expect(runInstant(s, { type: 'edit_treatment', params: { id, name: '山根微調', days: 20 } })).toEqual({ ok: true })
    for (const v of turnVersions(s)) {
      switchVersion(s, v.versionId)
      expect(items(s)).toEqual([expect.objectContaining({ id, name: '山根微調', days: 20, effect: PROPOSED.effect })])
    }
    expect(items(saveAndLoad(s))).toEqual(items(s))
    eachBranchReplays(s)
    expect(runInstant(s, { type: 'edit_treatment', params: { id, name: '山根微調' } }).ok).toBe(false)
    expect(runInstant(s, { type: 'delete_treatment', params: { id } })).toEqual({ ok: true })
    expect(items(s)).toEqual([])
    eachBranchReplays(s)
  })

  it('來源：系統與導演都不能送；萃取不能接受或拿掉', () => {
    const { s } = stage()
    const cmd = (t: string) => s.kernel.command(t)!
    expect(s.kernel.sourcesOf(cmd('accept_treatment')).sort()).toEqual(['intent', 'ui'])
    expect(s.kernel.sourcesOf(cmd('decline_treatment')).sort()).toEqual(['intent', 'ui'])
    expect(s.kernel.sourcesOf(cmd('record_treatment'))).toEqual(['extraction'])
    for (const t of ['edit_treatment', 'delete_treatment']) expect(s.kernel.sourcesOf(cmd(t))).toEqual(['ui'])
    // 查詢回傳複本
    direct(s, 'extraction', rec(PROPOSED))
    items(s)[0].name = '改掉'
    expect(items(s)[0].name).toBe(NOSE)
  })
})

describe('補充：付款、短稱、缺欄、第二次、回診行程', () => {
  it('被降回等決定的卡（同一項還在等玩家回答）不扣錢、不記 paid', async () => {
    const { s, play } = stage()
    const money = total(s)
    await play('嗯……好像可以吧', { intent: [accept(NOSE, true)], extraction: [rec({ ...PROPOSED, status: 'accepted', paid: 2000 })] })
    expect([items(s)[0].status, items(s)[0].paid, total(s)]).toEqual(['proposed', undefined, money])
  })

  it('照短稱建的卡第一次補齊改成全名；短稱與全名都認得，欠款照核；之後不再改名', async () => {
    const t = stage()
    await t.play(SAID, { intent: [accept('調鼻子')] })
    const id = items(t.s)[0].id
    await t.play('繼續', { extraction: [rec({ id, ...PROPOSED, status: 'accepted', paid: 2000 }), c('owe', { to: CLINIC, amount: 17776, what: `${NOSE}尾款` })] })
    expect(items(t.s)).toEqual([expect.objectContaining({ id, name: NOSE, aliases: ['調鼻子'] })])
    expect(debts(t.s).map((d) => d.amount)).toEqual([16000])
    await t.play('繼續', { extraction: [rec({ id, name: '山根精雕', price: 18000 }), rec({ name: '調鼻子', upkeep: '不用補' })] })
    expect(items(t.s)).toEqual([expect.objectContaining({ name: NOSE, upkeep: '不用補' })])
    eachBranchReplays(t.s)
  })

  it('清單在缺欄的卡後面標出來，寫齊了就沒有', async () => {
    const { s, play, last } = stage()
    await play(SAID, { intent: [accept(NOSE)] })
    await play('繼續')
    expect(last('extraction')).toContain('（還沒寫：effect、parts、price）')
    await play('繼續', { extraction: [rec({ id: items(s)[0].id, ...PROPOSED, status: 'accepted', days: 60 })] })
    await play('繼續')
    expect(last('extraction')).not.toContain('（還沒寫：')
  })

  it('做完或停掉的同名療程再被提案：開新的一張；付尾款、寫 id 的照舊併進去', async () => {
    for (const end of ['done', 'stopped'] as const) {
      const { s, play } = stage()
      await play(SAID, { extraction: [rec({ ...PROPOSED, status: 'accepted', said: SAID, start: 0, ...(end === 'stopped' ? { days: 60 } : {}) })] })
      const id = items(s)[0].id
      if (end === 'stopped') await play('不做了', { extraction: [rec({ id, name: NOSE, status: 'stopped' })] })
      await play('付尾款', { extraction: [rec({ name: NOSE, status: 'accepted' }), rec({ id, name: NOSE, status: 'proposed' })] })
      expect(items(s), end).toHaveLength(1)
      await play('又去問', { extraction: [rec({ name: NOSE, status: 'proposed', price: 9000 })] })
      expect(items(s).map((x) => [x.name, x.status === 'proposed']), end).toEqual([[NOSE, false], [`${NOSE}（第二次）`, true]])
      await play('再問一次價錢', { extraction: [rec({ name: NOSE, status: 'proposed', price: 8000 })] })
      expect(items(s).map((x) => x.price)).toEqual([18000, 8000])
      await play(SAID, { intent: [accept(NOSE)] })
      expect(items(s)[1].status).toBe('accepted')
    }
  })

  const booked = async () => {
    const x = stage()
    await x.play(SAID, { extraction: [rec({ ...PROPOSED, status: 'accepted', said: SAID, days: 60, next: 30, start: 0 })] })
    return { ...x, id: items(x.s)[0].id as string }
  }

  it('玩家取消回診：卡上的 next 清掉；撤銷取消又回來', async () => {
    const { s, play } = await booked()
    const next = items(s)[0].next
    const r = await play('回診不去了', { extraction: [c('cancel_calendar_entry', { title: `回診：${NOSE}` })] })
    expect([visits(s), items(s)[0].next]).toEqual([[], undefined])
    const line = r.changes.find((x) => x.undoable && x.text.includes('取消行程'))!
    expect(undoChange(s, line.eventId).ok).toBe(true)
    expect([visits(s).length, items(s)[0].next]).toEqual([1, next])
    eachBranchReplays(s)
  })

  it('刪卡或停掉之後留下的行程，下一輪取消', async () => {
    const a = await booked()
    expect(runInstant(a.s, { type: 'delete_treatment', params: { id: a.id } })).toEqual({ ok: true })
    await a.play('照常過')
    expect(visits(a.s)).toEqual([])
    eachBranchReplays(a.s)

    const b = await booked()
    await b.play('不做了', { extraction: [rec({ id: b.id, name: NOSE, status: 'stopped' })] })
    expect(visits(b.s)).toHaveLength(1)
    await b.play('照常過')
    expect([visits(b.s), items(b.s)[0].next]).toEqual([[], undefined])
    eachBranchReplays(b.s)
  })
})

describe('M8 審查修正', () => {
  const OWE = c('owe', { to: CLINIC, amount: 15200, what: `${NOSE}尾款` })
  const keys = (s: Session) => changes(s).map((x) => x.key)

  it('沒接受過的新卡，寫什麼狀態都不扣錢、下一輪付也不扣', async () => {
    for (const status of ['stopped', 'ended', 'proposed']) {
      const { s, play } = stage()
      const money = total(s)
      await play('我看看', { extraction: [rec({ ...PROPOSED, status, paid: 50000 })] })
      await play('我看看', { extraction: [rec({ name: NOSE, paid: 3000 })] })
      expect([total(s), items(s)[0].paid], status).toEqual([money, undefined])
    }
  })

  it('做完的可以再做一次：玩家說的話、按鈕都另開「（第二次）」，部位會再改寫；當天再說一次不算', async () => {
    const ways: Record<string, (id: string) => Parameters<ReturnType<typeof stage>['play']>[1]> = {
      words: () => ({ intent: [accept(NOSE)], extraction: [rec({ name: NOSE, paid: 3000, start: 0 })] }),
      button: (id) => ({ intent: [accept(id)], extraction: [rec({ name: NOSE, paid: 3000, start: 0 })] }),
    }
    for (const [way, cmds] of Object.entries(ways)) {
      const { s, play } = stage()
      await play(SAID, { extraction: [rec({ ...PROPOSED, price: 3000, status: 'accepted', said: SAID, paid: 3000, start: 0 })] })
      const id = items(s)[0].id as string
      expect((await play(SAID, { intent: [accept(NOSE)] })).rejected.join(), way).toContain('已經接受了')
      await play('過了很久', { days: 60 })
      const money = total(s)
      const r = await play(SAID, cmds(id))
      expect(r.rejected, way).toEqual([])
      expect(items(s).map((x) => [x.name, x.status, x.paid]), way).toEqual([[NOSE, 'accepted', 3000], [`${NOSE}（第二次）`, 'accepted', 3000]])
      expect(items(s)[1]).toMatchObject({ effect: PROPOSED.effect, parts: PROPOSED.parts })
      expect([money - total(s), keys(s)], way).toEqual([3000, [id, items(s)[1].id]])
      eachBranchReplays(s)
    }
  })

  it('做完的卡正文又寫「做了」：當作回頭提到，不另開、不再扣', async () => {
    const { s, play } = stage()
    await play(SAID, { extraction: [rec({ ...PROPOSED, price: 3000, status: 'accepted', paid: 3000, start: 0 })] })
    await play('過了很久', { days: 60 })
    const money = total(s)
    const r = await play('想起那次做鼻子', { extraction: [rec({ name: NOSE, status: 'accepted', paid: 3000, start: 0 })] })
    expect(items(s).map((x) => x.name)).toEqual([NOSE])
    expect([total(s), r.rejected.join()]).toEqual([money, expect.stringContaining('看起來是之前就記過的那一筆')])
  })

  it('還沒答應的療程不記欠款：猶豫、只是提案、欠款先到後到都一樣；按「不做」後也沒有；別的欠款照記', async () => {
    const other = c('owe', { to: CLINIC, amount: 200, what: '諮詢費' })
    for (const extraction of [[rec(PROPOSED), OWE, other], [OWE, other, rec(PROPOSED)]]) {
      for (const intent of [[accept(NOSE, true)], []]) {
        const { s, play } = stage()
        const r = await play('嗯……我只是問問', { intent, extraction })
        expect(debts(s).map((d) => d.amount)).toEqual([200])
        for (const p of r.pending) await play('', { intent: [answerCommand(p.id, 'decline')] })
        await play('算了', { intent: [decline(NOSE)] })
        expect(debts(s).map((d) => d.amount)).toEqual([200])
        eachBranchReplays(s)
      }
    }
    // 還在問的那一輪，萃取寫接受也一樣
    const z = stage()
    await z.play('好像可以', { intent: [accept(NOSE, true)], extraction: [rec({ ...PROPOSED, status: 'accepted' }), OWE, other] })
    expect(debts(z.s).map((d) => d.amount)).toEqual([200])
    // 只有確認卡、沒有卡
    const x = stage()
    await x.play('好像可以', { intent: [accept(NOSE, true)], extraction: [OWE] })
    expect(debts(x.s)).toEqual([])
    // 接受了的照記
    const y = stage()
    await y.play(SAID, { extraction: [rec({ ...PROPOSED, status: 'accepted', said: SAID }), OWE] })
    expect(debts(y.s).map((d) => d.amount)).toEqual([15200])
    // 第一次還欠著，又去問一次價錢：舊的欠款和新記的都不動
    await y.play('又去問', { days: 60 })
    await y.play('又去問', { extraction: [rec({ name: NOSE, status: 'proposed' }), c('owe', { to: CLINIC, amount: 100, what: `${NOSE}回診費` })] })
    expect(debts(y.s).map((d) => d.amount)).toEqual([15200, 100])
  })

  it('同一筆 record_treatment 送兩次只扣一次', async () => {
    const { s, play } = stage()
    const money = total(s)
    const one = rec({ ...PROPOSED, status: 'accepted', said: SAID, paid: 2000 })
    await play(SAID, { extraction: [one, one] })
    expect([money - total(s), items(s)[0].paid]).toEqual([2000, 2000])
    // 下一輪又寫到同樣的數目：當作回頭提到，不扣、標一行，玩家可以補記
    await play('想起那筆訂金', { extraction: [rec({ name: NOSE, paid: 2000 })] })
    expect([money - total(s), items(s)[0].paid]).toEqual([2000, 2000])
    const line = turnChanges(s).find((l) => l.kind === 'rejected')!
    expect([line.text, line.again]).toEqual([expect.stringContaining('看起來是之前就記過的那一筆'), true])
    expect(recordAgain(s, line.eventId).ok).toBe(true)
    expect(money - total(s)).toBe(4000)
  })

  it('分期：隔了四輪以上同樣的數目照扣；加起來超過總價的不扣', async () => {
    const { s, play } = stage()
    const money = total(s)
    await play(SAID, { extraction: [rec({ ...PROPOSED, price: 4000, status: 'accepted', paid: 2000 })] })
    for (let i = 0; i < 3; i++) await play('照常過日子')
    await play('付第二期', { extraction: [rec({ name: NOSE, paid: 2000 })] })
    expect([money - total(s), items(s)[0].paid]).toEqual([4000, 4000])
    for (let i = 0; i < 3; i++) await play('照常過日子')
    await play('提到付過的錢', { extraction: [rec({ name: NOSE, paid: 1000 })] })
    expect([money - total(s), items(s)[0].paid]).toEqual([4000, 4000])
  })

  it('以前欠著的尾款，萃取同時寫成 paid、spend、repay：哪個順序都只扣一次', async () => {
    const paid = rec({ name: NOSE, paid: 16000 })
    const spend = c('spend', { amount: 16000, what: '尾款' })
    const repay = c('repay', { debt: CLINIC, amount: 16000 })
    const orders = [[paid, spend, repay], [paid, repay, spend], [spend, paid, repay], [spend, repay, paid], [repay, paid, spend], [repay, spend, paid]]
    for (const [i, extraction] of orders.entries()) {
      const { s, play } = stage()
      await play(SAID, { extraction: [rec({ ...PROPOSED, status: 'accepted', said: SAID, paid: 2000 }), OWE] })
      const money = total(s)
      await play('把尾款付了', { extraction })
      expect([money - total(s), debts(s)], `第 ${i + 1} 種`).toEqual([16000, []])
      eachBranchReplays(s)
    }
  })

  it('沒有部位的感受類療程：做完幾天後就不再列給 AI', async () => {
    const { s, play, last } = stage()
    await play(SAID, { extraction: [rec({ name: '芳療', status: 'accepted', said: SAID, effect: '睡得比較好', start: 0 })] })
    await play('回家')
    expect(last('extraction')).toContain('芳療')
    await play('過了幾天', { days: 4 })
    await play('回家')
    for (const task of ['narration', 'intent', 'extraction']) expect(last(task), task).not.toContain('芳療')
    expect(items(s)).toHaveLength(1)
  })
})

describe('M8 真 AI 白箱（M8-WB-01、02、04 與小修）', () => {
  const entries = (s: Session) => q(s, 'core.calendar.entries') as any[]
  const bills = (s: Session) => q(s, 'economy.bills') as any[]
  const taken = { ...PROPOSED, status: 'accepted', said: SAID, start: 0 }
  const own = c('add_calendar_entry', { title: `${NOSE}術後複診`, day: 15, time: '10:00' })

  it('提示詞：之前付過的不寫 paid；看得出是哪一項的「好」不標 ask，看不出的先問；回診不要另外記', async () => {
    const { play, last } = stage({ clinic: true })
    await play('問問看')
    // 等決定的有三項時只說「好，我做」，AI 先問是對的；說了哪一項、或只有一項，就直接做（AI-51 的真 AI 複測）
    expect(last('intent')).toContain('而且看得出是哪一項（玩家說了名稱或做法，或等主角決定的只有一項，或【最近的正文】最後問的就是那一項），不標 ask')
    expect(last('intent')).toContain('或等主角決定的不只一項、看不出玩家說的是哪一項：一樣送最可能的那一項，標 "ask": true')
    expect(last('intent')).toContain('約好的回診由遊戲排')
    expect(last('extraction')).toContain('之前付過、這一輪只是提到的省略')
    expect(last('extraction')).toContain('不要再用 add_calendar_entry 另外記行程')
  })

  it('錢不夠：已付不加、記成帳單，欠款照萃取寫的；撤銷療程時帳單一起拿掉', async () => {
    const { s, play } = stage({ money: 3000 })
    await play(SAID, { extraction: [rec({ ...taken, paid: 5000 }), c('owe', { to: CLINIC, amount: 13000, what: `${NOSE}尾款` })] })
    expect([total(s), items(s)[0].paid, items(s)[0].billed]).toEqual([3000, undefined, 5000])
    expect(bills(s).map((b) => b.amount)).toEqual([5000])
    expect(debts(s).map((d) => d.amount)).toEqual([13000])
    undoChange(s, s.state.events.find((e) => e.type === 'treatment_recorded')!.id)
    expect([items(s), bills(s), total(s)]).toEqual([[], [], 3000])
    eachBranchReplays(s)
  })

  it('付過一部分之後付不出：欠款不把帳單的錢又加回去', async () => {
    const { s, play } = stage({ money: 4000 })
    // 還沒做完（做完沒付清的會記欠款，之後付的沖欠款）
    await play(SAID, { extraction: [rec({ ...taken, paid: 3000, start: '未定' })] })
    await play('再付一些', { extraction: [rec({ name: NOSE, paid: 5000 }), c('owe', { to: CLINIC, amount: 10000, what: `${NOSE}尾款` })] })
    expect([items(s)[0].paid, items(s)[0].billed]).toEqual([3000, 5000])
    expect(debts(s).map((d) => d.amount)).toEqual([10000])
    eachBranchReplays(s)
  })

  it('這一輪已經用 spend 付掉的：算已付，不是帳單', async () => {
    const { s, play } = stage({ money: 5000 })
    await play(SAID, { extraction: [c('spend', { amount: 5000, what: NOSE }), rec({ ...taken, paid: 5000 })] })
    expect([total(s), items(s)[0].paid, bills(s)]).toEqual([0, 5000, []])
  })

  it('同一天自己記過回診：不另外排，卡照它的時間；取消那一筆就清掉', async () => {
    const { s, play } = stage()
    await play(SAID, { intent: [own], extraction: [rec({ ...taken, next: 14 })] })
    expect(entries(s)).toHaveLength(1)
    expect([entries(s)[0].owner, items(s)[0].next]).toEqual([undefined, entries(s)[0].start])
    await play('取消', { extraction: [c('cancel_calendar_entry', { id: entries(s)[0].id })] })
    expect([entries(s), items(s)[0].next]).toEqual([[], undefined])
    eachBranchReplays(s)
  })

  it('遊戲排完才記下的同一天回診：拿掉遊戲排的那一筆；別的事不動', async () => {
    const { s, play } = stage()
    await play(SAID, { extraction: [rec({ ...taken, next: 14 }), own] })
    expect(entries(s).map((e) => e.owner)).toEqual([undefined])
    expect(items(s)[0].next).toBe(entries(s)[0].start)
    await play('約飯', { extraction: [c('add_calendar_entry', { title: '和朋友吃飯', day: 15, time: '18:00' }), rec({ name: NOSE, next: 14 })] })
    expect(entries(s).map((e) => e.title)).toEqual([`${NOSE}術後複診`, '和朋友吃飯'])
    const b = stage()
    await b.play(SAID, { intent: [c('add_calendar_entry', { title: '和朋友吃飯', day: 15, time: '18:00' })], extraction: [rec({ ...taken, next: 14 })] })
    expect(visits(b.s)).toHaveLength(1)
    eachBranchReplays(s)
  })
})

describe('M8 真 AI 補測（M8-WB-05 尾巴、08、09、11）', () => {
  const taken = { ...PROPOSED, status: 'accepted', said: SAID, start: 0 }
  const clock = (s: Session) => visits(s).map((v) => [Math.floor((v.start % DAY) / 60), v.start % 60])

  it('id 和名稱寫在一起：認得是那一張', async () => {
    const { s, play } = stage()
    await play('問問看', { extraction: [rec(PROPOSED)] })
    const ref = `${items(s)[0].id} ${NOSE}`
    await play('好', { intent: [accept(ref)], extraction: [c('record_treatment', { id: ref, upkeep: '不用補' })] })
    expect(items(s)).toEqual([expect.objectContaining({ name: NOSE, status: 'accepted', upkeep: '不用補' })])
  })

  it('回診照正文約的時間；沒寫是 14:00，之後再寫同一天不蓋掉', async () => {
    const { s, play } = stage()
    await play(SAID, { extraction: [rec({ ...taken, next: 14, at: '10:00' })] })
    expect(clock(s)).toEqual([[10, 0]])
    await play('等著', { extraction: [rec({ name: NOSE, next: 14 })] })
    expect(clock(s)).toEqual([[10, 0]])
    await play('改到下午', { extraction: [rec({ name: NOSE, next: 14, at: '15:30' })] })
    expect(clock(s)).toEqual([[15, 30]])
    const b = stage()
    await b.play(SAID, { extraction: [rec({ ...taken, next: 14, at: '看狀況' })] })
    expect(clock(b.s)).toEqual([[14, 0]])
    eachBranchReplays(s)
  })

  it('說「好」由意圖接受、萃取再更新：撤銷更新，這一輪記的欠款一起退', async () => {
    const { s, play } = stage()
    await play('問問看', { extraction: [rec(PROPOSED)] })
    const money = total(s)
    await play(SAID, { intent: [accept(NOSE)], extraction: [rec({ name: NOSE, paid: 3000, next: 14, start: 0 }), c('owe', { to: CLINIC, amount: 18000, what: `${NOSE}尾款` })] })
    expect(debts(s).map((d) => d.amount)).toEqual([15000])
    undoChange(s, s.state.events.filter((e) => e.type === 'treatment_recorded' && e.turn === s.state.turn).at(-1)!.id)
    expect([total(s), debts(s), visits(s), items(s)[0].status]).toEqual([money, [], [], 'accepted'])
    eachBranchReplays(s)
  })

  it('付尾款的指令說明：用 repay，不用 spend', async () => {
    const { play, last } = stage()
    await play('到櫃台把尾款付掉')
    expect(last('intent')).toContain('付尾款、還欠款用 repay，不用 spend')
    expect(last('intent')).toContain('還狀態區「欠款」裡有的那筆、付尾款')
  })
})

// ---- 正文寫做完才算做完；做完沒付清記欠款；長療程前面多一格（使用者決定 2026-12-24；keep/tg/report.md §3） ----

const OP = '性別重置手術'
const OP_PROPOSED = { name: OP, status: 'proposed', effect: '下身是女性的樣子', parts: ['genitals'], price: 100000 }
const OP_SAID = '我今天就做這個手術'
/** 談好、玩家自己說要做（還沒做完）：回傳卡的 id */
async function agreed(st: ReturnType<typeof stage>, extra: Record<string, unknown> = {}) {
  await st.play('問價錢', { extraction: [rec({ ...OP_PROPOSED, ...extra })] })
  const id = items(st.s)[0].id as string
  await st.play(OP_SAID, { intent: [accept(id)] })
  return id
}
const panelOf = (s: Session) => JSON.stringify(s.kernel.panels(moduleCtx(s)).find((p) => p.title === '療程'))
const listLine = (text: string, id: string) => text.split('\n').find((l) => l.startsWith(`- [${id}]`))

describe('做完由正文決定', () => {
  it('玩家說要做、正文只到大廳：還是還沒動手，部位不動；寫了做完（start 0）才算', async () => {
    const st = stage({ clinic: true, money: 200000 })
    const id = await agreed(st)
    expect(items(st.s)[0]).toMatchObject({ status: 'accepted', pending: true })
    expect(changes(st.s)).toEqual([])
    expect(listLine(st.last('extraction'), id)).toContain('決定做了、還沒動手')
    await st.play('到大廳掛號', { extraction: [rec({ id, name: OP, upkeep: '術後回診' })] })
    await st.play('照鏡子')
    expect(changes(st.s)).toEqual([])
    expect(debts(st.s)).toEqual([])
    await st.play('手術做完了', { extraction: [rec({ id, name: OP, start: 0 })] })
    expect(changes(st.s).map((x) => x.step)).toEqual([4])
    eachBranchReplays(st.s)
  })

  it('約好那天走進診所不算做了；正文寫做完才算', async () => {
    const st = stage({ away: true, money: 200000 })
    await st.play(OP_SAID, { extraction: [rec({ ...OP_PROPOSED, status: 'accepted', said: OP_SAID, start: 1 })] })
    await st.play('過一天', { days: 1 })
    await st.play('去診所', { intent: [c('move', { to: CLINIC_ROOM })] })
    expect(items(st.s)[0].opAt).toBeDefined()
    expect(items(st.s)[0].startAt).toBeUndefined()
    expect(changes(st.s)).toEqual([])
    await st.play('做完了', { extraction: [rec({ id: items(st.s)[0].id, name: OP, start: 0 })] })
    expect(items(st.s)[0].opAt).toBeUndefined()
    expect(changes(st.s).map((x) => x.step)).toEqual([4])
    eachBranchReplays(st.s)
  })

  it('提示詞：start 說明寫「做完才寫 0」，不再寫「當場就做的省略」', async () => {
    const st = stage({ clinic: true })
    await st.play('逛逛')
    const text = st.last('extraction')
    expect(text).toContain('- start：')
    for (const t of ['做完了', '寫 0', '走進醫院', '玩家只說「今天做」']) expect(text).toContain(t)
    expect(text).not.toContain('當場就做的省略')
  })
})

describe('做完沒付清記欠款', () => {
  /** 做完那一輪萃取送的東西 → 欠款與付掉的錢 */
  async function performed(extraction: unknown[] = [], extra: Record<string, unknown> = {}, price = 100000) {
    const st = stage({ clinic: true, money: 200000 })
    const id = await agreed(st, price === 100000 ? extra : { ...extra, price })
    const money = total(st.s)
    await st.play('手術做完了', { extraction: [rec({ id, name: OP, start: 0, ...extra }), ...extraction] })
    return { ...st, id, spent: money - total(st.s) }
  }
  const owed = (s: Session) => debts(s).map((d) => d.amount)

  it('沒付：記一筆欠款，欠診所；卡繼續列、寫還差多少；之後付了沖掉欠款，不重複扣', async () => {
    const st = await performed()
    expect(owed(st.s)).toEqual([100000])
    expect(debts(st.s)[0].note).toContain(OP)
    expect(st.spent).toBe(0)
    await st.play('照鏡子')
    expect(listLine(st.last('extraction'), st.id)).toContain('費用還差 ¥100,000')
    expect(listLine(st.last('narration'), st.id)).toContain('費用還差 ¥100,000')
    const money = total(st.s)
    await st.play('先付四萬', { extraction: [rec({ id: st.id, name: OP, paid: 40000 })] })
    expect(owed(st.s)).toEqual([60000])
    await st.play('付清', { extraction: [rec({ id: st.id, name: OP, paid: 60000 }), c('spend', { amount: 60000, what: '手術尾款' })] })
    expect(owed(st.s)).toEqual([])
    expect(money - total(st.s)).toBe(100000)
    await st.play('照常過')
    expect(listLine(st.last('extraction'), st.id) ?? '').not.toContain('費用還差')
    eachBranchReplays(st.s)
  })

  it('做完那一輪付清：沒有欠款', async () => {
    const st = await performed([], { paid: 100000 })
    expect(owed(st.s)).toEqual([])
    expect(st.spent).toBe(100000)
  })

  it('先付押金、做完那一輪沒再付：欠差額', async () => {
    const st = stage({ clinic: true, money: 200000 })
    const id = await agreed(st)
    await st.play('繳押金', { extraction: [rec({ id, name: OP, paid: 20000 })] })
    expect(owed(st.s)).toEqual([])
    await st.play('手術做完了', { extraction: [rec({ id, name: OP, start: 0 })] })
    expect(owed(st.s)).toEqual([80000])
    eachBranchReplays(st.s)
  })

  it('不重複：部分付掉、記錄員自己記了 owe（寫了名稱或沒寫）、記成 spend，都只有一筆或沒有', async () => {
    const part = await performed([c('owe', { to: CLINIC, amount: 98000, what: `${OP}的尾款` })], { paid: 2000 })
    expect(owed(part.s)).toEqual([98000])
    const other = await performed([c('owe', { to: CLINIC, amount: 100000, what: '醫院的錢' })])
    expect(owed(other.s)).toEqual([100000])
    const spent = await performed([c('spend', { amount: 2500, what: '手術的錢' })], {}, 2500)
    expect(spent.spent).toBe(2500)
    expect(owed(spent.s)).toEqual([])
  })

  it('慢慢變化的（荷爾蒙、長療程）開始時不算做完：不記欠款、不列「還差」', async () => {
    const st = stage({ clinic: true })
    const id = await agreed(st, { days: 180, price: 5000 })
    await st.play('拿藥回家', { extraction: [rec({ id, name: OP, start: 0 })] })
    await st.play('照鏡子')
    expect(changes(st.s).map((x) => x.step)).toEqual([0])
    expect(owed(st.s)).toEqual([])
    expect(listLine(st.last('extraction'), id)).not.toContain('費用還差')
  })

  it('免費、已含在別的費用裡（price 0）、沒有價錢：不記', async () => {
    const free = await performed([], { price: 0 })
    expect(owed(free.s)).toEqual([])
    expect(items(free.s)[0].price).toBeUndefined()
    const st = stage({ clinic: true })
    await st.play(OP_SAID, { extraction: [rec({ ...OP_PROPOSED, price: undefined, status: 'accepted', said: OP_SAID, start: 0 })] })
    expect(owed(st.s)).toEqual([])
  })

  it('撤銷做完那一筆：欠款一起撤', async () => {
    const st = stage({ clinic: true })
    const id = await agreed(st)
    const before = structuredClone(items(st.s))
    const r = await st.play('手術做完了', { extraction: [rec({ id, name: OP, start: 0 })] })
    expect(owed(st.s)).toEqual([100000])
    const line = r.changes.find((x) => x.undoable && x.text.includes(OP))!
    expect(undoChange(st.s, line.eventId).ok).toBe(true)
    expect(items(st.s)).toEqual(before)
    expect(owed(st.s)).toEqual([])
    eachBranchReplays(st.s)
  })

  it('舊存檔做完的卡（沒有記下做完的輪次）：不列「還差」、不記欠款', async () => {
    const st = stage({ clinic: true })
    const id = await agreed(st)
    const card = any(st.s.state.modules.treatment).items[0]
    delete card.pending
    await st.play('照常過')
    await st.play('照常過')
    expect(owed(st.s)).toEqual([])
    expect(listLine(st.last('extraction'), id) ?? '').not.toContain('費用還差')
    expect(panelOf(st.s)).toContain('完成')
  })
})

describe('荷爾蒙這類長期用藥預設 180 天', () => {
  const HRT = '荷爾蒙治療'
  const hrt = { name: HRT, status: 'accepted', said: SAID, effect: '胸部發育', parts: ['chest'], price: 5000, paid: 5000, days: 180, start: 0 }

  it('days 說明寫明沒說多久時寫 180', async () => {
    const st = stage({ clinic: true })
    await st.play('逛逛')
    expect(st.last('extraction')).toContain('荷爾蒙這類長期用藥寫 180')
  })

  it('第 45 天是「剛有一點點」，寫一次；正文清單與部位依據同一句', async () => {
    const st = stage({ clinic: true })
    await st.play(SAID, { extraction: [rec(hrt)] })
    const id = items(st.s)[0].id
    await st.play('過日子', { days: 44 })
    expect(changes(st.s)[0]!.step).toBe(0)
    await st.play('過日子', { days: 1 })
    expect(changes(st.s)[0]).toMatchObject({ step: 1, line: '剛有一點點，大約四分之一（第 45 天／約 180 天）' })
    await st.play('照鏡子')
    expect(listLine(st.last('narration'), id)).toContain('剛有一點點')
    await st.play('過日子', { days: 45 })
    expect(changes(st.s)[0]!.line).toContain('大約一半（第 90 天')
    eachBranchReplays(st.s)
  })
})

describe('用 spend 付的押金、手術費也算付過（真 AI：萃取常把押金記成 spend，不是 paid）', () => {
  const dep = (amount: number, what = '住院押金', to = CLINIC) => c('spend', { amount, what, to })
  const owed = (s: Session) => debts(s).map((d) => d.amount)

  it('先付押金、之後做完：欠差額；卡上的「費用還差」扣掉押金', async () => {
    const st = stage({ clinic: true, money: 200000 })
    const id = await agreed(st)
    await st.play('繳押金', { extraction: [dep(2000)] })
    await st.play('手術做完了', { extraction: [rec({ id, name: OP, start: 0 })] })
    expect(owed(st.s)).toEqual([98000])
    await st.play('照鏡子')
    expect(listLine(st.last('extraction'), id)).toContain('費用還差 ¥98,000')
    eachBranchReplays(st.s)
  })

  it('做完那一輪一起付的押金也扣掉；押金付到夠了就不記欠款', async () => {
    const st = stage({ clinic: true, money: 200000 })
    const id = await agreed(st)
    await st.play('手術做完了', { extraction: [rec({ id, name: OP, start: 0 }), dep(2000)] })
    expect(owed(st.s)).toEqual([98000])
    const small = stage({ clinic: true, money: 200000 })
    const b = await agreed(small, { price: 2500 })
    await small.play('手術做完了', { extraction: [dep(2500, '手術費'), rec({ id: b, name: OP, start: 0 })] })
    expect(owed(small.s)).toEqual([])
  })

  it('同一筆又寫 paid 又寫 spend：只算一次；房租押金、藥費不算', async () => {
    for (const extraction of [[rec({ name: OP, paid: 2000 }), dep(2000)], [dep(2000), rec({ name: OP, paid: 2000 })]]) {
      const st = stage({ clinic: true, money: 200000 })
      const id = await agreed(st)
      await st.play('繳錢', { extraction })
      await st.play('手術做完了', { extraction: [rec({ id, name: OP, start: 0 })] })
      expect(owed(st.s)).toEqual([98000])
    }
    const st = stage({ clinic: true, money: 200000 })
    const id = await agreed(st)
    await st.play('付別的', { extraction: [dep(2000, '房租押金', '房東'), dep(300, '藥費'), dep(400, '術前檢查費')] })
    await st.play('手術做完了', { extraction: [rec({ id, name: OP, start: 0 })] })
    expect(owed(st.s)).toEqual([100000])
  })
})

describe('按「補記」扣下的療程款也算已付', () => {
  const again = (s: Session) => turnChanges(s).find((l) => l.kind === 'rejected' && l.again)!

  it('做完那一輪：那一筆補記之後欠款跟著沒有、不再寫還差', async () => {
    const { s, play, last } = stage()
    const money = total(s)
    await play(SAID, { extraction: [rec({ ...PROPOSED, price: 4000, status: 'accepted', paid: 2000 })] })
    await play('做完了', { extraction: [rec({ name: NOSE, start: 0, paid: 2000 })] })
    expect([money - total(s), debts(s).map((d) => d.amount)]).toEqual([2000, [2000]])
    expect(recordAgain(s, again(s).eventId).ok).toBe(true)
    expect([money - total(s), debts(s)]).toEqual([4000, []])
    // 收掉欠款的那一行寫的是付清了，不是「還沒答應」
    const lines = turnChanges(s).map((l) => l.text).join('\n')
    expect(lines).toContain('先不算：已經付清')
    expect(lines).not.toContain('還沒答應')
    eachBranchReplays(s)
    await play('照照鏡子')
    expect(last('extraction')).not.toContain('費用還差')
  })

  it('分期：補記的那一期也算已付，之後超過總價的不扣', async () => {
    const { s, play } = stage()
    const money = total(s)
    await play(SAID, { extraction: [rec({ ...PROPOSED, price: 12000, status: 'accepted', start: 0, paid: 4000 })] })
    await play('付第二期', { extraction: [rec({ name: NOSE, paid: 4000 })] })
    expect(recordAgain(s, again(s).eventId).ok).toBe(true)
    expect([money - total(s), debts(s).map((d) => d.amount)]).toEqual([8000, [4000]])
    for (let i = 0; i < 4; i++) await play('照常過日子')
    await play('提到那筆費用', { extraction: [rec({ name: NOSE, paid: 8000 })] })
    expect(money - total(s)).toBe(8000)
  })
})

describe('補記的療程款可以撤銷（ADR 0068）', () => {
  const again = (s: Session) => turnChanges(s).filter((l) => l.kind === 'rejected' && l.again)
  const paid = (s: Session, amount: string) => turnChanges(s).find((l) => l.undoable && l.text.includes(amount))!

  it('做完那一輪：撤銷後錢回來、欠款也回來，卡上照樣寫還差；再補記又對得上', async () => {
    const { s, play, last } = stage()
    const money = total(s)
    await play(SAID, { extraction: [rec({ ...PROPOSED, price: 4000, status: 'accepted', paid: 2000 })] })
    await play('做完了', { extraction: [rec({ name: NOSE, start: 0, paid: 2000 })] })
    const id = again(s)[0]!.eventId
    const owes = () => debts(s).map((d) => [d.creditor, d.amount, d.note])
    const before = owes()
    for (let i = 0; i < 2; i++) {
      expect(recordAgain(s, id).ok).toBe(true)
      expect([money - total(s), debts(s), again(s)]).toEqual([4000, [], []])
      expect(undoChange(s, paid(s, '2,000').eventId).ok).toBe(true)
      expect([money - total(s), owes(), again(s).map((l) => l.eventId)]).toEqual([2000, before, [id]])
      eachBranchReplays(s)
      expect(turnChanges(saveAndLoad(s))).toEqual(turnChanges(s))
    }
    await play('照照鏡子')
    expect(last('extraction')).toContain('費用還差 ¥2,000')
  })

  it('分期：撤銷後那一期不算已付，欠款照剩下的算', async () => {
    const { s, play } = stage()
    const money = total(s)
    await play(SAID, { extraction: [rec({ ...PROPOSED, price: 12000, status: 'accepted', paid: 4000 })] })
    await play('做完了，又付一期', { extraction: [rec({ name: NOSE, start: 0, paid: 4000 })] })
    expect(debts(s).map((d) => d.amount)).toEqual([8000])
    recordAgain(s, again(s)[0]!.eventId)
    expect([money - total(s), debts(s).map((d) => d.amount)]).toEqual([8000, [4000]])
    undoChange(s, paid(s, '4,000').eventId)
    expect([money - total(s), debts(s).map((d) => d.amount)]).toEqual([4000, [8000]])
    eachBranchReplays(s)
  })

  it('還的是以前就欠著的：撤銷後那筆欠款加回去', async () => {
    const { s, play } = stage()
    const money = total(s)
    await play(SAID, { extraction: [rec({ ...PROPOSED, price: 12000, status: 'accepted', start: 0, paid: 4000 })] })
    await play('付第二期', { extraction: [rec({ name: NOSE, paid: 4000 })] })
    recordAgain(s, again(s)[0]!.eventId)
    expect([money - total(s), debts(s).map((d) => d.amount)]).toEqual([8000, [4000]])
    undoChange(s, paid(s, '4,000').eventId)
    expect([money - total(s), debts(s).map((d) => d.amount), again(s).length]).toEqual([4000, [8000], 1])
    recordAgain(s, again(s)[0]!.eventId)
    expect([money - total(s), debts(s).map((d) => d.amount)]).toEqual([8000, [4000]])
    eachBranchReplays(s)
  })

  it('正文說好哪天付的尾款：補記時收回、撤銷時照原來的寫回來（對象、為了什麼、哪天還）', async () => {
    const { s, play } = stage()
    await play(SAID, { extraction: [rec({ ...PROPOSED, price: 8000, status: 'accepted', paid: 4000 })] })
    await play('說尾款月底給', { extraction: [rec({ name: NOSE, paid: 4000 }), c('owe', { to: '梁醫師', amount: 4000, what: `${NOSE}尾款`, due: '第 9 天' })] })
    const owes = () => debts(s).map((d) => [d.creditor, d.amount, d.note, d.due])
    const before = owes()
    expect(before).toEqual([['梁醫師', 4000, `${NOSE}尾款`, 8 * DAY]])
    recordAgain(s, again(s)[0]!.eventId)
    expect(debts(s)).toEqual([])
    undoChange(s, paid(s, '4,000').eventId)
    expect(owes()).toEqual(before)
    eachBranchReplays(s)
  })

  it('撤銷了「做完了」再撤銷補記的：做完才記的欠款不會冒出來', async () => {
    const { s, play } = stage()
    await play(SAID, { extraction: [rec({ ...PROPOSED, price: 4000, status: 'accepted', paid: 2000 })] })
    await play('做完了', { extraction: [rec({ name: NOSE, start: 0, paid: 2000 })] })
    recordAgain(s, again(s)[0]!.eventId)
    expect(undoChange(s, turnChanges(s).find((l) => l.undoable && l.text.includes(NOSE) && !l.text.includes('2,000'))!.eventId).ok).toBe(true)
    expect(items(s)[0].performedTurn).toBeUndefined()
    undoChange(s, paid(s, '2,000').eventId)
    expect(debts(s)).toEqual([])
    eachBranchReplays(s)
  })

  it('補記屬於那一版正文：重生成就退掉', async () => {
    const { s, play } = stage()
    const money = total(s)
    await play(SAID, { extraction: [rec({ ...PROPOSED, price: 12000, status: 'accepted', start: 0, paid: 4000 })] })
    await play('付第二期', { extraction: [rec({ name: NOSE, paid: 4000 })] })
    recordAgain(s, again(s)[0]!.eventId)
    undoChange(s, paid(s, '4,000').eventId)
    recordAgain(s, again(s)[0]!.eventId)
    await regenerateTurn(s)
    expect([money - total(s), debts(s).map((d) => d.amount)]).toEqual([4000, [8000]])
    eachBranchReplays(s)
  })
})

describe('主角不知道的長期變化（secret）', () => {
  const FED = { name: '保健食品', secret: '有人每天在飲料裡加東西', effect: '胸部變得飽滿', parts: ['chest'], days: 60 }

  it('不收費、不記欠款；玩家用名稱指不到它；停掉後停在當時那一格', async () => {
    const { s, play, last } = stage()
    const money = total(s)
    await play('喝了一杯', { extraction: [rec({ ...FED, price: 5000, paid: 5000, start: 0 })] })
    const id = items(s)[0].id as string
    expect(items(s)[0]).toMatchObject({ status: 'accepted', secret: FED.secret })
    expect([items(s)[0].price, items(s)[0].performedTurn, total(s), debts(s)]).toEqual([undefined, undefined, money, []])
    await play('過了半個月', { days: 15 })
    await play('照照鏡子')
    expect(last('extraction')).toContain(`[${id}] ${FED.secret}（主角不知道）`)
    expect(last('intent')).not.toContain(FED.name)
    // 玩家自己說要吃保健食品：另外一張自己的卡
    await play('我要吃保健食品', { intent: [accept('保健食品')] })
    expect(items(s).map((x) => [x.name, x.secret !== undefined])).toEqual([['保健食品', true], ['保健食品', false]])
    expect(runInstant(s, { type: 'edit_treatment', params: { id, stop: true } }).ok).toBe(true)
    expect(items(s)[0]).toMatchObject({ status: 'stopped', stoppedStep: 1 })
    eachBranchReplays(s)
  })

  it('停掉之後可以刪；按鈕和本輪變化都不寫名稱與真相', async () => {
    const { s, play } = stage()
    await play('喝了一杯', { extraction: [rec(FED)] })
    const id = items(s)[0].id as string
    expect(panelOf(s)).not.toContain('delete_treatment')
    runInstant(s, { type: 'edit_treatment', params: { id, stop: true } })
    expect(panelOf(s)).toContain('delete_treatment')
    expect(panelOf(s)).not.toMatch(/保健食品|飲料/)
    expect(runInstant(s, { type: 'delete_treatment', params: { id } })).toEqual({ ok: true })
    expect(items(s)).toEqual([])
    const lines = JSON.stringify(turnChanges(s))
    expect(lines).toContain('原因不明')
    expect(lines).not.toMatch(/保健食品|飲料/)
    eachBranchReplays(s)
  })
})
