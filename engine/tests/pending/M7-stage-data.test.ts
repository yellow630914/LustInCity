// M7-stage-data 的驗收測試（dev/work/M7-stage-data.md；D10）：大樓裡多兩個人物。做完移到 engine/tests/。
// 使用者之後會自由增減、修改人物，所以不寫死任何人的 id、名字與所在地（地下一樓與大堂各要有人只在交件時人工確認）；
// 只有「比 M6 多了兩個」這一條是這張工單的，移到 engine/tests/ 時刪掉那一個 it。
// 跑法（engine/）：npx vitest run tests/pending/M7-stage-data.test.ts

import { describe, expect, it } from 'vitest'
import { checkAge } from '../../src/core/validate'
import { nameKey } from '../../src/world/names'
import { dataPath, readJson } from '../helpers'

type Person = { id: string; name: string; age: unknown; description: string; aliases?: string[]; locationId?: string }
const base = readJson(dataPath('base.json')) as { characters: Person[]; locations: { id: string }[]; start: { npcIds: string[] }; modules: unknown }

/** M6 交件時的人物數：這一條移到 engine/tests/ 時刪掉 */
const M6_COUNT = 7

describe('世界包的人物', () => {
  it('（只在這張工單驗）比 M6 多兩個人物；開局名單沒有變', () => {
    expect(base.characters.length).toBe(M6_COUNT + 2)
    expect(base.start.npcIds).toEqual(['roommate_zhou'])
    // 新的兩個人不被別的資料引用：玩家隨時可以改掉或拿掉
    const rest = JSON.stringify([base.locations, base.start, base.modules])
    for (const c of base.characters.slice(M6_COUNT)) for (const word of [c.id, c.name]) expect(rest, word).not.toContain(word)
  })

  it('每個人物：年齡是通過檢查的數字、有描述、所在地存在；id 不重複，名字與稱呼互不相同', () => {
    const places = new Set(base.locations.map((l) => l.id))
    const ids = base.characters.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    const names = base.characters.flatMap((c) => [c.name, ...(c.aliases ?? [])]).map(nameKey)
    expect(new Set(names).size).toBe(names.length)
    for (const c of base.characters) {
      expect(checkAge(c.age), c.id).toEqual({ ok: true })
      expect(c.description.trim().length, c.id).toBeGreaterThan(0)
      if (c.locationId) expect(places.has(c.locationId), c.id).toBe(true)
    }
  })
})
