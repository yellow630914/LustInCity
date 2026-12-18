// M4-stage-data 的驗收測試（dev/work/M4-stage-data.md；04 章 §2、§3.3、§4、§5、§7、§8、§10；M4-overview 決定 D8–D12）：
// 四季國際中心與城市的資料。三個題材模組在 M4-wiring 之前還沒登錄，這裡自己加進來（已登錄時去重）。
// 工單完成前會失敗（資料與模組還不存在）；型別上用 any 存取，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
import { checkAge } from '../../src/core/validate'
import type { GameModule } from '../../src/kernel/types'
import { moduleCtx, type Session } from '../../src/pipeline/session'
import { lustincity } from '../../src/worlds/lustincity'
// @ts-ignore 工單完成前還不存在
import { accessModule } from '../../src/modules/common/access'
// @ts-ignore 工單完成前還不存在
import { hoursModule } from '../../src/modules/common/hours'
// @ts-ignore 工單完成前還不存在
import { encountersModule } from '../../src/modules/common/encounters'
import { dataPath, readJson, testSession } from '../helpers'

const any = (x: unknown) => x as any
const at = (h: number, m = 0) => h * 60 + m
const raw = () => readJson(dataPath('base.json'))

function stageSession() {
  const all = [...lustincity.modules, accessModule as GameModule, hoursModule as GameModule, encountersModule as GameModule]
  const modules = all.filter((m, i) => all.findIndex((x) => x.id === m.id) === i)
  return testSession({}, modules).session
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const loc = (s: Session, id: string) => any(s.world.locations[id])
const linked = (s: Session, a: string, b: string) => [...(loc(s, a)?.links ?? []).filter((l: any) => l.to === b), ...(loc(s, b)?.links ?? []).filter((l: any) => l.to === a)]

const OLD = {
  fsic_1f: '四季國際中心 1F 大堂',
  fsic_b1: '四季國際中心 B1-B2 生活層',
  fsic_mixed: '四季國際中心 11-20F 娛樂辦公層',
  fsic_res: '四季國際中心 21-40F 居住層',
  old_compound: '老小區合租房',
  university: '大學',
  riverside_office: '濱江金融區辦公區',
  shopping_district: '商圈',
  hospital: '醫院',
}
const UNITS = ['fsic_15f_startup', 'fsic_15f_trade', 'fsic_15f_ktv', 'fsic_15f_club', 'fsic_15f_studio']
const NEW = ['fsic', 'fsic_garage', 'fsic_hotel', 'fsic_15f', ...UNITS, 'fsic_23f', 'fsic_2307', 'fsic_top', 'fsic_41f', 'expo_center']

describe('M4 舞台資料：地點', () => {
  it('四個模組的資料都沒有問題', () => {
    const s = stageSession()
    for (const id of ['access', 'hours', 'encounters']) expect(s.kernel.has(id), id).toBe(true)
    expect(any(s.kernel).dataProblems(s.world)).toEqual([])
  })

  it('既有地點的 id 與名稱不變，排在前面；新地點都在；開局不變', () => {
    const r = raw()
    const ids = r.locations.map((l: any) => l.id)
    expect(ids.slice(0, Object.keys(OLD).length)).toEqual(Object.keys(OLD))
    for (const [id, name] of Object.entries(OLD)) expect(r.locations.find((l: any) => l.id === id).name, id).toBe(name)
    for (const id of NEW) expect(ids, id).toContain(id)
    expect(r.start.locationId).toBe('old_compound')
    expect(r.start.time).toBe(540)
  })

  it('層級與樓層', () => {
    const s = stageSession()
    expect(q(s, 'core.space.ancestors', 'fsic_23f')).toEqual(['fsic_res', 'fsic'])
    expect(q(s, 'core.space.ancestors', 'fsic_2307')).toEqual(['fsic_23f', 'fsic_res', 'fsic'])
    expect(q(s, 'core.space.ancestors', 'fsic_15f')).toEqual(['fsic_mixed', 'fsic'])
    expect(q(s, 'core.space.ancestors', 'fsic_41f')).toEqual(['fsic_top', 'fsic'])
    expect([...q(s, 'core.space.children', 'fsic_15f')].sort()).toEqual([...UNITS].sort())
    for (const id of ['fsic_garage', 'fsic_b1', 'fsic_1f', 'fsic_hotel', 'fsic_mixed', 'fsic_res', 'fsic_top']) expect(loc(s, id).parentId, id).toBe('fsic')
    const levels: Record<string, number> = { fsic_garage: -4, fsic_b1: -1, fsic_1f: 1, fsic_hotel: 2, fsic_mixed: 11, fsic_15f: 15, fsic_res: 21, fsic_23f: 23, fsic_top: 41, fsic_41f: 41 }
    for (const [id, level] of Object.entries(levels)) expect(loc(s, id).level, id).toBe(level)
  })

  it('連結：23F 有直達大堂的電梯；城市與大樓之間是地鐵；老小區 → 23F 經地鐵、電梯', () => {
    const s = stageSession()
    expect(linked(s, 'fsic_23f', 'fsic_1f').some((l: any) => l.via === '電梯')).toBe(true)
    expect(linked(s, 'fsic_41f', 'fsic_1f').some((l: any) => l.via === '電梯')).toBe(true)
    expect(linked(s, 'old_compound', 'fsic_1f').map((l: any) => l.via)).toContain('地鐵')
    expect(linked(s, 'old_compound', 'fsic_1f').map((l: any) => l.minutes)).toContain(45)
    expect(linked(s, 'expo_center', 'fsic_1f').some((l: any) => l.via === '地鐵' && l.minutes === 60)).toBe(true)
    const route = q(s, 'core.space.route', 'old_compound', 'fsic_23f')
    const via = route.legs.map((l: any) => l.via)
    expect(via).toContain('地鐵')
    expect(via).toContain('電梯')
  })

  it('標籤都是中文（沒有 building、public、city、home）', () => {
    const r = raw()
    for (const l of r.locations) for (const t of l.tags ?? []) expect(t, `${l.id}：${t}`).not.toMatch(/[A-Za-z]/)
    expect(r.modules['core.space'].featureTags.shop).toContain('商店')
  })

  it('知識條目：大樓的樓層是固定的（意圖解析與萃取都看得到）', () => {
    const r = raw()
    const hit = r.lore.find((e: any) => String(e.content).includes('樓層') && (e.tasks ?? []).includes('intent') && (e.tasks ?? []).includes('extraction'))
    expect(hit).toBeTruthy()
  })
})

describe('M4 舞台資料：門禁', () => {
  it('三個等級、三個區域', () => {
    const a = raw().modules.access
    expect(a.levels.map((l: any) => l.id)).toEqual(expect.arrayContaining(['hotel_guest', 'resident', 'high_zone']))
    for (const l of a.levels) expect(l.denied, l.id).toBeTruthy()
    expect(a.places).toMatchObject({ fsic_hotel: 'hotel_guest', fsic_res: 'resident', fsic_top: 'high_zone' })
    expect(a.places.fsic_mixed).toBeUndefined()
    const s = stageSession()
    expect(q(s, 'access.levelOf', 'fsic_2307')).toBe('resident')
    expect(q(s, 'access.levelOf', 'fsic_41f')).toBe('high_zone')
    expect(q(s, 'access.levelOf', 'fsic_15f_ktv')).toBeNull()
  })

  it('三張卡只有 access 組件，不在開局', () => {
    const r = raw()
    const cards: Record<string, string[]> = { card_resident: ['resident'], card_hotel: ['hotel_guest'], card_high: ['high_zone', 'resident'] }
    for (const [id, grants] of Object.entries(cards)) {
      const def = r.modules.inventory.items.find((i: any) => i.id === id)
      expect(def, id).toBeTruthy()
      expect(Object.keys(def.components)).toEqual(['access'])
      expect([...def.components.access.grants].sort()).toEqual([...grants].sort())
    }
    for (const it of r.start.modules.inventory.items) expect(String(it.def ?? ''), it.id).not.toMatch(/^card_/)
  })

  it('至少一個住在 23F、持住戶卡的人物（護送用）', () => {
    const r = raw()
    const holders = r.modules.access.holders as Record<string, string[]>
    const hit = r.characters.filter((c: any) => c.locationId === 'fsic_23f' && (holders[c.id] ?? []).includes('resident'))
    expect(hit.length).toBeGreaterThanOrEqual(1)
  })
})

describe('M4 舞台資料：時段', () => {
  it('15F：10:00 開兩個（新創公司、貿易公司），21:00 開三個（KTV、會所、直播工作室）', () => {
    const s = stageSession()
    expect([...q(s, 'hours.openChildren', 'fsic_15f', at(10))].sort()).toEqual(['fsic_15f_startup', 'fsic_15f_trade'])
    expect([...q(s, 'hours.openChildren', 'fsic_15f', at(21))].sort()).toEqual(['fsic_15f_club', 'fsic_15f_ktv', 'fsic_15f_studio'])
  })

  it('15F 與大堂有白天與晚上的氛圍；城市節點一直開', () => {
    const s = stageSession()
    for (const id of ['fsic_15f', 'fsic_1f']) {
      expect(q(s, 'hours.ambiance', id, at(10)).length, `${id} 白天`).toBeGreaterThan(0)
      expect(q(s, 'hours.ambiance', id, at(21)).length, `${id} 晚上`).toBeGreaterThan(0)
    }
    for (const id of Object.keys(OLD)) expect(q(s, 'hours.openParts', id), id).toBeNull()
  })
})

describe('M4 舞台資料：偶遇', () => {
  it('電梯表：小插曲、短場景（有人物、鉤子、冷卻）、沒有冷卻的小梗；地鐵表', () => {
    const tables = raw().modules.encounters.tables as any[]
    const lift = tables.find((t) => (t.on?.via ?? []).includes('電梯'))
    expect(lift).toBeTruthy()
    expect(lift.chance).toBeGreaterThan(0)
    expect(lift.chance).toBeLessThanOrEqual(0.5)
    const vignettes = lift.entries.filter((e: any) => (e.form ?? 'vignette') === 'vignette')
    const scenes = lift.entries.filter((e: any) => e.form === 'scene')
    expect(vignettes.length).toBeGreaterThanOrEqual(6)
    expect(scenes.length).toBeGreaterThanOrEqual(2)
    const chars = raw().characters.map((c: any) => c.id)
    for (const e of scenes) {
      expect(chars, e.id).toContain(e.npc)
      expect(e.hook, e.id).toBeTruthy()
      expect(e.cooldown, e.id).toBeGreaterThanOrEqual(720)
    }
    expect(lift.entries.some((e: any) => !e.cooldown && !e.once && (e.weight ?? 1) < 1)).toBe(true)
    expect(tables.some((t) => (t.on?.via ?? []).includes('地鐵'))).toBe(true)
  })
})

describe('M4 舞台資料：人物', () => {
  it('新增 2–4 個大樓的人物，都成年、年齡明確；開局認識的人不變', () => {
    const r = raw()
    for (const c of r.characters) expect(checkAge(c.age), c.id).toEqual({ ok: true })
    const added = r.characters.filter((c: any) => !['roommate_zhou', 'bartender_ken'].includes(c.id))
    expect(added.length).toBeGreaterThanOrEqual(2)
    expect(added.length).toBeLessThanOrEqual(4)
    for (const c of added) expect(String(c.locationId), c.id).toMatch(/^fsic/)
    expect(r.start.npcIds).toEqual(['roommate_zhou'])
  })
})
