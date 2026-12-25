// packs/ 裡的完整世界包（給玩家匯入）：匯入沒有問題、開關就換世界、兩個劇本都開得了局；開局就在職（start.modules.organization.members）。
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { stateSections } from '../src/pipeline/context'
import { worldProblems } from '../src/pipeline/session'
import { saveGame } from '../src/pipeline/timeline'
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
    if (process.env.SHOW) console.log(told.replace(/\\n/g, '\n'))
    for (const x of ['德昌商貿', '1,000,000']) expect(told).toContain(x)
    expect(JSON.parse(JSON.stringify(saveGame(s))).characters).toHaveLength(20)
  })

  it('對不到的組織、職位略過並回報；沒有寫就沒有工作', () => {
    const w = world()
    any(w.start).modules.organization = { members: [{ org: 'org_dechang', position: 'x' }, { org: 'none' }, 3] }
    expect(JSON.stringify(worldProblems(w, lustincity.modules))).toContain('開局的工作有 3 筆')
    expect(any(start(w).state.modules).organization.members).toEqual([])
    expect(any(start(mergePacks(structuredClone(builtin))).state.modules).organization.members).toEqual([])
  })
})
