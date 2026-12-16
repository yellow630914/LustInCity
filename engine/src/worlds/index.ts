// 可以選的世界觀。

import type { WorldDefinition } from '../kernel'
import { lustincity } from './lustincity'

export const WORLDS: Record<string, WorldDefinition> = { [lustincity.id]: lustincity }
export { lustincity }
