<script setup lang="ts">
import { computed, ref } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import GroupCard from './GroupCard.vue'
import { useSceneGroup } from '@/composables/useSceneGroup'
import { useGame } from '@/stores/game'

// 進行中的場景模式標示：名稱與參與者都由引擎給；結束按鈕在動作按鈕列。
// 手機版狀態欄收在側欄裡：這個模式有自己的狀態欄群組（id 以「.模式」結尾）時，標示可以點開看。
const game = useGame()
const names = computed(() => game.scene?.participants.map((p) => p.name).join('、') ?? '')
const group = useSceneGroup()
const open = ref(false)
</script>

<template>
  <div v-if="game.scene" class="scene-banner" data-testid="scene-banner" :title="`從第 ${game.scene.turn} 輪開始`">
    <GameIcon name="play" :size="14" />
    <span>{{ game.scene.label }}中<template v-if="names">・<template v-if="!game.scene.remote">和</template>{{ names }}</template></span>
    <button v-if="group" class="ghost small more" :aria-expanded="open" data-testid="scene-status" @click="open = !open">{{ group.title }} {{ open ? '▴' : '▾' }}</button>
  </div>
  <GroupCard v-if="game.scene && group && open" class="scene-group" :group="group" />
</template>

<style scoped>
.scene-banner { display: flex; align-items: center; gap: 8px; padding: 4px 10px; margin: 6px 0 0; font-size: var(--fs-sm); color: var(--accent-2); border-left: 3px solid var(--accent-2); background: #ffffff0a; border-radius: 0 var(--radius) var(--radius) 0; }
.more { margin-left: auto; }
.scene-group { margin-top: 6px; }
@media (min-width: 901px) { .more, .scene-group { display: none; } }
</style>
