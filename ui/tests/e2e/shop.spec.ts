// M6-ui 的驗收：實體店買東西、手機的網購、商圈的「在這裡購物」。劇本模式、真模組（fixtures: false）、魔都迷途的世界。
import { test, expect, startGame, sendTurn, useScript, statusPanel, statusTab, actionBar, openApp, devicePage, closePanel, shot } from './fixtures'
import type { Page } from '@playwright/test'

const NONE = '{"commands":[]}'
const WAIT = '{"commands":[{"type":"wait","params":{"minutes":1500}}]}'
const dlg = (page: Page) => page.locator('dialog')
const click = (loc: ReturnType<Page['locator']>) => loc.evaluate((el) => (el as HTMLElement).click())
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
/** 狀態欄「角色狀態」頁的經濟群組 */
const economyText = async (page: Page) => {
  await statusTab(page, '角色狀態')
  return statusPanel(page).locator('[data-testid="status-group"][data-id="economy"]').textContent()
}
/** 切到某一頁，打開那一頁第 n 個面板入口（群組標題或面板按鈕）的對話框 */
async function openEntry(page: Page, tab: string, title: string) {
  await statusTab(page, tab)
  const open = statusPanel(page).locator('[data-testid="status-group-open"], [data-testid="status-panel-open"]').filter({ hasText: title })
  await click(open.first())
  await expect(dlg(page).getByTestId('panel-section').first()).toBeVisible()
}
const closeDlg = async (page: Page) => {
  await dlg(page).getByRole('button', { name: '關閉' }).click()
  await expect(dlg(page)).toHaveCount(0)
}

test('實體店：B1 便利店買飯糰，錢減少、物品有飯糰', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: ['{}'] }, 1, { fixtures: false })
  await startGame(page)
  await goTo(page, 'fsic_b1_cvs')

  const before = await economyText(page)
  await openEntry(page, '購物', '這裡的店')
  const row = dlg(page).getByTestId('panel-row').filter({ hasText: '便利店飯糰' })
  await expect(row).toHaveCount(1)
  await shot(page, `shop-here-${proj}`)
  await row.getByTestId('panel-button').filter({ hasText: '買' }).click()
  await closeDlg(page)
  await page.getByRole('button', { name: '送出' }).click()
  await done(page)

  const after = await economyText(page)
  expect(after).not.toBe(before)
  await openEntry(page, '物品', '物品')
  await expect(dlg(page)).toContainText('飯糰')
})

test('手機「網購」下單 → 配送中；等一天後在老小區的待收包裹', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [WAIT, NONE], narration: ['（正文）'], extraction: ['{}'] }, 1, { fixtures: false })
  await startGame(page)

  await openApp(page, 'shop.online')
  const btn = devicePage(page).getByTestId('panel-button').filter({ hasText: '下單' }).first()
  await shot(page, `shop-online-${proj}`)
  await click(btn)
  // 衣物先問顏色或細節：不填直接確定
  await devicePage(page).getByTestId('panel-ask').getByRole('button', { name: '確定' }).click()
  await expect(page.getByTestId('device-staged')).toContainText('已排 1 件')
  await closePanel(page)
  // 小標籤帶商品名稱（AI-98），太長時截斷、不撐破畫面
  const chip = page.getByTestId('staged-command')
  await expect(chip).toContainText(/下單：.+/)
  const box = (await chip.boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  await page.getByRole('button', { name: '送出' }).click()
  await done(page)
  await openApp(page, 'shop.online')
  await expect(devicePage(page)).toContainText('配送中')
  await closePanel(page)

  await sendTurn(page, '睡一覺等包裹')
  await openEntry(page, '物品', '物品')
  await expect(dlg(page)).toContainText('待收包裹')
})

test('手機「網購」搜尋：先列出庫裡的，AI 再補一款，下單', async ({ page }) => {
  const row = { search_wearable: true, name: '朱紅緞面旗袍', price: 188, wear: '洋裝', style: ['優雅'], exposure: 12, formality: 40, description: '緞面，立領盤扣。', variants: ['朱紅', '墨綠滾金邊'] }
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: ['{}'], crowd: [JSON.stringify(row)] }, 1, { fixtures: false })
  await startGame(page)
  await openApp(page, 'shop.online')
  const app = devicePage(page)
  await click(app.getByTestId('panel-button').filter({ hasText: '搜尋' }).first())
  await app.getByTestId('panel-ask').locator('input').fill('紅色 旗袍')
  await app.getByTestId('panel-ask').getByRole('button', { name: '確定' }).click()
  await expect(app).toContainText('「紅色 旗袍」找到')
  await expect(app).toContainText('朱紅緞面旗袍')
  await shot(page, `shop-search-${test.info().project.name}`)
  await click(app.getByTestId('panel-row').filter({ hasText: '朱紅緞面旗袍' }).getByTestId('panel-button'))
  await expect(app.getByTestId('panel-option')).toHaveText(['朱紅', '墨綠滾金邊'])
  await app.getByTestId('panel-ask').scrollIntoViewIfNeeded()
  await shot(page, `shop-detail-${test.info().project.name}`)
  await click(app.getByTestId('panel-option').nth(1))
  await expect(page.getByTestId('device-staged')).toContainText('已排 1 件')
  await page.getByTestId('device-staged').getByRole('button', { name: '已排 1 件' }).click()
  await expect(page.getByTestId('device-staged')).toContainText('下單：朱紅緞面旗袍（墨綠滾金邊）')
})

