// e2e 的共用工具：乾淨的瀏覽器狀態、真 AI 設定的注入、常用操作。
//
// 真 AI 的設定（任選一種，金鑰不得提交）：
//   0. 環境變數 CPP_API_KEY（雲端環境已設定的 Anthropic 金鑰）：正文 Sonnet、意圖與萃取 Haiku
//   1. 環境變數：LIC_E2E_PROVIDER（anthropic | openai | gemini | openai_compatible）、LIC_E2E_API_KEY、
//      LIC_E2E_MODEL、LIC_E2E_BASE_URL（openai_compatible 才需要）
//   2. ui/tests/e2e/ai.local.json：{ "provider": "...", "apiKey": "...", "model": "...", "baseURL": "..." }
//      可另外寫 "routes": { "intent": {...同上...}, "extraction": {...} } 讓意圖解析、萃取改用便宜的模型。
import { test as base, expect, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

export interface AiSource {
  provider: string
  apiKey: string
  model: string
  baseURL?: string
}
export interface AiConfig extends AiSource {
  routes?: Partial<Record<'narration' | 'intent' | 'extraction' | 'summarization' | 'tags', AiSource>>
}

export function loadAiConfig(): AiConfig | null {
  const env = process.env
  if (env.LIC_E2E_API_KEY && env.LIC_E2E_PROVIDER) {
    return { provider: env.LIC_E2E_PROVIDER, apiKey: env.LIC_E2E_API_KEY, model: env.LIC_E2E_MODEL ?? '', baseURL: env.LIC_E2E_BASE_URL }
  }
  // 雲端環境預設的 Anthropic 金鑰（刻意不叫 ANTHROPIC_API_KEY，免得 Claude Code 自己拿去用）。
  // 正文用 Sonnet；意圖解析與萃取只回 JSON，用 Haiku 省錢。
  if (env.CPP_API_KEY) {
    const key = env.CPP_API_KEY
    const cheap = { provider: 'anthropic', apiKey: key, model: env.LIC_E2E_CHEAP_MODEL ?? 'claude-haiku-5-5' }
    return {
      provider: 'anthropic', apiKey: key, model: env.LIC_E2E_MODEL ?? 'claude-sonnet-5-5',
      routes: { intent: cheap, extraction: cheap, summarization: cheap },
    }
  }
  const file = path.join(here, 'ai.local.json')
  if (fs.existsSync(file)) {
    const c = JSON.parse(fs.readFileSync(file, 'utf8')) as AiConfig
    if (c.apiKey && c.provider) return c
  }
  return null
}

/** 產生 ui/src/stores/settings.ts 讀得懂的設定：來源 1 = 主設定，其他功能有指定時各用一個來源 */
function settingsFor(ai: AiConfig) {
  const toSource = (s: AiSource, name: string) => ({
    name,
    provider: s.provider,
    configs: { [s.provider]: { apiKey: s.apiKey, model: s.model, ...(s.baseURL ? { baseURL: s.baseURL } : {}) } },
  })
  const sources = [toSource(ai, '來源 1')]
  const routes: Record<string, number> = { narration: 0, intent: 0, extraction: 0, summarization: 0, tags: 0 }
  for (const [feature, s] of Object.entries(ai.routes ?? {})) {
    if (!s) continue
    sources.push(toSource(s, `來源 ${sources.length + 1}`))
    routes[feature] = sources.length - 1
  }
  return { sources, routes, fontSize: 17 }
}

export const AI = loadAiConfig()

export const test = base.extend<{ ai: AiConfig | null; cast: boolean }>({
  cast: [true, { option: true }],
  ai: [AI, { option: true }],
  page: async ({ page, ai, cast }, use, info) => {
    const needsAi = info.tags.includes('@ai') || info.title.includes('@ai')
    if (needsAi && !ai) info.skip(true, '沒有真 AI 的設定（LIC_E2E_* 環境變數或 tests/e2e/ai.local.json）')
    const settings = needsAi && ai ? settingsFor(ai) : null
    // 每個測試從乾淨的 localStorage 與存檔資料庫開始；只在第一次載入時清，測試裡的重新整理（讀檔驗證）要保留資料
    await page.addInitScript(({ s, cast }) => {
      if (sessionStorage.getItem('__e2e_init')) return
      sessionStorage.setItem('__e2e_init', '1')
      localStorage.clear()
      indexedDB.deleteDatabase('lustincity-saves')
      if (s) localStorage.setItem('lustincity.settings', JSON.stringify(s))
      // 內建世界沒有人物（ADR 0085）：測試照舊勾上附帶的「原本的人物」；要測空的世界用 test.use({ cast: false })
      if (cast) localStorage.setItem('lustincity.worlds', JSON.stringify({ enabled: { 'original-cast': true } }))
    }, { s: settings, cast })
    if (settings) await relayAi(page)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await use(page)
    // 畫面上沒有接住的例外也算失敗
    expect(errors, '頁面有未處理的例外').toEqual([])
  },
})
export { expect }


/**
 * 瀏覽器送給 AI 服務的請求改由測試端（Node）直連轉送。
 * 雲端容器的代理會拿掉瀏覽器請求裡的金鑰標頭，瀏覽器自己又不能直連；Node 的 fetch 不走代理，可以直連。
 * 串流的回應會整段收完才交回瀏覽器（畫面上不會逐字出現，結果一樣）。
 */
const AI_HOSTS = /^https:\/\/(api\.anthropic\.com|api\.openai\.com|generativelanguage\.googleapis\.com)\//
async function relayAi(page: Page) {
  await page.route(AI_HOSTS, async (route) => {
    const req = route.request()
    const headers = { ...req.headers() }
    delete headers['host']
    delete headers['content-length']
    try {
      const res = await fetch(req.url(), { method: req.method(), headers, body: req.postDataBuffer() ? new Uint8Array(req.postDataBuffer()!) : undefined })
      const out: Record<string, string> = {}
      res.headers.forEach((v, k) => {
        if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(k)) out[k] = v
      })
      out['access-control-allow-origin'] = '*'
      out['access-control-allow-headers'] = '*'
      out['access-control-allow-methods'] = '*'
      await route.fulfill({ status: res.status, headers: out, body: Buffer.from(await res.arrayBuffer()) })
    } catch (e) {
      await route.abort('failed')
      throw e
    }
  })
}

