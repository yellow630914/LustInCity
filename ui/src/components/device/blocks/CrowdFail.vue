<script setup lang="ts">
import { computed, ref } from 'vue'

// 沒寫出來：照原樣顯示（可能是服務的錯誤、也可能是模型說的一段話），不翻譯不改寫；超過十行收起來
const props = defineProps<{ reason: string; /** 服務給的原始錯誤（和 reason 不同時） */ detail?: string; disabled?: boolean }>()
defineEmits<{ retry: [] }>()
const open = ref(false)
const long = computed(() => props.reason.split('\n').length > 10 || props.reason.length > 260)
</script>

<template>
  <div class="fail" data-testid="crowd-fail">
    <p class="text" :class="{ clamp: long && !open }" data-testid="crowd-reason">{{ reason }}</p>
    <p v-if="detail && !detail.includes(reason)" class="text" data-testid="crowd-detail">{{ detail }}</p>
    <p class="acts">
      <button v-if="long" class="ghost small" :aria-expanded="open" @click="open = !open">{{ open ? '收起' : '展開' }}</button>
      <button class="small" data-testid="crowd-retry" :disabled="disabled" @click="$emit('retry')">再試一次</button>
    </p>
  </div>
</template>

<style scoped>
.fail { border: 1px dashed var(--border); border-radius: 10px; padding: 8px 10px; margin: 6px 0; font-size: var(--fs-sm); }
.text { margin: 0 0 6px; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; color: var(--muted); }
.clamp { display: -webkit-box; -webkit-line-clamp: 10; -webkit-box-orient: vertical; overflow: hidden; }
.acts { display: flex; justify-content: flex-end; gap: 6px; margin: 0; }
</style>
