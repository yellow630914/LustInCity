// 帳戶由 AI 照正文選（使用者決定 2026-12-24）：收錢必填（可以填「沒說」）、付錢必填、薪水寫明入哪（AI-115）。
import { describe, expect, it } from 'vitest'
import { availablePanels } from '../src/pipeline/panels'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds'
import { testSession } from './helpers'

const any = (x: unknown) => x as any
const c = (type: string, params: Record<string, unknown> = {}) => ({ type, params })

function stage(at = 'old_compound') {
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
        const set = (id: string, n: number) => (x.start.modules.economy.accounts.find((a: any) => a.id === id).balance = n)
        set('cash', 100)
        set('wechat', 1000)
        set('bank', 5000)
        return x
      },
    },
  )
  const play = async (input: string, p: { intent?: unknown[]; extraction?: unknown[]; commands?: unknown[] } = {}) => {
    next.intent = [...(p.intent ?? [])]
    next.extraction = [...(p.extraction ?? [])]
    return runTurn(s, input, p.commands ? { commands: any(p.commands) } : undefined)
  }
  const last = (task: string) => {
    const x = fake.calls.filter((y) => y.task === task).at(-1)!
    return `${x.system}\n${x.user}`
  }
  return { s, play, last }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const bal = (s: Session) => ['cash', 'wechat', 'bank'].map((a) => q(s, 'economy.balance', a))
const facts = (s: Session, from: number) => s.kernel.changeLines(moduleCtx(s), s.state.events.slice(from)).map((l: any) => l.text).join('\n')
const sys = (s: Session, type: string, params: Record<string, unknown>) => resolveCommands(s, [any({ id: `sys.${type}.${s.state.nextSeq}`, type, params, source: 'system', tier: 2 })], { ambient: false })
const recent = (s: Session) => any(availablePanels(s)).find((p: any) => p.id === 'economy.finance').sections.find((x: any) => x.title === '最近收支').rows

describe('收錢：帳戶必填，可以填「沒說」', () => {
  it('提示詞列出「沒說」', async () => {
    const { play, last } = stage()
    await play('看看')
    expect(last('intent')).toContain('帳戶 id 或「沒說」')
    expect(last('extraction')).toContain('收錢沒寫怎麼給的填「沒說」')
  })

  it('沒說、漏填、寫了沒有的帳戶：照預設入帳、標出來；寫明的不標', async () => {
    for (const account of ['沒說', undefined, '支票本']) {
      const { s, play } = stage()
      const n = s.state.events.length
      await play('看看', { extraction: [c('earn', { amount: 200, what: '紅包', ...(account ? { account } : {}) })] })
      expect(facts(s, n)).toMatch(/收入 ¥200（紅包），入[^\n（]+（正文沒說，可以改）/)
      expect(bal(s).reduce((a: number, b: number) => a + b)).toBe(6300)
    }
    const { s, play } = stage()
    const n = s.state.events.length
    await play('看看', { extraction: [c('earn', { amount: 200, what: '紅包', account: 'cash' })] })
    expect(facts(s, n)).toContain('收入 ¥200（紅包），入現金')
    expect(facts(s, n)).not.toContain('正文沒說')
    expect(bal(s)).toEqual([300, 1000, 5000])
  })

  it('系統記的不標', () => {
    const { s } = stage()
    const n = s.state.events.length
    sys(s, 'earn', { amount: 7, what: '退款' })
    expect(facts(s, n)).not.toContain('正文沒說')
    expect(bal(s)).toEqual([107, 1000, 5000])
  })

  it('帳務面板可以改帳戶；改過就收起來，撤銷改帳戶按鈕回來', async () => {
    const { s, play } = stage()
    await play('看看', { extraction: [c('earn', { amount: 200, what: '紅包', account: '沒說' })] })
    const [row] = recent(s)
    expect(row.sub).toContain('沒說怎麼給')
    const button = row.buttons[0]
    expect(button).toMatchObject({ label: '改帳戶', command: { type: 'transfer' } })
    const before = bal(s)
    const from = button.command.params.from
    const to = button.ask.options.find((o: string) => o === '銀行卡') ?? button.ask.options[0]
    await play('', { commands: [c('transfer', { ...button.command.params, [button.ask.param]: to })] })
    const after = bal(s)
    expect(after.reduce((a: number, b: number) => a + b)).toBe(before.reduce((a: number, b: number) => a + b))
    expect(after[['cash', 'wechat', 'bank'].indexOf(from)]).toBe(before[['cash', 'wechat', 'bank'].indexOf(from)] - 200)
    // 改帳戶的按鈕收起來了；剩下的是改資料的「退掉這一筆」
    expect(recent(s).flatMap((r: any) => r.buttons ?? []).filter((b: any) => !b.instant)).toEqual([])
  })

  it('借錢：AI 沒說入現金並標出來；介面借的不標', async () => {
    const { s, play } = stage()
    let n = s.state.events.length
    await play('跟周以寧借五百', { intent: [c('borrow', { from: '周以寧', amount: 500, agreed: true, account: '沒說' })] })
    expect(facts(s, n)).toContain('借了 ¥500（入現金，正文沒說，可以改）')
    n = s.state.events.length
    await play('', { commands: [c('borrow', { from: '周以寧', amount: 300, agreed: true })] })
    expect(facts(s, n)).toContain('借了 ¥300（入現金）')
    expect(facts(s, n)).not.toContain('正文沒說')
  })
})

