// M5-stage-data 的驗收測試（dev/work/M5-stage-data.md；08 章 §4.4、§5.3、§6、§7；06 章 §6.7–6.8；04 章 §3.3、§9；附錄 C 階段 6；M5-overview 決定 D2、D10、D12）。
// 魔都迷途的組織、職業、合約範本、組織事件、住處的資料。四個題材模組在 M5-wiring 之前還沒登錄，這裡自己加進來（已登錄時去重）。
// 工單完成前會失敗（資料與模組還不存在）；型別上用 any 存取，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
import { checkAge } from '../src/core/validate'
import type { GameModule } from '../src/kernel/types'
import { lustincity } from '../src/worlds/lustincity'
// @ts-ignore 工單完成前還不存在
import { occupationModule } from '../src/modules/common/occupation'
// @ts-ignore 工單完成前還不存在
import { contractModule } from '../src/modules/common/contract'
// @ts-ignore 工單完成前還不存在
import { organizationModule } from '../src/modules/common/organization'
// @ts-ignore 工單完成前還不存在
import { housingModule } from '../src/modules/common/housing'
import { dataPath, readJson, testSession } from './helpers'

const any = (x: unknown) => x as any
const raw = () => readJson(dataPath('base.json'))
const mod = (name: string) => any(raw().modules?.[name] ?? {})
const NEW_IDS = ['occupation', 'contract', 'organization', 'housing']

function stageSession() {
  const all = [...lustincity.modules, occupationModule, contractModule, organizationModule, housingModule] as GameModule[]
  const modules = all.filter((m, i) => all.findIndex((x) => x.id === m.id) === i)
  return testSession({}, modules).session
}

const ARCHETYPES = {
  true_family: { exploitation: 20, transparency: 75, protection: 70, cohesion: 85 },
  sugarcoated_family: { exploitation: 80, transparency: 20, protection: 40, cohesion: 70 },
  cold_fair: { exploitation: 35, transparency: 85, protection: 55, cohesion: 40 },
  content_factory: { exploitation: 90, transparency: 40, protection: 10, cohesion: 15 },
  chaotic_hustle: { exploitation: 50, transparency: 50, protection: 30, cohesion: 50 },
}

const org = (id: string) => mod('organization').orgs?.find((o: any) => o.id === id)
const template = (id: string) => mod('contract').templates?.find((t: any) => t.id === id)
const occupation = (id: string) => mod('occupation').occupations?.find((o: any) => o.id === id)
const clause = (t: any, number: string) => t?.clauses?.find((c: any) => c.number === number)

describe('四個模組的資料檢查', () => {
  it('checkData 沒有問題', () => {
    const s = stageSession()
    expect(s.kernel.dataProblems(s.world).filter((p) => NEW_IDS.includes(p.module))).toEqual([])
    expect(s.kernel.dataProblems(s.world)).toEqual([])
  })
})

describe('組織（08 §4、§6）', () => {
  it('五個原型的數值照 08 §4.4', () => {
    const arch = mod('organization').archetypes
    for (const [id, culture] of Object.entries(ARCHETYPES)) expect(arch?.[id]?.culture, id).toEqual(culture)
  })

  it('星橋與第二間工作室：同原型、規模不同、都在招助理；兩個職位、職業與範本都在', () => {
    const a = org('org_xingqiao')
    const b = org('org_studio_b')
    expect(a).toMatchObject({ location: 'fsic_15f_studio', type: 'studio', archetype: 'sugarcoated_family', scale: 8, hire: 'assistant' })
    expect(b).toMatchObject({ location: 'fsic_15f_studio_b', type: 'studio', archetype: 'sugarcoated_family', scale: 3, hire: 'assistant' })
    expect(a.name).not.toBe(b.name)
    for (const o of [a, b]) {
      expect(o.presentedVibe.length).toBeGreaterThan(0)
      expect(o.description.length).toBeGreaterThan(0)
      const ps = Object.fromEntries(o.positions.map((p: any) => [p.id, p]))
      expect(ps.assistant).toMatchObject({ occupation: 'studio_assistant', contract: 'assistant_basic', backstage: true })
      expect(ps.streamer).toMatchObject({ occupation: 'streamer', contract: o === a ? 'streamer_standard' : 'streamer_small' })
      for (const p of o.positions) {
        expect(occupation(p.occupation), p.occupation).toBeDefined()
        if (p.contract) expect(template(p.contract), p.contract).toBeDefined()
      }
    }
  })

  it('第二間工作室的地點：在 15F 裡面、和 15F 互連', () => {
    const r = raw()
    const loc = r.locations.find((l: any) => l.id === 'fsic_15f_studio_b')
    expect(loc).toMatchObject({ parentId: 'fsic_15f' })
    const linked = [...(loc.links ?? []).filter((l: any) => l.to === 'fsic_15f'), ...r.locations.find((l: any) => l.id === 'fsic_15f').links.filter((l: any) => l.to === 'fsic_15f_studio_b')]
    expect(linked.length).toBeGreaterThan(0)
  })

  it('組織事件：三個固定的 id、種類；職位與 offer.position 對得上', () => {
    const events = mod('organization').events as any[]
    const byId = Object.fromEntries(events.map((e) => [e.id, e]))
    expect(byId.substitute_stream).toMatchObject({ kind: 'opportunity', orgs: ['studio'], positions: ['assistant'], offer: { position: 'streamer' } })
    expect(byId.substitute_stream.ask.length).toBeGreaterThan(0)
    expect(byId.patron_dinner).toMatchObject({ kind: 'escalation', positions: ['streamer'] })
    expect(byId.patron_dinner.ask.length).toBeGreaterThan(0)
    expect(byId.workplace_incident.kind).toBe('incident')
    const positions = new Set(mod('organization').orgs.flatMap((o: any) => o.positions.map((p: any) => p.id)))
    for (const e of events) {
      for (const p of e.positions ?? []) expect(positions.has(p), `${e.id}: ${p}`).toBe(true)
      if (e.offer) expect(positions.has(e.offer.position), e.id).toBe(true)
      expect(e.chance).toBeGreaterThan(0)
      expect(e.chance).toBeLessThanOrEqual(0.2)
    }
  })
})

