// 世界書改開局的劇情節點（ADR 0086、INV-146）：只套在改的那個世界、那個劇本；沒改時開局一字不差。
import { describe, expect, it } from 'vitest'
import { startSeeds } from '../src/modules/common/director/data'
import { mergePacks, sanitizeWorldPack } from '../src/world/pack'
import { applyStart, startEntries } from '../src/world/start'
import { lustincity } from '../src/worlds/lustincity'

const builtin = lustincity.packs.map((p) => sanitizeWorldPack(structuredClone(p)).pack)
const world = (startEdits: unknown[] = []) =>
  mergePacks([...structuredClone(builtin), sanitizeWorldPack(JSON.parse(JSON.stringify({ format: 'lic-world', version: 1, kind: 'addon', meta: { id: 'mine', name: '玩家修改' }, startEdits }))).pack])
const e = (option: string, id: string, item: object | null, over = {}) => ({ world: 'base', option, module: 'director', list: 'seeds', id, item, ...over })
const seeds = (w: ReturnType<typeof world>, option?: string) => startSeeds({ ...w, start: applyStart(w, option ? [{ id: option }] : []) })
const rows = (w: ReturnType<typeof world>, option: string) => startEntries(w, option, 'director', 'seeds')

describe('改開局的劇情節點', () => {
  it('改、刪、加只動到那個劇本；沒寫 id 的節點也認得', () => {
    const before = seeds(world(), 'in_debt')
    expect(before).toHaveLength(2)
    const w = world([e('in_debt', 'seed1', null), e('in_debt', 'seed2', { day: 20, text: '改晚一點。' }), e('in_debt', 'mine_1', { day: 3, text: '自己加的。' })])
    expect(seeds(w, 'in_debt')).toEqual([{ id: 'seed2', day: 20, text: '改晚一點。' }, { id: 'mine_1', day: 3, text: '自己加的。' }])
    expect(rows(w, 'in_debt').map((r) => r.state)).toEqual(['removed', 'changed', 'added'])
    expect(seeds(w, 'newcomer')).toEqual(seeds(world(), 'newcomer'))
    expect(seeds(w)).toEqual(seeds(world()))
    expect(rows(w, 'newcomer').every((r) => r.state === 'same')).toBe(true)
  })

  it('沒選劇本的一般開局也能加；同時勾別的項目照樣有', () => {
    const w = world([e('', 'mine_1', { day: 3, text: '自己加的。' })])
    expect(seeds(w)).toEqual([{ id: 'mine_1', day: 3, text: '自己加的。' }])
    expect(startSeeds({ ...w, start: applyStart(w, [{ id: 'student' }]) })).toHaveLength(1)
    expect(seeds(w, 'in_debt')).toEqual(seeds(world(), 'in_debt'))
  })

  it('別的世界的修改不套；欄位不齊的略過；沒有修改時開局和原本一樣', () => {
    const plain = mergePacks(structuredClone(builtin))
    const w = world([e('in_debt', 'seed1', null, { world: 'other' }), { world: 'base' }, 5])
    expect(w.start).toEqual(plain.start)
    expect(applyStart(w, [{ id: 'in_debt' }])).toEqual(applyStart(plain, [{ id: 'in_debt' }]))
  })
})
