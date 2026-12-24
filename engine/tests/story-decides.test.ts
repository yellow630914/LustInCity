// 正文替主角做的重大決定：寫了就照記，用通知告訴玩家（ADR 0068；INV-7、INV-131）。
// 這裡測核心的規則：誰能決定、同一件事只記一次、通知、給 AI 的說明。各模組的（簽約、借錢、療程……）在各自的測試。
//
// 重複有三種情形，每一種都要對：同一輪又寫一次（不記）、下一輪回顧（不記）、同一輪真的有兩件不同的（都記）。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import type { Command } from '../src/core/types'
import type { ConfirmationDraft, GameModule } from '../src/kernel/types'
import { answerCommand, recordAgain, turnChanges, undoChange } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import type { Session } from '../src/pipeline/session'
import { reextractTurn, regenerateTurn, rewindTurn, runTurn } from '../src/pipeline/turn'
import { defaultPromptSet } from '../src/prompts/defaults'
import { loadPromptSet } from '../src/prompts/promptset'
import { energyFixture, type EnergyFixtureState } from '../src/testing/fixtures'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const NAR = '他把東西往桌上一放，等著主角開口。'.repeat(4)
const NONE = '{"commands":[]}'
const ID = 'test.deals'

interface Deals {
  owed: Record<string, number>
  jobs: string[]
  closed: string[]
  /** 盤店用的錢；沒有寫就是沒有錢 */
  fund?: number
  shops?: string[]
  /** 系統替主角繳的規費，與每一筆的收據 */
  fees?: number[]
  slips?: number
}

/**
 * 測試用的模組：
 * - lend：向誰借多少（重大決定；標題就是「哪一個決定」）；可以撤銷。借多少看 coins，不夠是合理性的拒絕
 * - quit_shop：辭職（重大決定），resolve 裡接著送 close_tab（結清，也是重大決定，只限系統）
 * - buy_shop：盤下一家店（重大決定），錢夠不夠在 resolve 才知道：不夠時寫 shop_short（failed，這個決定沒有做成）
 * - renew：辦展延，resolve 接著送 fee（繳規費，只限系統）；回頭提到的（seen）由 fee 自己比出來、不扣，可以補記；繳了再留一張收據（slip）
 * - 借到錢之後債主會再逼主角一次（訂閱送 press，重大決定，只限系統）：系統施壓，不能自己成立
 */
