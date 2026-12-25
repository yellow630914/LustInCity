// world.modules.photos：解析與檢查。格式錯的項目讀取時略過（用預設），只在 checkData 回報。

import type { World } from '../../../kernel'
import { PHOTOS_ID, type PhotosData } from './types'

/** 一段影片要少於一小時 */
const CLIP_LIMIT = 3600

const DEFAULTS: PhotosData = {
  gear: [],
  base: { camera: 50, light: [60, 50, 40] },
  scenes: [
    ['window', '窗邊'],
    ['night', '夜景'],
    ['cafe', '咖啡店'],
    ['mirror', '鏡前'],
    ['studio', '棚拍'],
    ['rain', '雨天'],
    ['sunset', '夕陽'],
    ['room', '房間'],
    ['food', '食物'],
    ['dance', '舞蹈'],
    ['street', '街頭'],
    ['selfie', '自拍'],
    ['group', '合照'],
    ['outfit', '穿搭'],
    ['fitness', '健身'],
    ['travel', '旅行'],
    ['unbox', '開箱'],
    ['pet', '寵物'],
    ['screen', '文字截圖'],
    ['study', '工作學習'],
    ['sexy', '性感穿著'],
    ['nude', '裸露'],
    ['intimate', '多人親密'],
    ['other', '其他'],
  ].map(([id, name]) => ({ id: id!, name: name!, ...(['sexy', 'nude', 'intimate'].includes(id!) ? { adult: true } : {}) })),
  subjects: [
    { id: 'selfie', label: '自拍', self: true },
    { id: 'body', label: '全身', self: true },
    { id: 'view', label: '風景', self: false },
    { id: 'food', label: '食物', self: false },
    { id: 'other', label: '其他', self: false },
  ],
  clips: [
    { seconds: 15, minutes: 10 },
    { seconds: 60, minutes: 15 },
    { seconds: 180, minutes: 30 },
  ],
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const word = (v: unknown): v is string => typeof v === 'string' && !!v.trim()
const score = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100
const whole = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1

type Entry<K extends keyof PhotosData> = PhotosData[K] extends (infer T)[] ? T : never

const PARSE = {
  gear: (v: unknown): Entry<'gear'> | null =>
    isObj(v) && (v.kind === 'camera' || v.kind === 'light') && Array.isArray(v.match) && v.match.some(word) && score(v.score) ? { kind: v.kind, match: v.match.filter(word), score: v.score } : null,
  scenes: (v: unknown): Entry<'scenes'> | null => (isObj(v) && word(v.id) && word(v.name) ? { id: v.id, name: v.name, ...(v.adult === true ? { adult: true } : {}) } : null),
  subjects: (v: unknown): Entry<'subjects'> | null => (isObj(v) && word(v.id) && word(v.label) ? { id: v.id, label: v.label, self: v.self === true } : null),
  clips: (v: unknown): Entry<'clips'> | null => (isObj(v) && whole(v.seconds) && v.seconds < CLIP_LIMIT && whole(v.minutes) ? { seconds: v.seconds, minutes: v.minutes } : null),
}

const list = <T>(raw: unknown, parse: (v: unknown) => T | null, fallback: T[]): T[] => {
  const out = Array.isArray(raw) ? raw.flatMap((v) => parse(v) ?? []) : []
  return out.length ? out : fallback
}

const lightOf = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every(score)

const cache = new WeakMap<World, PhotosData>()

export function dataOf(world: World): PhotosData {
  let data = cache.get(world)
  if (!data) {
    const found = world.modules?.[PHOTOS_ID]
    const raw = isObj(found) ? found : {}
    const base = isObj(raw.base) ? raw.base : {}
    data = {
      gear: list(raw.gear, PARSE.gear, DEFAULTS.gear),
      base: { camera: score(base.camera) ? base.camera : DEFAULTS.base.camera, light: lightOf(base.light) ? base.light : DEFAULTS.base.light },
      scenes: list(raw.scenes, PARSE.scenes, DEFAULTS.scenes),
      subjects: list(raw.subjects, PARSE.subjects, DEFAULTS.subjects),
      clips: list(raw.clips, PARSE.clips, DEFAULTS.clips),
    }
    cache.set(world, data)
  }
  return data
}

export function dataProblems(world: World): string[] {
  const raw = world.modules?.[PHOTOS_ID]
  if (raw === undefined) return []
  if (!isObj(raw)) return ['photos 要是物件']
  const out: string[] = []
  for (const key of ['gear', 'scenes', 'subjects', 'clips'] as const) {
    const v = raw[key]
    if (v === undefined) continue
    if (!Array.isArray(v)) out.push(`photos 的 ${key} 要是陣列`)
    else v.forEach((x, i) => !PARSE[key](x) && out.push(`photos 的 ${key} 第 ${i + 1} 項寫錯了`))
  }
  if (raw.base !== undefined) {
    const base = isObj(raw.base) ? raw.base : null
    if (!base || (base.camera !== undefined && !score(base.camera)) || (base.light !== undefined && !lightOf(base.light))) out.push('photos 的 base 要是 { camera: 0–100, light: [白天, 傍晚, 晚上] }')
  }
  return out
}
