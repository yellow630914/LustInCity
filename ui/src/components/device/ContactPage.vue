<script setup lang="ts">
import { computed, watch } from 'vue'
import Avatar from '@/components/game/Avatar.vue'
import PanelSections from '@/components/game/PanelSections.vue'
import { useDevice } from '@/stores/device'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

// 聯絡人頁：名字、簡介、面板、直達某個 App 的按鈕
const props = defineProps<{ id: string }>()
const game = useGame()
const device = useDevice()
const ui = useUi()
const person = computed(() => {
  void game.view
  return device.contact(props.id)
})
watch(person, (p) => { if (!p) device.layers.pop() })
</script>

<template>
  <div v-if="person" class="contact" data-testid="device-contact">
    <div class="who">
      <Avatar :id="person.id" :name="person.name" :size="72" />
      <h3>{{ person.name }}</h3>
      <p v-if="person.text" class="muted small">{{ person.text }}</p>
    </div>
    <div class="btns">
      <button v-for="b in person.buttons" :key="b.id" class="primary" :class="{ off: b.disabled }" :aria-disabled="b.disabled ? 'true' : undefined" @click="b.disabled ? ui.notify(b.disabled) : device.openApp(b.app, b.to)">{{ b.label }}</button>
      <button @click="ui.open('character', { id: person.id })">完整資料</button>
    </div>
    <section v-for="p in person.panels" :key="p.id" data-testid="status-person-panel" :data-id="p.id">
      <h4>{{ p.title }}</h4>
      <PanelSections :sections="p.sections" />
    </section>
  </div>
</template>

<style scoped>
.contact { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; align-content: start; }
.who { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 4px; }
.who h3, .who p { margin: 0; }
.btns { display: flex; justify-content: center; gap: 8px; flex-wrap: wrap; }
.off { opacity: 0.45; }
h4 { margin: 0 0 4px; font-size: var(--fs-sm); color: var(--title); }
</style>
