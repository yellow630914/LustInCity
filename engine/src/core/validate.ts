// 驗證器的硬性規則（16 章 §1）。
// 年齡以結構保證：
// - 世界包的角色與主角（作者寫的資料）：age 是必填欄位，未滿 18 一律拒絕（checkAge），不自動修正。
// - 存檔（讀檔、匯入）：裡面有一個人不合格就整份不開，不修正也不略過（ageProblem；ADR 0074）。
// - 敘事生成的新人物（萃取照正文建檔，ADR 0015）：缺少、看不懂或未滿 18 時補成 18 再建立（adultAge）；結果一定通過 checkAge。
// 依 16 章 §1.2，prompt 裡不放任何反面字眼；這裡是唯一把關的地方。

export const MIN_AGE = 18

export interface AgeCheck {
  ok: boolean
  reason?: string
}

/** 年齡：數字，或寫在文字裡的第一個數字（「25 歲」）；看不懂時 undefined */
export function parseAge(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  const m = typeof v === 'string' ? v.match(/\d+(?:\.\d+)?/) : null
  return m ? Number(m[0]) : undefined
}

/**
 * 玩家在畫面上填的年齡（ADR 0046 §3）：整段就是一個數字，可以帶「歲」。負號、好幾個數字、夾著別的字都是看不懂（undefined），
 * 由呼叫端整筆拒絕，不替玩家挑一個。AI 寫的用 parseAge（盡量讀，讀不出來就照 18；ADR 0015）
 */
export function typedAge(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  const m = typeof v === 'string' ? /^\s*(\d+(?:\.\d+)?)\s*歲?\s*$/.exec(v) : null
  return m ? Number(m[1]) : undefined
}

/**
 * 敘事生成的新人物的年齡（使用者決定 2026-12-16，ADR 0015）：照寫的年齡取整數；缺少、看不懂或未滿 18 時是 18。
 * 回傳值一定通過 checkAge
 */
export function adultAge(v: unknown): number {
  const n = parseAge(v)
  return n !== undefined && n >= MIN_AGE ? Math.floor(n) : MIN_AGE
}

/**
 * 年齡的硬性檢查。reason 是給人看的句子，只用正面寫法（「要 18 歲以上」），不用反面字眼（16 章 §1.2）：
 * 它會顯示在世界包、建角的畫面，模組把它當成指令的拒絕理由時也會進正文的 prompt（判定摘要的「沒有發生的行動」）
 */
export function checkAge(age: unknown): AgeCheck {
  if (typeof age !== 'number' || !Number.isFinite(age)) return { ok: false, reason: '缺少年齡' }
  if (age < MIN_AGE) return { ok: false, reason: `年齡要 ${MIN_AGE} 歲以上（寫的是 ${age}）` }
  return { ok: true }
}

/** 這些人裡第一個年齡不合格的：「名字」加上 checkAge 的理由；都合格時 null */
export function ageProblem(people: Iterable<{ id?: unknown; name?: unknown; age?: unknown } | undefined>): string | null {
  for (const p of people) {
    const age = checkAge(p?.age)
    if (!age.ok) return `「${String(p?.name || p?.id || '沒有名字的人')}」${age.reason}`
  }
  return null
}
