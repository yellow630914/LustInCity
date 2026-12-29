// 世界包的消毒、合併與匯出。
// 消毒只清結構（型別不對的丟掉），不審查內容；唯一的內容檢查是角色年齡（16 章 §1、D19）。

import { BODY_PARTS, cleanBodyParts } from '../core/state'
import { echo } from '../core/text'
import { checkAge } from '../core/validate'
import type { TaskId } from '../prompts/types'
import { TASK_IDS } from '../prompts/types'
import { calendarProblems, dayPartProblems } from './calendar'
import { applyEdits } from './lists'
import { clampScanDepth, DEFAULT_SCAN_DEPTH, SCAN_DEPTH_MAX } from './lore'
import {
  WORLD_PACK_FORMAT,
  WORLD_PACK_VERSION,
  type CalendarDef,
  type CharacterDef,
  type DayPartDef,
  type ListEdit,
  type LocationDef,
  type LocationLink,
  type LoreCategory,
  type LoreEntry,
  type ModuleData,
  type StartEdit,
  type StartNumber,
  type StartOption,
  type StartPicks,
  type TabApp,
  type TabDef,
  type TabLayout,
  type World,
  type WorldPack,
} from './types'

export interface PackProblem {
  where: string
  message: string
}

const CATEGORIES: LoreCategory[] = ['directive', 'setting', 'knowledge', 'rule']

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d)
const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d)
/** 別名：去掉空白項與前後空白（比對時另外正規化，ADR 0009） */
const aliasesOf = (v: unknown): string[] => [...new Set(strArr(v).map((x) => x.trim()).filter(Boolean))]

function sanitizeLore(v: unknown, i: number, problems: PackProblem[]): LoreEntry | null {
  if (!isRecord(v)) {
    problems.push({ where: `lore[${i}]`, message: '不是物件，已略過' })
    return null
  }
  const id = str(v.id)
  if (!id) {
    problems.push({ where: `lore[${i}]`, message: '缺少 id，已略過' })
    return null
  }
  const category = CATEGORIES.includes(v.category as LoreCategory) ? (v.category as LoreCategory) : 'knowledge'
  const tasks = strArr(v.tasks).filter((t): t is TaskId => (TASK_IDS as readonly string[]).includes(t))
  const entry: LoreEntry = {
    id,
    name: str(v.name, id),
    category,
    keys: strArr(v.keys),
    content: str(v.content),
    constant: v.constant === true,
    enabled: v.enabled !== false,
    order: num(v.order, 100),
  }
  if (tasks.length) entry.tasks = tasks
  // 誰知道（02 章 §2.5）：只接受 narrator 與 all；其他值丟掉（當成 all）並回報
  if (v.audience === 'narrator' || v.audience === 'all') entry.audience = v.audience
  else if (v.audience !== undefined && v.audience !== null)
    problems.push({ where: `lore[${i}] ${entry.name}`, message: `audience 只能是 narrator 或 all（寫的是「${echo(v.audience)}」），已略過這個欄位` })
  if (typeof v.sourceEntry === 'number') entry.sourceEntry = v.sourceEntry
  if (typeof v.note === 'string') entry.note = v.note
  return entry
}

/** 連結的交通方式（LocationLink.via）最多幾個字（結構檢查：給人看的短標籤，ADR 0038） */
export const LINK_VIA_MAX = 20

