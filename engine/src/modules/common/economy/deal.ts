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

/** 後面接這些字的數字是日子、次數、人數，不是錢 */
const NOT_MONEY = /^\s*(號|日|月|週|周|天|年|人|次|歲|點|時|個|位|:|：)/

interface Found {
  value: number
  /** 寫了幣別（¥、元、塊） */
  marked: boolean
  at: number
}

function amounts(text: string): Found[] {
  const out: Found[] = []
  const add = (m: RegExpExecArray, value: number) => {
    const rest = text.slice(m.index + m[0].length)
    if (NOT_MONEY.test(rest)) return
    const n = Math.round(value)
    if (n >= 1 && Number.isSafeInteger(n)) out.push({ value: n, marked: /[¥￥$]\s*$/.test(text.slice(0, m.index)) || /^\s*(元|塊)/.test(rest), at: m.index })
  }
  for (const m of text.matchAll(/(\d[\d,，]*(?:\.\d+)?)(\s*[萬千kK])?/g)) add(m, Number(m[1]!.replace(/[,，]/g, '')) * (m[2] ? SCALE[m[2].trim()]! : 1))
  for (const m of text.matchAll(/[零一二兩三四五六七八九十百千萬]+/g)) {
    // 「3 千」的千已經和阿拉伯數字一起算過
    if (/\d\s*$/.test(text.slice(0, m.index))) continue
    // 單一個「一」「三」多半不是錢：要有單位，或後面寫了幣別
    if (/[十百千萬]/.test(m[0]) || /^\s*(元|塊)/.test(text.slice(m.index + m[0].length))) add(m, chinese(m[0]))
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

/** 正文裡的重大決定是不是「別人每隔一段時間給主角錢」：要有週期與給錢的字；主角付出去的不算 */
export function isIncomeDeal(text: string): boolean {
  if (!readDeal(text).every || !/[給付轉匯養]|贊助|資助/.test(text)) return false
  return !/房租|月費|會員費|還/.test(text) || /給(主角|她)/.test(text)
}
