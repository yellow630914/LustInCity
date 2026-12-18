// M4-hours 的驗收測試（dev/work/M4-hours.md；04 章 §5；ADR 0039 §5）。
// 測試自己帶資料（h_ 開頭的地點、world.modules.hours；時段用框架預設：凌晨 02、早上 06、白天 09、晚上 18、深夜 22）。
// 驗收測試已轉正（M4-hours 完成）。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { resolveCommands } from '../src/pipeline/resolve'
import { runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { hoursModule } from '../src/modules/common/hours'
import { mapView, runTravel } from '../src/pipeline/map'
import { testSession } from './helpers'

const any = (x: unknown) => x as any
const at = (h: number, m = 0) => h * 60 + m

/**
 *   h_floor（樓層）── 1 ── h_office（白天）
 *        └──────── 1 ── h_bar（晚上、深夜）── 10 ── h_far
 *   h_mall（白天）── h_mall_shop（自己沒有時段：跟著上層）
 */
const PLACES = [
  { id: 'h_floor', name: '時段測試樓層', description: '一層樓', level: 15, links: [{ to: 'h_office', minutes: 1 }, { to: 'h_bar', minutes: 1 }, { to: 'h_mall', minutes: 5 }] },
  { id: 'h_office', name: '時段測試辦公室', description: '辦公室', parentId: 'h_floor' },
  { id: 'h_bar', name: '時段測試酒吧', description: '酒吧', parentId: 'h_floor', links: [{ to: 'h_far', minutes: 10 }] },
  { id: 'h_far', name: '時段測試遠處', description: '離酒吧十分鐘' },
  { id: 'h_mall', name: '時段測試商場', description: '商場' },
  { id: 'h_mall_shop', name: '時段測試商場的小店', description: '小店', parentId: 'h_mall', links: [{ to: 'h_mall', minutes: 1 }] },
]

const HOURS = {
  places: {
    h_office: { open: ['morning', 'day'] },
    h_bar: { open: ['evening', 'night'] },
    h_floor: { ambiance: { day: '上班族進出，走廊安靜', evening: '霓虹燈亮起，低音從門縫漏出' } },
    h_mall: { open: ['day'] },
  },
}

const BAR_CLOSED = '時段測試酒吧到達時沒開（晚上、深夜開）'

function stage(o: { start?: string; time?: number; hours?: unknown; dayParts?: unknown } = {}) {
  const next: { intent: unknown[]; extraction: Record<string, unknown> } = { intent: [], extraction: {} }
  const world = (w: World): World =>
    any({
      ...w,
      locations: { ...w.locations, ...Object.fromEntries(PLACES.map((p) => [p.id, p])) },
      ...(o.dayParts ? { dayParts: o.dayParts } : {}),
      modules: { ...(w.modules ?? {}), hours: o.hours ?? HOURS },
      start: { ...w.start, locationId: o.start ?? 'h_floor', time: o.time ?? at(10) },
    })
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她走過去。',
      extraction: () => {
        const out = JSON.stringify({ narrativeLine: '走過去', facts: [], commands: [], ...next.extraction })
        next.extraction = {}
        return out
      },
    },
    [hoursModule as GameModule],
    { world },
  )
  const play = (intent: unknown[] = [], extraction: Record<string, unknown> = {}, input = '繼續') => {
    next.intent = [...intent]
    next.extraction = extraction
    return runTurn(s, input)
  }
  const narration = () => JSON.stringify(fake.calls.filter((c) => c.task === 'narration').at(-1))
  return { s, fake, play, narration }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const line = (s: Session, reason: string) => s.kernel.rejectionText('move', reason)
const go = (to: string) => [{ type: 'move', params: { to } }]

