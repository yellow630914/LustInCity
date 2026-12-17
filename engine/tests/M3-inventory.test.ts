// M3-inventory 的驗收測試（dev/work/M3-inventory.md；05 章 §2–§3；ADR 0031 §12）。
// 測試自己帶資料（world.modules.inventory、world.start.modules.inventory），不依賴魔都迷途的世界包。
// 工單完成前會失敗（模組還不存在）；型別上用 any 存取，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../../src/kernel/types'
import { undoChange } from '../../src/pipeline/changes'
import { moduleCtx, type Session } from '../../src/pipeline/session'
import { runTurn, type CommandInput, type TurnResult } from '../../src/pipeline/turn'
import type { World } from '../../src/world/types'
// @ts-ignore 工單完成前還不存在
import { inventoryModule } from '../../src/modules/common/inventory'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from '../helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60

const DATA = {
  items: [
    { id: 'white_shirt', name: '白色襯衫', aliases: ['襯衫'], description: '合身的白色襯衫', price: 199, components: { wearable: { slot: 'top', style: ['通勤'], formality: 60 } } },
    { id: 'painkiller', name: '止痛藥', description: '一盒止痛藥', price: 25, components: { consumable: { stamina: 5, stress: -5 }, stackable: true } },
    { id: 'phone', name: '手機', price: 3000 },
    { id: 'access_card', name: '門禁卡', components: { access: { area: 'office' } } },
  ],
  marks: [
    { id: 'wet', name: '濕了', hours: 3, cleared: '乾了' },
    { id: 'dirty', name: '髒了', washable: true, cleared: '洗乾淨了' },
    { id: 'damaged', name: '破了' },
  ],
}

/** 開局在 old_compound：隨身有手機、止痛藥 ×2；家裡的衣櫃有白色襯衫 */
const START_DATA = {
  containers: [{ id: 'home_closet', name: '合租房的衣櫃', kind: 'wardrobe', location: 'old_compound' }],
  items: [
    { id: 'phone1', def: 'phone' },
    { def: 'painkiller', quantity: 2 },
    { id: 'shirt1', def: 'white_shirt', container: 'home_closet' },
  ],
}

function invSession(opts: { modules?: GameModule[] } = {}) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => any({ ...w, modules: { inventory: DATA }, start: { ...w.start, modules: { inventory: START_DATA } } })
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她照自己的步調過了這段時間。',
      extraction: () => JSON.stringify({ narrativeLine: '過了一段時間', facts: [], commands: next.extraction.splice(0) }),
    },
    [inventoryModule, ...(opts.modules ?? [])],
    { world },
  )
  const play = (intent: unknown[] = [], extraction: unknown[] = [], input = '繼續') => {
    next.intent = [...intent]
    next.extraction = [...extraction]
    return runTurn(s, input)
  }
  const ui = (commands: CommandInput[], input = '按下按鈕') => runTurn(s, input, { commands })
  return { s, fake, play, ui }
}

const cmd = (type: string, params: Record<string, unknown> = {}) => ({ type, params })
const inv = (s: Session) => any(s.state.modules.inventory)
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(`inventory.${name}`, ...args)
const item = (s: Session, name: string) => inv(s).items.find((x: any) => x.name === name)
const facts = (r: TurnResult) => [...r.brief.facts, ...r.record.facts]
const texts = (r: TurnResult) => [...facts(r), ...r.changes.map((c) => c.text)]
const change = (r: TurnResult, prefix: string) => r.changes.find((c) => c.text.startsWith(prefix))

describe('開局', () => {
  it('容器與物品（目錄的名稱）；正文的 prompt 有隨身物品', async () => {
    const { s, play } = invSession()
    expect(inv(s).containers.map((c: any) => c.id)).toEqual(['carried', 'home_closet'])
    expect(inv(s).containers[0]).toMatchObject({ id: 'carried', name: '隨身' })
    expect(inv(s).items.map((x: any) => [x.name, x.container, x.quantity])).toEqual([
      ['手機', 'carried', 1],
      ['止痛藥', 'carried', 2],
      ['白色襯衫', 'home_closet', 1],
    ])
    expect(item(s, '止痛藥').id).toMatch(/^it0_\d+$/)
    expect(item(s, '白色襯衫')).toMatchObject({ id: 'shirt1', def: 'white_shirt', origin: 'world' })
    expect(any(s.kernel).dataProblems(s.world)).toEqual([])
    const r = await play()
    expect(JSON.stringify(r.prompts.narration)).toContain('隨身：手機、止痛藥 ×2')
    expect(JSON.stringify(r.prompts.extraction)).toContain('[shirt1] 白色襯衫')
  })
})

