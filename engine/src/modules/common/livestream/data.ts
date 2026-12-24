// world.modules.livestream 的解析（格式不對的項目略過）與資料問題。預設不寫世界觀的名詞：暱稱、禮物、事件、電腦都在世界包。

import type { World } from '../../../kernel'
import { LIVESTREAM_ID, type GearSlot, type Gift, type LiveEventDef, type LiveKind, type LivestreamData, type Rig, type Studio } from './types'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const texts = (v: unknown) => list(v).map(str).filter(Boolean)

const slotOf = (v: unknown): GearSlot | undefined => (v === 'computer' || v === 'camera' || v === 'mic' ? v : undefined)

const kindOf = (x: unknown): LiveKind | null =>
  isObj(x) && str(x.id) && str(x.label) ? { id: str(x.id), label: str(x.label), ...(isObj(x.fit) ? { fit: x.fit as Record<string, number> } : {}), ...(slotOf(x.needs) ? { needs: slotOf(x.needs)! } : {}) } : null

const giftOf = (x: unknown): Gift | null => (isObj(x) && str(x.name) && Number.isInteger(x.price) && (x.price as number) > 0 ? { name: str(x.name), price: x.price as number } : null)

const eventOf = (x: unknown): LiveEventDef | null =>
  isObj(x) && str(x.id) && str(x.text) && num(x.chance)
    ? {
        id: str(x.id),
        chance: x.chance,
        text: str(x.text),
        ...(str(x.hook) ? { hook: str(x.hook) } : {}),
        ...(num(x.minLevel) ? { minLevel: x.minLevel } : {}),
        ...(texts(x.platforms).length ? { platforms: texts(x.platforms) } : {}),
      }
    : null

const rigOf = (x: unknown): Rig | null =>
  isObj(x) && texts(x.match).length && str(x.label) && num(x.boost) && (x.slot === undefined || slotOf(x.slot)) ? { ...(slotOf(x.slot) ? { slot: slotOf(x.slot)! } : {}), match: texts(x.match), label: str(x.label), boost: x.boost } : null

const studioOf = (x: unknown): Studio | null =>
  isObj(x) && str(x.location) && str(x.org) && str(x.label) && num(x.boost)
    ? { location: str(x.location), org: str(x.org), label: str(x.label), boost: x.boost, ...(num(x.light) ? { light: x.light } : {}) }
    : null

const kept = <T>(v: unknown, of: (x: unknown) => T | null): T[] => list(v).flatMap((x) => of(x) ?? [])

function parse(raw: unknown): LivestreamData {
  const r = isObj(raw) ? raw : {}
  const lines = isObj(r.lines) ? r.lines : {}
  const or = (v: unknown, d: number) => (num(v) ? v : d)
  return {
    occupation: str(r.occupation),
    kinds: kept(r.kinds, kindOf),
    gifts: kept(r.gifts, giftOf).sort((a, b) => a.price - b.price),
    names: [...new Set(texts(r.names))],
    filler: texts(r.filler),
    lines: { good: texts(lines.good), normal: texts(lines.normal), low: texts(lines.low) },
    events: kept(r.events, eventOf),
    rigs: kept(r.rigs, rigOf),
    studios: kept(r.studios, studioOf),
    perRoot: or(r.perRoot, 0.5),
    min: or(r.min, 10),
    max: or(r.max, 500),
    growth: or(r.growth, 0.42),
  }
}

const cache = new WeakMap<World, LivestreamData>()
export function dataOf(world: World): LivestreamData {
  let d = cache.get(world)
  if (!d) cache.set(world, (d = parse(world.modules?.[LIVESTREAM_ID])))
  return d
}

export function dataProblems(world: World): string[] {
  const raw = world.modules?.[LIVESTREAM_ID]
  if (raw === undefined) return []
  if (!isObj(raw)) return ['直播資料的格式不對']
  const data = dataOf(world)
  const out: string[] = []
  const jobs = list((world.modules?.occupation as { occupations?: unknown } | undefined)?.occupations)
  if (!data.occupation) out.push('直播資料要寫 occupation（自己開播算哪一種職業）')
  else if (!jobs.some((o) => isObj(o) && o.id === data.occupation)) out.push(`直播資料的職業 ${data.occupation} 不存在`)
  for (const [key, label] of [['kinds', '播什麼'], ['gifts', '禮物'], ['events', '突發事件'], ['rigs', '直播設備'], ['studios', '工作室']] as const) {
    const given = list(raw[key]).length
    if (given > data[key].length) out.push(`直播資料的${label}有 ${given - data[key].length} 筆格式不對`)
  }
  for (const s of data.studios) if (!world.locations?.[s.location]) out.push(`直播資料的工作室地點 ${s.location} 不存在`)
  for (const k of list(raw.kinds)) if (isObj(k) && k.needs !== undefined && !slotOf(k.needs)) out.push(`直播資料的「${str(k.label)}」needs 要是 computer、camera、mic 之一`)
  if (!data.gifts.length) out.push('直播資料沒有禮物（gifts）')
  if (!data.names.length) out.push('直播資料沒有觀眾暱稱（names）')
  return out
}
