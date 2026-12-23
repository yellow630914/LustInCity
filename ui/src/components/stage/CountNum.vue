<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'

// 一個數字：值變了就從舊的跳到新的（減少動態效果時直接顯示）
const props = defineProps<{ value: number }>()
const shown = ref(props.value)
let frame = 0
watch(() => props.value, (to) => {
  cancelAnimationFrame(frame)
  const from = shown.value
  const start = performance.now()
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const step = (now: number) => {
    const t = still ? 1 : Math.min(1, (now - start) / 600)
    shown.value = Math.round(from + (to - from) * t)
    if (t < 1) frame = requestAnimationFrame(step)
  }
  step(start)
})
onBeforeUnmount(() => cancelAnimationFrame(frame))
</script>

<template><b :data-value="value">{{ shown.toLocaleString() }}</b></template>
