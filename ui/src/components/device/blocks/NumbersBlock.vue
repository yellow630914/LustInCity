<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { AppBlock } from '@engine/kernel/device'

// 一排數字；有 from 的從那裡跳到現在的值（減少動態效果時直接顯示）。不做假的即時跳動
const props = defineProps<{ block: Extract<AppBlock, { kind: 'numbers' }> }>()
const shown = ref<number[]>([])
let frame = 0
function run() {
  cancelAnimationFrame(frame)
  const items = props.block.items
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const start = performance.now()
  const step = (now: number) => {
    const t = still ? 1 : Math.min(1, (now - start) / 900)
    shown.value = items.map((x) => (x.from === undefined ? x.value : Math.round(x.from + (x.value - x.from) * t)))
    if (t < 1) frame = requestAnimationFrame(step)
  }
  step(start)
}
onMounted(run)
watch(() => JSON.stringify(props.block.items), run)
onBeforeUnmount(() => cancelAnimationFrame(frame))
</script>

<template>
  <section class="numbers" data-testid="numbers">
    <dl>
      <div v-for="(x, i) in block.items" :key="x.label">
        <dt class="xs muted">{{ x.label }}</dt>
        <dd :aria-label="`${x.prefix ?? ''}${x.value.toLocaleString()}`">{{ x.prefix }}{{ (shown[i] ?? x.value).toLocaleString() }}</dd>
      </div>
    </dl>
    <p v-if="block.text" class="small muted">{{ block.text }}</p>
  </section>
</template>

<style scoped>
.numbers { text-align: center; }
dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(70px, 1fr)); gap: 6px; margin: 0; }
dl div { display: flex; flex-direction: column-reverse; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 8px 4px; }
dd { margin: 0; font-size: 1.3rem; font-weight: 700; color: var(--title); font-variant-numeric: tabular-nums; }
p { margin: 6px 0 0; }
</style>
