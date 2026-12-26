// 內建人物的作息（使用者 2026-12-26）：每個人都有住處，上班地點在營業時間裡；某個劇本才有的人認識了才自己出現。
import { describe, expect, it } from 'vitest'
import { presentNpcIds } from '../src/pipeline/context'
import { usualPlace } from '../src/world/schedule'
import { lustincity } from '../src/worlds/lustincity'
import { mapView } from '../src/pipeline/map'
import { moduleCtx } from '../src/pipeline/session'
import { testSession } from './helpers'

const open = () => testSession({}, lustincity.modules, { schedules: true }).session
const at = (day: number, hour: number) => ((day - 1) * 24 + hour) * 60
const HOURS = [3, 7, 12, 20, 23]

describe('內建人物的作息', () => {
  it('每個人每個時段都有地方在，地點都存在；資料檢查沒有問題', () => {
    const s = open()
    expect(s.kernel.dataProblems(s.world)).toEqual([])
    const all = Object.values(s.world.characters)
    expect(all.length).toBe(24)
    for (const c of all) for (let d = 1; d <= 7; d++) for (const h of HOURS) expect(s.world.locations[usualPlace(s.world, c, at(d, h))!], c.id).toBeDefined()
  })
  it('上班的地方那時候開著', () => {
    const s = open()
    const closed: string[] = []
    for (const c of Object.values(s.world.characters))
      for (let d = 1; d <= 7; d++) for (const h of HOURS) {
        const place = usualPlace(s.world, c, at(d, h))!
        if (moduleCtx(s).query('hours.isOpen', place, at(d, h)) === false) closed.push(`${c.name} ${place} ${h}`)
      }
    expect([...new Set(closed)]).toEqual([])
  })
  it('大堂：白天是物業經理，晚上是酒保，深夜是保安', () => {
    const s = open()
    s.state.locationId = 'fsic_1f'
    const who = (h: number) => { s.state.time = at(2, h); return presentNpcIds(s) }
    expect(who(12)).toEqual(['manager_gu'])
    expect(who(20)).toEqual(['bartender_ken'])
    expect(who(23).sort()).toEqual(['bartender_ken', 'guard_liang'])
    expect(who(3)).toEqual(['guard_liang'])
  })
  it('沒選那個劇本：走進他工作的地方不會遇到有舊交情的人', () => {
    const s = open()
    s.state.locationId = 'loan_office'
    s.state.time = at(2, 12)
    expect(presentNpcIds(s)).toEqual([])
  })
  it('別人的住家：不認識時地圖不列；認識了、人在那裡或來過才列；別的地點照列', () => {
    const s = open()
    const shown = () => mapView(s).map((n) => n.id)
    const homes = Object.values(s.world.locations).filter((l) => l.homeOf)
    expect(homes.length).toBe(17)
    for (const h of homes) expect(shown(), h.id).not.toContain(h.id)
    expect(shown().length).toBe(Object.keys(s.world.locations).length - homes.length)
    ;(s.state.npcs as any).manager_gu = { id: 'manager_gu', name: '顧明遠', age: 45, description: '', facts: [], origin: 'world' }
    expect(shown()).toContain('home_gu')
    expect(shown()).not.toContain('home_he')
    s.state.locationId = 'home_he'
    expect(shown()).toContain('home_he')
    s.state.locationId = 'old_compound'
    s.state.records.push({ location: 'home_he', characters: [], time: 600, facts: [] } as any)
    expect(shown()).toContain('home_he')
  })
})
