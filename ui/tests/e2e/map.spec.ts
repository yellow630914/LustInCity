// M4-map-ui 的驗收：地圖對話框、點地圖前往（安靜的一輪）、設定「移動時寫抵達描寫」、層級剖面（劇本模式）。
// 灰掉的理由（門禁、營業時段）要有真的模組才做得到：留給 M4-stage-ui。
import { test, expect, startGame, useScript, statusPanel, shot } from './fixtures'
import type { Page } from '@playwright/test'

const NONE = '{"commands":[]}'
const dlg = (page: Page) => page.locator('dialog')
const node = (page: Page, id: string) => dlg(page).locator(`[data-testid="map-node"][data-id="${id}"]`)
/** AI 被呼叫的任務順序（一次都沒呼叫時是空的） */
const scriptCalls = (page: Page) => page.evaluate(() => window.__LIC_E2E__!.calls?.map((c) => c.task) ?? [])
const lines = (page: Page) => page.getByTestId('change-line')

async function openMap(page: Page) {
  await page.getByTestId('map-open').click()
  await expect(dlg(page).getByTestId('map')).toBeVisible()
}
/** 把收著的下層全部展開（世界包有層級時，地點可能收在上層底下） */
async function expandAll(page: Page) {
  const folds = dlg(page).locator('[data-testid="map-fold"][aria-expanded="false"]')
  for (let i = 0; i < 20 && (await folds.count()); i++) await folds.first().click()
}
/** 點「前往」並等這一輪結束 */
async function travelTo(page: Page, id: string) {
  await expandAll(page)
  await node(page, id).getByTestId('map-go').first().click()
  await expect(dlg(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)).toHaveCount(0)
}
const when = (page: Page) => statusPanel(page).locator('.when').innerText()

test('A 打開地圖：地點、分鐘、你在這裡', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: ['不該被用到。'], extraction: ['{}'] })
  await startGame(page)
  await openMap(page)
  await expandAll(page)
  await expect(node(page, 'old_compound')).toContainText('老小區合租房')
  await expect(node(page, 'old_compound').getByTestId('map-here')).toHaveText('你在這裡')
  await expect(node(page, 'old_compound').getByTestId('map-go')).toHaveCount(0)
  const lobby = node(page, 'fsic_1f')
  await expect(lobby).toContainText('大堂')
  await expect(lobby.getByTestId('map-route').first()).toHaveText(/\d+ 分/)
  await expect(lobby.getByTestId('map-go').first()).toBeEnabled()
  // 頂層：目前地點第一，其餘依路程由近到遠
  const mins = await dlg(page).getByTestId('map').locator('> [data-testid="map-node"] > .main [data-testid="map-route"]').allInnerTexts()
  const nums = mins.map((t) => Number(/(\d+) 分/.exec(t)![1]))
  expect(nums).toEqual([...nums].sort((a, b) => a - b))
  await shot(page, `map-open-${proj}`)
  // 狀態欄的地點行也能打開
  await dlg(page).getByRole('button', { name: '關閉' }).click()
  await expect(dlg(page)).toHaveCount(0)
  await statusPanel(page).getByTestId('where-map').evaluate((el) => (el as HTMLElement).click())
  await expect(dlg(page).getByTestId('map')).toBeVisible()
})

test('B 點前往：安靜的一輪（不呼叫 AI）、重生成', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, { intent: [NONE], narration: ['這是真正的正文。'], extraction: ['{}'] })
  await startGame(page)
  const t0 = await when(page)
  await openMap(page)
  await travelTo(page, 'fsic_1f')
  expect(await scriptCalls(page)).toEqual([])
  const quiet = page.locator('article.entry[data-quiet="1"]')
  await expect(quiet).toHaveCount(1)
  await expect(quiet).toContainText('來到')
  await expect(quiet).toContainText(/\d+ 分鐘/)
  await expect(quiet).not.toContainText('真正的正文')
  await expect(quiet.locator('.input')).toHaveText('前往四季國際中心 1F 大堂')
  await expect(statusPanel(page).locator('.where')).toContainText('大堂')
  expect(await when(page)).not.toBe(t0)
  await shot(page, `map-travel-quiet-${proj}`)
  // 檢視：安靜的一輪沒有正文的 prompt
  await page.getByRole('button', { name: '檢視', exact: true }).click()
  await expect(dlg(page).getByTestId('quiet-note')).toBeVisible()
  await dlg(page).getByRole('button', { name: '關閉' }).click()
  // 玩家按的移動不是 AI 提出的變化，和地點動作按鈕一樣不能用變化清單撤銷（引擎規則）
  const line = lines(page).filter({ hasText: /來到/ })
  await expect(line).toHaveCount(1)
  await expect(line.getByRole('button', { name: '撤銷', exact: true })).toHaveCount(0)
  // 重生成：寫出真正的正文（不再是系統紀錄），地點與時間不變
  await page.getByRole('button', { name: '重生成' }).click()
  await expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  expect(await scriptCalls(page)).toContain('narration')
  await expect(page.locator('article.entry[data-quiet="1"]')).toHaveCount(0)
  await expect(page.locator('article.entry').last()).toContainText('真正的正文')
  await expect(statusPanel(page).locator('.where')).toContainText('大堂')
})

