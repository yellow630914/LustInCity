<script setup lang="ts">
import type { IconName } from './iconPaths'
import { ICON_PATHS } from './iconPaths'
import GameIcon from './GameIcon.vue'

// 通用頁籤列（狀態欄與人物對話框共用）：名稱、圖示、順序都由引擎給；窄螢幕橫向捲動，不換行、不撐破版面。
defineProps<{ tabs: { id: string; title: string; icon?: string; badge?: number }[]; modelValue: string; testid?: string }>()
defineEmits<{ 'update:modelValue': [id: string] }>()
const icon = (n?: string): IconName => (n && n in ICON_PATHS ? (n as IconName) : 'sliders')
</script>

<template>
  <div class="tabbar" role="tablist" :data-testid="testid ?? 'tabbar'">
    <button v-for="t in tabs" :key="t.id" role="tab" class="ghost tab" :class="{ active: t.id === modelValue }" :aria-selected="t.id === modelValue" :data-testid="(testid ?? 'tabbar') + '-tab'" :data-id="t.id" @click="$emit('update:modelValue', t.id)">
      <GameIcon :name="icon(t.icon)" :size="14" /><span>{{ t.title }}</span><span v-if="t.badge" class="badge" data-testid="tab-badge">{{ t.badge > 99 ? '99+' : t.badge }}</span>
    </button>
  </div>
</template>

<style scoped>
.tabbar { display: flex; flex-wrap: nowrap; gap: 4px; overflow-x: auto; max-width: 100%; min-width: 0; padding-bottom: 2px; scrollbar-width: thin; }
.tab { position: relative; flex: none; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; padding: 4px 10px; font-size: var(--fs-sm); }
.badge { position: absolute; top: -5px; right: -3px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: var(--accent); color: var(--bg, #000); font-size: 11px; line-height: 16px; text-align: center; font-weight: 700; }
</style>
