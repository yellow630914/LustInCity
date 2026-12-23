// 裝置（ADR 0052；dev/architecture.md §33）：給介面的入口。全部只讀，不存檔、不進提示詞。
//
// - deviceViews：有哪些裝置，桌面上的 App、角標、通知、不在手上的理由。App 有兩種來源：
//   直接放在裝置分頁的面板（一個面板一個圖示，或 PanelDef.apps 的好幾個），和整個放進去的分頁（TabDef.app）。
// - deviceTab、appView：打開一個 App 要畫的東西；contactView：聯絡人頁；whereIs：某個面板、分頁、群組在哪一個 App。
// - sceneView：場景自己的全螢幕畫面（SceneModeDef.view；ADR 0051），用同一套按鈕與區塊。
// - leaveDevice：收起裝置時，有沒有要排一件事進下一輪的面板（PanelDef.leave；ADR 0052）。
// - 換位置而已：指令、存檔、提示詞和沒放進去時一字不差；裝置沒有載入時那些分頁留在狀態欄（INV-104）。

import { clipText } from '../core/text'
import type { GameTime } from '../core/types'
import type { AppAt, AppTo, AppView, Notice, SceneScreen } from '../kernel/device'
import { cleanAt } from '../kernel/device'
import type { PanelView, TabView } from '../kernel/types'
import { personActive, PROTAGONIST_ID } from '../modules/core'
import { availablePanels, tabContents, type StagedCommand, type StatusTab } from './panels'
import { moduleCtx, personName, turnScenes, type Session } from './session'

/** 一支裝置最多列幾則通知（新的在前） */
export const NOTICES_MAX = 20
const BRIEF_MAX = 40

/** 桌面上的一個 App */
export interface DeviceApp {
  /** 面板 id、面板 id + ':' + key，或 'tab:' + 分頁 id */
  id: string
  title: string
  icon?: string
  /** 有寫時畫這個字代替圖示 */
  glyph?: string
  /** #rrggbb */
  accent?: string
  order: number
  /** 桌面的分組標題；'dock'＝底列 */
  group?: string
  badge?: number
  /** 現在不能打開的理由 */
  off?: string
  /** panel：appView(s, panel, { key })；tab：deviceTab(s, tab) */
  open: { panel: string; key?: string } | { tab: string }
}

/** 一則通知；app 是桌面上那個 App 的 id，to 是打開之後的位置 */
export interface NoticeView {
  id: string
  app: string
  title: string
  text: string
  at: GameTime
  to?: AppAt
}

export interface DeviceView {
  tab: TabView
  /** 依 order；至少一個（沒有任何 App 的裝置不列） */
  apps: DeviceApp[]
  /** 新的在前，最多 NOTICES_MAX 則 */
  notices: NoticeView[]
  /** 現在能打開的 App 的角標加總；0 時不寫 */
  badge?: number
  /** 不在手上的理由：online 的 App 不能打開，其他照常 */
  off?: string
}

/** 聯絡人頁 */
export interface ContactView {
  id: string
  name: string
  /** 一行簡介 */
  text?: string
  /** 放在裝置裡的人物面板（變成按鈕的不列） */
  panels: PanelView[]
  /** 直達某個 App；id 是那個面板的 id、app 是桌面上的 App 的 id */
  buttons: { id: string; label: string; icon?: string; app: string; to: AppAt; disabled?: string }[]
}

type Desk = Omit<DeviceView, 'notices'>

const appIdOf = (panel: string, key?: string) => (key === undefined ? panel : `${panel}:${key}`)
const tabApp = (id: string) => `tab:${id}`

