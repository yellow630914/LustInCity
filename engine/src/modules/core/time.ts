// core.time：遊戲時間只由引擎推進，而且只會前進（01 章 §4.2、INV-4）。
//
// - 寫正文之前（意圖解析、介面）：玩家要等待、休息、做一段時間的事 → wait（判定類的行動，一次最多 WAIT_MAX 分鐘）。
// - 寫正文之後（萃取）：正文寫出來就是結果（ADR 0007）。正文裡過了多少時間，萃取的「時空」一段照正文記錄成
//   advance_time（只做結構檢查：看得懂、時間不倒退；不設上限）。萃取送來 wait 時也改用 advance_time 記錄。

import type { GameModule, ModuleContext } from '../../kernel'
import { calendarDate, dayNumberOf, dayStart, echo, formatDuration, formatWorldTime, GAME_TIME_MAX, MINUTES_PER_DAY, parseClock, parseDayRef } from '../../kernel'

/** 一次等待的上限（分鐘）：寫正文之前的合理性限制；萃取照正文記錄，不受這個限制 */
export const WAIT_MAX = 720

const has = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== ''

/** 時間不能倒退的理由：同一天只寫時刻（01 章 §3.4 的範例），跨日寫「第 N 天（週X）HH:MM」 */
function backwards(ctx: ModuleContext, until: number, now: number, fromNarration: boolean): string {
  const cal = ctx.world.calendar
  const same = dayNumberOf(until) === dayNumberOf(now)
  const at = (t: number) => (same ? calendarDate(cal, t).clock : formatWorldTime(cal, t))
  // since 是正文開始的時刻（判定完的時間），不是這一輪開始的時間（P-12）
  return fromNarration ? `時間不能倒退（正文寫的是 ${at(until)}，這段正文從 ${at(now)} 開始）` : `時間不能倒退（寫的是 ${at(until)}，現在已經 ${at(now)}）`
}

/**
 * advance_time 的參數 → 推進到的遊戲時間。
 * - until：遊戲時間（分鐘，引擎內部用）。
 * - time（＋day）：正文結束時的時刻。沒有寫 day 時取「今天或明天的這個時刻」裡離正文開始最近的那一個
 *   （例：23:30 開始、寫 01:00 → 明天 01:00；21:40 開始、寫 21:00 → 今天 21:00，時間倒退）。剛好一樣近（差 12 小時）時取明天：
 *   往回的那一個一定是倒退（BND-2）。
 * - minutes：經過的分鐘數。
 * - since：正文開始的時刻（記帳時填判定摘要的時間）。早於它才算倒退；介於它和現在之間（這一輪的其他指令已經推進過頭）
 *   不算錯，只是不再推進。沒有寫時就是現在。
 * 結構檢查：推進到的時間要是整數、不超過 GAME_TIME_MAX（BND-1：超出安全整數之後時間會停住）。不是劇情上的上限。
 */
export function advanceTarget(ctx: ModuleContext, p: Record<string, unknown>): { ok: true; until: number } | { ok: false; reason: string } {
  const cal = ctx.world.calendar
  const since = Number(p.since)
  const fromNarration = has(p.since) && Number.isFinite(since)
  const now = fromNarration ? Math.min(Math.round(since), ctx.state.time) : ctx.state.time
  let until: number
  if (has(p.until)) {
    const n = Number(p.until)
    if (!Number.isFinite(n)) return { ok: false, reason: '看不懂時間' }
    until = Math.round(n)
  } else if (has(p.time)) {
    const minute = parseClock(p.time)
    if (minute === undefined) return { ok: false, reason: `看不懂時刻「${echo(p.time)}」` }
    if (has(p.day)) {
      const day = parseDayRef(cal, p.day, now, minute)
      if (day === undefined) return { ok: false, reason: `看不懂日子「${echo(p.day)}」` }
      until = dayStart(day) + minute
    } else {
      const today = dayStart(dayNumberOf(now)) + minute
      if (today >= now) until = today
      else {
        // 早於現在：看成明天的這個時刻比較近（或一樣近），就是跨過了午夜；否則是時間倒退
        const tomorrow = today + MINUTES_PER_DAY
        until = tomorrow - now <= now - today ? tomorrow : today
      }
    }
  } else if (has(p.minutes)) {
    const m = Math.round(Number(p.minutes))
    if (!Number.isFinite(m)) return { ok: false, reason: '看不懂經過了多久' }
    until = now + m
  } else return { ok: false, reason: '沒有寫時間' }
  if (!Number.isSafeInteger(until) || Math.abs(until) > GAME_TIME_MAX) return { ok: false, reason: '時間超出遊戲能記錄的範圍' }
  if (until < now) return { ok: false, reason: backwards(ctx, until, now, fromNarration) }
  return { ok: true, until }
}

