// phone 的資料（world.modules.phone、world.start.modules.phone）：世界資料不信任，讀進來的值做結構檢查與夾值。
// checkData 只回報「格式錯」的資料；沒有資料就是不主動傳訊息、沒有開局聯絡人。

import type { World } from '../../../kernel'
import { isAccent } from '../../../kernel'
import { PHONE_ID, type PhoneData, type PhoneState } from './types'

export const DEFAULT_HOURS: [number, number] = [9, 23]
export const DEFAULT_REASON = '閒聊近況'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const inRange = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
const isHour = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 24
const reasonList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : [])

/** 整理好的主動傳訊息設定（缺的欄位補預設；沒有設定或一天 0 次時是 null） */
export interface Proactive {
  perDay: number
  minAffinity: number
  hours: [number, number]
  reasons: string[]
}

const rawOf = (world: World): Record<string, unknown> | undefined => {
  const raw = world.modules?.[PHONE_ID]
  return isObj(raw) ? raw : undefined
}

export function proactiveOf(world: World): Proactive | null {
  const p = rawOf(world)?.proactive
  if (!isObj(p)) return null
  const perDay = num(p.perDay)
  if (perDay === undefined) return null
  const hours = Array.isArray(p.hours) && p.hours.length === 2 && isHour(p.hours[0]) && isHour(p.hours[1]) && p.hours[0] < p.hours[1] ? ([p.hours[0], p.hours[1]] as [number, number]) : DEFAULT_HOURS
  const reasons = reasonList(p.reasons)
  return {
    perDay: inRange(perDay, 0, 24),
    minAffinity: inRange(num(p.minAffinity) ?? 0, -100, 100),
    hours,
    reasons: reasons.length ? reasons : [DEFAULT_REASON],
  }
}

/** 訊息 App 在這個世界的名稱、圖示、底色（沒寫、寫錯的欄位不回傳，照預設） */
export function appLook(world: World): NonNullable<PhoneData['app']> {
  const a = rawOf(world)?.app
  if (!isObj(a)) return {}
  const title = typeof a.title === 'string' ? a.title.trim() : ''
  const icon = typeof a.icon === 'string' ? a.icon.trim() : ''
  return { ...(title ? { title } : {}), ...(icon ? { icon } : {}), ...(isAccent(a.accent) ? { accent: a.accent } : {}) }
}

/** 個別聯絡人的覆蓋 */
export function personData(world: World, id: string): { perDay?: number; reasons?: string[] } {
  const people = rawOf(world)?.people
  const v = isObj(people) ? people[id] : undefined
  if (!isObj(v)) return {}
  const perDay = num(v.perDay)
  const reasons = reasonList(v.reasons)
  return { ...(perDay !== undefined ? { perDay: inRange(perDay, 0, 24) } : {}), ...(reasons.length ? { reasons } : {}) }
}

/** 開局的聯絡人：世界包的人物（不存在的拿掉；去重、照順序） */
export function startContacts(world: World): string[] {
  const raw = world.start?.modules?.[PHONE_ID]
  const list = isObj(raw) && Array.isArray(raw.contacts) ? raw.contacts : []
  const out: string[] = []
  for (const id of list) if (typeof id === 'string' && world.characters[id] && !out.includes(id)) out.push(id)
  return out
}

export const initialState = (world: World): PhoneState => ({ contacts: startContacts(world), log: [], inbox: [] })

/** 世界資料的問題（給人看的句子，寫出有問題的 id 或欄位） */
export function phoneDataProblems(world: World): string[] {
  const out: string[] = []
  const raw = world.modules?.[PHONE_ID]
  if (raw !== undefined) {
    if (!isObj(raw)) out.push('手機的資料要是物件')
    else {
      const a = raw.app
      if (a !== undefined) {
        if (!isObj(a)) out.push('手機的 app 要是物件')
        else {
          for (const k of ['title', 'icon'] as const) if (a[k] !== undefined && !(typeof a[k] === 'string' && a[k].trim())) out.push(`手機的 app.${k} 要是非空字串`)
          if (a.accent !== undefined && !isAccent(a.accent)) out.push('手機的 app.accent 要是 #rrggbb')
        }
      }
      const p = raw.proactive
      if (p !== undefined) {
        if (!isObj(p)) out.push('手機的 proactive 要是物件')
        else {
          const perDay = num(p.perDay)
          if (perDay === undefined || perDay < 0 || perDay > 24) out.push('手機的 proactive.perDay 要是 0–24 的數')
          if (p.minAffinity !== undefined && (num(p.minAffinity) === undefined || num(p.minAffinity)! < -100 || num(p.minAffinity)! > 100)) out.push('手機的 proactive.minAffinity 要是 −100–100 的數')
          if (p.hours !== undefined && !(Array.isArray(p.hours) && p.hours.length === 2 && isHour(p.hours[0]) && isHour(p.hours[1]) && p.hours[0] < p.hours[1])) out.push('手機的 proactive.hours 要是兩個 0–24 的整數，起 < 迄')
          if (p.reasons !== undefined && !(Array.isArray(p.reasons) && p.reasons.length > 0 && p.reasons.every((r) => typeof r === 'string' && r.trim()))) out.push('手機的 proactive.reasons 要是非空字串的清單')
        }
      }
      if (raw.people !== undefined) {
        if (!isObj(raw.people)) out.push('手機的 people 要是以人物 id 為鍵的物件')
        else
          for (const [id, v] of Object.entries(raw.people)) {
            if (!world.characters[id]) out.push(`手機的 people 的 ${id} 不是世界包的人物`)
            if (!isObj(v)) {
              out.push(`手機的 people.${id} 要是物件`)
              continue
            }
            if (v.perDay !== undefined && (num(v.perDay) === undefined || num(v.perDay)! < 0 || num(v.perDay)! > 24)) out.push(`手機的 people.${id}.perDay 要是 0–24 的數`)
            if (v.reasons !== undefined && !(Array.isArray(v.reasons) && v.reasons.length > 0 && v.reasons.every((r) => typeof r === 'string' && r.trim()))) out.push(`手機的 people.${id}.reasons 要是非空字串的清單`)
          }
      }
    }
  }
  const start = world.start?.modules?.[PHONE_ID]
  if (start !== undefined) {
    if (!isObj(start)) out.push('開局的手機資料要是物件')
    else if (start.contacts !== undefined) {
      if (!Array.isArray(start.contacts)) out.push('開局的手機 contacts 要是人物 id 的清單')
      else
        for (const id of start.contacts) {
          if (typeof id !== 'string' || !world.characters[id]) out.push(`開局的手機聯絡人 ${typeof id === 'string' ? id : JSON.stringify(id)} 不是世界包的人物`)
        }
    }
  }
  return out
}
