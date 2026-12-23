<script setup lang="ts">
import DeviceIcon from './DeviceIcon.vue'
import { useDevice } from '@/stores/device'

// 側欄的裝置卡：總角標、最新兩則通知
const device = useDevice()
</script>

<template>
  <button v-for="d in device.devices" :key="d.tab.id" class="dcard" data-testid="device-card" @click="device.open(d.tab.id)">
    <span class="ico"><DeviceIcon :icon="d.tab.icon" :size="34" /><em v-if="d.badge" class="badge" data-testid="device-total">{{ d.badge > 99 ? '99+' : d.badge }}</em></span>
    <span class="grow">
      <b>{{ d.tab.title }}</b>
      <span v-if="d.off" class="warn">{{ d.off }}</span>
      <span v-for="n in d.notices.slice(0, 2)" :key="n.id">{{ n.title }}：{{ n.text }}</span>
    </span>
  </button>
</template>

<style scoped>
.dcard { display: flex; gap: 10px; align-items: center; width: 100%; text-align: left; white-space: normal; padding: 10px 12px; border-radius: 10px; border-color: #ff5fa266; background: linear-gradient(120deg, #ff5fa21f, var(--panel)); }
.ico { position: relative; display: inline-flex; }
.badge { position: absolute; top: -6px; right: -8px; min-width: 17px; height: 17px; padding: 0 4px; border-radius: 9px; background: var(--accent); color: var(--bg); font-size: 11px; line-height: 17px; text-align: center; font-weight: 700; font-style: normal; }
.grow { flex: 1; min-width: 0; display: grid; }
.grow b { color: var(--title); }
.grow span { font-size: var(--fs-xs); color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.grow .warn { color: var(--warn); }
</style>
