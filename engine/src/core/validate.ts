// 驗證器的硬性規則（16 章 §1）。
// 年齡以結構保證：角色實體的 age 是必填欄位，未滿 18 一律拒絕，不自動修正。
// 依 16 章 §1.2，prompt 裡不放任何反面字眼；這裡是唯一把關的地方。

export const MIN_AGE = 18

export interface AgeCheck {
  ok: boolean
  reason?: string
}

export function checkAge(age: unknown): AgeCheck {
  if (typeof age !== 'number' || !Number.isFinite(age)) return { ok: false, reason: '缺少年齡' }
  if (age < MIN_AGE) return { ok: false, reason: `年齡 ${age} 未滿 ${MIN_AGE}` }
  return { ok: true }
}