const deals: GameModule = any({
  id: ID,
  name: '往來（測試）',
  tier: 'common',
  initState: (): Deals => ({ owed: {}, jobs: ['店裡'], closed: [] }),
  events: {
    lent: {
      reduce: (st: any, e: any) => void (st.modules[ID].owed[e.payload.from] = (st.modules[ID].owed[e.payload.from] ?? 0) + e.payload.amount),
      summary: (e: any) => `向${e.payload.from}借了 ${e.payload.amount}`,
      undo: (ctx: any, e: any) => void ctx.emit('lent_back', e.payload),
    },
    lent_back: { reduce: (st: any, e: any) => void (st.modules[ID].owed[e.payload.from] -= e.payload.amount) },
    /** 借錢的收據：同一個指令發的第二件事 */
    receipt: { reduce: () => {}, summary: () => '收下一張借據' },
    shop_quit: { reduce: (st: any) => void (st.modules[ID].jobs = []), summary: () => '辭掉了店裡的工作' },
    tab_closed: { reduce: (st: any) => void st.modules[ID].closed.push('店裡'), summary: () => '店裡的帳結清了', notice: (_e: any, _ctx: any, told: boolean) => (told ? '店裡的帳一次結清' : null) },
    funded: { reduce: (st: any, e: any) => void (st.modules[ID].fund = e.payload.amount), summary: () => '湊到了錢' },
    shop_bought: { reduce: (st: any, e: any) => void (st.modules[ID].shops ??= []).push(e.payload.name), summary: (e: any) => `盤下了${e.payload.name}` },
    shop_short: { reduce: () => {}, summary: (e: any) => `錢不夠，沒有盤成${e.payload.name}`, failed: true },
    renewed: { reduce: () => {}, summary: () => '辦好了展延' },
    fee_paid: {
      reduce: (st: any, e: any) => void (st.modules[ID].fees ??= []).push(e.payload.amount),
      summary: (e: any) => `繳了規費 ${e.payload.amount}`,
      undo: (ctx: any, e: any) => void ctx.emit('fee_back', e.payload),
    },
    fee_back: { reduce: (st: any, e: any) => void st.modules[ID].fees.splice(st.modules[ID].fees.lastIndexOf(e.payload.amount), 1) },
    slip_kept: { reduce: (st: any) => void (st.modules[ID].slips = (st.modules[ID].slips ?? 0) + 1), summary: () => '留了一張規費收據', undo: (ctx: any) => void ctx.emit('slip_gone') },
    slip_gone: { reduce: (st: any) => void (st.modules[ID].slips -= 1) },
    pressed: { reduce: () => {}, summary: () => '主角答應了債主的要求' },
  },
  commands: [
    {
      type: 'lend',
      tier: 1,
      label: '借錢',
      description: '主角向人借錢',
      sources: ['ui', 'intent', 'extraction', 'system', 'director'],
      params: { from: '向誰', amount: '多少' },
      plausibility: (_ctx: any, cmd: any) => (Number(cmd.params.amount) > 9000 ? { ok: false, severity: 'reject', reason: '沒有人肯借這麼多' } : { ok: true }),
      // 欠著的那一筆還算數：正文再提到不再記
      confirm: (ctx: any, cmd: any): ConfirmationDraft => ({
        title: `向${cmd.params.from}借 ${cmd.params.amount}`,
        summary: '借了要還',
        standing: ctx.state.modules[ID].owed[cmd.params.from] === Number(cmd.params.amount),
      }),
      resolve(ctx: any, cmd: any, out: any) {
        const e = ctx.emit('lent', { from: cmd.params.from, amount: Number(cmd.params.amount) })
        ctx.emit('receipt')
        out.facts.push(e.summary)
      },
    },
    {
      type: 'quit_shop',
      tier: 1,
      label: '辭職',
      description: '主角辭職',
      sources: ['ui', 'intent', 'extraction'],
      params: {},
      validate: (ctx: any) => (ctx.state.modules[ID].jobs.length ? { ok: true } : { ok: false, severity: 'reject', reason: '已經沒有這份工作' }),
      confirm: (): ConfirmationDraft => ({ title: '辭掉店裡的工作', summary: '不做了' }),
      resolve(ctx: any) {
        ctx.emit('shop_quit')
        ctx.dispatch('close_tab', {})
      },
    },
    { type: 'fund', tier: 1, label: '湊錢', description: '湊錢', sources: ['ui'], params: { amount: '多少' }, resolve: (ctx: any, cmd: any) => void ctx.emit('funded', { amount: cmd.params.amount }) },
    {
      type: 'buy_shop',
      tier: 1,
      label: '盤店',
      description: '主角盤下一家店',
      sources: ['ui', 'intent', 'extraction'],
      params: { name: '哪一家' },
      confirm: (_ctx: any, cmd: any): ConfirmationDraft => ({ title: `盤下${cmd.params.name}`, summary: '要 5000' }),
      resolve(ctx: any, cmd: any) {
        // 同一個指令的其他事件（收據）也不表示做成了
        ctx.emit('receipt')
        ctx.emit((ctx.state.modules[ID].fund ?? 0) >= 5000 ? 'shop_bought' : 'shop_short', { name: cmd.params.name })
      },
    },
    { type: 'close_tab', tier: 1, label: '結清', description: '結清', sources: ['system'], params: {}, confirm: (): ConfirmationDraft => ({ title: '結清店裡的帳', summary: '一次付清' }), resolve: (ctx: any) => void ctx.emit('tab_closed') },
    {
      type: 'renew',
      tier: 1,
      label: '展延',
      description: '辦展延',
      sources: ['extraction'],
      params: { fee: '規費', seen: '回頭提到' },
      resolve(ctx: any, cmd: any) {
        if (!cmd.params.seen) ctx.emit('renewed')
        ctx.dispatch('fee', { amount: cmd.params.fee, ...(cmd.params.seen ? { seen: true } : {}) })
      },
    },
    {
      type: 'fee',
      tier: 1,
      label: '規費',
      description: '繳規費',
      sources: ['system'],
      params: { amount: '多少', seen: '回頭提到' },
      validate: (_ctx: any, cmd: any) => (cmd.params.seen && !cmd.again ? { ok: false, severity: 'reject', reason: '看起來是之前就記過的那一筆，沒有再記', data: { same: true } } : { ok: true }),
      resolve(ctx: any, cmd: any, out: any) {
        out.facts.push(ctx.emit('fee_paid', { amount: cmd.params.amount }).summary)
        ctx.dispatch('slip', {})
      },
    },
    { type: 'slip', tier: 1, label: '收據', description: '收據', sources: ['system'], params: {}, resolve: (ctx: any) => void ctx.emit('slip_kept') },
    { type: 'press', tier: 1, label: '債主的要求', description: '債主的要求', sources: ['system'], params: {}, confirm: (): ConfirmationDraft => ({ title: '答應債主的要求', summary: '他等你點頭' }), resolve: (ctx: any) => void ctx.emit('pressed') },
  ],
  contributes: { standing: (ctx: any) => Object.entries((ctx.state.modules[ID] as Deals).owed).filter(([, n]) => n).map(([who, n]) => ({ id: `owe_${who}`, what: '借款', who, amount: String(n), note: '還沒還' })) },
  subscribe: [{ id: 'deals.press', events: ['lent'], run: (ctx: any) => void ctx.dispatch('press', {}) }],
})

