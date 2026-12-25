// 世界書畫面可以編輯的清單（ADR 0072；INV-136；01 章 §4.6）：單筆修改怎麼套、怎麼列、怎麼檢查、怎麼存；內建資料的往返。

import { describe, expect, it } from 'vitest'
import { Kernel } from '../src/kernel/kernel'
import type { GameModule } from '../src/kernel/types'
import { worldLists } from '../src/pipeline/session'
import { applyEdits, cleanEntry, findRows, listParts, listRows, packCounts, PART, removeEntry, restoreEntry, rowFilters, saveEntry, type EditResult, type ListField, type ModuleList } from '../src/world/lists'
import { exportWorldPack, mergePacks, sanitizeWorldPack } from '../src/world/pack'
import { WORLD_PACK_FORMAT, WORLD_PACK_VERSION, type ListEdit, type World, type WorldPack } from '../src/world/types'
import { WORLDS } from '../src/worlds'

const any = (x: unknown) => x as any

// ---- 中性的小世界：一份單層的清單，一份每個架子各一份的 ----

const FIELDS: ListField[] = [
  { id: 'name', label: '名稱', kind: 'text', chars: 6, required: true },
  { id: 'price', label: '價錢', kind: 'number', min: 1, max: 100, unit: '元', brief: true },
  { id: 'level', label: '等級', kind: 'number', min: -5, max: 5, default: 0 },
  { id: 'type', label: '種類', kind: 'choice', options: [{ id: 'red', name: '紅的' }, { id: 'blue', name: '藍的' }], filter: true, brief: true },
  { id: 'tags', label: '標籤', kind: 'choices', options: [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }, { id: 'c', name: '丙' }], most: 2, filter: true },
  { id: 'words', label: '細節', kind: 'words', chars: 4, most: 3 },
  { id: 'note', label: '說明', kind: 'long', chars: 10 },
  { id: 'big', label: '大件', kind: 'flag' },
  { id: 'shade', label: '深淺', kind: 'text', required: true, only: { field: 'type', in: ['blue'] } },
]
const THINGS: ModuleList = { module: 'demo', id: 'demo.things', title: '東西', unit: '件東西', path: ['box', 'items'], key: 'name', fields: () => FIELDS }
const SHELF: ModuleList = { module: 'demo', id: 'demo.shelf', title: '架上', unit: '樣架上的', path: ['shelves', '*', 'items'], part: '架子', key: 'name', fields: () => FIELDS }

const pack = (x: Partial<WorldPack> = {}): WorldPack => ({ format: WORLD_PACK_FORMAT, version: WORLD_PACK_VERSION, kind: 'addon', meta: { id: 'p', name: '包', city: '', era: '', description: '' }, setting: '', lore: [], locations: [], characters: [], ...x })
const things = (...items: unknown[]) => ({ demo: { box: { items }, shelves: { s1: { name: '一號架', items: [{ name: '茶', price: 3 }] }, s2: { items: [{ name: '茶', price: 5 }] } } } })
const A = { name: '甲物', price: 10, level: 0, type: 'red' }
const B = { name: '乙物', price: 20, level: 0, type: 'red' }
const C = { name: '丙物', price: 30, level: 0, type: 'red' }
const below = (...items: unknown[]) => mergePacks([pack({ kind: 'base', modules: things(...(items.length ? items : [A, B, C])) })])
const itemsOf = (w: World) => any(w.modules).demo.box.items as any[]
const names = (w: World) => itemsOf(w).map((x) => x.name)
const edit = (of: string, item: ListEdit['item'], path = ['box', 'items']): ListEdit => ({ module: 'demo', path, key: 'name', of, item })
/** 底下的世界疊上「玩家修改」 */
const on = (base: World, edits: ListEdit[]) => mergePacks([pack({ kind: 'base', modules: base.modules }), pack({ edits })])
const ok = (r: EditResult) => {
  if (!r.ok) throw new Error(r.reason)
  return r.edits
}
const save = (w: World, edits: ListEdit[], of: string | undefined, draft: object) => saveEntry(THINGS, w, { edits }, { part: '', of }, draft as any)
/** 畫面列的和遊戲用的是同一份：順序、內容都一樣 */
const agree = (list: ModuleList, base: World, edits: ListEdit[]) => {
  const w = on(base, edits)
  const strip = ({ edited: _, ...x }: any) => x
  for (const part of listParts(list, base.modules)) {
    const used = part.path.reduce((o, k) => o[k], any(w.modules)[list.module]) as any[]
    expect(listRows(list, base, { edits }).filter((r) => r.part === part.id && r.state !== 'removed').map((r) => strip(r.item)), part.id).toEqual(used.map(strip))
  }
}