export const timeModule: GameModule = {
  id: 'core.time',
  name: '時間',
  tier: 'core',
  chapter: '01 章 §4.2',
  events: {
    time_advanced: {
      reduce(state, e) {
        const m = Number(e.payload.minutes ?? 0)
        if (Number.isFinite(m) && m > 0) state.time += m
      },
      // 萃取照正文記下的時間流逝列在本輪變化。時間只會前進、tick 已經跑過，所以不能撤銷；記錯時重生成正文
      summary: (e, ctx) =>
        e.source === 'extraction' ? `時間過了 ${formatDuration(Number(e.payload.minutes))}（現在 ${formatWorldTime(ctx.world.calendar, ctx.state.time)}）` : null,
      icon: 'hourglass',
    },
  },
  commands: [
    {
      type: 'wait',
      tier: 1,
      label: '等待',
      description: '花一段時間做某件事、等待或休息',
      params: { minutes: `分鐘數（1–${WAIT_MAX}）`, activity: '做什麼' },
      // 寫正文之前由引擎決定花多久；萃取送來時改用 advance_time 照正文記錄
      judged: true,
      recordAs: (cmd) => ({ ...cmd, type: 'advance_time', params: { minutes: cmd.params.minutes } }),
      validate(_ctx, cmd) {
        const m = Math.round(Number(cmd.params.minutes))
        if (!Number.isFinite(m) || m < 1) return { ok: false, severity: 'reject', reason: '時間無效' }
        return { ok: true }
      },
      plausibility(_ctx, cmd) {
        const m = Math.round(Number(cmd.params.minutes))
        if (m > WAIT_MAX) return { ok: false, severity: 'clamp', reason: `一次最多 ${WAIT_MAX} 分鐘`, fixed: { ...cmd, params: { ...cmd.params, minutes: WAIT_MAX } } }
        return { ok: true }
      },
      resolve(ctx, cmd, out) {
        const m = Math.round(Number(cmd.params.minutes))
        ctx.emit('time_advanced', { minutes: m })
        const act = String(cmd.params.activity ?? '').trim()
        out.facts.push(`過了 ${m} 分鐘${act ? `（${act}）` : ''}`)
      },
    },
    {
      // 萃取的時空同步（ADR 0007）：正文裡過了多少時間就記多少，不設上限；只檢查看得懂、時間不倒退
      type: 'advance_time',
      tier: 2,
      label: '時間',
      description: '正文裡時間過去了（照正文記錄）',
      params: { time: '正文結束時的時刻 HH:MM', day: '跨日時寫第幾天', minutes: '或寫經過的分鐘數', since: '正文開始的遊戲時間（記帳時填）' },
      sources: ['extraction'],
      unlisted: true,
      // 照正文同步：場景模式的指令清單不限制它（P-1、ADR 0014）
      sync: true,
      validate(ctx, cmd) {
        const r = advanceTarget(ctx, cmd.params)
        if (!r.ok) return { ok: false, severity: 'reject', reason: r.reason }
        const fixed = { until: r.until }
        return JSON.stringify(cmd.params) === JSON.stringify(fixed) ? { ok: true } : { ok: false, severity: 'clamp', reason: '換算成遊戲時間', fixed: { ...cmd, params: fixed } }
      },
      resolve(ctx, cmd) {
        const m = Number(cmd.params.until) - ctx.state.time
        if (m > 0) ctx.emit('time_advanced', { minutes: m })
      },
    },
  ],
}
