<script setup lang="ts">
import Dialog from '../ui/Dialog.vue'
import type { ImageMeta } from '@/stores/gallery'

// 看大圖，以及生成的過程：送去的描述、預處理的 AI 的思考過程與原始回覆、送給生圖服務的提示詞。沒有 src 是失敗的一張
defineProps<{ src?: string; title?: string; meta?: Partial<ImageMeta> }>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <Dialog :title="title ?? '圖片'" icon="image" width="1000px" @close="emit('close')">
    <img v-if="src" :src="src" :alt="title" class="big" />
    <p v-if="meta?.service || meta?.seed !== undefined" class="small muted">{{ meta.service }}<template v-if="meta.seed !== undefined"> · seed {{ meta.seed }}</template></p>
    <details v-if="meta?.semantic" class="small"><summary>給 AI 的描述</summary><p class="pre">{{ meta.semantic }}</p></details>
    <details v-if="meta?.thinking" class="small" data-testid="image-thinking" :open="!src"><summary>AI 的思考過程</summary><p class="pre">{{ meta.thinking }}</p></details>
    <p v-else-if="meta?.reply !== undefined" class="small muted" data-testid="image-no-thinking">這次 AI 沒有回傳思考過程。要看的話，在「插圖提示詞預處理」用的模型來源打開思考與「顯示思考過程」；有些模型本來就不回傳。</p>
    <details v-if="meta?.reply && meta.reply.trim() !== meta.prompt" class="small" data-testid="image-reply" :open="!src"><summary>AI 的原始回覆</summary><p class="pre mono">{{ meta.reply }}</p></details>
    <details v-if="meta?.prompt" class="small" data-testid="image-prompt"><summary>送出的提示詞</summary><p class="pre mono">{{ meta.prompt }}</p></details>
  </Dialog>
</template>

<style scoped>
.big { display: block; max-width: 100%; max-height: 72vh; margin: 0 auto 10px; border-radius: 8px; }
.pre { white-space: pre-wrap; word-break: break-word; }
</style>
