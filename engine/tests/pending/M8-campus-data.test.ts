// M8-campus-data 的驗收測試（dev/work/M8-campus-data.md；09 章 §1、§4.1、§7；15 章 §3 ①；ADR 0049 §5、§6）：
// 學校、選修與進修班的目錄、開局的「學生」與「住宿舍」、宿舍這個住處與兩位室友。
// 工單完成前會失敗（資料還不存在）；型別上用 any 存取。已用照工單補上的資料跑通過。
// 如果是測試自己寫錯，照工單改測試並在回報寫明。
// 移到 engine/tests/ 時：'../../src' 改成 '../src'、'../helpers' 改成 './helpers'。
// 跑法（engine/）：npx vitest run tests/pending/M8-campus-data.test.ts

import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { checkAge } from '../../src/core/validate'
import { runInstant } from '../../src/pipeline/changes'
import { moduleCtx, newGameFromWorld, type Session } from '../../src/pipeline/session'
import { runTurn } from '../../src/pipeline/turn'
import { sanitizeWorldPack } from '../../src/world/pack'
import { applyStart, pickList } from '../../src/world/start'
import type { World } from '../../src/world/types'
import { lustincity } from '../../src/worlds/lustincity'
import { dataPath, eachBranchReplays, readJson, testSession } from '../helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60
const DORM = 'university_dorm'
const HOME = 'old_compound'
const base = () => any(readJson(dataPath('base.json')))
const mod = (name: string) => any(base().modules?.[name] ?? {})
const loc = (id: string) => any(base().locations.find((l: any) => l.id === id))
const option = (id: string) => any((base().start.options ?? []).find((o: any) => o.id === id) ?? {})
const catalog = () => (mod('courses').catalog ?? []) as any[]
const electives = () => catalog().filter((c) => c.elective === true)
const mates = () => (option('dorm').npcIds ?? []) as string[]

/** 「週二、週四 19:00-21:00」→ 每一堂 { 星期幾, 開始, 結束 }；看不懂時是空的 */
function slots(time: string) {
  const m = /^(週[一二三四五六日](?:、週[一二三四五六日])*) (\d\d):(\d\d)-(\d\d):(\d\d)$/.exec(time ?? '')
  if (!m) return []
  const [start, end] = [Number(m[2]) * 60 + Number(m[3]), Number(m[4]) * 60 + Number(m[5])]
  return m[1]!.split('、').map((d) => ({ day: '一二三四五六日'.indexOf(d[1]!), start, end }))
}

/** 勾這幾項開一局（選修用資料的預設）；沒有偶遇、沒有主動的訊息 */
function open(chosen: string[], patch: (w: any) => void = () => {}) {
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.start = applyStart(x, chosen.map((id) => ({ id })))
    for (const t of x.modules.encounters.tables) t.chance = 0
    x.modules.phone.proactive = { ...x.modules.phone.proactive, perDay: 0 }
    patch(x)
    return x
  }
  const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: '她坐在床邊，把東西一件一件放好。', extraction: '{"narrativeLine":"整理東西","facts":[]}', summarization: '{"parts":[],"facts":[],"courses":[]}' }, lustincity.modules, { world })
  return { s, fake }
}
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)

describe('地點與住處', () => {
  it('宿舍：在大學底下、五分鐘；描述寫四人間、上床下桌、隔音差、晚上十一點關大門、叫醒宿管；不做門禁時段', () => {
    expect(loc(DORM)).toMatchObject({ name: '滬海城市大學宿舍', parentId: 'university' })
    expect(loc(DORM).links).toContainEqual(expect.objectContaining({ to: 'university', minutes: 5 }))
    expect(loc('university').links).toContainEqual(expect.objectContaining({ to: DORM, minutes: 5 }))
    for (const t of ['四人間', '上床下桌', '隔音', '十一點', '宿管']) expect(loc(DORM).description, t).toContain(t)
    expect(mod('hours').places[DORM]).toBeUndefined()
    expect(mod('access').places[DORM]).toBeUndefined()
  })

  it('住宿約與住處：每月 ¥200、兩條住宿規定、寫明限在校學生；睡眠 0.85', () => {
    const t = mod('contract').templates.find((x: any) => x.id === 'lease_dorm')
    expect(t).toMatchObject({ kind: 'lease' })
    expect(t.clauses.find((c: any) => c.type === 'rent').params.amount).toBe(200)
    expect(t.clauses.filter((c: any) => c.type !== 'rent').length).toBeGreaterThanOrEqual(2)
    expect(JSON.stringify(t)).toContain('在校學生')
    expect(mod('housing').places[DORM]).toMatchObject({ lease: 'lease_dorm', quality: 0.85 })
  })
})

