// 玩家可以在世界書畫面編輯的清單（ADR 0072）：模組宣告「我的資料裡有哪些清單」，這裡依宣告算件數、列出來、檢查、存成單筆修改。
// 都是純函數：不改輸入（applyEdits 除外），回傳新的修改清單，由呼叫端寫進「玩家修改」包。
// 介面可能傳進響應式的物件，所以複製一律走 JSON，不用 structuredClone。

import { echo } from '../core/text'
import { foldText, nameKey } from './names'
import type { ListEdit, ModuleData, World, WorldPack } from './types'

type Entry = Record<string, unknown>

/**
 * 一個欄位。種類只有這幾種：
 * text 一行字；long 一段字；number 整數；flag 打勾（true 或沒有）；choice 選一個；choices 選好幾個（順序有意義）；words 幾個短句
 */
export interface ListField {
  id: string
  label: string
  kind: 'text' | 'long' | 'number' | 'flag' | 'choice' | 'choices' | 'words'
  /** 一句說明 */
  hint?: string
  /** 一定要填。number 沒有 default 時本來就一定要填 */
  required?: boolean
  /** number 的範圍（超過就取最近的） */
  min?: number
  max?: number
  /** 文字、words 的每一句最多幾個字（超過就截短） */
  chars?: number
  /** choices、words 最多幾個（多的不要） */
  most?: number
  /** number 沒填時的值 */
  default?: number
  /** number 的對照：這個範圍大概是什麼樣子（由小到大，一格一句） */
  guide?: { from: number; to: number; text: string }[]
  /** number 後面的字 */
  unit?: string
  /** choice、choices 的選項；選項是空的（那個模組沒載入）時照寫的字收 */
  options?: { id: string; name: string }[]
  /** 可以拿來篩選 */
  filter?: boolean
  /** 寫在清單那一列的小字裡 */
  brief?: boolean
  /** 另一個欄位（排在前面的）是這些值時才有這一欄；不是時不顯示、存的時候拿掉 */
  only?: { field: string; in: string[] }
}

/** 一份玩家可以編輯的清單（GameModule.lists） */
export interface ListDef {
  /** 整個遊戲唯一，慣例用「模組 id.名稱」 */
  id: string
  title: string
  /** 數量後面的字（例：「件物品」→「55 件物品」） */
  unit: string
  /** 這份清單用在哪裡，一兩句話 */
  note?: string
  /** 清單在這個模組的資料裡的位置，一層一個鍵。'*'（最多一個）＝那一層的每一個鍵各有一份 */
  path: string[]
  /** 有 '*' 時，那一層叫什麼 */
  part?: string
  /** 哪個欄位是名字：同一份裡不重複，也用它認是哪一筆 */
  key: string
  fields: (world: World) => ListField[]
}

/** 帶著所屬模組的清單（Kernel.lists） */
export interface ModuleList extends ListDef {
  module: string
}

/** 實際的一份：有 '*' 的清單每個鍵一份（id 是那個鍵，name 是那一層的 name 欄位），沒有的只有一份（id 是空字串） */
export interface ListPart {
  id: string
  name: string
  path: string[]
}

/** 清單上的一筆，套過玩家的修改 */
export interface ListRow {
  /** 給畫面當 key：同一份清單裡不重複 */
  id: string
  part: string
  /** 原本的名字：存、刪、還原時認是哪一筆 */
  of: string
  /** 現在的名字 */
  name: string
  /** same 照世界包；changed 玩家改過；added 玩家加的（或改過、世界包後來拿掉的）；removed 玩家刪掉的 */
  state: 'same' | 'changed' | 'added' | 'removed'
  /** 複本，可以直接拿去編輯 */
  item: Entry
  brief: string
  /** 篩選用：欄位 id → 值。哪一份寫在 PART */
  values: Record<string, string[]>
  text: string
}

/** 篩選「哪一份」用的欄位 id */
export const PART = '*'

