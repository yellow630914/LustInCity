<script setup lang="ts">
import GameIcon from '@/components/ui/GameIcon.vue'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

// 頂部頁籤列：遊戲 / 新遊戲 / 世界書 / 提示詞；右邊是存讀檔與設定。進行中的遊戲留在記憶體裡。
const game = useGame()
const ui = useUi()

const TABS = [
  { id: 'game', label: '遊戲', icon: 'play' },
  { id: 'newGame', label: '新遊戲', icon: 'sparkles' },
  { id: 'world', label: '世界書', icon: 'globe' },
  { id: 'prompts', label: '提示詞', icon: 'notes' },
] as const

function openMap() {
  ui.screen = 'game'
  ui.open('map')
}
</script>

<template>
  <header class="topbar">
    <button class="ghost brand" title="回到首頁" @click="ui.screen = 'home'">魔都迷途</button>
    <nav class="tabs main">
      <button
        v-for="t in TABS"
        :key="t.id"
        :class="{ active: ui.screen === t.id }"
        :disabled="t.id === 'game' && !game.session"
        @click="ui.screen = t.id"
      ><GameIcon :name="t.icon" :size="16" /><span>{{ t.label }}</span></button>
    </nav>
    <span class="grow" />
    <nav class="right">
      <button class="ghost" title="地圖" aria-label="地圖" data-testid="map-open" :disabled="!game.session" @click="openMap"><GameIcon name="map" :size="16" /><span>地圖</span></button>
      <button class="ghost" title="存檔與讀檔" aria-label="存讀檔" @click="ui.open('saves', { mode: 'save' })"><GameIcon name="saves" :size="16" /><span>存讀檔</span></button>
      <button class="ghost" title="設定" aria-label="設定" @click="ui.open('settings')"><GameIcon name="settings" :size="16" /><span>設定</span></button>
    </nav>
  </header>
</template>

<style scoped>
.topbar { display: flex; align-items: center; gap: 12px; padding: 6px 12px; border-bottom: 1px solid var(--border); background: #0d0a12e6; flex: none; }
.brand { border: none; font-size: var(--fs-lg); font-weight: 900; color: #ffe6f1; text-shadow: 0 0 10px #ff5fa2; letter-spacing: 0.1em; }
.main { flex-wrap: nowrap; }
.right { display: flex; gap: 2px; }
.right button { border-color: transparent; }
@media (max-width: 720px) {
  .topbar { gap: 4px; padding: 6px 8px; }
  .brand { font-size: var(--fs-md); padding: 5px 4px; letter-spacing: 0; }
  .topbar button { padding: 5px 8px; }
  .right button span { display: none; }
  .topbar .right button { padding: 5px 6px; }
  .main { gap: 2px; }
  .main button { gap: 3px; padding: 5px 6px; font-size: var(--fs-sm); }
  .main button :deep(.game-icon) { display: none; }
}
@media (max-width: 400px) {
  .topbar { gap: 2px; padding: 6px 4px; }
  .main button { padding: 5px 3px; }
  .topbar .right button { padding: 5px 3px; }
}
</style>
