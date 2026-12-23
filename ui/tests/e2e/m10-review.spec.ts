// 畫面審查 2026-12-23 中 3、中 4、低 5 的回歸
import { test, expect, startGame, sendTurn, useScript, openApp, quickSave, devicePage, type Page } from './fixtures'

const script = { intent: ['{"commands":[]}'], narration: ['（第一段）', '（第二段）'], extraction: ['{}'] }
const asked = (page: Page) => page.evaluate(() => (window.__LIC_E2E__!.calls ?? []).filter((c) => c.task === 'crowd').length)

test('動態沒寫出來：重新打開不自動再要，原文還在；按「再試一次」才要', async ({ page }) => {
  const refusal = '這一段我寫不了。'
  await page.addInitScript((r) => {
    window.__LIC_E2E__ = { replies: { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{}'], crowd: [r] }, seed: 3 }
  }, refusal)
  await startGame(page)
  await openApp(page, 'platform.app:douyin')
  const reason = devicePage(page).getByTestId('crowd-reason')
  await expect(reason).toHaveText(refusal)
  const before = await asked(page)
  await page.getByTestId('device-close').click()
  await expect(page.getByTestId('device')).toHaveCount(0)
  await openApp(page, 'platform.app:douyin')
  await expect(reason).toHaveText(refusal)
  expect(await asked(page)).toBe(before)
  await devicePage(page).getByTestId('crowd-retry').click()
  await expect.poll(() => asked(page)).toBe(before + 1)
})

test('一輪進行中讀檔：舊的那一輪停下，不寫進讀進來的那一局', async ({ page }) => {
  await useScript(page, script)
  await startGame(page)
  await sendTurn(page, '發呆')
  await quickSave(page)
  await page.evaluate(() => (window.__LIC_E2E__!.hold = ['narration']))
  await page.locator('footer.inputbar textarea').fill('出門走走')
  await page.getByRole('button', { name: '送出' }).click()
  await expect(page.getByRole('button', { name: '停止' })).toBeVisible()
  const bar = page.locator('header.topbar').getByRole('button', { name: '存讀檔', exact: true })
  if (await bar.isVisible()) await bar.click()
  else await page.locator('nav.tools button', { hasText: '存讀檔' }).click()
  await page.locator('dialog nav.tabs button', { hasText: '讀檔' }).click()
  page.on('dialog', (d) => void d.accept())
  await page.locator('dialog li.row', { hasText: '快速存檔' }).first().getByRole('button', { name: '讀取' }).click()
  await page.evaluate(() => (window.__LIC_E2E__!.hold = []))
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible()
  await expect(page.getByRole('button', { name: '停止' })).toHaveCount(0)
  await expect(page.locator('main')).toContainText('（第一段）')
  await expect(page.locator('main')).not.toContainText('出門走走')
  await expect(page.locator('main')).not.toContainText('已停止')
  // 讀進來的那一局照常能玩
  await sendTurn(page, '發呆')
  await expect(page.locator('main')).toContainText('（第二段）')
})

test('倒回後匯入存檔：「切回倒回前」不留著', async ({ page }) => {
  await useScript(page, script)
  await startGame(page)
  await sendTurn(page, '發呆')
  await quickSave(page)
  await page.getByTestId('rewind').click()
  await expect(page.getByTestId('unrewind')).toBeVisible()
  const bar = page.locator('header.topbar').getByRole('button', { name: '存讀檔', exact: true })
  const open = async () => {
    if (await bar.isVisible()) await bar.click()
    else await page.locator('nav.tools button', { hasText: '存讀檔' }).click()
  }
  await open()
  const dlg = page.locator('dialog')
  const download = page.waitForEvent('download')
  await dlg.locator('li.row', { hasText: '快速存檔' }).first().getByRole('button', { name: /匯出/ }).click()
  const file = await (await download).path()
  const chooser = page.waitForEvent('filechooser')
  await dlg.getByRole('button', { name: '匯入存檔' }).click()
  await (await chooser).setFiles(file)
  await expect(page.locator('main')).toContainText('（第一段）')
  await expect(page.getByTestId('unrewind')).toHaveCount(0)
})
