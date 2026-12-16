// L3 實體的辨識與結構檢查（01 章 §3.3、03 章 §4.1；ADR 0009）。
//
// 各模組用 GameModule.entities 登記自己擁有的實體種類（人物、地點；之後的店家、組織……），kernel 把它們組成
// ModuleContext.entities：
// - find：依 id、名字或別名找實體。id 優先；名字與別名先正規化再比對（簡繁、全形、空白；world/names.ts）。
// - check：新建前的結構檢查。名字、別名、schema 的每個欄位（文字截斷（安全網）、數字夾在值域、選項、參照存在、年齡）。
//   年齡一律交給 core/validate.ts（16 章 §1）：缺少、看不懂或未滿 18 時補成 18（adultAge，ADR 0015），結果一定通過 checkAge。
// - newAliases：要加給既有實體的別名（正文用過的其他稱呼）。
// - mentionedIn：名字或別名出現在一段文字裡的實體（萃取名單的排序、記憶檢索）。
// 這裡只檢查結構，不檢查合理性（ADR 0007）；新建、加別名的事件由擁有那種實體的模組發出。

import { echo } from '../core/text'
import { adultAge, checkAge } from '../core/validate'
import { cleanName, foldText, mentions, nameKey } from '../world/names'
import type { EntityCheck, EntityField, EntityKind, EntityRef, EntityRegistry } from './types'

/**
 * 別名至少幾個字（結構檢查：辨識的正確性，ADR 0021）。單字的「她」「哥」「姐」是代名詞與泛稱，不是稱呼：
 * - 記成別名之後，萃取寫「她」就會被 find 認成那一個人，而且之後每一輪都錯（資料的一致：一個稱呼不同時指很多人）；
 * - 在正文裡找名字（mentions、mentionedIn）本來就不認單字（單字幾乎出現在每一段文字裡），單字的別名永遠對不上正文，
 *   名單的排序與記憶檢索都用不到它。
 * 別名的個數不設上限（故事上的限制寫在提示詞，ADR 0019、0021）
 */
export const ALIAS_MIN = 2

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '')
const blank = (v: unknown) => v === undefined || v === null || text(v) === ''
const clip = (t: string, n: number) => ([...t].length > n ? [...t].slice(0, n).join('') : t)

/** rank 大的在前（同 rank 照原本的順序） */
export const byRank = (refs: EntityRef[]) => [...refs].sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0))

/** 一個實體的名字與別名有沒有某個比對鍵 */
const hasKey = (e: EntityRef, key: string) => nameKey(e.name) === key || e.aliases.some((a) => nameKey(a) === key)

/**
 * 整理別名：字串清單（或用頓號、逗號分開的一個字串）→ 整理寫法（超過 max 字截斷，安全網）、去掉太短的、
 * 和 exclude 或 existing 相同的、重複的。個數不設上限（ADR 0021）
 */
export function tidyAliases(v: unknown, max: number, exclude: string[], existing: string[] = []): string[] {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[、,，;；/]/) : []
  const seen = new Set([...exclude, ...existing].map(nameKey))
  const out: string[] = []
  for (const x of list) {
    const a = cleanName(x, max)
    const k = nameKey(a)
    if ([...k].length < ALIAS_MIN || seen.has(k)) continue
    seen.add(k)
    out.push(a)
  }
  return out
}

/**
 * 建一個 EntityRegistry。kinds：登記的種類；list：取某一種的名單（kernel 在不能擲骰的範圍內呼叫模組的 list）
 */
