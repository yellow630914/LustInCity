// 玩家在世界書畫面改過的商品（ADR 0072；INV-136；05 章 §6.7、07 章 §2.8）：改了之後店面、網購、刺青店照新的，
// 已經到手的、買下的不變，讀檔與重播照常；改到什麼程度都不會開不了遊戲。

import { describe, expect, it } from 'vitest'
import { answerCommand, runInstant } from '../src/pipeline/changes'
import { availablePanels, runStaged } from '../src/pipeline/panels'
import { createSession, moduleCtx, worldLists, worldProblems, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { listRows, removeEntry, saveEntry } from '../src/world/lists'
import { exportWorldPack, mergePacks, sanitizeWorldPack } from '../src/world/pack'
import type { ListEdit, World, WorldPack } from '../src/world/types'
import { WORLD_PACK_FORMAT, WORLD_PACK_VERSION } from '../src/world/types'
import { lustincity } from '../src/worlds'
import { eachBranchReplays, saveAndLoad, testSession, fullPacks } from './helpers'

const any = (x: unknown) => x as any
const PACKS = fullPacks().map((p) => sanitizeWorldPack(p).pack)
const BASE = mergePacks(PACKS)
const LISTS = worldLists(lustincity.modules)
const list = (id: string) => LISTS.find((l) => l.id === id)!
const CLOTHES = list('shop.catalog')
const GOODS = list('shop.goods')
const TATTOOS = list('tattoos.designs')
const NET = 'shop_online'
const CVS = 'shop_cvs'

const overrides = (edits: ListEdit[]): WorldPack => ({ format: WORLD_PACK_FORMAT, version: WORLD_PACK_VERSION, kind: 'addon', meta: { id: 'user-overrides', name: '玩家修改', city: '', era: '', description: '' }, setting: '', lore: [], locations: [], characters: [], edits })
/** 存進瀏覽器再讀回來的「玩家修改」疊在內建的世界包上 */
const worldWith = (edits: ListEdit[]) => mergePacks([...PACKS, sanitizeWorldPack(JSON.parse(exportWorldPack(overrides(edits)))).pack])
const row = (l: typeof GOODS, name: string, part = '') => listRows(l, BASE, {}).find((r) => r.name === name && r.part === part)!
/** 改（of）、加（沒有 of）一筆 */
function put(edits: ListEdit[], l: typeof GOODS, part: string, of: string | undefined, x: object): ListEdit[] {
  const r = saveEntry(l, BASE, { edits }, { part, of }, { ...(of ? row(l, of, part).item : {}), ...x })
  if (!r.ok) throw new Error(r.reason)
  return r.edits
}

function start(world: World, o: { at?: string; hour?: number } = {}) {
  const next = { intent: [] as unknown[] }
  const { session: s, fake } = testSession(
    { intent: () => JSON.stringify({ commands: next.intent.splice(0) }), narration: () => '店裡的燈很亮，貨架擺得整整齊齊。'.repeat(3), extraction: () => '{}' },
    lustincity.modules,
    {
      world: () => {
        const w = structuredClone(any(world))
        w.start.time = Math.floor(w.start.time / 1440) * 1440 + (o.hour ?? 14) * 60
        if (o.at) w.start.locationId = o.at
        w.start.modules.economy = { ...w.start.modules.economy, accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 100000 }], expenses: [] }
        return w
      },
    },
  )
  return { s, fake, next }
}
/** 離開世界書畫面：同一局換成新的世界（狀態與時間軸照舊；ui 的 game.refresh） */
const reopen = (s: Session, world: World) => createSession({ world, prompts: s.prompts, ai: s.ai, modules: lustincity.modules, state: s.state, timeline: s.timeline })
const panel = (s: Session, id: string) => any(availablePanels(s)).find((p: any) => p.id === id)
const rows = (s: Session, id: string) => (panel(s, id)?.sections ?? []).flatMap((x: any) => x.rows) as any[]
const find = (s: Session, id: string, name: string) => rows(s, id).find((r) => r.label === name)
const buy = (s: Session, shop: string, item: string, x: object = {}) => runStaged(s, '', [{ label: '買', command: { type: 'buy', params: { shop, item, ...x } } }])
const items = (s: Session) => any(s.state.modules.inventory).items as any[]
const orders = (s: Session) => any(s.state.modules.shop).orders as any[]
const search = (s: Session, query: string) => {
  runInstant(s, { type: 'shop_search', params: { shop: NET, query } })
  return any(s.state.modules.shop).searches[NET].goods as any[]
}

