// 真的相簿、平台、收費群接上畫面（M9）：拍照、看效果、發文、個人頁、群。假的 AI。
import { test, expect, startGame, sendTurn, openApp, devicePage, shot } from './fixtures'
import type { Page } from '@playwright/test'

const SHOT = '{"text":"靠在窗邊回頭笑","pic":"window","level":2,"camera":4,"why":"光很好"}'
const PREVIEW = '{"level":2,"fit":2,"tags":["窗邊","日常"]}'
const GROUP_1 = ['{"who":"阿凱88","text":"晚安，等好久了"}', '{"who":"nn_77","text":"今天好早"}'].join('\n')
const GROUP_2 = '{"who":"阿凱88","text":"這張可以"}'
const INCOME = JSON.stringify({ narrativeLine: '主角開了一個收費群', commands: [{ type: 'add_income', params: { name: '夜貓群', price: 30, count: 40, every: 'month', dueDay: 20, where: 'Telegram' } }], facts: [] })
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

async function start(page: Page, crowd: string[], extraction = INCOME) {
  await page.addInitScript(([c, e]) => {
    window.__LIC_E2E__ = { replies: { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: [e as string], crowd: c as string[] }, seed: 3 }
  }, [crowd, extraction] as const)
  await startGame(page)
}

const d = (page: Page) => devicePage(page)
const button = (page: Page, name: string | RegExp) => d(page).getByRole('button', { name, exact: typeof name === 'string' })
const nav = (page: Page, id: string) => d(page).locator(`[data-testid="app-nav"][data-page="${id}"]`)
const card = (page: Page) => d(page).getByTestId('card')
const back = (page: Page) => page.getByTestId('device-back')
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)

async function takePhoto(page: Page) {
  await openApp(page, 'photos.album')
  await button(page, '拍一張').click()
  await d(page).getByTestId('app-form').locator('button[type="submit"]').click()
  await back(page).click()
  await expect(card(page)).toHaveCount(1)
  await card(page).first().click()
  await expect(d(page)).toContainText('靠在窗邊回頭笑')
}

test('相簿、看效果、發文、個人頁、收費群走一遍', async ({ page }) => {
  test.setTimeout(180_000)
  const proj = test.info().project.name
  // 出圖：生圖服務換成固定回一張小圖
  await page.addInitScript(() => localStorage.setItem('lustincity.image', JSON.stringify({ service: 'openai', configs: { openai: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'fake', model: 'm', width: 1024, height: 1024, negative: '' } } })))
  await page.route('**/images/generations', (r) => r.fulfill({ json: { data: [{ b64_json: PNG }] }, headers: { 'access-control-allow-origin': '*' } }))
  await start(page, [SHOT, PREVIEW, GROUP_1, GROUP_2])
  await sendTurn(page, '開一個收費群')

  // 相簿
  await takePhoto(page)
  // 自己的照片：內文就是那句描述時只寫一次
  await expect(d(page).getByTestId('pic-cap')).toHaveCount(0)
  await expect(d(page).getByText('靠在窗邊回頭笑', { exact: true })).toHaveCount(1)
  await shot(page, `social-photo-${proj}`)
  const draw = d(page).getByTestId('pic-draw')
  await draw.first().click()
  await expect(d(page).getByTestId('pic').first().locator('img')).toBeVisible()
  await expect(d(page).getByTestId('pic-draw')).toHaveCount(0)
  // 照片頁有「看大圖」
  await expect(d(page).getByTestId('image-trace')).toHaveCount(1)

  // 從相簿發到抖音：先開帳號
  await button(page, '發到抖音').click().catch(async () => {
    // 還沒有帳號時沒有這顆按鈕
    // 抖音一打開就在首頁要動態：先卡住，換頁就停掉，不吃掉劇本裡給別人的回覆
    await page.evaluate(() => (window.__LIC_E2E__!.hold = ['crowd']))
    await openApp(page, 'platform.app:douyin')
    await nav(page, 'me').click()
    await page.evaluate(() => (window.__LIC_E2E__!.hold = []))
    await d(page).locator('[data-key="name"] input').fill('小滿')
    await button(page, '開帳號').click()
    await openApp(page, 'photos.album')
    // 縮圖上沒有「看大圖」：點照片是進照片頁
    await expect(card(page)).toHaveCount(1)
    await expect(d(page).getByTestId('image-trace')).toHaveCount(0)
    await card(page).first().click()
    await button(page, '發到抖音').click()
  })
  await expect(d(page).getByTestId('app-form')).toBeVisible()
  await d(page).locator('[data-key="text"] textarea').fill('今天的窗邊')
  await d(page).getByTestId('form-preview').click()
  await expect(d(page).locator('[data-key="tags"] input')).toHaveValue('窗邊 日常')
  await expect(d(page).getByTestId('gauge')).toBeVisible()
  expect(await noOverflow(page)).toBe(true)
  await shot(page, `social-compose-${proj}`)
  await d(page).getByTestId('app-form').locator('button[type="submit"]').click()
  await button(page, /剛發出去了/).click()
  await expect(d(page)).toContainText('發到抖音了。')
  await shot(page, `social-posted-${proj}`)
  await button(page, '看這一則').click()
  await expect(d(page)).toContainText('今天的窗邊')

  // 個人頁
  await nav(page, 'me').click()
  await expect(d(page)).toContainText('粉絲')
  await expect(card(page)).toHaveCount(1)
  expect(await noOverflow(page)).toBe(true)
  await shot(page, `social-me-${proj}`)

  // 收費群：打字立刻傳出去，回覆隨後出現
  await openApp(page, 'platform.app:telegram')
  await button(page, /夜貓群/).click()
  const input = d(page).locator('.chat textarea, .chat input').first()
  await input.fill('晚安各位')
  await button(page, '傳送').click()
  await expect(d(page)).toContainText('晚安，等好久了')

  // 附件：挑照片傳，傳完回到群
  await button(page, '照片或影片').click()
  await d(page).locator('[data-key="photo"] .opt').nth(1).click()
  await d(page).locator('[data-key="text"] textarea').fill('給你們')
  await shot(page, `social-send-${proj}`)
  await button(page, '傳到「夜貓群」').click()
  await expect(d(page).getByTestId('app-form')).toHaveCount(0)
  await expect(d(page)).toContainText('這張可以')
  await expect(d(page)).toContainText('晚安，等好久了')
  expect(await noOverflow(page)).toBe(true)
  await shot(page, `social-group-${proj}`)
})

