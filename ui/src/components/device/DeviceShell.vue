<script setup lang="ts">
import { computed, nextTick, onMounted, provide, ref, watch } from 'vue'
import { formatDate, formatWorldTime } from '@engine/world/calendar'
import AppTab from './AppTab.vue'
import AppView from './AppView.vue'
import ContactPage from './ContactPage.vue'
import DeviceHome from './DeviceHome.vue'
import DeviceNotices from './DeviceNotices.vue'
import EditToggle from '@/components/ui/EditToggle.vue'
import type { IconName } from '@/components/ui/iconPaths'
import PanelPage from './PanelPage.vue'
import GameIcon from '@/components/ui/GameIcon.vue'
import { IN_DEVICE } from '@/composables/usePopup'
import { useSubmit } from '@/composables/useSubmit'
import { ICON_PATHS } from '@/components/ui/iconPaths'
import { useUi } from '@/stores/ui'
import { useDevice } from '@/stores/device'
import { useGame } from '@/stores/game'

// 裝置的外殼：狀態列、畫面、「已排 N 件」、固定在底部的返回與桌面
provide(IN_DEVICE, true)
const game = useGame()
const device = useDevice()
const ui = useUi()
const { send } = useSubmit()
const el = ref<HTMLElement | null>(null)
onMounted(() => el.value?.focus({ preventScroll: true }))

const d = computed(() => device.current)
const time = computed(() => (game.view ? formatDate(game.view.world.calendar, game.view.state.time, true) : ''))
const dayCount = computed(() => (game.view ? formatWorldTime(game.view.world.calendar, game.view.state.time) : ''))
const title = computed(() => device.view?.title ?? device.app?.title ?? '')

/** App 與疊在上面的幾層；只有最上面的一頁看得到，下面的留著（捲動的位置不變） */
const pages = computed(() => (device.app ? [null, ...device.layers] : []))
const sectionsOf = (panel: string) => {
  void game.view
  return (device.page?.panels ?? game.panels('game')).find((p) => p.id === panel)?.sections ?? []
}
const pageTitle = (i: number) => {
  const l = pages.value[i]
  if (!l) return title.value
  if (l.kind === 'contact') return device.contact(l.id)?.name ?? ''
  return sectionsOf(l.panel).find((s) => s.id === l.section)?.title ?? title.value
}

// 同一個 App 換頁再回來時，捲動的位置留著
const bodies: Record<string, number> = {}
const bodyEls: HTMLElement[] = []
const setBody = (e: unknown, i: number) => { if (e) bodyEls[i] = e as HTMLElement }
const atKey = () => `${device.appId}:${JSON.stringify(device.at)}`
let shownKey = atKey()
watch(atKey, async (key) => {
  if (bodyEls[0]) bodies[shownKey] = bodyEls[0].scrollTop
  shownKey = key
  await nextTick()
  if (bodyEls[0]) bodyEls[0].scrollTop = bodies[key] ?? 0
}, { flush: 'pre' })

const showStaged = ref(false)
const notices = computed(() => d.value?.notices ?? [])
const flush = computed(() => !!device.view?.blocks.some((b) => b.kind === 'chat' || (b.kind === 'cards' && b.layout === 'reel')))

// 有改資料的按鈕的頁才有「編輯」
const editing = ref(false)
watch(atKey, () => (editing.value = false))
const hasEdit = (x: unknown): boolean =>
  !!x && typeof x === 'object' && ((x as { run?: unknown }).run === 'edit' || Object.values(x).some(hasEdit))
const editable = computed(() => hasEdit(device.view?.blocks) || hasEdit(device.view?.bar))
const switchTab = (page: string) => void (device.at = { ...(device.at.key === undefined ? {} : { key: device.at.key }), page })
function nav(n: { page: string; disabled?: string }) {
  if (n.disabled) return ui.notify(n.disabled)
  switchTab(n.page)
}
const icon = (name: string) => (name in ICON_PATHS ? (name as IconName) : 'more')
</script>