describe('hours：同一層白天與夜晚開放的單位不同（附錄 C 驗證二，測試資料）', () => {
  it('10:00：辦公室開、酒吧沒開；去酒吧被拒絕', async () => {
    const { s, play } = stage()
    expect(q(s, 'hours.openChildren', 'h_floor')).toEqual(['h_office'])
    expect(q(s, 'hours.isOpen', 'h_bar')).toBe(false)
    const r = await play(go('h_bar'), {}, '去酒吧')
    expect(r.rejected).toContain(line(s, BAR_CLOSED))
    expect(s.state.locationId).toBe('h_floor')
    const r2 = await play(go('h_office'))
    expect(r2.rejected).toEqual([])
    expect(s.state.locationId).toBe('h_office')
  })

  it('21:00：反過來', async () => {
    const { s, play } = stage({ time: at(21) })
    expect(q(s, 'hours.openChildren', 'h_floor')).toEqual(['h_bar'])
    const r = await play(go('h_office'))
    expect(r.rejected).toContain(line(s, '時段測試辦公室到達時沒開（早上、白天開）'))
    const r2 = await play(go('h_bar'))
    expect(r2.rejected).toEqual([])
    expect(s.state.locationId).toBe('h_bar')
  })

  it('查詢：openParts（一直開的是 null）、指定時間的 isOpen', () => {
    const { s } = stage()
    expect(q(s, 'hours.openParts', 'h_bar')).toEqual(['evening', 'night'])
    expect(q(s, 'hours.openParts', 'h_floor')).toBeNull()
    expect(q(s, 'hours.isOpen', 'h_bar', at(23))).toBe(true)
    expect(q(s, 'hours.isOpen', 'h_bar', at(24 + 3))).toBe(false)
  })
})

describe('hours：到達時間、上層、萃取', () => {
  it('到達時間算進路程：17:50 出發、10 分鐘 → 18:00 到，開著', async () => {
    const { s, play } = stage({ start: 'h_far', time: at(17, 50) })
    const r = await play(go('h_bar'))
    expect(r.rejected).toEqual([])
    expect(s.state.locationId).toBe('h_bar')
  })

  it('17:40 出發 → 17:50 到，還沒開', async () => {
    const { s, play } = stage({ start: 'h_far', time: at(17, 40) })
    const r = await play(go('h_bar'))
    expect(r.rejected).toContain(line(s, BAR_CLOSED))
  })

  it('上層沒開：下層（自己沒有時段）也算沒開，理由寫上層', async () => {
    const { s, play } = stage({ start: 'h_mall', time: at(21) })
    expect(q(s, 'hours.isOpen', 'h_mall_shop')).toBe(false)
    const r = await play(go('h_mall_shop'))
    expect(r.rejected).toContain(line(s, '時段測試商場到達時沒開（白天開）'))
  })

  it('萃取記錄的到達不擋', async () => {
    const { s, play } = stage()
    await play([], { scene: { location: 'h_bar' } }, '推門進了酒吧')
    expect(s.state.locationId).toBe('h_bar')
  })

  it('系統來源的移動與玩家指令引起的後續移動不擋；介面與意圖解析的才擋', () => {
    const { s } = stage()
    const move = { type: 'move', params: { to: 'h_bar' }, tier: 2 as const }
    const sys = resolveCommands(s, [{ ...move, id: 'system.move.1', source: 'system' }] as any)
    expect(sys.rejected).toEqual([])
    expect(s.state.locationId).toBe('h_bar')
    const back = stage()
    const ui = resolveCommands(back.s, [{ ...move, id: 'ui.move.1', source: 'ui' }] as any)
    expect(ui.rejected).toContain(line(back.s, BAR_CLOSED))
    const follow = stage()
    const sub = resolveCommands(follow.s, [{ ...move, id: 'ui.move.2', source: 'ui', parentCommandId: 'ui.parent' }] as any)
    expect(sub.rejected).toEqual([])
  })
})

