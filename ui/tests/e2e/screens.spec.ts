// 不需要 AI 的畫面流程：首頁、頁籤、開局、存讀檔、離開與繼續。
import { test, expect, tab, startGame, shot } from './fixtures'

test('首頁：沒有存檔時不能繼續；世界書、提示詞、新遊戲都打得開，頂部頁籤切得過去', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '魔都迷途' })).toBeVisible()
  await expect(page.getByRole('button', { name: /繼續遊戲/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '讀取存檔' })).toBeDisabled()
  await page.locator('nav.tools button', { hasText: '世界書' }).click()
  await expect(tab(page, '世界書')).toHaveClass(/active/)
  await expect(tab(page, '遊戲')).toBeDisabled()
  await tab(page, '提示詞').click()
  await expect(tab(page, '提示詞')).toHaveClass(/active/)
  await tab(page, '新遊戲').click()
  await expect(page.getByLabel('名字', { exact: true })).toBeVisible()
  await page.locator('header.topbar button.brand').click()
  await expect(page.getByRole('heading', { name: '魔都迷途' })).toBeVisible()
})

test('開局：沒填名字會擋下；填了進入遊戲畫面', async ({ page }) => {
  await page.goto('/')
  await page.locator('nav.menu button', { hasText: '新遊戲' }).click()
  await page.getByLabel('名字', { exact: true }).fill('')
  await page.getByRole('button', { name: '開始' }).click()
  await expect(page.getByText('請填主角的名字')).toBeVisible()
  await page.getByLabel('名字', { exact: true }).fill('測試員')
  await page.getByRole('button', { name: '開始' }).click()
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
  await expect(tab(page, '遊戲')).toHaveClass(/active/)
  await shot(page, `game-${test.info().project.name}`)
})

test('存讀檔：快速存檔後離開，重新整理再從首頁繼續', async ({ page }) => {
  await startGame(page, { name: '存檔測試' })
  await page.getByRole('button', { name: '快速存檔', exact: true }).click()
  await page.getByRole('button', { name: '離開', exact: true }).click()
  await page.reload()
  const cont = page.getByRole('button', { name: /繼續遊戲/ })
  await expect(cont).toBeVisible()
  await cont.click()
  await expect(page.locator('footer.inputbar textarea')).toBeVisible()
})
