<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

// 地圖的樹狀圖：由上而下三層（上一層、同層、下一層）。一排放不下就換行，不橫向捲動。
// 六角形＝裡面還有地方，圓角方形＝沒有。只負責排版與畫線。
interface Item { id: string; name: string; level: string; kids: number; off: boolean }
const props = defineProps<{ up: Item | null; same: Item[]; down: Item[]; selected: string; here: string; path: string[] }>()
const emit = defineEmits<{ select: [id: string] }>()

const box = ref<HTMLElement | null>(null)
const width = ref(600)
let observer: ResizeObserver | undefined
onMounted(() => {
  observer = new ResizeObserver(([e]) => e && (width.value = Math.floor(e.contentRect.width)))
  observer.observe(box.value!)
})
onBeforeUnmount(() => observer?.disconnect())

const H = 46
const PITCH = 82
const GAP = 8
/** 兩側留給跨排連線的寬度 */
const EDGE = 12
// 先照最小寬度算一排幾個，剩下的寬度再平分給節點
const minW = computed(() => (width.value >= 600 ? 132 : 92))
const perRow = computed(() => Math.max(1, Math.floor((width.value - EDGE * 2 + GAP) / (minW.value + GAP))))
const nodeW = computed(() => Math.min(148, Math.floor((width.value - EDGE * 2 + GAP) / perRow.value) - GAP))

type Placed = Item & { x: number; y: number; row: number; layer: 'up' | 'same' | 'down'; lines: string[] }
/** 名稱最多兩行，放不下用刪節號（寬度用字數估：全形 1、半形 0.55） */
function wrap(name: string, units: number): string[] {
  const size = (c: string) => (c > '\u2fff' ? 1 : 0.58)
  const out = ['']
  let used = 0
  const chars = [...name]
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!
    if (used + size(c) > units) {
      if (out.length === 2) {
        out[1] = `${[...out[1]!].slice(0, -1).join('')}…`
        break
      }
      out.push('')
      used = 0
    }
    out[out.length - 1] += c
    used += size(c)
  }
  return out
}

const layout = computed(() => {
  const W = width.value
  const units = (nodeW.value - 16) / 13
  let y = H / 2 + 4
  const nodes: Placed[] = []
  const place = (items: Item[], layer: Placed['layer']) => {
    const per = perRow.value
    for (let i = 0; i < items.length; i += per) {
      const row = items.slice(i, i + per)
      // 換行時靠左對齊成整齊的格子，只有一排時置中
      const count = items.length > per ? per : row.length
      const left = W / 2 - (count * (nodeW.value + GAP) - GAP) / 2 + nodeW.value / 2
      row.forEach((n, j) => nodes.push({ ...n, x: left + j * (nodeW.value + GAP), y, row: i / per, layer, lines: wrap(n.name, units) }))
      y += PITCH
    }
    if (items.length) y += 12
  }
  if (props.up) place([props.up], 'up')
  place(props.same, 'same')
  place(props.down, 'down')
  return { nodes, height: y - 12 - PITCH + H / 2 + 26 }
})

const onPath = (id: string) => props.path.includes(id)

/** 連線：上一層 → 同層、選中的 → 下一層。目標只有一排時畫弧線，多排時走左邊的幹線 */
const edges = computed(() => {
  const { nodes } = layout.value
  const W = width.value
  const sel = nodes.find((n) => n.layer === 'same' && n.id === props.selected)
  const lines: { key: string; d: string; hot: boolean }[] = []
  const link = (from: Placed, layer: 'same' | 'down') => {
    const to = nodes.filter((n) => n.layer === layer)
    if (!to.length) return
    const multi = to.some((n) => n.row > 0)
    const top = Math.min(...to.map((n) => n.y)) - H / 2
    // 來源下面還有同層的排：從右邊繞下去，不穿過節點
    const around = nodes.some((n) => n.layer === from.layer && n.row > from.row)
    for (const n of to) {
      const sy = from.y + H / 2
      const ty = n.y - H / 2
      let d: string
      let sx = from.x
      let start = `M${sx} ${sy}`
      if (around) {
        start += `V${sy + 22}H${W - 4}V${top - 14}`
        sx = W - 4
      }
      if (multi) d = `${start}V${around ? top - 10 : sy + 24}H4V${ty - 8}H${n.x}V${ty}`
      else if (around) d = `${start}H${n.x}V${ty}`
      else d = `${start}C${sx} ${sy + 36} ${n.x} ${ty - 36} ${n.x} ${ty}`
      lines.push({ key: `${from.id}>${n.id}`, d, hot: onPath(from.id) && onPath(n.id) })
    }
  }
  const up = nodes.find((n) => n.layer === 'up')
  if (up) link(up, 'same')
  if (sel) link(sel, 'down')
  else if (!up) link(nodes[0]!, 'down')
  // 強調的畫在最後面（最上層）
  return lines.sort((a, b) => Number(a.hot) - Number(b.hot))
})

