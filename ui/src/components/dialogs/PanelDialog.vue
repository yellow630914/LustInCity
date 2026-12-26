<script setup lang="ts">
import { computed, ref } from 'vue'
import Dialog from '../ui/Dialog.vue'
import PanelSections from '../game/PanelSections.vue'
import TilesPanel from '../game/TilesPanel.vue'
import EditToggle from '../ui/EditToggle.vue'
import { ICON_PATHS, type IconName } from '../ui/iconPaths'
import { useGame } from '@/stores/game'

// 模組面板（ADR 0030）：內容全由引擎給，隨狀態更新；排進下一輪的指令還沒送出，面板不變。
const props = defineProps<{ id: string }>()
const emit = defineEmits<{ close: [] }>()
const game = useGame()

const panel = computed(() => game.panels('game').find((p) => p.id === props.id))
const buttons = computed(() => panel.value?.sections.flatMap((sec) => sec.rows.flatMap((r) => r.buttons ?? [])) ?? [])
const hasButtons = computed(() => buttons.value.some((b) => !b.instant))
// 改資料的按鈕（引擎標 instant）預設收起，打開「編輯」才看得到
const editable = computed(() => buttons.value.some((b) => b.instant))
const editing = ref(false)
const tiles = computed(() => !!panel.value?.sections.some((s) => s.layout === 'tiles'))
const icon = computed(() => (panel.value?.icon && panel.value.icon in ICON_PATHS ? (panel.value.icon as IconName) : undefined))
</script>

<template>
  <Dialog :title="panel?.title ?? '面板'" :icon="icon" :width="tiles ? '720px' : '560px'" @close="emit('close')">
    <div v-if="editable" class="edit-bar"><EditToggle v-model="editing" /></div>
    <TilesPanel v-if="panel && tiles" :sections="panel.sections" :editing="editing" />
    <PanelSections v-else-if="panel" :sections="panel.sections" :editing="editing" />
    <p v-else class="muted">現在沒有這個面板。</p>
    <p v-if="hasButtons" class="small muted hint">按鈕會排進下一輪（輸入框上方的小標籤），送出時才判定。</p>
  </Dialog>
</template>

<style scoped>
.hint { margin: 10px 0 0; }
.edit-bar { display: flex; justify-content: flex-end; margin-bottom: 4px; }
</style>
