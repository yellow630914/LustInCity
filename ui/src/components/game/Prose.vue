<script setup lang="ts">
import { computed } from 'vue'
import { paragraphsOf } from '@/services/image/storyboard'

// 正文的段落；每段後面的 slot 放那一段的插圖；引用的留言（「> 暱稱：留言」）畫成引文框，不顯示那個記號
const props = defineProps<{ body: string }>()
const QUOTE = /^>\s*([^：:\n]{1,20})[：:]\s*(\S.*)$/
const paragraphs = computed(() =>
  paragraphsOf(props.body).map((text) => {
    const m = QUOTE.exec(text)
    return m ? { who: m[1]!.trim(), text: m[2]!.trim() } : { text }
  }),
)
</script>

<template>
  <template v-for="(p, i) in paragraphs" :key="i">
    <blockquote v-if="p.who" data-testid="quote"><b>{{ p.who }}</b>{{ p.text }}</blockquote>
    <p v-else>{{ p.text }}</p>
    <slot :after="i" />
  </template>
</template>

<style scoped>
blockquote { margin: 0 0 0.85em 2em; padding: 4px 12px; border-left: 3px solid var(--accent-2); background: var(--panel); border-radius: 0 var(--radius) var(--radius) 0; font-family: var(--font-body); font-size: var(--fs-md); line-height: 1.7; }
blockquote b { color: var(--accent-2); margin-right: 8px; }
</style>
