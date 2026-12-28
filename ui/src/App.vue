<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import { useSettings } from './stores/settings'
import { useLongPressTip } from './composables/useLongPressTip'
import { useUi } from './stores/ui'
import HomeView from './views/HomeView.vue'
import GameView from './views/GameView.vue'
import NewGameView from './views/NewGameView.vue'
import WorldView from './views/WorldView.vue'
import PromptsView from './views/PromptsView.vue'
import TopBar from './components/TopBar.vue'
import SettingsDialog from './components/dialogs/SettingsDialog.vue'
import SavesDialog from './components/dialogs/SavesDialog.vue'
import RoutineDialog from './components/dialogs/RoutineDialog.vue'
import CharacterDialog from './components/dialogs/CharacterDialog.vue'
import HeroDialog from './components/dialogs/HeroDialog.vue'
import InspectDialog from './components/dialogs/InspectDialog.vue'
import SpotsDialog from './components/dialogs/SpotsDialog.vue'
import ImageDialog from './components/dialogs/ImageDialog.vue'
import RecordsDialog from './components/dialogs/RecordsDialog.vue'
import PanelDialog from './components/dialogs/PanelDialog.vue'
import MapDialog from './components/dialogs/MapDialog.vue'

const ui = useUi()
const settings = useSettings()
useLongPressTip()

const DIALOGS = {
  settings: SettingsDialog,
  saves: SavesDialog,
  routine: RoutineDialog,
  character: CharacterDialog,
  hero: HeroDialog,
  inspect: InspectDialog,
  image: ImageDialog,
  spots: SpotsDialog,
  records: RecordsDialog,
  panel: PanelDialog,
  map: MapDialog,
}
const current = computed(() => (ui.dialog ? DIALOGS[ui.dialog.name] : null))

watchEffect(() => document.documentElement.style.setProperty('--story-size', `${settings.fontSize}px`))
</script>

<template>
  <div class="shell">
    <TopBar v-if="ui.screen !== 'home'" />
    <div class="screen">
      <HomeView v-if="ui.screen === 'home'" />
      <GameView v-else-if="ui.screen === 'game'" />
      <NewGameView v-else-if="ui.screen === 'newGame'" />
      <WorldView v-else-if="ui.screen === 'world'" />
      <PromptsView v-else-if="ui.screen === 'prompts'" />
    </div>
  </div>
  <component :is="current" v-if="current && ui.dialog" :key="ui.dialog.name" v-bind="ui.dialog.props" @close="ui.close()" />
  <Transition name="toast"><div v-if="ui.toast" class="toast">{{ ui.toast }}</div></Transition>
</template>

<style>
.shell { height: 100%; display: flex; flex-direction: column; }
.screen { flex: 1; min-height: 0; position: relative; }
.toast {
  position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); z-index: 50;
  background: var(--panel-2); border: 1px solid var(--accent); border-radius: 999px; padding: 6px 18px;
  box-shadow: var(--glow);
}
.toast-enter-active, .toast-leave-active { transition: opacity 0.25s, transform 0.25s; }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translate(-50%, 8px); }
</style>
