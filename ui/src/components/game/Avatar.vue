<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import { portraitKey, useGallery } from '@/stores/gallery'
import { useGame } from '@/stores/game'

// 角色頭像：有形象圖時顯示圖，沒有時顯示名字的第一個字
const props = withDefaults(defineProps<{ id: string; name: string; size?: number }>(), { size: 36 })
const game = useGame()
const gallery = useGallery()
const key = computed(() => portraitKey(game.gameId, props.id))
watchEffect(() => void gallery.load(key.value))
const url = computed(() => gallery.urls[key.value])
const busy = computed(() => !!gallery.jobs[key.value] && gallery.jobs[key.value]!.stage !== 'error')
</script>

<template>
  <span class="avatar" :class="{ busy }" :style="{ width: `${size}px`, height: `${size}px`, fontSize: `${size * 0.45}px` }" :title="name">
    <img v-if="url" :src="url" :alt="name" />
    <span v-else>{{ name.slice(0, 1) }}</span>
  </span>
</template>

<style scoped>
.avatar {
  display: inline-grid; place-items: center; flex: none; overflow: hidden; border-radius: 50%;
  background: linear-gradient(135deg, #3a2550, #1d1430); border: 1px solid var(--border); color: var(--title); font-weight: 700;
}
.avatar img { width: 100%; height: 100%; object-fit: cover; object-position: top; }
.avatar.busy { border-color: var(--accent); animation: pulse 1.2s infinite; }
@keyframes pulse { 50% { box-shadow: 0 0 10px var(--accent); } }
</style>
