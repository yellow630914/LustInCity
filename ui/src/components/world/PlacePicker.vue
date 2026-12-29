<script setup lang="ts">
import { computed, ref } from 'vue'
import GameIcon from '../ui/GameIcon.vue'
import PlaceTree from './PlaceTree.vue'
import { placeIndex, type PlaceLike } from '@engine/world/places'

// 選一個地點：平常只有一顆按鈕寫著現在選的；按了在下面展開地點樹與搜尋，選了就收起來。
const props = defineProps<{
  modelValue?: string
  places: readonly PlaceLike[]
  /** 給朗讀與測試用的名稱 */
  label: string
  /** 可以不選時，不選的寫法（例：不固定） */
  empty?: string
  exclude?: ReadonlySet<string>
}>()
const emit = defineEmits<{ 'update:modelValue': [id: string | undefined] }>()

const open = ref(false)
const index = computed(() => placeIndex(props.places))
const now = computed(() => (props.modelValue ? index.value.get(props.modelValue) : undefined))
const path = computed(() => (now.value ? index.value.above(now.value.id).map((p) => p.name).join(' › ') : ''))
const button = ref<HTMLButtonElement>()
function pick(id?: string) {
  open.value = false
  emit('update:modelValue', id)
  button.value?.focus()
}
</script>

<template>
  <div class="picker" @keydown.esc="open && ($event.stopPropagation(), $event.preventDefault(), (open = false))">
    <button ref="button" type="button" class="now" :aria-label="label" :aria-expanded="open" :data-place="modelValue ?? ''" @click="open = !open">
      <span class="text"><span>{{ now?.name ?? (modelValue || empty || '選一個地點') }}</span><span v-if="path" class="muted small">{{ path }}</span></span>
      <GameIcon :name="open ? 'up' : 'down'" :size="12" />
    </button>
    <div v-if="open" class="panel" data-testid="place-panel">
      <button v-if="empty" type="button" class="ghost small" data-testid="place-empty" @click="pick()">{{ empty }}</button>
      <PlaceTree :places="places" :selected="modelValue" :exclude="exclude" focus @pick="pick" />
    </div>
  </div>
</template>

<style scoped>
.picker { min-width: 0; width: 100%; display: grid; gap: 6px; }
.now { width: 100%; min-height: 34px; display: flex; align-items: center; gap: 8px; text-align: left; white-space: normal; }
.text { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 8px; overflow-wrap: anywhere; }
.panel { --tree-height: 40vh; display: grid; gap: 6px; padding: 8px; border: 1px solid var(--border); border-radius: var(--radius); background: #0003; min-width: 0; }
.panel > button { justify-self: start; }
@media (max-width: 720px) { .now { min-height: 40px; } }
</style>
