// 世界資料 world.modules.feed 的讀取與檢查。

import type { World } from '../../../kernel'
import type { AccountDef, FeedData } from './types'

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const list = <T>(v: unknown, ok: (x: Record<string, unknown>) => boolean): T[] => (Array.isArray(v) ? v.filter((x) => isObj(x) && ok(x)) : []) as T[]
const texts = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && !!x.trim())
const str = (v: unknown) => typeof v === 'string' && !!v.trim()

export function dataOf(world: World): FeedData {
  const raw = (world.modules?.feed ?? {}) as Record<string, unknown>
  const circle = raw.circle as Partial<NonNullable<FeedData['circle']>> | undefined
  return {
    accounts: list<AccountDef>(raw.accounts, (a) => str(a.id) && str(a.platform) && str(a.name)).map((a) => ({ ...a, text: a.text ?? '', fans: a.fans ?? 0, perDay: a.perDay ?? 0, topics: texts(a.topics) ? a.topics : [] })),
    recipes: list(raw.recipes, (r) => texts(r.people) && texts(r.topics) && Array.isArray(r.tones) && r.tones.length > 0),
    city: list(raw.city, (c) => str(c.text)),
    starters: list(raw.starters, (s) => str(s.platform) && str(s.who) && str(s.text)),
    dms: list<FeedData['dms'][number]>(raw.dms, (d) => str(d.kind)).map((d) => ({ ...d, lines: Object.values(isObj(d.lines) ? d.lines : {}).flat().filter(str) as string[] })),
    ...(isObj(circle) && texts(circle.topics) ? { circle: { perDay: circle.perDay ?? 0.2, max: circle.max ?? 4, topics: circle.topics! } } : {}),
    perPage: typeof raw.perPage === 'number' && raw.perPage >= 1 ? Math.floor(raw.perPage) : 8,
  }
}

export function dataProblems(world: World): string[] {
  const raw = world.modules?.feed
  if (raw === undefined) return []
  if (!isObj(raw)) return ['feed 的資料要是物件']
  const data = dataOf(world)
  const out: string[] = []
  for (const k of ['accounts', 'recipes', 'city', 'starters', 'dms'] as const) {
    const given = Array.isArray(raw[k]) ? (raw[k] as unknown[]).length : 0
    if (given > data[k].length) out.push(`動態的 ${k} 有 ${given - data[k].length} 筆缺欄位`)
  }
  const ids = new Set<string>()
  for (const a of data.accounts) {
    if (ids.has(a.id)) out.push(`動態帳號的 id「${a.id}」重複`)
    ids.add(a.id)
    if (a.perDay > 0 && !a.topics.length) out.push(`動態帳號「${a.name}」沒有話題`)
    if (a.npc && !world.characters[a.npc]) out.push(`動態帳號「${a.name}」接的人物 ${a.npc} 不存在`)
  }
  for (const d of Array.isArray(raw.dms) ? raw.dms : []) if (isObj(d) && d.lines !== undefined && !data.dms.find((x) => x.kind === d.kind)?.lines?.length) out.push(`陌生私訊「${String(d.kind)}」的現成句子（lines）要寫成 { 類別: [句子] }`)
  if (raw.circle !== undefined && !data.circle) out.push('circle 沒有寫題目（topics）')
  return out
}
