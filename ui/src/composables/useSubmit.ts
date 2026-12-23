import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

/** 主輸入框的送出（裝置底部的「送出」用同一個）：AI 沒設定時提示並打開設定，成功後清空，失敗時把文字放回去（這中間另外打了字的不蓋掉） */
export function useSubmit() {
  const game = useGame()
  const ui = useUi()
  /** AI 設好了嗎；沒有的話提示並打開設定 */
  function ready(): boolean {
    if (game.aiReady) return true
    ui.notify('還沒設定 AI 服務')
    ui.open('settings')
    return false
  }
  async function submit(run: (text: string) => Promise<unknown>) {
    const text = ui.draft.trim()
    if (game.busy || !ready()) return
    ui.draft = ''
    await run(text)
    if (game.error && !ui.draft) ui.draft = text
  }
  return { ready, submit, send: () => submit((t) => game.send(t)) }
}