const isRecord = (v: unknown): v is Entry => typeof v === 'object' && v !== null && !Array.isArray(v)
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const own = (v: unknown, k: string): unknown => (isRecord(v) && Object.hasOwn(v, k) ? v[k] : undefined)
const commas = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

function listAt(modules: ModuleData | undefined, module: string, path: string[]): unknown[] | undefined {
  const v = [module, ...path].reduce<unknown>(own, modules)
  return Array.isArray(v) ? v : undefined
}

const nameIn = (x: unknown, key: string): string | undefined => {
  const v = own(x, key)
  return typeof v === 'string' && v ? v : undefined
}

// ---- 套用 ----

interface Laid {
  /** 認不出名字的（資料寫壞的）沒有 */
  of?: string
  /** 世界包裡的那一筆；玩家加的沒有 */
  base?: unknown
  edit?: ListEdit
}

/** 把同一份清單的修改疊上去：照原本的順序，新增的接在後面。改到的那一筆在世界包裡重複時，只留第一個位置 */
function lay(list: unknown[], key: string, edits: ListEdit[]): Laid[] {
  const byName = new Map(edits.map((e) => [e.of, e]))
  const met = new Set<ListEdit>()
  const out = list.flatMap((base): Laid[] => {
    const of = nameIn(base, key)
    if (of === undefined) return [{ base }]
    const edit = byName.get(of)
    if (!edit) return [{ of, base }]
    if (met.has(edit)) return []
    met.add(edit)
    return [{ of, base, edit }]
  })
  return [...out, ...edits.filter((e) => byName.get(e.of) === e && !met.has(e)).map((edit) => ({ of: edit.of, edit }))]
}

/**
 * 套用單筆修改（mergePacks 用；直接改傳進來的 modules）。底下沒有那一份清單時不套；要拿掉的那一筆不在時什麼都不做，
 * 要改的那一筆不在時當成新增的。套上去的標 edited: true，模組可以知道這一筆是玩家寫的
 */
export function applyEdits(modules: ModuleData, edits: readonly ListEdit[] = []): ModuleData {
  const groups = new Map<string, ListEdit[]>()
  for (const e of edits) {
    const at = JSON.stringify([e.module, e.path, e.key])
    groups.set(at, [...(groups.get(at) ?? []), e])
  }
  for (const group of groups.values()) {
    const { module, path, key } = group[0]!
    const list = listAt(modules, module, path)
    if (!list) continue
    const next = lay(list, key, group).flatMap(({ base, edit }) => (!edit ? [base] : edit.item ? [{ ...clone(edit.item), edited: true }] : []))
    list.length = 0
    for (const x of next) list.push(x)
  }
  return modules
}

// ---- 件數 ----

/** 世界裡現在有的每一份；那個模組或那個世界包沒有載入時是空的 */
export function listParts(list: ModuleList, modules: ModuleData | undefined): ListPart[] {
  const star = list.path.indexOf('*')
  if (star < 0) return listAt(modules, list.module, list.path) ? [{ id: '', name: '', path: list.path }] : []
  const parent = [list.module, ...list.path.slice(0, star)].reduce<unknown>(own, modules)
  return Object.keys(isRecord(parent) ? parent : {}).flatMap((id): ListPart[] => {
    const path = list.path.map((k, i) => (i === star ? id : k))
    return listAt(modules, list.module, path) ? [{ id, name: nameIn(own(parent, id), 'name') ?? id, path }] : []
  })
}

const isOf = (list: ModuleList, e: ListEdit) => e.module === list.module && e.path.length === list.path.length && list.path.every((k, i) => k === '*' || k === e.path[i])

