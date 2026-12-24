// 遊戲知道的資料要給 AI（AI-112 薪水、AI-113 商品一份是多少、AI-114 最近入帳）。
import { describe, expect, it } from 'vitest'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds'
import { testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60
const c = (type: string, params: Record<string, unknown> = {}) => ({ type, params })

function stage(at: string) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她看了看。',
      extraction: () => JSON.stringify({ narrativeLine: '看了看', facts: [], commands: next.extraction.splice(0) }),
      summarization: '{"parts":[]}',
      crowd: '{"lines":[]}',
    },
    lustincity.modules as any,
    {
      world: (w) => {
        const x = structuredClone(any(w))
        x.start = { ...x.start, locationId: at, time: 19 * 60 }
        x.start.modules.economy.accounts.find((a: any) => a.id === 'bank').balance = 100000
        return x
      },
    },
  )
  const play = async (input: string, p: { intent?: unknown[]; extraction?: unknown[]; commands?: unknown[] } = {}) => {
    next.intent = [...(p.intent ?? [])]
    next.extraction = [...(p.extraction ?? [])]
    return runTurn(s, input, p.commands ? { commands: any(p.commands) } : undefined)
  }
  const ui = (...commands: { type: string; params?: Record<string, unknown> }[]) => runTurn(s, '', { commands })
  const last = (task: string) => {
    const x = fake.calls.filter((y) => y.task === task).at(-1)!
    return `${x.system}\n${x.user}`
  }
  return { s, play, ui, last }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const sys = (s: Session, type: string, params: Record<string, unknown>) => resolveCommands(s, [any({ id: `sys.${type}.${s.state.nextSeq}`, type, params, source: 'system', tier: 2 })], { ambient: false })

const EGG = '雞蛋 ¥18（一盒十顆）'

describe('AI-113：商品一份是多少給 AI', () => {
  it('在店裡：意圖解析與正文的清單都帶說明', async () => {
    const { play, last } = stage('fsic_b1_market')
    await play('看看')
    expect(last('intent')).toContain(EGG)
    expect(last('narration')).toContain(EGG)
  })

  it('還沒走到那家店：話裡提到名字的商品照樣給意圖解析；沒提到的不列', async () => {
    const { play, last } = stage('fsic_1f')
    await play('看看')
    expect(last('intent')).not.toContain('一盒十顆')
    expect(last('intent')).not.toContain('別處的店')
    await play('我去超市買一打雞蛋')
    expect(last('intent')).toContain(`別處的店：四季鮮集生鮮超市——${EGG}`)
    // 那家店整份給（只列一樣，AI 會以為別樣沒賣而自己編）；沒提到的店不列
    expect(last('intent')).toContain('鮮牛奶 ¥15（一盒冷藏鮮奶）')
    expect(last('intent')).not.toContain('安和藥妝店——')
    await play('面膜買五片')
    expect(last('intent')).toContain('面膜 ¥79（一盒五片）')
  })

  it('故事裡新記下的商品一樣有；說明太長會截短', async () => {
    const { s, play, last } = stage('old_compound')
    const long = '一袋六個，' + '很'.repeat(60)
    await play('', { commands: [c('open_shop', { place: 'old_compound' })], extraction: [c('stock_goods', { name: '鮮肉包', price: 12, kind: '消耗品', description: long })] })
    await play('看看')
    const about = `鮮肉包 ¥12（一袋六個，${'很'.repeat(25)}…）`
    expect(last('intent')).toContain(about)
    expect(last('narration')).toContain(about)
    sys(s, 'move', { to: 'fsic_1f' })
    await play('回去買六個鮮肉包')
    expect(last('intent')).toContain(about)
  })

  it('買完之後，萃取與下一輪看得到一份是多少', async () => {
    const { s, ui, play, last } = stage('fsic_b1_market')
    await play('買雞蛋', { intent: [c('buy', { item: '雞蛋', quantity: 2 })] })
    expect(last('extraction')).toContain('雞蛋×2（¥36）：錢已扣，東西已經給主角（一份＝一盒十顆）')
    expect(q(s, 'economy.balance')).toBeGreaterThan(0)
    await ui(c('wait', { minutes: 10 }))
  })
})

