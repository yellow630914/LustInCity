// 正文建檔的人物也有作息；玩家可以直接改（ADR 0078、INV-141）。
import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import type { LocationDef } from '../src/kernel'
import { SCHEDULE_PLACES_MAX } from '../src/pipeline/bookkeep'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { presentNpcIds } from '../src/pipeline/context'
import { peopleSegment, SCHEDULE_SLOTS_MAX } from '../src/pipeline/extract'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, personRoutine, type Session } from '../src/pipeline/session'
import { regenerateTurn, runTurn, switchVersion } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const NAR = '阿明把找零推過來，說下班就回家睡覺。雨慢慢停了。'.repeat(3)
const CVS = 'fsic_b1_cvs'
const FLOOR = 'fsic_23f'
/** 第 d 天（1＝週一）的幾點 */
const at = (d: number, h: number, m = 0) => ((d - 1) * 24 + h) * 60 + m
const WORK = { place: CVS, days: ['週一', '週二'], parts: ['晚上', '深夜'] }
const HOME = { place: '阿明家', parentId: FLOOR }
const ming = (schedule?: unknown, o: Record<string, unknown> = {}) => ({ new: true, name: '阿明', age: 24, description: '便利店的夜班店員，話不多', role: 'mentioned', ...(schedule !== undefined ? { schedule } : {}), ...o })
const ex = (characters: unknown[] = [], o: Record<string, unknown> = {}) => JSON.stringify({ narrativeLine: '閒晃', characters, ...o })
const game = (extraction: string[], world?: (w: World) => World, narration = NAR) =>
  testSession({ intent: '{"commands":[]}', narration, extraction: inSequence(...extraction, ex()) }, lustincity.modules, world ? { world } : {}).session
const npc = (s: Session, name = '阿明') => Object.values(s.state.npcs).find((n) => n.name === name)!
const place = (s: Session, ref: string) => moduleCtx(s).query<LocationDef>('core.space.find', ref)
const profile = (s: Session, id: string) => moduleCtx(s).query<string>('core.people.profile', id)!
const edit = (s: Session, params: Record<string, unknown>) => runInstant(s, { type: 'edit_person', params })
const made = (s: Session) => s.state.events.filter((e) => e.type === 'location_created').map((e) => (e.payload.location as LocationDef).name)
const go = (s: Session, locationId: string, time: number) => Object.assign(s.state, { locationId, time })

