// 主角頁的資料（使用者 2026-12-26）：部位格子、圖示格子、刺青位置、經歷分類；只有認識的人才照作息出現。
import { describe, expect, it } from 'vitest'
import { presentNpcIds } from '../src/pipeline/context'
import { availablePanels, statusTabs } from '../src/pipeline/panels'
import { mergePacks, sanitizeWorldPack } from '../src/world/pack'
import { lustincity } from '../src/worlds/lustincity'
import { testSession, fullPacks } from './helpers'

const any = (x: unknown) => x as any
const world = () => mergePacks(structuredClone(fullPacks().map((p) => sanitizeWorldPack(p).pack)))
const open = (edit?: (w: any) => void) => testSession({}, lustincity.modules, { schedules: true, world: () => { const w = world(); edit?.(w); return w } }).session
const panel = (s: any, id: string, scope: 'game' | 'person' = 'game') => availablePanels(s, scope, scope === 'person' ? 'pc' : undefined).find((p) => p.id === id)!

describe('主角頁', () => {
  it('穿著：每個部位一格，列用 slot 對得上；衣物三節共用', () => {
    const s = open()
    const p = panel(s, 'wardrobe.closet')
    expect(p.hero).toEqual({ title: '穿著' })
    const worn = p.sections.find((x) => x.id === 'worn')!
    expect(worn.layout).toBe('slots')
    const ids = new Set(worn.slots!.map((x) => x.id))
    expect(ids.size).toBeGreaterThan(10)
    for (const sec of p.sections.filter((x) => ['worn', 'available', 'away'].includes(x.id))) for (const r of sec.rows) if (r.slot) for (const x of r.slot) expect(ids.has(x)).toBe(true)
    expect(worn.rows.some((r) => r.slot)).toBe(true)
  })
  it('刺青紋身：沒有圖案也列出每個位置，私密的收起；不出現在狀態欄', () => {
    const s = open()
    const p = panel(s, 'tattoos.spots')
    expect(p.hero).toMatchObject({ only: true })
    expect(p.sections.map((x) => [x.id, !!x.collapsed])).toEqual([['spots', false], ['intimate', true]])
    expect(p.sections[0]!.slots!.length + p.sections[1]!.slots!.length).toBeGreaterThan(20)
    expect(statusTabs(s).flatMap((t) => t.panels).some((x) => x.id === 'tattoos.spots')).toBe(false)
  })
  it('物品：圖示格子；正在穿的另外收一節、不能丟', () => {
    const p = panel(open(), 'inventory.items')
    expect(p.sections[0]).toMatchObject({ id: 'carried', layout: 'tiles' })
    expect(p.sections.flatMap((x) => (x.layout === 'tiles' ? x.rows.filter((r) => r.id !== 'none') : [])).every((r) => !!r.glyph)).toBe(true)
    const on = p.sections.find((x) => x.id === 'on')!
    expect(on.collapsed).toBe(true)
    expect(on.rows.flatMap((r) => r.buttons ?? []).some((b) => b.label === '丟掉')).toBe(false)
  })
  it('經歷照四類分節；舊的沒有分類當生活', () => {
    const s = open()
    any(s.state.modules).body.experiences.push(
      { key: 'a', context: '第一次加班', first: 600, count: 1, last: 600 },
      { key: 'b', context: '第一次開播', kind: '直播', first: 700, count: 2, last: 900 },
      { key: 'c', context: '第一次陪客人', kind: '服務', with: '周總', first: 800, count: 1, last: 800 },
    )
    const p = panel(s, 'body.experiences', 'person')
    expect(p.sections.map((x) => x.title)).toEqual(['生活', '直播', '服務'])
    expect(p.sections[2]!.rows[0]!.sub).toContain('周總')
  })
  it('knownOnly：認識了才照作息出現', () => {
    const edit = (w: any) => void Object.assign(w.characters.creditor_wei, { locationId: w.start.locationId, knownOnly: true })
    const s = open(edit)
    expect(presentNpcIds(s)).not.toContain('creditor_wei')
    any(s.state.npcs).creditor_wei = { id: 'creditor_wei', name: '魏德昌', age: 46, description: '', facts: [], origin: 'world' }
    expect(presentNpcIds(s)).toContain('creditor_wei')
  })
})
