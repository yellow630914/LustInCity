// M3-inventory 的驗收測試（dev/work/M3-inventory.md；05 章 §2–§3；ADR 0031 §12）。
// 測試自己帶資料（world.modules.inventory、world.start.modules.inventory），不依賴魔都迷途的世界包。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { undoChange } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn, type CommandInput, type TurnResult } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { inventoryModule } from '../src/modules/common/inventory'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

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

function invSession(opts: { modules?: GameModule[]; data?: unknown } = {}) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World => any({ ...w, modules: { inventory: opts.data ?? DATA }, start: { ...w.start, modules: { inventory: START_DATA } } })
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
    const { s, play, ui } = invSession()
    await ui([cmd('move', { to: 'university' })], '去學校')
    // 玩家自己按的結果不能撤銷（只有 AI 提出的能撤銷，kernel 規則），所以這裡走意圖解析
    const r = await play([cmd('move_item', { item: '手機', to: '這裡' })], [], '把手機放在桌上')
    expect(item(s, '手機').container).toBe('here:university')
    expect(inv(s).containers.find((c: any) => c.id === 'here:university')).toMatchObject({ location: 'university', name: s.world.locations.university!.name })
    // 撤銷只能撤最新一輪：先撤銷，再放一次，最後確認「已經在那裡」
    const moved = r.changes.find((c) => c.undoable && c.text.includes('手機'))!
    expect(undoChange(s, moved.eventId).ok).toBe(true)
    expect(item(s, '手機').container).toBe('carried')
    await play([cmd('move_item', { item: '手機', to: '這裡' })], [], '把手機放在桌上')
    expect(inv(s).containers.filter((c: any) => c.id === 'here:university')).toHaveLength(1)
    const again = await ui([cmd('move_item', { item: '手機', to: '這裡' })])
    expect(again.rejected.some((x) => x.includes('已經在那裡'))).toBe(true)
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
    const { s, play } = invSession()
    // 只有 AI 提出的能撤銷（kernel 規則），所以走意圖解析
    const r = await play([cmd('discard_item', { item: '手機' })], [], '把手機丟了')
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


// ---- 補充測試（實作時加的） ----

describe('INV-50：會改變規則判定的組件不能由 create_item 建立', () => {
  const SAFE = ['wearable', 'consumable', 'stackable', 'giftable', 'perishable']
  const unsafeDATA = {
    ...DATA,
    items: [
      ...DATA.items,
      { id: 'evidence_photo', name: '照片', aliases: ['合照'], components: { evidence: { about: 'x' } } },
      { id: 'mixed', name: '多功能手環', components: { wearable: { slot: 'wrist' }, device: { kind: 'tracker' } } },
    ],
  }
  const unsafeSession = () => invSession({ data: unsafeDATA })

  it('INV-50：目錄裡有別的系統的組件（門禁、證據、設備、混合）：用名稱或別名建立都拒絕，狀態不變', async () => {
    const { s, play } = unsafeSession()
    const before = inv(s).items.length
    const r = await play([], [cmd('create_item', { name: '門禁卡' }), cmd('create_item', { name: '合照' }), cmd('create_item', { name: '多功能手環', kind: '衣物' }), cmd('create_item', { name: 'access_card' })])
    expect(r.rejected.filter((x) => x.includes('要由對應的系統取得'))).toHaveLength(4)
    expect(inv(s).items).toHaveLength(before)
  })

  it('INV-50：敘事自己的參數塞不進組件（components、access 之類的欄位忽略），敘事物品的組件只會是安全的', async () => {
    const { s, play, ui } = unsafeSession()
    await play([], [
      cmd('create_item', { name: '神祕卡片', kind: '其他', components: { access: { area: 'office' } }, access: true }),
      cmd('create_item', { name: '黑色外套', kind: '衣物', wear: '外套', components: { evidence: {} } }),
      cmd('create_item', { name: '提神糖', kind: '消耗品', device: { x: 1 } }),
    ])
    const made = inv(s).items.filter((x: any) => x.origin === 'narrative')
    expect(made).toHaveLength(3)
    for (const it of made) for (const k of Object.keys(q(s, 'components', it.id))) expect(SAFE).toContain(k)
    // 目錄的安全物品照用（組件是目錄的 wearable）；介面不能直接建立
    await play([], [cmd('create_item', { name: '襯衫' })])
    expect(Object.keys(q(s, 'components', inv(s).items.at(-1).id))).toEqual(['wearable'])
    const r = await ui([cmd('create_item', { name: '打火機' })])
    expect(r.rejected.length).toBeGreaterThan(0)
    expect(item(s, '打火機')).toBeUndefined()
  })
})

