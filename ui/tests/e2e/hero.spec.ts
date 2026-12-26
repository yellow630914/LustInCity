// 主角頁（穿著、身體、刺青紋身、狀態、經歷）與物品的圖示格子多選（劇本模式，真的模組）。
import { test, expect, startGame, useScript, openPanel, closePanel, pickSlot, sendTurn, shot } from './fixtures'
import type { Page } from '@playwright/test'

const NONE = '{"commands":[]}'
const REAL = { fixtures: false } as const
const script = { intent: [NONE], narration: ['（正文）'], extraction: ['{}'] }
const dlg = (page: Page) => page.locator('dialog')
const tabs = (page: Page) => dlg(page).getByTestId('hero-tabs-tab')
const tab = (page: Page, name: string) => tabs(page).filter({ hasText: name })
const slots = (page: Page) => dlg(page).getByTestId('slot')

test('A 主角頁：分頁、穿著格子、身體全列、刺青格子；人物清單沒有主角', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, script, undefined, REAL)
  await startGame(page)
  await page.getByTestId('hero-open').click()
  await expect(tabs(page)).toHaveText([/穿著/, /身體/, /刺青紋身/, /./, /./])
  // 穿著：格子、空格寫「空」、點一格看這一格能做的事
  await expect(slots(page).first()).toBeVisible()
  expect(await slots(page).count()).toBeGreaterThan(10)
  await expect(slots(page).filter({ hasText: '空' }).first()).toBeVisible()
  await expect(dlg(page).getByTestId('portrait')).toBeVisible()
  const top = slots(page).filter({ hasText: '上衣' }).first()
  await top.click()
  await expect(top).toHaveAttribute('aria-pressed', 'true')
  const detail = dlg(page).getByTestId('slot-detail')
  await expect(detail.getByRole('button', { name: '脫下' }).first()).toBeVisible()
  // 套裝這些沒有格子的節照舊畫在下面
  await expect(dlg(page).getByTestId('slot-rest')).toContainText('套裝')
  await expect(dlg(page).getByTestId('slot-rest').getByRole('button', { name: '記下目前的穿搭' })).toBeVisible()
  await shot(page, `hero-wear-${proj}`)
  await detail.getByRole('button', { name: '脫下' }).first().click()
  await expect(dlg(page).getByTestId('hero-queued')).toContainText('1 件')

  await tab(page, '身體').click()
  const body = dlg(page).getByTestId('pc-body')
  await expect(body.locator('dt')).toHaveCount(14)
  await expect(body.getByTestId('pc-intimate').locator('summary')).toHaveText('私密（4 欄）')
  await expect(body.getByTestId('pc-part')).toContainText('還沒寫')
  await body.getByTestId('pc-intimate').locator('summary').click()
  await shot(page, `hero-body-${proj}`)

  await tab(page, '刺青紋身').click()
  expect(await slots(page).count()).toBeGreaterThan(20)
  await expect(dlg(page).getByTestId('portrait')).toHaveCount(0)
  const intimate = dlg(page).locator('[data-testid="slot-group"][data-id="intimate"]')
  await expect(intimate.getByTestId('slot').first()).toBeHidden()
  await intimate.locator('summary').click()
  await expect(intimate.getByTestId('slot').first()).toBeVisible()
  await slots(page).first().click()
  await expect(dlg(page).getByTestId('slot-detail')).toContainText('這一格是空的')
  await shot(page, `hero-tattoo-${proj}`)

  await tabs(page).nth(3).click()
  await expect(dlg(page).getByTestId('person-panel').first()).toBeVisible()
  await shot(page, `hero-status-${proj}`)
  await tabs(page).nth(4).click()
  await expect(dlg(page).getByTestId('person-panel').first()).toBeVisible()
  await shot(page, `hero-exp-${proj}`)
  await dlg(page).getByRole('button', { name: '關閉', exact: true }).click()

  await page.getByRole('button', { name: '人物', exact: true }).click()
  await expect(dlg(page).locator('.people li').first()).toBeVisible()
  await expect(dlg(page).locator('.people')).not.toContainText('林')
  await dlg(page).getByRole('button', { name: '關閉', exact: true }).click()
  // 衣櫃沒有自己的工具列入口，物品、地圖有
  await expect(page.locator('[data-testid="panel-tool"][data-id="wardrobe.closet"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="panel-tool"][data-id="inventory.items"]')).toHaveCount(1)
  await expect(page.locator('header.topbar').getByRole('button', { name: '地圖' })).toHaveCount(0)
  // openPanel 開衣櫃＝主角頁的穿著
  await openPanel(page, 'wardrobe.closet')
  await expect(tab(page, '穿著')).toHaveAttribute('aria-selected', 'true')
  await closePanel(page)
})

test('B 物品：圖示格子、選好幾件一起放進衣櫃', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, script, undefined, REAL)
  await startGame(page)
  await openPanel(page, 'inventory.items')
  const tiles = dlg(page).getByTestId('tile')
  await expect(tiles.first()).toBeVisible()
  const bar = dlg(page).getByTestId('tile-bar')
  await expect(bar).toHaveCount(0)
  await tiles.nth(0).click()
  await expect(bar.getByTestId('panel-button').first()).toBeVisible()
  await shot(page, `items-one-${proj}`)
  await tiles.nth(1).click()
  await expect(bar).toContainText('2 件')
  const drop = bar.getByTestId('tile-button').filter({ hasText: '丟掉' })
  await expect(drop).toHaveCount(1)
  await shot(page, `items-many-${proj}`)
  await drop.click()
  await expect(bar.getByTestId('tile-said')).toContainText('2 件排進下一輪')
  await expect(dlg(page).locator('.tile.on')).toHaveCount(0)
  // 換分頁：清掉選取
  await tiles.nth(0).click()
  const pages = dlg(page).getByTestId('tile-tabs-tab')
  if ((await pages.count()) > 1) {
    await pages.nth(1).click()
    await expect(dlg(page).locator('.tile.on')).toHaveCount(0)
    await shot(page, `items-tab2-${proj}`)
  }
  await closePanel(page)
  await sendTurn(page, '收拾一下')
  await openPanel(page, 'inventory.items')
  await expect(dlg(page).getByTestId('tile-tabs-tab').first()).toBeVisible()
})

test('C 寬 320：穿著與物品不橫向捲動', async ({ page }) => {
  test.skip(test.info().project.name !== 'mobile')
  await page.setViewportSize({ width: 320, height: 700 })
  await useScript(page, script, undefined, REAL)
  await startGame(page)
  await page.getByTestId('hero-open').click()
  await expect(slots(page).first()).toBeVisible()
  const over = () => dlg(page).locator('.body').evaluate((e) => e.scrollWidth - e.clientWidth)
  expect(await over()).toBeLessThanOrEqual(1)
  await shot(page, 'hero-wear-320')
  await pickSlot(page, (await slots(page).last().getAttribute('data-id'))!)
  expect(await over()).toBeLessThanOrEqual(1)
  await tab(page, '刺青紋身').click()
  expect(await over()).toBeLessThanOrEqual(1)
  await shot(page, 'hero-tattoo-320')
  await dlg(page).getByRole('button', { name: '關閉', exact: true }).click()
  await openPanel(page, 'inventory.items')
  await dlg(page).getByTestId('tile').first().click()
  expect(await over()).toBeLessThanOrEqual(1)
  await shot(page, 'items-320')
})
