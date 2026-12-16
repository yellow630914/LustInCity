// 核心模組：任何世界觀都載入。

import type { GameModule } from '../../kernel'
import { calendarModule } from './calendar'
import { factsModule } from './facts'
import { peopleModule } from './people'
import { spaceModule } from './space'
import { timeModule } from './time'
import { turnModule } from './turn'

export const CORE_MODULES: GameModule[] = [turnModule, timeModule, calendarModule, spaceModule, peopleModule, factsModule]

export { calendarModule, factsModule, peopleModule, spaceModule, timeModule, turnModule }
export type { CalendarEntry, CalendarState } from './calendar'
export { CALENDAR_ID } from './calendar'
export type { SpaceState } from './space'
export { SPACE_ID } from './space'
