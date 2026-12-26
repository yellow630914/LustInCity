<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import PanelSections from './PanelSections.vue'
import PortraitFigure from './PortraitFigure.vue'
import type { PanelSectionView } from '@engine/kernel/types'

// 有格子的面板（PanelSection.layout 'slots'）：一個部位一格；點一格，列出各節裡屬於這一格的列。
// 只有一組時排在形象圖兩側；分組或很多的排成整齊的格子（預設收起的節也收起）。
// 沒有對到格子的列與節照原來的列畫在下面。
const props = defineProps<{ sections: PanelSectionView[]; editing?: boolean; name: string }>()

const groups = computed(() => props.sections.filter((s) => s.layout === 'slots'))
const cells = computed(() =>
  groups.value.flatMap((s) =>
    (s.slots ?? []).map((slot) => {
      const rows = s.rows.filter((r) => r.slot?.includes(slot.id))
      return { ...slot, group: s.id, text: rows.map((r) => r.text ?? r.label ?? '').filter(Boolean).join('、') }
    }),
  ),
)
const ids = computed(() => new Set(cells.value.map((c) => c.id)))
/** 只有一組、格數不太多的圍著形象圖排（穿著）；分了組或太多的排成整齊的格子（刺青位置） */
const around = computed(() => groups.value.length === 1 && cells.value.length <= 24)
const sides = computed(() => {
  const half = Math.ceil(cells.value.length / 2)
  return [cells.value.slice(0, half), cells.value.slice(half)]
})

const chosen = ref<string>()
const sel = computed(() => cells.value.find((c) => c.id === chosen.value) ?? (chosen.value === undefined ? cells.value.find((c) => c.text) : undefined))
const detail = computed(() => {
  const id = sel.value?.id
  if (!id) return []
  return props.sections
    .map((s): PanelSectionView => ({ ...s, note: undefined, collapsed: false, rows: s.rows.filter((r) => r.slot?.includes(id)) }))
    .filter((s) => s.rows.length)
})
const rest = computed(() =>
  props.sections
    .map((s): PanelSectionView => ({ ...s, rows: s.rows.filter((r) => !r.slot?.some((x) => ids.value.has(x))) }))
    .filter((s, i) => s.rows.length || (!props.sections[i]!.rows.length && s.layout !== 'slots')),
)

const detailEl = ref<HTMLElement | null>(null)
async function pick(id: string) {
  chosen.value = id
  await nextTick()
  // 窄螢幕列表在格子下面：捲到看得到
  if (window.matchMedia('(max-width: 720px)').matches) detailEl.value?.scrollIntoView({ block: 'nearest' })
}
</script>

<template>
  <div class="slots" data-testid="hero-slots">
    <div class="top">
      <div v-if="around" class="stage">
        <PortraitFigure id="pc" :name="name" class="mid" />
        <div v-for="(side, i) in sides" :key="i" class="side" :class="i ? 'right' : 'left'">
          <button v-for="c in side" :key="c.id" type="button" class="cell" :class="{ empty: !c.text, on: sel?.id === c.id }" :aria-pressed="sel?.id === c.id" :title="c.text || undefined" data-testid="slot" :data-id="c.id" @click="pick(c.id)"><span class="k">{{ c.name }}</span><span class="v">{{ c.text || '空' }}</span></button>
        </div>
      </div>
      <div v-else class="board">
        <component :is="g.collapsed ? 'details' : 'section'" v-for="g in groups" :key="g.id" data-testid="slot-group" :data-id="g.id">
          <component :is="g.collapsed ? 'summary' : 'h4'">{{ g.title }}</component>
          <div class="cellgrid">
            <button v-for="c in cells.filter((x) => x.group === g.id)" :key="c.id" type="button" class="cell" :class="{ empty: !c.text, on: sel?.id === c.id }" :aria-pressed="sel?.id === c.id" :title="c.text || undefined" data-testid="slot" :data-id="c.id" @click="pick(c.id)"><span class="k">{{ c.name }}</span><span class="v">{{ c.text || '空' }}</span></button>
          </div>
        </component>
      </div>
      <div ref="detailEl" class="detail" data-testid="slot-detail">
        <template v-if="sel">
          <h4>{{ sel.name }}</h4>
          <PanelSections v-if="detail.length" :key="sel.id" :sections="detail" :editing="editing" />
          <p v-else class="muted small">這一格是空的。</p>
        </template>
        <p v-else class="muted small">點一格看裡面有什麼。</p>
      </div>
    </div>
    <div v-if="rest.length" data-testid="slot-rest">
      <PanelSections :sections="rest" :editing="editing" />
    </div>
  </div>
</template>

<style scoped>
.slots { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
.top { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 12px; align-items: start; }
.stage { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); gap: 10px; align-items: stretch; }
.mid { grid-column: 2; grid-row: 1; align-self: center; }
.side { display: flex; flex-direction: column; justify-content: space-between; gap: 6px; min-width: 0; grid-row: 1; }
.side.left { grid-column: 1; }
.side.right { grid-column: 3; }
.cell { display: flex; flex-direction: column; align-items: flex-start; gap: 0; padding: 4px 8px; min-width: 0; text-align: left; line-height: 1.35; background: var(--panel); }
.cell .k { font-size: var(--fs-xs); color: var(--muted); }
.cell .v { font-size: var(--fs-sm); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cell.empty { border-style: dashed; }
.cell.empty .v { color: var(--muted); opacity: 0.6; }
.cell.on { border-color: var(--accent); background: #ff5fa214; }
.cell.on .v { color: var(--accent); }
.board { display: grid; gap: 10px; min-width: 0; }
.board h4, .board summary { margin: 0 0 6px; color: var(--title); font-size: var(--fs-sm); font-weight: 700; }
.board summary { cursor: pointer; }
.cellgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 6px; }
.detail { min-width: 0; }
.detail h4 { margin: 0 0 6px; color: var(--title); font-size: var(--fs-md); }
@media (max-width: 720px) {
  .top { grid-template-columns: minmax(0, 1fr); }
  .stage { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
  .mid { --portrait-w: 130px; grid-column: 1 / -1; grid-row: auto; justify-self: center; }
  .side { display: contents; }
}
</style>
