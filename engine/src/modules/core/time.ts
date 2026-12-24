// core.time：遊戲時間只由引擎推進，而且只會前進（01 章 §4.2、INV-4）。
//
// - 寫正文之前（意圖解析、介面）：玩家要等待、休息、做一段時間的事 → wait（判定類的行動）。
// - 寫正文之後（萃取）：正文寫出來就是結果（ADR 0007）。正文裡過了多少時間，萃取的「時空」一段照正文記錄成
//   advance_time（只做結構檢查：看得懂、時間不倒退；不設上限）。萃取送來 wait 時也改用 advance_time 記錄。
// - 一次等多久是故事上的判斷，寫在 wait 的參數說明（提示詞），程式不設上限（ADR 0019、0021）；意圖解析送的一次超過 30 天時先問玩家（ADR 0061）；
//   程式只擋結構上的問題：分鐘數看不懂或不是正的、推進後超出遊戲能記錄的時間（GAME_TIME_MAX）。
// - 玩家說「等到某天某時」：wait 寫 until（日子＋時刻），由引擎換算要等多久，AI 不自己算天數（ADR 0037 補充 2）。
//   結構檢查：看得懂、不早於現在（時間不倒退）、不超出 GAME_TIME_MAX。合不合理不檢查。
// - wait 推進的時間在 time_advanced 的 payload 標 wait: true（ADR 0043）：這段時間主角照常過日子，沒有在做有自己結算的事
//   （睡覺、移動、上班各自推進時間，不標）。別的模組要依這段時間結算作息時聽 time_advanced、只看標了 wait 的
//   （例：body 算跨過整夜的睡眠）。萃取的 advance_time 是照正文記錄，不標。

import type { GameModule, ModuleContext } from '../../kernel'
import { calendarDate, dayNumberOf, dayStart, echo, formatDuration, formatWorldTime, isGameTime, MINUTES_PER_DAY, moot, parseClock, parseDateTime, parseDayRef, splitDateTime } from '../../kernel'

/** wait 的分鐘數怎麼估：寫在參數說明（意圖解析看得到），不是程式的上限（ADR 0021） */
export const WAIT_MINUTES_HINT = '分鐘數（和 until 擇一。玩家說了多久就照玩家說的，沒說時依這件事通常花的時間估計，一般一次在 12 小時以內）'

/**
 * wait 的 until 怎麼寫：照玩家的話填日子與時刻，引擎換算分鐘（ADR 0037 補充 2）。
 * kernel 用「；」分開參數，這裡不用「；」（tests/prompt-limits.test.ts）
 */
export const WAIT_UNTIL_HINT =
  '等到什麼時候（玩家說「等到某天某時」時用它，不寫 minutes）。照玩家的話填日期，不要自己換算成分鐘或天數，引擎會算要等多久。寫成「日期 HH:MM」，日期照「日期與行程」的寫法（9/10、第 10 天、明天、週五），例：玩家說「等到九月十號早上」寫 9/10 08:00。玩家說週幾就寫週幾（「直到週日晚上」寫 週日 22:00），說今天、明天就照寫，玩家沒有說月份時不要自己換成月/日。只寫 HH:MM 是下一次到這個時刻。until 只寫日期與時刻：玩家說等到某件事發生（例：等她洗完澡、等雨停）時不寫 until，估計要多久，寫 minutes'

/** carry_on 什麼時候用、until 怎麼寫（AI-05） */
export const CARRY_ON_HINT = '照常過日子到某個時候：這段時間的上班、上課、回家睡覺由遊戲照排好的時間一天一天算，不另外送那些指令。玩家要跳過一段時間又說照常上班、上課、過日子時用它'
export const CARRY_ON_UNTIL_HINT = '到什麼時候，寫法和 wait 的 until 一樣。玩家說做某件事之前都照常過，就寫那件事的時間。沒說幾點時寫那天的 08:00'

/** 意圖解析的等待一次超過這麼久，先出確認卡問玩家（ADR 0061）。不是上限：按了確認就照跳 */
export const LONG_WAIT_DAYS = 30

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
 * wait 要等幾分鐘：until（日子＋時刻，parseDateTime）優先，否則 minutes。兩個都寫時照 until（玩家的話），minutes 不看。
 * 結構檢查：看得懂；until 要晚於現在（早於現在是時間倒退，等於現在是不用等）；推進後不超出 GAME_TIME_MAX。
 * 一次等多久不設上限（ADR 0021）
 */