describe('套用', () => {
  it('改的在原位、拿掉的不見、新增的接在後面；只有改過的帶 edited；世界包的資料不動', () => {
    const base = pack({ kind: 'base', modules: things(A, B, C) })
    const before = JSON.stringify(base)
    const w = mergePacks([base, pack({ edits: [edit('乙物', { ...B, price: 1 }), edit('甲物', null), edit('丁物', { name: '丁物', price: 4 })] })])
    expect(itemsOf(w)).toEqual([{ ...B, price: 1, edited: true }, C, { name: '丁物', price: 4, edited: true }])
    expect(JSON.stringify(base)).toBe(before)
    expect(any(w.modules).demo.shelves).toEqual(any(base.modules).demo.shelves)
  })

  it('一次對照原本的清單：改名成刪掉那一筆的名字、兩筆互換名字都對得上', () => {
    expect(itemsOf(on(below(), [edit('甲物', null), edit('乙物', { ...B, name: '甲物' })])).map((x) => [x.name, x.price])).toEqual([['甲物', 20], ['丙物', 30]])
    expect(itemsOf(on(below(), [edit('甲物', { ...A, name: '乙物' }), edit('乙物', { ...B, name: '甲物' })])).map((x) => [x.name, x.price])).toEqual([['乙物', 10], ['甲物', 20], ['丙物', 30]])
  })

  it('世界包更新：沒改的照新的，改過的留著；改過的那一筆被拿掉了就當成玩家加的，刪掉的沒事', () => {
    const edits = [edit('甲物', { ...A, price: 11 }), edit('乙物', null)]
    expect(itemsOf(on(below(A, { ...B, price: 21 }, { ...C, price: 31 }, { name: '新物', price: 5 }), edits)).map((x) => [x.name, x.price])).toEqual([['甲物', 11], ['丙物', 31], ['新物', 5]])
    const later = below(C)
    expect(itemsOf(on(later, edits)).map((x) => x.name)).toEqual(['丙物', '甲物'])
    expect(listRows(THINGS, later, { edits }).map((r) => [r.name, r.state])).toEqual([['丙物', 'same'], ['甲物', 'added']])
  })

  it('那一份清單不在（世界包關掉了）：不套也不丟錯，資料留著，開回來就有', () => {
    const edits = [edit('茶', { name: '茶', price: 9 }, ['shelves', 's9', 'items']), { ...edit('甲物', null), module: 'none' }, edit('x', { name: 'x' }, ['__proto__', 'items'])]
    expect(on(below(), edits).modules).toEqual(below().modules)
    expect(Object.prototype).not.toHaveProperty('items')
    expect(listRows(SHELF, below(), { edits }).map((r) => r.state)).toEqual(['same', 'same'])
  })

  it('重複的、壞掉的資料：改到的那一筆只留一個位置，其他原樣', () => {
    const base = below(A, 7, { price: 3 }, A, B)
    expect(itemsOf(on(base, [edit('甲物', { ...A, price: 12 })]))).toEqual([{ ...A, price: 12, edited: true }, 7, { price: 3 }, B])
    expect(itemsOf(on(base, [edit('甲物', null)]))).toEqual([7, { price: 3 }, B])
    expect(itemsOf(on(base, []))).toEqual([A, 7, { price: 3 }, A, B])
    expect(applyEdits({})).toEqual({})
  })
})

