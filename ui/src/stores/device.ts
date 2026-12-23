// 裝置（手機、信匣……）：介面自己的狀態——開著沒、停在哪個 App 的哪一頁、疊了哪幾層、通知看過哪些。
// 內容全部來自引擎（pipeline/device），這裡不認得任何 App；不進存檔。

import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { appView, contactView, deviceTab, deviceViews, leaveDevice, whereIs, type DeviceApp, type NoticeView } from '@engine/pipeline/device'
import type { AppAt } from '@engine/kernel/device'
import { useGame } from './game'
import { useUi } from './ui'

/** 介面自己疊在 App 上的一層 */
export type Layer = { kind: 'contact'; id: string } | { kind: 'section'; panel: string; section: string }

const BANNER_MS = 3000
const HISTORY_KEY = 'licDevice'

export const useDevice = defineStore('device', () => {
  const game = useGame()
  const ui = useUi()

  const isOpen = ref(false)
  const tabId = ref('')
  const appId = ref<string | null>(null)
  const at = ref<AppAt>({})
  const layers = ref<Layer[]>([])
  const shade = ref(false)
  const popups: (() => void)[] = []
  /** 各對話打到一半的字（收起再打開還在） */
  const drafts = ref<Record<string, string>>({})
  /** 最近一個有東西還沒寫進故事的位置 */
  let kept: { device: string; appId: string; at: AppAt } | null = null
  /** 從一個 App 跳到另一個：返回時回到原來那一頁。landed＝跳到哪裡 */
  const trail: { appId: string; at: AppAt; layers: Layer[]; landed: { appId: string; at: string } }[] = []
  const devices = computed(() => {
    void game.view
    return game.session ? deviceViews(game.session) : []
  })
  const current = computed(() => devices.value.find((d) => d.tab.id === tabId.value) ?? devices.value[0])
  const app = computed<DeviceApp | null>(() => current.value?.apps.find((a) => a.id === appId.value && !a.off) ?? null)
  /** 同一個面板好幾個圖示時，位置要帶著是哪一個 */
  const keyOf = () => (app.value && 'panel' in app.value.open && app.value.open.key !== undefined ? { key: app.value.open.key } : {})

  /** 面板的 App 畫面 */
  const view = computed(() => {
    void game.view
    const a = app.value
    if (!game.session || !a || !('panel' in a.open)) return null
    return appView(game.session, a.open.panel, at.value)
  })
  /** 一整頁變成的 App */
  const page = computed(() => {
    void game.view
    const a = app.value
    return game.session && a && 'tab' in a.open ? deviceTab(game.session, a.open.tab) : null
  })
  const contact = (id: string) => (game.session ? contactView(game.session, id) : null)

  // 引擎修正過的位置照它的；App 沒有了就回桌面
  watch([app, view], () => {
    if (appId.value === null) return
    if (!app.value) return home()
    if (!('panel' in app.value.open)) return
    if (!view.value) return home()
    const next = { ...keyOf(), ...view.value.at }
    if (JSON.stringify(next) !== JSON.stringify(at.value)) at.value = next
  })

  // ---- 開關與移動 ----

  function open(id?: string) {
    if (id !== undefined && id !== current.value?.tab.id) {
      tabId.value = id
      home()
    }
    if (!current.value || isOpen.value) return
    isOpen.value = true
    pushEntry()
  }
  function close() {
    if (!isOpen.value) return
    isOpen.value = false
    shade.value = false
    // 滑了一陣子之類的事：排進下一輪（小標籤，可以拿掉）
    if (game.session && ui.screen === 'game' && current.value) game.setLeave(leaveDevice(game.session, current.value.tab.id))
    leaveChat()
    dropEntry()
  }
  /** 停在對話頁收起的話退回上一層：再打開時不會直接把新訊息看掉（打開對話頁就寫出未讀的） */
  function leaveChat() {
    if (!view.value?.blocks.some((b) => b.kind === 'chat')) return
    if (!view.value.back) return home()
    layers.value = []
    at.value = { ...keyOf(), ...view.value.back }
  }
  function home() {
    appId.value = null
    at.value = {}
    layers.value = []
    shade.value = false
    trail.length = 0
  }
  /** 打開桌面上的 App；to：打開之後的位置 */
  function openApp(id: string, to?: AppAt, device?: string) {
    if (device !== undefined) tabId.value = device
    const a = current.value?.apps.find((x) => x.id === id)
    if (!a) return
    if (a.off) return ui.notify(a.off)
    const from = isOpen.value && appId.value !== null && appId.value !== a.id ? { appId: appId.value, at: { ...at.value }, layers: [...layers.value] } : null
    if (appId.value === null) trail.length = 0
    appId.value = a.id
    at.value = { ...('panel' in a.open && a.open.key !== undefined ? { key: a.open.key } : {}), ...to }
    layers.value = []
    shade.value = false
    if (from) trail.push({ ...from, landed: { appId: a.id, at: JSON.stringify({ ...keyOf(), ...view.value?.at }) } })
    open()
  }
  function keepPlace() {
    if (current.value && appId.value !== null) kept = { device: current.value.tab.id, appId: appId.value, at: { ...at.value } }
  }
  /** 回到那個位置；不記得（讀檔之後）就打開裝置 */
  function openKept() {
    if (kept) openApp(kept.appId, kept.at, kept.device)
    else open()
  }
  /** 某個面板、分頁、群組在裝置裡就打開它，回傳 true；不在裝置裡回 false */
  function openPanel(id: string): boolean {
    const where = game.session ? whereIs(game.session, id) : null
    if (!where) return false
    const a = devices.value.find((d) => d.tab.id === where.device)?.apps.find((x) => x.id === where.app)
    if (a?.off) {
      ui.notify(a.off)
      return true
    }
    if (ui.dialog) ui.close()
    openApp(where.app, undefined, where.device)
    return true
  }
  const openContact = (id: string) => {
    if (contact(id)) layers.value.push({ kind: 'contact', id })
    else ui.open('character', { id })
  }
  const openSection = (panel: string, section: string) => void layers.value.push({ kind: 'section', panel, section })

  function addPopup(closer: () => void): () => void {
    popups.push(closer)
    return () => {
      const i = popups.indexOf(closer)
      if (i >= 0) popups.splice(i, 1)
    }
  }

  /** 唯一的返回：畫面上的兩個按鈕、Esc、瀏覽器與系統的返回都走這裡，一次退一層 */
  function back() {
    if (ui.dialog) return ui.close()
    const popup = popups.at(-1)
    if (popup) return popup()
    if (shade.value) return void (shade.value = false)
    if (layers.value.length) return void layers.value.pop()
    if (appId.value !== null) {
      // 剛跳過來的那一頁（或這個 App 裡已經沒有上一層）：回到跳過來之前那一頁
      const jump = trail.at(-1)
      if (jump && jump.landed.appId === appId.value && (!view.value?.back || JSON.stringify({ ...keyOf(), ...view.value.at }) === jump.landed.at)) {
        trail.pop()
        appId.value = jump.appId
        at.value = jump.at
        layers.value = jump.layers
        return
      }
      if (view.value?.back) return void (at.value = { ...keyOf(), ...view.value.back })
      return home()
    }
    close()
  }

  // ---- 瀏覽器的返回：裝置開著時多放一筆紀錄，退掉那一筆＝back() ----

  let pushed = false
  /** 自己退掉那一筆、還沒收到 popstate */
  let dropping = false
  function pushEntry() {
    if (pushed || dropping) return
    history.pushState({ ...history.state, [HISTORY_KEY]: true }, '')
    pushed = true
  }
  function dropEntry() {
    if (!pushed) return
    pushed = false
    dropping = true
    history.back()
  }
  window.addEventListener('popstate', () => {
    if (dropping) {
      dropping = false
      if (isOpen.value) pushEntry()
      return
    }
    if (!pushed) return
    pushed = false
    if (isOpen.value) back()
    if (isOpen.value) pushEntry()
  })
  window.addEventListener('keydown', (e) => {
    // 對話框開著時讓它自己處理；輸入法選字時不算
    if (e.key !== 'Escape' || e.isComposing || !isOpen.value || ui.dialog || e.defaultPrevented) return
    e.preventDefault()
    back()
  })
  watch(() => ui.screen, (s) => { if (s !== 'game') close() })
  watch(() => game.gameId, () => {
    home()
    drafts.value = {}
    kept = null
  })

  // ---- 通知橫幅：介面記住看過的 id，一輪結束後新出現的才跳 ----

  const seen = new Set<string>()
  const banners = ref<{ device: string; notice: NoticeView }[]>([])
  const dismiss = (id: string) => void (banners.value = banners.value.filter((b) => b.notice.id !== id))
  let lastEpoch = -1
  const inApp = (n: NoticeView) => isOpen.value && appId.value === n.app
  watch([isOpen, appId], () => (banners.value = banners.value.filter((b) => !inApp(b.notice))))
  watch([() => game.epoch, devices], ([epoch, list]) => {
    const all = list.flatMap((d) => d.notices.map((notice) => ({ device: d.tab.id, notice })))
    if (epoch !== lastEpoch) {
      lastEpoch = epoch
      seen.clear()
      for (const x of all) seen.add(x.notice.id)
      banners.value = []
      return
    }
    // 一次只跳一則（其餘看角標與通知列）；人正在那個 App 裡時不跳它自己的
    const fresh = all.filter((x) => !seen.has(x.notice.id) && !inApp(x.notice)).slice(0, 1)
    for (const x of all) seen.add(x.notice.id)
    // 不成立了的（看過了、付清了）拿掉
    banners.value = fresh.length ? fresh : banners.value.filter((b) => all.some((x) => x.notice.id === b.notice.id))
    for (const x of fresh) setTimeout(() => dismiss(x.notice.id), BANNER_MS)
  }, { immediate: true })

  function openNotice(device: string, n: NoticeView) {
    dismiss(n.id)
    openApp(n.app, n.to, device)
  }

  return {
    isOpen, tabId, appId, at, layers, shade, drafts, keepPlace, openKept, banners, devices, current, app, view, page,
    contact, open, close, home, openApp, openPanel, openContact, openSection, addPopup, back, openNotice,
  }
})
