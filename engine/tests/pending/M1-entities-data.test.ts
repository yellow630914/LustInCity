// 工單 dev/work/M1-entities-data.md 的驗收測試：魔都迷途的世界包給地點與角色加上別名（ADR 0009）。
// 跑法（engine/）：npx vitest run tests/pending/M1-entities-data.test.ts

import { describe, expect, it } from 'vitest'
import { AiRouter, defaultAiConfig } from '../../src/ai/router'
import { createFakeProvider } from '../../src/ai/fake'
import { ALIAS_MAX, ALIAS_MIN } from '../../src/kernel'
import { NPC_NAME_MAX, PLACE_NAME_MAX } from '../../src/modules/core'
import { createSession, moduleCtx, newGameFromWorld } from '../../src/pipeline/session'
import { defaultPromptSet } from '../../src/prompts/defaults'
import { loadWorld } from '../../src/world/load'
import { nameKey } from '../../src/world/names'
import { lustincity } from '../../src/worlds'

const { world, problems } = loadWorld(lustincity.packs)
const session = () =>
  createSession({ world, prompts: defaultPromptSet(), ai: new AiRouter(defaultAiConfig(), [createFakeProvider({}, 'anthropic')]), modules: lustincity.modules, state: newGameFromWorld(world) })
const len = (t: string) => [...t.replace(/\s/g, '')].length

describe('M1-entities-data：世界包的別名', () => {
  it('世界包載入沒有問題', () => {
    expect(problems).toEqual([])
  })

  it('名稱六個字以上的地點都有別名（玩家與正文很少說全名）；每個世界包角色都有別名（正文常用的稱呼）', () => {
    for (const l of Object.values(world.locations)) if (len(l.name) >= 6) expect(l.aliases?.length ?? 0, l.name).toBeGreaterThan(0)
    for (const c of Object.values(world.characters)) expect(c.aliases?.length ?? 0, c.name).toBeGreaterThan(0)
  })

  it('別名的格式：兩個字以上、不超過名稱的長度上限、每個實體最多 ALIAS_MAX 個、和自己的名稱不同', () => {
    const check = (name: string, aliases: string[] | undefined, max: number) => {
      expect(aliases?.length ?? 0, name).toBeLessThanOrEqual(ALIAS_MAX)
      for (const a of aliases ?? []) {
        expect([...nameKey(a)].length, `${name}：${a}`).toBeGreaterThanOrEqual(ALIAS_MIN)
        expect([...a].length, `${name}：${a}`).toBeLessThanOrEqual(max)
        expect(nameKey(a), `${name}：${a}`).not.toBe(nameKey(name))
      }
    }
    for (const l of Object.values(world.locations)) check(l.name, l.aliases, PLACE_NAME_MAX)
    for (const c of Object.values(world.characters)) check(c.name, c.aliases, NPC_NAME_MAX)
  })

  it('別名不撞名：地點之間、角色之間的名稱與別名（正規化後）都不重複；角色的別名不是主角的名字', () => {
    const unique = (items: { name: string; aliases?: string[] }[]) => {
      const seen = new Map<string, string>()
      for (const x of items) {
        for (const n of [x.name, ...(x.aliases ?? [])]) {
          const k = nameKey(n)
          expect(seen.get(k), `「${n}」（${x.name}）和「${seen.get(k)}」重複`).toBeUndefined()
          seen.set(k, x.name)
        }
      }
    }
    unique(Object.values(world.locations))
    unique(Object.values(world.characters))
    const pc = nameKey(world.start!.protagonist.name)
    for (const c of Object.values(world.characters)) for (const a of c.aliases ?? []) expect(nameKey(a), `${c.name}：${a}`).not.toBe(pc)
  })

  it('用別名找得到那一個地點與角色（開局就認得）', () => {
    const ctx = moduleCtx(session())
    for (const l of Object.values(world.locations)) for (const a of l.aliases ?? []) expect(ctx.entities.find('location', a).map((e) => e.id), a).toEqual([l.id])
    for (const c of Object.values(world.characters)) for (const a of c.aliases ?? []) expect(ctx.entities.find('npc', a).map((e) => e.id), a).toEqual([c.id])
  })
})
