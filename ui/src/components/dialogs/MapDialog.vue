<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import Dialog from '../ui/Dialog.vue'
import GameIcon from '../ui/GameIcon.vue'
import MapTree from '../game/MapTree.vue'
import { ICON_PATHS, type IconName } from '../ui/iconPaths'
import { useGame } from '@/stores/game'
import { useSettings } from '@/stores/settings'
import { useUi } from '@/stores/ui'

// 地圖（04 章 §6）：資料全由 game.map 給（引擎算好層級、標籤、註記、路程與灰掉的理由），這裡只排版。
// 只畫選中地點的上一層、同層、下一層；沒有上層的地點掛在「城市」這個根底下。
const emit = defineEmits<{ close: [] }>()
const game = useGame()
const settings = useSettings()
const ui = useUi()

/** 根（城市）的 id */
const ROOT = ''
const nodes = computed(() => game.map)
const byId = computed(() => new Map(nodes.value.map((n) => [n.id, n])))
const city = computed(() => game.view?.world.meta.city || '城市')
const here = computed(() => game.view?.state.locationId ?? ROOT)

const parentOf = (id: string) => {
  const p = byId.value.get(id)?.parentId
  return p && byId.value.has(p) ? p : ROOT
}
/** 上層 id → 下一層。同層：沒有樓層的在前（頂層依路程，目前地點第一），有樓層的由高到低 */
const children = computed(() => {
  const m = new Map<string, typeof nodes.value>()
  for (const n of nodes.value) {
    const p = parentOf(n.id)
    m.set(p, [...(m.get(p) ?? []), n])
  }
  for (const [p, list] of m) {
    const plain = list.filter((n) => typeof n.level !== 'number')
    if (p === ROOT) plain.sort((a, b) => (a.route?.minutes ?? -1) - (b.route?.minutes ?? -1))
    m.set(p, [...plain, ...list.filter((n) => typeof n.level === 'number').sort((a, b) => b.level! - a.level!)])
  }
  return m
})
/** 從最上層到這個地點（不含根） */
function chain(id: string): string[] {
  const out: string[] = []
  for (let x = id, guard = 0; x !== ROOT && byId.value.has(x) && guard < 32; x = parentOf(x), guard++) out.unshift(x)
  return out
}

const chosen = ref(byId.value.has(here.value) ? here.value : ROOT)
const sel = computed(() => (chosen.value === ROOT || byId.value.has(chosen.value) ? chosen.value : ROOT))
const node = computed(() => byId.value.get(sel.value))
const crumbs = computed(() => [{ id: ROOT, name: city.value }, ...chain(sel.value).map((id) => ({ id, name: byId.value.get(id)!.name }))])

const levelText = (n: number) => (n < 0 ? `B${-n}` : `${n}F`)
const view = (id: string) => {
  const n = byId.value.get(id)
  return { id, name: n?.name ?? city.value, level: typeof n?.level === 'number' ? levelText(n.level) : '', kids: children.value.get(id)?.length ?? 0, off: !!n?.disabled }
}
const layers = computed(() => ({
  up: sel.value === ROOT ? null : view(parentOf(sel.value)),
  same: sel.value === ROOT ? [view(ROOT)] : (children.value.get(parentOf(sel.value)) ?? []).map((n) => view(n.id)),
  down: (children.value.get(sel.value) ?? []).map((n) => view(n.id)),
}))
const path = computed(() => [ROOT, ...chain(here.value)])
const hereShown = computed(() => {
  const l = layers.value
  return l.up?.id === here.value || l.same.some((n) => n.id === here.value) || l.down.some((n) => n.id === here.value)
})

const tree = ref<InstanceType<typeof MapTree> | null>(null)
async function select(id: string) {
  const keep = tree.value?.hasFocus()
  chosen.value = id
  await nextTick()
  if (keep) tree.value?.focus(sel.value)
}

