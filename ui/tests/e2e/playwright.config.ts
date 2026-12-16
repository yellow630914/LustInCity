// 白箱測試（UI 端）：用 Playwright 開瀏覽器實際操作遊戲畫面。
// 跑法（在 ui/ 下）：npm run e2e（全部）、npm run e2e:ui（不需要 AI 的部分）。
// 接真 AI 的測試標 @ai，金鑰來源見 fixtures.ts；沒有金鑰時這些測試會略過。
import { defineConfig, devices } from '@playwright/test'

const PORT = Number(process.env.LIC_E2E_PORT ?? 5199)
const proxy = process.env.HTTPS_PROXY || process.env.https_proxy
// 瀏覽器一律經過代理（直連 AI 服務在雲端容器裡會失敗，即使它列在 NO_PROXY）；只有本機的 dev server 不經代理
const bypass = 'localhost,127.0.0.1'

export default defineConfig({
  testDir: '.',
  outputDir: './.out/results',
  // 真 AI 一輪可能要一兩分鐘
  timeout: 5 * 60_000,
  expect: { timeout: 8_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { outputFolder: './.out/report', open: 'never' }]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'off',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    screenshot: 'only-on-failure',
    video: 'off',
    locale: 'zh-TW',
    // 瀏覽器直接呼叫 AI 服務；雲端容器要經過代理（CA 已經裝進瀏覽器的 NSS），本機 dev server 不經代理
    launchOptions: proxy ? { proxy: { server: proxy, bypass } } : {},
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 860 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, grepInvert: /@ai/ },
  ],
  webServer: process.env.LIC_E2E_NO_SERVER ? undefined : {
    command: `npm run dev -- --port ${PORT} --strictPort`,
    cwd: '../..',
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
})