test('照片沒看成：詳情頁寫是估的、留原文；再試一次看成了就拿掉', async ({ page }) => {
  const proj = test.info().project.name
  const refusal = '這一張我不方便看。'
  await start(page, [refusal, SHOT])
  await openApp(page, 'photos.album')
  await button(page, '拍一張').click()
  await d(page).getByTestId('app-form').locator('button[type="submit"]').click()
  await back(page).click()
  await card(page).first().click()
  await expect(d(page).getByTestId('crowd-reason')).toHaveText(refusal)
  await expect(d(page)).toContainText('尺度和分數是估的')
  await expect(d(page)).not.toContainText('再打開一次')
  // 回相簿再點開：不自動重看，原因與「再試一次」還在
  await back(page).click()
  await card(page).first().click()
  await expect(d(page).getByTestId('crowd-reason')).toHaveText(refusal)
  await shot(page, `social-guess-${proj}`)
  await d(page).getByTestId('crowd-retry').click()
  await expect(d(page)).toContainText('靠在窗邊回頭笑')
  await expect(d(page)).not.toContainText('尺度和分數是估的')
  await expect(d(page).getByTestId('crowd-reason')).toHaveCount(0)
})

test('沒有設定模型：相簿照拍、描述那裡寫目前連不上', async ({ page }) => {
  const proj = test.info().project.name
  await page.addInitScript(() => (window.__LIC_E2E__ = { fixtures: false }))
  await startGame(page)
  await openApp(page, 'photos.album')
  await button(page, '拍一張').click()
  await d(page).getByTestId('app-form').locator('button[type="submit"]').click()
  await back(page).click()
  await card(page).first().click()
  await expect(d(page)).toContainText('目前連不上')
  await shot(page, `social-offline-${proj}`)
})

test('收費群的回覆沒寫出來：再打開不自動重要，按「再試一次」才要', async ({ page }) => {
  const refusal = '這一段我寫不了。'
  await start(page, [refusal, GROUP_1])
  await sendTurn(page, '開一個收費群')
  await openApp(page, 'platform.app:telegram')
  await button(page, /夜貓群/).click()
  await d(page).locator('.chat input').fill('晚安各位')
  await button(page, '傳送').click()
  await expect(d(page).getByTestId('crowd-reason')).toHaveText(refusal)
  const asked = () => page.evaluate(() => window.__LIC_E2E__!.calls!.filter((c) => c.task === 'crowd').length)
  expect(await asked()).toBe(1)
  await page.getByTestId('device-close').click()
  await expect(page.getByTestId('device')).toHaveCount(0)
  await openApp(page, 'platform.app:telegram')
  await button(page, /夜貓群/).click()
  await expect(d(page).getByTestId('crowd-reason')).toHaveText(refusal)
  expect(await asked()).toBe(1)
  await d(page).getByTestId('crowd-retry').click()
  await expect(d(page)).toContainText('晚安，等好久了')
  await expect(d(page).getByTestId('crowd-fail')).toHaveCount(0)
})

test('本來就沒有留言可看的貼文：照實寫，不載入、不要人、沒有再試一次', async ({ page }) => {
  const proj = test.info().project.name
  await start(page, [SHOT.replace('"level":2', '"level":5')])
  await takePhoto(page)
  await openApp(page, 'platform.store')
  // X 是第一個還沒裝的
  await button(page, '下載').first().click()
  // 首頁要動態先卡住，換頁就停掉
  await page.evaluate(() => (window.__LIC_E2E__!.hold = ['crowd']))
  await openApp(page, 'platform.app:x')
  await nav(page, 'me').click()
  await page.evaluate(() => (window.__LIC_E2E__!.hold = []))
  await d(page).locator('[data-key="name"] input').fill('小滿')
  await button(page, '開帳號').click()
  await openApp(page, 'photos.album')
  await card(page).first().click()
  await button(page, /^發到\s?X$/).click()
  await d(page).locator('[data-key="text"] textarea').fill('今天的窗邊')
  await d(page).getByTestId('app-form').locator('button[type="submit"]').click()
  await button(page, /剛發出去了/).click()
  const asked = () => page.evaluate(() => window.__LIC_E2E__!.calls!.filter((c) => c.task === 'crowd').length)
  const before = await asked()
  await button(page, '看這一則').click()
  await expect(d(page).getByTestId('no-comments')).toHaveText('這則沒有留言可看')
  await expect(d(page).getByTestId('crowd-retry')).toHaveCount(0)
  await expect(d(page).getByTestId('placeholder')).toHaveCount(0)
  expect(await asked()).toBe(before)
  expect(await noOverflow(page)).toBe(true)
  await shot(page, `social-nocomments-${proj}`)
})
