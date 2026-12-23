<script setup lang="ts">
import { computed } from 'vue'
import { calendarDate, formatDay } from '@engine/world/calendar'
import type { DeviceApp } from '@engine/pipeline/device'
import DeviceAppButton from './DeviceAppButton.vue'
import { useDevice } from '@/stores/device'
import { useGame } from '@/stores/game'

// 桌面：分組的圖示、底列、時間日期、角標。全部照引擎給的
const game = useGame()
const device = useDevice()

const date = computed(() => (game.view ? calendarDate(game.view.world.calendar, game.view.state.time) : null))
const day = computed(() => (game.view ? (date.value?.label ?? formatDay(game.view.world.calendar, game.view.state.time)) : ''))
const apps = computed(() => device.current?.apps ?? [])
const dock = computed(() => apps.value.filter((a) => a.group === 'dock'))
/** 沒分組的在最上面，其餘照出現的順序 */
const groups = computed(() => {
  const out: { title: string; apps: DeviceApp[] }[] = []
  for (const a of apps.value) {
    if (a.group === 'dock') continue
    const title = a.group ?? ''
    const g = out.find((x) => x.title === title)
    if (g) g.apps.push(a)
    else out.push({ title, apps: [a] })
  }
  return out.sort((a, b) => Number(!!a.title) - Number(!!b.title))
})
</script>

<template>
  <div class="home" data-testid="device-home-screen">
    <div class="clock">
      <b>{{ date?.clock }}</b>
      <span data-testid="device-date">{{ day }}</span>
      <span v-if="device.current?.off" class="off">{{ device.current.off }}</span>
    </div>
    <div class="groups">
      <section v-for="g in groups" :key="g.title" data-testid="device-group">
        <h6 v-if="g.title">{{ g.title }}</h6>
        <div class="grid">
          <DeviceAppButton v-for="a in g.apps" :key="a.id" :app="a" />
        </div>
      </section>
    </div>
    <div v-if="dock.length" class="dock" data-testid="device-dock">
      <DeviceAppButton v-for="a in dock" :key="a.id" :app="a" />
    </div>
  </div>
</template>

<style scoped>
.home { position: absolute; inset: 0; display: flex; flex-direction: column; padding: 4px 14px 8px; background: radial-gradient(circle at 80% 8%, #ff5fa233, transparent 45%), radial-gradient(circle at 0 70%, #4fd6e029, transparent 50%), var(--bg-2); }
.clock { display: flex; flex-direction: column; align-items: center; padding: 6px 0 4px; }
.clock b { font-size: 2.6rem; font-weight: 300; line-height: 1.1; font-variant-numeric: tabular-nums; }
.clock span { font-size: var(--fs-xs); color: var(--muted); }
.clock .off { color: var(--warn); }
.groups { flex: 1; min-height: 0; overflow-y: auto; }
h6 { margin: 10px 4px 6px; font-size: var(--fs-xs); color: var(--muted); font-weight: 400; }
.grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px 4px; padding-top: 4px; }
.dock { display: flex; justify-content: space-around; flex: none; background: #ffffff10; border-radius: 24px; padding: 8px; }
</style>
