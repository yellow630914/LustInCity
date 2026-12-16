// e2e 的共用工具：乾淨的瀏覽器狀態、真 AI 設定的注入、常用操作。
//
// 真 AI 的設定（任選一種，金鑰不得提交）：
//   0. 環境變數 CPP_API_KEY（雲端環境已設定的 Anthropic 金鑰）：正文 Sonnet、意圖與萃取 Haiku
//   1. 環境變數：LIC_E2E_PROVIDER（anthropic | openai | gemini | openai_compatible）、LIC_E2E_API_KEY、
//      LIC_E2E_MODEL、LIC_E2E_BASE_URL（openai_compatible 才需要）
//   2. ui/tests/e2e/ai.local.json：{ "provider": "...", "apiKey": "...", "model": "...", "baseURL": "..." }
//      可另外寫 "routes": { "intent": {...同上...}, "extraction": {...} } 讓意圖解析、萃取改用便宜的模型。
import { test as base, expect, type Page } from '@playwright/test'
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
  routes?: Partial<Record<'narration' | 'intent' | 'extraction' | 'tags', AiSource>>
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
      routes: { intent: cheap, extraction: cheap },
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
  const routes: Record<string, number> = { narration: 0, intent: 0, extraction: 0, tags: 0 }
  for (const [feature, s] of Object.entries(ai.routes ?? {})) {
    if (!s) continue
    sources.push(toSource(s, `來源 ${sources.length + 1}`))
    routes[feature] = sources.length - 1
  }
  return { sources, routes, fontSize: 17 }
}

export const AI = loadAiConfig()

export const test = base.extend<{ ai: AiConfig | null }>({
  ai: [AI, { option: true }],
  page: async ({ page, ai }, use, info) => {
    const needsAi = info.tags.includes('@ai') || info.title.includes('@ai')
    if (needsAi && !ai) info.skip(true, '沒有真 AI 的設定（LIC_E2E_* 環境變數或 tests/e2e/ai.local.json）')
    const settings = needsAi && ai ? settingsFor(ai) : null
    // 每個測試從乾淨的 localStorage 開始；只在第一次載入時清，測試裡的重新整理（讀檔驗證）要保留資料
    await page.addInitScript((s) => {
      if (sessionStorage.getItem('__e2e_init')) return
      sessionStorage.setItem('__e2e_init', '1')
      localStorage.clear()
      if (s) localStorage.setItem('lustincity.settings', JSON.stringify(s))
    }, settings)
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

/** 頂部頁籤 */
export function tab(page: Page, label: '遊戲' | '新遊戲' | '世界書' | '提示詞') {
  return page.locator('header.topbar nav.main').getByRole('button', { name: label, exact: true })
}

/** 從新遊戲畫面開一局（不自動寫第一段）；回到遊戲畫面 */
export async function startGame(page: Page, opts: { name?: string; autoStart?: boolean } = {}) {
  await page.goto('/')
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
  if (opts.name) await page.getByLabel('名字', { exact: true }).fill(opts.name)
  const auto = page.getByLabel('開局後直接寫出第一段')
  if (await auto.isEnabled()) await auto.setChecked(opts.autoStart ?? false)
  await page.getByRole('button', { name: '開始' }).click()
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
}

/** 送出一段輸入，等這一輪結束（送出鍵回來）；回傳最後一段正文 */
export async function sendTurn(page: Page, text: string, timeout = 4 * 60_000) {
  await page.locator('footer.inputbar textarea').fill(text)
  await page.getByRole('button', { name: '送出' }).click()
  await expect(page.getByRole('button', { name: '停止' })).toBeVisible({ timeout: 10_000 }).catch(() => {})
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout })
  // 這一輪失敗時畫面會顯示「這一輪失敗，狀態已還原：…」；直接把訊息當成測試失敗的原因
  const failed = page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)
  if (await failed.count()) throw new Error(`這一輪失敗：${await failed.first().innerText()}`)
}

/** 把截圖存進 .out/shots，方便回報時附上 */
export async function shot(page: Page, name: string) {
  await page.screenshot({ path: path.join(here, '.out', 'shots', `${name}.png`), fullPage: false })
}
