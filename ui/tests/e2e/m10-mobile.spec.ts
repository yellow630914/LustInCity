// M10 C 段的手機版小修（用 412px 寬；桌機 project 只改視窗大小）
import { test, expect, startGame, sendTurn, useScript, openApp, devicePage, shot } from './fixtures'
import type { Page } from '@playwright/test'

const script = { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{}'] }
test.use({ viewport: { width: 412, height: 915 }, hasTouch: true })

const longPress = async (page: Page, selector: string) => {
  await page.locator(selector).dispatchEvent('pointerdown', { pointerType: 'touch', bubbles: true })
  await page.waitForTimeout(700)
  await page.locator(selector).dispatchEvent('pointerup', { pointerType: 'touch', bubbles: true })
}

test('側欄「關閉」不被工具列壓到', async ({ page }) => {
  await useScript(page, script)
  await startGame(page)
  await page.locator('.side-toggle').click()
  const close = page.getByRole('button', { name: '收起側欄' })
  await expect(close).toBeInViewport({ ratio: 1 })
  await shot(page, `m10-side-${test.info().project.name}`)
  // 最上面的就是它
  expect(await close.evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) })).toBe(true)
  await close.click()
  await expect(page.locator('aside.side')).toBeHidden()
  // 工具列的同一顆鈕也還收得起來
  await page.locator('.side-toggle').click()
  await page.locator('.side-toggle').click()
  await expect(page.locator('aside.side')).toBeHidden()
})

test('只有圖示的按鈕：長按看名稱，放開不算按', async ({ page }) => {
  await useScript(page, script)
  await startGame(page)
  for (const label of ['紀要', '設定']) {
    const sel = `button[aria-label="${label}"]`
    await longPress(page, sel)
    await expect(page.locator('.toast')).toHaveText(label)
    await page.locator(sel).dispatchEvent('click')
    await expect(page.locator('dialog')).toHaveCount(0)
  }
  // 平常按照常
  await page.locator('button[aria-label="紀要"]').click()
  await expect(page.locator('dialog')).toHaveCount(1)
})

test('聊天時主角的訊息泡泡有七成寬', async ({ page }) => {
  await useScript(page, script)
  await startGame(page)
  await sendTurn(page, '發呆')
  await openApp(page, 'tab:social')
  await devicePage(page).getByTestId('panel-person').filter({ hasText: '周以寧' }).first().click()
  await devicePage(page).getByTestId('device-contact').getByRole('button', { name: '傳訊息' }).click()
  const chat = devicePage(page).getByTestId('device-chat')
  await chat.locator('textarea, input').first().fill('今天下班比較晚，回去的路上順便幫你帶點吃的，想吃什麼先跟我說一聲，免得我買錯了。')
  await chat.getByRole('button', { name: '傳送' }).click()
  const bubble = chat.getByTestId('bubble-me').last()
  await expect(bubble).toBeVisible()
  const ratio = (await bubble.boundingBox())!.width / (await devicePage(page).boundingBox())!.width
  expect(ratio).toBeGreaterThanOrEqual(0.7)
  await shot(page, `m10-chat-${test.info().project.name}`)
})