describe('世界包的格式', () => {
  it('匯出再匯入一樣；沒有修改的包不多一個欄位；舊的「玩家修改」照讀', () => {
    const p = pack({ edits: [edit('甲物', { ...A, price: 1 }), edit('乙物', null)] })
    const back = sanitizeWorldPack(JSON.parse(exportWorldPack(p)))
    expect(back.problems).toEqual([])
    expect(back.pack.edits).toEqual(p.edits)
    const old = sanitizeWorldPack(JSON.parse(exportWorldPack(pack())))
    expect(old.problems).toEqual([])
    expect(old.pack).not.toHaveProperty('edits')
    expect(sanitizeWorldPack({ ...pack(), edits: [] }).pack).not.toHaveProperty('edits')
  })

  it('壞的修改略過並記問題，不丟錯；同一筆寫兩次用後面的', () => {
    const bad = [null, 3, {}, edit('', A), { ...edit('甲物', A), path: [] }, { ...edit('甲物', A), path: ['box', 3] }, { ...edit('甲物', A), item: 'x' }, { ...edit('甲物', A), item: undefined }, { ...edit('甲物', A), key: 1 }]
    const { pack: p, problems } = sanitizeWorldPack({ ...pack(), edits: [...bad, edit('甲物', { ...A, price: 1 }), edit('甲物', { ...A, price: 2 })] })
    expect(p.edits).toEqual([edit('甲物', { ...A, price: 2 })])
    expect(problems.map((x) => x.where)).toEqual(bad.map((_, i) => `edits[${i}]`))
    expect(sanitizeWorldPack({ ...pack(), edits: { a: 1 } }).problems.map((x) => x.where)).toEqual(['edits'])
  })
})

describe('檢查一筆', () => {
  const clean = (x: object) => cleanEntry(FIELDS, x as any)
  it('數字取整夾範圍、文字截短、選項用名稱也行、不認得的不要、數量有上限；沒宣告的欄位留著', () => {
    expect(clean({ name: ' 很長 很長的名字 ', price: '250', level: 2.6, type: '紅的', tags: ['丙', 'zzz', 'a', 'b'], words: '一、二二二二二\n一、三，四、五', note: ' 一\n二  三 ', big: true, other: { x: 1 } }).item).toEqual({ name: '很長 很長的', price: 100, level: 3, type: 'red', tags: ['c', 'a'], words: ['一', '二二二二', '三，四'], note: '一\n二 三', big: true, other: { x: 1 } })
    expect(clean({ name: 'x', price: -4, level: 'zz', big: 'yes', type: 'green', tags: 'a', words: [] })).toEqual({ item: { name: 'x', price: 1, level: 0, tags: ['a'] }, problems: [] })
  })

  it('必填沒填、數字沒填要說；用不到的欄位拿掉，也不算沒填', () => {
    expect(clean({ price: '' }).problems).toEqual(['「名稱」沒有填', '「價錢」要填數字'])
    expect(clean({ name: 'x', price: NaN }).problems).toEqual(['「價錢」要填數字'])
    expect(clean({ name: 'x', price: 1, type: 'blue' }).problems).toEqual(['「深淺」沒有填'])
    expect(clean({ name: 'x', price: 1, type: 'red', shade: '深' })).toEqual({ item: { name: 'x', price: 1, level: 0, type: 'red' }, problems: [] })
  })

  it('不改傳進來的那一份；清過的再清一次一樣', () => {
    const raw = { name: '很長很長很長的名字', price: 3.2, tags: ['甲'] }
    const before = JSON.stringify(raw)
    const once = clean(raw).item
    expect(JSON.stringify(raw)).toBe(before)
    expect(clean(once).item).toEqual(once)
  })
})

