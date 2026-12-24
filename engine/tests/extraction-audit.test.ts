// 覆盤（ADR 0069；INV-133）：萃取記好之後，背景的 AI 對一次正文與清單，只提醒「可能沒記到」，玩家按了才補記。
// 不改狀態、不擋下一輪、失敗不顯示、重播不呼叫 AI；預設關。

import { describe, expect, it } from 'vitest'
import type { ChatRequest } from '../src/ai/types'
import type { GameModule } from '../src/kernel/types'
import { AUDIT_MAX, auditTurn } from '../src/pipeline/audit'
import { recordAgain, turnChanges, undoChange } from '../src/pipeline/changes'
import { reextractTurn, regenerateTurn, runTurn } from '../src/pipeline/turn'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const ID = 'test.till'
const NAR = '阿海把帳本闔上，說：「上次的事就算了。」主角點點頭，把四百塊塞進他手裡，又答應週六去幫他顧攤。'

/** 錢與約定：pay 小錢（說過同金額的不再記）；promise 是重大決定（標題認同一件） */
const till: GameModule = any({
  id: ID,
  name: '帳（測試）',
  tier: 'common',
  initState: () => ({ paid: [], promised: [] }),
  events: {
    paid: { reduce: (st: any, e: any) => void st.modules[ID].paid.push(e.payload.amount), summary: (e: any) => `付了 ${e.payload.amount}`, undo: (ctx: any) => void ctx.emit('unpaid') },
    unpaid: { reduce: (st: any) => void st.modules[ID].paid.pop() },
    promised: { reduce: (st: any, e: any) => void st.modules[ID].promised.push(e.payload.what), summary: (e: any) => `答應了${e.payload.what}` },
  },
  commands: [
    {
      type: 'pay',
      tier: 1,
      label: '付錢',
      description: '主角付錢，很長的說明',
      sources: ['intent', 'extraction'],
      params: { amount: '多少（元）' },
      validate: (ctx: any, c: any) =>
        !(Number(c.params.amount) > 0)
          ? { ok: false, severity: 'reject', reason: '沒寫多少' }
          : !c.again && ctx.state.modules[ID].paid.includes(Number(c.params.amount))
            ? { ok: false, severity: 'reject', reason: '看起來是之前就記過的那一筆，沒有再記', data: { same: true } }
            : { ok: true },
      resolve: (ctx: any, c: any, out: any) => void out.facts.push(ctx.emit('paid', { amount: Number(c.params.amount) }).summary),
    },
    {
      type: 'promise',
      tier: 1,
      label: '答應',
      description: '主角答應一件事',
      sources: ['intent', 'extraction'],
      unlisted: ['extraction'],
      params: { what: '什麼事' },
      confirm: (_ctx: any, c: any) => ({ title: `答應${c.params.what}`, summary: '' }),
      resolve: (ctx: any, c: any, out: any) => void out.facts.push(ctx.emit('promised', { what: c.params.what }).summary),
    },
  ],
  contributes: { standing: () => [{ id: 'd1', what: '欠款', who: '老周', amount: '¥300' }] },
})

const PAID = { quote: '把四百塊塞進他手裡', what: '付給阿海四百', command: { type: 'pay', params: { amount: 400 } } }
const STALL = { quote: '又答應週六去幫他顧攤', what: '週六幫阿海顧攤', command: { type: 'promise', params: { what: '週六顧攤' } } }

function stage(missed: unknown, { on = true, extraction = [] as object[], intent = [] as object[] } = {}) {
  const next = { missed }
  const { session: s, fake } = testSession(
    {
      intent: JSON.stringify({ commands: intent }),
      narration: NAR,
      extraction: (r: ChatRequest) => {
        if (!r.user.includes('可能漏掉的')) return JSON.stringify({ narrativeLine: '和阿海把事情說開', commands: extraction })
        if (next.missed instanceof Error) throw next.missed
        return typeof next.missed === 'string' ? next.missed : JSON.stringify({ missed: next.missed })
      },
    },
    [till],
  )
  if (on) s.ai.config.extractionAudit = true
  const audits = () => fake.calls.filter((r) => r.task === 'extraction' && r.user.includes('可能漏掉的'))
  const missedLines = () => turnChanges(s).filter((l) => l.kind === 'missed')
  return { s, fake, next, audits, missedLines, st: () => any(s.state.modules[ID]) }
}

