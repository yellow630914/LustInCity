// 世界資料（兩個都可以沒有）：world.modules.director.themes（這個世界常見的事，字串清單）、
// world.start.modules.director.seeds（劇本的鉤子：{ id?, day, text }）。格式不對的略過，checkData 回報。

import type { World } from '../../../kernel'
import { clipText } from '../../../kernel'
import { DIRECTION_MAX, DIRECTOR_ID, type Seed } from './types'

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const textOf = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

const rawThemes = (world: World): unknown => (isObj(world.modules?.[DIRECTOR_ID]) ? (world.modules![DIRECTOR_ID] as Record<string, unknown>).themes : undefined)
const rawSeeds = (world: World): unknown => (isObj(world.start?.modules?.[DIRECTOR_ID]) ? (world.start!.modules![DIRECTOR_ID] as Record<string, unknown>).seeds : undefined)

export function themesOf(world: World): string[] {
  const raw = rawThemes(world)
  return Array.isArray(raw) ? raw.map(textOf).filter(Boolean) : []
}

const validSeed = (v: unknown): v is Record<string, unknown> => isObj(v) && Number.isSafeInteger(v.day) && (v.day as number) >= 1 && !!textOf(v.text)

/** 玩家寫的一個劇情節點哪裡不能用；可以用時是 null */
export function seedProblem(day: unknown, text: unknown): string | null {
  if (!Number.isSafeInteger(day) || (day as number) < 1) return '第幾天要是 1 以上的整數'
  if (!textOf(text)) return '要寫會發生什麼'
  return [...textOf(text)].length > DIRECTION_MAX ? `最多 ${DIRECTION_MAX} 個字` : null
}

/** 劇本的鉤子，照資料的順序；沒寫 id 的照順序給，重複的 id 只留第一個 */
export function startSeeds(world: World): Seed[] {
  const raw = rawSeeds(world)
  const out: Seed[] = []
  if (!Array.isArray(raw)) return out
  raw.forEach((v, i) => {
    if (!validSeed(v)) return
    const id = textOf(v.id) || `seed${i + 1}`
    if (!out.some((s) => s.id === id)) out.push({ id, day: v.day as number, text: clipText(textOf(v.text), DIRECTION_MAX) })
  })
  return out
}

export function dataProblems(world: World): string[] {
  const out: string[] = []
  const themes = rawThemes(world)
  if (themes !== undefined && !(Array.isArray(themes) && themes.every((t) => textOf(t)))) out.push('「這個世界常見的事」要是一句一句的清單')
  const seeds = rawSeeds(world)
  if (seeds !== undefined && !Array.isArray(seeds)) out.push('劇本的鉤子要是清單')
  if (Array.isArray(seeds)) {
    const bad = seeds.length - startSeeds(world).length
    if (bad) out.push(`有 ${bad} 個劇本鉤子不能用（要有第幾天與一句話，id 不能重複）`)
  }
  return out
}
