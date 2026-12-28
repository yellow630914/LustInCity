import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'
import { useStage } from '@/stores/stage'
import { useSubmit } from './useSubmit'
import type { AppButton } from '@engine/kernel/device'

/** 引擎給的按鈕裡會送指令的三種（app 立刻生效、quiet 安靜的一輪、turn 立刻跑一輪）。value：玩家打的字；回傳有沒有送成 */
export function useRunButton() {
  const game = useGame()
  const ui = useUi()
  const stage = useStage()
  const { ready, submit } = useSubmit()

  return async function run(b: AppButton, value?: string): Promise<boolean> {
    if (b.disabled) {
      ui.notify(b.disabled)
      return false
    }
    const params: Record<string, unknown> = { ...b.params }
    if (b.ask && value !== undefined) params[b.ask.param] = b.ask.kind === 'number' ? Number(value) : value
    const command = { type: b.command!, params }
    const label = value === undefined ? b.label : `${b.label}：${value}`
    if (b.run === 'app' || b.run === 'edit') {
      const why = game.instant(command)
      if (why) ui.notify(why)
      return !why
    }
    if (b.run === 'quiet') return game.busy ? false : game.quiet(label, command)
    // 場景畫面上的按鈕（下播、離開）旁邊就是輸入框：打的字一起帶
    if (b.run === 'turn' && stage.on && ui.draft.trim()) {
      if (game.busy || !ready()) return false
      await submit((note) => game.runNow(label, command, note))
      return !game.error
    }
    if (b.run === 'turn') return game.busy || !ready() ? false : game.runNow(label, command)
    return false
  }
}