describe('正文建檔時一起寫作息', () => {
  it('名稱對成索引與 id；名單上沒有的地點建在它的上層裡面；之後照作息在場', async () => {
    const s = game([ex([ming([WORK, HOME])])])
    const r = await runTurn(s, '去買水')
    const id = npc(s).id
    const home = place(s, '阿明家')!
    expect([r.warnings, r.rejected]).toEqual([[], []])
    expect(npc(s).schedule).toEqual([{ locationId: CVS, days: [0, 1], parts: ['evening', 'night'] }, { locationId: home.id }])
    expect(home).toMatchObject({ parentId: FLOOR, links: [{ to: FLOOR, minutes: 1 }] })
    expect(turnChanges(s).map((c) => c.text)).toEqual(expect.arrayContaining(['新地點：阿明家', '阿明平常在整點便利店、阿明家']))

    go(s, CVS, at(2, 19))
    expect(presentNpcIds(s)).toContain(id)
    expect(moduleCtx(s).query('core.people.usualPlace', id)).toBe(CVS)
    // 週二的深夜包含週三凌晨一點
    go(s, CVS, at(3, 1))
    expect(presentNpcIds(s)).toContain(id)
    go(s, CVS, at(3, 19))
    expect(presentNpcIds(s)).not.toContain(id)
    expect(profile(s, id)).toContain('這個時段平常在：阿明家')
    go(s, home.id, at(3, 19))
    expect(presentNpcIds(s)).toContain(id)
    expect(profile(s, id)).not.toContain('平常在')
    expect(personRoutine(s, id)).toEqual({ schedule: npc(s).schedule, now: home.id })
    eachBranchReplays(s)
  })

  it('沒寫作息：和以前一模一樣，不會自動在場', async () => {
    const s = game([ex([ming()])])
    await runTurn(s, '去買水')
    expect(Object.keys(npc(s)).sort()).toEqual(['age', 'aliases', 'description', 'facts', 'id', 'name', 'origin'])
    expect(s.state.events.some((e) => e.type === 'npc_schedule_set' || e.type === 'location_created')).toBe(false)
    expect(profile(s, npc(s).id)).not.toContain('平常在')
    expect(personRoutine(s, npc(s).id)).toEqual({ schedule: [] })
  })

  it.each([
    ['沒有這個星期', { place: CVS, days: ['平日'] }, '有 1 段看不懂'],
    ['沒有這個時段', { place: CVS, parts: ['下午三點'] }, '有 1 段看不懂'],
    ['寫錯的地點 id', { place: 'loc_n99' }, '有 1 段沒有對上地點'],
    ['沒寫地點', { days: ['週一'] }, '作息有 1 筆格式不對'],
    ['不是清單', '平日在公司', '作息不是清單'],
  ])('%s：那一段略過、提醒一次，人與其他段照記', async (_n, bad, said) => {
    const s = game([ex([ming(typeof bad === 'string' ? bad : [bad, WORK])])])
    const r = await runTurn(s, '去買水')
    expect(r.warnings).toHaveLength(1)
    expect(r.warnings[0]).toContain(said)
    expect(npc(s).schedule).toEqual(typeof bad === 'string' ? undefined : [{ locationId: CVS, days: [0, 1], parts: ['evening', 'night'] }])
    expect(made(s)).toEqual([])
  })

  it('簡體、時段的 id、頓號隔開、每天與整天都認得；寫得越細的越先算；最多幾段', async () => {
    const s = game([ex([ming([{ place: '便利店', days: '每天', parts: ['整天'] }, { place: CVS, days: '周六、周日', parts: 'late_night' }, { place: FLOOR, parts: ['深夜'] }])]), ex([ming(Array.from({ length: 9 }, () => WORK), { name: '小雅' })])])
    await runTurn(s, '去買水')
    expect(npc(s).schedule).toEqual([{ locationId: CVS, days: [5, 6], parts: ['late_night'] }, { locationId: FLOOR, parts: ['night'] }, { locationId: CVS }])
    await runTurn(s, '再去一次')
    expect(npc(s, '小雅').schedule).toHaveLength(SCHEDULE_SLOTS_MAX)
  })

  it('正文這一輪到了的新地點、別名對得上的地點：不另外建', async () => {
    const s = game([ex([ming([{ place: '巷口麵店' }, { place: '便利店', parts: ['深夜'] }])], { scene: { location: '巷口麵店', description: '只有四張桌子', aliases: ['麵店'] } }), ex([ming([{ place: '麵店' }], { name: '小雅' })])])
    await runTurn(s, '去吃麵')
    expect(made(s)).toEqual(['巷口麵店'])
    expect(place(s, '巷口麵店')).toMatchObject({ id: s.state.locationId, description: '只有四張桌子' })
    expect(npc(s).schedule).toEqual([{ locationId: CVS, parts: ['night'] }, { locationId: s.state.locationId }])
    await runTurn(s, '跟老闆娘聊天')
    expect(npc(s, '小雅').schedule).toEqual([{ locationId: s.state.locationId }])
    expect(made(s)).toEqual(['巷口麵店'])
  })

  it('一輪因為作息建的地點有上限；多的那幾段不記，人都在', async () => {
    const spots = (who: string) => ['家', '公司', '健身房'].map((x) => ({ place: `${who}的${x}` }))
    const s = game([ex([ming(spots('阿明')), ming(spots('小雅'), { name: '小雅' })])])
    const r = await runTurn(s, '去買水')
    expect(made(s)).toHaveLength(SCHEDULE_PLACES_MAX)
    expect([npc(s).schedule?.length, npc(s, '小雅').schedule]).toEqual([3, undefined])
    expect(r.warnings).toEqual(['小雅的作息有 3 段沒有對上地點，沒有記下'])
  })

  it('名單上的人寫了作息不算：只有新的人', async () => {
    const s = game([ex([ming()]), ex([{ id: 'x', name: '阿明', role: 'mentioned', schedule: [HOME] }])])
    await runTurn(s, '去買水')
    await runTurn(s, '再去一次')
    expect([npc(s).schedule, made(s)]).toEqual([undefined, []])
  })

  it('同一個時段以紀要為準（ADR 0020、0077）：正文寫他離開就不在，到下一個時段才照作息', async () => {
    const id = () => npc(s).id
    const s = game([ex([ming([{ place: CVS }], { role: 'present' })]), ex([{ name: '阿明', role: 'mentioned' }])])
    go(s, CVS, at(2, 10))
    await runTurn(s, '結帳')
    expect(presentNpcIds(s)).toContain(id())
    await runTurn(s, '看他下班走掉')
    expect(presentNpcIds(s)).not.toContain(id())
    s.state.time = at(2, 19)
    expect(presentNpcIds(s)).toContain(id())
  })

  it('親密場景認得他平常就在這裡（還是要先挑怎麼寫）；不在這裡時擋下', async () => {
    const s = game([ex([ming([{ place: CVS, parts: ['晚上'] }])])])
    await runTurn(s, '去買水')
    const start = () => resolveCommands(s, [{ id: 'x', type: 'start_intimate', params: { with: '阿明' }, source: 'intent', tier: 1 }], { ambient: false }).rejected
    go(s, CVS, at(3, 19))
    expect(start()).toEqual(['開始親密場景：還沒有挑要怎麼做'])
    go(s, CVS, at(3, 10))
    expect(start()).toEqual(['開始親密場景：阿明不在身邊'])
  })

  it('重新生成：這一版的作息與地點跟著退掉，照新的正文；切回來還在', async () => {
    const s = game([ex([ming([WORK, HOME])]), ex([ming([{ place: '河堤' }])])])
    await runTurn(s, '去買水')
    const first = structuredClone(npc(s).schedule)
    await regenerateTurn(s)
    expect(place(s, '阿明家')).toBeUndefined()
    expect(npc(s).schedule).toEqual([{ locationId: place(s, '河堤')!.id }])
    switchVersion(s, 't1v1')
    expect(npc(s).schedule).toEqual(first)
    eachBranchReplays(s)
  })

  it('撤銷：作息那一行、新地點那一行各自撤；地點撤掉之後他就不會在那裡', async () => {
    const s = game([ex([ming([HOME])])])
    await runTurn(s, '去買水')
    const line = (t: string) => turnChanges(s).find((c) => c.text === t)!.eventId
    const home = place(s, '阿明家')!.id
    expect(undoChange(s, line('新地點：阿明家')).ok).toBe(true)
    expect(personRoutine(s, npc(s).id)).toEqual({ schedule: [] })
    expect(profile(s, npc(s).id)).not.toContain('平常在')
    expect(home).toBeTruthy()
    expect(undoChange(s, line('阿明平常在阿明家')).ok).toBe(true)
    expect(npc(s)).not.toHaveProperty('schedule')
  })

  it('移除的人不會照作息出現，恢復之後照舊', async () => {
    const s = game([ex([ming([{ place: CVS }])])])
    await runTurn(s, '去買水')
    const npcId = npc(s).id
    go(s, CVS, at(3, 10))
    expect(presentNpcIds(s)).toContain(npcId)
    runInstant(s, { type: 'remove_person', params: { npcId } })
    expect(presentNpcIds(s)).not.toContain(npcId)
    runInstant(s, { type: 'restore_person', params: { npcId } })
    expect(presentNpcIds(s)).toContain(npcId)
  })

  it('萃取的說明：星期與時段用這個世界的名稱；沒有星期的世界不提；短', () => {
    const line = (w?: (x: World) => World) => peopleSegment.spec(game([], w)).split('\n').find((l) => l.startsWith('新的人一定要寫 "schedule"'))!
    expect(line()).toContain('星期用週一、週二、週三、週四、週五、週六、週日，時段用凌晨、早上、白天、晚上、深夜（依序從 02:00、06:00、09:00、18:00、22:00 開始）')
    expect([...line()].length).toBeLessThan(310)
    const plain = line((w) => ({ ...w, calendar: undefined, dayParts: [{ id: 'light', name: '日間', start: '06:00' }, { id: 'dark', name: '夜間', start: '18:00' }] }))
    expect(plain).toContain('時段用日間、夜間')
    expect(plain).not.toMatch(/星期|days/)
  })
})

