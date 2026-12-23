// M1 萃取放寬（ADR 0007）：正文寫出來就是結果。萃取照正文記錄地點與時間，只做結構檢查；
// 萃取分「時空、角色、事件與狀態」三段，可以合成一個請求或拆成多個請求。

import { describe, expect, it } from 'vitest'
import { inSequence, type FakeReply } from '../src/ai/fake'
import type { ChatRequest } from '../src/ai/types'
import type { Command } from '../src/core/types'
import { formatWorldTime, type LocationDef } from '../src/kernel'
import { PLACE_DESC_MAX, PLACE_NAME_MAX } from '../src/modules/core'
import { turnChanges as turnChangesOf, undoChange } from '../src/pipeline/changes'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { energyFixture } from '../src/testing/fixtures'
import { coreOf, energy, saveAndLoad, testSession } from './helpers'

const NAR = '你搭上公車穿過半個城，在巷口一家舊書店前下了車，一待就是一下午。'.repeat(3)
const ex = (o: object) => JSON.stringify({ narrativeLine: '出門逛逛', ...o })
const NOTHING = '{"commands":[]}'
const cmd = (type: string, params: Record<string, unknown>, source: Command['source'] = 'extraction', id = `${type}-${source}`): Command => ({ id, type, params, source, tier: 1 })

function session(extraction: FakeReply, intent: FakeReply = NOTHING) {
  return testSession({ intent, narration: NAR, extraction }, [energyFixture])
}

const at = (s: ReturnType<typeof session>['session'], t: number) => formatWorldTime(s.world.calendar, t)
const find = (s: ReturnType<typeof session>['session'], ref: string) => moduleCtx(s).query<LocationDef>('core.space.find', ref)

