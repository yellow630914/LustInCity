// 模組可以 import 的 kernel 公開介面。模組只從這裡與 core 取型別與工具。

export * from './types'
export { AppRefused, Kernel, KernelError, RollError, SceneError, emptyResolution, moot, ALWAYS_COMMANDS, DEFAULT_TAB_ID, KERNEL_MODULE_ID, NARRATIVE_LABEL, SUBSCRIPTION_DEPTH_MAX, UNDO_PREFIX, AGAIN_PREFIX, DECISION_RECALL_TURNS } from './kernel'
export type { Scope, Cause } from './kernel'
export { ALIAS_MIN, byRank, tidyAliases } from './entities'
export * from './device'
export { cleanName, foldText, hasWord, looksLikeId, mentions, nameKey, sameName, spellingIn } from '../world/names'
export { clipText, echo, ECHO_MAX, REASON_MAX, spaceAfter } from '../core/text'
export { markSpokenNumbers, unmarkSpokenNumbers } from '../core/spoken-numbers'
export type { BodyNote, BodyPartDef, BodyPartId, BodyPartWork, GameState, NpcFact, NpcState, Protagonist, ScheduleSlot } from '../core/state'
export { BODY_PART_LABELS, BODY_PARTS, bodyPartId, migrateNpc, PART_TEXT_MAX } from '../core/state'
export type {
  ChapterSummary,
  CharacterTag,
  Command,
  CommandSource,
  ConfirmationRequest,
  ActiveScene,
  SceneMode,
  GameEvent,
  GameTime,
  NarrativeBrief,
  NarrativeEntry,
  NarrativeSide,
  SideLine,
  StoryHook,
  TurnRecord,
} from '../core/types'
export { GAME_TIME_MAX, MAIN_BRANCH, MINUTES_PER_DAY, NARRATIVE_MODE, earlier, formatGameTime, isGameTime } from '../core/types'
export { adultAge, checkAge, typedAge } from '../core/validate'
export type { Rng } from '../core/rng'
export { stableUnit } from '../core/rng'
export type { World, LocationDef, LocationLink, CharacterDef, CalendarDef, DayPartDef, TabApp, TabDef, TabLayout } from '../world/types'
export { scheduleProblems, usualPlace } from '../world/schedule'
export type { Routine } from '../world/schedule'
export type { ListDef, ListField } from '../world/lists'
export type { CalendarDate, CalendarPeriod, DateTimeRef } from '../world/calendar'
export {
  calendarDate,
  dayNumberOf,
  dayPartIndex,
  dayPartOf,
  dayStart,
  DEFAULT_DAY_PARTS,
  findDay,
  formatDay,
  formatMemoryDay,
  formatMemoryTime,
  formatDuration,
  formatWorldTime,
  hasDates,
  parseClock,
  parseDateTime,
  parseDayRef,
  periodIndex,
  splitDateTime,
  spokenToday,
  weekdayNames,
} from '../world/calendar'
export type { TaskId } from '../prompts/types'