describe('其他指令的細節', () => {
  it('create_item：沒寫名字拒絕、自己指定的不認得的容器拒絕（萃取寫的改放隨身，AI-106）、指定容器、數量照寫', async () => {
    const { s, play } = invSession()
    const r = await play([cmd('create_item', { name: '備用鑰匙', to: '不存在的箱子' })], [cmd('create_item', { name: '' }), cmd('create_item', { name: '備用鑰匙', quantity: 2, to: '合租房的衣櫃' })])
    expect(r.rejected).toHaveLength(2)
    expect(item(s, '備用鑰匙')).toMatchObject({ container: 'home_closet', quantity: 2 })
  })

  it('create_item 到「這裡」：建立容器；使用、丟棄的數量看不懂拒絕', async () => {
    const { s, play, ui } = invSession()
    await ui([cmd('move', { to: 'university' })], '去學校')
    await play([], [cmd('create_item', { name: '遺落的筆記本', to: '這裡' })])
    expect(item(s, '遺落的筆記本').container).toBe('here:university')
    const r = await ui([cmd('use_item', { item: '止痛藥', quantity: 0 }), cmd('discard_item', { item: '止痛藥', quantity: 'x' })])
    expect(r.rejected).toHaveLength(2)
    expect(item(s, '止痛藥').quantity).toBe(2)
  })

  it('discard_item、give_item 省略數量 = 全部；give_item 不認得的人與主角自己拒絕', async () => {
    const { s, ui } = invSession()
    await ui([cmd('discard_item', { item: '止痛藥' })])
    expect(item(s, '止痛藥')).toBeUndefined()
    const r = await ui([cmd('give_item', { item: '手機', to: 'pc' })])
    expect(r.rejected.some((x) => x.includes('不能送給自己'))).toBe(true)
  })

  it('同名的兩件並存：取可存取的第一件；離開之後只剩不在身邊的那件，意圖解析被擋、萃取照記', async () => {
    const { s, play, ui } = invSession()
    await play([], [cmd('create_item', { name: '白色襯衫' })])
    expect(inv(s).items.filter((x: any) => x.name === '白色襯衫')).toHaveLength(2)
    // 都在身邊時隨身的優先
    const carriedShirt = inv(s).items.find((x: any) => x.name === '白色襯衫' && x.container === 'carried')
    expect(q(s, 'find', '白色襯衫')).toBe(carriedShirt.id)
    await ui([cmd('move', { to: 'university' })], '去學校')
    expect(q(s, 'find', '白色襯衫')).toBe(carriedShirt.id)
    await ui([cmd('discard_item', { item: carriedShirt.id })])
    const r = await play([cmd('discard_item', { item: '白色襯衫' })], [], '把襯衫丟掉')
    expect(r.rejected.some((x) => x.includes('白色襯衫不在身邊'))).toBe(true)
    await play([], [cmd('discard_item', { item: '白色襯衫' })], '想起早上把襯衫丟進了垃圾桶')
    expect(item(s, '白色襯衫')).toBeUndefined()
  })

  it('撤銷：使用放回快照、標記反向（含被取代的舊標記）、清除標記放回', async () => {
    const { s, play } = invSession()
    const used = await play([cmd('use_item', { item: '止痛藥' })], [], '吃藥')
    expect(item(s, '止痛藥').quantity).toBe(1)
    expect(undoChange(s, change(used, '用了止痛藥')!.eventId).ok).toBe(true)
    expect(item(s, '止痛藥').quantity).toBe(2)

    await play([], [cmd('mark_item', { item: '手機', mark: '濕了', note: '掉進水杯' })])
    const again = await play([], [cmd('mark_item', { item: '手機', mark: '濕了', note: '又被淋濕' })])
    expect(undoChange(s, change(again, '手機濕了')!.eventId).ok).toBe(true)
    expect(q(s, 'marks', 'phone1')).toEqual([expect.objectContaining({ kind: 'wet', note: '掉進水杯' })])
    const cleared = await play([], [cmd('clear_item_mark', { item: '手機', mark: '濕了' })])
    expect(q(s, 'marks', 'phone1')).toEqual([])
    expect(undoChange(s, change(cleared, '手機乾了')!.eventId).ok).toBe(true)
    expect(q(s, 'marks', 'phone1')).toEqual([expect.objectContaining({ kind: 'wet', note: '掉進水杯' })])
    const nope = await play([], [cmd('clear_item_mark', { item: '手機', mark: '破了' })])
    expect(nope.rejected.some((x) => x.includes('手機沒有這個狀況'))).toBe(true)
  })

  it('give_item 撤銷：物品回來', async () => {
    const { s, play } = invSession()
    const r = await play([cmd('give_item', { item: '止痛藥', to: '周以寧', quantity: 1 })], [], '給以寧一顆止痛藥')
    expect(item(s, '止痛藥').quantity).toBe(1)
    expect(undoChange(s, change(r, '把止痛藥送給周以寧')!.eventId).ok).toBe(true)
    expect(item(s, '止痛藥').quantity).toBe(2)
  })
})