describe('存、刪、還原', () => {
  it('改一筆：只存那一筆；改回原樣就不留修改；再改一次還是一筆', () => {
    const w = below()
    let edits = ok(save(w, [], '乙物', { ...B, price: 25 }))
    expect(edits).toEqual([edit('乙物', { ...B, price: 25 })])
    edits = ok(save(w, edits, '乙物', { ...B, price: 26 }))
    expect(edits).toEqual([edit('乙物', { ...B, price: 26 })])
    agree(THINGS, w, edits)
    expect(ok(save(w, edits, '乙物', { type: 'red', price: '20', level: '', name: '乙物 ' }))).toEqual([])
  })

  it('改名：還是同一筆，還原後名字回來', () => {
    const w = below()
    const r = save(w, [], '乙物', { ...B, name: '丁物' })
    expect(r).toMatchObject({ ok: true, of: '乙物' })
    const edits = ok(r)
    expect(names(on(w, edits))).toEqual(['甲物', '丁物', '丙物'])
    expect(listRows(THINGS, w, { edits })[1]).toMatchObject({ of: '乙物', name: '丁物', state: 'changed' })
    expect(ok(restoreEntry(THINGS, w, { edits }, { part: '', of: '乙物' }))).toEqual([])
  })

  it('新增、改名、刪掉：玩家加的跟著名字走，刪了就沒有', () => {
    const w = below()
    let r = save(w, [], undefined, { name: '丁物', price: 1 })
    expect(r).toMatchObject({ ok: true, of: '丁物' })
    r = save(w, ok(r), '丁物', { name: '戊物', price: 2 })
    expect(r).toMatchObject({ ok: true, of: '戊物' })
    expect(ok(r)).toEqual([edit('戊物', { name: '戊物', price: 2, level: 0 })])
    agree(THINGS, w, ok(r))
    expect(removeEntry(THINGS, w, { edits: ok(r) }, { part: '', of: '戊物' })).toEqual([])
  })

  it('同一份裡名字不能重複（空白、大小寫不算不同）；別的架子可以同名；沒有名字、只有引號不行', () => {
    const w = below()
    expect(save(w, [], undefined, { name: '甲 物', price: 1 })).toEqual({ ok: false, reason: '已經有「甲 物」了' })
    expect(save(w, [], '乙物', { ...B, name: '甲物' })).toMatchObject({ ok: false })
    expect(save(w, [], undefined, { name: '', price: 1 })).toEqual({ ok: false, reason: '「名稱」沒有填' })
    expect(save(w, [], undefined, { name: '「」', price: 1 })).toMatchObject({ ok: false })
    const r = saveEntry(SHELF, w, {}, { part: 's2' }, { name: '甲物', price: 1 })
    expect(ok(r)).toEqual([edit('甲物', { name: '甲物', price: 1, level: 0 }, ['shelves', 's2', 'items'])])
    agree(SHELF, w, ok(r))
    expect(saveEntry(SHELF, w, {}, { part: 's9' }, { name: '甲物', price: 1 })).toMatchObject({ ok: false })
  })

  it('刪掉世界包的：可以還原；加一筆同名的就是改那一筆；加回一模一樣的等於還原', () => {
    const w = below()
    const edits = removeEntry(THINGS, w, {}, { part: '', of: '甲物' })
    expect(edits).toEqual([edit('甲物', null)])
    expect(names(on(w, edits))).toEqual(['乙物', '丙物'])
    expect(listRows(THINGS, w, { edits })[0]).toMatchObject({ of: '甲物', state: 'removed', item: A })
    expect(ok(restoreEntry(THINGS, w, { edits }, { part: '', of: '甲物' }))).toEqual([])
    expect(ok(save(w, edits, undefined, { ...A, price: 50 }))).toEqual([edit('甲物', { ...A, price: 50 })])
    expect(ok(save(w, edits, undefined, A))).toEqual([])
    // 玩家加的改名成刪掉的那一筆：併成一筆
    const both = ok(save(w, edits, undefined, { name: '丁物', price: 1 }))
    const merged = ok(save(w, both, '丁物', { name: '甲物', price: 1 }))
    expect(merged).toEqual([edit('甲物', { name: '甲物', price: 1, level: 0 })])
    agree(THINGS, w, merged)
  })

  it('名字被改過名的那一筆空出來：新加的用那個名字也不會混在一起；還原會撞名時說清楚', () => {
    const w = below()
    const renamed = ok(save(w, [], '甲物', { ...A, name: '丁物' }))
    const r = save(w, renamed, undefined, { name: '甲物', price: 7 })
    expect(r).toMatchObject({ ok: true, of: '甲物 (2)' })
    const edits = ok(r)
    expect(itemsOf(on(w, edits)).map((x) => [x.name, x.price])).toEqual([['丁物', 10], ['乙物', 20], ['丙物', 30], ['甲物', 7]])
    agree(THINGS, w, edits)
    expect(restoreEntry(THINGS, w, { edits }, { part: '', of: '甲物' })).toMatchObject({ ok: false })
    const left = removeEntry(THINGS, w, { edits }, { part: '', of: '甲物 (2)' })
    expect(left).toEqual(renamed)
    expect(ok(restoreEntry(THINGS, w, { edits: left }, { part: '', of: '甲物' }))).toEqual([])
    // 存匯出檔也留得住
    expect(sanitizeWorldPack(pack({ edits })).pack.edits).toEqual(edits)
  })

  it('已經不在的那一筆：刪、還原都不出錯；別的清單的修改不動', () => {
    const w = below()
    const other = edit('茶', null, ['shelves', 's1', 'items'])
    expect(removeEntry(THINGS, w, { edits: [other] }, { part: '', of: '沒有' })).toEqual([other])
    expect(ok(restoreEntry(THINGS, w, { edits: [other] }, { part: '', of: '沒有' }))).toEqual([other])
    expect(ok(save(w, [other], '甲物', { ...A, price: 1 }))).toEqual([other, edit('甲物', { ...A, price: 1 })])
  })
})

