// 開局的勾選項目（15 章 §2、§4；ADR 0049 §6）：世界資料的 start.options，開新遊戲時玩家勾幾個，各自疊一份開局資料。
//
// - 項目是資料，引擎不知道它是什麼身分。都不勾時就是原本的開局（INV-92、INV-110）。
// - 劇本也是勾選項目（ADR 0057）：多了 scenario（一次最多一個）、includes（連帶勾選）、opening（給第一段正文）。
// - 用法：開新遊戲時把世界換成 { ...world, start: applyStart(world, 勾的) }，建立狀態（newGameFromWorld）與建立 session 都用這一份——
//   模組的初始值是建立 session 時從 world.start 讀的。之後讀檔不需要：初始值已經在存檔裡。

import { mergeModuleData, pickable, startEntry } from './pack'
import type { ModuleData, StartDef, StartEdit, StartNumber, StartOption, World } from './types'

/** 勾了的一個項目。picks：挑的 id；省略＝用資料的預設 */
export interface StartChoice {
  id: string
  picks?: string[]
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 這個項目可以挑的（給介面列）：世界資料的清單，照資料的順序。沒有要挑的、或清單不在時是空的 */
export function pickList(world: World, option: StartOption): ({ id: string; name: string } & Record<string, unknown>)[] {
  return option.picks ? structuredClone(pickable(world.modules, option.picks) ?? []) : []
}

/**
 * 疊一份：規則同 mergeModuleData（同 id 取代、物件淺合併、其他取代）；鍵的值是 null 就拿掉那個鍵（模組資料的第一層與淺合併的那一層），
 * 清單裡寫 { id, remove: true } 就拿掉那一筆。拿到一個鍵都不剩時，那個模組就當作沒有開局資料
 */
function overlay(base: ModuleData, data: ModuleData): ModuleData {
  const out = mergeModuleData(base, data)
  for (const [id, part] of Object.entries(data))
    for (const [k, v] of Object.entries(part)) {
      const target = out[id]!
      if (v === null) {
        delete target[k]
        if (!Object.keys(target).length) delete out[id]
      } else if (Array.isArray(v) && v.some(removes)) target[k] = (target[k] as unknown[]).filter((x) => !removes(x))
      else if (isRecord(v)) for (const [k2, v2] of Object.entries(v)) if (v2 === null) delete (target[k] as Record<string, unknown>)[k2]
    }
  return out
}

const removes = (x: unknown) => isRecord(x) && x.remove === true

type Entry = Record<string, unknown>

/** 清單的每一筆都寫上 id：沒寫的照順序給（seeds 的第一筆是 seed1），改過之後順序變了也認得 */
const named = (list: string, v: unknown): (Entry & { id: string })[] =>
  (Array.isArray(v) ? v : []).filter(isRecord).map((x, i) => ({ ...x, id: typeof x.id === 'string' && x.id.trim() ? x.id : `${list.replace(/s$/, '')}${i + 1}` }))

/** 套用玩家改過的幾筆（ADR 0086）：改到的留在原位，新的接在後面，null 拿掉 */
function applyStartEdits(modules: ModuleData | undefined, edits: readonly StartEdit[]): ModuleData | undefined {
  let out = modules
  for (const e of edits) {
    const part = out?.[e.module] ?? {}
    const list = named(e.list, part[e.list])
    const at = list.findIndex((x) => x.id === e.id)
    if (e.item === null) {
      if (at < 0) continue
      list.splice(at, 1)
    } else list.splice(at < 0 ? list.length : at, at < 0 ? 0 : 1, { ...structuredClone(e.item), id: e.id })
    out = { ...out, [e.module]: { ...part, [e.list]: list } }
  }
  return out
}

/** 開局資料裡一份清單的一筆，給世界書列出來改 */
export interface StartEntry {
  id: string
  state: 'same' | 'changed' | 'added' | 'removed'
  item: Entry
}

/** 選了某個劇本（空字串＝沒選）時，一份清單的每一筆與玩家改過什麼；拿掉的也列 */
export function startEntries(world: World, option: string, module: string, list: string): StartEntry[] {
  if (!world.start) return []
  const { edits = [], ...plain } = world.start
  const base = named(list, applyStart({ ...world, start: plain }, option ? [{ id: option }] : []).modules?.[module]?.[list])
  const mine = new Map(edits.filter((e) => e.option === option && e.module === module && e.list === list).map((e) => [e.id, e.item]))
  const out = base.map((x): StartEntry => {
    const item = mine.get(x.id)
    return item === undefined ? { id: x.id, state: 'same', item: x } : item ? { id: x.id, state: 'changed', item } : { id: x.id, state: 'removed', item: x }
  })
  for (const [id, item] of mine) if (item && !base.some((x) => x.id === id)) out.push({ id, state: 'added', item })
  return structuredClone(out)
}

/** 玩家在開局畫面自己填的（ADR 0057） */
export interface StartExtra {
  /** 故事從哪裡開始：取代劇本的開場；空白視為沒寫 */
  opening?: string
  /** StartDef.numbers 的 id → 玩家填的數字 */
  numbers?: Record<string, number>
}

/** 開局可以改的數字與目前的值（給介面列；start 用 applyStart 的結果）：對不到那一筆、或那一欄不是數字的不列 */
export function startNumbers(start: StartDef): (StartNumber & { value: number })[] {
  return (start.numbers ?? []).flatMap((n) => {
    const value = startEntry(start.modules, n)?.[n.key]
    return typeof value === 'number' ? [{ ...n, value }] : []
  })
}

/**
 * 真的算勾了的：勾的，加上它們連帶勾選的（includes，一層一層展開）。
 * 劇本最多一個（INV-111）：勾了兩個以上時只算排在 options 前面的那個，其餘連同它們的 includes 一起略過；同一個 group 也只算排在前面的那個
 */
function selected(options: readonly StartOption[], chosen: readonly StartChoice[]): Set<string> {
  const scenario = options.find((o) => o.scenario && chosen.some((c) => c.id === o.id))
  const on = new Set<string>()
  const add = (id: string) => {
    const o = options.find((x) => x.id === id)
    if (!o || on.has(id) || (o.scenario && o !== scenario)) return
    if (o.group && o !== options.find((x) => x.group === o.group && chosen.some((c) => c.id === x.id))) return
    on.add(id)
    o.includes?.forEach(add)
  }
  for (const c of chosen) add(c.id)
  return on
}

/** 玩家填的數字寫進那一筆；不是有限數字、超出範圍、對不到那一筆的略過 */
function setNumbers(start: StartDef, values: Record<string, number>): StartDef {
  let modules = start.modules
  for (const n of start.numbers ?? []) {
    const v = values[n.id]
    const entry = startEntry(modules, n)
    if (!entry || typeof v !== 'number' || !Number.isFinite(v) || v < n.min || v > n.max || entry[n.key] === v) continue
    const part = modules![n.module]!
    modules = { ...modules, [n.module]: { ...part, [n.list]: (part[n.list] as unknown[]).map((x) => (x === entry ? { ...entry, [n.key]: v } : x)) } }
  }
  return modules === start.modules ? start : { ...start, modules: modules! }
}

/**
 * 照勾的項目疊出開局，再放進玩家自己填的（extra）。純函式，不改世界資料；一個都沒有套用、也沒有填什麼時回傳原本的 start。
 * 依 options 的順序套用（不看 chosen 的順序）；不認得的 id、前提沒勾的略過。
 * 開場：玩家寫的 > 項目的（後面的取代前面的）> 一般開局的
 */
export function applyStart(world: World, chosen: readonly StartChoice[], extra: StartExtra = {}): StartDef {
  const base = world.start
  if (!base) throw new Error(`世界「${world.meta.name}」沒有開局設定（start）`)
  let start = base
  const options = base.options ?? []
  const on = selected(options, chosen)
  const applied = new Set<string>()
  for (const o of options) {
    if (!on.has(o.id) || (o.needs && !applied.has(o.needs))) continue
    applied.add(o.id)
    let modules = overlay(start.modules ?? {}, o.modules ?? {})
    for (const [id, data] of Object.entries(o.variants ?? {})) if (applied.has(id)) modules = overlay(modules, data)
    const list = o.picks && pickable(world.modules, o.picks)
    if (o.picks && list) {
      const wanted = chosen.find((c) => c.id === o.id)?.picks ?? o.picks.default ?? []
      const ids = list.map((x) => x.id).filter((id) => wanted.includes(id))
      modules = { ...modules, [o.picks.module]: { ...modules[o.picks.module], [o.picks.to]: ids } }
    }
    start = {
      ...start,
      ...(o.locationId ? { locationId: o.locationId } : {}),
      ...(o.npcIds ? { npcIds: [...o.npcIds] } : {}),
      ...(o.description !== undefined ? { protagonist: { ...start.protagonist, description: o.description } } : {}),
      ...(o.opening ? { opening: o.opening } : {}),
      modules,
    }
  }
  if (base.edits) {
    const scenario = options.find((o) => o.scenario && applied.has(o.id))?.id ?? ''
    const { edits, ...rest } = start
    const modules = applyStartEdits(start.modules, edits!.filter((e) => e.option === scenario))
    start = { ...rest, ...(modules ? { modules } : {}) }
  }
  if (extra.numbers) start = setNumbers(start, extra.numbers)
  const opening = extra.opening?.trim()
  return opening ? { ...start, opening } : start
}
