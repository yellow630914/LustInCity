<script setup lang="ts">
import { computed, ref } from 'vue'
import type { PanelSectionView } from '@engine/kernel/types'
import PanelSections from '@/components/game/PanelSections.vue'
import EditToggle from '@/components/ui/EditToggle.vue'
import { useDevice } from '@/stores/device'

// 裝置裡畫一個面板的節：超過三節時前兩節展開，其他收成一列、點進去看那一節（每個面板都一樣）。only：只看那一節
const props = defineProps<{ panel: string; sections: PanelSectionView[]; only?: string }>()
const device = useDevice()
const editing = ref(false)
const editable = computed(() => props.sections.some((s) => s.rows.some((r) => r.buttons?.some((b) => b.instant))))
const split = computed(() => props.only === undefined && props.sections.length > 3)
const shown = computed(() => {
  if (props.only !== undefined) return props.sections.filter((s) => s.id === props.only).map((s) => ({ ...s, collapsed: false }))
  return split.value ? props.sections.slice(0, 2) : props.sections
})
const rest = computed(() => (split.value ? props.sections.slice(2) : []))
</script>

<template>
  <div class="panelpage">
    <div v-if="editable" class="edit-bar"><EditToggle v-model="editing" /></div>
    <PanelSections :sections="shown" :editing="editing" />
    <div v-if="rest.length" class="more">
      <button v-for="s in rest" :key="s.id" class="ghost morerow" data-testid="device-section" :data-id="s.id" @click="device.openSection(panel, s.id)">
        <span class="t">{{ s.title ?? '更多' }}</span><span class="muted small">{{ s.note ?? `${s.rows.length} 項` }}</span><span aria-hidden="true">›</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.panelpage { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.edit-bar { display: flex; justify-content: flex-end; }
.more { border: 1px solid var(--border); border-radius: 10px; background: var(--panel); }
.morerow { display: flex; width: 100%; border: none; border-radius: 0; padding: 10px 12px; justify-content: flex-start; white-space: normal; text-align: left; }
.morerow + .morerow { border-top: 1px solid #ffffff0f; }
.t { flex: 1; min-width: 0; color: var(--title); }
</style>
