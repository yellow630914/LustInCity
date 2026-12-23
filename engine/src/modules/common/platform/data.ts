// 世界資料 world.modules.platform 的讀取與檢查。

import type { World } from '../../../kernel'
import type { PlatformData, PlatformDef } from './types'

const RULES = { warnKeepDays: 30, limitDays: 7, stopDays: 7, relapseDays: 30 }
const CURVE = { rise: 1500, fall: 12000, gain: 1.25 }
const GROUPS = { perDay: 0.003, keep: 7, price: 50 }
/** 未試寫 */
const NEW_WORDS = ['邀請碼', '安裝連結', '平台']

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export function dataOf(world: World): PlatformData {
  const raw = (world.modules?.platform ?? {}) as Partial<PlatformData>
  return {
    platforms: (Array.isArray(raw.platforms) ? raw.platforms : []).filter((p) => isObj(p) && typeof p.id === 'string' && typeof p.name === 'string'),
    levels: Array.isArray(raw.levels) ? raw.levels : [],
    starts: raw.starts ?? 500,
    perFan: raw.perFan ?? 0.35,
    rules: { ...RULES, ...raw.rules },
    curve: { ...CURVE, ...raw.curve },
    groups: { ...GROUPS, ...raw.groups },
    newWords: Array.isArray(raw.newWords) ? raw.newWords : NEW_WORDS,
    ...(raw.studio ? { studio: raw.studio } : {}),
  }
}

/** 開局帳號的數字欄 */
export const START_COUNTS = [['fans', '粉絲'], ['likes', '獲讚'], ['members', '訂閱人數']] as const
export const isCount = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

/** 住在訊息裡的平台不能寫的欄位 */
const OWN_APP = ['get', 'post', 'live', 'paid', 'warn', 'ban'] as const

export function dataProblems(world: World): string[] {
  const list = dataOf(world).platforms
  const out: string[] = []
  const ids = new Set<string>()
  for (const p of list) {
    const where = `平台「${p.name}」`
    if (ids.has(p.id)) out.push(`平台的 id「${p.id}」重複`)
    ids.add(p.id)
    if (p.in === 'messages') {
      for (const k of OWN_APP) if (p[k as keyof PlatformDef] !== undefined) out.push(`${where}住在訊息裡，不能寫 ${k}`)
    } else if (p.circle) out.push(`${where}寫了 circle，只有住在訊息裡的平台能寫`)
  }
  if (list.filter((p) => p.in === 'messages').length > 1) out.push('住在訊息裡的平台最多一個')
  const start = (world.start?.modules?.platform as { accounts?: unknown } | undefined)?.accounts
  for (const a of Array.isArray(start) ? start.filter(isObj) : [])
    for (const [key, label] of START_COUNTS)
      if (a[key] !== undefined && !isCount(a[key])) out.push(`開局帳號「${String(a.name ?? a.id)}」的${label}要是 0 以上的整數`)
  return out
}