/** 一個世界包自己有幾筆：資料裡的加上單筆修改寫的。都沒有的清單不列。text：「1,035 件物品」「3 件物品，刪掉 2 件物品」 */
export function packCounts(pack: Pick<WorldPack, 'modules' | 'edits'>, lists: readonly ModuleList[]): { id: string; count: number; removed: number; text: string }[] {
  return lists.flatMap((list) => {
    const edits = (pack.edits ?? []).filter((e) => isOf(list, e))
    const removed = edits.filter((e) => !e.item).length
    const count = edits.length - removed + listParts(list, pack.modules).reduce((n, p) => n + listAt(pack.modules, list.module, p.path)!.filter((x) => nameIn(x, list.key)).length, 0)
    const text = [count ? `${commas(count)} ${list.unit}` : '', removed ? `刪掉 ${commas(removed)} ${list.unit}` : ''].filter(Boolean).join('，')
    return text ? [{ id: list.id, count, removed, text }] : []
  })
}

// ---- 檢查一筆 ----

/** 沒有填、看不懂：undefined */
function valueOf(f: ListField, raw: unknown): unknown {
  const line = (v: unknown) => [...(typeof v === 'string' || typeof v === 'number' ? String(v) : '').trim().replace(f.kind === 'long' ? /[^\S\n]+/g : /\s+/g, ' ')].slice(0, f.chars).join('').trim()
  const pick = (v: unknown) => (f.options?.length ? f.options.find((o) => o.id === line(v) || o.name === line(v))?.id : line(v)) || undefined
  switch (f.kind) {
    case 'number': {
      const n = typeof raw === 'string' && raw.trim() ? Number(raw) : raw
      if (typeof n !== 'number' || !Number.isFinite(n)) return f.default
      return Math.min(f.max ?? Infinity, Math.max(f.min ?? -Infinity, Math.round(n)))
    }
    case 'flag':
      return raw === true ? true : undefined
    case 'choice':
      return pick(raw)
    case 'choices':
    case 'words': {
      // words 也收一整句：用頓號或換行分開（逗號不算，「黑耳，金牌」是一個）
      const all = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[、\n]/) : []
      const kept = [...new Set(all.map(f.kind === 'words' ? line : pick).filter(Boolean))].slice(0, f.most)
      return kept.length ? kept : undefined
    }
    default:
      return line(raw) || undefined
  }
}

/** 現在用得到的欄位（only 對得上的） */
export const shownFields = (fields: readonly ListField[], item: Entry): ListField[] => fields.filter((f) => !f.only || f.only.in.includes(String(item[f.only.field])))

/**
 * 照欄位清理一筆：數字取整、夾在範圍裡，文字截短，不認得的選項不要，用不到的欄位拿掉。不在宣告裡的欄位原樣留著。
 * problems：一定要填卻沒有的
 */
export function cleanEntry(fields: readonly ListField[], raw: Entry): { item: Entry; problems: string[] } {
  const item = clone(raw)
  const problems: string[] = []
  for (const f of fields) {
    const v = shownFields([f], item).length ? valueOf(f, raw[f.id]) : undefined
    if (v !== undefined) item[f.id] = v
    else {
      delete item[f.id]
      if (shownFields([f], item).length && (f.required || (f.kind === 'number' && f.default === undefined))) problems.push(`「${f.label}」${f.options?.length ? '要選' : f.kind === 'number' ? '要填數字' : '沒有填'}`)
    }
  }
  return { item, problems }
}

// ---- 清單 ----

const editsOf = (list: ModuleList, part: ListPart, pack: Pick<WorldPack, 'edits'>) => (pack.edits ?? []).filter((e) => e.module === list.module && e.key === list.key && JSON.stringify(e.path) === JSON.stringify(part.path))

/**
 * 清單上的每一筆，套過修改（順序和遊戲用的一樣），玩家刪掉的也在原來的位置（state: 'removed'）。
 * world 是不含「玩家修改」的那一份（底下的世界包合起來的），pack 是「玩家修改」。資料裡認不出名字的不列
 */
