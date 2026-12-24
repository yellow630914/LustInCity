// M3-wardrobe 的驗收測試（dev/work/M3-wardrobe.md；05 章 §4–§5；ADR 0031 §2、§3、§13；附錄 C 階段 3）。
// 測試帶 inventory 與 wardrobe 兩個模組與自己的資料（部位用模組的預設），不依賴魔都迷途的世界包。
// INV-48、INV-49 的測試名稱以不變式編號開頭。型別上用 any 存取，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { availableActions, runAction } from '../src/pipeline/actions'
import { AMBIENT_MINUTES } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn, type CommandInput, type TurnResult } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { GAME_TIME_MAX } from '../src/kernel'
import { inventoryModule } from '../src/modules/common/inventory'
import { wardrobeModule } from '../src/modules/common/wardrobe'
import { undoChange } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
/** 開局：第 1 天 09:00，在 old_compound */
const START = 9 * 60

const wear = (slot: string, extra: Record<string, unknown> = {}) => ({ wearable: { slot, ...extra } })
const INVENTORY = {
  items: [
    { id: 'white_shirt', name: '白色襯衫', components: wear('top', { style: ['通勤'], formality: 60 }) },
    { id: 'pencil_skirt', name: '黑色窄裙', components: wear('bottom', { style: ['通勤'], formality: 60 }) },
    { id: 'low_heels', name: '低跟鞋', components: wear('shoes', { formality: 60 }) },
    { id: 'trench', name: '米色風衣', components: wear('outerwear', { formality: 50 }) },
    { id: 'loose_tee', name: '寬鬆T恤', components: wear('top', { style: ['休閒'], formality: 10 }) },
    { id: 'jeans', name: '牛仔褲', components: wear('bottom', { style: ['休閒'], formality: 20 }) },
    { id: 'sneakers', name: '帆布鞋', components: wear('shoes', { formality: 10 }) },
    { id: 'lace_bra', name: '白色蕾絲內衣', components: wear('underwear_top') },
    { id: 'lace_panties', name: '白色蕾絲內褲', components: wear('underwear_bottom') },
  ],
}
const INVENTORY_START = {
  containers: [{ id: 'home_closet', name: '合租房的衣櫃', kind: 'wardrobe', location: 'old_compound' }],
  items: [
    { id: 't_tee', def: 'loose_tee' },
    { id: 't_jeans', def: 'jeans' },
    { id: 't_sneakers', def: 'sneakers' },
    { id: 't_bra', def: 'lace_bra' },
    { id: 't_panties', def: 'lace_panties' },
    { id: 't_shirt', def: 'white_shirt', container: 'home_closet' },
    { id: 't_skirt', def: 'pencil_skirt', container: 'home_closet' },
    { id: 't_heels', def: 'low_heels', container: 'home_closet' },
    { id: 't_trench', def: 'trench', container: 'home_closet' },
  ],
}
const WARDROBE = {
  minutes: { single: 2, outfit: 10, tidy: 5, wash: 60 },
  laundry: ['old_compound'],
  dressCodes: [{ id: 'office_formal', text: '商務正裝，不能穿運動服', check: { formalityMin: 60, exposureMax: 30 }, locations: ['riverside_office'] }],
}
const WARDROBE_START = {
  worn: ['t_tee', 't_jeans', 't_sneakers', 't_bra', 't_panties'],
  presets: [
    { id: 'pre_work', name: '上班裝', items: ['t_shirt', 't_skirt', 't_heels'] },
    { name: '休假裝', items: ['t_tee', 't_jeans', 't_sneakers'] },
  ],
}

/** 有一個包（部位 bag 在預設部位裡標了 holdsItems） */
const BAG = {
  inventory: { items: [...INVENTORY.items, { id: 'commute_bag', name: '通勤包', components: wear('bag', { formality: 65 }) }] },
  inventoryStart: { ...INVENTORY_START, items: [...INVENTORY_START.items, { id: 't_bag', def: 'commute_bag', container: 'home_closet' }] },
}

type Json = Record<string, unknown>
function wardrobeSession(opts: { modules?: GameModule[]; wardrobe?: Json; wardrobeStart?: Json; inventory?: Json; inventoryStart?: Json } = {}) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World =>
    any({
      ...w,
      modules: { inventory: opts.inventory ?? INVENTORY, wardrobe: opts.wardrobe ?? WARDROBE },
      start: { ...w.start, modules: { inventory: opts.inventoryStart ?? INVENTORY_START, wardrobe: opts.wardrobeStart ?? WARDROBE_START } },
    })
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她照自己的步調過了這段時間。',
      extraction: () => JSON.stringify({ narrativeLine: '過了一段時間', facts: [], commands: next.extraction.splice(0) }),
    },
    [inventoryModule, wardrobeModule, ...(opts.modules ?? [])],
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
const ward = (s: Session) => any(s.state.modules.wardrobe)
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const look = (s: Session) => q(s, 'wardrobe.appearance')
const containerOf = (s: Session, id: string) => any(s.state.modules.inventory).items.find((x: any) => x.id === id)?.container
const worn = (s: Session) => ward(s).worn.map((w: any) => w.item).sort()
const facts = (r: TurnResult) => [...r.brief.facts, ...r.record.facts]
const narration = (r: TurnResult) => JSON.stringify(r.prompts.narration)

describe('開局與外觀', () => {
  it('可見層與內層；正式度、暴露度；狀態欄「形象」；資料沒有問題', () => {
    const { s } = wardrobeSession()
    const a = look(s)
    expect(a.outfit).toBe('寬鬆T恤、牛仔褲、帆布鞋')
    expect(a.hidden).toContain('白色蕾絲內衣')
    expect(a.hidden).toContain('白色蕾絲內褲')
    expect(a.exposure).toBe(0)
    expect(a.formality).toBe(13)
    expect(a.styleTags).toEqual(['休閒'])
    const g = any(s.kernel.status(moduleCtx(s))).find((x: any) => x.id === 'wardrobe')
    expect(g).toMatchObject({ title: '形象', icon: 'shirt', panel: 'wardrobe.closet' })
    expect(g.items[0]).toMatchObject({ label: '服裝', text: '寬鬆T恤、牛仔褲、帆布鞋' })
    expect(ward(s).presets.map((p: any) => p.id)).toEqual(['pre_work', 'pre0_2'])
    expect(any(s.kernel).dataProblems(s.world)).toEqual([])
  })

  it('正文的 prompt 有可見層，也有「旁人看不到」的內層；穿著的不在隨身物品重複', async () => {
    const { play } = wardrobeSession()
    const r = await play()
    expect(narration(r)).toContain('主角的模樣：穿著：寬鬆T恤、牛仔褲、帆布鞋')
    expect(narration(r)).toContain('旁人看不到：白色蕾絲內衣')
    expect(narration(r)).not.toContain('隨身：寬鬆T恤')
    expect(JSON.stringify(r.prompts.extraction)).toContain('[pre_work] 上班裝')
  })
})

