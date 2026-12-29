// 情趣用品（05 章 §3.4）：三種用法、開關、遙控器、大件搬不走、網購。

import { describe, expect, it } from 'vitest'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { runStaged, availablePanels } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { enrich, parseCatalog } from '../src/modules/common/shop/catalog'
import { itemParams } from '../src/modules/common/shop/commands'
import { loadWorld } from '../src/world/load'
import { lustincity } from '../src/worlds'
import { eachBranchReplays, saveAndLoad, testSession, fullPacks } from './helpers'

const any = (x: unknown) => x as any
const loaded = loadWorld(fullPacks() as any)
const NPC = Object.keys(loaded.world.characters).find((id) => id !== 'pc')!

function stage(commands: () => unknown[] = () => []) {
  const world = structuredClone(any(loaded.world))
  world.start.modules.economy = { ...world.start.modules.economy, accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 100000 }], expenses: [] }
  const { session: s, fake } = testSession(
    { intent: () => '{"commands":[]}', narration: () => '她把門關上，屋裡安靜下來。'.repeat(3), extraction: () => JSON.stringify({ commands: commands() }) },
    lustincity.modules,
    { world: () => world },
  )
  return { s, fake }
}
const q = (s: Session, name: string, ...a: unknown[]) => any(moduleCtx(s)).query(name, ...a)
const items = (s: Session) => any(s.state.modules.inventory).items as any[]
const item = (s: Session, name: string) => items(s).find((i) => i.name === name)
const toys = (s: Session) => any(s.state.modules.toys)
const act = async (s: Session, type: string, params: object, text = '') => runStaged(s, text, [{ label: type, command: { type, params: params as any } }])
const changes = (s: Session) => turnChanges(s).map((c) => c.text)
const prompt = (fake: any, task: string) => fake.calls.filter((c: any) => c.task === task).at(-1).user as string
/** 正文裡拿到幾件東西 */
async function given(list: object[], then: object[] = []) {
  const queue: unknown[][] = [list.map((params) => ({ type: 'create_item', params })), then]
  const { s, fake } = stage(() => queue.shift() ?? [])
  await runStaged(s, '收下', [])
  return { s, fake, queue }
}
const EGG = { name: '無線跳蛋', kind: '情趣用品', use: '穿戴', power: '有', wear: '體內' }
const MACHINE = { name: '老舊砲機', kind: '情趣用品', use: '大件', power: '有', description: '推桿有點生鏽。' }