describe('課程的資料（modules.courses）', () => {
  it('一學期 8 週、休 1 週；學校；談得到課的地點；途中的事兩件、機率低、不提特定的課', () => {
    const c = mod('courses')
    expect(c.terms).toEqual({ weeks: 8, break: 1 })
    expect(c.schools.huhai).toMatchObject({ name: '滬海城市大學', place: 'university', note: expect.stringMatching(/./) })
    expect([...c.places].sort()).toEqual(['fsic_b3_inner', 'university'])
    expect(c.interruptions).toHaveLength(2)
    for (const r of c.interruptions) {
      expect(r).toMatchObject({ id: expect.any(String), chance: 0.04, text: expect.stringMatching(/./) })
      for (const k of catalog()) expect(`${r.text}${r.hook ?? ''}`, k.name).not.toContain(k.name)
    }
  })

  it('選修 8 門：在大學、有說明、時段看得懂、一週一到兩次、平日白天與晚上都有；任意兩門最多撞一次', () => {
    const list = electives()
    expect(list).toHaveLength(8)
    expect(new Set(catalog().map((c) => c.id)).size).toBe(catalog().length)
    expect(new Set(catalog().map((c) => c.name)).size).toBe(catalog().length)
    for (const c of list) {
      expect(c, c.name).toMatchObject({ place: 'university', note: expect.stringMatching(/.{6,}/) })
      const s = slots(c.time)
      expect([1, 2], `${c.name}：${c.time}`).toContain(s.length)
      for (const x of s) expect([x.day <= 4, x.start >= 8 * 60, x.end <= 22 * 60, x.end - x.start >= 60, x.end - x.start <= 180], `${c.name}：${c.time}`).toEqual([true, true, true, true, true])
    }
    const all = list.flatMap((c) => slots(c.time))
    expect(all.filter((x) => x.start < 18 * 60).length).toBeGreaterThanOrEqual(3)
    expect(all.filter((x) => x.start >= 18 * 60).length).toBeGreaterThanOrEqual(3)
    expect(new Set(all.map((x) => x.day)).size).toBeGreaterThanOrEqual(4)
    list.forEach((a, i) => list.slice(i + 1).forEach((b) => expect(slots(a.time).flatMap((x) => slots(b.time).filter((y) => x.day === y.day && x.start < y.end && y.start < x.end)).length, `${a.name} 和 ${b.name}`).toBeLessThanOrEqual(1)))
  })

  it('進修班 1 門：不是選修、週二週四 19:00-21:00、6 週、學費參考 ¥3,600', () => {
    const rest = catalog().filter((c) => !c.elective)
    expect(rest).toHaveLength(1)
    expect(rest[0]).toMatchObject({ name: '夜間進修班', place: 'university', time: '週二、週四 19:00-21:00', weeks: 6, fee: 3600 })
  })
})

describe('室友', () => {
  it('兩位，20、21 歲，常駐宿舍，描述一到兩句；只有開局的項目提到她們', () => {
    expect(mates()).toHaveLength(2)
    const people = mates().map((id) => base().characters.find((c: any) => c.id === id))
    expect(people.map((c: any) => c.age).sort()).toEqual([20, 21])
    for (const c of people) {
      expect(checkAge(c.age).ok).toBe(true)
      expect(c.locationId).toBe(DORM)
      expect(c.description.split('。').filter(Boolean).length).toBeLessThanOrEqual(2)
    }
    const w = base()
    delete w.start.options
    w.characters = w.characters.filter((c: any) => !mates().includes(c.id))
    for (const id of mates()) expect(JSON.stringify(w), id).not.toContain(`"${id}"`)
  })

  it('移除任一位不丟錯：開局之後移除，或世界包裡沒有這個人', async () => {
    expect(mates()).toHaveLength(2)
    for (const id of mates()) {
      const a = open(['student', 'dorm'])
      expect(runInstant(a.s, { type: 'remove_person', params: { npcId: id } })).toEqual({ ok: true })
      await runTurn(a.s, '整理桌面')
      const b = open(['student', 'dorm'], (w) => void delete w.characters[id])
      await runTurn(b.s, '整理桌面')
      expect([a.s.state.records.length, b.s.state.records.length]).toEqual([1, 1])
    }
  })
})

