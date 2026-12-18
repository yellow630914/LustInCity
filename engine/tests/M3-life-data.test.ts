// M3-life-data 的驗收測試（dev/work/M3-life-data.md）：魔都迷途 base.json 的 modules 與 start.modules。
// 五個題材模組直接 import（登錄進魔都迷途的模組清單是之後的 M3-wiring）。
// 工單完成前會失敗（模組與資料還不存在）；型別上用 any 存取，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { bodyModule } from '../src/modules/common/body'
import { economyModule } from '../src/modules/common/economy'
import { inventoryModule } from '../src/modules/common/inventory'
import { relationsModule } from '../src/modules/common/relations'
import { wardrobeModule } from '../src/modules/common/wardrobe'
import { dataPath, readJson, testSession } from './helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60
const MODULES = [inventoryModule, wardrobeModule, bodyModule, economyModule, relationsModule]
/** 會改變規則判定、不能放進一般目錄的組件（05 §2.3） */
const RULE_COMPONENTS = ['access', 'evidence', 'fixture', 'device']
const SAFE_COMPONENTS = ['wearable', 'consumable', 'stackable', 'giftable', 'perishable']
/** 不能出現在資料裡的真實地名（CLAUDE.md：舞台是架空的滬海市） */
const REAL_PLACES = ['上海', '陸家嘴', '徐家匯', '南京路', '外灘', '浦東', '浦西', '靜安', '淮海路', '新天地', '虹橋', '黃浦', '復旦', '交大', '同濟', '张江', '張江']

function lifeSession() {
  const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: '她照自己的步調過了這段時間。', extraction: '{}' }, MODULES)
  const ui = (commands: { type: string; params: Record<string, unknown> }[], input = '按下按鈕') => runTurn(s, input, { commands })
  return { s, fake, ui }
}
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const raw = () => readJson(dataPath('base.json'))

describe('魔都迷途的 M3 資料', () => {
  it('五個模組的 checkData 都沒有問題', () => {
    const { s } = lifeSession()
    expect(any(s.kernel).dataProblems(s.world)).toEqual([])
    for (const id of ['body', 'economy', 'inventory', 'wardrobe']) expect(Object.keys(any(s.world).modules ?? {})).toContain(id)
  })

  it('開局的錢：合計 3100；房租 2500 月底從銀行卡；生活費每天 50', () => {
    const { s } = lifeSession()
    expect(q(s, 'economy.balance')).toBe(3100)
    const econ = any(s.state.modules.economy)
    expect(econ.expenses.find((e: any) => e.id === 'rent')).toMatchObject({ amount: 2500, every: 'month', dueDay: -1, account: 'bank', locked: true })
    expect(q(s, 'economy.dailyLiving')).toBe(50)
    expect(econ.lifestyle).toEqual({ food: 'frugal', transport: 'public' })
  })

  it('開局的身體與關係', () => {
    const { s } = lifeSession()
    expect(any(s.state.modules.body)).toMatchObject({ stamina: 75, stress: 35 })
    expect(q(s, 'relations.get', 'roommate_zhou')).toMatchObject({ affinity: 20, trust: 15 })
  })

  it('身上穿的看得到（內衣褲在看不到的那一層）；穿著的都在隨身', () => {
    const { s } = lifeSession()
    const look = q(s, 'wardrobe.appearance')
    expect(look.outfit).not.toBe('沒有穿衣服')
    expect(look.outfit.length).toBeGreaterThan(0)
    expect(look.hidden.length).toBeGreaterThan(0)
    const items = any(s.state.modules.inventory).items
    for (const w of any(s.state.modules.wardrobe).worn) expect(items.find((x: any) => x.id === w.item)?.container).toBe('carried')
  })

  it('「上班裝」的每一件都在目錄與開局物品裡、在合租房的衣櫃', () => {
    const { s } = lifeSession()
    const work = q(s, 'wardrobe.presets').find((p: any) => p.id === 'pre_work')
    expect(work.name).toBe('上班裝')
    expect(work.items.length).toBeGreaterThanOrEqual(4)
    const items = any(s.state.modules.inventory).items
    const catalog = new Set(any(s.world).modules.inventory.items.map((x: any) => x.id))
    for (const id of work.items) {
      const it = items.find((x: any) => x.id === id)
      expect(it, id).toBeTruthy()
      expect(catalog.has(it.def), id).toBe(true)
      expect(it.container, id).toBe('home_closet')
    }
    expect(q(s, 'wardrobe.presets').map((p: any) => p.id)).toEqual(expect.arrayContaining(['pre_work', 'pre_casual', 'pre_sleep']))
  })

  it('目錄：30 件以上；沒有會改變規則的組件（card_ 門禁卡只有 access 除外）', () => {
    const items = raw().modules.inventory.items as any[]
    expect(items.length).toBeGreaterThanOrEqual(30)
    for (const it of items) {
      const keys = Object.keys(it.components ?? {})
      // M4：目錄裡 card_ 開頭的門禁卡可以有 access（而且只有 access）；AI 敘事建立的物品仍不行（INV-50）
      if (it.id.startsWith('card_')) {
        expect(keys, it.id).toEqual(['access'])
        continue
      }
      for (const k of keys) {
        expect(RULE_COMPONENTS, `${it.id}.${k}`).not.toContain(k)
        expect(SAFE_COMPONENTS, `${it.id}.${k}`).toContain(k)
      }
    }
  })

  it('服裝規範：濱江的辦公區要正裝；穿上班裝通過、日常一套不通過', async () => {
    const { s, ui } = lifeSession()
    const code = any(s.world).modules.wardrobe.dressCodes.find((c: any) => c.id === 'office_formal')
    expect(code.locations).toContain('riverside_office')
    expect(q(s, 'wardrobe.dressCheck', 'office_formal').ok).toBe(false)
    await ui([{ type: 'equip_outfit', params: { preset: 'pre_work' } }], '換上上班裝')
    expect(q(s, 'wardrobe.dressCheck', 'office_formal')).toEqual({ ok: true, problems: [] })
  })

  it('驗算：不賺錢的話，等到 9/30 房租逾期（9/15 的水電照扣）', async () => {
    const { s, ui } = lifeSession()
    await ui([{ type: 'wait', params: { minutes: 29 * DAY + 60 - s.state.time, activity: '過日子' } }], '過日子')
    const econ = any(s.state.modules.economy)
    expect(econ.bills.map((b: any) => b.name)).toContain('房租')
    expect(s.state.events.some((e) => e.type === 'bill_charged' && String(JSON.stringify(e.payload)).includes('utilities'))).toBe(true)
    expect(any(s.state.modules.body).stress).toBeGreaterThan(35)
  })

  it('模組資料與開局資料裡沒有真實地名', () => {
    const r = raw()
    const text = JSON.stringify(r.modules ?? {}) + JSON.stringify(r.start?.modules ?? {})
    expect(text.length).toBeGreaterThan(100)
    for (const name of REAL_PLACES) expect(text, name).not.toContain(name)
  })
})
