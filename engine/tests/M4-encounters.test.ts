// M4-encounters 的驗收測試（dev/work/M4-encounters.md；04 章 §6.3、§7；ADR 0039 §6）。
// 測試自己帶資料（e_ 開頭的地點、world.modules.encounters），不依賴四季國際中心的資料。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { undoChange } from '../src/pipeline/changes'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { allEvents } from '../src/pipeline/timeline'
import { runTurn, type CommandInput } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { encountersModule, ENCOUNTER_SCENE } from '../src/modules/common/encounters'
import { runTravel } from '../src/pipeline/map'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const at = (h: number, m = 0) => h * 60 + m

/**
 *   e_cafe ── 2 ── e_lobby ──電梯 3── e_f9（住宅區 e_res 裡）──電梯 2── e_top
 */
const PLACES = [
  { id: 'e_lobby', name: '偶遇測試大堂', description: '大堂', level: 1, links: [{ to: 'e_f9', minutes: 3, via: '電梯' }, { to: 'e_cafe', minutes: 2 }] },
  { id: 'e_res', name: '偶遇測試住宅區', description: '住宅區' },
  { id: 'e_f9', name: '偶遇測試九樓', description: '九樓', parentId: 'e_res', level: 9, links: [{ to: 'e_top', minutes: 2, via: '電梯' }] },
  { id: 'e_top', name: '偶遇測試頂樓', description: '頂樓', level: 30 },
  { id: 'e_cafe', name: '偶遇測試咖啡店', description: '咖啡店' },
]

const RIDER = '電梯裡站著提外賣的騎手'
const elevator = (entries: unknown[], chance = 1, on: unknown = { via: ['電梯'] }) => ({ tables: [{ id: 'elevator', on, chance, entries }] })
const VIGNETTE = elevator([{ id: 'rider', text: RIDER }])

function stage(o: { data?: unknown; start?: string; time?: number; seed?: number } = {}) {
  const next: { intent: unknown[]; extraction: Record<string, unknown> } = { intent: [], extraction: {} }
  const world = (w: World): World =>
    any({
      ...w,
      locations: { ...w.locations, ...Object.fromEntries(PLACES.map((p) => [p.id, p])) },
      modules: { ...(w.modules ?? {}), encounters: o.data ?? VIGNETTE },
      start: { ...w.start, locationId: o.start ?? 'e_lobby', time: o.time ?? at(10) },
    })
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '電梯門打開。',
      extraction: () => {
        const out = JSON.stringify({ narrativeLine: '搭電梯', facts: [], commands: [], ...next.extraction })
        next.extraction = {}
        return out
      },
    },
    [encountersModule as GameModule],
    { world, ...(o.seed !== undefined ? { seed: o.seed } : {}) },
  )
  const play = (intent: unknown[] = [], extraction: Record<string, unknown> = {}, input = '繼續') => {
    next.intent = [...intent]
    next.extraction = extraction
    return runTurn(s, input)
  }
  const ui = (commands: CommandInput[], input = '按下按鈕') => runTurn(s, input, { commands, intent: false })
  const count = (task: string) => fake.calls.filter((c) => c.task === task).length
  const narration = () => JSON.stringify(fake.calls.filter((c) => c.task === 'narration').at(-1))
  return { s, fake, play, ui, count, narration }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const met = (s: Session) => allEvents(s).filter((e) => e.type === 'encounter_happened')
const go = (to: string) => [{ type: 'move', params: { to } }]