function sanitizeLocation(v: unknown, i: number, problems: PackProblem[]): LocationDef | null {
  if (!isRecord(v) || !str(v.id)) {
    problems.push({ where: `locations[${i}]`, message: '缺少 id，已略過' })
    return null
  }
  const loc: LocationDef = { id: str(v.id), name: str(v.name, str(v.id)), description: str(v.description) }
  const where = `locations[${i}] ${loc.name}`
  const aliases = aliasesOf(v.aliases)
  if (aliases.length) loc.aliases = aliases
  if (typeof v.parentId === 'string') loc.parentId = v.parentId
  // 樓層（ADR 0038）：整數才收（地圖排版用）
  if (v.level !== undefined && v.level !== null) {
    if (Number.isInteger(v.level)) loc.level = v.level as number
    else problems.push({ where, message: `level 要是整數（寫的是「${echo(v.level)}」），已略過這個欄位` })
  }
  const tags = strArr(v.tags)
  if (tags.length) loc.tags = tags
  const actions = strArr(v.actions)
  if (actions.length) loc.actions = actions
  if (str(v.homeOf)) loc.homeOf = str(v.homeOf)
  if (Array.isArray(v.links)) {
    loc.links = v.links
      .filter(isRecord)
      .filter((l) => typeof l.to === 'string')
      .map((l) => {
        // 分鐘：正整數（結構檢查：移動一定讓時間前進，INV-4）。不是正整數時取整、至少 1，並回報
        const raw = num(l.minutes, 10)
        const minutes = Math.max(1, Math.round(raw))
        if (minutes !== raw) problems.push({ where, message: `往「${String(l.to)}」的分鐘數要是正整數（寫的是「${echo(l.minutes)}」），改成 ${minutes}` })
        const link: LocationLink = { to: String(l.to), minutes }
        // 交通方式（ADR 0038）：1–LINK_VIA_MAX 字的字串，否則丟掉並回報
        if (l.via !== undefined && l.via !== null) {
          const via = typeof l.via === 'string' ? l.via.trim() : ''
          if (via && [...via].length <= LINK_VIA_MAX) link.via = via
          else problems.push({ where, message: `往「${link.to}」的交通方式要是 1–${LINK_VIA_MAX} 字（寫的是「${echo(l.via)}」），已略過這個欄位` })
        }
        return link
      })
  }
  return loc
}

/**
 * 地點的上層（ADR 0038）：parentId 指到這個包裡沒有的地點時回報（不丟掉：可能在別的包，和其他參照一樣）；
 * 上層形成環時回報，並丟掉造成環的那一個 parentId（依資料順序，先檢查到的那一個）
 */
function checkParents(locations: LocationDef[], problems: PackProblem[]): void {
  const byId = new Map(locations.map((l) => [l.id, l]))
  for (const loc of locations) {
    if (loc.parentId === undefined) continue
    if (!byId.has(loc.parentId)) {
      problems.push({ where: `locations ${loc.name}`, message: `上層地點「${echo(loc.parentId)}」不在這個世界包裡（仍保留）` })
      continue
    }
    const seen = new Set<string>()
    for (let p = byId.get(loc.parentId); p && !seen.has(p.id); p = p.parentId ? byId.get(p.parentId) : undefined) {
      if (p.id === loc.id) {
        problems.push({ where: `locations ${loc.name}`, message: `上層地點「${echo(loc.parentId)}」繞回自己，已略過這個欄位` })
        delete loc.parentId
        break
      }
      seen.add(p.id)
    }
  }
}

function sanitizeCharacter(v: unknown, i: number, problems: PackProblem[]): CharacterDef | null {
  if (!isRecord(v) || !str(v.id)) {
    problems.push({ where: `characters[${i}]`, message: '缺少 id，已略過' })
    return null
  }
  const age = checkAge(v.age)
  if (!age.ok) {
    problems.push({ where: `characters[${i}] ${str(v.name)}`, message: `${age.reason}，已略過` })
    return null
  }
  const c: CharacterDef = { id: str(v.id), name: str(v.name, str(v.id)), age: v.age as number, description: str(v.description) }
  const aliases = aliasesOf(v.aliases)
  if (aliases.length) c.aliases = aliases
  if (typeof v.locationId === 'string') c.locationId = v.locationId
  if (v.knownOnly === true) c.knownOnly = true
  if (Array.isArray(v.schedule)) {
    const slots = v.schedule.flatMap((x) => {
      if (!isRecord(x) || !str(x.locationId)) return []
      const days = Array.isArray(x.days) ? x.days.filter((d): d is number => Number.isInteger(d)) : []
      const parts = strArr(x.parts)
      return [{ locationId: str(x.locationId), ...(days.length ? { days } : {}), ...(parts.length ? { parts } : {}) }]
    })
    if (slots.length < v.schedule.length) problems.push({ where: `characters[${i}] ${c.name}`, message: `作息有 ${v.schedule.length - slots.length} 段沒寫地點，已略過` })
    if (slots.length) c.schedule = slots
  }
  const tags = strArr(v.tags)
  if (tags.length) c.tags = tags
  return c
}

