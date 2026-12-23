// 進行中的場景模式自己的狀態欄群組（id 以「.模式」結尾）：狀態欄放最上面，手機版在場景標示點開
import { computed } from 'vue'
import { statusTabs } from '@engine/pipeline/panels'
import { useGame } from '@/stores/game'

export function useSceneGroup() {
  const game = useGame()
  return computed(() => {
    const s = game.session
    void game.view
    const mode = game.scene?.mode
    return s && mode ? statusTabs(s).flatMap((t) => t.groups).find((g) => g.id.endsWith(`.${mode}`)) : undefined
  })
}
