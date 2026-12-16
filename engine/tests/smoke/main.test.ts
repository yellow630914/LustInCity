// 冒煙測試（dev/test-harness.md「冒煙」）：假的 AI 服務，跑主幹流程。
// 世界觀定義 → 開局 → 幾輪輸入（含移動）→ 存檔（JSON）→ 讀檔 → 再一輪 → 事件日誌重播一致。

import { describe, expect, it } from 'vitest'
import { AiRouter, defaultAiConfig } from '../../src/ai/router'
import { createFakeProvider } from '../../src/ai/fake'
import { defaultPromptSet } from '../../src/prompts/defaults'
import { createSession, newGameFromWorld } from '../../src/pipeline/session'
import { runTurn } from '../../src/pipeline/turn'
import { loadWorld } from '../../src/world/load'
import { WORLDS } from '../../src/worlds'
import type { GameState } from '../../src/core/state'

describe('冒煙：每一套世界觀的主幹流程', () => {
  for (const def of Object.values(WORLDS)) {
    it(`${def.name}（${def.id}）`, async () => {
      // 1. 世界觀定義可以載入
      const { world, problems } = loadWorld(def.packs)
      expect(problems).toEqual([])
      const ai = () => {
        let n = 0
        const fake = createFakeProvider({
          intent: () => (++n === 2 ? JSON.stringify({ commands: [{ type: 'move', params: { to: Object.keys(world.locations).find((id) => id !== world.start?.locationId) } }] }) : '{"commands":[]}'),
          narration: '霓虹在雨裡暈開。'.repeat(10),
          extraction: '{"narrativeLine":"一輪過去","characters":[],"facts":["測試事實"]}',
        }, 'anthropic')
        return new AiRouter(defaultAiConfig(), [fake])
      }
      // 2. 開局
      const s = createSession({ world, prompts: defaultPromptSet(), ai: ai(), modules: def.modules, state: newGameFromWorld(world) })
      const base = structuredClone(s.state) // 開局狀態（含模組狀態），重播的起點
      const t0 = s.state.time
      // 3. 三輪（第二輪移動）
      for (const input of ['看看四周', '換個地方', '']) await runTurn(s, input)
      expect(s.state.turn).toBe(3)
      expect(s.state.narrative).toHaveLength(3)
      expect(s.state.records).toHaveLength(3)
      expect(s.state.locationId).not.toBe(world.start?.locationId)
      expect(s.state.time).toBeGreaterThan(t0)
      // 4. 存檔 → 讀檔 → 再一輪
      const saved = JSON.parse(JSON.stringify(s.state)) as GameState
      const s2 = createSession({ world, prompts: defaultPromptSet(), ai: ai(), modules: def.modules, state: saved })
      await runTurn(s2, '繼續')
      expect(s2.state.turn).toBe(4)
      // 5. 事件日誌重播得到一樣的核心狀態
      const replayed = s2.kernel.replay(base, s2.state.events)
      expect(replayed.time).toBe(s2.state.time)
      expect(replayed.locationId).toBe(s2.state.locationId)
      expect(replayed.facts).toEqual(s2.state.facts)
      expect(replayed.modules).toEqual(s2.state.modules)
    })
  }
})
