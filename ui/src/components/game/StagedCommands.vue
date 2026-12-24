<script setup lang="ts">
import GameIcon from '@/components/ui/GameIcon.vue'
import { useDevice } from '@/stores/device'
import { useGame } from '@/stores/game'

// 輸入框上方：下一輪開始時引擎會先寫的事（不能拿掉，點了回到那個對話）、面板按鈕排進下一輪的指令（可以取消）。
const game = useGame()
const device = useDevice()
</script>

<template>
  <div v-if="game.staged.length || game.first.length" class="staged" data-testid="staged-list">
    <div class="column">
      <button v-for="c in game.first" :key="c.type" class="chip first" data-testid="first-command" @click="device.openKept()">會先寫進故事：{{ c.label }}</button>
      <span v-if="game.staged.length" class="small muted">下一輪：</span>
      <span v-for="(c, i) in game.staged" :key="i" class="chip" data-testid="staged-command">
        <span class="what" :title="c.label">{{ c.label }}</span>
        <button class="x" :disabled="game.busy" title="取消這一項" aria-label="取消這一項" data-testid="staged-remove" @click="game.unstage(i)"><GameIcon name="close" :size="12" /></button>
      </span>
    </div>
  </div>
</template>

<style scoped>
.staged { margin-bottom: 8px; }
.column { max-width: 780px; margin: 0 auto; width: 100%; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 4px 2px 10px; max-width: 100%; min-width: 0; }
.what { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.first { padding-right: 10px; text-align: left; white-space: normal; overflow-wrap: anywhere; color: var(--accent-2); }
.x { border: none; background: transparent; padding: 2px; display: inline-flex; color: var(--muted); }
</style>
