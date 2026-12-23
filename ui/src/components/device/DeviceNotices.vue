<script setup lang="ts">
import { useDevice } from '@/stores/device'

// 橫幅：一次一則，幾秒後收起，點了直達
const device = useDevice()
</script>

<template>
  <div class="banners" aria-live="polite">
    <TransitionGroup name="banner">
      <button v-for="b in device.banners" :key="b.notice.id" class="banner" data-testid="device-banner" @click="device.openNotice(b.device, b.notice)">
        <b>{{ b.notice.title }}</b>
        <span>{{ b.notice.text }}</span>
      </button>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.banners { display: grid; gap: 6px; pointer-events: none; }
.banner { display: grid; text-align: left; white-space: normal; justify-items: start; gap: 0; padding: 7px 14px; border-radius: 14px; background: var(--tip-bg); border: 1px solid var(--border); box-shadow: 0 8px 30px #000a; pointer-events: auto; }
.banner b { font-size: var(--fs-xs); color: var(--muted); font-weight: 400; }
.banner span { font-size: var(--fs-sm); max-width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.banner { grid-template-columns: minmax(0, 1fr); line-height: 1.3; padding-block: 4px; }
.banner-enter-active, .banner-leave-active { transition: opacity 0.25s, transform 0.25s; }
.banner-enter-from, .banner-leave-to { opacity: 0; transform: translateY(-10px); }
</style>