describe('效果（有 body 時）', () => {
  /** 假的身體：收 modify_stamina、modify_stress，記下變化 */
  const log: { type: string; delta: unknown; reason: unknown }[] = []
  const body: GameModule = any({
    id: 'body',
    name: 'body',
    tier: 'common',
    initState: () => ({}),
    commands: ['modify_stamina', 'modify_stress'].map((type) => ({ type, tier: 2, label: type, description: type, params: { delta: 'd', reason: 'r' }, resolve: (_c: any, cmd: any) => void log.push({ type, delta: cmd.params.delta, reason: cmd.params.reason }) })),
  })

  it('用消耗品：目錄的效果 × 數量送 modify_stamina、modify_stress；沒有效果的不送；沒有 body 時只是用掉', async () => {
    log.length = 0
    const { s, ui } = invSession({ modules: [body] })
    await ui([cmd('use_item', { item: '止痛藥', quantity: 2 })])
    expect(log).toEqual([
      { type: 'modify_stamina', delta: 10, reason: '用了止痛藥' },
      { type: 'modify_stress', delta: -10, reason: '用了止痛藥' },
    ])
    expect(item(s, '止痛藥')).toBeUndefined()
    log.length = 0
    const plain = invSession()
    await plain.ui([cmd('use_item', { item: '止痛藥' })])
    expect(log).toEqual([])
  })
})

describe('貢獻點與介面', () => {
  const junk: GameModule = any({ id: 'x.junk', name: 'junk', tier: 'common', initState: () => ({}), contributes: { itemStatus: () => 'not an object' } })
  const blank: GameModule = any({ id: 'x.blank', name: 'blank', tier: 'common', initState: () => ({}), contributes: { itemStatus: () => ({ text: '   ' }) } })

  it('形狀不對的貢獻略過，不丟錯', async () => {
    const { play } = invSession({ modules: [junk, blank] })
    const r = await play()
    expect(JSON.stringify(r.prompts.narration)).toContain('隨身：手機、止痛藥 ×2')
  })

  it('意圖解析與萃取的名單：物品帶 id 與容器、標記', async () => {
    const { play } = invSession()
    const r = await play()
    const intent = JSON.stringify(r.prompts.intent)
    expect(intent).toContain('[shirt1] 白色襯衫（合租房的衣櫃）')
    expect(intent).toContain('[carried] 隨身')
    expect(intent).toContain('[home_closet] 合租房的衣櫃（在這裡）')
    expect(intent).toContain('標記：濕了、髒了、破了')
    expect(JSON.stringify(r.prompts.extraction)).toContain('用 create_item')
    // AI-81：被收走保管的不是送人
    expect(JSON.stringify(r.prompts.extraction)).toContain('（被收走保管、之後會還的不是送人：查場或進門時登記的手機、錢包、證件，不用 give_item，也不用別的指令）')
  })

  it('面板「物品」：隨身與這裡的容器各一節、別處收起來；按鈕都開放給介面（availablePanels 不丟錯）', async () => {
    const { s, ui, play } = invSession()
    const panel = () => availablePanels(s).find((p) => p.id === 'inventory.items')!
    let sections = panel().sections
    expect(sections.map((x) => x.title)).toEqual(['隨身', '合租房的衣櫃'])
    const pill = sections[0]!.rows.find((r) => r.text === '止痛藥 ×2')!
    expect(pill.buttons!.map((b) => b.label)).toEqual(['使用', '丟掉', '放進合租房的衣櫃'])
    expect(pill.buttons!.every((b) => b.disabled === undefined)).toBe(true)
    expect(sections[1]!.rows[0]!.buttons![0]).toMatchObject({ label: '拿出來', command: { type: 'move_item', params: { item: 'shirt1', to: 'carried' } } })
    expect(panel()).toMatchObject({ toolbar: true, icon: 'backpack', order: 40 })
    // 離開之後：家裡的衣櫃收進「別處」（淡色）；手機的「放進」按鈕消失
    await ui([cmd('move', { to: 'university' })], '去學校')
    await play([], [cmd('mark_item', { item: '手機', mark: '濕了' })])
    sections = panel().sections
    expect(sections.map((x) => x.title)).toEqual(['隨身', '別處'])
    expect(sections[1]).toMatchObject({ collapsed: true, rows: [{ text: '白色襯衫', sub: '合租房的衣櫃', muted: true }] })
    expect(sections[0]!.rows.find((r) => r.text === '手機')).toMatchObject({ sub: '濕了' })
  })
})

