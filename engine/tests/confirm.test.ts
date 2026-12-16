// M1-confirm：玩家確認（01 章 §3.6）。系統可以施壓，不能替玩家按下確認。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import type { GameModule } from '../src/kernel/types'
import { answerCommand } from '../src/pipeline/changes'
import { runTurn } from '../src/pipeline/turn'
import { energyFixture, type EnergyFixtureState } from '../src/testing/fixtures'
import { saveAndLoad, testSession } from './helpers'

const NAR = '經理把合約推到你面前，指尖在簽名欄上敲了兩下。'.repeat(4)
const SIGN = '{"commands":[{"type":"sign_contract","params":{}}]}'
const NONE = '{"commands":[]}'
const fixture = (s: { state: { modules: Record<string, unknown> } }) => s.state.modules['test.energy'] as EnergyFixtureState

function signSession(extraction = '{}') {
  return testSession({ intent: inSequence(SIGN, NONE), narration: NAR, extraction }, [energyFixture])
}

describe('M1-confirm：確認請求存在狀態裡', () => {
  it('INV-7：意圖提出的簽約只存成請求，不執行；正文被告知還沒發生；存讀檔後還在', async () => {
    const { session, fake } = signSession()
    const r = await runTurn(session, '我簽')
    expect(fixture(session).signed).toBe(false)
    expect(r.pending).toHaveLength(1)
    const req = session.state.pending[0]!
    expect(req).toMatchObject({ title: '簽署：測試合約', summary: '簽了就不能反悔', consequences: ['每天要上工'], turn: 1 })
    expect(req.command).toMatchObject({ type: 'sign_contract', source: 'intent' })
    expect(r.brief.pending).toEqual(['簽署：測試合約：簽了就不能反悔'])
    expect(fake.calls.find((c) => c.task === 'narration')!.user).toContain('等待玩家確認')
    // 面板：等待確認的請求附回答用的 id
    expect(r.changes.find((c) => c.kind === 'pending')).toMatchObject({ requestId: req.id, text: '需要確認：簽署：測試合約', undoable: false })

    const loaded = saveAndLoad(session)
    expect(loaded.state.pending).toEqual(session.state.pending)
    // 下一輪沒有回答：請求繼續等待，正文仍被告知
    const r2 = await runTurn(loaded, '先想想')
    expect(loaded.state.pending).toHaveLength(1)
    expect(r2.brief.pending).toHaveLength(1)
  })

  it('確認：在下一輪以「已確認」執行，結果進判定摘要；結果記在玩家帳上，不能撤銷', async () => {
    const { session } = signSession()
    await runTurn(session, '我簽')
    const id = session.state.pending[0]!.id
    const loaded = saveAndLoad(session)
    const r = await runTurn(loaded, '', { commands: [answerCommand(id, 'confirm')] })
    expect(fixture(loaded).signed).toBe(true)
    expect(loaded.state.pending).toEqual([])
    expect(r.brief.facts).toEqual(['玩家確認：簽署：測試合約', '簽了約'])
    expect(r.brief.pending).toBeUndefined()
    const types = r.record.ownedEventIds.map((eid) => loaded.state.events.find((e) => e.id === eid)!.type)
    expect(types.indexOf('confirmed')).toBeLessThan(types.indexOf('contract_signed'))
    const signed = loaded.state.events.find((e) => e.type === 'contract_signed')!
    expect(signed.source).toBe('ui')
    expect(r.changes.map((c) => c.text)).toEqual(expect.arrayContaining(['確認：簽署：測試合約', '簽下測試合約']))
    expect(r.changes.every((c) => !c.undoable)).toBe(true)
    // 原本那一輪的請求在面板上不再是「等待中」
    const first = loaded.state.events.find((e) => e.type === 'confirmation_requested')!
    expect(loaded.kernel.changeLines(loaded.kernel.ctx(loaded), [first])[0]!.kind).toBe('change')
  })

  it('拒絕：產生 declined 事件，由提出指令的模組決定後果', async () => {
    const { session } = signSession()
    await runTurn(session, '我簽')
    const id = session.state.pending[0]!.id
    const r = await runTurn(session, '我不簽', { commands: [answerCommand(id, 'decline')] })
    expect(fixture(session).signed).toBe(false)
    expect(fixture(session).declined).toBe(1)
    expect(session.state.pending).toEqual([])
    const declined = session.state.events.find((e) => e.type === 'declined')!
    expect(declined.payload).toMatchObject({ requestId: id, title: '簽署：測試合約' })
    expect(r.brief.facts).toEqual(['玩家拒絕：簽署：測試合約', '對方臉色沉了下來'])
    expect(r.changes.map((c) => c.text)).toEqual(expect.arrayContaining(['拒絕：簽署：測試合約', '對方記下你拒絕了']))
  })

  it('INV-7：萃取或 AI 來源都不能讓需要確認的指令生效', async () => {
    let pendingId = ''
    const answer = () => ({ type: 'answer', params: { requestId: pendingId, answer: 'confirm' } })
    const { session: s2 } = testSession(
      {
        intent: () => (pendingId ? JSON.stringify({ commands: [answer()] }) : SIGN),
        narration: NAR,
        extraction: () => (pendingId ? JSON.stringify({ commands: [answer(), { type: 'sign_contract', params: {} }] }) : '{}'),
      },
      [energyFixture],
    )
    await runTurn(s2, '我簽')
    pendingId = s2.state.pending[0]!.id
    const r = await runTurn(s2, '我已經簽好了')
    expect(fixture(s2).signed).toBe(false)
    expect(s2.state.pending.map((p) => p.id)).toEqual([pendingId])
    expect(r.rejected.filter((x) => x.includes('不能由'))).toHaveLength(3) // 意圖的 answer、萃取的 answer 與 sign_contract
    expect(r.changes.filter((c) => c.kind === 'rejected')).toHaveLength(3)
  })

  it('回答不存在的請求、或回答不是確認／拒絕時拒絕；確認時重新驗證', async () => {
    const { session } = signSession()
    await runTurn(session, '我簽')
    const id = session.state.pending[0]!.id
    const r1 = await runTurn(session, '', { commands: [{ type: 'answer', params: { requestId: 'cf999', answer: 'confirm' } }, { type: 'answer', params: { requestId: id, answer: 'maybe' } }] })
    expect(r1.rejected).toHaveLength(2)
    expect(session.state.pending).toHaveLength(1)
    // 介面送的指令被拒絕：不寫進變化面板，改成警告
    expect(r1.changes.filter((c) => c.kind === 'rejected')).toEqual([])
    expect(r1.warnings.filter((w) => w.startsWith('沒有執行：'))).toHaveLength(2)
    // 確認之前就已經簽好（例：別的路徑）→ 確認時驗證不過，不會簽兩次
    session.kernel.emit(session, 'contract_signed')
    const r2 = await runTurn(session, '', { commands: [answerCommand(id, 'confirm')] })
    expect(session.state.pending).toEqual([])
    expect(r2.rejected).toEqual(['sign_contract：已經簽過了'])
    expect(session.state.events.filter((e) => e.type === 'contract_signed')).toHaveLength(1)
  })

  it('驗證規則回傳 ask_player 時走同一套確認；確認後其他驗證照常（夾值）', async () => {
    const big: GameModule = {
      id: 'test.big',
      name: '大額',
      tier: 'common',
      dependencies: ['test.energy'],
      validators: [{ id: 'big', appliesTo: ['modify_energy'], check: (_ctx, c) => (Number(c.params.delta) <= -25 ? { ok: false, severity: 'ask_player', reason: '一次掉這麼多精力要你同意' } : { ok: true }) }],
    }
    const { session } = testSession({ intent: inSequence('{"commands":[{"type":"modify_energy","params":{"delta":-40}}]}', NONE), narration: NAR, extraction: '{}' }, [energyFixture, big])
    const r = await runTurn(session, '拚命')
    expect(r.pending[0]).toMatchObject({ title: '正文中精力明顯變化時記下', summary: '一次掉這麼多精力要你同意' })
    expect(fixture(session).energy).toBe(80)
    await runTurn(session, '', { commands: [answerCommand(session.state.pending[0]!.id, 'confirm')] })
    expect(fixture(session).energy).toBe(50) // 先夾到 -30 才問；確認後以夾過的值執行
  })

  it('INV-3：確認請求由事件重建（重播得到同樣的 pending）', async () => {
    const { session } = signSession()
    const base = structuredClone(session.state)
    await runTurn(session, '我簽')
    expect(session.kernel.replay(base, session.state.events).pending).toEqual(session.state.pending)
    await runTurn(session, '', { commands: [answerCommand(session.state.pending[0]!.id, 'confirm')] })
    const replayed = session.kernel.replay(base, session.state.events)
    expect(replayed.pending).toEqual([])
    expect(replayed.modules).toEqual(session.state.modules)
  })
})