export function listRows(list: ModuleList, world: World, pack: Pick<WorldPack, 'edits'>): ListRow[] {
  const fields = list.fields(world)
  return listParts(list, world.modules).flatMap((part) => {
    const seen = new Set<string>()
    return lay(listAt(world.modules, list.module, part.path)!, list.key, editsOf(list, part, pack)).flatMap(({ of, base, edit }): ListRow[] => {
      // 要拿掉的那一筆已經不在世界包裡：沒有東西可以列
      if (of === undefined || seen.has(of) || (base === undefined && !edit?.item)) return []
      seen.add(of)
      const item = clone(edit?.item ?? base) as Entry
      const state = !edit ? 'same' : !edit.item ? 'removed' : base === undefined ? 'added' : 'changed'
      return [{ id: JSON.stringify([part.id, of]), part: part.id, of, name: nameIn(item, list.key) ?? of, state, item, ...describe(fields, part, item) }]
    })
  })
}

/** 一筆的小字、篩選值與搜尋用的字 */
function describe(fields: readonly ListField[], part: ListPart, item: Entry): Pick<ListRow, 'brief' | 'values' | 'text'> {
  const brief = part.name ? [part.name] : []
  const values: Record<string, string[]> = part.id ? { [PART]: [part.id] } : {}
  const text = part.name ? [part.name] : []
  for (const f of shownFields(fields, item)) {
    const raw = item[f.id]
    if (raw === undefined || raw === null) continue
    const all = (Array.isArray(raw) ? raw : [raw]).flatMap((v) => (typeof v === 'number' ? [commas(v)] : typeof v === 'string' && f.kind !== 'number' ? [v] : []))
    const option = (v: string) => f.options?.find((o) => o.id === v || o.name === v)
    const said = all.map((v) => option(v)?.name ?? v)
    if (f.brief && said.length) brief.push(`${said.join('、')}${f.unit ? ` ${f.unit}` : ''}`)
    if (f.filter) values[f.id] = all.map((v) => option(v)?.id ?? v)
    if (f.kind !== 'number') text.push(...said)
  }
  return { brief: brief.join(' · '), values, text: foldText(text.join('\n')) }
}

/** 搜尋（空白分開的每個詞都要有）加篩選（欄位 id → 值；空的＝不限） */
export function findRows(rows: readonly ListRow[], o: { text?: string; where?: Record<string, string | undefined>; state?: ListRow['state'] | undefined }): ListRow[] {
  const terms = foldText(o.text ?? '').split(/\s+/).filter(Boolean)
  const where = Object.entries(o.where ?? {}).filter((x): x is [string, string] => !!x[1])
  return rows.filter((r) => (!o.state || r.state === o.state) && where.every(([f, v]) => r.values[f]?.includes(v)) && terms.every((t) => r.text.includes(t)))
}

/** 可以篩選的欄位與選項（照宣告的順序，沒有宣告選項的照出現的先後），附現在各有幾筆；只列有用到的。第一個是「哪一份」 */
export function rowFilters(list: ModuleList, world: World, rows: readonly ListRow[]): { id: string; label: string; options: { id: string; name: string; count: number }[] }[] {
  const parts = list.part ? [{ id: PART, label: list.part, options: listParts(list, world.modules) }] : []
  return [...parts, ...list.fields(world).filter((f) => f.filter)].map((f) => {
    const count = new Map<string, number>()
    for (const r of rows) if (r.state !== 'removed') for (const v of r.values[f.id] ?? []) count.set(v, (count.get(v) ?? 0) + 1)
    const known = (f.options ?? []).map(({ id, name }) => ({ id, name }))
    const other = [...count.keys()].filter((v) => !known.some((o) => o.id === v)).map((v) => ({ id: v, name: v }))
    return { id: f.id, label: f.label, options: [...known, ...other].flatMap((o) => (count.has(o.id) ? [{ ...o, count: count.get(o.id)! }] : [])) }
  })
}

// ---- 存、刪、還原 ----

export type EditResult = { ok: true; edits: ListEdit[]; of: string } | { ok: false; reason: string }

/** 哪一筆：part 是 ListPart.id；of 是 ListRow.of，省略＝新增 */
export interface ListTarget {
  part: string
  of?: string | undefined
}

