// M4-map-ui 的驗收：地圖對話框、點地圖前往（安靜的一輪）、設定「移動時寫抵達描寫」、層級剖面（劇本模式）。
// 灰掉的理由（門禁、營業時段）要有真的模組才做得到：留給 M4-stage-ui。
import { test, expect, startGame, useScript, statusPanel, shot, openMap, mapSelect, mapGo } from './fixtures'
import type { Page } from '@playwright/test'

const NONE = '{"commands":[]}'
const dlg = (page: Page) => page.locator('dialog')
const node = (page: Page, id: string) => dlg(page).locator(`[data-testid="map-node"][data-id="${id}"]`)
/** AI 被呼叫的任務順序（一次都沒呼叫時是空的） */
const scriptCalls = (page: Page) => page.evaluate(() => window.__LIC_E2E__!.calls?.map((c) => c.task) ?? [])
const lines = (page: Page) => page.getByTestId('change-line')

const layer = (page: Page, name: 'up' | 'same' | 'down') => dlg(page).locator(`[data-testid="map-node"][data-layer="${name}"]`)
const idsOf = (page: Page, name: 'up' | 'same' | 'down') => layer(page, name).evaluateAll((els) => els.map((e) => e.getAttribute('data-id')))
const info = (page: Page) => dlg(page).getByTestId('map-info')
/** 點「前往」並等這一輪結束 */
async function travelTo(page: Page, id: string) {
  await mapGo(page, id)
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
  // 預設選中目前地點：沒有上層的話，上面是城市、同層是所有頂層地點
  await expect(info(page)).toHaveAttribute('data-id', 'old_compound')
  await expect(node(page, 'old_compound')).toContainText('老小區合租房')
  await expect(node(page, 'old_compound')).toContainText('你在這裡')
  await expect(layer(page, 'up')).toHaveCount(1)
  await expect(layer(page, 'up')).toContainText('滬海市')
  await expect(info(page).getByTestId('map-here')).toHaveText('你在這裡')
  await expect(info(page).getByTestId('map-go')).toHaveCount(0)
  const lobby = await mapSelect(page, 'fsic_1f')
  await expect(lobby).toContainText('大堂')
  await expect(lobby.getByTestId('map-route')).toHaveText(/\d+ 分/)
  await expect(lobby.getByTestId('map-go')).toBeEnabled()
  // 目前地點不在畫面裡時可以回來
  await expect(dlg(page).getByTestId('map-home')).toBeVisible()
  await dlg(page).getByTestId('map-home').click()
  await expect(info(page)).toHaveAttribute('data-id', 'old_compound')
  await expect(dlg(page).getByTestId('map-home')).toHaveCount(0)
  // 鍵盤：節點可以聚焦，Enter 選中，焦點還在那個節點上
  await node(page, 'old_compound').focus()
  const top = dlg(page).locator('[data-testid="map-node"][data-layer="same"]:not([data-kids="0"])').first()
  const topId = (await top.getAttribute('data-id'))!
  await top.focus()
  await page.keyboard.press('Enter')
  await expect(info(page)).toHaveAttribute('data-id', topId)
  await expect(node(page, topId)).toBeFocused()
  await expect(layer(page, 'down').first()).toBeVisible()
  // 麵包屑回城市
  await dlg(page).locator('[data-testid="map-crumb"][data-id=""]').click()
  await expect(layer(page, 'up')).toHaveCount(0)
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
  // 玩家按的移動也能在變化清單單獨撤銷（ADR 0070）
  const line = lines(page).filter({ hasText: /來到/ })
  await expect(line).toHaveCount(1)
  await expect(line.getByRole('button', { name: '撤銷', exact: true })).toHaveCount(1)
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
    if (!localStorage.getItem('lustincity.worlds')?.includes(pack.meta.id)) localStorage.setItem('lustincity.worlds', JSON.stringify({ enabled: { 'original-cast': true }, userPacks: [pack], order: [] }))
  }, TOWER)
  await useScript(page, { intent: [NONE], narration: ['x'], extraction: ['{}'] })
  await startGame(page)
  await openMap(page)
  await expect(node(page, 't_tower')).toBeVisible()
  // 只畫三層：沒選到大樓之前看不到樓裡的單位
  await expect(node(page, 't_f23')).toHaveCount(0)
  await node(page, 't_tower').click()
  await expect(layer(page, 'down')).toHaveCount(4)
  expect(await idsOf(page, 'down')).toEqual(['t_hall', 't_f23', 't_f1', 't_b1'])
  await expect(node(page, 't_f23')).toContainText('23F')
  await expect(node(page, 't_f1')).toContainText('1F')
  await expect(node(page, 't_b1')).toContainText('B1')
  await node(page, 't_f1').click()
  await expect(info(page)).toContainText('#餐廳')
  await expect(info(page).getByTestId('map-route')).toHaveText(/\d+ 分/)
  expect(await idsOf(page, 'up')).toEqual(['t_tower'])
  await shot(page, `map-levels-${proj}`)
  // 點下層的單位前往
  await travelTo(page, 't_f1')
  await expect(statusPanel(page).locator('.where')).toContainText('一樓咖啡')
  // 再開地圖：直接選中目前地點，上一層是那棟樓
  await openMap(page)
  await expect(info(page).getByTestId('map-here')).toBeVisible()
  expect(await idsOf(page, 'up')).toEqual(['t_tower'])
})