const lend = (from: string, amount: number, extra: object = {}) => ({ type: 'lend', params: { from, amount }, ...extra })
const say = (...commands: unknown[]) => JSON.stringify({ commands })
const told = (...commands: unknown[]) => JSON.stringify({ narrativeLine: '談完了', commands })
const stage = (intent: string[], extraction: string[]) => testSession({ intent: inSequence(...intent, NONE), narration: NAR, extraction: inSequence(...extraction, '{}') }, [energyFixture, deals])
const owed = (s: Session) => (s.state.modules[ID] as Deals).owed
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const notices = (s: Session, turn?: number) => turnChanges(s, turn).flatMap((c) => (c.notice ? [c.notice] : []))
const rejected = (s: Session, turn?: number) => turnChanges(s, turn).flatMap((c) => (c.kind === 'rejected' ? [c.text] : []))

describe('正文替主角決定了：照記，並通知', () => {
  it('萃取送來的重大決定直接執行；事件記得是哪一個決定；沒有確認卡、沒有「未記錄」', async () => {
    const { session: s } = stage([], [told(lend('阿明', 500))])
    const r = await runTurn(s, '看著他')
    expect(owed(s)).toEqual({ 阿明: 500 })
    expect(evs(s, 'lent')[0]).toMatchObject({ source: 'extraction', decision: '向阿明借 500' })
    expect(s.state.pending).toEqual([])
    expect(r.changes.map((c) => c.kind)).not.toContain('decision')
    // 下一輪的紀要有它：正文之後接得上
    expect(s.state.records.at(-1)!.facts).toContain('向阿明借了 500')
    eachBranchReplays(s)
  })

  it('一個決定一則通知（那個指令的第一件事）；同一輪好幾個決定各有一則；一般的變化沒有', async () => {
    const { session: s } = stage([], [told(lend('阿明', 500), { type: 'modify_energy', params: { delta: -5 } }, { type: 'test_sign_contract', params: {} })])
    const r = await runTurn(s, '看著他')
    expect(notices(s)).toEqual(['向阿明借了 500', '簽下測試合約'])
    expect(r.changes.filter((c) => c.notice).map((c) => c.source)).toEqual(['extraction', 'extraction'])
    // 之後的輪次沒有；回頭看那一輪還在；存讀檔後也在
    await runTurn(s, '走開')
    expect(notices(s)).toEqual([])
    expect(notices(saveAndLoad(s), 1)).toHaveLength(2)
  })

  it('玩家自己做的（打字、按鈕、確認卡）沒有這種通知', async () => {
    const { session: s } = stage([say(lend('阿明', 500)), say(lend('老王', 300, { ask: true }))], [])
    await runTurn(s, '跟阿明借五百')
    expect(notices(s)).toEqual([])
    await runTurn(s, '', { commands: [lend('小美', 200)] })
    expect(notices(s)).toEqual([])
    await runTurn(s, '要不要跟老王借呢')
    await runTurn(s, '', { commands: [answerCommand(s.state.pending[0]!.id, 'confirm')] })
    expect(owed(s)).toEqual({ 阿明: 500, 小美: 200, 老王: 300 })
    expect(notices(s)).toEqual([])
  })

  it('模組可以撤銷的照樣能單獨撤銷，撤掉就沒有通知（同一個指令的其他事不會頂上來）', async () => {
    const { session: s } = stage([], [told(lend('阿明', 500))])
    await runTurn(s, '看著他')
    const line = turnChanges(s).find((c) => c.notice)!
    expect(line.undoable).toBe(true)
    expect(undoChange(s, line.eventId).ok).toBe(true)
    expect(owed(s)).toEqual({ 阿明: 0 })
    expect(notices(s)).toEqual([])
  })

  it('回到這一輪之前：退回；重生成正文：跟著舊的正文一起不算', async () => {
    const { session: s } = stage([], [told(lend('阿明', 500)), '{}'])
    await runTurn(s, '看著他')
    await regenerateTurn(s)
    expect(owed(s)).toEqual({})
    expect(notices(s)).toEqual([])
    const { session: t } = stage([], [told(lend('阿明', 500))])
    await runTurn(t, '看著他')
    rewindTurn(t)
    expect(owed(t)).toEqual({})
    expect(t.state.turn).toBe(0)
  })

  it('決定自己的後續（在它的 resolve 裡送出的）跟著成立，算同一個決定：模組寫了通知的句子就用那一句，只有一則', async () => {
    const { session: s } = stage([], [told({ type: 'quit_shop', params: {} })])
    await runTurn(s, '看著他')
    expect(s.state.modules[ID]).toMatchObject({ jobs: [], closed: ['店裡'] })
    expect(notices(s)).toEqual(['店裡的帳一次結清'])
  })
})

