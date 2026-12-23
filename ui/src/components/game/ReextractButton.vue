<script setup lang="ts">
import GameIcon from '@/components/ui/GameIcon.vue'
import { useGame } from '@/stores/game'

// 再記一次：正文不變，只重新記錄這一輪發生的事。能不能按由引擎說
defineEmits<{ press: [] }>()
const game = useGame()
</script>

<template>
  <button class="ghost small" data-testid="reextract" :disabled="!game.reextraction.can" :title="game.reextraction.can ? '正文不變，只重新記錄這一輪發生的事' : game.reextraction.reason" @click="$emit('press')"><GameIcon name="edit" :size="14" />再記一次</button>
</template>
