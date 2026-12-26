<script setup lang="ts">
import { computed } from 'vue'
import { jobMeta, useGallery } from '@/stores/gallery'
import { useUi } from '@/stores/ui'

// 正文裡的一張插圖：圖、正在做什麼、失敗的原因。點圖看大圖、過程，重畫與改分鏡也在那裡
const props = defineProps<{ imgKey: string; title: string }>()
const gallery = useGallery()
const ui = useUi()
const url = computed(() => gallery.urls[props.imgKey])
const job = computed(() => gallery.jobs[props.imgKey])
</script>

<template>
  <figure class="illus" data-testid="scene-figure">
    <img v-if="url" :src="url" alt="插圖" @click="ui.open('image', { title, imgKey })" />
    <figcaption v-if="job" class="small" :class="job.stage === 'error' ? 'warn-text' : 'muted'">
      <template v-if="job.stage === 'error'">
        插圖失敗：{{ job.error }}
        <button v-if="job.reply !== undefined" class="small ghost" data-testid="image-trace" @click="ui.open('image', { title: `${title}（失敗）`, meta: jobMeta(job) })">看過程</button>
        <slot name="failed" :job="job" />
        <button class="small ghost" @click="gallery.clearError(imgKey)">關閉</button>
      </template>
      <template v-else>{{ job.stage === 'tags' ? '寫分鏡中…' : '生成插圖中…' }} <button class="small ghost" @click="gallery.cancel(imgKey)">取消</button></template>
    </figcaption>
  </figure>
</template>

<style scoped>
.illus { margin: 6px 0 10px; }
.illus img { max-width: 100%; max-height: 420px; border-radius: 8px; border: 1px solid var(--border); cursor: zoom-in; display: block; }
figcaption { font-family: var(--font-body); line-height: 1.6; }
</style>