describe('不能替主角決定的，照舊不能', () => {
  it('系統與導演提出的拒絕；借到錢引起的逼迫（訂閱送的）也不會自己成立', async () => {
    const { session: s } = stage([], [told(lend('阿明', 500))])
    const cmd = (source: Command['source']): Command => ({ id: `c-${source}`, ...lend('老王', 100), source, tier: 1 })
    expect(resolveCommands(s, [cmd('system'), cmd('director')], { ambient: false }).rejected).toHaveLength(2)
    await runTurn(s, '看著他')
    expect(owed(s)).toEqual({ 阿明: 500 })
    expect(evs(s, 'pressed')).toEqual([])
    expect(s.state.pending).toEqual([])
    expect(rejected(s).join()).toContain('答應債主的要求')
  })

  it('玩家說得猶豫：先問，還沒回答之前正文寫了也不算；卡還在，之後只成立一次', async () => {
    const { session: s } = stage([say(lend('阿明', 500, { ask: true }))], [told(lend('阿明', 500))])
    await runTurn(s, '要不要借呢……')
    expect(owed(s)).toEqual({})
    expect(s.state.pending).toHaveLength(1)
    expect(rejected(s)).toEqual(['沒有記錄：向阿明借 500：還在等你回答'])
    await runTurn(s, '', { commands: [answerCommand(s.state.pending[0]!.id, 'confirm')] })
    expect(owed(s)).toEqual({ 阿明: 500 })
  })

  it('玩家這一輪在卡上說了不要：正文寫成答應也不記', async () => {
    const { session: s } = stage([say(lend('阿明', 500, { ask: true }))], ['{}', told(lend('阿明', 500), lend('老王', 100))])
    await runTurn(s, '要不要借呢……')
    await runTurn(s, '', { commands: [answerCommand(s.state.pending[0]!.id, 'decline')] })
    expect(owed(s)).toEqual({ 老王: 100 })
    expect(rejected(s)).toContain('沒有記錄：向阿明借 500：你這一輪說了不要')
  })

  it('判定說沒有發生的（借不到這麼多）：正文寫成借到了也不記', async () => {
    const { session: s } = stage([say(lend('阿明', 9999))], [told(lend('阿明', 9999))])
    await runTurn(s, '跟阿明借九千九百九十九')
    expect(owed(s)).toEqual({})
    expect(rejected(s)).toEqual(['沒有發生：借錢：沒有人肯借這麼多', '沒有記錄：向阿明借 9999：這一輪判定沒有發生'])
  })
})

