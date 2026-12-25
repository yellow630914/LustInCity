// 世界書的「商品」頁（ADR 0072）：件數、查看與篩選、新增修改刪除還原、進遊戲、匯出匯入、舊資料、存不下。
import fs from 'node:fs'
import { test, expect, tab, startGame, sendTurn, useScript, shot, statusPanel, statusTab, quickSave, type Page } from './fixtures'

const isMobile = () => test.info().project.name === 'mobile'
async function openWorld(page: Page, pageName: '世界包' | '商品' | '條目') {
  await page.locator('nav.tools button', { hasText: '世界書' }).or(tab(page, '世界書')).first().click()
  await page.locator('nav.pages button', { hasText: pageName }).click()
}
const pack = (page: Page, name: string) => page.locator('section .item').filter({ has: page.locator('strong', { hasText: name }) }).locator('.muted.small')
const mine = (page: Page) => pack(page, '玩家修改')
const rows = (page: Page) => page.getByTestId('goods-row')
/** 名稱完全相同的那一列 */
const row = (page: Page, name: string) => rows(page).filter({ has: page.getByText(name, { exact: true }) })
const form = (page: Page) => page.getByTestId('goods-form')
const field = (page: Page, id: string) => page.getByTestId(`goods-field-${id}`).locator('input, textarea, select').first()
const count = (page: Page) => page.getByTestId('goods-count')
const tabOf = (page: Page, id: string) => page.getByTestId(`goods-tab-${id}`)
const number = async (page: Page) => Number((await count(page).textContent())!.replace(/[^0-9]/g, ''))
const search = (page: Page, q: string) => page.getByTestId('goods-search').fill(q)
const pickRow = async (page: Page, name: string) => {
  await search(page, name)
  await row(page, name).first().click()
  await expect(form(page)).toBeVisible()
}
/** 世界包頁每一段都不是「0 …」 */
async function noZero(page: Page) {
  for (const line of await page.locator('section .item .muted.small').allTextContents())
    for (const part of line.split(' · ')) expect(part.trim()).not.toMatch(/^(刪掉 )?0 /)
}
/** 手機：不左右捲 */
async function noSideScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
}

test('世界包頁的件數；商品頁分批畫、搜尋、篩選', async ({ page }) => {
  const proj = test.info().project.name
  await page.goto('/')
  await openWorld(page, '世界包')
  await expect(pack(page, '服裝庫')).toHaveText('1,035 件衣物')
  await expect(pack(page, '刺青與紋身')).toHaveText('1 個地點 · 22 件用品 · 76 款刺青')
  await expect(mine(page)).toHaveText('還沒有修改')
  await noZero(page)
  await shot(page, `goods-packs-${proj}`)

  await openWorld(page, '商品')
  await expect(tabOf(page, 'shop.catalog')).toHaveText('衣物 1,035')
  await expect(count(page)).toHaveText('符合的 1,035 件衣物')
  await expect(rows(page)).toHaveCount(100)
  await rows(page).last().scrollIntoViewIfNeeded()
  await page.locator('.goods ul').evaluate((el) => (el.scrollTop = el.scrollHeight))
  await expect.poll(() => rows(page).count()).toBeGreaterThan(100)

  await search(page, '旗袍')
  await expect.poll(() => number(page)).toBeLessThan(1035)
  const hit = await number(page)
  expect(hit).toBeGreaterThan(0)
  await expect(rows(page)).toHaveCount(Math.min(hit, 100))
  const first = await rows(page).first().locator('.grow > div').first().textContent()
  await rows(page).first().click()
  await expect(form(page)).toBeVisible()
  await expect(field(page, 'name')).toHaveValue(first!)
  if (isMobile()) await expect(form(page)).toBeInViewport()
  await page.getByTestId('goods-filter-styles').selectOption({ index: 1 })
  await expect.poll(() => number(page)).toBeLessThanOrEqual(hit)
  await page.getByTestId('goods-filter-styles').selectOption('')
  await search(page, '')
  await expect(count(page)).toHaveText('符合的 1,035 件衣物')
  await expect(rows(page)).toHaveCount(100)
  await search(page, '這個絕對找不到')
  await expect(count(page)).toHaveText('沒有符合的')
  await noSideScroll(page)
})

