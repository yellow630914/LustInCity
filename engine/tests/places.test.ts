// 地點的樹與搜尋（ADR 0085）
import { describe, expect, it } from 'vitest'
import { checkPlace, placeIndex } from '../src/world/places'
import { loadWorld } from '../src/world/load'
import { fullPacks } from './helpers'

const all = Object.values(loadWorld(fullPacks()).world.locations)
const ix = placeIndex(all)
const names = (q: string) => ix.search(q).map((p) => p.name)

describe('地點的樹與搜尋', () => {
  it('每個地點剛好出現在樹上一次；往上找得到整條路', () => {
    const seen: string[] = []
    const walk = (id?: string) => ix.inside(id).forEach((p) => (seen.push(p.id), walk(p.id)))
    walk()
    expect([...seen].sort()).toEqual(all.map((p) => p.id).sort())
    expect(ix.above('fsic_2307').map((p) => p.id)).toEqual(['fsic', 'fsic_res', 'fsic_23f'])
    expect(ix.within('fsic_23f').has('fsic_2307')).toBe(true)
    expect(ix.within('fsic_23f').has('fsic_22f')).toBe(false)
  })

  it('找得到：名稱、別名、簡體、全形、樓層的不同寫法、多個詞；名稱完全相同的排第一', () => {
    expect(names('醫院')[0]).toBe('醫院')
    expect(names('医院')[0]).toBe('醫院')
    expect(names('２３０７')[0]).toBe('2307 小開間')
    for (const q of ['15F', '15 樓', '15樓', '15f']) expect(names(q.replace(' ', ''))[0], q).toContain('15F')
    expect(names('便利店')[0]).toBe('整點便利店')
    expect(names('15F 直播')).toEqual(expect.arrayContaining(['星橋直播工作室', '棉花糖直播間']))
    expect(names('四季 小開間')).toContain('2307 小開間')
    expect(names('不存在的地方')).toEqual([])
    expect(names('  ')).toEqual([])
    // 每一個地點用自己的名稱都找得到，而且排在同名的最前面
    for (const p of all) expect(ix.search(p.name)[0]!.name).toBe(p.name)
  })

  it('壞掉的資料：上層不存在、繞回自己的都還在樹上', () => {
    const t = placeIndex([{ id: 'a', name: 'A', parentId: 'c' }, { id: 'b', name: 'B', parentId: 'a' }, { id: 'c', name: 'C', parentId: 'b' }, { id: 'd', name: 'D', parentId: 'x' }, { id: 'e', name: 'E', parentId: 'e' }])
    const seen: string[] = []
    const walk = (id?: string) => t.inside(id).forEach((p) => (seen.push(p.id), walk(p.id)))
    walk()
    expect(seen.sort()).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(t.search('a')[0]!.id).toBe('a')
  })

  it('五千個地點：建樹與搜尋都在一瞬間', () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({ id: `p${i}`, name: `${i} 號房`, ...(i ? { parentId: `p${Math.floor((i - 1) / 8)}` } : {}), description: '走廊盡頭的一間小房間，窗外看得到對面的招牌。' }))
    const t0 = performance.now()
    const t = placeIndex(many)
    expect(t.search('4999')[0]!.id).toBe('p4999')
    const t1 = performance.now()
    for (let i = 0; i < 20; i++) t.search(`${i} 招牌`)
    const t2 = performance.now()
    expect(t1 - t0).toBeLessThan(1500)
    expect((t2 - t1) / 20).toBeLessThan(100)
  })

  it('存之前檢查：名稱、上層、樓層、路程', () => {
    const p = { id: 'fsic_23f', name: '23F', description: '' }
    const why = (o: object) => { const r = checkPlace(all, { ...p, ...o }); return r.ok ? null : r.reason }
    expect(why({ name: ' ' })).toBe('請填名稱')
    expect(why({ parentId: 'fsic_2307' })).toBe('不能放進自己或自己裡面的地點')
    expect(why({ parentId: 'nowhere' })).toBe('選的上層地點不存在')
    expect(why({ level: 1.5 })).toBe('樓層要是整數')
    expect(why({ links: [{ to: 'hospital', minutes: 0 }] })).toContain('分鐘')
    expect(checkPlace(all, { ...p, aliases: [], level: undefined, links: [{ to: 'fsic_23f', minutes: 3 }, { to: 'hospital', minutes: 9 }] })).toEqual({ ok: true, place: { ...p, links: [{ to: 'hospital', minutes: 9 }] } })
  })
})