describe('換衣服', () => {
  it('介面換上上班裝：時間 +10 分；同一輪正文的 prompt 有白色襯衫；換回來時衣服回到衣櫃（附錄 C）', async () => {
    const { s, ui } = wardrobeSession()
    const r = await ui([cmd('equip_outfit', { preset: '上班裝' })], '出門去面試')
    expect(s.state.time).toBe(START + 10)
    expect(narration(r)).toContain('白色襯衫')
    expect(worn(s)).toEqual(['t_bra', 't_heels', 't_panties', 't_shirt', 't_skirt'])
    expect(['t_shirt', 't_skirt', 't_heels'].map((id) => containerOf(s, id))).toEqual(['carried', 'carried', 'carried'])
    expect(facts(r).some((f) => f.startsWith('換上了上班裝'))).toBe(true)
    expect(look(s).formality).toBe(60)
    expect(q(s, 'wardrobe.dressCheck', 'office_formal')).toEqual({ ok: true, problems: [] })

    await ui([cmd('equip_outfit', { preset: 'pre0_2' })], '換回休假裝')
    expect(worn(s)).toEqual(['t_bra', 't_jeans', 't_panties', 't_sneakers', 't_tee'])
    expect(['t_shirt', 't_skirt', 't_heels'].map((id) => containerOf(s, id))).toEqual(['home_closet', 'home_closet', 'home_closet'])
  })

  it('意圖解析穿不在身邊的衣服被擋；萃取的 wear 照記、不花時間（搬到隨身）', async () => {
    const { s, play, ui } = wardrobeSession()
    await ui([cmd('move', { to: 'university' })], '去學校')
    const r = await play([cmd('equip', { item: '米色風衣' })], [], '穿上風衣')
    expect(r.rejected.some((x) => x.includes('米色風衣不在身邊（在合租房的衣櫃）'))).toBe(true)
    expect(q(s, 'wardrobe.isWorn', 't_trench')).toBe(false)
    const t0 = s.state.time
    await play([], [cmd('wear', { item: '米色風衣' })], '早上出門時其實穿了風衣')
    expect(q(s, 'wardrobe.isWorn', 't_trench')).toBe(true)
    expect(containerOf(s, 't_trench')).toBe('carried')
    expect(s.state.time - t0).toBe(AMBIENT_MINUTES)
  })

  it('萃取送來的 equip 改成 wear；已經穿著的拒絕', async () => {
    const { s, play, ui } = wardrobeSession()
    const r = await ui([cmd('equip', { item: '寬鬆T恤' })])
    expect(r.rejected.some((x) => x.includes('已經穿著寬鬆T恤'))).toBe(true)
    const t0 = s.state.time
    await play([], [cmd('equip', { item: '白色襯衫' })], '換上襯衫')
    expect(q(s, 'wardrobe.isWorn', 't_shirt')).toBe(true)
    expect(q(s, 'wardrobe.isWorn', 't_tee')).toBe(false)
    expect(s.state.time - t0).toBe(AMBIENT_MINUTES)
  })

  it('敘事建立的洋裝佔上衣與下身', async () => {
    const { s, play } = wardrobeSession()
    await play([], [cmd('create_item', { name: '黑色蕾絲洋裝', kind: '衣物', wear: '洋裝', style: ['性感'] }), cmd('wear', { item: '黑色蕾絲洋裝' })], '換上新買的洋裝')
    const dress = ward(s).worn.find((w: any) => !w.item.startsWith('t_'))
    expect(dress.slots).toEqual(expect.arrayContaining(['dress', 'top', 'bottom']))
    expect(q(s, 'wardrobe.isWorn', 't_tee')).toBe(false)
    expect(q(s, 'wardrobe.isWorn', 't_jeans')).toBe(false)
    expect(look(s).outfit).toContain('黑色蕾絲洋裝')
    expect(look(s).styleTags).toContain('性感')
  })

  it('丟掉穿著的衣服自動脫下', async () => {
    const { s, ui } = wardrobeSession()
    await ui([cmd('discard_item', { item: '帆布鞋' })], '把帆布鞋丟了')
    expect(q(s, 'wardrobe.isWorn', 't_sneakers')).toBe(false)
    expect(worn(s)).not.toContain('t_sneakers')
    expect(look(s).outfit).toBe('寬鬆T恤、牛仔褲')
  })
})

describe('套裝', () => {
  it('記下、同名取代、刪除', async () => {
    const { s, ui, play } = wardrobeSession()
    await ui([cmd('save_outfit_preset', { name: '約會裝' })], '記下這套')
    const saved = ward(s).presets.find((p: any) => p.name === '約會裝')
    expect([...saved.items].sort()).toEqual(worn(s))
    await play([], [cmd('take_off', { slot: '鞋' })], '脫了鞋')
    await ui([cmd('save_outfit_preset', { name: '約會裝' })])
    const again = ward(s).presets.filter((p: any) => p.name === '約會裝')
    expect(again).toHaveLength(1)
    expect(again[0].items).not.toContain('t_sneakers')
    await ui([cmd('delete_outfit_preset', { preset: '約會裝' })])
    expect(ward(s).presets.map((p: any) => p.name)).toEqual(['上班裝', '休假裝'])
  })
})

describe('標記、凌亂與額外服飾', () => {
  it('標記與凌亂進外觀；整理衣著的地點動作', async () => {
    const { s, play } = wardrobeSession()
    await play([], [cmd('mark_item', { item: '寬鬆T恤', mark: '濕了', note: '被雨淋濕' }), cmd('set_disarray', { note: '頭髮亂了' })])
    expect(look(s).outfit).toContain('寬鬆T恤（濕了）')
    expect(look(s).disarray).toBe('頭髮亂了')
    expect(look(s).notable.length).toBeGreaterThan(0)
    expect(availableActions(s).some((a) => a.id === 'wardrobe.tidy')).toBe(true)
    const t0 = s.state.time
    await runAction(s, 'wardrobe.tidy')
    expect(look(s).disarray).toBeFalsy()
    expect(s.state.time).toBe(t0 + 5)
    expect(availableActions(s).some((a) => a.id === 'wardrobe.tidy')).toBe(false)
  })

  it('額外服飾不限 8 件；衣物內的看不到（只在 hidden）', async () => {
    const { s, play } = wardrobeSession()
    const extras = Array.from({ length: 9 }, (_, i) => cmd('add_extra_wear', { label: `第 ${i + 1} 條手鍊`, position: '左手腕' }))
    await play([], [...extras, cmd('add_extra_wear', { label: '貼身的護身符', position: '胸口', layer: 'under' })])
    expect(ward(s).extras).toHaveLength(10)
    expect(ward(s).extras[0].id).toMatch(/^ex\d+$/)
    expect(look(s).extras).toHaveLength(9)
    expect(look(s).extras.join('、')).not.toContain('護身符')
    expect(look(s).hidden).toContain('護身符')
  })
})

describe('服裝規範', () => {
  it('在那個地點時進 prompt；dressCheck 寫出差多少', async () => {
    const { s, ui } = wardrobeSession()
    expect(q(s, 'wardrobe.dressCheck', 'office_formal')).toEqual({ ok: false, problems: ['正式度 13，要 60 以上'] })
    expect(q(s, 'wardrobe.dressCodeHere')).toBeNull()
    const r = await ui([cmd('move', { to: 'riverside_office' })], '去公司')
    expect(narration(r)).toContain('這裡的服裝要求：商務正裝，不能穿運動服')
    expect(q(s, 'wardrobe.dressCodeHere')).toMatchObject({ id: 'office_formal' })
  })
})

describe('貢獻點', () => {
  it('收集 appearance：可見的進「看起來」、hidden 的只給 AI；貢獻 itemStatus（穿著中）', async () => {
    const tired: GameModule = any({ id: 'x.tired', name: 'tired', tier: 'common', initState: () => ({}), contributes: { appearance: () => ({ text: '眼睛浮腫' }) } })
    const ink: GameModule = any({ id: 'x.ink', name: 'ink', tier: 'common', initState: () => ({}), contributes: { appearance: () => ({ text: '腰側的刺青', hidden: true }) } })
    const { s, play } = wardrobeSession({ modules: [tired, ink] })
    expect(look(s).looks).toEqual(['眼睛浮腫'])
    expect(look(s).hiddenLooks).toEqual(['腰側的刺青'])
    const r = await play()
    expect(narration(r)).toContain('看起來：眼睛浮腫')
    expect(any(moduleCtx(s)).gather('itemStatus', 't_tee')).toEqual([{ module: 'wardrobe', value: { text: '穿著中', hideInCarried: true } }])
    expect(any(moduleCtx(s)).gather('itemStatus', 't_shirt')).toEqual([])
  })
})

describe('洗衣', () => {
  it('在洗衣的地點清掉髒（花 60 分）；別的地點被擋', async () => {
    const { s, play, ui } = wardrobeSession()
    await play([], [cmd('mark_item', { item: '白色襯衫', mark: '髒了', note: '沾了咖啡' })])
    const t0 = s.state.time
    const r = await ui([cmd('wash_clothes')], '洗衣服')
    expect(q(s, 'inventory.marks', 't_shirt')).toEqual([])
    expect(s.state.time).toBe(t0 + 60)
    expect(facts(r).some((f) => f.startsWith('洗了衣服') && f.includes('白色襯衫'))).toBe(true)

    await play([], [cmd('mark_item', { item: '寬鬆T恤', mark: '髒了' })])
    await ui([cmd('move', { to: 'university' })], '去學校')
    const r2 = await ui([cmd('wash_clothes')], '洗衣服')
    expect(r2.rejected.some((x) => x.includes('這裡沒有地方洗衣服'))).toBe(true)
  })
})

