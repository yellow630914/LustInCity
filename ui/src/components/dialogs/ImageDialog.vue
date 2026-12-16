<script setup lang="ts">
import Dialog from '../ui/Dialog.vue'
import type { ImageMeta } from '@/stores/gallery'

// 看大圖，以及生成時用的提示詞
defineProps<{ src: string; title?: string; meta?: ImageMeta }>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <Dialog :title="title ?? '圖片'" icon="image" width="1000px" @close="emit('close')">
    <img :src="src" :alt="title" class="big" />
    <details v-if="meta?.prompt || meta?.semantic" class="small">
      <summary>生成資訊<span v-if="meta.service" class="muted"> · {{ meta.service }}</span><span v-if="meta.seed !== undefined" class="muted"> · seed {{ meta.seed }}</span></summary>
      <p v-if="meta.semantic" class="pre">{{ meta.semantic }}</p>
      <p v-if="meta.prompt" class="pre mono">{{ meta.prompt }}</p>
    </details>
  </Dialog>
</template>

<style scoped>
.big { display: block; max-width: 100%; max-height: 72vh; margin: 0 auto 10px; border-radius: 8px; }
.pre { white-space: pre-wrap; word-break: break-word; }
</style>
