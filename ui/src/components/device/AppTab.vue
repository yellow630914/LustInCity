<script setup lang="ts">
import type { StatusTab } from '@engine/pipeline/panels'
import GroupCard from '@/components/game/GroupCard.vue'
import PanelSections from '@/components/game/PanelSections.vue'
import PanelPage from './PanelPage.vue'

// 一整頁變成的 App：和原本的分頁同樣的群組、面板、按鈕
defineProps<{ page: StatusTab }>()
</script>

<template>
  <div class="apptab">
    <GroupCard v-for="g in page.groups" :key="g.id" :group="g" />
    <section v-for="p in page.person" :key="p.id" data-testid="status-person-panel" :data-id="p.id">
      <h4>{{ p.title }}</h4>
      <PanelSections :sections="p.sections" />
    </section>
    <section v-for="p in page.panels" :key="p.id" data-testid="device-panel" :data-id="p.id">
      <h4 v-if="page.panels.length > 1">{{ p.title }}</h4>
      <PanelPage :panel="p.id" :sections="p.sections" />
    </section>
  </div>
</template>

<style scoped>
.apptab { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; align-content: start; }
h4 { margin: 0 0 4px; font-size: var(--fs-sm); color: var(--title); }
</style>
