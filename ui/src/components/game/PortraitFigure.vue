<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { jobMeta, portraitKey, useGallery } from '@/stores/gallery'
import { useGame } from '@/stores/game'
import { useImageSettings } from '@/stores/image'
import { useUi } from '@/stores/ui'

// 一個人的形象圖：生成、上傳、刪除（人物對話框與主角頁共用）
const props = defineProps<{ id: string; name: string }>()
const game = useGame()
const gallery = useGallery()
const image = useImageSettings()
const ui = useUi()

const key = computed(() => portraitKey(game.gameId, props.id))
watchEffect(() => void gallery.load(key.value))
const url = computed(() => gallery.urls[key.value])
const job = computed(() => gallery.jobs[key.value])
const canDraw = computed(() => image.ready())
/** 舊的形象圖沒記稱呼那一行：其他都一樣就不算過時 */
const sameLook = (drawn: string, now: string) => drawn === now || drawn === now.split('\n').filter((l) => !l.startsWith('稱呼：')).join('\n')
// 主角的外貌在生成之後改過：只提示，不自動重畫
const stale = computed(() => {
  const drawn = gallery.records[key.value]?.appearance
  return props.id === 'pc' && !!url.value && drawn !== undefined && !!game.view && !sameLook(drawn, game.drawingOf().appearance)
})

function upload() {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.onchange = () => {
    const f = input.files?.[0]
    if (f) void gallery.upload(key.value, f)
  }
  input.click()
}
</script>

<template>
  <figure class="portrait" data-testid="portrait">
    <img v-if="url" :src="url" :alt="name" @click="ui.open('image', { src: url, title: name, meta: gallery.records[key] })" />
    <div v-else class="empty">{{ name.slice(0, 1) }}</div>
    <figcaption v-if="job" class="small" :class="job.stage === 'error' ? 'warn-text' : 'muted'">
      <template v-if="job.stage === 'error'">失敗：{{ job.error }} <button v-if="job.reply !== undefined" class="ghost small" data-testid="image-trace" @click="ui.open('image', { title: `${name}（失敗）`, meta: jobMeta(job) })">看過程</button> <button class="ghost small" @click="gallery.clearError(key)">關閉</button></template>
      <template v-else>{{ job.stage === 'tags' ? '整理提示詞中…' : '生成中…' }} <button class="ghost small" @click="gallery.cancel(key)">取消</button></template>
    </figcaption>
    <p v-if="stale" class="small warn-text stale" data-testid="portrait-stale">外貌改過了，可以重畫。</p>
    <div class="row acts">
      <button class="small" :disabled="!canDraw || (!!job && job.stage !== 'error')" :title="canDraw ? '依描述生成形象圖' : '插圖生成還沒設定好（設定 → 插圖生成）'" @click="game.drawPortrait(id)"><GameIcon name="image" :size="14" />{{ url ? '重畫' : '生成' }}</button>
      <button class="ghost small" @click="upload"><GameIcon name="upload" :size="14" />上傳</button>
      <button v-if="url" class="ghost small danger" aria-label="刪除形象圖" @click="gallery.remove(key)"><GameIcon name="trash" :size="14" /></button>
    </div>
  </figure>
</template>

<style scoped>
.portrait { margin: 0; display: grid; gap: 6px; align-content: start; justify-items: center; width: var(--portrait-w, 220px); max-width: 100%; }
.portrait img, .portrait .empty { width: 100%; aspect-ratio: 2 / 3; object-fit: cover; border-radius: 10px; border: 1px solid var(--border); cursor: zoom-in; }
.portrait .empty { display: grid; place-items: center; font-size: calc(var(--portrait-w, 220px) / 3.4); color: var(--muted); background: #ffffff06; cursor: default; }
.acts { justify-content: center; gap: 4px; }
.stale { margin: 0; }
</style>
