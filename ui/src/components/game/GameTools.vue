<script setup lang="ts">
import { computed } from 'vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { ICON_PATHS, type IconName } from '@/components/ui/iconPaths'
import { useDevice } from '@/stores/device'
import { useGame } from '@/stores/game'
import { useUi } from '@/stores/ui'

// 遊戲畫面上方的工具列。status：有狀態欄可開（場景畫面沒有）
defineProps<{ status?: boolean }>()
defineEmits<{ side: [] }>()
const game = useGame()
const ui = useUi()
const device = useDevice()
// 主角頁的分頁不另外放入口
const tools = computed(() => game.toolbarPanels.filter((p) => !p.hero))
const panelIcon = (n?: string): IconName => (n && n in ICON_PATHS ? (n as IconName) : 'clipboard')
const toggleDevice = (id: string) => (device.isOpen && device.current?.tab.id === id ? device.close() : device.open(id))

function home() {
  game.quit()
  ui.screen = 'home'
}
async function quickSave() {
  const err = await game.save('quick', '快速存檔')
  ui.notify(err ?? '已快速存檔')
}
</script>

<template>
  <nav class="tools">
    <button class="ghost" title="快速存檔" aria-label="快速存檔" @click="quickSave"><GameIcon name="save" :size="16" /><span>快速存檔</span></button>
    <button class="ghost" title="主角" aria-label="主角" data-testid="hero-open" @click="ui.open('hero')"><GameIcon name="user" :size="16" /><span>主角</span></button>
    <button class="ghost" title="人物" aria-label="人物" @click="ui.open('character')"><GameIcon name="users" :size="16" /><span>人物</span></button>
    <button v-for="p in tools" :key="p.id" class="ghost" :title="p.title" :aria-label="p.title" data-testid="panel-tool" :data-id="p.id" @click="ui.openPanel(p.id)"><GameIcon :name="panelIcon(p.icon)" :size="16" /><span>{{ p.title }}</span></button>
    <button class="ghost" title="地圖" aria-label="地圖" data-testid="map-open" @click="ui.open('map')"><GameIcon name="map" :size="16" /><span>地圖</span></button>
    <button class="ghost" title="回合紀要與章節" aria-label="紀要" @click="ui.open('records')"><GameIcon name="bookmark" :size="16" /><span>紀要</span></button>
    <button class="ghost" title="檢視上一輪送出的提示詞" aria-label="檢視" @click="ui.open('inspect')"><GameIcon name="code" :size="16" /><span>檢視</span></button>
    <span class="grow" />
    <button v-for="d in device.devices" :key="d.tab.id" class="ghost dtool" :title="d.tab.title" :aria-label="d.tab.title" data-testid="device-tool" @click="toggleDevice(d.tab.id)"><GameIcon :name="panelIcon(d.tab.icon)" :size="16" /><span>{{ d.tab.title }}</span><em v-if="d.badge" class="dbadge" data-testid="device-tool-badge">{{ d.badge > 99 ? '99+' : d.badge }}</em></button>
    <button v-if="status" class="ghost side-toggle" title="狀態欄" aria-label="狀態欄" @click="$emit('side')"><GameIcon name="sliders" :size="16" /><span>狀態欄</span></button>
    <button class="ghost" title="結束這局回到首頁（自動存檔已保存）" aria-label="離開" @click="home"><GameIcon name="close" :size="16" /><span>離開</span></button>
  </nav>
</template>

<style scoped>
.tools { display: flex; align-items: center; gap: 2px; flex-wrap: wrap; position: sticky; top: 0; z-index: 2; padding: 6px 0; background: var(--bg); border-bottom: 1px solid #ffffff0d; }
.tools button { border-color: transparent; }
.side-toggle { display: none; }
.dtool { position: relative; }
.dbadge { min-width: 16px; padding: 0 4px; border-radius: 8px; background: var(--accent); color: var(--bg); font-size: 11px; line-height: 16px; text-align: center; font-weight: 700; font-style: normal; }
@media (max-width: 900px) {
  .side-toggle { display: inline-flex; }
  .tools span:not(.grow) { display: none; }
  .tools button { padding-inline: 8px; }
  .dtool { margin-left: auto; }
}
</style>