describe('付錢：AI 選帳戶，引擎只做結構保底', () => {
  it('提示詞要求一定要填', async () => {
    const { play, last } = stage()
    await play('看看')
    expect(last('intent')).toContain('必填')
    expect(last('extraction')).toContain('account 一定要填')
  })

  it('照它選的扣；沒有這個帳戶、漏填照順序付；不夠的從別的帳戶補、只扣一次', async () => {
    const run = async (account: string | undefined, amount: number) => {
      const { s, play } = stage()
      const n = s.state.events.length
      await play('付錢', { intent: [c('spend', { amount, what: '買菜', ...(account ? { account } : {}) })] })
      return { after: bal(s), text: facts(s, n) }
    }
    expect((await run('cash', 30)).after).toEqual([70, 1000, 5000])
    expect((await run('bank', 30)).after).toEqual([100, 1000, 4970])
    const unknown = await run('信用卡', 30)
    expect(unknown.after.reduce((a: number, b: number) => a + b)).toBe(6070)
    expect(unknown.text).toContain('花了 ¥30（買菜）')
    expect((await run(undefined, 30)).after.reduce((a: number, b: number) => a + b)).toBe(6070)
    const short = await run('cash', 300)
    expect(short.after[0]).toBe(0)
    expect(short.after.reduce((a: number, b: number) => a + b)).toBe(5800)
    expect(short.text).toMatch(/花了 ¥300（買菜），現金不夠，從現金/)
  })
})

describe('AI-115：薪水寫明入哪個帳戶', () => {
  it('發薪、預支都寫「入銀行卡」', () => {
    const { s } = stage()
    const n = s.state.events.length
    sys(s, 'accrue_wage', { ref: 'x', name: '兼職店員', amount: 300, from: s.state.time })
    resolveCommands(s, [any({ id: 'a1', type: 'advance_wage', params: { amount: 100 }, source: 'intent', tier: 2 })], { ambient: false })
    sys(s, 'settle_wage', { ref: 'x' })
    const text = facts(s, n)
    expect(text).toContain('預支薪水：兼職店員 ¥100，入銀行卡')
    expect(text).toContain('發薪：兼職店員 ¥200，入銀行卡')
    expect(bal(s)).toEqual([100, 1000, 5300])
  })

  it('離職時玩家說轉微信就入微信；沒說入銀行卡', async () => {
    for (const [account, expected] of [['wechat', [100, 1300, 5000]], [undefined, [100, 1000, 5300]]] as const) {
      const { s, play } = stage()
      await play('看看', { extraction: [c('note_job', { place: 'old_compound', name: '轉角咖啡', title: '店員', pay: 18, per: 'hour', when: 'month', hours: 6 })] })
      const offer = any(s.state.modules).occupation.own[0]
      await play('', { commands: [c('take_job', { job: offer.id })] })
      sys(s, 'accrue_wage', { ref: offer.id, name: '轉角咖啡店員', amount: 300, from: s.state.time })
      const n = s.state.events.length
      await play('我做到今天', { intent: [c('quit_job', { job: offer.id, ...(account ? { account } : {}) })] })
      if (s.state.pending.length) await play('', { commands: [] })
      for (const p of [...s.state.pending]) await runTurn(s, '', { confirm: [{ id: p.id, ok: true }] } as any)
      expect(facts(s, n)).toContain(account ? '發薪：轉角咖啡店員 ¥300，入微信錢包' : '發薪：轉角咖啡店員 ¥300，入銀行卡')
      expect(bal(s)).toEqual(expected)
    }
  })
})