describe('新物品（L3）', () => {
  it('敘事物品：價格沒有上限、負的夾到 0；可以撤銷', async () => {
    const { s, play } = invSession()
    const r = await play([], [cmd('create_item', { name: '客人留下的打火機', kind: '其他', description: '銀色的打火機', price: 50000, from: '客人' })])
    expect(item(s, '客人留下的打火機')).toMatchObject({ origin: 'narrative', price: 50000, container: 'carried', from: '客人', quantity: 1 })
    expect(item(s, '客人留下的打火機').id).toMatch(/^it\d+$/)
    const c = change(r, '新物品：客人留下的打火機')!
    expect(c.undoable).toBe(true)
    expect(undoChange(s, c.eventId).ok).toBe(true)
    expect(item(s, '客人留下的打火機')).toBeUndefined()

    await play([], [cmd('create_item', { name: '舊雨傘', kind: '其他', price: -30 })])
    expect(item(s, '舊雨傘').price).toBe(0)
  })

  it('敘事的衣物：組件 wearable；消耗品：consumable', async () => {
    const { s, play } = invSession()
    await play([], [cmd('create_item', { name: '黑色蕾絲洋裝', kind: '衣物', wear: '洋裝', style: ['性感', '晚宴'] }), cmd('create_item', { name: '能量飲料', kind: '消耗品', quantity: 3 })])
    expect(q(s, 'components', item(s, '黑色蕾絲洋裝').id)).toEqual({ wearable: { slot: '洋裝', style: ['性感', '晚宴'] } })
    expect(q(s, 'components', item(s, '能量飲料').id)).toMatchObject({ consumable: {} })
    expect(item(s, '能量飲料').quantity).toBe(3)
  })

  it('名稱符合目錄：用目錄定義（組件不寫進實例）；會改變規則的目錄物品拒絕', async () => {
    const { s, play } = invSession()
    await play([], [cmd('create_item', { name: '襯衫', kind: '衣物' })])
    const shirts = inv(s).items.filter((x: any) => x.def === 'white_shirt')
    expect(shirts).toHaveLength(2)
    expect(shirts[1].name).toBe('白色襯衫')
    expect(shirts[1].components).toBeUndefined()
    expect(q(s, 'components', shirts[1].id)).toMatchObject({ wearable: { slot: 'top' } })
    const r = await play([], [cmd('create_item', { name: '門禁卡' })])
    expect(r.rejected.some((x) => x.includes('門禁卡要由對應的系統取得'))).toBe(true)
    expect(item(s, '門禁卡')).toBeUndefined()
  })

  it('萃取的名單與 ctx.entities.find', async () => {
    const { s, play } = invSession()
    const found = moduleCtx(s).entities.find('item', '止痛藥')
    expect(found.map((x) => x.id)).toEqual([item(s, '止痛藥').id])
    expect(q(s, 'find', '襯衫')).toBe('shirt1')
    const r = await play()
    expect(JSON.stringify(r.prompts.extraction)).toContain('止痛藥')
  })
})

describe('使用、移動、送人', () => {
  it('use_item：數量減少、用完移除（數量夾到擁有的）；不是消耗品拒絕', async () => {
    const { s, ui } = invSession()
    const r = await ui([cmd('use_item', { item: '止痛藥' })], '吃一顆止痛藥')
    expect(item(s, '止痛藥').quantity).toBe(1)
    expect(texts(r)).toContain('用了止痛藥')
    await ui([cmd('use_item', { item: '止痛藥', quantity: 5 })])
    expect(item(s, '止痛藥')).toBeUndefined()
    const r2 = await ui([cmd('use_item', { item: '手機' })])
    expect(r2.rejected.some((x) => x.includes('手機不能使用'))).toBe(true)
  })

  it('move_item：離開家之後，意圖解析要拿家裡衣櫃的東西被擋（不在身邊），萃取照記', async () => {
    const { s, play, ui } = invSession()
    expect(q(s, 'accessible', 'shirt1')).toBe(true)
    await ui([cmd('move', { to: 'university' })], '去學校')
    expect(s.state.locationId).toBe('university')
    expect(q(s, 'accessible', 'shirt1')).toBe(false)
    expect(q(s, 'containerAccessible', 'home_closet')).toBe(false)
    const r = await play([cmd('move_item', { item: 'shirt1', to: 'carried' })], [], '把襯衫拿出來')
    expect(r.rejected.some((x) => x.includes('白色襯衫不在身邊'))).toBe(true)
    expect(item(s, '白色襯衫').container).toBe('home_closet')
    await play([], [cmd('move_item', { item: 'shirt1', to: 'carried' })], '想起早上把襯衫塞進了包包')
    expect(item(s, '白色襯衫').container).toBe('carried')
  })

  it('move_item 到「這裡」：建立地點的容器（名稱是地點名稱）；已經在那裡拒絕；可以撤銷', async () => {
    const { s, ui } = invSession()
    await ui([cmd('move', { to: 'university' })], '去學校')
    const r = await ui([cmd('move_item', { item: '手機', to: '這裡' })], '把手機放在桌上')
    expect(item(s, '手機').container).toBe('here:university')
    expect(inv(s).containers.find((c: any) => c.id === 'here:university')).toMatchObject({ location: 'university', name: s.world.locations.university!.name })
    const again = await ui([cmd('move_item', { item: '手機', to: '這裡' })])
    expect(again.rejected.some((x) => x.includes('已經在那裡'))).toBe(true)
    const moved = r.changes.find((c) => c.undoable && c.text.includes('手機'))!
    expect(undoChange(s, moved.eventId).ok).toBe(true)
    expect(item(s, '手機').container).toBe('carried')
  })

  it('give_item：送給認得的人物（物品離開主角）；不認得的人拒絕', async () => {
    const { s, ui } = invSession()
    const r = await ui([cmd('give_item', { item: '止痛藥', to: '周以寧', quantity: 1 })], '給以寧一顆止痛藥')
    expect(item(s, '止痛藥').quantity).toBe(1)
    expect(texts(r)).toContain('把止痛藥送給周以寧')
    const r2 = await ui([cmd('give_item', { item: '手機', to: '不存在的人' })])
    expect(r2.rejected.length).toBeGreaterThan(0)
    expect(item(s, '手機')).toBeTruthy()
    const r3 = await ui([cmd('give_item', { item: '手機', to: s.state.protagonist.name })])
    expect(r3.rejected.length).toBeGreaterThan(0)
  })

  it('discard_item：丟掉可以撤銷（放回快照）', async () => {
    const { s, ui } = invSession()
    const r = await ui([cmd('discard_item', { item: '手機' })], '把手機丟了')
    expect(item(s, '手機')).toBeUndefined()
    expect(undoChange(s, change(r, '丟掉了手機')!.eventId).ok).toBe(true)
    expect(item(s, '手機')).toMatchObject({ id: 'phone1', container: 'carried' })
  })
})