/** 曆法：結構不對或日期不存在時不採用（世界照樣能玩，只用「第 N 天」） */
function sanitizeCalendar(v: Record<string, unknown>, problems: PackProblem[]): CalendarDef | undefined {
  const def: CalendarDef = { system: v.system === 'custom' ? 'custom' : 'gregorian', start: str(v.start) }
  if (v.system !== 'gregorian' && v.system !== 'custom') problems.push({ where: 'calendar.system', message: '不是 gregorian 或 custom，當成 gregorian' })
  if (Array.isArray(v.weekdays)) def.weekdays = strArr(v.weekdays)
  if (typeof v.startWeekday === 'number' && Number.isFinite(v.startWeekday)) def.startWeekday = v.startWeekday
  if (Array.isArray(v.months)) {
    def.months = v.months.filter(isRecord).map((m) => ({ name: str(m.name), ...(typeof m.days === 'number' ? { days: m.days } : {}) }))
  }
  if (typeof v.format === 'string' && v.format.trim()) def.format = v.format
  const bad = calendarProblems(def)
  if (bad.length) {
    problems.push({ where: 'calendar', message: `${bad.join('；')}，曆法已略過（只用「第 N 天」）` })
    return undefined
  }
  return def
}

/** 一天裡的時段（ADR 0020）：結構不對時不採用（用框架的預設時段） */
function sanitizeDayParts(v: unknown[], problems: PackProblem[]): DayPartDef[] | undefined {
  const parts: DayPartDef[] = v.filter(isRecord).map((p, i) => {
    const start = str(p.start)
    const id = str(p.id, str(p.name, `part${i + 1}`))
    return { id, name: str(p.name, id), start }
  })
  const bad = [...(parts.length < v.length ? ['有不是物件的時段'] : []), ...dayPartProblems(parts)]
  if (bad.length) {
    problems.push({ where: 'dayParts', message: `${bad.join('；')}，時段已略過（用預設的時段）` })
    return undefined
  }
  return parts
}

/** JSON 的深拷貝（模組資料原樣保留，但不和輸入共用物件）；不是 JSON 能表示的值（循環參照、BigInt）回傳 undefined */
function jsonClone<T>(v: T): T | undefined {
  try {
    const s = JSON.stringify(v)
    return s === undefined ? undefined : (JSON.parse(s) as T)
  } catch {
    return undefined
  }
}

/**
 * 模組資料（ADR 0030）：每個值要是 JSON 物件（不是陣列、不是 null）才保留（深拷貝）；不是的丟掉並記一個問題（where：「<where>.<模組 id>」）。
 * 內容不檢查格式（格式是模組的事，GameModule.checkData）。v 不是物件時回傳 undefined（有寫卻不是物件時記一個問題）
 */
function sanitizeModuleData(v: unknown, where: string, problems: PackProblem[]): ModuleData | undefined {
  if (v === undefined || v === null) return undefined
  if (!isRecord(v)) {
    problems.push({ where, message: '模組資料要是「模組 id → 物件」，已略過' })
    return undefined
  }
  const out: ModuleData = {}
  for (const [id, data] of Object.entries(v)) {
    const copy = isRecord(data) ? jsonClone(data) : undefined
    if (copy && isRecord(copy)) out[id] = copy
    else problems.push({ where: `${where}.${id}`, message: '模組資料要是物件，已略過' })
  }
  return out
}

/** 清單的單筆修改（ADR 0072）：說不清楚改哪一筆的丟掉並記問題；同一筆寫了兩次時用後面的。內容不檢查（格式是模組的事） */
function sanitizeEdits(v: unknown, problems: PackProblem[]): ListEdit[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) {
    problems.push({ where: 'edits', message: '單筆的修改要是陣列，已略過' })
    return []
  }
  const out = new Map<string, ListEdit>()
  v.forEach((raw, i) => {
    const e = isRecord(raw) ? raw : {}
    const path = strArr(e.path)
    const item = e.item === null ? null : isRecord(e.item) ? jsonClone(e.item) : undefined
    if (!str(e.module) || !path.length || path.length !== (e.path as unknown[]).length || !str(e.key) || !str(e.of) || item === undefined)
      return void problems.push({ where: `edits[${i}]`, message: '要有 module、path、key、of 與 item，已略過' })
    const edit: ListEdit = { module: str(e.module), path, key: str(e.key), of: str(e.of), item }
    out.set(JSON.stringify([edit.module, path, edit.of]), edit)
  })
  return [...out.values()]
}

