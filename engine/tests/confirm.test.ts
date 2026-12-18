// M1-confirm（ADR 0002、ADR 0008）：主角的重大決定與確認請求（01 章 §3.6）。
// 玩家自己的話就是確認；確認卡只在玩家的話有歧義時出現，只活一輪；萃取寫到的重大決定不記錄。系統可以施壓，不能替玩家決定。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import type { Command } from '../src/core/types'
import type { GameModule } from '../src/kernel/types'
import { answerCommand } from '../src/pipeline/changes'
import { MAJOR_DECISION_NOTE } from '../src/pipeline/context'
import { resolveCommands } from '../src/pipeline/resolve'
import { runTurn } from '../src/pipeline/turn'
import { energyFixture, type EnergyFixtureState } from '../src/testing/fixtures'
import { saveAndLoad, testSession } from './helpers'

const NAR = '經理把合約推到你面前，指尖在簽名欄上敲了兩下。'.repeat(4)
const SIGN = '{"commands":[{"type":"test_sign_contract","params":{}}]}'
const ASK = '{"commands":[{"type":"test_sign_contract","params":{},"ask":true}]}'
const NONE = '{"commands":[]}'
const fixture = (s: { state: { modules: Record<string, unknown> } }) => s.state.modules['test.energy'] as EnergyFixtureState
const types = (s: { state: { events: { type: string }[] } }) => s.state.events.map((e) => e.type)

/** 第一輪：玩家的話有歧義（意圖解析標 ask），建立確認請求 */
function askSession(intentAfter = NONE, extraction = '{}') {
  return testSession({ intent: inSequence(ASK, intentAfter), narration: NAR, extraction }, [energyFixture])
}

describe('M1-confirm：玩家自己的話就是確認', () => {
  it('意圖解析從玩家的話解析出的重大行動直接執行；不建立確認請求；判定摘要寫成已經發生', async () => {
    const { session } = testSession({ intent: SIGN, narration: NAR, extraction: '{}' }, [energyFixture])
    const r = await runTurn(session, '我簽')
    expect(fixture(session).signed).toBe(true)
    expect(session.state.pending).toEqual([])
    expect(r.brief.facts).toEqual(['簽了約'])
    expect(r.brief.pending).toBeUndefined()
    expect(session.state.events.find((e) => e.type === 'test_contract_signed')!.source).toBe('intent')
    expect(r.changes.map((c) => c.kind)).not.toContain('pending')
  })

  it('介面按鈕送出的重大行動也直接執行', async () => {
    const { session } = testSession({ intent: NONE, narration: NAR, extraction: '{}' }, [energyFixture])
    await runTurn(session, '', { commands: [{ type: 'test_sign_contract' }] })
    expect(fixture(session).signed).toBe(true)
    expect(session.state.events.find((e) => e.type === 'test_contract_signed')!.source).toBe('ui')
  })

  it('INV-7：系統與導演不能替玩家做重大決定（拒絕，給人看的理由）', () => {
    const { session } = testSession({}, [energyFixture])
    const cmd = (source: Command['source']): Command => ({ id: `c-${source}`, type: 'test_sign_contract', params: {}, source, tier: 1 })
    const r = resolveCommands(session, [cmd('system'), cmd('director')], { ambient: false })
    expect(r.rejected).toEqual(['簽署：測試合約：主角的重大決定要等玩家開口', '簽署：測試合約：主角的重大決定要等玩家開口'])
    expect(fixture(session).signed).toBe(false)
    expect(session.state.pending).toEqual([])
  })

  it('判定摘要明確告訴正文：主角的重大決定停在選擇點，等玩家開口', async () => {
    const { session, fake } = testSession({ intent: NONE, narration: NAR, extraction: '{}' }, [energyFixture])
    await runTurn(session, '看看合約')
    expect(fake.calls.find((c) => c.task === 'narration')!.user).toContain(MAJOR_DECISION_NOTE)
  })
})

