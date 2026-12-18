// M4 舞台的整合測試（dev/work/M4-wiring.md；附錄 C 階段 4）：魔都迷途的世界包與 lustincity.modules（登錄後的八個題材模組）、假 AI。
// 工單完成前會失敗（模組還沒登錄、資料還沒寫）；型別上用 any 存取，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { allEvents } from '../src/pipeline/timeline'
import { runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds/lustincity'
import type { World } from '../src/world/types'
// @ts-ignore 工單完成前還不存在
import { mapView, runTravel } from '../src/pipeline/map'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const at = (h: number, m = 0) => h * 60 + m
const STAGE = ['body', 'economy', 'inventory', 'wardrobe', 'relations', 'access', 'hours', 'encounters']
const UNITS_DAY = ['fsic_15f_startup', 'fsic_15f_trade']
const UNITS_NIGHT = ['fsic_15f_club', 'fsic_15f_ktv', 'fsic_15f_studio', 'fsic_15f_studio_b']

type Patch = (w: any) => void

/** 改開局：地點、時間、加隨身的物品 */
const startAt = (locationId: string, time?: number, items: string[] = []): Patch => (w) => {
  w.start = { ...w.start, locationId, ...(time !== undefined ? { time } : {}) }
  const inv = w.start.modules.inventory
  w.start.modules = { ...w.start.modules, inventory: { ...inv, items: [...inv.items, ...items.map((def, i) => ({ id: `it_test${i}`, def, container: 'carried' }))] } }
}

/** 電梯表一定中、只留某一種條目（拿掉時段、冷卻、只一次的條件）；其他表不擲 */
const liftOnly = (form: 'vignette' | 'scene'): Patch => (w) => {
  const enc = structuredClone(w.modules.encounters)
  for (const t of enc.tables) {
    if ((t.on?.via ?? []).includes('電梯')) {
      t.chance = 1
      t.entries = t.entries.filter((e: any) => (e.form ?? 'vignette') === form).map(({ parts: _p, cooldown: _c, once: _o, ...e }: any) => e)
    } else t.chance = 0
  }
  w.modules = { ...w.modules, encounters: enc }
}

/** 偶遇都不擲（不想讓偶遇的短場景影響正文請求的計數時） */
const noEncounters: Patch = (w) => {
  const enc = structuredClone(w.modules.encounters)
  for (const t of enc.tables) t.chance = 0
  w.modules = { ...w.modules, encounters: enc }
}

function stage(...patches: Patch[]) {
  const next: { intent: unknown[]; extraction: Record<string, unknown> } = { intent: [], extraction: {} }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    for (const p of patches) p(x)
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她照自己的步調走。',
      extraction: () => {
        const out = JSON.stringify({ narrativeLine: '走了一段', facts: [], commands: [], ...next.extraction })
        next.extraction = {}
        return out
      },
    },
    lustincity.modules,
    { world },
  )
  const play = (intent: unknown[] = [], extraction: Record<string, unknown> = {}, input = '繼續') => {
    next.intent = [...intent]
    next.extraction = extraction
    return runTurn(s, input)
  }
  const count = (task: string) => fake.calls.filter((c) => c.task === task).length
  const narration = () => JSON.stringify(fake.calls.filter((c) => c.task === 'narration').at(-1))
  return { s, fake, play, count, narration }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const node = (s: Session, id: string) => (mapView(s) as any[]).find((n) => n.id === id)
const line = (s: Session, reason: string) => s.kernel.rejectionText('move', reason)
const met = (s: Session) => allEvents(s).filter((e) => e.type === 'encounter_happened')
const deniedOf = (s: Session, level: string) => any(s.world).modules.access.levels.find((l: any) => l.id === level).denied as string
/** 住在 23F、持住戶卡的人（資料決定是誰） */
const resident = (s: Session) => {
  const holders = any(s.world).modules.access.holders as Record<string, string[]>
  return Object.values(s.world.characters).find((c) => c.locationId === 'fsic_23f' && (holders[c.id] ?? []).includes('resident'))!
}

