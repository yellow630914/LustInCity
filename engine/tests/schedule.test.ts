// 人物的作息（ADR 0077、INV-140）：平常在哪裡只是預設，正文寫到她在別處時以紀要為準。
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { presentNpcIds } from '../src/pipeline/context'
import { runTurn } from '../src/pipeline/turn'
import { worldProblems } from '../src/pipeline/session'
import { mergePacks, sanitizeWorldPack } from '../src/world/pack'
import { usualPlace } from '../src/world/schedule'
import { lustincity } from '../src/worlds/lustincity'
import { testSession, fullPacks } from './helpers'

const raw = JSON.parse(readFileSync(new URL('../../packs/shen-yi-18f.json', import.meta.url), 'utf8'))
const world = () => mergePacks(structuredClone([...fullPacks(), raw].map((p) => sanitizeWorldPack(p).pack)))
/** 第 d 天（1＝週一）的幾點 */
const at = (d: number, h: number, m = 0) => ((d - 1) * 24 + h) * 60 + m
const HOME = 'fsic_2316', CO = 'dechang_office', TS = 'fsic_18f_ts'

describe('作息', () => {
  it.each([
    ['mo_xiaoning', 1, 8, HOME], ['mo_xiaoning', 1, 9, CO], ['mo_xiaoning', 1, 17, CO], ['mo_xiaoning', 1, 18, HOME],
    ['mo_xiaoning', 3, 20, TS], ['mo_xiaoning', 3, 23, HOME], ['mo_xiaoning', 6, 12, HOME], ['mo_xiaoning', 8, 12, CO],
    ['wei_dechang', 5, 12, CO], ['wei_dechang', 5, 23, undefined], ['wei_dechang', 6, 12, undefined],
    ['nana', 7, 21, TS], ['nana', 7, 25, TS], ['nana', 7, 12, 'fsic_2215'], ['li_pingshu', 1, 10, 'fsic_3608'], ['yuaner', 1, 10, 'fsic_2320'], ['alice', 2, 3, 'fsic_2321'], ['resident_xu', 1, 12, 'fsic_23f'],
  ])('%s 第 %i 天 %i 點', (id, d, h, place) => {
    const w = world()
    const c = w.characters[id]!
    if (id === 'resident_xu') expect(usualPlace(w, c, at(d, h))).toBe(c.locationId)
    else expect(usualPlace(w, c, at(d, h))).toBe(place)
  })

  it('跨過午夜的時段算開始的那一天', () => {
    const w = world()
    const c = { ...w.characters.nana!, schedule: [{ locationId: TS, days: [4], parts: ['night'] }], locationId: undefined } as never
    expect([at(5, 23), at(6, 1, 30), at(6, 2), at(6, 23), at(5, 1)].map((t) => usualPlace(w, c, t))).toEqual([TS, TS, undefined, undefined, undefined])
    expect(usualPlace({ ...w, calendar: undefined } as never, c, at(1, 1))).toBeUndefined()
  })

  it('寫壞的段落：沒有地點的略過；不存在的地點、時段、星期列為問題', () => {
    const p = structuredClone(raw)
    p.characters[0].schedule = [{ days: [1] }, 5, { locationId: 'nowhere', parts: ['noon', 3], days: [9, 'x', 1.5] }]
    const { pack, problems } = sanitizeWorldPack(p)
    expect(pack.characters[0]!.schedule).toEqual([{ locationId: 'nowhere', parts: ['noon'], days: [9] }])
    expect(JSON.stringify(problems)).toContain('作息有 2 段沒寫地點')
    const said = JSON.stringify(worldProblems(mergePacks([...fullPacks().map((x) => sanitizeWorldPack(x).pack), pack]), lustincity.modules))
    for (const x of ['nowhere 不存在', '沒有「noon」', '星期 9 超出範圍']) expect(said).toContain(x)
  })

  it('在公司遇到她；正文寫她離開，這個時段就不在；傍晚回家也照作息', async () => {
    const tags: string[] = []
    const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: '（正文）', extraction: () => `{"narrativeLine":"上班","characters":[${tags.shift() ?? ''}],"facts":[]}` }, lustincity.modules, { world })
    s.state.time = at(2, 10)
    s.state.locationId = CO
    expect(presentNpcIds(s).sort()).toEqual(['mo_xiaoning', 'wei_dechang'])
    s.state.locationId = HOME
    expect(presentNpcIds(s)).toEqual([])
    await runTurn(s, '喊墨小凝')
    expect(JSON.stringify(fake.calls.filter((c) => c.task === 'narration'))).toContain('這個時段平常在：德昌商貿')
    s.state.locationId = CO
    tags.push('{"id":"mo_xiaoning","role":"mentioned"}')
    await runTurn(s, '她請假了')
    expect(presentNpcIds(s)).toEqual(['wei_dechang'])
    s.state.time = at(2, 19)
    expect(presentNpcIds(s)).toEqual([])
    s.state.locationId = HOME
    expect(presentNpcIds(s)).toEqual(['mo_xiaoning'])
  })
})