describe('hours：有人帶著進沒營業的地方不擋（使用者決定 2026-12-18）', () => {
  const goWith = (to: string, w: unknown) => [{ type: 'move', params: { to, with: w } }]

  it('帶了同行的人（非空）放行，不看對方是誰', async () => {
    const { s, play } = stage()
    const r = await play(goWith('h_bar', ['周以寧']), {}, '老闆帶她進酒吧')
    expect(r.rejected).toEqual([])
    expect(s.state.locationId).toBe('h_bar')
  })

  it('沒有同行的人（沒填、空清單、空字串）照擋', async () => {
    for (const w of [undefined, [], [''], '  ']) {
      const { s, play } = stage()
      const r = await play(goWith('h_bar', w), {}, '去酒吧')
      expect(r.rejected).toContain(line(s, BAR_CLOSED))
      expect(s.state.locationId).toBe('h_floor')
    }
  })

  it('規則本身：介面來源帶 with 放行；不帶 with 照擋', () => {
    const a = stage()
    const move = { type: 'move', tier: 2 as const, source: 'ui' }
    expect(resolveCommands(a.s, [{ ...move, id: 'ui.move.1', params: { to: 'h_bar', with: ['周以寧'] } }] as any).rejected).toEqual([])
    const b = stage()
    expect(resolveCommands(b.s, [{ ...move, id: 'ui.move.1', params: { to: 'h_bar' } }] as any).rejected).toContain(line(b.s, BAR_CLOSED))
  })

  it('萃取記錄的到達照舊不擋；地圖移動沒有同行的人，酒吧照舊灰掉', async () => {
    const { s, play } = stage()
    await play([], { scene: { location: 'h_bar' } }, '老闆開門讓她進了酒吧')
    expect(s.state.locationId).toBe('h_bar')
    const m = stage()
    expect((mapView(m.s) as any[]).find((n) => n.id === 'h_bar').disabled).toBe(BAR_CLOSED)
  })

  it('給意圖解析的提示：有營業時段資料時才帶 with 的說明', async () => {
    const { fake, play } = stage()
    await play()
    const intent = JSON.stringify(fake.calls.filter((c) => c.task === 'intent').at(-1))
    expect(intent).toContain('真的有人帶主角進去')
    const none = stage({ hours: {} })
    await none.play()
    expect(JSON.stringify(none.fake.calls.filter((c) => c.task === 'intent').at(-1))).not.toContain('真的有人帶主角進去')
  })
})

describe('hours：給 AI 與介面', () => {
  it('正文的 prompt：現在時段的氛圍、這一層開著與關著的單位', async () => {
    const { play, narration } = stage()
    await play()
    const text = narration()
    expect(text).toContain('上班族進出，走廊安靜')
    expect(text).not.toContain('霓虹燈亮起')
    expect(text).toContain('時段測試辦公室：06:00–18:00（現在開著）')
    expect(text).toContain('時段測試酒吧：18:00–02:00（現在沒開）')
    expect(text.indexOf('時段測試辦公室：')).toBeLessThan(text.indexOf('時段測試酒吧：'))
    expect(text).toContain('白天')
  })

  it('地圖：註記、灰掉的理由＝runTravel 丟出的', async () => {
    const { s } = stage()
    const nodes = mapView(s) as any[]
    const bar = nodes.find((n) => n.id === 'h_bar')
    expect(bar.disabled).toBe(BAR_CLOSED)
    expect(bar.notes).toContainEqual({ text: '到達時沒開（晚上、深夜開）', icon: 'clock' })
    expect(nodes.find((n) => n.id === 'h_office').notes).toContainEqual({ text: '到達時營業中', icon: 'clock' })
    expect(nodes.find((n) => n.id === 'h_floor').notes ?? []).toEqual([])
    await expect(runTravel(s, 'h_bar')).rejects.toThrow(line(s, BAR_CLOSED))
  })

  it('地圖註記和灰掉用同一個時間（到達時間）：17:50 在遠處，酒吧還沒開但到的時候開著', async () => {
    const { s } = stage({ start: 'h_far', time: at(17, 50) })
    expect(q(s, 'hours.isOpen', 'h_bar')).toBe(false)
    const bar = (mapView(s) as any[]).find((n) => n.id === 'h_bar')
    expect(bar.disabled).toBeNull()
    expect(bar.notes).toContainEqual({ text: '到達時營業中', icon: 'clock' })
    // 反過來：17:40 出發 17:50 到，到達時沒開、到的時候也沒開
    const early = stage({ start: 'h_far', time: at(17, 40) })
    const bar2 = (mapView(early.s) as any[]).find((n) => n.id === 'h_bar')
    expect(bar2.disabled).toBe(BAR_CLOSED)
    expect(bar2.notes).toContainEqual({ text: '到達時沒開（晚上、深夜開）', icon: 'clock' })
  })

  it('checkData 抓得到壞資料；沒有資料時一律開', async () => {
    const bad = stage({ hours: { places: { nowhere: { open: ['day'] }, h_bar: { open: ['noon'] }, h_office: { open: [] } } } })
    expect(any(bad.s.kernel).dataProblems(bad.s.world).length).toBeGreaterThanOrEqual(3)
    const none = stage({ hours: {} })
    const r = await none.play(go('h_bar'))
    expect(r.rejected).toEqual([])
    expect(none.s.state.locationId).toBe('h_bar')
  })
})

