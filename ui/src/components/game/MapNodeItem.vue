<script setup lang="ts">
import { computed } from 'vue'
import type { MapNodeView } from '@engine/pipeline/map'
import GameIcon from '@/components/ui/GameIcon.vue'
import { useGame } from '@/stores/game'
import { ICON_PATHS, type IconName } from '@/components/ui/iconPaths'

// 地圖上的一個地點（遞迴：有下層的可以展開）。只畫引擎給的資料；到不到得了、灰掉的理由都照 mapView。
// 下層有 level 的由高到低疊成剖面（地下在最下面）；沒有 level 的照資料順序列在前面。
const props = defineProps<{ node: MapNodeView; byParent: Map<string, MapNodeView[]>; open: Set<string>; depth?: number }>()
const emit = defineEmits<{ toggle: [id: string]; go: [id: string] }>()

const game = useGame()
const kids = computed(() => props.byParent.get(props.node.id) ?? [])
const isOpen = computed(() => props.open.has(props.node.id))
const groups = computed(() => {
  const plain = kids.value.filter((k) => typeof k.level !== 'number')
  const levels = [...new Set(kids.value.filter((k) => typeof k.level === 'number').map((k) => k.level as number))].sort((a, b) => b - a)
  return [
    ...(plain.length ? [{ level: null as number | null, items: plain }] : []),
    ...levels.map((l) => ({ level: l as number | null, items: kids.value.filter((k) => k.level === l) })),
  ]
})
const levelText = (n: number) => (n < 0 ? `B${-n}` : `${n}F`)
const routeText = computed(() => {
  const r = props.node.route
  if (!r) return ''
  return `${r.via.length ? `${r.via.join('＋')} ` : ''}${r.minutes} 分`
})
const noteIcon = (n?: string): IconName | null => (n && n in ICON_PATHS ? (n as IconName) : null)
</script>

<template>
  <li class="node" :class="{ here: node.here, off: !!node.disabled }" data-testid="map-node" :data-id="node.id">
    <div class="main">
      <button v-if="kids.length" class="ghost fold" :aria-expanded="isOpen" :aria-label="`${isOpen ? '收起' : '展開'}${node.name}`" data-testid="map-fold" @click="emit('toggle', node.id)">{{ isOpen ? '▾' : '▸' }}</button>
      <span v-else class="fold-pad" />
      <div class="info">
        <p class="title">
          <strong>{{ node.name }}</strong>
          <span v-if="node.here" class="chip here-tag" data-testid="map-here">你在這裡</span>
          <span v-for="t in node.tags" :key="t" class="tag small muted">#{{ t }}</span>
        </p>
        <p v-if="node.notes.length" class="notes small">
          <span v-for="(n, i) in node.notes" :key="i" class="note" data-testid="map-note"><GameIcon v-if="noteIcon(n.icon)" :name="noteIcon(n.icon)!" :size="13" />{{ n.text }}</span>
        </p>
        <p v-if="node.disabled" class="reason small" data-testid="map-reason">{{ node.disabled }}</p>
      </div>
      <span v-if="routeText" class="route small muted" data-testid="map-route">{{ routeText }}</span>
      <span v-if="node.go" class="gowrap" :title="game.pickHold || (node.disabled ?? undefined)">
        <button class="small" :class="node.disabled || game.pickHold ? '' : 'primary'" :disabled="!!node.disabled || !!game.pickHold" data-testid="map-go" :aria-label="`前往${node.name}`" @click="emit('go', node.id)"><GameIcon name="road" :size="14" />前往</button>
      </span>
    </div>
    <ul v-if="kids.length && isOpen" class="kids" data-testid="map-kids">
      <template v-for="(g, gi) in groups" :key="gi">
        <li v-if="g.level !== null" class="level small muted" data-testid="map-level">{{ levelText(g.level) }}</li>
        <MapNodeItem v-for="k in g.items" :key="k.id" :node="k" :by-parent="byParent" :open="open" :depth="(depth ?? 0) + 1" @toggle="emit('toggle', $event)" @go="emit('go', $event)" />
      </template>
    </ul>
  </li>
</template>

<style scoped>
.node { list-style: none; }
.main { display: flex; align-items: flex-start; gap: 6px; padding: 6px 8px; border: 1px solid var(--border); border-radius: 8px; background: var(--panel); margin: 4px 0; }
.node.here > .main { border-color: var(--accent); box-shadow: var(--glow); }
.node.off > .main { opacity: 0.85; }
.fold { border: none; padding: 0 4px; min-width: 1.6em; line-height: 1.6; }
.fold-pad { display: inline-block; min-width: 1.6em; }
.info { flex: 1; min-width: 0; }
.title { margin: 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; overflow-wrap: anywhere; }
.here-tag { color: var(--accent); border-color: var(--accent); }
.notes { margin: 2px 0 0; display: flex; flex-wrap: wrap; gap: 2px 10px; color: var(--accent-2); }
.note { display: inline-flex; align-items: center; gap: 3px; }
.reason { margin: 2px 0 0; color: var(--warn); overflow-wrap: anywhere; }
.route { white-space: nowrap; padding-top: 3px; }
.gowrap { flex: none; }
.gowrap button { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.kids { margin: 0; padding: 0 0 0 14px; border-left: 1px dashed var(--border); margin-left: 12px; }
.level { list-style: none; margin: 8px 0 0; padding: 0 4px; letter-spacing: 0.1em; border-bottom: 1px solid #ffffff10; }
@media (max-width: 720px) {
  .main { flex-wrap: wrap; }
  .info { flex-basis: calc(100% - 2.4em); }
  .route { margin-left: 2em; }
  .kids { padding-left: 6px; margin-left: 6px; }
}
</style>
