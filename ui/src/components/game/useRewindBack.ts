import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

/** 「回到這一輪之前」並把打的字放回輸入框：簽約通知與本輪變化的理由旁邊共用 */
export function useRewindBack() {
  const game = useGame()
  const ui = useUi()
  return (turn: number) => {
    // 不能退回時按鈕照樣按得到（手機沒有滑鼠提示），按下去說理由
    if (game.rewindReason) return ui.notify(game.rewindReason)
    const typed = game.typedOf(turn)
    const why = game.rewind()
    if (why) return ui.notify(why)
    if (typed && !ui.draft.trim()) ui.draft = typed
  }
}