describe('資料', () => {
  it('checkData 只回報格式錯的資料；缺資料用預設標記', () => {
    const { s } = invSession()
    const problems = (data: unknown, start: unknown = {}) => any(s.kernel).dataProblems({ ...s.world, modules: { inventory: data }, start: { ...s.world.start, modules: { inventory: start } } }).map((x: any) => x.problem as string)
    expect(problems({})).toEqual([])
    expect(problems({ items: [{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }, { id: 'c' }, 5], marks: [{ id: 'm' }, { id: 'm', name: 'M' }] }).length).toBe(5)
    expect(problems({ items: [{ id: 'a', name: 'A' }] }, { containers: [{ id: 'box', name: '箱子' }], items: [{ def: 'a', container: 'box', quantity: 2 }] })).toEqual([])
    const bad = problems({ items: [{ id: 'a', name: 'A' }] }, { items: [{ def: 'zzz' }, { def: 'a', container: 'nowhere' }, { def: 'a', quantity: 0 }, {}] })
    expect(bad.length).toBe(4)
    expect(problems({ items: 'x' }).length).toBe(1)
  })

  it('沒有資料也能開局：隨身容器、預設標記（濕了 3 小時乾）', async () => {
    const { session } = testSession({ intent: '{"commands":[]}', narration: '。', extraction: '{"narrativeLine":"。","facts":[],"commands":[]}' }, [inventoryModule], { world: (w) => ({ ...w, modules: undefined, start: { ...w.start, modules: undefined } }) as typeof w })
    expect(any(session.state.modules.inventory)).toEqual({ containers: [{ id: 'carried', name: '隨身', kind: 'carried' }], items: [] })
    expect(any(moduleCtx(session)).query('inventory.marks', 'none')).toEqual([])
    expect(any(session.kernel).dataProblems(session.world)).toEqual([])
  })
})

describe('吃喝的東西（白箱 M3 該記沒記 #1）', () => {
  it('意圖解析與萃取的名單列出目錄裡的消耗品名稱（衣物與一般物品不列）；萃取提示寫明先 create_item 再 use_item、名稱照目錄', async () => {
    const { play } = invSession()
    const r = await play()
    for (const p of [JSON.stringify(r.prompts.intent), JSON.stringify(r.prompts.extraction)]) {
      expect(p).toContain('目錄裡的消耗品（建立時名稱照這裡寫）：止痛藥')
      expect(p).not.toContain('目錄裡的消耗品（建立時名稱照這裡寫）：止痛藥、')
    }
    const ex = JSON.stringify(r.prompts.extraction)
    expect(ex).toContain('先 create_item，再 use_item')
    expect(ex).toContain('照目錄名稱寫')
    expect(ex).toContain('不要另外再記一次精力或壓力的變化')
    const create = inventoryModule.commands!.find((c) => c.type === 'create_item')!
    expect(create.params.name).toContain('照目錄名稱寫')
  })

  it('目錄裡沒有消耗品時，不多出這一行', async () => {
    const { play } = invSession({ data: { ...DATA, items: DATA.items.filter((d) => d.id !== 'painkiller') } })
    const r = await play()
    expect(JSON.stringify(r.prompts.intent)).not.toContain('建立時名稱照這裡寫')
  })

  it('用目錄名稱建立再使用：效果照目錄算（沒有目錄名稱的敘事物品沒有效果）', async () => {
    const log: { type: string; delta: unknown }[] = []
    const body: GameModule = any({
      id: 'body',
      name: 'body',
      tier: 'common',
      initState: () => ({}),
      commands: ['modify_stamina', 'modify_stress'].map((type) => ({ type, tier: 2, label: type, description: type, params: { delta: 'd', reason: 'r' }, resolve: (_c: any, c: any) => void log.push({ type, delta: c.params.delta }) })),
    })
    const { play } = invSession({ modules: [body] })
    await play([], [cmd('create_item', { name: '止痛藥', kind: '消耗品' }), cmd('use_item', { item: '止痛藥' })], '買了藥當場吞下')
    expect(log).toEqual([
      { type: 'modify_stamina', delta: 5 },
      { type: 'modify_stress', delta: -5 },
    ])
  })
})
