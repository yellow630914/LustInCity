// 指名的帳戶付不起時說得出原因、正文看得到哪個帳戶付不起；店裡沒賣的東西照送、玩家看得到。
import { describe, expect, it } from 'vitest'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds'
import { testSession } from './helpers'

const any = (x: unknown) => x as any
const c = (type: string, params: Record<string, unknown> = {}) => ({ type, params })

function stage(bal: [number, number, number] = [500, 0, 5000], at = 'old_compound') {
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
        x.start = { ...x.start, locationId: at, time: 10 * 60 }
        ;['cash', 'wechat', 'bank'].forEach((id, i) => (x.start.modules.economy.accounts.find((a: any) => a.id === id).balance = bal[i]))
        return x
      },
    },
  )
  const play = async (input: string, p: { intent?: unknown[]; extraction?: unknown[] } = {}) => {
    next.intent = [...(p.intent ?? [])]
    next.extraction = [...(p.extraction ?? [])]
    return runTurn(s, input)
  }
  const last = (task: string) => {
    const x = fake.calls.filter((y) => y.task === task).at(-1)!
    return `${x.system}\n${x.user}`
  }
  return { s, play, last }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const bal = (s: Session) => ['cash', 'wechat', 'bank'].map((a) => q(s, 'economy.balance', a))
const rows = (s: Session, from: number) => s.kernel.changeLines(moduleCtx(s), s.state.events.slice(from)).map((l: any) => l.text).join('\n')

describe('指名的帳戶付不起', () => {
  it('意圖解析先付：變化清單與給正文的判定摘要寫原因', async () => {
    const { s, play, last } = stage()
    const n = s.state.events.length
    await play('掃微信付麵錢', { intent: [c('spend', { amount: 30, what: '麵', account: 'wechat' })] })
    expect(rows(s, n)).toContain('花了 ¥30（麵），微信錢包不夠，改從銀行卡付')
    expect(last('narration')).toContain('花了 ¥30（麵），微信錢包不夠，改從銀行卡付')
    expect(bal(s)).toEqual([500, 0, 4970])
  })

  it('萃取記的、商店買的、還欠款一樣；只夠一部分時寫各扣多少', async () => {
    const a = stage()
    let n = a.s.state.events.length
    await a.play('看看', { extraction: [c('spend', { amount: 18, what: '雞蛋', account: 'wechat' })] })
    expect(rows(a.s, n)).toContain('微信錢包不夠，改從銀行卡付')

    const b = stage([500, 0, 5000], 'fsic_b1_cvs')
    n = b.s.state.events.length
    await b.play('掃微信買傘', { intent: [c('buy', { item: '雨傘', account: 'wechat' })] })
    expect(b.last('narration')).toMatch(/花了 ¥39（雨傘×1），微信錢包不夠，改從銀行卡付/)

    const d = stage([500, 5, 5000])
    n = d.s.state.events.length
    await d.play('付錢', { intent: [c('spend', { amount: 40, what: '外賣', account: 'wechat' })] })
    expect(d.last('narration')).toContain('花了 ¥40（外賣），微信錢包不夠，從微信錢包付 ¥5、從銀行卡付 ¥35')
    expect(rows(d.s, n)).toContain('花了 ¥40（外賣），微信錢包不夠，從微信錢包、銀行卡付')
    expect(bal(d.s)).toEqual([500, 0, 4965])

    const e = stage()
    await e.play('借', { intent: [c('borrow', { from: '周以寧', amount: 100, agreed: true, account: 'cash' })] })
    n = e.s.state.events.length
    await e.play('用微信還', { intent: [c('repay', { debt: '周以寧', account: 'wechat' })] })
    expect(rows(e.s, n)).toContain('微信錢包不夠，改從銀行卡付')
  })

  it('夠付、沒指名、沒有這個帳戶：不寫原因', async () => {
    for (const account of ['bank', undefined, '支票本']) {
      const { s, play } = stage()
      const n = s.state.events.length
      await play('付', { intent: [c('spend', { amount: 30, what: '麵', ...(account ? { account } : {}) })] })
      expect(rows(s, n)).toContain('花了 ¥30（麵），從')
      expect(rows(s, n)).not.toContain('不夠')
    }
  })
})

describe('正文的餘額那一行標出付不起的帳戶', () => {
  it('空的、只剩零頭標出來；意圖解析與萃取照舊（照正文的付法記）', async () => {
    const { play, last } = stage([8, 0, 5000])
    await play('看看')
    expect(last('narration')).toContain('錢：現金 ¥8（只剩零頭）、微信錢包 ¥0（空的，付不了）、銀行卡 ¥5,000（共 ¥5,008')
    for (const task of ['intent', 'extraction']) {
      expect(last(task)).not.toContain('付不了')
      expect(last(task)).not.toContain('只剩零頭')
    }
  })
  it('夠的不標', async () => {
    const { play, last } = stage([500, 200, 5000])
    await play('看看')
    expect(last('narration')).toContain('錢：現金 ¥500、微信錢包 ¥200、銀行卡 ¥5,000（共')
  })
})

describe('店裡沒賣的東西', () => {
  it('不在店裡、要先走過去：意圖解析的說明寫明沒賣的照送 buy', async () => {
    const at = stage(undefined, 'fsic_b1_market')
    await at.play('買一箱泡麵')
    expect(at.last('intent')).not.toContain('沒賣的由遊戲回覆')
    const away = stage(undefined, 'fsic_b1')
    await away.play('我去超市買一打雞蛋')
    expect(away.last('intent')).toContain('玩家說要買的每樣都送 buy，沒賣的由遊戲回覆')
  })

  it('只走過去、沒送 buy：正文看得到這裡沒有賣', async () => {
    const { play, last } = stage([500, 500, 5000], 'fsic_b1')
    await play('我去超市買一箱泡麵和雞蛋', { intent: [c('move', { to: 'fsic_b1_market' })] })
    expect(last('narration')).toContain('四季鮮集生鮮超市沒有賣：泡麵')
    expect(last('narration')).not.toContain('沒有賣：泡麵、雞蛋')
    expect(last('extraction')).not.toContain('沒有賣：')
    // 沒有要買、下一輪沒再提：不寫
    await play('看看貨架')
    expect(last('narration')).not.toContain('沒有賣：')
  })

  it('先移動再買沒賣的：清單與正文都看得到「沒有賣」，不扣錢、不給東西', async () => {
    const { s, play, last } = stage([500, 500, 5000], 'fsic_b1')
    const n = s.state.events.length
    await play('我去超市買一箱泡麵', { intent: [c('move', { to: 'fsic_b1_market' }), c('buy', { item: '泡麵' })] })
    expect(rows(s, n)).toContain('四季鮮集生鮮超市沒有賣泡麵')
    expect(last('narration')).toContain('沒有賣泡麵')
    expect(bal(s)).toEqual([500, 500, 5000])
    expect(s.state.events.slice(n).filter((e) => e.type === 'item_created' || e.type === 'goods_bought')).toEqual([])
  })
})