describe('萃取照正文記錄地點（ADR 0007）', () => {
  it('清單上的地點：不檢查到不到得了、不另外加移動時間', async () => {
    const { session: s } = session(ex({ scene: { location: '四季國際中心 B1-B2 生活層' } }))
    expect(s.state.locationId).toBe('old_compound')
    const r = await runTurn(s, '出門')
    expect(s.state.locationId).toBe('fsic_b1')
    expect(s.state.time).toBe(r.brief.time)
    const lines = r.changes.filter((c) => c.kind === 'change')
    expect(lines.map((c) => [c.text, c.icon, c.undoable])).toEqual([['來到四季國際中心 B1-B2 生活層', 'pin', true]])
    expect(s.state.events.some((e) => e.type === 'location_created')).toBe(false)
    // 紀要的地點是這一輪結束時的
    expect(r.record.location).toBe('fsic_b1')
    expect(r.record.text).toContain('四季國際中心 B1-B2 生活層')
  })

  it('清單上沒有的地點照正文新建：之後可以用名稱前往、出現在地點清單、存讀檔與重播一致', async () => {
    const { session: s } = session(inSequence(ex({ scene: { location: '巷口的舊書店', description: '堆滿二手書的小店' } }), '{}'))
    const base = structuredClone(s.state)
    const r = await runTurn(s, '出門')
    const place = find(s, '巷口的舊書店')!
    expect(place).toMatchObject({ name: '巷口的舊書店', description: '堆滿二手書的小店' })
    expect(place.id).toMatch(/^loc_n/)
    expect(s.state.locationId).toBe(place.id)
    expect(r.changes.filter((c) => c.kind === 'change').map((c) => [c.text, c.icon])).toEqual([
      ['新地點：巷口的舊書店', 'map'],
      ['來到巷口的舊書店', 'pin'],
    ])
    expect(r.record.text).toContain('巷口的舊書店')
    // 下一輪：判定摘要的地點、意圖解析看得到這個地點
    const r2 = await runTurn(s, '看看書')
    expect(r2.brief.location).toBe('巷口的舊書店')
    expect(r2.prompts.intent?.user).toContain(`${place.id}=巷口的舊書店`)
    // 回去再用名稱過來（寫正文之前的移動：引擎決定花多久）
    resolveCommands(s, [cmd('move', { to: 'old_compound' }, 'intent', 'm1')], { ambient: false })
    expect(s.state.locationId).toBe('old_compound')
    const back = resolveCommands(s, [cmd('move', { to: '巷口的舊書店' }, 'intent', 'm2')], { ambient: false })
    expect(back.rejected).toEqual([])
    expect(s.state.locationId).toBe(place.id)
    // 存讀檔、重播
    const loaded = saveAndLoad(s)
    expect(find(loaded, '巷口的舊書店')).toEqual(place)
    expect(coreOf(s.kernel.replay(base, s.state.events))).toEqual(coreOf(s.state))
  })

  it('同名的地點不重複建立；名稱與描述截在安全網（ADR 0021）', async () => {
    const long = '很長的名字'.repeat(20)
    const { session: s } = session(inSequence(ex({ scene: { location: '巷口的舊書店' } }), ex({ scene: { location: 'old_compound' } }), ex({ scene: { location: '巷口的舊書店' } }), ex({ scene: { location: long, description: '描述'.repeat(300) } })))
    for (let i = 0; i < 4; i++) await runTurn(s, '走走')
    const places = moduleCtx(s).query<LocationDef[]>('core.space.places')!
    expect(places.map((p) => p.name)).toEqual(['巷口的舊書店', long.slice(0, PLACE_NAME_MAX)])
    expect(places[1]!.description.length).toBe(PLACE_DESC_MAX)
  })

  it('撤銷：先撤銷「來到……」回到原地，才能撤銷「新地點」', async () => {
    const { session: s } = session(ex({ scene: { location: '巷口的舊書店' } }))
    const r = await runTurn(s, '出門')
    const id = (text: string) => r.changes.find((c) => c.text === text)!.eventId
    expect(r.changes.find((c) => c.text === '新地點：巷口的舊書店')!.undoable).toBe(false)
    expect(undoChange(s, id('新地點：巷口的舊書店')).ok).toBe(false)
    expect(undoChange(s, id('來到巷口的舊書店')).ok).toBe(true)
    expect(s.state.locationId).toBe('old_compound')
    // 紀要的地點連動（02 章 §2.2.1 撤銷連動）
    expect(s.state.records.at(-1)!.location).toBe('old_compound')
    expect(s.state.records.at(-1)!.text).toContain('老小區合租房')
    expect(undoChange(s, id('新地點：巷口的舊書店')).ok).toBe(true)
    expect(find(s, '巷口的舊書店')).toBeUndefined()
    expect(turnChangesOf(s).filter((c) => c.undone).map((c) => c.text)).toEqual(['新地點：巷口的舊書店', '來到巷口的舊書店'])
    const base = structuredClone(s.timeline.root.state)
    expect(coreOf(s.kernel.replay(base, s.state.events))).toEqual(coreOf(s.state))
  })

  it('萃取送來移動（判定類的行動）：照正文記錄成到達，不加移動時間、不套寫正文之前的門禁規則', () => {
    const { session: s } = testSession({}, [
      energyFixture,
      {
        id: 'test.gate',
        name: '門禁',
        tier: 'world',
        validators: [{ id: 'gate', appliesTo: ['move'], plausibility: true, check: () => ({ ok: false, severity: 'reject', reason: '要刷卡' }) }],
      },
    ])
    const t = s.state.time
    expect(resolveCommands(s, [cmd('move', { to: 'fsic_1f' }, 'intent')], { ambient: false }).rejected).toEqual(['移動：要刷卡'])
    const r = resolveCommands(s, [cmd('move', { to: 'fsic_1f' })], { ambient: false })
    expect(r.rejected).toEqual([])
    expect(s.state.locationId).toBe('fsic_1f')
    expect(s.state.time).toBe(t)
  })
})