const worldData = (name: string) => JSON.parse(fs.readFileSync(path.join(here, '../../../engine/src/worlds/lustincity/data', name), 'utf8'))
/** 內建世界併上「原本的人物」的原始資料（測試要改成自己的世界包時用） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function fullBase(): any {
  const over = (a: unknown, b: unknown): unknown => {
    if (Array.isArray(a) && Array.isArray(b)) return [...a.filter((x) => !b.some((y) => y.id === x.id)), ...b]
    if (a && b && typeof a === 'object' && typeof b === 'object') return { ...a, ...Object.fromEntries(Object.entries(b).map(([k, v]) => [k, k in a ? over((a as Record<string, unknown>)[k], v) : v])) }
    return b
  }
  const [b, c] = [worldData('base.json'), worldData('cast.json')]
  return { ...b, start: c.start, characters: c.characters, locations: over(b.locations, c.locations), modules: over(b.modules, c.modules) }
}

/** 選地點的欄位（PlacePicker）：打開、用 id 搜尋、點那一列 */
export async function pickPlace(at: Page | Locator, label: string, id: string) {
  await at.getByLabel(label, { exact: true }).click()
  const panel = at.getByTestId('place-panel')
  await panel.getByTestId('place-search').fill(id)
  await panel.locator(`[data-place="${id}"] .name`).click()
  await expect(panel).toHaveCount(0)
}

/** 頂部頁籤 */
export function tab(page: Page, label: '遊戲' | '新遊戲' | '世界書' | '提示詞') {
  return page.locator('header.topbar nav.main').getByRole('button', { name: label, exact: true })
}

