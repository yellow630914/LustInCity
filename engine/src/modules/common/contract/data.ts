// contract 的世界資料（world.modules.contract）與開局（world.start.modules.contract）：解析與檢查。
// 缺的欄位用預設（沒有資料時沒有範本，什麼邀約都送不出去）；格式錯的項目讀取時略過，只在 checkData 回報（不信任資料）。
// 預設不寫世界觀名詞。

import type { World } from '../../../kernel'
import { clipText } from '../../../kernel'
import { CLAUSE_TYPES, CONTRACT_ID, REQUIRED_PARAMS, type Amount, type ClauseDef, type ClauseType, type ContractData, type ContractDesk, type ContractStart, type ContractTemplate, type TriggerDef } from './types'

export const DEFAULT_READ_MINUTES = 20
export const DEFAULT_OFFER_DAYS = 3
export const OFFER_DAYS_MAX = 30
export const READ_MINUTES_MAX = 24 * 60
/** 同一個地點一次最多幾個「要合約」的按鈕（動作 id 要事先登錄；安全網） */
export const DESK_SLOTS = 8
export const TEXT_MAX = 600
export const NAME_MAX = 60

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const posInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1

/** 一個數，或兩個數的範圍；不是時 undefined */
export function parseAmount(v: unknown): Amount | undefined {
  if (finite(v)) return v
  if (Array.isArray(v) && v.length === 2 && finite(v[0]) && finite(v[1])) return [v[0], v[1]]
  return undefined
}

/** 幾天後發作：≥ 1 的整數，或兩個整數的範圍（前小後大） */
function parseDays(v: unknown): Amount | undefined {
  if (posInt(v)) return v
  if (Array.isArray(v) && v.length === 2 && posInt(v[0]) && posInt(v[1]) && v[0] <= v[1]) return [v[0], v[1]]
  return undefined
}

/** 所有 {名稱} 與 {名稱%} 的名稱 */
export function placeholders(text: string): string[] {
  return [...text.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)%?\}/g)].map((m) => m[1]!)
}

const isType = (v: unknown): v is ClauseType => (CLAUSE_TYPES as readonly unknown[]).includes(v)

function parseTrigger(raw: unknown): TriggerDef | undefined {
  if (!isObj(raw)) return undefined
  const afterDays = parseDays(raw.afterDays)
  const text = str(raw.text)
  if (!afterDays || !text) return undefined
  return { afterDays, text: clipText(text, TEXT_MAX), ...(finite(raw.stress) && raw.stress !== 0 ? { stress: raw.stress } : {}) }
}

function parseClause(raw: unknown): ClauseDef | null {
  if (!isObj(raw)) return null
  const number = str(raw.number)
  const text = str(raw.text)
  if (!number || !text) return null
  const params: Record<string, Amount> = {}
  if (isObj(raw.params)) for (const [k, v] of Object.entries(raw.params)) {
    const a = parseAmount(v)
    if (a !== undefined) params[k] = a
  }
  // 類型要的參數不齊：當成敘事條款，不讓引擎拿到缺的數字。不認得的類型照留（別的模組看得到，例：帳號歸誰）
  const type = !isType(raw.type) ? str(raw.type) || undefined : REQUIRED_PARAMS[raw.type].every((p) => p in params) ? raw.type : undefined
  const hidden = raw.hidden === true ? true : finite(raw.hidden) && raw.hidden >= 0 && raw.hidden <= 100 ? raw.hidden : undefined
  const trigger = parseTrigger(raw.trigger)
  return { number, text: clipText(text, TEXT_MAX), ...(type ? { type } : {}), ...(Object.keys(params).length ? { params } : {}), ...(hidden !== undefined ? { hidden } : {}), ...(trigger ? { trigger } : {}) }
}

function parseTemplate(raw: unknown): ContractTemplate | null {
  if (!isObj(raw)) return null
  const id = str(raw.id)
  const kind = str(raw.kind)
  const title = str(raw.title)
  if (!id || !kind || !title) return null
  const clauses: ClauseDef[] = []
  for (const c of Array.isArray(raw.clauses) ? raw.clauses : []) {
    const def = parseClause(c)
    if (def && !clauses.some((x) => x.number === def.number)) clauses.push(def)
  }
  return {
    id,
    kind: clipText(kind, NAME_MAX),
    title: clipText(title, NAME_MAX),
    ...(posInt(raw.readMinutes) ? { readMinutes: Math.min(raw.readMinutes, READ_MINUTES_MAX) } : {}),
    ...(posInt(raw.days) ? { days: Math.min(raw.days, OFFER_DAYS_MAX) } : {}),
    clauses,
    ...(Array.isArray(raw.grants) && raw.grants.some((x) => str(x)) ? { grants: raw.grants.map(str).filter(Boolean) } : {}),
  }
}

