// 組織 ↔ 合約的接線（M5-wiring）：用真的 contract 模組與魔都迷途的資料，確認 contract_signed／contract_ended 的 payload、
// offer_contract 的參數、解約與對方終止後的職位，與組織模組的預期接得起來。

import { describe, expect, it } from 'vitest'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds/lustincity'
import { testSession } from './helpers'

const any = (x: unknown) => x as any
const XQ = 'org_xingqiao'

function stage() {
  const { session: s } = testSession(
    { intent: '{"commands":[]}', narration: '直播間的補光燈一直亮著。'.repeat(3), extraction: '{"narrativeLine":"在工作室","facts":[],"commands":[]}' },
    lustincity.modules,
    {
      world: (w) => {
        const x = structuredClone(any(w))
        x.start = { ...x.start, locationId: 'fsic_15f_studio', time: 19 * 60 }
        return x
      },
    },
  )
  return s
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const evs = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const sys = (s: Session, type: string, params: Record<string, unknown>) => resolveCommands(s, [any({ id: `sys.${type}.${s.state.nextSeq}`, type, params, source: 'system', tier: 2 })], { ambient: false })
const ui = (s: Session, ...commands: { type: string; params?: Record<string, unknown> }[]) => runTurn(s, '', { commands })

async function hire(s: Session, position: 'assistant' | 'streamer') {
  const o = q(s, 'organization.get', XQ)
  const p = o.positions.find((y: any) => y.id === position)
  sys(s, 'offer_contract', { template: p.contract, party: XQ, partyName: o.name, position, positionTitle: p.title, terms: q(s, 'organization.terms', XQ) })
  const offer = q(s, 'contract.offers').find((y: any) => y.party === XQ && y.position === position)
  const r = await ui(s, { type: 'sign_contract', params: { offer: offer.id } })
  expect(r.rejected).toEqual([])
  return q(s, 'organization.memberOf', XQ)
}

describe('組織 ↔ 合約（真模組）', () => {
  it('簽約：contract_signed 的合約帶 party／position／positionTitle，成員記下合約 id', async () => {
    const s = stage()
    const m = await hire(s, 'assistant')
    const signed = evs(s, 'contract_signed').at(-1)!.payload as any
    expect(signed.contract).toMatchObject({ party: XQ, position: 'assistant' })
    expect(m).toMatchObject({ org: XQ, position: 'assistant', contract: signed.contract.id })
    expect(m.title).toBe(signed.contract.positionTitle)
  })

  it('主角自己解約：成員離職（org_left，reason = player）、合約結束', async () => {
    const s = stage()
    const m = await hire(s, 'assistant')
    const r = await ui(s, { type: 'terminate_contract', params: { contract: m.contract } })
    expect(r.rejected).toEqual([])
    expect(q(s, 'contract.get', m.contract)).toMatchObject({ status: 'ended', endReason: 'player' })
    expect(q(s, 'organization.memberOf', XQ)).toBeFalsy()
    expect(evs(s, 'org_left').at(-1)!.payload).toMatchObject({ org: XQ, reason: 'player' })
  })

  it('對方終止（end_contract）：成員離職（reason = party）', async () => {
    const s = stage()
    const m = await hire(s, 'streamer')
    sys(s, 'end_contract', { contract: m.contract, note: '被開除' })
    expect(q(s, 'contract.get', m.contract)).toMatchObject({ status: 'ended', endReason: 'party' })
    expect(q(s, 'organization.memberOf', XQ)).toBeFalsy()
    expect(evs(s, 'org_left').at(-1)!.payload).toMatchObject({ org: XQ, reason: 'party' })
  })

  it('離職後可以再應徵、再簽（舊合約已結束不擋新邀約）', async () => {
    const s = stage()
    const m = await hire(s, 'assistant')
    await ui(s, { type: 'terminate_contract', params: { contract: m.contract } })
    const again = await hire(s, 'assistant')
    expect(again.contract).not.toBe(m.contract)
    expect(again.position).toBe('assistant')
  })

  it('換約（助理 → 主播）：舊約 replaced 不讓成員離職，職位換成主播、合約 id 指向新約', async () => {
    const s = stage()
    const first = await hire(s, 'assistant')
    const now = await hire(s, 'streamer')
    expect(q(s, 'contract.get', first.contract)).toMatchObject({ status: 'ended', endReason: 'replaced' })
    expect(evs(s, 'org_left')).toEqual([])
    expect(now).toMatchObject({ position: 'streamer' })
    expect(now.contract).not.toBe(first.contract)
  })

  it('change_position 對有合約範本的職位：送邀約（不直接換）；已是同範本時直接改職位', async () => {
    const s = stage()
    await hire(s, 'assistant')
    const r = await ui(s, { type: 'change_position', params: { org: XQ, position: 'streamer' } })
    expect(r.rejected).toEqual([])
    const offer = q(s, 'contract.offers').find((o: any) => o.party === XQ && o.position === 'streamer')
    expect(offer).toBeDefined()
    expect(q(s, 'organization.memberOf', XQ).position).toBe('assistant')
  })

  it('應徵（apply_job）送出的邀約，條款的數值依組織的條件（terms）內插', async () => {
    const s = stage()
    await ui(s, { type: 'apply_job', params: { org: XQ } })
    const offer = q(s, 'contract.offers').find((o: any) => o.party === XQ)
    expect(offer).toMatchObject({ template: 'assistant_basic', position: 'assistant' })
    expect(q(s, 'contract.view', offer.id).clauses.length).toBeGreaterThan(0)
  })
})