/** 從新遊戲畫面開一局（不自動寫第一段）；回到遊戲畫面 */
// 預設清掉「背景與其他」：有描述、部位又空著時，第一輪會多一次整理呼叫（把描述分欄），數呼叫次數的測試會多一筆。
// 要測分欄的自己帶 background: true
export async function startGame(page: Page, opts: { name?: string; autoStart?: boolean; background?: boolean } = {}) {
  await page.goto('/')
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
  if (opts.name) await page.getByLabel('名字', { exact: true }).fill(opts.name)
  if (!opts.background) await page.getByLabel('背景與其他').fill('')
  const auto = page.getByLabel('開局後直接寫出第一段')
  if (await auto.isEnabled()) await auto.setChecked(opts.autoStart ?? false)
  await page.getByRole('button', { name: '開始' }).click()
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
}

/** 送出一段輸入，等這一輪結束（送出鍵回來）；回傳最後一段正文 */
export async function sendTurn(page: Page, text: string, timeout = 4 * 60_000) {
  await page.locator('footer.inputbar textarea').fill(text)
  await page.getByRole('button', { name: '送出' }).click()
  await expect(page.getByRole('button', { name: '停止' })).toBeVisible({ timeout: 1_500 }).catch(() => {})
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout })
  // 這一輪失敗時畫面會顯示「這一輪失敗，狀態已還原：…」；直接把訊息當成測試失敗的原因
  const failed = page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)
  if (await failed.count()) throw new Error(`這一輪失敗：${await failed.first().innerText()}`)
}

// ---- e2e 測試模式（劇本）：ui/src/services/ai/e2e.ts ----

export interface Script {
  intent?: string[]
  narration?: string[]
  extraction?: string[]
  summarization?: string[]
  crowd?: string[]
}

/**
 * 劇本模式：假的 AI 依劇本依序回應（用完重複最後一個），並載入引擎的測試模組（狀態欄多「身體／精力」、有簽約確認）。
 * 要在 startGame 之前呼叫（addInitScript 在每次載入頁面時都會執行；劇本只在頁面存活期間往下走，重新整理會從頭開始）。
 */
export async function useScript(page: Page, replies: Script, seed?: number, opts: { fixtures?: boolean | 'all' } = {}) {
  await page.addInitScript(([r, sd, fx]) => {
    window.__LIC_E2E__ = { replies: r, ...(sd !== undefined ? { seed: sd } : {}), ...(fx !== undefined ? { fixtures: fx } : {}) }
  }, [replies, seed, opts.fixtures] as const)
}

/** 地點動作按鈕列與其中的按鈕 */
export const actionBar = (page: Page) => page.getByTestId('action-bar')
export const actionButton = (page: Page, label: string) => actionBar(page).getByRole('button', { name: label, exact: true })

/** 真 AI + 測試模組（@ai 的測試用） */
export async function useFixtures(page: Page) {
  await page.addInitScript(() => {
    window.__LIC_E2E__ = { fixtures: true }
  })
}

/** 劇本模式下 AI 被呼叫的任務順序 */
export const scriptCalls = (page: Page) => page.evaluate(() => window.__LIC_E2E__!.calls!.map((c) => c.task))

/** 工具列「快速存檔」 */
export async function quickSave(page: Page) {
  await page.getByRole('button', { name: '快速存檔', exact: true }).click()
}

/** 工具列「離開」回首頁 */
export async function leaveGame(page: Page) {
  await page.getByRole('button', { name: '離開', exact: true }).click()
  await expect(page.getByRole('button', { name: '讀取存檔' })).toBeVisible()
}

/** 首頁「讀取存檔」→ 在指定標題那一列點「讀取」，回到遊戲畫面 */
export async function loadSave(page: Page, title = '快速存檔') {
  await page.getByRole('button', { name: '讀取存檔' }).click()
  await page.locator('dialog li.row', { hasText: title }).first().getByRole('button', { name: '讀取' }).click()
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
}

