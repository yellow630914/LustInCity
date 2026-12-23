// 從一句話裡認出「每隔一段時間給多少」（工單 M9-income §6.1）：只幫忙先填表，玩家看過才按，不求全對。純函式。

import type { ExpenseEvery } from './types'

export interface Deal {
  amount?: number
  every?: Extract<ExpenseEvery, 'week' | 'month'>
  /** 每月幾號（1–31） */
  dueDay?: number
}

const WEEKLY = /每\s*個?\s*(週|周|禮拜|星期)/
const MONTHLY = /每\s*個?\s*月|按月|月付/

const DIGITS: Record<string, number> = { 零: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
const UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }
const SCALE: Record<string, number> = { 千: 1000, k: 1000, K: 1000, 萬: 10000 }

/** 中文數字 → 數字（三千、一萬二、兩千五、一百零五） */
function chinese(text: string): number {
  let total = 0
  let section = 0
  let pending = 0
  /** 上一個單位；「一萬二」的二是二千，「兩百零五」的五是五 */
  let unit = 1
  for (const c of text) {
    if (c === '零') unit = 1
    else if (c in DIGITS) pending = DIGITS[c]!
    else if (c in UNITS) {
      unit = UNITS[c]!
      section += (pending || 1) * unit
      pending = 0
    } else if (c === '萬') {
      total += (section + pending || 1) * 10000
      unit = 10000
      section = 0
      pending = 0
    }
  }
  return total + section + pending * (unit >= 100 ? unit / 10 : 1)
}

/** 後面接這些字的數字是日子、次數、人數與東西的數量，不是錢 */
const NOT_MONEY = /^\s*(號|日|月|週|周|天|年|人|次|歲|點|時|個|位|:|：|張|件|份|套|支|瓶|盒|條|台(?!幣)|雙|本|杯|顆|部|間|輛|場|晚|成|小時|分鐘)/

interface Found {
  value: number
  /** 寫了幣別（¥、元、塊） */
  marked: boolean
  at: number
}

function amounts(text: string): Found[] {
  const out: Found[] = []
  /** 在 [at, end) 寫的一個數字 */
  const add = (at: number, end: number, value: number) => {
    const rest = text.slice(end)
    if (NOT_MONEY.test(rest)) return
    const n = Math.round(value)
    if (n >= 1 && Number.isSafeInteger(n)) out.push({ value: n, marked: /[¥￥$]\s*$/.test(text.slice(0, at)) || /^\s*(元|塊)/.test(rest), at })
  }
  // 「1萬5」「3千5百」：單位後面接的那一截一起算
  for (const m of text.matchAll(/(\d[\d,，]*(?:\.\d+)?)(?:(\s*[萬千kK])(?:(\d+|[一二兩三四五六七八九])([千百])?)?)?/g)) {
    const scale = m[2] ? SCALE[m[2].trim()]! : 1
    const base = Number(m[1]!.replace(/[,，]/g, '')) * scale
    const tail = m[3]
    const end = m.index + m[0].length
    // 尾巴後面接「號」「次」之類的，那一截不是錢
    if (tail === undefined || NOT_MONEY.test(text.slice(end))) {
      add(m.index, m.index + m[1]!.length + (m[2]?.length ?? 0), base)
      continue
    }
    const n = DIGITS[tail] ?? Number(tail)
    add(m.index, end, base + (m[4] ? n * UNITS[m[4]]! : tail.length > 1 ? n : (n * scale) / 10))
  }
  for (const m of text.matchAll(/[零一二兩三四五六七八九十百千萬]+/g)) {
    // 「3 千」的千已經和阿拉伯數字一起算過
    if (/\d\s*$/.test(text.slice(0, m.index))) continue
    // 單一個「一」「三」多半不是錢：要有單位，或後面寫了幣別
    if (/[十百千萬]/.test(m[0]) || /^\s*(元|塊)/.test(text.slice(m.index + m[0].length))) add(m.index, m.index + m[0].length, chinese(m[0]))
  }
  return out.sort((a, b) => a.at - b.at)
}

function dayOfMonth(text: string): number | undefined {
  const m = /(\d{1,2})\s*[號日]|([一二三四五六七八九十]{1,3})\s*號/.exec(text)
  if (!m) return undefined
  const n = m[1] ? Number(m[1]) : chinese(m[2]!)
  return n >= 1 && n <= 31 ? n : undefined
}

export function readDeal(text: string): Deal {
  const every = MONTHLY.test(text) ? 'month' : WEEKLY.test(text) ? 'week' : undefined
  const found = amounts(text)
  const amount = (found.find((x) => x.marked) ?? found[0])?.value
  const dueDay = dayOfMonth(text)
  return { ...(amount !== undefined ? { amount } : {}), ...(every ? { every } : {}), ...(dueDay !== undefined ? { dueDay } : {}) }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 主角是給錢的那一方：句子以主角起頭（不是接受、讓別人給），說到錢的那一小句寫了「給／付給／轉給／匯給〈別人〉」 */
function paysOthers(text: string, names: readonly string[]): boolean {
  const me = ['主角', ...names.filter(Boolean)].map(escape).join('|')
  if (!new RegExp(`^\\s*(?:${me})`).test(text) || /讓|接受|收下|收取|收到|被/.test(text)) return false
  const self = `(?:${me}|她|我)`
  if (new RegExp(`[給到]\\s*${self}`).test(text)) return false
  // 給、付給、轉給、匯給後面不是錢（數字、金額）也不是虛詞：是另一個人
  const other = new RegExp(`(?:付給|轉給|匯給|給(?!付))(?!\\s*(?:${self}|[\\d零一二兩三四五六七八九十百千萬¥￥$]|的|了|過|予))`)
  return text.split(/[，,。；;]/).some((c) => other.test(c) && (amounts(c).length > 0 || /錢|費|每|按月/.test(c)))
}

/** 還錢的說法（「還說不用回報」的還不算） */
const REPAYS = /[償歸]還|還(?:錢|款|給|清|債|他|她|\s*[¥￥$\d零一二兩三四五六七八九十百千萬])/

/** 正文裡的重大決定是不是「別人每隔一段時間給主角錢」：要有週期與給錢的字；主角付出去的不算。names：主角的名字 */
export function isIncomeDeal(text: string, names: readonly string[] = []): boolean {
  if (!readDeal(text).every || !/[給付轉匯養]|贊助|資助/.test(text)) return false
  if (paysOthers(text, names)) return false
  return (!/房租|月費|會員費/.test(text) && !REPAYS.test(text)) || /給(主角|她)/.test(text)
}