describe('職業與合約（06 §6.7–6.8）', () => {
  it('職業：助理是 service、時薪範圍；主播是 gig、流水範圍與抽成', () => {
    expect(occupation('studio_assistant')).toMatchObject({ category: 'service' })
    expect(occupation('studio_assistant').pay.hourly).toBeDefined()
    expect(occupation('streamer')).toMatchObject({ category: 'gig' })
    expect(occupation('streamer').pay.revenue).toBeDefined()
    expect(occupation('streamer').pay.commission).toBeDefined()
  })

  it('主播合約：條款類型、6.3 隱藏且 20–60 天發作、9.2 依透明度隱藏', () => {
    const t = template('streamer_standard')
    expect(t.kind).toBe('employment')
    expect(clause(t, '3.1')).toMatchObject({ type: 'revenue_share' })
    expect(Array.isArray(clause(t, '3.1').params.share)).toBe(true)
    expect(clause(t, '3.1').text).toContain('{share%}')
    expect(clause(t, '4.2')).toMatchObject({ type: 'min_hours', params: { hours: 120 } })
    expect(clause(t, '4.3')).toMatchObject({ type: 'guarantee', params: { amount: 4000 } })
    expect(clause(t, '5.1')).toBeDefined()
    const c63 = clause(t, '6.3')
    expect(c63.hidden).toBe(true)
    const days = c63.trigger.afterDays
    for (const d of [days].flat()) {
      expect(d).toBeGreaterThanOrEqual(20)
      expect(d).toBeLessThanOrEqual(60)
    }
    expect(c63.trigger.text.length).toBeGreaterThan(0)
    expect(clause(t, '7.1')).toMatchObject({ type: 'debt_offset' })
    expect(clause(t, '9.2')).toMatchObject({ type: 'penalty', hidden: 60 })
  })

  it('主播職業：每小時流水 10–500、一班 6 小時（一個月約 20 天達到 4.2 條的 120 小時）', () => {
    expect(occupation('streamer').pay.revenue).toEqual([10, 500])
    expect(occupation('streamer').shift.hours).toBe(6)
    expect(20 * occupation('streamer').shift.hours).toBeGreaterThanOrEqual(clause(template('streamer_standard'), '4.2').params.hours)
  })

  it('兩間工作室的主播約拉開差距（D3）：小工作室分成高，但墊付與違約金更重', () => {
    const terms = (id: string) => {
      const o = mod('organization').orgs.find((x: any) => x.id === id)
      const t = (o.culture.exploitation as number) / 100
      const tpl = template(o.positions.find((p: any) => p.id === 'streamer').contract)
      const pick = (v: any) => (Array.isArray(v) ? Math.round((v[0] + (v[1] - v[0]) * t) * 100) / 100 : v)
      const p = (n: string, k: string) => pick(clause(tpl, n).params[k])
      return { share: p('3.1', 'share'), studio: p('3.1', 'studio'), debt: p('7.1', 'total'), monthly: p('7.1', 'monthly'), penalty: p('9.2', 'amount') }
    }
    const big = terms('org_xingqiao')
    const small = terms('org_studio_b')
    expect(big).toEqual({ share: 0.14, studio: 0.36, debt: 7000, monthly: 500, penalty: 21000 })
    expect(small).toEqual({ share: 0.24, studio: 0.26, debt: 10320, monthly: 800, penalty: 30960 })
    // 平台 50% 之後，工作室＋主播剛好 50%（四捨五入不能多出 1%）
    expect(Math.round((big.share + big.studio) * 100)).toBe(50)
    expect(Math.round((small.share + small.studio) * 100)).toBe(50)
    expect(small.share).toBeGreaterThan(big.share)
    expect(small.debt).toBeGreaterThan(big.debt)
    expect(small.penalty).toBeGreaterThan(big.penalty)
  })

  it('條文不寫「每週／按月結算」（引擎每班入帳）', () => {
    const texts = ['assistant_basic', 'streamer_standard', 'streamer_small'].flatMap((id) => template(id).clauses.map((c: any) => c.text as string))
    for (const t of texts) expect(t).not.toMatch(/每週結算|按月結算/)
    expect(clause(template('streamer_standard'), '3.1').text).toContain('皆以總流水計')
    expect(clause(template('streamer_small'), '3.1').text).toContain('皆以總流水計')
  })

  it('助理約：低綁定、沒有違約金', () => {
    const t = template('assistant_basic')
    expect(t.kind).toBe('employment')
    expect(t.clauses.some((c: any) => c.type === 'penalty')).toBe(false)
  })
})