// 同一層很多：換成好幾排，不重疊、不需要橫向捲動
const CROWD = {
  ...TOWER,
  meta: { id: 'crowd-test', name: '很多房間', city: '', era: '', description: '' },
  locations: [
    TOWER.locations[0],
    ...Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, name: i % 5 ? `${i + 1} 號房` : `第 ${i + 1} 間名字特別特別長的出租套房`, description: '', parentId: 't_tower', links: [{ to: 't_tower', minutes: 1 }] })),
  ],
}

for (const width of [1366, 390, 320]) {
  test(`E 同層 30 個地點（寬 ${width}）：不重疊、不橫向捲動`, async ({ page }) => {
    const proj = test.info().project.name
    test.skip(width === 1366 ? proj !== 'desktop' : proj !== 'mobile')
    await page.setViewportSize({ width, height: width === 1366 ? 860 : 780 })
    await page.addInitScript((pack) => {
      if (!localStorage.getItem('lustincity.worlds')?.includes(pack.meta.id)) localStorage.setItem('lustincity.worlds', JSON.stringify({ enabled: { 'original-cast': true }, userPacks: [pack], order: [] }))
    }, CROWD)
    await useScript(page, { intent: [NONE], narration: ['x'], extraction: ['{}'] })
    await startGame(page)
    await openMap(page)
    await node(page, 't_tower').click()
    await expect(layer(page, 'down')).toHaveCount(30)
    await node(page, 'r7').click()
    await expect(layer(page, 'same')).toHaveCount(30)
    await expect(info(page)).toContainText('8 號房')
    // 版面穩定後（節點有短的位移轉場）量位置
    await page.waitForTimeout(500)
    const boxes = await dlg(page).locator('[data-testid="map-node"] .shape').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as DOMRect))
    const tree = (await dlg(page).locator('.tree').boundingBox())!
    for (const a of boxes) {
      expect(a.left).toBeGreaterThanOrEqual(tree.x - 1)
      expect(a.right).toBeLessThanOrEqual(tree.x + tree.width + 1)
    }
    const hit = boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1))
    expect(hit).toEqual([])
    const scroll = await dlg(page).locator('.body').evaluate((e) => e.scrollWidth - e.clientWidth)
    expect(scroll).toBeLessThanOrEqual(1)
    await shot(page, `map-crowd-${width}`)
    await dlg(page).locator('.body').evaluate((e) => (e.scrollTop = e.scrollHeight))
    await shot(page, `map-crowd-end-${width}`)
  })
}
