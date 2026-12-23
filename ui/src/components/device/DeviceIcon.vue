<script setup lang="ts">
import { computed } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { ICON_PATHS, type IconName } from '@/components/ui/iconPaths'

// App 的圖示：引擎給的圖示名、或一個字（glyph），底色用引擎給的 accent
const props = withDefaults(defineProps<{ icon?: string; glyph?: string; accent?: string; size?: number }>(), { icon: undefined, glyph: undefined, accent: undefined, size: 52 })
const name = computed<IconName>(() => (props.icon && props.icon in ICON_PATHS ? (props.icon as IconName) : 'grid'))
</script>

<template>
  <span class="dicon" :style="{ width: `${size}px`, height: `${size}px`, fontSize: `${size * 0.45}px`, ...(accent ? { background: accent } : {}) }" aria-hidden="true">
    <template v-if="glyph">{{ glyph }}</template>
    <GameIcon v-else :name="name" :size="Math.round(size * 0.5)" />
  </span>
</template>

<style scoped>
.dicon { display: inline-grid; place-items: center; flex: none; border-radius: 28%; background: var(--panel-2); border: 1px solid #ffffff1a; color: var(--title); font-weight: 700; line-height: 1; }
</style>