describe('M1-confirm：話有歧義時才問（確認請求）', () => {
  it('INV-7：ask 的重大行動只存成請求；正文被告知還沒發生；面板一行等待回答；存讀檔後還在', async () => {
    const { session, fake } = askSession()
    const r = await runTurn(session, '好吧……')
    expect(fixture(session).signed).toBe(false)
    expect(r.pending).toHaveLength(1)
    const req = session.state.pending[0]!
    expect(req).toMatchObject({ title: '簽署：測試合約', summary: '簽了就不能反悔', consequences: ['每天要上工'], turn: 1 })
    expect(req.command).toMatchObject({ type: 'test_sign_contract', source: 'intent', ask: true })
    expect(r.brief.pending).toEqual(['簽署：測試合約：簽了就不能反悔'])
    expect(fake.calls.find((c) => c.task === 'narration')!.user).toContain('等玩家回答、還沒有發生的行動')
    expect(r.changes.find((c) => c.kind === 'pending')).toMatchObject({ requestId: req.id, text: '需要確認：簽署：測試合約', undoable: false })
    expect(saveAndLoad(session).state.pending).toEqual(session.state.pending)
  })

  it('確認卡（介面）：以「已確認」執行，結果進判定摘要、記在玩家帳上不能撤銷；原本那一行標「已確認」', async () => {
    const { session } = askSession()
    await runTurn(session, '好吧……')
    const id = session.state.pending[0]!.id
    const loaded = saveAndLoad(session)
    const r = await runTurn(loaded, '', { commands: [answerCommand(id, 'confirm')] })
    expect(fixture(loaded).signed).toBe(true)
    expect(loaded.state.pending).toEqual([])
    expect(r.brief.facts).toEqual(['玩家確認：簽署：測試合約', '簽了約'])
    expect(r.brief.pending).toBeUndefined()
    expect(loaded.state.events.find((e) => e.type === 'test_contract_signed')!.source).toBe('ui')
    expect(r.changes.map((c) => c.text)).toEqual(expect.arrayContaining(['確認：簽署：測試合約', '簽下測試合約']))
    expect(r.changes.every((c) => !c.undoable)).toBe(true)
    const first = loaded.state.events.find((e) => e.type === 'confirmation_requested')!
    expect(loaded.kernel.changeLines(loaded.kernel.ctx(loaded), [first])[0]).toMatchObject({ kind: 'change', text: '需要確認：簽署：測試合約（已確認）' })
    expect(types(loaded)).not.toContain('confirmation_expired')
  })

  it('確認卡（介面）拒絕：產生 declined 事件，由提出指令的模組決定後果', async () => {
    const { session } = askSession()
    await runTurn(session, '好吧……')
    const id = session.state.pending[0]!.id
    const r = await runTurn(session, '我不簽', { commands: [answerCommand(id, 'decline')] })
    expect(fixture(session).signed).toBe(false)
    expect(fixture(session).declined).toBe(1)
    expect(session.state.pending).toEqual([])
    expect(session.state.events.find((e) => e.type === 'declined')!.payload).toMatchObject({ requestId: id, title: '簽署：測試合約' })
    expect(r.brief.facts).toEqual(['玩家拒絕：簽署：測試合約', '對方臉色沉了下來'])
    expect(r.changes.map((c) => c.text)).toEqual(expect.arrayContaining(['拒絕：簽署：測試合約', '對方記下你拒絕了']))
  })

  it('用打字回答：意圖解析看得到等待回答的事，可以送 answer（拒絕時照樣有拒絕的後果）', async () => {
    // 第二輪的意圖解析從 prompt 的「等玩家回答的事」讀出請求 id，回答拒絕
    const intent = (req: { user: string }) => {
      const id = /- (cf\d+)：簽署/.exec(req.user)?.[1]
      return id ? JSON.stringify({ commands: [{ type: 'answer', params: { requestId: id, answer: 'decline' } }] }) : ASK
    }
    const { session, fake } = testSession({ intent, narration: NAR, extraction: '{}' }, [energyFixture])
    await runTurn(session, '好吧……')
    const id = session.state.pending[0]!.id
    const r = await runTurn(session, '算了，我不簽')
    const intentUser = fake.calls.filter((c) => c.task === 'intent')[1]!.user
    expect(intentUser).toContain('等玩家回答的事')
    expect(intentUser).toContain(`${id}：簽署：測試合約`)
    expect(fixture(session).declined).toBe(1)
    expect(r.brief.facts).toEqual(['玩家拒絕：簽署：測試合約', '對方臉色沉了下來'])
    expect(types(session)).not.toContain('confirmation_expired')
  })

  it('按確認卡又打了字：卡片回答的請求不再交給意圖解析；意圖解析仍然回答時略過，不算拒絕', async () => {
    let lastId = ''
    // 第二輪：意圖解析的模型又回答了一次（記得上一輪的 id）
    const intent = () => (lastId ? JSON.stringify({ commands: [{ type: 'answer', params: { requestId: lastId, answer: 'confirm' } }] }) : ASK)
    const { session, fake } = testSession({ intent, narration: NAR, extraction: '{}' }, [energyFixture])
    await runTurn(session, '好吧……')
    lastId = session.state.pending[0]!.id
    const r = await runTurn(session, '好，簽吧', { commands: [answerCommand(lastId, 'confirm')] })
    const user = fake.calls.filter((c) => c.task === 'intent')[1]!.user
    expect(user).not.toContain('等玩家回答的事')
    expect(user).not.toContain(`${lastId}：`)
    expect(user).toContain('玩家這一輪已經在確認卡上回答了：簽署：測試合約。不要再為這些事產生指令或回答。')
    expect(fixture(session).signed).toBe(true)
    expect(r.rejected).toEqual([])
    expect(r.warnings).toEqual([])
    expect(r.changes.filter((c) => c.kind === 'rejected')).toEqual([])
  })

  it('用打字同意（重新說出同一個行動）：直接執行，原本的請求記成已確認', async () => {
    const { session } = askSession(SIGN)
    await runTurn(session, '好吧……')
    const id = session.state.pending[0]!.id
    const r = await runTurn(session, '好，我簽')
    expect(fixture(session).signed).toBe(true)
    expect(session.state.pending).toEqual([])
    expect(session.state.events.find((e) => e.type === 'confirmed')!.payload).toMatchObject({ requestId: id })
    expect(types(session)).not.toContain('confirmation_expired')
    expect(r.brief.facts).toEqual(['簽了約'])
  })
})