/** 開局資料的單筆修改（ADR 0086）：欄位不齊的略過，同一筆留最後一個 */
function sanitizeStartEdits(v: unknown, problems: PackProblem[]): StartEdit[] {
  const out = new Map<string, StartEdit>()
  for (const [i, raw] of (Array.isArray(v) ? v : []).entries()) {
    const e = isRecord(raw) ? raw : {}
    const item = e.item === null ? null : isRecord(e.item) ? jsonClone(e.item) : undefined
    if (!str(e.world) || typeof e.option !== 'string' || !str(e.module) || !str(e.list) || !str(e.id) || item === undefined) {
      problems.push({ where: `startEdits[${i}]`, message: '要有 world、option、module、list、id 與 item，已略過' })
      continue
    }
    const edit: StartEdit = { world: str(e.world), option: e.option, module: str(e.module), list: str(e.list), id: str(e.id), item }
    out.set(JSON.stringify([edit.world, edit.option, edit.module, edit.list, edit.id]), edit)
  }
  return [...out.values()]
}

/** 分頁的「放進裝置」（TabDef.app；ADR 0052）：要有 on；其他欄位型別不對的拿掉。不合格時 undefined。kernel 也用它（World 字面值沒經過清理） */
export function tabAppOf(v: unknown): TabApp | undefined {
  const on = isRecord(v) ? str(v.on).trim() : ''
  if (!isRecord(v) || !on) return undefined
  const out: TabApp = { on }
  for (const k of ['title', 'icon', 'group'] as const) if (str(v[k]).trim()) out[k] = str(v[k]).trim()
  if (typeof v.accent === 'string' && /^#[0-9a-f]{6}$/i.test(v.accent)) out.accent = v.accent
  if (typeof v.order === 'number' && Number.isFinite(v.order)) out.order = v.order
  return out
}

/**
 * 分頁設定（ADR 0035）：defs 每筆要有非空白的字串 id 與 title（icon 是字串、order 是有限數字、layout 是 'apps' 或 'device'、app 有 on 才留），assign 的值要是非空白字串；
 * 不合格的丟掉並記問題（where：tabs、tabs.defs、tabs.defs[i]、tabs.defs[i].app、tabs.assign、tabs.assign.<鍵>）。同一個包裡同 id 的定義逐欄合併（後面有寫的欄位取代前面的，位置照第一次出現；和合併一樣）。
 * 指到的分頁、群組、面板存不存在要等模組載入才知道（Kernel.dataProblems；指到沒載入的模組的略過）
 */
function sanitizeTabs(v: unknown, problems: PackProblem[]): TabLayout | undefined {
  if (v === undefined) return undefined
  if (!isRecord(v)) {
    problems.push({ where: 'tabs', message: '分頁設定要是物件，已略過' })
    return undefined
  }
  const out: TabLayout = {}
  if (v.defs !== undefined) {
    if (!Array.isArray(v.defs)) problems.push({ where: 'tabs.defs', message: '分頁的定義要是陣列，已略過' })
    else {
      const defs: TabDef[] = []
      v.defs.forEach((d, i) => {
        const id = isRecord(d) ? str(d.id).trim() : ''
        const title = isRecord(d) ? str(d.title).trim() : ''
        if (!isRecord(d) || !id || !title) {
          problems.push({ where: `tabs.defs[${i}]`, message: '分頁要有 id 與名稱，已略過' })
          return
        }
        const def: TabDef = { id, title }
        if (typeof d.icon === 'string' && d.icon.trim()) def.icon = d.icon.trim()
        if (typeof d.order === 'number' && Number.isFinite(d.order)) def.order = d.order
        // 版面（ADR 0044 §4、ADR 0052）：只認 apps 與 device，其他值拿掉（不記問題：當成沒寫）
        if (d.layout === 'apps' || d.layout === 'device') def.layout = d.layout
        if (d.app !== undefined) {
          const app = tabAppOf(d.app)
          if (app) def.app = app
          else problems.push({ where: `tabs.defs[${i}].app`, message: '放進裝置的設定要有 on（裝置的分頁 id），已略過' })
        }
        const at = defs.findIndex((x) => x.id === id)
        if (at >= 0) defs[at] = { ...defs[at]!, ...def }
        else defs.push(def)
      })
      out.defs = defs
    }
  }
  if (v.assign !== undefined) {
    if (!isRecord(v.assign)) problems.push({ where: 'tabs.assign', message: '分頁的指定要是「群組或面板 id → 分頁 id」，已略過' })
    else {
      const assign: Record<string, string> = {}
      for (const [k, t] of Object.entries(v.assign)) {
        if (typeof t === 'string' && t.trim() && k.trim()) assign[k.trim()] = t.trim()
        else problems.push({ where: `tabs.assign.${k}`, message: '要放的分頁 id 要是文字，已略過' })
      }
      out.assign = assign
    }
  }
  return out
}

/** 世界資料裡可以挑的清單（StartPicks）：每筆是有 id、name 的物件；不是清單時 undefined，格式不對的那一筆略過 */
export function pickable(modules: ModuleData | undefined, p: StartPicks): ({ id: string; name: string } & Record<string, unknown>)[] | undefined {
  const list = modules?.[p.module]?.[p.from]
  if (!Array.isArray(list)) return undefined
  return list.filter((x): x is { id: string; name: string } => isRecord(x) && typeof x.id === 'string' && !!x.id && typeof x.name === 'string').filter((x) => !p.where || (x as Record<string, unknown>)[p.where] === true)
}

/**
 * 開局的勾選項目（ADR 0049 §6）：id、名稱必填，id 不重複，needs 要是排在前面的項目；不合格的略過並記問題。
 * picks 的欄位不全時拿掉 picks；清單不在這個包裡（可能在別的包）或預設的 id 不在清單上時只記問題，開局時略過。
 * scenario 沒有 pitch 時拿掉 scenario（當成一般的勾選項目）；includes 只留排在前面、不是劇本的（ADR 0057）
 */
function sanitizeStartOptions(v: unknown, modules: ModuleData | undefined, problems: PackProblem[]): StartOption[] | undefined {
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v)) {
    problems.push({ where: 'start.options', message: '開局的項目要是陣列，已略過' })
    return undefined
  }
  const out: StartOption[] = []
  v.forEach((o, i) => {
    const where = `start.options[${i}]`
    const id = isRecord(o) ? str(o.id).trim() : ''
    const label = isRecord(o) ? str(o.label).trim() : ''
    if (!isRecord(o) || !id || !label) return void problems.push({ where, message: '要有 id 與名稱，已略過' })
    if (out.some((x) => x.id === id)) return void problems.push({ where, message: `id「${echo(id)}」重複，已略過` })
    const needs = str(o.needs).trim()
    if (needs && !out.some((x) => x.id === needs)) return void problems.push({ where, message: `前提「${echo(needs)}」不是排在前面的項目，已略過` })
    const def: StartOption = { id, label }
    if (str(o.hint).trim()) def.hint = str(o.hint).trim()
    if (needs) def.needs = needs
    if (typeof o.description === 'string') def.description = o.description
    if (str(o.locationId).trim()) def.locationId = str(o.locationId).trim()
    if (Array.isArray(o.npcIds)) def.npcIds = strArr(o.npcIds)
    const data = sanitizeModuleData(o.modules, `${where}.modules`, problems)
    if (data) def.modules = data
    if (o.picks !== undefined && o.picks !== null) {
      const p = isRecord(o.picks) ? o.picks : {}
      const [module, from, to, title] = [p.module, p.from, p.to, p.title].map((x) => str(x).trim()) as [string, string, string, string]
      if (!module || !from || !to || !title) problems.push({ where: `${where}.picks`, message: '要有 module、from、to、title，已略過' })
      else {
        const picks: StartPicks = { module, from, to, title, ...(str(p.where).trim() ? { where: str(p.where).trim() } : {}), ...(Array.isArray(p.default) ? { default: strArr(p.default) } : {}) }
        const list = pickable(modules, picks)
        if (!list) problems.push({ where: `${where}.picks`, message: `這個世界包裡沒有清單「${echo(`${module}.${from}`)}」（仍保留）` })
        else for (const x of picks.default ?? []) if (!list.some((y) => y.id === x)) problems.push({ where: `${where}.picks`, message: `預設的「${echo(x)}」不在清單上，開局時略過` })
        def.picks = picks
      }
    }
    if (o.scenario !== undefined && o.scenario !== null) {
      const pitch = isRecord(o.scenario) ? str(o.scenario.pitch).trim() : ''
      if (pitch) def.scenario = { pitch }
      else problems.push({ where: `${where}.scenario`, message: '劇本要有 pitch（卡片上的話），已略過這個欄位' })
    }
    if (o.includes !== undefined && o.includes !== null) {
      const wanted = strArr(o.includes)
      if (!Array.isArray(o.includes) || wanted.length < o.includes.length) problems.push({ where: `${where}.includes`, message: '連帶勾選的要是項目 id 的清單，不是的已略過' })
      const includes = [...new Set(wanted)].filter((x) => {
        if (out.some((y) => y.id === x && !y.scenario)) return true
        problems.push({ where: `${where}.includes`, message: `連帶勾選的「${echo(x)}」不是排在前面的勾選項目，已略過` })
        return false
      })
      if (includes.length) def.includes = includes
    }
    if (str(o.opening).trim()) def.opening = str(o.opening).trim()
    if (str(o.group).trim()) def.group = str(o.group).trim()
    if (Array.isArray(o.pronouns)) def.pronouns = strArr(o.pronouns)
    if (isRecord(o.variants)) {
      for (const [key, raw] of Object.entries(o.variants)) {
        if (!out.some((y) => y.id === key)) problems.push({ where: `${where}.variants`, message: `「${echo(key)}」不是排在前面的項目，已略過` })
        else {
          const extra = sanitizeModuleData(raw, `${where}.variants.${key}`, problems)
          if (extra) def.variants = { ...def.variants, [key]: extra }
        }
      }
    }
    out.push(def)
  })
  return out.length ? out : undefined
}