describe('列出來、找、數', () => {
  const w = below({ ...A, tags: ['a', 'b'], note: '紅茶色' }, B, { name: '藍盤', price: 1200, type: 'blue', shade: '深' })
  it('小字、搜尋、篩選與狀態', () => {
    const edits = [edit('乙物', null), edit('戊物', { name: '戊物', price: 1, type: 'blue', shade: '淺', tags: ['b'] })]
    const rows = listRows(THINGS, w, { edits })
    const found = (o: Parameters<typeof findRows>[1]) => findRows(rows, o).map((r) => r.name)
    expect(rows.map((r) => r.brief)).toEqual(['10 元 · 紅的', '20 元 · 紅的', '1,200 元 · 藍的', '1 元 · 藍的'])
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length)
    expect(found({ text: '  茶  甲 ' })).toEqual(['甲物'])
    expect(found({ text: '藍的 深' })).toEqual(['藍盤'])
    expect(found({ where: { type: 'blue' }, state: 'added' })).toEqual(['戊物'])
    expect(found({ where: { tags: 'b', type: '' } })).toEqual(['甲物', '戊物'])
    expect(found({ state: 'removed' })).toEqual(['乙物'])
    expect(rowFilters(THINGS, w, rows)).toEqual([
      { id: 'type', label: '種類', options: [{ id: 'red', name: '紅的', count: 1 }, { id: 'blue', name: '藍的', count: 2 }] },
      { id: 'tags', label: '標籤', options: [{ id: 'a', name: '甲', count: 1 }, { id: 'b', name: '乙', count: 2 }] },
    ])
  })

  it('一份一份的：先列哪一份，名稱沒有就用鍵', () => {
    const rows = listRows(SHELF, w, {})
    expect(rows.map((r) => [r.part, r.brief])).toEqual([['s1', '一號架 · 3 元'], ['s2', 's2 · 5 元']])
    expect(findRows(rows, { where: { [PART]: 's2' } })).toHaveLength(1)
    expect(rowFilters(SHELF, w, rows)[0]).toMatchObject({ id: PART, label: '架子', options: [{ id: 's1', name: '一號架', count: 1 }, { id: 's2', name: 's2', count: 1 }] })
  })

  it('每個包自己的件數：千分位、沒有的不寫、修改也算', () => {
    const many = Array.from({ length: 1035 }, (_, i) => ({ name: `n${i}` }))
    expect(packCounts(pack({ modules: things(...many) }), [THINGS, SHELF]).map((c) => c.text)).toEqual(['1,035 件東西', '2 樣架上的'])
    expect(packCounts(pack(), [THINGS, SHELF])).toEqual([])
    expect(packCounts(pack({ edits: [edit('甲物', A), edit('乙物', null), edit('茶', null, ['shelves', 's1', 'items'])] }), [THINGS, SHELF])).toEqual([
      { id: 'demo.things', count: 1, removed: 1, text: '1 件東西，刪掉 1 件東西' },
      { id: 'demo.shelf', count: 0, removed: 1, text: '刪掉 1 樣架上的' },
    ])
  })
})