describe('情趣用品', () => {
  it('資料沒有問題；三種用法都有，穿戴的都對得到部位', () => {
    expect(loaded.problems).toEqual([])
    const goods = any(loaded.world).modules.shop.shops.shop_toys.goods
    expect(goods.length).toBeGreaterThan(55)
    expect(new Set(goods.map((g: any) => g.use))).toEqual(new Set(['穿戴', '手持', '大件']))
  })

  it('穿戴的和衣服一樣戴；旁人看不到；開關寫給正文；拿下就關', async () => {
    const { s, fake } = await given([EGG])
    const id = item(s, '無線跳蛋').id
    await act(s, 'toy_power', { item: id, level: '弱' })
    expect(toys(s).on).toEqual({})
    await act(s, 'equip', { item: id })
    expect(q(s, 'wardrobe.isWorn', id)).toBe(true)
    expect(q(s, 'wardrobe.appearance').hidden).toContain('無線跳蛋')
    await act(s, 'toy_power', { item: id, level: '強' }, '出門')
    expect(toys(s).on).toEqual({ [id]: 2 })
    expect(prompt(fake, 'narration')).toContain('戴在身上的無線跳蛋：開著：強')
    await act(s, 'unequip', { item: id })
    expect(toys(s).on).toEqual({})
    eachBranchReplays(s)
  })

  it('遙控器交給別人：自己開不了，正文寫到他按了照記；拿得回來', async () => {
    const { s, fake, queue } = await given([EGG])
    const id = item(s, '無線跳蛋').id
    await act(s, 'equip', { item: id })
    await act(s, 'toy_remote', { item: id, to: NPC })
    expect(toys(s).remote).toEqual({ [id]: NPC })
    await act(s, 'toy_power', { item: id, level: '弱' })
    expect(toys(s).on).toEqual({})
    expect(prompt(fake, 'narration')).toContain('遙控器在')
    queue.length = 0
    queue.push([{ type: 'toy_power', params: { item: id, level: '強' } }])
    await runStaged(s, '繼續走', [])
    expect(toys(s).on).toEqual({ [id]: 2 })
    expect(toys(saveAndLoad(s))).toEqual(toys(s))
    await act(s, 'toy_remote', { item: id })
    expect(toys(s).remote).toEqual({})
    eachBranchReplays(s)
  })

  // 審查 2026-12-24-batch2 必修 2
  it('萃取把沒戴著的打開：照樣記，馬上關回去，看得到為什麼', async () => {
    const { s, queue } = await given([EGG])
    const id = item(s, '無線跳蛋').id
    queue.length = 0
    queue.push([{ type: 'toy_power', params: { item: id, level: '強' } }])
    await runStaged(s, '看看它', [])
    expect(toys(s).on).toEqual({})
    expect(changes(s).filter((x) => x.includes('跳蛋'))).toEqual(['無線跳蛋：強', '無線跳蛋：關（要先戴上）'])
    eachBranchReplays(s)
  })

  it('關了又拿下之後，不能把「關」撤銷成開著；先撤銷拿下的就可以', async () => {
    const { s, queue } = await given([EGG])
    const id = item(s, '無線跳蛋').id
    await act(s, 'equip', { item: id })
    await act(s, 'toy_power', { item: id, level: '強' })
    queue.length = 0
    queue.push([{ type: 'toy_power', params: { item: id, level: '關' } }, { type: 'unequip', params: { item: id } }])
    await runStaged(s, '洗澡', [])
    const row = (type: string) => turnChanges(s).find((c) => s.state.events.some((e) => e.id === c.eventId && e.type === type && !e.payload.auto))!
    expect(row('toy_set')).toMatchObject({ text: '無線跳蛋：關', undoable: false })
    expect(undoChange(s, row('toy_set').eventId!)).toMatchObject({ ok: false, reason: expect.stringContaining('要先戴上') })
    expect(toys(s).on).toEqual({})
    expect(undoChange(s, row('outfit_changed').eventId!).ok).toBe(true)
    expect(undoChange(s, row('toy_set').eventId!).ok).toBe(true)
    expect(toys(s).on).toEqual({ [id]: 2 })
    eachBranchReplays(s)
  })

  it('關掉不管有沒有戴著、在不在身邊（舊存檔裡沒戴卻開著的）', async () => {
    const { s } = await given([EGG])
    const id = item(s, '無線跳蛋').id
    toys(s).on[id] = 2
    const rows = any(availablePanels(s)).find((p: any) => p.id === 'toys.items').sections.flatMap((x: any) => x.rows)
    const button = (label: string) => rows[0].buttons.find((b: any) => b.label === label)
    expect(button('關').disabled).toBeUndefined()
    expect(button('弱').disabled).toContain('要先戴上')
    const r = await act(s, 'toy_power', { item: id, level: '關' })
    expect(any(r).rejected).toEqual([])
    expect(toys(s).on).toEqual({})
  })

  // 審查 2026-12-24-batch2 必修 3
  it('玩家移除拿著遙控器的人：遙控器回到主角手上，每個版本都一樣', async () => {
    const { s, fake } = await given([EGG])
    const id = item(s, '無線跳蛋').id
    await act(s, 'equip', { item: id })
    await act(s, 'toy_remote', { item: id, to: NPC })
    expect(toys(s).remote).toEqual({ [id]: NPC })
    expect(runInstant(s, { type: 'remove_person', params: { npcId: NPC } })).toEqual({ ok: true })
    expect(toys(s).remote).toEqual({})
    await act(s, 'toy_power', { item: id, level: '弱' }, '繼續走')
    expect(toys(s).on).toEqual({ [id]: 1 })
    expect(prompt(fake, 'narration')).toContain('無線跳蛋：開著：弱\n')
    eachBranchReplays(s)
  })

  it('大件：放在這裡、帶不走；在這裡才用得到，用一次花時間', async () => {
    const { s, fake } = await given([MACHINE])
    const it0 = item(s, '老舊砲機')
    expect(it0.container).toBe(`here:${s.state.locationId}`)
    await act(s, 'move_item', { item: it0.id, to: '隨身' })
    expect(item(s, '老舊砲機').container).toBe(it0.container)
    const before = s.state.time
    await act(s, 'use_toy', { item: it0.id }, '試試看')
    expect(s.state.time - before).toBeGreaterThanOrEqual(20)
    expect(prompt(fake, 'narration')).toContain('用了老舊砲機')
    expect(any(availablePanels(s)).find((p: any) => p.id === 'toys.items').sections.map((x: any) => x.id)).toEqual(['fixed'])
    // 排進下一輪的標籤要說得出是哪一件（AI-98）
    for (const x of any(availablePanels(s)).find((p: any) => p.id === 'toys.items').sections) for (const r of x.rows) for (const b of r.buttons) expect(b.name).toBe(r.label)
  })

  it('正文建的：名稱對得上目錄款式就照款式補用法、部位、開關；對不上的照填的，寫了部位的算穿戴', async () => {
    const { s } = await given([
      { name: '粉色無線遙控跳蛋', kind: '情趣用品', use: '手持' },
      { name: '臥式砲機', kind: '情趣用品', use: '大件' },
      { name: '銀色震動內襯貞操籠', kind: '情趣用品', use: '穿戴' },
      { name: '自製小圓蛋', kind: '情趣用品', use: '手持', wear: '體內', power: '有' },
      { name: '自製小羽毛', kind: '情趣用品', use: '手持' },
      { name: '無線遙控跳蛋收納盒', kind: '情趣用品', use: '手持' },
      { name: '震動內襯貞操籠', kind: '衣物', wear: '私處飾品' },
    ])
    const comps = (n: string) => q(s, 'inventory.components', item(s, n).id)
    expect(comps('粉色無線遙控跳蛋')).toMatchObject({ toy: { use: 'worn', power: true }, wearable: { slot: '體內' } })
    expect(comps('臥式砲機')).toMatchObject({ toy: { use: 'fixed', power: true }, bulky: true })
    expect(comps('銀色震動內襯貞操籠')).toMatchObject({ toy: { use: 'worn', power: true }, wearable: { slot: 'piercing_intimate' } })
    expect(comps('自製小圓蛋')).toMatchObject({ toy: { use: 'worn', power: true }, wearable: { slot: '體內' } })
    expect(comps('自製小羽毛').toy).toEqual({ use: 'held' })
    expect(comps('無線遙控跳蛋收納盒').toy).toEqual({ use: 'held' })
    expect(comps('震動內襯貞操籠').toy).toBeUndefined()
    await act(s, 'equip', { item: item(s, '粉色無線遙控跳蛋').id })
    expect(q(s, 'wardrobe.isWorn', item(s, '粉色無線遙控跳蛋').id)).toBe(true)
  })

  it('開關沒寫強弱：關著的開成弱，已經開著的不改', async () => {
    const { s } = await given([EGG])
    const id = item(s, '無線跳蛋').id
    await act(s, 'equip', { item: id })
    await act(s, 'toy_power', { item: id })
    expect(toys(s).on).toEqual({ [id]: 1 })
    await act(s, 'toy_power', { item: id, level: '強' })
    await act(s, 'toy_power', { item: id })
    expect(toys(s).on).toEqual({ [id]: 2 })
    await act(s, 'toy_power', { item: id, level: '中' })
    expect(toys(s).on).toEqual({ [id]: 2 })
    eachBranchReplays(s)
  })

  it('網購：大件送到住處或待收包裹，不會跑到隨身；穿戴的買來就戴得上', async () => {
    const { s } = stage()
    for (const name of ['臥式砲機', '金屬寶石肛塞']) await act(s, 'buy', { shop: 'shop_toys', item: name })
    expect(any(s.state.modules.shop).orders).toHaveLength(2)
    await act(s, 'wait', { minutes: 1500 })
    const comps = (n: string) => q(s, 'inventory.components', item(s, n).id)
    expect(comps('臥式砲機')).toMatchObject({ toy: { use: 'fixed', power: true }, bulky: true })
    expect(item(s, '臥式砲機').container).not.toBe('carried')
    expect(comps('金屬寶石肛塞')).toMatchObject({ toy: { use: 'worn' }, wearable: { slot: '體內' } })
    expect(item(s, '金屬寶石肛塞').detail).toBe('粉寶石')
  })

  it('描述傳給正文：身上穿的每一件（遮住的註明）、開著或說到的手持與大件；沒用到的只有名稱；遊玩中新增的一樣', async () => {
    const { s, fake } = await given([
      { ...EGG, description: '會跟著音樂震。' },
      { name: '星空按摩棒', kind: '情趣用品', use: '手持', power: '有', description: '棒身會亮。' },
      { name: '貓貓睡裙', kind: '衣物', wear: '洋裝', detail: '粉色', description: '後背一對貓耳。' },
      { name: '素面外套', kind: '衣物', wear: '外套', description: '口袋很深。' },
    ])
    const id = (n: string) => item(s, n).id
    const said = async (text: string, ...cmds: [string, object][]) => {
      await runStaged(s, text, cmds.map(([type, params]) => ({ label: type, command: { type, params: params as any } })))
      return prompt(fake, 'narration')
    }
    const idle = await said('坐一下')
    for (const t of ['會跟著音樂震', '棒身會亮', '後背一對貓耳', '口袋很深']) expect(idle).not.toContain(t)
    const worn = await said('換衣服', ['equip', { item: id('貓貓睡裙') }], ['equip', { item: id('無線跳蛋') }])
    expect(worn).toContain('貓貓睡裙——後背一對貓耳')
    expect(worn).toContain('無線跳蛋（旁人看不到）——會跟著音樂震')
    expect(worn).not.toContain('口袋很深')
    // 直播聊天室看到的：遮住的不在裡面
    const seen = q(s, 'wardrobe.seen') as string[]
    expect(seen).toContain('貓貓睡裙（粉色）——後背一對貓耳')
    expect(seen.join()).not.toMatch(/跳蛋|內衣|內褲/)
    expect(await said('拿按摩棒來用')).toContain('用到的樣子：星空按摩棒——棒身會亮')
    expect(await said('坐一下')).not.toContain('棒身會亮')
    expect(await said('坐一下', ['toy_power', { item: id('星空按摩棒'), level: '弱' }])).toContain('星空按摩棒——棒身會亮')
  })

  it('服裝庫裡會震動的款式：買到的有開關，照樣戴在自己的部位；其他款式照舊是衣物', async () => {
    const vibrating = ['震動內襯貞操籠', '平版震動貞操籠', '震動舌環']
    const catalog = parseCatalog(any(loaded.world).modules.shop.catalog)!
    for (const name of [...vibrating, '素面鋼製貞操籠']) {
      const goods = enrich(catalog, { name, price: 700 })
      const { s: x } = await given([itemParams(goods, 1, goods.price, '網購')])
      const id = item(x, name).id
      await act(x, 'equip', { item: id })
      expect(q(x, 'wardrobe.isWorn', id), name).toBe(true)
      await act(x, 'toy_power', { item: id, level: '弱' })
      expect(toys(x).on, name).toEqual(vibrating.includes(name) ? { [id]: 1 } : {})
      if (!vibrating.includes(name)) continue
      expect(q(x, 'inventory.components', id).wearable.style, name).toContain('情趣')
      const buttons = any(availablePanels(x)).find((p: any) => p.def?.id === 'toys.items' || p.id === 'toys.items')
      expect(JSON.stringify(buttons), name).toContain('交出遙控器')
      eachBranchReplays(x)
    }
  })

  it('網購搜尋得到，送到後戴上就有開關；拿下就關；以前買的（一般衣物）照舊能戴', async () => {
    const { s } = await given([])
    runInstant(s, { type: 'shop_search', params: { shop: 'shop_online', query: '震動貞操籠' } } as any)
    const rows = any(availablePanels(s)).find((p: any) => p.id === 'shop.online').sections.find((x: any) => x.id === 'shop_online:search').rows
    const found = rows.find((r: any) => r.label === '平版震動貞操籠')
    const { command } = found.buttons[0]
    await act(s, command.type, { ...command.params, detail: '霧黑' })
    for (let i = 0; i < 8 && !item(s, '平版震動貞操籠'); i++) await act(s, 'wait', { minutes: 720 })
    const it0 = item(s, '平版震動貞操籠')
    expect(it0).toMatchObject({ detail: '霧黑' })
    expect(it0.description).toContain('扁平馬達')
    await act(s, 'equip', { item: it0.id })
    await act(s, 'toy_power', { item: it0.id, level: '強' })
    expect(toys(s).on).toEqual({ [it0.id]: 2 })
    await act(s, 'unequip', { item: it0.id })
    expect(toys(s).on).toEqual({})

    const old = await given([{ name: '震動內襯貞操籠', kind: '衣物', wear: '私處飾品' }])
    const id = item(old.s, '震動內襯貞操籠').id
    await act(old.s, 'equip', { item: id })
    expect(q(old.s, 'wardrobe.isWorn', id)).toBe(true)
    expect(any(availablePanels(old.s)).some((p: any) => p.id === 'toys.items')).toBe(false)
  })

  it('描述太長截短；沒有描述的物品（舊存檔）不列，也不留空行', async () => {
    const { s, fake } = await given([{ name: '長說明睡裙', kind: '衣物', wear: '洋裝', description: '很'.repeat(200) }])
    await act(s, 'equip', { item: item(s, '長說明睡裙').id }, '換上')
    const line = prompt(fake, 'narration').split('\n').find((l) => l.includes('長說明睡裙——'))!
    expect(line).not.toContain('很'.repeat(41))
    for (const i of items(s)) delete i.description
    await runStaged(s, '坐一下', [])
    expect(prompt(fake, 'narration')).not.toContain('身上每一件的樣子')
  })

  it('沒有情趣用品時：沒有面板，正文與意圖解析的提示詞不提', async () => {
    const { s, fake } = stage()
    await runStaged(s, '坐一下', [])
    expect(any(availablePanels(s)).some((p: any) => p.id === 'toys.items')).toBe(false)
    expect(prompt(fake, 'intent')).not.toContain('toy_power')
    expect(prompt(fake, 'narration')).not.toContain('情趣用品')
  })
})