describe('沒有改過時', () => {
  it('世界一字不差', () => {
    expect(worldWith([])).toEqual(BASE)
    expect(JSON.stringify(worldWith([]).modules)).toBe(JSON.stringify(BASE.modules))
  })

  it('改的東西不在這裡：這裡的提示詞一字不差', async () => {
    const say = async (w: World) => {
      const { s, fake } = start(w, { at: 'fsic_b1_cvs' })
      await runTurn(s, '看看貨架')
      return fake.calls.map((c: any) => `${c.system}\n${c.user}`)
    }
    expect(await say(worldWith(put([], TATTOOS, '', undefined, { text: '一隻紙鶴', size: '小', spots: ['手腕'] })))).toEqual(await say(BASE))
  })
})

describe('店裡固定賣的', () => {
  const OF = '咖啡'
  const edits = [
    () => put([], GOODS, CVS, OF, { price: 25, description: '老闆自己沖的' }),
    (e: ListEdit[]) => put(e, GOODS, CVS, undefined, { name: '熱豆漿', kind: '消耗品', price: 6 }),
    (e: ListEdit[]) => removeEntry(GOODS, BASE, { edits: e }, { part: CVS, of: '雨傘' }),
  ].reduce<ListEdit[]>((e, f) => f(e), [])

  it('改、加、刪都照新的；給 AI 的「這裡的店」也是', async () => {
    const { s, fake } = start(worldWith(edits), { at: 'fsic_b1_cvs' })
    expect(find(s, 'shop.here', OF)).toMatchObject({ text: '¥25', sub: '老闆自己沖的' })
    expect(find(s, 'shop.here', '熱豆漿')).toMatchObject({ text: '¥6' })
    expect(find(s, 'shop.here', '雨傘')).toBeUndefined()
    await runTurn(s, '看看貨架')
    const said = any(fake.calls.find((c: any) => c.task === 'narration')).user as string
    expect(said).toMatch(/咖啡[^、]*25/)
    expect(said).toContain('熱豆漿')
    expect(said).not.toContain('雨傘')
  })

  it('買到的照改過的寫；目錄同名的效果還在；沒改過的和原來一樣', async () => {
    const buyOne = async (w: World) => {
      const { s } = start(w, { at: 'fsic_b1_cvs' })
      await buy(s, CVS, OF)
      eachBranchReplays(s)
      return items(s).find((i) => i.name === OF)
    }
    const was = await buyOne(BASE)
    const now = await buyOne(worldWith(edits))
    const plain = await buyOne(worldWith(put([], GOODS, CVS, '雨傘', { price: 99 })))
    expect(plain).toEqual(was)
    expect(now).toEqual({ ...was, description: '老闆自己沖的', price: 25 })
  })

  it('同名的衣物改了穿的部位與說明：買到的照新的，沒寫的照目錄', async () => {
    const w = worldWith(put([], GOODS, NET, '連身洋裝', { description: '露背的', wear: '上衣', style: ['性感'] }))
    const { s } = start(w)
    await buy(s, NET, '連身洋裝')
    expect(orders(s)[0].goods).toMatchObject({ description: '露背的', edited: true })
    await runStaged(s, '', [{ label: '等', command: { type: 'wait', params: { minutes: 60 * 72 } } }])
    for (let i = 0; i < 5 && orders(s).length; i++) await runStaged(s, '', [{ label: '等', command: { type: 'wait', params: { minutes: 60 * 24 } } }])
    const got = items(s).find((i) => i.name === '連身洋裝' && i.description === '露背的')
    const slot = any(BASE.modules).wardrobe.slots.find((x: any) => x.name === '上衣').id
    expect(any(moduleCtx(s)).query('inventory.components', got.id)?.wearable ?? got.components.wearable).toMatchObject({ slot, style: ['性感'] })
    eachBranchReplays(s)
  })
})