describe('模組的宣告', () => {
  const mod = (id: string, lists: GameModule['lists']): GameModule => ({ id, name: id, tier: 'theme', version: 1, chapter: '', dependencies: [], initState: () => ({}), ...(lists ? { lists } : {}) }) as unknown as GameModule
  it('清單 id 整個遊戲不重複；位置寫錯時一開始就擋', () => {
    const { module: _, ...def } = THINGS
    expect(new Kernel([mod('demo', [def])]).lists).toMatchObject([{ id: 'demo.things', module: 'demo' }])
    expect(() => new Kernel([mod('demo', [def]), mod('other', [def])])).toThrow('demo.things')
    expect(() => new Kernel([mod('demo', [{ ...def, path: [] }])])).toThrow('path')
    expect(() => new Kernel([mod('demo', [{ ...def, path: ['*', 'x', '*'] }])])).toThrow('path')
  })
})

// 每一套世界觀的內建資料：畫面看得到每一筆、什麼都沒改就存不會留下修改，宣告的範圍不會改掉內建的內容
describe.each(Object.values(WORLDS).map((d) => [d.id, d] as const))('內建資料：%s', (_id, def) => {
  const world = mergePacks(def.packs.map((p) => sanitizeWorldPack(p).pack))
  const lists = worldLists(def.modules)

  it('有清單；標題、欄位、選項都齊；名字的欄位是必填的字', () => {
    expect(lists.length).toBeGreaterThan(0)
    for (const l of lists) {
      const fields = l.fields(world)
      expect(new Set(fields.map((f) => f.id)).size, l.id).toBe(fields.length)
      expect(fields.find((f) => f.id === l.key), l.id).toMatchObject({ kind: 'text', required: true })
      for (const f of fields) {
        if (f.kind.startsWith('choice')) expect(f.options?.length, `${l.id}.${f.id}`).toBeGreaterThan(0)
        if (f.only) expect(fields.findIndex((x) => x.id === f.only!.field), `${l.id}.${f.id}`).toBeLessThan(fields.indexOf(f))
      }
      expect(l.path.includes('*')).toBe(!!l.part)
    }
  })

  it.each(lists.map((l) => [l.title, l] as const))('%s：每一筆都列得出來，沒改就存等於沒有修改', (_title, list) => {
    const fields = list.fields(world)
    const rows = listRows(list, world, {})
    const total = listParts(list, world.modules).reduce((n, p) => n + (p.path.reduce((o, k) => o[k], any(world.modules)[list.module]) as unknown[]).length, 0)
    expect(rows).toHaveLength(total)
    for (const r of rows) {
      const { item, problems } = cleanEntry(fields, r.item)
      expect(problems, r.name).toEqual([])
      // 只有選項從名稱換成 id，其他一字不差
      for (const f of fields) {
        const was = any(r.item)[f.id]
        if (f.options?.length && was !== undefined) expect([item[f.id]].flat().map((v) => f.options!.find((o) => o.id === v)?.name), `${r.name}.${f.id}`).toEqual([was].flat().map((v: string) => f.options!.find((o) => o.id === v || o.name === v)?.name))
        else expect(item[f.id] ?? f.default, `${r.name}.${f.id}`).toEqual(was ?? f.default)
      }
      expect(Object.keys(r.item).filter((k) => !(k in item)), r.name).toEqual([])
    }
    for (const r of rows.filter((_, i) => i % Math.ceil(rows.length / 25) === 0)) expect(saveEntry(list, world, {}, { part: r.part, of: r.of }, r.item), r.name).toEqual({ ok: true, edits: [], of: r.of })
  })
})
