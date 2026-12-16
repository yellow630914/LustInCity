// 冒煙測試（dev/test-harness.md「冒煙」）：假的 AI 服務，跑主幹流程。
// 世界觀定義 → 開局 → 幾輪輸入（含移動）→ 存檔（JSON）→ 讀檔 → 再一輪 → 事件日誌重播一致
// → 玩家確認（存讀檔後還在、確認後執行）→ 重生成正文與重新判定（判定不變、版本可切換）。

import { describe, expect, it } from 'vitest'
import { AiRouter, defaultAiConfig } from '../../src/ai/router'
import { createFakeProvider, inSequence } from '../../src/ai/fake'
import { defaultPromptSet } from '../../src/prompts/defaults'
import { createSession, newGameFromWorld } from '../../src/pipeline/session'
import { answerCommand, turnChanges, undoChange } from '../../src/pipeline/changes'
import { saveGame } from '../../src/pipeline/timeline'
import { regenerateTurn, rejudgeTurn, runTurn, switchVersion, turnVersions } from '../../src/pipeline/turn'
import { loadWorld } from '../../src/world/load'
import { WORLDS } from '../../src/worlds'
import { FIXTURE_MODULES } from '../../src/testing/fixtures'
import type { GameState } from '../../src/core/state'

const core = (st: GameState) => ({ turn: st.turn, time: st.time, locationId: st.locationId, facts: st.facts, npcs: st.npcs, records: st.records, narrative: st.narrative, pending: st.pending, modules: st.modules })
const roundTrip = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T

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
      const saved = roundTrip(saveGame(s))
      const s2 = createSession({ world, prompts: defaultPromptSet(), ai: ai(), modules: def.modules, ...saved })
      await runTurn(s2, '繼續')
      expect(s2.state.turn).toBe(4)
      // 5. 事件日誌重播得到一樣的狀態（輪次、正文、紀要、人物、模組）
      expect(core(s2.kernel.replay(base, s2.state.events))).toEqual(core(s2.state))
    })

    it(`${def.name}（${def.id}）：玩家確認、撤銷、重生成正文與重新判定`, async () => {
      const { world } = loadWorld(def.packs)
      const fake = createFakeProvider({
        intent: inSequence('{"commands":[{"type":"sign_contract","params":{}}]}', '{"commands":[]}'),
        narration: inSequence('第一版正文。'.repeat(10), '第二版正文。'.repeat(10), '第三版正文。'.repeat(10)),
        extraction: '{"narrativeLine":"一輪過去","characters":[],"facts":["測試事實"],"commands":[{"type":"modify_energy","params":{"delta":-10}}]}',
      }, 'anthropic')
      const modules = [...def.modules, ...FIXTURE_MODULES]
      const s = createSession({ world, prompts: defaultPromptSet(), ai: new AiRouter(defaultAiConfig(), [fake]), modules, state: newGameFromWorld(world) })
      const base = structuredClone(s.state)
      // 6. 簽約要確認：存成請求，存讀檔後還在
      const r1 = await runTurn(s, '我簽')
      expect(r1.pending).toHaveLength(1)
      const s2 = createSession({ world, prompts: defaultPromptSet(), ai: s.ai, modules, ...roundTrip(saveGame(s)) })
      expect(s2.state.pending).toEqual(s.state.pending)
      // 7. 確認後執行；本輪變化列出萃取的精力變化，可以撤銷
      const r2 = await runTurn(s2, '', { commands: [answerCommand(s2.state.pending[0]!.id, 'confirm')] })
      expect(r2.brief.facts).toContain('簽了約')
      expect(s2.state.pending).toEqual([])
      const drop = r2.changes.find((c) => c.text === '精力 -10')!
      expect(drop.undoable).toBe(true)
      expect(undoChange(s2, drop.eventId).ok).toBe(true)
      expect(turnChanges(s2).find((c) => c.eventId === drop.eventId)!.undone).toBe(true)
      // 8. 重生成正文：判定不變；重新判定：新的版本；版本可以切換
      const resolved = s2.state.events.filter((e) => e.turn === 2 && e.seq <= s2.state.events.find((x) => x.type === 'turn_resolved' && x.turn === 2)!.seq).map((e) => e.id)
      const r3 = await regenerateTurn(s2)
      expect(s2.state.events.filter((e) => e.turn === 2).slice(0, resolved.length).map((e) => e.id)).toEqual(resolved)
      expect(r3.brief).toEqual(r2.brief)
      await rejudgeTurn(s2)
      expect(turnVersions(s2).map((v) => v.kind)).toEqual(['original', 'regenerate', 'rejudge'])
      switchVersion(s2, turnVersions(s2)[0]!.versionId)
      expect(s2.state.narrative.at(-1)!.body).toContain('第二版正文')
      // 9. 目前分支的事件日誌重播一致
      expect(core(s2.kernel.replay(base, s2.state.events))).toEqual(core(s2.state))
    })
  }
})