/** 櫃台（缺欄位、範本不存在的略過） */
function parseDesk(raw: unknown, templates: ContractTemplate[]): ContractDesk | null {
  if (!isObj(raw)) return null
  const place = str(raw.place)
  const template = str(raw.template)
  const label = str(raw.label)
  const party = str(raw.party)
  if (!place || !label || !party || !templates.some((t) => t.id === template)) return null
  const opt = (k: string) => (str(raw[k]) ? { [k]: clipText(str(raw[k]), NAME_MAX) } : {})
  return { place, template, label: clipText(label, NAME_MAX), party: clipText(party, NAME_MAX), ...opt('partyName'), ...opt('subject') }
}

export function parseContractData(raw: unknown): ContractData {
  const templates: ContractTemplate[] = []
  for (const x of isObj(raw) && Array.isArray(raw.templates) ? raw.templates : []) {
    const t = parseTemplate(x)
    if (t && !templates.some((y) => y.id === t.id)) templates.push(t)
  }
  const desks: ContractDesk[] = []
  for (const x of isObj(raw) && Array.isArray(raw.desks) ? raw.desks : []) {
    const d = parseDesk(x, templates)
    if (d) desks.push(d)
  }
  return { templates, ...(desks.length ? { desks } : {}) }
}

const isTermDays = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1

/** 開局的合約（格式不對、範本不存在、id 重複的略過） */
export function parseContractStart(raw: unknown, templates: ContractTemplate[]): ContractStart {
  const out: ContractStart['contracts'] = []
  for (const x of isObj(raw) && Array.isArray(raw.contracts) ? raw.contracts : []) {
    if (!isObj(x)) continue
    const id = str(x.id)
    const template = str(x.template)
    const party = str(x.party)
    if (!id || !party || !templates.some((t) => t.id === template) || out.some((c) => c.id === id)) continue
    const opt = (k: string) => (str(x[k]) ? { [k]: clipText(str(x[k]), NAME_MAX) } : {})
    const term = isTermDays(x.termDays) ? { termDays: x.termDays } : {}
    out.push({ id, template, party: clipText(party, NAME_MAX), ...opt('partyName'), ...opt('subject'), ...opt('position'), ...opt('positionTitle'), ...term })
  }
  return { contracts: out }
}

// World 載入後不變，可以快取
const cache = new WeakMap<World, ContractData>()
export function dataOf(world: World): ContractData {
  let d = cache.get(world)
  if (!d) {
    d = parseContractData(world.modules?.[CONTRACT_ID])
    cache.set(world, d)
  }
  return d
}

export const startOf = (world: World): ContractStart => parseContractStart(world.start?.modules?.[CONTRACT_ID], dataOf(world).templates)
export const templateOf = (world: World, id: unknown): ContractTemplate | undefined => (typeof id === 'string' ? dataOf(world).templates.find((t) => t.id === id) : undefined)

// ---- 資料的問題（給人看的句子；checkData） ----

function clauseProblems(tid: string, raw: unknown, i: number, seen: Set<string>): string[] {
  const out: string[] = []
  if (!isObj(raw)) return [`合約範本 ${tid} 的第 ${i + 1} 條不是物件`]
  const number = str(raw.number)
  const where = `合約範本 ${tid} 的第 ${number || i + 1} 條`
  if (!number) out.push(`${where}沒有編號`)
  else if (seen.has(number)) out.push(`合約範本 ${tid} 的條款編號 ${number} 重複`)
  seen.add(number)
  const text = str(raw.text)
  if (!text) out.push(`${where}沒有條文`)
  const params = isObj(raw.params) ? raw.params : {}
  for (const [k, v] of Object.entries(params)) if (parseAmount(v) === undefined) out.push(`${where}的參數 ${k} 要是數字或兩個數字的範圍`)
  for (const name of placeholders(text)) if (!(name in params)) out.push(`${where}的條文用了 {${name}}，但沒有這個參數`)
  if (raw.type !== undefined && typeof raw.type === 'string' && isType(raw.type))
    for (const p of REQUIRED_PARAMS[raw.type]) if (!(p in params)) out.push(`${where}是「${raw.type}」條款，缺參數 ${p}`)
  if (raw.hidden !== undefined && !(typeof raw.hidden === 'boolean' || (finite(raw.hidden) && raw.hidden >= 0 && raw.hidden <= 100))) out.push(`${where}的 hidden 要是布林或 0–100 的數字`)
  if (raw.trigger !== undefined) {
    if (!isObj(raw.trigger)) out.push(`${where}的 trigger 要是物件`)
    else {
      if (parseDays(raw.trigger.afterDays) === undefined) out.push(`${where}的 trigger.afterDays 要是 ≥ 1 的整數，或兩個整數的範圍`)
      if (!str(raw.trigger.text)) out.push(`${where}的 trigger 沒有 text`)
    }
  }
  return out
}

