// 一局遊戲的執行環境：狀態 + 世界 + 提示詞組 + AI 路由。

import type { AiRouter } from '../ai/router'
import { newGameState, type GameState, type NpcState } from '../core/state'
import type { GameEvent } from '../core/types'
import { MAIN_BRANCH } from '../core/types'
import { Kernel } from '../kernel/kernel'
import type { GameModule, ModuleContext } from '../kernel/types'
import { CORE_MODULES, PROTAGONIST_ID } from '../modules/core'
import type { PromptSet } from '../prompts/types'
import type { LocationDef, World } from '../world/types'
import { newTimeline, timelineFits, type Timeline } from './timeline'

export interface Session {
  /** 目前分支的狀態（引擎直接改它；切換分支、重生成時整個換掉） */
  state: GameState
  world: World
  prompts: PromptSet
  ai: AiRouter
  /** 載入的模組（核心模組 + 世界觀選的題材與世界觀模組） */
  kernel: Kernel
  /** 分支樹、根狀態、其他分支的事件（01 章 §5.2）。存檔時和 state 一起存（saveGame） */
  timeline: Timeline
  /** 每一輪開始前的快照（只在記憶體；key 是快照包含的最後一個事件序號） */
  snapshots: Map<number, GameState>
}

export function createSession(init: {
  world: World
  prompts: PromptSet
  ai: AiRouter
  state?: GameState
  /** 讀檔時和 state 一起給（saveGame 的輸出）；省略時以 state 為根建立新的時間線 */
  timeline?: Timeline
  /** 核心以外要載入的模組（通常是 WorldDefinition.modules）；核心模組一律載入 */
  modules?: GameModule[]
}): Session {
  const kernel = new Kernel([...CORE_MODULES, ...(init.modules ?? [])])
  const state = init.state ?? newGameFromWorld(init.world)
  kernel.ensureState(state, init.world)
  // 沒有分支資訊的舊事件算在主分支
  for (const e of state.events) e.branchId ??= MAIN_BRANCH
  const timeline = timelineFits(init.timeline, state) ? init.timeline : newTimeline(state)
  for (const e of timeline.offline) e.branchId ??= MAIN_BRANCH
  // 種子整個存檔只有一個：加入種子之前的存檔，根狀態沿用剛才補上的種子（切換分支時才不會變）
  timeline.root.state.seed ??= state.seed
  return { state, world: init.world, prompts: init.prompts, ai: init.ai, kernel, timeline, snapshots: new Map() }
}

/** 模組的執行環境（讀到的 state 永遠是 session 目前的狀態） */
export function moduleCtx(s: Session): ModuleContext {
  return s.kernel.ctx(s)
}

/** 產生一個事件並套用 */
export function emit(s: Session, type: string, payload: Record<string, unknown> = {}, meta: { turn?: number } = {}): GameEvent {
  return s.kernel.emit(s, type, payload, meta)
}

/** 依世界包的開局設定建立新遊戲。seed：存檔種子（省略時隨機；測試與重現問題時指定） */
export function newGameFromWorld(world: World, opts: { seed?: number } = {}): GameState {
  const start = world.start
  if (!start) throw new Error(`世界「${world.meta.name}」沒有開局設定（start）`)
  const npcs: NpcState[] = (start.npcIds ?? [])
    .map((id) => world.characters[id])
    .filter((c) => !!c)
    .map((c) => ({ id: c!.id, name: c!.name, aliases: [...(c!.aliases ?? [])], age: c!.age, description: c!.description, notes: [], origin: 'world' as const }))
  return newGameState({
    protagonist: { id: 'pc', ...start.protagonist },
    locationId: start.locationId,
    time: start.time,
    npcs,
    ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
  })
}

/** 地點名稱（世界包的地點與敘事生成的地點，查 core.space） */
export function locationName(s: Session, id = s.state.locationId): string {
  return locationOf(s, id)?.name ?? id
}

/** 地點（世界包的地點與敘事生成的地點）。aliases 含世界包寫的與正文用過的別名（ADR 0009）；回傳複本 */
export function locationOf(s: Session, id = s.state.locationId): LocationDef | undefined {
  const def = moduleCtx(s).query<LocationDef>('core.space.find', id)
  // 只認 id：名稱相同的地點不算（介面拿 id 來查）
  return def?.id === id ? def : s.world.locations[id]
}

/** 人物的名稱（給介面）：同名的有好幾位時加上描述分辨，例「小雅（25 歲，咖啡店店員）」（ADR 0009）。主角是 pc */
export function personName(s: Session, id: string): string {
  if (id === PROTAGONIST_ID) return s.state.protagonist.name
  return moduleCtx(s).query<string>('core.people.label', id) ?? s.state.npcs[id]?.name ?? s.world.characters[id]?.name ?? id
}

/** 人物的其他稱呼（主角、敘事生成的人物、世界包的角色；ADR 0009） */
export function personAliases(s: Session, id: string): string[] {
  if (id === PROTAGONIST_ID) return [...(s.state.protagonist.aliases ?? [])]
  return [...(s.state.npcs[id]?.aliases ?? s.world.characters[id]?.aliases ?? [])]
}

/** 場景模式的名稱（給人看）：一般正文、直播、親密場景……（ADR 0014）。mode 省略時是進行中的模式 */
export function sceneLabel(s: Session, mode: string | undefined = s.state.scene?.mode): string {
  return s.kernel.sceneLabel(mode)
}

/** 給介面：進行中的場景模式（一般正文時是 null）。participants 附上名稱 */
export interface SceneView {
  mode: string
  label: string
  /** 開始的輪次與遊戲時間 */
  turn: number
  since: number
  participants: { id: string; name: string }[]
}

export function sceneOf(s: Session): SceneView | null {
  const sc = s.state.scene
  if (!sc) return null
  return { mode: sc.mode, label: sceneLabel(s, sc.mode), turn: sc.turn, since: sc.since, participants: sc.participants.map((id) => ({ id, name: personName(s, id) })) }
}

/** 巨集變數：提示詞組裡的 {{player}}、{{city}}……；場景模式有自己的篇幅時覆寫 {{minLength}}、{{maxLength}}（ADR 0014） */
export function promptVars(s: Session): Record<string, string> {
  const len = s.state.scene ? s.kernel.sceneMode(s.state.scene.mode)?.length : undefined
  return {
    player: s.state.protagonist.name,
    // SillyTavern 世界書的巨集
    user: s.state.protagonist.name,
    city: s.world.meta.city,
    world: s.world.meta.name,
    era: s.world.meta.era,
    ...(len ? { minLength: String(len.min), maxLength: String(len.max) } : {}),
  }
}