/** 直接讀這個瀏覽器裡某一格存檔的內容；給 put 時寫進去（裝成舊存檔、被改過的存檔）。slot：auto、quick…… */
export const savedText = (page: Page, slot: string, put?: string) =>
  page.evaluate(
    ([sl, text]) =>
      new Promise<string>((resolve, reject) => {
        const req = indexedDB.open('lustincity-saves')
        req.onerror = () => reject(req.error)
        req.onsuccess = () => {
          const store = req.result.transaction('data', 'readwrite').objectStore('data')
          const r = text === undefined ? store.get(sl!) : store.put(text, sl!)
          r.onsuccess = () => resolve(typeof r.result === 'string' ? r.result : '')
          r.onerror = () => reject(r.error)
        }
      }),
    [slot, put] as const,
  )

/** 快速存檔 → 離開 → 讀「快速存檔」 */
export async function saveAndReload(page: Page) {
  await quickSave(page)
  await leaveGame(page)
  await loadSave(page)
}

/** 狀態欄（手機版收在側欄裡，用 toContainText 這類讀 textContent 的斷言不必打開） */
export const statusPanel = (page: Page) => page.locator('aside.status')

/** 工具列「檢視」→ 展開「引擎判定摘要」，讀出上一輪的 NarrativeBrief，再關掉對話框 */
export async function inspectBrief(page: Page): Promise<{ facts: string[]; pending: string[]; [k: string]: unknown }> {
  await page.getByRole('button', { name: '檢視', exact: true }).click()
  const dlg = page.locator('dialog')
  await dlg.locator('details.brief summary', { hasText: '引擎判定摘要' }).click()
  const text = await dlg.locator('details.brief pre').first().textContent()
  await dlg.getByRole('button', { name: '關閉' }).click()
  await expect(dlg).toHaveCount(0)
  return JSON.parse(text ?? '{}')
}

/** 工具列「檢視」→ 讀出上一輪正文的檢索紀錄（每個候選的 id、狀態與理由），再關掉對話框 */
export async function inspectRecall(page: Page): Promise<{ focus: string; items: { id: string; status: string; text: string }[] }> {
  await page.getByRole('button', { name: '檢視', exact: true }).click()
  const dlg = page.locator('dialog')
  await dlg.locator('nav.tabs button', { hasText: '敘事正文' }).click()
  const focus = (await dlg.getByTestId('recall-query').innerText()).trim()
  const items = await dlg.getByTestId('recall-item').evaluateAll((els) =>
    els.map((e) => ({ id: e.getAttribute('data-id') ?? '', status: e.getAttribute('data-status') ?? '', text: (e as HTMLElement).innerText })))
  await dlg.getByRole('button', { name: '關閉' }).click()
  await expect(dlg).toHaveCount(0)
  return { focus, items }
}

/** 把截圖存進 .out/shots，方便回報時附上 */
export async function shot(page: Page, name: string) {
  await page.screenshot({ path: path.join(here, '.out', 'shots', `${name}.png`), fullPage: false })
}

/**
 * 狀態欄切到某一頁（依頁籤的字；名稱與順序來自引擎，不寫死分頁 id）。頁籤開在哪一頁會記在瀏覽器裡，所以只要點一次。
 * 手機版狀態欄收在側欄裡：用程式點，不要求側欄已經打開。
 */
export async function statusTab(page: Page, title: string) {
  const btn = statusPanel(page).getByTestId('status-tabs-tab').filter({ hasText: title })
  await expect(btn).toHaveCount(1)
  await btn.evaluate((el) => (el as HTMLElement).click())
  await expect(btn).toHaveAttribute('aria-selected', 'true')
}

// ---- 面板與裝置 ----

const press = (loc: ReturnType<Page['locator']>) => loc.evaluate((el) => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })))

/** 裝置最上面那一頁 */
export const devicePage = (page: Page) => page.getByTestId('device-page')

/** 打開裝置（已經開著就回桌面） */
export async function deviceHome(page: Page) {
  if (!(await page.getByTestId('device').count())) await press(page.getByTestId('device-tool').first())
  await press(page.getByTestId('device-home'))
  await expect(page.getByTestId('device-home-screen')).toBeVisible()
}

