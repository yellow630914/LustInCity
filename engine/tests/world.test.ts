import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checkAge } from '../src/core/validate'
import { selectLore } from '../src/world/lore'
import { loadWorld } from '../src/world/load'
import { applyNameMap, sanitizeWorldPack } from '../src/world/pack'
import { importSillyTavern } from '../src/world/st'
import { dataPath, readJson } from './helpers'

describe('年齡驗證', () => {
  it.each([
    [18, true],
    [30, true],
    [17, false],
    [undefined, false],
    ['20', false],
  ])('%s → %s', (age, ok) => expect(checkAge(age).ok).toBe(ok))

  it('世界包中年齡不合格或缺少的角色被略過', () => {
    const { pack, problems } = sanitizeWorldPack({
      format: 'lic-world',
      meta: { id: 't' },
      characters: [
        { id: 'a', name: 'A', age: 25 },
        { id: 'b', name: 'B', age: 16 },
        { id: 'c', name: 'C' },
      ],
    })
    expect(pack.characters.map((c) => c.id)).toEqual(['a'])
    expect(problems).toHaveLength(2)
  })
})

describe('世界包', () => {
  it('後面的包以 id 覆蓋前面的', () => {
    const { world } = loadWorld([
      { format: 'lic-world', kind: 'base', meta: { id: 'a', name: 'A' }, setting: '原本', lore: [{ id: 'x', content: '舊', constant: true }] },
      { format: 'lic-world', meta: { id: 'b', name: 'B' }, lore: [{ id: 'x', content: '新', constant: true }, { id: 'y', content: 'y', keys: ['鑰匙'] }] },
    ])
    expect(world.setting).toBe('原本')
    expect(world.meta.name).toBe('A') // addon 不取代 base 的 meta
    expect(world.lore.find((e) => e.id === 'x')!.content).toBe('新')
  })

  it('地名替換長詞優先', () => {
    expect(applyNameMap('上海市的上海人', { 上海: '滬海', 上海市: '滬海市' })).toBe('滬海市的滬海人')
  })

  it('世界書觸發：常駐、關鍵字、停用、任務', () => {
    const { world } = loadWorld([
      {
        format: 'lic-world',
        meta: { id: 't' },
        lore: [
          { id: 'c', constant: true, content: 'c' },
          { id: 'k', keys: ['KTV'], content: 'k' },
          { id: 'off', keys: ['KTV'], enabled: false, content: 'off' },
          { id: 'ex', keys: ['KTV'], tasks: ['extraction'], content: 'ex' },
        ],
      },
    ])
    const sel = selectLore(world, 'narration', '今晚去ktv')
    expect(sel.constant.map((e) => e.id)).toEqual(['c'])
    expect(sel.triggered.map((e) => e.id)).toEqual(['k'])
  })
})

describe('SillyTavern 匯入', () => {
  it('簡轉繁、地名替換、欄位對應', () => {
    const pack = importSillyTavern(
      { entries: [{ id: 3, keys: ['上海', '黑话'], comment: '业内黑话', content: '上海的夜生活', constant: false, enabled: true, insertion_order: 7 }] },
      { id: 't', name: 't', nameMap: { 上海: '滬海' } },
    )
    const e = pack.lore[0]!
    expect(e.id).toBe('st3')
    expect(e.name).toBe('業內黑話')
    expect(e.content).toBe('滬海的夜生活')
    expect(e.keys).toContain('黑話')
    expect(e.keys).toContain('黑话')
    expect(e.keys).not.toContain('上海')
    expect(e.order).toBe(7)
  })

  it('匯入後的世界書沒有真實城市名，分類依附錄 B', () => {
    const wb = readJson(dataPath('worldbook.json'))
    const text = JSON.stringify(wb)
    expect(text).not.toContain('上海')
    const byEntry = (n: number) => wb.lore.find((e: { sourceEntry: number }) => e.sourceEntry === n)
    expect(byEntry(0).constant).toBe(true)
    expect(byEntry(19).enabled).toBe(false)
    // 小紅書由手機的 App 呈現：原本叫正文自己生成筆記的條目停用
    expect(byEntry(14).enabled).toBe(false)
    expect(byEntry(16).enabled).toBe(false)
    expect(byEntry(17).constant).toBe(false)
    expect(byEntry(27).constant).toBe(false)
  })
})

describe('內建人物的描述（使用者 2026-12-25）', () => {
  it('每一位都寫得出身高與外貌，不是一句特質帶過', () => {
    const chars = JSON.parse(readFileSync(new URL('../src/worlds/lustincity/data/base.json', import.meta.url), 'utf8')).characters as { name: string; description: string }[]
    expect(chars.length).toBeGreaterThan(20)
    for (const c of chars) {
      expect(c.description, c.name).toMatch(/1\d\d 公分/)
      expect(c.description.split('。').filter(Boolean).length, c.name).toBeGreaterThanOrEqual(4)
      expect(c.description.length, c.name).toBeLessThanOrEqual(200)
    }
  })
})