/** 每一支裝置的桌面（還沒有通知） */
function desks(s: Session): Desk[] {
  const all = s.kernel.tabs(s.world)
  const devices = all.filter((t) => t.layout === 'device')
  if (!devices.length) return []
  const ctx = moduleCtx(s)
  const contents = tabContents(s).filter((t) => t.tab.app)
  return devices
    .map((tab): Desk => {
      const off = ctx.gather<unknown>('deviceOff', tab.id).map((c) => c.value).find((v): v is string => typeof v === 'string' && !!v.trim())
      const icons = s.kernel.panelIcons(ctx, tab.id).map(({ panel, key, online, ...icon }): DeviceApp => ({ id: appIdOf(panel, key), ...icon, ...(off && online ? { off } : {}), open: { panel, ...(key === undefined ? {} : { key }) } }))
      const pages = contents
        .filter((t) => t.tab.app!.on === tab.id)
        .map(({ tab: t, badge }): DeviceApp => {
          const { on: _on, ...app } = t.app!
          return { id: tabApp(t.id), title: t.title, ...(t.icon ? { icon: t.icon } : {}), order: t.order, ...app, ...(badge ? { badge } : {}), open: { tab: t.id } }
        })
      // sort 是穩定的：同 order 面板在前、分頁在後
      const apps = [...icons, ...pages].sort((a, b) => a.order - b.order)
      const badge = apps.reduce((n, a) => n + (a.off ? 0 : (a.badge ?? 0)), 0)
      return { tab, apps, ...(badge ? { badge } : {}), ...(off ? { off } : {}) }
    })
    .filter((d) => d.apps.length)
}

/** 某個面板、面板:鍵、分頁、群組在桌面上的哪一個 App；一個面板有好幾個圖示時看 key，沒給時是第一個 */
function find(s: Session, all: Desk[], id: string, key?: string): { desk: Desk; app: DeviceApp } | null {
  if (!id) return null
  const pick = (test: (a: DeviceApp) => boolean) => {
    for (const desk of all) {
      const app = desk.apps.find(test)
      if (app) return { desk, app }
    }
    return null
  }
  const panel = (p: string) => (key === undefined ? null : pick((a) => a.id === appIdOf(p, key))) ?? pick((a) => 'panel' in a.open && a.open.panel === p)
  const direct = pick((a) => a.id === id || ('tab' in a.open && a.open.tab === id)) ?? panel(id)
  if (direct) return direct
  const tab = s.kernel.tabOf(s.world, id)
  if (tab === undefined) return null
  const linked = s.kernel.groupPanel(id)
  return pick((a) => 'tab' in a.open && a.open.tab === tab) ?? (linked === undefined ? null : panel(linked))
}

/** 所有裝置（通常只有一支）：桌面、角標、通知。沒有載入任何裝置、或桌面是空的時不列 */
export function deviceViews(s: Session): DeviceView[] {
  const all = desks(s)
  if (!all.length) return []
  const seen = new Set<string>()
  const found: (NoticeView & { desk: Desk })[] = []
  for (const { value } of moduleCtx(s).gather<unknown>('notices')) {
    for (const n of Array.isArray(value) ? (value as (Notice | null)[]) : []) {
      if (!n || ![n.id, n.app, n.title, n.text].every((x) => typeof x === 'string' && x.trim()) || !Number.isFinite(n.at) || seen.has(n.id)) continue
      const to = n.to ? cleanAt(n.to) : undefined
      const at = find(s, all, n.app, to?.key)
      // 不在手上時，打不開的 App 也不會跳通知；拿回來就看得到
      if (!at || at.app.off) continue
      seen.add(n.id)
      found.push({ desk: at.desk, id: n.id, app: at.app.id, title: n.title, text: n.text, at: n.at, ...(to ? { to } : {}) })
    }
  }
  found.sort((a, b) => b.at - a.at)
  return all.map((desk): DeviceView => ({ ...desk, notices: found.filter((n) => n.desk === desk).slice(0, NOTICES_MAX).map(({ desk: _desk, ...n }) => n) }))
}

/** 一整頁變成的 App：和原本的分頁同樣的群組、面板、按鈕。群組打開的面板就在同一頁時，群組不重複列。不是放在裝置裡的分頁、沒有內容 → null */
export function deviceTab(s: Session, tab: string): StatusTab | null {
  const t = tabContents(s).find((x) => x.tab.id === tab && x.tab.app)
  if (!t) return null
  const shown = new Set(t.panels.map((p) => p.id))
  return { ...t, groups: t.groups.filter((g) => g.panel === undefined || !shown.has(g.panel)) }
}

/**
 * 一個面板的 App 畫面（Kernel.appView：按鈕灰掉的理由已經填好）；沒有自己的畫面的面板是一塊 sections。
 * at 是介面記著的位置，照回傳的 at 更新。不認得、沒有內容、或裝置不在手上而這個 App 要在手上 → null（介面回到桌面）
 */
export function appView(s: Session, panel: string, at: AppAt = {}): AppView | null {
  if (desks(s).some((d) => d.apps.some((a) => a.off && 'panel' in a.open && a.open.panel === panel))) return null
  const view = s.kernel.appView(moduleCtx(s), panel, at)
  if (view) linkApps(s, view)
  return view
}