<template>
  <div v-if="d" ref="el" class="device" role="dialog" :aria-label="d.tab.title" tabindex="-1" data-testid="device">
    <div class="statusbar">
      <span :title="dayCount">{{ time }}</span>
      <span class="right">
        <button class="ghost bar-btn" :aria-expanded="device.shade" aria-label="通知" data-testid="device-shade-toggle" @click="device.shade = !device.shade"><GameIcon name="bell" :size="14" /><span v-if="notices.length">{{ notices.length }}</span></button>
        <button class="ghost bar-btn" :aria-label="`收起${d.tab.title}`" data-testid="device-close" @click="device.close()"><GameIcon name="down" :size="14" />收起</button>
      </span>
    </div>

    <div class="screen">
      <DeviceHome v-if="!device.app" />
      <section v-for="(layer, i) in pages" :key="layer ? `${i}:${JSON.stringify(layer)}` : `app:${device.appId}`" class="page" :style="device.view?.accent ? { '--accent': device.view.accent } : undefined" :class="{ under: i < pages.length - 1 }" :data-testid="i === pages.length - 1 ? 'device-page' : 'device-page-under'">
        <header class="apphead">
          <button class="ghost up" aria-label="上一頁" data-testid="device-up" @click="device.back()">‹</button>
          <h3 data-testid="device-title">{{ pageTitle(i) }}</h3>
          <EditToggle v-if="!layer && editable" v-model="editing" class="edit" />
          <!-- 這一頁自己要放在標題列右邊的東西（對話的頭像、結束） -->
          <span v-if="!layer" class="headend" />
        </header>
        <div v-if="!layer && device.view?.tabs?.length" class="tabs" role="tablist">
          <button v-for="t in device.view.tabs" :key="t.id" role="tab" class="ghost" :aria-selected="t.id === device.view.at.page" data-testid="app-tab" @click="switchTab(t.id)">{{ t.label }}</button>
        </div>
        <!-- 橫幅：標題列與分頁下面，不蓋住它們 -->
        <div v-if="i === pages.length - 1" class="noticeslot"><DeviceNotices class="in" /></div>
        <div :ref="(e) => setBody(e, i)" data-scroll class="body" :class="{ flush: !layer && flush }">
          <ContactPage v-if="layer?.kind === 'contact'" :id="layer.id" />
          <PanelPage v-else-if="layer?.kind === 'section'" :panel="layer.panel" :sections="sectionsOf(layer.panel)" :only="layer.section" />
          <AppView v-else-if="device.view" :view="device.view" :editing="editing" />
          <AppTab v-else-if="device.page" :page="device.page" />
        </div>
        <nav v-if="!layer && device.view?.nav?.length" class="appnav">
          <button v-for="n in device.view.nav" :key="n.page" class="ghost" :class="{ main: n.main, off: n.disabled }" :aria-current="n.page === device.view.at.page ? 'page' : undefined" :aria-label="n.label" data-testid="app-nav" :data-page="n.page" @click="nav(n)">
            <GameIcon :name="icon(n.icon)" :size="n.main ? 20 : 17" />
            <span v-if="!n.main" class="xs">{{ n.label }}</span>
            <em v-if="n.badge">{{ n.badge > 99 ? '99+' : n.badge }}</em>
          </button>
        </nav>
      </section>
      <div v-if="device.shade" class="shade" data-testid="device-shade">
        <p v-if="!notices.length" class="muted small">沒有通知</p>
        <button v-for="n in notices" :key="n.id" class="nrow" data-testid="device-notice" @click="device.openNotice(d.tab.id, n)">
          <b>{{ n.title }}</b><span class="small muted">{{ n.text }}</span>
        </button>
      </div>
      <DeviceNotices v-if="!device.app" class="in" />
    </div>

    <div v-if="game.staged.length" class="qbar" data-testid="device-staged">
      <ul v-if="showStaged">
        <li v-for="(c, i) in game.staged" :key="i">
          <span :title="c.label">{{ c.label }}</span>
          <button class="ghost small" :disabled="game.busy" aria-label="取消這一項" data-testid="device-unstage" @click="game.unstage(i)"><GameIcon name="close" :size="12" /></button>
        </li>
      </ul>
      <div class="qrow">
        <button class="ghost grow" :aria-expanded="showStaged" @click="showStaged = !showStaged">已排 {{ game.staged.length }} 件</button>
        <button v-if="game.busy" class="danger" @click="game.stop()">停止</button>
        <button v-else class="primary" data-testid="device-send" @click="send">送出</button>
      </div>
    </div>
    <p v-else-if="game.busy && !flush" class="qbar small muted">故事進行中…</p>

    <div class="navbar">
      <button class="ghost nav-back" data-testid="device-back" @click="device.back()">‹ 返回</button>
      <button class="ghost homebar" aria-label="回桌面" title="回桌面" data-testid="device-home" @click="device.home()"><i /></button>
    </div>
  </div>