describe('同一件事只記一次', () => {
  it('同一輪又寫一次：玩家做過的，正文再寫不記；沒有通知', async () => {
    const { session: s } = stage([say(lend('阿明', 500))], [told(lend('阿明', 500))])
    await runTurn(s, '跟阿明借五百')
    expect(owed(s)).toEqual({ 阿明: 500 })
    expect(rejected(s)).toEqual(['向阿明借 500：看起來和剛才那筆相同，沒有再記'])
    expect(notices(s)).toEqual([])
  })

  it('同一份記錄寫了兩次：只記一次', async () => {
    const { session: s } = stage([], [told(lend('阿明', 500), lend('阿明', 500))])
    await runTurn(s, '看著他')
    expect(owed(s)).toEqual({ 阿明: 500 })
    expect(notices(s)).toHaveLength(1)
  })

  it('下一輪回顧：前三輪決定過的，正文再提到不記；不管是玩家還是正文決定的。玩家自己又要借一次照借', async () => {
    const again = told(lend('阿明', 500))
    const { session: s } = stage([say(lend('阿明', 500)), NONE, NONE, say(lend('阿明', 500))], ['{}', again, again, '{}'])
    await runTurn(s, '跟阿明借五百')
    await runTurn(s, '數錢')
    expect(rejected(s)).toEqual(['向阿明借 500：看起來是之前就記過的那一筆，沒有再記'])
    await runTurn(s, '把錢收好')
    expect(owed(s)).toEqual({ 阿明: 500 })
    await runTurn(s, '再跟阿明借五百')
    expect(owed(s)).toEqual({ 阿明: 1000 })

    const { session: t } = stage([], [again, again])
    await runTurn(t, '看著他')
    await runTurn(t, '數錢')
    expect(owed(t)).toEqual({ 阿明: 500 })
    expect(notices(t)).toEqual([])
  })

  it('隔得夠久（第四輪起）標題相同也是新的一次；擁有者說還算數的（欠款沒還）照樣不記', async () => {
    const { session: s } = stage([], [told(lend('阿明', 500)), '{}', '{}', '{}', told(lend('阿明', 500)), '{}'])
    for (const t of ['一', '二', '三', '四', '五']) await runTurn(s, t)
    expect(owed(s)).toEqual({ 阿明: 500 })
    expect(rejected(s)).toEqual(['向阿明借 500：看起來是之前就記過的那一筆，沒有再記'])
    // 還了一部分：不是同一筆了
    const { session: t } = stage([], [told(lend('阿明', 500)), '{}', '{}', '{}', told(lend('阿明', 500))])
    await runTurn(t, '一')
    t.kernel.withCause({ source: 'system' }, () => t.kernel.emit(t, 'lent_back', { from: '阿明', amount: 200 }))
    for (const x of ['二', '三', '四', '五']) await runTurn(t, x)
    expect(owed(t)).toEqual({ 阿明: 800 })
  })

  it('分不出來的寧可少記；玩家按「補記」就再記一筆：可以撤銷、不再通知、寫進紀要、存讀檔還在', async () => {
    const { session: s } = stage([say(lend('阿明', 500))], [told(lend('阿明', 500))])
    await runTurn(s, '跟阿明借五百，晚點又借了五百')
    const line = turnChanges(s).find((c) => c.kind === 'rejected')!
    expect(line).toMatchObject({ text: '向阿明借 500：看起來和剛才那筆相同，沒有再記', again: true })
    const got = recordAgain(s, line.eventId)
    expect(got.ok).toBe(true)
    expect(owed(s)).toEqual({ 阿明: 1000 })
    expect(got.changes.filter((c) => c.kind === 'rejected' && c.text.includes('看起來'))).toEqual([])
    expect(got.changes.filter((c) => c.text === '向阿明借了 500')).toHaveLength(2)
    expect(notices(s)).toEqual([])
    expect(s.state.records.at(-1)!.facts.filter((f) => f === '向阿明借了 500')).toHaveLength(2)
    // 只能補記一次
    expect(recordAgain(s, line.eventId)).toMatchObject({ ok: false, reason: expect.stringContaining('補記過') })
    eachBranchReplays(s)
    const loaded = saveAndLoad(s)
    const last = turnChanges(loaded).filter((c) => c.text === '向阿明借了 500').at(-1)!
    expect(last.undoable).toBe(true)
    undoChange(loaded, last.eventId)
    expect(owed(loaded)).toEqual({ 阿明: 500 })
  })

  it('補記屬於那一版正文：重生成就退掉；之前的輪次、現在做不到的（合約已經簽了）沒有補記', async () => {
    const { session: s } = stage([say(lend('阿明', 500), { type: 'test_sign_contract', params: {} })], [told(lend('阿明', 500), { type: 'test_sign_contract', params: {} }), '{}'])
    await runTurn(s, '跟阿明借五百，把約簽了')
    const again = turnChanges(s).filter((c) => c.again)
    expect(again.map((c) => c.text)).toEqual(['向阿明借 500：看起來和剛才那筆相同，沒有再記'])
    expect(recordAgain(s, turnChanges(s).find((c) => c.kind === 'change')!.eventId).ok).toBe(false)
    recordAgain(s, again[0]!.eventId)
    expect(owed(s)).toEqual({ 阿明: 1000 })
    await regenerateTurn(s)
    expect(owed(s)).toEqual({ 阿明: 500 })
    await runTurn(s, '走開')
    expect(turnChanges(s, 1).filter((c) => c.again)).toEqual([])
  })

  it('撤銷掉補記的那一筆：「沒有再記」那一行回來，可以再補記；還在的時候只能補記一次', async () => {
    const { session: s } = stage([say(lend('阿明', 500))], [told(lend('阿明', 500))])
    await runTurn(s, '跟阿明借五百，晚點又借了五百')
    const again = () => turnChanges(s).filter((c) => c.again)
    const id = again()[0]!.eventId
    for (let i = 0; i < 2; i++) {
      expect(recordAgain(s, id).ok).toBe(true)
      expect([owed(s), again()]).toEqual([{ 阿明: 1000 }, []])
      expect(recordAgain(s, id)).toMatchObject({ ok: false, reason: expect.stringContaining('補記過') })
      const made = turnChanges(s).filter((c) => c.text === '向阿明借了 500' && !c.undone).at(-1)!
      expect(undoChange(s, made.eventId).ok).toBe(true)
      expect(owed(s)).toEqual({ 阿明: 500 })
      expect(again().map((c) => c.eventId)).toEqual([id])
      eachBranchReplays(s)
      expect(turnChanges(saveAndLoad(s))).toEqual(turnChanges(s))
    }
    // 撤銷別的（原來那一筆）不影響：補記的還在就還是補記過
    expect(recordAgain(s, id).ok).toBe(true)
    undoChange(s, turnChanges(s).find((c) => c.text === '向阿明借了 500')!.eventId)
    expect([owed(s), again()]).toEqual([{ 阿明: 500 }, []])
  })

  it('撤銷過又再補記的算決定過：下一輪正文再提到不再記', async () => {
    const { session: s } = stage([], [told(lend('阿明', 200), lend('阿明', 500), lend('阿明', 500)), told(lend('阿明', 500))])
    await runTurn(s, '看著他')
    const id = turnChanges(s).find((c) => c.again)!.eventId
    const drop = () => undoChange(s, turnChanges(s).find((c) => c.text === '向阿明借了 500' && !c.undone)!.eventId)
    drop()
    recordAgain(s, id)
    drop()
    expect(owed(s)).toEqual({ 阿明: 200 })
    recordAgain(s, id)
    expect(owed(s)).toEqual({ 阿明: 700 })
    await runTurn(s, '說起剛才那筆')
    expect(owed(s)).toEqual({ 阿明: 700 })
    expect(rejected(s)).toEqual(['向阿明借 500：看起來是之前就記過的那一筆，沒有再記'])
  })

  it('沒有再記的是系統的後續（例：回頭提到的扣款）：補記的那一筆一樣可以撤銷，連它自己的後續；來源照舊是系統', async () => {
    const RENEW = { type: 'renew', params: { fee: 80, seen: true } }
    const { session: s } = stage([], [told(RENEW), told(RENEW), told({ type: 'renew', params: { fee: 80 } })])
    const st = () => [(s.state.modules[ID] as Deals).fees ?? [], (s.state.modules[ID] as Deals).slips ?? 0]
    const again = () => turnChanges(s).filter((c) => c.again)
    const line = (text: string) => turnChanges(s).filter((c) => c.text.includes(text) && !c.undone)
    await runTurn(s, '說起上次的展延')
    const id = again()[0]!.eventId
    expect([again()[0]!.text, st()]).toEqual(['規費：看起來是之前就記過的那一筆，沒有再記', [[], 0]])
    for (let i = 0; i < 2; i++) {
      expect(recordAgain(s, id).ok).toBe(true)
      expect([st(), again()]).toEqual([[[80], 1], []])
      expect(s.state.records.at(-1)!.facts).toContain('繳了規費 80')
      expect(line('繳了規費')).toMatchObject([{ undoable: true, source: 'system' }])
      // 後續跟著那一筆走，自己沒有撤銷
      expect(line('收據')).toMatchObject([{ undoable: false }])
      eachBranchReplays(s)
      const loaded = saveAndLoad(s)
      expect(turnChanges(loaded)).toEqual(turnChanges(s))
      expect(undoChange(s, line('繳了規費')[0]!.eventId).ok).toBe(true)
      expect([st(), again().map((c) => c.eventId)]).toEqual([[[], 0], [id]])
      expect(s.state.records.at(-1)!.facts).not.toContain('繳了規費 80')
      eachBranchReplays(s)
    }
    // 補記屬於那一版正文與那一次記錄：再記一次、重生成都退掉
    recordAgain(s, id)
    await reextractTurn(s)
    expect([st(), again()]).toMatchObject([[[], 0], [{ text: expect.stringContaining('沒有再記') }]])
    recordAgain(s, again()[0]!.eventId)
    expect(st()).toEqual([[80], 1])
    await regenerateTurn(s)
    expect([st(), again()]).toEqual([[[80], 1], []])
    // 不是補記來的：照舊跟著萃取的記錄，自己沒有撤銷
    expect(line('繳了規費')).toMatchObject([{ undoable: false }])
    eachBranchReplays(s)
  })

  it('撤銷掉的不算決定過', async () => {
    const { session: s } = stage([], [told(lend('阿明', 500)), told(lend('阿明', 500))])
    await runTurn(s, '看著他')
    undoChange(s, turnChanges(s).find((c) => c.notice)!.eventId)
    await runTurn(s, '還是借了')
    expect(owed(s)).toEqual({ 阿明: 500 })
  })

  it('同一輪真的有兩件不同的：玩家借了一筆、正文又寫主角跟另一個人借，兩筆都記，只通知後面那一筆', async () => {
    const { session: s } = stage([say(lend('阿明', 500))], [told(lend('阿明', 500), lend('老王', 300))])
    await runTurn(s, '跟阿明借五百')
    expect(owed(s)).toEqual({ 阿明: 500, 老王: 300 })
    expect(notices(s)).toEqual(['向老王借了 300'])
  })

  it('再記一次：舊的那份記錄退掉，新的只記一次；玩家做過的照樣擋', async () => {
    const both = told(lend('阿明', 500), lend('老王', 300))
    const { session: s } = stage([say(lend('阿明', 500))], [both, both])
    await runTurn(s, '跟阿明借五百')
    await reextractTurn(s)
    expect(owed(s)).toEqual({ 阿明: 500, 老王: 300 })
    expect(notices(s)).toEqual(['向老王借了 300'])
    eachBranchReplays(s)
  })
})

