// 模組可以 import 的 kernel 公開介面。模組只從這裡與 core 取型別與工具。

export * from './types'
export { Kernel, KernelError, RollError, emptyResolution, KERNEL_MODULE_ID, UNDO_PREFIX } from './kernel'
export type { Scope, Cause } from './kernel'
export { ALIAS_MAX, ALIAS_MIN, byRank, tidyAliases } from './entities'
export { cleanName, foldText, mentions, nameKey, sameName, spellingIn } from '../world/names'
export type { GameState, NpcState, Protagonist } from '../core/state'
export type {
  CharacterTag,
  Command,
  CommandSource,
  ConfirmationRequest,
  GameEvent,
  GameTime,
  NarrativeBrief,
  NarrativeEntry,
  TurnRecord,
} from '../core/types'
export { MAIN_BRANCH, MINUTES_PER_DAY, formatGameTime } from '../core/types'
export { checkAge } from '../core/validate'
export type { Rng } from '../core/rng'
export type { World, LocationDef, CharacterDef, CalendarDef } from '../world/types'
export type { CalendarDate, CalendarPeriod } from '../world/calendar'
export { calendarDate, dayNumberOf, dayStart, findDay, formatDay, formatDuration, formatWorldTime, hasDates, parseClock, parseDayRef, periodIndex, weekdayNames } from '../world/calendar'
export type { TaskId } from '../prompts/types'