</template>

<style scoped>
.device { display: flex; flex-direction: column; min-height: 0; background: var(--bg); border: 1px solid var(--border); border-radius: 30px; overflow: hidden; box-shadow: 0 10px 40px #000a, 0 0 24px #ff5fa222; outline: none; }
.statusbar { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 14px 2px 18px; font-size: var(--fs-xs); color: var(--muted); font-variant-numeric: tabular-nums; }
.right { display: inline-flex; gap: 2px; }
.bar-btn { border: none; padding: 3px 6px; font-size: var(--fs-xs); }
.screen { flex: 1; min-height: 0; position: relative; overflow: hidden; }
.page { position: absolute; inset: 0; isolation: isolate; display: flex; flex-direction: column; background: var(--bg); }
.page.under { visibility: hidden; }
.apphead { display: flex; align-items: center; gap: 4px; flex: none; padding: 2px 8px 4px; border-bottom: 1px solid #ffffff12; }
.apphead h3 { margin: 0; flex: 1; text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.headend { display: flex; flex: none; justify-content: flex-end; align-items: center; gap: 4px; min-width: 36px; }
.headend :deep(.who) { border: none; padding: 2px; min-width: 0; }
.up { border: none; width: 36px; justify-content: center; font-size: 1.4rem; line-height: 1; padding: 2px 0; }
.edit { position: absolute; right: 8px; }
.apphead { position: relative; }
.tabs { display: flex; justify-content: center; gap: 2px; flex: none; border-bottom: 1px solid #ffffff12; overflow-x: auto; }
.tabs button { border: 0; border-bottom: 2px solid transparent; border-radius: 0; color: var(--muted); font-size: var(--fs-sm); padding: 5px 9px; white-space: nowrap; }
.tabs button[aria-selected='true'] { color: var(--title); border-bottom-color: var(--accent); font-weight: 700; }
.appnav { display: flex; flex: none; border-top: 1px solid var(--border); background: var(--panel); }
.appnav button { position: relative; flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px; border: 0; color: var(--muted); padding: 4px 0; min-width: 0; }
.appnav button[aria-current] { color: var(--title); }
.appnav button.main { flex: 0 0 52px; align-self: center; margin: 0 6px; padding: 4px 0; border-radius: 12px; background: var(--accent); color: var(--on-accent); }
.appnav em { position: absolute; top: 2px; right: calc(50% - 18px); min-width: 15px; padding: 0 3px; border-radius: 8px; background: var(--accent); color: var(--bg); font-size: 10px; font-style: normal; font-weight: 700; }
.appnav .off { opacity: 0.45; }
.body { flex: 1; min-height: 0; overflow-y: auto; padding: 10px; }
.body.flush { display: flex; flex-direction: column; overflow: hidden; padding: 6px 0 0; }
.shade { position: absolute; inset: 0 0 auto 0; max-height: 80%; overflow-y: auto; z-index: 3; background: var(--bg-2); border-bottom: 1px solid var(--border); box-shadow: 0 12px 30px #000a; padding: 8px 10px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
.shade p { margin: 0; text-align: center; }
.nrow { display: grid; justify-items: start; text-align: left; white-space: normal; gap: 0; }
.in { position: absolute; top: 4px; left: 8px; right: 8px; z-index: 4; }
.noticeslot { position: relative; flex: none; height: 0; z-index: 4; }
.qbar { flex: none; border-top: 1px solid var(--border); background: var(--panel); padding: 6px 10px; margin: 0; }
.qbar ul { list-style: none; margin: 0 0 4px; padding: 0; max-height: 30vh; overflow-y: auto; }
.qbar li { display: flex; align-items: center; gap: 6px; font-size: var(--fs-sm); }
.qbar li span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.qrow { display: flex; gap: 6px; }
.grow { flex: 1; justify-content: flex-start; border: none; }
.navbar { flex: none; display: grid; grid-template-columns: 80px 1fr 80px; align-items: center; padding: 2px 0 4px; }
.navbar button { border: none; }
.nav-back { color: var(--muted); font-size: var(--fs-sm); justify-content: flex-start; padding: 6px 0 6px 14px; }
.homebar { justify-content: center; padding: 10px 0; }
.homebar i { display: block; width: 110px; height: 5px; border-radius: 3px; background: var(--muted); }
</style>