describe('沒有做成的不算決定過（EventDef.failed）', () => {
  const shop = (extra: object = {}) => ({ type: 'buy_shop', params: { name: '河邊書店' }, ...extra })
  const fund = { type: 'fund', params: { amount: 9000 } }
  const shops = (s: Session) => (s.state.modules[ID] as Deals).shops ?? []

  it('正文寫主角盤下、錢不夠；下一輪湊到錢，正文寫盤下了：照記並通知。之後再提到才是「之前記過的」', async () => {
    const { session: s } = stage([], [told(shop()), told(shop()), told(shop())])
    await runTurn(s, '看著他')
    expect(shops(s)).toEqual([])
    await runTurn(s, '', { commands: [fund] })
    expect(shops(s)).toEqual(['河邊書店'])
    expect(notices(s)).toHaveLength(1)
    await runTurn(s, '回頭看')
    expect(shops(s)).toEqual(['河邊書店'])
    expect(rejected(s)).toEqual(['盤下河邊書店：看起來是之前就記過的那一筆，沒有再記'])
    eachBranchReplays(s)
  })

  it('玩家自己做、沒有做成：這一輪正文寫成做了不記，也沒有補記；之後做得成就照記', async () => {
    const { session: s } = stage([say(shop())], [told(shop()), '{}', told(shop())])
    await runTurn(s, '把書店盤下來')
    expect(shops(s)).toEqual([])
    const line = turnChanges(s).find((c) => c.kind === 'rejected')!
    expect(line.text).toBe('沒有記錄：盤下河邊書店：這一輪判定沒有發生')
    expect(line).not.toHaveProperty('again')
    expect(evs(s, 'shop_short')).toHaveLength(1)
    await runTurn(s, '', { commands: [fund] })
    await runTurn(s, '看著他')
    expect(shops(s)).toEqual(['河邊書店'])
  })

  it('從確認卡答應的、卡還在時又自己開口的，也一樣', async () => {
    for (const again of [false, true]) {
      const { session: s } = stage([say(shop({ ask: true })), ...(again ? [say(shop())] : [])], ['{}', told(shop()), '{}', told(shop())])
      await runTurn(s, '要不要盤下來呢')
      await runTurn(s, again ? '盤了' : '', again ? {} : { commands: [answerCommand(s.state.pending[0]!.id, 'confirm')] })
      expect(evs(s, 'confirmed'), String(again)).toHaveLength(1)
      expect(shops(s), String(again)).toEqual([])
      expect(rejected(s), String(again)).toEqual(['沒有記錄：盤下河邊書店：這一輪判定沒有發生'])
      await runTurn(s, '', { commands: [fund] })
      await runTurn(s, '看著他')
      expect(shops(s), String(again)).toEqual(['河邊書店'])
    }
  })

  it('同一輪先沒做成、後來做成了：算做成，正文再寫不多記', async () => {
    const { session: s } = stage([], [told(shop())])
    await runTurn(s, '', { commands: [shop(), fund, shop()] })
    expect(shops(s)).toEqual(['河邊書店'])
    expect(rejected(s)).toEqual(['盤下河邊書店：看起來和剛才那筆相同，沒有再記'])
  })
})

