<script setup lang="ts">
import { computed, reactive } from 'vue'
import Dialog from '../ui/Dialog.vue'
import MapNodeItem from '../game/MapNodeItem.vue'
import { useGame } from '@/stores/game'
import { useSettings } from '@/stores/settings'
import { useUi } from '@/stores/ui'

// 地圖（04 章 §6）：資料全由 game.map 給（引擎算好層級、標籤、註記、路程與灰掉的理由），這裡只排版。
// 沒有上層的地點是頂層（依路程排序，近的在前，目前地點排第一）；有下層的可以展開，目前地點的上層預設展開。
const emit = defineEmits<{ close: [] }>()
const game = useGame()
const settings = useSettings()
const ui = useUi()

const nodes = computed(() => game.map)
const byId = computed(() => new Map(nodes.value.map((n) => [n.id, n])))
const byParent = computed(() => {
  const m = new Map<string, typeof nodes.value>()
  for (const n of nodes.value) {
    if (!n.parentId || !byId.value.has(n.parentId)) continue
    m.set(n.parentId, [...(m.get(n.parentId) ?? []), n])
  }
  return m
})
const roots = computed(() =>
  nodes.value
    .filter((n) => !n.parentId || !byId.value.has(n.parentId))
    .map((n, i) => ({ n, i }))
    .sort((a, b) => (a.n.route?.minutes ?? -1) - (b.n.route?.minutes ?? -1) || a.i - b.i)
    .map((x) => x.n),
)

// 展開的地點：目前地點的所有上層
const open = reactive(new Set<string>())
for (let n = byId.value.get(game.view?.state.locationId ?? ''), guard = 0; n && guard < 32; guard++) {
  const p = n.parentId ? byId.value.get(n.parentId) : undefined
  if (p) open.add(p.id)
  n = p
}
function toggle(id: string) {
  if (open.has(id)) open.delete(id)
  else open.add(id)
}

async function go(id: string) {
  if (game.busy) return
  // 寫抵達描寫要呼叫 AI：服務沒設定好時先去設定（安靜的一輪不用）
  if (settings.travelNarration && !game.aiReady) {
    ui.notify('還沒設定 AI 服務')
    ui.open('settings')
    return
  }
  emit('close')
  await game.travel(id)
}
</script>

<template>
  <Dialog title="地圖" icon="map" width="820px" class="map-dlg" @close="emit('close')">
    <p v-if="game.pickHold" class="hold small" data-testid="pick-hold">{{ game.pickHold }}</p>
    <p v-if="!nodes.length" class="muted">這個世界沒有地點。</p>
    <ul v-else class="roots" data-testid="map">
      <MapNodeItem v-for="n in roots" :key="n.id" :node="n" :by-parent="byParent" :open="open" @toggle="toggle" @go="go" />
    </ul>
    <p class="small muted hint">點「前往」會用掉路程的時間，成為一輪（可以重新判定、重生成）。灰掉的地點會寫出現在去不了的理由。</p>
  </Dialog>
</template>

<style scoped>
.roots { margin: 0; padding: 0; }
.hint { margin: 12px 0 0; }
.hold { color: var(--warn); margin: 0 0 8px; }
</style>

<style>
@media (max-width: 720px) {
  dialog.dlg.map-dlg { width: 100vw !important; max-width: 100vw; height: 100dvh; max-height: 100dvh; border-radius: 0; border: none; }
}
</style>