describe('服裝庫', () => {
  it('新加的搜得到、買得到；改過的照新的；刪掉的搜不到', async () => {
    const [a, b] = listRows(CLOTHES, BASE, {}).filter((r) => r.name.includes('旗袍'))
    let edits = put([], CLOTHES, '', undefined, { name: '孔雀藍燈籠褲', wear: '下身', styles: [any(BASE.modules).shop.catalog.styles[0].id], price: 320, variants: '孔雀藍、墨綠，金線' })
    edits = put(edits, CLOTHES, '', a!.name, { description: '改過的說明' })
    edits = removeEntry(CLOTHES, BASE, { edits }, { part: '', of: b!.name })
    const { s } = start(worldWith(edits))
    const hit = search(s, '孔雀藍燈籠褲')[0]
    expect(hit).toMatchObject({ name: '孔雀藍燈籠褲', kind: '衣物', variants: ['孔雀藍', '墨綠，金線'], exposure: 0, formality: 0 })
    await buy(s, NET, '孔雀藍燈籠褲')
    expect(orders(s)[0].goods).toMatchObject({ name: '孔雀藍燈籠褲', detail: '孔雀藍' })
    expect(search(s, a!.name).find((g) => g.name === a!.name)).toMatchObject({ description: '改過的說明' })
    expect(search(s, b!.name).map((g) => g.name)).not.toContain(b!.name)
  })

  it('每期推薦：刪掉的那一件換一件，其餘不動', () => {
    const fresh = (w: World) => any(moduleCtx(start(w).s)).query('shop.shops')?.find?.((x: any) => x.id === NET)?.fresh ?? rows(start(w).s, 'shop.online').map((r) => ({ name: r.label }))
    const names = (w: World) => fresh(w).map((g: any) => g.name) as string[]
    const was = names(BASE)
    const out = was.find((n) => listRows(CLOTHES, BASE, {}).some((r) => r.name === n))!
    const now = names(worldWith(removeEntry(CLOTHES, BASE, {}, { part: '', of: out })))
    expect(now).not.toContain(out)
    expect(was.filter((n) => !now.includes(n))).toEqual([out])
    expect(now).toHaveLength(was.length)
  })
})

describe('刺青的圖案', () => {
  it('改、加、刪都照新的，刺得上去', async () => {
    const [a, b] = listRows(TATTOOS, BASE, {})
    let edits = put([], TATTOOS, '', undefined, { text: '一隻紙鶴，靛藍', group: '紙', size: '小', spots: ['腳踝'] })
    edits = put(edits, TATTOOS, '', a!.name, { size: '大' })
    edits = removeEntry(TATTOOS, BASE, { edits }, { part: '', of: b!.name })
    const { s } = start(worldWith(edits), { at: 'tattoo_studio' })
    const labels = rows(s, 'tattoos.studio').map((r) => r.label)
    expect(labels).toContain('一隻紙鶴，靛藍')
    expect(labels).not.toContain(b!.name)
    const { command, ask } = find(s, 'tattoos.studio', '一隻紙鶴，靛藍').buttons[0]
    await runStaged(s, '', [{ label: '刺', command: { type: command.type, params: { ...command.params, [ask.param]: '腳踝' } } }])
    expect(any(s.state.modules.tattoos).ink.ankle.text).toBe('一隻紙鶴，靛藍')
  })
})

describe('進行中的局', () => {
  it('離開世界書畫面就換新的；到手的、配送中的、搜尋過的不變；讀檔與重播照常', async () => {
    const { s: old } = start(BASE)
    const shown = search(old, '旗袍')[0]
    await buy(old, NET, shown.name)
    const order = structuredClone(orders(old)[0])
    let edits = put([], CLOTHES, '', shown.name, { price: 9999, description: '改過的' })
    edits = put(edits, GOODS, NET, '補光燈', { price: 1 })
    const s = reopen(old, worldWith(edits))
    expect(orders(s)).toEqual([order])
    expect(any(s.state.modules.shop).searches[NET].goods[0]).toEqual(shown)
    expect(find(s, 'shop.online', '補光燈').text).toBe('¥1')
    expect(search(s, shown.name).find((g) => g.name === shown.name).description).toBe('改過的')
    await buy(s, NET, '補光燈')
    expect(orders(s)[1].goods).toMatchObject({ name: '補光燈', price: 1 })
    eachBranchReplays(s)
    // 之後又還原：下單時的價錢還是當時的
    const back = reopen(saveAndLoad(s), BASE)
    expect(orders(back)[1].goods.price).toBe(1)
    eachBranchReplays(back)
  })

  it('正在等玩家回答的購買，商品在世界書被刪掉：不出錯，只是買不到', async () => {
    const dear = listRows(GOODS, BASE, {}).filter((r) => r.part === 'shop_boutique').sort((a, b) => any(b.item).price - any(a.item).price)[0]!
    const { s: old, next } = start(BASE, { at: 'fsic_1f_boutique' })
    next.intent = [{ type: 'buy', params: { shop: 'shop_boutique', item: dear.name }, ask: true }]
    await runTurn(old, `這個${dear.name}好像不錯，買了吧？`)
    expect(old.state.pending.length).toBe(1)
    const s = reopen(old, worldWith(removeEntry(GOODS, BASE, {}, { part: 'shop_boutique', of: dear.name })))
    expect(() => availablePanels(s)).not.toThrow()
    await runTurn(s, '', { commands: [answerCommand(s.state.pending[0]!.id, 'confirm')] })
    expect(items(s).some((i) => i.name === dear.name)).toBe(false)
    expect(any(s.state.modules.economy).accounts[0].balance).toBe(100000)
    eachBranchReplays(s)
  })
})

