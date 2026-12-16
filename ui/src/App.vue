<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import { useSettings } from './stores/settings'
import { useUi } from './stores/ui'
import HomeView from './views/HomeView.vue'
import GameView from './views/GameView.vue'
import SettingsDialog from './components/dialogs/SettingsDialog.vue'
import PromptsDialog from './components/dialogs/PromptsDialog.vue'
import WorldDialog from './components/dialogs/WorldDialog.vue'
import NewGameDialog from './components/dialogs/NewGameDialog.vue'
import SavesDialog from './components/dialogs/SavesDialog.vue'
import CharacterDialog from './components/dialogs/CharacterDialog.vue'
import InspectDialog from './components/dialogs/InspectDialog.vue'
import ImageDialog from './components/dialogs/ImageDialog.vue'
import RecordsDialog from './components/dialogs/RecordsDialog.vue'

const ui = useUi()
const settings = useSettings()

const DIALOGS = {
  settings: SettingsDialog,
  prompts: PromptsDialog,
  world: WorldDialog,
  newGame: NewGameDialog,
  saves: SavesDialog,
  character: CharacterDialog,
  inspect: InspectDialog,
  image: ImageDialog,
  records: RecordsDialog,
}
const current = computed(() => (ui.dialog ? DIALOGS[ui.dialog.name] : null))

watchEffect(() => document.documentElement.style.setProperty('--story-size', `${settings.fontSize}px`))
</script>

<template>
  <HomeView v-if="ui.screen === 'home'" />
  <GameView v-else />
  <component :is="current" v-if="current && ui.dialog" :key="ui.dialog.name" v-bind="ui.dialog.props" @close="ui.close()" />
  <Transition name="toast"><div v-if="ui.toast" class="toast">{{ ui.toast }}</div></Transition>
</template>

<style>
.toast {
  position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); z-index: 50;
  background: var(--panel-2); border: 1px solid var(--accent); border-radius: 999px; padding: 6px 18px;
  box-shadow: var(--glow);
}
.toast-enter-active, .toast-leave-active { transition: opacity 0.25s, transform 0.25s; }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translate(-50%, 8px); }
</style>