/** 打開桌面上的一個 App（id 是引擎給的 DeviceApp.id） */
export async function openApp(page: Page, id: string) {
  await deviceHome(page)
  await press(page.locator(`[data-testid="device-app"][data-id="${id}"]`))
  await expect(devicePage(page)).toBeVisible()
  return devicePage(page)
}

/** 側欄或工具列上這個面板的入口；沒有的話是 null */
async function sideEntry(page: Page, id: string) {
  const entry = page.locator(`aside.status [data-testid="status-panel-open"][data-id="${id}"], aside.status [data-testid="status-group-open"][data-panel="${id}"], [data-testid="panel-tool"][data-id="${id}"]`)
  const tabs = statusPanel(page).getByTestId('status-tabs-tab')
  if (await entry.count()) return entry.first()
  for (let i = 0; i < (await tabs.count()); i++) {
    await press(tabs.nth(i))
    if (await entry.count()) return entry.first()
  }
  return null
}

/** 現在找得到這個面板嗎（側欄、工具列、裝置的桌面） */
export async function hasPanel(page: Page, id: string) {
  if (await sideEntry(page, id)) return true
  if (!(await page.getByTestId('device-tool').count())) return false
  await deviceHome(page)
  const found = !!(await page.locator(`[data-testid="device-app"][data-panels~="${id}"]`).count())
  await press(page.getByTestId('device-close'))
  // 收起有轉場：等它真的不見，不然下一步會按到正在收的那一支
  await expect(page.getByTestId('device')).toHaveCount(0)
  return found
}

/** 打開一個面板，不管它在側欄、工具列還是裝置裡；回傳裝著它的容器（對話框或裝置畫面） */
export async function openPanel(page: Page, id: string) {
  const entry = await sideEntry(page, id)
  if (entry) await press(entry)
  else if (!(await openHeroPanel(page, id))) {
    await deviceHome(page)
    await press(page.locator(`[data-testid="device-app"][data-panels~="${id}"]`))
  }
  const box = page.locator('dialog, [data-testid="device-page"]').first()
  await expect(box.getByTestId('panel-section').first()).toBeVisible()
  return box
}

/** 主角頁的分頁型面板（衣櫃、刺青位置）：打開主角頁切到那一頁；沒有這一頁時關掉、回 false */
async function openHeroPanel(page: Page, id: string) {
  await press(page.getByTestId('hero-open'))
  const t = page.locator(`dialog [data-testid="hero-tabs-tab"][data-id="panel:${id}"]`)
  if (await t.count()) {
    await press(t)
    return true
  }
  await page.locator('dialog').getByRole('button', { name: '關閉', exact: true }).click()
  return false
}

/** 主角頁的格子：點一格看那個部位的東西（id 是引擎給的格子 id） */
export const pickSlot = (page: Page, id: string) => press(page.locator(`dialog [data-testid="slot"][data-id="${id}"]`))

// ---- 地圖 ----

export async function openMap(page: Page) {
  await page.getByTestId('map-open').click()
  await expect(page.locator('dialog').getByTestId('map')).toBeVisible()
}

/** 在開著的地圖上找到一個地點並選它（地圖只畫三層：從城市往下走）；回傳下面的資訊列 */
export async function mapSelect(page: Page, id: string) {
  const dlg = page.locator('dialog')
  const info = dlg.getByTestId('map-info')
  const node = (x: string) => dlg.locator(`[data-testid="map-node"][data-id="${x}"]`)
  const walk = async (): Promise<boolean> => {
    if (await node(id).count()) {
      await press(node(id))
      return true
    }
    const here = (await info.getAttribute('data-id'))!
    const kids = await dlg.locator('[data-testid="map-node"][data-layer="down"]:not([data-kids="0"])').evaluateAll((els) => els.map((e) => e.getAttribute('data-id')!))
    for (const k of kids) {
      await press(node(k))
      if (await walk()) return true
      await press(dlg.locator(`[data-testid="map-crumb"][data-id="${here}"]`))
    }
    return false
  }
  await press(dlg.locator('[data-testid="map-crumb"][data-id=""]'))
  expect(await walk(), `地圖上找不到 ${id}`).toBe(true)
  await expect(info).toHaveAttribute('data-id', id)
  return info
}

