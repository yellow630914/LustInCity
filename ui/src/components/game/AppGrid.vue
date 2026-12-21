<script setup lang="ts">
import { computed, ref } from 'vue'
import type { PanelView } from '@engine/kernel/types'
import { ICON_PATHS, type IconName } from '@/components/ui/iconPaths'
import GameIcon from '@/components/ui/GameIcon.vue'
import PanelSections from './PanelSections.vue'

// App 格（TabView.layout === 'apps'；ADR 0044 §4）：這一頁的遊戲面板各畫成一格（圖示、名稱、角標）。
// 點一格打開那個面板；上方一列回到 App 格。App 消失（面板的 when 不成立）時自動回到格子。
const props = defineProps<{ title: string; panels: PanelView[] }>()
const openId = ref<string | null>(null)
const sorted = computed(() => [...props.panels].sort((a, b) => a.order - b.order))
const current = computed(() => (openId.value ? sorted.value.find((p) => p.id === openId.value) : undefined))
const icon = (n?: string): IconName => (n && n in ICON_PATHS ? (n as IconName) : 'grid')
const fmt = (n: number) => (n > 99 ? '99+' : String(n))
</script>

<template>
  <section class="apps card" data-testid="app-grid">
    <template v-if="current">
      <button class="ghost back" data-testid="app-back" @click="openId = null">‹ {{ title }}</button>
      <h4 class="app-title" data-testid="app-title"><GameIcon :name="icon(current.icon)" :size="14" />{{ current.title }}<span v-if="current.badge" class="badge">{{ fmt(current.badge) }}</span></h4>
      <PanelSections :sections="current.sections" />
    </template>
    <div v-else class="grid">
      <button v-for="p in sorted" :key="p.id" class="ghost app" data-testid="app-icon" :data-id="p.id" @click="openId = p.id">
        <span class="ico"><GameIcon :name="icon(p.icon)" :size="26" /><span v-if="p.badge" class="badge" data-testid="app-badge">{{ fmt(p.badge) }}</span></span>
        <span class="name">{{ p.title }}</span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.card { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; }
.grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.app { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 8px 2px; min-width: 0; }
.ico { position: relative; display: inline-flex; }
.name { font-size: var(--fs-sm); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.back { border: none; padding: 0 0 6px; color: var(--accent-2); }
.app-title { display: flex; align-items: center; gap: 5px; margin: 0 0 6px; color: var(--title); font-size: var(--fs-sm); }
.badge { min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: var(--accent); color: var(--bg, #000); font-size: 11px; line-height: 16px; text-align: center; font-weight: 700; }
.ico .badge { position: absolute; top: -6px; right: -10px; }
</style>
