// 一局遊戲的執行環境：狀態 + 世界 + 提示詞組 + AI 路由。

import type { AiRouter } from '../ai/router'
import { newGameState, type GameState, type NpcState } from '../core/state'
import type { PromptSet } from '../prompts/types'
import type { World } from '../world/types'
import { CommandRegistry, builtinCommands } from './resolve'

export interface Session {
  state: GameState
  world: World
  prompts: PromptSet
  ai: AiRouter
  commands: CommandRegistry
}

export function createSession(init: {
  world: World
  prompts: PromptSet
  ai: AiRouter
  state?: GameState
  commands?: CommandRegistry
}): Session {
  const state = init.state ?? newGameFromWorld(init.world)
  return {
    state,
    world: init.world,
    prompts: init.prompts,
    ai: init.ai,
    commands: init.commands ?? builtinCommands(),
  }
}

/** 依世界包的開局設定建立新遊戲。 */
export function newGameFromWorld(world: World): GameState {
  const start = world.start
  if (!start) throw new Error(`世界「${world.meta.name}」沒有開局設定（start）`)
  const npcs: NpcState[] = (start.npcIds ?? [])
    .map((id) => world.characters[id])
    .filter((c) => !!c)
    .map((c) => ({ id: c!.id, name: c!.name, age: c!.age, description: c!.description, notes: [], origin: 'world' as const }))
  return newGameState({
    protagonist: { id: 'pc', ...start.protagonist },
    locationId: start.locationId,
    time: start.time,
    npcs,
  })
}

export function locationName(s: Session, id = s.state.locationId): string {
  return s.world.locations[id]?.name ?? id
}

/** 巨集變數：提示詞組裡的 {{player}}、{{city}}…… */
export function promptVars(s: Session): Record<string, string> {
  return {
    player: s.state.protagonist.name,
    // SillyTavern 世界書的巨集
    user: s.state.protagonist.name,
    city: s.world.meta.city,
    world: s.world.meta.name,
    era: s.world.meta.era,
  }
}
