<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import type { AppCard } from '@engine/kernel/device'
import GameIcon from '@/components/ui/GameIcon.vue'
import { jobMeta, useGallery } from '@/stores/gallery'
import { useGame } from '@/stores/game'
import { useImageSettings } from '@/stores/image'
import { useUi } from '@/stores/ui'
import { sceneArt } from './sceneArt'

// 一張照片或影片：插畫底圖，下面一句描述（bare 不寫）；clip 有值是影片（畫播放標記與長度，不播放）。
// 主角的照片（photo）與引擎標了可以畫的圖（draw，別人的貼文）在設定了生圖時可以出圖（不自動出）
const props = defineProps<{ pic: NonNullable<AppCard['pic']>; ratio?: string; bare?: boolean; thumb?: boolean }>()
const game = useGame()
const gallery = useGallery()
const image = useImageSettings()
const ui = useUi()

const svg = computed(() => sceneArt(props.pic.scene))
const key = computed(() => (props.pic.photo ? `${game.gameId}:photo:${props.pic.photo}` : props.pic.draw ? `${game.gameId}:post:${props.pic.draw.id}` : null))
const url = computed(() => (key.value ? gallery.urls[key.value] : null))
const job = computed(() => (key.value ? gallery.jobs[key.value] : undefined))
const load = () => { if (key.value) void gallery.load(key.value) }
onMounted(load)
watch(key, load)
// 失敗後可以直接再按；出圖中沒有按鈕
const failed = computed(() => job.value?.stage === 'error')
const canDraw = computed(() => !!key.value && !url.value && (!job.value || failed.value) && image.ready(image.sceneService(!!props.pic.adult)))

/** 畫好的看大圖與過程；失敗的只看過程。縮圖（thumb）太小，按鈕會蓋住點進去的地方：點開之後才有 */
const traced = computed(() => !props.thumb && (!!url.value || (failed.value && job.value?.reply !== undefined)))
function openTrace() {
  ui.open('image', url.value ? { src: url.value, title: props.pic.text, meta: gallery.records[key.value!] } : { title: '出圖失敗', meta: jobMeta(job.value!) })
}

async function draw() {
  if (!key.value) return
  const adult = !!props.pic.adult
  if (props.pic.photo) await game.drawPhoto(key.value, props.pic.photo, props.pic.text, adult)
  else await game.drawPost(key.value, props.pic.draw!, props.pic.text, adult)
}
</script>

<template>
  <div class="pic" data-testid="pic">
    <div class="frame" :style="ratio ? { aspectRatio: ratio } : undefined" role="img" :aria-label="pic.text">
      <img v-if="url" :src="url" alt="" />
      <!-- 靜態插畫（sceneArt），不含任何資料裡的字 -->
      <div v-else class="art" v-html="svg" />
      <span v-if="pic.badge" class="tag">{{ pic.badge }}</span>
      <span v-if="pic.clip" class="clip" data-testid="pic-clip"><GameIcon name="play" :size="11" />{{ pic.clip }}</span>
      <div v-if="canDraw || job || traced" class="drawbox">
        <button v-if="canDraw" class="draw" data-testid="pic-draw" @click.stop="draw">{{ failed ? '再試一次' : '出圖' }}</button>
        <span v-if="job" class="draw state" data-testid="pic-state" @click.stop>{{ failed ? job.error : '出圖中…' }}</span>
        <button v-if="traced" class="draw" data-testid="image-trace" @click.stop="openTrace">{{ url ? '看大圖' : '看過程' }}</button>
      </div>
    </div>
    <!-- 圖說放在圖下面：插畫只有十幾種，疊在圖上會讓人以為畫的就是這句話 -->
    <p v-if="!bare && pic.text" class="cap" data-testid="pic-cap">{{ pic.text }}</p>
  </div>
</template>

<style scoped>
.pic { width: 100%; }
.frame { position: relative; width: 100%; aspect-ratio: 4 / 5; overflow: hidden; background: var(--panel-2); }
.art, .art :deep(svg), img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.cap { margin: 0; padding: 5px 8px 0; font-size: var(--fs-xs); line-height: 1.45; color: var(--muted); overflow-wrap: anywhere; }
.tag { position: absolute; top: 6px; left: 6px; font-size: var(--fs-xs); background: #000a; padding: 0 7px; border-radius: 4px; }
.clip { position: absolute; top: 6px; right: 6px; display: inline-flex; align-items: center; gap: 3px; font-size: var(--fs-xs); background: #000a; padding: 0 7px; border-radius: 4px; }
.drawbox { position: absolute; right: 6px; top: 30px; max-width: 85%; max-height: calc(100% - 36px); display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
.draw { font-size: var(--fs-xs); padding: 2px 8px; background: #000a; }
.state { border-radius: 4px; min-height: 0; overflow-y: auto; overflow-wrap: anywhere; cursor: auto; }
</style>
