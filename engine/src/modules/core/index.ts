// 核心模組：任何世界觀都載入。

import type { GameModule } from '../../kernel'
import { factsModule } from './facts'
import { peopleModule } from './people'
import { spaceModule } from './space'
import { timeModule } from './time'

export const CORE_MODULES: GameModule[] = [timeModule, spaceModule, peopleModule, factsModule]

export { factsModule, peopleModule, spaceModule, timeModule }