/** 場景自己的畫面，與它是哪一個場景、從哪一輪開始（正文與側欄拿這一輪以後的 state.narrative） */
export interface SceneScreenView extends SceneScreen {
  mode: string
  turn: number
  /** 這一輪剛離開：結算的畫面。下一輪就沒有了 */
  over?: true
}

/** 進行中的場景（或這一輪剛離開的）自己的畫面；沒有（一般正文、照舊的場景）→ null。按鈕灰掉的理由和送出時相同。只讀 */
export function sceneView(s: Session): SceneScreenView | null {
  for (const { scene, over } of turnScenes(s)) {
    const view = s.kernel.sceneView(moduleCtx(s), scene.mode)
    if (!view) continue
    linkApps(s, view)
    return { ...view, mode: scene.mode, turn: scene.turn, ...(over ? { over: true as const } : {}) }
  }
  return null
}

/**
 * 畫面裡指到另一個 App 的（AppTo.app）換成桌面上那個 App 的 id（就地改）：沒有那個 App、或現在打不開時，按鈕灰掉、
 * 列與卡片拿掉 open。沒有這種東西的畫面不動
 */
export function linkApps(s: Session, view: unknown): void {
  let all: Desk[] | undefined
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) return x.forEach(walk)
    if (!x || typeof x !== 'object') return
    const o = x as { to?: AppTo; open?: AppTo; disabled?: string }
    for (const k of ['to', 'open'] as const) {
      const to = o[k]
      if (typeof to?.app !== 'string') continue
      const app = find(s, (all ??= desks(s)), to.app, to.key)?.app
      if (app && !app.off) o[k] = { ...cleanAt(to), app: app.id }
      else if (k === 'open') delete o.open
      else o.disabled ??= app?.off ?? '現在打不開'
    }
    Object.values(o).forEach(walk)
  }
  walk(view)
}

/**
 * 收起裝置（tab：那個分頁的 id）時：放在裡面的面板有沒有要排進下一輪的事（例：「滑手機 25 分鐘」），變成小標籤。
 * 介面用 panel 認同一個面板：之後再收起時換成新的，不疊。沒有的、現在做不了的不列。只讀
 */
export function leaveDevice(s: Session, tab: string): (StagedCommand & { panel: string })[] {
  return s.kernel.panelLeaves(moduleCtx(s), tab)
}

/** 聯絡人頁：名字、一行簡介、放在裝置裡的人物面板、直達的按鈕。主角、不認得的、玩家移除過的人 → null */
export function contactView(s: Session, id: string): ContactView | null {
  const who = s.state.npcs[id] ?? s.world.characters[id]
  if (id === PROTAGONIST_ID || !who || !personActive(s, id)) return null
  const all = desks(s)
  const inDevice = new Set(s.kernel.tabs(s.world).filter((t) => t.layout === 'device' || t.app).map((t) => t.id))
  const buttons = s.kernel.panelJumps(moduleCtx(s), id).flatMap(({ panel, label, icon, jump }): ContactView['buttons'] => {
    const app = find(s, all, jump.app, jump.to.key)?.app
    return app && inDevice.has(s.kernel.tabOf(s.world, panel)!) ? [{ id: panel, label, ...(icon ? { icon } : {}), app: app.id, to: jump.to, ...(app.off ? { disabled: app.off } : {}) }] : []
  })
  const text = briefOf(who.description)
  return {
    id,
    name: personName(s, id),
    ...(text ? { text } : {}),
    panels: availablePanels(s, 'person', id).filter((p) => inDevice.has(p.tab) && !buttons.some((b) => b.id === p.id)),
    buttons,
  }
}

/** 描述的第一句 */
function briefOf(description: string): string {
  const first = description.split('\n').map((l) => l.trim()).find(Boolean) ?? ''
  return clipText(first.split('。')[0]!, BRIEF_MAX)
}

/** 某個面板、分頁或群組在哪一支裝置的哪一個 App（id 給 DeviceApp.id 也可以）；不在裝置裡、或現在沒有那個圖示 → null */
export function whereIs(s: Session, id: string): { device: string; app: string } | null {
  const at = find(s, desks(s), id)
  return at ? { device: at.desk.tab.id, app: at.app.id } : null
}