describe('開局的項目（start.options）', () => {
  it('兩個項目：學生、住宿舍（要先勾學生）；世界包與世界資料的檢查沒有問題；不寫 M10 的東西', () => {
    expect((base().start.options ?? []).map((o: any) => [o.id, o.label, o.needs])).toEqual([['student', '學生', undefined], ['dorm', '住宿舍', 'student']])
    expect(sanitizeWorldPack(base()).problems).toEqual([])
    for (const chosen of [[], ['student'], ['student', 'dorm']]) {
      const { s } = open(chosen)
      expect(s.kernel.dataProblems(s.world), chosen.join('、')).toEqual([])
    }
    for (const t of ['貸款', '獎學金', '獎助', '學姐']) expect(JSON.stringify([base().start.options, loc(DORM), mod('courses')]), t).not.toContain(t)
  })

  it('都不勾：開局和加這些資料之前一字不差', () => {
    const { options, ...start } = base().start
    expect(options).toHaveLength(2)
    expect(createHash('sha256').update(JSON.stringify(start)).digest('hex')).toBe('af242aa7a9c8742a09760195f529047aebb72b2323f0d60e9402fe0a0b8f61c8')
    const { s } = open([])
    expect([s.state.locationId, q(s, 'housing.homes'), q(s, 'phone.contacts')]).toEqual([HOME, [HOME], ['roommate_zhou']])
    expect(newGameFromWorld({ ...s.world, start: applyStart(s.world, []) }, { seed: 1 })).toEqual(newGameFromWorld(s.world, { seed: 1 }))
  })

  it('學生：描述、學籍、從選修裡挑（預設兩門、不撞時間）；照舊住老小區，周以寧還在', async () => {
    const o = option('student')
    expect(o.description).toMatch(/^在滬海城市大學念書/)
    expect(o.picks).toMatchObject({ module: 'courses', from: 'catalog', where: 'elective', to: 'take', title: '這學期的選修' })
    expect(o.picks.default).toHaveLength(2)
    const { s } = open(['student'])
    expect(pickList(s.world, o).map((c) => c.id)).toEqual(electives().map((c) => c.id))
    const mine = any(s.world.start!.modules).courses
    expect(mine).toEqual({ school: { id: 'huhai', note: '廣告系大三' }, take: expect.arrayContaining(o.picks.default) })
    expect(mine.take).toHaveLength(2)
    const [a, b] = mine.take.map((id: string) => slots(catalog().find((c) => c.id === id).time))
    expect(a.flatMap((x: any) => b.filter((y: any) => x.day === y.day && x.start < y.end && y.start < x.end))).toEqual([])
    expect(s.state.protagonist.description).toBe(o.description)
    expect([s.state.locationId, q(s, 'housing.homes'), q(s, 'phone.contacts')]).toEqual([HOME, [HOME], ['roommate_zhou']])
    expect(q(s, 'contract.contracts').map((c: any) => c.template)).toEqual(['lease_old_compound'])
    await runTurn(s, '整理書包')
    expect(s.state.npcs.roommate_zhou).toBeDefined()
    // 自己挑別的
    const ids = electives().slice(-3).map((c) => c.id)
    expect(any(applyStart(s.world, [{ id: 'student', picks: ids }]).modules).courses.take).toEqual(ids)
  })

  it('學生加宿舍：住處、租約、衣櫃、室友、聯絡人、關係都對得上；老小區不是住處；住宿費 ¥200、通訊費 ¥60', async () => {
    const { s } = open(['student', 'dorm'])
    expect([s.state.locationId, q(s, 'housing.homes'), q(s, 'housing.isHome', HOME)]).toEqual([DORM, [DORM], false])
    expect(q(s, 'contract.contracts')).toEqual([expect.objectContaining({ id: 'lease_home', template: 'lease_dorm', subject: DORM })])
    expect([...q(s, 'phone.contacts')].sort()).toEqual([...mates()].sort())
    expect(Object.keys(q(s, 'relations.all')).sort()).toEqual([...mates()].sort())
    expect(s.state.npcs.roommate_zhou).toBeUndefined()

    // 容器搬過來，id 不變、衣物一件都沒少，拿得到
    const before = open([]).s
    const boxes = q(s, 'inventory.containers').filter((c: any) => ['home_closet', 'home_room'].includes(c.id))
    expect(boxes.map((c: any) => c.location)).toEqual([DORM, DORM])
    for (const c of boxes) expect(c.name).not.toContain('合租')
    expect(q(s, 'inventory.items')).toEqual(q(before, 'inventory.items'))
    expect(q(s, 'inventory.accessible', 'it_pajama_top')).toBe(true)

    // 過一個月：房租與雜項照宿舍的扣
    await runTurn(s, '整理床鋪')
    for (const id of mates()) expect(s.state.npcs[id], id).toBeDefined()
    await runTurn(s, '', { commands: [{ type: 'wait', params: { minutes: 31 * DAY } }] })
    const bills = s.state.events.filter((e) => e.type === 'bill_charged').map((e) => [e.payload.expense, e.payload.amount])
    expect(bills).toContainEqual(['rent', 200])
    expect(bills).toContainEqual(['utilities', 60])
    expect(new Set(bills.map(([id]) => id)).size).toBe(2)
    eachBranchReplays(s)
  })

  it('三種開局都能玩一輪，提示詞的住處對得上', async () => {
    for (const [chosen, home] of [[[], '老小區合租房'], [['student'], '老小區合租房'], [['student', 'dorm'], '滬海城市大學宿舍']] as const) {
      const { s, fake } = open([...chosen])
      const r = await runTurn(s, '看看四周')
      expect(r.warnings, chosen.join('、')).toEqual([])
      expect(fake.calls.find((c) => c.task === 'narration')!.user, chosen.join('、')).toContain(home)
    }
  })
})