describe('M1-confirm：確認請求只活一輪', () => {
  it('INV-22：玩家下一次輸入沒有回答：作廢（未回應），和拒絕分開；不進判定摘要、不呼叫拒絕的後果', async () => {
    const { session, fake } = askSession()
    await runTurn(session, '好吧……')
    const id = session.state.pending[0]!.id
    const r = await runTurn(session, '我先去倒杯水')
    expect(session.state.pending).toEqual([])
    const expired = session.state.events.find((e) => e.type === 'confirmation_expired')!
    expect(expired.payload).toMatchObject({ requestId: id, title: '簽署：測試合約' })
    expect(expired.turn).toBe(2)
    expect(types(session)).not.toContain('declined')
    expect(fixture(session)).toMatchObject({ signed: false, declined: 0 })
    expect(r.brief.facts).toEqual([])
    expect(r.brief.pending).toBeUndefined()
    expect(fake.calls.filter((c) => c.task === 'narration')[1]!.user).not.toContain('簽署：測試合約')
    // 未回應不帶劇情意義：這一輪的面板沒有它；原本那一行標「沒有回答」
    expect(r.changes).toEqual([])
    const first = session.state.events.find((e) => e.type === 'confirmation_requested')!
    expect(session.kernel.changeLines(session.kernel.ctx(session), [first])[0]).toMatchObject({ kind: 'change', text: '需要確認：簽署：測試合約（沒有回答）' })
    // 作廢之後，回答那個請求會被拒絕（介面看到警告）
    const r3 = await runTurn(session, '', { commands: [answerCommand(id, 'confirm')] })
    expect(r3.warnings).toContain('沒有執行：回答確認：這個確認請求已經不在了')
    expect(fixture(session).signed).toBe(false)
  })

  it('又一次含糊：舊的作廢、這一輪問一張新的（同時只有一張）', async () => {
    const { session } = testSession({ intent: ASK, narration: NAR, extraction: '{}' }, [energyFixture])
    await runTurn(session, '好吧……')
    const first = session.state.pending[0]!.id
    const r = await runTurn(session, '嗯……')
    expect(session.state.pending).toHaveLength(1)
    expect(session.state.pending[0]!.id).not.toBe(first)
    expect(session.state.pending[0]!.turn).toBe(2)
    expect(r.brief.pending).toEqual(['簽署：測試合約：簽了就不能反悔'])
    expect(session.state.events.filter((e) => e.type === 'confirmation_expired').map((e) => e.payload.requestId)).toEqual([first])
  })

  it('INV-22：同一輪重複提出同一個行動：只問一次', () => {
    const { session } = testSession({}, [energyFixture])
    const ask = (id: string): Command => ({ id, type: 'test_sign_contract', params: {}, source: 'intent', tier: 1, ask: true })
    const r = resolveCommands(session, [ask('a'), ask('b')], { ambient: false })
    expect(r.pending).toHaveLength(2)
    expect(session.state.pending).toHaveLength(1)
  })
})