export function waitSpan(ctx: ModuleContext, p: Record<string, unknown>): { ok: true; minutes: number } | { ok: false; reason: string } {
  const now = ctx.state.time
  if (has(p.until)) {
    const r = parseDateTime(ctx.world.calendar, p.until, now)
    if (!r.ok) return { ok: false, reason: r.part === 'clock' ? `看不懂要等到幾點「${echo(p.until)}」（時刻寫 HH:MM）` : `看不懂要等到哪一天「${echo(p.until)}」` }
    if (!isGameTime(r.at)) return { ok: false, reason: '時間超出遊戲能記錄的範圍' }
    if (r.at < now) return { ok: false, reason: backwards(ctx, r.at, now, false) }
    if (r.at === now) return { ok: false, reason: `寫的就是現在（${formatWorldTime(ctx.world.calendar, now)}），不用等` }
    return { ok: true, minutes: r.at - now }
  }
  const m = Math.round(Number(p.minutes))
  if (!Number.isFinite(m) || m < 1) return { ok: false, reason: '時間無效' }
  if (!isGameTime(now + m)) return { ok: false, reason: '時間超出遊戲能記錄的範圍' }
  return { ok: true, minutes: m }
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
 * back：正文寫的比它開始的時刻還早。
 * 結構檢查：推進到的時間要是整數、不超過 GAME_TIME_MAX（BND-1：超出安全整數之後時間會停住）。不是劇情上的上限。
 */
export function advanceTarget(ctx: ModuleContext, p: Record<string, unknown>): { ok: true; until: number } | { ok: false; reason: string; back?: true } {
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
  if (!isGameTime(until)) return { ok: false, reason: '時間超出遊戲能記錄的範圍' }
  if (until < now) return { ok: false, reason: backwards(ctx, until, now, fromNarration), ...(fromNarration ? { back: true as const } : {}) }
  return { ok: true, until }
}

export const timeModule: GameModule = {
  id: 'core.time',
  name: '時間',
  tier: 'core',
  chapter: '01 章 §4.2',
  events: {
    // { minutes, wait? }：wait 是 wait 指令推進的（ADR 0043）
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
      // 照常過好幾天有自己的指令：一次 wait 跳過去，班、課、薪水都不會算
      description: '花一段時間做某件事、等待或休息。玩家說照常過幾天、照常上班上課到某天時用 carry_on，不用 wait',
      params: { minutes: WAIT_MINUTES_HINT, until: WAIT_UNTIL_HINT, activity: '做什麼' },
      // 寫正文之前由引擎決定花多久；萃取送來時改用 advance_time 照正文記錄
      judged: true,
      // until 記成 advance_time 的 time＋day（正文結束的時刻；沒寫日子時取離正文開始最近的那一個）
      recordAs: (cmd) => {
        if (!has(cmd.params.until)) return { ...cmd, type: 'advance_time', params: { minutes: cmd.params.minutes } }
        const { day } = splitDateTime(cmd.params.until)
        return { ...cmd, type: 'advance_time', params: { time: cmd.params.until, ...(day ? { day } : {}) } }
      },
      // 只做結構檢查：看得懂、是正的（時間只會前進）、推進後不超出 GAME_TIME_MAX。一次等多久不設上限（ADR 0021）。
      // 寫了 until：換算成分鐘數（minutes 照 until 改寫），之後的步驟只看 minutes
      validate(ctx, cmd) {
        const r = waitSpan(ctx, cmd.params)
        if (!r.ok) return { ok: false, severity: 'reject', reason: r.reason }
        if (!has(cmd.params.until)) return { ok: true }
        const { until: _until, ...rest } = cmd.params
        return { ok: false, severity: 'clamp', reason: '換算成分鐘數', fixed: { ...cmd, params: { ...rest, minutes: r.minutes } } }
      },
      // 日期讀錯時一輪會跳掉大半年：跳很久的先問，玩家按確認才跳。按鈕送的不問（玩家自己選的）
      confirm(ctx, cmd) {
        const m = Math.round(Number(cmd.params.minutes))
        if (cmd.source !== 'intent' || !(m > LONG_WAIT_DAYS * MINUTES_PER_DAY)) return null
        const cal = ctx.world.calendar
        const to = calendarDate(cal, ctx.state.time + m)
        return {
          title: `一次跳過 ${Math.floor(m / MINUTES_PER_DAY)} 天`,
          summary: `時間會直接跳到 ${to.month} 月 ${to.day} 日（${formatWorldTime(cal, ctx.state.time + m)}）。`,
          consequences: ['這段時間的房租、帳單、合約照常到期'],
          always: true,
        }
      },
      resolve(ctx, cmd, out) {
        const m = Math.round(Number(cmd.params.minutes))
        ctx.emit('time_advanced', { minutes: m, wait: true })
        const act = String(cmd.params.activity ?? '').trim()
        // 和萃取推進時間的寫法一致（「1 天 1 小時」，P-10 i）
        out.facts.push(`過了 ${formatDuration(m)}${act ? `（${act}）` : ''}`)
      },
    },
    {
      // 玩家打字說照常過到某時（AI-05、ADR 0066）：班、課、睡覺由管線照貢獻點 routine 排（pipeline/dayplan.ts），這裡只看時間
      type: 'carry_on',
      tier: 1,
      label: '照常過日子',
      description: CARRY_ON_HINT,
      params: { until: CARRY_ON_UNTIL_HINT },
      sources: ['intent'],
      judged: true,
      validate(ctx, cmd) {
        if (!has(cmd.params.until)) return { ok: false, severity: 'reject', reason: '沒有寫要過到什麼時候' }
        const { scene } = ctx.state
        if (scene) return { ok: false, severity: 'reject', reason: `先結束${ctx.scene.def(scene.mode)?.label ?? '目前的場景'}` }
        const r = waitSpan(ctx, { until: cmd.params.until })
        return r.ok ? { ok: true } : { ok: false, severity: 'reject', reason: r.reason }
      },
      resolve(ctx, cmd, out) {
        const r = waitSpan(ctx, { until: cmd.params.until })
        if (r.ok) out.carryOn = ctx.state.time + r.minutes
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
        // 正文寫的時刻比它開始的時候還早：時鐘照舊，玩家沒有能做的
        if (!r.ok) return r.back ? moot(r.reason) : { ok: false, severity: 'reject', reason: r.reason }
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
