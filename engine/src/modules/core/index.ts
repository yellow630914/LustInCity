// 核心模組：任何世界觀都載入。

import type { GameModule } from '../../kernel'
import { calendarModule } from './calendar'
import { factsModule } from './facts'
import { memoryModule } from './memory'
import { peopleModule } from './people'
import { spaceModule } from './space'
import { timeModule } from './time'
import { turnModule } from './turn'

export const CORE_MODULES: GameModule[] = [turnModule, timeModule, calendarModule, spaceModule, peopleModule, factsModule, memoryModule]

export { calendarModule, factsModule, memoryModule, peopleModule, spaceModule, timeModule, turnModule }
export type { CalendarEntry, CalendarState } from './calendar'
export { CALENDAR_ID } from './calendar'
export { WAIT_MINUTES_HINT, WAIT_UNTIL_HINT } from './time'
export type { SpaceState, Route, RouteLeg } from './space'
export { SPACE_ID, locationKind, route as routeBetween, DEFAULT_TRAVEL_MINUTES, PLACE_NAME_MAX, PLACE_DESC_MAX, PLACE_MINUTES_HINT, TAG_MAX_CHARS, TAGS_MAX } from './space'
export {
  PEOPLE_ID,
  PROTAGONIST_ID,
  NPC_NAME_MAX,
  NPC_DESC_MAX,
  NPC_FACT_TEXT_MAX,
  PROFILE_FACTS,
  DEFAULT_FACT_IMPORTANCE,
  npcKind,
  isProtagonist,
  nameInUse,
  removedNamed,
  personLabel,
  personHeadline,
  personProfile,
  secretTag,
  profileLines,
  PERSON_PROFILE_POINT,
  activeFacts,
  personActive,
  routineOf,
  PLAYER_NOTE_IMPORTANCE,
  profileFacts,
  overflowFacts,
  factImportance,
  BODY_CHANGES_POINT,
  bodyChanges,
  CHANGE_DONE,
  descriptionOf,
  LOOKS_POINT,
  NOTE_BODY_CHANGE_HINT,
  partLine,
  partLines,
  PARTS_FIRST_NOTE,
  partsOf,
  pendingParts,
  partsStatusLine,
  PC_DESC_MAX,
  temporaryLooks,
} from './people'
export type { BodyChange, BodyPartTexts } from './people'
export type { FactRecord, FactsState } from './facts'
export { FACTS_ID, STATE_FACTS, FACT_TEXT_MAX, activeFactRecords, factsStateOf, deriveFactsState } from './facts'
export { recordMemory } from './turn'
export type { ChapterDue, MemoryState } from './memory'
export {
  MEMORY_ID,
  CHAPTER_TURNS,
  CHAPTER_MIN_TURNS,
  CHAPTER_SPAN,
  CHAPTER_MAX_RECORDS,
  PINNED_CHAPTERS,
  CHAPTER_TEXT_MAX,
  KEY_FACT_TEXT_MAX,
  chapterDue,
  chapterText,
  chaptersOf,
} from './memory'