describe('萃取照正文記錄時間（ADR 0007）', () => {
  it('寫了時刻：推進到那個時刻，列在本輪變化（不能撤銷）', async () => {
    const { session: s } = session(ex({ scene: { time: '16:30' } }))
    const r = await runTurn(s, '逛書店')
    expect(s.state.time).toBe(16 * 60 + 30)
    const line = r.changes.find((c) => c.icon === 'hourglass')!
    expect(line.text).toBe(`時間過了 7 小時 25 分鐘（現在 ${at(s, 16 * 60 + 30)}）`)
    expect(line.undoable).toBe(false)
    expect(r.record.time).toBe(16 * 60 + 30)
  })

  it('不設上限：寫了日子可以跨好幾天；只寫經過的分鐘數也可以', async () => {
    const { session: s } = session(inSequence(ex({ scene: { time: '08:00', day: '後天' } }), ex({ scene: { minutes: 2000 } })))
    await runTurn(s, '出遠門')
    expect(s.state.time).toBe(2 * 1440 + 8 * 60)
    const r2 = await runTurn(s, '再出遠門')
    expect(s.state.time).toBe(r2.brief.time + 2000)
  })

  it('跨過午夜：沒有寫日子時取離正文開始最近的那一個', () => {
    const { session: s } = testSession({}, [energyFixture])
    s.state.time = 23 * 60 + 30
    resolveCommands(s, [cmd('advance_time', { time: '01:00' })], { ambient: false })
    expect(s.state.time).toBe(1440 + 60)
  })

  it('時間不能倒退：早於正文開始的時刻不記錄，理由是給人看的文字', async () => {
    const { session: s } = session(ex({ scene: { time: '08:00' } }))
    const r = await runTurn(s, '出門')
    expect(s.state.time).toBe(r.brief.time)
    expect(r.changes.filter((c) => c.kind === 'rejected').map((c) => c.text)).toEqual([
      // 同一天只寫時刻；since 是正文開始的時刻（P-12）
      `沒有記錄：時間：時間不能倒退（正文寫的是 08:00，這段正文從 ${at(s, r.brief.time).slice(-5)} 開始）`,
    ])
    const r2 = resolveCommands(s, [cmd('advance_time', { minutes: -10 })], { ambient: false })
    expect(r2.rejected[0]).toMatch(/^時間：時間不能倒退/)
    expect(resolveCommands(s, [cmd('advance_time', { time: '幾點' })], { ambient: false }).rejected).toEqual(['時間：看不懂時刻「幾點」'])
  })

  it('同一輪的其他指令已經推進過頭：不算倒退、不重複推進', async () => {
    const { session: s } = session(ex({ scene: { minutes: 30 }, commands: [{ type: 'rest', params: {} }] }))
    const r = await runTurn(s, '睡一下')
    // 休息推進 60 分鐘；正文寫過了 30 分鐘：不再推進，也不拒絕
    expect(s.state.time).toBe(r.brief.time + 60)
    expect(r.rejected).toEqual([])
    expect(energy(s)).toBe(98)
  })

  it('萃取送來等待（判定類的行動）：照正文記成時間推進；寫正文之前的等待也不設上限（ADR 0021）', () => {
    const { session: s } = testSession({}, [energyFixture])
    const t = s.state.time
    resolveCommands(s, [cmd('wait', { minutes: 2000 }, 'intent')], { ambient: false })
    expect(s.state.time).toBe(t + 2000)
    resolveCommands(s, [cmd('wait', { minutes: 2000 })], { ambient: false })
    expect(s.state.time).toBe(t + 4000)
    expect(s.state.events.filter((e) => e.type === 'time_advanced').map((e) => e.source)).toEqual(['intent', 'extraction'])
  })

  it('時間推進照樣跑 tick（萃取記錄的時間流逝有後果）', async () => {
    const { session: s } = session(ex({ scene: { time: '13:00' } }))
    const r = await runTurn(s, '逛書店')
    // 09:05 → 13:00 跨過四個整點，精力每小時 -2
    expect(Math.floor(s.state.time / 60) - Math.floor(r.brief.time / 60)).toBe(4)
    expect(energy(s)).toBe(72)
  })
})