describe('標記', () => {
  it('濕了 3 小時後乾；髒了不會自己消失；清掉', async () => {
    const { s, play, ui } = invSession()
    const r = await play([], [cmd('mark_item', { item: '手機', mark: '濕了', note: '被雨淋濕' })])
    expect(texts(r)).toContain('手機濕了（被雨淋濕）')
    expect(q(s, 'marks', 'phone1')).toEqual([expect.objectContaining({ kind: 'wet', name: '濕了', note: '被雨淋濕' })])
    const dried = await ui([cmd('wait', { minutes: 200, activity: '等雨停' })])
    expect(q(s, 'marks', 'phone1')).toEqual([])
    expect(texts(dried)).toContain('手機乾了')

    await play([], [cmd('mark_item', { item: '白色襯衫', mark: '髒了', note: '沾了酒漬' })])
    await ui([cmd('wait', { minutes: 3 * DAY, activity: '過日子' })])
    expect(q(s, 'marks', 'shirt1')).toEqual([expect.objectContaining({ kind: 'dirty', washable: true })])
    const cleared = await play([], [cmd('clear_item_mark', { item: '白色襯衫', mark: '髒了' })])
    expect(q(s, 'marks', 'shirt1')).toEqual([])
    expect(texts(cleared)).toContain('白色襯衫洗乾淨了')
  })

  it('同種類的標記取代；不認得的種類照記', async () => {
    const { s, play } = invSession()
    await play([], [cmd('mark_item', { item: '手機', mark: '濕了', note: '掉進水杯' }), cmd('mark_item', { item: '手機', mark: '濕了', note: '又被淋濕' })])
    expect(q(s, 'marks', 'phone1')).toHaveLength(1)
    await play([], [cmd('mark_item', { item: '手機', mark: '螢幕裂了' })])
    expect(q(s, 'marks', 'phone1').map((m: any) => m.kind)).toContain('螢幕裂了')
  })
})

describe('貢獻點 itemStatus', () => {
  /** 假的衣櫃：穿著的襯衫 */
  const worn: GameModule = any({ id: 'x.worn', name: 'worn', tier: 'common', initState: () => ({}), contributes: { itemStatus: (_c: any, id: string) => (id === 'shirt1' ? { text: '穿著中', hideInCarried: true } : null) } })

  it('附註進名單與物品清單；hideInCarried 的不在隨身的 prompt 重複', async () => {
    const { s, play, ui } = invSession({ modules: [worn] })
    await ui([cmd('move_item', { item: 'shirt1', to: 'carried' })], '把襯衫拿出來')
    expect(item(s, '白色襯衫').container).toBe('carried')
    const r = await play()
    const narration = JSON.stringify(r.prompts.narration)
    const carriedLine = /隨身：[^"\\]*/.exec(narration)?.[0] ?? ''
    expect(carriedLine).toContain('手機')
    expect(carriedLine).not.toContain('白色襯衫')
    expect(JSON.stringify(r.prompts.extraction)).toContain('穿著中')
  })
})

describe('重播與存檔', () => {
  it('重播一致、存讀檔一致', async () => {
    const { s, play, ui } = invSession()
    await play([], [cmd('create_item', { name: '能量飲料', kind: '消耗品', quantity: 2 }), cmd('mark_item', { item: '手機', mark: '濕了' })])
    await ui([cmd('use_item', { item: '能量飲料' }), cmd('move_item', { item: '止痛藥', to: 'home_closet' })])
    await ui([cmd('move', { to: 'university' })])
    await ui([cmd('give_item', { item: '手機', to: '周以寧' })])
    eachBranchReplays(s)
    const loaded = saveAndLoad(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
  })
})
