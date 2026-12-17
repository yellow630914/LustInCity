// M3-wardrobe 的驗收測試（dev/work/M3-wardrobe.md；05 章 §4–§5；ADR 0031 §2、§3、§13；附錄 C 階段 3）。
// 測試帶 inventory 與 wardrobe 兩個模組與自己的資料（部位用模組的預設），不依賴魔都迷途的世界包。
// 工單完成前會失敗（模組還不存在）；型別上用 any 存取，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../../src/kernel/types'
import { availableActions, runAction } from '../../src/pipeline/actions'
import { AMBIENT_MINUTES } from '../../src/pipeline/resolve'
import { moduleCtx, type Session } from '../../src/pipeline/session'
import { runTurn, type CommandInput, type TurnResult } from '../../src/pipeline/turn'
import type { World } from '../../src/world/types'
// @ts-ignore 工單完成前還不存在
import { inventoryModule } from '../../src/modules/common/inventory'
// @ts-ignore 工單完成前還不存在
import { wardrobeModule } from '../../src/modules/common/wardrobe'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from '../helpers'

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

function wardrobeSession(opts: { modules?: GameModule[] } = {}) {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const world = (w: World): World =>
    any({ ...w, modules: { inventory: INVENTORY, wardrobe: WARDROBE }, start: { ...w.start, modules: { inventory: INVENTORY_START, wardrobe: WARDROBE_START } } })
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
