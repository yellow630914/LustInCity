<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import PanelSections from './PanelSections.vue'
import TabBar from '@/components/ui/TabBar.vue'
import type { PanelButtonView, PanelRowView, PanelSectionView } from '@engine/kernel/types'
import { useGame } from '@/stores/game'

// 圖示格子（PanelSection.layout 'tiles'）：每節一頁；點一件或好幾件，底部一次處理。
// 一件：照引擎給的列與按鈕畫。好幾件：只放「每一件都有」的按鈕，按下去每一件各送一個。
const props = defineProps<{ sections: PanelSectionView[]; editing?: boolean }>()
const game = useGame()

const tab = ref('')
const picked = ref<string[]>([])
/** 底部那一行：排好了幾件，或不能做的理由 */
const said = ref('')

/** 「身上沒有東西」這類只有字的列不是一件東西 */
const isTile = (r: PanelRowView) => !!r.glyph
const cur = computed(() => props.sections.find((s) => s.id === tab.value) ?? props.sections[0])
const tabs = computed(() => props.sections.map((s) => ({ id: s.id, title: `${s.title ?? '更多'} ${s.rows.filter(isTile).length}`, icon: 'grid' })))
const tiles = computed(() => cur.value?.rows.filter(isTile) ?? [])
const chosen = computed(() => tiles.value.filter((r) => picked.value.includes(r.id)))
watch(() => cur.value?.id, () => {
  picked.value = []
  said.value = ''
})

function toggle(id: string) {
  said.value = ''
  picked.value = picked.value.includes(id) ? picked.value.filter((x) => x !== id) : [...chosen.value.map((r) => r.id), id]
}

// 要填值的、改資料的只在單選時出現
const forMany = (b: PanelButtonView) => !b.ask && !b.fields && !b.instant
/** 「同一顆按鈕」：字、指令、除了物品以外的參數都一樣 */
const sig = (r: PanelRowView, b: PanelButtonView) =>
  JSON.stringify([b.label, b.command.type, Object.entries(b.command.params).map(([k, v]) => [k, v === r.id ? null : v]).sort()])
const common = computed(() => {
  const [first, ...rest] = chosen.value
  if (!first || !rest.length) return []
  return (first.buttons ?? []).filter(forMany).flatMap((b) => {
    const key = sig(first, b)
    const all = chosen.value.map((r) => r.buttons?.find((x) => forMany(x) && sig(r, x) === key))
    if (all.some((x) => !x)) return []
    const list = all as PanelButtonView[]
    return [{ key, label: b.label, list, off: list.find((x) => x.disabled) }]
  })
})

function press(c: (typeof common.value)[number]) {
  if (c.off) {
    said.value = game.rejectionOf(c.off)
    return
  }
  let queued = 0
  const refused: string[] = []
  for (const b of c.list) {
    if (b.app) {
      const why = game.instant({ type: b.command.type, params: { ...b.command.params } })
      if (why) refused.push(why)
    } else if (game.stage(b)) queued++
  }
  picked.value = []
  said.value = refused[0] ?? (queued ? `「${c.label}」${queued} 件排進下一輪了` : c.list.every((b) => b.app) ? '' : '這些已經排進下一輪了')
}
</script>

<template>
  <div class="tiles-panel">
    <TabBar v-if="sections.length > 1" :tabs="tabs" :model-value="cur?.id ?? ''" testid="tile-tabs" @update:model-value="tab = $event" />
    <section v-if="cur" class="page-sec" data-testid="panel-section" :data-id="cur.id">
      <p v-if="cur.note" class="muted small">{{ cur.note }}</p>
      <div class="grid-tiles">
        <button v-for="r in tiles" :key="r.id" type="button" class="tile" :class="{ on: picked.includes(r.id), dim: r.muted }" :aria-pressed="picked.includes(r.id)" data-testid="tile" :data-id="r.id" @click="toggle(r.id)">
          <span class="glyph" aria-hidden="true">{{ r.glyph }}</span>
          <span class="tname">{{ r.text }}</span>
          <span v-if="r.sub" class="tsub muted">{{ r.sub }}</span>
        </button>
      </div>
      <p v-for="r in cur.rows.filter((x) => !isTile(x))" :key="r.id" class="muted small">{{ r.text }}</p>
    </section>
    <div v-if="chosen.length || said" class="bar" data-testid="tile-bar">
      <PanelSections v-if="chosen.length === 1 && cur" :sections="[{ id: cur.id, rows: chosen }]" :editing="editing" />
      <div v-else-if="chosen.length" class="multi">
        <span class="names small">{{ chosen.length }} 件：{{ chosen.map((r) => r.text).join('、') }}</span>
        <span class="btns">
          <button v-for="c in common" :key="c.key" class="small" :class="{ off: !!c.off }" :aria-disabled="c.off ? 'true' : undefined" :title="c.off?.disabled ? `不能按：${c.off.disabled}` : undefined" data-testid="tile-button" @click="press(c)">{{ c.label }}</button>
          <span v-if="!common.length" class="muted small">這幾件沒有可以一起做的事</span>
        </span>
      </div>
      <p v-if="said" class="small said" data-testid="tile-said">{{ said }}</p>
    </div>
  </div>
</template>

<style scoped>
.tiles-panel { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
.page-sec p { margin: 6px 0; }
.grid-tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 8px; }
.tile { display: flex; flex-direction: column; align-items: center; justify-content: flex-start; gap: 2px; padding: 10px 6px; border-radius: 10px; background: var(--panel); white-space: normal; text-align: center; line-height: 1.35; min-width: 0; }
.tile.on { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); background: #ff5fa214; }
.tile.dim { opacity: 0.6; }
.glyph { font-size: 26px; line-height: 1.3; }
.tname { font-size: var(--fs-sm); overflow-wrap: anywhere; }
.tsub { font-size: var(--fs-xs); overflow-wrap: anywhere; }
.bar { position: sticky; bottom: -14px; z-index: 1; background: var(--panel-2); border: 1px solid var(--accent); border-radius: 10px; padding: 8px 10px; max-height: 45vh; overflow: auto; }
.bar :deep(.psec) { border: none; background: transparent; padding: 0; }
.multi { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.names { flex: 1; min-width: 8em; overflow-wrap: anywhere; }
.btns { display: flex; flex-wrap: wrap; gap: 4px; }
button.off { opacity: 0.45; cursor: not-allowed; }
.said { margin: 4px 0 0; color: var(--accent-2); }
</style>
