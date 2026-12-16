// 模組可以 import 的 kernel 公開介面。模組只從這裡與 core 取型別與工具。

export * from './types'
export { Kernel, KernelError, emptyResolution } from './kernel'
export type { GameState, NpcState, Protagonist } from '../core/state'
export type { Command, CommandSource, GameEvent, GameTime, NarrativeBrief } from '../core/types'
export { MINUTES_PER_DAY, formatGameTime } from '../core/types'
export { checkAge } from '../core/validate'
export type { World, LocationDef, CharacterDef } from '../world/types'
export type { TaskId } from '../prompts/types'
