<script setup lang="ts">
import { computed } from 'vue'
import { deviceTab, type DeviceApp } from '@engine/pipeline/device'
import DeviceIcon from './DeviceIcon.vue'
import { useDevice } from '@/stores/device'
import { useGame } from '@/stores/game'

// 桌面上的一格
const props = defineProps<{ app: DeviceApp }>()
const game = useGame()
const device = useDevice()
/** 打開後看得到哪些面板（要找某個面板在哪一格時用） */
const panels = computed(() => {
  void game.view
  const o = props.app.open
  if ('panel' in o) return o.panel
  return game.session ? deviceTab(game.session, o.tab)?.panels.map((p) => p.id).join(' ') : undefined
})
</script>

<template>
  <button class="ghost app" :class="{ dim: app.off }" data-testid="device-app" :data-id="app.id" :data-panels="panels" :aria-disabled="app.off ? 'true' : undefined" :title="app.off" @click="device.openApp(app.id)">
    <span class="ico">
      <DeviceIcon :icon="app.icon" :glyph="app.glyph" :accent="app.accent" />
      <em v-if="app.badge && !app.off" class="badge" data-testid="device-badge">{{ app.badge > 99 ? '99+' : app.badge }}</em>
    </span>
    <span class="name">{{ app.title }}</span>
  </button>
</template>

<style scoped>
.app { flex-direction: column; gap: 3px; border: none; padding: 2px; min-width: 0; max-width: 100%; justify-self: center; font-size: var(--fs-xs); }
.app.dim { opacity: 0.35; }
.ico { position: relative; display: inline-flex; }
.name { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.badge { position: absolute; top: -6px; right: -6px; min-width: 17px; height: 17px; padding: 0 4px; border-radius: 9px; background: var(--accent); color: var(--bg); font-size: 11px; line-height: 17px; text-align: center; font-weight: 700; font-style: normal; }
</style>
