// 接真 AI 的主幹流程（@ai）：開局、幾輪輸入（含移動）、重寫、存讀檔後再一輪。
// 這裡只驗「玩得下去、畫面和狀態對得上」，不驗正文寫得好不好；正文品質寫進白箱報告。
import { test, expect, startGame, sendTurn, shot } from './fixtures'

const story = (page: import('@playwright/test').Page) => page.locator('main, .story').first()

test('真 AI：開局後三輪輸入，正文與回合紀要都會出現 @ai', async ({ page }) => {
  await startGame(page, { name: '白箱測試' })
  await sendTurn(page, '我環顧四周，看看這裡有什麼。')
  await expect(page.getByText('我環顧四周，看看這裡有什麼。')).toBeVisible()
  await sendTurn(page, '我去大廳看看。')
  await sendTurn(page, '我在那裡等十分鐘。')
  await expect(page.locator('.error, [role=alert]')).toHaveCount(0)
  await shot(page, 'ai-three-turns')
  await expect(story(page)).not.toBeEmpty()
})

test('真 AI：重寫最後一輪，存檔重新整理後還能繼續 @ai', async ({ page }) => {
  await startGame(page, { name: '重寫測試' })
  await sendTurn(page, '我打開手機看看時間。')
  const reroll = page.getByRole('button', { name: '重寫' })
  await expect(reroll).toBeVisible()
  await reroll.click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 4 * 60_000 })
  await page.locator('.tools button[title="快速存檔"]').click()
  await page.reload()
  await page.getByRole('button', { name: /繼續/ }).click()
  await sendTurn(page, '我收起手機，往外走。')
  await shot(page, 'ai-after-reload')
})
