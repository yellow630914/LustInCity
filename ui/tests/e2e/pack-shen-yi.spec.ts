// packs/ 裡的完整世界：匯入後開關就換世界；開得了局；再打開讀得回這個世界的存檔。
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, expect, tab, sendTurn, useScript, quickSave, leaveGame, loadSave, shot, statusPanel, type Page } from './fixtures'

const FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../packs/shen-yi-18f.json')
const NAME = '沈頤：十八樓的工作室'
const script = { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{"narrativeLine":"在家","characters":[],"facts":[]}'] }
const slot = (page: Page) => page.locator('section .item').filter({ has: page.locator('strong', { hasText: NAME }) })
async function openPacks(page: Page) {
  await page.locator('nav.tools button', { hasText: '世界書' }).or(tab(page, '世界書')).first().click()
  await page.locator('nav.pages button', { hasText: '世界包' }).click()
}
const newGame = (page: Page) => page.getByRole('button', { name: /新遊戲|新的故事|開始新/ }).first().click()

test('匯入、開局、關掉換回原本的世界、再打開', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, script)
  await page.goto('/')
  await openPacks(page)
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '匯入世界書或世界包' }).click()
  await (await chooser).setFiles(FILE)
  await expect(page.getByText(/已匯入「沈頤/)).toBeVisible()
  await expect(page.getByText(/個問題/)).toHaveCount(0)
  await expect(slot(page)).toContainText('7 個角色')
  await shot(page, `shenyi-pack-${proj}`)

  await newGame(page)
  await expect(page.getByLabel('名字', { exact: true })).toHaveValue('沈頤')
  await expect(page.getByTestId('scenario')).toHaveCount(3)
  await page.getByTestId('scenario').filter({ hasText: '搬進四季的第一晚' }).click()
  await shot(page, `shenyi-new-${proj}`)
  await page.getByText('開局後直接寫出第一段').click()
  await page.getByRole('button', { name: '開始', exact: true }).click()
  await sendTurn(page, '看看四周')
  await shot(page, `shenyi-game-${proj}`)
  await quickSave(page)
  await leaveGame(page)

  await openPacks(page)
  await slot(page).locator('input[type=checkbox]').uncheck()
  await newGame(page)
  await expect(page.getByLabel('名字', { exact: true })).toHaveValue('林夏')
  await page.getByRole('button', { name: '取消', exact: true }).click()
  // 再打開，讀回這個世界的存檔：地點與工作都在
  await openPacks(page)
  await slot(page).locator('input[type=checkbox]').check()
  await page.locator('button.brand').click()
  await loadSave(page)
  await sendTurn(page, '看看四周')
  await expect(statusPanel(page)).toContainText('2316 墨小凝的套房')
})