/** 開局可以改的數字（ADR 0057）：欄位齊全、id 不重複、範圍是有限數字而且 min ≤ max，不合格的略過並記問題；一般開局裡沒有那一筆時只記問題（項目疊上去之後可能有） */
function sanitizeStartNumbers(v: unknown, modules: ModuleData | undefined, problems: PackProblem[]): StartNumber[] | undefined {
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v)) {
    problems.push({ where: 'start.numbers', message: '開局的數字要是陣列，已略過' })
    return undefined
  }
  const out: StartNumber[] = []
  v.forEach((n, i) => {
    const where = `start.numbers[${i}]`
    const r = isRecord(n) ? n : {}
    const [id, label, module, list, item, key] = [r.id, r.label, r.module, r.list, r.item, r.key].map((x) => str(x).trim()) as [string, string, string, string, string, string]
    const [min, max] = [num(r.min, NaN), num(r.max, NaN)]
    if (!id || !label || !module || !list || !item || !key || !(min <= max)) return void problems.push({ where, message: '要有 id、label、module、list、item、key 與範圍（min、max），已略過' })
    if (out.some((x) => x.id === id)) return void problems.push({ where, message: `id「${echo(id)}」重複，已略過` })
    const def: StartNumber = { id, label, module, list, item, key, min, max }
    if (!startEntry(modules, def)) problems.push({ where, message: `一般開局裡沒有「${echo(`${module}.${list}`)}」的「${echo(item)}」（仍保留）` })
    out.push(def)
  })
  return out.length ? out : undefined
}

