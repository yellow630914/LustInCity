// packs/ 裡的完整世界包（給玩家匯入）：匯入沒有問題、開關就換世界、兩個劇本都開得了局；開局就在職（start.modules.organization.members）。
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { stateSections } from '../src/pipeline/context'
import { worldProblems } from '../src/pipeline/session'
import { resolveCommands } from '../src/pipeline/resolve'
import { saveGame } from '../src/pipeline/timeline'
import { runTurn } from '../src/pipeline/turn'
import { mergePacks, sanitizeWorldPack } from '../src/world/pack'
import { applyStart } from '../src/world/start'
import type { World } from '../src/world/types'
import { lustincity } from '../src/worlds/lustincity'
import { testSession } from './helpers'

const NEGATIVE_AGE_WORDS = ['未成年', '幼態', '兒童', '蘿莉', '未滿']
const any = (x: unknown) => x as any
const text = readFileSync(new URL('../../packs/shen-yi-18f.json', import.meta.url), 'utf8')
const imported = sanitizeWorldPack(JSON.parse(text))
const builtin = lustincity.packs.map((p) => sanitizeWorldPack(p).pack)
const world = () => mergePacks(structuredClone([...builtin, imported.pack]))
const start = (w: World) => testSession({}, lustincity.modules, { world: () => w }).session
const open = (scenario?: string) => {
  const w = world()
  w.start = applyStart(w, scenario ? [{ id: scenario }] : [])
  return start(w)
}

describe('沈頤的世界包', () => {
  it('匯入沒有問題，也沒有多出世界資料的問題；沒有反面年齡字眼', () => {
    expect(imported.problems).toEqual([])
    const texts = (w: World) => worldProblems(w, lustincity.modules).map((p) => JSON.stringify(p))
    const before = texts(mergePacks(structuredClone(builtin)))
    expect(texts(world()).filter((p) => !before.includes(p))).toEqual([])
    // 開著它讀別的存檔時，常駐的世界概述不提這個劇本的人
    expect(imported.pack.setting).toBe(builtin[0]!.setting)
    expect(imported.pack.lore.some((l) => l.constant)).toBe(false)
    expect(NEGATIVE_AGE_WORDS.filter((x) => text.includes(x))).toEqual([])
  })

  it.each([[undefined, 'fsic_2316'], ['moved_in', 'fsic_2316'], ['the_offer', 'old_compound']])('劇本 %s：在職、欠債、住處都對', (id, home) => {
    const s = open(id)
    const m = any(s.state.modules)
    expect(s.state.protagonist).toMatchObject({ name: '沈頤', age: 22 })
    expect(s.state.locationId).toBe(home)
    expect(m.housing.homes.map((h: any) => h.place)).toEqual([home])
    expect(m.organization.members).toEqual([expect.objectContaining({ org: 'org_dechang', position: 'clerk', contract: 'job_dechang' })])
    expect(m.contract.contracts.find((c: any) => c.id === 'job_dechang').owed).toBe(1_000_000)
    expect(m.economy.expenses.some((e: any) => e.name === '房租')).toBe(id === 'the_offer')
    const told = JSON.stringify(stateSections(s, 'narration'))
    for (const x of ['德昌商貿', '1,000,000']) expect(told).toContain(x)
    expect(JSON.parse(JSON.stringify(saveGame(s))).characters).toHaveLength(20)
  })

  it.each([[true, []], [false, [2500]]])('一個月（上班：%s）：28 日領薪，月初扣 2500；沒錢就變成逾期帳單', async (works, overdue) => {
    const w = world()
    w.start = applyStart(w, [{ id: 'moved_in' }])
    const { session: s } = testSession({ narration: '（正文）', extraction: '{"narrativeLine":"過日子","characters":[],"facts":[]}' }, lustincity.modules, { world: () => w })
    const go = (type: string, params: Record<string, unknown> = {}) => resolveCommands(s, [{ id: `t${s.state.nextSeq}`, type, params, source: 'ui' } as never])
    const until = (t: number) => { while (s.state.time < t) go('wait', { minutes: Math.min(720, t - s.state.time) }) }
    for (let d = 1; d <= 30; d++) {
      until(d * 1440 + 9 * 60)
      if (!works || d % 7 > 4) continue
      go('move', { to: 'dechang_office' })
      go('work_shift')
      go('move', { to: 'fsic_2316' })
      go('rest', { minutes: 480 })
    }
    until(31 * 1440)
    const m = any(s.state.modules)
    expect(m.contract.contracts.find((c: any) => c.id === 'job_dechang').owed).toBe(997_500)
    expect((m.economy.bills ?? []).map((b: any) => b.amount)).toEqual(overdue)
    const pay = m.economy.ledger.filter((l: any) => l.ref === 'org_dechang').reduce((n: number, l: any) => n + l.amount, 0)
    if (works) expect(pay).toBeGreaterThan(3000)
    else expect(pay).toBe(0)
  }, 60_000)

  it.each(['moved_in', 'the_offer'])('劇本 %s 的第一段：墨小凝的樣子與內情都送給正文，內情不送給別的任務', async (id) => {
    const w = world()
    w.start = applyStart(w, [{ id }])
    const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: '（正文）', extraction: '{"narrativeLine":"聊天","characters":[],"facts":[]}' }, lustincity.modules, { world: () => w })
    await runTurn(s, '聽她說')
    const of = (task: string) => fake.calls.filter((c) => c.task === task).map((c) => JSON.stringify(c)).join()
    expect(of('narration')).toContain('公主切')
    expect(of('narration')).toContain('私底下叫他主人')
    for (const t of ['intent', 'extraction']) expect(of(t)).not.toContain('私底下叫他主人')
  })

  it('對不到的組織、職位略過並回報；沒有寫就沒有工作', () => {
    const w = world()
    any(w.start).modules.organization = { members: [{ org: 'org_dechang', position: 'x' }, { org: 'none' }, 3] }
    expect(JSON.stringify(worldProblems(w, lustincity.modules))).toContain('開局的工作有 3 筆')
    expect(any(start(w).state.modules).organization.members).toEqual([])
    expect(any(start(mergePacks(structuredClone(builtin))).state.modules).organization.members).toEqual([])
  })
})
