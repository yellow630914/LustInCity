<script setup lang="ts">
import { computed } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { useGame } from '@/stores/game'

// 進行中的場景模式標示：名稱與參與者都由引擎給；結束按鈕在動作按鈕列。
const game = useGame()
const names = computed(() => game.scene?.participants.map((p) => p.name).join('、') ?? '')
</script>

<template>
  <div v-if="game.scene" class="scene-banner" data-testid="scene-banner" :title="`從第 ${game.scene.turn} 輪開始`">
    <GameIcon name="play" :size="14" />
    <span>{{ game.scene.label }}中<template v-if="names">・<template v-if="!game.scene.remote">和</template>{{ names }}</template></span>
  </div>
</template>

<style scoped>
.scene-banner { display: flex; align-items: center; gap: 8px; padding: 4px 10px; margin: 6px 0 0; font-size: var(--fs-sm); color: var(--accent-2); border-left: 3px solid var(--accent-2); background: #ffffff0a; border-radius: 0 var(--radius) var(--radius) 0; }
</style>
