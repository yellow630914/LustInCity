<script setup lang="ts">
import { onMounted, ref } from 'vue'
import GameIcon from './GameIcon.vue'
import type { IconName } from './iconPaths'

// 對話框：原生的 <dialog>（showModal）。Esc 或按背景關閉；Hint 的小框用 popover，不會被蓋住。
const props = withDefaults(defineProps<{ title: string; icon?: IconName; width?: string }>(), { icon: undefined, width: '720px' })
const emit = defineEmits<{ close: [] }>()
const el = ref<HTMLDialogElement | null>(null)

onMounted(() => el.value?.showModal())

function onCancel(e: Event) {
  e.preventDefault()
  emit('close')
}
function onClick(e: MouseEvent) {
  // 點在對話框外（背景）：關閉
  if (e.target === el.value) emit('close')
}
</script>

<template>
  <dialog ref="el" class="dlg" :style="{ width: props.width }" @cancel="onCancel" @mousedown="onClick">
    <header>
      <h2><GameIcon v-if="icon" :name="icon" :size="18" />{{ title }}</h2>
      <slot name="actions" />
      <button class="ghost close" title="關閉（Esc）" aria-label="關閉" @click="emit('close')"><GameIcon name="close" :size="16" /></button>
    </header>
    <div class="body"><slot /></div>
    <footer v-if="$slots.footer"><slot name="footer" /></footer>
  </dialog>
</template>

<style scoped>
.dlg {
  max-width: calc(100vw - 24px);
  max-height: calc(100vh - 32px);
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-2);
  color: var(--text);
  box-shadow: 0 20px 60px #000a, 0 0 0 1px #ff5fa222;
  display: flex;
  flex-direction: column;
}
.dlg:not([open]) { display: none; }
.dlg::backdrop { background: #05030acc; backdrop-filter: blur(3px); }
header { display: flex; align-items: center; gap: 8px; padding: 12px 16px; border-bottom: 1px solid var(--border); }
header h2 { margin: 0; flex: 1; display: flex; align-items: center; gap: 8px; font-size: var(--fs-lg); }
header h2 :deep(.game-icon) { color: var(--accent); }
.close { border: none; padding: 4px; }
.body { padding: 14px 16px; overflow: auto; flex: 1; min-height: 0; }
footer { display: flex; justify-content: flex-end; gap: 8px; padding: 10px 16px; border-top: 1px solid var(--border); }
</style>