describe('M1-confirm：萃取寫到的重大決定不記錄（ADR 0008）', () => {
  it('萃取送來重大指令：不執行、不建立確認請求；本輪變化標出「正文寫了主角的重大決定，未記錄」', async () => {
    const { session } = testSession(
      { intent: NONE, narration: NAR, extraction: JSON.stringify({ commands: [{ type: 'test_sign_contract', params: {} }], majorDecisions: ['主角答應去陪酒'] }) },
      [energyFixture],
    )
    const r = await runTurn(session, '看看合約')
    expect(fixture(session).signed).toBe(false)
    expect(session.state.pending).toEqual([])
    const decisions = r.changes.filter((c) => c.kind === 'decision')
    expect(decisions.map((c) => c.text)).toEqual(['正文寫了主角的重大決定，未記錄：簽署：測試合約', '正文寫了主角的重大決定，未記錄：主角答應去陪酒'])
    expect(decisions.every((c) => !c.undoable && c.icon === 'hand' && c.source === 'extraction')).toBe(true)
    // 不是「被拒絕」：不進沒有發生的行動
    expect(r.rejected).toEqual([])
  })

  it('INV-7：萃取不能回答確認請求；意圖解析可以（玩家自己的話）', async () => {
    const { session } = askSession()
    await runTurn(session, '好吧……')
    const id = session.state.pending[0]!.id
    const ex: Command = { id: 'x', type: 'answer', params: { requestId: id, answer: 'confirm' }, source: 'extraction', tier: 1 }
    const r = resolveCommands(session, [ex], { ambient: false })
    expect(r.rejected).toEqual(['回答確認：只能由玩家決定'])
    expect(fixture(session).signed).toBe(false)
    const it: Command = { ...ex, id: 'i', source: 'intent' }
    resolveCommands(session, [it], { ambient: false })
    expect(fixture(session).signed).toBe(true)
    expect(session.state.events.find((e) => e.type === 'test_contract_signed')!.source).toBe('intent')
  })
})

describe('M1-confirm：驗證與重播', () => {
  it('驗證規則回傳 ask_player 也是重大決定：玩家明說就執行；含糊時先問，確認後其他驗證照常（夾值）', async () => {
    const big: GameModule = {
      id: 'test.big',
      name: '大額',
      tier: 'common',
      dependencies: ['test.energy'],
      validators: [{ id: 'big', appliesTo: ['modify_energy'], check: (_ctx, c) => (Number(c.params.delta) <= -25 ? { ok: false, severity: 'ask_player', reason: '一次掉這麼多精力要你同意' } : { ok: true }) }],
    }
    // 回答確認卡的那一輪沒有打字：不做意圖解析（ADR 0043），所以只有兩個意圖解析的回應
    const { session } = testSession({ intent: inSequence('{"commands":[{"type":"modify_energy","params":{"delta":-40},"ask":true}]}', '{"commands":[{"type":"modify_energy","params":{"delta":-40}}]}'), narration: NAR, extraction: '{}' }, [energyFixture, big])
    const r = await runTurn(session, '拚命？')
    expect(r.pending[0]).toMatchObject({ title: '精力變化', summary: '一次掉這麼多精力要你同意' })
    expect(fixture(session).energy).toBe(80)
    await runTurn(session, '', { commands: [answerCommand(session.state.pending[0]!.id, 'confirm')] })
    expect(fixture(session).energy).toBe(40) // 確認後照原本的值執行（一次變多少不設上限，ADR 0021）
    await runTurn(session, '拚命！')
    expect(fixture(session).energy).toBe(0) // 玩家明說：直接執行（精力夾在值域 0–100）
  })

  it('確認時重新驗證：之前就已經簽好時不會簽兩次', async () => {
    const { session } = askSession()
    await runTurn(session, '好吧……')
    const id = session.state.pending[0]!.id
    session.kernel.emit(session, 'test_contract_signed')
    const r = await runTurn(session, '', { commands: [answerCommand(id, 'confirm')] })
    expect(session.state.pending).toEqual([])
    expect(r.rejected).toEqual(['簽約：已經簽過了'])
    expect(session.state.events.filter((e) => e.type === 'test_contract_signed')).toHaveLength(1)
  })

  it('回答不是確認／拒絕時拒絕，介面看到警告、不寫進面板', async () => {
    const { session } = askSession()
    await runTurn(session, '好吧……')
    const id = session.state.pending[0]!.id
    const r = await runTurn(session, '', { commands: [{ type: 'answer', params: { requestId: id, answer: 'maybe' } }] })
    expect(r.rejected).toEqual(['回答確認：回答只能是確認或拒絕'])
    expect(r.changes.filter((c) => c.kind === 'rejected')).toEqual([])
    expect(r.warnings).toContain('沒有執行：回答確認：回答只能是確認或拒絕')
  })

  it('INV-3：確認請求、作廢與確認由事件重建（重播得到同樣的狀態）', async () => {
    const { session } = askSession()
    const base = structuredClone(session.state)
    await runTurn(session, '好吧……')
    expect(session.kernel.replay(base, session.state.events).pending).toEqual(session.state.pending)
    await runTurn(session, '先不管')
    const replayed = session.kernel.replay(base, session.state.events)
    expect(replayed.pending).toEqual([])
    expect(replayed.modules).toEqual(session.state.modules)
  })
})
