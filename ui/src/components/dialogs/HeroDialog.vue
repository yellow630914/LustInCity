<script setup lang="ts">
import { computed, ref } from 'vue'
import Dialog from '../ui/Dialog.vue'
import TabBar from '../ui/TabBar.vue'
import EditToggle from '../ui/EditToggle.vue'
import PanelSections from '../game/PanelSections.vue'
import HeroSlots from '../game/HeroSlots.vue'
import ProtagonistBody from './ProtagonistBody.vue'
import { personTabs } from '@engine/pipeline/panels'
import { useGame } from '@/stores/game'

// 主角頁：引擎標了 hero 的面板、十四個部位、主角的人物頁面板，各一個分頁。分頁的名稱與順序照引擎。
const props = defineProps<{ tab?: string }>()
const emit = defineEmits<{ close: [] }>()
const game = useGame()

// 狀態物件本身不換（引擎直接改它），淺複製一份，tick 變了下游的 computed 才會重算
const st = computed(() => (game.view ? { ...game.view.state } : undefined))
const heroPanels = computed(() => game.panels('game').filter((p) => p.hero))
const ptabs = computed(() => {
  const s = game.session
  void game.view
  return s ? personTabs(s, 'pc') : []
})
type Tab = { id: string; title: string; icon?: string; badge?: number }
const tabs = computed<Tab[]>(() => {
  const own = heroPanels.value.map((p) => ({ id: `panel:${p.id}`, title: p.hero!.title, icon: p.icon }))
  const body = { id: 'body', title: '身體', icon: 'user' }
  // 身體排在第一個面板（穿著）後面
  return [...own.slice(0, 1), body, ...own.slice(1), ...ptabs.value.map((t) => ({ id: `tab:${t.tab.id}`, title: t.tab.title, icon: t.tab.icon, badge: t.badge }))]
})
const chosen = ref(props.tab ?? '')
const cur = computed(() => (tabs.value.some((t) => t.id === chosen.value) ? chosen.value : (tabs.value[0]?.id ?? '')))
const panel = computed(() => heroPanels.value.find((p) => `panel:${p.id}` === cur.value))
const slotted = computed(() => !!panel.value?.sections.some((s) => s.layout === 'slots'))
const ptab = computed(() => ptabs.value.find((t) => `tab:${t.tab.id}` === cur.value))

const aliases = computed(() => {
  void game.view
  return game.personAliases('pc')
})
const editing = ref(false)
const queued = computed(() => game.staged.length)
</script>

<template>
  <Dialog title="主角" icon="user" width="920px" class="hero-dlg" @close="emit('close')">
    <div v-if="st" class="hero" data-testid="hero">
      <div class="who">
        <h3>{{ st.protagonist.name }}</h3>
        <span class="muted small">{{ st.protagonist.age }} 歲 · {{ st.protagonist.pronouns }}</span>
        <span class="grow" />
        <EditToggle v-model="editing" />
      </div>
      <p v-if="aliases.length" class="small muted aliases" data-testid="person-aliases">又叫：{{ aliases.join('、') }}</p>
      <TabBar :tabs="tabs" :model-value="cur" testid="hero-tabs" @update:model-value="chosen = $event" />
      <template v-if="panel">
        <HeroSlots v-if="slotted" :key="panel.id" :sections="panel.sections" :editing="editing" :name="st.protagonist.name" />
        <PanelSections v-else :sections="panel.sections" :editing="editing" />
      </template>
      <ProtagonistBody v-else-if="cur === 'body'" :pc="st.protagonist" :editing="editing" :tick="st" />
      <template v-else>
        <section v-for="p in ptab?.panels ?? []" :key="p.id" data-testid="person-panel" :data-id="p.id">
          <h4>{{ p.title }}</h4>
          <PanelSections :sections="p.sections" :editing="editing" />
        </section>
      </template>
      <p v-if="queued" class="small muted queued" data-testid="hero-queued">下一輪排了 {{ queued }} 件事，送出時才判定。</p>
    </div>
  </Dialog>
</template>

<style scoped>
.hero { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; align-content: start; }
.who { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.who h3 { margin: 0; font-size: var(--fs-lg); }
h4 { margin: 0 0 6px; color: var(--accent-2); font-size: var(--fs-sm); }
.queued, .aliases { margin: 0; }
</style>

<style>
@media (max-width: 720px) {
  dialog.dlg.hero-dlg { width: 100vw !important; max-width: 100vw; height: 100dvh; max-height: 100dvh; border-radius: 0; border: none; }
}
</style>
