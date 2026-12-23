<script setup lang="ts">
import { useRunButton } from '@/composables/useRunButton'
import { useGame } from '@/stores/game'
import { useStage } from '@/stores/stage'
import { useUi } from '@/stores/ui'

// 場景畫面輸入框上面的一排：快速回覆（放進輸入框）與引擎給的小按鈕（例：送禮）
const stage = useStage()
const game = useGame()
const ui = useUi()
const run = useRunButton()
</script>

<template>
  <div v-if="stage.view && !stage.view.over && (stage.view.chips?.length || stage.view.tools?.length)" class="bar column" data-testid="stage-bar">
    <button v-for="b in stage.view.tools" :key="b.label" class="small tool" :class="[b.tone, { off: b.disabled }]" :aria-disabled="b.disabled ? 'true' : undefined" :disabled="game.busy" @click="run(b)">{{ b.label }}</button>
    <button v-for="c in stage.view.chips" :key="c.label" class="small ghost chip" @click="ui.draft = c.text">{{ c.label }}</button>
  </div>
</template>

<style scoped>
.bar { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; padding-bottom: 6px; }
.bar button { flex: none; }
.chip { border-radius: 999px; }
.off { opacity: 0.5; }
</style>
