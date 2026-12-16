// 邊界測試找到的問題（lic-boundary，2026-12-16）的重現。這幾個測試寫的是期望的行為，目前會失敗；
// 主套件不跑（tests/pending/），單跑：npx vitest run tests/pending/bug-boundary-m1.test.ts
// 報告：dev/bugs/2026-12-16-BND-1.md … BND-5.md

import { describe, expect, it } from 'vitest'
import { inSequence } from '../../src/ai/fake'
import type { Command } from '../../src/core/types'
import { MINUTES_PER_DAY, parseClock, type LocationDef } from '../../src/kernel'
import { CALENDAR_ID, type CalendarState } from '../../src/modules/core/calendar'
import { resolveCommands } from '../../src/pipeline/resolve'
import { moduleCtx, type Session } from '../../src/pipeline/session'
import { runTurn } from '../../src/pipeline/turn'
import { saveAndLoad, testSession } from '../helpers'

const NAR = '你在走廊上遇見了一個人，兩人站在窗邊聊了很久。'.repeat(3)
const cmd = (type: string, params: Record<string, unknown>, source: Command['source'] = 'extraction', id = `${type}-${source}`): Command => ({ id, type, params, source, tier: 2 })
const run1 = (s: Session, c: Command) => resolveCommands(s, [c], { ambient: false })

describe('BND-1：萃取寫極大的時間，遊戲時間超出安全整數，之後的時間推進失效（INV-4）', () => {
  it('萃取寫經過 1e20 分鐘：要嘛拒絕（格式不對），要嘛記下之後時間仍然是安全整數；之後等 5 分鐘時間要前進 5 分鐘', () => {
    const { session: s } = testSession({})
    run1(s, cmd('advance_time', { minutes: 1e20 }, 'extraction', 'x1'))
    expect(Number.isSafeInteger(s.state.time)).toBe(true)
    const t = s.state.time
    run1(s, cmd('wait', { minutes: 5 }, 'intent', 'w1'))
    expect(s.state.time - t).toBe(5)
  })

  it('萃取直接寫 until 或天數極大：同上', () => {
    for (const params of [{ until: 1e300 }, { day: 1e15, time: '08:00' }]) {
      const { session: s } = testSession({})
      run1(s, cmd('advance_time', params, 'extraction', 'x2'))
      expect(Number.isSafeInteger(s.state.time), JSON.stringify(params)).toBe(true)
    }
  })
})

describe('BND-2：正文開始後剛好 12 小時的時刻（沒寫日子）被當成倒退', () => {
  it('12:00 開始、正文寫 00:00（午夜）：記成明天 00:00，不拒絕', () => {
    const { session: s } = testSession({})
    const noon = Math.floor(s.state.time / MINUTES_PER_DAY) * MINUTES_PER_DAY + 720
    run1(s, cmd('advance_time', { minutes: noon - s.state.time }, 'extraction', 'set'))
    const since = s.state.time
    const r = run1(s, cmd('advance_time', { time: '00:00', since }, 'extraction', 'mid'))
    expect(r.rejected).toEqual([])
    expect(s.state.time - since).toBe(720)
  })
})

describe('BND-3：時刻取第一個一兩位數的數字——日期時間、「第 3 天 20:00」被讀成錯的時刻，不拒絕', () => {
  it('parseClock：帶日期的寫法要讀出後面的時刻，或看不懂（undefined）；不能讀成日期裡的數字', () => {
    for (const [text, want] of [
      ['2025-09-03 20:00', 1200],
      ['2025/9/3 20:00', 1200],
      ['9/3 20:00', 1200],
      ['第3天 20:00', 1200],
    ] as const) {
      const got = parseClock(text)
      expect(got === undefined || got === want, `${text} → ${got}`).toBe(true)
    }
    // 三位數的小時不是時刻
    expect(parseClock('123:00')).toBeUndefined()
  })

  it('萃取記約定時寫了日期時間：行程在 20:00，或拒絕；不能悄悄排在 09:00', () => {
    const { session: s } = testSession({})
    const r = run1(s, cmd('add_calendar_entry', { title: '和小魚吃晚餐', time: '2025-09-03 20:00' }, 'extraction', 'cal'))
    const e = (s.state.modules[CALENDAR_ID] as CalendarState).entries[0]
    if (e) expect(e.start % MINUTES_PER_DAY).toBe(1200)
    else expect(r.rejected.length).toBe(1)
  })

  it('萃取的時空寫了日期時間：推進到 20:00，或拒絕；不能悄悄推進到 12:00（日期裡的月份）', async () => {
    const { session: s } = testSession({ intent: '{}', narration: NAR, extraction: JSON.stringify({ scene: { time: '2025-12-01 20:00' } }) })
    const r = await runTurn(s, '等到晚上')
    const clock = s.state.time % MINUTES_PER_DAY
    expect(clock === 1200 || r.rejected.length > 0, `現在 ${Math.floor(clock / 60)}:${clock % 60}`).toBe(true)
  })
})

describe('BND-4：一輪失敗還原之後、讀檔之後，事件 payload 不再凍結（INV-12）', () => {
  const unfrozen = (s: Session) => s.state.events.filter((e) => !Object.isFrozen(e.payload)).map((e) => `${e.type}#${e.seq}`)

  it('一輪失敗還原之後', async () => {
    const { session: s } = testSession({ intent: '{}', narration: inSequence(NAR, ''), extraction: '{}' })
    await runTurn(s, 'a')
    await expect(runTurn(s, 'b')).rejects.toThrow()
    expect(unfrozen(s)).toEqual([])
  })

  it('讀檔之後', async () => {
    const { session: s } = testSession({ intent: '{}', narration: NAR, extraction: '{}' })
    await runTurn(s, 'a')
    expect(unfrozen(saveAndLoad(s))).toEqual([])
  })
})

describe('BND-5：萃取寫了名單上沒有的地點 id，照名稱新建出叫「loc_n99」的地點', () => {
  it('id 形狀、正文裡也沒有的字串不建成地點（也不出現在本輪變化）', async () => {
    const { session: s } = testSession({ intent: '{}', narration: NAR, extraction: JSON.stringify({ scene: { location: 'loc_n99' } }) })
    const r = await runTurn(s, '走走')
    expect(moduleCtx(s).query<LocationDef[]>('core.space.places')!.map((p) => p.name)).not.toContain('loc_n99')
    expect(r.changes.map((c) => c.text).join('\n')).not.toMatch(/loc_n\d+/)
  })
})
