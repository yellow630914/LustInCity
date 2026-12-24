// housing 的世界資料（world.modules.housing）與開局（world.start.modules.housing）：解析與檢查。
// 缺的欄位用預設（沒有資料時沒有出租的地方）；格式錯的項目讀取時略過，只在 checkData 回報（不信任資料）。
// 範本與卡跨模組，不在這裡查（M5-stage-data 的測試查）。

import type { World } from '../../../kernel'
import { HOUSING_ID, QUALITY_MAX, QUALITY_MIN, type HousingData, type HousingPlace, type HousingStory } from './types'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

const list = (v: unknown) => (Array.isArray(v) ? v : []).filter(isObj)
const parseContainers = (raw: unknown) =>
  list(raw)
    .map((c) => ({ name: str(c.name), kind: str(c.kind) }))
    .filter((c) => c.name && c.kind)

function parseStory(raw: unknown): HousingStory | null {
  if (!isObj(raw)) return null
  const lease = str(raw.lease)
  if (!lease) return null
  const containers = parseContainers(raw.containers)
  const cards = list(raw.cards)
    .map((c) => ({ in: str(c.in), card: str(c.card) }))
    .filter((c) => c.in && c.card)
  return { lease, ...(containers.length ? { containers } : {}), ...(cards.length ? { cards } : {}) }
}

function parsePlace(raw: unknown): HousingPlace | null {
  if (!isObj(raw)) return null
  const lease = str(raw.lease)
  if (!lease) return null
  const containers = parseContainers(raw.containers)
  return {
    lease,
    ...(str(raw.landlord) ? { landlord: str(raw.landlord) } : {}),
    ...(finite(raw.quality) ? { quality: Math.min(QUALITY_MAX, Math.max(QUALITY_MIN, raw.quality)) } : {}),
    ...(str(raw.card) ? { card: str(raw.card) } : {}),
    ...(containers.length ? { containers } : {}),
  }
}

function parse(raw: unknown): HousingData {
  const places: Record<string, HousingPlace> = {}
  const o = isObj(raw) && isObj(raw.places) ? raw.places : {}
  for (const [id, v] of Object.entries(o)) {
    const p = parsePlace(v)
    if (p && id.trim()) places[id.trim()] = p
  }
  const story = isObj(raw) ? parseStory(raw.story) : null
  return { places, ...(story ? { story } : {}) }
}

// World 載入後不變，可以快取
const cache = new WeakMap<World, HousingData>()

export function dataOf(world: World): HousingData {
  let d = cache.get(world)
  if (!d) cache.set(world, (d = parse(world.modules?.[HOUSING_ID])))
  return d
}

/** 開局的住處：存在的地點、去重 */
export function startHomes(world: World): string[] {
  const raw = world.start?.modules?.[HOUSING_ID]
  const list = isObj(raw) && Array.isArray(raw.homes) ? raw.homes : []
  const out: string[] = []
  for (const h of list) {
    const id = str(h)
    if (id && world.locations[id] && !out.includes(id)) out.push(id)
  }
  return out
}

function storyProblems(world: World, raw: unknown): string[] {
  if (!isObj(raw)) return ['住處的 story 要是物件']
  const out: string[] = []
  if (!str(raw.lease)) out.push('住處的 story 沒有租約範本（lease）')
  if (raw.containers !== undefined && !Array.isArray(raw.containers)) out.push('住處的 story 的 containers 要是清單')
  ;(Array.isArray(raw.containers) ? raw.containers : []).forEach((c, i) => {
    if (!isObj(c) || !str(c.name) || !str(c.kind)) out.push(`住處的 story 第 ${i + 1} 個容器要有 name 與 kind`)
  })
  if (raw.cards !== undefined && !Array.isArray(raw.cards)) out.push('住處的 story 的 cards 要是清單')
  ;(Array.isArray(raw.cards) ? raw.cards : []).forEach((c, i) => {
    if (!isObj(c) || !str(c.in) || !str(c.card)) out.push(`住處的 story 第 ${i + 1} 張卡要有 in 與 card`)
    else if (!world.locations[str(c.in)]) out.push(`住處的 story 第 ${i + 1} 張卡的區域「${str(c.in)}」不是世界裡的地點`)
  })
  return out
}

export function housingDataProblems(world: World): string[] {
  const out: string[] = []
  const raw = world.modules?.[HOUSING_ID]
  if (raw !== undefined) {
    if (!isObj(raw)) out.push('住處的資料要是物件')
    else if (raw.places !== undefined && !isObj(raw.places)) out.push('住處的 places 要是物件（地點 id → 出租的資料）')
    else
      for (const [id, v] of Object.entries(isObj(raw.places) ? raw.places : {})) {
        if (!world.locations[id]) out.push(`住處「${id}」不是世界裡的地點`)
        if (!isObj(v)) {
          out.push(`住處「${id}」的資料不是物件`)
          continue
        }
        if (!str(v.lease)) out.push(`住處「${id}」沒有租約範本（lease）`)
        if (v.quality !== undefined && !(finite(v.quality) && v.quality >= QUALITY_MIN && v.quality <= QUALITY_MAX)) out.push(`住處「${id}」的 quality 要是 ${QUALITY_MIN}–${QUALITY_MAX} 的數`)
        if (v.landlord !== undefined && !str(v.landlord)) out.push(`住處「${id}」的房東（landlord）是空的`)
        if (v.card !== undefined && !str(v.card)) out.push(`住處「${id}」的卡（card）是空的`)
        if (v.containers !== undefined && !Array.isArray(v.containers)) out.push(`住處「${id}」的 containers 要是清單`)
        ;(Array.isArray(v.containers) ? v.containers : []).forEach((c, i) => {
          if (!isObj(c) || !str(c.name) || !str(c.kind)) out.push(`住處「${id}」的第 ${i + 1} 個容器要有 name 與 kind`)
        })
      }
    if (isObj(raw) && raw.story !== undefined) out.push(...storyProblems(world, raw.story))
  }
  const start = world.start?.modules?.[HOUSING_ID]
  if (start !== undefined) {
    if (!isObj(start) || !Array.isArray(start.homes)) out.push('開局的住處（start.modules.housing）要有 homes 清單')
    else
      for (const h of start.homes) if (typeof h !== 'string' || !world.locations[h.trim()]) out.push(`開局的住處「${String(h)}」不是世界裡的地點`)
  }
  return out
}