const routeText = computed(() => {
  const r = node.value?.route
  return r ? `${r.via.length ? `${r.via.join('＋')} ` : ''}${r.minutes} 分` : ''
})
const noteIcon = (n?: string): IconName | null => (n && n in ICON_PATHS ? (n as IconName) : null)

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
  <Dialog title="地圖" icon="map" width="860px" class="map-dlg" @close="emit('close')">
    <p v-if="game.pickHold" class="hold small" data-testid="pick-hold">{{ game.pickHold }}</p>
    <p v-if="!nodes.length" class="muted">這個世界沒有地點。</p>
    <div v-else class="map" data-testid="map">
      <nav class="crumbs small" aria-label="目前看的位置">
        <template v-for="(c, i) in crumbs" :key="c.id">
          <span v-if="i" class="muted" aria-hidden="true">›</span>
          <button type="button" class="ghost small" :class="{ active: c.id === sel }" data-testid="map-crumb" :data-id="c.id" @click="select(c.id)">{{ c.name }}</button>
        </template>
        <span class="grow" />
        <button v-if="!hereShown && byId.has(here)" type="button" class="small" data-testid="map-home" @click="select(here)"><GameIcon name="pin" :size="13" />回到我這裡</button>
      </nav>
      <MapTree ref="tree" :up="layers.up" :same="layers.same" :down="layers.down" :selected="sel" :here="here" :path="path" @select="select" />
      <div class="info" data-testid="map-info" :data-id="sel">
        <div class="text">
          <p class="title">
            <strong>{{ node?.name ?? city }}</strong>
            <span v-if="typeof node?.level === 'number'" class="small muted">{{ levelText(node.level) }}</span>
            <span v-for="t in node?.tags ?? []" :key="t" class="small muted">#{{ t }}</span>
            <span v-if="routeText" class="small muted" data-testid="map-route">{{ routeText }}</span>
            <span v-if="!node" class="small muted">{{ layers.down.length }} 個地點</span>
          </p>
          <p v-if="node?.notes.length" class="notes small">
            <span v-for="(n, i) in node.notes" :key="i" class="note" data-testid="map-note"><GameIcon v-if="noteIcon(n.icon)" :name="noteIcon(n.icon)!" :size="13" />{{ n.text }}</span>
          </p>
          <p v-if="node?.disabled" class="reason small" data-testid="map-reason">{{ node.disabled }}</p>
        </div>
        <span v-if="node?.here" class="here small" data-testid="map-here">你在這裡</span>
        <span v-else-if="node?.go" class="gowrap" :title="game.pickHold || (node.disabled ?? undefined)">
          <button :class="node.disabled || game.pickHold ? '' : 'primary'" :disabled="!!node.disabled || !!game.pickHold" data-testid="map-go" :aria-label="`前往${node.name}`" @click="go(node.id)"><GameIcon name="road" :size="14" />前往</button>
        </span>
      </div>
    </div>
    <p class="small muted hint">六角形裡面還有地方。按「前往」會用掉路程的時間，成為一輪。</p>
  </Dialog>
</template>

<style scoped>
.map { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.crumbs button { white-space: normal; text-align: left; }
.info { position: sticky; bottom: -14px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; background: var(--panel-2); border: 1px solid var(--border); border-radius: 10px; }
.text { flex: 1; min-width: min(100%, 12em); }
.title { margin: 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; overflow-wrap: anywhere; }
.notes { margin: 2px 0 0; display: flex; flex-wrap: wrap; gap: 2px 10px; color: var(--accent-2); }
.note { display: inline-flex; align-items: center; gap: 3px; }
.reason { margin: 2px 0 0; color: var(--warn); overflow-wrap: anywhere; }
.here { color: var(--accent); }
.gowrap { margin-left: auto; }
.hint { margin: 10px 0 0; }
.hold { color: var(--warn); margin: 0 0 8px; }
</style>

<style>
@media (max-width: 720px) {
  dialog.dlg.map-dlg { width: 100vw !important; max-width: 100vw; height: 100dvh; max-height: 100dvh; border-radius: 0; border: none; }
}
</style>
