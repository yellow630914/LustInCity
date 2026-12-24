// M6-support 的驗收測試（dev/work/M6-support.md；ADR 0045 §6）：economy 的查詢 canPay、majorAmount。
// 魔都迷途的開局：現金 300、微信錢包 150、銀行卡 2650（共 3100），majorAmount 3000。

import { describe, expect, it } from 'vitest'
import { economyModule } from '../src/modules/common/economy'
import { resolveCommands } from '../src/pipeline/resolve'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { testSession } from './helpers'

const any = (x: unknown) => x as any

function stage(world?: (w: any) => any) {
  return testSession({ intent: '{"commands":[]}', narration: '…', extraction: '{}' }, [economyModule], world ? { world } : {}).session
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
let n = 0
const spend = (s: Session, params: Record<string, unknown>) =>
  resolveCommands(s, [any({ id: `intent.spend.${++n}`, type: 'spend', params: { what: '東西', ...params }, source: 'intent', tier: 2 })], { ambient: false })

/** spend 被拒絕的那一行去掉「花錢：」 */
const reasonOf = (s: Session, params: Record<string, unknown>) => {
  const r = spend(s, params)
  expect(r.rejected).toHaveLength(1)
  return r.rejected[0]!.replace(/^花錢：/, '')
}

describe('economy.canPay', () => {
  it('付得起回傳 null', () => {
    const s = stage()
    expect(q(s, 'economy.canPay', 100)).toBeNull()
    expect(q(s, 'economy.canPay', 3100)).toBeNull()
  })

  it('錢不夠：理由和 spend 被拒絕的理由相同', () => {
    const s = stage()
    const reason = q(s, 'economy.canPay', 5000)
    expect(typeof reason).toBe('string')
    expect(reason).toBe(reasonOf(s, { amount: 5000 }))
  })

  it('指定帳戶、金額不對、帳戶不認得：理由都和 spend 相同', () => {
    const s = stage()
    expect(q(s, 'economy.canPay', 5000, 'cash')).toBe(reasonOf(s, { amount: 5000, account: 'cash' }))
    // 指定帳戶不夠、別的帳戶補得上的付得起（AI-07）
    expect(q(s, 'economy.canPay', 500, 'cash')).toBeNull()
    expect(q(s, 'economy.canPay', -3)).toBe(reasonOf(s, { amount: -3 }))
    expect(q(s, 'economy.canPay', 'abc')).toBe(reasonOf(s, { amount: 'abc' }))
    expect(q(s, 'economy.canPay', 10, 'nope_account')).toBe(reasonOf(s, { amount: 10, account: 'nope_account' }))
  })

  it('查詢不改狀態', () => {
    const s = stage()
    const before = s.state.events.length
    q(s, 'economy.canPay', 5000)
    q(s, 'economy.majorAmount')
    expect(s.state.events.length).toBe(before)
  })
})

describe('economy.majorAmount', () => {
  it('魔都迷途是 3000；世界包沒有設定時 null', () => {
    expect(q(stage(), 'economy.majorAmount')).toBe(3000)
    const s = stage((w) => {
      const eco = { ...w.modules.economy }
      delete eco.majorAmount
      return { ...w, modules: { ...w.modules, economy: eco } }
    })
    expect(q(s, 'economy.majorAmount')).toBeNull()
  })
})