/** 在開著的地圖上按某個地點的「前往」 */
export async function mapGo(page: Page, id: string) {
  await (await mapSelect(page, id)).getByTestId('map-go').click()
}

/** 裝置裡收成一列的節：點進去（已經看得到就不動） */
export async function showSection(page: Page, id: string) {
  const row = devicePage(page).locator(`[data-testid="device-section"][data-id="${id}"]`)
  if (await row.count()) await press(row)
}

/** 關掉面板：對話框按關閉，裝置按收起 */
export async function closePanel(page: Page) {
  const dlg = page.locator('dialog')
  if (await dlg.count()) await dlg.getByRole('button', { name: '關閉', exact: true }).click()
  else await press(page.getByTestId('device-close'))
  await expect(page.locator('dialog, [data-testid="device"]')).toHaveCount(0)
}

export interface MapInfo { id: string; parent: string | null; name: string; here: boolean; disabled: boolean; reason: string; notes: string[]; route: string; tags: string[] }
/** 走完整張地圖，逐一讀出每個地點的資訊列（地圖要開著） */
export async function mapAll(page: Page): Promise<Record<string, MapInfo>> {
  const dlg = page.locator('dialog')
  const info = dlg.getByTestId('map-info')
  const out: Record<string, MapInfo> = {}
  const walk = async (parent: string | null, at: string) => {
    const kids = await dlg.locator('[data-testid="map-node"][data-layer="down"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-id')!))
    for (const id of kids) {
      await press(dlg.locator(`[data-testid="map-node"][data-id="${id}"]`))
      await expect(info).toHaveAttribute('data-id', id)
      const read = await info.evaluate((el) => {
        const txt = (s: string) => Array.from(el.querySelectorAll(s)).map((x) => (x as HTMLElement).innerText.trim())
        const btn = el.querySelector('[data-testid="map-go"]') as HTMLButtonElement | null
        return { name: txt('strong')[0] ?? '', here: !!el.querySelector('[data-testid="map-here"]'), disabled: btn ? btn.disabled : true, reason: txt('[data-testid="map-reason"]').join(' '), notes: txt('[data-testid="map-note"]'), route: txt('[data-testid="map-route"]').join(' '), tags: txt('.title .muted').filter((t) => t.startsWith('#')) }
      })
      out[id] = { id, parent, ...read }
      await walk(id, id)
      await press(dlg.locator(`[data-testid="map-crumb"][data-id="${at}"]`))
    }
  }
  await press(dlg.locator('[data-testid="map-crumb"][data-id=""]'))
  await walk(null, '')
  return out
}

/** 打開主角頁；tab 是分頁 id（'body'、'tab:…'、'panel:…'）或分頁名稱 */
export async function openHero(page: Page, tab?: string | RegExp) {
  await press(page.getByTestId('hero-open'))
  if (tab === undefined) return
  const tabs = page.locator('dialog [data-testid="hero-tabs-tab"]')
  const byId = typeof tab === 'string' ? page.locator(`dialog [data-testid="hero-tabs-tab"][data-id="${tab}"]`) : tabs.filter({ hasText: tab })
  await expect(tabs.first()).toBeVisible()
  await press(typeof tab === 'string' && !(await byId.count()) ? tabs.filter({ hasText: tab }) : byId)
}

/** 物品這類圖示格的面板：切到有這一件的那一頁、點它；回傳下面列出按鈕的那一條 */
export async function pickTile(page: Page, name: string) {
  const dlg = page.locator('dialog')
  const tabs = dlg.getByTestId('tile-tabs-tab')
  await expect(tabs.first()).toBeVisible()
  const tile = dlg.getByTestId('tile').filter({ hasText: name }).first()
  for (let i = 0; i < (await tabs.count()) && !(await tile.count()); i++) await press(tabs.nth(i))
  await press(tile)
  return dlg.getByTestId('tile-bar')
}
