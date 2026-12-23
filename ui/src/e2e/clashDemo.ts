// 只給介面 e2e 用（window.__LIC_E2E__.fixtures === 'clash' 時載入）：每天兩件撞在一起的事，看「照常過幾天」問先哪一類。
// 正式遊戲不會載入。

import type { GameModule } from '@engine/kernel'
import { MINUTES_PER_DAY } from '@engine/core/types'

export const clashDemoModule: GameModule = {
  id: 'uiclash',
  name: '撞期（測試）',
  tier: 'common',
  contributes: {
    routine(_ctx, { time }: { time: number }) {
      const day = Math.floor(time / MINUTES_PER_DAY) * MINUTES_PER_DAY
      const step = (from: number, label: string, id: string) => ({ start: day + from * 60, end: day + (from + 2) * 60, label, kind: { id, name: label }, commands: [] })
      return [step(13, '打掃', 'chores'), step(14, '上課', 'courses')].filter((x) => x.start >= time)
    },
  },
}