describe('只提醒', () => {
  it('列成「可能沒記到」，附原句；狀態與紀要不變', async () => {
    const x = stage([PAID, STALL])
    await runTurn(x.s, '把事情說開')
    const before = structuredClone({ m: x.s.state.modules, r: x.s.state.records, t: x.s.state.time })
    const r = await auditTurn(x.s)
    expect(r.items).toHaveLength(2)
    expect({ m: x.s.state.modules, r: x.s.state.records, t: x.s.state.time }).toEqual(before)
    expect(x.missedLines()).toMatchObject([
      { text: '可能沒記到：付給阿海四百', quote: '把四百塊塞進他手裡', again: true, undoable: false },
      { text: '可能沒記到：週六幫阿海顧攤', again: true },
    ])
    expect(x.missedLines().every((l) => l.notice === undefined)).toBe(true)
    eachBranchReplays(x.s)
  })

  it('玩家按補記才記：那一行換成真的記錄，可以撤銷；不通知；存讀檔與重播不呼叫 AI', async () => {
    const x = stage([PAID, STALL])
    await runTurn(x.s, '把事情說開')
    await auditTurn(x.s)
    const calls = x.fake.calls.length
    for (const l of x.missedLines()) expect(recordAgain(x.s, l.eventId).ok).toBe(true)
    expect(x.st()).toEqual({ paid: [400], promised: ['週六顧攤'] })
    expect(x.missedLines()).toEqual([])
    expect(turnChanges(x.s).some((l) => l.notice)).toBe(false)
    expect(x.s.state.records.at(-1)!.facts).toEqual(expect.arrayContaining(['付了 400', '答應了週六顧攤']))
    const paid = turnChanges(x.s).find((l) => l.text === '付了 400')!
    expect(paid.undoable).toBe(true)
    expect(undoChange(x.s, paid.eventId).ok).toBe(true)
    expect(x.st().paid).toEqual([])
    // 撤銷了補記的：提醒回來，可以再補記
    expect(x.missedLines()).toMatchObject([{ text: '可能沒記到：付給阿海四百', again: true }])
    expect(recordAgain(x.s, x.missedLines()[0]!.eventId).ok).toBe(true)
    expect([x.st().paid, x.missedLines()]).toEqual([[400], []])
    eachBranchReplays(x.s)
    expect(turnChanges(saveAndLoad(x.s))).toEqual(turnChanges(x.s))
    expect(x.fake.calls).toHaveLength(calls)
  })

  it('下一輪開始後不能補記舊的', async () => {
    const x = stage([PAID])
    await runTurn(x.s, '把事情說開')
    await auditTurn(x.s)
    const id = x.missedLines()[0]!.eventId
    await runTurn(x.s, '走吧')
    const no = recordAgain(x.s, id)
    expect(no.ok).toBe(false)
    expect(no.reason).toContain('只能補記最新一輪的')
    expect(turnChanges(x.s, 1).find((l) => l.kind === 'missed')).not.toHaveProperty('again')
  })
})

describe('程式的結構檢查', () => {
  it('原句不在正文裡的丟掉；標點與引號不一樣的算同一句', async () => {
    const x = stage([{ ...PAID, quote: '主角掏出一千塊' }, { ...STALL, quote: '「主角點點頭， 把四百塊塞進他手裡」' }, { what: '沒有原句' }, '看不懂', { quote: '阿海' }])
    await runTurn(x.s, '把事情說開')
    const r = await auditTurn(x.s)
    expect(r.items.map((i) => i.text)).toEqual([STALL.what])
    expect(r.dropped).toBe(4)
  })

  it('已經記過的不提醒：萃取送過、玩家自己做過、模組比出來是同一筆、同一個決定', async () => {
    const pay = { type: 'pay', params: { amount: 400 } }
    const promise = { type: 'promise', params: { what: '週六顧攤' } }
    for (const from of [{ extraction: [pay, promise] }, { intent: [pay, promise] }]) {
      const x = stage([PAID, { ...PAID, command: { type: 'pay', params: { amount: '400' } } }, STALL], from)
      await runTurn(x.s, '把事情說開')
      expect(x.st()).toEqual({ paid: [400], promised: ['週六顧攤'] })
      expect((await auditTurn(x.s)).items).toEqual([])
      expect(x.missedLines()).toEqual([])
    }
  })

  it('指令不認得、萃取不能用、照正文同步的時空：只提醒，沒有補記；現在做不到的也是', async () => {
    const of = (type: string, params = {}) => ({ ...PAID, what: type, command: { type, params } })
    const x = stage([of('fly'), of('move', { to: 'x' }), of('arrive', { to: 'x' }), of('pay', { amount: 0 })])
    await runTurn(x.s, '把事情說開')
    await auditTurn(x.s)
    expect(x.missedLines().map((l) => [l.text, l.again])).toEqual([['可能沒記到：fly', undefined], ['可能沒記到：move', undefined], ['可能沒記到：arrive', undefined], ['可能沒記到：pay', undefined]])
    expect(recordAgain(x.s, x.missedLines()[0]!.eventId).ok).toBe(false)
  })

  it('最多幾件、文字有上限', async () => {
    const x = stage(Array.from({ length: 9 }, (_, i) => ({ ...PAID, what: `第 ${i} 件${'很長'.repeat(200)}`, command: { type: 'pay', params: { amount: i + 1 } } })))
    await runTurn(x.s, '把事情說開')
    await auditTurn(x.s)
    expect(x.missedLines()).toHaveLength(AUDIT_MAX)
    for (const l of x.missedLines()) expect(l.text.length).toBeLessThan(80)
  })
})

