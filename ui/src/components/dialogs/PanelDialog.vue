<script setup lang="ts">
import { computed } from 'vue'
import Dialog from '../ui/Dialog.vue'
import PanelSections from '../game/PanelSections.vue'
import { ICON_PATHS, type IconName } from '../ui/iconPaths'
import { useGame } from '@/stores/game'

// 模組面板（ADR 0030）：內容全由引擎給，隨狀態更新；排進下一輪的指令還沒送出，面板不變。
const props = defineProps<{ id: string }>()
const emit = defineEmits<{ close: [] }>()
const game = useGame()

const panel = computed(() => game.panels('game').find((p) => p.id === props.id))
const hasButtons = computed(() => !!panel.value?.sections.some((sec) => sec.rows.some((r) => r.buttons?.length)))
const icon = computed(() => (panel.value?.icon && panel.value.icon in ICON_PATHS ? (panel.value.icon as IconName) : undefined))
</script>

<template>
  <Dialog :title="panel?.title ?? '面板'" :icon="icon" width="560px" @close="emit('close')">
    <PanelSections v-if="panel" :sections="panel.sections" />
    <p v-else class="muted">現在沒有這個面板。</p>
    <p v-if="hasButtons" class="small muted hint">按鈕會排進下一輪（輸入框上方的小標籤），送出時才判定。</p>
  </Dialog>
</template>

<style scoped>
.hint { margin: 10px 0 0; }
</style>
