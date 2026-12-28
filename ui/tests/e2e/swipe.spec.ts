// M1-swipe-ui 的驗收：重生成、重新判定、版本切換（劇本模式）。
import { test, expect, startGame, sendTurn, useScript, useFixtures, saveAndReload, statusPanel, shot, type Script } from './fixtures'
import type { Page } from '@playwright/test'

const script: Script = {
  intent: [
    '{"commands":[{"type":"wait","params":{"minutes":30,"activity":"等人"}}]}',
    '{"commands":[{"type":"wait","params":{"minutes":90,"activity":"等人"}}]}',
  ],
  narration: ['版本一：你等了一會兒。', '版本二：你等了一會兒，換個說法。', '版本三：你等了很久。'],
  extraction: ['{}'],
}
const story = (page: Page) => page.locator('main.story')
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const idle = (page: Page) => expect(btn(page, '送出')).toBeVisible({ timeout: 15_000 })
const ver = (page: Page) => page.getByTestId('version-switch')
const time = (page: Page, t: string) => expect(statusPanel(page)).toContainText(`2025 年 9 月 1 日（週一）${t}`)

test('Swipe：重生成、重新判定、切換版本、存讀檔與重新整理', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, script)
  await startGame(page)
  await expect(btn(page, '重生成')).toHaveCount(0)
  await expect(btn(page, '重新判定')).toHaveCount(0)

  await sendTurn(page, '等一下')
  await expect(story(page)).toContainText('版本一：你等了一會兒。')
  await time(page, '09:30')
  await expect(btn(page, '重生成')).toBeEnabled()
  await expect(btn(page, '重新判定')).toBeEnabled()
  await expect(ver(page)).toHaveCount(0)

  await btn(page, '重生成').click()
  await idle(page)
  await expect(story(page)).toContainText('版本二：你等了一會兒，換個說法。')
  await expect(story(page)).not.toContainText('版本一')
  await time(page, '09:30')
  await expect(ver(page)).toContainText('2/2')
  await expect(page.getByTestId('version-next')).toBeDisabled()
  await shot(page, `swipe-3-${proj}`)

  // 重生成不跑意圖解析：「檢視」的意圖解析頁籤是灰的
  await btn(page, '檢視').click()
  await expect(page.locator('dialog').getByRole('button', { name: '意圖解析' })).toBeDisabled()
  await expect(page.locator('dialog').getByRole('button', { name: '敘事正文' })).toBeEnabled()
  await page.locator('dialog').getByRole('button', { name: '關閉' }).click()

  await page.getByTestId('version-prev').click()
  await expect(story(page)).toContainText('版本一：你等了一會兒。')
  await expect(ver(page)).toContainText('1/2')
  await time(page, '09:30')

  await btn(page, '重新判定').click()
  await idle(page)
  await expect(story(page)).toContainText('版本三：你等了很久。')
  await expect(story(page)).not.toContainText('版本一')
  await time(page, '10:30')
  await expect(ver(page)).toContainText('3/3')
  await shot(page, `swipe-5-${proj}`)

  await page.getByTestId('version-prev').click()
  await page.getByTestId('version-prev').click()
  await expect(story(page)).toContainText('版本一：你等了一會兒。')
  await expect(ver(page)).toContainText('1/3')
  await expect(page.getByTestId('version-prev')).toBeDisabled()
  await time(page, '09:30')
  await page.getByTestId('version-next').click()
  await expect(story(page)).toContainText('版本二：你等了一會兒，換個說法。')
  await expect(ver(page)).toContainText('2/3')
  await time(page, '09:30')

  await saveAndReload(page)
  await expect(story(page)).toContainText('版本二：你等了一會兒，換個說法。')
  await expect(ver(page)).toContainText('2/3')
  await page.getByTestId('version-next').click()
  await expect(story(page)).toContainText('版本三：你等了很久。')
  await expect(ver(page)).toContainText('3/3')
  await time(page, '10:30')
  await shot(page, `swipe-7-${proj}`)

  await sendTurn(page, '再等')
  await expect(story(page).getByText('版本三：你等了很久。')).toHaveCount(2)
  await time(page, '12:00')
  await expect(btn(page, '重生成')).toHaveCount(1)
  await expect(btn(page, '重新判定')).toHaveCount(1)
  await expect(ver(page)).toHaveCount(0)
  // 按鈕在第二段
  await expect(page.locator('article.entry').nth(0).getByRole('button', { name: '重生成' })).toHaveCount(0)
  await expect(page.locator('article.entry').nth(1).getByRole('button', { name: '重生成' })).toHaveCount(1)

  await page.reload()
  await page.getByRole('button', { name: /繼續遊戲/ }).click()
  await expect(page.locator('article.entry')).toHaveCount(2)
  await expect(story(page).getByText('版本三：你等了很久。')).toHaveCount(2)
  await expect(page.locator('article.entry').nth(1).getByRole('button', { name: '重生成' })).toBeEnabled()
  await expect(page.locator('article.entry').nth(1).getByRole('button', { name: '重新判定' })).toBeEnabled()
})

test('真 AI：重生成、重新判定、切回第一版 @ai', async ({ page }) => {
  await useFixtures(page)
  await startGame(page)
  await sendTurn(page, '我在大廳等了半小時')
  const t0 = await statusPanel(page).locator('.when').textContent()
  const first = await story(page).locator('.body').last().innerText()
  await btn(page, '重生成').click()
  await expect(btn(page, '送出')).toBeVisible({ timeout: 4 * 60_000 })
  // 重生成不改判定（INV-14），但萃取照新的正文推進時間（scene.time，ADR 0012、0018）：新正文寫的結束時刻不同時，
  // 時間會不同（M2 白箱第三次：之前的 09:30→09:37 是新正文多寫了幾分鐘，不是程式錯）。這裡只要求時間有值；切回第一版時要完全還原
  expect(await statusPanel(page).locator('.when').textContent()).toBeTruthy()
  await shot(page, 'ai-swipe-regenerate')
  await btn(page, '重新判定').click()
  await expect(btn(page, '送出')).toBeVisible({ timeout: 4 * 60_000 })
  await expect(page.getByTestId('version-switch')).toContainText('/3')
  await page.getByTestId('version-prev').click()
  await page.getByTestId('version-prev').click()
  expect(await story(page).locator('.body').last().innerText()).toBe(first)
  expect(await statusPanel(page).locator('.when').textContent()).toBe(t0)
  await saveAndReload(page)
  await expect(page.getByTestId('version-switch')).toContainText('1/3')
})