test('改一件衣物再還原；重新整理後還在', async ({ page }) => {
  const proj = test.info().project.name
  await page.goto('/')
  await openWorld(page, '商品')
  const name = '重磅純棉圓領T恤'
  await pickRow(page, name)
  const price = await field(page, 'price').inputValue()
  await field(page, 'price').fill('1')
  await field(page, 'description').fill('改過的描述')
  await shot(page, `goods-edit-${proj}`)
  await page.getByTestId('goods-save').click()
  await expect(row(page, name)).toContainText('改')
  await expect(row(page, name)).toContainText('1 元')
  await noSideScroll(page)

  await page.reload()
  await openWorld(page, '世界包')
  await expect(mine(page)).toHaveText('1 件衣物')
  await openWorld(page, '商品')
  await pickRow(page, name)
  await expect(field(page, 'description')).toHaveValue('改過的描述')
  await page.getByTestId('goods-restore').click()
  await expect(row(page, name).locator('.chip')).toHaveCount(0)
  await expect(field(page, 'price')).toHaveValue(price)
  await openWorld(page, '世界包')
  await expect(mine(page)).toHaveText('還沒有修改')
})

test('用品：新增、檢查、刪除；種類決定欄位', async ({ page }) => {
  await page.goto('/')
  await openWorld(page, '商品')
  await tabOf(page, 'shop.goods').click()
  await page.getByTestId('goods-filter-*').selectOption('shop_cvs')
  await shot(page, `goods-list-${test.info().project.name}`)
  await page.getByTestId('goods-new').click()
  await expect(page.getByTestId('goods-part')).toHaveValue('shop_cvs')
  await page.getByTestId('goods-save').click()
  await expect(page.getByTestId('goods-error')).toContainText('名稱')

  await field(page, 'kind').selectOption('情趣用品')
  await expect(page.getByTestId('goods-field-use')).toBeVisible()
  await field(page, 'kind').selectOption('其他')
  await expect(page.getByTestId('goods-field-use')).toHaveCount(0)

  await field(page, 'name').fill('咖啡')
  await field(page, 'price').fill('6')
  await page.getByTestId('goods-save').click()
  await expect(page.getByTestId('goods-error')).toContainText('已經有「咖啡」了')

  await field(page, 'name').fill('測試電池')
  await page.getByTestId('goods-save').click()
  await expect(row(page, '測試電池')).toContainText('新增')
  await expect(form(page)).toBeVisible()
  page.once('dialog', (d) => d.accept())
  await page.getByTestId('goods-remove').click()
  await expect(row(page, '測試電池')).toHaveCount(0)
  await expect(form(page)).toHaveCount(0)
})

test('刪掉內建的刺青再恢復', async ({ page }) => {
  await page.goto('/')
  await openWorld(page, '商品')
  await tabOf(page, 'tattoos.designs').click()
  const name = '細線小玫瑰，黑灰'
  await pickRow(page, name)
  await page.getByTestId('goods-remove').click()
  await expect(row(page, name)).toContainText('已刪掉')
  await expect(row(page, name)).toHaveClass(/off/)
  await expect(field(page, 'text')).toBeDisabled()
  await expect(page.getByTestId('goods-save')).toHaveCount(0)
  await search(page, '')
  await page.getByTestId('goods-state').selectOption('removed')
  await expect(rows(page)).toHaveCount(1)
  await openWorld(page, '世界包')
  await expect(mine(page)).toHaveText('刪掉 1 款刺青')
  await openWorld(page, '商品')
  await tabOf(page, 'tattoos.designs').click()
  await pickRow(page, name)
  await page.getByTestId('goods-restore').click()
  await expect(row(page, name).locator('.chip')).toHaveCount(0)
  await openWorld(page, '世界包')
  await expect(mine(page)).toHaveText('還沒有修改')
})

