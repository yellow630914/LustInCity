import { expect, it } from 'vitest'
import { formatDate, formatMemoryDay, formatMemoryTime, parseDateTime } from '../src/world/calendar'

const at = (day: number) => (day - 1) * 1440 + 21 * 60 + 40

it('給玩家看的日期：長、短、跨年；沒有曆法的世界照舊寫第幾天', () => {
  const cal = { system: 'gregorian', start: '2025-09-01' } as const
  expect(formatDate(cal, at(12))).toBe('2025 年 9 月 12 日（週五）21:40')
  expect(formatDate(cal, at(12), true)).toBe('9/12（週五）21:40')
  expect(formatDate(cal, at(123))).toBe('2026 年 1 月 1 日（週四）21:40')
  expect(formatDate(undefined, at(12))).toBe('第 12 天 21:40')
  expect(formatDate(undefined, at(12), true)).toBe('第 12 天 21:40')
})

it('記憶裡的時間：日期、星期、第幾天都寫；AI 照抄回來讀得懂', () => {
  const cal = { system: 'gregorian', start: '2025-09-01' } as const
  expect(formatMemoryTime(cal, at(12))).toBe('9/12（週五，第 12 天）21:40')
  expect(formatMemoryDay(cal, at(12))).toBe('9/12（週五，第 12 天）')
  expect(formatMemoryTime(undefined, at(12))).toBe('第 12 天 21:40')
  expect(formatMemoryDay(undefined, at(12))).toBe('第 12 天')
  expect(parseDateTime(cal, '9/12（週五，第 12 天）21:40', at(3))).toEqual({ ok: true, at: at(12) })
})