describe('重播與存檔', () => {
  it('重播一致、存讀檔一致', async () => {
    const { s, play, ui } = wardrobeSession()
    await ui([cmd('equip_outfit', { preset: '上班裝' })], '換衣服')
    await play([], [cmd('add_extra_wear', { label: '紅緞帶', position: '左手腕' }), cmd('set_disarray', { note: '襯衫扣子開了兩顆' })])
    await ui([cmd('tidy_up'), cmd('save_outfit_preset', { name: '面試裝' })])
    await play([], [cmd('take_off', { item: '低跟鞋' })])
    eachBranchReplays(s)
    const loaded = saveAndLoad(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
    expect(any(moduleCtx(loaded)).query('wardrobe.appearance')).toEqual(look(s))
  })
})

// ---- 以下是補充的測試：INV-48、INV-49、面板、資料檢查、撤銷、自動脫下、到期、套裝缺件 ----

const inv = (s: Session) => any(s.state.modules.inventory)
const change = (r: TurnResult, prefix: string) => r.changes.find((c) => c.text.startsWith(prefix))
const all = (r: TurnResult) => [...facts(r), ...r.changes.map((c) => c.text), ...r.rejected]

/** INV-48：穿在身上的物品存在、在隨身容器；同一個部位最多一件 */
function expectWornInvariant(s: Session) {
  const seen = new Set<string>()
  for (const w of ward(s).worn) {
    const it = inv(s).items.find((x: any) => x.id === w.item)
    expect(it, `穿著的 ${w.item} 存在`).toBeTruthy()
    expect(it.container, `穿著的 ${w.item} 在隨身`).toBe('carried')
    for (const slot of w.slots) {
      expect(seen.has(slot), `部位 ${slot} 只有一件`).toBe(false)
      seen.add(slot)
    }
  }
}

describe('INV-48：穿在身上的物品存在、在隨身容器、同一個部位最多一件', () => {
  it('INV-48：換套裝、單件、洋裝與上衣互相取代、脫下、丟掉、搬離隨身——每一步之後都成立', async () => {
    const { s, play, ui } = wardrobeSession()
    expectWornInvariant(s)
    await ui([cmd('equip_outfit', { preset: '上班裝' })])
    expectWornInvariant(s)
    await ui([cmd('equip', { item: '米色風衣' })])
    expectWornInvariant(s)
    // 洋裝佔上衣與下身：取代白色襯衫與黑色窄裙；再穿上衣時洋裝被取代
    await play([], [cmd('create_item', { name: '碎花洋裝', kind: '衣物', wear: '洋裝' }), cmd('wear', { item: '碎花洋裝' })])
    expectWornInvariant(s)
    expect(q(s, 'wardrobe.isWorn', 't_shirt')).toBe(false)
    expect(q(s, 'wardrobe.isWorn', 't_skirt')).toBe(false)
    await ui([cmd('equip', { item: '寬鬆T恤' })])
    expectWornInvariant(s)
    expect(worn(s)).not.toContain('it' + inv(s).items.find((x: any) => x.name === '碎花洋裝').id.slice(2))
    expect(ward(s).worn.some((w: any) => w.slots.includes('dress'))).toBe(false)
    // 萃取把外套放到衣櫃（只送 move_item）：自動脫下
    await play([], [cmd('move_item', { item: '米色風衣', to: '合租房的衣櫃' })])
    expect(q(s, 'wardrobe.isWorn', 't_trench')).toBe(false)
    expectWornInvariant(s)
    await ui([cmd('discard_item', { item: '寬鬆T恤' })])
    expectWornInvariant(s)
    await play([], [cmd('take_off', { slot: '鞋' })])
    expectWornInvariant(s)
  })

  it('INV-48：萃取亂記的穿脫被擋（不是衣物、部位對不到、已經穿著、沒穿著），狀態不變', async () => {
    const { s, play } = wardrobeSession({
      inventory: { items: [...INVENTORY.items, { id: 'phone', name: '手機' }, { id: 'weird', name: '怪東西', components: { wearable: { slot: '' } } }] },
      inventoryStart: { ...INVENTORY_START, items: [...INVENTORY_START.items, { id: 't_phone', def: 'phone' }, { id: 't_weird', def: 'weird' }] },
    })
    const before = structuredClone(ward(s))
    const r = await play([], [cmd('wear', { item: '手機' }), cmd('wear', { item: '怪東西' }), cmd('wear', { item: '寬鬆T恤' }), cmd('take_off', { item: '白色襯衫' }), cmd('take_off', { slot: '頭飾' })])
    expect(ward(s)).toEqual(before)
    expect(r.rejected.length).toBeGreaterThanOrEqual(5)
    const text = r.rejected.join('｜')
    expect(text).toContain('手機不是衣物')
    expect(text).toContain('不知道怪東西穿在哪裡')
    expect(text).toContain('已經穿著寬鬆T恤')
    expect(text).toContain('白色襯衫沒有穿在身上')
    expect(text).toContain('頭飾沒有穿東西')
    expectWornInvariant(s)
  })

  it('INV-48：換上時衣物搬到隨身；脫下時沒有包就放進這裡的衣櫃，不看穿上前在哪（開局穿著的也一樣）', async () => {
    const { s, ui } = wardrobeSession()
    await ui([cmd('equip', { item: '米色風衣' })])
    expect(containerOf(s, 't_trench')).toBe('carried')
    expect(ward(s).worn.find((w: any) => w.item === 't_trench')).toEqual({ item: 't_trench', slots: ['outerwear'] })
    const r = await ui([cmd('unequip', { item: '米色風衣' })])
    expect(containerOf(s, 't_trench')).toBe('home_closet')
    expect(facts(r)).toContain('脫下了米色風衣（收進合租房的衣櫃）')
    expect(change(r, '脫下米色風衣（收進合租房的衣櫃）')).toBeTruthy()
    // 開局就穿著的 T 恤沒有「穿上前的容器」，脫下一樣進衣櫃
    await ui([cmd('unequip', { item: '寬鬆T恤' })])
    expect(containerOf(s, 't_tee')).toBe('home_closet')
    expectWornInvariant(s)
  })

  it('INV-48：有包（部位標 holdsItems、穿著中）時，脫下的衣物留在隨身，寫「收進包名」，不進衣櫃', async () => {
    const { s, ui, play } = wardrobeSession(BAG)
    const r = await ui([cmd('equip', { item: '通勤包' })])
    expect(containerOf(s, 't_bag')).toBe('carried')
    expect(facts(r).some((f) => f.includes('換下'))).toBe(false)
    const r2 = await ui([cmd('unequip', { item: '寬鬆T恤' })])
    expect(containerOf(s, 't_tee')).toBe('carried')
    expect(facts(r2)).toContain('脫下了寬鬆T恤（收進通勤包）')
    expect(change(r2, '脫下寬鬆T恤（收進通勤包）')).toBeTruthy()
    // 萃取記錄的脫下走同一套
    await play([], [cmd('take_off', { item: '牛仔褲' })])
    expect(containerOf(s, 't_jeans')).toBe('carried')
    expect(q(s, 'wardrobe.isWorn', 't_jeans')).toBe(false)
    expect(s.state.events.some((e) => e.type === 'outfit_changed' && e.payload.stowed === '收進通勤包')).toBe(true)
    expectWornInvariant(s)
  })

  it('INV-48：包本身被脫下就不算有包：衣物改進衣櫃（包也進衣櫃）', async () => {
    const { s, ui } = wardrobeSession(BAG)
    await ui([cmd('equip', { item: '通勤包' })])
    await ui([cmd('unequip', { item: '通勤包' })])
    expect(containerOf(s, 't_bag')).toBe('home_closet')
    await ui([cmd('unequip', { item: '寬鬆T恤' })])
    expect(containerOf(s, 't_tee')).toBe('home_closet')
  })

  it('INV-48：沒有包、這裡也沒有衣櫃時，脫下的衣物拿在手上（留在隨身）', async () => {
    const { s, ui, play } = wardrobeSession()
    await ui([cmd('move', { to: 'university' })], '去學校')
    const r = await ui([cmd('unequip', { item: '牛仔褲' })])
    expect(containerOf(s, 't_jeans')).toBe('carried')
    expect(facts(r)).toContain('脫下了牛仔褲（拿在手上）')
    expect(change(r, '脫下牛仔褲（拿在手上）')).toBeTruthy()
    expect(q(s, 'wardrobe.isWorn', 't_jeans')).toBe(false)
    // 萃取記錄的脫下也一樣
    await play([], [cmd('take_off', { item: '帆布鞋' })])
    expect(containerOf(s, 't_sneakers')).toBe('carried')
    expect(q(s, 'wardrobe.isWorn', 't_sneakers')).toBe(false)
    expectWornInvariant(s)
  })

  it('INV-48：萃取記錄脫下並放在這裡（床上）：衣物進「這裡」容器、位置描述記下給 AI 看；離開後不在身邊；穿上時清掉', async () => {
    const { s, ui, play } = wardrobeSession()
    const r = await play([], [cmd('take_off', { item: '牛仔褲', to: '這裡', where: '床上' })], '她把牛仔褲丟在床上')
    expect(containerOf(s, 't_jeans')).toBe(`here:${s.state.locationId}`)
    expect(q(s, 'wardrobe.isWorn', 't_jeans')).toBe(false)
    expect(change(r, '脫下牛仔褲（放在這裡：床上）')).toBeTruthy()
    expect(ward(s).placed).toEqual({ t_jeans: { location: s.state.locationId, note: '床上' } })
    expect(any(moduleCtx(s)).gather('itemStatus', 't_jeans').map((c: any) => c.value.text)).toContain('放在床上')
    expectWornInvariant(s)
    // 存檔讀檔後一樣
    expect(any(saveAndLoad(s).state.modules.wardrobe).placed).toEqual(ward(s).placed)
    // 還在這裡：在「可以換的衣物」，註明放在哪；離開後移到「不在身邊」
    const panel = () => availablePanels(s).find((p) => p.id === 'wardrobe.closet')!
    expect(panel().sections.find((x) => x.id === 'available')!.rows.find((x) => x.text === '牛仔褲')).toMatchObject({ sub: '放在床上' })
    await ui([cmd('move', { to: 'university' })], '去學校')
    expect(any(moduleCtx(s)).query('inventory.accessible', 't_jeans')).toBe(false)
    const away = panel().sections.find((x) => x.id === 'away')!.rows.find((x) => x.text === '牛仔褲')!
    expect(away.sub).toContain('（床上）')
    expect(away.buttons).toBeUndefined()
    // 回來穿上：搬到隨身、位置描述清掉
    await ui([cmd('move', { to: 'old_compound' })], '回家')
    await ui([cmd('equip', { item: '牛仔褲' })])
    expect(containerOf(s, 't_jeans')).toBe('carried')
    expect(ward(s).placed?.t_jeans).toBeUndefined()
    expect(any(moduleCtx(s)).gather('itemStatus', 't_jeans').map((c: any) => c.value.text)).not.toContain('放在床上')
    expectWornInvariant(s)
  })

  it('INV-48：意圖解析脫下並指定這裡：不寫位置也行（摘要只寫「放在這裡」）；有包也照指定放在場景中；撤銷（萃取記錄的）穿回去', async () => {
    const { s, ui, play } = wardrobeSession(BAG)
    await ui([cmd('equip', { item: '通勤包' })])
    const r = await play([cmd('unequip', { item: '寬鬆T恤', to: '這裡' })], [], '把T恤脫了丟在地上')
    expect(containerOf(s, 't_tee')).toBe(`here:${s.state.locationId}`)
    expect(facts(r)).toContain('脫下了寬鬆T恤（放在這裡）')
    expect(ward(s).placed?.t_tee).toBeUndefined()
    // 用「地上」之類的說法也認得
    await play([cmd('unequip', { item: '牛仔褲', to: '地上', where: '地上' })], [], '褲子也脫了')
    expect(containerOf(s, 't_jeans')).toBe(`here:${s.state.locationId}`)
    // 萃取記錄的可以撤銷：穿回去、衣物回到隨身
    const r2 = await play([], [cmd('take_off', { item: '帆布鞋', to: '這裡', where: '門口' })], '鞋子踢在門口')
    const c = change(r2, '脫下帆布鞋（放在這裡：門口）')!
    expect(c.undoable).toBe(true)
    expect(undoChange(s, c.eventId).ok).toBe(true)
    expect(q(s, 'wardrobe.isWorn', 't_sneakers')).toBe(true)
    expect(containerOf(s, 't_sneakers')).toBe('carried')
    expect(ward(s).placed?.t_sneakers).toBeUndefined()
    expectWornInvariant(s)
  })

  it('INV-48：沒指定去處、指定看不懂或不在身邊、只寫位置沒寫 to：維持包、衣櫃、拿在手上的原規則；指定這裡可存取的容器照放', async () => {
    const a = wardrobeSession()
    await a.ui([cmd('unequip', { item: '寬鬆T恤' })])
    expect(containerOf(a.s, 't_tee')).toBe('home_closet')
    // 看不懂的去處、只有位置：當沒填（不拒絕、不丟脫衣）
    const r = await a.ui([cmd('unequip', { item: '牛仔褲', to: '月球上', where: '床上' })])
    expect(containerOf(a.s, 't_jeans')).toBe('home_closet')
    expect(facts(r)).toContain('脫下了牛仔褲（收進合租房的衣櫃）')
    await a.play([], [cmd('take_off', { item: '帆布鞋', where: '床上' })])
    expect(containerOf(a.s, 't_sneakers')).toBe('home_closet')
    expect(ward(a.s).placed).toBeUndefined()
    // 指定到隨身：當沒填
    await a.ui([cmd('equip', { item: '寬鬆T恤' })])
    await a.ui([cmd('unequip', { item: '寬鬆T恤', to: '隨身' })])
    expect(containerOf(a.s, 't_tee')).toBe('home_closet')
    // 去別處：衣櫃不在身邊，指定它也當沒填（拿在手上）
    const b = wardrobeSession()
    await b.ui([cmd('move', { to: 'university' })], '去學校')
    await b.ui([cmd('unequip', { item: '牛仔褲', to: '合租房的衣櫃' })])
    expect(containerOf(b.s, 't_jeans')).toBe('carried')
    // 指定這裡可存取的容器（名稱或 id）：照放，摘要寫「放進」
    const c = wardrobeSession(BAG)
    await c.ui([cmd('equip', { item: '通勤包' })])
    const r3 = await c.ui([cmd('unequip', { item: '牛仔褲', to: 'home_closet' })])
    expect(containerOf(c.s, 't_jeans')).toBe('home_closet')
    expect(facts(r3)).toContain('脫下了牛仔褲（放進合租房的衣櫃）')
    // 位置描述太長：截到安全網
    const d = wardrobeSession()
    await d.ui([cmd('unequip', { item: '牛仔褲', to: '這裡', where: '床'.repeat(200) })])
    expect(ward(d.s).placed.t_jeans.note.length).toBeLessThanOrEqual(30)
    expectWornInvariant(d.s)
  })

  it('INV-48：換套裝時被換下的也照同一套（沒有包 → 衣櫃；有包 → 留在隨身）', async () => {
    const a = wardrobeSession()
    const r = await a.ui([cmd('equip_outfit', { preset: '上班裝' })])
    // 被換下的 T 恤、牛仔褲、帆布鞋進衣櫃
    expect(['t_tee', 't_jeans', 't_sneakers'].map((id) => containerOf(a.s, id))).toEqual(['home_closet', 'home_closet', 'home_closet'])
    expect(facts(r).some((f) => f.startsWith('換下了') && f.endsWith('（收進合租房的衣櫃）'))).toBe(true)
    const b = wardrobeSession(BAG)
    await b.ui([cmd('equip', { item: '通勤包' })])
    const r2 = await b.ui([cmd('equip_outfit', { preset: '上班裝' })])
    expect(['t_tee', 't_jeans', 't_sneakers'].map((id) => containerOf(b.s, id))).toEqual(['carried', 'carried', 'carried'])
    expect(facts(r2).some((f) => f.startsWith('換下了') && f.endsWith('（收進通勤包）'))).toBe(true)
    expect(q(b.s, 'wardrobe.isWorn', 't_tee')).toBe(false)
    expectWornInvariant(b.s)
  })

  it('INV-48：套裝同時換上包時，被換下的衣物算有包；舊存檔多出來的 from 欄位讀得進來、被忽略', async () => {
    const { s, ui } = wardrobeSession(BAG)
    await ui([cmd('save_outfit_preset', { name: '帶包' })])
    ward(s).worn.find((w: any) => w.item === 't_tee').from = 'home_closet'
    const loaded = saveAndLoad(s)
    expect(any(loaded.state.modules.wardrobe).worn.find((w: any) => w.item === 't_tee').from).toBe('home_closet')
    const r = await runTurn(loaded, '脫衣服', { commands: [cmd('unequip', { item: '寬鬆T恤' })] })
    expect(containerOf(loaded, 't_tee')).toBe('home_closet')
    expect(facts(r)).toContain('脫下了寬鬆T恤（收進合租房的衣櫃）')
  })
})

describe('INV-49：外觀不存進狀態，每次衍生', () => {
  it('INV-49：狀態裡只有穿著、額外服飾、凌亂、套裝；事件裡沒有外觀；標記、貢獻點改變時外觀跟著變，而衣櫃的狀態沒動', async () => {
    const moody: GameModule = any({ id: 'x.moody', name: 'moody', tier: 'common', initState: () => ({}), contributes: { appearance: (ctx: any) => ({ text: `心情${ctx.state.time}` }) } })
    // 形狀不對的貢獻（不是物件、沒有文字、文字不是字串）略過，不丟錯
    const bad = (id: string, v: unknown): GameModule => any({ id, name: id, tier: 'common', initState: () => ({}), contributes: { appearance: () => v } })
    const { s, play } = wardrobeSession({ modules: [moody, bad('x.bad1', 'oops'), bad('x.bad2', { text: '' }), bad('x.bad3', { text: 42 }), bad('x.bad4', 7)] })
    expect(look(s).looks).toHaveLength(1)
    expect(Object.keys(ward(s)).sort()).toEqual(['extras', 'presets', 'worn'])
    const stateBefore = structuredClone(ward(s))
    const a1 = look(s)
    await play([], [cmd('mark_item', { item: '帆布鞋', mark: '髒了', note: '泥巴' })])
    const a2 = look(s)
    expect(a2.outfit).toContain('帆布鞋（髒了）')
    expect(a2.looks).not.toEqual(a1.looks)
    expect(a2.looks[0]).toBe(`心情${s.state.time}`)
    expect(ward(s)).toEqual(stateBefore)
    expect(s.state.events.some((e) => /appearance|look/.test(e.type))).toBe(false)
    // 重播、存讀檔後同樣算出來
    const loaded = saveAndLoad(s)
    expect(any(moduleCtx(loaded)).query('wardrobe.appearance')).toEqual(look(s))
  })

  it('INV-49：什麼都沒穿 → 「沒有穿衣服」；外觀查詢回傳複本，改它不影響衣櫃', async () => {
    const { s, ui } = wardrobeSession({ wardrobeStart: { worn: [] } })
    expect(look(s).outfit).toBe('沒有穿衣服')
    expect(look(s).exposure).toBe(85)
    const a = look(s)
    a.outfit = '改過了'
    a.extras.push('x')
    expect(look(s).outfit).toBe('沒有穿衣服')
    const r = await ui([cmd('save_outfit_preset', { name: '空的' })])
    expect(r.rejected.some((x) => x.includes('沒有穿衣服，記不了'))).toBe(true)
  })
})

describe('外觀的細節', () => {
  it('標記只有名稱接在後面；可辨識與暴露度（物品、可見的額外服飾）；暴露度夾在 0–100', async () => {
    const { s, play } = wardrobeSession({
      inventory: {
        items: [
          ...INVENTORY.items,
          { id: 'uniform', name: '公司制服外套', components: wear('outerwear', { identifying: '公司制服', exposure: 5 }) },
          { id: 'micro', name: '超短裙', components: wear('bottom', { exposure: 60 }) },
        ],
      },
      inventoryStart: { ...INVENTORY_START, items: [...INVENTORY_START.items, { id: 't_uni', def: 'uniform' }, { id: 't_micro', def: 'micro' }] },
    })
    await play([], [cmd('wear', { item: '公司制服外套' }), cmd('wear', { item: '超短裙' })])
    const a = look(s)
    expect(a.identifiers).toEqual(['公司制服'])
    expect(a.outfit.startsWith('公司制服外套')).toBe(true)
    // 超短裙 60 + 外套 5 + 沒穿東西的部位（無）= 65
    expect(a.exposure).toBe(65)
    await play([], [cmd('add_extra_wear', { label: '一堆鏈條', position: '腰間', exposureDelta: 500 }), cmd('add_extra_wear', { label: '貼身的小東西', position: '胸口', layer: 'under', exposureDelta: 30 })])
    expect(look(s).exposure).toBe(100)
    expect(look(s).hidden).toContain('貼身的小東西（胸口）')
  })

  it('正式度只算可見的主要部位；外套蓋住的內層在 hidden', async () => {
    const { s } = wardrobeSession()
    const a = look(s)
    expect(a.formality).toBe(13)
    expect(a.hidden).toBe('白色蕾絲內衣、白色蕾絲內褲')
  })
})

describe('面板與地點動作', () => {
  it('面板「衣櫃」：現在穿著、套裝、可以換的衣物、不在身邊；按鈕都開放給介面（availablePanels 不丟錯）；按鈕送出會成功', async () => {
    const { s, ui } = wardrobeSession()
    const panel = () => availablePanels(s).find((p) => p.id === 'wardrobe.closet')!
    const p = panel()
    expect(p).toMatchObject({ title: '衣櫃', toolbar: true })
    const secs = (id: string) => p.sections.find((x) => x.id === id)!
    expect(secs('worn').rows.map((r) => r.text)).toEqual(['寬鬆T恤', '牛仔褲', '帆布鞋', '白色蕾絲內衣', '白色蕾絲內褲'])
    expect(secs('worn').rows[0]!.buttons![0]).toMatchObject({ label: '脫下', command: { type: 'unequip', params: { item: 't_tee' } } })
    expect(secs('presets').rows.map((r) => r.label ?? r.text)).toEqual(['上班裝', '休假裝', '把現在的穿搭記成套裝'])
    expect(secs('presets').rows.at(-1)!.buttons![0]!.ask).toMatchObject({ param: 'name', kind: 'text' })
    expect(secs('available').rows.map((r) => r.text).sort()).toEqual(['白色襯衫', '米色風衣', '低跟鞋', '黑色窄裙'].sort())
    // 上班裝的衣物都在這裡，所以沒有缺件
    expect(secs('presets').rows[0]!.sub).toBeUndefined()
    // 去別處：衣櫃的衣物移到「不在身邊」，沒有按鈕
    await ui([cmd('move', { to: 'university' })], '去學校')
    const away = panel().sections.find((x) => x.id === 'away')!
    expect(away).toMatchObject({ collapsed: true })
    expect(away.rows.map((r) => [r.text, r.sub, r.muted, r.buttons])).toContainEqual(['米色風衣', '合租房的衣櫃', true, undefined])
    expect(panel().sections.find((x) => x.id === 'presets')!.rows[0]!.sub).toContain('缺 3 件')
    // 回來後按鈕「換上」的指令可以排進下一輪
    await ui([cmd('move', { to: 'old_compound' })], '回家')
    const equipBtn = panel().sections.find((x) => x.id === 'available')!.rows.find((r) => r.text === '米色風衣')!.buttons![0]!
    expect(equipBtn.disabled).toBeUndefined()
    await ui([equipBtn.command as CommandInput], equipBtn.label)
    expect(q(s, 'wardrobe.isWorn', 't_trench')).toBe(true)
  })

  it('面板的按鈕灰掉的理由等於送出被拒絕的理由（整理衣著沒有凌亂時不出現）', async () => {
    const { s, play } = wardrobeSession()
    const panel = () => availablePanels(s).find((p) => p.id === 'wardrobe.closet')!
    expect(panel().sections[0]!.rows.some((r) => r.id === 'disarray')).toBe(false)
    await play([], [cmd('set_disarray', { note: '領口歪了' })])
    const row = panel().sections[0]!.rows.find((r) => r.id === 'disarray')!
    expect(row).toMatchObject({ emphasis: 'warn', text: '領口歪了' })
    expect(row.buttons![0]).toMatchObject({ label: '整理衣著', command: { type: 'tidy_up' } })
    expect(row.buttons![0]!.disabled).toBeUndefined()
  })

  it('地點動作「洗衣服」：在洗衣的地點、有髒衣服時才出現', async () => {
    const { s, play, ui } = wardrobeSession()
    expect(availableActions(s).some((a) => a.id === 'wardrobe.wash')).toBe(false)
    await play([], [cmd('mark_item', { item: '寬鬆T恤', mark: '髒了' })])
    expect(availableActions(s).some((a) => a.id === 'wardrobe.wash')).toBe(true)
    const t0 = s.state.time
    await runAction(s, 'wardrobe.wash')
    expect(s.state.time).toBe(t0 + 60)
    expect(availableActions(s).some((a) => a.id === 'wardrobe.wash')).toBe(false)
    // 濕了不是「洗了會消失」的標記
    await play([], [cmd('mark_item', { item: '寬鬆T恤', mark: '濕了' })])
    expect(availableActions(s).some((a) => a.id === 'wardrobe.wash')).toBe(false)
    const r = await ui([cmd('wash_clothes')])
    expect(r.rejected.some((x) => x.includes('沒有要洗的衣服'))).toBe(true)
  })
})

describe('撤銷與自動脫下', () => {
  it('萃取記錄的穿脫可以撤銷（反向）；撤銷穿上時，被取代的衣物回到身上', async () => {
    const { s, play } = wardrobeSession()
    const r = await play([], [cmd('wear', { item: '白色襯衫' })])
    const c = change(r, '換上白色襯衫')!
    expect(c.undoable).toBe(true)
    expect(q(s, 'wardrobe.isWorn', 't_shirt')).toBe(true)
    expect(undoChange(s, c.eventId).ok).toBe(true)
    expect(q(s, 'wardrobe.isWorn', 't_shirt')).toBe(false)
    expect(q(s, 'wardrobe.isWorn', 't_tee')).toBe(true)
    expectWornInvariant(s)

    const r2 = await play([], [cmd('take_off', { item: '牛仔褲' })])
    const c2 = change(r2, '脫下牛仔褲')!
    expect(c2.undoable).toBe(true)
    expect(undoChange(s, c2.eventId).ok).toBe(true)
    expect(q(s, 'wardrobe.isWorn', 't_jeans')).toBe(true)
    expectWornInvariant(s)
    eachBranchReplays(s)
  })

  it('介面的穿脫也能撤銷（ADR 0070）；套裝、額外服飾、凌亂可以', async () => {
    const { s, play, ui } = wardrobeSession()
    const r = await ui([cmd('equip', { item: '白色襯衫' })])
    const on = change(r, '換上白色襯衫')!
    expect([on.source, on.undoable, undoChange(s, on.eventId).ok]).toEqual(['ui', true, true])
    expect([q(s, 'wardrobe.isWorn', 't_shirt'), q(s, 'wardrobe.isWorn', 't_tee')]).toEqual([false, true])
    expectWornInvariant(s)
    eachBranchReplays(s)
    const r2 = await play([], [cmd('add_extra_wear', { label: '紅緞帶', position: '左手腕' }), cmd('set_disarray', { note: '頭髮亂了' })])
    const ex = change(r2, '配戴：紅緞帶')!
    const dis = change(r2, '衣著：頭髮亂了')!
    expect(ex.undoable && dis.undoable).toBe(true)
    expect(undoChange(s, ex.eventId).ok).toBe(true)
    expect(ward(s).extras).toHaveLength(0)
    expect(undoChange(s, dis.eventId).ok).toBe(true)
    expect(look(s).disarray).toBeUndefined()
  })

  it('套裝：記下可撤銷（同名取代時放回舊的）', async () => {
    const { s, play } = wardrobeSession()
    // 意圖解析提出的套裝指令可以撤銷
    const r = await play([cmd('save_outfit_preset', { name: '休假裝' })])
    const c = change(r, '記下套裝：休假裝')!
    expect(c.undoable).toBe(true)
    expect(ward(s).presets.find((p: any) => p.name === '休假裝').id).toBe('pre0_2')
    expect(undoChange(s, c.eventId).ok).toBe(true)
    expect(ward(s).presets.find((p: any) => p.name === '休假裝')).toMatchObject({ id: 'pre0_2', items: ['t_tee', 't_jeans', 't_sneakers'] })
  })

  it('穿著的物品被萃取丟掉、搬走時自動脫下；額外服飾對應的物品不見了也拿掉', async () => {
    const { s, play } = wardrobeSession()
    const r = await play([], [cmd('discard_item', { item: '牛仔褲' })])
    expect(q(s, 'wardrobe.isWorn', 't_jeans')).toBe(false)
    expect(change(r, '牛仔褲不在身上了')).toBeTruthy()
    expect(change(r, '牛仔褲不在身上了')!.undoable).toBe(false)
    await play([], [cmd('add_extra_wear', { label: '白色襯衫上的別針', position: '胸前', item: '白色襯衫' })])
    expect(any(moduleCtx(s)).gather('itemStatus', 't_shirt')).toEqual([{ module: 'wardrobe', value: { text: '配戴中', hideInCarried: true } }])
    await play([], [cmd('discard_item', { item: '白色襯衫' })])
    expect(ward(s).extras).toHaveLength(0)
    expectWornInvariant(s)
  })
})

describe('額外服飾', () => {
  it('到期的自己掉（引擎判定）；重複的拒絕；看不懂的參數拒絕', async () => {
    const { s, play, ui } = wardrobeSession()
    await play([], [cmd('add_extra_wear', { label: '手背的貼紙', position: '左手背', hours: 1 })])
    expect(ward(s).extras).toHaveLength(1)
    expect(ward(s).extras[0].until).toBeGreaterThan(s.state.time)
    const dup = await play([], [cmd('add_extra_wear', { label: '手背的貼紙', position: '左手背' }), cmd('add_extra_wear', { label: '怪東西', position: '腰', hours: -3 }), cmd('add_extra_wear', { label: '', position: '腰' })])
    expect(dup.rejected.length).toBe(3)
    expect(ward(s).extras).toHaveLength(1)
    const r = await ui([cmd('wait', { minutes: 120 })], '等兩個小時')
    expect(ward(s).extras).toHaveLength(0)
    expect(all(r).some((t) => t.includes('手背的貼紙掉了'))).toBe(true)
  })

  it('介面可以拿掉；層的寫法看得懂（貼膚、衣物內）；不認得的當衣物外', async () => {
    const { s, play, ui } = wardrobeSession()
    await play([], [
      cmd('add_extra_wear', { label: '項圈', position: '脖子', layer: '貼膚' }),
      cmd('add_extra_wear', { label: '護身符', position: '胸口', layer: '衣物內' }),
      cmd('add_extra_wear', { label: '胸針', position: '外套領口', layer: '隨便寫' }),
    ])
    expect(ward(s).extras.map((x: any) => x.layer)).toEqual(['skin', 'under', 'over'])
    expect(look(s).extras).toEqual(['項圈（脖子）', '胸針（外套領口）'])
    await ui([cmd('remove_extra_wear', { extra: '項圈' })])
    expect(ward(s).extras.map((x: any) => x.label)).toEqual(['護身符', '胸針'])
    const r = await ui([cmd('remove_extra_wear', { extra: '不存在的東西' })])
    expect(r.rejected.some((x) => x.includes('沒有戴著這個東西'))).toBe(true)
  })
})

describe('套裝缺件與部位的解析', () => {
  it('套裝缺件：能穿的照穿，缺的另寫一條事實；一件都不在身邊時被擋', async () => {
    const { s, ui } = wardrobeSession()
    // 把低跟鞋拿到身上，再去學校：襯衫、窄裙在衣櫃
    await ui([cmd('move_item', { item: '低跟鞋', to: '隨身' })], '拿鞋')
    await ui([cmd('move', { to: 'university' })], '去學校')
    const r = await ui([cmd('equip_outfit', { preset: '上班裝' })], '換上班裝')
    expect(q(s, 'wardrobe.isWorn', 't_heels')).toBe(true)
    expect(q(s, 'wardrobe.isWorn', 't_shirt')).toBe(false)
    expect(facts(r).some((f) => f === '換上了上班裝（低跟鞋）')).toBe(true)
    expect(facts(r).some((f) => f === '上班裝少了：白色襯衫（在合租房的衣櫃）、黑色窄裙（在合租房的衣櫃）')).toBe(true)
    expectWornInvariant(s)

    const none = await ui([cmd('equip_outfit', { preset: '休假裝' })], '換休假裝')
    // 休假裝的衣物都在隨身（本來就穿著或在身上）：這裡換得成
    expect(none.rejected).toEqual([])
    await ui([cmd('move', { to: 'old_compound' })], '回家')
    await ui([cmd('move_item', { item: '寬鬆T恤', to: '合租房的衣櫃' }), cmd('move_item', { item: '牛仔褲', to: '合租房的衣櫃' }), cmd('move_item', { item: '帆布鞋', to: '合租房的衣櫃' })])
    await ui([cmd('move', { to: 'university' })], '去學校')
    const gone = await ui([cmd('equip_outfit', { preset: '休假裝' })], '換休假裝')
    expect(gone.rejected.some((x) => x.includes('休假裝一件都不在身邊'))).toBe(true)
  })

  it('部位的解析：id、名稱、別名、寬鬆比對；對不到的拒絕', async () => {
    const { s, play } = wardrobeSession()
    await play([], [
      cmd('create_item', { name: '黑色高跟鞋', kind: '衣物', wear: '高跟鞋' }),
      cmd('create_item', { name: '羊毛圍巾', kind: '衣物', wear: 'accessory_neck' }),
      cmd('create_item', { name: '水藍連身洋裝', kind: '衣物', wear: '連身洋裝' }),
      cmd('create_item', { name: '神祕東西', kind: '衣物', wear: '' }),
    ])
    const r = await play([], [cmd('wear', { item: '黑色高跟鞋' }), cmd('wear', { item: '羊毛圍巾' }), cmd('wear', { item: '水藍連身洋裝' }), cmd('wear', { item: '神祕東西' })])
    expect(r.rejected.some((x) => x.includes('不知道神祕東西穿在哪裡'))).toBe(true)
    const byName = (n: string) => ward(s).worn.find((w: any) => inv(s).items.find((x: any) => x.id === w.item)?.name === n)
    expect(byName('黑色高跟鞋').slots).toEqual(['shoes'])
    expect(byName('羊毛圍巾').slots).toEqual(['accessory_neck'])
    expect(byName('水藍連身洋裝').slots).toEqual(['dress', 'top', 'bottom'])
    expect(q(s, 'wardrobe.isWorn', 't_sneakers')).toBe(false)
    expectWornInvariant(s)
  })

  it('同名的兩件衣物：穿上還沒穿的那一件', async () => {
    const { s, ui } = wardrobeSession({
      inventoryStart: { ...INVENTORY_START, items: [...INVENTORY_START.items, { id: 't_tee2', def: 'loose_tee', container: 'home_closet' }] },
    })
    await ui([cmd('equip', { item: '寬鬆T恤' })])
    // 兩件都是寬鬆T恤：原本穿的那件已經穿著，所以穿的是衣櫃裡的第二件，而第一件被取代
    expect(q(s, 'wardrobe.isWorn', 't_tee2')).toBe(true)
    expect(q(s, 'wardrobe.isWorn', 't_tee')).toBe(false)
    expectWornInvariant(s)
  })
})

describe('資料檢查', () => {
  const problems = (opts: Parameters<typeof wardrobeSession>[0]) => any(wardrobeSession(opts).s.kernel).dataProblems(wardrobeSession(opts).s.world).map((p: any) => p.problem ?? p)

  it('格式錯的資料被回報；沒有資料用預設，不算問題', () => {
    expect(problems({ wardrobe: {}, wardrobeStart: {} })).toEqual([])
    const list: string[] = problems({
      wardrobe: {
        slots: [{ id: 'top', name: '上衣' }, { id: 'top', name: '重複' }, { id: 'x', name: '壞掉', coveredBy: ['nowhere'], occupies: 'top' }, { id: '', name: 'a' }],
        minutes: { single: -1 },
        laundry: ['nowhere'],
        dressCodes: [{ id: 'a', text: '' }, { id: 'a', text: '重複' }, { id: 'b', text: '文字', locations: ['nowhere'], check: { formalityMin: 'x' } }],
      },
    })
    for (const needle of ['部位 id「top」重複', '指到不存在的部位「nowhere」', 'occupies 要是清單', '第 4 項沒有 id', 'single 要是 0 以上', '洗衣的地點「nowhere」不存在', '服裝規範 a 沒有文字', '服裝規範的 id「a」重複', '服裝規範 b 的地點「nowhere」不存在', 'formalityMin 要是數字'])
      expect(list.some((x) => x.includes(needle)), needle).toBe(true)
  })

  it('開局的穿著與套裝對照 inventory 的開局物品', () => {
    const list: string[] = problems({
      wardrobeStart: {
        worn: ['nobody', 't_shirt', 't_tee', 't_jeans', 't_loose'],
        presets: [{ name: '', items: ['nobody'] }, { id: 'p', name: 'a', items: [] }, { id: 'p', name: 'b', items: [] }],
        extras: [{ label: '', position: '腰' }],
      },
      inventoryStart: { ...INVENTORY_START, items: [...INVENTORY_START.items, { id: 't_loose', name: '手上的東西' }] },
    })
    for (const needle of ['開局的穿著「nobody」不在開局的物品', '開局的穿著「t_shirt」要在隨身容器', '開局的穿著「t_loose」不是衣物', '開局的套裝第 1 項沒有名稱', '開局的套裝第 1 項的物品「nobody」不在開局的物品', '開局的套裝 id「p」重複', '開局的額外服飾第 1 項沒有 label'])
      expect(list.some((x) => x.includes(needle)), needle).toBe(true)
  })

  it('開局的穿著部位衝突、對不到部位時回報；開局狀態只有可以穿的', () => {
    const { s } = wardrobeSession({
      inventory: { items: [...INVENTORY.items, { id: 'odd', name: '怪帽', components: wear('頭上') }] },
      inventoryStart: { ...INVENTORY_START, items: [...INVENTORY_START.items, { id: 't_odd', def: 'odd' }] },
      wardrobeStart: { worn: ['t_tee', 't_odd', 't_jeans'] },
    })
    const list = any(s.kernel).dataProblems(s.world).map((p: any) => p.problem)
    expect(list.some((x: string) => x.includes('「t_odd」不知道穿在哪裡'))).toBe(true)
    expect(worn(s)).toEqual(['t_jeans', 't_tee'])
  })

  it('自訂部位：資料換掉預設，穿著、遮蓋與暴露度照資料', async () => {
    const { s, play } = wardrobeSession({
      wardrobe: {
        ...WARDROBE,
        slots: [
          { id: 'inner', name: '內搭', layer: 0, coveredBy: ['outer'], bare: 40 },
          { id: 'outer', name: '外搭', layer: 1, formality: 70 },
        ],
      },
      inventory: { items: [{ id: 'vest', name: '背心', components: wear('內搭') }, { id: 'coat', name: '長大衣', components: wear('outer') }] },
      inventoryStart: { containers: [], items: [{ id: 'v1', def: 'vest' }, { id: 'c1', def: 'coat' }] },
      wardrobeStart: { worn: ['v1'], presets: [] },
    })
    expect(look(s)).toMatchObject({ outfit: '背心', exposure: 0, formality: 0 })
    await play([], [cmd('wear', { item: '長大衣' })])
    expect(look(s)).toMatchObject({ outfit: '長大衣', hidden: '背心', formality: 70 })
    expect(JSON.stringify((await play()).prompts.extraction)).toContain('穿著部位：外搭、內搭')
  })
})

describe('安全網', () => {
  it('INV-48：穿著的物品不在隨身（不該發生的狀態）時，下一次時間前進自動脫下', async () => {
    const { s, ui } = wardrobeSession()
    // 直接改狀態模擬「後續指令被擋、衣物留在衣櫃」：t_shirt 在衣櫃卻記成穿著
    ward(s).worn.push({ item: 't_shirt', slots: ['top'] })
    await ui([cmd('wait', { minutes: 10 })], '等一下')
    expect(q(s, 'wardrobe.isWorn', 't_shirt')).toBe(false)
    expectWornInvariant(s)
  })
})

describe('時間與事實', () => {
  it('單件穿脫各 2 分鐘；萃取的記錄不花時間也不寫事實；介面的穿脫寫事實', async () => {
    const { s, ui, play } = wardrobeSession()
    const t0 = s.state.time
    const r = await ui([cmd('equip', { item: '黑色窄裙' })])
    expect(s.state.time).toBe(t0 + 2)
    expect(facts(r)).toContain('換上了黑色窄裙')
    const r2 = await ui([cmd('unequip', { slot: '下身' })])
    expect(s.state.time).toBe(t0 + 4)
    expect(facts(r2)).toContain('脫下了黑色窄裙（收進合租房的衣櫃）')
    const t1 = s.state.time
    const r3 = await play([], [cmd('wear', { item: '黑色窄裙' })])
    expect(s.state.time - t1).toBe(AMBIENT_MINUTES)
    expect(facts(r3).some((f) => f.includes('換上了'))).toBe(false)
    expect(change(r3, '換上黑色窄裙')).toBeTruthy()
  })

  it('換上套裝會清掉凌亂；沒有凌亂時整理衣著被拒絕；重複的凌亂不重複記', async () => {
    const { s, play, ui } = wardrobeSession()
    const none = await ui([cmd('tidy_up')])
    expect(none.rejected.some((x) => x.includes('衣著已經很整齊'))).toBe(true)
    await play([], [cmd('set_disarray', { note: '襯衫皺了' })])
    const dup = await play([], [cmd('set_disarray', { note: '襯衫皺了' })])
    expect(dup.rejected.length).toBe(1)
    await ui([cmd('equip_outfit', { preset: '上班裝' })])
    expect(look(s).disarray).toBeUndefined()
  })
})

describe('INV-4：花時間的衣櫃指令不讓時間超出遊戲能記錄的範圍（審查 S-4）', () => {
  const TOO_LATE = '時間超出遊戲能記錄的範圍'

  it('equip、unequip、equip_outfit：快到上限時整個拒絕，狀態不變', async () => {
    const { s, ui } = wardrobeSession()
    s.state.time = GAME_TIME_MAX - 1
    const before = worn(s)
    const r = await ui([cmd('equip', { item: '黑色窄裙' }), cmd('unequip', { slot: '下身' }), cmd('equip_outfit', { preset: '上班裝' })])
    expect(r.rejected).toHaveLength(3)
    for (const x of r.rejected) expect(x).toContain(TOO_LATE)
    expect(worn(s)).toEqual(before)
  })

  it('tidy_up、wash_clothes：快到上限時拒絕；時間夠時照常', async () => {
    const { s, ui, play } = wardrobeSession()
    await play([], [cmd('set_disarray', { note: '襯衫皺了' }), cmd('mark_item', { item: '寬鬆T恤', mark: '髒了' })])
    const t = GAME_TIME_MAX - 1
    s.state.time = t
    const r = await ui([cmd('tidy_up'), cmd('wash_clothes')])
    expect(r.rejected).toHaveLength(2)
    for (const x of r.rejected) expect(x).toContain(TOO_LATE)
    expect(look(s).disarray).toBe('襯衫皺了')
    // 離上限還有一段距離時，照常執行
    s.state.time = START
    const ok = await ui([cmd('tidy_up')])
    expect(ok.rejected).toEqual([])
    expect(look(s).disarray).toBeUndefined()
  })

  it('剛好到上限（推進後等於 GAME_TIME_MAX）不擋', async () => {
    const { s, ui } = wardrobeSession()
    s.state.time = GAME_TIME_MAX - 2
    const r = await ui([cmd('equip', { item: '黑色窄裙' })])
    expect(r.rejected).toEqual([])
    expect(worn(s)).toContain('t_skirt')
  })
})

describe('重新穿上（白箱 M3 該記沒記 #2）', () => {
  it('萃取提示寫明：只記結束時的結果、和目前穿著比對；萃取照記後衣物回到身上', async () => {
    const { s, play } = wardrobeSession()
    const r = await play([], [cmd('take_off', { item: '帆布鞋' })], '她把鞋脫了')
    expect(worn(s)).not.toContain('t_sneakers')
    expect(JSON.stringify(r.prompts.extraction)).toContain('中間穿了又脫、脫了又穿的不用記')
    await play([], [cmd('wear', { item: '帆布鞋' })], '她又把鞋穿上')
    expect(worn(s)).toContain('t_sneakers')
  })
})

describe('萃取看得到目前穿著、衣著規則（白箱複驗 M3 問題 1：R3、R4 漏記）', () => {
  it('萃取的 prompt 逐部位列出目前穿著（部位、名稱、id），脫下後跟著變', async () => {
    const { play } = wardrobeSession()
    const r = await play()
    const ex = JSON.stringify(r.prompts.extraction)
    expect(ex).toContain('主角目前穿著（部位：衣物 [id]）')
    expect(ex).toContain('- 上衣：寬鬆T恤 [t_tee]')
    expect(ex).toContain('- 下身：牛仔褲 [t_jeans]')
    expect(ex).toContain('- 鞋：帆布鞋 [t_sneakers]')
    expect(ex).toContain('- 內衣：白色蕾絲內衣 [t_bra]')
    // 脫光後也看得到（明講沒穿）
    const b = wardrobeSession({ wardrobeStart: { ...WARDROBE_START, worn: [] } })
    expect(JSON.stringify((await b.play()).prompts.extraction)).toContain('主角目前穿著：沒有穿衣服')
  })

  it('提示文字有規則的關鍵句，指令說明沒有「；」', async () => {
    const { play } = wardrobeSession()
    const ex = JSON.stringify((await play()).prompts.extraction)
    for (const k of [
      '只記這一輪結束時的結果',
      '和「主角目前穿著」比對',
      '最後穿著的用 wear',
      '最後沒穿的用 take_off',
      'discard_item',
      '引擎會自動脫下',
      'to 填「這裡」',
    ])
      expect(ex).toContain(k)
    for (const t of ['wear', 'take_off', 'unequip']) {
      const c = any(wardrobeModule).commands.find((x: any) => x.type === t)
      for (const v of Object.values(c.params ?? {})) expect(String(v)).not.toContain('；')
    }
  })

  it('R4 那種多步穿脫：脫上班裝、絲襪丟掉、穿 T 恤、晚上換睡衣，最後狀態對、丟掉的不在身上', async () => {
    const inv = {
      items: [
        ...INVENTORY.items,
        { id: 'pantyhose', name: '黑色絲襪', components: wear('legwear') },
        { id: 'pajamas', name: '棉質睡衣', components: wear('top', { style: ['居家'] }) },
        { id: 'shorts', name: '棉質短褲', components: wear('bottom') },
      ],
    }
    const start = {
      ...INVENTORY_START,
      items: [
        { id: 't_bra', def: 'lace_bra' },
        { id: 't_panties', def: 'lace_panties' },
        { id: 't_shirt', def: 'white_shirt' },
        { id: 't_skirt', def: 'pencil_skirt' },
        { id: 't_heels', def: 'low_heels' },
        { id: 't_hose', def: 'pantyhose' },
        { id: 't_tee', def: 'loose_tee', container: 'home_closet' },
        { id: 't_shorts', def: 'shorts', container: 'home_closet' },
        { id: 't_pj', def: 'pajamas', container: 'home_closet' },
      ],
    }
    const { s, play } = wardrobeSession({ inventory: inv, inventoryStart: start, wardrobeStart: { ...WARDROBE_START, worn: ['t_shirt', 't_skirt', 't_heels', 't_hose', 't_bra', 't_panties'] } })
    expect(worn(s)).toEqual(['t_bra', 't_heels', 't_hose', 't_panties', 't_shirt', 't_skirt'])
    const r = await play(
      [],
      [
        cmd('take_off', { item: '低跟鞋', to: '這裡', where: '門口' }),
        cmd('take_off', { item: '黑色窄裙', to: '這裡', where: '椅背上' }),
        cmd('take_off', { item: '白色襯衫', to: '這裡', where: '椅背上' }),
        cmd('discard_item', { item: '黑色絲襪' }),
        cmd('wear', { item: '寬鬆T恤' }),
        cmd('wear', { item: '棉質短褲' }),
        // 晚上換睡衣：T 恤脫下、穿上睡衣
        cmd('take_off', { item: '寬鬆T恤' }),
        cmd('wear', { item: '棉質睡衣' }),
      ],
      '回家換衣服，晚上洗完澡換睡衣',
    )
    expect(r.rejected).toEqual([])
    expect(worn(s)).toEqual(['t_bra', 't_panties', 't_pj', 't_shorts'])
    // 丟掉的絲襪不在身上、也不在物品裡
    expect(q(s, 'wardrobe.isWorn', 't_hose')).toBe(false)
    expect(any(s.state.modules.inventory).items.find((x: any) => x.id === 't_hose')).toBeUndefined()
    // 放在椅背、門口的還在「這裡」；T 恤脫下後在衣櫃（沒有包）
    expect(containerOf(s, 't_skirt')).toBe(`here:${s.state.locationId}`)
    expect(ward(s).placed.t_heels.note).toBe('門口')
    expect(containerOf(s, 't_tee')).toBe('home_closet')
    expect(look(s).outfit).toContain('棉質睡衣')
    expect(look(s).outfit).not.toContain('絲襪')
  })
})
