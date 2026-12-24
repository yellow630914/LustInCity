// 刺青與紋身（07 章 §2.8）：到刺青店挑圖案、刺上去；身上的面板只能看；畫的紋身可以清空。
import { test, expect, startGame, useScript, statusPanel, statusTab, shot } from './fixtures'
import type { Page } from '@playwright/test'

const NONE = '{"commands":[]}'
const dlg = (page: Page) => page.locator('dialog')
const done = async (page: Page) => {
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)).toHaveCount(0)
}
async function goTo(page: Page, id: string) {
  await page.getByTestId('map-open').click()
  const folds = dlg(page).locator('[data-testid="map-fold"][aria-expanded="false"]')
  for (let i = 0; i < 30 && (await folds.count()); i++) await folds.first().click()
  await dlg(page).locator(`[data-testid="map-node"][data-id="${id}"]`).getByTestId('map-go').first().click()
  await expect(dlg(page)).toHaveCount(0)
  await done(page)
}
async function open(page: Page, title: string) {
  await statusTab(page, '角色狀態')
  const entry = statusPanel(page).locator('[data-testid="status-group-open"], [data-testid="status-panel-open"]').filter({ hasText: title })
  await entry.first().evaluate((el) => (el as HTMLElement).click())
  await expect(dlg(page).getByTestId('panel-section').first()).toBeVisible()
}
const close = async (page: Page) => {
  await dlg(page).getByRole('button', { name: '關閉' }).click()
  await expect(dlg(page)).toHaveCount(0)
}

test('刺青店：挑圖案、選位置、刺上去；刺青只能看，紋身可以清空', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: ['{}'] }, 1, { fixtures: false })
  await startGame(page)
  await goTo(page, 'shopping_district')
  await goTo(page, 'tattoo_studio')

  for (const [design, button, spot] of [['細線小玫瑰', '刺', '腳踝'], ['貓掌印', '畫紋身', '手背']] as const) {
    await open(page, '刺青店')
    const section = dlg(page).getByTestId('panel-section').filter({ hasText: '日常' }).last()
    const row = dlg(page).getByTestId('panel-row').filter({ hasText: design }).first()
    if (!(await row.isVisible())) await section.locator('button, summary').first().click()
    await row.getByTestId('panel-button').filter({ hasText: new RegExp(`^\\s*${button}`) }).first().click()
    await shot(page, `tattoo-studio-${button}-${proj}`)
    await dlg(page).getByTestId('panel-option').filter({ hasText: new RegExp(`^${spot}$`) }).click()
    await close(page)
    await page.getByRole('button', { name: '送出' }).click()
    await done(page)
  }

  await open(page, '刺青與紋身')
  const ink = dlg(page).getByTestId('panel-row').filter({ hasText: '細線小玫瑰' })
  await expect(ink).toHaveCount(1)
  await expect(ink.getByTestId('panel-button')).toHaveCount(0)
  await shot(page, `tattoo-body-${proj}`)
  await dlg(page).getByRole('button', { name: '編輯' }).click()
  await expect(ink.getByTestId('panel-button')).toHaveCount(0)
  await dlg(page).getByTestId('panel-row').filter({ hasText: '貓掌印' }).getByTestId('panel-button').click()
  await expect(dlg(page).getByTestId('panel-row').filter({ hasText: '貓掌印' })).toHaveCount(0)
})
