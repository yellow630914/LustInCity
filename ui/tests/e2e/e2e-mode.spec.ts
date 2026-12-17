// M1-e2e-mode-ui 的驗收：劇本模式（假 AI）、沒有劇本時照舊、真 AI + 測試模組。
import { test, expect, startGame, sendTurn, useScript, useFixtures, saveAndReload, scriptCalls, statusPanel, statusTab, shot } from './fixtures'

const story = (page: import('@playwright/test').Page) => page.locator('main.story')

test('劇本模式：正文依劇本、存讀檔後劇本接著走、三個任務都有被呼叫', async ({ page }) => {
  await useScript(page, { narration: ['測試正文一。', '測試正文二。'] })
  await startGame(page)
  // 真的 body 模組的精力是 75（「角色狀態」頁）；測試模組自己的精力 80 在沒有分類的「其他」頁（群組 energy）
  await expect(statusPanel(page)).toContainText('身體')
  await statusTab(page, '其他')
  await expect(statusPanel(page).locator('[data-testid="status-group"][data-id="energy"]')).toContainText('80')
  await shot(page, `e2e-mode-game-${test.info().project.name}`)

  await sendTurn(page, '看看四周')
  await expect(story(page)).toContainText('測試正文一。')
  await sendTurn(page, '再看一次')
  await expect(story(page)).toContainText('測試正文二。')
  await sendTurn(page, '第三次')
  await expect(story(page).getByText('測試正文二。')).toHaveCount(2)

  await saveAndReload(page)
  await sendTurn(page, '讀檔後再一輪')
  await expect(story(page).getByText('測試正文二。')).toHaveCount(3)
  expect(await scriptCalls(page)).toEqual(expect.arrayContaining(['intent', 'narration', 'extraction']))
})

test('沒有 __LIC_E2E__：照舊要求設定 AI，沒有測試模組', async ({ page }) => {
  await page.goto('/')
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
  await expect(page.getByLabel('開局後直接寫出第一段')).toBeDisabled()
  await page.getByRole('button', { name: '開始' }).click()
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
  // 真的 body 模組也有「身體」群組，所以改看測試模組的群組（id 以 test. 開頭）有沒有出現
  await expect(statusPanel(page).locator('[data-testid="status-group"][data-id^="test."]')).toHaveCount(0)
  await page.locator('footer.inputbar textarea').fill('看看四周')
  await page.getByRole('button', { name: '送出' }).click()
  await expect(page.getByText('還沒設定 AI 服務')).toBeVisible()
})

test('真 AI + 測試模組：狀態欄有身體，送一輪有正文 @ai', async ({ page }) => {
  await useFixtures(page)
  await startGame(page)
  await expect(statusPanel(page)).toContainText('身體')
  await sendTurn(page, '看看四周')
  await expect(story(page).locator('.body p').first()).toBeVisible()
})