/** StartNumber 指的那一筆；沒有時 undefined */
export function startEntry(modules: ModuleData | undefined, n: StartNumber): Record<string, unknown> | undefined {
  const list = modules?.[n.module]?.[n.list]
  return Array.isArray(list) ? list.find((x): x is Record<string, unknown> => isRecord(x) && x.id === n.item) : undefined
}

/** 把任意 JSON 清成世界包。回傳清過的包與問題清單（給世界編輯器顯示）。 */
export function sanitizeWorldPack(raw: unknown): { pack: WorldPack; problems: PackProblem[] } {
  const problems: PackProblem[] = []
  const r = isRecord(raw) ? raw : {}
  if (r.format !== WORLD_PACK_FORMAT) problems.push({ where: 'format', message: `不是 ${WORLD_PACK_FORMAT} 格式，仍嘗試讀取` })
  const meta = isRecord(r.meta) ? r.meta : {}
  const pack: WorldPack = {
    format: WORLD_PACK_FORMAT,
    version: num(r.version, WORLD_PACK_VERSION),
    kind: r.kind === 'base' ? 'base' : 'addon',
    meta: {
      id: str(meta.id, 'unnamed'),
      name: str(meta.name, '未命名世界'),
      city: str(meta.city),
      era: str(meta.era),
      description: str(meta.description),
    },
    setting: str(r.setting),
    lore: (Array.isArray(r.lore) ? r.lore : []).map((v, i) => sanitizeLore(v, i, problems)).filter((x): x is LoreEntry => !!x),
    locations: (Array.isArray(r.locations) ? r.locations : [])
      .map((v, i) => sanitizeLocation(v, i, problems))
      .filter((x): x is LocationDef => !!x),
    characters: (Array.isArray(r.characters) ? r.characters : [])
      .map((v, i) => sanitizeCharacter(v, i, problems))
      .filter((x): x is CharacterDef => !!x),
  }
  checkParents(pack.locations, problems)
  const dropped = strArr(r.removeCharacters).map((id) => id.trim()).filter(Boolean)
  if (dropped.length) pack.removeCharacters = [...new Set(dropped)]
  if (typeof meta.author === 'string') pack.meta.author = meta.author
  if (typeof r.scanDepth === 'number') {
    pack.scanDepth = clampScanDepth(r.scanDepth)
    if (pack.scanDepth !== r.scanDepth) problems.push({ where: 'scanDepth', message: `掃描深度要是 0–${SCAN_DEPTH_MAX} 的整數，改成 ${pack.scanDepth}` })
  }
  if (isRecord(r.nameMap)) {
    pack.nameMap = Object.fromEntries(Object.entries(r.nameMap).filter(([, v]) => typeof v === 'string')) as Record<string, string>
  }
  if (isRecord(r.calendar)) {
    const cal = sanitizeCalendar(r.calendar, problems)
    if (cal) pack.calendar = cal
  }
  if (Array.isArray(r.dayParts)) {
    const parts = sanitizeDayParts(r.dayParts, problems)
    if (parts) pack.dayParts = parts
  }
  const modules = sanitizeModuleData(r.modules, 'modules', problems)
  if (modules) pack.modules = modules
  const edits = sanitizeEdits(r.edits, problems)
  if (edits.length) pack.edits = edits
  const startEdits = sanitizeStartEdits(r.startEdits, problems)
  if (startEdits.length) pack.startEdits = startEdits
  const tabs = sanitizeTabs(r.tabs, problems)
  if (tabs) pack.tabs = tabs
  if (isRecord(r.start) && isRecord(r.start.protagonist)) {
    const p = r.start.protagonist
    const age = checkAge(p.age)
    if (!age.ok) problems.push({ where: 'start.protagonist', message: `${age.reason}，開局設定已略過` })
    else {
      pack.start = {
        locationId: str(r.start.locationId),
        time: num(r.start.time, 8 * 60),
        protagonist: { name: str(p.name, '你'), age: p.age as number, pronouns: str(p.pronouns, '她'), description: str(p.description) },
        npcIds: strArr(r.start.npcIds),
      }
      if (isRecord(p.parts)) {
        pack.start.protagonist.parts = cleanBodyParts(p.parts)
        for (const k of Object.keys(p.parts)) if (!BODY_PARTS.some((d) => d.id === k)) problems.push({ where: 'start.protagonist.parts', message: `沒有這個部位：「${echo(k)}」，已略過` })
      }
      const startModules = sanitizeModuleData(r.start.modules, 'start.modules', problems)
      if (startModules) pack.start.modules = startModules
      const options = sanitizeStartOptions(r.start.options, pack.modules, problems)
      if (options) pack.start.options = options
      if (str(r.start.opening).trim()) pack.start.opening = str(r.start.opening).trim()
      const numbers = sanitizeStartNumbers(r.start.numbers, startModules, problems)
      if (numbers) pack.start.numbers = numbers
    }
  }
  return { pack, problems }
}