describe('玩家改作息（edit_person）', () => {
  const zhou = 'roommate_zhou'

  it('世界包的人：整份取代、清空、改常駐地點；不花一輪；世界包不變', () => {
    const s = game([])
    const before = personRoutine(s, zhou)
    const def = structuredClone(s.world.characters[zhou])
    const [turn, time] = [s.state.turn, s.state.time]
    expect(edit(s, { npcId: zhou, schedule: [{ locationId: CVS, days: [2, 0], parts: ['night', 'day'] }] })).toEqual({ ok: true })
    expect(personRoutine(s, zhou)).toMatchObject({ schedule: [{ locationId: CVS, days: [0, 2], parts: ['day', 'night'] }] })
    go(s, CVS, at(1, 12))
    expect(presentNpcIds(s)).toContain(zhou)
    Object.assign(s.state, { time })
    expect(edit(s, { npcId: zhou, schedule: [] })).toEqual({ ok: true })
    expect(personRoutine(s, zhou)).toEqual(before)
    expect(edit(s, { npcId: zhou, locationId: '' })).toEqual({ ok: true })
    expect(personRoutine(s, zhou)).toEqual({ schedule: [] })
    expect(edit(s, { npcId: zhou, locationId: CVS })).toEqual({ ok: true })
    expect(presentNpcIds(s)).toContain(zhou)
    expect([s.state.turn, s.state.time, s.world.characters[zhou]]).toEqual([turn, time, def])
    expect(s.state.events.filter((e) => e.type === 'npc_edited').map((e) => e.manual && e.summary)).toEqual([`改了${def!.name}的作息`, `改了${def!.name}的作息`, `改了${def!.name}的常駐地點`, `改了${def!.name}的常駐地點`])
    eachBranchReplays(s)
  })

  it('只改別的欄位：作息照世界包，存檔裡不另外寫', () => {
    const s = game([])
    expect(edit(s, { npcId: zhou, age: 30 })).toEqual({ ok: true })
    expect(s.state.npcs[zhou]).not.toHaveProperty('schedule')
    expect(s.state.npcs[zhou]).not.toHaveProperty('locationId')
  })

  it('正文建的人：改了之後不能撤銷 AI 寫的那一份；重新生成、切換版本都照玩家改的', async () => {
    const s = game([ex([ming([WORK])]), ex([ming([HOME])])])
    await runTurn(s, '去買水')
    const npcId = npc(s).id
    const mine = [{ locationId: FLOOR, parts: ['day'] }]
    expect(edit(s, { npcId, schedule: mine })).toEqual({ ok: true })
    expect(turnChanges(s).find((c) => c.text.startsWith('阿明平常在'))!.undoable).toBe(false)
    await regenerateTurn(s)
    expect(s.state.npcs[npcId]!.schedule).toEqual(mine)
    switchVersion(s, 't1v1')
    expect(s.state.npcs[npcId]!.schedule).toEqual(mine)
    expect(edit(s, { npcId, schedule: [] })).toEqual({ ok: true })
    expect(personRoutine(s, npcId)).toEqual({ schedule: [] })
    eachBranchReplays(s)
  })

  it.each([
    [{ schedule: [{ locationId: 'nowhere' }] }, '沒有「nowhere」這個地點'],
    [{ schedule: [{ days: [1] }] }, '作息要選地點'],
    [{ schedule: [{ locationId: CVS, days: [7] }] }, '作息的星期不對'],
    [{ schedule: [{ locationId: CVS, parts: ['noon'] }] }, '作息的時段不對'],
    [{ schedule: ['便利店'] }, '作息的格式不對'],
    [{ schedule: [] }, '沒有要改的'],
    [{ locationId: 'nowhere' }, '沒有「nowhere」這個地點'],
  ])('不收 %j：說明理由，什麼都不變', (params, reason) => {
    const s = game([])
    const before = structuredClone(s.state)
    expect(edit(s, { npcId: zhou, ...params })).toEqual({ ok: false, reason })
    expect(s.state).toEqual(before)
  })
})

it('舊存檔（人物沒有這兩個欄位）：讀進來一字不變', async () => {
  const s = game([ex([ming()])])
  await runTurn(s, '去買水')
  const back = saveAndLoad(s)
  expect(coreOf(back.state)).toEqual(coreOf(s.state))
  expect(npc(back)).not.toHaveProperty('schedule')
  expect(presentNpcIds(back)).toEqual(presentNpcIds(s))
})
