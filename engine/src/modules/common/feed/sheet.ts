// 一頁的單子（M9-prompt F1）：每則一行，誰發的、題材、口氣、長短、收尾都寫在列上（只寫在說明裡沒有用）。
// build 與 parse 用同一個函式算出同一張；由「種子、平台、第幾頁」定。

import { dataOf } from './data'
import type { ModuleContext } from '../../../kernel'
import { cell, otherOf, pickBy, seedOf, unit } from './logic'
import type { Recipe, Seed } from './types'

export interface Row {
  /** 種子 id；路人是 s:〈平台〉:〈頁〉:〈n〉 */
  id: string
  seed?: Seed
  who: string
  topic: string
  tone: string
  length?: string
  ask: boolean
}

export interface SheetParams {
  platform: string
  tab: 'rec' | 'follow' | 'city'
  page: number
  /** 要寫的種子（推薦頁是混進來的固定帳號） */
  ids: string[]
}

export function sheetParams(params: Record<string, unknown>): SheetParams {
  const tab = params.tab === 'follow' || params.tab === 'city' ? params.tab : 'rec'
  return { platform: String(params.platform ?? ''), tab, page: Math.max(0, Math.floor(Number(params.page) || 0)), ids: Array.isArray(params.ids) ? params.ids.map(String) : [] }
}

export const recipeFor = (ctx: ModuleContext, platform: string): Recipe | undefined => {
  const { recipes } = dataOf(ctx.world)
  return recipes.find((r) => r.platforms?.includes(platform)) ?? recipes.find((r) => !r.platforms?.length)
}

/** 混進推薦頁的固定帳號放在第幾列（0 起） */
const FIXED_AT = [1, 4]
export const FIXED_MAX = FIXED_AT.length

const DIGITS = '零一二三四五六七八九'
function chinese(n: number): string {
  if (n < 10) return DIGITS[n]!
  if (n >= 100) return String(n)
  return `${n < 20 ? '' : DIGITS[Math.floor(n / 10)]}十${n % 10 ? DIGITS[n % 10] : ''}`
}

const shuffled = <T>(ctx: ModuleContext, key: string, list: readonly T[]): T[] =>
  list
    .map((v, i) => ({ v, at: unit(ctx, `${key}:${i}`) }))
    .sort((a, b) => a.at - b.at)
    .map((x) => x.v)

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)

function seedRow(ctx: ModuleContext, seed: Seed): Omit<Row, 'tone' | 'ask' | 'length'> {
  const o = otherOf(ctx, seed.who)
  const who = o ? `帳號「${cell(o.name)}」${o.text ? `（${cell(o.text)}）` : ''}` : '匿名帳號'
  return { id: seed.id, seed, who, topic: cell(seed.fact) }
}

export function sheetOf(ctx: ModuleContext, p: SheetParams): Row[] {
  const recipe = recipeFor(ctx, p.platform)
  if (!recipe) return []
  const size = dataOf(ctx.world).perPage
  const known = p.ids.flatMap((id) => seedOf(ctx, id) ?? []).filter((s) => s.platform === p.platform)
  let rows: Omit<Row, 'tone' | 'ask' | 'length'>[]
  if (p.tab === 'rec') {
    // 人物類型與題材各自洗牌後輪流配；兩邊都輪完一圈時錯開一格，不重複同一個組合
    const people = shuffled(ctx, `people:${p.platform}`, recipe.people)
    const topics = shuffled(ctx, `topics:${p.platform}`, recipe.topics)
    const cycle = (people.length * topics.length) / gcd(people.length, topics.length)
    const fixed = known.slice(0, FIXED_MAX)
    rows = Array.from({ length: size }, (_, i) => {
      const at = FIXED_AT.indexOf(i)
      if (at >= 0 && fixed[at]) return seedRow(ctx, fixed[at])
      const k = p.page * size + i
      return { id: `s:${p.platform}:${p.page}:${i + 1}`, who: `路人（${cell(people[k % people.length]!)}）`, topic: cell(topics[(k + Math.floor(k / cycle)) % topics.length]!) }
    })
  } else rows = known.slice(0, size).map((s) => seedRow(ctx, s))

  const key = `${p.platform}:${p.tab}:${p.page}`
  const bag = (recipe.lengths ?? []).flatMap(([chars, n]) => Array.from({ length: n }, () => chars))
  const lengths = bag.length ? shuffled(ctx, `lengths:${key}`, Array.from({ length: size }, (_, i) => bag[i % bag.length]!)) : []
  const shortest = bag.length ? Math.min(...bag) : 0
  const plain = recipe.tones.filter((t) => !t.ask && !t.short)
  const spare = (i: number) => (plain.length ? pickBy(ctx, `plain:${key}:${i}`, plain) : { text: '平常' })
  let asked = false
  const tones = rows.map((_, i) => {
    const t = pickBy(ctx, `tone:${key}:${i}`, recipe.tones)
    if (!t.ask) return t
    if (asked) return spare(i)
    asked = true
    return t
  })
  // 「只丟一句」的一律配最短的：和別列換；沒得換就換口氣
  if (bag.length) {
    tones.forEach((t, i) => {
      if (!t.short || lengths[i] === shortest) return
      const j = lengths.findIndex((n, k) => n === shortest && !tones[k]?.short)
      if (j < 0) tones[i] = spare(i)
      else [lengths[i], lengths[j]] = [lengths[j]!, lengths[i]!]
    })
  }
  return rows.map((r, i) => ({ ...r, tone: cell(tones[i]!.text), ask: !!tones[i]!.ask, ...(bag.length ? { length: `${chinese(lengths[i]!)}字左右` } : {}) }))
}

export const rowLine = (r: Row, n: number): string => [n, r.who, r.topic, r.tone, ...(r.length ? [r.length] : []), r.ask ? '問一句' : '直接停'].join('｜')