describe('玩家撤銷掉的', () => {
  it('放在「看過、沒有記的」，不在「這一輪記好的」；同一個指令不再提醒', async () => {
    const x = stage([PAID], { extraction: [{ type: 'pay', params: { amount: 400 } }] })
    await runTurn(x.s, '把事情說開')
    undoChange(x.s, turnChanges(x.s).find((l) => l.text === '付了 400')!.eventId)
    expect((await auditTurn(x.s)).items).toEqual([])
    const [did, refused] = x.audits()[0]!.user.split('看過、沒有記的】')
    expect(did).not.toContain('付了 400')
    expect(refused).toContain('付了 400')
  })
})

describe('什麼時候跑', () => {
  it('預設關：不送請求；一輪只覆盤一次；沒記到的那一輪不覆盤', async () => {
    const off = stage([PAID], { on: false })
    await runTurn(off.s, '嗯')
    expect((await auditTurn(off.s)).source).toBe('none')
    expect(off.audits()).toHaveLength(0)
    const x = stage([PAID])
    expect((await auditTurn(x.s)).source).toBe('none')
    await runTurn(x.s, '嗯')
    await auditTurn(x.s)
    await auditTurn(x.s)
    expect(x.audits()).toHaveLength(1)
  })

  it('不擋下一輪：還沒看完就開始下一輪，停下、丟掉；下一輪的覆盤照常', async () => {
    const x = stage([PAID])
    await runTurn(x.s, '嗯')
    // 永遠不回應的服務
    const chat = x.s.ai.chat.bind(x.s.ai)
    x.s.ai.chat = () => new Promise(() => {})
    const waiting = auditTurn(x.s)
    x.s.ai.chat = chat
    await runTurn(x.s, '走吧')
    expect((await waiting).items).toEqual([])
    expect(turnChanges(x.s, 1).some((l) => l.kind === 'missed')).toBe(false)
    expect((await auditTurn(x.s)).items).toHaveLength(1)
    eachBranchReplays(x.s)
  })

  it('失敗、不是 JSON：不丟錯、不顯示，原文在除錯紀錄', async () => {
    for (const bad of [new Error('連不上'), '我覺得都記到了。']) {
      const x = stage(bad)
      await runTurn(x.s, '嗯')
      const r = await auditTurn(x.s)
      expect(r.items).toEqual([])
      expect(r.errors).toHaveLength(1)
      expect(x.missedLines()).toEqual([])
    }
  })

  it('屬於這一版正文：重生成、再記一次之後不留，再覆盤一次', async () => {
    const x = stage([PAID])
    await runTurn(x.s, '嗯')
    await auditTurn(x.s)
    await reextractTurn(x.s)
    expect(x.missedLines()).toEqual([])
    await auditTurn(x.s)
    expect(x.missedLines()).toHaveLength(1)
    await regenerateTurn(x.s)
    expect(x.missedLines()).toEqual([])
    eachBranchReplays(x.s)
  })
})

describe('輸入要短', () => {
  it('只有正文、玩家的話、清單、指令的簡表；沒有狀態、世界、記憶與萃取的說明', async () => {
    const x = stage([], { intent: [{ type: 'pay', params: { amount: 50 } }] })
    await runTurn(x.s, '先付五十')
    await auditTurn(x.s)
    const { system, user } = x.audits()[0]!
    expect(user).toContain('- pay：付了 50')
    expect(user).toContain('〔d1〕欠款｜老周｜¥300')
    expect(user).toContain('先付五十')
    expect(user).toContain(NAR.slice(0, 12))
    // 簡表：名稱與參數，不列的也在內，時空同步的不在
    expect(user).toContain('- pay：付錢（amount）')
    expect(user).toContain('- promise：答應（what）')
    expect(user).not.toContain('很長的說明')
    expect(user).not.toMatch(/- (arrive|advance_time)：/)
    for (const t of ['【狀態】', '【世界】', '【在場人物】', 'narrativeLine', 'npcNotes']) expect(system + user).not.toContain(t)
    const whole = x.fake.calls.find((r) => r.task === 'extraction')!
    expect(system.length + user.length).toBeLessThan((whole.system.length + whole.user.length) / 2)
  })
})
