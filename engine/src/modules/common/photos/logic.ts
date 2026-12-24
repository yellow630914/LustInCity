// 鏡頭分、外觀鑰匙、給 AI 的資料。全部唯讀；別的模組的資料一律用查詢拿，沒有載入時照樣算得出來。

import { BODY_PARTS, formatWorldTime, MINUTES_PER_DAY, stableUnit, type GameTime, type ModuleContext } from '../../../kernel'
import { dataOf } from './data'
import { PHOTOS_ID, type Drawing, type Grade, type Photo, type PhotosState, type Seen } from './types'

const EMPTY: PhotosState = { photos: [], look: null }
export const stateOf = (ctx: ModuleContext): PhotosState => ctx.slice<PhotosState>(PHOTOS_ID) ?? EMPTY
export const photoOf = (ctx: ModuleContext, id: unknown): Photo | undefined => stateOf(ctx).photos.find((p) => p.id === String(id))

/** 新的在前（同一個時間的，後進相簿的在前） */
export const newestFirst = (ctx: ModuleContext): Photo[] => [...stateOf(ctx).photos].reverse().sort((a, b) => b.at - a.at)

export const clampGrade = (v: number): Grade => Math.min(5, Math.max(1, Math.round(v))) as Grade

// ---- 別的模組的資料 ----

interface Appearance {
  outfit?: string
  extras?: string[]
  disarray?: string
  looks?: string[]
  exposure?: number
}

const appearanceOf = (ctx: ModuleContext) => ctx.query<Appearance>('wardrobe.appearance')
const partsOf = (ctx: ModuleContext) => ctx.query<{ id: string; name: string; text: string }[]>('core.people.parts') ?? []
const statusNames = (ctx: ModuleContext) => (ctx.query<{ name: string }[]>('body.statuses') ?? []).map((s) => s.name)
export const skillBonus = (ctx: ModuleContext, skill: string) => ctx.query<number>('skills.bonus', skill) ?? 0
export const placeName = (ctx: ModuleContext, id: string) => ctx.query<{ name: string }>('core.space.find', id)?.name ?? id

export const exposureOf = (ctx: ModuleContext): number => appearanceOf(ctx)?.exposure ?? 0

/** 呼叫失敗時的尺度：看衣櫃的暴露度（40 以下 1、70 以下 2、其他 4）；沒有衣櫃是 1 */
export const fallbackLevel = (exposure: number): Grade => (exposure <= 40 ? 1 : exposure <= 70 ? 2 : 4)

/** 外觀的鑰匙：部位文字、穿著（含物品標記）、凌亂、妝髮、狀態標籤變了才變 */
export function lookKey(ctx: ModuleContext): string {
  const a = appearanceOf(ctx)
  const text = JSON.stringify([partsOf(ctx).map((p) => [p.name, p.text]), a?.outfit, a?.extras, a?.disarray, a?.looks, statusNames(ctx)])
  // FNV-1a
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(36)
}

/** 現在畫主角要帶的資料。看不看得到照衣櫃與刺青自己算的；私密部位不帶 */
export function drawingNow(ctx: ModuleContext): Drawing {
  const pc = ctx.state.protagonist
  const a = appearanceOf(ctx)
  // 刺青另外拿（只有看得到、不在私密位置的）；其餘模組貢獻的外表（例：看得出來的身體狀態）照收
  const looks = ctx.gather<{ text?: string; hidden?: boolean } | { text?: string; hidden?: boolean }[]>('appearance')
    .filter((c) => c.module !== 'tattoos')
    .flatMap((c) => c.value)
    .flatMap((v) => (v?.text && !v.hidden ? [v.text] : []))
  const appearance = [
    pc.drawAs ? `外表（畫圖以這句為準）：${pc.drawAs}` : pc.pronouns ? `稱呼：${pc.pronouns}（稱呼不等於外表性別，以下面的身體與穿著為主）` : '',
    ...partsOf(ctx).filter((p) => !BODY_PARTS.find((d) => d.id === p.id)?.intimate).map((p) => `${p.name}：${p.text}`),
    ...(ctx.query<string[]>('tattoos.lines') ?? []),
    ctx.query<string>('core.people.description') ?? '',
  ].filter(Boolean)
  const outfit = a ? [a.outfit, ...(a.extras?.length ? [`配戴：${a.extras.join('、')}`] : []), ...(a.disarray ? [a.disarray] : []), ...looks] : looks
  return { appearance: appearance.join('\n'), outfit: outfit.filter(Boolean).join('；') }
}

// ---- 鏡頭分 ----

