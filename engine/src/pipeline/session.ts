// 一局遊戲的執行環境：狀態 + 世界 + 提示詞組 + AI 路由。

import type { AiRouter } from '../ai/router'
import { newGameState, type GameState, type NpcState } from '../core/state'
import type { GameEvent } from '../core/types'
import { Kernel } from '../kernel/kernel'
import type { GameModule, ModuleContext } from '../kernel/types'
import { CORE_MODULES } from '../modules/core'
import type { PromptSet } from '../prompts/types'
import type { World } from '../world/types'

export interface Session {
  state: GameState
  world: World
  prompts: PromptSet
  ai: AiRouter
  /** 載入的模組（核心模組 + 世界觀選的題材與世界觀模組） */
  kernel: Kernel
}

export function createSession(init: {
  world: World
  prompts: PromptSet
  ai: AiRouter
  state?: GameState
  /** 核心以外要載入的模組（通常是 WorldDefinition.modules）；核心模組一律載入 */
  modules?: GameModule[]
}): Session {
  const kernel = new Kernel([...CORE_MODULES, ...(init.modules ?? [])])
  const state = init.state ?? newGameFromWorld(init.world)
  kernel.ensureState(state, init.world)
  return { state, world: init.world, prompts: init.prompts, ai: init.ai, kernel }
}

/** 模組的執行環境（讀到的 state 永遠是 session 目前的狀態） */
export function moduleCtx(s: Session): ModuleContext {
  return s.kernel.ctx(s)
}

/** 產生一個事件並套用 */
export function emit(s: Session, type: string, payload: Record<string, unknown> = {}): GameEvent {
  return s.kernel.emit(s.state, type, payload)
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
