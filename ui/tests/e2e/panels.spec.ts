// M3-panels-ui 的驗收：模組面板（ADR 0030）、按鈕排進下一輪、狀態欄的面板入口與摺疊、人物頁（劇本模式，panelFixture）。
import { test, expect, startGame, useScript, saveAndReload, scriptCalls, statusPanel, statusTab, shot, openHero } from './fixtures'
import type { Page } from '@playwright/test'

const script = (intent: string[] = ['{"commands":[]}']) => ({ intent, narration: ['（正文）'.repeat(4)], extraction: ['{}'] })
const dlg = (page: Page) => page.locator('dialog')
const staged = (page: Page) => page.getByTestId('staged-command')
const lines = (page: Page) => page.getByTestId('change-line')
const send = (page: Page) => page.getByRole('button', { name: '送出' })
const section = (page: Page, id: string) => dlg(page).locator(`[data-testid="panel-section"][data-id="${id}"]`)
const row = (page: Page, id: string) => dlg(page).locator(`[data-testid="panel-row"][data-id="${id}"]`)
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)

async function openPanel(page: Page) {
  await page.getByTestId('panel-tool').filter({ has: page.locator('span', { hasText: '測試面板' }) }).or(page.getByRole('button', { name: '測試面板', exact: true })).first().click()
  await expect(dlg(page).getByRole('heading', { name: '測試面板' })).toBeVisible()
}
async function closeDlg(page: Page) {
  await dlg(page).getByRole('button', { name: '關閉' }).click()
  await expect(dlg(page)).toHaveCount(0)
}
async function done(page: Page) {
  await expect(send(page)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/這一輪失敗|已停止，這一輪沒有寫入/)).toHaveCount(0)
}

test('面板：工具列入口、數值條、灰掉的按鈕、收起的節；按鈕排進下一輪；送出', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, script(), undefined, { fixtures: 'all' })
  await startGame(page)

  // 1 工具列入口與面板內容
  await openPanel(page)
  await expect(section(page, 'coins')).toContainText('5/10')
  await expect(section(page, 'acts').getByTestId('panel-row')).toHaveCount(3)
  const big = dlg(page).getByRole('button', { name: '花掉 99 枚' })
  await expect(big).toHaveAttribute('title', /硬幣不夠（只有 5 枚）/)
  // 灰掉的按鈕用 aria-disabled：玩家（含鍵盤）按了會看到理由，所以測試要強制點
  await big.click({ force: true })
  await expect(dlg(page).getByTestId('panel-refused')).toContainText('硬幣不夠（只有 5 枚）')
  await expect(staged(page)).toHaveCount(0)
  await expect(section(page, 'notes')).not.toHaveAttribute('open', '')
  await shot(page, `panels-1-${proj}`)
  expect(await noOverflow(page)).toBe(true)

  // 2 花掉 1 枚：排程，面板不變
  await dlg(page).getByRole('button', { name: '花掉 1 枚' }).click()
  await closeDlg(page)
  await expect(staged(page)).toHaveCount(1)
  await expect(staged(page).first()).toContainText('花掉 1 枚')
  await openPanel(page)
  await expect(section(page, 'coins')).toContainText('5/10')
  // 3 記一筆（ask）
  await dlg(page).getByRole('button', { name: '記一筆', exact: true }).last().click()
  await dlg(page).getByTestId('panel-ask').locator('input').fill('買牛奶')
  await dlg(page).getByTestId('panel-ask').getByRole('button', { name: '確定' }).click()
  await closeDlg(page)
  await expect(staged(page)).toHaveCount(2)
  await expect(staged(page).nth(1)).toContainText('記一筆：買牛奶')
  await shot(page, `panels-2-staged-${proj}`)
  expect(await noOverflow(page)).toBe(true)

  // 4 取消第一個，再排一次（重複的不再排）
  await page.getByTestId('staged-remove').first().click()
  await expect(staged(page)).toHaveCount(1)
  await expect(staged(page).first()).toContainText('記一筆：買牛奶')
  await openPanel(page)
  await dlg(page).getByRole('button', { name: '花掉 1 枚' }).click()
  await dlg(page).getByRole('button', { name: '花掉 1 枚' }).click()
  await closeDlg(page)
  await expect(staged(page)).toHaveCount(2)

  // 5 不打字直接送：不做意圖解析；行動是兩個標籤
  await send(page).click()
  await done(page)
  expect(await scriptCalls(page)).not.toContain('intent')
  await expect(lines(page).filter({ hasText: '花掉 1 枚硬幣' })).toHaveCount(1)
  await expect(lines(page).filter({ hasText: '記下：買牛奶' })).toHaveCount(1)
  await expect(staged(page)).toHaveCount(0)
  await expect(page.locator('.entry .input').last()).toContainText('記一筆：買牛奶；花掉 1 枚')
  await openPanel(page)
  await expect(section(page, 'coins')).toContainText('4/10')
  await section(page, 'notes').locator('summary').click()
  await expect(section(page, 'notes')).toContainText('買牛奶')
  await closeDlg(page)

  // 10 讀檔後面板照常，排程清空
  await saveAndReload(page)
  await expect(staged(page)).toHaveCount(0)
  await openPanel(page)
  await expect(section(page, 'coins')).toContainText('4/10')
  await closeDlg(page)
})