/** 手邊拿得到的器材裡分數最高的；沒有時 undefined。一件物品只算資料裡第一個符合的 */
function bestGear(ctx: ModuleContext, kind: 'camera' | 'light'): { name: string; score: number } | undefined {
  const { gear } = dataOf(ctx.world)
  let best: { name: string; score: number } | undefined
  for (const item of ctx.query<{ id: string; name: string }[]>('inventory.items') ?? []) {
    const def = gear.find((g) => g.match.some((m) => item.name.includes(m)))
    if (def?.kind !== kind || (best && def.score <= best.score)) continue
    if (ctx.query<boolean>('inventory.accessible', item.id)) best = { name: item.name, score: def.score }
  }
  return best
}

/** 時段的基本光線：6–17 點白天、17–21 點傍晚、其他晚上 */
function daylight(ctx: ModuleContext, t: GameTime): { label: string; score: number } {
  const hour = (t % MINUTES_PER_DAY) / 60
  const [day, evening, night] = dataOf(ctx.world).base.light
  if (hour >= 6 && hour < 17) return { label: '白天的光', score: day }
  if (hour >= 17 && hour < 21) return { label: '傍晚的光', score: evening }
  return { label: '夜裡的光', score: night }
}

export function lightNow(ctx: ModuleContext): { label: string; score: number } {
  const lamp = bestGear(ctx, 'light')
  const sky = daylight(ctx, ctx.state.time)
  return lamp && lamp.score > sky.score ? { label: lamp.name, score: lamp.score } : sky
}

export const gearNow = (ctx: ModuleContext): number => bestGear(ctx, 'camera')?.score ?? dataOf(ctx.world).base.camera

export const luckOf = (ctx: ModuleContext, id: string): number => (stableUnit(ctx.state.seed, `photo:${id}`) - 0.5) * 24

export const scoreOf = (v: { gear: number; light: number; camera: number; bonus: number; luck: number }): number =>
  Math.min(100, Math.max(0, Math.round(v.gear * 0.35 + v.light * 0.2 + v.camera * 20 * 0.3 + (40 + v.bonus * 200) * 0.15 + v.luck)))

/** 現在的上鏡：上一次看的和現在的樣子一樣才算數，不然 3 */
export function cameraNow(ctx: ModuleContext): Grade {
  const look = stateOf(ctx).look
  return look && look.key === lookKey(ctx) ? look.camera : 3
}

/** 現在這身的尺度：看過而且外觀沒變用那一次的，沒有就看暴露度 */
export function levelNow(ctx: ModuleContext): Grade {
  const look = stateOf(ctx).look
  return look && look.key === lookKey(ctx) ? look.level : fallbackLevel(exposureOf(ctx))
}

export const wordOf = (score: number): string => (score < 40 ? '糊' : score < 60 ? '普通' : score < 80 ? '出片' : '神圖')
export const factorOf = (score: number): number => 0.7 + (score / 100) * 0.6

// ---- 影片的長度 ----

export const clipMark = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`

export function clipWords(seconds: number): string {
  const [m, s] = [Math.floor(seconds / 60), seconds % 60]
  return [m ? `${m} 分` : '', s ? `${s} 秒` : ''].filter(Boolean).join(' ') + (m && !s ? '鐘' : '')
}

// ---- 給 AI 的資料 ----

/** 名字與年齡一律第一行；部位只送有寫的。不看尺度，照實送 */
export function lookLines(ctx: ModuleContext): string[] {
  const pc = ctx.state.protagonist
  const a = appearanceOf(ctx)
  const parts = partsOf(ctx)
  const statuses = statusNames(ctx)
  return [
    `主角：${pc.name}，${pc.age} 歲${pc.pronouns ? `，稱呼「${pc.pronouns}」` : ''}。`,
    ...parts.map((p) => `${p.name}：${p.text}`),
    ...(a?.outfit ? [`穿著：${a.outfit}`] : []),
    ...(a?.extras?.length ? [`配戴：${a.extras.join('、')}`] : []),
    ...(a?.disarray ? [`衣著：${a.disarray}`] : []),
    ...(a?.looks?.length ? [`看起來：${a.looks.join('；')}`] : []),
    ...(statuses.length ? [`狀態：${statuses.join('、')}`] : []),
    `地點：${placeName(ctx, ctx.state.locationId)}`,
    `時間：${formatWorldTime(ctx.world.calendar, ctx.state.time)}`,
  ]
}

export function seenNow(ctx: ModuleContext, extra: string[]): Seen {
  return {
    key: lookKey(ctx),
    exposure: exposureOf(ctx),
    gear: gearNow(ctx),
    light: lightNow(ctx).score,
    bonus: skillBonus(ctx, 'post'),
    lines: [...lookLines(ctx), ...extra],
  }
}