test('商圈：「在這裡購物」→ 記下兩樣商品、按鈕消失', async ({ page }) => {
  const proj = test.info().project.name
  const STOCK = '{"commands":[{"type":"stock_goods","params":{"name":"珍珠髮夾","price":25,"kind":"其他"}},{"type":"stock_goods","params":{"name":"芋泥奶茶","price":22,"kind":"消耗品"}}]}'
  await useScript(page, { intent: [NONE], narration: ['商圈的騎樓下，飾品攤掛滿了髮夾，奶茶店的招牌寫著第二杯半價。'], extraction: [STOCK, '{}'] }, 1, { fixtures: false })
  await startGame(page)
  await goTo(page, 'shopping_district')

  const here = actionBar(page).getByRole('button', { name: '在這裡購物', exact: true })
  await expect(here).toBeVisible()
  await here.click()
  await done(page)
  await expect(here).toHaveCount(0)
  await openEntry(page, '購物', '這裡的店')
  await expect(dlg(page)).toContainText('珍珠髮夾')
  await expect(dlg(page)).toContainText('芋泥奶茶')
  await shot(page, `shop-district-${proj}`)
})

test('物品面板的「編輯」：改衣物的顏色或細節，立刻生效', async ({ page }) => {
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: [JSON.stringify({ commands: [{ type: 'create_item', params: { name: '細肩帶短裙', kind: '衣物', wear: '洋裝', detail: '霧藍' } }] })] }, 1, { fixtures: false })
  await startGame(page)
  await sendTurn(page, '收下短裙')
  await done(page)
  await openEntry(page, '物品', '物品')
  const row = dlg(page).getByTestId('panel-row').filter({ hasText: '細肩帶短裙' }).first()
  await expect(row).toContainText('霧藍')
  await click(dlg(page).getByTestId('edit-toggle'))
  await click(row.getByTestId('panel-button').filter({ hasText: '改顏色或細節' }))
  await row.getByTestId('panel-ask').locator('input').fill('酒紅滾黑邊')
  await row.getByTestId('panel-ask').getByRole('button', { name: '確定' }).click()
  await expect(row).toContainText('酒紅滾黑邊')
})

test('情趣用品：網購分三種用法；物品頁戴上、開到弱、交出遙控器的按鈕', async ({ page }) => {
  await useScript(page, { intent: [NONE], narration: ['（正文）'], extraction: [JSON.stringify({ commands: [{ type: 'create_item', params: { name: '無線跳蛋', kind: '情趣用品', use: '穿戴', power: '有', wear: '體內' } }] }), '{}'] }, 1, { fixtures: false })
  await startGame(page)
  await openApp(page, 'shop.online')
  for (const use of ['穿戴', '手持', '大件']) await expect(devicePage(page)).toContainText(`深夜選物｜${use}`)
  const box = devicePage(page).getByTestId('panel-row').filter({ hasText: '想找什麼' })
  await click(box.getByTestId('panel-button'))
  await box.getByTestId('panel-ask').locator('input').fill('遙控跳蛋')
  await click(box.getByRole('button', { name: '確定' }))
  const hit = devicePage(page).getByTestId('panel-row').filter({ hasText: '無線遙控跳蛋' }).first()
  await expect(hit).toContainText('深夜選物')
  await shot(page, `search-toys-${test.info().project.name}`)
  await closePanel(page)
  await sendTurn(page, '收下跳蛋')
  await done(page)
  await openEntry(page, '物品', '情趣用品')
  const row = () => dlg(page).getByTestId('panel-row').filter({ hasText: '無線跳蛋' }).first()
  await click(row().getByTestId('panel-button').filter({ hasText: '戴上' }))
  await closeDlg(page)
  await page.getByRole('button', { name: '送出' }).click()
  await done(page)
  await openEntry(page, '物品', '情趣用品')
  await expect(row()).toContainText('戴著')
  await expect(row().getByTestId('panel-button')).toHaveText(['拿下', '使用', '弱', '強', '交出遙控器'])
  await shot(page, `toys-${test.info().project.name}`)
})
