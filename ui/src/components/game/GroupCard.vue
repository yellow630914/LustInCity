<script setup lang="ts">
import { computed } from 'vue'
import type { StatusTab } from '@engine/pipeline/panels'
import GameIcon from '@/components/ui/GameIcon.vue'
import { type IconName } from '@/components/ui/iconPaths'
import { useUi } from '@/stores/ui'

// 一個狀態欄群組（模組在引擎端定義，這裡只負責畫）；側欄與裝置裡的頁共用
const props = defineProps<{ group: StatusTab['groups'][number] }>()
const ui = useUi()
const g = computed(() => props.group)
const isOpen = computed(() => ui.openGroups.includes(g.value.id))
</script>

<template>
  <section class="card group" data-testid="status-group" :data-id="g.id">
    <h4>
      <button v-if="g.collapsed" class="ghost fold" :aria-expanded="isOpen" :aria-label="`${isOpen ? '收起' : '展開'}${g.title}`" data-testid="status-group-toggle" @click="ui.toggleGroup(g.id, !isOpen)">{{ isOpen ? '▾' : '▸' }}</button>
      <GameIcon :name="(g.icon as IconName) ?? 'sliders'" :size="14" />
      <button v-if="g.panel" class="ghost gtitle" :title="`打開「${g.title}」`" data-testid="status-group-open" :data-panel="g.panel" @click="ui.openPanel(g.panel)">{{ g.title }}</button>
      <span v-else class="gtitle">{{ g.title }}</span>
    </h4>
    <div v-if="!g.collapsed || isOpen" class="items">
      <div v-for="(it, i) in g.items" :key="i" class="item small" :class="{ bar: it.kind === 'meter' }" :title="it.hint">
        <span v-if="it.label" class="label muted">{{ it.label }}</span>
        <span v-if="it.kind === 'meter'" class="meter"><span :style="{ width: `${Math.max(0, Math.min(100, ((it.value ?? 0) / (it.max || 100)) * 100))}%` }" /></span>
        <span v-if="it.kind === 'meter'" class="num">{{ it.value }}<template v-if="it.max">/{{ it.max }}</template><span v-if="it.note" class="muted note-inline">{{ it.note }}</span></span>
        <span v-else-if="it.kind === 'tags'" class="tags"><span v-for="t in it.tags ?? []" :key="t" class="chip">{{ t }}</span></span>
        <span v-else class="text">{{ it.text }}</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.card { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; }
h4 { margin: 0 0 6px; color: var(--title); font-size: var(--fs-sm); display: flex; align-items: center; gap: 4px; }
/* 數值條用同一組欄：名稱長短不同時起點仍對齊 */
.items { display: grid; grid-template-columns: max-content minmax(0, 1fr) max-content; column-gap: 8px; }
.item { grid-column: 1 / -1; display: flex; align-items: center; gap: 8px; margin: 4px 0; min-width: 0; }
.item.bar { display: grid; grid-template-columns: subgrid; }
.item.bar > .meter { grid-column: 2; }
.item.bar > .num { grid-column: 3; }
.label { min-width: 3em; }
.meter { flex: 1; height: 6px; border-radius: 3px; background: #ffffff14; overflow: hidden; }
.meter > span { display: block; height: 100%; background: linear-gradient(90deg, var(--accent-2), var(--accent)); }
.num { font-variant-numeric: tabular-nums; }
.text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.fold { border: none; padding: 0 4px; min-width: 1.4em; line-height: 1; }
.gtitle { color: inherit; font-size: inherit; font-weight: inherit; }
button.gtitle { border: none; padding: 0; background: transparent; text-decoration: underline dotted; text-underline-offset: 3px; }
.note-inline { white-space: nowrap; margin-left: 4px; }
.tags { display: flex; flex-wrap: wrap; gap: 4px; }
.tags .chip { color: var(--accent); }
</style>