describe('分段萃取：時空、角色、事件與狀態', () => {
  const FULL = ex({
    scene: { location: '巷口的舊書店', time: '15:00' },
    characters: [{ name: '書店老闆', role: 'present' }],
    newNpcs: [{ name: '書店老闆', age: 58, description: '戴老花眼鏡的男人' }],
    facts: ['舊書店週一公休'],
    commands: [{ type: 'modify_energy', params: { delta: -5 } }],
    majorDecisions: ['主角答應在書店打工'],
  })

  async function play(split: boolean, reply: FakeReply = FULL) {
    const t = session(reply)
    t.session.ai.config.extractionSplit = split
    const r = await runTurn(t.session, '逛書店')
    return { ...t, r }
  }

  it('合成一個請求（預設）：一個請求包含三段', async () => {
    const { fake, r } = await play(false)
    const calls = fake.calls.filter((c) => c.task === 'extraction')
    expect(calls).toHaveLength(1)
    for (const t of ['要記錄：時空', '要記錄：角色', '要記錄：事件與狀態', '玩家這一輪的輸入', '逛書店']) expect(calls[0]!.user).toContain(t)
    expect(r.extractionPrompts).toBeUndefined()
  })

  it('拆成多個請求：每段一個請求、只含自己的段；結果和合成一個請求相同', async () => {
    const one = await play(false)
    const many = await play(true)
    const calls = many.fake.calls.filter((c) => c.task === 'extraction')
    expect(calls).toHaveLength(3)
    expect(calls.map((c) => (c.user.match(/要記錄：[^】\s]+/g) ?? []).join())).toEqual(['要記錄：時空', '要記錄：角色', '要記錄：事件與狀態'])
    expect(many.r.extractionPrompts).toHaveLength(3)
    const strip = (st: typeof one.session.state) => ({ ...coreOf(st), records: st.records.map(({ ownedEventIds: _o, ...x }) => x) })
    expect(strip(many.session.state)).toEqual(strip(one.session.state))
    expect(many.r.changes.map((c) => [c.kind, c.text])).toEqual(one.r.changes.map((c) => [c.kind, c.text]))
    expect(one.r.changes.map((c) => [c.kind, c.source, c.text])).toEqual([
      ['change', 'extraction', '新人物：書店老闆（58 歲）'],
      ['change', 'extraction', '舊書店週一公休'],
      ['change', 'extraction', '新地點：巷口的舊書店'],
      ['change', 'extraction', '來到巷口的舊書店'],
      ['change', 'extraction', '精力 -5'],
      ['change', 'extraction', `時間過了 5 小時 55 分鐘（現在 ${at(one.session, 15 * 60)}）`],
      // 時間推進跑的 tick（09:05 → 15:00 跨過六個整點）
      ['change', 'system', '精力 -12'],
      ['decision', 'extraction', '正文寫了主角的重大決定，未記錄：主角答應在書店打工'],
    ])
  })

  it('拆成多個請求時一段失敗：其他段照樣記錄，警告說明哪一段沒有記錄', async () => {
    const reply = (req: ChatRequest) => {
      if (req.user.includes('要記錄：角色')) throw new Error('連線中斷')
      if (req.user.includes('要記錄：事件與狀態')) return '這不是 JSON'
      return FULL
    }
    const { session: s, r } = await play(true, reply)
    expect(s.state.time).toBe(15 * 60)
    expect(find(s, '巷口的舊書店')).toBeDefined()
    expect(Object.values(s.state.npcs).map((n) => n.name)).not.toContain('書店老闆')
    expect(s.state.facts).not.toContain('舊書店週一公休')
    expect(r.warnings).toEqual(expect.arrayContaining(['萃取（角色）失敗：連線中斷', '萃取（事件與狀態）的輸出不是 JSON，這一段沒有記錄：這不是 JSON']))
  })
})

describe('INV-21：拒絕與提示的文字是給人看的', () => {
  it('不出現指令 id、來源名稱或程式用的英文', async () => {
    const { session: s } = session(ex({ scene: { time: '08:00' }, commands: [{ type: 'fly', params: {} }, { type: 'try_luck', params: {} }, { type: 'test_sign_contract', params: {} }, { type: 'undo', params: { eventId: 'ev1' } }, { type: 'answer', params: { requestId: 'cf1', answer: 'confirm' } }] }), JSON.stringify({ commands: [{ type: 'arrive', params: { to: '月球' } }, { type: 'move', params: { to: '月球' } }, { type: 'fly', params: {} }] }))
    const r = await runTurn(s, '亂來')
    const more = resolveCommands(
      s,
      [cmd('modify_energy', { delta: 1 }, 'ui'), cmd('test_sign_contract', {}, 'system'), cmd('test_sign_contract', {}, 'director'), cmd('answer', { requestId: 'cf1', answer: 'confirm' }, 'ui'), cmd('advance_time', {}, 'extraction')],
      { ambient: false },
    )
    const texts = [...r.rejected, ...more.rejected, ...r.changes.map((c) => c.text), ...(r.brief.rejected ?? [])]
    expect(r.rejected.length + more.rejected.length).toBeGreaterThanOrEqual(12)
    for (const t of texts) expect(t, t).not.toMatch(/[A-Za-z]/)
    // 正文的 prompt 裡沒有發生的行動也是同樣的文字
    expect(r.prompts.narration.user).toContain('移動：沒有「月球」這個地點')
  })
})