describe('encounters：擲法（INV-58）', () => {
  it('機率 1 的電梯表：坐電梯一定遇到，事實是條目的文字', async () => {
    const { s, play } = stage()
    const r = await play(go('e_f9'), {}, '上九樓')
    expect(met(s)).toHaveLength(1)
    expect(any(met(s)[0]!.payload)).toMatchObject({ table: 'elevator', entry: 'rider', text: RIDER, form: 'vignette', at: 'e_f9' })
    expect(r.brief.facts).toContain(RIDER)
  })

  it('沒有交通方式的路不擲；機率 0 不擲', async () => {
    const a = stage()
    await a.play(go('e_cafe'))
    expect(met(a.s)).toHaveLength(0)
    const b = stage({ data: elevator([{ id: 'rider', text: RIDER }], 0) })
    await b.play(go('e_f9'))
    expect(met(b.s)).toHaveLength(0)
  })

  it('一次移動最多一則（兩段電梯都會中時只有第一段）', async () => {
    const { s, play } = stage()
    await play(go('e_top'))
    expect(s.state.locationId).toBe('e_top')
    expect(met(s)).toHaveLength(1)
    expect(any(met(s)[0]!.payload).at).toBe('e_f9')
  })

  it('萃取的到達不擲；撤銷那次移動不擲；讀檔與重播不再擲', async () => {
    const { s, play } = stage()
    await play([], { scene: { location: 'e_f9' } }, '搭電梯上了九樓')
    expect(s.state.locationId).toBe('e_f9')
    expect(met(s)).toHaveLength(0)
    await play(go('e_lobby'))
    expect(met(s)).toHaveLength(1)
    const moved = allEvents(s).filter((e) => e.type === 'moved').at(-1)!
    expect(undoChange(s, moved.id).ok).toBe(true)
    expect(met(s)).toHaveLength(1)
    const loaded = saveAndLoad(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
    eachBranchReplays(s)
  })

  it('同一個種子、同樣的操作：抽到同一則（確定性）', async () => {
    const data = elevator(
      [
        { id: 'a', text: '甲' },
        { id: 'b', text: '乙', weight: 3 },
        { id: 'c', text: '丙', weight: 0.5 },
      ],
      1,
    )
    const run = async () => {
      const { s, play } = stage({ data, seed: 777 })
      for (let i = 0; i < 6; i++) await play(go(i % 2 ? 'e_lobby' : 'e_f9'))
      return met(s).map((e) => any(e.payload).entry)
    }
    const first = await run()
    expect(first).toHaveLength(6)
    expect(await run()).toEqual(first)
  })
})

describe('encounters：條件', () => {
  it('時段：只在深夜的條目，白天不出現', async () => {
    const data = elevator([{ id: 'drunk', text: '喝醉的上班族靠在電梯角落', parts: ['night'] }])
    const day = stage({ data })
    await day.play(go('e_f9'))
    expect(met(day.s)).toHaveLength(0)
    const night = stage({ data, time: at(23) })
    await night.play(go('e_f9'))
    expect(met(night.s)).toHaveLength(1)
  })

  it('只發生一次', async () => {
    const { s, play } = stage({ data: elevator([{ id: 'once', text: '第一次見到新搬來的鄰居', once: true }]) })
    await play(go('e_f9'))
    await play(go('e_lobby'))
    expect(met(s)).toHaveLength(1)
    expect(q(s, 'encounters.seen', 'elevator', 'once')).toMatchObject({ count: 1 })
  })

  it('冷卻：60 分鐘內不再抽到，過了又可以', async () => {
    const { s, play, ui } = stage({ data: elevator([{ id: 'cd', text: '保潔阿姨推著車', cooldown: 60 }]) })
    await play(go('e_f9'))
    await play(go('e_lobby'))
    expect(met(s)).toHaveLength(1)
    await ui([{ type: 'wait', params: { minutes: 60, activity: '等人' } }], '等一下')
    await play(go('e_f9'))
    expect(met(s)).toHaveLength(2)
  })

  it('on.to：終點在某一區裡才擲（不限交通方式）', async () => {
    const data = elevator([{ id: 'neighbor', text: '走廊上遇到鄰居' }], 1, { to: ['e_res'] })
    const { s, play } = stage({ data })
    await play(go('e_cafe'))
    expect(met(s)).toHaveLength(0)
    await play(go('e_f9'))
    expect(met(s)).toHaveLength(1)
  })

  it('文字：{npc} 換成名稱；陣列隨機挑一句', async () => {
    const a = stage({ data: elevator([{ id: 'ken', npc: 'bartender_ken', text: '{npc}從電梯裡走出來' }]) })
    const r = await a.play(go('e_f9'))
    expect(r.brief.facts).toContain('阿Ken從電梯裡走出來')
    const b = stage({ data: elevator([{ id: 'many', text: ['甲句', '乙句'] }]) })
    await b.play(go('e_f9'))
    expect(['甲句', '乙句']).toContain(any(met(b.s)[0]!.payload).text)
  })
})

describe('encounters：短場景（交棒給正文）', () => {
  const SCENE = elevator([{ id: 'ken', npc: 'bartender_ken', form: 'scene', text: '{npc}擠進電梯，站在你旁邊', hook: '他好像有話想說' }])

  it('進入「偶遇」模式：參與者、鉤子、100–300 字的篇幅；下一輪結束', async () => {
    const { s, play, narration } = stage({ data: SCENE })
    const r = await play(go('e_f9'))
    expect(ENCOUNTER_SCENE).toBe('encounter')
    expect(s.state.scene?.mode).toBe(ENCOUNTER_SCENE)
    expect(s.state.scene?.participants).toEqual(['bartender_ken'])
    expect(r.brief.hooks ?? []).toContain('他好像有話想說')
    expect(narration()).toContain('100–300')
    await play([], {}, '跟他點個頭')
    expect(s.state.scene).toBeUndefined()
  })

  it('鉤子的 {npc} 也換成名稱（同 text）', async () => {
    const data = elevator([{ id: 'ken', npc: 'bartender_ken', form: 'scene', text: '{npc}擠進電梯', hook: '{npc}好像有話想說' }])
    const { s, play } = stage({ data })
    const r = await play(go('e_f9'))
    const name = any(met(s)[0]!.payload).text.replace('擠進電梯', '')
    expect(name).not.toContain('{npc}')
    expect(name.length).toBeGreaterThan(0)
    expect(r.brief.hooks ?? []).toContain(`${name}好像有話想說`)
    expect((r.brief.hooks ?? []).join('')).not.toContain('{npc}')
  })

  it('短場景被擋下（已經在偶遇場景裡）：事件的 form 記實際發生的 vignette，不推鉤子', async () => {
    const { s, play } = stage({ data: SCENE })
    any(s.state).scene = { mode: ENCOUNTER_SCENE, turn: 0, since: s.state.time, participants: [] }
    const r = await play(go('e_f9'))
    expect(met(s)).toHaveLength(1)
    expect(any(met(s)[0]!.payload)).toMatchObject({ entry: 'ken', form: 'vignette' })
    expect(r.brief.hooks ?? []).not.toContain('他好像有話想說')
  })

  it('安靜的一輪：小插曲寫進系統紀錄、不呼叫正文；短場景改寫正文', async () => {
    const a = stage()
    const r = any(await runTravel(a.s, 'e_f9'))
    expect(a.count('narration')).toBe(0)
    expect(r.body).toContain(RIDER)
    const b = stage({ data: SCENE })
    const r2 = any(await runTravel(b.s, 'e_f9'))
    expect(b.count('narration')).toBe(1)
    expect(r2.quiet).toBeFalsy()
  })
})

describe('encounters：資料', () => {
  it('checkData 抓得到壞資料；沒有資料時不擲', async () => {
    const bad = stage({
      data: {
        tables: [
          { id: 't', chance: 2, entries: [{ id: 'x', text: '' }, { id: 'x', text: '重複', weight: 0 }] },
          { id: 't', chance: 0.5, on: { to: ['nowhere'] }, entries: [{ id: 'y', text: '{npc}來了', form: 'scene' }, { id: 'z', text: '人', npc: 'nobody', parts: ['noon'] }] },
        ],
      },
    })
    expect(any(bad.s.kernel).dataProblems(bad.s.world).length).toBeGreaterThanOrEqual(6)
    const none = stage({ data: {} })
    await none.play(go('e_f9'))
    expect(met(none.s)).toHaveLength(0)
  })
})
