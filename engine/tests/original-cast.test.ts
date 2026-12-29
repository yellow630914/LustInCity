// 內建世界沒有人物；原本的人物是附帶的世界包，預設不勾（ADR 0085、INV-145）
import { describe, expect, it } from 'vitest'
import { worldProblems } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { mergePacks, sanitizeWorldPack } from '../src/world/pack'
import { applyStart } from '../src/world/start'
import { lustincity } from '../src/worlds/lustincity'
import { fullBase, testSession } from './helpers'

const packs = (...more: unknown[]) => [...lustincity.packs, ...more].map((p) => sanitizeWorldPack(structuredClone(p)).pack)
const empty = () => mergePacks(packs())
const cast = lustincity.extras![0] as any
const ids: string[] = cast.characters.map((c: any) => c.id)

describe('內建世界沒有人物', () => {
  it('沒有人物、沒有誰的家，也沒有哪裡還提到他們；資料沒有問題', () => {
    const w = empty()
    expect(Object.keys(w.characters)).toEqual([])
    expect(Object.values(w.locations).filter((l) => l.homeOf)).toEqual([])
    expect(worldProblems(w, lustincity.modules)).toEqual([])
    const text = JSON.stringify(lustincity.packs[0])
    for (const c of cast.characters) for (const x of [`"${c.id}"`, c.name]) expect(text, x).not.toContain(x)
  })

  it('每個開局都開得了、沒有人物，玩一輪；正文寫到的人照樣建檔', async () => {
    const options = empty().start!.options!.filter((o) => o.scenario)
    expect(options.length).toBe(6)
    for (const id of [undefined, ...options.map((o) => o.id)]) {
      const w = empty()
      w.start = applyStart(w, id ? [{ id }] : [])
      const { session: s } = testSession({ intent: '{"commands":[]}', narration: '門口站著一個女人，說她叫吳秀英。', extraction: JSON.stringify({ narrativeLine: '見到吳秀英', characters: [{ new: true, name: '吳秀英', age: 52, description: '麵館老闆娘。', role: 'present' }], npcNotes: [{ id: '吳秀英', note: '在巷口賣麵二十年' }] }) }, lustincity.modules, { world: () => w })
      expect(Object.keys(s.state.npcs), String(id)).toEqual([])
      const r = await runTurn(s, '看看四周')
      const [who] = Object.values(s.state.npcs)
      expect(who?.name).toBe('吳秀英')
      // 剛建檔的人，筆記的 id 寫成名字也記得到
      expect(r.warnings.filter((x) => x.includes('不在名單上'))).toEqual([])
      expect(JSON.stringify(who!.facts)).toContain('賣麵二十年')
    }
  })

  it('疊上原本的人物：24 人、住處、寫到他們的開局都回來，資料沒有問題', () => {
    const w = mergePacks(packs(cast))
    expect(Object.keys(w.characters)).toEqual(ids)
    expect(worldProblems(w, lustincity.modules)).toEqual([])
    expect(w.start!.npcIds).toContain('roommate_zhou')
    expect(w.calendar).toEqual(empty().calendar)
    // 測試用的 fullBase 和真的疊起來一樣
    const same = mergePacks([sanitizeWorldPack(fullBase()).pack, ...packs().slice(1)])
    const keyed = (x: any) => ({ ...x, meta: null, start: x.start })
    expect(keyed(same)).toEqual(keyed(w))
  })
})
