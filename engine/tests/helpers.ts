import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AiRouter, defaultAiConfig } from '../src/ai/router'
import { createFakeProvider, type FakeReply } from '../src/ai/fake'
import { defaultPromptSet } from '../src/prompts/defaults'
import { createSession, newGameFromWorld, type Session } from '../src/pipeline/session'
import { allEvents, lineageOf, saveGame, stateAt } from '../src/pipeline/timeline'
import { expect } from 'vitest'
import { loadWorld } from '../src/world/load'
import type { TaskId } from '../src/prompts/types'
import type { GameModule } from '../src/kernel/types'
import type { GameState } from '../src/core/state'
import type { World } from '../src/world/types'
import { ENERGY_FIXTURE_ID, type EnergyFixtureState } from '../src/testing/fixtures'

export const dataPath = (p: string) => resolve(import.meta.dirname, '../src/worlds/lustincity/data', p)
export const readJson = (p: string) => JSON.parse(readFileSync(p, 'utf8'))

/** 測試預設的存檔種子（測試結果固定；要隨機種子的性質測試自己給） */
export const TEST_SEED = 20251216

/**
 * 測試用 Session：魔都迷途的世界包、預設提示詞組、假的 AI 服務，加上要測的模組。
 * opts.seed：存檔種子（預設 TEST_SEED）；opts.world：改世界（例：換曆法）。
 * 主角的描述預設當作已經抄進部位（partWork.seeded）：不然每個測試的第一輪最後都會多一次 summarization（ADR 0048）；
 * 要測那一次時用 opts.unsorted
 */
export function testSession(replies: Partial<Record<TaskId, FakeReply>>, modules: GameModule[] = [], opts: { seed?: number; world?: (w: World) => World; unsorted?: boolean } = {}) {
  const loaded = loadWorld([readJson(dataPath('base.json')), readJson(dataPath('worldbook.json'))]).world
  const world = opts.world ? opts.world(loaded) : loaded
  const fake = createFakeProvider(replies, 'anthropic')
  const ai = new AiRouter(defaultAiConfig(), [fake])
  const state = newGameFromWorld(world, { seed: opts.seed ?? TEST_SEED })
  if (!opts.unsorted) state.protagonist.partWork = { notes: [], steps: {}, seeded: true }
  return { session: createSession({ world, prompts: defaultPromptSet(), ai, modules, state }), fake }
}

/** 存檔（JSON）→ 讀檔：同一個世界、提示詞組與 AI，模組照原 session */
export function saveAndLoad(s: Session): Session {
  const data = JSON.parse(JSON.stringify(saveGame(s))) as ReturnType<typeof saveGame>
  return createSession({ world: s.world, prompts: s.prompts, ai: s.ai, modules: s.kernel.modules.filter((m) => m.tier !== 'core'), state: data.state, timeline: data.timeline })
}

/** 測試模組（src/testing/fixtures.ts）的精力 */
export const energy = (s: { state: Pick<GameState, 'modules'> }) => (s.state.modules[ENERGY_FIXTURE_ID] as EnergyFixtureState).energy

/** 結果相關的狀態（不含事件日誌與序號）：重播一致（INV-3）比的就是這些 */
export const coreOf = (st: GameState) => ({ turn: st.turn, time: st.time, protagonist: st.protagonist, locationId: st.locationId, facts: st.facts, npcs: st.npcs, records: st.records, narrative: st.narrative, pending: st.pending, scene: st.scene, seed: st.seed, modules: st.modules })

/** 每一個分支都能從根重播出它最新的狀態（INV-3 在分支上的版本） */
export function eachBranchReplays(s: Session) {
  const all = allEvents(s)
  for (const b of s.timeline.branches) {
    const lin = lineageOf(s.timeline, all, b.id)
    const tip = lin.at(-1)?.seq ?? s.timeline.root.seq
    // 根已經包含 root.seq 以前的事件（舊存檔讀進來時的狀態）
    const fromRoot = s.kernel.replay(s.timeline.root.state, lin.filter((e) => e.seq > s.timeline.root.seq))
    expect(coreOf(fromRoot), b.id).toEqual(coreOf(stateAt(s, b.id, tip)))
  }
}