/** 比內容用：鍵的順序不算 */
const plain = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (isRecord(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x))

/**
 * 存一筆：清理過才存，名字和同一份裡的別筆一樣（空白、大小寫、簡繁不算）時不存。改回和世界包一樣的就不用留修改。
 * 回傳新的整份修改清單，與那一筆之後的 of
 */
export function saveEntry(list: ModuleList, world: World, pack: Pick<WorldPack, 'edits'>, at: ListTarget, draft: Entry): EditResult {
  const part = listParts(list, world.modules).find((p) => p.id === at.part)
  if (!part) return { ok: false, reason: '這份清單所在的世界包沒有開' }
  const fields = list.fields(world)
  const { item, problems } = cleanEntry(fields, draft)
  const name = String(item[list.key] ?? '')
  // 只有引號、間隔號的名字誰也認不出來
  if (!problems.length && !nameKey(name)) problems.push(`「${name}」不能當名字`)
  if (problems.length) return { ok: false, reason: problems.join('；') }
  const rows = listRows(list, world, pack).filter((r) => r.part === part.id && r.of !== at.of)
  if (rows.some((r) => r.state !== 'removed' && nameKey(r.name) === nameKey(name))) return { ok: false, reason: `已經有「${echo(name)}」了` }
  const base = new Map([...listAt(world.modules, list.module, part.path)!].reverse().map((x) => [nameIn(x, list.key), x]))
  // 玩家加的跟著名字走；和刪掉的那一筆同名就是把它加回來；名字被改過名的那一筆佔著時換一個
  const taken = new Set(rows.filter((r) => r.state !== 'removed').map((r) => r.of))
  let of = at.of !== undefined && base.has(at.of) ? at.of : name
  for (let n = 2; taken.has(of); n++) of = `${name} (${n})`
  const original = base.get(of)
  const same = isRecord(original) && plain(cleanEntry(fields, original).item) === plain(item)
  const edit: ListEdit = { module: list.module, path: [...part.path], key: list.key, of, item }
  const mine = editsOf(list, part, pack)
  const old = mine.find((e) => e.of === at.of)
  const gone = mine.find((e) => e.of === of && e !== old)
  const edits = (pack.edits ?? []).filter((e) => e !== gone && !(same && e === old)).map((e) => (e === old ? edit : e))
  return { ok: true, edits: old || same ? edits : [...edits, edit], of }
}

/** 刪一筆：世界包裡的記成拿掉（可以還原），玩家加的直接丟掉 */
export function removeEntry(list: ModuleList, world: World, pack: Pick<WorldPack, 'edits'>, at: Required<ListTarget>): ListEdit[] {
  const row = listRows(list, world, pack).find((r) => r.part === at.part && r.of === at.of)
  const part = listParts(list, world.modules).find((p) => p.id === at.part)
  const edits = pack.edits ?? []
  if (!row || !part) return [...edits]
  const old = editsOf(list, part, pack).find((e) => e.of === at.of)
  const rest = edits.filter((e) => e !== old)
  return row.state === 'added' ? rest : [...rest, { module: list.module, path: [...part.path], key: list.key, of: row.of, item: null }]
}

/** 還原一筆（改過的回到世界包的樣子，刪掉的回來）。原本的名字現在被別筆用了就不行 */
export function restoreEntry(list: ModuleList, world: World, pack: Pick<WorldPack, 'edits'>, at: Required<ListTarget>): EditResult {
  const part = listParts(list, world.modules).find((p) => p.id === at.part)
  const old = part && editsOf(list, part, pack).find((e) => e.of === at.of)
  if (part && listRows(list, world, pack).some((r) => r.part === at.part && r.of !== at.of && r.state !== 'removed' && nameKey(r.name) === nameKey(at.of))) return { ok: false, reason: `已經有「${echo(at.of)}」了：先改掉那一筆的名字` }
  return { ok: true, edits: (pack.edits ?? []).filter((e) => e !== old), of: at.of }
}