describe('住處與租約（04 §9；06 §6.8；決定 D10）', () => {
  it('2307：住戶卡、至少兩個容器、入門價位的月租、先付 3 個月、押金一個月', () => {
    const h = mod('housing').places?.fsic_2307
    expect(h).toMatchObject({ lease: 'lease_2307', card: 'card_resident' })
    expect(h.quality).toBeGreaterThan(1)
    expect(h.containers.map((c: any) => c.kind)).toEqual(expect.arrayContaining(['wardrobe', 'storage']))
    const t = template('lease_2307')
    expect(t.kind).toBe('lease')
    const rent = t.clauses.find((c: any) => c.type === 'rent')
    expect(rent.params.amount).toBeGreaterThanOrEqual(2500)
    expect(rent.params.amount).toBeLessThanOrEqual(6000)
    expect(rent.params.prepay).toBe(3)
    expect(t.clauses.find((c: any) => c.type === 'deposit').params.amount).toBe(rent.params.amount)
  })

  it('老小區：開局的住處與租約；開局房租 ref lease_home、金額和範本相同；沒有押金', () => {
    const r = raw()
    expect(mod('housing').places?.old_compound).toMatchObject({ lease: 'lease_old_compound' })
    expect(mod('housing').places.old_compound.quality).toBeLessThan(1)
    expect(r.start.modules.housing).toEqual({ homes: ['old_compound'] })
    expect(r.start.modules.contract.contracts).toEqual([expect.objectContaining({ id: 'lease_home', template: 'lease_old_compound', subject: 'old_compound' })])
    const t = template('lease_old_compound')
    expect(t.clauses.some((c: any) => c.type === 'deposit')).toBe(false)
    const rentClause = t.clauses.find((c: any) => c.type === 'rent')
    const rentExpense = r.start.modules.economy.expenses.find((e: any) => e.id === 'rent')
    expect(rentExpense.ref).toBe('lease_home')
    expect(rentExpense.amount).toBe(rentClause.params.amount)
    expect(rentClause.params.prepay ?? 0).toBe(0)
  })
})

describe('M4 留下的資料（決定 D12）', () => {
  it('顧明遠持住戶卡與飯店卡；2307 的描述沒有「還不能租下」；老小區沒有靜態的「住處」標籤', () => {
    const r = raw()
    expect(r.modules.access.holders.manager_gu).toEqual(expect.arrayContaining(['hotel_guest', 'resident']))
    expect(r.locations.find((l: any) => l.id === 'fsic_2307').description).not.toContain('還不能租下')
    expect(r.locations.find((l: any) => l.id === 'old_compound').tags ?? []).not.toContain('住處')
  })

  it('新的人物（有的話）都成年、年齡明確', () => {
    for (const c of raw().characters) expect(checkAge(c.age).ok, c.id).toBe(true)
  })
})

describe('第二批 C 組的資料', () => {
  it('查緝的留置地點是世界裡的地點，走得出來（AI-10、78）', () => {
    const place = mod('organization').raid.held.place
    const locations = raw().locations as any[]
    const at = locations.find((l) => l.id === place)
    expect(at?.name).toBe('轄區派出所')
    for (const l of at.links) expect(locations.find((x) => x.id === l.to).links.some((b: any) => b.to === place), l.to).toBe(true)
  })

  it('合租房的租約條文和實際扣款日一致：不寫月初收水電（AI-63）', () => {
    const clause = mod('contract').templates.flatMap((t: any) => t.clauses ?? []).find((c: any) => c.text?.startsWith('水電與網路按戶均攤'))
    expect(clause.text).toBe('水電與網路按戶均攤，每月 15 日自動扣款。')
  })
})
