<script setup lang="ts">
import { computed } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { ICON_PATHS, type IconName } from '@/components/ui/iconPaths'
import { useSubmit } from '@/composables/useSubmit'
import { useGame } from '@/stores/game'
import { useSettings } from '@/stores/settings'
import { useUi } from '@/stores/ui'

// 地點動作按鈕列：按鈕與灰掉的理由都由引擎給，這裡只畫與按。
const game = useGame()
const ui = useUi()
const settings = useSettings()
const { submit } = useSubmit()

const hasIcon = (n?: string): n is IconName => !!n && n in ICON_PATHS

/** 輸入框裡的字會跟著按鈕一起送：這件事怎麼做 */
const how = computed(() => ui.draft.trim())
const usable = computed(() => game.actions.filter((a) => !a.disabled).map((a) => `「${a.label}」`).join(''))

function press(id: string) {
  // 安靜的按鈕（上班）不用 AI；設定「上班、上課時寫正文」開了、有打字、或一般按鈕才需要服務
  const quiet = game.actions.find((a) => a.id === id)?.quiet === true && !settings.workNarration && !how.value
  if (quiet) void game.act(id)
  else void submit((note) => game.act(id, note) ?? Promise.resolve())
}
</script>

<template>
  <div class="actionbar" data-testid="action-bar">
    <div class="column">
      <div class="buttons">
        <button
          v-for="a in game.actions"
          :key="a.id"
          class="ghost"
          :data-action-id="a.id"
          :disabled="game.busy || !!a.disabled || !!game.pickHold"
          :title="game.pickHold || (a.disabled ? `${a.hint ? a.hint + '（' : ''}不能按：${a.disabled}${a.hint ? '）' : ''}` : a.hint)"
          @click="press(a.id)"
        >
          <GameIcon v-if="hasIcon(a.icon)" :name="a.icon" :size="15" />{{ a.label }}
        </button>
        <button class="ghost" data-testid="routine-open" :disabled="game.busy || !!game.scene || !!game.pickHold" :title="game.pickHold || (game.scene ? '場景還沒結束' : '一天一天照常過，有事就停下來')" @click="ui.open('routine')"><GameIcon name="clock" :size="15" />照常過幾天</button>
      </div>
      <p v-if="how && usable && !game.busy && !game.pickHold" class="muted small how" data-testid="action-how">按{{ usable }}會一起送出輸入框的字，當成那件事的做法</p>
      <p v-if="game.pickHold" class="reason small" data-testid="pick-hold">{{ game.pickHold }}</p>
      <!-- 手機上看不到 title 也點不到灰掉的按鈕，理由全部列出 -->
      <p v-for="a in game.actions.filter((x) => x.disabled)" :key="a.id" class="reason small" data-testid="action-reason">{{ a.label }}：{{ a.disabled }}</p>
    </div>
  </div>
</template>

<style scoped>
.actionbar { margin-bottom: 8px; }
.column { max-width: 780px; margin: 0 auto; width: 100%; }
.buttons { display: flex; gap: 6px; overflow-x: auto; flex-wrap: nowrap; padding-bottom: 2px; }
.buttons button { flex: none; display: inline-flex; align-items: center; gap: 4px; padding: 4px 12px; white-space: nowrap; }
.how { margin: 4px 0 0; }
.reason { margin: 4px 0 0; color: var(--warn); }
</style>