/** 陣列的每個元素都是有字串 id 的物件（空陣列也算） */
const idList = (v: unknown): v is { id: string }[] => Array.isArray(v) && v.every((x) => isRecord(x) && typeof x.id === 'string')

/**
 * 合併兩份模組資料（ADR 0030）：回傳新物件，不改輸入。對 b 的每個模組 id：a 沒有 → 用 b 的；兩邊都有 → 逐鍵：
 * - 兩邊都是陣列、而且兩邊的每個元素都是有字串 id 的物件 → 依 id 合併：a 的順序，同 id 由 b 的整筆取代，b 新的 id 依序接在後面
 *   （空陣列也算這一種：後面的包寫 [] 等於沒有要加的）；
 * - 兩邊都是物件（不是陣列）→ 淺合併 { ...a[k], ...b[k] }；
 * - 其他 → b 的值。
 * 結果裡的物件都是深拷貝（JSON），不和輸入共用。
 */
export function mergeModuleData(a: ModuleData, b: ModuleData): ModuleData {
  const out: ModuleData = jsonClone(a) ?? {}
  for (const [id, raw] of Object.entries(b)) {
    const data = jsonClone(raw)
    if (!isRecord(data)) continue
    const prev = out[id]
    if (!isRecord(prev)) {
      out[id] = data
      continue
    }
    const merged: Record<string, unknown> = { ...prev }
    for (const [k, bv] of Object.entries(data)) {
      const av = prev[k]
      if (idList(av) && idList(bv)) {
        const list = [...av]
        for (const item of bv) {
          const i = list.findIndex((x) => x.id === item.id)
          if (i >= 0) list[i] = item
          else list.push(item)
        }
        merged[k] = list
      } else if (isRecord(av) && isRecord(bv)) merged[k] = { ...av, ...bv }
      else merged[k] = bv
    }
    out[id] = merged
  }
  return out
}

