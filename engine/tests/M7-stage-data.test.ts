// M7-stage-data 的驗收測試（dev/work/M7-stage-data.md；D10）：世界包人物的基本檢查。
// 使用者之後會自由增減、修改人物，所以不寫死人數，也不寫死任何人的 id、名字與所在地。

import { describe, expect, it } from 'vitest'
import { checkAge } from '../src/core/validate'
import { nameKey } from '../src/world/names'
import { dataPath, readJson } from './helpers'

type Person = { id: string; name: string; age: unknown; description: string; aliases?: string[]; locationId?: string }
const base = readJson(dataPath('base.json')) as { characters: Person[]; locations: { id: string }[] }

describe('世界包的人物', () => {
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