describe('M4 舞台（魔都迷途）', () => {
  it('載入八個題材模組；資料沒有問題', () => {
    const ids = lustincity.modules.map((m) => m.id)
    for (const id of STAGE) expect(ids, id).toContain(id)
    const { s } = stage()
    expect(any(s.kernel).dataProblems(s.world)).toEqual([])
  })

  it('附錄 C（一）：從地圖點 23F → 1F：跳過移動（不呼叫正文與萃取）並觸發偶遇', async () => {
    const { s, count } = stage(startAt('fsic_23f'), liftOnly('vignette'))
    const minutes = q(s, 'core.space.route', 'fsic_23f', 'fsic_1f').minutes as number
    const from = s.state.time
    const r = any(await runTravel(s, 'fsic_1f'))
    expect(count('narration')).toBe(0)
    expect(count('extraction')).toBe(0)
    expect(s.state.locationId).toBe('fsic_1f')
    expect(s.state.time - from).toBe(minutes)
    expect(met(s)).toHaveLength(1)
    const text = any(met(s)[0]!.payload).text as string
    expect(r.quiet).toBe(true)
    expect(r.body).toContain(text)
    expect(r.body).toContain('電梯')
  })

  it('附錄 C（一）：偶遇是短場景時交棒給正文（100–300 字）', async () => {
    const { s, count, narration } = stage(startAt('fsic_23f'), liftOnly('scene'))
    await runTravel(s, 'fsic_1f')
    expect(count('narration')).toBe(1)
    expect(s.state.scene?.mode).toBe('encounter')
    expect(narration()).toContain('100–300')
  })

  it('附錄 C（二）：同一層樓白天與夜晚開放的單位不同', async () => {
    const day = stage(startAt('fsic_15f', at(10)), noEncounters)
    expect([...q(day.s, 'hours.openChildren', 'fsic_15f')].sort()).toEqual(UNITS_DAY)
    const ktv = node(day.s, 'fsic_15f_ktv')
    expect(ktv.disabled).toMatch(/到達時沒開/)
    expect(ktv.notes.map((n: any) => n.text).join('\n')).toContain('到達時沒開')
    expect(node(day.s, 'fsic_15f_startup').disabled).toBeNull()
    await expect(runTravel(day.s, 'fsic_15f_ktv')).rejects.toThrow(line(day.s, ktv.disabled))
    const r = await day.play([{ type: 'move', params: { to: 'fsic_15f_ktv' } }], {}, '去 KTV')
    expect(r.rejected).toContain(line(day.s, ktv.disabled))

    const night = stage(startAt('fsic_15f', at(21)), noEncounters)
    expect([...q(night.s, 'hours.openChildren', 'fsic_15f')].sort()).toEqual(UNITS_NIGHT)
    expect(node(night.s, 'fsic_15f_ktv').disabled).toBeNull()
    expect(node(night.s, 'fsic_15f_startup').disabled).toMatch(/到達時沒開/)
    await runTravel(night.s, 'fsic_15f_ktv')
    expect(night.s.state.locationId).toBe('fsic_15f_ktv')
  })

  it('附錄 C（三）：沒有門禁卡無法抵達 41F（地圖、打字同一句）；萃取照記', async () => {
    const { s, play } = stage(startAt('fsic_1f'), noEncounters)
    const denied = deniedOf(s, 'high_zone')
    expect(node(s, 'fsic_41f').disabled).toBe(denied)
    await expect(runTravel(s, 'fsic_41f')).rejects.toThrow(line(s, denied))
    const r = await play([{ type: 'move', params: { to: 'fsic_41f' } }], {}, '搭電梯上 41 樓')
    expect(r.rejected).toContain(line(s, denied))
    expect(s.state.locationId).toBe('fsic_1f')
    await play([], { scene: { location: 'fsic_41f' } }, '跟著別人進了電梯')
    expect(s.state.locationId).toBe('fsic_41f')
  })

  it('附錄 C（三）：有高區住戶卡就能上去', async () => {
    const { s } = stage(startAt('fsic_1f', undefined, ['card_high']), noEncounters)
    expect(node(s, 'fsic_41f').disabled).toBeNull()
    await runTravel(s, 'fsic_41f')
    expect(s.state.locationId).toBe('fsic_41f')
  })

  it('護送：和持住戶卡的人一起上 23F', async () => {
    const { s, play } = stage(startAt('fsic_1f'), noEncounters)
    const who = resident(s)
    const r = await play([{ type: 'move', params: { to: 'fsic_23f', with: [who.id] } }], {}, `和${who.name}一起上樓`)
    expect(r.rejected).toEqual([])
    expect(s.state.locationId).toBe('fsic_23f')
    expect(r.brief.facts.join('\n')).toContain('刷卡帶主角進了居住層')
  })

  it('通勤：老小區 → 23F（有人帶）經地鐵、電梯，時間是各段相加', async () => {
    const { s, play } = stage(noEncounters)
    const who = resident(s)
    const route = q(s, 'core.space.route', 'old_compound', 'fsic_23f')
    const r = await play([{ type: 'move', params: { to: 'fsic_23f', with: [who.id] } }], {}, '去四季國際中心找她')
    expect(r.rejected).toEqual([])
    expect(r.brief.time - r.brief.start!).toBe(route.minutes)
    expect(r.brief.facts.join('\n')).toMatch(/經地鐵、電梯/)
  })

  it('存讀檔、每個分支都能重播', async () => {
    const { s, play } = stage(startAt('fsic_23f'), liftOnly('vignette'))
    await runTravel(s, 'fsic_1f')
    await play([{ type: 'move', params: { to: 'fsic_15f' } }])
    const loaded = saveAndLoad(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
    eachBranchReplays(s)
  })
})