test('面板：排程加上打字送出，意圖解析看得到介面做的事', async ({ page }) => {
  await useScript(page, script(), undefined, { fixtures: 'all' })
  await startGame(page)
  await openPanel(page)
  await dlg(page).getByRole('button', { name: '花掉 1 枚' }).click()
  await closeDlg(page)
  await page.locator('footer.inputbar textarea').fill('出門散步')
  await send(page).click()
  await done(page)
  expect(await scriptCalls(page)).toContain('intent')
  const intent = await page.evaluate(() => window.__LIC_E2E__!.calls!.find((c) => c.task === 'intent')!.user)
  expect(intent).toContain('玩家這一輪已經用介面做的事')
  expect(intent).toContain('花掉 1 枚')
  await expect(staged(page)).toHaveCount(0)
})

test('狀態欄：面板群組預設收起、展開、點標題打開面板；人物頁', async ({ page }) => {
  const proj = test.info().project.name
  await useScript(page, script(), undefined, { fixtures: 'all' })
  await startGame(page)
  // 測試模組的群組在「測試」頁（引擎的分頁）
  await statusTab(page, '測試')
  const group = statusPanel(page).locator('[data-testid="status-group"][data-id="test.panel"]')
  await expect(group).toHaveCount(1)
  await expect(group).not.toContainText('硬幣')
  // 手機版狀態欄收在側欄裡
  if (proj === 'mobile') await page.getByRole('button', { name: '狀態欄', exact: true }).click()
  await group.getByTestId('status-group-toggle').click()
  await expect(group).toContainText('硬幣')
  await expect(group).toContainText('夠用')
  await shot(page, `panels-status-${proj}`)
  await group.getByTestId('status-group-open').click()
  await expect(dlg(page).getByRole('heading', { name: '測試面板' })).toBeVisible()
  await closeDlg(page)
  // 展開的狀態記在瀏覽器裡（重新整理後保持）
  expect(await page.evaluate(() => localStorage.getItem('lustincity.ui.openGroups'))).toContain('test.panel')

  // 主角的在主角頁，其他人的在人物對話框
  await openHero(page, '其他')
  await expect(dlg(page).locator('[data-testid="person-panel"][data-id="test.panel.person"]')).toContainText('林夏')
  await closeDlg(page)
  await page.getByRole('button', { name: '人物', exact: true }).click()
  // 魔都迷途現在有真的身體、關係等人物頁：只看測試模組的那一頁
  // 人物對話框也分頁：測試模組的人物頁在預設的「其他」頁
  await dlg(page).getByTestId('person-tabs-tab').filter({ hasText: '其他' }).click()
  const personOf = () => dlg(page).locator('[data-testid="person-panel"][data-id="test.panel.person"]')
  const person = personOf()
  await expect(person.locator('h4')).toHaveText('測試人物頁')
  await dlg(page).locator('.people li', { hasText: '周以寧' }).click()
  await expect(personOf()).toContainText('周以寧')
  await shot(page, `panels-person-${proj}`)
  expect(await noOverflow(page)).toBe(true)
})