function shape(n: Placed): string {
  const w = nodeW.value / 2
  const h = H / 2
  return `${-w},0 ${-w + 11},${-h} ${w - 11},${-h} ${w},0 ${w - 11},${h} ${-w + 11},${h}`
}
const sub = (n: Placed) => [n.level, n.id === props.here ? '你在這裡' : n.kids ? `${n.kids} 個地點` : ''].filter(Boolean).join(' · ')
const label = (n: Placed) => [n.name, n.level, n.id === props.here ? '你在這裡' : '', n.kids ? `裡面有 ${n.kids} 個地點` : '', n.off ? '現在去不了' : ''].filter(Boolean).join('，')

defineExpose({
  hasFocus: () => !!box.value?.contains(document.activeElement),
  focus: (id: string) => box.value?.querySelector<SVGGElement>(`[data-id="${CSS.escape(id)}"]`)?.focus(),
})
</script>

<template>
  <div ref="box" class="tree">
    <svg :width="width" :height="layout.height" :viewBox="`0 0 ${width} ${layout.height}`">
      <path v-for="e in edges" :key="e.key" class="edge" :class="{ hot: e.hot }" :d="e.d" />
      <g
        v-for="n in layout.nodes"
        :key="n.id"
        class="node"
        :class="{ sel: n.id === selected, here: n.id === here, path: onPath(n.id), off: n.off }"
        :style="{ transform: `translate(${n.x}px, ${n.y}px)` }"
        role="button"
        tabindex="0"
        :aria-label="label(n)"
        :aria-pressed="n.id === selected"
        data-testid="map-node"
        :data-id="n.id"
        :data-layer="n.layer"
        :data-kids="n.kids"
        @click="emit('select', n.id)"
        @keydown.enter.prevent="emit('select', n.id)"
        @keydown.space.prevent="emit('select', n.id)"
      >
        <title>{{ n.name }}</title>
        <polygon v-if="n.kids" class="shape" :points="shape(n)" />
        <rect v-else class="shape" :x="-nodeW / 2" :y="-H / 2" :width="nodeW" :height="H" rx="9" />
        <text class="name"><tspan v-for="(l, i) in n.lines" :key="i" x="0" :y="n.lines.length > 1 ? i * 15 - 3 : 4.5">{{ l }}</tspan></text>
        <text v-if="sub(n)" class="sub" :y="H / 2 + 14" data-testid="map-sub">{{ sub(n) }}</text>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.tree { min-width: 0; overflow: hidden; border: 1px solid var(--border); border-radius: 10px; background: var(--panel); }
svg { display: block; max-width: 100%; }
.edge { fill: none; stroke: var(--border); stroke-width: 1.5; animation: appear 0.25s; }
.edge.hot { stroke: var(--accent); }
.node { cursor: pointer; outline: none; transition: transform 0.25s; animation: appear 0.25s; }
.shape { fill: var(--panel-2); stroke: var(--muted); stroke-width: 1.2; }
.node:hover .shape { stroke: var(--title); }
.node.path .shape { stroke: var(--accent); stroke-width: 1.8; }
.node.here .shape { stroke: var(--accent); stroke-width: 3; }
.node.sel .shape { stroke: var(--accent-2); stroke-width: 2.6; }
.node:focus-visible .shape { stroke: var(--warn); stroke-width: 3; stroke-dasharray: 5 3; }
.node.off .shape, .node.off .name { opacity: 0.5; }
text { text-anchor: middle; pointer-events: none; }
.name { fill: var(--text); font-size: 13px; }
.sub { fill: var(--muted); font-size: 11px; paint-order: stroke; stroke: var(--panel); stroke-width: 4px; }
.node.here .sub { fill: var(--accent); }
@keyframes appear { from { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .node, .edge { transition: none; animation: none; } }
</style>