test('C 設定「移動時寫抵達描寫」後前往：寫出正文', async ({ page }) => {
  await useScript(page, { intent: [NONE], narration: ['你推開旋轉門，大堂的冷氣撲面而來。'], extraction: ['{}'] })
  await startGame(page)
  await page.getByRole('button', { name: '設定', exact: true }).click()
  await dlg(page).locator('nav.pages button', { hasText: '顯示' }).click()
  const box = dlg(page).getByTestId('travel-narration')
  await expect(box).not.toBeChecked()
  await box.check()
  await dlg(page).getByRole('button', { name: '關閉' }).click()
  await openMap(page)
  await travelTo(page, 'fsic_1f')
  expect(await scriptCalls(page)).toEqual(['narration', 'extraction'])
  await expect(page.locator('article.entry[data-quiet="1"]')).toHaveCount(0)
  await expect(page.locator('article.entry').last()).toContainText('旋轉門')
  await expect(statusPanel(page).locator('.where')).toContainText('大堂')
})

// 世界包的層級（parentId、level）與標籤：用玩家匯入的世界包湊一棟樓，不寫死四季國際中心
const TOWER = {
  format: 'lustincity.worldpack', version: 1, kind: 'addon',
  meta: { id: 'tower-test', name: '測試塔', city: '', era: '', description: '' },
  setting: '', lore: [], characters: [],
  locations: [
    { id: 't_tower', name: '測試塔', description: '一棟塔。', tags: ['building'], links: [{ to: 'old_compound', minutes: 30, via: '地鐵' }] },
    { id: 't_hall', name: '塔的門廳', description: '', parentId: 't_tower', tags: ['public'], links: [{ to: 't_tower', minutes: 2 }] },
    { id: 't_f23', name: '二十三樓住戶', description: '', parentId: 't_tower', level: 23, links: [{ to: 't_hall', minutes: 3, via: '電梯' }] },
    { id: 't_f1', name: '一樓咖啡', description: '', parentId: 't_tower', level: 1, tags: ['餐廳'], links: [{ to: 't_hall', minutes: 1 }] },
    { id: 't_b1', name: '地下停車場', description: '', parentId: 't_tower', level: -1, links: [{ to: 't_hall', minutes: 2, via: '電梯' }] },
  ],
}

test('D 層級剖面：由高到低疊樓層、沒有樓層的在前、標籤與分鐘', async ({ page }) => {
  const proj = test.info().project.name
  await page.addInitScript((pack) => {
    if (!localStorage.getItem('lustincity.worlds')) localStorage.setItem('lustincity.worlds', JSON.stringify({ enabled: {}, userPacks: [pack], order: [] }))
  }, TOWER)
  await useScript(page, { intent: [NONE], narration: ['x'], extraction: ['{}'] })
  await startGame(page)
  await openMap(page)
  await expect(node(page, 't_tower')).toBeVisible()
  // 下層預設收著，點開才看得到
  await expect(node(page, 't_f23')).toHaveCount(0)
  await node(page, 't_tower').getByTestId('map-fold').first().click()
  const ids = await node(page, 't_tower').getByTestId('map-kids').first().locator('> [data-testid="map-node"], > [data-testid="map-level"]').evaluateAll((els) =>
    els.map((e) => e.getAttribute('data-id') ?? (e as HTMLElement).innerText.trim()))
  expect(ids).toEqual(['t_hall', '23F', 't_f23', '1F', 't_f1', 'B1', 't_b1'])
  await expect(node(page, 't_f1')).toContainText('#餐廳')
  await expect(node(page, 't_f23').getByTestId('map-route').first()).toHaveText(/\d+ 分/)
  await shot(page, `map-levels-${proj}`)
  // 點下層的單位前往
  await travelTo(page, 't_f1')
  await expect(statusPanel(page).locator('.where')).toContainText('一樓咖啡')
  // 再開地圖：目前地點的上層預設展開
  await openMap(page)
  await expect(node(page, 't_f1').getByTestId('map-here')).toBeVisible()
})
