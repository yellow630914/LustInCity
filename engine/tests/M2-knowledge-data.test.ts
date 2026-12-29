// 工單 dev/work/M2-knowledge-data.md 的驗收測試：魔都迷途世界書的知識條目標好「只給敘事」、切得成知識片段、關鍵字觸發得到（ADR 0010）。
// 跑法（engine/）：npx vitest run tests/M2-knowledge-data.test.ts
//

import { describe, expect, it } from 'vitest'
import { AiRouter, defaultAiConfig } from '../src/ai/router'
import { createFakeProvider } from '../src/ai/fake'
import { defaultPromptSet } from '../src/prompts/defaults'
import { createSession, newGameFromWorld } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { loadWorld } from '../src/world/load'
import { selectLore } from '../src/world/lore'
import { lustincity } from '../src/worlds'
import { CHUNK_MAX, chunkLore } from '../src/world/knowledge'
import { NARRATOR_ONLY_NOTE } from '../src/world/lore'
import { fullPacks } from './helpers'

/* eslint-disable @typescript-eslint/no-explicit-any */
const any = (x: unknown) => x as any

const { world, problems } = loadWorld(fullPacks())
const entry = (id: string) => world.lore.find((e) => e.id === id)!
const triggerable = world.lore.filter((e) => e.enabled && !e.constant)
const isHeading = (l: string) => l.trimStart().startsWith('#')
const squash = (t: string) => t.replace(/\s/g, '')

/** 一般的玩家輸入（寫死）：黑話、塞壬各一句 */
const SLANG_INPUT = '她剛剛講的那些黑話，我一句都聽不懂。'
const SIREN_INPUT = '聽說 B3 那間醫美診所可以做療程，我想下去看看。'

describe('M2-knowledge-data：魔都迷途的知識條目', () => {
  it('世界包載入沒有問題', () => {
    expect(problems).toEqual([])
  })

  it('st28（塞壬）只給敘事；st27（四季國際中心）與其他條目不是', () => {
    expect(any(entry('st28')).audience).toBe('narrator')
    // M8：st28 拆出 st28_inner（會員區），另加培訓班的氛圍條目 siren_training，兩條都是主角不知道的內情
    const narratorOnly = ['st28', 'st28_inner', 'siren_training']
    for (const e of world.lore.filter((x) => !narratorOnly.includes(x.id))) expect(any(e).audience ?? 'all', e.id).toBe('all')
  })

  it('每一條會被觸發的條目都切得出片段：每段不超過上限、內容不遺失', () => {
    expect(triggerable.length).toBeGreaterThan(0)
    for (const e of triggerable) {
      const cs = chunkLore(e) as { id: string; text: string }[]
      expect(cs.length, e.id).toBeGreaterThan(0)
      for (const c of cs) {
        const body = c.text.split('\n').slice(1)
        expect([...body.filter((l) => !isHeading(l)).join('\n')].length, c.id).toBeLessThanOrEqual(CHUNK_MAX)
      }
      // 每一個非空行都在某一段裡（世界書沒有超過 CHUNK_MAX 的單行，不會被硬切）
      const all = squash(cs.map((c) => c.text.split('\n').slice(1).join('\n')).join('\n'))
      for (const l of e.content.split('\n').filter((x) => x.trim())) expect(all, `${e.id}：${l.slice(0, 20)}`).toContain(squash(l))
    }
  })

  it('st17（黑話）、st28（塞壬）的關鍵字在一般的玩家輸入裡觸發得到', () => {
    expect(selectLore(world, 'narration', SLANG_INPUT).triggered.map((e) => e.id)).toContain('st17')
    expect(selectLore(world, 'narration', SIREN_INPUT).triggered.map((e) => e.id)).toContain('st28')
  })

  it('實際的一輪：塞壬只送相關的片段，而且標明主角不知道', async () => {
    const fake = createFakeProvider({ intent: '{"commands":[]}', narration: '電梯往下沉。', extraction: '{}' }, 'anthropic')
    const s = createSession({ world, prompts: defaultPromptSet(), ai: new AiRouter(defaultAiConfig(), [fake]), modules: lustincity.modules, state: newGameFromWorld(world, { seed: 1 }) })
    const r = await runTurn(s, SIREN_INPUT)
    const units = r.prompts.narration.pack.memory.filter((u) => u.id.startsWith('kn:st28#'))
    expect(units.map((u) => u.id)).toContain('kn:st28#0')
    expect(units.length).toBeLessThanOrEqual(3)
    for (const u of units) expect(u.text.startsWith(NARRATOR_ONLY_NOTE)).toBe(true)
    expect(r.prompts.narration.pack.memory.some((u) => u.id === 'lore:st28')).toBe(false)
  })
})
