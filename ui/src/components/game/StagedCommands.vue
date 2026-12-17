<script setup lang="ts">
import GameIcon from '@/components/ui/GameIcon.vue'
import { useGame } from '@/stores/game'

// 輸入框上方：面板按鈕排進下一輪的指令（小標籤，可以取消）。送出時先判定，再加上玩家打的字。
const game = useGame()
</script>

<template>
  <div v-if="game.staged.length" class="staged" data-testid="staged-list">
    <div class="column">
      <span class="small muted">下一輪：</span>
      <span v-for="(c, i) in game.staged" :key="i" class="chip" data-testid="staged-command">
        {{ c.label }}
        <button class="x" :disabled="game.busy" title="取消這一項" aria-label="取消這一項" data-testid="staged-remove" @click="game.unstage(i)"><GameIcon name="close" :size="12" /></button>
      </span>
    </div>
  </div>
</template>

<style scoped>
.staged { margin-bottom: 8px; }
.column { max-width: 780px; margin: 0 auto; width: 100%; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 4px 2px 10px; max-width: 100%; overflow-wrap: anywhere; }
.x { border: none; background: transparent; padding: 2px; display: inline-flex; color: var(--muted); }
</style>
