<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import type { AppCard } from '@engine/kernel/device'
import { protagonistAppearance } from '@/services/image/imageInfo'
import { sceneSemantic } from '@/services/image/sceneInfo'
import GameIcon from '@/components/ui/GameIcon.vue'
import { useGallery } from '@/stores/gallery'
import { useGame } from '@/stores/game'
import { useImageSettings } from '@/stores/image'
import { sceneArt } from './sceneArt'

// 一張照片或影片：插畫底圖＋一句描述；clip 有值是影片（畫播放標記與長度，不播放）。
// 有照片 id 而且設定了生圖時可以出圖（不自動出）
const props = defineProps<{ pic: NonNullable<AppCard['pic']>; ratio?: string; bare?: boolean }>()
const game = useGame()
const gallery = useGallery()
const image = useImageSettings()

const svg = computed(() => sceneArt(props.pic.scene))
const key = computed(() => (props.pic.photo ? `${game.gameId}:photo:${props.pic.photo}` : null))
const url = computed(() => (key.value ? gallery.urls[key.value] : null))
const job = computed(() => (key.value ? gallery.jobs[key.value] : undefined))
const load = () => { if (key.value) void gallery.load(key.value) }
onMounted(load)
watch(key, load)
const canDraw = computed(() => !!key.value && !url.value && !job.value && image.ready(image.sceneService(false)))

async function draw() {
  const pc = game.view?.state.protagonist
  if (!key.value || !pc) return
  const cast = [{ name: pc.name, age: pc.age, appearance: protagonistAppearance(pc, game.tattooLines()) }]
  await gallery.generateScene(key.value, { location: '', time: '', cast, body: props.pic.text })
}
</script>

<template>
  <div class="pic" :style="ratio ? { aspectRatio: ratio } : undefined" role="img" :aria-label="pic.text" data-testid="pic">
    <img v-if="url" :src="url" alt="" />
    <!-- 靜態插畫（sceneArt），不含任何資料裡的字 -->
    <div v-else class="art" v-html="svg" />
    <span v-if="pic.badge" class="tag">{{ pic.badge }}</span>
    <span v-if="pic.clip" class="clip" data-testid="pic-clip"><GameIcon name="play" :size="11" />{{ pic.clip }}</span>
    <button v-if="canDraw" class="draw" data-testid="pic-draw" @click.stop="draw">出圖</button>
    <span v-if="job" class="draw state">{{ job.stage === 'error' ? job.error : '出圖中…' }}</span>
    <span v-if="!bare" class="cap">{{ pic.text }}</span>
  </div>
</template>

<style scoped>
.pic { position: relative; width: 100%; aspect-ratio: 4 / 5; overflow: hidden; background: var(--panel-2); }
.art, .art :deep(svg), img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.cap { position: absolute; left: 0; right: 0; bottom: 0; padding: 26px 8px 7px; background: linear-gradient(transparent, #07040cd9); font-family: var(--font-story); font-size: var(--fs-xs); line-height: 1.45; color: var(--text); }
.tag { position: absolute; top: 6px; left: 6px; font-size: var(--fs-xs); background: #000a; padding: 0 7px; border-radius: 4px; }
.clip { position: absolute; top: 6px; right: 6px; display: inline-flex; align-items: center; gap: 3px; font-size: var(--fs-xs); background: #000a; padding: 0 7px; border-radius: 4px; }
.draw { position: absolute; right: 6px; top: 30px; font-size: var(--fs-xs); padding: 2px 8px; background: #000a; }
.state { border-radius: 4px; max-width: 80%; }
</style>