/**
 * 合併分頁設定（ADR 0035）：依序疊加，回傳新物件、不改輸入。defs 依 id：同 id 逐欄覆蓋（後面有寫的欄位取代前面的；
 * 位置照第一次出現），新的接在後面；assign 逐鍵取代。kernel 再用同樣的規則把結果疊在模組宣告的分頁上
 */
export function mergeTabLayouts(layouts: readonly (TabLayout | undefined)[]): { defs: TabDef[]; assign: Record<string, string> } {
  const defs: TabDef[] = []
  const assign: Record<string, string> = {}
  for (const l of layouts) {
    for (const d of l?.defs ?? []) {
      const at = defs.findIndex((x) => x.id === d.id)
      if (at >= 0) defs[at] = { ...defs[at]!, ...d }
      else defs.push({ ...d })
    }
    Object.assign(assign, l?.assign ?? {})
  }
  return { defs, assign }
}

function byId<T extends { id: string }>(lists: T[][]): Record<string, T> {
  const out: Record<string, T> = {}
  for (const list of lists) for (const item of list) out[item.id] = item
  return out
}

/** 人物依序疊加：同 id 由後面的包取代；每個包加完自己的之後，拿掉它寫的 removeCharacters（ADR 0046 §6） */
function mergeCharacters(packs: WorldPack[]): Record<string, CharacterDef> {
  const out: Record<string, CharacterDef> = {}
  for (const p of packs) {
    for (const c of p.characters) out[c.id] = c
    for (const id of p.removeCharacters ?? []) delete out[id]
  }
  return out
}

/**
 * 依序疊加世界包：後面的包以 id 覆蓋前面的同名條目、地點與角色；removeCharacters 拿掉人物。
 * meta、setting、start（含開局的模組初始值 start.modules）、calendar、dayParts、scanDepth 取最後一個 base 包的值（沒有 base 包時取第一個包）。
 * 模組資料（modules）是所有包依序合併（mergeModuleData，從 {} 開始；ADR 0030），每個包併完再套它的單筆修改（edits；ADR 0072）；
 * 分頁設定（tabs）也是依序合併（mergeTabLayouts；ADR 0035）。
 */
export function mergePacks(packs: WorldPack[]): World {
  if (!packs.length) throw new Error('至少需要一個世界包')
  const bases = packs.filter((p) => p.kind === 'base')
  const base = bases.at(-1) ?? packs[0]!
  const startEdits = packs.flatMap((p) => p.startEdits ?? []).filter((e) => e.world === base.meta.id)
  const lore = Object.values(byId(packs.map((p) => p.lore))).sort((a, b) => a.order - b.order)
  return {
    meta: base.meta,
    setting: base.setting,
    lore,
    locations: byId(packs.map((p) => p.locations)),
    characters: mergeCharacters(packs),
    start: base.start && startEdits.length ? { ...base.start, edits: startEdits } : base.start,
    ...(base.calendar ? { calendar: base.calendar } : {}),
    ...(base.dayParts ? { dayParts: base.dayParts } : {}),
    scanDepth: base.scanDepth ?? DEFAULT_SCAN_DEPTH,
    modules: packs.reduce<ModuleData>((acc, p) => applyEdits(mergeModuleData(acc, p.modules ?? {}), p.edits), {}),
    tabs: mergeTabLayouts(packs.map((p) => p.tabs)),
  }
}

/** 匯出一個世界包（給分享或備份）。 */
export function exportWorldPack(pack: WorldPack): string {
  return JSON.stringify(pack, null, 2)
}

/** 依地名替換表改寫文字（D14）。長的詞先換，避免「上海市」被換成「滬海市市」。 */
export function applyNameMap(text: string, map: Record<string, string> | undefined): string {
  if (!map) return text
  const keys = Object.keys(map).sort((a, b) => b.length - a.length)
  let out = text
  for (const k of keys) if (k) out = out.split(k).join(map[k]!)
  return out
}
