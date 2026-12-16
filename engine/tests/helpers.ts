import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AiRouter, defaultAiConfig } from '../src/ai/router'
import { createFakeProvider, type FakeReply } from '../src/ai/fake'
import { defaultPromptSet } from '../src/prompts/defaults'
import { createSession, type Session } from '../src/pipeline/session'
import { saveGame } from '../src/pipeline/timeline'
import { loadWorld } from '../src/world/load'
import type { TaskId } from '../src/prompts/types'
import type { GameModule } from '../src/kernel/types'
import type { GameState } from '../src/core/state'
import { ENERGY_FIXTURE_ID, type EnergyFixtureState } from '../src/testing/fixtures'

export const dataPath = (p: string) => resolve(import.meta.dirname, '../src/worlds/lustincity/data', p)
export const readJson = (p: string) => JSON.parse(readFileSync(p, 'utf8'))

export function testSession(replies: Partial<Record<TaskId, FakeReply>>, modules: GameModule[] = []) {
  const { world } = loadWorld([readJson(dataPath('base.json')), readJson(dataPath('worldbook.json'))])
  const fake = createFakeProvider(replies, 'anthropic')
  const ai = new AiRouter(defaultAiConfig(), [fake])
  return { session: createSession({ world, prompts: defaultPromptSet(), ai, modules }), fake }
}

/** 存檔（JSON）→ 讀檔：同一個世界、提示詞組與 AI，模組照原 session */
export function saveAndLoad(s: Session): Session {
  const data = JSON.parse(JSON.stringify(saveGame(s))) as ReturnType<typeof saveGame>
  return createSession({ world: s.world, prompts: s.prompts, ai: s.ai, modules: s.kernel.modules.filter((m) => m.tier !== 'core'), state: data.state, timeline: data.timeline })
}

/** 測試模組（src/testing/fixtures.ts）的精力 */
export const energy = (s: { state: Pick<GameState, 'modules'> }) => (s.state.modules[ENERGY_FIXTURE_ID] as EnergyFixtureState).energy
