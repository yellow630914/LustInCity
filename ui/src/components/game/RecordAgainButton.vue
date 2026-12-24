<script setup lang="ts">
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

// 「補記」：本輪變化裡引擎說可以補記的那一行（ChangeLine.again）。為什麼沒記、能不能補都由引擎決定
const props = defineProps<{ eventId: string }>()
const game = useGame()
const ui = useUi()

function record() {
  const why = game.recordAgain(props.eventId)
  if (why) ui.notify(why)
}
</script>

<template>
  <button type="button" class="ghost small" data-testid="record-again" title="照這一筆再記一次" :disabled="game.busy" @click="record">補記</button>
</template>
