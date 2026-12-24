// 故事裡的房子：魔都迷途的世界資料（dev/work/rules-housing.md B 段；ADR 0064）。
// 一般租約的範本、modules.housing.story，和用真的世界資料走一遍：2107 談好 → 簽約 → 刷卡上樓 → 睡覺 → 退租。

import { describe, expect, it } from 'vitest'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { lustincity } from '../src/worlds/lustincity'
import { dataPath, eachBranchReplays, readJson, testSession } from './helpers'

const any = (x: unknown) => x as any
const raw = () => readJson(dataPath('base.json'))
const game = () => testSession({}, lustincity.modules).session
let n = 0
const cmd = (source: string, type: string, params: Record<string, unknown>) => any({ id: `${source}.${type}.${++n}`, type, params, source, tier: source === 'ui' ? 1 : 2 })
const run = (s: Session, ...cmds: unknown[]) => resolveCommands(s, cmds as any, { ambient: false })
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const items = (s: Session) => (q(s, 'inventory.items') as { def: string; ref?: string }[]).filter((i) => i.def === 'card_resident')
const total = (s: Session) => any(s.state.modules.economy).accounts.reduce((a: number, x: any) => a + x.balance, 0)

describe('一般租約與 story 資料', () => {
  it('資料沒有問題', () => {
    const s = game()
    expect(s.kernel.dataProblems(s.world)).toEqual([])
  })

  it('story 用到的範本、區域、卡都在', () => {
    const d = raw()
    const story = d.modules.housing.story
    expect(story).toEqual({
      lease: 'lease_story',
      containers: [{ name: '{place}的衣櫃', kind: 'wardrobe' }, { name: '{place}的收納', kind: 'storage' }],
      cards: [{ in: 'fsic_res', card: 'card_resident' }],
    })
    const t = d.modules.contract.templates.find((x: any) => x.id === story.lease)
    expect(t).toMatchObject({ kind: 'lease', title: '一般租約', days: 7, readMinutes: 5 })
    expect(t.clauses.map((c: any) => [c.number, c.type, c.params])).toEqual([
      ['1.1', 'rent', { amount: 3500, prepay: 1 }],
      ['1.2', 'deposit', { amount: 3500 }],
      ['2.1', undefined, undefined],
    ])
    const s = game()
    expect(s.world.locations.fsic_res).toBeDefined()
    expect(d.modules.inventory.items.map((x: any) => x.id)).toContain('card_resident')
  })

  it('內建五處的資料沒動', () => {
    expect(Object.keys(raw().modules.housing.places).sort()).toEqual(['fsic_2209', 'fsic_2307', 'midtown_flat', 'old_compound', 'university_dorm'])
  })

  it('2107：談好、簽約、刷卡上樓、睡覺、退租', () => {
    const s = game()
    run(s, cmd('extraction', 'earn', { amount: 30000, what: '積蓄', account: 'bank' }))
    s.state.locationId = 'fsic_1f'
    expect(run(s, cmd('extraction', 'note_lease', { place: '2107', inside: 'fsic_22f', rent: 3900, deposit: 7800, prepay: 1, landlord: '仲介小王' })).rejected).toEqual([])
    const offer = q(s, 'contract.offers')[0]
    expect(offer).toMatchObject({ template: 'lease_story', title: '2107 租約' })
    const id = offer.subject as string
    expect(run(s, cmd('ui', 'move', { to: id })).rejected).not.toEqual([])
    const before = total(s)
    expect(run(s, cmd('ui', 'sign_contract', { offer: offer.id })).rejected).toEqual([])
    expect(total(s)).toBe(before - 11700)
    expect(items(s)).toHaveLength(1)
    expect(run(s, cmd('ui', 'move', { to: id })).rejected).toEqual([])
    expect(s.state.locationId).toBe(id)
    expect(run(s, cmd('ui', 'sleep', { hours: 8 })).rejected).toEqual([])
    const c = q(s, 'contract.active', '仲介小王')[0]
    expect(run(s, cmd('ui', 'terminate_contract', { contract: c.id })).rejected).toEqual([])
    expect(q(s, 'housing.homes')).toEqual(['old_compound'])
    expect(items(s)).toEqual([])
    eachBranchReplays(s)
  })
})