export function entityRegistry(kinds: ReadonlyMap<string, EntityKind>, list: (k: EntityKind) => EntityRef[]): EntityRegistry {
  const reg: EntityRegistry = {
    kind: (kind) => kinds.get(kind),
    kinds: () => [...kinds.values()],
    list(kind) {
      const k = kinds.get(kind)
      return k ? list(k) : []
    },
    find(kind, ref) {
      const k = kinds.get(kind)
      const s = text(ref)
      if (!k || !s) return []
      const all = list(k)
      const byId = all.find((e) => e.id === s)
      if (byId) return [byId]
      const key = nameKey(cleanName(s, k.nameMax))
      return key ? byRank(all.filter((e) => hasKey(e, key))) : []
    },
    check(kind, raw) {
      const k = kinds.get(kind)
      if (!k) return { ok: false, reason: '遊戲裡沒有這種東西' }
      const name = cleanName(raw.name, k.nameMax)
      if (!nameKey(name)) return { ok: false, reason: '沒有寫名字' }
      const aliases = tidyAliases(raw.aliases, k.nameMax, [name])
      const fields: Record<string, unknown> = {}
      for (const [id, f] of Object.entries(k.fields)) {
        const r = checkField(reg, name, f, raw[id])
        if (!r.ok) return r
        if (r.value !== undefined) fields[id] = r.value
      }
      // 名字或別名相同的既有實體（只比名字，不比 id）
      const keys = [name, ...aliases].map(nameKey)
      const same = byRank(list(k).filter((e) => keys.some((key) => hasKey(e, key))))
      return { ok: true, draft: { name, aliases, fields, same } } satisfies EntityCheck
    },
    newAliases(kind, id, aliases) {
      const k = kinds.get(kind)
      const e = k ? list(k).find((x) => x.id === id) : undefined
      return k && e ? tidyAliases(aliases, k.nameMax, [e.name], e.aliases) : []
    },
    mentionedIn(kind, body) {
      const k = kinds.get(kind)
      if (!k || !body) return []
      const folded = foldText(body)
      return byRank(list(k).filter((e) => [e.name, ...e.aliases].some((n) => mentions(folded, n))))
    },
  }
  return reg
}

/** 一個欄位的結構檢查：value 是整理後的值（undefined：選填而沒有寫或看不懂，略過） */
function checkField(reg: EntityRegistry, name: string, f: EntityField, v: unknown): { ok: true; value?: unknown } | { ok: false; reason: string } {
  const skip = (why: string): { ok: true } | { ok: false; reason: string } => ('required' in f && f.required ? { ok: false, reason: why } : { ok: true })
  switch (f.type) {
    case 'age': {
      // 年齡（16 章 §1）：唯一的把關在 core/validate.ts。缺少、看不懂或未滿 18 時是 18（ADR 0015）；再檢查一次（結構保證）
      const age = adultAge(v)
      const r = checkAge(age)
      return r.ok ? { ok: true, value: age } : { ok: false, reason: `「${name}」${r.reason}` }
    }
    case 'text': {
      const t = text(v)
      return t ? { ok: true, value: clip(t, f.max) } : skip(`沒有寫${f.label}`)
    }
    case 'number': {
      const n = typeof v === 'number' ? v : blank(v) ? NaN : Number(text(v))
      if (!Number.isFinite(n)) return skip(`${f.label}看不懂`)
      let x = f.integer ? Math.round(n) : n
      if (f.min !== undefined) x = Math.max(f.min, x)
      if (f.max !== undefined) x = Math.min(f.max, x)
      return { ok: true, value: x }
    }
    case 'enum': {
      const t = text(v)
      return f.options.includes(t) ? { ok: true, value: t } : skip(blank(v) ? `沒有寫${f.label}` : `${f.label}只能是${f.options.join('、')}`)
    }
    case 'ref': {
      if (blank(v)) return skip(`沒有寫${f.label}`)
      const hit = reg.find(f.kind, v)[0]
      return hit ? { ok: true, value: hit.id } : skip(`沒有「${echo(v)}」這個${reg.kind(f.kind)?.label ?? f.label}`)
    }
    case 'list': {
      const items = (Array.isArray(v) ? v : []).map(text).filter(Boolean).map((t) => clip(t, f.itemMax))
      return items.length ? { ok: true, value: f.max === undefined ? items : items.slice(0, f.max) } : { ok: true }
    }
  }
}
