// 「這一局」的開關（M9-core §7）：介面的清單。改用 runInstant 送 set_switch { id, on }。

import type { Session } from './session'

export interface GameSwitch {
  id: string
  label: string
  hint?: string
  on: boolean
}

export const gameSwitches = (s: Session): GameSwitch[] => s.kernel.switches(s.state)