describe('hours：補充（時段順序、近的氛圍在前、單位裡看同層、系統不擋）', () => {
  it('自訂時段：名稱依一天裡的順序；不認得的預設時段 id 被 checkData 抓到', () => {
    const dayParts = [
      { id: 'late', name: '夜裡', start: '20:00' },
      { id: 'early', name: '清晨', start: '05:00' },
    ]
    const { s } = stage({ dayParts, hours: { places: { h_bar: { open: ['late'] } } }, time: at(12) })
    expect(q(s, 'hours.dayParts')).toEqual([
      { id: 'early', name: '清晨' },
      { id: 'late', name: '夜裡' },
    ])
    expect(q(s, 'hours.isOpen', 'h_bar')).toBe(false)
    expect(q(s, 'hours.isOpen', 'h_bar', at(21))).toBe(true)
    expect(any(s.kernel).dataProblems(s.world)).toEqual([])
    const bad = stage({ dayParts, hours: { places: { h_bar: { open: ['evening'] } } } })
    expect(any(bad.s.kernel).dataProblems(bad.s.world).length).toBe(1)
  })

  it('氛圍：近的在前；在單位裡時看上層的單位', async () => {
    const hours = { places: { ...HOURS.places, h_office: { open: ['morning', 'day'], ambiance: { day: '日光燈嗡嗡響' } } } }
    const { s, play, narration } = stage({ start: 'h_office', hours })
    expect(q(s, 'hours.ambiance', 'h_office')).toEqual(['日光燈嗡嗡響', '上班族進出，走廊安靜'])
    await play()
    const text = narration()
    expect(text.indexOf('日光燈嗡嗡響')).toBeLessThan(text.indexOf('上班族進出，走廊安靜'))
    expect(text).toContain('時段測試酒吧：18:00–02:00（現在沒開）')
    expect(text).toContain('這裡：06:00–18:00（現在開著）')
  })

  it('系統來源的移動不擋；沒有 open 的單位不列出', async () => {
    const { s } = stage()
    expect(any(s.kernel).preview(moduleCtx(s), { type: 'move', params: { to: 'h_bar' } }, 'ui')).toBe(BAR_CLOSED)
    expect(any(s.kernel).preview(moduleCtx(s), { type: 'move', params: { to: 'h_bar' } }, 'system')).toBeNull()
    const none = stage({ hours: { places: { h_floor: { ambiance: { day: '安靜' } } } } })
    await none.play()
    expect(none.narration()).not.toContain('現在開著')
  })
})

describe('hours：給正文的實際鐘點', () => {
  const unitsOf = async (o: Parameters<typeof stage>[0]) => {
    const { play, narration } = stage(o)
    await play()
    return narration()
  }

  it('相連的開放時段合併成一段，跨午夜照寫；不相連的分成幾段', async () => {
    const hours = { places: { h_office: { open: ['morning', 'day'] }, h_bar: { open: ['evening', 'night'] }, h_mall: { open: ['late_night', 'day'] } } }
    const floor = await unitsOf({ hours })
    expect(floor).toContain('時段測試辦公室：06:00–18:00')
    expect(floor).toContain('時段測試酒吧：18:00–02:00')
    const mall = await unitsOf({ hours: { places: { h_office: { open: ['late_night', 'day'] }, h_bar: { open: ['night', 'late_night'] } } } })
    expect(mall).toContain('時段測試辦公室：02:00–06:00、09:00–18:00')
    expect(mall).toContain('時段測試酒吧：22:00–06:00')
  })

  it('全部時段都開：全天；現在開著或沒開跟著時間', async () => {
    const all = await unitsOf({ hours: { places: { h_bar: { open: ['late_night', 'morning', 'day', 'evening', 'night'] } } }, time: at(10) })
    expect(all).toContain('時段測試酒吧：全天（現在開著）')
    const night = await unitsOf({ time: at(23) })
    expect(night).toContain('時段測試酒吧：18:00–02:00（現在開著）')
    expect(night).toContain('時段測試辦公室：06:00–18:00（現在沒開）')
  })

  it('自訂時段：鐘點照世界包的起訖算', async () => {
    const dayParts = [
      { id: 'late', name: '夜裡', start: '20:00' },
      { id: 'early', name: '清晨', start: '05:00' },
    ]
    const text = await unitsOf({ dayParts, hours: { places: { h_bar: { open: ['late'] }, h_office: { open: ['early'] } } }, time: at(12) })
    expect(text).toContain('時段測試酒吧：20:00–05:00（現在沒開）')
    expect(text).toContain('時段測試辦公室：05:00–20:00（現在開著）')
  })
})
