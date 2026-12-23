<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import type { ChoiceDraft } from '@engine/kernel/types'
import { useGame } from '@/stores/game'

// 寫這一輪之前請玩家挑做法（ADR 0056 §2）：標題、選項、一格可改的數字、先不要。內容全部由引擎給
const props = defineProps<{ draft: ChoiceDraft }>()
const game = useGame()
const value = ref<number | string>(props.draft.field?.value ?? '')
const marked = computed(() => props.draft.options.find((o) => o.id === props.draft.preset))
const answer = (option: string) => game.choose({ option, ...(props.draft.field && value.value !== '' && Number.isFinite(Number(value.value)) ? { field: Number(value.value) } : {}) })

const root = ref<HTMLElement | null>(null)
onMounted(async () => {
  await nextTick()
  root.value?.querySelector<HTMLElement>('[data-preset]')?.focus({ preventScroll: true })
  root.value?.scrollIntoView({ block: 'nearest' })
})
</script>

<template>
  <form ref="root" class="choice" data-testid="choice" @submit.prevent="marked && answer(marked.id)">
    <h4>{{ draft.title }}</h4>
    <p v-if="draft.text" class="small muted">{{ draft.text }}</p>
    <label v-if="draft.field" class="field small">{{ draft.field.label }}
      <input v-model="value" type="number" inputmode="numeric" data-testid="choice-field" />
      <span v-if="draft.field.hint" class="muted">{{ draft.field.hint }}</span>
    </label>
    <button v-for="o in draft.options" :key="o.id" type="button" class="opt" :class="{ on: o.id === draft.preset }" :data-option="o.id" :data-preset="o.id === draft.preset ? '' : undefined" @click="answer(o.id)">
      <strong>{{ o.label }}</strong><span v-if="o.hint" class="small muted">{{ o.hint }}</span>
    </button>
    <button type="button" class="ghost small none" data-testid="choice-none" @click="game.choose(null)">{{ draft.none.label }}</button>
  </form>
</template>

<style scoped>
.choice { display: grid; gap: 6px; padding: 10px 12px; margin: 8px 0; border: 1px solid var(--accent); border-radius: 10px; background: var(--panel); }
h4 { margin: 0; color: var(--title); }
p { margin: 0; }
.field { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
.field input { width: 8em; }
.field > span { flex-basis: 100%; }
.opt { display: grid; gap: 2px; justify-items: start; text-align: left; white-space: normal; padding: 8px 12px; }
.opt.on { border-color: var(--accent); box-shadow: var(--glow); }
.none { justify-self: center; }
</style>