test('進行中的遊戲用新的商品；買到的不變', async ({ page }) => {
  test.skip(isMobile(), '桌機就好')
  await useScript(page, { intent: ['{"commands":[]}'], narration: ['（正文）'], extraction: ['{}'] }, 1, { fixtures: false })
  await startGame(page)
  const dlg = page.locator('dialog')
  const done = async () => expect(page.getByRole('button', { name: '送出' })).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('map-open').click()
  const folds = dlg.locator('[data-testid="map-fold"][aria-expanded="false"]')
  for (let i = 0; i < 30 && (await folds.count()); i++) await folds.first().click()
  await dlg.locator('[data-testid="map-node"][data-id="fsic_b1_cvs"]').getByTestId('map-go').first().click()
  await expect(dlg).toHaveCount(0)
  await done()

  const openEntry = async (at: string, title: string) => {
    await statusTab(page, at)
    await statusPanel(page).locator('[data-testid="status-group-open"], [data-testid="status-panel-open"]').filter({ hasText: title }).first().evaluate((el) => (el as HTMLElement).click())
  }
  const goods = async () => {
    await openWorld(page, '商品')
    await tabOf(page, 'shop.goods').click()
    await page.getByTestId('goods-filter-*').selectOption('shop_cvs')
  }
  await goods()
  await pickRow(page, '咖啡')
  await field(page, 'price').fill('25')
  await field(page, 'description').fill('改過的咖啡說明')
  await page.getByTestId('goods-save').click()
  await pickRow(page, '雨傘')
  await page.getByTestId('goods-remove').click()

  const shop = async () => {
    await tab(page, '遊戲').click()
    await openEntry('購物', '這裡的店')
    await expect(dlg.getByTestId('panel-section').first()).toBeVisible()
  }
  const close = async () => {
    await dlg.getByRole('button', { name: '關閉' }).click()
    await expect(dlg).toHaveCount(0)
  }
  const item = (name: string) => dlg.getByTestId('panel-row').filter({ hasText: name })
  await shop()
  await expect(item('咖啡')).toContainText('¥25')
  await expect(item('雨傘')).toHaveCount(0)
  await item('咖啡').getByTestId('panel-button').filter({ hasText: '買' }).click()
  await close()
  await page.getByRole('button', { name: '送出' }).click()
  await done()

  await goods()
  await pickRow(page, '咖啡')
  await page.getByTestId('goods-restore').click()
  await shop()
  await expect(item('咖啡')).toContainText('¥18')
  await close()
  await openEntry('物品', '物品')
  await expect(dlg.getByTestId('panel-row').filter({ hasText: '咖啡' })).toHaveCount(1)
  await close()
  // 物品列不顯示說明：看存檔裡手上那一杯
  await quickSave(page)
  await page.locator('header.topbar').getByRole('button', { name: '存讀檔', exact: true }).click()
  await dlg.locator('nav.tabs button', { hasText: '讀檔' }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), dlg.locator('li.row', { hasText: '快速存檔' }).getByRole('button', { name: '匯出' }).click()])
  const items = JSON.parse(fs.readFileSync(await download.path(), 'utf8')).state.modules.inventory.items
  expect(items.find((x: { name: string }) => x.name === '咖啡')).toMatchObject({ description: '改過的咖啡說明' })
})

test('匯出「玩家修改」、清除、再匯入', async ({ page }) => {
  await page.goto('/')
  await openWorld(page, '商品')
  const name = '重磅純棉圓領T恤'
  await pickRow(page, name)
  await field(page, 'price').fill('1')
  await page.getByTestId('goods-save').click()
  await openWorld(page, '世界包')
  const download = page.waitForEvent('download')
  await page.locator('section .item', { hasText: '玩家修改' }).getByRole('button', { name: '匯出' }).click()
  const file = await (await download).path()
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).edits).toHaveLength(1)

  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: '清除' }).click()
  await expect(mine(page)).toHaveText('還沒有修改')
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '匯入世界書或世界包' }).click()
  await (await chooser).setFiles({ name: '玩家修改.json', mimeType: 'application/json', buffer: fs.readFileSync(file) })
  // 匯入的那一份多一列「玩家修改」（擴充），自己的那一列還是沒有修改
  const lines = page.locator('section .item').filter({ has: page.locator('strong', { hasText: '玩家修改' }) })
  await expect(lines).toHaveCount(2)
  await expect(lines.first().locator('.muted.small')).toHaveText('1 件衣物')
  await expect(lines.last().locator('.muted.small')).toHaveText('還沒有修改')
  await openWorld(page, '商品')
  await pickRow(page, name)
  await expect(field(page, 'price')).toHaveValue('1')
  await expect(row(page, name).locator('.chip')).toHaveCount(0)
})

test('沒有 edits 的舊「玩家修改」照讀', async ({ page }) => {
  await page.addInitScript(() => {
    const lore = [{ id: 'user1', name: '舊條目', category: 'setting', keys: [], content: '舊內容', constant: false, enabled: true, order: 100, tasks: ['narration'] }]
    const overrides = { format: 'lustincity-world', version: 1, kind: 'addon', meta: { id: 'user-overrides', name: '玩家修改', city: '', era: '', description: '' }, setting: '', lore, locations: [], characters: [] }
    localStorage.setItem('lustincity.worlds', JSON.stringify({ enabled: {}, userPacks: [], overrides }))
  })
  await page.goto('/')
  await openWorld(page, '世界包')
  await expect(mine(page)).toHaveText('1 條條目')
  await openWorld(page, '商品')
  await expect(count(page)).toHaveText('符合的 1,035 件衣物')
  await openWorld(page, '條目')
  await expect(page.locator('section.split .list li', { hasText: '舊條目' })).toHaveCount(1)
})

test('瀏覽器存不下時要說，修改還在', async ({ page }) => {
  await page.goto('/')
  await openWorld(page, '商品')
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError')
    }
  })
  const name = '重磅純棉圓領T恤'
  await pickRow(page, name)
  await field(page, 'price').fill('1')
  await page.getByTestId('goods-save').click()
  await expect(page.getByTestId('world-save-failed')).toBeVisible()
  await expect(row(page, name)).toContainText('1 元')
})