describe('舊存檔：decision_unrecorded', () => {
  it('讀檔、重播照舊；那一行還在，沒有表可以按（不再從一句話裡認）', async () => {
    const { session: s } = testSession({ intent: NONE, narration: NAR, extraction: '{}' }, [energyFixture])
    await runTurn(s, '坐下')
    s.kernel.withCause({ source: 'extraction' }, () => s.kernel.emit(s, 'decision_unrecorded', { text: '主角答應了贊助' }))
    const loaded = saveAndLoad(s)
    const line = turnChanges(loaded).find((c) => c.kind === 'decision')
    expect(line).toMatchObject({ text: '正文寫了主角的重大決定，未記錄：主角答應了贊助', undoable: false })
    expect(line).not.toHaveProperty('form')
    eachBranchReplays(loaded)
    await runTurn(loaded, '走開')
    expect(loaded.state.turn).toBe(2)
  })

  it('AI 還照舊的寫法給 majorDecisions：不出現「未記錄」，警告裡寫得出來（不靜靜丟掉）', async () => {
    const { session: s } = stage([], [JSON.stringify({ narrativeLine: '談完了', majorDecisions: ['主角答應借錢'] })])
    const r = await runTurn(s, '坐下')
    expect(evs(s, 'decision_unrecorded')).toEqual([])
    expect(r.warnings.join()).toContain('majorDecisions')
  })
})