export function contractDataProblems(world: World): string[] {
  const out: string[] = []
  const raw = world.modules?.[CONTRACT_ID]
  const ids = new Set<string>()
  if (raw !== undefined) {
    if (!isObj(raw) || !Array.isArray(raw.templates)) out.push('合約資料的 templates 要是陣列')
    else
      raw.templates.forEach((t, i) => {
        if (!isObj(t)) return void out.push(`合約範本第 ${i + 1} 項不是物件`)
        const id = str(t.id)
        if (!id) out.push(`合約範本第 ${i + 1} 項沒有 id`)
        else if (ids.has(id)) out.push(`合約範本 id ${id} 重複`)
        ids.add(id)
        const tid = id || `第 ${i + 1} 項`
        if (!str(t.kind)) out.push(`合約範本 ${tid} 沒有 kind`)
        if (!str(t.title)) out.push(`合約範本 ${tid} 沒有 title`)
        if (t.readMinutes !== undefined && !posInt(t.readMinutes)) out.push(`合約範本 ${tid} 的 readMinutes 要是正整數`)
        if (t.days !== undefined && !posInt(t.days)) out.push(`合約範本 ${tid} 的 days 要是正整數`)
        if (t.grants !== undefined) {
          if (!Array.isArray(t.grants) || t.grants.some((x) => !str(x))) out.push(`合約範本 ${tid} 的 grants 要是物品 id 的清單`)
          else if (t.grants.length && str(t.kind) === 'lease') out.push(`合約範本 ${tid} 是租約，卡由住處的資料發；又寫了 grants 會發兩張`)
        }
        const seen = new Set<string>()
        if (!Array.isArray(t.clauses)) out.push(`合約範本 ${tid} 的 clauses 要是陣列`)
        else t.clauses.forEach((c, j) => out.push(...clauseProblems(tid, c, j, seen)))
      })
  }
  if (isObj(raw) && raw.desks !== undefined) {
    if (!Array.isArray(raw.desks)) out.push('合約資料的 desks 要是陣列')
    else {
      const perPlace = new Map<string, number>()
      raw.desks.forEach((d, i) => {
        if (!isObj(d)) return void out.push(`合約櫃台第 ${i + 1} 項不是物件`)
        const where = `合約櫃台第 ${i + 1} 項`
        const place = str(d.place)
        if (!place || !world.locations[place]) out.push(`${where}的地點 ${place || '（沒寫）'} 不是世界裡的地點`)
        else perPlace.set(place, (perPlace.get(place) ?? 0) + 1)
        if (!ids.has(str(d.template))) out.push(`${where}的範本 ${str(d.template) || '（沒寫）'} 不存在`)
        if (!str(d.label)) out.push(`${where}沒有 label`)
        if (!str(d.party)) out.push(`${where}沒有 party`)
      })
      for (const [place, n] of perPlace) if (n > DESK_SLOTS) out.push(`地點 ${place} 的合約櫃台超過 ${DESK_SLOTS} 張，多的不會有按鈕`)
    }
  }
  const start = world.start?.modules?.[CONTRACT_ID]
  if (start !== undefined) {
    if (!isObj(start) || !Array.isArray(start.contracts)) out.push('開局合約的 contracts 要是陣列')
    else {
      const have = new Set<string>()
      start.contracts.forEach((c, i) => {
        if (!isObj(c)) return void out.push(`開局合約第 ${i + 1} 項不是物件`)
        const id = str(c.id)
        if (!id) out.push(`開局合約第 ${i + 1} 項沒有 id`)
        else if (have.has(id)) out.push(`開局合約 id ${id} 重複`)
        have.add(id)
        if (!ids.has(str(c.template))) out.push(`開局合約 ${id || i + 1} 的範本 ${str(c.template) || '（沒寫）'} 不存在`)
        if (!str(c.party)) out.push(`開局合約 ${id || i + 1} 沒有 party`)
        if (c.termDays !== undefined && !isTermDays(c.termDays)) out.push(`開局合約 ${id || i + 1} 的 termDays 要是 ≥ 1 的整數`)
      })
    }
  }
  return out
}
