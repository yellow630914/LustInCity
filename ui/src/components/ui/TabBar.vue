<script setup lang="ts">
import type { IconName } from './iconPaths'
import { ICON_PATHS } from './iconPaths'
import GameIcon from './GameIcon.vue'

// 通用頁籤列（狀態欄與人物對話框共用）：名稱、圖示、順序都由引擎給；窄螢幕橫向捲動，不換行、不撐破版面。
defineProps<{ tabs: { id: string; title: string; icon?: string }[]; modelValue: string; testid?: string }>()
defineEmits<{ 'update:modelValue': [id: string] }>()
const icon = (n?: string): IconName => (n && n in ICON_PATHS ? (n as IconName) : 'sliders')
</script>

<template>
  <div class="tabbar" role="tablist" :data-testid="testid ?? 'tabbar'">
    <button v-for="t in tabs" :key="t.id" role="tab" class="ghost tab" :class="{ active: t.id === modelValue }" :aria-selected="t.id === modelValue" :data-testid="(testid ?? 'tabbar') + '-tab'" :data-id="t.id" @click="$emit('update:modelValue', t.id)">
      <GameIcon :name="icon(t.icon)" :size="14" /><span>{{ t.title }}</span>
    </button>
  </div>
</template>

<style scoped>
.tabbar { display: flex; flex-wrap: nowrap; gap: 4px; overflow-x: auto; max-width: 100%; min-width: 0; padding-bottom: 2px; scrollbar-width: thin; }
.tab { flex: none; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; padding: 4px 10px; font-size: var(--fs-sm); }
</style>