describe('給 AI 的說明', () => {
  const dump = async () => {
    const x = stage([say(lend('阿明', 500), { type: 'test_sign_contract', params: {}, ask: true })], [])
    await runTurn(x.session, '跟阿明借五百，約嘛……再看看')
    const of = (task: string) => x.fake.calls.find((c) => c.task === task)!
    return { ...x, narration: `${of('narration').system}\n${of('narration').user}`, extraction: `${of('extraction').system}\n${of('extraction').user}` }
  }

  it('正文：不再叫它停在選擇點等玩家；等玩家回答的事照舊停下來', async () => {
    const { narration } = await dump()
    expect(narration).not.toMatch(/不替主角(做|決定)|等玩家開口|重大決定/)
    expect(narration).toContain('等玩家回答、還沒有發生的行動（正文停在這個選擇點，不要寫成已經發生）')
    const n4 = defaultPromptSet().tasks.narration.rules.find((r) => r.id === 'N4')!.text
    expect(narration).toContain(n4)
    expect(n4).toContain('明說不要')
  })

  it('萃取：沒有 majorDecisions；只提議、還在談、玩家說不要的不算；已經記好的事一行一件，寫出是哪個指令', async () => {
    const { extraction, narration } = await dump()
    expect(extraction).not.toContain('majorDecisions')
    const e4 = defaultPromptSet().tasks.extraction.rules.find((r) => r.id === 'E4')!
    expect(e4).toMatchObject({ locked: true })
    for (const w of ['提議', '還在談', '說不要']) expect(e4.text).toContain(w)
    expect(extraction).toContain('結果（這一輪已經記好的）：\n- lend：向阿明借了 500')
    // 之前就記好、還算數的另外一段：同一種格式，沒有的格子不寫
    expect(extraction).toContain('之前就記好、還算數的：\n- 〔owe_阿明〕借款｜阿明｜500｜還沒還')
    // 正文看到的判定摘要不變
    expect(narration).toContain('結果：\n- 向阿明借了 500')
    expect(narration).not.toContain('還算數的')
  })

  it('玩家存下的舊文字（沒改過的 N4、N10）換成現在的；改過的照舊', () => {
    const now = defaultPromptSet()
    const old = structuredClone(now)
    const set = (id: string, text: string) => void (old.tasks.narration.rules.find((r) => r.id === id)!.text = text)
    set('N4', '不替主角說出玩家沒有給的台詞，也不替主角做重大決定；可以描寫主角的感官與下意識反應。')
    set('N5', '我自己寫的')
    const n10 = now.tasks.narration.rules.find((r) => r.id === 'N10')!.text
    set('N10', n10.replace('等玩家回答的行動，照判定摘要寫', '等玩家回答的行動，和結果裡沒有的重大決定，照判定摘要寫'))
    const got = loadPromptSet(JSON.parse(JSON.stringify(old))).tasks.narration.rules
    const text = (id: string) => got.find((r) => r.id === id)!.text
    expect(text('N4')).toBe(now.tasks.narration.rules.find((r) => r.id === 'N4')!.text)
    expect(text('N10')).toBe(n10)
    expect(n10).not.toContain('重大決定')
    expect(text('N5')).toBe('我自己寫的')
  })
})

describe('INV-7：fixtures 的合約', () => {
  it('介面、玩家的話、正文都能成立；系統與導演不行', () => {
    for (const [source, ok] of [['ui', true], ['intent', true], ['extraction', true], ['system', false], ['director', false]] as const) {
      const { session: s } = testSession({}, [energyFixture])
      resolveCommands(s, [{ id: 'c', type: 'test_sign_contract', params: {}, source, tier: 1 }], { ambient: false })
      expect((s.state.modules['test.energy'] as EnergyFixtureState).signed, source).toBe(ok)
    }
  })
})
