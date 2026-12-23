// M9 A 段登錄時，驗收測試（M9-stage-a）沒蓋到的：組織的新聞進同城、動態的世界資料一筆沒少（dev/work/M9-wiring.md A 段）。
// 魔都迷途的世界包與 lustincity.modules、假 AI。偶遇、主動傳訊息、上班途中的事改成 0，只留要測的那一件。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { runAction } from '../src/pipeline/actions'
import { runCrowd } from '../src/pipeline/crowd'
import { appView } from '../src/pipeline/device'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any
const XQ = 'org_xingqiao'
const INCIDENT = 'workplace_incident'

function stage(incident: number) {
  const { session: s, fake } = testSession(
    {
      intent: '{"commands":[]}',
      narration: '她照自己的步調過了這段時間。',
      extraction: JSON.stringify({ narrativeLine: '過了一會兒', facts: [] }),
      summarization: JSON.stringify({ text: '摘要。', keyFacts: [], facts: [] }),
      crowd: (r: any) =>
        [...String(r.user).matchAll(/^(\d+)｜/gm)].map((m) => JSON.stringify({ n: Number(m[1]), text: `第${m[1]}則`, tags: [], pic: 'cafe', picText: '咖啡', mood: 0 })).join('\n'),
    },
    lustincity.modules as GameModule[],
    {
      world: (w: World): World => {
        const x = structuredClone(any(w))
        for (const e of x.modules.organization.events) e.chance = e.id === INCIDENT ? incident : 0
        for (const t of x.modules.encounters.tables) t.chance = 0
        x.modules.phone.proactive = { ...x.modules.phone.proactive, perDay: 0 }
        for (const p of Object.values<any>(x.modules.phone.people ?? {})) delete p.perDay
        x.start.locationId = 'fsic_15f_studio'
        return x
      },
    },
  )
  const ui = (type: string, params: object = {}) => runTurn(s, '', { commands: [{ type, params: any(params) }] })
  return { s, fake, ui, wait: (minutes: number) => ui('wait', { minutes }) }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const cityNews = (s: Session) => any(s.state.modules.feed).seeds.filter((x: any) => x.tab === 'city' && x.id.startsWith('fn:org:'))

/** 簽助理約、上一班（組織事件在上班時擲） */
async function workOneShift(x: ReturnType<typeof stage>) {
  const org = q(x.s, 'organization.get', XQ)
  const p = org.positions.find((y: any) => y.id === 'assistant')
  const offer = { template: p.contract, party: XQ, partyName: org.name, position: 'assistant', positionTitle: p.title, terms: q(x.s, 'organization.terms', XQ) }
  resolveCommands(x.s, [any({ id: 'sys.offer', type: 'offer_contract', params: offer, source: 'system', tier: 2 })], { ambient: false })
  await x.ui('sign_contract', { offer: q(x.s, 'contract.offers').find((y: any) => y.party === XQ).id })
  await x.wait(3 * 60)
  expect((await runAction(x.s, 'occupation.work')).rejected).toEqual([])
}

describe('M9 A 段整合', () => {
  it('上班發生的事傳出去：下一次時間推進時，同城多一則（每個看得到的平台一則、只收一次、不寫主角），打開時照它寫', async () => {
    const x = stage(1)
    await workOneShift(x)
    expect(x.s.state.events.some((e) => e.type === 'org_event')).toBe(true)
    await x.wait(60)
    const seeds = cityNews(x.s)
    const name = q(x.s, 'organization.get', XQ).name
    expect(seeds.length).toBeGreaterThan(0)
    expect(new Set(seeds.map((y: any) => y.platform)).size).toBe(seeds.length)
    for (const y of seeds) {
      expect(y.fact).toContain(name)
      expect(y.fact).not.toContain('主角')
      expect(y.who).toBe('')
    }
    await x.wait(60)
    await x.wait(60)
    expect(cityNews(x.s)).toHaveLength(seeds.length)
    const view = any(appView(x.s, 'platform.app', { key: seeds[0].platform, page: 'city' }))
    const { more } = view.blocks.find((b: any) => b.more)
    expect((await runCrowd(x.s, more.crowd, more.params)).source).toBe('ai')
    expect(x.fake.calls.filter((c) => String(c.task) === 'crowd').at(-1)!.user).toContain(seeds[0].fact)
    eachBranchReplays(x.s)
  })

  it('沒發生事就沒有新聞', async () => {
    const x = stage(0)
    await workOneShift(x)
    await x.wait(60)
    expect(cityNews(x.s)).toEqual([])
  })

  it('動態的世界資料一筆沒少；開播時段的星期是 0＝週一到 6＝週日', () => {
    const { s } = stage(0)
    const raw = any(s.world.modules).feed
    expect(s.kernel.dataProblems(s.world)).toEqual([])
    const live = raw.accounts.filter((a: any) => a.live)
    expect(live.length).toBeGreaterThan(0)
    for (const a of live)
      // 資料現在寫成一個時段的物件；M9-stage-data B 段會改成清單（空的 days 是每天）
      for (const slot of [a.live].flat()) {
        expect(slot.days.every((d: number) => Number.isInteger(d) && d >= 0 && d <= 6), a.name).toBe(true)
        expect(slot.from >= 0 && slot.from <= 23 && slot.hours > 0, a.name).toBe(true)
      }
  })
})