describe('AI-114：最近入帳', () => {
  it('正文看得到進帳的金額與帳戶；薪水不會被後來的小錢擠掉；意圖解析與萃取不列', async () => {
    const { s, play, last } = stage('old_compound')
    await play('看看')
    expect(last('narration')).not.toContain('最近入帳')
    sys(s, 'accrue_wage', { ref: 'x', name: '助理', amount: 5270, from: s.state.time })
    sys(s, 'settle_wage', { ref: 'x' })
    await play('看看')
    expect(last('narration')).toMatch(/最近入帳：[^\n]*助理薪水 ¥5,270，入銀行卡/)
    expect(last('intent')).not.toContain('最近入帳')
    expect(last('extraction')).not.toContain('最近入帳')
    for (let i = 1; i <= 4; i++) sys(s, 'earn', { amount: i, what: `小錢${i}`, account: 'cash' })
    sys(s, 'accrue_wage', { ref: 'x', name: '助理', amount: 600, from: s.state.time })
    await play('看看')
    const line = last('narration').split('\n').find((l) => l.startsWith('最近入帳'))!
    expect(line).toContain('助理薪水 ¥5,270')
    expect(line).toContain('小錢4 ¥4，入現金')
    expect(line).not.toContain('小錢1')
    expect(last('narration').indexOf('最近入帳')).toBeLessThan(last('narration').indexOf('待發薪水'))
    s.state.time += 40 * DAY
    await play('看看')
    expect(last('narration')).not.toContain('小錢4')
  })
})

describe('AI-112：還沒到職時看得到薪水', () => {
  const XQ = 'org_xingqiao'
  const PAY = /時薪 ¥(\d+)，每月 28 日發/

  it('在那裡問、拿到邀約、簽約確認與通知都是同一個數字，也是之後實際發的', async () => {
    const { s, play, ui, last } = stage('fsic_15f_studio')
    await play('問問看薪水')
    const asked = last('narration').match(new RegExp(`在招人：助理（${PAY.source}）`))
    expect(asked).toBeTruthy()
    const hourly = Number(asked![1])
    await ui(c('apply_job', { org: XQ }))
    await play('薪水多少')
    expect(last('narration')).toMatch(new RegExp(`邀約（等主角回覆）[^\\n]*薪水：時薪 ¥${hourly}，每月 28 日發`))
    const offer = q(s, 'contract.offers').find((o: any) => o.party === XQ)
    const asking = await ui(c('sign_contract', { offer: offer.id }))
    const card = asking.pending[0] ?? s.state.pending[0]
    if (card) {
      expect(JSON.stringify(card)).toContain(`時薪 ¥${hourly}`)
      await ui(c('answer', { requestId: card.id, answer: 'confirm' }))
    }
    expect(q(s, 'organization.memberOf', XQ)).toBeTruthy()
    expect(q(s, 'occupation.rates', XQ).hourly).toBe(hourly)
  })

  it('照玩家的話直接簽的通知寫上薪水', async () => {
    const { s, play, ui } = stage('fsic_15f_studio')
    await ui(c('apply_job', { org: XQ }))
    const offer = q(s, 'contract.offers').find((o: any) => o.party === XQ)
    await play('我簽', { intent: [c('sign_contract', { offer: offer.id })] })
    const lines = any(s.kernel).changeLines(moduleCtx(s), s.state.events) as { notice?: string }[]
    expect(lines.map((l) => l.notice).filter(Boolean).join()).toMatch(PAY)
  })

  it('分成的職位：邀約寫流水，分成看合約條文', () => {
    const { s } = stage('fsic_15f_studio')
    const pay = q(s, 'occupation.offerPay', { key: XQ, occupation: 'streamer', contract: true })
    expect(pay).toMatch(/^每小時流水約 ¥[\d,]+$/)
    expect(q(s, 'occupation.offerPay', { key: XQ, occupation: 'streamer' })).toContain('主角拿')
    expect(q(s, 'occupation.offerPay', { key: XQ, occupation: '沒有這個' })).toBeNull()
  })
})
