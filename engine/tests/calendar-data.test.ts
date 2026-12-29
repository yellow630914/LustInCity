// 工單 dev/work/M1-calendar-data.md 的驗收測試：魔都迷途的世界包要有曆法（ADR 0006）。
// 跑法（engine/）：npx vitest run tests/calendar-data.test.ts

import { describe, expect, it } from 'vitest'
import { calendarDate, formatWorldTime } from './../src/world/calendar'
import { loadWorld } from './../src/world/load'
import { lustincity } from './../src/worlds'
import { fullPacks } from './helpers'

describe('M1-calendar-data：魔都迷途的曆法', () => {
  const { world, problems } = loadWorld(fullPacks())

  it('世界包載入沒有問題；base 包有公曆的曆法，用預設的星期名稱', () => {
    expect(problems).toEqual([])
    expect(world.calendar).toBeDefined()
    expect(world.calendar!.system).toBe('gregorian')
    expect(world.calendar!.weekdays).toBeUndefined() // 用預設的「週一」到「週日」
    expect(world.calendar!.format).toBeUndefined()
  })

  it('開局那天在 2020 年代（世界包 meta.era），狀態欄與 prompt 的時間帶星期', () => {
    const t = world.start!.time
    const d = calendarDate(world.calendar, t)
    expect(d.year).toBeGreaterThanOrEqual(2020)
    expect(d.year).toBeLessThan(2030)
    expect(d.weekdayName).toMatch(/^週[一二三四五六日]$/)
    expect(formatWorldTime(world.calendar, t)).toMatch(/^第 1 天（週[一二三四五六日]）\d\d:\d\d$/)
  })
})