describe('改到底也開得起來', () => {
  it('每一份清單都刪光：遊戲照開，網購還搜得到衣服，實體店當作沒有店', async () => {
    const wipe = (l: typeof GOODS) => listRows(l, BASE, {}).map((r): ListEdit => ({ module: l.module, path: l.path.map((k) => (k === '*' ? r.part : k)), key: l.key, of: r.of, item: null }))
    const all = start(worldWith(LISTS.flatMap(wipe)), { at: 'fsic_b1_cvs' }).s
    expect(() => availablePanels(all)).not.toThrow()
    await runTurn(all, '看看')
    const { s } = start(worldWith(wipe(GOODS)), { at: 'fsic_b1_cvs' })
    expect(panel(s, 'shop.here')).toBeUndefined()
    expect(search(s, '旗袍').length).toBeGreaterThan(0)
    await runTurn(s, '看看')
  })

  it('匯入的修改寫得亂七八糟：不丟錯，壞的不進店裡，超過範圍的夾住', async () => {
    const at = (l: typeof GOODS, part?: string) => ({ module: l.module, path: l.path.map((k) => (k === '*' ? part! : k)), key: l.key })
    const junk = [{}, { name: 5 }, { name: '', price: 3 }, { name: '壞價', price: -3 }, { name: '壞價二', price: '便宜' }, { name: '亂', price: 3, wear: {}, style: 7, variants: { a: 1 }, kind: [], use: 9, power: {} }, { text: 9, spots: 'x', size: [] }, { text: '壞位置', spots: ['天花板', 3, null], size: '超大', group: 4 }, { name: '壞風格', wear: '下身', styles: ['nope'], price: 3 }]
    const edits = [at(CLOTHES), at(GOODS, CVS), at(GOODS, NET), at(TATTOOS)].flatMap((x) => junk.map((item, i) => ({ ...x, of: `壞${i}`, item })))
    const style = any(BASE.modules).shop.catalog.styles[0].id
    edits.push({ ...at(CLOTHES), of: '超過範圍', item: { name: '超過範圍', wear: 'x', styles: [style], price: 3, exposure: 999, formality: -999, variants: ['一', '二', '三', '四', '五'] } } as any)
    const w = worldWith(edits as ListEdit[])
    for (const l of LISTS) expect(() => listRows(l, w, {})).not.toThrow()
    expect(() => worldProblems(w, lustincity.modules)).not.toThrow()
    for (const placeId of ['fsic_b1_cvs', 'tattoo_studio']) {
      const { s } = start(w, { at: placeId })
      const shown = ['shop.here', 'shop.online', 'tattoos.studio'].flatMap((id) => rows(s, id)).map((r) => r.label)
      for (const bad of ['壞價', '壞價二', '']) expect(shown).not.toContain(bad)
      await runTurn(s, '看看')
      expect(search(s, '超過範圍')[0]).toMatchObject({ exposure: 100, formality: -100 })
      expect(search(s, '超過範圍')[0].variants).toHaveLength(4)
    }
  })

  it('人物的年齡檢查不受影響：帶修改的世界包，未滿 18 或沒寫年齡的人物照樣不收', () => {
    const { pack, problems } = sanitizeWorldPack({ ...overrides(put([], GOODS, CVS, '咖啡', { price: 1 })), characters: [{ id: 'x', name: '某人', age: 17 }, { id: 'y', name: '某乙' }] })
    expect(pack.characters).toEqual([])
    expect(pack.edits).toHaveLength(1)
    expect(problems.length).toBeGreaterThanOrEqual(2)
  })

  it('內建資料沒有問題，帶修改也沒有', () => {
    expect(worldProblems(BASE, lustincity.modules)).toEqual([])
    let edits = put([], GOODS, CVS, '咖啡', { price: 1 })
    edits = put(edits, TATTOOS, '', undefined, { text: '一隻紙鶴', size: '小', spots: ['手腕'] })
    expect(worldProblems(worldWith(edits), lustincity.modules)).toEqual([])
  })
})
